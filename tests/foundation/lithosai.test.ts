import { afterEach, describe, expect, it } from 'vitest';
import {
  LITHOSAI_MODEL_ID,
  LITHOSAI_TOOL_CHOICE,
  TUTOR_ALLOWED_REASONING_EFFORTS,
  TUTOR_TURN_POLICY,
  createLithosChatModel,
  createTutorTurnRuntimeContext,
  getLithosProviderOptions,
  lithosErrorSchema,
  lithosErrorStructure,
  resolveTutorReasoningEffort,
  resolveTutorTurnPolicy,
  runWithTutorTurnContext,
  type TutorTurnKind,
} from '@/lib/ai/lithosai';
import {
  createFixedClock,
  createInMemoryPineconeAdapter,
  fetchLessonSources,
  getServerClock,
  isTestAdaptersEnabled,
  resetAllTestAdapters,
  searchOfficialDocs,
  setLithosAdapter,
  setPineconeAdapter,
  setServerClock,
} from '@/lib/testing/adapters';

function buildSseResponse(chunks: Array<Record<string, unknown>>, headers?: Record<string, string>) {
  const sseBody =
    chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(sseBody, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream',
      ...(headers ?? {}),
    },
  });
}

describe('Tutor tier and reasoning_effort by turn kind, and auto tool_choice (ADR-0009)', () => {
  afterEach(() => {
    resetAllTestAdapters();
  });

  it('maps each Tutor turn kind to none or low in one server-side policy table and never allows max', () => {
    expect(LITHOSAI_MODEL_ID).toBe('deepseek-ai/DeepSeek-V4.1-Flash');
    expect(LITHOSAI_TOOL_CHOICE).toBe('auto');
    expect(TUTOR_ALLOWED_REASONING_EFFORTS).toEqual(['none', 'low']);

    expect(resolveTutorReasoningEffort('lesson_chat')).toBe('none');
    expect(resolveTutorReasoningEffort('show_another_way')).toBe('low');
    expect(resolveTutorReasoningEffort('debrief')).toBe('low');
    expect(resolveTutorReasoningEffort('drill')).toBe('low');

    expect(getLithosProviderOptions('lesson_chat')).toEqual({
      lithosai: { reasoningEffort: 'none' },
    });
    expect(getLithosProviderOptions('show_another_way')).toEqual({
      lithosai: { reasoningEffort: 'low' },
    });
    expect(getLithosProviderOptions('debrief')).toEqual({
      lithosai: { reasoningEffort: 'low' },
    });
    expect(getLithosProviderOptions('drill')).toEqual({
      lithosai: { reasoningEffort: 'low' },
    });
  });

  it('keeps Lesson chat on Base, and uses Ultra for the other turns only when the setting is exactly 1', () => {
    const tiers = () =>
      (['lesson_chat', 'show_another_way', 'debrief', 'drill'] as const).map(
        (kind) => resolveTutorTurnPolicy(kind).tier
      );
    const previous = process.env.TUTOR_ULTRA_ENABLED;
    try {
      for (const off of [undefined, '', '0', 'true', '1 ', 'yes']) {
        if (off === undefined) delete process.env.TUTOR_ULTRA_ENABLED;
        else process.env.TUTOR_ULTRA_ENABLED = off;
        expect(tiers()).toEqual(['base', 'base', 'base', 'base']);
      }
      process.env.TUTOR_ULTRA_ENABLED = '1';
      expect(tiers()).toEqual(['base', 'ultra', 'ultra', 'ultra']);
      expect(resolveTutorTurnPolicy('debrief').modelId).toBe(
        'deepseek-ai/DeepSeek-V4.1-Flash-ultra'
      );
    } finally {
      if (previous === undefined) delete process.env.TUTOR_ULTRA_ENABLED;
      else process.env.TUTOR_ULTRA_ENABLED = previous;
    }
  });

  it('gives extra practice the same row as going over mistakes, because the turn reserves before it opens an activity', () => {
    expect(TUTOR_TURN_POLICY.drill).toEqual(TUTOR_TURN_POLICY.debrief);
  });

  it.each<[TutorTurnKind, 'none' | 'low']>([
    ['lesson_chat', 'none'],
    ['show_another_way', 'low'],
    ['debrief', 'low'],
    ['drill', 'low'],
  ])(
    'sends Base 1214, reasoning_effort="%s" -> "%s", tool_choice="auto", strips caller overrides, and captures W3C traceresponse',
    async (turnKind, expectedEffort) => {
      const capturedBodies: Array<Record<string, unknown>> = [];
      const capturedHeaders: Array<Headers> = [];

      setLithosAdapter({
        apiKey: 'test-lithos-key',
        baseUrl: 'https://lithosai.test/v1',
        fetch: async (_input, init) => {
          capturedHeaders.push(new Headers(init?.headers));
          capturedBodies.push(JSON.parse(String(init?.body ?? '{}')));
          return buildSseResponse(
            [
              {
                id: 'chatcmpl_1',
                object: 'chat.completion.chunk',
                created: 1766448000,
                model: LITHOSAI_MODEL_ID,
                choices: [
                  {
                    index: 0,
                    delta: { role: 'assistant', content: 'PreToolUse hooks run before a tool executes.' },
                    finish_reason: null,
                  },
                ],
              },
              {
                id: 'chatcmpl_1',
                object: 'chat.completion.chunk',
                created: 1766448000,
                model: LITHOSAI_MODEL_ID,
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                usage: {
                  prompt_tokens: 120,
                  completion_tokens: 45,
                  total_tokens: 165,
                },
              },
            ],
            {
              traceresponse: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
            }
          );
        },
      });

      // Even if a caller passes legacy override keys, outbound body enforces the turn-kind policy table.
      const { model, modelId, reasoningEffort, traceCapture } = (
        createLithosChatModel as unknown as (
          opts: Record<string, unknown>
        ) => ReturnType<typeof createLithosChatModel>
      )({
        turnKind,
        variant: 'fast',
        modelVariant: 'fast',
        reasoningEffort: 'max',
      });

      expect(modelId).toBe('deepseek-ai/DeepSeek-V4.1-Flash');
      expect(reasoningEffort).toBe(expectedEffort);
      expect(model.supportsStructuredOutputs).toBe(true);

      const streamResult = await model.doStream({
        prompt: [
          {
            role: 'user',
            content: [{ type: 'text', text: 'Explain PreToolUse hooks.' }],
          },
        ],
        tools: [
          {
            type: 'function',
            name: 'search_docs',
            description: 'Search official docs',
            inputSchema: {
              type: 'object',
              properties: { query: { type: 'string' } },
              required: ['query'],
            },
          },
        ],
        // Attempt to force tool_choice and max reasoning via providerOptions — must still enforce policy table
        toolChoice: { type: 'required' },
        providerOptions: {
          lithosai: {
            reasoningEffort: 'max',
            thinking: { type: 'enabled', effort: 'max' },
          },
        },
      });

      const reader = streamResult.stream.getReader();
      const parts: unknown[] = [];
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
      }

      expect(capturedBodies).toHaveLength(1);
      const outbound = capturedBodies[0];
      expect(outbound.model).toBe('deepseek-ai/DeepSeek-V4.1-Flash');
      expect(outbound.reasoning_effort).toBe(expectedEffort);
      expect(outbound.reasoning_effort).not.toBe('max');
      expect(outbound.tool_choice).toBe('auto');
      expect(outbound.stream).toBe(true);
      expect(outbound.stream_options).toEqual({ include_usage: true });
      expect(outbound.reasoningEffort).toBeUndefined();
      expect(outbound.thinking).toBeUndefined();
      expect(outbound.modelVariant).toBeUndefined();

      expect(capturedHeaders[0].get('authorization')).toBe('Bearer test-lithos-key');
      expect(traceCapture.traceresponse).toBe(
        '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'
      );
      expect(traceCapture.httpStatus).toBe(200);
      expect(traceCapture.requestCount).toBe(1);
      expect(parts.length).toBeGreaterThan(0);
    }
  );

  it('parses both nested OpenAI errors and flat LithosAI 400 validation errors without matching valid SSE chunks', async () => {
    const nestedOpenAi = {
      error: {
        message: 'Rate limit reached',
        type: 'rate_limit_error',
        code: 'rate_limit_exceeded',
      },
    };
    const flatDetailString = { detail: 'reasoning_effort must be a valid enum value' };
    const flatDetailArray = {
      detail: [{ loc: ['body', 'messages'], msg: 'field required', type: 'value_error.missing' }],
    };
    const flatMessage = { message: 'Invalid tool schema' };
    const flatError = { error: 'Bad request payload' };
    const validSseChunk = {
      id: 'chatcmpl_valid',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { content: 'hello' }, finish_reason: null }],
    };

    expect(lithosErrorSchema.safeParse(nestedOpenAi).success).toBe(true);
    expect(lithosErrorStructure.errorToMessage(nestedOpenAi)).toContain('Rate limit reached');

    expect(lithosErrorSchema.safeParse(flatDetailString).success).toBe(true);
    expect(lithosErrorStructure.errorToMessage(flatDetailString)).toBe(
      'reasoning_effort must be a valid enum value'
    );

    expect(lithosErrorSchema.safeParse(flatDetailArray).success).toBe(true);
    expect(lithosErrorStructure.errorToMessage(flatDetailArray)).toContain('field required');

    expect(lithosErrorSchema.safeParse(flatMessage).success).toBe(true);
    expect(lithosErrorStructure.errorToMessage(flatMessage)).toBe('Invalid tool schema');

    expect(lithosErrorSchema.safeParse(flatError).success).toBe(true);
    expect(lithosErrorStructure.errorToMessage(flatError)).toBe('Bad request payload');

    // Valid SSE chunks MUST NOT match the error schema
    expect(lithosErrorSchema.safeParse(validSseChunk).success).toBe(false);

    // End-to-end flat 400 response through OpenAICompatibleChatLanguageModel
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        new Response(JSON.stringify(flatDetailString), {
          status: 400,
          headers: {
            'content-type': 'application/json',
            traceresponse: '00-11111111111111111111111111111111-2222222222222222-01',
          },
        }),
    });

    const { model, traceCapture } = createLithosChatModel();
    await expect(
      model.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      })
    ).rejects.toThrow('reasoning_effort must be a valid enum value');
    expect(traceCapture.httpStatus).toBe(400);
    expect(traceCapture.traceresponse).toBe(
      '00-11111111111111111111111111111111-2222222222222222-01'
    );

    // End-to-end nested OpenAI 429 error through OpenAICompatibleChatLanguageModel
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        new Response(JSON.stringify(nestedOpenAi), {
          status: 429,
          headers: {
            'content-type': 'application/json',
            traceresponse: '00-33333333333333333333333333333333-4444444444444444-01',
          },
        }),
    });

    const { model: model2, traceCapture: trace2 } = createLithosChatModel();
    await expect(
      model2.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      })
    ).rejects.toThrow('Rate limit reached (rate_limit_exceeded)');
    expect(trace2.httpStatus).toBe(429);
    expect(trace2.traceresponse).toBe(
      '00-33333333333333333333333333333333-4444444444444444-01'
    );
  });

  it('supports injectable server clock and Pinecone in-memory adapter seams, and disables adapters in production', async () => {
    const fixedClock = createFixedClock('2026-12-23T12:00:00.000Z');
    setServerClock(fixedClock);
    expect(getServerClock().now().toISOString()).toBe('2026-12-23T12:00:00.000Z');
    fixedClock.advanceMs(120 * 60 * 1000);
    expect(getServerClock().now().toISOString()).toBe('2026-12-23T14:00:00.000Z');

    setPineconeAdapter(
      createInMemoryPineconeAdapter([
        {
          id: 'agent-sdk-hooks#pretooluse#000',
          score: null,
          chunkText: 'PreToolUse hooks can return permissionDecision: "deny" deterministically.',
          headingPath: 'Hooks > PreToolUse',
          sectionKey: 'agent-sdk-hooks#pretooluse',
          docSlug: 'agent-sdk-hooks',
          sourcePortal: 'platform.claude.com',
          examDomains: ['d1'],
          taskStatements: ['1.5'],
          productArea: 'agent-sdk',
          scopeStatus: 'in_scope',
          symbols: ['PreToolUse', 'permissionDecision'],
          citationUrl: 'https://platform.claude.com/docs/en/agent-sdk/hooks#pretooluse',
          docTitle: 'Claude Agent SDK Hooks',
          docVersion: '2026-12',
          chunkIndex: 0,
          chunkCount: 1,
        },
      ])
    );

    const preloaded = await fetchLessonSources([
      { type: 'section', sectionKey: 'agent-sdk-hooks#pretooluse' },
    ]);
    expect(preloaded.chunks).toHaveLength(1);
    expect(preloaded.chunks[0].docSlug).toBe('agent-sdk-hooks');

    const searched = await searchOfficialDocs({ query: 'PreToolUse permissionDecision' });
    expect(searched.chunks).toHaveLength(1);
    expect(searched.chunks[0].symbols).toContain('PreToolUse');

    // Production guard: test adapters MUST be disabled when NODE_ENV === 'production'
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      expect(isTestAdaptersEnabled()).toBe(false);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    }
  });

  it('parses WAF 403 JSON errors, populates providerFailure on non-retryable 401/403/400 pre-output responses, resets per-attempt dispatch/status across retries, and records mid-stream SSE failures', async () => {
    // 1. WAF 403 JSON without message parses cleanly without matching valid SSE chunks
    const wafJson = { error: { code: 1020, title: 'WAF blocked' } };
    expect(lithosErrorSchema.safeParse(wafJson).success).toBe(true);
    expect(lithosErrorStructure.errorToMessage(wafJson)).toContain('WAF blocked');
    expect(lithosErrorStructure.errorToMessage(wafJson)).toContain('1020');

    // 2. 403 WAF JSON inside TutorTurnRuntimeContext sets providerFailure & lastErrorClass
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        new Response(JSON.stringify(wafJson), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const ctx403 = createTutorTurnRuntimeContext({ requestId: 'req_403', traceId: 'trace_403' });
    await expect(
      runWithTutorTurnContext(ctx403, () => {
        const { model } = createLithosChatModel();
        return model.doStream({
          prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
        });
      })
    ).rejects.toThrow();
    expect(ctx403.lastHttpStatus).toBe(403);
    expect(ctx403.lastErrorClass).toBe('http_4xx_auth');
    expect(ctx403.providerFailure).toEqual({
      errorClass: 'http_4xx_auth',
      httpStatus: 403,
      retryAfterSeconds: null,
    });

    // 3. Attempt 1 HTTP 503 -> Attempt 2 ECONNRESET clears stale lastHttpStatus=503 to null!
    let callsA = 0;
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        callsA += 1;
        if (callsA === 1) {
          return new Response(JSON.stringify({ error: { message: 'Temporary 503' } }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          });
        }
        const err = new Error('read ECONNRESET') as Error & { code?: string };
        err.code = 'ECONNRESET';
        throw err;
      },
    });
    const ctxReset = createTutorTurnRuntimeContext({
      requestId: 'req_reset',
      traceId: 'trace_reset',
      sleep: async () => {},
    });
    await expect(
      runWithTutorTurnContext(ctxReset, () => {
        const { model } = createLithosChatModel();
        return model.doStream({
          prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
        });
      })
    ).rejects.toThrow();
    expect(callsA).toBe(2);
    expect(ctxReset.lastHttpStatus).toBeNull();
    expect(ctxReset.currentAttemptDispatched).toBe(true);

    // 4. Attempt 1 ECONNRESET -> client abort during backoff sleep leaves currentAttemptDispatched=false!
    let callsB = 0;
    const abortCtrl = new AbortController();
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        callsB += 1;
        const err = new Error('read ECONNRESET') as Error & { code?: string };
        err.code = 'ECONNRESET';
        throw err;
      },
    });
    const ctxBackoffAbort = createTutorTurnRuntimeContext({
      requestId: 'req_backoff_abort',
      traceId: 'trace_backoff_abort',
      sleep: async () => {
        abortCtrl.abort(new DOMException('Client cancelled', 'AbortError'));
        throw new DOMException('Client cancelled', 'AbortError');
      },
    });
    await expect(
      runWithTutorTurnContext(ctxBackoffAbort, () => {
        const { model } = createLithosChatModel();
        return model.doStream({
          prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
          abortSignal: abortCtrl.signal,
        });
      })
    ).rejects.toThrow();
    expect(callsB).toBe(1);
    expect(ctxBackoffAbort.currentAttemptDispatched).toBe(false);

    // 5. Mid-stream SSE read error records streamFailure on TutorTurnRuntimeContext
    const encoder = new TextEncoder();
    let midChunk = 0;
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            midChunk += 1;
            if (midChunk === 1) {
              const first = `data: ${JSON.stringify({
                id: 'chatcmpl_mid',
                object: 'chat.completion.chunk',
                created: 1766448000,
                model: LITHOSAI_MODEL_ID,
                choices: [{ index: 0, delta: { role: 'assistant', content: 'Hello ' }, finish_reason: null }],
              })}\n\n`;
              controller.enqueue(encoder.encode(first));
              return;
            }
            const err = new Error('read ECONNRESET') as Error & { code?: string };
            err.code = 'ECONNRESET';
            controller.error(err);
          },
        });
        return new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });
    const ctxMid = createTutorTurnRuntimeContext({ requestId: 'req_mid', traceId: 'trace_mid' });
    const streamRes = await runWithTutorTurnContext(ctxMid, () => {
      const { model } = createLithosChatModel();
      return model.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      });
    });
    const reader = streamRes.stream.getReader();
    try {
      while (true) {
        const { done } = await reader.read();
        if (done) break;
      }
    } catch {
      // expected mid-stream ECONNRESET
    }
    expect(ctxMid.streamFailure).toMatchObject({ errorClass: 'transport_error' });
  });
});
