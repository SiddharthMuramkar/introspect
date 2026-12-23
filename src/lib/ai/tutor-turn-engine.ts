import crypto from 'node:crypto';
import {
  convertToModelMessages,
  createUIMessageStream,
  streamText,
  toUIMessageStream,
  tool,
  type UIMessage,
  type UIMessageChunk,
} from 'ai';
import { z } from 'zod';
import { getActiveReleasePair } from '@/lib/content/projections';
import type {
  CitationRecord,
  DataTurnStatusPayload,
  TutorRequestBody,
  TutorUIMessage,
  TurnStatus,
  TurnSummaryDTO,
} from '@/lib/contracts';
import { getDbPool } from '@/lib/db/pool';
import {
  finalizeTutorTurnFenced,
  hasCommittedUserMessageForLogicalTurn,
  upsertTutorSessionCitations,
} from '@/lib/db/tutor-sessions';
import {
  auditTutorProseCitations,
  stripRawUrlsFromProse,
} from '@/lib/lesson/citations';
import {
  applyLessonProgressActionForLearner,
  startOrResumeLessonSession,
} from '@/lib/lesson/session-service';
import { searchOfficialDocs } from '@/lib/testing/adapters';
import {
  buildCompactedPromptContext,
  buildLessonImmutableSystemPrompt,
  extractPlainTextFromMessage,
  sanitizeMessageForPersistence,
} from './compaction';
import {
  LITHOSAI_TOOL_CHOICE,
  TUTOR_APPLICATION_DEADLINE_MS,
  TUTOR_MAX_COMPLETION_TOKENS,
  TUTOR_MAX_INPUT_TOKENS,
  TUTOR_MAX_STEPS,
  createLithosChatModel,
  getLithosProviderOptions,
} from './lithosai';

const RESERVED_FINAL_RESPONSE_TOKENS = 2_048;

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

/**
 * Heuristic check for pure documentation lookup or §17 scope questions where
 * no Interactive Widget or beat-advancement side effects should occur.
 */
function isPureLookupOrScopeIntent(userText: string, hasWidgetEvent: boolean): boolean {
  if (hasWidgetEvent) return false;
  const lower = userText.toLowerCase();
  if (/\b(widget|simulation|lab|inspector|diagram|concept check|quiz me)\b/.test(lower)) {
    return false;
  }
  return /\b(flag|cli|sdk|symbol|config key|docs|documentation|look up|lookup|search_docs|§17|section 17|out of scope|oauth|fine-?tun|embedding|vector db|computer use|vision|billing|rate limit|sse|streaming)\b/.test(
    lower
  );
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
}

/**
 * Executes a single production Tutor turn against a pinned `tutor_sessions` row:
 * - Locked LithosAI Base 1214 / reasoning_effort="max" / tool_choice="auto" (ADR-0006)
 * - 32,768 input & 32,768 completion token budgets across <= 4 steps with final-reply reserve
 * - 120s application deadline inside 150s function ceiling
 * - Byte-identical immutable system prefix + prompt-only compaction (never mutating Neon history)
 * - Active `(content_release_id, pinecone_namespace)` resolved ONCE per turn for search_docs
 * - ZERO raw reasoning in client SSE streams, persisted messages, or telemetry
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

  const loaded = await startOrResumeLessonSession({ learnerId, sessionId });
  if (!loaded.ok) {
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
    throw new Error(loaded.error);
  }

  const ctx = loaded.context;
  const pool = await getDbPool();
  // Resolve Neon's active (content_release_id, pinecone_namespace) ONCE for this turn
  const activePair = await getActiveReleasePair(pool);
  const resolvedNamespace =
    turn.resolvedNamespace ||
    activePair?.pineconeNamespace ||
    ctx.session.pinnedCorpusNamespace;
  const resolvedCorpusVersion = activePair?.corpusVersion || resolvedNamespace;

  // Check if the user message for this logicalTurnId is already committed (safe retry!)
  const alreadyHasUserMessage = await hasCommittedUserMessageForLogicalTurn(
    sessionId,
    turn.logicalTurnId
  );
  const incomingUserMessage = alreadyHasUserMessage
    ? null
    : extractIncomingUserMessage(requestBody);

  const userMessageForIntent =
    incomingUserMessage ??
    [...ctx.messages].reverse().find((m) => m.role === 'user')?.message ??
    null;
  const latestUserText = userMessageForIntent
    ? extractPlainTextFromMessage(userMessageForIntent)
    : '';
  const pureLookupIntent = isPureLookupOrScopeIntent(
    latestUserText,
    Boolean(requestBody.widgetEvent)
  );

  // Build BYTE-IDENTICAL immutable initial system prompt (static pedagogy + preloaded [1..k])
  const immutableSystemPrompt = buildLessonImmutableSystemPrompt({
    lesson: ctx.lesson,
    beats: ctx.beats,
    preloadedCitations: ctx.citations,
    outOfScopeRules: ctx.outOfScopeRules,
  });

  // Compact ONLY the model prompt when projected tokens > 32,768 (never mutates Neon messages!)
  const dynamicCitations = ctx.citations.filter((c) => c.sourceStage === 'search_docs');
  const compacted = buildCompactedPromptContext({
    immutableSystemPrompt,
    committedMessages: ctx.messages,
    pendingUserMessage: incomingUserMessage,
    existingSummary: ctx.session.compactionSummary,
    beats: ctx.beats,
    progress: ctx.progress,
    dynamicCitations,
    surfaceProjections: requestBody.surfaceProjections,
    maxInputTokens,
  });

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

  let currentStepIndex = 0;
  let spentCompletionTokens = 0;
  let currentCitations: CitationRecord[] = [...ctx.citations];
  let accumulatedAssistantText = '';
  let finalized = false;

  const { model, traceCapture } = createLithosChatModel({
    getStepMaxCompletionTokens: () => {
      const remaining = Math.max(1, TUTOR_MAX_COMPLETION_TOKENS - spentCompletionTokens);
      if (currentStepIndex < TUTOR_MAX_STEPS - 1 && remaining > RESERVED_FINAL_RESPONSE_TOKENS + 256) {
        return remaining - RESERVED_FINAL_RESPONSE_TOKENS;
      }
      return remaining;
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
      ? JSON.stringify(incomingUserMessage)
      : null;

    const sanitizedAssistant = finalParams.assistantMessage
      ? sanitizeMessageForPersistence(finalParams.assistantMessage)
      : null;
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
    ...ctx.messages.map((m) => m.message as TutorUIMessage),
    ...(incomingUserMessage ? [incomingUserMessage as TutorUIMessage] : []),
  ];

  const stream = createUIMessageStream<TutorUIMessage>({
    originalMessages: originalUiMessages,
    execute: async ({ writer }) => {
      const tools = {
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
            symbols: z.array(z.string().min(1).max(80)).max(6).optional(),
            topK: z.number().int().min(1).max(8).default(5),
          }),
          execute: async (input) => {
            if (turnAbort.signal.aborted) {
              return { ok: false, aborted: true, results: [] };
            }
            try {
              const searchRes = await searchOfficialDocs({
                query: input.query,
                examDomain: input.examDomain,
                taskStatement: input.taskStatement,
                productArea: input.productArea,
                symbols: input.symbols,
                mode: 'rrf2',
                topK: input.topK ?? 5,
                expandNeighbors: true,
                namespace: resolvedNamespace,
              });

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

              return {
                ok: true,
                resolvedNamespace: searchRes.resolvedNamespace,
                unscopedRetryUsed: searchRes.unscopedRetryUsed,
                rejectedUnallowlistedCount: upserted.rejectedCount,
                resultCount: results.length,
                results,
              };
            } catch (err) {
              console.warn(
                '[tutor-turn-engine] search_docs unavailable:',
                err instanceof Error ? err.message : String(err)
              );
              return {
                ok: false,
                unavailable: true,
                error:
                  'Fresh official documentation search is temporarily unavailable. Use already-loaded verified citations [n] or honestly state when a claim cannot be verified.',
                results: [],
              };
            }
          },
        }),

        advance_beat: tool({
          description:
            'Advance the learner to the next authored teaching beat after they demonstrate understanding of the current beat check goal. Never marks a Lesson complete prematurely.',
          inputSchema: z.object({
            beatIndex: z.number().int().min(0).max(50).optional(),
            reason: z.string().min(3).max(300).optional(),
          }),
          execute: async (input) => {
            if (turnAbort.signal.aborted) {
              return { ok: false, aborted: true };
            }
            const res = await applyLessonProgressActionForLearner({
              sessionId,
              learnerId,
              mutation: { action: 'advance_beat', beatIndex: input.beatIndex },
              fencedTurn: { turnId: turn.id, expectedGeneration: turn.generation },
            });
            if (!res.ok) {
              return { ok: false, code: res.code, error: res.error };
            }
            return {
              ok: true,
              currentBeatIndex: res.progress.currentBeatIndex,
              totalBeats: res.progress.totalBeats,
              completedBeats: res.progress.completedBeats,
              status: res.progress.status,
            };
          },
        }),
      };

      const modelMessages = await convertToModelMessages(compacted.promptMessages, {
        tools,
        ignoreIncompleteToolCalls: true,
      });

      const result = streamText({
        model,
        system: compacted.immutableSystemPrompt,
        messages: modelMessages,
        tools,
        toolChoice: LITHOSAI_TOOL_CHOICE,
        maxOutputTokens: TUTOR_MAX_COMPLETION_TOKENS,
        prepareStep: ({ steps, stepNumber }) => {
          currentStepIndex = stepNumber;
          spentCompletionTokens = steps.reduce(
            (sum, s) => sum + (s.usage.outputTokens ?? 0),
            0
          );
          const remaining = TUTOR_MAX_COMPLETION_TOKENS - spentCompletionTokens;

          // On the final allowed step (4th step, idx 3) or low remaining completion budget,
          // disable tools so the reserved budget produces the final assistant reply cleanly.
          if (stepNumber >= TUTOR_MAX_STEPS - 1 || remaining <= RESERVED_FINAL_RESPONSE_TOKENS) {
            return { activeTools: [] };
          }
          if (pureLookupIntent) {
            return { activeTools: ['search_docs'] };
          }
          return { activeTools: ['search_docs', 'advance_beat'] };
        },
        stopWhen: ({ steps }) => {
          if (steps.length >= TUTOR_MAX_STEPS) return true;
          const totalOut = steps.reduce((sum, s) => sum + (s.usage.outputTokens ?? 0), 0);
          if (totalOut >= TUTOR_MAX_COMPLETION_TOKENS) return true;
          const lastIn = steps[steps.length - 1]?.usage.inputTokens ?? 0;
          if (lastIn >= TUTOR_MAX_INPUT_TOKENS) return true;
          return false;
        },
        abortSignal: turnAbort.signal,
        providerOptions: getLithosProviderOptions(),
      });

      try {
        const uiStream = toUIMessageStream({
          stream: result.stream,
          sendReasoning: false,
          sendStart: true,
          sendFinish: false,
        });

        const reader = uiStream.getReader();
        try {
          while (true) {
            const { done, value: chunk } = await reader.read();
            if (done) break;
            if (turnAbort.signal.aborted) break;

            // Defense-in-depth: NEVER forward any raw reasoning chunk over SSE wire
            const chunkType: string = typeof chunk.type === 'string' ? chunk.type : '';
            if (chunkType === 'reasoning' || chunkType.startsWith('reasoning-')) {
              continue;
            }

            if (chunk.type === 'text-delta') {
              accumulatedAssistantText += chunk.delta;
            }

            writer.write(chunk as Parameters<typeof writer.write>[0]);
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

        const inputTokens = totalUsage.inputTokens ?? compacted.projectedInputTokens;
        const completionTokens = totalUsage.outputTokens ?? 0;
        const cachedTokens = totalUsage.inputTokenDetails?.cacheReadTokens ?? 0;

        // Classify outcome: incomplete_length vs incomplete_empty vs completed
        const cleanedAssistantText = stripRawUrlsFromProse(accumulatedAssistantText).trim();
        let outcomeStatus: Exclude<TurnStatus, 'running'>;
        if (finishReason === 'length' || completionTokens >= TUTOR_MAX_COMPLETION_TOKENS) {
          outcomeStatus = 'incomplete_length';
        } else if (cleanedAssistantText.length === 0) {
          outcomeStatus = 'incomplete_empty';
        } else {
          outcomeStatus = 'completed';
        }

        const validIndices = new Set(currentCitations.map((c) => c.index));
        auditTutorProseCitations(cleanedAssistantText, validIndices);

        const assistantMessage: UIMessage | null =
          outcomeStatus === 'completed'
            ? {
                id: `asst_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`,
                role: 'assistant',
                parts: [{ type: 'text', text: cleanedAssistantText }],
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

        // If fenced (e.g. POST /api/tutor/stop already bumped generation), stop cleanly without emitting completion
        if (commitResult.fenced) {
          writer.setOutcome({ status: 'aborted' });
          return;
        }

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
            compacted.updatedSummary?.version ?? ctx.session.compactionVersion,
          resolvedNamespace,
          stepCount: steps.length,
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
      // Redact internals; never expose stack traces or raw reasoning
      console.error(
        '[tutor-turn-engine] turn error:',
        err instanceof Error ? err.message : String(err),
        { turnId: turn.id, traceStatus: traceCapture.httpStatus }
      );
      return err instanceof Error ? err.message : 'Tutor stream encountered an unexpected error.';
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
