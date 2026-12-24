import { isIP } from 'node:net';
import { getTrustedAppOrigin, sanitizeReturnTo } from './security';

export const DEFAULT_RETURN_TO = '/course';

const AUTH_PAGES = /^\/(sign-in|sign-up|sign-out|verify-email|forgot-password|reset-password)(?=[/?#]|$)/;

/** A safe in-app destination that never loops back to an auth screen. */
export function authReturnTo(raw: unknown): string {
  const safe = sanitizeReturnTo(typeof raw === 'string' ? raw : null, DEFAULT_RETURN_TO);
  return AUTH_PAGES.test(safe) ? DEFAULT_RETURN_TO : safe;
}

export function isWorkOsConfigured(): boolean {
  return Boolean(
    process.env.WORKOS_CLIENT_ID &&
      process.env.WORKOS_API_KEY &&
      process.env.WORKOS_COOKIE_PASSWORD
  );
}

/** Server actions and pages only see headers; rebuild enough of the request to check origins. */
export function requestFromHeaders(headers: Headers): Request {
  const proto = headers.get('x-forwarded-proto')?.split(',')[0]?.trim() === 'https' ? 'https' : 'http';
  const host = headers.get('host');
  if (host) {
    try {
      return new Request(`${proto}://${host}/`, { headers: new Headers(headers) });
    } catch {
      // A malformed Host header falls back to the configured origin.
    }
  }
  return new Request(getTrustedAppOrigin(), { headers: new Headers(headers) });
}

/** First hop of the forwarding header that the hosting platform sets itself. */
export function clientDetails(headers: Headers): { ipAddress?: string; userAgent?: string } {
  const forwarded = headers.get('x-vercel-forwarded-for') ?? headers.get('x-forwarded-for');
  const ip = forwarded?.split(',')[0]?.trim();
  const userAgent = headers.get('user-agent')?.trim();
  return {
    ...(ip && isIP(ip) ? { ipAddress: ip } : {}),
    ...(userAgent ? { userAgent } : {}),
  };
}

/**
 * The APP_ORIGIN URL for this path when the request arrived on another host, else null.
 * Sign-in cookies are host-only and the callback always lands on APP_ORIGIN.
 */
export function canonicalUrl(headers: Headers, path: string): string | null {
  const host = headers.get('host');
  if (!host) return null;
  const origin = getTrustedAppOrigin(requestFromHeaders(headers));
  return host.toLowerCase() === new URL(origin).host ? null : new URL(path, origin).toString();
}
