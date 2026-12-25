import { NextResponse } from 'next/server';
import { getWorkOS } from '@workos-inc/authkit-nextjs';
import { buildClearedGuestCookieHeader } from '@/lib/auth/guest';
import {
  buildClearedCookieHeader,
  getTrustedAppOrigin,
  sanitizeReturnTo,
  verifySameOrigin,
} from '@/lib/auth/security';
import { resolveAuthenticatedLearner, unsealWorkOsSessionCookie } from '@/lib/auth/session';
import { revokeServerSession } from '@/lib/db/learners';
import { dbQuery } from '@/lib/db/pool';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';
import { TEST_SESSION_COOKIE_NAME } from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json(
    { error: 'Method Not Allowed. Use POST /sign-out.' },
    {
      status: 405,
      headers: {
        Allow: 'POST',
      },
    }
  );
}

export async function POST(request: Request) {
  const originCheck = verifySameOrigin(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin sign-out forbidden', reason: originCheck.reason },
      { status: 403 }
    );
  }

  const origin = getTrustedAppOrigin(request);
  const url = new URL(request.url);
  const safeReturnTo = sanitizeReturnTo(url.searchParams.get('returnTo'), '/');
  const isSecure = origin.startsWith('https://');

  let redirectTo = safeReturnTo;
  let sessionIdToRevoke: string | null = null;
  let learnerIdToRevoke: string | null = null;
  let useWorkOsLogout = false;

  const learner = await resolveAuthenticatedLearner(request).catch(() => null);
  if (learner?.sessionId) {
    sessionIdToRevoke = learner.sessionId;
    learnerIdToRevoke = learner.learnerId;
    useWorkOsLogout = learner.authMethod === 'cookie';
  } else {
    // During a WorkOS outage middleware omits x-workos-session, so recover sid directly
    // from the sealed session cookie to still record server-side revocation in Postgres.
    const unsealed = unsealWorkOsSessionCookie(request);
    if (unsealed?.sessionId) {
      sessionIdToRevoke = unsealed.sessionId;
      useWorkOsLogout = true;
      if (unsealed.workosUserId) {
        try {
          const existing = await dbQuery<{ id: string }>(
            'SELECT id FROM learners WHERE workos_user_id = $1 LIMIT 1',
            [unsealed.workosUserId]
          );
          learnerIdToRevoke = existing.rows[0]?.id ?? null;
        } catch (err) {
          console.error(
            '[sign-out] learner lookup failed:',
            normalizeRedactedErrorClass(err) ?? 'unknown_error'
          );
        }
      }
    }
  }

  if (sessionIdToRevoke) {
    try {
      await revokeServerSession(sessionIdToRevoke, learnerIdToRevoke);
    } catch (err) {
      // Do not prevent cookie clearing if Postgres is transiently unavailable.
      console.error(
        '[sign-out] session revocation failed:',
        normalizeRedactedErrorClass(err) ?? 'unknown_error'
      );
    }

    // For real WorkOS AuthKit cookie sessions, also redirect through WorkOS logout URL when configured
    if (useWorkOsLogout && process.env.WORKOS_API_KEY) {
      try {
        redirectTo = getWorkOS().userManagement.getLogoutUrl({
          sessionId: sessionIdToRevoke,
          returnTo: `${origin}${safeReturnTo}`,
        });
      } catch {
        redirectTo = safeReturnTo;
      }
    }
  }

  const workosCookieName = process.env.WORKOS_COOKIE_NAME || 'wos-session';
  const wantsJson = request.headers.get('accept')?.includes('application/json');

  const response = wantsJson
    ? NextResponse.json({ ok: true, redirectTo }, { status: 200 })
    : NextResponse.redirect(
        redirectTo.startsWith('http://') || redirectTo.startsWith('https://')
          ? redirectTo
          : `${origin}${redirectTo}`,
        { status: 303 }
      );

  response.headers.set('Cache-Control', 'private, no-store, max-age=0');
  response.headers.set('Vary', 'Cookie, Authorization');
  response.headers.append(
    'Set-Cookie',
    buildClearedCookieHeader(workosCookieName, { secure: isSecure, httpOnly: true })
  );
  response.headers.append(
    'Set-Cookie',
    buildClearedCookieHeader(TEST_SESSION_COOKIE_NAME, { secure: isSecure, httpOnly: true })
  );
  response.headers.append(
    'Set-Cookie',
    buildClearedGuestCookieHeader({ secure: isSecure })
  );

  return response;
}
