import { afterEach, describe, expect, it } from 'vitest';
import {
  LITHOSAI_MODEL_ID,
  LITHOSAI_REASONING_EFFORT,
  LITHOSAI_TOOL_CHOICE,
  createLithosChatModel,
  getLithosProviderOptions,
  lithosErrorSchema,
  lithosErrorStructure,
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

describe('Locked LithosAI Base 1214 / max reasoning_effort / auto tool_choice', () => {
  afterEach(() => {
    resetAllTestAdapters();
  });

  it('hardcodes Base 1214 model ID, max reasoning_effort, and auto tool_choice', () => {
    expect(LITHOSAI_MODEL_ID).toBe('deepseek-ai/DeepSeek-V4.1-Flash');
    expect(LITHOSAI_REASONING_EFFORT).toBe('max');
    expect(LITHOSAI_TOOL_CHOICE).toBe('auto');
    expect(getLithosProviderOptions()).toEqual({
      lithosai: {
        reasoningEffort: 'max',
      },
    });
  });

  it('sends Base 1214, reasoning_effort="max", tool_choice="auto", stream_options.include_usage=true, supportsStructuredOutputs=true, and captures W3C traceresponse', async () => {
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
                  delta: { role: 'assistant', content: 'PreToolUse hooks run deterministically.' },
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

    // Even if a caller forcefully passes legacy prototype override keys, they must be ignored.
    const { model, modelId, traceCapture } = (
      createLithosChatModel as unknown as (opts: Record<string, unknown>) => ReturnType<typeof createLithosChatModel>
    )({
      variant: 'fast',
      modelVariant: 'fast',
      reasoningEffort: 'none',
    });

    expect(modelId).toBe('deepseek-ai/DeepSeek-V4.1-Flash');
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
      // Attempt to force tool_choice — must still serialize as "auto"
      toolChoice: { type: 'required' },
      // Attempt to override reasoningEffort via providerOptions — must still serialize as "max"
      providerOptions: {
        lithosai: {
          reasoningEffort: 'none',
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
    expect(outbound.reasoning_effort).toBe('max');
    expect(outbound.tool_choice).toBe('auto');
    expect(outbound.stream).toBe(true);
    expect(outbound.stream_options).toEqual({ include_usage: true });
    expect(outbound.reasoningEffort).toBeUndefined();
    expect(outbound.modelVariant).toBeUndefined();

    expect(capturedHeaders[0].get('authorization')).toBe('Bearer test-lithos-key');
    expect(traceCapture.traceresponse).toBe(
      '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01'
    );
    expect(traceCapture.httpStatus).toBe(200);
    expect(traceCapture.requestCount).toBe(1);
    expect(parts.length).toBeGreaterThan(0);
  });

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
});
