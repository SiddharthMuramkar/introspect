import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { getAssessmentBriefing } from '@/lib/assessments/service';
import { sanitizeHumanTitle } from '@/lib/course/learner-copy';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { TopicTestBriefingView } from '@/components/assessments/TopicTestBriefingView';

export const dynamic = 'force-dynamic';

const loadTopicTestBriefing = cache(async (topicId: string, formId: string) => {
  const learner = await getCurrentLearner();
  if (!learner) {
    return { learner: null, briefing: null };
  }
  const briefing = await getAssessmentBriefing(learner.learnerId, formId);
  if (!briefing || briefing.formKind !== 'topic_test' || briefing.topicId !== topicId) {
    return { learner, briefing: null };
  }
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
