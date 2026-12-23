import {
  convertToModelMessages,
  createUIMessageStream,
  stepCountIs,
  streamText,
  toUIMessageStream,
  tool,
  type UIMessage,
  type UIMessageChunk,
} from 'ai';
import { z } from 'zod';
import {
  LESSON_TITLE,
  type CitationRecord,
  type DataA2uiPayload,
  type DataTelemetryPayload,
  type LessonPhase,
  type PersistedSurfaceDTO,
  type ReasoningEffort,
  type SurfaceProjection,
  type TutorRequestBody,
  type TutorUIMessage,
  type WidgetActionEvent,
  type WidgetKind,
} from '@/lib/contracts';
import { CCAF_CATALOG_ID } from '@/lib/a2ui/ccaf-catalog-shared';
import {
  applyAllowlistedPatch,
  compileArchitectureDiagramSurface,
  compileConceptCheckSurface,
  compileConfigInspectorSurface,
  compileSimulationLabSurface,
  extractSurfaceState,
} from '@/lib/a2ui/server-compiler';
import {
  getSurfaceRow,
  listCitations,
  listSessionSurfaces,
  loadSessionBundle,
  logTelemetry,
  recordSubmission,
  releaseTurnLockAndSaveMessages,
  releaseTurnLockOnly,
  updateSurfaceForce,
  upsertCitations,
  upsertSurface,
} from '@/lib/db/store';
import {
  DEFAULT_SIMULATION_CONFIG,
  LESSON_EXAM_DOMAIN,
  LESSON_SCENARIO_SUMMARY,
  normalizeSimulationConfig,
} from '@/lib/lesson/lesson-1-3-blueprint';
import { searchDocs } from '@/lib/pinecone/client';
import {
  createLithosChatModel,
  getLithosProviderOptions,
  type LithosModelVariant,
} from './lithosai';

const SIM_SURFACE_ID = 'sim_ex1_hook_lifecycle';

/**
 * Builds the IMMUTABLE Lesson-start system prompt prefix.
 * Contains ONLY static pedagogy + preloaded citations [1..k] sorted by index,
 * so the prefix stays byte-identical across Turns 1-4 for LithosAI prompt prefix caching.
 */
export function buildImmutableSystemPrompt(preloadedCitations: CitationRecord[]): string {
  const preloadOnly = preloadedCitations
    .filter((c) => c.sourceStage === 'preload')
    .sort((a, b) => a.index - b.index);

  const sourcesBlock =
    preloadOnly.length > 0
      ? preloadOnly
          .map(
            (c) =>
              `[${c.index}] ${c.docTitle} — ${c.headingPath} (${c.docSlug}, scope=${c.scopeStatus})\n${c.excerpt}`
          )
          .join('\n\n')
      : '(No preloaded official sources found; call search_docs before citing facts.)';

  return `You are the Introspect CCA-F AI Tutor guiding a learner through ${LESSON_TITLE}.
Exam Domain: ${LESSON_EXAM_DOMAIN} (Task Statements 1.4 & 1.5; Exam Guide Exercise 1).

## Core Learning Objectives
1. Enforce programmatic prerequisite workflows (Task Statement 1.4): verify customer identity via get_customer BEFORE lookup_order or process_refund can run — never rely on system prompt wording alone.
2. Apply Claude Agent SDK hooks deterministically (Task Statement 1.5):
   - PostToolUse hook normalizes raw MCP order output (Unix epoch 1766448000 -> ISO 8601 "2025-12-22T20:00:00Z", status_code: 3 -> "shipped") before Claude reasons over it.
   - PreToolUse hook intercepts process_refund when refund > $500 and deterministically returns hookSpecificOutput with hookEventName: "PreToolUse" and permissionDecision: "deny" (plus permissionDecisionReason), forcing escalation rather than probabilistic prompt compliance.
3. Build structured human escalation handoffs with all 4 required fields: customerId, rootCause, refundAmount, and recommendedAction.

## Strict Grounding, Citation & Scope Rules
- Cite ONLY loaded official source numbers using bracket handles like [1], [2]. Every technical claim about Claude Agent SDK hooks, permissions, MCP, Claude Code, or CCA-F exam scope MUST be grounded in a loaded source [n].
- NEVER write raw external URLs (no http:// or https:// links) in your prose. The UI automatically turns [n] handles into verified links.
- Call search_docs whenever the learner asks about exact CLI flags, SDK symbols, MCP/Claude Code rules, or exam topics not covered in the preloaded sources below.
- If a learner asks about an out-of-scope CCA-F exam topic (per Exam Guide §17, such as model fine-tuning, pricing/billing, AWS Bedrock/Vertex cloud deployment specifics, or non-Anthropic frameworks) OR asks about a flag/API that does not exist in official docs, explicitly state that it is out of scope for the CCA-F exam or unverified in official docs, cite the relevant §17 source [n] if loaded, and NEVER fabricate flags, symbols, or URLs.

## Interactive A2UI Surface Rules
- Call open_lesson_widget at lesson start (or if no SimulationLab is open) to launch the Stage SimulationLab for Maya Chen (cust_4821) requesting a $640 refund on order ord_9912 ($500 cap).
- NEVER overwrite a learner's simulation config or notes. When reacting to a learner's simulation run or widgetEvent, call patch_widget ONLY with allowlisted tutor fields (tutorAnnotation, diagnostics, highlightStepIndex, citations, hint).
- Call emit_concept_check (maximum 1 inline ConceptCheck per turn) to verify conceptual mastery. Supply clear options, exact answerKey, grounded rationale, and citationIndices (the server strips answerKey and rationale before rendering to the browser).
- Call emit_config_inspector or emit_architecture_diagram ONLY when the learner explicitly requests a ConfigInspector or ArchitectureDiagram widget.
- When the learner asks a pure documentation lookup (search_docs), out-of-scope question, or coaching follow-up without asking for a widget or completing a simulation checkpoint, answer in concise grounded prose with [n] citations and do NOT call widget tools unnecessarily.
- Before calling a tool (widget or search_docs), emit a brief 1-sentence acknowledgment so the learner receives immediate streaming feedback while the tool executes.
- If a widget tool returns retryAllowed=true, fix the validation error and retry ONCE. If it returns fallbackActivated=true, do NOT call that widget tool again this turn; continue teaching clearly in grounded prose with [n] citations.
- Keep responses concise, structured, technically exact, and actionable.

## Preloaded Official CCA-F Sources (Immutable Prefix)
${sourcesBlock}`;
}

function stripConceptCheckSecrets(input: unknown): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const copy = { ...(input as Record<string, unknown>) };
  delete copy.answerKey;
  delete copy.answer_key;
  delete copy.correctOptionId;
  delete copy.rationale;
  delete copy.serverSecrets;
  delete copy.server_secrets;
  return copy;
}

/**
 * Strips unpaired/incomplete tool calls, secret concept-check inputs, and transient
 * data parts so persisted messages_json is safe across mid-stream aborts and never
 * leaks server-only grading keys to the browser.
 */
export function sanitizeMessagesForPersistence(messages: UIMessage[]): UIMessage[] {
  const sanitized: UIMessage[] = [];

  for (const msg of messages) {
    if (!msg || (msg.role !== 'user' && msg.role !== 'assistant')) continue;
    const rawParts = Array.isArray(msg.parts) ? msg.parts : [];
    const cleanParts: UIMessage['parts'] = [];

    for (const part of rawParts) {
      if (!part || typeof part !== 'object') continue;
      const p = part as Record<string, unknown>;
      const type = typeof p.type === 'string' ? p.type : '';

      // Skip transient streaming telemetry/citation updates
      if (type === 'data-telemetry' || type === 'data-citation') continue;

      // Only keep COMPLETED tool invocations — never persist unpaired/pending tool calls
      if (type.startsWith('tool-') || type === 'dynamic-tool') {
        const state = p.state;
        if (
          state === 'output-available' ||
          state === 'output-error' ||
          state === 'output-denied'
        ) {
          if (type === 'tool-emit_concept_check' || p.toolName === 'emit_concept_check') {
            const sanitizedPart: Record<string, unknown> = {
              ...p,
              input: stripConceptCheckSecrets(p.input),
            };
            if (typeof p.errorText === 'string') {
              sanitizedPart.errorText =
                'Invalid ConceptCheck parameters (details redacted server-side).';
            }
            cleanParts.push(sanitizedPart as unknown as UIMessage['parts'][number]);
          } else {
            cleanParts.push(part);
          }
        }
        continue;
      }

      if (type === 'text') {
        if (typeof p.text === 'string' && p.text.length > 0) {
          cleanParts.push(part);
        }
        continue;
      }

      if (
        type === 'reasoning' ||
        type === 'step-start' ||
        type === 'data-a2ui' ||
        type === 'data-widget-fallback'
      ) {
        cleanParts.push(part);
      }
    }

    if (cleanParts.length === 0) continue;
    sanitized.push({
      ...msg,
      parts: cleanParts,
    });
  }

  return sanitized;
}

function buildDynamicTurnContextTail(params: {
  phase: LessonPhase;
  surfaces: PersistedSurfaceDTO[];
  surfaceProjections?: SurfaceProjection[];
  dynamicCitations: CitationRecord[];
  widgetEvent?: WidgetActionEvent;
}): string {
  const lines: string[] = [
    '[LIVE_LESSON_CONTEXT — DO NOT ECHO THIS HEADER]',
    `lesson_phase: ${params.phase}`,
  ];

  if (params.surfaceProjections && params.surfaceProjections.length > 0) {
    lines.push('active_surface_projections:');
    for (const proj of params.surfaceProjections.slice(0, 6)) {
      lines.push(
        `- ${proj.surfaceId} (${proj.widgetKind}, ${proj.placement}, rev=${proj.revision}): ${JSON.stringify(proj.summary)}`
      );
    }
  } else if (params.surfaces.length > 0) {
    lines.push('active_surfaces:');
    for (const s of params.surfaces.slice(0, 6)) {
      const state = extractSurfaceState(s.createSurfaceMessage);
      const compactSummary =
        s.widgetKind === 'simulation_lab'
          ? {
              config: state.config,
              lastRun: state.lastRun
                ? {
                    passed: (state.lastRun as Record<string, unknown>).passed,
                    score: (state.lastRun as Record<string, unknown>).score,
                    maxScore: (state.lastRun as Record<string, unknown>).maxScore,
                    failedChecks: (state.lastRun as Record<string, unknown>).failedChecks,
                    runCount: (state.lastRun as Record<string, unknown>).runCount,
                  }
                : null,
            }
          : s.widgetKind === 'concept_check'
            ? {
                checkId: state.checkId,
                selectedOptionId: state.selectedOptionId,
                graded: Boolean(state.grading),
              }
            : { title: s.title };
      lines.push(
        `- ${s.surfaceId} (${s.widgetKind}, ${s.placement}, rev=${s.revision}): ${JSON.stringify(compactSummary)}`
      );
    }
  } else {
    lines.push('active_surfaces: none (consider calling open_lesson_widget to open the Stage SimulationLab)');
  }

  if (params.dynamicCitations.length > 0) {
    lines.push('previously_retrieved_search_docs_citations:');
    for (const c of params.dynamicCitations) {
      lines.push(`- [${c.index}] ${c.docTitle} — ${c.headingPath} (${c.docSlug})`);
    }
  }

  if (params.widgetEvent) {
    lines.push(`widget_event: ${JSON.stringify(params.widgetEvent)}`);
  }

  return lines.join('\n');
}

/**
 * Injects dynamic live state ONLY at the tail of the latest user message passed to the LLM
 * so earlier turns and the system prompt prefix remain byte-identical for prefix caching.
 */
function attachDynamicContextToLatestUserMessage(
  messages: UIMessage[],
  contextTail: string
): UIMessage[] {
  const cloned = messages.map((m) => ({
    ...m,
    parts: Array.isArray(m.parts) ? m.parts.map((p) => ({ ...p })) : [],
  }));

  for (let i = cloned.length - 1; i >= 0; i--) {
    if (cloned[i].role === 'user') {
      cloned[i].parts.push({
        type: 'text',
        text: `\n\n${contextTail}`,
      });
      return cloned;
    }
  }

  // Fallback if client triggered a widget event with no user message yet
  cloned.push({
    id: `ctx_${Date.now().toString(36)}`,
    role: 'user',
    parts: [{ type: 'text', text: contextTail }],
  });
  return cloned;
}

function inferNextPhase(surfaces: PersistedSurfaceDTO[], currentPhase: LessonPhase): LessonPhase {
  const sim = surfaces.find((s) => s.widgetKind === 'simulation_lab');
  const checks = surfaces.filter((s) => s.widgetKind === 'concept_check');

  const simState = sim ? extractSurfaceState(sim.createSurfaceMessage) : null;
  const lastRun = simState?.lastRun as Record<string, unknown> | null | undefined;
  const simPassed = Boolean(lastRun && lastRun.passed === true);

  const anyCheckCorrect = checks.some((chk) => {
    const st = extractSurfaceState(chk.createSurfaceMessage);
    const grading = st.grading as Record<string, unknown> | null | undefined;
    return Boolean(grading && grading.isCorrect === true);
  });

  if (simPassed && anyCheckCorrect) return 'complete';
  if (checks.length > 0) return 'concept_check';
  if (lastRun) return 'debrief';
  if (sim) return 'simulation';
  return currentPhase;
}

function inspectProseCitations(text: string, validIndices: Set<number>) {
  const rawUrls = text.match(/https?:\/\/[^\s)>\]]+/gi) ?? [];
  const citedSet = new Set<number>();
  const invalidSet = new Set<number>();
  const regex = /\[(\d{1,3})\]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const num = Number(match[1]);
    if (Number.isInteger(num) && num > 0) {
      citedSet.add(num);
      if (!validIndices.has(num)) {
        invalidSet.add(num);
      }
    }
  }
  return {
    rawUrlCount: rawUrls.length,
    rawUrlsFound: rawUrls.slice(0, 5),
    citedIndices: [...citedSet].sort((a, b) => a - b),
    invalidCitationIndices: [...invalidSet].sort((a, b) => a - b),
  };
}

export interface RunTutorTurnParams {
  sessionId: string;
  userId: string;
  turnId: string;
  requestBody: TutorRequestBody;
  abortSignal?: AbortSignal;
  requestStartMs: number;
}

export async function runTutorTurn(
  params: RunTutorTurnParams
): Promise<ReadableStream<UIMessageChunk>> {
  const { sessionId, userId, turnId, requestBody, abortSignal, requestStartMs } = params;

  const bundle = await loadSessionBundle(sessionId, userId);
  if (!bundle) {
    await releaseTurnLockOnly(sessionId, turnId);
    throw new Error('Session not found for learner');
  }

  const reasoningEffort: ReasoningEffort =
    requestBody.reasoningEffort ?? bundle.session.reasoningEffort ?? 'low';
  const modelVariant: LithosModelVariant = requestBody.modelVariant ?? 'base';
  const region = process.env.VERCEL_REGION || 'local';

  // Sanitize incoming UI messages before persisting or forwarding
  const rawInputMessages =
    Array.isArray(requestBody.messages) && requestBody.messages.length > 0
      ? requestBody.messages
      : bundle.messages;
  const sanitizedInputMessages = sanitizeMessagesForPersistence(rawInputMessages);

  // Immutable system prompt built strictly from preloaded sources [1..k]
  const systemPrompt = buildImmutableSystemPrompt(bundle.citations);

  // Dynamic context appended ONLY to the latest user message for the LLM call
  const dynamicCitations = bundle.citations.filter((c) => c.sourceStage === 'search_docs');
  const contextTail = buildDynamicTurnContextTail({
    phase: bundle.session.phase,
    surfaces: bundle.surfaces,
    surfaceProjections: requestBody.surfaceProjections,
    dynamicCitations,
    widgetEvent: requestBody.widgetEvent,
  });
  const modelInputUIMessages = attachDynamicContextToLatestUserMessage(
    sanitizedInputMessages,
    contextTail
  );

  // Mutable per-turn telemetry & guard state
  let currentCitations = [...bundle.citations];
  let currentSurfaces = [...bundle.surfaces];
  const widgetFailuresByKind = new Map<WidgetKind, number>();
  let widgetValid: boolean | null = null;
  let widgetRetried = false;
  let fallbackUsed = false;
  let inlineConceptChecksThisTurn = 0;
  let pineconeMsTotal = 0;
  let firstContentMs: number | null = null;
  let firstA2uiMs: number | null = null;
  let modelStartMs = requestStartMs;
  let preModelOverheadMs = 0;
  let postPrepMs = 0;
  let accumulatedAssistantText = '';
  let nextPhase: LessonPhase = bundle.session.phase;
  let finalTelemetryPayload: DataTelemetryPayload | null = null;
  let citationAuditMeta: Record<string, unknown> = {};
  let lockReleased = false;

  // Unified AbortController aborted by EITHER request.signal OR downstream ReadableStream cancel()
  const turnAbort = new AbortController();
  if (abortSignal) {
    if (abortSignal.aborted) {
      turnAbort.abort();
    } else {
      abortSignal.addEventListener('abort', () => turnAbort.abort(), { once: true });
    }
  }

  const { model, modelId, traceCapture } = createLithosChatModel({
    variant: modelVariant,
    reasoningEffort,
  });

  const releaseOnce = async (
    messagesToSave: UIMessage[] | null,
    metaExtra?: Record<string, unknown>
  ) => {
    if (lockReleased) return;
    lockReleased = true;
    const saveStart = performance.now();
    try {
      if (messagesToSave) {
        const clean = sanitizeMessagesForPersistence(messagesToSave);
        await releaseTurnLockAndSaveMessages(
          sessionId,
          turnId,
          JSON.stringify(clean),
          nextPhase
        );
      } else {
        await releaseTurnLockOnly(sessionId, turnId);
      }
    } catch (err) {
      console.error('[tutor-agent] failed to save/release turn lock:', err);
      try {
        await releaseTurnLockOnly(sessionId, turnId);
      } catch {
        // best-effort fallback
      }
    }

    const postStreamSaveMs = Math.round(performance.now() - saveStart);
    const totalServerOverheadMs = preModelOverheadMs + postPrepMs + postStreamSaveMs;

    const entry: DataTelemetryPayload = finalTelemetryPayload
      ? {
          ...finalTelemetryPayload,
          serverOverheadMs: totalServerOverheadMs,
          meta: {
            ...(finalTelemetryPayload.meta ?? {}),
            ...(metaExtra ?? {}),
            preModelOverheadMs,
            postPrepMs,
            postStreamSaveMs,
          },
        }
      : {
          eventType: 'tutor_turn',
          turnId,
          phase: nextPhase,
          modelId,
          reasoningEffort,
          ttfcMs: firstContentMs !== null ? Math.round(firstContentMs - requestStartMs) : null,
          ttfpMs: firstA2uiMs !== null ? Math.round(firstA2uiMs - requestStartMs) : null,
          totalMs: Math.round(performance.now() - requestStartMs),
          serverOverheadMs: totalServerOverheadMs,
          pineconeMs: pineconeMsTotal > 0 ? pineconeMsTotal : null,
          widgetValid,
          widgetRetried,
          fallbackUsed,
          traceresponse: traceCapture.traceresponse,
          region,
          meta: {
            ...(metaExtra ?? {}),
            ...citationAuditMeta,
            preModelOverheadMs,
            postPrepMs,
            postStreamSaveMs,
          },
        };

    try {
      await logTelemetry(sessionId, entry);
    } catch (err) {
      console.error('[tutor-agent] failed to log turn telemetry:', err);
    }
  };

  const stream = createUIMessageStream<TutorUIMessage>({
    originalMessages: sanitizedInputMessages as TutorUIMessage[],
    execute: async ({ writer }) => {
      const emitA2ui = (payload: DataA2uiPayload) => {
        if (firstA2uiMs === null) {
          firstA2uiMs = performance.now();
        }
        writer.write({
          type: 'data-a2ui',
          data: payload,
        });
      };

      const executeWidgetWithFaultAndRetry = async <TResult extends Record<string, unknown>>(
        kind: WidgetKind,
        surfaceIdHint: string | undefined,
        runFn: () => Promise<TResult>
      ): Promise<Record<string, unknown>> => {
        const priorFailures = widgetFailuresByKind.get(kind) ?? 0;

        // Already exhausted retry cap for this widget kind this turn
        if (priorFailures >= 2) {
          fallbackUsed = true;
          return {
            ok: false,
            retryAllowed: false,
            fallbackActivated: true,
            error: `Retry limit already reached for ${kind} in this turn.`,
            instruction: 'Continue explaining clearly in grounded prose with [n] citations.',
          };
        }

        try {
          // Test-only fault injection hook for proving 1-retry recovery & fallback resilience
          if (
            requestBody.injectWidgetFault === 'retry_then_succeed' &&
            priorFailures === 0
          ) {
            throw new Error(
              `Injected widget validation fault (attempt 1) for ${kind}: invalid A2UI schema payload — retry once with valid parameters.`
            );
          }
          if (requestBody.injectWidgetFault === 'force_fallback') {
            throw new Error(
              `Injected persistent widget validation fault (attempt ${priorFailures + 1}) for ${kind}.`
            );
          }

          const result = await runFn();
          widgetValid = true;
          return result;
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          const nextFailures = priorFailures + 1;
          widgetFailuresByKind.set(kind, nextFailures);

          if (nextFailures === 1) {
            widgetRetried = true;
            return {
              ok: false,
              retryAllowed: true,
              attempt: 1,
              error: reason,
              instruction:
                'Widget validation failed on attempt 1. Fix the schema/parameter error and retry this widget tool ONCE.',
            };
          }

          // Second failure: preserve existing saved surfaces/drafts untouched, emit fallback chunk
          fallbackUsed = true;
          if (widgetValid === null) widgetValid = false;
          writer.write({
            type: 'data-widget-fallback',
            data: {
              surfaceId: surfaceIdHint,
              widgetKind: kind,
              reason,
              retriesAttempted: nextFailures - 1,
              canRetry: true,
            },
          });
          return {
            ok: false,
            retryAllowed: false,
            fallbackActivated: true,
            error: reason,
            instruction:
              'Widget retry limit reached (existing learner drafts were preserved safely). Do NOT call this widget tool again this turn; continue answering clearly in grounded prose with [n] citations.',
          };
        }
      };

      const tools = {
        open_lesson_widget: tool({
          description:
            'Open or refresh the Stage SimulationLab (hook_lifecycle) for Exercise 1: Maya Chen ($640 refund on ord_9912 vs $500 policy cap). Preserves any existing learner config draft.',
          inputSchema: z.object({
            title: z.string().min(3).max(120).optional(),
            scenarioSummary: z.string().min(10).max(600).optional(),
            tutorAnnotation: z.string().max(500).optional(),
            citations: z.array(z.number().int().positive()).max(8).optional(),
          }),
          execute: async (input) =>
            executeWidgetWithFaultAndRetry('simulation_lab', SIM_SURFACE_ID, async () => {
              const existing = await getSurfaceRow(sessionId, SIM_SURFACE_ID);
              const existingState = existing
                ? extractSurfaceState(existing.createSurfaceMessage)
                : null;
              const preservedConfig = existingState?.config
                ? normalizeSimulationConfig(existingState.config)
                : DEFAULT_SIMULATION_CONFIG;
              const preservedLastRun = (existingState?.lastRun ?? null) as
                | Parameters<typeof compileSimulationLabSurface>[0]['lastRun'];
              const preservedDiagnostics = Array.isArray(existingState?.diagnostics)
                ? (existingState.diagnostics as string[])
                : [];

              const compiled = compileSimulationLabSurface({
                surfaceId: SIM_SURFACE_ID,
                title: input.title,
                scenarioSummary: input.scenarioSummary ?? LESSON_SCENARIO_SUMMARY,
                config: preservedConfig,
                lastRun: preservedLastRun,
                tutorAnnotation: input.tutorAnnotation ?? '',
                diagnostics: preservedDiagnostics,
                citations: input.citations ?? [],
              });

              const persisted = await upsertSurface({
                sessionId,
                surfaceId: compiled.surfaceId,
                placement: 'stage',
                widgetKind: 'simulation_lab',
                catalogId: CCAF_CATALOG_ID,
                title: compiled.title,
                createSurfaceMessage: compiled.createSurfaceMessage,
              });

              emitA2ui({
                surfaceId: persisted.surfaceId,
                placement: persisted.placement,
                widgetKind: persisted.widgetKind,
                title: persisted.title,
                revision: persisted.revision,
                messages: [compiled.createSurfaceMessage],
              });

              currentSurfaces = await listSessionSurfaces(sessionId);
              return {
                ok: true,
                surfaceId: persisted.surfaceId,
                revision: persisted.revision,
                placement: persisted.placement,
                widgetKind: persisted.widgetKind,
              };
            }),
        }),

        patch_widget: tool({
          description:
            'Patch ONLY allowlisted tutor feedback fields (tutorAnnotation, diagnostics, highlightStepIndex, citations, hint) on an existing surface. NEVER modifies learner config, notes, or selections.',
          inputSchema: z.object({
            surfaceId: z.string().min(1).max(64),
            tutorAnnotation: z.string().max(600).optional(),
            diagnostics: z.array(z.string().max(260)).max(8).optional(),
            highlightStepIndex: z.number().int().min(0).max(4).nullable().optional(),
            citations: z.array(z.number().int().positive()).max(8).optional(),
            hint: z.string().max(400).optional(),
          }),
          execute: async (input) => {
            const existing = await getSurfaceRow(sessionId, input.surfaceId);
            const targetKind: WidgetKind = existing?.widgetKind ?? 'simulation_lab';
            return executeWidgetWithFaultAndRetry(targetKind, input.surfaceId, async () => {
              if (!existing) {
                throw new Error(`Surface "${input.surfaceId}" does not exist in this session.`);
              }
              const patchPayload: Record<string, unknown> = {};
              if (input.tutorAnnotation !== undefined) patchPayload.tutorAnnotation = input.tutorAnnotation;
              if (input.diagnostics !== undefined) patchPayload.diagnostics = input.diagnostics;
              if (input.highlightStepIndex !== undefined) {
                patchPayload.highlightStepIndex = input.highlightStepIndex;
              }
              if (input.citations !== undefined) patchPayload.citations = input.citations;
              if (input.hint !== undefined) patchPayload.hint = input.hint;

              const { updateMessages, nextCreateSurfaceMessage, patchedFields } =
                applyAllowlistedPatch(existing.createSurfaceMessage, patchPayload);

              const persisted = await updateSurfaceForce(
                sessionId,
                existing.surfaceId,
                JSON.stringify(nextCreateSurfaceMessage)
              );
              if (!persisted) {
                throw new Error(`Failed to persist patch for surface "${existing.surfaceId}".`);
              }

              emitA2ui({
                surfaceId: persisted.surfaceId,
                placement: persisted.placement,
                widgetKind: persisted.widgetKind,
                title: persisted.title,
                revision: persisted.revision,
                messages: updateMessages,
              });

              currentSurfaces = await listSessionSurfaces(sessionId);
              return {
                ok: true,
                surfaceId: persisted.surfaceId,
                revision: persisted.revision,
                patchedFields,
              };
            });
          },
        }),

        emit_concept_check: tool({
          description:
            'Emit an inline ConceptCheck multiple-choice question (max 1 per turn). Server strips answerKey & rationale into server-only grading storage before rendering.',
          inputSchema: z.object({
            checkId: z.string().min(2).max(60).optional(),
            prompt: z.string().min(10).max(500),
            examDomain: z.string().min(2).max(120).default(LESSON_EXAM_DOMAIN),
            taskStatement: z.string().min(1).max(32).default('1.5'),
            options: z
              .array(
                z.object({
                  id: z.string().min(1).max(16),
                  label: z.string().min(2).max(240),
                  detail: z.string().max(300).optional(),
                })
              )
              .min(2)
              .max(5),
            answerKey: z.string().min(1).max(16),
            rationale: z.string().min(10).max(800),
            citationIndices: z.array(z.number().int().positive()).min(1).max(6),
          }),
          execute: async (input) => {
            if (inlineConceptChecksThisTurn >= 1) {
              return {
                ok: false,
                retryAllowed: false,
                error: 'Maximum 1 inline ConceptCheck per turn reached.',
              };
            }
            const checkId = input.checkId ?? `chk_${turnId.slice(-6)}`;
            return executeWidgetWithFaultAndRetry('concept_check', undefined, async () => {
              const compiled = compileConceptCheckSurface({
                checkId,
                prompt: input.prompt,
                examDomain: input.examDomain,
                taskStatement: input.taskStatement,
                options: input.options,
                answerKey: input.answerKey,
                rationale: input.rationale,
                citationIndices: input.citationIndices,
              });

              const persisted = await upsertSurface({
                sessionId,
                surfaceId: compiled.surfaceId,
                placement: 'inline',
                widgetKind: 'concept_check',
                catalogId: CCAF_CATALOG_ID,
                title: compiled.title,
                createSurfaceMessage: compiled.createSurfaceMessage,
                serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
              });

              inlineConceptChecksThisTurn += 1;
              emitA2ui({
                surfaceId: persisted.surfaceId,
                placement: persisted.placement,
                widgetKind: persisted.widgetKind,
                title: persisted.title,
                revision: persisted.revision,
                messages: [compiled.createSurfaceMessage],
              });

              currentSurfaces = await listSessionSurfaces(sessionId);
              return {
                ok: true,
                surfaceId: persisted.surfaceId,
                checkId,
                revision: persisted.revision,
                placement: persisted.placement,
              };
            });
          },
        }),

        emit_config_inspector: tool({
          description:
            'Open a Stage ConfigInspector widget showing verified PreToolUse / PostToolUse hook JSON or SDK configuration snippets.',
          inputSchema: z.object({
            title: z.string().min(3).max(120),
            subtitle: z.string().max(200).optional(),
            configFormat: z.enum(['json', 'markdown', 'yaml']).default('json'),
            tabs: z
              .array(
                z.object({
                  id: z.string().min(1).max(40),
                  label: z.string().min(1).max(60),
                  language: z
                    .enum(['json', 'markdown', 'yaml', 'typescript', 'python'])
                    .default('json'),
                  content: z.string().min(5).max(4000),
                  summary: z.string().max(300).optional(),
                })
              )
              .min(1)
              .max(4),
            tutorAnnotation: z.string().max(400).optional(),
            citations: z.array(z.number().int().positive()).max(8).optional(),
          }),
          execute: async (input) =>
            executeWidgetWithFaultAndRetry(
              'config_inspector',
              'cfg_ex1_hooks_reference',
              async () => {
                const compiled = compileConfigInspectorSurface({
                  title: input.title,
                  subtitle: input.subtitle,
                  configFormat: input.configFormat,
                  tabs: input.tabs,
                  tutorAnnotation: input.tutorAnnotation,
                  citations: input.citations,
                });

                const persisted = await upsertSurface({
                  sessionId,
                  surfaceId: compiled.surfaceId,
                  placement: 'stage',
                  widgetKind: 'config_inspector',
                  catalogId: CCAF_CATALOG_ID,
                  title: compiled.title,
                  createSurfaceMessage: compiled.createSurfaceMessage,
                });

                emitA2ui({
                  surfaceId: persisted.surfaceId,
                  placement: persisted.placement,
                  widgetKind: persisted.widgetKind,
                  title: persisted.title,
                  revision: persisted.revision,
                  messages: [compiled.createSurfaceMessage],
                });

                currentSurfaces = await listSessionSurfaces(sessionId);
                return {
                  ok: true,
                  surfaceId: persisted.surfaceId,
                  revision: persisted.revision,
                  placement: persisted.placement,
                };
              }
            ),
        }),

        emit_architecture_diagram: tool({
          description:
            'Open a Stage ArchitectureDiagram visualizing the deterministic multi-tool hook & human escalation lifecycle.',
          inputSchema: z.object({
            title: z.string().min(3).max(120),
            subtitle: z.string().max(200).optional(),
            nodes: z
              .array(
                z.object({
                  id: z.string().min(1).max(40),
                  label: z.string().min(2).max(80),
                  role: z.enum(['user', 'agent', 'hook', 'tool', 'human', 'policy']),
                  detail: z.string().max(240).optional(),
                })
              )
              .min(2)
              .max(10),
            edges: z
              .array(
                z.object({
                  from: z.string().min(1).max(40),
                  to: z.string().min(1).max(40),
                  label: z.string().max(80),
                  kind: z.enum(['allow', 'deny', 'normalize', 'escalate', 'data']).default('data'),
                })
              )
              .min(1)
              .max(14),
            tutorAnnotation: z.string().max(400).optional(),
            citations: z.array(z.number().int().positive()).max(8).optional(),
          }),
          execute: async (input) =>
            executeWidgetWithFaultAndRetry(
              'architecture_diagram',
              'arch_ex1_hook_flow',
              async () => {
                const compiled = compileArchitectureDiagramSurface({
                  title: input.title,
                  subtitle: input.subtitle,
                  nodes: input.nodes,
                  edges: input.edges,
                  tutorAnnotation: input.tutorAnnotation,
                  citations: input.citations,
                });

                const persisted = await upsertSurface({
                  sessionId,
                  surfaceId: compiled.surfaceId,
                  placement: 'stage',
                  widgetKind: 'architecture_diagram',
                  catalogId: CCAF_CATALOG_ID,
                  title: compiled.title,
                  createSurfaceMessage: compiled.createSurfaceMessage,
                });

                emitA2ui({
                  surfaceId: persisted.surfaceId,
                  placement: persisted.placement,
                  widgetKind: persisted.widgetKind,
                  title: persisted.title,
                  revision: persisted.revision,
                  messages: [compiled.createSurfaceMessage],
                });

                currentSurfaces = await listSessionSurfaces(sessionId);
                return {
                  ok: true,
                  surfaceId: persisted.surfaceId,
                  revision: persisted.revision,
                  placement: persisted.placement,
                };
              }
            ),
        }),

        search_docs: tool({
          description:
            'Hybrid search across official CCA-F documentation (Exam Guide v1.2, Claude Agent SDK, Claude Code, Claude API, MCP Spec). Returns numbered [n] citations to ground answers.',
          inputSchema: z.object({
            query: z.string().min(3).max(300),
            examDomain: z.enum(['d1', 'd2', 'd3', 'd4', 'd5']).optional(),
            productArea: z
              .enum(['agent-sdk', 'claude-code', 'anthropic-api', 'mcp', 'exam-guide'])
              .optional(),
            symbols: z.array(z.string().min(1).max(80)).max(6).optional(),
            topK: z.number().int().min(1).max(8).default(5),
          }),
          execute: async (input) => {
            const searchRes = await searchDocs({
              query: input.query,
              examDomain: input.examDomain,
              productArea: input.productArea,
              symbols: input.symbols,
              mode: 'rrf2',
              topK: input.topK ?? 5,
            });
            pineconeMsTotal += searchRes.pineconeMs;

            const { allCitations } = await upsertCitations(
              sessionId,
              searchRes.chunks,
              'search_docs'
            );
            currentCitations = allCitations;

            const indexByChunkId = new Map(allCitations.map((c) => [c.chunkId, c.index]));

            writer.write({
              type: 'data-citation',
              data: { citations: allCitations },
              transient: true,
            });

            const results = searchRes.chunks
              .map((chunk) => {
                const idx = indexByChunkId.get(chunk.id);
                if (!idx) return null;
                return {
                  citationIndex: idx,
                  handle: `[${idx}]`,
                  docTitle: chunk.docTitle,
                  docSlug: chunk.docSlug,
                  headingPath: chunk.headingPath,
                  scopeStatus: chunk.scopeStatus,
                  snippet: chunk.chunkText.slice(0, 750),
                };
              })
              .filter(Boolean);

            return {
              pineconeMs: searchRes.pineconeMs,
              unscopedRetryUsed: searchRes.unscopedRetryUsed,
              resultCount: results.length,
              results,
            };
          },
        }),
      };

      const modelMessages = await convertToModelMessages(modelInputUIMessages, {
        tools,
        ignoreIncompleteToolCalls: true,
      });

      modelStartMs = performance.now();
      preModelOverheadMs = Math.max(0, Math.round(modelStartMs - requestStartMs));

      const result = streamText({
        model,
        system: systemPrompt,
        messages: modelMessages,
        tools,
        maxOutputTokens: 4096,
        stopWhen: stepCountIs(5),
        abortSignal: turnAbort.signal,
        providerOptions: getLithosProviderOptions(reasoningEffort),
      });

      try {
        const uiStream = toUIMessageStream({
          stream: result.stream,
          sendReasoning: false,
          sendStart: true,
          sendFinish: false,
        });

        const conceptCheckToolCallIds = new Set<string>();
        const reader = uiStream.getReader();

        try {
          while (true) {
            const { done, value: chunk } = await reader.read();
            if (done) break;

            if (chunk.type === 'text-delta') {
              if (firstContentMs === null) {
                firstContentMs = performance.now();
              }
              accumulatedAssistantText += chunk.delta;
            }

            // Never stream server-only ConceptCheck answerKey or rationale over SSE wire
            if (chunk.type === 'tool-input-start' && chunk.toolName === 'emit_concept_check') {
              conceptCheckToolCallIds.add(chunk.toolCallId);
              writer.write(chunk as Parameters<typeof writer.write>[0]);
              continue;
            }
            if (
              chunk.type === 'tool-input-delta' &&
              conceptCheckToolCallIds.has(chunk.toolCallId)
            ) {
              continue;
            }
            if (
              chunk.type === 'tool-input-available' &&
              (chunk.toolName === 'emit_concept_check' ||
                conceptCheckToolCallIds.has(chunk.toolCallId))
            ) {
              conceptCheckToolCallIds.add(chunk.toolCallId);
              const redactedChunk = {
                ...chunk,
                input: stripConceptCheckSecrets(chunk.input),
              };
              writer.write(redactedChunk as Parameters<typeof writer.write>[0]);
              continue;
            }
            if (
              chunk.type === 'tool-input-error' &&
              (chunk.toolName === 'emit_concept_check' ||
                conceptCheckToolCallIds.has(chunk.toolCallId))
            ) {
              conceptCheckToolCallIds.add(chunk.toolCallId);
              const redactedErrChunk = {
                ...chunk,
                input: stripConceptCheckSecrets(chunk.input),
                errorText: 'Invalid ConceptCheck parameters (details redacted server-side).',
              };
              writer.write(redactedErrChunk as Parameters<typeof writer.write>[0]);
              continue;
            }
            if (
              chunk.type === 'tool-output-error' &&
              conceptCheckToolCallIds.has(chunk.toolCallId)
            ) {
              const redactedErrChunk = {
                ...chunk,
                errorText: 'ConceptCheck tool execution error (details redacted server-side).',
              };
              writer.write(redactedErrChunk as Parameters<typeof writer.write>[0]);
              continue;
            }

            writer.write(chunk as Parameters<typeof writer.write>[0]);
          }
        } finally {
          reader.releaseLock();
        }

        const postStart = performance.now();
        const [usage, finishReason, steps] = await Promise.all([
          result.usage,
          result.finishReason,
          result.steps,
        ]);

        const promptTokens = usage.inputTokens ?? 0;
        const completionTokens = usage.outputTokens ?? 0;
        const cachedTokens = usage.inputTokenDetails?.cacheReadTokens ?? 0;
        const prefixCacheRatio =
          promptTokens > 0 ? Number((cachedTokens / promptTokens).toFixed(4)) : 0;

        currentSurfaces = await listSessionSurfaces(sessionId);
        currentCitations = await listCitations(sessionId);
        nextPhase = inferNextPhase(currentSurfaces, bundle.session.phase);

        const validIndices = new Set(currentCitations.map((c) => c.index));
        citationAuditMeta = {
          ...inspectProseCitations(accumulatedAssistantText, validIndices),
          stepCount: steps.length,
          modelHttpStatus: traceCapture.httpStatus,
          modelRequestCount: traceCapture.requestCount,
          firstResponseHeaderMs: traceCapture.firstResponseHeaderMs,
        };

        if (requestBody.submissionId) {
          await recordSubmission({
            sessionId,
            submissionId: requestBody.submissionId,
            surfaceId: requestBody.widgetEvent?.surfaceId ?? 'tutor',
            kind: 'tutor_turn',
            requestJson: JSON.stringify({
              submissionId: requestBody.submissionId,
              widgetEvent: requestBody.widgetEvent ?? null,
            }),
            responseJson: JSON.stringify({
              ok: true,
              turnId,
              phase: nextPhase,
            }),
          });
        }

        postPrepMs = Math.round(performance.now() - postStart);

        const totalMs = Math.round(performance.now() - requestStartMs);
        const ttfcMs =
          firstContentMs !== null ? Math.round(firstContentMs - requestStartMs) : null;
        const ttfpMs =
          firstA2uiMs !== null ? Math.round(firstA2uiMs - requestStartMs) : null;

        finalTelemetryPayload = {
          eventType: 'tutor_turn',
          turnId,
          phase: nextPhase,
          modelId,
          reasoningEffort,
          ttfcMs,
          ttfpMs,
          totalMs,
          serverOverheadMs: preModelOverheadMs + postPrepMs,
          pineconeMs: pineconeMsTotal > 0 ? pineconeMsTotal : null,
          promptTokens,
          completionTokens,
          cachedTokens,
          prefixCacheRatio,
          widgetValid,
          widgetRetried,
          fallbackUsed,
          traceresponse: traceCapture.traceresponse,
          region,
          meta: citationAuditMeta,
        };

        writer.write({
          type: 'data-telemetry',
          data: finalTelemetryPayload,
          transient: true,
        });
        writer.write({
          type: 'finish',
          finishReason,
        });
        writer.setOutcome({ status: 'completed' });
      } catch (err) {
        // Ensure underlying stream drains/closes cleanly on abort or provider error
        void Promise.resolve(result.consumeStream()).catch(() => {});
        if (turnAbort.signal.aborted || abortSignal?.aborted) {
          writer.setOutcome({ status: 'aborted' });
          return;
        }
        throw err;
      }
    },
    onError: (err) => {
      console.error('[tutor-agent] stream error:', err instanceof Error ? err.message : String(err));
      return err instanceof Error ? err.message : 'Tutor stream encountered an unexpected error.';
    },
    onEnd: async ({ messages, isAborted, isCancelled }) => {
      await releaseOnce(messages as UIMessage[], {
        isAborted: Boolean(isAborted || turnAbort.signal.aborted),
        isCancelled: Boolean(isCancelled),
      });
    },
  });

  // Safety net: if request.signal or cancel() aborts, ensure Neon turn lock releases promptly
  turnAbort.signal.addEventListener(
    'abort',
    () => {
      setTimeout(() => {
        if (!lockReleased) {
          void releaseOnce(null, { abortFallbackRelease: true });
        }
      }, 600);
    },
    { once: true }
  );

  // Wrap stream so downstream HTTP disconnect / ReadableStream.cancel() immediately aborts upstream LLM + releases lock
  const baseStream = stream as unknown as ReadableStream<UIMessageChunk>;
  const reader = baseStream.getReader();
  const abortAwareStream = new ReadableStream<UIMessageChunk>({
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
      turnAbort.abort();
      await reader.cancel(reason).catch(() => {});
      await releaseOnce(null, { isAborted: true, isCancelled: true });
    },
  });

  return abortAwareStream;
}
