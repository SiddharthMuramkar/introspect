import type { LessonProgressStatus } from '@/lib/contracts';
import type { ExamCode } from '@/lib/content/exam-registry';
import type { DbQueryable } from '@/lib/content/projections';

export type WorkedByExamMap = Readonly<Record<string, string>>;

/**
 * Parses `lesson_progress.worked_by_exam` (JSONB object or serialized string) into a clean
 * `examCode -> ISO timestamp` map, ignoring malformed or non-string entries.
 */
export function parseWorkedByExam(raw: unknown): Record<string, string> {
  let obj: unknown = raw;
  if (typeof obj === 'string') {
    try {
      obj = JSON.parse(obj);
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    const trimmedKey = key.trim();
    if (!trimmedKey) continue;
    if (typeof value === 'string' && value.trim().length > 0) {
      out[trimmedKey] = value.trim();
    }
  }
  return out;
}

/**
 * Returns true iff a normal Lesson open for `examCode` must stamp recency on `lesson_progress`:
 * - `status === 'not_started'`, OR
 * - `status === 'in_progress'` and that exam has no timestamp yet:
 *   - For `ccar-f`: `last_worked_at IS NULL` AND `worked_by_exam` lacks `'ccar-f'`
 *   - For non-`ccar-f`: `worked_by_exam` lacks `examCode`
 *
 * Warm opens of already-stamped `in_progress` Lessons (and completed Lessons) return `false`
 * so they remain completely write-free (preserving warm-open query counts and keeping older
 * Architect Foundations Lessons out of Priority 3).
 */
export function needsLessonOpenWorkStamp(params: {
  status: LessonProgressStatus;
  lastWorkedAt: string | null | undefined;
  workedByExam: WorkedByExamMap | null | undefined;
  examCode: ExamCode;
}): boolean {
  if (params.status === 'not_started') {
    return true;
  }
  if (params.status !== 'in_progress') {
    return false;
  }
  if (params.examCode === 'ccar-f') {
    const hasLastWorkedAt = Boolean(params.lastWorkedAt && params.lastWorkedAt.trim().length > 0);
    const hasLegacyCcarF = Boolean(params.workedByExam?.['ccar-f']);
    return !hasLastWorkedAt && !hasLegacyCcarF;
  }
  return !params.workedByExam?.[params.examCode];
}

/**
 * Stamps Lesson work recency for normal interaction paths (widget state PATCH, Tutor turns):
 * - Architect Foundations (`ccar-f`): promotes `not_started` -> `in_progress` and writes
 *   `last_worked_at = now` (and `updated_at = now` on `not_started` promotion), unchanged.
 * - Other exams: promotes `not_started` -> `in_progress` and merges an ISO UTC timestamp into
 *   `worked_by_exam[<exam>]` WITHOUT touching `last_worked_at`, `worked_by_exam['ccar-f']`,
 *   or `updated_at`.
 */
export async function touchLessonWorkedForExam(
  db: DbQueryable,
  params: {
    learnerId: string;
    lessonId: string;
    examCode: ExamCode;
    now: Date;
  }
): Promise<void> {
  if (params.examCode === 'ccar-f') {
    await db.query(
      `UPDATE lesson_progress
          SET status = CASE WHEN status = 'not_started' THEN 'in_progress' ELSE status END,
              updated_at = CASE WHEN status = 'not_started' THEN $3 ELSE updated_at END,
              last_worked_at = $3
        WHERE learner_id = $1
          AND lesson_id = $2`,
      [params.learnerId, params.lessonId, params.now]
    );
    return;
  }

  const nowIso = params.now.toISOString();
  await db.query(
    `UPDATE lesson_progress
        SET status = CASE WHEN status = 'not_started' THEN 'in_progress' ELSE status END,
            worked_by_exam = worked_by_exam || jsonb_build_object($3::text, to_jsonb($4::text))
      WHERE learner_id = $1
        AND lesson_id = $2`,
    [params.learnerId, params.lessonId, params.examCode, nowIso]
  );
}

/**
 * Stamps Lesson recency on a normal Lesson open when `needsLessonOpenWorkStamp` is true
 * (or when the `lesson_progress` row is missing for an existing session):
 * - Architect Foundations (`ccar-f`): writes `last_worked_at` (and `updated_at` on creation /
 *   `not_started` promotion) only if `not_started` or unstamped `in_progress`.
 * - Other exams: merges ISO UTC timestamp into `worked_by_exam[<exam>]` without touching
 *   `last_worked_at`, `worked_by_exam['ccar-f']`, or `updated_at` on existing rows.
 */
export async function stampLessonOpenWorkedForExam(
  db: DbQueryable,
  params: {
    learnerId: string;
    lessonId: string;
    examCode: ExamCode;
    now: Date;
    totalBeats: number;
    currentBeatIndex?: number;
    rowExists: boolean;
  }
): Promise<void> {
  const safeTotalBeats = Math.max(1, params.totalBeats);
  const safeBeatIndex = Math.max(
    0,
    Math.min(params.currentBeatIndex ?? 0, safeTotalBeats - 1)
  );

  if (params.examCode === 'ccar-f') {
    if (params.rowExists) {
      await db.query(
        `UPDATE lesson_progress
            SET status = CASE WHEN status = 'not_started' THEN 'in_progress' ELSE status END,
                last_worked_at = $3,
                updated_at = CASE WHEN status = 'not_started' THEN $3 ELSE updated_at END
          WHERE learner_id = $1
            AND lesson_id = $2
            AND (
              status = 'not_started'
              OR (status = 'in_progress' AND last_worked_at IS NULL AND NOT (worked_by_exam ? 'ccar-f'))
            )`,
        [params.learnerId, params.lessonId, params.now]
      );
      return;
    }

    await db.query(
      `INSERT INTO lesson_progress (
         learner_id, lesson_id, status, current_beat_index, total_beats,
         completed_beats_json, updated_at, last_worked_at, worked_by_exam
       )
       VALUES ($1, $2, 'in_progress', $3, $4, '[]', $5, $5, '{}'::jsonb)
       ON CONFLICT (learner_id, lesson_id) DO UPDATE
          SET status = CASE
                WHEN lesson_progress.status = 'not_started' THEN 'in_progress'
                ELSE lesson_progress.status
              END,
              total_beats = GREATEST(lesson_progress.total_beats, EXCLUDED.total_beats),
              updated_at = CASE
                WHEN lesson_progress.status = 'not_started' THEN EXCLUDED.updated_at
                ELSE lesson_progress.updated_at
              END,
              last_worked_at = CASE
                WHEN lesson_progress.status = 'not_started'
                  OR (
                    lesson_progress.status = 'in_progress'
                    AND lesson_progress.last_worked_at IS NULL
                    AND NOT (lesson_progress.worked_by_exam ? 'ccar-f')
                  )
                THEN EXCLUDED.last_worked_at
                ELSE lesson_progress.last_worked_at
              END`,
      [params.learnerId, params.lessonId, safeBeatIndex, safeTotalBeats, params.now]
    );
    return;
  }

  const nowIso = params.now.toISOString();
  if (params.rowExists) {
    await db.query(
      `UPDATE lesson_progress
          SET status = CASE WHEN status = 'not_started' THEN 'in_progress' ELSE status END,
              worked_by_exam = worked_by_exam || jsonb_build_object($3::text, to_jsonb($4::text))
        WHERE learner_id = $1
          AND lesson_id = $2
          AND (
            status = 'not_started'
            OR (status = 'in_progress' AND NOT (worked_by_exam ? $3::text))
          )`,
      [params.learnerId, params.lessonId, params.examCode, nowIso]
    );
    return;
  }

  await db.query(
    `INSERT INTO lesson_progress (
       learner_id, lesson_id, status, current_beat_index, total_beats,
       completed_beats_json, updated_at, last_worked_at, worked_by_exam
     )
     VALUES (
       $1, $2, 'in_progress', $3, $4, '[]', $5, NULL,
       jsonb_build_object($6::text, to_jsonb($7::text))
     )
     ON CONFLICT (learner_id, lesson_id) DO UPDATE
        SET status = CASE
              WHEN lesson_progress.status = 'not_started' THEN 'in_progress'
              ELSE lesson_progress.status
            END,
            total_beats = GREATEST(lesson_progress.total_beats, EXCLUDED.total_beats),
            worked_by_exam = CASE
              WHEN lesson_progress.status = 'not_started'
                OR (
                  lesson_progress.status = 'in_progress'
                  AND NOT (lesson_progress.worked_by_exam ? $6::text)
                )
              THEN lesson_progress.worked_by_exam || EXCLUDED.worked_by_exam
              ELSE lesson_progress.worked_by_exam
            END`,
    [
      params.learnerId,
      params.lessonId,
      safeBeatIndex,
      safeTotalBeats,
      params.now,
      params.examCode,
      nowIso,
    ]
  );
}
