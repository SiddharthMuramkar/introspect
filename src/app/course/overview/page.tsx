import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { getDbPool } from '@/lib/db/pool';
import { CourseOverviewView } from '@/components/course/CourseOverviewView';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Overview' };

export default async function CourseOverviewPage() {
  const learner = await getCurrentLearner();

  if (!learner) {
    redirect(`/sign-in?returnTo=${encodeURIComponent('/course/overview')}`);
  }

  const pool = await getDbPool();
  const home = await getCourseHomeForLearner(pool, learner.learnerId);

  const starterLessonHref =
    home.primaryAction.lessonId !== null
      ? home.primaryAction.ctaHref
      : '/lessons/topic-1-1-lesson-1';
  const starterLessonLabel =
    home.primaryAction.lessonId !== null ? home.primaryAction.ctaLabel : 'Start Lesson 1.1';

  return (
    <CourseOverviewView
      learnerEmail={learner.email}
      starterLessonHref={starterLessonHref}
      starterLessonLabel={starterLessonLabel}
    />
  );
}
