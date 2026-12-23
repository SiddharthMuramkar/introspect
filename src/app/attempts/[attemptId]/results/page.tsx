import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { TopNav } from '@/components/chrome/TopNav';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import { getAttemptForLearner } from '@/lib/assessments/service';
import { getCurrentLearner } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

/**
 * Deterministic $0 Topic Test Results route.
 * Strictly enforces learner authentication/ownership, redirects in_progress attempts
 * back to the unassisted runner, withholds all keys/rationales for abandoned attempts,
 * and renders frozen immutable grading outcomes for submitted/expired attempts.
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

  const outcome = await getAttemptResultsForLearner(learner.learnerId, attemptId);

  if (outcome.ok) {
    return (
      <TopicTestResultsView
        results={outcome.results}
        learnerEmail={learner.email}
      />
    );
  }

  if (outcome.error === 'attempt_in_progress') {
    redirect(`/attempts/${encodeURIComponent(attemptId)}`);
  }

  if (outcome.error === 'attempt_abandoned') {
    const abandoned = await getAttemptForLearner(learner.learnerId, attemptId);
    const returnUrl = abandoned?.returnUrl ?? '/';
    return (
      <div className="min-h-dvh bg-canvas text-ink">
        <TopNav learnerEmail={learner.email} />
        <main className="mx-auto w-full max-w-3xl px-5 py-12 sm:px-8 sm:py-16">
          <p className="font-mono text-note text-ink-faint">Abandoned attempt</p>
          <h1 className="mt-3 font-display text-display text-ink">No results recorded</h1>
          <p className="mt-4 text-lead text-ink-muted">
            Abandoned attempts do not produce Results, answer keys, or Mastery changes.
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-6">
            <Link href={returnUrl} className="btn-primary">
              Back to Topic Test
            </Link>
            <Link href="/" className="btn-quiet">
              Course Home
            </Link>
          </div>
        </main>
      </div>
    );
  }

  notFound();
}
