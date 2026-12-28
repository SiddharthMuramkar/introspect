import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import type { PersistedSurfaceDTO } from '@/lib/contracts';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { PATCH as surfacePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function buildSse(chunks: Array<Record<string, unknown>>): Response {
  const body =
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function makeToolCallSse(
  calls: Array<{ id: string; name: string; args: Record<string, unknown> }>
): Response {
  return buildSse([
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
            tool_calls: calls.map((c, idx) => ({
              index: idx,
              id: c.id,
              type: 'function',
              function: {
                name: c.name,
                arguments: JSON.stringify(c.args),
              },
            })),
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
      usage: { prompt_tokens: 240, completion_tokens: 90, total_tokens: 330 },
    },
  ]);
}

function makeTextSse(content: string): Response {
  return buildSse([
    {
      id: 'chatcmpl_txt',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content },
          finish_reason: null,
        },
      ],
    },
    {
      id: 'chatcmpl_txt',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 240, completion_tokens: 45, total_tokens: 285 },
    },
  ]);
}

const CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/hooks#outputs#000',
    score: null,
    chunkText:
      'PreToolUse hooks return hookSpecificOutput with hookEventName "PreToolUse" and permissionDecision "deny" to block disallowed tool calls before execution.',
    headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
    sectionKey: 'agent-sdk/hooks#outputs',
    docSlug: 'agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.5'],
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

describe('Ticket #66 — Show me another way (unified path, low effort, per-step cap, reload persistence & heuristic removal)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t66_show_another');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-t66-v1',
      namespace: 'ns-t66-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t66-v1',
      namespace: 'ns-t66-v1',
      actor: 'test',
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

  it('works via showAnotherWay button before any learner message, uses reasoning_effort=low, persists per-step extra widget without replacing the authored widget, and survives reload', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS, { namespace: 'ns-t66-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t66_button_first',
      email: 'button-first@example.com',
    });

    const openRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(openRes.status).toBe(200);
    const { sessionId, surfaces: initialSurfaces } = (await openRes.json()) as {
      sessionId: string;
      surfaces: PersistedSurfaceDTO[];
    };
    const authoredSurface = initialSurfaces.find(
      (s) => s.surfaceId === 'stage_asset_ex1_hook_lifecycle_sim'
    );
    expect(authoredSurface).toBeDefined();

    // Learner saves a note on the authored widget BEFORE pressing "Show me another way"
    const patchRes = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${authoredSurface!.surfaceId}/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          expectedRevision: 1,
          patch: { notes: 'KEEP_AUTHORED_NOTE_INTACT' },
        }),
      }),
      { params: Promise.resolve({ surfaceId: authoredSurface!.surfaceId }) }
    );
    expect(patchRes.status).toBe(200);

    const capturedPayloads: Array<{
      reasoning_effort?: string;
      tools?: Array<{ function: { name: string } }>;
      messages: Array<{ role: string; content: unknown }>;
    }> = [];

    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as (typeof capturedPayloads)[number];
        capturedPayloads.push(body);
        if (capturedPayloads.length === 1) {
          // Deliberately pass the authored surfaceId to prove server NEVER overwrites or replaces it!
          return makeToolCallSse([
            {
              id: 'call_alt_diag',
              name: 'open_architecture_diagram',
              args: {
                surfaceId: 'asset_ex1_hook_lifecycle_sim',
                title: 'Hook Gate Flow',
                layout: 'dag_tb',
                nodes: [
                  { id: 'agent', label: 'Agent', role: 'agent' },
                  { id: 'hook', label: 'PreToolUse Hook', role: 'hook' },
                  { id: 'tool', label: 'process_refund', role: 'tool' },
                ],
                edges: [
                  { from: 'agent', to: 'hook', label: 'check args', kind: 'data' },
                  { from: 'hook', to: 'tool', label: 'allow / deny', kind: 'deny' },
                ],
                citations: [1],
              },
            },
          ]);
        }
        return makeTextSse(
          'Here is the same refund check as a flow diagram [1]. Follow the arrow from the agent to the PreToolUse hook to see where over-limit refunds stop.'
        );
      },
    });

    // Press "Show me another way" BEFORE sending any chat message (messages: [])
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
          logicalTurnId: 'lt_t66_btn_before_chat',
          showAnotherWay: true,
          messages: [],
        }),
      })
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('X-Introspect-Reasoning-Effort')).toBe('low');
    const sse = await res.text();
    expect(sse).toContain('"type":"data-a2ui"');
    expect(sse).toContain('"widgetKind":"architecture_diagram"');
    expect(sse).toContain('Here is the same refund check as a flow diagram');

    // Verify reasoning_effort: "low" sent on every step, and prompt named the authored widget kind
    expect(capturedPayloads).toHaveLength(2);
    expect(capturedPayloads[0].reasoning_effort).toBe('low');
    expect(capturedPayloads[1].reasoning_effort).toBe('low');
    const step0Tools = (capturedPayloads[0].tools ?? []).map((t) => t.function.name);
    expect(step0Tools).toEqual(
      expect.arrayContaining([
        'open_architecture_diagram',
        'open_config_inspector',
        'open_scenario_walkthrough',
        'open_concept_check',
      ])
    );
    // Step 1 does not list another_way_simulators (and already shows hook_lifecycle) (#167)
    expect(step0Tools).not.toContain('open_simulation_lab');
    expect(step0Tools).not.toContain('open_lesson_widget');
    expect(step0Tools).not.toContain('advance_beat');
    expect(capturedPayloads[1].tools ?? []).toHaveLength(0);

    const step0Prompt = JSON.stringify(capturedPayloads[0].messages);
    expect(step0Prompt).toContain('simulation_lab');

    // Reload session: authored widget & its learner notes are 100% intact, AND extra widget persists with beatIndex=0!
    const reloadedRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?sessionId=${encodeURIComponent(sessionId)}`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(reloadedRes.status).toBe(200);
    const reloaded = (await reloadedRes.json()) as { surfaces: PersistedSurfaceDTO[] };
    expect(reloaded.surfaces).toHaveLength(2);

    const keptAuthored = reloaded.surfaces.find(
      (s) => s.surfaceId === 'stage_asset_ex1_hook_lifecycle_sim'
    );
    expect(keptAuthored?.widgetKind).toBe('simulation_lab');
    expect(keptAuthored?.revision).toBe(2);
    expect(keptAuthored?.state?.notes).toBe('KEEP_AUTHORED_NOTE_INTACT');

    const extraSurface = reloaded.surfaces.find(
      (s) => s.surfaceId !== 'stage_asset_ex1_hook_lifecycle_sim'
    );
    expect(extraSurface).toBeDefined();
    expect(extraSurface?.widgetKind).toBe('architecture_diagram');
    expect(extraSurface?.assetId).toBeUndefined();
    expect(extraSurface?.beatIndex).toBe(0);
    expect(extraSurface?.beatId).toBeTruthy();
  });

  it('routes typed requests like "draw this for me" and "open the config inspector again" through the same show_another_way path at low effort while keeping normal chat at none', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS, { namespace: 'ns-t66-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t66_typed_unified',
      email: 'typed-unified@example.com',
    });

    const openRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await openRes.json()) as { sessionId: string };

    // 1. Normal Lesson question -> stays reasoning_effort: "none", NO open_* tools exposed!
    const normalPayloads: Array<{
      reasoning_effort?: string;
      tools?: Array<{ function: { name: string } }>;
    }> = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        normalPayloads.push(JSON.parse(String(init?.body ?? '{}')));
        return makeTextSse('PreToolUse checks arguments before the refund runs [1].');
      },
    });

    const normalRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_t66_normal_q',
          messages: [
            { id: 'u_norm', role: 'user', parts: [{ type: 'text', text: 'What does PreToolUse do?' }] },
          ],
        }),
      })
    );
    expect(normalRes.status).toBe(200);
    expect(normalRes.headers.get('X-Introspect-Reasoning-Effort')).toBe('none');
    await normalRes.text();
    expect(normalPayloads).toHaveLength(1);
    expect(normalPayloads[0].reasoning_effort).toBe('none');
    expect((normalPayloads[0].tools ?? []).map((t) => t.function.name).sort()).toEqual([
      'patch_widget',
      'search_docs',
      'show_another_way',
    ]);

    // 2. Typed request "draw this for me" -> step 0 (none) calls show_another_way -> step 1 (low) builds diagram!
    const drawPayloads: Array<{
      reasoning_effort?: string;
      tools?: Array<{ function: { name: string } }>;
    }> = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        drawPayloads.push(JSON.parse(String(init?.body ?? '{}')));
        if (drawPayloads.length === 1) {
          return makeToolCallSse([
            {
              id: 'call_handoff_draw',
              name: 'show_another_way',
              args: { preferredWidgetKind: 'architecture_diagram', learnerGoal: 'draw this for me' },
            },
          ]);
        }
        if (drawPayloads.length === 2) {
          return makeToolCallSse([
            {
              id: 'call_draw_arch',
              name: 'open_architecture_diagram',
              args: {
                title: 'Refund Approval Flow',
                layout: 'dag_tb',
                nodes: [
                  { id: 'u', label: 'Customer', role: 'user' },
                  { id: 'h', label: 'PreToolUse Gate', role: 'hook' },
                ],
                edges: [{ from: 'u', to: 'h', label: 'refund request', kind: 'data' }],
                citations: [1],
              },
            },
          ]);
        }
        return makeTextSse('Here is a flow view of the refund gate [1]. Click each box to inspect how it blocks large payouts.');
      },
    });

    const drawRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_t66_typed_draw',
          messages: [
            { id: 'u_draw', role: 'user', parts: [{ type: 'text', text: 'draw this for me' }] },
          ],
        }),
      })
    );
    expect(drawRes.status).toBe(200);
    expect(drawRes.headers.get('X-Introspect-Reasoning-Effort')).toBe('low');
    const drawSse = await drawRes.text();
    expect(drawSse).toContain('"widgetKind":"architecture_diagram"');
    expect(drawSse).not.toContain('"toolName":"show_another_way"');
    expect(drawPayloads[0].reasoning_effort).toBe('none');
    expect(drawPayloads[1].reasoning_effort).toBe('low');
    expect((drawPayloads[1].tools ?? []).map((t) => t.function.name)).toContain(
      'open_architecture_diagram'
    );

    // 3. Typed request "open the config inspector again" -> NEVER refused because of "again"!
    const againPayloads: Array<{
      reasoning_effort?: string;
      tools?: Array<{ function: { name: string } }>;
    }> = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        againPayloads.push(JSON.parse(String(init?.body ?? '{}')));
        if (againPayloads.length === 1) {
          return makeToolCallSse([
            {
              id: 'call_handoff_again',
              name: 'show_another_way',
              args: {
                preferredWidgetKind: 'config_inspector',
                learnerGoal: 'open the config inspector again',
              },
            },
          ]);
        }
        if (againPayloads.length === 2) {
          return makeToolCallSse([
            {
              id: 'call_open_cfg_again',
              name: 'open_config_inspector',
              args: {
                title: 'Hook Rules Config',
                configFormat: 'hooks_json',
                tabs: [
                  {
                    id: 'hooks',
                    label: 'hooks.json',
                    fileKind: 'hooks_json',
                    language: 'json',
                    content: '{"hooks":{"PreToolUse":[]}}',
                  },
                ],
                citations: [1],
              },
            },
          ]);
        }
        return makeTextSse('I opened a fresh hooks config editor below [1]. Check how PreToolUse matches the refund tool.');
      },
    });

    const againRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_t66_typed_again',
          messages: [
            {
              id: 'u_again',
              role: 'user',
              parts: [{ type: 'text', text: 'open the config inspector again' }],
            },
          ],
        }),
      })
    );
    expect(againRes.status).toBe(200);
    expect(againRes.headers.get('X-Introspect-Reasoning-Effort')).toBe('low');
    const againSse = await againRes.text();
    expect(againSse).toContain('"widgetKind":"config_inspector"');
    expect(againPayloads[1].reasoning_effort).toBe('low');
    expect((againPayloads[1].tools ?? []).map((t) => t.function.name)).toContain(
      'open_config_inspector'
    );
  });

  it('caps extra widgets at 2 per step (explaining in words on the 3rd request) while allowing extra widgets on another step', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS, { namespace: 'ns-t66-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t66_cap_per_step',
      email: 'cap-step@example.com',
    });

    const openRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await openRes.json()) as { sessionId: string };

    // Extra widget #1 on Step 1 (beatIndex = 0)
    let turn1Step = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        turn1Step++ === 0
          ? makeToolCallSse([
              {
                id: 'c_ex1',
                name: 'open_architecture_diagram',
                args: {
                  title: 'Extra 1: Diagram',
                  layout: 'dag_tb',
                  nodes: [
                    { id: 'a', label: 'Agent', role: 'agent' },
                    { id: 'h', label: 'Hook', role: 'hook' },
                  ],
                  edges: [{ from: 'a', to: 'h', label: 'check', kind: 'data' }],
                },
              },
            ])
          : makeTextSse('Here is a diagram of the gate [1].'),
    });

    const r1 = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_cap_1',
          showAnotherWay: true,
          messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(r1.status).toBe(200);
    expect(await r1.text()).toContain('"type":"data-a2ui"');

    // Extra widget #2 on Step 1 (even if model tries TWO parallel open_* calls, DB atomically caps at 2 total!)
    let turn2Step = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        turn2Step++ === 0
          ? makeToolCallSse([
              {
                id: 'c_ex2a',
                name: 'open_config_inspector',
                args: {
                  title: 'Extra 2: Config',
                  configFormat: 'hooks_json',
                  tabs: [
                    {
                      id: 'hooks',
                      label: 'hooks.json',
                      fileKind: 'hooks_json',
                      language: 'json',
                      content: '{"hooks":{"PreToolUse":[]}}',
                    },
                  ],
                },
              },
              {
                id: 'c_ex2b_over_cap',
                name: 'open_concept_check',
                args: {
                  checkId: 'chk_over_cap',
                  prompt: 'Which hook blocks refunds before payout?',
                  options: [
                    { id: 'a', label: 'PreToolUse' },
                    { id: 'b', label: 'PostToolUse' },
                  ],
                  answerKey: 'a',
                  rationale: 'PreToolUse runs before execution.',
                  citationIndices: [1],
                },
              },
            ])
          : makeTextSse('Here is the hooks file view [1].'),
    });

    const r2 = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_cap_2',
          showAnotherWay: true,
          messages: [{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(r2.status).toBe(200);
    await r2.text();

    // Verify strictly 2 extra widgets on beat_index = 0
    const step0ExtraCount = await dbQuery<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM surfaces WHERE session_id = $1 AND asset_id IS NULL AND beat_index = 0`,
      [sessionId]
    );
    expect(step0ExtraCount.rows[0].cnt).toBe(2);

    // 3rd press of "Show me another way" on Step 1 -> NO open_* tools offered, explains in words!
    const capPayloads: Array<{
      tools?: Array<{ function: { name: string } }>;
      messages: Array<{ role: string; content: unknown }>;
    }> = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        capPayloads.push(JSON.parse(String(init?.body ?? '{}')));
        return makeTextSse(
          'Think of PreToolUse like a bank teller checking your ID before handing over cash [1]. Even if a customer asks nicely, the check always runs first.'
        );
      },
    });

    const r3 = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_cap_3_words_only',
          showAnotherWay: true,
          messages: [{ id: 'u3', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(r3.status).toBe(200);
    const sse3 = await r3.text();
    expect(sse3).not.toContain('"type":"data-a2ui"');
    expect(sse3).toContain('bank teller checking your ID');
    const capTools = (capPayloads[0].tools ?? []).map((t) => t.function.name);
    expect(capTools).not.toContain('open_architecture_diagram');
    expect(capTools).not.toContain('open_simulation_lab');
    expect(capTools).not.toContain('open_config_inspector');
    expect(capTools).not.toContain('open_scenario_walkthrough');
    expect(capTools).not.toContain('open_concept_check');

    // Move to Step 2 (beatIndex = 1) -> Step 2 STILL allows extra widgets of its own!
    const step2Nav = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          action: 'go_to_beat',
          beatIndex: 1,
        }),
      })
    );
    expect(step2Nav.status).toBe(200);

    let step2Turn = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        step2Turn++ === 0
          ? makeToolCallSse([
              {
                id: 'c_step2_ex1',
                name: 'open_architecture_diagram',
                args: {
                  title: 'Step 2 Diagram',
                  layout: 'dag_tb',
                  nodes: [
                    { id: 't', label: 'MCP Tool', role: 'tool' },
                    { id: 'p', label: 'PostToolUse', role: 'hook' },
                  ],
                  edges: [{ from: 't', to: 'p', label: 'normalize output', kind: 'normalize' }],
                },
              },
            ])
          : makeTextSse('Here is how PostToolUse cleans the raw response before Claude reads it [1].'),
    });

    const rStep2 = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_cap_step2_1',
          showAnotherWay: true,
          messages: [{ id: 'u4', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(rStep2.status).toBe(200);
    expect(await rStep2.text()).toContain('"type":"data-a2ui"');

    const step1ExtraCount = await dbQuery<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM surfaces WHERE session_id = $1 AND asset_id IS NULL AND beat_index = 1`,
      [sessionId]
    );
    expect(step1ExtraCount.rows[0].cnt).toBe(1);
  });

  it('delivers a plain explanation without breaking existing surfaces when a widget fails to build', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS, { namespace: 'ns-t66-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t66_fallback_plain',
      email: 'fallback-plain@example.com',
    });

    const openRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await openRes.json()) as { sessionId: string };

    let step = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        step += 1;
        if (step <= 2) {
          // Both attempts fail validation (edge references unknown node)
          return makeToolCallSse([
            {
              id: `bad_diag_${step}`,
              name: 'open_architecture_diagram',
              args: {
                title: 'Broken Diagram',
                layout: 'dag_tb',
                nodes: [
                  { id: 'a', label: 'Agent', role: 'agent' },
                  { id: 'h', label: 'Hook', role: 'hook' },
                ],
                edges: [{ from: 'a', to: 'nonexistent', label: 'oops', kind: 'deny' }],
              },
            },
          ]);
        }
        // Even if the model returned empty prose on the final step, learner MUST still receive a plain explanation!
        return makeTextSse('');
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
          logicalTurnId: 'lt_t66_fail_plain',
          showAnotherWay: true,
          messages: [{ id: 'u_fail', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );

    expect(res.status).toBe(200);
    const sse = await res.text();
    expect(sse).not.toContain('"type":"data-a2ui"');
    expect(sse).toContain('"type":"text-delta"');
    expect(sse).toContain('"status":"completed"');

    // Only the authored widget exists — zero broken extra surfaces!
    const surfacesRes = await dbQuery<{ surface_id: string }>(
      `SELECT surface_id FROM surfaces WHERE session_id = $1`,
      [sessionId]
    );
    expect(surfacesRes.rows.map((r) => r.surface_id)).toEqual([
      'stage_asset_ex1_hook_lifecycle_sim',
    ]);
  });

  it('removes brittle wording-guessing and topic-refusal heuristics from tutor-turn-engine.ts', async () => {
    const engineSource = await fs.readFile(
      path.resolve(process.cwd(), 'src/lib/ai/tutor-turn-engine.ts'),
      'utf8'
    );
    expect(engineSource).not.toContain('WIDGET_TOPIC_FILLER');
    expect(engineSource).not.toContain('pinnedEvidenceMatchesWidgetTopic');
    expect(engineSource).not.toContain('widgetIntentForTurn');
    expect(engineSource).not.toContain('AFFIRMATIVE_WIDGET_REQUEST');
    expect(engineSource).not.toContain('NEGATED_WIDGET_REQUEST');
    expect(engineSource).not.toContain('NAMED_WIDGET_TARGETS');
    expect(engineSource).not.toContain('isPureLookupOrScopeIntent');
  });
});
