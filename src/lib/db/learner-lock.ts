import type { PoolClient } from 'pg';
import { getExamRegistryEntry, type ExamCode } from '@/lib/content/exam-registry';
import { isPoolInstance, type DbQueryable } from '@/lib/content/projections';
import {
  resolveExamContractForCourse,
  safeNormalizeExamCode,
} from '@/lib/course/exam-meta';
import {
  formatAssessmentLockErrorMessage,
  formatAssessmentName,
} from '@/lib/course/learner-copy';
import { finalizeExpiredMockAttemptsInTx } from '@/lib/assessments/mock-expiry';
import type {
  ActiveAssessmentAttemptSummary,
  AssessmentFormKind,
  AssessmentLockErrorPayload,
} from '@/lib/assessments/types';
import { getServerClock, hasCustomServerClock } from '@/lib/testing/adapters';
import { getDbPool, withPoolTransaction, withTransaction } from './pool';

export interface RawActiveAttemptRow {
  id: string;
  form_id: string;
  form_kind: AssessmentFormKind;
  topic_id: string | null;
  exam_id?: string | null;
  exam_guide_version?: string | null;
  title: string | null;
  stable_form_id?: string | null;
  display_order?: number | null;
  form_role?: string | null;
  topic_title?: string | null;
  topic_learner_title?: string | null;
  test_number?: number | null;
  total_tests_in_topic?: number | null;
  started_at: Date | string;
  expires_at: Date | string | null;
}

function resolveAttemptExamMetadata(
  rawExamId: string | null | undefined,
  rawGuideVersion: string | null | undefined
): { examId: ExamCode; examShortName: string } {
  const examId: ExamCode = safeNormalizeExamCode(rawExamId) ?? 'ccar-f';
  const examShortName =
    resolveExamContractForCourse(examId, rawGuideVersion)?.shortName ??
    getExamRegistryEntry(examId).shortName;
  return { examId, examShortName };
}

function toIso(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  const parsed = new Date(val);
  return Number.isNaN(parsed.getTime()) ? String(val) : parsed.toISOString();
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
  // `isPoolInstance`, not a bare `connect` check: a checked-out PoolClient has `connect` too.
  if (isPoolInstance(db)) {
    return withPoolTransaction(db, async (client) => {
      await lockLearnerRow(client, learnerId);
      return fn(client);
    });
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

export function mapActiveAttemptRow(
  row: RawActiveAttemptRow,
  nowMs: number
): ActiveAssessmentAttemptSummary {
  const startedAt = toIso(row.started_at) ?? new Date(nowMs).toISOString();
  const expiresAt = toIso(row.expires_at);
  const remainingSeconds =
    expiresAt !== null
      ? Math.max(0, Math.floor((new Date(expiresAt).getTime() - nowMs) / 1000))
      : null;

  const title = formatAssessmentName({
    formKind: row.form_kind,
    scope: 'global',
    formId: row.form_id,
    stableFormId: row.stable_form_id ?? null,
    displayOrder: row.display_order != null ? Number(row.display_order) : null,
    formRole: row.form_role ?? null,
    testNumber: row.test_number != null ? Number(row.test_number) : null,
    totalTestsInTopic:
      row.total_tests_in_topic != null ? Number(row.total_tests_in_topic) : null,
    topicTitle: row.topic_title ?? null,
    topicLearnerTitle: row.topic_learner_title ?? null,
    rawTitle: row.title ?? null,
  });

  const { examId, examShortName } = resolveAttemptExamMetadata(
    row.exam_id,
    row.exam_guide_version
  );

  return {
    attemptId: row.id,
    formId: row.form_id,
    stableFormId: row.stable_form_id ?? null,
    formKind: row.form_kind,
    topicId: row.topic_id,
    examId,
    examShortName,
    title,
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
       cr.exam_id,
       COALESCE(c.exam_guide_version, c_rel.exam_guide_version) AS exam_guide_version,
       af.title,
       af.stable_form_id,
       af.display_order,
       af.form_role,
       t.title AS topic_title,
       NULLIF(BTRIM(c.metadata_json->'topic_learner_titles'->>t.topic_id), '') AS topic_learner_title,
       sibling_tests.test_number,
       sibling_tests.total_tests_in_topic,
       a.started_at,
       a.expires_at
     FROM attempts a
     LEFT JOIN content_releases cr
       ON cr.id = a.pinned_content_release_id
     LEFT JOIN assessment_forms af
       ON af.content_release_id = a.pinned_content_release_id
      AND af.form_id = a.form_id
     LEFT JOIN topics t
       ON t.content_release_id = a.pinned_content_release_id
      AND t.topic_id = a.topic_id
     LEFT JOIN exam_domains ed
       ON ed.content_release_id = t.content_release_id
      AND ed.domain_id = t.domain_id
     LEFT JOIN courses c
       ON c.content_release_id = ed.content_release_id
      AND c.course_id = ed.course_id
     LEFT JOIN LATERAL (
       SELECT exam_guide_version
         FROM courses
        WHERE content_release_id = a.pinned_content_release_id
        LIMIT 1
     ) c_rel ON TRUE
     LEFT JOIN LATERAL (
       SELECT
         ranked.test_number,
         ranked.total_tests_in_topic
       FROM (
         SELECT
           af2.form_id,
           ROW_NUMBER() OVER (
             ORDER BY
               CASE af2.form_role
                 WHEN 'mid_topic' THEN 0
                 WHEN 'end_of_topic' THEN 1
                 ELSE 2
               END ASC,
               af2.display_order ASC,
               af2.form_id ASC
           )::int AS test_number,
           COUNT(*) OVER ()::int AS total_tests_in_topic
         FROM assessment_forms af2
         WHERE af2.content_release_id = a.pinned_content_release_id
           AND af2.form_kind = 'topic_test'
           AND af2.topic_id = a.topic_id
       ) ranked
       WHERE ranked.form_id = a.form_id
     ) sibling_tests ON a.form_kind = 'topic_test' AND a.topic_id IS NOT NULL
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

export interface AssessmentLockErrorContext {
  targetExamCode?: string | null;
  openCourseCount?: number | null;
}

export function buildAssessmentLockErrorPayload(
  activeAttempt: ActiveAssessmentAttemptSummary,
  context?: AssessmentLockErrorContext
): AssessmentLockErrorPayload {
  return {
    error: 'assessment_lock_active',
    message: formatAssessmentLockErrorMessage({
      activeAttempt,
      targetExamCode: context?.targetExamCode,
      openCourseCount: context?.openCourseCount,
    }),
    attemptId: activeAttempt.attemptId,
    formId: activeAttempt.formId,
    formKind: activeAttempt.formKind,
    topicId: activeAttempt.topicId,
    ...(activeAttempt.examId ? { examId: activeAttempt.examId } : {}),
    ...(activeAttempt.examShortName ? { examShortName: activeAttempt.examShortName } : {}),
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
