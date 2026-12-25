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

const INVALID_HOST_CHARS_RE = /[\s/\\@?#\u0000-\u001F\u007F]/;

export function getConfiguredAppOriginUrl(): URL | null {
  const configured = process.env.APP_ORIGIN?.trim();
  if (!configured) return null;
  try {
    const parsed = new URL(configured);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed;
    }
  } catch {
    // Ignore invalid APP_ORIGIN
  }
  return null;
}

/**
 * Normalizes a raw HTTP Host/X-Forwarded-Host header against an origin's protocol:
 * lowercases hostname, preserves IPv6 brackets, and strips default ports (:443/:80).
 * Returns null if the host value is empty or malformed.
 */
export function normalizeHostForOrigin(rawHost: string, originUrl: URL): string | null {
  const trimmed = rawHost.trim();
  if (!trimmed || INVALID_HOST_CHARS_RE.test(trimmed)) return null;
  try {
    const parsed = new URL(`${originUrl.protocol}//${trimmed}`);
    if (
      parsed.pathname !== '/' ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      return null;
    }
    return parsed.host;
  } catch {
    return null;
  }
}

export function isPreviewVercelHost(normalizedHost: string): boolean {
  if (process.env.VERCEL_ENV !== 'preview') return false;
  try {
    return new URL(`https://${normalizedHost}`).hostname.endsWith('.vercel.app');
  } catch {
    return false;
  }
}

/**
 * The APP_ORIGIN URL for this path when the request arrived on another host, else null.
 * Sign-in cookies are host-only and the callback always lands on APP_ORIGIN.
 */
export function canonicalUrl(
  headers: Headers,
  path: string,
  options?: { skipPreviewVercelHost?: boolean }
): string | null {
  const originUrl = getConfiguredAppOriginUrl();
  if (!originUrl) return null;

  const rawHost =
    headers.get('x-forwarded-host')?.split(',')[0]?.trim() ||
    headers.get('host')?.trim();
  if (!rawHost) return null;

  const normalizedHost = normalizeHostForOrigin(rawHost, originUrl);
  if (normalizedHost === originUrl.host) return null;
  if (options?.skipPreviewVercelHost && normalizedHost && isPreviewVercelHost(normalizedHost)) {
    return null;
  }

  const safePath = sanitizeReturnTo(path, '/');
  return new URL(safePath, originUrl.origin).toString();
}
