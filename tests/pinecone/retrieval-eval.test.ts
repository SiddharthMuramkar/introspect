import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { closeDbPools } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { createIsolatedTestDatabase } from '../helpers/pg-test-db';
import { Pinecone } from '@pinecone-database/pinecone';
import {
  CURATED_CORPUS_MANIFEST,
  EXAM_GUIDE_V1_2_PDF_URL,
  detectOutOfScopeSubtree,
  isAllowedOfficialHostUrl,
  isApprovedCitationUrl,
} from '@/lib/pinecone/corpus-manifest';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import { resolveVerifiedGradingSourceRefs } from '@/lib/assessments/grading';
import {
  fetchCoreLessonSources,
  searchDocs,
  type PineconeFetchResponse,
  type PineconeSearchTransport,
  type RetrievedChunk,
} from '@/lib/pinecone/client';
import { chunkMarkdownDocument } from '@/lib/pinecone/chunker';
import { GOLDEN_RETRIEVAL_QUERIES } from '@/lib/pinecone/golden-queries';
import {
  RETRIEVAL_GATE_MAX_WARM_P95_RERANK_MS,
  RETRIEVAL_GATE_MAX_WARM_P95_RRF2_MS,
  RETRIEVAL_GATE_MIN_MRR_AT_5,
  RETRIEVAL_GATE_MIN_RECALL_AT_5,
  formatEvalReportJson,
  formatEvalReportMarkdown,
  runEvalRetrievalCli,
  runRetrievalEval,
} from '@/lib/pinecone/eval';
import { createInMemoryPineconeAdapter } from '@/lib/testing/adapters';

function buildCorpusFixtureChunks(): RetrievedChunk[] {
  const chunks: RetrievedChunk[] = [];
  const docMap = new Map(CURATED_CORPUS_MANIFEST.map((d) => [d.docSlug, d]));

  for (const q of GOLDEN_RETRIEVAL_QUERIES) {
    const primarySlug = q.expectedDocSlugs[0];
    const entry = docMap.get(primarySlug);
    if (!entry) continue;
    const anchor = `sec-${q.id.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`;
    const sectionKey = `${primarySlug}#${anchor}`;
    const citationUrl =
      entry.kind === 'exam_guide_pdf'
        ? `${EXAM_GUIDE_V1_2_PDF_URL}#page=41`
        : `${entry.canonicalUrl}#${anchor}`;
    chunks.push({
      id: `${sectionKey}#000`,
      score: 0.95,
      chunkText: `[${entry.docTitle} > ${anchor}]\n\n${q.query} ${q.expectedTerm ?? ''} ${(q.symbols ?? []).join(' ')}`,
      headingPath: `${entry.docTitle} > ${anchor}`,
      sectionKey,
      docSlug: primarySlug,
      sourcePortal: entry.sourcePortal,
      examDomains: q.examDomain ? [q.examDomain] : entry.examDomains,
      taskStatements: entry.taskStatements,
      productArea: q.productArea ?? entry.productArea,
      scopeStatus: q.category === 'out_of_scope_rule' ? 'out_of_scope_rule' : entry.scopeStatus,
      symbols: q.symbols ?? (q.expectedTerm ? [q.expectedTerm] : []),
      citationUrl,
      docTitle: entry.docTitle,
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
      ...(entry.kind === 'exam_guide_pdf' ? { pdfPage: 41 } : {}),
    });
  }
  return chunks;
}

describe('Pinecone Runtime searchDocs (2-clause RRF, unscoped retry, sibling expansion, reranker 429 fallback)', () => {
  it('runs 2-clause dense + BM25 RRF (rankConstant=60) by default without calling rerank', async () => {
    const searchCalls: Array<Record<string, unknown>> = [];
    const rerankSpy = vi.fn();

    const transport: PineconeSearchTransport = {
      async search(req) {
        searchCalls.push(req as unknown as Record<string, unknown>);
        return {
          namespace: 'cca-f-test-ns',
          matches: [
            {
              _id: 'agent-sdk/hooks#outputs#000',
              _score: 0.88,
              chunk_text: '[Claude Agent SDK — Hooks > Outputs]\n\nPreToolUse permissionDecision deny.',
              heading_path: 'Claude Agent SDK — Hooks > Outputs',
              section_key: 'agent-sdk/hooks#outputs',
              doc_slug: 'agent-sdk/hooks',
              source_portal: 'code_docs',
              exam_domains: ['d1'],
              task_statements: ['1.5'],
              product_area: 'agent-sdk',
              scope_status: 'core',
              symbols: ['PreToolUse', 'permissionDecision'],
              citation_url: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              doc_title: 'Claude Agent SDK — Hooks',
              doc_version: '2026-12-23',
              chunk_index: 0,
              chunk_count: 1,
            },
          ],
        };
      },
      async fetch() {
        return { namespace: 'cca-f-test-ns', documents: {} };
      },
      rerank: rerankSpy,
    };

    const res = await searchDocs(
      { query: 'PreToolUse permissionDecision', namespace: 'cca-f-test-ns', topK: 5 },
      { transport }
    );

    expect(res.mode).toBe('rrf2');
    expect(res.rerankMs).toBeNull();
    expect(res.rerankFallbackReason).toBeNull();
    expect(rerankSpy).not.toHaveBeenCalled();
    expect(searchCalls).toHaveLength(1);
    expect(searchCalls[0].fusion).toEqual({
      type: 'rrf',
      rankConstant: 60,
      clauses: {
        semantic: { weight: 1.0 },
        lexical: { weight: 0.95 },
      },
    });
    expect(searchCalls[0].scoreBy).toEqual([
      { alias: 'semantic', type: 'embed', fields: ['chunk_text'], query: 'PreToolUse permissionDecision' },
      {
        alias: 'lexical',
        type: 'text',
        fields: ['chunk_text', 'heading_path', 'identifiers'],
        query: 'PreToolUse permissionDecision',
      },
    ]);
    expect(res.chunks).toHaveLength(1);
    expect(res.chunks[0].id).toBe('agent-sdk/hooks#outputs#000');
  });

  it('performs automatic unscoped retry when filtered hits < 2 and expands siblings when chunk_count > 1', async () => {
    let callCount = 0;
    const fetchedIds: string[][] = [];

    const transport: PineconeSearchTransport = {
      async search(req) {
        callCount += 1;
        if (req.filter) {
          // Only 1 filtered match -> triggers unscoped retry!
          return {
            namespace: 'cca-f-test-ns',
            matches: [
              {
                _id: 'agent-sdk/hooks#outputs#001',
                _score: 0.9,
                chunk_text: 'Middle chunk of outputs section',
                heading_path: 'Claude Agent SDK — Hooks > Outputs',
                section_key: 'agent-sdk/hooks#outputs',
                doc_slug: 'agent-sdk/hooks',
                source_portal: 'code_docs',
                exam_domains: ['d1'],
                task_statements: ['1.5'],
                product_area: 'agent-sdk',
                scope_status: 'core',
                symbols: ['PreToolUse'],
                citation_url: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
                doc_title: 'Claude Agent SDK — Hooks',
                doc_version: '2026-12-23',
                chunk_index: 1,
                chunk_count: 3,
              },
            ],
          };
        }
        return {
          namespace: 'cca-f-test-ns',
          matches: [
            {
              _id: 'agent-sdk/hooks#outputs#001',
              _score: 0.9,
              chunk_text: 'Middle chunk of outputs section',
              heading_path: 'Claude Agent SDK — Hooks > Outputs',
              section_key: 'agent-sdk/hooks#outputs',
              doc_slug: 'agent-sdk/hooks',
              source_portal: 'code_docs',
              exam_domains: ['d1'],
              task_statements: ['1.5'],
              product_area: 'agent-sdk',
              scope_status: 'core',
              symbols: ['PreToolUse'],
              citation_url: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              doc_title: 'Claude Agent SDK — Hooks',
              doc_version: '2026-12-23',
              chunk_index: 1,
              chunk_count: 3,
            },
            {
              _id: 'claude-code/hooks#pretooluse#000',
              _score: 0.75,
              chunk_text: 'Claude Code PreToolUse reference',
              heading_path: 'Claude Code — Hooks > PreToolUse',
              section_key: 'claude-code/hooks#pretooluse',
              doc_slug: 'claude-code/hooks',
              source_portal: 'code_docs',
              exam_domains: ['d1', 'd3'],
              task_statements: ['1.5'],
              product_area: 'claude-code',
              scope_status: 'core',
              symbols: ['PreToolUse'],
              citation_url: 'https://code.claude.com/docs/en/hooks#pretooluse',
              doc_title: 'Claude Code — Hooks Reference',
              doc_version: '2026-12-23',
              chunk_index: 0,
              chunk_count: 1,
            },
          ],
        };
      },
      async fetch(req): Promise<PineconeFetchResponse> {
        if (req.ids) fetchedIds.push(req.ids);
        return {
          namespace: 'cca-f-test-ns',
          documents: {
            'agent-sdk/hooks#outputs#000': {
              chunk_text: 'Prev sibling chunk 0',
              heading_path: 'Claude Agent SDK — Hooks > Outputs',
              section_key: 'agent-sdk/hooks#outputs',
              doc_slug: 'agent-sdk/hooks',
              source_portal: 'code_docs',
              exam_domains: ['d1'],
              task_statements: ['1.5'],
              product_area: 'agent-sdk',
              scope_status: 'core',
              symbols: ['PreToolUse'],
              citation_url: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              doc_title: 'Claude Agent SDK — Hooks',
              doc_version: '2026-12-23',
              chunk_index: 0,
              chunk_count: 3,
            },
            'agent-sdk/hooks#outputs#002': {
              chunk_text: 'Next sibling chunk 2',
              heading_path: 'Claude Agent SDK — Hooks > Outputs',
              section_key: 'agent-sdk/hooks#outputs',
              doc_slug: 'agent-sdk/hooks',
              source_portal: 'code_docs',
              exam_domains: ['d1'],
              task_statements: ['1.5'],
              product_area: 'agent-sdk',
              scope_status: 'core',
              symbols: ['PreToolUse'],
              citation_url: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              doc_title: 'Claude Agent SDK — Hooks',
              doc_version: '2026-12-23',
              chunk_index: 2,
              chunk_count: 3,
            },
          },
        };
      },
    };

    const res = await searchDocs(
      {
        query: 'PreToolUse outputs',
        examDomain: 'd1',
        expandNeighbors: true,
        topK: 5,
        namespace: 'cca-f-test-ns',
      },
      { transport }
    );

    expect(callCount).toBe(2);
    expect(res.unscopedRetryUsed).toBe(true);
    expect(fetchedIds).toEqual([['agent-sdk/hooks#outputs#000', 'agent-sdk/hooks#outputs#002']]);
    expect(res.neighborExpansionCount).toBe(2);
    expect(res.chunks.map((c) => c.id)).toEqual([
      'agent-sdk/hooks#outputs#001',
      'claude-code/hooks#pretooluse#000',
      'agent-sdk/hooks#outputs#000',
      'agent-sdk/hooks#outputs#002',
    ]);
  });

  it('catches bge-reranker-v2-m3 429 rate limits and errors, returning raw RRF results intact and logging rerankFallbackReason', async () => {
    const warnSpy = vi.fn();

    const makeTransport = (errToThrow: Error): PineconeSearchTransport => ({
      async search() {
        return {
          namespace: 'cca-f-test-ns',
          matches: [
            {
              _id: 'agent-sdk/hooks#outputs#000',
              _score: 0.91,
              chunk_text: 'RRF Rank 1 chunk',
              heading_path: 'Claude Agent SDK — Hooks > Outputs',
              section_key: 'agent-sdk/hooks#outputs',
              doc_slug: 'agent-sdk/hooks',
              source_portal: 'code_docs',
              exam_domains: ['d1'],
              task_statements: ['1.5'],
              product_area: 'agent-sdk',
              scope_status: 'core',
              symbols: ['PreToolUse'],
              citation_url: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              doc_title: 'Claude Agent SDK — Hooks',
              doc_version: '2026-12-23',
              chunk_index: 0,
              chunk_count: 1,
            },
            {
              _id: 'claude-code/hooks#pretooluse#000',
              _score: 0.84,
              chunk_text: 'RRF Rank 2 chunk',
              heading_path: 'Claude Code — Hooks > PreToolUse',
              section_key: 'claude-code/hooks#pretooluse',
              doc_slug: 'claude-code/hooks',
              source_portal: 'code_docs',
              exam_domains: ['d1', 'd3'],
              task_statements: ['1.5'],
              product_area: 'claude-code',
              scope_status: 'core',
              symbols: ['PreToolUse'],
              citation_url: 'https://code.claude.com/docs/en/hooks#pretooluse',
              doc_title: 'Claude Code — Hooks Reference',
              doc_version: '2026-12-23',
              chunk_index: 0,
              chunk_count: 1,
            },
          ],
        };
      },
      async fetch() {
        return { namespace: 'cca-f-test-ns', documents: {} };
      },
      async rerank() {
        throw errToThrow;
      },
    });

    const res429 = await searchDocs(
      { query: 'PreToolUse hook', mode: 'rrf2_rerank', topK: 2, namespace: 'cca-f-test-ns' },
      { transport: makeTransport(new Error('HTTP 429 Too Many Requests: monthly rerank quota exceeded')), logger: { warn: warnSpy } }
    );

    expect(res429.chunks.map((c) => c.id)).toEqual([
      'agent-sdk/hooks#outputs#000',
      'claude-code/hooks#pretooluse#000',
    ]);
    expect(res429.rerankFallbackReason).toMatch(/^429_rate_limit:/);
    expect(res429.rerankMs).not.toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);

    const resErr = await searchDocs(
      { query: 'PreToolUse hook', mode: 'rrf2_rerank', topK: 2, namespace: 'cca-f-test-ns' },
      { transport: makeTransport(new Error('Upstream 503 Service Unavailable')), logger: { warn: warnSpy } }
    );
    expect(resErr.chunks.map((c) => c.id)).toEqual([
      'agent-sdk/hooks#outputs#000',
      'claude-code/hooks#pretooluse#000',
    ]);
    expect(resErr.rerankFallbackReason).toMatch(/^rerank_error:/);
    expect(warnSpy).toHaveBeenCalledTimes(2);

    // Happy-path reranking reorders chunks cleanly when bge-reranker-v2-m3 succeeds
    const happyTransport: PineconeSearchTransport = {
      async search() {
        return {
          namespace: 'cca-f-test-ns',
          matches: [
            {
              _id: 'claude-code/hooks#pretooluse#000',
              _score: 0.9,
              chunk_text: 'Rank 1 before rerank',
              heading_path: 'Claude Code — Hooks > PreToolUse',
              section_key: 'claude-code/hooks#pretooluse',
              doc_slug: 'claude-code/hooks',
              source_portal: 'code_docs',
              exam_domains: ['d1'],
              task_statements: ['1.5'],
              product_area: 'claude-code',
              scope_status: 'core',
              symbols: ['PreToolUse'],
              citation_url: 'https://code.claude.com/docs/en/hooks#pretooluse',
              doc_title: 'Claude Code — Hooks Reference',
              doc_version: '2026-12-23',
              chunk_index: 0,
              chunk_count: 1,
            },
            {
              _id: 'agent-sdk/hooks#outputs#000',
              _score: 0.85,
              chunk_text: 'Rank 2 before rerank',
              heading_path: 'Claude Agent SDK — Hooks > Outputs',
              section_key: 'agent-sdk/hooks#outputs',
              doc_slug: 'agent-sdk/hooks',
              source_portal: 'code_docs',
              exam_domains: ['d1'],
              task_statements: ['1.5'],
              product_area: 'agent-sdk',
              scope_status: 'core',
              symbols: ['PreToolUse'],
              citation_url: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              doc_title: 'Claude Agent SDK — Hooks',
              doc_version: '2026-12-23',
              chunk_index: 0,
              chunk_count: 1,
            },
          ],
        };
      },
      async fetch() {
        return { namespace: 'cca-f-test-ns', documents: {} };
      },
      async rerank() {
        return {
          data: [
            { index: 1, score: 0.99 },
            { index: 0, score: 0.71 },
          ],
        };
      },
    };
    const rerankedRes = await searchDocs(
      { query: 'Agent SDK hooks outputs', mode: 'rrf2_rerank', topK: 2, namespace: 'cca-f-test-ns' },
      { transport: happyTransport }
    );
    expect(rerankedRes.rerankFallbackReason).toBeNull();
    expect(rerankedRes.chunks.map((c) => c.id)).toEqual([
      'agent-sdk/hooks#outputs#000',
      'claude-code/hooks#pretooluse#000',
    ]);
  });

  it('preloads paginated section_key and doc_slug refs deterministically while stripping disallowed URLs', async () => {
    const fetchTransport: PineconeSearchTransport = {
      async search() {
        return { namespace: 'cca-f-test-ns', matches: [] };
      },
      async fetch(req): Promise<PineconeFetchResponse> {
        const filter = req.filter as Record<string, unknown> | undefined;
        if (filter && 'section_key' in filter) {
          if (!req.paginationToken) {
            return {
              namespace: 'cca-f-test-ns',
              documents: {
                'agent-sdk/hooks#outputs#001': {
                  chunk_text: 'Chunk 1',
                  heading_path: 'Hooks > Outputs',
                  section_key: 'agent-sdk/hooks#outputs',
                  doc_slug: 'agent-sdk/hooks',
                  source_portal: 'code_docs',
                  exam_domains: ['d1'],
                  task_statements: ['1.5'],
                  product_area: 'agent-sdk',
                  scope_status: 'core',
                  symbols: [],
                  citation_url: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
                  doc_title: 'Hooks',
                  doc_version: '2026-12-23',
                  chunk_index: 1,
                  chunk_count: 2,
                },
                'evil/doc#bad#000': {
                  chunk_text: 'Injected evil URL chunk',
                  heading_path: 'Evil',
                  section_key: 'agent-sdk/hooks#outputs',
                  doc_slug: 'agent-sdk/hooks',
                  source_portal: 'code_docs',
                  exam_domains: ['d1'],
                  task_statements: ['1.5'],
                  product_area: 'agent-sdk',
                  scope_status: 'core',
                  symbols: [],
                  citation_url: 'https://evil.example/phish#outputs',
                  doc_title: 'Evil',
                  doc_version: '2026-12-23',
                  chunk_index: 2,
                  chunk_count: 2,
                },
              },
              pagination: { next: 'page-2' },
            };
          }
          return {
            namespace: 'cca-f-test-ns',
            documents: {
              'agent-sdk/hooks#outputs#000': {
                chunk_text: 'Chunk 0',
                heading_path: 'Hooks > Outputs',
                section_key: 'agent-sdk/hooks#outputs',
                doc_slug: 'agent-sdk/hooks',
                source_portal: 'code_docs',
                exam_domains: ['d1'],
                task_statements: ['1.5'],
                product_area: 'agent-sdk',
                scope_status: 'core',
                symbols: [],
                citation_url: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
                doc_title: 'Hooks',
                doc_version: '2026-12-23',
                chunk_index: 0,
                chunk_count: 2,
              },
            },
          };
        }
        return {
          namespace: 'cca-f-test-ns',
          documents: {
            'claude-code/hooks#overview#000': {
              chunk_text: 'Page ref chunk',
              heading_path: 'Claude Code Hooks',
              section_key: 'claude-code/hooks#overview',
              doc_slug: 'claude-code/hooks',
              source_portal: 'code_docs',
              exam_domains: ['d1'],
              task_statements: ['1.5'],
              product_area: 'claude-code',
              scope_status: 'core',
              symbols: [],
              citation_url: 'https://code.claude.com/docs/en/hooks#overview',
              doc_title: 'Claude Code Hooks',
              doc_version: '2026-12-23',
              chunk_index: 0,
              chunk_count: 1,
            },
          },
        };
      },
    };

    const preloaded = await fetchCoreLessonSources(
      [
        { type: 'section', sectionKey: 'agent-sdk/hooks#outputs' },
        { type: 'page', docSlug: 'claude-code/hooks' },
      ],
      { namespace: 'cca-f-test-ns', transport: fetchTransport }
    );
    expect(preloaded.chunks.map((c) => c.id)).toEqual([
      'agent-sdk/hooks#outputs#000',
      'claude-code/hooks#overview#000',
      'agent-sdk/hooks#outputs#001',
    ]);
  });

  it('round-robins across all three documents listed by topic-2-1-lesson-1 with Task Statement priority in both production fetch and the in-memory adapter', async () => {
    const makeDocChunk = (
      docSlug: string,
      sectionAnchor: string,
      chunkIndex: number,
      chunkCount: number,
      taskStatements: string[],
      canonicalBase: string,
      docTitle: string
    ): RetrievedChunk => {
      const sectionKey = `${docSlug}#${sectionAnchor}`;
      return {
        id: `${sectionKey}#${String(chunkIndex).padStart(3, '0')}`,
        score: null,
        chunkText: `${docTitle} passage ${sectionAnchor} #${chunkIndex}`,
        headingPath: `${docTitle} > ${sectionAnchor}`,
        sectionKey,
        docSlug,
        sourcePortal: docSlug.startsWith('mcp/') ? 'mcp_spec' : 'platform_docs',
        examDomains: ['d2'],
        taskStatements,
        productArea: docSlug.startsWith('mcp/') ? 'mcp' : 'anthropic-api',
        scopeStatus: 'core',
        symbols: [],
        citationUrl: `${canonicalBase}#${sectionAnchor}`,
        docTitle,
        docVersion: '2026-12-23',
        chunkIndex,
        chunkCount,
      };
    };

    const mcpBase = 'https://modelcontextprotocol.io/specification/2026-07-28/server/tools';
    const defineBase = 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools';
    const howBase = 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works';

    // 20 MCP chunks (alphabetically first: "mcp/..." < "platform/..."),
    // plus define-tools & how-tool-use-works chunks mixing TS 2.1 (Lesson TS) and non-2.1 chunks.
    const fixtures: RetrievedChunk[] = [
      ...Array.from({ length: 16 }, (_, idx) =>
        makeDocChunk(
          'mcp/spec-server-tools',
          'a-protocol-messages',
          idx,
          16,
          ['2.2'],
          mcpBase,
          'MCP Specification — Server Tools'
        )
      ),
      ...Array.from({ length: 4 }, (_, idx) =>
        makeDocChunk(
          'mcp/spec-server-tools',
          'z-tool-definitions',
          idx,
          4,
          ['2.1', '2.2'],
          mcpBase,
          'MCP Specification — Server Tools'
        )
      ),
      makeDocChunk(
        'platform/define-tools',
        'a-general-notes',
        0,
        2,
        ['2.3'],
        defineBase,
        'Claude Platform — Define Tools'
      ),
      makeDocChunk(
        'platform/define-tools',
        'a-general-notes',
        1,
        2,
        ['2.3'],
        defineBase,
        'Claude Platform — Define Tools'
      ),
      ...Array.from({ length: 5 }, (_, idx) =>
        makeDocChunk(
          'platform/define-tools',
          'z-input-schema',
          idx,
          5,
          ['2.1'],
          defineBase,
          'Claude Platform — Define Tools'
        )
      ),
      makeDocChunk(
        'platform/how-tool-use-works',
        'a-advanced-routing',
        0,
        1,
        ['2.3'],
        howBase,
        'Claude Platform — How Tool Use Works'
      ),
      ...Array.from({ length: 6 }, (_, idx) =>
        makeDocChunk(
          'platform/how-tool-use-works',
          'b-tool-use-lifecycle',
          idx,
          6,
          ['2.1'],
          howBase,
          'Claude Platform — How Tool Use Works'
        )
      ),
    ];

    const refs = [
      { type: 'page' as const, docSlug: 'platform/define-tools' },
      { type: 'page' as const, docSlug: 'platform/how-tool-use-works' },
      { type: 'page' as const, docSlug: 'mcp/spec-server-tools' },
    ];

    const transport: PineconeSearchTransport = {
      async search() {
        return { namespace: 'cca-f-test-ns', matches: [] };
      },
      async fetch(): Promise<PineconeFetchResponse> {
        const documents: Record<string, Record<string, unknown>> = {};
        // Return in deliberately scrambled order (MCP first, reversed chunks)
        for (const chunk of [...fixtures].reverse()) {
          documents[chunk.id] = {
            chunk_text: chunk.chunkText,
            heading_path: chunk.headingPath,
            section_key: chunk.sectionKey,
            doc_slug: chunk.docSlug,
            source_portal: chunk.sourcePortal,
            exam_domains: chunk.examDomains,
            task_statements: chunk.taskStatements,
            product_area: chunk.productArea,
            scope_status: chunk.scopeStatus,
            symbols: chunk.symbols,
            citation_url: chunk.citationUrl,
            doc_title: chunk.docTitle,
            doc_version: chunk.docVersion,
            chunk_index: chunk.chunkIndex,
            chunk_count: chunk.chunkCount,
          };
        }
        return { namespace: 'cca-f-test-ns', documents };
      },
    };

    const prod = await fetchCoreLessonSources(refs, {
      namespace: 'cca-f-test-ns',
      maxChunks: 16,
      taskStatementIds: ['2.1'],
      transport,
    });

    const adapter = createInMemoryPineconeAdapter(fixtures, { namespace: 'cca-f-test-ns' });
    const inMemory = await adapter.fetchCoreLessonSources(refs, {
      namespace: 'cca-f-test-ns',
      maxChunks: 16,
      taskStatementIds: ['2.1'],
    });

    // Exact parity between production Pinecone preload and in-memory test adapter
    expect(prod.chunks.map((c) => c.id)).toEqual(inMemory.chunks.map((c) => c.id));
    expect(prod.chunks).toHaveLength(16);

    // Every listed document is represented (6 define-tools, 5 how-tool-use-works, 5 mcp)
    const countsByDoc = new Map<string, number>();
    for (const chunk of prod.chunks) {
      countsByDoc.set(chunk.docSlug, (countsByDoc.get(chunk.docSlug) ?? 0) + 1);
    }
    expect(countsByDoc.get('platform/define-tools')).toBe(6);
    expect(countsByDoc.get('platform/how-tool-use-works')).toBe(5);
    expect(countsByDoc.get('mcp/spec-server-tools')).toBe(5);

    // Exact round-robin turns in the order the Lesson lists its documents,
    // with Task Statement 2.1 chunks prioritized before non-2.1 chunks, then document order.
    expect(prod.chunks.map((c) => c.id)).toEqual([
      // Round 1
      'platform/define-tools#z-input-schema#000',
      'platform/how-tool-use-works#b-tool-use-lifecycle#000',
      'mcp/spec-server-tools#z-tool-definitions#000',
      // Round 2
      'platform/define-tools#z-input-schema#001',
      'platform/how-tool-use-works#b-tool-use-lifecycle#001',
      'mcp/spec-server-tools#z-tool-definitions#001',
      // Round 3
      'platform/define-tools#z-input-schema#002',
      'platform/how-tool-use-works#b-tool-use-lifecycle#002',
      'mcp/spec-server-tools#z-tool-definitions#002',
      // Round 4
      'platform/define-tools#z-input-schema#003',
      'platform/how-tool-use-works#b-tool-use-lifecycle#003',
      'mcp/spec-server-tools#z-tool-definitions#003',
      // Round 5 (MCP exhausted its 4 TS-2.1 chunks -> falls back to document order a-protocol-messages#000)
      'platform/define-tools#z-input-schema#004',
      'platform/how-tool-use-works#b-tool-use-lifecycle#004',
      'mcp/spec-server-tools#a-protocol-messages#000',
      // Round 6 (slot 16: define-tools exhausted TS-2.1 -> falls back to a-general-notes#000)
      'platform/define-tools#a-general-notes#000',
    ]);
  });

  it('fills remaining preload slots when one document has fewer chunks and preserves PDF page order within a document', async () => {
    const examGuideUrl = EXAM_GUIDE_V1_2_PDF_URL;
    const fixtures: RetrievedChunk[] = [
      {
        id: 'exam-guide/ccar-f-v1.2#page-10-summary#000',
        score: null,
        chunkText: 'Page 10 summary',
        headingPath: 'Exam Guide > Page 10',
        sectionKey: 'exam-guide/ccar-f-v1.2#page-10-summary',
        docSlug: 'exam-guide/ccar-f-v1.2',
        sourcePortal: 'exam_guide',
        examDomains: ['d1'],
        taskStatements: ['1.4'],
        productArea: 'exam-guide',
        scopeStatus: 'core',
        symbols: [],
        citationUrl: `${examGuideUrl}#page=10`,
        docTitle: 'Exam Guide',
        docVersion: '2026-12-23',
        chunkIndex: 0,
        chunkCount: 1,
        pdfPage: 10,
      },
      {
        id: 'exam-guide/ccar-f-v1.2#page-7-task-14#000',
        score: null,
        chunkText: 'Page 7 task statement',
        headingPath: 'Exam Guide > Page 7',
        sectionKey: 'exam-guide/ccar-f-v1.2#page-7-task-14',
        docSlug: 'exam-guide/ccar-f-v1.2',
        sourcePortal: 'exam_guide',
        examDomains: ['d1'],
        taskStatements: ['1.4'],
        productArea: 'exam-guide',
        scopeStatus: 'core',
        symbols: [],
        citationUrl: `${examGuideUrl}#page=7`,
        docTitle: 'Exam Guide',
        docVersion: '2026-12-23',
        chunkIndex: 0,
        chunkCount: 1,
        pdfPage: 7,
      },
      ...Array.from({ length: 6 }, (_, idx) => ({
        id: `agent-sdk/hooks#outputs#${String(idx).padStart(3, '0')}`,
        score: null,
        chunkText: `Hook chunk ${idx}`,
        headingPath: 'Hooks > Outputs',
        sectionKey: 'agent-sdk/hooks#outputs',
        docSlug: 'agent-sdk/hooks',
        sourcePortal: 'code_docs',
        examDomains: ['d1'],
        taskStatements: ['1.4'],
        productArea: 'agent-sdk',
        scopeStatus: 'core',
        symbols: [],
        citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
        docTitle: 'Claude Agent SDK — Hooks',
        docVersion: '2026-12-23',
        chunkIndex: idx,
        chunkCount: 6,
      })),
    ];

    const adapter = createInMemoryPineconeAdapter(fixtures, { namespace: 'cca-f-test-ns' });
    const res = await adapter.fetchCoreLessonSources(
      [
        { type: 'page', docSlug: 'exam-guide/ccar-f-v1.2' },
        { type: 'page', docSlug: 'agent-sdk/hooks' },
      ],
      { namespace: 'cca-f-test-ns', maxChunks: 6 }
    );

    expect(res.chunks.map((c) => c.id)).toEqual([
      'exam-guide/ccar-f-v1.2#page-7-task-14#000',
      'agent-sdk/hooks#outputs#000',
      'exam-guide/ccar-f-v1.2#page-10-summary#000',
      'agent-sdk/hooks#outputs#001',
      'agent-sdk/hooks#outputs#002',
      'agent-sdk/hooks#outputs#003',
    ]);
  });
});

describe('25-30 Labeled Golden Retrieval Evaluation & Release Gates', () => {
  it('defines 25-30 golden queries covering all 5 Exam Domains, exact symbols, mixed topics, and §17 scope boundaries', () => {
    expect(GOLDEN_RETRIEVAL_QUERIES.length).toBeGreaterThanOrEqual(25);
    expect(GOLDEN_RETRIEVAL_QUERIES.length).toBeLessThanOrEqual(30);

    const manifestSlugs = new Set(CURATED_CORPUS_MANIFEST.map((d) => d.docSlug));
    const categories = new Set(GOLDEN_RETRIEVAL_QUERIES.map((q) => q.category));
    expect(categories.has('d1_hooks_and_loop')).toBe(true);
    expect(categories.has('d2_tools_and_mcp')).toBe(true);
    expect(categories.has('d3_claude_code_config')).toBe(true);
    expect(categories.has('d4_prompts_and_batch')).toBe(true);
    expect(categories.has('d5_context_and_reliability')).toBe(true);
    expect(categories.has('exact_symbol')).toBe(true);
    expect(categories.has('out_of_scope_rule')).toBe(true);
    expect(GOLDEN_RETRIEVAL_QUERIES.some((q) => q.isMixedTopic === true)).toBe(true);

    for (const q of GOLDEN_RETRIEVAL_QUERIES) {
      for (const slug of q.expectedDocSlugs) {
        expect(manifestSlugs.has(slug), `Query ${q.id} references unknown docSlug ${slug}`).toBe(
          true
        );
      }
    }
  });

  it('passes release gates against Pinecone adapter seam (Recall@5 >= 90%, MRR@5 >= 0.75, 0 anchor regressions, warm p95 <= 150ms) and emits JSON + Markdown reports', async () => {
    const fixtures = buildCorpusFixtureChunks();
    const adapter = createInMemoryPineconeAdapter(fixtures, { namespace: 'cca-f-eval-pass' });

    const report = await runRetrievalEval({
      namespace: 'cca-f-eval-pass',
      modes: ['rrf2'],
      requiredAnchors: fixtures.slice(0, 5).map((c) => ({ type: 'section', sectionKey: c.sectionKey })),
      searchFn: (params) => adapter.searchDocs(params),
      fetchRefsFn: (refs, opts) => adapter.fetchCoreLessonSources(refs, opts),
    });

    expect(report.gatePassed).toBe(true);
    expect(report.modes).toHaveLength(1);
    const rrf2 = report.modes[0];
    expect(rrf2.recallAt5).toBeGreaterThanOrEqual(RETRIEVAL_GATE_MIN_RECALL_AT_5);
    expect(rrf2.mrrAt5).toBeGreaterThanOrEqual(RETRIEVAL_GATE_MIN_MRR_AT_5);
    expect(rrf2.anchorRegressions).toHaveLength(0);
    expect(rrf2.totalP95Ms).toBeLessThanOrEqual(RETRIEVAL_GATE_MAX_WARM_P95_RRF2_MS);
    expect(rrf2.gate.passed).toBe(true);

    const json = formatEvalReportJson(report);
    expect(JSON.parse(json).gatePassed).toBe(true);

    const md = formatEvalReportMarkdown(report);
    expect(md).toContain('# Pinecone Golden Retrieval Evaluation Report');
    expect(md).toContain('PASS');
    expect(md).toContain('rrf2');
  });

  it('validates the exact canonical URL of a chunked HTML article with no heading ID', async () => {
    const article = CURATED_CORPUS_MANIFEST.find(
      (entry) => entry.docSlug === 'anthropic-research/multi-agent-research-system'
    );
    if (!article) throw new Error('Expected a curated HTML article.');
    const [chunk] = chunkMarkdownDocument(
      article,
      '# Multi-agent research systems\n\n## Coordinate independent researchers\n\n' +
        'Independent researchers can gather evidence in parallel before a lead agent synthesizes it.'
    );
    expect(chunk.citation_url).toBe(article.canonicalUrl);

    const [fixture] = buildCorpusFixtureChunks();
    const retrieved: RetrievedChunk = {
      ...fixture,
      id: chunk._id,
      chunkText: chunk.chunk_text,
      sectionKey: chunk.section_key,
      docSlug: article.docSlug,
      sourcePortal: article.sourcePortal,
      citationUrl: chunk.citation_url,
    };
    const query = {
      ...GOLDEN_RETRIEVAL_QUERIES[0],
      expectedDocSlugs: [article.docSlug],
      expectedSectionKeys: [retrieved.sectionKey],
    };
    const namespace = 'cca-f-html-citation';
    const evaluate = (chunks: RetrievedChunk[]) => runRetrievalEval({
      namespace,
      modes: ['rrf2'],
      queries: [query],
      requiredAnchors: [{ type: 'section', sectionKey: retrieved.sectionKey }],
      warmupCount: 0,
      searchFn: async () => ({
        chunks,
        mode: 'rrf2',
        resolvedNamespace: namespace,
        pineconeMs: 1,
        rerankMs: null,
        rerankFallbackReason: null,
        neighborExpansionCount: 0,
        unscopedRetryUsed: false,
      }),
      fetchRefsFn: async () => ({ chunks, resolvedNamespace: namespace, pineconeMs: 1 }),
    });

    const approved = await evaluate([retrieved]);
    expect(approved.modes[0].anchorRegressions).toEqual([]);
    expect(approved.gatePassed).toBe(true);

    const wrongArticle = {
      ...retrieved,
      citationUrl: 'https://www.anthropic.com/research/building-effective-agents',
    };
    const anchorlessMarkdown = { ...fixture, citationUrl: fixture.citationUrl.split('#')[0] };
    const pdfFixture = buildCorpusFixtureChunks().find(
      (candidate) => candidate.docSlug === 'exam-guide/ccar-f-v1.2'
    );
    if (!pdfFixture) throw new Error('Expected an official Exam Guide fixture.');
    const anchorlessPdf = { ...pdfFixture, citationUrl: EXAM_GUIDE_V1_2_PDF_URL };
    const rejected = await evaluate([wrongArticle, anchorlessMarkdown, anchorlessPdf]);
    expect(rejected.modes[0].anchorRegressions.map(({ kind }) => kind)).toEqual([
      'missing_required_anchor',
      'invalid_citation_url',
      'invalid_citation_url',
      'invalid_citation_url',
    ]);
    expect(rejected.gatePassed).toBe(false);
  });

  it('fails release gates with non-zero CLI exit code on recall/MRR regression, anchor regression, or p95 latency budget breach', async () => {
    const fixtures = buildCorpusFixtureChunks();
    const adapter = createInMemoryPineconeAdapter(fixtures, { namespace: 'cca-f-eval-fail' });

    // 1. Latency budget breach (> 150ms for rrf2, > 350ms for rrf2_rerank)
    const slowReport = await runRetrievalEval({
      namespace: 'cca-f-eval-fail',
      modes: ['rrf2', 'rrf2_rerank'],
      searchFn: async (params) => {
        const res = await adapter.searchDocs(params);
        return {
          ...res,
          pineconeMs: params.mode === 'rrf2' ? 190 : 120,
          rerankMs: params.mode === 'rrf2_rerank' ? 280 : null, // 120 + 280 = 400ms > 350ms
        };
      },
      fetchRefsFn: (refs, opts) => adapter.fetchCoreLessonSources(refs, opts),
    });
    expect(slowReport.gatePassed).toBe(false);
    expect(slowReport.modes[0].totalP95Ms).toBeGreaterThan(RETRIEVAL_GATE_MAX_WARM_P95_RRF2_MS);
    expect(slowReport.modes[0].gate.passed).toBe(false);
    expect(slowReport.modes[1].totalP95Ms).toBeGreaterThan(RETRIEVAL_GATE_MAX_WARM_P95_RERANK_MS);
    expect(slowReport.modes[1].gate.passed).toBe(false);

    // 2. Anchor regression (required section_key missing in candidate namespace)
    const anchorFailReport = await runRetrievalEval({
      namespace: 'cca-f-eval-fail',
      modes: ['rrf2'],
      requiredAnchors: [
        { type: 'section', sectionKey: 'agent-sdk/hooks#deleted-missing-anchor' },
      ],
      searchFn: (params) => adapter.searchDocs(params),
      fetchRefsFn: (refs, opts) => adapter.fetchCoreLessonSources(refs, opts),
    });
    expect(anchorFailReport.gatePassed).toBe(false);
    expect(anchorFailReport.modes[0].anchorRegressions.length).toBeGreaterThan(0);

    // 3. Recall/MRR failure + CLI exitCode = 1 + JSON/MD file output
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t27-eval-'));
    const outJson = path.join(tmpDir, 'eval.json');
    const outMd = path.join(tmpDir, 'eval.md');
    try {
      const cliRes = await runEvalRetrievalCli(
        ['--namespace', 'cca-f-eval-fail', '--modes', 'rrf2', '--out-json', outJson, '--out-md', outMd],
        {
          searchFn: async (params) => ({
            chunks: [],
            pineconeMs: 12,
            rerankMs: null,
            rerankFallbackReason: null,
            unscopedRetryUsed: false,
            neighborExpansionCount: 0,
            resolvedNamespace: params.namespace ?? 'cca-f-eval-fail',
            mode: params.mode ?? 'rrf2',
          }),
          fetchRefsFn: async () => ({ chunks: [], pineconeMs: 1, resolvedNamespace: 'cca-f-eval-fail' }),
        }
      );

      expect(cliRes.exitCode).toBe(1);
      expect(cliRes.report.gatePassed).toBe(false);
      const writtenJson = JSON.parse(await fs.readFile(outJson, 'utf8'));
      const writtenMd = await fs.readFile(outMd, 'utf8');
      expect(writtenJson.gatePassed).toBe(false);
      expect(writtenMd).toContain('FAIL');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('content-publish-perf-F3: checkRequiredAnchors batches > 40 requiredAnchors into <= 40-element fetchRefsFn calls', async () => {
    const fixtures = buildCorpusFixtureChunks();
    const adapter = createInMemoryPineconeAdapter(fixtures, { namespace: 'cca-f-batch-40' });

    // Create 85 unique required anchors (> 2 batches of 40)
    const manyAnchors = Array.from({ length: 85 }, (_, i) => ({
      type: 'section' as const,
      sectionKey: `agent-sdk/hooks#sec-batch-${i}`,
    }));
    const manyChunks: RetrievedChunk[] = manyAnchors.map((a) => ({
      ...fixtures[0],
      id: `${a.sectionKey}#000`,
      sectionKey: a.sectionKey,
      docSlug: 'agent-sdk/hooks',
      citationUrl: `https://code.claude.com/docs/en/agent-sdk/hooks#${a.sectionKey.split('#')[1]}`,
    }));

    const callSizes: number[] = [];
    const report = await runRetrievalEval({
      namespace: 'cca-f-batch-40',
      modes: ['rrf2'],
      queries: GOLDEN_RETRIEVAL_QUERIES.slice(0, 2),
      requiredAnchors: manyAnchors,
      warmupCount: 0,
      searchFn: (params) => adapter.searchDocs(params),
      fetchRefsFn: async (refs) => {
        callSizes.push(refs.length);
        const wanted = new Set(
          refs.map((r) => (r.type === 'section' ? r.sectionKey : r.docSlug))
        );
        return {
          chunks: manyChunks.filter((c) => wanted.has(c.sectionKey)),
          pineconeMs: 1,
          resolvedNamespace: 'cca-f-batch-40',
        };
      },
    });

    expect(callSizes).toEqual([40, 40, 5]);
    expect(report.modes[0].anchorRegressions).toEqual([]);
  });

  it('content-publish-perf-F2: default runRetrievalEval disables RU tracking (0 DB queries, 0 pinecone_ru_usage rows, passes even at >= 95% RU cap)', async () => {
    const db = await createIsolatedTestDatabase('eval_no_ru');
    const pool = new Pool({ connectionString: db.connectionString });
    const prevDatabaseUrl = process.env.DATABASE_URL;
    const prevPineconeKey = process.env.PINECONE_API_KEY;
    const prevPineconeHost = process.env.PINECONE_INDEX_HOST;
    try {
      delete process.env.PINECONE_API_KEY;
      delete process.env.PINECONE_INDEX_HOST;
      await runMigrations({ connectionString: db.connectionString });
      // Seed >= 95% of default 20,000,000 monthly RU budget into pinecone_ru_usage!
      await pool.query(
        `INSERT INTO pinecone_ru_usage (operation, discretionary, ru_units, learner_id)
         VALUES ('search_docs', true, 19500000, NULL)`
      );

      await closeDbPools();
      process.env.DATABASE_URL = db.connectionString;

      const fixtures = buildCorpusFixtureChunks();
      const firstFixture = fixtures[0];
      const transport: PineconeSearchTransport = {
        async search() {
          return {
            namespace: 'cca-f-eval-no-ru',
            matches: [
              {
                _id: firstFixture.id,
                _score: 0.99,
                chunk_text: firstFixture.chunkText,
                heading_path: firstFixture.headingPath,
                section_key: firstFixture.sectionKey,
                doc_slug: firstFixture.docSlug,
                source_portal: firstFixture.sourcePortal,
                exam_domains: firstFixture.examDomains,
                task_statements: firstFixture.taskStatements,
                product_area: firstFixture.productArea,
                scope_status: firstFixture.scopeStatus,
                symbols: firstFixture.symbols,
                citation_url: firstFixture.citationUrl,
                doc_title: firstFixture.docTitle,
                doc_version: firstFixture.docVersion,
                chunk_index: firstFixture.chunkIndex,
                chunk_count: firstFixture.chunkCount,
              },
            ],
          };
        },
        async fetch() {
          return {
            namespace: 'cca-f-eval-no-ru',
            documents: {
              [firstFixture.id]: {
                chunk_text: firstFixture.chunkText,
                heading_path: firstFixture.headingPath,
                section_key: firstFixture.sectionKey,
                doc_slug: firstFixture.docSlug,
                source_portal: firstFixture.sourcePortal,
                exam_domains: firstFixture.examDomains,
                task_statements: firstFixture.taskStatements,
                product_area: firstFixture.productArea,
                scope_status: firstFixture.scopeStatus,
                symbols: firstFixture.symbols,
                citation_url: firstFixture.citationUrl,
                doc_title: firstFixture.docTitle,
                doc_version: firstFixture.docVersion,
                chunk_index: firstFixture.chunkIndex,
                chunk_count: firstFixture.chunkCount,
              },
            },
          };
        },
      };

      // Exercise the REAL default searchDocs / fetchCoreLessonSources code path inside runRetrievalEval
      // by injecting transport via default wrapper (testing default ruTracking: { enabled: false })
      const report = await runRetrievalEval({
        namespace: 'cca-f-eval-no-ru',
        modes: ['rrf2'],
        queries: [GOLDEN_RETRIEVAL_QUERIES[0]],
        requiredAnchors: [{ type: 'section', sectionKey: firstFixture.sectionKey }],
        warmupCount: 0,
        // Use searchTransport so runRetrievalEval's default searchDocs/fetchCoreLessonSources path runs!
        searchTransport: transport,
      });

      expect(report.gatePassed).toBe(true);
      expect(report.modes[0].recallAt5).toBe(1);
      expect(globalThis.__introspectRuntimePool).toBeUndefined();

      const ruCountRes = await pool.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM pinecone_ru_usage`
      );
      expect(Number(ruCountRes.rows[0].count)).toBe(1); // only our seeded row; 0 added!
    } finally {
      await closeDbPools();
      if (prevDatabaseUrl !== undefined) process.env.DATABASE_URL = prevDatabaseUrl;
      else delete process.env.DATABASE_URL;
      if (prevPineconeKey !== undefined) process.env.PINECONE_API_KEY = prevPineconeKey;
      else delete process.env.PINECONE_API_KEY;
      if (prevPineconeHost !== undefined) process.env.PINECONE_INDEX_HOST = prevPineconeHost;
      else delete process.env.PINECONE_INDEX_HOST;
      await pool.end();
      await db.drop();
    }
  });

  it('aligns isAllowedOfficialUrl, isAllowedOfficialHostUrl, detectOutOfScopeSubtree, and isApprovedCitationUrl on PDF URLs and §17 subtrees', () => {
    expect(isAllowedOfficialUrl(EXAM_GUIDE_V1_2_PDF_URL)).toBe(true);
    expect(isAllowedOfficialUrl(`${EXAM_GUIDE_V1_2_PDF_URL}#page=7`)).toBe(true);
    expect(isAllowedOfficialUrl(`${EXAM_GUIDE_V1_2_PDF_URL}#page=0`)).toBe(false);
    expect(isAllowedOfficialUrl(`${EXAM_GUIDE_V1_2_PDF_URL}?evil=1`)).toBe(false);
    expect(isAllowedOfficialUrl(`${EXAM_GUIDE_V1_2_PDF_URL}.evil.pdf`)).toBe(false);

    expect(isAllowedOfficialHostUrl(`${EXAM_GUIDE_V1_2_PDF_URL}#page=0`)).toBe(false);
    expect(isAllowedOfficialHostUrl(`${EXAM_GUIDE_V1_2_PDF_URL}?evil=1`)).toBe(false);
    expect(isAllowedOfficialHostUrl(`${EXAM_GUIDE_V1_2_PDF_URL}.evil.pdf`)).toBe(false);

    expect(isApprovedCitationUrl(`${EXAM_GUIDE_V1_2_PDF_URL}?evil=1`)).toBe(false);
    expect(isApprovedCitationUrl(`${EXAM_GUIDE_V1_2_PDF_URL}.evil.pdf`)).toBe(false);
    expect(detectOutOfScopeSubtree(`${EXAM_GUIDE_V1_2_PDF_URL}.evil/amazon-bedrock`).excluded).toBe(true);

    // §17 out-of-scope subtrees MUST be rejected consistently by both isAllowedOfficialUrl and isApprovedCitationUrl
    const outOfScopeUrl = 'https://code.claude.com/docs/en/amazon-bedrock';
    expect(isAllowedOfficialUrl(outOfScopeUrl)).toBe(false);
    expect(isApprovedCitationUrl(outOfScopeUrl)).toBe(false);
  });

  it('rejects official-host URLs whose path cannot be fully percent-decoded', () => {
    for (const path of [
      '%62edrock/%ZZ', // malformed escape beside an encoded §17 segment
      'hooks/%ZZ',
      'hooks/%E0%A4%A',
      'hooks%', // bare percent sign
      '%2562edrock/%25ZZ', // malformed only after the first decode
      '%25252562edrock/overview', // encoded four times over
      `${'%25'.repeat(200)}62edrock/overview`,
    ]) {
      const url = `https://platform.claude.com/docs/en/${path}`;
      expect(isAllowedOfficialUrl(url), url).toBe(false);
      expect(isApprovedCitationUrl(url), url).toBe(false);
    }

    // Well-formed escapes outside §17 stay allowed
    expect(isAllowedOfficialUrl('https://code.claude.com/docs/en/agent%2Dsdk/hooks')).toBe(true);
    expect(isAllowedOfficialUrl('https://code.claude.com/docs/en/caf%C3%A9#50%25')).toBe(true);
  });

  it('rejects official-host URLs that hide a §17 segment behind an encoded delimiter', () => {
    for (const path of [
      'bedrock%20',
      'bedrock%2520', // encoded twice
      'bedrock%3Fx',
      'bedrock%23x',
      'bedrock%00',
      'bedrock%C2%A0', // no-break space
      'x%5Cbedrock',
    ]) {
      const url = `https://platform.claude.com/docs/en/${path}`;
      expect(isAllowedOfficialUrl(url), url).toBe(false);
      expect(isApprovedCitationUrl(url), url).toBe(false);
    }

    // The same delimiters outside the path stay allowed
    expect(isAllowedOfficialUrl('https://code.claude.com/docs/en/hooks?q=a%20b#x%3Fy')).toBe(true);
  });

  it('keeps every corpus manifest URL and every citation resolved from content/ allowed', async () => {
    for (const entry of CURATED_CORPUS_MANIFEST) {
      expect(isAllowedOfficialUrl(entry.sourceUrl), entry.sourceUrl).toBe(true);
      expect(isAllowedOfficialUrl(entry.canonicalUrl), entry.canonicalUrl).toBe(true);
    }

    const contentDir = path.join(process.cwd(), 'content');
    const files = await fs.readdir(contentDir, { recursive: true });
    const refs = new Map<string, { ref_type: string; ref_value: string }>();
    let authoredRefCount = 0;
    let parsedRefCount = 0;
    for (const file of files) {
      if (!file.endsWith('.yaml')) continue;
      const text = await fs.readFile(path.join(contentDir, file), 'utf8');
      authoredRefCount += text.match(/\bref_value:/g)?.length ?? 0;
      for (const [, refType, refValue] of text.matchAll(
        /ref_type:\s*["']?([a-z_]+)["']?\s*\n\s*ref_value:\s*["']?([^"'\n]+?)["']?\s*\n/g
      )) {
        parsedRefCount += 1;
        refs.set(`${refType}:${refValue}`, { ref_type: refType, ref_value: refValue });
      }
    }
    expect(authoredRefCount).toBeGreaterThan(0);
    expect(parsedRefCount).toBe(authoredRefCount);

    for (const ref of refs.values()) {
      const resolved = resolveVerifiedGradingSourceRefs([ref]);
      expect(resolved, `No allowed citation URL for ${ref.ref_type} "${ref.ref_value}"`).toHaveLength(1);
      expect(isAllowedOfficialUrl(resolved[0].url), resolved[0].url).toBe(true);
    }
  });

  it('redacts raw upstream error details in rerankFallbackReason while preserving 429_rate_limit:/rerank_error: prefixes', async () => {
    const warnSpy = vi.fn();
    const makeTransport = (errToThrow: Error): PineconeSearchTransport => ({
      async search() {
        return {
          namespace: 'cca-f-test-ns',
          matches: [
            {
              _id: 'agent-sdk/hooks#outputs#000',
              _score: 0.9,
              chunk_text: 'PreToolUse hook outputs',
              heading_path: 'Hooks > Outputs',
              section_key: 'agent-sdk/hooks#outputs',
              doc_slug: 'agent-sdk/hooks',
              source_portal: 'code_docs',
              exam_domains: ['d1'],
              task_statements: ['1.5'],
              product_area: 'agent-sdk',
              scope_status: 'core',
              symbols: ['PreToolUse'],
              citation_url: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              doc_title: 'Hooks',
              doc_version: '2026-12-23',
              chunk_index: 0,
              chunk_count: 1,
            },
            {
              _id: 'claude-code/hooks#pretooluse#000',
              _score: 0.85,
              chunk_text: 'Claude Code PreToolUse',
              heading_path: 'Claude Code > PreToolUse',
              section_key: 'claude-code/hooks#pretooluse',
              doc_slug: 'claude-code/hooks',
              source_portal: 'code_docs',
              exam_domains: ['d1'],
              task_statements: ['1.5'],
              product_area: 'claude-code',
              scope_status: 'core',
              symbols: ['PreToolUse'],
              citation_url: 'https://code.claude.com/docs/en/hooks#pretooluse',
              doc_title: 'Hooks',
              doc_version: '2026-12-23',
              chunk_index: 0,
              chunk_count: 1,
            },
          ],
        };
      },
      async fetch() {
        return { namespace: 'cca-f-test-ns', documents: {} };
      },
      async rerank() {
        throw errToThrow;
      },
    });

    const res429 = await searchDocs(
      { query: 'PreToolUse', mode: 'rrf2_rerank', topK: 2, namespace: 'cca-f-test-ns' },
      {
        transport: makeTransport(
          new Error('HTTP 429 Bearer pcsk_super_secret_1234567890 alice@example.com')
        ),
        logger: { warn: warnSpy },
      }
    );
    expect(res429.rerankFallbackReason).toMatch(/^429_rate_limit:/);
    expect(res429.rerankFallbackReason).not.toContain('pcsk_super_secret_1234567890');
    expect(res429.rerankFallbackReason).not.toContain('alice@example.com');

    const res503 = await searchDocs(
      { query: 'PreToolUse', mode: 'rrf2_rerank', topK: 2, namespace: 'cca-f-test-ns' },
      {
        transport: makeTransport(
          new Error('Upstream 503 postgres://u:secretpass@host/db failed')
        ),
        logger: { warn: warnSpy },
      }
    );
    expect(res503.rerankFallbackReason).toMatch(/^rerank_error:/);
    expect(res503.rerankFallbackReason).not.toContain('secretpass');
    expect(warnSpy).toHaveBeenCalledTimes(2);
  });

  it('forwards SDK usage.readUnits from documents.search() and documents.fetch() into ruUnitsConsumed', async () => {
    const prevKey = process.env.PINECONE_API_KEY;
    const prevHost = process.env.PINECONE_INDEX_HOST;
    process.env.PINECONE_API_KEY = 'pcsk_test_dummy_key_1234567890';
    process.env.PINECONE_INDEX_HOST = 'https://cca-f-test-abc123.svc.aped-1234-b74a.pinecone.io';

    const fakeIndex = {
      documents: {
        search: vi.fn(async () => ({
          namespace: 'cca-f-sdk-ru-ns',
          matches: [
            {
              _id: 'agent-sdk/hooks#outputs#000',
              _score: 0.9,
              chunk_text: 'PreToolUse hook outputs',
              heading_path: 'Hooks > Outputs',
              section_key: 'agent-sdk/hooks#outputs',
              doc_slug: 'agent-sdk/hooks',
              source_portal: 'code_docs',
              exam_domains: ['d1'],
              task_statements: ['1.5'],
              product_area: 'agent-sdk',
              scope_status: 'core',
              symbols: ['PreToolUse'],
              citation_url: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              doc_title: 'Hooks',
              doc_version: '2026-12-23',
              chunk_index: 0,
              chunk_count: 1,
            },
          ],
          usage: { readUnits: 17 },
        })),
        fetch: vi.fn(async () => ({
          namespace: 'cca-f-sdk-ru-ns',
          documents: {
            'agent-sdk/hooks#outputs#000': {
              chunk_text: 'PreToolUse hook outputs',
              heading_path: 'Hooks > Outputs',
              section_key: 'agent-sdk/hooks#outputs',
              doc_slug: 'agent-sdk/hooks',
              source_portal: 'code_docs',
              exam_domains: ['d1'],
              task_statements: ['1.5'],
              product_area: 'agent-sdk',
              scope_status: 'core',
              symbols: ['PreToolUse'],
              citation_url: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              doc_title: 'Hooks',
              doc_version: '2026-12-23',
              chunk_index: 0,
              chunk_count: 1,
            },
          },
          pagination: {},
          usage: { readUnits: 13 },
        })),
      },
    };
    const indexSpy = vi
      .spyOn(Pinecone.prototype, 'index')
      .mockReturnValue(fakeIndex as unknown as ReturnType<Pinecone['index']>);

    try {
      const searchRes = await searchDocs(
        { query: 'PreToolUse', mode: 'rrf2', topK: 2, namespace: 'cca-f-sdk-ru-ns' },
        { ruTracking: { enabled: false } }
      );
      expect(searchRes.ruUnitsConsumed).toBe(17);

      const preloadRes = await fetchCoreLessonSources(
        [{ type: 'section', sectionKey: 'agent-sdk/hooks#outputs' }],
        { namespace: 'cca-f-sdk-ru-ns', ruTracking: { enabled: false } }
      );
      expect(preloadRes.chunks).toHaveLength(1);
      // Verify fetch usage.readUnits (13) flowed through instead of hardcoded 4
      expect(preloadRes.ruUnitsConsumed).toBe(13);
    } finally {
      indexSpy.mockRestore();
      if (prevKey !== undefined) process.env.PINECONE_API_KEY = prevKey;
      else delete process.env.PINECONE_API_KEY;
      if (prevHost !== undefined) process.env.PINECONE_INDEX_HOST = prevHost;
      else delete process.env.PINECONE_INDEX_HOST;
    }
  });

  it('retries transient Pinecone 429 RESOURCE_EXHAUSTED on fetchCoreLessonSources and fails fast on non-429 errors', async () => {
    let attempts = 0;
    const transport: PineconeSearchTransport = {
      async search() {
        return { namespace: 'cca-f-test-ns', matches: [] };
      },
      async fetch() {
        attempts += 1;
        if (attempts <= 2) {
          throw new Error(
            'PineconeBadRequestError: {"code":8,"message":"RESOURCE_EXHAUSTED: Max 5 fetch by metadata requests per second"}'
          );
        }
        return {
          namespace: 'cca-f-test-ns',
          documents: {
            'agent-sdk/hooks#outputs#000': {
              chunk_text: 'PreToolUse hook outputs',
              heading_path: 'Hooks > Outputs',
              section_key: 'agent-sdk/hooks#outputs',
              doc_slug: 'agent-sdk/hooks',
              source_portal: 'code_docs',
              exam_domains: ['d1'],
              task_statements: ['1.5'],
              product_area: 'agent-sdk',
              scope_status: 'core',
              symbols: ['PreToolUse'],
              citation_url: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
              doc_title: 'Hooks',
              doc_version: '2026-12-23',
              chunk_index: 0,
              chunk_count: 1,
            },
          },
          pagination: {},
          usage: { readUnits: 5 },
        };
      },
      async rerank() {
        return { data: [] };
      },
    };

    const res = await fetchCoreLessonSources(
      [{ type: 'section', sectionKey: 'agent-sdk/hooks#outputs' }],
      {
        namespace: 'cca-f-test-ns',
        transport,
        ruTracking: { enabled: false },
        rateLimitRetryBaseMs: 1,
      }
    );
    expect(attempts).toBe(3);
    expect(res.chunks).toHaveLength(1);
    expect(res.ruUnitsConsumed).toBe(5);

    let fatalAttempts = 0;
    const fatalTransport: PineconeSearchTransport = {
      ...transport,
      async fetch() {
        fatalAttempts += 1;
        throw new Error('500 Internal Server Error');
      },
    };
    await expect(
      fetchCoreLessonSources(
        [{ type: 'section', sectionKey: 'agent-sdk/hooks#outputs' }],
        {
          namespace: 'cca-f-test-ns',
          transport: fatalTransport,
          ruTracking: { enabled: false },
          rateLimitRetryBaseMs: 1,
        }
      )
    ).rejects.toThrow('500 Internal Server Error');
    expect(fatalAttempts).toBe(1);
  });
});
