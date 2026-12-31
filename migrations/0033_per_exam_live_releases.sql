-- 0033_per_exam_live_releases.sql
-- Additive per-exam live release pointers, hidden-course lifecycle state, and learner exam
-- preference/preview access (Spec #200 / Issue #205).
--
-- Strictly additive & idempotent across repeated runs of `pnpm db:migrate` (and direct re-runs):
-- - Adds zero new tables so the production app role needs no new grants.
-- - Leaves active_release.live_since unbackfilled on row 1 (Architect Foundations is permanently
--   open in code), avoiding row updates during migration.
-- - Pre-0033 deploys querying `active_release WHERE singleton_id = 1` continue to see only
--   Architect Foundations (`ccar-f`).
-- - Uses `SET LOCAL lock_timeout = '500ms'` so a busy table fails fast with 55P03 and rolls back
--   cleanly instead of queuing traffic; `src/lib/db/migrate.ts` wraps each file in BEGIN/COMMIT
--   so the timeout resets automatically at transaction end.

SET LOCAL lock_timeout = '500ms';

-- ============================================================================
-- 1. content_releases: per-exam ownership (`exam_id`) & composite uniqueness
-- ============================================================================

ALTER TABLE content_releases
  ADD COLUMN IF NOT EXISTS exam_id TEXT NOT NULL DEFAULT 'ccar-f';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'content_releases_exam_id_check'
       AND conrelid = 'content_releases'::regclass
  ) THEN
    ALTER TABLE content_releases
      ADD CONSTRAINT content_releases_exam_id_check
      CHECK (exam_id ~ '^[a-z]{4,5}-[fp]$');
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'content_releases_id_exam_id_key'
       AND conrelid = 'content_releases'::regclass
  ) THEN
    ALTER TABLE content_releases
      ADD CONSTRAINT content_releases_id_exam_id_key
      UNIQUE (id, exam_id);
  END IF;
END
$$;

-- ============================================================================
-- 2. active_release: per-exam live pointer, visibility metadata & constraints
-- ============================================================================

ALTER TABLE active_release
  ADD COLUMN IF NOT EXISTS exam_id TEXT NOT NULL DEFAULT 'ccar-f',
  ADD COLUMN IF NOT EXISTS live_since TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS live_changed_by TEXT,
  ADD COLUMN IF NOT EXISTS live_reason TEXT;

ALTER TABLE active_release
  DROP CONSTRAINT IF EXISTS active_release_singleton_id_check;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'active_release_singleton_exam_check'
       AND conrelid = 'active_release'::regclass
  ) THEN
    ALTER TABLE active_release
      ADD CONSTRAINT active_release_singleton_exam_check
      CHECK ((singleton_id = 1) = (exam_id = 'ccar-f'));
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'active_release_exam_id_key'
       AND conrelid = 'active_release'::regclass
  ) THEN
    ALTER TABLE active_release
      ADD CONSTRAINT active_release_exam_id_key
      UNIQUE (exam_id);
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'active_release_content_release_exam_fkey'
       AND conrelid = 'active_release'::regclass
  ) THEN
    ALTER TABLE active_release
      ADD CONSTRAINT active_release_content_release_exam_fkey
      FOREIGN KEY (content_release_id, exam_id)
      REFERENCES content_releases (id, exam_id)
      ON DELETE RESTRICT;
  END IF;
END
$$;

-- ============================================================================
-- 3. learners: chosen exam preference & hidden-course preview access
-- ============================================================================

ALTER TABLE learners
  ADD COLUMN IF NOT EXISTS chosen_exam_id TEXT,
  ADD COLUMN IF NOT EXISTS can_open_hidden_courses BOOLEAN NOT NULL DEFAULT false;
