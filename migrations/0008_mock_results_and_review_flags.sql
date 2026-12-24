-- 0008_mock_results_and_review_flags.sql
-- Additive schema for separate Mock Exam scoring (first_attempt vs. practice)
-- and Task Statement review suggestions raised by first-attempt Mock Exam misses
-- (< 80%) and cleared exclusively by later unassisted >= 80% evidence from a
-- Topic Test or a first attempt on a different Mock Exam form (ADR-0003).

-- ============================================================================
-- 1. Separate Mock Exam Results (first_attempt permanently preserved per form)
-- ============================================================================

CREATE TABLE IF NOT EXISTS mock_results (
  attempt_id TEXT PRIMARY KEY REFERENCES attempts(id) ON DELETE CASCADE,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  stable_form_id TEXT NOT NULL,
  form_id TEXT NOT NULL,
  attempt_kind TEXT NOT NULL CHECK (attempt_kind IN ('first_attempt', 'practice')),
  auto_submitted_on_expiry BOOLEAN NOT NULL DEFAULT FALSE,
  overall_correct INTEGER NOT NULL CHECK (overall_correct >= 0),
  overall_total INTEGER NOT NULL CHECK (overall_total > 0 AND overall_correct <= overall_total),
  overall_accuracy_pct NUMERIC(5,2) NOT NULL CHECK (overall_accuracy_pct >= 0 AND overall_accuracy_pct <= 100),
  domain_breakdown_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  scenario_breakdown_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  raised_task_statements_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  cleared_task_statements_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Enforce at most ONE first_attempt per (learner_id, stable_form_id) across releases.
CREATE UNIQUE INDEX IF NOT EXISTS mock_results_one_first_attempt_idx
  ON mock_results (learner_id, stable_form_id)
  WHERE attempt_kind = 'first_attempt';

CREATE INDEX IF NOT EXISTS idx_mock_results_learner_stable_recorded
  ON mock_results (learner_id, stable_form_id, recorded_at DESC);

CREATE INDEX IF NOT EXISTS idx_mock_results_learner_recorded
  ON mock_results (learner_id, recorded_at DESC);

-- ============================================================================
-- 2. Task Statement Review Suggestions (per learner and Task Statement)
-- ============================================================================

CREATE TABLE IF NOT EXISTS review_flags (
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  task_statement_id TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  domain_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('open', 'cleared')),
  last_correct INTEGER NOT NULL CHECK (last_correct >= 0),
  last_total INTEGER NOT NULL CHECK (last_total > 0 AND last_correct <= last_total),
  last_accuracy_pct NUMERIC(5,2) NOT NULL CHECK (last_accuracy_pct >= 0 AND last_accuracy_pct <= 100),
  source_attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  source_stable_form_id TEXT NOT NULL,
  raised_at TIMESTAMPTZ NOT NULL,
  cleared_at TIMESTAMPTZ,
  cleared_by_attempt_id TEXT REFERENCES attempts(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (learner_id, task_statement_id)
);

CREATE INDEX IF NOT EXISTS idx_review_flags_learner_status_raised
  ON review_flags (learner_id, status, raised_at DESC);
