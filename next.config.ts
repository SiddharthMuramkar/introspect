import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  devIndicators: false,
  poweredByHeader: false,
  transpilePackages: ['@a2ui/react', '@a2ui/web_core'],
  async headers() {
    const isHttpsDeployment =
      process.env.VERCEL === '1' ||
      (process.env.NODE_ENV === 'production' &&
        (process.env.APP_ORIGIN?.trim().startsWith('https://') ?? false));
    const isNonProdVercel = Boolean(
      process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production'
    );

    const globalSecurityHeaders = [
      { key: 'X-Content-Type-Options', value: 'nosniff' },
      { key: 'X-Frame-Options', value: 'DENY' },
      { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
      {
        key: 'Permissions-Policy',
        value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()',
      },
      ...(isHttpsDeployment
        ? [{ key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' }]
        : []),
      ...(isNonProdVercel ? [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }] : []),
    ];

    const privateNoStoreRouteHeaders = [
      { key: 'Cache-Control', value: 'private, no-store, max-age=0' },
      { key: 'Vary', value: 'Cookie, Authorization' },
    ];

    const privateNoStorePageHeaders = [
      { key: 'Cache-Control', value: 'private, no-store, max-age=0' },
    ];

    const strictApiCspHeaders = [
      { key: 'Content-Security-Policy', value: "default-src 'none'; frame-ancestors 'none'" },
    ];

    return [
      {
        source: '/(.*)',
        headers: globalSecurityHeaders,
      },
      {
        source: '/lessons/:path*',
        headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }],
      },
      {
        source: '/api/health',
        headers: strictApiCspHeaders,
      },
      {
        source: '/api/cron/prune-telemetry',
        headers: strictApiCspHeaders,
      },
      {
        source: '/api/:path*',
        headers: privateNoStoreRouteHeaders,
      },
      {
        source: '/sign-in/google',
        headers: privateNoStoreRouteHeaders,
      },
      {
        source: '/callback',
        headers: privateNoStoreRouteHeaders,
      },
      {
        source: '/auth/:path*',
        headers: privateNoStoreRouteHeaders,
      },
      {
        source: '/sign-out',
        headers: privateNoStoreRouteHeaders,
      },
      // Do NOT set Vary on RSC page routes here (Next.js overwrites response Vary);
      // src/proxy.ts merges Vary safely for page requests.
      {
        source: '/sign-in',
        headers: privateNoStorePageHeaders,
      },
      {
        source: '/sign-up',
        headers: privateNoStorePageHeaders,
      },
      {
        source: '/verify-email',
        headers: privateNoStorePageHeaders,
      },
      {
        source: '/forgot-password',
        headers: privateNoStorePageHeaders,
      },
      {
        source: '/reset-password',
        headers: [
          ...privateNoStorePageHeaders,
          { key: 'Referrer-Policy', value: 'no-referrer' },
        ],
      },
    ];
  },
};

export default nextConfig;
