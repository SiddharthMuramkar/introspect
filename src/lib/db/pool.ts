import dns from 'node:dns/promises';
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { attachDatabasePool } from '@vercel/functions/db-connections';

declare global {
  var __introspectProtoPool: Pool | undefined;
  var __introspectProtoPoolPromise: Promise<Pool> | undefined;
}

async function createConfiguredPool(): Promise<Pool> {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set');
  }

  const isVercel = Boolean(process.env.VERCEL);
  let pool: Pool;

  if (isVercel) {
    pool = new Pool({
      connectionString,
      max: 5,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      ssl: connectionString.includes('sslmode=require')
        ? { rejectUnauthorized: true }
        : undefined,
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
      console.warn(`[pg-pool] local DNS lookup failed for ${originalHost}; using IPv4 ${fallbackIp}`);
    }

    if (useDirectConnectionString) {
      pool = new Pool({
        connectionString,
        max: 5,
        idleTimeoutMillis: 10_000,
        connectionTimeoutMillis: 10_000,
        ssl: connectionString.includes('sslmode=require')
          ? { rejectUnauthorized: true }
          : undefined,
      });
    } else {
      pool = new Pool({
        host: fallbackIp!,
        port: Number(parsed.port || 5432),
        database: parsed.pathname.replace(/^\//, ''),
        user: decodeURIComponent(parsed.username),
        password: decodeURIComponent(parsed.password),
        max: 5,
        idleTimeoutMillis: 10_000,
        connectionTimeoutMillis: 10_000,
        ssl: {
          servername: originalHost,
          rejectUnauthorized: true,
        },
      });
    }
  }

  pool.on('error', (err) => {
    console.error('[pg-pool] unexpected idle client error:', err.message);
  });

  // Vercel Fluid Compute pool hygiene: keeps instance alive long enough to cleanly release idle connections
  attachDatabasePool(pool);
  return pool;
}

export async function getDbPool(): Promise<Pool> {
  if (globalThis.__introspectProtoPool) {
    return globalThis.__introspectProtoPool;
  }
  if (!globalThis.__introspectProtoPoolPromise) {
    globalThis.__introspectProtoPoolPromise = createConfiguredPool()
      .then((pool) => {
        globalThis.__introspectProtoPool = pool;
        return pool;
      })
      .catch((err) => {
        globalThis.__introspectProtoPoolPromise = undefined;
        throw err;
      });
  }
  return globalThis.__introspectProtoPoolPromise;
}

export async function dbQuery<T extends QueryResultRow = QueryResultRow>(
  sql: string,
  params?: unknown[]
): Promise<QueryResult<T>> {
  const pool = await getDbPool();
  return pool.query<T>(sql, params);
}

export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const pool = await getDbPool();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // ignore rollback failure; surface original error
    }
    throw err;
  } finally {
    client.release();
  }
}
