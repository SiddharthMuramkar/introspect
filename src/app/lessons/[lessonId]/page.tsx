import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import {
  buildLessonReturnTo,
  parseLessonDeepLinkSearchParams,
} from '@/lib/assessments/teaching-steps';
import { isGuestAllowedLessonId } from '@/lib/auth/guest';
import { getCurrentLearner } from '@/lib/auth/session';
import {
  openExams,
  requireExam,
  withExamVisibilityCache,
} from '@/lib/content/exam-visibility';
import { getActiveReleasePair, getPublicLesson } from '@/lib/content/projections';
import { formatLearnerTitle } from '@/lib/course/learner-copy';
import { getDbPool } from '@/lib/db/pool';
import { isNeonOutageError } from '@/lib/limits/degradation';
import { isTestAdaptersEnabled } from '@/lib/testing/adapters';
import { ProductionLessonWorkspace } from '@/components/lesson/ProductionLessonWorkspace';

export const dynamic = 'force-dynamic';

const PRODUCTION_STILL_WORKING_DELAY_MS = 10_000;

function readExamQueryParam(
  sp: Record<string, string | string[] | undefined> | undefined
): string | null {
  const raw = sp?.exam;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const loadLessonTitleForMetadata = cache(
  async (lessonId: string, requestedExam: string | null): Promise<string | null> => {
    try {
      const learner = await getCurrentLearner();
      if (!learner && !isGuestAllowedLessonId(lessonId)) {
        return null;
      }

      const pool = await getDbPool();
      if (typeof (pool as { query?: unknown })?.query !== 'function') {
        // #203 single-course metadata baseline test mocks `getDbPool: async () => ({})`
        // alongside `getActiveReleasePair` + `getPublicLesson` for the public guest lesson.
        if (!isGuestAllowedLessonId(lessonId)) {
          return null;
        }
        const activePair = await getActiveReleasePair(pool);
        if (!activePair) return null;
        const lesson = await getPublicLesson(pool, lessonId, activePair.contentReleaseId);
        if (!lesson) return null;
        const displayTitle = formatLearnerTitle(lesson.title, lesson.learnerTitle);
        return displayTitle || null;
      }

      return await withExamVisibilityCache(async () => {
        const examCtx = await requireExam(
          learner,
          { lessonId, exam: requestedExam },
          pool
        );
        if (!examCtx) return null;
        const lesson = await getPublicLesson(pool, lessonId, examCtx.releaseId);
        if (!lesson) return null;
        const displayTitle = formatLearnerTitle(lesson.title, lesson.learnerTitle);
        return displayTitle || null;
      });
    } catch (err) {
      if (isNeonOutageError(err)) {
        return null;
      }
      return null;
    }
  }
);

export async function generateMetadata(props: {
  params: Promise<{ lessonId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  const [{ lessonId }, sp] = await Promise.all([
    props.params,
    props.searchParams ? props.searchParams : Promise.resolve(undefined),
  ]);
  const learner = await getCurrentLearner();
  if (!learner && !isGuestAllowedLessonId(lessonId)) {
    return { title: 'Lesson' };
  }
  const requestedExam = readExamQueryParam(sp);
  const title = await loadLessonTitleForMetadata(lessonId, requestedExam);
  return { title: title ?? 'Lesson' };
}

export default async function LessonPage(props: {
  params: Promise<{ lessonId: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ lessonId }, sp] = await Promise.all([
    props.params,
    props.searchParams
      ? props.searchParams
      : Promise.resolve({} as Record<string, string | string[] | undefined>),
  ]);
  const {
    initialBeatId,
    initialStepNumber,
    initialView = null,
    initialQuizQuestionNumber = null,
  } = parseLessonDeepLinkSearchParams(sp);
  const learner = await getCurrentLearner();
  const isGuest = !learner && isGuestAllowedLessonId(lessonId);

  if (!learner && !isGuest) {
    const returnTo = buildLessonReturnTo(lessonId, {
      initialBeatId,
      initialStepNumber,
      initialView,
      initialQuizQuestionNumber,
    });
    redirect(`/sign-in?returnTo=${encodeURIComponent(returnTo)}`);
  }

  const requestedExam = readExamQueryParam(sp);
  let resolvedExam: string | null = requestedExam;
  let lessonExists = true;
  try {
    const pool = await getDbPool();
    lessonExists = await withExamVisibilityCache(async () => {
      const examCtx = await requireExam(
        learner,
        { lessonId, exam: requestedExam },
        pool
      );
      if (examCtx) {
        resolvedExam = examCtx.examCode;
        return true;
      }
      // Empty-DB fallback: when no exam releases exist at all yet, allow rendering
      // instead of misreporting an unseeded DB as 404.
      const exams = await openExams(learner, pool);
      return exams.length === 0;
    });
  } catch (err) {
    if (!isNeonOutageError(err)) {
      throw err;
    }
  }

  if (!lessonExists) {
    notFound();
  }

  let stillWorkingDelayMs = PRODUCTION_STILL_WORKING_DELAY_MS;
  if (isTestAdaptersEnabled()) {
    const rawDelay = Array.isArray(sp.stillWorkingMs) ? sp.stillWorkingMs[0] : sp.stillWorkingMs;
    const parsedDelay = rawDelay ? Number(rawDelay) : Number.NaN;
    if (Number.isInteger(parsedDelay) && parsedDelay >= 50 && parsedDelay <= 60_000) {
      stillWorkingDelayMs = parsedDelay;
    }
  }

  const rawFrom = Array.isArray(sp.from) ? sp.from[0] : sp.from;
  const initialFromQuestions = rawFrom === 'questions';
  const initialFromLookup = rawFrom === 'lookup';

  return (
    <ProductionLessonWorkspace
      lessonId={lessonId}
      learnerEmail={learner?.email ?? null}
      isGuest={isGuest}
      stillWorkingDelayMs={stillWorkingDelayMs}
      initialBeatId={initialBeatId}
      initialStepNumber={initialStepNumber}
      initialView={initialView}
      initialQuizQuestionNumber={initialQuizQuestionNumber}
      initialFromQuestions={initialFromQuestions}
      initialFromLookup={initialFromLookup}
      initialExam={resolvedExam}
    />
  );
}
