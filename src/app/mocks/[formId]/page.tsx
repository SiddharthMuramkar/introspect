import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { MockExamBriefingView } from '@/components/mocks/MockExamBriefingView';
import { getCurrentLearner } from '@/lib/auth/session';
import { requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { formatMockExamName } from '@/lib/course/learner-copy';
import { getDbPool } from '@/lib/db/pool';
import { getMockExamBriefingForLearner } from '@/lib/mocks/service';

export const dynamic = 'force-dynamic';

const loadMockBriefing = cache(async (formId: string) => {
  const learner = await getCurrentLearner();
  if (!learner) {
    return { learner: null, briefing: null };
  }
  const pool = await getDbPool();
  const briefing = await withExamVisibilityCache(async () => {
    const examCtx = await requireExam(learner, { id: formId }, pool);
    if (!examCtx) {
      return null;
    }
    return getMockExamBriefingForLearner(pool, learner.learnerId, formId, {
      releaseId: examCtx.releaseId,
      examCode: examCtx.examCode,
    });
  });
  return { learner, briefing };
});

export async function generateMetadata(props: {
  params: Promise<{ formId: string }>;
}): Promise<Metadata> {
  const { formId } = await props.params;
  const { briefing } = await loadMockBriefing(formId);
  if (!briefing) {
    return { title: 'Mock exam' };
  }
  const title = formatMockExamName({
    displayOrder: briefing.displayOrder,
    stableFormId: briefing.stableFormId,
    formId: briefing.formId,
    rawTitle: briefing.title,
  });
  return { title };
}

export default async function MockExamBriefingPage(props: {
  params: Promise<{ formId: string }>;
}) {
  const { formId } = await props.params;
  const { learner, briefing } = await loadMockBriefing(formId);

  if (!learner) {
    const returnTo = `/mocks/${encodeURIComponent(formId)}`;
    redirect(`/sign-in?returnTo=${encodeURIComponent(returnTo)}`);
  }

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
