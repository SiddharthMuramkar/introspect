import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import {
  GUEST_SESSION_COOKIE_NAME,
  createGuestLearnerWithIpLimit,
  signGuestCookieToken,
} from '@/lib/auth/guest';
import { setTutorQuotaConfigOverrideForTests } from '@/lib/limits/quotas';
import { reserveTutorAttemptBudget } from '@/lib/limits/spend';
import { readTutorUsageHeaders } from '@/lib/limits/tutor-usage';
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
import { GET as usageGet } from '@/app/api/tutor/usage/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const RELEASE_ID = 'rel-t158-limits-v1';
const NAMESPACE = 'ns-t158-limits-v1';
const NOW = '2026-12-28T16:00:00.000Z';

interface LimitBody {
  code: string;
  error: string;
  retryAt: string;
  retryAfterSeconds: number;
}

function reply(): Response {
  const base = {
    id: 'chatcmpl_ok',
    object: 'chat.completion.chunk',
    created: 1766448000,
    model: LITHOSAI_MODEL_ID,
  };
  const chunks = [
    {
      ...base,
      choices: [
        { index: 0, delta: { role: 'assistant', content: 'Here is the answer.' }, finish_reason: null },
      ],
    },
    {
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 200, completion_tokens: 45, total_tokens: 245 },
    },
  ];
  return new Response(
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

describe('#158 Tutor limits: 100 messages a day, and a time that works', () => {
  let db: IsolatedTestDatabase;
  let clock: ReturnType<typeof createFixedClock>;
  let seq = 0;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t158_limits');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: path.resolve(process.cwd(), 'content/fixtures/milestone-1'),
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      databaseUrl: db.connectionString,
      releaseProfile: 'fixture_slice',
    });
    await activateRelease({
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      databaseUrl: db.connectionString,
      releaseProfile: 'fixture_slice',
    });
  });

  beforeEach(() => {
    clock = createFixedClock(NOW);
    setServerClock(clock);
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: NAMESPACE }));
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => reply(),
    });
  });

  afterEach(async () => {
    setTutorQuotaConfigOverrideForTests(null);
    resetAllTestAdapters();
    await dbQuery(`TRUNCATE spend_reservations, operational_alerts RESTART IDENTITY CASCADE`);
  });

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  });

  /** A signed-in Learner with the Lesson open. */
  async function openLesson() {
    seq += 1;
    const identity = { workosUserId: `wos_t158_${seq}`, email: `limits-${seq}@example.com` };
    // A session lasts an hour, so every request after a clock change gets a fresh one
    const cookie = () => `${TEST_SESSION_COOKIE_NAME}=${mintTestSessionToken(identity)}`;
    const loadSession = async () => {
      const res = await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookie() },
        })
      );
      expect(res.status).toBe(200);
      return (await res.json()) as Record<string, unknown> & {
        sessionId: string;
        learnerId: string;
      };
    };
    const { sessionId, learnerId } = await loadSession();
    const send = async () => {
      seq += 1;
      const res = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, Cookie: cookie() },
          body: JSON.stringify({
            sessionId,
            logicalTurnId: `lt_t158_${seq}`,
            messages: [{ id: `u_${seq}`, role: 'user', parts: [{ type: 'text', text: 'Why?' }] }],
          }),
        })
      );
      const text = await res.text();
      return { status: res.status, headers: res.headers, text };
    };
    const refused = async () => {
      const res = await send();
      expect(res.status, res.text).toBeGreaterThanOrEqual(429);
      return JSON.parse(res.text) as LimitBody;
    };
    return { cookie, learnerId, loadSession, send, refused };
  }

  /** One earlier provider call. Calls with the same `turn` belong to one message. */
  async function seedCall(
    learnerId: string,
    createdAt: string,
    options: {
      turn?: string;
      tokens?: number;
      costMicrousd?: number;
      attempt?: number;
      status?: 'settled' | 'released' | 'ceiling_retained' | 'reserved';
      isGuest?: boolean;
    } = {}
  ) {
    seq += 1;
    const status = options.status ?? 'settled';
    const isTerminal = status !== 'reserved';
    await dbQuery(
      `INSERT INTO spend_reservations (
         id, learner_id, turn_id, logical_turn_id, mode, attempt_number,
         reserved_completion_tokens, actual_completion_tokens,
         reserved_cost_microusd, actual_cost_microusd, status, is_guest, created_at, settled_at
       ) VALUES ($1, $2, $3, $3, 'lesson', $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
      [
        `sres_t158_${seq}`,
        learnerId,
        options.turn ?? `turn_t158_${seq}`,
        options.attempt ?? 1,
        options.tokens ?? 100,
        status === 'settled' ? (options.tokens ?? 100) : null,
        options.costMicrousd ?? 500,
        status === 'settled' ? (options.costMicrousd ?? 500) : null,
        status,
        options.isGuest ?? false,
        createdAt,
        isTerminal ? createdAt : null,
      ]
    );
  }

  async function expectWorksExactlyAt(
    learner: { send: () => Promise<{ status: number; text: string }> },
    retryAt: string
  ) {
    clock.set(new Date(Date.parse(retryAt) - 1_000).toISOString());
    expect((await learner.send()).status).toBeGreaterThanOrEqual(429);
    clock.set(retryAt);
    const again = await learner.send();
    expect(again.status, again.text).toBe(200);
    expect(again.text).toContain('Here is the answer.');
  }

  it('answers the 100th message in 24 hours and refuses the 101st with a time that works', async () => {
    const learner = await openLesson();
    // The oldest message needed a second provider call a minute later, so it counts for longer
    await seedCall(learner.learnerId, '2026-12-27T21:39:00.000Z', { turn: 'turn_oldest' });
    await seedCall(learner.learnerId, '2026-12-27T21:40:00.000Z', {
      turn: 'turn_oldest',
      attempt: 2,
    });
    for (let i = 0; i < 98; i += 1) {
      await seedCall(learner.learnerId, '2026-12-28T10:00:00.000Z');
    }

    expect((await learner.send()).status).toBe(200);
    clock.advanceMs(61_000);

    const body = await learner.refused();
    expect(body.code).toBe('DAILY_LOGICAL_TURNS_EXCEEDED');
    expect(body.error).toBe("You've used today's 100 Tutor messages.");
    expect(body.retryAt).toBe('2026-12-28T21:40:00.000Z');
    await expectWorksExactlyAt(learner, body.retryAt);
  });

  it('waits until enough output has dropped out, not just the oldest reply', async () => {
    const learner = await openLesson();
    // 249,000 used. A new reply needs more room than the first two give back
    await seedCall(learner.learnerId, '2026-12-28T01:00:00.000Z', { tokens: 100 });
    await seedCall(learner.learnerId, '2026-12-28T02:00:00.000Z', { tokens: 200 });
    await seedCall(learner.learnerId, '2026-12-28T04:10:00.000Z', { tokens: 60_000 });
    await seedCall(learner.learnerId, '2026-12-28T12:00:00.000Z', { tokens: 188_700 });

    const body = await learner.refused();
    expect(body.code).toBe('DAILY_COMPLETION_TOKENS_EXCEEDED');
    expect(body.error).toBe("You've had many long Tutor replies today.");
    expect(body.retryAt).toBe('2026-12-29T04:10:00.000Z');
    await expectWorksExactlyAt(learner, body.retryAt);
  });

  it('names a short wait after five messages in a minute, and the wait is long enough', async () => {
    const learner = await openLesson();
    for (let i = 0; i < 5; i += 1) {
      expect((await learner.send()).status).toBe(200);
      clock.advanceMs(9_000);
    }
    const body = await learner.refused();
    expect(body.code).toBe('STARTS_PER_MINUTE_EXCEEDED');
    expect(body.error).toBe("You've asked 5 times in one minute.");
    expect(body.retryAfterSeconds).toBe(15);
    await expectWorksExactlyAt(learner, body.retryAt);
  });

  it.each([
    {
      period: 'day',
      override: { aggregateDailyCapMicrousd: 1_000_000 },
      code: 'AGGREGATE_DAILY_SPEND_CAP_REACHED',
      error: "The Tutor has reached today's limit for everyone.",
      retryAt: '2026-12-29T00:00:00.000Z',
    },
    {
      period: 'month',
      override: { aggregateMonthlyCapMicrousd: 1_000_000 },
      code: 'AGGREGATE_MONTHLY_SPEND_CAP_REACHED',
      error: "The Tutor has reached this month's limit for everyone.",
      retryAt: '2027-01-01T00:00:00.000Z',
    },
  ])('says when the shared cap of the $period ends', async ({ override, code, error, retryAt }) => {
    setTutorQuotaConfigOverrideForTests(override);
    const learner = await openLesson();
    const someoneElse = await openLesson();
    await seedCall(someoneElse.learnerId, '2026-12-28T12:00:00.000Z', { costMicrousd: 1_000_000 });

    expect(await learner.refused()).toMatchObject({ code, error, retryAt });
    await expectWorksExactlyAt(learner, retryAt);
  });

  it('names the limit that lasts longest when several are reached', async () => {
    const learner = await openLesson();
    for (let i = 0; i < 95; i += 1) {
      await seedCall(learner.learnerId, '2026-12-28T10:00:00.000Z', { tokens: 2_600 });
    }
    // The last five messages also came within one minute
    for (let i = 0; i < 5; i += 1) await seedCall(learner.learnerId, NOW, { tokens: 0 });

    const body = await learner.refused();
    expect(body.code).toBe('DAILY_LOGICAL_TURNS_EXCEEDED');
    await expectWorksExactlyAt(learner, body.retryAt);
  });

  it('tells the workspace how many messages are used, on load, with each answer, and at the limit', async () => {
    const learner = await openLesson();
    const loadUsage = async () => {
      const res = await usageGet(
        new Request(`${APP_ORIGIN}/api/tutor/usage`, { headers: { Cookie: learner.cookie() } })
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      return (await res.json()) as unknown;
    };
    expect((await learner.loadSession()).tutorUsage).toEqual({
      used: 0,
      limit: 100,
      nextChangeInSeconds: null,
    });

    await seedCall(learner.learnerId, '2026-12-27T16:10:00.000Z', { turn: 'turn_two_calls' });
    await seedCall(learner.learnerId, '2026-12-27T16:11:00.000Z', {
      turn: 'turn_two_calls',
      attempt: 2,
    });
    for (let i = 0; i < 98; i += 1) {
      await seedCall(learner.learnerId, '2026-12-28T10:00:00.000Z');
    }
    const nearlyFull = { used: 99, limit: 100, nextChangeInSeconds: 11 * 60 };
    expect((await learner.loadSession()).tutorUsage).toEqual(nearlyFull);
    expect(await loadUsage()).toEqual(nearlyFull);

    const answered = await learner.send();
    expect(answered.status).toBe(200);
    expect(readTutorUsageHeaders(answered.headers)).toEqual({
      used: 100,
      limit: 100,
      nextChangeInSeconds: null,
    });

    clock.advanceMs(60_000);
    const refused = await learner.send();
    expect(refused.status).toBe(429);
    expect(readTutorUsageHeaders(refused.headers)).toEqual({
      used: 100,
      limit: 100,
      nextChangeInSeconds: 10 * 60,
    });

    clock.set('2026-12-28T16:11:00.000Z');
    expect(await loadUsage()).toMatchObject({ used: 99 });
  });

  it('excludes released reservations while counting settled, ceiling_retained, and active reserved turns', async () => {
    const learner = await openLesson();
    // Place the released reservation earliest so it would alter both `used` and `nextChangeInSeconds` if counted.
    await seedCall(learner.learnerId, '2026-12-28T08:00:00.000Z', { status: 'released' });
    await seedCall(learner.learnerId, '2026-12-28T10:00:00.000Z', { status: 'settled' });
    await seedCall(learner.learnerId, '2026-12-28T10:05:00.000Z', { status: 'ceiling_retained' });
    await seedCall(learner.learnerId, '2026-12-28T15:59:30.000Z', { status: 'reserved' });

    const res = await usageGet(
      new Request(`${APP_ORIGIN}/api/tutor/usage`, { headers: { Cookie: learner.cookie() } })
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ used: 3, limit: 100, nextChangeInSeconds: 18 * 3600 });
  });

  it('prefers a strictly longer shared monthly cap over the guest daily spend cap', async () => {
    const guestRes = await createGuestLearnerWithIpLimit({
      request: new Request(`${APP_ORIGIN}/api/lesson/session`, {
        headers: { 'x-forwarded-for': '198.51.100.77' },
      }),
    });
    expect(guestRes.ok).toBe(true);
    if (!guestRes.ok) return;

    const guestId = guestRes.learner.learnerId;
    await seedCall(guestId, '2026-12-28T12:00:00.000Z', {
      costMicrousd: 1_000_000,
      isGuest: true,
    });

    // When both guest daily cap and aggregate daily cap are hit on the same UTC day, guest daily wins ties.
    const sameDayBlocked = await reserveTutorAttemptBudget({
      learnerId: guestId,
      mode: 'lesson',
      logicalTurnId: 'lt_guest_same_day_tie',
      reservedCostMicrousd: 100_000,
      reservedCompletionTokens: 500,
      config: {
        guestAggregateDailyCapMicrousd: 1_000_000,
        aggregateDailyCapMicrousd: 1_000_000,
        aggregateMonthlyCapMicrousd: 10_000_000,
      },
    });
    expect(sameDayBlocked.allowed).toBe(false);
    if (!sameDayBlocked.allowed) {
      expect(sameDayBlocked.reason).toBe('GUEST_DAILY_SPEND_CAP_REACHED');
      expect(sameDayBlocked.retryAt).toBe('2026-12-29T00:00:00.000Z');
    }

    // When the monthly aggregate cap is also hit, it lasts until Jan 1 (strictly longer) and must win.
    const monthlyBlocked = await reserveTutorAttemptBudget({
      learnerId: guestId,
      mode: 'lesson',
      logicalTurnId: 'lt_guest_monthly_wins',
      reservedCostMicrousd: 100_000,
      reservedCompletionTokens: 500,
      config: {
        guestAggregateDailyCapMicrousd: 1_000_000,
        aggregateDailyCapMicrousd: 1_000_000,
        aggregateMonthlyCapMicrousd: 1_000_000,
      },
    });
    expect(monthlyBlocked.allowed).toBe(false);
    if (!monthlyBlocked.allowed) {
      expect(monthlyBlocked.reason).toBe('AGGREGATE_MONTHLY_SPEND_CAP_REACHED');
      expect(monthlyBlocked.retryAt).toBe('2027-01-01T00:00:00.000Z');
    }
  });

  it('gives the count to nobody who is signed out or browsing as a guest', async () => {
    const anonRes = await usageGet(new Request(`${APP_ORIGIN}/api/tutor/usage`));
    expect(anonRes.status).toBe(401);

    const guestRes = await createGuestLearnerWithIpLimit({
      request: new Request(`${APP_ORIGIN}/api/lesson/session`, {
        headers: { 'x-forwarded-for': '198.51.100.88' },
      }),
    });
    expect(guestRes.ok).toBe(true);
    if (!guestRes.ok) return;

    const guestCookie = `${GUEST_SESSION_COOKIE_NAME}=${signGuestCookieToken({
      guestLearnerId: guestRes.learner.learnerId,
      expMs: clock.nowMs() + 3_600_000,
    })}`;
    const guestUsageRes = await usageGet(
      new Request(`${APP_ORIGIN}/api/tutor/usage`, { headers: { Cookie: guestCookie } })
    );
    expect(guestUsageRes.status).toBe(401);
  });

  it('never says quota, rolling or tokens', async () => {
    const texts: string[] = [];
    for (const override of [
      { maxStartsPerMinute: 0 },
      { maxLogicalTurnsPer24h: 0 },
      { maxCompletionTokensPer24h: 0 },
      { aggregateDailyCapMicrousd: 0 },
      { aggregateMonthlyCapMicrousd: 0 },
    ]) {
      setTutorQuotaConfigOverrideForTests(override);
      texts.push((await (await openLesson()).refused()).error);
    }
    expect(new Set(texts).size).toBe(5);
    expect(texts.join(' ')).not.toMatch(/quota|rolling|token/i);
  });
});
