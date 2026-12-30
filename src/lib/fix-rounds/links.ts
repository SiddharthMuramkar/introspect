export interface FixRoundLinkContext {
  examId?: string | null;
  includeExamParam?: boolean;
  isExamOpen?: boolean;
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
 * - `includeExamParam` false/omitted: `/lessons/<lessonId>?beat=<beatId>`
 * - `includeExamParam` true: `/lessons/<lessonId>?beat=<beatId>&exam=<exam_id>`
 *   for ALL exams (including `ccar-f`).
 */
export function buildFixRoundLessonStepHref(
  lessonId: string,
  beatId: string,
  ctx?: FixRoundLinkContext
): string {
  const base = `/lessons/${encodeURIComponent(lessonId)}?beat=${encodeURIComponent(beatId)}`;
  if (!ctx?.includeExamParam) {
    return base;
  }
  const examId = normalizeFixRoundExamId(ctx.examId);
  return `${base}&exam=${encodeURIComponent(examId)}`;
}

/**
 * Rebuilds the `/course` fallback href for `getSuggestedNextMockForLearner` and
 * closed-course Fix Round summaries:
 * - `/course?exam=<exam_id>` iff `includeExamParam === true` AND `isExamOpen !== false`
 * - bare `/course` otherwise (including when the exam is closed to the viewer per #206).
 */
export function buildFixRoundCourseFallbackHref(ctx?: FixRoundLinkContext): string {
  if (ctx?.includeExamParam && ctx.isExamOpen !== false) {
    const examId = normalizeFixRoundExamId(ctx.examId);
    return `/course?exam=${encodeURIComponent(examId)}`;
  }
  return '/course';
}

/**
 * Mock Exam hrefs stay bare (`/mocks/<formId>`).
 */
export function buildFixRoundMockHref(formId: string): string {
  return `/mocks/${encodeURIComponent(formId)}`;
}

/**
 * Assessment results hrefs stay bare (`/attempts/<attemptId>/results`).
 */
export function buildFixRoundResultsHref(attemptId: string): string {
  return `/attempts/${encodeURIComponent(attemptId)}/results`;
}
