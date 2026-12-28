import type { ActiveReleasePairDTO } from '@/lib/content/projections';
import type { SourcePassagePart, StepSource } from '@/lib/content/step-sources';
import type { CitationRecord, LessonViewMode } from '@/lib/contracts';
import type { TurnFenceSpec } from '@/lib/db/tutor-sessions';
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
  /** For the part of the prompt that is the same for every Step. */
  prefixCitations: CitationRecord[];
  /** For the end of the prompt. */
  stepSources: NumberedStepSource[];
  /** Found by earlier searches. */
  searchCitations: CitationRecord[];
  passages: CitationPassages;
}

/**
 * The sources the Tutor has for one message. Today these are the session's own citations; #154
 * adds the Step's sources from `getStepSources` and the full text.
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
  return {
    citations: input.citations,
    prefixCitations: input.citations,
    stepSources: [],
    searchCitations: input.citations.filter((c) => c.sourceStage === 'search_docs'),
    passages: new Map(),
  };
}
