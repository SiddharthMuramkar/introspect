import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Pool } from 'pg';
import { createUnpooledPool } from './pool';

const MIGRATION_ADVISORY_LOCK_KEY = 84290124;

export interface RunMigrationsOptions {
  /** Direct unpooled Postgres connection string (defaults to DATABASE_URL_UNPOOLED). */
  connectionString?: string;
  /** Optional pre-created unpooled Pool (caller remains responsible for closing it). */
  pool?: Pool;
  /** Directory containing ordered additive *.sql migration files (defaults to ./migrations). */
  migrationsDir?: string;
}

export interface RunMigrationsResult {
  applied: string[];
  skipped: string[];
  total: number;
}

function sha256Hex(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Runs ordered additive SQL migrations idempotently over a direct unpooled Postgres
 * connection, tracking applied versions and SHA-256 checksums in `schema_migrations`.
 */
export async function runMigrations(
  options?: RunMigrationsOptions
): Promise<RunMigrationsResult> {
  const migrationsDir = options?.migrationsDir ?? path.resolve(process.cwd(), 'migrations');
  const entries = await fs.readdir(migrationsDir, { withFileTypes: true });
  const sqlFiles = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.sql'))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const ownedPool = !options?.pool;
  const pool = options?.pool ?? (await createUnpooledPool(options?.connectionString));
  const client = await pool.connect();

  const applied: string[] = [];
  const skipped: string[] = [];

  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_ADVISORY_LOCK_KEY]);
    try {
      await client.query(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version TEXT PRIMARY KEY,
          checksum TEXT NOT NULL,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
        );
      `);

      const existingRes = await client.query<{ version: string; checksum: string }>(
        `SELECT version, checksum FROM schema_migrations ORDER BY version ASC`
      );
      const existingByVersion = new Map(
        existingRes.rows.map((row) => [row.version, row.checksum])
      );

      for (const filename of sqlFiles) {
        const fullPath = path.join(migrationsDir, filename);
        const sql = await fs.readFile(fullPath, 'utf8');
        const checksum = sha256Hex(sql);

        const existingChecksum = existingByVersion.get(filename);
        if (existingChecksum !== undefined) {
          if (existingChecksum !== checksum) {
            throw new Error(
              `Migration checksum mismatch for ${filename}: expected ${existingChecksum}, got ${checksum}. Migrations must be strictly additive.`
            );
          }
          skipped.push(filename);
          continue;
        }

        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query(
            `INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)`,
            [filename, checksum]
          );
          await client.query('COMMIT');
          applied.push(filename);
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        }
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_ADVISORY_LOCK_KEY]).catch(() => {});
    }
  } finally {
    client.release();
    if (ownedPool) {
      await pool.end();
    }
  }

  return {
    applied,
    skipped,
    total: sqlFiles.length,
  };
}
