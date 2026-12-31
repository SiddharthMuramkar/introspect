import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import { getServerClock } from '@/lib/testing/adapters';
import { authReturnTo } from './request-context';
import { buildClearedCookieHeader, parseCookieHeader } from './security';

export const OAUTH_RETURN_TO_COOKIE = 'introspect-oauth-return-to' as const;
export const OAUTH_RETURN_TO_MAX_AGE_SECONDS = 10 * 60;

interface SignedOAuthReturnTo {
  readonly returnTo: string;
  readonly expMs: number;
}

function getOAuthReturnToSecret(): string | null {
  const secret = process.env.WORKOS_COOKIE_PASSWORD?.trim();
  return secret && secret.length > 0 ? secret : null;
}

export function hasOAuthReturnToSecret(): boolean {
  return getOAuthReturnToSecret() !== null;
}

function sign(body: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${OAUTH_RETURN_TO_COOKIE}.${body}`)
    .digest('base64url');
}

export function oauthReturnToCookie(returnTo: string | null, origin: string) {
  if (returnTo === null) {
    return {
      name: OAUTH_RETURN_TO_COOKIE,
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
  const secret = getOAuthReturnToSecret();
  if (!secret) {
    throw new Error(
      'WORKOS_COOKIE_PASSWORD must be configured to sign OAuth returnTo cookies'
    );
  }
  const safeReturnTo = authReturnTo(returnTo);
  const payload: SignedOAuthReturnTo = {
    returnTo: safeReturnTo,
    expMs: getServerClock().nowMs() + OAUTH_RETURN_TO_MAX_AGE_SECONDS * 1000,
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return {
    name: OAUTH_RETURN_TO_COOKIE,
    value: `${body}.${sign(body, secret)}`,
    options: {
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: origin.startsWith('https://'),
      path: '/',
      maxAge: OAUTH_RETURN_TO_MAX_AGE_SECONDS,
    },
  };
}

export function verifyOAuthReturnToCookieValue(
  raw: string | null | undefined,
  nowMs: number = getServerClock().nowMs()
): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const secret = getOAuthReturnToSecret();
  if (!secret) return null;

  const parts = raw.split('.');
  if (parts.length !== 2) return null;
  const [body, signature] = parts;
  if (!body || !signature) return null;

  const expected = Buffer.from(sign(body, secret));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8')
    ) as Partial<SignedOAuthReturnTo>;
    if (typeof parsed.returnTo !== 'string') return null;
    if (
      typeof parsed.expMs !== 'number' ||
      !Number.isFinite(parsed.expMs) ||
      parsed.expMs <= nowMs
    ) {
      return null;
    }
    return authReturnTo(parsed.returnTo);
  } catch {
    return null;
  }
}

export async function readOAuthReturnToCookie(request?: Request): Promise<string | null> {
  let raw: string | null = null;
  if (request) {
    raw = parseCookieHeader(request.headers.get('cookie'), OAUTH_RETURN_TO_COOKIE);
  } else {
    try {
      raw = (await cookies()).get(OAUTH_RETURN_TO_COOKIE)?.value ?? null;
    } catch {
      raw = null;
    }
  }
  return verifyOAuthReturnToCookieValue(raw);
}

export function buildClearedOAuthReturnToCookieHeader(options?: {
  readonly secure?: boolean;
}): string {
  return buildClearedCookieHeader(OAUTH_RETURN_TO_COOKIE, {
    secure: options?.secure,
    httpOnly: true,
  });
}
