import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { getAttemptForLearner } from '@/lib/assessments/service';
import { TopicTestRunner } from '@/components/assessments/TopicTestRunner';

export const dynamic = 'force-dynamic';

export default async function AttemptRunnerPage(props: {
  params: Promise<{ attemptId: string }>;
}) {
  const { attemptId } = await props.params;
  const learner = await getCurrentLearner();

  if (!learner) {
    const returnTo = `/attempts/${encodeURIComponent(attemptId)}`;
    redirect(`/sign-in?returnTo=${encodeURIComponent(returnTo)}`);
  }

  const attempt = await getAttemptForLearner(learner.learnerId, attemptId);
  if (!attempt) {
    notFound();
  }

  if (attempt.status === 'submitted' || attempt.status === 'expired') {
    redirect(`/attempts/${encodeURIComponent(attempt.attemptId)}/results`);
  }

  if (attempt.status === 'abandoned') {
    return (
      <div className="min-h-dvh bg-canvas text-ink">
        <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-5 py-16 sm:px-8">
          <p className="font-mono text-note text-ink-faint">Attempt abandoned</p>
          <h1 className="font-display text-display text-ink">{attempt.title}</h1>
          <p className="text-lead text-ink-muted">
            This attempt was abandoned. The unassisted lock has been released and no answer keys,
            rationales, history entries, or Mastery changes were recorded.
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-6">
            <Link href={attempt.returnUrl} className="btn-primary">
              Return to Topic Test
            </Link>
            <Link href="/" className="btn-quiet">
              Course Home
            </Link>
          </div>
        </main>
      </div>
    );
  }

  return <TopicTestRunner initialAttempt={attempt} />;
}
