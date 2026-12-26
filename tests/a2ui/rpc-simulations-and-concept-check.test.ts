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
import { SimulationLabView } from '@/components/a2ui/widgets/SimulationLab';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { loadContentRelease } from '@/lib/content/loader';
import type { WidgetAssetDocument } from '@/lib/content/schemas';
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
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import {
  ALL_SIMULATION_ARCHETYPES,
  createInitialSimulationMachineState,
  executeDeclarativeSimulationStep,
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
        completion_tokens: finishReason === 'length' ? 32_768 : 42,
        total_tokens: finishReason === 'length' ? 32_948 : 222,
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
        faultEvent: 'inject_semantic_mismatch',
        expectedFaultState: 'semantic_violation',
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
    expect(devonFail.result.lastRun?.policyVerdict).toContain('Devon Alvarez');
    expect(devonFail.result.lastRun?.policyVerdict).toContain('$680');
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
    expect(autoStep.result.variables.thinkingEnabled).toBe(true);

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

function renderSimulationLabHtml(compiled: {
  surfaceId: string;
  createSurfaceMessage: Record<string, unknown>;
}): string {
  const processor = new MessageProcessor<ComponentApi>(
    [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
    () => {},
    { version: '1.0', reportErrorsOnly: true }
  );
  try {
    processor.processMessages([compiled.createSurfaceMessage as unknown as ProcessableMessage]);
    const model = processor.getSurface(compiled.surfaceId);
    expect(model, `Surface ${compiled.surfaceId} failed to load into MessageProcessor`).toBeDefined();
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
          },
        },
        React.createElement(SimulationLabView, { context: ctx })
      )
    );
  } finally {
    processor.dispose();
  }
}

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripMarkupForAccessibleText(html: string): string {
  return html
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function expectedEventKindLabel(ev: SimulationMachineEventOption): 'Step' | 'Branch' | 'Fault' {
  if (ev.id.startsWith('inject_') || ev.kind === 'fault') return 'Fault';
  if (ev.kind === 'branch') return 'Branch';
  return 'Step';
}

function assertPerChoiceLabelsWithoutLegend(
  contextLabel: string,
  html: string,
  expectedEvents: SimulationMachineEventOption[],
  options?: { checkWholeMachinePanelSingleStep?: boolean }
): void {
  expect(html, `${contextLabel}: must not render simulation-event-legend`).not.toContain(
    'data-testid="simulation-event-legend"'
  );
  expect(html, `${contextLabel}: must not render aria-label="Event types"`).not.toContain(
    'aria-label="Event types"'
  );

  const fieldsetMatch = html.match(
    /<fieldset\b[^>]*>\s*<legend\b[^>]*>What happens next\?<\/legend>([\s\S]*?)<\/fieldset>/
  );
  expect(fieldsetMatch, `${contextLabel}: expected "What happens next?" fieldset`).not.toBeNull();
  const fieldsetBody = fieldsetMatch![1];

  // Zero separate legend or row between <legend> and the choice grid
  expect(
    fieldsetBody,
    `${contextLabel}: choices grid must immediately follow legend without any legend row`
  ).toMatch(/^\s*<div class="grid gap-2">/);

  const labelMatches = Array.from(
    fieldsetBody.matchAll(/<label\b[^>]*data-testid="sim-event-([^"]+)"[^>]*>([\s\S]*?)<\/label>/g)
  );
  expect(
    labelMatches.map((m) => m[1]),
    `${contextLabel}: rendered choice testids must match availableEvents`
  ).toEqual(expectedEvents.map((ev) => ev.id));

  // Outside the choice <label> elements, no stray Step / Branch / Fault text appears in the fieldset
  const outsideLabelsHtml = fieldsetBody.replace(/<label\b[\s\S]*?<\/label>/g, ' ');
  const outsideLabelsText = stripMarkupForAccessibleText(outsideLabelsHtml);
  expect(outsideLabelsText, `${contextLabel}: no stray text outside choice labels`).toBe('');

  // On single-choice states, "Step" appears ONLY once inside the choice fieldset (never duplicated above)
  if (expectedEvents.length === 1 && expectedEventKindLabel(expectedEvents[0]) === 'Step') {
    const fieldsetText = stripMarkupForAccessibleText(fieldsetBody);
    expect(
      fieldsetText.match(/\bStep\b/g) ?? [],
      `${contextLabel}: "Step" must appear exactly once in single-choice fieldset`
    ).toHaveLength(1);

    if (options?.checkWholeMachinePanelSingleStep) {
      const panelMatch = html.match(
        /<section\b[^>]*data-testid="simulation-machine-panel"[^>]*>([\s\S]*?)<\/section>/
      );
      expect(panelMatch, `${contextLabel}: expected simulation-machine-panel`).not.toBeNull();
      const panelText = stripMarkupForAccessibleText(panelMatch![1]);
      expect(
        panelText.match(/\bStep\b/g) ?? [],
        `${contextLabel}: "Step" must appear only once across step-0 single-choice machine panel`
      ).toHaveLength(1);
    }
  }

  for (const ev of expectedEvents) {
    const expectedTypeLabel = expectedEventKindLabel(ev);
    const labelMatch = labelMatches.find((m) => m[1] === ev.id);
    expect(labelMatch, `${contextLabel}: missing choice label for ${ev.id}`).toBeDefined();
    const labelInner = labelMatch![2];

    // Radio input is wrapped directly inside <label> without aria-labelledby dropping the type label
    const radioMatch = labelInner.match(
      new RegExp(`<input\\b([^>]*type="radio"[^>]*value="${escapeRegExpLiteral(ev.id)}"[^>]*)>`)
    );
    expect(radioMatch, `${contextLabel}/${ev.id}: radio input must be wrapped inside <label>`).not.toBeNull();
    expect(
      radioMatch![1],
      `${contextLabel}/${ev.id}: radio input must not override <label> text with aria-labelledby`
    ).not.toContain('aria-labelledby=');

    // Decorative icon has aria-hidden="true" and sits beside the visible non-hidden type label text
    const typeSpanMatch = labelInner.match(
      /<span\b([^>]*)><svg\b([^>]*)>[\s\S]*?<\/svg>([^<]+)<\/span>/
    );
    expect(
      typeSpanMatch,
      `${contextLabel}/${ev.id}: choice must render an icon SVG and its own type label`
    ).not.toBeNull();
    const [, typeSpanAttrs, svgAttrs, rawTypeText] = typeSpanMatch!;
    expect(svgAttrs, `${contextLabel}/${ev.id}: KindIcon SVG must have aria-hidden="true"`).toContain(
      'aria-hidden="true"'
    );
    expect(
      typeSpanAttrs,
      `${contextLabel}/${ev.id}: type label span must NOT have aria-hidden="true"`
    ).not.toContain('aria-hidden="true"');
    expect(
      typeSpanAttrs,
      `${contextLabel}/${ev.id}: type label span must be visibly rendered (not sr-only)`
    ).not.toContain('sr-only');
    expect(rawTypeText.trim(), `${contextLabel}/${ev.id}: type label text mismatch`).toBe(
      expectedTypeLabel
    );

    // Accessible name computed from <label> contains both the choice label and the type label
    const accessibleLabelText = stripMarkupForAccessibleText(labelInner);
    const plainEventLabel = ev.label.replace(/`/g, '');
    expect(accessibleLabelText, `${contextLabel}/${ev.id}: label text missing`).toContain(
      plainEventLabel
    );
    expect(accessibleLabelText, `${contextLabel}/${ev.id}: type label missing`).toContain(
      expectedTypeLabel
    );
  }
}

describe('Issue #100 — SimulationLab per-choice type labels without legend above choices', () => {
  const stepSequence = (archetype: SimulationArchetype, events: string[]): SimulationMachineState => {
    let machine = createInitialSimulationMachineState(archetype);
    events.forEach((event, idx) => {
      machine = executeDeclarativeSimulationStep({
        archetype,
        currentMachine: machine,
        args: {
          action: event.startsWith('inject_') ? 'inject' : 'step',
          event,
        },
        submissionId: `sub_100_${archetype}_${idx}`,
        nowIso: `2026-12-26T09:00:0${idx}Z`,
      }).machine;
    });
    return machine;
  };

  it('omits simulation-event-legend and renders per-choice icon + visible type label inside each radio <label> across all 4 declarative archetypes in single-choice and multi-choice states', () => {
    const scenarios: Array<{
      archetype: SimulationArchetype;
      expectedState: string;
      eventsToReach: string[];
      singleChoice: boolean;
      stepZero?: boolean;
    }> = [
      // agentic_loop (Lesson 1.1.2)
      { archetype: 'agentic_loop', expectedState: 'idle', eventsToReach: [], singleChoice: true, stepZero: true },
      {
        archetype: 'agentic_loop',
        expectedState: 'awaiting_model',
        eventsToReach: ['send_user_request'],
        singleChoice: false,
      },
      {
        archetype: 'agentic_loop',
        expectedState: 'tool_use_requested',
        eventsToReach: ['send_user_request', 'model_returns_tool_use'],
        singleChoice: false,
      },
      // tool_choice_router (Lesson 2.1.2)
      {
        archetype: 'tool_choice_router',
        expectedState: 'router_ready',
        eventsToReach: [],
        singleChoice: false,
      },
      {
        archetype: 'tool_choice_router',
        expectedState: 'routed_auto',
        eventsToReach: ['select_auto'],
        singleChoice: true,
      },
      {
        archetype: 'tool_choice_router',
        expectedState: 'routed_forced',
        eventsToReach: ['select_forced_tool'],
        singleChoice: false,
      },
      // validation_retry (Lesson 4.2.3)
      {
        archetype: 'validation_retry',
        expectedState: 'schema_ready',
        eventsToReach: [],
        singleChoice: true,
        stepZero: true,
      },
      {
        archetype: 'validation_retry',
        expectedState: 'validating',
        eventsToReach: ['generate_candidate'],
        singleChoice: false,
      },
      {
        archetype: 'validation_retry',
        expectedState: 'retrying_once',
        eventsToReach: ['generate_candidate', 'inject_schema_error'],
        singleChoice: false,
      },
      // context_compaction (Lesson 5.1.2)
      {
        archetype: 'context_compaction',
        expectedState: 'healthy_window',
        eventsToReach: [],
        singleChoice: true,
        stepZero: true,
      },
      {
        archetype: 'context_compaction',
        expectedState: 'threshold_exceeded',
        eventsToReach: ['append_verbose_tool_outputs'],
        singleChoice: false,
      },
      {
        archetype: 'context_compaction',
        expectedState: 'compacted_cleanly',
        eventsToReach: ['append_verbose_tool_outputs', 'compact_preserve_prefix'],
        singleChoice: true,
      },
    ];

    for (const sc of scenarios) {
      const machine = stepSequence(sc.archetype, sc.eventsToReach);
      expect(machine.currentState).toBe(sc.expectedState);
      if (sc.singleChoice) {
        expect(machine.availableEvents).toHaveLength(1);
      } else {
        expect(machine.availableEvents.length).toBeGreaterThan(1);
      }

      const compiled = compileSimulationLabSurface({
        surfaceId: `sim_100_${sc.archetype}_${sc.expectedState}`,
        archetype: sc.archetype,
        machine,
        notes: `Saved note for ${sc.expectedState}`,
      });
      const html = renderSimulationLabHtml(compiled);

      assertPerChoiceLabelsWithoutLegend(
        `${sc.archetype}:${sc.expectedState}`,
        html,
        machine.availableEvents,
        { checkWholeMachinePanelSingleStep: Boolean(sc.stepZero) }
      );

      // Existing controls, readings, timeline, "Why", Notes, and Review with tutor stay intact
      expect(html).toContain('data-testid="sim-step-button"');
      expect(html).toContain('>Run event<');
      expect(html).toContain('data-testid="sim-reset-button"');
      expect(html).toContain('>Reset<');
      expect(html).toContain('<dl ');
      expect(html).toContain('data-testid="learner-notes"');
      expect(html).toContain(`Saved note for ${sc.expectedState}`);
      expect(html).toContain('data-testid="sim-review-with-tutor"');
      expect(html).toContain('>Review with tutor<');
      if (machine.trace.length > 0) {
        expect(html).toContain('data-testid="simulation-trace-timeline"');
        expect(html).toContain('<details');
        expect(html).toMatch(/<summary[^>]*>Why<span class="sr-only">/);
      }
    }
  });

  it('verifies authored Lesson 1.1.2, 2.1.2, 4.2.3, and 5.1.2 simulator YAML assets render without the legend row on both initial and stepped states', async () => {
    const release = await loadContentRelease({
      dir: path.resolve(process.cwd(), 'content'),
      publicOnly: true,
    });
    const simsByLesson = new Map<
      string,
      Extract<WidgetAssetDocument, { widget_kind: 'simulation_lab' }>
    >();
    for (const bundle of release.lessons) {
      for (const loaded of bundle.assets) {
        if (loaded.asset.widget_kind === 'simulation_lab') {
          simsByLesson.set(loaded.asset.lesson_id, loaded.asset);
        }
      }
    }

    const expectedLessons: Array<{
      lessonId: string;
      archetype: SimulationArchetype;
      firstEvent: string;
    }> = [
      { lessonId: 'topic-1-1-lesson-2', archetype: 'agentic_loop', firstEvent: 'send_user_request' },
      { lessonId: 'topic-2-1-lesson-2', archetype: 'tool_choice_router', firstEvent: 'select_auto' },
      { lessonId: 'topic-4-2-lesson-3', archetype: 'validation_retry', firstEvent: 'generate_candidate' },
      {
        lessonId: 'topic-5-1-lesson-2',
        archetype: 'context_compaction',
        firstEvent: 'append_verbose_tool_outputs',
      },
    ];

    for (const { lessonId, archetype, firstEvent } of expectedLessons) {
      const asset = simsByLesson.get(lessonId);
      expect(asset, `Missing simulation_lab asset for ${lessonId}`).toBeDefined();
      expect(asset!.archetype).toBe(archetype);

      const initialVars =
        asset!.initial_state &&
        typeof asset!.initial_state === 'object' &&
        !Array.isArray(asset!.initial_state)
          ? (asset!.initial_state as Record<string, unknown>)
          : undefined;

      const compiledInitial = compileSimulationLabSurface({
        surfaceId: asset!.asset_id,
        archetype: asset!.archetype,
        title: asset!.title,
        scenarioSummary: asset!.scenario_summary,
        initialVariables: initialVars,
      });
      const initialMachine = compiledInitial.state.machine as SimulationMachineState;
      const initialHtml = renderSimulationLabHtml(compiledInitial);
      assertPerChoiceLabelsWithoutLegend(
        `${lessonId}:initial`,
        initialHtml,
        initialMachine.availableEvents,
        { checkWholeMachinePanelSingleStep: initialMachine.availableEvents.length === 1 }
      );

      const stepped = executeDeclarativeSimulationStep({
        archetype: asset!.archetype,
        currentMachine: initialMachine,
        args: { action: 'step', event: firstEvent },
        submissionId: `sub_asset_${lessonId}`,
        nowIso: '2026-12-26T09:05:00Z',
      }).machine;
      const compiledStepped = compileSimulationLabSurface({
        surfaceId: asset!.asset_id,
        archetype: asset!.archetype,
        title: asset!.title,
        scenarioSummary: asset!.scenario_summary,
        machine: stepped,
      });
      assertPerChoiceLabelsWithoutLegend(
        `${lessonId}:stepped`,
        renderSimulationLabHtml(compiledStepped),
        stepped.availableEvents
      );
    }
  });

  it('applies identical per-choice labels without legend on Tutor-built dynamic simulator surfaces (single-choice and multi-choice custom events)', () => {
    // 1. Tutor-built single-choice dynamic surface (stage_ prefixed, custom event)
    const singleDynamicEvents: SimulationMachineEventOption[] = [
      {
        id: 'dispatch_initial_probe',
        label: 'Dispatch initial health probe',
        kind: 'normal',
        description: 'Sends a single deterministic probe to warm up the dynamic Tutor simulator.',
      },
    ];
    const singleDynamicMachine: SimulationMachineState = {
      archetype: 'agentic_loop',
      tableVersion: '1.0.0',
      currentState: 'tutor_probe_ready',
      currentStateLabel: 'Probe ready',
      isTerminal: false,
      stepCount: 0,
      availableEvents: singleDynamicEvents,
      variables: { iterations: 0, maxIterations: 3, customFlag: true },
      verdict: 'Ready in "Probe ready". Pick the next event to continue.',
      passed: false,
      trace: [],
      lastSubmissionId: null,
    };
    const compiledSingleDynamic = compileSimulationLabSurface({
      surfaceId: 'sim_tutor_dynamic_single',
      useStagePrefix: true,
      archetype: 'agentic_loop',
      title: 'Tutor Dynamic Probe Simulator',
      scenarioSummary: 'Dynamic simulator created by the Tutor with a single initial event.',
      machine: singleDynamicMachine,
    });
    assertPerChoiceLabelsWithoutLegend(
      'tutor_dynamic:single',
      renderSimulationLabHtml(compiledSingleDynamic),
      singleDynamicEvents,
      { checkWholeMachinePanelSingleStep: true }
    );

    // 2. Tutor-built multi-choice dynamic surface covering Step, Branch, Fault, and inject_* fallback
    const multiDynamicEvents: SimulationMachineEventOption[] = [
      {
        id: 'advance_normal_turn',
        label: 'Continue with verified tool schema',
        kind: 'normal',
        description: 'Advances cleanly along the primary execution path.',
      },
      {
        id: 'branch_alternate_route',
        label: 'Route to lightweight summary path',
        kind: 'branch',
        description: 'Takes an alternate non-error path when no tool is needed.',
      },
      {
        id: 'trigger_budget_fault',
        label: 'Exceed token ceiling',
        kind: 'fault',
        description: 'Simulates a deterministic fault transition.',
      },
      {
        id: 'inject_unbounded_retry',
        label: 'Inject unbounded retry loop',
        kind: 'normal', // inject_* prefix resolves to Fault in SimulationLab
        description: 'Verifies inject_* custom events always render as Fault.',
      },
    ];
    const multiDynamicMachine: SimulationMachineState = {
      archetype: 'validation_retry',
      tableVersion: '1.0.0',
      currentState: 'tutor_branch_point',
      currentStateLabel: 'Tutor branch point',
      isTerminal: false,
      stepCount: 1,
      availableEvents: multiDynamicEvents,
      variables: { promptTokens: 8000, budgetTokens: 32768, schemaValid: true },
      verdict: 'Step 1: Probe succeeded; inspect normal, branch, and fault outcomes.',
      passed: false,
      trace: [
        {
          stepIndex: 0,
          fromState: 'tutor_probe_ready',
          event: 'dispatch_initial_probe',
          toState: 'tutor_branch_point',
          outcome: 'allow',
          summary: 'Probe passed and opened branching choices.',
          detail: 'Dynamic Tutor trace detail remains accessible behind the Why disclosure.',
          passed: true,
          timestamp: '2026-12-26T09:10:00Z',
        },
      ],
      lastSubmissionId: 'sub_tutor_dyn_1',
    };
    const compiledMultiDynamic = compileSimulationLabSurface({
      surfaceId: 'sim_tutor_dynamic_multi',
      useStagePrefix: true,
      archetype: 'validation_retry',
      title: 'Tutor Dynamic Branch Simulator',
      scenarioSummary: 'Dynamic simulator created by the Tutor with Step, Branch, and Fault choices.',
      machine: multiDynamicMachine,
      notes: 'Tutor dynamic simulator note preserved',
    });
    const multiDynamicHtml = renderSimulationLabHtml(compiledMultiDynamic);
    assertPerChoiceLabelsWithoutLegend(
      'tutor_dynamic:multi',
      multiDynamicHtml,
      multiDynamicEvents
    );
    expect(multiDynamicHtml).toContain('data-testid="simulation-trace-timeline"');
    expect(multiDynamicHtml).toContain('data-testid="simulation-trace-legend"');
    expect(multiDynamicHtml).toContain('Tutor dynamic simulator note preserved');
    expect(multiDynamicHtml).toMatch(/<summary[^>]*>Why<span class="sr-only">/);
  });
});
