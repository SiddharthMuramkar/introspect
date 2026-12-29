import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import {
  buildLessonReturnTo,
  parseLessonDeepLinkSearchParams,
} from '@/lib/assessments/teaching-steps';
import { isGuestAllowedLessonId } from '@/lib/auth/guest';
import { getCurrentLearner } from '@/lib/auth/session';
import { getActiveReleasePair, getPublicLesson } from '@/lib/content/projections';
import { formatLearnerTitle } from '@/lib/course/learner-copy';
import { getDbPool } from '@/lib/db/pool';
import { doesLessonExistForLearner } from '@/lib/lesson/session-service';
import { isNeonOutageError } from '@/lib/limits/degradation';
import { isTestAdaptersEnabled } from '@/lib/testing/adapters';
import { ProductionLessonWorkspace } from '@/components/lesson/ProductionLessonWorkspace';

export const dynamic = 'force-dynamic';

const PRODUCTION_STILL_WORKING_DELAY_MS = 10_000;

const loadLessonTitleForMetadata = cache(async (lessonId: string): Promise<string | null> => {
  try {
    const pool = await getDbPool();
    const activePair = await getActiveReleasePair(pool);
    if (!activePair) return null;
    const lesson = await getPublicLesson(pool, lessonId, activePair.contentReleaseId);
    if (!lesson) return null;
    const displayTitle = formatLearnerTitle(lesson.title, lesson.learnerTitle);
    return displayTitle || null;
  } catch (err) {
    if (isNeonOutageError(err)) {
      return null;
    }
    return null;
  }
});

export async function generateMetadata(props: {
  params: Promise<{ lessonId: string }>;
}): Promise<Metadata> {
  const { lessonId } = await props.params;
  const learner = await getCurrentLearner();
  if (!learner && !isGuestAllowedLessonId(lessonId)) {
    return { title: 'Lesson' };
  }
  const title = await loadLessonTitleForMetadata(lessonId);
  return { title: title ?? 'Lesson' };
}

export default async function LessonPage(props: {
  params: Promise<{ lessonId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ lessonId }, sp] = await Promise.all([props.params, props.searchParams]);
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

  let lessonExists = true;
  try {
    const pool = await getDbPool();
    lessonExists = await doesLessonExistForLearner(pool, {
      lessonId,
      learnerId: learner?.learnerId ?? null,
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
    />
  );
}
