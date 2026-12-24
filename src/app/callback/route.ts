import { NextResponse, type NextRequest } from 'next/server';
import { CallbackError, handleAuth } from '@workos-inc/authkit-nextjs';
import { getTrustedAppOrigin, sanitizeReturnTo } from '@/lib/auth/security';
import { respondToWorkOsOutage } from '@/lib/auth/workos-outage-response';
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

export async function GET(request: NextRequest) {
  const startedAt = performance.now();

  const origin = getTrustedAppOrigin(request);
  const safeReturnTo = sanitizeReturnTo(request.nextUrl.searchParams.get('returnTo'), '/');

  // Test-only deterministic callback seam (never active in production)
  if (isTestAdaptersEnabled() && request.nextUrl.searchParams.has('test_code')) {
    return NextResponse.redirect(`${origin}${safeReturnTo}`, { status: 302 });
  }

  const handler = handleAuth({
    returnPathname: safeReturnTo,
    baseURL: origin,
    onSuccess: async ({ user }) => {
      try {
        await upsertLearnerByWorkOsUserId(user.id, user.email ?? null);
      } catch (error) {
        if (isNeonOutageError(error)) throw new SaveLearnerUnavailable();
        throw error;
      }
    },
    // AuthKit handles callback failures internally and still clears the one-use PKCE cookie.
    onError: async ({ error, request: callbackRequest }) => {
      if (error instanceof SaveLearnerUnavailable) {
        return NextResponse.json(
          buildNeonOutagePayload({ operation: 'mutation' }),
          { status: 503, headers: { 'Retry-After': '15' } }
        );
      }
      if (
        isWorkOsOutageError(error) ||
        (error instanceof CallbackError && error.code === 'missing_tokens')
      ) {
        return respondToWorkOsOutage(callbackRequest, startedAt, buildWorkOsOutagePayload('sign_in'));
      }

      const status = getWorkOsErrorStatus(error);
      const invalidRequest =
        error instanceof CallbackError || (status !== undefined && status < 500);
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

  // Defense-in-depth: ensure any Location redirect stays on the trusted app origin
  const location = response.headers.get('location');
  if (location) {
    try {
      const parsed = new URL(location, origin);
      if (parsed.origin !== origin) {
        const clamped = NextResponse.redirect(`${origin}/`, { status: 302 });
        for (const setCookie of response.headers.getSetCookie()) {
          clamped.headers.append('Set-Cookie', setCookie);
        }
        return clamped;
      }
    } catch {
      return NextResponse.redirect(`${origin}/`, { status: 302 });
    }
  }

  return response;
}
