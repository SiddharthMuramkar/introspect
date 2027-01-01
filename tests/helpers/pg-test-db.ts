import crypto from 'node:crypto';
import { Client, Pool, type PoolClient } from 'pg';

export const DEFAULT_LOCAL_TEST_POSTGRES_URL =
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test';

export interface IsolatedTestDatabase {
  dbName: string;
  connectionString: string;
  drop(): Promise<void>;
}

export function createDrainingTestPool(connectionString: string) {
  const pool = new Pool({ connectionString });
  const pendingRemovals = new Map<PoolClient, PromiseWithResolvers<void>>();

  pool.on('connect', (client) => {
    pendingRemovals.set(client, Promise.withResolvers<void>());
  });
  pool.on('remove', (client) => {
    pendingRemovals.get(client)?.resolve();
    pendingRemovals.delete(client);
  });

  return {
    pool,
    async close() {
      await pool.end();
      // pg-pool can resolve end() before idle clients finish closing their sockets.
      await Promise.all(Array.from(pendingRemovals.values(), ({ promise }) => promise));
    },
  };
}

/**
 * Creates an isolated temporary Postgres database on the local test Postgres
 * cluster so parallel test files never collide.
 */
export async function createIsolatedTestDatabase(prefix = 't24'): Promise<IsolatedTestDatabase> {
  const adminUrl = process.env.TEST_DATABASE_URL || DEFAULT_LOCAL_TEST_POSTGRES_URL;
  const parsed = new URL(adminUrl);
  const rand = crypto.randomBytes(6).toString('hex');
  const safePrefix = prefix.replace(/[^a-z0-9_]/gi, '_').toLowerCase().slice(0, 16);
  const dbName = `introspect_${safePrefix}_${rand}`;

  const adminClient = new Client({ connectionString: adminUrl });
  await adminClient.connect();
  try {
    await adminClient.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await adminClient.end();
  }

  const dbUrl = new URL(adminUrl);
  dbUrl.pathname = `/${dbName}`;
  const connectionString = dbUrl.toString();

  return {
    dbName,
    connectionString,
    async drop() {
      const cleanup = new Client({ connectionString: adminUrl });
      await cleanup.connect();
      try {
        // pool.end() can resolve before its sockets have closed. FORCE would then kill an open
        // connection, and nothing handles that error. Wait for them to leave, up to 2 seconds, in
        // SQL so that a test's fake timers can't stop it.
        for (let waited = 0; waited < 100; waited += 1) {
          const { rowCount } = await cleanup.query(
            'SELECT 1 FROM pg_stat_activity WHERE datname = $1 LIMIT 1',
            [dbName]
          );
          if (!rowCount) break;
          await cleanup.query('SELECT pg_sleep(0.02)');
        }
        await cleanup.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
      } finally {
        await cleanup.end();
      }
    },
  };
}
