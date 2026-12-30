import { once } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { createDrainingTestPool, createIsolatedTestDatabase } from './pg-test-db';

describe('isolated test database pool', () => {
  it('waits for open connections to close before the database can be dropped', async () => {
    const db = await createIsolatedTestDatabase('pool_drain');
    const { pool, close } = createDrainingTestPool(db.connectionString);
    const client = await pool.connect();
    const closed = once(client, 'end');
    const allowClientEnd = Promise.withResolvers<void>();
    const clientEndStarted = Promise.withResolvers<void>();
    const endClient = client.end.bind(client);
    client.end = ((callback?: (error: Error) => void) => {
      clientEndStarted.resolve();
      if (callback) {
        void allowClientEnd.promise.then(() => endClient(callback));
        return;
      }
      return allowClientEnd.promise.then(() => endClient());
    }) as typeof client.end;
    client.release();

    let closeSettled = false;
    const closing = close().then(() => {
      closeSettled = true;
    });
    try {
      await clientEndStarted.promise;
      await setImmediate();
      expect(closeSettled).toBe(false);
    } finally {
      allowClientEnd.resolve();
      await closing;
      await closed;
      await db.drop();
    }
  });
});
