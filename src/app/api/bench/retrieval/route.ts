import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { requireLearner } from '@/lib/auth/session';
import {
  DEFAULT_READ_NAMESPACE,
  searchDocs,
} from '@/lib/pinecone/client';
import {
  GOLDEN_RETRIEVAL_QUERIES,
  type GoldenRetrievalQuery,
} from '@/lib/pinecone/golden-queries';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';
import { isTestAdaptersEnabled } from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

type RetrievalMode = 'rrf2' | 'rrf3' | 'rrf2_rerank';

const BenchRequestSchema = z
  .object({
    modes: z
      .array(z.enum(['rrf2', 'rrf3', 'rrf2_rerank']))
      .min(1)
      .max(3)
      .optional(),
    queryLimit: z.number().int().min(1).max(28).optional(),
    namespace: z.string().min(1).max(120).optional(),
  })
  .optional();

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

async function mapWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx], idx);
    }
  });

  await Promise.all(workers);
  return results;
}

interface QueryEvalRow {
  id: string;
  category: GoldenRetrievalQuery['category'];
  hitAt5: boolean;
  rank: number | null;
  rr: number;
  termMatched: boolean;
  pineconeMs: number;
  rerankMs: number | null;
  totalMs: number;
  unscopedRetryUsed: boolean;
  rerankFallbackReason: string | null;
  topDocSlugs: string[];
}

async function evaluateMode(
  mode: RetrievalMode,
  queries: GoldenRetrievalQuery[],
  namespace: string
) {
  const concurrency = mode === 'rrf2_rerank' ? 2 : 4;
  let resolvedNamespace = namespace;

  const rows = await mapWithConcurrency<GoldenRetrievalQuery, QueryEvalRow>(
    queries,
    concurrency,
    async (q) => {
      const t0 = performance.now();
      const res = await searchDocs({
        query: q.query,
        examDomain: q.examDomain,
        productArea: q.productArea,
        symbols: q.symbols,
        mode,
        topK: 5,
        namespace,
      });
      const totalMs = Math.round(performance.now() - t0);
      resolvedNamespace = res.resolvedNamespace;

      const top5 = res.chunks.slice(0, 5);
      const topDocSlugs = top5.map((c) => c.docSlug);
      const expectedSet = new Set(q.expectedDocSlugs);

      let rank: number | null = null;
      for (let i = 0; i < top5.length; i++) {
        if (expectedSet.has(top5[i].docSlug)) {
          rank = i + 1;
          break;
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

      return {
        id: q.id,
        category: q.category,
        hitAt5: rank !== null,
        rank,
        rr: rank !== null ? 1 / rank : 0,
        termMatched,
        pineconeMs: res.pineconeMs,
        rerankMs: res.rerankMs,
        totalMs,
        unscopedRetryUsed: res.unscopedRetryUsed,
        rerankFallbackReason: res.rerankFallbackReason,
        topDocSlugs,
      };
    }
  );

  const n = rows.length || 1;
  const hits = rows.filter((r) => r.hitAt5).length;
  const recallAt5 = Number((hits / n).toFixed(4));
  const mrrAt5 = Number((rows.reduce((acc, r) => acc + r.rr, 0) / n).toFixed(4));
  const termHitRate = Number((rows.filter((r) => r.termMatched).length / n).toFixed(4));

  const pineconeLatencies = rows.map((r) => r.pineconeMs);
  const totalLatencies = rows.map((r) => r.totalMs);
  const rerankLatencies = rows
    .map((r) => r.rerankMs)
    .filter((v): v is number => typeof v === 'number');

  const byCategory: Record<string, { total: number; hits: number; recallAt5: number; mrrAt5: number }> =
    {};
  for (const r of rows) {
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

  return {
    mode,
    resolvedNamespace,
    queryCount: rows.length,
    hitsAt5: hits,
    recallAt5,
    mrrAt5,
    termHitRate,
    p50PineconeMs: percentile(pineconeLatencies, 50),
    p95PineconeMs: percentile(pineconeLatencies, 95),
    p50TotalMs: percentile(totalLatencies, 50),
    p95TotalMs: percentile(totalLatencies, 95),
    p50RerankMs: rerankLatencies.length > 0 ? percentile(rerankLatencies, 50) : null,
    p95RerankMs: rerankLatencies.length > 0 ? percentile(rerankLatencies, 95) : null,
    unscopedRetries: rows.filter((r) => r.unscopedRetryUsed).length,
    rerankFallbacks: rows.filter((r) => Boolean(r.rerankFallbackReason)).length,
    byCategory,
    missedQueries: rows
      .filter((r) => !r.hitAt5)
      .map((r) => ({ id: r.id, category: r.category, topDocSlugs: r.topDocSlugs })),
  };
}

export async function POST(request: Request) {
  if (!isTestAdaptersEnabled()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const csrfCheck = verifyCookieCsrf(request);
  if (!csrfCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: csrfCheck.reason },
      { status: 403 }
    );
  }

  const learner = await requireLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let rawBody: unknown = undefined;
  const text = await request.text();
  if (text.trim().length > 0) {
    try {
      rawBody = JSON.parse(text);
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }
  }

  const parsed = BenchRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid benchmark payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const modes: RetrievalMode[] = parsed.data?.modes ?? ['rrf2', 'rrf3', 'rrf2_rerank'];
  const namespace = parsed.data?.namespace ?? DEFAULT_READ_NAMESPACE;
  const queries = parsed.data?.queryLimit
    ? GOLDEN_RETRIEVAL_QUERIES.slice(0, parsed.data.queryLimit)
    : GOLDEN_RETRIEVAL_QUERIES;

  const benchStart = performance.now();
  try {
    // Unmeasured 4-way parallel warm-up so all 4 pooled TLS connections to Pinecone
    // are established before measuring the first evaluated mode's warm p95
    if (queries.length > 0) {
      await Promise.all(
        Array.from({ length: 4 }, (_, idx) =>
          searchDocs({
            query: queries[idx % queries.length].query,
            mode: 'rrf2',
            topK: 1,
            namespace,
          }).catch(() => {})
        )
      );
    }

    // Run modes sequentially so reranker/Pinecone latency measurements aren't skewed by cross-mode contention
    const modeReports = [];
    for (const mode of modes) {
      modeReports.push(await evaluateMode(mode, queries, namespace));
    }

    return NextResponse.json({
      ok: true,
      region: process.env.VERCEL_REGION || 'local',
      namespace: modeReports[0]?.resolvedNamespace ?? namespace,
      queryCount: queries.length,
      elapsedMs: Math.round(performance.now() - benchStart),
      modes: modeReports,
      executedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error('[api/bench/retrieval] error:', normalizeRedactedErrorClass(err));
    return NextResponse.json(
      { error: 'Retrieval benchmark failed' },
      { status: 500 }
    );
  }
}
