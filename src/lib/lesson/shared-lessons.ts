import { examOfId, type ExamCode } from '@/lib/content/exam-registry';
import type { DbQueryable } from '@/lib/content/projections';
import { shouldShowExamParam } from '@/lib/course/exam-urls';

/**
 * Returns the set of `lesson_id`s treated as Shared Lessons when generating links
 * inside `targetExamCode`:
 * - Present in 2+ open Courses (`COUNT(DISTINCT content_release_id) > 1`), OR
 * - Opened in a non-home Course (`examOfId(lesson_id) !== targetExamCode`).
 *
 * Returns an empty set with ZERO DB queries when `openCourses.length < 2`
 * (`!shouldShowExamParam(openCourses.length)`), preserving single-course query budgets.
 */
export async function loadSharedLessonIdsForExam(
  db: DbQueryable,
  targetExamCode: ExamCode,
  openCourses:
    | ReadonlyArray<{ readonly examCode: ExamCode; readonly releaseId: string }>
    | null
    | undefined
): Promise<ReadonlySet<string>> {
  if (!openCourses || !shouldShowExamParam(openCourses.length)) {
    return new Set<string>();
  }
  const releaseIds = [...new Set(openCourses.map((c) => c.releaseId).filter(Boolean))];
  if (releaseIds.length === 0) {
    return new Set<string>();
  }
  const res = await db.query<{ lesson_id: string; open_course_count: number | string }>(
    `SELECT lesson_id, COUNT(DISTINCT content_release_id)::int AS open_course_count
       FROM lessons
      WHERE content_release_id = ANY($1::text[])
      GROUP BY lesson_id`,
    [releaseIds]
  );
  const shared = new Set<string>();
  for (const row of res?.rows ?? []) {
    const count = Number(row.open_course_count);
    let homeExam: ExamCode | null = null;
    try {
      homeExam = examOfId(row.lesson_id);
    } catch {
      homeExam = null;
    }
    if (count > 1 || (homeExam !== null && homeExam !== targetExamCode)) {
      shared.add(row.lesson_id);
    }
  }
  return shared;
}
