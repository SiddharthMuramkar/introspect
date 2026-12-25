-- 0012_surface_authored_metadata.sql
-- Additive authored-widget metadata on `surfaces` so server-opened Teaching beat widgets
-- can be identified by `asset_id` and compared by `authored_content_sha256` across
-- Content Release migrations (#60, #62).

ALTER TABLE surfaces
  ADD COLUMN IF NOT EXISTS asset_id TEXT,
  ADD COLUMN IF NOT EXISTS authored_content_sha256 TEXT;

CREATE INDEX IF NOT EXISTS idx_surfaces_session_asset
  ON surfaces (session_id, asset_id)
  WHERE asset_id IS NOT NULL;
