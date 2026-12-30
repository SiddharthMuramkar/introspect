import type { UIMessage } from 'ai';
import type { ActiveFixRoundDTO } from '@/lib/assessments/types';
import type { TutorUsage } from '@/lib/limits/tutor-usage';

export type LessonPhase =
  | 'intro'
  | 'simulation'
  | 'concept_check'
  | 'debrief'
  | 'complete';

export type WidgetKind =
  | 'config_inspector'
  | 'architecture_diagram'
  | 'simulation_lab'
  | 'scenario_walkthrough'
  | 'concept_check'
  | 'request_lab'
  | 'what_if_lab'
  | 'debrief_summary';

export type SurfacePlacement = 'stage' | 'inline';

export type SimulationArchetype =
  | 'agentic_loop'
  | 'hook_lifecycle'
  | 'tool_choice_router'
  | 'context_compaction'
  | 'validation_retry';

export type ArchitectureLayout = 'dag_lr' | 'dag_tb' | 'sequence';

export type ConceptCheckKind = 'single_choice' | 'multi_select' | 'spot_the_bug';

export type ConfigFileFormat =
  | 'claude_md'
  | 'rules_md'
  | 'mcp_json'
  | 'claude_json'
  | 'settings_json'
  | 'hooks_json'
  | 'review_md'
  | 'tool_schema_json';

export type ConfigDiagnosticSeverity = 'error' | 'warning' | 'info';

export interface ConfigDiagnostic {
  fileId: string;
  path: string;
  format: ConfigFileFormat;
  line: number;
  column?: number;
  severity: ConfigDiagnosticSeverity;
  code: string;
  message: string;
  suggestion?: string;
  stepNumber?: number;
}

export interface ConfigDiffLine {
  type: 'equal' | 'added' | 'removed';
  line: string;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

export interface ConfigFileDiff {
  fileId: string;
  path: string;
  hasChanges: boolean;
  addedCount: number;
  removedCount: number;
  hunks: ConfigDiffLine[];
  unifiedDiff: string;
}

export interface ConfigValidationResult {
  submissionId?: string;
  valid: boolean;
  passed: boolean;
  summary: string;
  diagnostics: ConfigDiagnostic[];
  otherStepDiagnostics?: ConfigDiagnostic[];
  highlightLines: Record<string, number[]>;
  referenceDiff: ConfigFileDiff[];
  beatId?: string;
  stepNumber?: number;
  isAuditOnly?: boolean;
  otherStepNumbers?: number[];
  checkedFiles?: Record<string, string>;
  checkedAt: string;
  validatedAt: string;
}

export type ScenarioRiskLevel = 'low' | 'medium' | 'high';

export interface ScenarioChoiceOutcome {
  choiceId: string;
  label: string;
  summary?: string;
  consequence: string;
  consequenceMarkdown: string;
  tradeoffNote?: string;
  riskLevel?: ScenarioRiskLevel;
  citations?: Array<string | number>;
  isSelected: boolean;
  displayLetter?: string;
}

export interface ScenarioHistoryEntry {
  stageId: string;
  stageTitle: string;
  beatId?: string;
  choiceId: string;
  choiceLabel: string;
  consequence: string;
  consequenceMarkdown: string;
  tradeoffNote?: string;
  riskLevel?: ScenarioRiskLevel;
  citations?: Array<string | number>;
  choiceOutcomes?: ScenarioChoiceOutcome[];
  nextStageId: string | null;
  committedAt: string;
  submissionId: string;
}

export interface ScenarioCommitResult {
  submissionId: string;
  stageId: string;
  stageTitle: string;
  choiceId: string;
  choiceLabel: string;
  consequence: string;
  consequenceMarkdown: string;
  tradeoffNote?: string;
  riskLevel?: ScenarioRiskLevel;
  citations?: Array<string | number>;
  choiceOutcomes?: ScenarioChoiceOutcome[];
  nextStageId: string | null;
  currentStageId: string;
  completed: boolean;
  history: ScenarioHistoryEntry[];
  committedHistory: ScenarioHistoryEntry[];
  committedAt: string;
}

export type RpcFn =
  | 'validateConfig'
  | 'stepSimulation'
  | 'commitScenarioStage'
  | 'checkConceptAnswer'
  | 'runRequestLab'
  | 'runWhatIfLab';

export interface CitationRecord {
  index: number;
  chunkId: string;
  contentSha256?: string;
  docSlug: string;
  sectionKey: string;
  docTitle: string;
  headingPath: string;
  citationUrl: string;
  scopeStatus: string;
  excerpt: string;
  corpusVersion?: string;
  /** `step_source`: the Tutor's source for a Step. The page lists only the other two. */
  sourceStage: 'preload' | 'search_docs' | 'step_source';
  /** Marks in replies for which the source card starts at the fact instead of at `excerpt`. */
  markExcerpts?: Array<{ mark: string; excerpt: string }>;
}

export type TurnStatus =
  | 'running'
  | 'completed'
  | 'stopped'
  | 'incomplete_length'
  | 'incomplete_empty'
  | 'failed';

export type StoredMessageStatus = 'stopped';

export type LessonProgressStatus = 'not_started' | 'in_progress' | 'completed';

export type LessonViewMode = 'step' | 'quiz' | 'complete';

export interface LessonQuizQuestionMetaDTO {
  questionIndex: number;
  assetId: string;
  surfaceId: string;
  coversBeatId: string;
  coversBeatIndex: number;
  coversStepTitle: string;
}

export interface LessonNextStepDTO {
  kind: 'next_lesson' | 'topic_test' | 'course_home';
  href: string;
  label: string;
  title: string;
  lessonId?: string;
  formId?: string;
}

export interface TeachingBeatLearnerTextDTO {
  title: string;
  explain: string;
  tryIt: string;
  opener: string;
  starters: string[];
}

export interface TeachingBeatDTO {
  beatIndex: number;
  beatId: string;
  title: string;
  targetConcept: string;
  examTraps: string[];
  checkGoal: string;
  assetIds: string[];
  learner?: TeachingBeatLearnerTextDTO;
}

export interface LessonProgressDTO {
  learnerId: string;
  lessonId: string;
  status: LessonProgressStatus;
  currentBeatIndex: number;
  totalBeats: number;
  completedBeats: number[];
  completedAt: string | null;
  updatedAt: string;
  lastQuizCorrectCount?: number | null;
  lastQuizTotalCount?: number | null;
  lastQuizMissedBeats?: number[];
  quizRetakeInProgress?: boolean;
}

export interface TurnSummaryDTO {
  id: string;
  sessionId: string;
  logicalTurnId: string;
  generation: number;
  status: TurnStatus;
  finishReason: string | null;
  inputTokens: number | null;
  completionTokens: number | null;
  cachedTokens: number | null;
  resolvedNamespace: string | null;
  submissionId: string | null;
  showAnotherWay?: boolean;
  userMessage?: UIMessage | null;
  partialAssistantText?: string | null;
  anchorSeq?: number | null;
  hasVisibleOutput?: boolean;
  beatIndex?: number | null;
  beatId?: string | null;
  lessonView?: LessonViewMode | null;
  leaseExpiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface DataTurnStatusPayload {
  turnId: string;
  logicalTurnId: string;
  generation: number;
  status: TurnStatus;
  finishReason: string | null;
  canRetry: boolean;
  inputTokens: number | null;
  completionTokens: number | null;
  cachedTokens: number | null;
  compacted: boolean;
  compactionVersion: number;
  resolvedNamespace: string;
  stepCount: number;
  ttftMs?: number | null;
  durationMs?: number | null;
  guestTutorMessagesUsed?: number;
}

export interface CompactionSummary {
  version: number;
  compactedUpToSeq: number;
  learnerGoals: string[];
  misconceptions: string[];
  coveredConcepts: string[];
  nextMove: string;
  beatProgress: {
    currentBeatIndex: number;
    totalBeats: number;
    completedBeats: number[];
  };
  updatedAt: string;
}

export interface SurfaceSummaryDTO {
  surfaceId: string;
  placement: SurfacePlacement;
  widgetKind: WidgetKind;
  title: string;
  revision: number;
  isActiveStageTab: boolean;
  displayOrder: number;
}

export interface PersistedSurfaceDTO {
  surfaceId: string;
  placement: SurfacePlacement;
  widgetKind: WidgetKind;
  catalogId: string;
  title: string;
  revision: number;
  isActiveStageTab?: boolean;
  displayOrder?: number;
  assetId?: string | null;
  authoredContentSha256?: string | null;
  beatIndex?: number | null;
  beatId?: string | null;
  state?: Record<string, unknown>;
  /** Compact canonical A2UI v1.0 createSurface message (never contains server_secrets) */
  createSurfaceMessage: Record<string, unknown>;
}

export interface StepWidgetLoadErrorDTO {
  assetId: string;
  beatIndex: number;
  message: string;
}

export interface SimulationConfigDraft {
  requireIdentityGate: boolean;
  refundThresholdUsd: number;
  preToolUseAction: 'deny_and_escalate' | 'allow_warn' | 'prompt_only';
  postToolUseNormalize: boolean;
  handoffFields: {
    customerId: boolean;
    rootCause: boolean;
    refundAmount: boolean;
    recommendedAction: boolean;
  };
  learnerNotes: string;
}

export interface SimulationTraceStep {
  stepIndex: number;
  phase: 'customer_request' | 'identity_check' | 'post_tool_use' | 'pre_tool_use' | 'escalation_handoff';
  toolName: string;
  hookEvent: 'none' | 'PreToolUse' | 'PostToolUse';
  decision: 'allow' | 'deny' | 'normalize' | 'escalate' | 'policy_violation';
  payloadSummary: string;
  detail: string;
  passed: boolean;
}

export interface SimulationRunResult {
  passed: boolean;
  score: number;
  maxScore: number;
  policyVerdict: string;
  steps: SimulationTraceStep[];
  handoffComplete: boolean;
  failedChecks: string[];
  runCount: number;
  lastSubmissionId: string;
  executedAt: string;
  checkedConfig?: Omit<SimulationConfigDraft, 'learnerNotes'>;
}

export interface SimulationMachineEventOption {
  id: string;
  label: string;
  kind: 'normal' | 'branch' | 'fault';
  description: string;
}

export interface SimulationMachineTraceEntry {
  stepIndex: number;
  fromState: string;
  event: string;
  toState: string;
  outcome:
    | 'allow'
    | 'deny'
    | 'normalize'
    | 'escalate'
    | 'retry'
    | 'tool_error'
    | 'check_error'
    | 'over_budget'
    | 'compact'
    | 'complete'
    | 'safety_limit'
    | 'api_error'
    | 'bad_result'
    | 'violation';
  summary: string;
  detail: string;
  passed: boolean;
  timestamp: string;
}

export interface SimulationMachineState {
  archetype: SimulationArchetype;
  tableVersion: string;
  currentState: string;
  currentStateLabel: string;
  isTerminal: boolean;
  stepCount: number;
  availableEvents: SimulationMachineEventOption[];
  variables: Record<string, unknown>;
  verdict: string;
  passed: boolean;
  trace: SimulationMachineTraceEntry[];
  lastSubmissionId: string | null;
}

export interface ConceptCheckOption {
  id: string;
  label: string;
  detail?: string;
}

export interface ConceptCheckFirstAttempt {
  submissionId: string;
  checkKind: ConceptCheckKind;
  selectedOptionId: string;
  selectedOptionIds: string[];
  isCorrect: false;
  feedback: string;
  attemptNumber: 1;
  maxAttempts: 2;
  attemptsRemaining: 1;
  excludedFromMastery: true;
  scoredAt: string;
}

export interface ConceptCheckGradingResult {
  submissionId: string;
  checkKind?: ConceptCheckKind;
  selectedOptionId: string;
  selectedOptionIds?: string[];
  isCorrect: boolean;
  correctOptionId: string;
  correctOptionIds?: string[];
  rationale: string;
  perOptionRationales?: Record<string, string>;
  citationIndices: number[];
  excludedFromMastery?: true;
  attemptNumber?: number;
  revealedAnswer?: boolean;
  scoredAt: string;
}

export type ConceptCheckRpcResult =
  | ConceptCheckGradingResult
  | ConceptCheckFirstAttempt;

export interface SurfaceProjection {
  surfaceId: string;
  widgetKind: WidgetKind;
  placement: SurfacePlacement;
  revision: number;
  summary: Record<string, unknown>;
}

export interface WidgetActionEvent {
  name: string;
  surfaceId: string;
  sourceComponentId: string;
  submissionId: string;
  context: Record<string, unknown>;
}

export interface TelemetryEntry {
  id?: number;
  eventType: string;
  turnId?: string | null;
  modelId?: string | null;
  ttfcMs?: number | null;
  ttfpMs?: number | null;
  totalMs?: number | null;
  serverOverheadMs?: number | null;
  pineconeMs?: number | null;
  rpcMs?: number | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  cachedTokens?: number | null;
  prefixCacheRatio?: number | null;
  widgetValid?: boolean | null;
  widgetRetried?: boolean | null;
  fallbackUsed?: boolean | null;
  traceresponse?: string | null;
  region?: string | null;
  meta?: Record<string, unknown> | null;
  createdAt?: string;
}

export interface SessionStateResponse {
  sessionId: string;
  lessonId: string;
  lessonTitle: string;
  lessonLearnerTitle?: string | null;
  topicId?: string;
  topicTitle?: string;
  lessonPositionInTopic?: number;
  topicLessonCount?: number;
  learnerId: string;
  workosUserId: string;
  userEmail: string | null;
  isGuest?: boolean;
  guestTutorMessagesUsed?: number;
  guestTutorMessageLimit?: number;
  /** Signed-in Learners only. */
  tutorUsage?: TutorUsage;
  phase: LessonPhase;
  activeTurnId: string | null;
  messages: UIMessage[];
  surfaces: PersistedSurfaceDTO[];
  citations: CitationRecord[];
  /**
   * Decoupled address-exam Step sources (`lesson_step_sources`, with allowed preload fallback)
   * populated ONLY for non-home Shared Lesson copies (`addressExamId !== homeExamId`).
   * Omitted on Home Lessons (including `ccar-f`) so existing `citations`-backed behavior stays identical.
   */
  stepSources?: CitationRecord[];
  telemetry?: TelemetryEntry[];
  preloadPineconeMs?: number;
  preloadPending?: boolean;
  region: string;
  /** Production pinned-release Lesson fields (populated for tutor_sessions rows) */
  pinnedContentReleaseId?: string;
  pinnedCorpusNamespace?: string;
  activeContentReleaseId?: string | null;
  activeCorpusNamespace?: string | null;
  lessonSummary?: string;
  learningGoal?: string;
  taskStatementIds?: string[];
  beats?: TeachingBeatDTO[];
  progress?: LessonProgressDTO;
  compactionVersion?: number;
  latestIncompleteTurn?: TurnSummaryDTO | null;
  runningTurn?: TurnSummaryDTO | null;
  unfinishedTurns?: TurnSummaryDTO[];
  messageSeqs?: Record<string, number>;
  messageStatuses?: Record<string, StoredMessageStatus>;
  widgetErrors?: StepWidgetLoadErrorDTO[];
  lessonView?: LessonViewMode;
  quizQuestionIndex?: number;
  quizQuestions?: LessonQuizQuestionMetaDTO[];
  nextStep?: LessonNextStepDTO | null;
  activeFixRound?: ActiveFixRoundDTO | null;
}

export interface LearnerDraftDTO {
  id: string;
  learnerId: string;
  draftKey: string;
  payload: Record<string, unknown>;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface RpcRequest {
  sessionId: string;
  surfaceId: string;
  submissionId: string;
  fn: RpcFn;
  args: Record<string, unknown>;
}

export interface RpcResponse {
  ok: true;
  idempotentReplay: boolean;
  rpcMs: number;
  revision: number;
  submissionId?: string;
  surfaceId?: string;
  fn?: RpcFn;
  logicalTurnId?: string | null;
  result:
    | SimulationRunResult
    | SimulationMachineState
    | ConceptCheckGradingResult
    | ConceptCheckFirstAttempt
    | ConfigValidationResult
    | ScenarioCommitResult
    | Record<string, unknown>;
  surface: PersistedSurfaceDTO;
}

export interface SurfaceStatePatchRequest {
  sessionId: string;
  expectedRevision: number;
  expectedAuthoredContentSha256?: string | null;
  patch?: Record<string, unknown>;
  draftPatch?: Record<string, unknown>;
  baseState?: Record<string, unknown>;
  activeStageTab?: boolean;
}

export interface SurfaceStatePatchResponse {
  ok: boolean;
  conflict?: boolean;
  error?: 'revision_conflict';
  surfaceId?: string;
  revision: number;
  currentRevision?: number;
  currentState?: Record<string, unknown>;
  state?: Record<string, unknown>;
  surface: PersistedSurfaceDTO;
}

export interface TutorRequestBody {
  sessionId: string;
  messages: UIMessage[];
  logicalTurnId?: string;
  retry?: boolean;
  showAnotherWay?: boolean;
  beatIndex?: number;
  beatId?: string;
  lessonView?: LessonViewMode;
  quizQuestionIndex?: number;
  submissionId?: string;
  widgetEvent?: WidgetActionEvent;
  /** "Go over your mistakes": position of the question on the focused card, from 0. */
  focusItemPosition?: number;
  surfaceProjections?: SurfaceProjection[];
  /** Test-only fault injection hook: 'retry_then_succeed' | 'force_fallback' */
  injectWidgetFault?: 'retry_then_succeed' | 'force_fallback';
}

export interface DataA2uiPayload {
  surfaceId: string;
  placement: SurfacePlacement;
  widgetKind: WidgetKind;
  title: string;
  revision: number;
  beatIndex?: number | null;
  beatId?: string | null;
  messages: Array<Record<string, unknown>>;
}

export interface DataCitationPayload {
  citations: CitationRecord[];
}

export interface DataWidgetFallbackPayload {
  surfaceId?: string;
  widgetKind: WidgetKind;
  reason: string;
  retriesAttempted: number;
  canRetry: boolean;
}

export interface DataNewViewPayload {
  surfaceId: string;
  beatIndex: number;
  beatId: string | null;
}

/** The focused card moves from one question of the test to another. Positions count from 0. */
export interface DataQuestionFocusPayload {
  from: number;
  to: number;
}

export interface DataTelemetryPayload extends TelemetryEntry {
  phase: LessonPhase;
  turnId: string;
}

export type TutorDataParts = {
  a2ui: DataA2uiPayload;
  citation: DataCitationPayload;
  telemetry: DataTelemetryPayload;
  'widget-fallback': DataWidgetFallbackPayload;
  'new-view': DataNewViewPayload;
  'question-focus': DataQuestionFocusPayload;
  'turn-status': DataTurnStatusPayload;
};

export type TutorUIMessage = UIMessage<unknown, TutorDataParts>;
