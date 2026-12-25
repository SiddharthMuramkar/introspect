import { getServerClock } from '@/lib/testing/adapters';

export const DEFAULT_PRE_OUTPUT_DEADLINE_MS = 120_000 as const;
export const DEFAULT_MIN_EXECUTION_HEADROOM_MS = 5_000 as const;
export const DEFAULT_MAX_RETRY_BACKOFF_MS = 15_000 as const;
export const DEFAULT_BASE_RETRY_BACKOFF_MS = 400 as const;

export type RetryErrorClass =
  | 'transport_error'
  | 'upstream_timeout'
  | 'http_429'
  | 'http_5xx'
  | 'empty_response'
  | 'client_cancelled'
  | 'http_4xx_validation'
  | 'http_4xx_auth'
  | 'non_retryable_error';

export class EmptyUpstreamResponseError extends Error {
  readonly code = 'EMPTY_UPSTREAM_RESPONSE';

  constructor(message = 'Upstream provider returned an empty response before first public output') {
    super(message);
    this.name = 'EmptyUpstreamResponseError';
  }
}

export class RetryableHttpResponseError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;
  readonly response?: Response;

  constructor(params: {
    status: number;
    retryAfterMs: number | null;
    response?: Response;
    message?: string;
  }) {
    super(params.message ?? `Upstream HTTP ${params.status}`);
    this.name = 'RetryableHttpResponseError';
    this.status = params.status;
    this.retryAfterMs = params.retryAfterMs;
    this.response = params.response;
  }
}

export interface PreOutputErrorClassification {
  retryable: boolean;
  errorClass: RetryErrorClass;
  httpStatus: number | null;
  retryAfterMs: number | null;
}

/**
 * Parses an HTTP `Retry-After` header value (delta-seconds or HTTP-date) into ms.
 */
export function parseRetryAfterHeaderMs(
  headerValue: string | null | undefined,
  nowMs: number = getServerClock().nowMs()
): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.round(seconds * 1000);
    }
    return null;
  }

  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    return Math.max(0, parsedDateMs - nowMs);
  }
  return null;
}

function extractHeadersFromError(err: unknown): Headers | Record<string, string> | null {
  if (!err || typeof err !== 'object') return null;
  const rec = err as {
    headers?: unknown;
    responseHeaders?: unknown;
    response?: { headers?: unknown };
  };
  const candidate = rec.headers ?? rec.responseHeaders ?? rec.response?.headers;
  if (!candidate) return null;
  if (candidate instanceof Headers) return candidate;
  if (typeof candidate === 'object' && !Array.isArray(candidate)) {
    return candidate as Record<string, string>;
  }
  return null;
}

function readHeaderCaseInsensitive(
  headers: Headers | Record<string, string> | null,
  name: string
): string | null {
  if (!headers) return null;
  if (headers instanceof Headers) {
    return headers.get(name);
  }
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower && typeof v === 'string') {
      return v;
    }
  }
  return null;
}

function isAbortLikeError(err: unknown, abortSignal?: AbortSignal): boolean {
  if (abortSignal?.aborted) return true;
  if (!err || typeof err !== 'object') return false;
  const rec = err as { name?: unknown; code?: unknown; message?: unknown; cause?: unknown };
  if (rec.name === 'AbortError' || rec.code === 'ABORT_ERR' || rec.code === 'ERR_CANCELED') {
    return true;
  }
  if (rec.cause && rec.cause !== err && isAbortLikeError(rec.cause)) {
    return true;
  }
  return false;
}

function extractHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const rec = err as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
    cause?: unknown;
  };
  if (typeof rec.status === 'number' && Number.isInteger(rec.status)) return rec.status;
  if (typeof rec.statusCode === 'number' && Number.isInteger(rec.statusCode)) return rec.statusCode;
  if (
    rec.response &&
    typeof rec.response.status === 'number' &&
    Number.isInteger(rec.response.status)
  ) {
    return rec.response.status;
  }
  if (rec.cause && rec.cause !== err) {
    return extractHttpStatus(rec.cause);
  }
  return null;
}

function isTransientTransportError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object') {
    const rec = err as { code?: unknown; cause?: unknown; message?: unknown };
    const code = typeof rec.code === 'string' ? rec.code : '';
    if (
      /^(ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE|EAI_AGAIN|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT)$/i.test(
        code
      )
    ) {
      return true;
    }
    if (rec.cause && rec.cause !== err && isTransientTransportError(rec.cause)) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(ECONNRESET|ETIMEDOUT|ECONNREFUSED|EPIPE|EAI_AGAIN|ENOTFOUND)\b|fetch failed|socket hang up|network error|connection reset|other side closed/i.test(
    msg
  );
}

/**
 * Classifies an error encountered BEFORE first public output:
 * - Retryable: transient transport errors, HTTP 429, HTTP 5xx, or empty upstream response
 * - NEVER retryable: client cancellation (`AbortError`), 4xx validation/auth errors, unknown app errors
 */
export function classifyPreOutputError(
  err: unknown,
  options?: { abortSignal?: AbortSignal; nowMs?: number }
): PreOutputErrorClassification {
  const nowMs = options?.nowMs ?? getServerClock().nowMs();

  if (isAbortLikeError(err, options?.abortSignal)) {
    return {
      retryable: false,
      errorClass: 'client_cancelled',
      httpStatus: null,
      retryAfterMs: null,
    };
  }

  if (err instanceof EmptyUpstreamResponseError) {
    return {
      retryable: true,
      errorClass: 'empty_response',
      httpStatus: 200,
      retryAfterMs: null,
    };
  }

  const explicitRetryAfterMs =
    err instanceof RetryableHttpResponseError
      ? err.retryAfterMs
      : err && typeof err === 'object' && typeof (err as { retryAfterMs?: unknown }).retryAfterMs === 'number'
        ? (err as { retryAfterMs: number }).retryAfterMs
        : parseRetryAfterHeaderMs(
            readHeaderCaseInsensitive(extractHeadersFromError(err), 'retry-after'),
            nowMs
          );

  const status = extractHttpStatus(err);
  if (status !== null) {
    if (status === 429) {
      return {
        retryable: true,
        errorClass: 'http_429',
        httpStatus: 429,
        retryAfterMs: explicitRetryAfterMs,
      };
    }
    if (status >= 500 && status <= 599) {
      return {
        retryable: true,
        errorClass: 'http_5xx',
        httpStatus: status,
        retryAfterMs: explicitRetryAfterMs,
      };
    }
    if (status === 401 || status === 403) {
      return {
        retryable: false,
        errorClass: 'http_4xx_auth',
        httpStatus: status,
        retryAfterMs: null,
      };
    }
    if (status >= 400 && status <= 499) {
      return {
        retryable: false,
        errorClass: 'http_4xx_validation',
        httpStatus: status,
        retryAfterMs: null,
      };
    }
  }

  if (isTransientTransportError(err)) {
    return {
      retryable: true,
      errorClass: 'transport_error',
      httpStatus: null,
      retryAfterMs: null,
    };
  }

  return {
    retryable: false,
    errorClass: 'non_retryable_error',
    httpStatus: null,
    retryAfterMs: null,
  };
}

/**
 * Computes a bounded jittered backoff honoring `Retry-After`, strictly clamped so
 * `backoffMs + minExecutionHeadroomMs <= remainingDeadlineMs`.
 * Returns `null` if remaining deadline does not allow a safe retry attempt.
 */
export function computeBoundedRetryBackoffMs(params: {
  retryAfterMs: number | null;
  remainingDeadlineMs: number;
  minExecutionHeadroomMs?: number;
  maxBackoffMs?: number;
  baseBackoffMs?: number;
  random?: () => number;
}): number | null {
  const minHeadroom = Math.max(0, params.minExecutionHeadroomMs ?? DEFAULT_MIN_EXECUTION_HEADROOM_MS);
  const maxBackoff = Math.max(0, params.maxBackoffMs ?? DEFAULT_MAX_RETRY_BACKOFF_MS);
  const baseBackoff = Math.max(10, params.baseBackoffMs ?? DEFAULT_BASE_RETRY_BACKOFF_MS);
  const rand = Math.min(0.999999, Math.max(0, (params.random ?? Math.random)()));

  const maxAllowedByDeadline = params.remainingDeadlineMs - minHeadroom;
  if (maxAllowedByDeadline <= 0) {
    return null;
  }

  const ceiling = Math.min(maxBackoff, maxAllowedByDeadline);

  if (params.retryAfterMs !== null && Number.isFinite(params.retryAfterMs) && params.retryAfterMs >= 0) {
    // Honor Retry-After with small positive jitter (0..15%, capped at 250ms), strictly clamped to ceiling
    const jitter = Math.floor(rand * Math.min(250, Math.max(50, params.retryAfterMs * 0.15)));
    return Math.max(0, Math.min(Math.round(params.retryAfterMs) + jitter, ceiling));
  }

  // Bounded jittered backoff in [0.5 * base, 1.5 * base], clamped to ceiling
  const jittered = Math.round(baseBackoff * (0.5 + rand));
  return Math.max(0, Math.min(jittered, ceiling));
}

async function defaultAbortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (signal?.aborted) {
    throw new DOMException('Retry backoff aborted', 'AbortError');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Retry backoff aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface PreOutputRetryParams<T> {
  execute: (ctx: {
    attemptNumber: number;
    remainingDeadlineMs: number;
    signal?: AbortSignal;
  }) => Promise<T>;
  /** Optional predicate identifying an empty upstream response before first public output. */
  isEmptyResponse?: (result: T) => boolean;
  /** Must return true as soon as any public output has been streamed/emitted. */
  hasPublicOutput: () => boolean;
  /** Must return true once any tool mutation or committed side-effect has occurred. */
  hasCommittedToolMutation: () => boolean;
  abortSignal?: AbortSignal;
  /** Total application deadline in ms (default 120,000ms). */
  deadlineMs?: number;
  startedAtMs?: number;
  minExecutionHeadroomMs?: number;
  maxBackoffMs?: number;
  baseBackoffMs?: number;
  /** Hard-capped at 1 per spec (at most one pre-output retry). */
  maxRetries?: number;
  /** Called BEFORE executing attempt #2 to atomically reserve cash/tokens for the retry. */
  reserveRetryBudget?: (info: {
    attemptNumber: number;
    errorClass: RetryErrorClass;
    httpStatus: number | null;
    backoffMs: number;
    remainingDeadlineMs: number;
  }) => Promise<{ allowed: boolean; reason?: string; reservationId?: string }>;
  onRetryScheduled?: (info: {
    attemptNumber: number;
    backoffMs: number;
    errorClass: RetryErrorClass;
    httpStatus: number | null;
    retryAfterMs: number | null;
  }) => void;
  nowMs?: () => number;
  random?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface PreOutputRetryResult<T> {
  value: T;
  attempts: number;
  retriesAttempted: number;
  lastErrorClass: RetryErrorClass | null;
  retryBackoffMs: number | null;
}

/**
 * Executes an upstream provider call with AT MOST ONE bounded, jittered pre-output retry:
 * - Retries on transient transport error, HTTP 429, HTTP 5xx, or empty upstream response
 *   BEFORE any public output and BEFORE any committed tool mutation.
 * - Honors bounded `Retry-After` clamped so backoff + execution headroom fits in remaining deadline.
 * - Atomically reserves retry budget via `reserveRetryBudget` BEFORE issuing attempt #2.
 * - NEVER retries after public output, client cancellation, 4xx validation/auth errors,
 *   committed tool mutations, insufficient deadline headroom, or budget exhaustion.
 */
export async function executeWithPreOutputRetry<T>(
  params: PreOutputRetryParams<T>
): Promise<PreOutputRetryResult<T>> {
  const nowFn = params.nowMs ?? (() => getServerClock().nowMs());
  const startedAtMs = params.startedAtMs ?? nowFn();
  const deadlineMs = params.deadlineMs ?? DEFAULT_PRE_OUTPUT_DEADLINE_MS;
  const effectiveMaxRetries = Math.min(1, Math.max(0, Math.floor(params.maxRetries ?? 1)));
  const sleepFn = params.sleep ?? defaultAbortableSleep;

  let attempts = 0;
  let retriesAttempted = 0;
  let lastErrorClass: RetryErrorClass | null = null;
  let retryBackoffMs: number | null = null;

  while (true) {
    attempts += 1;
    const remainingBeforeAttempt = Math.max(0, startedAtMs + deadlineMs - nowFn());

    let attemptError: unknown = null;
    let hasAttemptError = false;
    let emptyValue: T | undefined;
    let gotEmptyValue = false;

    try {
      const value = await params.execute({
        attemptNumber: attempts,
        remainingDeadlineMs: remainingBeforeAttempt,
        signal: params.abortSignal,
      });

      if (params.isEmptyResponse && params.isEmptyResponse(value)) {
        gotEmptyValue = true;
        emptyValue = value;
        attemptError = new EmptyUpstreamResponseError();
        hasAttemptError = true;
      } else {
        return {
          value,
          attempts,
          retriesAttempted,
          lastErrorClass,
          retryBackoffMs,
        };
      }
    } catch (err) {
      attemptError = err;
      hasAttemptError = true;
    }

    if (!hasAttemptError) {
      throw new Error('Unexpected retry loop state');
    }

    const classification = classifyPreOutputError(attemptError, {
      abortSignal: params.abortSignal,
      nowMs: nowFn(),
    });
    lastErrorClass = classification.errorClass;

    const canRetry =
      retriesAttempted < effectiveMaxRetries &&
      classification.retryable &&
      !params.abortSignal?.aborted &&
      !params.hasPublicOutput() &&
      !params.hasCommittedToolMutation();

    if (!canRetry) {
      if (gotEmptyValue) {
        return {
          value: emptyValue as T,
          attempts,
          retriesAttempted,
          lastErrorClass,
          retryBackoffMs,
        };
      }
      throw attemptError;
    }

    const remainingNowMs = startedAtMs + deadlineMs - nowFn();
    const backoffMs = computeBoundedRetryBackoffMs({
      retryAfterMs: classification.retryAfterMs,
      remainingDeadlineMs: remainingNowMs,
      minExecutionHeadroomMs: params.minExecutionHeadroomMs,
      maxBackoffMs: params.maxBackoffMs,
      baseBackoffMs: params.baseBackoffMs,
      random: params.random,
    });

    if (backoffMs === null) {
      if (gotEmptyValue) {
        return {
          value: emptyValue as T,
          attempts,
          retriesAttempted,
          lastErrorClass,
          retryBackoffMs,
        };
      }
      throw attemptError;
    }

    if (params.reserveRetryBudget) {
      const budget = await params.reserveRetryBudget({
        attemptNumber: attempts + 1,
        errorClass: classification.errorClass,
        httpStatus: classification.httpStatus,
        backoffMs,
        remainingDeadlineMs: remainingNowMs - backoffMs,
      });
      if (!budget.allowed) {
        if (gotEmptyValue) {
          return {
            value: emptyValue as T,
            attempts,
            retriesAttempted,
            lastErrorClass,
            retryBackoffMs,
          };
        }
        throw attemptError;
      }
    }

    retriesAttempted += 1;
    retryBackoffMs = backoffMs;
    params.onRetryScheduled?.({
      attemptNumber: attempts + 1,
      backoffMs,
      errorClass: classification.errorClass,
      httpStatus: classification.httpStatus,
      retryAfterMs: classification.retryAfterMs,
    });

    await sleepFn(backoffMs, params.abortSignal);

    // Final safety check right after backoff sleep before issuing retry attempt
    if (
      params.abortSignal?.aborted ||
      params.hasPublicOutput() ||
      params.hasCommittedToolMutation()
    ) {
      throw attemptError;
    }
  }
}
