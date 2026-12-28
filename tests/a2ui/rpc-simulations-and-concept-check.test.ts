import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  basicCatalog,
  Catalog,
  ComponentContext,
  MessageProcessor,
  type ComponentApi,
  type ProcessableMessage,
} from '@a2ui/web_core/v1_0';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { SimulationLabView, orderSimulationChoices } from '@/components/a2ui/widgets/SimulationLab';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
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
import { LITHOSAI_MODEL_ID, TUTOR_TURN_POLICY } from '@/lib/ai/lithosai';
import {
  ALL_SIMULATION_ARCHETYPES,
  createInitialSimulationMachineState,
  executeDeclarativeSimulationStep,
  SIMULATION_ARCHETYPE_TABLES,
} from '@/lib/a2ui/simulations';
import {
  applyLearnerDraftMerge,
  compileArchitectureDiagramSurface,
  compileConceptCheckSurface,
  compileConfigInspectorSurface,
  compileSimulationLabSurface,
  extractSurfaceState,
} from '@/lib/a2ui/server-compiler';
import { upsertProductionSurface } from '@/lib/a2ui/surface-store';
import type {
  ConceptCheckGradingResult,
  SimulationArchetype,
  SimulationMachineEventOption,
  SimulationMachineState,
} from '@/lib/contracts';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { POST as signOutPost } from '@/app/sign-out/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function makeTextSse(content: string, finishReason: 'stop' | 'length' = 'stop'): Response {
  const completionTokens =
    finishReason === 'length' ? TUTOR_TURN_POLICY.lesson_chat.maxCompletionTokens : 42;
  const chunks = [
    ...(content
      ? [
          {
            id: 'chatcmpl_r',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: LITHOSAI_MODEL_ID,
            choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
          },
        ]
      : []),
    {
      id: 'chatcmpl_r',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      usage: {
        prompt_tokens: 180,
        completion_tokens: completionTokens,
        total_tokens: 180 + completionTokens,
      },
    },
  ];
  return new Response(
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

describe('Deterministic $0 RPCs: 5 SimulationLab archetypes, 3 ConceptCheck kinds, atomic idempotency, 409 mismatch & decoupled Tutor retry (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t30_rpc');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-t30-rpc-v1',
      namespace: 'ns-t30-rpc-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t30-rpc-v1',
      namespace: 'ns-t30-rpc-v1',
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

  it('executes deterministic $0 stepSimulation across ALL FIVE CCA-F archetypes with step, branch/fault injection, reset & trace log', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: 'ns-t30-rpc-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t30_sim5',
      email: 'sim5@example.com',
    });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    // Verify all 5 canonical archetypes step forward, inject fault/branch, trace, and reset cleanly
    const faultPlan: Record<string, { prepEvents: string[]; faultEvent: string; expectedFaultState: string }> = {
      agentic_loop: {
        prepEvents: ['send_user_request'],
        faultEvent: 'inject_parse_text_antipattern',
        expectedFaultState: 'antipattern_violation',
      },
      hook_lifecycle: {
        prepEvents: ['verify_customer_identity', 'normalize_order_post_tool_use'],
        faultEvent: 'inject_prompt_only_refund',
        expectedFaultState: 'policy_violation',
      },
      tool_choice_router: {
        prepEvents: ['select_forced_tool'],
        faultEvent: 'inject_thinking_conflict',
        expectedFaultState: 'router_violation',
      },
      context_compaction: {
        prepEvents: ['append_verbose_tool_outputs'],
        faultEvent: 'inject_mutate_system_prefix',
        expectedFaultState: 'cache_busted',
      },
      validation_retry: {
        prepEvents: ['generate_candidate'],
        faultEvent: 'inject_misread_charge',
        expectedFaultState: 'misread_total_mismatch',
      },
    };

    for (const archetype of ALL_SIMULATION_ARCHETYPES) {
      const compiled = compileSimulationLabSurface({
        surfaceId: `sim_${archetype}`,
        useStagePrefix: true,
        archetype,
      });
      await upsertProductionSurface({
        sessionId,
        surfaceId: compiled.surfaceId,
        placement: 'stage',
        widgetKind: 'simulation_lab',
        title: compiled.title,
        createSurfaceMessage: compiled.createSurfaceMessage,
        state: compiled.state,
      });

      const plan = faultPlan[archetype];
      let stepSeq = 0;

      // 1. Step through prep events
      for (const ev of plan.prepEvents) {
        stepSeq += 1;
        const res = await rpcPost(
          new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: APP_ORIGIN,
              Cookie: cookieHeader(token),
            },
            body: JSON.stringify({
              sessionId,
              surfaceId: compiled.surfaceId,
              submissionId: `sub_${archetype}_${stepSeq}`,
              fn: 'stepSimulation',
              args: { action: 'step', event: ev },
            }),
          })
        );
        expect(res.status).toBe(200);
        const body = (await res.json()) as {
          idempotentReplay: boolean;
          result: SimulationMachineState;
        };
        expect(body.idempotentReplay).toBe(false);
        expect(body.result.tableVersion).toBe('1.0.0');
        expect(body.result.trace).toHaveLength(stepSeq);
      }

      // 2. Inject branch/fault event
      stepSeq += 1;
      const faultRes = await rpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({
            sessionId,
            surfaceId: compiled.surfaceId,
            submissionId: `sub_${archetype}_fault`,
            fn: 'stepSimulation',
            args: { action: 'inject', event: plan.faultEvent },
          }),
        })
      );
      expect(faultRes.status).toBe(200);
      const faultBody = (await faultRes.json()) as { result: SimulationMachineState };
      expect(faultBody.result.currentState).toBe(plan.expectedFaultState);
      expect(faultBody.result.passed).toBe(false);
      expect(faultBody.result.trace.at(-1)?.event).toBe(plan.faultEvent);

      // 3. Reset cleanly back to initial state
      const resetRes = await rpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({
            sessionId,
            surfaceId: compiled.surfaceId,
            submissionId: `sub_${archetype}_reset`,
            fn: 'stepSimulation',
            args: { action: 'reset' },
          }),
        })
      );
      expect(resetRes.status).toBe(200);
      const resetBody = (await resetRes.json()) as { result: SimulationMachineState };
      expect(resetBody.result.stepCount).toBe(0);
      expect(resetBody.result.trace).toEqual([]);
      expect(resetBody.result.isTerminal).toBe(false);
    }
  });

  it('grades ConceptCheck single_choice, multi_select, and spot_the_bug against server_secrets_json with excludedFromMastery: true and enforces atomic idempotency, 409 mismatch & decoupled Tutor retry', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: 'ns-t30-rpc-v1' }));

    const tokenA = mintTestSessionToken({
      workosUserId: 'wos_t30_cc_a',
      email: 'cc-a@example.com',
    });
    const tokenB = mintTestSessionToken({
      workosUserId: 'wos_t30_cc_b',
      email: 'cc-b@example.com',
    });

    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenA) },
      })
    );
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    // Create 3 inline ConceptChecks: single_choice, multi_select, spot_the_bug
    const ccSingle = compileConceptCheckSurface({
      surfaceId: 'cc_single',
      useInlinePrefix: true,
      checkId: 'chk_single',
      checkKind: 'single_choice',
      prompt: 'Which hook blocks process_refund over $500?',
      examDomain: 'D1',
      taskStatement: '1.5',
      options: [
        { id: 'A', label: 'PreToolUse deny' },
        { id: 'B', label: 'PostToolUse log' },
      ],
      answerKey: 'A',
      rationale: 'PreToolUse runs before execution and denies deterministically.',
      citationIndices: [1],
    });
    const ccMulti = compileConceptCheckSurface({
      surfaceId: 'cc_multi',
      useInlinePrefix: true,
      checkId: 'chk_multi',
      checkKind: 'multi_select',
      prompt: 'Select ALL required fields in a complete human escalation handoff.',
      examDomain: 'D1',
      taskStatement: '1.4',
      options: [
        { id: 'opt_cust', label: 'customerId' },
        { id: 'opt_root', label: 'rootCause' },
        { id: 'opt_meme', label: 'favoriteEmoji' },
      ],
      correctOptionIds: ['opt_cust', 'opt_root'],
      rationale: 'Escalation handoffs require customerId and rootCause, not decorative fields.',
      citationIndices: [1],
    });
    const ccBug = compileConceptCheckSurface({
      surfaceId: 'cc_bug',
      useInlinePrefix: true,
      checkId: 'chk_bug',
      checkKind: 'spot_the_bug',
      prompt: 'Spot the bug in this hook decision payload.',
      codeSnippet: '1: return {\n2:   hookEventName: "PostToolUse",\n3:   permissionDecision: "deny"\n4: };',
      codeLanguage: 'typescript',
      examDomain: 'D1',
      taskStatement: '1.5',
      options: [
        { id: 'line_2', label: 'Line 2 uses PostToolUse instead of PreToolUse' },
        { id: 'line_3', label: 'Line 3 spells deny wrong' },
      ],
      answerKey: 'line_2',
      rationale: 'PostToolUse executes after the tool already ran; blocking requires PreToolUse.',
      citationIndices: [1],
    });

    for (const cc of [ccSingle, ccMulti, ccBug]) {
      await upsertProductionSurface({
        sessionId,
        surfaceId: cc.surfaceId,
        placement: 'inline',
        widgetKind: 'concept_check',
        title: cc.title,
        createSurfaceMessage: cc.createSurfaceMessage,
        state: cc.state,
        serverSecrets: cc.serverSecrets as unknown as Record<string, unknown>,
      });
    }

    // Cross-learner & cross-origin checks on RPC
    const crossOrigin = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: ccSingle.surfaceId,
          submissionId: 'sub_xorigin',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'A' },
        }),
      })
    );
    expect(crossOrigin.status).toBe(403);

    const crossLearner = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenB),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: ccSingle.surfaceId,
          submissionId: 'sub_xlearner',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'A' },
        }),
      })
    );
    expect(crossLearner.status).toBe(404);
    expect(await crossLearner.json()).toEqual({ error: 'Session not found' });

    const missingSurface = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'missing-concept-check',
          submissionId: 'sub_missing_surface',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'A' },
        }),
      })
    );
    expect(missingSurface.status).toBe(404);
    expect(await missingSurface.json()).toEqual({
      error: 'Surface "missing-concept-check" not found',
    });

    // 1. Submit single_choice -> correct, excludedFromMastery: true, revision 1 -> 2
    const singleRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: ccSingle.surfaceId,
          submissionId: 'sub_single_1',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'A' },
        }),
      })
    );
    expect(singleRes.status).toBe(200);
    const singleBody = (await singleRes.json()) as {
      idempotentReplay: boolean;
      revision: number;
      result: ConceptCheckGradingResult;
    };
    expect(singleBody.idempotentReplay).toBe(false);
    expect(singleBody.revision).toBe(2);
    expect(singleBody.result.isCorrect).toBe(true);
    expect(singleBody.result.excludedFromMastery).toBe(true);

    // 2. Exact idempotent replay -> idempotentReplay: true, ZERO revision bump (stays 2!)
    const replayRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: ccSingle.surfaceId,
          submissionId: 'sub_single_1',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'A' },
        }),
      })
    );
    expect(replayRes.status).toBe(200);
    const replayBody = (await replayRes.json()) as {
      idempotentReplay: boolean;
      revision: number;
      result: ConceptCheckGradingResult;
    };
    expect(replayBody.idempotentReplay).toBe(true);
    expect(replayBody.revision).toBe(2);
    expect(replayBody.result).toEqual(singleBody.result);

    // 3. Mismatched payload reuse with same submissionId -> 409 submission_payload_mismatch!
    const mismatchRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: ccSingle.surfaceId,
          submissionId: 'sub_single_1',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'B' },
        }),
      })
    );
    expect(mismatchRes.status).toBe(409);
    expect((await mismatchRes.json()).error).toBe('submission_payload_mismatch');

    // 4. Submit multi_select (exact set match) & spot_the_bug
    const multiRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: ccMulti.surfaceId,
          submissionId: 'sub_multi_1',
          fn: 'checkConceptAnswer',
          args: { selectedOptionIds: ['opt_root', 'opt_cust'] },
        }),
      })
    );
    expect(multiRes.status).toBe(200);
    const multiBody = (await multiRes.json()) as { result: ConceptCheckGradingResult };
    expect(multiBody.result.isCorrect).toBe(true);
    expect(multiBody.result.excludedFromMastery).toBe(true);
    expect(multiBody.result.correctOptionIds?.sort()).toEqual(['opt_cust', 'opt_root']);

    const bugRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: ccBug.surfaceId,
          submissionId: 'sub_bug_1',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'line_3' },
        }),
      })
    );
    expect(bugRes.status).toBe(200);
    const bugBody = (await bugRes.json()) as { result: ConceptCheckGradingResult };
    expect(bugBody.result.isCorrect).toBe(false);
    expect(bugBody.result.correctOptionId).toBe('line_2');
    expect(bugBody.result.excludedFromMastery).toBe(true);

    // 5. Decoupled Tutor reply retry via logical_turn_id (NEVER re-runs committed submission!)
    let attempt = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        attempt += 1;
        if (attempt === 1) {
          return makeTextSse('Partial truncated reply...', 'length');
        }
        return makeTextSse('Nice work — PreToolUse blocks payouts deterministically [1].', 'stop');
      },
    });

    // Attempt 1 hits incomplete_length and links submission 'sub_single_1' -> logical_turn_id 'lt_for_single_1'
    const t1 = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          submissionId: 'sub_single_1',
          logicalTurnId: 'lt_for_single_1',
          messages: [{ id: 'u_sub', role: 'user', parts: [{ type: 'text', text: 'Discuss my concept check answer.' }] }],
        }),
      })
    );
    expect(t1.status).toBe(200);
    await t1.text();

    // Length-truncated usage must stay within TUTOR_MAX_COMPLETION_TOKENS so settlement records
    // verified settled usage instead of falling back to ceiling_retained.
    const t1Spend = await dbQuery<{ status: string; actual_completion_tokens: number | null }>(
      `SELECT status, actual_completion_tokens
         FROM spend_reservations
        WHERE session_id = $1 AND logical_turn_id = 'lt_for_single_1' AND attempt_number = 1`,
      [sessionId]
    );
    expect(t1Spend.rows[0]).toEqual({
      status: 'settled',
      actual_completion_tokens: 4_096,
    });

    // Trying to link a DIFFERENT logicalTurnId to the same committed submission -> 409!
    const badRelink = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          submissionId: 'sub_single_1',
          logicalTurnId: 'lt_different_turn',
          messages: [{ id: 'u_sub2', role: 'user', parts: [{ type: 'text', text: 'Different turn.' }] }],
        }),
      })
    );
    expect(badRelink.status).toBe(409);

    // Retry missing Tutor reply using the SAME logicalTurnId -> succeeds cleanly, surface revision stays 2!
    const t2 = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          submissionId: 'sub_single_1',
          logicalTurnId: 'lt_for_single_1',
          retry: true,
          messages: [],
        }),
      })
    );
    expect(t2.status).toBe(200);
    const t2Sse = await t2.text();
    expect(t2Sse).toContain('PreToolUse blocks payouts deterministically');

    const subRow = await dbQuery<{ resulting_revision: number; logical_turn_id: string }>(
      `SELECT resulting_revision, logical_turn_id FROM submissions WHERE session_id = $1 AND submission_id = 'sub_single_1'`,
      [sessionId]
    );
    expect(subRow.rows[0].resulting_revision).toBe(2);
    expect(subRow.rows[0].logical_turn_id).toBe('lt_for_single_1');

    const surfRow = await dbQuery<{ revision: number }>(
      `SELECT revision FROM surfaces WHERE session_id = $1 AND surface_id = $2`,
      [sessionId, ccSingle.surfaceId]
    );
    expect(surfRow.rows[0].revision).toBe(2); // NEVER re-executed!
  });

  it('executes warm unlocked RPC in at most 3 DB round trips (2 on replay or mismatch) and preserves the checkpoint response', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: 'ns-t30-rpc-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t30_rtt_probe',
      email: 'rtt@example.com',
      sessionId: 'sess_rtt_probe_1',
    });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(sessRes.status).toBe(200);
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    const compiled = compileSimulationLabSurface({
      surfaceId: 'sim_rtt_budget',
      useStagePrefix: true,
      archetype: 'hook_lifecycle',
    });
    await upsertProductionSurface({
      sessionId,
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: compiled.title,
      createSurfaceMessage: compiled.createSurfaceMessage,
      state: compiled.state,
    });

    const pool = await getDbPool();
    const recordQueries = async <T,>(
      fn: () => Promise<T>
    ): Promise<{ value: T; queries: string[]; transactionConnects: number }> => {
      const queries: string[] = [];
      let transactionConnects = 0;
      const origQuery = pool.query.bind(pool);
      const origConnect = pool.connect.bind(pool);

      const recordSql = (arg: unknown) => {
        const sql =
          typeof arg === 'string'
            ? arg
            : arg && typeof arg === 'object' && 'text' in arg
              ? String((arg as { text: unknown }).text)
              : '';
        queries.push(sql.replace(/\s+/g, ' ').trim());
      };

      (pool as unknown as { query: (...args: unknown[]) => unknown }).query = (
        ...args: unknown[]
      ) => {
        recordSql(args[0]);
        return (origQuery as (...a: unknown[]) => unknown)(...args);
      };
      (pool as unknown as { connect: (...args: unknown[]) => unknown }).connect = (
        ...args: unknown[]
      ) => {
        if (typeof args[0] === 'function') {
          return (origConnect as (...a: unknown[]) => unknown)(...args);
        }
        transactionConnects += 1;
        return (
          origConnect as (...a: unknown[]) => Promise<{
            query: (...qArgs: unknown[]) => unknown;
          }>
        )(...args).then((client) => {
          const origClientQuery = client.query.bind(client);
          client.query = (...qArgs: unknown[]) => {
            recordSql(qArgs[0]);
            return origClientQuery(...qArgs);
          };
          return client;
        });
      };

      try {
        const value = await fn();
        return { value, queries, transactionConnects };
      } finally {
        pool.query = origQuery;
        pool.connect = origConnect;
      }
    };

    const sendRpc = (args: Record<string, unknown> = {
      action: 'step',
      event: 'verify_customer_identity',
    }) =>
      rpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({
            sessionId,
            surfaceId: compiled.surfaceId,
            submissionId: 'sub_rtt_fresh_1',
            fn: 'stepSimulation',
            args,
          }),
        })
      );

    const fresh = await recordQueries(sendRpc);
    expect(fresh.value.status).toBe(200);
    const freshBody = (await fresh.value.json()) as {
      ok: boolean;
      idempotentReplay: boolean;
      revision: number;
      submissionId: string;
      surfaceId: string;
      fn: string;
      logicalTurnId: string | null;
      result: SimulationMachineState;
      surface: { revision: number; surfaceId: string };
    };
    expect(freshBody.ok).toBe(true);
    expect(freshBody.idempotentReplay).toBe(false);
    expect(freshBody.revision).toBe(2);
    expect(freshBody.submissionId).toBe('sub_rtt_fresh_1');
    expect(freshBody.surfaceId).toBe(compiled.surfaceId);
    expect(freshBody.fn).toBe('stepSimulation');
    expect(freshBody.logicalTurnId).toBeNull();
    expect(freshBody.surface.revision).toBe(2);
    expect(freshBody.result.stepCount).toBe(1);

    expect(fresh.queries.length).toBeLessThanOrEqual(3);
    expect(fresh.transactionConnects).toBe(0);
    expect(fresh.queries.some((q) => /^BEGIN\b/i.test(q))).toBe(false);
    expect(fresh.queries.some((q) => /^COMMIT\b/i.test(q))).toBe(false);

    const replay = await recordQueries(sendRpc);
    expect(replay.value.status).toBe(200);
    const replayBody = (await replay.value.json()) as typeof freshBody;
    expect(replayBody.idempotentReplay).toBe(true);
    expect(replayBody.revision).toBe(2);
    expect(replayBody.result).toEqual(freshBody.result);
    expect(replayBody.surface).toEqual(freshBody.surface);
    expect(replay.queries.length).toBeLessThanOrEqual(2);

    const mismatch = await recordQueries(() => sendRpc({ action: 'reset' }));
    expect(mismatch.value.status).toBe(409);
    expect(await mismatch.value.json()).toMatchObject({
      error: 'submission_payload_mismatch',
      submissionId: 'sub_rtt_fresh_1',
      surfaceId: compiled.surfaceId,
    });
    expect(mismatch.queries.length).toBeLessThanOrEqual(2);

    const signOut = await signOutPost(
      new Request(`${APP_ORIGIN}/sign-out`, {
        method: 'POST',
        headers: { Origin: APP_ORIGIN, Cookie: cookieHeader(token), Accept: 'application/json' },
      })
    );
    expect(signOut.status).toBe(200);
    const revoked = await recordQueries(sendRpc);
    expect(revoked.value.status).toBe(401);
    expect(await revoked.value.json()).toEqual({ error: 'Unauthorized' });
    expect(revoked.queries.length).toBeLessThanOrEqual(1);

    // Confirm exactly 1 submission row & revision stays 2
    const counts = await dbQuery<{ sub_count: string; rev: number }>(
      `SELECT
         (SELECT count(*)::text FROM submissions WHERE session_id = $1 AND submission_id = 'sub_rtt_fresh_1') AS sub_count,
         (SELECT revision FROM surfaces WHERE session_id = $1 AND surface_id = $2) AS rev`,
      [sessionId, compiled.surfaceId]
    );
    expect(Number(counts.rows[0].sub_count)).toBe(1);
    expect(counts.rows[0].rev).toBe(2);
  });

  it('enforces 403 assessment_lock_active before 404 (missing surface or session) and lazily expires overdue Mock Exams so RPC succeeds', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: 'ns-t30-rpc-v1' }));
    const clock = createFixedClock('2026-12-23T14:00:00.000Z');
    setServerClock(clock);

    const token = mintTestSessionToken({
      workosUserId: 'wos_t30_lock_expiry',
      email: 'lock-expiry@example.com',
      sessionId: 'sess_lock_expiry_1',
      ttlMs: 4 * 60 * 60 * 1000,
    });

    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(sessRes.status).toBe(200);
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    const compiled = compileSimulationLabSurface({
      surfaceId: 'sim_lock_expiry',
      useStagePrefix: true,
      archetype: 'hook_lifecycle',
    });
    await upsertProductionSurface({
      sessionId,
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: compiled.title,
      createSurfaceMessage: compiled.createSurfaceMessage,
      state: compiled.state,
    });

    // Start timed Mock Exam (120m window -> expires at 16:00:00.000Z)
    const startRes = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/mock-1-fixture/start`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: 'mock-1-fixture' }) }
    );
    expect([200, 201]).toContain(startRes.status);
    const { attemptId } = (await startRes.json()) as { attemptId: string };

    // Before expiry: 403 MUST take precedence over BOTH missing surface and missing session!
    clock.advanceMs(30 * 60 * 1000);

    const lockedExisting = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: compiled.surfaceId,
          submissionId: 'sub_locked_existing',
          fn: 'stepSimulation',
          args: { action: 'step', event: 'verify_customer_identity' },
        }),
      })
    );
    expect(lockedExisting.status).toBe(403);
    expect(await lockedExisting.json()).toMatchObject({
      error: 'assessment_lock_active',
      attemptId,
      formId: 'mock-1-fixture',
      formKind: 'mock_exam',
      resumeUrl: `/attempts/${attemptId}`,
    });

    const lockedMissingSurface = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'nonexistent-surface-while-locked',
          submissionId: 'sub_locked_missing_surface',
          fn: 'stepSimulation',
          args: { action: 'step' },
        }),
      })
    );
    expect(lockedMissingSurface.status).toBe(403);
    expect(await lockedMissingSurface.json()).toMatchObject({
      error: 'assessment_lock_active',
      attemptId,
      formId: 'mock-1-fixture',
      resumeUrl: `/attempts/${attemptId}`,
    });

    const lockedMissingSession = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId: 'nonexistent-session-while-locked',
          surfaceId: compiled.surfaceId,
          submissionId: 'sub_locked_missing_session',
          fn: 'stepSimulation',
          args: { action: 'step' },
        }),
      })
    );
    expect(lockedMissingSession.status).toBe(403);
    expect(await lockedMissingSession.json()).toMatchObject({
      error: 'assessment_lock_active',
      attemptId,
      formId: 'mock-1-fixture',
      resumeUrl: `/attempts/${attemptId}`,
    });

    // Advance past 120m expiry -> RPC lazily expires overdue mock and succeeds with HTTP 200!
    clock.set('2026-12-23T16:00:05.000Z');
    const afterExpiry = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: compiled.surfaceId,
          submissionId: 'sub_after_mock_expiry',
          fn: 'stepSimulation',
          args: { action: 'step', event: 'verify_customer_identity' },
        }),
      })
    );
    expect(afterExpiry.status).toBe(200);
    const afterExpiryBody = (await afterExpiry.json()) as {
      ok: boolean;
      idempotentReplay: boolean;
      revision: number;
      result: SimulationMachineState;
    };
    expect(afterExpiryBody.ok).toBe(true);
    expect(afterExpiryBody.idempotentReplay).toBe(false);
    expect(afterExpiryBody.revision).toBe(2);
    expect(afterExpiryBody.result.stepCount).toBe(1);

    const attemptRow = await dbQuery<{ status: string }>(
      `SELECT status FROM attempts WHERE id = $1`,
      [attemptId]
    );
    expect(attemptRow.rows[0].status).toBe('expired');
  });

  it('handles concurrent identical, conflicting, distinct, and cross-surface duplicate-submissionId RPC races atomically via FOR UPDATE fallback', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: 'ns-t30-rpc-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t30_concurrency',
      email: 'concurrency@example.com',
    });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    const simA = compileSimulationLabSurface({
      surfaceId: 'sim_race_a',
      useStagePrefix: true,
      archetype: 'hook_lifecycle',
    });
    const simB = compileSimulationLabSurface({
      surfaceId: 'sim_race_b',
      useStagePrefix: true,
      archetype: 'agentic_loop',
    });
    for (const sim of [simA, simB]) {
      await upsertProductionSurface({
        sessionId,
        surfaceId: sim.surfaceId,
        placement: 'stage',
        widgetKind: 'simulation_lab',
        title: sim.title,
        createSurfaceMessage: sim.createSurfaceMessage,
        state: sim.state,
      });
    }

    const sendRpc = (body: Record<string, unknown>) =>
      rpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify(body),
        })
      );

    // 1. Concurrent IDENTICAL RPCs -> exactly 1 executed, 1 replayed, revision 1 -> 2
    const [ident1, ident2] = await Promise.all([
      sendRpc({
        sessionId,
        surfaceId: simA.surfaceId,
        submissionId: 'sub_race_ident',
        fn: 'stepSimulation',
        args: { action: 'step', event: 'verify_customer_identity' },
      }),
      sendRpc({
        sessionId,
        surfaceId: simA.surfaceId,
        submissionId: 'sub_race_ident',
        fn: 'stepSimulation',
        args: { action: 'step', event: 'verify_customer_identity' },
      }),
    ]);
    expect(ident1.status).toBe(200);
    expect(ident2.status).toBe(200);
    const [identBody1, identBody2] = (await Promise.all([ident1.json(), ident2.json()])) as Array<{
      idempotentReplay: boolean;
      revision: number;
    }>;
    expect([identBody1.idempotentReplay, identBody2.idempotentReplay].sort()).toEqual([false, true]);
    expect(identBody1.revision).toBe(2);
    expect(identBody2.revision).toBe(2);

    // 2. Concurrent CONFLICTING RPCs (same submissionId, different args) -> 1 HTTP 200 + 1 HTTP 409, revision 2 -> 3
    const [conf1, conf2] = await Promise.all([
      sendRpc({
        sessionId,
        surfaceId: simA.surfaceId,
        submissionId: 'sub_race_conflict',
        fn: 'stepSimulation',
        args: { action: 'step', event: 'normalize_order_post_tool_use' },
      }),
      sendRpc({
        sessionId,
        surfaceId: simA.surfaceId,
        submissionId: 'sub_race_conflict',
        fn: 'stepSimulation',
        args: { action: 'reset' },
      }),
    ]);
    expect([conf1.status, conf2.status].sort()).toEqual([200, 409]);
    const surfRevAfterConf = await dbQuery<{ revision: number }>(
      `SELECT revision FROM surfaces WHERE session_id = $1 AND surface_id = $2`,
      [sessionId, simA.surfaceId]
    );
    expect(surfRevAfterConf.rows[0].revision).toBe(3);

    // 3. Concurrent DISTINCT RPCs on same surface -> both HTTP 200, revision 3 -> 5 (zero lost updates)
    const [dist1, dist2] = await Promise.all([
      sendRpc({
        sessionId,
        surfaceId: simA.surfaceId,
        submissionId: 'sub_race_distinct_1',
        fn: 'stepSimulation',
        args: { action: 'reset' },
      }),
      sendRpc({
        sessionId,
        surfaceId: simA.surfaceId,
        submissionId: 'sub_race_distinct_2',
        fn: 'stepSimulation',
        args: { action: 'reset' },
      }),
    ]);
    expect(dist1.status).toBe(200);
    expect(dist2.status).toBe(200);
    const [distBody1, distBody2] = (await Promise.all([dist1.json(), dist2.json()])) as Array<{
      revision: number;
    }>;
    expect([distBody1.revision, distBody2.revision].sort((a, b) => a - b)).toEqual([4, 5]);

    // 4. Concurrent CROSS-SURFACE duplicate submissionId -> 1 HTTP 200 + 1 HTTP 409, loser surface rolled back cleanly
    const [cross1, cross2] = await Promise.all([
      sendRpc({
        sessionId,
        surfaceId: simA.surfaceId,
        submissionId: 'sub_race_cross_surface',
        fn: 'stepSimulation',
        args: { action: 'step', event: 'verify_customer_identity' },
      }),
      sendRpc({
        sessionId,
        surfaceId: simB.surfaceId,
        submissionId: 'sub_race_cross_surface',
        fn: 'stepSimulation',
        args: { action: 'step', event: 'send_user_request' },
      }),
    ]);
    expect([cross1.status, cross2.status].sort()).toEqual([200, 409]);

    const bothRevs = await dbQuery<{ surface_id: string; revision: number }>(
      `SELECT surface_id, revision FROM surfaces WHERE session_id = $1 AND surface_id IN ($2, $3) ORDER BY surface_id`,
      [sessionId, simA.surfaceId, simB.surfaceId]
    );
    const revBySurface = new Map(bothRevs.rows.map((r) => [r.surface_id, r.revision]));
    // Exactly one of simA (5->6) or simB (1->2) advanced; the loser rolled back!
    const simAAdvanced = revBySurface.get(simA.surfaceId) === 6 && revBySurface.get(simB.surfaceId) === 1;
    const simBAdvanced = revBySurface.get(simA.surfaceId) === 5 && revBySurface.get(simB.surfaceId) === 2;
    expect(simAAdvanced !== simBAdvanced).toBe(true);
  });

  it('enforces single-submit ConceptCheck 409 guard (while allowing same-submissionId replay), spot_the_bug single-answer validation, multi-select draft merge precedence, opt.detail omission, draftFiles bounds, and unique ArchitectureDiagram IDs', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: 'ns-t30-rpc-v1' }));

    // 1. widgets-runtime-F1: selectedOptionIds wins over selectedOptionId regardless of key order
    const multiCompiled = compileConceptCheckSurface({
      surfaceId: 'cc_multi_draft',
      useInlinePrefix: true,
      checkId: 'chk_multi_draft',
      checkKind: 'multi_select',
      prompt: 'Pick all valid safeguards.',
      examDomain: 'D1',
      taskStatement: '1.2',
      options: [
        { id: 'opt_1', label: 'Scoped tool allowlist', detail: 'SPOILER_DETAIL_1' },
        { id: 'opt_2', label: 'Isolated context', detail: 'SPOILER_DETAIL_2' },
        { id: 'opt_3', label: 'Unrestricted shell', detail: 'SPOILER_DETAIL_3' },
      ],
      correctOptionIds: ['opt_1', 'opt_2'],
      rationale: 'Both scoped tools and isolated context are required.',
      citationIndices: [1],
    });

    // topic-3-3-lesson-2-F1: opt.detail must NEVER appear in public compiled ConceptCheck state/message
    expect(JSON.stringify(multiCompiled.createSurfaceMessage)).not.toContain('SPOILER_DETAIL_1');
    expect(JSON.stringify(multiCompiled.state)).not.toContain('SPOILER_DETAIL_2');

    const mergedMulti = applyLearnerDraftMerge(multiCompiled.createSurfaceMessage, {
      selectedOptionIds: ['opt_1', 'opt_2'],
      selectedOptionId: 'opt_1',
    });
    const mergedState = extractSurfaceState(mergedMulti);
    expect(mergedState.selectedOptionIds).toEqual(['opt_1', 'opt_2']);
    expect(mergedState.selectedOptionId).toBe('opt_1');

    // 2. widgets-runtime-F9: spot_the_bug must enforce exactly 1 correctOptionId at compile time
    expect(() =>
      compileConceptCheckSurface({
        surfaceId: 'cc_bug_two_keys',
        useInlinePrefix: true,
        checkId: 'chk_bug_two',
        checkKind: 'spot_the_bug',
        prompt: 'Spot the bug',
        codeSnippet: 'const x = 1;',
        examDomain: 'D1',
        taskStatement: '1.1',
        options: [
          { id: 'A', label: 'Line 1' },
          { id: 'B', label: 'Line 2' },
        ],
        correctOptionIds: ['A', 'B'],
        rationale: 'Exactly one bug exists in single-select spot_the_bug.',
        citationIndices: [],
      })
    ).toThrow(/spot_the_bug|single/i);

    // 3. prompt-injection-F7 & widgets-runtime-F13: draftFiles restricted to ConfigInspector declared tabs & bounded strings; baseline files rejected; non-string userInput rejected
    const simCompiled = compileSimulationLabSurface({
      surfaceId: 'sim_draft_bounds',
      useStagePrefix: true,
      archetype: 'agentic_loop',
    });
    expect(() =>
      applyLearnerDraftMerge(simCompiled.createSurfaceMessage, {
        draftFiles: { injected: 'x'.repeat(500) },
      })
    ).toThrow();

    const cfgCompiled = compileConfigInspectorSurface({
      surfaceId: 'cfg_draft_bounds',
      useStagePrefix: true,
      title: 'Draft Bounds',
      tabs: [{ id: 'mcp', label: '.mcp.json', content: '{"mcpServers":{}}' }],
    });
    expect(() =>
      applyLearnerDraftMerge(cfgCompiled.createSurfaceMessage, {
        files: { mcp: '{"hijack":true}' },
      })
    ).toThrow();
    expect(() =>
      applyLearnerDraftMerge(cfgCompiled.createSurfaceMessage, {
        draftFiles: { undeclared_tab: '{}' },
      })
    ).toThrow();
    expect(() =>
      applyLearnerDraftMerge(cfgCompiled.createSurfaceMessage, {
        draftFiles: { mcp: { nested: 1 } },
      })
    ).toThrow();
    expect(() =>
      applyLearnerDraftMerge(cfgCompiled.createSurfaceMessage, {
        draftFiles: { mcp: 'x'.repeat(20_001) },
      })
    ).toThrow();
    expect(() =>
      applyLearnerDraftMerge(simCompiled.createSurfaceMessage, {
        userInput: { nested: 'bad' },
      })
    ).toThrow();

    // 4. widgets-runtime-F13 sub-claim 1: ArchitectureDiagram rejects duplicate participant/message/edge IDs
    expect(() =>
      compileArchitectureDiagramSurface({
        surfaceId: 'arch_dup_part',
        title: 'Dup Participant',
        layout: 'sequence',
        participants: [
          { id: 'a', label: 'A', role: 'agent' },
          { id: 'a', label: 'A2', role: 'tool' },
        ],
        messages: [{ id: 'm1', from: 'a', to: 'a', label: 'self', kind: 'data' }],
      })
    ).toThrow(/unique|duplicate/i);
    expect(() =>
      compileArchitectureDiagramSurface({
        surfaceId: 'arch_dup_msg',
        title: 'Dup Message',
        layout: 'sequence',
        participants: [
          { id: 'a', label: 'A', role: 'agent' },
          { id: 'b', label: 'B', role: 'tool' },
        ],
        messages: [
          { id: 'm1', from: 'a', to: 'b', label: 'first', kind: 'data' },
          { id: 'm1', from: 'b', to: 'a', label: 'second', kind: 'data' },
        ],
      })
    ).toThrow(/unique|duplicate/i);
    expect(() =>
      compileArchitectureDiagramSurface({
        surfaceId: 'arch_dup_edge',
        title: 'Dup Edge',
        layout: 'dag_lr',
        nodes: [
          { id: 'a', label: 'A', role: 'agent' },
          { id: 'b', label: 'B', role: 'tool' },
        ],
        edges: [
          { id: 'e1', from: 'a', to: 'b', label: 'first', kind: 'data' },
          { id: 'e1', from: 'b', to: 'a', label: 'second', kind: 'data' },
        ],
      })
    ).toThrow(/unique|duplicate/i);

    // 5. mastery-grading-F2 & multi-tab-races-F5: single-submit ConceptCheck 409 guard + idempotent replay + spot_the_bug multi-selection 400
    const token = mintTestSessionToken({
      workosUserId: 'wos_cc_single_submit',
      email: 'cc-single-submit@example.com',
    });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    const ccBug = compileConceptCheckSurface({
      surfaceId: 'cc_single_guard_bug',
      useInlinePrefix: true,
      checkId: 'chk_single_guard_bug',
      checkKind: 'spot_the_bug',
      prompt: 'Spot the bug',
      codeSnippet: 'if (x > 500) allow();',
      examDomain: 'D1',
      taskStatement: '1.5',
      options: [
        { id: 'opt_1', label: 'Allows over-limit refund' },
        { id: 'opt_2', label: 'Uses > instead of >=' },
      ],
      answerKey: 'opt_1',
      rationale: 'Over-limit refunds must be denied, not allowed.',
      citationIndices: [1],
    });
    await upsertProductionSurface({
      sessionId,
      surfaceId: ccBug.surfaceId,
      placement: 'inline',
      widgetKind: 'concept_check',
      title: ccBug.title,
      createSurfaceMessage: ccBug.createSurfaceMessage,
      state: ccBug.state,
      serverSecrets: ccBug.serverSecrets as unknown as Record<string, unknown>,
    });

    // Submitting 2 options to spot_the_bug -> 400
    const twoSelRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: ccBug.surfaceId,
          submissionId: 'sub_bug_two_sel',
          fn: 'checkConceptAnswer',
          args: { selectedOptionIds: ['opt_1', 'opt_2'] },
        }),
      })
    );
    expect(twoSelRes.status).toBe(400);

    // First valid submission (wrong answer) -> 200, rev 2
    const firstRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: ccBug.surfaceId,
          submissionId: 'sub_guard_first',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'opt_2' },
        }),
      })
    );
    expect(firstRes.status).toBe(200);
    const firstBody = (await firstRes.json()) as {
      revision: number;
      result: ConceptCheckGradingResult;
    };
    expect(firstBody.revision).toBe(2);
    expect(firstBody.result.isCorrect).toBe(false);

    // Same submissionId replay -> 200 idempotentReplay: true, rev stays 2
    const sameReplay = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: ccBug.surfaceId,
          submissionId: 'sub_guard_first',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'opt_2' },
        }),
      })
    );
    expect(sameReplay.status).toBe(200);
    expect(((await sameReplay.json()) as { idempotentReplay: boolean }).idempotentReplay).toBe(true);

    // Distinct submissionId on already-graded ConceptCheck -> 409, grading & rev unchanged!
    const resubmitRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: ccBug.surfaceId,
          submissionId: 'sub_guard_second',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'opt_1' },
        }),
      })
    );
    expect(resubmitRes.status).toBe(409);

    const afterRow = await dbQuery<{ revision: number; state_json: string }>(
      `SELECT revision, state_json FROM surfaces WHERE session_id = $1 AND surface_id = $2`,
      [sessionId, ccBug.surfaceId]
    );
    expect(afterRow.rows[0].revision).toBe(2);
    const afterState = JSON.parse(afterRow.rows[0].state_json) as {
      grading: ConceptCheckGradingResult;
    };
    expect(afterState.grading.isCorrect).toBe(false);
    expect(afterState.grading.submissionId).toBe('sub_guard_first');
  });

  it('fixes all lesson-surfaced simulation state machines (agentic_loop retry/counters/maxIterations, hook_lifecycle authored scenario/ISO timestamp/config reset, tool_choice_router thinkingEnabled & copy, validation_retry quarantine copy)', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: 'ns-t30-rpc-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_sim_fixes',
      email: 'sim-fixes@example.com',
    });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    const callSimRpc = async (
      surfaceId: string,
      submissionId: string,
      args: Record<string, unknown>
    ) => {
      const res = await rpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({
            sessionId,
            surfaceId,
            submissionId,
            fn: 'stepSimulation',
            args,
          }),
        })
      );
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result: SimulationMachineState & {
          lastRun?: {
            passed: boolean;
            policyVerdict: string;
            steps: Array<{ phase: string; payloadSummary: string; detail: string }>;
          };
        };
        surface: { state?: Record<string, unknown> };
      };
    };

    // 1. agentic_loop: multi-turn counter increments, is_error retry loop, maxIterations cap, initialVariables preserved across reset, "returned to the user"
    const loopSim = compileSimulationLabSurface({
      surfaceId: 'sim_loop_fix',
      useStagePrefix: true,
      archetype: 'agentic_loop',
      initialVariables: { scenarioDomain: 'inventory_ops', maxIterations: 4 },
    });
    expect(loopSim.state.machine).toMatchObject({
      variables: expect.objectContaining({ scenarioDomain: 'inventory_ops', maxIterations: 4 }),
    });
    await upsertProductionSurface({
      sessionId,
      surfaceId: loopSim.surfaceId,
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: loopSim.title,
      createSurfaceMessage: loopSim.createSurfaceMessage,
      state: loopSim.state,
    });

    const s1 = await callSimRpc(loopSim.surfaceId, 'sub_loop_1', {
      action: 'step',
      event: 'send_user_request',
    });
    expect(s1.result.variables.iterations).toBe(1);

    await callSimRpc(loopSim.surfaceId, 'sub_loop_2', {
      action: 'step',
      event: 'model_returns_tool_use',
    });
    const s3 = await callSimRpc(loopSim.surfaceId, 'sub_loop_3', {
      action: 'inject',
      event: 'inject_tool_error',
    });
    expect(s3.result.variables.toolResultsAppended).toBe(1);
    expect(s3.result.availableEvents.map((e) => e.id)).toEqual([
      'model_retries_with_fixed_args',
      'model_reports_error_end_turn',
    ]);

    const s4 = await callSimRpc(loopSim.surfaceId, 'sub_loop_4', {
      action: 'step',
      event: 'model_retries_with_fixed_args',
    });
    expect(s4.result.currentState).toBe('tool_use_requested');
    expect(s4.result.variables.iterations).toBe(2);

    const s5 = await callSimRpc(loopSim.surfaceId, 'sub_loop_5', {
      action: 'step',
      event: 'execute_tool_success',
    });
    expect(s5.result.variables.toolResultsAppended).toBe(2);
    expect(s5.result.variables.iterations).toBe(3);

    // Finish cleanly and check "returned to the user" (not "learner")
    const s6 = await callSimRpc(loopSim.surfaceId, 'sub_loop_6', {
      action: 'step',
      event: 'model_returns_end_turn',
    });
    expect(s6.result.currentState).toBe('completed');
    expect(s6.result.trace.at(-1)?.detail).toContain('returned to the user');
    expect(s6.result.trace.at(-1)?.detail).not.toContain('returned to the learner');

    // Reset preserves authored initialVariables (scenarioDomain + maxIterations: 4)
    const sReset = await callSimRpc(loopSim.surfaceId, 'sub_loop_reset', { action: 'reset' });
    expect(sReset.result.variables.scenarioDomain).toBe('inventory_ops');
    expect(sReset.result.variables.maxIterations).toBe(4);
    expect(sReset.result.variables.iterations).toBe(0);

    // Loop until hitting maxIterations (4)
    await callSimRpc(loopSim.surfaceId, 'sub_cap_1', { action: 'step', event: 'send_user_request' }); // iter 1
    await callSimRpc(loopSim.surfaceId, 'sub_cap_2', { action: 'step', event: 'model_returns_tool_use' });
    await callSimRpc(loopSim.surfaceId, 'sub_cap_3', { action: 'step', event: 'execute_tool_success' }); // iter 2
    await callSimRpc(loopSim.surfaceId, 'sub_cap_4', { action: 'step', event: 'model_returns_tool_use' });
    await callSimRpc(loopSim.surfaceId, 'sub_cap_5', { action: 'step', event: 'execute_tool_success' }); // iter 3
    await callSimRpc(loopSim.surfaceId, 'sub_cap_6', { action: 'step', event: 'model_returns_tool_use' });
    const sCap = await callSimRpc(loopSim.surfaceId, 'sub_cap_7', { action: 'step', event: 'execute_tool_success' }); // iter 4 >= maxIterations
    expect(sCap.result.currentState).toBe('max_iterations_reached');
    expect(sCap.result.isTerminal).toBe(true);
    expect(sCap.result.passed).toBe(false);

    // 2. hook_lifecycle: Devon Alvarez ($680, ord_4481, cust_7319), accurate 2025-12-23T00:00:00Z timestamp, reset restores initial baseline config
    const devonSim = compileSimulationLabSurface({
      surfaceId: 'sim_devon_fix',
      useStagePrefix: true,
      archetype: 'hook_lifecycle',
      initialVariables: {
        customerName: 'Devon Alvarez (cust_7319)',
        customerId: 'cust_7319',
        orderId: 'ord_4481',
        refundAmountUsd: 680,
        policyLimitUsd: 500,
      },
      config: {
        requireIdentityGate: false,
        refundThresholdUsd: 1000,
        preToolUseAction: 'prompt_only',
        postToolUseNormalize: false,
        handoffFields: {
          customerId: true,
          rootCause: false,
          refundAmount: true,
          recommendedAction: false,
        },
        learnerNotes: '',
      },
    });
    const devonMachine0 = devonSim.state.machine as SimulationMachineState;
    expect(devonMachine0.currentStateLabel).toContain('$680');
    expect(devonMachine0.currentStateLabel).not.toContain('$640');
    expect(devonMachine0.variables.customerId).toBe('cust_7319');
    expect(devonMachine0.variables.orderId).toBe('ord_4481');
    expect(devonMachine0.variables.refundAmountUsd).toBe(680);

    await upsertProductionSurface({
      sessionId,
      surfaceId: devonSim.surfaceId,
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: devonSim.title,
      createSurfaceMessage: devonSim.createSurfaceMessage,
      state: devonSim.state,
    });

    const devonFail = await callSimRpc(devonSim.surfaceId, 'sub_devon_fail', {
      action: 'run_config',
      config: { requireIdentityGate: false },
    });
    expect(devonFail.result.lastRun?.passed).toBe(false);
    expect(devonFail.result.lastRun?.policyVerdict).toContain(
      "— the agent doesn't follow the policy yet"
    );
    expect(devonFail.result.lastRun?.steps[0]?.payloadSummary).toContain('Devon Alvarez');
    expect(devonFail.result.lastRun?.steps[0]?.payloadSummary).toContain('$680');
    expect(devonFail.result.lastRun?.policyVerdict).not.toContain('Maya Chen');

    const devonPass = await callSimRpc(devonSim.surfaceId, 'sub_devon_pass', {
      action: 'run_config',
      config: {
        requireIdentityGate: true,
        refundThresholdUsd: 500,
        preToolUseAction: 'deny_and_escalate',
        postToolUseNormalize: true,
        handoffFields: {
          customerId: true,
          rootCause: true,
          refundAmount: true,
          recommendedAction: true,
        },
        learnerNotes: 'checked',
      },
    });
    expect(devonPass.result.lastRun?.passed).toBe(true);
    const postStep = devonPass.result.lastRun?.steps.find((st) => st.phase === 'post_tool_use');
    expect(postStep?.payloadSummary).toContain('2025-12-23T00:00:00Z');
    expect(postStep?.detail).toContain('2025-12-23T00:00:00Z');
    expect(postStep?.detail).not.toContain('2025-12-22T20:00:00Z');

    const devonReset = await callSimRpc(devonSim.surfaceId, 'sub_devon_reset', { action: 'reset' });
    expect(devonReset.result.variables.customerId).toBe('cust_7319');
    expect(devonReset.result.variables.refundAmountUsd).toBe(680);
    expect(devonReset.surface.state?.lastRun).toBeNull();
    expect((devonReset.surface.state?.config as { requireIdentityGate: boolean }).requireIdentityGate).toBe(false);

    // 3. tool_choice_router: thinkingEnabled semantics & copy fixes
    const routerSim = compileSimulationLabSurface({
      surfaceId: 'sim_router_fix',
      useStagePrefix: true,
      archetype: 'tool_choice_router',
    });
    expect((routerSim.state.machine as SimulationMachineState).variables.thinkingEnabled).toBe(false);
    await upsertProductionSurface({
      sessionId,
      surfaceId: routerSim.surfaceId,
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: routerSim.title,
      createSurfaceMessage: routerSim.createSurfaceMessage,
      state: routerSim.state,
    });

    const autoStep = await callSimRpc(routerSim.surfaceId, 'sub_rt_auto', {
      action: 'step',
      event: 'select_auto',
    });
    expect(autoStep.result.variables.thinkingEnabled).toBe(false);

    await callSimRpc(routerSim.surfaceId, 'sub_rt_reset1', { action: 'reset' });
    const forcedStep = await callSimRpc(routerSim.surfaceId, 'sub_rt_forced', {
      action: 'step',
      event: 'select_forced_tool',
    });
    expect(forcedStep.result.variables.thinkingEnabled).toBe(false);
    expect(forcedStep.result.trace.at(-1)?.detail).toContain('strict: true');

    const forcedDone = await callSimRpc(routerSim.surfaceId, 'sub_rt_forced_ok', {
      action: 'step',
      event: 'confirm_forced_schema',
    });
    expect(forcedDone.result.variables.thinkingEnabled).toBe(false);
    expect(forcedDone.result.passed).toBe(true);

    await callSimRpc(routerSim.surfaceId, 'sub_rt_reset2', { action: 'reset' });
    await callSimRpc(routerSim.surfaceId, 'sub_rt_forced2', {
      action: 'step',
      event: 'select_forced_tool',
    });
    const conflictStep = await callSimRpc(routerSim.surfaceId, 'sub_rt_conflict', {
      action: 'inject',
      event: 'inject_thinking_conflict',
    });
    expect(conflictStep.result.currentState).toBe('router_violation');
    expect(conflictStep.result.variables.thinkingEnabled).toBe(true);
    expect(conflictStep.result.variables.toolInvoked).toBe(false);
    expect(conflictStep.result.trace.at(-1)?.detail).toContain('adaptive thinking');

    // 4. validation_retry: retry_fails_fallback removes leaked A2UI Tutor fallback text
    const valSim = compileSimulationLabSurface({
      surfaceId: 'sim_val_fix',
      useStagePrefix: true,
      archetype: 'validation_retry',
      initialVariables: { companyName: 'Helios Freight', manifestId: 'mf_902' },
    });
    await upsertProductionSurface({
      sessionId,
      surfaceId: valSim.surfaceId,
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: valSim.title,
      createSurfaceMessage: valSim.createSurfaceMessage,
      state: valSim.state,
    });
    await callSimRpc(valSim.surfaceId, 'sub_val_1', { action: 'step', event: 'generate_candidate' });
    await callSimRpc(valSim.surfaceId, 'sub_val_2', { action: 'inject', event: 'inject_schema_error' });
    const valFallback = await callSimRpc(valSim.surfaceId, 'sub_val_3', {
      action: 'inject',
      event: 'retry_fails_fallback',
    });
    expect(valFallback.result.trace.at(-1)?.summary).toContain('quarantine');
    expect(valFallback.result.trace.at(-1)?.detail).toContain('quarantine');
    expect(valFallback.result.trace.at(-1)?.detail).not.toContain('grounded prose');
    expect(valFallback.result.trace.at(-1)?.detail).not.toContain('surfaces/drafts');
  });
});

// ============================================================================
// Issue #100 — SimulationLab per-choice type labels without legend + ARIA/SR
// ============================================================================

/** The type a choice shows before it runs: a fault reads like any other step (#108). */
type ShownKind = 'normal' | 'branch';

const EXPECTED_KIND_LABEL: Record<ShownKind, string> = {
  normal: 'Step',
  branch: 'Branch',
};

function expectedShownKind(ev: SimulationMachineEventOption): ShownKind {
  return ev.kind === 'branch' && !ev.id.startsWith('inject_') ? 'branch' : 'normal';
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'");
}

function stripTagsExcludingSvg(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

function renderSimulationLabHtml(
  compiled: {
    surfaceId: string;
    createSurfaceMessage: Record<string, unknown>;
  },
  options?: { hideHeader?: boolean }
): string {
  const processor = new MessageProcessor<ComponentApi>(
    [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
    () => {},
    { version: '1.0', reportErrorsOnly: true }
  );
  try {
    processor.processMessages([compiled.createSurfaceMessage as unknown as ProcessableMessage]);
    const model = processor.getSurface(compiled.surfaceId);
    expect(model, `Surface ${compiled.surfaceId} failed to load`).toBeDefined();
    const ctx = new ComponentContext(model!, 'root');
    return renderToStaticMarkup(
      React.createElement(
        WidgetCallbacksContext.Provider,
        {
          value: {
            onDraftChange: () => {},
            onRunSimulation: () => {},
            onSubmitConceptCheck: () => {},
            onTriggerCheckpoint: () => {},
            isTutorStreaming: false,
            ...(options?.hideHeader !== undefined ? { hideHeader: options.hideHeader } : {}),
          },
        },
        React.createElement(SimulationLabView, { context: ctx })
      )
    );
  } finally {
    processor.dispose();
  }
}

function extractSpanById(html: string, id: string): { attrs: string; innerHtml: string } {
  const escapedId = escapeRegExpLiteral(id);
  const openTagMatch = html.match(new RegExp(`<span\\b([^>]*\\bid="${escapedId}"[^>]*)>`));
  expect(openTagMatch, `Expected <span id="${id}"> in rendered HTML`).not.toBeNull();

  const startIdx = openTagMatch!.index! + openTagMatch![0].length;
  let depth = 1;
  const tagRegex = /<\/?span\b[^>]*>/g;
  tagRegex.lastIndex = startIdx;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(html)) !== null) {
    if (match[0].startsWith('</span')) {
      depth -= 1;
      if (depth === 0) {
        return {
          attrs: openTagMatch![1],
          innerHtml: html.slice(startIdx, match.index),
        };
      }
    } else if (!match[0].endsWith('/>')) {
      depth += 1;
    }
  }
  throw new Error(`Unclosed <span id="${id}"> in HTML`);
}

function assertSimulationChoiceLabelsAndAria(params: {
  contextLabel: string;
  html: string;
  machine: SimulationMachineState;
}): void {
  const { contextLabel, html, machine } = params;

  // 1. Legend above choices MUST NOT exist on ANY state (single-choice, multi-choice, or terminal)
  expect(html, `${contextLabel}: must not render simulation-event-legend`).not.toContain(
    'data-testid="simulation-event-legend"'
  );
  expect(html, `${contextLabel}: must not render aria-label="Event types"`).not.toContain(
    'aria-label="Event types"'
  );

  // Unchanged core controls: Reset, Notes, Review with tutor
  expect(html, `${contextLabel}: must keep Reset button`).toContain('data-testid="sim-reset-button"');
  expect(html, `${contextLabel}: must keep Notes textarea`).toContain('data-testid="learner-notes"');
  expect(html, `${contextLabel}: must keep Review with tutor button`).toContain(
    'data-testid="sim-review-with-tutor"'
  );

  if (machine.trace.length > 0) {
    expect(html, `${contextLabel}: must keep trace timeline`).toContain(
      'data-testid="simulation-trace-timeline"'
    );
    expect(html, `${contextLabel}: must keep "Why" disclosure in trace`).toContain('>Why<span');
  }

  if (machine.isTerminal || machine.availableEvents.length === 0) {
    expect(html, `${contextLabel}: terminal state renders cue`).toContain(
      'data-testid="sim-terminal-cue"'
    );
    expect(html, `${contextLabel}: terminal state has no choices fieldset`).not.toContain(
      '<fieldset'
    );
    return;
  }

  // Non-terminal states keep Run event button & choices fieldset
  expect(html, `${contextLabel}: must keep Run event button`).toMatch(
    /data-testid="sim-step-button"[^>]*>Run event<\/button>/
  );

  const fieldsetMatch = html.match(/<fieldset\b[^>]*>([\s\S]*?)<\/fieldset>/);
  expect(fieldsetMatch, `${contextLabel}: expected choices <fieldset>`).not.toBeNull();
  const fieldsetHtml = fieldsetMatch![1];

  // Legend is strictly "What happens next?" with zero pre-choice type legend rows before the first choice
  const legendMatch = fieldsetHtml.match(/<legend\b[^>]*>([\s\S]*?)<\/legend>/);
  expect(legendMatch, `${contextLabel}: expected <legend>`).not.toBeNull();
  expect(stripTagsExcludingSvg(legendMatch![1])).toBe('What happens next?');

  const firstChoiceIdx = fieldsetHtml.indexOf('<label');
  expect(firstChoiceIdx).toBeGreaterThan(-1);
  const betweenLegendAndFirstChoice = stripTagsExcludingSvg(
    fieldsetHtml.slice(legendMatch!.index! + legendMatch![0].length, firstChoiceIdx)
  );
  expect(
    betweenLegendAndFirstChoice,
    `${contextLabel}: no legend text may appear between <legend> and the first choice`
  ).toBe('');

  // On single-choice normal states, "Step" appears strictly ONCE inside the entire fieldset (never duplicated above)
  if (machine.availableEvents.length === 1) {
    const onlyKind = expectedShownKind(machine.availableEvents[0]);
    const onlyLabel = EXPECTED_KIND_LABEL[onlyKind];
    const fieldsetVisibleText = stripTagsExcludingSvg(fieldsetHtml);
    const kindOccurrences = fieldsetVisibleText.match(new RegExp(`\\b${onlyLabel}\\b`, 'g')) ?? [];
    expect(
      kindOccurrences,
      `${contextLabel}: single-choice fieldset must contain "${onlyLabel}" exactly once, got text: ${fieldsetVisibleText}`
    ).toHaveLength(1);
    for (const otherKind of Object.values(EXPECTED_KIND_LABEL)) {
      if (otherKind !== onlyLabel) {
        expect(fieldsetVisibleText).not.toMatch(new RegExp(`\\b${otherKind}\\b`));
      }
    }
  }

  // Every choice <label> wraps <input type="radio">, has decorative aria-hidden SVG + visible non-hidden type label,
  // and cleanly wires aria-labelledby (label + kind) and optional aria-describedby (description)
  const labelMatches = Array.from(fieldsetHtml.matchAll(/<label\b([^>]*)>([\s\S]*?)<\/label>/g));
  expect(labelMatches).toHaveLength(machine.availableEvents.length);

  // Before a choice runs, nothing in the group names a fault or uses the colours for a bad result
  expect(stripTagsExcludingSvg(fieldsetHtml), contextLabel).not.toMatch(/\bfault\b/i);
  expect(fieldsetHtml, contextLabel).not.toMatch(/\b(?:text|bg|border)-(?:bad|warn|ok)\b/);
  expect(fieldsetHtml, contextLabel).not.toContain('data-event-kind="fault"');

  // Choices of one type look the same whether they are a fault or not
  const looksByKind = new Map<ShownKind, Set<string>>();

  const listedEvents = orderSimulationChoices(machine.availableEvents);
  const radioGroupNames = new Set<string>();

  for (let i = 0; i < listedEvents.length; i += 1) {
    const ev = listedEvents[i];
    const kind = expectedShownKind(ev);
    const expectedLabel = EXPECTED_KIND_LABEL[kind];
    const labelAttrs = labelMatches[i][1];
    const labelInner = labelMatches[i][2];

    expect(labelAttrs).toContain(`data-testid="sim-event-${ev.id}"`);
    expect(labelAttrs).toContain(`data-event-kind="${kind}"`);

    // Radio input wrapped inside <label>
    const inputMatch = labelInner.match(/<input\b([^>]*)\/?>/);
    expect(inputMatch, `${contextLabel} / ${ev.id}: missing <input> inside <label>`).not.toBeNull();
    const inputAttrs = inputMatch![1];
    expect(inputAttrs).toContain('type="radio"');
    expect(inputAttrs).toContain(`value="${ev.id}"`);

    // Single choice starts selected; >= 2 choices start unselected (#145)
    expect(/\bchecked\b/.test(inputAttrs), `${contextLabel} / ${ev.id}: selected`).toBe(
      listedEvents.length === 1 && i === 0
    );

    const nameMatch = inputAttrs.match(/\bname="([^"]+)"/);
    expect(nameMatch, `${contextLabel} / ${ev.id}: radio missing name`).not.toBeNull();
    radioGroupNames.add(nameMatch![1]);

    // Verify aria-labelledby references BOTH choice label and choice type label (in order)
    const labelledByMatch = inputAttrs.match(/\baria-labelledby="([^"]+)"/);
    expect(
      labelledByMatch,
      `${contextLabel} / ${ev.id}: radio must set aria-labelledby for label + type`
    ).not.toBeNull();
    const labelledByIds = labelledByMatch![1].trim().split(/\s+/);
    expect(labelledByIds).toHaveLength(2);

    const [titleSpanId, kindSpanId] = labelledByIds;
    const titleSpan = extractSpanById(labelInner, titleSpanId);
    const kindSpan = extractSpanById(labelInner, kindSpanId);

    // Neither the title span nor the type label span may be hidden from screen readers
    expect(titleSpan.attrs).not.toContain('aria-hidden="true"');
    expect(kindSpan.attrs).not.toContain('aria-hidden="true"');
    expect(kindSpan.attrs).toContain(`data-testid="sim-event-kind-${ev.id}"`);

    // Decorative icon inside type span MUST be aria-hidden="true"
    expect(kindSpan.innerHtml).toMatch(/<svg\b[^>]*\baria-hidden="true"[^>]*>/);

    // Visible text of type span (excluding aria-hidden SVG) MUST be strictly Step / Branch
    const kindVisibleText = stripTagsExcludingSvg(kindSpan.innerHtml);
    expect(kindVisibleText).toBe(expectedLabel);

    // Rail, badge colour and icon (the selected choice also has its own background)
    const rail = labelAttrs.match(/before:bg-[\w-]+/)?.[0];
    const badgeClass = kindSpan.attrs.match(/class="([^"]*)"/)?.[1];
    const icon = kindSpan.innerHtml.match(/<svg[\s\S]*?<\/svg>/)?.[0];
    looksByKind.set(
      kind,
      (looksByKind.get(kind) ?? new Set()).add(JSON.stringify([rail, badgeClass, icon]))
    );

    // Computed W3C AccName 1.2 accessible name includes both choice label and type label with a space separator
    const titleVisibleText = stripTagsExcludingSvg(titleSpan.innerHtml);
    expect(titleVisibleText).toBe(ev.label);
    const computedAccessibleName = `${titleVisibleText} ${kindVisibleText}`;
    expect(computedAccessibleName).toBe(`${ev.label} ${expectedLabel}`);

    // Verify aria-describedby references description span iff description is non-empty
    const describedByMatch = inputAttrs.match(/\baria-describedby="([^"]+)"/);
    if (ev.description && ev.description.trim().length > 0) {
      expect(
        describedByMatch,
        `${contextLabel} / ${ev.id}: non-empty description must be wired via aria-describedby`
      ).not.toBeNull();
      const descSpan = extractSpanById(labelInner, describedByMatch![1]);
      expect(descSpan.attrs).not.toContain('aria-hidden="true"');
      expect(stripTagsExcludingSvg(descSpan.innerHtml)).toBe(ev.description);
    } else {
      expect(
        describedByMatch,
        `${contextLabel} / ${ev.id}: empty description must not leave dangling aria-describedby`
      ).toBeNull();
    }
  }

  for (const [kind, looks] of looksByKind) {
    expect(looks.size, `${contextLabel}: every "${kind}" choice looks the same`).toBe(1);
  }

  // All radio choices in the fieldset share exactly one radio group name
  expect(radioGroupNames.size).toBe(1);
}

function stepToState(
  archetype: SimulationArchetype,
  events: Array<{ action: 'step' | 'inject'; event: string }>
): SimulationMachineState {
  let machine = createInitialSimulationMachineState(archetype);
  events.forEach((step, idx) => {
    machine = executeDeclarativeSimulationStep({
      archetype,
      currentMachine: machine,
      args: step,
      submissionId: `sub_i100_${archetype}_${idx + 1}`,
      nowIso: `2026-12-26T09:00:0${idx}Z`,
    }).machine;
  });
  return machine;
}

describe('Issue #100 — SimulationLab per-choice type labels without legend & screen-reader ARIA verification', () => {
  it('renders zero legend, non-duplicated single-choice "Step", and accessible per-choice icon + type labels across ALL 4 declarative archetypes in both single-choice and multi-choice states', () => {
    const scenarios: Array<{
      label: string;
      archetype: SimulationArchetype;
      expectedState: string;
      expectedCount: number;
      expectedKinds: Array<SimulationMachineEventOption['kind']>;
      path: Array<{ action: 'step' | 'inject'; event: string }>;
    }> = [
      // 1. agentic_loop (single-choice idle + multi-choice awaiting_model, tool_use_requested, tool_error_reported + terminal)
      {
        label: 'agentic_loop: idle (single-choice)',
        archetype: 'agentic_loop',
        expectedState: 'idle',
        expectedCount: 1,
        expectedKinds: ['normal'],
        path: [],
      },
      {
        label: 'agentic_loop: awaiting_model (multi-choice Step + 2 Branch + Fault)',
        archetype: 'agentic_loop',
        expectedState: 'awaiting_model',
        expectedCount: 4,
        expectedKinds: ['normal', 'branch', 'branch', 'fault'],
        path: [{ action: 'step', event: 'send_user_request' }],
      },
      {
        label: 'agentic_loop: truncated_tool_use (multi-choice Step + Branch + Fault)',
        archetype: 'agentic_loop',
        expectedState: 'truncated_tool_use',
        expectedCount: 3,
        expectedKinds: ['normal', 'branch', 'fault'],
        path: [
          { action: 'step', event: 'send_user_request' },
          { action: 'step', event: 'model_returns_max_tokens' },
        ],
      },
      {
        label: 'agentic_loop: tool_use_requested (multi-choice Step + Fault)',
        archetype: 'agentic_loop',
        expectedState: 'tool_use_requested',
        expectedCount: 2,
        expectedKinds: ['normal', 'fault'],
        path: [
          { action: 'step', event: 'send_user_request' },
          { action: 'step', event: 'model_returns_tool_use' },
        ],
      },
      {
        label: 'agentic_loop: tool_error_reported (multi-choice Step + Branch)',
        archetype: 'agentic_loop',
        expectedState: 'tool_error_reported',
        expectedCount: 2,
        expectedKinds: ['normal', 'branch'],
        path: [
          { action: 'step', event: 'send_user_request' },
          { action: 'step', event: 'model_returns_tool_use' },
          { action: 'inject', event: 'inject_tool_error' },
        ],
      },
      {
        label: 'agentic_loop: repeated_tool_error (multi-choice Step + Branch)',
        archetype: 'agentic_loop',
        expectedState: 'repeated_tool_error',
        expectedCount: 2,
        expectedKinds: ['normal', 'branch'],
        path: [
          { action: 'step', event: 'send_user_request' },
          { action: 'step', event: 'model_returns_tool_use' },
          { action: 'inject', event: 'inject_tool_error' },
          { action: 'step', event: 'model_retries_with_fixed_args' },
          { action: 'inject', event: 'inject_tool_error' },
        ],
      },
      {
        label: 'agentic_loop: completed (terminal)',
        archetype: 'agentic_loop',
        expectedState: 'completed',
        expectedCount: 0,
        expectedKinds: [],
        path: [
          { action: 'step', event: 'send_user_request' },
          { action: 'step', event: 'model_returns_end_turn' },
        ],
      },

      // 2. tool_choice_router (multi-choice router_ready, routed_any, routed_forced + single-choice routed_auto)
      {
        label: 'tool_choice_router: router_ready (multi-choice Step + 3 Branch)',
        archetype: 'tool_choice_router',
        expectedState: 'router_ready',
        expectedCount: 4,
        expectedKinds: ['normal', 'branch', 'branch', 'branch'],
        path: [],
      },
      {
        label: 'tool_choice_router: routed_auto (multi-choice Step + Step)',
        archetype: 'tool_choice_router',
        expectedState: 'routed_auto',
        expectedCount: 2,
        expectedKinds: ['normal', 'normal'],
        path: [{ action: 'step', event: 'select_auto' }],
      },
      {
        label: 'tool_choice_router: routed_any (multi-choice Step + Fault)',
        archetype: 'tool_choice_router',
        expectedState: 'routed_any',
        expectedCount: 2,
        expectedKinds: ['normal', 'fault'],
        path: [{ action: 'step', event: 'select_any' }],
      },
      {
        label: 'tool_choice_router: routed_forced (multi-choice Step + Fault)',
        archetype: 'tool_choice_router',
        expectedState: 'routed_forced',
        expectedCount: 2,
        expectedKinds: ['normal', 'fault'],
        path: [{ action: 'step', event: 'select_forced_tool' }],
      },

      // 3. validation_retry (single-choice schema_ready + multi-choice validating, retrying_once, mismatch & repair states)
      {
        label: 'validation_retry: schema_ready (single-choice)',
        archetype: 'validation_retry',
        expectedState: 'schema_ready',
        expectedCount: 1,
        expectedKinds: ['normal'],
        path: [],
      },
      {
        label: 'validation_retry: validating (multi-choice Step + 3 Fault)',
        archetype: 'validation_retry',
        expectedState: 'validating',
        expectedCount: 4,
        expectedKinds: ['normal', 'fault', 'fault', 'fault'],
        path: [{ action: 'step', event: 'generate_candidate' }],
      },
      {
        label: 'validation_retry: retrying_once (multi-choice Step + Fault)',
        archetype: 'validation_retry',
        expectedState: 'retrying_once',
        expectedCount: 2,
        expectedKinds: ['normal', 'fault'],
        path: [
          { action: 'step', event: 'generate_candidate' },
          { action: 'inject', event: 'inject_schema_error' },
        ],
      },
      {
        label: 'validation_retry: misread_total_mismatch (multi-choice Step + Branch)',
        archetype: 'validation_retry',
        expectedState: 'misread_total_mismatch',
        expectedCount: 2,
        expectedKinds: ['normal', 'branch'],
        path: [
          { action: 'step', event: 'generate_candidate' },
          { action: 'inject', event: 'inject_misread_charge' },
        ],
      },
      {
        label: 'validation_retry: misread_retrying_once (multi-choice Step + Branch)',
        archetype: 'validation_retry',
        expectedState: 'misread_retrying_once',
        expectedCount: 2,
        expectedKinds: ['normal', 'branch'],
        path: [
          { action: 'step', event: 'generate_candidate' },
          { action: 'inject', event: 'inject_misread_charge' },
          { action: 'step', event: 'repair_semantic_with_difference' },
        ],
      },
      {
        label: 'validation_retry: waived_fee_mismatch (multi-choice Step + Branch)',
        archetype: 'validation_retry',
        expectedState: 'waived_fee_mismatch',
        expectedCount: 2,
        expectedKinds: ['normal', 'branch'],
        path: [
          { action: 'step', event: 'generate_candidate' },
          { action: 'inject', event: 'inject_waived_fee' },
        ],
      },
      {
        label: 'validation_retry: waived_fee_retrying_once (multi-choice Step + Branch)',
        archetype: 'validation_retry',
        expectedState: 'waived_fee_retrying_once',
        expectedCount: 2,
        expectedKinds: ['normal', 'branch'],
        path: [
          { action: 'step', event: 'generate_candidate' },
          { action: 'inject', event: 'inject_waived_fee' },
          { action: 'step', event: 'repair_semantic_with_difference' },
        ],
      },

      // 4. context_compaction (healthy_window -> healthy_window_filled -> threshold_exceeded / compacted_early / compacted_late)
      {
        label: 'context_compaction: healthy_window (single-choice)',
        archetype: 'context_compaction',
        expectedState: 'healthy_window',
        expectedCount: 1,
        expectedKinds: ['normal'],
        path: [],
      },
      {
        label: 'context_compaction: healthy_window_filled (multi-choice 2 Step + 3 Fault)',
        archetype: 'context_compaction',
        expectedState: 'healthy_window_filled',
        expectedCount: 5,
        expectedKinds: ['normal', 'normal', 'fault', 'fault', 'fault'],
        path: [{ action: 'step', event: 'append_verbose_tool_outputs' }],
      },
      {
        label: 'context_compaction: threshold_exceeded (multi-choice Step + 3 Fault)',
        archetype: 'context_compaction',
        expectedState: 'threshold_exceeded',
        expectedCount: 4,
        expectedKinds: ['normal', 'fault', 'fault', 'fault'],
        path: [
          { action: 'step', event: 'append_verbose_tool_outputs' },
          { action: 'step', event: 'append_verbose_tool_outputs' },
        ],
      },
      {
        label: 'context_compaction: compacted_early (single-choice)',
        archetype: 'context_compaction',
        expectedState: 'compacted_early',
        expectedCount: 1,
        expectedKinds: ['normal'],
        path: [
          { action: 'step', event: 'append_verbose_tool_outputs' },
          { action: 'step', event: 'compact_preserve_prefix' },
        ],
      },
      {
        label: 'context_compaction: compacted_late (single-choice)',
        archetype: 'context_compaction',
        expectedState: 'compacted_late',
        expectedCount: 1,
        expectedKinds: ['normal'],
        path: [
          { action: 'step', event: 'append_verbose_tool_outputs' },
          { action: 'step', event: 'append_verbose_tool_outputs' },
          { action: 'step', event: 'compact_preserve_prefix' },
        ],
      },
    ];

    // Confirm we exhaustively covered EVERY non-terminal state across all 4 declarative archetypes
    const declarativeArchetypes: SimulationArchetype[] = [
      'agentic_loop',
      'tool_choice_router',
      'validation_retry',
      'context_compaction',
    ];
    for (const arch of declarativeArchetypes) {
      const tableStates = Object.entries(SIMULATION_ARCHETYPE_TABLES[arch].states)
        .filter(([, spec]) => !spec.isTerminal)
        .map(([id]) => id)
        .sort();
      const testedStates = scenarios
        .filter((s) => s.archetype === arch && s.expectedCount > 0)
        .map((s) => s.expectedState)
        .sort();
      expect(testedStates, `All non-terminal states of ${arch} must be tested`).toEqual(tableStates);
    }

    const firstListedIsFault = new Set<boolean>();
    for (const scenario of scenarios) {
      const machine = stepToState(scenario.archetype, scenario.path);
      expect(machine.currentState, scenario.label).toBe(scenario.expectedState);
      expect(machine.availableEvents, scenario.label).toHaveLength(scenario.expectedCount);
      expect(
        machine.availableEvents.map((ev) => ev.kind),
        scenario.label
      ).toEqual(scenario.expectedKinds);

      const [first] = orderSimulationChoices(machine.availableEvents);
      if (scenario.expectedKinds.includes('fault')) firstListedIsFault.add(first.kind === 'fault');

      const compiled = compileSimulationLabSurface({
        surfaceId: `sim_i100_${scenario.archetype}_${scenario.expectedState}`,
        archetype: scenario.archetype,
        machine,
      });

      // Verify both authored step-widget rendering (hideHeader: true) and standalone rendering (hideHeader: false)
      for (const hideHeader of [true, false]) {
        const html = renderSimulationLabHtml(compiled, { hideHeader });
        assertSimulationChoiceLabelsAndAria({
          contextLabel: `${scenario.label} (hideHeader=${hideHeader})`,
          html,
          machine,
        });

        // On initial zero-step single-choice states (1.1.2 idle, 5.1.2 healthy_window, 4.2.3 schema_ready),
        // standalone "Step" appears literally ONCE across the entire simulation-machine-panel (inside the choice label)!
        if (scenario.path.length === 0 && scenario.expectedCount === 1) {
          const panelMatch = html.match(
            /<section\b[^>]*data-testid="simulation-machine-panel"[^>]*>([\s\S]*?)<\/section>/
          );
          expect(panelMatch, `${scenario.label}: expected simulation-machine-panel`).not.toBeNull();
          const panelText = stripTagsExcludingSvg(panelMatch![1]);
          expect(
            panelText.match(/\bStep\b/g) ?? [],
            `${scenario.label} (hideHeader=${hideHeader}): simulation-machine-panel must contain standalone "Step" exactly once`
          ).toHaveLength(1);
        }
      }
    }
    // Being listed first says nothing: across the simulators it is sometimes a fault, sometimes not
    expect(firstListedIsFault).toEqual(new Set([true, false]));
  });

  it('renders Tutor-built dynamic simulator surfaces (stage-prefixed + custom events, inject_* events shown as steps, and empty descriptions) with zero legend and clean ARIA', () => {
    // 1. Tutor-built open_simulation_lab stage surface (single-choice initial state)
    const tutorSingleCompiled = compileSimulationLabSurface({
      surfaceId: 'sim_tutor_single',
      useStagePrefix: true,
      archetype: 'context_compaction',
      title: 'Tutor Dynamic Compaction Sandbox',
      scenarioSummary: 'Walk through compaction when tool logs exceed the 32,768-token window.',
      tutorAnnotation: 'Watch how the context window meter changes after appending verbose tool output.',
      citations: [1],
    });
    const tutorSingleMachine = tutorSingleCompiled.state.machine as SimulationMachineState;
    const tutorSingleHtml = renderSimulationLabHtml(tutorSingleCompiled);
    assertSimulationChoiceLabelsAndAria({
      contextLabel: 'Tutor-built stage single-choice context_compaction',
      html: tutorSingleHtml,
      machine: tutorSingleMachine,
    });
    expect(stripTagsExcludingSvg(tutorSingleHtml).match(/\bStep\b/g) ?? []).toHaveLength(1);
    expect(tutorSingleHtml).toContain('data-testid="tutor-widget-note"');
    expect(tutorSingleHtml).toContain('role="progressbar"');

    // 2. Tutor-built dynamic simulator with custom multi-kind events (normal, branch, fault, inject_* coercion, and empty description)
    const customDynamicMachine: SimulationMachineState = {
      archetype: 'agentic_loop',
      tableVersion: '1.0.0',
      currentState: 'custom_branch_point',
      currentStateLabel: 'Custom routing checkpoint',
      isTerminal: false,
      stepCount: 1,
      availableEvents: [
        {
          id: 'continue_standard_path',
          label: 'Continue with verified tool schema',
          kind: 'normal',
          description: 'Proceed along the happy path using strict tool definitions.',
        },
        {
          id: 'branch_human_escalation',
          label: 'Escalate to human specialist',
          kind: 'branch',
          description: 'Hand off the ticket with customerId, rootCause, amount, and next action.',
        },
        {
          id: 'trigger_explicit_fault',
          label: 'Drop required handoff fields',
          kind: 'fault',
          description: 'Simulate an incomplete escalation payload.',
        },
        {
          id: 'inject_unmarked_fault',
          label: 'Inject stale cache mutation',
          kind: 'branch', // an inject_* event always shows as "Step"
          description: '', // empty description must omit aria-describedby cleanly
        },
      ],
      variables: {
        iterations: 1,
        maxIterations: 4,
        antiPatternDetected: false,
      },
      verdict: 'Step 1: Custom checkpoint active.',
      passed: false,
      trace: [
        {
          stepIndex: 0,
          fromState: 'idle',
          event: 'send_user_request',
          toState: 'custom_branch_point',
          outcome: 'allow',
          summary: 'Entered custom branch point.',
          detail: 'Dynamic tutor scenario initialized cleanly.',
          passed: true,
          timestamp: '2026-12-26T09:00:00Z',
        },
      ],
      lastSubmissionId: 'sub_custom_1',
    };

    const customCompiled = compileSimulationLabSurface({
      surfaceId: 'sim_tutor_custom_events',
      useStagePrefix: true,
      archetype: 'agentic_loop',
      title: 'Custom Dynamic Tutor Simulator',
      scenarioSummary: 'Inspect custom Step, Branch, and Fault choices.',
      machine: customDynamicMachine,
    });
    const customHtml = renderSimulationLabHtml(customCompiled);
    assertSimulationChoiceLabelsAndAria({
      contextLabel: 'Tutor-built custom multi-kind dynamic simulator',
      html: customHtml,
      machine: customDynamicMachine,
    });

    // Explicitly verify the inject_* event rendered "Step" and omitted aria-describedby
    expect(customHtml).toContain('data-testid="sim-event-inject_unmarked_fault" data-event-kind="normal"');
    expect(customHtml).toContain('data-testid="sim-event-kind-inject_unmarked_fault"');

    // 3. hook_lifecycle config-controls surface remains untouched and also has zero simulation-event-legend
    const hookCompiled = compileSimulationLabSurface({
      surfaceId: 'sim_hook_unchanged',
      archetype: 'hook_lifecycle',
    });
    const hookHtml = renderSimulationLabHtml(hookCompiled);
    expect(hookHtml).not.toContain('data-testid="simulation-event-legend"');
    expect(hookHtml).not.toContain('aria-label="Event types"');
    expect(hookHtml).toContain('Configure hook policy rules');
    expect(hookHtml).toContain('data-testid="sim-run-config-button"');
    expect(hookHtml).toContain('data-testid="sim-reset-button"');
    expect(hookHtml).toContain('data-testid="learner-notes"');
    expect(hookHtml).toContain('data-testid="sim-review-with-tutor"');
  });
});

describe('Compaction lab prompt size', () => {
  it('shrinks the prompt after every way of compacting, good or bad', () => {
    const run = (events: string[]) =>
      events.reduce(
        (machine, event) =>
          executeDeclarativeSimulationStep({
            archetype: 'context_compaction',
            currentMachine: machine,
            args: { action: 'step', event },
            submissionId: `sub_${event}`,
            nowIso: '2026-12-26T00:00:00.000Z',
          }).machine,
        createInitialSimulationMachineState('context_compaction')
      );

    const beforeEarly = run(['append_verbose_tool_outputs']);
    expect(beforeEarly.variables.promptTokens).toBe(22_900);
    const earlyCompactionChoices = beforeEarly.availableEvents
      .map((e) => e.id)
      .filter((id) => id !== 'append_verbose_tool_outputs');
    expect(earlyCompactionChoices).toHaveLength(4);
    for (const event of earlyCompactionChoices) {
      const after = run(['append_verbose_tool_outputs', event]);
      expect(after.variables.promptTokens, `early ${event}`).toBe(11_200);
    }

    const beforeLate = run(['append_verbose_tool_outputs', 'append_verbose_tool_outputs']);
    expect(beforeLate.variables.promptTokens).toBe(34_400);
    const lateChoices = beforeLate.availableEvents.map((e) => e.id);
    expect(lateChoices).toHaveLength(4);
    for (const event of lateChoices) {
      const after = run(['append_verbose_tool_outputs', 'append_verbose_tool_outputs', event]);
      expect(after.variables.promptTokens, `late ${event}`).toBe(11_200);
    }
  });
});
