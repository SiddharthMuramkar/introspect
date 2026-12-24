-- 0009_quotas_telemetry_incidents.sql
-- Additive production schema for Ticket #37:
--   1. Single-row global spend mutex (`spend_ledger_locks`) for deadlock-free atomic caps
--   2. Atomic per-attempt Tutor cash & completion-token reservations (`spend_reservations`)
--   3. Pinecone Read Unit accounting (`pinecone_ru_usage`) for 70%/90% alerts & 95% discretionary cap
--   4. 30-day redacted operational telemetry (`operational_telemetry`)
--   5. Operational alerts & confirmed answer-disclosure traffic-pause breaker (`operational_alerts`)
--   6. Interrupted Mock Exam incident & audited make-good log (`assessment_incidents`)
--
-- Strictly additive; references ONLY tables from migrations 0001..0006 (learners, attempts).
-- Lock ordering invariant across the entire application:
--   learners(id) FOR UPDATE -> spend_ledger_locks(id = 1) FOR UPDATE (acyclic, deadlock-free).

-- ============================================================================
-- 1. Single-row global spend mutex ($10/day & $200/month aggregate cap guard)
-- ============================================================================

CREATE TABLE IF NOT EXISTS spend_ledger_locks (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO spend_ledger_locks (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- ============================================================================
-- 2. Atomic per-attempt Tutor cash & completion-token reservation ledger
--    Monetary values are stored as integer micro-USD ($1.00 = 1_000_000 microusd).
-- ============================================================================

CREATE TABLE IF NOT EXISTS spend_reservations (
  id TEXT PRIMARY KEY,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  session_id TEXT,
  turn_id TEXT,
  logical_turn_id TEXT,
  mode TEXT NOT NULL CHECK (mode IN ('lesson', 'debrief', 'drill')),
  attempt_number INTEGER NOT NULL DEFAULT 1 CHECK (attempt_number >= 1),
  reserved_completion_tokens INTEGER NOT NULL CHECK (reserved_completion_tokens >= 0),
  actual_completion_tokens INTEGER
    CHECK (actual_completion_tokens IS NULL OR actual_completion_tokens >= 0),
  reserved_cost_microusd BIGINT NOT NULL CHECK (reserved_cost_microusd >= 0),
  actual_cost_microusd BIGINT
    CHECK (actual_cost_microusd IS NULL OR actual_cost_microusd >= 0),
  status TEXT NOT NULL CHECK (
    status IN ('reserved', 'settled', 'ceiling_retained', 'released')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_spend_reservations_learner_created
  ON spend_reservations (learner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_spend_reservations_created
  ON spend_reservations (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_spend_reservations_status_created
  ON spend_reservations (status, created_at DESC);

-- ============================================================================
-- 3. Pinecone Read Unit (RU) consumption tracking
-- ============================================================================

CREATE TABLE IF NOT EXISTS pinecone_ru_usage (
  id BIGSERIAL PRIMARY KEY,
  operation TEXT NOT NULL CHECK (
    operation IN ('search_docs', 'preload', 'rerank', 'eval', 'ingest')
  ),
  discretionary BOOLEAN NOT NULL,
  ru_units NUMERIC(12,4) NOT NULL CHECK (ru_units >= 0),
  learner_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pinecone_ru_usage_created
  ON pinecone_ru_usage (created_at DESC);

-- ============================================================================
-- 4. 30-day redacted operational telemetry
--    Strictly ZERO prompts, raw reasoning, tool payloads, credentials,
--    answer keys, rationales, or unnecessary PII.
-- ============================================================================

CREATE TABLE IF NOT EXISTS operational_telemetry (
  id BIGSERIAL PRIMARY KEY,
  request_id TEXT NOT NULL,
  trace_id TEXT NOT NULL,
  pseudonymous_learner_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  provider TEXT NOT NULL,
  provider_status TEXT NOT NULL,
  http_status INTEGER,
  latency_ms INTEGER NOT NULL CHECK (latency_ms >= 0),
  input_tokens INTEGER,
  completion_tokens INTEGER,
  cached_tokens INTEGER,
  cost_microusd BIGINT,
  redacted_error_class TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  lock_outcome TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_operational_telemetry_created
  ON operational_telemetry (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_operational_telemetry_expires
  ON operational_telemetry (expires_at);

CREATE INDEX IF NOT EXISTS idx_operational_telemetry_provider_created
  ON operational_telemetry (provider, created_at DESC);

-- ============================================================================
-- 5. Operational alerts & confirmed answer-disclosure circuit-breaker state
-- ============================================================================

CREATE TABLE IF NOT EXISTS operational_alerts (
  id BIGSERIAL PRIMARY KEY,
  alert_kind TEXT NOT NULL CHECK (
    alert_kind IN (
      'spend_70',
      'spend_90',
      'pinecone_ru_70',
      'pinecone_ru_90',
      'pinecone_ru_95_cap',
      'tutor_failure_rate',
      'dependency_outage',
      'answer_disclosure'
    )
  ),
  severity TEXT NOT NULL CHECK (severity IN ('warning', 'critical')),
  scope TEXT NOT NULL,
  paused_traffic BOOLEAN NOT NULL DEFAULT FALSE,
  resolved_at TIMESTAMPTZ,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_operational_alerts_kind_created
  ON operational_alerts (alert_kind, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_operational_alerts_active_pause
  ON operational_alerts (alert_kind, scope)
  WHERE paused_traffic = TRUE AND resolved_at IS NULL;

-- ============================================================================
-- 6. Assessment incidents audit trail (interrupted Mock Exams & make-goods)
-- ============================================================================

CREATE TABLE IF NOT EXISTS assessment_incidents (
  id TEXT PRIMARY KEY,
  attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  incident_kind TEXT NOT NULL,
  original_expires_at TIMESTAMPTZ,
  approved_make_good_attempt_id TEXT REFERENCES attempts(id) ON DELETE SET NULL,
  approved_by TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_assessment_incidents_attempt_created
  ON assessment_incidents (attempt_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_assessment_incidents_learner_created
  ON assessment_incidents (learner_id, created_at DESC);
