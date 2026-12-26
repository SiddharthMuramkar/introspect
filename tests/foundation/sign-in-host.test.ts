import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET as signInGet } from '@/app/(auth)/sign-in/google/route';
import proxy from '@/proxy';
import { canonicalUrl } from '@/lib/auth/request-context';
import { resetAllTestAdapters, setWorkOsTestAdapter } from '@/lib/testing/adapters';

const signIn = (host: string, path: string, headers?: HeadersInit) => {
  const h = new Headers(headers);
  h.set('host', host);
  return signInGet(new Request(`https://${host}${path}`, { headers: h }));
};

describe('canonical host normalization and redirects', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    resetAllTestAdapters();
  });

  describe('canonicalUrl helper', () => {
    it('returns null when APP_ORIGIN is unset or invalid', () => {
      vi.stubEnv('APP_ORIGIN', '');
      expect(canonicalUrl(new Headers({ host: 'app.example:443', 'x-forwarded-proto': 'https' }), '/sign-in')).toBeNull();

      vi.stubEnv('APP_ORIGIN', 'not-a-url');
      expect(canonicalUrl(new Headers({ host: 'other.example' }), '/sign-in')).toBeNull();
    });

    it('normalizes case and default ports (:443 for https, :80 for http) without looping', () => {
      vi.stubEnv('APP_ORIGIN', 'https://app.example');
      expect(canonicalUrl(new Headers({ host: 'APP.EXAMPLE' }), '/sign-in')).toBeNull();
      expect(canonicalUrl(new Headers({ host: 'app.example:443' }), '/sign-in')).toBeNull();
      expect(canonicalUrl(new Headers({ 'x-forwarded-host': 'APP.EXAMPLE:443, proxy.internal', host: 'internal' }), '/sign-in')).toBeNull();
      expect(canonicalUrl(new Headers({ host: 'app.example:8443' }), '/sign-in')).toBe('https://app.example/sign-in');

      vi.stubEnv('APP_ORIGIN', 'http://app.example');
      expect(canonicalUrl(new Headers({ host: 'app.example:80' }), '/sign-in')).toBeNull();
      expect(canonicalUrl(new Headers({ host: 'app.example:8080' }), '/sign-in')).toBe('http://app.example/sign-in');
    });

    it('sanitizes unsafe redirect paths before resolving against APP_ORIGIN', () => {
      vi.stubEnv('APP_ORIGIN', 'https://app.example');
      expect(canonicalUrl(new Headers({ host: 'www.other.example' }), '//evil.example/steal')).toBe('https://app.example/');
      expect(canonicalUrl(new Headers({ host: 'www.other.example' }), 'https://evil.example/steal')).toBe('https://app.example/');
    });
  });

  describe('/sign-in/google host and outage behavior', () => {
    it('starts sign-in on APP_ORIGIN with private no-store headers', async () => {
      vi.stubEnv('APP_ORIGIN', 'https://app.example');
      const res = await signIn('www.other.example', '/sign-in/google?returnTo=%2Fmocks');
      expect(res.status).toBe(307);
      const location = new URL(res.headers.get('location')!);
      expect(`${location.origin}${location.pathname}`).toBe('https://app.example/sign-in/google');
      expect(location.searchParams.get('returnTo')).toBe('/mocks');
      expect(res.headers.getSetCookie()).toEqual([]);
      expect(res.headers.get('cache-control')).toBe('private, no-store, max-age=0');
      expect(res.headers.get('vary')).toContain('Cookie');
    });

    it.each(['//evil.example/x', 'https://evil.example/x', '/\\evil.example'])(
      'does not forward the unsafe returnTo %s',
      async (returnTo) => {
        vi.stubEnv('APP_ORIGIN', 'https://app.example');
        const res = await signIn(
          'www.other.example',
          `/sign-in/google?returnTo=${encodeURIComponent(returnTo)}`
        );
        const location = new URL(res.headers.get('location')!);
        expect(location.origin).toBe('https://app.example');
        expect(location.searchParams.get('returnTo')).toBe('/course');
      }
    );

    it.each(['app.example', 'APP.EXAMPLE', 'app.example:443'])(
      'goes straight to WorkOS on canonical host %s without looping and sets no-store headers',
      async (host) => {
        vi.stubEnv('APP_ORIGIN', 'https://app.example');
        setWorkOsTestAdapter({ getSignInUrl: async () => 'https://workos.example/authorize' });
        const res = await signIn(host, '/sign-in/google');
        // The provider=GoogleOAuth parameter is checked against real AuthKit in auth-flows.test.ts.
        expect(res.headers.get('location')).toBe('https://workos.example/authorize');
        expect(res.headers.get('cache-control')).toBe('private, no-store, max-age=0');
        expect(res.headers.get('vary')).toContain('Cookie');
      }
    );

    it('redirects HTML browsers to /sign-in?error=service_unavailable on WorkOS outage while returning 503 JSON for non-HTML callers', async () => {
      vi.stubEnv('APP_ORIGIN', 'https://app.example');
      setWorkOsTestAdapter({
        getSignInUrl: async () => {
          throw new TypeError('fetch failed', {
            cause: Object.assign(new Error('socket closed'), { code: 'ECONNRESET' }),
          });
        },
      });

      const browserRes = await signIn('app.example', '/sign-in/google?returnTo=%2Fmocks', {
        accept: 'text/html,application/xhtml+xml',
      });
      expect(browserRes.status).toBe(302);
      const loc = new URL(browserRes.headers.get('location')!);
      expect(`${loc.origin}${loc.pathname}`).toBe('https://app.example/sign-in');
      expect(loc.searchParams.get('error')).toBe('service_unavailable');
      expect(loc.searchParams.get('returnTo')).toBe('/mocks');
      expect(browserRes.headers.get('cache-control')).toBe('private, no-store, max-age=0');

      const apiRes = await signIn('app.example', '/sign-in/google?returnTo=%2Fmocks', {
        accept: 'application/json',
      });
      expect(apiRes.status).toBe(503);
      expect(await apiRes.json()).toMatchObject({ code: 'AUTH_PROVIDER_UNAVAILABLE' });
    });
  });

  describe('proxy() canonical host redirects', () => {
    it('returns 307 to APP_ORIGIN for GET / and GET /lessons/... on alternate hosts, and sets no-referrer on /reset-password', async () => {
      vi.stubEnv('APP_ORIGIN', 'https://app.example');
      vi.stubEnv('WORKOS_CLIENT_ID', '');
      vi.stubEnv('WORKOS_API_KEY', '');
      vi.stubEnv('WORKOS_COOKIE_PASSWORD', '');

      const homeRes = await proxy(
        new NextRequest('https://www.other.example/', {
          headers: { host: 'www.other.example' },
        })
      );
      expect(homeRes.status).toBe(307);
      expect(homeRes.headers.get('location')).toBe('https://app.example/');
      expect(homeRes.headers.get('cache-control')).toBe('private, no-store, max-age=0');
      expect(homeRes.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");

      const lessonRes = await proxy(
        new NextRequest('https://www.other.example/lessons/topic-1-1-lesson-1?step=2', {
          headers: { host: 'www.other.example' },
        })
      );
      expect(lessonRes.status).toBe(307);
      expect(lessonRes.headers.get('location')).toBe(
        'https://app.example/lessons/topic-1-1-lesson-1?step=2'
      );

      const resetRes = await proxy(
        new NextRequest('https://www.other.example/reset-password?token=abc', {
          headers: { host: 'www.other.example' },
        })
      );
      expect(resetRes.status).toBe(307);
      expect(resetRes.headers.get('referrer-policy')).toBe('no-referrer');
    });

    it('does not redirect /api/*, /callback, /auth/callback, /sign-in/google, /sign-out, canonical uppercase/:443 hosts, preview *.vercel.app, or when APP_ORIGIN is unset', async () => {
      vi.stubEnv('APP_ORIGIN', 'https://app.example');
      vi.stubEnv('WORKOS_CLIENT_ID', '');
      vi.stubEnv('WORKOS_API_KEY', '');
      vi.stubEnv('WORKOS_COOKIE_PASSWORD', '');

      for (const path of ['/api/lesson/session', '/callback', '/auth/callback', '/sign-in/google', '/sign-out']) {
        const res = await proxy(
          new NextRequest(`https://www.other.example${path}`, {
            headers: { host: 'www.other.example' },
          })
        );
        expect(res.status, path).not.toBe(307);
      }

      for (const host of ['APP.EXAMPLE', 'app.example:443']) {
        const res = await proxy(
          new NextRequest('https://app.example/lessons/topic-1-1-lesson-1', {
            headers: { host },
          })
        );
        expect(res.status, host).toBe(200);
      }

      // Skip redirecting *.vercel.app on Vercel preview deployments (exercises real AuthKit path too)
      vi.resetModules();
      vi.stubEnv('WORKOS_CLIENT_ID', 'client_preview_host_fixture');
      vi.stubEnv('WORKOS_API_KEY', 'sk_test_preview_host_fixture');
      vi.stubEnv('WORKOS_COOKIE_PASSWORD', 'preview-host-fixture-cookie-password-32ch');
      vi.stubEnv('VERCEL_ENV', 'preview');
      const { default: previewProxy } = await import('@/proxy');

      const previewVercelRes = await previewProxy(
        new NextRequest('https://introspect-git-feat.vercel.app/lessons/topic-1-1-lesson-1', {
          headers: { host: 'introspect-git-feat.vercel.app' },
        })
      );
      expect(previewVercelRes.status).toBe(200);

      // Still redirect custom alternate domains on preview
      const previewCustomRes = await previewProxy(
        new NextRequest('https://www.other.example/lessons/topic-1-1-lesson-1', {
          headers: { host: 'www.other.example' },
        })
      );
      expect(previewCustomRes.status).toBe(307);

      // In production, *.vercel.app IS redirected if APP_ORIGIN is custom domain
      vi.stubEnv('VERCEL_ENV', 'production');
      const prodVercelRes = await previewProxy(
        new NextRequest('https://introspect-psi.vercel.app/lessons/topic-1-1-lesson-1', {
          headers: { host: 'introspect-psi.vercel.app' },
        })
      );
      expect(prodVercelRes.status).toBe(307);

      // No-op when APP_ORIGIN is unset
      vi.stubEnv('VERCEL_ENV', '');
      vi.stubEnv('APP_ORIGIN', '');
      const unsetRes = await previewProxy(
        new NextRequest('https://www.other.example/lessons/topic-1-1-lesson-1', {
          headers: { host: 'www.other.example' },
        })
      );
      expect(unsetRes.status).toBe(200);
    });

    it('redirects production introspect-psi.vercel.app page requests to introclaude.online with exact path and query while excluding /api/health', async () => {
      vi.resetModules();
      vi.stubEnv('APP_ORIGIN', 'https://introclaude.online');
      vi.stubEnv('VERCEL_ENV', 'production');
      vi.stubEnv('WORKOS_CLIENT_ID', 'client_prod_host_fixture');
      vi.stubEnv('WORKOS_API_KEY', 'sk_test_prod_host_fixture');
      vi.stubEnv('WORKOS_COOKIE_PASSWORD', 'prod-host-fixture-cookie-password-32char');
      const { default: prodProxy, config: prodProxyConfig } = await import('@/proxy');

      for (const pathWithQuery of [
        '/',
        '/lessons/topic-1-1-lesson-1',
        '/course/overview?foo=1',
      ]) {
        const res = await prodProxy(
          new NextRequest(`https://introspect-psi.vercel.app${pathWithQuery}`, {
            headers: { host: 'introspect-psi.vercel.app' },
          })
        );
        expect(res.status, pathWithQuery).toBe(307);
        expect(res.headers.get('location'), pathWithQuery).toBe(
          `https://introclaude.online${pathWithQuery}`
        );
        expect(res.headers.get('cache-control'), pathWithQuery).toBe(
          'private, no-store, max-age=0'
        );
      }

      // Canonical host serves directly without redirecting
      const canonicalRes = await prodProxy(
        new NextRequest('https://introclaude.online/course/overview?foo=1', {
          headers: { host: 'introclaude.online' },
        })
      );
      expect(canonicalRes.status).toBe(200);

      // /api/health is excluded by proxy.ts matcher and never redirected on either host
      const matcherRe = new RegExp(`^${prodProxyConfig.matcher[0]}$`);
      expect(matcherRe.test('/api/health')).toBe(false);
      expect(matcherRe.test('/api/health/')).toBe(false);
      expect(matcherRe.test('/')).toBe(true);
      expect(matcherRe.test('/lessons/topic-1-1-lesson-1')).toBe(true);
      expect(matcherRe.test('/course/overview')).toBe(true);

      for (const host of ['introspect-psi.vercel.app', 'introclaude.online']) {
        const healthRes = await prodProxy(
          new NextRequest(`https://${host}/api/health`, {
            headers: { host },
          })
        );
        expect(healthRes.status, host).not.toBe(307);
      }
    });
  });
});
