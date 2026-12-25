-- 0013_lesson_quiz_state.sql
-- Additive Lesson Quiz view & question-index tracking on `tutor_sessions` (#63).
-- Preserves step vs. quiz vs. end-screen state across reloads without touching
-- Mastery or graded assessment tables.

ALTER TABLE tutor_sessions
  ADD COLUMN IF NOT EXISTS lesson_view TEXT NOT NULL DEFAULT 'step'
    CHECK (lesson_view IN ('step', 'quiz', 'complete')),
  ADD COLUMN IF NOT EXISTS quiz_question_index INTEGER NOT NULL DEFAULT 0
    CHECK (quiz_question_index >= 0);
