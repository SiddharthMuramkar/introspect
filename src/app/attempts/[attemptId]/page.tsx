import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { getAttemptForLearner } from '@/lib/assessments/service';
import { TopicTestRunner } from '@/components/assessments/TopicTestRunner';
import { MockExamRunner } from '@/components/mocks/MockExamRunner';

export const dynamic = 'force-dynamic';

const loadAttempt = cache(async (attemptId: string) => {
  const learner = await getCurrentLearner();
  if (!learner) {
    return { learner: null, attempt: null };
  }
  const attempt = await getAttemptForLearner(learner.learnerId, attemptId);
  return { learner, attempt };
});

export async function generateMetadata(props: {
  params: Promise<{ attemptId: string }>;
}): Promise<Metadata> {
  const { attemptId } = await props.params;
  const { attempt } = await loadAttempt(attemptId);
  if (!attempt?.title) {
    return { title: 'Assessment' };
  }
  return { title: attempt.title };
}

export default async function AttemptRunnerPage(props: {
  params: Promise<{ attemptId: string }>;
}) {
  const { attemptId } = await props.params;
  const { learner, attempt } = await loadAttempt(attemptId);

  if (!learner) {
    const returnTo = `/attempts/${encodeURIComponent(attemptId)}`;
    redirect(`/sign-in?returnTo=${encodeURIComponent(returnTo)}`);
  }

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
