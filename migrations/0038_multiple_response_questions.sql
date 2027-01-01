-- 0038_multiple_response_questions.sql
-- Strictly additive migration enabling Multiple-Response Questions (pick-2 and pick-3
-- out of four options) without changing any existing NOT NULL, FK, letter, or
-- single-answer constraints (#221):
-- - items.pick_count SMALLINT (NULL on single-answer items; 2 or 3 on multi-response)
-- - item_keys.correct_option_ids TEXT[] (NULL on single-answer items; 1D 1-based non-null
--   array of 2-3 distinct option IDs mirroring correct_option_id at [1])
-- - responses.selected_option_ids TEXT[] (NULL when unselected or single-answer; 1D 1-based
--   non-null array of 1-3 distinct option IDs mirroring selected_option_id at [1])
-- - attempt_outcome_items.correct_option_ids TEXT[] & selected_option_ids TEXT[]
--   (same nullable shapes and CHECK constraints as item_keys and responses)
--
-- A busy table fails the transaction with 55P03 after 500ms instead of blocking the app;
-- migrate.ts wraps each file in BEGIN/COMMIT so SET LOCAL ends with this file.

SET LOCAL lock_timeout = '500ms';

ALTER TABLE items
  ADD COLUMN IF NOT EXISTS pick_count SMALLINT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'items_pick_count_chk'
       AND conrelid = 'items'::regclass
  ) THEN
    ALTER TABLE items
      ADD CONSTRAINT items_pick_count_chk
      CHECK (pick_count IS NULL OR pick_count IN (2, 3));
  END IF;
END
$$;

ALTER TABLE item_keys
  ADD COLUMN IF NOT EXISTS correct_option_ids TEXT[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'item_keys_correct_option_ids_chk'
       AND conrelid = 'item_keys'::regclass
  ) THEN
    ALTER TABLE item_keys
      ADD CONSTRAINT item_keys_correct_option_ids_chk
      CHECK (
        correct_option_ids IS NULL
        OR CASE
          WHEN array_ndims(correct_option_ids) = 1
           AND array_lower(correct_option_ids, 1) = 1
           AND array_length(correct_option_ids, 1) = 2
          THEN
            correct_option_id IS NOT NULL
            AND correct_option_ids[1] IS NOT NULL
            AND correct_option_ids[2] IS NOT NULL
            AND correct_option_ids[1] = correct_option_id
            AND correct_option_ids[1] <> correct_option_ids[2]
          WHEN array_ndims(correct_option_ids) = 1
           AND array_lower(correct_option_ids, 1) = 1
           AND array_length(correct_option_ids, 1) = 3
          THEN
            correct_option_id IS NOT NULL
            AND correct_option_ids[1] IS NOT NULL
            AND correct_option_ids[2] IS NOT NULL
            AND correct_option_ids[3] IS NOT NULL
            AND correct_option_ids[1] = correct_option_id
            AND correct_option_ids[1] <> correct_option_ids[2]
            AND correct_option_ids[1] <> correct_option_ids[3]
            AND correct_option_ids[2] <> correct_option_ids[3]
          ELSE FALSE
        END
      );
  END IF;
END
$$;

ALTER TABLE responses
  ADD COLUMN IF NOT EXISTS selected_option_ids TEXT[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'responses_selected_option_ids_chk'
       AND conrelid = 'responses'::regclass
  ) THEN
    ALTER TABLE responses
      ADD CONSTRAINT responses_selected_option_ids_chk
      CHECK (
        selected_option_ids IS NULL
        OR CASE
          WHEN array_ndims(selected_option_ids) = 1
           AND array_lower(selected_option_ids, 1) = 1
           AND array_length(selected_option_ids, 1) = 1
          THEN
            selected_option_id IS NOT NULL
            AND selected_option_ids[1] IS NOT NULL
            AND selected_option_ids[1] = selected_option_id
          WHEN array_ndims(selected_option_ids) = 1
           AND array_lower(selected_option_ids, 1) = 1
           AND array_length(selected_option_ids, 1) = 2
          THEN
            selected_option_id IS NOT NULL
            AND selected_option_ids[1] IS NOT NULL
            AND selected_option_ids[2] IS NOT NULL
            AND selected_option_ids[1] = selected_option_id
            AND selected_option_ids[1] <> selected_option_ids[2]
          WHEN array_ndims(selected_option_ids) = 1
           AND array_lower(selected_option_ids, 1) = 1
           AND array_length(selected_option_ids, 1) = 3
          THEN
            selected_option_id IS NOT NULL
            AND selected_option_ids[1] IS NOT NULL
            AND selected_option_ids[2] IS NOT NULL
            AND selected_option_ids[3] IS NOT NULL
            AND selected_option_ids[1] = selected_option_id
            AND selected_option_ids[1] <> selected_option_ids[2]
            AND selected_option_ids[1] <> selected_option_ids[3]
            AND selected_option_ids[2] <> selected_option_ids[3]
          ELSE FALSE
        END
      );
  END IF;
END
$$;

ALTER TABLE attempt_outcome_items
  ADD COLUMN IF NOT EXISTS correct_option_ids TEXT[],
  ADD COLUMN IF NOT EXISTS selected_option_ids TEXT[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'attempt_outcome_items_correct_option_ids_chk'
       AND conrelid = 'attempt_outcome_items'::regclass
  ) THEN
    ALTER TABLE attempt_outcome_items
      ADD CONSTRAINT attempt_outcome_items_correct_option_ids_chk
      CHECK (
        correct_option_ids IS NULL
        OR CASE
          WHEN array_ndims(correct_option_ids) = 1
           AND array_lower(correct_option_ids, 1) = 1
           AND array_length(correct_option_ids, 1) = 2
          THEN
            correct_option_id IS NOT NULL
            AND correct_option_ids[1] IS NOT NULL
            AND correct_option_ids[2] IS NOT NULL
            AND correct_option_ids[1] = correct_option_id
            AND correct_option_ids[1] <> correct_option_ids[2]
          WHEN array_ndims(correct_option_ids) = 1
           AND array_lower(correct_option_ids, 1) = 1
           AND array_length(correct_option_ids, 1) = 3
          THEN
            correct_option_id IS NOT NULL
            AND correct_option_ids[1] IS NOT NULL
            AND correct_option_ids[2] IS NOT NULL
            AND correct_option_ids[3] IS NOT NULL
            AND correct_option_ids[1] = correct_option_id
            AND correct_option_ids[1] <> correct_option_ids[2]
            AND correct_option_ids[1] <> correct_option_ids[3]
            AND correct_option_ids[2] <> correct_option_ids[3]
          ELSE FALSE
        END
      );
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'attempt_outcome_items_selected_option_ids_chk'
       AND conrelid = 'attempt_outcome_items'::regclass
  ) THEN
    ALTER TABLE attempt_outcome_items
      ADD CONSTRAINT attempt_outcome_items_selected_option_ids_chk
      CHECK (
        selected_option_ids IS NULL
        OR CASE
          WHEN array_ndims(selected_option_ids) = 1
           AND array_lower(selected_option_ids, 1) = 1
           AND array_length(selected_option_ids, 1) = 1
          THEN
            selected_option_id IS NOT NULL
            AND selected_option_ids[1] IS NOT NULL
            AND selected_option_ids[1] = selected_option_id
          WHEN array_ndims(selected_option_ids) = 1
           AND array_lower(selected_option_ids, 1) = 1
           AND array_length(selected_option_ids, 1) = 2
          THEN
            selected_option_id IS NOT NULL
            AND selected_option_ids[1] IS NOT NULL
            AND selected_option_ids[2] IS NOT NULL
            AND selected_option_ids[1] = selected_option_id
            AND selected_option_ids[1] <> selected_option_ids[2]
          WHEN array_ndims(selected_option_ids) = 1
           AND array_lower(selected_option_ids, 1) = 1
           AND array_length(selected_option_ids, 1) = 3
          THEN
            selected_option_id IS NOT NULL
            AND selected_option_ids[1] IS NOT NULL
            AND selected_option_ids[2] IS NOT NULL
            AND selected_option_ids[3] IS NOT NULL
            AND selected_option_ids[1] = selected_option_id
            AND selected_option_ids[1] <> selected_option_ids[2]
            AND selected_option_ids[1] <> selected_option_ids[3]
            AND selected_option_ids[2] <> selected_option_ids[3]
          ELSE FALSE
        END
      );
  END IF;
END
$$;
