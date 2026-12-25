import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { getCourseOutline } from '@/lib/content/projections';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { getDbPool } from '@/lib/db/pool';
import {
  CourseOverviewView,
  type CourseOverviewObjective,
} from '@/components/course/CourseOverviewView';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'About the exam' };

export default async function CourseOverviewPage() {
  const learner = await getCurrentLearner();

  if (!learner) {
    redirect(`/sign-in?returnTo=${encodeURIComponent('/course/overview')}`);
  }

  const pool = await getDbPool();
  const [home, outline] = await Promise.all([
    getCourseHomeForLearner(pool, learner.learnerId),
    getCourseOutline(pool),
  ]);

  const starterLessonHref =
    home.primaryAction.lessonId !== null
      ? home.primaryAction.ctaHref
      : '/lessons/topic-1-1-lesson-1';
  const starterLessonLabel =
    home.primaryAction.lessonId !== null ? home.primaryAction.ctaLabel : 'Start first lesson';

  const domainObjectives: Record<string, CourseOverviewObjective[]> = {};
  for (const domain of outline?.examDomains ?? []) {
    domainObjectives[domain.domainId] = domain.taskStatements.map((ts) => ({
      taskStatementId: ts.taskStatementId,
      title: ts.title,
    }));
  }

  return (
    <CourseOverviewView
      learnerEmail={learner.email}
      starterLessonHref={starterLessonHref}
      starterLessonLabel={starterLessonLabel}
      domainObjectives={domainObjectives}
    />
  );
}
