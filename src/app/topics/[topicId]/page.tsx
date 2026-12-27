import crypto from 'node:crypto';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { RefreshOnBackNavigation } from '@/components/chrome/RefreshOnBackNavigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { getTopicDetailForLearner } from '@/lib/course/home-service';
import { getDbPool } from '@/lib/db/pool';
import { TopicDetailView } from '@/components/course/TopicDetailView';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Topic' };

export default async function TopicDetailPage(props: {
  params: Promise<{ topicId: string }>;
}) {
  const { topicId } = await props.params;
  const learner = await getCurrentLearner();

  if (!learner) {
    const returnTo = `/topics/${encodeURIComponent(topicId)}`;
    redirect(`/sign-in?returnTo=${encodeURIComponent(returnTo)}`);
  }

  const pool = await getDbPool();
  const detail = await getTopicDetailForLearner(pool, learner.learnerId, topicId);

  if (!detail) {
    notFound();
  }

  const renderId = crypto.randomUUID();
  return (
    <>
      <RefreshOnBackNavigation renderId={renderId} />
      <TopicDetailView detail={detail} learnerEmail={learner.email} />
    </>
  );
}
