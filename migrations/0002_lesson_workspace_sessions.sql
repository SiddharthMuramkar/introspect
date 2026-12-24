-- 0002_lesson_workspace_sessions.sql
-- Additive Lesson workspace session tables keyed strictly to immutable learners(id) UUID
-- with zero persisted reasoning_effort / model_variant columns (ADR-0006).
-- Note: messages_json is stored as TEXT (never JSONB) so serialized UIMessage[] tool-call
-- JSON key order stays byte-identical across turns to preserve LithosAI prefix caching.

CREATE TABLE IF NOT EXISTS lesson_workspace_sessions (
  id TEXT PRIMARY KEY,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  lesson_id TEXT NOT NULL,
  phase TEXT NOT NULL DEFAULT 'intro',
  active_turn_id TEXT,
  active_turn_started_at TIMESTAMPTZ,
  messages_json TEXT NOT NULL DEFAULT '[]',
  preloaded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lesson_workspace_sessions_learner_lesson
  ON lesson_workspace_sessions (learner_id, lesson_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS lesson_workspace_surfaces (
  session_id TEXT NOT NULL REFERENCES lesson_workspace_sessions(id) ON DELETE CASCADE,
  surface_id TEXT NOT NULL,
  placement TEXT NOT NULL CHECK (placement IN ('stage', 'inline')),
  widget_kind TEXT NOT NULL,
  catalog_id TEXT NOT NULL,
  title TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  create_surface_json TEXT NOT NULL,
  server_secrets_json TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, surface_id)
);

CREATE TABLE IF NOT EXISTS lesson_workspace_submissions (
  session_id TEXT NOT NULL REFERENCES lesson_workspace_sessions(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL,
  surface_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  request_json TEXT NOT NULL,
  response_json TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, submission_id)
);

CREATE TABLE IF NOT EXISTS lesson_workspace_citations (
  session_id TEXT NOT NULL REFERENCES lesson_workspace_sessions(id) ON DELETE CASCADE,
  citation_index INTEGER NOT NULL,
  chunk_id TEXT NOT NULL,
  doc_slug TEXT NOT NULL,
  section_key TEXT NOT NULL,
  doc_title TEXT NOT NULL,
  heading_path TEXT NOT NULL,
  citation_url TEXT NOT NULL,
  scope_status TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  source_stage TEXT NOT NULL CHECK (source_stage IN ('preload', 'search_docs')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, citation_index),
  UNIQUE (session_id, chunk_id)
);

CREATE TABLE IF NOT EXISTS lesson_workspace_telemetry (
  id BIGSERIAL PRIMARY KEY,
  session_id TEXT REFERENCES lesson_workspace_sessions(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  turn_id TEXT,
  model_id TEXT,
  ttfc_ms INTEGER,
  ttfp_ms INTEGER,
  total_ms INTEGER,
  server_overhead_ms INTEGER,
  pinecone_ms INTEGER,
  rpc_ms INTEGER,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  cached_tokens INTEGER,
  prefix_cache_ratio DOUBLE PRECISION,
  widget_valid BOOLEAN,
  widget_retried BOOLEAN,
  fallback_used BOOLEAN,
  traceresponse TEXT,
  region TEXT,
  meta_json TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_lesson_workspace_telemetry_session
  ON lesson_workspace_telemetry (session_id, created_at DESC);
