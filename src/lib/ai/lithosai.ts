import { OpenAICompatibleChatLanguageModel } from '@ai-sdk/openai-compatible';
import { z } from 'zod';
import { getLithosAdapter } from '@/lib/testing/adapters';

/**
 * Permanently locked production Tutor inference policy (ADR-0006).
 * Zero runtime, API, UI, session, or degradation overrides are permitted.
 */
export const LITHOSAI_MODEL_ID = 'deepseek-ai/DeepSeek-V4.1-Flash' as const;
export const LITHOSAI_REASONING_EFFORT = 'max' as const;
export const LITHOSAI_TOOL_CHOICE = 'auto' as const;

export interface LithosTraceCapture {
  traceresponse: string | null;
  firstResponseHeaderMs: number | null;
  httpStatus: number | null;
  requestCount: number;
}

export function createLithosTraceCapture(): LithosTraceCapture {
  return {
    traceresponse: null,
    firstResponseHeaderMs: null,
    httpStatus: null,
    requestCount: 0,
  };
}

/**
 * Union error schema matching BOTH:
 * 1) Standard OpenAI nested `{ error: { message, type?, code? } }`
 * 2) LithosAI flat 400 `{ detail?, message?, error?: string }`
 * Every branch requires an error/detail/message key so valid SSE chunks never match.
 */
const openAiNestedErrorSchema = z.object({
  error: z.object({
    message: z.string(),
    type: z.string().nullish(),
    param: z.any().nullish(),
    code: z.union([z.string(), z.number()]).nullish(),
  }),
});

const lithosFlatDetailErrorSchema = z.object({
  detail: z.union([
    z.string(),
    z.array(z.unknown()),
    z.record(z.string(), z.unknown()),
  ]),
  message: z.string().optional(),
  error: z.string().optional(),
});

const lithosFlatMessageErrorSchema = z.object({
  message: z.string(),
  detail: z.unknown().optional(),
  error: z.string().optional(),
});

const lithosFlatStringErrorSchema = z.object({
  error: z.string(),
  detail: z.unknown().optional(),
  message: z.string().optional(),
});

export const lithosErrorSchema = z.union([
  openAiNestedErrorSchema,
  lithosFlatDetailErrorSchema,
  lithosFlatMessageErrorSchema,
  lithosFlatStringErrorSchema,
]);

export type LithosErrorPayload = z.infer<typeof lithosErrorSchema>;

function formatLithosError(data: LithosErrorPayload): string {
  if ('error' in data && data.error && typeof data.error === 'object' && 'message' in data.error) {
    const codePart = data.error.code ? ` (${data.error.code})` : '';
    return `${data.error.message}${codePart}`;
  }
  if ('detail' in data && data.detail !== undefined) {
    return typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail);
  }
  if ('message' in data && typeof data.message === 'string') {
    return data.message;
  }
  if ('error' in data && typeof data.error === 'string') {
    return data.error;
  }
  return 'Unknown LithosAI error';
}

export const lithosErrorStructure = {
  errorSchema: lithosErrorSchema,
  errorToMessage: formatLithosError,
};

export function getLithosProviderOptions() {
  return {
    lithosai: {
      reasoningEffort: LITHOSAI_REASONING_EFFORT,
    },
  } as const;
}

/**
 * Instantiates OpenAICompatibleChatLanguageModel directly (never createOpenAICompatible)
 * so LithosAI flat 400 error payloads, locked Base 1214 / reasoning_effort="max" /
 * tool_choice="auto" body serialization, structured outputs, usage streaming, and W3C
 * traceresponse capture work deterministically on every request with zero overrides.
 */
export function createLithosChatModel(options?: {
  traceCapture?: LithosTraceCapture;
}): {
  model: OpenAICompatibleChatLanguageModel;
  modelId: typeof LITHOSAI_MODEL_ID;
  traceCapture: LithosTraceCapture;
} {
  const testAdapter = getLithosAdapter();
  const baseUrl = (
    testAdapter?.baseUrl ||
    process.env.LITHOSAI_BASE_URL ||
    'https://api.lithosai.cloud/v1'
  ).replace(/\/+$/, '');
  const traceCapture = options?.traceCapture ?? createLithosTraceCapture();
  const transportFetch = testAdapter?.fetch ?? fetch;

  const customFetch: typeof fetch = async (input, init) => {
    const t0 = performance.now();
    traceCapture.requestCount += 1;
    const response = await transportFetch(input, init);
    const headerMs = Math.round(performance.now() - t0);
    if (traceCapture.firstResponseHeaderMs === null) {
      traceCapture.firstResponseHeaderMs = headerMs;
    }
    traceCapture.httpStatus = response.status;
    const traceHeader =
      response.headers.get('traceresponse') ??
      response.headers.get('x-trace-id') ??
      response.headers.get('x-request-id');
    if (traceHeader) {
      traceCapture.traceresponse = traceHeader;
    }
    return response;
  };

  const model = new OpenAICompatibleChatLanguageModel(LITHOSAI_MODEL_ID, {
    provider: 'lithosai.chat',
    url: ({ path }) => `${baseUrl}${path}`,
    headers: () => {
      const apiKey = testAdapter?.apiKey ?? process.env.LITHOSAI_API_KEY;
      if (!apiKey) {
        throw new Error('LITHOSAI_API_KEY is not set');
      }
      return {
        Authorization: `Bearer ${apiKey}`,
      };
    },
    includeUsage: true,
    supportsStructuredOutputs: true,
    errorStructure: lithosErrorStructure,
    fetch: customFetch,
    transformRequestBody: (args) => {
      const next: Record<string, unknown> = { ...args };
      delete next.reasoningEffort;
      delete next.modelVariant;
      delete next.variant;
      // Permanently enforce Base 1214, max reasoning effort, and auto tool choice
      next.model = LITHOSAI_MODEL_ID;
      next.reasoning_effort = LITHOSAI_REASONING_EFFORT;
      next.tool_choice = LITHOSAI_TOOL_CHOICE;
      return next;
    },
  });

  return { model, modelId: LITHOSAI_MODEL_ID, traceCapture };
}
