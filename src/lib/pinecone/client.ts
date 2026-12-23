import { Pinecone } from '@pinecone-database/pinecone';
import type { Pool } from 'pg';
import {
  checkPineconeRuBudget,
  recordPineconeRuUsage,
  type PineconeRuConfig,
} from '@/lib/limits/pinecone-ru';
import { isApprovedCitationUrl } from './corpus-manifest';
import {
  PINECONE_RERANK_MODEL,
  assertValidPineconeDirectHost,
} from './index-schema';

export const DEFAULT_READ_NAMESPACE =
  process.env.PINECONE_NAMESPACE || 'cca-f-knowledge-staging';
export const DEFAULT_STAGING_WRITE_NAMESPACE =
  'cca-f-knowledge-staging-v20261223-1';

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

export interface SearchDocsParams {
  query: string;
  examDomain?: 'd1' | 'd2' | 'd3' | 'd4' | 'd5';
  taskStatement?: string;
  productArea?: 'agent-sdk' | 'claude-code' | 'anthropic-api' | 'mcp' | 'exam-guide';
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

export function getKnowledgeIndex(namespace: string = DEFAULT_READ_NAMESPACE) {
  const host = process.env.PINECONE_INDEX_HOST;
  if (!host) throw new Error('PINECONE_INDEX_HOST is not set');
  const validatedHost = assertValidPineconeDirectHost(host);
  return getPineconeClient().index({ host: validatedHost, namespace });
}

function createSdkSearchTransport(namespace: string): PineconeSearchTransport {
  const index = getKnowledgeIndex(namespace);
  return {
    async search(req) {
      const res = await index.documents.search({
        topK: req.topK,
        scoreBy: req.scoreBy as unknown as Parameters<typeof index.documents.search>[0]['scoreBy'],
        fusion: req.fusion,
        includeFields: req.includeFields,
        ...(req.filter ? { filter: req.filter } : {}),
      });
      return {
        namespace: res.namespace,
        matches: res.matches as PineconeSearchResponse['matches'],
      };
    },
    async fetch(req) {
      const res = await index.documents.fetch(
        req as Parameters<typeof index.documents.fetch>[0]
      );
      return {
        namespace: res.namespace,
        documents: res.documents as Record<string, Record<string, unknown>> | undefined,
        pagination: res.pagination,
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
  return /\b429\b|too many requests|rate[- ]?limit/i.test(msg);
}

function normalizeRecord(
  id: string,
  raw: Record<string, unknown>,
  score: number | null
): RetrievedChunk {
  const rawCitationUrl = String(raw.citation_url ?? raw.canonical_url ?? '');
  const safeCitationUrl = isApprovedCitationUrl(rawCitationUrl) ? rawCitationUrl : '';
  return {
    id,
    score,
    chunkText: String(raw.chunk_text ?? ''),
    headingPath: String(raw.heading_path ?? ''),
    sectionKey: String(raw.section_key ?? ''),
    docSlug: String(raw.doc_slug ?? ''),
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
 * sorted deterministically by `(section_key, chunk_index)`.
 *
 * Deterministic preloads (`discretionary: false`) are NEVER blocked by the 95%
 * discretionary Pinecone RU cap, while still recording RU usage for 70%/90% alerts.
 */
export async function fetchCoreLessonSources(
  refs: SourceRef[],
  options?: {
    namespace?: string;
    maxChunks?: number;
    transport?: PineconeSearchTransport;
    ruTracking?: PineconeRuTrackingOptions;
  }
): Promise<{
  chunks: RetrievedChunk[];
  pineconeMs: number;
  resolvedNamespace: string;
  ruUnitsConsumed?: number;
}> {
  const start = performance.now();
  const namespace = options?.namespace ?? DEFAULT_READ_NAMESPACE;
  const transport = options?.transport ?? createSdkSearchTransport(namespace);
  const byId = new Map<string, RetrievedChunk>();
  let resolvedNamespace = namespace;
  let fetchPageCount = 0;
  let reportedReadUnits = 0;

  const sectionKeys = refs
    .filter((r): r is { type: 'section'; sectionKey: string } => r.type === 'section')
    .map((r) => r.sectionKey);
  const docSlugs = refs
    .filter((r): r is { type: 'page'; docSlug: string } => r.type === 'page')
    .map((r) => r.docSlug);

  const fetchByFilter = async (filter: object) => {
    let paginationToken: string | undefined;
    do {
      fetchPageCount += 1;
      const res = await transport.fetch({
        filter,
        includeFields: [...INCLUDE_FIELDS],
        limit: 100,
        ...(paginationToken ? { paginationToken } : {}),
      });
      if (res.namespace) resolvedNamespace = res.namespace;
      if (typeof res.usage?.readUnits === 'number' && res.usage.readUnits >= 0) {
        reportedReadUnits += res.usage.readUnits;
      }
      for (const [docId, fields] of Object.entries(res.documents ?? {})) {
        const rec = normalizeRecord(docId, fields as Record<string, unknown>, null);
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

  const ordered = Array.from(byId.values()).sort((a, b) => {
    const cmp = a.sectionKey.localeCompare(b.sectionKey);
    if (cmp !== 0) return cmp;
    return a.chunkIndex - b.chunkIndex;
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

  const maxChunks = options?.maxChunks ?? 16;
  return {
    chunks: ordered.slice(0, maxChunks),
    pineconeMs: Math.round(performance.now() - start),
    resolvedNamespace,
    ...(trackingState.active ? { ruUnitsConsumed: ruUnits } : {}),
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
  const namespace = params.namespace ?? DEFAULT_READ_NAMESPACE;
  const transport = deps?.transport ?? createSdkSearchTransport(namespace);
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
  if (params.taskStatement) filterClauses.task_statements = { $eq: params.taskStatement };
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
    .map((m) => normalizeRecord(m._id, m as Record<string, unknown>, m._score ?? null))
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
      const msg = err instanceof Error ? err.message : String(err);
      rerankFallbackReason = isRateLimit429Error(err)
        ? `429_rate_limit: ${msg}`
        : `rerank_error: ${msg}`;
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
        .map(([id, fields]) => normalizeRecord(id, fields as Record<string, unknown>, null))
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
      : {}),
  };
}
