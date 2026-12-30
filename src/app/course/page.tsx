import crypto from 'node:crypto';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { RefreshOnBackNavigation } from '@/components/chrome/RefreshOnBackNavigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { getDbPool } from '@/lib/db/pool';
import { readCalendarContextFromCookies } from '@/lib/recall/calendar';
import { CourseHomeView } from '@/components/course/CourseHomeView';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Course' };

function readExamQueryParam(
  sp: Record<string, string | string[] | undefined> | undefined
): string | null {
  const raw = sp?.exam;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export default async function CourseHomePage(props?: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const learner = await getCurrentLearner();
  if (!learner) {
    redirect('/sign-in?returnTo=%2Fcourse');
  }

  const sp = props?.searchParams ? await props.searchParams : undefined;
  const requestedExam = readExamQueryParam(sp);

  const pool = await getDbPool();
  const cookieStore = await cookies();
  const calendarCtx = readCalendarContextFromCookies(cookieStore);
  const data = await withExamVisibilityCache(async () => {
    const requestedCtx = requestedExam
      ? await requireExam(learner, { exam: requestedExam }, pool)
      : null;
    const examCtx = requestedCtx ?? (await requireExam(learner, { exam: 'ccar-f' }, pool));
    return getCourseHomeForLearner(pool, learner.learnerId, {
      calendarCtx,
      ...(examCtx ? { releaseId: examCtx.releaseId } : {}),
    });
  });

  const renderId = crypto.randomUUID();
  return (
    <>
      <RefreshOnBackNavigation renderId={renderId} />
      <CourseHomeView data={data} learnerEmail={learner.email} />
    </>
  );
}
