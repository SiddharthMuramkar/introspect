import { CURATED_CORPUS_MANIFEST } from '@/lib/pinecone/corpus-manifest';
import type { LoadedContentRelease } from '../loader';
import type { QaFinding } from './types';

const FACTS_PER_LESSON = 3;

/**
 * Checks that every Lesson of a full Course has exactly three checked facts, each from a page of
 * the official collection or, without a passage there, with an official URL (which the schema
 * asks for). Gate 3 checks that the named sections exist in the index.
 *
 * A draft only gets warnings. So does going back to a release from before there were facts, in
 * which no Lesson has any.
 */
export function runLessonFactsCheck(
  loaded: Pick<LoadedContentRelease, 'lessons' | 'syllabus'>,
  options: { releaseMode: boolean; isActivation: boolean }
): QaFinding[] {
  if (loaded.syllabus.syllabus_scope !== 'full') return [];
  const lessons = loaded.lessons.map(({ lesson }) => lesson);
  const isFromBeforeFacts =
    options.isActivation && lessons.every((lesson) => !lesson.checked_facts?.length);
  const severity = options.releaseMode && !isFromBeforeFacts ? 'blocker' : 'warning';
  const knownPages = new Set(CURATED_CORPUS_MANIFEST.map((entry) => entry.docSlug));

  return lessons.flatMap((lesson) => {
    const finding = (code: string, message: string): QaFinding => ({
      code,
      severity,
      category: 'structural_integrity',
      targetType: 'lesson',
      targetId: lesson.lesson_id,
      message: `Lesson "${lesson.lesson_id}" ${message}`,
    });
    const facts = lesson.checked_facts ?? [];
    const unknownSources = facts.flatMap((fact) =>
      fact.sources
        .filter((source) => !knownPages.has(source.split('#')[0]))
        .map((source) =>
          finding(
            'LESSON_FACTS_UNKNOWN_SOURCE',
            `fact "${fact.id}" names "${source}", which is not a page of the official collection`
          )
        )
    );
    return facts.length === FACTS_PER_LESSON
      ? unknownSources
      : [
          finding(
            'LESSON_FACTS_NOT_THREE',
            `must have exactly ${FACTS_PER_LESSON} checked_facts (found ${facts.length})`
          ),
          ...unknownSources,
        ];
  });
}
