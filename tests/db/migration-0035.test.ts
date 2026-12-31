import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '@/lib/db/migrate';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');
const MIGRATION_0035 = '0035_exam_scoped_progress_and_fix_rounds.sql';
const MIGRATION_0037 = '0037_drop_legacy_single_exam_keys.sql';
const LOCK_NOT_AVAILABLE = '55P03';
const UNIQUE_VIOLATION = '23505';
const NOT_NULL_VIOLATION = '23502';
const CHECK_VIOLATION = '23514';

const LEARNER_ID = '00000000-0000-4000-8000-000000000035';
const RELEASE_ID = 'rel_mig_0035_ccarf';
const ATTEMPT_1 = 'att_mig_0035_1';
const ATTEMPT_2 = 'att_mig_0035_2';
const ATTEMPT_3 = 'att_mig_0035_3';
const SESSION_1 = 'sess_mig_0035_1';

function firstSqlStatement(sql: string): string {
  const withoutComments = sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .trim();
  const semi = withoutComments.indexOf(';');
  return semi === -1 ? withoutComments : withoutComments.slice(0, semi + 1).trim();
}

describe('migration 0035: exam-scoped fix_rounds, turns, and lesson_progress.worked_by_exam (#208)', () => {
  let db: IsolatedTestDatabase;
  let priorMigrationsDir: string;
  let targetMigrationsDir: string;
  let post0037MigrationsDir: string;
  let client: Client;
  let blocker: Client;

  beforeAll(async () => {
    priorMigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-pre-0035-'));
    targetMigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-0035-'));
    post0037MigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-0035-to-0037-'));
    const allUpTo0037 = (await fs.readdir(MIGRATIONS_DIR)).filter(
      (name) => name.endsWith('.sql') && name <= MIGRATION_0037
    );
    for (const name of allUpTo0037) {
      const source = path.join(MIGRATIONS_DIR, name);
      await fs.copyFile(source, path.join(post0037MigrationsDir, name));
      if (name <= MIGRATION_0035) {
        await fs.copyFile(source, path.join(targetMigrationsDir, name));
        if (name !== MIGRATION_0035) {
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
    db = await createIsolatedTestDatabase('mig_0035');
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: priorMigrationsDir,
    });
    client = new Client({ connectionString: db.connectionString });
    blocker = new Client({ connectionString: db.connectionString });
    await client.connect();
    await blocker.connect();

    await client.query(
      `INSERT INTO learners (id, workos_user_id, email)
       VALUES ($1, 'wos_mig_0035', 'mig0035@example.com')`,
      [LEARNER_ID]
    );
    await client.query(
      `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json)
       VALUES ($1, 'sha256_mig_0035', 'v1.2-test', '{}'::jsonb)`,
      [RELEASE_ID]
    );
    await client.query(
      `INSERT INTO attempts (
         id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, pinned_corpus_namespace, status
       ) VALUES
         ($1, $4, 'tt-1-1-end', 'topic_test', 'topic-1-1', $5, 'ns_0035', 'submitted'),
         ($2, $4, 'tt-1-2-end', 'topic_test', 'topic-1-2', $5, 'ns_0035', 'submitted'),
         ($3, $4, 'tt-1-3-end', 'topic_test', 'topic-1-3', $5, 'ns_0035', 'submitted')`,
      [ATTEMPT_1, ATTEMPT_2, ATTEMPT_3, LEARNER_ID, RELEASE_ID]
    );
    await client.query(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, lesson_id,
         pinned_content_release_id, pinned_corpus_namespace
       ) VALUES ($1, $2, 'lesson', 'topic-1-1-lesson-1', $3, 'ns_0035')`,
      [SESSION_1, LEARNER_ID, RELEASE_ID]
    );
  });

  afterEach(async () => {
    await blocker.end().catch(() => {});
    await client.end().catch(() => {});
    await db.drop();
  });

  async function apply0035() {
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

  it('starts with SET LOCAL lock_timeout = 500ms, adds zero tables, keeps legacy keys, and is idempotent across re-runs', async () => {
    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, MIGRATION_0035), 'utf8');
    expect(firstSqlStatement(sql)).toBe("SET LOCAL lock_timeout = '500ms';");

    const tablesBefore = await listPublicTables();
    const first = await apply0035();
    expect(first.applied).toEqual([MIGRATION_0035]);

    const tablesAfter = await listPublicTables();
    expect(tablesAfter).toEqual(tablesBefore);

    const indexes = await client.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename = 'fix_rounds'
          AND indexname IN (
            'fix_rounds_one_open_per_learner_idx',
            'fix_rounds_one_open_per_exam_idx'
          )
        ORDER BY indexname`
    );
    expect(indexes.rows.map((r) => r.indexname)).toEqual([
      'fix_rounds_one_open_per_exam_idx',
      'fix_rounds_one_open_per_learner_idx',
    ]);
    expect(indexes.rows[0].indexdef).toMatch(/UNIQUE INDEX/);
    expect(indexes.rows[0].indexdef).toMatch(/\(learner_id, exam_id\)/);
    expect(indexes.rows[0].indexdef).toMatch(/WHERE \(\(status = 'open'::text\)\)|WHERE \(status = 'open'::text\)/);

    const second = await apply0035();
    expect(second.applied).toEqual([]);
    expect(second.skipped).toContain(MIGRATION_0035);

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

  it('defaults fix_rounds.exam_id and turns.exam_id to ccar-f, keeps pre-0035 inserts working, and enforces fix_rounds_one_open_per_exam_idx', async () => {
    // Seed pre-0035 rows before migration runs.
    await client.query(
      `INSERT INTO fix_rounds (
         id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index
       ) VALUES
         ('fr_pre_open', $1, $2, 'topic_test', 'open', '[]'::jsonb, 0),
         ('fr_pre_done', $1, $3, 'topic_test', 'completed', '[]'::jsonb, 1)`,
      [LEARNER_ID, ATTEMPT_1, ATTEMPT_2]
    );
    await client.query(
      `INSERT INTO turns (
         id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at
       ) VALUES ('turn_pre_0035', $1, $2, 'lt_1', 1, 'completed', now() + interval '1 minute')`,
      [SESSION_1, LEARNER_ID]
    );

    await apply0035();

    const preFixRounds = await client.query<{ id: string; exam_id: string }>(
      `SELECT id, exam_id FROM fix_rounds ORDER BY id`
    );
    expect(preFixRounds.rows).toEqual([
      { id: 'fr_pre_done', exam_id: 'ccar-f' },
      { id: 'fr_pre_open', exam_id: 'ccar-f' },
    ]);

    const preTurn = await client.query<{ id: string; exam_id: string }>(
      `SELECT id, exam_id FROM turns WHERE id = 'turn_pre_0035'`
    );
    expect(preTurn.rows).toEqual([{ id: 'turn_pre_0035', exam_id: 'ccar-f' }]);

    // Pre-0035 style inserts omitting exam_id still succeed and default to 'ccar-f'.
    await client.query(
      `INSERT INTO turns (
         id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at
       ) VALUES ('turn_post_legacy', $1, $2, 'lt_2', 1, 'completed', now() + interval '1 minute')`,
      [SESSION_1, LEARNER_ID]
    );
    await client.query(
      `INSERT INTO turns (
         id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at, exam_id
       ) VALUES ('turn_post_demof', $1, $2, 'lt_3', 1, 'completed', now() + interval '1 minute', 'demo-f')`,
      [SESSION_1, LEARNER_ID]
    );
    const turns = await client.query<{ id: string; exam_id: string }>(
      `SELECT id, exam_id FROM turns WHERE id IN ('turn_post_legacy', 'turn_post_demof') ORDER BY id`
    );
    expect(turns.rows).toEqual([
      { id: 'turn_post_demof', exam_id: 'demo-f' },
      { id: 'turn_post_legacy', exam_id: 'ccar-f' },
    ]);

    await expect(
      client.query(
        `INSERT INTO turns (
           id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at, exam_id
         ) VALUES ('turn_null_exam', $1, $2, 'lt_4', 1, 'completed', now() + interval '1 minute', NULL)`,
        [SESSION_1, LEARNER_ID]
      )
    ).rejects.toMatchObject({ code: NOT_NULL_VIOLATION });

    await expect(
      client.query(
        `INSERT INTO fix_rounds (
           id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index, exam_id
         ) VALUES ('fr_null_exam', $1, $2, 'topic_test', 'stopped', '[]'::jsonb, 0, NULL)`,
        [LEARNER_ID, ATTEMPT_3]
      )
    ).rejects.toMatchObject({ code: NOT_NULL_VIOLATION });

    // Pre-0035 style insert omitting exam_id on fix_rounds defaults to 'ccar-f'.
    await client.query(
      `INSERT INTO fix_rounds (
         id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index
       ) VALUES ('fr_post_legacy_stopped', $1, $2, 'topic_test', 'stopped', '[]'::jsonb, 0)`,
      [LEARNER_ID, ATTEMPT_3]
    );
    const legacyFr = await client.query<{ exam_id: string }>(
      `SELECT exam_id FROM fix_rounds WHERE id = 'fr_post_legacy_stopped'`
    );
    expect(legacyFr.rows[0].exam_id).toBe('ccar-f');

    // While legacy fix_rounds_one_open_per_learner_idx remains active (pre-#219),
    // a second open fix round for another exam still hits the legacy learner-wide index.
    await expect(
      client.query(
        `INSERT INTO fix_rounds (
           id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index, exam_id
         ) VALUES ('fr_blocked_by_legacy', $1, $2, 'topic_test', 'open', '[]'::jsonb, 0, 'demo-f')`,
        [LEARNER_ID, ATTEMPT_2]
      )
    ).rejects.toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: 'fix_rounds_one_open_per_learner_idx',
    });

    // Once migration 0037 drops the legacy key, two exams can each hold an open Fix Round
    // simultaneously, while a second open round for the SAME exam is rejected by 0035's index.
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: post0037MigrationsDir,
    });

    await client.query(
      `INSERT INTO fix_rounds (
         id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index, exam_id
       ) VALUES ('fr_demof_open_1', $1, $2, 'topic_test', 'open', '[]'::jsonb, 0, 'demo-f')`,
      [LEARNER_ID, ATTEMPT_2]
    );

    await expect(
      client.query(
        `INSERT INTO fix_rounds (
           id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index, exam_id
         ) VALUES ('fr_demof_open_2', $1, $2, 'topic_test', 'open', '[]'::jsonb, 0, 'demo-f')`,
        [LEARNER_ID, ATTEMPT_3]
      )
    ).rejects.toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: 'fix_rounds_one_open_per_exam_idx',
    });

    // Multiple closed rounds for the same exam remain permitted by the partial index.
    await client.query(
      `INSERT INTO fix_rounds (
         id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index, exam_id
       ) VALUES
         ('fr_demof_done_1', $1, $2, 'topic_test', 'completed', '[]'::jsonb, 1, 'demo-f'),
         ('fr_demof_done_2', $1, $3, 'topic_test', 'stopped', '[]'::jsonb, 0, 'demo-f')`,
      [LEARNER_ID, ATTEMPT_2, ATTEMPT_3]
    );
  });

  it('backfills worked_by_exam[ccar-f] from updated_at only on pre-0031 non-not_started rows without altering last_worked_at and rejects non-object JSON', async () => {
    const preInProgressAt = '2026-01-10T14:25:36.123456Z';
    const preCompletedAt = '2026-01-05T09:15:00.000000Z';
    const preNotStartedAt = '2026-01-01T00:00:00.000000Z';
    const postInProgressAt = '2026-02-01T12:00:00.000000Z';
    const postCompletedAt = '2026-02-02T12:00:00.000000Z';

    await client.query(
      `INSERT INTO lesson_progress (
         learner_id, lesson_id, status, updated_at, last_worked_at
       ) VALUES
         ($1, 'lesson_pre_in_progress', 'in_progress', $2::timestamptz, NULL),
         ($1, 'lesson_pre_completed',   'completed',   $3::timestamptz, NULL),
         ($1, 'lesson_pre_not_started', 'not_started', $4::timestamptz, NULL),
         ($1, 'lesson_post_in_progress','in_progress', $5::timestamptz, $5::timestamptz),
         ($1, 'lesson_post_completed',  'completed',   $6::timestamptz, $6::timestamptz)`,
      [
        LEARNER_ID,
        preInProgressAt,
        preCompletedAt,
        preNotStartedAt,
        postInProgressAt,
        postCompletedAt,
      ]
    );

    await apply0035();

    const rowsRes = await client.query<{
      lesson_id: string;
      status: string;
      last_worked_at: Date | null;
      updated_at: Date;
      worked_by_exam: Record<string, string>;
      matches_updated_at: boolean | null;
    }>(
      `SELECT lesson_id,
              status,
              last_worked_at,
              updated_at,
              worked_by_exam,
              CASE
                WHEN worked_by_exam ? 'ccar-f'
                  THEN ((worked_by_exam ->> 'ccar-f')::timestamptz = updated_at)
                ELSE NULL
              END AS matches_updated_at
         FROM lesson_progress
        WHERE learner_id = $1
        ORDER BY lesson_id`,
      [LEARNER_ID]
    );

    const byLesson = new Map(rowsRes.rows.map((r) => [r.lesson_id, r]));

    // 1. Pre-0031 in_progress (last_worked_at IS NULL): backfilled without touching last_worked_at or updated_at.
    const preInProg = byLesson.get('lesson_pre_in_progress')!;
    expect(preInProg.last_worked_at).toBeNull();
    expect(preInProg.worked_by_exam).toEqual({ 'ccar-f': preInProgressAt });
    expect(preInProg.matches_updated_at).toBe(true);
    expect(Number.isNaN(Date.parse(preInProg.worked_by_exam['ccar-f']))).toBe(false);

    // 2. Pre-0031 completed (last_worked_at IS NULL): backfilled without touching last_worked_at or updated_at.
    const preComp = byLesson.get('lesson_pre_completed')!;
    expect(preComp.last_worked_at).toBeNull();
    expect(preComp.worked_by_exam).toEqual({ 'ccar-f': preCompletedAt });
    expect(preComp.matches_updated_at).toBe(true);

    // 3. Pre-0031 not_started: NOT backfilled.
    const preNotStarted = byLesson.get('lesson_pre_not_started')!;
    expect(preNotStarted.last_worked_at).toBeNull();
    expect(preNotStarted.worked_by_exam).toEqual({});

    // 4 & 5. Post-0031 rows with last_worked_at IS NOT NULL: NOT backfilled, last_worked_at preserved.
    const postInProg = byLesson.get('lesson_post_in_progress')!;
    expect(postInProg.worked_by_exam).toEqual({});
    expect(postInProg.last_worked_at?.toISOString()).toBe('2026-02-01T12:00:00.000Z');

    const postComp = byLesson.get('lesson_post_completed')!;
    expect(postComp.worked_by_exam).toEqual({});
    expect(postComp.last_worked_at?.toISOString()).toBe('2026-02-02T12:00:00.000Z');

    // Verify Priority 5 Architect Foundations ordering query works cleanly.
    const priority5 = await client.query<{ lesson_id: string }>(
      `SELECT lesson_id
         FROM lesson_progress
        WHERE learner_id = $1
          AND status = 'in_progress'
          AND (last_worked_at IS NOT NULL OR worked_by_exam ? 'ccar-f')
        ORDER BY last_worked_at DESC NULLS LAST, (worked_by_exam ->> 'ccar-f')::timestamptz DESC`,
      [LEARNER_ID]
    );
    expect(priority5.rows.map((r) => r.lesson_id)).toEqual([
      'lesson_post_in_progress',
      'lesson_pre_in_progress',
    ]);

    // Pre-0035 style insert omitting worked_by_exam defaults to {}.
    await client.query(
      `INSERT INTO lesson_progress (learner_id, lesson_id, status)
       VALUES ($1, 'lesson_legacy_insert', 'not_started')`,
      [LEARNER_ID]
    );
    const legacyRow = await client.query<{ worked_by_exam: Record<string, string> }>(
      `SELECT worked_by_exam FROM lesson_progress
        WHERE learner_id = $1 AND lesson_id = 'lesson_legacy_insert'`,
      [LEARNER_ID]
    );
    expect(legacyRow.rows[0].worked_by_exam).toEqual({});

    // Re-running raw SQL preserves existing worked_by_exam['ccar-f'] and other exam keys.
    await client.query(
      `UPDATE lesson_progress
          SET worked_by_exam = '{"ccar-f":"2026-01-09T00:00:00.000000Z","demo-f":"2026-03-01T08:00:00.000Z"}'::jsonb
        WHERE learner_id = $1 AND lesson_id = 'lesson_pre_in_progress'`,
      [LEARNER_ID]
    );
    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, MIGRATION_0035), 'utf8');
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');

    const afterRerun = await client.query<{ worked_by_exam: Record<string, string> }>(
      `SELECT worked_by_exam FROM lesson_progress
        WHERE learner_id = $1 AND lesson_id = 'lesson_pre_in_progress'`,
      [LEARNER_ID]
    );
    expect(afterRerun.rows[0].worked_by_exam).toEqual({
      'ccar-f': '2026-01-09T00:00:00.000000Z',
      'demo-f': '2026-03-01T08:00:00.000Z',
    });

    // Reject all non-object JSONB types and SQL NULL in worked_by_exam.
    for (const badJson of ['[]', '"2026-01-01T00:00:00Z"', '42', 'true', 'null']) {
      await expect(
        client.query(
          `UPDATE lesson_progress
              SET worked_by_exam = $2::jsonb
            WHERE learner_id = $1 AND lesson_id = 'lesson_legacy_insert'`,
          [LEARNER_ID, badJson]
        )
      ).rejects.toMatchObject({ code: CHECK_VIOLATION });
    }

    await expect(
      client.query(
        `UPDATE lesson_progress
            SET worked_by_exam = NULL
          WHERE learner_id = $1 AND lesson_id = 'lesson_legacy_insert'`,
        [LEARNER_ID]
      )
    ).rejects.toMatchObject({ code: NOT_NULL_VIOLATION });
  });

  it.each([
    ['fix_rounds', 'LOCK TABLE fix_rounds IN ROW EXCLUSIVE MODE'],
    ['turns', 'LOCK TABLE turns IN ROW EXCLUSIVE MODE'],
    ['lesson_progress', 'LOCK TABLE lesson_progress IN ROW EXCLUSIVE MODE'],
  ])(
    'enforces 500ms lock_timeout when %s is busy, rolls back cleanly, and succeeds on retry',
    async (_table, holdLockSql) => {
      await blocker.query('BEGIN');
      await blocker.query(holdLockSql);

      const err = await apply0035().then(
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
              (table_name = 'fix_rounds' AND column_name = 'exam_id')
              OR (table_name = 'turns' AND column_name = 'exam_id')
              OR (table_name = 'lesson_progress' AND column_name = 'worked_by_exam')
            )
          UNION ALL
         SELECT indexname AS name
           FROM pg_indexes
          WHERE schemaname = 'public'
            AND indexname = 'fix_rounds_one_open_per_exam_idx'
          UNION ALL
         SELECT version AS name
           FROM schema_migrations
          WHERE version = $1`,
        [MIGRATION_0035]
      );
      expect(leftovers.rows).toEqual([]);

      const retry = await apply0035();
      expect(retry.applied).toEqual([MIGRATION_0035]);
    }
  );
});
