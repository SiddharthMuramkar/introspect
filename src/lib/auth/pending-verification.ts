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

interface SignedPendingVerification extends PendingVerification {
  expMs: number;
}

function getPendingVerificationSecret(): string | null {
  const secret = process.env.WORKOS_COOKIE_PASSWORD?.trim();
  return secret && secret.length > 0 ? secret : null;
}

// Signed so that the holder cannot edit what the sign-up switch relies on.
function sign(body: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${PENDING_VERIFICATION_COOKIE}.${body}`)
    .digest('base64url');
}

export function pendingVerificationCookie(value: PendingVerification | null, origin: string) {
  if (!value) {
    return {
      name: PENDING_VERIFICATION_COOKIE,
      value: '',
      options: {
        httpOnly: true,
        sameSite: 'lax' as const,
        secure: origin.startsWith('https://'),
        path: '/',
        maxAge: 0,
      },
    };
  }
  const secret = getPendingVerificationSecret();
  if (!secret) {
    throw new Error('WORKOS_COOKIE_PASSWORD must be configured to sign pending verification cookies');
  }
  const payload: SignedPendingVerification = {
    ...value,
    expMs: Date.now() + MAX_AGE_SECONDS * 1000,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return {
    name: PENDING_VERIFICATION_COOKIE,
    value: `${body}.${sign(body, secret)}`,
    options: {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: origin.startsWith('https://'),
      path: '/',
      maxAge: MAX_AGE_SECONDS,
    },
  };
}

export async function setPendingVerification(value: PendingVerification | null, origin: string) {
  const cookie = pendingVerificationCookie(value, origin);
  (await cookies()).set(cookie.name, cookie.value, cookie.options);
}

export async function readPendingVerification(): Promise<PendingVerification | null> {
  const secret = getPendingVerificationSecret();
  if (!secret) return null;

  const raw = (await cookies()).get(PENDING_VERIFICATION_COOKIE)?.value;
  const parts = raw?.split('.') ?? [];
  if (parts.length !== 2) return null;
  const [body, signature] = parts;
  if (!body || !signature) return null;

  const expected = Buffer.from(sign(body, secret));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    const value = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8')
    ) as Partial<SignedPendingVerification>;
    if (typeof value.token !== 'string' || typeof value.email !== 'string') return null;
    if (typeof value.expMs !== 'number' || !Number.isFinite(value.expMs) || value.expMs <= Date.now()) {
      return null;
    }
    return {
      token: value.token,
      email: value.email,
      returnTo: authReturnTo(value.returnTo),
      ...(typeof value.google === 'boolean' ? { google: value.google } : {}),
    };
  } catch {
    return null;
  }
}
