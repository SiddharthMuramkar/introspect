import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { isValidUax31Identifier } from '@/lib/a2ui/ccaf-catalog-shared';
import { validateA2uiMessages } from '@/lib/a2ui/server-compiler';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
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
      usage: { prompt_tokens: 200, completion_tokens: 80, total_tokens: 280 },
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
      usage: { prompt_tokens: 200, completion_tokens: 40, total_tokens: 240 },
    },
  ]);
}

function parseSseChunks(sseText: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const line of sseText.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (!raw || raw === '[DONE]') continue;
    try {
      out.push(JSON.parse(raw) as Record<string, unknown>);
    } catch {
      // ignore
    }
  }
  return out;
}

const CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/hooks#outputs#000',
    score: null,
    chunkText:
      'PreToolUse hooks return hookSpecificOutput with hookEventName "PreToolUse" and permissionDecision "deny" to deterministically block disallowed tool calls.',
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

describe('A2UI v1.0 5 typed widget tools, RendererState.commit validation, pure search_docs guard, patch_widget allowlist & self-repair fallback (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t30_tools');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-t30-v1',
      namespace: 'ns-t30-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t30-v1',
      namespace: 'ns-t30-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    // Allow hook_lifecycle simulator on Step 3 (beat_3_pre_tool_denial, authored ConceptCheck) for #167 allowlist
    const rawLesson = await dbQuery<{ blueprint_json: Record<string, unknown> }>(
      `SELECT blueprint_json FROM lessons WHERE content_release_id = 'rel-t30-v1' AND lesson_id = 'topic-1-3-lesson-3'`
    );
    const bp = structuredClone(rawLesson.rows[0].blueprint_json);
    const beats = bp.teaching_beats as Array<Record<string, unknown>>;
    const beat3 = beats.find((b) => b.beat_id === 'beat_3_pre_tool_denial');
    if (beat3) beat3.another_way_simulators = ['hook_lifecycle'];
    await dbQuery(
      `UPDATE lessons SET blueprint_json = $1::jsonb WHERE content_release_id = 'rel-t30-v1' AND lesson_id = 'topic-1-3-lesson-3'`,
      [JSON.stringify(bp)]
    );
    await closeDbPools();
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

  it('creates 0005 surfaces & submissions schema with required constraints and compiles all 5 typed widget tools passing RendererState.commit with UAX #31 IDs', async () => {
    // Verify 0005 migration tables & partial unique index exist
    const idxCheck = await dbQuery<{ indexname: string }>(
      `SELECT indexname FROM pg_indexes WHERE tablename = 'submissions' AND indexname = 'submissions_one_logical_turn_idx'`
    );
    expect(idxCheck.rows).toHaveLength(1);

    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS, { namespace: 'ns-t30-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t30_all5',
      email: 'all5@example.com',
    });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(sessRes.status).toBe(200);
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    // Open all 4 Stage widgets + 1 Inline ConceptCheck via typed tools across beats 0, 1, 2
    // (respecting the #66 cap of 2 extra widgets per step while testing all 5 typed tools!)
    const batches: Array<{
      beatIndex: number;
      logicalTurnId: string;
      calls: Array<{ id: string; name: string; args: Record<string, unknown> }>;
    }> = [
      {
        beatIndex: 0,
        logicalTurnId: 'lt_all5_b0',
        calls: [
          {
            id: 'c_cc',
            name: 'open_concept_check',
            args: {
              surfaceId: 'cc-hooks-1',
              checkId: 'chk_hooks_1',
              checkKind: 'single_choice',
              prompt: 'Which hook prevents process_refund from executing over $500?',
              examDomain: 'D1',
              taskStatement: '1.5',
              options: [
                { id: 'A', label: 'PreToolUse with permissionDecision: "deny"' },
                { id: 'B', label: 'PostToolUse audit log' },
              ],
              answerKey: 'A',
              rationale: 'PreToolUse runs before side effects and blocks the tool call deterministically.',
              perOptionRationales: {
                A: 'PreToolUse intercepts process_refund before execution and returns deny.',
                B: 'PostToolUse runs only after the payout has already executed.',
              },
              citationIndices: [1],
            },
          },
          {
            id: 'c_arch',
            name: 'open_architecture_diagram',
            args: {
              surfaceId: 'arch-seq-1',
              title: 'Hook Sequence Flow',
              layout: 'sequence',
              participants: [
                { id: 'agent', label: 'Agent', role: 'agent' },
                { id: 'hook', label: 'PreToolUse Hook', role: 'hook' },
                { id: 'tool', label: 'process_refund', role: 'tool' },
              ],
              messages: [
                { id: 'm1', from: 'agent', to: 'hook', label: 'process_refund($640)', kind: 'data' },
                { id: 'm2', from: 'hook', to: 'tool', label: 'Blocked before payout', kind: 'deny' },
                { id: 'm3', from: 'hook', to: 'agent', label: 'permissionDecision: deny', kind: 'deny' },
              ],
            },
          },
        ],
      },
      {
        beatIndex: 1,
        logicalTurnId: 'lt_all5_b1',
        calls: [
          {
            id: 'c_cfg',
            name: 'open_config_inspector',
            args: {
              surfaceId: 'cfg-hooks-1',
              title: 'Hooks Config',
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
            id: 'c_scn',
            name: 'open_scenario_walkthrough',
            args: {
              surfaceId: 'scn-esc-1',
              scenarioId: 'esc_1',
              title: 'Refund Escalation Walkthrough',
              stages: [
                {
                  stageId: 's1',
                  promptMarkdown: 'Maya requests $640 refund (> $500 cap). How do you enforce the cap?',
                  rightChoiceId: 'ch_hook',
                  choices: [
                    {
                      choiceId: 'ch_hook',
                      label: 'PreToolUse deny hook',
                      consequenceMarkdown: 'Deterministically blocks payout before execution.',
                      riskLevel: 'low',
                      nextStageId: null,
                    },
                    {
                      choiceId: 'ch_prompt',
                      label: 'System prompt reminder',
                      consequenceMarkdown: 'Probabilistic and can fail under pressure.',
                      riskLevel: 'high',
                      nextStageId: null,
                    },
                  ],
                },
              ],
            },
          },
        ],
      },
      {
        beatIndex: 2,
        logicalTurnId: 'lt_all5_b2',
        calls: [
          {
            id: 'c_sim',
            name: 'open_simulation_lab',
            args: {
              surfaceId: 'sim-agentic-1',
              archetype: 'hook_lifecycle',
            },
          },
        ],
      },
    ];

    const a2uiEvents: Array<Record<string, unknown>> = [];
    for (const batch of batches) {
      if (batch.beatIndex > 0) {
        const navRes = await progressPost(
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
              beatIndex: batch.beatIndex,
            }),
          })
        );
        expect(navRes.status).toBe(200);
      }

      let step = 0;
      setLithosAdapter({
        apiKey: 'test-key',
        baseUrl: 'https://lithosai.test/v1',
        fetch: async () =>
          step++ === 0
            ? makeToolCallSse(batch.calls)
            : makeTextSse('Opened interactive widget cleanly [1].'),
      });

      const tutorRes = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({
            sessionId,
            logicalTurnId: batch.logicalTurnId,
            showAnotherWay: true,
            messages: [
              {
                id: `u_${batch.logicalTurnId}`,
                role: 'user',
                parts: [{ type: 'text', text: 'Show me another way' }],
              },
            ],
          }),
        })
      );
      expect(tutorRes.status).toBe(200);
      const sseText = await tutorRes.text();
      const chunks = parseSseChunks(sseText);
      a2uiEvents.push(...chunks.filter((c) => c.type === 'data-a2ui'));
    }
    expect(a2uiEvents).toHaveLength(5);

    const emittedKinds = new Set<string>();
    for (const ev of a2uiEvents) {
      const data = ev.data as {
        surfaceId: string;
        placement: string;
        widgetKind: string;
        messages: Array<Record<string, unknown>>;
      };
      emittedKinds.add(data.widgetKind);
      expect(isValidUax31Identifier(data.surfaceId)).toBe(true);
      if (data.placement === 'stage') {
        expect(data.surfaceId.startsWith('stage_')).toBe(true);
      } else {
        expect(data.surfaceId.startsWith('inline_')).toBe(true);
      }
      // Every streamed surface must independently pass @a2ui/agent RendererState.commit
      expect(() => validateA2uiMessages(data.messages)).not.toThrow();
    }
    expect(emittedKinds).toEqual(
      new Set([
        'simulation_lab',
        'architecture_diagram',
        'config_inspector',
        'scenario_walkthrough',
        'concept_check',
      ])
    );

    // Verify GET /api/lesson/session hydrates the auto-opened authored step widgets + all 5 bespoke surfaces from Neon `surfaces`
    const resumed = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?sessionId=${encodeURIComponent(sessionId)}`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(resumed.status).toBe(200);
    const resumedBody = (await resumed.json()) as {
      surfaces: Array<{ surfaceId: string; widgetKind: string; placement: string; state?: Record<string, unknown> }>;
    };
    expect(
      resumedBody.surfaces.some((s) => s.surfaceId === 'stage_asset_ex1_hook_lifecycle_sim')
    ).toBe(true);
    for (const expectedId of [
      'stage_sim_agentic_1',
      'stage_arch_seq_1',
      'stage_cfg_hooks_1',
      'stage_scn_esc_1',
      'inline_cc_hooks_1',
    ]) {
      expect(resumedBody.surfaces.some((s) => s.surfaceId === expectedId)).toBe(true);
    }
    const ccSurface = resumedBody.surfaces.find((s) => s.surfaceId === 'inline_cc_hooks_1');
    expect(ccSurface?.placement).toBe('inline');
    expect(ccSurface?.state?.excludedFromMastery).toBe(true);

    // Verify server_secrets_json persisted separately in Postgres for ConceptCheck
    const dbSecret = await dbQuery<{ server_secrets_json: string | null }>(
      `SELECT server_secrets_json FROM surfaces WHERE session_id = $1 AND surface_id = 'inline_cc_hooks_1'`,
      [sessionId]
    );
    expect(dbSecret.rows[0].server_secrets_json).toContain('"correctOptionId":"A"');
  });

  it('blocks unsolicited widgets after pure search_docs lookup and keeps concise grounded prose', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS, { namespace: 'ns-t30-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t30_lookup',
      email: 'lookup@example.com',
    });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    // Model calls search_docs AND attempts an unsolicited open_simulation_lab in the same step
    let step = 0;
    const toolOutputsReceived: string[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        step += 1;
        const bodyStr = String(init?.body ?? '');
        if (step === 2) toolOutputsReceived.push(bodyStr);
        if (step === 1) {
          return makeToolCallSse([
            {
              id: 'call_s1',
              name: 'search_docs',
              args: { query: 'PreToolUse permissionDecision' },
            },
            {
              id: 'call_unsolicited',
              name: 'open_simulation_lab',
              args: { archetype: 'hook_lifecycle' },
            },
          ]);
        }
        return makeTextSse('PreToolUse returns permissionDecision: "deny" [1].');
      },
    });

    const tutorRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_lookup_guard',
          messages: [
            {
              id: 'u_lookup',
              role: 'user',
              // Notice: general question without "flag/docs" keyword -> tests dynamic post-search_docs guard!
              parts: [{ type: 'text', text: 'How does PreToolUse deny a refund?' }],
            },
          ],
        }),
      })
    );
    expect(tutorRes.status).toBe(200);
    const sseText = await tutorRes.text();
    expect(sseText).toContain('PreToolUse returns permissionDecision');
    expect(sseText).not.toContain('data-a2ui');
    expect(toolOutputsReceived[0]).toMatch(/AI_NoSuchToolError|Unsolicited widget blocked/);

    // Confirm ZERO new surfaces were written to Neon (only step 0's auto-opened widget remains)
    const dbSurfaces = await dbQuery<{ surface_id: string }>(
      `SELECT surface_id FROM surfaces WHERE session_id = $1`,
      [sessionId]
    );
    expect(dbSurfaces.rows.map((r) => r.surface_id)).toEqual([
      'stage_asset_ex1_hook_lifecycle_sim',
    ]);
  });

  it('enforces patch_widget allowlist: rejects/ignores learner-owned fields while applying Tutor feedback fields', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS, { namespace: 'ns-t30-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t30_patch',
      email: 'patch@example.com',
    });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    // Step 1: Open ConfigInspector on Stage
    let s1 = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        s1++ === 0
          ? makeToolCallSse([
              {
                id: 'c_open_cfg',
                name: 'open_config_inspector',
                args: {
                  surfaceId: 'cfg_guard',
                  title: 'MCP Config',
                  tabs: [
                    { id: 'mcp', label: '.mcp.json', language: 'json', content: '{"mcpServers":{}}' },
                    { id: 'hooks', label: 'hooks.json', language: 'json', content: '{"hooks":{}}' },
                  ],
                },
              },
            ])
          : makeTextSse('Opened ConfigInspector [1].'),
    });

    const openRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_patch_open',
          showAnotherWay: true,
          messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Open config inspector widget.' }] }],
        }),
      })
    );
    expect(openRes.status).toBe(200);
    await openRes.text();

    // Learner edits notes, draftFiles, and activeTab at $0 tokens
    const learnerPatchRes = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/stage_cfg_guard/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          expectedRevision: 1,
          patch: {
            notes: 'MY_SACRED_LEARNER_NOTES',
            activeTab: 'hooks',
            draftFiles: { mcp: '{"mcpServers":{"custom":"keep-me"}}' },
          },
        }),
      }),
      { params: Promise.resolve({ surfaceId: 'stage_cfg_guard' }) }
    );
    expect(learnerPatchRes.status).toBe(200);

    // Step 2: Tutor tries to overwrite ONLY learner-owned fields -> MUST be rejected (revision stays 2!)
    let s2 = 0;
    const seenToolResults: string[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        s2 += 1;
        if (s2 === 2) seenToolResults.push(String(init?.body ?? ''));
        if (s2 === 1) {
          return makeToolCallSse([
            {
              id: 'c_bad_patch',
              name: 'patch_widget',
              args: {
                surfaceId: 'stage_cfg_guard',
                notes: 'OVERWRITTEN_BY_TUTOR',
                files: { mcp: 'WIPED' },
                draftFiles: { mcp: 'WIPED' },
                activeTab: 'mcp',
                activeFile: 'mcp',
                selectedOptionIds: ['A'],
                selectedChoiceId: 'c1',
                userInput: 'hijack',
              },
            },
          ]);
        }
        return makeTextSse('Kept your drafts intact [1].');
      },
    });

    const badPatchTurn = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_patch_reject',
          messages: [{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Review my config inspector.' }] }],
        }),
      })
    );
    expect(badPatchTurn.status).toBe(200);
    await badPatchTurn.text();
    expect(seenToolResults[0]).toContain('policyRejected');

    // Step 3: Tutor sends mixed allowlisted + learner-owned fields -> allowlisted applies, learner-owned ignored!
    let s3 = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        s3++ === 0
          ? makeToolCallSse([
              {
                id: 'c_mixed_patch',
                name: 'patch_widget',
                args: {
                  surfaceId: 'stage_cfg_guard',
                  tutorAnnotation: 'Check your PreToolUse matcher [1].',
                  diagnostics: ['Line 1: add matcher for process_refund'],
                  highlightLines: { hooks: [1] },
                  referenceDiff: '+ "matcher": "process_refund"',
                  citations: [1],
                  hint: 'Use permissionDecision: deny',
                  explanationNote: 'Deterministic enforcement prevents accidental execution.',
                  notes: 'ATTEMPTED_OVERWRITE_IN_MIXED_PATCH',
                  activeTab: 'mcp',
                },
              },
            ])
          : makeTextSse('Added annotation and diagnostics to your inspector [1].'),
    });

    const mixedPatchTurn = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_patch_mixed',
          messages: [{ id: 'u3', role: 'user', parts: [{ type: 'text', text: 'Annotate my config inspector.' }] }],
        }),
      })
    );
    expect(mixedPatchTurn.status).toBe(200);
    await mixedPatchTurn.text();

    // Verify DB state: allowlisted fields applied, ALL learner-owned fields 100% preserved!
    const dbRow = await dbQuery<{ revision: number; state_json: string }>(
      `SELECT revision, state_json FROM surfaces WHERE session_id = $1 AND surface_id = 'stage_cfg_guard'`,
      [sessionId]
    );
    expect(dbRow.rows[0].revision).toBe(3); // 1 open + 1 learner PATCH + 1 allowlisted patch (rejected patch did NOT bump!)
    const state = JSON.parse(dbRow.rows[0].state_json) as Record<string, unknown>;
    expect(state.notes).toBe('MY_SACRED_LEARNER_NOTES');
    expect(state.activeTab).toBe('hooks');
    expect((state.draftFiles as Record<string, string>).mcp).toBe(
      '{"mcpServers":{"custom":"keep-me"}}'
    );
    expect(state.tutorAnnotation).toBe('Check your PreToolUse matcher [1].');
    expect(state.diagnostics).toEqual(['Line 1: add matcher for process_refund']);
    expect(state.highlightLines).toEqual({ hooks: [1] });
    expect(state.referenceDiff).toBe('+ "matcher": "process_refund"');
    expect(state.hint).toBe('Use permissionDecision: deny');
    expect(state.explanationNote).toBe('Deterministic enforcement prevents accidental execution.');
  });

  it('allows at most ONE in-turn validation self-repair, and on 2nd failure preserves committed surfaces & drafts while emitting data-widget-fallback', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS, { namespace: 'ns-t30-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t30_repair',
      email: 'repair@example.com',
    });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    // Scenario A: 1st attempt fails validation -> retryAllowed=true -> 2nd attempt succeeds!
    let stepA = 0;
    const stepAResults: string[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        stepA += 1;
        if (stepA === 2) stepAResults.push(String(init?.body ?? ''));
        if (stepA === 1) {
          // Invalid: edge references missing node "ghost"
          return makeToolCallSse([
            {
              id: 'arch_bad_1',
              name: 'open_architecture_diagram',
              args: {
                surfaceId: 'arch_repair',
                title: 'Hook Flow',
                layout: 'dag_lr',
                nodes: [
                  { id: 'a', label: 'Agent', role: 'agent' },
                  { id: 'h', label: 'Hook', role: 'hook' },
                ],
                edges: [{ from: 'a', to: 'ghost', label: 'bad edge', kind: 'deny' }],
              },
            },
          ]);
        }
        if (stepA === 2) {
          // Valid repaired call
          return makeToolCallSse([
            {
              id: 'arch_good_2',
              name: 'open_architecture_diagram',
              args: {
                surfaceId: 'arch_repair',
                title: 'Hook Flow',
                layout: 'dag_lr',
                nodes: [
                  { id: 'a', label: 'Agent', role: 'agent' },
                  { id: 'h', label: 'Hook', role: 'hook' },
                ],
                edges: [{ from: 'a', to: 'h', label: 'intercept', kind: 'deny' }],
              },
            },
          ]);
        }
        return makeTextSse('Repaired diagram rendered cleanly [1].');
      },
    });

    const repairRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_repair_ok',
          showAnotherWay: true,
          messages: [
            { id: 'ur1', role: 'user', parts: [{ type: 'text', text: 'Show an architecture diagram.' }] },
          ],
        }),
      })
    );
    expect(repairRes.status).toBe(200);
    const repairSse = await repairRes.text();
    const parsedStep2 = JSON.parse(stepAResults[0]) as {
      messages: Array<{ role: string; content: string }>;
    };
    const toolResultMsg = parsedStep2.messages.find((m) => m.role === 'tool');
    expect(toolResultMsg?.content).toContain('"retryAllowed":true');
    expect(repairSse).toContain('data-a2ui');
    expect(repairSse).not.toContain('data-widget-fallback');

    // Also open & save a learner draft on a ConfigInspector to verify fallback preserves committed surfaces & drafts!
    let stepOpenKeep = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        stepOpenKeep++ === 0
          ? makeToolCallSse([
              {
                id: 'cfg_keep',
                name: 'open_config_inspector',
                args: {
                  surfaceId: 'cfg_keep',
                  title: 'Hooks Keep Draft',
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
            ])
          : makeTextSse('Edit hooks.json and click **Check my work** [1].'),
    });
    const openKeepRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_keep_cfg',
          showAnotherWay: true,
          messages: [{ id: 'us1', role: 'user', parts: [{ type: 'text', text: 'Open config inspector.' }] }],
        }),
      })
    );
    await openKeepRes.text();

    await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/stage_cfg_keep/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          expectedRevision: 1,
          patch: { notes: 'PRESERVE_THIS_DRAFT_ON_FALLBACK' },
        }),
      }),
      { params: Promise.resolve({ surfaceId: 'stage_cfg_keep' }) }
    );

    // Advance to Step 2 so Scenario B tests 2-attempt validation fallback (beat 0 already has 2 extra widgets)
    const navB = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ sessionId, action: 'go_to_beat', beatIndex: 1 }),
      })
    );
    expect(navB.status).toBe(200);

    // Scenario B: Both attempt 1 AND attempt 2 fail validation -> emits data-widget-fallback + grounded prose, preserves existing surfaces & drafts!
    let stepB = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        stepB += 1;
        if (stepB === 1 || stepB === 2) {
          return makeToolCallSse([
            {
              id: `arch_fail_${stepB}`,
              name: 'open_architecture_diagram',
              args: {
                surfaceId: 'arch_broken',
                title: 'Broken Flow',
                layout: 'dag_tb',
                nodes: [
                  { id: 'a', label: 'A', role: 'agent' },
                  { id: 'b', label: 'B', role: 'hook' },
                ],
                edges: [{ from: 'a', to: 'missing_node', label: 'oops', kind: 'deny' }],
              },
            },
          ]);
        }
        return makeTextSse('Continuing in grounded prose: PreToolUse denies over-cap calls [1].');
      },
    });

    const fallbackRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_fallback_2nd_fail',
          showAnotherWay: true,
          messages: [
            { id: 'uf1', role: 'user', parts: [{ type: 'text', text: 'Show another architecture diagram.' }] },
          ],
        }),
      })
    );
    expect(fallbackRes.status).toBe(200);
    const fallbackSse = await fallbackRes.text();
    const fbChunks = parseSseChunks(fallbackSse);
    const fbEvents = fbChunks.filter((c) => c.type === 'data-widget-fallback');
    expect(fbEvents).toHaveLength(1);
    expect(fbEvents[0].data).toMatchObject({
      widgetKind: 'architecture_diagram',
      retriesAttempted: 1,
      canRetry: true,
    });
    expect(fallbackSse).toContain('Continuing in grounded prose');
    expect(fbChunks.filter((c) => c.type === 'data-a2ui')).toHaveLength(0);

    // Previously committed surfaces & learner draft MUST remain completely untouched!
    const keptRow = await dbQuery<{ revision: number; state_json: string }>(
      `SELECT revision, state_json FROM surfaces WHERE session_id = $1 AND surface_id = 'stage_cfg_keep'`,
      [sessionId]
    );
    expect(keptRow.rows[0].revision).toBe(2);
    expect(JSON.parse(keptRow.rows[0].state_json).notes).toBe('PRESERVE_THIS_DRAFT_ON_FALLBACK');
  });
});
