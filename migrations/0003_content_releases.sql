-- 0003_content_releases.sql
-- Additive append-only content release control, release-scoped Course tables,
-- assessment bank tables, server-only item_keys, and exact-revision approval ledger
-- (ADR-0002, ADR-0003, ADR-0004).

-- ============================================================================
-- 1. Append-Only Release Control & Atomic Active Release Pointer
-- ============================================================================

CREATE TABLE IF NOT EXISTS content_releases (
  id TEXT PRIMARY KEY,
  manifest_hash TEXT NOT NULL,
  version_label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'published'
    CHECK (status IN ('published', 'superseded', 'rolled_back')),
  manifest_json JSONB NOT NULL,
  created_by TEXT,
  published_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (id, manifest_hash)
);

CREATE TABLE IF NOT EXISTS release_pairs (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  pinecone_namespace TEXT NOT NULL,
  corpus_version TEXT,
  validated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (content_release_id, pinecone_namespace)
);

CREATE TABLE IF NOT EXISTS active_release (
  singleton_id SMALLINT PRIMARY KEY DEFAULT 1 CHECK (singleton_id = 1),
  content_release_id TEXT NOT NULL,
  pinecone_namespace TEXT NOT NULL,
  activated_by TEXT,
  activated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (content_release_id, pinecone_namespace)
    REFERENCES release_pairs(content_release_id, pinecone_namespace)
    ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS release_activation_history (
  id BIGSERIAL PRIMARY KEY,
  action TEXT NOT NULL CHECK (action IN ('activate', 'rollback')),
  content_release_id TEXT NOT NULL,
  pinecone_namespace TEXT NOT NULL,
  actor TEXT,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (content_release_id, pinecone_namespace)
    REFERENCES release_pairs(content_release_id, pinecone_namespace)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_release_activation_history_recent
  ON release_activation_history (id DESC);

-- ============================================================================
-- 2. Release-Scoped Course Tables (History Retained via ON DELETE RESTRICT)
-- ============================================================================

CREATE TABLE IF NOT EXISTS courses (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  course_id TEXT NOT NULL,
  title TEXT NOT NULL,
  exam_code TEXT NOT NULL,
  exam_guide_version TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  out_of_scope_rules_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (content_release_id, course_id)
);

CREATE TABLE IF NOT EXISTS exam_domains (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  domain_id TEXT NOT NULL,
  course_id TEXT NOT NULL,
  title TEXT NOT NULL,
  weight_percent INTEGER NOT NULL CHECK (weight_percent > 0 AND weight_percent <= 100),
  display_order INTEGER NOT NULL CHECK (display_order >= 0),
  PRIMARY KEY (content_release_id, domain_id),
  FOREIGN KEY (content_release_id, course_id)
    REFERENCES courses(content_release_id, course_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_exam_domains_release_order
  ON exam_domains (content_release_id, display_order);

CREATE TABLE IF NOT EXISTS task_statements (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  task_statement_id TEXT NOT NULL,
  domain_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  exam_guide_version TEXT NOT NULL,
  is_v1_2_addition BOOLEAN NOT NULL DEFAULT false,
  display_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (content_release_id, task_statement_id),
  FOREIGN KEY (content_release_id, domain_id)
    REFERENCES exam_domains(content_release_id, domain_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_task_statements_domain
  ON task_statements (content_release_id, domain_id, display_order);

CREATE TABLE IF NOT EXISTS topics (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  topic_id TEXT NOT NULL,
  domain_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  display_order INTEGER NOT NULL CHECK (display_order >= 0),
  PRIMARY KEY (content_release_id, topic_id),
  FOREIGN KEY (content_release_id, domain_id)
    REFERENCES exam_domains(content_release_id, domain_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_topics_domain_order
  ON topics (content_release_id, domain_id, display_order);

CREATE TABLE IF NOT EXISTS topic_task_statements (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  topic_id TEXT NOT NULL,
  task_statement_id TEXT NOT NULL,
  display_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (content_release_id, topic_id, task_statement_id),
  FOREIGN KEY (content_release_id, topic_id)
    REFERENCES topics(content_release_id, topic_id) ON DELETE RESTRICT,
  FOREIGN KEY (content_release_id, task_statement_id)
    REFERENCES task_statements(content_release_id, task_statement_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS lessons (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  lesson_id TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  title TEXT NOT NULL,
  slug TEXT NOT NULL,
  display_order INTEGER NOT NULL CHECK (display_order >= 0),
  is_lab BOOLEAN NOT NULL DEFAULT false,
  blueprint_json JSONB NOT NULL,
  content_sha256 TEXT NOT NULL,
  PRIMARY KEY (content_release_id, lesson_id),
  UNIQUE (content_release_id, slug),
  FOREIGN KEY (content_release_id, topic_id)
    REFERENCES topics(content_release_id, topic_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_lessons_topic_order
  ON lessons (content_release_id, topic_id, display_order);

CREATE TABLE IF NOT EXISTS lesson_assets (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  asset_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  widget_kind TEXT NOT NULL CHECK (
    widget_kind IN (
      'config_inspector',
      'architecture_diagram',
      'simulation_lab',
      'scenario_walkthrough',
      'concept_check'
    )
  ),
  title TEXT NOT NULL,
  asset_json JSONB NOT NULL,
  content_sha256 TEXT NOT NULL,
  display_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (content_release_id, asset_id),
  FOREIGN KEY (content_release_id, lesson_id)
    REFERENCES lessons(content_release_id, lesson_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_lesson_assets_lesson_order
  ON lesson_assets (content_release_id, lesson_id, display_order);

CREATE TABLE IF NOT EXISTS source_refs (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  owner_type TEXT NOT NULL CHECK (
    owner_type IN ('lesson', 'lesson_asset', 'scenario', 'item')
  ),
  owner_id TEXT NOT NULL,
  ref_type TEXT NOT NULL CHECK (ref_type IN ('section_key', 'doc_slug')),
  ref_value TEXT NOT NULL,
  scope_constraint TEXT NOT NULL DEFAULT 'standard'
    CHECK (scope_constraint IN ('standard', 'conceptual_only')),
  display_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (content_release_id, owner_type, owner_id, ref_type, ref_value)
);

CREATE INDEX IF NOT EXISTS idx_source_refs_owner_order
  ON source_refs (content_release_id, owner_type, owner_id, display_order);

-- ============================================================================
-- 3. Release-Scoped Assessment Bank & Strictly Server-Only item_keys
-- ============================================================================

CREATE TABLE IF NOT EXISTS assessment_forms (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  form_id TEXT NOT NULL,
  form_kind TEXT NOT NULL CHECK (form_kind IN ('topic_test', 'mock_exam')),
  stable_form_id TEXT NOT NULL,
  topic_id TEXT,
  title TEXT NOT NULL,
  slug TEXT NOT NULL,
  time_limit_seconds INTEGER CHECK (time_limit_seconds IS NULL OR time_limit_seconds > 0),
  display_order INTEGER NOT NULL CHECK (display_order >= 0),
  form_role TEXT NOT NULL CHECK (form_role IN ('end_of_topic', 'mid_topic', 'mock')),
  description TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (content_release_id, form_id),
  UNIQUE (content_release_id, slug),
  UNIQUE (content_release_id, stable_form_id),
  FOREIGN KEY (content_release_id, topic_id)
    REFERENCES topics(content_release_id, topic_id) ON DELETE RESTRICT,
  CHECK (
    (form_kind = 'topic_test' AND topic_id IS NOT NULL AND form_role IN ('end_of_topic', 'mid_topic') AND time_limit_seconds IS NULL)
    OR
    (form_kind = 'mock_exam' AND topic_id IS NULL AND form_role = 'mock' AND time_limit_seconds IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_assessment_forms_topic_order
  ON assessment_forms (content_release_id, form_kind, topic_id, display_order);

CREATE TABLE IF NOT EXISTS scenarios (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  scenario_id TEXT NOT NULL,
  form_id TEXT NOT NULL,
  archetype TEXT NOT NULL CHECK (archetype IN ('A1', 'A2', 'A3', 'A4', 'A5', 'A6')),
  title TEXT NOT NULL,
  body_markdown TEXT NOT NULL,
  artifacts_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  display_order INTEGER NOT NULL CHECK (display_order >= 0),
  PRIMARY KEY (content_release_id, scenario_id),
  UNIQUE (content_release_id, form_id, display_order),
  FOREIGN KEY (content_release_id, form_id)
    REFERENCES assessment_forms(content_release_id, form_id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS items (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  item_id TEXT NOT NULL,
  content_version INTEGER NOT NULL DEFAULT 1 CHECK (content_version >= 1),
  content_sha256 TEXT NOT NULL,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('topic_test', 'mock_exam')),
  slot_id TEXT,
  supersedes_item_id TEXT,
  supersedes_reason TEXT CHECK (
    supersedes_reason IS NULL
    OR supersedes_reason IN ('equivalent_refresh', 'objective_changed', 'invalid_key')
  ),
  supersedes_confirmed_by TEXT,
  supersedes_confirmed_at TIMESTAMPTZ,
  primary_task_statement_id TEXT NOT NULL,
  secondary_task_statement_ids TEXT[] NOT NULL DEFAULT '{}',
  difficulty TEXT NOT NULL CHECK (
    difficulty IN ('easy', 'medium', 'hard', 'foundational', 'applied', 'architectural')
  ),
  stem_markdown TEXT NOT NULL,
  source_refs_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'retired')),
  PRIMARY KEY (content_release_id, item_id),
  FOREIGN KEY (content_release_id, primary_task_statement_id)
    REFERENCES task_statements(content_release_id, task_statement_id) ON DELETE RESTRICT,
  CHECK (
    (item_kind = 'topic_test' AND slot_id IS NOT NULL)
    OR (item_kind = 'mock_exam')
  ),
  CHECK (
    (
      supersedes_item_id IS NULL
      AND supersedes_reason IS NULL
      AND supersedes_confirmed_by IS NULL
      AND supersedes_confirmed_at IS NULL
    )
    OR (
      supersedes_item_id IS NOT NULL
      AND supersedes_reason IS NOT NULL
      AND (
        supersedes_reason <> 'equivalent_refresh'
        OR (supersedes_confirmed_by IS NOT NULL AND supersedes_confirmed_at IS NOT NULL)
      )
    )
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_items_active_slot_per_release
  ON items (content_release_id, slot_id)
  WHERE slot_id IS NOT NULL AND status = 'active';

CREATE TABLE IF NOT EXISTS form_items (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  form_id TEXT NOT NULL,
  scenario_id TEXT,
  item_id TEXT NOT NULL,
  display_order INTEGER NOT NULL CHECK (display_order >= 0),
  PRIMARY KEY (content_release_id, form_id, item_id),
  UNIQUE (content_release_id, form_id, display_order),
  FOREIGN KEY (content_release_id, form_id)
    REFERENCES assessment_forms(content_release_id, form_id) ON DELETE RESTRICT,
  FOREIGN KEY (content_release_id, scenario_id)
    REFERENCES scenarios(content_release_id, scenario_id) ON DELETE RESTRICT,
  FOREIGN KEY (content_release_id, item_id)
    REFERENCES items(content_release_id, item_id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_form_items_order
  ON form_items (content_release_id, form_id, display_order);

CREATE TABLE IF NOT EXISTS item_options (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  item_id TEXT NOT NULL,
  option_id TEXT NOT NULL,
  text_markdown TEXT NOT NULL,
  distractor_flaw_type TEXT CHECK (
    distractor_flaw_type IS NULL OR distractor_flaw_type IN (
      'probabilistic_vs_deterministic',
      'over_engineering',
      'invented_or_misnamed_mechanic',
      'wrong_scope_or_precedence',
      'broken_error_or_escalation_handling',
      'context_sla_or_isolation_mismatch'
    )
  ),
  display_order INTEGER NOT NULL CHECK (display_order >= 0),
  PRIMARY KEY (content_release_id, item_id, option_id),
  UNIQUE (content_release_id, item_id, display_order),
  FOREIGN KEY (content_release_id, item_id)
    REFERENCES items(content_release_id, item_id) ON DELETE RESTRICT
);

-- Server-only grading keys, per-option rationales, and grading source references.
-- Strictly excluded from all public read projections (ADR-0001, ADR-0004).
CREATE TABLE IF NOT EXISTS item_keys (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  item_id TEXT NOT NULL,
  correct_option_id TEXT NOT NULL,
  per_option_rationales_json JSONB NOT NULL,
  explanation_summary TEXT NOT NULL,
  grading_source_refs_json JSONB NOT NULL,
  PRIMARY KEY (content_release_id, item_id),
  FOREIGN KEY (content_release_id, item_id)
    REFERENCES items(content_release_id, item_id) ON DELETE RESTRICT,
  FOREIGN KEY (content_release_id, item_id, correct_option_id)
    REFERENCES item_options(content_release_id, item_id, option_id) ON DELETE RESTRICT
);

-- ============================================================================
-- 4. Exact-Revision Content Approvals Ledger
-- ============================================================================

CREATE TABLE IF NOT EXISTS content_approvals (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  target_type TEXT NOT NULL CHECK (
    target_type IN ('lesson', 'item', 'scenario', 'topic_test', 'mock_exam')
  ),
  target_id TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL,
  adjudications_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (content_release_id, target_type, target_id)
);
