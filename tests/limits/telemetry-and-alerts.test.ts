import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET as pruneTelemetryGet } from '@/app/api/cron/prune-telemetry/route';
import * as dbPool from '@/lib/db/pool';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import {
  clearAlertSinks,
  evaluateDependencyOutageAlert,
  evaluateSpendThresholdAlerts,
  evaluateTutorFailureRateAlert,
  getActiveTrafficPause,
  registerAlertSink,
  resolveAnswerDisclosureIncident,
  triggerAnswerDisclosureAlert,
  type OperationalAlertRecord,
} from '@/lib/telemetry/alerts';
import {
  listOperationalTelemetry,
  pruneExpiredTelemetry,
  recordOperationalTelemetry,
} from '@/lib/telemetry/logger';
import {
  TELEMETRY_RETENTION_DAYS,
  assertTelemetryStrictlyRedacted,
  pseudonymizeLearnerId,
  sanitizeAlertMetadata,
  sanitizeOperationalTelemetryInput,
} from '@/lib/telemetry/redaction';
import {
  TEST_SESSION_COOKIE_NAME,
  createFixedClock,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
  setServerClock,
} from '@/lib/testing/adapters';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const RELEASE_ID = 'rel-t37-telem-v1';
const NAMESPACE = 'ns-t37-telem-v1';

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function makeSimpleSse(content: string): Response {
  const chunks = [
    {
      id: 'chatcmpl_t',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_t',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 150, completion_tokens: 30, total_tokens: 180 },
    },
  ];
  return new Response(
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

describe('Ticket #37 — 30-Day Redacted Operational Telemetry, Automated Alerting & Answer-Disclosure Circuit Breaker (Real Postgres)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t37_telemetry');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't37-telem-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't37-telem-test',
      databaseUrl: db.connectionString,
    });
  });

  afterEach(async () => {
    clearAlertSinks();
    resetAllTestAdapters();
    await dbQuery(
      `TRUNCATE spend_reservations, operational_telemetry, operational_alerts RESTART IDENTITY CASCADE`
    );
  });

  afterAll(async () => {
    clearAlertSinks();
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  it('enforces strict redaction (zero prompts, reasoning, tool payloads, credentials, answer keys, or PII) and 30-day retention pruning', async () => {
    const clock = createFixedClock('2026-12-01T00:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    const hostilePayload = {
      requestId: 'req_redaction_1',
      traceId: 'trace_redaction_1',
      learnerId: 'alice.secret@example.com',
      mode: 'lesson',
      provider: 'lithosai',
      providerStatus: 'error',
      httpStatus: 503,
      latencyMs: 420,
      inputTokens: 1200,
      completionTokens: 300,
      cachedTokens: 600,
      costMicrousd: 1500,
      redactedErrorClass:
        'Upstream 503 Bearer sk-secret-token-999999 postgres://user:supersecret@db.neon.tech/prod alice.secret@example.com answerKey="C"',
      retryCount: 1,
      lockOutcome: 'admitted',
      // Forbidden keys that MUST be rejected/stripped:
      prompt: 'TOP_SECRET_SYSTEM_PROMPT_TEXT',
      messages: [{ role: 'user', content: 'PRIVATE_LEARNER_MESSAGE' }],
      reasoning: 'RAW_CHAIN_OF_THOUGHT_REASONING',
      toolPayload: { sql: 'SELECT *', answerKey: 'C' },
      answerKey: 'C',
      rationale: 'SECRET_GRADING_RATIONALE_XYZ',
      email: 'alice.secret@example.com',
      workosUserId: 'user_01ABCDEF1234567890',
      token: 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyXzAxIn0.signature1234567890',
      password: 'plain-text-password',
      authorization: 'Bearer sk-live-secret-1234567890',
    };

    // Strict mode hard-rejects forbidden keys immediately
    expect(() =>
      sanitizeOperationalTelemetryInput(hostilePayload, {
        now: clock.now(),
        strictRejectForbiddenKeys: true,
      })
    ).toThrow(/Rejected forbidden telemetry field/i);

    // Default recordOperationalTelemetry strips ALL forbidden keys, pseudonymizes learner ID, and normalizes error class
    const saved = await recordOperationalTelemetry(hostilePayload, { pool, now: clock.now() });

    expect(saved.pseudonymousLearnerId).toMatch(/^pl_[a-f0-9]{32}$/);
    expect(saved.pseudonymousLearnerId).toBe(pseudonymizeLearnerId('alice.secret@example.com'));
    expect(saved.redactedErrorClass).toBe('http_503');

    // Verify 30-day expires_at exact timestamp
    const expectedExpiry = new Date(
      clock.now().getTime() + TELEMETRY_RETENTION_DAYS * 24 * 60 * 60 * 1000
    );
    expect(saved.expiresAt).toBe(expectedExpiry.toISOString());

    // Audit entire persisted row against forbidden content
    const rows = await listOperationalTelemetry({ pool });
    expect(rows).toHaveLength(1);
    assertTelemetryStrictlyRedacted(rows[0], 'persisted operational_telemetry row');

    const serialized = JSON.stringify(rows[0]);
    for (const forbidden of [
      'TOP_SECRET_SYSTEM_PROMPT_TEXT',
      'PRIVATE_LEARNER_MESSAGE',
      'RAW_CHAIN_OF_THOUGHT_REASONING',
      'SECRET_GRADING_RATIONALE_XYZ',
      'alice.secret@example.com',
      'user_01ABCDEF1234567890',
      'sk-secret-token-999999',
      'sk-live-secret-1234567890',
      'supersecret',
      'plain-text-password',
      'eyJhbGciOiJSUzI1NiJ9',
    ]) {
      expect(serialized).not.toContain(forbidden);
    }

    // Alert metadata scrubber also removes nested forbidden keys & scrubs credentials/emails
    const scrubbedMeta = sanitizeAlertMetadata({
      provider: 'lithosai',
      detail: 'Failed for alice.secret@example.com with Bearer sk-secret-12345678',
      prompt: 'MUST_DROP',
      nested: { answerKey: 'A', rationale: 'MUST_DROP', safeCount: 3 },
    });
    expect(scrubbedMeta.prompt).toBeUndefined();
    expect((scrubbedMeta.nested as Record<string, unknown>).answerKey).toBeUndefined();
    expect((scrubbedMeta.nested as Record<string, unknown>).safeCount).toBe(3);
    expect(String(scrubbedMeta.detail)).not.toContain('alice.secret@example.com');
    expect(String(scrubbedMeta.detail)).not.toContain('sk-secret-12345678');

    // 30-day retention pruning:
    // At Day 29 -> 0 deleted; insert a Day 29 row
    clock.advanceMs(29 * 24 * 60 * 60 * 1000);
    const pruneDay29 = await pruneExpiredTelemetry(pool, clock.now());
    expect(pruneDay29.deletedCount).toBe(0);

    await recordOperationalTelemetry(
      {
        requestId: 'req_day29',
        traceId: 'trace_day29',
        learnerId: 'bob-id',
        mode: 'debrief',
        provider: 'lithosai',
        providerStatus: 'ok',
        httpStatus: 200,
        latencyMs: 110,
      },
      { pool, now: clock.now() }
    );

    // At Day 30 + 1 second -> ONLY the Day 0 row expires & is pruned; Day 29 row survives!
    clock.advanceMs(24 * 60 * 60 * 1000 + 1_000);
    const pruneDay30 = await pruneExpiredTelemetry(pool, clock.now());
    expect(pruneDay30.deletedCount).toBe(1);

    const remaining = await listOperationalTelemetry({ pool });
    expect(remaining).toHaveLength(1);
    expect(remaining[0].requestId).toBe('req_day29');
  });

  it('authorizes the scheduled telemetry prune and preserves fresh data', async () => {
    const cronPath = '/api/cron/prune-telemetry';
    const url = APP_ORIGIN + cronPath;
    const clock = createFixedClock('2026-12-23T04:00:00.000Z');
    setServerClock(clock);
    const telemetry = {
      traceId: 'trace_cron_prune',
      mode: 'lesson' as const,
      provider: 'lithosai' as const,
      providerStatus: 'ok',
      latencyMs: 10,
    };
    await recordOperationalTelemetry({ ...telemetry, requestId: 'req_cron_expired' });
    clock.advanceMs((TELEMETRY_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1_000);
    await recordOperationalTelemetry({ ...telemetry, requestId: 'req_cron_fresh' });

    const secret = randomBytes(32).toString('base64url');
    const invoke = (authorization?: string) => pruneTelemetryGet(new Request(url, {
      headers: authorization ? { Authorization: authorization } : undefined,
    }));
    const getPool = vi.spyOn(dbPool, 'getDbPool');
    try {
      vi.stubEnv('CRON_SECRET', undefined);
      const missingSecret = await invoke(`Bearer ${secret}`);
      vi.stubEnv('CRON_SECRET', secret);
      const denied = [missingSecret, await invoke(), await invoke('Bearer wrong')];
      for (const response of denied) {
        expect(response.status).toBe(401);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.json()).toEqual({ error: 'Unauthorized' });
      }
      expect(getPool).not.toHaveBeenCalled();
      const before = await dbQuery<{ request_id: string }>(
        'SELECT request_id FROM operational_telemetry ORDER BY request_id'
      );
      expect(before.rows.map((row) => row.request_id)).toEqual(['req_cron_expired', 'req_cron_fresh']);

      const permitted = await invoke(`Bearer ${secret}`);
      expect(permitted.status).toBe(200);
      expect(permitted.headers.get('cache-control')).toBe('no-store');
      expect(await permitted.json()).toEqual({
        deletedCount: 1,
        deletedGuestCount: 0,
        deletedIpBucketCount: 0,
      });
      expect(getPool).toHaveBeenCalled();
      const after = await dbQuery<{ request_id: string }>('SELECT request_id FROM operational_telemetry');
      expect(after.rows.map((row) => row.request_id)).toEqual(['req_cron_fresh']);
    } finally {
      getPool.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('triggers spend 70%/90% alerts, >5% Tutor failure rate over 15m (>=20 attempts boundary), and repeated dependency outage alerts', async () => {
    const clock = createFixedClock('2026-12-23T15:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    const received: OperationalAlertRecord[] = [];
    registerAlertSink((a) => {
      received.push(a);
    });

    // 1. Spend 70% & 90% alerts (deduplicated within same UTC day, fires fresh next day)
    await evaluateSpendThresholdAlerts({
      dailyMicrousd: 7_000_000,
      dailyCapMicrousd: 10_000_000,
      monthlyMicrousd: 7_000_000,
      monthlyCapMicrousd: 200_000_000,
      now: clock.now(),
      pool,
    });
    expect(received.map((a) => `${a.alertKind}:${a.severity}`)).toEqual(['spend_70:warning']);

    // Calling again at 75% does not spam duplicate spend_70
    await evaluateSpendThresholdAlerts({
      dailyMicrousd: 7_500_000,
      dailyCapMicrousd: 10_000_000,
      monthlyMicrousd: 7_500_000,
      monthlyCapMicrousd: 200_000_000,
      now: clock.now(),
      pool,
    });
    expect(received).toHaveLength(1);

    // Reaching 90% fires spend_90 critical
    await evaluateSpendThresholdAlerts({
      dailyMicrousd: 9_000_000,
      dailyCapMicrousd: 10_000_000,
      monthlyMicrousd: 9_000_000,
      monthlyCapMicrousd: 200_000_000,
      now: clock.now(),
      pool,
    });
    expect(received.map((a) => `${a.alertKind}:${a.severity}`)).toEqual([
      'spend_70:warning',
      'spend_90:critical',
    ]);

    // 2. Tutor failure rate boundary: > 5% over rolling 15m with >= 20 attempts!
    // Record 19 attempts with 5 failures (26.3%) -> MUST NOT FIRE (< 20 attempts)!
    for (let i = 0; i < 19; i += 1) {
      const isFailure = i < 1; // 1 failure so far; let's first test 19 with 1 failure, then test strict 19 with 5 failures in separate check
      await recordOperationalTelemetry(
        {
          requestId: `req_fr_${i}`,
          traceId: `trace_fr_${i}`,
          learnerId: 'learner-fr',
          mode: 'lesson',
          provider: 'lithosai',
          providerStatus: isFailure ? 'error' : 'ok',
          httpStatus: isFailure ? 503 : 200,
          latencyMs: 120,
          redactedErrorClass: isFailure ? 'http_503' : null,
        },
        { pool, now: clock.now() }
      );
    }

    // Even if we had 19 total attempts, evaluateTutorFailureRateAlert MUST NOT fire
    const eval19 = await evaluateTutorFailureRateAlert({ pool, now: clock.now() });
    expect(eval19.totalAttempts).toBe(19);
    expect(eval19.triggered).toBe(false);

    // Add 1 stopped turn (learner clicked Stop) — MUST NOT count toward provider attempts/failures
    await recordOperationalTelemetry(
      {
        requestId: 'req_stopped',
        traceId: 'trace_stopped',
        learnerId: 'learner-fr',
        mode: 'lesson',
        provider: 'lithosai',
        providerStatus: 'stopped',
        httpStatus: 200,
        latencyMs: 50,
      },
      { pool, now: clock.now() }
    );

    // 20th attempt succeeds -> 1/20 = exactly 5.0% (NOT strictly > 5%) -> MUST NOT FIRE!
    await recordOperationalTelemetry(
      {
        requestId: 'req_fr_20_ok',
        traceId: 'trace_fr_20_ok',
        learnerId: 'learner-fr',
        mode: 'lesson',
        provider: 'lithosai',
        providerStatus: 'ok',
        httpStatus: 200,
        latencyMs: 100,
      },
      { pool, now: clock.now() }
    );
    const eval20Exact5 = await evaluateTutorFailureRateAlert({ pool, now: clock.now() });
    expect(eval20Exact5.totalAttempts).toBe(20);
    expect(eval20Exact5.failedAttempts).toBe(1);
    expect(eval20Exact5.failureRate).toBeCloseTo(0.05, 5);
    expect(eval20Exact5.triggered).toBe(false);

    // Add 1 more failure -> 2/21 = 9.52% (> 5% with >= 20 attempts) -> MUST FIRE!
    await recordOperationalTelemetry(
      {
        requestId: 'req_fr_21_fail',
        traceId: 'trace_fr_21_fail',
        learnerId: 'learner-fr',
        mode: 'debrief',
        provider: 'lithosai',
        providerStatus: 'error',
        httpStatus: 502,
        latencyMs: 300,
        redactedErrorClass: 'http_502',
      },
      { pool, now: clock.now() }
    );
    const eval21Over5 = await evaluateTutorFailureRateAlert({ pool, now: clock.now() });
    expect(eval21Over5.totalAttempts).toBe(21);
    expect(eval21Over5.failedAttempts).toBe(2);
    expect(eval21Over5.triggered).toBe(true);
    expect(eval21Over5.alert?.alertKind).toBe('tutor_failure_rate');
    expect(received.some((a) => a.alertKind === 'tutor_failure_rate')).toBe(true);

    // Also explicitly verify 19 attempts with high failure rate (5/19 = 26.3%) does NOT fire after rolling past 15m!
    clock.advanceMs(16 * 60 * 1000);
    for (let i = 0; i < 19; i += 1) {
      const fail = i < 5;
      await recordOperationalTelemetry(
        {
          requestId: `req_high19_${i}`,
          traceId: `trace_high19_${i}`,
          learnerId: 'learner-fr',
          mode: 'drill',
          provider: 'lithosai',
          providerStatus: fail ? 'error' : 'ok',
          httpStatus: fail ? 500 : 200,
          latencyMs: 100,
        },
        { pool, now: clock.now() }
      );
    }
    const eval19High = await evaluateTutorFailureRateAlert({ pool, now: clock.now() });
    expect(eval19High.totalAttempts).toBe(19);
    expect(eval19High.failedAttempts).toBe(5);
    expect(eval19High.triggered).toBe(false);

    // 3. Repeated dependency outages (>= 3 failures in window for pinecone)
    for (let i = 0; i < 2; i += 1) {
      await recordOperationalTelemetry(
        {
          requestId: `req_pc_fail_${i}`,
          traceId: `trace_pc_fail_${i}`,
          learnerId: 'learner-pc',
          mode: 'lesson',
          provider: 'pinecone',
          providerStatus: 'unavailable',
          httpStatus: 503,
          latencyMs: 500,
        },
        { pool, now: clock.now() }
      );
    }
    const out2 = await evaluateDependencyOutageAlert({ provider: 'pinecone', pool, now: clock.now() });
    expect(out2.triggered).toBe(false);

    await recordOperationalTelemetry(
      {
        requestId: 'req_pc_fail_2',
        traceId: 'trace_pc_fail_2',
        learnerId: 'learner-pc',
        mode: 'lesson',
        provider: 'pinecone',
        providerStatus: 'unavailable',
        httpStatus: 503,
        latencyMs: 500,
      },
      { pool, now: clock.now() }
    );
    const out3 = await evaluateDependencyOutageAlert({ provider: 'pinecone', pool, now: clock.now() });
    expect(out3.triggered).toBe(true);
    expect(out3.alert?.alertKind).toBe('dependency_outage');
    expect(received.some((a) => a.alertKind === 'dependency_outage')).toBe(true);
  });

  it('pauses live POST /api/tutor traffic immediately on confirmed answer_disclosure until explicit verified recovery', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: NAMESPACE }));
    const pool = await getDbPool();

    const received: OperationalAlertRecord[] = [];
    registerAlertSink((a) => {
      received.push(a);
    });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t37_disclosure',
      email: 'disclosure@example.com',
    });

    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    let lithosCalledCount = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        lithosCalledCount += 1;
        return makeSimpleSse('Recovered Tutor reply.');
      },
    });

    // 1. Trigger confirmed answer_disclosure -> fires immediately and sets paused_traffic = true
    const incident = await triggerAnswerDisclosureAlert({
      scope: 'tutor',
      surface: 'concept_check_stream',
      requestId: 'req_leak_1',
      traceId: 'trace_leak_1',
      detectedKeyPath: '$.data.answerKey',
      pool,
    });
    expect(incident.alertKind).toBe('answer_disclosure');
    expect(incident.severity).toBe('critical');
    expect(incident.pausedTraffic).toBe(true);
    expect(incident.resolvedAt).toBeNull();
    expect(received.some((a) => a.alertKind === 'answer_disclosure')).toBe(true);

    const pauseCheck = await getActiveTrafficPause(pool, 'tutor');
    expect(pauseCheck.paused).toBe(true);

    // 2. Live POST /api/tutor MUST be paused with 503 ANSWER_DISCLOSURE_PAUSED (0 LithosAI calls!)
    const pausedRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_while_paused',
          messages: [{ id: 'up1', role: 'user', parts: [{ type: 'text', text: 'Hello?' }] }],
        }),
      })
    );
    expect(pausedRes.status).toBe(503);
    expect(lithosCalledCount).toBe(0);
    const pausedJson = (await pausedRes.json()) as { code: string; degradationMode: string };
    expect(pausedJson.code).toBe('ANSWER_DISCLOSURE_PAUSED');
    expect(pausedJson.degradationMode).toBe('answer_disclosure_paused');

    // 3. Attempting to resolve WITHOUT verified recovery notes MUST fail!
    await expect(
      resolveAnswerDisclosureIncident({
        alertId: incident.id,
        verifiedBy: '',
        verificationNotes: 'ok',
        pool,
      })
    ).rejects.toThrow(/verifiedBy/i);

    // 4. Explicit verified recovery unpauses traffic!
    const resolved = await resolveAnswerDisclosureIncident({
      alertId: incident.id,
      verifiedBy: 'sec-oncall-1',
      verificationNotes: 'Root cause fixed, redaction regression suite green across all routes.',
      pool,
    });
    expect(resolved?.pausedTraffic).toBe(false);
    expect(resolved?.resolvedAt).toBeTruthy();

    const afterRecoveryPause = await getActiveTrafficPause(pool, 'tutor');
    expect(afterRecoveryPause.paused).toBe(false);

    // 5. Subsequent POST /api/tutor succeeds cleanly!
    const resumedRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_after_recovery',
          messages: [{ id: 'up2', role: 'user', parts: [{ type: 'text', text: 'Hello again.' }] }],
        }),
      })
    );
    expect(resumedRes.status).toBe(200);
    expect(await resumedRes.text()).toContain('Recovered Tutor reply.');
    expect(lithosCalledCount).toBe(1);
  });

  it('persists nullable non-negative ttftMs alongside latencyMs in operational_telemetry', async () => {
    const clock = createFixedClock('2026-12-25T00:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    const withTtft = await recordOperationalTelemetry(
      {
        requestId: 'req_ttft_1',
        traceId: 'trace_ttft_1',
        learnerId: 'learner_ttft_1',
        mode: 'lesson',
        provider: 'lithosai',
        providerStatus: 'ok',
        httpStatus: 200,
        ttftMs: 412.6,
        latencyMs: 1380.4,
        inputTokens: 900,
        completionTokens: 110,
        cachedTokens: 600,
        costMicrousd: 180,
      },
      { pool, now: clock.now(), strictRejectForbiddenKeys: true }
    );

    expect(withTtft.ttftMs).toBe(413);
    expect(withTtft.latencyMs).toBe(1380);

    const withoutTtft = await recordOperationalTelemetry(
      {
        requestId: 'req_ttft_err',
        traceId: 'trace_ttft_err',
        learnerId: 'learner_ttft_1',
        mode: 'lesson',
        provider: 'lithosai',
        providerStatus: 'unavailable',
        httpStatus: 503,
        ttftMs: null,
        latencyMs: 250,
        redactedErrorClass: 'http_503',
      },
      { pool, now: clock.now(), strictRejectForbiddenKeys: true }
    );

    expect(withoutTtft.ttftMs).toBeNull();
    expect(withoutTtft.latencyMs).toBe(250);

    const rows = await listOperationalTelemetry({ pool, provider: 'lithosai' });
    const byReq = new Map(rows.map((r) => [r.requestId, r]));
    expect(byReq.get('req_ttft_1')?.ttftMs).toBe(413);
    expect(byReq.get('req_ttft_1')?.latencyMs).toBe(1380);
    expect(byReq.get('req_ttft_err')?.ttftMs).toBeNull();
    expect(byReq.get('req_ttft_err')?.latencyMs).toBe(250);
    assertTelemetryStrictlyRedacted(rows, 'operational_telemetry with ttftMs');
  });
});
