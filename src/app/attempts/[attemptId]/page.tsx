import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { getAttemptForLearner } from '@/lib/assessments/service';
import {
  examOfAttempt,
  openExams,
  withExamVisibilityCache,
} from '@/lib/content/exam-visibility';
import {
  attemptCourseBackHref,
  attemptHref,
  attemptResultsHref,
  shouldShowExamParam,
  signInHref,
} from '@/lib/course/exam-urls';
import { getDbPool } from '@/lib/db/pool';
import { buildAttemptPageMetadata } from '@/lib/course/page-metadata';
import { TopicTestRunner } from '@/components/assessments/TopicTestRunner';
import { MockExamRunner } from '@/components/mocks/MockExamRunner';

export const dynamic = 'force-dynamic';

const loadAttempt = cache(async (attemptId: string) => {
  const learner = await getCurrentLearner();
  if (!learner) {
    return { learner: null, attempt: null, fallbackCourseHref: '/course' };
  }
  const result = await withExamVisibilityCache(async () => {
    let resolution: Awaited<ReturnType<typeof examOfAttempt>> = null;
    let showExamParam = false;
    try {
      const pool = await getDbPool();
      const [resolvedAttempt, openCourses] = await Promise.all([
        examOfAttempt(learner, attemptId, pool),
        openExams(learner, pool),
      ]);
      resolution = resolvedAttempt;
      showExamParam = shouldShowExamParam(openCourses.length);
    } catch (err) {
      // Allow pure unit tests that mock `getAttemptForLearner` without setting DATABASE_URL;
      // in production `getAttemptForLearner` also calls `getDbPool()` so real DB errors surface.
      if (!(err instanceof Error && err.message.includes('DATABASE_URL'))) {
        throw err;
      }
    }
    const loaded = await getAttemptForLearner(
      learner.learnerId,
      attemptId,
      resolution
        ? {
            isCourseOpen: resolution.isCourseOpen,
            ...(showExamParam && resolution.isCourseOpen
              ? {
                  examCode: resolution.exam.examCode,
                  showExamParam,
                }
              : {}),
          }
        : undefined
    );
    if (!loaded) {
      return { attempt: null, fallbackCourseHref: '/course' };
    }
    const fallbackCourseHref = resolution
      ? attemptCourseBackHref({
          exam: resolution.exam.examCode,
          showExamParam,
          isCourseOpen: resolution.isCourseOpen,
        })
      : '/course';
    return {
      attempt:
        resolution && !resolution.isCourseOpen
          ? { ...loaded, returnUrl: '/course' }
          : loaded,
      fallbackCourseHref,
    };
  });
  return { learner, ...result };
});

export async function generateMetadata(props: {
  params: Promise<{ attemptId: string }>;
}): Promise<Metadata> {
  try {
    const { attemptId } = await props.params;
    const { attempt } = await loadAttempt(attemptId);
    if (!attempt?.title) {
      return { title: 'Assessment' };
    }
    return await buildAttemptPageMetadata({
      baseTitle: attempt.title,
      attemptId,
    });
  } catch {
    return { title: 'Assessment' };
  }
}

export default async function AttemptRunnerPage(props: {
  params: Promise<{ attemptId: string }>;
}) {
  const { attemptId } = await props.params;
  const { learner, attempt, fallbackCourseHref } = await loadAttempt(attemptId);

  if (!learner) {
    redirect(signInHref(attemptHref(attemptId)));
  }

  if (!attempt) {
    notFound();
  }

  if (attempt.status === 'submitted' || attempt.status === 'expired') {
    redirect(attemptResultsHref(attempt.attemptId));
  }

  if (attempt.status === 'abandoned') {
    redirect(attempt.returnUrl || fallbackCourseHref);
  }

  if (attempt.formKind === 'mock_exam') {
    return <MockExamRunner initialAttempt={attempt} />;
  }

  return <TopicTestRunner initialAttempt={attempt} />;
}
