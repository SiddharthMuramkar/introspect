import fs from 'node:fs';
import path from 'node:path';
import { GOLDEN_RETRIEVAL_QUERIES } from '../src/lib/pinecone/golden-queries';
import {
  DEFAULT_READ_NAMESPACE,
  searchDocs,
  type SearchDocsParams,
} from '../src/lib/pinecone/client';

function loadDotEnv() {
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    process.env[key] = val;
  }
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function runMode(mode: 'rrf2' | 'rrf3' | 'rrf2_rerank') {
  // Warm up connection pool / TLS once
  await searchDocs({
    query: 'PreToolUse hook permissionDecision',
    mode,
    topK: 5,
    namespace: DEFAULT_READ_NAMESPACE,
  });

  const perQuery: Array<{
    id: string;
    category: string;
    hitAt5: boolean;
    firstRank: number | null;
    rr: number;
    pineconeMs: number;
    rerankMs: number | null;
    totalMs: number;
    rerankFallbackReason: string | null;
    unscopedRetryUsed: boolean;
    top5DocSlugs: string[];
    expectedDocSlugs: string[];
  }> = [];

  for (const q of GOLDEN_RETRIEVAL_QUERIES) {
    const params: SearchDocsParams = {
      query: q.query,
      mode,
      topK: 5,
      namespace: DEFAULT_READ_NAMESPACE,
      ...(q.symbols ? { symbols: q.symbols } : {}),
    };
    const res = await searchDocs(params);
    const top5 = res.chunks.slice(0, 5);
    const top5Slugs = top5.map((c) => c.docSlug);
    const matchIdx = top5Slugs.findIndex((slug) => q.expectedDocSlugs.includes(slug));
    const firstRank = matchIdx === -1 ? null : matchIdx + 1;
    const rr = firstRank ? 1 / firstRank : 0;
    const totalMs = res.pineconeMs + (res.rerankMs ?? 0);

    perQuery.push({
      id: q.id,
      category: q.category,
      hitAt5: firstRank !== null,
      firstRank,
      rr,
      pineconeMs: res.pineconeMs,
      rerankMs: res.rerankMs,
      totalMs,
      rerankFallbackReason: res.rerankFallbackReason,
      unscopedRetryUsed: res.unscopedRetryUsed,
      top5DocSlugs: top5Slugs,
      expectedDocSlugs: q.expectedDocSlugs,
    });
  }

  const hits = perQuery.filter((r) => r.hitAt5).length;
  const recallAt5 = hits / perQuery.length;
  const mrrAt5 = perQuery.reduce((acc, r) => acc + r.rr, 0) / perQuery.length;
  const totals = perQuery.map((r) => r.totalMs);
  const pineconeOnly = perQuery.map((r) => r.pineconeMs);
  const misses = perQuery.filter((r) => !r.hitAt5);
  const rerankFallbacks = perQuery.filter((r) => r.rerankFallbackReason !== null).length;

  return {
    mode,
    queryCount: perQuery.length,
    hitsAt5: hits,
    recallAt5: Number((recallAt5 * 100).toFixed(2)),
    mrrAt5: Number(mrrAt5.toFixed(4)),
    pineconeP50Ms: percentile(pineconeOnly, 50),
    pineconeP95Ms: percentile(pineconeOnly, 95),
    totalP50Ms: percentile(totals, 50),
    totalP95Ms: percentile(totals, 95),
    rerankFallbacks,
    misses: misses.map((m) => ({
      id: m.id,
      expected: m.expectedDocSlugs,
      got: m.top5DocSlugs,
    })),
    perQuery,
  };
}

async function main() {
  loadDotEnv();

  // Pre-eval assertion: every answerable query's expected docSlug exists in staging-ingest-summary.json
  const summaryPath = path.resolve(process.cwd(), 'prototype-results/staging-ingest-summary.json');
  if (!fs.existsSync(summaryPath)) {
    throw new Error(`Missing ${summaryPath}. Run pnpm proto:ingest first.`);
  }
  const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8')) as {
    docs: Array<{ docSlug: string; chunks: number }>;
  };
  const ingestedSlugs = new Set(summary.docs.filter((d) => d.chunks > 0).map((d) => d.docSlug));

  for (const q of GOLDEN_RETRIEVAL_QUERIES) {
    const missing = q.expectedDocSlugs.filter((s) => !ingestedSlugs.has(s));
    if (missing.length > 0) {
      throw new Error(
        `Golden query ${q.id} expects docSlugs not present in staging slice: ${missing.join(', ')}`
      );
    }
  }
  console.log(
    `Verified: 100% of ${GOLDEN_RETRIEVAL_QUERIES.length} golden queries map to ingested staging docs (${ingestedSlugs.size} docs).`
  );

  const modes: Array<'rrf2' | 'rrf3' | 'rrf2_rerank'> = ['rrf2', 'rrf3', 'rrf2_rerank'];
  const results = [];
  for (const mode of modes) {
    console.log(`\nRunning golden eval mode=${mode} against alias=${DEFAULT_READ_NAMESPACE}...`);
    const r = await runMode(mode);
    results.push(r);
    console.log(
      `  [${mode}] Recall@5=${r.recallAt5}% (${r.hitsAt5}/${r.queryCount}) | MRR@5=${r.mrrAt5} | p50=${r.totalP50Ms}ms | p95=${r.totalP95Ms}ms | rerankFallbacks=${r.rerankFallbacks}`
    );
    if (r.misses.length > 0) {
      console.log('  Misses:', JSON.stringify(r.misses));
    }
  }

  const outPath = path.resolve(process.cwd(), 'prototype-results/retrieval-eval-local.json');
  fs.writeFileSync(
    outPath,
    JSON.stringify(
      {
        evaluatedAt: new Date().toISOString(),
        locationNote: 'Local workstation (includes cross-region RTT to aws/us-east-1; official latency gate measured from Vercel iad1 Preview)',
        namespace: DEFAULT_READ_NAMESPACE,
        results,
      },
      null,
      2
    )
  );
  console.log(`\nSaved local retrieval eval report to ${outPath}`);
}

main().catch((err) => {
  console.error('Retrieval eval failed:', err);
  process.exit(1);
});
