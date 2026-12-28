-- 0024_step_sources_and_citation_passages.sql
-- Additive storage for the official passages the Tutor gets per Step (#154) and for source marks
-- that open at the fact (#155). Nothing writes it yet.

-- ============================================================================
-- 1. Full passage text behind a source number
-- ============================================================================
-- `passage_parts` is an array of { chunkId, chunkIndex, contentSha256, citationUrl, text } in
-- document order: one number can stand for several stored parts of one section.
-- `section_identity` is what the number stands for, equal for every part of the section.
-- Both stay NULL on rows from before this change: `excerpt` and `chunk_id` count for those.

ALTER TABLE citations
  ADD COLUMN IF NOT EXISTS passage_parts JSONB,
  ADD COLUMN IF NOT EXISTS section_identity TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'citations_passage_parts_array_chk'
       AND conrelid = 'citations'::regclass
  ) THEN
    ALTER TABLE citations
      ADD CONSTRAINT citations_passage_parts_array_chk
      CHECK (passage_parts IS NULL OR jsonb_typeof(passage_parts) = 'array');
  END IF;
END
$$;

-- ============================================================================
-- 2. Sources per Step, chosen at publish time for one release and namespace
-- ============================================================================
-- Kept out of lessons.blueprint_json: that is hashed, and one release can be paired with several
-- namespaces. A release and namespace without rows was published before this change.

CREATE TABLE IF NOT EXISTS lesson_step_sources (
  content_release_id TEXT NOT NULL,
  pinecone_namespace TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  beat_id TEXT NOT NULL,
  rank INTEGER NOT NULL CHECK (rank >= 1),
  origin TEXT NOT NULL CHECK (origin IN ('docs', 'exam_guide', 'pinned')),
  section_key TEXT NOT NULL,
  doc_slug TEXT NOT NULL,
  doc_title TEXT NOT NULL,
  heading_path TEXT NOT NULL,
  citation_url TEXT NOT NULL,
  scope_status TEXT NOT NULL,
  corpus_version TEXT NOT NULL,
  closest_chunk_id TEXT NOT NULL,
  parts JSONB NOT NULL
    CHECK (jsonb_typeof(parts) = 'array' AND parts <> '[]'::jsonb),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (content_release_id, pinecone_namespace, lesson_id, beat_id, rank),
  UNIQUE (content_release_id, pinecone_namespace, lesson_id, beat_id, section_key),
  FOREIGN KEY (content_release_id, pinecone_namespace)
    REFERENCES release_pairs(content_release_id, pinecone_namespace) ON DELETE RESTRICT,
  FOREIGN KEY (content_release_id, lesson_id)
    REFERENCES lessons(content_release_id, lesson_id) ON DELETE RESTRICT
);
