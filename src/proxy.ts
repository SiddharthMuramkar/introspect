import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { authkit, handleAuthkitHeaders } from '@workos-inc/authkit-nextjs';
import { canonicalUrl } from '@/lib/auth/request-context';
import { getTrustedAppOrigin, hasBearerAuth } from '@/lib/auth/security';
import { respondToWorkOsOutage } from '@/lib/auth/workos-outage-response';
import { APPEARANCE_INIT_SCRIPT } from '@/lib/brand';
import { buildWorkOsOutagePayload } from '@/lib/limits/degradation';
import { isTestAdaptersEnabled, TEST_SESSION_COOKIE_NAME } from '@/lib/testing/adapters';

const APPEARANCE_SCRIPT_SHA256 = createHash('sha256')
  .update(APPEARANCE_INIT_SCRIPT, 'utf8')
  .digest('base64');

const AUTH_ROUTES = new Set([
  '/sign-in',
  '/sign-in/google',
  '/sign-up',
  '/verify-email',
  '/forgot-password',
  '/reset-password',
  '/sign-out',
  '/callback',
  '/auth/callback',
]);

const CANONICAL_REDIRECT_EXEMPT_ROUTES = new Set([
  '/callback',
  '/sign-in/google',
  '/sign-out',
]);

const GUEST_SESSION_COOKIE_NAME = 'introspect-guest-session';
const CHOSEN_EXAM_COOKIE_NAME = 'introspect-exam';

function generateCspNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Buffer.from(bytes).toString('base64');
}

function buildCspHeader(nonce: string, request: NextRequest): string {
  const isDev = process.env.NODE_ENV === 'development';
  const forwardedProto = request.headers
    .get('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim()
    .toLowerCase();
  const isHttps = request.nextUrl.protocol === 'https:' || forwardedProto === 'https';
  const scriptSrc = `'self' 'nonce-${nonce}' 'sha256-${APPEARANCE_SCRIPT_SHA256}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ''}`;
  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(isHttps ? ['upgrade-insecure-requests'] : []),
  ];
  return directives.join('; ');
}

function mergeVaryHeader(headers: Headers, tokens: readonly string[]): void {
  const existing = headers.get('vary');
  const seen = new Set<string>();
  const merged: string[] = [];
  const add = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(trimmed);
  };
  if (existing) {
    for (const part of existing.split(',')) add(part);
  }
  for (const token of tokens) add(token);
  if (merged.length > 0) {
    headers.set('Vary', merged.join(', '));
  }
}

function shouldPreventCaching(request: NextRequest, sessionCookieName: string): boolean {
  const { pathname } = request.nextUrl;
  if (pathname.startsWith('/api/') || AUTH_ROUTES.has(pathname)) {
    return true;
  }
  if (request.headers.has('authorization')) {
    return true;
  }
  if (
    request.cookies.get(sessionCookieName)?.value ||
    request.cookies.get(GUEST_SESSION_COOKIE_NAME)?.value ||
    request.cookies.get(CHOSEN_EXAM_COOKIE_NAME)?.value ||
    request.cookies.get(TEST_SESSION_COOKIE_NAME)?.value
  ) {
    return true;
  }
  return false;
}

function applyProxyResponseHeaders(
  request: NextRequest,
  response: NextResponse,
  csp: string,
  sessionCookieName: string,
  forcePrivateNoStore = false
): NextResponse {
  response.headers.set('Content-Security-Policy', csp);
  if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') {
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  }
  if (forcePrivateNoStore || shouldPreventCaching(request, sessionCookieName)) {
    response.headers.set('Cache-Control', 'private, no-store, max-age=0');
    mergeVaryHeader(response.headers, ['Cookie', 'Authorization']);
  }
  return response;
}

export default async function proxy(request: NextRequest) {
  const sessionCookieName = process.env.WORKOS_COOKIE_NAME || 'wos-session';
  const nonce = generateCspNonce();
  const csp = buildCspHeader(nonce, request);
  const { pathname, search } = request.nextUrl;

  // Redirect alternate hosts (e.g. secondary custom domain or production *.vercel.app) to APP_ORIGIN
  // BEFORE authkit() or test-adapter short-circuiting so cookies and CSRF checks share one origin.
  const method = request.method.toUpperCase();
  if (
    (method === 'GET' || method === 'HEAD') &&
    !pathname.startsWith('/api/') &&
    !pathname.startsWith('/auth/') &&
    !CANONICAL_REDIRECT_EXEMPT_ROUTES.has(pathname)
  ) {
    const redirectTarget = canonicalUrl(request.headers, `${pathname}${search}`, {
      skipPreviewVercelHost: true,
    });
    if (redirectTarget) {
      const redirectResponse = NextResponse.redirect(redirectTarget, 307);
      if (pathname === '/reset-password') {
        redirectResponse.headers.set('Referrer-Policy', 'no-referrer');
      }
      return applyProxyResponseHeaders(request, redirectResponse, csp, sessionCookieName, true);
    }
  }

  // Next.js 16 reads the per-request script nonce from the incoming `content-security-policy` header.
  const forwardedHeaders = new Headers(request.headers);
  forwardedHeaders.set('content-security-policy', csp);

  // In non-production test adapter mode when WorkOS credentials are unset,
  // allow test session cookies/Bearer tokens to authenticate without AuthKit middleware.
  if (
    isTestAdaptersEnabled() &&
    (!process.env.WORKOS_CLIENT_ID ||
      !process.env.WORKOS_API_KEY ||
      !process.env.WORKOS_COOKIE_PASSWORD)
  ) {
    const response = NextResponse.next({ request: { headers: forwardedHeaders } });
    return applyProxyResponseHeaders(request, response, csp, sessionCookieName);
  }

  const startedAt = performance.now();
  const origin = getTrustedAppOrigin(request);
  let transientRenewalFailure = false;
  const { session, headers } = await authkit(request, {
    redirectUri: `${origin}/callback`,
    onSessionRefreshError: ({ isTransient }) => {
      transientRenewalFailure = isTransient;
    },
  });

  // AuthKit clears invalid/corrupted/terminal-grant cookies with Max-Age=0, but preserves the
  // existing cookie without invoking onSessionRefreshError on a cold-instance JWKS outage.
  const hadSessionCookie = Boolean(request.cookies.get(sessionCookieName)?.value);
  const clearedSessionCookie = headers
    .getSetCookie()
    .some(
      (cookie) =>
        cookie.startsWith(`${sessionCookieName}=`) &&
        /(?:^|;\s*)Max-Age=0(?:;|$)/i.test(cookie)
    );
  const transientAuthOutage =
    transientRenewalFailure || (hadSessionCookie && !clearedSessionCookie);

  if (
    transientAuthOutage &&
    !session.user &&
    !hasBearerAuth(request) &&
    !AUTH_ROUTES.has(pathname)
  ) {
    const response = await respondToWorkOsOutage(
      request,
      startedAt,
      buildWorkOsOutagePayload('session_renewal')
    );
    // Keep any non-clearing session rotation without issuing OAuth verifier cookies.
    for (const cookie of headers.getSetCookie()) {
      if (
        cookie.startsWith(`${sessionCookieName}=`) &&
        !/(?:^|;\s*)Max-Age=0(?:;|$)/i.test(cookie)
      ) {
        response.headers.append('Set-Cookie', cookie);
      }
    }
    return applyProxyResponseHeaders(request, response, csp, sessionCookieName, true);
  }

  // Pass the CSP-enriched request headers into handleAuthkitHeaders so Next.js receives the nonce.
  const requestWithCsp = new NextRequest(request.url, {
    headers: forwardedHeaders,
    method: request.method,
  });
  const response = handleAuthkitHeaders(requestWithCsp, headers);
  return applyProxyResponseHeaders(request, response, csp, sessionCookieName);
}

export const config = {
  // Public metadata files and exact health/cron endpoints need no session middleware.
  matcher: [
    '/((?!_next/static|_next/image|favicon\\.ico$|icon\\.svg$|apple-icon\\.png$|opengraph-image$|manifest\\.webmanifest$|robots\\.txt$|sitemap\\.xml$|api/cron/prune-telemetry(?:/)?$|api/health(?:/)?$).*)',
  ],
};
