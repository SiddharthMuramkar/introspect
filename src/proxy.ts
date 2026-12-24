import { NextResponse, type NextRequest } from 'next/server';
import { authkit, handleAuthkitHeaders } from '@workos-inc/authkit-nextjs';
import { getTrustedAppOrigin, hasBearerAuth } from '@/lib/auth/security';
import { respondToWorkOsOutage } from '@/lib/auth/workos-outage-response';
import { buildWorkOsOutagePayload } from '@/lib/limits/degradation';
import { isTestAdaptersEnabled } from '@/lib/testing/adapters';

export default async function proxy(request: NextRequest) {
  // In non-production test adapter mode when WorkOS credentials are unset,
  // allow test session cookies/Bearer tokens to authenticate without AuthKit middleware.
  if (
    isTestAdaptersEnabled() &&
    (!process.env.WORKOS_CLIENT_ID ||
      !process.env.WORKOS_API_KEY ||
      !process.env.WORKOS_COOKIE_PASSWORD)
  ) {
    return NextResponse.next();
  }

  const startedAt = performance.now();
  const origin = getTrustedAppOrigin(request);
  let transientRenewalFailure = false;
  const { session, headers } = await authkit(request, {
    redirectUri: `${origin}/callback`,
    onSessionRefreshError: ({ isTransient }) => {
      transientRenewalFailure = isTransient;
    },
  });

  if (transientRenewalFailure && !session.user && !hasBearerAuth(request)) {
    const response = await respondToWorkOsOutage(
      request,
      startedAt,
      buildWorkOsOutagePayload('session_renewal')
    );
    // Keep any session rotation supplied by AuthKit without exposing internal headers.
    for (const cookie of headers.getSetCookie()) {
      response.headers.append('Set-Cookie', cookie);
    }
    return response;
  }

  return handleAuthkitHeaders(request, headers);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
