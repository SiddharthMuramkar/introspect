import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { stringify as stringifyYaml } from 'yaml';
import { getExamContract } from '@/lib/content/exam-contracts';
import { createSampleFingerprint } from '@/lib/content/qa/fingerprints';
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
  it('reads an approved outside page without an article from its own content element only (#275)', async () => {
    const url =
      'https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/circuit-breaker.html';
    const entry = { ...CURATED_CORPUS_MANIFEST[1], kind: 'html_article' as const };
    const fetchPage = (html: string, sourceUrl: string) =>
      createHttpCorpusFetcher(async () => new Response(html)).fetchMarkdown({
        ...entry,
        sourceUrl,
      });
    const html = `
      <div>Site menu</div>
      <div class="a" id="main-col-body">
        <h2 id="intent">Intent</h2>
        <div><div>Nested text</div></div>
        <script>const broken = "</div></div></div>";</script>
        <p>Last line</p>
      </div>
      <div>Other pages</div>`;
    expect(await fetchPage(html, url)).toBe('## Intent {#intent}\n\nNested text\n\nLast line');
    // Without the element, or with two of them, the page has changed and nobody should trust it.
    await expect(fetchPage('<article>Text</article>', url)).rejects.toThrow(/article body/);
    await expect(fetchPage(html + html, url)).rejects.toThrow(/article body/);
    // Every other page still needs its one article.
    await expect(fetchPage(html, 'https://www.anthropic.com/research/bloom')).rejects.toThrow(
      /article body/
    );
  });

  it('reads the Bloom post of the alignment blog, which keeps its text in <d-article> (#256, #275)', async () => {
    const entry = {
      ...CURATED_CORPUS_MANIFEST[1],
      kind: 'html_article' as const,
      sourceUrl: 'https://alignment.anthropic.com/2025/bloom-auto-evals/',
    };
    const fetchPage = (html: string) =>
      createHttpCorpusFetcher(async () => new Response(html)).fetchMarkdown(entry);
    const html = `
      <d-title><h1>Post title</h1></d-title>
      <d-article><h2 id="h.a1">Judge trust</h2><p>Body text</p></d-article>
      <d-appendix><h3>Citation</h3></d-appendix>
      <footer>Site footer</footer>`;
    expect(await fetchPage(html)).toBe('## Judge trust\n\nBody text');
    await expect(fetchPage(html + html)).rejects.toThrow(/article body/);
    await expect(fetchPage('<article>Text</article>')).rejects.toThrow(/article body/);
  });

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

  it('reads the anchor and the text of a Claude Cookbook heading from the div inside it (#268)', async () => {
    const fetcher = createHttpCorpusFetcher(async () => new Response(`
      <article>
        <h2 class="text-xl"><div class="group" id="measuring-latency"><div><button type="button" aria-label="Copy link"><span aria-hidden="true"></span></button></div><div>Measuring latency</div></div></h2>
        <p>Time each request.</p>
      </article>`));
    expect(
      await fetcher.fetchMarkdown({ ...CURATED_CORPUS_MANIFEST[1], kind: 'html_article' })
    ).toBe('## Measuring latency {#measuring-latency}\n\nTime each request.');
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

  it('content-cli-qa-gates-F6: wires --fingerprints-file in runCorpusIngestCli, retries transient 429/503 upserts, and logs a warning on --reset', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-f6-ingest-'));
    try {
      const sampleText =
        'A multi-agent support orchestrator validates refund thresholds using deterministic PreToolUse hooks prior to invoking payout tools.';
      const fp = createSampleFingerprint('eg_v1_2_q09', sampleText);
      const fpPath = path.join(tmpDir, 'samples.yaml');
      await fs.writeFile(fpPath, stringifyYaml({ schema_version: 1, samples: [fp] }), 'utf8');

      // 1. --fingerprints-file rejects leaked canonical sample fingerprint BEFORE any upsert
      const upsertBlockedSpy = vi.fn();
      await expect(
        runCorpusIngestCli(
          ['--namespace', 'cca-f-fp-cli', '--fingerprints-file', fpPath],
          {
            manifestOverride: createMockManifestSlice(),
            fetcher: createMockFetcher({
              'agent-sdk/hooks': `# Hooks\n\n## Overview\n\n${sampleText}\n`,
            }),
            transportFactory: () => ({
              async upsertDocuments(docs) {
                upsertBlockedSpy(docs);
                return { upsertedCount: docs.length };
              },
            }),
          }
        )
      ).rejects.toThrow(CorpusRejectionError);
      expect(upsertBlockedSpy).not.toHaveBeenCalled();

      // 2. Retries transient 429 and 503 errors on upsertDocuments and logs a warning on --reset
      let attempts = 0;
      const warnSpy = vi.fn();
      const report = await ingestCorpus({
        namespace: 'cca-f-retry-test',
        manifest: createMockManifestSlice(),
        reset: true,
        batchSize: 50,
        fetcher: createMockFetcher(),
        logger: { log: vi.fn(), warn: warnSpy },
        upsertRetry: { maxAttempts: 4, baseDelayMs: 1 },
        transport: {
          async ensureNamespace() {},
          async deleteAll() {},
          async upsertDocuments(docs) {
            attempts += 1;
            if (attempts === 1) throw new Error('HTTP 429 Too Many Requests');
            if (attempts === 2) throw new Error('HTTP 503 Service Unavailable');
            return { upsertedCount: docs.length, embedTotalTokens: 100 };
          },
        },
      });
      expect(attempts).toBe(3);
      expect(report.totalUpserted).toBe(report.totalChunks);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/reset|deleteAll/i));

      // 3. Does NOT retry permanent 400 validation errors
      let permAttempts = 0;
      await expect(
        ingestCorpus({
          namespace: 'cca-f-perm-err',
          manifest: createMockManifestSlice(),
          batchSize: 50,
          fetcher: createMockFetcher(),
          upsertRetry: { maxAttempts: 4, baseDelayMs: 1 },
          transport: {
            async upsertDocuments() {
              permAttempts += 1;
              throw new Error('HTTP 400 Bad Request: invalid metadata');
            },
          },
        })
      ).rejects.toThrow(/400/);
      expect(permAttempts).toBe(1);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('validates and clamps programmatic upsertRetry options and reports actionable poppler-utils error when pdftotext is missing (ENOENT)', async () => {
    // 1. Rejects non-finite maxAttempts / baseDelayMs
    for (const badRetry of [
      { maxAttempts: Number.NaN },
      { maxAttempts: Number.POSITIVE_INFINITY },
      { baseDelayMs: Number.NaN },
      { baseDelayMs: Number.POSITIVE_INFINITY },
    ]) {
      await expect(
        ingestCorpus({
          namespace: 'cca-f-bad-retry',
          manifest: createMockManifestSlice(),
          batchSize: 50,
          fetcher: createMockFetcher(),
          upsertRetry: badRetry,
          transport: {
            async upsertDocuments(docs) {
              return { upsertedCount: docs.length };
            },
          },
        })
      ).rejects.toThrow(/finite|maxAttempts|baseDelayMs/i);
    }

    // 2. Clamps maxAttempts to [1, 10] and baseDelayMs to [0, 30000]
    const recordedDelays: number[] = [];
    const origSetTimeout = globalThis.setTimeout;
    const setTimeoutSpy = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation(((fn: (...args: unknown[]) => void, ms?: number) => {
        recordedDelays.push(ms ?? 0);
        fn();
        return 0 as unknown as ReturnType<typeof origSetTimeout>;
      }) as typeof globalThis.setTimeout);
    try {
      let attemptsHigh = 0;
      await expect(
        ingestCorpus({
          namespace: 'cca-f-clamp-high',
          manifest: createMockManifestSlice(),
          batchSize: 50,
          fetcher: createMockFetcher(),
          logger: { log: vi.fn(), warn: vi.fn() },
          upsertRetry: { maxAttempts: 50, baseDelayMs: 999_999 },
          transport: {
            async upsertDocuments() {
              attemptsHigh += 1;
              throw new Error('HTTP 503 Service Unavailable');
            },
          },
        })
      ).rejects.toThrow(/503/);
      expect(attemptsHigh).toBe(10);
      expect(recordedDelays[0]).toBe(30_000);

      let attemptsLow = 0;
      await expect(
        ingestCorpus({
          namespace: 'cca-f-clamp-low',
          manifest: createMockManifestSlice(),
          batchSize: 50,
          fetcher: createMockFetcher(),
          logger: { log: vi.fn(), warn: vi.fn() },
          upsertRetry: { maxAttempts: 0, baseDelayMs: -50 },
          transport: {
            async upsertDocuments() {
              attemptsLow += 1;
              throw new Error('HTTP 503 Service Unavailable');
            },
          },
        })
      ).rejects.toThrow(/503/);
      expect(attemptsLow).toBe(1);
    } finally {
      setTimeoutSpy.mockRestore();
    }

    // 3. dependencies-F5: Missing `pdftotext` binary (ENOENT) throws actionable error naming `poppler-utils` and `pdftotext`
    const examGuideEntry = CURATED_CORPUS_MANIFEST.find(
      (doc) => doc.docSlug === 'exam-guide/ccar-f-v1.2'
    )!;
    const prevPath = process.env.PATH;
    try {
      process.env.PATH = '';
      const fetcher = createHttpCorpusFetcher(
        async () => new Response(Buffer.from('%PDF-1.4\n%fake\n'), { status: 200 })
      );
      await expect(fetcher.fetchExamGuidePdfText(examGuideEntry)).rejects.toThrow(
        /pdftotext[\s\S]*poppler-utils|poppler-utils[\s\S]*pdftotext/i
      );
    } finally {
      if (prevPath !== undefined) process.env.PATH = prevPath;
      else delete process.env.PATH;
    }
  });

  it('#211: supports --exam per-exam ingest with unnumbered guide cutter, rejects blank/missing namespaces, and refuses linkOnly & cross-exam docs before upsert', async () => {
    const demoContract = getExamContract('demo-f', '1.0');
    const upserted: ChunkDocument[] = [];
    const demoFetcher: CorpusFetcher = {
      async fetchMarkdown(entry) {
        return `# ${entry.docTitle}\n\n## Core Rules\n\n${entry.docTitle} explains Messages API and tool handling cleanly. `.repeat(6);
      },
      async fetchExamGuidePdfText() {
        return [
          '1. Introduction\nDropped intro.',
          '4. Exam Details at a Glance\nDemo exam format across eight competency areas.',
          [
            '5. Exam Content Outline (Blueprint)',
            'Overview of all eight demo-f blueprint areas.',
            ...demoContract.examDomains.flatMap((domain, idx) => {
              const skills = demoContract.taskStatements.filter((ts) => ts.domainId === domain.domainId);
              return [
                `Domain ${idx + 1}: ${domain.title} (${domain.weightPercent}%)`,
                `Overview prose for ${domain.domainId}.`,
                ...skills.flatMap((skill) => [
                  skill.title,
                  `Skill guidance for ${skill.taskStatementId}.`,
                ]),
              ];
            }),
          ].join('\n'),
          '6. How to Prepare\nPractice hands-on requests.\n7. Sample Questions\nSample 1\nSecret demo sample.\nAnswer key and rationale\nSecret demo key.',
          '8. How the Exam Is Scored\nScaled score 100-1000.\n9. Registration and Scheduling\nDropped registration.',
        ].join('\f');
      },
    };

    // 1. CLI --exam demo-f --namespace demo-f-ns-v1 routes exam_guide_pdf to unnumbered cutter
    const report = await runCorpusIngestCli(
      ['--exam', 'demo-f', '--namespace', 'demo-f-ns-v1'],
      {
        fetcher: demoFetcher,
        transportFactory: () => ({
          async ensureNamespace() {},
          async upsertDocuments(docs) {
            upserted.push(...docs);
            return { upsertedCount: docs.length };
          },
        }),
      }
    );

    expect(report.examCode).toBe('demo-f');
    expect(report.namespace).toBe('demo-f-ns-v1');
    expect(report.pageCount).toBe(demoContract.corpusManifest.length);
    const guideChunks = upserted.filter((c) => c.doc_slug === 'exam-guide/demo-f-v1.0');
    expect(guideChunks.length).toBeGreaterThanOrEqual(8);
    expect(guideChunks.every((c) => c.exam_guide_version === '1.0')).toBe(true);
    expect(guideChunks.some((c) => c.chunk_text.includes('Secret demo sample'))).toBe(false);
    const ts1Chunk = guideChunks.find((c) => c.task_statements.includes('demof-ts-1'));
    expect(ts1Chunk?.exam_domains).toEqual(['demof-d1']);
    expect(ts1Chunk?.task_statements).toEqual(['demof-ts-1']);

    // 2. Blank/whitespace namespace throws everywhere (including ccar-f)
    for (const blank of ['', '   ']) {
      await expect(
        ingestCorpus({
          namespace: blank,
          manifest: createMockManifestSlice(),
          fetcher: createMockFetcher(),
          transport: { async upsertDocuments(docs) { return { upsertedCount: docs.length }; } },
        })
      ).rejects.toThrow(/namespace/i);
      await expect(
        runCorpusIngestCli(['--namespace', blank], {
          manifestOverride: createMockManifestSlice(),
          fetcher: createMockFetcher(),
          transportFactory: () => ({
            async upsertDocuments(docs) { return { upsertedCount: docs.length }; },
          }),
        })
      ).rejects.toThrow(/namespace/i);
    }

    // 3. Omitted namespace throws immediately when examCode !== 'ccar-f'
    await expect(
      ingestCorpus({
        examCode: 'demo-f',
        fetcher: demoFetcher,
        transport: { async upsertDocuments(docs) { return { upsertedCount: docs.length }; } },
      })
    ).rejects.toThrow(/namespace/i);
    await expect(
      runCorpusIngestCli(['--exam', 'demo-f'], {
        fetcher: demoFetcher,
        transportFactory: () => ({
          async upsertDocuments(docs) { return { upsertedCount: docs.length }; },
        }),
      })
    ).rejects.toThrow(/namespace/i);

    // 4. Refuses linkOnly: true entries (Google SRE / Azure) BEFORE fetch or upsert
    const fetchSpy = vi.fn(demoFetcher.fetchMarkdown);
    const upsertSpy = vi.fn();
    const linkOnlyGoogleSre: CuratedDocEntry = {
      docSlug: 'google-sre/service-level-objectives',
      docTitle: 'Google SRE — Service Level Objectives',
      sourceUrl: 'https://sre.google/sre-book/service-level-objectives/',
      canonicalUrl: 'https://sre.google/sre-book/service-level-objectives/',
      sourcePortal: 'google_sre',
      examDomains: ['demof-d1'],
      taskStatements: ['demof-ts-1'],
      productArea: 'reliability-resilience',
      scopeStatus: 'core',
      kind: 'html_article',
      linkOnly: true,
    };
    const linkOnlyAzure: CuratedDocEntry = {
      docSlug: 'azure-docs/circuit-breaker',
      docTitle: 'Azure Architecture Center — Circuit Breaker',
      sourceUrl: 'https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker',
      canonicalUrl: 'https://learn.microsoft.com/en-us/azure/architecture/patterns/circuit-breaker',
      sourcePortal: 'azure_docs',
      examDomains: ['demof-d2'],
      taskStatements: ['demof-ts-2'],
      productArea: 'reliability-resilience',
      scopeStatus: 'core',
      kind: 'html_article',
      linkOnly: true,
    };
    for (const linkOnlyDoc of [linkOnlyGoogleSre, linkOnlyAzure]) {
      await expect(
        ingestCorpus({
          examCode: 'demo-f',
          namespace: 'demo-f-link-only-test',
          manifest: [linkOnlyDoc],
          fetcher: {
            fetchMarkdown: fetchSpy,
            fetchExamGuidePdfText: demoFetcher.fetchExamGuidePdfText,
          },
          transport: { upsertDocuments: upsertSpy },
        })
      ).rejects.toThrow(CorpusRejectionError);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(upsertSpy).not.toHaveBeenCalled();

    // 5. Refuses cross-exam docs (ccar-f guide & ccar-f-only docs inside demo-f ingest) BEFORE upsert
    const ccarfGuide = CURATED_CORPUS_MANIFEST.find((e) => e.docSlug === 'exam-guide/ccar-f-v1.2')!;
    await expect(
      ingestCorpus({
        examCode: 'demo-f',
        namespace: 'demo-f-cross-exam-test',
        manifest: [ccarfGuide],
        fetcher: demoFetcher,
        transport: { upsertDocuments: upsertSpy },
      })
    ).rejects.toThrow(/manifest|disallowed|cross-exam|validation/i);
    expect(upsertSpy).not.toHaveBeenCalled();
  });
});
