import type { Pool, PoolClient } from 'pg';
import type { DbQueryable } from '@/lib/content/projections';
import { finalizeExpiredMockAttemptsInTx } from '@/lib/assessments/mock-expiry';
import type {
  ActiveAssessmentAttemptSummary,
  AssessmentFormKind,
  AssessmentLockErrorPayload,
} from '@/lib/assessments/types';
import { getServerClock, hasCustomServerClock } from '@/lib/testing/adapters';
import { TX_BEGIN_WITH_LOCAL_TIMEOUTS_SQL, getDbPool, withTransaction } from './pool';

interface RawActiveAttemptRow {
  id: string;
  form_id: string;
  form_kind: AssessmentFormKind;
  topic_id: string | null;
  title: string | null;
  started_at: Date | string;
  expires_at: Date | string | null;
}

function toIso(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : String(val);
}

function isPoolWithConnect(db: DbQueryable): db is Pool {
  return 'connect' in db && typeof (db as Pool).connect === 'function';
}

/**
 * Resolves the authoritative server timestamp for a transaction or read query.
 * - Uses PostgreSQL `clock_timestamp()` in production so all serverless containers
 *   share one monotonic DB clock without NTP skew.
 * - Honors registered test clocks (`hasCustomServerClock()`) for deterministic Vitest suites.
 *
 * CRITICAL: Inside locked transactions, ALWAYS invoke this as a SEPARATE statement
 * AFTER `SELECT ... FOR UPDATE` resolves (never fold `clock_timestamp()` into the
 * `SELECT ... FOR UPDATE` target list, which Postgres evaluates before acquiring the lock).
 */
export async function resolveAuthoritativeTxNow(db: DbQueryable): Promise<Date> {
  if (hasCustomServerClock()) {
    return getServerClock().now();
  }
  const res = await db.query<{ now: Date | string }>(`SELECT clock_timestamp() AS now`);
  const raw = res.rows[0]?.now;
  return raw instanceof Date ? raw : new Date(raw ?? Date.now());
}

/**
 * Acquires the per-learner row lock (`SELECT id FROM learners WHERE id = $1 FOR NO KEY UPDATE`)
 * inside an active transaction. Must NEVER be held across network/LLM/Pinecone calls (ADR-0005).
 *
 * Uses `FOR NO KEY UPDATE` (instead of `FOR UPDATE`) so concurrent learner serialization locks
 * still strictly serialize one another AND `transferGuestProgressToLearner` (`FOR UPDATE`),
 * while NEVER blocking implicit `FOR KEY SHARE` FK checks from child-table writes such as
 * `lesson_progress` or `surfaces` (eliminating cross-table FK deadlocks).
 */
export async function lockLearnerRow(client: PoolClient, learnerId: string): Promise<void> {
  await client.query(`SELECT id FROM learners WHERE id = $1 FOR NO KEY UPDATE`, [learnerId]);
}

/**
 * Executes a short serialized critical section locked on the learner's row (`FOR UPDATE`).
 * Resolves concurrent Tutor turn admission vs. assessment start with a single deterministic
 * winner and zero deadlocks (ADR-0005).
 */
export async function withLearnerSerializationLock<T>(
  learnerId: string,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  return withTransaction(async (client) => {
    await lockLearnerRow(client, learnerId);
    return fn(client);
  });
}

async function withLearnerLockOnDb<T>(
  db: DbQueryable | undefined,
  learnerId: string,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  if (!db) {
    return withLearnerSerializationLock(learnerId, fn);
  }
  if (isPoolWithConnect(db)) {
    const client = await db.connect();
    try {
      await client.query(TX_BEGIN_WITH_LOCAL_TIMEOUTS_SQL);
      await lockLearnerRow(client, learnerId);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
  // Caller already provided a transactional PoolClient
  return fn(db as PoolClient);
}

/**
 * Expires any stale running Tutor turns whose lease has passed according to server clock,
 * bumping their generation counter so stalled workers remain fenced.
 */
export async function expireStaleTutorTurnsInTx(
  client: PoolClient,
  learnerId: string,
  now: Date = getServerClock().now()
): Promise<number> {
  const res = await client.query(
    `UPDATE turns
        SET status = 'failed',
            finish_reason = 'lease_expired',
            generation = generation + 1,
            updated_at = $2
      WHERE learner_id = $1
        AND status = 'running'
        AND lease_expires_at <= $2`,
    [learnerId, now]
  );
  return res.rowCount ?? 0;
}

export type LazyAttemptExpiryHandler = (
  client: PoolClient,
  learnerId: string,
  now: Date
) => Promise<number>;

/**
 * Default lazy Mock Exam expiry finalizer (`#35`).
 * Executes atomically inside the learner serialization lock before any Tutor admission,
 * 403 assessment lock check, response write, submit, or new attempt start.
 */
let lazyExpiryHandler: LazyAttemptExpiryHandler | null = finalizeExpiredMockAttemptsInTx;

export function registerLazyAttemptExpiryHandler(
  handler: LazyAttemptExpiryHandler | null
): void {
  lazyExpiryHandler = handler;
}

export function resetDefaultLazyAttemptExpiryHandler(): void {
  lazyExpiryHandler = finalizeExpiredMockAttemptsInTx;
}

export function isLazyAttemptExpiryEnabled(): boolean {
  return lazyExpiryHandler !== null;
}

export function hasCustomLazyAttemptExpiryHandler(): boolean {
  return lazyExpiryHandler !== null && lazyExpiryHandler !== finalizeExpiredMockAttemptsInTx;
}

export async function runLazyAttemptExpiryHookInTx(
  client: PoolClient,
  learnerId: string,
  now: Date = getServerClock().now()
): Promise<number> {
  if (lazyExpiryHandler) {
    return lazyExpiryHandler(client, learnerId, now);
  }
  return 0;
}

function mapActiveAttemptRow(
  row: RawActiveAttemptRow,
  nowMs: number
): ActiveAssessmentAttemptSummary {
  const startedAt = toIso(row.started_at) ?? new Date(nowMs).toISOString();
  const expiresAt = toIso(row.expires_at);
  const remainingSeconds =
    expiresAt !== null
      ? Math.max(0, Math.floor((new Date(expiresAt).getTime() - nowMs) / 1000))
      : null;

  return {
    attemptId: row.id,
    formId: row.form_id,
    formKind: row.form_kind,
    topicId: row.topic_id,
    title: row.title ?? row.form_id,
    resumeUrl: `/attempts/${encodeURIComponent(row.id)}`,
    startedAt,
    expiresAt,
    remainingSeconds,
  };
}

/**
 * Reads the learner's active `in_progress` assessment attempt inside an existing transaction
 * or queryable handle.
 */
export async function getActiveAssessmentAttemptInTx(
  db: DbQueryable,
  learnerId: string,
  now: Date = getServerClock().now()
): Promise<ActiveAssessmentAttemptSummary | null> {
  const res = await db.query<RawActiveAttemptRow>(
    `SELECT
       a.id,
       a.form_id,
       a.form_kind,
       a.topic_id,
       af.title,
       a.started_at,
       a.expires_at
     FROM attempts a
     LEFT JOIN assessment_forms af
       ON af.content_release_id = a.pinned_content_release_id
      AND af.form_id = a.form_id
    WHERE a.learner_id = $1
      AND a.status = 'in_progress'
    LIMIT 1`,
    [learnerId]
  );

  if (res.rows.length === 0) return null;
  return mapActiveAttemptRow(res.rows[0], now.getTime());
}

/**
 * Lightweight pre-read helper: checks if the learner has an overdue timed `in_progress`
 * attempt (`expires_at <= now`) and, ONLY when one exists, acquires the learner
 * serialization lock and atomically finalizes it via `runLazyAttemptExpiryHookInTx`.
 */
export async function ensureOverdueAttemptsFinalized(
  learnerId: string,
  db?: DbQueryable
): Promise<number> {
  if (!lazyExpiryHandler) return 0;
  const reader = db ?? (await getDbPool());

  const checkRes = hasCustomServerClock()
    ? await reader.query<{ id: string }>(
        `SELECT id
           FROM attempts
          WHERE learner_id = $1
            AND status = 'in_progress'
            AND expires_at IS NOT NULL
            AND expires_at <= $2
          LIMIT 1`,
        [learnerId, getServerClock().now()]
      )
    : await reader.query<{ id: string }>(
        `SELECT id
           FROM attempts
          WHERE learner_id = $1
            AND status = 'in_progress'
            AND expires_at IS NOT NULL
            AND expires_at <= clock_timestamp()
          LIMIT 1`,
        [learnerId]
      );

  if (checkRes.rows.length === 0) {
    return 0;
  }

  return withLearnerLockOnDb(db, learnerId, async (client) => {
    const txNow = await resolveAuthoritativeTxNow(client);
    return runLazyAttemptExpiryHookInTx(client, learnerId, txNow);
  });
}

/**
 * Returns the learner's active `in_progress` assessment attempt, atomically finalizing
 * any overdue timed Mock Exam first so expired attempts NEVER stick or cause false 403 locks.
 */
export async function getActiveAssessmentAttempt(
  learnerId: string,
  db?: DbQueryable
): Promise<ActiveAssessmentAttemptSummary | null> {
  const reader = db ?? (await getDbPool());
  const readNow = await resolveAuthoritativeTxNow(reader);
  const candidate = await getActiveAssessmentAttemptInTx(reader, learnerId, readNow);

  if (!candidate) {
    return null;
  }

  if (
    lazyExpiryHandler &&
    candidate.expiresAt !== null &&
    new Date(candidate.expiresAt).getTime() <= readNow.getTime()
  ) {
    return withLearnerLockOnDb(db, learnerId, async (client) => {
      const txNow = await resolveAuthoritativeTxNow(client);
      await runLazyAttemptExpiryHookInTx(client, learnerId, txNow);
      return getActiveAssessmentAttemptInTx(client, learnerId, txNow);
    });
  }

  return candidate;
}

export function buildAssessmentLockErrorPayload(
  activeAttempt: ActiveAssessmentAttemptSummary
): AssessmentLockErrorPayload {
  return {
    error: 'assessment_lock_active',
    message: `An unassisted ${
      activeAttempt.formKind === 'mock_exam' ? 'Mock Exam' : 'Topic Test'
    } (${activeAttempt.title}) is currently in progress. Finish or abandon it before using the Tutor or saving widget state.`,
    attemptId: activeAttempt.attemptId,
    formId: activeAttempt.formId,
    formKind: activeAttempt.formKind,
    topicId: activeAttempt.topicId,
    title: activeAttempt.title,
    resumeUrl: activeAttempt.resumeUrl,
  };
}

/**
 * Enforces the global unassisted assessment boundary (`ADR-0001`, `ADR-0005`).
 * Runs lazy Mock Exam expiry BEFORE evaluating any 403 lock so overdue attempts
 * atomically finalize and release the Tutor lock instead of sticking.
 */
export async function assertNoActiveAssessmentLock(
  learnerId: string
): Promise<
  | { ok: true }
  | {
      ok: false;
      activeAttempt: ActiveAssessmentAttemptSummary;
      payload: AssessmentLockErrorPayload;
    }
> {
  const activeAttempt = await getActiveAssessmentAttempt(learnerId);
  if (!activeAttempt) {
    return { ok: true };
  }
  return {
    ok: false,
    activeAttempt,
    payload: buildAssessmentLockErrorPayload(activeAttempt),
  };
}
