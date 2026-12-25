import { getTrustedAppOrigin } from '@/lib/auth/security';

/** Public address of the site, for link previews, robots.txt and the sitemap. */
export function getSiteUrl(): URL {
  const configured = process.env.APP_ORIGIN?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return new URL(parsed.origin);
      }
    } catch {
      // Fall through to VERCEL_PROJECT_PRODUCTION_URL when APP_ORIGIN is malformed
    }
  }
  const productionHost = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (productionHost) {
    try {
      const parsed = new URL(`https://${productionHost}`);
      return new URL(parsed.origin);
    } catch {
      // Fall through to trusted origin fallback
    }
  }
  return new URL(getTrustedAppOrigin());
}
