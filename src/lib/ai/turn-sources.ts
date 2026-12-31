import {
  getExamContract,
  hasExamContract,
  listRegisteredExamContracts,
  listRegisteredGuideDocSlugs,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import { normalizeExamCode } from '@/lib/content/exam-registry';
import {
  isAllowedIndexedCorpusUrl,
  type PolicyExamContractLike,
  type PolicyManifestEntry,
} from '@/lib/content/exam-url-policy';
import type { ActiveReleasePairDTO } from '@/lib/content/projections';
import {
  getStepSources,
  type SourcePassagePart,
  type StepSource,
} from '@/lib/content/step-sources';
import type { CitationRecord, LessonViewMode } from '@/lib/contracts';
import { getDbPool } from '@/lib/db/pool';
import {
  TurnFencedError,
  listCitationRows,
  numberStepSources,
  passagesOf,
  type TurnFenceSpec,
} from '@/lib/db/tutor-sessions';
import type { LoadedDebriefSessionContext } from '@/lib/debrief';
import type { DebriefPreloadedItemDTO } from '@/lib/debrief/types';
import type { GuideUrlGateEnv } from '@/lib/lesson/official-urls';
import type { LoadedTutorSessionContext } from '@/lib/lesson/session-service';

export interface TurnCitationFilterOptions {
  /** Active exam code for Part 2 allowed-documents filtering (#211, #212). */
  examCode: string;
  /** Optional guide version for contract lookup (defaults to the exam's registered guideVersion). */
  guideVersion?: string;
  /** Optional explicit ExamContract override. */
  contract?:
    | (PolicyExamContractLike & {
        readonly allowedDocSlugs?: readonly string[];
        readonly guide?: { readonly docSlug: string; readonly url?: string };
      })
    | null;
  /** Optional explicit corpus manifest override for Part 2 Indexed-corpus URL checks. */
  manifest?: ReadonlyArray<PolicyManifestEntry>;
  /** Optional explicit allowed docSlug allowlist (overrides contract/manifest docSlugs). */
  allowedDocSlugs?: ReadonlySet<string>;
  /** Optional env override for deterministic testing of the `demo-f` test-only guide URL gate. */
  env?: GuideUrlGateEnv;
}

function defaultGuideVersionForCitationFilter(examCode: string): string | null {
  if (examCode === 'ccar-f') return '1.2';
  if (examCode === 'demo-f') return '1.0';
  const match = listRegisteredExamContracts().find((c) => c.examCode === examCode);
  return match?.guideVersion ?? null;
}

/**
 * Evaluates whether a citation or Step source belongs to the active exam's Part 2 allowed
 * documents (#211, #212). Used across `resolveTurnSources`, streaming `source-mark-filter`,
 * `search_docs`, Debrief hydration, and widget citation checks without mutating Neon rows.
 */
export function isCitationAllowedForTurn(
  citation: Pick<CitationRecord, 'citationUrl' | 'docSlug' | 'sectionKey'>,
  filter: TurnCitationFilterOptions
): boolean {
  const normalizedExam = normalizeExamCode(filter.examCode);
  const effectiveContract =
    filter.contract !== undefined
      ? filter.contract
      : (() => {
          const version =
            filter.guideVersion?.trim() || defaultGuideVersionForCitationFilter(normalizedExam);
          if (version && hasExamContract(normalizedExam, version)) {
            return getExamContract(normalizedExam, version);
          }
          return null;
        })();

  const docSlug = citation.docSlug.trim();
  const sectionDocSlug = citation.sectionKey.trim().split('#')[0];
  const ownGuideSlug = effectiveContract?.guide?.docSlug ?? null;

  // Reject any other exam's exam guide by registered slug or `exam-guide/<other>` prefix.
  const registeredGuides = listRegisteredGuideDocSlugs(
    effectiveContract && 'guide' in effectiveContract && effectiveContract.guide
      ? (effectiveContract as ExamContract)
      : null
  );
  for (const guideSlug of registeredGuides) {
    if (guideSlug !== ownGuideSlug && (docSlug === guideSlug || sectionDocSlug === guideSlug)) {
      return false;
    }
  }
  const isOtherExamGuideSlug = (slug: string): boolean => {
    if (!slug.startsWith('exam-guide/')) return false;
    if (ownGuideSlug !== null && slug === ownGuideSlug) return false;
    return slug !== `exam-guide/${normalizedExam}` && !slug.startsWith(`exam-guide/${normalizedExam}-`);
  };
  if (isOtherExamGuideSlug(docSlug) || isOtherExamGuideSlug(sectionDocSlug)) {
    return false;
  }

  // Enforce allowed doc slugs when known from explicit override, manifest, or contract.
  const allowedSlugs: ReadonlySet<string> | null =
    filter.allowedDocSlugs !== undefined
      ? filter.allowedDocSlugs
      : filter.manifest !== undefined
        ? new Set(filter.manifest.filter((e) => !e.linkOnly).map((e) => e.docSlug))
        : effectiveContract?.allowedDocSlugs !== undefined
          ? new Set(effectiveContract.allowedDocSlugs)
          : effectiveContract?.corpusManifest !== undefined
            ? new Set(
                effectiveContract.corpusManifest
                  .filter((e) => !e.linkOnly)
                  .map((e) => e.docSlug)
              )
            : null;

  if (allowedSlugs !== null) {
    if (!docSlug) return false;
    if (!allowedSlugs.has(docSlug) && !(ownGuideSlug !== null && docSlug === ownGuideSlug)) {
      return false;
    }
  }

  return isAllowedIndexedCorpusUrl(citation.citationUrl, normalizedExam, {
    guideVersion: filter.guideVersion ?? effectiveContract?.guideVersion,
    contract: effectiveContract,
    manifest: filter.manifest,
    docSlug: docSlug || undefined,
    env: filter.env,
  });
}

/** Filters citations in memory against the active exam's Part 2 allowed-documents policy (#212). */
export function filterCitationsForTurn<
  T extends Pick<CitationRecord, 'citationUrl' | 'docSlug' | 'sectionKey'>,
>(citations: readonly T[], filter: TurnCitationFilterOptions): T[] {
  return citations.filter((citation) => isCitationAllowedForTurn(citation, filter));
}

/** Restricts a `CitationPassages` map to only indices present in `allowedCitations`. */
export function filterPassagesByAllowedCitations(
  passages: CitationPassages,
  allowedCitations: readonly Pick<CitationRecord, 'index'>[]
): CitationPassages {
  const allowedIndices = new Set(allowedCitations.map((c) => c.index));
  const next = new Map<number, readonly SourcePassagePart[]>();
  for (const [index, parts] of passages.entries()) {
    if (allowedIndices.has(index)) {
      next.set(index, parts);
    }
  }
  return next;
}

/** A source of the Step, or of the question the Learner looks at, with its [n]. */
export interface NumberedStepSource {
  index: number;
  source: StepSource;
}

/** Full passage text by [n]. Server only: `CitationRecord` goes to the browser, this doesn't. */
export type CitationPassages = ReadonlyMap<number, readonly SourcePassagePart[]>;

export interface TurnSources {
  /** Every number of the conversation at the start of the turn. */
  citations: CitationRecord[];
  /** Numbers the browser doesn't have yet, or has with another passage. */
  changedCitations: CitationRecord[];
  /** For the part of the prompt that is the same for every Step. */
  prefixCitations: CitationRecord[];
  /** Whether those give their full text. A Lesson without Step sources keeps the short excerpts. */
  hasFullPrefix: boolean;
  /** Numbers of the question the Learner looks at in a Debrief. These are the last to go. */
  focusedIndices: ReadonlySet<number>;
  /** For the end of the prompt. `createSourceBudget` decides how many of them fit. */
  stepSources: NumberedStepSource[];
  /** Found by earlier searches. */
  searchCitations: CitationRecord[];
  passages: CitationPassages;
}

/** The Step whose sources fit what the Learner has on screen. */
function sourceBeatId(
  context: LoadedTutorSessionContext,
  input: { beatIndex: number; lessonView: LessonViewMode; quizQuestionIndex: number }
): string | undefined {
  if (input.lessonView === 'quiz') {
    const question = context.quizQuestions[input.quizQuestionIndex];
    if (question) return question.coversBeatId;
  }
  // On the page after the quiz, the browser asks as if it was still on the Step it left. Moving to
  // a Step changes the saved view, or at least the Step that is asked from.
  const isAfterQuiz =
    input.lessonView === 'complete' ||
    (input.lessonView === 'step' &&
      context.session.lessonView === 'complete' &&
      context.progress.currentBeatIndex === input.beatIndex);
  return isAfterQuiz ? context.beats.at(-1)?.beatId : context.beats[input.beatIndex]?.beatId;
}

/** The numbers of the sources that a question of the attempt names. */
function questionIndices(
  item: DebriefPreloadedItemDTO | null,
  citations: readonly CitationRecord[]
): Set<number> {
  const matching = (item?.sourceRefs ?? []).flatMap(({ refType, refValue }) => {
    const ofSection = citations.filter((c) => c.sectionKey === refValue);
    if (refType === 'section_key' && ofSection.length > 0) return ofSection;
    const docSlug = refValue.split('#')[0];
    return citations.filter((c) => c.docSlug === docSlug);
  });
  return new Set(matching.map((c) => c.index));
}

/** A Debrief goes over mistakes with the full text of the sources that its questions name. */
function debriefSources(
  debriefContext: LoadedDebriefSessionContext,
  citations: CitationRecord[],
  passages: CitationPassages
): TurnSources {
  const focusedIndices = questionIndices(debriefContext.focusedItem, citations);
  const later = citations.filter((c) => c.sourceStage === 'search_docs');
  // Loaded when the Learner opened a question that the Debrief didn't start with.
  const ofQuestion = later.filter((c) => focusedIndices.has(c.index) && passages.has(c.index));
  return {
    citations,
    changedCitations: [],
    prefixCitations: citations.filter((c) => c.sourceStage === 'preload'),
    hasFullPrefix: true,
    focusedIndices,
    stepSources: ofQuestion.map((citation, i) => ({
      index: citation.index,
      source: {
        rank: i + 1,
        origin: 'docs' as const,
        sectionKey: citation.sectionKey,
        docSlug: citation.docSlug,
        docTitle: citation.docTitle,
        headingPath: citation.headingPath,
        citationUrl: citation.citationUrl,
        scopeStatus: citation.scopeStatus,
        corpusVersion: citation.corpusVersion ?? 'pinned',
        closestChunkId: citation.chunkId,
        parts: [...passages.get(citation.index)!],
      },
    })),
    searchCitations: later.filter((c) => !ofQuestion.includes(c)),
    passages,
  };
}

/**
 * The sources the Tutor has for one message. In a Lesson these are the Step's own, from the active
 * release, also when the Lesson itself is finished and stays on an older one. Without stored ones,
 * they are the citations that the session was opened with.
 */
export async function resolveTurnSources(input: {
  lessonContext: LoadedTutorSessionContext | null;
  debriefContext: LoadedDebriefSessionContext | null;
  recallContext?: {
    sessionId: string;
    lessonId: string;
    beatId: string;
    shownContent: readonly unknown[];
  } | null;
  citations: CitationRecord[];
  activeRelease: ActiveReleasePairDTO | null;
  beatIndex: number;
  lessonView: LessonViewMode;
  quizQuestionIndex: number;
  fencedTurn: TurnFenceSpec;
  /**
   * Optional active exam code for Part 2 allowed-documents filtering (#211, #212).
   * Pass on mixed-exam turns, non-home turns, non-`ccar-f` turns, and Debriefs so disallowed
   * citations never enter active-turn sources while persisted Neon rows stay untouched.
   */
  examCode?: string;
  /** Optional full Part 2 citation filter options (takes precedence over `examCode`). */
  citationFilter?: TurnCitationFilterOptions | null;
}): Promise<TurnSources> {
  const { lessonContext, debriefContext, recallContext = null, activeRelease } = input;
  const activeFilter: TurnCitationFilterOptions | null =
    input.citationFilter !== undefined
      ? input.citationFilter
      : input.examCode
        ? { examCode: input.examCode }
        : null;
  const beatId = lessonContext
    ? sourceBeatId(lessonContext, input)
    : recallContext?.beatId;
  const lessonIdForSources = lessonContext?.lesson.lessonId ?? recallContext?.lessonId;
  const sessionId =
    (lessonContext ?? debriefContext)?.session.id ?? recallContext?.sessionId;
  const [stored, rows] = await Promise.all([
    lessonIdForSources && activeRelease && beatId
      ? getStepSources(await getDbPool(), {
          contentReleaseId: activeRelease.contentReleaseId,
          pineconeNamespace: activeRelease.pineconeNamespace,
          lessonId: lessonIdForSources,
          beatId,
        })
      : [],
    sessionId ? listCitationRows(sessionId) : [],
  ]);

  const allowedStored = activeFilter ? filterCitationsForTurn(stored, activeFilter) : stored;

  if ((lessonContext || recallContext) && sessionId && allowedStored.length > 0) {
    try {
      // Pass ALL persisted Neon `rows` so prior-exam `[n]` rows stay intact for chat popovers;
      // filter only the active turn's returned citations, changedCitations, and passages.
      const numbered = await numberStepSources({
        sessionId,
        rows,
        sources: allowedStored,
        shownContent: lessonContext
          ? [
              ...lessonContext.messages.map((row) => row.message),
              ...lessonContext.surfaces,
            ]
          : [...(recallContext?.shownContent ?? [])],
        fencedTurn: input.fencedTurn,
      });
      const ofStep = new Set(numbered.indices);
      const citations = activeFilter
        ? filterCitationsForTurn(numbered.allCitations, activeFilter)
        : numbered.allCitations;
      const changedCitations = activeFilter
        ? filterCitationsForTurn(numbered.changedCitations, activeFilter)
        : numbered.changedCitations;
      const passages = activeFilter
        ? filterPassagesByAllowedCitations(numbered.passages, citations)
        : numbered.passages;
      return {
        citations,
        changedCitations,
        prefixCitations: [],
        hasFullPrefix: false,
        focusedIndices: new Set(),
        stepSources: allowedStored.map((source, i) => ({ index: numbered.indices[i], source })),
        searchCitations: citations.filter(
          (c) => c.sourceStage === 'search_docs' && !ofStep.has(c.index)
        ),
        passages,
      };
    } catch (err) {
      // A stopped turn is ended by the check right before the model call.
      if (!(err instanceof TurnFencedError)) throw err;
    }
  }

  const fallbackCitations = activeFilter
    ? filterCitationsForTurn(input.citations, activeFilter)
    : input.citations;
  const fallbackPassages = activeFilter
    ? filterPassagesByAllowedCitations(passagesOf(rows), fallbackCitations)
    : passagesOf(rows);

  if (debriefContext) return debriefSources(debriefContext, fallbackCitations, fallbackPassages);

  return {
    citations: fallbackCitations,
    changedCitations: [],
    prefixCitations: fallbackCitations.filter((c) => c.sourceStage === 'preload'),
    hasFullPrefix: false,
    focusedIndices: new Set(),
    stepSources: [],
    searchCitations: fallbackCitations.filter((c) => c.sourceStage === 'search_docs'),
    passages: fallbackPassages,
  };
}
