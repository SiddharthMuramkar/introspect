-- 0028_step_source_stage.sql
-- A Step's own source (#154) is a citation of the conversation, but not one of the Lesson's sources
-- that the page lists. `step_source` tells the two apart.
--
-- The check only gets wider, so no existing row can fail it. A busy table fails the file with 55P03
-- after 500ms instead of blocking the app; it can then be run again.

SET LOCAL lock_timeout = '500ms';

ALTER TABLE citations DROP CONSTRAINT IF EXISTS citations_source_stage_check;

ALTER TABLE citations
  ADD CONSTRAINT citations_source_stage_check
  CHECK (source_stage IN ('preload', 'search_docs', 'step_source'));
