import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { getDbPool } from '@/lib/db/pool';
import {
  evaluateSpendThresholdAlerts,
  type OperationalAlertRecord,
} from '@/lib/telemetry/alerts';
import { getServerClock } from '@/lib/testing/adapters';
import { TUTOR_FALLBACK_AVAILABILITY_GUIDANCE } from './degradation';
import {
  resolveTutorQuotaConfig,
  type QuotaRejectionReason,
  type TutorQuotaConfig,
  type TutorQuotaMode,
} from './quotas';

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
      snapshot: QuotaUsageSnapshot;
      message: string;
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
  const now = params.now ?? getServerClock().now();
  const nowMs = now.getTime();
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

  const leaseCutoff = new Date(nowMs - cfg.inFlightLeaseMs);
  const minuteCutoff = new Date(nowMs - cfg.startsWindowMs);
  const day24hCutoff = new Date(nowMs - cfg.rolling24hWindowMs);
  const utcDayStart = getUtcDayStart(now);
  const utcMonthStart = getUtcMonthStart(now);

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
        snapshot: QuotaUsageSnapshot;
        message: string;
      };

  try {
    await client.query('BEGIN');

    const learnerLock = await acquireDeadlockFreeSpendLocks(client, params.learnerId);
    if (!learnerLock.exists) {
      throw new Error(`Learner ${params.learnerId} not found`);
    }
    const isGuestLearner = learnerLock.isGuest;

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

    // Collapse all rolling quota, guest lifetime limit, & aggregate cash-cap reads into ONE round trip
    // inside the serialized lock (fresh post-lock READ COMMITTED snapshot).
    const quotaRes = await client.query<{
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
      `WITH active_turns AS (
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
            AND s.created_at <= $2
            AND NOT EXISTS (
              SELECT 1
                FROM turns t
               WHERE t.id = s.turn_id
                 AND t.learner_id = s.learner_id
                 AND t.session_id = s.session_id
                 AND t.logical_turn_id = s.logical_turn_id
                 AND t.status = 'stopped'
                 AND t.generation > 1
            )
       ),
       learner_resv AS (
         SELECT
           id,
           turn_id,
           logical_turn_id,
           created_at,
           COALESCE(actual_completion_tokens, reserved_completion_tokens) AS eff_tokens,
           CASE
             WHEN turn_id IS NOT NULL THEN 'turn:' || turn_id
             WHEN attempt_number = 1
               AND logical_turn_id IS NOT NULL
               AND ROW_NUMBER() OVER (
                     PARTITION BY logical_turn_id, attempt_number
                     ORDER BY created_at ASC, id ASC
                   ) > 1
               THEN 'dup:' || id
             ELSE 'lt:' || COALESCE(logical_turn_id, id)
           END AS turn_key
           FROM spend_reservations
          WHERE learner_id = $1
            AND status IN ('reserved', 'settled', 'ceiling_retained')
            AND created_at <= $2
            AND (
              $10::boolean = TRUE
              OR created_at > LEAST($6::timestamptz, $7::timestamptz)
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
               WHERE $11::boolean = FALSE
                 OR CASE
                      WHEN $3::text IS NOT NULL THEN turn_id IS DISTINCT FROM $3
                      ELSE COALESCE(logical_turn_id, id) IS DISTINCT FROM $4
                    END
             )::int AS total_turns_cnt
           FROM learner_resv
          WHERE $10::boolean = TRUE
       ),
       agg_spend AS (
         SELECT
           COALESCE(
             SUM(
               CASE
                 WHEN created_at >= $8 AND is_guest = TRUE
                   THEN COALESCE(actual_cost_microusd, reserved_cost_microusd)
                 ELSE 0
               END
             ),
             0
           )::text AS guest_daily_microusd,
           COALESCE(
             SUM(
               CASE
                 WHEN created_at >= $8 THEN COALESCE(actual_cost_microusd, reserved_cost_microusd)
                 ELSE 0
               END
             ),
             0
           )::text AS daily_microusd,
           COALESCE(SUM(COALESCE(actual_cost_microusd, reserved_cost_microusd)), 0)::text AS monthly_microusd
           FROM spend_reservations
          WHERE status IN ('reserved', 'settled', 'ceiling_retained')
            AND created_at >= $9
            AND created_at <= $2
       )
       SELECT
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
         FROM active_turns at, active_resv ar, learner_window lw, guest_lifetime gl, agg_spend ag`,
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
      message: string
    ) => {
      await client.query('ROLLBACK');
      return {
        allowed: false as const,
        reason,
        retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds)),
        snapshot: baseSnapshot,
        message,
      };
    };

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

    if (learnerStartsInMinute >= cfg.maxStartsPerMinute) {
      const retrySec = computeWindowRetryAfterSeconds(
        quotaRow?.starts_min_oldest,
        cfg.startsWindowMs,
        nowMs,
        60
      );
      txResult = await reject(
        'STARTS_PER_MINUTE_EXCEEDED',
        retrySec,
        `Tutor rate limit reached (${cfg.maxStartsPerMinute} starts per minute). Retry shortly.`
      );
      return txResult;
    }

    if (learnerLogicalTurnsIn24h >= cfg.maxLogicalTurnsPer24h) {
      const retrySec = computeWindowRetryAfterSeconds(
        quotaRow?.turns_24h_oldest,
        cfg.rolling24hWindowMs,
        nowMs,
        3600
      );
      txResult = await reject(
        'DAILY_LOGICAL_TURNS_EXCEEDED',
        retrySec,
        `Rolling 24-hour Tutor turn quota reached (${cfg.maxLogicalTurnsPer24h} turns).`
      );
      return txResult;
    }

    if (learnerCompletionTokensIn24h + reservedCompletionTokens > cfg.maxCompletionTokensPer24h) {
      const retrySec = computeWindowRetryAfterSeconds(
        quotaRow?.tokens_24h_oldest,
        cfg.rolling24hWindowMs,
        nowMs,
        3600
      );
      txResult = await reject(
        'DAILY_COMPLETION_TOKENS_EXCEEDED',
        retrySec,
        `Rolling 24-hour Tutor usage limit reached. ${TUTOR_FALLBACK_AVAILABILITY_GUIDANCE}`
      );
      return txResult;
    }

    if (
      isGuestLearner &&
      guestAggregateDailyMicrousd + reservedCostMicrousd > cfg.guestAggregateDailyCapMicrousd
    ) {
      const retrySec = Math.max(
        1,
        Math.ceil((getNextUtcDayStart(now).getTime() - nowMs) / 1000)
      );
      txResult = await reject(
        'GUEST_DAILY_SPEND_CAP_REACHED',
        retrySec,
        'Guest Tutor capacity for today has been reached. Create a free account to continue with the Tutor, or keep working through the lesson and quiz.'
      );
      return txResult;
    }

    if (aggregateDailyMicrousd + reservedCostMicrousd > cfg.aggregateDailyCapMicrousd) {
      const retrySec = Math.max(
        1,
        Math.ceil((getNextUtcDayStart(now).getTime() - nowMs) / 1000)
      );
      txResult = await reject(
        'AGGREGATE_DAILY_SPEND_CAP_REACHED',
        retrySec,
        `The platform daily Tutor budget has been reached. ${TUTOR_FALLBACK_AVAILABILITY_GUIDANCE}`
      );
      return txResult;
    }

    if (aggregateMonthlyMicrousd + reservedCostMicrousd > cfg.aggregateMonthlyCapMicrousd) {
      const retrySec = Math.max(
        1,
        Math.ceil((getNextUtcMonthStart(now).getTime() - nowMs) / 1000)
      );
      txResult = await reject(
        'AGGREGATE_MONTHLY_SPEND_CAP_REACHED',
        retrySec,
        `The platform monthly Tutor budget has been reached. ${TUTOR_FALLBACK_AVAILABILITY_GUIDANCE}`
      );
      return txResult;
    }

    // All quotas & aggregate spend caps satisfied — insert atomic reservation row & touch lock in ONE round trip!
    const insertedRes = await client.query<RawSpendReservationRow>(
      `WITH touch_lock AS (
         UPDATE spend_ledger_locks SET updated_at = $10 WHERE id = 1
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

export type SettleSpendOutcome =
  | {
      status: 'settled';
      actualCompletionTokens: number;
      actualCostMicrousd: number;
    }
  | {
      status: 'ceiling_retained';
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
  const now = params.now ?? getServerClock().now();
  const pool = params.pool ?? (await getDbPool());

  const allowedPriorStatuses = params.allowReconcileRetained
    ? ['reserved', 'ceiling_retained']
    : ['reserved'];

  let res: { rows: RawSpendReservationRow[] };
  if (params.outcome.status === 'settled') {
    const actualTokens = Math.max(0, Math.floor(params.outcome.actualCompletionTokens));
    const actualCost = Math.max(0, Math.floor(params.outcome.actualCostMicrousd));
    res = await pool.query<RawSpendReservationRow>(
      `UPDATE spend_reservations
          SET status = 'settled',
              actual_completion_tokens = $2,
              actual_cost_microusd = $3,
              settled_at = $4
        WHERE id = $1
          AND status = ANY($5::text[])
        RETURNING id, learner_id, session_id, turn_id, logical_turn_id, mode, attempt_number,
                  reserved_completion_tokens, actual_completion_tokens, reserved_cost_microusd,
                  actual_cost_microusd, status, created_at, settled_at`,
      [params.reservationId, actualTokens, actualCost, now, allowedPriorStatuses]
    );
  } else if (params.outcome.status === 'ceiling_retained') {
    res = await pool.query<RawSpendReservationRow>(
      `UPDATE spend_reservations
          SET status = 'ceiling_retained',
              actual_completion_tokens = NULL,
              actual_cost_microusd = NULL,
              settled_at = $2
        WHERE id = $1
          AND status = ANY($3::text[])
        RETURNING id, learner_id, session_id, turn_id, logical_turn_id, mode, attempt_number,
                  reserved_completion_tokens, actual_completion_tokens, reserved_cost_microusd,
                  actual_cost_microusd, status, created_at, settled_at`,
      [params.reservationId, now, allowedPriorStatuses]
    );
  } else {
    res = await pool.query<RawSpendReservationRow>(
      `UPDATE spend_reservations
          SET status = 'released',
              actual_completion_tokens = 0,
              actual_cost_microusd = 0,
              settled_at = $2
        WHERE id = $1
          AND status = ANY($3::text[])
        RETURNING id, learner_id, session_id, turn_id, logical_turn_id, mode, attempt_number,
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

  if (params.outcome.status !== 'released') {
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
           AND created_at <= $3`,
        [utcDayStart, utcMonthStart, now]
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
  const now = options?.now ?? getServerClock().now();
  const cfg = resolveTutorQuotaConfig(options?.config);
  const utcDayStart = getUtcDayStart(now);
  const utcMonthStart = getUtcMonthStart(now);

  const res = await pool.query<{
    guest_daily_microusd: string;
    daily_microusd: string;
    monthly_microusd: string;
  }>(
    `SELECT
       COALESCE(
         SUM(
           CASE
             WHEN created_at >= $1 AND is_guest = TRUE
               THEN COALESCE(actual_cost_microusd, reserved_cost_microusd)
             ELSE 0
           END
         ),
         0
       )::text AS guest_daily_microusd,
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
       AND created_at <= $3`,
    [utcDayStart, utcMonthStart, now]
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
