import crypto from 'node:crypto';
import {
  isForbiddenSecretKey,
  normalizeFieldKey,
  scrubSecretText,
} from '@/lib/a2ui/redaction';

export const TELEMETRY_RETENTION_DAYS = 30 as const;
export const TELEMETRY_RETENTION_MS = TELEMETRY_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/**
 * Normalized forbidden field names that MUST NEVER appear in operational telemetry
 * or operational alert metadata (covers prompts, raw reasoning, tool payloads,
 * credentials, answer keys, rationales, and PII).
 */
const FORBIDDEN_TELEMETRY_NORMALIZED_KEYS = new Set<string>([
  'prompt',
  'prompts',
  'systemprompt',
  'userprompt',
  'messages',
  'message',
  'messagetext',
  'content',
  'body',
  'reasoning',
  'reasoningcontent',
  'thinking',
  'toolpayload',
  'toolpayloads',
  'toolinput',
  'tooloutput',
  'toolargs',
  'arguments',
  'answerkey',
  'correctoptionid',
  'correctoptionids',
  'rationale',
  'rationales',
  'peroptionrationales',
  'explanationsummary',
  'serversecrets',
  'itemkeys',
  'email',
  'useremail',
  'learneremail',
  'workosuserid',
  'rawlearnerid',
  'token',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'sessiontoken',
  'apikey',
  'secret',
  'password',
  'authorization',
  'cookie',
  'setcookie',
  'bearer',
  'jwt',
  'ssn',
  'phone',
  'ipaddress',
  'clientip',
]);

/**
 * Credential, JWT, database URL, email, and WorkOS user ID patterns scrubbed from
 * any string that could enter operational telemetry or alert metadata.
 */
const CREDENTIAL_AND_PII_PATTERNS: ReadonlyArray<RegExp> = [
  /Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /\b(?:sk|pk|pcsk|lithos|wk|wos)_[A-Za-z0-9_-]{8,}\b/gi,
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /postgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@[^\s"'`]+/gi,
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  /\buser_[0-9A-Za-z]{10,}\b/g,
  /(?:wos-session|introspect-guest-session|introspect_test_session|introspect_assessment_outage)=[^\s;,"']+/gi,
  /(?:\\?["']|\b)(?:api[_-]?key|password|secret|authorization|cookie|token)(?:\\?["'])?\s*[:=]\s*(?:\\?"(?:[^"\\]|\\.)*\\?"|'(?:[^'\\]|\\.)*'|[^\s,;}\]]+)/gi,
];

const PSEUDONYM_PREFIX = 'pl_';
const PSEUDONYM_PATTERN = /^pl_[a-f0-9]{32}$/;

const SAFE_ERROR_CLASS_RE = /^[a-z][a-z0-9_.-]{1,47}$/i;
const SAFE_ERROR_CODE_RE = /^[a-z0-9][a-z0-9_.-]{1,31}$/i;
const DISALLOWED_TOKEN_PREFIX_RE = /^(?:user|sk|pk|pcsk|lithos|wk|wos|pl|req|trace|sess|turn|sres)_/i;
const W3C_TRACEPARENT_RE = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/i;
const SAFE_TRACE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

function isTelemetryTestFallbackAllowed(): boolean {
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL_ENV === 'production' ||
    process.env.VERCEL_ENV === 'preview'
  ) {
    return false;
  }
  return process.env.NODE_ENV === 'test' || process.env.INTROSPECT_TEST_ADAPTERS === '1';
}

function matchesCredentialOrPiiPattern(value: string): boolean {
  for (const pattern of CREDENTIAL_AND_PII_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(value)) return true;
  }
  return false;
}

function isOpaqueHighEntropyToken(value: string): boolean {
  if (DISALLOWED_TOKEN_PREFIX_RE.test(value)) return true;
  const segments = value.split(/[_.-]+/).filter(Boolean);
  for (const seg of segments) {
    const hasLower = /[a-z]/.test(seg);
    const hasUpper = /[A-Z]/.test(seg);
    const hasDigit = /\d/.test(seg);
    if (seg.length >= 16 && hasLower && hasUpper && hasDigit) return true;
    if (seg.length >= 24 && (hasDigit || (hasLower && hasUpper))) return true;
  }
  if (segments.length === 1 && value.length >= 20) return true;
  return false;
}

function isSafeLowCardinalityErrorClass(value: string): boolean {
  if (!SAFE_ERROR_CLASS_RE.test(value)) return false;
  if (value.includes('@')) return false;
  if (matchesCredentialOrPiiPattern(value)) return false;
  if (isOpaqueHighEntropyToken(value)) return false;
  return true;
}

/**
 * Validates and sanitizes an incoming trace identifier (`x-trace-id` / `traceparent`),
 * accepting ONLY strict W3C `traceparent` or safe ASCII tokens `[A-Za-z0-9_-]{8,64}`
 * without credential/PII prefixes; falls back to a server-generated `trace_<uuid>`.
 */
export function sanitizeTraceId(raw: string | null | undefined): string {
  const candidate = typeof raw === 'string' ? raw.trim() : '';
  if (candidate) {
    if (W3C_TRACEPARENT_RE.test(candidate)) {
      return candidate.toLowerCase();
    }
    if (
      SAFE_TRACE_ID_RE.test(candidate) &&
      !matchesCredentialOrPiiPattern(candidate) &&
      !/^(?:user|sk|pk|pcsk|lithos|wk|wos)_/i.test(candidate)
    ) {
      return candidate;
    }
  }
  return `trace_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
}

export function sanitizeIncomingTraceId(request: Request): string {
  const raw =
    request.headers.get('x-trace-id')?.trim() ||
    request.headers.get('traceparent')?.trim() ||
    '';
  return sanitizeTraceId(raw);
}

export function isForbiddenTelemetryKey(key: string): boolean {
  const normalized = normalizeFieldKey(key);
  return (
    FORBIDDEN_TELEMETRY_NORMALIZED_KEYS.has(normalized) ||
    isForbiddenSecretKey(key)
  );
}

/**
 * Produces a deterministic HMAC-SHA-256 pseudonymous identifier (`pl_<32 hex>`).
 * Never stores raw email addresses, WorkOS IDs, or raw learner UUIDs directly.
 */
export function pseudonymizeLearnerId(rawIdentifier: string, salt?: string): string {
  const trimmed = rawIdentifier.trim();
  if (!trimmed) {
    return `${PSEUDONYM_PREFIX}${'0'.repeat(32)}`;
  }
  if (PSEUDONYM_PATTERN.test(trimmed)) {
    return trimmed;
  }
  const configuredSalt = [
    salt,
    process.env.TELEMETRY_PSEUDONYM_SALT,
    process.env.WORKOS_COOKIE_PASSWORD,
  ].find((candidate): candidate is string => typeof candidate === 'string' && candidate.trim().length > 0);

  let secret: string;
  if (configuredSalt) {
    secret = configuredSalt.trim();
  } else if (isTelemetryTestFallbackAllowed()) {
    secret = 'introspect-telemetry-pseudonym-salt-v1';
  } else {
    throw new Error(
      'TELEMETRY_PSEUDONYM_SALT or WORKOS_COOKIE_PASSWORD must be configured to pseudonymize telemetry identifiers'
    );
  }
  const digest = crypto
    .createHmac('sha256', secret)
    .update(trimmed, 'utf8')
    .digest('hex')
    .slice(0, 32);
  return `${PSEUDONYM_PREFIX}${digest}`;
}

/**
 * Scrubs credential patterns, JWTs, DB URLs, emails, WorkOS user IDs, and
 * answer-key/rationale echoes from arbitrary text.
 */
export function scrubTelemetryString(input: string): string {
  if (!input) return input;
  let cleaned = scrubSecretText(input);
  for (const pattern of CREDENTIAL_AND_PII_PATTERNS) {
    cleaned = cleaned.replace(pattern, '[redacted]');
  }
  return cleaned;
}

/**
 * Normalizes an error object or string into a low-cardinality, redacted error class
 * identifier. Never persists raw error messages, prompts, SQL params, or secrets.
 */
export function normalizeRedactedErrorClass(err: unknown): string | null {
  if (err === null || err === undefined) return null;

  if (typeof err === 'string') {
    const trimmed = err.trim();
    if (!trimmed) return null;
    if (isSafeLowCardinalityErrorClass(trimmed)) {
      return trimmed.toLowerCase();
    }
    return classifyRawMessageToErrorClass(trimmed);
  }

  if (typeof err === 'object') {
    const rec = err as {
      errorClass?: unknown;
      code?: unknown;
      status?: unknown;
      statusCode?: unknown;
      name?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (typeof rec.errorClass === 'string' && isSafeLowCardinalityErrorClass(rec.errorClass.trim())) {
      return rec.errorClass.trim().toLowerCase();
    }
    const status =
      typeof rec.status === 'number'
        ? rec.status
        : typeof rec.statusCode === 'number'
          ? rec.statusCode
          : null;
    if (status === 429) return 'http_429';
    if (status !== null && status >= 500 && status <= 599) return `http_${status}`;
    if (status !== null && status >= 400 && status <= 499) return `http_${status}`;

    const code =
      typeof rec.code === 'string'
        ? rec.code.trim()
        : rec.cause && typeof rec.cause === 'object' && typeof (rec.cause as { code?: unknown }).code === 'string'
          ? String((rec.cause as { code: string }).code).trim()
          : null;
    if (
      code &&
      SAFE_ERROR_CODE_RE.test(code) &&
      !matchesCredentialOrPiiPattern(code) &&
      !isOpaqueHighEntropyToken(code)
    ) {
      return `err_${code.toLowerCase()}`;
    }

    if (rec.name === 'AbortError') return 'client_cancelled';

    if (typeof rec.message === 'string') {
      return classifyRawMessageToErrorClass(rec.message);
    }
  }

  return 'unknown_error';
}

function classifyRawMessageToErrorClass(message: string): string {
  const lower = message.toLowerCase();
  if (/abort|cancel/.test(lower)) return 'client_cancelled';
  if (/\b429\b|rate[- ]?limit|too many requests/.test(lower)) return 'http_429';
  if (/\b503\b|service unavailable/.test(lower)) return 'http_503';
  if (/\b502\b|bad gateway/.test(lower)) return 'http_502';
  if (/\b504\b|gateway timeout/.test(lower)) return 'http_504';
  if (/\b500\b|internal server error/.test(lower)) return 'http_500';
  if (/econnreset|socket hang up/.test(lower)) return 'transport_econnreset';
  if (/etimedout|timeout/.test(lower)) return 'transport_timeout';
  if (/econnrefused/.test(lower)) return 'transport_econnrefused';
  if (/fetch failed|network/.test(lower)) return 'transport_network_error';
  if (/empty/.test(lower)) return 'empty_response';
  if (/quota|spend|cap/.test(lower)) return 'quota_or_spend_limit';
  if (/pinecone/.test(lower)) return 'pinecone_error';
  if (/neon|postgres|database|connection terminated/.test(lower)) return 'neon_error';
  if (/workos|jwks|auth/.test(lower)) return 'workos_error';
  if (/validat|schema|invalid/.test(lower)) return 'validation_error';
  return 'runtime_error';
}

/**
 * Recursively strips all forbidden telemetry/secret/PII keys and scrubs
 * credential/PII patterns from all string values (used for `operational_alerts.metadata_json`).
 */
export function sanitizeAlertMetadata(
  input: Record<string, unknown> | null | undefined
): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return {};
  }

  const walk = (node: unknown, depth: number): unknown => {
    if (depth > 6) return '[truncated]';
    if (node === null || node === undefined) return null;
    if (typeof node === 'number' || typeof node === 'boolean') return node;
    if (typeof node === 'string') {
      return scrubTelemetryString(node).slice(0, 500);
    }
    if (node instanceof Date) return node.toISOString();
    if (Array.isArray(node)) {
      return node.slice(0, 25).map((item) => walk(item, depth + 1));
    }
    if (typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        if (isForbiddenTelemetryKey(k)) continue;
        out[k] = walk(v, depth + 1);
      }
      return out;
    }
    return null;
  };

  return walk(input, 0) as Record<string, unknown>;
}

/**
 * Finds the first forbidden telemetry key path anywhere inside `value`, or `null` if clean.
 */
export function findForbiddenTelemetryKeyPath(value: unknown): string | null {
  const walk = (node: unknown, path: string): string | null => {
    if (!node || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const hit = walk(node[i], `${path}[${i}]`);
        if (hit) return hit;
      }
      return null;
    }
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      const next = `${path}.${k}`;
      if (isForbiddenTelemetryKey(k)) return next;
      const hit = walk(v, next);
      if (hit) return hit;
    }
    return null;
  };
  return walk(value, '$');
}

/**
 * Defense-in-depth assertion verifying that a serialized telemetry record or alert
 * metadata contains ZERO forbidden keys, ZERO credentials, and ZERO emails/WorkOS IDs.
 */
export function assertTelemetryStrictlyRedacted(
  value: unknown,
  contextLabel = 'operational_telemetry'
): void {
  const keyHit = findForbiddenTelemetryKeyPath(value);
  if (keyHit) {
    throw new Error(
      `Redaction violation in ${contextLabel}: forbidden key detected at ${keyHit}`
    );
  }
  const serialized = JSON.stringify(value);
  for (const pattern of CREDENTIAL_AND_PII_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(serialized)) {
      throw new Error(
        `Redaction violation in ${contextLabel}: credential or PII pattern detected`
      );
    }
  }
}

export interface OperationalTelemetryInput {
  requestId: string;
  traceId: string;
  /** Raw learnerId (UUID) or pre-pseudonymized `pl_...` ID — always pseudonymized before storage. */
  learnerId?: string | null;
  pseudonymousLearnerId?: string | null;
  mode: string;
  provider: string;
  providerStatus: string;
  httpStatus?: number | null;
  ttftMs?: number | null;
  latencyMs: number;
  inputTokens?: number | null;
  completionTokens?: number | null;
  cachedTokens?: number | null;
  costMicrousd?: number | null;
  redactedErrorClass?: unknown;
  retryCount?: number;
  lockOutcome?: string | null;
  /** Allow callers/tests to pass extra arbitrary keys; they are strictly stripped or rejected. */
  [extra: string]: unknown;
}

export interface SanitizedOperationalTelemetryRecord {
  requestId: string;
  traceId: string;
  pseudonymousLearnerId: string;
  mode: string;
  provider: string;
  providerStatus: string;
  httpStatus: number | null;
  ttftMs: number | null;
  latencyMs: number;
  inputTokens: number | null;
  completionTokens: number | null;
  cachedTokens: number | null;
  costMicrousd: number | null;
  redactedErrorClass: string | null;
  retryCount: number;
  lockOutcome: string | null;
  createdAt: Date;
  expiresAt: Date;
}

function toSafeTokenOrNull(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

function toSafeLabel(val: unknown, fallback: string, maxLen = 64): string {
  if (typeof val !== 'string') return fallback;
  const scrubbed = scrubTelemetryString(val).trim();
  if (!scrubbed) return fallback;
  return scrubbed.slice(0, maxLen);
}

/**
 * Produces a strictly allowlisted 30-day operational telemetry record.
 * Every non-allowlisted / forbidden key (prompts, messages, reasoning, tool payloads,
 * answer keys, rationales, credentials, PII) is dropped, or rejected when
 * `strictRejectForbiddenKeys: true`.
 */
export function sanitizeOperationalTelemetryInput(
  input: OperationalTelemetryInput,
  options?: {
    now?: Date;
    pseudonymSalt?: string;
    strictRejectForbiddenKeys?: boolean;
  }
): SanitizedOperationalTelemetryRecord {
  if (options?.strictRejectForbiddenKeys) {
    const forbiddenHit = findForbiddenTelemetryKeyPath(input);
    if (forbiddenHit) {
      throw new Error(
        `Rejected forbidden telemetry field at ${forbiddenHit}: operational telemetry must never include prompts, reasoning, tool payloads, credentials, answer keys, or PII.`
      );
    }
  }

  const now = options?.now ?? new Date();
  const expiresAt = new Date(now.getTime() + TELEMETRY_RETENTION_MS);

  const rawLearnerRef =
    (typeof input.pseudonymousLearnerId === 'string' && input.pseudonymousLearnerId.trim()) ||
    (typeof input.learnerId === 'string' && input.learnerId.trim()) ||
    'anonymous';

  const pseudonymousLearnerId = pseudonymizeLearnerId(rawLearnerRef, options?.pseudonymSalt);

  const rawHttp =
    input.httpStatus === null || input.httpStatus === undefined ? null : Number(input.httpStatus);
  const httpStatus =
    rawHttp !== null && Number.isInteger(rawHttp) && rawHttp >= 100 && rawHttp <= 599
      ? rawHttp
      : null;

  const latencyMs = Number.isFinite(input.latencyMs)
    ? Math.max(0, Math.round(input.latencyMs))
    : 0;

  const rawTtft =
    input.ttftMs === null || input.ttftMs === undefined ? null : Number(input.ttftMs);
  const ttftMs =
    rawTtft !== null && Number.isFinite(rawTtft) && rawTtft >= 0
      ? Math.round(rawTtft)
      : null;

  const retryCount =
    typeof input.retryCount === 'number' && Number.isFinite(input.retryCount)
      ? Math.max(0, Math.floor(input.retryCount))
      : 0;

  const lockOutcome =
    typeof input.lockOutcome === 'string' && input.lockOutcome.trim().length > 0
      ? toSafeLabel(input.lockOutcome, 'none', 64)
      : null;

  const sanitized: SanitizedOperationalTelemetryRecord = {
    requestId: toSafeLabel(input.requestId, 'req_unknown', 120),
    traceId: toSafeLabel(input.traceId, 'trace_unknown', 128),
    pseudonymousLearnerId,
    mode: toSafeLabel(input.mode, 'lesson', 32),
    provider: toSafeLabel(input.provider, 'unknown', 48),
    providerStatus: toSafeLabel(input.providerStatus, 'unknown', 48),
    httpStatus,
    ttftMs,
    latencyMs,
    inputTokens: toSafeTokenOrNull(input.inputTokens),
    completionTokens: toSafeTokenOrNull(input.completionTokens),
    cachedTokens: toSafeTokenOrNull(input.cachedTokens),
    costMicrousd: toSafeTokenOrNull(input.costMicrousd),
    redactedErrorClass: normalizeRedactedErrorClass(input.redactedErrorClass),
    retryCount,
    lockOutcome,
    createdAt: now,
    expiresAt,
  };

  assertTelemetryStrictlyRedacted(sanitized, 'sanitizeOperationalTelemetryInput');
  return sanitized;
}
