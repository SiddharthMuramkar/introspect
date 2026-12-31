import type { ExamCode } from '@/lib/content/exam-registry';

/**
 * Serializable open-exam option passed from Server Components to client `TopNav`.
 *
 * CLIENT-SAFE MODULE: Uses only type-only imports from `exam-registry.ts` so the
 * server-only exam contract registry never enters browser bundles.
 */
export interface TopNavExamOption {
  readonly examCode: ExamCode;
  readonly shortName: string;
}

export interface OpenCourseNavInput {
  readonly examCode: ExamCode;
  readonly contract?: {
    readonly shortName?: string;
    readonly liveRowId?: number;
  } | null;
}

/**
 * Maps server-resolved open Courses into client-safe `TopNav` switcher items,
 * ordered deterministically by contract row order (`liveRowId`).
 */
export function toTopNavExamOptions(
  openCourses: readonly OpenCourseNavInput[] | null | undefined
): TopNavExamOption[] {
  if (!openCourses || openCourses.length === 0) return [];
  const validCourses = openCourses.filter(
    (course): course is { readonly examCode: ExamCode; readonly contract: { readonly shortName: string; readonly liveRowId?: number } } =>
      typeof course?.contract?.shortName === 'string' &&
      course.contract.shortName.length > 0
  );
  if (validCourses.length === 0) return [];
  const sorted = [...validCourses].sort(
    (a, b) =>
      (a.contract.liveRowId ?? Number.MAX_SAFE_INTEGER) -
      (b.contract.liveRowId ?? Number.MAX_SAFE_INTEGER)
  );
  return sorted.map((course) => ({
    examCode: course.examCode,
    shortName: course.contract.shortName,
  }));
}
