import crypto from 'node:crypto';
import {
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
  assertZeroSecretsSerialized,
  createSseRedactionState,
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
  updateProductionSurfaceTutorPatch,
  upsertProductionSurface,
} from '@/lib/a2ui/surface-store';
import {
  getActiveReleasePair,
  type ActiveReleasePairDTO,
} from '@/lib/content/projections';
import type {
  CitationRecord,
  DataA2uiPayload,
  DataTurnStatusPayload,
  DataWidgetFallbackPayload,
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
  upsertTutorSessionCitations,
  type StoredMessageRow,
  type TutorSessionRow,
} from '@/lib/db/tutor-sessions';
import {
  getDebriefStrategy,
  loadDebriefSessionById,
  type LoadedDebriefSessionContext,
} from '@/lib/debrief';
import {
  auditTutorProseCitations,
  createTutorProseUrlFilter,
  isAllowedOfficialUrl,
} from '@/lib/lesson/citations';
import {
  DEFAULT_SIMULATION_CONFIG,
  HOOK_LIFECYCLE_EXAM_DOMAIN as LESSON_EXAM_DOMAIN,
} from '@/lib/a2ui/simulations';
import {
  startOrResumeLessonSession,
} from '@/lib/lesson/session-service';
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
import { isTestAdaptersEnabled, searchOfficialDocs } from '@/lib/testing/adapters';
import {
  buildCompactedPromptContext,
  buildDebriefCompactedPromptContext,
  buildDebriefImmutableSystemPrompt,
  buildLessonImmutableSystemPrompt,
  estimateModelInputTokens,
  extractPlainTextFromMessage,
  sanitizeMessageForPersistence,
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
  type TutorTurnKind,
} from './lithosai';
import { repairTutorToolCall } from './tool-call-repair';

const RESERVED_FINAL_RESPONSE_TOKENS = 2_048;
const MIN_TOOL_STEP_COMPLETION_TOKENS = 256;
const RESERVED_DEBRIEF_LOADER_INPUT_TOKENS = 3_072;
const RESERVED_SEARCH_RESULT_INPUT_TOKENS = 1_024;
const RESERVED_WIDGET_RESULT_INPUT_TOKENS = 384;
const MAX_SEARCH_SYMBOL_LENGTH = 80;
const MAX_CONFIG_ANNOTATION_LENGTH = 600;
const MAX_MODEL_SEARCH_HITS = 4;
const MAX_MERGED_SEARCH_HITS = 6;
const MAX_MODEL_SEARCH_SNIPPET = 420;
const MODEL_INPUT_FRAMING_TOKENS = 384;
const MAX_EXTRA_WIDGETS_PER_STEP = 2;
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
const FINAL_RESPONSE_CLOSING_INSTRUCTION =
  '[FINAL_RESPONSE_ONLY] Tool calls are closed for this final step. Write your complete, concise learner-facing reply now in plain markdown citing verified [n] handles inline, directly correcting any misconception and ending with a brief check question when teaching. Do not call any tools or output XML/DSML tool tags.';
const SHOW_ANOTHER_WAY_INTRO_CLOSING_INSTRUCTION =
  '[FINAL_RESPONSE_ONLY] The new widget is now open beneath the step under "Another way to see it". Write ONLY 1–2 short, plain sentences introducing this new view and telling the learner one concrete thing to look at or try (cite verified [n] handles if referencing a rule; NEVER reveal ConceptCheck answers or rationales; no raw URLs or tool tags).';
const SHOW_ANOTHER_WAY_WORDS_ONLY_CLOSING_INSTRUCTION =
  '[FINAL_RESPONSE_ONLY] Write a clear, friendly plain-words explanation of the current step\'s core idea from a fresh angle using a concrete everyday example (3–5 short sentences, citing verified [n] handles where relevant). Do NOT mention any widget limit, tool error, failure, or retry, and do not output tool tags.';
const DSML_ARTIFACT_RE = /<[｜|]\s*DSML\s*[｜|][^]*$/i;

function modelSearchEvidence(hits: Array<{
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

const ALL_CREATABLE_WIDGET_KINDS = [
  'architecture_diagram',
  'simulation_lab',
  'config_inspector',
  'scenario_walkthrough',
  'concept_check',
] as const;

const DEBRIEF_DRILL_WIDGET_TOOL_NAMES = [
  'open_config_inspector',
  'open_architecture_diagram',
  'open_concept_check',
  'patch_widget',
] as const;

function buildShowAnotherWayDirective(params: {
  stepTitle: string;
  stepIdea: string;
  authoredWidgetKinds: readonly WidgetKind[];
  existingExtraWidgetKinds: readonly WidgetKind[];
  preferredWidgetKind?: WidgetKind;
  capReached: boolean;
}): string {
  if (params.capReached) {
    return (
      `[SHOW_ANOTHER_WAY_CAP_REACHED]\n` +
      `This step already has ${MAX_EXTRA_WIDGETS_PER_STEP} extra widgets under "Another way to see it".\n` +
      `Do NOT build another widget or mention any widget limit.\n` +
      `Instead, explain the current step's idea ("${params.stepTitle}") in plain words from a fresh angle using a concrete everyday example (3–5 short sentences, citing verified [n] handles where relevant).`
    );
  }

  const usedKinds = new Set<WidgetKind>([
    ...params.authoredWidgetKinds,
    ...params.existingExtraWidgetKinds,
  ]);
  const differentKinds = ALL_CREATABLE_WIDGET_KINDS.filter((k) => !usedKinds.has(k));
  const authoredLabel =
    params.authoredWidgetKinds.length > 0 ? params.authoredWidgetKinds.join(', ') : 'none';
  const existingExtraLabel =
    params.existingExtraWidgetKinds.length > 0
      ? params.existingExtraWidgetKinds.join(', ')
      : 'none';
  const kindRule = params.preferredWidgetKind
    ? `The learner explicitly asked for \`${params.preferredWidgetKind}\` — honor that kind with \`open_${params.preferredWidgetKind}\`.`
    : `Pick a DIFFERENT widget kind from the authored widget (${authoredLabel})${differentKinds.length > 0 ? ` — preferred different kinds: ${differentKinds.join(', ')}` : ''} whenever another kind genuinely suits this step's idea.`;

  return (
    `[SHOW_ANOTHER_WAY]\n` +
    `Build ONE valid, compact Interactive Widget covering the current step's idea: "${params.stepTitle}".\n` +
    `Step idea: ${params.stepIdea.slice(0, 600)}\n` +
    `Authored widget already on this step: ${authoredLabel}.\n` +
    `Existing extra widgets on this step: ${existingExtraLabel}.\n` +
    `${kindRule}\n` +
    `Keep widget JSON compact and focused (under ~300 output tokens) so it opens fast:\n` +
    `- open_architecture_diagram: layout "dag_tb" or "sequence", 3–5 concise nodes/participants with short labels, valid edges/messages, valid roles (user, agent, hook, tool, human, policy) and kinds (allow, deny, normalize, escalate, data).\n` +
    `- open_simulation_lab: use ONLY when one of the 5 archetypes fits directly (agentic_loop, hook_lifecycle, tool_choice_router, context_compaction, validation_retry); 1–2 sentence scenarioSummary.\n` +
    `- open_scenario_walkthrough: 2 short stages, 2–3 choices per stage, 1 concise sentence per prompt and consequenceMarkdown, valid nextStageId or null.\n` +
    `- open_config_inspector: 1 compact tab (10–25 lines max, short example—never huge catalogs) using ONLY the 8 valid formats (mcp_json, claude_md, rules_md, claude_json, hooks_json, settings_json, review_md, tool_schema_json).\n` +
    `- open_concept_check: 1 concise question with 3–4 short options, valid answerKey matching an option id, brief rationale, and citationIndices from loaded sources — NEVER reveal the answer or rationale in prose.\n` +
    `Build the widget directly now using the verified loaded sources above. Do NOT reuse the authored widget's surfaceId.\n` +
    `After the widget opens, write ONLY 1–2 short plain sentences introducing it and telling the learner one thing to look at or try.\n` +
    `If a widget cannot be built, do NOT mention any error or retry — explain this step's idea plainly in words.`
  );
}

function extractFocusItemPositionFromRequest(requestBody: TutorRequestBody): number | null {
  const ctx = requestBody.widgetEvent?.context;
  if (!ctx || typeof ctx !== 'object') return null;
  const raw =
    typeof ctx.focusItemPosition === 'number'
      ? ctx.focusItemPosition
      : typeof ctx.itemPosition === 'number'
        ? ctx.itemPosition
        : null;
  if (raw !== null && Number.isInteger(raw) && raw >= 0) {
    return raw;
  }
  return null;
}

declare global {
  var __introspectActiveTurnControllers: Map<string, AbortController> | undefined;
}

function getActiveTurnRegistry(): Map<string, AbortController> {
  if (!globalThis.__introspectActiveTurnControllers) {
    globalThis.__introspectActiveTurnControllers = new Map();
  }
  return globalThis.__introspectActiveTurnControllers;
}

export function registerActiveTurnAbort(turnId: string, controller: AbortController): void {
  getActiveTurnRegistry().set(turnId, controller);
}

function makeAbortError(message: string): Error {
  return new DOMException(message, 'AbortError');
}

export function abortActiveTurnInProcess(turnId: string): boolean {
  const ctrl = getActiveTurnRegistry().get(turnId);
  if (!ctrl) return false;
  try {
    ctrl.abort(makeAbortError('Stopped by learner'));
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
      return sanitizeMessageForPersistence(candidate);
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
  requestStartMs: number;
  maxInputTokens?: number;
  deadlineMs?: number;
  /** Server-resolved turn kind controlling reasoning_effort (ADR-0007). */
  turnKind?: TutorTurnKind;
  /** Pre-verified session row from route handler to avoid duplicate DB lookups. */
  existingSession?: TutorSessionRow;
  /** Pre-fetched active release pair from route handler to avoid duplicate DB lookups. */
  activeReleasePair?: ActiveReleasePairDTO | null;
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

  let loadedSession: TutorSessionRow;
  let committedMessages: StoredMessageRow[];
  let initialSurfaces: Awaited<ReturnType<typeof listProductionSurfaces>>;
  let initialCitations: CitationRecord[];
  let debriefContext: LoadedDebriefSessionContext | null = null;
  let lessonLoadedContext: Extract<
    Awaited<ReturnType<typeof startOrResumeLessonSession>>,
    { ok: true }
  >['context'] | null = null;

  if (hasVerifiedSession && params.existingSession) {
    sessionRow = params.existingSession;
    const isDebrief = sessionRow.sessionKind === 'debrief';
    const resolvedActivePairPromise =
      params.activeReleasePair !== undefined
        ? Promise.resolve(params.activeReleasePair)
        : getDbPool().then((pool) => getActiveReleasePair(pool));

    if (isDebrief) {
      const focusPos = extractFocusItemPositionFromRequest(requestBody);
      const [loadedDebrief, resolvedPair, hasUserMsg] = await Promise.all([
        loadDebriefSessionById({
          learnerId,
          sessionId,
          focusItemPosition: focusPos,
          existingSession: sessionRow,
          activeReleasePair: params.activeReleasePair,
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
        : getActiveReleasePair(pool),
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

    if (sessionRow.sessionKind === 'debrief') {
      const focusPos = extractFocusItemPositionFromRequest(requestBody);
      const loadedDebrief = await loadDebriefSessionById({
        learnerId,
        sessionId,
        focusItemPosition: focusPos,
        existingSession: sessionRow,
        activeReleasePair: activePair,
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

  const showAnotherWayButtonRequested =
    !isDebrief && (Boolean(requestBody.showAnotherWay) || params.turnKind === 'show_another_way');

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

  // Partition Lesson surfaces into authored step widgets vs extra per-step widgets (#66)
  const currentBeatIndex = lessonLoadedContext?.progress.currentBeatIndex ?? 0;
  const currentBeat =
    lessonLoadedContext?.beats[currentBeatIndex] ?? lessonLoadedContext?.beats[0];
  const currentStepTitle =
    currentBeat?.learner?.title ||
    currentBeat?.title ||
    lessonLoadedContext?.lesson.title ||
    'Current step';
  const currentStepIdea =
    currentBeat?.learner?.explain ||
    currentBeat?.targetConcept ||
    (typeof lessonLoadedContext?.lesson.blueprint.learning_goal === 'string'
      ? lessonLoadedContext.lesson.blueprint.learning_goal
      : '');

  const authoredSurfaceIdsAll = new Set<string>();
  const currentStepAuthoredAssetIds = new Set<string>(currentBeat?.assetIds ?? []);
  if (lessonLoadedContext) {
    for (const beat of lessonLoadedContext.beats) {
      for (const aid of beat.assetIds) {
        authoredSurfaceIdsAll.add(makeStageSurfaceId(aid));
        authoredSurfaceIdsAll.add(makeInlineSurfaceId(aid));
      }
    }
    const rawQuizAssetIds = lessonLoadedContext.lesson.blueprint.quiz_asset_ids;
    if (Array.isArray(rawQuizAssetIds)) {
      for (const rawId of rawQuizAssetIds) {
        const aid = String(rawId ?? '').trim();
        if (!aid) continue;
        authoredSurfaceIdsAll.add(makeStageSurfaceId(aid));
        authoredSurfaceIdsAll.add(makeInlineSurfaceId(aid));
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
  const remainingExtraSlotsForStep = () =>
    Math.max(0, MAX_EXTRA_WIDGETS_PER_STEP - currentStepExtraSurfaceIds.size);

  const resolveLessonExtraSurfaceId = (
    requestedSurfaceId: string | undefined,
    kindShort: string,
    placement: 'stage' | 'inline'
  ): string | undefined => {
    if (isDebrief) return requestedSurfaceId;
    const trimmed = requestedSurfaceId?.trim();
    if (!trimmed) {
      return `extra_s${currentBeatIndex + 1}_${kindShort}_${turn.id.slice(-6)}`;
    }
    const canonical =
      placement === 'inline' ? makeInlineSurfaceId(trimmed) : makeStageSurfaceId(trimmed);
    if (authoredSurfaceIdsAll.has(canonical) || otherStepExtraSurfaceIds.has(canonical)) {
      return `${trimmed.slice(0, 40)}_extra_${turn.id.slice(-6)}`;
    }
    return trimmed;
  };

  // Merge live client surface projections with persisted open surfaces (active Stage tab first)
  // so the Tutor always receives every open widget's redacted state, including unsaved edits.
  const orderedSurfaces = [...initialSurfaces].sort((a, b) => {
    const activeDiff = Number(Boolean(b.isActiveStageTab)) - Number(Boolean(a.isActiveStageTab));
    if (activeDiff !== 0) return activeDiff;
    return (a.displayOrder ?? 0) - (b.displayOrder ?? 0);
  });
  const clientProjectionById = new Map<string, SurfaceProjection>();
  for (const p of requestBody.surfaceProjections ?? []) {
    clientProjectionById.set(p.surfaceId, {
      ...p,
      summary: redactSecretsDeep(p.summary ?? {}, {
        allowGradedFeedbackSlice: p.widgetKind === 'concept_check',
      }),
    });
  }
  const mergedProjections: SurfaceProjection[] = [];
  const seenSurfaceIds = new Set<string>();
  for (const s of orderedSurfaces) {
    seenSurfaceIds.add(s.surfaceId);
    const persistedSummary = redactSecretsDeep(s.state ?? {}, {
      allowGradedFeedbackSlice: s.widgetKind === 'concept_check',
    });
    const clientProj = clientProjectionById.get(s.surfaceId);
    mergedProjections.push({
      surfaceId: s.surfaceId,
      widgetKind: s.widgetKind,
      placement: s.placement,
      revision: clientProj?.revision ?? s.revision,
      summary: clientProj
        ? { ...persistedSummary, ...clientProj.summary }
        : persistedSummary,
    });
  }
  for (const [surfaceId, clientProj] of clientProjectionById) {
    if (!seenSurfaceIds.has(surfaceId)) {
      mergedProjections.push(clientProj);
    }
  }
  const effectiveProjections: SurfaceProjection[] = mergedProjections;

  // Leave room to resend the pinned context with verified tool results for final prose.
  // History uses a 4-char estimate; the serialized provider estimate below budgets 3 UTF-8 bytes.
  const historyInputBudget = Math.floor(maxInputTokens * 3 / 8);
  const dynamicCitations = initialCitations.filter((c) => c.sourceStage === 'search_docs');
  let compacted: CompactedPromptResult;

  if (isDebrief && debriefContext) {
    const immutableSystemPrompt = buildDebriefImmutableSystemPrompt({
      debriefSummary: debriefContext.debriefSummary,
      preloadedItems: debriefContext.preloadedItems,
      triageSummaryLines: debriefContext.triageSummaryLines,
      preloadedCitations: debriefContext.citations,
      outOfScopeRules: debriefContext.outOfScopeRules,
    });
    compacted = buildDebriefCompactedPromptContext({
      immutableSystemPrompt,
      committedMessages,
      pendingUserMessage: incomingUserMessage,
      existingSummary: loadedSession.compactionSummary,
      debriefSummary: debriefContext.debriefSummary,
      preloadedItems: debriefContext.preloadedItems,
      focusedItem: debriefContext.focusedItem,
      focusedScenario: debriefContext.focusedScenario,
      dynamicCitations,
      surfaceProjections: effectiveProjections,
      maxInputTokens: historyInputBudget,
    });
  } else if (lessonLoadedContext) {
    const immutableSystemPrompt = buildLessonImmutableSystemPrompt({
      lesson: lessonLoadedContext.lesson,
      beats: lessonLoadedContext.beats,
      preloadedCitations: lessonLoadedContext.citations,
      outOfScopeRules: lessonLoadedContext.outOfScopeRules,
    });
    compacted = buildCompactedPromptContext({
      immutableSystemPrompt,
      committedMessages,
      pendingUserMessage: incomingUserMessage,
      existingSummary: loadedSession.compactionSummary,
      beats: lessonLoadedContext.beats,
      progress: lessonLoadedContext.progress,
      dynamicCitations,
      surfaceProjections: effectiveProjections,
      maxInputTokens: historyInputBudget,
    });
  } else {
    throw new Error('Failed to load session context');
  }

  // Unified AbortController: client disconnect + POST /api/tutor/stop + 120s application deadline
  const turnAbort = new AbortController();
  registerActiveTurnAbort(turn.id, turnAbort);

  const deadlineTimer = setTimeout(() => {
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
  let currentCitations: CitationRecord[] = [...initialCitations];
  let accumulatedAssistantText = '';
  let finalized = false;

  // Per-turn widget & redaction guards
  const redactionState = createSseRedactionState();
  const widgetFailuresByKind = new Map<WidgetKind, number>();
  let lastWidgetRepairNote: { widgetKind: WidgetKind; error: string } | null = null;
  let searchDocsCalledThisTurn = false;
  let searchQueue: Promise<void> = Promise.resolve();
  let searchAttempts = 0;
  let searchDegraded = false;
  const seenSearchQueries = new Set<string>();
  let verifiedSearchEvidence: ReturnType<typeof modelSearchEvidence> = [];
  let inlineConceptChecksThisTurn = 0;
  const emittedA2uiForMessage: DataA2uiPayload[] = [];
  const emittedFallbacksForMessage: DataWidgetFallbackPayload[] = [];

  // Unified "Show me another way" state shared by BOTH the button and typed widget requests (#66)
  let showAnotherWayCapReached =
    showAnotherWayButtonRequested && remainingExtraSlotsForStep() <= 0;
  let showAnotherWayMode =
    showAnotherWayButtonRequested && !showAnotherWayCapReached;
  let activeShowAnotherWayDirective: string | null = showAnotherWayButtonRequested
    ? buildShowAnotherWayDirective({
        stepTitle: currentStepTitle,
        stepIdea: currentStepIdea,
        authoredWidgetKinds: authoredWidgetKindsOnStep,
        existingExtraWidgetKinds: currentStepExtraWidgetKinds,
        capReached: showAnotherWayCapReached,
      })
    : null;
  let extraWidgetsCreatedThisTurn = 0;

  let currentTurnKind: TutorTurnKind =
    params.turnKind ??
    (isDebrief
      ? 'debrief'
      : showAnotherWayButtonRequested
        ? 'show_another_way'
        : 'lesson_chat');
  const activeTurnCtx = getActiveTutorTurnContext();
  if (activeTurnCtx) {
    activeTurnCtx.effectiveTurnKind = currentTurnKind;
  }

  const { model, traceCapture } = createLithosChatModel({
    turnKind: currentTurnKind,
    getTurnKind: () => currentTurnKind,
    getStepMaxCompletionTokens: () => {
      const remaining = Math.max(1, TUTOR_MAX_COMPLETION_TOKENS - spentCompletionTokens);
      const cap = finalResponseOnly ? remaining : Math.max(1, remaining - RESERVED_FINAL_RESPONSE_TOKENS);
      stepCompletionCaps[currentStepIndex] = cap;
      return cap;
    },
  });

  const cleanupTimers = () => {
    clearTimeout(deadlineTimer);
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
        await triggerAnswerDisclosureAlert({
          scope: 'tutor',
          surface: 'persistAssistantMessage',
          detectedKeyPath:
            leakErr instanceof Error ? scrubTelemetryString(leakErr.message) : 'secret_leak',
        }).catch(() => {});
        throw leakErr;
      }
    }

    const assistantMessageText =
      finalParams.status === 'completed' && sanitizedAssistant
        ? JSON.stringify(sanitizedAssistant)
        : null;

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
      compactionSummary: compacted.compacted ? compacted.updatedSummary : null,
    });
    return { committed: res.committed, fenced: res.fenced };
  };

  const originalUiMessages: TutorUIMessage[] = [
    ...committedMessages.map((m) => m.message as TutorUIMessage),
    ...(incomingUserMessage ? [incomingUserMessage as TutorUIMessage] : []),
  ];

  const defaultDrillTaskStatement =
    debriefContext?.focusedItem?.primaryTaskStatementId ??
    debriefContext?.preloadedItems[0]?.primaryTaskStatementId ??
    '1.5';
  const defaultDrillExamDomain =
    debriefContext?.focusedItem?.domainId ??
    debriefContext?.preloadedItems[0]?.domainId ??
    LESSON_EXAM_DOMAIN;

  const stream = createUIMessageStream<TutorUIMessage>({
    originalMessages: originalUiMessages,
    execute: async ({ writer }) => {
      const openedWidgetKinds = new Set<WidgetKind>();
      const configSources = new Set<number>();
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
          void triggerAnswerDisclosureAlert({
            scope: 'tutor',
            surface: `emitValidatedA2ui:${redactedPayload.widgetKind}`,
            detectedKeyPath:
              leakErr instanceof Error ? scrubTelemetryString(leakErr.message) : 'secret_leak',
          }).catch(() => {});
          throw leakErr;
        }
        openedWidgetKinds.add(redactedPayload.widgetKind);
        if (!turnAbort.signal.aborted) {
          writer.write({
            type: 'data-a2ui',
            data: redactedPayload,
          });
        }
        if (redactedPayload.placement === 'inline') {
          emittedA2uiForMessage.push(redactedPayload);
        }
      };

      const executeWidgetWithSelfRepair = async <TResult extends Record<string, unknown>>(
        kind: WidgetKind,
        surfaceIdHint: string | undefined,
        runFn: () => Promise<TResult>
      ): Promise<Record<string, unknown>> => {
        if (turnAbort.signal.aborted) {
          return { ok: false, aborted: true };
        }

        const priorFailures = widgetFailuresByKind.get(kind) ?? 0;
        if (priorFailures >= 2) {
          return {
            ok: false,
            retryAllowed: false,
            fallbackActivated: true,
            error: `Validation self-repair already exhausted for ${kind} in this turn.`,
            instruction:
              'Do not call this widget tool again this turn; continue cleanly in grounded prose with [n] citations.',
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

          return await runFn();
        } catch (err) {
          if (err instanceof ExtraWidgetStepCapReachedError) {
            showAnotherWayCapReached = true;
            return {
              ok: false,
              capReached: true,
              instruction: buildShowAnotherWayDirective({
                stepTitle: currentStepTitle,
                stepIdea: currentStepIdea,
                authoredWidgetKinds: authoredWidgetKindsOnStep,
                existingExtraWidgetKinds: currentStepExtraWidgetKinds,
                capReached: true,
              }),
            };
          }
          const rawReason = err instanceof Error ? err.message : String(err);
          const safeReason = scrubSecretText(rawReason, redactionState.knownSecretLiterals);
          const nextFailures = priorFailures + 1;
          widgetFailuresByKind.set(kind, nextFailures);

          if (nextFailures === 1) {
            lastWidgetRepairNote = { widgetKind: kind, error: safeReason };
            return {
              ok: false,
              retryAllowed: true,
              attempt: 1,
              error: safeReason,
              instruction:
                'A2UI validation failed on attempt 1. Fix the schema/parameter error and retry ONCE.',
            };
          }

          lastWidgetRepairNote = null;
          // Second failure: leave ALL committed surfaces & drafts untouched, emit data-widget-fallback
          const fallbackPayload: DataWidgetFallbackPayload = {
            ...(surfaceIdHint ? { surfaceId: surfaceIdHint } : {}),
            widgetKind: kind,
            reason: safeReason,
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
              'Widget creation could not complete. Existing surfaces and learner drafts were preserved intact. Do NOT mention any error, widget failure, or retry—explain the current step\'s idea clearly in plain words from a fresh angle with verified [n] citations.',
          };
        }
      };

      const checkLessonWidgetCreationGate = () => {
        if (isDebrief) return null;
        if (!showAnotherWayMode) {
          return {
            ok: false,
            blocked: true,
            reason:
              'Widget creation is only enabled in Show me another way mode. Answer concisely in grounded prose with [n] citations.',
          };
        }
        if (remainingExtraSlotsForStep() <= 0) {
          showAnotherWayCapReached = true;
          return {
            ok: false,
            capReached: true,
            instruction: buildShowAnotherWayDirective({
              stepTitle: currentStepTitle,
              stepIdea: currentStepIdea,
              authoredWidgetKinds: authoredWidgetKindsOnStep,
              existingExtraWidgetKinds: currentStepExtraWidgetKinds,
              capReached: true,
            }),
          };
        }
        return null;
      };

      const recordCreatedLessonExtraSurface = (persisted: {
        surfaceId: string;
        widgetKind: WidgetKind;
        assetId?: string | null;
      }) => {
        if (!isDebrief && !persisted.assetId) {
          if (!currentStepExtraSurfaceIds.has(persisted.surfaceId)) {
            currentStepExtraSurfaceIds.add(persisted.surfaceId);
            currentStepExtraWidgetKinds.push(persisted.widgetKind);
          }
          extraWidgetsCreatedThisTurn += 1;
        }
      };

      const searchSymbolSchema = z.string().min(1).max(MAX_SEARCH_SYMBOL_LENGTH);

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
            const capReached = remainingExtraSlotsForStep() <= 0;
            activeShowAnotherWayDirective = buildShowAnotherWayDirective({
              stepTitle: currentStepTitle,
              stepIdea: currentStepIdea,
              authoredWidgetKinds: authoredWidgetKindsOnStep,
              existingExtraWidgetKinds: currentStepExtraWidgetKinds,
              preferredWidgetKind: input.preferredWidgetKind,
              capReached,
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
            showAnotherWayMode = true;
            showAnotherWayCapReached = false;
            currentTurnKind = 'show_another_way';
            if (activeTurnCtx) {
              activeTurnCtx.effectiveTurnKind = 'show_another_way';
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
          description:
            'Hybrid search (2-clause dense + BM25 RRF) across the active curated official CCA-F documentation corpus. Returns verified [n] citations.',
          inputSchema: z.object({
            query: z.string().min(2).max(300),
            examDomain: z.enum(['d1', 'd2', 'd3', 'd4', 'd5']).optional(),
            taskStatement: z.string().max(12).optional(),
            productArea: z
              .enum(['agent-sdk', 'claude-code', 'anthropic-api', 'mcp', 'exam-guide'])
              .optional(),
            symbols: z
              .union([z.array(searchSymbolSchema).max(6), searchSymbolSchema])
              .optional(),
            topK: z.number().int().min(1).max(8).default(5),
          }),
          execute: async (input) => {
            const buildSearchFollowUpInstruction = (handles: string[]) => {
              const handleList = handles.length > 0 ? handles.join(', ') : '[n]';
              if (showAnotherWayMode && extraWidgetsCreatedThisTurn === 0 && remainingExtraSlotsForStep() > 0) {
                return `Verified official evidence loaded (${handleList}). Now build the widget using one of the typed open_* tools with these citations, then write a 1–2 sentence introduction.`;
              }
              return `Verified official evidence loaded (${handleList}). Do not call search_docs again unless another distinct rule is missing; write your concise learner-facing answer now citing these [n] handles inline.`;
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
                    results: verifiedSearchEvidence,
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

                const upserted = await upsertTutorSessionCitations(
                  sessionId,
                  searchRes.chunks,
                  'search_docs',
                  resolvedCorpusVersion
                );
                currentCitations = upserted.allCitations;

                if (!turnAbort.signal.aborted) {
                  writer.write({
                    type: 'data-citation',
                    data: { citations: upserted.allCitations },
                    transient: true,
                  });
                }

                const results = upserted.resolvedByChunk.map(({ chunk, citation }) => ({
                  citationIndex: citation.index,
                  handle: `[${citation.index}]`,
                  docTitle: citation.docTitle,
                  docSlug: citation.docSlug,
                  headingPath: citation.headingPath,
                  corpusVersion: citation.corpusVersion,
                  scopeStatus: chunk.scopeStatus,
                  snippet: chunk.chunkText.slice(0, 750),
                }));

                const compactHits = modelSearchEvidence(results);
                const seenHandles = new Set(verifiedSearchEvidence.map((item) => item.handle));
                for (const hit of compactHits) {
                  if (!seenHandles.has(hit.handle) && verifiedSearchEvidence.length < MAX_MERGED_SEARCH_HITS) {
                    verifiedSearchEvidence.push(hit);
                    seenHandles.add(hit.handle);
                  }
                }

                const citationHandles = compactHits.map((hit) => hit.handle);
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
          toModelOutput: ({ output }) =>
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
                      : modelSearchEvidence(output.results),
                  },
                }
              : { type: 'json', value: output },
        }),

        // 1. open_config_inspector (Stage)
        open_config_inspector: tool({
          description:
            'Open a persistent Stage ConfigInspector widget displaying editable multi-file config tabs across the 8 config formats (mcp_json, claude_md, rules_md, claude_json, hooks_json, settings_json, review_md, tool_schema_json) with optional reference files for deterministic $0 validation and diffing. EVERY tab fileKind and format MUST be one of those 8 config formats — NEVER add .py/.sh/.ts script tabs or invent values like "tools" or "json". Keep tutorAnnotation <= 550 chars and hint <= 450 chars. Include loaded official source indices supporting the exercise.',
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
            const blocked = checkLessonWidgetCreationGate();
            if (blocked) return blocked;
            const targetSurfaceId = resolveLessonExtraSurfaceId(input.surfaceId, 'cfg', 'stage');
            return executeWidgetWithSelfRepair('config_inspector', targetSurfaceId, async () => {
              const citations = currentCitations
                .filter((citation) => input.citations?.includes(citation.index) && isAllowedOfficialUrl(citation.citationUrl))
                .map((citation) => citation.index);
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

              const persisted = await upsertProductionSurface({
                sessionId,
                surfaceId: compiled.surfaceId,
                placement: 'stage',
                widgetKind: 'config_inspector',
                title: compiled.title,
                createSurfaceMessage: compiled.createSurfaceMessage,
                state: compiled.state,
                activateStageTab: true,
                beatIndex: !isDebrief ? currentBeatIndex : null,
                beatId: !isDebrief ? (currentBeat?.beatId ?? null) : null,
                maxExtraPerStep: !isDebrief ? MAX_EXTRA_WIDGETS_PER_STEP : undefined,
              });

              recordCreatedLessonExtraSurface(persisted);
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
              for (const index of citations) configSources.add(index);

              return {
                ok: true,
                surfaceId: persisted.surfaceId,
                placement: persisted.placement,
                widgetKind: persisted.widgetKind,
                revision: persisted.revision,
                citations,
              };
            });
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
            const blocked = checkLessonWidgetCreationGate();
            if (blocked) return blocked;
            const targetSurfaceId = resolveLessonExtraSurfaceId(input.surfaceId, 'arch', 'stage');
            return executeWidgetWithSelfRepair('architecture_diagram', targetSurfaceId, async () => {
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
                citations: input.citations,
              });

              const persisted = await upsertProductionSurface({
                sessionId,
                surfaceId: compiled.surfaceId,
                placement: 'stage',
                widgetKind: 'architecture_diagram',
                title: compiled.title,
                createSurfaceMessage: compiled.createSurfaceMessage,
                state: compiled.state,
                activateStageTab: true,
                beatIndex: !isDebrief ? currentBeatIndex : null,
                beatId: !isDebrief ? (currentBeat?.beatId ?? null) : null,
                maxExtraPerStep: !isDebrief ? MAX_EXTRA_WIDGETS_PER_STEP : undefined,
              });

              recordCreatedLessonExtraSurface(persisted);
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

              return {
                ok: true,
                surfaceId: persisted.surfaceId,
                placement: persisted.placement,
                widgetKind: persisted.widgetKind,
                layout: input.layout,
                revision: persisted.revision,
              };
            });
          },
        }),

        // 3. open_simulation_lab (Stage — all 5 CCA-F archetypes)
        open_simulation_lab: tool({
          description:
            'Open a persistent Stage SimulationLab backed by a deterministic $0 declarative state machine across all 5 CCA-F archetypes (agentic_loop, hook_lifecycle, tool_choice_router, context_compaction, validation_retry). Keep scenarioSummary concise (<= 550 chars) and tutorAnnotation <= 550 chars. Preserves existing learner config and notes.',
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
            const blocked = checkLessonWidgetCreationGate();
            if (blocked) return blocked;
            const targetSurfaceId = resolveLessonExtraSurfaceId(
              input.surfaceId,
              `sim_${input.archetype.slice(0, 6)}`,
              'stage'
            );
            const targetIdHint = targetSurfaceId || `stage_sim_${input.archetype}`;
            return executeWidgetWithSelfRepair('simulation_lab', targetIdHint, async () => {
              const compiled = compileSimulationLabSurface({
                surfaceId: targetSurfaceId || `sim_${input.archetype}`,
                useStagePrefix: true,
                archetype: input.archetype,
                title: input.title,
                scenarioSummary: input.scenarioSummary,
                config: input.archetype === 'hook_lifecycle' ? DEFAULT_SIMULATION_CONFIG : undefined,
                tutorAnnotation: input.tutorAnnotation,
                citations: input.citations,
              });

              const persisted = await upsertProductionSurface({
                sessionId,
                surfaceId: compiled.surfaceId,
                placement: 'stage',
                widgetKind: 'simulation_lab',
                title: compiled.title,
                createSurfaceMessage: compiled.createSurfaceMessage,
                state: compiled.state,
                activateStageTab: true,
                beatIndex: !isDebrief ? currentBeatIndex : null,
                beatId: !isDebrief ? (currentBeat?.beatId ?? null) : null,
                maxExtraPerStep: !isDebrief ? MAX_EXTRA_WIDGETS_PER_STEP : undefined,
              });

              recordCreatedLessonExtraSurface(persisted);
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

              return {
                ok: true,
                surfaceId: persisted.surfaceId,
                archetype: input.archetype,
                placement: persisted.placement,
                widgetKind: persisted.widgetKind,
                revision: persisted.revision,
              };
            });
          },
        }),

        // 4. open_scenario_walkthrough (Stage)
        open_scenario_walkthrough: tool({
          description:
            'Open a persistent Stage ScenarioWalkthrough widget with multi-stage authored branching enterprise decisions, deterministic consequences, trade-off notes, and risk levels. EVERY stage MUST include a non-empty choices array (2-4 choices, each with consequenceMarkdown); keep to 2-3 concise stages so every stage has complete choices, and keep tutorAnnotation/explanationNote <= 550 chars.',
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
            const blocked = checkLessonWidgetCreationGate();
            if (blocked) return blocked;
            const targetSurfaceId = resolveLessonExtraSurfaceId(input.surfaceId, 'scn', 'stage');
            return executeWidgetWithSelfRepair('scenario_walkthrough', targetSurfaceId, async () => {
              const compiled = compileScenarioWalkthroughSurface({
                surfaceId: targetSurfaceId,
                sessionId,
                scenarioId: input.scenarioId,
                title: input.title,
                subtitle: input.subtitle,
                stages: input.stages,
                tutorAnnotation: input.tutorAnnotation,
                explanationNote: input.explanationNote,
                hint: input.hint,
                citations: input.citations,
              });

              const persisted = await upsertProductionSurface({
                sessionId,
                surfaceId: compiled.surfaceId,
                placement: 'stage',
                widgetKind: 'scenario_walkthrough',
                title: compiled.title,
                createSurfaceMessage: compiled.createSurfaceMessage,
                state: compiled.state,
                activateStageTab: true,
                beatIndex: !isDebrief ? currentBeatIndex : null,
                beatId: !isDebrief ? (currentBeat?.beatId ?? null) : null,
                maxExtraPerStep: !isDebrief ? MAX_EXTRA_WIDGETS_PER_STEP : undefined,
              });

              recordCreatedLessonExtraSurface(persisted);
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

              return {
                ok: true,
                surfaceId: persisted.surfaceId,
                placement: persisted.placement,
                widgetKind: persisted.widgetKind,
                revision: persisted.revision,
              };
            });
          },
        }),

        // 5. open_concept_check (Inline — ungraded, excludedFromMastery: true, server-only secrets)
        open_concept_check: tool({
          description:
            'Emit an ungraded inline ConceptCheck (single_choice A-D, multi_select, or spot_the_bug; max 1 per turn; excluded from Mastery). Keep prompt <= 550 chars, option labels <= 240 chars, and rationale <= 950 chars. Server strips answerKey, correctOptionIds, rationales, and flawTypes into server-only storage before compiling or streaming.',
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
            taskStatement: z.string().min(1).max(32).default(defaultDrillTaskStatement),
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
          execute: async (input) => {
            // Register secret literals immediately so ANY downstream error/prose scrubs them
            registerTurnSecrets(redactionState, {
              rationale: input.rationale,
              perOptionRationales: input.perOptionRationales,
            });

            const blocked = checkLessonWidgetCreationGate();
            if (blocked) return blocked;
            if (inlineConceptChecksThisTurn >= 1) {
              return {
                ok: false,
                retryAllowed: false,
                error: 'Maximum 1 inline ConceptCheck per turn reached.',
              };
            }
            const checkId = input.checkId ?? `chk_${turn.id.slice(-8)}`;
            const targetSurfaceId = resolveLessonExtraSurfaceId(
              input.surfaceId ?? checkId,
              'chk',
              'inline'
            );
            const validCitationSet = new Set(currentCitations.map((c) => c.index));
            const filteredCitations = (input.citationIndices ?? []).filter((idx) =>
              validCitationSet.has(idx)
            );
            const effectiveCitationIndices =
              filteredCitations.length > 0
                ? filteredCitations
                : currentCitations.length > 0
                  ? currentCitations.slice(0, 2).map((c) => c.index)
                  : input.citationIndices && input.citationIndices.length > 0
                    ? input.citationIndices
                    : [1];
            return executeWidgetWithSelfRepair('concept_check', targetSurfaceId, async () => {
              const compiled = compileConceptCheckSurface({
                surfaceId: targetSurfaceId,
                useInlinePrefix: true,
                checkId,
                checkKind: input.checkKind,
                prompt: input.prompt,
                codeSnippet: input.codeSnippet,
                codeLanguage: input.codeLanguage,
                examDomain: input.examDomain,
                taskStatement: input.taskStatement,
                options: input.options,
                answerKey: input.answerKey,
                correctOptionIds: input.correctOptionIds,
                rationale: input.rationale,
                perOptionRationales: input.perOptionRationales,
                flawTypes: input.flawTypes,
                citationIndices: effectiveCitationIndices,
              });

              const persisted = await upsertProductionSurface({
                sessionId,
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

              inlineConceptChecksThisTurn += 1;
              recordCreatedLessonExtraSurface(persisted);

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

              return {
                ok: true,
                surfaceId: persisted.surfaceId,
                checkId,
                checkKind: input.checkKind,
                excludedFromMastery: true,
                placement: persisted.placement,
                revision: persisted.revision,
              };
            });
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

            const { allowed, rejectedLearnerFields, rejectedUnknownOrSecretFields } =
              partitionTutorPatchFields(candidatePatch, existing?.widgetKind);
            const allRejected = [...rejectedLearnerFields, ...rejectedUnknownOrSecretFields];

            // Policy rejection when caller attempts to mutate ONLY learner-owned / forbidden fields
            if (allRejected.length > 0 && Object.keys(allowed).length === 0) {
              return {
                ok: false,
                policyRejected: true,
                rejectedFields: allRejected,
                error: `patch_widget cannot overwrite learner-owned or forbidden field(s): ${allRejected.join(', ')}`,
              };
            }

            return executeWidgetWithSelfRepair(targetKind, surfaceId, async () => {
              if (!existing) {
                throw new Error(`Surface "${surfaceId}" does not exist in this session.`);
              }

              const { updateMessages, nextCreateSurfaceMessage, nextState, patchedFields } =
                applyAllowlistedPatch(existing.publicSnapshot, allowed, {
                  ignoreForbidden: false,
                  widgetKind: existing.widgetKind,
                });

              const persisted = await updateProductionSurfaceTutorPatch({
                sessionId,
                surfaceId: existing.surfaceId,
                nextCreateSurfaceMessage,
                nextState,
              });
              if (!persisted) {
                throw new Error(`Failed to persist patch for surface "${existing.surfaceId}".`);
              }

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
                onCitationsUpdated: (updatedCitations) => {
                  currentCitations = updatedCitations;
                  if (!turnAbort.signal.aborted) {
                    writer.write({
                      type: 'data-citation',
                      data: { citations: updatedCitations },
                      transient: true,
                    });
                  }
                },
              }
            ) ?? {}
          : {};
      const extraDebriefToolNames = Object.keys(extraDebriefTools);

      const tools: Record<string, Tool> = isDebrief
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
          const candidates: string[] = [...CREATABLE_WIDGET_TOOL_NAMES];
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
        const candidates = ['patch_widget', 'show_another_way'];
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
          { type: 'text', text: latestUserText || 'Continue with the current request.' },
        ];
        if (activeShowAnotherWayDirective) {
          compactParts.push({ type: 'text', text: activeShowAnotherWayDirective });
        }
        compactParts.push({
          type: 'text',
          text:
            '[VERIFIED_CURRENT_TURN_TOOL_CONTEXT] ' +
            JSON.stringify({
              officialEvidence: verifiedSearchEvidence,
              openedWidgets: [...openedWidgetKinds],
              configInspectorSources: [...configSources],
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
        return [
          {
            role: 'user',
            content: compactParts,
          },
        ];
      }

      function promptCandidates(
        steps: readonly StepResult<typeof tools>[],
        responses: readonly ModelMessage[]
      ): ModelMessage[][] {
        const paired = recentTurnMessages(modelMessages, responses);
        const compact = compactToolContext(steps);
        // Prefer paired exchanges. If those do not fit, retain current verified evidence
        // and widget outcomes together instead of keeping only the most recent tool.
        return compact ? [...paired.slice(0, 2), compact] : paired;
      }

      const toolInputTokens = new Map(await Promise.all(
        Object.entries(tools).map(async ([name, definition]) => {
          if (STATIC_TOOL_NAMES.has(name)) {
            const cached = STATIC_TOOL_TOKEN_ESTIMATE_CACHE.get(name);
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
            STATIC_TOOL_TOKEN_ESTIMATE_CACHE.set(name, tokens);
          }
          return [name, tokens] as const;
        })
      ));
      const systemInputTokens =
        estimateModelInputTokens(compacted.immutableSystemPrompt) + MODEL_INPUT_FRAMING_TOKENS;
      const stepInputEstimates: number[] = [];
      let inputBudgetExhausted = false;

      function estimatedInput(messages: ModelMessage[], activeTools: string[]): number {
        return systemInputTokens + estimateModelInputTokens(messages) +
          activeTools.reduce((sum, name) => sum + (toolInputTokens.get(name) ?? 0), 0);
      }

      function budgetAfter(steps: readonly StepResult<typeof tools>[]) {
        let remaining = maxInputTokens;
        let maxObservedRatio = 0;
        let completionUsed = 0;
        for (const [index, step] of steps.entries()) {
          const estimate = stepInputEstimates[index];
          const observed = step.usage.inputTokens;
          remaining -= observed ?? estimate;
          completionUsed += step.usage.outputTokens ?? stepCompletionCaps[index];
          if (observed !== undefined && estimate > 0) {
            maxObservedRatio = Math.max(maxObservedRatio, observed / estimate);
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
          return { role: 'user', content: SHOW_ANOTHER_WAY_INTRO_CLOSING_INSTRUCTION };
        }
        if (!isDebrief && (showAnotherWayCapReached || emittedFallbacksForMessage.length > 0)) {
          return { role: 'user', content: SHOW_ANOTHER_WAY_WORDS_ONLY_CLOSING_INSTRUCTION };
        }
        return { role: 'user', content: FINAL_RESPONSE_CLOSING_INSTRUCTION };
      };
      const withClosingNote = (messages: ModelMessage[], stepNumber: number): ModelMessage[] =>
        stepNumber > 0 ? [...messages, buildClosingNoteMessage()] : messages;

      const result = streamText({
        model,
        system: compacted.immutableSystemPrompt,
        messages: modelMessages,
        tools,
        toolChoice: LITHOSAI_TOOL_CHOICE,
        maxOutputTokens: TUTOR_MAX_COMPLETION_TOKENS,
        repairToolCall: async ({ toolCall, error }) =>
          repairTutorToolCall({
            toolCall,
            error,
            tools,
            redactionState,
          }),
        prepareStep: ({ steps, stepNumber, responseMessages }) => {
          currentStepIndex = stepNumber;
          const { remaining: inputRemaining, scale, completionUsed } = budgetAfter(steps);
          spentCompletionTokens = completionUsed;
          const candidates = promptCandidates(steps, responseMessages);
          const availableTools = availableToolNames();
          const mayLoadExtraDebrief = extraDebriefToolNames.some((name) => availableTools.includes(name));
          const resultReserve = mayLoadExtraDebrief
            ? RESERVED_DEBRIEF_LOADER_INPUT_TOKENS
            : availableTools.includes('search_docs')
              ? RESERVED_SEARCH_RESULT_INPUT_TOKENS
              : RESERVED_WIDGET_RESULT_INPUT_TOKENS;
          const finalInputReserve =
            (estimatedInput(withClosingNote(candidates[candidates.length - 1], stepNumber + 1), []) +
              resultReserve) *
            scale;
          const canUseTools =
            availableTools.length > 0 && stepNumber < TUTOR_MAX_STEPS - 1 &&
            TUTOR_MAX_COMPLETION_TOKENS - spentCompletionTokens >=
              RESERVED_FINAL_RESPONSE_TOKENS + MIN_TOOL_STEP_COMPLETION_TOKENS;
          const toolMessages = canUseTools
            ? candidates.find((messages) =>
                estimatedInput(messages, availableTools) * scale + finalInputReserve <= inputRemaining)
            : undefined;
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
          return { messages, activeTools };
        },
        stopWhen: ({ steps }) => {
          if (steps.length >= TUTOR_MAX_STEPS) return true;
          const { remaining, scale, completionUsed } = budgetAfter(steps);
          if (completionUsed >= TUTOR_MAX_COMPLETION_TOKENS) return true;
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
        const proseFilters = new Map<string, ReturnType<typeof createTutorProseUrlFilter>>();
        const silentToolCallIds = new Set<string>();
        let firstVisibleWordPerfMs: number | null = null;
        let needsParagraphBreak = false;
        const writeProse = (chunk: Extract<UIMessageChunk, { type: 'text-delta' }>) => {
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
          if (firstVisibleWordPerfMs === null && /\S/.test(delta)) {
            firstVisibleWordPerfMs = performance.now();
          }
          accumulatedAssistantText += delta;
          writer.write({ ...chunk, delta });
        };
        try {
          while (true) {
            const { done, value: chunk } = await reader.read();
            if (done) break;
            if (turnAbort.signal.aborted) break;

            // Defense-in-depth SSE redaction across ALL chunk types (reasoning, tool-input-delta,
            // tool-input-error, tool-output-*, text-delta, data-a2ui, data-widget-fallback, error)
            const safeChunk = sanitizeSseChunkForClient(chunk, redactionState);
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
              proseFilters.set(safeChunk.id, createTutorProseUrlFilter());
            } else if (safeChunk.type === 'text-delta') {
              const filter = proseFilters.get(safeChunk.id);
              if (filter) writeProse({ ...safeChunk, delta: filter.write(safeChunk.delta) });
              continue;
            } else if (safeChunk.type === 'text-end') {
              const filter = proseFilters.get(safeChunk.id);
              if (filter) {
                writeProse({ type: 'text-delta', id: safeChunk.id, delta: filter.finish() });
                proseFilters.delete(safeChunk.id);
              }
              if (accumulatedAssistantText.trim().length > 0) {
                needsParagraphBreak = true;
              }
            }

            writer.write(safeChunk as Parameters<typeof writer.write>[0]);
          }
        } finally {
          reader.releaseLock();
        }

        if (turnAbort.signal.aborted) {
          void Promise.resolve(result.consumeStream()).catch(() => {});
          await finalizeOnce({
            status: 'stopped',
            finishReason: 'stopped',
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
        const dsmlStrippedText = DSML_ARTIFACT_RE.test(accumulatedAssistantText)
          ? accumulatedAssistantText.replace(DSML_ARTIFACT_RE, '').trimEnd()
          : accumulatedAssistantText;
        const cleanedAssistantText = scrubSecretText(
          dsmlStrippedText,
          redactionState.knownSecretLiterals
        );
        const hasAssistantText = cleanedAssistantText.trim().length > 0;

        let outcomeStatus: Exclude<TurnStatus, 'running'>;
        if (
          finishReason === 'length' ||
          inputBudgetExhausted ||
          budgetAfter(steps).remaining < 0 ||
          (completionTokens !== null && completionTokens >= TUTOR_MAX_COMPLETION_TOKENS)
        ) {
          outcomeStatus = 'incomplete_length';
        } else if (
          !hasAssistantText &&
          emittedA2uiForMessage.length === 0 &&
          emittedFallbacksForMessage.length === 0
        ) {
          outcomeStatus = 'incomplete_empty';
        } else {
          outcomeStatus = 'completed';
        }

        const validIndices = new Set(currentCitations.map((c) => c.index));
        const citationAudit = auditTutorProseCitations(cleanedAssistantText, validIndices);
        // Attribute the saved exercise only to sources it actually used. This
        // does not vouch for other claims in the model's response.
        const showConfigSources = outcomeStatus === 'completed' && configSources.size > 0 &&
          !citationAudit.citedIndices.some((index) => configSources.has(index));
        const sourceLine = showConfigSources
          ? `\n\nConfiguration exercise sources ${[...configSources].map((index) => `[${index}]`).join(' ')}`
          : '';

        const fallbackPlainExplanation =
          !isDebrief &&
          outcomeStatus === 'completed' &&
          !hasAssistantText &&
          emittedFallbacksForMessage.length > 0
            ? (currentStepIdea.trim() ||
                `Focus on the key idea in "${currentStepTitle}" and ask me any part you want walked through step by step.`)
            : '';

        const finalAssistantText = hasAssistantText
          ? cleanedAssistantText + sourceLine
          : fallbackPlainExplanation;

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

        const assistantMessage: UIMessage | null =
          outcomeStatus === 'completed' && assistantParts.length > 0
            ? {
                id: `asst_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
                role: 'assistant',
                parts: assistantParts,
              }
            : null;

        // Refresh surface count sanity check in background if needed
        void listProductionSurfaces;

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

        if ((sourceLine || fallbackPlainExplanation) && commitResult.committed) {
          const extraDelta = hasAssistantText ? sourceLine : fallbackPlainExplanation;
          const id = hasAssistantText ? `sources_${turn.id}` : `plain_fallback_${turn.id}`;
          if (firstVisibleWordPerfMs === null && /\S/.test(extraDelta)) {
            firstVisibleWordPerfMs = performance.now();
          }
          writer.write({ type: 'text-start', id });
          writer.write({ type: 'text-delta', id, delta: extraDelta });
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
          await finalizeOnce({
            status: 'stopped',
            finishReason: 'stopped',
            inputTokens: null,
            completionTokens: null,
            cachedTokens: null,
            assistantMessage: null,
          });
          writer.setOutcome({ status: 'aborted' });
          return;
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
      const safeMsg = scrubTelemetryString(
        scrubSecretText(
          err instanceof Error ? err.message : 'Tutor stream encountered an unexpected error.',
          redactionState.knownSecretLiterals
        )
      );
      console.error('[tutor-turn-engine] turn error:', normalizeRedactedErrorClass(err), {
        turnId: turn.id,
        traceStatus: traceCapture.httpStatus,
      });
      return safeMsg;
    },
    onEnd: async () => {
      if (!finalized) {
        await finalizeOnce({
          status: turnAbort.signal.aborted ? 'stopped' : 'failed',
          finishReason: turnAbort.signal.aborted ? 'stopped' : 'stream_ended_early',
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
      await finalizeOnce({
        status: 'stopped',
        finishReason: 'cancelled',
        inputTokens: null,
        completionTokens: null,
        cachedTokens: null,
        assistantMessage: null,
      });
    },
  });
}
