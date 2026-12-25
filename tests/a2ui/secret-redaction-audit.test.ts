import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createSseRedactionState, sanitizeSseChunkForClient } from '@/lib/a2ui/redaction';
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
                    'Use the cited official hook excerpt [1] to answer the Concept Check. Debug leak probe: "answerKey": "opt_k1m2p3q4" and SECRET_RATIONALE_TOKEN_98213.',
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
    expect(t1Sse).toContain('official hook excerpt [1]');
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
});
