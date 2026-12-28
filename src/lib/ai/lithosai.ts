import { AsyncLocalStorage } from 'node:async_hooks';
import { OpenAICompatibleChatLanguageModel } from '@ai-sdk/openai-compatible';
import { z } from 'zod';
import type { AttemptTokenUsage } from '@/lib/limits/pricing';
import {
  getLithosAdapter,
  getServerClock,
  isTestAdaptersEnabled,
} from '@/lib/testing/adapters';
import {
  EmptyUpstreamResponseError,
  RetryableHttpResponseError,
  classifyPreOutputError,
  executeWithPreOutputRetry,
  parseRetryAfterHeaderMs,
  type RetryErrorClass,
} from './retry';
import {
  TUTOR_MAX_COMPLETION_TOKENS,
  TUTOR_MAX_INPUT_TOKENS,
  resolveTutorReasoningEffort,
  resolveTutorTurnPolicy,
  type TutorReasoningEffort,
  type TutorTier,
  type TutorTurnKind,
} from './turn-policy';

export * from './turn-policy';

export const LITHOSAI_TOOL_CHOICE = 'auto' as const;

export const TUTOR_MAX_STEPS = 4 as const;
/**
 * The most input that one provider request can carry: `TUTOR_MAX_INPUT_TOKENS` counts sources at
 * their old, short length, and full passages can add up to 6,000 tokens on top.
 */
export const TUTOR_MAX_REQUEST_INPUT_TOKENS = TUTOR_MAX_INPUT_TOKENS + 6_000;
/**
 * The most input that a turn can really use, for booking its cost. `TUTOR_MAX_INPUT_TOKENS` counts
 * sources at their old, short length. Every request can carry 6,000 tokens of full text instead.
 */
export const TUTOR_MAX_BOOKED_INPUT_TOKENS = TUTOR_MAX_INPUT_TOKENS + TUTOR_MAX_STEPS * 6_000;
export const TUTOR_APPLICATION_DEADLINE_MS = 120_000 as const;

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

export interface TutorTurnRuntimeContext {
  requestId: string;
  traceId: string;
  startedAtMs: number;
  deadlineMs: number;
  effectiveTurnKind?: TutorTurnKind;
  hasPublicOutput: boolean;
  /** True ONLY after at least one non-whitespace visible text character reached the learner. */
  hasVisibleWord: boolean;
  /** Reserved anchor_seq for this turn in the session transcript. */
  anchorSeq: number | null;
  hasCommittedToolMutation: boolean;
  providerAttempted: boolean;
  /** True ONLY after the current attempt (initial or retry) actually dispatched outbound fetch. */
  currentAttemptDispatched: boolean;
  /** True when the server's 120s application deadline fired (distinct from learner cancellation). */
  deadlineExceeded: boolean;
  /**
   * Monotonic `performance.now()` timestamp recorded once immediately before the
   * first outbound provider HTTP dispatch so server overhead reflects actual
   * pre-dispatch app preparation and excludes upstream provider/reasoning wait
   * and pre-output retry backoff.
   */
  firstProviderDispatchPerfMs: number | null;
  retriesAttempted: number;
  lastRetryBackoffMs: number | null;
  lastHttpStatus: number | null;
  lastTraceresponse: string | null;
  lastErrorClass: RetryErrorClass | null;
  providerFailure: {
    errorClass: RetryErrorClass;
    httpStatus: number | null;
    retryAfterSeconds: number | null;
  } | null;
  /** Captures mid-stream transport/runtime errors after first public output for telemetry alerting. */
  streamFailure: {
    errorClass: string;
    httpStatus: number | null;
  } | null;
  usage: {
    total: Required<AttemptTokenUsage> | null;
    responsesWithoutFinalUsage: number;
    receivedSuccessfulResponse: boolean;
    responses: Array<{
      /** Tier the request was sent to. One turn can use two (a new view asked for in chat). */
      tier: TutorTier;
      estimatedInputTokens: number;
      receivedOutputBytes: number;
      finalUsage: Required<AttemptTokenUsage> | null;
    }>;
  };
  reserveRetryBudget?: (info: {
    attemptNumber: number;
    errorClass: RetryErrorClass;
    httpStatus: number | null;
    backoffMs: number;
    remainingDeadlineMs: number;
  }) => Promise<{ allowed: boolean; reason?: string; reservationId?: string }>;
  /**
   * Raises this turn's open reservation to the amount of a costlier turn kind, before the turn
   * becomes that kind. `false` means the limits do not allow it.
   */
  raiseReservation?: (turnKind: TutorTurnKind) => Promise<boolean>;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
}

export interface TutorRetryTestOverrides {
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  random?: () => number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  minExecutionHeadroomMs?: number;
}

declare global {
  var __introspectTutorTurnAls: AsyncLocalStorage<TutorTurnRuntimeContext> | undefined;
  var __introspectTutorRetryTestOverrides: TutorRetryTestOverrides | null | undefined;
}

function getTutorTurnAls(): AsyncLocalStorage<TutorTurnRuntimeContext> {
  if (!globalThis.__introspectTutorTurnAls) {
    globalThis.__introspectTutorTurnAls = new AsyncLocalStorage<TutorTurnRuntimeContext>();
  }
  return globalThis.__introspectTutorTurnAls;
}

export function setTutorRetryTestOverrides(overrides: TutorRetryTestOverrides | null): void {
  if (overrides !== null && !isTestAdaptersEnabled()) {
    throw new Error('Retry test overrides cannot be registered outside test mode.');
  }
  globalThis.__introspectTutorRetryTestOverrides = overrides;
}

export function getTutorRetryTestOverrides(): TutorRetryTestOverrides | null {
  if (!isTestAdaptersEnabled()) return null;
  return globalThis.__introspectTutorRetryTestOverrides ?? null;
}

export function createTutorTurnRuntimeContext(params: {
  requestId: string;
  traceId: string;
  startedAtMs?: number;
  deadlineMs?: number;
  reserveRetryBudget?: TutorTurnRuntimeContext['reserveRetryBudget'];
  raiseReservation?: TutorTurnRuntimeContext['raiseReservation'];
  sleep?: TutorTurnRuntimeContext['sleep'];
  random?: TutorTurnRuntimeContext['random'];
}): TutorTurnRuntimeContext {
  const testOverrides = getTutorRetryTestOverrides();
  return {
    requestId: params.requestId,
    traceId: params.traceId,
    startedAtMs: params.startedAtMs ?? getServerClock().nowMs(),
    deadlineMs: params.deadlineMs ?? TUTOR_APPLICATION_DEADLINE_MS,
    hasPublicOutput: false,
    hasVisibleWord: false,
    anchorSeq: null,
    hasCommittedToolMutation: false,
    providerAttempted: false,
    currentAttemptDispatched: false,
    deadlineExceeded: false,
    firstProviderDispatchPerfMs: null,
    retriesAttempted: 0,
    lastRetryBackoffMs: null,
    lastHttpStatus: null,
    lastTraceresponse: null,
    lastErrorClass: null,
    providerFailure: null,
    streamFailure: null,
    usage: {
      total: null,
      responsesWithoutFinalUsage: 0,
      receivedSuccessfulResponse: false,
      responses: [],
    },
    reserveRetryBudget: params.reserveRetryBudget,
    raiseReservation: params.raiseReservation,
    sleep: params.sleep ?? testOverrides?.sleep,
    random: params.random ?? testOverrides?.random,
  };
}

export function runWithTutorTurnContext<T>(
  ctx: TutorTurnRuntimeContext,
  fn: () => T
): T {
  return getTutorTurnAls().run(ctx, fn);
}

export function getActiveTutorTurnContext(): TutorTurnRuntimeContext | undefined {
  return getTutorTurnAls().getStore();
}

export function getVerifiedTutorAttemptUsage(
  ctx: TutorTurnRuntimeContext
): Required<AttemptTokenUsage> | null {
  return ctx.usage.responsesWithoutFinalUsage === 0 ? ctx.usage.total : null;
}

/**
 * Token use of each provider response in this attempt, with the tier it was sent to: the
 * provider's own numbers where it reported them, and otherwise the app's estimate for input and
 * all received output (visible text, reasoning, and tool input). The turn's total stays within the
 * per-turn token ceilings.
 */
export function getTutorAttemptUsageByResponse(
  ctx: TutorTurnRuntimeContext
): Array<Required<AttemptTokenUsage> & { tier: TutorTier }> {
  let inputLeft: number = TUTOR_MAX_BOOKED_INPUT_TOKENS;
  let completionLeft: number = TUTOR_MAX_COMPLETION_TOKENS;
  return ctx.usage.responses.map((response) => {
    const inputTokens = Math.min(
      inputLeft,
      response.finalUsage?.inputTokens ?? response.estimatedInputTokens
    );
    const completionTokens = Math.min(
      completionLeft,
      response.finalUsage?.completionTokens ?? Math.ceil(response.receivedOutputBytes / 4)
    );
    inputLeft -= inputTokens;
    completionLeft -= completionTokens;
    return {
      tier: response.tier,
      inputTokens,
      completionTokens,
      cachedTokens: Math.min(inputTokens, response.finalUsage?.cachedTokens ?? 0),
    };
  });
}

/** Token use of an interrupted reply, summed over `getTutorAttemptUsageByResponse`. */
export function getInterruptedTutorAttemptUsage(
  ctx: TutorTurnRuntimeContext
): Required<AttemptTokenUsage> | null {
  if (ctx.usage.responses.length === 0) return null;
  const total = { inputTokens: 0, completionTokens: 0, cachedTokens: 0 };
  for (const usage of getTutorAttemptUsageByResponse(ctx)) {
    total.inputTokens += usage.inputTokens;
    total.completionTokens += usage.completionTokens;
    total.cachedTokens += usage.cachedTokens;
  }
  return total;
}

export function getLiveEstimatedTokens(
  ctx: TutorTurnRuntimeContext
): { inputTokens: number; completionTokens: number } {
  const usage = getInterruptedTutorAttemptUsage(ctx);
  if (!usage) return { inputTokens: 0, completionTokens: 0 };
  return {
    inputTokens: usage.inputTokens,
    completionTokens: usage.completionTokens,
  };
}

function estimateRequestBodyInputTokens(body: BodyInit | null | undefined): number {
  if (!body) return 0;
  if (typeof body === 'string') {
    return Math.min(TUTOR_MAX_REQUEST_INPUT_TOKENS, Math.ceil(Buffer.byteLength(body, 'utf8') / 3));
  }
  if (body instanceof Uint8Array) {
    return Math.min(TUTOR_MAX_REQUEST_INPUT_TOKENS, Math.ceil(body.byteLength / 3));
  }
  if (body instanceof ArrayBuffer) {
    return Math.min(TUTOR_MAX_REQUEST_INPUT_TOKENS, Math.ceil(body.byteLength / 3));
  }
  return 0;
}

function isTokenCount(value: unknown, ceiling: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= ceiling;
}

function recordFinalResponseUsage(
  ctx: TutorTurnRuntimeContext,
  usage: Required<AttemptTokenUsage>,
  responseTracker?: TutorTurnRuntimeContext['usage']['responses'][number]
): void {
  if (responseTracker) {
    responseTracker.finalUsage = usage;
  }
  const earlier = ctx.usage.total;
  const inputTokens = (earlier?.inputTokens ?? 0) + usage.inputTokens;
  const completionTokens = (earlier?.completionTokens ?? 0) + usage.completionTokens;
  if (inputTokens > TUTOR_MAX_BOOKED_INPUT_TOKENS || completionTokens > TUTOR_MAX_COMPLETION_TOKENS) return;
  ctx.usage.total = {
    inputTokens,
    completionTokens,
    cachedTokens: (earlier?.cachedTokens ?? 0) + usage.cachedTokens,
  };
  ctx.usage.responsesWithoutFinalUsage -= 1;
}

function observeSseJsonChunk(
  line: string,
  ctx: TutorTurnRuntimeContext,
  responseTracker?: TutorTurnRuntimeContext['usage']['responses'][number]
): Required<AttemptTokenUsage> | null | undefined {
  const trimmed = line.trim();
  if (!trimmed.startsWith('data:')) return;
  const payload = trimmed.slice(5).trim();
  if (!payload || payload === '[DONE]') return;
  try {
    const parsed = JSON.parse(payload) as {
      choices?: Array<{
        delta?: {
          content?: unknown;
          reasoning_content?: unknown;
          reasoning?: unknown;
          thinking?: unknown;
          tool_calls?: Array<{
            function?: {
              name?: unknown;
              arguments?: unknown;
            };
          }>;
        };
        finish_reason?: unknown;
      }>;
      usage?: {
        prompt_tokens?: unknown;
        completion_tokens?: unknown;
        prompt_tokens_details?: { cached_tokens?: unknown };
      };
    };

    const choice = parsed.choices?.[0];
    if (choice?.delta) {
      if (typeof choice.delta.content === 'string' && choice.delta.content.length > 0) {
        ctx.hasPublicOutput = true;
        if (responseTracker) {
          responseTracker.receivedOutputBytes += Buffer.byteLength(choice.delta.content, 'utf8');
        }
      }
      if (responseTracker) {
        for (const reasoningKey of ['reasoning_content', 'reasoning', 'thinking'] as const) {
          const val = choice.delta[reasoningKey];
          if (typeof val === 'string' && val.length > 0) {
            responseTracker.receivedOutputBytes += Buffer.byteLength(val, 'utf8');
          }
        }
      }
      if (Array.isArray(choice.delta.tool_calls) && choice.delta.tool_calls.length > 0) {
        ctx.hasPublicOutput = true;
        ctx.hasCommittedToolMutation = true;
        if (responseTracker) {
          for (const tc of choice.delta.tool_calls) {
            if (typeof tc?.function?.name === 'string' && tc.function.name.length > 0) {
              responseTracker.receivedOutputBytes += Buffer.byteLength(tc.function.name, 'utf8');
            }
            if (typeof tc?.function?.arguments === 'string' && tc.function.arguments.length > 0) {
              responseTracker.receivedOutputBytes += Buffer.byteLength(tc.function.arguments, 'utf8');
            }
          }
        }
      }
    }

    // Usage reports describe the whole response. Intermediate snapshots cannot be
    // summed or treated as final for an interrupted stream.
    const isFinal = Array.isArray(parsed.choices) &&
      (parsed.choices.length === 0 || typeof choice?.finish_reason === 'string');
    if (isFinal && parsed.usage && typeof parsed.usage === 'object') {
      const { prompt_tokens: inputTokens, completion_tokens: completionTokens } = parsed.usage;
      if (!isTokenCount(inputTokens, TUTOR_MAX_REQUEST_INPUT_TOKENS) ||
          !isTokenCount(completionTokens, TUTOR_MAX_COMPLETION_TOKENS)) return null;
      const cachedTokens = parsed.usage.prompt_tokens_details?.cached_tokens;
      return {
        inputTokens,
        completionTokens,
        cachedTokens: isTokenCount(cachedTokens, inputTokens) ? cachedTokens : 0,
      };
    }
  } catch {
    // Ignore non-JSON or partial SSE lines
  }
}

function wrapSseResponseWithObserver(
  response: Response,
  firstChunk: Uint8Array,
  reader: ReadableStreamDefaultReader<Uint8Array>,
  ctx: TutorTurnRuntimeContext,
  responseTracker?: TutorTurnRuntimeContext['usage']['responses'][number]
): Response {
  const decoder = new TextDecoder();
  let lineBuffer = '';
  let finalUsage: Required<AttemptTokenUsage> | null = null;
  let usageRecorded = false;

  const recordOnce = () => {
    if (usageRecorded || !finalUsage) return;
    usageRecorded = true;
    recordFinalResponseUsage(ctx, finalUsage, responseTracker);
  };
  const inspectLine = (line: string) => {
    if (/^data:\s*\[DONE\]\s*$/.test(line.trim())) {
      recordOnce();
      return;
    }
    const usage = observeSseJsonChunk(line, ctx, responseTracker);
    if (usage !== undefined) finalUsage = usage;
  };

  const inspectChunk = (chunk: Uint8Array) => {
    lineBuffer += decoder.decode(chunk, { stream: true });
    const lines = lineBuffer.split(/\r?\n/);
    lineBuffer = lines.pop() ?? '';
    for (const line of lines) {
      inspectLine(line);
    }
  };

  inspectChunk(firstChunk);
  let emittedFirst = false;

  const observedBody = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!emittedFirst) {
        emittedFirst = true;
        controller.enqueue(firstChunk);
        return;
      }
      try {
        const { done, value } = await reader.read();
        if (done) {
          if (lineBuffer.trim().length > 0) {
            inspectLine(lineBuffer);
            lineBuffer = '';
          }
          recordOnce();
          controller.close();
          return;
        }
        if (value) {
          inspectChunk(value);
          controller.enqueue(value);
        }
      } catch (err) {
        if (lineBuffer.trim().length > 0) {
          inspectLine(lineBuffer);
          lineBuffer = '';
        }
        recordOnce();
        if (ctx.deadlineExceeded) {
          ctx.lastErrorClass = 'upstream_timeout';
          ctx.streamFailure = { errorClass: 'upstream_timeout', httpStatus: 504 };
        } else {
          const cls = classifyPreOutputError(err);
          if (cls.errorClass !== 'client_cancelled') {
            ctx.lastErrorClass = cls.errorClass;
            ctx.streamFailure = {
              errorClass: cls.errorClass,
              httpStatus: cls.httpStatus ?? ctx.lastHttpStatus,
            };
          }
        }
        controller.error(err);
      }
    },
    async cancel(reason) {
      if (lineBuffer.trim().length > 0) {
        inspectLine(lineBuffer);
        lineBuffer = '';
      }
      recordOnce();
      await reader.cancel(reason).catch(() => {});
    },
  });

  return new Response(observedBody, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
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

const lithosGenericNestedErrorSchema = z.object({
  error: z.record(z.string(), z.unknown()),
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
  lithosGenericNestedErrorSchema,
  lithosFlatDetailErrorSchema,
  lithosFlatMessageErrorSchema,
  lithosFlatStringErrorSchema,
]);

export type LithosErrorPayload = z.infer<typeof lithosErrorSchema>;

function formatLithosError(data: LithosErrorPayload): string {
  if ('error' in data && data.error && typeof data.error === 'object' && !Array.isArray(data.error)) {
    const errObj = data.error as Record<string, unknown>;
    const codePart =
      typeof errObj.code === 'string' || typeof errObj.code === 'number'
        ? ` (${errObj.code})`
        : '';
    if (typeof errObj.message === 'string' && errObj.message.trim().length > 0) {
      return `${errObj.message}${codePart}`;
    }
    if (typeof errObj.title === 'string' && errObj.title.trim().length > 0) {
      return `${errObj.title}${codePart}`;
    }
    if (codePart) {
      return `Upstream error${codePart}`;
    }
    return JSON.stringify(errObj);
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

export function getLithosProviderOptions(turnKind: TutorTurnKind = 'lesson_chat') {
  return {
    lithosai: {
      reasoningEffort: resolveTutorReasoningEffort(turnKind),
    },
  } as const;
}

/**
 * Instantiates OpenAICompatibleChatLanguageModel directly (never createOpenAICompatible)
 * so LithosAI flat 400 error payloads, the tier and reasoning_effort of the turn kind (ADR-0009),
 * tool_choice="auto" body serialization, structured outputs, usage streaming, W3C
 * traceresponse capture, and bounded single pre-output retry (when invoked inside
 * `runWithTutorTurnContext`) work deterministically with zero caller overrides.
 */
export function createLithosChatModel(options?: {
  turnKind?: TutorTurnKind;
  /** Optional dynamic turn-kind resolver (still strictly bounded by server policy table). */
  getTurnKind?: () => TutorTurnKind;
  traceCapture?: LithosTraceCapture;
  /** Optional per-step completion token ceiling callback (never exceeds TUTOR_MAX_COMPLETION_TOKENS). */
  getStepMaxCompletionTokens?: () => number;
}): {
  model: OpenAICompatibleChatLanguageModel;
  /** Model and effort of the turn's first request. A handoff can change both later. */
  modelId: string;
  reasoningEffort: TutorReasoningEffort;
  traceCapture: LithosTraceCapture;
} {
  const getPolicy = () =>
    resolveTutorTurnPolicy(options?.getTurnKind?.() ?? options?.turnKind ?? 'lesson_chat');
  const initialPolicy = getPolicy();
  // The tier of the request being sent. A turn's requests run one after another.
  let requestTier = initialPolicy.tier;
  const testAdapter = getLithosAdapter();
  const baseUrl = (
    testAdapter?.baseUrl ||
    process.env.LITHOSAI_BASE_URL ||
    'https://api.lithosai.cloud/v1'
  ).replace(/\/+$/, '');
  const traceCapture = options?.traceCapture ?? createLithosTraceCapture();
  const transportFetch = testAdapter?.fetch ?? fetch;
  // Capture active turn limits context at model creation time so async stream callbacks keep it
  const boundTurnContext = getActiveTutorTurnContext();

  const customFetch: typeof fetch = async (input, init) => {
    const ctx = getActiveTutorTurnContext() ?? boundTurnContext;

    let activeResponseTracker: TutorTurnRuntimeContext['usage']['responses'][number] | undefined;

    const executeRawFetch = async (): Promise<Response> => {
      const t0 = performance.now();
      if (ctx) {
        ctx.currentAttemptDispatched = true;
        ctx.lastHttpStatus = null;
        ctx.firstProviderDispatchPerfMs ??= t0;
        ctx.usage.responsesWithoutFinalUsage += 1;
        activeResponseTracker = {
          tier: requestTier,
          estimatedInputTokens: estimateRequestBodyInputTokens(init?.body),
          receivedOutputBytes: 0,
          finalUsage: null,
        };
        ctx.usage.responses.push(activeResponseTracker);
      }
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
      if (ctx) {
        ctx.lastHttpStatus = response.status;
        ctx.usage.receivedSuccessfulResponse ||= response.ok;
        // A request that the provider refused used no tokens. Earlier ones in the turn stay booked.
        if (!response.ok) {
          ctx.usage.responses = ctx.usage.responses.filter((r) => r !== activeResponseTracker);
          ctx.usage.responsesWithoutFinalUsage -= 1;
        }
        if (traceHeader) ctx.lastTraceresponse = traceHeader;
      }
      return response;
    };

    // Direct calls outside `/api/tutor` runtime context preserve exact direct transport behavior
    if (!ctx) {
      return executeRawFetch();
    }

    ctx.providerAttempted = true;
    // Step 2+ in a multi-step tool loop runs AFTER tool execution -> NEVER auto-retry
    if (traceCapture.requestCount >= 1) {
      ctx.hasCommittedToolMutation = true;
    }

    const retryTestOverrides = getTutorRetryTestOverrides();

    try {
      const retryResult = await executeWithPreOutputRetry<Response>({
        execute: async () => {
          const response = await executeRawFetch();

          if (!response.ok) {
            if (response.status === 429 || (response.status >= 500 && response.status <= 599)) {
              const retryAfterMs = parseRetryAfterHeaderMs(response.headers.get('retry-after'));
              throw new RetryableHttpResponseError({
                status: response.status,
                retryAfterMs,
                response,
              });
            }
            // Non-retryable 4xx (validation/auth/WAF): classify and record pre-output failure
            // so `/api/tutor` degrades cleanly (503) and logs telemetry instead of 'stopped'.
            const nonRetryableClass = classifyPreOutputError({ status: response.status });
            ctx.lastErrorClass = nonRetryableClass.errorClass;
            ctx.streamFailure = {
              errorClass: nonRetryableClass.errorClass,
              httpStatus: response.status,
            };
            if (!ctx.hasPublicOutput) {
              ctx.providerFailure = {
                errorClass: nonRetryableClass.errorClass,
                httpStatus: response.status,
                retryAfterSeconds: null,
              };
            }
            return response;
          }

          if (response.headers.get('content-length') === '0' || !response.body) {
            throw new EmptyUpstreamResponseError();
          }

          const contentType = response.headers.get('content-type') ?? '';
          if (contentType.includes('text/event-stream')) {
            const reader = response.body.getReader();
            const first = await reader.read();
            if (first.done || !first.value || first.value.byteLength === 0) {
              reader.releaseLock();
              throw new EmptyUpstreamResponseError();
            }
            return wrapSseResponseWithObserver(
              response,
              first.value,
              reader,
              ctx,
              activeResponseTracker
            );
          }

          return response;
        },
        hasPublicOutput: () => ctx.hasPublicOutput,
        hasCommittedToolMutation: () => ctx.hasCommittedToolMutation,
        abortSignal: init?.signal ?? undefined,
        startedAtMs: ctx.startedAtMs,
        deadlineMs: ctx.deadlineMs,
        maxRetries: ctx.hasPublicOutput || ctx.hasCommittedToolMutation ? 0 : 1,
        baseBackoffMs: retryTestOverrides?.baseBackoffMs,
        maxBackoffMs: retryTestOverrides?.maxBackoffMs,
        minExecutionHeadroomMs: retryTestOverrides?.minExecutionHeadroomMs,
        reserveRetryBudget: ctx.reserveRetryBudget,
        sleep: ctx.sleep,
        random: ctx.random,
        onRetryScheduled: (info) => {
          // The prior reservation was released or retained when the new one was acquired.
          ctx.usage = {
            total: null,
            responsesWithoutFinalUsage: 0,
            receivedSuccessfulResponse: false,
            responses: [],
          };
          ctx.currentAttemptDispatched = false;
          ctx.lastHttpStatus = null;
          ctx.retriesAttempted += 1;
          ctx.lastRetryBackoffMs = info.backoffMs;
          ctx.lastErrorClass = info.errorClass;
        },
      });

      if (retryResult.lastErrorClass) {
        ctx.lastErrorClass = retryResult.lastErrorClass;
      }
      return retryResult.value;
    } catch (err) {
      if (ctx.deadlineExceeded) {
        ctx.lastErrorClass = 'upstream_timeout';
        ctx.streamFailure = { errorClass: 'upstream_timeout', httpStatus: 504 };
        if (!ctx.hasPublicOutput) {
          ctx.providerFailure = {
            errorClass: 'upstream_timeout',
            httpStatus: 504,
            retryAfterSeconds: 15,
          };
        }
      } else {
        const classification = classifyPreOutputError(err, {
          abortSignal: init?.signal ?? undefined,
        });
        ctx.lastErrorClass = classification.errorClass;
        if (classification.errorClass !== 'client_cancelled') {
          ctx.streamFailure = {
            errorClass: classification.errorClass,
            httpStatus: classification.httpStatus ?? ctx.lastHttpStatus,
          };
          if (!ctx.hasPublicOutput) {
            ctx.providerFailure = {
              errorClass: classification.errorClass,
              httpStatus: classification.httpStatus ?? ctx.lastHttpStatus,
              retryAfterSeconds:
                classification.retryAfterMs !== null
                  ? Math.max(1, Math.ceil(classification.retryAfterMs / 1000))
                  : null,
            };
          }
        }
      }
      if (err instanceof RetryableHttpResponseError && err.response) {
        return err.response;
      }
      throw err;
    }
  };

  const model = new OpenAICompatibleChatLanguageModel(initialPolicy.modelId, {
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
      delete next.reasoning_effort;
      delete next.thinking;
      delete next.modelVariant;
      delete next.variant;
      // The table alone decides the model and effort of every request (ADR-0009).
      const policy = getPolicy();
      requestTier = policy.tier;
      next.model = policy.modelId;
      next.reasoning_effort = policy.reasoningEffort;
      next.tool_choice = LITHOSAI_TOOL_CHOICE;
      if (options?.getStepMaxCompletionTokens) {
        const stepCap = Math.max(
          1,
          Math.min(TUTOR_MAX_COMPLETION_TOKENS, Math.floor(options.getStepMaxCompletionTokens()))
        );
        const requested =
          typeof next.max_tokens === 'number'
            ? next.max_tokens
            : typeof next.max_completion_tokens === 'number'
              ? next.max_completion_tokens
              : stepCap;
        const effectiveCap = Math.max(1, Math.min(requested, stepCap));
        next.max_tokens = effectiveCap;
        if ('max_completion_tokens' in next) {
          next.max_completion_tokens = effectiveCap;
        }
      }
      return next;
    },
  });

  // When invoked inside a TutorTurnRuntimeContext, `executeWithPreOutputRetry` in
  // `customFetch` is the sole retry authority (max 1 pre-output retry with atomic
  // spend reservation). Prevent AI SDK's default internal maxRetries=2 from issuing
  // hidden unbudgeted retries on top of exhausted/skipped pre-output failures.
  const originalDoStream = model.doStream.bind(model);
  model.doStream = async (callOptions) => {
    try {
      return await originalDoStream(callOptions);
    } catch (err) {
      const activeCtx = getActiveTutorTurnContext() ?? boundTurnContext;
      if (activeCtx && err instanceof Error && err.name !== 'AbortError') {
        const nonRetryable = new Error(err.message);
        nonRetryable.name = 'LithosUpstreamError';
        throw nonRetryable;
      }
      throw err;
    }
  };

  const originalDoGenerate = model.doGenerate.bind(model);
  model.doGenerate = async (callOptions) => {
    try {
      return await originalDoGenerate(callOptions);
    } catch (err) {
      const activeCtx = getActiveTutorTurnContext() ?? boundTurnContext;
      if (activeCtx && err instanceof Error && err.name !== 'AbortError') {
        const nonRetryable = new Error(err.message);
        nonRetryable.name = 'LithosUpstreamError';
        throw nonRetryable;
      }
      throw err;
    }
  };

  return {
    model,
    modelId: initialPolicy.modelId,
    reasoningEffort: initialPolicy.reasoningEffort,
    traceCapture,
  };
}
