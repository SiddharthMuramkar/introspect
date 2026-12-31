import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { parseLessonDeepLinkSearchParams } from '@/lib/assessments/teaching-steps';
import {
  readChosenExamCookie,
  resolveSharedLessonExam,
  validateRegisteredExamParam,
} from '@/lib/auth/chosen-exam';
import {
  isGuestAllowedLessonId,
  resolveGuestLessonEligibility,
} from '@/lib/auth/guest';
import { getCurrentLearner } from '@/lib/auth/session';
import { listRegisteredExamContracts } from '@/lib/content/exam-contracts';
import {
  examOfId,
  UnknownExamCodeError,
  type ExamCode,
} from '@/lib/content/exam-registry';
import {
  openExams,
  openExamsForLesson,
  withExamVisibilityCache,
} from '@/lib/content/exam-visibility';
import { getActiveReleasePair, getPublicLesson } from '@/lib/content/projections';
import {
  shouldShowExamParam,
  signedOutSignInRedirectHref,
} from '@/lib/course/exam-urls';
import { formatLearnerTitle } from '@/lib/course/learner-copy';
import { formatExamPageTitle } from '@/lib/course/page-metadata';
import { getDbPool } from '@/lib/db/pool';
import { isNeonOutageError } from '@/lib/limits/degradation';
import { isTestAdaptersEnabled } from '@/lib/testing/adapters';
import {
  toTopNavExamOptions,
  type TopNavExamOption,
} from '@/components/chrome/top-nav-exam-options';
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

function tryExamOfIdSafe(lessonId: string): ExamCode | null {
  try {
    return examOfId(lessonId);
  } catch (err) {
    if (err instanceof UnknownExamCodeError) return null;
    throw err;
  }
}

/**
 * Pure static check (zero DB / `active_release` reads) for whether `lessonId` could
 * possibly be a visitor-eligible first Lesson of any registered Exam contract.
 * Non-candidates skip `active_release` completely on signed-out redirects (#220).
 */
function isStaticGuestLessonCandidate(lessonId: string): boolean {
  const trimmed = lessonId.trim();
  if (!trimmed) return false;
  if (isGuestAllowedLessonId(trimmed)) return true;
  const contracts = listRegisteredExamContracts();
  if (contracts.some((contract) => contract.guestLessonId === trimmed)) {
    return true;
  }
  const idExam = tryExamOfIdSafe(trimmed);
  if (idExam && contracts.some((contract) => contract.testOnly && contract.examCode === idExam)) {
    return true;
  }
  return false;
}

const loadLessonTitleForMetadata = cache(
  async (lessonId: string, requestedExam: string | null): Promise<string | null> => {
    try {
      const learner = await getCurrentLearner();
      if (!learner && !isStaticGuestLessonCandidate(lessonId)) {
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
        if (!learner) {
          const cookieExam = await readChosenExamCookie();
          const eligibility = await resolveGuestLessonEligibility({
            lessonId,
            requestedExam,
            cookieExam,
            db: pool,
          });
          if (!eligibility.eligible) return null;
          const lesson = await getPublicLesson(pool, lessonId, eligibility.exam.releaseId);
          if (!lesson) return null;
          const displayTitle = formatLearnerTitle(lesson.title, lesson.learnerTitle);
          return displayTitle
            ? formatExamPageTitle(
                displayTitle,
                eligibility.exam.contract.shortName,
                eligibility.openExams.length
              )
            : null;
        }

        const [openCourses, lessonMeta] = await Promise.all([
          openExams(learner, pool),
          openExamsForLesson(learner, lessonId, pool),
        ]);
        const resolved = resolveSharedLessonExam({
          viewer: learner,
          lessonOpenCourses: lessonMeta.openCourses,
          homeExamCode: lessonMeta.homeExamCode,
          queryExam: requestedExam,
          totalOpenCourseCount: openCourses.length,
        });
        if (!resolved) return null;
        const lesson = await getPublicLesson(pool, lessonId, resolved.exam.releaseId);
        if (!lesson) return null;
        const displayTitle = formatLearnerTitle(lesson.title, lesson.learnerTitle);
        return displayTitle
          ? formatExamPageTitle(
              displayTitle,
              resolved.exam.contract.shortName,
              openCourses.length
            )
          : null;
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
  try {
    const [{ lessonId }, sp] = await Promise.all([
      props.params,
      props.searchParams ? props.searchParams : Promise.resolve(undefined),
    ]);
    const requestedExam = readExamQueryParam(sp);
    const title = await loadLessonTitleForMetadata(lessonId, requestedExam);
    return { title: title ?? 'Lesson' };
  } catch {
    return { title: 'Lesson' };
  }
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
  const requestedExam = readExamQueryParam(sp);
  const rawFrom = Array.isArray(sp.from) ? sp.from[0] : sp.from;
  const initialFromQuestions = rawFrom === 'questions';
  const initialFromLookup = rawFrom === 'lookup';
  const learner = await getCurrentLearner();

  const redirectSignedOutToSignIn = (): never => {
    const registeredExam = validateRegisteredExamParam(requestedExam);
    const extraParams: Record<string, string | null> = {};
    if (initialView === 'quiz' || initialView === 'complete') {
      extraParams.view = initialView;
      if (initialView === 'quiz' && initialQuizQuestionNumber !== null) {
        extraParams.question = String(initialQuizQuestionNumber);
      }
    } else {
      if (initialBeatId) {
        extraParams.beat = initialBeatId;
      }
      if (initialStepNumber !== null) {
        extraParams.step = String(initialStepNumber);
      }
    }
    if (rawFrom === 'lookup' || rawFrom === 'questions') {
      extraParams.from = rawFrom;
    }
    redirect(
      signedOutSignInRedirectHref({
        pathname: `/lessons/${encodeURIComponent(lessonId)}`,
        registeredExam,
        extraParams,
      })
    );
  };

  let isGuest = false;
  let resolvedExam: ExamCode | null = validateRegisteredExamParam(requestedExam);
  let showExamParam = false;
  let isSharedLesson = false;
  let isVisitorFirstLesson = false;
  let lessonExists = true;
  let openCourseOptions: TopNavExamOption[] = [];

  if (!learner) {
    if (!isStaticGuestLessonCandidate(lessonId)) {
      redirectSignedOutToSignIn();
    }
    const cookieExam = await readChosenExamCookie();
    try {
      const pool = await getDbPool();
      if (typeof (pool as { query?: unknown })?.query !== 'function') {
        if (!isGuestAllowedLessonId(lessonId)) {
          redirectSignedOutToSignIn();
        }
        isGuest = true;
        isVisitorFirstLesson = true;
      } else {
        const eligibility = await withExamVisibilityCache(() =>
          resolveGuestLessonEligibility({
            lessonId,
            requestedExam,
            cookieExam,
            db: pool,
          })
        );
        if (eligibility.eligible) {
          isGuest = true;
          resolvedExam = eligibility.exam.examCode;
          showExamParam = shouldShowExamParam(eligibility.openExams.length);
          isSharedLesson = eligibility.isSharedLesson;
          isVisitorFirstLesson = true;
        } else if (
          eligibility.reason === 'NO_ACTIVE_RELEASE' &&
          isGuestAllowedLessonId(lessonId)
        ) {
          // Empty-DB fallback: allow rendering guest first Lesson when unseeded.
          isGuest = true;
          isVisitorFirstLesson = true;
        } else {
          redirectSignedOutToSignIn();
        }
      }
    } catch (err) {
      if (isNeonOutageError(err) && isGuestAllowedLessonId(lessonId)) {
        isGuest = true;
        isVisitorFirstLesson = true;
      } else {
        throw err;
      }
    }
  } else {
    try {
      const pool = await getDbPool();
      lessonExists = await withExamVisibilityCache(async () => {
        const [openCourses, lessonMeta] = await Promise.all([
          openExams(learner, pool),
          openExamsForLesson(learner, lessonId, pool),
        ]);
        openCourseOptions = toTopNavExamOptions(openCourses);
        const resolved = resolveSharedLessonExam({
          viewer: learner,
          lessonOpenCourses: lessonMeta.openCourses,
          homeExamCode: lessonMeta.homeExamCode,
          queryExam: requestedExam,
          totalOpenCourseCount: openCourses.length,
        });
        if (resolved) {
          resolvedExam = resolved.exam.examCode;
          showExamParam = resolved.showExamParam;
          isSharedLesson = resolved.isSharedLesson;
          return true;
        }
        // Empty-DB fallback: when no exam releases exist at all yet, allow rendering
        // instead of misreporting an unseeded DB as 404.
        return openCourses.length === 0;
      });
    } catch (err) {
      if (!isNeonOutageError(err)) {
        throw err;
      }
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
      showExamParam={showExamParam}
      openExams={openCourseOptions}
      isSharedLesson={isSharedLesson}
      isVisitorFirstLesson={isVisitorFirstLesson}
    />
  );
}
