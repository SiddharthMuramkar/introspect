import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { ALL_SIMULATION_ARCHETYPES } from '@/lib/a2ui/simulations';
import {
  compileConceptCheckSurface,
  compileSimulationLabSurface,
} from '@/lib/a2ui/server-compiler';
import { upsertProductionSurface } from '@/lib/a2ui/surface-store';
import type { ConceptCheckGradingResult, SimulationMachineState } from '@/lib/contracts';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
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

  it('executes warm unlocked RPC in <= 4 DB round trips (<= 3 on replay/409) without BEGIN/COMMIT while preserving exact JSON payload', async () => {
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

    // 1. Warm fresh RPC: auth (revoked_sessions + learners) + 1 probe SELECT + 1 merged UPDATE+INSERT CTE = 4 RTTs total, 0 BEGIN/COMMIT
    const fresh = await recordQueries(() =>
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
            args: { action: 'step', event: 'verify_customer_identity' },
          }),
        })
      )
    );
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

    // 2 auth queries + 2 RPC queries (probe + merged UPDATE+INSERT CTE), zero transactions/BEGIN/COMMIT
    expect(fresh.queries.length).toBeLessThanOrEqual(4);
    expect(fresh.transactionConnects).toBe(0);
    expect(fresh.queries.some((q) => /^BEGIN\b/i.test(q))).toBe(false);
    expect(fresh.queries.some((q) => /^COMMIT\b/i.test(q))).toBe(false);

    // 2. Idempotent replay: auth (2) + 1 probe SELECT = 3 RTTs total, zero revision bump, zero duplicate submission
    const replay = await recordQueries(() =>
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
            args: { action: 'step', event: 'verify_customer_identity' },
          }),
        })
      )
    );
    expect(replay.value.status).toBe(200);
    const replayBody = (await replay.value.json()) as typeof freshBody;
    expect(replayBody.idempotentReplay).toBe(true);
    expect(replayBody.revision).toBe(2);
    expect(replayBody.result).toEqual(freshBody.result);
    expect(replayBody.surface).toEqual(freshBody.surface);
    expect(replay.queries.length).toBeLessThanOrEqual(3);

    // 3. Mismatched payload reuse: auth (2) + 1 probe SELECT = 3 RTTs total, exact 409 response
    const mismatch = await recordQueries(() =>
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
            args: { action: 'reset' },
          }),
        })
      )
    );
    expect(mismatch.value.status).toBe(409);
    expect(await mismatch.value.json()).toMatchObject({
      error: 'submission_payload_mismatch',
      submissionId: 'sub_rtt_fresh_1',
      surfaceId: compiled.surfaceId,
    });
    expect(mismatch.queries.length).toBeLessThanOrEqual(3);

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
});
