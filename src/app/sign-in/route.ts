import { NextResponse } from 'next/server';
import { getSignInUrl, getSignUpUrl } from '@workos-inc/authkit-nextjs';
import { getTrustedAppOrigin, sanitizeReturnTo } from '@/lib/auth/security';
import { respondToWorkOsOutage } from '@/lib/auth/workos-outage-response';
import { evaluateWorkOsWithDegradation } from '@/lib/limits/degradation';
import { getWorkOsTestAdapter } from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const startedAt = performance.now();

  const url = new URL(request.url);
  const safeReturnTo = sanitizeReturnTo(url.searchParams.get('returnTo'), '/');
  const mode = url.searchParams.get('mode') === 'sign-up' ? 'sign-up' : 'sign-in';
  const origin = getTrustedAppOrigin(request);
  const redirectUri = `${origin}/callback`;

  const resolved = await evaluateWorkOsWithDegradation<string>({
    flow: 'sign_in',
    callWorkOsProvider: async () => {
      const testAdapter = getWorkOsTestAdapter();
      if (testAdapter?.getSignInUrl) {
        return await testAdapter.getSignInUrl({
          redirectUri,
          returnTo: safeReturnTo,
          mode,
        });
      }
      const getUrl = mode === 'sign-up' ? getSignUpUrl : getSignInUrl;
      return await getUrl({
        redirectUri,
        returnTo: safeReturnTo,
      });
    },
  });

  if (!resolved.allowed) {
    return respondToWorkOsOutage(request, startedAt, resolved.payload);
  }

  return NextResponse.redirect(resolved.session);
}
