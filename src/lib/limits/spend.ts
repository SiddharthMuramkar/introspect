import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { TUTOR_MAX_INPUT_TOKENS } from '@/lib/ai/turn-policy';
import type { ActiveAssessmentAttemptSummary } from '@/lib/assessments/types';
import {
  getActiveAssessmentAttemptInTx,
  runLazyAttemptExpiryHookInTx,
} from '@/lib/db/learner-lock';
import { TX_BEGIN_WITH_LOCAL_TIMEOUTS_SQL, getDbPool } from '@/lib/db/pool';
import {
  evaluateSpendThresholdAlerts,
  type OperationalAlertRecord,
} from '@/lib/telemetry/alerts';
import { getServerClock, isTestAdaptersEnabled } from '@/lib/testing/adapters';
import {
  messageReturnTimesMs,
  messagesAllowedAtMs,
  tokensAllowedAtMs,
  type LearnerCall,
} from './limit-times';
import { LITHOSAI_PRICING_BY_TIER, MICROUSD_PER_USD } from './pricing';
import {
  SPEND_RESERVATION_TURN_KEY_SQL,
  resolveTutorQuotaConfig,
  spendReservationTurnKeySql,
  type QuotaRejectionReason,
  type TutorQuotaConfig,
  type TutorQuotaMode,
} from './quotas';
import type { TutorUsage } from './tutor-usage';

export { SPEND_RESERVATION_TURN_KEY_SQL, spendReservationTurnKeySql };

/**
 * Shared SQL expressions for crash recovery after `inFlightLeaseMs` (#146):
 * an unclosed `'reserved'` row older than `leaseCutoff` is treated as closed and booked
 * at its turn's input estimate + saved text token estimate, at the regular prices of its tier.
 *
 * The row does not name its tier. It is Ultra when it reserved more than Base could cost for its
 * output tokens. A chat turn raised to a new view on Ultra is then booked at Ultra prices
 * throughout, which is never too little.
 */
const CRASHED_COMPLETION_TOKENS_SQL = `COALESCE(
  t.estimated_completion_tokens,
  CEIL(octet_length(COALESCE(t.partial_assistant_text, '')) / 4.0)::int,
  0
)`;

const { base: BASE_PRICE, ultra: ULTRA_PRICE } = LITHOSAI_PRICING_BY_TIER;
const RESERVED_ON_ULTRA_SQL = `(
  s.reserved_cost_microusd >
  (${TUTOR_MAX_INPUT_TOKENS}::bigint * ${BASE_PRICE.inputMicrousdPer1M} +
   s.reserved_completion_tokens::bigint * ${BASE_PRICE.completionMicrousdPer1M} +
   ${MICROUSD_PER_USD - 1}) / ${MICROUSD_PER_USD}
)`;

const CRASHED_COST_MICROUSD_SQL = `((
  COALESCE(t.estimated_input_tokens, 0)::bigint *
    CASE WHEN ${RESERVED_ON_ULTRA_SQL}
      THEN ${ULTRA_PRICE.inputMicrousdPer1M} ELSE ${BASE_PRICE.inputMicrousdPer1M} END +
  (${CRASHED_COMPLETION_TOKENS_SQL})::bigint *
    CASE WHEN ${RESERVED_ON_ULTRA_SQL}
      THEN ${ULTRA_PRICE.completionMicrousdPer1M} ELSE ${BASE_PRICE.completionMicrousdPer1M} END +
  ${MICROUSD_PER_USD - 1}
) / ${MICROUSD_PER_USD})::bigint`;

function aggregateSpendSelectSql(dayStartParam: string, leaseCutoffParam: string): string {
  const effectiveCost = `CASE
    WHEN s.status = 'reserved' AND s.created_at <= ${leaseCutoffParam} THEN ${CRASHED_COST_MICROUSD_SQL}
    ELSE COALESCE(s.actual_cost_microusd, s.reserved_cost_microusd)
  END`;
  return `COALESCE(
    SUM(
      CASE
        WHEN s.created_at >= ${dayStartParam} AND s.is_guest = TRUE THEN ${effectiveCost}
        ELSE 0
      END
    ),
    0
  )::text AS guest_daily_microusd,
  COALESCE(
    SUM(
      CASE
        WHEN s.created_at >= ${dayStartParam} THEN ${effectiveCost}
        ELSE 0
      END
    ),
    0
  )::text AS daily_microusd,
  COALESCE(
    SUM(${effectiveCost}),
    0
  )::text AS monthly_microusd`;
}

function hasCustomTestClock(): boolean {
  if (!isTestAdaptersEnabled()) return false;
  const g = globalThis as { __introspectTestAdapters?: { clock?: unknown } };
  return Boolean(g.__introspectTestAdapters?.clock);
}

export type SpendReservationStatus =
  | 'reserved'
  | 'settled'
  | 'ceiling_retained'
  | 'released';

export interface SpendReservationRecord {
  id: string;
  learnerId: string | null;
  sessionId: string | null;
  turnId: string | null;
  logicalTurnId: string;
  mode: TutorQuotaMode;
  isGuest: boolean;
  attemptNumber: number;
  reservedCompletionTokens: number;
  actualCompletionTokens: number | null;
  reservedCostMicrousd: number;
  actualCostMicrousd: number | null;
  status: SpendReservationStatus;
  createdAt: string;
  settledAt: string | null;
}

export interface QuotaUsageSnapshot {
  learnerInFlightCount: number;
  learnerStartsInMinute: number;
  learnerLogicalTurnsIn24h: number;
  learnerCompletionTokensIn24h: number;
  guestLifetimeMessages?: number;
  guestAggregateDailyMicrousd?: number;
  aggregateDailyMicrousd: number;
  aggregateMonthlyMicrousd: number;
}

export type ReserveTutorAttemptBudgetResult =
  | {
      allowed: true;
      reservation: SpendReservationRecord;
      snapshot: QuotaUsageSnapshot;
      triggeredAlerts: OperationalAlertRecord[];
    }
  | {
      allowed: false;
      reason: QuotaRejectionReason;
      retryAfterSeconds: number;
      /** For a limit: the time at which sending the same message works. */
      retryAt?: string;
      snapshot: QuotaUsageSnapshot;
      message: string;
      activeAttempt?: ActiveAssessmentAttemptSummary;
    };

interface RawSpendReservationRow {
  id: string;
  learner_id: string | null;
  session_id: string | null;
  turn_id: string | null;
  logical_turn_id: string | null;
  mode: TutorQuotaMode;
  is_guest?: boolean;
  attempt_number: number;
  reserved_completion_tokens: number;
  actual_completion_tokens: number | null;
  reserved_cost_microusd: string | number;
  actual_cost_microusd: string | number | null;
  status: SpendReservationStatus;
  created_at: Date | string;
  settled_at: Date | string | null;
}

function toIso(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : String(val);
}

function mapReservationRow(row: RawSpendReservationRow): SpendReservationRecord {
  return {
    id: row.id,
    learnerId: row.learner_id,
    sessionId: row.session_id,
    turnId: row.turn_id,
    logicalTurnId: row.logical_turn_id ?? row.id,
    mode: row.mode,
    isGuest: Boolean(row.is_guest),
    attemptNumber: Number(row.attempt_number),
    reservedCompletionTokens: Number(row.reserved_completion_tokens),
    actualCompletionTokens:
      row.actual_completion_tokens === null ? null : Number(row.actual_completion_tokens),
    reservedCostMicrousd: Number(row.reserved_cost_microusd),
    actualCostMicrousd:
      row.actual_cost_microusd === null ? null : Number(row.actual_cost_microusd),
    status: row.status,
    createdAt: toIso(row.created_at) ?? new Date().toISOString(),
    settledAt: toIso(row.settled_at),
  };
}

function getUtcDayStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
}

function getNextUtcDayStart(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0)
  );
}

function getUtcMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
}

function getNextUtcMonthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0));
}

function computeWindowRetryAfterSeconds(
  oldestCreated: Date | string | null | undefined,
  windowMs: number,
  nowMs: number,
  fallbackSeconds: number
): number {
  if (!oldestCreated) return Math.max(1, fallbackSeconds);
  const oldestMs = new Date(oldestCreated).getTime();
  if (!Number.isFinite(oldestMs)) return Math.max(1, fallbackSeconds);
  const remainingMs = oldestMs + windowMs - nowMs;
  return Math.max(1, Math.ceil(remainingMs / 1000));
}

/** The Learner's provider calls after `since`, counted as `reserveTutorAttemptBudget` counts them. */
async function loadLearnerCalls(
  db: Pool | PoolClient,
  params: { learnerId: string; since: Date; until: Date | null; leaseCutoff: Date }
): Promise<LearnerCall[]> {
  const res = await db.query<{
    turn_key: string;
    created_at: Date | string;
    eff_tokens: string | number;
  }>(
    `SELECT s.turn_key,
            s.created_at,
            CASE
              WHEN s.status = 'reserved' AND s.created_at <= $4 THEN ${CRASHED_COMPLETION_TOKENS_SQL}
              ELSE COALESCE(s.actual_completion_tokens, s.reserved_completion_tokens)
            END AS eff_tokens
       FROM (
         SELECT *, ${SPEND_RESERVATION_TURN_KEY_SQL} AS turn_key
           FROM spend_reservations
          WHERE learner_id = $1
            AND status IN ('reserved', 'settled', 'ceiling_retained')
            AND created_at > $2
            AND ($3::timestamptz IS NULL OR created_at <= $3)
       ) s
       LEFT JOIN turns t ON t.id = s.turn_id`,
    [params.learnerId, params.since, params.until, params.leaseCutoff]
  );
  return res.rows.map((row) => ({
    turnKey: row.turn_key,
    createdAtMs: new Date(row.created_at).getTime(),
    completionTokens: Number(row.eff_tokens),
  }));
}

/** The count a signed-in Learner sees: the same messages that `reserveTutorAttemptBudget` counts. */
export async function getLearnerTutorUsage(
  learnerId: string,
  options: { pool?: Pool } = {}
): Promise<TutorUsage> {
  const cfg = resolveTutorQuotaConfig();
  const now = getServerClock().now();
  const nowMs = now.getTime();
  const calls = await loadLearnerCalls(options.pool ?? (await getDbPool()), {
    learnerId,
    since: new Date(nowMs - cfg.rolling24hWindowMs),
    until: hasCustomTestClock() ? now : null,
    leaseCutoff: new Date(nowMs - cfg.inFlightLeaseMs),
  });
  const returnTimes = messageReturnTimesMs(calls, cfg.rolling24hWindowMs);
  return {
    used: returnTimes.length,
    limit: cfg.maxLogicalTurnsPer24h,
    nextChangeInSeconds:
      returnTimes.length > 0 ? Math.max(1, Math.ceil((returnTimes[0] - nowMs) / 1000)) : null,
  };
}

async function acquireDeadlockFreeSpendLocks(
  client: PoolClient,
  learnerId: string
): Promise<{ exists: boolean; isGuest: boolean }> {
  // LOCK ORDER INVARIANT (strictly acyclic across the entire app):
  // 1. Lock learner row first (compatible with learner-lock.ts `learners FOR UPDATE`)
  const learnerRes = await client.query<{ id: string; is_guest: boolean }>(
    `SELECT id, is_guest FROM learners WHERE id = $1 FOR UPDATE`,
    [learnerId]
  );
  if (learnerRes.rows.length === 0) {
    return { exists: false, isGuest: false };
  }

  // 2. Lock global single-row spend mutex second for zero-overshoot aggregate caps.
  // Fast path: select FOR UPDATE directly; only seed row id=1 if missing (cold DB).
  const lockRes = await client.query<{ id: number }>(
    `SELECT id FROM spend_ledger_locks WHERE id = 1 FOR UPDATE`
  );
  if (lockRes.rows.length === 0) {
    await client.query(
      `INSERT INTO spend_ledger_locks (id) VALUES (1) ON CONFLICT (id) DO NOTHING`
    );
    await client.query(`SELECT id FROM spend_ledger_locks WHERE id = 1 FOR UPDATE`);
  }
  return { exists: true, isGuest: Boolean(learnerRes.rows[0].is_guest) };
}

export interface ReserveTutorAttemptBudgetParams {
  learnerId: string;
  mode: TutorQuotaMode;
  sessionId?: string | null;
  turnId?: string | null;
  /** When provided alongside `turnId`, asserts the turn is still running at this exact generation inside the lock. */
  expectedTurnGeneration?: number;
  logicalTurnId?: string | null;
  attemptNumber?: number;
  /**
   * True ONLY for server-initiated pre-output retries inside the same turn
   * (called from `reserveRetryBudget`). Defaults to `false` so initial requests
   * never exclude a client-supplied `logicalTurnId` from turn/guest counts.
   */
  isRetryAttempt?: boolean;
  /** Optional reservation from attempt #1 to atomically settle/release before reserving a retry. */
  releasePreviousReservationId?: string | null;
  previousReservationOutcome?: 'released' | 'ceiling_retained';
  reservedCompletionTokens?: number;
  reservedCostMicrousd?: number;
  config?: Partial<TutorQuotaConfig>;
  now?: Date;
  pool?: Pool;
}

/**
 * Atomically enforces all per-learner rolling quotas and aggregate daily/monthly cash caps
 * inside a serialized Postgres transaction (`learners FOR UPDATE` -> `spend_ledger_locks FOR UPDATE`),
 * inserting a `'reserved'` `spend_reservations` row BEFORE any provider attempt (including retries).
 *
 * Guarantees ZERO overshoot under concurrent parallel requests and NEVER downgrades Base `max`.
 */
export async function reserveTutorAttemptBudget(
  params: ReserveTutorAttemptBudgetParams
): Promise<ReserveTutorAttemptBudgetResult> {
  const cfg = resolveTutorQuotaConfig(params.config);
  const useDbClock = params.now === undefined && !hasCustomTestClock();
  const applyUpperBoundCutoff = !useDbClock;
  let now = params.now ?? getServerClock().now();
  let nowMs = now.getTime();
  const pool = params.pool ?? (await getDbPool());

  const reservationId = `sres_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const logicalTurnId =
    params.logicalTurnId && params.logicalTurnId.trim().length > 0
      ? params.logicalTurnId.trim()
      : `lt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const rawAttempt = params.attemptNumber ?? 1;
  const attemptNumber = Number.isFinite(rawAttempt) ? Math.max(1, Math.floor(rawAttempt)) : 1;
  const isRetryAttempt = params.isRetryAttempt === true;
  const rawTokens = params.reservedCompletionTokens ?? cfg.reservedCompletionTokensPerAttempt;
  if (!Number.isFinite(rawTokens) || rawTokens < 0) {
    throw new Error(`Invalid reservedCompletionTokens: ${String(rawTokens)}`);
  }
  const reservedCompletionTokens = Math.floor(rawTokens);
  const rawCost = params.reservedCostMicrousd ?? cfg.reservedCostMicrousdPerAttempt;
  if (!Number.isFinite(rawCost) || rawCost < 0) {
    throw new Error(`Invalid reservedCostMicrousd: ${String(rawCost)}`);
  }
  const reservedCostMicrousd = Math.floor(rawCost);

  const client = await pool.connect();
  let txResult:
    | {
        allowed: true;
        reservation: SpendReservationRecord;
        snapshot: QuotaUsageSnapshot;
      }
    | {
        allowed: false;
        reason: QuotaRejectionReason;
        retryAfterSeconds: number;
        retryAt?: string;
        snapshot: QuotaUsageSnapshot;
        message: string;
        activeAttempt?: ActiveAssessmentAttemptSummary;
      };

  try {
    await client.query(TX_BEGIN_WITH_LOCAL_TIMEOUTS_SQL);

    const learnerLock = await acquireDeadlockFreeSpendLocks(client, params.learnerId);
    if (!learnerLock.exists) {
      throw new Error(`Learner ${params.learnerId} not found`);
    }
    const isGuestLearner = learnerLock.isGuest;

    // Sample Postgres wall-clock AFTER acquiring `spend_ledger_locks FOR UPDATE` so
    // reservation timestamps are strictly monotonic in lock-acquisition order across containers
    // (never `SELECT now()`, which freezes at BEGIN before lock wait).
    if (useDbClock) {
      const clockRes = await client.query<{ now: Date | string }>(
        `SELECT clock_timestamp() AS now`
      );
      now = new Date(clockRes.rows[0].now);
      nowMs = now.getTime();
    }

    const leaseCutoff = new Date(nowMs - cfg.inFlightLeaseMs);
    const minuteCutoff = new Date(nowMs - cfg.startsWindowMs);
    const day24hCutoff = new Date(nowMs - cfg.rolling24hWindowMs);
    const utcDayStart = getUtcDayStart(now);
    const utcMonthStart = getUtcMonthStart(now);

    // If reserving a pre-output retry and caller passed the previous attempt's reservation,
    // settle/release it atomically inside this same transaction before checking in-flight & caps.
    if (params.releasePreviousReservationId) {
      if (params.previousReservationOutcome === 'ceiling_retained') {
        await client.query(
          `UPDATE spend_reservations
              SET status = 'ceiling_retained',
                  actual_completion_tokens = NULL,
                  actual_cost_microusd = NULL,
                  settled_at = $2
            WHERE id = $1
              AND learner_id = $3
              AND status = 'reserved'`,
          [params.releasePreviousReservationId, now, params.learnerId]
        );
      } else {
        await client.query(
          `UPDATE spend_reservations
              SET status = 'released',
                  actual_completion_tokens = 0,
                  actual_cost_microusd = 0,
                  settled_at = $2
            WHERE id = $1
              AND learner_id = $3
              AND status = 'reserved'`,
          [params.releasePreviousReservationId, now, params.learnerId]
        );
      }
    }

    // Collapse turn fencing, active assessment lock check, rolling quota, guest lifetime limit,
    // & aggregate cash-cap reads into ONE round trip inside the serialized lock.
    const quotaRes = await client.query<{
      target_turn_status: string | null;
      target_turn_generation: string | number | null;
      target_turn_lease_expires_at: Date | string | null;
      active_attempt_id: string | null;
      active_attempt_expires_at: Date | string | null;
      active_turns_cnt: number;
      active_turns_earliest_expiry: Date | string | null;
      active_resv_cnt: number;
      active_resv_earliest_created: Date | string | null;
      starts_min_cnt: number;
      starts_min_oldest: Date | string | null;
      turns_24h_cnt: number;
      turns_24h_oldest: Date | string | null;
      tokens_24h_used: string;
      tokens_24h_oldest: Date | string | null;
      guest_lifetime_turns_cnt: number;
      guest_daily_microusd: string;
      daily_microusd: string;
      monthly_microusd: string;
    }>(
      `WITH target_turn AS (
         SELECT status, generation, lease_expires_at
           FROM turns
          WHERE $3::text IS NOT NULL
            AND id = $3
            AND learner_id = $1
          LIMIT 1
       ),
       active_attempt AS (
         SELECT id, expires_at
           FROM attempts
          WHERE learner_id = $1
            AND status = 'in_progress'
          LIMIT 1
       ),
       active_turns AS (
         SELECT COUNT(*)::int AS cnt, MIN(lease_expires_at) AS earliest_expiry
           FROM turns
          WHERE learner_id = $1
            AND status = 'running'
            AND lease_expires_at > $2
            AND ($3::text IS NULL OR id <> $3)
            AND ($11::boolean = FALSE OR $4::text IS NULL OR logical_turn_id <> $4)
       ),
       active_resv AS (
         SELECT COUNT(*)::int AS cnt, MIN(s.created_at) AS earliest_created
           FROM spend_reservations s
          WHERE s.learner_id = $1
            AND s.status = 'reserved'
            AND s.created_at > $5
            AND ($12::boolean = FALSE OR s.created_at <= $2)
            AND NOT EXISTS (
              SELECT 1
                FROM turns t
               WHERE t.id = s.turn_id
                 AND t.status <> 'running'
            )
       ),
       learner_resv AS (
         SELECT
           s.id,
           s.turn_id,
           s.logical_turn_id,
           s.created_at,
           CASE
             WHEN s.status = 'reserved' AND s.created_at <= $5 THEN ${CRASHED_COMPLETION_TOKENS_SQL}
             ELSE COALESCE(s.actual_completion_tokens, s.reserved_completion_tokens)
           END AS eff_tokens,
           CASE
             WHEN s.status = 'reserved' AND s.created_at <= $5
               THEN COALESCE(t.has_visible_output, FALSE)
             ELSE COALESCE(s.counts_for_guest_limit, TRUE)
           END AS eff_counts_for_guest,
           ${spendReservationTurnKeySql('s')} AS turn_key
           FROM spend_reservations s
           LEFT JOIN turns t ON t.id = s.turn_id
          WHERE s.learner_id = $1
            AND s.status IN ('reserved', 'settled', 'ceiling_retained')
            AND ($12::boolean = FALSE OR s.created_at <= $2)
            AND (
              $10::boolean = TRUE
              OR s.created_at > LEAST($6::timestamptz, $7::timestamptz)
            )
       ),
       learner_window AS (
         SELECT
           COUNT(DISTINCT turn_key)
             FILTER (
               WHERE created_at > $6
                 AND (
                   $11::boolean = FALSE
                   OR CASE
                        WHEN $3::text IS NOT NULL THEN turn_id IS DISTINCT FROM $3
                        ELSE COALESCE(logical_turn_id, id) IS DISTINCT FROM $4
                      END
                 )
             )::int AS starts_min_cnt,
           MIN(created_at)
             FILTER (
               WHERE created_at > $6
                 AND (
                   $11::boolean = FALSE
                   OR CASE
                        WHEN $3::text IS NOT NULL THEN turn_id IS DISTINCT FROM $3
                        ELSE COALESCE(logical_turn_id, id) IS DISTINCT FROM $4
                      END
                 )
             ) AS starts_min_oldest,
           COUNT(DISTINCT turn_key)
             FILTER (
               WHERE created_at > $7
                 AND (
                   $11::boolean = FALSE
                   OR CASE
                        WHEN $3::text IS NOT NULL THEN turn_id IS DISTINCT FROM $3
                        ELSE COALESCE(logical_turn_id, id) IS DISTINCT FROM $4
                      END
                 )
             )::int AS turns_24h_cnt,
           MIN(created_at)
             FILTER (
               WHERE created_at > $7
                 AND (
                   $11::boolean = FALSE
                   OR CASE
                        WHEN $3::text IS NOT NULL THEN turn_id IS DISTINCT FROM $3
                        ELSE COALESCE(logical_turn_id, id) IS DISTINCT FROM $4
                      END
                 )
             ) AS turns_24h_oldest,
           COALESCE(
             SUM(eff_tokens)
               FILTER (WHERE created_at > $7),
             0
           )::text AS tokens_24h_used,
           MIN(created_at) FILTER (WHERE created_at > $7) AS tokens_24h_oldest
           FROM learner_resv
          WHERE created_at > LEAST($6::timestamptz, $7::timestamptz)
       ),
       guest_lifetime AS (
         SELECT
           COUNT(DISTINCT turn_key)
             FILTER (
               WHERE eff_counts_for_guest = TRUE
                 AND (
                   $11::boolean = FALSE
                   OR CASE
                        WHEN $3::text IS NOT NULL THEN turn_id IS DISTINCT FROM $3
                        ELSE COALESCE(logical_turn_id, id) IS DISTINCT FROM $4
                      END
                 )
             )::int AS total_turns_cnt
           FROM learner_resv
          WHERE $10::boolean = TRUE
       ),
       agg_spend AS (
         SELECT
           ${aggregateSpendSelectSql('$8', '$5')}
           FROM spend_reservations s
           LEFT JOIN turns t ON t.id = s.turn_id
          WHERE s.status IN ('reserved', 'settled', 'ceiling_retained')
            AND s.created_at >= $9
            AND ($12::boolean = FALSE OR s.created_at <= $2)
       )
       SELECT
         tt.status AS target_turn_status,
         tt.generation AS target_turn_generation,
         tt.lease_expires_at AS target_turn_lease_expires_at,
         aa.id AS active_attempt_id,
         aa.expires_at AS active_attempt_expires_at,
         at.cnt AS active_turns_cnt,
         at.earliest_expiry AS active_turns_earliest_expiry,
         ar.cnt AS active_resv_cnt,
         ar.earliest_created AS active_resv_earliest_created,
         lw.starts_min_cnt,
         lw.starts_min_oldest,
         lw.turns_24h_cnt,
         lw.turns_24h_oldest,
         lw.tokens_24h_used,
         lw.tokens_24h_oldest,
         gl.total_turns_cnt AS guest_lifetime_turns_cnt,
         ag.guest_daily_microusd,
         ag.daily_microusd,
         ag.monthly_microusd
         FROM active_turns at
         CROSS JOIN active_resv ar
         CROSS JOIN learner_window lw
         CROSS JOIN guest_lifetime gl
         CROSS JOIN agg_spend ag
         LEFT JOIN target_turn tt ON TRUE
         LEFT JOIN active_attempt aa ON TRUE`,
      [
        params.learnerId,
        now,
        params.turnId ?? null,
        logicalTurnId,
        leaseCutoff,
        minuteCutoff,
        day24hCutoff,
        utcDayStart,
        utcMonthStart,
        isGuestLearner,
        isRetryAttempt,
        applyUpperBoundCutoff,
      ]
    );

    const quotaRow = quotaRes.rows[0];
    const competingInFlight =
      Number(quotaRow?.active_turns_cnt ?? 0) + Number(quotaRow?.active_resv_cnt ?? 0);
    const learnerStartsInMinute = Number(quotaRow?.starts_min_cnt ?? 0);
    const learnerLogicalTurnsIn24h = Number(quotaRow?.turns_24h_cnt ?? 0);
    const learnerCompletionTokensIn24h = Number(quotaRow?.tokens_24h_used ?? 0);
    const guestLifetimeMessages = Number(quotaRow?.guest_lifetime_turns_cnt ?? 0);
    const guestAggregateDailyMicrousd = Number(quotaRow?.guest_daily_microusd ?? 0);
    const aggregateDailyMicrousd = Number(quotaRow?.daily_microusd ?? 0);
    const aggregateMonthlyMicrousd = Number(quotaRow?.monthly_microusd ?? 0);

    const baseSnapshot: QuotaUsageSnapshot = {
      learnerInFlightCount: competingInFlight,
      learnerStartsInMinute,
      learnerLogicalTurnsIn24h,
      learnerCompletionTokensIn24h,
      ...(isGuestLearner ? { guestLifetimeMessages } : {}),
      guestAggregateDailyMicrousd,
      aggregateDailyMicrousd,
      aggregateMonthlyMicrousd,
    };

    const reject = async (
      reason: QuotaRejectionReason,
      retryAfterSeconds: number,
      message: string,
      extra: { activeAttempt?: ActiveAssessmentAttemptSummary; retryAt?: string } = {}
    ) => {
      await client.query('ROLLBACK');
      return {
        allowed: false as const,
        reason,
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds)),
        snapshot: baseSnapshot,
        message,
        ...extra,
      };
    };

    // 1. Enforce unassisted assessment lock inside the learners FOR UPDATE transaction
    if (quotaRow?.active_attempt_id) {
      const expVal = quotaRow.active_attempt_expires_at;
      if (expVal && new Date(expVal).getTime() <= nowMs) {
        await runLazyAttemptExpiryHookInTx(client, params.learnerId, now);
      }
      const activeAttempt = await getActiveAssessmentAttemptInTx(client, params.learnerId, now);
      if (activeAttempt) {
        txResult = await reject(
          'ASSESSMENT_LOCK_ACTIVE',
          1,
          `${activeAttempt.title} is currently in progress.`,
          { activeAttempt }
        );
        return txResult;
      }
    }

    // 2. Enforce turn fencing (must still be running at expected generation with valid lease)
    if (params.turnId) {
      const turnStatus = quotaRow?.target_turn_status ?? null;
      const turnGen =
        quotaRow?.target_turn_generation !== null && quotaRow?.target_turn_generation !== undefined
          ? Number(quotaRow.target_turn_generation)
          : null;
      const turnLeaseExpMs = quotaRow?.target_turn_lease_expires_at
        ? new Date(quotaRow.target_turn_lease_expires_at).getTime()
        : null;
      const turnStillActive =
        turnStatus === 'running' &&
        (params.expectedTurnGeneration === undefined || turnGen === params.expectedTurnGeneration) &&
        turnLeaseExpMs !== null &&
        turnLeaseExpMs > nowMs;
      if (!turnStillActive) {
        txResult = await reject(
          'TURN_FENCED',
          1,
          'This Tutor turn was stopped, expired, or superseded before execution.'
        );
        return txResult;
      }
    }

    // Enforce caps in deterministic order
    if (competingInFlight >= cfg.maxInFlightPerLearner) {
      const turnExpiryMs = quotaRow?.active_turns_earliest_expiry
        ? new Date(quotaRow.active_turns_earliest_expiry).getTime() - nowMs
        : null;
      const resvRetrySec = computeWindowRetryAfterSeconds(
        quotaRow?.active_resv_earliest_created,
        cfg.inFlightLeaseMs,
        nowMs,
        10
      );
      const retrySec =
        turnExpiryMs !== null && Number.isFinite(turnExpiryMs)
          ? Math.max(1, Math.ceil(turnExpiryMs / 1000))
          : resvRetrySec;
      txResult = await reject(
        'IN_FLIGHT_TURN_EXCEEDED',
        retrySec,
        'A Tutor turn is already in progress. Wait for it to finish or stop it before starting another.'
      );
      return txResult;
    }

    if (isGuestLearner && guestLifetimeMessages >= cfg.guestMaxMessages) {
      txResult = await reject(
        'GUEST_MESSAGE_LIMIT_REACHED',
        1,
        `You've used all ${cfg.guestMaxMessages} free Tutor messages. Create a free account to keep asking the Tutor and save your progress.`
      );
      return txResult;
    }

    // A learner can be over several limits at once. Name the one that lasts longest, so that the
    // time in the notice is a time at which sending really works.
    const blocks: Array<{ reason: QuotaRejectionReason; allowedAtMs: number; message: string }> = [];
    const overStarts = learnerStartsInMinute >= cfg.maxStartsPerMinute;
    const overMessages = learnerLogicalTurnsIn24h >= cfg.maxLogicalTurnsPer24h;
    const overTokens =
      learnerCompletionTokensIn24h + reservedCompletionTokens > cfg.maxCompletionTokensPer24h;

    if (overStarts || overMessages || overTokens) {
      const calls = await loadLearnerCalls(client, {
        learnerId: params.learnerId,
        since: day24hCutoff,
        until: applyUpperBoundCutoff ? now : null,
        leaseCutoff,
      });
      if (overStarts) {
        blocks.push({
          reason: 'STARTS_PER_MINUTE_EXCEEDED',
          allowedAtMs: messagesAllowedAtMs(calls, {
            max: cfg.maxStartsPerMinute,
            windowMs: cfg.startsWindowMs,
            nowMs,
          }),
          message: `You've asked ${cfg.maxStartsPerMinute} times in one minute.`,
        });
      }
      if (overMessages) {
        blocks.push({
          reason: 'DAILY_LOGICAL_TURNS_EXCEEDED',
          allowedAtMs: messagesAllowedAtMs(calls, {
            max: cfg.maxLogicalTurnsPer24h,
            windowMs: cfg.rolling24hWindowMs,
            nowMs,
          }),
          message: `You've used today's ${cfg.maxLogicalTurnsPer24h} Tutor messages.`,
        });
      }
      if (overTokens) {
        blocks.push({
          reason: 'DAILY_COMPLETION_TOKENS_EXCEEDED',
          allowedAtMs: tokensAllowedAtMs(calls, {
            reserved: reservedCompletionTokens,
            max: cfg.maxCompletionTokensPer24h,
            windowMs: cfg.rolling24hWindowMs,
            nowMs,
          }),
          message: "You've had many long Tutor replies today.",
        });
      }
    }

    if (
      isGuestLearner &&
      guestAggregateDailyMicrousd + reservedCostMicrousd > cfg.guestAggregateDailyCapMicrousd
    ) {
      blocks.push({
        reason: 'GUEST_DAILY_SPEND_CAP_REACHED',
        allowedAtMs: getNextUtcDayStart(now).getTime(),
        message:
          'Guest Tutor capacity for today has been reached. Create a free account to continue with the Tutor, or keep working through the lesson and quiz.',
      });
    }

    if (aggregateDailyMicrousd + reservedCostMicrousd > cfg.aggregateDailyCapMicrousd) {
      blocks.push({
        reason: 'AGGREGATE_DAILY_SPEND_CAP_REACHED',
        allowedAtMs: getNextUtcDayStart(now).getTime(),
        message: "The Tutor has reached today's limit for everyone.",
      });
    }

    if (aggregateMonthlyMicrousd + reservedCostMicrousd > cfg.aggregateMonthlyCapMicrousd) {
      blocks.push({
        reason: 'AGGREGATE_MONTHLY_SPEND_CAP_REACHED',
        allowedAtMs: getNextUtcMonthStart(now).getTime(),
        message: "The Tutor has reached this month's limit for everyone.",
      });
    }

    if (blocks.length > 0) {
      const block = blocks.reduce((longest, b) =>
        b.allowedAtMs > longest.allowedAtMs ? b : longest
      );
      txResult = await reject(
        block.reason,
        (block.allowedAtMs - nowMs) / 1000,
        block.message,
        { retryAt: new Date(block.allowedAtMs).toISOString() }
      );
      return txResult;
    }

    // All quotas & aggregate spend caps satisfied — touch lock, reconcile expired/orphaned
    // reservations on terminal turns, and insert the new atomic reservation row in ONE round trip!
    const insertedRes = await client.query<RawSpendReservationRow>(
      `WITH touch_lock AS (
         UPDATE spend_ledger_locks SET updated_at = $10 WHERE id = 1
       ),
       reconcile_crashed AS (
         UPDATE spend_reservations s
            SET status = 'settled',
                actual_completion_tokens = ${CRASHED_COMPLETION_TOKENS_SQL},
                actual_cost_microusd = ${CRASHED_COST_MICROUSD_SQL},
                counts_for_guest_limit = COALESCE(t.has_visible_output, FALSE),
                settled_at = $10
           FROM turns t
          WHERE s.learner_id = $2
            AND s.status = 'reserved'
            AND s.turn_id = t.id
            AND s.created_at <= $12
       ),
       reconcile_orphans AS (
         UPDATE spend_reservations s
            SET status = CASE
                  WHEN t.estimated_input_tokens IS NOT NULL THEN 'settled'
                  ELSE 'ceiling_retained'
                END,
                actual_completion_tokens = CASE
                  WHEN t.estimated_input_tokens IS NOT NULL THEN ${CRASHED_COMPLETION_TOKENS_SQL}
                  ELSE NULL
                END,
                actual_cost_microusd = CASE
                  WHEN t.estimated_input_tokens IS NOT NULL THEN ${CRASHED_COST_MICROUSD_SQL}
                  ELSE NULL
                END,
                counts_for_guest_limit = CASE
                  WHEN t.estimated_input_tokens IS NOT NULL THEN COALESCE(t.has_visible_output, FALSE)
                  ELSE s.counts_for_guest_limit
                END,
                settled_at = $10
           FROM turns t
          WHERE s.learner_id = $2
            AND s.status = 'reserved'
            AND s.turn_id = t.id
            AND s.created_at > $12
            AND t.status = 'failed'
            AND t.finish_reason = 'lease_expired'
       )
       INSERT INTO spend_reservations (
         id,
         learner_id,
         session_id,
         turn_id,
         logical_turn_id,
         mode,
         is_guest,
         attempt_number,
         reserved_completion_tokens,
         actual_completion_tokens,
         reserved_cost_microusd,
         actual_cost_microusd,
         status,
         created_at,
         settled_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $11, $7, $8, NULL, $9, NULL, 'reserved', $10, NULL)
       RETURNING id, learner_id, session_id, turn_id, logical_turn_id, mode, is_guest, attempt_number,
                 reserved_completion_tokens, actual_completion_tokens, reserved_cost_microusd,
                 actual_cost_microusd, status, created_at, settled_at`,
      [
        reservationId,
        params.learnerId,
        params.sessionId ?? null,
        params.turnId ?? null,
        logicalTurnId,
        params.mode,
        attemptNumber,
        reservedCompletionTokens,
        reservedCostMicrousd,
        now,
        isGuestLearner,
        leaseCutoff,
      ]
    );

    await client.query('COMMIT');

    const reservation = mapReservationRow(insertedRes.rows[0]);
    txResult = {
      allowed: true,
      reservation,
      snapshot: {
        learnerInFlightCount: competingInFlight + 1,
        learnerStartsInMinute: learnerStartsInMinute + 1,
        learnerLogicalTurnsIn24h: learnerLogicalTurnsIn24h + 1,
        learnerCompletionTokensIn24h: learnerCompletionTokensIn24h + reservedCompletionTokens,
        ...(isGuestLearner ? { guestLifetimeMessages: guestLifetimeMessages + 1 } : {}),
        guestAggregateDailyMicrousd:
          guestAggregateDailyMicrousd + (isGuestLearner ? reservedCostMicrousd : 0),
        aggregateDailyMicrousd: aggregateDailyMicrousd + reservedCostMicrousd,
        aggregateMonthlyMicrousd: aggregateMonthlyMicrousd + reservedCostMicrousd,
      },
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // Evaluate 70%/90% spend alert thresholds outside the hot lock transaction
  let triggeredAlerts: OperationalAlertRecord[] = [];
  if (txResult.allowed) {
    try {
      triggeredAlerts = await evaluateSpendThresholdAlerts({
        dailyMicrousd: txResult.snapshot.aggregateDailyMicrousd,
        dailyCapMicrousd: cfg.aggregateDailyCapMicrousd,
        monthlyMicrousd: txResult.snapshot.aggregateMonthlyMicrousd,
        monthlyCapMicrousd: cfg.aggregateMonthlyCapMicrousd,
        alert70Ratio: cfg.spendAlert70Ratio,
        alert90Ratio: cfg.spendAlert90Ratio,
        now,
        pool,
      });
    } catch {
      // Never fail an admitted reservation due to an alert sink hiccup
    }
    return {
      ...txResult,
      triggeredAlerts,
    };
  }

  return txResult;
}

export interface RaiseTutorReservationParams {
  reservationId: string;
  learnerId: string;
  reservedCompletionTokens: number;
  reservedCostMicrousd: number;
  config?: Partial<TutorQuotaConfig>;
  now?: Date;
  pool?: Pool;
}

export type RaiseTutorReservationResult =
  | { allowed: true }
  | { allowed: false; reason: QuotaRejectionReason };

/**
 * Raises the open reservation of a running turn that becomes a costlier kind of turn, under the
 * same locks and token and money caps as `reserveTutorAttemptBudget`. The turn's own current amount
 * is replaced, not added to. A refusal leaves that amount in place, so the turn can go on as it was.
 */
export async function raiseTutorReservation(
  params: RaiseTutorReservationParams
): Promise<RaiseTutorReservationResult> {
  const cfg = resolveTutorQuotaConfig(params.config);
  const pool = params.pool ?? (await getDbPool());
  const useDbClock = params.now === undefined && !hasCustomTestClock();
  let now = params.now ?? getServerClock().now();
  let dailyMicrousd = 0;
  let monthlyMicrousd = 0;

  const client = await pool.connect();
  try {
    await client.query(TX_BEGIN_WITH_LOCAL_TIMEOUTS_SQL);
    const refuse = async (reason: QuotaRejectionReason) => {
      await client.query('ROLLBACK');
      return { allowed: false as const, reason };
    };

    const learnerLock = await acquireDeadlockFreeSpendLocks(client, params.learnerId);
    const ownRes = await client.query<{ tokens: number; cost: string; now: Date | string }>(
      `SELECT reserved_completion_tokens AS tokens,
              reserved_cost_microusd::text AS cost,
              clock_timestamp() AS now
         FROM spend_reservations
        WHERE id = $1 AND learner_id = $2 AND status = 'reserved'`,
      [params.reservationId, params.learnerId]
    );
    const own = ownRes.rows[0];
    if (!own) return await refuse('TURN_FENCED');
    if (useDbClock) now = new Date(own.now);

    const completionTokens = Math.max(own.tokens, Math.floor(params.reservedCompletionTokens));
    const costMicrousd = Math.max(Number(own.cost), Math.floor(params.reservedCostMicrousd));

    // Everything that counts against the caps except this turn's own reservation.
    const othersRes = await client.query<{
      learner_tokens: string;
      guest_daily: string;
      daily: string;
      monthly: string;
    }>(
      `WITH others AS (
         SELECT s.learner_id, s.is_guest, s.created_at,
                CASE
                  WHEN s.status = 'reserved' AND s.created_at <= $3 THEN ${CRASHED_COMPLETION_TOKENS_SQL}
                  ELSE COALESCE(s.actual_completion_tokens, s.reserved_completion_tokens)
                END AS tokens,
                CASE
                  WHEN s.status = 'reserved' AND s.created_at <= $3 THEN ${CRASHED_COST_MICROUSD_SQL}
                  ELSE COALESCE(s.actual_cost_microusd, s.reserved_cost_microusd)
                END AS cost
           FROM spend_reservations s
           LEFT JOIN turns t ON t.id = s.turn_id
          WHERE s.id <> $1
            AND s.status IN ('reserved', 'settled', 'ceiling_retained')
            AND s.created_at >= LEAST($4::timestamptz, $6::timestamptz)
            AND ($7::boolean = TRUE OR s.created_at <= $8)
       )
       SELECT
         COALESCE(SUM(tokens) FILTER (WHERE learner_id = $2 AND created_at > $4), 0)::text AS learner_tokens,
         COALESCE(SUM(cost) FILTER (WHERE is_guest AND created_at >= $5), 0)::text AS guest_daily,
         COALESCE(SUM(cost) FILTER (WHERE created_at >= $5), 0)::text AS daily,
         COALESCE(SUM(cost) FILTER (WHERE created_at >= $6), 0)::text AS monthly
         FROM others`,
      [
        params.reservationId,
        params.learnerId,
        new Date(now.getTime() - cfg.inFlightLeaseMs),
        new Date(now.getTime() - cfg.rolling24hWindowMs),
        getUtcDayStart(now),
        getUtcMonthStart(now),
        useDbClock,
        now,
      ]
    );
    const others = othersRes.rows[0];
    dailyMicrousd = Number(others.daily) + costMicrousd;
    monthlyMicrousd = Number(others.monthly) + costMicrousd;

    if (Number(others.learner_tokens) + completionTokens > cfg.maxCompletionTokensPer24h) {
      return await refuse('DAILY_COMPLETION_TOKENS_EXCEEDED');
    }
    if (
      learnerLock.isGuest &&
      Number(others.guest_daily) + costMicrousd > cfg.guestAggregateDailyCapMicrousd
    ) {
      return await refuse('GUEST_DAILY_SPEND_CAP_REACHED');
    }
    if (dailyMicrousd > cfg.aggregateDailyCapMicrousd) {
      return await refuse('AGGREGATE_DAILY_SPEND_CAP_REACHED');
    }
    if (monthlyMicrousd > cfg.aggregateMonthlyCapMicrousd) {
      return await refuse('AGGREGATE_MONTHLY_SPEND_CAP_REACHED');
    }

    // Settling doesn't take the locks above, so the turn may have closed in the meantime.
    const raised = await client.query(
      `UPDATE spend_reservations
          SET reserved_completion_tokens = $2, reserved_cost_microusd = $3
        WHERE id = $1 AND status = 'reserved'`,
      [params.reservationId, completionTokens, costMicrousd]
    );
    if (raised.rowCount === 0) return await refuse('TURN_FENCED');
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  // Settlement assumes the 70% and 90% alerts already saw the reserved amount.
  await evaluateSpendThresholdAlerts({
    dailyMicrousd,
    dailyCapMicrousd: cfg.aggregateDailyCapMicrousd,
    monthlyMicrousd,
    monthlyCapMicrousd: cfg.aggregateMonthlyCapMicrousd,
    alert70Ratio: cfg.spendAlert70Ratio,
    alert90Ratio: cfg.spendAlert90Ratio,
    now,
    pool,
  }).catch(() => {});
  return { allowed: true };
}

export type SettleSpendOutcome =
  | {
      status: 'settled';
      actualCompletionTokens: number;
      actualCostMicrousd: number;
      countsForGuestLimit?: boolean;
    }
  | {
      status: 'ceiling_retained';
      countsForGuestLimit?: boolean;
    }
  | {
      status: 'released';
    };

export interface SettleSpendReservationParams {
  reservationId: string;
  outcome: SettleSpendOutcome;
  /** Allow reconciling a previously `ceiling_retained` reservation once actual usage arrives. */
  allowReconcileRetained?: boolean;
  config?: Partial<TutorQuotaConfig>;
  now?: Date;
  pool?: Pool;
}

export interface SettleSpendReservationResult {
  updated: boolean;
  reservation: SpendReservationRecord | null;
  triggeredAlerts: OperationalAlertRecord[];
}

/**
 * Settles an active spend reservation:
 * - `'settled'`: records exact actual completion tokens & integer micro-USD cost (releasing excess ceiling)
 * - `'ceiling_retained'`: retains full worst-case ceiling when provider/stream dies with UNKNOWN usage
 * - `'released'`: releases reservation completely (0 tokens, 0 cost) when aborted BEFORE provider send
 */
export async function settleSpendReservation(
  params: SettleSpendReservationParams
): Promise<SettleSpendReservationResult> {
  const cfg = resolveTutorQuotaConfig(params.config);
  const applyUpperBoundCutoff = params.now !== undefined || hasCustomTestClock();
  const now = params.now ?? getServerClock().now();
  const pool = params.pool ?? (await getDbPool());

  const allowedPriorStatuses = params.allowReconcileRetained
    ? ['reserved', 'ceiling_retained']
    : ['reserved'];

  let res: { rows: RawSpendReservationRow[] };
  if (params.outcome.status === 'settled') {
    const actualTokens = Math.max(0, Math.floor(params.outcome.actualCompletionTokens));
    const actualCost = Math.max(0, Math.floor(params.outcome.actualCostMicrousd));
    const countsForGuest =
      params.outcome.countsForGuestLimit === undefined ? null : params.outcome.countsForGuestLimit;
    res = await pool.query<RawSpendReservationRow>(
      `UPDATE spend_reservations
          SET status = 'settled',
              actual_completion_tokens = $2,
              actual_cost_microusd = $3,
              counts_for_guest_limit = COALESCE($6::boolean, counts_for_guest_limit),
              settled_at = $4
        WHERE id = $1
          AND status = ANY($5::text[])
        RETURNING id, learner_id, session_id, turn_id, logical_turn_id, mode, is_guest, attempt_number,
                  reserved_completion_tokens, actual_completion_tokens, reserved_cost_microusd,
                  actual_cost_microusd, status, created_at, settled_at`,
      [params.reservationId, actualTokens, actualCost, now, allowedPriorStatuses, countsForGuest]
    );
  } else if (params.outcome.status === 'ceiling_retained') {
    const countsForGuest =
      params.outcome.countsForGuestLimit === undefined ? null : params.outcome.countsForGuestLimit;
    res = await pool.query<RawSpendReservationRow>(
      `UPDATE spend_reservations
          SET status = 'ceiling_retained',
              actual_completion_tokens = NULL,
              actual_cost_microusd = NULL,
              counts_for_guest_limit = COALESCE($4::boolean, counts_for_guest_limit),
              settled_at = $2
        WHERE id = $1
          AND status = ANY($3::text[])
        RETURNING id, learner_id, session_id, turn_id, logical_turn_id, mode, is_guest, attempt_number,
                  reserved_completion_tokens, actual_completion_tokens, reserved_cost_microusd,
                  actual_cost_microusd, status, created_at, settled_at`,
      [params.reservationId, now, allowedPriorStatuses, countsForGuest]
    );
  } else {
    res = await pool.query<RawSpendReservationRow>(
      `UPDATE spend_reservations
          SET status = 'released',
              actual_completion_tokens = 0,
              actual_cost_microusd = 0,
              counts_for_guest_limit = FALSE,
              settled_at = $2
        WHERE id = $1
          AND status = ANY($3::text[])
        RETURNING id, learner_id, session_id, turn_id, logical_turn_id, mode, is_guest, attempt_number,
                  reserved_completion_tokens, actual_completion_tokens, reserved_cost_microusd,
                  actual_cost_microusd, status, created_at, settled_at`,
      [params.reservationId, now, allowedPriorStatuses]
    );
  }

  if (res.rows.length === 0) {
    return { updated: false, reservation: null, triggeredAlerts: [] };
  }

  const reservation = mapReservationRow(res.rows[0]);
  let triggeredAlerts: OperationalAlertRecord[] = [];

  // Reservation time already evaluated 70%/90% spend alerts with full `reservedCostMicrousd`.
  // Skip the redundant monthly aggregate scan unless actual settled cost strictly exceeds reserved.
  const spendIncreasedOnSettle =
    params.outcome.status === 'settled' &&
    reservation.actualCostMicrousd !== null &&
    reservation.actualCostMicrousd > reservation.reservedCostMicrousd;

  if (spendIncreasedOnSettle) {
    try {
      const utcDayStart = getUtcDayStart(now);
      const utcMonthStart = getUtcMonthStart(now);
      const aggRes = await pool.query<{ daily_microusd: string; monthly_microusd: string }>(
        `SELECT
           COALESCE(
             SUM(
               CASE
                 WHEN created_at >= $1 THEN COALESCE(actual_cost_microusd, reserved_cost_microusd)
                 ELSE 0
               END
             ),
             0
           )::text AS daily_microusd,
           COALESCE(SUM(COALESCE(actual_cost_microusd, reserved_cost_microusd)), 0)::text AS monthly_microusd
         FROM spend_reservations
         WHERE status IN ('reserved', 'settled', 'ceiling_retained')
           AND created_at >= $2
           AND ($4::boolean = FALSE OR created_at <= $3)`,
        [utcDayStart, utcMonthStart, now, applyUpperBoundCutoff]
      );
      triggeredAlerts = await evaluateSpendThresholdAlerts({
        dailyMicrousd: Number(aggRes.rows[0]?.daily_microusd ?? 0),
        dailyCapMicrousd: cfg.aggregateDailyCapMicrousd,
        monthlyMicrousd: Number(aggRes.rows[0]?.monthly_microusd ?? 0),
        monthlyCapMicrousd: cfg.aggregateMonthlyCapMicrousd,
        alert70Ratio: cfg.spendAlert70Ratio,
        alert90Ratio: cfg.spendAlert90Ratio,
        now,
        pool,
      });
    } catch {
      // ignore non-fatal alert evaluation failure during settlement
    }
  }

  return { updated: true, reservation, triggeredAlerts };
}

/**
 * Convenience helper reconciling a `ceiling_retained` reservation once actual provider usage is verified.
 */
export async function reconcileRetainedSpendReservation(params: {
  reservationId: string;
  actualCompletionTokens: number;
  actualCostMicrousd: number;
  config?: Partial<TutorQuotaConfig>;
  now?: Date;
  pool?: Pool;
}): Promise<SettleSpendReservationResult> {
  return settleSpendReservation({
    reservationId: params.reservationId,
    outcome: {
      status: 'settled',
      actualCompletionTokens: params.actualCompletionTokens,
      actualCostMicrousd: params.actualCostMicrousd,
    },
    allowReconcileRetained: true,
    config: params.config,
    now: params.now,
    pool: params.pool,
  });
}

/**
 * Reads aggregate daily & monthly spend totals in integer micro-USD for inspection/testing.
 */
export async function getAggregateSpendSummary(options?: {
  pool?: Pool;
  now?: Date;
  config?: Partial<TutorQuotaConfig>;
}): Promise<{
  guestDailyMicrousd: number;
  guestDailyCapMicrousd: number;
  dailyMicrousd: number;
  monthlyMicrousd: number;
  dailyCapMicrousd: number;
  monthlyCapMicrousd: number;
  dailyUtilizationRatio: number;
  monthlyUtilizationRatio: number;
}> {
  const pool = options?.pool ?? (await getDbPool());
  const applyUpperBoundCutoff = options?.now !== undefined || hasCustomTestClock();
  const now = options?.now ?? getServerClock().now();
  const cfg = resolveTutorQuotaConfig(options?.config);
  const utcDayStart = getUtcDayStart(now);
  const utcMonthStart = getUtcMonthStart(now);
  const leaseCutoff = new Date(now.getTime() - cfg.inFlightLeaseMs);

  const res = await pool.query<{
    guest_daily_microusd: string;
    daily_microusd: string;
    monthly_microusd: string;
  }>(
    `SELECT
       ${aggregateSpendSelectSql('$1', '$5')}
     FROM spend_reservations s
     LEFT JOIN turns t ON t.id = s.turn_id
     WHERE s.status IN ('reserved', 'settled', 'ceiling_retained')
       AND s.created_at >= $2
       AND ($4::boolean = FALSE OR s.created_at <= $3)`,
    [utcDayStart, utcMonthStart, now, applyUpperBoundCutoff, leaseCutoff]
  );

  const guestDailyMicrousd = Number(res.rows[0]?.guest_daily_microusd ?? 0);
  const dailyMicrousd = Number(res.rows[0]?.daily_microusd ?? 0);
  const monthlyMicrousd = Number(res.rows[0]?.monthly_microusd ?? 0);
  return {
    guestDailyMicrousd,
    guestDailyCapMicrousd: cfg.guestAggregateDailyCapMicrousd,
    dailyMicrousd,
    monthlyMicrousd,
    dailyCapMicrousd: cfg.aggregateDailyCapMicrousd,
    monthlyCapMicrousd: cfg.aggregateMonthlyCapMicrousd,
    dailyUtilizationRatio:
      cfg.aggregateDailyCapMicrousd > 0 ? dailyMicrousd / cfg.aggregateDailyCapMicrousd : 0,
    monthlyUtilizationRatio:
      cfg.aggregateMonthlyCapMicrousd > 0 ? monthlyMicrousd / cfg.aggregateMonthlyCapMicrousd : 0,
  };
}
