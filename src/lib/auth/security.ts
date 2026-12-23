const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;
const DUMMY_ORIGIN = 'https://introspect.invalid';

/**
 * Strictly validates an internal redirect path.
 * Must start with a single `/`, must not contain protocol-relative `//`,
 * backslashes, control characters, or resolve to an external origin.
 */
export function sanitizeReturnTo(
  raw: string | null | undefined,
  defaultPath = '/'
): string {
  const safeDefault =
    typeof defaultPath === 'string' &&
    defaultPath.startsWith('/') &&
    !defaultPath.startsWith('//') &&
    !defaultPath.includes('\\') &&
    !CONTROL_CHARS_RE.test(defaultPath)
      ? defaultPath
      : '/';

  if (typeof raw !== 'string') return safeDefault;
  // Reject leading/trailing whitespace or control characters outright
  if (raw.length === 0 || raw !== raw.trim() || CONTROL_CHARS_RE.test(raw)) {
    return safeDefault;
  }
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) {
    return safeDefault;
  }

  try {
    const parsed = new URL(raw, DUMMY_ORIGIN);
    if (parsed.origin !== DUMMY_ORIGIN) {
      return safeDefault;
    }
    if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) {
      return safeDefault;
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return safeDefault;
  }
}

/**
 * Resolves the trusted application origin.
 * Prefers configured `APP_ORIGIN` when valid; falls back to the request URL origin.
 */
export function getTrustedAppOrigin(request?: Request): string {
  const configured = process.env.APP_ORIGIN?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.origin;
      }
    } catch {
      // fall through to request origin
    }
  }
  if (request) {
    try {
      return new URL(request.url).origin;
    } catch {
      // fall through
    }
  }
  return 'http://localhost:3000';
}

export function verifySameOrigin(
  request: Request
): { ok: true; origin: string } | { ok: false; reason: string } {
  const expectedOrigin = getTrustedAppOrigin(request);
  const requestOrigin = (() => {
    try {
      return new URL(request.url).origin;
    } catch {
      return expectedOrigin;
    }
  })();

  const allowedOrigins = new Set<string>([expectedOrigin]);
  if (!process.env.APP_ORIGIN?.trim()) {
    allowedOrigins.add(requestOrigin);
  }

  const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return { ok: false, reason: `Cross-site Sec-Fetch-Site header (${secFetchSite})` };
  }

  const originHeader = request.headers.get('origin')?.trim();
  if (originHeader) {
    if (originHeader === 'null') {
      return { ok: false, reason: 'Null Origin header rejected' };
    }
    try {
      const parsedOrigin = new URL(originHeader).origin;
      if (allowedOrigins.has(parsedOrigin)) {
        return { ok: true, origin: parsedOrigin };
      }
      return {
        ok: false,
        reason: `Origin ${parsedOrigin} does not match trusted origin ${expectedOrigin}`,
      };
    } catch {
      return { ok: false, reason: 'Malformed Origin header' };
    }
  }

  const refererHeader = request.headers.get('referer')?.trim();
  if (refererHeader) {
    try {
      const parsedRefererOrigin = new URL(refererHeader).origin;
      if (allowedOrigins.has(parsedRefererOrigin)) {
        return { ok: true, origin: parsedRefererOrigin };
      }
      return {
        ok: false,
        reason: `Referer origin ${parsedRefererOrigin} does not match trusted origin ${expectedOrigin}`,
      };
    } catch {
      return { ok: false, reason: 'Malformed Referer header' };
    }
  }

  return { ok: false, reason: 'Missing Origin and Referer headers' };
}

export function hasBearerAuth(request: Request): boolean {
  return Boolean(request.headers.get('authorization')?.trim().match(/^Bearer\s+/i));
}

/**
 * Enforces same-origin CSRF checks on cookie-authenticated mutations, and also validates
 * any explicit `Origin` header even when Bearer auth is present. Pure server-to-server
 * Bearer requests without an `Origin` header pass cleanly.
 */
export function verifyCookieCsrf(
  request: Request
): { ok: true; origin: string | null } | { ok: false; reason: string } {
  if (hasBearerAuth(request) && !request.headers.get('origin')) {
    return { ok: true, origin: null };
  }
  return verifySameOrigin(request);
}

export function parseCookieHeader(
  cookieHeader: string | null | undefined,
  name: string
): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      const val = part.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(val);
      } catch {
        return val;
      }
    }
  }
  return null;
}

export function buildClearedCookieHeader(
  name: string,
  options?: { secure?: boolean; httpOnly?: boolean }
): string {
  const segments = [
    `${name}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'SameSite=Lax',
  ];
  if (options?.httpOnly !== false) {
    segments.push('HttpOnly');
  }
  if (options?.secure) {
    segments.push('Secure');
  }
  return segments.join('; ');
}
