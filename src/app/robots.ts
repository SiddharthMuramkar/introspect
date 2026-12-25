import type { MetadataRoute } from 'next';
import { getSiteUrl } from '@/lib/site-url';

export const dynamic = 'force-dynamic';

export default function robots(): MetadataRoute.Robots {
  if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') {
    return {
      rules: { userAgent: '*', disallow: '/' },
    };
  }

  return {
    rules: {
      userAgent: '*',
      allow: ['/', '/course/overview'],
      disallow: [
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
      ],
    },
    sitemap: new URL('/sitemap.xml', getSiteUrl()).href,
  };
}
