-- Spec #101 / Issue #112: allow Topic Tests (mid-topic checkpoints) to declare
-- which Lesson they follow directly in content (`after_lesson_id`), scoped to
-- the same content_release_id. Additive nullable column so existing releases stay valid.

ALTER TABLE assessment_forms
  ADD COLUMN IF NOT EXISTS after_lesson_id TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'assessment_forms_after_lesson_kind_chk'
       AND conrelid = 'assessment_forms'::regclass
  ) THEN
    ALTER TABLE assessment_forms
      ADD CONSTRAINT assessment_forms_after_lesson_kind_chk
      CHECK (after_lesson_id IS NULL OR form_kind = 'topic_test');
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'assessment_forms_after_lesson_fk'
       AND conrelid = 'assessment_forms'::regclass
  ) THEN
    ALTER TABLE assessment_forms
      ADD CONSTRAINT assessment_forms_after_lesson_fk
      FOREIGN KEY (content_release_id, after_lesson_id)
      REFERENCES lessons(content_release_id, lesson_id)
      ON DELETE RESTRICT;
  END IF;
END
$$;
