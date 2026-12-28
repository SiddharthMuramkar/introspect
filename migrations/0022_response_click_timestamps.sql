-- 0022_response_click_timestamps.sql
-- Additive server-clock-aligned click timestamps on `responses` so last-clicked
-- answers and flags win independently across tabs and computers (#150).

ALTER TABLE responses
  ADD COLUMN IF NOT EXISTS answer_updated_at_ms BIGINT,
  ADD COLUMN IF NOT EXISTS flag_updated_at_ms BIGINT;
