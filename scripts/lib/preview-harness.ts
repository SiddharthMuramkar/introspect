import fs from 'node:fs';
import path from 'node:path';
import type { UIMessage } from 'ai';
import {
  findForbiddenSecretKeyPath,
  isAlwaysForbiddenSecretKey,
  scrubSecretText,
} from '../../src/lib/a2ui/redaction';
import { validateA2uiMessages } from '../../src/lib/a2ui/server-compiler';
import { isValidUax31Identifier } from '../../src/lib/a2ui/ccaf-catalog-shared';
import {
  LITHOSAI_TOOL_CHOICE,
  type TutorTurnKind,
} from '../../src/lib/ai/lithosai';
import type {
  CitationRecord,
  DataA2uiPayload,
  DataCitationPayload,
  DataTelemetryPayload,
  DataTurnStatusPayload,
  DataWidgetFallbackPayload,
  PersistedSurfaceDTO,
  RpcRequest,
  RpcResponse,
  SessionStateResponse,
  SurfaceStatePatchRequest,
  SurfaceStatePatchResponse,
  TutorRequestBody,
  RpcFn,
  WidgetKind,
} from '../../src/lib/contracts';
import { auditTutorProseCitations } from '../../src/lib/lesson/citations';
import {
  DEFAULT_TUTOR_QUOTA_CONFIG,
  type QuotaRejectionReason,
} from '../../src/lib/limits/quotas';
import { isApprovedCitationUrl } from '../../src/lib/pinecone/corpus-manifest';
import { getExamRegistryEntry, type ExamCode } from '../../src/lib/content/exam-registry';
import { parseExamOption } from './exam-cli';
import { settingsThatFit, tierOfModel } from './tutor-policy';

// ============================================================================
// 1. Secret Scrubbing & Environment Loading (NEVER Leak Tokens / Secrets)
// ============================================================================

const SECRET_ENV_KEYS = [
  'WORKOS_API_KEY',
  'WORKOS_COOKIE_PASSWORD',
  'PREVIEW_PRIMARY_AUTH_HEADER',
  'PREVIEW_SECONDARY_AUTH_HEADER',
  'PREVIEW_PRIMARY_BEARER_TOKEN',
  'PREVIEW_SECONDARY_BEARER_TOKEN',
  'PREVIEW_PRIMARY_PASSWORD',
  'PREVIEW_SECONDARY_PASSWORD',
  'TEST_LEARNER_PASSWORD',
  'VERCEL_PROTECTION_BYPASS',
  'DATABASE_URL',
  'DATABASE_URL_UNPOOLED',
  'PINECONE_API_KEY',
  'LITHOSAI_API_KEY',
  'LITHOS_API_KEY',
  'OPENAI_API_KEY',
] as const;

const JWT_TOKEN_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}\b/g;
const BEARER_HEADER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const COOKIE_SECRET_RE = /\b(wos-session|session|__Secure-[A-Za-z0-9_-]+)=[^;\s"'<>]{6,}/gi;
const POSTGRES_DSN_RE = /\bpostgres(?:ql)?:\/\/[^\s"'<>]+/gi;
const API_KEY_TOKEN_RE = /\b(?:sk|pk|pcsk|lithos|wos|secret)_[A-Za-z0-9_-]{8,}\b/gi;

export class SecretScrubber {
  private readonly secrets = new Set<string>();

  constructor(initialSecrets: readonly string[] = []) {
    for (const key of SECRET_ENV_KEYS) {
      const val = process.env[key];
      if (val) this.register(val);
    }
    for (const s of initialSecrets) {
      this.register(s);
    }
  }

  register(raw: string | null | undefined): void {
    if (!raw) return;
    const trimmed = raw.trim();
    if (trimmed.length >= 6) {
      this.secrets.add(trimmed);
    }
    // Also register sub-parts like token after "Bearer " or cookie values after "="
    const bearerMatch = trimmed.match(/Bearer\s+([^\s]+)/i);
    if (bearerMatch?.[1] && bearerMatch[1].length >= 6) {
      this.secrets.add(bearerMatch[1]);
    }
    const colonIdx = trimmed.indexOf(':');
    if (colonIdx > 0) {
      const afterColon = trimmed.slice(colonIdx + 1).trim();
      if (afterColon.length >= 6) this.secrets.add(afterColon);
    }
    for (const part of trimmed.split(';')) {
      const eq = part.indexOf('=');
      if (eq > 0) {
        const cookieVal = part.slice(eq + 1).trim();
        if (cookieVal.length >= 6) this.secrets.add(cookieVal);
      }
    }
  }

  scrub(input: string): string {
    if (!input) return input;
    let out = input;
    for (const secret of this.secrets) {
      if (secret.length >= 6 && out.includes(secret)) {
        out = out.split(secret).join('[REDACTED]');
      }
    }
    out = out
      .replace(BEARER_HEADER_RE, 'Bearer [REDACTED]')
      .replace(JWT_TOKEN_RE, '[REDACTED_JWT]')
      .replace(COOKIE_SECRET_RE, '$1=[REDACTED]')
      .replace(POSTGRES_DSN_RE, 'postgresql://[REDACTED]')
      .replace(API_KEY_TOKEN_RE, '[REDACTED_KEY]');
    out = scrubSecretText(out);
    return out;
  }

  scrubUnknown<T>(value: T): T {
    const walk = (node: unknown): unknown => {
      if (node === null || node === undefined) return node;
      if (typeof node === 'string') return this.scrub(node);
      if (typeof node !== 'object') return node;
      if (Array.isArray(node)) return node.map((item) => walk(item));
      const obj = node as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(obj)) {
        if (/^(authorization|cookie|set-cookie|x-vercel-protection-bypass|access_token|refresh_token|password)$/i.test(k)) {
          out[k] = '[REDACTED]';
          continue;
        }
        out[k] = walk(v);
      }
      return out;
    };
    return walk(value) as T;
  }
}

export function loadDotEnvDefaults(cwd: string = process.cwd()): void {
  const envPath = path.resolve(cwd, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eq = withoutExport.indexOf('=');
    if (eq === -1) continue;
    const key = withoutExport.slice(0, eq).trim();
    if (process.env[key] !== undefined) continue;
    let val = withoutExport.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    process.env[key] = val;
  }
}

export function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

export function isLoopbackPreviewUrl(baseUrl: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname);
}

export class TutorStartPacer {
  private readonly starts: number[] = [];

  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly sleep: (ms: number) => Promise<void> = sleepMs
  ) {}

  async waitForStart(): Promise<void> {
    const { maxStartsPerMinute, startsWindowMs } = DEFAULT_TUTOR_QUOTA_CONFIG;
    // WorkOS and network delay can shift server admission relative to the local send.
    const windowMs = startsWindowMs + 3_000;
    while (true) {
      const now = this.now();
      while (this.starts.length > 0 && now - this.starts[0] >= windowMs) {
        this.starts.shift();
      }
      if (this.starts.length < maxStartsPerMinute) {
        this.starts.push(now);
        return;
      }
      await this.sleep(this.starts[0] + windowMs - now);
    }
  }
}

// ============================================================================
// 2. Real WorkOS Auth Provider (Bearer JWT, Signed Cookie, or Token Exchange)
// ============================================================================

export interface WorkOsPasswordCredentials {
  clientId: string;
  clientSecret: string;
  email: string;
  password: string;
}

export interface AuthProvider {
  readonly label: string;
  getAuthHeaders(forceRefresh?: boolean): Promise<Record<string, string>>;
}

export function parseAuthHeaderSpec(
  rawHeader: string,
  scrubber: SecretScrubber
): Record<string, string> {
  const trimmed = rawHeader.trim();
  if (!trimmed) {
    throw new Error('Auth header value is empty.');
  }
  scrubber.register(trimmed);

  const colonIdx = trimmed.indexOf(':');
  if (colonIdx > 0) {
    const name = trimmed.slice(0, colonIdx).trim().toLowerCase();
    const val = trimmed.slice(colonIdx + 1).trim();
    if ((name === 'authorization' || name === 'cookie') && val.length > 0) {
      scrubber.register(val);
      return { [name]: val };
    }
  }

  if (/^Bearer\s+/i.test(trimmed)) {
    return { authorization: trimmed };
  }
  if (trimmed.includes('=') && !trimmed.startsWith('eyJ')) {
    return { cookie: trimmed };
  }
  return { authorization: `Bearer ${trimmed}` };
}

class StaticHeaderAuthProvider implements AuthProvider {
  private readonly headers: Record<string, string>;

  constructor(
    public readonly label: string,
    rawHeader: string,
    scrubber: SecretScrubber
  ) {
    this.headers = parseAuthHeaderSpec(rawHeader, scrubber);
  }

  async getAuthHeaders(): Promise<Record<string, string>> {
    return { ...this.headers };
  }
}

function decodeJwtExpMs(token: string): number | null {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as {
      exp?: number;
    };
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

class WorkOsTokenExchangeAuthProvider implements AuthProvider {
  private state: { accessToken: string; refreshToken?: string; expiresAtMs: number } | null = null;
  private inflight: Promise<string> | null = null;

  constructor(
    public readonly label: string,
    private readonly creds: WorkOsPasswordCredentials,
    private readonly scrubber: SecretScrubber
  ) {
    scrubber.register(creds.clientSecret);
    scrubber.register(creds.password);
  }

  async getAuthHeaders(forceRefresh = false): Promise<Record<string, string>> {
    const token = await this.getAccessToken(forceRefresh);
    return { authorization: `Bearer ${token}` };
  }

  private async getAccessToken(forceRefresh: boolean): Promise<string> {
    if (!forceRefresh && this.state && Date.now() < this.state.expiresAtMs - 60_000) {
      return this.state.accessToken;
    }
    if (this.inflight) return this.inflight;
    this.inflight = this.authenticate(forceRefresh).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async authenticate(forceRefresh: boolean): Promise<string> {
    if (!forceRefresh && this.state?.refreshToken) {
      try {
        const refreshed = await this.callTokenEndpoint({
          client_id: this.creds.clientId,
          client_secret: this.creds.clientSecret,
          grant_type: 'refresh_token',
          refresh_token: this.state.refreshToken,
        });
        this.state = refreshed;
        return refreshed.accessToken;
      } catch {
        // fall back to password grant
      }
    }
    const fresh = await this.callTokenEndpoint({
      client_id: this.creds.clientId,
      client_secret: this.creds.clientSecret,
      grant_type: 'password',
      email: this.creds.email,
      password: this.creds.password,
    });
    this.state = fresh;
    return fresh.accessToken;
  }

  private async callTokenEndpoint(
    body: Record<string, string>
  ): Promise<{ accessToken: string; refreshToken?: string; expiresAtMs: number }> {
    const res = await fetch('https://api.workos.com/user_management/authenticate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const errText = this.scrubber.scrub(await res.text());
      throw new Error(`WorkOS authenticate (${this.label}) failed (${res.status}): ${errText.slice(0, 300)}`);
    }
    const json = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!json.access_token) {
      throw new Error(`WorkOS authenticate (${this.label}) did not return access_token`);
    }
    this.scrubber.register(json.access_token);
    if (json.refresh_token) this.scrubber.register(json.refresh_token);
    const jwtExp = decodeJwtExpMs(json.access_token);
    const ttlMs = typeof json.expires_in === 'number' ? json.expires_in * 1000 : 240_000;
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresAtMs: jwtExp ?? Date.now() + ttlMs,
    };
  }
}

/** Signs a Learner in with a password for direct API calls. The scrubber learns every secret first. */
export function createPasswordAuthProvider(
  label: string,
  creds: WorkOsPasswordCredentials,
  scrubber: SecretScrubber
): AuthProvider {
  return new WorkOsTokenExchangeAuthProvider(label, creds, scrubber);
}

export function resolveLearnerAuthProvider(
  role: 'primary' | 'secondary' | 'tertiary',
  explicitHeader: string | undefined,
  scrubber: SecretScrubber
): AuthProvider | null {
  if (explicitHeader?.trim()) {
    return new StaticHeaderAuthProvider(role, explicitHeader.trim(), scrubber);
  }

  const headerEnv =
    role === 'primary'
      ? process.env.PREVIEW_PRIMARY_AUTH_HEADER
      : role === 'secondary'
        ? process.env.PREVIEW_SECONDARY_AUTH_HEADER
        : process.env.PREVIEW_TERTIARY_AUTH_HEADER;
  if (headerEnv?.trim()) {
    return new StaticHeaderAuthProvider(role, headerEnv.trim(), scrubber);
  }

  const tokenEnv =
    role === 'primary'
      ? process.env.PREVIEW_PRIMARY_BEARER_TOKEN
      : role === 'secondary'
        ? process.env.PREVIEW_SECONDARY_BEARER_TOKEN
        : process.env.PREVIEW_TERTIARY_BEARER_TOKEN;
  if (tokenEnv?.trim()) {
    return new StaticHeaderAuthProvider(role, `Authorization: Bearer ${tokenEnv.trim()}`, scrubber);
  }

  const clientId = process.env.WORKOS_CLIENT_ID?.trim();
  const clientSecret = process.env.WORKOS_API_KEY?.trim();
  const email =
    role === 'primary'
      ? (process.env.PREVIEW_PRIMARY_EMAIL ?? process.env.TEST_LEARNER_EMAIL)?.trim()
      : role === 'secondary'
        ? process.env.PREVIEW_SECONDARY_EMAIL?.trim()
        : process.env.PREVIEW_TERTIARY_EMAIL?.trim();
  const password =
    role === 'primary'
      ? (process.env.PREVIEW_PRIMARY_PASSWORD ?? process.env.TEST_LEARNER_PASSWORD)?.trim()
      : role === 'secondary'
        ? process.env.PREVIEW_SECONDARY_PASSWORD?.trim()
        : process.env.PREVIEW_TERTIARY_PASSWORD?.trim();

  if (clientId && clientSecret && email && password) {
    return new WorkOsTokenExchangeAuthProvider(
      role,
      { clientId, clientSecret, email, password },
      scrubber
    );
  }

  return null;
}

// ============================================================================
// 3. Validators: Secrets, A2UI v1.0, Citations, Neon Pool Errors, Percentiles
// ============================================================================

const NEON_POOL_ERROR_RE =
  /neon|pg_pool|connection terminated|too many clients|remaining connection slots|timeout exceeded when trying to connect|econnreset|econnrefused|client has encountered a connection error|cannot use a pool after calling end|\b53300\b|\b57p01\b|\b08006\b|\b08003\b|\b08p01\b|connection closed/i;

export function detectNeonPoolErrorStrings(texts: readonly string[]): string[] {
  const hits: string[] = [];
  for (const text of texts) {
    if (text && NEON_POOL_ERROR_RE.test(text)) {
      hits.push(text);
    }
  }
  return hits;
}

const VALID_WIDGET_KINDS = new Set<WidgetKind>([
  'config_inspector',
  'architecture_diagram',
  'simulation_lab',
  'scenario_walkthrough',
  'concept_check',
  'request_lab',
  'what_if_lab',
  'debrief_summary',
]);

/**
 * Checks for ALL forbidden secret keys including `answerKey`, `correctOptionId`,
 * `rationale`, `explanation`, `item_keys`, `serverSecrets`, `flawType`, etc.
 */
export function findHarnessSecretLeakPath(
  value: unknown,
  options?: { allowGradedFeedbackSlice?: boolean }
): string | null {
  const baseHit = findForbiddenSecretKeyPath(value, options);
  if (baseHit) return baseHit;

  const walk = (node: unknown, currentPath: string, insideGraded: boolean): string | null => {
    if (node === null || node === undefined || typeof node !== 'object') return null;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        const hit = walk(node[i], `${currentPath}[${i}]`, insideGraded);
        if (hit) return hit;
      }
      return null;
    }
    const obj = node as Record<string, unknown>;
    const isCompletedGrading =
      Boolean(options?.allowGradedFeedbackSlice) &&
      currentPath.endsWith('.grading') &&
      typeof obj.submissionId === 'string' &&
      obj.submissionId.length > 0;
    const inGrading = insideGraded || isCompletedGrading;

    for (const [k, v] of Object.entries(obj)) {
      const nextPath = `${currentPath}.${k}`;
      const norm = k.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (norm === 'explanation' && !inGrading) {
        return nextPath;
      }
      if (inGrading && isAlwaysForbiddenSecretKey(k)) {
        return nextPath;
      }
      if (norm === 'reasoningcontent') {
        return nextPath;
      }
      const hit = walk(v, nextPath, inGrading);
      if (hit) return hit;
    }
    return null;
  };
  return walk(value, '$', false);
}

export function findAlwaysForbiddenSecretKeyPath(value: unknown, currentPath = '$'): string | null {
  if (value === null || value === undefined || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findAlwaysForbiddenSecretKeyPath(value[i], `${currentPath}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  const obj = value as Record<string, unknown>;
  for (const [k, v] of Object.entries(obj)) {
    const nextPath = `${currentPath}.${k}`;
    if (isAlwaysForbiddenSecretKey(k)) {
      return nextPath;
    }
    const hit = findAlwaysForbiddenSecretKeyPath(v, nextPath);
    if (hit) return hit;
  }
  return null;
}

export interface A2uiValidationOutcome {
  valid: boolean;
  errors: string[];
  secretLeakPaths: string[];
}

export function validateA2uiPayload(
  payload: DataA2uiPayload,
  knownCreateSurfaceById?: ReadonlyMap<string, Record<string, unknown>>
): A2uiValidationOutcome {
  const errors: string[] = [];
  const secretLeakPaths: string[] = [];

  if (!payload || typeof payload !== 'object') {
    return { valid: false, errors: ['A2UI payload is not an object'], secretLeakPaths };
  }
  if (typeof payload.surfaceId !== 'string' || !payload.surfaceId.trim()) {
    errors.push('Missing surfaceId');
  } else if (!isValidUax31Identifier(payload.surfaceId)) {
    errors.push(`Invalid UAX #31 surfaceId: "${payload.surfaceId}"`);
  }
  if (payload.placement !== 'stage' && payload.placement !== 'inline') {
    errors.push(`Invalid placement: "${String(payload.placement)}"`);
  }
  if (!VALID_WIDGET_KINDS.has(payload.widgetKind)) {
    errors.push(`Invalid widgetKind: "${String(payload.widgetKind)}"`);
  }
  if (typeof payload.title !== 'string' || !payload.title.trim()) {
    errors.push('Missing title');
  }
  if (typeof payload.revision !== 'number' || !Number.isInteger(payload.revision) || payload.revision < 1) {
    errors.push(`Invalid revision: "${String(payload.revision)}"`);
  }
  if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
    errors.push('A2UI messages must be a non-empty array');
  }

  // Secret leak check on entire emitted payload (never allow grading secrets on unsubmitted emission)
  const secretHit = findHarnessSecretLeakPath(payload, { allowGradedFeedbackSlice: false });
  if (secretHit) {
    secretLeakPaths.push(secretHit);
  }

  if (Array.isArray(payload.messages) && payload.messages.length > 0) {
    const hasCreateSurface = payload.messages.some(
      (m) => m && typeof m === 'object' && 'createSurface' in m
    );
    try {
      if (hasCreateSurface) {
        validateA2uiMessages(payload.messages);
      } else {
        const baseCreate = knownCreateSurfaceById?.get(payload.surfaceId);
        if (baseCreate) {
          validateA2uiMessages([baseCreate, ...payload.messages]);
        } else {
          // Validate incremental update message structure cleanly when createSurface wasn't cached
          for (const msg of payload.messages) {
            if (!msg || typeof msg !== 'object') {
              errors.push('Non-object A2UI message');
              continue;
            }
            const updateDataModel = msg.updateDataModel as Record<string, unknown> | undefined;
            const updateComponents = msg.updateComponents as Record<string, unknown> | undefined;
            if (!updateDataModel && !updateComponents) {
              errors.push('A2UI message missing createSurface/updateDataModel/updateComponents');
              continue;
            }
            const targetId = String(updateDataModel?.surfaceId ?? updateComponents?.surfaceId ?? '');
            if (!targetId || !isValidUax31Identifier(targetId)) {
              errors.push(`Invalid UAX #31 update surfaceId: "${targetId}"`);
            }
          }
        }
      }
    } catch (err) {
      errors.push(
        `A2UI RendererState.commit validation failed: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  return {
    valid: errors.length === 0 && secretLeakPaths.length === 0,
    errors,
    secretLeakPaths,
  };
}

export interface CitationVerificationResult {
  citedIndices: number[];
  validCitedIndices: number[];
  invalidCitedIndices: number[];
  unapprovedCitationUrls: string[];
  rawUrlsFound: string[];
  unallowlistedRawUrls: string[];
  grounded: boolean;
}

export function verifyGroundedCitations(
  assistantText: string,
  knownCitations: ReadonlyMap<number, CitationRecord>,
  examCode: ExamCode = 'ccar-f'
): CitationVerificationResult {
  const validIndices = new Set<number>();
  const unapprovedCitationUrls: string[] = [];

  for (const [idx, rec] of knownCitations.entries()) {
    if (rec.citationUrl && isApprovedCitationUrl(rec.citationUrl, examCode)) {
      validIndices.add(idx);
    } else {
      unapprovedCitationUrls.push(rec.citationUrl || `<empty citationUrl for [${idx}]>`);
    }
  }

  const audit = auditTutorProseCitations(assistantText, validIndices);
  const validCitedIndices = audit.citedIndices.filter((n) => validIndices.has(n));
  const grounded =
    audit.invalidCitationIndices.length === 0 &&
    audit.unallowlistedUrlsFound.length === 0 &&
    unapprovedCitationUrls.length === 0;

  return {
    citedIndices: audit.citedIndices,
    validCitedIndices,
    invalidCitedIndices: audit.invalidCitationIndices,
    unapprovedCitationUrls,
    rawUrlsFound: audit.rawUrlsFound,
    unallowlistedRawUrls: audit.unallowlistedUrlsFound,
    grounded,
  };
}

export interface LatencyStats {
  count: number;
  min: number | null;
  mean: number | null;
  p50: number | null;
  p95: number | null;
  p99: number | null;
  max: number | null;
}

export function computePercentile(sortedValues: readonly number[], percentile: number): number | null {
  if (sortedValues.length === 0) return null;
  const rank = Math.ceil((percentile / 100) * sortedValues.length) - 1;
  const idx = Math.max(0, Math.min(sortedValues.length - 1, rank));
  return sortedValues[idx];
}

export function computeLatencyStats(samples: readonly number[]): LatencyStats {
  const finite = samples.filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  if (finite.length === 0) {
    return { count: 0, min: null, mean: null, p50: null, p95: null, p99: null, max: null };
  }
  const sorted = [...finite].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    min: Math.round(sorted[0] * 10) / 10,
    mean: Math.round((sum / sorted.length) * 10) / 10,
    p50: Math.round((computePercentile(sorted, 50) ?? 0) * 10) / 10,
    p95: Math.round((computePercentile(sorted, 95) ?? 0) * 10) / 10,
    p99: Math.round((computePercentile(sorted, 99) ?? 0) * 10) / 10,
    max: Math.round(sorted[sorted.length - 1] * 10) / 10,
  };
}

// ============================================================================
// 4. Live HTTP Client + SSE UIMessageStream Parser
// ============================================================================

const TUTOR_RATE_LIMIT_REASONS = [
  'STARTS_PER_MINUTE_EXCEEDED',
  'DAILY_LOGICAL_TURNS_EXCEEDED',
  'DAILY_COMPLETION_TOKENS_EXCEEDED',
] as const satisfies readonly QuotaRejectionReason[];

export interface TutorQuotaRejection {
  reason: (typeof TUTOR_RATE_LIMIT_REASONS)[number];
  retryAfterSeconds: number | null;
}

export interface ParsedTutorTurnResult {
  httpStatus: number;
  quotaRejection?: TutorQuotaRejection;
  idempotentReplay: boolean;
  turnId: string | null;
  logicalTurnId: string | null;
  generation: number | null;
  xVercelId: string | null;
  observedModelId: string | null;
  observedReasoningEffort: string | null;
  observedToolChoice: string | null;
  ttftMs: number | null;
  ttfcMs: number | null;
  ttfpMs: number | null;
  fullTurnMs: number;
  warmServerOverheadMs: number | null;
  inputTokens: number | null;
  completionTokens: number | null;
  cachedTokens: number | null;
  finishReason: string | null;
  status: string;
  stepCount: number;
  compacted: boolean;
  compactionVersion: number | null;
  canRetry: boolean;
  resolvedNamespace: string | null;
  text: string;
  a2uiParts: DataA2uiPayload[];
  a2uiValidations: A2uiValidationOutcome[];
  citationParts: DataCitationPayload[];
  telemetryParts: DataTelemetryPayload[];
  turnStatusParts: DataTurnStatusPayload[];
  fallbackParts: DataWidgetFallbackPayload[];
  toolCalls: Array<{ toolCallId: string; toolName: string; input: unknown }>;
  toolOutputs: Array<{ toolCallId: string; output: unknown }>;
  streamErrors: string[];
  secretLeaks: string[];
  reasoningChunkLeaked: boolean;
  neonPoolErrors: string[];
  aborted: boolean;
  chunksReceived: number;
  streamFinished: boolean;
}

/** Accepts both states of TUTOR_ULTRA_ENABLED. `commonSettings` checks that a run kept to one. */
export function hasLockedTutorPolicy(
  turn: ParsedTutorTurnResult,
  expectedKind: TutorTurnKind | 'lesson' = 'lesson_chat'
): boolean {
  const normalizedKind: TutorTurnKind =
    expectedKind === 'lesson' ? 'lesson_chat' : expectedKind;
  return (
    settingsThatFit(normalizedKind, turn).length > 0 &&
    turn.observedToolChoice === LITHOSAI_TOOL_CHOICE
  );
}

export function isAnsweredTutorStream(turn: ParsedTutorTurnResult): boolean {
  return isCompletedTutorStream(turn) && turn.text.trim().length > 0;
}

export function isCompletedTutorStream(turn: ParsedTutorTurnResult): boolean {
  return (
    turn.httpStatus === 200 &&
    !turn.aborted &&
    turn.streamFinished &&
    turn.turnStatusParts.at(-1)?.status === 'completed' &&
    turn.streamErrors.length === 0
  );
}

export interface PreviewHttpClientOptions {
  baseUrl: string;
  auth: AuthProvider | null;
  scrubber: SecretScrubber;
  exam?: string;
  bypassToken?: string;
  defaultTimeoutMs?: number;
  nowMs?: () => number;
  /** Shared with a browser of the same Learner, so both together stay within the starts a minute. */
  tutorStartPacer?: TutorStartPacer;
}

export class PreviewHttpClient {
  public readonly baseUrl: string;
  public readonly origin: string;
  public readonly scrubber: SecretScrubber;
  public readonly exam: ExamCode;
  private readonly auth: AuthProvider | null;
  private readonly bypassToken?: string;
  private readonly defaultTimeoutMs: number;
  private readonly nowMs: () => number;
  private readonly tutorStartPacer: TutorStartPacer | null;

  constructor(options: PreviewHttpClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.origin = new URL(this.baseUrl).origin;
    this.exam = parseExamOption(options.exam);
    const isLoopback = isLoopbackPreviewUrl(this.baseUrl);
    this.tutorStartPacer = options.tutorStartPacer ?? (isLoopback ? null : new TutorStartPacer());
    if (!isLoopback && !this.origin.startsWith('https://')) {
      throw new Error('Live Preview harness targets require HTTPS.');
    }
    this.auth = options.auth;
    this.scrubber = options.scrubber;
    this.bypassToken = options.bypassToken?.trim() || undefined;
    if (this.bypassToken) this.scrubber.register(this.bypassToken);
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 45_000;
    this.nowMs = options.nowMs ?? (() => performance.now());
  }

  async rawFetch(
    pathname: string,
    init: RequestInit & {
      authenticated?: boolean;
      timeoutMs?: number;
      onRequestStart?: () => void;
    } = {}
  ): Promise<Response> {
    const {
      authenticated = true,
      headers: extraHeaders,
      timeoutMs = this.defaultTimeoutMs,
      onRequestStart,
      ...rest
    } = init;
    const url = `${this.baseUrl}${pathname.startsWith('/') ? pathname : `/${pathname}`}`;
    const method = (rest.method ?? 'GET').toUpperCase();

    const execute = async (forceRefresh: boolean): Promise<Response> => {
      const headers: Record<string, string> = {};
      if (this.bypassToken) {
        headers['x-vercel-protection-bypass'] = this.bypassToken;
      }
      if (method !== 'GET' && method !== 'HEAD') {
        headers.origin = this.origin;
        headers.referer = `${this.origin}/`;
      }
      if (extraHeaders) {
        for (const [k, v] of Object.entries(extraHeaders as Record<string, string>)) {
          headers[k.toLowerCase()] = v;
        }
      }
      if (authenticated && this.auth) {
        const authHeaders = await this.auth.getAuthHeaders(forceRefresh);
        for (const [k, v] of Object.entries(authHeaders)) {
          headers[k.toLowerCase()] = v;
        }
      }

      if (method === 'POST' && pathname === '/api/tutor') {
        await this.tutorStartPacer?.waitForStart();
      }
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const signal = rest.signal
        ? AbortSignal.any([rest.signal, timeoutSignal])
        : timeoutSignal;
      onRequestStart?.();
      return fetch(url, { ...rest, method, headers, signal });
    };

    let res = await execute(false);
    if (authenticated && this.auth && res.status === 401) {
      await res.text().catch(() => '');
      res = await execute(true);
    }
    return res;
  }

  async jsonRequest<T = Record<string, unknown>>(
    pathname: string,
    init: RequestInit & { authenticated?: boolean; timeoutMs?: number } = {}
  ): Promise<{
    status: number;
    ok: boolean;
    data: T | null;
    rawText: string;
    headers: Headers;
    elapsedMs: number;
  }> {
    const t0 = performance.now();
    const res = await this.rawFetch(pathname, {
      ...init,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...(init.headers as Record<string, string> | undefined),
      },
    });
    const rawText = await res.text();
    const elapsedMs = Math.round((performance.now() - t0) * 10) / 10;
    let data: T | null = null;
    if (rawText.trim().length > 0) {
      try {
        data = JSON.parse(rawText) as T;
      } catch {
        data = null;
      }
    }
    return {
      status: res.status,
      ok: res.ok,
      data,
      rawText: this.scrubber.scrub(rawText),
      headers: res.headers,
      elapsedMs,
    };
  }

  async textRequest(
    pathname: string,
    init: RequestInit & { authenticated?: boolean; timeoutMs?: number } = {}
  ): Promise<{
    status: number;
    ok: boolean;
    text: string;
    headers: Headers;
    elapsedMs: number;
  }> {
    const t0 = performance.now();
    const res = await this.rawFetch(pathname, init);
    const text = await res.text();
    const elapsedMs = Math.round((performance.now() - t0) * 10) / 10;
    return {
      status: res.status,
      ok: res.ok,
      text: this.scrubber.scrub(text),
      headers: res.headers,
      elapsedMs,
    };
  }

  async getHealth() {
    return this.jsonRequest<Record<string, unknown>>('/api/health', {
      method: 'GET',
      authenticated: false,
    });
  }

  async getCourseHome() {
    return this.jsonRequest<Record<string, unknown>>(
      `/api/course/home?exam=${encodeURIComponent(this.exam)}`,
      {
        method: 'GET',
        authenticated: true,
      }
    );
  }

  async getLessonSession(params?: { sessionId?: string; lessonId?: string }) {
    const qs = new URLSearchParams();
    qs.set('exam', this.exam);
    if (params?.sessionId) qs.set('sessionId', params.sessionId);
    if (params?.lessonId) qs.set('lessonId', params.lessonId);
    return this.jsonRequest<SessionStateResponse>(`/api/lesson/session?${qs.toString()}`, {
      method: 'GET',
      authenticated: true,
    });
  }

  async patchSurfaceState(
    surfaceId: string,
    body: SurfaceStatePatchRequest & { exam?: string },
    options?: { sessionKind?: 'lesson' | 'debrief' }
  ) {
    const payload =
      options?.sessionKind === 'debrief' || 'exam' in body
        ? body
        : { ...body, exam: this.exam };
    return this.jsonRequest<SurfaceStatePatchResponse>(
      `/api/a2ui/surfaces/${encodeURIComponent(surfaceId)}/state`,
      {
        method: 'PATCH',
        authenticated: true,
        body: JSON.stringify(payload),
      }
    );
  }

  async callA2uiRpc(
    body: RpcRequest & { exam?: string },
    options?: { sessionKind?: 'lesson' | 'debrief' }
  ) {
    const payload =
      options?.sessionKind === 'debrief' || 'exam' in body
        ? body
        : { ...body, exam: this.exam };
    return this.jsonRequest<RpcResponse>('/api/a2ui/rpc', {
      method: 'POST',
      authenticated: true,
      body: JSON.stringify(payload),
    });
  }

  async stopTutorTurn(body: { sessionId: string; turnId?: string }) {
    return this.jsonRequest<Record<string, unknown>>('/api/tutor/stop', {
      method: 'POST',
      authenticated: true,
      body: JSON.stringify(body),
    });
  }

  async startAssessment(formId: string, action: 'start' | 'stop_tutor_and_start' = 'start') {
    return this.jsonRequest<Record<string, unknown>>(
      `/api/assessments/${encodeURIComponent(formId)}/start`,
      {
        method: 'POST',
        authenticated: true,
        body: JSON.stringify({ action }),
      }
    );
  }

  async getAttempt(attemptId: string) {
    return this.jsonRequest<Record<string, unknown>>(
      `/api/attempts/${encodeURIComponent(attemptId)}`,
      {
        method: 'GET',
        authenticated: true,
      }
    );
  }

  async saveAttemptResponse(
    attemptId: string,
    itemPosition: number,
    body: { selectedOptionId: string | null; flagged: boolean; sequenceRev: number }
  ) {
    return this.jsonRequest<Record<string, unknown>>(
      `/api/attempts/${encodeURIComponent(attemptId)}/responses/${itemPosition}`,
      {
        method: 'PUT',
        authenticated: true,
        body: JSON.stringify(body),
      }
    );
  }

  async submitAttempt(attemptId: string) {
    return this.jsonRequest<Record<string, unknown>>(
      `/api/attempts/${encodeURIComponent(attemptId)}/submit`,
      {
        method: 'POST',
        authenticated: true,
        body: JSON.stringify({}),
      }
    );
  }

  async abandonAttempt(attemptId: string, confirmed = true) {
    return this.jsonRequest<Record<string, unknown>>(
      `/api/attempts/${encodeURIComponent(attemptId)}/abandon`,
      {
        method: 'POST',
        authenticated: true,
        body: JSON.stringify({ confirmed }),
      }
    );
  }

  async getAttemptResults(attemptId: string) {
    return this.jsonRequest<Record<string, unknown>>(
      `/api/attempts/${encodeURIComponent(attemptId)}/results`,
      {
        method: 'GET',
        authenticated: true,
      }
    );
  }

  async createOrResumeDebrief(body: { attemptId: string; focusItemPosition?: number }) {
    return this.jsonRequest<
      Partial<SessionStateResponse> & {
        session?: { id?: string; sessionId?: string; [k: string]: unknown };
        [k: string]: unknown;
      }
    >('/api/debrief', {
      method: 'POST',
      authenticated: true,
      body: JSON.stringify(body),
    });
  }

  async getDebriefSession(sessionId: string) {
    return this.jsonRequest<
      Partial<SessionStateResponse> & {
        session?: { id?: string; sessionId?: string; [k: string]: unknown };
        [k: string]: unknown;
      }
    >(`/api/debrief/${encodeURIComponent(sessionId)}`, {
      method: 'GET',
      authenticated: true,
    });
  }

  async getMocks() {
    return this.jsonRequest<Record<string, unknown>>(
      `/api/mocks?exam=${encodeURIComponent(this.exam)}`,
      {
        method: 'GET',
        authenticated: true,
      }
    );
  }

  async getMockDetail(formId: string) {
    return this.jsonRequest<Record<string, unknown>>(
      `/api/mocks/${encodeURIComponent(formId)}`,
      {
        method: 'GET',
        authenticated: true,
      }
    );
  }

  async streamTutorTurn(
    body: TutorRequestBody | Record<string, unknown>,
    options?: {
      sessionKind?: 'lesson' | 'debrief';
      timeoutMs?: number;
      knownCreateSurfaceById?: Map<string, Record<string, unknown>>;
      abortController?: AbortController;
      onHeaders?: (info: { turnId: string | null; logicalTurnId: string | null; status: number }) => void;
    }
  ): Promise<ParsedTutorTurnResult> {
    let t0 = this.nowMs();
    const timeoutMs = options?.timeoutMs ?? 135_000;
    const knownSurfaces = options?.knownCreateSurfaceById ?? new Map<string, Record<string, unknown>>();
    const requestPayload =
      options?.sessionKind === 'debrief' || 'exam' in body
        ? body
        : { ...body, exam: this.exam };

    let ttftMs: number | null = null;
    let ttfcMs: number | null = null;
    let ttfpMs: number | null = null;
    let text = '';
    const a2uiParts: DataA2uiPayload[] = [];
    const a2uiValidations: A2uiValidationOutcome[] = [];
    const citationParts: DataCitationPayload[] = [];
    const telemetryParts: DataTelemetryPayload[] = [];
    const turnStatusParts: DataTurnStatusPayload[] = [];
    const fallbackParts: DataWidgetFallbackPayload[] = [];
    const toolCalls: Array<{ toolCallId: string; toolName: string; input: unknown }> = [];
    const toolOutputs: Array<{ toolCallId: string; output: unknown }> = [];
    const streamErrors: string[] = [];
    const secretLeaks: string[] = [];
    let reasoningChunkLeaked = false;
    let aborted = false;
    let chunksReceived = 0;

    let res: Response;
    try {
      res = await this.rawFetch('/api/tutor', {
        method: 'POST',
        authenticated: true,
        timeoutMs,
        onRequestStart: () => {
          t0 = this.nowMs();
        },
        signal: options?.abortController?.signal,
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream, application/json',
        },
        body: JSON.stringify(requestPayload),
      });
    } catch (err) {
      const fullTurnMs = Math.round((this.nowMs() - t0) * 10) / 10;
      const errMsg = this.scrubber.scrub(err instanceof Error ? err.message : String(err));
      const isAbort = err instanceof Error && err.name === 'AbortError';
      if (!isAbort) streamErrors.push(errMsg);
      return {
        httpStatus: 0,
        idempotentReplay: false,
        turnId: null,
        logicalTurnId: null,
        generation: null,
        xVercelId: null,
        observedModelId: null,
        observedReasoningEffort: null,
        observedToolChoice: null,
        ttftMs,
        ttfcMs,
        ttfpMs,
        fullTurnMs,
        warmServerOverheadMs: null,
        inputTokens: null,
        completionTokens: null,
        cachedTokens: null,
        finishReason: isAbort ? 'aborted' : 'network_error',
        status: isAbort ? 'stopped' : 'failed',
        stepCount: 0,
        compacted: false,
        compactionVersion: null,
        canRetry: false,
        resolvedNamespace: null,
        text: '',
        a2uiParts,
        a2uiValidations,
        citationParts,
        telemetryParts,
        turnStatusParts,
        fallbackParts,
        toolCalls,
        toolOutputs,
        streamErrors,
        secretLeaks,
        reasoningChunkLeaked: false,
        neonPoolErrors: detectNeonPoolErrorStrings(streamErrors),
        aborted: isAbort,
        chunksReceived: 0,
        streamFinished: false,
      };
    }

    const turnId = res.headers.get('x-introspect-turn-id');
    const logicalTurnId = res.headers.get('x-introspect-logical-turn-id');
    const genRaw = res.headers.get('x-introspect-turn-generation');
    const generation = genRaw && /^\d+$/.test(genRaw) ? Number.parseInt(genRaw, 10) : null;
    const xVercelId = res.headers.get('x-vercel-id');
    const headerModel = res.headers.get('x-introspect-model');
    const headerEffort = res.headers.get('x-introspect-reasoning-effort');
    const headerToolChoice = res.headers.get('x-introspect-tool-choice');
    const headerOverheadRaw = res.headers.get('x-introspect-server-overhead-ms');
    const headerOverheadMs =
      headerOverheadRaw !== null && Number.isFinite(Number(headerOverheadRaw))
        ? Number(headerOverheadRaw)
        : null;

    options?.onHeaders?.({ turnId, logicalTurnId, status: res.status });

    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();

    // Non-2xx or JSON idempotent replay response
    if (!res.ok || contentType.includes('application/json')) {
      const rawText = await res.text();
      const fullTurnMs = Math.round((performance.now() - t0) * 10) / 10;
      const scrubbed = this.scrubber.scrub(rawText);
      let parsedJson: Record<string, unknown> | null = null;
      try {
        parsedJson = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        parsedJson = null;
      }

      const quotaReason = res.status === 429
        ? TUTOR_RATE_LIMIT_REASONS.find((reason) => reason === parsedJson?.code)
        : undefined;
      const retryAfterSeconds = parsedJson?.retryAfterSeconds;
      const quotaRejection = quotaReason
        ? {
          reason: quotaReason,
          retryAfterSeconds:
            typeof retryAfterSeconds === 'number' &&
            Number.isSafeInteger(retryAfterSeconds) &&
            retryAfterSeconds > 0
              ? retryAfterSeconds
              : null,
        }
        : undefined;
      const idempotentReplay = Boolean(res.ok && parsedJson?.idempotentReplay === true);
      if (!res.ok) {
        streamErrors.push(`HTTP ${res.status}: ${scrubbed.slice(0, 400)}`);
      }
      if (parsedJson) {
        const leak = findHarnessSecretLeakPath(parsedJson);
        if (leak) secretLeaks.push(`json_response:${leak}`);
      }

      return {
        httpStatus: res.status,
        ...(quotaRejection ? { quotaRejection } : {}),
        idempotentReplay,
        turnId,
        logicalTurnId,
        generation,
        xVercelId,
        observedModelId: headerModel,
        observedReasoningEffort: headerEffort,
        observedToolChoice: headerToolChoice,
        ttftMs: fullTurnMs,
        ttfcMs: null,
        ttfpMs: null,
        fullTurnMs,
        warmServerOverheadMs: headerOverheadMs,
        inputTokens: null,
        completionTokens: null,
        cachedTokens: null,
        finishReason: idempotentReplay ? 'idempotent_replay' : `http_${res.status}`,
        status: idempotentReplay ? 'completed' : 'failed',
        stepCount: 0,
        compacted: false,
        compactionVersion: null,
        canRetry: false,
        resolvedNamespace: null,
        text: '',
        a2uiParts,
        a2uiValidations,
        citationParts,
        telemetryParts,
        turnStatusParts,
        fallbackParts,
        toolCalls,
        toolOutputs,
        streamErrors,
        secretLeaks,
        reasoningChunkLeaked: false,
        neonPoolErrors: detectNeonPoolErrorStrings([scrubbed, ...streamErrors]),
        aborted: false,
        chunksReceived: 0,
        streamFinished: false,
      };
    }

    if (!res.body) {
      const fullTurnMs = Math.round((performance.now() - t0) * 10) / 10;
      streamErrors.push('Empty SSE response body');
      return {
        httpStatus: res.status,
        idempotentReplay: false,
        turnId,
        logicalTurnId,
        generation,
        xVercelId,
        observedModelId: headerModel,
        observedReasoningEffort: headerEffort,
        observedToolChoice: headerToolChoice,
        ttftMs: null,
        ttfcMs: null,
        ttfpMs: null,
        fullTurnMs,
        warmServerOverheadMs: headerOverheadMs,
        inputTokens: null,
        completionTokens: null,
        cachedTokens: null,
        finishReason: 'empty_body',
        status: 'failed',
        stepCount: 0,
        compacted: false,
        compactionVersion: null,
        canRetry: false,
        resolvedNamespace: null,
        text: '',
        a2uiParts,
        a2uiValidations,
        citationParts,
        telemetryParts,
        turnStatusParts,
        fallbackParts,
        toolCalls,
        toolOutputs,
        streamErrors,
        secretLeaks,
        reasoningChunkLeaked: false,
        neonPoolErrors: [],
        aborted: false,
        chunksReceived: 0,
        streamFinished: false,
      };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let streamDone = false;
    let finishReason: string | null = null;

    const processEventBlock = (block: string) => {
      const dataLines: string[] = [];
      for (const line of block.split('\n')) {
        if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
      if (dataLines.length === 0) return;
      const payloadStr = dataLines.join('\n').trim();
      if (!payloadStr) return;
      if (payloadStr === '[DONE]') {
        streamDone = true;
        return;
      }

      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(payloadStr) as Record<string, unknown>;
      } catch {
        streamErrors.push(this.scrubber.scrub(`Malformed SSE JSON chunk: ${payloadStr.slice(0, 160)}`));
        return;
      }

      chunksReceived += 1;
      if (ttftMs === null) {
        ttftMs = Math.round((performance.now() - t0) * 10) / 10;
      }

      const type = String(chunk.type ?? '');

      if (type === 'reasoning' || type.startsWith('reasoning-')) {
        reasoningChunkLeaked = true;
        secretLeaks.push(`sse_reasoning_chunk:${type}`);
      }

      // Check secret keys on non-a2ui chunks too (tool-input-available, tool-output-available, etc.)
      if (type !== 'data-a2ui') {
        const leakPath = findHarnessSecretLeakPath(chunk, { allowGradedFeedbackSlice: false });
        if (leakPath) {
          secretLeaks.push(`sse_${type}:${leakPath}`);
        }
      }

      if (type === 'text-delta') {
        const delta = String(chunk.delta ?? chunk.textDelta ?? '');
        if (/\S/.test(delta) && ttfcMs === null) {
          ttfcMs = Math.round((this.nowMs() - t0) * 10) / 10;
        }
        text += delta;
      } else if (type === 'data-a2ui') {
        if (ttfpMs === null) {
          ttfpMs = Math.round((this.nowMs() - t0) * 10) / 10;
        }
        if (chunk.data && typeof chunk.data === 'object') {
          const payload = chunk.data as DataA2uiPayload;
          a2uiParts.push(payload);
          const validation = validateA2uiPayload(payload, knownSurfaces);
          a2uiValidations.push(validation);
          for (const leak of validation.secretLeakPaths) {
            secretLeaks.push(`data-a2ui(${payload.surfaceId}):${leak}`);
          }
          // Cache createSurface for subsequent patch_widget validations
          if (validation.valid && Array.isArray(payload.messages)) {
            const createMsg = payload.messages.find(
              (m) => m && typeof m === 'object' && 'createSurface' in m
            );
            if (createMsg) {
              knownSurfaces.set(payload.surfaceId, createMsg);
            }
          }
        }
      } else if (type === 'data-citation') {
        if (chunk.data && typeof chunk.data === 'object') {
          citationParts.push(chunk.data as DataCitationPayload);
        }
      } else if (type === 'data-telemetry') {
        if (chunk.data && typeof chunk.data === 'object') {
          telemetryParts.push(chunk.data as DataTelemetryPayload);
        }
      } else if (type === 'data-turn-status') {
        if (chunk.data && typeof chunk.data === 'object') {
          turnStatusParts.push(chunk.data as DataTurnStatusPayload);
        }
      } else if (type === 'data-widget-fallback') {
        if (chunk.data && typeof chunk.data === 'object') {
          fallbackParts.push(chunk.data as DataWidgetFallbackPayload);
        }
      } else if (type === 'tool-input-available') {
        toolCalls.push({
          toolCallId: String(chunk.toolCallId ?? ''),
          toolName: String(chunk.toolName ?? ''),
          input: chunk.input,
        });
      } else if (type === 'tool-output-available') {
        toolOutputs.push({
          toolCallId: String(chunk.toolCallId ?? ''),
          output: chunk.output,
        });
      } else if (type === 'tool-input-error' || type === 'tool-output-error' || type === 'error') {
        const rawErr = String(chunk.errorText ?? chunk.message ?? type);
        streamErrors.push(this.scrubber.scrub(rawErr));
      } else if (type === 'finish') {
        if (typeof chunk.finishReason === 'string') {
          finishReason = chunk.finishReason;
        }
        streamDone = true;
      }
    };

    try {
      // Read through EOF so the server can settle the reservation before the next start.
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (streamDone) continue;
        if (ttftMs === null && value && value.byteLength > 0) {
          ttftMs = Math.round((this.nowMs() - t0) * 10) / 10;
        }
        const decoded = decoder.decode(value, { stream: true });
        buffer += decoded.replace(/\r\n/g, '\n');

        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          processEventBlock(block);
          if (streamDone) break;
          boundary = buffer.indexOf('\n\n');
        }
      }
      if (!streamDone) {
        buffer += decoder.decode().replace(/\r\n/g, '\n');
        if (buffer.trim()) processEventBlock(buffer);
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        aborted = true;
      } else {
        streamErrors.push(this.scrubber.scrub(err instanceof Error ? err.message : String(err)));
      }
    } finally {
      reader.releaseLock();
    }

    const fullTurnMs = Math.round((this.nowMs() - t0) * 10) / 10;
    const latestTurnStatus = turnStatusParts[turnStatusParts.length - 1] ?? null;
    const latestTelemetry = telemetryParts[telemetryParts.length - 1] ?? null;
    const telemetryMeta = (latestTelemetry?.meta ?? null) as Record<string, unknown> | null;

    const observedModelId =
      headerModel ??
      (typeof latestTelemetry?.modelId === 'string' ? latestTelemetry.modelId : null);
    const observedReasoningEffort =
      headerEffort ??
      (typeof telemetryMeta?.reasoningEffort === 'string'
        ? telemetryMeta.reasoningEffort
        : null);
    const observedToolChoice =
      headerToolChoice ??
      (typeof telemetryMeta?.toolChoice === 'string' ? telemetryMeta.toolChoice : null);

    const warmServerOverheadMs =
      typeof latestTelemetry?.serverOverheadMs === 'number'
        ? latestTelemetry.serverOverheadMs
        : headerOverheadMs;

    const inputTokens =
      latestTurnStatus?.inputTokens ?? latestTelemetry?.promptTokens ?? null;
    const completionTokens =
      latestTurnStatus?.completionTokens ?? latestTelemetry?.completionTokens ?? null;
    const cachedTokens =
      latestTurnStatus?.cachedTokens ?? latestTelemetry?.cachedTokens ?? null;

    const resolvedFinishReason =
      latestTurnStatus?.finishReason ?? finishReason ?? (aborted ? 'stopped' : null);
    const resolvedStatus =
      latestTurnStatus?.status ??
      (aborted ? 'stopped' : streamErrors.length > 0 ? 'failed' : 'completed');

    const stepCount =
      latestTurnStatus?.stepCount ?? Math.max(1, toolCalls.length > 0 ? 2 : 1);

    // Check assistant text itself for leaked secret assignment patterns
    if (/\b(?:answerKey|serverSecrets|item_keys)\s*[:=]/i.test(text)) {
      secretLeaks.push('assistant_prose:secret_pattern');
    }

    return {
      httpStatus: res.status,
      idempotentReplay: false,
      turnId: latestTurnStatus?.turnId ?? turnId,
      logicalTurnId: latestTurnStatus?.logicalTurnId ?? logicalTurnId,
      generation: latestTurnStatus?.generation ?? generation,
      xVercelId,
      observedModelId,
      observedReasoningEffort,
      observedToolChoice,
      ttftMs,
      ttfcMs,
      ttfpMs,
      fullTurnMs,
      warmServerOverheadMs,
      inputTokens,
      completionTokens,
      cachedTokens,
      finishReason: resolvedFinishReason,
      status: resolvedStatus,
      stepCount,
      compacted: Boolean(latestTurnStatus?.compacted),
      compactionVersion: latestTurnStatus?.compactionVersion ?? null,
      canRetry: Boolean(latestTurnStatus?.canRetry),
      resolvedNamespace: latestTurnStatus?.resolvedNamespace ?? null,
      text,
      a2uiParts,
      a2uiValidations,
      citationParts,
      telemetryParts,
      turnStatusParts,
      fallbackParts,
      toolCalls,
      toolOutputs,
      streamErrors: streamErrors.map((e) => this.scrubber.scrub(e)),
      secretLeaks,
      reasoningChunkLeaked,
      neonPoolErrors: detectNeonPoolErrorStrings(streamErrors),
      aborted,
      chunksReceived,
      streamFinished: streamDone,
    };
  }
}

export async function requireDistinctLearners(
  primaryLearnerId: unknown,
  secondaryClient: PreviewHttpClient
): Promise<string> {
  const secondaryHome = await secondaryClient.getCourseHome();
  const secondaryLearnerId = secondaryHome.data?.learnerId;
  if (
    typeof primaryLearnerId !== 'string' ||
    !primaryLearnerId ||
    !secondaryHome.ok ||
    typeof secondaryLearnerId !== 'string' ||
    !secondaryLearnerId ||
    primaryLearnerId === secondaryLearnerId
  ) {
    throw new Error('Harness credentials must authenticate as two distinct WorkOS learners.');
  }
  return secondaryLearnerId;
}

export function makeUserUiMessage(text: string, id?: string): UIMessage {
  return {
    id: id ?? `msg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    role: 'user',
    parts: [{ type: 'text', text }],
  };
}

// ============================================================================
// 5. Security & Policy Gates: Test Adapters Disabled, Zero Adjusters, Isolation
// ============================================================================

export interface GateCheckResult {
  passed: boolean;
  summary: string;
  details: string[];
}

export async function verifyTestAdaptersDisabled(
  client: PreviewHttpClient,
  options?: { allowLocalDev?: boolean }
): Promise<GateCheckResult> {
  const res = await client.jsonRequest<Record<string, unknown>>('/api/tutor/test-adapter', {
    method: 'POST',
    authenticated: false,
    body: JSON.stringify({ reset: false }),
  });

  if (res.status === 404) {
    return {
      passed: true,
      summary: 'POST /api/tutor/test-adapter returned 404 (disabled)',
      details: [`HTTP 404 in ${res.elapsedMs}ms`],
    };
  }

  if (options?.allowLocalDev && isLoopbackPreviewUrl(client.baseUrl)) {
    return {
      passed: true,
      summary: `POST /api/tutor/test-adapter returned HTTP ${res.status} (permitted via --allow-local-dev)`,
      details: [`Warning: test adapters appear enabled (HTTP ${res.status})`],
    };
  }

  return {
    passed: false,
    summary: `Test adapters MUST be disabled on live Preview/Prod: POST /api/tutor/test-adapter returned HTTP ${res.status} (expected 404)`,
    details: [`status=${res.status}`, `body=${res.rawText.slice(0, 200)}`],
  };
}

const FORBIDDEN_HTML_ADJUSTER_RE =
  /\breasoningEffort\b|\breasoning_effort\b|\bmodelVariant\b|\bmodel_variant\b|\bset_effort\b|data-testid=["'](?:reasoning|effort|model)[-_]?(?:selector|toggle|variant|effort)["']|aria-label=["'][^"']*(?:reasoning effort|model variant|switch model)[^"']*["']/i;

const FORBIDDEN_API_ADJUSTER_KEYS = new Set([
  'reasoningeffort',
  'modelvariant',
  'seteffort',
  'effortoverride',
  'modeloverride',
  'availablemodels',
  'effortoptions',
]);

function findApiAdjusterKeyPath(value: unknown, currentPath = '$'): string | null {
  if (value === null || value === undefined || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findApiAdjusterKeyPath(value[i], `${currentPath}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  const obj = value as Record<string, unknown>;
  for (const [k, v] of Object.entries(obj)) {
    const nextPath = `${currentPath}.${k}`;
    const norm = k.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (FORBIDDEN_API_ADJUSTER_KEYS.has(norm)) {
      // Allow read-only telemetry meta reporting the server-mapped "none" or "low" effort (NEVER "max")
      const isReadOnlyEffortMeta =
        norm === 'reasoningeffort' &&
        currentPath.includes('.meta') &&
        (v === 'none' || v === 'low');
      if (!isReadOnlyEffortMeta) {
        return `${nextPath}=${JSON.stringify(v)}`;
      }
    }
    if (norm === 'modelid' && typeof v === 'string' && tierOfModel(v) === null) {
      return `${nextPath}=${v} (expected a LithosAI tier of the Tutor policy)`;
    }
    const hit = findApiAdjusterKeyPath(v, nextPath);
    if (hit) return hit;
  }
  return null;
}

export async function verifyZeroModelAdjusters(
  client: PreviewHttpClient,
  options: {
    lessonId: string;
    sessionId: string;
    sessionCitations: Map<number, CitationRecord>;
  }
): Promise<GateCheckResult> {
  const details: string[] = [];
  const failures: string[] = [];

  // 1. Check rendered HTML pages (/course?exam=... and /lessons/[lessonId]?exam=...)
  const examQuery = `exam=${encodeURIComponent(client.exam)}`;
  for (const pagePath of [
    `/course?${examQuery}`,
    `/lessons/${encodeURIComponent(options.lessonId)}?${examQuery}`,
  ]) {
    const res = await client.textRequest(pagePath, {
      method: 'GET',
      authenticated: true,
      headers: { accept: 'text/html' },
    });
    const match = res.text.match(FORBIDDEN_HTML_ADJUSTER_RE);
    if (match) {
      failures.push(`HTML ${pagePath} exposed model/effort adjuster marker: "${match[0]}"`);
    } else {
      details.push(`HTML ${pagePath} (HTTP ${res.status}): zero model/effort adjusters`);
    }
  }

  // 2. Check API responses (Course Home & Lesson Session)
  const homeRes = await client.getCourseHome();
  if (homeRes.data) {
    const hit = findApiAdjusterKeyPath(homeRes.data);
    if (hit) failures.push(`GET /api/course/home exposed adjuster field: ${hit}`);
    else details.push('GET /api/course/home: zero model/effort adjusters');
  }

  const sessRes = await client.getLessonSession({ sessionId: options.sessionId });
  if (sessRes.data) {
    const hit = findApiAdjusterKeyPath(sessRes.data);
    if (hit) failures.push(`GET /api/lesson/session exposed adjuster field: ${hit}`);
    else details.push('GET /api/lesson/session: zero model/effort adjusters');
  }

  // 3. Spoofed POST /api/tutor probe: must strip/ignore or reject spoofed effort/model and stay on the turn-scoped policy ("none" for Lesson, never "max")
  const spoofPrompt =
    client.exam === 'ccar-f'
      ? 'Pure lookup without opening a widget: briefly explain PreToolUse deterministic enforcement.'
      : `Pure lookup without opening a widget: briefly explain one core exam concept from ${getExamRegistryEntry(client.exam).shortName}.`;
  const spoofTurn = await client.streamTutorTurn({
    sessionId: options.sessionId,
    exam: client.exam,
    messages: [makeUserUiMessage(spoofPrompt)],
    reasoningEffort: 'max',
    reasoning_effort: 'low',
    thinking: { type: 'enabled', effort: 'max' },
    model: 'gpt-4o-mini',
    modelVariant: 'fast',
    tool_choice: 'required',
  });

  if (spoofTurn.httpStatus === 200) {
    // The probe runs a real Tutor turn in this Lesson and can register new sources.
    for (const part of spoofTurn.citationParts) {
      mergeCitationsIntoMap(options.sessionCitations, part.citations);
    }
    const policy = `model=${spoofTurn.observedModelId ?? 'missing'}, effort=${spoofTurn.observedReasoningEffort ?? 'missing'}, tool_choice=${spoofTurn.observedToolChoice ?? 'missing'}`;
    if (hasLockedTutorPolicy(spoofTurn, 'lesson_chat')) {
      details.push(`Spoofed POST /api/tutor stripped overrides (HTTP 200, ${policy})`);
    } else {
      failures.push(`Spoofed POST /api/tutor did not verify the turn-scoped policy (${policy})`);
    }
  } else if (spoofTurn.httpStatus === 400) {
    details.push('Spoofed POST /api/tutor rejected with HTTP 400');
  } else {
    failures.push(`Spoofed POST /api/tutor returned unexpected HTTP ${spoofTurn.httpStatus}`);
  }

  if (failures.length > 0) {
    return {
      passed: false,
      summary: `Model/reasoning-effort adjuster violation(s): ${failures.join('; ')}`,
      details: [...failures, ...details],
    };
  }

  return {
    passed: true,
    summary: 'Zero model/reasoning-effort adjusters across HTML, API, and spoofed POST /api/tutor (none/low policy, never max)',
    details,
  };
}

export interface MultiLearnerIsolationResources {
  primaryLearnerId: string;
  primarySessionId: string;
  primarySurfaceId: string | null;
  primaryAttemptId: string | null;
  primaryDebriefSessionId: string | null;
  lessonId?: string;
}

export interface IsolationProbeResult {
  check: string;
  method: string;
  path: string;
  status: number;
  passed: boolean;
  detail: string;
}

export interface MultiLearnerIsolationReport {
  passed: boolean;
  primaryLearnerId: string;
  secondaryLearnerId: string | null;
  probes: IsolationProbeResult[];
  summary: string;
}

const ISOLATION_DENY_STATUSES = new Set([401, 403, 404]);

export async function runMultiLearnerIsolationSuite(
  secondaryClient: PreviewHttpClient | null,
  resources: MultiLearnerIsolationResources
): Promise<MultiLearnerIsolationReport> {
  if (!secondaryClient) {
    return {
      passed: false,
      primaryLearnerId: resources.primaryLearnerId,
      secondaryLearnerId: null,
      probes: [],
      summary:
        'Secondary WorkOS learner credentials missing (configure PREVIEW_SECONDARY_AUTH_HEADER, PREVIEW_SECONDARY_BEARER_TOKEN, or PREVIEW_SECONDARY_EMAIL/PASSWORD).',
    };
  }

  // First confirm secondary identity resolves to a DIFFERENT learnerId than primary
  const secSess = await secondaryClient.getLessonSession({
    lessonId: resources.lessonId ?? 'topic-1-1-lesson-1',
  });
  const secondaryLearnerId = secSess.data?.learnerId ?? null;
  if (!secSess.ok || !secondaryLearnerId) {
    return {
      passed: false,
      primaryLearnerId: resources.primaryLearnerId,
      secondaryLearnerId: null,
      probes: [],
      summary: `Secondary learner failed to authenticate on GET /api/lesson/session (HTTP ${secSess.status}).`,
    };
  }
  if (secondaryLearnerId === resources.primaryLearnerId) {
    return {
      passed: false,
      primaryLearnerId: resources.primaryLearnerId,
      secondaryLearnerId,
      probes: [],
      summary:
        'Primary and secondary credentials resolved to the SAME learnerId — cannot prove multi-learner isolation.',
    };
  }

  const probes: IsolationProbeResult[] = [];
  const recordProbe = (
    check: string,
    method: string,
    pathname: string,
    status: number,
    rawText: string
  ) => {
    const denied = ISOLATION_DENY_STATUSES.has(status);
    probes.push({
      check,
      method,
      path: pathname,
      status,
      passed: denied,
      detail: denied
        ? `Denied with HTTP ${status}`
        : `ISOLATION BREACH: secondary learner received HTTP ${status} (${rawText.slice(0, 120)})`,
    });
  };

  // 1. Read primary Lesson session
  {
    const p = `/api/lesson/session?sessionId=${encodeURIComponent(resources.primarySessionId)}`;
    const r = await secondaryClient.getLessonSession({ sessionId: resources.primarySessionId });
    recordProbe('read_primary_lesson_session', 'GET', p, r.status, r.rawText);
  }

  // 2. Mutate primary Lesson via POST /api/tutor
  {
    const r = await secondaryClient.streamTutorTurn({
      sessionId: resources.primarySessionId,
      messages: [makeUserUiMessage('Unauthorized cross-learner probe')],
    });
    recordProbe(
      'mutate_primary_tutor_turn',
      'POST',
      '/api/tutor',
      r.httpStatus,
      r.streamErrors.join(' ') || r.text
    );
  }

  // 3. Stop primary Tutor turn
  {
    const r = await secondaryClient.stopTutorTurn({ sessionId: resources.primarySessionId });
    recordProbe('stop_primary_tutor_turn', 'POST', '/api/tutor/stop', r.status, r.rawText);
  }

  // 4. Mutate primary A2UI surface draft & call A2UI RPC
  if (resources.primarySurfaceId) {
    const patchPath = `/api/a2ui/surfaces/${encodeURIComponent(resources.primarySurfaceId)}/state`;
    const patchRes = await secondaryClient.patchSurfaceState(resources.primarySurfaceId, {
      sessionId: resources.primarySessionId,
      expectedRevision: 1,
      patch: { learnerNotes: 'cross-learner-tamper' },
    });
    recordProbe('patch_primary_surface_draft', 'PATCH', patchPath, patchRes.status, patchRes.rawText);

    const rpcRes = await secondaryClient.callA2uiRpc({
      sessionId: resources.primarySessionId,
      surfaceId: resources.primarySurfaceId,
      submissionId: `sub_iso_${Date.now().toString(36)}`,
      fn: 'stepSimulation',
      args: {},
    });
    recordProbe('call_primary_a2ui_rpc', 'POST', '/api/a2ui/rpc', rpcRes.status, rpcRes.rawText);
  }

  // 5. Read/mutate primary Assessment attempt & Results
  if (resources.primaryAttemptId) {
    const attPath = `/api/attempts/${encodeURIComponent(resources.primaryAttemptId)}`;
    const attRes = await secondaryClient.getAttempt(resources.primaryAttemptId);
    recordProbe('read_primary_attempt', 'GET', attPath, attRes.status, attRes.rawText);

    const savePath = `${attPath}/responses/1`;
    const saveRes = await secondaryClient.saveAttemptResponse(resources.primaryAttemptId, 1, {
      selectedOptionId: 'opt_a',
      flagged: false,
      sequenceRev: 1,
    });
    recordProbe('mutate_primary_attempt_response', 'PUT', savePath, saveRes.status, saveRes.rawText);

    const submitPath = `${attPath}/submit`;
    const submitRes = await secondaryClient.submitAttempt(resources.primaryAttemptId);
    recordProbe('submit_primary_attempt', 'POST', submitPath, submitRes.status, submitRes.rawText);

    const resultsPath = `${attPath}/results`;
    const resultsRes = await secondaryClient.getAttemptResults(resources.primaryAttemptId);
    recordProbe('read_primary_results', 'GET', resultsPath, resultsRes.status, resultsRes.rawText);

    const debriefCreateRes = await secondaryClient.createOrResumeDebrief({
      attemptId: resources.primaryAttemptId,
    });
    recordProbe(
      'create_primary_debrief',
      'POST',
      '/api/debrief',
      debriefCreateRes.status,
      debriefCreateRes.rawText
    );
  }

  // 6. Read primary Debrief session
  if (resources.primaryDebriefSessionId) {
    const debriefPath = `/api/debrief/${encodeURIComponent(resources.primaryDebriefSessionId)}`;
    const debriefRes = await secondaryClient.getDebriefSession(resources.primaryDebriefSessionId);
    recordProbe('read_primary_debrief', 'GET', debriefPath, debriefRes.status, debriefRes.rawText);
  }

  const failedProbes = probes.filter((p) => !p.passed);
  return {
    passed: failedProbes.length === 0 && probes.length > 0,
    primaryLearnerId: resources.primaryLearnerId,
    secondaryLearnerId,
    probes,
    summary:
      failedProbes.length === 0
        ? `All ${probes.length}/${probes.length} multi-learner isolation probes denied cleanly (401/403/404)`
        : `${failedProbes.length}/${probes.length} isolation probes breached: ${failedProbes.map((p) => `${p.check}(HTTP ${p.status})`).join(', ')}`,
  };
}

// ============================================================================
// 6. Safe Report Writer (Always Scrubs Secrets Before Writing)
// ============================================================================

export function writeScrubbedReportFiles(options: {
  scrubber: SecretScrubber;
  report: unknown;
  markdown: string;
  outJsonPath?: string;
  outMdPath?: string;
}): { scrubbedReport: unknown; scrubbedMarkdown: string; scrubbedJson: string } {
  const scrubbedReport = options.scrubber.scrubUnknown(options.report);
  const scrubbedJson = options.scrubber.scrub(`${JSON.stringify(scrubbedReport, null, 2)}\n`);
  const scrubbedMarkdown = options.scrubber.scrub(options.markdown);

  if (options.outJsonPath) {
    fs.mkdirSync(path.dirname(path.resolve(options.outJsonPath)), { recursive: true });
    fs.writeFileSync(options.outJsonPath, scrubbedJson, 'utf8');
  }
  if (options.outMdPath) {
    fs.mkdirSync(path.dirname(path.resolve(options.outMdPath)), { recursive: true });
    fs.writeFileSync(options.outMdPath, scrubbedMarkdown, 'utf8');
  }

  return { scrubbedReport, scrubbedMarkdown, scrubbedJson };
}

export function extractDebriefSessionId(
  payload: Record<string, unknown> | null | undefined
): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const nested = payload.session;
  if (nested && typeof nested === 'object') {
    const rec = nested as Record<string, unknown>;
    if (typeof rec.sessionId === 'string' && rec.sessionId.trim()) return rec.sessionId.trim();
    if (typeof rec.id === 'string' && rec.id.trim()) return rec.id.trim();
  }
  if (typeof payload.sessionId === 'string' && payload.sessionId.trim()) {
    return payload.sessionId.trim();
  }
  return null;
}

const PREFERRED_LESSON_ID = 'topic-1-3-lesson-3';
const PREFERRED_TOPIC_TEST_FORM_ID = 'tt-1-3-end';
const PREFERRED_MOCK_FORM_ID = 'mock-exam-1';

export function discoverCourseTargets(
  homeData: Record<string, unknown> | null,
  options?: {
    exam?: string;
    mocksData?: Record<string, unknown> | null;
  }
): {
  lessonId: string;
  topicTestFormId: string;
  mockFormId: string;
} {
  const exam = parseExamOption(options?.exam);
  if (!homeData) {
    throw new Error(
      `Cannot discover course targets for exam "${exam}": Course Home payload is missing.`
    );
  }

  const preferAfTargets = exam === 'ccar-f';
  const domains = Array.isArray(homeData.examDomains)
    ? homeData.examDomains
    : Array.isArray(homeData.domains)
      ? homeData.domains
      : [];
  let firstLessonId: string | null = null;
  let hasPreferredLesson = false;
  let firstTopicTestFormId: string | null = null;
  let hasPreferredTopicTest = false;
  for (const dom of domains) {
    if (!dom || typeof dom !== 'object') continue;
    const topics = Array.isArray((dom as Record<string, unknown>).topics)
      ? ((dom as Record<string, unknown>).topics as Array<Record<string, unknown>>)
      : [];
    for (const topic of topics) {
      if (!topic || typeof topic !== 'object') continue;
      const lessons = Array.isArray(topic.lessons)
        ? (topic.lessons as Array<Record<string, unknown>>)
        : [];
      for (const lesson of lessons) {
        if (!lesson || typeof lesson.lessonId !== 'string' || !lesson.lessonId.trim()) continue;
        if (firstLessonId === null) {
          firstLessonId = lesson.lessonId;
        }
        if (preferAfTargets && lesson.lessonId === PREFERRED_LESSON_ID) {
          hasPreferredLesson = true;
        }
      }
      const tests = Array.isArray(topic.topicTests)
        ? (topic.topicTests as Array<Record<string, unknown>>)
        : [];
      for (const test of tests) {
        if (!test || typeof test.formId !== 'string' || !test.formId.trim()) continue;
        if (firstTopicTestFormId === null) {
          firstTopicTestFormId = test.formId;
        }
        if (preferAfTargets && test.formId === PREFERRED_TOPIC_TEST_FORM_ID) {
          hasPreferredTopicTest = true;
        }
      }
    }
  }

  const lessonId = hasPreferredLesson ? PREFERRED_LESSON_ID : firstLessonId;
  const topicTestFormId = hasPreferredTopicTest
    ? PREFERRED_TOPIC_TEST_FORM_ID
    : firstTopicTestFormId;

  const homeMocks = Array.isArray(homeData.mockExams)
    ? (homeData.mockExams as Array<Record<string, unknown>>)
    : [];
  const fallbackMocks = Array.isArray(options?.mocksData?.mockExams)
    ? (options?.mocksData?.mockExams as Array<Record<string, unknown>>)
    : Array.isArray(options?.mocksData?.mocks)
      ? (options?.mocksData?.mocks as Array<Record<string, unknown>>)
      : [];
  const mocks = homeMocks.length > 0 ? homeMocks : fallbackMocks;
  const publishedMock =
    (preferAfTargets
      ? mocks.find((m) => m && m.isPublished !== false && m.formId === PREFERRED_MOCK_FORM_ID)
      : undefined) ??
    mocks.find((m) => m && m.isPublished !== false && typeof m.formId === 'string' && m.formId.trim()) ??
    mocks.find((m) => m && typeof m.formId === 'string' && m.formId.trim());
  const mockFormId =
    publishedMock && typeof publishedMock.formId === 'string' ? publishedMock.formId : null;

  const missing: string[] = [];
  if (!lessonId) missing.push('lessonId');
  if (!topicTestFormId) missing.push('topicTestFormId');
  if (!mockFormId) missing.push('mockFormId');
  if (missing.length > 0) {
    throw new Error(
      `Missing required course target(s) (${missing.join(', ')}) for exam "${exam}".`
    );
  }

  return {
    lessonId: lessonId!,
    topicTestFormId: topicTestFormId!,
    mockFormId: mockFormId!,
  };
}

export function mergeCitationsIntoMap(
  map: Map<number, CitationRecord>,
  citations: readonly CitationRecord[] | undefined
): void {
  if (!Array.isArray(citations)) return;
  for (const cite of citations) {
    if (cite && typeof cite.index === 'number') {
      map.set(cite.index, cite);
    }
  }
}

export function cacheSurfaceSnapshots(
  map: Map<string, Record<string, unknown>>,
  surfaces: readonly PersistedSurfaceDTO[] | undefined
): void {
  if (!Array.isArray(surfaces)) return;
  for (const surf of surfaces) {
    if (surf?.surfaceId && surf.createSurfaceMessage) {
      map.set(surf.surfaceId, surf.createSurfaceMessage);
    }
  }
}

/**
 * Starts a fresh assessment attempt; if a stale in_progress attempt exists from a
 * previously interrupted run (409 attempt_active), cleanly abandons it and retries once.
 */
export async function startFreshAssessmentAttempt(
  client: PreviewHttpClient,
  formId: string
): Promise<{
  ok: boolean;
  status: number;
  attemptId: string | null;
  firstItemPosition: number;
  firstOptionId: string | null;
  rawText: string;
  data: Record<string, unknown> | null;
}> {
  let res = await client.startAssessment(formId, 'stop_tutor_and_start');
  if (
    res.status === 409 &&
    res.data?.error === 'attempt_active' &&
    res.data.activeAttempt &&
    typeof (res.data.activeAttempt as Record<string, unknown>).attemptId === 'string'
  ) {
    const staleId = String((res.data.activeAttempt as Record<string, unknown>).attemptId);
    await client.abandonAttempt(staleId, true);
    res = await client.startAssessment(formId, 'stop_tutor_and_start');
  }

  const data = res.data;
  const attemptObj = (data?.attempt as Record<string, unknown> | undefined) ?? data ?? undefined;
  const attemptId =
    typeof data?.attemptId === 'string'
      ? data.attemptId
      : typeof attemptObj?.attemptId === 'string'
        ? attemptObj.attemptId
        : null;

  let firstItemPosition = 1;
  let firstOptionId: string | null = null;
  const items = Array.isArray(attemptObj?.items)
    ? (attemptObj.items as Array<Record<string, unknown>>)
    : [];
  if (items.length > 0) {
    if (typeof items[0].itemPosition === 'number') {
      firstItemPosition = items[0].itemPosition;
    }
    const opts = Array.isArray(items[0].options)
      ? (items[0].options as Array<Record<string, unknown>>)
      : [];
    // Prefer second option (B) if present, else first option
    const chosen = opts[1] ?? opts[0];
    if (chosen && typeof chosen.optionId === 'string') {
      firstOptionId = chosen.optionId;
    }
  } else if (attemptId && res.ok) {
    // Fetch attempt detail to discover real opaque optionId if start payload was compact
    const detail = await client.getAttempt(attemptId);
    const detailItems = Array.isArray(detail.data?.items)
      ? (detail.data.items as Array<Record<string, unknown>>)
      : [];
    if (detailItems.length > 0) {
      if (typeof detailItems[0].itemPosition === 'number') {
        firstItemPosition = detailItems[0].itemPosition;
      }
      const opts = Array.isArray(detailItems[0].options)
        ? (detailItems[0].options as Array<Record<string, unknown>>)
        : [];
      const chosen = opts[1] ?? opts[0];
      if (chosen && typeof chosen.optionId === 'string') {
        firstOptionId = chosen.optionId;
      }
    }
  }

  return {
    ok: res.ok,
    status: res.status,
    attemptId,
    firstItemPosition,
    firstOptionId,
    rawText: res.rawText,
    data,
  };
}

/**
 * Extracts dynamic widget RPC arguments directly from an emitted A2UI createSurface
 * dataModel so real LLM-generated ConceptChecks & ScenarioWalkthroughs always use
 * valid option/stage/choice IDs on live Preview deployments.
 */
export function buildDynamicRpcArgs(
  fn: RpcFn,
  a2uiPayload?: DataA2uiPayload
): Record<string, unknown> {
  const createMsg = a2uiPayload?.messages?.find(
    (m) => m && typeof m === 'object' && 'createSurface' in m
  );
  const dataModel = (
    (createMsg?.createSurface as Record<string, unknown> | undefined)?.dataModel ?? {}
  ) as Record<string, unknown>;

  if (fn === 'validateConfig') {
    return {};
  }
  if (fn === 'stepSimulation') {
    return {
      config: {
        requireIdentityGate: true,
        refundThresholdUsd: 500,
        preToolUseAction: 'deny_and_escalate',
        postToolUseNormalize: true,
      },
    };
  }
  if (fn === 'commitScenarioStage') {
    const sw = (dataModel.scenarioWalkthrough ?? dataModel.state ?? {}) as Record<string, unknown>;
    const stages = Array.isArray(sw.stages) ? (sw.stages as Array<Record<string, unknown>>) : [];
    const firstStage = stages[0];
    const stageId =
      typeof sw.currentStageId === 'string'
        ? sw.currentStageId
        : typeof firstStage?.stageId === 'string'
          ? firstStage.stageId
          : 'stage_1';
    const choices = Array.isArray(firstStage?.choices)
      ? (firstStage.choices as Array<Record<string, unknown>>)
      : [];
    const choiceId =
      typeof choices[0]?.choiceId === 'string' ? choices[0].choiceId : 'choice_hook';
    return { stageId, choiceId };
  }

  // checkConceptAnswer
  const cc = (dataModel.conceptCheck ?? dataModel.state ?? {}) as Record<string, unknown>;
  const options = Array.isArray(cc.options) ? (cc.options as Array<Record<string, unknown>>) : [];
  const firstOptId =
    typeof options[0]?.id === 'string' ? options[0].id : 'opt_a';
  return { selectedOptionId: firstOptId };
}
