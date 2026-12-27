import type { PoolClient } from 'pg';
import { gradeAttemptInTx } from '@/lib/assessments/grading';
import type { AssessmentFormKind } from '@/lib/assessments/types';
import { recordMockResultAndReviewFlagsInTx } from '@/lib/mocks/review-flags';
import { getServerClock, hasCustomServerClock } from '@/lib/testing/adapters';

interface RawExpiredAttemptRow {
  id: string;
  form_id: string;
  form_kind: AssessmentFormKind;
  topic_id: string | null;
  pinned_content_release_id: string;
  is_practice: boolean;
  started_at: Date | string;
  expires_at: Date | string;
}

/**
 * Atomically finalizes any overdue timed `in_progress` attempts (`expires_at <= now`)
 * for a learner inside an active learner-row-locked Postgres transaction.
 *
 * - Transitions `status = 'expired'`, `submitted_at = expires_at`, `updated_at = now` ONCE.
 * - Calls `gradeAttemptInTx` (blanks = incorrect) AND `recordMockResultAndReviewFlagsInTx`
 *   (`autoSubmittedOnExpiry = true`) inside the exact same transaction.
 * - Immediately releases the global `in_progress` Tutor lock before any `403` check.
 * - Safe and idempotent under concurrent submit / lazy-expiry races.
 */
export async function finalizeExpiredMockAttemptsInTx(
  client: PoolClient,
  learnerId: string,
  now?: Date
): Promise<number> {
  let effectiveNow: Date;
  if (now) {
    effectiveNow = now;
  } else if (hasCustomServerClock()) {
    effectiveNow = getServerClock().now();
  } else {
    const tsRes = await client.query<{ now: Date | string }>(`SELECT clock_timestamp() AS now`);
    const raw = tsRes.rows[0]?.now;
    effectiveNow = raw instanceof Date ? raw : new Date(raw ?? Date.now());
  }

  const overdueRes = await client.query<RawExpiredAttemptRow>(
    `SELECT
       id,
       form_id,
       form_kind,
       topic_id,
       pinned_content_release_id,
       is_practice,
       started_at,
       expires_at
     FROM attempts
    WHERE learner_id = $1
      AND status = 'in_progress'
      AND expires_at IS NOT NULL
      AND expires_at <= $2
    FOR UPDATE`,
    [learnerId, effectiveNow]
  );

  let finalizedCount = 0;

  for (const row of overdueRes.rows) {
    const startedAt =
      row.started_at instanceof Date ? row.started_at : new Date(row.started_at);
    const expiresAt =
      row.expires_at instanceof Date ? row.expires_at : new Date(row.expires_at);
    const effectiveFinalizedAt =
      expiresAt.getTime() <= effectiveNow.getTime() ? expiresAt : effectiveNow;

    const updatedRes = await client.query<{ id: string }>(
      `UPDATE attempts
          SET status = 'expired',
              submitted_at = $2,
              updated_at = $3
        WHERE id = $1
          AND status = 'in_progress'
       RETURNING id`,
      [row.id, effectiveFinalizedAt, effectiveNow]
    );

    if (updatedRes.rows.length === 0) {
      continue;
    }

    await gradeAttemptInTx(client, {
      attemptId: row.id,
      learnerId,
      formId: row.form_id,
      formKind: row.form_kind,
      topicId: row.topic_id,
      pinnedContentReleaseId: row.pinned_content_release_id,
      startedAt,
      finalizedAt: effectiveFinalizedAt,
      finalStatus: 'expired',
      isPractice: Boolean(row.is_practice),
    });

    if (row.form_kind === 'mock_exam') {
      await recordMockResultAndReviewFlagsInTx(client, {
        attemptId: row.id,
        learnerId,
        formId: row.form_id,
        pinnedContentReleaseId: row.pinned_content_release_id,
        finalizedAt: effectiveFinalizedAt,
        autoSubmittedOnExpiry: true,
      });
    }

    finalizedCount += 1;
  }

  return finalizedCount;
}
