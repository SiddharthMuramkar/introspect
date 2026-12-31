import crypto from 'node:crypto';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { RefreshOnBackNavigation } from '@/components/chrome/RefreshOnBackNavigation';
import { toTopNavExamOptions } from '@/components/chrome/top-nav-exam-options';
import { TopicDetailView } from '@/components/course/TopicDetailView';
import { getCurrentLearner } from '@/lib/auth/session';
import { openExams, requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { getCourseOutline } from '@/lib/content/projections';
import {
  shouldShowExamParam,
  signInHref,
  topicHref,
} from '@/lib/course/exam-urls';
import { getTopicDetailForLearner } from '@/lib/course/home-service';
import { formatLearnerTitle } from '@/lib/course/learner-copy';
import { formatExamPageTitle } from '@/lib/course/page-metadata';
import { getDbPool } from '@/lib/db/pool';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ topicId: string }>;
}): Promise<Metadata> {
  try {
    const { topicId } = await params;
    const learner = await getCurrentLearner();
    if (!learner) {
      return { title: 'Topic' };
    }
    const pool = await getDbPool();
    return await withExamVisibilityCache(async () => {
      const [examCtx, openCourses] = await Promise.all([
        requireExam(learner, { id: topicId }, pool),
        openExams(learner, pool),
      ]);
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
              return {
                title: formatExamPageTitle(
                  formatted,
                  examCtx.contract.shortName,
                  openCourses.length
                ),
              };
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
    redirect(signInHref(topicHref(topicId)));
  }

  const pool = await getDbPool();
  const resolved = await withExamVisibilityCache(async () => {
    const [examCtx, openCourses] = await Promise.all([
      requireExam(learner, { id: topicId }, pool),
      openExams(learner, pool),
    ]);
    if (!examCtx) {
      return null;
    }
    const showExamParam = shouldShowExamParam(openCourses.length);
    const detail = await getTopicDetailForLearner(pool, learner.learnerId, topicId, {
      releaseId: examCtx.releaseId,
      examCode: examCtx.examCode,
      openExams: openCourses,
      showExamParam,
    });
    if (!detail) {
      return null;
    }
    return {
      detail,
      examCode: examCtx.examCode,
      showExamParam,
      openCourseOptions: toTopNavExamOptions(openCourses),
    };
  });

  if (!resolved) {
    notFound();
  }

  const renderId = crypto.randomUUID();
  return (
    <>
      <RefreshOnBackNavigation renderId={renderId} />
      <TopicDetailView
        detail={resolved.detail}
        learnerEmail={learner.email}
        examCode={resolved.examCode}
        showExamParam={resolved.showExamParam}
        openExams={resolved.openCourseOptions}
      />
    </>
  );
}
