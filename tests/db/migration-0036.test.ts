import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '@/lib/db/migrate';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');
const MIGRATION_0036 = '0036_exam_scoped_daily_recall.sql';
const MIGRATION_0037 = '0037_drop_legacy_single_exam_keys.sql';
const LOCK_NOT_AVAILABLE = '55P03';
const UNIQUE_VIOLATION = '23505';
const NOT_NULL_VIOLATION = '23502';
const CHECK_VIOLATION = '23514';

const LEARNER_ID = '00000000-0000-4000-8000-000000000036';
const LEARNER_2_ID = '00000000-0000-4000-8000-000000000136';
const RELEASE_ID = 'rel_mig_0036_ccarf';
const RECALL_SESSION_1 = 'sess_recall_0036_1';
const RECALL_SESSION_2 = 'sess_recall_0036_2';
const TODAY = '2026-12-30';
const TOMORROW = '2026-12-31';

function firstSqlStatement(sql: string): string {
  const withoutComments = sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .trim();
  const semi = withoutComments.indexOf(';');
  return semi === -1 ? withoutComments : withoutComments.slice(0, semi + 1).trim();
}

describe('migration 0036: exam-scoped recall_daily_sessions and recall_learner_settings.skipped_by_exam (#209)', () => {
  let db: IsolatedTestDatabase;
  let priorMigrationsDir: string;
  let targetMigrationsDir: string;
  let post0037MigrationsDir: string;
  let client: Client;
  let blocker: Client;

  beforeAll(async () => {
    priorMigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-pre-0036-'));
    targetMigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-0036-'));
    post0037MigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-0036-to-0037-'));
    const allUpTo0037 = (await fs.readdir(MIGRATIONS_DIR)).filter(
      (name) => name.endsWith('.sql') && name <= MIGRATION_0037
    );
    for (const name of allUpTo0037) {
      const source = path.join(MIGRATIONS_DIR, name);
      await fs.copyFile(source, path.join(post0037MigrationsDir, name));
      if (name <= MIGRATION_0036) {
        await fs.copyFile(source, path.join(targetMigrationsDir, name));
        if (name !== MIGRATION_0036) {
          await fs.copyFile(source, path.join(priorMigrationsDir, name));
        }
      }
    }
  });

  afterAll(async () => {
    await fs.rm(priorMigrationsDir, { recursive: true, force: true });
    await fs.rm(targetMigrationsDir, { recursive: true, force: true });
    await fs.rm(post0037MigrationsDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    db = await createIsolatedTestDatabase('mig_0036');
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: priorMigrationsDir,
    });
    client = new Client({ connectionString: db.connectionString });
    blocker = new Client({ connectionString: db.connectionString });
    await client.connect();
    await blocker.connect();

    await client.query(
      `INSERT INTO learners (id, workos_user_id, email) VALUES
         ($1, 'wos_mig_0036_a', 'mig0036a@example.com'),
         ($2, 'wos_mig_0036_b', 'mig0036b@example.com')`,
      [LEARNER_ID, LEARNER_2_ID]
    );
    await client.query(
      `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json)
       VALUES ($1, 'sha256_mig_0036', 'v1.2-test', '{}'::jsonb)`,
      [RELEASE_ID]
    );
    await client.query(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, recall_date,
         pinned_content_release_id, pinned_corpus_namespace
       ) VALUES ($1, $2, 'recall', $3, $4, 'ns_0036')`,
      [RECALL_SESSION_1, LEARNER_ID, TODAY, RELEASE_ID]
    );
  });

  afterEach(async () => {
    await blocker.end().catch(() => {});
    await client.end().catch(() => {});
    await db.drop();
  });

  async function apply0036() {
    return runMigrations({
      connectionString: db.connectionString,
      migrationsDir: targetMigrationsDir,
    });
  }

  async function listPublicTables(): Promise<string[]> {
    const res = await client.query<{ tablename: string }>(
      `SELECT tablename
         FROM pg_tables
        WHERE schemaname = 'public'
        ORDER BY tablename`
    );
    return res.rows.map((r) => r.tablename);
  }

  it('starts with SET LOCAL lock_timeout = 500ms, adds zero tables, keeps both legacy keys intact, and is idempotent across re-runs', async () => {
    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, MIGRATION_0036), 'utf8');
    expect(firstSqlStatement(sql)).toBe("SET LOCAL lock_timeout = '500ms';");

    const tablesBefore = await listPublicTables();
    const first = await apply0036();
    expect(first.applied).toEqual([MIGRATION_0036]);

    const tablesAfter = await listPublicTables();
    expect(tablesAfter).toEqual(tablesBefore);

    // New exam-scoped unique index exists AND both legacy constraints stay intact until #219.
    const indexes = await client.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname IN (
            'recall_daily_sessions_exam_date_idx',
            'recall_daily_sessions_learner_id_local_date_key',
            'uq_tutor_sessions_learner_recall_date'
          )
        ORDER BY indexname`
    );
    expect(indexes.rows.map((r) => r.indexname)).toEqual([
      'recall_daily_sessions_exam_date_idx',
      'recall_daily_sessions_learner_id_local_date_key',
      'uq_tutor_sessions_learner_recall_date',
    ]);
    expect(indexes.rows[0].indexdef).toMatch(/UNIQUE INDEX/);
    expect(indexes.rows[0].indexdef).toMatch(/\(learner_id, exam_id, local_date\)/);

    const legacyConstraint = await client.query<{ conname: string }>(
      `SELECT conname
         FROM pg_constraint
        WHERE conrelid = 'recall_daily_sessions'::regclass
          AND conname = 'recall_daily_sessions_learner_id_local_date_key'`
    );
    expect(legacyConstraint.rows).toHaveLength(1);

    const second = await apply0036();
    expect(second.applied).toEqual([]);
    expect(second.skipped).toContain(MIGRATION_0036);

    const schemaSnapshot = async () =>
      (
        await client.query<{ def: string }>(
          `SELECT indexdef AS def FROM pg_indexes WHERE schemaname = 'public'
            UNION ALL
           SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || COALESCE(column_default, '')
             FROM information_schema.columns WHERE table_schema = 'public'
            UNION ALL
           SELECT conrelid::regclass::text || '.' || conname || ' ' || pg_get_constraintdef(oid)
             FROM pg_constraint
            WHERE connamespace = 'public'::regnamespace
            ORDER BY def`
        )
      ).rows;

    const beforeRawRerun = await schemaSnapshot();
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');
    expect(await schemaSnapshot()).toEqual(beforeRawRerun);

    const timeout = await client.query<{ lock_timeout: string }>('SHOW lock_timeout');
    expect(timeout.rows[0].lock_timeout).toBe('0');
  });

  it('defaults recall_daily_sessions.exam_id to ccar-f and enforces recall_daily_sessions_exam_date_idx per (learner_id, exam_id, local_date)', async () => {
    // Seed a pre-0036 recall_daily_sessions row before migration runs.
    await client.query(
      `INSERT INTO recall_daily_sessions (
         id, learner_id, local_date, tutor_session_id, content_release_id, items_json
       ) VALUES ('rds_pre_0036', $1, $2, $3, $4, '[{"recallItemId":"ri_1"}]'::jsonb)`,
      [LEARNER_ID, TODAY, RECALL_SESSION_1, RELEASE_ID]
    );

    await apply0036();

    const preRow = await client.query<{
      id: string;
      exam_id: string;
      items_json: unknown;
    }>(`SELECT id, exam_id, items_json FROM recall_daily_sessions WHERE id = 'rds_pre_0036'`);
    expect(preRow.rows).toEqual([
      {
        id: 'rds_pre_0036',
        exam_id: 'ccar-f',
        items_json: [{ recallItemId: 'ri_1' }],
      },
    ]);

    // Pre-0036 style insert omitting exam_id still succeeds and defaults to 'ccar-f'.
    await client.query(
      `INSERT INTO recall_daily_sessions (
         id, learner_id, local_date, content_release_id, items_json
       ) VALUES ('rds_post_legacy', $1, $2, $3, '[]'::jsonb)`,
      [LEARNER_ID, TOMORROW, RELEASE_ID]
    );
    const legacyRow = await client.query<{ exam_id: string }>(
      `SELECT exam_id FROM recall_daily_sessions WHERE id = 'rds_post_legacy'`
    );
    expect(legacyRow.rows[0].exam_id).toBe('ccar-f');

    // Explicit NULL in exam_id is rejected.
    await expect(
      client.query(
        `INSERT INTO recall_daily_sessions (
           id, learner_id, local_date, content_release_id, items_json, exam_id
         ) VALUES ('rds_null_exam', $1, $2, $3, '[]'::jsonb, NULL)`,
        [LEARNER_2_ID, TODAY, RELEASE_ID]
      )
    ).rejects.toMatchObject({ code: NOT_NULL_VIOLATION });

    // Before #219 drops the legacy constraints, a second same-day set for another exam
    // hits recall_daily_sessions_learner_id_local_date_key (and uq_tutor_sessions_learner_recall_date).
    await expect(
      client.query(
        `INSERT INTO recall_daily_sessions (
           id, learner_id, local_date, content_release_id, items_json, exam_id
         ) VALUES ('rds_blocked_legacy', $1, $2, $3, '[]'::jsonb, 'demo-f')`,
        [LEARNER_ID, TODAY, RELEASE_ID]
      )
    ).rejects.toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: 'recall_daily_sessions_learner_id_local_date_key',
    });

    await expect(
      client.query(
        `INSERT INTO tutor_sessions (
           id, learner_id, session_kind, recall_date,
           pinned_content_release_id, pinned_corpus_namespace
         ) VALUES ($1, $2, 'recall', $3, $4, 'ns_0036_demof')`,
        [RECALL_SESSION_2, LEARNER_ID, TODAY, RELEASE_ID]
      )
    ).rejects.toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: 'uq_tutor_sessions_learner_recall_date',
    });

    // Once migration 0037 drops the two legacy keys, two exams on the same local_date
    // succeed while duplicate (learner, exam, date) fails via 0036's exam-scoped index.
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: post0037MigrationsDir,
    });

    await client.query(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, recall_date,
         pinned_content_release_id, pinned_corpus_namespace
       ) VALUES ($1, $2, 'recall', $3, $4, 'ns_0036_demof')`,
      [RECALL_SESSION_2, LEARNER_ID, TODAY, RELEASE_ID]
    );
    await client.query(
      `INSERT INTO recall_daily_sessions (
         id, learner_id, local_date, tutor_session_id, content_release_id, items_json, exam_id
       ) VALUES ('rds_demof_today', $1, $2, $3, $4, '[]'::jsonb, 'demo-f')`,
      [LEARNER_ID, TODAY, RECALL_SESSION_2, RELEASE_ID]
    );

    const sameDay = await client.query<{ id: string; exam_id: string }>(
      `SELECT id, exam_id
         FROM recall_daily_sessions
        WHERE learner_id = $1 AND local_date = $2
        ORDER BY exam_id`,
      [LEARNER_ID, TODAY]
    );
    expect(sameDay.rows).toEqual([
      { id: 'rds_pre_0036', exam_id: 'ccar-f' },
      { id: 'rds_demof_today', exam_id: 'demo-f' },
    ]);

    await expect(
      client.query(
        `INSERT INTO recall_daily_sessions (
           id, learner_id, local_date, content_release_id, items_json, exam_id
         ) VALUES ('rds_demof_dup', $1, $2, $3, '[]'::jsonb, 'demo-f')`,
        [LEARNER_ID, TODAY, RELEASE_ID]
      )
    ).rejects.toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: 'recall_daily_sessions_exam_date_idx',
    });

    // Different local_date for the same exam is allowed.
    await client.query(
      `INSERT INTO recall_daily_sessions (
         id, learner_id, local_date, content_release_id, items_json, exam_id
       ) VALUES ('rds_demof_tomorrow', $1, $2, $3, '[]'::jsonb, 'demo-f')`,
      [LEARNER_ID, TOMORROW, RELEASE_ID]
    );
  });

  it('defaults recall_learner_settings.skipped_by_exam to {}, preserves skipped_local_date, and rejects non-object JSON', async () => {
    const seededUpdatedAt = '2026-12-30T01:00:00.000Z';
    await client.query(
      `INSERT INTO recall_learner_settings (learner_id, skipped_local_date, updated_at)
       VALUES ($1, $2, $3::timestamptz)`,
      [LEARNER_ID, TODAY, seededUpdatedAt]
    );

    await apply0036();

    const preRow = await client.query<{
      skipped_local_date: string | null;
      skipped_by_exam: Record<string, string>;
      updated_at: Date;
    }>(
      `SELECT skipped_local_date, skipped_by_exam, updated_at
         FROM recall_learner_settings
        WHERE learner_id = $1`,
      [LEARNER_ID]
    );
    expect(preRow.rows[0].skipped_local_date).toBe(TODAY);
    expect(preRow.rows[0].skipped_by_exam).toEqual({});
    expect(preRow.rows[0].updated_at.toISOString()).toBe(seededUpdatedAt);

    // Pre-0036 style insert omitting skipped_by_exam succeeds and defaults to {}.
    await client.query(
      `INSERT INTO recall_learner_settings (learner_id, skipped_local_date)
       VALUES ($1, NULL)`,
      [LEARNER_2_ID]
    );
    const postLegacy = await client.query<{
      skipped_local_date: string | null;
      skipped_by_exam: Record<string, string>;
    }>(
      `SELECT skipped_local_date, skipped_by_exam
         FROM recall_learner_settings
        WHERE learner_id = $1`,
      [LEARNER_2_ID]
    );
    expect(postLegacy.rows[0]).toEqual({
      skipped_local_date: null,
      skipped_by_exam: {},
    });

    // Valid JSON objects are accepted and leave skipped_local_date untouched.
    await client.query(
      `UPDATE recall_learner_settings
          SET skipped_by_exam = skipped_by_exam || '{"demo-f":"2026-12-30"}'::jsonb
        WHERE learner_id = $1`,
      [LEARNER_ID]
    );
    const merged = await client.query<{
      skipped_local_date: string | null;
      skipped_by_exam: Record<string, string>;
    }>(
      `SELECT skipped_local_date, skipped_by_exam
         FROM recall_learner_settings
        WHERE learner_id = $1`,
      [LEARNER_ID]
    );
    expect(merged.rows[0]).toEqual({
      skipped_local_date: TODAY,
      skipped_by_exam: { 'demo-f': TODAY },
    });

    // Reject all non-object JSONB types and SQL NULL in skipped_by_exam.
    for (const badJson of ['[]', '"2026-12-30"', '42', 'true', 'null']) {
      await expect(
        client.query(
          `UPDATE recall_learner_settings
              SET skipped_by_exam = $2::jsonb
            WHERE learner_id = $1`,
          [LEARNER_2_ID, badJson]
        )
      ).rejects.toMatchObject({ code: CHECK_VIOLATION });
    }

    await expect(
      client.query(
        `UPDATE recall_learner_settings
            SET skipped_by_exam = NULL
          WHERE learner_id = $1`,
        [LEARNER_2_ID]
      )
    ).rejects.toMatchObject({ code: NOT_NULL_VIOLATION });
  });

  it.each([
    ['recall_daily_sessions', 'LOCK TABLE recall_daily_sessions IN ROW EXCLUSIVE MODE'],
    ['recall_learner_settings', 'LOCK TABLE recall_learner_settings IN ROW EXCLUSIVE MODE'],
  ])(
    'enforces 500ms lock_timeout when %s is busy, rolls back cleanly, and succeeds on retry',
    async (_table, holdLockSql) => {
      await blocker.query('BEGIN');
      await blocker.query(holdLockSql);

      const err = await apply0036().then(
        () => null,
        (e: { code?: string }) => e
      );
      await blocker.query('ROLLBACK');

      expect(err).not.toBeNull();
      expect(err?.code).toBe(LOCK_NOT_AVAILABLE);

      const leftovers = await client.query(
        `SELECT column_name AS name
           FROM information_schema.columns
          WHERE table_schema = 'public'
            AND (
              (table_name = 'recall_daily_sessions' AND column_name = 'exam_id')
              OR (table_name = 'recall_learner_settings' AND column_name = 'skipped_by_exam')
            )
          UNION ALL
         SELECT indexname AS name
           FROM pg_indexes
          WHERE schemaname = 'public'
            AND indexname = 'recall_daily_sessions_exam_date_idx'
          UNION ALL
         SELECT version AS name
           FROM schema_migrations
          WHERE version = $1`,
        [MIGRATION_0036]
      );
      expect(leftovers.rows).toEqual([]);

      const retry = await apply0036();
      expect(retry.applied).toEqual([MIGRATION_0036]);
    }
  );
});
