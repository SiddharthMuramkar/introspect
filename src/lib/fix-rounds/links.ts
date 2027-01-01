import type { ExamCode } from '@/lib/content/exam-registry';
import {
  attemptCourseBackHref,
  attemptResultsHref,
  lessonHref,
  mockBriefingHref,
  shouldCarryLessonExamParam,
} from '@/lib/course/exam-urls';

export interface FixRoundLinkContext {
  examId?: string | null;
  includeExamParam?: boolean;
  isExamOpen?: boolean;
  isSharedLesson?: boolean;
}

/**
 * Normalizes a Fix Round's `exam_id` (legacy pre-0035 rows default to `'ccar-f'`).
 */
export function normalizeFixRoundExamId(examId?: string | null): string {
  const trimmed = typeof examId === 'string' ? examId.trim() : '';
  return trimmed.length > 0 ? trimmed : 'ccar-f';
}

/**
 * Rebuilds a Fix Round Lesson Step deep-link strictly from `(lessonId, beatId, examId)`
 * and viewer-scoped `includeExamParam` (`openExams(viewer).length > 1`), ALWAYS ignoring
 * any stored `href` in `fix_rounds.steps_json`.
 *
 * - `includeExamParam` false/omitted or closed course: `/lessons/<lessonId>?beat=<beatId>`
 * - `includeExamParam` true (open course): `/lessons/<lessonId>?beat=<beatId>&exam=<exam_id>`
 *   for ALL exams (including legacy null rows defaulting to `ccar-f`).
 */
export function buildFixRoundLessonStepHref(
  lessonId: string,
  beatId: string,
  ctx?: FixRoundLinkContext
): string {
  const base = lessonHref(lessonId, { beatId });
  const carryExam = shouldCarryLessonExamParam({
    showExamParam: Boolean(ctx?.includeExamParam),
    isSharedLesson: ctx?.isSharedLesson ?? true,
    isCourseOpen: ctx?.isExamOpen,
  });
  if (!carryExam) {
    return base;
  }
  const examId = normalizeFixRoundExamId(ctx?.examId);
  return `${base}&exam=${encodeURIComponent(examId)}`;
}

/**
 * Rebuilds the `/course` fallback href for `getSuggestedNextMockForLearner` and
 * closed-course Fix Round summaries via the central URL builder (#220):
 * - `/course?exam=<exam_id>` iff `includeExamParam === true` AND `isExamOpen !== false`
 * - bare `/course` otherwise (including when the exam is closed to the viewer per #206).
 */
export function buildFixRoundCourseFallbackHref(ctx?: FixRoundLinkContext): string {
  return attemptCourseBackHref({
    exam: normalizeFixRoundExamId(ctx?.examId) as ExamCode,
    showExamParam: Boolean(ctx?.includeExamParam),
    isCourseOpen: ctx?.isExamOpen,
  });
}

/**
 * Mock Exam hrefs stay bare (`/mocks/<formId>`).
 */
export function buildFixRoundMockHref(formId: string): string {
  return mockBriefingHref(formId);
}

/**
 * Assessment results hrefs stay bare (`/attempts/<attemptId>/results`).
 */
export function buildFixRoundResultsHref(attemptId: string): string {
  return attemptResultsHref(attemptId);
}
