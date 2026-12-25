import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET as healthGet } from '@/app/api/health/route';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import { resetAllTestAdapters } from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3231';

const REQUIRED_ENV_KEYS = [
  'DATABASE_URL',
  'LITHOSAI_API_KEY',
  'PINECONE_API_KEY',
  'PINECONE_INDEX_HOST',
  'WORKOS_CLIENT_ID',
  'WORKOS_API_KEY',
  'WORKOS_COOKIE_PASSWORD',
] as const;

describe('/api/health', () => {
  let db: IsolatedTestDatabase;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('health_bench');
    vi.stubEnv('DATABASE_URL', db.connectionString);
    vi.stubEnv('DATABASE_URL_UNPOOLED', db.connectionString);
    vi.stubEnv('APP_ORIGIN', APP_ORIGIN);
    await runMigrations({ connectionString: db.connectionString });
  });

  afterEach(() => {
    resetAllTestAdapters();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.stubEnv('DATABASE_URL', db.connectionString);
    vi.stubEnv('DATABASE_URL_UNPOOLED', db.connectionString);
    vi.stubEnv('APP_ORIGIN', APP_ORIGIN);
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    vi.unstubAllEnvs();
    await db.drop();
  });

  function stubAllRequiredHealthEnv() {
    vi.stubEnv('DATABASE_URL', db.connectionString);
    vi.stubEnv('LITHOSAI_API_KEY', 'sk_lithos_fixture_secret');
    vi.stubEnv('PINECONE_API_KEY', 'pcsk_pinecone_fixture_secret');
    vi.stubEnv('PINECONE_INDEX_HOST', 'introspect-index.svc.pinecone.io');
    vi.stubEnv('WORKOS_CLIENT_ID', 'client_health_fixture');
    vi.stubEnv('WORKOS_API_KEY', 'sk_workos_fixture_secret');
    vi.stubEnv('WORKOS_COOKIE_PASSWORD', 'fixture-cookie-password-at-least-32-chars');
    vi.stubEnv('VERCEL_REGION', 'iad1');
  }

  describe('GET /api/health', () => {
    it('returns 200 with minimal contract { ok, dbOk, region, timestamp } and Cache-Control: no-store without leaking envChecks, envOk, or dbLatencyMs', async () => {
      stubAllRequiredHealthEnv();
      const res = await healthGet();
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toContain('no-store');

      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toEqual({
        ok: true,
        dbOk: true,
        region: 'iad1',
        timestamp: expect.any(String),
      });
      expect(body).not.toHaveProperty('envChecks');
      expect(body).not.toHaveProperty('envOk');
      expect(body).not.toHaveProperty('dbLatencyMs');
      const raw = JSON.stringify(body);
      for (const key of REQUIRED_ENV_KEYS) {
        expect(raw).not.toContain(key);
      }
    });

    it('returns HTTP 503 with ok: false, dbOk: true when a required env var is missing', async () => {
      stubAllRequiredHealthEnv();
      vi.stubEnv('WORKOS_API_KEY', '');

      const res = await healthGet();
      expect(res.status).toBe(503);
      expect(res.headers.get('cache-control')).toContain('no-store');
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toEqual({
        ok: false,
        dbOk: true,
        region: 'iad1',
        timestamp: expect.any(String),
      });
      expect(body).not.toHaveProperty('envChecks');
      expect(body).not.toHaveProperty('envOk');
    });

    it('returns HTTP 503 with ok: false, dbOk: false on DB error and logs redacted error class instead of raw err.message', async () => {
      stubAllRequiredHealthEnv();
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const secretConnStr = 'postgres://admin:super_secret_pw_999@db.example.internal/prod';
      const poolMod = await import('@/lib/db/pool');
      vi.spyOn(poolMod, 'dbQuery').mockRejectedValueOnce(
        Object.assign(new Error(`connect ECONNREFUSED ${secretConnStr}`), {
          code: 'ECONNREFUSED',
        })
      );

      const res = await healthGet();
      expect(res.status).toBe(503);
      expect(res.headers.get('cache-control')).toContain('no-store');
      const body = (await res.json()) as Record<string, unknown>;
      expect(body).toEqual({
        ok: false,
        dbOk: false,
        region: 'iad1',
        timestamp: expect.any(String),
      });

      const logged = errorSpy.mock.calls.flat().map(String).join(' ');
      expect(logged).not.toContain('super_secret_pw_999');
      expect(logged).not.toContain('db.example.internal');
    });
  });
});
