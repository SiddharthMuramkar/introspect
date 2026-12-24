import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  CURATED_CORPUS_MANIFEST,
  type CuratedDocEntry,
} from '@/lib/pinecone/corpus-manifest';
import { CorpusRejectionError, type ChunkDocument } from '@/lib/pinecone/chunker';
import { PINECONE_FILTERABLE_METADATA_FIELDS } from '@/lib/pinecone/index-schema';
import {
  createHttpCorpusFetcher,
  ingestCorpus,
  runCorpusIngestCli,
  type CorpusFetcher,
  type PineconeIngestTransport,
} from '@/lib/pinecone/ingest';

function createMockManifestSlice(): CuratedDocEntry[] {
  const examGuide = CURATED_CORPUS_MANIFEST.find((e) => e.docSlug === 'exam-guide/ccar-f-v1.2')!;
  const hooks = CURATED_CORPUS_MANIFEST.find((e) => e.docSlug === 'agent-sdk/hooks')!;
  const caching = CURATED_CORPUS_MANIFEST.find(
    (e) => e.docSlug === 'platform/prompt-caching-overview'
  )!;
  return [examGuide, hooks, caching];
}

function createMockFetcher(overrides?: Record<string, string>): CorpusFetcher {
  return {
    async fetchMarkdown(entry) {
      if (overrides && overrides[entry.docSlug] !== undefined) {
        return overrides[entry.docSlug];
      }
      return [
        `# ${entry.docTitle}`,
        '',
        '## Overview',
        '',
        `${entry.docTitle} provides deterministic guidance for ${entry.taskStatements.join(', ')}. `.repeat(
          10
        ),
        '',
        '## Implementation Rules',
        '',
        '```typescript',
        'export const decision = { hookEventName: "PreToolUse", permissionDecision: "deny" };',
        '```',
      ].join('\n');
    },
    async fetchExamGuidePdfText() {
      return [
        'Claude Certified Architect - Foundations Exam Guide v1.2\nCover',
        '4. Exam Content Outline\nTask Statement 1.5: Apply Agent SDK hooks\nDeterministic PreToolUse and PostToolUse hooks prevent policy violations and normalize legacy MCP payloads before Claude reasons over them.',
        '9. Sample Questions\nSample Question 1: Secret sample item.\nCorrect Answer: A',
        '17. In-Scope and Out-of-Scope Topics\nOut-of-Scope Topics\nStreaming, vision, computer use, fine-tuning, OAuth, and Bedrock deployment are explicitly excluded from CCA-F v1.2.',
      ].join('\f');
    },
  };
}

describe('Pinecone Corpus Ingestion Pipeline & CLI (deterministic transport seams)', () => {
  it('indexes only the official research article body and preserves published heading anchors', async () => {
    const entry = CURATED_CORPUS_MANIFEST.find(
      (doc) => doc.docSlug === 'anthropic-articles/effective-context-engineering'
    )!;
    const fetcher = createHttpCorpusFetcher(async () => new Response(`
      <nav>Global navigation marker</nav>
      <main><article>
        <p>${'Context budgets govern the memory available to an agent. '.repeat(8)}</p>
        <h2 id="the-anatomy-of-effective-context">The anatomy of effective context</h2>
        <p>${'Context quality shapes the effectiveness of an agent over multiple turns. '.repeat(8)}</p>
        <script>Script payload marker</script>
        <h2>Unanchored heading</h2>
        <p>${'Agent behavior depends on the instructions and retrieved data in context. '.repeat(8)}</p>
      </article></main>
      <footer>Global footer marker</footer>
    `, { headers: { 'Content-Type': 'text/html' } }));
    const chunks: ChunkDocument[] = [];

    await ingestCorpus({
      namespace: 'research-article-test',
      manifest: [entry],
      fetcher,
      transport: {
        async upsertDocuments(documents) {
          chunks.push(...documents);
          return { upsertedCount: documents.length };
        },
      },
    });

    expect(chunks.map((chunk) => chunk.citation_url)).toEqual([
      entry.canonicalUrl,
      `${entry.canonicalUrl}#the-anatomy-of-effective-context`,
      entry.canonicalUrl,
    ]);
    expect(chunks[1].section_key).toBe(`${entry.docSlug}#the-anatomy-of-effective-context`);
    expect(chunks.map((chunk) => chunk.chunk_text).join('\n')).not.toMatch(
      /Global navigation marker|Script payload marker|Global footer marker/
    );
  });

  it('ensures selective 10-field namespace metadata schema, resets when requested, batches upserts, and returns a complete report', async () => {
    const ensuredNamespaces: Array<{ name: string; schemaFields: string[] }> = [];
    let deleteAllCalled = 0;
    const batches: ChunkDocument[][] = [];

    const transport: PineconeIngestTransport = {
      async ensureNamespace(opts) {
        ensuredNamespaces.push({
          name: opts.name,
          schemaFields: Object.keys(opts.schema.fields),
        });
      },
      async deleteAll() {
        deleteAllCalled += 1;
      },
      async upsertDocuments(docs) {
        batches.push(docs);
        return { upsertedCount: docs.length, embedTotalTokens: docs.length * 120 };
      },
    };

    const report = await ingestCorpus({
      namespace: 'cca-f-knowledge-v20261223-test',
      manifest: createMockManifestSlice(),
      reset: true,
      batchSize: 2,
      fetcher: createMockFetcher(),
      transport,
    });

    expect(ensuredNamespaces).toHaveLength(1);
    expect(ensuredNamespaces[0].name).toBe('cca-f-knowledge-v20261223-test');
    expect(ensuredNamespaces[0].schemaFields.sort()).toEqual(
      [...PINECONE_FILTERABLE_METADATA_FIELDS].sort()
    );
    expect(ensuredNamespaces[0].schemaFields).not.toContain('topic_id');

    expect(deleteAllCalled).toBe(1);
    expect(report.dryRun).toBe(false);
    expect(report.pageCount).toBe(3);
    expect(report.totalChunks).toBeGreaterThanOrEqual(4);
    expect(report.totalUpserted).toBe(report.totalChunks);
    expect(report.batchCount).toBe(batches.length);
    expect(batches.every((b) => b.length <= 2)).toBe(true);

    // Zero sample questions in any upserted chunk
    const allUpserted = batches.flat();
    expect(allUpserted.some((c) => /Sample Question 1/i.test(c.chunk_text))).toBe(false);
    // conceptual_only entry preserved scope_status
    const cachingChunks = allUpserted.filter((c) => c.doc_slug === 'platform/prompt-caching-overview');
    expect(cachingChunks.length).toBeGreaterThan(0);
    expect(cachingChunks.every((c) => c.scope_status === 'conceptual_only')).toBe(true);
  });

  it('supports dry-run mode without invoking deleteAll or upsertDocuments', async () => {
    const upsertSpy = vi.fn();
    const deleteSpy = vi.fn();
    const ensureSpy = vi.fn();

    const report = await ingestCorpus({
      namespace: 'cca-f-dry-run',
      manifest: createMockManifestSlice(),
      dryRun: true,
      reset: true,
      fetcher: createMockFetcher(),
      transport: {
        ensureNamespace: ensureSpy,
        deleteAll: deleteSpy,
        upsertDocuments: upsertSpy,
      },
    });

    expect(report.dryRun).toBe(true);
    expect(report.totalChunks).toBeGreaterThan(0);
    expect(report.totalUpserted).toBe(0);
    expect(upsertSpy).not.toHaveBeenCalled();
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(ensureSpy).not.toHaveBeenCalled();
  });

  it('aborts atomically BEFORE upserting any batch when any fetched doc fails sample-question or allowlist guard', async () => {
    const upsertSpy = vi.fn();
    const fetcher = createMockFetcher({
      'agent-sdk/hooks': [
        '# Hooks',
        'Sample Question 2: Which option is correct?',
        'Correct Answer: C',
      ].join('\n'),
    });

    await expect(
      ingestCorpus({
        namespace: 'cca-f-abort-test',
        manifest: createMockManifestSlice(),
        fetcher,
        transport: {
          upsertDocuments: upsertSpy,
        },
      })
    ).rejects.toThrow(CorpusRejectionError);

    expect(upsertSpy).not.toHaveBeenCalled();
  });

  it('executes runCorpusIngestCli with injectable seams, writes JSON report, and rejects batch sizes above Pinecone 96-doc cap', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t27-ingest-'));
    const outPath = path.join(tmpDir, 'ingest-report.json');
    try {
      const upserted: ChunkDocument[] = [];
      const result = await runCorpusIngestCli(
        [
          '--namespace',
          'cca-f-cli-test',
          '--batch-size',
          '10',
          '--out',
          outPath,
        ],
        {
          manifestOverride: createMockManifestSlice(),
          fetcher: createMockFetcher(),
          transportFactory: () => ({
            async ensureNamespace() {},
            async upsertDocuments(docs) {
              upserted.push(...docs);
              return { upsertedCount: docs.length, embedTotalTokens: docs.length * 100 };
            },
          }),
        }
      );

      expect(result.namespace).toBe('cca-f-cli-test');
      expect(result.totalUpserted).toBe(upserted.length);
      const written = JSON.parse(await fs.readFile(outPath, 'utf8'));
      expect(written.namespace).toBe('cca-f-cli-test');
      expect(written.totalUpserted).toBe(upserted.length);

      await expect(
        runCorpusIngestCli(['--namespace', 'cca-f-cli-test', '--batch-size', '120'], {
          manifestOverride: createMockManifestSlice(),
          fetcher: createMockFetcher(),
          transportFactory: () => ({
            async upsertDocuments(docs) {
              return { upsertedCount: docs.length };
            },
          }),
        })
      ).rejects.toThrow(/96/);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
