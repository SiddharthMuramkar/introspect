import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { getAssessmentBriefing } from '@/lib/assessments/service';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { TopicTestBriefingView } from '@/components/assessments/TopicTestBriefingView';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Topic test' };

export default async function TopicTestBriefingPage(props: {
  params: Promise<{ topicId: string; formId: string }>;
}) {
  const { topicId, formId } = await props.params;
  const learner = await getCurrentLearner();

  if (!learner) {
    const returnTo = `/topics/${encodeURIComponent(topicId)}/tests/${encodeURIComponent(formId)}`;
    redirect(`/sign-in?returnTo=${encodeURIComponent(returnTo)}`);
  }

  const briefing = await getAssessmentBriefing(learner.learnerId, formId);
  if (!briefing || briefing.formKind !== 'topic_test' || briefing.topicId !== topicId) {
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
