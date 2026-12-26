-- 0018_item_teaching_steps.sql
-- Strictly additive column on `items` storing the authored `teaching_steps` references
-- (`[{ lesson_id, beat_id }]`) so submitted attempt results and Debriefs can link missed
-- questions to the exact Lesson step that teaches the tested idea without altering
-- existing releases or historical item hashes.

ALTER TABLE items
  ADD COLUMN IF NOT EXISTS teaching_steps_json JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'items_teaching_steps_array_chk'
       AND conrelid = 'items'::regclass
  ) THEN
    ALTER TABLE items
      ADD CONSTRAINT items_teaching_steps_array_chk
      CHECK (jsonb_typeof(teaching_steps_json) = 'array');
  END IF;
END
$$;
