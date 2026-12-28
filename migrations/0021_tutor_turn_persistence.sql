-- Migration 0021: Incremental Tutor turn persistence, step routing metadata,
-- assessment-hidden stopped replies, and guest visible-output fairness (Spec #136 / Ticket #146).
--
-- Strictly additive & idempotent across repeated runs of `pnpm db:migrate`.
-- Lock plan mirrors Migration 0017: take the strongest lock (`turns`) first with a short
-- `lock_timeout`, then acquire remaining locks NOWAIT so this transaction cannot deadlock.

SET LOCAL lock_timeout = '500ms';

LOCK TABLE turns IN ACCESS EXCLUSIVE MODE;
LOCK TABLE messages, spend_reservations IN ACCESS EXCLUSIVE MODE NOWAIT;

ALTER TABLE turns
  ADD COLUMN IF NOT EXISTS user_message_json TEXT,
  ADD COLUMN IF NOT EXISTS partial_assistant_text TEXT,
  ADD COLUMN IF NOT EXISTS anchor_seq INTEGER,
  ADD COLUMN IF NOT EXISTS has_visible_output BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS estimated_input_tokens INTEGER,
  ADD COLUMN IF NOT EXISTS estimated_completion_tokens INTEGER,
  -- Intentionally not a FK to attempts(id): startAssessmentAttempt pre-allocates attemptId
  -- and tags stopped turns/messages before inserting the attempts row in the same transaction.
  ADD COLUMN IF NOT EXISTS hidden_for_attempt_id TEXT,
  ADD COLUMN IF NOT EXISTS beat_index INTEGER,
  ADD COLUMN IF NOT EXISTS beat_id TEXT,
  ADD COLUMN IF NOT EXISTS lesson_view TEXT
    CHECK (lesson_view IS NULL OR lesson_view IN ('step', 'quiz', 'complete'));

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS message_status TEXT
    CHECK (message_status IS NULL OR message_status IN ('stopped')),
  ADD COLUMN IF NOT EXISTS hidden_for_attempt_id TEXT;

ALTER TABLE spend_reservations
  ADD COLUMN IF NOT EXISTS counts_for_guest_limit BOOLEAN NOT NULL DEFAULT TRUE;
