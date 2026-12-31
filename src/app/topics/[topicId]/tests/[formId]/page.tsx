import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { getAssessmentBriefing } from '@/lib/assessments/service';
import { requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { sanitizeHumanTitle } from '@/lib/course/learner-copy';
import { getDbPool } from '@/lib/db/pool';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { TopicTestBriefingView } from '@/components/assessments/TopicTestBriefingView';

export const dynamic = 'force-dynamic';

const loadTopicTestBriefing = cache(async (topicId: string, formId: string) => {
  const learner = await getCurrentLearner();
  if (!learner) {
    return { learner: null, briefing: null };
  }
  const pool = await getDbPool();
  const briefing = await withExamVisibilityCache(async () => {
    const [topicExam, formExam] = await Promise.all([
      requireExam(learner, { id: topicId }, pool),
      requireExam(learner, { id: formId }, pool),
    ]);
    if (!topicExam || !formExam || topicExam.examCode !== formExam.examCode) {
      return null;
    }
    const loaded = await getAssessmentBriefing(learner.learnerId, formId, {
      releaseId: formExam.releaseId,
    });
    if (!loaded || loaded.formKind !== 'topic_test' || loaded.topicId !== topicId) {
      return null;
    }
    return loaded;
  });
  return { learner, briefing };
});

export async function generateMetadata(props: {
  params: Promise<{ topicId: string; formId: string }>;
}): Promise<Metadata> {
  const { topicId, formId } = await props.params;
  const { briefing } = await loadTopicTestBriefing(topicId, formId);
  if (!briefing) {
    return { title: 'Topic test' };
  }
  const topicLabel = sanitizeHumanTitle(briefing.topicTitle, 'Topic', {
    forbiddenIds: [topicId],
  });
  const title = briefing.title.toLowerCase().includes(topicLabel.toLowerCase())
    ? briefing.title
    : `${briefing.title} · ${topicLabel}`;
  return { title };
}

export default async function TopicTestBriefingPage(props: {
  params: Promise<{ topicId: string; formId: string }>;
}) {
  const { topicId, formId } = await props.params;
  const { learner, briefing } = await loadTopicTestBriefing(topicId, formId);

  if (!learner) {
    const returnTo = `/topics/${encodeURIComponent(topicId)}/tests/${encodeURIComponent(formId)}`;
    redirect(`/sign-in?returnTo=${encodeURIComponent(returnTo)}`);
  }

  if (!briefing) {
    notFound();
  }

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <TopNav learnerEmail={learner.email} />
      <TopicTestBriefingView initialBriefing={briefing} topicId={topicId} />
      <SiteFooter />
    </div>
  );
}
