-- 0035_exam_scoped_progress_and_fix_rounds.sql
-- Additive schema for exam-scoped Fix Rounds, Tutor turns, and Lesson recency (#208):
-- - fix_rounds.exam_id (NOT NULL DEFAULT 'ccar-f') + fix_rounds_one_open_per_exam_idx
--   (legacy fix_rounds_one_open_per_learner_idx stays intact until #219)
-- - turns.exam_id (NOT NULL DEFAULT 'ccar-f')
-- - lesson_progress.worked_by_exam (JSONB NOT NULL DEFAULT '{}' with object check)
--   with idempotent backfill of worked_by_exam['ccar-f'] from updated_at on pre-0031
--   non-not_started rows where last_worked_at IS NULL (without altering last_worked_at).
--
-- A busy table fails the transaction with 55P03 after 500ms instead of blocking the app;
-- migrate.ts wraps each file in BEGIN/COMMIT so SET LOCAL ends with this file.

SET LOCAL lock_timeout = '500ms';

ALTER TABLE fix_rounds
  ADD COLUMN IF NOT EXISTS exam_id TEXT NOT NULL DEFAULT 'ccar-f';

CREATE UNIQUE INDEX IF NOT EXISTS fix_rounds_one_open_per_exam_idx
  ON fix_rounds (learner_id, exam_id)
  WHERE status = 'open';

ALTER TABLE turns
  ADD COLUMN IF NOT EXISTS exam_id TEXT NOT NULL DEFAULT 'ccar-f';

ALTER TABLE lesson_progress
  ADD COLUMN IF NOT EXISTS worked_by_exam JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'lesson_progress'::regclass
       AND conname = 'lesson_progress_worked_by_exam_object_check'
  ) THEN
    ALTER TABLE lesson_progress
      ADD CONSTRAINT lesson_progress_worked_by_exam_object_check
      CHECK (jsonb_typeof(worked_by_exam) = 'object');
  END IF;
END $$;

UPDATE lesson_progress
   SET worked_by_exam = worked_by_exam || jsonb_build_object(
         'ccar-f',
         to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
       )
 WHERE status <> 'not_started'
   AND last_worked_at IS NULL
   AND NOT (worked_by_exam ? 'ccar-f');
