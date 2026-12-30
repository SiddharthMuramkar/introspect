/**
 * Client-safe recall URL helpers (#209).
 *
 * Intentionally keeps ZERO runtime imports of server-only exam modules
 * (`exam-contracts`, `exam-registry`, `exam-visibility`, `schemas`) so `'use client'`
 * components can import these helpers safely.
 */

export function normalizeRecallExamId(raw?: string | null): string {
  if (typeof raw !== 'string') return 'ccar-f';
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === 'cca-f' || trimmed === 'ccar-f') {
    return 'ccar-f';
  }
  return trimmed;
}

export interface RecallStepHrefOptions {
  readonly examId?: string | null;
  readonly openExamCount?: number;
}

/**
 * Rule A: Rebuilds a Step link from `lessonId`, `beatId`, row `exam_id`, and `openExams(viewer).length`.
 * - Bare `/lessons/<id>?beat=<beat>&from=questions` when `openExamCount < 2` and `examId === 'ccar-f'`.
 * - Appends `&exam=<examId>` when `openExamCount >= 2` or `examId !== 'ccar-f'`.
 */
export function buildRecallStepHref(
  lessonId: string,
  beatId: string,
  options?: RecallStepHrefOptions
): string {
  const examId = normalizeRecallExamId(options?.examId);
  const openExamCount = options?.openExamCount ?? 1;
  const base = `/lessons/${encodeURIComponent(lessonId)}?beat=${encodeURIComponent(beatId)}&from=questions`;
  if (openExamCount >= 2 || examId !== 'ccar-f') {
    return `${base}&exam=${encodeURIComponent(examId)}`;
  }
  return base;
}

export interface RecallExamLinkOptions {
  readonly examId?: string | null;
  readonly openExamCount?: number;
  readonly requestedOpenExam?: boolean;
}

/**
 * Rule B: Shared `?exam=` rule for `applyRecallQuestions` `ctaHref`, recall `"Back to course"`
 * links, and empty/locked `/questions` redirects.
 * - Bare `/course` or `/questions` when 1 Course is open (`openExamCount < 2`), no open `?exam=`
 *   was requested, and `examId === 'ccar-f'`.
 * - Includes `?exam=<examId>` when 2+ Courses are open, an open `?exam=` was requested, or
 *   `examId !== 'ccar-f'`.
 */
export function shouldIncludeRecallExamParam(options?: RecallExamLinkOptions): boolean {
  const examId = normalizeRecallExamId(options?.examId);
  const openExamCount = options?.openExamCount ?? 1;
  const requestedOpenExam = options?.requestedOpenExam === true;
  return openExamCount >= 2 || requestedOpenExam || examId !== 'ccar-f';
}

export function buildRecallCourseHref(options?: RecallExamLinkOptions): string {
  const examId = normalizeRecallExamId(options?.examId);
  if (shouldIncludeRecallExamParam(options)) {
    return `/course?exam=${encodeURIComponent(examId)}`;
  }
  return '/course';
}

export function buildRecallQuestionsHref(options?: RecallExamLinkOptions): string {
  const examId = normalizeRecallExamId(options?.examId);
  if (shouldIncludeRecallExamParam(options)) {
    return `/questions?exam=${encodeURIComponent(examId)}`;
  }
  return '/questions';
}
