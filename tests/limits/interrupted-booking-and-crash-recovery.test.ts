import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  LITHOSAI_MODEL_ID,
  createLithosChatModel,
  createTutorTurnRuntimeContext,
  getInterruptedTutorAttemptUsage,
  runWithTutorTurnContext,
} from '@/lib/ai/lithosai';
import { getGuestTutorUsage } from '@/lib/auth/guest';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import {
  admitTutorTurn,
  createOrGetPinnedLessonSession,
  saveRunningTurnProgressFenced,
  startRunningTurnTracking,
} from '@/lib/db/tutor-sessions';
import { computeLithosAttemptCostMicrousd } from '@/lib/limits/pricing';
import {
  getAggregateSpendSummary,
  reserveTutorAttemptBudget,
  settleSpendReservation,
} from '@/lib/limits/spend';
import {
  createFixedClock,
  resetAllTestAdapters,
  setLithosAdapter,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const RELEASE_ID = 'rel-crash-rec-v1';
const NAMESPACE = 'ns-crash-rec-v1';

describe('Ticket #146 interrupted token estimation, 150s crash recovery, and guest visible-word fairness', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t146_limits');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });
    await dbQuery(
      `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, created_by)
       VALUES ($1, 'sha_t146_lim', 'v1', 'published', '{}'::jsonb, 'test')
       ON CONFLICT (id) DO NOTHING`,
      [RELEASE_ID]
    );
  });

  afterEach(async () => {
    resetAllTestAdapters();
    await dbQuery(
      `TRUNCATE spend_reservations, turns, messages, tutor_sessions RESTART IDENTITY CASCADE`
    );
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  });

  it('books a crashed turn on Ultra at Ultra prices, in the totals and in the closed row', async () => {
    const clock = createFixedClock('2026-12-26T09:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();
    const learner = await upsertLearnerByWorkOsUserId('wos_crash_157', 'crash-ultra@example.com');
    const created = await createOrGetPinnedLessonSession({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      pinnedContentReleaseId: RELEASE_ID,
      pinnedCorpusNamespace: NAMESPACE,
      totalBeats: 2,
    });
    const startTurn = async (logicalTurnId: string) => {
      const admitted = await admitTutorTurn({
        sessionId: created.session.id,
        learnerId: learner.id,
        logicalTurnId,
        resolvedNamespace: NAMESPACE,
      });
      if (!admitted.admitted) throw new Error('turn not admitted');
      const reserved = await reserveTutorAttemptBudget({
        learnerId: learner.id,
        mode: 'lesson',
        sessionId: created.session.id,
        turnId: admitted.turn.id,
        expectedTurnGeneration: admitted.turn.generation,
        logicalTurnId,
        // What "Show me another way" reserves on Ultra.
        reservedCompletionTokens: 16_384,
        reservedCostMicrousd: 68_813,
        pool,
      });
      if (!reserved.allowed) throw new Error(`not reserved: ${reserved.reason}`);
      return { turn: admitted.turn, reservationId: reserved.reservation.id };
    };

    const crashed = await startTurn('lt_crashed_ultra');
    await startRunningTurnTracking({
      turnId: crashed.turn.id,
      sessionId: created.session.id,
      learnerId: learner.id,
      expectedGeneration: crashed.turn.generation,
      userMessageJson: JSON.stringify({ id: 'u', role: 'user', parts: [{ type: 'text', text: 'Hi' }] }),
      estimatedInputTokens: 1_200,
    });
    await saveRunningTurnProgressFenced({
      turnId: crashed.turn.id,
      sessionId: created.session.id,
      expectedGeneration: crashed.turn.generation,
      partialAssistantText: 'Saved before the crash.',
      hasVisibleOutput: true,
      estimatedCompletionTokens: 9,
    });

    // 1,200 * $0.70/1M + 9 * $2.80/1M = 865.2, rounded up
    clock.advanceMs(150_000);
    expect((await getAggregateSpendSummary({ pool })).dailyMicrousd).toBe(866);

    await startTurn('lt_after_crashed_ultra');
    const closed = await dbQuery<{ status: string; actual_cost_microusd: string }>(
      `SELECT status, actual_cost_microusd::text FROM spend_reservations WHERE id = $1`,
      [crashed.reservationId]
    );
    expect(closed.rows[0]).toEqual({ status: 'settled', actual_cost_microusd: '866' });
  });

  it('150s after a server crash, every limit check treats an unclosed reservation as closed and books input + saved text (not the full reservation)', async () => {
    const clock = createFixedClock('2026-12-26T10:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    const learner = await upsertLearnerByWorkOsUserId('wos_crash_146', 'crash@example.com');
    const created = await createOrGetPinnedLessonSession({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      pinnedContentReleaseId: RELEASE_ID,
      pinnedCorpusNamespace: NAMESPACE,
      totalBeats: 2,
    });

    // Simulate 8 crashed replies spaced > 150s apart so unclosed full reservations would overflow 250,000!
    // First test ONE crashed reply in detail:
    const adm = await admitTutorTurn({
      sessionId: created.session.id,
      learnerId: learner.id,
      logicalTurnId: 'lt_crashed_1',
      resolvedNamespace: NAMESPACE,
    });
    expect(adm.admitted).toBe(true);
    if (!adm.admitted) return;

    const reserved = await reserveTutorAttemptBudget({
      learnerId: learner.id,
      mode: 'lesson',
      sessionId: created.session.id,
      turnId: adm.turn.id,
      expectedTurnGeneration: adm.turn.generation,
      logicalTurnId: 'lt_crashed_1',
      pool,
    });
    expect(reserved.allowed).toBe(true);
    if (!reserved.allowed) return;

    await startRunningTurnTracking({
      turnId: adm.turn.id,
      sessionId: created.session.id,
      learnerId: learner.id,
      expectedGeneration: adm.turn.generation,
      userMessageJson: JSON.stringify({
        id: 'u_crash',
        role: 'user',
        parts: [{ type: 'text', text: 'Explain hooks' }],
      }),
      estimatedInputTokens: 1_200,
    });
    await saveRunningTurnProgressFenced({
      turnId: adm.turn.id,
      sessionId: created.session.id,
      expectedGeneration: adm.turn.generation,
      partialAssistantText: 'First sentence saved before crash.',
      hasVisibleOutput: true,
      estimatedCompletionTokens: 9,
    });

    // Server process dies! Neither turns nor spend_reservations is closed.
    const expectedCrashCost = computeLithosAttemptCostMicrousd({
      inputTokens: 1_200,
      completionTokens: 9,
      cachedTokens: 0,
    });
    expect(expectedCrashCost).toBeLessThan(500);

    // At T+60s (< 150s): still counted at full ceiling
    clock.advanceMs(60_000);
    const beforeExpiry = await getAggregateSpendSummary({ pool });
    expect(beforeExpiry.dailyMicrousd).toBe(reserved.reservation.reservedCostMicrousd);

    // At T+150s: every limit check treats it as closed and books input + saved text!
    clock.advanceMs(90_000);
    const afterExpiry = await getAggregateSpendSummary({ pool });
    expect(afterExpiry.dailyMicrousd).toBe(expectedCrashCost);
    expect(afterExpiry.monthlyMicrousd).toBe(expectedCrashCost);

    // Next reservation checks learnerCompletionTokensIn24h -> must count 9, NOT the full reservation!
    const adm2 = await admitTutorTurn({
      sessionId: created.session.id,
      learnerId: learner.id,
      logicalTurnId: 'lt_after_crash_2',
      resolvedNamespace: NAMESPACE,
    });
    expect(adm2.admitted).toBe(true);
    if (!adm2.admitted) return;

    const nextRes = await reserveTutorAttemptBudget({
      learnerId: learner.id,
      mode: 'lesson',
      sessionId: created.session.id,
      turnId: adm2.turn.id,
      expectedTurnGeneration: adm2.turn.generation,
      logicalTurnId: 'lt_after_crash_2',
      pool,
    });
    expect(nextRes.allowed).toBe(true);
    if (!nextRes.allowed) return;
    // snapshot.learnerCompletionTokensIn24h includes 9 (crashed) + 16,384 (new reservation)
    expect(nextRes.snapshot.learnerCompletionTokensIn24h).toBe(9 + 16_384);
    expect(nextRes.snapshot.aggregateDailyMicrousd).toBe(
      expectedCrashCost + nextRes.reservation.reservedCostMicrousd
    );

    // The crashed reservation row was also reconciled in DB to settled with 9 tokens & expectedCrashCost
    const reconciledRow = await dbQuery<{
      status: string;
      actual_completion_tokens: number | null;
      actual_cost_microusd: string | null;
    }>(
      `SELECT status, actual_completion_tokens, actual_cost_microusd::text
         FROM spend_reservations WHERE id = $1`,
      [reserved.reservation.id]
    );
    expect(reconciledRow.rows[0]).toEqual({
      status: 'settled',
      actual_completion_tokens: 9,
      actual_cost_microusd: String(expectedCrashCost),
    });
  });

  it('does not count guest turns stopped before the first visible word against the 5-message limit (including after 150s crash)', async () => {
    const clock = createFixedClock('2026-12-26T12:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    const guestId = '00000000-0000-4000-8000-000000000146';
    await dbQuery(
      `INSERT INTO learners (id, workos_user_id, email, is_guest)
       VALUES ($1, 'guest:t146-fair', NULL, TRUE)
       ON CONFLICT (id) DO NOTHING`,
      [guestId]
    );
    const created = await createOrGetPinnedLessonSession({
      learnerId: guestId,
      lessonId: 'topic-1-1-lesson-1',
      pinnedContentReleaseId: RELEASE_ID,
      pinnedCorpusNamespace: NAMESPACE,
      totalBeats: 2,
    });

    // 1. Settled with countsForGuestLimit: false (stopped before first word) -> 0 guest messages used!
    const r1 = await reserveTutorAttemptBudget({
      learnerId: guestId,
      mode: 'lesson',
      sessionId: created.session.id,
      logicalTurnId: 'lt_g_early_1',
      pool,
    });
    expect(r1.allowed).toBe(true);
    if (!r1.allowed) return;
    await settleSpendReservation({
      reservationId: r1.reservation.id,
      outcome: {
        status: 'settled',
        actualCompletionTokens: 0,
        actualCostMicrousd: 150,
        countsForGuestLimit: false,
      },
      pool,
    });
    const usageAfterEarlyStop = await getGuestTutorUsage(guestId, { pool, limit: 5 });
    expect(usageAfterEarlyStop.used).toBe(0);

    // 2. Settled with countsForGuestLimit: true (at least one visible word arrived) -> 1 guest message used!
    const r2 = await reserveTutorAttemptBudget({
      learnerId: guestId,
      mode: 'lesson',
      sessionId: created.session.id,
      logicalTurnId: 'lt_g_word_1',
      pool,
    });
    expect(r2.allowed).toBe(true);
    if (!r2.allowed) return;
    await settleSpendReservation({
      reservationId: r2.reservation.id,
      outcome: {
        status: 'settled',
        actualCompletionTokens: 20,
        actualCostMicrousd: 200,
        countsForGuestLimit: true,
      },
      pool,
    });
    const usageAfterVisible = await getGuestTutorUsage(guestId, { pool, limit: 5 });
    expect(usageAfterVisible.used).toBe(1);

    // 3. Crashed guest turn with has_visible_output = FALSE -> after 150s, still 1 used!
    const admCrash = await admitTutorTurn({
      sessionId: created.session.id,
      learnerId: guestId,
      logicalTurnId: 'lt_g_crash_0words',
      resolvedNamespace: NAMESPACE,
    });
    expect(admCrash.admitted).toBe(true);
    if (!admCrash.admitted) return;
    const r3 = await reserveTutorAttemptBudget({
      learnerId: guestId,
      mode: 'lesson',
      sessionId: created.session.id,
      turnId: admCrash.turn.id,
      expectedTurnGeneration: admCrash.turn.generation,
      logicalTurnId: 'lt_g_crash_0words',
      pool,
    });
    expect(r3.allowed).toBe(true);
    clock.advanceMs(151_000);
    const usageAfterCrash = await getGuestTutorUsage(guestId, { pool, limit: 5 });
    expect(usageAfterCrash.used).toBe(1);
  });

  it('estimates interrupted reply tokens from input + all received SSE output (content, reasoning, tool input) when provider omits usage', async () => {
    const reasoningText = 'Internal step-by-step reasoning tokens that were received before stop.';
    const toolArgs = '{"query":"PreToolUse permissionDecision deny"}';
    const visibleText = 'PreToolUse runs before the tool.';

    let capturedBodyBytes = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        capturedBodyBytes = Buffer.byteLength(String(init?.body ?? ''), 'utf8');
        const chunks = [
          {
            id: 'chatcmpl_est',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: LITHOSAI_MODEL_ID,
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', reasoning_content: reasoningText },
                finish_reason: null,
              },
            ],
          },
          {
            id: 'chatcmpl_est',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: LITHOSAI_MODEL_ID,
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'tc_1',
                      type: 'function',
                      function: { name: 'search_docs', arguments: toolArgs },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          {
            id: 'chatcmpl_est',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: LITHOSAI_MODEL_ID,
            choices: [
              {
                index: 0,
                delta: { content: visibleText },
                finish_reason: null,
              },
            ],
          },
        ];
        const sse = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('');
        return new Response(sse, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    const ctx = createTutorTurnRuntimeContext({
      requestId: 'req_est_1',
      traceId: 'trace_est_1',
    });

    const { model } = runWithTutorTurnContext(ctx, () =>
      createLithosChatModel({ turnKind: 'lesson_chat' })
    );

    await runWithTutorTurnContext(ctx, async () => {
      const { stream } = await model.doStream({
        prompt: [{ role: 'user', content: [{ type: 'text', text: 'Explain PreToolUse hooks.' }] }],
      });
      const reader = stream.getReader();
      while (!(await reader.read()).done) {
        // drain
      }
    });

    const est = getInterruptedTutorAttemptUsage(ctx);
    expect(est).not.toBeNull();
    const expectedOutputBytes =
      Buffer.byteLength(reasoningText, 'utf8') +
      Buffer.byteLength('search_docs', 'utf8') +
      Buffer.byteLength(toolArgs, 'utf8') +
      Buffer.byteLength(visibleText, 'utf8');
    expect(est?.inputTokens).toBe(Math.ceil(capturedBodyBytes / 3));
    expect(est?.completionTokens).toBe(Math.ceil(expectedOutputBytes / 4));
    expect(est?.cachedTokens).toBe(0);
  });
});
