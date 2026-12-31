import crypto from 'node:crypto';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { RefreshOnBackNavigation } from '@/components/chrome/RefreshOnBackNavigation';
import { toTopNavExamOptions } from '@/components/chrome/top-nav-exam-options';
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
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { buildSignedInMultiExamPageMetadata } from '@/lib/course/page-metadata';
import { getDbPool } from '@/lib/db/pool';
import { readCalendarContextFromCookies } from '@/lib/recall/calendar';
import { CourseHomeView } from '@/components/course/CourseHomeView';

export const dynamic = 'force-dynamic';

export async function generateMetadata(props?: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}): Promise<Metadata> {
  return buildSignedInMultiExamPageMetadata({
    baseTitle: 'Course',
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

export default async function CourseHomePage(props?: {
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
        pathname: '/course',
        registeredExam,
      })
    );
  }

  const pool = await getDbPool();
  const cookieStore = await cookies();
  const calendarCtx = readCalendarContextFromCookies(cookieStore);
  const { data, resolvedExamCode, showExamParam, openCourseOptions } =
    await withExamVisibilityCache(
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
        const homeData = await getCourseHomeForLearner(pool, learner.learnerId, {
          calendarCtx,
          ...(examCtx ? { releaseId: examCtx.releaseId, examCode: examCtx.examCode } : {}),
          openExams: openExamList,
          viewer: learner,
          requestedOpenExam: resolved?.source === 'query',
          includeExamParam,
        });
        return {
          data: homeData,
          resolvedExamCode: examCtx?.examCode ?? 'ccar-f',
          showExamParam: includeExamParam,
          openCourseOptions: toTopNavExamOptions(openExamList),
        };
      }
    );

  const renderId = crypto.randomUUID();
  return (
    <>
      <RefreshOnBackNavigation renderId={renderId} />
      <CourseHomeView
        data={data}
        learnerEmail={learner.email}
        examId={resolvedExamCode}
        showExamParam={showExamParam}
        openExams={openCourseOptions}
      />
    </>
  );
}
