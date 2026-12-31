-- 0034_shared_lessons_and_learner_label.sql
-- Additive Shared Lesson release-copy provenance columns, plain task-statement learner labels,
-- and widened content_approvals target_type check (Spec #200 / Issue #207).
--
-- Strictly additive & idempotent across repeated runs of `pnpm db:migrate` (and direct re-runs):
-- - Adds zero new tables so the production app role needs no new grants.
-- - Adds only nullable columns with no defaults, avoiding row updates during migration;
--   existing rows keep NULLs and pre-0034 deploys keep working unchanged.
-- - Uses `SET LOCAL lock_timeout = '500ms'` so a busy table fails fast with 55P03 and rolls back
--   cleanly instead of queuing traffic; `src/lib/db/migrate.ts` wraps each file in BEGIN/COMMIT
--   so the timeout resets automatically at transaction end.

SET LOCAL lock_timeout = '500ms';

-- ============================================================================
-- 1. lessons: Shared Lesson copy provenance (`home_exam_id`, `course_fit_json`)
-- ============================================================================

ALTER TABLE lessons
  ADD COLUMN IF NOT EXISTS home_exam_id TEXT,
  ADD COLUMN IF NOT EXISTS course_fit_json JSONB;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'lessons_home_exam_course_fit_check'
       AND conrelid = 'lessons'::regclass
  ) THEN
    ALTER TABLE lessons
      ADD CONSTRAINT lessons_home_exam_course_fit_check
      CHECK ((home_exam_id IS NULL) = (course_fit_json IS NULL));
  END IF;
END
$$;

-- ============================================================================
-- 2. task_statements: plain learner-facing skill label (`learner_label`)
-- ============================================================================

ALTER TABLE task_statements
  ADD COLUMN IF NOT EXISTS learner_label TEXT;

-- ============================================================================
-- 3. content_approvals: widen target_type CHECK constraint with 'shared_lesson'
-- ============================================================================

DO $$
DECLARE
  constraint_rec RECORD;
  already_widened BOOLEAN;
BEGIN
  SELECT EXISTS (
    SELECT 1
      FROM pg_constraint con
     WHERE con.conrelid = 'content_approvals'::regclass
       AND con.contype = 'c'
       AND con.conname = 'content_approvals_target_type_check'
       AND pg_get_constraintdef(con.oid) LIKE '%''lesson''%'
       AND pg_get_constraintdef(con.oid) LIKE '%''item''%'
       AND pg_get_constraintdef(con.oid) LIKE '%''scenario''%'
       AND pg_get_constraintdef(con.oid) LIKE '%''topic_test''%'
       AND pg_get_constraintdef(con.oid) LIKE '%''mock_exam''%'
       AND pg_get_constraintdef(con.oid) LIKE '%''guide_differences''%'
       AND pg_get_constraintdef(con.oid) LIKE '%''exam_words''%'
       AND pg_get_constraintdef(con.oid) LIKE '%''shared_lesson''%'
  ) AND NOT EXISTS (
    SELECT 1
      FROM pg_constraint con
     WHERE con.conrelid = 'content_approvals'::regclass
       AND con.contype = 'c'
       AND con.conname <> 'content_approvals_target_type_check'
       AND pg_get_constraintdef(con.oid) ILIKE '%target_type%'
  ) INTO already_widened;

  IF NOT already_widened THEN
    FOR constraint_rec IN
      SELECT con.conname
        FROM pg_constraint con
       WHERE con.conrelid = 'content_approvals'::regclass
         AND con.contype = 'c'
         AND pg_get_constraintdef(con.oid) ILIKE '%target_type%'
    LOOP
      EXECUTE format('ALTER TABLE content_approvals DROP CONSTRAINT %I', constraint_rec.conname);
    END LOOP;

    ALTER TABLE content_approvals
      ADD CONSTRAINT content_approvals_target_type_check
      CHECK (
        target_type IN (
          'lesson',
          'item',
          'scenario',
          'topic_test',
          'mock_exam',
          'guide_differences',
          'exam_words',
          'shared_lesson'
        )
      );
  END IF;
END
$$;
