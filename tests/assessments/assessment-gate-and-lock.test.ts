import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { assertNoSecretFields } from '@/lib/content/projections';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import {
  admitTutorTurn,
  finalizeTutorTurnFenced,
} from '@/lib/db/tutor-sessions';
import { upsertProductionSurface } from '@/lib/a2ui/surface-store';
import { compileSimulationLabSurface } from '@/lib/a2ui/server-compiler';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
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
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { PATCH as surfacePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { GET as briefingGet } from '@/app/api/assessments/[formId]/briefing/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { GET as gateStatusGet } from '@/app/api/assessments/gate-status/route';
import { POST as attemptAbandonPost } from '@/app/api/attempts/[attemptId]/abandon/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const RELEASE_ID = 'rel-t32-gate-v1';
const NAMESPACE = 'ns-t32-gate-v1';

const FIXTURE_CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/hooks#outputs#000',
    score: 0.95,
    chunkText:
      'PreToolUse hooks return hookSpecificOutput with permissionDecision "deny" to block refunds over $500.',
    headingPath: 'Claude Agent SDK Hooks > Outputs',
    sectionKey: 'agent-sdk/hooks#outputs',
    docSlug: 'agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.4', '1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'in_scope',
    symbols: ['PreToolUse', 'permissionDecision'],
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
    docTitle: 'Claude Agent SDK — Hooks',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
];

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function makeSimpleSse(content: string): Response {
  const chunks = [
    {
      id: 'chatcmpl_t32',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_t32',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    },
  ];
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

async function openLessonSessionForToken(token: string): Promise<{ sessionId: string }> {
  const res = await sessionGet(
    new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
      headers: { Cookie: cookieHeader(token) },
    })
  );
  expect(res.status).toBe(200);
  const data = (await res.json()) as { sessionId: string };
  return { sessionId: data.sessionId };
}

describe('Ticket #32 — Assessment Start Gate (Wait/Stop), Learner-Row Serialization & Cross-Tab 403 Tutor Lock', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t32_gate');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't32-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't32-test',
      databaseUrl: db.connectionString,
    });
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  it('briefing creates ZERO attempts, leaks ZERO secrets, and reports clean untimed/unassisted metadata', async () => {
    const token = mintTestSessionToken({
      workosUserId: 'wos_t32_briefing',
      email: 'briefing@example.com',
    });

    const res = await briefingGet(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/briefing`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    assertNoSecretFields(body, 'GET /api/assessments/tt-1-3-end/briefing');

    expect(body).toMatchObject({
      formId: 'tt-1-3-end',
      formKind: 'topic_test',
      topicId: 'topic-1-3',
      title: 'Topic test',
      topicTitle: 'Workflow Enforcement, SDK Hooks & Handoffs',
      questionCount: 6,
      timeLimitMinutes: null,
      timingPolicy: 'untimed',
      pastAttempts: [],
      activeAttempt: null,
      activeTutorTurn: null,
    });

    const attemptsCount = await dbQuery<{ count: string }>(`SELECT count(*)::text AS count FROM attempts`);
    expect(Number(attemptsCount.rows[0].count)).toBe(0);
  });

  it('enforces 409 tutor_turn_active, stop_tutor_and_start generation fencing, 409 attempt_active, and confirmed abandonment releasing lock with zero history', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(FIXTURE_CHUNKS, { namespace: NAMESPACE }));

    const learner = await upsertLearnerByWorkOsUserId('wos_t32_gate_stop', 'gate@example.com');
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
    });

    const { sessionId } = await openLessonSessionForToken(token);

    // Admit an active Tutor turn
    const admitted = await admitTutorTurn({
      sessionId,
      learnerId: learner.id,
      logicalTurnId: 'lt_gate_running_1',
      resolvedNamespace: NAMESPACE,
    });
    expect(admitted.admitted).toBe(true);
    if (!admitted.admitted) throw new Error('expected admitted');
    const runningTurn = admitted.turn;

    // Gate status reports active Tutor turn
    const statusRes = await gateStatusGet(
      new Request(`${APP_ORIGIN}/api/assessments/gate-status`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(statusRes.status).toBe(200);
    const statusBody = (await statusRes.json()) as {
      hasActiveTutorTurn: boolean;
      activeTutorTurn: { turnId: string; sessionId: string; lessonId: string | null } | null;
      activeAttempt: unknown;
    };
    expect(statusBody.hasActiveTutorTurn).toBe(true);
    expect(statusBody.activeTutorTurn?.turnId).toBe(runningTurn.id);
    expect(statusBody.activeAttempt).toBeNull();

    // Plain start MUST fail with 409 tutor_turn_active
    const blockedStart = await assessmentStartPost(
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
    expect(blockedStart.status).toBe(409);
    const blockedBody = (await blockedStart.json()) as {
      error: string;
      activeTurn: { turnId: string; sessionId: string; lessonId: string | null };
    };
    expect(blockedBody.error).toBe('tutor_turn_active');
    expect(blockedBody.activeTurn.turnId).toBe(runningTurn.id);

    // stop_tutor_and_start atomically stops & bumps generation, fencing stale worker, and creates attempt
    const stopAndStart = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'stop_tutor_and_start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    expect([200, 201]).toContain(stopAndStart.status);
    const started = (await stopAndStart.json()) as {
      ok: boolean;
      attemptId: string;
      resumeUrl: string;
    };
    expect(started.ok).toBe(true);
    expect(started.resumeUrl).toBe(`/attempts/${started.attemptId}`);

    // Stale Tutor worker trying to commit late output MUST be fenced by bumped generation!
    const lateFinalize = await finalizeTutorTurnFenced({
      turnId: runningTurn.id,
      sessionId,
      learnerId: learner.id,
      logicalTurnId: runningTurn.logicalTurnId,
      expectedGeneration: runningTurn.generation,
      status: 'completed',
      finishReason: 'stop',
      inputTokens: 100,
      completionTokens: 20,
      cachedTokens: 0,
      userMessageText: JSON.stringify({ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'late' }] }),
      assistantMessageText: JSON.stringify({
        id: 'a1',
        role: 'assistant',
        parts: [{ type: 'text', text: 'LATE_FENCED_OUTPUT_MUST_NOT_COMMIT' }],
      }),
    });
    expect(lateFinalize.committed).toBe(false);
    expect(lateFinalize.fenced).toBe(true);

    const msgCount = await dbQuery<{ count: string }>(
      `SELECT count(*)::text AS count FROM messages WHERE session_id = $1 AND turn_id IS NOT NULL`,
      [sessionId]
    );
    expect(Number(msgCount.rows[0].count)).toBe(0);

    // Starting another attempt while in_progress MUST fail with 409 attempt_active
    const secondStart = await assessmentStartPost(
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
    expect(secondStart.status).toBe(409);
    const secondStartBody = (await secondStart.json()) as {
      error: string;
      activeAttempt: { attemptId: string; formId: string; resumeUrl: string };
    };
    expect(secondStartBody.error).toBe('attempt_active');
    expect(secondStartBody.activeAttempt.attemptId).toBe(started.attemptId);

    // Abandon without confirmed: true MUST fail with 400
    const unconfirmedAbandon = await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${started.attemptId}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: false }),
      }),
      { params: Promise.resolve({ attemptId: started.attemptId }) }
    );
    expect(unconfirmedAbandon.status).toBe(400);

    // Confirmed abandonment releases global lock immediately, leaks zero secrets, and never appears in history
    const abandonRes = await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${started.attemptId}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId: started.attemptId }) }
    );
    expect(abandonRes.status).toBe(200);
    const abandonBody = (await abandonRes.json()) as Record<string, unknown>;
    assertNoSecretFields(abandonBody, 'POST /api/attempts/[id]/abandon');
    expect(abandonBody).toMatchObject({ ok: true, status: 'abandoned' });
    expect(JSON.stringify(abandonBody)).not.toContain('opt_');

    // Briefing shows ZERO pastAttempts (abandoned attempt excluded!) and activeAttempt: null
    const briefingAfter = await briefingGet(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/briefing`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    const briefingAfterBody = (await briefingAfter.json()) as {
      pastAttempts: unknown[];
      activeAttempt: unknown;
    };
    expect(briefingAfterBody.pastAttempts).toEqual([]);
    expect(briefingAfterBody.activeAttempt).toBeNull();
  });

  it('resolves concurrent Tutor turn admission vs. assessment start with exactly ONE winner and zero deadlocks', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(FIXTURE_CHUNKS, { namespace: NAMESPACE }));

    const learner = await upsertLearnerByWorkOsUserId('wos_t32_race', 'race@example.com');
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
    });
    const { sessionId } = await openLessonSessionForToken(token);

    // Run 5 back-to-back concurrent races to exercise Postgres SELECT ... FOR UPDATE serialization
    for (let round = 0; round < 5; round += 1) {
      const [tutorOutcome, assessmentOutcome] = await Promise.all([
        admitTutorTurn({
          sessionId,
          learnerId: learner.id,
          logicalTurnId: `lt_race_${round}`,
          resolvedNamespace: NAMESPACE,
        }),
        assessmentStartPost(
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
        ),
      ]);

      const tutorWon = tutorOutcome.admitted;
      const assessmentWon = assessmentOutcome.status === 200 || assessmentOutcome.status === 201;

      // Strictly mutually exclusive: exactly ONE winner!
      expect(tutorWon !== assessmentWon).toBe(true);

      if (tutorWon && tutorOutcome.admitted) {
        expect(assessmentOutcome.status).toBe(409);
        const body = (await assessmentOutcome.json()) as { error: string };
        expect(body.error).toBe('tutor_turn_active');

        // Clean up turn for next round
        await finalizeTutorTurnFenced({
          turnId: tutorOutcome.turn.id,
          sessionId,
          learnerId: learner.id,
          logicalTurnId: tutorOutcome.turn.logicalTurnId,
          expectedGeneration: tutorOutcome.turn.generation,
          status: 'stopped',
          finishReason: 'stopped',
          inputTokens: null,
          completionTokens: null,
          cachedTokens: null,
          userMessageText: null,
          assistantMessageText: null,
        });
      } else {
        expect(tutorOutcome.admitted).toBe(false);
        if (!tutorOutcome.admitted) {
          expect(tutorOutcome.reason).toBe('ASSESSMENT_LOCK_ACTIVE');
        }
        const started = (await assessmentOutcome.json()) as { attemptId: string };
        await attemptAbandonPost(
          new Request(`${APP_ORIGIN}/api/attempts/${started.attemptId}/abandon`, {
            method: 'POST',
            headers: {
              Cookie: cookieHeader(token),
              Origin: APP_ORIGIN,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ confirmed: true }),
          }),
          { params: Promise.resolve({ attemptId: started.attemptId }) }
        );
      }

      // Single-lock invariant in Postgres after every round
      const runningCounts = await dbQuery<{ running_turns: string; active_attempts: string }>(
        `SELECT
           (SELECT count(*)::text FROM turns WHERE learner_id = $1 AND status = 'running') AS running_turns,
           (SELECT count(*)::text FROM attempts WHERE learner_id = $1 AND status = 'in_progress') AS active_attempts`,
        [learner.id]
      );
      expect(Number(runningCounts.rows[0].running_turns)).toBe(0);
      expect(Number(runningCounts.rows[0].active_attempts)).toBe(0);
    }
  });

  it('rejects POST /api/tutor, POST /api/a2ui/rpc, and PATCH /api/a2ui/surfaces/[surfaceId]/state with 403 assessment_lock_active while Learner B stays completely unaffected', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(FIXTURE_CHUNKS, { namespace: NAMESPACE }));
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => makeSimpleSse('Learner B Tutor reply succeeds [1].'),
    });

    const learnerA = await upsertLearnerByWorkOsUserId('wos_t32_lock_a', 'lock-a@example.com');
    const learnerB = await upsertLearnerByWorkOsUserId('wos_t32_lock_b', 'lock-b@example.com');
    const tokenA = mintTestSessionToken({ workosUserId: learnerA.workosUserId, email: learnerA.email });
    const tokenB = mintTestSessionToken({ workosUserId: learnerB.workosUserId, email: learnerB.email });

    const { sessionId: sessionA } = await openLessonSessionForToken(tokenA);
    const { sessionId: sessionB } = await openLessonSessionForToken(tokenB);

    // Seed a Stage SimulationLab surface for both learners
    const compiledA = compileSimulationLabSurface({
      surfaceId: 'stage_sim_lock_a',
      title: 'Hook Lifecycle Sim',
      archetype: 'hook_lifecycle',
    });
    await upsertProductionSurface({
      sessionId: sessionA,
      surfaceId: 'stage_sim_lock_a',
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: 'Hook Lifecycle Sim',
      createSurfaceMessage: compiledA.createSurfaceMessage,
      state: compiledA.state,
      activateStageTab: true,
    });

    const compiledB = compileSimulationLabSurface({
      surfaceId: 'stage_sim_lock_b',
      title: 'Hook Lifecycle Sim',
      archetype: 'hook_lifecycle',
    });
    await upsertProductionSurface({
      sessionId: sessionB,
      surfaceId: 'stage_sim_lock_b',
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: 'Hook Lifecycle Sim',
      createSurfaceMessage: compiledB.createSurfaceMessage,
      state: compiledB.state,
      activateStageTab: true,
    });

    // Learner A starts Topic Test -> active global lock
    const startRes = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    expect([200, 201]).toContain(startRes.status);
    const { attemptId } = (await startRes.json()) as { attemptId: string };

    // 1. Learner A POST /api/tutor -> 403 assessment_lock_active
    const tutorA = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: sessionA,
          logicalTurnId: 'lt_blocked_a',
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Help me!' }] }],
        }),
      })
    );
    expect(tutorA.status).toBe(403);
    expect(await tutorA.json()).toMatchObject({
      error: 'assessment_lock_active',
      attemptId,
      formId: 'tt-1-3-end',
      formKind: 'topic_test',
      topicId: 'topic-1-3',
      title: 'Topic test: Workflow Enforcement, SDK Hooks & Handoffs',
      resumeUrl: `/attempts/${attemptId}`,
    });

    // 2. Learner A POST /api/a2ui/rpc -> 403 assessment_lock_active
    const rpcA = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: sessionA,
          surfaceId: 'stage_sim_lock_a',
          submissionId: 'sub_blocked_a',
          fn: 'stepSimulation',
          args: { action: 'step' },
        }),
      })
    );
    expect(rpcA.status).toBe(403);
    expect(await rpcA.json()).toMatchObject({
      error: 'assessment_lock_active',
      attemptId,
      formId: 'tt-1-3-end',
      resumeUrl: `/attempts/${attemptId}`,
    });

    // 3. Learner A PATCH /api/a2ui/surfaces/[surfaceId]/state -> 403 assessment_lock_active
    const patchA = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/stage_sim_lock_a/state`, {
        method: 'PATCH',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: sessionA,
          expectedRevision: 1,
          patch: { notes: 'My local note during exam' },
        }),
      }),
      { params: Promise.resolve({ surfaceId: 'stage_sim_lock_a' }) }
    );
    expect(patchA.status).toBe(403);
    expect(await patchA.json()).toMatchObject({
      error: 'assessment_lock_active',
      attemptId,
      formId: 'tt-1-3-end',
      resumeUrl: `/attempts/${attemptId}`,
    });

    // 4. Learner A GET /api/lesson/session stays 200 READABLE!
    const readSessionA = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenA) },
      })
    );
    expect(readSessionA.status).toBe(200);

    // 5. Learner B is 100% UNAFFECTED across PATCH, RPC, and Tutor!
    const patchB = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/stage_sim_lock_b/state`, {
        method: 'PATCH',
        headers: {
          Cookie: cookieHeader(tokenB),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: sessionB,
          expectedRevision: 1,
          patch: { notes: 'Learner B unaffected draft' },
        }),
      }),
      { params: Promise.resolve({ surfaceId: 'stage_sim_lock_b' }) }
    );
    expect(patchB.status).toBe(200);

    const rpcB = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenB),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: sessionB,
          surfaceId: 'stage_sim_lock_b',
          submissionId: 'sub_ok_b',
          fn: 'stepSimulation',
          args: { action: 'step' },
        }),
      })
    );
    expect(rpcB.status).toBe(200);

    const tutorB = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenB),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: sessionB,
          logicalTurnId: 'lt_ok_b',
          messages: [{ id: 'mb1', role: 'user', parts: [{ type: 'text', text: 'Explain hooks' }] }],
        }),
      })
    );
    expect(tutorB.status).toBe(200);
    await tutorB.text(); // drain SSE cleanly

    // 6. Once Learner A abandons attempt, Learner A's PATCH & RPC immediately work again!
    const abandonA = await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(abandonA.status).toBe(200);

    const patchAAfter = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/stage_sim_lock_a/state`, {
        method: 'PATCH',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: sessionA,
          expectedRevision: 1,
          patch: { notes: 'Draft unlocked after abandon' },
        }),
      }),
      { params: Promise.resolve({ surfaceId: 'stage_sim_lock_a' }) }
    );
    expect(patchAAfter.status).toBe(200);
  });

  it('expires stale Tutor turn leases on assessment start using server clock without deadlocking', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(FIXTURE_CHUNKS, { namespace: NAMESPACE }));
    const clock = createFixedClock('2026-12-23T12:00:00.000Z');
    setServerClock(clock);

    const learner = await upsertLearnerByWorkOsUserId('wos_t32_lease', 'lease@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });
    const { sessionId } = await openLessonSessionForToken(token);

    const admitted = await admitTutorTurn({
      sessionId,
      learnerId: learner.id,
      logicalTurnId: 'lt_stale_lease',
      resolvedNamespace: NAMESPACE,
      leaseDurationMs: 10_000,
    });
    expect(admitted.admitted).toBe(true);

    // Advance server clock past lease expiry
    clock.advanceMs(15_000);

    // Assessment start MUST expire stale turn and succeed cleanly!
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
  });
});
