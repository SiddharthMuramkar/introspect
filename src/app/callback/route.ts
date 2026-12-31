import { NextResponse, type NextRequest } from 'next/server';
import { CallbackError, handleAuth } from '@workos-inc/authkit-nextjs';
import { isRefusedNewLearner } from '@/lib/auth/admission';
import {
  applyInitialChosenExamOnSignIn,
  readChosenExamCookie,
} from '@/lib/auth/chosen-exam';
import type { AuthErrorCode } from '@/lib/auth/form-state';
import {
  buildClearedGuestCookieHeader,
  readGuestCookiePayload,
  transferGuestProgressToLearner,
} from '@/lib/auth/guest';
import {
  buildClearedOAuthReturnToCookieHeader,
  readOAuthReturnToCookie,
} from '@/lib/auth/oauth-return-to';
import { pendingVerificationCookie } from '@/lib/auth/pending-verification';
import { authReturnTo, DEFAULT_RETURN_TO } from '@/lib/auth/request-context';
import {
  buildClearedCookieHeader,
  getTrustedAppOrigin,
  sanitizeReturnTo,
} from '@/lib/auth/security';
import { stopTransferredGuestTurns } from '@/lib/auth/stop-transferred-turns';
import { recordWorkOsOutage, respondToWorkOsOutage } from '@/lib/auth/workos-outage-response';
import { signInHref, verifyEmailHref } from '@/lib/course/exam-urls';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import {
  buildNeonOutagePayload,
  buildWorkOsOutagePayload,
  getWorkOsErrorStatus,
  isNeonOutageError,
  isWorkOsOutageError,
} from '@/lib/limits/degradation';
import { isTestAdaptersEnabled } from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

class SaveLearnerUnavailable extends Error {}
class SignUpClosed extends Error {}

export async function GET(request: NextRequest) {
  const startedAt = performance.now();

  const origin = getTrustedAppOrigin(request);
  const isSecure = origin.startsWith('https://');
  const queryReturnToRaw = request.nextUrl.searchParams.get('returnTo');
  const oauthReturnTo = await readOAuthReturnToCookie(request).catch(() => null);
  const legacyQueryReturnTo =
    isTestAdaptersEnabled() && queryReturnToRaw
      ? authReturnTo(queryReturnToRaw)
      : null;
  const fallbackReturnTo = oauthReturnTo ?? legacyQueryReturnTo ?? DEFAULT_RETURN_TO;

  const appendClearedOAuthCookie = <T extends Response>(res: T): T => {
    res.headers.append(
      'Set-Cookie',
      buildClearedOAuthReturnToCookieHeader({ secure: isSecure })
    );
    return res;
  };

  // Test-only deterministic callback seam (never active in production)
  if (isTestAdaptersEnabled() && request.nextUrl.searchParams.has('test_code')) {
    const safeTestReturnTo = sanitizeReturnTo(
      oauthReturnTo ?? queryReturnToRaw,
      DEFAULT_RETURN_TO
    );
    const res = NextResponse.redirect(`${origin}${safeTestReturnTo}`, { status: 302 });
    res.headers.set('Cache-Control', 'private, no-cache, no-store, must-revalidate, max-age=0');
    res.headers.set('Vary', 'Cookie');
    return appendClearedOAuthCookie(res);
  }

  const toSignIn = (code: AuthErrorCode) =>
    NextResponse.redirect(`${origin}${signInHref(null, { error: code })}`, { status: 302 });

  const [guestCookie, cookieExam] = await Promise.all([
    readGuestCookiePayload(request).catch(() => null),
    readChosenExamCookie(request).catch(() => null),
  ]);
  let refused = false;
  let transferredGuest = false;
  const handler = handleAuth({
    returnPathname: fallbackReturnTo,
    baseURL: origin,
    onSuccess: async ({ user, state }) => {
      // AuthKit has already set the session here; throwing makes it expire that cookie.
      try {
        if (await isRefusedNewLearner(user, { checkAge: true })) throw new SignUpClosed();
        const learner = await upsertLearnerByWorkOsUserId(user.id, user.email ?? null);
        const resolvedReturnTo = authReturnTo(
          state ?? oauthReturnTo ?? legacyQueryReturnTo
        );
        await applyInitialChosenExamOnSignIn({
          learner,
          cookieExam,
          returnTo: resolvedReturnTo,
          options: { request },
        });
        if (guestCookie) {
          const transfer = await transferGuestProgressToLearner({
            guestLearnerId: guestCookie.guestLearnerId,
            targetLearnerId: learner.id,
          });
          transferredGuest = true;
          await stopTransferredGuestTurns(transfer.stoppedTurnIds);
        }
      } catch (error) {
        if (isNeonOutageError(error)) throw new SaveLearnerUnavailable();
        throw error;
      }
    },
    // AuthKit handles callback failures internally and still clears the one-use PKCE cookie.
    onError: async ({ error, request: callbackRequest }) => {
      // Browsers go back to the sign-in page; other clients get JSON and a status.
      const wantsHtml = callbackRequest.headers.get('accept')?.includes('text/html') ?? false;

      if (error instanceof SignUpClosed) {
        refused = true;
        return toSignIn('sign_up_closed');
      }
      if (error instanceof SaveLearnerUnavailable) {
        if (wantsHtml) return toSignIn('service_unavailable');
        return NextResponse.json(
          buildNeonOutagePayload({ operation: 'mutation' }),
          { status: 503, headers: { 'Retry-After': '15' } }
        );
      }

      const { code, pendingAuthenticationToken: token, rawData } = (error ?? {}) as {
        code?: unknown;
        pendingAuthenticationToken?: unknown;
        rawData?: { email?: unknown };
      };
      if (code === 'email_verification_required' && typeof token === 'string') {
        const errorReturnTo = authReturnTo(
          (await readOAuthReturnToCookie(callbackRequest).catch(() => null)) ??
            oauthReturnTo ??
            queryReturnToRaw
        );
        const response = NextResponse.redirect(`${origin}${verifyEmailHref()}`, { status: 302 });
        const cookie = pendingVerificationCookie(
          {
            token,
            email: typeof rawData?.email === 'string' ? rawData.email : '',
            returnTo: errorReturnTo,
            google: true,
          },
          origin
        );
        response.cookies.set(cookie.name, cookie.value, cookie.options);
        return response;
      }

      const status = getWorkOsErrorStatus(error);
      if (wantsHtml && status === 429) return toSignIn('rate_limited');
      if (
        isWorkOsOutageError(error) ||
        (error instanceof CallbackError && error.code === 'missing_tokens')
      ) {
        if (wantsHtml) {
          await recordWorkOsOutage(callbackRequest, startedAt);
          return toSignIn('service_unavailable');
        }
        return respondToWorkOsOutage(callbackRequest, startedAt, buildWorkOsOutagePayload('sign_in'));
      }

      const invalidRequest =
        error instanceof CallbackError || (status !== undefined && status < 500);
      if (wantsHtml) {
        if (typeof code === 'string' && /^(mfa_|sso_required|organization_selection)/.test(code)) {
          return toSignIn('unsupported_sign_in');
        }
        return toSignIn(invalidRequest ? 'sign_in_expired' : 'sign_in_failed');
      }
      return NextResponse.json(
        {
          error: invalidRequest
            ? 'This sign-in request is no longer valid. Please start sign-in again.'
            : 'Unable to complete sign-in. Please try again.',
        },
        { status: invalidRequest ? 400 : 500 }
      );
    },
  });
  const response = await handler(request);

  // A refused sign-up must not leave a session behind, whatever AuthKit queued.
  if (refused) {
    response.headers.append(
      'Set-Cookie',
      buildClearedCookieHeader(process.env.WORKOS_COOKIE_NAME || 'wos-session', {
        secure: isSecure,
      })
    );
  } else if (transferredGuest) {
    response.headers.append(
      'Set-Cookie',
      buildClearedGuestCookieHeader({ secure: isSecure })
    );
  }

  // Always clear the one-shot OAuth returnTo cookie on every callback response.
  appendClearedOAuthCookie(response);

  // Defense-in-depth: ensure any Location redirect stays on the trusted app origin
  const clampRedirect = () => {
    const clamped = NextResponse.redirect(`${origin}/`, { status: 302 });
    clamped.headers.set('Cache-Control', 'private, no-cache, no-store, must-revalidate, max-age=0');
    clamped.headers.set('Vary', 'Cookie');
    for (const setCookie of response.headers.getSetCookie()) {
      clamped.headers.append('Set-Cookie', setCookie);
    }
    return clamped;
  };

  const location = response.headers.get('location');
  if (location) {
    try {
      const parsed = new URL(location, origin);
      if (parsed.origin !== origin) {
        return clampRedirect();
      }
    } catch {
      return clampRedirect();
    }
  }

  if (!response.headers.has('cache-control')) {
    response.headers.set(
      'Cache-Control',
      'private, no-cache, no-store, must-revalidate, max-age=0'
    );
  }
  if (!response.headers.has('vary')) {
    response.headers.set('Vary', 'Cookie');
  }

  return response;
}
