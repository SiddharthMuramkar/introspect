import type { Pool } from 'pg';
import { getDbPool } from '@/lib/db/pool';
import {
  evaluatePineconeRuAlerts,
  type OperationalAlertRecord,
} from '@/lib/telemetry/alerts';
import { getServerClock, isTestAdaptersEnabled } from '@/lib/testing/adapters';
import {
  PINECONE_RU_PRICING,
  type PineconeRuOperation,
} from './pricing';

export interface PineconeRuConfig {
  monthlyRuBudget: number;
  alert70Ratio: number;
  alert90Ratio: number;
  discretionaryCap95Ratio: number;
  estimatedRuByOperation: Record<PineconeRuOperation, number>;
}

declare global {
  var __introspectPineconeRuConfigOverride: Partial<PineconeRuConfig> | null | undefined;
}

export function setPineconeRuConfigOverrideForTests(
  override: Partial<PineconeRuConfig> | null
): void {
  if (override !== null && !isTestAdaptersEnabled()) {
    throw new Error('Pinecone RU config overrides cannot be registered outside test mode.');
  }
  globalThis.__introspectPineconeRuConfigOverride = override;
}

export function resolvePineconeRuConfig(
  override?: Partial<PineconeRuConfig>
): PineconeRuConfig {
  const envBudgetRaw = process.env.PINECONE_MONTHLY_RU_BUDGET;
  const envBudget =
    envBudgetRaw && Number.isFinite(Number(envBudgetRaw)) && Number(envBudgetRaw) > 0
      ? Number(envBudgetRaw)
      : undefined;

  const testOverride = isTestAdaptersEnabled()
    ? globalThis.__introspectPineconeRuConfigOverride ?? undefined
    : undefined;

  return {
    monthlyRuBudget:
      override?.monthlyRuBudget ??
      testOverride?.monthlyRuBudget ??
      envBudget ??
      PINECONE_RU_PRICING.monthlyRuBudget,
    alert70Ratio:
      override?.alert70Ratio ?? testOverride?.alert70Ratio ?? PINECONE_RU_PRICING.alert70Ratio,
    alert90Ratio:
      override?.alert90Ratio ?? testOverride?.alert90Ratio ?? PINECONE_RU_PRICING.alert90Ratio,
    discretionaryCap95Ratio:
      override?.discretionaryCap95Ratio ??
      testOverride?.discretionaryCap95Ratio ??
      PINECONE_RU_PRICING.discretionaryCap95Ratio,
    estimatedRuByOperation: {
      ...PINECONE_RU_PRICING.estimatedRuByOperation,
      ...(testOverride?.estimatedRuByOperation ?? {}),
      ...(override?.estimatedRuByOperation ?? {}),
    },
  };
}

function getUtcMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
}

function getUtcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
}

export interface PineconeRuUsageSummary {
  dailyRu: number;
  monthlyRu: number;
  monthlyRuBudget: number;
  monthlyUtilizationRatio: number;
  discretionaryCapActive: boolean;
}

export async function getPineconeRuUsageSummary(options?: {
  pool?: Pool;
  now?: Date;
  config?: Partial<PineconeRuConfig>;
}): Promise<PineconeRuUsageSummary> {
  const pool = options?.pool ?? (await getDbPool());
  const now = options?.now ?? getServerClock().now();
  const cfg = resolvePineconeRuConfig(options?.config);
  const utcDayStart = getUtcDayStart(now);
  const utcMonthStart = getUtcMonthStart(now);

  const res = await pool.query<{ daily_ru: string; monthly_ru: string }>(
    `SELECT
       COALESCE(SUM(CASE WHEN created_at >= $1 THEN ru_units ELSE 0 END), 0)::text AS daily_ru,
       COALESCE(SUM(ru_units), 0)::text AS monthly_ru
     FROM pinecone_ru_usage
     WHERE created_at >= $2
       AND created_at <= $3`,
    [utcDayStart, utcMonthStart, now]
  );

  const dailyRu = Number(res.rows[0]?.daily_ru ?? 0);
  const monthlyRu = Number(res.rows[0]?.monthly_ru ?? 0);
  const monthlyUtilizationRatio =
    cfg.monthlyRuBudget > 0 ? monthlyRu / cfg.monthlyRuBudget : 0;

  return {
    dailyRu,
    monthlyRu,
    monthlyRuBudget: cfg.monthlyRuBudget,
    monthlyUtilizationRatio,
    discretionaryCapActive: monthlyUtilizationRatio >= cfg.discretionaryCap95Ratio,
  };
}

export interface CheckPineconeRuBudgetResult {
  allowed: boolean;
  capped: boolean;
  degradationReason: 'pinecone_ru_capped' | null;
  degradationMessage: string | null;
  summary: PineconeRuUsageSummary;
  triggeredAlerts: OperationalAlertRecord[];
}

/**
 * Checks Pinecone monthly RU budget BEFORE an operation:
 * - Discretionary operations (`search_docs` with `discretionary: true`):
 *   capped cleanly at `>= 95%` (or when projected usage exceeds `95%`), firing `pinecone_ru_95_cap`
 *   and returning a structured `pinecone_ru_capped` degradation result so the Tutor uses
 *   already verified saved evidence and explicitly states fresh lookup is unavailable.
 * - Deterministic `preload` (`discretionary: false`): NEVER blocked by the 95% cap!
 */
export async function checkPineconeRuBudget(params: {
  operation: PineconeRuOperation;
  discretionary: boolean;
  estimatedRu?: number;
  pool?: Pool;
  now?: Date;
  config?: Partial<PineconeRuConfig>;
}): Promise<CheckPineconeRuBudgetResult> {
  const pool = params.pool ?? (await getDbPool());
  const now = params.now ?? getServerClock().now();
  const cfg = resolvePineconeRuConfig(params.config);

  const summary = await getPineconeRuUsageSummary({ pool, now, config: cfg });
  const estimatedRu = Math.max(
    0,
    params.estimatedRu ?? cfg.estimatedRuByOperation[params.operation] ?? 1
  );

  const projectedRatio =
    cfg.monthlyRuBudget > 0
      ? (summary.monthlyRu + estimatedRu) / cfg.monthlyRuBudget
      : 0;

  // Deterministic preloads & non-discretionary calls are NEVER blocked by the 95% discretionary cap
  if (!params.discretionary || params.operation === 'preload') {
    const alerts = await evaluatePineconeRuAlerts({
      usedRu: summary.monthlyRu,
      monthlyRuBudget: cfg.monthlyRuBudget,
      alert70Ratio: cfg.alert70Ratio,
      alert90Ratio: cfg.alert90Ratio,
      cap95Ratio: cfg.discretionaryCap95Ratio,
      now,
      pool,
    });
    return {
      allowed: true,
      capped: false,
      degradationReason: null,
      degradationMessage: null,
      summary,
      triggeredAlerts: alerts,
    };
  }

  // Discretionary search_docs capped at 95%
  if (
    summary.monthlyUtilizationRatio >= cfg.discretionaryCap95Ratio ||
    projectedRatio > cfg.discretionaryCap95Ratio
  ) {
    const alerts = await evaluatePineconeRuAlerts({
      usedRu: Math.max(summary.monthlyRu, cfg.monthlyRuBudget * cfg.discretionaryCap95Ratio),
      monthlyRuBudget: cfg.monthlyRuBudget,
      alert70Ratio: cfg.alert70Ratio,
      alert90Ratio: cfg.alert90Ratio,
      cap95Ratio: cfg.discretionaryCap95Ratio,
      now,
      pool,
    });
    return {
      allowed: false,
      capped: true,
      degradationReason: 'pinecone_ru_capped',
      degradationMessage:
        'Fresh official documentation search is temporarily paused because monthly retrieval capacity reached its 95% safety cap. Use already verified saved evidence and explicitly state when fresh lookup is unavailable.',
      summary: {
        ...summary,
        discretionaryCapActive: true,
      },
      triggeredAlerts: alerts,
    };
  }

  return {
    allowed: true,
    capped: false,
    degradationReason: null,
    degradationMessage: null,
    summary,
    triggeredAlerts: [],
  };
}

export interface RecordPineconeRuUsageResult {
  id: number;
  ruUnits: number;
  summary: PineconeRuUsageSummary;
  triggeredAlerts: OperationalAlertRecord[];
}

/**
 * Persists Pinecone RU consumption to `pinecone_ru_usage` and evaluates
 * `70%` (`pinecone_ru_70`), `90%` (`pinecone_ru_90`), and `95%` (`pinecone_ru_95_cap`) alerts.
 */
export async function recordPineconeRuUsage(params: {
  operation: PineconeRuOperation;
  discretionary: boolean;
  ruUnits?: number;
  learnerId?: string | null;
  pool?: Pool;
  now?: Date;
  config?: Partial<PineconeRuConfig>;
}): Promise<RecordPineconeRuUsageResult> {
  const pool = params.pool ?? (await getDbPool());
  const now = params.now ?? getServerClock().now();
  const cfg = resolvePineconeRuConfig(params.config);

  const ruUnits = Math.max(
    0,
    Number(
      (
        params.ruUnits ??
        cfg.estimatedRuByOperation[params.operation] ??
        1
      ).toFixed(4)
    )
  );

  const inserted = await pool.query<{ id: string | number }>(
    `INSERT INTO pinecone_ru_usage (operation, discretionary, ru_units, learner_id, created_at)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [params.operation, params.discretionary, ruUnits, params.learnerId ?? null, now]
  );

  const summary = await getPineconeRuUsageSummary({ pool, now, config: cfg });
  const triggeredAlerts = await evaluatePineconeRuAlerts({
    usedRu: summary.monthlyRu,
    monthlyRuBudget: cfg.monthlyRuBudget,
    alert70Ratio: cfg.alert70Ratio,
    alert90Ratio: cfg.alert90Ratio,
    cap95Ratio: cfg.discretionaryCap95Ratio,
    now,
    pool,
  });

  return {
    id: Number(inserted.rows[0].id),
    ruUnits,
    summary,
    triggeredAlerts,
  };
}
