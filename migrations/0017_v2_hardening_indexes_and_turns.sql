-- Migration 0017: v2 hardening indexes & turns.show_another_way (strictly additive)
--
-- Covers:
-- - db-queries-indexes-F1 / guest-limits-transfer-F8 / tutor-quota-logical-turn-F9:
--   hot query & FK cascade indexes on turns, messages, spend_reservations, revoked_sessions
-- - db-queries-indexes-F4 / mastery-grading-F4:
--   partial supersession index on items for Topic Test carry-forward lineage
-- - db-queries-indexes-F5 / tutor-quota-logical-turn-F9:
--   covering indexes for monthly/daily spend_reservations and pinecone_ru_usage scans
-- - show-me-another-way-F4:
--   turns.show_another_way persistence so incomplete-turn retries retain show_another_way mode
--
-- Lock plan (the previous app version keeps serving traffic while this runs):
-- - The app has no single table order: a Tutor reservation reads turns and then inserts into
--   spend_reservations, but a Tutor retry updates spend_reservations before it reads turns, and
--   deleting a guest learner cascades to revoked_sessions before turns. So no ordering of waits
--   here is safe. Instead, the only lock this file waits for is the strongest one (turns), taken
--   first while it holds no other table lock. Every other lock is NOWAIT, so this transaction
--   never waits while holding a table lock and cannot be part of a deadlock.
-- - If any table is busy the file fails with 55P03 (lock_not_available), rolls back whole, and
--   can simply be rerun. 500ms is below Postgres' 1s deadlock_timeout and bounds how long
--   readers of turns can queue behind the pending lock.
-- - src/lib/db/migrate.ts wraps each file in BEGIN/COMMIT, so SET LOCAL ends with this file.

SET LOCAL lock_timeout = '500ms';

LOCK TABLE turns IN ACCESS EXCLUSIVE MODE;

LOCK TABLE messages, spend_reservations, revoked_sessions, items, pinecone_ru_usage
  IN SHARE MODE NOWAIT;

ALTER TABLE turns
  ADD COLUMN IF NOT EXISTS show_another_way BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_turns_learner_logical
  ON turns (learner_id, logical_turn_id, generation DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_messages_turn_id
  ON messages (turn_id)
  WHERE turn_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_spend_reservations_turn_id
  ON spend_reservations (turn_id)
  WHERE turn_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_revoked_sessions_learner_id
  ON revoked_sessions (learner_id)
  WHERE learner_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_items_topic_test_supersession
  ON items (item_id, content_version DESC)
  WHERE item_kind = 'topic_test' AND supersedes_item_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_spend_reservations_active_spend_cover
  ON spend_reservations (created_at)
  INCLUDE (is_guest, actual_cost_microusd, reserved_cost_microusd)
  WHERE status IN ('reserved', 'settled', 'ceiling_retained');

CREATE INDEX IF NOT EXISTS idx_pinecone_ru_usage_created_covering
  ON pinecone_ru_usage (created_at DESC)
  INCLUDE (ru_units);
