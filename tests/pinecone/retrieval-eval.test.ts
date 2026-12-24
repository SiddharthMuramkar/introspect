import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  CURATED_CORPUS_MANIFEST,
  EXAM_GUIDE_V1_2_PDF_URL,
} from '@/lib/pinecone/corpus-manifest';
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
      'agent-sdk/hooks#outputs#001',
      'claude-code/hooks#overview#000',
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
});
