import { Pinecone } from '@pinecone-database/pinecone';
import type { Pool } from 'pg';
import { normalizeExamCode } from '@/lib/content/exam-registry';
import {
  isAllowedIndexedCorpusUrl,
  type PolicyExamContractLike,
  type PolicyManifestEntry,
} from '@/lib/content/exam-url-policy';
import type { GuideUrlGateEnv } from '@/lib/lesson/official-urls';
import {
  checkPineconeRuBudget,
  recordPineconeRuUsage,
  type PineconeRuConfig,
} from '@/lib/limits/pinecone-ru';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';
import type { ProductArea } from './corpus-manifest';
import {
  PINECONE_RERANK_MODEL,
  assertValidPineconeDirectHost,
} from './index-schema';

export const DEFAULT_READ_NAMESPACE =
  process.env.PINECONE_NAMESPACE || 'cca-f-knowledge-staging';
export const DEFAULT_STAGING_WRITE_NAMESPACE =
  'cca-f-knowledge-staging-v20261223-1';
export const MAX_TASK_STATEMENT_FILTER_LENGTH = 80 as const;

export interface NormalizeRecordPolicyOptions {
  examCode?: string;
  guideVersion?: string;
  contract?: PolicyExamContractLike | null;
  manifest?: ReadonlyArray<PolicyManifestEntry>;
  env?: GuideUrlGateEnv;
}

/**
 * Resolves and validates a target Pinecone namespace for `examCode` (#211):
 * - Always rejects empty or whitespace-only `namespace` values everywhere (including `ccar-f`).
 * - Throws immediately when `examCode !== 'ccar-f'` and `namespace` is missing/omitted.
 * - Falls back to `DEFAULT_READ_NAMESPACE` ONLY when `namespace === undefined` on `ccar-f`.
 */
export function resolvePineconeNamespace(
  namespace: string | undefined | null,
  examCode = 'ccar-f'
): string {
  const normalizedExam = normalizeExamCode(examCode);
  if (namespace !== undefined && namespace !== null) {
    const trimmed = namespace.trim();
    if (!trimmed) {
      throw new Error(
        `Pinecone namespace must be non-empty (got blank namespace for exam "${normalizedExam}")`
      );
    }
    return trimmed;
  }
  if (normalizedExam !== 'ccar-f') {
    throw new Error(
      `Pinecone namespace is required for exam "${normalizedExam}" (default namespace fallback is restricted to ccar-f)`
    );
  }
  const fallback = DEFAULT_READ_NAMESPACE.trim();
  if (!fallback) {
    throw new Error('Default Pinecone read namespace must be non-empty');
  }
  return fallback;
}

export const INCLUDE_FIELDS = [
  'chunk_text',
  'heading_path',
  'section_key',
  'doc_slug',
  'source_portal',
  'exam_domains',
  'task_statements',
  'product_area',
  'scope_status',
  'symbols',
  'canonical_url',
  'section_anchor',
  'citation_url',
  'doc_title',
  'doc_version',
  'chunk_index',
  'chunk_count',
  'pdf_page',
] as const;

export interface RetrievedChunk {
  id: string;
  score: number | null;
  chunkText: string;
  headingPath: string;
  sectionKey: string;
  docSlug: string;
  sourcePortal: string;
  examDomains: string[];
  taskStatements: string[];
  productArea: string;
  scopeStatus: string;
  symbols: string[];
  citationUrl: string;
  docTitle: string;
  docVersion: string;
  chunkIndex: number;
  chunkCount: number;
  pdfPage?: number;
}

export type SourceRef =
  | { type: 'section'; sectionKey: string }
  | { type: 'page'; docSlug: string };

export const DEFAULT_LESSON_PRELOAD_MAX_CHUNKS = 16 as const;

export interface SelectPreloadChunksOptions {
  maxChunks?: number;
  taskStatementIds?: ReadonlyArray<string>;
}

export function getSourceRefDocSlug(ref: SourceRef): string {
  if (ref.type === 'page') return ref.docSlug;
  const hashIdx = ref.sectionKey.indexOf('#');
  return hashIdx >= 0 ? ref.sectionKey.slice(0, hashIdx) : ref.sectionKey;
}

export function getListedDocumentSlugs(refs: ReadonlyArray<SourceRef>): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  for (const ref of refs) {
    const docSlug = getSourceRefDocSlug(ref);
    if (!docSlug || seen.has(docSlug)) continue;
    seen.add(docSlug);
    ordered.push(docSlug);
  }
  return ordered;
}

function getChunkDocSlug(chunk: RetrievedChunk): string {
  if (chunk.docSlug) return chunk.docSlug;
  const hashIdx = chunk.sectionKey.indexOf('#');
  return hashIdx >= 0 ? chunk.sectionKey.slice(0, hashIdx) : chunk.sectionKey;
}

function hasMatchingTaskStatement(
  chunk: RetrievedChunk,
  lessonTaskStatements: ReadonlySet<string>
): boolean {
  if (lessonTaskStatements.size === 0) return false;
  return chunk.taskStatements.some((ts) => lessonTaskStatements.has(ts));
}

function compareChunksWithinDocument(
  a: RetrievedChunk,
  b: RetrievedChunk,
  lessonTaskStatements: ReadonlySet<string>,
  sectionOrder: ReadonlyMap<string, number>
): number {
  const aTs = hasMatchingTaskStatement(a, lessonTaskStatements) ? 0 : 1;
  const bTs = hasMatchingTaskStatement(b, lessonTaskStatements) ? 0 : 1;
  if (aTs !== bTs) return aTs - bTs;

  const aPage = a.pdfPage ?? Number.POSITIVE_INFINITY;
  const bPage = b.pdfPage ?? Number.POSITIVE_INFINITY;
  if (aPage !== bPage) return aPage - bPage;

  const aSecOrd = sectionOrder.get(a.sectionKey) ?? Number.POSITIVE_INFINITY;
  const bSecOrd = sectionOrder.get(b.sectionKey) ?? Number.POSITIVE_INFINITY;
  if (aSecOrd !== bSecOrd) return aSecOrd - bSecOrd;

  const secCmp = a.sectionKey.localeCompare(b.sectionKey);
  if (secCmp !== 0) return secCmp;

  if (a.chunkIndex !== b.chunkIndex) return a.chunkIndex - b.chunkIndex;

  return a.id.localeCompare(b.id);
}

/**
 * Shared deterministic preload selector used by both production Pinecone preloads
 * (`fetchCoreLessonSources`) and the in-memory test adapter (`createInMemoryPineconeAdapter`).
 *
 * - Groups matching chunks by document in the exact order `refs` lists them.
 * - Within each document, chunks tagged with the Lesson's Task Statements come first,
 *   followed by document order (PDF page -> listed section order -> section_key -> chunk_index).
 * - Documents take turns round-robin until `maxChunks` (default 16) slots are full so
 *   every listed document is represented.
 */
export function selectPreloadChunks(
  chunks: ReadonlyArray<RetrievedChunk>,
  refs: ReadonlyArray<SourceRef>,
  options?: SelectPreloadChunksOptions
): RetrievedChunk[] {
  const maxChunks = options?.maxChunks ?? DEFAULT_LESSON_PRELOAD_MAX_CHUNKS;
  if (refs.length === 0 || maxChunks <= 0) return [];

  interface DocumentBucket {
    docSlug: string;
    matchAllInDoc: boolean;
    sectionKeys: Set<string>;
    sectionOrder: Map<string, number>;
    chunks: RetrievedChunk[];
    seenIds: Set<string>;
  }

  const buckets: DocumentBucket[] = [];
  const bucketByDoc = new Map<string, DocumentBucket>();

  for (const ref of refs) {
    const docSlug = getSourceRefDocSlug(ref);
    if (!docSlug) continue;
    let bucket = bucketByDoc.get(docSlug);
    if (!bucket) {
      bucket = {
        docSlug,
        matchAllInDoc: false,
        sectionKeys: new Set(),
        sectionOrder: new Map(),
        chunks: [],
        seenIds: new Set(),
      };
      bucketByDoc.set(docSlug, bucket);
      buckets.push(bucket);
    }
    if (ref.type === 'page') {
      bucket.matchAllInDoc = true;
    } else {
      bucket.sectionKeys.add(ref.sectionKey);
      if (!bucket.sectionOrder.has(ref.sectionKey)) {
        bucket.sectionOrder.set(ref.sectionKey, bucket.sectionOrder.size);
      }
    }
  }

  if (buckets.length === 0) return [];

  const uniqueChunks: RetrievedChunk[] = [];
  const seenGlobalIds = new Set<string>();
  for (const chunk of chunks) {
    if (seenGlobalIds.has(chunk.id)) continue;
    seenGlobalIds.add(chunk.id);
    uniqueChunks.push(chunk);
  }

  for (const chunk of uniqueChunks) {
    const chunkDocSlug = getChunkDocSlug(chunk);
    for (const bucket of buckets) {
      const matches =
        (bucket.matchAllInDoc && chunkDocSlug === bucket.docSlug) ||
        bucket.sectionKeys.has(chunk.sectionKey);
      if (matches && !bucket.seenIds.has(chunk.id)) {
        bucket.seenIds.add(chunk.id);
        bucket.chunks.push(chunk);
      }
    }
  }

  const lessonTaskStatements = new Set(
    (options?.taskStatementIds ?? []).map((ts) => ts.trim()).filter(Boolean)
  );

  for (const bucket of buckets) {
    bucket.chunks.sort((a, b) =>
      compareChunksWithinDocument(a, b, lessonTaskStatements, bucket.sectionOrder)
    );
  }

  const selected: RetrievedChunk[] = [];
  const selectedIds = new Set<string>();
  const cursors = buckets.map(() => 0);

  while (selected.length < maxChunks) {
    let pickedInRound = false;
    for (let bIdx = 0; bIdx < buckets.length && selected.length < maxChunks; bIdx++) {
      const bucket = buckets[bIdx];
      while (cursors[bIdx] < bucket.chunks.length) {
        const candidate = bucket.chunks[cursors[bIdx]];
        cursors[bIdx] += 1;
        if (selectedIds.has(candidate.id)) continue;
        selectedIds.add(candidate.id);
        selected.push(candidate);
        pickedInRound = true;
        break;
      }
    }
    if (!pickedInRound) break;
  }

  return selected;
}

export interface SearchDocsParams extends NormalizeRecordPolicyOptions {
  query: string;
  examDomain?: string;
  taskStatement?: string;
  productArea?: ProductArea;
  symbols?: string[];
  topK?: number;
  mode?: 'rrf2' | 'rrf3' | 'rrf2_rerank';
  expandNeighbors?: boolean;
  namespace?: string;
}

export interface SearchDocsResult {
  chunks: RetrievedChunk[];
  pineconeMs: number;
  rerankMs: number | null;
  rerankFallbackReason: string | null;
  unscopedRetryUsed: boolean;
  neighborExpansionCount: number;
  resolvedNamespace: string;
  mode: string;
  /** True when fresh discretionary lookup was skipped due to the 95% RU cap or outage. */
  degraded?: boolean;
  degradationReason?: 'pinecone_ru_capped' | 'pinecone_unavailable' | null;
  degradationMessage?: string | null;
  ruUnitsConsumed?: number;
}

export interface PineconeRuTrackingOptions {
  enabled?: boolean;
  pool?: Pool;
  learnerId?: string | null;
  config?: Partial<PineconeRuConfig>;
  now?: Date;
}

export interface PineconeSearchRequest {
  topK: number;
  scoreBy: Array<Record<string, unknown>>;
  fusion: {
    type: 'rrf';
    rankConstant: number;
    clauses: Record<string, { weight: number }>;
  };
  includeFields: string[];
  filter?: object;
}

export interface PineconeSearchResponse {
  namespace?: string;
  matches?: Array<{ _id: string; _score?: number | null; [key: string]: unknown }>;
  usage?: { readUnits?: number };
}

export interface PineconeFetchRequest {
  ids?: string[];
  filter?: object;
  includeFields: string[];
  limit?: number;
  paginationToken?: string;
}

export interface PineconeFetchResponse {
  namespace?: string;
  documents?: Record<string, Record<string, unknown>>;
  pagination?: { next?: string };
  usage?: { readUnits?: number };
}

export interface PineconeRerankRequest {
  model: string;
  query: string;
  documents: Array<{ id: string; text: string }>;
  rankFields: string[];
  topN: number;
  returnDocuments: boolean;
  parameters: { truncate: 'END' | 'NONE' };
}

export interface PineconeRerankResponse {
  data?: Array<{ index: number; score: number }>;
}

/**
 * Injectable transport seam for deterministic unit/CLI testing of runtime retrieval,
 * unscoped retry, sibling expansion, and reranker 429/error fallback without network calls.
 */
export interface PineconeSearchTransport {
  search(request: PineconeSearchRequest): Promise<PineconeSearchResponse>;
  fetch(request: PineconeFetchRequest): Promise<PineconeFetchResponse>;
  rerank?(request: PineconeRerankRequest): Promise<PineconeRerankResponse>;
}

export interface SearchDocsDeps {
  transport?: PineconeSearchTransport;
  logger?: Pick<Console, 'warn'>;
  ruTracking?: PineconeRuTrackingOptions;
}

// Module-scope singleton reused across warm Vercel Fluid Compute invocations
let cachedClient: Pinecone | null = null;

export function getPineconeClient(): Pinecone {
  if (!cachedClient) {
    const apiKey = process.env.PINECONE_API_KEY;
    if (!apiKey) throw new Error('PINECONE_API_KEY is not set');
    cachedClient = new Pinecone({ apiKey });
  }
  return cachedClient;
}

export function getKnowledgeIndex(
  namespace?: string,
  options?: { examCode?: string }
) {
  const resolvedNamespace = resolvePineconeNamespace(namespace, options?.examCode ?? 'ccar-f');
  const host = process.env.PINECONE_INDEX_HOST;
  if (!host) throw new Error('PINECONE_INDEX_HOST is not set');
  const validatedHost = assertValidPineconeDirectHost(host);
  return getPineconeClient().index({ host: validatedHost, namespace: resolvedNamespace });
}

function extractSdkUsage(raw: unknown): { readUnits?: number } | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = raw as { readUnits?: unknown; read_units?: unknown };
  const val =
    typeof rec.readUnits === 'number'
      ? rec.readUnits
      : typeof rec.read_units === 'number'
        ? rec.read_units
        : undefined;
  return val !== undefined && Number.isFinite(val) && val >= 0
    ? { readUnits: val }
    : undefined;
}

const PINECONE_METADATA_FETCH_MIN_GAP_MS = 240;
let metadataFetchPacerTail: Promise<void> = Promise.resolve();
let lastMetadataFetchStartedAt = 0;

function waitForMetadataFetchSlot(): Promise<void> {
  const prev = metadataFetchPacerTail;
  const next = prev.then(async () => {
    const waitMs = Math.max(
      0,
      lastMetadataFetchStartedAt + PINECONE_METADATA_FETCH_MIN_GAP_MS - Date.now()
    );
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    lastMetadataFetchStartedAt = Date.now();
  });
  metadataFetchPacerTail = next.catch(() => {});
  return next;
}

function createSdkSearchTransport(namespace: string, examCode = 'ccar-f'): PineconeSearchTransport {
  const index = getKnowledgeIndex(namespace, { examCode });
  return {
    async search(req) {
      const res = await index.documents.search({
        topK: req.topK,
        scoreBy: req.scoreBy as unknown as Parameters<typeof index.documents.search>[0]['scoreBy'],
        fusion: req.fusion,
        includeFields: req.includeFields,
        ...(req.filter ? { filter: req.filter } : {}),
      });
      const usage = extractSdkUsage((res as { usage?: unknown }).usage);
      return {
        namespace: res.namespace,
        matches: res.matches as PineconeSearchResponse['matches'],
        ...(usage ? { usage } : {}),
      };
    },
    async fetch(req) {
      if (req.filter) {
        await waitForMetadataFetchSlot();
      }
      const res = await index.documents.fetch(
        req as Parameters<typeof index.documents.fetch>[0]
      );
      const usage = extractSdkUsage((res as { usage?: unknown }).usage);
      return {
        namespace: res.namespace,
        documents: res.documents as Record<string, Record<string, unknown>> | undefined,
        pagination: res.pagination,
        ...(usage ? { usage } : {}),
      };
    },
    async rerank(req) {
      const pc = getPineconeClient();
      const res = await pc.inference.rerank(req);
      return {
        data: res.data?.map((d) => ({ index: d.index, score: d.score })),
      };
    },
  };
}

function isRateLimit429Error(err: unknown): boolean {
  if (err && typeof err === 'object') {
    const rec = err as { status?: unknown; statusCode?: unknown; code?: unknown };
    if (rec.status === 429 || rec.statusCode === 429 || rec.code === 429) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /\b429\b|too many requests|rate[- ]?limit|resource_exhausted|requests per second/i.test(
    msg
  );
}

export function normalizeRecord(
  id: string,
  raw: Record<string, unknown>,
  score: number | null,
  options?: NormalizeRecordPolicyOptions
): RetrievedChunk {
  const rawCitationUrl = String(raw.citation_url ?? raw.canonical_url ?? '');
  const docSlug = String(raw.doc_slug ?? '');
  const examCode = normalizeExamCode(options?.examCode ?? options?.contract?.examCode ?? 'ccar-f');
  const safeCitationUrl = isAllowedIndexedCorpusUrl(rawCitationUrl, examCode, {
    guideVersion: options?.guideVersion,
    contract: options?.contract,
    manifest: options?.manifest,
    docSlug: docSlug || undefined,
    env: options?.env,
  })
    ? rawCitationUrl
    : '';
  return {
    id,
    score,
    chunkText: String(raw.chunk_text ?? ''),
    headingPath: String(raw.heading_path ?? ''),
    sectionKey: String(raw.section_key ?? ''),
    docSlug,
    sourcePortal: String(raw.source_portal ?? ''),
    examDomains: Array.isArray(raw.exam_domains) ? raw.exam_domains.map(String) : [],
    taskStatements: Array.isArray(raw.task_statements) ? raw.task_statements.map(String) : [],
    productArea: String(raw.product_area ?? ''),
    scopeStatus: String(raw.scope_status ?? 'in_scope'),
    symbols: Array.isArray(raw.symbols) ? raw.symbols.map(String) : [],
    citationUrl: safeCitationUrl,
    docTitle: String(raw.doc_title ?? ''),
    docVersion: String(raw.doc_version ?? ''),
    chunkIndex: Number(raw.chunk_index ?? 0),
    chunkCount: Number(raw.chunk_count ?? 1),
    pdfPage: raw.pdf_page !== undefined ? Number(raw.pdf_page) : undefined,
  };
}

function shouldRunRuTracking(tracking?: PineconeRuTrackingOptions): {
  active: boolean;
  explicit: boolean;
} {
  if (tracking?.enabled === false) {
    return { active: false, explicit: true };
  }
  if (tracking?.enabled === true || Boolean(tracking?.pool)) {
    return { active: true, explicit: true };
  }
  if (process.env.DATABASE_URL) {
    return { active: true, explicit: false };
  }
  return { active: false, explicit: false };
}

/**
 * Deterministic Lesson-start / Debrief preload via paginated `documents.fetch({ filter })`,
 * explicitly handling both section refs (`section_key`) and page refs (`doc_slug`),
 * selecting passages round-robin across listed documents with Task Statement priority
 * via `selectPreloadChunks`.
 *
 * Deterministic preloads (`discretionary: false`) are NEVER blocked by the 95%
 * discretionary Pinecone RU cap, while still recording RU usage for 70%/90% alerts.
 */
export async function fetchCoreLessonSources(
  refs: SourceRef[],
  options?: {
    namespace?: string;
    maxChunks?: number;
    taskStatementIds?: ReadonlyArray<string>;
    transport?: PineconeSearchTransport;
    ruTracking?: PineconeRuTrackingOptions;
    rateLimitRetryBaseMs?: number;
  } & NormalizeRecordPolicyOptions
): Promise<{
  chunks: RetrievedChunk[];
  pineconeMs: number;
  resolvedNamespace: string;
  ruUnitsConsumed?: number;
}> {
  const start = performance.now();
  const examCode = normalizeExamCode(options?.examCode ?? options?.contract?.examCode ?? 'ccar-f');
  const namespace = resolvePineconeNamespace(options?.namespace, examCode);
  const policyOpts: NormalizeRecordPolicyOptions = {
    examCode,
    guideVersion: options?.guideVersion,
    contract: options?.contract,
    manifest: options?.manifest,
    env: options?.env,
  };
  const transport = options?.transport ?? createSdkSearchTransport(namespace, examCode);
  const byId = new Map<string, RetrievedChunk>();
  let resolvedNamespace = namespace;
  let fetchPageCount = 0;
  let reportedReadUnits = 0;
  const retryBaseMs = options?.rateLimitRetryBaseMs ?? 350;
  const maxRateLimitRetries = 4;

  const sectionKeys = refs
    .filter((r): r is { type: 'section'; sectionKey: string } => r.type === 'section')
    .map((r) => r.sectionKey);
  const docSlugs = refs
    .filter((r): r is { type: 'page'; docSlug: string } => r.type === 'page')
    .map((r) => r.docSlug);

  const fetchPageWithRetry = async (
    req: Parameters<PineconeSearchTransport['fetch']>[0]
  ): Promise<PineconeFetchResponse> => {
    let attempt = 0;
    while (true) {
      try {
        return await transport.fetch(req);
      } catch (err) {
        if (!isRateLimit429Error(err) || attempt >= maxRateLimitRetries) {
          throw err;
        }
        const backoffMs =
          retryBaseMs * Math.pow(2, attempt) + Math.floor(Math.random() * Math.min(150, retryBaseMs));
        attempt += 1;
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      }
    }
  };

  const fetchByFilter = async (filter: object) => {
    let paginationToken: string | undefined;
    do {
      const res = await fetchPageWithRetry({
        filter,
        includeFields: [...INCLUDE_FIELDS],
        limit: 100,
        ...(paginationToken ? { paginationToken } : {}),
      });
      fetchPageCount += 1;
      if (res.namespace) resolvedNamespace = res.namespace;
      if (typeof res.usage?.readUnits === 'number' && res.usage.readUnits >= 0) {
        reportedReadUnits += res.usage.readUnits;
      }
      for (const [docId, fields] of Object.entries(res.documents ?? {})) {
        const rec = normalizeRecord(docId, fields as Record<string, unknown>, null, policyOpts);
        if (rec.citationUrl) {
          byId.set(docId, rec);
        }
      }
      paginationToken = res.pagination?.next;
    } while (paginationToken);
  };

  // Run section and page fetches in parallel when both exist
  const tasks: Promise<void>[] = [];
  if (sectionKeys.length > 0) {
    tasks.push(fetchByFilter({ section_key: { $in: sectionKeys } }));
  }
  if (docSlugs.length > 0) {
    tasks.push(fetchByFilter({ doc_slug: { $in: docSlugs } }));
  }
  await Promise.all(tasks);

  const maxChunks = options?.maxChunks ?? DEFAULT_LESSON_PRELOAD_MAX_CHUNKS;
  const selected = selectPreloadChunks(Array.from(byId.values()), refs, {
    maxChunks,
    taskStatementIds: options?.taskStatementIds,
  });

  const ruUnits =
    reportedReadUnits > 0 ? reportedReadUnits : Math.max(1, fetchPageCount) * 4;

  const trackingState = shouldRunRuTracking(options?.ruTracking);
  if (trackingState.active && fetchPageCount > 0) {
    try {
      await recordPineconeRuUsage({
        operation: 'preload',
        discretionary: false,
        ruUnits,
        learnerId: options?.ruTracking?.learnerId ?? null,
        pool: options?.ruTracking?.pool,
        config: options?.ruTracking?.config,
        now: options?.ruTracking?.now,
      });
    } catch (err) {
      if (trackingState.explicit) throw err;
    }
  }

  return {
    chunks: selected,
    pineconeMs: Math.round(performance.now() - start),
    resolvedNamespace,
    ...(trackingState.active || reportedReadUnits > 0 ? { ruUnitsConsumed: ruUnits } : {}),
  };
}

/**
 * Runtime `search_docs` hybrid retrieval:
 * - Default: 2-clause server-side RRF (dense llama-text-embed-v2 + BM25 on chunk_text/heading_path/identifiers, rankConstant: 60)
 * - Optional: 3-clause RRF (+ pinecone-sparse-english-v0) or selective standalone bge-reranker-v2-m3 w/ logged 429/error fallback
 * - Optional metadata filters (strictly selective allowlisted fields) with automatic unscoped retry when filtered hits < 2
 * - Selective sibling neighbor expansion (#idx-1/#idx+1) when chunk_count > 1
 * - Enforces Pinecone RU 95% discretionary cap cleanly (returning structured `pinecone_ru_capped` degradation)
 */
export async function searchDocs(
  params: SearchDocsParams,
  deps?: SearchDocsDeps
): Promise<SearchDocsResult> {
  const mode = params.mode ?? 'rrf2';
  const topK = params.topK ?? 6;
  const candidateK = mode === 'rrf2_rerank' ? Math.max(24, topK) : topK;
  const examCode = normalizeExamCode(params.examCode ?? params.contract?.examCode ?? 'ccar-f');
  const namespace = resolvePineconeNamespace(params.namespace, examCode);
  const policyOpts: NormalizeRecordPolicyOptions = {
    examCode,
    guideVersion: params.guideVersion,
    contract: params.contract,
    manifest: params.manifest,
    env: params.env,
  };

  let cleanTaskStatement: string | undefined;
  if (params.taskStatement !== undefined) {
    const trimmed = params.taskStatement.trim();
    if (trimmed.length > MAX_TASK_STATEMENT_FILTER_LENGTH) {
      throw new Error(
        `taskStatement filter exceeds maximum length of ${MAX_TASK_STATEMENT_FILTER_LENGTH} characters (got ${trimmed.length})`
      );
    }
    if (trimmed.length > 0) {
      cleanTaskStatement = trimmed;
    }
  }

  const transport = deps?.transport ?? createSdkSearchTransport(namespace, examCode);
  const logger = deps?.logger ?? console;

  const trackingState = shouldRunRuTracking(deps?.ruTracking);
  if (trackingState.active) {
    try {
      const budgetCheck = await checkPineconeRuBudget({
        operation: 'search_docs',
        discretionary: true,
        pool: deps?.ruTracking?.pool,
        config: deps?.ruTracking?.config,
        now: deps?.ruTracking?.now,
      });
      if (!budgetCheck.allowed) {
        return {
          chunks: [],
          pineconeMs: 0,
          rerankMs: null,
          rerankFallbackReason: null,
          unscopedRetryUsed: false,
          neighborExpansionCount: 0,
          resolvedNamespace: namespace,
          mode,
          degraded: true,
          degradationReason: 'pinecone_ru_capped',
          degradationMessage: budgetCheck.degradationMessage,
          ruUnitsConsumed: 0,
        };
      }
    } catch (err) {
      if (trackingState.explicit) throw err;
    }
  }

  const filterClauses: Record<string, unknown> = {};
  if (params.examDomain) filterClauses.exam_domains = { $eq: params.examDomain };
  if (cleanTaskStatement) filterClauses.task_statements = { $eq: cleanTaskStatement };
  if (params.productArea) filterClauses.product_area = { $eq: params.productArea };
  if (params.symbols && params.symbols.length > 0) {
    filterClauses.symbols = { $in: params.symbols };
  }
  const hasFilter = Object.keys(filterClauses).length > 0;

  const scoreBy: Array<Record<string, unknown>> = [
    {
      alias: 'semantic',
      type: 'embed',
      fields: ['chunk_text'],
      query: params.query,
    },
    {
      alias: 'lexical',
      type: 'text',
      fields: ['chunk_text', 'heading_path', 'identifiers'],
      query: params.query,
    },
  ];
  const fusionClauses: Record<string, { weight: number }> = {
    semantic: { weight: 1.0 },
    lexical: { weight: 0.95 },
  };
  if (mode === 'rrf3') {
    scoreBy.push({
      alias: 'sparse',
      type: 'sparse_embed',
      fields: ['chunk_text'],
      query: params.query,
    });
    fusionClauses.sparse = { weight: 0.75 };
  }

  const runSearch = async (filter?: object) => {
    return transport.search({
      topK: candidateK,
      scoreBy,
      fusion: {
        type: 'rrf',
        rankConstant: 60,
        clauses: fusionClauses,
      },
      includeFields: [...INCLUDE_FIELDS],
      ...(filter ? { filter } : {}),
    });
  };

  let searchCallCount = 0;
  let reportedSearchRu = 0;
  const t0 = performance.now();
  searchCallCount += 1;
  let res = await runSearch(hasFilter ? filterClauses : undefined);
  if (typeof res.usage?.readUnits === 'number' && res.usage.readUnits >= 0) {
    reportedSearchRu += res.usage.readUnits;
  }
  let unscopedRetryUsed = false;

  // Automatic unscoped retry when filtered hits < 2
  if (hasFilter && (res.matches?.length ?? 0) < 2) {
    searchCallCount += 1;
    const unscoped = await runSearch(undefined);
    if (typeof unscoped.usage?.readUnits === 'number' && unscoped.usage.readUnits >= 0) {
      reportedSearchRu += unscoped.usage.readUnits;
    }
    unscopedRetryUsed = true;
    const seen = new Set((res.matches ?? []).map((m) => m._id));
    const merged = [
      ...(res.matches ?? []),
      ...(unscoped.matches ?? []).filter((m) => !seen.has(m._id)),
    ].slice(0, candidateK);
    res = { ...unscoped, matches: merged };
  }
  const pineconeMs = Math.round(performance.now() - t0);

  let chunks = (res.matches ?? [])
    .map((m) => normalizeRecord(m._id, m as Record<string, unknown>, m._score ?? null, policyOpts))
    .filter((c) => Boolean(c.citationUrl));

  let rerankMs: number | null = null;
  let rerankFallbackReason: string | null = null;
  let rerankSucceeded = false;

  if (mode === 'rrf2_rerank' && chunks.length > 1) {
    const r0 = performance.now();
    try {
      if (!transport.rerank) {
        throw new Error('Rerank transport is not configured');
      }
      const reranked = await transport.rerank({
        model: PINECONE_RERANK_MODEL,
        query: params.query,
        documents: chunks.map((c) => ({ id: c.id, text: c.chunkText.slice(0, 2600) })),
        rankFields: ['text'],
        topN: Math.min(topK, chunks.length),
        returnDocuments: false,
        parameters: { truncate: 'END' },
      });
      rerankMs = Math.round(performance.now() - r0);
      rerankSucceeded = true;
      const reordered: RetrievedChunk[] = [];
      for (const item of reranked.data ?? []) {
        const match = chunks[item.index];
        if (match) {
          reordered.push({ ...match, score: item.score });
        }
      }
      if (reordered.length > 0) {
        chunks = reordered;
      } else {
        chunks = chunks.slice(0, topK);
      }
    } catch (err) {
      rerankMs = Math.round(performance.now() - r0);
      const errClass = normalizeRedactedErrorClass(err) ?? 'unknown_error';
      rerankFallbackReason = isRateLimit429Error(err)
        ? `429_rate_limit: ${errClass}`
        : `rerank_error: ${errClass}`;
      logger.warn(
        `[pinecone] ${PINECONE_RERANK_MODEL} fallback to raw RRF:`,
        rerankFallbackReason
      );
      chunks = chunks.slice(0, topK);
    }
  } else {
    chunks = chunks.slice(0, topK);
  }

  // Selective sibling neighbor expansion (#idx-1 / #idx+1) for top-2 multi-chunk sections when enabled
  let neighborExpansionCount = 0;
  let neighborRu = 0;
  if (params.expandNeighbors && chunks.length > 0) {
    const existingIds = new Set(chunks.map((c) => c.id));
    const neighborIds: string[] = [];
    for (const c of chunks.slice(0, 2)) {
      if (c.chunkCount > 1) {
        if (c.chunkIndex > 0) {
          const prevId = `${c.sectionKey}#${String(c.chunkIndex - 1).padStart(3, '0')}`;
          if (!existingIds.has(prevId) && !neighborIds.includes(prevId)) {
            neighborIds.push(prevId);
          }
        }
        if (c.chunkIndex + 1 < c.chunkCount) {
          const nextId = `${c.sectionKey}#${String(c.chunkIndex + 1).padStart(3, '0')}`;
          if (!existingIds.has(nextId) && !neighborIds.includes(nextId)) {
            neighborIds.push(nextId);
          }
        }
      }
    }
    if (neighborIds.length > 0) {
      const fetched = await transport.fetch({
        ids: neighborIds.slice(0, 4),
        includeFields: [...INCLUDE_FIELDS],
      });
      neighborRu =
        typeof fetched.usage?.readUnits === 'number' && fetched.usage.readUnits >= 0
          ? fetched.usage.readUnits
          : 2;
      const neighbors = Object.entries(fetched.documents ?? {})
        .map(([id, fields]) =>
          normalizeRecord(id, fields as Record<string, unknown>, null, policyOpts)
        )
        .filter((c) => Boolean(c.citationUrl));
      neighborExpansionCount = neighbors.length;
      chunks = [...chunks, ...neighbors];
    }
  }

  const totalSearchRu =
    (reportedSearchRu > 0 ? reportedSearchRu : searchCallCount * 10) + neighborRu;

  if (trackingState.active) {
    try {
      await recordPineconeRuUsage({
        operation: 'search_docs',
        discretionary: true,
        ruUnits: totalSearchRu,
        learnerId: deps?.ruTracking?.learnerId ?? null,
        pool: deps?.ruTracking?.pool,
        config: deps?.ruTracking?.config,
        now: deps?.ruTracking?.now,
      });
      if (rerankSucceeded) {
        await recordPineconeRuUsage({
          operation: 'rerank',
          discretionary: true,
          learnerId: deps?.ruTracking?.learnerId ?? null,
          pool: deps?.ruTracking?.pool,
          config: deps?.ruTracking?.config,
          now: deps?.ruTracking?.now,
        });
      }
    } catch (err) {
      if (trackingState.explicit) throw err;
    }
  }

  return {
    chunks,
    pineconeMs,
    rerankMs,
    rerankFallbackReason,
    unscopedRetryUsed,
    neighborExpansionCount,
    resolvedNamespace: res.namespace || namespace,
    mode,
    ...(trackingState.active
      ? {
          degraded: false,
          degradationReason: null,
          degradationMessage: null,
          ruUnitsConsumed: totalSearchRu,
        }
      : reportedSearchRu > 0 || neighborRu > 0
        ? { ruUnitsConsumed: totalSearchRu }
        : {}),
  };
}
