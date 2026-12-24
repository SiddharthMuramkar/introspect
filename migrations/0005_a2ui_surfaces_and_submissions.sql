-- 0005_a2ui_surfaces_and_submissions.sql
-- Additive production schema for A2UI v1.0 Interactive Widget surfaces (Stage & Inline)
-- and atomic idempotent $0 checkpoint RPC submissions (ADR-0001, ADR-0005).

-- ============================================================================
-- 1. Production A2UI Surfaces (canonical public createSurface snapshot +
--    optimistic revision + active Stage tab + separate server-only secrets)
-- ============================================================================

CREATE TABLE IF NOT EXISTS surfaces (
  session_id TEXT NOT NULL REFERENCES tutor_sessions(id) ON DELETE CASCADE,
  surface_id TEXT NOT NULL,
  placement TEXT NOT NULL CHECK (placement IN ('stage', 'inline')),
  widget_kind TEXT NOT NULL CHECK (
    widget_kind IN (
      'config_inspector',
      'architecture_diagram',
      'simulation_lab',
      'scenario_walkthrough',
      'concept_check',
      'debrief_summary'
    )
  ),
  title TEXT NOT NULL,
  public_snapshot_json TEXT NOT NULL,
  state_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  is_active_stage_tab BOOLEAN NOT NULL DEFAULT FALSE,
  display_order INTEGER NOT NULL DEFAULT 0,
  server_secrets_json TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, surface_id)
);

CREATE INDEX IF NOT EXISTS idx_surfaces_session_order
  ON surfaces (session_id, display_order ASC, created_at ASC);

-- ============================================================================
-- 2. Atomic Checkpoint Submissions (idempotent (session_id, submission_id)
--    receipts storing canonical request_hash, deterministic response, and
--    decoupled 1-to-1 link to at most one logical Tutor turn)
-- ============================================================================

CREATE TABLE IF NOT EXISTS submissions (
  session_id TEXT NOT NULL REFERENCES tutor_sessions(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL,
  surface_id TEXT NOT NULL,
  fn TEXT NOT NULL CHECK (
    fn IN (
      'validateConfig',
      'stepSimulation',
      'commitScenarioStage',
      'checkConceptAnswer'
    )
  ),
  request_hash TEXT NOT NULL,
  response_json TEXT NOT NULL,
  resulting_revision INTEGER NOT NULL CHECK (resulting_revision >= 1),
  logical_turn_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, submission_id),
  FOREIGN KEY (session_id, surface_id)
    REFERENCES surfaces(session_id, surface_id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS submissions_one_logical_turn_idx
  ON submissions (session_id, logical_turn_id)
  WHERE logical_turn_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_submissions_session_surface
  ON submissions (session_id, surface_id, created_at DESC);
