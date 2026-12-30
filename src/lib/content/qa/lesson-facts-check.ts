import {
  CURATED_CORPUS_MANIFEST,
  type CuratedDocEntry,
} from '@/lib/pinecone/corpus-manifest';
import { getExamContract, hasExamContract } from '../exam-contracts';
import { normalizeExamCode } from '../exam-registry';
import type { LoadedContentRelease } from '../loader';
import type { QaFinding } from './types';

const FACTS_PER_LESSON = 3;

function resolveKnownPagesForLessonFacts(
  syllabus: Pick<LoadedContentRelease['syllabus'], 'exam_code' | 'exam_guide_version'>,
  options: {
    allowedDocSlugs?: ReadonlySet<string>;
    corpusManifest?: ReadonlyArray<Pick<CuratedDocEntry, 'docSlug'>>;
  }
): ReadonlySet<string> {
  if (options.allowedDocSlugs) {
    return options.allowedDocSlugs;
  }
  if (options.corpusManifest) {
    return new Set(options.corpusManifest.map((entry) => entry.docSlug));
  }
  let examCode: string | null = null;
  try {
    examCode = normalizeExamCode(syllabus.exam_code);
  } catch {
    examCode = null;
  }
  const guideVersion = syllabus.exam_guide_version?.trim() ?? '';
  if (examCode && guideVersion && hasExamContract(examCode, guideVersion)) {
    const contract = getExamContract(examCode, guideVersion);
    return new Set([
      ...contract.corpusManifest.map((entry) => entry.docSlug),
      contract.guide.docSlug,
    ]);
  }
  if (examCode === 'ccar-f') {
    return new Set(CURATED_CORPUS_MANIFEST.map((entry) => entry.docSlug));
  }
  return new Set<string>();
}

/**
 * Checks that every Lesson of a full Course has exactly three checked facts (or for copied
 * Shared Lessons with `fact: { leave_out: true }`, `retained + left_out === 3`), each from a
 * page allowed by the exam's `corpusManifest`/contract (defaulting to `CURATED_CORPUS_MANIFEST`
 * only for `ccar-f`) or, without a passage there, with an official URL (or passage-less on
 * copies after Home-guide stripping). Gate 3 checks that the named sections exist in the index.
 *
 * A draft only gets warnings. So does going back to a release from before there were facts, in
 * which no Lesson has any.
 */
export function runLessonFactsCheck(
  loaded: Pick<LoadedContentRelease, 'lessons' | 'syllabus'>,
  options: {
    releaseMode: boolean;
    isActivation: boolean;
    /** Optional explicit allowed doc slugs override. */
    allowedDocSlugs?: ReadonlySet<string>;
    /** Optional exam corpusManifest override for deriving knownPages (#211). */
    corpusManifest?: ReadonlyArray<Pick<CuratedDocEntry, 'docSlug'>>;
  }
): QaFinding[] {
  if (loaded.syllabus.syllabus_scope !== 'full') return [];
  const isFromBeforeFacts =
    options.isActivation &&
    loaded.lessons.every(
      (bundle) => !(bundle.sharedCopy?.effectiveLesson ?? bundle.lesson).checked_facts?.length
    );
  const severity = options.releaseMode && !isFromBeforeFacts ? 'blocker' : 'warning';
  const knownPages = resolveKnownPagesForLessonFacts(loaded.syllabus, options);

  return loaded.lessons.flatMap((bundle) => {
    const lesson = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
    const leftOutCount = bundle.sharedCopy?.leftOutFactIds.length ?? 0;
    const finding = (code: string, message: string): QaFinding => ({
      code,
      severity,
      category: 'structural_integrity',
      targetType: bundle.sharedCopy ? 'shared_lesson' : 'lesson',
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
    const effectiveTotal = bundle.sharedCopy ? facts.length + leftOutCount : facts.length;
    return effectiveTotal === FACTS_PER_LESSON
      ? unknownSources
      : [
          finding(
            'LESSON_FACTS_NOT_THREE',
            bundle.sharedCopy && leftOutCount > 0
              ? `must have ${FACTS_PER_LESSON} total checked_facts including leave_out (found ${facts.length} retained + ${leftOutCount} left_out = ${effectiveTotal})`
              : `must have exactly ${FACTS_PER_LESSON} checked_facts (found ${facts.length})`
          ),
          ...unknownSources,
        ];
  });
}
