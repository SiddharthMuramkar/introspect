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
import type { LoadedTutorSessionContext } from '@/lib/lesson/session-service';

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
}): Promise<TurnSources> {
  const { lessonContext, debriefContext, recallContext = null, activeRelease } = input;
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

  if ((lessonContext || recallContext) && sessionId && stored.length > 0) {
    try {
      const numbered = await numberStepSources({
        sessionId,
        rows,
        sources: stored,
        shownContent: lessonContext
          ? [
              ...lessonContext.messages.map((row) => row.message),
              ...lessonContext.surfaces,
            ]
          : [...(recallContext?.shownContent ?? [])],
        fencedTurn: input.fencedTurn,
      });
      const ofStep = new Set(numbered.indices);
      return {
        citations: numbered.allCitations,
        changedCitations: numbered.changedCitations,
        prefixCitations: [],
        hasFullPrefix: false,
        focusedIndices: new Set(),
        stepSources: stored.map((source, i) => ({ index: numbered.indices[i], source })),
        searchCitations: numbered.allCitations.filter(
          (c) => c.sourceStage === 'search_docs' && !ofStep.has(c.index)
        ),
        passages: numbered.passages,
      };
    } catch (err) {
      // A stopped turn is ended by the check right before the model call.
      if (!(err instanceof TurnFencedError)) throw err;
    }
  }

  if (debriefContext) return debriefSources(debriefContext, input.citations, passagesOf(rows));

  return {
    citations: input.citations,
    changedCitations: [],
    prefixCitations: input.citations.filter((c) => c.sourceStage === 'preload'),
    hasFullPrefix: false,
    focusedIndices: new Set(),
    stepSources: [],
    searchCitations: input.citations.filter((c) => c.sourceStage === 'search_docs'),
    passages: passagesOf(rows),
  };
}
