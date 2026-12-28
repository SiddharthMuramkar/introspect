-- 0023_lesson_quiz_last_result.sql
-- Additive persistence of the last finished Lesson Quiz result on `lesson_progress` (#152).
-- Keeps score & lowest missed Step intact across unfinished retakes without touching
-- Mastery or graded assessment tables.

ALTER TABLE lesson_progress
  ADD COLUMN IF NOT EXISTS last_quiz_correct_count INTEGER
    CHECK (last_quiz_correct_count IS NULL OR last_quiz_correct_count >= 0),
  ADD COLUMN IF NOT EXISTS last_quiz_total_count INTEGER
    CHECK (last_quiz_total_count IS NULL OR last_quiz_total_count >= 0),
  ADD COLUMN IF NOT EXISTS last_quiz_missed_beats_json TEXT NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS quiz_retake_in_progress BOOLEAN NOT NULL DEFAULT FALSE;
