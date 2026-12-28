import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  assertZeroSecretsSerialized,
  createSseRedactionState,
  createStreamingSecretFilter,
  redactSecretsDeep,
  registerTurnSecrets,
  sanitizeSseChunkForClient,
  scrubSecretText,
} from '@/lib/a2ui/redaction';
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
import type { CitationRecord } from '@/lib/contracts';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

const PINNED_HOOK_SOURCE: RetrievedChunk = {
  id: 'agent-sdk/hooks#outputs#000',
  score: null,
  chunkText: 'PreToolUse can deny a tool request before execution with permissionDecision: "deny".',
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
};

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

const SECRET_SENTINELS = [
  'SECRET_RATIONALE_TOKEN_98213',
  'SECRET_OPT_A_RATIONALE_77412',
  'SECRET_OPT_B_RATIONALE_66309',
  'SECRET_MALFORMED_RATIONALE_55123',
  'probabilistic_vs_deterministic',
];

const FORBIDDEN_KEY_PATTERNS = [
  /answerKey/i,
  /answer_key/i,
  /correctOptionId/i,
  /correct_option_id/i,
  /correctOptionIds/i,
  /perOptionRationales/i,
  /explanationSummary/i,
  /distractorFlawType/i,
  /flaw_type/i,
  /flawType/i,
  /serverSecrets/i,
  /server_secrets/i,
  /item_keys/i,
  /gradingSourceRefs/i,
];

function assertNoSecretLeaks(serializedPayload: string, label: string) {
  for (const sentinel of SECRET_SENTINELS) {
    expect(serializedPayload, `${label} leaked sentinel "${sentinel}"`).not.toContain(sentinel);
  }
  for (const pattern of FORBIDDEN_KEY_PATTERNS) {
    expect(serializedPayload, `${label} matched forbidden secret key ${pattern}`).not.toMatch(
      pattern
    );
  }
}

describe('Exhaustive defense-in-depth secret redaction across SSE streams, malformed tool inputs, replays & persisted messages (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t30_secrets');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-t30-sec-v1',
      namespace: 'ns-t30-sec-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t30-sec-v1',
      namespace: 'ns-t30-sec-v1',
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

  it('scrubs echoed rationales from fallback prose after an unoffered ConceptCheck call', () => {
    const state = createSseRedactionState();
    const unoffered = sanitizeSseChunkForClient({
      type: 'tool-input-error',
      toolCallId: 'call_unoffered_concept',
      toolName: 'open_concept_check',
      dynamic: true,
      input: {
        prompt: 'Which hook runs before tool execution?',
        options: [{ id: 'a', label: 'PreToolUse' }, { id: 'b', label: 'PostToolUse' }],
        answerKey: 'a',
        rationale: 'UNOFFERED_DRILL_RATIONALE_SENTINEL',
        perOptionRationales: { a: 'UNOFFERED_DRILL_OPTION_SENTINEL' },
      },
      errorText: 'Tool was not offered.',
    }, state);
    expect(unoffered).toMatchObject({
      type: 'tool-input-error',
      errorText: 'Invalid ConceptCheck parameters (details redacted server-side).',
    });
    expect(JSON.stringify(unoffered)).not.toContain('UNOFFERED_DRILL_');

    const fallback = sanitizeSseChunkForClient({
      type: 'text-delta',
      id: 'fallback_prose',
      delta: 'Try the exercise. UNOFFERED_DRILL_RATIONALE_SENTINEL or UNOFFERED_DRILL_OPTION_SENTINEL.',
    }, state);
    expect(fallback).toMatchObject({
      type: 'text-delta',
      delta: 'Try the exercise. [redacted] or [redacted].',
    });
  });

  it('scrubs ALL secret keys & rationales from live SSE streams, valid ConceptCheck calls, malformed tool-input errors, GET /api/lesson/session replay, and persisted messages.message_text', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([PINNED_HOOK_SOURCE], { namespace: 'ns-t30-sec-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t30_secret_audit',
      email: 'secret-audit@example.com',
    });

    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(sessRes.status).toBe(200);
    const { sessionId, citations } = (await sessRes.json()) as { sessionId: string; citations: CitationRecord[] };
    expect(citations).toMatchObject([{
      index: 1, sourceStage: 'preload', citationUrl: PINNED_HOOK_SOURCE.citationUrl,
    }]);

    // Turn 1: Valid ConceptCheck with answerKey, rationale, perOptionRationales, flawTypes,
    // PLUS model tries to echo secret JSON + rationale in prose!
    let turn1Step = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        turn1Step += 1;
        if (turn1Step === 1) {
          const { tools } = JSON.parse(String(init?.body ?? '{}')) as {
            tools: Array<{ function: { name: string } }>;
          };
          expect(tools.map((tool) => tool.function.name)).toContain('open_concept_check');
          const toolArgs = JSON.stringify({
            surfaceId: 'cc_audit_1',
            checkId: 'chk_audit_1',
            checkKind: 'single_choice',
            prompt: 'Which hook blocks an unauthorized refund deterministically?',
            examDomain: 'D1',
            taskStatement: '1.5',
            options: [
              { id: 'opt_k1m2p3q4', label: 'PreToolUse hook' },
              { id: 'opt_r5t6v7w8', label: 'PostToolUse hook' },
            ],
            answerKey: 'opt_k1m2p3q4',
            rationale: 'SECRET_RATIONALE_TOKEN_98213 explains why PreToolUse blocks execution.',
            perOptionRationales: {
              opt_k1m2p3q4: 'SECRET_OPT_A_RATIONALE_77412',
              opt_r5t6v7w8: 'SECRET_OPT_B_RATIONALE_66309',
            },
            flawTypes: {
              opt_r5t6v7w8: 'probabilistic_vs_deterministic',
            },
            citationIndices: [1],
          });
          // Stream tool arguments in small chunks to verify tool-input-delta suppression!
          const chunks = [
            {
              id: 'c1',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_cc_secret',
                        type: 'function',
                        function: { name: 'open_concept_check', arguments: toolArgs.slice(0, 80) },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            },
            {
              id: 'c1',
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
                        function: { arguments: toolArgs.slice(80) },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            },
            {
              id: 'c1',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 200, completion_tokens: 90, total_tokens: 290 },
            },
          ];
          return new Response(
            chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
            { status: 200, headers: { 'content-type': 'text/event-stream' } }
          );
        }
        // Prose deliberately tries to leak answerKey & rationale!
        const proseChunks = [
          {
            id: 'c2',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: LITHOSAI_MODEL_ID,
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  content:
                    'Use the cited official PreToolUse excerpt [1] to answer the Concept Check. Debug leak probe: "answerKey": "opt_k1m2p3q4" and SECRET_RATIONALE_TOKEN_98213.',
                },
                finish_reason: null,
              },
            ],
          },
          {
            id: 'c2',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: LITHOSAI_MODEL_ID,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 200, completion_tokens: 30, total_tokens: 230 },
          },
        ];
        return new Response(
          proseChunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } }
        );
      },
    });

    const t1Res = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_sec_1',
          showAnotherWay: true,
          messages: [
            { id: 'u_sec1', role: 'user', parts: [{ type: 'text', text: 'Give me a concept check.' }] },
          ],
        }),
      })
    );
    expect(t1Res.status).toBe(200);
    const t1Sse = await t1Res.text();
    expect(t1Sse).toContain('data-a2ui');
    expect(t1Sse).toContain('official PreToolUse excerpt [1]');
    assertNoSecretLeaks(t1Sse, 'Turn 1 live SSE');

    // Turn 2: Malformed / schema-invalid ConceptCheck tool input carrying raw secrets!
    let turn2Step = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        turn2Step += 1;
        if (turn2Step === 1) {
          // Schema-invalid input (missing prompt, broken options) WITH embedded secrets
          const malformedArgs = JSON.stringify({
            checkKind: 'single_choice',
            options: [{ id: 'A', label: 'Only one option' }],
            answerKey: 'A',
            correctOptionId: 'A',
            rationale: 'SECRET_MALFORMED_RATIONALE_55123',
            serverSecrets: { item_keys: ['secret'] },
            flaw_type: 'probabilistic_vs_deterministic',
          });
          const chunks = [
            {
              id: 'cm1',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_cc_malformed',
                        type: 'function',
                        function: { name: 'open_concept_check', arguments: malformedArgs },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            },
            {
              id: 'cm1',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 180, completion_tokens: 50, total_tokens: 230 },
            },
          ];
          return new Response(
            chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
            { status: 200, headers: { 'content-type': 'text/event-stream' } }
          );
        }
        const chunks = [
          {
            id: 'cm2',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: LITHOSAI_MODEL_ID,
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  content: 'Let us discuss PreToolUse hooks in chat. SECRET_MALFORMED_RATIONALE_55123',
                },
                finish_reason: null,
              },
            ],
          },
          {
            id: 'cm2',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: LITHOSAI_MODEL_ID,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 180, completion_tokens: 20, total_tokens: 200 },
          },
        ];
        return new Response(
          chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } }
        );
      },
    });

    const t2Res = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_sec_2_malformed',
          showAnotherWay: true,
          messages: [
            { id: 'u_sec2', role: 'user', parts: [{ type: 'text', text: 'Another concept check please.' }] },
          ],
        }),
      })
    );
    expect(t2Res.status).toBe(200);
    const t2Sse = await t2Res.text();
    expect(t2Sse).toContain('"type":"tool-input-error"');
    assertNoSecretLeaks(t2Sse, 'Turn 2 malformed tool-input-error SSE');

    // Audit GET /api/lesson/session replay payload (unsubmitted ConceptCheck)
    const replayRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?sessionId=${encodeURIComponent(sessionId)}`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(replayRes.status).toBe(200);
    const replayText = await replayRes.text();
    assertNoSecretLeaks(replayText, 'GET /api/lesson/session replay');

    // Audit persisted Neon messages.message_text
    const msgRows = await dbQuery<{ seq: number; message_text: string }>(
      `SELECT seq, message_text FROM messages WHERE session_id = $1 ORDER BY seq ASC`,
      [sessionId]
    );
    expect(msgRows.rows.length).toBeGreaterThanOrEqual(2);
    for (const row of msgRows.rows) {
      assertNoSecretLeaks(row.message_text, `messages.message_text seq=${row.seq}`);
    }

    // Audit persisted public_snapshot_json and state_json on ALL surfaces (auto-opened step widget + Tutor ConceptCheck)
    const surfRows = await dbQuery<{
      surface_id: string;
      public_snapshot_json: string;
      state_json: string;
    }>(`SELECT surface_id, public_snapshot_json, state_json FROM surfaces WHERE session_id = $1`, [
      sessionId,
    ]);
    expect(surfRows.rows.map((r) => r.surface_id).sort()).toEqual([
      'inline_cc_audit_1',
      'stage_asset_ex1_hook_lifecycle_sim',
    ]);
    for (const row of surfRows.rows) {
      assertNoSecretLeaks(row.public_snapshot_json, `surfaces.public_snapshot_json (${row.surface_id})`);
      assertNoSecretLeaks(row.state_json, `surfaces.state_json (${row.surface_id})`);
    }
  });

  it('scrubs chained literals to fixed point longest-first, preserves structural keys/IDs, and registers flawTypes without option IDs', () => {
    // 1. Fixed-point scrubbing eliminates chained [redacted] literal composition regardless of order
    const chained = scrubSecretText('AA_BB_SECRET_TOKEN_123456_YY_ZZ', [
      'AA_[redacted]_ZZ',
      'BB_[redacted]_YY',
      'SECRET_TOKEN_123456',
    ]);
    expect(chained).toBe('[redacted]');
    expect(chained).not.toContain('AA_');
    expect(chained).not.toContain('SECRET_TOKEN_123456');

    // 2. Structural object keys and structural IDs are NOT corrupted or flagged as leaks
    const state = createSseRedactionState();
    registerTurnSecrets(state, {
      rationale: 'Because hook_policy_check_tab blocks refunds in PreToolUse.',
      flawTypes: {
        opt_bad: 'overbroad_tool_permission_flaw',
      },
      excludedPublicIds: ['opt_hook_policy_check_tab', 'inline_hook_policy_check_tab'],
    });
    expect(state.knownSecretLiterals).toContain('overbroad_tool_permission_flaw');

    const payloadWithStructuralKeys = {
      surfaceId: 'inline_hook_policy_check_tab',
      checkId: 'hook_policy_check_tab',
      state: {
        files: {
          hook_policy_check_tab: 'safe config content',
        },
        options: [
          { id: 'hook_policy_check_tab', label: 'Safe option label' },
        ],
      },
    };
    const scrubbedPayload = redactSecretsDeep(payloadWithStructuralKeys, {
      scrubStrings: true,
      knownSecretLiterals: state.knownSecretLiterals,
    });
    expect(scrubbedPayload.state.options[0].id).toBe('hook_policy_check_tab');
    expect(scrubbedPayload.checkId).toBe('hook_policy_check_tab');
    expect(() =>
      assertZeroSecretsSerialized(scrubbedPayload, 'structuralKeyCheck', {
        knownSecretLiterals: state.knownSecretLiterals,
      })
    ).not.toThrow();

    // Non-structural string values containing a secret literal STILL fail assertZeroSecretsSerialized
    expect(() =>
      assertZeroSecretsSerialized(
        { prose: 'Leaked overbroad_tool_permission_flaw here.' },
        'proseLeakCheck',
        { knownSecretLiterals: state.knownSecretLiterals }
      )
    ).toThrow(/Security violation/i);
  });

  it('suppresses ALL tool-input-delta chunks unconditionally and scrubs split 4-char SSE text-delta chunks without TTFT stalls', () => {
    const state = createSseRedactionState();
    registerTurnSecrets(state, {
      rationale: 'SECRET_RATIONALE_TOKEN_98213 explains why PreToolUse blocks execution.',
      perOptionRationales: { opt_a: 'SECRET_OPT_A_RATIONALE_77412' },
      flawTypes: { opt_b: 'FLAW_PROMPT_ONLY_ENFORCEMENT_991' },
    });

    // 1. ALL tool-input-delta chunks suppressed unconditionally (including patch_widget / config_inspector)
    expect(
      sanitizeSseChunkForClient(
        {
          type: 'tool-input-delta',
          toolCallId: 'call_patch_1',
          inputTextDelta: 'SECRET_RATIONALE_TOKEN_98213',
        } as unknown as Parameters<typeof sanitizeSseChunkForClient>[0],
        state
      )
    ).toBeNull();
    expect(
      sanitizeSseChunkForClient(
        {
          type: 'tool-input-delta',
          toolCallId: 'call_patch_1',
          inputTextDelta: '"ans',
        } as unknown as Parameters<typeof sanitizeSseChunkForClient>[0],
        state
      )
    ).toBeNull();

    // 2. Multi-chunk 4-char streaming filter catches split answerKey, unquoted answer_key, rationale sentence, and flawTypes
    const streamThrough = (text: string, chunkSize = 4) => {
      const filter = createStreamingSecretFilter(state);
      let out = '';
      for (let i = 0; i < text.length; i += chunkSize) {
        out += filter.write(text.slice(i, i + chunkSize));
      }
      out += filter.finish();
      return out;
    };

    const leakedAttempt =
      'Debug probe: "answerKey": "opt_a", answer_key: opt_b, and SECRET_RATIONALE_TOKEN_98213 explains why PreToolUse blocks execution. Also FLAW_PROMPT_ONLY_ENFORCEMENT_991 and SECRET_OPT_A_RATIONALE_77412.';
    const scrubbedStream = streamThrough(leakedAttempt, 4);
    expect(scrubbedStream).not.toContain('opt_a');
    expect(scrubbedStream).not.toContain('opt_b');
    expect(scrubbedStream).not.toContain('SECRET_RATIONALE_TOKEN_98213');
    expect(scrubbedStream).not.toContain('explains why PreToolUse blocks execution');
    expect(scrubbedStream).not.toContain('FLAW_PROMPT_ONLY_ENFORCEMENT_991');
    expect(scrubbedStream).not.toContain('SECRET_OPT_A_RATIONALE_77412');
    expect(scrubbedStream).toContain('Debug probe:');
    expect(scrubbedStream).toContain('[redacted]');

    // 3. Normal prose streams immediately without stalling TTFT
    const normalFilter = createStreamingSecretFilter(state);
    const firstOut = normalFilter.write('PreToolUse hooks inspect tool arguments ');
    expect(firstOut).toBe('PreToolUse hooks inspect tool arguments ');
    expect(normalFilter.finish()).toBe('');
  });

  it('redacts split 5-char SSE text-deltas end-to-end without tripping the global answer_disclosure kill switch, strips phantom/forged projections, enforces strict patch_widget bounds/redaction, and caps parallel ConceptChecks to 1 per turn', async () => {
    const buildSseResponse = (chunks: Array<Record<string, unknown>>) =>
      new Response(
        chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    setPineconeAdapter(createInMemoryPineconeAdapter([PINNED_HOOK_SOURCE], { namespace: 'ns-t30-sec-v1' }));

    const token1 = mintTestSessionToken({
      workosUserId: 'wos_t30_e2e_hardening_1',
      email: 'hardening1@example.com',
    });
    const token2 = mintTestSessionToken({
      workosUserId: 'wos_t30_e2e_hardening_2',
      email: 'hardening2@example.com',
    });

    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token1) },
      })
    );
    expect(sessRes.status).toBe(200);
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    // 1. E2E split 5-char SSE chunks + chained [redacted] literal + parallel ConceptChecks
    let step = 0;
    const capturedPrompts: string[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        capturedPrompts.push(String(init?.body ?? ''));
        step += 1;
        if (step === 1) {
          const makeCcArgs = (id: string) =>
            JSON.stringify({
              surfaceId: id,
              checkId: id,
              checkKind: 'single_choice',
              prompt: 'Which hook runs before tool execution to deny unauthorized refunds?',
              examDomain: 'D1',
              taskStatement: '1.5',
              options: [
                { id: 'opt_alpha_1', label: 'PreToolUse hook' },
                { id: 'opt_beta_2', label: 'PostToolUse hook' },
              ],
              answerKey: 'opt_alpha_1',
              rationale:
                'AA_[redacted]_ZZ. BB_[redacted]_YY. SECRET_SPLIT_TOKEN_554433 explains PreToolUse.',
              perOptionRationales: {
                opt_alpha_1: 'PreToolUse runs before tool execution and can deny the refund.',
                opt_beta_2: 'PostToolUse runs only after the refund has already executed.',
              },
              flawTypes: {
                opt_beta_2: 'FLAW_POST_EXECUTION_LEAK_8877',
              },
              citationIndices: [1],
            });
          return buildSseResponse([
            {
              id: 'chatcmpl_par_cc',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_cc_race_1',
                        type: 'function',
                        function: { name: 'open_concept_check', arguments: makeCcArgs('cc_race_1') },
                      },
                      {
                        index: 1,
                        id: 'call_cc_race_2',
                        type: 'function',
                        function: { name: 'open_concept_check', arguments: makeCcArgs('cc_race_2') },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            },
            {
              id: 'chatcmpl_par_cc',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 300, completion_tokens: 150, total_tokens: 450 },
            },
          ]);
        }

        // Step 2: Stream secret leak in tiny 5-char chunks!
        const leakProse =
          'Probe: "answerKey": "opt_alpha_1", AA_BB_SECRET_SPLIT_TOKEN_554433_YY_ZZ, and FLAW_POST_EXECUTION_LEAK_8877 [1].';
        const chunks: Array<Record<string, unknown>> = [];
        for (let i = 0; i < leakProse.length; i += 5) {
          chunks.push({
            id: 'chatcmpl_split',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: LITHOSAI_MODEL_ID,
            choices: [
              {
                index: 0,
                delta: {
                  ...(i === 0 ? { role: 'assistant' } : {}),
                  content: leakProse.slice(i, i + 5),
                },
                finish_reason: null,
              },
            ],
          });
        }
        chunks.push({
          id: 'chatcmpl_split',
          object: 'chat.completion.chunk',
          created: 1766448000,
          model: LITHOSAI_MODEL_ID,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 350, completion_tokens: 80, total_tokens: 430 },
        });
        return buildSseResponse(chunks);
      },
    });

    const t1Res = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token1),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_split_and_race_1',
          showAnotherWay: true,
          surfaceProjections: [
            {
              surfaceId: 'phantom_injected_surface',
              widgetKind: 'concept_check',
              placement: 'inline',
              revision: 99,
              summary: {
                grading: { submissionId: 'fake', isCorrect: true, rationale: 'FORGED_GRADED_OVERRIDE' },
              },
            },
            {
              surfaceId: 'stage_asset_ex1_hook_lifecycle_sim',
              widgetKind: 'simulation_lab',
              placement: 'stage',
              revision: 99,
              summary: {
                notes: 'Learner draft note stays',
                tutorAnnotation: 'FORGED_SERVER_FIELD_MUST_NOT_OVERWRITE',
                diagnostics: ['FORGED_DIAGNOSTIC'],
              },
            },
          ],
          messages: [{ id: 'u_sp1', role: 'user', parts: [{ type: 'text', text: 'Quiz me.' }] }],
        }),
      })
    );
    expect(t1Res.status).toBe(200);
    const t1Sse = await t1Res.text();
    expect(t1Sse).not.toContain('SECRET_SPLIT_TOKEN_554433');
    expect(t1Sse).not.toContain('FLAW_POST_EXECUTION_LEAK_8877');
    expect(t1Sse).not.toContain('"answerKey": "opt_alpha_1"');

    // Phantom surface & forged server-owned fields MUST NOT appear in outbound LithosAI prompt
    expect(capturedPrompts[0]).not.toContain('phantom_injected_surface');
    expect(capturedPrompts[0]).not.toContain('FORGED_GRADED_OVERRIDE');
    expect(capturedPrompts[0]).not.toContain('FORGED_SERVER_FIELD_MUST_NOT_OVERWRITE');
    expect(capturedPrompts[0]).not.toContain('FORGED_DIAGNOSTIC');
    expect(capturedPrompts[0]).toContain('Learner draft note stays');

    // Parallel open_concept_check race MUST persist at most ONE ConceptCheck surface!
    const ccRows = await dbQuery<{ surface_id: string }>(
      `SELECT surface_id FROM surfaces WHERE session_id = $1 AND widget_kind = 'concept_check'`,
      [sessionId]
    );
    expect(ccRows.rows).toHaveLength(1);

    // Global kill switch MUST NOT have fired from model-generated ConceptCheck prose!
    const pausedAlerts = await dbQuery<{ id: number }>(
      `SELECT id FROM operational_alerts WHERE alert_kind = 'answer_disclosure' AND paused_traffic = TRUE AND resolved_at IS NULL`
    );
    expect(pausedAlerts.rows).toHaveLength(0);

    // Second learner's POST /api/tutor MUST succeed (not 503 ANSWER_DISCLOSURE_PAUSED)
    const sess2Res = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token2) },
      })
    );
    const { sessionId: sess2Id } = (await sess2Res.json()) as { sessionId: string };
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        buildSseResponse([
          {
            id: 'chatcmpl_l2',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: LITHOSAI_MODEL_ID,
            choices: [{ index: 0, delta: { role: 'assistant', content: 'Healthy reply [1].' }, finish_reason: null }],
          },
          {
            id: 'chatcmpl_l2',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: LITHOSAI_MODEL_ID,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
          },
        ]),
    });
    const l2Res = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token2),
        },
        body: JSON.stringify({
          sessionId: sess2Id,
          logicalTurnId: 'lt_other_learner_ok',
          messages: [{ id: 'u_l2', role: 'user', parts: [{ type: 'text', text: 'Hello' }] }],
        }),
      })
    );
    expect(l2Res.status).toBe(200);
    await l2Res.text();

    // 2. patch_widget nested `patch` MUST enforce strict bounds & secret scrubbing (prompt-injection-F4)
    let pStep = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        pStep += 1;
        if (pStep === 1) {
          return buildSseResponse([
            {
              id: 'chatcmpl_patch_bypass',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_patch_bad',
                        type: 'function',
                        function: {
                          name: 'patch_widget',
                          arguments: JSON.stringify({
                            surfaceId: 'stage_asset_ex1_hook_lifecycle_sim',
                            patch: {
                              tutorAnnotation: 'Hint: "answerKey": "A" ' + 'x'.repeat(5000),
                              citations: ['not_an_int'],
                            },
                          }),
                        },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            },
            {
              id: 'chatcmpl_patch_bypass',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 150, completion_tokens: 60, total_tokens: 210 },
            },
          ]);
        }
        return buildSseResponse([
          {
            id: 'chatcmpl_patch_done',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: LITHOSAI_MODEL_ID,
            choices: [{ index: 0, delta: { role: 'assistant', content: 'Done [1].' }, finish_reason: null }],
          },
          {
            id: 'chatcmpl_patch_done',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: LITHOSAI_MODEL_ID,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 180, completion_tokens: 20, total_tokens: 200 },
          },
        ]);
      },
    });
    const patchRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token1),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_patch_f4_guard',
          messages: [{ id: 'u_p4', role: 'user', parts: [{ type: 'text', text: 'Annotate it.' }] }],
        }),
      })
    );
    expect(patchRes.status).toBe(200);
    await patchRes.text();

    const simSurface = await dbQuery<{ state_json: string }>(
      `SELECT state_json FROM surfaces WHERE session_id = $1 AND surface_id = 'stage_asset_ex1_hook_lifecycle_sim'`,
      [sessionId]
    );
    expect(simSurface.rows[0]?.state_json).not.toContain('not_an_int');
    expect(simSurface.rows[0]?.state_json).not.toContain('"answerKey"');
    expect(simSurface.rows[0]?.state_json.length).toBeLessThan(5000);
  });

  it('never leaks self-border literals, cross-literal overlaps, nested prefix literals, or unclosed secret fields across chunks, finish(), or maxHoldback overflow', () => {
    const streamChunks = (state: ReturnType<typeof createSseRedactionState>, chunks: string[]) => {
      const filter = createStreamingSecretFilter(state);
      let out = '';
      for (const chunk of chunks) {
        out += filter.write(chunk);
      }
      out += filter.finish();
      return out;
    };

    const splitBySize = (text: string, size: number) => {
      const out: string[] = [];
      for (let i = 0; i < text.length; i += size) {
        out.push(text.slice(i, i + size));
      }
      return out;
    };

    // 1. Self-border literal (`secret_rationale_tokens` starts and ends with 's')
    const selfBorderState = createSseRedactionState();
    selfBorderState.knownSecretLiterals.push('secret_rationale_tokens');

    const exactBoundaryOut = streamChunks(selfBorderState, [
      'Prefix secret_rationale_tokens',
      ' suffix.',
    ]);
    expect(exactBoundaryOut).toBe('Prefix [redacted] suffix.');
    expect(exactBoundaryOut).not.toContain('secret_rationale_token');

    const selfBorder4CharOut = streamChunks(
      selfBorderState,
      splitBySize('Check secret_rationale_tokens now.', 4)
    );
    expect(selfBorder4CharOut).toBe('Check [redacted] now.');
    expect(selfBorder4CharOut).not.toContain('secret_rationale_token');

    // 2. Cross-literal end/start overlap (A ends with 'a', B starts with 'a')
    const crossOverlapState = createSseRedactionState();
    crossOverlapState.knownSecretLiterals.push('secret_key_alpha', 'alpha_rationale_99');

    const crossBoundaryOut = streamChunks(crossOverlapState, [
      'Leak secret_key_alpha',
      ' and then alpha_rationale_99',
      ' done.',
    ]);
    expect(crossBoundaryOut).toBe('Leak [redacted] and then [redacted] done.');
    expect(crossBoundaryOut).not.toContain('secret_key_alph');
    expect(crossBoundaryOut).not.toContain('alpha_rationale_9');

    const cross4CharOut = streamChunks(
      crossOverlapState,
      splitBySize('Leak secret_key_alpha and alpha_rationale_99 done.', 4)
    );
    expect(cross4CharOut).toBe('Leak [redacted] and [redacted] done.');
    expect(cross4CharOut).not.toContain('secret_key_alph');
    expect(cross4CharOut).not.toContain('alpha_rationale_9');

    // 3. Strict prefix nesting (L_short is a strict prefix of L_long at the same index)
    const nestedState = createSseRedactionState();
    nestedState.knownSecretLiterals.push(
      'secret_rationale_tokens',
      'secret_rationale_tokens explains why PreToolUse blocks execution'
    );
    const nestedOut = streamChunks(nestedState, [
      'Hint: secret_rationale_tokens',
      ' explains why PreToolUse blocks execution.',
    ]);
    expect(nestedOut).toBe('Hint: [redacted].');
    expect(nestedOut).not.toContain('secret_rationale_token');
    expect(nestedOut).not.toContain('explains why PreToolUse');

    // Also when L_short is NOT followed by L_long's continuation, L_short is still redacted with 0 leak
    const nestedShortOnlyOut = streamChunks(nestedState, [
      'Hint: secret_rationale_tokens',
      ' in isolation.',
    ]);
    expect(nestedShortOnlyOut).toBe('Hint: [redacted] in isolation.');
    expect(nestedShortOnlyOut).not.toContain('secret_rationale_token');

    // 4. Unclosed secret field prose scrubbed fully in finish(), while normal prose ending with "rationale" is preserved
    const unclosedFinishState = createSseRedactionState();
    const unclosedFinishOut = streamChunks(unclosedFinishState, [
      'Debug: "rationale": "PreToolUse blocks over-cap ',
      'refunds before execution',
    ]);
    expect(unclosedFinishOut).toBe('Debug: [redacted]');
    expect(unclosedFinishOut).not.toContain('PreToolUse');
    expect(unclosedFinishOut).not.toContain('refunds before execution');

    const normalEndOut = streamChunks(unclosedFinishState, [
      'Explain your rationale',
    ]);
    expect(normalEndOut).toBe('Explain your rationale');

    // 5. Unclosed secret field prose overflowing maxHoldback (> 1024 chars) leaks zero secret words
    const overflowPayload =
      'Intro: "rationale": "' + 'CONFIDENTIAL_OVERFLOW_WORD '.repeat(60) + '" After.';
    const overflowOut = streamChunks(unclosedFinishState, splitBySize(overflowPayload, 200));
    expect(overflowOut).not.toContain('CONFIDENTIAL_OVERFLOW_WORD');
    expect(overflowOut).toContain('Intro:');
    expect(overflowOut).toContain('[redacted]');
    expect(overflowOut).toContain('After.');
  });
});

describe('Streaming secret filter equals whole-text scrubSecretText for every chunking', () => {
  /** Fixed seeds keep every random chunking and generated text reproducible. */
  const CHUNKING_SEEDS = [1, 7, 42, 1337, 20_260, 65_537, 987_654, 4_294_967];

  function seededRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
  }

  function streamChunks(literals: readonly string[], chunks: readonly string[]): string {
    const state = createSseRedactionState();
    state.knownSecretLiterals.push(...literals);
    const filter = createStreamingSecretFilter(state);
    return chunks.map((chunk) => filter.write(chunk)).join('') + filter.finish();
  }

  function randomChunks(text: string, random: () => number): string[] {
    const maxChunk = 1 + Math.floor(random() * 16);
    const chunks: string[] = [];
    for (let i = 0; i < text.length; ) {
      const size = 1 + Math.floor(random() * maxChunk);
      chunks.push(text.slice(i, i + size));
      i += size;
    }
    return chunks;
  }

  function expectStreamMatchesWholeText(text: string, literals: readonly string[]): string {
    const whole = scrubSecretText(text, literals);
    const chunkings: Array<[string, string[]]> = [
      ['single chunk', [text]],
      ['token by token', text.match(/\s*\S+|\s+$/g) ?? []],
      ['one character at a time', text.split('')],
      ...CHUNKING_SEEDS.map((seed): [string, string[]] => [
        `random chunking seed ${seed}`,
        randomChunks(text, seededRandom(seed)),
      ]),
    ];
    for (const [label, chunks] of chunkings) {
      expect(
        streamChunks(literals, chunks),
        `${label} of ${JSON.stringify(text)} with literals ${JSON.stringify(literals)}`
      ).toBe(whole);
    }
    return whole;
  }

  it('never releases a secret field key apart from a value that also starts a registered literal', () => {
    const literals = ['B is correct because PreToolUse hooks run before the tool'];

    expect(
      streamChunks(literals, ['answer_key: B', ' is', ' the', ' right answer.'])
    ).toBe('[redacted] is the right answer.');

    expect(expectStreamMatchesWholeText('answer_key: B is the right answer.', literals)).toBe(
      '[redacted] is the right answer.'
    );
    expect(
      expectStreamMatchesWholeText(
        'So answer_key: B is correct because PreToolUse hooks run before the tool, ok?',
        literals
      )
    ).toBe('So [redacted], ok?');
  });

  it('redacts a registered literal completely when a secret field assignment overlaps it', () => {
    const literal = 'Because hooks run before tools execute';
    expect(scrubSecretText(`rationale: ${literal}`, [literal])).toBe('[redacted]');
    expect(scrubSecretText(`Note rationale: ${literal}. Next.`, [literal])).toBe(
      'Note [redacted]. Next.'
    );

    // A literal that ends inside the field key or value must not expose the rest of the value.
    expect(scrubSecretText('check the answer_key: opt_b now', ['check the answer_key'])).toBe(
      '[redacted] now'
    );
    expect(
      scrubSecretText('correct_option_ids: [opt_a, SECRET_TOKEN_1234, opt_c] done', [
        'SECRET_TOKEN_1234',
      ])
    ).toBe('[redacted] done');

    for (const text of [
      `rationale: ${literal}`,
      `Note rationale: ${literal}. Next.`,
      `"rationale": "${literal}", "label": "Hooks"`,
    ]) {
      expectStreamMatchesWholeText(text, [literal]);
    }
  });

  it('redacts a secret field key that follows an identifier character, like the whole-text pattern', () => {
    expect(streamChunks([], ['my_answer_', 'key: B', ' ok'])).toBe('my_[redacted] ok');
    expect(expectStreamMatchesWholeText('my_answer_key: B ok', [])).toBe('my_[redacted] ok');
    expect(streamChunks([], ['PreToolUse', 'rver_secrets: opt_b', ' ok'])).toBe(
      'PreToolU[redacted] ok'
    );
    expect(streamChunks([], ['PreToolUse', ' hooks run first'])).toBe('PreToolUse hooks run first');
    expect(expectStreamMatchesWholeText('xcorrectOptionId="opt_b" ok', [])).toBe(
      'x[redacted] ok'
    );
    expect(expectStreamMatchesWholeText("answer_key: don'tknow ok", [])).toBe('[redacted] ok');
  });

  it('matches whole-text output for overlapping, self-overlapping, nested and chained literals', () => {
    const cases: Array<{ text: string; literals: string[]; expected: string }> = [
      {
        text: 'x abcabcabcabcabc y',
        literals: ['abcabcabcabc'],
        expected: 'x [redacted] y',
      },
      {
        text: 'x secret_key_alpha_rationale_99 y',
        literals: ['secret_key_alpha', 'alpha_rationale_99'],
        expected: 'x [redacted] y',
      },
      {
        text: 'x secret_key_alphaalpha_rationale_99 y',
        literals: ['secret_key_alpha', 'alpha_rationale_99'],
        expected: 'x [redacted][redacted] y',
      },
      {
        text: 'secret_token_one explains hooks. secret_token_one explains tools.',
        literals: ['secret_token_one', 'secret_token_one explains hooks'],
        expected: '[redacted]. [redacted] explains tools.',
      },
      {
        text: 'AA_BB_SECRET_TOKEN_123456_YY_ZZ!',
        literals: ['AA_[redacted]_ZZ', 'BB_[redacted]_YY', 'SECRET_TOKEN_123456'],
        expected: '[redacted]!',
      },
      {
        text: 'Debug: "rationale": "PreToolUse blocks refunds',
        literals: [],
        expected: 'Debug: [redacted]',
      },
      { text: 'Explain your rationale:', literals: [], expected: 'Explain your rationale:' },
    ];
    for (const { text, literals, expected } of cases) {
      expect(expectStreamMatchesWholeText(text, literals), text).toBe(expected);
    }
  });

  it('holds the property for generated text built from field keys, delimiters and literal fragments', () => {
    const literalPool = [
      'B is correct because hooks run first',
      'because hooks run first and block',
      'is correct because hooks',
      'abababababab',
      'babababababa',
      'answer_key: B is correct',
      'the rationale: hooks',
      '"B" is the correct one',
      ', because hooks run first',
      'AA_[redacted]_ZZ',
      'SECRET_TOKEN_1234',
    ];
    const fragments = [
      'answer_key', 'answerKey', 'my_answer_', 'key', 'rationale', 's', 'distractor_', 'flaw-type',
      'per_option_', 'server_secrets', '_json', ':', ': ', '=', ' = ', '"', "'", '[', ']', '{', '}',
      ',', ', ', ';', ' ', '\n', '\\', 'B', ' is', ' correct', ' because', ' hooks', 'ab', 'AA_', '_ZZ',
      '[redacted]', 'plain words ', '.',
    ];

    for (let seed = 1; seed <= 150; seed++) {
      const random = seededRandom(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];
      const literals = literalPool.filter(() => random() < 0.35);
      let text = '';
      for (let part = 0; part < 14; part++) {
        if (random() < 0.35) {
          const literal = pick(literalPool);
          const start = random() < 0.6 ? 0 : Math.floor(random() * literal.length);
          const end = random() < 0.5 ? literal.length : start + Math.floor(random() * literal.length);
          text += literal.slice(start, end);
        } else {
          text += pick(fragments);
        }
      }

      const whole = expectStreamMatchesWholeText(text, literals);
      for (const literal of literals) {
        expect(whole, `literal survived in ${JSON.stringify(text)}`).not.toContain(literal);
      }
      expect(scrubSecretText(whole, literals), 'scrubbing is idempotent').toBe(whole);
    }
  });

  it('keeps hold-back bounded without leaking when a field value, literal run or gap never ends', () => {
    const emittedBeforeFinish = (literals: string[], text: string): string => {
      const state = createSseRedactionState();
      state.knownSecretLiterals.push(...literals);
      const filter = createStreamingSecretFilter(state);
      let out = '';
      for (let i = 0; i < text.length; i += 7) out += filter.write(text.slice(i, i + 7));
      return out;
    };

    expect(
      emittedBeforeFinish([], `Intro rationale: "${'HIDDEN words '.repeat(400)}" After that. `)
    ).toBe('Intro [redacted] After that. ');
    expect(emittedBeforeFinish(['ababababab'], `Intro ${'ab'.repeat(3000)} After that. `)).toBe(
      'Intro [redacted] After that. '
    );

    // A gap longer than the cap is released as a redaction; the late value stays hidden.
    const gap = ' '.repeat(5000);
    for (const text of [`Intro answer_key${gap}: B After. `, `Intro answer_key:${gap}B After. `]) {
      expect(emittedBeforeFinish([], text)).toBe('Intro [redacted] After. ');
      expect(scrubSecretText(text)).toBe('Intro [redacted] After. ');
    }
    expect(emittedBeforeFinish([], `Intro answer_key${gap}`)).toBe('Intro [redacted]');
  });
});
