import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import nextConfig from '../../next.config';
import proxy, { config as proxyConfig } from '@/proxy';
import { getSiteUrl } from '@/lib/site-url';
import robots, * as robotsModule from '@/app/robots';
import sitemap, * as sitemapModule from '@/app/sitemap';
import NotFound, * as notFoundModule from '@/app/not-found';
import ErrorPage from '@/app/error';
import AuthLayout from '@/app/(auth)/layout';
import * as resetPasswordPage from '@/app/(auth)/reset-password/page';
import * as verifyEmailPage from '@/app/(auth)/verify-email/page';
import * as forgotPasswordPage from '@/app/(auth)/forgot-password/page';
import { ResetPasswordForm } from '@/app/(auth)/_components/AuthForms';
import { TopNav } from '@/components/chrome/TopNav';
import { signOutAndPurgeDrafts } from '@/lib/auth/client-storage';

const mockedHeaders = vi.hoisted(() => ({ current: new Headers() }));
const mockedRedirect = vi.hoisted(() => vi.fn((url: string) => {
  throw Object.assign(new Error('NEXT_REDIRECT'), { digest: `NEXT_REDIRECT;replace;${url};307;` });
}));

vi.mock('next/font/google', () => ({
  Hanken_Grotesk: () => ({ variable: '--font-hanken-grotesk' }),
  JetBrains_Mono: () => ({ variable: '--font-jetbrains-mono' }),
}));

vi.mock('next/headers', () => ({
  headers: async () => mockedHeaders.current,
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/course',
  redirect: mockedRedirect,
}));

describe('next.config.ts security, cache, and robots headers', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('disables X-Powered-By and sets security + cache headers without Vary on RSC auth pages', async () => {
    expect(nextConfig.poweredByHeader).toBe(false);
    expect(typeof nextConfig.headers).toBe('function');

    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('VERCEL', '');
    vi.stubEnv('VERCEL_ENV', '');
    vi.stubEnv('APP_ORIGIN', 'http://127.0.0.1:3199');

    const rules = await nextConfig.headers!();
    const bySource = (src: string) => {
      const matching = rules.filter((r) => r.source === src).flatMap((r) => r.headers);
      return Object.fromEntries(matching.map((h) => [h.key.toLowerCase(), h.value]));
    };

    const allHeaders = bySource('/(.*)');
    expect(allHeaders['x-content-type-options']).toBe('nosniff');
    expect(allHeaders['x-frame-options']).toBe('DENY');
    expect(allHeaders['referrer-policy']).toBe('strict-origin-when-cross-origin');
    expect(allHeaders['permissions-policy']).toContain('camera=()');
    // HSTS must NOT be emitted on plain HTTP loopback
    expect(allHeaders['strict-transport-security']).toBeUndefined();
    expect(allHeaders['x-robots-tag']).toBeUndefined();

    // /lessons/:path* is always noindex, nofollow (even when global preview X-Robots-Tag is off)
    expect(bySource('/lessons/:path*')['x-robots-tag']).toBe('noindex, nofollow');

    // /reset-password overrides Referrer-Policy
    expect(bySource('/reset-password')['referrer-policy']).toBe('no-referrer');

    // Proxy-excluded API endpoints get strict CSP
    expect(bySource('/api/health')['content-security-policy']).toBe(
      "default-src 'none'; frame-ancestors 'none'"
    );
    expect(bySource('/api/cron/prune-telemetry')['content-security-policy']).toBe(
      "default-src 'none'; frame-ancestors 'none'"
    );

    // Route handlers get Cache-Control: private, no-store, max-age=0 + Vary: Cookie, Authorization
    for (const routeSrc of ['/api/:path*', '/sign-in/google', '/callback', '/auth/:path*', '/sign-out']) {
      const h = bySource(routeSrc);
      expect(h['cache-control'], routeSrc).toBe('private, no-store, max-age=0');
      expect(h['vary'], routeSrc).toBe('Cookie, Authorization');
    }

    // RSC auth pages get Cache-Control: private, no-store, max-age=0 and MUST NOT set Vary in next.config.ts
    for (const authPageSrc of ['/sign-in', '/sign-up', '/verify-email', '/forgot-password', '/reset-password']) {
      const h = bySource(authPageSrc);
      expect(h['cache-control'], authPageSrc).toBe('private, no-store, max-age=0');
      expect(h['vary'], authPageSrc).toBeUndefined();
    }
  });

  it('emits HSTS on HTTPS Vercel/production deployments and X-Robots-Tag on non-prod Vercel previews', async () => {
    vi.stubEnv('VERCEL', '1');
    vi.stubEnv('VERCEL_ENV', 'preview');
    const rules = await nextConfig.headers!();
    const allHeaders = Object.fromEntries(
      rules
        .filter((r) => r.source === '/(.*)')
        .flatMap((r) => r.headers)
        .map((h) => [h.key.toLowerCase(), h.value])
    );
    expect(allHeaders['strict-transport-security']).toBe('max-age=63072000; includeSubDomains');
    expect(allHeaders['x-robots-tag']).toBe('noindex, nofollow');

    // In production Vercel, global X-Robots-Tag is omitted while /lessons/:path* stays noindex, nofollow
    vi.stubEnv('VERCEL_ENV', 'production');
    const prodRules = await nextConfig.headers!();
    const prodBySource = (src: string) =>
      Object.fromEntries(
        prodRules
          .filter((r) => r.source === src)
          .flatMap((r) => r.headers)
          .map((h) => [h.key.toLowerCase(), h.value])
      );
    expect(prodBySource('/(.*)')['x-robots-tag']).toBeUndefined();
    expect(prodBySource('/lessons/:path*')['x-robots-tag']).toBe('noindex, nofollow');
  });
});

describe('src/proxy.ts matcher, nonce CSP, Cache-Control/Vary, and X-Robots-Tag', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('excludes /api/health, public metadata routes, and exact /favicon.ico while still matching /faviconXico/anything and /opengraph-image/other', () => {
    const matcherRe = new RegExp(`^${proxyConfig.matcher[0]}$`);
    expect(matcherRe.test('/api/health')).toBe(false);
    expect(matcherRe.test('/api/health/')).toBe(false);
    expect(matcherRe.test('/opengraph-image')).toBe(false);
    expect(matcherRe.test('/opengraph-image/other')).toBe(true);
    expect(matcherRe.test('/favicon.ico')).toBe(false);
    expect(matcherRe.test('/icon.svg')).toBe(false);
    expect(matcherRe.test('/apple-icon.png')).toBe(false);
    expect(matcherRe.test('/opengraph-image')).toBe(false);
    expect(matcherRe.test('/manifest.webmanifest')).toBe(false);
    expect(matcherRe.test('/faviconXico/anything')).toBe(true);
    expect(matcherRe.test('/opengraph-image/nested')).toBe(true);
    expect(matcherRe.test('/api/lesson/drafts')).toBe(true);
    expect(matcherRe.test('/lessons/topic-1-1-lesson-1')).toBe(true);
  });

  it('sets unique per-request nonce CSP on both forwarded request headers and response, gating upgrade-insecure-requests on HTTPS', async () => {
    vi.stubEnv('WORKOS_CLIENT_ID', '');
    vi.stubEnv('WORKOS_API_KEY', '');
    vi.stubEnv('WORKOS_COOKIE_PASSWORD', '');
    vi.stubEnv('APP_ORIGIN', '');

    const httpRes1 = await proxy(new NextRequest('http://127.0.0.1:3199/lessons/topic-1-1-lesson-1'));
    const httpRes2 = await proxy(new NextRequest('http://127.0.0.1:3199/lessons/topic-1-1-lesson-1'));

    const csp1 = httpRes1.headers.get('content-security-policy');
    const csp2 = httpRes2.headers.get('content-security-policy');
    expect(csp1).toBeTruthy();
    expect(csp2).toBeTruthy();
    expect(csp1).not.toBe(csp2);
    expect(csp1).toMatch(/'sha256-[A-Za-z0-9+/]+={0,2}'/);
    expect(csp1).toContain("'strict-dynamic'");
    expect(csp1).toContain("frame-ancestors 'none'");
    expect(csp1).toContain("form-action 'self'");
    expect(csp1).toContain("object-src 'none'");
    expect(csp1).not.toContain('upgrade-insecure-requests');
    // Next.js 16 reads nonce from forwarded incoming content-security-policy header
    expect(httpRes1.headers.get('x-middleware-request-content-security-policy')).toBe(csp1);

    const httpsRes = await proxy(
      new NextRequest('https://app.example/lessons/topic-1-1-lesson-1', {
        headers: { 'x-forwarded-proto': 'https' },
      })
    );
    expect(httpsRes.headers.get('content-security-policy')).toContain('upgrade-insecure-requests');
  });

  it('sets private no-store Cache-Control and merged Vary on /api/* Bearer and returning guest cookie requests', async () => {
    vi.stubEnv('WORKOS_CLIENT_ID', '');
    vi.stubEnv('WORKOS_API_KEY', '');
    vi.stubEnv('WORKOS_COOKIE_PASSWORD', '');
    vi.stubEnv('APP_ORIGIN', '');

    const bearerRes = await proxy(
      new NextRequest('https://app.example/api/lesson/drafts', {
        headers: { authorization: 'Bearer test-token' },
      })
    );
    expect(bearerRes.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    const bearerVary = (bearerRes.headers.get('vary') ?? '').toLowerCase();
    expect(bearerVary).toContain('cookie');
    expect(bearerVary).toContain('authorization');

    const guestRes = await proxy(
      new NextRequest('https://app.example/api/lesson/session?lessonId=topic-1-1-lesson-1', {
        headers: { cookie: 'introspect-guest-session=signed.cookie' },
      })
    );
    expect(guestRes.headers.get('cache-control')).toBe('private, no-store, max-age=0');
    const guestVary = (guestRes.headers.get('vary') ?? '').toLowerCase();
    expect(guestVary).toContain('cookie');
    expect(guestVary).toContain('authorization');
  });

  it('sets private no-store Cache-Control and Vary: Cookie, Authorization on / and /course/overview when introspect-exam cookie is present (#220)', async () => {
    vi.stubEnv('WORKOS_CLIENT_ID', '');
    vi.stubEnv('WORKOS_API_KEY', '');
    vi.stubEnv('WORKOS_COOKIE_PASSWORD', '');
    vi.stubEnv('APP_ORIGIN', '');

    // Bare visitor request without introspect-exam does not force private no-store
    const bareHomeRes = await proxy(new NextRequest('https://app.example/'));
    expect(bareHomeRes.headers.get('cache-control')).toBeNull();

    for (const pathname of ['/', '/course/overview']) {
      const res = await proxy(
        new NextRequest(`https://app.example${pathname}`, {
          headers: { cookie: 'introspect-exam=demo-f' },
        })
      );
      expect(res.headers.get('cache-control'), pathname).toBe('private, no-store, max-age=0');
      const vary = (res.headers.get('vary') ?? '').toLowerCase();
      expect(vary, pathname).toContain('cookie');
      expect(vary, pathname).toContain('authorization');
    }
  });

  it('emits X-Robots-Tag: noindex, nofollow on non-prod VERCEL_ENV and omits it in production (via real AuthKit path with CSP forwarding)', async () => {
    vi.resetModules();
    vi.stubEnv('WORKOS_CLIENT_ID', 'client_robots_proxy_fixture');
    vi.stubEnv('WORKOS_API_KEY', 'sk_test_robots_proxy_fixture');
    vi.stubEnv('WORKOS_COOKIE_PASSWORD', 'robots-proxy-fixture-cookie-password-32ch');
    vi.stubEnv('APP_ORIGIN', '');
    const { default: authkitProxy } = await import('@/proxy');

    vi.stubEnv('VERCEL_ENV', 'preview');
    const previewRes = await authkitProxy(new NextRequest('https://preview.vercel.app/'));
    expect(previewRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const previewCsp = previewRes.headers.get('content-security-policy');
    expect(previewCsp).toContain("'strict-dynamic'");
    expect(previewRes.headers.get('x-middleware-request-content-security-policy')).toBe(previewCsp);

    vi.stubEnv('VERCEL_ENV', 'production');
    const prodRes = await authkitProxy(new NextRequest('https://app.example/'));
    expect(prodRes.headers.get('x-robots-tag')).toBeNull();
    expect(prodRes.headers.get('content-security-policy')).toContain('upgrade-insecure-requests');
  });
});

describe('site-url, robots, sitemap, layout metadata, and error/not-found/auth chrome', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('getSiteUrl validates APP_ORIGIN before preferring it over VERCEL_PROJECT_PRODUCTION_URL', () => {
    vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'introspect-psi.vercel.app');

    vi.stubEnv('APP_ORIGIN', '   ');
    expect(getSiteUrl().href).toBe('https://introspect-psi.vercel.app/');

    vi.stubEnv('APP_ORIGIN', 'introspect-psi.vercel.app');
    expect(getSiteUrl().href).toBe('https://introspect-psi.vercel.app/');

    vi.stubEnv('APP_ORIGIN', 'https://custom.example.org');
    expect(getSiteUrl().href).toBe('https://custom.example.org/');
  });

  it('robots.ts and sitemap.ts are force-dynamic, block previews, disallow internal/auth/lesson routes, and gate /sign-up on AUTH_SIGN_UP_ENABLED', async () => {
    expect((robotsModule as { dynamic?: string }).dynamic).toBe('force-dynamic');
    expect((sitemapModule as { dynamic?: string }).dynamic).toBe('force-dynamic');

    vi.stubEnv('APP_ORIGIN', 'https://introspect.example');

    // Preview blocks all indexing and emits empty sitemap
    vi.stubEnv('VERCEL_ENV', 'preview');
    expect(robots()).toEqual({ rules: { userAgent: '*', disallow: '/' } });
    expect(await sitemap()).toEqual([]);

    // Production disallows internal/lesson/auth paths and respects AUTH_SIGN_UP_ENABLED
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('AUTH_SIGN_UP_ENABLED', '');
    const prodRobots = robots();
    expect(prodRobots.sitemap).toBe('https://introspect.example/sitemap.xml');
    const rule = Array.isArray(prodRobots.rules) ? prodRobots.rules[0] : prodRobots.rules;
    const allowed = Array.isArray(rule.allow) ? rule.allow : [rule.allow];
    expect(allowed).toEqual(['/', '/course/overview']);
    const disallowed = Array.isArray(rule.disallow) ? rule.disallow : [rule.disallow];
    for (const p of [
      '/api/',
      '/attempts/',
      '/lessons/',
      '/course',
      '/topics/',
      '/mocks/',
      '/callback',
      '/auth/',
      '/sign-out',
      '/verify-email',
      '/forgot-password',
      '/reset-password',
    ]) {
      expect(disallowed).toContain(p);
    }

    expect((await sitemap()).map((e) => e.url)).toEqual([
      'https://introspect.example/',
      'https://introspect.example/course/overview',
      'https://introspect.example/sign-in',
    ]);

    vi.stubEnv('AUTH_SIGN_UP_ENABLED', 'true');
    expect((await sitemap()).map((e) => e.url)).toEqual([
      'https://introspect.example/',
      'https://introspect.example/course/overview',
      'https://introspect.example/sign-in',
      'https://introspect.example/sign-up',
    ]);
  });

  it('layout.tsx exports generateMetadata with Introclaude branding, non-prod noindex, and renders Skip to main content link', async () => {
    const layoutMod = await import('@/app/layout');
    expect(typeof (layoutMod as { generateMetadata?: unknown }).generateMetadata).toBe('function');

    vi.stubEnv('APP_ORIGIN', 'https://introclaude.online');
    vi.stubEnv('VERCEL_ENV', 'preview');
    const previewMeta = await (
      layoutMod as unknown as { generateMetadata: () => Promise<Record<string, unknown>> }
    ).generateMetadata();
    expect(previewMeta.robots).toEqual({ index: false, follow: false });

    vi.stubEnv('VERCEL_ENV', 'production');
    const prodMeta = await (
      layoutMod as unknown as { generateMetadata: () => Promise<Record<string, unknown>> }
    ).generateMetadata();
    expect(prodMeta.robots).toBeUndefined();
    expect(prodMeta.applicationName).toBe('Introclaude');
    expect(prodMeta.title).toEqual({
      default: 'Introclaude · Claude Certified Architect exam prep',
      template: '%s · Introclaude',
    });
    expect(prodMeta.openGraph).toMatchObject({
      type: 'website',
      siteName: 'Introclaude',
      title: 'Introclaude · Claude Certified Architect exam prep',
      images: [
        {
          url: '/opengraph-image',
          width: 1200,
          height: 630,
          alt: 'Introclaude: practice for the Claude Certified Architect exam',
        },
      ],
    });
    expect(prodMeta.twitter).toMatchObject({
      card: 'summary_large_image',
      images: [
        {
          url: '/opengraph-image',
          width: 1200,
          height: 630,
          alt: 'Introclaude: practice for the Claude Certified Architect exam',
        },
      ],
    });

    const html = renderToStaticMarkup(
      React.createElement(layoutMod.default, null, React.createElement('main', { id: 'main-content' }, 'Body'))
    );
    expect(html).toContain('href="#main-content"');
    expect(html).toContain('Skip to main content');
  });

  it('not-found.tsx is force-dynamic and not-found/error/global-error/auth-layout include SiteFooter and #main-content', async () => {
    expect((notFoundModule as { dynamic?: string }).dynamic).toBe('force-dynamic');

    const notFoundHtml = renderToStaticMarkup(React.createElement(NotFound));
    expect(notFoundHtml).toContain('id="main-content"');
    expect(notFoundHtml).toContain('mailto:support@introclaude.online');

    const errorHtml = renderToStaticMarkup(
      React.createElement(ErrorPage, { error: new Error('boom'), retry: () => {} })
    );
    expect(errorHtml).toContain('id="main-content"');
    expect(errorHtml).toContain('mailto:support@introclaude.online');

    const authLayoutHtml = renderToStaticMarkup(
      React.createElement(AuthLayout, null, React.createElement('div', null, 'Form'))
    );
    expect(authLayoutHtml).toContain('id="main-content"');
    expect(authLayoutHtml).toContain('mailto:support@introclaude.online');

    const globalErrorMod = await import('@/app/global-error');
    const globalErrorHtml = renderToStaticMarkup(
      React.createElement(globalErrorMod.default, {
        error: new Error('root crash'),
        reset: () => {},
        retry: () => {},
      })
    );
    expect(globalErrorHtml).toContain('<html');
    expect(globalErrorHtml).toContain('id="main-content"');
    expect(globalErrorHtml).toContain('Introclaude');
    expect(globalErrorHtml).toContain('Something went wrong');
    expect(globalErrorHtml).toContain('mailto:support@introclaude.online');
    expect(globalErrorHtml).not.toMatch(/introspect/i);
  });

  it('auth reset/verify/forgot pages declare noindex robots metadata and ResetPasswordForm mounts persistent status region', () => {
    expect(resetPasswordPage.metadata.robots).toEqual({ index: false, follow: false });
    expect(verifyEmailPage.metadata.robots).toEqual({ index: false, follow: false });
    expect(forgotPasswordPage.metadata.robots).toEqual({ index: false, follow: false });

    const html = renderToStaticMarkup(
      React.createElement(ResetPasswordForm, { token: 'reset_tok_123' })
    );
    expect(html).toContain('role="status"');
  });

  it('signOutAndPurgeDrafts preserves local drafts and does not navigate on sign-out failure, and purges+navigates on 200', async () => {
    const store = new Map<string, string>([['introspect:draft:1', '{"text":"keep me"}']]);
    const fakeStorage = {
      get length() {
        return store.size;
      },
      key: (idx: number) => Array.from(store.keys())[idx] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
    };
    const assign = vi.fn();
    try {
      vi.stubGlobal('window', {
        localStorage: fakeStorage,
        sessionStorage: fakeStorage,
        location: { assign },
      });

      // 1. Server 500 with object error body: drafts remain intact, no redirect, returns { ok: false, error }
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(JSON.stringify({ error: { message: 'Temporary sign-out failure' } }), {
            status: 500,
            headers: { 'content-type': 'application/json' },
          })
        )
      );
      const failRes = await signOutAndPurgeDrafts({ redirectTo: '/' });
      expect(failRes).toMatchObject({ ok: false });
      expect(typeof failRes?.error).toBe('string');
      expect(failRes?.error).not.toContain('[object Object]');
      expect(store.get('introspect:draft:1')).toBe('{"text":"keep me"}');
      expect(assign).not.toHaveBeenCalled();

      // 2. Network rejection: drafts remain intact, no redirect, returns { ok: false }
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => {
          throw new TypeError('Failed to fetch');
        })
      );
      const netFailRes = await signOutAndPurgeDrafts({ redirectTo: '/' });
      expect(netFailRes).toMatchObject({ ok: false });
      expect(store.get('introspect:draft:1')).toBe('{"text":"keep me"}');
      expect(assign).not.toHaveBeenCalled();

      // 3. Server 200 OK: purges drafts and navigates to server redirectTo
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          new Response(JSON.stringify({ ok: true, redirectTo: '/signed-out' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
        )
      );
      const okRes = await signOutAndPurgeDrafts({ redirectTo: '/' });
      expect(okRes).toEqual({ ok: true });
      expect(store.size).toBe(0);
      expect(assign).toHaveBeenCalledWith('/signed-out');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('TopNav mounts an accessible alert region inside the account menu for sign-out errors', () => {
    const html = renderToStaticMarkup(
      React.createElement(TopNav, { learnerEmail: 'learner@example.test' })
    );
    expect(html).toContain('data-testid="account-menu"');
    expect(html).toMatch(/id="account-menu-[^"]+"/);
    expect(html).toContain('role="alert"');
  });

  it('HomePage (src/app/page.tsx) redirects non-canonical hosts to APP_ORIGIN while skipping preview *.vercel.app', async () => {
    const { default: HomePage } = await import('@/app/page');
    mockedRedirect.mockClear();
    vi.stubEnv('APP_ORIGIN', 'https://app.example');
    vi.stubEnv('VERCEL_ENV', 'production');
    mockedHeaders.current = new Headers({ host: 'www.other.example' });

    await expect(HomePage()).rejects.toMatchObject({
      digest: 'NEXT_REDIRECT;replace;https://app.example/;307;',
    });
    expect(mockedRedirect).toHaveBeenCalledWith('https://app.example/');

    // Preview *.vercel.app must not redirect
    mockedRedirect.mockClear();
    vi.stubEnv('VERCEL_ENV', 'preview');
    mockedHeaders.current = new Headers({ host: 'introspect-pr.vercel.app' });
    vi.stubEnv('WORKOS_CLIENT_ID', '');
    vi.stubEnv('WORKOS_COOKIE_PASSWORD', '');
    const el = await HomePage();
    expect(el).toBeTruthy();
    expect(mockedRedirect).not.toHaveBeenCalled();
  });
});
