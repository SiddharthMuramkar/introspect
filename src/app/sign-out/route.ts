import { NextResponse } from 'next/server';
import { getWorkOS } from '@workos-inc/authkit-nextjs';
import { buildClearedGuestCookieHeader } from '@/lib/auth/guest';
import {
  buildClearedCookieHeader,
  getTrustedAppOrigin,
  sanitizeReturnTo,
  verifySameOrigin,
} from '@/lib/auth/security';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import { revokeServerSession } from '@/lib/db/learners';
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

  const learner = await resolveAuthenticatedLearner(request).catch(() => null);
  if (learner?.sessionId) {
    await revokeServerSession(learner.sessionId, learner.learnerId);

    // For real WorkOS AuthKit cookie sessions, also redirect through WorkOS logout URL when configured
    if (learner.authMethod === 'cookie' && process.env.WORKOS_API_KEY) {
      try {
        redirectTo = getWorkOS().userManagement.getLogoutUrl({
          sessionId: learner.sessionId,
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

  response.headers.set('Cache-Control', 'no-store');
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
