import type { ActiveReleasePairDTO } from './projections';

/** One checked fact of a Lesson (`checked_facts`), for the Tutor only. */
export interface LessonFact {
  id: string;
  wrongBelief: string;
  fact: string;
  /** Section keys of the official collection; empty when no passage in it states the fact. */
  sources: string[];
  officialUrl: string | null;
  /** The Steps where the fact matters. */
  beatIds: string[];
}

/**
 * The checked facts of a Lesson, read from the ACTIVE release so that a finished Lesson has them
 * too. No released Lesson has facts yet, so there are none (#156 adds the lookup).
 */
export async function loadLessonFacts(_input: {
  activeRelease: ActiveReleasePairDTO | null;
  lessonId: string;
}): Promise<LessonFact[]> {
  return [];
}
