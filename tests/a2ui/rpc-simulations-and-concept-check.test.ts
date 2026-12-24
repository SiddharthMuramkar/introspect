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
});
