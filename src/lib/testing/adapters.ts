import crypto from 'node:crypto';
import {
  DEFAULT_LESSON_PRELOAD_MAX_CHUNKS,
  fetchCoreLessonSources,
  searchDocs,
  selectPreloadChunks,
  type PineconeRuTrackingOptions,
  type RetrievedChunk,
  type SearchDocsDeps,
  type SearchDocsParams,
  type SearchDocsResult,
  type SourceRef,
} from '@/lib/pinecone/client';

export const TEST_SESSION_COOKIE_NAME = 'introspect_test_session' as const;

export interface ServerClock {
  now(): Date;
  nowMs(): number;
}

export interface LithosTestAdapter {
  /** Intercepts outbound HTTP requests from OpenAICompatibleChatLanguageModel. */
  fetch?: typeof fetch;
  /** Optional test API key override so real env vars are not required in CI. */
  apiKey?: string;
  /** Optional base URL override for local mock transport testing. */
  baseUrl?: string;
}

export interface PineconeTestAdapter {
  fetchCoreLessonSources(
    refs: SourceRef[],
    options?: {
      namespace?: string;
      maxChunks?: number;
      taskStatementIds?: ReadonlyArray<string>;
      examCode?: string;
    }
  ): Promise<{ chunks: RetrievedChunk[]; pineconeMs: number; resolvedNamespace: string }>;
  searchDocs(params: SearchDocsParams): Promise<SearchDocsResult>;
}

export interface TestIdentityPayload {
  workosUserId: string;
  email: string | null;
  sessionId: string;
  issuedAtMs: number;
  expiresAtMs: number;
}

export interface WorkOsTestAdapter {
  /** Custom JWKS fetcher for real RS256 Bearer JWT verification tests. */
  jwksFetcher?: (
    clientId: string,
    forceRefresh: boolean
  ) => Promise<Map<string, Record<string, unknown>> | null>;
  /** Optional direct bearer verifier in test mode (still never falls back to cookies). */
  verifyBearerToken?: (
    token: string
  ) => Promise<{ workosUserId: string; email: string | null; sessionId?: string | null } | null>;
  /** Optional cookie identity override in test mode. */
  resolveCookieIdentity?: (
    request?: Request
  ) => Promise<{ workosUserId: string; email: string | null; sessionId?: string | null } | null>;
  /** Optional sign-in URL builder override in test mode. */
  getSignInUrl?: (options: {
    redirectUri: string;
    returnTo: string;
    state?: string;
    mode?: 'sign-in' | 'sign-up';
  }) => Promise<string>;
}

interface AdapterRegistry {
  clock: ServerClock | null;
  lithos: LithosTestAdapter | null;
  pinecone: PineconeTestAdapter | null;
  workos: WorkOsTestAdapter | null;
  deterministicShuffle: boolean;
}

declare global {
  var __introspectTestAdapters: AdapterRegistry | undefined;
}

function getRegistry(): AdapterRegistry {
  if (!globalThis.__introspectTestAdapters) {
    globalThis.__introspectTestAdapters = {
      clock: null,
      lithos: null,
      pinecone: null,
      workos: null,
      deterministicShuffle: false,
    };
  }
  return globalThis.__introspectTestAdapters;
}

/**
 * Edge test adapters are strictly disabled in production builds/deployments.
 * They activate ONLY when NODE_ENV === 'test' or INTROSPECT_TEST_ADAPTERS === '1'
 * in non-production environments.
 */
export function isTestAdaptersEnabled(): boolean {
  if (
    process.env.NODE_ENV === 'production' ||
    process.env.VERCEL_ENV === 'production' ||
    process.env.VERCEL_ENV === 'preview'
  ) {
    return false;
  }
  return process.env.NODE_ENV === 'test' || process.env.INTROSPECT_TEST_ADAPTERS === '1';
}

const realClock: ServerClock = {
  now: () => new Date(),
  nowMs: () => Date.now(),
};

export function getServerClock(): ServerClock {
  if (!isTestAdaptersEnabled()) return realClock;
  return getRegistry().clock ?? realClock;
}

export function hasCustomServerClock(): boolean {
  return isTestAdaptersEnabled() && getRegistry().clock !== null;
}

export function setServerClock(clock: ServerClock | null): void {
  if (clock !== null && !isTestAdaptersEnabled()) {
    throw new Error('Test adapters cannot be registered when test adapter mode is disabled.');
  }
  getRegistry().clock = clock;
}

export function createFixedClock(
  initial: string | number | Date
): ServerClock & { advanceMs(ms: number): void; set(next: string | number | Date): void } {
  let currentMs = initial instanceof Date ? initial.getTime() : new Date(initial).getTime();
  return {
    now: () => new Date(currentMs),
    nowMs: () => currentMs,
    advanceMs(ms: number) {
      currentMs += ms;
    },
    set(next: string | number | Date) {
      currentMs = next instanceof Date ? next.getTime() : new Date(next).getTime();
    },
  };
}

export function setLithosAdapter(adapter: LithosTestAdapter | null): void {
  if (adapter !== null && !isTestAdaptersEnabled()) {
    throw new Error('LithosAI test adapter cannot be registered outside test mode.');
  }
  getRegistry().lithos = adapter;
}

export function getLithosAdapter(): LithosTestAdapter | null {
  if (!isTestAdaptersEnabled()) return null;
  return getRegistry().lithos;
}

export function setPineconeAdapter(adapter: PineconeTestAdapter | null): void {
  if (adapter !== null && !isTestAdaptersEnabled()) {
    throw new Error('Pinecone test adapter cannot be registered outside test mode.');
  }
  getRegistry().pinecone = adapter;
}

export function getPineconeAdapter(): PineconeTestAdapter | null {
  if (!isTestAdaptersEnabled()) return null;
  return getRegistry().pinecone;
}

export function createInMemoryPineconeAdapter(
  fixtures: RetrievedChunk[],
  options?: {
    namespace?: string;
    chunksByNamespace?: Record<string, RetrievedChunk[]>;
  }
): PineconeTestAdapter {
  const defaultNamespace = options?.namespace ?? 'test-corpus-v1';
  const namespaceMap = options?.chunksByNamespace
    ? new Map<string, RetrievedChunk[]>(
        Object.entries(options.chunksByNamespace).map(([ns, list]) => [ns, [...list]])
      )
    : null;
  if (namespaceMap && fixtures.length > 0 && !namespaceMap.has(defaultNamespace)) {
    namespaceMap.set(defaultNamespace, [...fixtures]);
  }

  const resolvePool = (
    requestedNamespace?: string
  ): { pool: RetrievedChunk[]; resolvedNamespace: string } => {
    const resolvedNamespace = requestedNamespace ?? defaultNamespace;
    if (namespaceMap) {
      return {
        pool: namespaceMap.get(resolvedNamespace) ?? [],
        resolvedNamespace,
      };
    }
    return {
      pool: fixtures,
      resolvedNamespace,
    };
  };

  // A Course has over a thousand chunks and hundreds of queries that share most of their words, so
  // build each search text once and look for each word in it once.
  const searchTexts = new WeakMap<RetrievedChunk, string>();
  const matchesByTerm = new Map<string, WeakMap<RetrievedChunk, boolean>>();
  const searchTextOf = (chunk: RetrievedChunk): string => {
    let text = searchTexts.get(chunk);
    if (text === undefined) {
      text =
        `${chunk.docTitle} ${chunk.headingPath} ${chunk.chunkText} ${chunk.symbols.join(' ')}`.toLowerCase();
      searchTexts.set(chunk, text);
    }
    return text;
  };
  const matcherFor = (term: string) => {
    let matches = matchesByTerm.get(term);
    if (!matches) matchesByTerm.set(term, (matches = new WeakMap()));
    const known = matches;
    return (chunk: RetrievedChunk): boolean => {
      let match = known.get(chunk);
      if (match === undefined) known.set(chunk, (match = searchTextOf(chunk).includes(term)));
      return match;
    };
  };

  return {
    async fetchCoreLessonSources(refs, fetchOpts) {
      const { pool, resolvedNamespace } = resolvePool(fetchOpts?.namespace);
      const matched = selectPreloadChunks(pool, refs, {
        maxChunks: fetchOpts?.maxChunks ?? DEFAULT_LESSON_PRELOAD_MAX_CHUNKS,
        taskStatementIds: fetchOpts?.taskStatementIds,
      });

      return {
        chunks: matched,
        pineconeMs: 1,
        resolvedNamespace,
      };
    },

    async searchDocs(params: SearchDocsParams): Promise<SearchDocsResult> {
      const { pool: nsPool, resolvedNamespace } = resolvePool(params.namespace);
      const needle = params.query.toLowerCase();
      const terms = needle.split(/\s+/).filter((t) => t.length >= 2);
      const filtered = nsPool.filter((chunk) => {
        if (params.examDomain && !chunk.examDomains.includes(params.examDomain)) return false;
        if (params.taskStatement && !chunk.taskStatements.includes(params.taskStatement)) {
          return false;
        }
        if (params.productArea && chunk.productArea !== params.productArea) return false;
        if (
          params.symbols &&
          params.symbols.length > 0 &&
          !params.symbols.some((s) => chunk.symbols.includes(s))
        ) {
          return false;
        }
        return true;
      });

      const hasFilter = Boolean(
        params.examDomain ||
          params.taskStatement ||
          params.productArea ||
          (params.symbols && params.symbols.length > 0)
      );
      const unscopedRetryUsed = hasFilter && filtered.length < 2;
      const pool = unscopedRetryUsed ? nsPool : filtered;

      const matchers = terms.map(matcherFor);
      const scored = pool
        .map((chunk) => {
          const hits = matchers.reduce((acc, matches) => (matches(chunk) ? acc + 1 : acc), 0);
          return { chunk, score: hits > 0 ? hits / Math.max(1, terms.length) : 0.05 };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, params.topK ?? 6)
        .map(({ chunk, score }) => ({ ...chunk, score }));

      return {
        chunks: scored,
        pineconeMs: 1,
        rerankMs: null,
        rerankFallbackReason: null,
        unscopedRetryUsed,
        neighborExpansionCount: 0,
        resolvedNamespace,
        mode: params.mode ?? 'rrf2',
      };
    },
  };
}

/**
 * Runtime seam used by Lesson preload & Tutor search_docs.
 * Uses the registered PineconeTestAdapter in test mode; delegates to Pinecone in production.
 */
export async function fetchLessonSources(
  refs: SourceRef[],
  options?: {
    namespace?: string;
    maxChunks?: number;
    taskStatementIds?: ReadonlyArray<string>;
    ruTracking?: PineconeRuTrackingOptions;
    examCode?: string;
  }
): Promise<{ chunks: RetrievedChunk[]; pineconeMs: number; resolvedNamespace: string; ruUnitsConsumed?: number }> {
  const adapter = getPineconeAdapter();
  if (adapter) {
    return adapter.fetchCoreLessonSources(refs, options);
  }
  return fetchCoreLessonSources(refs, options);
}

export async function searchOfficialDocs(
  params: SearchDocsParams,
  deps?: SearchDocsDeps
): Promise<SearchDocsResult> {
  const adapter = getPineconeAdapter();
  if (adapter) {
    return adapter.searchDocs(params);
  }
  return searchDocs(params, deps);
}

export function setWorkOsTestAdapter(adapter: WorkOsTestAdapter | null): void {
  if (adapter !== null && !isTestAdaptersEnabled()) {
    throw new Error('WorkOS test adapter cannot be registered outside test mode.');
  }
  getRegistry().workos = adapter;
}

export function getWorkOsTestAdapter(): WorkOsTestAdapter | null {
  if (!isTestAdaptersEnabled()) return null;
  return getRegistry().workos;
}

function getTestTokenSecret(): string {
  return process.env.INTROSPECT_TEST_SESSION_SECRET || 'introspect-local-test-session-secret-v1';
}

export function mintTestSessionToken(input: {
  workosUserId: string;
  email?: string | null;
  sessionId?: string;
  ttlMs?: number;
}): string {
  if (!isTestAdaptersEnabled()) {
    throw new Error('Cannot mint test session token outside test adapter mode.');
  }
  const nowMs = getServerClock().nowMs();
  const payload: TestIdentityPayload = {
    workosUserId: input.workosUserId,
    email: input.email ?? null,
    sessionId: input.sessionId ?? `test_sess_${crypto.randomUUID().replace(/-/g, '')}`,
    issuedAtMs: nowMs,
    expiresAtMs: nowMs + (input.ttlMs ?? 60 * 60 * 1000),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getTestTokenSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyTestSessionToken(token: string): TestIdentityPayload | null {
  if (!isTestAdaptersEnabled()) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getTestTokenSecret())
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.workosUserId !== 'string' || obj.workosUserId.trim().length === 0) return null;
    if (typeof obj.sessionId !== 'string' || obj.sessionId.trim().length === 0) return null;
    if (typeof obj.expiresAtMs !== 'number' || !Number.isFinite(obj.expiresAtMs)) return null;
    if (obj.expiresAtMs <= getServerClock().nowMs()) return null;

    return {
      workosUserId: obj.workosUserId,
      email: typeof obj.email === 'string' && obj.email.length > 0 ? obj.email : null,
      sessionId: obj.sessionId,
      issuedAtMs: typeof obj.issuedAtMs === 'number' ? obj.issuedAtMs : 0,
      expiresAtMs: obj.expiresAtMs,
    };
  } catch {
    return null;
  }
}

export function setDeterministicShuffleForTests(enabled: boolean): void {
  if (enabled && !isTestAdaptersEnabled()) {
    throw new Error('Deterministic shuffle cannot be enabled outside test adapter mode.');
  }
  getRegistry().deterministicShuffle = enabled;
}

export function isDeterministicShuffleEnabled(): boolean {
  if (!isTestAdaptersEnabled()) return false;
  return Boolean(getRegistry().deterministicShuffle);
}

export function resetAllTestAdapters(): void {
  const reg = getRegistry();
  reg.clock = null;
  reg.lithos = null;
  reg.pinecone = null;
  reg.workos = null;
  reg.deterministicShuffle = false;
}
