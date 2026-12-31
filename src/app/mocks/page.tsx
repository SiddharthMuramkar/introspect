import crypto from 'node:crypto';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { RefreshOnBackNavigation } from '@/components/chrome/RefreshOnBackNavigation';
import { toTopNavExamOptions } from '@/components/chrome/top-nav-exam-options';
import { MockExamsIndexView } from '@/components/mocks/MockExamsIndexView';
import {
  resolvePageExam,
  validateRegisteredExamParam,
} from '@/lib/auth/chosen-exam';
import { getCurrentLearner } from '@/lib/auth/session';
import { openExams, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import {
  shouldShowExamParam,
  signedOutSignInRedirectHref,
} from '@/lib/course/exam-urls';
import { getDbPool } from '@/lib/db/pool';
import { buildSignedInMultiExamPageMetadata } from '@/lib/course/page-metadata';
import { getMockExamsIndexForLearner } from '@/lib/mocks/service';

export const dynamic = 'force-dynamic';

export async function generateMetadata(props?: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  return buildSignedInMultiExamPageMetadata({
    baseTitle: 'Mock exams',
    searchParams: props?.searchParams,
  });
}

function readExamQueryParam(
  sp: Record<string, string | string[] | undefined> | undefined
): string | null {
  const raw = sp?.exam;
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export default async function MockExamsIndexPage(props?: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [learner, sp] = await Promise.all([
    getCurrentLearner(),
    props?.searchParams ? props.searchParams : Promise.resolve(undefined),
  ]);
  const requestedExam = readExamQueryParam(sp);

  if (!learner) {
    const registeredExam = validateRegisteredExamParam(requestedExam);
    redirect(
      signedOutSignInRedirectHref({
        pathname: '/mocks',
        registeredExam,
      })
    );
  }

  const pool = await getDbPool();
  const { data, examCode, showExamParam, openCourseOptions } = await withExamVisibilityCache(
    async () => {
      const openExamList = await openExams(learner, pool);
      const resolved = resolvePageExam({
        viewer: learner,
        openCourses: openExamList,
        queryExam: requestedExam,
      });
      const examCtx = resolved?.exam ?? null;
      const includeExamParam =
        resolved?.showExamParam ?? shouldShowExamParam(openExamList.length);
      const indexData = await getMockExamsIndexForLearner(pool, learner.learnerId, {
        ...(examCtx ? { releaseId: examCtx.releaseId, examCode: examCtx.examCode } : {}),
        showExamParam: includeExamParam,
      });
      return {
        data: indexData,
        examCode: examCtx?.examCode ?? 'ccar-f',
        showExamParam: includeExamParam,
        openCourseOptions: toTopNavExamOptions(openExamList),
      };
    }
  );

  const renderId = crypto.randomUUID();
  return (
    <>
      <RefreshOnBackNavigation renderId={renderId} />
      <MockExamsIndexView
        data={data}
        learnerEmail={learner.email}
        examCode={examCode}
        showExamParam={showExamParam}
        openExams={openCourseOptions}
      />
    </>
  );
}
