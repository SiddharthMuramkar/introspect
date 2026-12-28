import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import {
  LITHOSAI_MODEL_ID,
  LITHOSAI_TOOL_CHOICE,
  resolveTutorReasoningEffort,
  setTutorRetryTestOverrides,
} from '@/lib/ai/lithosai';
import {
  EmptyUpstreamResponseError,
  RetryableHttpResponseError,
  classifyPreOutputError,
  computeBoundedRetryBackoffMs,
  executeWithPreOutputRetry,
  parseRetryAfterHeaderMs,
} from '@/lib/ai/retry';
import {
  buildPineconeDegradationPayload,
  evaluateWorkOsWithDegradation,
  executeWithNeonFailClosed,
} from '@/lib/limits/degradation';
import { setTutorQuotaConfigOverrideForTests } from '@/lib/limits/quotas';
import {
  listAssessmentIncidentsForLearner,
  recordApprovedMakeGood,
  recordInterruptedMockIncident,
} from '@/lib/telemetry/incidents';
import { clearAlertSinks } from '@/lib/telemetry/alerts';
import * as assessmentService from '@/lib/assessments/service';
import { compileSimulationLabSurface } from '@/lib/a2ui/server-compiler';
import { upsertProductionSurface } from '@/lib/a2ui/surface-store';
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
import { POST as tutorStopPost } from '@/app/api/tutor/stop/route';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { DegradationNotice } from '@/components/lesson/DegradationNotice';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const RELEASE_ID = 'rel-t37-degrad-v1';
const NAMESPACE = 'ns-t37-degrad-v1';

const SAVED_CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/hooks#add-context-and-block-a-tool#000',
    score: null,
    chunkText:
      'PreToolUse hooks return permissionDecision: "deny" deterministically before tool execution.',
    headingPath: 'Claude Agent SDK > Hooks > PreToolUse',
    sectionKey: 'agent-sdk/hooks#add-context-and-block-a-tool',
    docSlug: 'agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'in_scope',
    symbols: ['PreToolUse', 'permissionDecision'],
    citationUrl: 'https://platform.claude.com/docs/en/agent-sdk/hooks#add-context-and-block-a-tool',
    docTitle: 'Claude Agent SDK Hooks',
    docVersion: '2026-12',
    chunkIndex: 0,
    chunkCount: 1,
  },
];

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function makeTextSse(content: string, promptTokens = 200, completionTokens = 45): Response {
  const chunks = [
    {
      id: 'chatcmpl_ok',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_ok',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
        prompt_tokens_details: { cached_tokens: 64 },
      },
    },
  ];
  return new Response(
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
    {
      status: 200,
      headers: {
        'content-type': 'text/event-stream',
        traceresponse: '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01',
      },
    }
  );
}

function makeToolCallSse(toolName: string, args: Record<string, unknown>): Response {
  const chunks = [
    {
      id: 'chatcmpl_tc',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [
              {
                index: 0,
                id: 'tc_search_1',
                type: 'function',
                function: { name: toolName, arguments: JSON.stringify(args) },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    },
    {
      id: 'chatcmpl_tc',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 180, completion_tokens: 30, total_tokens: 210 },
    },
  ];
  return new Response(
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

describe('Ticket #37 — Bounded Pre-Output Retry & Per-Dependency Graceful Degradation (Real Postgres + Fault Injection)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t37_degrad');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't37-degrad-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't37-degrad-test',
      databaseUrl: db.connectionString,
    });
  });

  afterEach(async () => {
    clearAlertSinks();
    setTutorQuotaConfigOverrideForTests(null);
    setTutorRetryTestOverrides(null);
    resetAllTestAdapters();
    await dbQuery(
      `TRUNCATE spend_reservations, operational_telemetry, operational_alerts, assessment_incidents RESTART IDENTITY CASCADE`
    );
  });

  afterAll(async () => {
    clearAlertSinks();
    setTutorQuotaConfigOverrideForTests(null);
    setTutorRetryTestOverrides(null);
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  // ==========================================================================
  // 1. Bounded Single Pre-Output Retry Policy Unit & Invariant Proofs
  // ==========================================================================

  it('executes at most ONE jittered pre-output retry on transport/429/5xx/empty response honoring bounded Retry-After, deadline, and budget reservation', async () => {
    const sleptMs: number[] = [];
    let currentTimeMs = 1_000_000;
    const fakeSleep = async (ms: number) => {
      sleptMs.push(ms);
      currentTimeMs += ms;
    };

    // Case A: HTTP 429 with Retry-After: 3 -> retries ONCE honoring Retry-After + jitter & reserving budget
    const budgetSpy = vi.fn(async () => ({ allowed: true, reservationId: 'sres_retry_2' }));
    let callsA = 0;
    const resA = await executeWithPreOutputRetry({
      execute: async () => {
        callsA += 1;
        if (callsA === 1) {
          throw new RetryableHttpResponseError({
            status: 429,
            retryAfterMs: parseRetryAfterHeaderMs('3', currentTimeMs),
          });
        }
        return 'ok_after_429';
      },
      hasPublicOutput: () => false,
      hasCommittedToolMutation: () => false,
      reserveRetryBudget: budgetSpy,
      nowMs: () => currentTimeMs,
      random: () => 0.5,
      sleep: fakeSleep,
    });
    expect(resA.value).toBe('ok_after_429');
    expect(resA.attempts).toBe(2);
    expect(resA.retriesAttempted).toBe(1);
    expect(budgetSpy).toHaveBeenCalledTimes(1);
    expect(sleptMs[0]).toBeGreaterThanOrEqual(3_000);
    expect(sleptMs[0]).toBeLessThanOrEqual(3_250);

    // Case B: Persistent 503 -> capped strictly at 2 total attempts (1 retry MAX, even if maxRetries=5 passed!)
    let callsB = 0;
    await expect(
      executeWithPreOutputRetry({
        execute: async () => {
          callsB += 1;
          throw new RetryableHttpResponseError({ status: 503, retryAfterMs: null });
        },
        hasPublicOutput: () => false,
        hasCommittedToolMutation: () => false,
        maxRetries: 5, // Hard-clamped to 1!
        nowMs: () => currentTimeMs,
        random: () => 0.25,
        sleep: fakeSleep,
      })
    ).rejects.toThrow(/503/);
    expect(callsB).toBe(2);

    // Case C: Transient ECONNRESET transport error -> retries once and succeeds
    let callsC = 0;
    const resC = await executeWithPreOutputRetry({
      execute: async () => {
        callsC += 1;
        if (callsC === 1) {
          const err = new Error('fetch failed') as Error & { code?: string };
          err.code = 'ECONNRESET';
          throw err;
        }
        return 'recovered_transport';
      },
      hasPublicOutput: () => false,
      hasCommittedToolMutation: () => false,
      nowMs: () => currentTimeMs,
      random: () => 0.5,
      sleep: fakeSleep,
    });
    expect(resC.value).toBe('recovered_transport');
    expect(resC.retriesAttempted).toBe(1);

    // Case D: Empty upstream response before first public output -> retries once and succeeds
    let callsD = 0;
    const resD = await executeWithPreOutputRetry({
      execute: async () => {
        callsD += 1;
        if (callsD === 1) throw new EmptyUpstreamResponseError();
        return 'non_empty_reply';
      },
      hasPublicOutput: () => false,
      hasCommittedToolMutation: () => false,
      nowMs: () => currentTimeMs,
      random: () => 0.5,
      sleep: fakeSleep,
    });
    expect(resD.value).toBe('non_empty_reply');
    expect(resD.retriesAttempted).toBe(1);

    // Case E: Huge Retry-After clamped to remainingDeadline - headroom, and skipped when headroom exhausted
    const clamped = computeBoundedRetryBackoffMs({
      retryAfterMs: 300_000,
      remainingDeadlineMs: 10_000,
      minExecutionHeadroomMs: 5_000,
      maxBackoffMs: 15_000,
      random: () => 0.5,
    });
    expect(clamped).toBe(5_000);

    const noHeadroom = computeBoundedRetryBackoffMs({
      retryAfterMs: 1_000,
      remainingDeadlineMs: 4_000,
      minExecutionHeadroomMs: 5_000,
    });
    expect(noHeadroom).toBeNull();

    // Case F: Insufficient retry budget skips retry cleanly!
    let callsF = 0;
    await expect(
      executeWithPreOutputRetry({
        execute: async () => {
          callsF += 1;
          throw new RetryableHttpResponseError({ status: 503, retryAfterMs: null });
        },
        hasPublicOutput: () => false,
        hasCommittedToolMutation: () => false,
        reserveRetryBudget: async () => ({
          allowed: false,
          reason: 'AGGREGATE_DAILY_SPEND_CAP_REACHED',
        }),
        nowMs: () => currentTimeMs,
        sleep: fakeSleep,
      })
    ).rejects.toThrow(/503/);
    expect(callsF).toBe(1);
  });

  it('NEVER retries after public output, client cancellation, HTTP 400 validation/401 auth errors, or committed tool mutations', async () => {
    const sleepSpy = vi.fn(async () => {});

    // 1. After public output has started
    let callsPub = 0;
    await expect(
      executeWithPreOutputRetry({
        execute: async () => {
          callsPub += 1;
          throw new RetryableHttpResponseError({ status: 503, retryAfterMs: null });
        },
        hasPublicOutput: () => true,
        hasCommittedToolMutation: () => false,
        sleep: sleepSpy,
      })
    ).rejects.toThrow(/503/);
    expect(callsPub).toBe(1);

    // 2. Client cancellation (AbortError / aborted signal)
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    let callsAbort = 0;
    await expect(
      executeWithPreOutputRetry({
        execute: async () => {
          callsAbort += 1;
          throw new DOMException('Aborted by user', 'AbortError');
        },
        hasPublicOutput: () => false,
        hasCommittedToolMutation: () => false,
        abortSignal: abortCtrl.signal,
        sleep: sleepSpy,
      })
    ).rejects.toThrow(/Aborted/);
    expect(callsAbort).toBe(1);
    expect(classifyPreOutputError(new DOMException('Stop', 'AbortError')).retryable).toBe(false);

    // 3. HTTP 400 validation error & HTTP 401 auth error
    let calls400 = 0;
    await expect(
      executeWithPreOutputRetry({
        execute: async () => {
          calls400 += 1;
          const err = new Error('Bad schema') as Error & { status: number };
          err.status = 400;
          throw err;
        },
        hasPublicOutput: () => false,
        hasCommittedToolMutation: () => false,
        sleep: sleepSpy,
      })
    ).rejects.toThrow(/Bad schema/);
    expect(calls400).toBe(1);
    expect(classifyPreOutputError({ status: 401 }).retryable).toBe(false);

    // 4. Committed tool mutation
    let callsTool = 0;
    await expect(
      executeWithPreOutputRetry({
        execute: async () => {
          callsTool += 1;
          throw new RetryableHttpResponseError({ status: 502, retryAfterMs: null });
        },
        hasPublicOutput: () => false,
        hasCommittedToolMutation: () => true,
        sleep: sleepSpy,
      })
    ).rejects.toThrow(/502/);
    expect(callsTool).toBe(1);
    expect(sleepSpy).not.toHaveBeenCalled();
  });

  // ==========================================================================
  // 2. End-to-End POST /api/tutor Pre-Output Retry + Base max Lock + Reservation
  // ==========================================================================

  it('retries transient 503 pre-output once inside POST /api/tutor with a separate atomic reservation, preserving Base max and logging retry_count=1', async () => {
    // Also proves pre-output deadline math honors injectable ServerClock (shifted into future)
    setServerClock(createFixedClock('2027-06-15T12:00:00.000Z'));
    setPineconeAdapter(createInMemoryPineconeAdapter(SAVED_CHUNKS, { namespace: NAMESPACE }));
    setTutorRetryTestOverrides({ sleep: async () => {}, random: () => 0.5 });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t37_retry_e2e',
      email: 'retry-e2e@example.com',
    });

    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(sessRes.status).toBe(200);
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    const capturedBodies: Array<Record<string, unknown>> = [];
    let attempt = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        attempt += 1;
        capturedBodies.push(JSON.parse(String(init?.body ?? '{}')));
        if (attempt === 1) {
          return new Response(JSON.stringify({ error: { message: 'Temporary overload' } }), {
            status: 503,
            headers: { 'content-type': 'application/json', 'retry-after': '1' },
          });
        }
        return makeTextSse('PreToolUse hooks return permissionDecision deny after pre-output retry [1].', 210, 55);
      },
    });

    const res = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_retry_e2e_1',
          messages: [
            { id: 'u_r1', role: 'user', parts: [{ type: 'text', text: 'Explain PreToolUse.' }] },
          ],
        }),
      })
    );

    expect(res.status).toBe(200);
    const sse = await res.text();
    expect(sse).toContain('PreToolUse hooks return permissionDecision deny after pre-output retry [1].');
    expect(capturedBodies).toHaveLength(2);

    // BOTH attempts kept turn-scoped Base 1214 / none / auto (ZERO change on retry!)
    for (const body of capturedBodies) {
      expect(body.model).toBe(LITHOSAI_MODEL_ID);
      expect(body.reasoning_effort).toBe('none');
      expect(body.tool_choice).toBe('auto');
    }

    // Two reservation rows for same logical_turn_id (attempt 1 released, attempt 2 settled with exact usage)
    const reservations = await dbQuery<{
      attempt_number: number;
      status: string;
      actual_completion_tokens: number | null;
    }>(
      `SELECT attempt_number, status, actual_completion_tokens
         FROM spend_reservations
        WHERE logical_turn_id = 'lt_retry_e2e_1'
        ORDER BY attempt_number ASC`
    );
    expect(reservations.rows).toHaveLength(2);
    expect(reservations.rows[0].attempt_number).toBe(1);
    expect(reservations.rows[0].status).toBe('released');
    expect(reservations.rows[1].attempt_number).toBe(2);
    expect(reservations.rows[1].status).toBe('settled');
    expect(reservations.rows[1].actual_completion_tokens).toBe(55);

    // Telemetry recorded retry_count = 1 and exact tokens
    const telem = await dbQuery<{ retry_count: number; provider_status: string; completion_tokens: number }>(
      `SELECT retry_count, provider_status, completion_tokens FROM operational_telemetry ORDER BY id DESC LIMIT 1`
    );
    expect(telem.rows[0].retry_count).toBe(1);
    expect(telem.rows[0].provider_status).toBe('ok');
    expect(telem.rows[0].completion_tokens).toBe(55);
  });

  it('ignores repeated provisional usage on a stopped stream and books the app token estimate instead (#146)', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(SAVED_CHUNKS, { namespace: NAMESPACE }));
    const token = mintTestSessionToken({
      workosUserId: 'wos_t37_stopped_provisional_usage',
      email: 'stopped-usage@example.com',
    });
    const headers = {
      'Content-Type': 'application/json',
      Origin: APP_ORIGIN,
      Cookie: cookieHeader(token),
    };
    const session = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, { headers })
    );
    expect(session.status).toBe(200);
    const { sessionId } = (await session.json()) as { sessionId: string };
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const repeatingUsage = Array.from({ length: 40 }, (_, index) => ({
          id: 'chatcmpl_stopped',
          object: 'chat.completion.chunk',
          created: 1766448000,
          model: LITHOSAI_MODEL_ID,
          choices: [{
            index: 0,
            delta: index === 0 ? { role: 'assistant', content: 'Partial reply' } : {},
            finish_reason: null,
          }],
          usage: { prompt_tokens: 100, completion_tokens: 28_000, total_tokens: 28_100 },
        }));
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            const onAbort = () => controller.error(new DOMException('Stopped', 'AbortError'));
            init?.signal?.addEventListener('abort', onAbort, { once: true });
            controller.enqueue(new TextEncoder().encode(
              repeatingUsage.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')
            ));
          },
        });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      },
    });

    const res = await tutorPost(new Request(`${APP_ORIGIN}/api/tutor`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sessionId,
        logicalTurnId: 'lt_stopped_provisional_usage',
        messages: [
          { id: 'u_stopped_usage', role: 'user', parts: [{ type: 'text', text: 'Explain PreToolUse.' }] },
        ],
      }),
    }));
    expect(res.status).toBe(200);
    const turnId = res.headers.get('x-introspect-turn-id');
    expect(turnId).toBeTruthy();
    const drain = res.text();
    const stop = await tutorStopPost(new Request(`${APP_ORIGIN}/api/tutor/stop`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ sessionId, turnId }),
    }));
    expect(stop.status).toBe(200);
    expect(await drain).toContain('Partial reply');

    // Ignores repeating provisional 28_000 usage and settles at app estimate for 'Partial reply' (ceil(13/4)=4)
    const reservation = await dbQuery<{
      status: string;
      reserved_completion_tokens: number;
      actual_completion_tokens: number | null;
      actual_cost_microusd: string | null;
    }>(
      `SELECT status, reserved_completion_tokens, actual_completion_tokens, actual_cost_microusd
         FROM spend_reservations WHERE logical_turn_id = 'lt_stopped_provisional_usage'`
    );
    expect(reservation.rows).toHaveLength(1);
    expect(reservation.rows[0].status).toBe('settled');
    expect(reservation.rows[0].reserved_completion_tokens).toBe(4_096);
    expect(reservation.rows[0].actual_completion_tokens).toBe(Math.ceil(Buffer.byteLength('Partial reply', 'utf8') / 4));
    expect(Number(reservation.rows[0].actual_cost_microusd)).toBeGreaterThan(0);
  });

  it.each([
    { label: 'valid', reportedCompletion: 55, expectedCompletion: 55, expectedStatus: 'settled' },
    { label: 'outlier', reportedCompletion: 1_027_477, expectedCompletion: null, expectedStatus: 'ceiling_retained' },
    { label: 'partial', reportedCompletion: null, expectedCompletion: null, expectedStatus: 'ceiling_retained' },
  ])('uses only complete bounded terminal usage for a $label provider report', async ({
    label, reportedCompletion, expectedCompletion, expectedStatus,
  }) => {
    setPineconeAdapter(createInMemoryPineconeAdapter(SAVED_CHUNKS, { namespace: NAMESPACE }));
    const token = mintTestSessionToken({
      workosUserId: `wos_t37_terminal_usage_${label}`,
      email: `terminal-usage-${label}@example.com`,
    });
    const headers = {
      'Content-Type': 'application/json',
      Origin: APP_ORIGIN,
      Cookie: cookieHeader(token),
    };
    const session = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, { headers })
    );
    expect(session.status).toBe(200);
    const { sessionId } = (await session.json()) as { sessionId: string };

    const event = (choices: Array<Record<string, unknown>>, completionTokens: number | null) =>
      `data: ${JSON.stringify({
        id: 'chatcmpl_terminal_usage',
        object: 'chat.completion.chunk',
        created: 1766448000,
        model: LITHOSAI_MODEL_ID,
        choices,
        usage: { prompt_tokens: 200, completion_tokens: completionTokens },
      })}\n\n`;
    const partial = event([{
      index: 0,
      delta: { role: 'assistant', content: 'PreToolUse hooks return permissionDecision deny before tool execution [1].' },
      finish_reason: null,
    }], 40);
    const terminal = event([{ index: 0, delta: {}, finish_reason: 'stop' }], reportedCompletion);
    const duplicateTerminal = event([], reportedCompletion);
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => new Response(partial + terminal + duplicateTerminal + 'data: [DONE]\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      }),
    });

    const logicalTurnId = `lt_terminal_usage_${label}`;
    const res = await tutorPost(new Request(`${APP_ORIGIN}/api/tutor`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sessionId,
        logicalTurnId,
        messages: [
          { id: logicalTurnId, role: 'user', parts: [{ type: 'text', text: 'Explain PreToolUse.' }] },
        ],
      }),
    }));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('PreToolUse hooks return permissionDecision deny before tool execution [1].');
    const reservation = await dbQuery(
      `SELECT status, reserved_completion_tokens, actual_completion_tokens
         FROM spend_reservations WHERE logical_turn_id = $1`,
      [logicalTurnId]
    );
    expect(reservation.rows).toEqual([{
      status: expectedStatus,
      reserved_completion_tokens: 4_096,
      actual_completion_tokens: expectedCompletion,
    }]);
  });

  it('reports X-Introspect-Server-Overhead-Ms matching pre-dispatch prep while excluding upstream wait, reasoning delay, and retry backoff', async () => {
    const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
    const routePrepDelayMs = 100;
    const enginePrepDelayMs = 100;
    const upstreamSleepMs = 150;
    const retryBackoffMs = 150;
    const reasoningDelayMs = 150;

    setPineconeAdapter(createInMemoryPineconeAdapter(SAVED_CHUNKS, { namespace: NAMESPACE }));
    setTutorRetryTestOverrides({
      sleep: async () => delay(retryBackoffMs),
      random: () => 0.5,
    });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t37_overhead_timing',
      email: 'overhead-timing@example.com',
    });

    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(sessRes.status).toBe(200);
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    const pool = await getDbPool();
    const originalQuery = pool.query.bind(pool);
    let injectedEngineDbDelay = false;
    (pool as { query: typeof pool.query }).query = (async (...args: Parameters<typeof pool.query>) => {
      const sql =
        typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string })?.text ?? '';
      if (
        !injectedEngineDbDelay &&
        sql.includes('FROM messages m') &&
        sql.includes('t.logical_turn_id')
      ) {
        injectedEngineDbDelay = true;
        await delay(enginePrepDelayMs);
      }
      return (originalQuery as (...a: unknown[]) => unknown)(...args);
    }) as typeof pool.query;

    let attempt = 0;
    let firstDispatchPerfMs: number | null = null;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        attempt += 1;
        if (firstDispatchPerfMs === null) {
          firstDispatchPerfMs = performance.now();
        }
        await delay(upstreamSleepMs);
        if (attempt === 1) {
          return new Response(JSON.stringify({ error: { message: 'Temporary overload' } }), {
            status: 503,
            headers: { 'content-type': 'application/json', 'retry-after': '1' },
          });
        }
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  id: 'chatcmpl_timing',
                  object: 'chat.completion.chunk',
                  created: 1766448000,
                  model: LITHOSAI_MODEL_ID,
                  choices: [
                    {
                      index: 0,
                      delta: { role: 'assistant', reasoning_content: 'Thinking...' },
                      finish_reason: null,
                    },
                  ],
                })}\n\n`
              )
            );
            await delay(reasoningDelayMs);
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  id: 'chatcmpl_timing',
                  object: 'chat.completion.chunk',
                  created: 1766448000,
                  model: LITHOSAI_MODEL_ID,
                  choices: [
                    {
                      index: 0,
                      delta: { content: 'PreToolUse hooks return permissionDecision deny; overhead measured [1].' },
                      finish_reason: null,
                    },
                  ],
                })}\n\n`
              )
            );
            controller.enqueue(
              encoder.encode(
                `data: ${JSON.stringify({
                  id: 'chatcmpl_timing',
                  object: 'chat.completion.chunk',
                  created: 1766448000,
                  model: LITHOSAI_MODEL_ID,
                  choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                  usage: { prompt_tokens: 200, completion_tokens: 40, total_tokens: 240 },
                })}\n\n`
              )
            );
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    try {
      const req = new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_overhead_timing_1',
          messages: [
            { id: 'u_ov1', role: 'user', parts: [{ type: 'text', text: 'Explain PreToolUse.' }] },
          ],
        }),
      });
      const origJson = req.json.bind(req);
      req.json = async () => {
        await delay(routePrepDelayMs);
        return origJson();
      };

      const routeStartPerfMs = performance.now();
      const res = await tutorPost(req);
      const elapsedToHeadersMs = performance.now() - routeStartPerfMs;

      expect(res.status).toBe(200);
      expect(res.headers.get('X-Introspect-Model')).toBe(LITHOSAI_MODEL_ID);
      expect(res.headers.get('X-Introspect-Reasoning-Effort')).toBe(
        resolveTutorReasoningEffort('lesson_chat')
      );
      expect(res.headers.get('X-Introspect-Tool-Choice')).toBe(LITHOSAI_TOOL_CHOICE);

      const overheadRaw = res.headers.get('X-Introspect-Server-Overhead-Ms');
      expect(overheadRaw).toMatch(/^\d+$/);
      const overheadMs = Number(overheadRaw);

      const sse = await res.text();
      expect(sse).toContain('PreToolUse hooks return permissionDecision deny; overhead measured [1].');
      expect(attempt).toBe(2);
      expect(injectedEngineDbDelay).toBe(true);
      expect(firstDispatchPerfMs).not.toBeNull();

      const actualPreDispatchMs = firstDispatchPerfMs! - routeStartPerfMs;
      // 1) Includes genuine pre-dispatch route + turn-engine preparation
      expect(overheadMs).toBeGreaterThanOrEqual(routePrepDelayMs + enginePrepDelayMs - 20);
      // 2) Matches observed pre-dispatch elapsed time tightly (no absolute latency gate)
      expect(overheadMs).toBeGreaterThanOrEqual(Math.floor(actualPreDispatchMs) - 25);
      expect(overheadMs).toBeLessThanOrEqual(Math.ceil(actualPreDispatchMs) + 15);
      // 3) Excludes ~600ms of upstream sleeps, retry backoff, and pre-output reasoning delay
      const observedUpstreamAndBackoffMs = elapsedToHeadersMs - actualPreDispatchMs;
      expect(observedUpstreamAndBackoffMs).toBeGreaterThanOrEqual(
        upstreamSleepMs * 2 + retryBackoffMs + reasoningDelayMs - 60
      );
      expect(elapsedToHeadersMs - overheadMs).toBeGreaterThanOrEqual(
        observedUpstreamAndBackoffMs - 25
      );
    } finally {
      (pool as { query: typeof pool.query }).query = originalQuery;
    }
  });

  // ==========================================================================
  // 3. Fault Injection — Dependency 1: LithosAI Outage & Quota/Spend Caps
  //    (Deterministic Widget RPCs, Topic Tests & $0 Results stay 100% available!)
  // ==========================================================================

  it.each([
    { window: 'daily', cap: 10_000_000, code: 'AGGREGATE_DAILY_SPEND_CAP_REACHED' },
    { window: 'monthly', cap: 200_000_000, code: 'AGGREGATE_MONTHLY_SPEND_CAP_REACHED' },
  ])('rejects requests above the default $window spend cap before provider dispatch', async ({ window, cap, code }) => {
    const clock = createFixedClock('2026-12-24T12:00:00.000Z');
    setServerClock(clock);
    setPineconeAdapter(createInMemoryPineconeAdapter(SAVED_CHUNKS, { namespace: NAMESPACE }));

    const token = mintTestSessionToken({
      workosUserId: `wos_launch_cap_${window}`,
      email: `launch-cap-${window}@example.com`,
    });
    const sessionResponse = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(sessionResponse.status).toBe(200);
    const { sessionId } = (await sessionResponse.json()) as { sessionId: string };

    const seedLearner = await upsertLearnerByWorkOsUserId(`wos_launch_seed_${window}`, `launch-seed-${window}@example.com`);
    const reservedCostMicrousd = 14_746; // Lesson chat: 32,768 input and 4,096 output at Base prices
    const spent = cap - reservedCostMicrousd + 1;
    const previousDays = window === 'monthly' ? 21 : 0;
    const spendPerPreviousDay = 9_500_000;
    await dbQuery(
      `INSERT INTO spend_reservations
        (id, learner_id, mode, reserved_completion_tokens, reserved_cost_microusd, status, created_at)
       SELECT 'launch_spend_' || day_offset, $1, 'lesson', 0,
              CASE WHEN day_offset = $4 THEN $2::bigint ELSE $3::bigint END,
              'ceiling_retained', (date '2026-12-24' - day_offset)::timestamp AT TIME ZONE 'UTC'
       FROM generate_series(CASE WHEN $4::integer = 0 THEN 0 ELSE 1 END, $4::integer) AS day_offset`,
      [seedLearner.id, spent - Math.max(0, previousDays - 1) * spendPerPreviousDay, spendPerPreviousDay, previousDays]
    );

    const providerFetch = vi.fn(async () => makeTextSse('PreToolUse hooks return permissionDecision deny before tool execution [1].'));
    setLithosAdapter({ apiKey: 'test-key', baseUrl: 'https://lithosai.test/v1', fetch: providerFetch });
    const sendTurn = (logicalTurnId: string) => tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, Cookie: cookieHeader(token) },
        body: JSON.stringify({
          sessionId,
          logicalTurnId,
          messages: [{ id: logicalTurnId, role: 'user', parts: [{ type: 'text', text: 'Help me.' }] }],
        }),
      })
    );

    const blocked = await sendTurn(`lt_${window}_over_cap`);
    expect(blocked.status).toBe(503);
    expect(await blocked.json()).toMatchObject({ code, degradationMode: 'spend_cap_reached' });
    expect(providerFetch).not.toHaveBeenCalled();

    await dbQuery('UPDATE spend_reservations SET reserved_cost_microusd = reserved_cost_microusd - 1 WHERE id = $1', [`launch_spend_${previousDays}`]);
    const allowed = await sendTurn(`lt_${window}_at_cap`);
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toContain('PreToolUse hooks return permissionDecision deny before tool execution [1].');
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });

  it('degrades gracefully on LithosAI outage and quota/spend caps while deterministic widget RPCs and unassisted Topic Tests succeed', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(SAVED_CHUNKS, { namespace: NAMESPACE }));
    setTutorRetryTestOverrides({ sleep: async () => {}, random: () => 0.5 });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t37_lithos_outage',
      email: 'lithos-outage@example.com',
    });

    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    // Pre-create a Stage SimulationLab surface so we can test $0 deterministic RPC during outage
    const compiledSim = compileSimulationLabSurface({
      surfaceId: 'sim_outage_check',
      useStagePrefix: true,
      archetype: 'hook_lifecycle',
    });
    const simSurface = await upsertProductionSurface({
      sessionId,
      surfaceId: compiledSim.surfaceId,
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: compiledSim.title,
      createSurfaceMessage: compiledSim.createSurfaceMessage,
      state: compiledSim.state,
      activateStageTab: true,
    });

    // Inject persistent LithosAI 503 outage (exhausts 1 pre-output retry -> HTTP 503 JSON!)
    let lithosCalls = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        lithosCalls += 1;
        return new Response(JSON.stringify({ error: { message: 'Service unavailable' } }), {
          status: 503,
          headers: { 'content-type': 'application/json', 'retry-after': '12' },
        });
      },
    });

    const outageRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_lithos_down',
          messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Help me.' }] }],
        }),
      })
    );
    expect(lithosCalls).toBe(2); // initial + 1 bounded pre-output retry
    expect(outageRes.status).toBe(503);
    expect(outageRes.headers.get('Retry-After')).toBe('12');
    const outageBody = (await outageRes.json()) as {
      code: string;
      degradationMode: string;
      retryAfterSeconds: number;
      guidance: string;
      inferenceDowngraded: boolean;
      availableFeatures: string[];
    };
    expect(outageBody.code).toBe('LITHOSAI_UNAVAILABLE');
    expect(outageBody.degradationMode).toBe('lithosai_unavailable');
    expect(outageBody.retryAfterSeconds).toBe(12);
    expect(outageBody.inferenceDowngraded).toBe(false);
    expect(outageBody.availableFeatures).toContain('deterministic_widget_rpcs');
    expect(outageBody.availableFeatures).toContain('topic_tests');
    expect(outageBody.availableFeatures).toContain('zero_dollar_results');

    // Also test spend-cap exhaustion (503 spend_cap_reached) & per-learner quota exhaustion (429 quota_exceeded)
    setTutorQuotaConfigOverrideForTests({ aggregateDailyCapMicrousd: 1 });
    const capRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_cap_hit',
          messages: [{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Help.' }] }],
        }),
      })
    );
    expect(capRes.status).toBe(503);
    const capBody = (await capRes.json()) as { degradationMode: string; code: string };
    expect(capBody.degradationMode).toBe('spend_cap_reached');
    expect(capBody.code).toBe('AGGREGATE_DAILY_SPEND_CAP_REACHED');

    setTutorQuotaConfigOverrideForTests({ maxLogicalTurnsPer24h: 0 });
    const quotaRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_quota_hit',
          messages: [{ id: 'u3', role: 'user', parts: [{ type: 'text', text: 'Help.' }] }],
        }),
      })
    );
    expect(quotaRes.status).toBe(429);
    const quotaBody = (await quotaRes.json()) as { degradationMode: string; code: string };
    expect(quotaBody.degradationMode).toBe('quota_exceeded');
    expect(quotaBody.code).toBe('DAILY_LOGICAL_TURNS_EXCEEDED');

    // WHILE LithosAI is completely down AND quota is at 0:
    // 1) Deterministic $0 widget RPC (`POST /api/a2ui/rpc` stepSimulation) STILL SUCCEEDS!
    const rpcRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: simSurface.surfaceId,
          submissionId: 'sub_outage_sim_1',
          fn: 'stepSimulation',
          args: { event: 'verify_customer_identity' },
        }),
      })
    );
    expect(rpcRes.status).toBe(200);
    const rpcBody = (await rpcRes.json()) as { ok: boolean };
    expect(rpcBody.ok).toBe(true);

    // 2) Unassisted Topic Test start -> answer save -> deterministic submit STILL SUCCEEDS!
    const startAttemptRes = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    expect([200, 201]).toContain(startAttemptRes.status);
    const { attemptId } = (await startAttemptRes.json()) as { attemptId: string };

    const activeAttemptRes = await attemptGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(activeAttemptRes.status).toBe(200);
    const attemptDetail = (await activeAttemptRes.json()) as {
      items: Array<{ itemPosition: number; options: Array<{ optionId: string }> }>;
    };

    const saveResp = await responsePut(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/0`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          selectedOptionId: attemptDetail.items[0].options[0].optionId,
          flagged: false,
          sequenceRev: 1,
        }),
      }),
      { params: Promise.resolve({ attemptId, itemPosition: '0' }) }
    );
    expect(saveResp.status).toBe(200);

    const submitRes = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/submit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(submitRes.status).toBe(200);
  });

  // ==========================================================================
  // 4. Fault Injection — Dependency 2: Pinecone Outage
  // ==========================================================================

  it('degrades honestly on Pinecone outage: uses already verified saved citations and explicitly states fresh lookup is unavailable', async () => {
    setPineconeAdapter({
      async fetchCoreLessonSources() {
        return { chunks: SAVED_CHUNKS, pineconeMs: 1, resolvedNamespace: NAMESPACE };
      },
      async searchDocs() {
        throw new Error('Pinecone 503 upstream timeout');
      },
    });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t37_pinecone_outage',
      email: 'pinecone-outage@example.com',
    });

    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId, citations } = (await sessRes.json()) as {
      sessionId: string;
      citations: Array<{ index: number }>;
    };
    expect(citations.length).toBeGreaterThanOrEqual(1);

    // Structured degradation helper reports saved evidence usable + fresh lookup unavailable
    const degPayload = buildPineconeDegradationPayload({
      reason: 'pinecone_unavailable',
      savedCitationsAvailable: citations.length,
    });
    expect(degPayload.degraded).toBe(true);
    expect(degPayload.useSavedVerifiedEvidence).toBe(true);
    expect(degPayload.freshLookupUnavailable).toBe(true);

    let step = 0;
    let toolOutputSeen = '';
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        step += 1;
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown }>;
        };
        if (step === 1) {
          return makeToolCallSse('search_docs', { query: 'unknown CLI flag --ghost' });
        }
        const toolMsg = body.messages.find((m) => m.role === 'tool');
        toolOutputSeen = JSON.stringify(toolMsg?.content ?? '');
        return makeTextSse(
          'Fresh documentation lookup is currently unavailable, so I cannot verify `--ghost`. From saved sources, PreToolUse enforces deterministic denials [1].'
        );
      },
    });

    const res = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_pc_outage_1',
          messages: [
            { id: 'up1', role: 'user', parts: [{ type: 'text', text: 'Look up CLI flag --ghost in docs.' }] },
          ],
        }),
      })
    );
    expect(res.status).toBe(200);
    const sse = await res.text();
    expect(toolOutputSeen).toContain('unavailable');
    expect(sse).toContain('PreToolUse enforces deterministic denials [1]');
  });

  // ==========================================================================
  // 5. Fault Injection — Dependency 3: Neon Outage (Fail Closed + Local Draft)
  // ==========================================================================

  it('fails closed on Neon outage with 503 neon_unavailable, saveConfirmed=false, and retainLocalDraft=true', async () => {
    const connErr = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5439'), {
      code: 'ECONNREFUSED',
    });

    const ownershipResult = await executeWithNeonFailClosed('ownership_check', async () => {
      throw connErr;
    });
    expect(ownershipResult.ok).toBe(false);
    if (!ownershipResult.ok) {
      expect(ownershipResult.status).toBe(503);
      expect(ownershipResult.payload.code).toBe('NEON_UNAVAILABLE');
      expect(ownershipResult.payload.degradationMode).toBe('neon_unavailable');
      expect(ownershipResult.payload.failedClosed).toBe(true);
      expect(ownershipResult.payload.saveConfirmed).toBe(false);
      expect(ownershipResult.payload.retainLocalDraft).toBe(true);
    }

    const pgTerminatedErr = Object.assign(new Error('terminating connection due to administrator command'), {
      code: '57P01',
    });
    const mutationResult = await executeWithNeonFailClosed('mutation', async () => {
      throw pgTerminatedErr;
    });
    expect(mutationResult.ok).toBe(false);
    if (!mutationResult.ok) {
      expect(mutationResult.status).toBe(503);
      expect(mutationResult.payload.saveConfirmed).toBe(false);
      expect(mutationResult.payload.retainLocalDraft).toBe(true);
    }

    // Also verify POST /api/tutor fails closed with 503 NEON_UNAVAILABLE if DB pool query rejects with 57P01
    const pool = await getDbPool();
    const querySpy = vi.spyOn(pool, 'query').mockRejectedValueOnce(pgTerminatedErr);
    try {
      const token = mintTestSessionToken({
        workosUserId: 'wos_t37_neon_outage',
        email: 'neon@example.com',
      });
      const tutorRes = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({ sessionId: 'tsess_any', messages: [] }),
        })
      );
      expect(tutorRes.status).toBe(503);
      const body = (await tutorRes.json()) as {
        code: string;
        failedClosed: boolean;
        saveConfirmed: boolean;
        retainLocalDraft: boolean;
      };
      expect(body.code).toBe('NEON_UNAVAILABLE');
      expect(body.failedClosed).toBe(true);
      expect(body.saveConfirmed).toBe(false);
      expect(body.retainLocalDraft).toBe(true);
    } finally {
      querySpy.mockRestore();
    }
  });

  it('returns a fail-closed Lesson session response when Neon identity lookup fails (GET)', async () => {
    const pool = await getDbPool();
    const token = mintTestSessionToken({ workosUserId: 'wos_t37_lesson_neon' });
    const error = new Error('timeout exceeded when trying to connect');
    const spy = vi.spyOn(pool, 'query').mockRejectedValueOnce(error);
    try {
      const response = await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          method: 'GET',
          headers: { Cookie: cookieHeader(token), Origin: APP_ORIGIN },
        })
      );
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({
        code: 'NEON_UNAVAILABLE',
        failedClosed: true,
        saveConfirmed: false,
        retainLocalDraft: true,
      });
    } finally {
      spy.mockRestore();
    }
  });

  it.each(['save', 'submit', 'read'] as const)('records a failed Mock %s once on authenticated recovery', async (operation) => {
    const browserOrigin = 'https://introspect.example.test';
    vi.stubEnv('APP_ORIGIN', browserOrigin);
    vi.stubEnv('WORKOS_COOKIE_PASSWORD', 'mock-outage-cookie-password-with-32-chars');
    const clock = createFixedClock('2026-12-23T14:00:00.000Z');
    setServerClock(clock);
    const owner = 'wos_t37_outage_owner_' + operation;
    const learner = await upsertLearnerByWorkOsUserId(owner, null);
    const attemptId = 'att_mock_neon_outage_' + operation;
    const expiresAt = '2026-12-23T16:00:00.000Z';
    const context = { params: Promise.resolve({ attemptId, itemPosition: '1' }) };
    const token = mintTestSessionToken({ workosUserId: owner, ttlMs: 4 * 60 * 60 * 1000 });
    const otherToken = mintTestSessionToken({ workosUserId: owner + '_other' });
    const attemptUrl = `${APP_ORIGIN}/api/attempts/${attemptId}`;
    const outage = Object.assign(new Error('private Neon connection detail'), { code: '57P01' });

    try {
      await dbQuery(
        `INSERT INTO attempts (
          id, learner_id, form_id, form_kind, pinned_content_release_id,
          pinned_corpus_namespace, status, started_at, expires_at
        ) VALUES ($1, $2, 'mock-exam-1', 'mock_exam', $3, $4, 'in_progress', $5, $6)`,
        [attemptId, learner.id, RELEASE_ID, NAMESPACE, clock.now(), expiresAt]
      );
      clock.advanceMs(30_000);
      const observedAt = clock.now().toISOString();
      const pool = await getDbPool();
      const spies = {
        save: () => vi.spyOn(pool, 'query').mockRejectedValueOnce(outage),
        submit: () => vi.spyOn(assessmentService, 'submitAttempt').mockRejectedValueOnce(outage),
        read: () => vi.spyOn(assessmentService, 'getAttemptForLearner').mockRejectedValueOnce(outage),
      };
      const spy = spies[operation]();
      let failed;
      try {
        const headers = { Cookie: cookieHeader(token), Origin: browserOrigin };
        const requests = {
          save: () => responsePut(new Request(attemptUrl + '/responses/1', {
            method: 'PUT', headers,
            body: JSON.stringify({ selectedOptionId: 'opt_mock', sequenceRev: 1 }),
          }), context),
          submit: () => attemptSubmitPost(new Request(attemptUrl + '/submit', {
            method: 'POST', headers,
          }), context),
          read: () => attemptGet(new Request(attemptUrl, { headers }), context),
        };
        failed = await requests[operation]();
      } finally {
        spy.mockRestore();
      }

      expect(failed.status).toBe(503);
      expect(await failed.json()).toMatchObject({
        code: 'NEON_UNAVAILABLE', saveConfirmed: false, retainLocalDraft: true,
      });
      const setCookie = failed.headers.get('set-cookie');
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('Max-Age=86400');
      expect(setCookie).toMatch(/;\s*Secure(?:;|$)/i);
      const receipt = setCookie!.split(';')[0];
      expect(await listAssessmentIncidentsForLearner(learner.id, { attemptId })).toHaveLength(0);

      const read = (sessionToken: string, outageCookie: string) =>
        attemptGet(new Request(attemptUrl, {
          headers: { Cookie: cookieHeader(sessionToken) + '; ' + outageCookie },
        }), context);
      expect((await read(otherToken, receipt)).status).toBe(404);
      const tamperedReceipt = receipt.replace(/=./, '=!');
      expect((await read(token, tamperedReceipt)).status).toBe(200);
      expect(await listAssessmentIncidentsForLearner(learner.id, { attemptId })).toHaveLength(0);

      const recovered = await read(token, receipt);
      expect(recovered.status).toBe(200);
      expect(await recovered.json()).toMatchObject({ status: 'in_progress', expiresAt });
      expect(recovered.headers.get('set-cookie')).toContain('Max-Age=0');
      expect(recovered.headers.get('set-cookie')).toMatch(/;\s*Secure(?:;|$)/i);
      expect((await read(token, receipt)).status).toBe(200);
      const incidents = await listAssessmentIncidentsForLearner(learner.id, { attemptId });
      expect(incidents).toHaveLength(1);
      expect(incidents[0]).toMatchObject({
        incidentKind: 'mock_exam_dependency_outage',
        originalExpiresAt: expiresAt,
        notes: operation + '_error:neon_unavailable',
        createdAt: observedAt,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(['submitted', 'abandoned'] as const)('only records Mock outages observed before the attempt was %s', async (terminalStatus) => {
    vi.stubEnv('WORKOS_COOKIE_PASSWORD', 'mock-outage-cookie-password-with-32-chars');
    const clock = createFixedClock('2026-12-23T14:00:00.000Z');
    setServerClock(clock);
    const owner = 'wos_t37_outage_history_' + terminalStatus;
    const learner = await upsertLearnerByWorkOsUserId(owner, null);
    const attemptId = 'att_mock_neon_history_' + terminalStatus;
    const expiresAt = '2026-12-23T16:00:00.000Z';
    const token = mintTestSessionToken({ workosUserId: owner });
    const context = { params: Promise.resolve({ attemptId }) };
    const read = (receipt?: string) =>
      attemptGet(new Request(`${APP_ORIGIN}/api/attempts/${attemptId}`, {
        headers: { Cookie: receipt ? cookieHeader(token) + '; ' + receipt : cookieHeader(token) },
      }), context);
    const observeOutage = async () => {
      const outage = Object.assign(new Error('database unavailable'), { code: '57P01' });
      const spy = vi.spyOn(assessmentService, 'getAttemptForLearner').mockRejectedValueOnce(outage);
      try {
        const response = await read();
        expect(response.status).toBe(503);
        const receipt = response.headers.get('set-cookie');
        expect(receipt).toContain('introspect_assessment_outage=');
        return receipt!.split(';')[0];
      } finally {
        spy.mockRestore();
      }
    };

    try {
      await dbQuery(
        `INSERT INTO attempts (
          id, learner_id, form_id, form_kind, pinned_content_release_id,
          pinned_corpus_namespace, status, started_at, expires_at
        ) VALUES ($1, $2, 'mock-exam-1', 'mock_exam', $3, $4, 'in_progress', $5, $6)`,
        [attemptId, learner.id, RELEASE_ID, NAMESPACE, clock.now(), expiresAt]
      );
      clock.advanceMs(30_000);
      const observedAt = clock.now().toISOString();
      const earlyReceipt = await observeOutage();

      clock.advanceMs(30_000);
      const terminalAt = clock.now();
      await dbQuery(
        'UPDATE attempts SET status = $2, submitted_at = $3, abandoned_at = $4 WHERE id = $1',
        [attemptId, terminalStatus, terminalStatus === 'submitted' ? terminalAt : null,
          terminalStatus === 'abandoned' ? terminalAt : null]
      );

      clock.advanceMs(30_000);
      const lateReceipt = await observeOutage();
      const lateRecovery = await read(lateReceipt);
      expect(lateRecovery.status).toBe(200);
      expect(lateRecovery.headers.get('set-cookie')).toContain('Max-Age=0');
      expect(await listAssessmentIncidentsForLearner(learner.id, { attemptId })).toHaveLength(0);

      const earlyRecovery = await read(earlyReceipt);
      expect(earlyRecovery.status).toBe(200);
      expect(await earlyRecovery.json()).toMatchObject({ status: terminalStatus, expiresAt });
      expect(await listAssessmentIncidentsForLearner(learner.id, { attemptId })).toMatchObject([{
        incidentKind: 'mock_exam_dependency_outage',
        originalExpiresAt: expiresAt,
        notes: 'read_error:neon_unavailable',
        createdAt: observedAt,
      }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  // ==========================================================================
  // 6. Fault Injection — Dependency 4: WorkOS Outage
  // ==========================================================================

  it('allows valid existing sessions to continue during WorkOS outage while sign-in and renewal return 503 auth_provider_unavailable', async () => {
    const workosOutage = Object.assign(new Error('WorkOS AuthKit 503 unavailable'), {
      status: 503,
    });

    // Valid existing session CONTINUES seamlessly
    const existingRes = await evaluateWorkOsWithDegradation({
      flow: 'existing_session',
      verifyExistingSession: async () => ({ learnerId: 'learner-1', sessionId: 'sess-valid' }),
      callWorkOsProvider: async () => {
        throw workosOutage;
      },
    });
    expect(existingRes.allowed).toBe(true);
    if (existingRes.allowed) {
      expect(existingRes.session.learnerId).toBe('learner-1');
    }

    // Sign-in surfaces clean 503 temporary error
    const signInRes = await evaluateWorkOsWithDegradation({
      flow: 'sign_in',
      callWorkOsProvider: async () => {
        throw workosOutage;
      },
    });
    expect(signInRes.allowed).toBe(false);
    if (!signInRes.allowed) {
      expect(signInRes.status).toBe(503);
      expect(signInRes.payload.code).toBe('AUTH_PROVIDER_UNAVAILABLE');
      expect(signInRes.payload.degradationMode).toBe('auth_provider_unavailable');
      expect(signInRes.payload.retryAfterSeconds).toBeGreaterThan(0);
    }

    // Session renewal surfaces clean 503 temporary error
    const renewalRes = await evaluateWorkOsWithDegradation({
      flow: 'session_renewal',
      callWorkOsProvider: async () => {
        throw workosOutage;
      },
    });
    expect(renewalRes.allowed).toBe(false);
    if (!renewalRes.allowed) {
      expect(renewalRes.status).toBe(503);
      expect(renewalRes.payload.code).toBe('AUTH_PROVIDER_UNAVAILABLE');
      expect(renewalRes.payload.degradationMode).toBe('auth_provider_unavailable');
    }
  });

  // ==========================================================================
  // 7. Fault Injection — Dependency 5: Interrupted Mock Exam Audit & Make-Good
  // ==========================================================================

  it('preserves original 120-minute Mock Exam expires_at unchanged on interruption and records audited fresh-attempt make-goods only', async () => {
    const clock = createFixedClock('2026-12-23T14:00:00.000Z');
    setServerClock(clock);

    const learner = await upsertLearnerByWorkOsUserId('wos_t37_mock_inc', 'mock-inc@example.com');
    const startedAt = new Date('2026-12-23T14:00:00.000Z');
    const originalExpiresAt = new Date(startedAt.getTime() + 120 * 60 * 1000); // exact 120m deadline

    // Insert an interrupted in-progress Mock Exam attempt
    await dbQuery(
      `INSERT INTO attempts (
         id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, pinned_corpus_namespace, status, started_at, expires_at
       )
       VALUES ($1, $2, 'mock-exam-1', 'mock_exam', NULL, $3, $4, 'in_progress', $5, $6)`,
      ['att_mock_interrupted_1', learner.id, RELEASE_ID, NAMESPACE, startedAt, originalExpiresAt]
    );

    // Advance clock +35m during outage and log incident
    clock.advanceMs(35 * 60 * 1000);
    const recorded = await recordInterruptedMockIncident({
      attemptId: 'att_mock_interrupted_1',
      learnerId: learner.id,
      incidentKind: 'mock_exam_dependency_outage',
      notes: 'ISP drop during scenario 2',
    });

    expect(recorded.clockExtended).toBe(false);
    expect(recorded.preservedExpiresAt).toBe(originalExpiresAt.toISOString());
    expect(recorded.incident.originalExpiresAt).toBe(originalExpiresAt.toISOString());

    // Confirm attempts.expires_at in Postgres was NEVER extended or paused!
    const attemptAfter = await dbQuery<{ expires_at: Date }>(
      `SELECT expires_at FROM attempts WHERE id = 'att_mock_interrupted_1'`
    );
    expect(attemptAfter.rows[0].expires_at.toISOString()).toBe(originalExpiresAt.toISOString());

    // Attempting to approve the SAME interrupted attempt as its own make-good MUST fail!
    await expect(
      recordApprovedMakeGood({
        incidentId: recorded.incident.id,
        learnerId: learner.id,
        approvedMakeGoodAttemptId: 'att_mock_interrupted_1',
        approvedBy: 'ops-reviewer-1',
      })
    ).rejects.toThrow(/distinct fresh Mock Exam attempt/i);

    // Mark original attempt expired & create a fresh Mock Exam attempt for audited make-good
    await dbQuery(
      `UPDATE attempts SET status = 'expired' WHERE id = 'att_mock_interrupted_1'`
    );
    await dbQuery(
      `INSERT INTO attempts (
         id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, pinned_corpus_namespace, status, started_at, expires_at
       )
       VALUES ($1, $2, 'mock-exam-1', 'mock_exam', NULL, $3, $4, 'in_progress', $5, $6)`,
      [
        'att_mock_fresh_makegood_2',
        learner.id,
        RELEASE_ID,
        NAMESPACE,
        new Date('2026-12-23T17:00:00.000Z'),
        new Date('2026-12-23T19:00:00.000Z'),
      ]
    );

    const approved = await recordApprovedMakeGood({
      incidentId: recorded.incident.id,
      learnerId: learner.id,
      approvedMakeGoodAttemptId: 'att_mock_fresh_makegood_2',
      approvedBy: 'ops-reviewer-1',
      notes: 'Verified platform outage; approved fresh attempt',
    });

    expect(approved.approvedMakeGoodAttemptId).toBe('att_mock_fresh_makegood_2');
    expect(approved.approvedBy).toBe('ops-reviewer-1');

    const auditList = await listAssessmentIncidentsForLearner(learner.id, {
      attemptId: 'att_mock_interrupted_1',
    });
    expect(auditList).toHaveLength(1);
    expect(auditList[0].originalExpiresAt).toBe(originalExpiresAt.toISOString());
    expect(auditList[0].approvedMakeGoodAttemptId).toBe('att_mock_fresh_makegood_2');
  });

  // ==========================================================================
  // 8. DegradationNotice Accessible Dark-Token UI Verification
  // ==========================================================================

  it('renders accessible dark-token DegradationNotice banners for every dependency state', () => {
    const lithosHtml = renderToStaticMarkup(
      React.createElement(DegradationNotice, {
        mode: 'lithosai_unavailable',
        retryAfterSeconds: 30,
        onRetry: () => {},
      })
    );
    expect(lithosHtml).toContain('role="status"');
    expect(lithosHtml).toContain(
      'Interactive activities, topic tests, mock exams, saved work, and your results remain available.'
    );
    expect(lithosHtml).toContain('~30s');

    const pineconeHtml = renderToStaticMarkup(
      React.createElement(DegradationNotice, { mode: 'pinecone_ru_capped' })
    );
    expect(pineconeHtml).toContain('Fresh documentation lookup unavailable');
    expect(pineconeHtml).toContain('verified saved sources');

    const neonHtml = renderToStaticMarkup(
      React.createElement(DegradationNotice, { mode: 'neon_unavailable' })
    );
    expect(neonHtml).toContain('role="alert"');
    expect(neonHtml).toContain('Save unconfirmed');
    expect(neonHtml).toContain('local draft remains preserved');

    const workosHtml = renderToStaticMarkup(
      React.createElement(DegradationNotice, { mode: 'auth_provider_unavailable' })
    );
    expect(workosHtml).toContain('Sign-in and session renewal temporarily unavailable');
    expect(workosHtml).toContain('active signed-in session');
  });
});
