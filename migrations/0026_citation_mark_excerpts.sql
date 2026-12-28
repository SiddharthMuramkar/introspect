-- 0026_citation_mark_excerpts.sql
-- Where the source card starts for one mark in a reply (#155). `mark` names the mark by the text in
-- front of it (markKey in src/lib/lesson/source-words.ts), so one number can open at two facts.
-- A mark without a row opens the card at its usual text.
--
-- The foreign key needs a short lock on `citations`. A busy table fails the file with 55P03 after
-- 500ms instead of blocking the app; it can then be run again.

SET LOCAL lock_timeout = '500ms';

CREATE TABLE IF NOT EXISTS citation_mark_excerpts (
  session_id TEXT NOT NULL,
  citation_index INTEGER NOT NULL,
  mark TEXT NOT NULL,
  excerpt TEXT NOT NULL CHECK (char_length(excerpt) BETWEEN 1 AND 380),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, citation_index, mark),
  FOREIGN KEY (session_id, citation_index)
    REFERENCES citations(session_id, citation_index) ON DELETE CASCADE
);
