import type { Pool } from 'pg';
import { getDbPool } from '@/lib/db/pool';
import { getServerClock } from '@/lib/testing/adapters';
import {
  sanitizeOperationalTelemetryInput,
  type OperationalTelemetryInput,
} from './redaction';

export interface OperationalTelemetryRow {
  id: number;
  requestId: string;
  traceId: string;
  pseudonymousLearnerId: string;
  mode: string;
  provider: string;
  providerStatus: string;
  httpStatus: number | null;
  ttftMs: number | null;
  latencyMs: number;
  inputTokens: number | null;
  completionTokens: number | null;
  cachedTokens: number | null;
  costMicrousd: number | null;
  redactedErrorClass: string | null;
  retryCount: number;
  lockOutcome: string | null;
  createdAt: string;
  expiresAt: string;
}

interface RawOperationalTelemetryRow {
  id: string | number;
  request_id: string;
  trace_id: string;
  pseudonymous_learner_id: string;
  mode: string;
  provider: string;
  provider_status: string;
  http_status: number | null;
  ttft_ms: number | null;
  latency_ms: number;
  input_tokens: number | null;
  completion_tokens: number | null;
  cached_tokens: number | null;
  cost_microusd: string | number | null;
  redacted_error_class: string | null;
  retry_count: number;
  lock_outcome: string | null;
  created_at: Date | string;
  expires_at: Date | string;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : String(val);
}

function mapTelemetryRow(row: RawOperationalTelemetryRow): OperationalTelemetryRow {
  return {
    id: Number(row.id),
    requestId: row.request_id,
    traceId: row.trace_id,
    pseudonymousLearnerId: row.pseudonymous_learner_id,
    mode: row.mode,
    provider: row.provider,
    providerStatus: row.provider_status,
    httpStatus: row.http_status === null ? null : Number(row.http_status),
    ttftMs: row.ttft_ms === null ? null : Number(row.ttft_ms),
    latencyMs: Number(row.latency_ms),
    inputTokens: row.input_tokens === null ? null : Number(row.input_tokens),
    completionTokens: row.completion_tokens === null ? null : Number(row.completion_tokens),
    cachedTokens: row.cached_tokens === null ? null : Number(row.cached_tokens),
    costMicrousd: row.cost_microusd === null ? null : Number(row.cost_microusd),
    redactedErrorClass: row.redacted_error_class,
    retryCount: Number(row.retry_count),
    lockOutcome: row.lock_outcome,
    createdAt: toIso(row.created_at),
    expiresAt: toIso(row.expires_at),
  };
}

/**
 * Persists a strictly redacted 30-day operational telemetry row.
 * All forbidden fields (prompts, raw reasoning, tool payloads, credentials, answer keys,
 * rationales, PII) are stripped/rejected prior to insertion.
 */
export async function recordOperationalTelemetry(
  input: OperationalTelemetryInput,
  options?: {
    pool?: Pool;
    now?: Date;
    pseudonymSalt?: string;
    strictRejectForbiddenKeys?: boolean;
  }
): Promise<OperationalTelemetryRow> {
  const now = options?.now ?? getServerClock().now();
  const sanitized = sanitizeOperationalTelemetryInput(input, {
    now,
    pseudonymSalt: options?.pseudonymSalt,
    strictRejectForbiddenKeys: options?.strictRejectForbiddenKeys,
  });

  const pool = options?.pool ?? (await getDbPool());
  const res = await pool.query<RawOperationalTelemetryRow>(
    `INSERT INTO operational_telemetry (
       request_id,
       trace_id,
       pseudonymous_learner_id,
       mode,
       provider,
       provider_status,
       http_status,
       ttft_ms,
       latency_ms,
       input_tokens,
       completion_tokens,
       cached_tokens,
       cost_microusd,
       redacted_error_class,
       retry_count,
       lock_outcome,
       created_at,
       expires_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
     RETURNING id, request_id, trace_id, pseudonymous_learner_id, mode, provider,
               provider_status, http_status, ttft_ms, latency_ms, input_tokens, completion_tokens,
               cached_tokens, cost_microusd, redacted_error_class, retry_count,
               lock_outcome, created_at, expires_at`,
    [
      sanitized.requestId,
      sanitized.traceId,
      sanitized.pseudonymousLearnerId,
      sanitized.mode,
      sanitized.provider,
      sanitized.providerStatus,
      sanitized.httpStatus,
      sanitized.ttftMs,
      sanitized.latencyMs,
      sanitized.inputTokens,
      sanitized.completionTokens,
      sanitized.cachedTokens,
      sanitized.costMicrousd,
      sanitized.redactedErrorClass,
      sanitized.retryCount,
      sanitized.lockOutcome,
      sanitized.createdAt,
      sanitized.expiresAt,
    ]
  );

  return mapTelemetryRow(res.rows[0]);
}

/**
 * Prunes operational telemetry rows past their 30-day retention deadline (`expires_at <= now`).
 */
export async function pruneExpiredTelemetry(
  pool?: Pool,
  now: Date = getServerClock().now()
): Promise<{ deletedCount: number }> {
  const db = pool ?? (await getDbPool());
  const res = await db.query(
    `DELETE FROM operational_telemetry WHERE expires_at <= $1`,
    [now]
  );
  return { deletedCount: res.rowCount ?? 0 };
}

/**
 * Lists recent redacted operational telemetry rows (newest first).
 */
export async function listOperationalTelemetry(
  options?: {
    pool?: Pool;
    provider?: string;
    limit?: number;
  }
): Promise<OperationalTelemetryRow[]> {
  const db = options?.pool ?? (await getDbPool());
  const limit = Math.max(1, Math.min(500, options?.limit ?? 100));
  const res = options?.provider
    ? await db.query<RawOperationalTelemetryRow>(
        `SELECT id, request_id, trace_id, pseudonymous_learner_id, mode, provider,
                provider_status, http_status, ttft_ms, latency_ms, input_tokens, completion_tokens,
                cached_tokens, cost_microusd, redacted_error_class, retry_count,
                lock_outcome, created_at, expires_at
           FROM operational_telemetry
          WHERE provider = $1
          ORDER BY created_at DESC, id DESC
          LIMIT $2`,
        [options.provider, limit]
      )
    : await db.query<RawOperationalTelemetryRow>(
        `SELECT id, request_id, trace_id, pseudonymous_learner_id, mode, provider,
                provider_status, http_status, ttft_ms, latency_ms, input_tokens, completion_tokens,
                cached_tokens, cost_microusd, redacted_error_class, retry_count,
                lock_outcome, created_at, expires_at
           FROM operational_telemetry
          ORDER BY created_at DESC, id DESC
          LIMIT $1`,
        [limit]
      );
  return res.rows.map(mapTelemetryRow);
}
