import type { MetadataRoute } from 'next';
import { isSignUpEnabled } from '@/lib/auth/sign-up-policy';
import { loadVisitorLiveExamsSafe } from '@/lib/course/page-metadata';
import { getSiteUrl } from '@/lib/site-url';

export const dynamic = 'force-dynamic';

/** Only the pages that anyone can open without an account. */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') {
    return [];
  }
  const siteUrl = getSiteUrl();
  const basePaths = ['/', '/course/overview', '/sign-in', ...(isSignUpEnabled() ? ['/sign-up'] : [])];
  const liveExams = await loadVisitorLiveExamsSafe();
  const examOverviewPaths =
    liveExams.length >= 2
      ? liveExams.map((exam) => `/course/overview?exam=${encodeURIComponent(exam.examCode)}`)
      : [];
  const paths = [...basePaths, ...examOverviewPaths];
  return paths.map((path) => ({ url: new URL(path, siteUrl).href }));
}
