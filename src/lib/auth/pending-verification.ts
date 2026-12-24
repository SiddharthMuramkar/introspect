import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import { authReturnTo } from './request-context';

export const PENDING_VERIFICATION_COOKIE = 'introspect-pending-verification';
const MAX_AGE_SECONDS = 10 * 60;

export interface PendingVerification {
  token: string;
  email: string;
  returnTo: string;
  /** Came from Google, so the sign-up switch still has to be applied after the code. */
  google?: boolean;
}

// Signed so that the holder cannot edit what the sign-up switch relies on.
function sign(body: string): string {
  return crypto
    .createHmac('sha256', process.env.WORKOS_COOKIE_PASSWORD ?? '')
    .update(`${PENDING_VERIFICATION_COOKIE}.${body}`)
    .digest('base64url');
}

export function pendingVerificationCookie(value: PendingVerification | null, origin: string) {
  const body = value ? Buffer.from(JSON.stringify(value)).toString('base64url') : '';
  return {
    name: PENDING_VERIFICATION_COOKIE,
    value: value ? `${body}.${sign(body)}` : '',
    options: {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: origin.startsWith('https://'),
      path: '/',
      maxAge: value ? MAX_AGE_SECONDS : 0,
    },
  };
}

export async function setPendingVerification(value: PendingVerification | null, origin: string) {
  const cookie = pendingVerificationCookie(value, origin);
  (await cookies()).set(cookie.name, cookie.value, cookie.options);
}

export async function readPendingVerification(): Promise<PendingVerification | null> {
  const raw = (await cookies()).get(PENDING_VERIFICATION_COOKIE)?.value;
  const [body, signature] = raw?.split('.') ?? [];
  if (!body || !signature) return null;
  const expected = Buffer.from(sign(body));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    const value = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as PendingVerification;
    if (typeof value.token !== 'string' || typeof value.email !== 'string') return null;
    return { ...value, returnTo: authReturnTo(value.returnTo) };
  } catch {
    return null;
  }
}
