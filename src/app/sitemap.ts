import type { MetadataRoute } from 'next';
import { getSiteUrl } from '@/lib/site-url';

/** Only the pages that anyone can open without an account. */
export default function sitemap(): MetadataRoute.Sitemap {
  return ['/', '/sign-in', '/sign-up'].map((path) => ({ url: new URL(path, getSiteUrl()).href }));
}
