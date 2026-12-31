import type { Tool, UIMessage } from 'ai';
import type { SourceBudget } from '@/lib/ai/source-budget';
import type { CitationPassages } from '@/lib/ai/turn-sources';
import type {
  ActiveAssessmentAttemptSummary,
  AssessmentFormKind,
  AttemptResultsDTO,
  AttemptScenarioDTO,
  DisplayLetter,
  ResultsItemDTO,
  ResultsTeachingStepDTO,
  TaskStatementBreakdownRowDTO,
  TopicBreakdownRowDTO,
} from '@/lib/assessments/types';
import type {
  CitationRecord,
  PersistedSurfaceDTO,
  StoredMessageStatus,
  TurnSummaryDTO,
} from '@/lib/contracts';
import type { ActiveReleasePairDTO } from '@/lib/content/projections';
import type { ExamCode } from '@/lib/content/exam-registry';
import type { StoredMessageRow, TurnFenceSpec, TutorSessionRow } from '@/lib/db/tutor-sessions';
import type { OutOfScopeRuleSummary } from '@/lib/lesson/session-service';
import type { AttemptMasteryDeltaDTO } from '@/lib/mastery/types';
import type {
  MockAttemptKind,
  MockDomainBreakdownRowDTO,
  MockResultMetadataDTO,
} from '@/lib/mocks/types';

export const DEBRIEF_SUMMARY_SURFACE_ID = 'stage_debrief_summary' as const;

export const DEBRIEF_UNGRADED_DRILLS_NOTE =
  'Extra practice — does not change your progress' as const;

export const MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE =
  'Extra practice — does not change your progress or review suggestions' as const;

export const DEBRIEF_SERVER_BUILT_NOTICE =
  'Built from your submitted attempt.' as const;

export function formatPerfectScoreTriageLine(
  results: Pick<AttemptResultsDTO, 'correctCount' | 'totalItems'>
): string {
  return `Perfect score (${results.correctCount}/${results.totalItems}, 100%). Learner opened Debrief for verification, flagged-question check, or one harder challenge.`;
}

export interface DebriefOverallScoreDTO {
  accuracyPct: number;
  correctCount: number;
  totalItems: number;
  missedCount: number;
  unansweredCount: number;
  flaggedCount: number;
  elapsedSeconds: number;
  isPerfectScore: boolean;
}

/**
 * Compact per-item quick-jump chip included inside the server-built DebriefSummary widget.
 * Intentionally omits any keys matching A2UI secret-redaction names (e.g. rationale,
 * correctOptionId, explanationSummary) so `assertZeroSecretsSerialized` stays airtight.
 */
export interface DebriefSummaryItemChipDTO {
  itemPosition: number;
  questionNumber: number;
  itemId: string;
  primaryTaskStatementId: string;
  primaryTaskStatementTitle?: string | null;
  pickCount?: 2 | 3 | null;
  selectedDisplayLetter: DisplayLetter | null;
  selectedDisplayLetters?: DisplayLetter[];
  correctDisplayLetter: DisplayLetter;
  correctDisplayLetters?: DisplayLetter[];
  isCorrect: boolean;
  isUnanswered: boolean;
  flagged: boolean;
  stemPreview: string;
  scenarioId?: string | null;
  scenarioNumber?: number | null;
  teachingSteps?: ResultsTeachingStepDTO[];
}

export interface DebriefMockGapClusterTaskStatementDTO {
  taskStatementId: string;
  title: string;
  learnerLabel?: string | null;
  domainId: string;
  domainCode: string;
  topicId: string | null;
  topicHref: string | null;
  correct: number;
  total: number;
  missed: number;
  accuracyPct: number;
}

export interface DebriefMockGapClusterDTO {
  label: string;
  summary: string;
  primaryDomainId: string;
  primaryDomainCode: string;
  primaryDomainTitle: string;
  missedInCluster: number;
  totalInCluster: number;
  taskStatements: DebriefMockGapClusterTaskStatementDTO[];
  itemPositions: number[];
}

export interface DebriefMockScenarioOverviewDTO {
  scenarioId: string;
  scenarioNumber: number;
  title: string;
  archetype: string;
  correct: number;
  total: number;
  missed: number;
  accuracyPct: number;
}

export interface DebriefMockReviewSuggestionDTO {
  taskStatementId: string;
  title: string;
  learnerLabel?: string | null;
  topicId: string;
  topicTitle: string;
  topicHref: string | null;
  domainId: string;
  correct: number;
  total: number;
  accuracyPct: number;
  action: 'raised' | 'refreshed' | 'cleared';
}

/**
 * Compact sanitized Mock Exam triage summary embedded inside the server-built
 * `DebriefSummary` widget payload. Strictly omits all forbidden secret keys and
 * `@a2ui/web_core` JSON-Pointer `path` keys.
 */
export interface DebriefMockSummaryDTO {
  stableFormId: string;
  attemptKind: MockAttemptKind;
  isFirstAttempt: boolean;
  isPractice: boolean;
  autoSubmittedOnExpiry: boolean;
  timeLimitMinutes?: number | null;
  domainBreakdown: MockDomainBreakdownRowDTO[];
  scenarioBreakdown: DebriefMockScenarioOverviewDTO[];
  reviewSuggestionsRaised: DebriefMockReviewSuggestionDTO[];
  reviewSuggestionsCleared: DebriefMockReviewSuggestionDTO[];
  topGapCluster: DebriefMockGapClusterDTO | null;
  preloadedItemPositions: number[];
  lazyLoadAvailableCount: number;
}

export interface DebriefFocusedScenarioDTO extends AttemptScenarioDTO {
  scenarioNumber: number;
}

export interface DebriefRecommendedLessonDTO {
  lessonId: string;
  topicId: string;
  title: string;
  href: string;
  isLab: boolean;
  reason: string;
}

export interface DebriefRecommendedStepDTO {
  lessonId: string;
  lessonTitle: string;
  beatId: string;
  beatIndex: number;
  stepNumber: number;
  stepTitle: string;
  href: string;
  questionNumbers: number[];
}

/**
 * 100% server-built DebriefSummary DTO assembled deterministically from frozen Neon
 * `attempt_outcomes` + `attempt_outcome_items` + pinned `lessons` rows.
 * NEVER LLM-generated and NEVER exposed as a Tutor creation tool.
 */
export interface DebriefSummaryDTO {
  attemptId: string;
  examId?: ExamCode;
  formId: string;
  formKind: AssessmentFormKind;
  formTitle: string;
  topicId: string | null;
  topicTitle: string | null;
  pinnedContentReleaseId: string;
  status: 'submitted' | 'expired';
  isPractice?: boolean;
  submittedAt: string | null;
  gradedAt: string;
  overallScore: DebriefOverallScoreDTO;
  masteryDelta: AttemptMasteryDeltaDTO;
  topicBreakdown: TopicBreakdownRowDTO[];
  taskStatementBreakdown: TaskStatementBreakdownRowDTO[];
  itemChips: DebriefSummaryItemChipDTO[];
  recommendedLessons: DebriefRecommendedLessonDTO[];
  /** Deduplicated Lesson steps teaching missed/blank questions on this attempt. */
  recommendedSteps?: DebriefRecommendedStepDTO[];
  resultsUrl: string;
  topicUrl: string | null;
  ungradedDrillsNote: string;
  serverBuiltNotice: string;
  /** Present for Mock Exam Debriefs (`formKind === 'mock_exam'`); null/absent for Topic Tests. */
  mockSummary?: DebriefMockSummaryDTO | null;
}

/**
 * Full pinned item revision detail (from frozen `attempt_outcome_items`) exposed for the
 * focused item banner in UI and for the Debrief Tutor prompt context.
 */
export interface DebriefPreloadedItemDTO {
  itemPosition: number;
  questionNumber: number;
  itemId: string;
  itemRevisionId: string;
  slotId: string | null;
  domainId: string;
  topicId: string | null;
  primaryTaskStatementId: string;
  primaryTaskStatementTitle?: string | null;
  scenarioId?: string | null;
  scenarioNumber?: number | null;
  scenarioTitle?: string | null;
  scenarioArchetype?: string | null;
  pickCount?: 2 | 3 | null;
  selectedOptionId: string | null;
  selectedOptionIds?: string[] | null;
  selectedDisplayLetter: DisplayLetter | null;
  selectedDisplayLetters?: DisplayLetter[];
  correctOptionId: string;
  correctOptionIds?: string[] | null;
  correctDisplayLetter: DisplayLetter;
  correctDisplayLetters?: DisplayLetter[];
  isCorrect: boolean;
  isUnanswered: boolean;
  flagged: boolean;
  stemMarkdown: string;
  options: ResultsItemDTO['options'];
  explanationSummary: string;
  sourceRefs: ResultsItemDTO['sourceRefs'];
  teachingSteps?: ResultsTeachingStepDTO[];
}

export function toDebriefPreloadedItem(
  item: ResultsItemDTO,
  scenarioInfo?: {
    scenarioId: string | null;
    scenarioNumber: number | null;
    scenarioTitle: string | null;
    scenarioArchetype: string | null;
  },
  options?: {
    primaryTaskStatementTitle?: string | null;
  }
): DebriefPreloadedItemDTO {
  const rawSkillTitle =
    options?.primaryTaskStatementTitle ?? item.primaryTaskStatementTitle ?? null;
  const cleanSkillTitle =
    typeof rawSkillTitle === 'string' && rawSkillTitle.trim().length > 0
      ? rawSkillTitle.trim()
      : null;
  const pickCount = item.pickCount ?? null;
  const selectedOptionIds = item.selectedOptionIds ?? null;
  const correctOptionIds = item.correctOptionIds ?? null;
  const selectedDisplayLetters =
    item.selectedDisplayLetters !== undefined
      ? [...item.selectedDisplayLetters]
      : item.selectedDisplayLetter
        ? [item.selectedDisplayLetter]
        : [];
  const correctDisplayLetters =
    item.correctDisplayLetters !== undefined
      ? [...item.correctDisplayLetters]
      : [item.correctDisplayLetter];

  return {
    itemPosition: item.itemPosition,
    questionNumber: item.itemPosition + 1,
    itemId: item.itemId,
    itemRevisionId: item.itemRevisionId,
    slotId: item.slotId,
    domainId: item.domainId,
    topicId: item.topicId,
    primaryTaskStatementId: item.primaryTaskStatementId,
    ...(cleanSkillTitle ? { primaryTaskStatementTitle: cleanSkillTitle } : {}),
    ...(scenarioInfo
      ? {
          scenarioId: scenarioInfo.scenarioId,
          scenarioNumber: scenarioInfo.scenarioNumber,
          scenarioTitle: scenarioInfo.scenarioTitle,
          scenarioArchetype: scenarioInfo.scenarioArchetype,
        }
      : {}),
    pickCount,
    selectedOptionId: item.selectedOptionId,
    selectedOptionIds,
    selectedDisplayLetter: item.selectedDisplayLetter,
    selectedDisplayLetters,
    correctOptionId: item.correctOptionId,
    correctOptionIds,
    correctDisplayLetter: item.correctDisplayLetter,
    correctDisplayLetters,
    isCorrect: item.isCorrect,
    isUnanswered: item.isUnanswered,
    flagged: item.flagged,
    stemMarkdown: item.stemMarkdown,
    options: item.options,
    explanationSummary: item.explanationSummary,
    sourceRefs: item.sourceRefs,
    ...(item.teachingSteps && item.teachingSteps.length > 0
      ? { teachingSteps: item.teachingSteps }
      : {}),
  };
}

export interface DebriefSessionMetaDTO {
  id: string;
  sessionId: string;
  learnerId: string;
  sessionKind: 'debrief';
  attemptId: string;
  formId: string;
  formKind: AssessmentFormKind;
  pinnedContentReleaseId: string;
  pinnedCorpusNamespace: string;
  activeContentReleaseId: string | null;
  activeCorpusNamespace: string | null;
  compactionVersion: number;
  preloadedAt: string | null;
  isNew: boolean;
  runningTurn: TurnSummaryDTO | null;
  latestIncompleteTurn: TurnSummaryDTO | null;
  unfinishedTurns?: TurnSummaryDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface DebriefSessionApiResponse {
  session: DebriefSessionMetaDTO;
  debriefSummary: DebriefSummaryDTO;
  surfaces: PersistedSurfaceDTO[];
  messages: UIMessage[];
  messageSeqs?: Record<string, number>;
  messageStatuses?: Record<string, StoredMessageStatus>;
  citations: CitationRecord[];
  focusItemPosition: number | null;
  focusedItem: DebriefPreloadedItemDTO | null;
  focusedScenario?: DebriefFocusedScenarioDTO | null;
  activeAssessmentLock: ActiveAssessmentAttemptSummary | null;
  preloadPending?: boolean;
}

export interface DebriefPreloadSelection {
  /** Missed (and flagged/triage) items frozen into the immutable Debrief system prompt. */
  preloadedItems: DebriefPreloadedItemDTO[];
  /** Compact triage notes (primarily used by #36 Mock Exam Debriefs). */
  triageSummaryLines: string[];
  /** Official Pinecone chunks preloaded for verified [n] citations. */
  pineconeMs?: number;
}

export interface LoadedDebriefSessionContext {
  session: TutorSessionRow;
  isNew: boolean;
  examCode?: ExamCode;
  results: AttemptResultsDTO;
  mockMeta: MockResultMetadataDTO | null;
  debriefSummary: DebriefSummaryDTO;
  preloadedItems: DebriefPreloadedItemDTO[];
  triageSummaryLines: string[];
  /** In a Tutor turn: the question the message means. Otherwise the one on the card. */
  focusItemPosition: number | null;
  /** The question on the focused card, or null when no card is on screen. */
  cardPosition: number | null;
  focusedItem: DebriefPreloadedItemDTO | null;
  focusedScenario: DebriefFocusedScenarioDTO | null;
  messages: StoredMessageRow[];
  surfaces: PersistedSurfaceDTO[];
  citations: CitationRecord[];
  activeReleasePair: ActiveReleasePairDTO | null;
  outOfScopeRules: OutOfScopeRuleSummary[];
  runningTurn: TurnSummaryDTO | null;
  latestIncompleteTurn: TurnSummaryDTO | null;
  unfinishedTurns: TurnSummaryDTO[];
  preloadPineconeMs?: number;
  preloadPending?: boolean;
}

export interface DebriefExtraToolHooks {
  resolvedNamespace?: string;
  resolvedCorpusVersion?: string;
  abortSignal?: AbortSignal;
  /** Citation writes are refused by the database once this turn is stopped or superseded. */
  fencedTurn?: TurnFenceSpec;
  /** Called when a write was refused, so the engine can abort the turn. */
  onTurnFenced?: () => void;
  onCitationsUpdated?: (citations: CitationRecord[], passages: CitationPassages) => void;
  /** Makes room for official text in the message. Without it, a loader gives no official text. */
  admitSources?: SourceBudget['admit'];
}

/**
 * Clean extension seam for Ticket #36 (Mock Exam Debrief triage & attempt-scoped lazy loaders).
 * Allows plugging in custom preload selection and read-only attempt-scoped tools without
 * rewriting Ticket #34's Topic Test Debrief engine.
 */
export interface DebriefStrategy {
  formKind: AssessmentFormKind;
  selectPreloadedItems: (params: {
    results: AttemptResultsDTO;
    focusItemPosition: number | null;
    mockMeta?: MockResultMetadataDTO | null;
    timeLimitMinutes?: number | null;
    examCode?: ExamCode;
  }) => {
    items: DebriefPreloadedItemDTO[];
    triageSummaryLines: string[];
  };
  /**
   * Optional additional read-only server tools registered ONLY for this formKind
   * (e.g. #36's attempt-scoped `load_attempt_item` and `load_scenario_misses`).
   */
  buildExtraTools?: (
    context: LoadedDebriefSessionContext,
    hooks?: DebriefExtraToolHooks
  ) => Record<string, Tool>;
}
