import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { MockExamResultsView } from '@/components/results/MockExamResultsView';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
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
        return (
          <MockExamResultsView
            results={{ ...outcome.results, mockMeta }}
            mockMeta={mockMeta}
            learnerEmail={learner.email}
            hasExistingDebrief={hasExistingDebrief}
          />
        );
      }
    }

    return (
      <TopicTestResultsView
        results={outcome.results}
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
    const isMock = abandoned?.formKind === 'mock_exam';
    return (
      <div className="flex min-h-dvh flex-col bg-canvas text-ink">
        <TopNav learnerEmail={learner.email} />
        <main id="main-content" tabIndex={-1} className="page flex-1 py-12 *:max-w-2xl sm:py-16 focus:outline-none">
          <p className="text-note text-ink-faint">Abandoned attempt</p>
          <h1 className="mt-3 font-display text-display text-ink">No results recorded</h1>
          <p className="mt-4 text-lead text-ink-muted">
            Abandoned attempts do not produce results, answers, or progress updates.
          </p>
          <div className="action-row mt-8">
            <Link href={returnUrl} className="btn-primary">
              {isMock ? 'Back to mock exam' : 'Back to topic test'}
            </Link>
            <Link href="/course" className="btn-quiet">
              Course
            </Link>
          </div>
        </main>
        <SiteFooter />
      </div>
    );
  }

  notFound();
}
