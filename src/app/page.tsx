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
import { openExams } from '@/lib/content/exam-visibility';
import { shouldShowExamParam } from '@/lib/course/exam-urls';
import { LandingPage } from '@/components/landing/LandingPage';

export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const target = canonicalUrl(await headers(), '/', { skipPreviewVercelHost: true });
  if (target) redirect(target);

  let learner: { email: string | null } | null = null;
  let examCode: ExamCode | null = null;
  let openCookieExam: ExamCode | null = null;
  let showExamParam = false;
  let guestLessonId: string = GUEST_LESSON_ID;

  try {
    const current = await getCurrentLearner();
    if (current) {
      learner = { email: current.email };
      // Read-only exam visibility check for signed-in learners (single-course layout stays
      // unchanged until #201; unauthenticated visitors without an exam pick remain zero-DB
      // per Issue #86).
      const openCourses = await openExams(current).catch(() => []);
      const resolved = resolvePageExam({
        viewer: current,
        openCourses,
        queryExam: null,
      });
      examCode = resolved?.exam.examCode ?? null;
      showExamParam = resolved?.showExamParam ?? shouldShowExamParam(openCourses.length);
    } else {
      const cookieExam = await readChosenExamCookie();
      if (cookieExam) {
        const openCourses = await openExams(null).catch(() => []);
        const pickedCourse =
          openCourses.find((course) => course.examCode === cookieExam) ?? null;
        if (pickedCourse) {
          openCookieExam = pickedCourse.examCode;
          showExamParam = shouldShowExamParam(openCourses.length);
          guestLessonId = await resolveGuestLessonIdForExamContext(pickedCourse).catch(
            () => GUEST_LESSON_ID
          );
        }
      }
    }
  } catch {
    learner = null;
    examCode = null;
    openCookieExam = null;
    showExamParam = false;
    guestLessonId = GUEST_LESSON_ID;
  }

  return (
    <LandingPage
      learner={learner}
      examCode={examCode}
      openCookieExam={openCookieExam}
      showExamParam={showExamParam}
      guestLessonId={guestLessonId}
    />
  );
}
