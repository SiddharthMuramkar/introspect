import { cache } from 'react';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getCurrentLearner } from '@/lib/auth/session';
import { getAssessmentBriefing } from '@/lib/assessments/service';
import type { ExamCode } from '@/lib/content/exam-registry';
import { openExams, requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import {
  shouldShowExamParam,
  signInHref,
  topicTestBriefingHref,
} from '@/lib/course/exam-urls';
import { sanitizeHumanTitle } from '@/lib/course/learner-copy';
import {
  formatExamPageTitle,
  resolveExamShortName,
} from '@/lib/course/page-metadata';
import { getDbPool } from '@/lib/db/pool';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav, type TopNavExamOption } from '@/components/chrome/TopNav';
import { toTopNavExamOptions } from '@/components/chrome/top-nav-exam-options';
import { TopicTestBriefingView } from '@/components/assessments/TopicTestBriefingView';

export const dynamic = 'force-dynamic';

const loadTopicTestBriefing = cache(async (topicId: string, formId: string) => {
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
    const [topicExam, formExam, openCourses] = await Promise.all([
      requireExam(learner, { id: topicId }, pool),
      requireExam(learner, { id: formId }, pool),
      openExams(learner, pool),
    ]);
    if (!topicExam || !formExam || topicExam.examCode !== formExam.examCode) {
      return null;
    }
    const briefing = await getAssessmentBriefing(learner.learnerId, formId, {
      releaseId: formExam.releaseId,
    });
    if (!briefing || briefing.formKind !== 'topic_test' || briefing.topicId !== topicId) {
      return null;
    }
    return {
      briefing,
      examCode: formExam.examCode,
      showExamParam: shouldShowExamParam(openCourses.length),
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
  params: Promise<{ topicId: string; formId: string }>;
}): Promise<Metadata> {
  try {
    const { topicId, formId } = await props.params;
    const { briefing, examCode, showExamParam, openCourseOptions } =
      await loadTopicTestBriefing(topicId, formId);
    if (!briefing) {
      return { title: 'Topic test' };
    }
    const topicLabel = sanitizeHumanTitle(briefing.topicTitle, 'Topic', {
      forbiddenIds: [topicId],
    });
    const baseTitle = briefing.title.toLowerCase().includes(topicLabel.toLowerCase())
      ? briefing.title
      : `${briefing.title} · ${topicLabel}`;
    const shortName = resolveExamShortName(examCode, openCourseOptions);
    return {
      title: formatExamPageTitle(baseTitle, shortName, showExamParam ? 2 : 1),
    };
  } catch {
    return { title: 'Topic test' };
  }
}

export default async function TopicTestBriefingPage(props: {
  params: Promise<{ topicId: string; formId: string }>;
}) {
  const { topicId, formId } = await props.params;
  const { learner, briefing, examCode, showExamParam, openCourseOptions } =
    await loadTopicTestBriefing(topicId, formId);

  if (!learner) {
    redirect(signInHref(topicTestBriefingHref(topicId, formId)));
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
      <TopicTestBriefingView
        initialBriefing={briefing}
        topicId={topicId}
        examCode={examCode}
        showExamParam={showExamParam}
        openCourseCount={openCourseOptions.length}
      />
      <SiteFooter />
    </div>
  );
}
