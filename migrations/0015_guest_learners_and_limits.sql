-- 0015_guest_learners_and_limits.sql
-- Additive schema for Ticket #67: Guest access to Lesson 1.1.1 without an account.
--   1. Mark guest rows in `learners` with 7-day `guest_expires_at` retention
--   2. Salted-hash daily per-IP guest creation limiter (`guest_ip_creations`, zero raw IPs)
--   3. Track `is_guest` on `spend_reservations` ($1/day guest pool inside $10/day cap)
--      and switch `spend_reservations.learner_id` FK to `ON DELETE SET NULL` so guest
--      spend remains accurately counted even after guest conversion or 7-day pruning.
--
-- Strictly additive & idempotent across repeated runs of `pnpm db:migrate`.

-- ============================================================================
-- 1. Guest Learner Columns & Expiry Index on `learners`
-- ============================================================================

ALTER TABLE learners
  ADD COLUMN IF NOT EXISTS is_guest BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS guest_expires_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_learners_guest_expires
  ON learners (guest_expires_at)
  WHERE is_guest = TRUE;

-- ============================================================================
-- 2. Daily Salted-Hash IP Creation Counter (at most 10 new guests / IP / UTC day)
--    Stores ONLY an HMAC-SHA-256 hex digest (`ip_hash`); never raw IP addresses.
-- ============================================================================

CREATE TABLE IF NOT EXISTS guest_ip_creations (
  ip_hash TEXT NOT NULL,
  utc_day DATE NOT NULL,
  created_count INTEGER NOT NULL DEFAULT 0 CHECK (created_count >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (ip_hash, utc_day)
);

CREATE INDEX IF NOT EXISTS idx_guest_ip_creations_utc_day
  ON guest_ip_creations (utc_day);

-- ============================================================================
-- 3. Guest Daily Spend Pool (`is_guest`) & Preserved Ledger Across Guest Cleanup
-- ============================================================================

ALTER TABLE spend_reservations
  ADD COLUMN IF NOT EXISTS is_guest BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE spend_reservations
  ALTER COLUMN learner_id DROP NOT NULL;

DO $$
DECLARE
  fk_name TEXT;
BEGIN
  FOR fk_name IN
    SELECT c.conname
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_class rt ON rt.oid = c.confrelid
     WHERE t.relname = 'spend_reservations'
       AND rt.relname = 'learners'
       AND c.contype = 'f'
       AND c.confdeltype <> 'n'
  LOOP
    EXECUTE format('ALTER TABLE spend_reservations DROP CONSTRAINT %I', fk_name);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint c
      JOIN pg_class t ON t.oid = c.conrelid
      JOIN pg_class rt ON rt.oid = c.confrelid
     WHERE t.relname = 'spend_reservations'
       AND rt.relname = 'learners'
       AND c.contype = 'f'
       AND c.confdeltype = 'n'
  ) THEN
    ALTER TABLE spend_reservations
      ADD CONSTRAINT spend_reservations_learner_id_fkey
      FOREIGN KEY (learner_id) REFERENCES learners(id) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_spend_reservations_guest_created
  ON spend_reservations (created_at DESC)
  WHERE is_guest = TRUE;
