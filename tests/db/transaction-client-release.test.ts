import { Pool, type PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  getActiveAssessmentAttempt,
  registerLazyAttemptExpiryHandler,
  resetDefaultLazyAttemptExpiryHandler,
} from '@/lib/db/learner-lock';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, withTransaction } from '@/lib/db/pool';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const QUERY_TIMEOUT_MS = 150;

describe('transaction helpers never hand a broken connection back to the pool', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  let learnerId: string;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('tx_release');
    await runMigrations({ connectionString: db.connectionString });
  });

  beforeEach(async () => {
    // One connection with the runtime pool's client-side query_timeout, only shorter.
    pool = new Pool({
      connectionString: db.connectionString,
      max: 1,
      query_timeout: QUERY_TIMEOUT_MS,
    });
    globalThis.__introspectRuntimePool = pool;

    await pool.query(`DELETE FROM learners`);
    learnerId = (await upsertLearnerByWorkOsUserId('wos_tx_release', 'tx-release@example.com')).id;
    await pool.query(
      `INSERT INTO content_releases (id, version_label, manifest_hash, manifest_json)
       VALUES ('rel-tx-release', 'tx-release', 'tx-release', '{}')
       ON CONFLICT (id) DO NOTHING`
    );
    await pool.query(
      `INSERT INTO attempts (
         id, learner_id, form_id, form_kind, pinned_content_release_id,
         pinned_corpus_namespace, status, started_at, expires_at
       ) VALUES (
         'att_tx_release', $1, 'mock-exam-a', 'mock_exam', 'rel-tx-release',
         'ns-tx-release', 'in_progress', now() - interval '3 hours', now() - interval '1 hour'
       )`,
      [learnerId]
    );
  });

  afterEach(async () => {
    resetDefaultLazyAttemptExpiryHandler();
    await closeDbPools();
  });

  afterAll(async () => {
    await db.drop();
  });

  /** Writes a row, then outlives query_timeout so the ROLLBACK queued behind it times out too. */
  async function writeThenHang(client: PoolClient): Promise<never> {
    await client.query(`INSERT INTO learners (workos_user_id) VALUES ('wos_uncommitted')`);
    await client.query('SELECT pg_sleep($1)', [(QUERY_TIMEOUT_MS * 4) / 1_000]);
    throw new Error('pg_sleep should have hit query_timeout');
  }

  async function expectFailedTransactionNotReused(): Promise<void> {
    // Let the abandoned statement finish so a reused connection would accept queries again.
    await new Promise((resolve) => setTimeout(resolve, QUERY_TIMEOUT_MS * 4));

    // The next transaction must not inherit, and commit, the failed transaction's writes.
    await withTransaction(async (client) => {
      await client.query(`UPDATE learners SET email = 'next@example.com' WHERE id = $1`, [
        learnerId,
      ]);
    });
    const res = await pool.query<{ workos_user_id: string; email: string | null }>(
      `SELECT workos_user_id, email FROM learners ORDER BY workos_user_id`
    );
    expect(res.rows).toEqual([{ workos_user_id: 'wos_tx_release', email: 'next@example.com' }]);
  }

  it('withTransaction destroys the client when ROLLBACK times out and surfaces the original error', async () => {
    await expect(withTransaction(writeThenHang)).rejects.toThrow(/timeout/i);
    await expectFailedTransactionNotReused();
  });

  it('the learner lock on a caller-supplied pool destroys the client when ROLLBACK times out', async () => {
    registerLazyAttemptExpiryHandler((client) => writeThenHang(client));
    await expect(getActiveAssessmentAttempt(learnerId, pool)).rejects.toThrow(/timeout/i);
    await expectFailedTransactionNotReused();
  });

  it('keeps reusing a healthy connection after an ordinary transaction error', async () => {
    const pidOf = async (client: PoolClient) =>
      (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;

    let failedPid: number | undefined;
    await expect(
      withTransaction(async (client) => {
        failedPid = await pidOf(client);
        throw new Error('ordinary failure');
      })
    ).rejects.toThrow('ordinary failure');
    expect(await withTransaction(pidOf)).toBe(failedPid);
  });

  it('runs lazy expiry on the transaction client a caller already holds instead of reconnecting it', async () => {
    const seenClients: PoolClient[] = [];
    registerLazyAttemptExpiryHandler(async (client, id) => {
      seenClients.push(client);
      const res = await client.query(
        `UPDATE attempts SET status = 'expired' WHERE learner_id = $1 AND status = 'in_progress'`,
        [id]
      );
      return res.rowCount ?? 0;
    });

    await withTransaction(async (client) => {
      expect(await getActiveAssessmentAttempt(learnerId, client)).toBeNull();
      expect(seenClients).toEqual([client]);
    });
  });
});
