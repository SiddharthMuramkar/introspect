import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { MockExamResultsView } from '@/components/results/MockExamResultsView';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import { buildMockFixRoundSummaryForAttempt, buildTopicTestFixRoundSummaryForAttempt } from '@/lib/assessments/fix-rounds';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import { getAttemptForLearner } from '@/lib/assessments/service';
import { getCurrentLearner } from '@/lib/auth/session';
import { ensureOverdueAttemptsFinalized } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import { findDebriefSessionForLearnerAndAttempt } from '@/lib/debrief';
import { getMockResultMetadataForAttempt } from '@/lib/mocks/service';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Results' };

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
    const returnTo = `/attempts/${encodeURIComponent(attemptId)}/results`;
    redirect(`/sign-in?returnTo=${encodeURIComponent(returnTo)}`);
  }

  await ensureOverdueAttemptsFinalized(learner.learnerId);

  const [outcome, existingDebrief] = await Promise.all([
    getAttemptResultsForLearner(learner.learnerId, attemptId),
    findDebriefSessionForLearnerAndAttempt(learner.learnerId, attemptId),
  ]);
  const hasExistingDebrief = existingDebrief !== null;

  if (outcome.ok) {
    if (outcome.results.formKind === 'mock_exam') {
      const pool = await getDbPool();
      const mockMeta = await getMockResultMetadataForAttempt(
        pool,
        learner.learnerId,
        attemptId,
        outcome.results.pinnedContentReleaseId,
        outcome.results.formId
      );

      if (mockMeta) {
        const fixRoundSummary = await buildMockFixRoundSummaryForAttempt(pool, {
          learnerId: learner.learnerId,
          results: outcome.results,
          mockMeta,
        });
        return (
          <MockExamResultsView
            results={{ ...outcome.results, mockMeta }}
            mockMeta={mockMeta}
            fixRoundSummary={fixRoundSummary}
            learnerEmail={learner.email}
            hasExistingDebrief={hasExistingDebrief}
          />
        );
      }
    }

    const fixRoundSummary =
      outcome.results.formKind === 'topic_test'
        ? await buildTopicTestFixRoundSummaryForAttempt(await getDbPool(), {
            learnerId: learner.learnerId,
            results: outcome.results,
          })
        : null;

    return (
      <TopicTestResultsView
        results={outcome.results}
        fixRoundSummary={fixRoundSummary}
        learnerEmail={learner.email}
        hasExistingDebrief={hasExistingDebrief}
      />
    );
  }

  if (outcome.error === 'attempt_in_progress') {
    redirect(`/attempts/${encodeURIComponent(attemptId)}`);
  }

  if (outcome.error === 'attempt_abandoned') {
    const abandoned = await getAttemptForLearner(learner.learnerId, attemptId);
    const returnUrl = abandoned?.returnUrl ?? '/course';
    redirect(returnUrl);
  }

  notFound();
}
