import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import {
  getAggregateSpendSummary,
  raiseTutorReservation,
  reserveTutorAttemptBudget,
  settleSpendReservation,
} from '@/lib/limits/spend';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const CHAT = { reservedCompletionTokens: 4_096, reservedCostMicrousd: 14_746 };
const NEW_VIEW = { reservedCompletionTokens: 16_384, reservedCostMicrousd: 68_813 };

describe('#157 raising an open reservation when a chat turn becomes a new view', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t157_raise');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });
  });

  afterEach(async () => {
    await dbQuery('TRUNCATE spend_reservations, operational_alerts RESTART IDENTITY CASCADE');
  });

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  });

  async function openChatTurn(name: string) {
    const learner = await upsertLearnerByWorkOsUserId(`wos_raise_${name}`, `${name}@example.com`);
    const res = await reserveTutorAttemptBudget({ learnerId: learner.id, mode: 'lesson', ...CHAT });
    if (!res.allowed) throw new Error(res.reason);
    return { learnerId: learner.id, reservationId: res.reservation.id };
  }

  it('replaces the turn\'s own amount instead of adding to it', async () => {
    const turn = await openChatTurn('own');
    const config = { aggregateDailyCapMicrousd: 68_813, maxCompletionTokensPer24h: 16_384 };
    expect(await raiseTutorReservation({ ...turn, ...NEW_VIEW, config })).toEqual({ allowed: true });
    expect((await getAggregateSpendSummary()).dailyMicrousd).toBe(68_813);
    // Asking again, or for less, changes nothing.
    expect(await raiseTutorReservation({ ...turn, ...CHAT, config })).toEqual({ allowed: true });
    expect((await getAggregateSpendSummary()).dailyMicrousd).toBe(68_813);
  });

  it('never lets turns that are raised at the same moment go over the daily cap together', async () => {
    const turns = [];
    for (let i = 0; i < 6; i += 1) turns.push(await openChatTurn(`race_${i}`));
    // 6 * 14,746 = 88,476 is held. Each raise adds 54,067, so exactly 2 fit under 200,000.
    const config = { aggregateDailyCapMicrousd: 200_000 };
    const results = await Promise.all(
      turns.map((turn) => raiseTutorReservation({ ...turn, ...NEW_VIEW, config }))
    );
    expect(results.filter((r) => r.allowed)).toHaveLength(2);
    expect(results.filter((r) => !r.allowed)).toEqual(
      Array(4).fill({ allowed: false, reason: 'AGGREGATE_DAILY_SPEND_CAP_REACHED' })
    );
    expect((await getAggregateSpendSummary()).dailyMicrousd).toBe(196_610);
  });

  it.each([
    ['AGGREGATE_MONTHLY_SPEND_CAP_REACHED', { aggregateMonthlyCapMicrousd: 68_812 }],
    ['DAILY_COMPLETION_TOKENS_EXCEEDED', { maxCompletionTokensPer24h: 16_383 }],
  ])('refuses with %s and leaves the smaller amount in place', async (reason, config) => {
    const turn = await openChatTurn(reason.toLowerCase());
    expect(await raiseTutorReservation({ ...turn, ...NEW_VIEW, config })).toEqual({
      allowed: false,
      reason,
    });
    expect((await getAggregateSpendSummary()).dailyMicrousd).toBe(14_746);
  });

  it('holds guests to their own daily pool', async () => {
    const guestId = '00000000-0000-4000-8000-000000000157';
    await dbQuery(
      `INSERT INTO learners (id, workos_user_id, email, is_guest) VALUES ($1, 'guest:t157', NULL, TRUE)`,
      [guestId]
    );
    const res = await reserveTutorAttemptBudget({ learnerId: guestId, mode: 'lesson', ...CHAT });
    if (!res.allowed) throw new Error(res.reason);
    expect(
      await raiseTutorReservation({
        reservationId: res.reservation.id,
        learnerId: guestId,
        ...NEW_VIEW,
        config: { guestAggregateDailyCapMicrousd: 68_812 },
      })
    ).toEqual({ allowed: false, reason: 'GUEST_DAILY_SPEND_CAP_REACHED' });
  });

  it('refuses a reservation that is closed or belongs to another learner', async () => {
    const turn = await openChatTurn('closed');
    const other = await openChatTurn('other');
    const fenced = { allowed: false, reason: 'TURN_FENCED' };
    expect(
      await raiseTutorReservation({ ...turn, learnerId: other.learnerId, ...NEW_VIEW })
    ).toEqual(fenced);
    await settleSpendReservation({
      reservationId: turn.reservationId,
      outcome: { status: 'settled', actualCompletionTokens: 10, actualCostMicrousd: 100 },
    });
    expect(await raiseTutorReservation({ ...turn, ...NEW_VIEW })).toEqual(fenced);
    expect((await getAggregateSpendSummary()).dailyMicrousd).toBe(14_846);
  });
});
