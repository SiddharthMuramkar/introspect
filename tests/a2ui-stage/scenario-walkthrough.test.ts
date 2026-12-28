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
import { upsertProductionSurface } from '@/lib/a2ui/surface-store';
import {
  ScenarioWalkthroughError,
  commitScenarioStageDecision,
} from '@/lib/a2ui/scenario-walkthrough';
import {
  compileScenarioWalkthroughSurface,
  validateA2uiMessages,
} from '@/lib/a2ui/server-compiler';
import type { ScenarioCommitResult } from '@/lib/contracts';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { PATCH as surfacePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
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
      id: 'chatcmpl_t31_scn',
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
      id: 'chatcmpl_t31_scn',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: 210, completion_tokens: 85, total_tokens: 295 },
    },
  ]);
}

function makeTextSse(content: string): Response {
  return buildSse([
    {
      id: 'chatcmpl_t31_scn_txt',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_t31_scn_txt',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 200, completion_tokens: 40, total_tokens: 240 },
    },
  ]);
}

const CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/hooks#outputs#000',
    score: null,
    chunkText:
      'Use PreToolUse hooks for deterministic policy gates and structured handoff payloads when escalating over-cap refunds to human reviewers.',
    headingPath: 'Claude Agent SDK Hooks > Deterministic Policy Gates',
    sectionKey: 'agent-sdk/hooks#outputs',
    docSlug: 'agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.4', '1.5'],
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

describe('ScenarioWalkthrough: branching decision engine, RendererState.commit, real-Postgres commitScenarioStage RPCs, idempotency & patch_widget guard', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t31_scn');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-t31-scn-v1',
      namespace: 'ns-t31-scn-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t31-scn-v1',
      namespace: 'ns-t31-scn-v1',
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

  it('dry-runs branching transitions via commitScenarioStageDecision and rejects out-of-sequence, unknown choice, and post-completion commits', () => {
    const stages = [
      {
        stageId: 'intake',
        title: 'Stage 1: Over-Cap Refund Policy',
        prompt: 'A customer requests a $640 refund, above the $500 automated threshold. Choose an enforcement mechanism.',
        contextNote: 'Financial policy requires 100% deterministic enforcement.',
        choices: [
          {
            choiceId: 'pre_hook',
            label: 'PreToolUse hook returning permissionDecision: "deny"',
            summary: 'Intercepts process_refund before execution.',
            nextStageId: 'handoff',
            consequence: 'The over-cap refund is deterministically blocked before payout.',
            tradeoffNote: 'Adds a deterministic hook boundary but preserves full auditability.',
            riskLevel: 'low' as const,
            citations: ['[1]'],
          },
          {
            choiceId: 'prompt_only',
            label: 'System prompt reminder only',
            summary: 'Instructs Claude in prose not to refund over $500.',
            nextStageId: 'incident',
            consequence: 'Under user pressure, the agent bypasses the prose instruction and issues $640.',
            tradeoffNote: 'Fast to author, but probabilistic enforcement fails financial compliance.',
            riskLevel: 'high' as const,
            citations: ['[1]'],
          },
        ],
      },
      {
        stageId: 'handoff',
        title: 'Stage 2: Escalation Handoff',
        prompt: 'How should the agent hand the blocked refund off to a human reviewer?',
        choices: [
          {
            choiceId: 'structured_handoff',
            label: 'Emit structured escalation brief (customerId, orderId, amount, rootCause)',
            summary: 'Human reviewer receives verified identifiers and denial reason.',
            nextStageId: null,
            consequence: 'Reviewer resolves the escalation cleanly without re-querying raw logs.',
            tradeoffNote: 'Requires strict schema validation on escalation payloads.',
            riskLevel: 'low' as const,
          },
          {
            choiceId: 'raw_transcript',
            label: 'Dump raw unredacted tool logs to Slack',
            summary: 'Forwards raw JSON blobs.',
            nextStageId: null,
            consequence: 'Leaks PII and slows reviewer triage.',
            riskLevel: 'high' as const,
          },
        ],
      },
      {
        stageId: 'incident',
        title: 'Stage 2B: Post-Incident Remediation',
        prompt: 'An unauthorized payout occurred. What is the durable architectural fix?',
        choices: [
          {
            choiceId: 'add_pre_hook',
            label: 'Introduce PreToolUse deterministic gate',
            summary: 'Move policy enforcement out of prompt text into harness code.',
            nextStageId: null,
            consequence: 'Future over-cap payouts are deterministically blocked.',
            riskLevel: 'low' as const,
          },
          {
            choiceId: 'stronger_prompt',
            label: 'Add ALL-CAPS warning to system prompt',
            summary: 'Reword instructions only.',
            nextStageId: null,
            consequence: 'Enforcement remains probabilistic and still fails adversarial edge cases.',
            riskLevel: 'high' as const,
          },
        ],
      },
    ];

    // Out-of-sequence stageId rejected
    expect(() =>
      commitScenarioStageDecision({
        state: { stages, currentStageId: 'intake', history: [], completed: false },
        stageId: 'handoff',
        choiceId: 'structured_handoff',
        submissionId: 'sub_bad_stage',
      })
    ).toThrow(ScenarioWalkthroughError);

    // Invalid choiceId rejected
    expect(() =>
      commitScenarioStageDecision({
        state: { stages, currentStageId: 'intake', history: [], completed: false },
        stageId: 'intake',
        choiceId: 'nonexistent',
        submissionId: 'sub_bad_choice',
      })
    ).toThrow(ScenarioWalkthroughError);

    // Valid step 1: intake -> handoff
    const step1 = commitScenarioStageDecision({
      state: { stages, currentStageId: 'intake', history: [], completed: false },
      stageId: 'intake',
      choiceId: 'pre_hook',
      submissionId: 'sub_step_1',
      nowIso: '2026-12-23T12:10:00.000Z',
    });
    expect(step1.currentStageId).toBe('handoff');
    expect(step1.completed).toBe(false);
    expect(step1.history).toHaveLength(1);
    expect(step1.history[0]).toMatchObject({
      stageId: 'intake',
      stageTitle: 'Stage 1: Over-Cap Refund Policy',
      choiceId: 'pre_hook',
      riskLevel: 'low',
      tradeoffNote: 'Adds a deterministic hook boundary but preserves full auditability.',
      submissionId: 'sub_step_1',
    });

    // Valid step 2: handoff -> terminal completed
    const step2 = commitScenarioStageDecision({
      state: {
        stages,
        currentStageId: step1.currentStageId,
        history: step1.history,
        completed: step1.completed,
      },
      stageId: 'handoff',
      choiceId: 'structured_handoff',
      submissionId: 'sub_step_2',
      nowIso: '2026-12-23T12:11:00.000Z',
    });
    expect(step2.completed).toBe(true);
    expect(step2.nextStageId).toBeNull();
    expect(step2.history).toHaveLength(2);

    // Committing on an already-completed scenario is rejected
    expect(() =>
      commitScenarioStageDecision({
        state: {
          stages,
          currentStageId: step2.currentStageId,
          history: step2.history,
          completed: true,
        },
        stageId: 'handoff',
        choiceId: 'structured_handoff',
        submissionId: 'sub_after_complete',
      })
    ).toThrow(ScenarioWalkthroughError);
  });

  it('opens branching ScenarioWalkthrough via open_scenario_walkthrough + RendererState.commit, executes multi-step commitScenarioStage RPCs with idempotency, 409 mismatch & 400 validation, and blocks patch_widget overwrites of learner/committed state', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS, { namespace: 'ns-t31-scn-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t31_scn_http',
      email: 'scn-http@example.com',
    });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(sessRes.status).toBe(200);
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    const stagesPayload = [
      {
        stageId: 'gate_design',
        title: 'Stage 1: Enforcement Boundary',
        prompt: 'Refund request is $640 (> $500 cap). Which enforcement design do you pick?',
        contextNote: 'CCA-F Task Statement 1.5 tests deterministic vs probabilistic guardrails.',
        rightChoiceId: 'use_pretool_hook',
        choices: [
          {
            choiceId: 'use_pretool_hook',
            label: 'Deterministic PreToolUse deny hook',
            summary: 'Returns permissionDecision: "deny" before process_refund runs.',
            nextStageId: 'escalation_step',
            consequence: 'process_refund is blocked cleanly before side effects.',
            tradeoffNote: 'Requires structured escalation workflow to complete the customer request.',
            riskLevel: 'low' as const,
            citations: ['[1]'],
          },
          {
            choiceId: 'use_prompt_rule',
            label: 'Prompt-only policy instruction',
            summary: 'Relies on system prompt compliance.',
            nextStageId: 'escalation_step',
            consequence: 'Model occasionally ignores the threshold under multi-turn pressure.',
            tradeoffNote: 'Simpler initial setup, unacceptable compliance risk.',
            riskLevel: 'high' as const,
          },
        ],
      },
      {
        stageId: 'escalation_step',
        title: 'Stage 2: Escalation Payload',
        prompt: 'What payload should accompany the human escalation?',
        rightChoiceId: 'complete_brief',
        choices: [
          {
            choiceId: 'complete_brief',
            label: 'Structured brief with customerId, orderId, amount, and policy reason',
            summary: 'Concise verified context for fast approval.',
            nextStageId: null,
            consequence: 'Human agent approves or rejects in under 30 seconds with full audit trail.',
            tradeoffNote: 'Enforces a schema contract between agent and support queue.',
            riskLevel: 'low' as const,
          },
          {
            choiceId: 'minimal_ping',
            label: 'Generic alert without order context',
            summary: 'Notifies queue with only a ticket ID.',
            nextStageId: null,
            consequence: 'Support team wastes time reconstructing order details manually.',
            riskLevel: 'medium' as const,
          },
        ],
      },
    ];

    // Direct compile check -> valid UAX #31 stage_ ID & passes RendererState.commit
    const direct = compileScenarioWalkthroughSurface({
      surfaceId: 'scn-direct-1',
      scenarioId: 'refund_gate_scenario',
      title: 'Enterprise Refund Escalation',
      stages: stagesPayload,
    });
    expect(direct.surfaceId).toBe('stage_scn_direct_1');
    expect(isValidUax31Identifier(direct.surfaceId)).toBe(true);
    expect(() => validateA2uiMessages([direct.createSurfaceMessage])).not.toThrow();

    // 1. Open via Tutor tool `open_scenario_walkthrough`
    let stepOpen = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        stepOpen++ === 0
          ? makeToolCallSse([
              {
                id: 'c_open_scn',
                name: 'open_scenario_walkthrough',
                args: {
                  surfaceId: 'scn-refund-walk',
                  scenarioId: 'refund_walk_1',
                  title: 'Refund Policy Branching Walkthrough',
                  subtitle: 'Evaluate deterministic hooks and structured escalation trade-offs.',
                  stages: stagesPayload,
                  citations: [1],
                },
              },
            ])
          : makeTextSse('Opened the Refund Policy Branching Walkthrough on Stage [1].'),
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
          logicalTurnId: 'lt_t31_open_scn',
          showAnotherWay: true,
          messages: [
            {
              id: 'u_open_scn',
              role: 'user',
              parts: [{ type: 'text', text: 'Open the scenario walkthrough widget.' }],
            },
          ],
        }),
      })
    );
    expect(openRes.status).toBe(200);
    await openRes.text();

    // Save unsaved learner draft choice via PATCH (rev 1 -> 2)
    const draftRes = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/stage_scn_refund_walk/state`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          expectedRevision: 1,
          patch: { selectedChoiceId: 'use_pretool_hook' },
        }),
      }),
      { params: Promise.resolve({ surfaceId: 'stage_scn_refund_walk' }) }
    );
    expect(draftRes.status).toBe(200);

    // 2. Test strict `patch_widget` on ScenarioWalkthrough BEFORE commit:
    //    allows tutorAnnotation, hint, explanationNote, citations; NEVER overwrites selectedChoiceId, history, currentStageId!
    let stepPatch = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        stepPatch++ === 0
          ? makeToolCallSse([
              {
                id: 'c_patch_scn',
                name: 'patch_widget',
                args: {
                  surfaceId: 'stage_scn_refund_walk',
                  tutorAnnotation: 'Compare deterministic hook guarantees against prompt drift [1].',
                  hint: 'Ask which mechanism blocks side effects before execution.',
                  explanationNote: 'Hooks run in harness code outside model sampling.',
                  citations: [1],
                  // Forbidden overwrites — MUST be ignored!
                  selectedChoiceId: 'use_prompt_rule',
                  currentStageId: 'escalation_step',
                  history: [{ stageId: 'forged' }],
                  completed: true,
                },
              },
            ])
          : makeTextSse('Added a trade-off hint to your ScenarioWalkthrough [1].'),
    });

    const patchTurn = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_t31_patch_scn',
          messages: [
            {
              id: 'u_patch_scn',
              role: 'user',
              parts: [{ type: 'text', text: 'Give me a hint on this walkthrough.' }],
            },
          ],
        }),
      })
    );
    expect(patchTurn.status).toBe(200);
    await patchTurn.text();

    const afterPatchRow = await dbQuery<{ revision: number; state_json: string }>(
      `SELECT revision, state_json FROM surfaces WHERE session_id = $1 AND surface_id = 'stage_scn_refund_walk'`,
      [sessionId]
    );
    expect(afterPatchRow.rows[0].revision).toBe(3);
    const patchedState = JSON.parse(afterPatchRow.rows[0].state_json) as Record<string, unknown>;
    expect(patchedState.tutorAnnotation).toContain('deterministic hook guarantees');
    expect(patchedState.hint).toContain('blocks side effects');
    expect(patchedState.explanationNote).toContain('harness code');
    // Learner draft & progression state MUST remain 100% untouched!
    expect(patchedState.selectedChoiceId).toBe('use_pretool_hook');
    expect(patchedState.currentStageId).toBe('gate_design');
    expect(patchedState.history).toEqual([]);
    expect(patchedState.completed).toBe(false);

    // 3. Invalid out-of-sequence stageId & invalid choiceId -> 400
    const badStageRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'stage_scn_refund_walk',
          submissionId: 'sub_scn_bad_stage',
          fn: 'commitScenarioStage',
          args: { stageId: 'escalation_step', choiceId: 'complete_brief' },
        }),
      })
    );
    expect(badStageRes.status).toBe(400);

    const badChoiceRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'stage_scn_refund_walk',
          submissionId: 'sub_scn_bad_choice',
          fn: 'commitScenarioStage',
          args: { stageId: 'gate_design', choiceId: 'does_not_exist' },
        }),
      })
    );
    expect(badChoiceRes.status).toBe(400);

    // 4. Commit Stage 1 (rev 3 -> 4): advances to escalation_step, clears selectedChoiceId, appends history
    const commit1Res = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'stage_scn_refund_walk',
          submissionId: 'sub_scn_commit_1',
          fn: 'commitScenarioStage',
          args: { stageId: 'gate_design', choiceId: 'use_pretool_hook' },
        }),
      })
    );
    expect(commit1Res.status).toBe(200);
    const commit1Body = (await commit1Res.json()) as {
      idempotentReplay: boolean;
      revision: number;
      result: ScenarioCommitResult;
      surface: { state?: Record<string, unknown> };
    };
    expect(commit1Body.idempotentReplay).toBe(false);
    expect(commit1Body.revision).toBe(4);
    expect(commit1Body.result.currentStageId).toBe('escalation_step');
    expect(commit1Body.result.completed).toBe(false);
    expect(commit1Body.result.history).toHaveLength(1);
    expect(commit1Body.surface.state?.selectedChoiceId).toBeNull();

    // 5. Idempotent replay of commit 1 -> idempotentReplay: true, ZERO revision bump (stays 4!)
    const replay1Res = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'stage_scn_refund_walk',
          submissionId: 'sub_scn_commit_1',
          fn: 'commitScenarioStage',
          args: { stageId: 'gate_design', choiceId: 'use_pretool_hook' },
        }),
      })
    );
    expect(replay1Res.status).toBe(200);
    const replay1Body = (await replay1Res.json()) as { idempotentReplay: boolean; revision: number };
    expect(replay1Body.idempotentReplay).toBe(true);
    expect(replay1Body.revision).toBe(4);

    // 6. Mismatched payload reuse with same submissionId -> 409 submission_payload_mismatch!
    const mismatch1Res = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'stage_scn_refund_walk',
          submissionId: 'sub_scn_commit_1',
          fn: 'commitScenarioStage',
          args: { stageId: 'gate_design', choiceId: 'use_prompt_rule' },
        }),
      })
    );
    expect(mismatch1Res.status).toBe(409);
    expect((await mismatch1Res.json()).error).toBe('submission_payload_mismatch');

    // 7. Commit Stage 2 (terminal) -> completed: true, history length 2
    const commit2Res = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'stage_scn_refund_walk',
          submissionId: 'sub_scn_commit_2',
          fn: 'commitScenarioStage',
          args: { stageId: 'escalation_step', choiceId: 'complete_brief' },
        }),
      })
    );
    expect(commit2Res.status).toBe(200);
    const commit2Body = (await commit2Res.json()) as {
      revision: number;
      result: ScenarioCommitResult;
    };
    expect(commit2Body.revision).toBe(5);
    expect(commit2Body.result.completed).toBe(true);
    expect(commit2Body.result.nextStageId).toBeNull();
    expect(commit2Body.result.history).toHaveLength(2);

    // 8. Committing again after completion -> 400!
    const afterCompleteRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: 'stage_scn_refund_walk',
          submissionId: 'sub_scn_commit_3',
          fn: 'commitScenarioStage',
          args: { stageId: 'escalation_step', choiceId: 'minimal_ping' },
        }),
      })
    );
    expect(afterCompleteRes.status).toBe(400);
  });

  it('isolates full stages in serverSecrets, exposes only projected currentStage, preserves contextNote in history, computes path-aware remainingStageRange, and supports idempotent reset/replay (secret-answer-leakage-F5, topic-1-2-lesson-1-F1, topic-3-3-lesson-1-F4, topic-5-2-lesson-1-F1)', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS, { namespace: 'ns-t31-scn-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t31_scn_f5',
      email: 'scn-f5@example.com',
    });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    // Branching 4-stage walkthrough (2-step short branch vs 3-step long branch, like topic-3-3-lesson-1)
    const branchingStages = [
      {
        stageId: 'stage_1_triage',
        title: 'Decision 1: Plan vs Direct Edit',
        prompt: 'Refactor a shared rate-limiter across four services.',
        contextNote: 'Production exposes `mutate_db_schema` and `rollback_deploy`.',
        choices: [
          {
            choiceId: 'enter_plan',
            label: 'Enter Plan Mode first',
            summary: 'Explore callers read-only before editing.',
            nextStageId: 'stage_2_plan_review',
            consequence: 'SECRET_CONSEQUENCE_PLAN_1',
            tradeoffNote: 'SECRET_TRADEOFF_PLAN_1',
            riskLevel: 'low' as const,
          },
          {
            choiceId: 'direct_edit',
            label: 'Edit files directly',
            summary: 'Modify code immediately.',
            nextStageId: 'stage_2_recovery',
            consequence: 'SECRET_CONSEQUENCE_DIRECT_1',
            tradeoffNote: 'SECRET_TRADEOFF_DIRECT_1',
            riskLevel: 'high' as const,
          },
        ],
      },
      {
        stageId: 'stage_2_plan_review',
        title: 'Decision 2: Audit the Plan',
        prompt: 'Plan omits webhooks consumer.',
        contextNote: 'Check `services/webhooks/retry-policy.ts`.',
        choices: [
          {
            choiceId: 'revise_plan',
            label: 'Add webhooks to plan',
            nextStageId: 'stage_3_execute',
            consequence: 'SECRET_CONSEQUENCE_PLAN_2',
            tradeoffNote: 'SECRET_TRADEOFF_PLAN_2',
            riskLevel: 'low' as const,
          },
          {
            choiceId: 'skip_webhooks',
            label: 'Fix webhooks later',
            nextStageId: 'stage_3_execute',
            consequence: 'SECRET_CONSEQUENCE_SKIP_2',
            riskLevel: 'medium' as const,
          },
        ],
      },
      {
        stageId: 'stage_2_recovery',
        title: 'Decision 2 (Recovery): Handle Drift',
        prompt: 'Build broke across consumers.',
        choices: [
          {
            choiceId: 'rewind_plan',
            label: 'Rewind and enter Plan Mode',
            nextStageId: null,
            consequence: 'SECRET_CONSEQUENCE_RECOVERY_2',
            riskLevel: 'low' as const,
          },
          {
            choiceId: 'keep_patching',
            label: 'Keep patching forward',
            nextStageId: null,
            consequence: 'SECRET_CONSEQUENCE_PATCH_2',
            riskLevel: 'high' as const,
          },
        ],
      },
      {
        stageId: 'stage_3_execute',
        title: 'Decision 3: Execute Incrementally',
        prompt: 'Run tests per consumer.',
        choices: [
          {
            choiceId: 'verify_each',
            label: 'Verify each service with tests',
            nextStageId: null,
            consequence: 'SECRET_CONSEQUENCE_EXEC_3',
            riskLevel: 'low' as const,
          },
          {
            choiceId: 'skip_tests',
            label: 'Skip tests until end',
            nextStageId: null,
            consequence: 'SECRET_CONSEQUENCE_SKIP_3',
            riskLevel: 'high' as const,
          },
        ],
      },
    ];

    const compiled = compileScenarioWalkthroughSurface({
      surfaceId: 'scn_f5_branching',
      sessionId,
      scenarioId: 'scn_f5_branching',
      title: 'Plan Mode Branching Walkthrough',
      stages: branchingStages,
    });

    // Public snapshot/state MUST NOT leak future stages, consequence, tradeoffNote, riskLevel, nextStageId
    const pubJson = JSON.stringify(compiled.createSurfaceMessage);
    expect(pubJson).not.toContain('stage_2_plan_review');
    expect(pubJson).not.toContain('stage_3_execute');
    expect(pubJson).not.toContain('SECRET_CONSEQUENCE_');
    expect(pubJson).not.toContain('SECRET_TRADEOFF_');
    expect(pubJson).not.toContain('"riskLevel"');
    expect(pubJson).not.toContain('"nextStageId"');
    expect(compiled.state.stages).toBeUndefined();
    expect(compiled.state.currentStage).toMatchObject({
      stageId: 'stage_1_triage',
      title: 'Decision 1: Plan vs Direct Edit',
      contextNote: 'Production exposes `mutate_db_schema` and `rollback_deploy`.',
    });
    expect(compiled.state.remainingStageRange).toEqual({ min: 2, max: 3 });
    expect(compiled.serverSecrets?.stages).toHaveLength(4);

    await upsertProductionSurface({
      sessionId,
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: 'scenario_walkthrough',
      title: compiled.title,
      createSurfaceMessage: compiled.createSurfaceMessage,
      state: compiled.state,
      serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
    });

    // Commit Stage 1 (Plan Mode branch -> remaining becomes fixed { min: 2, max: 2 } -> Decision 2 of 3)
    const c1 = await rpcPost(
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
          submissionId: 'sub_f5_c1',
          fn: 'commitScenarioStage',
          args: { stageId: 'stage_1_triage', choiceId: 'enter_plan' },
        }),
      })
    );
    expect(c1.status).toBe(200);
    const c1Body = (await c1.json()) as {
      result: ScenarioCommitResult;
      surface: { state?: Record<string, unknown> };
    };
    // Committed history reveals Stage 1's consequence & preserves contextNote!
    expect(c1Body.result.history[0]).toMatchObject({
      stageId: 'stage_1_triage',
      consequence: 'SECRET_CONSEQUENCE_PLAN_1',
      tradeoffNote: 'SECRET_TRADEOFF_PLAN_1',
      riskLevel: 'low',
      contextNote: 'Production exposes `mutate_db_schema` and `rollback_deploy`.',
    });
    // Public state now projects Stage 2 ONLY, still hiding Stage 3!
    const state1Json = JSON.stringify(c1Body.surface.state);
    expect(state1Json).toContain('stage_2_plan_review');
    expect(state1Json).not.toContain('stage_3_execute');
    expect(state1Json).not.toContain('SECRET_CONSEQUENCE_PLAN_2');
    expect(c1Body.surface.state?.remainingStageRange).toEqual({ min: 2, max: 2 });

    // Commit Stage 2 -> Stage 3
    const c2 = await rpcPost(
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
          submissionId: 'sub_f5_c2',
          fn: 'commitScenarioStage',
          args: { stageId: 'stage_2_plan_review', choiceId: 'revise_plan' },
        }),
      })
    );
    expect(c2.status).toBe(200);
    const c2Body = (await c2.json()) as { surface: { state?: Record<string, unknown> } };
    expect(c2Body.surface.state?.currentStage).toMatchObject({ stageId: 'stage_3_execute' });
    expect(c2Body.surface.state?.remainingStageRange).toEqual({ min: 1, max: 1 });

    // Commit Stage 3 -> completed: true, currentStage: null
    const c3 = await rpcPost(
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
          submissionId: 'sub_f5_c3',
          fn: 'commitScenarioStage',
          args: { stageId: 'stage_3_execute', choiceId: 'verify_each' },
        }),
      })
    );
    expect(c3.status).toBe(200);
    const c3Body = (await c3.json()) as { surface: { state?: Record<string, unknown> } };
    expect(c3Body.surface.state?.completed).toBe(true);
    expect(c3Body.surface.state?.currentStage).toBeNull();

    // Reset / replay via action: 'reset' restores Stage 1 cleanly so learner can try the other branch!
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
          submissionId: 'sub_f5_reset',
          fn: 'commitScenarioStage',
          args: { action: 'reset' },
        }),
      })
    );
    expect(resetRes.status).toBe(200);
    const resetBody = (await resetRes.json()) as { surface: { state?: Record<string, unknown> } };
    expect(resetBody.surface.state?.completed).toBe(false);
    expect(resetBody.surface.state?.history).toEqual([]);
    expect(resetBody.surface.state?.currentStage).toMatchObject({ stageId: 'stage_1_triage' });
    expect(resetBody.surface.state?.remainingStageRange).toEqual({ min: 2, max: 3 });

    // Re-committing Stage 1 along the Direct Edit branch succeeds!
    const replayC1 = await rpcPost(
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
          submissionId: 'sub_f5_replay_direct',
          fn: 'commitScenarioStage',
          args: { stageId: 'stage_1_triage', choiceId: 'direct_edit' },
        }),
      })
    );
    expect(replayC1.status).toBe(200);
    const replayBody = (await replayC1.json()) as { surface: { state?: Record<string, unknown> } };
    expect(replayBody.surface.state?.currentStage).toMatchObject({ stageId: 'stage_2_recovery' });
    expect(replayBody.surface.state?.remainingStageRange).toEqual({ min: 1, max: 1 });
  });
});
