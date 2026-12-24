import { NextResponse } from 'next/server';
import { getSignInUrl } from '@workos-inc/authkit-nextjs';
import { authReturnTo, isWorkOsConfigured } from '@/lib/auth/request-context';
import { getTrustedAppOrigin } from '@/lib/auth/security';
import { respondToWorkOsOutage } from '@/lib/auth/workos-outage-response';
import { evaluateWorkOsWithDegradation } from '@/lib/limits/degradation';
import { getWorkOsTestAdapter } from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const startedAt = performance.now();

  const url = new URL(request.url);
  const returnTo = authReturnTo(url.searchParams.get('returnTo'));
  const origin = getTrustedAppOrigin(request);
  const redirectUri = `${origin}/callback`;

  // The callback always lands on APP_ORIGIN, and the verifier cookie is host-only.
  // Starting on another attached domain or deployment URL would lose it, so move there first.
  const host = request.headers.get('host');
  if (host && host !== new URL(origin).host) {
    const canonical = new URL('/sign-in/google', origin);
    canonical.searchParams.set('returnTo', returnTo);
    return NextResponse.redirect(canonical);
  }

  const testAdapter = getWorkOsTestAdapter();
  if (!testAdapter?.getSignInUrl && !isWorkOsConfigured()) {
    return NextResponse.redirect(`${origin}/sign-in?error=service_unavailable`);
  }

  const resolved = await evaluateWorkOsWithDegradation<string>({
    flow: 'sign_in',
    callWorkOsProvider: async () => {
      if (testAdapter?.getSignInUrl) {
        return await testAdapter.getSignInUrl({ redirectUri, returnTo, mode: 'sign-in' });
      }
      // AuthKit sets the PKCE cookie; only the provider changes so WorkOS goes straight to Google.
      const authorize = new URL(await getSignInUrl({ redirectUri, returnTo }));
      authorize.searchParams.set('provider', 'GoogleOAuth');
      authorize.searchParams.delete('screen_hint');
      return authorize.toString();
    },
  });

  if (!resolved.allowed) {
    return respondToWorkOsOutage(request, startedAt, resolved.payload);
  }

  return NextResponse.redirect(resolved.session);
}
