import { NextResponse, type NextRequest } from 'next/server';
import { authkit, handleAuthkitHeaders } from '@workos-inc/authkit-nextjs';
import { getTrustedAppOrigin } from '@/lib/auth/security';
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

  const origin = getTrustedAppOrigin(request);
  const { headers } = await authkit(request, {
    redirectUri: `${origin}/callback`,
  });
  return handleAuthkitHeaders(request, headers);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
