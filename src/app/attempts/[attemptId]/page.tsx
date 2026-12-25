import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { getAttemptForLearner } from '@/lib/assessments/service';
import { TopicTestRunner } from '@/components/assessments/TopicTestRunner';
import { MockExamRunner } from '@/components/mocks/MockExamRunner';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Assessment' };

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
    const isMock = attempt.formKind === 'mock_exam';
    return (
      <div className="min-h-dvh bg-canvas text-ink">
        <main id="main-content" tabIndex={-1} className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-5 py-16 sm:px-8 focus:outline-none">
          <p className="text-note text-ink-faint">Attempt abandoned</p>
          <h1 className="font-display text-display text-ink">{attempt.title}</h1>
          <p className="text-lead text-ink-muted">
            This attempt was abandoned. The Tutor is unlocked again, and no answers, explanations,
            history, or progress were saved.
          </p>
          <div className="action-row mt-2">
            <Link href={attempt.returnUrl} className="btn-primary">
              {isMock ? 'Return to mock exam' : 'Return to topic test'}
            </Link>
            <Link href="/course" className="btn-quiet">
              Course Home
            </Link>
          </div>
        </main>
      </div>
    );
  }

  if (attempt.formKind === 'mock_exam') {
    return <MockExamRunner initialAttempt={attempt} />;
  }

  return <TopicTestRunner initialAttempt={attempt} />;
}
