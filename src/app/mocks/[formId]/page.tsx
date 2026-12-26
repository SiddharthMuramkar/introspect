import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { MockExamBriefingView } from '@/components/mocks/MockExamBriefingView';
import { getCurrentLearner } from '@/lib/auth/session';
import { getDbPool } from '@/lib/db/pool';
import { getMockExamBriefingForLearner } from '@/lib/mocks/service';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Mock exam' };

export default async function MockExamBriefingPage(props: {
  params: Promise<{ formId: string }>;
}) {
  const { formId } = await props.params;
  const learner = await getCurrentLearner();

  if (!learner) {
    const returnTo = `/mocks/${encodeURIComponent(formId)}`;
    redirect(`/sign-in?returnTo=${encodeURIComponent(returnTo)}`);
  }

  const pool = await getDbPool();
  const briefing = await getMockExamBriefingForLearner(pool, learner.learnerId, formId);
  if (!briefing) {
    notFound();
  }

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <TopNav learnerEmail={learner.email} />
      <MockExamBriefingView initialBriefing={briefing} />
      <SiteFooter />
    </div>
  );
}
