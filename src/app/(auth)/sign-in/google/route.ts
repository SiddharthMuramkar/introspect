import { NextResponse } from 'next/server';
import { getSignInUrl } from '@workos-inc/authkit-nextjs';
import { authReturnTo, canonicalUrl, isWorkOsConfigured } from '@/lib/auth/request-context';
import { getTrustedAppOrigin } from '@/lib/auth/security';
import { recordWorkOsOutage, respondToWorkOsOutage } from '@/lib/auth/workos-outage-response';
import { evaluateWorkOsWithDegradation } from '@/lib/limits/degradation';
import { getWorkOsTestAdapter } from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

function redirectNoStore(target: string | URL, status: 302 | 307 = 307): NextResponse {
  const response = NextResponse.redirect(target, status);
  response.headers.set('Cache-Control', 'private, no-store, max-age=0');
  response.headers.set('Vary', 'Cookie');
  return response;
}

export async function GET(request: Request) {
  const startedAt = performance.now();

  const url = new URL(request.url);
  const returnTo = authReturnTo(url.searchParams.get('returnTo'));
  const origin = getTrustedAppOrigin(request);
  const redirectUri = `${origin}/callback`;

  // The callback always lands on APP_ORIGIN, and the verifier cookie is host-only.
  // Starting on another attached domain or deployment URL would lose it, so move there first.
  const canonical = canonicalUrl(
    request.headers,
    `/sign-in/google?returnTo=${encodeURIComponent(returnTo)}`
  );
  if (canonical) {
    return redirectNoStore(canonical, 307);
  }

  const testAdapter = getWorkOsTestAdapter();
  if (!testAdapter?.getSignInUrl && !isWorkOsConfigured()) {
    return redirectNoStore(`${origin}/sign-in?error=service_unavailable`, 307);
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
    const wantsHtml = request.headers.get('accept')?.includes('text/html') ?? false;
    if (wantsHtml) {
      await recordWorkOsOutage(request, startedAt);
      const signInErrorUrl = new URL('/sign-in', origin);
      signInErrorUrl.searchParams.set('error', 'service_unavailable');
      signInErrorUrl.searchParams.set('returnTo', returnTo);
      return redirectNoStore(signInErrorUrl, 302);
    }
    const outageResponse = await respondToWorkOsOutage(request, startedAt, resolved.payload);
    outageResponse.headers.set('Cache-Control', 'private, no-store, max-age=0');
    outageResponse.headers.set('Vary', 'Cookie');
    return outageResponse;
  }

  return redirectNoStore(resolved.session, 307);
}
