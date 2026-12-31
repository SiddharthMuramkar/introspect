-- 0037_drop_legacy_single_exam_keys.sql
-- Drop the three legacy single-exam unique keys from migrations 0030 and 0031 (#219):
-- - fix_rounds_one_open_per_learner_idx on fix_rounds
-- - uq_tutor_sessions_learner_recall_date on tutor_sessions
-- - recall_daily_sessions_learner_id_local_date_key on recall_daily_sessions
--
-- Leaves all per-exam unique indexes (fix_rounds_one_open_per_exam_idx,
-- recall_daily_sessions_exam_date_idx), all five 'ccar-f' column defaults
-- (content_releases, active_release, fix_rounds, turns, recall_daily_sessions),
-- and active_release row 1 intact.
--
-- A busy table fails the transaction with 55P03 after 500ms instead of blocking the app;
-- migrate.ts wraps each file in BEGIN/COMMIT so SET LOCAL ends with this file.

SET LOCAL lock_timeout = '500ms';

DROP INDEX IF EXISTS fix_rounds_one_open_per_learner_idx;

DROP INDEX IF EXISTS uq_tutor_sessions_learner_recall_date;

ALTER TABLE recall_daily_sessions
  DROP CONSTRAINT IF EXISTS recall_daily_sessions_learner_id_local_date_key;
