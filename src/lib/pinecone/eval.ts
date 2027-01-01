import fs from 'node:fs/promises';
import path from 'node:path';
import {
  getExamContract,
  hasExamContract,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import { normalizeExamCode, type ExamCode } from '@/lib/content/exam-registry';
import {
  isAllowedIndexedCorpusUrl,
  type PolicyManifestEntry,
} from '@/lib/content/exam-url-policy';
import type { GuideUrlGateEnv } from '@/lib/lesson/official-urls';
import {
  DEFAULT_READ_NAMESPACE,
  fetchCoreLessonSources,
  resolvePineconeNamespace,
  searchDocs,
  type PineconeSearchTransport,
  type RetrievedChunk,
  type SearchDocsParams,
  type SearchDocsResult,
  type SourceRef,
} from './client';
import { CURATED_CORPUS_MANIFEST, type CuratedDocEntry } from './corpus-manifest';
import {
  GOLDEN_RETRIEVAL_QUERIES,
  type GoldenRetrievalQuery,
} from './golden-queries';

export const RETRIEVAL_GATE_MIN_RECALL_AT_5 = 0.9 as const; // >= 90%
export const RETRIEVAL_GATE_MIN_MRR_AT_5 = 0.75 as const; // >= 0.75
export const RETRIEVAL_GATE_MAX_ANCHOR_REGRESSIONS = 0 as const;
export const RETRIEVAL_GATE_MAX_WARM_P95_RRF2_MS = 150 as const;
export const RETRIEVAL_GATE_MAX_WARM_P95_RERANK_MS = 350 as const;

export type RetrievalEvalMode = 'rrf2' | 'rrf3' | 'rrf2_rerank';

export interface AnchorRegression {
  kind: 'missing_required_anchor' | 'invalid_citation_url' | 'expected_section_missed';
  ref: string;
  queryId?: string;
  detail: string;
}

export interface PerQueryEvalResult {
  id: string;
  category: GoldenRetrievalQuery['category'];
  hitAt5: boolean;
  firstRank: number | null;
  rr: number;
  termMatched: boolean;
  pineconeMs: number;
  rerankMs: number | null;
  totalMs: number;
  rerankFallbackReason: string | null;
  unscopedRetryUsed: boolean;
  top5DocSlugs: string[];
  top5SectionKeys: string[];
  expectedDocSlugs: string[];
}

export interface ModeGateCheck {
  passed: boolean;
  latencyBudgetMs: number;
  checks: {
    recallAt5: boolean;
    mrrAt5: boolean;
    anchorRegressions: boolean;
    warmP95Latency: boolean;
  };
  failures: string[];
}

export interface ModeEvalReport {
  mode: RetrievalEvalMode;
  resolvedNamespace: string;
  queryCount: number;
  hitsAt5: number;
  recallAt5: number; // 0..1
  recallAt5Percent: number; // 0..100
  mrrAt5: number;
  termHitRate: number;
  pineconeP50Ms: number;
  pineconeP95Ms: number;
  totalP50Ms: number;
  totalP95Ms: number;
  rerankFallbacks: number;
  unscopedRetries: number;
  anchorRegressions: AnchorRegression[];
  byCategory: Record<string, { total: number; hits: number; recallAt5: number; mrrAt5: number }>;
  misses: Array<{ id: string; expected: string[]; got: string[] }>;
  gate: ModeGateCheck;
  perQuery: PerQueryEvalResult[];
}

export interface RetrievalEvalReport {
  evaluatedAt: string;
  examCode: ExamCode;
  namespace: string;
  queryCount: number;
  thresholds: {
    minRecallAt5: number;
    minMrrAt5: number;
    maxAnchorRegressions: number;
    maxWarmP95Rrf2Ms: number;
    maxWarmP95RerankMs: number;
  };
  gatePassed: boolean;
  modes: ModeEvalReport[];
}

export interface RunRetrievalEvalOptions {
  namespace?: string;
  examCode?: string;
  guideVersion?: string;
  contract?: ExamContract | null;
  manifest?: ReadonlyArray<CuratedDocEntry>;
  env?: GuideUrlGateEnv;
  modes?: RetrievalEvalMode[];
  queries?: ReadonlyArray<GoldenRetrievalQuery>;
  requiredAnchors?: ReadonlyArray<SourceRef>;
  enforceLatencyGate?: boolean;
  warmupCount?: number;
  searchFn?: (params: SearchDocsParams) => Promise<SearchDocsResult>;
  fetchRefsFn?: (
    refs: SourceRef[],
    options?: { namespace?: string; maxChunks?: number }
  ) => Promise<{ chunks: RetrievedChunk[]; pineconeMs: number; resolvedNamespace: string }>;
  searchTransport?: PineconeSearchTransport;
  /** Optional server-side URL allowlist predicate bypassing Part 2 Indexed-corpus default when injected. */
  isAllowedUrl?: (url: string, docSlug: string) => boolean;
}

export function percentile(values: ReadonlyArray<number>, p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function hasValidSectionCitationUrl(
  chunk: RetrievedChunk,
  isAllowedUrl: (url: string, docSlug: string) => boolean,
  manifest: ReadonlyArray<PolicyManifestEntry>
): boolean {
  if (!chunk.citationUrl || !isAllowedUrl(chunk.citationUrl, chunk.docSlug)) {
    return false;
  }
  try {
    const parsed = new URL(chunk.citationUrl);
    if (parsed.hash.length > 1) return true;
    // The HTML chunker uses the article URL when a heading has no HTML ID.
    return manifest.some((entry) =>
      entry.kind === 'html_article' &&
      entry.docSlug === chunk.docSlug &&
      entry.canonicalUrl === chunk.citationUrl
    );
  } catch {
    return false;
  }
}

async function checkRequiredAnchors(
  requiredAnchors: ReadonlyArray<SourceRef>,
  namespace: string,
  fetchRefsFn: NonNullable<RunRetrievalEvalOptions['fetchRefsFn']>,
  isAllowedUrl: (url: string, docSlug: string) => boolean,
  manifest: ReadonlyArray<PolicyManifestEntry>
): Promise<AnchorRegression[]> {
  if (requiredAnchors.length === 0) return [];
  const regressions: AnchorRegression[] = [];

  const BATCH_SIZE = 40;
  const fetchedChunksById = new Map<string, RetrievedChunk>();
  for (let i = 0; i < requiredAnchors.length; i += BATCH_SIZE) {
    const batch = requiredAnchors.slice(i, i + BATCH_SIZE);
    const fetched = await fetchRefsFn([...batch], {
      namespace,
      // A single reference can have enough chunks to fill any shared result cap.
      maxChunks: Number.POSITIVE_INFINITY,
    });
    for (const chunk of fetched.chunks) {
      if (!fetchedChunksById.has(chunk.id)) {
        fetchedChunksById.set(chunk.id, chunk);
      }
    }
  }

  const allChunks = Array.from(fetchedChunksById.values());
  const presentSectionKeys = new Set(
    allChunks
      .filter((c) => hasValidSectionCitationUrl(c, isAllowedUrl, manifest))
      .map((c) => c.sectionKey)
  );
  const presentDocSlugs = new Set(
    allChunks
      .filter((c) => Boolean(c.citationUrl) && isAllowedUrl(c.citationUrl, c.docSlug))
      .map((c) => c.docSlug)
  );

  for (const ref of requiredAnchors) {
    if (ref.type === 'section') {
      if (!presentSectionKeys.has(ref.sectionKey)) {
        regressions.push({
          kind: 'missing_required_anchor',
          ref: ref.sectionKey,
          detail: `Required section_key "${ref.sectionKey}" resolved 0 valid chunks in namespace "${namespace}"`,
        });
      }
    } else if (!presentDocSlugs.has(ref.docSlug)) {
      regressions.push({
        kind: 'missing_required_anchor',
        ref: ref.docSlug,
        detail: `Required doc_slug "${ref.docSlug}" resolved 0 valid chunks in namespace "${namespace}"`,
      });
    }
  }

  return regressions;
}

function defaultGuideVersionForEvalExam(examCode: ExamCode): string | undefined {
  if (examCode === 'ccar-f') return '1.2';
  if (examCode === 'ccdv-f') return '1.1';
  if (examCode === 'demo-f') return '1.0';
  return undefined;
}

/**
 * Runs the labeled golden retrieval evaluation against a candidate per-exam Pinecone namespace
 * (or injectable Pinecone adapter seam) and evaluates release gates:
 * - Recall@5 >= 90%
 * - MRR@5 >= 0.75
 * - Zero anchor regressions
 * - Warm 2-clause RRF p95 <= 150ms (<= 350ms when reranking enabled)
 */
export async function runRetrievalEval(
  options: RunRetrievalEvalOptions = {}
): Promise<RetrievalEvalReport> {
  const examCode = normalizeExamCode(options.examCode ?? options.contract?.examCode ?? 'ccar-f');
  const namespace = resolvePineconeNamespace(options.namespace, examCode);
  const modes: RetrievalEvalMode[] = options.modes ?? ['rrf2'];

  const requestedGuideVersion =
    options.guideVersion?.trim() ||
    options.contract?.guideVersion ||
    defaultGuideVersionForEvalExam(examCode);
  const contract: ExamContract | null =
    options.contract ??
    (requestedGuideVersion && hasExamContract(examCode, requestedGuideVersion)
      ? getExamContract(examCode, requestedGuideVersion)
      : null);
  const effectiveGuideVersion = requestedGuideVersion ?? contract?.guideVersion;

  const manifest: ReadonlyArray<PolicyManifestEntry> =
    options.manifest ??
    contract?.corpusManifest ??
    (examCode === 'ccar-f' ? CURATED_CORPUS_MANIFEST : []);

  const queries =
    options.queries ??
    (contract && contract.goldenRetrievalQueries.length > 0
      ? contract.goldenRetrievalQueries
      : examCode === 'ccar-f'
        ? GOLDEN_RETRIEVAL_QUERIES
        : null);
  if (!queries || queries.length === 0) {
    throw new Error(`No golden retrieval queries available for exam "${examCode}"`);
  }

  const effectiveIsAllowedUrl =
    options.isAllowedUrl ??
    ((url: string, docSlug: string) =>
      isAllowedIndexedCorpusUrl(url, examCode, {
        guideVersion: effectiveGuideVersion,
        contract: contract ?? undefined,
        manifest,
        docSlug,
        env: options.env,
      }));

  const enforceLatencyGate = options.enforceLatencyGate !== false;
  const warmupCount = options.warmupCount ?? 1;
  const policyForward = {
    examCode,
    guideVersion: effectiveGuideVersion,
    contract: contract ?? undefined,
    manifest,
    env: options.env,
  };
  const searchFn =
    options.searchFn ??
    ((params) =>
      searchDocs(
        { ...policyForward, ...params },
        {
          ...(options.searchTransport ? { transport: options.searchTransport } : {}),
          ruTracking: { enabled: false },
        }
      ));
  const fetchRefsFn =
    options.fetchRefsFn ??
    ((refs, opts) =>
      fetchCoreLessonSources(refs, {
        ...policyForward,
        ...opts,
        ...(options.searchTransport ? { transport: options.searchTransport } : {}),
        ruTracking: { enabled: false },
      }));

  const requiredAnchorRegressions = await checkRequiredAnchors(
    options.requiredAnchors ?? [],
    namespace,
    fetchRefsFn,
    effectiveIsAllowedUrl,
    manifest
  );

  const modeReports: ModeEvalReport[] = [];
  const forwardExamCodeOnSearch = Boolean(options.examCode || options.contract);

  for (const mode of modes) {
    // Unmeasured warmup calls so p95 reflects warm connection/index latency
    for (let w = 0; w < warmupCount; w++) {
      if (queries.length > 0) {
        await searchFn({
          query: queries[w % queries.length].query,
          mode,
          topK: 5,
          namespace,
          ...(forwardExamCodeOnSearch ? { examCode } : {}),
        }).catch(() => {});
      }
    }

    const perQuery: PerQueryEvalResult[] = [];
    const anchorRegressions: AnchorRegression[] = [...requiredAnchorRegressions];
    let resolvedNamespace = namespace;

    for (const q of queries) {
      const t0 = performance.now();
      const res = await searchFn({
        query: q.query,
        examDomain: q.examDomain,
        productArea: q.productArea,
        symbols: q.symbols ? [...q.symbols] : undefined,
        mode,
        topK: 5,
        namespace,
        ...(forwardExamCodeOnSearch ? { examCode } : {}),
      });
      const wallMs = Math.round(performance.now() - t0);
      resolvedNamespace = res.resolvedNamespace || resolvedNamespace;

      const top5 = res.chunks.slice(0, 5);
      for (const chunk of top5) {
        if (!hasValidSectionCitationUrl(chunk, effectiveIsAllowedUrl, manifest)) {
          anchorRegressions.push({
            kind: 'invalid_citation_url',
            ref: chunk.sectionKey || chunk.id,
            queryId: q.id,
            detail: `Chunk "${chunk.id}" returned unapproved or anchorless citationUrl "${chunk.citationUrl}"`,
          });
        }
      }

      const top5Slugs = top5.map((c) => c.docSlug);
      const top5SectionKeys = top5.map((c) => c.sectionKey);
      const matchIdx = top5Slugs.findIndex((slug) => q.expectedDocSlugs.includes(slug));
      const firstRank = matchIdx === -1 ? null : matchIdx + 1;
      const rr = firstRank ? 1 / firstRank : 0;

      if (q.expectedSectionKeys && q.expectedSectionKeys.length > 0) {
        const hitExpectedSection = top5SectionKeys.some((sk) =>
          q.expectedSectionKeys!.includes(sk)
        );
        if (!hitExpectedSection) {
          anchorRegressions.push({
            kind: 'expected_section_missed',
            ref: q.expectedSectionKeys.join(', '),
            queryId: q.id,
            detail: `Query "${q.id}" missed expected section anchors [${q.expectedSectionKeys.join(', ')}]`,
          });
        }
      }

      const termNeedle = q.expectedTerm?.toLowerCase();
      const termMatched = termNeedle
        ? top5.some(
            (c) =>
              c.chunkText.toLowerCase().includes(termNeedle) ||
              c.headingPath.toLowerCase().includes(termNeedle)
          )
        : true;

      const reportedTotalMs = res.pineconeMs + (res.rerankMs ?? 0);
      const totalMs = Math.max(wallMs, reportedTotalMs);

      perQuery.push({
        id: q.id,
        category: q.category,
        hitAt5: firstRank !== null,
        firstRank,
        rr,
        termMatched,
        pineconeMs: res.pineconeMs,
        rerankMs: res.rerankMs,
        totalMs,
        rerankFallbackReason: res.rerankFallbackReason,
        unscopedRetryUsed: res.unscopedRetryUsed,
        top5DocSlugs: top5Slugs,
        top5SectionKeys,
        expectedDocSlugs: [...q.expectedDocSlugs],
      });
    }

    const n = perQuery.length || 1;
    const hits = perQuery.filter((r) => r.hitAt5).length;
    const recallAt5 = Number((hits / n).toFixed(4));
    const recallAt5Percent = Number((recallAt5 * 100).toFixed(2));
    const mrrAt5 = Number((perQuery.reduce((acc, r) => acc + r.rr, 0) / n).toFixed(4));
    const termHitRate = Number((perQuery.filter((r) => r.termMatched).length / n).toFixed(4));

    const totals = perQuery.map((r) => r.totalMs);
    const pineconeOnly = perQuery.map((r) => r.pineconeMs);
    const totalP50Ms = percentile(totals, 50);
    const totalP95Ms = percentile(totals, 95);
    const pineconeP50Ms = percentile(pineconeOnly, 50);
    const pineconeP95Ms = percentile(pineconeOnly, 95);

    const byCategory: ModeEvalReport['byCategory'] = {};
    for (const r of perQuery) {
      if (!byCategory[r.category]) {
        byCategory[r.category] = { total: 0, hits: 0, recallAt5: 0, mrrAt5: 0 };
      }
      byCategory[r.category].total += 1;
      if (r.hitAt5) byCategory[r.category].hits += 1;
      byCategory[r.category].mrrAt5 += r.rr;
    }
    for (const stats of Object.values(byCategory)) {
      stats.recallAt5 = Number((stats.hits / stats.total).toFixed(4));
      stats.mrrAt5 = Number((stats.mrrAt5 / stats.total).toFixed(4));
    }

    const latencyBudgetMs =
      mode === 'rrf2_rerank'
        ? RETRIEVAL_GATE_MAX_WARM_P95_RERANK_MS
        : RETRIEVAL_GATE_MAX_WARM_P95_RRF2_MS;

    const checks = {
      recallAt5: recallAt5 >= RETRIEVAL_GATE_MIN_RECALL_AT_5,
      mrrAt5: mrrAt5 >= RETRIEVAL_GATE_MIN_MRR_AT_5,
      anchorRegressions: anchorRegressions.length <= RETRIEVAL_GATE_MAX_ANCHOR_REGRESSIONS,
      warmP95Latency: !enforceLatencyGate || totalP95Ms <= latencyBudgetMs,
    };

    const failures: string[] = [];
    if (!checks.recallAt5) {
      failures.push(
        `Recall@5 ${recallAt5Percent}% is below minimum gate ${(RETRIEVAL_GATE_MIN_RECALL_AT_5 * 100).toFixed(0)}%`
      );
    }
    if (!checks.mrrAt5) {
      failures.push(`MRR@5 ${mrrAt5} is below minimum gate ${RETRIEVAL_GATE_MIN_MRR_AT_5}`);
    }
    if (!checks.anchorRegressions) {
      failures.push(
        `Detected ${anchorRegressions.length} anchor regression(s) (gate requires 0)`
      );
    }
    if (!checks.warmP95Latency) {
      failures.push(
        `Warm p95 latency ${totalP95Ms}ms exceeds ${latencyBudgetMs}ms budget for mode=${mode}`
      );
    }

    modeReports.push({
      mode,
      resolvedNamespace,
      queryCount: perQuery.length,
      hitsAt5: hits,
      recallAt5,
      recallAt5Percent,
      mrrAt5,
      termHitRate,
      pineconeP50Ms,
      pineconeP95Ms,
      totalP50Ms,
      totalP95Ms,
      rerankFallbacks: perQuery.filter((r) => r.rerankFallbackReason !== null).length,
      unscopedRetries: perQuery.filter((r) => r.unscopedRetryUsed).length,
      anchorRegressions,
      byCategory,
      misses: perQuery
        .filter((r) => !r.hitAt5)
        .map((m) => ({
          id: m.id,
          expected: m.expectedDocSlugs,
          got: m.top5DocSlugs,
        })),
      gate: {
        passed: failures.length === 0,
        latencyBudgetMs,
        checks,
        failures,
      },
      perQuery,
    });
  }

  return {
    evaluatedAt: new Date().toISOString(),
    examCode,
    namespace,
    queryCount: queries.length,
    thresholds: {
      minRecallAt5: RETRIEVAL_GATE_MIN_RECALL_AT_5,
      minMrrAt5: RETRIEVAL_GATE_MIN_MRR_AT_5,
      maxAnchorRegressions: RETRIEVAL_GATE_MAX_ANCHOR_REGRESSIONS,
      maxWarmP95Rrf2Ms: RETRIEVAL_GATE_MAX_WARM_P95_RRF2_MS,
      maxWarmP95RerankMs: RETRIEVAL_GATE_MAX_WARM_P95_RERANK_MS,
    },
    gatePassed: modeReports.every((m) => m.gate.passed),
    modes: modeReports,
  };
}

export function formatEvalReportJson(report: RetrievalEvalReport): string {
  return JSON.stringify(report, null, 2);
}

export function formatEvalReportMarkdown(report: RetrievalEvalReport): string {
  const lines: string[] = [
    '# Pinecone Golden Retrieval Evaluation Report',
    '',
    `- **Status:** ${report.gatePassed ? 'PASS' : 'FAIL'}`,
    `- **Namespace:** \`${report.namespace}\``,
    `- **Queries:** ${report.queryCount}`,
    `- **Evaluated At:** ${report.evaluatedAt}`,
    `- **Release Gates:** Recall@5 >= ${(report.thresholds.minRecallAt5 * 100).toFixed(0)}%, MRR@5 >= ${report.thresholds.minMrrAt5}, Anchor Regressions == ${report.thresholds.maxAnchorRegressions}, Warm p95 <= ${report.thresholds.maxWarmP95Rrf2Ms}ms (rrf2) / <= ${report.thresholds.maxWarmP95RerankMs}ms (rerank)`,
    '',
    '## Mode Summary',
    '',
    '| Mode | Gate | Recall@5 | MRR@5 | Anchor Regressions | p50 (ms) | p95 (ms) | Budget (ms) | Rerank Fallbacks |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const m of report.modes) {
    lines.push(
      `| \`${m.mode}\` | **${m.gate.passed ? 'PASS' : 'FAIL'}** | ${m.recallAt5Percent}% (${m.hitsAt5}/${m.queryCount}) | ${m.mrrAt5} | ${m.anchorRegressions.length} | ${m.totalP50Ms} | ${m.totalP95Ms} | ${m.gate.latencyBudgetMs} | ${m.rerankFallbacks} |`
    );
  }

  for (const m of report.modes) {
    lines.push('', `### Mode \`${m.mode}\` Details`, '');
    if (m.gate.failures.length > 0) {
      lines.push('**Gate Failures:**');
      for (const f of m.gate.failures) {
        lines.push(`- ${f}`);
      }
      lines.push('');
    }
    lines.push('| Category | Hits | Recall@5 | MRR@5 |', '| --- | --- | --- | --- |');
    for (const [cat, stats] of Object.entries(m.byCategory)) {
      lines.push(
        `| \`${cat}\` | ${stats.hits}/${stats.total} | ${(stats.recallAt5 * 100).toFixed(1)}% | ${stats.mrrAt5} |`
      );
    }
    if (m.misses.length > 0) {
      lines.push('', '**Missed Queries:**');
      for (const miss of m.misses) {
        lines.push(
          `- \`${miss.id}\`: expected [${miss.expected.join(', ')}], got [${miss.got.join(', ')}]`
        );
      }
    }
    if (m.anchorRegressions.length > 0) {
      lines.push('', '**Anchor Regressions:**');
      for (const reg of m.anchorRegressions) {
        lines.push(`- [${reg.kind}] \`${reg.ref}\`: ${reg.detail}`);
      }
    }
  }

  return `${lines.join('\n')}\n`;
}

export interface RunEvalRetrievalCliDeps {
  searchFn?: RunRetrievalEvalOptions['searchFn'];
  fetchRefsFn?: RunRetrievalEvalOptions['fetchRefsFn'];
  queries?: ReadonlyArray<GoldenRetrievalQuery>;
  contractOverride?: ExamContract;
  manifestOverride?: ReadonlyArray<CuratedDocEntry>;
  env?: GuideUrlGateEnv;
}

/**
 * CLI runner for `scripts/eval-retrieval.ts`. Returns exitCode 0 when all release gates pass,
 * and 1 when any gate fails.
 */
export async function runEvalRetrievalCli(
  argv: ReadonlyArray<string>,
  deps?: RunEvalRetrievalCliDeps
): Promise<{ exitCode: number; report: RetrievalEvalReport; markdown: string }> {
  let explicitNamespace: string | undefined;
  let rawExam: string | undefined;
  let guideVersion: string | undefined;
  let modes: RetrievalEvalMode[] = ['rrf2'];
  let outJsonPath: string | undefined;
  let outMdPath: string | undefined;
  let anchorsJsonPath: string | undefined;
  let enforceLatencyGate = true;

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
    } else if (arg === '--modes') {
      const raw = (argv[++i] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      const validModes = new Set<RetrievalEvalMode>(['rrf2', 'rrf3', 'rrf2_rerank']);
      for (const m of raw) {
        if (!validModes.has(m as RetrievalEvalMode)) {
          throw new Error(`Invalid mode "${m}" (expected rrf2, rrf3, or rrf2_rerank)`);
        }
      }
      if (raw.length === 0) throw new Error('--modes requires at least one mode');
      modes = raw as RetrievalEvalMode[];
    } else if (arg === '--out-json') {
      outJsonPath = argv[++i];
    } else if (arg === '--out-md') {
      outMdPath = argv[++i];
    } else if (arg === '--anchors-json') {
      anchorsJsonPath = argv[++i];
    } else if (arg === '--skip-latency-gate') {
      enforceLatencyGate = false;
    } else if (arg === '--help' || arg === '-h') {
      throw new Error(
        'Usage: tsx scripts/eval-retrieval.ts [--exam <code>] [--guide-version <ver>] [--namespace <ns>] [--modes rrf2,rrf3,rrf2_rerank] [--anchors-json <path>] [--out-json <path>] [--out-md <path>] [--skip-latency-gate]'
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
        ? process.env.PINECONE_NAMESPACE || DEFAULT_READ_NAMESPACE
        : undefined;
  const namespace = resolvePineconeNamespace(candidateNamespace, examCode);

  let requiredAnchors: SourceRef[] = [];
  if (anchorsJsonPath) {
    const raw = JSON.parse(await fs.readFile(path.resolve(process.cwd(), anchorsJsonPath), 'utf8'));
    if (Array.isArray(raw)) {
      requiredAnchors = raw as SourceRef[];
    }
  }

  const report = await runRetrievalEval({
    namespace,
    examCode,
    guideVersion,
    contract: deps?.contractOverride,
    manifest: deps?.manifestOverride,
    env: deps?.env,
    modes,
    queries: deps?.queries,
    requiredAnchors,
    enforceLatencyGate,
    searchFn: deps?.searchFn,
    fetchRefsFn: deps?.fetchRefsFn,
  });

  const json = formatEvalReportJson(report);
  const markdown = formatEvalReportMarkdown(report);

  if (outJsonPath) {
    const resolved = path.resolve(process.cwd(), outJsonPath);
    await fs.mkdir(path.dirname(resolved), { recursive: true });
    await fs.writeFile(resolved, json, 'utf8');
  }
  if (outMdPath) {
    const resolved = path.resolve(process.cwd(), outMdPath);
    await fs.mkdir(path.dirname(resolved), { recursive: true });
    await fs.writeFile(resolved, markdown, 'utf8');
  }

  return {
    exitCode: report.gatePassed ? 0 : 1,
    report,
    markdown,
  };
}
