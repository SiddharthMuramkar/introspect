import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { PATCH as surfacePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import { validateA2uiMessages } from '@/lib/a2ui/server-compiler';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { RequestLab, WhatIfLab } from '@/lib/labs/lab-schemas';
import { compileAuthoredWidgetAsset } from '@/lib/lesson/step-widgets';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { setTutorQuotaConfigOverrideForTests } from '@/lib/limits/quotas';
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

const PRELOAD_CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/hooks#add-context-and-block-a-tool#000',
    score: null,
    chunkText:
      'PreToolUse hooks return hookSpecificOutput with permissionDecision "deny" to deterministically block over-cap refunds.',
    headingPath: 'Claude Agent SDK Hooks > Add Context and Block a Tool',
    sectionKey: 'agent-sdk/hooks#add-context-and-block-a-tool',
    docSlug: 'agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'in_scope',
    symbols: ['PreToolUse', 'permissionDecision'],
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#add-context-and-block-a-tool',
    docTitle: 'Claude Agent SDK — Hooks',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
];

function collectAuthoredLabSecretLiterals(lab: RequestLab | WhatIfLab): string[] {
  const literals: string[] = [];
  const push = (value: string | undefined): void => {
    if (typeof value === 'string' && value.trim().length > 0) {
      literals.push(value);
    }
  };

  switch (lab.form) {
    case 'turns':
      push(lab.resend_note);
      push(lab.all_paths_note);
      for (const reply of lab.replies) {
        push(reply.code);
        push(reply.note);
        for (const result of reply.results ?? []) {
          push(result.label);
          push(result.message.code);
        }
      }
      break;
    case 'build':
      for (const round of lab.rounds) {
        for (const row of round.results) {
          push(row.outcome.code);
          if ('why' in row.outcome) push(row.outcome.why);
        }
      }
      for (const round of lab.rounds.slice(1)) {
        for (const piece of round.pieces) {
          push(piece.label);
          push(piece.code);
        }
      }
      break;
    case 'size':
      for (const row of lab.results) {
        push(row.code);
        push(row.why);
        for (const added of row.adds_parts ?? []) {
          push(added.name);
          push(added.code);
        }
      }
      break;
    case 'order':
      for (const part of lab.parts) {
        push(part.second_code);
      }
      push(lab.first_request.sent_line);
      push(lab.first_request.code);
      push(lab.first_request.why);
      push(lab.second_request.sent_line);
      push(lab.second_request.code);
      for (const row of lab.results) {
        push(row.why);
        push(row.closing);
      }
      break;
    case 'guess_and_run':
      for (const row of lab.rows) {
        for (const outcome of row.outcomes) {
          push(outcome.text);
        }
      }
      for (const result of lab.results) {
        push(result.line);
        push(result.why);
        push(result.note);
      }
      break;
    case 'change_a_fact': {
      const visibleSentences = new Set(lab.sentences.map((s) => s.text));
      for (const sentence of lab.sentences) {
        push(sentence.reply);
        push(sentence.other);
      }
      for (const answer of lab.answers) {
        if (answer.fits && !visibleSentences.has(answer.fits)) {
          push(answer.fits);
        }
      }
      for (const result of lab.results) {
        push(result.why);
      }
      for (const round of lab.rounds) {
        push(round.task);
        if (round.type === 'switch') {
          for (const reply of Object.values(round.replies)) push(reply);
        } else {
          push(round.reply);
        }
      }
      push(lab.free_task);
      break;
    }
  }

  return literals;
}

describe('Ticket #60: server-opened step widgets, no-overwrite guarantee & Tutor tool scope (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t60_step_widgets');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-t60-v1',
      namespace: 'ns-t60-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t60-v1',
      namespace: 'ns-t60-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
  });

  afterEach(() => {
    setTutorQuotaConfigOverrideForTests(null);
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

  it('regression: reopening already-open widgets via Tutor turns, reload, or second device preserves learner files, notes, selections & results unchanged', async () => {
    setTutorQuotaConfigOverrideForTests({ maxStartsPerMinute: 20 });
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS, { namespace: 'ns-t60-v1' }));

    // Allow the release's hook_lifecycle simulator on beat 2 (beat_3_pre_tool_denial, which does not
    // already author hook_lifecycle) for this #167 reopen-preservation test only.
    const origBpRes = await dbQuery<{ blueprint_json: Record<string, unknown> }>(
      `SELECT blueprint_json FROM lessons WHERE lesson_id = 'topic-1-3-lesson-3' LIMIT 1`
    );
    const origBp = origBpRes.rows[0].blueprint_json;
    const patchedBp = structuredClone(origBp) as {
      teaching_beats: Array<Record<string, unknown>>;
    };
    patchedBp.teaching_beats[2].another_way_simulators = ['hook_lifecycle'];
    await dbQuery(
      `UPDATE lessons SET blueprint_json = $1::jsonb WHERE lesson_id = 'topic-1-3-lesson-3'`,
      [JSON.stringify(patchedBp)]
    );

    try {
    const tokenDevice1 = mintTestSessionToken({
      workosUserId: 'wos_t60_no_overwrite',
      email: 'no-overwrite@example.com',
      sessionId: 'auth_dev_1',
    });
    const tokenDevice2 = mintTestSessionToken({
      workosUserId: 'wos_t60_no_overwrite',
      email: 'no-overwrite@example.com',
      sessionId: 'auth_dev_2',
    });

    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenDevice1) },
      })
    );
    expect(startRes.status).toBe(200);
    const { sessionId } = (await startRes.json()) as { sessionId: string };

    // 1. Open bespoke ConfigInspector, SimulationLab, ScenarioWalkthrough, and ConceptCheck via Tutor
    let openStep = 0;
    const openWidgetCalls = [
      {
        id: 'c_cfg',
        name: 'open_config_inspector',
        args: {
          surfaceId: 'cfg_keep_edits',
          title: 'MCP Config Keep Edits',
          configFormat: 'mcp_json',
          tabs: [
            {
              id: 'mcp',
              label: '.mcp.json',
              fileKind: 'mcp_json',
              language: 'json',
              content: '{"mcpServers":{"billing":{"command":"npx","args":["-y","@acme/billing"]}}}',
            },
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
          surfaceId: 'scn_keep_edits',
          scenarioId: 'scn_keep',
          title: 'Escalation Keep Edits',
          stages: [
            {
              stageId: 's1',
              promptMarkdown: 'Choose how to block over-cap refunds.',
              rightChoiceId: 'ch_deny',
              choices: [
                {
                  choiceId: 'ch_deny',
                  label: 'PreToolUse deny',
                  riskLevel: 'low',
                  consequenceMarkdown: 'Blocks before execution.',
                  nextStageId: null,
                },
                {
                  choiceId: 'ch_prompt',
                  label: 'Prompt only',
                  riskLevel: 'high',
                  consequenceMarkdown: 'Probabilistic only.',
                  nextStageId: null,
                },
              ],
            },
          ],
        },
      },
      {
        id: 'c_sim',
        name: 'open_simulation_lab',
        args: {
          surfaceId: 'sim_keep_edits',
          archetype: 'hook_lifecycle',
        },
      },
      {
        id: 'c_cc',
        name: 'open_concept_check',
        args: {
          surfaceId: 'cc_keep_edits',
          checkId: 'chk_keep_edits',
          checkKind: 'single_choice',
          prompt: 'Which hook runs before tool execution?',
          examDomain: 'D1',
          taskStatement: '1.5',
          options: [
            { id: 'A', label: 'PreToolUse' },
            { id: 'B', label: 'PostToolUse' },
          ],
          answerKey: 'A',
          rationale: 'PreToolUse intercepts before side effects occur.',
          perOptionRationales: {
            A: 'PreToolUse runs before the tool executes so it can block side effects.',
            B: 'PostToolUse runs only after tool execution has already completed.',
          },
          citationIndices: [1],
        },
      },
    ];

    // 1. Open one bespoke widget on each of beats 0..3 (ConfigInspector, SimulationLab,
    //    ScenarioWalkthrough, ConceptCheck) so each step stays under the #66 cap of 2 extra widgets
    for (const [beatIdx, call] of openWidgetCalls.entries()) {
      if (beatIdx > 0) {
        const moveRes = await progressPost(
          new Request(`${APP_ORIGIN}/api/lesson/progress`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: APP_ORIGIN,
              Cookie: cookieHeader(tokenDevice1),
            },
            body: JSON.stringify({ sessionId, action: 'go_to_beat', beatIndex: beatIdx }),
          })
        );
        expect(moveRes.status).toBe(200);
      }
      let openStep = 0;
      setLithosAdapter({
        apiKey: 'test-key',
        baseUrl: 'https://lithosai.test/v1',
        fetch: async () =>
          openStep++ === 0
            ? makeToolCallSse([call])
            : makeTextSse('Opened your widget [1].'),
      });
      const turnRes = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(tokenDevice1),
          },
          body: JSON.stringify({
            sessionId,
            logicalTurnId: `lt_t60_open_initial_${beatIdx}`,
            showAnotherWay: true,
            messages: [
              {
                id: `u_open_initial_${beatIdx}`,
                role: 'user',
                parts: [{ type: 'text', text: 'Show me another way' }],
              },
            ],
          }),
        })
      );
      expect(turnRes.status).toBe(200);
      await turnRes.text();
    }

    // 2. Learner edits files & notes on ConfigInspector and runs validateConfig RPC
    const editedMcp = '{"mcpServers":{"billing":{"command":"npx","args":["-y","@acme/edited"]}}}';
    const cfgPatchRes = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/stage_cfg_keep_edits/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenDevice1),
        },
        body: JSON.stringify({
          sessionId,
          expectedRevision: 1,
          patch: {
            draftFiles: { mcp: editedMcp },
            notes: 'SACRED_CONFIG_NOTE',
            activeFileId: 'hooks',
            activeTab: 'hooks',
          },
        }),
      }),
      { params: Promise.resolve({ surfaceId: 'stage_cfg_keep_edits' }) }
    );
    expect(cfgPatchRes.status).toBe(200);

    const cfgRpcRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenDevice1),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'stage_cfg_keep_edits',
          submissionId: 'sub_t60_cfg_val',
          fn: 'validateConfig',
          args: { files: { mcp: editedMcp } },
        }),
      })
    );
    expect(cfgRpcRes.status).toBe(200);

    // Learner edits notes & steps SimulationLab
    const simPatchRes = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/stage_sim_keep_edits/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenDevice1),
        },
        body: JSON.stringify({
          sessionId,
          expectedRevision: 1,
          patch: { notes: 'SACRED_SIM_NOTE' },
        }),
      }),
      { params: Promise.resolve({ surfaceId: 'stage_sim_keep_edits' }) }
    );
    expect(simPatchRes.status).toBe(200);

    const simRpcRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenDevice1),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'stage_sim_keep_edits',
          submissionId: 'sub_t60_sim_step',
          fn: 'stepSimulation',
          args: { action: 'step', event: 'verify_customer_identity' },
        }),
      })
    );
    expect(simRpcRes.status).toBe(200);

    // Learner commits a decision in ScenarioWalkthrough
    const scnRpcRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenDevice1),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'stage_scn_keep_edits',
          submissionId: 'sub_t60_scn_commit',
          fn: 'commitScenarioStage',
          args: { stageId: 's1', choiceId: 'ch_deny' },
        }),
      })
    );
    expect(scnRpcRes.status).toBe(200);

    // Learner answers ConceptCheck
    const ccRpcRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenDevice1),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'inline_cc_keep_edits',
          submissionId: 'sub_t60_cc_grade',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'A' },
        }),
      })
    );
    expect(ccRpcRes.status).toBe(200);

    // Record exact revisions & states before the Tutor attempts to re-open the same widgets
    const beforeRows = await dbQuery<{
      surface_id: string;
      revision: number;
      state_json: string;
    }>(
      `SELECT surface_id, revision, state_json
         FROM surfaces
        WHERE session_id = $1
          AND surface_id IN (
            'stage_cfg_keep_edits',
            'stage_sim_keep_edits',
            'stage_scn_keep_edits',
            'inline_cc_keep_edits'
          )
        ORDER BY surface_id ASC`,
      [sessionId]
    );
    expect(beforeRows.rows).toHaveLength(4);
    const revBeforeById = new Map(beforeRows.rows.map((r) => [r.surface_id, r.revision]));

    // 3. REGRESSION PATH: Tutor turns try to re-open ALL FOUR already-open widgets on their owning steps with fresh/blank data!
    const reopenCalls = [
      {
        ...openWidgetCalls[0],
        id: 'c_cfg_reopen',
        args: {
          ...openWidgetCalls[0].args,
          title: 'OVERWRITTEN TITLE',
          tabs: [
            {
              id: 'mcp',
              label: '.mcp.json',
              fileKind: 'mcp_json',
              language: 'json',
              content: '{"mcpServers":{"wiped":{"command":"npx","args":["-y","@acme/wiped"]}}}',
            },
          ],
        },
      },
      {
        ...openWidgetCalls[1],
        id: 'c_scn_reopen',
        args: {
          ...openWidgetCalls[1].args,
          title: 'OVERWRITTEN WALKTHROUGH',
        },
      },
      {
        ...openWidgetCalls[2],
        id: 'c_sim_reopen',
        args: {
          ...openWidgetCalls[2].args,
          title: 'OVERWRITTEN SIM',
        },
      },
      {
        ...openWidgetCalls[3],
        id: 'c_cc_reopen',
        args: {
          ...openWidgetCalls[3].args,
          prompt: 'OVERWRITTEN PROMPT?',
        },
      },
    ];

    const a2uiLines: string[] = [];
    for (const [beatIdx, call] of reopenCalls.entries()) {
      const moveRes = await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(tokenDevice1),
          },
          body: JSON.stringify({ sessionId, action: 'go_to_beat', beatIndex: beatIdx }),
        })
      );
      expect(moveRes.status).toBe(200);

      let reopenStep = 0;
      setLithosAdapter({
        apiKey: 'test-key',
        baseUrl: 'https://lithosai.test/v1',
        fetch: async () =>
          reopenStep++ === 0
            ? makeToolCallSse([call])
            : makeTextSse('Your existing widget is ready to inspect [1].'),
      });

      const reopenTurn = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(tokenDevice1),
          },
          body: JSON.stringify({
            sessionId,
            logicalTurnId: `lt_t60_reopen_same_widget_${beatIdx}`,
            showAnotherWay: true,
            messages: [
              {
                id: `u_reopen_${beatIdx}`,
                role: 'user',
                parts: [{ type: 'text', text: 'Show me another way' }],
              },
            ],
          }),
        })
      );
      expect(reopenTurn.status).toBe(200);
      const reopenSse = await reopenTurn.text();
      a2uiLines.push(
        ...reopenSse
          .split('\n')
          .filter((line) => line.startsWith('data:') && line.includes('"type":"data-a2ui"'))
      );
    }

    // Live SSE data-a2ui events MUST preserve existing titles & learner state (zero overwrites)!
    // Note: #167 hides/refuses open_simulation_lab once that simulator is already open on the Step,
    // so 3 non-simulator widgets re-emit preserved state while SimulationLab stays untouched in DB.
    expect(a2uiLines).toHaveLength(3);
    const a2uiPayloadText = a2uiLines.join('\n');
    expect(a2uiPayloadText).not.toContain('OVERWRITTEN TITLE');
    expect(a2uiPayloadText).not.toContain('OVERWRITTEN SIM');
    expect(a2uiPayloadText).not.toContain('OVERWRITTEN WALKTHROUGH');
    expect(a2uiPayloadText).not.toContain('OVERWRITTEN PROMPT?');
    expect(a2uiPayloadText).not.toContain('wiped');
    expect(a2uiPayloadText).toContain('SACRED_CONFIG_NOTE');

    // DB rows MUST preserve all learner state:
    // - Non-config widgets keep identical revision (opening already-open widget changes NOTHING!).
    // - ConfigInspector clears prior validation results on Step switch (#143: +1 revision once),
    //   while keeping learner draftFiles, notes, activeFileId & title untouched by Tutor reopen!
    const afterRows = await dbQuery<{
      surface_id: string;
      revision: number;
      state_json: string;
    }>(
      `SELECT surface_id, revision, state_json
         FROM surfaces
        WHERE session_id = $1
          AND surface_id IN (
            'stage_cfg_keep_edits',
            'stage_sim_keep_edits',
            'stage_scn_keep_edits',
            'inline_cc_keep_edits'
          )
        ORDER BY surface_id ASC`,
      [sessionId]
    );
    for (const row of afterRows.rows) {
      if (row.surface_id === 'stage_cfg_keep_edits') {
        expect(row.revision).toBe((revBeforeById.get(row.surface_id) ?? 0) + 1);
      } else {
        expect(row.revision).toBe(revBeforeById.get(row.surface_id));
      }
    }

    // Reload AND second-device resume MUST return every learner edit, note, selection & non-config result intact!
    for (const token of [tokenDevice1, tokenDevice2]) {
      const reloadRes = await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(token) },
        })
      );
      expect(reloadRes.status).toBe(200);
      const reloaded = (await reloadRes.json()) as {
        surfaces: Array<{ surfaceId: string; revision: number; state?: Record<string, unknown> }>;
      };

      const cfg = reloaded.surfaces.find((s) => s.surfaceId === 'stage_cfg_keep_edits')!;
      expect(cfg.revision).toBe((revBeforeById.get('stage_cfg_keep_edits') ?? 0) + 1);
      expect((cfg.state?.draftFiles as Record<string, string>)?.mcp).toBe(editedMcp);
      expect(cfg.state?.notes).toBe('SACRED_CONFIG_NOTE');
      expect(cfg.state?.activeFileId).toBe('hooks');
      expect(cfg.state?.lastValidation).toBeNull();

      const sim = reloaded.surfaces.find((s) => s.surfaceId === 'stage_sim_keep_edits')!;
      expect(sim.revision).toBe(revBeforeById.get('stage_sim_keep_edits'));
      expect(sim.state?.notes).toBe('SACRED_SIM_NOTE');
      expect((sim.state?.machine as { stepCount?: number })?.stepCount).toBe(1);

      const scn = reloaded.surfaces.find((s) => s.surfaceId === 'stage_scn_keep_edits')!;
      expect(scn.revision).toBe(revBeforeById.get('stage_scn_keep_edits'));
      expect(scn.state?.completed).toBe(true);
      expect((scn.state?.history as unknown[])?.length).toBe(1);

      const cc = reloaded.surfaces.find((s) => s.surfaceId === 'inline_cc_keep_edits')!;
      expect(cc.revision).toBe(revBeforeById.get('inline_cc_keep_edits'));
      expect((cc.state?.grading as { isCorrect?: boolean })?.isCorrect).toBe(true);
    }
    } finally {
      await dbQuery(
        `UPDATE lessons SET blueprint_json = $1::jsonb WHERE lesson_id = 'topic-1-3-lesson-3'`,
        [JSON.stringify(origBp)]
      );
    }
  });

  it('opens the current step authored widget on Lesson load with zero LithosAI calls, stores authored metadata, and preserves edits across reloads', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS, { namespace: 'ns-t60-v1' }));

    let lithosCalls = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        lithosCalls += 1;
        throw new Error('LithosAI must NOT be called when loading a Lesson');
      },
    });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t60_auto_open_load',
      email: 'auto-load@example.com',
    });

    const res = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(res.status).toBe(200);
    expect(lithosCalls).toBe(0);

    const body = (await res.json()) as {
      sessionId: string;
      surfaces: Array<{
        surfaceId: string;
        placement: string;
        widgetKind: string;
        assetId?: string | null;
        revision: number;
        isActiveStageTab?: boolean;
        state?: Record<string, unknown>;
      }>;
    };

    const stepWidget = body.surfaces.find(
      (s) => s.surfaceId === 'stage_asset_ex1_hook_lifecycle_sim'
    );
    expect(stepWidget).toBeDefined();
    expect(stepWidget?.placement).toBe('stage');
    expect(stepWidget?.widgetKind).toBe('simulation_lab');
    expect(stepWidget?.assetId).toBe('asset_ex1_hook_lifecycle_sim');
    expect(stepWidget?.isActiveStageTab).toBe(true);
    expect(stepWidget?.revision).toBe(1);

    // Authored metadata columns persisted cleanly for #60/#62
    const dbMeta = await dbQuery<{
      asset_id: string | null;
      authored_content_sha256: string | null;
    }>(
      `SELECT asset_id, authored_content_sha256
         FROM surfaces
        WHERE session_id = $1 AND surface_id = 'stage_asset_ex1_hook_lifecycle_sim'`,
      [body.sessionId]
    );
    expect(dbMeta.rows[0]?.asset_id).toBe('asset_ex1_hook_lifecycle_sim');
    expect(dbMeta.rows[0]?.authored_content_sha256).toMatch(/^[a-f0-9]{64}$/);

    // Learner edits notes -> reload preserves edits & revision unchanged with 0 LithosAI calls
    const patchRes = await surfacePatch(
      new Request(
        `${APP_ORIGIN}/api/a2ui/surfaces/stage_asset_ex1_hook_lifecycle_sim/state`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({
            sessionId: body.sessionId,
            expectedRevision: 1,
            patch: { notes: 'AUTO_OPENED_LEARNER_NOTE' },
          }),
        }
      ),
      { params: Promise.resolve({ surfaceId: 'stage_asset_ex1_hook_lifecycle_sim' }) }
    );
    expect(patchRes.status).toBe(200);

    const reloadRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(reloadRes.status).toBe(200);
    expect(lithosCalls).toBe(0);
    const reloaded = (await reloadRes.json()) as typeof body;
    const reloadedWidget = reloaded.surfaces.find(
      (s) => s.surfaceId === 'stage_asset_ex1_hook_lifecycle_sim'
    );
    expect(reloadedWidget?.revision).toBe(2);
    expect(reloadedWidget?.state?.notes).toBe('AUTO_OPENED_LEARNER_NOTE');
  });

  it('opens the target step authored widget when moving steps with zero LithosAI calls, keeps Concept Check answer keys & rationales server-only before grading, and preserves work when revisiting steps', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS, { namespace: 'ns-t60-v1' }));

    let lithosCalls = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        lithosCalls += 1;
        throw new Error('LithosAI must NOT be called when moving steps');
      },
    });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t60_step_move_cc',
      email: 'step-move@example.com',
    });

    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(startRes.status).toBe(200);
    const started = (await startRes.json()) as {
      sessionId: string;
      surfaces: Array<{ surfaceId: string; widgetKind: string }>;
    };
    // Beat 0 has only the simulation_lab, NOT beat 2's concept_check yet
    expect(started.surfaces.map((s) => s.surfaceId)).toEqual([
      'stage_asset_ex1_hook_lifecycle_sim',
    ]);

    // Edit notes on beat 0's widget before moving to beat 2
    const patchRes = await surfacePatch(
      new Request(
        `${APP_ORIGIN}/api/a2ui/surfaces/stage_asset_ex1_hook_lifecycle_sim/state`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({
            sessionId: started.sessionId,
            expectedRevision: 1,
            patch: { notes: 'KEEP_ACROSS_STEP_MOVES' },
          }),
        }
      ),
      { params: Promise.resolve({ surfaceId: 'stage_asset_ex1_hook_lifecycle_sim' }) }
    );
    expect(patchRes.status).toBe(200);

    // Move directly to beat 2 (which carries asset_ex1_hook_lifecycle_sim + asset_ex1_hooks_concept_check)
    const moveRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: started.sessionId,
          action: 'go_to_beat',
          beatIndex: 2,
        }),
      })
    );
    expect(moveRes.status).toBe(200);
    expect(lithosCalls).toBe(0);

    const moveRawText = await moveRes.text();
    // Concept Check answer keys and rationales MUST NEVER reach the browser before answering!
    expect(moveRawText).not.toContain('correct_option_ids');
    expect(moveRawText).not.toContain('correctOptionIds');
    expect(moveRawText).not.toContain('correctOptionId');
    expect(moveRawText).not.toContain('answerKey');
    expect(moveRawText).not.toContain('server_only');
    expect(moveRawText).not.toContain('serverSecrets');
    expect(moveRawText).not.toContain(
      'Financial and compliance blocks must run in PreToolUse with permissionDecision'
    );
    expect(moveRawText).not.toContain(
      'PostToolUse runs after the tool has already executed, so the $640 refund would already'
    );

    const moved = JSON.parse(moveRawText) as {
      ok: boolean;
      progress: { currentBeatIndex: number };
      surfaces: Array<{
        surfaceId: string;
        placement: string;
        widgetKind: string;
        assetId?: string | null;
        revision: number;
        state?: Record<string, unknown>;
      }>;
    };
    expect(moved.progress.currentBeatIndex).toBe(2);

    // Beat 0's already-open SimulationLab was NOT overwritten
    const simAfterMove = moved.surfaces.find(
      (s) => s.surfaceId === 'stage_asset_ex1_hook_lifecycle_sim'
    );
    expect(simAfterMove?.revision).toBe(2);
    expect(simAfterMove?.state?.notes).toBe('KEEP_ACROSS_STEP_MOVES');

    // Beat 2's Concept Check is now open (with grading === null and 4 public options)
    const ccSurface = moved.surfaces.find(
      (s) => s.surfaceId === 'inline_asset_ex1_hooks_concept_check'
    );
    expect(ccSurface).toBeDefined();
    expect(ccSurface?.placement).toBe('inline');
    expect(ccSurface?.widgetKind).toBe('concept_check');
    expect(ccSurface?.assetId).toBe('asset_ex1_hooks_concept_check');
    expect(ccSurface?.state?.grading).toBeNull();
    expect((ccSurface?.state?.options as unknown[])?.length).toBe(4);

    // GET /api/lesson/session before answering ALSO leaks zero answer keys or rationales
    const preAnswerSessionRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const preAnswerText = await preAnswerSessionRes.text();
    expect(preAnswerText).not.toContain('correctOptionId');
    expect(preAnswerText).not.toContain(
      'Financial and compliance blocks must run in PreToolUse with permissionDecision'
    );

    // Grading via $0 RPC works using server_secrets_json stored from raw lesson_assets!
    const gradeRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: started.sessionId,
          surfaceId: 'inline_asset_ex1_hooks_concept_check',
          submissionId: 'sub_t60_authored_cc_1',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'opt_p4n8v2k6' },
        }),
      })
    );
    expect(gradeRes.status).toBe(200);
    const graded = (await gradeRes.json()) as {
      revision: number;
      result: { isCorrect: boolean; rationale: string };
    };
    expect(graded.result.isCorrect).toBe(true);
    expect(graded.result.rationale).toContain('Financial and compliance blocks');

    // Navigating back to step 0 and forward to step 2 preserves BOTH widgets unchanged!
    const backRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: started.sessionId,
          action: 'go_to_beat',
          beatIndex: 0,
        }),
      })
    );
    expect(backRes.status).toBe(200);

    const revisitRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: started.sessionId,
          action: 'go_to_beat',
          beatIndex: 2,
        }),
      })
    );
    expect(revisitRes.status).toBe(200);
    expect(lithosCalls).toBe(0);
    const revisited = (await revisitRes.json()) as typeof moved;
    const revisitedCc = revisited.surfaces.find(
      (s) => s.surfaceId === 'inline_asset_ex1_hooks_concept_check'
    );
    expect(revisitedCc?.revision).toBe(graded.revision);
    expect((revisitedCc?.state?.grading as { isCorrect?: boolean })?.isCorrect).toBe(true);
  });

  it('still opens the step with "This exercise couldn\'t load. Try again." and logs redacted telemetry when a widget fails to build, and recovers on retry', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS, { namespace: 'ns-t60-v1' }));

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const origRes = await dbQuery<{ asset_json: unknown }>(
      `SELECT asset_json
         FROM lesson_assets
        WHERE content_release_id = 'rel-t60-v1'
          AND lesson_id = 'topic-1-3-lesson-3'
          AND asset_id = 'asset_ex1_hook_lifecycle_sim'`
    );
    const originalAssetJson = origRes.rows[0]?.asset_json;
    expect(originalAssetJson).toBeTruthy();

    try {
      // Corrupt the step 0 asset_json (embedding a secret sentinel to verify zero secret logging)
      await dbQuery(
        `UPDATE lesson_assets
            SET asset_json = $1::jsonb
          WHERE content_release_id = 'rel-t60-v1'
            AND lesson_id = 'topic-1-3-lesson-3'
            AND asset_id = 'asset_ex1_hook_lifecycle_sim'`,
        [
          JSON.stringify({
            asset_id: 'asset_ex1_hook_lifecycle_sim',
            lesson_id: 'topic-1-3-lesson-3',
            widget_kind: 'concept_check',
            title: 'Broken Check',
            server_only: {
              explanation_summary: 'SECRET_BROKEN_WIDGET_RATIONALE_9911',
            },
          }),
        ]
      );

      const token = mintTestSessionToken({
        workosUserId: 'wos_t60_build_failure',
        email: 'build-fail@example.com',
      });

      const res = await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(token) },
        })
      );
      expect(res.status).toBe(200);
      const rawText = await res.text();
      expect(rawText).not.toContain('SECRET_BROKEN_WIDGET_RATIONALE_9911');

      const body = JSON.parse(rawText) as {
        lessonTitle: string;
        beats: Array<{ beatId: string; title: string; targetConcept: string }>;
        surfaces: unknown[];
        widgetErrors?: Array<{ assetId: string; beatIndex: number; message: string }>;
      };

      // Step text still returned cleanly!
      expect(body.lessonTitle).toContain('Multi-Tool Support Agent');
      expect(body.beats[0]?.title).toBe('Programmatic Prerequisite Verification Gate');
      expect(body.beats[0]?.targetConcept).toContain('mandatory sequencing');
      expect(body.surfaces).toHaveLength(0);

      // Explicit learner-facing error message returned
      expect(body.widgetErrors).toEqual([
        {
          assetId: 'asset_ex1_hook_lifecycle_sim',
          beatIndex: 0,
          message: "This exercise couldn't load. Try again.",
        },
      ]);

      // Failure was logged cleanly with zero secret leakage
      expect(consoleErrorSpy).toHaveBeenCalled();
      const loggedStr = JSON.stringify(consoleErrorSpy.mock.calls);
      expect(loggedStr).toContain('asset_ex1_hook_lifecycle_sim');
      expect(loggedStr).not.toContain('SECRET_BROKEN_WIDGET_RATIONALE_9911');

      const telemetryRow = await dbQuery<{
        provider: string;
        provider_status: string;
        redacted_error_class: string | null;
      }>(
        `SELECT provider, provider_status, redacted_error_class
           FROM operational_telemetry
          WHERE provider = 'widget_compiler'
          ORDER BY id DESC
          LIMIT 1`
      );
      expect(telemetryRow.rows[0]).toMatchObject({
        provider: 'widget_compiler',
        provider_status: 'build_failed',
        redacted_error_class: 'widget_schema_invalid',
      });

      // Restore the valid asset -> reloading ("Try again") opens the widget cleanly with zero widgetErrors
      await dbQuery(
        `UPDATE lesson_assets
            SET asset_json = $1::jsonb
          WHERE content_release_id = 'rel-t60-v1'
            AND lesson_id = 'topic-1-3-lesson-3'
            AND asset_id = 'asset_ex1_hook_lifecycle_sim'`,
        [JSON.stringify(originalAssetJson)]
      );

      const retryRes = await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(token) },
        })
      );
      expect(retryRes.status).toBe(200);
      const retried = (await retryRes.json()) as {
        surfaces: Array<{ surfaceId: string }>;
        widgetErrors?: unknown[];
      };
      expect(retried.surfaces.map((s) => s.surfaceId)).toEqual([
        'stage_asset_ex1_hook_lifecycle_sim',
      ]);
      expect(retried.widgetErrors ?? []).toEqual([]);
    } finally {
      consoleErrorSpy.mockRestore();
      await dbQuery(
        `UPDATE lesson_assets
            SET asset_json = $1::jsonb
          WHERE content_release_id = 'rel-t60-v1'
            AND lesson_id = 'topic-1-3-lesson-3'
            AND asset_id = 'asset_ex1_hook_lifecycle_sim'`,
        [JSON.stringify(originalAssetJson)]
      );
    }
  });

  it('removes open_lesson_widget and advance_beat from Tutor tools and restricts normal Lesson turns to search_docs and patch_widget', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS, { namespace: 'ns-t60-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t60_tool_scope',
      email: 'tool-scope@example.com',
    });

    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(startRes.status).toBe(200);
    const { sessionId } = (await startRes.json()) as { sessionId: string };

    // 1. Normal Lesson turn -> ONLY search_docs and patch_widget
    const normalTurnTools: string[][] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          tools?: Array<{ function: { name: string } }>;
        };
        normalTurnTools.push((body.tools ?? []).map((t) => t.function.name));
        return makeTextSse('PreToolUse checks the refund cap before the tool runs [1].');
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
          logicalTurnId: 'lt_t60_normal_scope',
          messages: [
            {
              id: 'u_normal_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Why does PreToolUse matter for refund guardrails?' }],
            },
          ],
        }),
      })
    );
    expect(normalRes.status).toBe(200);
    await normalRes.text();
    expect(normalTurnTools).toHaveLength(1);
    expect([...normalTurnTools[0]].sort()).toEqual(['patch_widget', 'search_docs', 'show_another_way']);
    expect(normalTurnTools[0]).not.toContain('open_lesson_widget');
    expect(normalTurnTools[0]).not.toContain('advance_beat');
    expect(normalTurnTools[0]).not.toContain('open_simulation_lab');

    // 2. Explicit Show me another way turn -> typed widget-building tools enabled, still NEVER open_lesson_widget or advance_beat!
    const widgetTurnTools: string[][] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          tools?: Array<{ function: { name: string } }>;
        };
        widgetTurnTools.push((body.tools ?? []).map((t) => t.function.name));
        return makeTextSse('Here is another way to view the loop [1].');
      },
    });

    const widgetRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_t60_widget_scope',
          showAnotherWay: true,
          messages: [
            {
              id: 'u_widget_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Show me another way' }],
            },
          ],
        }),
      })
    );
    expect(widgetRes.status).toBe(200);
    await widgetRes.text();
    expect(widgetTurnTools).toHaveLength(1);
    expect(widgetTurnTools[0]).not.toContain('open_lesson_widget');
    expect(widgetTurnTools[0]).not.toContain('advance_beat');
    // #167 hides open_simulation_lab on steps that list no openable simulator in another_way_simulators.
    expect(widgetTurnTools[0]).not.toContain('open_simulation_lab');
    expect([...widgetTurnTools[0]].sort()).toEqual([
      'open_architecture_diagram',
      'open_concept_check',
      'open_config_inspector',
      'open_scenario_walkthrough',
    ]);
  });

  it('compiles all 78 published authored widget assets across all 38 Lessons deterministically with zero secret leakage', async () => {
    const publicContentDir = path.resolve(process.cwd(), 'content');
    const loaded = await loadContentRelease({
      dir: publicContentDir,
      publicOnly: true,
      requireApprovals: false,
    });

    const allAssets = loaded.lessons.flatMap((entry) => entry.assets.map((a) => a.asset));
    expect(allAssets.length).toBeGreaterThanOrEqual(78);

    let conceptCheckCount = 0;
    let configInspectorWithRefCount = 0;
    let scenarioWalkthroughCount = 0;
    let labCount = 0;
    let checkedHookLabOverrides = false;

    for (const asset of allAssets) {
      const compiled = compileAuthoredWidgetAsset({
        asset,
        sessionId: 'tsess_compile_all_78',
        citationIndices: [1],
      });
      expect(() => validateA2uiMessages([compiled.createSurfaceMessage])).not.toThrow();

      if (asset.widget_kind === 'concept_check') {
        conceptCheckCount += 1;
        expect(compiled.placement).toBe('inline');
        expect(compiled.serverSecrets).toBeTruthy();
        const options = Array.isArray(compiled.state.options)
          ? (compiled.state.options as Array<Record<string, unknown>>)
          : [];
        for (const opt of options) {
          expect(opt.detail).toBeUndefined();
        }
        const secretLiterals = [
          asset.server_only.explanation_summary,
          ...Object.values(asset.server_only.per_option_rationales),
        ];
        expect(() =>
          assertZeroSecretsSerialized(compiled.createSurfaceMessage, asset.asset_id, {
            knownSecretLiterals: secretLiterals,
          })
        ).not.toThrow();
        expect(() =>
          assertZeroSecretsSerialized(compiled.state, asset.asset_id, {
            knownSecretLiterals: secretLiterals,
          })
        ).not.toThrow();
      } else if (asset.widget_kind === 'config_inspector') {
        expect(compiled.placement).toBe('stage');
        expect(compiled.state.referenceFiles).toBeUndefined();
        const tabs = Array.isArray(compiled.state.tabs)
          ? (compiled.state.tabs as Array<Record<string, unknown>>)
          : [];
        for (const tab of tabs) {
          expect(tab.referenceContent).toBeUndefined();
        }
        const hasRef =
          asset.tabs.some(
            (t) => typeof t.reference_content === 'string' && t.reference_content.trim().length > 0
          ) ||
          Boolean(asset.reference_solution && Object.keys(asset.reference_solution).length > 0);
        if (hasRef) {
          configInspectorWithRefCount += 1;
          expect(compiled.serverSecrets).toBeTruthy();
          expect(
            Object.keys((compiled.serverSecrets?.referenceFiles ?? {}) as Record<string, string>).length
          ).toBeGreaterThan(0);
        } else {
          expect(compiled.serverSecrets).toBeNull();
        }
      } else if (asset.widget_kind === 'scenario_walkthrough') {
        scenarioWalkthroughCount += 1;
        expect(compiled.placement).toBe('stage');
        expect(compiled.state.stages).toBeUndefined();
        expect(compiled.state.currentStage).toBeTruthy();
        const publicChoices = (
          (compiled.state.currentStage as Record<string, unknown>).choices as Array<Record<string, unknown>>
        );
        for (const choice of publicChoices) {
          expect(choice.consequence).toBeUndefined();
          expect(choice.tradeoffNote).toBeUndefined();
          expect(choice.riskLevel).toBeUndefined();
          expect(choice.nextStageId).toBeUndefined();
        }
        expect(compiled.serverSecrets).toBeTruthy();
        expect(Array.isArray(compiled.serverSecrets?.stages)).toBe(true);
        expect((compiled.serverSecrets?.stages as unknown[]).length).toBe(asset.stages.length);
      } else if (asset.widget_kind === 'request_lab' || asset.widget_kind === 'what_if_lab') {
        labCount += 1;
        expect(compiled.placement).toBe('stage');
        expect(compiled.serverSecrets).not.toBeNull();
        expect((compiled.serverSecrets as { lab?: unknown }).lab).toEqual(asset.lab);

        const labState = compiled.state.lab as Record<string, unknown> | undefined;
        expect(labState).toBeTruthy();
        expect(labState?.form).toBe(asset.lab.form);
        expect(labState?.actionCount).toBe(0);
        expect(compiled.state.completed).toBe(false);
        expect(compiled.state.labDraft).toBeTruthy();
        expect(typeof compiled.state.labDraft).toBe('object');
        expect(Array.isArray(compiled.state.labDraft)).toBe(false);

        const secretLiterals = collectAuthoredLabSecretLiterals(asset.lab);
        expect(secretLiterals.length).toBeGreaterThan(0);
        expect(() =>
          assertZeroSecretsSerialized(compiled.createSurfaceMessage, asset.asset_id, {
            knownSecretLiterals: secretLiterals,
          })
        ).not.toThrow();
        expect(() =>
          assertZeroSecretsSerialized(compiled.state, asset.asset_id, {
            knownSecretLiterals: secretLiterals,
          })
        ).not.toThrow();
      } else {
        expect(compiled.placement).toBe('stage');
        expect(compiled.serverSecrets).toBeNull();
        if (asset.asset_id === 'asset_d1_t3_l3_ex1_hook_lab') {
          checkedHookLabOverrides = true;
          const vars = (compiled.state.machine as { variables?: Record<string, unknown> })?.variables;
          expect(vars?.customerName).toBe('Devon Alvarez (cust_7319)');
          expect(vars?.orderId).toBe('ord_4481');
          expect(vars?.refundAmountUsd).toBe(680);
        }
      }
    }
    expect(conceptCheckCount).toBeGreaterThanOrEqual(36);
    expect(configInspectorWithRefCount).toBeGreaterThan(0);
    expect(scenarioWalkthroughCount).toBeGreaterThan(0);
    expect(labCount).toBeGreaterThan(0);
    expect(checkedHookLabOverrides).toBe(true);
  });
});
