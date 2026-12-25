-- 0014_surface_extra_step_metadata.sql
-- Additive per-step metadata on `surfaces` so Tutor-created "Another way to see it"
-- extra widgets stay attached to their Teaching beat across reloads and enforce the
-- 2-extra-widgets-per-step cap (#66). (0013 is reserved by #63 Lesson Quiz.)

ALTER TABLE surfaces
  ADD COLUMN IF NOT EXISTS beat_index INTEGER CHECK (beat_index IS NULL OR beat_index >= 0),
  ADD COLUMN IF NOT EXISTS beat_id TEXT;

CREATE INDEX IF NOT EXISTS idx_surfaces_session_extra_beat
  ON surfaces (session_id, beat_index)
  WHERE asset_id IS NULL AND beat_index IS NOT NULL;
