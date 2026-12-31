import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '@/lib/db/migrate';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');
const MIGRATION_0034 = '0034_shared_lessons_and_learner_label.sql';

const PG_NOT_NULL_VIOLATION = '23502';
const PG_CHECK_VIOLATION = '23514';
const PG_LOCK_NOT_AVAILABLE = '55P03';

const PRIOR_APPROVAL_TARGET_TYPES = [
  'lesson',
  'item',
  'scenario',
  'topic_test',
  'mock_exam',
  'guide_differences',
  'exam_words',
] as const;

const ALL_APPROVAL_TARGET_TYPES = [...PRIOR_APPROVAL_TARGET_TYPES, 'shared_lesson'] as const;

async function expectPgErrorCode(promise: Promise<unknown>, expectedCode: string): Promise<void> {
  try {
    await promise;
    expect.unreachable(`Expected PostgreSQL error ${expectedCode}, but query succeeded`);
  } catch (err) {
    const pgErr = err as { code?: string; message?: string };
    expect(pgErr.code, pgErr.message).toBe(expectedCode);
  }
}

async function seedReleaseHierarchy(
  client: Client,
  params: {
    releaseId: string;
    examId?: string;
    courseId?: string;
    domainId?: string;
    topicId?: string;
  }
): Promise<{
  releaseId: string;
  courseId: string;
  domainId: string;
  topicId: string;
}> {
  const examId = params.examId ?? 'ccar-f';
  const courseId = params.courseId ?? `${examId}-course`;
  const domainId = params.domainId ?? `${examId}-d1`;
  const topicId = params.topicId ?? `${examId}-t1`;

  await client.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, exam_id)
     VALUES ($1, $2, 'v1', '{}'::jsonb, $3)`,
    [params.releaseId, `hash_${params.releaseId}`, examId]
  );

  await client.query(
    `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version)
     VALUES ($1, $2, 'Test Course', $3, '1.2')`,
    [params.releaseId, courseId, examId]
  );

  await client.query(
    `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
     VALUES ($1, $2, $3, 'Domain 1', 100, 1)`,
    [params.releaseId, domainId, courseId]
  );

  await client.query(
    `INSERT INTO topics (content_release_id, topic_id, domain_id, title, display_order)
     VALUES ($1, $2, $3, 'Topic 1', 1)`,
    [params.releaseId, topicId, domainId]
  );

  return { releaseId: params.releaseId, courseId, domainId, topicId };
}

describe('migration 0034: shared lessons, learner_label, and shared_lesson approvals', () => {
  let priorMigrationsDir: string;
  let targetMigrationsDir: string;
  let db: IsolatedTestDatabase;
  let client: Client;

  beforeAll(async () => {
    priorMigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-pre-0034-'));
    targetMigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-0034-'));

    const files = (await fs.readdir(MIGRATIONS_DIR))
      .filter((name) => name.endsWith('.sql') && name <= MIGRATION_0034)
      .sort((a, b) => a.localeCompare(b));

    expect(files).toContain(MIGRATION_0034);

    for (const name of files) {
      const source = path.join(MIGRATIONS_DIR, name);
      await fs.copyFile(source, path.join(targetMigrationsDir, name));
      if (name !== MIGRATION_0034) {
        await fs.copyFile(source, path.join(priorMigrationsDir, name));
      }
    }
  });

  afterAll(async () => {
    await fs.rm(priorMigrationsDir, { recursive: true, force: true });
    await fs.rm(targetMigrationsDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    db = await createIsolatedTestDatabase('mig_0034');
    client = new Client({ connectionString: db.connectionString });
    await client.connect();
  });

  afterEach(async () => {
    await client.end();
    await db.drop();
  });

  it('adds zero new tables, preserves existing rows untouched, and is idempotent on re-run', async () => {
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: priorMigrationsDir,
    });

    const seeded = await seedReleaseHierarchy(client, {
      releaseId: 'rel_pre_0034',
      examId: 'ccar-f',
    });

    await client.query(
      `INSERT INTO task_statements (
         content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order
       ) VALUES ($1, '1.1', $2, 'Task Statement 1.1', 'Pre-0034 description', '1.2', 1)`,
      [seeded.releaseId, seeded.domainId]
    );

    await client.query(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug, display_order, blueprint_json, content_sha256
       ) VALUES ($1, '1.1.1', $2, 'Pre-0034 Lesson', 'pre-0034-lesson', 1, '{}'::jsonb, 'sha_pre_0034')`,
      [seeded.releaseId, seeded.topicId]
    );

    for (const targetType of PRIOR_APPROVAL_TARGET_TYPES) {
      await client.query(
        `INSERT INTO content_approvals (
           content_release_id, target_type, target_id, content_sha256, approved_by, approved_at
         ) VALUES ($1, $2, $3, 'sha_existing', 'reviewer', now())`,
        [seeded.releaseId, targetType, `existing_${targetType}`]
      );
    }

    // Confirm pre-0034 rejects 'shared_lesson' in content_approvals.
    await expectPgErrorCode(
      client.query(
        `INSERT INTO content_approvals (
           content_release_id, target_type, target_id, content_sha256, approved_by, approved_at
         ) VALUES ($1, 'shared_lesson', '1.1.1', 'sha_shared', 'reviewer', now())`,
        [seeded.releaseId]
      ),
      PG_CHECK_VIOLATION
    );

    const tablesBefore = (
      await client.query<{ table_name: string }>(
        `SELECT table_name
           FROM information_schema.tables
          WHERE table_schema = 'public'
          ORDER BY table_name`
      )
    ).rows.map((r) => r.table_name);

    const first = await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: targetMigrationsDir,
    });
    expect(first.applied).toEqual([MIGRATION_0034]);

    const tablesAfter = (
      await client.query<{ table_name: string }>(
        `SELECT table_name
           FROM information_schema.tables
          WHERE table_schema = 'public'
          ORDER BY table_name`
      )
    ).rows.map((r) => r.table_name);
    expect(tablesAfter).toEqual(tablesBefore);

    // Second runMigrations call applies 0 migrations.
    const second = await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: targetMigrationsDir,
    });
    expect(second.applied).toEqual([]);
    expect(second.skipped).toContain(MIGRATION_0034);

    // Verify exact column types and nullability for every column added by 0034.
    const addedColumns = await client.query<{
      table_name: string;
      column_name: string;
      data_type: string;
      is_nullable: string;
    }>(
      `SELECT table_name, column_name, data_type, is_nullable
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND (
            (table_name = 'lessons' AND column_name IN ('home_exam_id', 'course_fit_json'))
            OR (table_name = 'task_statements' AND column_name = 'learner_label')
          )
        ORDER BY table_name, column_name`
    );
    expect(addedColumns.rows).toEqual([
      { table_name: 'lessons', column_name: 'course_fit_json', data_type: 'jsonb', is_nullable: 'YES' },
      { table_name: 'lessons', column_name: 'home_exam_id', data_type: 'text', is_nullable: 'YES' },
      { table_name: 'task_statements', column_name: 'learner_label', data_type: 'text', is_nullable: 'YES' },
    ]);

    // Existing pre-0034 rows keep NULLs and experience zero row UPDATEs (xmax = 0).
    const lessonRow = await client.query<{
      home_exam_id: string | null;
      course_fit_json: unknown;
      xmax_text: string;
    }>(
      `SELECT home_exam_id, course_fit_json, xmax::text AS xmax_text
         FROM lessons
        WHERE content_release_id = $1 AND lesson_id = '1.1.1'`,
      [seeded.releaseId]
    );
    expect(lessonRow.rows).toEqual([
      { home_exam_id: null, course_fit_json: null, xmax_text: '0' },
    ]);

    const tsRow = await client.query<{
      learner_label: string | null;
      xmax_text: string;
    }>(
      `SELECT learner_label, xmax::text AS xmax_text
         FROM task_statements
        WHERE content_release_id = $1 AND task_statement_id = '1.1'`,
      [seeded.releaseId]
    );
    expect(tsRow.rows).toEqual([{ learner_label: null, xmax_text: '0' }]);

    const approvalsRows = await client.query<{ target_type: string; xmax_text: string }>(
      `SELECT target_type, xmax::text AS xmax_text
         FROM content_approvals
        WHERE content_release_id = $1
        ORDER BY target_type`,
      [seeded.releaseId]
    );
    expect(approvalsRows.rows.length).toBe(PRIOR_APPROVAL_TARGET_TYPES.length);
    for (const row of approvalsRows.rows) {
      expect(row.xmax_text).toBe('0');
    }

    // Direct SQL re-execution inside a transaction is a no-op and does not leak lock_timeout.
    const snapshotSchema = async () =>
      (
        await client.query<{ item: string }>(
          `SELECT 'col:' || table_name || '.' || column_name || ':' || data_type || ':' || is_nullable AS item
             FROM information_schema.columns
            WHERE table_schema = 'public'
            UNION ALL
           SELECT 'con:' || conrelid::regclass::text || '.' || conname || ':' || pg_get_constraintdef(oid) AS item
             FROM pg_constraint
            WHERE connamespace = 'public'::regnamespace
            ORDER BY item`
        )
      ).rows.map((r) => r.item);

    const schemaBeforeRerun = await snapshotSchema();
    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, MIGRATION_0034), 'utf8');
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');

    expect(await snapshotSchema()).toEqual(schemaBeforeRerun);

    const lockTimeoutAfter = await client.query<{ lock_timeout: string }>('SHOW lock_timeout');
    expect(lockTimeoutAfter.rows[0].lock_timeout).toBe('0');
  });

  it.each([
    ['lessons', 'SELECT COUNT(*) FROM lessons'],
    ['task_statements', 'SELECT COUNT(*) FROM task_statements'],
    ['content_approvals', 'SELECT COUNT(*) FROM content_approvals'],
  ])(
    'enforces 500ms lock_timeout when %s is busy, rolls back cleanly, and applies on retry',
    async (_table, holdLockSql) => {
      await runMigrations({
        connectionString: db.connectionString,
        migrationsDir: priorMigrationsDir,
      });

      const blocker = new Client({ connectionString: db.connectionString });
      await blocker.connect();
      try {
        await blocker.query('BEGIN');
        await blocker.query(holdLockSql);

        const startedAt = Date.now();
        const outcome = await Promise.race([
          runMigrations({
            connectionString: db.connectionString,
            migrationsDir: targetMigrationsDir,
          }).then(
            (res) => ({ kind: 'applied' as const, applied: res.applied }),
            (err: { code?: string; message?: string }) => ({
              kind: 'error' as const,
              code: err.code ?? 'unknown',
              message: err.message ?? '',
            })
          ),
          new Promise<{ kind: 'timeout' }>((resolve) =>
            setTimeout(() => resolve({ kind: 'timeout' }), 3_000)
          ),
        ]);
        const elapsedMs = Date.now() - startedAt;

        await blocker.query('ROLLBACK');

        expect(outcome).toMatchObject({ kind: 'error', code: PG_LOCK_NOT_AVAILABLE });
        expect(elapsedMs).toBeGreaterThanOrEqual(400);
        expect(elapsedMs).toBeLessThan(2_500);

        // Zero partial columns, constraints, or schema_migrations entries remain after rollback.
        const leftovers = await client.query<{ marker: string }>(
          `SELECT table_name || '.' || column_name AS marker
             FROM information_schema.columns
            WHERE table_schema = 'public'
              AND (
                (table_name = 'lessons' AND column_name IN ('home_exam_id', 'course_fit_json'))
                OR (table_name = 'task_statements' AND column_name = 'learner_label')
              )
            UNION ALL
           SELECT conname AS marker
             FROM pg_constraint
            WHERE conrelid = 'lessons'::regclass
              AND conname = 'lessons_home_exam_course_fit_check'
            UNION ALL
           SELECT version AS marker
             FROM schema_migrations
            WHERE version = $1`,
          [MIGRATION_0034]
        );
        expect(leftovers.rows).toEqual([]);

        const approvalCheck = await client.query<{ def: string }>(
          `SELECT pg_get_constraintdef(oid) AS def
             FROM pg_constraint
            WHERE conrelid = 'content_approvals'::regclass
              AND conname = 'content_approvals_target_type_check'`
        );
        expect(approvalCheck.rowCount).toBe(1);
        expect(approvalCheck.rows[0].def).not.toContain('shared_lesson');

        // Retrying after the blocker clears succeeds cleanly.
        const retry = await runMigrations({
          connectionString: db.connectionString,
          migrationsDir: targetMigrationsDir,
        });
        expect(retry.applied).toEqual([MIGRATION_0034]);
      } finally {
        await blocker.end();
      }
    }
  );

  it('enforces paired lessons.home_exam_id and lessons.course_fit_json on INSERT and UPDATE', async () => {
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: targetMigrationsDir,
    });

    const seeded = await seedReleaseHierarchy(client, {
      releaseId: 'rel_ccdv_lessons',
      examId: 'ccdv-f',
    });

    // Pre-0034 INSERT omitting both columns defaults both to NULL and succeeds.
    await client.query(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug, display_order, blueprint_json, content_sha256
       ) VALUES ($1, 'ccdv-f:1.1.1', $2, 'Own Lesson', 'own-lesson', 1, '{}'::jsonb, 'sha_own')`,
      [seeded.releaseId, seeded.topicId]
    );

    // Explicit both NULL succeeds.
    await client.query(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug, display_order, blueprint_json, content_sha256,
         home_exam_id, course_fit_json
       ) VALUES ($1, 'ccdv-f:1.1.2', $2, 'Own Lesson Explicit Null', 'own-lesson-null', 2, '{}'::jsonb, 'sha_own_2', NULL, NULL)`,
      [seeded.releaseId, seeded.topicId]
    );

    // Both set succeeds and preserves JSONB payload.
    const courseFit = {
      skills: ['ccdv-f:1.1'],
      sentences: [
        {
          step: 'beat-1',
          home_says: 'the exam',
          this_exam_says: 'Developer Foundations',
        },
      ],
    };
    await client.query(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug, display_order, blueprint_json, content_sha256,
         home_exam_id, course_fit_json
       ) VALUES ($1, '1.1.1', $2, 'Shared Copy', 'shared-copy', 3, '{}'::jsonb, 'sha_home', 'ccar-f', $3::jsonb)`,
      [seeded.releaseId, seeded.topicId, JSON.stringify(courseFit)]
    );

    const storedCopy = await client.query<{
      home_exam_id: string | null;
      course_fit_json: unknown;
    }>(
      `SELECT home_exam_id, course_fit_json
         FROM lessons
        WHERE content_release_id = $1 AND lesson_id = '1.1.1'`,
      [seeded.releaseId]
    );
    expect(storedCopy.rows).toEqual([
      { home_exam_id: 'ccar-f', course_fit_json: courseFit },
    ]);

    // Rejects INSERT with only home_exam_id set (course_fit_json NULL).
    await expectPgErrorCode(
      client.query(
        `INSERT INTO lessons (
           content_release_id, lesson_id, topic_id, title, slug, display_order, blueprint_json, content_sha256,
           home_exam_id, course_fit_json
         ) VALUES ($1, 'bad-home-only', $2, 'Bad', 'bad-home-only', 4, '{}'::jsonb, 'sha_bad', 'ccar-f', NULL)`,
        [seeded.releaseId, seeded.topicId]
      ),
      PG_CHECK_VIOLATION
    );

    // Rejects INSERT with only course_fit_json set (home_exam_id NULL).
    await expectPgErrorCode(
      client.query(
        `INSERT INTO lessons (
           content_release_id, lesson_id, topic_id, title, slug, display_order, blueprint_json, content_sha256,
           home_exam_id, course_fit_json
         ) VALUES ($1, 'bad-fit-only', $2, 'Bad', 'bad-fit-only', 5, '{}'::jsonb, 'sha_bad', NULL, '{"skills":["ccdv-f:1.1"],"sentences":[]}'::jsonb)`,
        [seeded.releaseId, seeded.topicId]
      ),
      PG_CHECK_VIOLATION
    );

    // Rejects UPDATE setting only home_exam_id on an own Lesson.
    await expectPgErrorCode(
      client.query(
        `UPDATE lessons
            SET home_exam_id = 'ccar-f'
          WHERE content_release_id = $1 AND lesson_id = 'ccdv-f:1.1.1'`,
        [seeded.releaseId]
      ),
      PG_CHECK_VIOLATION
    );

    // Rejects UPDATE setting only course_fit_json on an own Lesson.
    await expectPgErrorCode(
      client.query(
        `UPDATE lessons
            SET course_fit_json = '{"skills":["ccdv-f:1.1"],"sentences":[]}'::jsonb
          WHERE content_release_id = $1 AND lesson_id = 'ccdv-f:1.1.1'`,
        [seeded.releaseId]
      ),
      PG_CHECK_VIOLATION
    );

    // Rejects UPDATE clearing only home_exam_id on a Shared Lesson copy.
    await expectPgErrorCode(
      client.query(
        `UPDATE lessons
            SET home_exam_id = NULL
          WHERE content_release_id = $1 AND lesson_id = '1.1.1'`,
        [seeded.releaseId]
      ),
      PG_CHECK_VIOLATION
    );

    // Rejects UPDATE clearing only course_fit_json on a Shared Lesson copy.
    await expectPgErrorCode(
      client.query(
        `UPDATE lessons
            SET course_fit_json = NULL
          WHERE content_release_id = $1 AND lesson_id = '1.1.1'`,
        [seeded.releaseId]
      ),
      PG_CHECK_VIOLATION
    );

    // UPDATE setting both or clearing both together succeeds.
    await client.query(
      `UPDATE lessons
          SET home_exam_id = 'ccar-f', course_fit_json = '{"skills":["ccdv-f:1.1"],"sentences":[]}'::jsonb
        WHERE content_release_id = $1 AND lesson_id = 'ccdv-f:1.1.1'`,
      [seeded.releaseId]
    );
    await client.query(
      `UPDATE lessons
          SET home_exam_id = NULL, course_fit_json = NULL
        WHERE content_release_id = $1 AND lesson_id = 'ccdv-f:1.1.1'`,
      [seeded.releaseId]
    );
  });

  it('accepts nullable task_statements.learner_label and preserves pre-0034 inserts', async () => {
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: targetMigrationsDir,
    });

    const seeded = await seedReleaseHierarchy(client, {
      releaseId: 'rel_ts_labels',
      examId: 'ccdv-f',
    });

    // Pre-0034 INSERT omitting learner_label succeeds with NULL.
    await client.query(
      `INSERT INTO task_statements (
         content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order
       ) VALUES ($1, '1.1', $2, 'Legacy TS', 'Architect Foundations skill', '1.2', 1)`,
      [seeded.releaseId, seeded.domainId]
    );

    // Explicit NULL succeeds.
    await client.query(
      `INSERT INTO task_statements (
         content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order, learner_label
       ) VALUES ($1, '1.2', $2, 'Explicit Null TS', 'Architect Foundations skill 2', '1.2', 2, NULL)`,
      [seeded.releaseId, seeded.domainId]
    );

    // Non-null plain learner_label succeeds.
    await client.query(
      `INSERT INTO task_statements (
         content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order, learner_label
       ) VALUES ($1, 'ccdv-f:sdk-streaming', $2, 'SDK Streaming', 'Stream responses with the Messages API', '1.0', 3, 'Messages API streaming & tool loops')`,
      [seeded.releaseId, seeded.domainId]
    );

    const rows = await client.query<{
      task_statement_id: string;
      learner_label: string | null;
    }>(
      `SELECT task_statement_id, learner_label
         FROM task_statements
        WHERE content_release_id = $1
        ORDER BY display_order ASC`,
      [seeded.releaseId]
    );
    expect(rows.rows).toEqual([
      { task_statement_id: '1.1', learner_label: null },
      { task_statement_id: '1.2', learner_label: null },
      { task_statement_id: 'ccdv-f:sdk-streaming', learner_label: 'Messages API streaming & tool loops' },
    ]);

    // Can update learner_label from NULL to text and back to NULL.
    await client.query(
      `UPDATE task_statements
          SET learner_label = 'Updated label'
        WHERE content_release_id = $1 AND task_statement_id = '1.1'`,
      [seeded.releaseId]
    );
    await client.query(
      `UPDATE task_statements
          SET learner_label = NULL
        WHERE content_release_id = $1 AND task_statement_id = '1.1'`,
      [seeded.releaseId]
    );
    const updated = await client.query<{ learner_label: string | null }>(
      `SELECT learner_label
         FROM task_statements
        WHERE content_release_id = $1 AND task_statement_id = '1.1'`,
      [seeded.releaseId]
    );
    expect(updated.rows).toEqual([{ learner_label: null }]);
  });

  it('accepts shared_lesson alongside all 7 prior content_approvals target types and rejects invalid types', async () => {
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: targetMigrationsDir,
    });

    const seeded = await seedReleaseHierarchy(client, {
      releaseId: 'rel_approvals',
      examId: 'ccdv-f',
    });

    for (const targetType of ALL_APPROVAL_TARGET_TYPES) {
      await client.query(
        `INSERT INTO content_approvals (
           content_release_id, target_type, target_id, content_sha256, approved_by, approved_at
         ) VALUES ($1, $2, $3, 'sha_ok', 'reviewer', now())`,
        [seeded.releaseId, targetType, `target_${targetType}`]
      );
    }

    const stored = await client.query<{ target_type: string }>(
      `SELECT target_type
         FROM content_approvals
        WHERE content_release_id = $1
        ORDER BY target_type ASC`,
      [seeded.releaseId]
    );
    expect(stored.rows.map((r) => r.target_type)).toEqual(
      [...ALL_APPROVAL_TARGET_TYPES].sort((a, b) => a.localeCompare(b))
    );

    // Rejects invalid target types.
    for (const invalidType of [
      'shared_lessons',
      'SHARED_LESSON',
      'lesson_asset',
      'course',
      'skill',
      '',
    ]) {
      await expectPgErrorCode(
        client.query(
          `INSERT INTO content_approvals (
             content_release_id, target_type, target_id, content_sha256, approved_by, approved_at
           ) VALUES ($1, $2, 'bad_target', 'sha_bad', 'reviewer', now())`,
          [seeded.releaseId, invalidType]
        ),
        PG_CHECK_VIOLATION
      );
    }

    // Rejects NULL target_type.
    await expectPgErrorCode(
      client.query(
        `INSERT INTO content_approvals (
           content_release_id, target_type, target_id, content_sha256, approved_by, approved_at
         ) VALUES ($1, NULL, 'null_target', 'sha_bad', 'reviewer', now())`,
        [seeded.releaseId]
      ),
      PG_NOT_NULL_VIOLATION
    );

    // Rejects UPDATE to an invalid target_type.
    await expectPgErrorCode(
      client.query(
        `UPDATE content_approvals
            SET target_type = 'invalid_type'
          WHERE content_release_id = $1
            AND target_type = 'shared_lesson'
            AND target_id = 'target_shared_lesson'`,
        [seeded.releaseId]
      ),
      PG_CHECK_VIOLATION
    );
  });

  it('replaces non-canonical legacy target_type CHECK constraints on content_approvals cleanly', async () => {
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: priorMigrationsDir,
    });

    // Simulate a legacy or differently named target_type check constraint before 0034 runs.
    await client.query(
      `ALTER TABLE content_approvals
         RENAME CONSTRAINT content_approvals_target_type_check TO legacy_content_approvals_tt_chk`
    );

    const applied = await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: targetMigrationsDir,
    });
    expect(applied.applied).toEqual([MIGRATION_0034]);

    const constraints = await client.query<{ conname: string; def: string }>(
      `SELECT conname, pg_get_constraintdef(oid) AS def
         FROM pg_constraint
        WHERE conrelid = 'content_approvals'::regclass
          AND contype = 'c'
          AND pg_get_constraintdef(oid) ILIKE '%target_type%'`
    );
    expect(constraints.rows).toHaveLength(1);
    expect(constraints.rows[0].conname).toBe('content_approvals_target_type_check');
    expect(constraints.rows[0].def).toContain("'shared_lesson'");
  });
});
