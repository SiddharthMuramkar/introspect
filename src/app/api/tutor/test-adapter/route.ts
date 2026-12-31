import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifySameOrigin } from '@/lib/auth/security';
import { LITHOSAI_MODEL_ID, TUTOR_MAX_COMPLETION_TOKENS } from '@/lib/ai/lithosai';
import { setTutorQuotaConfigOverrideForTests } from '@/lib/limits/quotas';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  createFixedClock,
  createInMemoryPineconeAdapter,
  isTestAdaptersEnabled,
  resetAllTestAdapters,
  setDeterministicShuffleForTests,
  setLithosAdapter,
  setPineconeAdapter,
  setServerClock,
} from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

const ScriptedToolCallSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1),
  args: z.union([z.record(z.string(), z.unknown()), z.string()]),
});

const StreamChunkSchema = z.object({
  content: z.string(),
  delayMs: z.number().int().min(0).max(30_000).default(0),
});

const ScriptedStepSchema = z.object({
  content: z.string().default(''),
  streamChunks: z.array(StreamChunkSchema).optional(),
  reasoning: z.string().optional(),
  toolCalls: z.array(ScriptedToolCallSchema).optional(),
  finishReason: z.enum(['stop', 'length', 'tool_calls']).optional(),
  delayMs: z.number().int().min(0).max(30_000).default(0),
});

const ScriptedReplySchema = z.object({
  matchUserText: z.string().optional(),
  matchPromptText: z.string().optional(),
  content: z.string().default(''),
  streamChunks: z.array(StreamChunkSchema).optional(),
  reasoning: z.string().optional(),
  toolCalls: z.array(ScriptedToolCallSchema).optional(),
  steps: z.array(ScriptedStepSchema).optional(),
  finishReason: z.enum(['stop', 'length', 'tool_calls']).default('stop'),
  delayMs: z.number().int().min(0).max(30_000).default(0),
});

const ChunkSchema = z.object({
  id: z.string().min(1),
  chunkText: z.string().min(1),
  headingPath: z.string().min(1),
  sectionKey: z.string().min(1),
  docSlug: z.string().min(1),
  docTitle: z.string().min(1),
  citationUrl: z.string().min(1),
  docVersion: z.string().default('2026-12-23'),
  examDomains: z.array(z.string().min(1)).optional(),
  taskStatements: z.array(z.string().min(1)).optional(),
  sourcePortal: z.string().min(1).optional(),
  productArea: z.string().min(1).optional(),
  scopeStatus: z.string().min(1).optional(),
  symbols: z.array(z.string().min(1)).optional(),
});

const QuotaOverrideSchema = z
  .object({
    maxInFlightPerLearner: z.number().int().min(1).optional(),
    guestMaxMessages: z.number().int().min(0).optional(),
    maxStartsPerMinute: z.number().int().min(0).optional(),
    maxLogicalTurnsPer24h: z.number().int().min(0).optional(),
    maxCompletionTokensPer24h: z.number().int().min(0).optional(),
    aggregateDailyCapMicrousd: z.number().int().min(0).optional(),
    aggregateMonthlyCapMicrousd: z.number().int().min(0).optional(),
  })
  .strict();

const ConfigureAdapterSchema = z.object({
  reset: z.boolean().optional(),
  namespace: z.string().default('ns-e2e-v1'),
  chunks: z.array(ChunkSchema).optional(),
  chunksByNamespace: z.record(z.string().min(1), z.array(ChunkSchema)).optional(),
  replies: z.array(ScriptedReplySchema).optional(),
  fixedNowIso: z.string().datetime().nullable().optional(),
  deterministicShuffle: z.boolean().optional(),
  quotaOverride: QuotaOverrideSchema.nullable().optional(),
});

type InputChunk = z.infer<typeof ChunkSchema>;

function normalizeTestAdapterChunk(c: InputChunk): RetrievedChunk {
  return {
    id: c.id,
    score: null,
    chunkText: c.chunkText,
    headingPath: c.headingPath,
    sectionKey: c.sectionKey,
    docSlug: c.docSlug,
    sourcePortal: c.sourcePortal ?? 'code_docs',
    examDomains: c.examDomains ?? ['d1'],
    taskStatements: c.taskStatements ?? ['1.4', '1.5'],
    productArea: c.productArea ?? 'agent-sdk',
    scopeStatus: c.scopeStatus ?? 'in_scope',
    symbols: c.symbols ?? ['PreToolUse', 'PostToolUse'],
    citationUrl: c.citationUrl,
    docTitle: c.docTitle,
    docVersion: c.docVersion,
    chunkIndex: 0,
    chunkCount: 1,
  };
}

type ScriptedStep = z.infer<typeof ScriptedStepSchema>;

function resolveLengthCompletionTokens(requestedMaxCompletionTokens?: number): number {
  if (
    typeof requestedMaxCompletionTokens === 'number' &&
    Number.isFinite(requestedMaxCompletionTokens) &&
    requestedMaxCompletionTokens >= 1
  ) {
    return Math.min(TUTOR_MAX_COMPLETION_TOKENS, Math.floor(requestedMaxCompletionTokens));
  }
  return TUTOR_MAX_COMPLETION_TOKENS;
}

function buildScriptedStepSse(
  step: ScriptedStep,
  callCounter: number,
  requestedMaxCompletionTokens?: number
): string {
  const parts: Array<Record<string, unknown>> = [];
  if (step.reasoning) {
    parts.push({
      id: `chatcmpl_e2e_${callCounter}`,
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', reasoning_content: step.reasoning },
          finish_reason: null,
        },
      ],
    });
  }
  if (step.content && step.content.length > 0) {
    parts.push({
      id: `chatcmpl_e2e_${callCounter}`,
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: step.content },
          finish_reason: null,
        },
      ],
    });
  }
  if (step.toolCalls && step.toolCalls.length > 0) {
    parts.push({
      id: `chatcmpl_e2e_${callCounter}`,
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: step.toolCalls.map((tc, idx) => ({
              index: idx,
              id: tc.id || `call_e2e_${callCounter}_${idx}`,
              type: 'function',
              function: {
                name: tc.name,
                arguments:
                  typeof tc.args === 'string' ? tc.args : JSON.stringify(tc.args),
              },
            })),
          },
          finish_reason: null,
        },
      ],
    });
  }

  const effectiveFinish =
    step.finishReason ?? (step.toolCalls && step.toolCalls.length > 0 ? 'tool_calls' : 'stop');

  const completionTokens =
    effectiveFinish === 'length'
      ? resolveLengthCompletionTokens(requestedMaxCompletionTokens)
      : 48;

  parts.push({
    id: `chatcmpl_e2e_${callCounter}`,
    object: 'chat.completion.chunk',
    created: 1766448000,
    model: LITHOSAI_MODEL_ID,
    choices: [{ index: 0, delta: {}, finish_reason: effectiveFinish }],
    usage: {
      prompt_tokens: 220,
      completion_tokens: completionTokens,
      total_tokens: 220 + completionTokens,
      prompt_tokens_details: { cached_tokens: 128 },
    },
  });
  return parts.map((p) => `data: ${JSON.stringify(p)}\n\n`).join('') + 'data: [DONE]\n\n';
}

/**
 * Non-production test-only endpoint allowing Playwright E2E tests to register
 * deterministic Pinecone & LithosAI edge adapters (including multi-step tool calls
 * for SimulationLab, ArchitectureDiagram, ConceptCheck, and widget fallbacks)
 * inside the running Next.js test server. Strictly returns 404 in production.
 */
export async function POST(request: Request) {
  if (!isTestAdaptersEnabled()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const originCheck = verifySameOrigin(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: originCheck.reason },
      { status: 403 }
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = ConfigureAdapterSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid test adapter configuration', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const {
    reset,
    namespace,
    chunks,
    chunksByNamespace,
    replies,
    fixedNowIso,
    deterministicShuffle,
    quotaOverride,
  } = parsed.data;
  if (reset) {
    resetAllTestAdapters();
    setTutorQuotaConfigOverrideForTests(null);
  }

  if (fixedNowIso !== undefined) {
    setServerClock(fixedNowIso === null ? null : createFixedClock(fixedNowIso));
  }

  if (deterministicShuffle !== undefined) {
    setDeterministicShuffleForTests(deterministicShuffle);
  }

  if (quotaOverride !== undefined) {
    setTutorQuotaConfigOverrideForTests(quotaOverride);
  }

  if (chunks || chunksByNamespace) {
    const normalized: RetrievedChunk[] = chunks ? chunks.map(normalizeTestAdapterChunk) : [];
    const normalizedByNamespace = chunksByNamespace
      ? Object.fromEntries(
          Object.entries(chunksByNamespace).map(([ns, list]) => [
            ns,
            list.map(normalizeTestAdapterChunk),
          ])
        )
      : undefined;
    setPineconeAdapter(
      createInMemoryPineconeAdapter(normalized, {
        namespace,
        ...(normalizedByNamespace ? { chunksByNamespace: normalizedByNamespace } : {}),
      })
    );
  }

  if (replies && replies.length > 0) {
    const remaining = [...replies];
    let pendingSteps: ScriptedStep[] = [];
    let callCounter = 0;

    setLithosAdapter({
      apiKey: 'e2e-test-lithos-key',
      baseUrl: 'https://lithosai.e2e.test/v1',
      fetch: async (_input, init) => {
        callCounter += 1;

        const fullPromptText = String(init?.body ?? '');
        let lastUserText = '';
        let hasTrailingToolResult = false;
        let requestedMaxCompletionTokens: number | undefined;
        try {
          const parsedBody = JSON.parse(fullPromptText) as {
            messages?: Array<{ role?: string; content?: unknown }>;
            max_tokens?: unknown;
            max_completion_tokens?: unknown;
          };
          if (typeof parsedBody.max_completion_tokens === 'number') {
            requestedMaxCompletionTokens = parsedBody.max_completion_tokens;
          } else if (typeof parsedBody.max_tokens === 'number') {
            requestedMaxCompletionTokens = parsedBody.max_tokens;
          }
          const msgs = parsedBody.messages ?? [];
          const lastMsg = msgs[msgs.length - 1];
          const lastMsgText =
            typeof lastMsg?.content === 'string'
              ? lastMsg.content
              : JSON.stringify(lastMsg?.content ?? '');
          if (
            lastMsg?.role === 'tool' ||
            (pendingSteps.length > 0 &&
              (lastMsgText.includes('[FINAL_RESPONSE_ONLY]') ||
                lastMsgText.includes('[VERIFIED_CURRENT_TURN_TOOL_CONTEXT]')))
          ) {
            hasTrailingToolResult = true;
          }
          const userMsgs = msgs.filter((m) => m.role === 'user');
          const last = userMsgs[userMsgs.length - 1];
          lastUserText =
            typeof last?.content === 'string'
              ? last.content
              : JSON.stringify(last?.content ?? '');
        } catch {
          // ignore
        }

        let stepToRun: ScriptedStep;
        if (hasTrailingToolResult && pendingSteps.length > 0) {
          stepToRun = pendingSteps.shift()!;
        } else {
          pendingSteps = [];
          let matchIdx = remaining.findIndex(
            (r) =>
              (r.matchUserText || r.matchPromptText) &&
              (!r.matchUserText || lastUserText.includes(r.matchUserText)) &&
              (!r.matchPromptText || fullPromptText.includes(r.matchPromptText))
          );
          if (matchIdx === -1) {
            matchIdx = remaining.findIndex((r) => !r.matchUserText && !r.matchPromptText);
          }
          const reply =
            matchIdx >= 0
              ? remaining.splice(matchIdx, 1)[0]
              : replies[replies.length - 1];

          if (reply.steps && reply.steps.length > 0) {
            pendingSteps = [...reply.steps];
            stepToRun = pendingSteps.shift()!;
          } else {
            stepToRun = {
              content: reply.content,
              streamChunks: reply.streamChunks,
              reasoning: reply.reasoning,
              toolCalls: reply.toolCalls,
              finishReason: reply.finishReason,
              delayMs: reply.delayMs,
            };
          }
        }

        const waitAbortable = (ms: number) =>
          new Promise<void>((resolve, reject) => {
            const timer = setTimeout(resolve, ms);
            const sig = init?.signal;
            if (sig) {
              if (sig.aborted) {
                clearTimeout(timer);
                reject(new DOMException('Aborted', 'AbortError'));
                return;
              }
              sig.addEventListener(
                'abort',
                () => {
                  clearTimeout(timer);
                  reject(new DOMException('Aborted', 'AbortError'));
                },
                { once: true }
              );
            }
          });

        if (stepToRun.delayMs > 0) {
          await waitAbortable(stepToRun.delayMs);
        }

        if (stepToRun.streamChunks && stepToRun.streamChunks.length > 0) {
          const enc = new TextEncoder();
          const chunks = stepToRun.streamChunks;
          const finish = stepToRun.finishReason ?? 'stop';
          const thisCall = callCounter;
          const bodyStream = new ReadableStream<Uint8Array>({
            async start(controller) {
              const onAbort = () => {
                try {
                  controller.error(new DOMException('Aborted', 'AbortError'));
                } catch {}
              };
              init?.signal?.addEventListener('abort', onAbort, { once: true });
              try {
                if (stepToRun.reasoning) {
                  controller.enqueue(
                    enc.encode(
                      `data: ${JSON.stringify({
                        id: `chatcmpl_e2e_${thisCall}`,
                        object: 'chat.completion.chunk',
                        created: 1766448000,
                        model: LITHOSAI_MODEL_ID,
                        choices: [
                          {
                            index: 0,
                            delta: { role: 'assistant', reasoning_content: stepToRun.reasoning },
                            finish_reason: null,
                          },
                        ],
                      })}\n\n`
                    )
                  );
                }
                for (const sc of chunks) {
                  if (sc.delayMs > 0) {
                    await waitAbortable(sc.delayMs);
                  }
                  if (init?.signal?.aborted) return;
                  if (sc.content.length > 0) {
                    controller.enqueue(
                      enc.encode(
                        `data: ${JSON.stringify({
                          id: `chatcmpl_e2e_${thisCall}`,
                          object: 'chat.completion.chunk',
                          created: 1766448000,
                          model: LITHOSAI_MODEL_ID,
                          choices: [
                            {
                              index: 0,
                              delta: { role: 'assistant', content: sc.content },
                              finish_reason: null,
                            },
                          ],
                        })}\n\n`
                      )
                    );
                  }
                }
                if (init?.signal?.aborted) return;
                const streamCompletionTokens =
                  finish === 'length'
                    ? resolveLengthCompletionTokens(requestedMaxCompletionTokens)
                    : 48;
                controller.enqueue(
                  enc.encode(
                    `data: ${JSON.stringify({
                      id: `chatcmpl_e2e_${thisCall}`,
                      object: 'chat.completion.chunk',
                      created: 1766448000,
                      model: LITHOSAI_MODEL_ID,
                      choices: [{ index: 0, delta: {}, finish_reason: finish }],
                      usage: {
                        prompt_tokens: 220,
                        completion_tokens: streamCompletionTokens,
                        total_tokens: 220 + streamCompletionTokens,
                        prompt_tokens_details: { cached_tokens: 128 },
                      },
                    })}\n\n` + 'data: [DONE]\n\n'
                  )
                );
                controller.close();
              } catch {
                // Aborted
              } finally {
                init?.signal?.removeEventListener('abort', onAbort);
              }
            },
          });
          return new Response(bodyStream, {
            status: 200,
            headers: {
              'content-type': 'text/event-stream',
              traceresponse: '00-e2e00000000000000000000000000001-0000000000000001-01',
            },
          });
        }

        return new Response(
          buildScriptedStepSse(stepToRun, callCounter, requestedMaxCompletionTokens),
          {
          status: 200,
          headers: {
            'content-type': 'text/event-stream',
            traceresponse: '00-e2e00000000000000000000000000001-0000000000000001-01',
          },
        });
      },
    });
  }

  return NextResponse.json({ ok: true });
}
