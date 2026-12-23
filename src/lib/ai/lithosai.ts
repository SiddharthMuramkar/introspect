import { OpenAICompatibleChatLanguageModel } from '@ai-sdk/openai-compatible';
import { z } from 'zod';
import type { ReasoningEffort } from '@/lib/contracts';

export const LITHOSAI_MODELS = {
  base: 'deepseek-ai/DeepSeek-V4.1-Flash',
  fast: 'deepseek-ai/DeepSeek-V4.1-Flash-fast',
} as const;

export type LithosModelVariant = keyof typeof LITHOSAI_MODELS;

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
 * Note: Every branch requires an error/detail/message key so valid SSE chunks never match.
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

type LithosErrorPayload = z.infer<typeof lithosErrorSchema>;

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

export function getLithosProviderOptions(reasoningEffort: ReasoningEffort) {
  return {
    lithosai: {
      reasoningEffort,
    },
  };
}

/**
 * Instantiates OpenAICompatibleChatLanguageModel directly (NOT createOpenAICompatible, per Issue #7)
 * so LithosAI flat 400 error payloads, reasoning_effort body serialization, and W3C traceresponse
 * capture work deterministically on every request.
 */
export function createLithosChatModel(options?: {
  variant?: LithosModelVariant;
  reasoningEffort?: ReasoningEffort;
  traceCapture?: LithosTraceCapture;
}): {
  model: OpenAICompatibleChatLanguageModel;
  modelId: string;
  traceCapture: LithosTraceCapture;
} {
  const variant = options?.variant ?? 'base';
  const modelId = LITHOSAI_MODELS[variant];
  const baseUrl = (process.env.LITHOSAI_BASE_URL || 'https://api.lithosai.cloud/v1').replace(/\/+$/, '');
  const traceCapture = options?.traceCapture ?? createLithosTraceCapture();

  const customFetch: typeof fetch = async (input, init) => {
    const t0 = performance.now();
    traceCapture.requestCount += 1;
    const response = await fetch(input, init);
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

  const model = new OpenAICompatibleChatLanguageModel(modelId, {
    provider: 'lithosai.chat',
    url: ({ path }) => `${baseUrl}${path}`,
    headers: () => {
      const apiKey = process.env.LITHOSAI_API_KEY;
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
      // Guarantee reasoning_effort is explicitly serialized in the JSON request body
      if (args.reasoning_effort === undefined && options?.reasoningEffort) {
        return {
          ...args,
          reasoning_effort: options.reasoningEffort,
        };
      }
      return args;
    },
  });

  return { model, modelId, traceCapture };
}
