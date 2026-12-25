import type { MetadataRoute } from 'next';
import { isSignUpEnabled } from '@/lib/auth/sign-up-policy';
import { getSiteUrl } from '@/lib/site-url';

export const dynamic = 'force-dynamic';

/** Only the pages that anyone can open without an account. */
export default function sitemap(): MetadataRoute.Sitemap {
  if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') {
    return [];
  }
  const siteUrl = getSiteUrl();
  const paths = ['/', '/course/overview', '/sign-in', ...(isSignUpEnabled() ? ['/sign-up'] : [])];
  return paths.map((path) => ({ url: new URL(path, siteUrl).href }));
}
