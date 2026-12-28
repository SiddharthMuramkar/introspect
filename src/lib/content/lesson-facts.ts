import { z } from 'zod';
import { getDbPool } from '@/lib/db/pool';
import { getPublicLesson, type ActiveReleasePairDTO } from './projections';
import { CheckedFactSchema } from './schemas';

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
 * The checked facts of a Lesson, read from the ACTIVE release so that a finished Lesson, which
 * stays on its own release, has them too. None when that release has no facts or no such Lesson.
 */
export async function loadLessonFacts(input: {
  activeRelease: ActiveReleasePairDTO | null;
  lessonId: string;
}): Promise<LessonFact[]> {
  if (!input.activeRelease) return [];
  const lesson = await getPublicLesson(
    await getDbPool(),
    input.lessonId,
    input.activeRelease.contentReleaseId
  );
  const parsed = z.array(CheckedFactSchema).safeParse(lesson?.blueprint.checked_facts);
  if (!parsed.success) return [];
  return parsed.data.map((fact) => ({
    id: fact.id,
    wrongBelief: fact.wrong_belief,
    fact: fact.fact,
    sources: fact.sources,
    officialUrl: fact.official_url ?? null,
    beatIds: fact.steps,
  }));
}
