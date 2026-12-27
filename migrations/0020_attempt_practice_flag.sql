-- 0020_attempt_practice_flag.sql
-- Additive flag recording whether a Topic Test attempt is same-day practice (#148, ADR-0003).
-- Existing attempts default to FALSE so prior scores and Mastery remain unchanged.

ALTER TABLE attempts
  ADD COLUMN IF NOT EXISTS is_practice BOOLEAN NOT NULL DEFAULT FALSE;
