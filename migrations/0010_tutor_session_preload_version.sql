-- 0010_tutor_session_preload_version.sql
-- Tracks the Lesson preload selection algorithm version on tutor_sessions so existing
-- sessions that saved pre-v2 single-document preloads refresh once on reopen while
-- preserving all historical message citations (Ticket #59).

ALTER TABLE tutor_sessions
  ADD COLUMN IF NOT EXISTS preload_version INTEGER NOT NULL DEFAULT 1
    CHECK (preload_version >= 1);
