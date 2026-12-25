import type { Pool } from 'pg';
import { TX_BEGIN_WITH_LOCAL_TIMEOUTS_SQL, getDbPool } from '@/lib/db/pool';
import { getServerClock } from '@/lib/testing/adapters';
import {
  assertTelemetryStrictlyRedacted,
  normalizeRedactedErrorClass,
  sanitizeAlertMetadata,
  scrubTelemetryString,
} from './redaction';

export type OperationalAlertKind =
  | 'spend_70'
  | 'spend_90'
  | 'pinecone_ru_70'
  | 'pinecone_ru_90'
  | 'pinecone_ru_95_cap'
  | 'tutor_failure_rate'
  | 'dependency_outage'
  | 'answer_disclosure';

export type OperationalAlertSeverity = 'warning' | 'critical';

export interface OperationalAlertRecord {
  id: number;
  alertKind: OperationalAlertKind;
  severity: OperationalAlertSeverity;
  scope: string;
  pausedTraffic: boolean;
  resolvedAt: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export type OperationalAlertSink = (
  alert: OperationalAlertRecord
) => void | Promise<void>;

interface RawAlertRow {
  id: string | number;
  alert_kind: OperationalAlertKind;
  severity: OperationalAlertSeverity;
  scope: string;
  paused_traffic: boolean;
  resolved_at: Date | string | null;
  metadata_json: Record<string, unknown> | string;
  created_at: Date | string;
}

declare global {
  var __introspectOperationalAlertSinks: Set<OperationalAlertSink> | undefined;
}

function getAlertSinks(): Set<OperationalAlertSink> {
  if (!globalThis.__introspectOperationalAlertSinks) {
    globalThis.__introspectOperationalAlertSinks = new Set();
  }
  return globalThis.__introspectOperationalAlertSinks;
}

/**
 * Registers an automated operational alert sink (webhook, pager, or test observer).
 * Returns an unsubscribe callback.
 */
export function registerAlertSink(sink: OperationalAlertSink): () => void {
  const sinks = getAlertSinks();
  sinks.add(sink);
  return () => {
    sinks.delete(sink);
  };
}

export function clearAlertSinks(): void {
  getAlertSinks().clear();
}

function toIso(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : String(val);
}

function mapAlertRow(row: RawAlertRow): OperationalAlertRecord {
  const rawMeta =
    typeof row.metadata_json === 'string'
      ? (JSON.parse(row.metadata_json) as Record<string, unknown>)
      : row.metadata_json ?? {};
  return {
    id: Number(row.id),
    alertKind: row.alert_kind,
    severity: row.severity,
    scope: row.scope,
    pausedTraffic: Boolean(row.paused_traffic),
    resolvedAt: toIso(row.resolved_at),
    metadata: rawMeta,
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
  };
}

function logOperationalAlert(alert: OperationalAlertRecord): void {
  const payload = JSON.stringify({
    event: 'operational_alert',
    id: alert.id,
    alertKind: alert.alertKind,
    severity: alert.severity,
    scope: alert.scope,
    pausedTraffic: alert.pausedTraffic,
    createdAt: alert.createdAt,
    metadata: alert.metadata,
  });
  if (alert.severity === 'critical') {
    console.error(payload);
  } else {
    console.warn(payload);
  }
}

async function notifySinks(alert: OperationalAlertRecord): Promise<void> {
  const sinks = [...getAlertSinks()];
  for (const sink of sinks) {
    try {
      await sink(alert);
    } catch (err) {
      console.error(
        '[telemetry/alerts] alert sink error:',
        normalizeRedactedErrorClass(err) ?? 'sink_error'
      );
    }
  }

  const webhookUrl = process.env.OPERATIONAL_ALERT_WEBHOOK_URL?.trim();
  if (webhookUrl) {
    try {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'operational_alert',
          alert,
        }),
        signal: AbortSignal.timeout(3_000),
      });
      try {
        if (!res.ok) {
          console.error(
            '[telemetry/alerts] alert webhook returned non-OK status:',
            res.status
          );
        }
      } finally {
        await res.body?.cancel().catch(() => {});
      }
    } catch (err) {
      console.error(
        '[telemetry/alerts] alert webhook delivery failed:',
        normalizeRedactedErrorClass(err) ?? 'webhook_error'
      );
    }
  }
}

export interface EmitOperationalAlertParams {
  alertKind: OperationalAlertKind;
  severity: OperationalAlertSeverity;
  scope: string;
  pausedTraffic?: boolean;
  metadata?: Record<string, unknown>;
  /** When false (default), skips emitting if an unresolved alert for the same (alertKind, scope) already exists. */
  allowDuplicate?: boolean;
  pool?: Pool;
  now?: Date;
}

/**
 * Persists a strictly redacted alert in `operational_alerts` and notifies registered sinks.
 */
export async function emitOperationalAlert(
  params: EmitOperationalAlertParams
): Promise<{ emitted: boolean; alert: OperationalAlertRecord }> {
  const pool = params.pool ?? (await getDbPool());
  const now = params.now ?? getServerClock().now();
  const safeScope = scrubTelemetryString(params.scope).trim().slice(0, 120) || 'global';
  const safeMetadata = sanitizeAlertMetadata(params.metadata);
  assertTelemetryStrictlyRedacted(safeMetadata, `alert:${params.alertKind}`);

  let emitted = true;
  let alertRow: RawAlertRow;

  if (!params.allowDuplicate) {
    // Atomically serialize dedup check + insert per (alertKind, scope) via transaction-scoped advisory lock
    const client = await pool.connect();
    try {
      await client.query(TX_BEGIN_WITH_LOCAL_TIMEOUTS_SQL);
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext('operational_alert'), hashtext($1 || ':' || $2))`,
        [params.alertKind, safeScope]
      );
      const existing = await client.query<RawAlertRow>(
        `SELECT id, alert_kind, severity, scope, paused_traffic, resolved_at, metadata_json, created_at
           FROM operational_alerts
          WHERE alert_kind = $1
            AND scope = $2
            AND resolved_at IS NULL
          ORDER BY created_at DESC, id DESC
          LIMIT 1`,
        [params.alertKind, safeScope]
      );
      if (existing.rows.length > 0) {
        await client.query('COMMIT');
        emitted = false;
        alertRow = existing.rows[0];
      } else {
        const inserted = await client.query<RawAlertRow>(
          `INSERT INTO operational_alerts (
             alert_kind,
             severity,
             scope,
             paused_traffic,
             resolved_at,
             metadata_json,
             created_at
           )
           VALUES ($1, $2, $3, $4, NULL, $5::jsonb, $6)
           RETURNING id, alert_kind, severity, scope, paused_traffic, resolved_at, metadata_json, created_at`,
          [
            params.alertKind,
            params.severity,
            safeScope,
            Boolean(params.pausedTraffic),
            JSON.stringify(safeMetadata),
            now,
          ]
        );
        await client.query('COMMIT');
        alertRow = inserted.rows[0];
      }
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  } else {
    const inserted = await pool.query<RawAlertRow>(
      `INSERT INTO operational_alerts (
         alert_kind,
         severity,
         scope,
         paused_traffic,
         resolved_at,
         metadata_json,
         created_at
       )
       VALUES ($1, $2, $3, $4, NULL, $5::jsonb, $6)
       RETURNING id, alert_kind, severity, scope, paused_traffic, resolved_at, metadata_json, created_at`,
      [
        params.alertKind,
        params.severity,
        safeScope,
        Boolean(params.pausedTraffic),
        JSON.stringify(safeMetadata),
        now,
      ]
    );
    alertRow = inserted.rows[0];
  }

  const alert = mapAlertRow(alertRow);
  if (!emitted) {
    return { emitted: false, alert };
  }

  logOperationalAlert(alert);
  await notifySinks(alert);
  return { emitted: true, alert };
}

function utcDayScope(now: Date): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `daily:${y}-${m}-${d}`;
}

function utcMonthScope(now: Date): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `monthly:${y}-${m}`;
}

/**
 * Evaluates 70% (`spend_70`) and 90% (`spend_90`) alert thresholds for both
 * daily ($10/day) and monthly ($200/month) aggregate spend caps.
 */
export async function evaluateSpendThresholdAlerts(params: {
  dailyMicrousd: number;
  dailyCapMicrousd: number;
  monthlyMicrousd: number;
  monthlyCapMicrousd: number;
  alert70Ratio?: number;
  alert90Ratio?: number;
  now?: Date;
  pool?: Pool;
}): Promise<OperationalAlertRecord[]> {
  const now = params.now ?? getServerClock().now();
  const ratio70 = params.alert70Ratio ?? 0.7;
  const ratio90 = params.alert90Ratio ?? 0.9;
  const triggered: OperationalAlertRecord[] = [];

  const windows: Array<{
    scope: string;
    period: 'daily' | 'monthly';
    usedMicrousd: number;
    capMicrousd: number;
  }> = [
    {
      scope: utcDayScope(now),
      period: 'daily',
      usedMicrousd: params.dailyMicrousd,
      capMicrousd: params.dailyCapMicrousd,
    },
    {
      scope: utcMonthScope(now),
      period: 'monthly',
      usedMicrousd: params.monthlyMicrousd,
      capMicrousd: params.monthlyCapMicrousd,
    },
  ];

  for (const w of windows) {
    if (w.capMicrousd <= 0) continue;
    const ratio = w.usedMicrousd / w.capMicrousd;
    const meta = {
      period: w.period,
      usedMicrousd: w.usedMicrousd,
      capMicrousd: w.capMicrousd,
      utilizationPercent: Number((ratio * 100).toFixed(2)),
    };
    if (ratio >= ratio70) {
      const res = await emitOperationalAlert({
        alertKind: 'spend_70',
        severity: 'warning',
        scope: w.scope,
        metadata: meta,
        now,
        pool: params.pool,
      });
      if (res.emitted) triggered.push(res.alert);
    }
    if (ratio >= ratio90) {
      const res = await emitOperationalAlert({
        alertKind: 'spend_90',
        severity: 'critical',
        scope: w.scope,
        metadata: meta,
        now,
        pool: params.pool,
      });
      if (res.emitted) triggered.push(res.alert);
    }
  }

  return triggered;
}

/**
 * Evaluates Pinecone RU monthly consumption against 70%, 90%, and 95% thresholds.
 */
export async function evaluatePineconeRuAlerts(params: {
  usedRu: number;
  monthlyRuBudget: number;
  alert70Ratio?: number;
  alert90Ratio?: number;
  cap95Ratio?: number;
  now?: Date;
  pool?: Pool;
}): Promise<OperationalAlertRecord[]> {
  if (params.monthlyRuBudget <= 0) return [];
  const now = params.now ?? getServerClock().now();
  const scope = utcMonthScope(now);
  const ratio = params.usedRu / params.monthlyRuBudget;
  const triggered: OperationalAlertRecord[] = [];
  const meta = {
    usedRu: Number(params.usedRu.toFixed(4)),
    monthlyRuBudget: params.monthlyRuBudget,
    utilizationPercent: Number((ratio * 100).toFixed(2)),
  };

  if (ratio >= (params.alert70Ratio ?? 0.7)) {
    const res = await emitOperationalAlert({
      alertKind: 'pinecone_ru_70',
      severity: 'warning',
      scope,
      metadata: meta,
      now,
      pool: params.pool,
    });
    if (res.emitted) triggered.push(res.alert);
  }
  if (ratio >= (params.alert90Ratio ?? 0.9)) {
    const res = await emitOperationalAlert({
      alertKind: 'pinecone_ru_90',
      severity: 'critical',
      scope,
      metadata: meta,
      now,
      pool: params.pool,
    });
    if (res.emitted) triggered.push(res.alert);
  }
  if (ratio >= (params.cap95Ratio ?? 0.95)) {
    const res = await emitOperationalAlert({
      alertKind: 'pinecone_ru_95_cap',
      severity: 'critical',
      scope,
      metadata: { ...meta, discretionarySearchCapped: true },
      now,
      pool: params.pool,
    });
    if (res.emitted) triggered.push(res.alert);
  }

  return triggered;
}

export const TUTOR_FAILURE_RATE_WINDOW_MS = 15 * 60 * 1000;
export const TUTOR_FAILURE_RATE_MIN_ATTEMPTS = 20;
export const TUTOR_FAILURE_RATE_THRESHOLD = 0.05;

export interface TutorFailureRateEvaluation {
  windowMinutes: number;
  totalAttempts: number;
  failedAttempts: number;
  failureRate: number;
  triggered: boolean;
  alert: OperationalAlertRecord | null;
}

/**
 * Fires `tutor_failure_rate` when Tutor failure rate is strictly `> 5%`
 * over a rolling 15-minute window with `>= 20` provider attempts.
 * Learner cancellations (`stopped`/`aborted`) and quota rejections do not count as provider failures.
 */
export async function evaluateTutorFailureRateAlert(options?: {
  pool?: Pool;
  now?: Date;
  windowMs?: number;
  minAttempts?: number;
  failureRateThreshold?: number;
  allowDuplicate?: boolean;
}): Promise<TutorFailureRateEvaluation> {
  const pool = options?.pool ?? (await getDbPool());
  const now = options?.now ?? getServerClock().now();
  const windowMs = options?.windowMs ?? TUTOR_FAILURE_RATE_WINDOW_MS;
  const minAttempts = options?.minAttempts ?? TUTOR_FAILURE_RATE_MIN_ATTEMPTS;
  const threshold = options?.failureRateThreshold ?? TUTOR_FAILURE_RATE_THRESHOLD;
  const windowStart = new Date(now.getTime() - windowMs);

  const res = await pool.query<{ total_attempts: string; failed_attempts: string }>(
    `SELECT
       COUNT(*)::text AS total_attempts,
       COUNT(*) FILTER (
         WHERE provider_status IN ('error', 'failed', 'timeout', 'unavailable', 'empty', 'incomplete_empty')
            OR (http_status IS NOT NULL AND (http_status >= 500 OR http_status = 429))
       )::text AS failed_attempts
     FROM operational_telemetry
     WHERE provider = 'lithosai'
       AND mode IN ('lesson', 'debrief', 'drill')
       AND provider_status NOT IN ('stopped', 'aborted', 'quota_rejected')
       AND created_at > $1
       AND created_at <= $2`,
    [windowStart, now]
  );

  const totalAttempts = Number(res.rows[0]?.total_attempts ?? 0);
  const failedAttempts = Number(res.rows[0]?.failed_attempts ?? 0);
  const failureRate = totalAttempts > 0 ? failedAttempts / totalAttempts : 0;

  let alert: OperationalAlertRecord | null = null;
  let triggered = false;

  if (totalAttempts >= minAttempts && failureRate > threshold) {
    const windowBucket = Math.floor(now.getTime() / windowMs);
    const emitted = await emitOperationalAlert({
      alertKind: 'tutor_failure_rate',
      severity: 'critical',
      scope: `tutor:15m:${windowBucket}`,
      allowDuplicate: options?.allowDuplicate,
      metadata: {
        windowMinutes: Math.round(windowMs / 60_000),
        totalAttempts,
        failedAttempts,
        failureRatePercent: Number((failureRate * 100).toFixed(2)),
        thresholdPercent: Number((threshold * 100).toFixed(2)),
      },
      now,
      pool,
    });
    triggered = true;
    alert = emitted.alert;
  }

  return {
    windowMinutes: Math.round(windowMs / 60_000),
    totalAttempts,
    failedAttempts,
    failureRate,
    triggered,
    alert,
  };
}

export const DEPENDENCY_OUTAGE_WINDOW_MS = 5 * 60 * 1000;
export const DEPENDENCY_OUTAGE_MIN_FAILURES = 3;

export interface DependencyOutageEvaluation {
  provider: string;
  outageFailuresInWindow: number;
  triggered: boolean;
  alert: OperationalAlertRecord | null;
}

/**
 * Fires `dependency_outage` when a dependency experiences repeated failures
 * (`>= 3` outage failures within a rolling window).
 */
export async function evaluateDependencyOutageAlert(params: {
  provider: 'lithosai' | 'pinecone' | 'neon' | 'workos' | string;
  pool?: Pool;
  now?: Date;
  windowMs?: number;
  minFailures?: number;
  allowDuplicate?: boolean;
}): Promise<DependencyOutageEvaluation> {
  const pool = params.pool ?? (await getDbPool());
  const now = params.now ?? getServerClock().now();
  const windowMs = params.windowMs ?? DEPENDENCY_OUTAGE_WINDOW_MS;
  const minFailures = params.minFailures ?? DEPENDENCY_OUTAGE_MIN_FAILURES;
  const windowStart = new Date(now.getTime() - windowMs);

  const res = await pool.query<{ failure_count: string }>(
    `SELECT COUNT(*)::text AS failure_count
       FROM operational_telemetry
      WHERE provider = $1
        AND (
          provider_status IN ('error', 'failed', 'timeout', 'unavailable', 'outage')
          OR (http_status IS NOT NULL AND (http_status >= 500 OR http_status = 429))
        )
        AND created_at > $2
        AND created_at <= $3`,
    [params.provider, windowStart, now]
  );

  const outageFailuresInWindow = Number(res.rows[0]?.failure_count ?? 0);
  let triggered = false;
  let alert: OperationalAlertRecord | null = null;

  if (outageFailuresInWindow >= minFailures) {
    const bucket = Math.floor(now.getTime() / windowMs);
    const emitted = await emitOperationalAlert({
      alertKind: 'dependency_outage',
      severity: 'critical',
      scope: `provider:${params.provider}:${bucket}`,
      allowDuplicate: params.allowDuplicate,
      metadata: {
        provider: params.provider,
        outageFailuresInWindow,
        windowSeconds: Math.round(windowMs / 1000),
      },
      now,
      pool,
    });
    triggered = true;
    alert = emitted.alert;
  }

  return {
    provider: params.provider,
    outageFailuresInWindow,
    triggered,
    alert,
  };
}

/**
 * Fires an immediate `answer_disclosure` critical alert and activates the circuit
 * breaker (`paused_traffic = true`), pausing affected traffic until verified recovery.
 */
export async function triggerAnswerDisclosureAlert(params: {
  scope?: string;
  surface?: string;
  requestId?: string | null;
  traceId?: string | null;
  detectedKeyPath?: string | null;
  pool?: Pool;
  now?: Date;
}): Promise<OperationalAlertRecord> {
  const scope = params.scope ?? 'tutor';
  const res = await emitOperationalAlert({
    alertKind: 'answer_disclosure',
    severity: 'critical',
    scope,
    pausedTraffic: true,
    allowDuplicate: true,
    metadata: {
      surface: params.surface ?? 'tutor_stream',
      requestId: params.requestId ?? null,
      traceId: params.traceId ?? null,
      detectedKeyPath: params.detectedKeyPath ?? null,
      circuitBreakerActivated: true,
    },
    pool: params.pool,
    now: params.now,
  });
  return res.alert;
}

/**
 * Checks whether confirmed answer disclosure has paused traffic for the given scope.
 */
export async function getActiveTrafficPause(
  pool?: Pool,
  scope = 'tutor'
): Promise<{ paused: boolean; alert: OperationalAlertRecord | null }> {
  const db = pool ?? (await getDbPool());
  const res = await db.query<RawAlertRow>(
    `SELECT id, alert_kind, severity, scope, paused_traffic, resolved_at, metadata_json, created_at
       FROM operational_alerts
      WHERE alert_kind = 'answer_disclosure'
        AND paused_traffic = TRUE
        AND resolved_at IS NULL
        AND scope IN ($1, 'global', 'all')
      ORDER BY created_at DESC, id DESC
      LIMIT 1`,
    [scope]
  );
  if (res.rows.length === 0) {
    return { paused: false, alert: null };
  }
  return { paused: true, alert: mapAlertRow(res.rows[0]) };
}

/**
 * Lifts an active `answer_disclosure` traffic pause ONLY after explicit verified recovery.
 */
export async function resolveAnswerDisclosureIncident(params: {
  alertId: number;
  verifiedBy: string;
  verificationNotes: string;
  pool?: Pool;
  now?: Date;
}): Promise<OperationalAlertRecord | null> {
  const verifiedBy = params.verifiedBy.trim();
  const verificationNotes = params.verificationNotes.trim();
  if (!verifiedBy) {
    throw new Error('verifiedBy is required to resolve an answer_disclosure incident');
  }
  if (verificationNotes.length < 5) {
    throw new Error(
      'verificationNotes (>= 5 chars) are required to verify recovery before unpausing traffic'
    );
  }

  const pool = params.pool ?? (await getDbPool());
  const now = params.now ?? getServerClock().now();
  const patchMeta = sanitizeAlertMetadata({
    verifiedBy,
    verificationNotes,
    verifiedAt: now.toISOString(),
  });

  const res = await pool.query<RawAlertRow>(
    `UPDATE operational_alerts
        SET paused_traffic = FALSE,
            resolved_at = $2,
            metadata_json = metadata_json || $3::jsonb
      WHERE id = $1
        AND alert_kind = 'answer_disclosure'
        AND resolved_at IS NULL
      RETURNING id, alert_kind, severity, scope, paused_traffic, resolved_at, metadata_json, created_at`,
    [params.alertId, now, JSON.stringify(patchMeta)]
  );

  if (res.rows.length === 0) {
    return null;
  }
  return mapAlertRow(res.rows[0]);
}

/**
 * Lists operational alerts (newest first) for auditing and tests.
 */
export async function listOperationalAlerts(options?: {
  pool?: Pool;
  alertKind?: OperationalAlertKind;
  onlyOpen?: boolean;
  limit?: number;
}): Promise<OperationalAlertRecord[]> {
  const pool = options?.pool ?? (await getDbPool());
  const limit = Math.max(1, Math.min(200, options?.limit ?? 100));
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (options?.alertKind) {
    params.push(options.alertKind);
    conditions.push(`alert_kind = $${params.length}`);
  }
  if (options?.onlyOpen) {
    conditions.push(`resolved_at IS NULL`);
  }
  params.push(limit);

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const res = await pool.query<RawAlertRow>(
    `SELECT id, alert_kind, severity, scope, paused_traffic, resolved_at, metadata_json, created_at
       FROM operational_alerts
       ${whereClause}
      ORDER BY created_at DESC, id DESC
      LIMIT $${params.length}`,
    params
  );
  return res.rows.map(mapAlertRow);
}
