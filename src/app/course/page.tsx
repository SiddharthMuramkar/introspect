import crypto from 'node:crypto';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { RefreshOnBackNavigation } from '@/components/chrome/RefreshOnBackNavigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { getDbPool } from '@/lib/db/pool';
import { CourseHomeView } from '@/components/course/CourseHomeView';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Course' };

export default async function CourseHomePage() {
  const learner = await getCurrentLearner();
  if (!learner) {
    redirect('/sign-in?returnTo=%2Fcourse');
  }

  const pool = await getDbPool();
  const data = await getCourseHomeForLearner(pool, learner.learnerId);

  const renderId = crypto.randomUUID();
  return (
    <>
      <RefreshOnBackNavigation renderId={renderId} />
      <CourseHomeView data={data} learnerEmail={learner.email} />
    </>
  );
}
