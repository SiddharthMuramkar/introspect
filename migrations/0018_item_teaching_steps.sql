-- 0018_item_teaching_steps.sql
-- Strictly additive column on `items` storing the authored `teaching_steps` references
-- (`[{ lesson_id, beat_id }]`) so submitted attempt results and Debriefs can link missed
-- questions to the exact Lesson step that teaches the tested idea without altering
-- existing releases or historical item hashes.

ALTER TABLE items
  ADD COLUMN IF NOT EXISTS teaching_steps_json JSONB NOT NULL DEFAULT '[]'::jsonb;
