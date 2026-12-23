-- 0006_assessment_attempts.sql
-- Additive production schema for unassisted Topic Test & Mock Exam attempts,
-- persisted shuffled item/option order mapped to opaque option_ids, and
-- strictly monotonic per-item responses (ADR-0001, ADR-0004, ADR-0005).

-- ============================================================================
-- 1. Attempts (at most ONE in_progress attempt per learner globally)
-- ============================================================================

CREATE TABLE IF NOT EXISTS attempts (
  id TEXT PRIMARY KEY,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  form_id TEXT NOT NULL,
  form_kind TEXT NOT NULL CHECK (form_kind IN ('topic_test', 'mock_exam')),
  topic_id TEXT,
  pinned_content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  pinned_corpus_namespace TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('in_progress', 'submitted', 'abandoned', 'expired')
  ),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ,
  submitted_at TIMESTAMPTZ,
  abandoned_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Database-level guarantee: at most ONE in_progress attempt per learner globally.
CREATE UNIQUE INDEX IF NOT EXISTS attempts_one_in_progress_per_learner_idx
  ON attempts (learner_id)
  WHERE status = 'in_progress';

CREATE INDEX IF NOT EXISTS idx_attempts_learner_form_status
  ON attempts (learner_id, form_id, status, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_attempts_learner_updated
  ON attempts (learner_id, updated_at DESC);

-- ============================================================================
-- 2. Persisted Attempt Items (0-indexed shuffled display order & pinned refs)
-- ============================================================================

CREATE TABLE IF NOT EXISTS attempt_items (
  attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  item_position INTEGER NOT NULL CHECK (item_position >= 0),
  item_id TEXT NOT NULL,
  item_revision_id TEXT NOT NULL,
  slot_id TEXT,
  scenario_id TEXT,
  PRIMARY KEY (attempt_id, item_position),
  UNIQUE (attempt_id, item_id)
);

CREATE INDEX IF NOT EXISTS idx_attempt_items_attempt_slot
  ON attempt_items (attempt_id, slot_id)
  WHERE slot_id IS NOT NULL;

-- ============================================================================
-- 3. Persisted Attempt Options (shuffled A-D mapped to opaque option_ids)
-- ============================================================================

CREATE TABLE IF NOT EXISTS attempt_options (
  attempt_id TEXT NOT NULL,
  item_position INTEGER NOT NULL,
  display_letter TEXT NOT NULL CHECK (display_letter IN ('A', 'B', 'C', 'D')),
  option_id TEXT NOT NULL,
  display_order INTEGER NOT NULL CHECK (display_order >= 0),
  PRIMARY KEY (attempt_id, item_position, display_letter),
  UNIQUE (attempt_id, item_position, option_id),
  FOREIGN KEY (attempt_id, item_position)
    REFERENCES attempt_items(attempt_id, item_position) ON DELETE CASCADE
);

-- ============================================================================
-- 4. Monotonic Per-Item Responses (pick, flag, strictly monotonic sequence_rev)
-- ============================================================================

CREATE TABLE IF NOT EXISTS responses (
  attempt_id TEXT NOT NULL,
  item_position INTEGER NOT NULL,
  selected_option_id TEXT,
  flagged BOOLEAN NOT NULL DEFAULT FALSE,
  sequence_rev INTEGER NOT NULL DEFAULT 1 CHECK (sequence_rev >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (attempt_id, item_position),
  FOREIGN KEY (attempt_id, item_position)
    REFERENCES attempt_items(attempt_id, item_position) ON DELETE CASCADE,
  FOREIGN KEY (attempt_id, item_position, selected_option_id)
    REFERENCES attempt_options(attempt_id, item_position, option_id)
);
