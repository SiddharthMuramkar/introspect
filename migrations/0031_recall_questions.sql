-- 0031_recall_questions.sql
-- Additive schema for spaced recall questions (#184):
-- - lesson_progress.last_worked_at (no backfill; only work after #184 ships counts)
-- - tutor_sessions.recall_date and session_kind = 'recall'
-- - recall_learner_settings, recall_items, recall_finished_lessons, recall_daily_sessions

ALTER TABLE lesson_progress
  ADD COLUMN IF NOT EXISTS last_worked_at TIMESTAMPTZ;

ALTER TABLE tutor_sessions
  ADD COLUMN IF NOT EXISTS recall_date TEXT;

-- Replace unnamed session_kind & target-column CHECK constraints idempotently
-- so session_kind = 'recall' is allowed with recall_date IS NOT NULL.
DO $$
DECLARE
  rec RECORD;
BEGIN
  FOR rec IN
    SELECT conname
      FROM pg_constraint
     WHERE conrelid = 'tutor_sessions'::regclass
       AND contype = 'c'
       AND (
         pg_get_constraintdef(oid) ILIKE '%session_kind%'
         OR pg_get_constraintdef(oid) ILIKE '%attempt_id%'
       )
  LOOP
    EXECUTE format('ALTER TABLE tutor_sessions DROP CONSTRAINT %I', rec.conname);
  END LOOP;
END $$;

ALTER TABLE tutor_sessions
  ADD CONSTRAINT tutor_sessions_session_kind_check
  CHECK (session_kind IN ('lesson', 'debrief', 'recall'));

ALTER TABLE tutor_sessions
  ADD CONSTRAINT tutor_sessions_target_kind_check
  CHECK (
    (session_kind = 'lesson' AND lesson_id IS NOT NULL AND attempt_id IS NULL AND recall_date IS NULL)
    OR
    (session_kind = 'debrief' AND attempt_id IS NOT NULL AND lesson_id IS NULL AND recall_date IS NULL)
    OR
    (session_kind = 'recall' AND recall_date IS NOT NULL AND lesson_id IS NULL AND attempt_id IS NULL)
  );

CREATE UNIQUE INDEX IF NOT EXISTS uq_tutor_sessions_learner_recall_date
  ON tutor_sessions (learner_id, recall_date)
  WHERE session_kind = 'recall';

CREATE TABLE IF NOT EXISTS recall_learner_settings (
  learner_id UUID PRIMARY KEY REFERENCES learners(id) ON DELETE CASCADE,
  skipped_local_date TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS recall_items (
  id TEXT PRIMARY KEY,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  target_key TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  beat_id TEXT NOT NULL,
  preferred_quiz_asset_id TEXT,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('missed', 'lesson_review')),
  stage TEXT NOT NULL CHECK (stage IN ('pending_first', 'pending_confirm', 'done')),
  due_local_date TEXT,
  queued_at TIMESTAMPTZ NOT NULL,
  last_option_order_json JSONB,
  last_answered_local_date TEXT,
  last_answered_correct BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (learner_id, target_key)
);

CREATE INDEX IF NOT EXISTS idx_recall_items_due_lookup
  ON recall_items (learner_id, stage, due_local_date, source_kind, queued_at);

CREATE INDEX IF NOT EXISTS idx_recall_items_lesson_beat
  ON recall_items (learner_id, lesson_id, beat_id);

CREATE TABLE IF NOT EXISTS recall_finished_lessons (
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  lesson_id TEXT NOT NULL,
  completed_local_date TEXT NOT NULL,
  eligible_local_date TEXT NOT NULL,
  materialized_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (learner_id, lesson_id)
);

CREATE INDEX IF NOT EXISTS idx_recall_finished_lessons_pending
  ON recall_finished_lessons (learner_id, materialized_at, eligible_local_date);

CREATE TABLE IF NOT EXISTS recall_daily_sessions (
  id TEXT PRIMARY KEY,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,
  tutor_session_id TEXT REFERENCES tutor_sessions(id) ON DELETE SET NULL,
  content_release_id TEXT NOT NULL,
  items_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  current_question_index INTEGER NOT NULL DEFAULT 0 CHECK (current_question_index >= 0),
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (learner_id, local_date)
);
