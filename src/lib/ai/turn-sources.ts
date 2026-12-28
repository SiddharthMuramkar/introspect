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
import type { LoadedTutorSessionContext } from '@/lib/lesson/session-service';

/** A Step source with its [n] in this conversation. */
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
  /** Whether those give their full text. Content without Step sources keeps the short excerpts. */
  hasFullPrefix: boolean;
  /** Numbers of the question the Learner looks at in a Debrief. */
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

/**
 * The sources the Tutor has for one message. In a Lesson these are the Step's own, from the active
 * release, also when the Lesson itself is finished and stays on an older one. Without stored ones,
 * and in a Debrief, they are the citations that the session was opened with.
 */
export async function resolveTurnSources(input: {
  lessonContext: LoadedTutorSessionContext | null;
  debriefContext: LoadedDebriefSessionContext | null;
  citations: CitationRecord[];
  activeRelease: ActiveReleasePairDTO | null;
  beatIndex: number;
  lessonView: LessonViewMode;
  quizQuestionIndex: number;
  fencedTurn: TurnFenceSpec;
}): Promise<TurnSources> {
  const { lessonContext, debriefContext, activeRelease } = input;
  const beatId = lessonContext ? sourceBeatId(lessonContext, input) : undefined;
  const sessionId = (lessonContext ?? debriefContext)?.session.id;
  const [stored, rows] = await Promise.all([
    lessonContext && activeRelease && beatId
      ? getStepSources(await getDbPool(), {
          contentReleaseId: activeRelease.contentReleaseId,
          pineconeNamespace: activeRelease.pineconeNamespace,
          lessonId: lessonContext.lesson.lessonId,
          beatId,
        })
      : [],
    sessionId ? listCitationRows(sessionId) : [],
  ]);

  if (lessonContext && stored.length > 0) {
    try {
      const numbered = await numberStepSources({
        sessionId: lessonContext.session.id,
        rows,
        sources: stored,
        shownContent: [
          ...lessonContext.messages.map((row) => row.message),
          ...lessonContext.surfaces,
        ],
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
