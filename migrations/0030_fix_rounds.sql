-- 0030_fix_rounds.sql
-- Additive schema for guided multi-step Fix Rounds launched from Mock Exam
-- or Topic Test results (issue #165).
-- Note: learners.id is UUID and the attempts table is `attempts` (TEXT PK).

CREATE TABLE IF NOT EXISTS fix_rounds (
  id TEXT PRIMARY KEY,
  learner_id UUID NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  source_attempt_id TEXT NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  source_kind TEXT NOT NULL CHECK (source_kind IN ('mock_exam', 'topic_test')),
  status TEXT NOT NULL CHECK (status IN ('open', 'completed', 'stopped')),
  steps_json JSONB NOT NULL,
  current_index INTEGER NOT NULL DEFAULT 0 CHECK (current_index >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  stopped_at TIMESTAMPTZ
);

-- At most one open fix round per learner at a time
CREATE UNIQUE INDEX IF NOT EXISTS fix_rounds_one_open_per_learner_idx
  ON fix_rounds (learner_id)
  WHERE status = 'open';

-- Fast lookup for latest round on a specific attempt (results page)
CREATE INDEX IF NOT EXISTS fix_rounds_learner_attempt_idx
  ON fix_rounds (learner_id, source_attempt_id, created_at DESC);
