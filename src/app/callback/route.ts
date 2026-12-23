import { NextResponse, type NextRequest } from 'next/server';
import { handleAuth } from '@workos-inc/authkit-nextjs';
import { getTrustedAppOrigin, sanitizeReturnTo } from '@/lib/auth/security';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { isTestAdaptersEnabled } from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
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
      await upsertLearnerByWorkOsUserId(user.id, user.email ?? null);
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
