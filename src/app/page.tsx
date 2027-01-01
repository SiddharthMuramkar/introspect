import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { readChosenExamCookie, resolvePageExam } from '@/lib/auth/chosen-exam';
import {
  GUEST_LESSON_ID,
  resolveGuestLessonIdForExamContext,
} from '@/lib/auth/guest';
import { canonicalUrl } from '@/lib/auth/request-context';
import { getCurrentLearner } from '@/lib/auth/session';
import type { ExamCode } from '@/lib/content/exam-registry';
import {
  openExams,
  withExamVisibilityCache,
  type ExamContext,
} from '@/lib/content/exam-visibility';
import { shouldShowExamParam } from '@/lib/course/exam-urls';
import { LandingPage, type HomeExamOption } from '@/components/landing/LandingPage';

export const dynamic = 'force-dynamic';

function toHomeExamOptions(openCourses: readonly ExamContext[]): HomeExamOption[] {
  return [...openCourses]
    .sort((a, b) => a.contract.liveRowId - b.contract.liveRowId)
    .map((course) => ({
      examCode: course.examCode,
      shortName: course.contract.shortName,
      fullName: course.contract.fullName,
      blueprintLabel: course.contract.blueprintLabel,
      homeDescription: course.contract.homeDescription ?? course.contract.courseSummary ?? '',
      questionsPerMock: course.contract.mockShape.questionsPerMock,
      timeLimitMinutes: course.contract.mockShape.timeLimitMinutes,
      passMark: course.contract.mockShape.passMark,
      maxScaledScore: course.contract.mockShape.maxScaledScore,
      hasPrerequisite: course.contract.prerequisiteExamCode !== null,
    }));
}

export default async function HomePage() {
  const target = canonicalUrl(await headers(), '/', { skipPreviewVercelHost: true });
  if (target) redirect(target);

  let learner: { email: string | null } | null = null;
  let examCode: ExamCode | null = null;
  let openCookieExam: ExamCode | null = null;
  let showExamParam = false;
  let guestLessonId: string = GUEST_LESSON_ID;
  let openCourseOptions: HomeExamOption[] = [];

  try {
    const current = await getCurrentLearner();
    await withExamVisibilityCache(async () => {
      if (current) {
        learner = { email: current.email };
        const openCourses = await openExams(current).catch(() => []);
        openCourseOptions = toHomeExamOptions(openCourses);
        const resolved = resolvePageExam({
          viewer: current,
          openCourses,
          queryExam: null,
        });
        examCode = resolved?.exam.examCode ?? null;
        showExamParam = resolved?.showExamParam ?? shouldShowExamParam(openCourses.length);
      } else {
        const [cookieExam, openCourses] = await Promise.all([
          readChosenExamCookie(),
          openExams(null).catch(() => []),
        ]);
        openCourseOptions = toHomeExamOptions(openCourses);
        showExamParam = shouldShowExamParam(openCourses.length);
        if (cookieExam) {
          const pickedCourse =
            openCourses.find((course) => course.examCode === cookieExam) ?? null;
          if (pickedCourse) {
            openCookieExam = pickedCourse.examCode;
            guestLessonId = await resolveGuestLessonIdForExamContext(pickedCourse).catch(
              () => GUEST_LESSON_ID
            );
          }
        }
      }
    });
  } catch {
    learner = null;
    examCode = null;
    openCookieExam = null;
    showExamParam = false;
    guestLessonId = GUEST_LESSON_ID;
    openCourseOptions = [];
  }

  return (
    <LandingPage
      learner={learner}
      examCode={examCode}
      openCookieExam={openCookieExam}
      showExamParam={showExamParam}
      guestLessonId={guestLessonId}
      openExams={openCourseOptions}
    />
  );
}
