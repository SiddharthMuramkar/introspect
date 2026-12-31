import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  getActiveFixRoundForLearner,
  startFixRoundForAttempt,
} from '@/lib/assessments/fix-rounds';
import {
  getAttemptForLearner,
  saveAttemptResponse,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import {
  getOrCreateDailyRecallSession,
  recordLessonQuizMiss,
} from '@/lib/recall/service';
import {
  createFixedClock,
  resetAllTestAdapters,
  setDeterministicShuffleForTests,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');
const MIGRATION_0037 = '0037_drop_legacy_single_exam_keys.sql';
const LOCK_NOT_AVAILABLE = '55P03';
const UNIQUE_VIOLATION = '23505';

const LEARNER_ID = '00000000-0000-4000-8000-000000000037';
const CCARF_RELEASE_ID = 'rel_mig_0037_ccarf';
const CCARF_NAMESPACE = 'ns_mig_0037_ccarf';
const DEMOF_RELEASE_ID = 'rel_mig_0037_demof';
const DEMOF_NAMESPACE = 'ns_mig_0037_demof';
const ATTEMPT_1 = 'att_mig_0037_1';
const ATTEMPT_2 = 'att_mig_0037_2';
const ATTEMPT_3 = 'att_mig_0037_3';
const ATTEMPT_4 = 'att_mig_0037_4';
const LESSON_SESSION_1 = 'sess_lesson_0037_1';
const RECALL_SESSION_CCARF = 'sess_recall_0037_ccarf';
const RECALL_SESSION_DEMOF = 'sess_recall_0037_demof';
const TODAY = '2026-12-30';
const TOMORROW = '2026-12-31';

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function firstSqlStatement(sql: string): string {
  const withoutComments = sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .trim();
  const semi = withoutComments.indexOf(';');
  return semi === -1 ? withoutComments : withoutComments.slice(0, semi + 1).trim();
}

describe('migration 0037: drop legacy single-exam unique keys (#219)', () => {
  let db: IsolatedTestDatabase;
  let priorMigrationsDir: string;
  let targetMigrationsDir: string;
  let client: Client;
  let blocker: Client;

  beforeAll(async () => {
    priorMigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-pre-0037-'));
    targetMigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-0037-'));
    const files = (await fs.readdir(MIGRATIONS_DIR))
      .filter((name) => name.endsWith('.sql') && name <= MIGRATION_0037)
      .sort((a, b) => a.localeCompare(b));

    expect(files).toContain(MIGRATION_0037);

    for (const name of files) {
      const source = path.join(MIGRATIONS_DIR, name);
      await fs.copyFile(source, path.join(targetMigrationsDir, name));
      if (name !== MIGRATION_0037) {
        await fs.copyFile(source, path.join(priorMigrationsDir, name));
      }
    }
  });

  afterAll(async () => {
    await fs.rm(priorMigrationsDir, { recursive: true, force: true });
    await fs.rm(targetMigrationsDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    db = await createIsolatedTestDatabase('mig_0037');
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
       VALUES ($1, 'wos_mig_0037', 'mig0037@example.com')`,
      [LEARNER_ID]
    );
    await client.query(
      `INSERT INTO content_releases (id, exam_id, manifest_hash, version_label, status, manifest_json)
       VALUES
         ($1, 'ccar-f', 'sha256_mig_0037_ccarf', 'v1.2-test', 'published', '{}'::jsonb),
         ($2, 'demo-f', 'sha256_mig_0037_demof', 'v1.0-test', 'published', '{}'::jsonb)`,
      [CCARF_RELEASE_ID, DEMOF_RELEASE_ID]
    );
    await client.query(
      `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
       VALUES
         ($1, $2, 'cv_0037_ccarf'),
         ($3, $4, 'cv_0037_demof')`,
      [CCARF_RELEASE_ID, CCARF_NAMESPACE, DEMOF_RELEASE_ID, DEMOF_NAMESPACE]
    );
    await client.query(
      `INSERT INTO active_release (
         singleton_id, exam_id, content_release_id, pinecone_namespace, activated_by
       ) VALUES (1, 'ccar-f', $1, $2, 'seed-pre-0037')`,
      [CCARF_RELEASE_ID, CCARF_NAMESPACE]
    );
    await client.query(
      `INSERT INTO attempts (
         id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, pinned_corpus_namespace, status
       ) VALUES
         ($1, $5, 'tt-1-1-end', 'topic_test', 'topic-1-1', $6, $7, 'submitted'),
         ($2, $5, 'tt-1-2-end', 'topic_test', 'topic-1-2', $6, $7, 'submitted'),
         ($3, $5, 'demof-tt-1', 'topic_test', 'demof-topic-1', $8, $9, 'submitted'),
         ($4, $5, 'demof-tt-2', 'topic_test', 'demof-topic-2', $8, $9, 'submitted')`,
      [
        ATTEMPT_1,
        ATTEMPT_2,
        ATTEMPT_3,
        ATTEMPT_4,
        LEARNER_ID,
        CCARF_RELEASE_ID,
        CCARF_NAMESPACE,
        DEMOF_RELEASE_ID,
        DEMOF_NAMESPACE,
      ]
    );
    await client.query(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, lesson_id,
         pinned_content_release_id, pinned_corpus_namespace
       ) VALUES ($1, $2, 'lesson', 'topic-1-1-lesson-1', $3, $4)`,
      [LESSON_SESSION_1, LEARNER_ID, CCARF_RELEASE_ID, CCARF_NAMESPACE]
    );
  });

  afterEach(async () => {
    await blocker.end().catch(() => {});
    await client.end().catch(() => {});
    await db.drop();
  });

  async function apply0037() {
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

  async function listPublicColumns(): Promise<string[]> {
    const res = await client.query<{ def: string }>(
      `SELECT table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || COALESCE(column_default, '') AS def
         FROM information_schema.columns
        WHERE table_schema = 'public'
        ORDER BY def`
    );
    return res.rows.map((r) => r.def);
  }

  async function listIndexesAndConstraints(): Promise<{
    indexes: string[];
    constraints: string[];
  }> {
    const [idxRes, conRes] = await Promise.all([
      client.query<{ indexname: string }>(
        `SELECT indexname
           FROM pg_indexes
          WHERE schemaname = 'public'
          ORDER BY indexname`
      ),
      client.query<{ key: string }>(
        `SELECT conrelid::regclass::text || '.' || conname AS key
           FROM pg_constraint
          WHERE connamespace = 'public'::regnamespace
          ORDER BY key`
      ),
    ]);
    return {
      indexes: idxRes.rows.map((r) => r.indexname),
      constraints: conRes.rows.map((r) => r.key),
    };
  }

  it('starts with SET LOCAL lock_timeout = 500ms, drops ONLY the three legacy keys without replacement on tutor_sessions, and is idempotent across migrator and raw re-runs', async () => {
    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, MIGRATION_0037), 'utf8');
    expect(firstSqlStatement(sql)).toBe("SET LOCAL lock_timeout = '500ms';");

    const tablesBefore = await listPublicTables();
    const columnsBefore = await listPublicColumns();
    const beforeKeys = await listIndexesAndConstraints();

    expect(beforeKeys.indexes).toContain('fix_rounds_one_open_per_learner_idx');
    expect(beforeKeys.indexes).toContain('uq_tutor_sessions_learner_recall_date');
    expect(beforeKeys.indexes).toContain('recall_daily_sessions_learner_id_local_date_key');
    expect(beforeKeys.constraints).toContain(
      'recall_daily_sessions.recall_daily_sessions_learner_id_local_date_key'
    );

    const first = await apply0037();
    expect(first.applied).toEqual([MIGRATION_0037]);

    // Zero tables or columns added, removed, or modified (including column defaults).
    expect(await listPublicTables()).toEqual(tablesBefore);
    expect(await listPublicColumns()).toEqual(columnsBefore);

    const afterKeys = await listIndexesAndConstraints();
    const removedIndexes = beforeKeys.indexes.filter((name) => !afterKeys.indexes.includes(name));
    const addedIndexes = afterKeys.indexes.filter((name) => !beforeKeys.indexes.includes(name));
    const removedConstraints = beforeKeys.constraints.filter(
      (name) => !afterKeys.constraints.includes(name)
    );
    const addedConstraints = afterKeys.constraints.filter(
      (name) => !beforeKeys.constraints.includes(name)
    );

    expect(removedIndexes).toEqual([
      'fix_rounds_one_open_per_learner_idx',
      'recall_daily_sessions_learner_id_local_date_key',
      'uq_tutor_sessions_learner_recall_date',
    ]);
    expect(addedIndexes).toEqual([]);
    expect(removedConstraints).toEqual([
      'recall_daily_sessions.recall_daily_sessions_learner_id_local_date_key',
    ]);
    expect(addedConstraints).toEqual([]);

    // No replacement unique index exists on tutor_sessions for recall dates.
    const tutorRecallUniqueIndexes = await client.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename = 'tutor_sessions'
          AND indexdef ILIKE '%UNIQUE%'
          AND indexdef ILIKE '%recall%'`
    );
    expect(tutorRecallUniqueIndexes.rows).toEqual([]);

    // Per-exam unique indexes remain intact.
    const perExamIndexes = await client.query<{ indexname: string; indexdef: string }>(
      `SELECT indexname, indexdef
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND indexname IN (
            'fix_rounds_one_open_per_exam_idx',
            'recall_daily_sessions_exam_date_idx'
          )
        ORDER BY indexname`
    );
    expect(perExamIndexes.rows.map((r) => r.indexname)).toEqual([
      'fix_rounds_one_open_per_exam_idx',
      'recall_daily_sessions_exam_date_idx',
    ]);
    expect(perExamIndexes.rows[0].indexdef).toMatch(/UNIQUE INDEX/);
    expect(perExamIndexes.rows[0].indexdef).toMatch(/\(learner_id, exam_id\)/);
    expect(perExamIndexes.rows[1].indexdef).toMatch(/UNIQUE INDEX/);
    expect(perExamIndexes.rows[1].indexdef).toMatch(/\(learner_id, exam_id, local_date\)/);

    // Second migrator run applies nothing.
    const second = await apply0037();
    expect(second.applied).toEqual([]);
    expect(second.skipped).toContain(MIGRATION_0037);

    // Direct raw SQL re-run is an idempotent no-op and does not leak lock_timeout.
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

  it('applies cleanly via IF EXISTS even if the three legacy keys were already dropped before running 0037', async () => {
    await client.query(`DROP INDEX fix_rounds_one_open_per_learner_idx`);
    await client.query(`DROP INDEX uq_tutor_sessions_learner_recall_date`);
    await client.query(
      `ALTER TABLE recall_daily_sessions
         DROP CONSTRAINT recall_daily_sessions_learner_id_local_date_key`
    );

    const res = await apply0037();
    expect(res.applied).toEqual([MIGRATION_0037]);

    const second = await apply0037();
    expect(second.applied).toEqual([]);
    expect(second.skipped).toContain(MIGRATION_0037);
  });

  it('allows concurrent open Fix Rounds, same-day recall tutor_sessions, and same-day recall_daily_sessions across two exams while preserving AF data and rejecting same-exam duplicates', async () => {
    // Seed pre-0037 Architect Foundations (ccar-f) learner state before migration runs.
    await client.query(
      `INSERT INTO lesson_progress (
         learner_id, lesson_id, status, current_beat_index, total_beats,
         completed_beats_json, last_worked_at
       ) VALUES ($1, 'topic-1-1-lesson-1', 'in_progress', 1, 3, '[0]'::jsonb, '2026-12-29T12:00:00Z')`,
      [LEARNER_ID]
    );
    await client.query(
      `INSERT INTO fix_rounds (
         id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index, exam_id
       ) VALUES ('fr_ccarf_open_1', $1, $2, 'topic_test', 'open', '[{"lessonId":"topic-1-1-lesson-1","beatId":"beat_1"}]'::jsonb, 0, 'ccar-f')`,
      [LEARNER_ID, ATTEMPT_1]
    );
    await client.query(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, recall_date,
         pinned_content_release_id, pinned_corpus_namespace
       ) VALUES ($1, $2, 'recall', $3, $4, $5)`,
      [RECALL_SESSION_CCARF, LEARNER_ID, TODAY, CCARF_RELEASE_ID, CCARF_NAMESPACE]
    );
    await client.query(
      `INSERT INTO recall_daily_sessions (
         id, learner_id, local_date, tutor_session_id, content_release_id, items_json, exam_id
       ) VALUES ('rds_ccarf_today', $1, $2, $3, $4, '[{"recallItemId":"ri_ccarf_1"}]'::jsonb, 'ccar-f')`,
      [LEARNER_ID, TODAY, RECALL_SESSION_CCARF, CCARF_RELEASE_ID]
    );

    await apply0037();

    // 1. Pre-0037 Architect Foundations state remains intact.
    const afProgress = await client.query<{ status: string; current_beat_index: number }>(
      `SELECT status, current_beat_index FROM lesson_progress WHERE learner_id = $1 AND lesson_id = 'topic-1-1-lesson-1'`,
      [LEARNER_ID]
    );
    expect(afProgress.rows).toEqual([{ status: 'in_progress', current_beat_index: 1 }]);

    // 2. Concurrent open Fix Rounds across ccar-f and demo-f succeed.
    await client.query(
      `INSERT INTO fix_rounds (
         id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index, exam_id
       ) VALUES ('fr_demof_open_1', $1, $2, 'topic_test', 'open', '[{"lessonId":"demof-lesson-1","beatId":"beat_1"}]'::jsonb, 0, 'demo-f')`,
      [LEARNER_ID, ATTEMPT_3]
    );

    const openRounds = await client.query<{ id: string; exam_id: string }>(
      `SELECT id, exam_id FROM fix_rounds WHERE learner_id = $1 AND status = 'open' ORDER BY exam_id`,
      [LEARNER_ID]
    );
    expect(openRounds.rows).toEqual([
      { id: 'fr_ccarf_open_1', exam_id: 'ccar-f' },
      { id: 'fr_demof_open_1', exam_id: 'demo-f' },
    ]);

    // 3. Second open Fix Round in the SAME exam is rejected via fix_rounds_one_open_per_exam_idx.
    await expect(
      client.query(
        `INSERT INTO fix_rounds (
           id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index, exam_id
         ) VALUES ('fr_ccarf_open_dup', $1, $2, 'topic_test', 'open', '[]'::jsonb, 0, 'ccar-f')`,
        [LEARNER_ID, ATTEMPT_2]
      )
    ).rejects.toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: 'fix_rounds_one_open_per_exam_idx',
    });
    await expect(
      client.query(
        `INSERT INTO fix_rounds (
           id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index, exam_id
         ) VALUES ('fr_demof_open_dup', $1, $2, 'topic_test', 'open', '[]'::jsonb, 0, 'demo-f')`,
        [LEARNER_ID, ATTEMPT_4]
      )
    ).rejects.toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: 'fix_rounds_one_open_per_exam_idx',
    });

    // 4. Concurrent same-day recall tutor_sessions across two exams succeed.
    await client.query(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, recall_date,
         pinned_content_release_id, pinned_corpus_namespace
       ) VALUES ($1, $2, 'recall', $3, $4, $5)`,
      [RECALL_SESSION_DEMOF, LEARNER_ID, TODAY, DEMOF_RELEASE_ID, DEMOF_NAMESPACE]
    );
    const sameDayRecallTutor = await client.query<{ id: string; pinned_content_release_id: string }>(
      `SELECT id, pinned_content_release_id
         FROM tutor_sessions
        WHERE learner_id = $1 AND session_kind = 'recall' AND recall_date = $2
        ORDER BY id`,
      [LEARNER_ID, TODAY]
    );
    expect(sameDayRecallTutor.rows).toEqual([
      { id: RECALL_SESSION_CCARF, pinned_content_release_id: CCARF_RELEASE_ID },
      { id: RECALL_SESSION_DEMOF, pinned_content_release_id: DEMOF_RELEASE_ID },
    ]);

    // 5. Concurrent same-day recall_daily_sessions across two exams succeed.
    await client.query(
      `INSERT INTO recall_daily_sessions (
         id, learner_id, local_date, tutor_session_id, content_release_id, items_json, exam_id
       ) VALUES ('rds_demof_today', $1, $2, $3, $4, '[{"recallItemId":"ri_demof_1"}]'::jsonb, 'demo-f')`,
      [LEARNER_ID, TODAY, RECALL_SESSION_DEMOF, DEMOF_RELEASE_ID]
    );
    const sameDayDaily = await client.query<{
      id: string;
      exam_id: string;
      tutor_session_id: string;
    }>(
      `SELECT id, exam_id, tutor_session_id
         FROM recall_daily_sessions
        WHERE learner_id = $1 AND local_date = $2
        ORDER BY exam_id`,
      [LEARNER_ID, TODAY]
    );
    expect(sameDayDaily.rows).toEqual([
      { id: 'rds_ccarf_today', exam_id: 'ccar-f', tutor_session_id: RECALL_SESSION_CCARF },
      { id: 'rds_demof_today', exam_id: 'demo-f', tutor_session_id: RECALL_SESSION_DEMOF },
    ]);

    // 6. Second recall_daily_sessions row for the SAME exam on the SAME local_date is rejected via recall_daily_sessions_exam_date_idx.
    await expect(
      client.query(
        `INSERT INTO recall_daily_sessions (
           id, learner_id, local_date, content_release_id, items_json, exam_id
         ) VALUES ('rds_ccarf_dup', $1, $2, $3, '[]'::jsonb, 'ccar-f')`,
        [LEARNER_ID, TODAY, CCARF_RELEASE_ID]
      )
    ).rejects.toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: 'recall_daily_sessions_exam_date_idx',
    });
    await expect(
      client.query(
        `INSERT INTO recall_daily_sessions (
           id, learner_id, local_date, content_release_id, items_json, exam_id
         ) VALUES ('rds_demof_dup', $1, $2, $3, '[]'::jsonb, 'demo-f')`,
        [LEARNER_ID, TODAY, DEMOF_RELEASE_ID]
      )
    ).rejects.toMatchObject({
      code: UNIQUE_VIOLATION,
      constraint: 'recall_daily_sessions_exam_date_idx',
    });
  });

  it('keeps all five ccar-f column defaults and active_release row 1 intact', async () => {
    await apply0037();

    // Verify active_release row 1 is completely untouched by 0037 and continues serving ccar-f.
    const row1 = await client.query<{
      singleton_id: number;
      exam_id: string;
      content_release_id: string;
      pinecone_namespace: string;
      activated_by: string | null;
      xmax_text: string;
    }>(
      `SELECT singleton_id, exam_id, content_release_id, pinecone_namespace, activated_by, xmax::text AS xmax_text
         FROM active_release
        WHERE singleton_id = 1`
    );
    expect(row1.rows).toEqual([
      {
        singleton_id: 1,
        exam_id: 'ccar-f',
        content_release_id: CCARF_RELEASE_ID,
        pinecone_namespace: CCARF_NAMESPACE,
        activated_by: 'seed-pre-0037',
        xmax_text: '0',
      },
    ]);

    // Verify catalog defaults for all 5 tables.
    const defaults = await client.query<{
      table_name: string;
      column_default: string | null;
      is_nullable: string;
    }>(
      `SELECT table_name, column_default, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND column_name = 'exam_id'
          AND table_name IN (
            'active_release',
            'content_releases',
            'fix_rounds',
            'recall_daily_sessions',
            'turns'
          )
        ORDER BY table_name`
    );
    expect(defaults.rows).toEqual([
      { table_name: 'active_release', column_default: "'ccar-f'::text", is_nullable: 'NO' },
      { table_name: 'content_releases', column_default: "'ccar-f'::text", is_nullable: 'NO' },
      { table_name: 'fix_rounds', column_default: "'ccar-f'::text", is_nullable: 'NO' },
      { table_name: 'recall_daily_sessions', column_default: "'ccar-f'::text", is_nullable: 'NO' },
      { table_name: 'turns', column_default: "'ccar-f'::text", is_nullable: 'NO' },
    ]);

    // Verify actual inserts omitting exam_id default to 'ccar-f' across ALL FIVE tables:
    // 1. content_releases
    await client.query(
      `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json)
       VALUES ('rel_default_0037', 'sha256_default_0037', 'v1.2-default', '{}'::jsonb)`
    );
    await client.query(
      `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
       VALUES ('rel_default_0037', 'ns_default_0037', 'cv_default')`
    );
    expect(
      (await client.query<{ exam_id: string }>(`SELECT exam_id FROM content_releases WHERE id = 'rel_default_0037'`)).rows[0]
        .exam_id
    ).toBe('ccar-f');

    // 2. active_release (inside a transaction + savepoint so row 1 stays untouched afterwards)
    await client.query('BEGIN');
    await client.query('SAVEPOINT test_active_release_default');
    await client.query(`DELETE FROM active_release WHERE singleton_id = 1`);
    await client.query(
      `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, activated_by)
       VALUES (1, 'rel_default_0037', 'ns_default_0037', 'legacy-insert-check')`
    );
    const defaultedRow1 = await client.query<{ exam_id: string; content_release_id: string }>(
      `SELECT exam_id, content_release_id FROM active_release WHERE singleton_id = 1`
    );
    expect(defaultedRow1.rows).toEqual([
      { exam_id: 'ccar-f', content_release_id: 'rel_default_0037' },
    ]);
    await client.query('ROLLBACK TO SAVEPOINT test_active_release_default');
    await client.query('COMMIT');

    // 3. fix_rounds
    await client.query(
      `INSERT INTO fix_rounds (
         id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index
       ) VALUES ('fr_default_0037', $1, $2, 'topic_test', 'open', '[]'::jsonb, 0)`,
      [LEARNER_ID, ATTEMPT_1]
    );
    expect(
      (await client.query<{ exam_id: string }>(`SELECT exam_id FROM fix_rounds WHERE id = 'fr_default_0037'`)).rows[0]
        .exam_id
    ).toBe('ccar-f');

    // 4. turns
    await client.query(
      `INSERT INTO turns (
         id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at
       ) VALUES ('turn_default_0037', $1, $2, 'lt_0037', 1, 'completed', now() + interval '1 minute')`,
      [LESSON_SESSION_1, LEARNER_ID]
    );
    expect(
      (await client.query<{ exam_id: string }>(`SELECT exam_id FROM turns WHERE id = 'turn_default_0037'`)).rows[0]
        .exam_id
    ).toBe('ccar-f');

    // 5. recall_daily_sessions
    await client.query(
      `INSERT INTO recall_daily_sessions (
         id, learner_id, local_date, content_release_id, items_json
       ) VALUES ('rds_default_0037', $1, $2, $3, '[]'::jsonb)`,
      [LEARNER_ID, TOMORROW, CCARF_RELEASE_ID]
    );
    expect(
      (await client.query<{ exam_id: string }>(`SELECT exam_id FROM recall_daily_sessions WHERE id = 'rds_default_0037'`)).rows[0]
        .exam_id
    ).toBe('ccar-f');

    // Confirm row 1 is still pointing to original pre-0037 Architect Foundations release.
    const row1Final = await client.query<{
      singleton_id: number;
      exam_id: string;
      content_release_id: string;
    }>(`SELECT singleton_id, exam_id, content_release_id FROM active_release WHERE singleton_id = 1`);
    expect(row1Final.rows).toEqual([
      { singleton_id: 1, exam_id: 'ccar-f', content_release_id: CCARF_RELEASE_ID },
    ]);
  });

  it('keeps pre-0037 application services working unchanged on the migrated database across simultaneous Fix Rounds and Daily Questions', async () => {
    await apply0037();
    // Today's services read columns from later migrations (0038 adds items.pick_count), so bring the
    // database up to date after 0037, in the same order as a deploy.
    await runMigrations({ connectionString: db.connectionString, migrationsDir: MIGRATIONS_DIR });

    // Seed minimal published course, lesson, concept_check + recall twin, and topic_test for BOTH ccar-f and demo-f.
    async function seedMinimalExam(params: {
      releaseId: string;
      examId: 'ccar-f' | 'demo-f';
      namespace: string;
      activeSingletonId: number;
      courseId: string;
      domainId: string;
      tsId: string;
      topicId: string;
      lessonId: string;
      formId: string;
      itemId: string;
      quizAssetId: string;
      twinAssetId: string;
    }) {
      await client.query(
        `INSERT INTO courses (
           content_release_id, course_id, title, exam_code, exam_guide_version, summary, metadata_json
         ) VALUES ($1, $2, $3, $4, '1.0', 'Summary', '{}'::jsonb)`,
        [params.releaseId, params.courseId, `Course ${params.examId}`, params.examId]
      );
      await client.query(
        `INSERT INTO exam_domains (
           content_release_id, domain_id, course_id, title, weight_percent, display_order
         ) VALUES ($1, $2, $3, 'Domain 1', 100, 1)`,
        [params.releaseId, params.domainId, params.courseId]
      );
      await client.query(
        `INSERT INTO task_statements (
           content_release_id, task_statement_id, domain_id, title, description,
           exam_guide_version, is_v1_2_addition, display_order, learner_label
         ) VALUES ($1, $2, $3, 'TS 1', 'TS 1 desc', '1.0', FALSE, 1, 'TS 1')`,
        [params.releaseId, params.tsId, params.domainId]
      );
      await client.query(
        `INSERT INTO topics (
           content_release_id, topic_id, domain_id, title, summary, display_order
         ) VALUES ($1, $2, $3, 'Topic 1', 'Topic summary', 1)`,
        [params.releaseId, params.topicId, params.domainId]
      );
      const blueprint = {
        learner_title: `Lesson ${params.examId}`,
        quiz_asset_ids: [params.quizAssetId],
        teaching_beats: [
          {
            beat_id: 'beat_1',
            title: `Beat 1 ${params.examId}`,
            learner: { title: `Step 1 ${params.examId}` },
          },
        ],
      };
      await client.query(
        `INSERT INTO lessons (
           content_release_id, lesson_id, topic_id, title, slug, display_order,
           is_lab, content_sha256, blueprint_json
         ) VALUES ($1, $2, $3, $4, $2, 1, FALSE, $5, $6::jsonb)`,
        [
          params.releaseId,
          params.lessonId,
          params.topicId,
          `Lesson ${params.examId}`,
          sha256(`${params.releaseId}:${params.lessonId}`),
          JSON.stringify(blueprint),
        ]
      );
      const makeCheck = (assetId: string, twinOf?: string) => ({
        asset_id: assetId,
        lesson_id: params.lessonId,
        widget_kind: 'concept_check',
        title: `Check ${assetId}`,
        check_id: `chk_${assetId}`,
        check_kind: 'single_choice',
        covers_beat_id: 'beat_1',
        ...(twinOf ? { twin_of_asset_id: twinOf } : {}),
        task_statement_ids: [params.tsId],
        source_refs: [
          { ref_type: 'doc_slug', ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' },
        ],
        tutor_notes: `Author tutor notes for ${assetId}.`,
        prompt_markdown: `Prompt for ${assetId}?`,
        options: [
          { option_id: `opt_${assetId}_ok`, label: 'Correct structured option', detail: 'Right' },
          { option_id: `opt_${assetId}_d1`, label: 'Distractor 1', detail: 'Wrong 1' },
          { option_id: `opt_${assetId}_d2`, label: 'Distractor 2', detail: 'Wrong 2' },
          { option_id: `opt_${assetId}_d3`, label: 'Distractor 3', detail: 'Wrong 3' },
        ],
        server_only: {
          correct_option_ids: [`opt_${assetId}_ok`],
          per_option_rationales: {
            [`opt_${assetId}_ok`]: 'Right rationale.',
            [`opt_${assetId}_d1`]: 'Wrong 1.',
            [`opt_${assetId}_d2`]: 'Wrong 2.',
            [`opt_${assetId}_d3`]: 'Wrong 3.',
          },
          explanation_summary: 'Structured summary explanation.',
          grading_source_refs: [
            { ref_type: 'doc_slug', ref_value: 'platform/how-tool-use-works', scope_constraint: 'standard' },
          ],
        },
      });
      await client.query(
        `INSERT INTO lesson_assets (
           content_release_id, asset_id, lesson_id, widget_kind, title,
           display_order, content_sha256, asset_json
         ) VALUES
           ($1, $2, $3, 'concept_check', 'Quiz', 1, $4, $5::jsonb),
           ($1, $6, $3, 'concept_check', 'Twin', 2, $7, $8::jsonb)`,
        [
          params.releaseId,
          params.quizAssetId,
          params.lessonId,
          sha256(`${params.releaseId}:${params.quizAssetId}`),
          JSON.stringify(makeCheck(params.quizAssetId)),
          params.twinAssetId,
          sha256(`${params.releaseId}:${params.twinAssetId}`),
          JSON.stringify(makeCheck(params.twinAssetId, params.quizAssetId)),
        ]
      );
      await client.query(
        `INSERT INTO assessment_forms (
           content_release_id, form_id, stable_form_id, form_kind, topic_id,
           title, slug, time_limit_seconds, display_order, form_role, description
         ) VALUES ($1, $2, $2, 'topic_test', $3, 'Topic Test', $2, NULL, 1, 'end_of_topic', 'Desc')`,
        [params.releaseId, params.formId, params.topicId]
      );
      for (let itemNum = 1; itemNum <= 2; itemNum += 1) {
        const itemId = `${params.itemId}-${itemNum}`;
        await client.query(
          `INSERT INTO items (
             content_release_id, item_id, content_version, content_sha256,
             item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
             difficulty, stem_markdown, source_refs_json, status, teaching_steps_json
           ) VALUES ($1, $2, 1, $3, 'topic_test', $4, $5, '{}', 'applied', $6, '[]'::jsonb, 'active', $7::jsonb)`,
          [
            params.releaseId,
            itemId,
            sha256(`${params.releaseId}:${itemId}`),
            `slot_${itemId}`,
            params.tsId,
            `Stem ${itemNum}?`,
            JSON.stringify([{ lesson_id: params.lessonId, beat_id: 'beat_1' }]),
          ]
        );
        await client.query(
          `INSERT INTO item_options (
             content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
           ) VALUES
             ($1, $2, $3, 'Correct choice', NULL, 1),
             ($1, $2, $4, 'Wrong choice', 'wrong_scope_or_precedence', 2)`,
          [params.releaseId, itemId, `${itemId}_ok`, `${itemId}_no`]
        );
        await client.query(
          `INSERT INTO item_keys (
             content_release_id, item_id, correct_option_id,
             per_option_rationales_json, explanation_summary, grading_source_refs_json
           ) VALUES ($1, $2, $3, $4::jsonb, 'Explanation', '[]'::jsonb)`,
          [
            params.releaseId,
            itemId,
            `${itemId}_ok`,
            JSON.stringify({ [`${itemId}_ok`]: 'Right', [`${itemId}_no`]: 'Wrong' }),
          ]
        );
        await client.query(
          `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
           VALUES ($1, $2, NULL, $3, $4)`,
          [params.releaseId, params.formId, itemId, itemNum]
        );
      }
      if (params.activeSingletonId !== 1) {
        await client.query(
          `INSERT INTO active_release (
             singleton_id, exam_id, content_release_id, pinecone_namespace, live_since, activated_by
           ) VALUES ($1, $2, $3, $4, NOW(), 'seed-0037')
           ON CONFLICT (exam_id) DO UPDATE
             SET content_release_id = EXCLUDED.content_release_id,
                 pinecone_namespace = EXCLUDED.pinecone_namespace,
                 live_since = EXCLUDED.live_since`,
          [params.activeSingletonId, params.examId, params.releaseId, params.namespace]
        );
      }
    }

    await seedMinimalExam({
      releaseId: CCARF_RELEASE_ID,
      examId: 'ccar-f',
      namespace: CCARF_NAMESPACE,
      activeSingletonId: 1,
      courseId: 'course-ccar-0037',
      domainId: 'd1',
      tsId: '1.1',
      topicId: 'topic-1-1',
      lessonId: 'topic-1-1-lesson-1',
      formId: 'tt-0037-ccarf',
      itemId: 'item-0037-ccarf-1',
      quizAssetId: 'quiz_0037_ccarf',
      twinAssetId: 'twin_0037_ccarf',
    });
    await seedMinimalExam({
      releaseId: DEMOF_RELEASE_ID,
      examId: 'demo-f',
      namespace: DEMOF_NAMESPACE,
      activeSingletonId: 90,
      courseId: 'course-demo-0037',
      domainId: 'demof-d1',
      tsId: 'demof-ts-1',
      topicId: 'demof-topic-1',
      lessonId: 'demof-lesson-1',
      formId: 'tt-0037-demof',
      itemId: 'item-0037-demof-1',
      quizAssetId: 'quiz_0037_demof',
      twinAssetId: 'twin_0037_demof',
    });

    const prevDbUrl = process.env.DATABASE_URL;
    const prevDbUnpooled = process.env.DATABASE_URL_UNPOOLED;
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;

    try {
      await closeDbPools();
      const pool = await getDbPool();
      clearImmutableReleaseCachesForTests(pool);
      setDeterministicShuffleForTests(true);
      const clock = createFixedClock('2026-12-29T12:00:00.000Z');
      setServerClock(clock);

      // Fail a topic test in each exam using real app assessment services.
      const submitWrongAttempt = async (
        examCode: 'ccar-f' | 'demo-f',
        formId: string,
        releaseId: string,
        namespace: string
      ) => {
        const started = await startAssessmentAttempt({
          learnerId: LEARNER_ID,
          formId,
          action: 'start',
          examContext: { examCode, releaseId, namespace },
        });
        expect(started.ok).toBe(true);
        if (!started.ok) throw new Error(started.error);
        const attempt = await getAttemptForLearner(LEARNER_ID, started.attemptId);
        expect(attempt).not.toBeNull();
        for (const item of attempt!.items) {
          const saved = await saveAttemptResponse({
            learnerId: LEARNER_ID,
            attemptId: attempt!.attemptId,
            itemPosition: item.itemPosition,
            selectedOptionId: `${item.itemId}_no`,
            flagged: false,
            sequenceRev: 1,
          });
          expect(saved.ok).toBe(true);
        }
        const submitted = await submitAttempt({
          learnerId: LEARNER_ID,
          attemptId: attempt!.attemptId,
        });
        expect(submitted.ok).toBe(true);
        return attempt!.attemptId;
      };

      const ccarfAttemptId = await submitWrongAttempt(
        'ccar-f',
        'tt-0037-ccarf',
        CCARF_RELEASE_ID,
        CCARF_NAMESPACE
      );
      const demofAttemptId = await submitWrongAttempt(
        'demo-f',
        'tt-0037-demof',
        DEMOF_RELEASE_ID,
        DEMOF_NAMESPACE
      );

      // Start open Fix Rounds in BOTH exams concurrently through the pre-0037 app service.
      const ccarfRound = await startFixRoundForAttempt(pool, {
        learnerId: LEARNER_ID,
        attemptId: ccarfAttemptId,
        targetReleaseId: CCARF_RELEASE_ID,
        examId: 'ccar-f',
        includeExamParam: true,
      });
      const demofRound = await startFixRoundForAttempt(pool, {
        learnerId: LEARNER_ID,
        attemptId: demofAttemptId,
        targetReleaseId: DEMOF_RELEASE_ID,
        examId: 'demo-f',
        includeExamParam: true,
      });
      expect(ccarfRound.ok).toBe(true);
      expect(demofRound.ok).toBe(true);
      if (!ccarfRound.ok || !demofRound.ok) {
        throw new Error('Expected both Fix Rounds to open concurrently');
      }

      expect((await getActiveFixRoundForLearner(pool, LEARNER_ID, 'ccar-f'))?.roundId).toBe(
        ccarfRound.round.roundId
      );
      expect((await getActiveFixRoundForLearner(pool, LEARNER_ID, 'demo-f'))?.roundId).toBe(
        demofRound.round.roundId
      );

      // Queue one missed recall question per exam, advance to the next day, and open BOTH daily sets simultaneously.
      await recordLessonQuizMiss({
        learnerId: LEARNER_ID,
        lessonId: 'topic-1-1-lesson-1',
        beatId: 'beat_1',
        quizAssetId: 'quiz_0037_ccarf',
        now: clock.now(),
      });
      await recordLessonQuizMiss({
        learnerId: LEARNER_ID,
        lessonId: 'demof-lesson-1',
        beatId: 'beat_1',
        quizAssetId: 'quiz_0037_demof',
        now: clock.now(),
      });

      clock.set('2026-12-30T14:00:00.000Z');
      const ccarfRecall = await getOrCreateDailyRecallSession({
        learnerId: LEARNER_ID,
        examId: 'ccar-f',
        now: clock.now(),
        examContext: {
          examCode: 'ccar-f',
          releaseId: CCARF_RELEASE_ID,
          namespace: CCARF_NAMESPACE,
        },
      });
      const demofRecall = await getOrCreateDailyRecallSession({
        learnerId: LEARNER_ID,
        examId: 'demo-f',
        now: clock.now(),
        examContext: {
          examCode: 'demo-f',
          releaseId: DEMOF_RELEASE_ID,
          namespace: DEMOF_NAMESPACE,
        },
      });
      expect(ccarfRecall).not.toBeNull();
      expect(demofRecall).not.toBeNull();
      expect(ccarfRecall!.examId).toBe('ccar-f');
      expect(demofRecall!.examId).toBe('demo-f');
      expect(ccarfRecall!.dailySessionId).not.toBe(demofRecall!.dailySessionId);
      expect(ccarfRecall!.sessionId).not.toBe(demofRecall!.sessionId);

      // Repeat call for either exam returns the same session idempotently.
      const demofRecallAgain = await getOrCreateDailyRecallSession({
        learnerId: LEARNER_ID,
        examId: 'demo-f',
        now: clock.now(),
        examContext: {
          examCode: 'demo-f',
          releaseId: DEMOF_RELEASE_ID,
          namespace: DEMOF_NAMESPACE,
        },
      });
      expect(demofRecallAgain?.dailySessionId).toBe(demofRecall!.dailySessionId);
      expect(demofRecallAgain?.sessionId).toBe(demofRecall!.sessionId);
    } finally {
      resetAllTestAdapters();
      await closeDbPools();
      if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDbUrl;
      if (prevDbUnpooled === undefined) delete process.env.DATABASE_URL_UNPOOLED;
      else process.env.DATABASE_URL_UNPOOLED = prevDbUnpooled;
    }
  });

  it.each([
    ['fix_rounds', 'LOCK TABLE fix_rounds IN ROW EXCLUSIVE MODE'],
    ['tutor_sessions', 'LOCK TABLE tutor_sessions IN ROW EXCLUSIVE MODE'],
    ['recall_daily_sessions', 'LOCK TABLE recall_daily_sessions IN ROW EXCLUSIVE MODE'],
  ])(
    'enforces 500ms lock_timeout when %s is busy, rolls back cleanly, and succeeds on retry',
    async (_table, holdLockSql) => {
      await blocker.query('BEGIN');
      await blocker.query(holdLockSql);

      const startedAt = Date.now();
      const err = await apply0037().then(
        () => null,
        (e: { code?: string }) => e
      );
      const elapsedMs = Date.now() - startedAt;
      await blocker.query('ROLLBACK');

      expect(err).not.toBeNull();
      expect(err?.code).toBe(LOCK_NOT_AVAILABLE);
      expect(elapsedMs).toBeGreaterThanOrEqual(400);
      expect(elapsedMs).toBeLessThan(2_500);

      // Zero partial drops: all three legacy keys remain intact and 0037 is not recorded.
      const remaining = await client.query<{ name: string }>(
        `SELECT indexname AS name
           FROM pg_indexes
          WHERE schemaname = 'public'
            AND indexname IN (
              'fix_rounds_one_open_per_learner_idx',
              'uq_tutor_sessions_learner_recall_date',
              'recall_daily_sessions_learner_id_local_date_key'
            )
          UNION ALL
         SELECT conname AS name
           FROM pg_constraint
          WHERE conrelid = 'recall_daily_sessions'::regclass
            AND conname = 'recall_daily_sessions_learner_id_local_date_key'
          UNION ALL
         SELECT version AS name
           FROM schema_migrations
          WHERE version = $1
          ORDER BY name`,
        [MIGRATION_0037]
      );
      expect(remaining.rows.map((r) => r.name)).toEqual([
        'fix_rounds_one_open_per_learner_idx',
        'recall_daily_sessions_learner_id_local_date_key',
        'recall_daily_sessions_learner_id_local_date_key',
        'uq_tutor_sessions_learner_recall_date',
      ]);

      // Retry after blocker releases succeeds cleanly.
      const retry = await apply0037();
      expect(retry.applied).toEqual([MIGRATION_0037]);
    }
  );
});
