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
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { createMilestone1WithSimulators } from '../e2e/helpers/milestone1-simulators';
import { loadContentRelease } from '@/lib/content/loader';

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

const VALID_DIAGRAM_ARGS = {
  title: 'Hospital badge gate before records',
  layout: 'dag_tb',
  nodes: [
    { id: 'u', label: 'Nurse request', role: 'user' },
    { id: 'h', label: 'PreToolUse identity gate', role: 'hook' },
    { id: 't', label: 'chart_lookup', role: 'tool' },
    { id: 'done', label: 'Verified chart reply', role: 'user' },
  ],
  edges: [
    { id: 'e1', from: 'u', to: 'h', label: 'Nurse sends patient id', kind: 'data' },
    { id: 'e2', from: 'h', to: 't', label: 'Hook allows verified lookup', kind: 'allow' },
    { id: 'e3', from: 't', to: 'done', label: 'Tool sends patient chart', kind: 'data' },
  ],
};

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

describe('Ticket #167 — Show me another way engine checks, simulators, walkthrough secrets, intros & wrong first try', () => {
  let db: IsolatedTestDatabase;
  let releaseId: string;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t167_another_way');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    await closeDbPools();
    await runMigrations({ connectionString: db.connectionString });

    releaseId = 'rel-t167-v1';
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId,
      namespace: 'ns-t167-v1',
      actor: 't167-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId,
      namespace: 'ns-t167-v1',
      actor: 't167-test',
      databaseUrl: db.connectionString,
    });
  }, 60_000);

  afterEach(async () => {
    resetAllTestAdapters();
    // Restore original Milestone 1 blueprint in DB between tests
    const rawLesson = await dbQuery<{ blueprint_json: Record<string, unknown> }>(
      `SELECT blueprint_json FROM lessons WHERE content_release_id = $1 AND lesson_id = 'topic-1-3-lesson-3'`,
      [releaseId]
    );
    const bp = structuredClone(rawLesson.rows[0].blueprint_json);
    const beats = (bp.teaching_beats as Array<Record<string, unknown>>) ?? [];
    for (const beat of beats) {
      delete beat.another_way_simulators;
    }
    await dbQuery(
      `UPDATE lessons SET blueprint_json = $1::jsonb WHERE content_release_id = $2 AND lesson_id = 'topic-1-3-lesson-3'`,
      [JSON.stringify(bp), releaseId]
    );
    await closeDbPools();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    if (prevEnv.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    if (prevEnv.DATABASE_URL_UNPOOLED === undefined) delete process.env.DATABASE_URL_UNPOOLED;
    else process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    if (prevEnv.APP_ORIGIN === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  async function startSession(learnerId: string) {
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS, { namespace: 'ns-t167-v1' }));
    const token = mintTestSessionToken({
      workosUserId: `wos_${learnerId}`,
      email: `${learnerId}@example.com`,
    });
    const headers = {
      'Content-Type': 'application/json',
      Origin: APP_ORIGIN,
      Cookie: cookieHeader(token),
    };
    const res = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, { headers })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      sessionId: string;
      surfaces: Array<{ surfaceId: string; widgetKind: string; state: Record<string, unknown> }>;
    };
    return { token, headers, sessionId: body.sessionId, surfaces: body.surfaces };
  }

  async function setBeatSimulators(beatId: string, simulators: string[]) {
    const rawLesson = await dbQuery<{ blueprint_json: Record<string, unknown> }>(
      `SELECT blueprint_json FROM lessons WHERE content_release_id = $1 AND lesson_id = 'topic-1-3-lesson-3'`,
      [releaseId]
    );
    const bp = structuredClone(rawLesson.rows[0].blueprint_json);
    const beats = bp.teaching_beats as Array<Record<string, unknown>>;
    const target = beats.find((b) => b.beat_id === beatId);
    if (!target) throw new Error(`Beat ${beatId} not found`);
    target.another_way_simulators = simulators;
    await dbQuery(
      `UPDATE lessons SET blueprint_json = $1::jsonb WHERE content_release_id = $2 AND lesson_id = 'topic-1-3-lesson-3'`,
      [JSON.stringify(bp), releaseId]
    );
    await closeDbPools();
  }

  it('offers open_simulation_lab ONLY on Steps listing it in another_way_simulators, opens with its own Lesson title/case, and redirects simulator requests on unlisted Steps', async () => {
    const { headers, sessionId } = await startSession('learner_167_sim');

    // 1. On Step 1 (no another_way_simulators), learner asks for a simulator -> show_another_way hands off,
    //    open_simulation_lab is NOT offered, directive redirects to another kind, and diagram opens.
    const offeredOnUnlisted: string[][] = [];
    let unlistedStep = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          tools?: Array<{ function: { name: string } }>;
        };
        offeredOnUnlisted.push((body.tools ?? []).map((t) => t.function.name));
        unlistedStep += 1;
        if (unlistedStep === 1) {
          return makeToolCallSse([
            { id: 'c_saw_sim', name: 'show_another_way', args: { preferredWidgetKind: 'simulation_lab' } },
          ]);
        }
        if (unlistedStep === 2) {
          return makeToolCallSse([
            { id: 'c_diag_alt', name: 'open_architecture_diagram', args: VALID_DIAGRAM_ARGS },
          ]);
        }
        return makeTextSse(
          'Follow the arrows from Nurse request to Verified chart reply, and click **Ask about this** on any box.'
        );
      },
    });

    const unlistedRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_unlisted_sim',
          messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Open a simulator for this step' }] }],
        }),
      })
    );
    expect(unlistedRes.status).toBe(200);
    const unlistedSse = await unlistedRes.text();
    expect(unlistedSse).toContain('"status":"completed"');
    expect(offeredOnUnlisted[1]).not.toContain('open_simulation_lab');
    expect(offeredOnUnlisted[1]).toContain('open_architecture_diagram');

    // 2. Move to Step 3 (beat_3_pre_tool_denial, authored ConceptCheck) and allow hook_lifecycle in another_way_simulators.
    await setBeatSimulators('beat_3_pre_tool_denial', ['hook_lifecycle']);
    const navRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ sessionId, action: 'go_to_beat', beatIndex: 2 }),
      })
    );
    expect(navRes.status).toBe(200);

    const offeredOnListed: string[][] = [];
    let listedStep = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          tools?: Array<{ function: { name: string } }>;
        };
        offeredOnListed.push((body.tools ?? []).map((t) => t.function.name));
        listedStep += 1;
        if (listedStep === 1) {
          return makeToolCallSse([
            {
              id: 'c_sim_ok',
              name: 'open_simulation_lab',
              args: {
                archetype: 'hook_lifecycle',
                // Deliberately bogus model title & summary — MUST be ignored in favor of the Lesson's own asset!
                title: 'Bogus Invoice Total Simulator',
                scenarioSummary: 'Completely wrong invoice case invented by the model.',
              },
            },
          ]);
        }
        return makeTextSse(
          'Set the refund limit to 500, pick **Deny and escalate**, and click **Check rules**.'
        );
      },
    });

    const listedRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_listed_sim',
          showAnotherWay: true,
          beatId: 'beat_3_pre_tool_denial',
          beatIndex: 2,
          messages: [{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(listedRes.status).toBe(200);
    const listedSse = await listedRes.text();
    expect(listedSse).toContain('"status":"completed"');
    expect(offeredOnListed[0]).toContain('open_simulation_lab');
    // Must open with its own Lesson's title & case in data-a2ui and DB, NOT the bogus model title/case!
    const a2uiLines = listedSse
      .split('\n')
      .filter((line) => line.includes('"type":"data-a2ui"'));
    expect(a2uiLines.length).toBeGreaterThanOrEqual(1);
    expect(a2uiLines.join('\n')).not.toContain('Bogus Invoice Total Simulator');
    expect(a2uiLines.join('\n')).not.toContain('Completely wrong invoice case');
    expect(a2uiLines.join('\n')).toContain('Maya Chen');
    const simSurface = await dbQuery<{ title: string; public_snapshot_json: Record<string, unknown> }>(
      `SELECT title, public_snapshot_json FROM surfaces WHERE session_id = $1 AND asset_id IS NULL AND widget_kind = 'simulation_lab'`,
      [sessionId]
    );
    expect(simSurface.rows).toHaveLength(1);
    expect(simSurface.rows[0].title).not.toContain('Bogus Invoice');
    const serializedSim = JSON.stringify(simSurface.rows[0].public_snapshot_json);
    expect(serializedSim).toContain('Maya Chen');
    expect(serializedSim).not.toContain('Completely wrong invoice case');
  });

  it('refuses walkthrough with missing risk tag or riskier right choice, strips rightChoiceId from browser/DB, and falls back to words with no view promise after 2 failures', async () => {
    const { headers, sessionId } = await startSession('learner_167_wt');

    // Part A: Try 1 gives right choice higher risk than wrong choice -> refused; Try 2 fixes tags -> opens, zero rightChoiceId leak!
    let stepA = 0;
    const toolErrorsSeen: string[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown }>;
        };
        for (const msg of body.messages) {
          if (msg.role === 'tool') toolErrorsSeen.push(JSON.stringify(msg.content));
        }
        stepA += 1;
        if (stepA === 1) {
          return makeToolCallSse([
            {
              id: 'c_wt_bad',
              name: 'open_scenario_walkthrough',
              args: {
                title: 'Warehouse dispatch check',
                stages: [
                  {
                    stageId: 'd1',
                    prompt: 'A warehouse bot wants to ship a restricted pallet without badge verification. What should happen?',
                    rightChoiceId: 'block_in_hook_secret',
                    choices: [
                      {
                        choiceId: 'block_in_hook_secret',
                        label: 'Block in PreToolUse hook until badge verified',
                        riskLevel: 'medium', // BUG: riskier than wrong choice!
                        consequenceMarkdown: 'Shipment waits until badge verification passes.',
                        nextStageId: null,
                      },
                      {
                        choiceId: 'prompt_reminder',
                        label: 'Ask the model in the prompt to check badges',
                        riskLevel: 'low',
                        consequenceMarkdown: 'Prompt wording can be skipped and ships unverified goods.',
                        nextStageId: null,
                      },
                    ],
                  },
                ],
              },
            },
          ]);
        }
        if (stepA === 2) {
          return makeToolCallSse([
            {
              id: 'c_wt_good',
              name: 'open_scenario_walkthrough',
              args: {
                title: 'Warehouse dispatch check',
                stages: [
                  {
                    stageId: 'd1',
                    prompt: 'A warehouse bot wants to ship a restricted pallet without badge verification. What should happen?',
                    rightChoiceId: 'block_in_hook_secret',
                    choices: [
                      {
                        choiceId: 'block_in_hook_secret',
                        label: 'Block in PreToolUse hook until badge verified',
                        riskLevel: 'low',
                        consequenceMarkdown: 'Shipment waits until badge verification passes.',
                        nextStageId: null,
                      },
                      {
                        choiceId: 'prompt_reminder',
                        label: 'Ask the model in the prompt to check badges',
                        riskLevel: 'high',
                        consequenceMarkdown: 'Prompt wording can be skipped and ships unverified goods.',
                        nextStageId: null,
                      },
                    ],
                  },
                ],
              },
            },
          ]);
        }
        return makeTextSse('Pick what the warehouse agent should do, then click **Choose**.');
      },
    });

    const resA = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_wt_retry',
          showAnotherWay: true,
          messages: [{ id: 'u_wt1', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(resA.status).toBe(200);
    const sseA = await resA.text();
    expect(sseA).toContain('"status":"completed"');
    expect(toolErrorsSeen.join('\n')).toMatch(/higher risk tag/i);
    // Browser stream MUST NOT contain rightChoiceId anywhere!
    expect(sseA).not.toContain('rightChoiceId');
    expect(sseA).not.toContain('right_choice_id');

    const replayRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, { headers })
    );
    const replayText = await replayRes.text();
    expect(replayText).not.toContain('rightChoiceId');

    const persistedRows = await dbQuery<{
      state_json: unknown;
      public_snapshot_json: unknown;
    }>(
      `SELECT state_json, public_snapshot_json FROM surfaces WHERE session_id = $1 AND widget_kind = 'scenario_walkthrough'`,
      [sessionId]
    );
    expect(persistedRows.rows).toHaveLength(1);
    expect(JSON.stringify(persistedRows.rows[0])).not.toContain('rightChoiceId');

    const msgRows = await dbQuery<{ message_text: string }>(
      `SELECT message_text FROM messages WHERE session_id = $1`,
      [sessionId]
    );
    expect(msgRows.rows.map((r) => r.message_text).join('\n')).not.toContain('rightChoiceId');

    // Part B: 2 consecutive failures across DIFFERENT widget kinds -> strictly 1 retry, then words-only with NO view promise!
    let stepB = 0;
    const toolsOfferedInPartB: string[][] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          tools?: Array<{ function: { name: string } }>;
        };
        toolsOfferedInPartB.push((body.tools ?? []).map((t) => t.function.name));
        stepB += 1;
        if (stepB === 1) {
          // Fail 1: walkthrough missing riskLevel
          return makeToolCallSse([
            {
              id: 'c_fail_1',
              name: 'open_scenario_walkthrough',
              args: {
                title: 'Missing risk tags',
                stages: [
                  {
                    stageId: 's1',
                    prompt: 'Pick one option for verification.',
                    rightChoiceId: 'gate_call',
                    choices: [
                      { choiceId: 'gate_call', label: 'Require gate check', consequenceMarkdown: 'Blocked safely.', nextStageId: null },
                      { choiceId: 'skip_gate', label: 'Skip gate check', consequenceMarkdown: 'Unsafe access.', nextStageId: null },
                    ],
                  },
                ],
              },
            },
          ]);
        }
        if (stepB === 2) {
          // Fail 2 (different kind!): diagram tags settings.json as human ("Reviewer")
          return makeToolCallSse([
            {
              id: 'c_fail_2',
              name: 'open_architecture_diagram',
              args: {
                title: 'Wrong box tag',
                layout: 'dag_tb',
                nodes: [
                  { id: 'u', label: 'Caller', role: 'user' },
                  { id: 'f', label: 'settings.json', role: 'human' },
                ],
                edges: [{ id: 'e1', from: 'u', to: 'f', label: 'Caller sends file', kind: 'data' }],
              },
            },
          ]);
        }
        // Step 3: model tries to falsely promise a view -> guard MUST replace with safe words-only fallback!
        return makeTextSse('I opened a new diagram below so you can follow the flow.');
      },
    });

    const resB = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_two_fails',
          showAnotherWay: true,
          messages: [{ id: 'u_wt2', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(resB.status).toBe(200);
    const sseB = await resB.text();
    expect(sseB).toContain('"status":"completed"');
    expect(sseB).toContain('data-widget-fallback');
    expect(toolsOfferedInPartB[2]).toEqual([]); // Tools closed after 2 failures!
    expect(sseB).not.toContain('I opened a new diagram below'); // False view promise stripped/replaced!
    expect(sseB).toContain('Here is the same idea in plain words');
    // Still only the 1 extra surface from Part A (Part B saved 0 surfaces)
    const countAfterB = await dbQuery<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM surfaces WHERE session_id = $1 AND asset_id IS NULL`,
      [sessionId]
    );
    expect(Number(countAfterB.rows[0].cnt)).toBe(1);
  });

  it('checks tutorAnnotation and introduction against the finished view and passes wrong first try without leaking the open Quick check answer', async () => {
    const { headers, sessionId } = await startSession('learner_167_intro');

    // Navigate to Step 3 (beat_3_pre_tool_denial -> authored ConceptCheck asset_ex1_hooks_concept_check)
    const navRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ sessionId, action: 'go_to_beat', beatIndex: 2 }),
      })
    );
    expect(navRes.status).toBe(200);

    // Fetch session to get the authored ConceptCheck options & find a wrong option
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, { headers })
    );
    const sessBody = (await sessRes.json()) as {
      surfaces: Array<{
        surfaceId: string;
        widgetKind: string;
        state: { options?: Array<{ id: string; label: string }> };
      }>;
    };
    const stepCheck = sessBody.surfaces.find(
      (s) => s.surfaceId === 'inline_asset_ex1_hooks_concept_check'
    );
    expect(stepCheck).toBeDefined();
    const wrongOption = stepCheck!.state.options!.find((o) =>
      /PostToolUse|system prompt/i.test(o.label)
    )!;
    const rightOption = stepCheck!.state.options!.find((o) =>
      /PreToolUse/i.test(o.label) && /deny/i.test(o.label)
    )!;
    expect(wrongOption).toBeDefined();
    expect(rightOption).toBeDefined();

    // Submit wrong first try on Step 3's Quick check!
    const rpcRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          surfaceId: stepCheck!.surfaceId,
          submissionId: 'sub_167_first_wrong',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: wrongOption.id },
        }),
      })
    );
    expect(rpcRes.status).toBe(200);

    // Now press "Show me another way":
    // - Step 1: check directive contains the wrong first try; model sends bad tutorAnnotation ("Click Run event") -> refused!
    // - Step 2: model retries with clean tutorAnnotation -> succeeds!
    // - Step 3: closing note contains real controls ("Ask about this"); model writes an intro leaking the open Quick check answer -> replaced by safe plainIntroduction!
    const capturedPrompts: string[] = [];
    let stepC = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        capturedPrompts.push(String(init?.body ?? ''));
        stepC += 1;
        if (stepC === 1) {
          return makeToolCallSse([
            {
              id: 'c_bad_note',
              name: 'open_architecture_diagram',
              args: {
                ...VALID_DIAGRAM_ARGS,
                tutorAnnotation: 'Click Run event below to watch the cap fail.',
              },
            },
          ]);
        }
        if (stepC === 2) {
          return makeToolCallSse([
            {
              id: 'c_good_note',
              name: 'open_architecture_diagram',
              args: {
                ...VALID_DIAGRAM_ARGS,
                tutorAnnotation: 'Trace how the hook checks the caller before the tool runs.',
              },
            },
          ]);
        }
        // Intro leaks ONLY the open Quick check's right answer (with valid diagram controls!)
        // -> proves loadOpenQuestionsOnCurrentStep parsed Postgres TEXT JSON & caught the answer leak!
        return makeTextSse(
          `Follow the arrows and press any box — notice that ${rightOption.label}.`
        );
      },
    });

    const resC = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_wrong_first_try',
          showAnotherWay: true,
          beatId: 'beat_3_pre_tool_denial',
          beatIndex: 2,
          messages: [{ id: 'u_wf1', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(resC.status).toBe(200);
    const sseC = await resC.text();
    expect(sseC).toContain('"status":"completed"');
    // Prompt 1 carried the wrong first try mistake AND the actual Quick check stem from public_snapshot_json!
    expect(capturedPrompts[0]).toContain(wrongOption.label.slice(0, 24));
    expect(capturedPrompts[0]).toMatch(/wrong first try/i);
    expect(capturedPrompts[0]).toMatch(/- Question: .+/);
    // Prompt 3 carried finished-view real controls!
    const prompt3Msgs = (
      JSON.parse(capturedPrompts[2]) as { messages: Array<{ content?: unknown }> }
    ).messages
      .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')))
      .join('\n');
    expect(prompt3Msgs).toContain('Title: Hospital badge gate before records');
    expect(prompt3Msgs).toContain('"Ask about this"');
    // Leaky intro NEVER reached the browser; safe plainIntroduction did!
    expect(sseC).not.toContain(rightOption.label.slice(0, 28));
    expect(sseC).toContain('Follow the arrows, and press any box to read what it does.');

    // Moving back to Step 1 (no Quick check on Step 1) must NOT bleed Step 3's wrong first try into [SHOW_ANOTHER_WAY]!
    const navBack = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ sessionId, action: 'go_to_beat', beatIndex: 0 }),
      })
    );
    expect(navBack.status).toBe(200);

    let step1Prompt = '';
    let step1Calls = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        step1Calls += 1;
        if (step1Calls === 1) {
          step1Prompt = String(init?.body ?? '');
          return makeToolCallSse([
            { id: 'c_step1_diag', name: 'open_architecture_diagram', args: VALID_DIAGRAM_ARGS },
          ]);
        }
        return makeTextSse('Follow the arrows from Nurse request to Verified chart reply.');
      },
    });
    const resStep1 = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_no_bleed_step1',
          showAnotherWay: true,
          beatId: 'beat_1_identity_gate',
          beatIndex: 0,
          messages: [{ id: 'u_wf2', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(resStep1.status).toBe(200);
    await resStep1.text();
    expect(step1Prompt).toContain('[SHOW_ANOTHER_WAY]');
    expect(step1Prompt).not.toMatch(/wrong first try/i);
  });

  it('never leaks raw DSML or raw widget JSON as prose (view-d2-06 / view-d5-01 guard) and enforces 3rd-press words-only with earlier cases', async () => {
    const { headers, sessionId } = await startSession('learner_167_prose');

    // 1. Raw DSML + raw widget JSON emitted as prose -> stripped completely, replaced with safe words!
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        makeTextSse(
          '```json\n{"title":"Leaked","stages":[{"stageId":"s1","prompt":"Pick","choices":[{"choiceId":"a","label":"A","consequenceMarkdown":"Bad"}]}]}\n```\n<｜DSML｜function_calls><｜DSML｜invoke name="open_scenario_walkthrough"></｜DSML｜invoke></｜DSML｜function_calls>'
        ),
    });

    const rawRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_raw_leak',
          showAnotherWay: true,
          messages: [{ id: 'u_raw1', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(rawRes.status).toBe(200);
    const rawSse = await rawRes.text();
    expect(rawSse).not.toContain('DSML');
    expect(rawSse).not.toContain('consequenceMarkdown');
    expect(rawSse).toContain('Here is the same idea in plain words');

    // 2. Open 2 valid views on Step 1, then press a 3rd time -> 0 open_* tools, earlier cases + target_concept in directive, max 2 views in DB!
    const openDiagram = async (turnId: string, title: string) => {
      let n = 0;
      setLithosAdapter({
        apiKey: 'test-key',
        baseUrl: 'https://lithosai.test/v1',
        fetch: async () => {
          n += 1;
          if (n === 1) {
            return makeToolCallSse([
              { id: `c_${turnId}`, name: 'open_architecture_diagram', args: { ...VALID_DIAGRAM_ARGS, title } },
            ]);
          }
          return makeTextSse('Follow the arrows from the request to the final reply, and press any box to read what it does.');
        },
      });
      const r = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            sessionId,
            logicalTurnId: turnId,
            showAnotherWay: true,
            messages: [{ id: `u_${turnId}`, role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
          }),
        })
      );
      expect(r.status).toBe(200);
      expect(await r.text()).toContain('"status":"completed"');
    };

    await openDiagram('lt_167_p1', 'Hospital badge gate');
    await openDiagram('lt_167_p2', 'Library book checkout gate');

    let press3Body = '';
    let press3Tools: string[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        press3Body = String(init?.body ?? '');
        const parsed = JSON.parse(press3Body) as { tools?: Array<{ function: { name: string } }> };
        press3Tools = (parsed.tools ?? []).map((t) => t.function.name);
        return makeTextSse(
          'Think of a bank teller checking photo ID before opening a vault: code enforces the check every time rather than hoping a sticky note works [1].'
        );
      },
    });

    const press3Res = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_p3',
          showAnotherWay: true,
          messages: [{ id: 'u_p3', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(press3Res.status).toBe(200);
    const press3Sse = await press3Res.text();
    expect(press3Sse).toContain('"status":"completed"');
    expect(press3Tools).toEqual([]);
    expect(press3Body).toContain('[SHOW_ANOTHER_WAY_CAP_REACHED]');
    expect(press3Body).toContain('Hospital badge gate');
    expect(press3Body).toContain('Library book checkout gate');
    expect(press3Body).toContain('mandatory sequencing');

    const extraCount = await dbQuery<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM surfaces WHERE session_id = $1 AND asset_id IS NULL`,
      [sessionId]
    );
    expect(Number(extraCount.rows[0].cnt)).toBe(2);
  });

  it('refuses a view taller than 1,140 px when it opens and succeeds after shortening on retry', async () => {
    const { headers, sessionId } = await startSession('learner_167_tall');

    // Tall diagram with 12 stacked 2-line nodes + 2-line edges + subtitle + tutorAnnotation -> ~1,600 px (> 1,140 px)!
    const tallNodes = Array.from({ length: 12 }, (_, i) => ({
      id: `n${i}`,
      label: `Stage ${i + 1}: verify caller identity, check policy boundary, and route tool call across pipeline`,
      role: i === 0 || i === 11 ? 'user' : i % 2 === 1 ? 'agent' : 'tool',
      detail: 'Detailed description of what this stage checks and sends along to the next component in the pipeline.',
    }));
    const tallEdges = Array.from({ length: 11 }, (_, i) => ({
      id: `e${i}`,
      from: `n${i}`,
      to: `n${i + 1}`,
      label: `Stage ${i + 1} sends verified caller context, request payload, and decision metadata onward to stage ${i + 2}`,
      kind: 'data',
    }));

    let tallStep = 0;
    const seenToolMsgs: string[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown }>;
        };
        for (const m of body.messages) {
          if (m.role === 'tool') seenToolMsgs.push(JSON.stringify(m.content));
        }
        tallStep += 1;
        if (tallStep === 1) {
          return makeToolCallSse([
            {
              id: 'c_tall_1',
              name: 'open_architecture_diagram',
              args: {
                title: 'Too tall diagram across twelve stacked stages',
                subtitle: 'A long vertical chain of twelve multi-line stages showing every handoff in the verification pipeline from start to end.',
                tutorAnnotation: 'Follow the arrows down from the first box to the last box, and press any box to inspect how each handoff behaves along this long chain.',
                layout: 'dag_tb',
                nodes: tallNodes,
                edges: tallEdges,
              },
            },
          ]);
        }
        if (tallStep === 2) {
          return makeToolCallSse([
            {
              id: 'c_tall_2',
              name: 'open_architecture_diagram',
              args: VALID_DIAGRAM_ARGS,
            },
          ]);
        }
        return makeTextSse('Follow the arrows from Nurse request to Verified chart reply, and click **Ask about this** on any box.');
      },
    });

    const res = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_tall',
          showAnotherWay: true,
          messages: [{ id: 'u_tall', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(res.status).toBe(200);
    const sse = await res.text();
    expect(sse).toContain('"status":"completed"');
    expect(seenToolMsgs.join('\n')).toMatch(/px tall/i);
    expect(sse).toContain('Hospital badge gate before records');
  });

  it('guards open_simulation_lab (wrong archetype, out-of-scope note, oversized note), open_config_inspector (nothing_to_fix), and oversized open_concept_check', async () => {
    const { headers, sessionId } = await startSession('learner_167_guards');
    // Step 3 (beat_3_pre_tool_denial) shows asset_ex1_hooks_concept_check, so hook_lifecycle is eligible to borrow!
    const nav3 = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ sessionId, action: 'go_to_beat', beatIndex: 2 }),
      })
    );
    expect(nav3.status).toBe(200);
    await setBeatSimulators('beat_3_pre_tool_denial', ['hook_lifecycle']);

    // 1. open_simulation_lab called with wrong archetype on a simulator-enabled Step -> refused -> succeeds on retry without note
    let simAttempt = 0;
    const simToolResults: string[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown }>;
        };
        for (const m of body.messages) {
          if (m.role === 'tool') simToolResults.push(JSON.stringify(m.content));
        }
        simAttempt += 1;
        if (simAttempt === 1) {
          return makeToolCallSse([
            {
              id: 'c_sim_wrong_arch',
              name: 'open_simulation_lab',
              args: { archetype: 'agentic_loop' },
            },
          ]);
        }
        if (simAttempt === 2) {
          return makeToolCallSse([
            {
              id: 'c_sim_ok',
              name: 'open_simulation_lab',
              args: { archetype: 'hook_lifecycle' },
            },
          ]);
        }
        return makeTextSse('Set "When a refund is over $" to 500, then click Check rules.');
      },
    });
    const simRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_sim_guard',
          showAnotherWay: true,
          beatId: 'beat_3_pre_tool_denial',
          beatIndex: 2,
          messages: [{ id: 'u_sg1', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(simRes.status).toBe(200);
    const simSse = await simRes.text();
    expect(simToolResults.join('\n')).toMatch(/simulator_not_allowed|another kind of view/i);
    expect(simSse).toContain('"widgetKind":"simulation_lab"');

    // 2. Fresh learner on Step 3: open_simulation_lab with oversized + out-of-scope tutorAnnotation -> refused with too_tall & out_of_scope -> succeeds cleanly without tutorAnnotation
    const freshSim = await startSession('learner_167_sim_tall');
    const navFresh3 = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: freshSim.headers,
        body: JSON.stringify({ sessionId: freshSim.sessionId, action: 'go_to_beat', beatIndex: 2 }),
      })
    );
    expect(navFresh3.status).toBe(200);
    await setBeatSimulators('beat_3_pre_tool_denial', ['hook_lifecycle']);

    let tallSimAttempt = 0;
    const tallSimToolResults: string[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown }>;
        };
        for (const m of body.messages) {
          if (m.role === 'tool') tallSimToolResults.push(JSON.stringify(m.content));
        }
        tallSimAttempt += 1;
        if (tallSimAttempt === 1) {
          return makeToolCallSse([
            {
              id: 'c_sim_tall_note',
              name: 'open_simulation_lab',
              args: {
                archetype: 'hook_lifecycle',
                tutorAnnotation: `${'Compare each rule carefully.\n'.repeat(12)}Avoid computer_use here.`,
              },
            },
          ]);
        }
        if (tallSimAttempt === 2) {
          return makeToolCallSse([
            {
              id: 'c_sim_no_note',
              name: 'open_simulation_lab',
              args: { archetype: 'hook_lifecycle' },
            },
          ]);
        }
        return makeTextSse('Change one rule, then click Check rules to see the effect.');
      },
    });
    const tallSimRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: freshSim.headers,
        body: JSON.stringify({
          sessionId: freshSim.sessionId,
          logicalTurnId: 'lt_167_sim_tall_note',
          showAnotherWay: true,
          beatId: 'beat_3_pre_tool_denial',
          beatIndex: 2,
          messages: [{ id: 'u_sg2', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(tallSimRes.status).toBe(200);
    await tallSimRes.text();
    expect(tallSimToolResults.join('\n')).toMatch(/1,140|1140|Leave out tutorAnnotation/i);
    expect(tallSimToolResults.join('\n')).toMatch(/computer_use|isn't part of this exam/i);

    // 3. Step 2 (beat_2_post_tool_normalization): open_config_inspector already solved (nothing_to_fix) -> refused -> succeeds after leaving bug to fix
    const nav2 = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ sessionId, action: 'go_to_beat', beatIndex: 1 }),
      })
    );
    expect(nav2.status).toBe(200);

    let cfgAttempt = 0;
    const cfgToolResults: string[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown }>;
        };
        for (const m of body.messages) {
          if (m.role === 'tool') cfgToolResults.push(JSON.stringify(m.content));
        }
        cfgAttempt += 1;
        const solvedJson = JSON.stringify(
          {
            hooks: {
              PreToolUse: [
                { matcher: 'process_refund', hooks: [{ type: 'command', command: './check.sh' }] },
              ],
            },
          },
          null,
          2
        );
        const brokenJson = JSON.stringify(
          {
            hooks: {
              PostToolUse: [
                { matcher: 'process_refund', hooks: [{ type: 'command', command: './check.sh' }] },
              ],
            },
          },
          null,
          2
        );
        if (cfgAttempt === 1) {
          return makeToolCallSse([
            {
              id: 'c_cfg_solved',
              name: 'open_config_inspector',
              args: {
                title: 'Fix hook event name',
                configFormat: 'hooks_json',
                tabs: [
                  {
                    id: 'hooks',
                    label: 'settings.json',
                    format: 'hooks_json',
                    content: solvedJson,
                    referenceContent: solvedJson,
                  },
                ],
              },
            },
          ]);
        }
        if (cfgAttempt === 2) {
          return makeToolCallSse([
            {
              id: 'c_cfg_fixed',
              name: 'open_config_inspector',
              args: {
                title: 'Fix hook event name',
                configFormat: 'hooks_json',
                tabs: [
                  {
                    id: 'hooks',
                    label: 'settings.json',
                    format: 'hooks_json',
                    content: brokenJson,
                    referenceContent: solvedJson,
                  },
                ],
              },
            },
          ]);
        }
        return makeTextSse('Fix the hook event name, then click Check my work.');
      },
    });
    const cfgRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_cfg_guard',
          showAnotherWay: true,
          beatId: 'beat_2_post_tool_normalization',
          beatIndex: 1,
          messages: [{ id: 'u_sg3', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(cfgRes.status).toBe(200);
    const cfgSse = await cfgRes.text();
    expect(cfgToolResults.join('\n')).toMatch(/Leave something for the Learner to fix/i);
    expect(cfgSse).toContain('"widgetKind":"config_inspector"');

    // 4. Oversized open_concept_check -> refused with too_tall -> succeeds after shortening on retry
    let ccAttempt = 0;
    const ccToolResults: string[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown }>;
        };
        for (const m of body.messages) {
          if (m.role === 'tool') ccToolResults.push(JSON.stringify(m.content));
        }
        ccAttempt += 1;
        if (ccAttempt === 1) {
          return makeToolCallSse([
            {
              id: 'c_cc_tall',
              name: 'open_concept_check',
              args: {
                prompt:
                  'Analyze the entire multi-tool hook lifecycle carefully and choose which enforcement layer stops an over-cap refund before execution. '.repeat(
                    6
                  ),
                codeSnippet: Array.from(
                  { length: 14 },
                  (_, i) => `const rule_${i} = checkLimit(order_${i});`
                ).join('\n'),
                codeLanguage: 'typescript',
                options: [
                  {
                    id: 'a',
                    label:
                      'PreToolUse intercepts the tool call before execution and returns permissionDecision deny when the requested refund exceeds the cap. '.repeat(
                        2
                      ),
                  },
                  {
                    id: 'b',
                    label:
                      'PostToolUse inspects the result after execution and normalizes timestamps and status fields into readable strings for the model. '.repeat(
                        2
                      ),
                  },
                  {
                    id: 'c',
                    label:
                      'System prompt instructions remind the assistant to double-check every refund amount before calling any payment tool on behalf of a customer. '.repeat(
                        2
                      ),
                  },
                  {
                    id: 'd',
                    label:
                      'Stop hook verifies the final assistant output after all tool calls finish and appends an audit summary to the session log. '.repeat(
                        2
                      ),
                  },
                ],
                answerKey: 'a',
                rationale: 'PreToolUse intercepts the tool call before execution [1].',
                perOptionRationales: {
                  a: 'PreToolUse runs before the tool executes.',
                  b: 'PostToolUse runs after the tool finishes.',
                  c: 'Prompts are not deterministic code gates.',
                  d: 'Stop runs after tools already finished.',
                },
                citationIndices: [1],
              },
            },
          ]);
        }
        if (ccAttempt === 2) {
          return makeToolCallSse([
            {
              id: 'c_cc_compact',
              name: 'open_concept_check',
              args: {
                prompt: 'Which hook blocks an over-cap refund before the tool runs?',
                options: [
                  { id: 'a', label: 'PreToolUse' },
                  { id: 'b', label: 'PostToolUse' },
                  { id: 'c', label: 'Stop' },
                ],
                answerKey: 'a',
                rationale: 'PreToolUse intercepts calls before the tool executes [1].',
                perOptionRationales: {
                  a: 'PreToolUse runs before the tool executes.',
                  b: 'PostToolUse runs after the tool finishes.',
                  c: 'Stop runs after the turn completes.',
                },
                citationIndices: [1],
              },
            },
          ]);
        }
        return makeTextSse('Pick your answer, then click Check answer.');
      },
    });
    const ccRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_cc_tall_guard',
          showAnotherWay: true,
          beatId: 'beat_2_post_tool_normalization',
          beatIndex: 1,
          messages: [{ id: 'u_sg4', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(ccRes.status).toBe(200);
    const ccSse = await ccRes.text();
    expect(ccToolResults.join('\n')).toMatch(/px tall/i);
    expect(ccSse).toContain('"widgetKind":"concept_check"');
  });

  it('enforces strictNewViewTags on Show me another way, handles DSML-only part before valid intro, suppresses 3rd-press view promises, and appends fallback after pre-tool preamble', async () => {
    const { headers, sessionId } = await startSession('learner_167_edges');

    // 1. strictNewViewTags: invented riskLevel "moderate" is rejected with tag guidance -> succeeds on retry
    //    AND multi-part text response (DSML-only part 1 + valid intro part 2) preserves valid intro part 2!
    let strictAttempt = 0;
    const strictPrompts: string[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        strictPrompts.push(String(init?.body ?? ''));
        strictAttempt += 1;
        if (strictAttempt === 1) {
          return makeToolCallSse([
            {
              id: 'c_bad_risk_tag',
              name: 'open_scenario_walkthrough',
              args: {
                title: 'Vault withdrawal check',
                stages: [
                  {
                    stageId: 'd1',
                    prompt: 'A teller receives an over-cap withdrawal.',
                    rightChoiceId: 'block_code',
                    choices: [
                      {
                        choiceId: 'block_code',
                        label: 'Enforce in PreToolUse',
                        riskLevel: 'moderate',
                        consequenceMarkdown: 'Blocked cleanly.',
                        nextStageId: null,
                      },
                      {
                        choiceId: 'ask_prompt',
                        label: 'Remind in prompt',
                        riskLevel: 'high',
                        consequenceMarkdown: 'Can be bypassed.',
                        nextStageId: null,
                      },
                    ],
                  },
                ],
              },
            },
          ]);
        }
        if (strictAttempt === 2) {
          return makeToolCallSse([
            {
              id: 'c_good_diag_after_strict',
              name: 'open_architecture_diagram',
              args: VALID_DIAGRAM_ARGS,
            },
          ]);
        }
        return makeTextSse(
          '<｜DSML｜invoke name="open_architecture_diagram"></｜DSML｜invoke>\nFollow the arrows from Nurse request to Verified chart reply, and press any box.'
        );
      },
    });
    const strictRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_strict_tags',
          showAnotherWay: true,
          messages: [{ id: 'u_e1', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(strictRes.status).toBe(200);
    const strictSse = await strictRes.text();
    expect(strictSse).toContain('"widgetKind":"architecture_diagram"');
    expect(strictSse).not.toContain('DSML');
    expect(strictSse).toContain('Follow the arrows from Nurse request to Verified chart reply');
    // Uncompacted retry step MUST directly surface the tag-meaning hint (not only under compaction),
    // and the closing intro step after retry succeeds MUST NOT keep the stale repair note.
    expect(strictPrompts[1]).toContain('[WIDGET_TAG_REPAIR]');
    expect(strictPrompts[1]).toContain('Valid tags only:');
    expect(strictPrompts[1]).toContain('Risk tags (riskLevel), one on every choice:');
    expect(strictPrompts[2]).not.toContain('[WIDGET_TAG_REPAIR]');

    // 1b. strictNewViewTags on open_architecture_diagram invented box role ("database") ->
    //     uncompacted retry step receives [WIDGET_TAG_REPAIR] with Box & Arrow tag meanings!
    const diagSession = await startSession('learner_167_edges_diag');
    const diagRetryPrompts: string[] = [];
    let diagStrictAttempt = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        diagRetryPrompts.push(String(init?.body ?? ''));
        diagStrictAttempt += 1;
        if (diagStrictAttempt === 1) {
          return makeToolCallSse([
            {
              id: 'c_bad_box_role',
              name: 'open_architecture_diagram',
              args: {
                ...VALID_DIAGRAM_ARGS,
                nodes: [
                  { id: 'u', label: 'Nurse request', role: 'user' },
                  { id: 'h', label: 'PreToolUse identity gate', role: 'hook' },
                  { id: 't', label: 'chart_lookup', role: 'database' },
                  { id: 'done', label: 'Verified chart reply', role: 'user' },
                ],
              },
            },
          ]);
        }
        if (diagStrictAttempt === 2) {
          return makeToolCallSse([
            {
              id: 'c_fixed_box_role',
              name: 'open_architecture_diagram',
              args: { ...VALID_DIAGRAM_ARGS, title: 'Library badge gate' },
            },
          ]);
        }
        return makeTextSse('Follow the arrows and press any box.');
      },
    });
    const diagStrictRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: diagSession.headers,
        body: JSON.stringify({
          sessionId: diagSession.sessionId,
          logicalTurnId: 'lt_167_strict_diag_role',
          showAnotherWay: true,
          messages: [{ id: 'u_e1b', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(diagStrictRes.status).toBe(200);
    const diagStrictSse = await diagStrictRes.text();
    expect(diagStrictSse).toContain('"widgetKind":"architecture_diagram"');
    expect(diagRetryPrompts[1]).toContain('[WIDGET_TAG_REPAIR]');
    expect(diagRetryPrompts[1]).toContain('Box tags (role).');
    expect(diagRetryPrompts[1]).toContain('Arrow tags (kind):');
    expect(diagRetryPrompts[2]).not.toContain('[WIDGET_TAG_REPAIR]');

    // 2. Typed show_another_way with pre-tool preamble + 2 failures + view-promising post-failure prose
    //    MUST still append a safe words-only fallback!
    let typedStep = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        typedStep += 1;
        if (typedStep === 1) {
          return buildSse([
            {
              id: 'chatcmpl_pre',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    content: 'Sure, let me put that together for you.',
                  },
                  finish_reason: null,
                },
              ],
            },
            {
              id: 'chatcmpl_pre',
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
                        id: 'c_saw_typed',
                        type: 'function',
                        function: { name: 'show_another_way', arguments: '{}' },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            },
            {
              id: 'chatcmpl_pre',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 200, completion_tokens: 30, total_tokens: 230 },
            },
          ]);
        }
        if (typedStep === 2 || typedStep === 3) {
          return makeToolCallSse([
            {
              id: `c_fail_${typedStep}`,
              name: 'open_scenario_walkthrough',
              args: {
                title: 'Bad walkthrough',
                stages: [
                  {
                    stageId: 'd1',
                    prompt: 'Pick one.',
                    choices: [
                      { choiceId: 'correct_answer', label: 'Block', consequenceMarkdown: 'Blocked.' },
                      { choiceId: 'wrong_answer', label: 'Allow', consequenceMarkdown: 'Allowed.' },
                    ],
                  },
                ],
              },
            },
          ]);
        }
        return makeTextSse('Look at the walkthrough below under "Another way to see it".');
      },
    });
    const typedRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_typed_preamble_fallback',
          messages: [
            { id: 'u_e2', role: 'user', parts: [{ type: 'text', text: 'Can you draw this another way?' }] },
          ],
        }),
      })
    );
    expect(typedRes.status).toBe(200);
    const typedSse = await typedRes.text();
    expect(typedSse).toContain('"type":"data-widget-fallback"');
    expect(typedSse).not.toContain('Look at the walkthrough below');
    expect(typedSse).toContain('Here is the same idea in plain words');

    // 3. Fill 2nd extra slot, then 3rd press emits a promise of an unopened view -> suppressed and replaced with safe words!
    let fill2 = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        fill2 += 1;
        if (fill2 === 1) {
          return makeToolCallSse([
            {
              id: 'c_fill_2',
              name: 'open_architecture_diagram',
              args: { ...VALID_DIAGRAM_ARGS, title: 'Library badge gate' },
            },
          ]);
        }
        return makeTextSse('Follow the arrows and press any box.');
      },
    });
    const fill2Res = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_fill_slot2',
          showAnotherWay: true,
          messages: [{ id: 'u_e3', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(fill2Res.status).toBe(200);
    await fill2Res.text();

    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        makeTextSse('I opened a new diagram below under "Another way to see it" for you.'),
    });
    const capPromiseRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_167_cap_promise',
          showAnotherWay: true,
          messages: [{ id: 'u_e4', role: 'user', parts: [{ type: 'text', text: 'Show me another way' }] }],
        }),
      })
    );
    expect(capPromiseRes.status).toBe(200);
    const capPromiseSse = await capPromiseRes.text();
    expect(capPromiseSse).not.toContain('I opened a new diagram below');
    expect(capPromiseSse).toContain('Here is the same idea in plain words');
  });

  it('builds valid publishable milestone-1 E2E simulator fixtures for both includeAgenticLoopAsset and cleanHookLabSummary', async () => {
    const f1 = await createMilestone1WithSimulators({
      beatSimulators: { beat_1_identity_gate: ['agentic_loop'] },
      includeAgenticLoopAsset: true,
    });
    try {
      const loaded1 = await loadContentRelease({ dir: f1.dir, requireApprovals: true });
      const loopAsset = loaded1.lessons[0].assets.find(
        (a) => a.asset.asset_id === 'asset_d1_t1_l2_loop_sim'
      );
      expect(loopAsset).toBeDefined();
    } finally {
      await f1.cleanup();
    }

    const f2 = await createMilestone1WithSimulators({
      beatSimulators: { beat_3_pre_tool_denial: ['hook_lifecycle'] },
      cleanHookLabSummary: true,
    });
    try {
      const loaded2 = await loadContentRelease({ dir: f2.dir, requireApprovals: true });
      const hookAsset = loaded2.lessons[0].assets.find(
        (a) => a.asset.asset_id === 'asset_ex1_hook_lifecycle_sim'
      );
      expect(hookAsset).toBeDefined();
      expect((hookAsset!.asset as { scenario_summary: string }).scenario_summary).not.toMatch(
        /deterministic/i
      );
    } finally {
      await f2.cleanup();
    }
  });
});
