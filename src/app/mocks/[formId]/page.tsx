import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav, type TopNavExamOption } from '@/components/chrome/TopNav';
import { toTopNavExamOptions } from '@/components/chrome/top-nav-exam-options';
import { MockExamBriefingView } from '@/components/mocks/MockExamBriefingView';
import { getCurrentLearner } from '@/lib/auth/session';
import type { ExamCode } from '@/lib/content/exam-registry';
import { openExams, requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import {
  mockBriefingHref,
  shouldShowExamParam,
  signInHref,
} from '@/lib/course/exam-urls';
import { formatMockExamName } from '@/lib/course/learner-copy';
import {
  formatExamPageTitle,
  resolveExamShortName,
} from '@/lib/course/page-metadata';
import { getDbPool } from '@/lib/db/pool';
import { getMockExamBriefingForLearner } from '@/lib/mocks/service';

export const dynamic = 'force-dynamic';

const loadMockBriefing = cache(async (formId: string) => {
  const learner = await getCurrentLearner();
  if (!learner) {
    return {
      learner: null,
      briefing: null,
      examCode: null as ExamCode | null,
      showExamParam: false,
      openCourseOptions: [] as TopNavExamOption[],
    };
  }
  const pool = await getDbPool();
  const loaded = await withExamVisibilityCache(async () => {
    const [examCtx, openCourses] = await Promise.all([
      requireExam(learner, { id: formId }, pool),
      openExams(learner, pool),
    ]);
    if (!examCtx) {
      return null;
    }
    const showExamParam = shouldShowExamParam(openCourses.length);
    const briefing = await getMockExamBriefingForLearner(pool, learner.learnerId, formId, {
      releaseId: examCtx.releaseId,
      examCode: examCtx.examCode,
      showExamParam,
    });
    if (!briefing) {
      return null;
    }
    return {
      briefing,
      examCode: examCtx.examCode,
      showExamParam,
      openCourseOptions: toTopNavExamOptions(openCourses),
    };
  });
  return {
    learner,
    briefing: loaded?.briefing ?? null,
    examCode: loaded?.examCode ?? null,
    showExamParam: loaded?.showExamParam ?? false,
    openCourseOptions: loaded?.openCourseOptions ?? [],
  };
});

export async function generateMetadata(props: {
  params: Promise<{ formId: string }>;
}): Promise<Metadata> {
  try {
    const { formId } = await props.params;
    const { briefing, examCode, showExamParam, openCourseOptions } =
      await loadMockBriefing(formId);
    if (!briefing) {
      return { title: 'Mock exam' };
    }
    const baseTitle = formatMockExamName({
      displayOrder: briefing.displayOrder,
      stableFormId: briefing.stableFormId,
      formId: briefing.formId,
      rawTitle: briefing.title,
    });
    const shortName = resolveExamShortName(examCode, openCourseOptions);
    return {
      title: formatExamPageTitle(baseTitle, shortName, showExamParam ? 2 : 1),
    };
  } catch {
    return { title: 'Mock exam' };
  }
}

export default async function MockExamBriefingPage(props: {
  params: Promise<{ formId: string }>;
}) {
  const { formId } = await props.params;
  const { learner, briefing, examCode, showExamParam, openCourseOptions } =
    await loadMockBriefing(formId);

  if (!learner) {
    redirect(signInHref(mockBriefingHref(formId)));
  }

  if (!briefing) {
    notFound();
  }

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <TopNav
        learnerEmail={learner.email}
        examCode={examCode}
        showExamParam={showExamParam}
        openExams={openCourseOptions}
      />
      <MockExamBriefingView
        initialBriefing={briefing}
        examCode={examCode}
        showExamParam={showExamParam}
        openCourseCount={openCourseOptions.length}
      />
      <SiteFooter />
    </div>
  );
}
