import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { getAttemptForLearner } from '@/lib/assessments/service';
import { TopNav } from '@/components/chrome/TopNav';

export const dynamic = 'force-dynamic';

function formatSubmittedAt(iso: string | null): string {
  if (!iso) return 'Just now';
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

/**
 * Lightweight post-submission Results placeholder cleanly prepared for Ticket #33's
 * full deterministic $0 Results, Mastery deltas, and per-option rationale inspector.
 * Strictly leaks ZERO answer keys, rationales, or grading source references.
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

  const attempt = await getAttemptForLearner(learner.learnerId, attemptId);
  if (!attempt) {
    notFound();
  }

  if (attempt.status === 'in_progress') {
    redirect(`/attempts/${encodeURIComponent(attempt.attemptId)}`);
  }

  if (attempt.status === 'abandoned') {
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
            <Link href={attempt.returnUrl} className="btn-primary">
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

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <TopNav learnerEmail={learner.email} />
      <main
        data-testid="attempt-results-placeholder"
        className="mx-auto w-full max-w-3xl px-5 py-12 sm:px-8 sm:py-16"
      >
        <p className="font-mono text-note text-ok">
          Submitted · {formatSubmittedAt(attempt.submittedAt)}
        </p>
        <h1 className="mt-3 font-display text-display text-balance text-ink">
          {attempt.title}
        </h1>
        <p className="mt-4 max-w-[60ch] text-lead text-ink-muted">
          Your Topic Test has been submitted and the unassisted assessment lock is now released.
          Tutor-led Lessons and interactive Stage widgets are unlocked again.
        </p>

        <dl className="panel mt-8 grid grid-cols-1 gap-4 p-5 sm:grid-cols-2">
          <div>
            <dt className="text-note text-ink-faint">Submitted answers</dt>
            <dd
              data-testid="results-answered-summary"
              className="mt-1 font-mono text-lead font-medium text-ink tabular-nums"
            >
              {attempt.answeredCount} / {attempt.questionCount}
            </dd>
          </div>
          <div>
            <dt className="text-note text-ink-faint">Tutor access</dt>
            <dd className="mt-1 font-mono text-lead font-medium text-ok">Unlocked</dd>
          </div>
        </dl>

        <div className="mt-8 flex flex-wrap items-center gap-x-7 gap-y-3">
          <Link href="/" className="btn-primary btn-lg">
            Back to Course Home
          </Link>
          {attempt.topicId && (
            <Link
              href={`/topics/${encodeURIComponent(attempt.topicId)}`}
              className="btn-quiet"
            >
              Return to Topic
            </Link>
          )}
          <Link href={attempt.returnUrl} className="btn-quiet">
            View Topic Test briefing
          </Link>
        </div>
      </main>
    </div>
  );
}
