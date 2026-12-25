-- 0016_item_canonical_hash_fidelity.sql
-- Strictly additive columns on `items` enabling exact canonical item reconstruction
-- and `computeItemContentSha256` verification during `activateRelease` without altering
-- any existing human-approved item hashes.

ALTER TABLE items
  ADD COLUMN IF NOT EXISTS supersedes_notes TEXT,
  ADD COLUMN IF NOT EXISTS hash_fidelity_json JSONB;
