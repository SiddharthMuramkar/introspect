import { getTrustedAppOrigin } from '@/lib/auth/security';

/** Public address of the site, for link previews, robots.txt and the sitemap. */
export function getSiteUrl(): URL {
  const productionHost = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  if (!process.env.APP_ORIGIN && productionHost) return new URL(`https://${productionHost}`);
  return new URL(getTrustedAppOrigin());
}
