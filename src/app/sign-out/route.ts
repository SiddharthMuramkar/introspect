import { signOut } from '@workos-inc/authkit-nextjs';

export async function GET() {
  await signOut({ returnTo: '/' });
}

export async function POST() {
  await signOut({ returnTo: '/' });
}
