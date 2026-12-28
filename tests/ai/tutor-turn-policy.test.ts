import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { POST as debriefPost } from '@/app/api/debrief/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { setTutorRetryTestOverrides } from '@/lib/ai/lithosai';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { setTutorQuotaConfigOverrideForTests } from '@/lib/limits/quotas';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const FIXTURE_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const RELEASE_ID = 'rel-t157-v1';
const NAMESPACE = 'ns-t157-v1';
const BASE = 'deepseek-ai/DeepSeek-V4.1-Flash';
const ULTRA = 'deepseek-ai/DeepSeek-V4.1-Flash-ultra';

const CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/hooks#outputs#000',
    score: null,
    chunkText: 'PreToolUse hooks return permissionDecision "deny" to block a tool call before it runs.',
    headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
    sectionKey: 'agent-sdk/hooks#outputs',
    docSlug: 'agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'in_scope',
    symbols: ['PreToolUse'],
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
    docTitle: 'Claude Agent SDK — Hooks',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
];

interface ProviderUsage {
  input: number;
  cached: number;
  output: number;
}

type ProviderReply =
  | { text: string; usage: ProviderUsage }
  | { tool: string; args: Record<string, unknown>; usage: ProviderUsage }
  | { status: number };

function providerResponse(reply: ProviderReply, model: string): Response {
  if ('status' in reply) {
    return Response.json({ detail: 'upstream unavailable' }, { status: reply.status });
  }
  const delta =
    'text' in reply
      ? { role: 'assistant', content: reply.text }
      : {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: `call_${reply.tool}`,
              type: 'function',
              function: { name: reply.tool, arguments: JSON.stringify(reply.args) },
            },
          ],
        };
  const envelope = { id: 'chatcmpl_t157', object: 'chat.completion.chunk', created: 1766448000, model };
  const chunks = [
    { ...envelope, choices: [{ index: 0, delta, finish_reason: null }] },
    {
      ...envelope,
      choices: [{ index: 0, delta: {}, finish_reason: 'text' in reply ? 'stop' : 'tool_calls' }],
      usage: {
        prompt_tokens: reply.usage.input,
        completion_tokens: reply.usage.output,
        total_tokens: reply.usage.input + reply.usage.output,
        prompt_tokens_details: { cached_tokens: reply.usage.cached },
      },
    },
  ];
  return new Response(
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } }
  );
}

interface SeenRequest {
  model: string;
  effort: string;
  maxTokens: number;
  reservedTokens: number;
  reservedMicrousd: number;
}

/** Plays the scripted replies in order and notes what each request asked for and had reserved. */
function scriptProvider(replies: ProviderReply[]): SeenRequest[] {
  const seen: SeenRequest[] = [];
  setLithosAdapter({
    apiKey: 'test-key',
    baseUrl: 'https://lithosai.test/v1',
    fetch: async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      const open = await dbQuery<{ tokens: number; cost: string }>(
        `SELECT reserved_completion_tokens AS tokens, reserved_cost_microusd::text AS cost
           FROM spend_reservations WHERE status = 'reserved'`
      );
      expect(open.rows).toHaveLength(1);
      seen.push({
        model: String(body.model),
        effort: String(body.reasoning_effort),
        maxTokens: Number(body.max_tokens),
        reservedTokens: open.rows[0].tokens,
        reservedMicrousd: Number(open.rows[0].cost),
      });
      return providerResponse(replies[Math.min(seen.length, replies.length) - 1], String(body.model));
    },
  });
  return seen;
}

const DIAGRAM: ProviderReply = {
  tool: 'open_architecture_diagram',
  args: {
    title: 'Refund gate',
    layout: 'dag_tb',
    nodes: [
      { id: 'agent', label: 'Agent', role: 'agent' },
      { id: 'hook', label: 'PreToolUse hook', role: 'hook' },
    ],
    edges: [{ from: 'agent', to: 'hook', label: 'refund request', kind: 'data' }],
    citations: [1],
  },
  usage: { input: 2_000, cached: 500, output: 100 },
};
const DIAGRAM_INTRO: ProviderReply = {
  text: 'Follow the arrow to the hook [1].',
  usage: { input: 2_400, cached: 1_900, output: 40 },
};
const CHAT_REPLY: ProviderReply = {
  text: 'The hook runs before the tool [1].',
  usage: { input: 1_000, cached: 200, output: 50 },
};
const HANDOFF: ProviderReply = {
  tool: 'show_another_way',
  args: { preferredWidgetKind: 'architecture_diagram' },
  usage: { input: 1_000, cached: 200, output: 50 },
};

// Amounts are worked out by hand from the regular prices in #157, per million tokens:
// Base $0.30 / $0.006 / $1.20 and Ultra $0.70 / $0.014 / $2.80 for input / cached / output.
const CHAT_RESERVED = { reservedTokens: 4_096, reservedMicrousd: 14_746 };
const BASE_WIDGET_RESERVED = { reservedTokens: 16_384, reservedMicrousd: 29_492 };
const ULTRA_WIDGET_RESERVED = { reservedTokens: 16_384, reservedMicrousd: 68_813 };

describe('#157 tier, effort, output limit and booked cost of each kind of turn', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
    TUTOR_ULTRA_ENABLED: process.env.TUTOR_ULTRA_ENABLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t157_policy');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    await runMigrations({ connectionString: db.connectionString });
    const release = {
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 'test',
      databaseUrl: db.connectionString,
    };
    await publishRelease({ dir: FIXTURE_DIR, ...release });
    await activateRelease(release);
  });

  afterEach(async () => {
    resetAllTestAdapters();
    setTutorQuotaConfigOverrideForTests(null);
    setTutorRetryTestOverrides(null);
    delete process.env.TUTOR_ULTRA_ENABLED;
    await dbQuery('TRUNCATE spend_reservations, operational_telemetry RESTART IDENTITY CASCADE');
  });

  afterAll(async () => {
    await closeDbPools();
    for (const [name, value] of Object.entries(prevEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await db.drop();
  });

  let learnerSeq = 0;
  function signIn(): Record<string, string> {
    learnerSeq += 1;
    const token = mintTestSessionToken({
      workosUserId: `wos_t157_${learnerSeq}`,
      email: `t157-${learnerSeq}@example.com`,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS, { namespace: NAMESPACE }));
    return {
      Cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
      Origin: APP_ORIGIN,
      'Content-Type': 'application/json',
    };
  }

  async function openLesson(headers: Record<string, string>): Promise<string> {
    const res = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, { headers })
    );
    expect(res.status).toBe(200);
    return ((await res.json()) as { sessionId: string }).sessionId;
  }

  async function openDebrief(headers: Record<string, string>): Promise<string> {
    const formId = 'tt-1-3-end';
    const start = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/${formId}/start`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId }) }
    );
    const { attemptId } = (await start.json()) as { attemptId: string };
    const submit = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/submit`, { method: 'POST', headers }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(submit.status).toBe(200);
    const debrief = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ attemptId }),
      })
    );
    expect(debrief.status).toBe(200);
    return ((await debrief.json()) as { session: { id: string } }).session.id;
  }

  const TURNS = {
    'Lesson chat': { open: openLesson, text: 'What does the hook do?' },
    'Show me another way': { open: openLesson, showAnotherWay: true },
    'a new view asked for in chat': { open: openLesson, text: 'draw this for me' },
    'going over mistakes': { open: openDebrief, text: 'Why was my answer wrong?' },
    'extra practice': { open: openDebrief, text: 'Give me extra practice.' },
  } satisfies Record<
    string,
    {
      open: (headers: Record<string, string>) => Promise<string>;
      text?: string;
      showAnotherWay?: boolean;
    }
  >;

  async function runTurn(
    kind: keyof typeof TURNS,
    extraBody: Record<string, unknown> = {}
  ): Promise<{ response: Response; body: string }> {
    const headers = signIn();
    const turn: { open: typeof openLesson; text?: string; showAnotherWay?: boolean } = TURNS[kind];
    const sessionId = await turn.open(headers);
    const response = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: `lt_t157_${learnerSeq}`,
          showAnotherWay: turn.showAnotherWay,
          messages: turn.text
            ? [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: turn.text }] }]
            : [],
          ...extraBody,
        }),
      })
    );
    return { response, body: await response.text() };
  }

  async function booked(): Promise<{ status: string; tokens: number; microusd: number }> {
    const res = await dbQuery<{ status: string; tokens: number; microusd: string }>(
      `SELECT status, actual_completion_tokens AS tokens, actual_cost_microusd::text AS microusd
         FROM spend_reservations`
    );
    expect(res.rows).toHaveLength(1);
    return { ...res.rows[0], microusd: Number(res.rows[0].microusd) };
  }

  const base = (effort: string, reserved: object) => ({ model: BASE, effort, ...reserved });
  const ultra = (effort: string, reserved: object) => ({ model: ULTRA, effort, ...reserved });

  it.each([
    {
      kind: 'Lesson chat' as const,
      replies: [CHAT_REPLY],
      off: { requests: [base('none', CHAT_RESERVED)], microusd: 302 },
      on: { requests: [base('none', CHAT_RESERVED)], microusd: 302 },
      tokens: 50,
    },
    {
      kind: 'Show me another way' as const,
      replies: [DIAGRAM, DIAGRAM_INTRO],
      off: {
        requests: [base('low', BASE_WIDGET_RESERVED), base('low', BASE_WIDGET_RESERVED)],
        microusd: 783,
      },
      on: {
        requests: [ultra('low', ULTRA_WIDGET_RESERVED), ultra('low', ULTRA_WIDGET_RESERVED)],
        microusd: 1_826,
      },
      tokens: 140,
    },
    {
      kind: 'going over mistakes' as const,
      replies: [{ text: 'You missed the hook rule [1].', usage: { input: 3_000, cached: 0, output: 80 } }],
      off: { requests: [base('low', BASE_WIDGET_RESERVED)], microusd: 996 },
      on: { requests: [ultra('low', ULTRA_WIDGET_RESERVED)], microusd: 2_324 },
      tokens: 80,
    },
    {
      kind: 'extra practice' as const,
      replies: [DIAGRAM, DIAGRAM_INTRO],
      off: {
        requests: [base('low', BASE_WIDGET_RESERVED), base('low', BASE_WIDGET_RESERVED)],
        microusd: 783,
      },
      on: {
        requests: [ultra('low', ULTRA_WIDGET_RESERVED), ultra('low', ULTRA_WIDGET_RESERVED)],
        microusd: 1_826,
      },
      tokens: 140,
    },
  ])('runs $kind on its tier and effort and books its real use', async ({ kind, replies, off, on, tokens }) => {
    for (const [setting, expected] of [[undefined, off], ['1', on]] as const) {
      if (setting) process.env.TUTOR_ULTRA_ENABLED = setting;
      const seen = scriptProvider(replies);
      const { response, body } = await runTurn(kind);

      expect(response.status).toBe(200);
      expect(body).toContain('"status":"completed"');
      expect(seen).toMatchObject(expected.requests);
      const limit = kind === 'Lesson chat' ? 4_096 : 16_384;
      for (const request of seen) {
        expect(request.maxTokens).toBeGreaterThan(limit / 4);
        expect(request.maxTokens).toBeLessThanOrEqual(limit);
      }
      expect(response.headers.get('X-Introspect-Model')).toBe(expected.requests[0].model);
      expect(response.headers.get('X-Introspect-Reasoning-Effort')).toBe(expected.requests[0].effort);
      expect(await booked()).toEqual({ status: 'settled', tokens, microusd: expected.microusd });
      await dbQuery('TRUNCATE spend_reservations');
    }
  });

  it('ignores a request that asks for another tier, effort or output limit', async () => {
    const wish = {
      model: ULTRA,
      tier: 'ultra',
      turnKind: 'debrief',
      reasoningEffort: 'max',
      reasoning_effort: 'max',
      thinking: { type: 'enabled', effort: 'max' },
      max_tokens: 100_000,
    };
    for (const setting of [undefined, '1']) {
      if (setting) process.env.TUTOR_ULTRA_ENABLED = setting;
      const seen = scriptProvider([CHAT_REPLY]);
      const { response } = await runTurn('Lesson chat', wish);
      expect(response.status).toBe(200);
      expect(seen).toMatchObject([base('none', CHAT_RESERVED)]);
      expect(seen[0].maxTokens).toBeLessThanOrEqual(4_096);
      await dbQuery('TRUNCATE spend_reservations');
    }
  });

  it('moves a new view asked for in chat to the larger amount before it changes tier, effort and output limit', async () => {
    for (const [setting, widgetRequest, microusd] of [
      [undefined, base('low', BASE_WIDGET_RESERVED), 1_084],
      ['1', ultra('low', ULTRA_WIDGET_RESERVED), 2_127],
    ] as const) {
      if (setting) process.env.TUTOR_ULTRA_ENABLED = setting;
      const seen = scriptProvider([HANDOFF, DIAGRAM, DIAGRAM_INTRO]);
      const { response, body } = await runTurn('a new view asked for in chat');

      expect(body).toContain('"widgetKind":"architecture_diagram"');
      expect(seen).toMatchObject([base('none', CHAT_RESERVED), widgetRequest, widgetRequest]);
      expect(seen[0].maxTokens).toBeLessThanOrEqual(4_096);
      expect(seen[1].maxTokens).toBeGreaterThan(4_096);
      expect(response.headers.get('X-Introspect-Model')).toBe(widgetRequest.model);
      // Each request is booked at the price of its own tier.
      expect(await booked()).toEqual({ status: 'settled', tokens: 190, microusd });
      await dbQuery('TRUNCATE spend_reservations');
    }
  });

  it('answers in words, still as Lesson chat, when the larger amount is refused', async () => {
    process.env.TUTOR_ULTRA_ENABLED = '1';
    // Room for a chat turn (14,746) but not for a new view on Ultra (68,813).
    setTutorQuotaConfigOverrideForTests({ aggregateDailyCapMicrousd: 50_000 });
    const seen = scriptProvider([
      HANDOFF,
      { text: 'Think of a guard at a door [1].', usage: { input: 1_000, cached: 200, output: 50 } },
    ]);
    const { response, body } = await runTurn('a new view asked for in chat');

    expect(response.status).toBe(200);
    expect(body).toContain('Think of a guard at a door');
    expect(body).toContain('"status":"completed"');
    expect(body).not.toContain('data-a2ui');
    expect(body).not.toMatch(/show_another_way|budget|limit reached/i);
    expect(seen).toMatchObject([base('none', CHAT_RESERVED), base('none', CHAT_RESERVED)]);
    expect(await booked()).toEqual({ status: 'settled', tokens: 100, microusd: 603 });
  });

  it('records a Debrief turn that opened an activity as extra practice, and the others as Debrief turns', async () => {
    const recordedMode = async () => {
      const res = await dbQuery<{ mode: string }>(
        `SELECT mode FROM operational_telemetry WHERE provider = 'lithosai' ORDER BY id DESC LIMIT 1`
      );
      return res.rows[0]?.mode;
    };
    scriptProvider([DIAGRAM, DIAGRAM_INTRO]);
    await runTurn('extra practice');
    expect(await recordedMode()).toBe('drill');

    scriptProvider([CHAT_REPLY]);
    await runTurn('going over mistakes');
    expect(await recordedMode()).toBe('debrief');
  });

  it.each([
    ['Show me another way' as const, [{ status: 503 }], [ULTRA, ULTRA]],
    ['going over mistakes' as const, [{ status: 503 }], [ULTRA, ULTRA]],
    ['a new view asked for in chat' as const, [HANDOFF, { status: 503 }], [BASE, ULTRA]],
  ])('gives the usual outage notice when Ultra is down during %s, and never switches tier', async (kind, replies, models) => {
    process.env.TUTOR_ULTRA_ENABLED = '1';
    setTutorRetryTestOverrides({ sleep: async () => {} });
    const seen = scriptProvider(replies);
    const { response, body } = await runTurn(kind);

    expect(response.status).toBe(503);
    expect(JSON.parse(body)).toMatchObject({
      code: 'LITHOSAI_UNAVAILABLE',
      degradationMode: 'lithosai_unavailable',
      inferenceDowngraded: false,
    });
    expect(body).not.toMatch(/ultra|base|tier|effort/i);
    expect(seen.map((request) => request.model)).toEqual(models);
    // The chat request that answered before the outage is still booked, and nothing else is.
    const res = await dbQuery(
      `SELECT DISTINCT status, actual_completion_tokens AS tokens, actual_cost_microusd::int AS microusd
         FROM spend_reservations`
    );
    expect(res.rows).toMatchObject([
      kind === 'a new view asked for in chat'
        ? { status: 'settled', tokens: 50, microusd: 302 }
        : { status: 'released' },
    ]);
  });
});
