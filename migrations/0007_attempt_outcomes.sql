-- 0007_attempt_outcomes.sql
-- Additive immutable graded outcomes for submitted/expired Topic Tests and Mock Exams.
-- Written ONCE atomically on submission or expiry from pinned revisions and server-only
-- item_keys (ADR-0003, ADR-0004). Subsequent Content Releases NEVER mutate these records.

-- ============================================================================
-- 1. Attempt Outcomes (immutable per-attempt graded summary & Mastery delta)
-- ============================================================================

CREATE TABLE IF NOT EXISTS attempt_outcomes (
  attempt_id TEXT PRIMARY KEY REFERENCES attempts(id) ON DELETE CASCADE,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  form_id TEXT NOT NULL,
  form_kind TEXT NOT NULL CHECK (form_kind IN ('topic_test', 'mock_exam')),
  topic_id TEXT,
  pinned_content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  total_items INTEGER NOT NULL CHECK (total_items > 0),
  correct_count INTEGER NOT NULL CHECK (correct_count >= 0 AND correct_count <= total_items),
  unanswered_count INTEGER NOT NULL CHECK (unanswered_count >= 0 AND unanswered_count <= total_items),
  accuracy_pct NUMERIC(5,2) NOT NULL CHECK (accuracy_pct >= 0 AND accuracy_pct <= 100),
  elapsed_seconds INTEGER NOT NULL CHECK (elapsed_seconds >= 0),
  topic_breakdown_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  task_statement_breakdown_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  mastery_delta_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  graded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_attempt_outcomes_learner_topic_graded
  ON attempt_outcomes (learner_id, form_kind, topic_id, graded_at DESC);

CREATE INDEX IF NOT EXISTS idx_attempt_outcomes_learner_graded
  ON attempt_outcomes (learner_id, graded_at DESC);

-- ============================================================================
-- 2. Attempt Outcome Items (immutable frozen per-item grading, rationales & refs)
-- ============================================================================

CREATE TABLE IF NOT EXISTS attempt_outcome_items (
  attempt_id TEXT NOT NULL REFERENCES attempt_outcomes(attempt_id) ON DELETE CASCADE,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  item_position INTEGER NOT NULL CHECK (item_position >= 0),
  item_id TEXT NOT NULL,
  item_revision_id TEXT NOT NULL,
  slot_id TEXT,
  form_kind TEXT NOT NULL CHECK (form_kind IN ('topic_test', 'mock_exam')),
  domain_id TEXT NOT NULL,
  topic_id TEXT,
  primary_task_statement_id TEXT NOT NULL,
  selected_option_id TEXT,
  selected_display_letter TEXT CHECK (
    selected_display_letter IS NULL OR selected_display_letter IN ('A', 'B', 'C', 'D')
  ),
  correct_option_id TEXT NOT NULL,
  correct_display_letter TEXT NOT NULL CHECK (
    correct_display_letter IN ('A', 'B', 'C', 'D')
  ),
  is_correct BOOLEAN NOT NULL,
  flagged BOOLEAN NOT NULL DEFAULT FALSE,
  pinned_stem_markdown TEXT NOT NULL,
  pinned_options_json JSONB NOT NULL,
  pinned_explanation_summary TEXT NOT NULL,
  pinned_grading_source_refs_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  graded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (attempt_id, item_position),
  CHECK (selected_option_id IS NOT NULL OR is_correct = FALSE)
);

CREATE INDEX IF NOT EXISTS idx_attempt_outcome_items_mastery_slot
  ON attempt_outcome_items (learner_id, form_kind, slot_id, graded_at DESC)
  WHERE slot_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_attempt_outcome_items_learner_item
  ON attempt_outcome_items (learner_id, form_kind, item_id, graded_at DESC);
