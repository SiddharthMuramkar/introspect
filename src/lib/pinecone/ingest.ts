import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NodeHtmlMarkdown } from 'node-html-markdown';
import {
  defaultGuideVersionForExam,
  getExamContract,
  hasExamContract,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import { normalizeExamCode, type ExamCode } from '@/lib/content/exam-registry';
import { assertRelativePathHasNoEscape } from '@/lib/content/loader';
import { loadSampleFingerprintsFile } from '@/lib/content/qa/fingerprints';
import type { GuideUrlGateEnv } from '@/lib/lesson/official-urls';
import {
  CURATED_CORPUS_MANIFEST,
  STAGING_CORPUS_MANIFEST,
  validateCorpusManifest,
  type CuratedDocEntry,
} from './corpus-manifest';
import {
  CorpusRejectionError,
  buildUnnumberedExamGuideSpecFromContract,
  chunkExamGuidePdfText,
  chunkMarkdownDocument,
  chunkUnnumberedExamGuidePdfText,
  type ChunkDocument,
  type SampleQuestionFingerprintInput,
  type UnnumberedExamGuideSpec,
} from './chunker';
import {
  DEFAULT_STAGING_WRITE_NAMESPACE,
  getKnowledgeIndex,
  getPineconeClient,
  resolvePineconeNamespace,
} from './client';
import {
  PINECONE_API_VERSION,
  PINECONE_DEFAULT_UPSERT_BATCH_SIZE,
  PINECONE_DENSE_DIMENSION,
  PINECONE_DENSE_METRIC,
  PINECONE_DENSE_MODEL,
  PINECONE_FILTERABLE_METADATA_FIELDS,
  PINECONE_INDEX_CLOUD,
  PINECONE_INDEX_REGION,
  PINECONE_MAX_UPSERT_BATCH_SIZE,
  PINECONE_SPARSE_MODEL,
  assertValidPineconeDirectHost,
  buildDocumentIndexCreateOptions,
  buildNamespaceCreateOptions,
  validateChunkDocumentSchema,
  type NamespaceCreateOptions,
} from './index-schema';

export interface CorpusFetcher {
  fetchMarkdown(entry: CuratedDocEntry): Promise<string>;
  fetchExamGuidePdfText(entry: CuratedDocEntry): Promise<string>;
}

export interface PineconeIngestTransport {
  ensureNamespace?(options: NamespaceCreateOptions): Promise<void>;
  deleteAll?(): Promise<void>;
  upsertDocuments(
    documents: ChunkDocument[]
  ): Promise<{ upsertedCount?: number; embedTotalTokens?: number }>;
}

export interface IngestDocSummary {
  docSlug: string;
  sourceUrl: string;
  canonicalUrl: string;
  chunks: number;
  sectionKeys: string[];
  scopeStatuses: string[];
}

export interface CorpusIngestReport {
  ingestedAt: string;
  examCode: ExamCode;
  namespace: string;
  dryRun: boolean;
  resetApplied: boolean;
  indexSpec: {
    apiVersion: typeof PINECONE_API_VERSION;
    cloud: typeof PINECONE_INDEX_CLOUD;
    region: typeof PINECONE_INDEX_REGION;
    denseModel: typeof PINECONE_DENSE_MODEL;
    denseDimension: typeof PINECONE_DENSE_DIMENSION;
    denseMetric: typeof PINECONE_DENSE_METRIC;
    sparseModel: typeof PINECONE_SPARSE_MODEL;
    filterableMetadataFields: ReadonlyArray<string>;
  };
  pageCount: number;
  totalChunks: number;
  totalUpserted: number;
  totalEmbedTokens: number;
  batchCount: number;
  docs: IngestDocSummary[];
}

export interface IngestCorpusOptions {
  namespace?: string;
  examCode?: string;
  guideVersion?: string;
  contract?: ExamContract;
  guideSpec?: UnnumberedExamGuideSpec;
  manifest?: ReadonlyArray<CuratedDocEntry>;
  env?: GuideUrlGateEnv;
  reset?: boolean;
  dryRun?: boolean;
  batchSize?: number;
  extraSampleQuestionFingerprints?: ReadonlyArray<SampleQuestionFingerprintInput>;
  upsertRetry?: { maxAttempts?: number; baseDelayMs?: number };
  fetcher?: CorpusFetcher;
  transport?: PineconeIngestTransport;
  logger?: Pick<Console, 'log' | 'warn'>;
}

const TRANSIENT_UPSERT_ERROR_RE =
  /\b(?:429|500|502|503|504)\b|too many requests|rate[- ]?limit|temporarily unavailable|service unavailable|timed out|timeout|econnreset|etimedout|socket hang up/i;

function isTransientUpsertError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return TRANSIENT_UPSERT_ERROR_RE.test(msg);
}

const MIN_UPSERT_RETRY_ATTEMPTS = 1;
const MAX_UPSERT_RETRY_ATTEMPTS = 10;
const DEFAULT_UPSERT_RETRY_ATTEMPTS = 4;
const MIN_UPSERT_RETRY_BASE_DELAY_MS = 0;
const MAX_UPSERT_RETRY_BASE_DELAY_MS = 30_000;
const DEFAULT_UPSERT_RETRY_BASE_DELAY_MS = 250;

function normalizeUpsertRetryOptions(
  retryOptions: { maxAttempts?: number; baseDelayMs?: number } | undefined
): { maxAttempts: number; baseDelayMs: number } {
  const rawMaxAttempts = retryOptions?.maxAttempts ?? DEFAULT_UPSERT_RETRY_ATTEMPTS;
  if (typeof rawMaxAttempts !== 'number' || !Number.isFinite(rawMaxAttempts)) {
    throw new Error(
      `Invalid upsertRetry.maxAttempts (${String(rawMaxAttempts)}): expected a finite number`
    );
  }
  const rawBaseDelayMs = retryOptions?.baseDelayMs ?? DEFAULT_UPSERT_RETRY_BASE_DELAY_MS;
  if (typeof rawBaseDelayMs !== 'number' || !Number.isFinite(rawBaseDelayMs)) {
    throw new Error(
      `Invalid upsertRetry.baseDelayMs (${String(rawBaseDelayMs)}): expected a finite number`
    );
  }
  return {
    maxAttempts: Math.min(
      MAX_UPSERT_RETRY_ATTEMPTS,
      Math.max(MIN_UPSERT_RETRY_ATTEMPTS, Math.floor(rawMaxAttempts))
    ),
    baseDelayMs: Math.min(
      MAX_UPSERT_RETRY_BASE_DELAY_MS,
      Math.max(MIN_UPSERT_RETRY_BASE_DELAY_MS, rawBaseDelayMs)
    ),
  };
}

async function upsertBatchWithRetry(
  transport: PineconeIngestTransport,
  batch: ChunkDocument[],
  retryOptions: { maxAttempts?: number; baseDelayMs?: number } | undefined,
  logger: Pick<Console, 'log' | 'warn'>
): Promise<{ upsertedCount?: number; embedTotalTokens?: number }> {
  const { maxAttempts, baseDelayMs } = normalizeUpsertRetryOptions(retryOptions);
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await transport.upsertDocuments(batch);
    } catch (err) {
      lastError = err;
      if (attempt >= maxAttempts || !isTransientUpsertError(err)) {
        throw err;
      }
      const delayMs = baseDelayMs * 2 ** (attempt - 1);
      logger.warn(
        `[pinecone-ingest] transient upsert error on attempt ${attempt}/${maxAttempts}; retrying in ${delayMs}ms: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
  }
  throw lastError;
}

const articleMarkdown = new NodeHtmlMarkdown(
  { ignore: ['aside', 'footer', 'nav', 'svg'] },
  {
    'h1,h2,h3,h4': ({ node }) => {
      // The Claude Cookbook keeps the ID and the text of a heading in a `div` inside the heading.
      const wrapper = node.querySelector('div[id]');
      const id = node.getAttribute('id') ?? wrapper?.getAttribute('id');
      return {
        prefix: `${'#'.repeat(Number(node.tagName[1]))} `,
        postfix: id && /^[a-z][a-z0-9_-]*$/i.test(id) ? ` {#${id}}` : '',
        surroundingNewlines: 2,
        ...(wrapper && { content: wrapper.textContent.replace(/\s+/g, ' ').trim() }),
      };
    },
  }
);

/** Approved pages without one `<article>` of their own, and the start tag of the element with their text. */
const CONTENT_ELEMENT_BY_URL: ReadonlyMap<string, RegExp> = new Map([
  ['https://alignment.anthropic.com/2025/bloom-auto-evals/', /<(d-article)\b[^>]*>/gi],
  ['https://genai.owasp.org/llm-top-10/', /<([a-z][a-z0-9-]*)\b[^>]*\sid="content"[^>]*>/gi],
  [
    'https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/circuit-breaker.html',
    /<([a-z][a-z0-9-]*)\b[^>]*\sid="main-col-body"[^>]*>/gi,
  ],
]);

/** The HTML inside the only element with this start tag, or `null`. */
function innerHtmlOf(html: string, startTag: RegExp): string | null {
  // Script text may hold tags that would break the count below.
  const markup = html.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '');
  const openings = [...markup.matchAll(startTag)];
  if (openings.length !== 1) return null;
  const [opening] = openings;
  const start = opening.index + opening[0].length;
  const sameTag = new RegExp(`<(/?)${opening[1]}\\b[^>]*>`, 'gi');
  sameTag.lastIndex = start;
  let depth = 1;
  for (let tag = sameTag.exec(markup); tag; tag = sameTag.exec(markup)) {
    depth += tag[1] ? -1 : 1;
    if (depth === 0) return markup.slice(start, tag.index);
  }
  return null;
}

function extractArticleMarkdown(html: string, sourceUrl: string): string {
  const contentElement = CONTENT_ELEMENT_BY_URL.get(sourceUrl);
  const bodies = contentElement
    ? [innerHtmlOf(html, contentElement)]
    : [...html.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article\s*>/gi)].map((m) => m[1]);
  const [body] = bodies;
  if (bodies.length !== 1 || body === null) {
    throw new Error(`Expected one official article body at ${sourceUrl}`);
  }
  const markdown = articleMarkdown.translate(body).trim();
  if (!markdown) {
    throw new Error(`Official article body is empty at ${sourceUrl}`);
  }
  return markdown;
}

export function extractExamGuideTextFromPdf(pdfPath: string): string {
  try {
    return execFileSync('pdftotext', ['-layout', pdfPath, '-'], {
      encoding: 'utf8',
      maxBuffer: 25 * 1024 * 1024,
    });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'ENOENT') {
      throw new Error(
        'Missing required external binary "pdftotext" (install `poppler-utils`, e.g. `apt-get install poppler-utils` or `brew install poppler`, to extract Exam Guide PDF text)'
      );
    }
    throw err;
  }
}

/**
 * Default HTTP corpus fetcher for live ingestion against official Anthropic/MCP portals.
 */
export function createHttpCorpusFetcher(fetchImpl: typeof fetch = fetch): CorpusFetcher {
  return {
    async fetchMarkdown(entry) {
      const res = await fetchImpl(entry.sourceUrl, {
        headers: { 'User-Agent': 'Introspect-CCA-F-CorpusIngest/1.0' },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${entry.sourceUrl}`);
      }
      const body = await res.text();
      return entry.kind === 'html_article' ? extractArticleMarkdown(body, entry.sourceUrl) : body;
    },
    async fetchExamGuidePdfText(entry) {
      const res = await fetchImpl(entry.sourceUrl, {
        headers: { 'User-Agent': 'Introspect-CCA-F-CorpusIngest/1.0' },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${entry.sourceUrl}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const tmpPdf = path.join(os.tmpdir(), `ccar-f-exam-guide-${Date.now()}.pdf`);
      await fs.writeFile(tmpPdf, buf);
      try {
        return extractExamGuideTextFromPdf(tmpPdf);
      } finally {
        await fs.rm(tmpPdf, { force: true });
      }
    },
  };
}

/**
 * Default Pinecone transport using direct HTTPS host addressing and selective
 * 10-field namespace metadata creation (API 2026-10).
 */
export function createPineconeIngestTransport(
  namespace: string,
  options?: { host?: string; examCode?: string }
): PineconeIngestTransport {
  const resolvedNamespace = resolvePineconeNamespace(namespace, options?.examCode ?? 'ccar-f');
  const rawHost = options?.host ?? process.env.PINECONE_INDEX_HOST ?? '';
  const directHost = assertValidPineconeDirectHost(rawHost);
  const index = getKnowledgeIndex(resolvedNamespace, { examCode: options?.examCode ?? 'ccar-f' });
  const rootIndex = getPineconeClient().index({ host: directHost });

  return {
    async ensureNamespace(nsOpts) {
      try {
        await rootIndex.namespaces.create({
          name: nsOpts.name,
          schema: nsOpts.schema,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Ignore 409 / already exists when re-ingesting into an existing namespace
        if (!/already exists|409|conflict/i.test(msg)) {
          throw err;
        }
      }
    },
    async deleteAll() {
      try {
        await index.documents.delete({ deleteAll: true });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!/404|not found/i.test(msg)) {
          throw err;
        }
      }
    },
    async upsertDocuments(documents) {
      const res = await index.documents.upsert({
        documents: documents as unknown as Array<{ _id: string; [key: string]: unknown }>,
      });
      return {
        upsertedCount: res.upsertedCount ?? documents.length,
        embedTotalTokens: res.usage?.embedTotalTokens ?? 0,
      };
    },
  };
}

/**
 * Ensures the immutable Pinecone Builder Document Index exists with the exact ADR-0002 schema.
 */
export async function ensureDocumentIndex(
  indexName: string,
  options?: { deletionProtection?: 'enabled' | 'disabled'; waitUntilReady?: boolean }
): Promise<void> {
  const pc = getPineconeClient();
  const createOpts = buildDocumentIndexCreateOptions(indexName, {
    deletionProtection: options?.deletionProtection ?? 'disabled',
    waitUntilReady: options?.waitUntilReady ?? true,
    suppressConflicts: true,
  });
  await pc.createIndex(createOpts);
}

/**
 * Fetches, chunks, validates, and (unless dryRun) upserts the curated official exam corpus
 * into a per-exam versioned Pinecone Document Index namespace.
 *
 * Fail-closed guarantee: ALL documents are fetched, chunked, and schema-/guard-validated
 * BEFORE a single batch is upserted or deleted. Refuses `linkOnly: true` and cross-exam docs.
 */
export async function ingestCorpus(options: IngestCorpusOptions): Promise<CorpusIngestReport> {
  const examCode = normalizeExamCode(options.examCode ?? options.contract?.examCode ?? 'ccar-f');
  const namespace = resolvePineconeNamespace(options.namespace, examCode);

  if (options.contract && options.contract.examCode !== examCode) {
    throw new Error(
      `Contract examCode "${options.contract.examCode}" does not match target exam "${examCode}"`
    );
  }

  const batchSize = options.batchSize ?? PINECONE_DEFAULT_UPSERT_BATCH_SIZE;
  if (
    !Number.isInteger(batchSize) ||
    batchSize < 1 ||
    batchSize > PINECONE_MAX_UPSERT_BATCH_SIZE
  ) {
    throw new Error(
      `Invalid batchSize ${batchSize}: Pinecone integrated-embedding upserts require 1..${PINECONE_MAX_UPSERT_BATCH_SIZE} documents per batch`
    );
  }
  const normalizedRetry = normalizeUpsertRetryOptions(options.upsertRetry);

  const requestedGuideVersion =
    options.guideVersion?.trim() ||
    options.contract?.guideVersion ||
    options.guideSpec?.guideVersion ||
    defaultGuideVersionForExam(examCode);
  const contract: ExamContract | null =
    options.contract ??
    (requestedGuideVersion && hasExamContract(examCode, requestedGuideVersion)
      ? getExamContract(examCode, requestedGuideVersion)
      : null);
  const effectiveGuideVersion =
    requestedGuideVersion ?? contract?.guideVersion ?? options.guideSpec?.guideVersion;

  const manifest =
    options.manifest ??
    contract?.corpusManifest ??
    (examCode === 'ccar-f' ? CURATED_CORPUS_MANIFEST : null);
  if (!manifest || manifest.length === 0) {
    throw new Error(`No corpusManifest available for exam "${examCode}"`);
  }

  // Explicitly refuse linkOnly: true entries (e.g., Google SRE, Azure) BEFORE any fetch or upsert
  for (const entry of manifest) {
    if (entry.linkOnly === true) {
      throw new CorpusRejectionError(
        'DISALLOWED_URL',
        entry.docSlug,
        `Manifest entry "${entry.docSlug}" is marked linkOnly: true and cannot be ingested`
      );
    }
  }

  const manifestValidation = validateCorpusManifest(manifest, {
    examCode,
    guideVersion: effectiveGuideVersion,
    contract: contract ?? undefined,
    env: options.env,
  });
  if (!manifestValidation.valid) {
    throw new CorpusRejectionError(
      'DISALLOWED_URL',
      'manifest',
      manifestValidation.errors.join('; ')
    );
  }

  const fetcher = options.fetcher ?? createHttpCorpusFetcher();
  const dryRun = options.dryRun === true;
  const allChunks: ChunkDocument[] = [];
  const docSummaries: IngestDocSummary[] = [];

  const chunkPolicyOpts = {
    examCode,
    guideVersion: effectiveGuideVersion,
    examGuideVersion: effectiveGuideVersion,
    contract: contract ?? undefined,
    manifest,
    env: options.env,
    extraSampleQuestionFingerprints: options.extraSampleQuestionFingerprints,
  };

  // Phase 1: Fetch, chunk, and validate EVERY document before any mutation
  for (const entry of manifest) {
    let chunks: ChunkDocument[];
    if (entry.kind === 'exam_guide_pdf') {
      const pdfText = await fetcher.fetchExamGuidePdfText(entry);
      if (examCode === 'ccar-f') {
        chunks = chunkExamGuidePdfText(entry, pdfText, chunkPolicyOpts);
      } else {
        const guideSpec =
          options.guideSpec ??
          (contract ? buildUnnumberedExamGuideSpecFromContract(contract) : null);
        if (!guideSpec) {
          throw new Error(
            `Cannot cut unnumbered exam guide "${entry.docSlug}" for exam "${examCode}" without a typed ExamContract or guideSpec`
          );
        }
        chunks = chunkUnnumberedExamGuidePdfText(entry, pdfText, {
          ...chunkPolicyOpts,
          guideSpec,
          contract: contract ?? undefined,
        });
      }
    } else {
      chunks = chunkMarkdownDocument(entry, await fetcher.fetchMarkdown(entry), chunkPolicyOpts);
    }

    for (const chunk of chunks) {
      const schemaCheck = validateChunkDocumentSchema(
        chunk as unknown as Record<string, unknown>
      );
      if (!schemaCheck.valid) {
        throw new CorpusRejectionError(
          'INVALID_CHUNK_SCHEMA',
          entry.docSlug,
          schemaCheck.errors.join('; ')
        );
      }
    }

    allChunks.push(...chunks);
    docSummaries.push({
      docSlug: entry.docSlug,
      sourceUrl: entry.sourceUrl,
      canonicalUrl: entry.canonicalUrl,
      chunks: chunks.length,
      sectionKeys: Array.from(new Set(chunks.map((c) => c.section_key))),
      scopeStatuses: Array.from(new Set(chunks.map((c) => c.scope_status))),
    });
  }

  let totalUpserted = 0;
  let totalEmbedTokens = 0;
  let batchCount = 0;
  let resetApplied = false;

  // Phase 2: Ensure namespace metadata schema + optional reset + batched upserts
  if (!dryRun) {
    const logger = options.logger ?? console;
    const transport =
      options.transport ?? createPineconeIngestTransport(namespace, { examCode });
    if (transport.ensureNamespace) {
      await transport.ensureNamespace(buildNamespaceCreateOptions(namespace));
    }
    if (options.reset && transport.deleteAll) {
      logger.warn(
        `[pinecone-ingest] --reset enabled: invoking deleteAll on namespace "${namespace}" before upserting ${allChunks.length} chunk(s). Prefer versioned namespaces for zero-downtime swaps.`
      );
      await transport.deleteAll();
      resetApplied = true;
    }

    for (let i = 0; i < allChunks.length; i += batchSize) {
      const batch = allChunks.slice(i, i + batchSize);
      const res = await upsertBatchWithRetry(transport, batch, normalizedRetry, logger);
      totalUpserted += res.upsertedCount ?? batch.length;
      totalEmbedTokens += res.embedTotalTokens ?? 0;
      batchCount += 1;
    }
  }

  return {
    ingestedAt: new Date().toISOString(),
    examCode,
    namespace,
    dryRun,
    resetApplied,
    indexSpec: {
      apiVersion: PINECONE_API_VERSION,
      cloud: PINECONE_INDEX_CLOUD,
      region: PINECONE_INDEX_REGION,
      denseModel: PINECONE_DENSE_MODEL,
      denseDimension: PINECONE_DENSE_DIMENSION,
      denseMetric: PINECONE_DENSE_METRIC,
      sparseModel: PINECONE_SPARSE_MODEL,
      filterableMetadataFields: [...PINECONE_FILTERABLE_METADATA_FIELDS],
    },
    pageCount: manifest.length,
    totalChunks: allChunks.length,
    totalUpserted,
    totalEmbedTokens,
    batchCount,
    docs: docSummaries,
  };
}

export interface RunCorpusIngestCliDeps {
  manifestOverride?: ReadonlyArray<CuratedDocEntry>;
  contractOverride?: ExamContract;
  guideSpecOverride?: UnnumberedExamGuideSpec;
  env?: GuideUrlGateEnv;
  fetcher?: CorpusFetcher;
  transportFactory?: (namespace: string) => PineconeIngestTransport;
}

/**
 * CLI argument parser & runner for `scripts/corpus-ingest.ts`.
 */
export async function runCorpusIngestCli(
  argv: ReadonlyArray<string>,
  deps?: RunCorpusIngestCliDeps
): Promise<CorpusIngestReport> {
  let explicitNamespace: string | undefined;
  let rawExam: string | undefined;
  let guideVersion: string | undefined;
  let manifestKind: 'full' | 'staging' = 'full';
  let reset = false;
  let dryRun = false;
  let batchSize = PINECONE_DEFAULT_UPSERT_BATCH_SIZE as number;
  let outPath: string | undefined;
  let ensureIndexName: string | undefined;
  let fingerprintsFile: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--namespace') {
      explicitNamespace = argv[++i] ?? '';
    } else if (arg === '--exam') {
      rawExam = argv[++i] ?? '';
      if (!rawExam.trim()) {
        throw new Error('Missing exam code for --exam');
      }
    } else if (arg === '--guide-version') {
      guideVersion = argv[++i] ?? '';
      if (!guideVersion.trim()) {
        throw new Error('Missing version for --guide-version');
      }
    } else if (arg === '--manifest') {
      const val = argv[++i];
      if (val !== 'full' && val !== 'staging') {
        throw new Error(`Invalid --manifest value "${val}" (expected "full" or "staging")`);
      }
      manifestKind = val;
    } else if (arg === '--reset') {
      reset = true;
    } else if (arg === '--dry-run') {
      dryRun = true;
    } else if (arg === '--batch-size') {
      batchSize = Number(argv[++i]);
    } else if (arg === '--out') {
      outPath = argv[++i];
    } else if (arg === '--ensure-index') {
      ensureIndexName = argv[++i];
    } else if (arg === '--fingerprints-file') {
      fingerprintsFile = argv[++i];
      if (!fingerprintsFile) {
        throw new Error('Missing path for --fingerprints-file');
      }
    } else if (arg === '--help' || arg === '-h') {
      throw new Error(
        'Usage: tsx scripts/corpus-ingest.ts [--exam <code>] [--guide-version <ver>] [--namespace <ns>] [--manifest full|staging] [--reset] [--dry-run] [--batch-size <1..96>] [--ensure-index <name>] [--fingerprints-file <path>] [--out <path>]'
      );
    } else {
      throw new Error(`Unknown flag "${arg}"`);
    }
  }

  const examCode = normalizeExamCode(rawExam ?? deps?.contractOverride?.examCode ?? 'ccar-f');
  const candidateNamespace =
    explicitNamespace !== undefined
      ? explicitNamespace
      : examCode === 'ccar-f'
        ? process.env.PINECONE_WRITE_NAMESPACE || DEFAULT_STAGING_WRITE_NAMESPACE
        : undefined;
  const namespace = resolvePineconeNamespace(candidateNamespace, examCode);

  if (manifestKind === 'staging' && examCode !== 'ccar-f') {
    throw new Error(`--manifest staging is only supported for ccar-f (got exam "${examCode}")`);
  }

  let extraSampleQuestionFingerprints: SampleQuestionFingerprintInput[] | undefined;
  if (fingerprintsFile) {
    assertRelativePathHasNoEscape(fingerprintsFile, '--fingerprints-file');
    extraSampleQuestionFingerprints = await loadSampleFingerprintsFile(
      path.resolve(process.cwd(), fingerprintsFile)
    );
  }

  if (ensureIndexName && !dryRun) {
    await ensureDocumentIndex(ensureIndexName);
  }

  const manifest =
    deps?.manifestOverride ??
    (manifestKind === 'staging' ? STAGING_CORPUS_MANIFEST : undefined);

  const transport =
    !dryRun && deps?.transportFactory ? deps.transportFactory(namespace) : undefined;

  const report = await ingestCorpus({
    namespace,
    examCode,
    guideVersion,
    contract: deps?.contractOverride,
    guideSpec: deps?.guideSpecOverride,
    manifest,
    env: deps?.env,
    reset,
    dryRun,
    batchSize,
    extraSampleQuestionFingerprints,
    fetcher: deps?.fetcher,
    transport,
  });

  if (outPath) {
    const resolved = path.resolve(process.cwd(), outPath);
    await fs.mkdir(path.dirname(resolved), { recursive: true });
    await fs.writeFile(resolved, JSON.stringify(report, null, 2), 'utf8');
  }

  return report;
}
