import type { UIMessage } from 'ai';

export const LESSON_ID = 'topic-1-3-lesson-3' as const;
export const LESSON_TITLE =
  'Topic 1.3 · Lesson 3: [Ex 1 A2UI Lab] Multi-Tool Support Agent w/ Hooks & Escalation' as const;

export type LessonPhase =
  | 'intro'
  | 'simulation'
  | 'concept_check'
  | 'debrief'
  | 'complete';

export type WidgetKind =
  | 'simulation_lab'
  | 'concept_check'
  | 'config_inspector'
  | 'architecture_diagram';

export type SurfacePlacement = 'stage' | 'inline';

export interface CitationRecord {
  index: number;
  chunkId: string;
  docSlug: string;
  sectionKey: string;
  docTitle: string;
  headingPath: string;
  citationUrl: string;
  scopeStatus: string;
  excerpt: string;
  sourceStage: 'preload' | 'search_docs';
}

export interface PersistedSurfaceDTO {
  surfaceId: string;
  placement: SurfacePlacement;
  widgetKind: WidgetKind;
  catalogId: string;
  title: string;
  revision: number;
  /** Compact canonical A2UI v1.0 createSurface message (never contains server_secrets) */
  createSurfaceMessage: Record<string, unknown>;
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
}

export interface ConceptCheckOption {
  id: string;
  label: string;
  detail?: string;
}

export interface ConceptCheckGradingResult {
  submissionId: string;
  selectedOptionId: string;
  isCorrect: boolean;
  correctOptionId: string;
  rationale: string;
  citationIndices: number[];
  scoredAt: string;
}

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
  learnerId: string;
  workosUserId: string;
  userEmail: string | null;
  phase: LessonPhase;
  activeTurnId: string | null;
  messages: UIMessage[];
  surfaces: PersistedSurfaceDTO[];
  citations: CitationRecord[];
  telemetry: TelemetryEntry[];
  preloadPineconeMs?: number;
  region: string;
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
  fn: 'stepSimulation' | 'checkConceptAnswer';
  args: Record<string, unknown>;
}

export interface RpcResponse {
  ok: true;
  idempotentReplay: boolean;
  rpcMs: number;
  revision: number;
  result: SimulationRunResult | ConceptCheckGradingResult;
  surface: PersistedSurfaceDTO;
}

export interface SurfaceStatePatchRequest {
  sessionId: string;
  expectedRevision: number;
  draftPatch: Record<string, unknown>;
}

export interface SurfaceStatePatchResponse {
  ok: boolean;
  conflict?: boolean;
  revision: number;
  surface: PersistedSurfaceDTO;
}

export interface TutorRequestBody {
  sessionId: string;
  messages: UIMessage[];
  submissionId?: string;
  widgetEvent?: WidgetActionEvent;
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

export interface DataTelemetryPayload extends TelemetryEntry {
  phase: LessonPhase;
  turnId: string;
}

export type TutorDataParts = {
  a2ui: DataA2uiPayload;
  citation: DataCitationPayload;
  telemetry: DataTelemetryPayload;
  'widget-fallback': DataWidgetFallbackPayload;
};

export type TutorUIMessage = UIMessage<unknown, TutorDataParts>;
