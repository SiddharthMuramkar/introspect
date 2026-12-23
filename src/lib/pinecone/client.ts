import { Pinecone } from '@pinecone-database/pinecone';
import { isApprovedCitationUrl } from './corpus-manifest';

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
  return getPineconeClient().index({ host, namespace });
}

function normalizeRecord(id: string, raw: Record<string, unknown>, score: number | null): RetrievedChunk {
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

/**
 * Deterministic Lesson-start / Debrief preload via paginated `documents.fetch({ filter })`,
 * explicitly handling both section refs (`section_key`) and page refs (`doc_slug`),
 * sorted deterministically by `(section_key, chunk_index)`.
 */
export async function fetchCoreLessonSources(
  refs: SourceRef[],
  options?: { namespace?: string; maxChunks?: number }
): Promise<{ chunks: RetrievedChunk[]; pineconeMs: number; resolvedNamespace: string }> {
  const start = performance.now();
  const index = getKnowledgeIndex(options?.namespace ?? DEFAULT_READ_NAMESPACE);
  const byId = new Map<string, RetrievedChunk>();
  let resolvedNamespace = options?.namespace ?? DEFAULT_READ_NAMESPACE;

  const sectionKeys = refs
    .filter((r): r is { type: 'section'; sectionKey: string } => r.type === 'section')
    .map((r) => r.sectionKey);
  const docSlugs = refs
    .filter((r): r is { type: 'page'; docSlug: string } => r.type === 'page')
    .map((r) => r.docSlug);

  const fetchByFilter = async (filter: object) => {
    let paginationToken: string | undefined;
    do {
      const res = await index.documents.fetch({
        filter,
        includeFields: [...INCLUDE_FIELDS],
        limit: 100,
        ...(paginationToken ? { paginationToken } : {}),
      });
      if (res.namespace) resolvedNamespace = res.namespace;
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

  const maxChunks = options?.maxChunks ?? 16;
  return {
    chunks: ordered.slice(0, maxChunks),
    pineconeMs: Math.round(performance.now() - start),
    resolvedNamespace,
  };
}

/**
 * Runtime `search_docs` hybrid retrieval:
 * - Default: 2-clause server-side RRF (dense llama-text-embed-v2 + BM25 on chunk_text/heading_path/identifiers)
 * - Optional: 3-clause RRF (+ pinecone-sparse-english-v0) or selective standalone bge-reranker-v2-m3 w/ logged 429 fallback
 * - Optional metadata filters with automatic unscoped retry on weak/empty filtered hits
 * - Selective sibling neighbor expansion (#idx-1/#idx+1) when chunk_count > 1
 */
export async function searchDocs(params: SearchDocsParams): Promise<SearchDocsResult> {
  const mode = params.mode ?? 'rrf2';
  const topK = params.topK ?? 6;
  const candidateK = mode === 'rrf2_rerank' ? Math.max(24, topK) : topK;
  const namespace = params.namespace ?? DEFAULT_READ_NAMESPACE;
  const index = getKnowledgeIndex(namespace);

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
    return index.documents.search({
      topK: candidateK,
      scoreBy: scoreBy as unknown as Parameters<typeof index.documents.search>[0]['scoreBy'],
      fusion: {
        type: 'rrf',
        rankConstant: 60,
        clauses: fusionClauses,
      },
      includeFields: [...INCLUDE_FIELDS],
      ...(filter ? { filter } : {}),
    });
  };

  const t0 = performance.now();
  let res = await runSearch(hasFilter ? filterClauses : undefined);
  let unscopedRetryUsed = false;

  // Automatic unscoped retry on weak/empty filtered hits (Issue #10)
  if (hasFilter && (res.matches?.length ?? 0) < 2) {
    const unscoped = await runSearch(undefined);
    unscopedRetryUsed = true;
    // Merge filtered hits first, then unscoped hits deduped by _id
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

  if (mode === 'rrf2_rerank' && chunks.length > 1) {
    const r0 = performance.now();
    try {
      const pc = getPineconeClient();
      const reranked = await pc.inference.rerank({
        model: 'bge-reranker-v2-m3',
        query: params.query,
        documents: chunks.map((c) => ({ id: c.id, text: c.chunkText.slice(0, 2600) })),
        rankFields: ['text'],
        topN: Math.min(topK, chunks.length),
        returnDocuments: false,
        parameters: { truncate: 'END' },
      });
      rerankMs = Math.round(performance.now() - r0);
      const reordered: RetrievedChunk[] = [];
      for (const item of reranked.data ?? []) {
        const match = chunks[item.index];
        if (match) {
          reordered.push({ ...match, score: item.score });
        }
      }
      if (reordered.length > 0) chunks = reordered;
    } catch (err) {
      rerankMs = Math.round(performance.now() - r0);
      const msg = err instanceof Error ? err.message : String(err);
      rerankFallbackReason = msg.includes('429') ? `429_rate_limit: ${msg}` : `rerank_error: ${msg}`;
      console.warn('[pinecone] bge-reranker-v2-m3 fallback to raw RRF:', rerankFallbackReason);
      chunks = chunks.slice(0, topK);
    }
  } else {
    chunks = chunks.slice(0, topK);
  }

  // Selective sibling neighbor expansion (#idx-1 / #idx+1) for top-2 multi-chunk sections when enabled
  let neighborExpansionCount = 0;
  if (params.expandNeighbors && chunks.length > 0) {
    const existingIds = new Set(chunks.map((c) => c.id));
    const neighborIds: string[] = [];
    for (const c of chunks.slice(0, 2)) {
      if (c.chunkCount > 1) {
        if (c.chunkIndex > 0) {
          const prevId = `${c.sectionKey}#${String(c.chunkIndex - 1).padStart(3, '0')}`;
          if (!existingIds.has(prevId)) neighborIds.push(prevId);
        }
        if (c.chunkIndex + 1 < c.chunkCount) {
          const nextId = `${c.sectionKey}#${String(c.chunkIndex + 1).padStart(3, '0')}`;
          if (!existingIds.has(nextId)) neighborIds.push(nextId);
        }
      }
    }
    if (neighborIds.length > 0) {
      const fetched = await index.documents.fetch({
        ids: neighborIds.slice(0, 4),
        includeFields: [...INCLUDE_FIELDS],
      });
      const neighbors = Object.entries(fetched.documents ?? {})
        .map(([id, fields]) => normalizeRecord(id, fields as Record<string, unknown>, null))
        .filter((c) => Boolean(c.citationUrl));
      neighborExpansionCount = neighbors.length;
      chunks = [...chunks, ...neighbors];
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
  };
}
