import type { ExamCode } from '@/lib/content/exam-registry';
import {
  courseHomeHref,
  lessonHref,
  questionsHref,
  shouldCarryLessonExamParam,
  shouldShowExamParam,
} from '@/lib/course/exam-urls';

/**
 * Client-safe recall URL helpers wired through `src/lib/course/exam-urls.ts` (#220).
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
  readonly isSharedLesson?: boolean;
  readonly isCourseOpen?: boolean;
}

/**
 * Rebuilds a Step link from `lessonId`, `beatId`, row `exam_id` (legacy rows default
 * to `'ccar-f'`), and `shouldShowExamParam(openExamCount)` (`openExamCount >= 2`).
 * - Bare `/lessons/<id>?beat=<beat>&from=questions` when `openExamCount < 2` (or closed course).
 * - Appends `&exam=<examId>` when `openExamCount >= 2` (and `isSharedLesson !== false`).
 */
export function buildRecallStepHref(
  lessonId: string,
  beatId: string,
  options?: RecallStepHrefOptions
): string {
  const examId = normalizeRecallExamId(options?.examId);
  const showExamParam = shouldShowExamParam(options?.openExamCount ?? 1);
  const base = lessonHref(lessonId, { beatId, from: 'questions' });
  const carryExam = shouldCarryLessonExamParam({
    showExamParam,
    isSharedLesson: options?.isSharedLesson ?? true,
    isCourseOpen: options?.isCourseOpen,
  });
  if (carryExam) {
    return `${base}&exam=${encodeURIComponent(examId)}`;
  }
  return base;
}

export interface RecallExamLinkOptions {
  readonly examId?: string | null;
  readonly openExamCount?: number;
  /** Retained for caller compatibility; #220 strictly bases `?exam=` on `openExamCount >= 2`. */
  readonly requestedOpenExam?: boolean;
}

/**
 * Unified #220 `?exam=` rule for `applyRecallQuestions` `ctaHref`, recall `"Back to course"`
 * links, and empty/locked `/questions` redirects:
 * - Strictly `true` iff two or more Courses are open (`openExamCount >= 2`).
 * - Always `false` with 1 open Course, even when `?exam=` was requested in the URL.
 */
export function shouldIncludeRecallExamParam(options?: RecallExamLinkOptions): boolean {
  return shouldShowExamParam(options?.openExamCount ?? 1);
}

export function buildRecallCourseHref(options?: RecallExamLinkOptions): string {
  const examId = normalizeRecallExamId(options?.examId) as ExamCode;
  return courseHomeHref({
    exam: examId,
    showExamParam: shouldIncludeRecallExamParam(options),
  });
}

export function buildRecallQuestionsHref(options?: RecallExamLinkOptions): string {
  const examId = normalizeRecallExamId(options?.examId) as ExamCode;
  return questionsHref({
    exam: examId,
    showExamParam: shouldIncludeRecallExamParam(options),
  });
}
