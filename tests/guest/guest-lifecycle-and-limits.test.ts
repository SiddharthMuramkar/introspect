import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { GET as pruneTelemetryGet } from '@/app/api/cron/prune-telemetry/route';
import {
  GUEST_LESSON_ID,
  GUEST_MAX_NEW_PER_IP_PER_DAY,
  GUEST_MAX_TUTOR_MESSAGES,
  GUEST_RETENTION_DAYS,
  GUEST_SESSION_COOKIE_NAME,
  createGuestLearnerWithIpLimit,
  getGuestTutorUsage,
  hashGuestIpAddress,
  isGuestAllowedLessonId,
  pruneExpiredGuestLearners,
  resolveGuestLearner,
  signGuestCookieToken,
  transferGuestProgressToLearner,
  verifyGuestCookieToken,
} from '@/lib/auth/guest';
import {
  admitTutorTurn,
  createOrGetPinnedLessonSession,
  finalizeTutorTurnFenced,
} from '@/lib/db/tutor-sessions';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { MICROUSD_PER_USD } from '@/lib/limits/pricing';
import {
  DEFAULT_TUTOR_QUOTA_CONFIG,
  quotaRejectionToHttpStatus,
} from '@/lib/limits/quotas';
import {
  getAggregateSpendSummary,
  reserveTutorAttemptBudget,
  settleSpendReservation,
} from '@/lib/limits/spend';
import {
  createFixedClock,
  resetAllTestAdapters,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'https://introspect.example.test';

describe('Ticket #67 — Guest learner cookies, salted IP creation cap & 7-day retention (Real Postgres)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
    WORKOS_COOKIE_PASSWORD: process.env.WORKOS_COOKIE_PASSWORD,
    CRON_SECRET: process.env.CRON_SECRET,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t67_guest_life');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    process.env.WORKOS_COOKIE_PASSWORD = 't67-guest-cookie-secret-password-32ch';
    await runMigrations({ connectionString: db.connectionString });
    // Verify idempotency on double run
    const secondRun = await runMigrations({ connectionString: db.connectionString });
    expect(secondRun.applied).toEqual([]);
  });

  afterEach(async () => {
    resetAllTestAdapters();
    await dbQuery(`TRUNCATE guest_ip_creations, spend_reservations RESTART IDENTITY CASCADE`);
    await dbQuery(`DELETE FROM learners`);
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    process.env.WORKOS_COOKIE_PASSWORD = prevEnv.WORKOS_COOKIE_PASSWORD;
    process.env.CRON_SECRET = prevEnv.CRON_SECRET;
    await db.drop();
  });

  it('restricts guest lesson access strictly to topic-1-1-lesson-1 and verifies signed HttpOnly cookies with timingSafeEqual', () => {
    expect(GUEST_LESSON_ID).toBe('topic-1-1-lesson-1');
    expect(isGuestAllowedLessonId('topic-1-1-lesson-1')).toBe(true);
    expect(isGuestAllowedLessonId('topic-1-1-lesson-2')).toBe(false);
    expect(isGuestAllowedLessonId('topic-1-3-lesson-3')).toBe(false);
    expect(isGuestAllowedLessonId('')).toBe(false);
    expect(isGuestAllowedLessonId(null)).toBe(false);

    const clock = createFixedClock('2026-12-25T12:00:00.000Z');
    setServerClock(clock);

    const guestId = crypto.randomUUID();
    const expMs = clock.nowMs() + 7 * 24 * 60 * 60 * 1000;
    const token = signGuestCookieToken({ guestLearnerId: guestId, expMs });

    expect(verifyGuestCookieToken(token)).toEqual({ guestLearnerId: guestId, expMs });

    // Tampered payload or signature must be rejected
    const [body, sig] = token.split('.');
    const forgedBody = Buffer.from(
      JSON.stringify({ guestLearnerId: crypto.randomUUID(), expMs })
    ).toString('base64url');
    expect(verifyGuestCookieToken(`${forgedBody}.${sig}`)).toBeNull();
    expect(verifyGuestCookieToken(`${body}.${sig.slice(0, -2)}AA`)).toBeNull();
    expect(verifyGuestCookieToken('not-a-valid-token')).toBeNull();

    // Expired token must be rejected
    clock.advanceMs(7 * 24 * 60 * 60 * 1000 + 1_000);
    expect(verifyGuestCookieToken(token)).toBeNull();
  });

  it('enforces at most 10 new guests per IP per UTC day under concurrency, stores ONLY a salted hash (never raw IP), and resets next UTC day', async () => {
    const clock = createFixedClock('2026-12-25T10:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();
    const rawIp = '198.51.100.77';
    const expectedHash = hashGuestIpAddress(rawIp);

    expect(expectedHash).toMatch(/^[a-f0-9]{64}$/);
    expect(expectedHash).not.toContain(rawIp);
    expect(hashGuestIpAddress(rawIp, 'salt-a')).not.toBe(hashGuestIpAddress(rawIp, 'salt-b'));

    // Race 15 simultaneous guest creations from the same IP: strictly 10 succeed, 5 rejected!
    const requests = Array.from({ length: 15 }, () =>
      createGuestLearnerWithIpLimit({
        request: new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
          headers: { 'x-forwarded-for': `${rawIp}, 10.0.0.1` },
        }),
        pool,
      })
    );
    const results = await Promise.all(requests);
    const created = results.filter((r) => r.ok);
    const rejected = results.filter((r) => !r.ok);

    expect(created).toHaveLength(GUEST_MAX_NEW_PER_IP_PER_DAY);
    expect(rejected).toHaveLength(5);
    for (const r of rejected) {
      if (!r.ok) {
        expect(r.reason).toBe('IP_LIMIT_EXCEEDED');
        expect(r.retryAfterSeconds).toBeGreaterThan(0);
      }
    }

    // Verify HttpOnly/SameSite/Secure flags and resolved identity on created guest
    const first = created[0];
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.setCookieHeader).toContain(`${GUEST_SESSION_COOKIE_NAME}=`);
      expect(first.setCookieHeader).toContain('HttpOnly');
      expect(first.setCookieHeader).toContain('SameSite=Lax');
      expect(first.setCookieHeader).toContain('Secure');
      expect(first.learner.isGuest).toBe(true);
      expect(first.learner.workosUserId).toBe(`guest:${first.learner.learnerId}`);

      const resolved = await resolveGuestLearner(
        new Request(`${APP_ORIGIN}/api/lesson/session`, {
          headers: { Cookie: first.setCookieHeader.split(';')[0] },
        })
      );
      expect(resolved?.learnerId).toBe(first.learner.learnerId);
      expect(resolved?.isGuest).toBe(true);
    }

    // Verify raw IP NEVER exists anywhere in guest_ip_creations or learners
    const ipRows = await dbQuery<{ ip_hash: string; created_count: number; utc_day: string }>(
      `SELECT ip_hash, created_count, utc_day::text FROM guest_ip_creations`
    );
    expect(ipRows.rows).toHaveLength(1);
    expect(ipRows.rows[0].ip_hash).toBe(expectedHash);
    expect(ipRows.rows[0].created_count).toBe(10);
    expect(JSON.stringify(ipRows.rows)).not.toContain(rawIp);

    // Different IP is completely unaffected on the same day
    const otherIpRes = await createGuestLearnerWithIpLimit({
      request: new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { 'x-vercel-forwarded-for': '203.0.113.42' },
      }),
      pool,
    });
    expect(otherIpRes.ok).toBe(true);

    // Next UTC day resets the IP bucket cleanly
    clock.advanceMs(24 * 60 * 60 * 1000);
    const nextDayRes = await createGuestLearnerWithIpLimit({
      request: new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { 'x-forwarded-for': rawIp },
      }),
      pool,
    });
    expect(nextDayRes.ok).toBe(true);
  });

  it('deletes expired guest records after 7 days via cron while preserving fresh guests, signed-in accounts, and guest spend history', async () => {
    const clock = createFixedClock('2026-12-01T00:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    const realAccount = await upsertLearnerByWorkOsUserId('user_real_keep', 'real@example.test');
    const oldGuestRes = await createGuestLearnerWithIpLimit({
      request: new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { 'x-forwarded-for': '198.51.100.11' },
      }),
      pool,
    });
    expect(oldGuestRes.ok).toBe(true);
    if (!oldGuestRes.ok) throw new Error('Expected guest creation');
    const oldGuestId = oldGuestRes.learner.learnerId;

    // Record a spend_reservation row for oldGuest so we verify spend survives pruning
    await dbQuery(
      `INSERT INTO spend_reservations (
         id, learner_id, mode, reserved_completion_tokens, actual_completion_tokens,
         reserved_cost_microusd, actual_cost_microusd, status, is_guest, created_at
       ) VALUES ('sres_old_guest', $1, 'lesson', 1000, 100, 50000, 25000, 'settled', TRUE, $2)`,
      [oldGuestId, clock.now()]
    );

    // Day 6: create a fresher guest; pruning on Day 6 deletes 0 guests
    clock.advanceMs((GUEST_RETENTION_DAYS - 1) * 24 * 60 * 60 * 1000);
    const freshGuestRes = await createGuestLearnerWithIpLimit({
      request: new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { 'x-forwarded-for': '198.51.100.12' },
      }),
      pool,
    });
    expect(freshGuestRes.ok).toBe(true);
    if (!freshGuestRes.ok) throw new Error('Expected fresh guest creation');
    const freshGuestId = freshGuestRes.learner.learnerId;

    const day6Prune = await pruneExpiredGuestLearners(pool, clock.now());
    expect(day6Prune.deletedGuestCount).toBe(0);

    // Day 7 + 1 second: cron deletes ONLY oldGuest; freshGuest and realAccount survive!
    clock.advanceMs(24 * 60 * 60 * 1000 + 1_000);
    const cronSecret = 'cron_secret_ticket_67_test_32_characters_long';
    process.env.CRON_SECRET = cronSecret;

    const cronRes = await pruneTelemetryGet(
      new Request(`${APP_ORIGIN}/api/cron/prune-telemetry`, {
        headers: { Authorization: `Bearer ${cronSecret}` },
      })
    );
    expect(cronRes.status).toBe(200);
    const cronBody = (await cronRes.json()) as {
      deletedCount: number;
      deletedGuestCount: number;
    };
    expect(cronBody.deletedGuestCount).toBe(1);

    const remainingLearners = await dbQuery<{ id: string; is_guest: boolean }>(
      `SELECT id, is_guest FROM learners`
    );
    expect(new Set(remainingLearners.rows.map((r) => r.id))).toEqual(
      new Set([realAccount.id, freshGuestId])
    );

    // Spend history row survived with learner_id = NULL and is_guest = TRUE!
    const spendRow = await dbQuery<{ learner_id: string | null; is_guest: boolean; actual_cost_microusd: string }>(
      `SELECT learner_id, is_guest, actual_cost_microusd::text FROM spend_reservations WHERE id = 'sres_old_guest'`
    );
    expect(spendRow.rows).toEqual([
      { learner_id: null, is_guest: true, actual_cost_microusd: '25000' },
    ]);
  });

  it('enforces 5 lifetime Tutor messages per guest (excluding released retries) even across days and within 1 minute', async () => {
    const clock = createFixedClock('2026-12-25T10:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    expect(DEFAULT_TUTOR_QUOTA_CONFIG.guestMaxMessages).toBe(GUEST_MAX_TUTOR_MESSAGES);
    expect(DEFAULT_TUTOR_QUOTA_CONFIG.guestAggregateDailyCapMicrousd).toBe(1 * MICROUSD_PER_USD);

    const guestRes = await createGuestLearnerWithIpLimit({
      request: new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { 'x-forwarded-for': '198.51.100.31' },
      }),
      pool,
    });
    expect(guestRes.ok).toBe(true);
    if (!guestRes.ok) throw new Error('Expected guest creation');
    const guestId = guestRes.learner.learnerId;

    // Messages 1..5 all succeed (including a released pre-output retry on turn 3 that doesn't burn an extra slot)
    for (let i = 1; i <= 5; i++) {
      const logicalTurnId = `lt_guest_${i}`;
      const attempt1 = await reserveTutorAttemptBudget({
        learnerId: guestId,
        mode: 'lesson',
        logicalTurnId,
        reservedCostMicrousd: 10_000,
        reservedCompletionTokens: 500,
        pool,
      });
      expect(attempt1.allowed, `turn ${i}`).toBe(true);
      if (!attempt1.allowed) throw new Error('Expected turn allowed');

      if (i === 3) {
        // Pre-output retry replaces released attempt 1 without double-counting
        const attempt2 = await reserveTutorAttemptBudget({
          learnerId: guestId,
          mode: 'lesson',
          logicalTurnId,
          attemptNumber: 2,
          isRetryAttempt: true,
          releasePreviousReservationId: attempt1.reservation.id,
          previousReservationOutcome: 'released',
          reservedCostMicrousd: 10_000,
          reservedCompletionTokens: 500,
          pool,
        });
        expect(attempt2.allowed).toBe(true);
        if (!attempt2.allowed) throw new Error('Expected retry allowed');
        await settleSpendReservation({
          reservationId: attempt2.reservation.id,
          outcome: { status: 'settled', actualCompletionTokens: 100, actualCostMicrousd: 5_000 },
          pool,
        });
      } else {
        await settleSpendReservation({
          reservationId: attempt1.reservation.id,
          outcome: { status: 'settled', actualCompletionTokens: 100, actualCostMicrousd: 5_000 },
          pool,
        });
      }
    }

    // 6th message immediately within the same minute -> GUEST_MESSAGE_LIMIT_REACHED (not starts-per-minute!)
    const sixth = await reserveTutorAttemptBudget({
      learnerId: guestId,
      mode: 'lesson',
      logicalTurnId: 'lt_guest_6',
      reservedCostMicrousd: 10_000,
      reservedCompletionTokens: 500,
      pool,
    });
    expect(sixth.allowed).toBe(false);
    if (!sixth.allowed) {
      expect(sixth.reason).toBe('GUEST_MESSAGE_LIMIT_REACHED');
      expect(quotaRejectionToHttpStatus(sixth.reason)).toBe(429);
    }

    // Reusing an existing logicalTurnId without isRetryAttempt: true MUST NOT bypass the 5-message limit!
    const sixthReused = await reserveTutorAttemptBudget({
      learnerId: guestId,
      mode: 'lesson',
      logicalTurnId: 'lt_guest_1',
      reservedCostMicrousd: 10_000,
      reservedCompletionTokens: 500,
      pool,
    });
    expect(sixthReused.allowed).toBe(false);
    if (!sixthReused.allowed) {
      expect(sixthReused.reason).toBe('GUEST_MESSAGE_LIMIT_REACHED');
    }

    // Even 48 hours later, a guest's 5-message limit is lifetime (does not reset daily)
    clock.advanceMs(48 * 60 * 60 * 1000);
    const sixthLater = await reserveTutorAttemptBudget({
      learnerId: guestId,
      mode: 'lesson',
      logicalTurnId: 'lt_guest_6_later',
      reservedCostMicrousd: 10_000,
      reservedCompletionTokens: 500,
      pool,
    });
    expect(sixthLater.allowed).toBe(false);
    if (!sixthLater.allowed) {
      expect(sixthLater.reason).toBe('GUEST_MESSAGE_LIMIT_REACHED');
    }
  });

  it('enforces a $1/day aggregate guest spend pool inside the $10/day cap with zero overshoot, preserves guest spend after conversion, and keeps signed-in learners unaffected', async () => {
    const clock = createFixedClock('2026-12-25T11:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    const guests = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        createGuestLearnerWithIpLimit({
          request: new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
            headers: { 'x-forwarded-for': `203.0.113.${10 + idx}` },
          }),
          pool,
        })
      )
    );
    const guestIds = guests.map((g) => {
      if (!g.ok) throw new Error('Expected guest');
      return g.learner.learnerId;
    });

    // Race 5 guests concurrently for $0.40 (400,000 micro-USD) each against $1.00 guest cap:
    // Strictly 2 succeed ($0.80 <= $1.00) and 3 fail with GUEST_DAILY_SPEND_CAP_REACHED!
    const race = await Promise.all(
      guestIds.map((gid, idx) =>
        reserveTutorAttemptBudget({
          learnerId: gid,
          mode: 'lesson',
          logicalTurnId: `lt_pool_${idx}`,
          reservedCostMicrousd: 400_000,
          reservedCompletionTokens: 1_000,
          pool,
        })
      )
    );
    const allowed = race.filter((r) => r.allowed);
    const rejected = race.filter((r) => !r.allowed);
    expect(allowed).toHaveLength(2);
    expect(rejected).toHaveLength(3);
    for (const r of rejected) {
      if (!r.allowed) {
        expect(r.reason).toBe('GUEST_DAILY_SPEND_CAP_REACHED');
        expect(quotaRejectionToHttpStatus(r.reason)).toBe(503);
      }
    }

    // Settle the 2 allowed guest reservations at $0.40 each ($0.80 total guest spend)
    for (const r of allowed) {
      if (r.allowed) {
        await settleSpendReservation({
          reservationId: r.reservation.id,
          outcome: { status: 'settled', actualCompletionTokens: 500, actualCostMicrousd: 400_000 },
          pool,
        });
      }
    }

    // Convert one of those guests into a signed-in account: their $0.40 MUST still count in the $1 guest pool!
    const convertedAccount = await upsertLearnerByWorkOsUserId(
      'user_converted_from_guest',
      'converted@example.test'
    );
    const winningGuestId = allowed[0].allowed ? allowed[0].reservation.learnerId! : '';
    const transferRes = await transferGuestProgressToLearner({
      guestLearnerId: winningGuestId,
      targetLearnerId: convertedAccount.id,
      pool,
    });
    expect(transferRes.outcome).toBe('transferred');

    const summary = await getAggregateSpendSummary({ pool });
    expect(summary.guestDailyMicrousd).toBe(800_000);
    expect(summary.dailyMicrousd).toBe(800_000);

    // Another guest requesting $0.25 ($0.80 + $0.25 = $1.05 > $1.00) is STILL blocked!
    const anotherGuest = await createGuestLearnerWithIpLimit({
      request: new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { 'x-forwarded-for': '203.0.113.99' },
      }),
      pool,
    });
    if (!anotherGuest.ok) throw new Error('Expected guest');
    const blockedGuest = await reserveTutorAttemptBudget({
      learnerId: anotherGuest.learner.learnerId,
      mode: 'lesson',
      logicalTurnId: 'lt_pool_after_convert',
      reservedCostMicrousd: 250_000,
      reservedCompletionTokens: 500,
      pool,
    });
    expect(blockedGuest.allowed).toBe(false);
    if (!blockedGuest.allowed) {
      expect(blockedGuest.reason).toBe('GUEST_DAILY_SPEND_CAP_REACHED');
    }

    // Signed-in learner can STILL use the remaining $9.20 of the $10/day total cap!
    const signedIn = await upsertLearnerByWorkOsUserId('user_signed_in_pool', 'real2@example.test');
    const signedInOk = await reserveTutorAttemptBudget({
      learnerId: signedIn.id,
      mode: 'lesson',
      logicalTurnId: 'lt_signed_in_big',
      reservedCostMicrousd: 9_000_000, // $9.00 + $0.80 guest = $9.80 <= $10.00
      reservedCompletionTokens: 10_000,
      pool,
    });
    expect(signedInOk.allowed).toBe(true);

    // And guest spend counts toward the $10/day total cap: $9.80 + $0.50 = $10.30 > $10.00 fails!
    const signedIn2 = await upsertLearnerByWorkOsUserId('user_signed_in_cap', 'real3@example.test');
    const signedInOverTotal = await reserveTutorAttemptBudget({
      learnerId: signedIn2.id,
      mode: 'lesson',
      logicalTurnId: 'lt_signed_in_over',
      reservedCostMicrousd: 500_000,
      reservedCompletionTokens: 1_000,
      pool,
    });
    expect(signedInOverTotal.allowed).toBe(false);
    if (!signedInOverTotal.allowed) {
      expect(signedInOverTotal.reason).toBe('AGGREGATE_DAILY_SPEND_CAP_REACHED');
    }

    // Next UTC day resets the $1/day guest pool!
    clock.advanceMs(24 * 60 * 60 * 1000);
    const nextDayGuest = await reserveTutorAttemptBudget({
      learnerId: anotherGuest.learner.learnerId,
      mode: 'lesson',
      logicalTurnId: 'lt_pool_next_day',
      reservedCostMicrousd: 400_000,
      reservedCompletionTokens: 1_000,
      pool,
    });
    expect(nextDayGuest.allowed).toBe(true);
  });

  it('canonicalizes IPv6 to /64 prefix, unwraps IPv4-mapped IPv6, and enforces 10/day cap across distinct hosts in the same /64 (guest-limits-transfer-F1)', async () => {
    const clock = createFixedClock('2026-12-25T14:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    // Same /64 prefix in expanded vs compressed forms MUST hash identically
    expect(hashGuestIpAddress('2001:db8:abcd:1234::1')).toBe(
      hashGuestIpAddress('2001:0db8:abcd:1234:ffff:eeee:dddd:0099')
    );
    // Different /64 prefixes MUST hash differently
    expect(hashGuestIpAddress('2001:db8:abcd:1234::1')).not.toBe(
      hashGuestIpAddress('2001:db8:abcd:1235::1')
    );
    // IPv4-mapped IPv6 (dotted-decimal AND hex forms) MUST match plain IPv4
    expect(hashGuestIpAddress('::ffff:198.51.100.77')).toBe(
      hashGuestIpAddress('198.51.100.77')
    );
    expect(hashGuestIpAddress('::ffff:c633:644d')).toBe(
      hashGuestIpAddress('198.51.100.77')
    );

    // 12 distinct interface IDs inside the same /64 -> strictly 10 succeed, 2 rejected
    const outcomes = [];
    for (let i = 1; i <= 12; i += 1) {
      outcomes.push(
        await createGuestLearnerWithIpLimit({
          request: new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
            headers: { 'x-forwarded-for': `2001:db8:abcd:9999::${i.toString(16)}` },
          }),
          pool,
        })
      );
    }
    expect(outcomes.filter((o) => o.ok)).toHaveLength(GUEST_MAX_NEW_PER_IP_PER_DAY);
    expect(outcomes.filter((o) => !o.ok)).toHaveLength(2);
  });

  it('falls through blank/whitespace GUEST_IP_HASH_SALT and TELEMETRY_PSEUDONYM_SALT to WORKOS_COOKIE_PASSWORD (guest-limits-transfer-F6)', () => {
    const prevGuestSalt = process.env.GUEST_IP_HASH_SALT;
    const prevTelSalt = process.env.TELEMETRY_PSEUDONYM_SALT;
    const prevCookiePw = process.env.WORKOS_COOKIE_PASSWORD;
    try {
      process.env.WORKOS_COOKIE_PASSWORD = 'explicit-workos-cookie-password-for-f6';
      process.env.GUEST_IP_HASH_SALT = '   ';
      process.env.TELEMETRY_PSEUDONYM_SALT = '';
      expect(hashGuestIpAddress('198.51.100.77')).toBe(
        hashGuestIpAddress('198.51.100.77', 'explicit-workos-cookie-password-for-f6')
      );
    } finally {
      if (prevGuestSalt === undefined) delete process.env.GUEST_IP_HASH_SALT;
      else process.env.GUEST_IP_HASH_SALT = prevGuestSalt;
      if (prevTelSalt === undefined) delete process.env.TELEMETRY_PSEUDONYM_SALT;
      else process.env.TELEMETRY_PSEUDONYM_SALT = prevTelSalt;
      if (prevCookiePw === undefined) delete process.env.WORKOS_COOKIE_PASSWORD;
      else process.env.WORKOS_COOKIE_PASSWORD = prevCookiePw;
    }
  });

  it('aligns getGuestTutorUsage count with spend.ts turn_key when an incomplete turn is retried across two turn_ids (guest-limits-transfer-F7 / tutor-quota-F11)', async () => {
    const clock = createFixedClock('2026-12-25T15:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    const guest = await createGuestLearnerWithIpLimit({
      request: new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { 'x-forwarded-for': '198.51.100.120' },
      }),
      pool,
    });
    if (!guest.ok) throw new Error('expected guest');
    const guestId = guest.learner.learnerId;

    // Budget is only reserved for a turn that is really running, as the Tutor route guarantees.
    await dbQuery(
      `INSERT INTO content_releases (id, version_label, manifest_hash, manifest_json, status)
       VALUES ('rel_usage_test', 'v1', 'hash_usage_test', '{}'::jsonb, 'published')
       ON CONFLICT (id) DO NOTHING`
    );
    await dbQuery(
      `INSERT INTO tutor_sessions (id, learner_id, session_kind, lesson_id, pinned_content_release_id, pinned_corpus_namespace)
       VALUES ('sess_usage_test', $1, 'lesson', $2, 'rel_usage_test', 'ns-usage')`,
      [guestId, GUEST_LESSON_ID]
    );
    const startTurn = (turnId: string, logicalTurnId: string, generation = 1) =>
      dbQuery(
        `INSERT INTO turns (id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at, created_at, updated_at)
         VALUES ($1, 'sess_usage_test', $2, $3, $6, 'running', $4, $5, $5)`,
        [turnId, guestId, logicalTurnId, new Date(clock.nowMs() + 150_000), clock.now(), generation]
      );
    const endTurn = (turnId: string, status: 'completed' | 'failed') =>
      dbQuery(`UPDATE turns SET status = $2 WHERE id = $1`, [turnId, status]);

    await startTurn('turn_g_retry_1', 'lt_g_shared');
    const r1 = await reserveTutorAttemptBudget({
      learnerId: guestId,
      mode: 'lesson',
      turnId: 'turn_g_retry_1',
      logicalTurnId: 'lt_g_shared',
      reservedCostMicrousd: 10_000,
      reservedCompletionTokens: 200,
      pool,
    });
    expect(r1.allowed).toBe(true);
    if (r1.allowed) {
      await settleSpendReservation({
        reservationId: r1.reservation.id,
        outcome: { status: 'settled', actualCompletionTokens: 50, actualCostMicrousd: 5_000 },
        pool,
      });
    }

    await endTurn('turn_g_retry_1', 'failed');

    await startTurn('turn_g_retry_2', 'lt_g_shared', 2);
    const r2 = await reserveTutorAttemptBudget({
      learnerId: guestId,
      mode: 'lesson',
      turnId: 'turn_g_retry_2',
      logicalTurnId: 'lt_g_shared',
      reservedCostMicrousd: 10_000,
      reservedCompletionTokens: 200,
      pool,
    });
    expect(r2.allowed).toBe(true);
    if (r2.allowed) {
      await settleSpendReservation({
        reservationId: r2.reservation.id,
        outcome: { status: 'settled', actualCompletionTokens: 100, actualCostMicrousd: 8_000 },
        pool,
      });
    }

    await endTurn('turn_g_retry_2', 'completed');

    for (let i = 3; i <= 5; i += 1) {
      await startTurn(`turn_g_norm_${i}`, `lt_g_norm_${i}`);
      const r = await reserveTutorAttemptBudget({
        learnerId: guestId,
        mode: 'lesson',
        turnId: `turn_g_norm_${i}`,
        logicalTurnId: `lt_g_norm_${i}`,
        reservedCostMicrousd: 10_000,
        reservedCompletionTokens: 200,
        pool,
      });
      expect(r.allowed).toBe(true);
      if (r.allowed) {
        await settleSpendReservation({
          reservationId: r.reservation.id,
          outcome: { status: 'settled', actualCompletionTokens: 100, actualCostMicrousd: 8_000 },
          pool,
        });
      }
      await endTurn(`turn_g_norm_${i}`, 'completed');
    }

    await startTurn('turn_g_6', 'lt_g_6');
    const r6 = await reserveTutorAttemptBudget({
      learnerId: guestId,
      mode: 'lesson',
      turnId: 'turn_g_6',
      logicalTurnId: 'lt_g_6',
      reservedCostMicrousd: 10_000,
      reservedCompletionTokens: 200,
      pool,
    });
    expect(r6).toMatchObject({ allowed: false, reason: 'GUEST_MESSAGE_LIMIT_REACHED' });

    const usage = await getGuestTutorUsage(guestId, { pool });
    expect(usage).toEqual({ used: 5, limit: GUEST_MAX_TUTOR_MESSAGES });
  });

  it('prevents AB-BA deadlocks between transferGuestProgressToLearner and finalizeTutorTurnFenced and returns stoppedTurnIds (db-F2 / multi-tab-F2 / tutor-quota-F10)', async () => {
    const clock = createFixedClock('2026-12-25T16:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    await dbQuery(
      `INSERT INTO content_releases (id, version_label, manifest_hash, manifest_json, status)
       VALUES ('rel_dl_test', 'v1', 'hash_dl_test', '{}'::jsonb, 'published')
       ON CONFLICT (id) DO NOTHING`
    );

    for (let i = 0; i < 6; i += 1) {
      const guest = await createGuestLearnerWithIpLimit({
        request: new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
          headers: { 'x-forwarded-for': `198.51.100.${130 + i}` },
        }),
        pool,
      });
      if (!guest.ok) throw new Error('expected guest');
      const target = await upsertLearnerByWorkOsUserId(
        `wos_deadlock_target_${i}`,
        `dl-${i}@example.test`
      );

      const { session } = await createOrGetPinnedLessonSession({
        learnerId: guest.learner.learnerId,
        lessonId: GUEST_LESSON_ID,
        pinnedContentReleaseId: 'rel_dl_test',
        pinnedCorpusNamespace: 'ns_dl_test',
        totalBeats: 4,
      });

      const admitted = await admitTutorTurn({
        sessionId: session.id,
        learnerId: guest.learner.learnerId,
        logicalTurnId: `lt_dl_${i}`,
        resolvedNamespace: 'ns_dl_test',
      });
      if (!admitted.admitted) throw new Error('expected admitted');

      const [transferRes, finalizeRes] = await Promise.all([
        transferGuestProgressToLearner({
          guestLearnerId: guest.learner.learnerId,
          targetLearnerId: target.id,
          pool,
        }),
        finalizeTutorTurnFenced({
          turnId: admitted.turn.id,
          sessionId: session.id,
          learnerId: guest.learner.learnerId,
          logicalTurnId: `lt_dl_${i}`,
          expectedGeneration: admitted.turn.generation,
          status: 'completed',
          finishReason: 'stop',
          inputTokens: 100,
          completionTokens: 50,
          cachedTokens: 0,
          userMessageText: JSON.stringify({
            id: `u_dl_${i}`,
            role: 'user',
            parts: [{ type: 'text', text: 'Hi' }],
          }),
          assistantMessageText: JSON.stringify({
            id: `a_dl_${i}`,
            role: 'assistant',
            parts: [{ type: 'text', text: 'Hello' }],
          }),
        }),
      ]);

      expect(transferRes.outcome).toBe('transferred');
      if (transferRes.outcome === 'transferred') {
        if (finalizeRes.fenced) {
          expect((transferRes as { stoppedTurnIds?: string[] }).stoppedTurnIds).toEqual([
            admitted.turn.id,
          ]);
        } else {
          expect(finalizeRes.committed).toBe(true);
        }
      }
    }

    const guest2 = await createGuestLearnerWithIpLimit({
      request: new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { 'x-forwarded-for': '198.51.100.180' },
      }),
      pool,
    });
    if (!guest2.ok) throw new Error('expected guest2');
    const existingAccount = await upsertLearnerByWorkOsUserId(
      'wos_existing_stopped_ids',
      'existing-stopped@example.test'
    );
    await createOrGetPinnedLessonSession({
      learnerId: existingAccount.id,
      lessonId: GUEST_LESSON_ID,
      pinnedContentReleaseId: 'rel_dl_test',
      pinnedCorpusNamespace: 'ns_dl_test',
      totalBeats: 4,
    });
    const { session: guest2Sess } = await createOrGetPinnedLessonSession({
      learnerId: guest2.learner.learnerId,
      lessonId: GUEST_LESSON_ID,
      pinnedContentReleaseId: 'rel_dl_test',
      pinnedCorpusNamespace: 'ns_dl_test',
      totalBeats: 4,
    });
    const admitted2 = await admitTutorTurn({
      sessionId: guest2Sess.id,
      learnerId: guest2.learner.learnerId,
      logicalTurnId: 'lt_dl_kept',
      resolvedNamespace: 'ns_dl_test',
    });
    if (!admitted2.admitted) throw new Error('expected admitted2');

    const keptRes = await transferGuestProgressToLearner({
      guestLearnerId: guest2.learner.learnerId,
      targetLearnerId: existingAccount.id,
      pool,
    });
    expect(keptRes.outcome).toBe('kept_existing_account_progress');
    expect((keptRes as { stoppedTurnIds?: string[] }).stoppedTurnIds).toEqual([
      admitted2.turn.id,
    ]);
  });
});
