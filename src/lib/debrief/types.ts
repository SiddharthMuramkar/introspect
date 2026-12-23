import type { Tool, UIMessage } from 'ai';
import type {
  ActiveAssessmentAttemptSummary,
  AssessmentFormKind,
  AttemptResultsDTO,
  DisplayLetter,
  ResultsItemDTO,
  TaskStatementBreakdownRowDTO,
  TopicBreakdownRowDTO,
} from '@/lib/assessments/types';
import type {
  CitationRecord,
  PersistedSurfaceDTO,
  TurnSummaryDTO,
} from '@/lib/contracts';
import type { ActiveReleasePairDTO } from '@/lib/content/projections';
import type { StoredMessageRow, TutorSessionRow } from '@/lib/db/tutor-sessions';
import type { OutOfScopeRuleSummary } from '@/lib/lesson/session-service';
import type { AttemptMasteryDeltaDTO } from '@/lib/mastery/types';

export const DEBRIEF_SUMMARY_SURFACE_ID = 'stage_debrief_summary' as const;

export const DEBRIEF_UNGRADED_DRILLS_NOTE =
  'Ungraded Drills — excluded from Mastery' as const;

export const DEBRIEF_SERVER_BUILT_NOTICE =
  'Assembled deterministically on the server from your submitted attempt — never AI-generated.' as const;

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
  selectedDisplayLetter: DisplayLetter | null;
  correctDisplayLetter: DisplayLetter;
  isCorrect: boolean;
  isUnanswered: boolean;
  flagged: boolean;
  stemPreview: string;
}

export interface DebriefRecommendedLessonDTO {
  lessonId: string;
  topicId: string;
  title: string;
  href: string;
  isLab: boolean;
  reason: string;
}

/**
 * 100% server-built DebriefSummary DTO assembled deterministically from frozen Neon
 * `attempt_outcomes` + `attempt_outcome_items` + pinned `lessons` rows.
 * NEVER LLM-generated and NEVER exposed as a Tutor creation tool.
 */
export interface DebriefSummaryDTO {
  attemptId: string;
  formId: string;
  formKind: AssessmentFormKind;
  formTitle: string;
  topicId: string | null;
  topicTitle: string | null;
  pinnedContentReleaseId: string;
  status: 'submitted' | 'expired';
  submittedAt: string | null;
  gradedAt: string;
  overallScore: DebriefOverallScoreDTO;
  masteryDelta: AttemptMasteryDeltaDTO;
  topicBreakdown: TopicBreakdownRowDTO[];
  taskStatementBreakdown: TaskStatementBreakdownRowDTO[];
  itemChips: DebriefSummaryItemChipDTO[];
  recommendedLessons: DebriefRecommendedLessonDTO[];
  resultsUrl: string;
  topicUrl: string | null;
  ungradedDrillsNote: string;
  serverBuiltNotice: string;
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
  selectedOptionId: string | null;
  selectedDisplayLetter: DisplayLetter | null;
  correctOptionId: string;
  correctDisplayLetter: DisplayLetter;
  isCorrect: boolean;
  isUnanswered: boolean;
  flagged: boolean;
  stemMarkdown: string;
  options: ResultsItemDTO['options'];
  explanationSummary: string;
  sourceRefs: ResultsItemDTO['sourceRefs'];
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
  createdAt: string;
  updatedAt: string;
}

export interface DebriefSessionApiResponse {
  session: DebriefSessionMetaDTO;
  debriefSummary: DebriefSummaryDTO;
  surfaces: PersistedSurfaceDTO[];
  messages: UIMessage[];
  citations: CitationRecord[];
  focusItemPosition: number | null;
  focusedItem: DebriefPreloadedItemDTO | null;
  activeAssessmentLock: ActiveAssessmentAttemptSummary | null;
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
  results: AttemptResultsDTO;
  debriefSummary: DebriefSummaryDTO;
  preloadedItems: DebriefPreloadedItemDTO[];
  triageSummaryLines: string[];
  focusItemPosition: number | null;
  focusedItem: DebriefPreloadedItemDTO | null;
  messages: StoredMessageRow[];
  surfaces: PersistedSurfaceDTO[];
  citations: CitationRecord[];
  activeReleasePair: ActiveReleasePairDTO | null;
  outOfScopeRules: OutOfScopeRuleSummary[];
  runningTurn: TurnSummaryDTO | null;
  latestIncompleteTurn: TurnSummaryDTO | null;
  preloadPineconeMs?: number;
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
  }) => {
    items: DebriefPreloadedItemDTO[];
    triageSummaryLines: string[];
  };
  /**
   * Optional additional read-only server tools registered ONLY for this formKind
   * (e.g. #36's attempt-scoped `load_attempt_item` and `load_scenario_misses`).
   */
  buildExtraTools?: (context: LoadedDebriefSessionContext) => Record<string, Tool>;
}
