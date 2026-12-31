import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { toTopNavExamOptions } from '@/components/chrome/top-nav-exam-options';
import { MockExamResultsView } from '@/components/results/MockExamResultsView';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import {
  buildMockFixRoundSummaryForAttempt,
  buildTopicTestFixRoundSummaryForAttempt,
} from '@/lib/assessments/fix-rounds';
import * as grading from '@/lib/assessments/grading';
import { getAttemptForLearner } from '@/lib/assessments/service';
import { getCurrentLearner } from '@/lib/auth/session';
import type { ExamCode } from '@/lib/content/exam-registry';
import { openExams, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import {
  attemptCourseBackHref,
  attemptHref,
  attemptResultsHref,
  signInHref,
} from '@/lib/course/exam-urls';
import { ensureOverdueAttemptsFinalized } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import { buildAttemptPageMetadata } from '@/lib/course/page-metadata';
import { findDebriefSessionForLearnerAndAttempt } from '@/lib/debrief';
import { getMockResultMetadataForAttempt } from '@/lib/mocks/service';

export const dynamic = 'force-dynamic';

export async function generateMetadata(props: {
  params: Promise<{ attemptId: string }>;
}): Promise<Metadata> {
  try {
    const { attemptId } = await props.params;
    return await buildAttemptPageMetadata({
      baseTitle: 'Results',
      attemptId,
    });
  } catch {
    return { title: 'Results' };
  }
}

/**
 * Deterministic $0 Assessment Results route.
 * Runs lazy Mock Exam expiry first, strictly enforces learner authentication/ownership,
 * redirects active `in_progress` attempts back to the runner, withholds all keys/rationales
 * for abandoned attempts, and routes `mock_exam` -> `MockExamResultsView` while keeping
 * `topic_test` -> `TopicTestResultsView` untouched.
 */
export default async function AttemptResultsPage(props: {
  params: Promise<{ attemptId: string }>;
}) {
  const { attemptId } = await props.params;
  const learner = await getCurrentLearner();

  if (!learner) {
    redirect(signInHref(attemptResultsHref(attemptId)));
  }

  await ensureOverdueAttemptsFinalized(learner.learnerId);

  const resolveVisibility =
    Object.prototype.hasOwnProperty.call(
      grading,
      'resolveAttemptResultsVisibilityOptions'
    ) && typeof grading.resolveAttemptResultsVisibilityOptions === 'function'
      ? grading.resolveAttemptResultsVisibilityOptions
      : null;

  const result = await withExamVisibilityCache(async () => {
    const pool = resolveVisibility ? await getDbPool() : undefined;
    const visibility =
      resolveVisibility && pool
        ? await resolveVisibility(pool, learner, attemptId)
        : undefined;

    if (visibility === null) {
      return { kind: 'not_found' as const };
    }

    const openCourseOptions =
      pool && typeof (pool as { query?: unknown }).query === 'function'
        ? toTopNavExamOptions(await openExams(learner, pool).catch(() => []))
        : [];

    const [outcome, existingDebrief] = await Promise.all([
      visibility
        ? grading.getAttemptResultsForLearner(learner.learnerId, attemptId, pool, {
            activeReleaseId: visibility.activeReleaseId,
            isCourseOpen: visibility.isCourseOpen,
            openLessonIds: visibility.openLessonIds,
            ...(visibility.includeExamParam !== undefined
              ? { showExamParam: visibility.includeExamParam }
              : {}),
            ...(visibility.sharedLessonIds !== undefined
              ? { sharedLessonIds: visibility.sharedLessonIds }
              : {}),
          })
        : grading.getAttemptResultsForLearner(learner.learnerId, attemptId),
      findDebriefSessionForLearnerAndAttempt(learner.learnerId, attemptId),
    ]);
    const hasExistingDebrief = existingDebrief !== null;

    if (outcome.ok) {
      const resultsWithVisibility =
        visibility && outcome.results.isCourseOpen === undefined
          ? { ...outcome.results, isCourseOpen: visibility.isCourseOpen }
          : outcome.results;
      const examCode: ExamCode =
        visibility?.resolution?.exam?.examCode ?? resultsWithVisibility.examId ?? 'ccar-f';
      const showExamParam = visibility?.includeExamParam ?? false;
      const isCourseOpen =
        visibility?.isCourseOpen ?? resultsWithVisibility.isCourseOpen !== false;

      if (resultsWithVisibility.formKind === 'mock_exam') {
        const db = pool ?? (await getDbPool());
        const mockMeta = await getMockResultMetadataForAttempt(
          db,
          learner.learnerId,
          attemptId,
          resultsWithVisibility.pinnedContentReleaseId,
          resultsWithVisibility.formId
        );

        if (mockMeta) {
          const fixRoundSummary = await buildMockFixRoundSummaryForAttempt(db, {
            learnerId: learner.learnerId,
            results: resultsWithVisibility,
            mockMeta,
            ...(visibility
              ? {
                  targetReleaseId: visibility.activeReleaseId,
                  isCourseOpen: visibility.isCourseOpen,
                  ...(visibility.resolution?.exam?.examCode
                    ? { examId: visibility.resolution.exam.examCode }
                    : {}),
                  ...(visibility.includeExamParam !== undefined
                    ? { includeExamParam: visibility.includeExamParam }
                    : {}),
                }
              : {}),
          });
          return {
            kind: 'mock_exam' as const,
            results: { ...resultsWithVisibility, mockMeta },
            mockMeta,
            fixRoundSummary,
            hasExistingDebrief,
            examCode,
            showExamParam,
            isCourseOpen,
            openCourseOptions,
          };
        }
      }

      const db = pool ?? (await getDbPool());
      const fixRoundSummary =
        resultsWithVisibility.formKind === 'topic_test'
          ? await buildTopicTestFixRoundSummaryForAttempt(db, {
              learnerId: learner.learnerId,
              results: resultsWithVisibility,
              ...(visibility
                ? {
                    targetReleaseId: visibility.activeReleaseId,
                    isCourseOpen: visibility.isCourseOpen,
                    ...(visibility.resolution?.exam?.examCode
                      ? { examId: visibility.resolution.exam.examCode }
                      : {}),
                    ...(visibility.includeExamParam !== undefined
                      ? { includeExamParam: visibility.includeExamParam }
                      : {}),
                  }
                : {}),
            })
          : null;

      return {
        kind: 'topic_test' as const,
        results: resultsWithVisibility,
        fixRoundSummary,
        hasExistingDebrief,
        examCode,
        showExamParam,
        isCourseOpen,
        openCourseOptions,
      };
    }

    if (outcome.error === 'attempt_in_progress') {
      return { kind: 'in_progress' as const };
    }

    if (outcome.error === 'attempt_abandoned') {
      const abandoned = await getAttemptForLearner(
        learner.learnerId,
        attemptId,
        visibility
          ? {
              isCourseOpen: visibility.isCourseOpen,
              ...(visibility.includeExamParam &&
              visibility.isCourseOpen &&
              visibility.resolution?.exam?.examCode
                ? {
                    examCode: visibility.resolution.exam.examCode,
                    showExamParam: visibility.includeExamParam,
                  }
                : {}),
            }
          : undefined
      );
      const fallbackCourseHref = visibility
        ? attemptCourseBackHref({
            exam: visibility.resolution?.exam?.examCode ?? 'ccar-f',
            showExamParam: visibility.includeExamParam ?? false,
            isCourseOpen: visibility.isCourseOpen,
          })
        : '/course';
      const returnUrl =
        visibility && !visibility.isCourseOpen
          ? '/course'
          : abandoned?.returnUrl ?? fallbackCourseHref;
      return { kind: 'abandoned' as const, returnUrl };
    }

    return { kind: 'not_found' as const };
  });

  if (result.kind === 'mock_exam') {
    return (
      <MockExamResultsView
        results={result.results}
        mockMeta={result.mockMeta}
        fixRoundSummary={result.fixRoundSummary}
        learnerEmail={learner.email}
        hasExistingDebrief={result.hasExistingDebrief}
        examCode={result.examCode}
        showExamParam={result.showExamParam}
        isCourseOpen={result.isCourseOpen}
        openExams={result.openCourseOptions}
      />
    );
  }

  if (result.kind === 'topic_test') {
    return (
      <TopicTestResultsView
        results={result.results}
        fixRoundSummary={result.fixRoundSummary}
        learnerEmail={learner.email}
        hasExistingDebrief={result.hasExistingDebrief}
        examCode={result.examCode}
        showExamParam={result.showExamParam}
        isCourseOpen={result.isCourseOpen}
        openExams={result.openCourseOptions}
      />
    );
  }

  if (result.kind === 'in_progress') {
    redirect(attemptHref(attemptId));
  }

  if (result.kind === 'abandoned') {
    const returnUrl = result.returnUrl;
    redirect(returnUrl);
  }

  notFound();
}
