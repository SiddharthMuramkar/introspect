import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import {
  LITHOSAI_BASE_PRICING,
  MICROUSD_PER_USD,
  computeLithosAttemptCostMicrousd,
  computeWorstCaseAttemptReservation,
} from '@/lib/limits/pricing';
import {
  DEFAULT_TUTOR_QUOTA_CONFIG,
  quotaRejectionToHttpStatus,
  setTutorQuotaConfigOverrideForTests,
} from '@/lib/limits/quotas';
import {
  SPEND_RESERVATION_TURN_KEY_SQL,
  getAggregateSpendSummary,
  reconcileRetainedSpendReservation,
  reserveTutorAttemptBudget,
  settleSpendReservation,
} from '@/lib/limits/spend';
import {
  getPineconeRuUsageSummary,
  recordPineconeRuUsage,
  setPineconeRuConfigOverrideForTests,
} from '@/lib/limits/pinecone-ru';
import {
  fetchCoreLessonSources,
  searchDocs,
  type PineconeSearchTransport,
} from '@/lib/pinecone/client';
import {
  clearAlertSinks,
  listOperationalAlerts,
  registerAlertSink,
  type OperationalAlertRecord,
} from '@/lib/telemetry/alerts';
import {
  createFixedClock,
  resetAllTestAdapters,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

describe('Ticket #37 — Atomic Rolling Quotas, Concurrency-Safe Spend Reservations & Pinecone RU 95% Cap (Real Postgres)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t37_quotas');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });
  });

  afterEach(async () => {
    clearAlertSinks();
    setTutorQuotaConfigOverrideForTests(null);
    setPineconeRuConfigOverrideForTests(null);
    resetAllTestAdapters();
    // Clean reservation/RU/alert ledgers between tests for deterministic assertions
    await dbQuery(`TRUNCATE spend_reservations, pinecone_ru_usage, operational_alerts RESTART IDENTITY CASCADE`);
  });

  afterAll(async () => {
    clearAlertSinks();
    setTutorQuotaConfigOverrideForTests(null);
    setPineconeRuConfigOverrideForTests(null);
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  });

  it('uses exact integer micro-USD LithosAI Base regular pricing ($0.15 / $0.003 / $1.20 per 1M) with zero float drift', () => {
    expect(LITHOSAI_BASE_PRICING.modelId).toBe('deepseek-ai/DeepSeek-V4.1-Flash');
    expect(LITHOSAI_BASE_PRICING.allowedReasoningLevels).toEqual(['none', 'low']);
    expect(LITHOSAI_BASE_PRICING.allowedReasoningLevels).not.toContain('max');
    expect(LITHOSAI_BASE_PRICING.lockedToolChoice).toBe('auto');
    expect(LITHOSAI_BASE_PRICING.inputMicrousdPer1M).toBe(150_000);
    expect(LITHOSAI_BASE_PRICING.cachedInputMicrousdPer1M).toBe(3_000);
    expect(LITHOSAI_BASE_PRICING.completionMicrousdPer1M).toBe(1_200_000);

    const worstCase = computeWorstCaseAttemptReservation();
    expect(worstCase.reservedInputTokens).toBe(32_768);
    expect(worstCase.reservedCompletionTokens).toBe(32_768);
    // ceil((32,768 * 150,000 + 32,768 * 1,200,000) / 1,000,000) = ceil(44,236.8) = 44,237 microusd ($0.044237)
    expect(worstCase.reservedCostMicrousd).toBe(44_237);
    expect(Number.isInteger(worstCase.reservedCostMicrousd)).toBe(true);

    // Cached input discount verified with exact BigInt ceiling math
    const uncachedCost = computeLithosAttemptCostMicrousd({
      inputTokens: 10_000,
      completionTokens: 1_000,
      cachedTokens: 0,
    });
    const cachedCost = computeLithosAttemptCostMicrousd({
      inputTokens: 10_000,
      completionTokens: 1_000,
      cachedTokens: 8_000,
    });
    // 10k * $0.15/1M = 1,500; 1k * $1.20/1M = 1,200 => 2,700 microusd
    expect(uncachedCost).toBe(1_500 + 1_200);
    // 2k * $0.15/1M = 300; 8k * $0.003/1M = 24; 1k * $1.20/1M = 1,200 => 1,524 microusd
    expect(cachedCost).toBe(300 + 24 + 1_200);
    expect(cachedCost).toBeLessThan(uncachedCost);

    // Default spec quotas match exactly
    expect(DEFAULT_TUTOR_QUOTA_CONFIG.maxInFlightPerLearner).toBe(1);
    expect(DEFAULT_TUTOR_QUOTA_CONFIG.maxStartsPerMinute).toBe(5);
    expect(DEFAULT_TUTOR_QUOTA_CONFIG.maxLogicalTurnsPer24h).toBe(100);
    expect(DEFAULT_TUTOR_QUOTA_CONFIG.maxCompletionTokensPer24h).toBe(250_000);
    expect(DEFAULT_TUTOR_QUOTA_CONFIG.aggregateDailyCapMicrousd).toBe(10 * MICROUSD_PER_USD);
    expect(DEFAULT_TUTOR_QUOTA_CONFIG.aggregateMonthlyCapMicrousd).toBe(200 * MICROUSD_PER_USD);
  });

  it('enforces 1 in-flight turn per learner with ZERO overshoot under 10 concurrent Promise.all reservations', async () => {
    const clock = createFixedClock('2026-12-23T12:00:00.000Z');
    setServerClock(clock);

    const learner = await upsertLearnerByWorkOsUserId('wos_t37_inflight_race', 'inflight@example.com');

    const results = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        reserveTutorAttemptBudget({
          learnerId: learner.id,
          mode: 'lesson',
          logicalTurnId: `lt_race_${idx}`,
        })
      )
    );

    const allowed = results.filter((r) => r.allowed);
    const rejected = results.filter((r) => !r.allowed);

    expect(allowed).toHaveLength(1);
    expect(rejected).toHaveLength(9);
    for (const r of rejected) {
      if (!r.allowed) {
        expect(r.reason).toBe('IN_FLIGHT_TURN_EXCEEDED');
      }
    }

    // Verify exactly 1 reserved row in Postgres
    const rows = await dbQuery<{ status: string }>(
      `SELECT status FROM spend_reservations WHERE learner_id = $1`,
      [learner.id]
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0].status).toBe('reserved');

    // Once settled, a subsequent reservation succeeds immediately
    if (allowed[0].allowed) {
      await settleSpendReservation({
        reservationId: allowed[0].reservation.id,
        outcome: {
          status: 'settled',
          actualCompletionTokens: 120,
          actualCostMicrousd: 500,
        },
      });
    }

    const afterSettle = await reserveTutorAttemptBudget({
      learnerId: learner.id,
      mode: 'lesson',
      logicalTurnId: 'lt_after_settle',
    });
    expect(afterSettle.allowed).toBe(true);
  });

  it('enforces $10/day & $200/month aggregate spend caps with ZERO overshoot under 10 concurrent learners (deadlock-free)', async () => {
    const clock = createFixedClock('2026-12-23T12:00:00.000Z');
    setServerClock(clock);

    // Create 10 distinct learners racing concurrently against the global spend_ledger_locks mutex
    const learners = await Promise.all(
      Array.from({ length: 10 }, (_, idx) =>
        upsertLearnerByWorkOsUserId(`wos_t37_daily_race_${idx}`, `daily_${idx}@example.com`)
      )
    );

    const sinkAlerts: OperationalAlertRecord[] = [];
    registerAlertSink((a) => {
      sinkAlerts.push(a);
    });

    // Each worst-case attempt reserves $3.00 (3_000_000 microusd) against the real $10.00/day cap:
    // Exactly 3 ($9.00 <= $10.00) MUST succeed and 7 MUST be rejected ($12.00 > $10.00)!
    const raceResults = await Promise.all(
      learners.map((learner, idx) =>
        reserveTutorAttemptBudget({
          learnerId: learner.id,
          mode: 'lesson',
          logicalTurnId: `lt_agg_daily_${idx}`,
          reservedCostMicrousd: 3_000_000,
          reservedCompletionTokens: 10_000,
        })
      )
    );

    const allowed = raceResults.filter((r) => r.allowed);
    const rejected = raceResults.filter((r) => !r.allowed);

    expect(allowed).toHaveLength(3);
    expect(rejected).toHaveLength(7);
    for (const r of rejected) {
      if (!r.allowed) {
        expect(r.reason).toBe('AGGREGATE_DAILY_SPEND_CAP_REACHED');
        expect(r.retryAfterSeconds).toBeGreaterThan(0);
      }
    }

    const summary = await getAggregateSpendSummary();
    expect(summary.dailyMicrousd).toBe(9_000_000);
    expect(summary.dailyMicrousd).toBeLessThanOrEqual(10_000_000);
    expect(summary.monthlyMicrousd).toBe(9_000_000);

    // At $9/$10 (90%), BOTH spend_70 (warning) and spend_90 (critical) alerts MUST have fired!
    const kinds = new Set(sinkAlerts.map((a) => a.alertKind));
    expect(kinds.has('spend_70')).toBe(true);
    expect(kinds.has('spend_90')).toBe(true);

    // Settle all 3 reservations to actual $3.00 each so they stay recorded as spent
    for (const r of allowed) {
      if (r.allowed) {
        await settleSpendReservation({
          reservationId: r.reservation.id,
          outcome: {
            status: 'settled',
            actualCompletionTokens: 1_000,
            actualCostMicrousd: 3_000_000,
          },
        });
      }
    }

    // Advance ServerClock to next UTC day (+24h): $10/day resets while $200/month accumulates!
    clock.advanceMs(24 * 60 * 60 * 1000);
    const nextDaySummary = await getAggregateSpendSummary();
    expect(nextDaySummary.dailyMicrousd).toBe(0);
    expect(nextDaySummary.monthlyMicrousd).toBe(9_000_000);

    // Now race 8 learners against the $200/month cap (already $9 spent this month; cap $15/month -> only 2 x $3 = $6 fit!)
    const monthlyRace = await Promise.all(
      learners.slice(0, 8).map((learner, idx) =>
        reserveTutorAttemptBudget({
          learnerId: learner.id,
          mode: 'debrief',
          logicalTurnId: `lt_agg_month_${idx}`,
          reservedCostMicrousd: 3_000_000,
          reservedCompletionTokens: 10_000,
          config: {
            aggregateDailyCapMicrousd: 10_000_000,
            aggregateMonthlyCapMicrousd: 15_000_000,
          },
        })
      )
    );

    const monthlyAllowed = monthlyRace.filter((r) => r.allowed);
    const monthlyRejected = monthlyRace.filter((r) => !r.allowed);
    expect(monthlyAllowed).toHaveLength(2);
    expect(monthlyRejected).toHaveLength(6);
    for (const r of monthlyRejected) {
      if (!r.allowed) {
        expect(r.reason).toBe('AGGREGATE_MONTHLY_SPEND_CAP_REACHED');
      }
    }

    const monthEndSummary = await getAggregateSpendSummary({
      config: { aggregateMonthlyCapMicrousd: 15_000_000 },
    });
    expect(monthEndSummary.monthlyMicrousd).toBe(15_000_000);

    // Advance ServerClock into next calendar month (2027-01-01): monthly cap resets cleanly!
    clock.set('2027-01-01T00:05:00.000Z');
    const janSummary = await getAggregateSpendSummary();
    expect(janSummary.monthlyMicrousd).toBe(0);
    expect(janSummary.dailyMicrousd).toBe(0);
  });

  it('enforces 5 starts/min, 100 logical turns/24h (without double-counting retries), 250k completion tokens/24h, settlement release, ceiling retention, and rolling clock expiry', async () => {
    const clock = createFixedClock('2026-12-23T08:00:00.000Z');
    setServerClock(clock);

    const learner = await upsertLearnerByWorkOsUserId('wos_t37_rolling', 'rolling@example.com');

    // 1. 5 starts per rolling 60s (using concurrency race with maxInFlight raised to test starts/min atomicity!)
    const startRace = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        reserveTutorAttemptBudget({
          learnerId: learner.id,
          mode: 'lesson',
          logicalTurnId: `lt_min_${idx}`,
          reservedCompletionTokens: 1_000,
          reservedCostMicrousd: 10_000,
          config: { maxInFlightPerLearner: 10 },
        })
      )
    );

    const allowedMin = startRace.filter((r) => r.allowed);
    const rejectedMin = startRace.filter((r) => !r.allowed);
    expect(allowedMin).toHaveLength(5);
    expect(rejectedMin).toHaveLength(3);
    for (const r of rejectedMin) {
      if (!r.allowed) expect(r.reason).toBe('STARTS_PER_MINUTE_EXCEEDED');
    }

    // Settle all 5 to low actual tokens
    for (const r of allowedMin) {
      if (r.allowed) {
        await settleSpendReservation({
          reservationId: r.reservation.id,
          outcome: {
            status: 'settled',
            actualCompletionTokens: 100,
            actualCostMicrousd: 500,
          },
        });
      }
    }

    // Pre-output retry on an EXISTING logicalTurnId from that minute MUST NOT double-count starts/min!
    const existingLogicalTurnId = allowedMin[0].allowed ? allowedMin[0].reservation.logicalTurnId : '';
    const retryWithinMin = await reserveTutorAttemptBudget({
      learnerId: learner.id,
      mode: 'lesson',
      logicalTurnId: existingLogicalTurnId,
      attemptNumber: 2,
      isRetryAttempt: true,
      reservedCompletionTokens: 1_000,
      reservedCostMicrousd: 10_000,
    });
    expect(retryWithinMin.allowed).toBe(true);
    if (retryWithinMin.allowed) {
      await settleSpendReservation({
        reservationId: retryWithinMin.reservation.id,
        outcome: { status: 'settled', actualCompletionTokens: 100, actualCostMicrousd: 500 },
      });
    }

    // Advance ServerClock +61s -> rolling 60s window expires, starts succeed again!
    clock.advanceMs(61_000);

    // 2. Reach exactly 100 distinct logical turns in rolling 24h (already have 5, add 95 more, 5 a minute)
    let lastLogicalTurnId = '';
    for (let i = 5; i < 100; i += 1) {
      if (i % 5 === 0) clock.advanceMs(61_000);
      lastLogicalTurnId = `lt_24h_${i}`;
      const res = await reserveTutorAttemptBudget({
        learnerId: learner.id,
        mode: 'drill',
        logicalTurnId: lastLogicalTurnId,
        reservedCompletionTokens: 500,
        reservedCostMicrousd: 5_000,
      });
      expect(res.allowed).toBe(true);
      if (res.allowed) {
        await settleSpendReservation({
          reservationId: res.reservation.id,
          outcome: { status: 'settled', actualCompletionTokens: 100, actualCostMicrousd: 500 },
        });
      }
    }

    clock.advanceMs(61_000);

    // 101st distinct logical turn MUST be rejected with DAILY_LOGICAL_TURNS_EXCEEDED!
    const turn101 = await reserveTutorAttemptBudget({
      learnerId: learner.id,
      mode: 'lesson',
      logicalTurnId: 'lt_24h_101_blocked',
      reservedCompletionTokens: 500,
      reservedCostMicrousd: 5_000,
    });
    expect(turn101.allowed).toBe(false);
    if (!turn101.allowed) {
      expect(turn101.reason).toBe('DAILY_LOGICAL_TURNS_EXCEEDED');
    }

    // Pre-output retry on the 100th logical turn (`attemptNumber: 2`, same `logicalTurnId`) MUST STILL SUCCEED!
    const retryTurn100 = await reserveTutorAttemptBudget({
      learnerId: learner.id,
      mode: 'drill',
      logicalTurnId: lastLogicalTurnId,
      attemptNumber: 2,
      isRetryAttempt: true,
      reservedCompletionTokens: 500,
      reservedCostMicrousd: 5_000,
    });
    expect(retryTurn100.allowed).toBe(true);
    if (retryTurn100.allowed) {
      // Aborted before send -> 'released' frees tokens & cost completely!
      await settleSpendReservation({
        reservationId: retryTurn100.reservation.id,
        outcome: { status: 'released' },
      });
    }

    // Advance clock +24h+1s -> rolling 24h turn window expires cleanly!
    clock.advanceMs(24 * 60 * 60 * 1000 + 1_000);

    // 3. Test 250,000 completion tokens / 24h + ceiling_retained + settlement excess release!
    // 7 attempts * 32,768 = 229,376 tokens; 8th would be 262,144 > 250,000 -> MUST reject!
    const retainedIds: string[] = [];
    for (let i = 0; i < 7; i += 1) {
      if (i === 5) clock.advanceMs(61_000);
      const res = await reserveTutorAttemptBudget({
        learnerId: learner.id,
        mode: 'lesson',
        logicalTurnId: `lt_tok_${i}`,
        // Default 32,768 completion tokens
      });
      expect(res.allowed).toBe(true);
      if (res.allowed) {
        // Provider died with UNKNOWN usage -> retain full 32,768 ceiling!
        await settleSpendReservation({
          reservationId: res.reservation.id,
          outcome: { status: 'ceiling_retained' },
        });
        retainedIds.push(res.reservation.id);
      }
    }

    clock.advanceMs(61_000);
    // 8th attempt wants 32,768 tokens -> 229,376 + 32,768 = 262,144 > 250,000 -> REJECTED!
    const tokenBlocked = await reserveTutorAttemptBudget({
      learnerId: learner.id,
      mode: 'lesson',
      logicalTurnId: 'lt_tok_8_blocked',
    });
    expect(tokenBlocked.allowed).toBe(false);
    if (!tokenBlocked.allowed) {
      expect(tokenBlocked.reason).toBe('DAILY_COMPLETION_TOKENS_EXCEEDED');
    }

    // Reconcile ONE retained reservation down from 32,768 -> 200 actual tokens: frees 32,568 tokens!
    const reconciled = await reconcileRetainedSpendReservation({
      reservationId: retainedIds[0],
      actualCompletionTokens: 200,
      actualCostMicrousd: 1_000,
    });
    expect(reconciled.updated).toBe(true);
    expect(reconciled.reservation?.status).toBe('settled');

    // Now 8th attempt fits (196,808 + 32,768 = 229,576 <= 250,000) and SUCCEEDS!
    const tokenAfterReconcile = await reserveTutorAttemptBudget({
      learnerId: learner.id,
      mode: 'lesson',
      logicalTurnId: 'lt_tok_8_after_reconcile',
    });
    expect(tokenAfterReconcile.allowed).toBe(true);
  });

  it('tracks Pinecone RU alerts at 70%/90% and caps discretionary search_docs at 95% while NEVER blocking deterministic preloads', async () => {
    const clock = createFixedClock('2026-12-23T10:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    const firedAlerts: OperationalAlertRecord[] = [];
    registerAlertSink((a) => {
      firedAlerts.push(a);
    });

    const ruConfig = { monthlyRuBudget: 100 };

    // Consume 70 RU (70%) -> pinecone_ru_70 warning fires
    await recordPineconeRuUsage({
      operation: 'search_docs',
      discretionary: true,
      ruUnits: 70,
      config: ruConfig,
      pool,
    });
    expect(firedAlerts.map((a) => a.alertKind)).toContain('pinecone_ru_70');
    expect(firedAlerts.map((a) => a.alertKind)).not.toContain('pinecone_ru_90');

    // Consume +20 RU -> 90 RU (90%) -> pinecone_ru_90 critical fires
    await recordPineconeRuUsage({
      operation: 'search_docs',
      discretionary: true,
      ruUnits: 20,
      config: ruConfig,
      pool,
    });
    expect(firedAlerts.map((a) => a.alertKind)).toContain('pinecone_ru_90');

    // Consume +5 RU -> 95 RU (95%) -> pinecone_ru_95_cap critical fires
    await recordPineconeRuUsage({
      operation: 'search_docs',
      discretionary: true,
      ruUnits: 5,
      config: ruConfig,
      pool,
    });
    expect(firedAlerts.map((a) => a.alertKind)).toContain('pinecone_ru_95_cap');

    const searchSpy = vi.fn();
    const transport: PineconeSearchTransport = {
      async search(req) {
        searchSpy(req);
        return { namespace: 'ns-test', matches: [] };
      },
      async fetch() {
        return {
          namespace: 'ns-test',
          documents: {
            'agent-sdk/hooks#pretooluse#000': {
              chunk_text: 'PreToolUse hooks enforce deterministic denials.',
              heading_path: 'Hooks > PreToolUse',
              section_key: 'agent-sdk/hooks#pretooluse',
              doc_slug: 'agent-sdk/hooks',
              source_portal: 'platform.claude.com',
              exam_domains: ['d1'],
              task_statements: ['1.5'],
              product_area: 'agent-sdk',
              scope_status: 'core',
              symbols: ['PreToolUse'],
              citation_url: 'https://platform.claude.com/docs/en/agent-sdk/hooks#pretooluse',
              doc_title: 'Agent SDK Hooks',
              doc_version: '2026-12',
              chunk_index: 0,
              chunk_count: 1,
            },
          },
        };
      },
    };

    // Discretionary searchDocs MUST be capped cleanly WITHOUT calling transport.search!
    const cappedSearch = await searchDocs(
      { query: 'PreToolUse permissionDecision', namespace: 'ns-test' },
      {
        transport,
        ruTracking: { enabled: true, pool, config: ruConfig, now: clock.now() },
      }
    );
    expect(searchSpy).not.toHaveBeenCalled();
    expect(cappedSearch.degraded).toBe(true);
    expect(cappedSearch.degradationReason).toBe('pinecone_ru_capped');
    expect(cappedSearch.degradationMessage).toMatch(/95%|saved evidence|unavailable/i);
    expect(cappedSearch.chunks).toEqual([]);

    // Deterministic preload (`fetchCoreLessonSources`) MUST NEVER be blocked by the 95% cap!
    const preloaded = await fetchCoreLessonSources(
      [{ type: 'section', sectionKey: 'agent-sdk/hooks#pretooluse' }],
      {
        namespace: 'ns-test',
        transport,
        ruTracking: { enabled: true, pool, config: ruConfig, now: clock.now() },
      }
    );
    expect(preloaded.chunks).toHaveLength(1);
    expect(preloaded.chunks[0].sectionKey).toBe('agent-sdk/hooks#pretooluse');

    // Preload still recorded its RU (95 + 4 = 99 RU)
    const ruSummary = await getPineconeRuUsageSummary({ pool, config: ruConfig, now: clock.now() });
    expect(ruSummary.monthlyRu).toBe(99);
    expect(ruSummary.discretionaryCapActive).toBe(true);

    // Confirm all 3 alert rows persisted cleanly in Postgres
    const persistedAlerts = await listOperationalAlerts({ pool });
    const persistedKinds = new Set(persistedAlerts.map((a) => a.alertKind));
    expect(persistedKinds.has('pinecone_ru_70')).toBe(true);
    expect(persistedKinds.has('pinecone_ru_90')).toBe(true);
    expect(persistedKinds.has('pinecone_ru_95_cap')).toBe(true);
  });

  it('rejects logicalTurnId reuse from bypassing 5/min and 100/24h quotas when isRetryAttempt is not explicitly true', async () => {
    const clock = createFixedClock('2026-12-23T14:00:00.000Z');
    setServerClock(clock);

    const learner = await upsertLearnerByWorkOsUserId('wos_t37_reuse_bypass', 'reuse-bypass@example.com');

    // Attempt 5 initial calls reusing the EXACT SAME logicalTurnId without isRetryAttempt: true
    for (let i = 0; i < 5; i += 1) {
      const res = await reserveTutorAttemptBudget({
        learnerId: learner.id,
        mode: 'lesson',
        logicalTurnId: 'lt_reused_bypass',
        reservedCompletionTokens: 500,
        reservedCostMicrousd: 5_000,
      });
      expect(res.allowed, `attempt ${i + 1}`).toBe(true);
      if (res.allowed) {
        await settleSpendReservation({
          reservationId: res.reservation.id,
          outcome: { status: 'ceiling_retained' },
        });
      }
    }

    // 6th call within the same minute reusing 'lt_reused_bypass' MUST hit STARTS_PER_MINUTE_EXCEEDED!
    const sixthInMinute = await reserveTutorAttemptBudget({
      learnerId: learner.id,
      mode: 'lesson',
      logicalTurnId: 'lt_reused_bypass',
      reservedCompletionTokens: 500,
      reservedCostMicrousd: 5_000,
    });
    expect(sixthInMinute.allowed).toBe(false);
    if (!sixthInMinute.allowed) {
      expect(sixthInMinute.reason).toBe('STARTS_PER_MINUTE_EXCEEDED');
    }

    // Fill the remaining 95 turns across minutes reusing the same logicalTurnId -> hits 100/24h cap!
    for (let i = 5; i < 100; i += 1) {
      if (i % 5 === 0) clock.advanceMs(61_000);
      const res = await reserveTutorAttemptBudget({
        learnerId: learner.id,
        mode: 'lesson',
        logicalTurnId: 'lt_reused_bypass',
        reservedCompletionTokens: 500,
        reservedCostMicrousd: 5_000,
      });
      expect(res.allowed, `24h attempt ${i + 1}`).toBe(true);
      if (res.allowed) {
        await settleSpendReservation({
          reservationId: res.reservation.id,
          outcome: { status: 'settled', actualCompletionTokens: 100, actualCostMicrousd: 500 },
        });
      }
    }

    clock.advanceMs(61_000);
    const hundredFirst = await reserveTutorAttemptBudget({
      learnerId: learner.id,
      mode: 'lesson',
      logicalTurnId: 'lt_reused_bypass',
      reservedCompletionTokens: 500,
      reservedCostMicrousd: 5_000,
    });
    expect(hundredFirst.allowed).toBe(false);
    if (!hundredFirst.allowed) {
      expect(hundredFirst.reason).toBe('DAILY_LOGICAL_TURNS_EXCEEDED');
    }
  });

  it('fences stopped/mismatched turns and active in-progress assessments inside reserveTutorAttemptBudget, and exempts terminal turns from active_resv', async () => {
    const clock = createFixedClock('2026-12-25T10:00:00.000Z');
    setServerClock(clock);
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_t37_fence_check',
      'fence-check@example.com'
    );
    const relId = 'rel_fence_test_1';
    const sessId = 'sess_fence_test_1';
    await dbQuery(
      `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, created_by)
       VALUES ($1, 'sha_fence_1', 'v1', 'published', '{}'::jsonb, 'test')
       ON CONFLICT (id) DO NOTHING`,
      [relId]
    );
    await dbQuery(
      `INSERT INTO tutor_sessions (id, learner_id, session_kind, lesson_id, pinned_content_release_id, pinned_corpus_namespace)
       VALUES ($1, $2, 'lesson', 'topic-1-1-lesson-1', $3, 'ns-fence')
       ON CONFLICT (id) DO NOTHING`,
      [sessId, learner.id, relId]
    );

    const leaseExp = new Date(clock.nowMs() + 150_000);
    // 1. Turn stopped (generation=2) MUST be rejected with TURN_FENCED (409)
    await dbQuery(
      `INSERT INTO turns (id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at, created_at, updated_at)
       VALUES ('turn_stopped_g2', $1, $2, 'lt_stopped_g2', 2, 'stopped', $3, $4, $4)`,
      [sessId, learner.id, leaseExp, clock.now()]
    );
    const fencedStopped = await reserveTutorAttemptBudget({
      learnerId: learner.id,
      mode: 'lesson',
      sessionId: sessId,
      turnId: 'turn_stopped_g2',
      logicalTurnId: 'lt_stopped_g2',
      expectedTurnGeneration: 1,
    });
    expect(fencedStopped.allowed).toBe(false);
    if (!fencedStopped.allowed) {
      expect(fencedStopped.reason).toBe('TURN_FENCED');
      expect(quotaRejectionToHttpStatus(fencedStopped.reason)).toBe(409);
    }

    // 2. Running turn with mismatched expectedTurnGeneration MUST be rejected with TURN_FENCED
    await dbQuery(
      `INSERT INTO turns (id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at, created_at, updated_at)
       VALUES ('turn_run_g1', $1, $2, 'lt_run_g1', 1, 'running', $3, $4, $4)`,
      [sessId, learner.id, leaseExp, clock.now()]
    );
    const fencedGen = await reserveTutorAttemptBudget({
      learnerId: learner.id,
      mode: 'lesson',
      sessionId: sessId,
      turnId: 'turn_run_g1',
      logicalTurnId: 'lt_run_g1',
      expectedTurnGeneration: 99,
    });
    expect(fencedGen.allowed).toBe(false);
    if (!fencedGen.allowed) {
      expect(fencedGen.reason).toBe('TURN_FENCED');
    }

    // 3. Active in_progress assessment MUST reject with ASSESSMENT_LOCK_ACTIVE (403)
    await dbQuery(
      `INSERT INTO attempts (id, learner_id, form_id, form_kind, topic_id, pinned_content_release_id, pinned_corpus_namespace, status, started_at)
       VALUES ('att_lock_1', $1, 'form_tt_1', 'topic_test', 'topic-1-1', $2, 'ns-fence', 'in_progress', $3)`,
      [learner.id, relId, clock.now()]
    );
    const lockedByAssessment = await reserveTutorAttemptBudget({
      learnerId: learner.id,
      mode: 'lesson',
      sessionId: sessId,
      turnId: 'turn_run_g1',
      logicalTurnId: 'lt_run_g1',
      expectedTurnGeneration: 1,
    });
    expect(lockedByAssessment.allowed).toBe(false);
    if (!lockedByAssessment.allowed) {
      expect(lockedByAssessment.reason).toBe('ASSESSMENT_LOCK_ACTIVE');
      expect(quotaRejectionToHttpStatus(lockedByAssessment.reason)).toBe(403);
      expect(lockedByAssessment.activeAttempt?.attemptId).toBe('att_lock_1');
    }
    await dbQuery(`DELETE FROM attempts WHERE id = 'att_lock_1'`);

    // 4. Orphaned 'reserved' row on a terminal turn at generation=1 (e.g. client-aborted turn_stopped_g1)
    //    AND lease-expired turn MUST NOT block a fresh running turn!
    await dbQuery(
      `INSERT INTO turns (id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at, finish_reason, created_at, updated_at)
       VALUES
         ('turn_stopped_g1', $1, $2, 'lt_stopped_g1', 1, 'stopped', $3, 'stopped', $4, $4),
         ('turn_lease_exp', $1, $2, 'lt_lease_exp', 2, 'failed', $4, 'lease_expired', $4, $4)`,
      [sessId, learner.id, leaseExp, clock.now()]
    );
    await dbQuery(
      `INSERT INTO spend_reservations (id, learner_id, session_id, turn_id, logical_turn_id, mode, attempt_number, reserved_completion_tokens, reserved_cost_microusd, status, created_at)
       VALUES
         ('sres_stopped_g1', $1, $2, 'turn_stopped_g1', 'lt_stopped_g1', 'lesson', 1, 1000, 10000, 'reserved', $3),
         ('sres_lease_exp', $1, $2, 'turn_lease_exp', 'lt_lease_exp', 'lesson', 1, 1000, 10000, 'reserved', $3)`,
      [learner.id, sessId, clock.now()]
    );

    const fresh = await reserveTutorAttemptBudget({
      learnerId: learner.id,
      mode: 'lesson',
      sessionId: sessId,
      turnId: 'turn_run_g1',
      logicalTurnId: 'lt_run_g1',
      expectedTurnGeneration: 1,
    });
    expect(fresh.allowed).toBe(true);

    // Lease-expired orphaned reservation was reconciled to ceiling_retained
    const expRow = await dbQuery<{ status: string }>(
      `SELECT status FROM spend_reservations WHERE id = 'sres_lease_exp'`
    );
    expect(expRow.rows[0]?.status).toBe('ceiling_retained');
  });

  it('uses post-lock clock_timestamp() without upper-bound skew filter, returns isGuest on all settlement outcomes, skips redundant settlement scans, and exports SPEND_RESERVATION_TURN_KEY_SQL', async () => {
    expect(SPEND_RESERVATION_TURN_KEY_SQL).toContain("'turn:' || turn_id");

    // 1. Simulate NTP clock skew (no custom test clock, no params.now):
    //    Insert a $9.99 reservation timestamped 50ms in the future (another container ahead by 50ms).
    //    A real-clock reservation MUST see it and reject (zero overshoot on $10/day cap!).
    resetAllTestAdapters(); // real clock active (no custom server clock)
    const l1 = await upsertLearnerByWorkOsUserId('wos_t37_skew_1', 'skew1@example.com');
    const l2 = await upsertLearnerByWorkOsUserId('wos_t37_skew_2', 'skew2@example.com');
    const futureSkewedTs = new Date(Date.now() + 500);
    await dbQuery(
      `INSERT INTO spend_reservations (id, learner_id, logical_turn_id, mode, attempt_number, reserved_completion_tokens, reserved_cost_microusd, status, created_at)
       VALUES ('sres_skew_future', $1, 'lt_skew_1', 'lesson', 1, 1000, $2, 'reserved', $3)`,
      [l1.id, 9_990_000, futureSkewedTs]
    );

    const second = await reserveTutorAttemptBudget({
      learnerId: l2.id,
      mode: 'lesson',
      logicalTurnId: 'lt_skew_2',
      reservedCompletionTokens: 1000,
      reservedCostMicrousd: 500_000, // $0.50 -> $10.49 > $10.00 cap!
    });
    expect(second.allowed).toBe(false);
    if (!second.allowed) {
      expect(second.reason).toBe('AGGREGATE_DAILY_SPEND_CAP_REACHED');
    }

    // 2. Guest reservation RETURNING clauses preserve isGuest=true on settled, ceiling_retained, and released
    await dbQuery(`TRUNCATE spend_reservations RESTART IDENTITY CASCADE`);
    const guestId = '00000000-0000-4000-8000-000000000777';
    await dbQuery(
      `INSERT INTO learners (id, workos_user_id, email, is_guest)
       VALUES ($1, 'guest_ret_check', NULL, TRUE)
       ON CONFLICT (id) DO NOTHING`,
      [guestId]
    );

    const pool = await getDbPool();
    const outcomes = [
      { status: 'settled' as const, actualCompletionTokens: 100, actualCostMicrousd: 500 },
      { status: 'ceiling_retained' as const },
      { status: 'released' as const },
    ];
    for (let i = 0; i < outcomes.length; i++) {
      const r = await reserveTutorAttemptBudget({
        learnerId: guestId,
        mode: 'lesson',
        logicalTurnId: `lt_guest_ret_${i}`,
        reservedCompletionTokens: 500,
        reservedCostMicrousd: 10_000,
        pool,
      });
      expect(r.allowed).toBe(true);
      if (!r.allowed) throw new Error('expected allowed');

      // Spy on pool.query during settleSpendReservation to verify ZERO aggregate SUM scan
      // when actual <= reserved, ceiling_retained, or released!
      const querySpy = vi.spyOn(pool, 'query');
      try {
        const settled = await settleSpendReservation({
          reservationId: r.reservation.id,
          outcome: outcomes[i],
          pool,
        });
        expect(settled.updated).toBe(true);
        expect(settled.reservation?.isGuest).toBe(true);
        // Only the single UPDATE ... RETURNING statement should execute (no redundant SUM scan!)
        expect(querySpy).toHaveBeenCalledTimes(1);
      } finally {
        querySpy.mockRestore();
      }
    }
  });
});
