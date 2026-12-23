import { NextResponse } from 'next/server';
import { getSignInUrl } from '@workos-inc/authkit-nextjs';

export async function GET(request: Request) {
  const origin = new URL(request.url).origin;
  const authorizationUrl = await getSignInUrl({
    redirectUri: `${origin}/callback`,
    returnTo: '/prototype/lesson-1-3',
  });
  return NextResponse.redirect(authorizationUrl);
}
