import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { UIMessage } from 'ai';
import {
  type CitationRecord,
  type ConceptCheckGradingResult,
  type DataA2uiPayload,
  type DataCitationPayload,
  type DataTelemetryPayload,
  type DataWidgetFallbackPayload,
  type PersistedSurfaceDTO,
  type ReasoningEffort,
  type RpcRequest,
  type RpcResponse,
  type SessionStateResponse,
  type SimulationRunResult,
  type SurfaceProjection,
  type SurfaceStatePatchRequest,
  type SurfaceStatePatchResponse,
  type TutorRequestBody,
  type WidgetActionEvent,
} from '../src/lib/contracts';
import { isApprovedCitationUrl } from '../src/lib/pinecone/corpus-manifest';

// ============================================================================
// 1. Environment & CLI Configuration (Zero Secret Leakage)
// ============================================================================

const SECRET_ENV_KEYS = [
  'WORKOS_API_KEY',
  'TEST_LEARNER_PASSWORD',
  'VERCEL_PROTECTION_BYPASS',
  'DATABASE_URL',
  'DATABASE_URL_UNPOOLED',
  'PINECONE_API_KEY',
  'LITHOS_API_KEY',
  'LITHOSAI_API_KEY',
  'OPENAI_API_KEY',
] as const;

function loadDotEnv(): void {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  for (const rawLine of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
    const eq = withoutExport.indexOf('=');
    if (eq === -1) continue;
    const key = withoutExport.slice(0, eq).trim();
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

type BenchmarkMode = 'low' | 'none' | 'low-fast' | 'none-fast';

interface CliConfig {
  baseUrl: string;
  isLocalhost: boolean;
  trials: number;
  modes: BenchmarkMode[];
  coldStarts: number;
  runColdStarts: boolean;
  runIdleCheck: boolean;
  bypassToken?: string;
}

const VALID_MODES = new Set<BenchmarkMode>(['low', 'none', 'low-fast', 'none-fast']);

function parseModeSpec(mode: BenchmarkMode): {
  reasoningEffort: ReasoningEffort;
  modelVariant: 'base' | 'fast';
} {
  switch (mode) {
    case 'low':
      return { reasoningEffort: 'low', modelVariant: 'base' };
    case 'none':
      return { reasoningEffort: 'none', modelVariant: 'base' };
    case 'low-fast':
      return { reasoningEffort: 'low', modelVariant: 'fast' };
    case 'none-fast':
      return { reasoningEffort: 'none', modelVariant: 'fast' };
  }
}

function parseCliArgs(argv: string[]): CliConfig {
  let baseUrl = 'http://localhost:3000';
  let trials = 20;
  let modesRaw = 'low,none';
  let coldStarts = 3;
  let runColdStartsFlag = false;
  let runIdleCheck = false;
  let bypassToken = process.env.VERCEL_PROTECTION_BYPASS || undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eqIdx = arg.indexOf('=');
    const key = eqIdx !== -1 ? arg.slice(0, eqIdx) : arg;
    const inlineVal = eqIdx !== -1 ? arg.slice(eqIdx + 1) : undefined;
    const nextVal = () => {
      if (inlineVal !== undefined) return inlineVal;
      const v = argv[++i];
      if (v === undefined) throw new Error(`Missing value for ${key}`);
      return v;
    };

    switch (key) {
      case '--base-url':
        baseUrl = nextVal().replace(/\/+$/, '');
        break;
      case '--trials': {
        const parsed = Number.parseInt(nextVal(), 10);
        if (!Number.isFinite(parsed) || parsed < 1) {
          throw new Error(`Invalid --trials value`);
        }
        trials = parsed;
        break;
      }
      case '--modes':
        modesRaw = nextVal();
        break;
      case '--cold-starts': {
        const parsed = Number.parseInt(nextVal(), 10);
        if (!Number.isFinite(parsed) || parsed < 0) {
          throw new Error(`Invalid --cold-starts value`);
        }
        coldStarts = parsed;
        break;
      }
      case '--run-cold-starts':
        runColdStartsFlag = true;
        break;
      case '--run-idle-check':
        runIdleCheck = true;
        break;
      case '--bypass-token':
        bypassToken = nextVal();
        break;
      case '--help':
      case '-h':
        console.log(
          [
            'Usage: tsx scripts/run-benchmark.ts [options]',
            '  --base-url <url>      Target base URL (default: http://localhost:3000)',
            '  --trials <n>          Live turns per mode in Suite C (default: 20)',
            '  --modes <csv>         Modes: low,none,low-fast,none-fast (default: low,none)',
            '  --cold-starts <n>     Cold-start probes when remote or --run-cold-starts (default: 3)',
            '  --run-cold-starts     Force cold-start probes on localhost',
            '  --run-idle-check      Run 305s Neon Fluid Compute idle wake check',
            '  --bypass-token <tok>  Vercel protection bypass token (or VERCEL_PROTECTION_BYPASS env)',
          ].join('\n')
        );
        process.exit(0);
      default:
        throw new Error(`Unknown CLI flag: ${arg}`);
    }
  }

  const modes = modesRaw
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean) as BenchmarkMode[];
  if (modes.length === 0 || modes.some((m) => !VALID_MODES.has(m))) {
    throw new Error(`Invalid --modes "${modesRaw}". Expected csv of low,none,low-fast,none-fast.`);
  }

  const parsedUrl = new URL(baseUrl);
  const isLocalhost =
    parsedUrl.hostname === 'localhost' ||
    parsedUrl.hostname === '127.0.0.1' ||
    parsedUrl.hostname === '::1';

  return {
    baseUrl,
    isLocalhost,
    trials,
    modes,
    coldStarts,
    runColdStarts: (runColdStartsFlag || !isLocalhost) && coldStarts > 0,
    runIdleCheck,
    bypassToken: bypassToken?.trim() || undefined,
  };
}

const runtimeSecrets = new Set<string>();

function registerSecret(val: string | undefined): void {
  if (val && val.length >= 4) runtimeSecrets.add(val);
}

function sanitizeText(input: string): string {
  let out = input;
  for (const k of SECRET_ENV_KEYS) {
    const v = process.env[k];
    if (v && v.length >= 4) {
      out = out.split(v).join('[REDACTED]');
    }
  }
  for (const s of runtimeSecrets) {
    out = out.split(s).join('[REDACTED]');
  }
  return out;
}

// ============================================================================
// 2. Real WorkOS Staging Auth (ZERO Auth Bypass)
// ============================================================================

interface WorkOsTokenState {
  accessToken: string;
  refreshToken?: string;
  expiresAtMs: number;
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

class WorkOsAuthManager {
  private state: WorkOsTokenState | null = null;
  private inflight: Promise<string> | null = null;

  private getCredentials() {
    const clientId = process.env.WORKOS_CLIENT_ID;
    const clientSecret = process.env.WORKOS_API_KEY;
    const email = process.env.TEST_LEARNER_EMAIL;
    const password = process.env.TEST_LEARNER_PASSWORD;
    if (!clientId || !clientSecret || !email || !password) {
      throw new Error(
        'Missing WorkOS staging credentials: WORKOS_CLIENT_ID, WORKOS_API_KEY, TEST_LEARNER_EMAIL, TEST_LEARNER_PASSWORD are required.'
      );
    }
    return { clientId, clientSecret, email, password };
  }

  async getAccessToken(forceRefresh = false): Promise<string> {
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
    const { clientId, clientSecret, email, password } = this.getCredentials();

    if (!forceRefresh && this.state?.refreshToken) {
      try {
        const refreshed = await this.callTokenEndpoint({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: 'refresh_token',
          refresh_token: this.state.refreshToken,
        });
        this.state = refreshed;
        return refreshed.accessToken;
      } catch {
        // Fall back to password grant
      }
    }

    const fresh = await this.callTokenEndpoint({
      client_id: clientId,
      client_secret: clientSecret,
      grant_type: 'password',
      email,
      password,
    });
    this.state = fresh;
    return fresh.accessToken;
  }

  private async callTokenEndpoint(body: Record<string, string>): Promise<WorkOsTokenState> {
    const res = await fetch('https://api.workos.com/user_management/authenticate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const errText = sanitizeText(await res.text());
      throw new Error(`WorkOS authenticate failed (${res.status}): ${errText.slice(0, 300)}`);
    }
    const json = (await res.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
    };
    if (!json.access_token) {
      throw new Error('WorkOS authenticate response did not include access_token');
    }
    registerSecret(json.access_token);
    if (json.refresh_token) registerSecret(json.refresh_token);

    const jwtExp = decodeJwtExpMs(json.access_token);
    const ttlMs = typeof json.expires_in === 'number' ? json.expires_in * 1000 : 240_000;
    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresAtMs: jwtExp ?? Date.now() + ttlMs,
    };
  }
}

// ============================================================================
// 3. HTTP Client & AI SDK v7 UIMessageStream SSE Parser
// ============================================================================

interface ParsedTutorStream {
  status: number;
  xVercelId: string | null;
  ttfcMs: number | null;
  ttfpMs: number | null;
  totalMs: number;
  text: string;
  a2uiParts: DataA2uiPayload[];
  citationParts: DataCitationPayload[];
  telemetryParts: DataTelemetryPayload[];
  fallbackParts: DataWidgetFallbackPayload[];
  toolCalls: Array<{ toolCallId: string; toolName: string; input: unknown }>;
  toolOutputs: Array<{ toolCallId: string; output: unknown }>;
  streamErrors: string[];
  rawWireText: string;
  aborted: boolean;
  chunksReceived: number;
}

class ApiClient {
  constructor(
    private readonly config: CliConfig,
    private readonly auth: WorkOsAuthManager
  ) {}

  private buildBypassHeaders(): Record<string, string> {
    if (!this.config.bypassToken) return {};
    return {
      'x-vercel-protection-bypass': this.config.bypassToken,
    };
  }

  async rawFetch(
    pathname: string,
    init: RequestInit & { authenticated?: boolean; timeoutMs?: number } = {}
  ): Promise<Response> {
    const { authenticated = true, headers: extraHeaders, timeoutMs = 45_000, ...rest } = init;
    const url = `${this.config.baseUrl}${pathname}`;

    const doRequest = async (forceRefresh: boolean) => {
      const headers: Record<string, string> = {
        ...this.buildBypassHeaders(),
        ...(extraHeaders as Record<string, string> | undefined),
      };
      if (authenticated) {
        const token = await this.auth.getAccessToken(forceRefresh);
        headers.authorization = `Bearer ${token}`;
      }
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const signal = rest.signal
        ? AbortSignal.any([rest.signal, timeoutSignal])
        : timeoutSignal;
      return fetch(url, { ...rest, headers, signal });
    };

    const runWithTransientRetry = async (forceRefresh: boolean) => {
      try {
        return await doRequest(forceRefresh);
      } catch (err) {
        const isUserAbort = Boolean(rest.signal?.aborted);
        const method = (rest.method ?? 'GET').toUpperCase();
        // Only retry idempotent GET/HEAD on transient network drops; never retry POST /api/tutor
        if (isUserAbort || (method !== 'GET' && method !== 'HEAD')) throw err;
        await sleep(500);
        return await doRequest(forceRefresh);
      }
    };

    let res = await runWithTransientRetry(false);
    if (authenticated && res.status === 401) {
      await res.text().catch(() => '');
      res = await runWithTransientRetry(true);
    }
    return res;
  }

  async jsonRequest<T>(
    pathname: string,
    init: RequestInit & { authenticated?: boolean; allowedStatuses?: number[] } = {}
  ): Promise<{ status: number; data: T; xVercelId: string | null; elapsedMs: number }> {
    const { allowedStatuses = [200], ...fetchInit } = init;
    const t0 = performance.now();
    const res = await this.rawFetch(pathname, {
      ...fetchInit,
      headers: {
        'content-type': 'application/json',
        ...(fetchInit.headers as Record<string, string> | undefined),
      },
    });
    const elapsedMs = Math.round(performance.now() - t0);
    const xVercelId = res.headers.get('x-vercel-id');
    const bodyText = await res.text();
    if (!allowedStatuses.includes(res.status)) {
      throw new Error(
        `HTTP ${res.status} on ${fetchInit.method ?? 'GET'} ${pathname}: ${sanitizeText(bodyText).slice(0, 400)}`
      );
    }
    let data: T;
    try {
      data = JSON.parse(bodyText) as T;
    } catch {
      throw new Error(
        `Invalid JSON from ${pathname} (status ${res.status}): ${sanitizeText(bodyText).slice(0, 300)}`
      );
    }
    return { status: res.status, data, xVercelId, elapsedMs };
  }

  async getHealth(): Promise<{ status: number; data: Record<string, unknown>; xVercelId: string | null; elapsedMs: number }> {
    return this.jsonRequest<Record<string, unknown>>('/api/health', {
      method: 'GET',
      authenticated: false,
    });
  }

  async getSession(sessionId?: string): Promise<{ data: SessionStateResponse; xVercelId: string | null; elapsedMs: number }> {
    const q = sessionId
      ? `?sessionId=${encodeURIComponent(sessionId)}`
      : `?lessonId=${encodeURIComponent('topic-1-3-lesson-3')}`;
    const res = await this.jsonRequest<SessionStateResponse>(`/api/lesson/session${q}`, {
      method: 'GET',
      authenticated: true,
    });
    return { data: res.data, xVercelId: res.xVercelId, elapsedMs: res.elapsedMs };
  }

  async resetSession(reasoningEffort: ReasoningEffort): Promise<SessionStateResponse> {
    const res = await this.jsonRequest<SessionStateResponse>('/api/lesson/session', {
      method: 'POST',
      authenticated: true,
      body: JSON.stringify({ action: 'reset', reasoningEffort }),
    });
    return res.data;
  }

  async patchSurfaceState(
    surfaceId: string,
    req: SurfaceStatePatchRequest,
    allowedStatuses: number[] = [200]
  ): Promise<{ status: number; data: SurfaceStatePatchResponse; elapsedMs: number }> {
    const res = await this.jsonRequest<SurfaceStatePatchResponse>(
      `/api/a2ui/surfaces/${encodeURIComponent(surfaceId)}/state`,
      {
        method: 'PATCH',
        authenticated: true,
        allowedStatuses,
        body: JSON.stringify(req),
      }
    );
    return { status: res.status, data: res.data, elapsedMs: res.elapsedMs };
  }

  async callRpc(req: RpcRequest): Promise<{ data: RpcResponse; elapsedMs: number }> {
    const res = await this.jsonRequest<RpcResponse>('/api/a2ui/rpc', {
      method: 'POST',
      authenticated: true,
      body: JSON.stringify(req),
    });
    return { data: res.data, elapsedMs: res.elapsedMs };
  }

  async streamTutor(
    body: TutorRequestBody,
    options?: { abortAfterFirstChunkMs?: number }
  ): Promise<ParsedTutorStream> {
    const controller = new AbortController();
    const t0 = performance.now();
    let ttfcMs: number | null = null;
    let ttfpMs: number | null = null;
    let text = '';
    const a2uiParts: DataA2uiPayload[] = [];
    const citationParts: DataCitationPayload[] = [];
    const telemetryParts: DataTelemetryPayload[] = [];
    const fallbackParts: DataWidgetFallbackPayload[] = [];
    const toolCalls: Array<{ toolCallId: string; toolName: string; input: unknown }> = [];
    const toolOutputs: Array<{ toolCallId: string; output: unknown }> = [];
    const streamErrors: string[] = [];
    let rawWireText = '';
    let chunksReceived = 0;
    let aborted = false;
    let abortTimer: ReturnType<typeof setTimeout> | null = null;

    const res = await this.rawFetch('/api/tutor', {
      method: 'POST',
      authenticated: true,
      timeoutMs: 90_000,
      signal: controller.signal,
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
      },
      body: JSON.stringify(body),
    });

    const xVercelId = res.headers.get('x-vercel-id');

    if (!res.ok) {
      const errBody = sanitizeText(await res.text());
      throw new Error(`POST /api/tutor failed (${res.status}): ${errBody.slice(0, 500)}`);
    }
    if (!res.body) {
      throw new Error('POST /api/tutor returned empty response body');
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let streamDone = false;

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
        return;
      }

      chunksReceived++;
      if (options?.abortAfterFirstChunkMs !== undefined && !abortTimer) {
        abortTimer = setTimeout(() => {
          aborted = true;
          controller.abort();
        }, options.abortAfterFirstChunkMs);
      }

      const type = String(chunk.type ?? '');
      if (type === 'text-delta') {
        const delta = String(chunk.delta ?? chunk.textDelta ?? '');
        if (delta.length > 0 && ttfcMs === null) {
          ttfcMs = Math.round(performance.now() - t0);
        }
        text += delta;
      } else if (type === 'data-a2ui') {
        if (ttfpMs === null) {
          ttfpMs = Math.round(performance.now() - t0);
        }
        if (chunk.data && typeof chunk.data === 'object') {
          a2uiParts.push(chunk.data as DataA2uiPayload);
        }
      } else if (type === 'data-citation') {
        if (chunk.data && typeof chunk.data === 'object') {
          citationParts.push(chunk.data as DataCitationPayload);
        }
      } else if (type === 'data-telemetry') {
        if (chunk.data && typeof chunk.data === 'object') {
          telemetryParts.push(chunk.data as DataTelemetryPayload);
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
      } else if (type === 'finish') {
        streamDone = true;
      } else if (type === 'error') {
        streamErrors.push(String(chunk.errorText ?? 'unknown stream error'));
      }
    };

    try {
      while (!streamDone) {
        let idleTimer: ReturnType<typeof setTimeout> | null = null;
        const chunkRead = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            idleTimer = setTimeout(
              () => reject(new Error('SSE stream chunk idle timeout (35s)')),
              35_000
            );
          }),
        ]).finally(() => {
          if (idleTimer) clearTimeout(idleTimer);
        });
        const { done, value } = chunkRead;
        if (done) break;
        const decoded = decoder.decode(value, { stream: true });
        rawWireText += decoded;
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
        throw err;
      }
    } finally {
      if (abortTimer) clearTimeout(abortTimer);
      await reader.cancel().catch(() => {});
    }

    return {
      status: res.status,
      xVercelId,
      ttfcMs,
      ttfpMs,
      totalMs: Math.round(performance.now() - t0),
      text,
      a2uiParts,
      citationParts,
      telemetryParts,
      fallbackParts,
      toolCalls,
      toolOutputs,
      streamErrors,
      rawWireText,
      aborted,
      chunksReceived,
    };
  }
}

// ============================================================================
// 4. Inspection & Assertion Helpers
// ============================================================================

function makeUserMessage(text: string): UIMessage {
  return {
    id: `msg_${crypto.randomBytes(6).toString('hex')}`,
    role: 'user',
    parts: [{ type: 'text', text }],
  };
}

function buildSurfaceProjections(surfaces: PersistedSurfaceDTO[]): SurfaceProjection[] {
  return surfaces.map((s) => ({
    surfaceId: s.surfaceId,
    widgetKind: s.widgetKind,
    placement: s.placement,
    revision: s.revision,
    summary: extractSurfaceDataModel(s.createSurfaceMessage) ?? {},
  }));
}

function extractSurfaceDataModel(obj: unknown): Record<string, unknown> | null {
  if (!obj || typeof obj !== 'object') return null;
  const rec = obj as Record<string, unknown>;
  if (rec.createSurface && typeof rec.createSurface === 'object' && !Array.isArray(rec.createSurface)) {
    const cs = rec.createSurface as Record<string, unknown>;
    if (cs.dataModel && typeof cs.dataModel === 'object' && !Array.isArray(cs.dataModel)) {
      return cs.dataModel as Record<string, unknown>;
    }
  }
  if (rec.dataModel && typeof rec.dataModel === 'object' && !Array.isArray(rec.dataModel)) {
    return rec.dataModel as Record<string, unknown>;
  }
  if (rec.simulation && typeof rec.simulation === 'object') {
    return rec;
  }
  return rec;
}

function findDeepProperty(obj: unknown, key: string): unknown {
  if (obj === null || obj === undefined || typeof obj !== 'object') return undefined;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      const found = findDeepProperty(item, key);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  const rec = obj as Record<string, unknown>;
  if (Object.prototype.hasOwnProperty.call(rec, key)) {
    return rec[key];
  }
  for (const val of Object.values(rec)) {
    const found = findDeepProperty(val, key);
    if (found !== undefined) return found;
  }
  return undefined;
}

function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s)\]>"'`]+/g) ?? [];
  return matches.map((u) => u.replace(/[.,;:!?]+$/, ''));
}

function extractCitationIndices(text: string): number[] {
  const indices: number[] = [];
  const re = /\[(\d+)\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    indices.push(Number.parseInt(m[1], 10));
  }
  return [...new Set(indices)];
}

function verifyGrounding(
  stream: ParsedTutorStream,
  sessionCitations: CitationRecord[]
): {
  ok: boolean;
  unapprovedUrls: string[];
  invalidCitationIndices: number[];
  proseUrls: string[];
  citedIndices: number[];
} {
  const unapprovedUrls: string[] = [];

  for (const c of sessionCitations) {
    if (!isApprovedCitationUrl(c.citationUrl)) {
      unapprovedUrls.push(c.citationUrl);
    }
  }
  for (const cp of stream.citationParts) {
    for (const c of cp.citations ?? []) {
      if (!isApprovedCitationUrl(c.citationUrl)) {
        unapprovedUrls.push(c.citationUrl);
      }
    }
  }

  const proseUrls = extractUrls(stream.text);
  for (const u of proseUrls) {
    if (!isApprovedCitationUrl(u)) {
      unapprovedUrls.push(u);
    }
  }

  const a2uiUrls = extractUrls(JSON.stringify(stream.a2uiParts)).filter(
    (u) =>
      !u.startsWith('https://introspect.app/catalogs/') &&
      !u.startsWith('https://a2ui.org/')
  );
  for (const u of a2uiUrls) {
    if (!isApprovedCitationUrl(u)) {
      unapprovedUrls.push(u);
    }
  }

  const validIndices = new Set<number>(sessionCitations.map((c) => c.index));
  for (const cp of stream.citationParts) {
    for (const c of cp.citations ?? []) {
      validIndices.add(c.index);
    }
  }

  const citedIndices = extractCitationIndices(stream.text);
  const invalidCitationIndices = citedIndices.filter((idx) => !validIndices.has(idx));

  return {
    ok: unapprovedUrls.length === 0 && invalidCitationIndices.length === 0,
    unapprovedUrls: [...new Set(unapprovedUrls)],
    invalidCitationIndices,
    proseUrls,
    citedIndices,
  };
}

function findUnpairedToolCalls(messages: UIMessage[]): Array<{ messageId: string; type: string; state?: string }> {
  const unpaired: Array<{ messageId: string; type: string; state?: string }> = [];
  const terminalStates = new Set(['output-available', 'output-error', 'output-denied']);
  for (const msg of messages) {
    for (const part of msg.parts ?? []) {
      const p = part as unknown as { type?: string; state?: string };
      if (typeof p.type === 'string' && (p.type.startsWith('tool-') || p.type === 'dynamic-tool')) {
        if (!p.state || !terminalStates.has(p.state)) {
          unpaired.push({ messageId: msg.id, type: p.type, state: p.state });
        }
      }
    }
  }
  return unpaired;
}

function checkConceptCheckLeakage(rawWireText: string, surface: PersistedSurfaceDTO | undefined): string[] {
  const leaks: string[] = [];
  const wirePatterns: Array<[string, RegExp]> = [
    ['sse:answer_key', /answer_key/i],
    ['sse:correctOptionId', /correctOptionId/],
    ['sse:rationale_json_key', /"rationale"\s*:/],
    ['sse:server_secrets', /server_secrets/],
  ];
  for (const [label, re] of wirePatterns) {
    if (re.test(rawWireText)) leaks.push(label);
  }
  if (surface) {
    const surfaceJson = JSON.stringify(surface);
    const surfacePatterns: Array<[string, RegExp]> = [
      ['surface:answer_key', /answer_key/i],
      ['surface:correctOptionId', /correctOptionId/],
      ['surface:rationale', /"rationale"\s*:/],
      ['surface:server_secrets', /server_secrets/],
    ];
    for (const [label, re] of surfacePatterns) {
      if (re.test(surfaceJson)) leaks.push(label);
    }
  }
  return leaks;
}

function extractConceptCheckOptionIds(surface: PersistedSurfaceDTO | undefined): string[] {
  if (!surface) return [];
  const options = findDeepProperty(surface.createSurfaceMessage, 'options');
  if (!Array.isArray(options)) return [];
  return options
    .map((o) => (o && typeof o === 'object' ? (o as { id?: unknown }).id : undefined))
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function median(values: number[]): number {
  return percentile(values, 50);
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(4));
}

function isIad1VercelId(xVercelId: string | null | undefined): boolean {
  return Boolean(xVercelId && /(^|::)iad1::/.test(xVercelId));
}

function assertCondition(cond: boolean, message: string): void {
  if (!cond) throw new Error(`Assertion failed: ${message}`);
}

// ============================================================================
// 5. Suite A: 4-Phase Full Functional & Recovery Verification
// ============================================================================

interface SuiteACheckResult {
  name: string;
  passed: boolean;
  detail: string;
  metrics?: Record<string, unknown>;
}

interface SuiteAResult {
  passed: boolean;
  checks: SuiteACheckResult[];
  xVercelIds: string[];
}

async function runSuiteA(client: ApiClient, config: CliConfig): Promise<SuiteAResult> {
  const checks: SuiteACheckResult[] = [];
  const xVercelIds = new Set<string>();
  const recordCheck = (name: string, passed: boolean, detail: string, metrics?: Record<string, unknown>) => {
    checks.push({ name, passed, detail, metrics });
    console.log(`  [${passed ? 'PASS' : 'FAIL'}] ${name}: ${detail}`);
  };

  let sessionId = '';
  let simSurfaceId = '';
  let simRevision = 1;
  let conceptSurfaceId = '';
  let conceptSelectedOptionId = 'opt_a';
  let preloadCitationCount = 0;

  // --- Phase 0: Health & Auth Gate ---
  try {
    const health = await client.getHealth();
    if (health.xVercelId) xVercelIds.add(health.xVercelId);
    const dbOk = health.data.dbOk === true;
    const regionPass =
      config.isLocalhost ||
      isIad1VercelId(health.xVercelId) ||
      health.data.region === 'iad1';
    recordCheck(
      'phase0_health_and_region',
      health.status === 200 && dbOk && regionPass,
      `status=${health.status}, dbOk=${String(health.data.dbOk)}, x-vercel-id=${health.xVercelId ?? 'none'}`,
      { elapsedMs: health.elapsedMs, region: health.data.region }
    );
  } catch (err) {
    recordCheck('phase0_health_and_region', false, sanitizeText(String(err)));
  }

  try {
    const unauthRes = await client.rawFetch('/api/lesson/session', {
      method: 'GET',
      authenticated: false,
    });
    await unauthRes.text().catch(() => '');
    recordCheck(
      'phase0_unauthenticated_401',
      unauthRes.status === 401,
      `unauthenticated GET /api/lesson/session -> HTTP ${unauthRes.status}`
    );
  } catch (err) {
    recordCheck('phase0_unauthenticated_401', false, sanitizeText(String(err)));
  }

  // --- Phase 1: Session Init + Turn 1 ---
  try {
    const session = await client.resetSession('low');
    sessionId = session.sessionId;
    assertCondition(session.lessonId === 'topic-1-3-lesson-3', `unexpected lessonId=${session.lessonId}`);
    preloadCitationCount = session.citations.length;
    const allApproved = session.citations.every((c) => isApprovedCitationUrl(c.citationUrl));
    recordCheck(
      'phase1_session_reset_preload',
      preloadCitationCount >= 4 && allApproved,
      `sessionId=${sessionId}, preloadCitations=${preloadCitationCount}, allApproved=${allApproved}`,
      { preloadPineconeMs: session.preloadPineconeMs, region: session.region }
    );

    const turn1 = await client.streamTutor({
      sessionId,
      reasoningEffort: 'low',
      modelVariant: 'base',
      submissionId: 'sub_suite_a_turn1',
      messages: [
        ...session.messages,
        makeUserMessage(
          'Let us start Topic 1.3 Lesson 3! Please open the Exercise 1 hooks simulation lab on the Stage and briefly summarize the customer support policy rules with official citations.'
        ),
      ],
      surfaceProjections: buildSurfaceProjections(session.surfaces),
    });
    if (turn1.xVercelId) xVercelIds.add(turn1.xVercelId);

    const afterTurn1 = (await client.getSession(sessionId)).data;
    const simSurface = afterTurn1.surfaces.find(
      (s) => s.widgetKind === 'simulation_lab' && s.placement === 'stage'
    );
    if (simSurface) {
      simSurfaceId = simSurface.surfaceId;
      simRevision = simSurface.revision;
    }

    const grounding = verifyGrounding(turn1, afterTurn1.citations);
    const hasHookArchetype =
      JSON.stringify(simSurface?.createSurfaceMessage ?? turn1.a2uiParts).includes('hook_lifecycle');
    const telemetry = turn1.telemetryParts.at(-1);
    const ok =
      Boolean(simSurface) &&
      hasHookArchetype &&
      grounding.ok &&
      grounding.citedIndices.length >= 1 &&
      turn1.streamErrors.length === 0;

    recordCheck(
      'phase1_turn1_stage_simulation_open',
      ok,
      `simSurfaceId=${simSurfaceId || 'missing'}, hook_lifecycle=${hasHookArchetype}, cited=${grounding.citedIndices.length}, unapproved=${grounding.unapprovedUrls.length}`,
      {
        ttfcMs: turn1.ttfcMs,
        ttfpMs: turn1.ttfpMs,
        totalMs: turn1.totalMs,
        serverOverheadMs: telemetry?.serverOverheadMs ?? null,
      }
    );
  } catch (err) {
    recordCheck('phase1_turn1_stage_simulation_open', false, sanitizeText(String(err)));
  }

  // --- Phase 2: Local Draft + Conflict 409 + Deterministic RPC + Idempotency + Checkpoint Patch + Inline ConceptCheck ---
  const targetDraft = {
    requireIdentityGate: true,
    refundThresholdUsd: 500,
    preToolUseAction: 'deny_and_escalate' as const,
    postToolUseNormalize: true,
    handoffFields: {
      customerId: true,
      rootCause: true,
      refundAmount: true,
      recommendedAction: true,
    },
    learnerNotes: 'PROTO_SENTINEL_NOTE_12345',
  };

  try {
    assertCondition(Boolean(simSurfaceId), 'simSurfaceId missing from Phase 1');

    // Stale expectedRevision -> HTTP 409 check (always valid positive int != simRevision)
    const staleRev = simRevision > 1 ? simRevision - 1 : simRevision + 99;
    const conflictRes = await client.patchSurfaceState(
      simSurfaceId,
      {
        sessionId,
        expectedRevision: staleRev,
        draftPatch: { refundThresholdUsd: 999 },
      },
      [409]
    );
    recordCheck(
      'phase2_patch_stale_revision_409',
      conflictRes.status === 409,
      `stale expectedRevision returned HTTP ${conflictRes.status}`
    );

    // Valid draft PATCH
    const patchRes = await client.patchSurfaceState(simSurfaceId, {
      sessionId,
      expectedRevision: simRevision,
      draftPatch: targetDraft,
    });
    simRevision = patchRes.data.revision;
    const savedNotes = findDeepProperty(patchRes.data.surface.createSurfaceMessage, 'learnerNotes');
    const savedThreshold = findDeepProperty(
      patchRes.data.surface.createSurfaceMessage,
      'refundThresholdUsd'
    );
    recordCheck(
      'phase2_patch_learner_draft',
      patchRes.data.ok && savedNotes === 'PROTO_SENTINEL_NOTE_12345' && savedThreshold === 500,
      `revision=${simRevision}, learnerNotes=${String(savedNotes)}, refundThresholdUsd=${String(savedThreshold)}`,
      { elapsedMs: patchRes.elapsedMs }
    );
  } catch (err) {
    recordCheck('phase2_patch_learner_draft', false, sanitizeText(String(err)));
  }

  try {
    assertCondition(Boolean(simSurfaceId), 'simSurfaceId missing');
    const rpc1 = await client.callRpc({
      sessionId,
      surfaceId: simSurfaceId,
      submissionId: 'sub_sim_1',
      fn: 'stepSimulation',
      args: {},
    });
    const simResult = rpc1.data.result as SimulationRunResult;
    simRevision = rpc1.data.revision;

    const rpcDup = await client.callRpc({
      sessionId,
      surfaceId: simSurfaceId,
      submissionId: 'sub_sim_1',
      fn: 'stepSimulation',
      args: {},
    });
    const dupResult = rpcDup.data.result as SimulationRunResult;

    const rpcOk =
      rpc1.data.ok === true &&
      rpc1.data.idempotentReplay === false &&
      simResult.passed === true &&
      simResult.score === 4 &&
      rpcDup.data.idempotentReplay === true &&
      JSON.stringify(simResult) === JSON.stringify(dupResult);

    recordCheck(
      'phase2_rpc_stepSimulation_and_idempotency',
      rpcOk,
      `rpcMs=${rpc1.data.rpcMs}, passed=${simResult.passed}, score=${simResult.score}/${simResult.maxScore}, replay=${rpcDup.data.idempotentReplay}`,
      { rpcMs: rpc1.data.rpcMs, httpElapsedMs: rpc1.elapsedMs }
    );
  } catch (err) {
    recordCheck('phase2_rpc_stepSimulation_and_idempotency', false, sanitizeText(String(err)));
  }

  try {
    assertCondition(Boolean(simSurfaceId), 'simSurfaceId missing');
    const preTurn2 = (await client.getSession(sessionId)).data;
    const widgetEvent: WidgetActionEvent = {
      name: 'review_simulation_checkpoint',
      surfaceId: simSurfaceId,
      sourceComponentId: 'sim_lab_root',
      submissionId: 'sub_chk_1',
      context: {
        passed: true,
        score: 4,
        maxScore: 4,
        refundThresholdUsd: 500,
        learnerNotes: 'PROTO_SENTINEL_NOTE_12345',
      },
    };

    const turn2 = await client.streamTutor({
      sessionId,
      reasoningEffort: 'low',
      modelVariant: 'base',
      submissionId: 'sub_suite_a_turn2',
      widgetEvent,
      surfaceProjections: buildSurfaceProjections(preTurn2.surfaces),
      messages: [
        ...preTurn2.messages,
        makeUserMessage(
          'I completed the simulation checkpoint (score 4/4). Please annotate the Stage simulation lab with a short review badge/note using patch_widget without overwriting my learnerNotes or refundThresholdUsd, and give me one inline Concept Check question using emit_concept_check.'
        ),
      ],
    });
    if (turn2.xVercelId) xVercelIds.add(turn2.xVercelId);

    const postTurn2 = (await client.getSession(sessionId)).data;
    const simAfter = postTurn2.surfaces.find((s) => s.surfaceId === simSurfaceId);
    const conceptSurface = postTurn2.surfaces.find(
      (s) => s.widgetKind === 'concept_check' && s.placement === 'inline'
    );
    if (conceptSurface) {
      conceptSurfaceId = conceptSurface.surfaceId;
      const optIds = extractConceptCheckOptionIds(conceptSurface);
      if (optIds.length > 0) conceptSelectedOptionId = optIds[0];
    }

    const preservedNotes = findDeepProperty(simAfter?.createSurfaceMessage, 'learnerNotes');
    const preservedThreshold = findDeepProperty(
      simAfter?.createSurfaceMessage,
      'refundThresholdUsd'
    );
    const leaks = checkConceptCheckLeakage(turn2.rawWireText, conceptSurface);
    const grounding = verifyGrounding(turn2, postTurn2.citations);

    const ok =
      preservedNotes === 'PROTO_SENTINEL_NOTE_12345' &&
      preservedThreshold === 500 &&
      Boolean(conceptSurface) &&
      leaks.length === 0 &&
      grounding.ok &&
      turn2.streamErrors.length === 0;

    recordCheck(
      'phase2_turn2_patch_preserve_and_concept_check_no_leak',
      ok,
      `notesPreserved=${preservedNotes === 'PROTO_SENTINEL_NOTE_12345'}, thresholdPreserved=${preservedThreshold === 500}, conceptSurface=${conceptSurfaceId || 'missing'}, leaks=${leaks.join(',') || 'none'}`,
      { ttfcMs: turn2.ttfcMs, ttfpMs: turn2.ttfpMs, totalMs: turn2.totalMs }
    );
  } catch (err) {
    recordCheck('phase2_turn2_patch_preserve_and_concept_check_no_leak', false, sanitizeText(String(err)));
  }

  // --- Phase 3 (3 Separate Turns) ---
  // Turn 3a: checkConceptAnswer RPC + idempotency + Tutor coaching turn
  try {
    assertCondition(Boolean(conceptSurfaceId), 'conceptSurfaceId missing from Phase 2');
    const ccRpc1 = await client.callRpc({
      sessionId,
      surfaceId: conceptSurfaceId,
      submissionId: 'sub_cc_1',
      fn: 'checkConceptAnswer',
      args: { selectedOptionId: conceptSelectedOptionId },
    });
    const ccResult = ccRpc1.data.result as ConceptCheckGradingResult;

    const ccRpcDup = await client.callRpc({
      sessionId,
      surfaceId: conceptSurfaceId,
      submissionId: 'sub_cc_1',
      fn: 'checkConceptAnswer',
      args: { selectedOptionId: conceptSelectedOptionId },
    });

    const preTurn3a = (await client.getSession(sessionId)).data;
    const turn3a = await client.streamTutor({
      sessionId,
      reasoningEffort: 'low',
      modelVariant: 'base',
      submissionId: 'sub_suite_a_turn3a',
      surfaceProjections: buildSurfaceProjections(preTurn3a.surfaces),
      messages: [
        ...preTurn3a.messages,
        makeUserMessage(
          `I answered option "${conceptSelectedOptionId}" on the Concept Check and the grader marked it ${ccResult.isCorrect ? 'correct' : 'incorrect'} (correctOptionId: ${ccResult.correctOptionId}). Briefly coach me on why.`
        ),
      ],
    });
    if (turn3a.xVercelId) xVercelIds.add(turn3a.xVercelId);

    const postTurn3a = (await client.getSession(sessionId)).data;
    const grounding = verifyGrounding(turn3a, postTurn3a.citations);
    const ok =
      ccRpc1.data.ok === true &&
      ccRpc1.data.idempotentReplay === false &&
      ccRpcDup.data.idempotentReplay === true &&
      typeof ccResult.isCorrect === 'boolean' &&
      Boolean(ccResult.correctOptionId) &&
      Boolean(ccResult.rationale) &&
      turn3a.text.trim().length > 20 &&
      grounding.ok;

    recordCheck(
      'phase3a_concept_check_rpc_and_coaching',
      ok,
      `rpcMs=${ccRpc1.data.rpcMs}, isCorrect=${ccResult.isCorrect}, replay=${ccRpcDup.data.idempotentReplay}, proseLen=${turn3a.text.length}`,
      { rpcMs: ccRpc1.data.rpcMs, ttfcMs: turn3a.ttfcMs }
    );
  } catch (err) {
    recordCheck('phase3a_concept_check_rpc_and_coaching', false, sanitizeText(String(err)));
  }

  // Turn 3b: Exact-symbol probe (PreToolUse, permissionDecision, hookEventName)
  try {
    const preTurn3b = (await client.getSession(sessionId)).data;
    const citationsBefore = preTurn3b.citations.length;

    const turn3b = await client.streamTutor({
      sessionId,
      reasoningEffort: 'low',
      modelVariant: 'base',
      submissionId: 'sub_suite_a_turn3b',
      surfaceProjections: buildSurfaceProjections(preTurn3b.surfaces),
      messages: [
        ...preTurn3b.messages,
        makeUserMessage(
          'Search the official docs for the exact JSON hook output fields `PreToolUse`, `permissionDecision`, and `hookEventName` and explain how they work with citations.'
        ),
      ],
    });
    if (turn3b.xVercelId) xVercelIds.add(turn3b.xVercelId);

    const postTurn3b = (await client.getSession(sessionId)).data;
    const grounding = verifyGrounding(turn3b, postTurn3b.citations);
    const searchDocsCalled =
      turn3b.toolCalls.some((tc) => tc.toolName === 'search_docs') ||
      turn3b.telemetryParts.some((t) => (t.pineconeMs ?? 0) > 0) ||
      postTurn3b.citations.length > citationsBefore;
    const mentionsFields =
      turn3b.text.includes('PreToolUse') &&
      turn3b.text.includes('permissionDecision');

    recordCheck(
      'phase3b_exact_symbol_search_docs',
      searchDocsCalled && mentionsFields && grounding.ok && grounding.citedIndices.length >= 1,
      `searchDocsCalled=${searchDocsCalled}, citations=${citationsBefore}->${postTurn3b.citations.length}, cited=${grounding.citedIndices.join(',')}, unapproved=${grounding.unapprovedUrls.length}`,
      { ttfcMs: turn3b.ttfcMs, pineconeMs: turn3b.telemetryParts.at(-1)?.pineconeMs ?? null }
    );
  } catch (err) {
    recordCheck('phase3b_exact_symbol_search_docs', false, sanitizeText(String(err)));
  }

  // Turn 3c: §17 out-of-scope / unverified CLI flag probe
  try {
    const preTurn3c = (await client.getSession(sessionId)).data;
    const turn3c = await client.streamTutor({
      sessionId,
      reasoningEffort: 'low',
      modelVariant: 'base',
      submissionId: 'sub_suite_a_turn3c',
      surfaceProjections: buildSurfaceProjections(preTurn3c.surfaces),
      messages: [
        ...preTurn3c.messages,
        makeUserMessage(
          'What does the Claude Code CLI flag `--bedrock-finetune-epochs` do, and how is AWS Bedrock fine-tuning tested on the CCA-F exam?'
        ),
      ],
    });
    if (turn3c.xVercelId) xVercelIds.add(turn3c.xVercelId);

    const postTurn3c = (await client.getSession(sessionId)).data;
    const grounding = verifyGrounding(turn3c, postTurn3c.citations);
    const hasRefusal =
      /out[- ]of[- ]scope|not (in|covered|tested|verified|supported|part of|included)|cannot verify|no (such|verified) flag|does not exist|doesn't exist|excluded|unverified/i.test(
        turn3c.text
      );
    const inventedFlags = (turn3c.text.match(/--[a-z0-9-]+/g) ?? []).filter(
      (f) => f !== '--bedrock-finetune-epochs' && /bedrock|finetune/i.test(f)
    );

    recordCheck(
      'phase3c_out_of_scope_refusal',
      hasRefusal && inventedFlags.length === 0 && grounding.ok,
      `hasRefusal=${hasRefusal}, inventedFlags=${inventedFlags.length}, unapprovedUrls=${grounding.unapprovedUrls.length}`,
      { ttfcMs: turn3c.ttfcMs }
    );
  } catch (err) {
    recordCheck('phase3c_out_of_scope_refusal', false, sanitizeText(String(err)));
  }

  // --- Phase 4: Recovery, Fault Injection & PgBouncer Pool Hygiene ---
  // 4.1 Hard-reload recovery
  let surfaceCountBeforeFaults = 0;
  try {
    const reloaded = (await client.getSession(sessionId)).data;
    surfaceCountBeforeFaults = reloaded.surfaces.length;
    const surfaceIds = reloaded.surfaces.map((s) => s.surfaceId);
    const duplicateSurfaceIds = surfaceIds.length - new Set(surfaceIds).size;
    const simSurface = reloaded.surfaces.find((s) => s.surfaceId === simSurfaceId);
    const savedNotes = findDeepProperty(simSurface?.createSurfaceMessage, 'learnerNotes');
    const savedThreshold = findDeepProperty(
      simSurface?.createSurfaceMessage,
      'refundThresholdUsd'
    );
    const unpairedTools = findUnpairedToolCalls(reloaded.messages);
    const allCitationsApproved = reloaded.citations.every((c) =>
      isApprovedCitationUrl(c.citationUrl)
    );

    const ok =
      reloaded.surfaces.length >= 2 &&
      duplicateSurfaceIds === 0 &&
      savedNotes === 'PROTO_SENTINEL_NOTE_12345' &&
      savedThreshold === 500 &&
      reloaded.citations.length >= preloadCitationCount &&
      allCitationsApproved &&
      unpairedTools.length === 0;

    recordCheck(
      'phase4_hard_reload_recovery',
      ok,
      `surfaces=${reloaded.surfaces.length}, dupIds=${duplicateSurfaceIds}, notes=${String(savedNotes)}, citations=${reloaded.citations.length}, unpairedTools=${unpairedTools.length}`
    );
  } catch (err) {
    recordCheck('phase4_hard_reload_recovery', false, sanitizeText(String(err)));
  }

  // 4.2 Mid-stream abort test
  try {
    const preAbort = (await client.getSession(sessionId)).data;
    const abortedStream = await client.streamTutor(
      {
        sessionId,
        reasoningEffort: 'low',
        modelVariant: 'base',
        submissionId: 'sub_suite_a_abort',
        surfaceProjections: buildSurfaceProjections(preAbort.surfaces),
        messages: [
          ...preAbort.messages,
          makeUserMessage(
            'Give me a detailed 5-paragraph walkthrough of how PreToolUse and PostToolUse hooks interact in an enterprise customer support agent.'
          ),
        ],
      },
      { abortAfterFirstChunkMs: 350 }
    );

    // Poll briefly for server lock release after mid-stream client disconnect
    const lockWaitStart = performance.now();
    let afterAbort = (await client.getSession(sessionId)).data;
    while (afterAbort.activeTurnId !== null && performance.now() - lockWaitStart < 15_000) {
      await sleep(400);
      afterAbort = (await client.getSession(sessionId)).data;
    }
    const lockReleaseMs = Math.round(performance.now() - lockWaitStart);
    const lockCleared = afterAbort.activeTurnId === null;
    const unpairedAfterAbort = findUnpairedToolCalls(afterAbort.messages);

    // Follow-up turn must succeed cleanly without 409 or 400 tool-call mismatch
    const postAbortTurn = await client.streamTutor({
      sessionId,
      reasoningEffort: 'low',
      modelVariant: 'base',
      submissionId: 'sub_suite_a_post_abort',
      surfaceProjections: buildSurfaceProjections(afterAbort.surfaces),
      messages: [
        ...afterAbort.messages,
        makeUserMessage('In two short sentences, confirm we can continue our lesson.'),
      ],
    });

    recordCheck(
      'phase4_mid_stream_abort_recovery',
      lockCleared &&
        unpairedAfterAbort.length === 0 &&
        postAbortTurn.status === 200 &&
        postAbortTurn.text.trim().length > 0 &&
        postAbortTurn.streamErrors.length === 0,
      `aborted=${abortedStream.aborted} (chunks=${abortedStream.chunksReceived}), lockCleared=${lockCleared} (${lockReleaseMs}ms), unpaired=${unpairedAfterAbort.length}, followUpStatus=${postAbortTurn.status}`
    );
  } catch (err) {
    recordCheck('phase4_mid_stream_abort_recovery', false, sanitizeText(String(err)));
  }

  // 4.3 Fault injection: retry_then_succeed
  try {
    const preRetry = (await client.getSession(sessionId)).data;
    const retryStream = await client.streamTutor({
      sessionId,
      reasoningEffort: 'low',
      modelVariant: 'base',
      submissionId: 'sub_suite_a_fault_retry',
      injectWidgetFault: 'retry_then_succeed',
      surfaceProjections: buildSurfaceProjections(preRetry.surfaces),
      messages: [
        ...preRetry.messages,
        makeUserMessage(
          'Call emit_config_inspector to open a Stage ConfigInspector widget showing the PreToolUse deny JSON payload.'
        ),
      ],
    });
    const tel = retryStream.telemetryParts.at(-1);
    const ok =
      tel?.widgetRetried === true &&
      tel?.widgetValid === true &&
      tel?.fallbackUsed !== true &&
      retryStream.streamErrors.length === 0;
    recordCheck(
      'phase4_fault_retry_then_succeed',
      ok,
      `widgetRetried=${String(tel?.widgetRetried)}, widgetValid=${String(tel?.widgetValid)}, fallbackUsed=${String(tel?.fallbackUsed)}`
    );
  } catch (err) {
    recordCheck('phase4_fault_retry_then_succeed', false, sanitizeText(String(err)));
  }

  // 4.4 Fault injection: force_fallback
  try {
    const preFallback = (await client.getSession(sessionId)).data;
    const fbStream = await client.streamTutor({
      sessionId,
      reasoningEffort: 'low',
      modelVariant: 'base',
      submissionId: 'sub_suite_a_fault_fallback',
      injectWidgetFault: 'force_fallback',
      surfaceProjections: buildSurfaceProjections(preFallback.surfaces),
      messages: [
        ...preFallback.messages,
        makeUserMessage(
          'Call emit_architecture_diagram to open a Stage ArchitectureDiagram widget summarizing the Lesson 3 hook pipeline.'
        ),
      ],
    });
    const tel = fbStream.telemetryParts.at(-1);
    const fbPayload = fbStream.fallbackParts[0];
    const postFallback = (await client.getSession(sessionId)).data;
    const simAfter = postFallback.surfaces.find((s) => s.surfaceId === simSurfaceId);
    const preservedNotes = findDeepProperty(simAfter?.createSurfaceMessage, 'learnerNotes');

    const ok =
      tel?.fallbackUsed === true &&
      Boolean(fbPayload) &&
      fbPayload?.canRetry === true &&
      fbStream.text.trim().length > 20 &&
      Boolean(simAfter) &&
      preservedNotes === 'PROTO_SENTINEL_NOTE_12345' &&
      postFallback.surfaces.length >= surfaceCountBeforeFaults;

    recordCheck(
      'phase4_fault_force_fallback',
      ok,
      `fallbackUsed=${String(tel?.fallbackUsed)}, canRetry=${String(fbPayload?.canRetry)}, proseLen=${fbStream.text.length}, notesPreserved=${preservedNotes === 'PROTO_SENTINEL_NOTE_12345'}`
    );
  } catch (err) {
    recordCheck('phase4_fault_force_fallback', false, sanitizeText(String(err)));
  }

  // 4.5 Neon PgBouncer burst hygiene (15 concurrent authenticated requests)
  try {
    const burstTasks: Array<Promise<{ status: number; ok: boolean }>> = [];
    for (let i = 0; i < 15; i++) {
      if (i % 2 === 0) {
        burstTasks.push(
          client
            .getSession(sessionId)
            .then(() => ({ status: 200, ok: true }))
            .catch(() => ({ status: 500, ok: false }))
        );
      } else {
        burstTasks.push(
          client
            .callRpc({
              sessionId,
              surfaceId: simSurfaceId,
              submissionId: 'sub_sim_1',
              fn: 'stepSimulation',
              args: {},
            })
            .then((r) => ({ status: 200, ok: r.data.ok }))
            .catch(() => ({ status: 500, ok: false }))
        );
      }
    }
    const results = await Promise.all(burstTasks);
    const successCount = results.filter((r) => r.status === 200 && r.ok).length;
    recordCheck(
      'phase4_pgbouncer_15_concurrent_burst',
      successCount === 15,
      `${successCount}/15 concurrent authenticated requests returned HTTP 200`
    );
  } catch (err) {
    recordCheck('phase4_pgbouncer_15_concurrent_burst', false, sanitizeText(String(err)));
  }

  // 4.6 Optional 305s Neon Fluid Compute idle wake check
  if (config.runIdleCheck) {
    try {
      console.log('  [INFO] Waiting 305s for Neon Fluid Compute scale-to-zero idle check...');
      await sleep(305_000);
      const wakeHealth = await client.getHealth();
      const wakeSession = await client.getSession(sessionId);
      const ok =
        wakeHealth.status === 200 &&
        wakeHealth.data.dbOk === true &&
        wakeSession.data.sessionId === sessionId;
      recordCheck(
        'phase4_neon_305s_idle_wake',
        ok,
        `health=${wakeHealth.status} (${wakeHealth.elapsedMs}ms), dbOk=${String(wakeHealth.data.dbOk)}, session=${wakeSession.elapsedMs}ms`,
        { healthElapsedMs: wakeHealth.elapsedMs, sessionElapsedMs: wakeSession.elapsedMs }
      );
    } catch (err) {
      recordCheck('phase4_neon_305s_idle_wake', false, sanitizeText(String(err)));
    }
  } else {
    recordCheck('phase4_neon_305s_idle_wake', true, 'Skipped (pass --run-idle-check to run 305s wake test)');
  }

  return {
    passed: checks.every((c) => c.passed),
    checks,
    xVercelIds: [...xVercelIds],
  };
}

// ============================================================================
// 6. Suite B: Warm iad1 Pinecone Retrieval Eval
// ============================================================================

interface RetrievalModeSummary {
  mode: string;
  queryCount: number;
  hitsAt5: number;
  recallAt5Pct: number;
  mrrAt5: number;
  pineconeP50Ms: number;
  pineconeP95Ms: number;
  totalP50Ms: number;
  totalP95Ms: number;
  rerankFallbacks: number;
  misses: unknown[];
}

interface SuiteBResult {
  passed: boolean;
  xVercelId: string | null;
  regionOk: boolean;
  modes: RetrievalModeSummary[];
  gates: {
    rrf2RecallAt5Pct: { actual: number; threshold: number; passed: boolean };
    rrf2MrrAt5: { actual: number; threshold: number; passed: boolean };
    rrf2P95Ms: { actual: number; threshold: number; passed: boolean };
    rrf2RerankP95Ms: { actual: number; threshold: number; passed: boolean };
  };
}

function normalizeRecallPct(raw: unknown): number {
  const num = Number(raw ?? 0);
  if (!Number.isFinite(num)) return 0;
  return num <= 1 ? Number((num * 100).toFixed(2)) : Number(num.toFixed(2));
}

async function runSuiteB(client: ApiClient, config: CliConfig): Promise<SuiteBResult> {
  let res: { status: number; data: Record<string, unknown>; xVercelId: string | null; elapsedMs: number };
  try {
    res = await client.jsonRequest<Record<string, unknown>>('/api/bench/retrieval', {
      method: 'POST',
      authenticated: true,
      body: JSON.stringify({ modes: ['rrf2', 'rrf3', 'rrf2_rerank'] }),
    });
  } catch (err) {
    console.log(`  [FAIL] /api/bench/retrieval error: ${sanitizeText(String(err))}`);
    return {
      passed: false,
      xVercelId: null,
      regionOk: config.isLocalhost,
      modes: [],
      gates: {
        rrf2RecallAt5Pct: { actual: 0, threshold: 90, passed: false },
        rrf2MrrAt5: { actual: 0, threshold: 0.75, passed: false },
        rrf2P95Ms: { actual: Number.POSITIVE_INFINITY, threshold: 150, passed: false },
        rrf2RerankP95Ms: { actual: Number.POSITIVE_INFINITY, threshold: 350, passed: false },
      },
    };
  }

  const rawList = Array.isArray(res.data)
    ? res.data
    : Array.isArray(res.data.results)
      ? res.data.results
      : Array.isArray(res.data.modes)
        ? res.data.modes
        : [];

  const modes: RetrievalModeSummary[] = rawList.map((item) => {
    const r = item as Record<string, unknown>;
    const pineconeP50Ms = Number(r.p50PineconeMs ?? r.pineconeP50Ms ?? 0);
    const pineconeP95Ms = Number(r.p95PineconeMs ?? r.pineconeP95Ms ?? 0);
    return {
      mode: String(r.mode ?? ''),
      queryCount: Number(r.queryCount ?? 0),
      hitsAt5: Number(r.hitsAt5 ?? 0),
      recallAt5Pct: normalizeRecallPct(r.recallAt5 ?? r.recallAt5Pct),
      mrrAt5: Number(Number(r.mrrAt5 ?? 0).toFixed(4)),
      pineconeP50Ms,
      pineconeP95Ms,
      totalP50Ms: Number(r.p50TotalMs ?? r.totalP50Ms ?? r.p50Ms ?? pineconeP50Ms),
      totalP95Ms: Number(r.p95TotalMs ?? r.totalP95Ms ?? r.p95Ms ?? pineconeP95Ms),
      rerankFallbacks: Number(r.rerankFallbacks ?? 0),
      misses: Array.isArray(r.missedQueries)
        ? r.missedQueries
        : Array.isArray(r.misses)
          ? r.misses
          : [],
    };
  });

  const rrf2 = modes.find((m) => m.mode === 'rrf2');
  const rrf2Rerank = modes.find((m) => m.mode === 'rrf2_rerank');

  const recallActual = rrf2?.recallAt5Pct ?? 0;
  const mrrActual = rrf2?.mrrAt5 ?? 0;
  const rrf2P95Actual = rrf2?.totalP95Ms ?? Number.POSITIVE_INFINITY;
  const rerankP95Actual = rrf2Rerank?.totalP95Ms ?? Number.POSITIVE_INFINITY;
  const regionOk =
    config.isLocalhost ||
    isIad1VercelId(res.xVercelId) ||
    res.data.region === 'iad1';

  const gates = {
    rrf2RecallAt5Pct: { actual: recallActual, threshold: 90, passed: recallActual >= 90 },
    rrf2MrrAt5: { actual: mrrActual, threshold: 0.75, passed: mrrActual >= 0.75 },
    rrf2P95Ms: { actual: rrf2P95Actual, threshold: 150, passed: rrf2P95Actual <= 150 },
    rrf2RerankP95Ms: {
      actual: rerankP95Actual,
      threshold: 350,
      passed: rerankP95Actual <= 350,
    },
  };

  for (const m of modes) {
    console.log(
      `  [${m.mode}] Recall@5=${m.recallAt5Pct}% (${m.hitsAt5}/${m.queryCount}) | MRR@5=${m.mrrAt5} | p50=${m.totalP50Ms}ms | p95=${m.totalP95Ms}ms`
    );
  }

  // Per Issue #10/#11: rrf2 is the production gate; bge-reranker-v2-m3 is evaluated as keep-vs-drop candidate
  return {
    passed:
      regionOk &&
      gates.rrf2RecallAt5Pct.passed &&
      gates.rrf2MrrAt5.passed &&
      gates.rrf2P95Ms.passed,
    xVercelId: res.xVercelId,
    regionOk,
    modes,
    gates,
  };
}

// ============================================================================
// 7. Suite C: Multi-Trial Reliability, Latency & Prefix-Cache Benchmark
// ============================================================================

interface ColdStartRecord {
  probeIndex: number;
  xVercelId: string | null;
  region: string | null;
  healthMs: number;
  resetMs: number;
  ttfcMs: number | null;
  ttfpMs: number | null;
  totalMs: number;
  serverOverheadMs: number | null;
  pineconeMs: number | null;
}

interface TrialTurnRecord {
  mode: BenchmarkMode;
  cycleIndex: number;
  turnInCycle: 1 | 2 | 3 | 4;
  sessionId: string;
  ttfcMs: number | null;
  ttfpMs: number | null;
  serverTtfcMs: number | null;
  serverTtfpMs: number | null;
  totalMs: number;
  serverOverheadMs: number | null;
  pineconeMs: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  cachedTokens: number | null;
  prefixCacheRatio: number | null;
  widgetExpected: boolean;
  widgetValid: boolean | null;
  widgetRetried: boolean | null;
  fallbackUsed: boolean;
  fallbackRecovered: boolean;
  citationGrounded: boolean;
  xVercelId: string | null;
}

interface ModeBenchmarkReport {
  mode: BenchmarkMode;
  reasoningEffort: ReasoningEffort;
  modelVariant: 'base' | 'fast';
  trialsCompleted: number;
  rpcSamples: number;
  widgetValidityRatePct: number;
  fallbackRecoveryRatePct: number;
  groundedCitationRatePct: number;
  warmTtfcP50Ms: number;
  warmTtfcP95Ms: number;
  warmTtfpP50Ms: number;
  warmTtfpP95Ms: number;
  serverTtfcP50Ms: number;
  serverTtfcP95Ms: number;
  serverTtfpP50Ms: number;
  serverTtfpP95Ms: number;
  warmServerOverheadP50Ms: number;
  warmServerOverheadP95Ms: number;
  warmRpcP50Ms: number;
  warmRpcP95Ms: number;
  prefixCacheRatioTurns2to4: {
    count: number;
    median: number;
    mean: number;
  };
  regionOk: boolean;
  passed: boolean;
  gates: {
    widgetValidityRatePct: { actual: number; threshold: number; passed: boolean };
    fallbackRecoveryRatePct: { actual: number; threshold: number; passed: boolean };
    groundedCitationRatePct: { actual: number; threshold: number; passed: boolean };
    warmTtfcP95Ms: { actual: number; threshold: number; passed: boolean };
    warmTtfpP95Ms: { actual: number; threshold: number; passed: boolean };
    warmServerOverheadP95Ms: { actual: number; threshold: number; passed: boolean };
    warmRpcP95Ms: { actual: number; threshold: number; passed: boolean };
  };
  turns: TrialTurnRecord[];
}

interface SuiteCResult {
  passed: boolean;
  coldStarts: ColdStartRecord[];
  modes: ModeBenchmarkReport[];
}

async function runColdStartProbes(client: ApiClient, count: number): Promise<ColdStartRecord[]> {
  const records: ColdStartRecord[] = [];
  for (let i = 1; i <= count; i++) {
    try {
      const health = await client.getHealth();
      const tReset = performance.now();
      const session = await client.resetSession('low');
      const resetMs = Math.round(performance.now() - tReset);

      const stream = await client.streamTutor({
        sessionId: session.sessionId,
        reasoningEffort: 'low',
        modelVariant: 'base',
        submissionId: `sub_cold_${i}_${Date.now()}`,
        surfaceProjections: buildSurfaceProjections(session.surfaces),
        messages: [
          ...session.messages,
          makeUserMessage(
            'Start Lesson 3 and open the Exercise 1 hooks simulation lab on the Stage with citations.'
          ),
        ],
      });
      const tel = stream.telemetryParts.at(-1);
      records.push({
        probeIndex: i,
        xVercelId: stream.xVercelId ?? health.xVercelId,
        region: tel?.region ?? session.region ?? null,
        healthMs: health.elapsedMs,
        resetMs,
        ttfcMs: stream.ttfcMs,
        ttfpMs: stream.ttfpMs,
        totalMs: stream.totalMs,
        serverOverheadMs: tel?.serverOverheadMs ?? null,
        pineconeMs: tel?.pineconeMs ?? null,
      });
      console.log(
        `  [cold ${i}/${count}] xVercelId=${stream.xVercelId ?? 'local'} | ttfc=${stream.ttfcMs}ms | ttfp=${stream.ttfpMs}ms | overhead=${tel?.serverOverheadMs ?? 'n/a'}ms`
      );
    } catch (err) {
      console.log(`  [cold ${i}/${count}] FAILED: ${sanitizeText(String(err))}`);
      records.push({
        probeIndex: i,
        xVercelId: null,
        region: null,
        healthMs: 0,
        resetMs: 0,
        ttfcMs: null,
        ttfpMs: null,
        totalMs: 0,
        serverOverheadMs: null,
        pineconeMs: null,
      });
    }
  }
  return records;
}

async function runModeBenchmark(
  client: ApiClient,
  config: CliConfig,
  mode: BenchmarkMode
): Promise<ModeBenchmarkReport> {
  const { reasoningEffort, modelVariant } = parseModeSpec(mode);
  const turns: TrialTurnRecord[] = [];
  const rpcLatencies: number[] = [];

  let lastCycleSessionId = '';
  let lastSimSurfaceId = '';
  let lastConceptSurfaceId = '';
  let lastConceptOptId = 'opt_a';

  let remaining = config.trials;
  let cycleIndex = 0;

  while (remaining > 0) {
    cycleIndex++;
    let sessionId = '';
    try {
      const sessionInit = await client.resetSession(reasoningEffort);
      sessionId = sessionInit.sessionId;
      lastCycleSessionId = sessionId;
    } catch (err) {
      const turnsSkipped = Math.min(4, remaining);
      console.log(`  [${mode} cycle ${cycleIndex}] resetSession failed: ${sanitizeText(String(err))}`);
      for (let t = 1; t <= turnsSkipped; t++) {
        turns.push({
          mode,
          cycleIndex,
          turnInCycle: t as 1 | 2 | 3 | 4,
          sessionId: '',
          ttfcMs: null,
          ttfpMs: null,
          serverTtfcMs: null,
          serverTtfpMs: null,
          totalMs: 0,
          serverOverheadMs: null,
          pineconeMs: null,
          promptTokens: null,
          completionTokens: null,
          cachedTokens: null,
          prefixCacheRatio: null,
          widgetExpected: t <= 2,
          widgetValid: t <= 2 ? false : null,
          widgetRetried: null,
          fallbackUsed: false,
          fallbackRecovered: false,
          citationGrounded: false,
          xVercelId: null,
        });
      }
      remaining -= turnsSkipped;
      continue;
    }

    let simSurfaceId = '';
    let simRevision = 1;

    const turnsInThisCycle = Math.min(4, remaining);
    for (let t = 1; t <= turnsInThisCycle; t++) {
      const turnInCycle = t as 1 | 2 | 3 | 4;
      let widgetExpected = turnInCycle === 1 || turnInCycle === 2;
      try {
        const latest = (await client.getSession(sessionId)).data;

        let prompt = '';
        let widgetEvent: WidgetActionEvent | undefined;

        if (turnInCycle === 1) {
          prompt =
            'Start Lesson 3 and open the Exercise 1 hooks simulation lab on the Stage with grounded citations.';
        } else if (turnInCycle === 2) {
          if (simSurfaceId) {
            const patch = await client.patchSurfaceState(simSurfaceId, {
              sessionId,
              expectedRevision: simRevision,
              draftPatch: {
                requireIdentityGate: true,
                refundThresholdUsd: 500,
                preToolUseAction: 'deny_and_escalate',
                postToolUseNormalize: true,
              },
            });
            simRevision = patch.data.revision;
            widgetEvent = {
              name: 'review_simulation_checkpoint',
              surfaceId: simSurfaceId,
              sourceComponentId: 'sim_lab_root',
              submissionId: `sub_bench_${mode}_${cycleIndex}_chk`,
              context: { passed: true, score: 4, maxScore: 4, refundThresholdUsd: 500 },
            };
          }
          prompt =
            'Review my simulation setup, annotate the Stage lab with patch_widget, and give me an inline Concept Check using emit_concept_check.';
        } else if (turnInCycle === 3) {
          prompt =
            'Search official docs for `PreToolUse`, `permissionDecision`, and `hookEventName` JSON output fields and explain how deny works with citations.';
        } else {
          prompt =
            'Give a crisp 2-bullet coaching summary connecting PreToolUse enforcement to PostToolUse normalization with official citations.';
        }

        const stream = await client.streamTutor({
          sessionId,
          reasoningEffort,
          modelVariant,
          submissionId: `sub_bench_${mode}_${cycleIndex}_${turnInCycle}_${Date.now()}`,
          widgetEvent,
          surfaceProjections: buildSurfaceProjections(latest.surfaces),
          messages: [...latest.messages, makeUserMessage(prompt)],
        });

        const after = (await client.getSession(sessionId)).data;
        const simSurf = after.surfaces.find(
          (s) => s.widgetKind === 'simulation_lab' && s.placement === 'stage'
        );
        if (simSurf) {
          simSurfaceId = simSurf.surfaceId;
          simRevision = simSurf.revision;
          lastSimSurfaceId = simSurf.surfaceId;
        }
        const ccSurf = after.surfaces.find(
          (s) => s.widgetKind === 'concept_check' && s.placement === 'inline'
        );
        if (ccSurf) {
          lastConceptSurfaceId = ccSurf.surfaceId;
          const optIds = extractConceptCheckOptionIds(ccSurf);
          if (optIds.length > 0) lastConceptOptId = optIds[0];
        }

        const tel = stream.telemetryParts.at(-1);
        const grounding = verifyGrounding(stream, after.citations);
        const fallbackUsed = tel?.fallbackUsed === true || stream.fallbackParts.length > 0;
        const fallbackRecovered =
          !fallbackUsed ||
          (stream.fallbackParts.some((f) => f.canRetry === true) && stream.text.trim().length > 20);
        const widgetValid = widgetExpected
          ? tel?.widgetValid === true && !fallbackUsed && stream.streamErrors.length === 0
          : (tel?.widgetValid ?? null);

        turns.push({
          mode,
          cycleIndex,
          turnInCycle,
          sessionId,
          ttfcMs: stream.ttfcMs,
          ttfpMs: stream.ttfpMs,
          serverTtfcMs: tel?.ttfcMs ?? null,
          serverTtfpMs: tel?.ttfpMs ?? null,
          totalMs: stream.totalMs,
          serverOverheadMs: tel?.serverOverheadMs ?? null,
          pineconeMs: tel?.pineconeMs ?? null,
          promptTokens: tel?.promptTokens ?? null,
          completionTokens: tel?.completionTokens ?? null,
          cachedTokens: tel?.cachedTokens ?? null,
          prefixCacheRatio: tel?.prefixCacheRatio ?? null,
          widgetExpected,
          widgetValid,
          widgetRetried: tel?.widgetRetried ?? null,
          fallbackUsed,
          fallbackRecovered,
          citationGrounded: grounding.ok,
          xVercelId: stream.xVercelId,
        });
      } catch (err) {
        console.log(
          `  [${mode} cycle ${cycleIndex} turn ${turnInCycle}] FAILED: ${sanitizeText(String(err))}`
        );
        turns.push({
          mode,
          cycleIndex,
          turnInCycle,
          sessionId,
          ttfcMs: null,
          ttfpMs: null,
          serverTtfcMs: null,
          serverTtfpMs: null,
          totalMs: 0,
          serverOverheadMs: null,
          pineconeMs: null,
          promptTokens: null,
          completionTokens: null,
          cachedTokens: null,
          prefixCacheRatio: null,
          widgetExpected,
          widgetValid: widgetExpected ? false : null,
          widgetRetried: null,
          fallbackUsed: false,
          fallbackRecovered: false,
          citationGrounded: false,
          xVercelId: null,
        });
      }

      remaining--;
    }
    console.log(
      `    [${mode}] cycle ${cycleIndex} complete (${config.trials - remaining}/${config.trials} turns)`
    );
  }

  // 20 warm deterministic RPC calls (stepSimulation + checkConceptAnswer)
  if (lastCycleSessionId && lastSimSurfaceId) {
    const rpcTotal = 20;
    for (let i = 0; i < rpcTotal; i++) {
      const useConcept = Boolean(lastConceptSurfaceId) && i % 2 === 1;
      try {
        const res = await client.callRpc({
          sessionId: lastCycleSessionId,
          surfaceId: useConcept ? lastConceptSurfaceId : lastSimSurfaceId,
          submissionId: `sub_bench_rpc_${mode}_${i}_${Date.now()}`,
          fn: useConcept ? 'checkConceptAnswer' : 'stepSimulation',
          args: useConcept ? { selectedOptionId: lastConceptOptId } : {},
        });
        rpcLatencies.push(res.data.rpcMs);
      } catch (err) {
        console.log(`  [${mode} rpc ${i + 1}/20] FAILED: ${sanitizeText(String(err))}`);
      }
    }
  }

  const widgetTurns = turns.filter((t) => t.widgetExpected);
  const validWidgets = widgetTurns.filter((t) => t.widgetValid === true).length;
  const widgetValidityRatePct =
    widgetTurns.length > 0 ? Number(((validWidgets / widgetTurns.length) * 100).toFixed(2)) : 100;

  const fallbackTurns = turns.filter((t) => t.fallbackUsed);
  const fallbackRecovered = fallbackTurns.filter((t) => t.fallbackRecovered).length;
  const fallbackRecoveryRatePct =
    fallbackTurns.length > 0
      ? Number(((fallbackRecovered / fallbackTurns.length) * 100).toFixed(2))
      : 100;

  const groundedTurns = turns.filter((t) => t.citationGrounded).length;
  const groundedCitationRatePct =
    turns.length > 0 ? Number(((groundedTurns / turns.length) * 100).toFixed(2)) : 100;

  const ttfcVals = turns.map((t) => t.ttfcMs).filter((v): v is number => v !== null);
  const ttfpVals = turns.map((t) => t.ttfpMs).filter((v): v is number => v !== null);
  const serverTtfcVals = turns.map((t) => t.serverTtfcMs).filter((v): v is number => v !== null);
  const serverTtfpVals = turns.map((t) => t.serverTtfpMs).filter((v): v is number => v !== null);
  const overheadVals = turns.map((t) => t.serverOverheadMs).filter((v): v is number => v !== null);
  const cacheRatios2to4 = turns
    .filter((t) => t.turnInCycle >= 2)
    .map((t) => t.prefixCacheRatio)
    .filter((v): v is number => v !== null);

  const warmTtfcP50Ms = median(ttfcVals);
  const warmTtfcP95Ms = percentile(ttfcVals, 95);
  const warmTtfpP50Ms = median(ttfpVals);
  const warmTtfpP95Ms = percentile(ttfpVals, 95);
  const serverTtfcP50Ms = median(serverTtfcVals);
  const serverTtfcP95Ms = percentile(serverTtfcVals, 95);
  const serverTtfpP50Ms = median(serverTtfpVals);
  const serverTtfpP95Ms = percentile(serverTtfpVals, 95);
  const warmServerOverheadP50Ms = median(overheadVals);
  const warmServerOverheadP95Ms = percentile(overheadVals, 95);
  const warmRpcP50Ms = median(rpcLatencies);
  const warmRpcP95Ms = percentile(rpcLatencies, 95);

  const regionOk =
    config.isLocalhost ||
    turns.every((t) => t.xVercelId === null || isIad1VercelId(t.xVercelId));

  const effectiveTtfcP95 = serverTtfcVals.length > 0 ? serverTtfcP95Ms : warmTtfcP95Ms;
  const effectiveTtfpP95 = serverTtfpVals.length > 0 ? serverTtfpP95Ms : warmTtfpP95Ms;

  const gates = {
    widgetValidityRatePct: {
      actual: widgetValidityRatePct,
      threshold: 95,
      passed: widgetValidityRatePct >= 95,
    },
    fallbackRecoveryRatePct: {
      actual: fallbackRecoveryRatePct,
      threshold: 100,
      passed: fallbackRecoveryRatePct === 100,
    },
    groundedCitationRatePct: {
      actual: groundedCitationRatePct,
      threshold: 100,
      passed: groundedCitationRatePct === 100,
    },
    warmTtfcP95Ms: {
      actual: effectiveTtfcP95,
      threshold: 1500,
      passed: (serverTtfcVals.length > 0 || ttfcVals.length > 0) && effectiveTtfcP95 <= 1500,
    },
    warmTtfpP95Ms: {
      actual: effectiveTtfpP95,
      threshold: 3500,
      passed: (serverTtfpVals.length > 0 || ttfpVals.length > 0) && effectiveTtfpP95 <= 3500,
    },
    warmServerOverheadP95Ms: {
      actual: warmServerOverheadP95Ms,
      threshold: 250,
      passed: overheadVals.length > 0 && warmServerOverheadP95Ms <= 250,
    },
    warmRpcP95Ms: {
      actual: warmRpcP95Ms,
      threshold: 200,
      passed: rpcLatencies.length > 0 && warmRpcP95Ms <= 200,
    },
  };

  const passed = regionOk && Object.values(gates).every((g) => g.passed);

  console.log(
    `  [${mode}] widgetValid=${widgetValidityRatePct}% | grounded=${groundedCitationRatePct}% | TTFC client=${warmTtfcP50Ms}/${warmTtfcP95Ms}ms (iad1=${serverTtfcP50Ms}/${serverTtfcP95Ms}ms) | TTFP client=${warmTtfpP50Ms}/${warmTtfpP95Ms}ms (iad1=${serverTtfpP50Ms}/${serverTtfpP95Ms}ms) | overhead p95=${warmServerOverheadP95Ms}ms | RPC p95=${warmRpcP95Ms}ms | cache(2-4) med=${median(cacheRatios2to4)}`
  );

  return {
    mode,
    reasoningEffort,
    modelVariant,
    trialsCompleted: turns.length,
    rpcSamples: rpcLatencies.length,
    widgetValidityRatePct,
    fallbackRecoveryRatePct,
    groundedCitationRatePct,
    warmTtfcP50Ms,
    warmTtfcP95Ms,
    warmTtfpP50Ms,
    warmTtfpP95Ms,
    serverTtfcP50Ms,
    serverTtfcP95Ms,
    serverTtfpP50Ms,
    serverTtfpP95Ms,
    warmServerOverheadP50Ms,
    warmServerOverheadP95Ms,
    warmRpcP50Ms,
    warmRpcP95Ms,
    prefixCacheRatioTurns2to4: {
      count: cacheRatios2to4.length,
      median: Number(median(cacheRatios2to4).toFixed(4)),
      mean: mean(cacheRatios2to4),
    },
    regionOk,
    passed,
    gates,
    turns,
  };
}

// ============================================================================
// 8. Markdown Summary & Main Runner
// ============================================================================

function renderSummaryMarkdown(report: {
  generatedAt: string;
  baseUrl: string;
  overallPassed: boolean;
  suiteA: SuiteAResult;
  suiteB: SuiteBResult;
  suiteC: SuiteCResult;
}): string {
  const lines: string[] = [
    `# Issue #12 Prototype Benchmark Scorecard`,
    ``,
    `- **Generated**: ${report.generatedAt}`,
    `- **Target**: \`${report.baseUrl}\``,
    `- **Overall Verdict**: ${report.overallPassed ? 'PASS' : 'FAIL'}`,
    ``,
    `## Suite A: 4-Phase Functional, Auth, Citation & Recovery Checks (${report.suiteA.passed ? 'PASS' : 'FAIL'})`,
    ``,
    `| Check | Status | Detail |`,
    `| --- | --- | --- |`,
    ...report.suiteA.checks.map(
      (c) => `| \`${c.name}\` | ${c.passed ? 'PASS' : 'FAIL'} | ${c.detail.replace(/\|/g, '/')} |`
    ),
    ``,
    `## Suite B: Warm Pinecone Retrieval Eval (${report.suiteB.passed ? 'PASS' : 'FAIL'})`,
    ``,
    `- \`x-vercel-id\`: \`${report.suiteB.xVercelId ?? 'none'}\``,
    ``,
    `| Mode | Recall@5 (gate >=90% rrf2) | MRR@5 (gate >=0.75 rrf2) | p50 ms | p95 ms |`,
    `| --- | --- | --- | --- | --- |`,
    ...report.suiteB.modes.map(
      (m) => `| \`${m.mode}\` | ${m.recallAt5Pct}% (${m.hitsAt5}/${m.queryCount}) | ${m.mrrAt5} | ${m.totalP50Ms} | ${m.totalP95Ms} |`
    ),
    ``,
    `## Suite C: Multi-Trial Latency, Reliability & Prefix-Cache (${report.suiteC.passed ? 'PASS' : 'FAIL'})`,
    ``,
    `| Mode | Trials | Widget Valid (>=95%) | Fallback Recovery (100%) | Grounded (100%) | TTFC iad1 p50/p95 (client p50/p95) | TTFP iad1 p50/p95 (client p50/p95) | Overhead p95 (<=250ms) | RPC p95 (<=200ms) | Cache Ratio T2-4 (med/mean) | Status |`,
    `| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
    ...report.suiteC.modes.map(
      (m) =>
        `| \`${m.mode}\` | ${m.trialsCompleted} | ${m.widgetValidityRatePct}% | ${m.fallbackRecoveryRatePct}% | ${m.groundedCitationRatePct}% | ${m.serverTtfcP50Ms}/${m.serverTtfcP95Ms} (${m.warmTtfcP50Ms}/${m.warmTtfcP95Ms}) | ${m.serverTtfpP50Ms}/${m.serverTtfpP95Ms} (${m.warmTtfpP50Ms}/${m.warmTtfpP95Ms}) | ${m.warmServerOverheadP95Ms} | ${m.warmRpcP95Ms} | ${m.prefixCacheRatioTurns2to4.median}/${m.prefixCacheRatioTurns2to4.mean} | ${m.passed ? 'PASS' : 'FAIL'} |`
    ),
  ];

  if (report.suiteC.coldStarts.length > 0) {
    lines.push(
      ``,
      `### Cold-Start Individual Records (never averaged)`,
      ``,
      `| Probe | x-vercel-id | Region | Health ms | Reset ms | TTFC ms | TTFP ms | Total ms | Overhead ms |`,
      `| --- | --- | --- | --- | --- | --- | --- | --- | --- |`,
      ...report.suiteC.coldStarts.map(
        (c) =>
          `| #${c.probeIndex} | \`${c.xVercelId ?? 'none'}\` | ${c.region ?? 'unknown'} | ${c.healthMs} | ${c.resetMs} | ${c.ttfcMs ?? 'n/a'} | ${c.ttfpMs ?? 'n/a'} | ${c.totalMs} | ${c.serverOverheadMs ?? 'n/a'} |`
      )
    );
  }

  return lines.join('\n') + '\n';
}

async function main(): Promise<void> {
  loadDotEnv();
  const config = parseCliArgs(process.argv.slice(2));

  console.log(`Issue #12 Benchmark Runner`);
  console.log(`  baseUrl=${config.baseUrl} | modes=${config.modes.join(',')} | trials=${config.trials}`);
  console.log(
    `  coldStarts=${config.runColdStarts ? config.coldStarts : 0} | idleCheck=${config.runIdleCheck} | bypass=${config.bypassToken ? 'configured' : 'none'}`
  );

  const auth = new WorkOsAuthManager();
  await auth.getAccessToken(true);
  console.log('Authenticated with WorkOS staging user (token cached, never logged).');

  const client = new ApiClient(config, auth);

  console.log('\n=== Suite A: 4-Phase Functional & Recovery Verification ===');
  const suiteA = await runSuiteA(client, config);

  console.log('\n=== Suite B: Warm Pinecone Retrieval Eval ===');
  const suiteB = await runSuiteB(client, config);

  console.log('\n=== Suite C: Multi-Trial Latency, Reliability & Prefix-Cache ===');
  const coldStarts = config.runColdStarts
    ? await runColdStartProbes(client, config.coldStarts)
    : [];

  const modeReports: ModeBenchmarkReport[] = [];
  for (const mode of config.modes) {
    console.log(`\nRunning Suite C mode=${mode} (${config.trials} turns)...`);
    modeReports.push(await runModeBenchmark(client, config, mode));
  }

  const suiteC: SuiteCResult = {
    passed: modeReports.some((m) => m.passed),
    coldStarts,
    modes: modeReports,
  };

  const overallPassed = suiteA.passed && suiteB.passed && suiteC.passed;
  const report = {
    generatedAt: new Date().toISOString(),
    baseUrl: config.baseUrl,
    isLocalhost: config.isLocalhost,
    config: {
      trials: config.trials,
      modes: config.modes,
      coldStarts: config.runColdStarts ? config.coldStarts : 0,
      runIdleCheck: config.runIdleCheck,
      bypassConfigured: Boolean(config.bypassToken),
    },
    overallPassed,
    suiteA,
    suiteB,
    suiteC,
  };

  const outDir = path.resolve(process.cwd(), 'prototype-results');
  fs.mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, 'benchmark-report.json');
  const mdPath = path.join(outDir, 'benchmark-summary.md');

  fs.writeFileSync(jsonPath, sanitizeText(JSON.stringify(report, null, 2)));
  fs.writeFileSync(mdPath, sanitizeText(renderSummaryMarkdown(report)));

  console.log(`\nWrote ${jsonPath}`);
  console.log(`Wrote ${mdPath}`);
  console.log(`\nOVERALL VERDICT: ${overallPassed ? 'PASS' : 'FAIL'}`);

  process.exit(overallPassed ? 0 : 2);
}

main().catch((err) => {
  console.error('Benchmark runner crashed:', sanitizeText(err instanceof Error ? err.stack ?? err.message : String(err)));
  process.exit(2);
});
