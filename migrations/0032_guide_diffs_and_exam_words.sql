-- Spec 5 Issues #187 & #188:
-- - `guide_differences`: published exam-guide vs. today's-docs differences (public read)
-- - `exam_words`: published alphabetized exam words lookup list (public read)
-- - `item_guide_differences`: server-only mapping of graded item_id -> diff_id (NEVER exposed in public projections!)
-- - Extends `content_approvals.target_type` CHECK constraint idempotently with 'guide_differences' and 'exam_words'.

CREATE TABLE IF NOT EXISTS guide_differences (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE CASCADE,
  diff_id TEXT NOT NULL,
  domain_id TEXT NOT NULL,
  exam_objective TEXT NOT NULL,
  situation TEXT NOT NULL,
  exam_guide_says TEXT NOT NULL,
  today_says TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  lesson_title TEXT NOT NULL,
  beat_id TEXT NOT NULL,
  step_number INTEGER NOT NULL CHECK (step_number >= 1),
  doc_title TEXT NOT NULL,
  doc_url TEXT NOT NULL,
  doc_slug TEXT NOT NULL,
  checked_date DATE NOT NULL,
  display_order INTEGER NOT NULL CHECK (display_order >= 0),
  PRIMARY KEY (content_release_id, diff_id)
);

CREATE INDEX IF NOT EXISTS idx_guide_differences_release_order
  ON guide_differences (content_release_id, display_order);

CREATE INDEX IF NOT EXISTS idx_guide_differences_release_lesson
  ON guide_differences (content_release_id, lesson_id);

CREATE TABLE IF NOT EXISTS exam_words (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE CASCADE,
  word_id TEXT NOT NULL,
  word TEXT NOT NULL,
  plain_sentence TEXT NOT NULL,
  web_dev_comparison TEXT,
  lesson_id TEXT NOT NULL,
  lesson_title TEXT NOT NULL,
  beat_id TEXT NOT NULL,
  step_number INTEGER NOT NULL CHECK (step_number >= 1),
  doc_url TEXT NOT NULL,
  display_order INTEGER NOT NULL CHECK (display_order >= 0),
  PRIMARY KEY (content_release_id, word_id)
);

CREATE INDEX IF NOT EXISTS idx_exam_words_release_order
  ON exam_words (content_release_id, display_order);

-- Server-only mapping from a graded assessment item to at most one guide difference.
-- Strictly excluded from all public read projections (ADR-0001, ADR-0004, Issue #187).
CREATE TABLE IF NOT EXISTS item_guide_differences (
  content_release_id TEXT NOT NULL
    REFERENCES content_releases(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  diff_id TEXT NOT NULL,
  PRIMARY KEY (content_release_id, item_id),
  FOREIGN KEY (content_release_id, diff_id)
    REFERENCES guide_differences(content_release_id, diff_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_item_guide_differences_release_diff
  ON item_guide_differences (content_release_id, diff_id);

-- Idempotently extend content_approvals.target_type CHECK constraint to allow
-- exact-revision approvals for guide_differences and exam_words (#187, #188, #190).
DO $$
DECLARE
  constraint_rec RECORD;
BEGIN
  FOR constraint_rec IN
    SELECT con.conname
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
     WHERE nsp.nspname = 'public'
       AND rel.relname = 'content_approvals'
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) ILIKE '%target_type%'
  LOOP
    EXECUTE format('ALTER TABLE public.content_approvals DROP CONSTRAINT %I', constraint_rec.conname);
  END LOOP;

  ALTER TABLE public.content_approvals
    ADD CONSTRAINT content_approvals_target_type_check
    CHECK (
      target_type IN (
        'lesson',
        'item',
        'scenario',
        'topic_test',
        'mock_exam',
        'guide_differences',
        'exam_words'
      )
    );
END $$;
