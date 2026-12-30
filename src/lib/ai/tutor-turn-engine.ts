import crypto from 'node:crypto';
import {
  InvalidToolInputError,
  asSchema,
  convertToModelMessages,
  createUIMessageStream,
  streamText,
  toUIMessageStream,
  tool,
  type ModelMessage,
  type StepResult,
  type Tool,
  type UIMessage,
  type UIMessageChunk,
} from 'ai';
import { z } from 'zod';
import {
  makeInlineSurfaceId,
  makeStageSurfaceId,
} from '@/lib/a2ui/ccaf-catalog-shared';
import {
  SecretLeakError,
  assertZeroSecretsSerialized,
  createSseRedactionState,
  createStreamingSecretFilter,
  redactSecretsDeep,
  registerTurnSecrets,
  sanitizeSseChunkForClient,
  scrubSecretText,
} from '@/lib/a2ui/redaction';
import {
  applyAllowlistedPatch,
  compileArchitectureDiagramSurface,
  compileConceptCheckSurface,
  compileConfigInspectorSurface,
  compileScenarioWalkthroughSurface,
  compileSimulationLabSurface,
  extractSurfaceState,
  partitionTutorPatchFields,
  validateA2uiMessages,
} from '@/lib/a2ui/server-compiler';
import {
  ExtraWidgetStepCapReachedError,
  getProductionSurfaceInternal,
  listProductionSurfaces,
  patchProductionSurfaceByTutorFenced,
  upsertProductionSurface,
  type ProductionSurfaceRowInternal,
} from '@/lib/a2ui/surface-store';
import { loadLessonFacts, loadLessonGuideDifferences } from '@/lib/content/lesson-facts';
import type { ExamContract } from '@/lib/content/exam-contracts';
import { examOfId, normalizeExamCode, type ExamCode } from '@/lib/content/exam-registry';
import { activeReleaseForExam, type ExamContext } from '@/lib/content/exam-visibility';
import {
  getActiveReleasePair,
  getCourseOutline,
  getReleaseOutOfScopeRules,
  getReleasePairMetadata,
  type ActiveReleasePairDTO,
} from '@/lib/content/projections';
import type {
  CitationRecord,
  DataA2uiPayload,
  DataNewViewPayload,
  DataTurnStatusPayload,
  DataWidgetFallbackPayload,
  PersistedSurfaceDTO,
  SimulationArchetype,
  SurfaceProjection,
  TutorRequestBody,
  TutorUIMessage,
  TurnStatus,
  TurnSummaryDTO,
  WidgetKind,
} from '@/lib/contracts';
import { getDbPool } from '@/lib/db/pool';
import {
  finalizeTutorTurnFenced,
  getTutorSessionForLearner,
  hasCommittedUserMessageForLogicalTurn,
  listTutorSessionCitations,
  listTutorSessionMessages,
  saveRunningTurnProgressFenced,
  startRunningTurnTracking,
  upsertTutorSessionCitations,
  type StoredMessageRow,
  type TutorSessionRow,
} from '@/lib/db/tutor-sessions';
import {
  getRecallQuestionContextForTutor,
  type RecallTutorContext,
} from '@/lib/recall/service';
import { saveMarkExcerpt } from '@/lib/db/mark-excerpts';
import {
  getDebriefStrategy,
  loadDebriefSessionById,
  type LoadedDebriefSessionContext,
} from '@/lib/debrief';
import { cardAfterReply, cardBeforeReply, questionFocusPart } from '@/lib/debrief/card-focus';
import { MAX_TASK_STATEMENT_FILTER_LENGTH } from '@/lib/pinecone/client';
import { PRODUCT_AREAS } from '@/lib/pinecone/corpus-manifest';
import {
  createTutorProseUrlFilter,
  isAllowedOfficialUrl,
} from '@/lib/lesson/citations';
import {
  DEFAULT_SIMULATION_CONFIG,
  HOOK_LIFECYCLE_EXAM_DOMAIN as LESSON_EXAM_DOMAIN,
  isSimulationArchetype,
  resolveActiveSimulationMachine,
  usesPerStepSimulationRuns,
} from '@/lib/a2ui/simulations';
import { extractLessonQuizAssetIds } from '@/lib/lesson/quiz';
import {
  startOrResumeLessonSession,
} from '@/lib/lesson/session-service';
import { compileAuthoredWidgetAsset } from '@/lib/lesson/step-widgets';
import { buildPineconeDegradationPayload } from '@/lib/limits/degradation';
import {
  evaluateDependencyOutageAlert,
  triggerAnswerDisclosureAlert,
} from '@/lib/telemetry/alerts';
import { recordOperationalTelemetry } from '@/lib/telemetry/logger';
import {
  normalizeRedactedErrorClass,
  scrubTelemetryString,
} from '@/lib/telemetry/redaction';
import {
  getServerClock,
  isTestAdaptersEnabled,
  searchOfficialDocs,
} from '@/lib/testing/adapters';
import {
  FINAL_RESPONSE_CLOSING_INSTRUCTION,
  LESSON_FINAL_RESPONSE_CLOSING_INSTRUCTION,
  MAX_EXTRA_WIDGETS_PER_STEP,
  SHOW_ANOTHER_WAY_INTRO_CLOSING_INSTRUCTION,
  SHOW_ANOTHER_WAY_WORDS_ONLY_CLOSING_INSTRUCTION,
  buildNewViewIntroClosingInstruction,
  buildShowAnotherWayDirective,
  buildSimulationLabToolDescription,
} from './another-way';
import {
  loadActiveReleaseSimulatorAssets,
  openableSimulators,
  readAllowedSimulatorsForBeat,
  simulatorForStep,
  type SimulatorAsset,
  type SimulatorStep,
} from './another-way-simulators';
import { extractWrongFirstTry } from './prompt/first-try-block';
import { WIDGET_MAX_DEFAULT_HEIGHT_PX } from '@/lib/widget-heights/check';
import {
  NewViewRefusedError,
  assertNewViewMayBeShown,
  checkTutorAnnotationScope,
  type ViewProblem,
} from './view-checks';
import {
  checkViewText,
  describeFinishedView,
  introductionToShowForViews,
  type FinishedView,
  type OpenQuestion,
} from './view-controls';
import { HEIGHT_MARGIN_PX, estimateSimulationOpeningHeight } from './view-height';
import {
  buildSafeWordsOnlyFallback,
  promisesUnopenedView,
  stripRawToolMarkupAndWidgetJson,
} from './view-prose-guard';
import { withoutRightChoices } from './view-right-choice';
import { tagMeaningLines } from './view-tags';
import {
  buildCompactedPromptContext,
  buildDebriefCompactedPromptContext,
  buildDebriefImmutableSystemPrompt,
  buildLessonImmutableSystemPrompt,
  detectMixedExamChat,
  estimateModelInputTokens,
  estimateTokens,
  extractPlainTextFromMessage,
  sanitizeMessageForPersistence,
  wrapUntrustedLearnerTextForPrompt,
  type CompactedPromptResult,
} from './compaction';
import {
  LITHOSAI_TOOL_CHOICE,
  TUTOR_APPLICATION_DEADLINE_MS,
  TUTOR_MAX_COMPLETION_TOKENS,
  TUTOR_MAX_INPUT_TOKENS,
  TUTOR_MAX_STEPS,
  createLithosChatModel,
  getActiveTutorTurnContext,
  getLithosProviderOptions,
  getLiveEstimatedTokens,
  resolveTutorTurnPolicy,
  type TutorTurnKind,
} from './lithosai';
import {
  createTutorProseFilter,
  runInOrder,
  type TutorProseFilter,
  type TutorProseFilterContext,
} from './prose-filters';
import {
  OPEN_QUESTION_REFUSAL,
  createOpenQuestionFilter,
  notesGiveOpenAnswerAway,
} from './open-question-filter';
import {
  PLAIN_PRACTICE_INTRO,
  SHOWN_TEXT_GIVES_ANSWER_AWAY_ERROR,
  createPracticeIntro,
  createToolCallWatch,
  mayBringPractice,
  practiceQuestion,
  shownTextGivesAnswerAway,
  type PracticeQuestion,
} from './practice-intro';
import {
  resolveOfficialSkillTitle,
  resolvePromptExamMeta,
  type PromptExamInput,
} from './prompt/exam-prompt-meta';
import { buildRecallSystemPrompt } from './prompt/recall-prompt';
import {
  QUESTION_SOURCES_LABEL,
  joinPassage,
  searchedSource,
  stepSourcesLines,
} from './prompt/sources-block';
import {
  onlyChecksOnScreen,
  questionOfSurface,
  resolveQuestionOnScreen,
  withOpenedCheck,
  type QuestionOnScreen,
} from './question-on-screen';
import { createSourceBudget, foundPassages } from './source-budget';
import { createSourceMarkFilter, createSourceMarkLog } from './source-mark-filter';
import {
  repairTutorToolCall,
  resolveConceptCheckFallbackTaskStatement,
} from './tool-call-repair';
import {
  filterCitationsForTurn,
  filterPassagesByAllowedCitations,
  isCitationAllowedForTurn,
  resolveTurnSources,
  type CitationPassages,
  type TurnCitationFilterOptions,
} from './turn-sources';

const RESERVED_FINAL_RESPONSE_TOKENS = 2_048;
const MIN_TOOL_STEP_COMPLETION_TOKENS = 256;
const RESERVED_DEBRIEF_LOADER_INPUT_TOKENS = 3_072;
const RESERVED_SEARCH_RESULT_INPUT_TOKENS = 1_024;
const RESERVED_WIDGET_RESULT_INPUT_TOKENS = 384;
const MAX_SEARCH_SYMBOL_LENGTH = 80;
const MAX_CONFIG_ANNOTATION_LENGTH = 600;
const MAX_MODEL_SEARCH_HITS = 4;
const MAX_MODEL_SEARCH_SNIPPET = 420;
/** Room of one source before #154: its heading and the first 380 characters. */
const SHORT_SOURCE_CHARS = 640;
const OFFICIAL_SOURCE_BLOCK = /<official_source index="\d+">[^]*?<\/official_source>/g;
const MODEL_INPUT_FRAMING_TOKENS = 384;
const MAX_DEBRIEF_WIDGETS_PER_TURN = 3;
const STATIC_WIDGET_FALLBACK_REASON =
  'Unable to build interactive widget; continuing in plain explanation.';
const STATIC_STREAM_ERROR_MESSAGE =
  'Tutor stream encountered an unexpected error. Please try again.';

const CREATABLE_TOOL_TO_WIDGET_KIND: Record<string, WidgetKind> = {
  open_config_inspector: 'config_inspector',
  open_architecture_diagram: 'architecture_diagram',
  open_simulation_lab: 'simulation_lab',
  open_scenario_walkthrough: 'scenario_walkthrough',
  open_concept_check: 'concept_check',
};

const LEARNER_DRAFT_PROJECTION_ALLOWLIST = new Set([
  'config',
  'files',
  'draftFiles',
  'notes',
  'learnerNotes',
  'selectedOptionId',
  'selectedOptionIds',
  'selectedChoiceId',
  'activeTab',
  'activeFile',
  'activeFileId',
  'userInput',
  'selectedEventId',
  'labDraft',
]);

const AllowlistedTutorPatchValuesSchema = z
  .object({
    tutorAnnotation: z.string().max(800).optional(),
    diagnostics: z
      .array(
        z.union([
          z.string().max(300),
          z
            .record(z.string(), z.unknown())
            .refine((v) => Buffer.byteLength(JSON.stringify(v), 'utf8') <= 1_024, 'Diagnostic object too large'),
        ])
      )
      .max(12)
      .optional(),
    highlightLines: z
      .union([
        z
          .record(z.string().max(48), z.array(z.number().int().positive()).max(50))
          .refine((v) => Object.keys(v).length <= 12, 'Too many highlightLines files'),
        z.array(z.number().int().positive()).max(50),
      ])
      .optional(),
    referenceDiff: z
      .union([
        z.string().max(4000),
        z
          .record(z.string().max(48), z.string().max(4000))
          .refine((v) => Object.keys(v).length <= 10, 'Too many referenceDiff entries'),
        z
          .array(
            z
              .record(z.string(), z.unknown())
              .refine((v) => Buffer.byteLength(JSON.stringify(v), 'utf8') <= 4_096, 'referenceDiff entry too large')
          )
          .max(10),
      ])
      .optional(),
    citations: z.array(z.number().int().positive()).max(8).optional(),
    hint: z.string().max(500).optional(),
    activeTraceNodeIds: z.array(z.string().max(48)).max(12).optional(),
    activeTraceEdgeIds: z.array(z.string().max(60)).max(16).optional(),
    explanationNote: z.string().max(800).optional(),
    highlightStepIndex: z.number().int().min(0).max(50).nullable().optional(),
    highlightedTopicId: z.string().max(80).nullable().optional(),
  })
  .strict();

class TutorTurnFencedError extends Error {
  readonly code = 'TURN_FENCED';

  constructor(message = 'Tutor turn was stopped, expired, or superseded.') {
    super(message);
    this.name = 'TutorTurnFencedError';
  }
}

function isTurnFencedError(err: unknown): boolean {
  if (err instanceof TutorTurnFencedError) return true;
  return Boolean(
    err &&
      typeof err === 'object' &&
      (err as { code?: unknown }).code === 'TURN_FENCED'
  );
}

async function verifyTurnActiveInDb(
  turnId: string,
  sessionId: string,
  expectedGeneration: number
): Promise<boolean> {
  const pool = await getDbPool();
  const now = getServerClock().now();
  const res = await pool.query<{ ok: number }>(
    `SELECT 1 AS ok
       FROM turns
      WHERE id = $1
        AND session_id = $2
        AND status = 'running'
        AND generation = $3
        AND lease_expires_at > $4
      LIMIT 1`,
    [turnId, sessionId, expectedGeneration, now]
  );
  return res.rows.length > 0;
}
const STATIC_TOOL_TOKEN_ESTIMATE_CACHE = new Map<string, number>();
const STATIC_TOOL_NAMES = new Set([
  'search_docs',
  'show_another_way',
  'open_config_inspector',
  'open_architecture_diagram',
  'open_simulation_lab',
  'open_scenario_walkthrough',
  'patch_widget',
]);

/** Per-exam cache key for static tool token estimates so exam-varying tools never collide (#212). */
export function getStaticToolTokenEstimateCacheKey(
  examCode: ExamCode | string,
  toolName: string
): string {
  return `${normalizeExamCode(examCode)}:${toolName}`;
}

/** Exposes current per-exam cache keys for deterministic unit/integration tests (#212). */
export function getStaticToolTokenEstimateCacheKeys(): string[] {
  return [...STATIC_TOOL_TOKEN_ESTIMATE_CACHE.keys()];
}

/**
 * Exam-aware tool description for `search_docs` (#212):
 * names the active exam (`CCA-F` for `ccar-f`, `<full name> (<blueprint label>)` outside `ccar-f`),
 * active Exam Domains, and skill filter ID format (prefixed outside `ccar-f`).
 */
export function buildSearchDocsToolDescription(exam?: PromptExamInput | null): string {
  const meta = resolvePromptExamMeta(exam ?? { examCode: 'ccar-f' });
  const examLabel = meta.isCcarF ? 'CCA-F' : `${meta.fullName} (${meta.blueprintLabel})`;
  const orderedDomains = [...(meta.contract?.examDomains ?? [])].sort(
    (a, b) => a.displayOrder - b.displayOrder || a.domainId.localeCompare(b.domainId)
  );
  const domainSummary =
    orderedDomains.length > 0
      ? ` Exam Domains: ${orderedDomains.map((d) => `${d.domainId} (${d.title})`).join(', ')}.`
      : '';
  const sampleSkillIds = (meta.contract?.taskStatements ?? [])
    .slice(0, 3)
    .map((ts) => ts.taskStatementId);
  const skillSummary = meta.isCcarF
    ? sampleSkillIds.length > 0
      ? ` Filter by taskStatement using unprefixed IDs (e.g. ${sampleSkillIds.map((id) => `"${id}"`).join(', ')}).`
      : ''
    : sampleSkillIds.length > 0
      ? ` Filter by taskStatement using prefixed skill IDs (e.g. ${sampleSkillIds.map((id) => `"${id}"`).join(', ')}).`
      : ` Filter by taskStatement using prefixed skill IDs (e.g. "${meta.examCode}:1.1").`;
  return `Hybrid search (2-clause dense + BM25 RRF) across the active curated ${examLabel} official documentation corpus.${domainSummary}${skillSummary} Returns passages, each with its [n].`;
}

function buildTurnProseFilter(
  ctx: TutorProseFilterContext,
  citationFilter: TurnCitationFilterOptions | null
): TutorProseFilter {
  if (!citationFilter) {
    return createTutorProseFilter(ctx);
  }
  const filters: TutorProseFilter[] = [
    createStreamingSecretFilter(ctx.redactionState),
    createTutorProseUrlFilter(),
  ];
  if (!ctx.skipOpenQuestionFilter) {
    filters.push(createOpenQuestionFilter(ctx));
  }
  filters.push(
    createSourceMarkFilter({
      ...ctx,
      log: ctx.sourceMarks ?? createSourceMarkLog(),
      citationFilter,
    })
  );
  return runInOrder(filters);
}

/** What the Tutor gets for one number that a search found in this turn. */
interface SearchEvidence {
  handle: string;
  heading: string;
  scopeStatus: string;
  /** The full text that the message doesn't have yet. */
  passage: string;
}

/** Results of a search in an earlier turn, or without their full text. */
function shortSearchEvidence(hits: Array<{
  handle: string;
  headingPath: string;
  scopeStatus: string;
  snippet: string;
}>) {
  return hits.slice(0, MAX_MODEL_SEARCH_HITS).map((hit) => ({
    handle: hit.handle,
    heading: hit.headingPath.slice(0, 140),
    scopeStatus: hit.scopeStatus,
    excerpt: hit.snippet.slice(0, MAX_MODEL_SEARCH_SNIPPET),
  }));
}

function toModelEvidence({ passage, ...evidence }: SearchEvidence) {
  return passage
    ? { ...evidence, passage }
    : { ...evidence, note: 'Its full text is already among the sources in this message.' };
}

/**
 * The input as it would be with sources as short as before #154. The limits of a turn count this,
 * so that full passages, which have their own limit, never cost a tool call or the end of a reply.
 */
function withShortSources(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, item: unknown) => {
      if (key === 'loadedText') return undefined;
      if (typeof item !== 'string') return item;
      if (key === 'passage') return item.slice(0, MAX_MODEL_SEARCH_SNIPPET);
      return item.replace(OFFICIAL_SOURCE_BLOCK, (block) => block.slice(0, SHORT_SOURCE_CHARS));
    })
  );
}

/** Keep the current request and complete tool exchanges when dropping older prompt history. */
function recentTurnMessages(
  initialMessages: readonly ModelMessage[],
  responseMessages: readonly ModelMessage[]
): ModelMessage[][] {
  const latestUser = initialMessages.findLast((message) => message.role === 'user');
  const currentRequest = latestUser ? [latestUser] : [];
  const lastAssistantIndex = responseMessages.findLastIndex((message) => message.role === 'assistant');

  return [
    [...initialMessages, ...responseMessages],
    [...currentRequest, ...responseMessages],
    [...currentRequest, ...responseMessages.slice(Math.max(0, lastAssistantIndex))],
  ];
}

const CREATABLE_WIDGET_TOOL_NAMES = [
  'open_config_inspector',
  'open_architecture_diagram',
  'open_simulation_lab',
  'open_scenario_walkthrough',
  'open_concept_check',
] as const;

const ALL_WIDGET_TOOL_NAMES = [
  ...CREATABLE_WIDGET_TOOL_NAMES,
  'patch_widget',
] as const;

const DEBRIEF_DRILL_WIDGET_TOOL_NAMES = [
  'open_config_inspector',
  'open_architecture_diagram',
  'open_concept_check',
  'patch_widget',
] as const;

/** Null when the message of this turn is saved already. */
function readLearnerText(
  requestBody: TutorRequestBody,
  savedMessage: UIMessage | null | undefined
): string | null {
  const message = extractIncomingUserMessage(requestBody) ?? savedMessage;
  return message ? extractPlainTextFromMessage(message) : null;
}

/** The question a clicked widget names, otherwise the one on the focused card. */
function extractFocusItemPositionFromRequest(requestBody: TutorRequestBody): number | null {
  const ctx = requestBody.widgetEvent?.context ?? {};
  const raw =
    typeof ctx.focusItemPosition === 'number'
      ? ctx.focusItemPosition
      : typeof ctx.itemPosition === 'number'
        ? ctx.itemPosition
        : (requestBody.focusItemPosition ?? null);
  if (raw !== null && Number.isInteger(raw) && raw >= 0) {
    return raw;
  }
  return null;
}

export interface ActiveTurnVisibleSnapshot {
  visibleAssistantText: string;
  hasVisibleOutput: boolean;
  userMessageJson: string | null;
}

interface ActiveTurnEntry {
  controller: AbortController;
  sessionId?: string;
  getVisibleSnapshot?: () => ActiveTurnVisibleSnapshot;
  settledPromise?: Promise<void>;
}

declare global {
  var __introspectActiveTurnControllers: Map<string, ActiveTurnEntry> | undefined;
  var __introspectActiveTurnSettlements: Map<string, Promise<void>> | undefined;
}

function getActiveTurnRegistry(): Map<string, ActiveTurnEntry> {
  if (!globalThis.__introspectActiveTurnControllers) {
    globalThis.__introspectActiveTurnControllers = new Map();
  }
  return globalThis.__introspectActiveTurnControllers;
}

function getActiveTurnSettlements(): Map<string, Promise<void>> {
  if (!globalThis.__introspectActiveTurnSettlements) {
    globalThis.__introspectActiveTurnSettlements = new Map();
  }
  return globalThis.__introspectActiveTurnSettlements;
}

export function registerActiveTurnAbort(
  turnId: string,
  controller: AbortController,
  sessionId?: string
): void {
  const existing = getActiveTurnRegistry().get(turnId);
  getActiveTurnRegistry().set(turnId, {
    ...existing,
    controller,
    ...(sessionId ? { sessionId } : {}),
  });
}

export function attachActiveTurnSnapshotProvider(
  turnId: string,
  getVisibleSnapshot: () => ActiveTurnVisibleSnapshot
): void {
  const existing = getActiveTurnRegistry().get(turnId);
  if (existing) {
    existing.getVisibleSnapshot = getVisibleSnapshot;
  }
}

export function attachActiveTurnSettledPromise(turnId: string, promise: Promise<void>): void {
  const settlements = getActiveTurnSettlements();
  settlements.set(turnId, promise);
  void promise.finally(() => {
    if (settlements.get(turnId) === promise) {
      settlements.delete(turnId);
    }
  });
  const existing = getActiveTurnRegistry().get(turnId);
  if (existing) {
    existing.settledPromise = promise;
  }
}

export function getActiveTurnVisibleSnapshot(
  turnId?: string | null,
  sessionId?: string | null
): ActiveTurnVisibleSnapshot | null {
  const registry = getActiveTurnRegistry();
  let entry = turnId ? registry.get(turnId) : undefined;
  if (!entry && sessionId) {
    for (const candidate of registry.values()) {
      if (candidate.sessionId === sessionId) {
        entry = candidate;
        break;
      }
    }
  }
  if (!entry?.getVisibleSnapshot) return null;
  try {
    return entry.getVisibleSnapshot();
  } catch {
    return null;
  }
}

export async function waitForActiveTurnSettlement(
  turnId: string,
  timeoutMs = 1_500
): Promise<void> {
  const promise =
    getActiveTurnRegistry().get(turnId)?.settledPromise ??
    getActiveTurnSettlements().get(turnId);
  if (!promise) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise.catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function makeAbortError(message: string): Error {
  return new DOMException(message, 'AbortError');
}

export function abortActiveTurnInProcess(turnId: string): boolean {
  const entry = getActiveTurnRegistry().get(turnId);
  if (!entry) return false;
  try {
    entry.controller.abort(makeAbortError('Stopped by learner'));
  } catch {
    // ignore
  }
  getActiveTurnRegistry().delete(turnId);
  return true;
}

export function unregisterActiveTurnAbort(turnId: string): void {
  getActiveTurnRegistry().delete(turnId);
}

function extractIncomingUserMessage(requestBody: TutorRequestBody): UIMessage | null {
  if (!Array.isArray(requestBody.messages) || requestBody.messages.length === 0) {
    return null;
  }
  for (let i = requestBody.messages.length - 1; i >= 0; i--) {
    const candidate = requestBody.messages[i];
    if (candidate && candidate.role === 'user') {
      const sanitized = sanitizeMessageForPersistence(candidate);
      if (!sanitized) return null;
      return {
        ...sanitized,
        id: `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
      };
    }
  }
  return null;
}

export interface RunProductionTutorTurnParams {
  sessionId: string;
  learnerId: string;
  turn: TurnSummaryDTO;
  requestBody: TutorRequestBody;
  abortSignal?: AbortSignal;
  /** Optional pre-registered AbortController created immediately after admitTutorTurn in route.ts. */
  turnAbort?: AbortController;
  requestStartMs: number;
  maxInputTokens?: number;
  deadlineMs?: number;
  /** Server-resolved turn kind controlling reasoning_effort (ADR-0007). */
  turnKind?: TutorTurnKind;
  /** Pre-verified session row from route handler to avoid duplicate DB lookups. */
  existingSession?: TutorSessionRow;
  /** Pre-fetched active release pair from route handler to avoid duplicate DB lookups. */
  activeReleasePair?: ActiveReleasePairDTO | null;
  /** Exam code resolved by the route handler (Lesson, Debrief, and Recall). */
  examCode?: ExamCode;
  /** Verified active ExamContext resolved by the route handler (#206, #212). */
  examContext?: ExamContext;
  /** Open courses for the current viewer (`openExams(viewer)`) for Shared Lesson & exam-naming checks. */
  openExams?: readonly ExamContext[];
  /** Number of open courses sharing the active Lesson (2+ triggers the shared-chat exam-naming sentence). */
  sharedLessonOpenCourseCount?: number;
  /** Optional explicit override for tests simulating a shared chat with 2+ open courses. */
  isSharedChat?: boolean;
  /** Whether the Debrief attempt's Course is currently open to the viewer. */
  isCourseOpen?: boolean;
  /** Open-Course Lesson IDs when `!isCourseOpen` (preserves open Shared Lesson links). */
  openLessonIds?: ReadonlySet<string> | null;
}

/**
 * Executes a single production Tutor turn against a pinned `tutor_sessions` row:
 * - Locked LithosAI Base 1214 / turn-scoped `reasoning_effort` (`"none"` for normal Lesson chat,
 *   `"low"` for "Show me another way" and Debrief/Drill; never `"max"`, ADR-0007) / `tool_choice="auto"` (ADR-0006)
 * - 32,768 input & 32,768 completion token budgets across <= 4 steps with final-reply reserve
 * - 120s application deadline inside 150s function ceiling
 * - Byte-identical immutable system prefix + prompt-only compaction (never mutating Neon history)
 * - Active `(content_release_id, pinecone_namespace)` resolved ONCE per turn for search_docs
 * - 5 typed server-compiled A2UI v1.0 widget tools + strict allowlisted `patch_widget`
 * - Pure `search_docs` lookup guard blocking unsolicited widgets
 * - Single in-turn `RendererState.commit` validation self-repair + `data-widget-fallback`
 * - Defense-in-depth secret redaction across live SSE, tool errors, replays & persisted transcripts
 * - Generation-fenced finalization preventing stalled/stopped workers from late commits
 */
export async function runProductionTutorTurn(
  params: RunProductionTutorTurnParams
): Promise<ReadableStream<UIMessageChunk>> {
  // Unified AbortController: register BEFORE session/Pinecone loading so /api/tutor/stop
  // and stop_tutor_and_start can abort this turn immediately in-process.
  const turnAbort = params.turnAbort ?? new AbortController();
  registerActiveTurnAbort(params.turn.id, turnAbort, params.sessionId);
  try {
    return await runProductionTutorTurnRegistered(params, turnAbort);
  } catch (err) {
    unregisterActiveTurnAbort(params.turn.id);
    throw err;
  }
}

async function runProductionTutorTurnRegistered(
  params: RunProductionTutorTurnParams,
  turnAbort: AbortController
): Promise<ReadableStream<UIMessageChunk>> {
  const {
    sessionId,
    learnerId,
    turn,
    requestBody,
    abortSignal,
    maxInputTokens = TUTOR_MAX_INPUT_TOKENS,
    deadlineMs = TUTOR_APPLICATION_DEADLINE_MS,
  } = params;

  const hasVerifiedSession =
    params.existingSession !== undefined &&
    params.existingSession.id === sessionId &&
    params.existingSession.learnerId === learnerId;

  let sessionRow: TutorSessionRow | null;
  let activePair: ActiveReleasePairDTO | null;
  let alreadyHasUserMessage: boolean;

  const assertTurnNotFenced = async (): Promise<void> => {
    if (turnAbort.signal.aborted) {
      throw new TutorTurnFencedError();
    }
    const stillActive = await verifyTurnActiveInDb(turn.id, sessionId, turn.generation);
    if (!stillActive) {
      abortFencedTurn();
      throw new TutorTurnFencedError();
    }
  };

  // Checked again by the database inside every surface and citation write, so a stop that lands
  // between the check above and the write still blocks the write.
  const fencedTurn = { turnId: turn.id, expectedGeneration: turn.generation, learnerId };
  const abortFencedTurn = (): void => {
    if (!turnAbort.signal.aborted) {
      turnAbort.abort(makeAbortError('Turn fenced in database'));
    }
  };

  // Immediate fencing check right after turnAbort registration
  if (turnAbort.signal.aborted || !(await verifyTurnActiveInDb(turn.id, sessionId, turn.generation))) {
    unregisterActiveTurnAbort(turn.id);
    return new ReadableStream<UIMessageChunk>({
      start(controller) {
        controller.close();
      },
    });
  }

  let loadedSession: TutorSessionRow;
  let committedMessages: StoredMessageRow[];
  let initialSurfaces: PersistedSurfaceDTO[];
  let initialCitations: CitationRecord[];
  let debriefContext: LoadedDebriefSessionContext | null = null;
  let recallContext: RecallTutorContext | null = null;
  let lessonLoadedContext: Extract<
    Awaited<ReturnType<typeof startOrResumeLessonSession>>,
    { ok: true }
  >['context'] | null = null;

  const resolveRecallExamId = async (
    pinnedContentReleaseId: string
  ): Promise<ExamCode> => {
    if (params.examContext?.examCode) return params.examContext.examCode;
    if (params.examCode) return params.examCode;
    const pool = await getDbPool();
    const relRes = await pool.query<{ exam_id: string }>(
      `SELECT exam_id FROM content_releases WHERE id = $1 LIMIT 1`,
      [pinnedContentReleaseId]
    );
    const rawExamId = relRes.rows[0]?.exam_id;
    if (!rawExamId) return 'ccar-f';
    try {
      return normalizeExamCode(rawExamId);
    } catch {
      return 'ccar-f';
    }
  };
  let resolvedRecallExamCode: ExamCode = params.examContext?.examCode ?? params.examCode ?? 'ccar-f';
  const fallbackActiveExamCode: ExamCode = params.examContext?.examCode ?? params.examCode ?? 'ccar-f';

  if (hasVerifiedSession && params.existingSession) {
    sessionRow = params.existingSession;
    const isDebrief = sessionRow.sessionKind === 'debrief';
    const isRecallInit = sessionRow.sessionKind === 'recall';
    const resolvedActivePairPromise =
      params.activeReleasePair !== undefined
        ? Promise.resolve(params.activeReleasePair)
        : isRecallInit
          ? resolveRecallExamId(sessionRow.pinnedContentReleaseId).then(async (examId) => {
              const pool = await getDbPool();
              const active = await activeReleaseForExam(examId, pool);
              return active
                ? getReleasePairMetadata(pool, active.releaseId, active.namespace)
                : null;
            })
          : getDbPool().then((pool) => getActiveReleasePair(pool, fallbackActiveExamCode));

    if (isRecallInit) {
      const recallExamId = await resolveRecallExamId(sessionRow.pinnedContentReleaseId);
      resolvedRecallExamCode = recallExamId;
      const [loadedRecall, loadedMessages, loadedSurfaces, loadedCitations, resolvedPair, hasUserMsg] =
        await Promise.all([
          getRecallQuestionContextForTutor({
            sessionId,
            learnerId,
            examId: recallExamId,
            surfaceId: requestBody.widgetEvent?.surfaceId ?? null,
            questionIndex:
              typeof requestBody.quizQuestionIndex === 'number'
                ? requestBody.quizQuestionIndex
                : null,
          }),
          listTutorSessionMessages(sessionId),
          listProductionSurfaces(sessionId),
          listTutorSessionCitations(sessionId),
          resolvedActivePairPromise,
          hasCommittedUserMessageForLogicalTurn(sessionId, turn.logicalTurnId),
        ]);
      activePair = resolvedPair;
      alreadyHasUserMessage = hasUserMsg;
      if (!loadedRecall) {
        await finalizeTutorTurnFenced({
          turnId: turn.id,
          sessionId,
          learnerId,
          logicalTurnId: turn.logicalTurnId,
          expectedGeneration: turn.generation,
          status: 'failed',
          finishReason: 'session_load_failed',
          inputTokens: null,
          completionTokens: null,
          cachedTokens: null,
          userMessageText: null,
          assistantMessageText: null,
        });
        throw new Error('Recall question session not found');
      }
      recallContext = loadedRecall;
      loadedSession = sessionRow;
      committedMessages = loadedMessages;
      initialSurfaces = loadedSurfaces;
      initialCitations = loadedCitations;
    } else if (isDebrief) {
      const focusPos = extractFocusItemPositionFromRequest(requestBody);
      const [loadedDebrief, resolvedPair, hasUserMsg] = await Promise.all([
        loadDebriefSessionById({
          learnerId,
          sessionId,
          focusItemPosition: focusPos,
          learnerText: readLearnerText(requestBody, turn.userMessage),
          existingSession: sessionRow,
          activeReleasePair: params.activeReleasePair,
          examCode: params.examCode,
          isCourseOpen: params.isCourseOpen,
          openLessonIds: params.openLessonIds,
          forTutorTurn: true,
        }),
        resolvedActivePairPromise,
        hasCommittedUserMessageForLogicalTurn(sessionId, turn.logicalTurnId),
      ]);
      activePair = resolvedPair;
      alreadyHasUserMessage = hasUserMsg;
      if (!loadedDebrief.ok) {
        await finalizeTutorTurnFenced({
          turnId: turn.id,
          sessionId,
          learnerId,
          logicalTurnId: turn.logicalTurnId,
          expectedGeneration: turn.generation,
          status: 'failed',
          finishReason: 'session_load_failed',
          inputTokens: null,
          completionTokens: null,
          cachedTokens: null,
          userMessageText: null,
          assistantMessageText: null,
        });
        throw new Error(loadedDebrief.message);
      }
      debriefContext = loadedDebrief.context;
      loadedSession = debriefContext.session;
      committedMessages = debriefContext.messages;
      initialSurfaces = debriefContext.surfaces;
      initialCitations = debriefContext.citations;
    } else {
      const [loadedLesson, resolvedPair, hasUserMsg] = await Promise.all([
        startOrResumeLessonSession({
          learnerId,
          sessionId,
          existingSession: sessionRow,
          activeReleasePair: params.activeReleasePair,
          addressExam: params.examContext,
          openExams: params.openExams,
          forTutorTurn: true,
        }),
        resolvedActivePairPromise,
        hasCommittedUserMessageForLogicalTurn(sessionId, turn.logicalTurnId),
      ]);
      activePair = resolvedPair;
      alreadyHasUserMessage = hasUserMsg;
      if (!loadedLesson.ok) {
        await finalizeTutorTurnFenced({
          turnId: turn.id,
          sessionId,
          learnerId,
          logicalTurnId: turn.logicalTurnId,
          expectedGeneration: turn.generation,
          status: 'failed',
          finishReason: 'session_load_failed',
          inputTokens: null,
          completionTokens: null,
          cachedTokens: null,
          userMessageText: null,
          assistantMessageText: null,
        });
        throw new Error(loadedLesson.error);
      }
      lessonLoadedContext = loadedLesson.context;
      loadedSession = lessonLoadedContext.session;
      committedMessages = lessonLoadedContext.messages;
      initialSurfaces = lessonLoadedContext.surfaces;
      initialCitations = lessonLoadedContext.citations;
    }
  } else {
    const pool = await getDbPool();
    [sessionRow, activePair, alreadyHasUserMessage] = await Promise.all([
      getTutorSessionForLearner(sessionId, learnerId),
      params.activeReleasePair !== undefined
        ? Promise.resolve(params.activeReleasePair)
        : getActiveReleasePair(pool, fallbackActiveExamCode),
      hasCommittedUserMessageForLogicalTurn(sessionId, turn.logicalTurnId),
    ]);
    if (!sessionRow) {
      await finalizeTutorTurnFenced({
        turnId: turn.id,
        sessionId,
        learnerId,
        logicalTurnId: turn.logicalTurnId,
        expectedGeneration: turn.generation,
        status: 'failed',
        finishReason: 'session_load_failed',
        inputTokens: null,
        completionTokens: null,
        cachedTokens: null,
        userMessageText: null,
        assistantMessageText: null,
      });
      throw new Error('Session not found');
    }

    if (sessionRow.sessionKind === 'recall') {
      const recallExamId = await resolveRecallExamId(sessionRow.pinnedContentReleaseId);
      resolvedRecallExamCode = recallExamId;
      if (params.activeReleasePair === undefined) {
        const active = await activeReleaseForExam(recallExamId, pool);
        activePair = active
          ? await getReleasePairMetadata(pool, active.releaseId, active.namespace)
          : null;
      }
      const [loadedRecall, loadedMessages, loadedSurfaces, loadedCitations] =
        await Promise.all([
          getRecallQuestionContextForTutor({
            sessionId,
            learnerId,
            examId: recallExamId,
            surfaceId: requestBody.widgetEvent?.surfaceId ?? null,
            questionIndex:
              typeof requestBody.quizQuestionIndex === 'number'
                ? requestBody.quizQuestionIndex
                : null,
          }),
          listTutorSessionMessages(sessionId),
          listProductionSurfaces(sessionId),
          listTutorSessionCitations(sessionId),
        ]);
      if (!loadedRecall) {
        await finalizeTutorTurnFenced({
          turnId: turn.id,
          sessionId,
          learnerId,
          logicalTurnId: turn.logicalTurnId,
          expectedGeneration: turn.generation,
          status: 'failed',
          finishReason: 'session_load_failed',
          inputTokens: null,
          completionTokens: null,
          cachedTokens: null,
          userMessageText: null,
          assistantMessageText: null,
        });
        throw new Error('Recall question session not found');
      }
      recallContext = loadedRecall;
      loadedSession = sessionRow;
      committedMessages = loadedMessages;
      initialSurfaces = loadedSurfaces;
      initialCitations = loadedCitations;
    } else if (sessionRow.sessionKind === 'debrief') {
      const focusPos = extractFocusItemPositionFromRequest(requestBody);
      const loadedDebrief = await loadDebriefSessionById({
        learnerId,
        sessionId,
        focusItemPosition: focusPos,
        learnerText: readLearnerText(requestBody, turn.userMessage),
        existingSession: sessionRow,
        activeReleasePair: activePair,
        examCode: params.examCode,
        isCourseOpen: params.isCourseOpen,
        openLessonIds: params.openLessonIds,
        forTutorTurn: true,
      });
      if (!loadedDebrief.ok) {
        await finalizeTutorTurnFenced({
          turnId: turn.id,
          sessionId,
          learnerId,
          logicalTurnId: turn.logicalTurnId,
          expectedGeneration: turn.generation,
          status: 'failed',
          finishReason: 'session_load_failed',
          inputTokens: null,
          completionTokens: null,
          cachedTokens: null,
          userMessageText: null,
          assistantMessageText: null,
        });
        throw new Error(loadedDebrief.message);
      }
      debriefContext = loadedDebrief.context;
      loadedSession = debriefContext.session;
      committedMessages = debriefContext.messages;
      initialSurfaces = debriefContext.surfaces;
      initialCitations = debriefContext.citations;
    } else {
      const loadedLesson = await startOrResumeLessonSession({
        learnerId,
        sessionId,
        existingSession: sessionRow,
        activeReleasePair: activePair,
        addressExam: params.examContext,
        openExams: params.openExams,
        forTutorTurn: true,
      });
      if (!loadedLesson.ok) {
        await finalizeTutorTurnFenced({
          turnId: turn.id,
          sessionId,
          learnerId,
          logicalTurnId: turn.logicalTurnId,
          expectedGeneration: turn.generation,
          status: 'failed',
          finishReason: 'session_load_failed',
          inputTokens: null,
          completionTokens: null,
          cachedTokens: null,
          userMessageText: null,
          assistantMessageText: null,
        });
        throw new Error(loadedLesson.error);
      }
      lessonLoadedContext = loadedLesson.context;
      loadedSession = lessonLoadedContext.session;
      committedMessages = lessonLoadedContext.messages;
      initialSurfaces = lessonLoadedContext.surfaces;
      initialCitations = lessonLoadedContext.citations;
    }
  }

  const isDebrief = sessionRow.sessionKind === 'debrief';
  const isRecall = sessionRow.sessionKind === 'recall';
  const activeExamCode: ExamCode = (() => {
    if (params.examContext?.examCode) return params.examContext.examCode;
    if (params.examCode) return normalizeExamCode(params.examCode);
    if (isRecall) return resolvedRecallExamCode;
    if (isDebrief && debriefContext?.examCode) return debriefContext.examCode;
    if (lessonLoadedContext?.sharedLessonProjection?.addressExamCode) {
      return lessonLoadedContext.sharedLessonProjection.addressExamCode;
    }
    if (lessonLoadedContext?.lesson.lessonId) {
      return examOfId(lessonLoadedContext.lesson.lessonId);
    }
    return 'ccar-f';
  })();
  const activeExamMeta = resolvePromptExamMeta({
    examCode: activeExamCode,
    ...(params.examContext?.contract ? { contract: params.examContext.contract } : {}),
  });
  const activeExamContract: ExamContract | null =
    params.examContext?.contract ?? activeExamMeta.contract;
  const promptExamInput: PromptExamInput | undefined =
    activeExamCode === 'ccar-f'
      ? undefined
      : activeExamContract ?? { examCode: activeExamCode };

  const lessonHomeExam = lessonLoadedContext
    ? lessonLoadedContext.lesson.homeExamId
      ? normalizeExamCode(lessonLoadedContext.lesson.homeExamId)
      : examOfId(lessonLoadedContext.lesson.lessonId)
    : null;
  const isHomeCourse =
    !lessonLoadedContext?.sharedLessonProjection &&
    (lessonHomeExam === null || lessonHomeExam === activeExamCode);
  const isNonHomeTurn = !isDebrief && !isRecall && !isHomeCourse;
  const isMixedExamTurn =
    !isDebrief &&
    !isRecall &&
    detectMixedExamChat(committedMessages, { examCode: activeExamCode });

  let isSharedChat = false;
  if (!isDebrief && !isRecall && lessonLoadedContext) {
    if (params.isSharedChat !== undefined) {
      isSharedChat = params.isSharedChat;
    } else if (typeof params.sharedLessonOpenCourseCount === 'number') {
      isSharedChat = params.sharedLessonOpenCourseCount >= 2;
    } else if (params.openExams && params.openExams.length >= 2) {
      const openReleaseIds = params.openExams.map((e) => e.releaseId);
      const pool = await getDbPool();
      const sharedRes = await pool.query<{ exam_count: string }>(
        `SELECT COUNT(DISTINCT cr.exam_id)::text AS exam_count
           FROM lessons l
           INNER JOIN content_releases cr ON cr.id = l.content_release_id
          WHERE l.lesson_id = $1
            AND l.content_release_id = ANY($2::text[])`,
        [lessonLoadedContext.lesson.lessonId, openReleaseIds]
      );
      isSharedChat = Number(sharedRes.rows[0]?.exam_count ?? 0) >= 2;
    }
  }
  const sharedChatExamName = isSharedChat ? activeExamMeta.fullName : null;

  const isDebriefMockExam = isDebrief && debriefContext?.results.formKind === 'mock_exam';
  const debriefHasScenarios =
    isDebriefMockExam && debriefContext
      ? (debriefContext.mockMeta?.scenarios.length ?? 0) > 0 ||
        (debriefContext.debriefSummary.mockSummary?.scenarioBreakdown.length ?? 0) > 0
      : undefined;
  const debriefTimeLimitMinutes =
    isDebriefMockExam && debriefContext && (activeExamCode !== 'ccar-f' || debriefHasScenarios === false)
      ? (debriefContext.debriefSummary.mockSummary?.timeLimitMinutes ??
          activeExamContract?.mockShape.timeLimitMinutes ??
          undefined)
      : undefined;

  // Enforce Part 2 allowed-documents filtering on mixed-exam turns, every non-home turn,
  // every non-ccar-f turn, and scenario-free Mock Exam Debriefs while keeping single-course
  // ccar-f Home Course turns unchanged (preserving legacy Part 1 tests and Neon citation rows).
  const enforcePart2CitationFilter =
    isMixedExamTurn ||
    isNonHomeTurn ||
    activeExamCode !== 'ccar-f' ||
    (isDebrief && debriefHasScenarios === false);
  const activeTurnCitationFilter: TurnCitationFilterOptions | null = enforcePart2CitationFilter
    ? {
        examCode: activeExamCode,
        ...(activeExamContract ? { contract: activeExamContract } : {}),
      }
    : null;
  const isCitationAllowedForActiveTurn = (
    citation: Pick<CitationRecord, 'citationUrl' | 'docSlug' | 'sectionKey'>
  ): boolean =>
    activeTurnCitationFilter
      ? isCitationAllowedForTurn(citation, activeTurnCitationFilter)
      : isAllowedOfficialUrl(citation.citationUrl);
  const filterAllowedWidgetCitationIndices = (
    requested: readonly number[] | undefined
  ): number[] => {
    if (!requested || requested.length === 0) return [];
    const allowedIndices = new Set(
      currentCitations
        .filter((citation) => isCitationAllowedForActiveTurn(citation))
        .map((citation) => citation.index)
    );
    const seen = new Set<number>();
    const out: number[] = [];
    for (const idx of requested) {
      if (allowedIndices.has(idx) && !seen.has(idx)) {
        seen.add(idx);
        out.push(idx);
      }
    }
    return out;
  };
  const filterAllowedChoiceCitations = (
    requested: readonly (string | number)[] | undefined
  ): (string | number)[] | undefined => {
    if (!requested) return undefined;
    const allowedIndices = new Set(
      currentCitations
        .filter((citation) => isCitationAllowedForActiveTurn(citation))
        .map((citation) => citation.index)
    );
    const out: (string | number)[] = [];
    for (const item of requested) {
      let parsedIndex = NaN;
      if (typeof item === 'number') {
        parsedIndex = item;
      } else {
        const m = /^\s*\[?(\d+)\]?\s*$/.exec(item);
        if (m) parsedIndex = Number(m[1]);
      }
      if (Number.isInteger(parsedIndex) && allowedIndices.has(parsedIndex)) {
        out.push(item);
      }
    }
    return out;
  };

  const effectiveLessonView = !isDebrief && !isRecall
    ? (requestBody.lessonView ?? turn.lessonView ?? loadedSession.lessonView ?? 'step')
    : 'step';
  const effectiveQuizQuestionIndex = !isDebrief && !isRecall
    ? (typeof requestBody.quizQuestionIndex === 'number'
        ? requestBody.quizQuestionIndex
        : loadedSession.quizQuestionIndex)
    : 0;
  const isLessonStepView = !isDebrief && !isRecall && effectiveLessonView === 'step';

  // Resolve Neon's active (content_release_id, pinecone_namespace) ONCE for this turn
  const resolvedNamespace =
    turn.resolvedNamespace ||
    activePair?.pineconeNamespace ||
    loadedSession.pinnedCorpusNamespace;
  const resolvedCorpusVersion = activePair?.corpusVersion || resolvedNamespace;

  // Check if the user message for this logicalTurnId is already committed (safe retry!)
  let incomingUserMessage = alreadyHasUserMessage
    ? null
    : extractIncomingUserMessage(requestBody);

  // Restore saved question on retry of a stopped-early or interrupted turn when client omits messages
  if (!alreadyHasUserMessage && !incomingUserMessage && turn.userMessage) {
    incomingUserMessage = turn.userMessage;
  }

  const showAnotherWayButtonRequested =
    isLessonStepView && (Boolean(requestBody.showAnotherWay) || params.turnKind === 'show_another_way');

  // Allow pressing "Show me another way" before the learner has ever sent a chat message
  if (!alreadyHasUserMessage && !incomingUserMessage && showAnotherWayButtonRequested) {
    incomingUserMessage = {
      id: `usr_saw_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
      role: 'user',
      parts: [{ type: 'text', text: 'Show me another way' }],
    };
  }

  const userMessageForIntent =
    incomingUserMessage ??
    [...committedMessages].reverse().find((m) => m.role === 'user')?.message ??
    null;
  const latestUserText = userMessageForIntent
    ? extractPlainTextFromMessage(userMessageForIntent)
    : showAnotherWayButtonRequested
      ? 'Show me another way'
      : '';

  // Resolve the Step on screen when this question was sent (#146 explicit Step routing)
  const resolvedBeatIndex = (() => {
    const beats = lessonLoadedContext?.beats ?? [];
    if (beats.length === 0) return lessonLoadedContext?.progress.currentBeatIndex ?? 0;
    const requestedBeatId = requestBody.beatId ?? turn.beatId ?? null;
    if (requestedBeatId) {
      const idxById = beats.findIndex((b) => b.beatId === requestedBeatId);
      if (idxById >= 0) return idxById;
    }
    const requestedBeatIndex =
      typeof requestBody.beatIndex === 'number'
        ? requestBody.beatIndex
        : typeof turn.beatIndex === 'number'
          ? turn.beatIndex
          : null;
    if (
      requestedBeatIndex !== null &&
      Number.isInteger(requestedBeatIndex) &&
      requestedBeatIndex >= 0 &&
      requestedBeatIndex < beats.length
    ) {
      return requestedBeatIndex;
    }
    return lessonLoadedContext?.progress.currentBeatIndex ?? 0;
  })();

  // Partition Lesson surfaces into authored step widgets vs extra per-step widgets (#66)
  const currentBeatIndex = resolvedBeatIndex;
  const currentBeat =
    lessonLoadedContext?.beats[currentBeatIndex] ?? lessonLoadedContext?.beats[0];
  const currentStepTitle =
    currentBeat?.learner?.title ||
    currentBeat?.title ||
    lessonLoadedContext?.lesson.title ||
    'Current step';
  const currentStepIdea =
    currentBeat?.targetConcept ||
    currentBeat?.learner?.explain ||
    (typeof lessonLoadedContext?.lesson.blueprint.learning_goal === 'string'
      ? lessonLoadedContext.lesson.blueprint.learning_goal
      : '');

  const authoredSurfaceIdsAll = new Set<string>();
  const quizSurfaceIds = new Set<string>();
  const currentStepAuthoredSurfaceIds = new Set<string>();
  const otherBeatAuthoredSurfaceIds = new Set<string>();
  const currentStepAuthoredAssetIds = new Set<string>(currentBeat?.assetIds ?? []);
  if (lessonLoadedContext) {
    for (const beat of lessonLoadedContext.beats) {
      const isCurrBeat = beat.beatIndex === currentBeatIndex;
      for (const aid of beat.assetIds) {
        const stg = makeStageSurfaceId(aid);
        const inl = makeInlineSurfaceId(aid);
        authoredSurfaceIdsAll.add(stg);
        authoredSurfaceIdsAll.add(inl);
        if (isCurrBeat) {
          currentStepAuthoredSurfaceIds.add(stg);
          currentStepAuthoredSurfaceIds.add(inl);
        } else {
          otherBeatAuthoredSurfaceIds.add(stg);
          otherBeatAuthoredSurfaceIds.add(inl);
        }
      }
    }
    const rawQuizAssetIds = lessonLoadedContext.lesson.blueprint.quiz_asset_ids;
    if (Array.isArray(rawQuizAssetIds)) {
      for (const rawId of rawQuizAssetIds) {
        const aid = String(rawId ?? '').trim();
        if (!aid) continue;
        const stg = makeStageSurfaceId(aid);
        const inl = makeInlineSurfaceId(aid);
        authoredSurfaceIdsAll.add(stg);
        authoredSurfaceIdsAll.add(inl);
        quizSurfaceIds.add(stg);
        quizSurfaceIds.add(inl);
      }
    }
  }
  for (const s of initialSurfaces) {
    if (s.assetId) {
      authoredSurfaceIdsAll.add(s.surfaceId);
    }
  }

  const authoredWidgetKindsOnStepSet = new Set<WidgetKind>();
  const currentStepExtraSurfaceIds = new Set<string>();
  const currentStepExtraSurfaceById = new Map<string, PersistedSurfaceDTO>();
  const currentStepExtraWidgetKinds: WidgetKind[] = [];
  const otherStepExtraSurfaceIds = new Set<string>();

  if (!isDebrief && lessonLoadedContext) {
    for (const s of initialSurfaces) {
      const isAuthored = Boolean(s.assetId) || authoredSurfaceIdsAll.has(s.surfaceId);
      if (isAuthored) {
        const matchesCurrentBeat =
          (s.assetId && currentStepAuthoredAssetIds.has(s.assetId)) ||
          [...currentStepAuthoredAssetIds].some(
            (aid) => s.surfaceId === makeStageSurfaceId(aid) || s.surfaceId === makeInlineSurfaceId(aid)
          );
        if (matchesCurrentBeat) {
          authoredWidgetKindsOnStepSet.add(s.widgetKind);
        }
        continue;
      }

      const belongsToCurrentStep =
        s.beatId != null
          ? s.beatId === currentBeat?.beatId
          : s.beatIndex != null
            ? s.beatIndex === currentBeatIndex
            : false;
      if (belongsToCurrentStep) {
        currentStepExtraSurfaceIds.add(s.surfaceId);
        currentStepExtraSurfaceById.set(s.surfaceId, s);
        currentStepExtraWidgetKinds.push(s.widgetKind);
      } else {
        otherStepExtraSurfaceIds.add(s.surfaceId);
      }
    }

    // Fallback to blueprint asset metadata if the authored widget failed to open earlier
    for (const asset of lessonLoadedContext.lesson.widgetAssets) {
      if (currentStepAuthoredAssetIds.has(asset.assetId)) {
        authoredWidgetKindsOnStepSet.add(asset.widgetKind as WidgetKind);
      }
    }
  }

  const authoredWidgetKindsOnStep: WidgetKind[] = [...authoredWidgetKindsOnStepSet];
  let pendingLessonExtraSlots = 0;
  let debriefWidgetsCreatedThisTurn = 0;
  let pendingDebriefWidgetSlots = 0;
  const remainingExtraSlotsForStep = () =>
    Math.max(0, MAX_EXTRA_WIDGETS_PER_STEP - currentStepExtraSurfaceIds.size - pendingLessonExtraSlots);

  const allocatedExtraSurfaceIdsThisTurn = new Set<string>();
  let extraSurfaceAllocSeq = 0;
  // Opening an existing surface id keeps the old surface, so every new Drill needs an unused id.
  const openDebriefSurfaceIds = new Set(isDebrief ? initialSurfaces.map((s) => s.surfaceId) : []);
  const resolveNewSurfaceId = (
    requestedSurfaceId: string | undefined,
    kindShort: string,
    placement: 'stage' | 'inline',
    widgetKind: WidgetKind
  ): string => {
    const toCanonical = (raw: string) =>
      placement === 'inline' ? makeInlineSurfaceId(raw) : makeStageSurfaceId(raw);
    const isTakenForNewSurface = (candidate: string) => {
      const canonical = toCanonical(candidate);
      return (
        authoredSurfaceIdsAll.has(canonical) ||
        otherStepExtraSurfaceIds.has(canonical) ||
        currentStepExtraSurfaceIds.has(canonical) ||
        openDebriefSurfaceIds.has(canonical) ||
        allocatedExtraSurfaceIdsThisTurn.has(canonical)
      );
    };

    const trimmed = requestedSurfaceId?.trim();
    if (trimmed) {
      const canonical = toCanonical(trimmed);
      const existingOnCurrentStep = currentStepExtraSurfaceById.get(canonical);
      // Ticket #60 idempotent no-overwrite reopen: if the Tutor explicitly reopens an
      // already-open extra surface on the CURRENT step with the SAME widgetKind that has
      // learner edits/progress (revision > 1), return its canonical ID unchanged so
      // upsertProductionSurface preserves learner edits without creating a wiped duplicate.
      // Any collision with authored step widgets, other steps, different widgetKind, or an
      // untouched (revision <= 1) extra surface is disambiguated into a distinct extra ID (F7).
      if (
        existingOnCurrentStep &&
        existingOnCurrentStep.widgetKind === widgetKind &&
        existingOnCurrentStep.revision > 1 &&
        !authoredSurfaceIdsAll.has(canonical) &&
        !otherStepExtraSurfaceIds.has(canonical) &&
        !allocatedExtraSurfaceIdsThisTurn.has(canonical)
      ) {
        allocatedExtraSurfaceIdsThisTurn.add(canonical);
        return trimmed;
      }
    }

    const base = trimmed
      ? trimmed.slice(0, 34)
      : isDebrief
        ? `drill_${kindShort.slice(0, 12)}`
        : `extra_s${currentBeatIndex + 1}_${kindShort.slice(0, 12)}`;

    let chosen = trimmed && !isTakenForNewSurface(trimmed) ? trimmed : `${base}_${turn.id.slice(-6)}`;
    while (isTakenForNewSurface(chosen)) {
      extraSurfaceAllocSeq += 1;
      chosen = `${base.slice(0, 30)}_${turn.id.slice(-6)}_${extraSurfaceAllocSeq}`;
    }
    allocatedExtraSurfaceIdsThisTurn.add(toCanonical(chosen));
    return chosen;
  };

  // Merge live client surface projections with persisted open surfaces (active Stage tab first):
  // - Discard phantom client projections not present in `orderedSurfaces`
  // - Redact client summaries with `allowGradedFeedbackSlice: false`
  // - Overlay ONLY strictly learner-owned draft keys onto server-persisted state, keeping server
  //   revision and server-computed fields (`grading`, `diagnostics`, `lastValidation`, etc.) authoritative.
  const explicitStepRequested = Boolean(
    requestBody.beatId ||
      typeof requestBody.beatIndex === 'number' ||
      turn.beatId ||
      typeof turn.beatIndex === 'number'
  );
  const routedToDifferentStep =
    !isDebrief &&
    isLessonStepView &&
    Boolean(lessonLoadedContext) &&
    explicitStepRequested &&
    resolvedBeatIndex !== lessonLoadedContext!.progress.currentBeatIndex;
  const scopedInitialSurfaces = routedToDifferentStep
    ? initialSurfaces.filter((s) => {
        if (quizSurfaceIds.has(s.surfaceId)) return false;
        if (
          otherBeatAuthoredSurfaceIds.has(s.surfaceId) &&
          !currentStepAuthoredSurfaceIds.has(s.surfaceId)
        ) {
          return false;
        }
        const belongsExplicitlyToOtherStep =
          (s.beatId != null && s.beatId !== currentBeat?.beatId) ||
          (s.beatId == null && s.beatIndex != null && s.beatIndex !== currentBeatIndex);
        if (belongsExplicitlyToOtherStep) return false;
        return true;
      })
    : initialSurfaces;

  const orderedSurfaces = [...scopedInitialSurfaces].sort((a, b) => {
    const activeDiff = Number(Boolean(b.isActiveStageTab)) - Number(Boolean(a.isActiveStageTab));
    if (activeDiff !== 0) return activeDiff;
    return (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
  });
  const orderedSurfaceIdSet = new Set(orderedSurfaces.map((s) => s.surfaceId));
  const clientProjectionById = new Map<string, Record<string, unknown>>();
  for (const p of requestBody.surfaceProjections ?? []) {
    if (!orderedSurfaceIdSet.has(p.surfaceId)) continue;
    const scrubbedClientSummary = redactSecretsDeep(p.summary ?? {}, {
      allowGradedFeedbackSlice: false,
    });
    const learnerDraftOverlay: Record<string, unknown> = {};
    if (scrubbedClientSummary && typeof scrubbedClientSummary === 'object') {
      for (const [k, v] of Object.entries(scrubbedClientSummary)) {
        if (LEARNER_DRAFT_PROJECTION_ALLOWLIST.has(k) && v !== undefined) {
          learnerDraftOverlay[k] = v;
        }
      }
    }
    clientProjectionById.set(p.surfaceId, learnerDraftOverlay);
  }
  const effectiveProjections: SurfaceProjection[] = orderedSurfaces.map((s) => {
    const persistedSummary = redactSecretsDeep(s.state ?? {}, {
      allowGradedFeedbackSlice: s.widgetKind === 'concept_check',
    });
    const clientDraftOverlay = clientProjectionById.get(s.surfaceId);
    const mergedSummary: Record<string, unknown> = clientDraftOverlay
      ? {
          ...clientDraftOverlay,
          ...Object.fromEntries(
            Object.entries(persistedSummary).filter(([k]) => !(k in clientDraftOverlay))
          ),
        }
      : persistedSummary;
    if (
      s.widgetKind === 'simulation_lab' &&
      !isDebrief &&
      currentBeat?.beatId &&
      isSimulationArchetype(mergedSummary.archetype) &&
      usesPerStepSimulationRuns(mergedSummary.archetype)
    ) {
      const firstBeatForAsset = lessonLoadedContext?.beats.find((b) =>
        b.assetIds.some(
          (aid) => s.assetId === aid || s.surfaceId === makeStageSurfaceId(aid)
        )
      )?.beatId;
      const resolvedMachine = resolveActiveSimulationMachine({
        archetype: mergedSummary.archetype,
        state: mergedSummary,
        beatId: currentBeat.beatId,
        firstBeatId: firstBeatForAsset ?? null,
      });
      mergedSummary.machine = resolvedMachine;
      delete mergedSummary.machinesByBeat;
    }
    return {
      surfaceId: s.surfaceId,
      widgetKind: s.widgetKind,
      placement: s.placement,
      revision: s.revision,
      summary: mergedSummary,
    };
  });

  const parseJsonRecord = (value: unknown): Record<string, unknown> | null => {
    if (typeof value === 'string') {
      try {
        const parsed = JSON.parse(value);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      } catch {
        return null;
      }
    }
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  };

  const extractConceptCheckPromptFromSnapshot = (
    snapshot: unknown,
    stateObj?: Record<string, unknown> | null
  ): string => {
    const snap = parseJsonRecord(snapshot);
    const createSurface = parseJsonRecord(snap?.createSurface);
    const components = Array.isArray(createSurface?.components)
      ? createSurface.components
      : [];
    for (const comp of components) {
      const rec = parseJsonRecord(comp);
      if (typeof rec?.prompt === 'string' && rec.prompt.trim().length > 0) {
        return rec.prompt.trim();
      }
    }
    if (typeof stateObj?.prompt === 'string' && stateObj.prompt.trim().length > 0) {
      return stateObj.prompt.trim();
    }
    return '';
  };

  const conceptCheckPromptBySurfaceId = new Map<string, string>();
  for (const s of orderedSurfaces) {
    if (s.widgetKind !== 'concept_check') continue;
    const promptText = extractConceptCheckPromptFromSnapshot(
      s.createSurfaceMessage,
      parseJsonRecord(s.state)
    );
    if (promptText) {
      conceptCheckPromptBySurfaceId.set(s.surfaceId, promptText);
    }
  }

  const loadOpenQuestionsOnCurrentStep = async (): Promise<OpenQuestion[]> => {
    if (isDebrief || !isLessonStepView || !lessonLoadedContext) return [];
    const pool = await getDbPool();
    const res = await pool.query<{
      surface_id: string;
      asset_id: string | null;
      beat_id: string | null;
      beat_index: number | null;
      state_json: unknown;
      server_secrets_json: unknown;
      public_snapshot_json: unknown;
    }>(
      `SELECT surface_id, asset_id, beat_id, beat_index, state_json, server_secrets_json, public_snapshot_json
       FROM surfaces
       WHERE session_id = $1 AND widget_kind = 'concept_check'`,
      [sessionId]
    );
    const out: OpenQuestion[] = [];
    for (const row of res.rows) {
      if (quizSurfaceIds.has(row.surface_id)) continue;
      const isCurrentStepAuthored =
        (row.asset_id !== null && currentStepAuthoredAssetIds.has(row.asset_id)) ||
        currentStepAuthoredSurfaceIds.has(row.surface_id);
      const isCurrentStepExtra =
        row.asset_id === null &&
        (row.beat_id != null
          ? row.beat_id === currentBeat?.beatId
          : row.beat_index != null
            ? row.beat_index === currentBeatIndex
            : false);
      if (!isCurrentStepAuthored && !isCurrentStepExtra) continue;

      const st = parseJsonRecord(row.state_json) ?? {};
      if (st.grading && typeof st.grading === 'object' && !Array.isArray(st.grading)) {
        continue;
      }
      const secrets = parseJsonRecord(row.server_secrets_json) ?? {};
      const rightIds = new Set<string>();
      if (Array.isArray(secrets.correctOptionIds)) {
        for (const id of secrets.correctOptionIds) {
          if (typeof id === 'string') rightIds.add(id);
        }
      }
      if (typeof secrets.correctOptionId === 'string') {
        rightIds.add(secrets.correctOptionId);
      }
      if (typeof secrets.answerKey === 'string') {
        rightIds.add(secrets.answerKey);
      }
      if (rightIds.size === 0) continue;

      const rawOptions = Array.isArray(st.options) ? st.options : [];
      const right: string[] = [];
      const wrong: string[] = [];
      for (const opt of rawOptions) {
        if (!opt || typeof opt !== 'object') continue;
        const o = opt as Record<string, unknown>;
        if (typeof o.id !== 'string' || typeof o.label !== 'string') continue;
        if (rightIds.has(o.id)) right.push(o.label);
        else wrong.push(o.label);
      }
      if (right.length === 0) continue;
      const promptText = extractConceptCheckPromptFromSnapshot(row.public_snapshot_json, st);
      const prompt = `${promptText} ${typeof st.codeSnippet === 'string' ? st.codeSnippet : ''}`.trim();
      out.push({ prompt, right, wrong });
    }
    return out;
  };

  const rawWidgetEvent = requestBody.widgetEvent;
  const rawWidgetEventSurfaceId =
    typeof rawWidgetEvent?.surfaceId === 'string' ? rawWidgetEvent.surfaceId.trim() : '';
  const triggeredWidgetEvent =
    rawWidgetEvent &&
    typeof rawWidgetEvent.name === 'string' &&
    rawWidgetEvent.name.trim().length > 0 &&
    rawWidgetEventSurfaceId.length > 0 &&
    orderedSurfaceIdSet.has(rawWidgetEventSurfaceId)
      ? {
          name: rawWidgetEvent.name,
          surfaceId: rawWidgetEventSurfaceId,
        }
      : null;

  let resolvedQuizQuestionIndex = effectiveQuizQuestionIndex;
  let activeQuizSurfaceId: string | null = null;
  if (!isDebrief && effectiveLessonView === 'quiz' && lessonLoadedContext) {
    const quizAssetIds = extractLessonQuizAssetIds(lessonLoadedContext.lesson.blueprint);
    if (
      triggeredWidgetEvent?.name.trim() === 'discuss_concept_check' &&
      orderedSurfaceIdSet.has(triggeredWidgetEvent.surfaceId)
    ) {
      activeQuizSurfaceId = triggeredWidgetEvent.surfaceId;
      const matchedIdx = quizAssetIds.findIndex(
        (aid) =>
          triggeredWidgetEvent.surfaceId === makeStageSurfaceId(aid) ||
          triggeredWidgetEvent.surfaceId === makeInlineSurfaceId(aid)
      );
      if (matchedIdx >= 0) {
        resolvedQuizQuestionIndex = matchedIdx;
      }
    } else {
      const aid = quizAssetIds[effectiveQuizQuestionIndex];
      if (aid) {
        const stageId = makeStageSurfaceId(aid);
        const inlineId = makeInlineSurfaceId(aid);
        if (orderedSurfaceIdSet.has(stageId)) {
          activeQuizSurfaceId = stageId;
        } else if (orderedSurfaceIdSet.has(inlineId)) {
          activeQuizSurfaceId = inlineId;
        }
      }
    }
  }

  // Leave room to resend the pinned context with verified tool results for final prose.
  // History uses a 4-char estimate; the serialized provider estimate below budgets 3 UTF-8 bytes.
  const historyInputBudget = Math.floor(maxInputTokens * 3 / 8);
  const turnContext = {
    lessonContext: lessonLoadedContext,
    debriefContext,
    beatIndex: currentBeatIndex,
    lessonView: effectiveLessonView,
    quizQuestionIndex: resolvedQuizQuestionIndex,
  };
  const shownProjections = onlyChecksOnScreen(turnContext, effectiveProjections);
  const [
    turnSources,
    lessonFacts,
    lessonGuideDifferences,
    questionOnScreen,
    releaseSimulatorAssets,
    openQuestionsOnPage,
    recallOutOfScopeRules,
  ] = await Promise.all([
    resolveTurnSources({
      ...turnContext,
      recallContext:
        isRecall && recallContext
          ? {
              sessionId,
              lessonId: recallContext.lessonId,
              beatId: recallContext.beatId,
              shownContent: [
                ...committedMessages.map((r) => r.message),
                ...initialSurfaces,
              ],
            }
          : null,
      citations: initialCitations,
      activeRelease: activePair,
      fencedTurn,
      citationFilter: activeTurnCitationFilter,
    }),
    lessonLoadedContext
      ? loadLessonFacts({
          activeRelease: activePair,
          lessonId: lessonLoadedContext.lesson.lessonId,
        })
      : [],
    lessonLoadedContext
      ? loadLessonGuideDifferences({
          activeRelease: activePair,
          lessonId: lessonLoadedContext.lesson.lessonId,
        })
      : [],
    resolveQuestionOnScreen({
      ...turnContext,
      learnerText: latestUserText,
      surfaceProjections: shownProjections,
    }),
    !isDebrief && !isRecall && isLessonStepView && lessonLoadedContext
      ? getDbPool().then((pool) =>
          loadActiveReleaseSimulatorAssets(pool, {
            releaseId: activePair?.contentReleaseId ?? null,
            examCode: activeExamCode,
            sanitizeNonHome: isNonHomeTurn,
          })
        )
      : ([] as SimulatorAsset[]),
    loadOpenQuestionsOnCurrentStep(),
    isRecall && recallContext && activeExamCode !== 'ccar-f'
      ? getDbPool().then((pool) =>
          getReleaseOutOfScopeRules(
            pool,
            activePair?.contentReleaseId ?? loadedSession.pinnedContentReleaseId,
            activeExamCode
          )
        )
      : Promise.resolve([]),
  ]);
  const sourceBudget = createSourceBudget(turnSources);
  const messageSources = sourceBudget.current();
  /** Changes when the Tutor opens a check in this turn. */
  let questionNow = questionOnScreen;
  let compacted: CompactedPromptResult;

  const lastNonOpenerAssistant = [...committedMessages]
    .reverse()
    .find((m) => m.role === 'assistant' && !m.message.id.startsWith('step_opener_'));
  const previousReplyStopped = lastNonOpenerAssistant?.messageStatus === 'stopped';

  const activeSkillTitlesById: Record<string, string> | null = (() => {
    if (lessonLoadedContext?.lesson.taskStatementTitles) {
      return lessonLoadedContext.lesson.taskStatementTitles;
    }
    if (debriefContext) {
      const entries: Array<[string, string]> = [];
      for (const ts of debriefContext.debriefSummary.taskStatementBreakdown) {
        if (ts.title?.trim()) entries.push([ts.taskStatementId, ts.title.trim()]);
      }
      for (const it of debriefContext.preloadedItems) {
        if (it.primaryTaskStatementTitle?.trim()) {
          entries.push([it.primaryTaskStatementId, it.primaryTaskStatementTitle.trim()]);
        }
      }
      if (debriefContext.focusedItem?.primaryTaskStatementTitle?.trim()) {
        entries.push([
          debriefContext.focusedItem.primaryTaskStatementId,
          debriefContext.focusedItem.primaryTaskStatementTitle.trim(),
        ]);
      }
      if (entries.length > 0) return Object.fromEntries(entries);
    }
    return null;
  })();

  /** The prompt of a Debrief has the official text of its questions at the end. */
  const debriefSystemPrompt = (
    context: LoadedDebriefSessionContext,
    preloadedCitations: CitationRecord[],
    sources: { passages: CitationPassages; inFull?: boolean }
  ) =>
    buildDebriefImmutableSystemPrompt({
      debriefSummary: context.debriefSummary,
      preloadedItems: context.preloadedItems,
      triageSummaryLines: context.triageSummaryLines,
      preloadedCitations,
      sources,
      outOfScopeRules: context.outOfScopeRules,
      ...(promptExamInput ? { exam: promptExamInput } : {}),
      ...(promptExamInput && activeSkillTitlesById
        ? { skillTitlesById: activeSkillTitlesById }
        : {}),
      ...(debriefHasScenarios !== undefined ? { hasScenarios: debriefHasScenarios } : {}),
      ...(debriefTimeLimitMinutes !== undefined
        ? { timeLimitMinutes: debriefTimeLimitMinutes }
        : {}),
    });

  const recallActiveSurface =
    isRecall && recallContext
      ? initialSurfaces.find((s) => s.surfaceId === recallContext!.surfaceId) ?? null
      : null;
  const recallQuestionOnScreen: QuestionOnScreen | null =
    isRecall && recallContext && recallActiveSurface
      ? questionOfSurface(
          {
            surfaceId: recallActiveSurface.surfaceId,
            widgetKind: recallActiveSurface.widgetKind,
            state: recallActiveSurface.state ?? {},
            publicSnapshot: recallActiveSurface.createSurfaceMessage,
          },
          'recall_question',
          recallContext.questionIndex + 1
        )
      : null;
  if (isRecall && recallQuestionOnScreen) {
    questionNow = recallQuestionOnScreen;
  }

  if (isRecall && recallContext) {
    const immutableSystemPrompt = buildRecallSystemPrompt({
      recallContext,
      stepSources: messageSources.stepSources,
      questionOnScreen: recallQuestionOnScreen,
      ...(promptExamInput ? { exam: promptExamInput } : {}),
      outOfScopeRules: recallOutOfScopeRules,
    });

    const promptMessages: UIMessage[] = committedMessages.map((m) => m.message);
    if (incomingUserMessage) {
      promptMessages.push(incomingUserMessage);
    }
    const serializedChars =
      immutableSystemPrompt.length +
      promptMessages.reduce((acc, m) => acc + JSON.stringify(m).length, 0);
    compacted = {
      immutableSystemPrompt,
      promptMessages,
      compacted: false,
      updatedSummary: null,
      projectedInputTokens: Math.ceil(serializedChars / 4),
    };
  } else if (isDebrief && debriefContext) {
    compacted = buildDebriefCompactedPromptContext({
      immutableSystemPrompt: debriefSystemPrompt(debriefContext, messageSources.prefixCitations, {
        passages: messageSources.prefixPassages,
        inFull: true,
      }),
      shortSources: {
        immutableSystemPrompt: debriefSystemPrompt(debriefContext, turnSources.prefixCitations, {
          passages: turnSources.passages,
        }),
        dynamicCitations: turnSources.citations.filter((c) => c.sourceStage === 'search_docs'),
      },
      committedMessages,
      pendingUserMessage: incomingUserMessage,
      existingSummary: loadedSession.compactionSummary,
      debriefSummary: debriefContext.debriefSummary,
      preloadedItems: debriefContext.preloadedItems,
      focusedItem: debriefContext.focusedItem,
      focusedScenario: debriefContext.focusedScenario,
      dynamicCitations: turnSources.searchCitations,
      questionSources: messageSources.stepSources,
      questionOnScreen,
      surfaceProjections: shownProjections,
      previousReplyStopped,
      maxInputTokens: historyInputBudget,
      ...(promptExamInput ? { exam: promptExamInput } : {}),
      ...(promptExamInput && activeSkillTitlesById
        ? { skillTitlesById: activeSkillTitlesById }
        : {}),
      ...(debriefHasScenarios !== undefined ? { hasScenarios: debriefHasScenarios } : {}),
    });
  } else if (lessonLoadedContext) {
    const activeGuideVersion =
      lessonGuideDifferences.length > 0 && activePair?.contentReleaseId
        ? (
            await getCourseOutline(
              await getDbPool(),
              activePair.contentReleaseId,
              activeExamCode
            )
          )?.course.examGuideVersion
        : undefined;
    const systemPromptParams = {
      lesson: lessonLoadedContext.lesson,
      beats: lessonLoadedContext.beats,
      outOfScopeRules: lessonLoadedContext.outOfScopeRules,
      facts: lessonFacts,
      guideDifferences: lessonGuideDifferences,
      ...(activeGuideVersion ? { examGuideVersion: activeGuideVersion } : {}),
      ...(promptExamInput ? { exam: promptExamInput } : {}),
      ...(lessonLoadedContext.lesson.taskStatementTitles
        ? { skillTitlesById: lessonLoadedContext.lesson.taskStatementTitles }
        : {}),
      ...(sharedChatExamName ? { sharedChatExamName } : {}),
    };
    const immutableSystemPrompt = buildLessonImmutableSystemPrompt({
      ...systemPromptParams,
      preloadedCitations: messageSources.prefixCitations,
      sources: {
        passages: turnSources.passages,
        inEachMessage: turnSources.stepSources.length > 0,
      },
    });
    const effectiveProgress = {
      ...lessonLoadedContext.progress,
      currentBeatIndex,
    };

    compacted = buildCompactedPromptContext({
      immutableSystemPrompt,
      shortSources: {
        immutableSystemPrompt: buildLessonImmutableSystemPrompt({
          ...systemPromptParams,
          preloadedCitations: turnSources.citations,
          sources: { passages: turnSources.passages },
        }),
        dynamicCitations: turnSources.citations.filter((c) => c.sourceStage === 'search_docs'),
      },
      committedMessages,
      pendingUserMessage: incomingUserMessage,
      existingSummary: loadedSession.compactionSummary,
      beats: lessonLoadedContext.beats,
      progress: effectiveProgress,
      lessonView: effectiveLessonView,
      quizQuestionIndex: resolvedQuizQuestionIndex,
      activeQuizSurfaceId,
      triggeredWidgetEvent,
      dynamicCitations: turnSources.searchCitations,
      stepSources: messageSources.stepSources,
      questionOnScreen,
      surfaceProjections: shownProjections,
      previousReplyStopped,
      maxInputTokens: historyInputBudget,
      ...(promptExamInput ? { exam: promptExamInput } : {}),
      sanitizeNonHome: isNonHomeTurn,
    });
  } else {
    unregisterActiveTurnAbort(turn.id);
    throw new Error('Failed to load session context');
  }

  let deadlineTriggered = false;
  const activeTurnCtx = getActiveTutorTurnContext();

  const deadlineTimer = setTimeout(() => {
    deadlineTriggered = true;
    if (activeTurnCtx) {
      activeTurnCtx.deadlineExceeded = true;
      activeTurnCtx.lastErrorClass = 'upstream_timeout';
      activeTurnCtx.streamFailure = { errorClass: 'upstream_timeout', httpStatus: 504 };
      if (!activeTurnCtx.hasPublicOutput) {
        activeTurnCtx.providerFailure = {
          errorClass: 'upstream_timeout',
          httpStatus: 504,
          retryAfterSeconds: 15,
        };
      }
    }
    turnAbort.abort(makeAbortError('Tutor turn exceeded 120s application deadline'));
  }, deadlineMs);

  const onExternalAbort = () =>
    turnAbort.abort(makeAbortError('Client aborted stream'));
  if (abortSignal) {
    if (abortSignal.aborted) {
      turnAbort.abort(makeAbortError('Client aborted stream'));
    } else {
      abortSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let finalResponseOnly = false;
  let currentStepIndex = 0;
  let spentCompletionTokens = 0;
  const stepCompletionCaps: number[] = [];
  let currentCitations: CitationRecord[] = [...turnSources.citations];
  let currentPassages = turnSources.passages;
  let accumulatedAssistantText = '';
  let hasVisibleWord = false;
  let finalized = false;

  // Per-turn widget & redaction guards
  const redactionState = createSseRedactionState();
  const buildSanitizedUserMessageJson = (): string | null => {
    const msg = incomingUserMessage ?? turn.userMessage ?? null;
    if (!msg) return null;
    return JSON.stringify(
      sanitizeMessageForPersistence(msg, redactionState.knownSecretLiterals) ?? msg
    );
  };
  const initialUserMessageJson = buildSanitizedUserMessageJson();
  const currentCleanVisibleText = (): string => {
    const stripped = stripRawToolMarkupAndWidgetJson(accumulatedAssistantText);
    return scrubSecretText(stripped, redactionState.knownSecretLiterals);
  };
  attachActiveTurnSnapshotProvider(turn.id, () => ({
    visibleAssistantText: currentCleanVisibleText(),
    hasVisibleOutput: hasVisibleWord,
    userMessageJson: buildSanitizedUserMessageJson(),
  }));

  let latestInitialInputEst: number | null = null;
  let lastProgressFlushAtMs = 0;
  let scheduledProgressTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingProgressFlush: Promise<void> = Promise.resolve();
  const PROGRESS_FLUSH_INTERVAL_MS = 250;
  const pendingMarkExcerpts: Promise<void>[] = [];

  const runProgressSave = () => {
    if (finalized || turnAbort.signal.aborted) return;
    lastProgressFlushAtMs = performance.now();
    const text = currentCleanVisibleText();
    const liveEst = activeTurnCtx ? getLiveEstimatedTokens(activeTurnCtx) : null;
    const estCompletion = Math.max(
      liveEst?.completionTokens ?? 0,
      text ? estimateTokens(text) : 0
    );
    const estInput = liveEst?.inputTokens ?? latestInitialInputEst;
    pendingProgressFlush = pendingProgressFlush
      .catch(() => {})
      .then(async () => {
        if (finalized || turnAbort.signal.aborted) return;
        await saveRunningTurnProgressFenced({
          turnId: turn.id,
          sessionId,
          expectedGeneration: turn.generation,
          partialAssistantText: text || null,
          hasVisibleOutput: hasVisibleWord,
          estimatedCompletionTokens: estCompletion > 0 ? estCompletion : null,
          estimatedInputTokens: estInput,
        }).catch(() => {});
      });
  };

  const flushProgress = (immediate: boolean) => {
    if (finalized || turnAbort.signal.aborted) return;
    if (immediate) {
      if (scheduledProgressTimer) {
        clearTimeout(scheduledProgressTimer);
        scheduledProgressTimer = null;
      }
      runProgressSave();
      return;
    }
    const elapsed = performance.now() - lastProgressFlushAtMs;
    if (elapsed >= PROGRESS_FLUSH_INTERVAL_MS) {
      if (scheduledProgressTimer) {
        clearTimeout(scheduledProgressTimer);
        scheduledProgressTimer = null;
      }
      runProgressSave();
    } else if (!scheduledProgressTimer) {
      scheduledProgressTimer = setTimeout(() => {
        scheduledProgressTimer = null;
        runProgressSave();
      }, Math.max(25, PROGRESS_FLUSH_INTERVAL_MS - elapsed));
    }
  };
  const widgetFailuresByKind = new Map<WidgetKind, number>();
  let lessonNewViewFailuresThisTurn = 0;
  const finishedNewViewsThisTurn: FinishedView[] = [];
  let lastWidgetRepairNote: { widgetKind: WidgetKind; error: string } | null = null;
  let pendingTagRepairHint: string | null = null;
  let searchDocsCalledThisTurn = false;
  let searchQueue: Promise<void> = Promise.resolve();
  let searchAttempts = 0;
  let searchDegraded = false;
  const seenSearchQueries = new Set<string>();
  const verifiedSearchEvidence: SearchEvidence[] = [];
  const searchEvidenceByCall = new Map<string, SearchEvidence[]>();
  let inlineConceptChecksThisTurn = 0;
  const emittedA2uiForMessage: DataA2uiPayload[] = [];
  const emittedFallbacksForMessage: DataWidgetFallbackPayload[] = [];
  const createdLessonViewsThisTurn: DataNewViewPayload[] = [];
  const pendingNewViewEmitBySurfaceId = new Map<string, DataNewViewPayload>();

  const syllabusRulesForNewView = (lessonLoadedContext?.outOfScopeRules ?? []).map((rule) => ({
    rule_id: rule.ruleId,
    title: rule.title,
    keywords: rule.keywords,
  }));
  const newViewCheckContext = {
    syllabusRules: syllabusRulesForNewView,
    contract: activeExamContract,
    openQuestions: openQuestionsOnPage,
  };

  const stepAllowedSimulators: SimulationArchetype[] =
    !isDebrief && lessonLoadedContext
      ? readAllowedSimulatorsForBeat(
          lessonLoadedContext.lesson.blueprint,
          currentBeat?.beatId,
          currentBeatIndex
        )
      : [];
  const stepOpenedSimulators = (): SimulationArchetype[] =>
    [...currentStepExtraSurfaceById.values()]
      .filter((s) => s.widgetKind === 'simulation_lab')
      .map((s) => (s.state as Record<string, unknown> | undefined)?.archetype)
      .filter(isSimulationArchetype);
  const currentStepSimulatorSpec = (): SimulatorStep => ({
    assetIds: currentBeat?.assetIds ?? [],
    allowed: stepAllowedSimulators,
    opened: stepOpenedSimulators(),
  });
  const currentOpenableSimulators = (): SimulatorAsset[] =>
    !isDebrief && isLessonStepView
      ? openableSimulators(currentStepSimulatorSpec(), releaseSimulatorAssets)
      : [];

  const authoredWidgetTitlesOnStep = (lessonLoadedContext?.lesson.widgetAssets ?? [])
    .filter((a) => currentStepAuthoredAssetIds.has(a.assetId))
    .map((a) => a.title)
    .filter((t) => typeof t === 'string' && t.trim().length > 0);
  const currentStepWidgetFocus = [
    authoredWidgetTitlesOnStep.length > 0
      ? `Authored widget: ${authoredWidgetTitlesOnStep.join(', ')}`
      : '',
    currentBeat?.checkGoal ? currentBeat.checkGoal.trim() : '',
  ]
    .filter(Boolean)
    .join(' — ');
  const currentStepEarlierCases = (): string[] => {
    const list: string[] = [];
    if (currentBeat?.learner?.title?.trim()) {
      list.push(`This step: ${currentBeat.learner.title.trim()}`);
    }
    for (const extra of currentStepExtraSurfaceById.values()) {
      const stateObj = (extra.state ?? {}) as Record<string, unknown>;
      const label =
        extra.title?.trim() ||
        (typeof stateObj.prompt === 'string' ? stateObj.prompt.trim().slice(0, 100) : '') ||
        extra.widgetKind;
      if (label) list.push(label);
    }
    return list;
  };
  const currentStepConceptCheckSurfaceIds = [
    ...currentStepAuthoredSurfaceIds,
    ...(currentBeat?.assetIds ?? []),
    ...currentStepExtraSurfaceIds,
  ].filter((id) => !quizSurfaceIds.has(id));
  const currentStepWrongFirstTry =
    !isDebrief && isLessonStepView
      ? extractWrongFirstTry(
          effectiveProjections,
          currentStepConceptCheckSurfaceIds,
          conceptCheckPromptBySurfaceId
        )
      : null;

  const buildStepShowAnotherWayDirective = (opts: {
    capReached: boolean;
    preferredWidgetKind?: WidgetKind;
  }) =>
    buildShowAnotherWayDirective({
      stepTitle: currentStepTitle,
      stepIdea: currentStepIdea,
      widgetFocus: currentStepWidgetFocus || undefined,
      earlierCases: currentStepEarlierCases(),
      authoredWidgetKinds: authoredWidgetKindsOnStep,
      existingExtraWidgetKinds: currentStepExtraWidgetKinds,
      preferredWidgetKind: opts.preferredWidgetKind,
      openableSimulators: currentOpenableSimulators().map((asset) => ({
        archetype: asset.archetype,
        title: asset.title,
        scenarioSummary: asset.scenario_summary,
      })),
      wrongFirstTry: currentStepWrongFirstTry,
      capReached: opts.capReached,
      examCode: activeExamCode,
      isHomeCourse,
    });

  // Unified "Show me another way" state shared by BOTH the button and typed widget requests (#66)
  let showAnotherWayCapReached =
    showAnotherWayButtonRequested && remainingExtraSlotsForStep() <= 0;
  let showAnotherWayMode =
    showAnotherWayButtonRequested && !showAnotherWayCapReached;
  let activeShowAnotherWayDirective: string | null = showAnotherWayButtonRequested
    ? buildStepShowAnotherWayDirective({ capReached: showAnotherWayCapReached })
    : null;
  let extraWidgetsCreatedThisTurn = 0;

  let currentTurnKind: TutorTurnKind = isDebrief
    ? 'debrief'
    : !isLessonStepView
      ? 'lesson_chat'
      : params.turnKind ?? (showAnotherWayButtonRequested ? 'show_another_way' : 'lesson_chat');
  if (activeTurnCtx) {
    activeTurnCtx.effectiveTurnKind = currentTurnKind;
  }

  // Output limit of the whole turn. It grows when a chat turn becomes a new view.
  const turnCompletionLimit = () => resolveTutorTurnPolicy(currentTurnKind).maxCompletionTokens;

  const { model, traceCapture } = createLithosChatModel({
    turnKind: currentTurnKind,
    getTurnKind: () => currentTurnKind,
    getStepMaxCompletionTokens: () => {
      const remaining = Math.max(1, turnCompletionLimit() - spentCompletionTokens);
      const cap = finalResponseOnly ? remaining : Math.max(1, remaining - RESERVED_FINAL_RESPONSE_TOKENS);
      stepCompletionCaps[currentStepIndex] = cap;
      return cap;
    },
  });

  const cleanupTimers = () => {
    clearTimeout(deadlineTimer);
    if (scheduledProgressTimer) {
      clearTimeout(scheduledProgressTimer);
      scheduledProgressTimer = null;
    }
    unregisterActiveTurnAbort(turn.id);
    if (abortSignal) {
      abortSignal.removeEventListener('abort', onExternalAbort);
    }
  };

  const finalizeOnce = async (finalParams: {
    status: Exclude<TurnStatus, 'running'>;
    finishReason: string | null;
    inputTokens: number | null;
    completionTokens: number | null;
    cachedTokens: number | null;
    assistantMessage: UIMessage | null;
  }) => {
    if (finalized) return { committed: false, fenced: false };
    finalized = true;
    cleanupTimers();

    // Let any in-flight incremental progress save finish before committing terminal state
    await Promise.all([pendingProgressFlush.catch(() => {}), ...pendingMarkExcerpts]);

    const userMessageText = incomingUserMessage
      ? JSON.stringify(
          sanitizeMessageForPersistence(incomingUserMessage, redactionState.knownSecretLiterals) ??
            incomingUserMessage
        )
      : null;

    const sanitizedAssistant = finalParams.assistantMessage
      ? sanitizeMessageForPersistence(
          finalParams.assistantMessage,
          redactionState.knownSecretLiterals
        )
      : null;

    if (sanitizedAssistant) {
      try {
        assertZeroSecretsSerialized(sanitizedAssistant, 'persistAssistantMessage', {
          knownSecretLiterals: redactionState.knownSecretLiterals,
        });
      } catch (leakErr) {
        if (leakErr instanceof SecretLeakError && leakErr.kind === 'forbidden_key_path') {
          await triggerAnswerDisclosureAlert({
            scope: 'tutor',
            surface: 'persistAssistantMessage',
            detectedKeyPath: leakErr.keyPath ?? 'forbidden_key_path',
          }).catch(() => {});
        } else {
          // Do NOT let model-generated ConceptCheck prose literal collisions trip global kill switch
          await recordOperationalTelemetry({
            requestId: activeTurnCtx?.requestId ?? `sec_${turn.id}`,
            traceId: activeTurnCtx?.traceId ?? turn.id,
            learnerId,
            mode: isDebrief ? 'debrief' : 'lesson',
            provider: 'introspect_redaction',
            providerStatus: 'error',
            httpStatus: null,
            latencyMs: 0,
            redactedErrorClass: 'concept_check_literal_leak_blocked',
          }).catch(() => {});
        }
        throw leakErr;
      }
    }

    const assistantMessageText =
      finalParams.status === 'completed' && sanitizedAssistant
        ? JSON.stringify(sanitizedAssistant)
        : null;

    const cleanPartial = currentCleanVisibleText();
    const liveEst = activeTurnCtx ? getLiveEstimatedTokens(activeTurnCtx) : null;
    const estInput = liveEst?.inputTokens ?? latestInitialInputEst;
    const estCompletion = Math.max(
      liveEst?.completionTokens ?? 0,
      cleanPartial ? estimateTokens(cleanPartial) : 0
    );

    const res = await finalizeTutorTurnFenced({
      turnId: turn.id,
      sessionId,
      learnerId,
      logicalTurnId: turn.logicalTurnId,
      expectedGeneration: turn.generation,
      status: finalParams.status,
      finishReason: finalParams.finishReason,
      inputTokens: finalParams.inputTokens,
      completionTokens: finalParams.completionTokens,
      cachedTokens: finalParams.cachedTokens,
      userMessageText,
      assistantMessageText,
      partialAssistantText: cleanPartial || null,
      hasVisibleOutput: hasVisibleWord || Boolean(assistantMessageText),
      estimatedInputTokens: estInput,
      estimatedCompletionTokens: estCompletion > 0 ? estCompletion : null,
      compactionSummary: !isMixedExamTurn && compacted.compacted ? compacted.updatedSummary : null,
    });
    return { committed: res.committed, fenced: res.fenced };
  };

  const originalUiMessages: TutorUIMessage[] = [
    ...committedMessages.map((m) => m.message as TutorUIMessage),
    ...(incomingUserMessage ? [incomingUserMessage as TutorUIMessage] : []),
  ];

  const lessonTaskStatementIds: string[] = (() => {
    if (!lessonLoadedContext) return [];
    const bp = lessonLoadedContext.lesson.blueprint;
    const fit = lessonLoadedContext.lesson.courseFitJson as
      | { skills?: unknown }
      | null
      | undefined;
    if (
      lessonLoadedContext.lesson.homeExamId &&
      fit &&
      Array.isArray(fit.skills) &&
      fit.skills.length > 0
    ) {
      return fit.skills.map(String).filter(Boolean);
    }
    return Array.isArray(bp.task_statement_ids)
      ? bp.task_statement_ids.map(String).filter(Boolean)
      : [];
  })();

  const defaultDrillTaskStatement = resolveConceptCheckFallbackTaskStatement({
    examCode: activeExamCode,
    focusedTaskStatementId: debriefContext?.focusedItem?.primaryTaskStatementId,
    preloadedTaskStatementId: debriefContext?.preloadedItems[0]?.primaryTaskStatementId,
    lessonTaskStatementIds,
    contract: activeExamContract,
  });
  const defaultDrillExamDomain =
    debriefContext?.focusedItem?.domainId ??
    debriefContext?.preloadedItems[0]?.domainId ??
    (activeExamCode === 'ccar-f'
      ? LESSON_EXAM_DOMAIN
      : activeExamContract?.examDomains[0]?.domainId ?? LESSON_EXAM_DOMAIN);
  const conceptCheckTaskStatementSchema = defaultDrillTaskStatement
    ? z
        .string()
        .min(1)
        .max(MAX_TASK_STATEMENT_FILTER_LENGTH)
        .default(defaultDrillTaskStatement)
    : z.string().min(1).max(MAX_TASK_STATEMENT_FILTER_LENGTH).optional();

  const stream = createUIMessageStream<TutorUIMessage>({
    originalMessages: originalUiMessages,
    execute: async ({ writer }) => {
      if (turnSources.changedCitations.length > 0) {
        writer.write({
          type: 'data-citation',
          data: { citations: turnSources.changedCitations },
          transient: true,
        });
      }
      const openedWidgetKinds = new Set<WidgetKind>();
      const practiceIntro = createPracticeIntro(
        isDebrief &&
          mayBringPractice(
            latestUserText,
            lastNonOpenerAssistant ? extractPlainTextFromMessage(lastNonOpenerAssistant.message) : ''
          )
      );
      const openedPractice = new Map<string, PracticeQuestion>();
      const toolCallsRead = createToolCallWatch();
      const emitValidatedA2ui = (payload: DataA2uiPayload) => {
        const redactedPayload = redactSecretsDeep(payload, {
          scrubStrings: true,
          knownSecretLiterals: redactionState.knownSecretLiterals,
        });
        try {
          assertZeroSecretsSerialized(redactedPayload, 'emitValidatedA2ui', {
            allowGradedFeedbackSlice: redactedPayload.widgetKind === 'concept_check',
            knownSecretLiterals: redactionState.knownSecretLiterals,
          });
        } catch (leakErr) {
          if (leakErr instanceof SecretLeakError && leakErr.kind === 'forbidden_key_path') {
            void triggerAnswerDisclosureAlert({
              scope: 'tutor',
              surface: `emitValidatedA2ui:${redactedPayload.widgetKind}`,
              detectedKeyPath: leakErr.keyPath ?? 'forbidden_key_path',
            }).catch(() => {});
          } else {
            void recordOperationalTelemetry({
              requestId: activeTurnCtx?.requestId ?? `sec_${turn.id}`,
              traceId: activeTurnCtx?.traceId ?? turn.id,
              learnerId,
              mode: isDebrief ? 'debrief' : 'lesson',
              provider: 'introspect_redaction',
              providerStatus: 'error',
              httpStatus: null,
              latencyMs: 0,
              redactedErrorClass: 'concept_check_literal_leak_blocked',
            }).catch(() => {});
          }
          throw leakErr;
        }
        openedWidgetKinds.add(redactedPayload.widgetKind);
        if (!turnAbort.signal.aborted) {
          writer.write({
            type: 'data-a2ui',
            data: redactedPayload,
          });
          const pendingNewView = pendingNewViewEmitBySurfaceId.get(redactedPayload.surfaceId);
          if (pendingNewView) {
            pendingNewViewEmitBySurfaceId.delete(redactedPayload.surfaceId);
            writer.write({
              type: 'data-new-view',
              data: pendingNewView,
            });
          }
        }
        if (redactedPayload.placement === 'inline') {
          emittedA2uiForMessage.push(redactedPayload);
        }
      };

      const executeWidgetWithSelfRepair = async <TResult extends Record<string, unknown>>(
        kind: WidgetKind,
        surfaceIdHint: string | undefined,
        runFn: () => Promise<TResult>,
        options?: { isNewView?: boolean }
      ): Promise<Record<string, unknown>> => {
        if (turnAbort.signal.aborted) {
          return { ok: false, aborted: true };
        }

        const countsTowardLessonNewViewCap = !isDebrief && Boolean(options?.isNewView);
        const priorFailures = countsTowardLessonNewViewCap
          ? lessonNewViewFailuresThisTurn
          : (widgetFailuresByKind.get(kind) ?? 0);
        if (priorFailures >= 2) {
          return {
            ok: false,
            retryAllowed: false,
            fallbackActivated: true,
            error: `Validation self-repair already exhausted for ${kind} in this turn.`,
            instruction:
              'Do not call this widget tool again this turn; continue cleanly in plain words.',
          };
        }

        try {
          // Deterministic fault injection for testing 1-retry self-repair & fallback isolation
          // Strictly disabled outside test adapter mode (never active in production/preview).
          if (
            isTestAdaptersEnabled() &&
            requestBody.injectWidgetFault === 'retry_then_succeed' &&
            priorFailures === 0
          ) {
            validateA2uiMessages([
              {
                version: '1.0',
                createSurface: {
                  surfaceId: 'invalid-surface-id',
                  catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
                  components: [],
                },
              },
            ]);
          }
          if (isTestAdaptersEnabled() && requestBody.injectWidgetFault === 'force_fallback') {
            validateA2uiMessages([
              {
                version: '1.0',
                createSurface: {
                  surfaceId: 'invalid-surface-id',
                  catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
                  components: [],
                },
              },
            ]);
          }

          const runResult = await runFn();
          if (runResult.ok !== false) {
            lastWidgetRepairNote = null;
            pendingTagRepairHint = null;
          }
          return runResult;
        } catch (err) {
          if (isTurnFencedError(err)) {
            abortFencedTurn();
            return { ok: false, aborted: true };
          }
          if (err instanceof ExtraWidgetStepCapReachedError) {
            showAnotherWayCapReached = true;
            return {
              ok: false,
              capReached: true,
              instruction: buildStepShowAnotherWayDirective({ capReached: true }),
            };
          }
          const rawReason = err instanceof Error ? err.message : String(err);
          const safeReason = scrubTelemetryString(
            scrubSecretText(rawReason, redactionState.knownSecretLiterals)
          );
          const nextFailures = priorFailures + 1;
          widgetFailuresByKind.set(kind, (widgetFailuresByKind.get(kind) ?? 0) + 1);
          if (countsTowardLessonNewViewCap) {
            lessonNewViewFailuresThisTurn = nextFailures;
          }

          if (nextFailures === 1) {
            lastWidgetRepairNote = { widgetKind: kind, error: safeReason };
            return {
              ok: false,
              retryAllowed: true,
              attempt: 1,
              error: safeReason,
              instruction:
                err instanceof NewViewRefusedError
                  ? safeReason
                  : 'A2UI validation failed on attempt 1. Fix the schema/parameter error and retry ONCE.',
            };
          }

          lastWidgetRepairNote = null;
          pendingTagRepairHint = null;
          // Second failure: leave ALL committed surfaces & drafts untouched, emit data-widget-fallback
          // with static learner-safe copy (never exposing raw internal error text to SSE/DB).
          const fallbackPayload: DataWidgetFallbackPayload = {
            ...(surfaceIdHint ? { surfaceId: surfaceIdHint } : {}),
            widgetKind: kind,
            reason: STATIC_WIDGET_FALLBACK_REASON,
            retriesAttempted: 1,
            canRetry: true,
          };
          emittedFallbacksForMessage.push(fallbackPayload);
          if (!turnAbort.signal.aborted) {
            writer.write({
              type: 'data-widget-fallback',
              data: fallbackPayload,
            });
          }

          return {
            ok: false,
            retryAllowed: false,
            fallbackActivated: true,
            error: safeReason,
            instruction:
              'Widget creation could not complete. Existing surfaces and learner drafts were preserved intact. Do NOT mention any error, widget failure, or retry, and do NOT promise a view—explain the current step\'s idea clearly in plain words using a new example.',
          };
        }
      };

      const checkLessonWidgetCreationGate = () => {
        if (isDebrief) return null;
        if (!isLessonStepView || !showAnotherWayMode) {
          return {
            ok: false,
            blocked: true,
            reason:
              'Widget creation is only enabled on a Lesson step in Show me another way mode. Answer concisely in plain words.',
          };
        }
        if (remainingExtraSlotsForStep() <= 0) {
          showAnotherWayCapReached = true;
          return {
            ok: false,
            capReached: true,
            instruction: buildStepShowAnotherWayDirective({ capReached: true }),
          };
        }
        return null;
      };

      // Synchronously claims a widget-creation slot BEFORE any `await` so parallel tool calls
      // cannot race past per-step or per-turn widget caps (prompt-injection-F9 / show-another-way-F10).
      const claimWidgetCreationSlotSync = ():
        | { ok: true; release: (succeeded: boolean) => void }
        | { ok: false; response: Record<string, unknown> } => {
        if (isDebrief) {
          if (debriefWidgetsCreatedThisTurn + pendingDebriefWidgetSlots >= MAX_DEBRIEF_WIDGETS_PER_TURN) {
            return {
              ok: false,
              response: {
                ok: false,
                retryAllowed: false,
                error: `Maximum ${MAX_DEBRIEF_WIDGETS_PER_TURN} extra practice widgets per turn reached.`,
              },
            };
          }
          pendingDebriefWidgetSlots += 1;
          let released = false;
          return {
            ok: true,
            release: (succeeded: boolean) => {
              if (released) return;
              released = true;
              pendingDebriefWidgetSlots = Math.max(0, pendingDebriefWidgetSlots - 1);
              if (succeeded) debriefWidgetsCreatedThisTurn += 1;
            },
          };
        }
        const blocked = checkLessonWidgetCreationGate();
        if (blocked) {
          return { ok: false, response: blocked };
        }
        pendingLessonExtraSlots += 1;
        let released = false;
        return {
          ok: true,
          release: () => {
            if (released) return;
            released = true;
            pendingLessonExtraSlots = Math.max(0, pendingLessonExtraSlots - 1);
          },
        };
      };

      const recordCreatedLessonExtraSurface = (persisted: {
        surfaceId: string;
        widgetKind: WidgetKind;
        assetId?: string | null;
        beatIndex?: number | null;
        beatId?: string | null;
      }) => {
        if (!isDebrief && !persisted.assetId) {
          if (!currentStepExtraSurfaceIds.has(persisted.surfaceId)) {
            currentStepExtraSurfaceIds.add(persisted.surfaceId);
            currentStepExtraWidgetKinds.push(persisted.widgetKind);
            extraWidgetsCreatedThisTurn += 1;
            const viewInfo: DataNewViewPayload = {
              surfaceId: persisted.surfaceId,
              beatIndex:
                typeof persisted.beatIndex === 'number' && Number.isInteger(persisted.beatIndex)
                  ? persisted.beatIndex
                  : currentBeatIndex,
              beatId: persisted.beatId ?? currentBeat?.beatId ?? null,
            };
            createdLessonViewsThisTurn.push(viewInfo);
            pendingNewViewEmitBySurfaceId.set(persisted.surfaceId, viewInfo);
          }
        }
      };

      const searchSymbolSchema = z.string().min(1).max(MAX_SEARCH_SYMBOL_LENGTH);

      const checkOpenQuestionNotes = (
        notes: Record<string, unknown>,
        target: QuestionOnScreen | null
      ) => {
        if (
          notesGiveOpenAnswerAway({
            notes,
            target,
            questionOnScreen: questionNow,
            learnerText: latestUserText,
          })
        ) {
          return {
            ok: false as const,
            policyRejected: true,
            error:
              'The note judges or repeats an option of a question the learner has not answered. Write about the idea only, or leave the note out.',
          };
        }
        return null;
      };

      const allTools = {
        show_another_way: tool({
          description:
            'Enter visual widget-building mode for the current Lesson step. Call this immediately (without preamble text) whenever the learner asks to draw, visualize, show another way, walk through a scenario interactively, take a quick check or quiz, or open/reopen any widget (config inspector, diagram, simulation, scenario walkthrough, or quick check). Do NOT call this for ordinary text Q&A or documentation lookups.',
          inputSchema: z.object({
            preferredWidgetKind: z
              .enum([
                'architecture_diagram',
                'simulation_lab',
                'config_inspector',
                'scenario_walkthrough',
                'concept_check',
              ])
              .optional()
              .describe(
                'Set ONLY when the learner explicitly asked for a specific kind (e.g. diagram/draw -> architecture_diagram, config inspector -> config_inspector, walkthrough -> scenario_walkthrough, simulation -> simulation_lab, quiz/check -> concept_check). Omit when they asked generally for another way.'
              ),
            learnerGoal: z
              .string()
              .max(240)
              .optional()
              .describe('Short summary of what the learner asked to see.'),
          }),
          execute: async (input) => {
            if (turnAbort.signal.aborted) {
              return { ok: false, aborted: true };
            }
            if (!isLessonStepView) {
              return {
                ok: false,
                blocked: true,
                instruction:
                  'Extra widgets are only available on teaching steps. Answer clearly in plain words.',
              };
            }
            const capReached = remainingExtraSlotsForStep() <= 0;
            activeShowAnotherWayDirective = buildStepShowAnotherWayDirective({
              capReached,
              preferredWidgetKind: input.preferredWidgetKind,
            });
            if (capReached) {
              showAnotherWayCapReached = true;
              showAnotherWayMode = false;
              return {
                ok: false,
                capReached: true,
                existingExtraWidgetKinds: [...currentStepExtraWidgetKinds],
                instruction: activeShowAnotherWayDirective,
              };
            }
            // The larger amount is reserved before the turn uses the tier, effort and output limit
            // of "Show me another way". If the limits refuse it, the Tutor answers in words.
            const raiseReservation = activeTurnCtx?.raiseReservation;
            if (raiseReservation && !(await raiseReservation('show_another_way').catch(() => false))) {
              activeShowAnotherWayDirective = null;
              showAnotherWayCapReached = true;
              showAnotherWayMode = false;
              return { ok: false, instruction: SHOW_ANOTHER_WAY_WORDS_ONLY_CLOSING_INSTRUCTION };
            }
            showAnotherWayMode = true;
            showAnotherWayCapReached = false;
            currentTurnKind = 'show_another_way';
            if (activeTurnCtx) {
              activeTurnCtx.effectiveTurnKind = 'show_another_way';
              // The handoff itself is hidden. If the next request fails, for example because only
              // Ultra is down, the Learner still gets the outage notice and not a broken reply.
              if (!hasVisibleWord) activeTurnCtx.hasPublicOutput = false;
            }
            return {
              ok: true,
              mode: 'show_another_way',
              remainingExtraSlots: remainingExtraSlotsForStep(),
              currentStepTitle,
              authoredWidgetKinds: authoredWidgetKindsOnStep,
              existingExtraWidgetKinds: [...currentStepExtraWidgetKinds],
              preferredWidgetKind: input.preferredWidgetKind ?? null,
              instruction: activeShowAnotherWayDirective,
            };
          },
        }),

        search_docs: tool({
          description: buildSearchDocsToolDescription(
            promptExamInput ?? { examCode: activeExamCode }
          ),
          inputSchema: z.object({
            query: z.string().min(2).max(300),
            examDomain: z.string().trim().min(1).max(64).optional(),
            taskStatement: z
              .string()
              .trim()
              .min(1)
              .max(MAX_TASK_STATEMENT_FILTER_LENGTH)
              .optional(),
            productArea: z.enum(PRODUCT_AREAS).optional(),
            symbols: z
              .union([z.array(searchSymbolSchema).max(6), searchSymbolSchema])
              .optional(),
            topK: z.number().int().min(1).max(8).default(5),
          }),
          execute: async (input, { toolCallId }) => {
            const buildSearchFollowUpInstruction = (handles: string[]) => {
              if (handles.length === 0) {
                return `Nothing was found. Say in one sentence that you can't confirm the detail, then help with what you can. Do not mention the search.`;
              }
              const found = `These passages were found: ${handles.join(', ')}.`;
              if (showAnotherWayMode && extraWidgetsCreatedThisTurn === 0 && remainingExtraSlotsForStep() > 0) {
                return `${found} Now build the widget using one of the typed open_* tools, then write a 1–2 sentence introduction.`;
              }
              return `${found} Do not call search_docs again unless another distinct rule is missing; write your concise learner-facing answer now. Put a mark such as ${handles[0]} only on a sentence that this passage itself states. If none of them states the exact detail, say in one sentence that you can't confirm it, without mentioning the search.`;
            };

            const normalizedQuery = input.query.trim().toLowerCase().replace(/\s+/g, ' ');
            const runSerialized = async () => {
              if (turnAbort.signal.aborted) {
                return { ok: false as const, aborted: true, results: [] };
              }
              const duplicateQuery =
                verifiedSearchEvidence.length > 0 && seenSearchQueries.has(normalizedQuery);
              if (searchDegraded || searchAttempts >= 2 || duplicateQuery) {
                const handles = verifiedSearchEvidence.map((item) => item.handle);
                if (verifiedSearchEvidence.length > 0) {
                  return {
                    ok: true as const,
                    alreadyLoaded: true as const,
                    resultCount: verifiedSearchEvidence.length,
                    citationHandles: handles,
                    instruction: buildSearchFollowUpInstruction(handles),
                    results: verifiedSearchEvidence.map(({ passage: _passage, ...hit }) => hit),
                  };
                }
                return {
                  ok: false as const,
                  skipped: true,
                  instruction:
                    'Use available verified evidence. If it does not support a claim, say so.',
                  results: [],
                };
              }
              seenSearchQueries.add(normalizedQuery);
              searchDocsCalledThisTurn = true;
              searchAttempts += 1;
              const searchStartMs = performance.now();
              const telemetryMode = isDebrief ? 'debrief' : 'lesson';
              try {
                const searchRes = await searchOfficialDocs(
                  {
                    query: input.query,
                    examDomain: input.examDomain,
                    taskStatement: input.taskStatement,
                    productArea: input.productArea,
                    symbols: typeof input.symbols === 'string' ? [input.symbols] : input.symbols,
                    mode: 'rrf2',
                    topK: input.topK ?? 5,
                    expandNeighbors: true,
                    namespace: resolvedNamespace,
                    examCode: activeExamCode,
                    ...(activeExamContract ? { contract: activeExamContract } : {}),
                  },
                  {
                    ruTracking: { learnerId },
                  }
                );

                if (searchRes.degraded) {
                  searchDegraded = true;
                  const reason =
                    searchRes.degradationReason === 'pinecone_ru_capped'
                      ? 'pinecone_ru_capped'
                      : 'pinecone_unavailable';
                  const degradation = buildPineconeDegradationPayload({
                    reason,
                    savedCitationsAvailable: currentCitations.length,
                  });

                  await recordOperationalTelemetry({
                    requestId: `pinecone_${turn.id}_${crypto.randomUUID().slice(0, 8)}`,
                    traceId: turn.id,
                    learnerId,
                    mode: telemetryMode,
                    provider: 'pinecone',
                    providerStatus: reason === 'pinecone_ru_capped' ? 'degraded' : 'unavailable',
                    httpStatus: reason === 'pinecone_ru_capped' ? 429 : 503,
                    latencyMs: Math.round(searchRes.pineconeMs || performance.now() - searchStartMs),
                    redactedErrorClass: reason,
                  }).catch(() => {});

                  if (reason === 'pinecone_unavailable') {
                    await evaluateDependencyOutageAlert({ provider: 'pinecone' }).catch(() => {});
                  }

                  return {
                    ok: false as const,
                    degraded: true,
                    unavailable: true,
                    degradationCode: degradation.code,
                    degradationReason: reason,
                    savedCitationsAvailable: currentCitations.length,
                    error: searchRes.degradationMessage ?? degradation.message,
                    resultCount: 0,
                    results: [],
                  };
                }

                await recordOperationalTelemetry({
                  requestId: `pinecone_${turn.id}_${crypto.randomUUID().slice(0, 8)}`,
                  traceId: turn.id,
                  learnerId,
                  mode: telemetryMode,
                  provider: 'pinecone',
                  providerStatus: 'ok',
                  httpStatus: 200,
                  latencyMs: Math.round(searchRes.pineconeMs || performance.now() - searchStartMs),
                  redactedErrorClass: null,
                }).catch(() => {});

                await assertTurnNotFenced();
                const upserted = await upsertTutorSessionCitations(
                  sessionId,
                  searchRes.chunks,
                  'search_docs',
                  resolvedCorpusVersion,
                  { fencedTurn }
                );
                // Filter upserted.allCitations via active-exam Part 2 policy BEFORE updating
                // currentCitations, emitting data-citation, or admitting search results so
                // search_docs never re-introduces disallowed Home Course citations while Neon
                // citation rows stay untouched (#212).
                const allowedAllCitations = activeTurnCitationFilter
                  ? filterCitationsForTurn(upserted.allCitations, activeTurnCitationFilter)
                  : upserted.allCitations;
                const allowedPassages = activeTurnCitationFilter
                  ? filterPassagesByAllowedCitations(upserted.passages, allowedAllCitations)
                  : upserted.passages;
                const allowedResolvedByChunk = activeTurnCitationFilter
                  ? upserted.resolvedByChunk.filter(({ citation }) =>
                      isCitationAllowedForTurn(citation, activeTurnCitationFilter)
                    )
                  : upserted.resolvedByChunk;
                currentCitations = allowedAllCitations;
                currentPassages = allowedPassages;

                if (!turnAbort.signal.aborted) {
                  writer.write({
                    type: 'data-citation',
                    data: { citations: allowedAllCitations },
                    transient: true,
                  });
                }

                const results = allowedResolvedByChunk.map(({ chunk, citation }) => ({
                  citationIndex: citation.index,
                  handle: `[${citation.index}]`,
                  docTitle: citation.docTitle,
                  docSlug: citation.docSlug,
                  headingPath: citation.headingPath,
                  corpusVersion: citation.corpusVersion,
                  scopeStatus: chunk.scopeStatus,
                  snippet: chunk.chunkText.slice(0, 750),
                }));

                const admitted = sourceBudget.admit(
                  foundPassages(
                    allowedResolvedByChunk.slice(0, MAX_MODEL_SEARCH_HITS),
                    allowedPassages
                  )
                );
                const evidence = [...admitted].map(([index, parts]): SearchEvidence => {
                  const result = results.find((r) => r.citationIndex === index)!;
                  return {
                    handle: result.handle,
                    heading: result.headingPath.slice(0, 140),
                    scopeStatus: result.scopeStatus,
                    passage: joinPassage(parts),
                  };
                });
                searchEvidenceByCall.set(toolCallId, evidence);
                for (const hit of evidence) {
                  const known = verifiedSearchEvidence.find((item) => item.handle === hit.handle);
                  if (!known) {
                    verifiedSearchEvidence.push({ ...hit });
                  } else if (hit.passage) {
                    known.passage = [known.passage, hit.passage].filter(Boolean).join('\n\n');
                  }
                }

                const citationHandles = evidence.map((hit) => hit.handle);
                return {
                  ok: true as const,
                  alreadyLoaded: false as const,
                  resolvedNamespace: searchRes.resolvedNamespace,
                  unscopedRetryUsed: searchRes.unscopedRetryUsed,
                  rejectedUnallowlistedCount: upserted.rejectedCount,
                  resultCount: results.length,
                  citationHandles,
                  instruction: buildSearchFollowUpInstruction(
                    verifiedSearchEvidence.map((item) => item.handle)
                  ),
                  results,
                };
              } catch (err) {
                if (isTurnFencedError(err)) {
                  abortFencedTurn();
                  return { ok: false as const, aborted: true, results: [] };
                }
                searchDegraded = true;
                const redactedClass = normalizeRedactedErrorClass(err);
                console.warn('[tutor-turn-engine] search_docs unavailable:', redactedClass);
                await recordOperationalTelemetry({
                  requestId: `pinecone_${turn.id}_${crypto.randomUUID().slice(0, 8)}`,
                  traceId: turn.id,
                  learnerId,
                  mode: telemetryMode,
                  provider: 'pinecone',
                  providerStatus: 'unavailable',
                  httpStatus: 503,
                  latencyMs: Math.round(performance.now() - searchStartMs),
                  redactedErrorClass: redactedClass,
                }).catch(() => {});
                await evaluateDependencyOutageAlert({ provider: 'pinecone' }).catch(() => {});
                const degradation = buildPineconeDegradationPayload({
                  reason: 'pinecone_unavailable',
                  savedCitationsAvailable: currentCitations.length,
                });
                return {
                  ok: false as const,
                  degraded: true,
                  unavailable: true,
                  degradationCode: degradation.code,
                  degradationReason: 'pinecone_unavailable',
                  savedCitationsAvailable: currentCitations.length,
                  error: degradation.message,
                  results: [],
                };
              }
            };

            if (turnAbort.signal.aborted) {
              return { ok: false as const, aborted: true, results: [] };
            }

            searchDocsCalledThisTurn = true;
            const nextRun = searchQueue.then(runSerialized, runSerialized);
            searchQueue = nextRun.then(
              () => undefined,
              () => undefined
            );
            return nextRun;
          },
          toModelOutput: ({ toolCallId, output }) =>
            output.ok
              ? {
                  type: 'json',
                  value: {
                    ok: true,
                    ...(output.alreadyLoaded ? { alreadyLoaded: true } : {}),
                    resultCount: output.resultCount,
                    citationHandles: output.citationHandles,
                    instruction: output.instruction,
                    results: output.alreadyLoaded
                      ? output.results
                      : (searchEvidenceByCall.get(toolCallId)?.map(toModelEvidence) ??
                        shortSearchEvidence(output.results)),
                  },
                }
              : { type: 'json', value: output },
        }),

        // 1. open_config_inspector (Stage)
        open_config_inspector: tool({
          description:
            'Open a persistent Stage ConfigInspector widget displaying editable multi-file config tabs across the 8 config formats (mcp_json, claude_md, rules_md, claude_json, hooks_json, settings_json, review_md, tool_schema_json) with optional reference files for deterministic local validation and diffing. EVERY tab fileKind and format MUST be one of those 8 config formats — NEVER add .py/.sh/.ts script tabs or invent values like "tools" or "json". Keep tutorAnnotation <= 550 chars and hint <= 450 chars. Include loaded official source indices supporting the exercise.',
          inputSchema: z.object({
            surfaceId: z.string().min(1).max(60).optional(),
            title: z.string().min(2).max(120),
            subtitle: z.string().max(240).optional(),
            configFormat: z
              .enum([
                'json',
                'markdown',
                'yaml',
                'mcp_json',
                'claude_md',
                'rules_md',
                'claude_json',
                'hooks_json',
                'settings_json',
                'review_md',
                'tool_schema_json',
              ])
              .default('json'),
            tabs: z
              .array(
                z.object({
                  id: z.string().min(1).max(48),
                  label: z.string().min(1).max(80),
                  path: z.string().min(1).max(160).optional(),
                  fileKind: z
                    .enum([
                      'mcp_json',
                      'claude_md',
                      'rules_md',
                      'claude_json',
                      'hooks_json',
                      'settings_json',
                      'review_md',
                      'tool_schema_json',
                    ])
                    .optional(),
                  format: z
                    .enum([
                      'mcp_json',
                      'claude_md',
                      'rules_md',
                      'claude_json',
                      'hooks_json',
                      'settings_json',
                      'review_md',
                      'tool_schema_json',
                    ])
                    .optional(),
                  language: z
                    .enum(['json', 'markdown', 'yaml', 'typescript', 'python'])
                    .optional(),
                  content: z.string().min(1).max(12000),
                  referenceContent: z.string().max(12000).optional(),
                  summary: z.string().max(300).optional(),
                })
              )
              .min(1)
              .max(10),
            referenceFiles: z.record(z.string(), z.string().max(12000)).optional(),
            activeTab: z.string().max(48).optional(),
            activeFileId: z.string().max(48).optional(),
            tutorAnnotation: z.string().max(MAX_CONFIG_ANNOTATION_LENGTH).optional(),
            hint: z.string().max(500).optional(),
            citations: z.array(z.number().int().positive()).max(8).optional(),
          }),
          execute: async (input) => {
            const noteRejection = checkOpenQuestionNotes(
              { tutorAnnotation: input.tutorAnnotation, hint: input.hint },
              null
            );
            if (noteRejection) return noteRejection;
            const slot = claimWidgetCreationSlotSync();
            if (!slot.ok) return slot.response;
            const targetSurfaceId = resolveNewSurfaceId(
              input.surfaceId,
              'cfg',
              'stage',
              'config_inspector'
            );
            let succeeded = false;
            try {
              const res = await executeWidgetWithSelfRepair(
                'config_inspector',
                targetSurfaceId,
                async () => {
                  if (!isDebrief) {
                    assertNewViewMayBeShown(
                      { kind: 'config_inspector', input },
                      newViewCheckContext
                    );
                  }
                  const citations = filterAllowedWidgetCitationIndices(input.citations);
                  const compiled = compileConfigInspectorSurface({
                    surfaceId: targetSurfaceId,
                    useStagePrefix: true,
                    sessionId,
                    title: input.title,
                    subtitle: input.subtitle,
                    configFormat: input.configFormat,
                    tabs: input.tabs,
                    referenceFiles: input.referenceFiles,
                    activeTab: input.activeTab,
                    activeFileId: input.activeFileId,
                    tutorAnnotation: input.tutorAnnotation,
                    hint: input.hint,
                    citations,
                  });

                  const scrubbedMessage = redactSecretsDeep(compiled.createSurfaceMessage, {
                    scrubStrings: true,
                    knownSecretLiterals: redactionState.knownSecretLiterals,
                  });
                  const scrubbedState = redactSecretsDeep(compiled.state, {
                    scrubStrings: true,
                    knownSecretLiterals: redactionState.knownSecretLiterals,
                  });

                  await assertTurnNotFenced();
                  const persisted = await upsertProductionSurface({
                    sessionId,
                    fencedTurn,
                    surfaceId: compiled.surfaceId,
                    placement: 'stage',
                    widgetKind: 'config_inspector',
                    title: compiled.title,
                    createSurfaceMessage: scrubbedMessage,
                    state: scrubbedState,
                    serverSecrets:
                      'serverSecrets' in compiled
                        ? (compiled as { serverSecrets?: Record<string, unknown> | null }).serverSecrets
                        : undefined,
                    activateStageTab: true,
                    beatIndex: !isDebrief ? currentBeatIndex : null,
                    beatId: !isDebrief ? (currentBeat?.beatId ?? null) : null,
                    maxExtraPerStep: !isDebrief ? MAX_EXTRA_WIDGETS_PER_STEP : undefined,
                  });

                  recordCreatedLessonExtraSurface(persisted);
                  if (!isDebrief) {
                    finishedNewViewsThisTurn.push(
                      describeFinishedView({ kind: 'config_inspector', input })
                    );
                  }
                  emitValidatedA2ui({
                    surfaceId: persisted.surfaceId,
                    placement: persisted.placement,
                    widgetKind: persisted.widgetKind,
                    title: persisted.title,
                    revision: persisted.revision,
                    ...(persisted.beatIndex !== undefined ? { beatIndex: persisted.beatIndex } : {}),
                    ...(persisted.beatId !== undefined ? { beatId: persisted.beatId } : {}),
                    messages: [persisted.createSurfaceMessage],
                  });

                  succeeded = true;
                  return {
                    ok: true,
                    surfaceId: persisted.surfaceId,
                    placement: persisted.placement,
                    widgetKind: persisted.widgetKind,
                    revision: persisted.revision,
                    citations,
                  };
                },
                { isNewView: true }
              );
              return res;
            } finally {
              slot.release(succeeded);
            }
          },
        }),

        // 2. open_architecture_diagram (Stage)
        open_architecture_diagram: tool({
          description:
            'Open a read-only Stage ArchitectureDiagram supporting dag_lr, dag_tb, or sequence layouts with trace highlights and element-scoped Ask Tutor. Use only roles (user, agent, hook, tool, human, policy) and edge/message kinds (allow, deny, normalize, escalate, data); keep tutorAnnotation <= 550 chars.',
          inputSchema: z.object({
            surfaceId: z.string().min(1).max(60).optional(),
            title: z.string().min(2).max(120),
            subtitle: z.string().max(240).optional(),
            layout: z.enum(['dag_lr', 'dag_tb', 'sequence']).default('dag_lr'),
            nodes: z
              .array(
                z.object({
                  id: z.string().min(1).max(48),
                  label: z.string().min(1).max(120),
                  role: z.enum(['user', 'agent', 'hook', 'tool', 'human', 'policy']),
                  detail: z.string().max(300).optional(),
                })
              )
              .optional(),
            edges: z
              .array(
                z.object({
                  id: z.string().max(60).optional(),
                  from: z.string().min(1).max(48),
                  to: z.string().min(1).max(48),
                  label: z.string().min(1).max(160),
                  kind: z.enum(['allow', 'deny', 'normalize', 'escalate', 'data']),
                })
              )
              .optional(),
            participants: z
              .array(
                z.object({
                  id: z.string().min(1).max(48),
                  label: z.string().min(1).max(120),
                  role: z.enum(['user', 'agent', 'hook', 'tool', 'human', 'policy']),
                  detail: z.string().max(300).optional(),
                })
              )
              .optional(),
            messages: z
              .array(
                z.object({
                  id: z.string().min(1).max(48),
                  from: z.string().min(1).max(48),
                  to: z.string().min(1).max(48),
                  label: z.string().min(1).max(180),
                  kind: z.enum(['allow', 'deny', 'normalize', 'escalate', 'data']),
                  detail: z.string().max(300).optional(),
                })
              )
              .optional(),
            activeTraceNodeIds: z.array(z.string().max(48)).max(12).optional(),
            activeTraceEdgeIds: z.array(z.string().max(60)).max(16).optional(),
            tutorAnnotation: z.string().max(600).optional(),
            citations: z.array(z.number().int().positive()).max(8).optional(),
          }),
          execute: async (input) => {
            const noteRejection = checkOpenQuestionNotes(
              { tutorAnnotation: input.tutorAnnotation },
              null
            );
            if (noteRejection) return noteRejection;
            const slot = claimWidgetCreationSlotSync();
            if (!slot.ok) return slot.response;
            const targetSurfaceId = resolveNewSurfaceId(
              input.surfaceId,
              'arch',
              'stage',
              'architecture_diagram'
            );
            let succeeded = false;
            try {
              return await executeWidgetWithSelfRepair(
                'architecture_diagram',
                targetSurfaceId,
                async () => {
                  if (!isDebrief) {
                    assertNewViewMayBeShown(
                      { kind: 'architecture_diagram', input },
                      newViewCheckContext
                    );
                  }
                  const citations =
                    input.citations !== undefined
                      ? filterAllowedWidgetCitationIndices(input.citations)
                      : undefined;
                  const compiled = compileArchitectureDiagramSurface({
                    surfaceId: targetSurfaceId,
                    useStagePrefix: true,
                    title: input.title,
                    subtitle: input.subtitle,
                    layout: input.layout,
                    nodes: input.nodes,
                    edges: input.edges,
                    participants: input.participants,
                    messages: input.messages,
                    activeTraceNodeIds: input.activeTraceNodeIds,
                    activeTraceEdgeIds: input.activeTraceEdgeIds,
                    tutorAnnotation: input.tutorAnnotation,
                    citations,
                  });

                  const scrubbedMessage = redactSecretsDeep(compiled.createSurfaceMessage, {
                    scrubStrings: true,
                    knownSecretLiterals: redactionState.knownSecretLiterals,
                  });
                  const scrubbedState = redactSecretsDeep(compiled.state, {
                    scrubStrings: true,
                    knownSecretLiterals: redactionState.knownSecretLiterals,
                  });

                  await assertTurnNotFenced();
                  const persisted = await upsertProductionSurface({
                    sessionId,
                    fencedTurn,
                    surfaceId: compiled.surfaceId,
                    placement: 'stage',
                    widgetKind: 'architecture_diagram',
                    title: compiled.title,
                    createSurfaceMessage: scrubbedMessage,
                    state: scrubbedState,
                    activateStageTab: true,
                    beatIndex: !isDebrief ? currentBeatIndex : null,
                    beatId: !isDebrief ? (currentBeat?.beatId ?? null) : null,
                    maxExtraPerStep: !isDebrief ? MAX_EXTRA_WIDGETS_PER_STEP : undefined,
                  });

                  recordCreatedLessonExtraSurface(persisted);
                  if (!isDebrief) {
                    finishedNewViewsThisTurn.push(
                      describeFinishedView({
                        kind: 'architecture_diagram',
                        input,
                      })
                    );
                  }
                  emitValidatedA2ui({
                    surfaceId: persisted.surfaceId,
                    placement: persisted.placement,
                    widgetKind: persisted.widgetKind,
                    title: persisted.title,
                    revision: persisted.revision,
                    ...(persisted.beatIndex !== undefined ? { beatIndex: persisted.beatIndex } : {}),
                    ...(persisted.beatId !== undefined ? { beatId: persisted.beatId } : {}),
                    messages: [persisted.createSurfaceMessage],
                  });

                  succeeded = true;
                  return {
                    ok: true,
                    surfaceId: persisted.surfaceId,
                    placement: persisted.placement,
                    widgetKind: persisted.widgetKind,
                    layout: input.layout,
                    revision: persisted.revision,
                  };
                },
                { isNewView: true }
              );
            } finally {
              slot.release(succeeded);
            }
          },
        }),

        // 3. open_simulation_lab (Stage — exam-aware simulation archetypes)
        open_simulation_lab: tool({
          description: buildSimulationLabToolDescription(activeExamCode),
          inputSchema: z.object({
            surfaceId: z.string().min(1).max(60).optional(),
            archetype: z
              .enum([
                'agentic_loop',
                'hook_lifecycle',
                'tool_choice_router',
                'context_compaction',
                'validation_retry',
              ])
              .default('hook_lifecycle'),
            title: z.string().min(2).max(120).optional(),
            scenarioSummary: z.string().min(10).max(600).optional(),
            tutorAnnotation: z.string().max(600).optional(),
            citations: z.array(z.number().int().positive()).max(8).optional(),
          }),
          execute: async (input) => {
            const noteRejection = checkOpenQuestionNotes(
              { tutorAnnotation: input.tutorAnnotation },
              null
            );
            if (noteRejection) return noteRejection;
            const slot = claimWidgetCreationSlotSync();
            if (!slot.ok) return slot.response;
            const targetSurfaceId = resolveNewSurfaceId(
              input.surfaceId,
              `sim_${input.archetype.slice(0, 6)}`,
              'stage',
              'simulation_lab'
            );
            const targetIdHint = targetSurfaceId || `stage_sim_${input.archetype}`;
            let succeeded = false;
            try {
              return await executeWidgetWithSelfRepair(
                'simulation_lab',
                targetIdHint,
                async () => {
                  let compiled: {
                    surfaceId: string;
                    title: string;
                    createSurfaceMessage: Record<string, unknown>;
                    state: Record<string, unknown>;
                  };
                  let finishedSim: FinishedView | null = null;

                  if (!isDebrief) {
                    const simLookup = simulatorForStep(
                      input.archetype,
                      currentStepSimulatorSpec(),
                      releaseSimulatorAssets
                    );
                    if (!simLookup.ok) {
                      throw new NewViewRefusedError([
                        { code: 'simulator_not_allowed', message: simLookup.reason },
                      ]);
                    }
                    finishedSim = describeFinishedView({
                      kind: 'simulation_lab',
                      asset: simLookup.asset,
                    });
                    const simProblems: ViewProblem[] = [
                      ...checkViewText(
                        input.tutorAnnotation,
                        finishedSim,
                        '"tutorAnnotation"',
                        openQuestionsOnPage
                      ),
                    ];
                    if (input.tutorAnnotation?.trim()) {
                      simProblems.push(
                        ...checkTutorAnnotationScope(
                          input.tutorAnnotation,
                          newViewCheckContext,
                          simLookup.asset.asset_id
                        )
                      );
                    }
                    const simHeight = estimateSimulationOpeningHeight(simLookup.asset, {
                      tutorAnnotation: input.tutorAnnotation,
                    });
                    if (simHeight.totalPx > WIDGET_MAX_DEFAULT_HEIGHT_PX - HEIGHT_MARGIN_PX) {
                      simProblems.push({
                        code: 'too_tall',
                        message: input.tutorAnnotation?.trim()
                          ? `This view would open at about ${Math.round(simHeight.totalPx)} px (limit ${WIDGET_MAX_DEFAULT_HEIGHT_PX} px). Leave out tutorAnnotation when opening this simulator so it fits cleanly.`
                          : `This view would open at about ${Math.round(simHeight.totalPx)} px (limit ${WIDGET_MAX_DEFAULT_HEIGHT_PX} px). Pick a more compact view kind for this step.`,
                      });
                    }
                    if (simProblems.length > 0) {
                      throw new NewViewRefusedError(simProblems);
                    }
                    const allowedSimCitations = filterAllowedWidgetCitationIndices(input.citations);
                    const authoredCompiled = compileAuthoredWidgetAsset({
                      asset: { ...simLookup.asset, asset_id: targetSurfaceId || `sim_${input.archetype}` },
                      sessionId,
                      citationIndices: allowedSimCitations,
                    });
                    if (input.tutorAnnotation?.trim()) {
                      const patched = applyAllowlistedPatch(
                        authoredCompiled.createSurfaceMessage,
                        { tutorAnnotation: input.tutorAnnotation.trim() },
                        { widgetKind: 'simulation_lab' }
                      );
                      compiled = {
                        surfaceId: authoredCompiled.surfaceId,
                        title: authoredCompiled.title,
                        createSurfaceMessage: patched.nextCreateSurfaceMessage,
                        state: patched.nextState,
                      };
                    } else {
                      compiled = {
                        surfaceId: authoredCompiled.surfaceId,
                        title: authoredCompiled.title,
                        createSurfaceMessage: authoredCompiled.createSurfaceMessage,
                        state: authoredCompiled.state,
                      };
                    }
                  } else {
                    const allowedSimCitations =
                      input.citations !== undefined
                        ? filterAllowedWidgetCitationIndices(input.citations)
                        : undefined;
                    compiled = compileSimulationLabSurface({
                      surfaceId: targetSurfaceId || `sim_${input.archetype}`,
                      useStagePrefix: true,
                      archetype: input.archetype,
                      title: input.title,
                      scenarioSummary: input.scenarioSummary,
                      config: input.archetype === 'hook_lifecycle' ? DEFAULT_SIMULATION_CONFIG : undefined,
                      tutorAnnotation: input.tutorAnnotation,
                      citations: allowedSimCitations,
                    });
                  }

                  const scrubbedMessage = redactSecretsDeep(compiled.createSurfaceMessage, {
                    scrubStrings: true,
                    knownSecretLiterals: redactionState.knownSecretLiterals,
                  });
                  const scrubbedState = redactSecretsDeep(compiled.state, {
                    scrubStrings: true,
                    knownSecretLiterals: redactionState.knownSecretLiterals,
                  });

                  await assertTurnNotFenced();
                  const persisted = await upsertProductionSurface({
                    sessionId,
                    fencedTurn,
                    surfaceId: compiled.surfaceId,
                    placement: 'stage',
                    widgetKind: 'simulation_lab',
                    title: compiled.title,
                    createSurfaceMessage: scrubbedMessage,
                    state: scrubbedState,
                    activateStageTab: true,
                    beatIndex: !isDebrief ? currentBeatIndex : null,
                    beatId: !isDebrief ? (currentBeat?.beatId ?? null) : null,
                    maxExtraPerStep: !isDebrief ? MAX_EXTRA_WIDGETS_PER_STEP : undefined,
                  });

                  recordCreatedLessonExtraSurface(persisted);
                  if (!isDebrief && finishedSim) {
                    finishedNewViewsThisTurn.push(finishedSim);
                  }
                  emitValidatedA2ui({
                    surfaceId: persisted.surfaceId,
                    placement: persisted.placement,
                    widgetKind: persisted.widgetKind,
                    title: persisted.title,
                    revision: persisted.revision,
                    ...(persisted.beatIndex !== undefined ? { beatIndex: persisted.beatIndex } : {}),
                    ...(persisted.beatId !== undefined ? { beatId: persisted.beatId } : {}),
                    messages: [persisted.createSurfaceMessage],
                  });

                  succeeded = true;
                  return {
                    ok: true,
                    surfaceId: persisted.surfaceId,
                    archetype: input.archetype,
                    placement: persisted.placement,
                    widgetKind: persisted.widgetKind,
                    revision: persisted.revision,
                  };
                },
                { isNewView: true }
              );
            } finally {
              slot.release(succeeded);
            }
          },
        }),

        // 4. open_scenario_walkthrough (Stage)
        open_scenario_walkthrough: tool({
          description:
            'Open a persistent Stage ScenarioWalkthrough widget with multi-stage authored branching enterprise decisions, deterministic consequences, trade-off notes, and risk levels. EVERY stage MUST include a non-empty choices array (2-3 choices, each with consequenceMarkdown and riskLevel "low", "medium", or "high") and rightChoiceId (for server checks, stripped before browser sees it, never higher riskLevel than a wrong choice); keep to at most 2 concise stages (decisions) so every stage has complete choices, and keep tutorAnnotation/explanationNote <= 550 chars. Never refer to choices by letter or position in consequences, trade-off notes or explanations: choices are shuffled on screen, so name what the choice does.',
          inputSchema: z.object({
            surfaceId: z.string().min(1).max(60).optional(),
            scenarioId: z.string().min(1).max(60).optional(),
            title: z.string().min(2).max(120),
            subtitle: z.string().max(240).optional(),
            stages: z
              .array(
                z
                  .object({
                    stageId: z.string().min(1).max(48),
                    title: z.string().min(1).max(120).optional(),
                    prompt: z.string().min(5).max(1200).optional(),
                    promptMarkdown: z.string().min(5).max(1200).optional(),
                    contextNote: z.string().max(500).optional(),
                    rightChoiceId: z.string().min(1).max(48).optional(),
                    choices: z
                      .array(
                        z
                          .object({
                            choiceId: z.string().min(1).max(48),
                            label: z.string().min(2).max(240),
                            summary: z.string().max(320).optional(),
                            consequence: z.string().min(5).max(800).optional(),
                            consequenceMarkdown: z.string().min(5).max(800).optional(),
                            tradeoffNote: z.string().max(500).optional(),
                            riskLevel: z.enum(['low', 'medium', 'high']).optional(),
                            citations: z
                              .array(z.union([z.string().max(32), z.number().int().positive()]))
                              .max(6)
                              .optional(),
                            nextStageId: z.string().max(48).nullable().optional(),
                          })
                          .refine(
                            (c) => Boolean(c.consequence?.trim() || c.consequenceMarkdown?.trim()),
                            { message: 'Each choice requires consequence or consequenceMarkdown' }
                          )
                      )
                      .min(2)
                      .max(5),
                  })
                  .refine((s) => Boolean(s.prompt?.trim() || s.promptMarkdown?.trim()), {
                    message: 'Each stage requires prompt or promptMarkdown',
                  })
              )
              .min(1)
              .max(10),
            tutorAnnotation: z.string().max(600).optional(),
            explanationNote: z.string().max(600).optional(),
            hint: z.string().max(500).optional(),
            citations: z.array(z.number().int().positive()).max(8).optional(),
          }),
          execute: async (input) => {
            const noteRejection = checkOpenQuestionNotes(
              {
                tutorAnnotation: input.tutorAnnotation,
                explanationNote: input.explanationNote,
                hint: input.hint,
              },
              null
            );
            if (noteRejection) return noteRejection;
            const slot = claimWidgetCreationSlotSync();
            if (!slot.ok) return slot.response;
            const targetSurfaceId = resolveNewSurfaceId(
              input.surfaceId,
              'scn',
              'stage',
              'scenario_walkthrough'
            );
            let succeeded = false;
            try {
              return await executeWidgetWithSelfRepair(
                'scenario_walkthrough',
                targetSurfaceId,
                async () => {
                  let finishedWalkthrough: FinishedView | null = null;
                  if (!isDebrief) {
                    assertNewViewMayBeShown(
                      { kind: 'scenario_walkthrough', input },
                      newViewCheckContext
                    );
                    finishedWalkthrough = describeFinishedView({
                      kind: 'scenario_walkthrough',
                      input,
                    });
                  }
                  const publicInput = withoutRightChoices(input);
                  const filteredWalkthroughCitations =
                    publicInput.citations !== undefined
                      ? filterAllowedWidgetCitationIndices(publicInput.citations)
                      : undefined;
                  const filteredStages = publicInput.stages.map((stage) => ({
                    ...stage,
                    choices: stage.choices.map((choice) =>
                      choice.citations !== undefined
                        ? {
                            ...choice,
                            citations: filterAllowedChoiceCitations(choice.citations),
                          }
                        : choice
                    ),
                  }));
                  const compiled = compileScenarioWalkthroughSurface({
                    surfaceId: targetSurfaceId,
                    sessionId,
                    scenarioId: publicInput.scenarioId,
                    title: publicInput.title,
                    subtitle: publicInput.subtitle,
                    stages: filteredStages,
                    tutorAnnotation: publicInput.tutorAnnotation,
                    explanationNote: publicInput.explanationNote,
                    hint: publicInput.hint,
                    citations: filteredWalkthroughCitations,
                  });

                  const scrubbedMessage = redactSecretsDeep(compiled.createSurfaceMessage, {
                    scrubStrings: true,
                    knownSecretLiterals: redactionState.knownSecretLiterals,
                  });
                  const scrubbedState = redactSecretsDeep(compiled.state, {
                    scrubStrings: true,
                    knownSecretLiterals: redactionState.knownSecretLiterals,
                  });
                  assertZeroSecretsSerialized(scrubbedState, 'walkthroughState');
                  assertZeroSecretsSerialized(scrubbedMessage, 'walkthroughMessage');

                  await assertTurnNotFenced();
                  const persisted = await upsertProductionSurface({
                    sessionId,
                    fencedTurn,
                    surfaceId: compiled.surfaceId,
                    placement: 'stage',
                    widgetKind: 'scenario_walkthrough',
                    title: compiled.title,
                    createSurfaceMessage: scrubbedMessage,
                    state: scrubbedState,
                    serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
                    activateStageTab: true,
                    beatIndex: !isDebrief ? currentBeatIndex : null,
                    beatId: !isDebrief ? (currentBeat?.beatId ?? null) : null,
                    maxExtraPerStep: !isDebrief ? MAX_EXTRA_WIDGETS_PER_STEP : undefined,
                  });

                  recordCreatedLessonExtraSurface(persisted);
                  if (!isDebrief && finishedWalkthrough) {
                    finishedNewViewsThisTurn.push(finishedWalkthrough);
                  }
                  emitValidatedA2ui({
                    surfaceId: persisted.surfaceId,
                    placement: persisted.placement,
                    widgetKind: persisted.widgetKind,
                    title: persisted.title,
                    revision: persisted.revision,
                    ...(persisted.beatIndex !== undefined ? { beatIndex: persisted.beatIndex } : {}),
                    ...(persisted.beatId !== undefined ? { beatId: persisted.beatId } : {}),
                    messages: [persisted.createSurfaceMessage],
                  });

                  succeeded = true;
                  return {
                    ok: true,
                    surfaceId: persisted.surfaceId,
                    placement: persisted.placement,
                    widgetKind: persisted.widgetKind,
                    revision: persisted.revision,
                  };
                },
                { isNewView: true }
              );
            } finally {
              slot.release(succeeded);
            }
          },
        }),

        // 5. open_concept_check (Inline — ungraded, excludedFromMastery: true, server-only secrets)
        open_concept_check: tool({
          description:
            'Emit an ungraded inline ConceptCheck (single_choice A-D, multi_select, or spot_the_bug; max 1 per turn; ungraded). Keep prompt <= 550 chars, option labels <= 240 chars, and rationale <= 950 chars. Server strips answerKey, correctOptionIds, rationales, and flawTypes into server-only storage before compiling or streaming. Never refer to options by letter or position in the prompt, rationale or perOptionRationales: options are shuffled on screen, so name what the option says.',
          inputSchema: z.object({
            surfaceId: z.string().min(1).max(60).optional(),
            checkId: z.string().min(2).max(60).optional(),
            checkKind: z
              .enum(['single_choice', 'multi_select', 'spot_the_bug'])
              .default('single_choice'),
            prompt: z.string().min(10).max(600),
            codeSnippet: z.string().max(3000).optional(),
            codeLanguage: z.string().max(32).optional(),
            examDomain: z.string().min(2).max(120).default(defaultDrillExamDomain),
            taskStatement: conceptCheckTaskStatementSchema,
            options: z
              .array(
                z.object({
                  id: z.string().min(1).max(32),
                  label: z.string().min(2).max(260),
                  detail: z.string().max(320).optional(),
                })
              )
              .min(2)
              .max(6),
            answerKey: z.string().min(1).max(32).optional(),
            correctOptionIds: z.array(z.string().min(1).max(32)).min(1).max(6).optional(),
            rationale: z.string().min(8).max(1000),
            perOptionRationales: z.record(z.string(), z.string().max(600)).optional(),
            flawTypes: z.record(z.string(), z.string().max(80)).optional(),
            citationIndices: z.array(z.number().int().positive()).max(6).optional(),
          }),
          execute: async (input, { toolCallId }) => {
            const checkId = input.checkId ?? `chk_${turn.id.slice(-8)}`;
            // Register secret literals (including flawTypes, excluding public option/surface IDs)
            // immediately so ANY downstream error/prose scrubs them cleanly.
            const excludedPublicIds: string[] = [
              checkId,
              ...(input.surfaceId ? [input.surfaceId] : []),
              ...input.options.map((o) => o.id),
            ];
            registerTurnSecrets(redactionState, {
              rationale: input.rationale,
              perOptionRationales: input.perOptionRationales,
              flawTypes: input.flawTypes,
              excludedPublicIds,
            });

            // Claim ConceptCheck slot synchronously BEFORE any `await` so parallel calls cannot race
            if (inlineConceptChecksThisTurn >= 1) {
              return {
                ok: false,
                retryAllowed: false,
                error: 'Maximum 1 inline ConceptCheck per turn reached.',
              };
            }
            const slot = claimWidgetCreationSlotSync();
            if (!slot.ok) return slot.response;

            inlineConceptChecksThisTurn += 1;
            const targetSurfaceId = resolveNewSurfaceId(
              input.surfaceId ?? checkId,
              'chk',
              'inline',
              'concept_check'
            );
            const namedCitationIndices = filterAllowedWidgetCitationIndices(input.citationIndices);
            const resolvedTaskStatement =
              typeof input.taskStatement === 'string' && input.taskStatement.trim().length > 0
                ? input.taskStatement.trim()
                : (defaultDrillTaskStatement ?? '');
            const resolvedSkillTitle =
              activeExamCode === 'ccar-f'
                ? null
                : resolveOfficialSkillTitle(resolvedTaskStatement, {
                    exam: promptExamInput,
                    skillTitlesById: activeSkillTitlesById,
                  });

            let succeeded = false;
            try {
              const res = await executeWidgetWithSelfRepair(
                'concept_check',
                targetSurfaceId,
                async () => {
                  if (!isDebrief) {
                    assertNewViewMayBeShown(
                      { kind: 'concept_check', input },
                      newViewCheckContext
                    );
                  }
                  const compiled = compileConceptCheckSurface({
                    surfaceId: targetSurfaceId,
                    useInlinePrefix: true,
                    checkId,
                    checkKind: input.checkKind,
                    maxAttempts: !isDebrief && loadedSession.lessonView !== 'quiz' ? 2 : 1,
                    prompt: input.prompt,
                    codeSnippet: input.codeSnippet,
                    codeLanguage: input.codeLanguage,
                    examDomain: input.examDomain,
                    taskStatement: resolvedTaskStatement,
                    examCode: activeExamCode,
                    contract: activeExamContract,
                    skillTitle: resolvedSkillTitle,
                    options: input.options,
                    answerKey: input.answerKey,
                    correctOptionIds: input.correctOptionIds,
                    rationale: input.rationale,
                    perOptionRationales: input.perOptionRationales,
                    flawTypes: input.flawTypes,
                    citationIndices: namedCitationIndices,
                  });
                  const practice = practiceQuestion(compiled, input);
                  if (isDebrief && !practiceIntro.isHolding) {
                    await toolCallsRead.wait(toolCallId);
                    if (shownTextGivesAnswerAway(accumulatedAssistantText, practice)) {
                      throw new Error(SHOWN_TEXT_GIVES_ANSWER_AWAY_ERROR);
                    }
                  }

                  await assertTurnNotFenced();
                  const persisted = await upsertProductionSurface({
                    sessionId,
                    fencedTurn,
                    surfaceId: compiled.surfaceId,
                    placement: 'inline',
                    widgetKind: 'concept_check',
                    title: compiled.title,
                    createSurfaceMessage: compiled.createSurfaceMessage,
                    state: compiled.state,
                    serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
                    beatIndex: !isDebrief ? currentBeatIndex : null,
                    beatId: !isDebrief ? (currentBeat?.beatId ?? null) : null,
                    maxExtraPerStep: !isDebrief ? MAX_EXTRA_WIDGETS_PER_STEP : undefined,
                  });

                  questionNow = withOpenedCheck(
                    questionNow,
                    persisted,
                    isDebrief ? 'extra_practice' : 'new_view_check'
                  );
                  if (isDebrief) openedPractice.set(toolCallId, practice);
                  recordCreatedLessonExtraSurface(persisted);
                  if (!isDebrief) {
                    finishedNewViewsThisTurn.push(
                      describeFinishedView({ kind: 'concept_check', input })
                    );
                  }

                  emitValidatedA2ui({
                    surfaceId: persisted.surfaceId,
                    placement: persisted.placement,
                    widgetKind: persisted.widgetKind,
                    title: persisted.title,
                    revision: persisted.revision,
                    ...(persisted.beatIndex !== undefined ? { beatIndex: persisted.beatIndex } : {}),
                    ...(persisted.beatId !== undefined ? { beatId: persisted.beatId } : {}),
                    messages: [persisted.createSurfaceMessage],
                  });

                  succeeded = true;
                  return {
                    ok: true,
                    surfaceId: persisted.surfaceId,
                    checkId,
                    checkKind: input.checkKind,
                    excludedFromMastery: true,
                    placement: persisted.placement,
                    revision: persisted.revision,
                  };
                },
                { isNewView: true }
              );
              if (!res.ok) {
                inlineConceptChecksThisTurn = Math.max(0, inlineConceptChecksThisTurn - 1);
              }
              return res;
            } catch (err) {
              inlineConceptChecksThisTurn = Math.max(0, inlineConceptChecksThisTurn - 1);
              throw err;
            } finally {
              slot.release(succeeded);
            }
          },
        }),

        // 6. patch_widget (strictly allowlisted Tutor feedback fields ONLY)
        patch_widget: tool({
          description:
            'Patch ONLY allowlisted Tutor feedback fields (tutorAnnotation, diagnostics, highlightLines, referenceDiff, citations, hint, activeTraceNodeIds, activeTraceEdgeIds, explanationNote, highlightStepIndex, highlightedTopicId) on an existing surface. NEVER modifies learner-owned files, draftFiles, notes, selections, or active tabs.',
          inputSchema: z
            .object({
              surfaceId: z.string().min(1).max(64),
              tutorAnnotation: z.string().max(800).optional(),
              diagnostics: z.array(z.union([z.string().max(300), z.record(z.string(), z.unknown())])).max(12).optional(),
              highlightLines: z
                .union([z.record(z.string(), z.array(z.number().int().positive())), z.array(z.number().int().positive())])
                .optional(),
              referenceDiff: z
                .union([
                  z.string().max(4000),
                  z.record(z.string(), z.string().max(4000)),
                  z.array(z.record(z.string(), z.unknown())).max(10),
                ])
                .optional(),
              citations: z.array(z.number().int().positive()).max(8).optional(),
              hint: z.string().max(500).optional(),
              activeTraceNodeIds: z.array(z.string().max(48)).max(12).optional(),
              activeTraceEdgeIds: z.array(z.string().max(60)).max(16).optional(),
              explanationNote: z.string().max(800).optional(),
              highlightStepIndex: z.number().int().min(0).max(50).nullable().optional(),
              highlightedTopicId: z.string().max(80).nullable().optional(),
              patch: z.record(z.string(), z.unknown()).optional(),
            })
            .passthrough(),
          execute: async (input) => {
            if (turnAbort.signal.aborted) {
              return { ok: false, aborted: true };
            }
            const rawInput = input as Record<string, unknown>;
            const surfaceId = String(rawInput.surfaceId ?? '');
            const candidatePatch: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(rawInput)) {
              if (k === 'surfaceId' || k === 'patch' || v === undefined) continue;
              candidatePatch[k] = v;
            }
            if (rawInput.patch && typeof rawInput.patch === 'object' && !Array.isArray(rawInput.patch)) {
              for (const [k, v] of Object.entries(rawInput.patch as Record<string, unknown>)) {
                if (v !== undefined) candidatePatch[k] = v;
              }
            }

            const existing = await getProductionSurfaceInternal(sessionId, surfaceId);
            const targetKind: WidgetKind = existing?.widgetKind ?? 'simulation_lab';

            // Evaluated before the write for a clean policy answer, and again on the locked row.
            const checkPatchPolicy = (target: ProductionSurfaceRowInternal | null) => {
              // Lesson mode target isolation: reject Lesson Quiz surfaces and other-beat surfaces
              if (!isDebrief && target) {
                const isQuizTarget = quizSurfaceIds.has(target.surfaceId);
                const isOtherBeatAuthored =
                  otherBeatAuthoredSurfaceIds.has(target.surfaceId) &&
                  !currentStepAuthoredSurfaceIds.has(target.surfaceId);
                const isOtherBeatExtra =
                  !target.assetId &&
                  (target.beatId != null
                    ? target.beatId !== currentBeat?.beatId
                    : target.beatIndex != null
                      ? target.beatIndex !== currentBeatIndex
                      : false);
                if (isQuizTarget || isOtherBeatAuthored || isOtherBeatExtra) {
                  return {
                    ok: false as const,
                    policyRejected: true,
                    error: 'patch_widget may only target widgets on the learner’s current Lesson step.',
                  };
                }
              }

              const { allowed, rejectedLearnerFields, rejectedUnknownOrSecretFields } =
                partitionTutorPatchFields(candidatePatch, target?.widgetKind);
              const allRejected = [...rejectedLearnerFields, ...rejectedUnknownOrSecretFields];

              // Policy rejection when caller attempts to mutate ONLY learner-owned / forbidden fields
              if (allRejected.length > 0 && Object.keys(allowed).length === 0) {
                return {
                  ok: false as const,
                  policyRejected: true,
                  rejectedFields: allRejected,
                  error: `patch_widget cannot overwrite learner-owned or forbidden field(s): ${allRejected.join(', ')}`,
                };
              }
              const targetCheck = target && questionOfSurface(target);
              const noteRejection = checkOpenQuestionNotes(allowed, targetCheck);
              if (noteRejection) return noteRejection;
              return { ok: true as const, allowed, allRejected };
            };

            const precheck = checkPatchPolicy(existing);
            if (!precheck.ok) return precheck;

            return executeWidgetWithSelfRepair(targetKind, surfaceId, async () => {
              await assertTurnNotFenced();
              const patchRes = await patchProductionSurfaceByTutorFenced({
                sessionId,
                surfaceId,
                fencedTurn,
                computePatch: (current) => {
                  const policy = checkPatchPolicy(current);
                  if (!policy.ok) throw new Error(policy.error);

                  // Strictly validate merged allowlisted patch values (closes `patch: {...}` schema bypass)
                  const validatedPatch = AllowlistedTutorPatchValuesSchema.safeParse(policy.allowed);
                  if (!validatedPatch.success) {
                    throw new Error(
                      `Invalid patch_widget field values: ${validatedPatch.error.issues
                        .map((i) => `${i.path.join('.') || 'patch'}: ${i.message}`)
                        .join('; ')}`
                    );
                  }

                  const filteredPatchData =
                    validatedPatch.data.citations !== undefined
                      ? {
                          ...validatedPatch.data,
                          citations: filterAllowedWidgetCitationIndices(
                            validatedPatch.data.citations
                          ),
                        }
                      : validatedPatch.data;

                  const scrubbedAllowed = redactSecretsDeep(filteredPatchData, {
                    scrubStrings: true,
                    knownSecretLiterals: redactionState.knownSecretLiterals,
                  });

                  const { updateMessages, nextCreateSurfaceMessage, nextState, patchedFields } =
                    applyAllowlistedPatch(current.publicSnapshot, scrubbedAllowed, {
                      ignoreForbidden: false,
                      widgetKind: current.widgetKind,
                    });

                  const secretOptions = {
                    allowGradedFeedbackSlice: current.widgetKind === 'concept_check',
                    knownSecretLiterals: redactionState.knownSecretLiterals,
                  };
                  const finalMessage = redactSecretsDeep(nextCreateSurfaceMessage, {
                    ...secretOptions,
                    scrubStrings: true,
                  });
                  const finalState = redactSecretsDeep(nextState, {
                    ...secretOptions,
                    scrubStrings: true,
                  });
                  assertZeroSecretsSerialized(finalState, 'patchWidgetState', secretOptions);
                  assertZeroSecretsSerialized(finalMessage, 'patchWidgetMessage', secretOptions);

                  return {
                    nextCreateSurfaceMessage: finalMessage,
                    nextState: finalState,
                    extra: { updateMessages, patchedFields, allRejected: policy.allRejected },
                  };
                },
              });
              if (!patchRes.ok) {
                if (patchRes.fenced) throw new TutorTurnFencedError();
                throw new Error(`Surface "${surfaceId}" does not exist in this session.`);
              }
              const persisted = patchRes.surface;
              const { updateMessages, patchedFields, allRejected } = patchRes.extra!;

              emitValidatedA2ui({
                surfaceId: persisted.surfaceId,
                placement: persisted.placement,
                widgetKind: persisted.widgetKind,
                title: persisted.title,
                revision: persisted.revision,
                messages: updateMessages,
              });

              return {
                ok: true,
                surfaceId: persisted.surfaceId,
                revision: persisted.revision,
                patchedFields,
                ...(allRejected.length > 0 ? { ignoredForbiddenFields: allRejected } : {}),
              };
            });
          },
        }),
      };

      // Partition toolset cleanly by session_kind:
      // - Debrief sessions expose ONLY remedial Drill tools (open_concept_check,
      //   open_config_inspector, open_architecture_diagram), patch_widget, search_docs,
      //   and optional formKind strategy read-only tools (#36). NEVER open_debrief_summary or advance_beat!
      // - Lesson sessions expose the full Lesson toolset.
      const extraDebriefTools: Record<string, Tool> =
        isDebrief && debriefContext
          ? getDebriefStrategy(debriefContext.results.formKind).buildExtraTools?.(
              debriefContext,
              {
                resolvedNamespace,
                resolvedCorpusVersion,
                abortSignal: turnAbort.signal,
                fencedTurn,
                onTurnFenced: abortFencedTurn,
                admitSources: (found) => {
                  if (!activeTurnCitationFilter) return sourceBudget.admit(found);
                  const allowedIndices = new Set(currentCitations.map((c) => c.index));
                  return sourceBudget.admit(found.filter((entry) => allowedIndices.has(entry.index)));
                },
                onCitationsUpdated: (updatedCitations, updatedPassages) => {
                  const allowedUpdatedCitations = activeTurnCitationFilter
                    ? filterCitationsForTurn(updatedCitations, activeTurnCitationFilter)
                    : updatedCitations;
                  const allowedUpdatedPassages = activeTurnCitationFilter
                    ? filterPassagesByAllowedCitations(updatedPassages, allowedUpdatedCitations)
                    : updatedPassages;
                  currentCitations = allowedUpdatedCitations;
                  currentPassages = allowedUpdatedPassages;
                  if (!turnAbort.signal.aborted) {
                    writer.write({
                      type: 'data-citation',
                      data: { citations: allowedUpdatedCitations },
                      transient: true,
                    });
                  }
                },
              }
            ) ?? {}
          : {};
      const extraDebriefToolNames = Object.keys(extraDebriefTools);

      const tools: Record<string, Tool> = isRecall
        ? {
            search_docs: allTools.search_docs,
          }
        : isDebrief
          ? {
              search_docs: allTools.search_docs,
              open_concept_check: allTools.open_concept_check,
              open_config_inspector: allTools.open_config_inspector,
              open_architecture_diagram: allTools.open_architecture_diagram,
              patch_widget: allTools.patch_widget,
              ...extraDebriefTools,
            }
          : {
              search_docs: allTools.search_docs,
              show_another_way: allTools.show_another_way,
              open_config_inspector: allTools.open_config_inspector,
              open_architecture_diagram: allTools.open_architecture_diagram,
              open_simulation_lab: allTools.open_simulation_lab,
              open_scenario_walkthrough: allTools.open_scenario_walkthrough,
              open_concept_check: allTools.open_concept_check,
              patch_widget: allTools.patch_widget,
            };

      const modelMessages = await convertToModelMessages(compacted.promptMessages, {
        tools,
        ignoreIncompleteToolCalls: true,
      });
      const latestModelRequest = modelMessages.findLast((message) => message.role === 'user');
      if (activeShowAnotherWayDirective && latestModelRequest) {
        const content = typeof latestModelRequest.content === 'string'
          ? [{ type: 'text' as const, text: latestModelRequest.content }]
          : latestModelRequest.content;
        latestModelRequest.content = [
          ...content,
          {
            type: 'text',
            text: activeShowAnotherWayDirective,
          },
        ];
      }

      // Per ADR-0008 (#60 & #66):
      // - Normal Lesson turns run at reasoning_effort="none" with search_docs, patch_widget,
      //   and the `show_another_way` handoff tool (NO regex/wording heuristics, NO open_* tools).
      // - Pressing "Show me another way" OR calling `show_another_way` enters the exact same
      //   widget-building path at reasoning_effort="low" with the 5 typed open_* tools (capped
      //   at 2 extra widgets per step).
      function availableToolNames(): string[] {
        const canSearch = verifiedSearchEvidence.length === 0 && !searchDegraded && searchAttempts < 2;
        if (isRecall) {
          return canSearch ? ['search_docs'] : [];
        }
        if (isDebrief) {
          const candidates = [
            'search_docs',
            ...DEBRIEF_DRILL_WIDGET_TOOL_NAMES,
            ...extraDebriefToolNames,
          ];
          return canSearch ? candidates : candidates.filter((name) => name !== 'search_docs');
        }
        if (showAnotherWayCapReached || emittedFallbacksForMessage.length > 0) {
          return [];
        }
        if (showAnotherWayMode) {
          if (extraWidgetsCreatedThisTurn >= 1 || remainingExtraSlotsForStep() <= 0) {
            return [];
          }
          const allowSimulator = currentOpenableSimulators().length > 0;
          const candidates: string[] = CREATABLE_WIDGET_TOOL_NAMES.filter(
            (name) => name !== 'open_simulation_lab' || allowSimulator
          );
          // Only offer search_docs inside Show me another way when the Lesson has zero preloaded citations;
          // otherwise build directly from the balanced preloaded sources for faster latency and room to self-repair.
          if (canSearch && currentCitations.length === 0) {
            candidates.push('search_docs');
          }
          return candidates;
        }
        if (searchDocsCalledThisTurn) {
          return [];
        }
        const candidates = isLessonStepView
          ? ['patch_widget', 'show_another_way']
          : ['patch_widget'];
        if (canSearch) candidates.unshift('search_docs');
        return candidates;
      }

      function compactToolContext(steps: readonly StepResult<typeof tools>[]): ModelMessage[] | undefined {
        if (!latestModelRequest || steps.length === 0) return undefined;
        // Lazy assessment loaders carry their own context. Keep their paired
        // tool exchanges rather than replacing them with a search/widget summary.
        if (
          steps.some((step) =>
            step.toolCalls.some(
              ({ toolName }) =>
                toolName !== 'search_docs' &&
                toolName !== 'show_another_way' &&
                !ALL_WIDGET_TOOL_NAMES.some((name) => name === toolName)
            )
          )
        ) {
          return undefined;
        }
        if (
          verifiedSearchEvidence.length === 0 &&
          openedWidgetKinds.size === 0 &&
          lastWidgetRepairNote === null &&
          !showAnotherWayMode
        ) {
          return undefined;
        }
        const compactParts: Array<{ type: 'text'; text: string }> = [
          {
            type: 'text',
            text: wrapUntrustedLearnerTextForPrompt(
              latestUserText || 'Continue with the current request.'
            ),
          },
        ];
        if (activeShowAnotherWayDirective) {
          compactParts.push({ type: 'text', text: activeShowAnotherWayDirective });
        }
        const stepSources = renderStepSources();
        if (stepSources) compactParts.push({ type: 'text', text: stepSources });
        compactParts.push({
          type: 'text',
          text:
            '[VERIFIED_CURRENT_TURN_TOOL_CONTEXT] ' +
            JSON.stringify({
              officialEvidence: verifiedSearchEvidence.map(({ passage: _passage, ...hit }) => hit),
              openedWidgets: [...openedWidgetKinds],
              ...(lastWidgetRepairNote
                ? {
                    widgetRepairRequired: {
                      widgetKind: lastWidgetRepairNote.widgetKind,
                      error: lastWidgetRepairNote.error,
                      instruction:
                        'Fix the validation error and retry calling the requested widget tool ONCE now.',
                    },
                  }
                : {}),
            }),
        });
        for (const hit of verifiedSearchEvidence) {
          if (!hit.passage) continue;
          compactParts.push({
            type: 'text',
            text: searchedSource(hit.handle, hit.heading, hit.passage),
          });
        }
        return [
          {
            role: 'user',
            content: compactParts,
          },
        ];
      }

      const renderStepSources = () =>
        stepSourcesLines(
          sourceBudget.current().stepSources,
          isDebrief ? QUESTION_SOURCES_LABEL : undefined
        ).join('\n');
      const stepSourcesAtStart = renderStepSources();

      /** What a search found takes the place of the Step's least close passages. */
      function withCurrentStepSources(messages: readonly ModelMessage[]): ModelMessage[] {
        const stepSources = renderStepSources();
        if (stepSources === stepSourcesAtStart) return [...messages];
        return messages.map((message) =>
          message === latestModelRequest &&
          message.role === 'user' &&
          typeof message.content !== 'string'
            ? {
                ...message,
                content: message.content.map((part) =>
                  part.type === 'text'
                    ? { ...part, text: part.text.replace(stepSourcesAtStart, () => stepSources) }
                    : part
                ),
              }
            : message
        );
      }

      /** The same for the passages that a Debrief starts with. */
      function currentSystemPrompt(): string {
        if (!debriefContext) return compacted.immutableSystemPrompt;
        const { prefixCitations, prefixPassages } = sourceBudget.current();
        return debriefSystemPrompt(debriefContext, prefixCitations, {
          passages: prefixPassages,
          inFull: true,
        });
      }

      function promptCandidates(
        steps: readonly StepResult<typeof tools>[],
        responses: readonly ModelMessage[]
      ): ModelMessage[][] {
        const paired = recentTurnMessages(modelMessages, responses).map(withCurrentStepSources);
        const compact = compactToolContext(steps);
        // Prefer paired exchanges. If those do not fit, retain current verified evidence
        // and widget outcomes together instead of keeping only the most recent tool.
        return compact ? [...paired.slice(0, 2), compact] : paired;
      }

      const toolInputTokens = new Map(await Promise.all(
        Object.entries(tools).map(async ([name, definition]) => {
          const cacheKey = getStaticToolTokenEstimateCacheKey(activeExamCode, name);
          if (STATIC_TOOL_NAMES.has(name)) {
            const cached = STATIC_TOOL_TOKEN_ESTIMATE_CACHE.get(cacheKey);
            if (cached !== undefined) {
              return [name, cached] as const;
            }
          }
          const tokens = estimateModelInputTokens({
            type: 'function',
            function: {
              name,
              description: definition.description,
              parameters: await asSchema(definition.inputSchema).jsonSchema,
            },
          });
          if (STATIC_TOOL_NAMES.has(name)) {
            STATIC_TOOL_TOKEN_ESTIMATE_CACHE.set(cacheKey, tokens);
          }
          return [name, tokens] as const;
        })
      ));
      const systemInputTokens =
        (isDebrief
          ? estimateTokens(String(withShortSources(compacted.immutableSystemPrompt)))
          : estimateModelInputTokens(withShortSources(compacted.immutableSystemPrompt))) +
        MODEL_INPUT_FRAMING_TOKENS;
      const stepInputEstimates: number[] = [];
      /** The same with the full passages, to compare with what the provider reports. */
      const stepFullInputEstimates: number[] = [];
      let inputBudgetExhausted = false;

      const estimatedTools = (activeTools: string[]) =>
        activeTools.reduce((sum, name) => sum + (toolInputTokens.get(name) ?? 0), 0);

      function estimatedInput(messages: ModelMessage[], activeTools: string[]): number {
        return systemInputTokens + estimateModelInputTokens(withShortSources(messages)) +
          estimatedTools(activeTools);
      }

      function estimatedFullInput(messages: ModelMessage[], activeTools: string[]): number {
        return (
          isDebrief
            ? estimateTokens(currentSystemPrompt())
            : estimateModelInputTokens(currentSystemPrompt())
        ) +
          MODEL_INPUT_FRAMING_TOKENS + estimateModelInputTokens(messages) +
          estimatedTools(activeTools);
      }

      function budgetAfter(steps: readonly StepResult<typeof tools>[]) {
        let remaining = maxInputTokens;
        let maxObservedRatio = 0;
        let completionUsed = 0;
        for (const [index, step] of steps.entries()) {
          const estimate = stepInputEstimates[index];
          const fullEstimate = stepFullInputEstimates[index];
          const observed = step.usage.inputTokens;
          completionUsed += step.usage.outputTokens ?? stepCompletionCaps[index];
          if (observed !== undefined && fullEstimate > 0) {
            const ratio = observed / fullEstimate;
            remaining -= ratio * estimate;
            maxObservedRatio = Math.max(maxObservedRatio, ratio);
          } else {
            remaining -= observed ?? estimate;
          }
        }
        const scale =
          maxObservedRatio > 0
            ? Math.max(0.75, maxObservedRatio * 1.05)
            : 1;
        return { remaining, scale, completionUsed };
      }

      const buildClosingNoteMessage = (): ModelMessage => {
        if (!isDebrief && extraWidgetsCreatedThisTurn > 0) {
          const latestView = finishedNewViewsThisTurn[finishedNewViewsThisTurn.length - 1] ?? null;
          return {
            role: 'user',
            content: latestView
              ? buildNewViewIntroClosingInstruction(latestView)
              : SHOW_ANOTHER_WAY_INTRO_CLOSING_INSTRUCTION,
          };
        }
        if (!isDebrief && (showAnotherWayCapReached || emittedFallbacksForMessage.length > 0)) {
          return { role: 'user', content: SHOW_ANOTHER_WAY_WORDS_ONLY_CLOSING_INSTRUCTION };
        }
        return {
          role: 'user',
          content: isDebrief ? FINAL_RESPONSE_CLOSING_INSTRUCTION : LESSON_FINAL_RESPONSE_CLOSING_INSTRUCTION,
        };
      };
      const withClosingNote = (messages: ModelMessage[], stepNumber: number): ModelMessage[] =>
        stepNumber > 0 ? [...messages, buildClosingNoteMessage()] : messages;

      // Final DB turn-fencing gate right before calling LithosAI (`streamText`) so cross-instance
      // `/api/tutor/stop` or `stop_tutor_and_start` during session/Pinecone preloading halts cleanly.
      try {
        await assertTurnNotFenced();
      } catch (fenceErr) {
        if (isTurnFencedError(fenceErr)) {
          cleanupTimers();
          writer.setOutcome({ status: 'aborted' });
          return;
        }
        throw fenceErr;
      }

      // Reserve anchor_seq + persist sanitized question & initial input token estimate (#146)
      latestInitialInputEst = estimatedFullInput(modelMessages, availableToolNames());
      const tracking = await startRunningTurnTracking({
        turnId: turn.id,
        sessionId,
        learnerId,
        expectedGeneration: turn.generation,
        userMessageJson: initialUserMessageJson,
        estimatedInputTokens: latestInitialInputEst,
      });
      if (!tracking.ok) {
        cleanupTimers();
        writer.setOutcome({ status: 'aborted' });
        return;
      }
      if (activeTurnCtx) {
        activeTurnCtx.anchorSeq = tracking.anchorSeq;
      }

      const result = streamText({
        model,
        system: compacted.immutableSystemPrompt,
        messages: modelMessages,
        tools,
        toolChoice: LITHOSAI_TOOL_CHOICE,
        // Fixed for all steps, so it is the largest limit. The step cap above enforces the turn's own.
        maxOutputTokens: TUTOR_MAX_COMPLETION_TOKENS,
        repairToolCall: async ({ toolCall, error }) => {
          const repaired = await repairTutorToolCall({
            toolCall,
            error,
            tools,
            redactionState,
            strictNewViewTags: !isDebrief && showAnotherWayMode,
            examCode: activeExamCode,
            defaultTaskStatement: defaultDrillTaskStatement,
            contract: activeExamContract,
          });
          if (repaired) return repaired;

          const failedWidgetKind = CREATABLE_TOOL_TO_WIDGET_KIND[toolCall.toolName];
          if (
            failedWidgetKind &&
            InvalidToolInputError.isInstance(error) &&
            !turnAbort.signal.aborted
          ) {
            const rawReason = error instanceof Error ? error.message : String(error);
            const safeReason = scrubTelemetryString(
              scrubSecretText(rawReason, redactionState.knownSecretLiterals)
            );
            const priorFailures = !isDebrief
              ? lessonNewViewFailuresThisTurn
              : (widgetFailuresByKind.get(failedWidgetKind) ?? 0);
            const nextFailures = priorFailures + 1;
            widgetFailuresByKind.set(
              failedWidgetKind,
              (widgetFailuresByKind.get(failedWidgetKind) ?? 0) + 1
            );
            if (!isDebrief) {
              lessonNewViewFailuresThisTurn = nextFailures;
            }
            if (nextFailures === 1) {
              const tagHint =
                !isDebrief &&
                showAnotherWayMode &&
                (failedWidgetKind === 'architecture_diagram' ||
                  failedWidgetKind === 'scenario_walkthrough') &&
                /(?:role|kind|riskLevel|Invalid option|expected one of)/i.test(safeReason)
                  ? `Valid tags only:\n${tagMeaningLines(failedWidgetKind).join('\n')}`
                  : '';
              lastWidgetRepairNote = {
                widgetKind: failedWidgetKind,
                error: tagHint ? `${safeReason} ${tagHint}` : safeReason,
              };
              pendingTagRepairHint = tagHint
                ? `[WIDGET_TAG_REPAIR] Your ${failedWidgetKind} call used an invalid tag. Retry ONCE now using ONLY valid tags by meaning.\n${tagHint}`
                : null;
            } else {
              lastWidgetRepairNote = null;
              pendingTagRepairHint = null;
              const fallbackPayload: DataWidgetFallbackPayload = {
                widgetKind: failedWidgetKind,
                reason: STATIC_WIDGET_FALLBACK_REASON,
                retriesAttempted: 1,
                canRetry: true,
              };
              emittedFallbacksForMessage.push(fallbackPayload);
              if (!turnAbort.signal.aborted) {
                writer.write({
                  type: 'data-widget-fallback',
                  data: fallbackPayload,
                });
              }
            }
          }
          return null;
        },
        prepareStep: ({ steps, stepNumber, responseMessages }) => {
          currentStepIndex = stepNumber;
          const { remaining: inputRemaining, scale, completionUsed } = budgetAfter(steps);
          spentCompletionTokens = completionUsed;
          const candidates = promptCandidates(steps, responseMessages);
          const allToolNames = availableToolNames();
          const canUseTools =
            stepNumber < TUTOR_MAX_STEPS - 1 &&
            turnCompletionLimit() - spentCompletionTokens >=
              RESERVED_FINAL_RESPONSE_TOKENS + MIN_TOOL_STEP_COMPLETION_TOKENS;
          const repairHintMessage: ModelMessage | null = pendingTagRepairHint
            ? { role: 'user', content: pendingTagRepairHint }
            : null;
          const withPendingRepairHint = (candidate: ModelMessage[]): ModelMessage[] => {
            if (!repairHintMessage) return candidate;
            // compactToolContext already embeds lastWidgetRepairNote (including tagHint).
            const lastMsg = candidate[candidate.length - 1];
            const alreadyHasCompactNote =
              Array.isArray(lastMsg?.content) &&
              lastMsg.content.some(
                (p) =>
                  p.type === 'text' &&
                  typeof p.text === 'string' &&
                  p.text.includes('[VERIFIED_CURRENT_TURN_TOOL_CONTEXT]')
              );
            return alreadyHasCompactNote ? candidate : [...candidate, repairHintMessage];
          };
          /** The messages that leave room for these tools, their result and the final reply. */
          const messagesFor = (names: string[]) => {
            if (!canUseTools || names.length === 0) return undefined;
            const resultReserve = extraDebriefToolNames.some((name) => names.includes(name))
              ? RESERVED_DEBRIEF_LOADER_INPUT_TOKENS
              : names.includes('search_docs')
                ? RESERVED_SEARCH_RESULT_INPUT_TOKENS
                : RESERVED_WIDGET_RESULT_INPUT_TOKENS;
            const finalInputReserve =
              (estimatedInput(withClosingNote(candidates[candidates.length - 1], stepNumber + 1), []) +
                resultReserve) *
              scale;
            return candidates
              .map(withPendingRepairHint)
              .find((messages) =>
                estimatedInput(messages, names) * scale + finalInputReserve <= inputRemaining);
          };
          // A long mock exam leaves no room for the loaders' results. The question on screen is in
          // the prompt already, so fall back cleanly: drop loaders -> keep practice+search -> keep practice.
          const withoutLoaders = allToolNames.filter((name) => !extraDebriefToolNames.includes(name));
          const practiceAndSearch = withoutLoaders.filter(
            (name) => name === 'open_concept_check' || name === 'search_docs'
          );
          const practiceOnly = withoutLoaders.filter((name) => name === 'open_concept_check');
          const toolLadder = isDebrief
            ? [allToolNames, withoutLoaders, practiceAndSearch, practiceOnly]
            : [allToolNames];
          let availableTools: string[] = [];
          let toolMessages: ModelMessage[] | undefined;
          for (const candidateTools of toolLadder) {
            const matched = messagesFor(candidateTools);
            if (matched) {
              availableTools = candidateTools;
              toolMessages = matched;
              break;
            }
          }
          pendingTagRepairHint = null;
          const activeTools = toolMessages ? availableTools : [];
          const messages =
            toolMessages ??
            candidates
              .map((candidate) => withClosingNote(candidate, stepNumber))
              .find((candidate) => estimatedInput(candidate, []) * scale <= inputRemaining);
          if (!messages) {
            throw new Error('Tutor prompt exceeds the available input budget');
          }
          finalResponseOnly = activeTools.length === 0;
          stepInputEstimates[stepNumber] = estimatedInput(messages, activeTools);
          stepFullInputEstimates[stepNumber] = estimatedFullInput(messages, activeTools);
          return { instructions: currentSystemPrompt(), messages, activeTools };
        },
        stopWhen: ({ steps }) => {
          if (steps.length >= TUTOR_MAX_STEPS) return true;
          const { remaining, scale, completionUsed } = budgetAfter(steps);
          if (completionUsed >= turnCompletionLimit()) return true;
          const responses = steps.flatMap((step) => step.response.messages);
          inputBudgetExhausted = !promptCandidates(steps, responses).some((messages) =>
            estimatedInput(withClosingNote(messages, steps.length), []) * scale <= remaining);
          return inputBudgetExhausted;
        },
        abortSignal: turnAbort.signal,
        providerOptions: getLithosProviderOptions(currentTurnKind),
      });

      try {
        const uiStream = toUIMessageStream({
          stream: result.stream,
          sendReasoning: false,
          sendStart: true,
          sendFinish: false,
        });

        const reader = uiStream.getReader();
        let cardAt = debriefContext?.cardPosition ?? null;
        const moveCard = (to: number | null) => {
          for (const part of questionFocusPart({ from: cardAt, to })) writer.write(part);
          cardAt = to;
        };
        const proseFilters = new Map<string, TutorProseFilter>();
        const sourceMarks = createSourceMarkLog(({ index, mark, excerpt }) => {
          const citation = currentCitations.find((c) => c.index === index);
          if (!citation || !isCitationAllowedForActiveTurn(citation)) return;
          writer.write({
            type: 'data-citation',
            data: { citations: [{ ...citation, markExcerpts: [{ mark, excerpt }] }] },
            transient: true,
          });
          // A lost row only means that the card opens at its usual text after a reload.
          pendingMarkExcerpts.push(
            saveMarkExcerpt(sessionId, { index, mark, excerpt }).catch(() => {})
          );
        });
        const bufferedParts = new Map<string, { raw: string }>();
        const deferredAnotherWayParts: Array<{ id: string; text: string }> = [];
        let sawStrippedRawToolOrJson = false;
        let wroteCheckedIntro = false;
        let hasPostFallbackProse = false;
        const silentToolCallIds = new Set<string>();
        let firstVisibleWordPerfMs: number | null = null;
        let needsParagraphBreak = false;
        let lastByteAt = performance.now();
        /** The page gives up on a reply that sends nothing for a while. */
        const keepStreamAlive = (id: string) => {
          if (performance.now() - lastByteAt < 3_000) return;
          lastByteAt = performance.now();
          writer.write({ type: 'text-delta', id, delta: '' });
        };
        const shouldBufferAnotherWayProse = () =>
          !isDebrief &&
          (showAnotherWayButtonRequested ||
            showAnotherWayMode ||
            showAnotherWayCapReached ||
            extraWidgetsCreatedThisTurn > 0 ||
            emittedFallbacksForMessage.length > 0);
        const writeProse = (chunk: Extract<UIMessageChunk, { type: 'text-delta' }>) => {
          if (!practiceIntro.isHolding) return writeShownProse(chunk);
          practiceIntro.hold(chunk.delta);
          keepStreamAlive(chunk.id);
        };
        const writeShownProse = (chunk: Extract<UIMessageChunk, { type: 'text-delta' }>) => {
          if (!chunk.delta) return;
          let delta = chunk.delta;
          if (needsParagraphBreak) {
            const withoutLeadingSpaces = delta.replace(/^[ \t]+/, '');
            if (withoutLeadingSpaces.length === 0) {
              return;
            }
            const trailingNewlines = accumulatedAssistantText.match(/\n+$/)?.[0].length ?? 0;
            const leadingNewlines = withoutLeadingSpaces.match(/^\n+/)?.[0].length ?? 0;
            const missingNewlines = Math.max(0, 2 - (trailingNewlines + leadingNewlines));
            delta = '\n'.repeat(missingNewlines) + withoutLeadingSpaces;
            needsParagraphBreak = false;
          }
          const becameVisible = !hasVisibleWord && /\S/.test(delta);
          if (firstVisibleWordPerfMs === null && /\S/.test(delta)) {
            firstVisibleWordPerfMs = performance.now();
          }
          if (becameVisible) {
            hasVisibleWord = true;
            moveCard(cardBeforeReply(debriefContext));
            if (activeTurnCtx) {
              activeTurnCtx.hasVisibleWord = true;
            }
          }
          accumulatedAssistantText += delta;
          if (becameVisible) {
            flushProgress(true);
          } else if (hasVisibleWord) {
            flushProgress(false);
          }
          writer.write({ ...chunk, delta });
        };
        const writeHeldProse = (text: string, id: string) => {
          if (!text.trim()) return;
          writer.write({ type: 'text-start', id });
          writeShownProse({ type: 'text-delta', id, delta: text.trimEnd() });
          writer.write({ type: 'text-end', id });
          needsParagraphBreak = true;
          flushProgress(true);
        };
        const emitBufferedTextPart = (id: string, text: string) => {
          if (!text.trim()) return;
          writer.write({ type: 'text-start', id });
          writeProse({ type: 'text-delta', id, delta: text });
          writer.write({ type: 'text-end', id });
          if (accumulatedAssistantText.trim().length > 0) {
            needsParagraphBreak = true;
            if (hasVisibleWord) flushProgress(true);
          }
        };
        try {
          while (true) {
            const { done, value: chunk } = await reader.read();
            if (done) break;
            if (turnAbort.signal.aborted) break;

            // Defense-in-depth SSE redaction across ALL chunk types (reasoning, tool-input-delta,
            // tool-input-error, tool-output-*, data-a2ui, data-widget-fallback, error);
            // text-delta is scrubbed through the stateful prefix-aware streaming filter below.
            const safeChunk = sanitizeSseChunkForClient(chunk, redactionState, {
              skipTextDeltaScrub: true,
            });
            if (!safeChunk) continue;

            // Keep internal mode-handoff `show_another_way` tool chunks off the learner SSE stream
            // so typed requests ("draw this for me") and the button emit the exact same clean stream.
            const rawChunk = safeChunk as Record<string, unknown>;
            const chunkToolName =
              typeof rawChunk.toolName === 'string' ? rawChunk.toolName : undefined;
            const chunkToolCallId =
              typeof rawChunk.toolCallId === 'string' ? rawChunk.toolCallId : undefined;
            if (chunkToolName === 'show_another_way') {
              if (chunkToolCallId) silentToolCallIds.add(chunkToolCallId);
              continue;
            }
            if (chunkToolCallId && silentToolCallIds.has(chunkToolCallId)) {
              continue;
            }

            if (safeChunk.type === 'text-start') {
              if (needsParagraphBreak) {
                const trailingNewlines = sourceMarks.text().match(/\n+$/)?.[0].length ?? 0;
                if (trailingNewlines < 2) {
                  sourceMarks.append('\n'.repeat(2 - trailingNewlines));
                }
              }
              proseFilters.set(
                safeChunk.id,
                buildTurnProseFilter(
                  {
                    isDebrief,
                    redactionState,
                    questionOnScreen: questionNow,
                    wasOpenedThisTurn: questionNow !== questionOnScreen,
                    skipOpenQuestionFilter: isDebrief && openedPractice.size > 0,
                    learnerText: latestUserText,
                    getCitations: () => currentCitations,
                    getPassages: () => currentPassages,
                    sourceMarks,
                  },
                  activeTurnCitationFilter
                )
              );
              if (shouldBufferAnotherWayProse()) {
                bufferedParts.set(safeChunk.id, { raw: '' });
                continue;
              }
            } else if (safeChunk.type === 'text-delta') {
              const proseFilter = proseFilters.get(safeChunk.id);
              const filtered = proseFilter
                ? proseFilter.write(safeChunk.delta)
                : scrubSecretText(safeChunk.delta, redactionState.knownSecretLiterals);
              const buffered = bufferedParts.get(safeChunk.id);
              if (buffered) {
                buffered.raw += filtered;
                continue;
              }
              writeProse({
                ...safeChunk,
                delta: filtered,
              });
              continue;
            } else if (safeChunk.type === 'text-end') {
              const heldBack = proseFilters.get(safeChunk.id)?.finish() ?? '';
              proseFilters.delete(safeChunk.id);
              const buffered = bufferedParts.get(safeChunk.id);
              if (buffered) {
                bufferedParts.delete(safeChunk.id);
                const fullBlock = buffered.raw + heldBack;
                const stripped = stripRawToolMarkupAndWidgetJson(fullBlock);
                if (fullBlock.trim() !== stripped) {
                  sawStrippedRawToolOrJson = true;
                }
                if (finishedNewViewsThisTurn.length > 0 && extraWidgetsCreatedThisTurn > 0) {
                  deferredAnotherWayParts.length = 0;
                  if (stripped.length > 0 && !wroteCheckedIntro) {
                    const introCandidate = stripped.includes(OPEN_QUESTION_REFUSAL) ? '' : stripped;
                    const checkedIntro = introductionToShowForViews(
                      introCandidate,
                      finishedNewViewsThisTurn,
                      openQuestionsOnPage
                    );
                    emitBufferedTextPart(safeChunk.id, checkedIntro);
                    wroteCheckedIntro = true;
                  }
                } else if (emittedFallbacksForMessage.length > 0 || showAnotherWayCapReached) {
                  deferredAnotherWayParts.length = 0;
                  if (stripped.length > 0 && !promisesUnopenedView(stripped)) {
                    emitBufferedTextPart(safeChunk.id, stripped);
                    hasPostFallbackProse = true;
                  }
                } else if (stripped.length > 0) {
                  deferredAnotherWayParts.push({ id: safeChunk.id, text: stripped });
                }
                continue;
              }
              writeProse({ type: 'text-delta', id: safeChunk.id, delta: heldBack });
              practiceIntro.endPart();
              if (accumulatedAssistantText.trim().length > 0) {
                needsParagraphBreak = true;
                if (hasVisibleWord) {
                  flushProgress(true);
                }
              }
            }

            writer.write(safeChunk as Parameters<typeof writer.write>[0]);
            if (safeChunk.type === 'tool-input-available') toolCallsRead.mark(safeChunk.toolCallId);
            const practice =
              safeChunk.type === 'tool-output-available' && openedPractice.get(safeChunk.toolCallId);
            if (practice) {
              writeHeldProse(
                practiceIntro.opened(practice, hasVisibleWord, {
                  questionOnScreen: questionNow,
                  learnerText: latestUserText,
                }),
                `practice_intro_${turn.id}`
              );
            }
          }
          if (!turnAbort.signal.aborted) {
            writeHeldProse(practiceIntro.finish(), `practice_text_${turn.id}`);
          }
        } finally {
          proseFilters.clear();
          bufferedParts.clear();
          reader.releaseLock();
        }

        if (
          !turnAbort.signal.aborted &&
          deferredAnotherWayParts.length > 0 &&
          !hasPostFallbackProse &&
          extraWidgetsCreatedThisTurn === 0 &&
          emittedFallbacksForMessage.length === 0
        ) {
          const combined = deferredAnotherWayParts.map((p) => p.text).join('\n\n').trim();
          const shouldReplacePromise =
            (showAnotherWayButtonRequested || showAnotherWayMode) &&
            promisesUnopenedView(combined);
          if (shouldReplacePromise) {
            emitBufferedTextPart(
              deferredAnotherWayParts[0].id,
              buildSafeWordsOnlyFallback(currentStepTitle, currentStepIdea, openQuestionsOnPage)
            );
            hasPostFallbackProse = true;
          } else {
            for (const part of deferredAnotherWayParts) {
              emitBufferedTextPart(part.id, part.text);
            }
          }
        }

        if (turnAbort.signal.aborted) {
          void Promise.resolve(result.consumeStream()).catch(() => {});
          await finalizeOnce({
            status: deadlineTriggered ? 'failed' : 'stopped',
            finishReason: deadlineTriggered ? 'deadline_exceeded' : 'stopped',
            inputTokens: null,
            completionTokens: null,
            cachedTokens: null,
            assistantMessage: null,
          });
          writer.setOutcome({ status: 'aborted' });
          return;
        }

        const [totalUsage, finishReason, steps] = await Promise.all([
          result.totalUsage,
          result.finishReason,
          result.steps,
        ]);

        const providerUsageKnown =
          typeof totalUsage.outputTokens === 'number' &&
          Number.isFinite(totalUsage.outputTokens);
        const inputTokens = providerUsageKnown
          ? (totalUsage.inputTokens ?? compacted.projectedInputTokens)
          : null;
        const completionTokens = providerUsageKnown ? totalUsage.outputTokens! : null;
        const cachedTokens = providerUsageKnown
          ? (totalUsage.inputTokenDetails?.cacheReadTokens ?? 0)
          : null;

        // Classify outcome: incomplete_length vs incomplete_empty vs completed
        const dsmlStrippedText = stripRawToolMarkupAndWidgetJson(accumulatedAssistantText);
        const cleanedAssistantText = scrubSecretText(
          dsmlStrippedText,
          redactionState.knownSecretLiterals
        );
        const hasAssistantText = cleanedAssistantText.trim().length > 0;
        const needsPostFailureAppend =
          !isDebrief &&
          extraWidgetsCreatedThisTurn === 0 &&
          !hasPostFallbackProse &&
          (emittedFallbacksForMessage.length > 0 || showAnotherWayCapReached);
        const needsWordsOnlyFallback =
          needsPostFailureAppend ||
          (!isDebrief &&
            !hasAssistantText &&
            extraWidgetsCreatedThisTurn === 0 &&
            (showAnotherWayButtonRequested || showAnotherWayMode) &&
            sawStrippedRawToolOrJson);

        let outcomeStatus: Exclude<TurnStatus, 'running'>;
        if (
          finishReason === 'length' ||
          inputBudgetExhausted ||
          budgetAfter(steps).remaining < 0 ||
          (completionTokens !== null && completionTokens >= turnCompletionLimit())
        ) {
          outcomeStatus = 'incomplete_length';
        } else if (
          !hasAssistantText &&
          !needsWordsOnlyFallback &&
          openedWidgetKinds.size === 0 &&
          emittedA2uiForMessage.length === 0 &&
          emittedFallbacksForMessage.length === 0
        ) {
          outcomeStatus = 'incomplete_empty';
        } else {
          outcomeStatus = 'completed';
        }

        const fallbackPlainExplanation =
          outcomeStatus === 'completed' && needsWordsOnlyFallback
            ? buildSafeWordsOnlyFallback(currentStepTitle, currentStepIdea, openQuestionsOnPage)
            : '';

        const synthesizedWidgetIntro =
          outcomeStatus === 'completed' &&
          !hasAssistantText &&
          !fallbackPlainExplanation &&
          (openedWidgetKinds.size > 0 || emittedA2uiForMessage.length > 0)
            ? isDebrief && openedPractice.size > 0
              ? PLAIN_PRACTICE_INTRO
              : !isDebrief && extraWidgetsCreatedThisTurn > 0 && finishedNewViewsThisTurn.length > 0
                ? introductionToShowForViews('', finishedNewViewsThisTurn, openQuestionsOnPage)
              : !isDebrief && extraWidgetsCreatedThisTurn > 0
                ? `I opened another view of "${currentStepTitle}" under "Another way to see it"—try exploring it and let me know what stands out.`
                : 'I updated the workspace view—take a look and let me know what stands out.'
            : '';

        const appendFallbackToPreamble =
          hasAssistantText && needsPostFailureAppend && Boolean(fallbackPlainExplanation);
        const finalAssistantText = appendFallbackToPreamble
          ? `${cleanedAssistantText}\n\n${fallbackPlainExplanation}`
          : hasAssistantText
            ? cleanedAssistantText
            : fallbackPlainExplanation || synthesizedWidgetIntro;

        const assistantParts: UIMessage['parts'] = [];
        if (finalAssistantText) {
          assistantParts.push({ type: 'text', text: finalAssistantText });
        }
        for (const a2uiPayload of emittedA2uiForMessage) {
          assistantParts.push({
            type: 'data-a2ui',
            data: a2uiPayload,
          } as unknown as UIMessage['parts'][number]);
        }
        for (const fbPayload of emittedFallbacksForMessage) {
          assistantParts.push({
            type: 'data-widget-fallback',
            data: fbPayload,
          } as unknown as UIMessage['parts'][number]);
        }
        for (const newView of createdLessonViewsThisTurn) {
          assistantParts.push({
            type: 'data-new-view',
            data: newView,
          } as unknown as UIMessage['parts'][number]);
        }

        const cardAtEnd = cardAfterReply(debriefContext, finalAssistantText);
        assistantParts.push(
          ...questionFocusPart({ from: debriefContext?.cardPosition, to: cardAtEnd })
        );

        const assistantMessage: UIMessage | null =
          outcomeStatus === 'completed' && assistantParts.length > 0
            ? {
                id: `asst_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
                role: 'assistant',
                parts: assistantParts,
              }
            : null;

        const commitResult = await finalizeOnce({
          status: outcomeStatus,
          finishReason: finishReason ?? null,
          inputTokens,
          completionTokens,
          cachedTokens,
          assistantMessage,
        });

        // If fenced (e.g. POST /api/tutor/stop already bumped generation), stop cleanly
        if (commitResult.fenced) {
          writer.setOutcome({ status: 'aborted' });
          return;
        }

        moveCard(cardAtEnd);
        const appendedSyntheticText = appendFallbackToPreamble
          ? `\n\n${fallbackPlainExplanation}`
          : hasAssistantText
            ? ''
            : fallbackPlainExplanation || synthesizedWidgetIntro;
        if (appendedSyntheticText && commitResult.committed) {
          const id =
            appendFallbackToPreamble || fallbackPlainExplanation
              ? `plain_fallback_${turn.id}`
              : `widget_intro_${turn.id}`;
          if (firstVisibleWordPerfMs === null && /\S/.test(appendedSyntheticText)) {
            firstVisibleWordPerfMs = performance.now();
          }
          if (/\S/.test(appendedSyntheticText)) {
            hasVisibleWord = true;
            if (activeTurnCtx) {
              activeTurnCtx.hasVisibleWord = true;
            }
          }
          writer.write({ type: 'text-start', id });
          writer.write({ type: 'text-delta', id, delta: appendedSyntheticText });
          writer.write({ type: 'text-end', id });
        }

        const durationMs = Math.max(0, Math.round(performance.now() - params.requestStartMs));
        const ttftMs =
          firstVisibleWordPerfMs !== null
            ? Math.min(durationMs, Math.max(0, Math.round(firstVisibleWordPerfMs - params.requestStartMs)))
            : null;

        const statusPayload: DataTurnStatusPayload = {
          turnId: turn.id,
          logicalTurnId: turn.logicalTurnId,
          generation: turn.generation,
          status: outcomeStatus,
          finishReason: finishReason ?? null,
          canRetry:
            outcomeStatus === 'incomplete_length' || outcomeStatus === 'incomplete_empty',
          inputTokens,
          completionTokens,
          cachedTokens,
          compacted: compacted.compacted,
          compactionVersion:
            compacted.updatedSummary?.version ?? loadedSession.compactionVersion,
          resolvedNamespace,
          stepCount: steps.length,
          ttftMs,
          durationMs,
        };

        writer.write({
          type: 'data-turn-status',
          data: statusPayload,
          transient: true,
        });
        writer.write({
          type: 'finish',
          finishReason,
        });
        writer.setOutcome({ status: 'completed' });
      } catch (err) {
        void Promise.resolve(result.consumeStream()).catch(() => {});
        if (turnAbort.signal.aborted) {
          const isDeadline = deadlineTriggered || Boolean(activeTurnCtx?.deadlineExceeded);
          const providerFail = activeTurnCtx?.providerFailure;
          await finalizeOnce({
            status: isDeadline || providerFail ? 'failed' : 'stopped',
            finishReason: isDeadline
              ? 'deadline_exceeded'
              : providerFail
                ? providerFail.errorClass
                : 'stopped',
            inputTokens: null,
            completionTokens: null,
            cachedTokens: null,
            assistantMessage: null,
          });
          writer.setOutcome({ status: 'aborted' });
          return;
        }
        if (activeTurnCtx && !activeTurnCtx.streamFailure) {
          activeTurnCtx.streamFailure = {
            errorClass: normalizeRedactedErrorClass(err) ?? 'runtime_error',
            httpStatus: activeTurnCtx.lastHttpStatus,
          };
        }
        await finalizeOnce({
          status: 'failed',
          finishReason: 'error',
          inputTokens: null,
          completionTokens: null,
          cachedTokens: null,
          assistantMessage: null,
        });
        throw err;
      }
    },
    onError: (err) => {
      console.error('[tutor-turn-engine] turn error:', normalizeRedactedErrorClass(err), {
        turnId: turn.id,
        traceStatus: traceCapture.httpStatus,
      });
      return STATIC_STREAM_ERROR_MESSAGE;
    },
    onEnd: async () => {
      if (!finalized) {
        const isDeadline = deadlineTriggered || Boolean(activeTurnCtx?.deadlineExceeded);
        const providerFail = activeTurnCtx?.providerFailure;
        await finalizeOnce({
          status: isDeadline || providerFail || !turnAbort.signal.aborted ? 'failed' : 'stopped',
          finishReason: isDeadline
            ? 'deadline_exceeded'
            : providerFail
              ? providerFail.errorClass
              : turnAbort.signal.aborted
                ? 'stopped'
                : 'stream_ended_early',
          inputTokens: null,
          completionTokens: null,
          cachedTokens: null,
          assistantMessage: null,
        });
      }
    },
  });

  // Wrap stream so HTTP disconnect / ReadableStream.cancel() aborts upstream LLM promptly
  const baseStream = stream as unknown as ReadableStream<UIMessageChunk>;
  const reader = baseStream.getReader();
  return new ReadableStream<UIMessageChunk>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        controller.enqueue(value);
      } catch (err) {
        if (turnAbort.signal.aborted) {
          controller.close();
          return;
        }
        controller.error(err);
      }
    },
    async cancel(reason) {
      turnAbort.abort(makeAbortError('Stream cancelled by client'));
      await reader.cancel(reason).catch(() => {});
      const isDeadline = deadlineTriggered || Boolean(activeTurnCtx?.deadlineExceeded);
      const providerFail = activeTurnCtx?.providerFailure;
      await finalizeOnce({
        status: isDeadline || providerFail ? 'failed' : 'stopped',
        finishReason: isDeadline
          ? 'deadline_exceeded'
          : providerFail
            ? providerFail.errorClass
            : 'cancelled',
        inputTokens: null,
        completionTokens: null,
        cachedTokens: null,
        assistantMessage: null,
      });
    },
  });
}
