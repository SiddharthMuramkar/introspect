-- 0036_exam_scoped_daily_recall.sql
-- Additive schema for exam-scoped daily review sets and per-exam "Skip today" (#209):
-- - recall_daily_sessions.exam_id (NOT NULL DEFAULT 'ccar-f') +
--   recall_daily_sessions_exam_date_idx on (learner_id, exam_id, local_date)
--   (legacy recall_daily_sessions_learner_id_local_date_key and
--   uq_tutor_sessions_learner_recall_date stay intact until #219)
-- - recall_learner_settings.skipped_by_exam (JSONB NOT NULL DEFAULT '{}' with object check)
--
-- A busy table fails the transaction with 55P03 after 500ms instead of blocking the app;
-- migrate.ts wraps each file in BEGIN/COMMIT so SET LOCAL ends with this file.

SET LOCAL lock_timeout = '500ms';

ALTER TABLE recall_daily_sessions
  ADD COLUMN IF NOT EXISTS exam_id TEXT NOT NULL DEFAULT 'ccar-f';

CREATE UNIQUE INDEX IF NOT EXISTS recall_daily_sessions_exam_date_idx
  ON recall_daily_sessions (learner_id, exam_id, local_date);

ALTER TABLE recall_learner_settings
  ADD COLUMN IF NOT EXISTS skipped_by_exam JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conrelid = 'recall_learner_settings'::regclass
       AND conname = 'recall_learner_settings_skipped_by_exam_object_check'
  ) THEN
    ALTER TABLE recall_learner_settings
      ADD CONSTRAINT recall_learner_settings_skipped_by_exam_object_check
      CHECK (jsonb_typeof(skipped_by_exam) = 'object');
  END IF;
END $$;
