import type { LessonDocument, SourceRefInput } from './schemas';

/** An official passage that an author named for the Tutor: a pin, an exclusion or a fact's source. */
export interface AuthoredTutorRef {
  field: 'pinned_source_refs' | 'excluded_source_refs' | 'checked_facts';
  /** The Step, for pins and exclusions. */
  beatId: string | null;
  /** The fact, for `checked_facts`. */
  factId: string | null;
  ref: SourceRefInput;
}

function sectionRef(sectionKey: string): SourceRefInput {
  return { ref_type: 'section_key', ref_value: sectionKey, scope_constraint: 'standard' };
}

/**
 * Every passage the Lesson names for the Tutor, for the publish checks. Keep these apart from
 * `core_source_refs`: those also decide what the "Sources:" row under a Step shows.
 */
export function listAuthoredTutorRefs(lesson: LessonDocument): AuthoredTutorRef[] {
  const stepRefs = lesson.teaching_beats.flatMap((beat) =>
    (['pinned_source_refs', 'excluded_source_refs'] as const).flatMap((field) =>
      (beat[field] ?? []).map((key) => ({
        field,
        beatId: beat.beat_id,
        factId: null,
        ref: sectionRef(key),
      }))
    )
  );
  const factRefs = (lesson.checked_facts ?? []).flatMap((fact) =>
    fact.sources.map((key) => ({
      field: 'checked_facts' as const,
      beatId: null,
      factId: fact.id,
      ref: sectionRef(key),
    }))
  );
  return [...stepRefs, ...factRefs];
}
