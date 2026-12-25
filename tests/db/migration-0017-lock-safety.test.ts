import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '@/lib/db/migrate';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');
const MIGRATION_0017 = '0017_v2_hardening_indexes_and_turns.sql';
const LOCK_NOT_AVAILABLE = '55P03';
const LEARNER_ID = '00000000-0000-4000-8000-000000000017';

type MigrationOutcome = { applied: string[]; errorCode: null } | { applied: null; errorCode: string };

/**
 * Migration 0017 runs while the previous app version still serves traffic, so these tests
 * replay the table order of that version's transactions against the real migration runner.
 */
describe('migration 0017 is safe to apply under traffic from the previous app version', () => {
  let db: IsolatedTestDatabase;
  /** Everything before 0017, and everything up to it, so later migrations never affect this test. */
  let priorMigrationsDir: string;
  let targetMigrationsDir: string;
  let app: Client;
  let observer: Client;

  beforeAll(async () => {
    priorMigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-pre-0017-'));
    targetMigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-0017-'));
    const files = (await fs.readdir(MIGRATIONS_DIR)).filter(
      (name) => name.endsWith('.sql') && name <= MIGRATION_0017
    );
    for (const name of files) {
      const source = path.join(MIGRATIONS_DIR, name);
      await fs.copyFile(source, path.join(targetMigrationsDir, name));
      if (name !== MIGRATION_0017) {
        await fs.copyFile(source, path.join(priorMigrationsDir, name));
      }
    }
  });

  afterAll(async () => {
    await fs.rm(priorMigrationsDir, { recursive: true, force: true });
    await fs.rm(targetMigrationsDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    db = await createIsolatedTestDatabase('mig_0017_locks');
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: priorMigrationsDir,
    });
    app = new Client({ connectionString: db.connectionString });
    observer = new Client({ connectionString: db.connectionString });
    await app.connect();
    await observer.connect();
    await app.query(`INSERT INTO learners (id, workos_user_id) VALUES ($1, 'wos_mig_0017')`, [
      LEARNER_ID,
    ]);
    await insertReservation('resv_first_attempt');
  });

  afterEach(async () => {
    await app.end();
    await observer.end();
    await db.drop();
  });

  async function insertReservation(id: string): Promise<void> {
    await app.query(
      `INSERT INTO spend_reservations (
         id, learner_id, mode, reserved_completion_tokens, reserved_cost_microusd, status
       ) VALUES ($1, $2, 'lesson', 100, 100, 'reserved')`,
      [id, LEARNER_ID]
    );
  }

  function startMigration(): Promise<MigrationOutcome> {
    return runMigrations({
      connectionString: db.connectionString,
      migrationsDir: targetMigrationsDir,
    }).then(
      (res) => ({ applied: res.applied, errorCode: null }),
      (err: { code?: string; message?: string }) => ({
        applied: null,
        errorCode: err.code ?? err.message ?? 'unknown',
      })
    );
  }

  /** Resolves once the migration either finished or is queued behind the app's locks. */
  async function untilMigrationBlockedOrDone(migration: Promise<MigrationOutcome>): Promise<void> {
    let done = false;
    void migration.then(() => {
      done = true;
    });
    for (let i = 0; i < 1_000 && !done; i += 1) {
      const res = await observer.query<{ waiting: number }>(
        `SELECT COUNT(*)::int AS waiting
           FROM pg_locks l
           JOIN pg_database d ON d.oid = l.database
          WHERE d.datname = current_database()
            AND NOT l.granted`
      );
      if (res.rows[0].waiting > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    if (!done) throw new Error('migration neither blocked nor finished');
  }

  async function expectAppliedOrRetryable(migration: Promise<MigrationOutcome>): Promise<void> {
    const outcome = await migration;
    if (outcome.errorCode !== null) {
      // Only the fail-fast lock timeout is acceptable; 40P01 means a real deadlock formed.
      expect(outcome.errorCode).toBe(LOCK_NOT_AVAILABLE);
      expect(await startMigration()).toEqual({ applied: [MIGRATION_0017], errorCode: null });
      return;
    }
    expect(outcome.applied).toEqual([MIGRATION_0017]);
  }

  it('never deadlocks a Tutor reservation that reads turns and then inserts into spend_reservations', async () => {
    await app.query('BEGIN');
    await app.query(`SELECT COUNT(*) FROM turns WHERE learner_id = $1`, [LEARNER_ID]);

    const migration = startMigration();
    await untilMigrationBlockedOrDone(migration);

    await insertReservation('resv_new_turn');
    await app.query('COMMIT');

    await expectAppliedOrRetryable(migration);
    const saved = await app.query(`SELECT 1 FROM spend_reservations WHERE id = 'resv_new_turn'`);
    expect(saved.rowCount).toBe(1);
  });

  it('never deadlocks a Tutor retry that settles spend_reservations before it reads turns', async () => {
    await app.query('BEGIN');
    await app.query(
      `UPDATE spend_reservations SET status = 'released' WHERE id = 'resv_first_attempt'`
    );

    const migration = startMigration();
    await untilMigrationBlockedOrDone(migration);

    await app.query(`SELECT COUNT(*) FROM turns WHERE learner_id = $1`, [LEARNER_ID]);
    await insertReservation('resv_retry');
    await app.query('COMMIT');

    await expectAppliedOrRetryable(migration);
    const saved = await app.query(`SELECT 1 FROM spend_reservations WHERE id = 'resv_retry'`);
    expect(saved.rowCount).toBe(1);
  });

  it.each([
    ['turns', `SELECT COUNT(*) FROM turns`],
    ['messages', `LOCK TABLE messages IN ROW EXCLUSIVE MODE`],
    ['spend_reservations', `LOCK TABLE spend_reservations IN ROW EXCLUSIVE MODE`],
    ['revoked_sessions', `LOCK TABLE revoked_sessions IN ROW EXCLUSIVE MODE`],
    ['items', `LOCK TABLE items IN ROW EXCLUSIVE MODE`],
    ['pinecone_ru_usage', `LOCK TABLE pinecone_ru_usage IN ROW EXCLUSIVE MODE`],
  ])(
    'fails fast without stalling or partially applying while %s is busy, then applies on retry',
    async (_table, holdLockSql) => {
      await app.query('BEGIN');
      await app.query(holdLockSql);

      const migration = startMigration();
      const outcome = await Promise.race([
        migration,
        new Promise<'still waiting'>((resolve) => setTimeout(() => resolve('still waiting'), 3_000)),
      ]);
      // While that transaction is still open, readers of turns are not queued behind the migration.
      const readerWait = await observer
        .query(`SET lock_timeout = '100ms'; SELECT COUNT(*) FROM turns; RESET lock_timeout`)
        .then(
          () => 'served',
          (err: { code?: string }) => err.code
        );
      await app.query('ROLLBACK');
      await migration;

      expect(outcome).toEqual({ applied: null, errorCode: LOCK_NOT_AVAILABLE });
      expect(readerWait).toBe('served');

      const leftovers = await observer.query(
        `SELECT indexname AS name FROM pg_indexes WHERE indexname = 'idx_turns_learner_logical'
          UNION ALL
         SELECT column_name FROM information_schema.columns
          WHERE table_name = 'turns' AND column_name = 'show_another_way'
          UNION ALL
         SELECT version FROM schema_migrations WHERE version = $1`,
        [MIGRATION_0017]
      );
      expect(leftovers.rows).toEqual([]);

      expect(await startMigration()).toEqual({ applied: [MIGRATION_0017], errorCode: null });
    }
  );

  it('is a no-op when its SQL runs a second time and leaves no session lock_timeout behind', async () => {
    expect(await startMigration()).toEqual({ applied: [MIGRATION_0017], errorCode: null });
    const schemaSnapshot = async () =>
      (
        await observer.query(
          `SELECT indexdef AS def FROM pg_indexes WHERE schemaname = 'public'
            UNION ALL
           SELECT table_name || '.' || column_name || ' ' || data_type
             FROM information_schema.columns WHERE table_schema = 'public'
            ORDER BY def`
        )
      ).rows;
    const before = await schemaSnapshot();

    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, MIGRATION_0017), 'utf8');
    await app.query('BEGIN');
    await app.query(sql);
    await app.query('COMMIT');

    expect(await schemaSnapshot()).toEqual(before);
    const timeout = await app.query<{ lock_timeout: string }>('SHOW lock_timeout');
    expect(timeout.rows[0].lock_timeout).toBe('0');
  });
});
