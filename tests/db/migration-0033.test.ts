import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '@/lib/db/migrate';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');
const MIGRATION_0033 = '0033_per_exam_live_releases.sql';

const PG_NOT_NULL_VIOLATION = '23502';
const PG_FOREIGN_KEY_VIOLATION = '23503';
const PG_UNIQUE_VIOLATION = '23505';
const PG_CHECK_VIOLATION = '23514';
const PG_LOCK_NOT_AVAILABLE = '55P03';

async function expectPgErrorCode(promise: Promise<unknown>, expectedCode: string): Promise<void> {
  try {
    await promise;
    expect.unreachable(`Expected PostgreSQL error ${expectedCode}, but query succeeded`);
  } catch (err) {
    const pgErr = err as { code?: string; message?: string };
    expect(pgErr.code, pgErr.message).toBe(expectedCode);
  }
}

async function seedReleaseAndPair(
  client: Client,
  params: {
    releaseId: string;
    namespace: string;
    examId?: string;
  }
): Promise<void> {
  const manifestHash = `hash_${params.releaseId}`;
  if (params.examId === undefined) {
    await client.query(
      `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json)
       VALUES ($1, $2, 'v1', '{}'::jsonb)`,
      [params.releaseId, manifestHash]
    );
  } else {
    await client.query(
      `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, exam_id)
       VALUES ($1, $2, 'v1', '{}'::jsonb, $3)`,
      [params.releaseId, manifestHash, params.examId]
    );
  }

  await client.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace)
     VALUES ($1, $2)`,
    [params.releaseId, params.namespace]
  );
}

describe('migration 0033: per-exam live releases & hidden-course schema', () => {
  let priorMigrationsDir: string;
  let targetMigrationsDir: string;
  let db: IsolatedTestDatabase;
  let client: Client;

  beforeAll(async () => {
    priorMigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-pre-0033-'));
    targetMigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-0033-'));

    const files = (await fs.readdir(MIGRATIONS_DIR))
      .filter((name) => name.endsWith('.sql') && name <= MIGRATION_0033)
      .sort((a, b) => a.localeCompare(b));

    expect(files).toContain(MIGRATION_0033);

    for (const name of files) {
      const source = path.join(MIGRATIONS_DIR, name);
      await fs.copyFile(source, path.join(targetMigrationsDir, name));
      if (name !== MIGRATION_0033) {
        await fs.copyFile(source, path.join(priorMigrationsDir, name));
      }
    }
  });

  afterAll(async () => {
    await fs.rm(priorMigrationsDir, { recursive: true, force: true });
    await fs.rm(targetMigrationsDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    db = await createIsolatedTestDatabase('mig_0033');
    client = new Client({ connectionString: db.connectionString });
    await client.connect();
  });

  afterEach(async () => {
    await client.end();
    await db.drop();
  });

  it('adds zero new tables, preserves existing row 1 without updating it, and is idempotent on re-run', async () => {
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: priorMigrationsDir,
    });

    // Seed pre-0033 state: an Architect Foundations release, active row 1, and a learner.
    await seedReleaseAndPair(client, {
      releaseId: 'rel_ccar_pre_0033',
      namespace: 'ns_ccar_pre_0033',
    });
    await client.query(
      `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, activated_by)
       VALUES (1, 'rel_ccar_pre_0033', 'ns_ccar_pre_0033', 'pre-0033-deploy')`
    );
    await client.query(
      `INSERT INTO learners (workos_user_id, email)
       VALUES ('wos_pre_0033', 'pre0033@example.com')`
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
    expect(first.applied).toEqual([MIGRATION_0033]);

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
    expect(second.skipped).toContain(MIGRATION_0033);

    // Existing pre-0033 content_releases row defaults to 'ccar-f'.
    const releaseRow = await client.query<{ exam_id: string }>(
      `SELECT exam_id FROM content_releases WHERE id = 'rel_ccar_pre_0033'`
    );
    expect(releaseRow.rows).toEqual([{ exam_id: 'ccar-f' }]);

    // Existing row 1 defaults exam_id to 'ccar-f' and keeps live_since unbackfilled (zero row UPDATEs).
    const activeRow = await client.query<{
      singleton_id: number;
      exam_id: string;
      live_since: Date | null;
      live_changed_by: string | null;
      live_reason: string | null;
      xmax_text: string;
    }>(
      `SELECT singleton_id, exam_id, live_since, live_changed_by, live_reason, xmax::text AS xmax_text
         FROM active_release
        WHERE singleton_id = 1`
    );
    expect(activeRow.rows).toEqual([
      {
        singleton_id: 1,
        exam_id: 'ccar-f',
        live_since: null,
        live_changed_by: null,
        live_reason: null,
        xmax_text: '0',
      },
    ]);

    // Verify exact column types and nullability for every column added by 0033.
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
            (table_name = 'content_releases' AND column_name = 'exam_id')
            OR (table_name = 'active_release' AND column_name IN ('exam_id', 'live_since', 'live_changed_by', 'live_reason'))
            OR (table_name = 'learners' AND column_name IN ('chosen_exam_id', 'can_open_hidden_courses'))
          )
        ORDER BY table_name, column_name`
    );
    expect(addedColumns.rows).toEqual([
      { table_name: 'active_release', column_name: 'exam_id', data_type: 'text', is_nullable: 'NO' },
      { table_name: 'active_release', column_name: 'live_changed_by', data_type: 'text', is_nullable: 'YES' },
      { table_name: 'active_release', column_name: 'live_reason', data_type: 'text', is_nullable: 'YES' },
      { table_name: 'active_release', column_name: 'live_since', data_type: 'timestamp with time zone', is_nullable: 'YES' },
      { table_name: 'content_releases', column_name: 'exam_id', data_type: 'text', is_nullable: 'NO' },
      { table_name: 'learners', column_name: 'can_open_hidden_courses', data_type: 'boolean', is_nullable: 'NO' },
      { table_name: 'learners', column_name: 'chosen_exam_id', data_type: 'text', is_nullable: 'YES' },
    ]);

    // Legacy single-row check constraint is dropped.
    const droppedCheck = await client.query(
      `SELECT 1
         FROM pg_constraint
        WHERE conrelid = 'active_release'::regclass
          AND conname = 'active_release_singleton_id_check'`
    );
    expect(droppedCheck.rowCount).toBe(0);

    // Existing pre-0033 learner row gets NULL chosen_exam_id and false can_open_hidden_courses.
    const learnerRow = await client.query<{
      chosen_exam_id: string | null;
      can_open_hidden_courses: boolean;
    }>(
      `SELECT chosen_exam_id, can_open_hidden_courses
         FROM learners
        WHERE workos_user_id = 'wos_pre_0033'`
    );
    expect(learnerRow.rows).toEqual([
      {
        chosen_exam_id: null,
        can_open_hidden_courses: false,
      },
    ]);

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
    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, MIGRATION_0033), 'utf8');
    await client.query('BEGIN');
    await client.query(sql);
    await client.query('COMMIT');

    expect(await snapshotSchema()).toEqual(schemaBeforeRerun);

    const lockTimeoutAfter = await client.query<{ lock_timeout: string }>('SHOW lock_timeout');
    expect(lockTimeoutAfter.rows[0].lock_timeout).toBe('0');
  });

  it.each([
    ['content_releases', 'SELECT COUNT(*) FROM content_releases'],
    ['active_release', 'SELECT COUNT(*) FROM active_release'],
    ['learners', 'SELECT COUNT(*) FROM learners'],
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
                (table_name = 'content_releases' AND column_name = 'exam_id')
                OR (table_name = 'active_release' AND column_name IN ('exam_id', 'live_since', 'live_changed_by', 'live_reason'))
                OR (table_name = 'learners' AND column_name IN ('chosen_exam_id', 'can_open_hidden_courses'))
              )
            UNION ALL
           SELECT version AS marker
             FROM schema_migrations
            WHERE version = $1`,
          [MIGRATION_0033]
        );
        expect(leftovers.rows).toEqual([]);

        const legacyCheck = await client.query(
          `SELECT 1
             FROM pg_constraint
            WHERE conrelid = 'active_release'::regclass
              AND conname = 'active_release_singleton_id_check'`
        );
        expect(legacyCheck.rowCount).toBe(1);

        // Retrying after the blocker clears succeeds cleanly.
        const retry = await runMigrations({
          connectionString: db.connectionString,
          migrationsDir: targetMigrationsDir,
        });
        expect(retry.applied).toEqual([MIGRATION_0033]);
      } finally {
        await blocker.end();
      }
    }
  );

  it('enforces content_releases.exam_id format, non-nullability, and default', async () => {
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: targetMigrationsDir,
    });

    // Default exam_id is 'ccar-f'.
    await seedReleaseAndPair(client, { releaseId: 'rel_default', namespace: 'ns_default' });
    const defRes = await client.query<{ exam_id: string }>(
      `SELECT exam_id FROM content_releases WHERE id = 'rel_default'`
    );
    expect(defRes.rows[0].exam_id).toBe('ccar-f');

    // Valid exam_id values matching ^[a-z]{4,5}-[fp]$ succeed.
    for (const validExamId of ['ccar-f', 'ccdv-f', 'ccar-p', 'ccdv-p', 'demo-f', 'abcde-p']) {
      await seedReleaseAndPair(client, {
        releaseId: `rel_valid_${validExamId}`,
        namespace: `ns_valid_${validExamId}`,
        examId: validExamId,
      });
    }

    // Invalid exam_id formats are rejected.
    for (const invalidExamId of [
      'CCAR-F',
      'cca-f',
      'abcdef-f',
      'ccar-x',
      'ccar-fp',
      'ccar_f',
      '',
      'ccar-f\n',
      '1234-f',
    ]) {
      await expectPgErrorCode(
        client.query(
          `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, exam_id)
           VALUES ($1, $2, 'v1', '{}'::jsonb, $3)`,
          [`rel_invalid_${Buffer.from(invalidExamId).toString('hex')}`, 'h_bad', invalidExamId]
        ),
        PG_CHECK_VIOLATION
      );
    }

    // NULL exam_id is rejected.
    await expectPgErrorCode(
      client.query(
        `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, exam_id)
         VALUES ('rel_null_exam', 'h_null', 'v1', '{}'::jsonb, NULL)`
      ),
      PG_NOT_NULL_VIOLATION
    );
  });

  it('enforces row-1 ccar-f exclusivity, per-exam uniqueness, and cross-exam FK integrity on active_release', async () => {
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: targetMigrationsDir,
    });

    await seedReleaseAndPair(client, {
      releaseId: 'rel_ccar_1',
      namespace: 'ns_ccar_1',
      examId: 'ccar-f',
    });
    await seedReleaseAndPair(client, {
      releaseId: 'rel_ccdv_1',
      namespace: 'ns_ccdv_1',
      examId: 'ccdv-f',
    });
    await seedReleaseAndPair(client, {
      releaseId: 'rel_demo_1',
      namespace: 'ns_demo_1',
      examId: 'demo-f',
    });

    // Rejects NULL exam_id on active_release.
    await expectPgErrorCode(
      client.query(
        `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, exam_id)
         VALUES (2, 'rel_ccdv_1', 'ns_ccdv_1', NULL)`
      ),
      PG_NOT_NULL_VIOLATION
    );

    // Rejects putting a non-ccar-f exam in row 1 (even when row 1 is empty).
    await expectPgErrorCode(
      client.query(
        `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, exam_id)
         VALUES (1, 'rel_ccdv_1', 'ns_ccdv_1', 'ccdv-f')`
      ),
      PG_CHECK_VIOLATION
    );

    // Rejects putting ccar-f in a row other than 1.
    await expectPgErrorCode(
      client.query(
        `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, exam_id)
         VALUES (2, 'rel_ccar_1', 'ns_ccar_1', 'ccar-f')`
      ),
      PG_CHECK_VIOLATION
    );

    // Rejects pointing row 1 (ccar-f) at another exam's content_releases row.
    await expectPgErrorCode(
      client.query(
        `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, exam_id)
         VALUES (1, 'rel_ccdv_1', 'ns_ccdv_1', 'ccar-f')`
      ),
      PG_FOREIGN_KEY_VIOLATION
    );

    // Rejects pointing a non-row-1 exam at a ccar-f content_releases row.
    await expectPgErrorCode(
      client.query(
        `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, exam_id)
         VALUES (2, 'rel_ccar_1', 'ns_ccar_1', 'ccdv-f')`
      ),
      PG_FOREIGN_KEY_VIOLATION
    );

    // Valid activations for ccar-f (row 1), ccdv-f (row 2), and demo-f (row 90) succeed.
    await client.query(
      `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, exam_id)
       VALUES (1, 'rel_ccar_1', 'ns_ccar_1', 'ccar-f')`
    );
    await client.query(
      `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, exam_id)
       VALUES (2, 'rel_ccdv_1', 'ns_ccdv_1', 'ccdv-f')`
    );
    await client.query(
      `INSERT INTO active_release (
         singleton_id, content_release_id, pinecone_namespace, exam_id,
         live_since, live_changed_by, live_reason
       )
       VALUES (90, 'rel_demo_1', 'ns_demo_1', 'demo-f', now(), 'ops-bot', 'Initial open')`
    );

    // Rejects inserting a second active_release row for an already-active exam_id.
    await expectPgErrorCode(
      client.query(
        `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, exam_id)
         VALUES (3, 'rel_ccdv_1', 'ns_ccdv_1', 'ccdv-f')`
      ),
      PG_UNIQUE_VIOLATION
    );

    // Rejects updating row 1 to a non-ccar-f release or exam.
    await expectPgErrorCode(
      client.query(
        `UPDATE active_release
            SET content_release_id = 'rel_ccdv_1', pinecone_namespace = 'ns_ccdv_1'
          WHERE singleton_id = 1`
      ),
      PG_FOREIGN_KEY_VIOLATION
    );
    await expectPgErrorCode(
      client.query(
        `UPDATE active_release
            SET exam_id = 'ccdv-f', content_release_id = 'rel_ccdv_1', pinecone_namespace = 'ns_ccdv_1'
          WHERE singleton_id = 1`
      ),
      PG_CHECK_VIOLATION
    );

    // Rejects updating row 2 (ccdv-f) to point at demo-f's release.
    await expectPgErrorCode(
      client.query(
        `UPDATE active_release
            SET content_release_id = 'rel_demo_1', pinecone_namespace = 'ns_demo_1'
          WHERE singleton_id = 2`
      ),
      PG_FOREIGN_KEY_VIOLATION
    );

    // Rejects mutating content_releases.exam_id while referenced by active_release.
    await expectPgErrorCode(
      client.query(`UPDATE content_releases SET exam_id = 'ccar-p' WHERE id = 'rel_ccdv_1'`),
      PG_FOREIGN_KEY_VIOLATION
    );

    // Visibility metadata columns on non-row-1 rows can be populated and cleared cleanly.
    await client.query(
      `UPDATE active_release
          SET live_since = NULL, live_changed_by = 'ops-bot', live_reason = 'Hide for review'
        WHERE singleton_id = 90`
    );
    const demoRow = await client.query<{
      live_since: Date | null;
      live_changed_by: string | null;
      live_reason: string | null;
    }>(
      `SELECT live_since, live_changed_by, live_reason
         FROM active_release
        WHERE singleton_id = 90`
    );
    expect(demoRow.rows).toEqual([
      {
        live_since: null,
        live_changed_by: 'ops-bot',
        live_reason: 'Hide for review',
      },
    ]);
  });

  it('keeps pre-0033 singleton_id = 1 queries and writes seeing only ccar-f with multiple exam rows present', async () => {
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: targetMigrationsDir,
    });

    await seedReleaseAndPair(client, {
      releaseId: 'rel_ccar_v1',
      namespace: 'ns_ccar_v1',
    });
    await seedReleaseAndPair(client, {
      releaseId: 'rel_ccar_v2',
      namespace: 'ns_ccar_v2',
    });
    await seedReleaseAndPair(client, {
      releaseId: 'rel_ccdv_v1',
      namespace: 'ns_ccdv_v1',
      examId: 'ccdv-f',
    });

    // Pre-0033 upsert omits exam_id and live_* columns on row 1.
    await client.query(
      `INSERT INTO active_release (
         singleton_id, content_release_id, pinecone_namespace, activated_by, activated_at
       ) VALUES (1, 'rel_ccar_v1', 'ns_ccar_v1', 'legacy-deploy', now())
       ON CONFLICT (singleton_id) DO UPDATE
         SET content_release_id = EXCLUDED.content_release_id,
             pinecone_namespace = EXCLUDED.pinecone_namespace,
             activated_by = EXCLUDED.activated_by,
             activated_at = now()`
    );

    // Add a second exam row alongside row 1.
    await client.query(
      `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, exam_id)
       VALUES (2, 'rel_ccdv_v1', 'ns_ccdv_v1', 'ccdv-f')`
    );

    // Pre-0033 read query (WHERE singleton_id = 1) sees only ccar-f.
    const legacyRead = await client.query<{
      content_release_id: string;
      pinecone_namespace: string;
      exam_id: string;
    }>(
      `SELECT content_release_id, pinecone_namespace, exam_id
         FROM active_release
        WHERE singleton_id = 1`
    );
    expect(legacyRead.rows).toEqual([
      {
        content_release_id: 'rel_ccar_v1',
        pinecone_namespace: 'ns_ccar_v1',
        exam_id: 'ccar-f',
      },
    ]);

    // Pre-0033 update on row 1 switches ccar-f without touching row 2 (ccdv-f).
    await client.query(
      `INSERT INTO active_release (
         singleton_id, content_release_id, pinecone_namespace, activated_by, activated_at
       ) VALUES (1, 'rel_ccar_v2', 'ns_ccar_v2', 'legacy-deploy', now())
       ON CONFLICT (singleton_id) DO UPDATE
         SET content_release_id = EXCLUDED.content_release_id,
             pinecone_namespace = EXCLUDED.pinecone_namespace,
             activated_by = EXCLUDED.activated_by,
             activated_at = now()`
    );

    const allRows = await client.query<{
      singleton_id: number;
      content_release_id: string;
      exam_id: string;
    }>(
      `SELECT singleton_id, content_release_id, exam_id
         FROM active_release
        ORDER BY singleton_id ASC`
    );
    expect(allRows.rows).toEqual([
      { singleton_id: 1, content_release_id: 'rel_ccar_v2', exam_id: 'ccar-f' },
      { singleton_id: 2, content_release_id: 'rel_ccdv_v1', exam_id: 'ccdv-f' },
    ]);
  });

  it('defaults learners.can_open_hidden_courses to false and learners.chosen_exam_id to NULL', async () => {
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: targetMigrationsDir,
    });

    await client.query(
      `INSERT INTO learners (workos_user_id, email)
       VALUES ('wos_post_0033', 'post0033@example.com')`
    );

    const inserted = await client.query<{
      chosen_exam_id: string | null;
      can_open_hidden_courses: boolean;
    }>(
      `SELECT chosen_exam_id, can_open_hidden_courses
         FROM learners
        WHERE workos_user_id = 'wos_post_0033'`
    );
    expect(inserted.rows).toEqual([
      {
        chosen_exam_id: null,
        can_open_hidden_courses: false,
      },
    ]);

    await client.query(
      `UPDATE learners
          SET chosen_exam_id = 'ccdv-f', can_open_hidden_courses = true
        WHERE workos_user_id = 'wos_post_0033'`
    );

    const updated = await client.query<{
      chosen_exam_id: string | null;
      can_open_hidden_courses: boolean;
    }>(
      `SELECT chosen_exam_id, can_open_hidden_courses
         FROM learners
        WHERE workos_user_id = 'wos_post_0033'`
    );
    expect(updated.rows).toEqual([
      {
        chosen_exam_id: 'ccdv-f',
        can_open_hidden_courses: true,
      },
    ]);

    await expectPgErrorCode(
      client.query(
        `UPDATE learners
            SET can_open_hidden_courses = NULL
          WHERE workos_user_id = 'wos_post_0033'`
      ),
      PG_NOT_NULL_VIOLATION
    );
  });
});
