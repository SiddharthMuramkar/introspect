-- 0004_tutor_sessions_and_progress.sql
-- Additive production schema for resumable pinned Tutor sessions (Lessons & Debriefs),
-- generation-fenced Turn leases, byte-identical TEXT Messages, version-aware verified [n]
-- Citations, and Lesson Beat Progress (ADR-0002, ADR-0004, ADR-0005, ADR-0006).

-- ============================================================================
-- 1. Pinned Tutor Sessions (one current Lesson session per learner & Lesson,
--    and prepared cleanly for 1-to-1 post-submission Debrief sessions)
-- ============================================================================

CREATE TABLE IF NOT EXISTS tutor_sessions (
  id TEXT PRIMARY KEY,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  session_kind TEXT NOT NULL CHECK (session_kind IN ('lesson', 'debrief')),
  lesson_id TEXT,
  attempt_id TEXT,
  pinned_content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE RESTRICT,
  pinned_corpus_namespace TEXT NOT NULL,
  current_beat_index INTEGER NOT NULL DEFAULT 0 CHECK (current_beat_index >= 0),
  compaction_summary_json TEXT,
  compaction_version INTEGER NOT NULL DEFAULT 0 CHECK (compaction_version >= 0),
  preloaded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (
    (session_kind = 'lesson' AND lesson_id IS NOT NULL AND attempt_id IS NULL)
    OR
    (session_kind = 'debrief' AND attempt_id IS NOT NULL AND lesson_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tutor_sessions_one_lesson_per_learner
  ON tutor_sessions (learner_id, lesson_id)
  WHERE session_kind = 'lesson';

CREATE UNIQUE INDEX IF NOT EXISTS idx_tutor_sessions_one_debrief_per_learner
  ON tutor_sessions (learner_id, attempt_id)
  WHERE session_kind = 'debrief';

CREATE INDEX IF NOT EXISTS idx_tutor_sessions_learner_updated
  ON tutor_sessions (learner_id, updated_at DESC);

-- ============================================================================
-- 2. Generation-Fenced Turns with Expiring Leases (at most 1 running per learner)
-- ============================================================================

CREATE TABLE IF NOT EXISTS turns (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES tutor_sessions(id) ON DELETE CASCADE,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  logical_turn_id TEXT NOT NULL,
  generation BIGINT NOT NULL DEFAULT 1 CHECK (generation >= 1),
  status TEXT NOT NULL CHECK (
    status IN (
      'running',
      'completed',
      'stopped',
      'incomplete_length',
      'incomplete_empty',
      'failed'
    )
  ),
  lease_expires_at TIMESTAMPTZ NOT NULL,
  finish_reason TEXT,
  input_tokens INTEGER,
  completion_tokens INTEGER,
  cached_tokens INTEGER,
  resolved_namespace TEXT,
  submission_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (session_id, logical_turn_id, generation)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_turns_one_running_per_learner
  ON turns (learner_id)
  WHERE status = 'running';

CREATE INDEX IF NOT EXISTS idx_turns_session_created
  ON turns (session_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_turns_session_logical
  ON turns (session_id, logical_turn_id, generation DESC);

-- ============================================================================
-- 3. Ordered Committed Messages (strictly TEXT — never JSONB — for prefix caching)
-- ============================================================================

CREATE TABLE IF NOT EXISTS messages (
  id BIGSERIAL PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES tutor_sessions(id) ON DELETE CASCADE,
  turn_id TEXT REFERENCES turns(id) ON DELETE SET NULL,
  seq INTEGER NOT NULL CHECK (seq >= 1),
  role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  message_text TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (session_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_messages_session_seq
  ON messages (session_id, seq ASC);

-- ============================================================================
-- 4. Monotonic Session Citations (reuses [n] on exact identity match; allocates
--    a new monotonic [n+1] when chunk content or URL changes in a newer corpus)
-- ============================================================================

CREATE TABLE IF NOT EXISTS citations (
  session_id TEXT NOT NULL REFERENCES tutor_sessions(id) ON DELETE CASCADE,
  citation_index INTEGER NOT NULL CHECK (citation_index >= 1),
  chunk_id TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  doc_slug TEXT NOT NULL,
  section_key TEXT NOT NULL,
  doc_title TEXT NOT NULL,
  heading_path TEXT NOT NULL,
  citation_url TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  corpus_version TEXT NOT NULL,
  source_stage TEXT NOT NULL CHECK (source_stage IN ('preload', 'search_docs')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, citation_index)
);

CREATE INDEX IF NOT EXISTS idx_citations_identity
  ON citations (session_id, chunk_id, content_sha256, citation_url);

-- ============================================================================
-- 5. Lesson Progress (beats, explicit skips, follow-ups, closing-beat completion)
-- ============================================================================

CREATE TABLE IF NOT EXISTS lesson_progress (
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  lesson_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'not_started'
    CHECK (status IN ('not_started', 'in_progress', 'completed')),
  current_beat_index INTEGER NOT NULL DEFAULT 0 CHECK (current_beat_index >= 0),
  total_beats INTEGER NOT NULL DEFAULT 1 CHECK (total_beats >= 1),
  completed_beats_json TEXT NOT NULL DEFAULT '[]',
  skipped_beats_json TEXT NOT NULL DEFAULT '[]',
  followups_json TEXT NOT NULL DEFAULT '[]',
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (learner_id, lesson_id)
);
