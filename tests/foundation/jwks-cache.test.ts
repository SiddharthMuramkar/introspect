import crypto from 'node:crypto';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const waitUntilHarness = vi.hoisted(() => {
  const pending: Promise<unknown>[] = [];
  return {
    track(promise: Promise<unknown>) {
      const wrapped = Promise.resolve(promise).finally(() => {
        const idx = pending.indexOf(wrapped);
        if (idx !== -1) pending.splice(idx, 1);
      });
      pending.push(wrapped);
    },
    async flush() {
      while (pending.length > 0) {
        await Promise.allSettled([...pending]);
      }
    },
    clear() {
      pending.length = 0;
    },
  };
});

vi.mock('@vercel/functions', () => ({
  waitUntil: (promise: Promise<unknown>) => waitUntilHarness.track(promise),
}));
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { POST as attemptAbandonPost } from '@/app/api/attempts/[attemptId]/abandon/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { clearJwksCacheForTests, resolveAuthenticatedLearner } from '@/lib/auth/session';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import {
  DEFAULT_TURN_LEASE_MS,
  admitTutorTurn,
  createOrGetPinnedLessonSession,
  finalizeTutorTurnFenced,
} from '@/lib/db/tutor-sessions';
import { reserveTutorAttemptBudget, settleSpendReservation } from '@/lib/limits/spend';
import {
  resolveAnswerDisclosureIncident,
  triggerAnswerDisclosureAlert,
} from '@/lib/telemetry/alerts';
import {
  TEST_SESSION_COOKIE_NAME,
  createFixedClock,
  mintTestSessionToken,
  resetAllTestAdapters,
  setServerClock,
  setWorkOsTestAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3221';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const TEST_CLIENT_ID = 'client_jwks_swr_test_01';

function makeRsaKey(kid: string) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
  });
  const jwk = {
    ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
    kid,
    alg: 'RS256',
    use: 'sig',
  };
  return { kid, publicKey, privateKey, jwk };
}

function signBearerJwt(params: {
  privateKey: crypto.KeyObject;
  kid: string;
  sub: string;
  email: string;
  nowMs: number;
  claimOverrides?: Record<string, unknown>;
}): string {
  const header = { alg: 'RS256', typ: 'JWT', kid: params.kid };
  const nowSec = Math.floor(params.nowMs / 1000);
  const payload: Record<string, unknown> = {
    sub: params.sub,
    email: params.email,
    iss: `https://api.workos.com/user_management/${TEST_CLIENT_ID}`,
    exp: nowSec + 3600,
    iat: nowSec - 5,
    auth_time: nowSec - 5,
    sid: `sid_${params.sub}`,
    ...(params.claimOverrides ?? {}),
  };
  for (const [k, v] of Object.entries(payload)) {
    if (v === undefined) delete payload[k];
  }
  const h = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
  const p = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .sign('RSA-SHA256', Buffer.from(`${h}.${p}`, 'utf8'), params.privateKey)
    .toString('base64url');
  return `${h}.${p}.${sig}`;
}

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

describe('Root Cause A: WorkOS JWKS SWR cache, /api/tutor preflight precedence, and collapsed admission/spend SQL (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let learnerId: string;
  let token: string;
  let sessionId: string;
  const origFetch = globalThis.fetch;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
    WORKOS_CLIENT_ID: process.env.WORKOS_CLIENT_ID,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('jwks_overhead');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    process.env.WORKOS_CLIENT_ID = TEST_CLIENT_ID;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-jwks-v1',
      namespace: 'ns-jwks-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-jwks-v1',
      namespace: 'ns-jwks-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    const learner = await upsertLearnerByWorkOsUserId(
      'wos_jwks_preflight_a',
      'jwks-preflight@example.com'
    );
    learnerId = learner.id;
    token = mintTestSessionToken({
      workosUserId: 'wos_jwks_preflight_a',
      email: 'jwks-preflight@example.com',
      sessionId: 'sess_jwks_preflight_a',
    });

    const created = await createOrGetPinnedLessonSession({
      learnerId,
      lessonId: 'topic-1-3-lesson-3',
      pinnedContentReleaseId: 'rel-jwks-v1',
      pinnedCorpusNamespace: 'ns-jwks-v1',
      totalBeats: 4,
    });
    sessionId = created.session.id;
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
    waitUntilHarness.clear();
    clearJwksCacheForTests();
    resetAllTestAdapters();
  });

  afterAll(async () => {
    globalThis.fetch = origFetch;
    vi.restoreAllMocks();
    clearJwksCacheForTests();
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    process.env.WORKOS_CLIENT_ID = prevEnv.WORKOS_CLIENT_ID;
    await db.drop();
  });

  it('serves WorkOS JWKS via non-blocking SWR between 10m and 20m while preserving immediate rotation on unknown kid', async () => {
    clearJwksCacheForTests();
    const key1 = makeRsaKey('kid_swr_v1');
    const key2 = makeRsaKey('kid_swr_v2');
    const key3 = makeRsaKey('kid_swr_v3');

    const baseTimeMs = Date.parse('2026-12-24T12:00:00.000Z');
    const clock = createFixedClock(baseTimeMs);
    setServerClock(clock);

    let fetchCount = 0;
    let deferredResolve: ((res: Response) => void) | null = null;
    let mode: 'key1' | 'pending_key2' | 'key3' = 'key1';

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (!url.includes(`/sso/jwks/${TEST_CLIENT_ID}`)) {
        throw new Error(`Unexpected fetch URL: ${url}`);
      }
      fetchCount += 1;
      if (mode === 'key1') {
        return new Response(JSON.stringify({ keys: [key1.jwk] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (mode === 'pending_key2') {
        return await new Promise<Response>((resolve) => {
          deferredResolve = resolve;
        });
      }
      return new Response(JSON.stringify({ keys: [key2.jwk, key3.jwk] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    const makeAuthReq = (jwt: string) =>
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${jwt}` },
      });

    // 1. Cold fetch triggers 1 network request
    const jwt1 = signBearerJwt({
      privateKey: key1.privateKey,
      kid: key1.kid,
      sub: 'wos_swr_user',
      email: 'swr@example.com',
      nowMs: clock.nowMs(),
    });
    const first = await resolveAuthenticatedLearner(makeAuthReq(jwt1));
    expect(first?.workosUserId).toBe('wos_swr_user');
    expect(fetchCount).toBe(1);

    // 2. Warm request at +5 min triggers 0 network requests
    clock.advanceMs(5 * 60 * 1000);
    const second = await resolveAuthenticatedLearner(makeAuthReq(jwt1));
    expect(second?.workosUserId).toBe('wos_swr_user');
    expect(fetchCount).toBe(1);

    // 3. Past 10 min soft-refresh window (+11 min total): MUST return IMMEDIATELY without
    //    awaiting the pending background fetch, and deduplicate concurrent requests!
    clock.advanceMs(6 * 60 * 1000);
    mode = 'pending_key2';

    const third = await resolveAuthenticatedLearner(makeAuthReq(jwt1));
    expect(third?.workosUserId).toBe('wos_swr_user');
    expect(fetchCount).toBe(2);
    expect(deferredResolve).not.toBeNull();

    // Concurrent request while SWR refresh is still pending reuses same in-flight promise (no 3rd fetch!)
    const fourth = await resolveAuthenticatedLearner(makeAuthReq(jwt1));
    expect(fourth?.workosUserId).toBe('wos_swr_user');
    expect(fetchCount).toBe(2);

    // Now finish background refresh delivering key1 + key2
    deferredResolve!(
      new Response(JSON.stringify({ keys: [key1.jwk, key2.jwk] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    await waitUntilHarness.flush();

    // Request signed with newly background-refreshed key2 succeeds immediately with 0 extra fetches
    const jwt2 = signBearerJwt({
      privateKey: key2.privateKey,
      kid: key2.kid,
      sub: 'wos_swr_user',
      email: 'swr@example.com',
      nowMs: clock.nowMs(),
    });
    const fifth = await resolveAuthenticatedLearner(makeAuthReq(jwt2));
    expect(fifth?.workosUserId).toBe('wos_swr_user');
    expect(fetchCount).toBe(2);

    // 4. Unknown kid rotation (after >= 10s min refresh interval): synchronously force-refreshes
    clock.advanceMs(15 * 1000);
    mode = 'key3';
    const jwt3 = signBearerJwt({
      privateKey: key3.privateKey,
      kid: key3.kid,
      sub: 'wos_swr_user',
      email: 'swr@example.com',
      nowMs: clock.nowMs(),
    });
    const sixth = await resolveAuthenticatedLearner(makeAuthReq(jwt3));
    expect(sixth?.workosUserId).toBe('wos_swr_user');
    expect(fetchCount).toBe(3);
  });

  it('hardens JWKS cache against outages (cooldown backoff), empty/malformed responses, unknown-kid thundering herds, non-RSA keys, and testAdapter isolation', async () => {
    clearJwksCacheForTests();
    const key1 = makeRsaKey('kid_hardened_1');
    const key2 = makeRsaKey('kid_hardened_2');
    const adapterKey1 = makeRsaKey('kid_hardened_1'); // same kid as key1, distinct RSA keypair!
    const ecPair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const ecJwk = {
      ...(ecPair.publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
      kid: 'kid_ec_bad',
      use: 'sig',
      alg: 'ES256',
    };

    const baseTimeMs = Date.parse('2026-12-24T14:00:00.000Z');
    const clock = createFixedClock(baseTimeMs);
    setServerClock(clock);

    let fetchCount = 0;
    let nextHandler: () => Promise<Response> = async () =>
      new Response(JSON.stringify({ keys: [key1.jwk, ecJwk] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (!url.includes(`/sso/jwks/${TEST_CLIENT_ID}`)) {
        throw new Error(`Unexpected fetch URL: ${url}`);
      }
      // Every JWKS fetch must carry an AbortSignal timeout
      expect(init?.signal).toBeDefined();
      fetchCount += 1;
      return nextHandler();
    }) as typeof fetch;

    const makeAuthReq = (jwt: string) =>
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${jwt}` },
      });

    const jwt1 = signBearerJwt({
      privateKey: key1.privateKey,
      kid: key1.kid,
      sub: 'wos_hardened_user',
      email: 'hardened@example.com',
      nowMs: clock.nowMs(),
    });

    // Warm cache with key1 (non-RSA ecJwk is silently filtered out)
    const warm = await resolveAuthenticatedLearner(makeAuthReq(jwt1));
    expect(warm?.workosUserId).toBe('wos_hardened_user');
    expect(fetchCount).toBe(1);

    // (a) 5xx outage during SWR window (+11m) preserves warm keys and enforces 10s cooldown backoff (no retry storm)
    clock.advanceMs(11 * 60 * 1000);
    nextHandler = async () => new Response('upstream error', { status: 503 });

    const duringOutage1 = await resolveAuthenticatedLearner(makeAuthReq(jwt1));
    expect(duringOutage1?.workosUserId).toBe('wos_hardened_user');
    await waitUntilHarness.flush();
    expect(fetchCount).toBe(2);

    // Immediate follow-up requests within 10s cooldown must NOT trigger extra fetches
    clock.advanceMs(2_000);
    const duringOutage2 = await resolveAuthenticatedLearner(makeAuthReq(jwt1));
    const duringOutage3 = await resolveAuthenticatedLearner(makeAuthReq(jwt1));
    expect(duringOutage2?.workosUserId).toBe('wos_hardened_user');
    expect(duringOutage3?.workosUserId).toBe('wos_hardened_user');
    await waitUntilHarness.flush();
    expect(fetchCount).toBe(2);

    // (b) HTTP 200 with `{ keys: [] }` or `{}` MUST NOT wipe warm keys
    clock.advanceMs(12_000);
    nextHandler = async () =>
      new Response(JSON.stringify({ keys: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    const afterEmptyKeys = await resolveAuthenticatedLearner(makeAuthReq(jwt1));
    expect(afterEmptyKeys?.workosUserId).toBe('wos_hardened_user');
    await waitUntilHarness.flush();
    expect(fetchCount).toBe(3);

    clock.advanceMs(12_000);
    nextHandler = async () =>
      new Response(JSON.stringify({}), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    const afterMalformedObj = await resolveAuthenticatedLearner(makeAuthReq(jwt1));
    expect(afterMalformedObj?.workosUserId).toBe('wos_hardened_user');
    await waitUntilHarness.flush();
    expect(fetchCount).toBe(4);

    // Warm key1 is still intact after both bad 200 responses
    const stillWarm = await resolveAuthenticatedLearner(makeAuthReq(jwt1));
    expect(stillWarm?.workosUserId).toBe('wos_hardened_user');
    expect(fetchCount).toBe(4);

    // (c) Concurrent unknown-kid thundering herd deduplicates to 1 single refresh and ALL succeed
    clock.advanceMs(12_000);
    let resolveHerd!: (res: Response) => void;
    let markHerdStarted!: () => void;
    const herdStarted = new Promise<void>((resolve) => {
      markHerdStarted = resolve;
    });
    nextHandler = () => {
      markHerdStarted();
      return new Promise<Response>((resolve) => {
        resolveHerd = resolve;
      });
    };

    const jwt2 = signBearerJwt({
      privateKey: key2.privateKey,
      kid: key2.kid,
      sub: 'wos_hardened_user',
      email: 'hardened@example.com',
      nowMs: clock.nowMs(),
    });

    const herdPromises = Array.from({ length: 5 }, () =>
      resolveAuthenticatedLearner(makeAuthReq(jwt2))
    );
    await herdStarted;
    await Promise.resolve();
    expect(fetchCount).toBe(5); // Exactly 1 fetch across 5 concurrent unknown-kid callers!

    resolveHerd(
      new Response(JSON.stringify({ keys: [key1.jwk, key2.jwk] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );
    const herdResults = await Promise.all(herdPromises);
    expect(herdResults.every((r) => r?.workosUserId === 'wos_hardened_user')).toBe(true);

    // (d) testAdapter.jwksFetcher isolation: sharing exact same (clientId, kid) with warm jwksCache
    //     MUST use the adapter's JWK (never poisoned by warm jwksCache entry!).
    setWorkOsTestAdapter({
      async jwksFetcher() {
        return new Map([[adapterKey1.kid, adapterKey1.jwk]]);
      },
    });
    const jwtFromAdapterKey = signBearerJwt({
      privateKey: adapterKey1.privateKey,
      kid: adapterKey1.kid,
      sub: 'wos_adapter_isolated',
      email: 'adapter@example.com',
      nowMs: clock.nowMs(),
    });
    const adapterAuthed = await resolveAuthenticatedLearner(makeAuthReq(jwtFromAdapterKey));
    expect(adapterAuthed?.workosUserId).toBe('wos_adapter_isolated');
    // Old warm key1 MUST NOT verify when adapter injects a different key under the same kid
    const oldKeyRejected = await resolveAuthenticatedLearner(makeAuthReq(jwt1));
    expect(oldKeyRejected).toBeNull();
  });

  it('auth-csrf-F2: enforces user-access-token claims (sid, auth_time, sub_profile, sub_type) on Bearer JWTs while allowing auto-upsert when sign-up is closed', async () => {
    const key = makeRsaKey('kid_f2_claims');
    setWorkOsTestAdapter({
      async jwksFetcher() {
        return new Map([[key.kid, key.jwk]]);
      },
    });
    const nowMs = Date.now();
    const makeReq = (overrides: Record<string, unknown>) =>
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        headers: {
          Authorization: `Bearer ${signBearerJwt({
            privateKey: key.privateKey,
            kid: key.kid,
            sub: 'wos_f2_user_claims',
            email: 'f2@example.com',
            nowMs,
            claimOverrides: overrides,
          })}`,
        },
      });

    // Reject missing sid, blank sid, missing auth_time, sub_type: 'agent', sub_profile: 'widget'
    expect(await resolveAuthenticatedLearner(makeReq({ sid: undefined }))).toBeNull();
    expect(await resolveAuthenticatedLearner(makeReq({ sid: '   ' }))).toBeNull();
    expect(await resolveAuthenticatedLearner(makeReq({ auth_time: undefined }))).toBeNull();
    expect(await resolveAuthenticatedLearner(makeReq({ sub_type: 'agent' }))).toBeNull();
    expect(await resolveAuthenticatedLearner(makeReq({ sub_profile: 'widget' }))).toBeNull();

    // Accept valid user access token with sub_profile: 'user', even when AUTH_SIGN_UP_ENABLED is unset (Guardrail #2)
    vi.stubEnv('AUTH_SIGN_UP_ENABLED', '');
    try {
      const valid = await resolveAuthenticatedLearner(makeReq({ sub_profile: 'user' }));
      expect(valid?.workosUserId).toBe('wos_f2_user_claims');
      expect(valid?.sessionId).toBe('sid_wos_f2_user_claims');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('preserves exact HTTP status precedence (503 pause -> 403 assessment lock -> 400 invalid JSON -> 404 session not found) under parallel /api/tutor preflight', async () => {
    // Start an active assessment attempt AND trigger a traffic pause simultaneously
    const startRes = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    expect([200, 201]).toContain(startRes.status);
    const { attemptId } = (await startRes.json()) as { attemptId: string };

    const pauseAlert = await triggerAnswerDisclosureAlert({
      scope: 'tutor',
      surface: 'test_precedence',
      detectedKeyPath: 'test.key',
    });

    try {
      // 1. 503 traffic pause beats BOTH active assessment lock and invalid JSON
      const res503 = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            Cookie: cookieHeader(token),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: '{invalid-json',
        })
      );
      expect(res503.status).toBe(503);

      // Lift traffic pause
      await resolveAnswerDisclosureIncident({
        alertId: pauseAlert.id,
        verifiedBy: 'test_runner',
        verificationNotes: 'Verified incident resolution for precedence test.',
      });

      // 2. 403 active assessment lock beats invalid JSON
      const res403 = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            Cookie: cookieHeader(token),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: '{invalid-json',
        })
      );
      expect(res403.status).toBe(403);
    } finally {
      await attemptAbandonPost(
        new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/abandon`, {
          method: 'POST',
          headers: {
            Cookie: cookieHeader(token),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ confirmed: true }),
        }),
        { params: Promise.resolve({ attemptId }) }
      );
    }

    // 3. 400 invalid JSON beats missing session
    const res400 = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: '{invalid-json',
      })
    );
    expect(res400.status).toBe(400);

    // 4. 404 session not found for unknown sessionId
    const res404 = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: 'sess_does_not_exist',
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
        }),
      })
    );
    expect(res404.status).toBe(404);
  });

  it('executes collapsed SQL round trips in admitTutorTurn (<= 5 statements) and reserveTutorAttemptBudget (<= 6 statements) while preserving locking, idempotency, and stale expiry', async () => {
    const pool = await getDbPool();
    const baseTimeMs = Date.parse('2026-12-24T13:00:00.000Z');
    const clock = createFixedClock(baseTimeMs);
    setServerClock(clock);

    // Warm spend_ledger_locks row once so warm path hits direct SELECT FOR UPDATE
    await dbQuery(
      `INSERT INTO spend_ledger_locks (id, updated_at) VALUES (1, NOW()) ON CONFLICT (id) DO NOTHING`
    );

    const countClientQueries = async <T>(fn: () => Promise<T>): Promise<{ result: T; queries: number }> => {
      let queries = 0;
      const clientSpies: Array<{ mockRestore: () => void }> = [];
      const origConnect = pool.connect.bind(pool);
      const connectSpy = vi.spyOn(pool, 'connect').mockImplementation(async () => {
        const client = await origConnect();
        const origClientQuery = client.query.bind(client);
        const qSpy = vi.spyOn(client, 'query').mockImplementation((...args: Parameters<typeof client.query>) => {
          queries += 1;
          return (origClientQuery as (...a: unknown[]) => unknown)(...args) as ReturnType<
            typeof client.query
          >;
        });
        clientSpies.push(qSpy);
        return client;
      });
      try {
        const result = await fn();
        return { result, queries };
      } finally {
        connectSpy.mockRestore();
        for (const s of clientSpies) s.mockRestore();
      }
    };

    // 1. Collapsed admitTutorTurn (BEGIN + learners FOR UPDATE + 1 CTE check + INSERT turns + COMMIT = 5)
    const logicalTurnId = `lt_collapsed_${Date.now()}`;
    const admitted = await countClientQueries(() =>
      admitTutorTurn({
        sessionId,
        learnerId,
        logicalTurnId,
        resolvedNamespace: 'ns-jwks-v1',
      })
    );
    expect(admitted.result.admitted).toBe(true);
    expect(admitted.queries).toBeLessThanOrEqual(5);
    if (!admitted.result.admitted) return;
    const admittedTurn = admitted.result.turn;

    // 2. Single-flight conflict while turn is running
    const conflict = await admitTutorTurn({
      sessionId,
      learnerId,
      logicalTurnId: `${logicalTurnId}_other`,
      resolvedNamespace: 'ns-jwks-v1',
    });
    expect(conflict.admitted).toBe(false);
    if (!conflict.admitted) {
      expect(conflict.reason).toBe('TURN_LOCK_CONFLICT');
    }

    // 3. Collapsed reserveTutorAttemptBudget (BEGIN + lock FOR UPDATE + learner FOR UPDATE + 1 CTE check + 1 combined UPDATE+INSERT + COMMIT = 6)
    const reserved = await countClientQueries(() =>
      reserveTutorAttemptBudget({
        learnerId,
        mode: 'lesson',
        sessionId,
        turnId: admittedTurn.id,
        logicalTurnId,
      })
    );
    expect(reserved.result.allowed).toBe(true);
    expect(reserved.queries).toBeLessThanOrEqual(6);
    if (reserved.result.allowed) {
      await settleSpendReservation({
        reservationId: reserved.result.reservation.id,
        outcome: {
          status: 'settled',
          actualCompletionTokens: 100,
          actualCostMicrousd: 1500,
        },
      });
    }

    // 4. Finalize turn -> idempotent replay of same logicalTurnId returns LOGICAL_TURN_ALREADY_COMPLETED
    const fin = await finalizeTutorTurnFenced({
      turnId: admitted.result.turn.id,
      sessionId,
      learnerId,
      logicalTurnId,
      expectedGeneration: admitted.result.turn.generation,
      status: 'completed',
      finishReason: 'stop',
      inputTokens: 300,
      completionTokens: 100,
      cachedTokens: 0,
      userMessageText: 'Hello',
      assistantMessageText: 'Hi',
    });
    expect(fin.committed).toBe(true);

    const replay = await admitTutorTurn({
      sessionId,
      learnerId,
      logicalTurnId,
      resolvedNamespace: 'ns-jwks-v1',
    });
    expect(replay.admitted).toBe(false);
    if (!replay.admitted) {
      expect(replay.reason).toBe('LOGICAL_TURN_ALREADY_COMPLETED');
    }

    // 5. Stale running turn expired inside the single CTE bumps generation cleanly
    const staleLogicalTurnId = `${logicalTurnId}_stale`;
    const staleTurn = await admitTutorTurn({
      sessionId,
      learnerId,
      logicalTurnId: staleLogicalTurnId,
      resolvedNamespace: 'ns-jwks-v1',
    });
    expect(staleTurn.admitted).toBe(true);
    if (!staleTurn.admitted) return;

    // Advance past DEFAULT_TURN_LEASE_MS (150s) and retry the same logicalTurnId
    clock.advanceMs(DEFAULT_TURN_LEASE_MS + 5_000);
    const afterExpiry = await admitTutorTurn({
      sessionId,
      learnerId,
      logicalTurnId: staleLogicalTurnId,
      resolvedNamespace: 'ns-jwks-v1',
    });
    expect(afterExpiry.admitted).toBe(true);
    if (afterExpiry.admitted) {
      // Expiry bumped the stale turn from gen 1 -> 2, so the new attempt receives gen 3
      expect(afterExpiry.turn.generation).toBe(staleTurn.turn.generation + 2);
      const expiredRow = await dbQuery<{ status: string; finish_reason: string; generation: string | number }>(
        `SELECT status, finish_reason, generation FROM turns WHERE id = $1`,
        [staleTurn.turn.id]
      );
      expect(expiredRow.rows[0]?.status).toBe('failed');
      expect(expiredRow.rows[0]?.finish_reason).toBe('lease_expired');
      expect(Number(expiredRow.rows[0]?.generation)).toBe(staleTurn.turn.generation + 1);
      await finalizeTutorTurnFenced({
        turnId: afterExpiry.turn.id,
        sessionId,
        learnerId,
        logicalTurnId: staleLogicalTurnId,
        expectedGeneration: afterExpiry.turn.generation,
        status: 'completed',
        finishReason: 'stop',
        inputTokens: 100,
        completionTokens: 50,
        cachedTokens: 0,
        userMessageText: 'Next',
        assistantMessageText: 'Done',
      });
    }
  });
});
