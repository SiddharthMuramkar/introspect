import dns from 'node:dns/promises';
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { attachDatabasePool } from '@vercel/functions/db-connections';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const RUNTIME_QUERY_TIMEOUT_MS = 15_000 as const;
export const TX_BEGIN_WITH_LOCAL_TIMEOUTS_SQL =
  "BEGIN; SET LOCAL lock_timeout = '5000ms'; SET LOCAL statement_timeout = '15000ms';" as const;

declare global {
  var __introspectRuntimePool: Pool | undefined;
  var __introspectRuntimePoolPromise: Promise<Pool> | undefined;
  var __introspectMigrationPool: Pool | undefined;
  var __introspectMigrationPoolPromise: Promise<Pool> | undefined;
}

function shouldUseSsl(connectionString: string): boolean {
  try {
    const parsed = new URL(connectionString);
    const sslmode = parsed.searchParams.get('sslmode')?.toLowerCase();
    if (sslmode === 'disable') return false;
    if (sslmode === 'require' || sslmode === 'verify-ca' || sslmode === 'verify-full') {
      return true;
    }
    return false;
  } catch {
    return connectionString.includes('sslmode=require');
  }
}

async function buildPool(
  connectionString: string,
  options: { max: number; attachFluidCompute: boolean; label: string }
): Promise<Pool> {
  const isVercel = Boolean(process.env.VERCEL);
  const useSsl = shouldUseSsl(connectionString);
  const queryTimeoutConfig =
    options.label === 'runtime-pool' ? { query_timeout: RUNTIME_QUERY_TIMEOUT_MS } : {};
  let pool: Pool;

  if (isVercel) {
    pool = new Pool({
      connectionString,
      max: options.max,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      ...queryTimeoutConfig,
      ssl: useSsl ? { rejectUnauthorized: true } : undefined,
    });
  } else {
    const parsed = new URL(connectionString);
    const originalHost = parsed.hostname;
    let useDirectConnectionString = true;
    let fallbackIp: string | null = null;

    try {
      await dns.lookup(originalHost);
    } catch {
      const resolver = new dns.Resolver();
      resolver.setServers(['1.1.1.1', '8.8.8.8']);
      const ips = await resolver.resolve4(originalHost);
      if (ips.length === 0) {
        throw new Error(`Fallback DNS failed to resolve ${originalHost}`);
      }
      fallbackIp = ips[0];
      useDirectConnectionString = false;
      console.warn(
        `[pg-${options.label}] local DNS lookup failed for ${originalHost}; using IPv4 ${fallbackIp}`
      );
    }

    if (useDirectConnectionString) {
      pool = new Pool({
        connectionString,
        max: options.max,
        idleTimeoutMillis: 10_000,
        connectionTimeoutMillis: 10_000,
        ...queryTimeoutConfig,
        ssl: useSsl ? { rejectUnauthorized: true } : undefined,
      });
    } else {
      pool = new Pool({
        host: fallbackIp!,
        port: Number(parsed.port || 5432),
        database: parsed.pathname.replace(/^\//, ''),
        user: decodeURIComponent(parsed.username),
        password: decodeURIComponent(parsed.password),
        max: options.max,
        idleTimeoutMillis: 10_000,
        connectionTimeoutMillis: 10_000,
        ...queryTimeoutConfig,
        ssl: useSsl
          ? {
              servername: originalHost,
              rejectUnauthorized: true,
            }
          : undefined,
      });
    }
  }

  pool.on('error', (err) => {
    console.error(
      `[pg-${options.label}] unexpected idle client error:`,
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
  });

  if (options.attachFluidCompute) {
    // Vercel Fluid Compute pool hygiene: keeps instance alive long enough to cleanly release idle connections
    attachDatabasePool(pool);
  }

  return pool;
}

/**
 * Pooled runtime database connection (`DATABASE_URL`).
 * Attached to Vercel Fluid Compute lifecycle for request-serving queries.
 */
export async function getDbPool(): Promise<Pool> {
  if (globalThis.__introspectRuntimePool) {
    return globalThis.__introspectRuntimePool;
  }
  if (!globalThis.__introspectRuntimePoolPromise) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error('DATABASE_URL is not set');
    }
    globalThis.__introspectRuntimePoolPromise = buildPool(connectionString, {
      max: 8,
      attachFluidCompute: true,
      label: 'runtime-pool',
    })
      .then((pool) => {
        globalThis.__introspectRuntimePool = pool;
        return pool;
      })
      .catch((err) => {
        globalThis.__introspectRuntimePoolPromise = undefined;
        throw err;
      });
  }
  return globalThis.__introspectRuntimePoolPromise;
}

/**
 * Creates a dedicated direct unpooled Postgres connection (`DATABASE_URL_UNPOOLED`)
 * for additive SQL migrations and content publishing. Never falls back to pooled
 * `DATABASE_URL` and never reuses the runtime pool singleton.
 */
export async function createUnpooledPool(connectionStringOverride?: string): Promise<Pool> {
  const connectionString = connectionStringOverride ?? process.env.DATABASE_URL_UNPOOLED;
  if (!connectionString) {
    throw new Error('DATABASE_URL_UNPOOLED is not set (migrations require a direct unpooled connection)');
  }
  return buildPool(connectionString, {
    max: 2,
    attachFluidCompute: false,
    label: 'unpooled-migration',
  });
}

/**
 * Cached direct unpooled migration/publisher pool, strictly distinct from `getDbPool()`.
 */
export async function getMigrationPool(connectionStringOverride?: string): Promise<Pool> {
  if (connectionStringOverride) {
    return createUnpooledPool(connectionStringOverride);
  }
  if (globalThis.__introspectMigrationPool) {
    return globalThis.__introspectMigrationPool;
  }
  if (!globalThis.__introspectMigrationPoolPromise) {
    globalThis.__introspectMigrationPoolPromise = createUnpooledPool()
      .then((pool) => {
        globalThis.__introspectMigrationPool = pool;
        return pool;
      })
      .catch((err) => {
        globalThis.__introspectMigrationPoolPromise = undefined;
        throw err;
      });
  }
  return globalThis.__introspectMigrationPoolPromise;
}

export async function closeDbPools(): Promise<void> {
  const runtimePool = globalThis.__introspectRuntimePool;
  const migrationPool = globalThis.__introspectMigrationPool;
  globalThis.__introspectRuntimePool = undefined;
  globalThis.__introspectRuntimePoolPromise = undefined;
  globalThis.__introspectMigrationPool = undefined;
  globalThis.__introspectMigrationPoolPromise = undefined;

  await Promise.all([
    runtimePool ? runtimePool.end().catch(() => {}) : Promise.resolve(),
    migrationPool ? migrationPool.end().catch(() => {}) : Promise.resolve(),
  ]);
}

export async function dbQuery<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params?: unknown[]
): Promise<QueryResult<T>> {
  const pool = await getDbPool();
  return pool.query<T>(sql, params);
}

/**
 * Runs `fn` in one transaction on a client checked out of `pool`.
 *
 * If ROLLBACK itself fails or times out, the client is released WITH that error so the pool
 * destroys the connection. Returning it instead would hand the next caller a session whose
 * transaction may still be open, and that caller's COMMIT would persist the failed writes.
 */
export async function withPoolTransaction<T>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const client = await pool.connect();
  let rollbackError: Error | undefined;
  try {
    await client.query(TX_BEGIN_WITH_LOCAL_TIMEOUTS_SQL);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (cause) {
      rollbackError =
        cause instanceof Error ? cause : new Error('ROLLBACK failed', { cause });
    }
    throw err;
  } finally {
    client.release(rollbackError);
  }
}

export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  return withPoolTransaction(await getDbPool(), fn);
}
