import { NextResponse } from 'next/server';
import { getSignInUrl, getSignUpUrl } from '@workos-inc/authkit-nextjs';
import { getTrustedAppOrigin, sanitizeReturnTo } from '@/lib/auth/security';
import { getWorkOsTestAdapter } from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const url = new URL(request.url);
  const safeReturnTo = sanitizeReturnTo(url.searchParams.get('returnTo'), '/');
  const mode = url.searchParams.get('mode') === 'sign-up' ? 'sign-up' : 'sign-in';
  const origin = getTrustedAppOrigin(request);
  const redirectUri = `${origin}/callback`;

  const testAdapter = getWorkOsTestAdapter();
  if (testAdapter?.getSignInUrl) {
    const authorizationUrl = await testAdapter.getSignInUrl({
      redirectUri,
      returnTo: safeReturnTo,
      mode,
    });
    return NextResponse.redirect(authorizationUrl);
  }

  const getUrl = mode === 'sign-up' ? getSignUpUrl : getSignInUrl;
  const authorizationUrl = await getUrl({
    redirectUri,
    returnTo: safeReturnTo,
  });
  return NextResponse.redirect(authorizationUrl);
}
