import crypto from 'node:crypto';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { RefreshOnBackNavigation } from '@/components/chrome/RefreshOnBackNavigation';
import { TopicDetailView } from '@/components/course/TopicDetailView';
import { getCurrentLearner } from '@/lib/auth/session';
import { getCourseOutline } from '@/lib/content/projections';
import { CANONICAL_EXAM_TOPICS } from '@/lib/course/blueprint';
import { getTopicDetailForLearner } from '@/lib/course/home-service';
import { formatLearnerTitle } from '@/lib/course/learner-copy';
import { getDbPool } from '@/lib/db/pool';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ topicId: string }>;
}): Promise<Metadata> {
  const { topicId } = await params;

  try {
    const pool = await getDbPool();
    const outline = await getCourseOutline(pool);
    if (outline) {
      for (const domain of outline.examDomains) {
        const matched = domain.topics.find((topic) => topic.topicId === topicId);
        if (matched) {
          const formatted = formatLearnerTitle(matched.title, matched.learnerTitle);
          if (formatted) {
            return { title: formatted };
          }
        }
      }
    }
  } catch {
    // Fall back to canonical blueprint titles when DB metadata lookup is unavailable.
  }

  const canonical = CANONICAL_EXAM_TOPICS.find((topic) => topic.topicId === topicId);
  if (canonical) {
    return { title: canonical.title };
  }

  return { title: 'Topic' };
}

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
