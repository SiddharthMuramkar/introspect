import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  closeDbPools,
  createUnpooledPool,
  dbQuery,
  getDbPool,
  getMigrationPool,
} from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const execFileAsync = promisify(execFile);

describe('Pooled vs. unpooled DB separation & additive migration runner', () => {
  let dbA: IsolatedTestDatabase;
  let dbB: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    dbA = await createIsolatedTestDatabase('migrate_a');
    dbB = await createIsolatedTestDatabase('migrate_b');
  });

  afterEach(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
  });

  afterAll(async () => {
    await closeDbPools();
    await dbA.drop();
    await dbB.drop();
  });

  it('keeps runtime pooled DB connection strictly separate from direct unpooled migration pool', async () => {
    process.env.DATABASE_URL = dbA.connectionString;
    process.env.DATABASE_URL_UNPOOLED = dbB.connectionString;

    const runtimePool = await getDbPool();
    const migrationPool = await getMigrationPool();

    expect(runtimePool).not.toBe(migrationPool);

    const runtimeDb = await runtimePool.query<{ db: string }>('SELECT current_database() AS db');
    const migrationDb = await migrationPool.query<{ db: string }>(
      'SELECT current_database() AS db'
    );

    expect(runtimeDb.rows[0].db).toBe(dbA.dbName);
    expect(migrationDb.rows[0].db).toBe(dbB.dbName);

    // Unpooled pool MUST NOT silently fall back to pooled DATABASE_URL
    await closeDbPools();
    delete process.env.DATABASE_URL_UNPOOLED;
    await expect(createUnpooledPool()).rejects.toThrow(/DATABASE_URL_UNPOOLED/);
  });

  it('runs SQL migrations idempotently over unpooled connection, creates learners schema with zero effort columns, and blocks mutated checksums', async () => {
    process.env.DATABASE_URL = dbA.connectionString;
    process.env.DATABASE_URL_UNPOOLED = dbA.connectionString;

    const first = await runMigrations({ connectionString: dbA.connectionString });
    expect(first.applied).toContain('0001_learners.sql');
    expect(first.skipped).toEqual([]);

    const second = await runMigrations({ connectionString: dbA.connectionString });
    expect(second.applied).toEqual([]);
    expect(second.skipped).toEqual(first.applied);

    // Verify schema_migrations rows
    const tracked = await dbQuery<{ version: string; checksum: string }>(
      `SELECT version, checksum FROM schema_migrations ORDER BY version ASC`
    );
    expect(tracked.rows.map((r) => r.version)).toEqual(first.applied);
    for (const row of tracked.rows) {
      expect(row.checksum).toMatch(/^[a-f0-9]{64}$/);
    }

    // Verify learners table & unique workos_user_id constraint
    const learnerCols = await dbQuery<{ column_name: string; data_type: string }>(
      `SELECT column_name, data_type
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'learners'
        ORDER BY ordinal_position`
    );
    expect(learnerCols.rows).toEqual(
      expect.arrayContaining([
        { column_name: 'id', data_type: 'uuid' },
        { column_name: 'workos_user_id', data_type: 'text' },
        { column_name: 'email', data_type: 'text' },
      ])
    );

    // Verify zero reasoning_effort columns exist anywhere in public schema
    const effortCols = await dbQuery<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name
         FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name ILIKE '%effort%'`
    );
    expect(effortCols.rows).toEqual([]);

    // Verify mutating an already-applied migration fails checksum check
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-mig-'));
    try {
      const migFile = path.join(tmpDir, '0001_custom.sql');
      await fs.writeFile(
        migFile,
        'CREATE TABLE IF NOT EXISTS custom_check (id INT PRIMARY KEY);',
        'utf8'
      );
      await runMigrations({ connectionString: dbB.connectionString, migrationsDir: tmpDir });

      await fs.writeFile(
        migFile,
        'CREATE TABLE IF NOT EXISTS custom_check (id INT PRIMARY KEY, extra TEXT);',
        'utf8'
      );
      await expect(
        runMigrations({ connectionString: dbB.connectionString, migrationsDir: tmpDir })
      ).rejects.toThrow(/checksum mismatch/i);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('executes scripts/migrate.ts CLI cleanly against DATABASE_URL_UNPOOLED', async () => {
    const cliDb = await createIsolatedTestDatabase('migrate_cli');
    try {
      const { stdout } = await execFileAsync(
        'pnpm',
        ['exec', 'tsx', 'scripts/migrate.ts'],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            DATABASE_URL_UNPOOLED: cliDb.connectionString,
          },
        }
      );
      expect(stdout).toContain('0001_learners.sql');
    } finally {
      await cliDb.drop();
    }
  });
});
