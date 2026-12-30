import crypto from 'node:crypto';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { RefreshOnBackNavigation } from '@/components/chrome/RefreshOnBackNavigation';
import { TopicDetailView } from '@/components/course/TopicDetailView';
import { getCurrentLearner } from '@/lib/auth/session';
import { requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { getCourseOutline } from '@/lib/content/projections';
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
    const learner = await getCurrentLearner().catch(() => null);
    const pool = await getDbPool();
    return await withExamVisibilityCache(async () => {
      const examCtx = await requireExam(learner, { id: topicId }, pool);
      if (!examCtx) {
        return { title: 'Topic' };
      }
      const outline = await getCourseOutline(pool, examCtx.releaseId, examCtx.examCode);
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
      return { title: 'Topic' };
    });
  } catch {
    return { title: 'Topic' };
  }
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
  const detail = await withExamVisibilityCache(async () => {
    const examCtx = await requireExam(learner, { id: topicId }, pool);
    if (!examCtx) {
      return null;
    }
    return getTopicDetailForLearner(pool, learner.learnerId, topicId, {
      releaseId: examCtx.releaseId,
      examCode: examCtx.examCode,
    });
  });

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
