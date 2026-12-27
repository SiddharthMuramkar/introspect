import type { Metadata } from 'next';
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
    redirect(attempt.returnUrl || '/course');
  }

  if (attempt.formKind === 'mock_exam') {
    return <MockExamRunner initialAttempt={attempt} />;
  }

  return <TopicTestRunner initialAttempt={attempt} />;
}
