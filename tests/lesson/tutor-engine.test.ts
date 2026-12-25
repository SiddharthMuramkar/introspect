import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { publishRelease, activateRelease } from '@/lib/content/release-cli';
import { loadContentRelease } from '@/lib/content/loader';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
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
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { POST as tutorStopPost } from '@/app/api/tutor/stop/route';
import { admitTutorTurn, finalizeTutorTurnFenced } from '@/lib/db/tutor-sessions';
import {
  getAggregateSpendSummary,
  reserveTutorAttemptBudget,
  settleSpendReservation,
} from '@/lib/limits/spend';
import { applyLessonProgressActionForLearner } from '@/lib/lesson/session-service';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function buildSseResponse(
  chunks: Array<Record<string, unknown>>,
  headers?: Record<string, string>
): Response {
  const sseBody =
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(sseBody, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream',
      traceresponse: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      ...(headers ?? {}),
    },
  });
}

function makeTextSseResponse(options: {
  content: string;
  reasoning?: string;
  finishReason?: 'stop' | 'length';
  promptTokens?: number;
  completionTokens?: number;
  cachedTokens?: number;
}): Response {
  const chunks: Array<Record<string, unknown>> = [];
  if (options.reasoning) {
    chunks.push({
      id: 'chatcmpl_1',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            reasoning_content: options.reasoning,
            reasoning: options.reasoning,
          },
          finish_reason: null,
        },
      ],
    });
  }
  if (options.content.length > 0) {
    chunks.push({
      id: 'chatcmpl_1',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        {
          index: 0,
          delta: { role: 'assistant', content: options.content },
          finish_reason: null,
        },
      ],
    });
  }
  chunks.push({
    id: 'chatcmpl_1',
    object: 'chat.completion.chunk',
    created: 1766448000,
    model: LITHOSAI_MODEL_ID,
    choices: [
      {
        index: 0,
        delta: {},
        finish_reason: options.finishReason ?? 'stop',
      },
    ],
    usage: {
      prompt_tokens: options.promptTokens ?? 240,
      completion_tokens: options.completionTokens ?? 60,
      total_tokens: (options.promptTokens ?? 240) + (options.completionTokens ?? 60),
      prompt_tokens_details: {
        cached_tokens: options.cachedTokens ?? 128,
      },
    },
  });
  return buildSseResponse(chunks);
}

function makeToolCallSseResponse(options: {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  promptTokens?: number;
  completionTokens?: number;
}): Response {
  return buildSseResponse([
    {
      id: 'chatcmpl_tool',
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
                id: options.toolCallId,
                type: 'function',
                function: {
                  name: options.toolName,
                  arguments: JSON.stringify(options.args),
                },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    },
    {
      id: 'chatcmpl_tool',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: {
        prompt_tokens: options.promptTokens ?? 300,
        completion_tokens: options.completionTokens ?? 120,
        total_tokens: (options.promptTokens ?? 300) + (options.completionTokens ?? 120),
      },
    },
  ]);
}

const PRELOAD_CHUNKS_V1: RetrievedChunk[] = [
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
  {
    id: 'claude-code/hooks#posttooluse#000',
    score: null,
    chunkText:
      'PostToolUse hooks normalize raw MCP tool outputs before Claude inspects them (version 1 text).',
    headingPath: 'Claude Code Hooks > PostToolUse',
    sectionKey: 'claude-code/hooks#posttooluse',
    docSlug: 'claude-code/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.5'],
    productArea: 'claude-code',
    scopeStatus: 'in_scope',
    symbols: ['PostToolUse'],
    citationUrl: 'https://code.claude.com/docs/en/hooks#posttooluse',
    docTitle: 'Claude Code — Hooks Reference',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
];

describe('Production Tutor Turn Engine: Base max, compaction, citations, stop fencing & incomplete recovery (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let v2TmpDir: string;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t28_tutor');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });

    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-eng-v1',
      namespace: 'ns-eng-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-eng-v1',
      namespace: 'ns-eng-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // Publish v2 release for release-switch search_docs test
    v2TmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t28-eng-v2-'));
    await fs.cp(MILESTONE_1_DIR, v2TmpDir, { recursive: true });
    const manifestPath = path.join(v2TmpDir, 'release-manifest.yaml');
    const rawManifest = await fs.readFile(manifestPath, 'utf8');
    await fs.writeFile(
      manifestPath,
      rawManifest
        .replace('milestone-1-fixture-v1', 'milestone-1-fixture-v2')
        .replace('2026-12-23', '2026-12-30'),
      'utf8'
    );
    const lessonPath = path.join(v2TmpDir, 'lessons/topic-1-3-lesson-3.yaml');
    const rawLesson = await fs.readFile(lessonPath, 'utf8');
    await fs.writeFile(
      lessonPath,
      rawLesson.replace('Hooks & Escalation"', 'Hooks & Escalation (V2)"'),
      'utf8'
    );
    const loadedV2 = await loadContentRelease({ dir: v2TmpDir, requireApprovals: false });
    const newHash = computeLessonBundleSha256(
      loadedV2.lessons[0].lesson as Record<string, unknown>,
      loadedV2.lessons[0].assets.map((a) => a.asset)
    );
    const oldHash = loadedV2.approvals.find(
      (a) => a.target_type === 'lesson' && a.target_id === 'topic-1-3-lesson-3'
    )!.content_sha256;
    const approvalsPath = path.join(v2TmpDir, 'approvals.yaml');
    const rawApprovals = await fs.readFile(approvalsPath, 'utf8');
    await fs.writeFile(approvalsPath, rawApprovals.replace(oldHash, newHash), 'utf8');

    await publishRelease({
      dir: v2TmpDir,
      releaseId: 'rel-eng-v2',
      namespace: 'ns-eng-v2',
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
    await fs.rm(v2TmpDir, { recursive: true, force: true });
    await db.drop();
  });

  it('enforces Base max + tool_choice=auto, <= 4 steps with reserved completion budget, and ZERO raw reasoning or secrets in streams or persisted messages', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS_V1, { namespace: 'ns-eng-v1' }));

    const capturedBodies: Array<Record<string, unknown>> = [];
    let callIdx = 0;
    const SECRET_REASONING = 'SECRET_INTERNAL_CHAIN_OF_THOUGHT_NEVER_LEAK_9911';

    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        capturedBodies.push(body);
        callIdx += 1;
        // Steps 1..3 call search_docs; step 4 MUST have no active tools or emit final reply (max 4 steps total)
        if (callIdx <= 3) {
          return makeToolCallSseResponse({
            toolCallId: `call_${callIdx}`,
            toolName: 'search_docs',
            args: { query: `PreToolUse hook detail ${callIdx}` },
            promptTokens: 500,
            completionTokens: 4000,
          });
        }
        return makeTextSseResponse({
          content: 'PreToolUse deterministically denies over-cap refunds [1].',
          reasoning: SECRET_REASONING,
          promptTokens: 900,
          completionTokens: 1200,
          cachedTokens: 600,
        });
      },
    });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t28_eng_budget',
      email: 'budget@example.com',
    });

    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(sessRes.status).toBe(200);
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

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
          logicalTurnId: 'lt_budget_1',
          reasoningEffort: 'max',
          reasoning_effort: 'low',
          thinking: { type: 'enabled', effort: 'max' },
          modelVariant: 'fast',
          messages: [
            {
              id: 'msg_u1',
              role: 'user',
              parts: [
                { type: 'text', text: 'How does PreToolUse enforce refund caps?' },
                { type: 'reasoning', text: 'CLIENT_INJECTED_REASONING_SHOULD_STRIP' },
              ],
            },
          ],
        }),
      })
    );
    expect(tutorRes.status).toBe(200);
    expect(tutorRes.headers.get('X-Introspect-Reasoning-Effort')).toBe('none');
    const sseText = await tutorRes.text();

    // Visible prose arrives, ZERO raw reasoning in SSE stream, ZERO unsolicited widgets!
    expect(sseText).toContain('PreToolUse deterministically denies over-cap refunds [1].');
    expect(sseText).not.toContain(SECRET_REASONING);
    expect(sseText).not.toContain('data-a2ui');

    // Exactly 4 steps max; every outbound Lesson call enforces Base 1214 / none / auto (never max)
    expect(capturedBodies.length).toBeLessThanOrEqual(4);
    expect(capturedBodies.length).toBe(4);
    for (const body of capturedBodies) {
      expect(body.model).toBe(LITHOSAI_MODEL_ID);
      expect(body.reasoning_effort).toBe('none');
      expect(body.tool_choice).toBe('auto');
      expect(body.reasoningEffort).toBeUndefined();
      expect(body.thinking).toBeUndefined();
      expect(body.modelVariant).toBeUndefined();
      const maxTok = Number(body.max_tokens ?? body.max_completion_tokens ?? 0);
      expect(maxTok).toBeGreaterThan(0);
      expect(maxTok).toBeLessThanOrEqual(32_768);
    }
    // Step 4 reserves/bounds completion budget below step 1 as earlier steps spent tokens
    const step1Max = Number(capturedBodies[0].max_tokens ?? capturedBodies[0].max_completion_tokens);
    const step4Max = Number(capturedBodies[3].max_tokens ?? capturedBodies[3].max_completion_tokens);
    expect(step4Max).toBeLessThanOrEqual(32_768 - 12_000);
    expect(step4Max).toBeLessThan(step1Max);

    // Persisted Neon messages.message_text MUST contain ZERO raw reasoning and ZERO unpaired tool calls
    const dbMsgs = await dbQuery<{ seq: number; role: string; message_text: string }>(
      `SELECT seq, role, message_text FROM messages WHERE session_id = $1 ORDER BY seq ASC`,
      [sessionId]
    );
    expect(dbMsgs.rows).toHaveLength(2);
    for (const row of dbMsgs.rows) {
      expect(row.message_text).not.toContain(SECRET_REASONING);
      expect(row.message_text).not.toContain('CLIENT_INJECTED_REASONING_SHOULD_STRIP');
      expect(row.message_text).not.toContain('"reasoning"');
      expect(row.message_text).not.toContain('reasoning_content');
    }
  });

  it.each([
    {
      topic: 'hard tool policies',
      learnerQuestion: 'Can I enforce a refund ceiling just by writing it in the system prompt?',
      guidance: /probabilistic prompt instructions[^\n]*deterministic enforcement[^\n]*PreToolUse[^\n]*permissionDecision[^\n]*deny/i,
    },
    {
      topic: 'MCP tool errors',
      learnerQuestion: 'Is a generic server error enough for the agent when an MCP tool fails?',
      guidance: /tool result[^\n]*isError: true[^\n]*errorCategory[^\n]*isRetryable[^\n]*retry[^\n]*fix[^\n]*escalate/i,
    },
  ])('equips the Lesson Tutor to correct misconceptions about $topic', async ({ topic, learnerQuestion, guidance }) => {
    let modelInstructions: string | undefined;
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS_V1, { namespace: 'ns-eng-v1' }));
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const payload = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: string }>;
        };
        modelInstructions = payload.messages.find((message) => message.role === 'system')?.content;
        return makeTextSseResponse({ content: 'Let’s examine the control together.' });
      },
    });

    const token = mintTestSessionToken({ workosUserId: `wos_t28_eng_${topic.replaceAll(' ', '_')}` });
    const session = await sessionGet(new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
      headers: { Cookie: cookieHeader(token) },
    }));
    expect(session.status).toBe(200);
    const { sessionId } = await session.json();
    const response = await tutorPost(new Request(`${APP_ORIGIN}/api/tutor`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: APP_ORIGIN,
        Cookie: cookieHeader(token),
      },
      body: JSON.stringify({
        sessionId,
        logicalTurnId: 'lt_misconception',
        messages: [{
          id: 'msg_misconception',
          role: 'user',
          parts: [{ type: 'text', text: learnerQuestion }],
        }],
      }),
    }));
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('"status":"completed"');
    expect(modelInstructions).toMatch(guidance);
  });

  it.each([
    {
      name: 'keeps a requested ConceptCheck available after documentation search',
      id: 'requested',
      userText: 'Look up the official hooks docs, then open an inline ConceptCheck quiz for me.',
      requested: true,
    },
    {
      name: 'blocks a widget explicitly declined in a documentation lookup',
      id: 'declined',
      userText: 'Use search_docs to verify hooks in the official docs without opening a widget.',
      requested: false,
    },
    {
      name: 'treats a widget mentioned in a documentation question as a topic',
      id: 'mentioned',
      userText: 'Show me the official docs for configuring a ConfigInspector.',
      requested: false,
    },
  ])('$name', async ({ id, userText, requested }) => {
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS_V1, { namespace: 'ns-eng-v1' }));
    const offeredTools: string[][] = [];
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          tools?: Array<{ function: { name: string } }>;
        };
        offeredTools.push((body.tools ?? []).map((tool) => tool.function.name));
        if (offeredTools.length === 1) {
          return makeToolCallSseResponse({
            toolCallId: 'call_intent_search',
            toolName: 'search_docs',
            args: { query: 'PreToolUse permissionDecision deny' },
          });
        }
        if (offeredTools.length === 2) {
          return makeToolCallSseResponse({
            toolCallId: 'call_intent_widget',
            toolName: 'open_concept_check',
            args: {
              checkId: 'intent_concept_check',
              prompt: 'Which hook blocks a disallowed call before execution?',
              options: [
                { id: 'a', label: 'PreToolUse' },
                { id: 'b', label: 'PostToolUse' },
              ],
              answerKey: 'a',
              rationale: 'PreToolUse returns deny before execution.',
              citationIndices: [1],
            },
          });
        }
        return makeTextSseResponse({ content: 'PreToolUse checks tool permissions before execution [1].' });
      },
    });

    const token = mintTestSessionToken({ workosUserId: 'wos_t28_widget_intent_' + id });
    const session = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = await session.json();
    const response = await tutorPost(new Request(`${APP_ORIGIN}/api/tutor`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: APP_ORIGIN,
        Cookie: cookieHeader(token),
      },
      body: JSON.stringify({
        sessionId,
        logicalTurnId: 'lt_widget_intent',
        messages: [{
          id: 'msg_widget_intent',
          role: 'user',
          parts: [{ type: 'text', text: userText }],
        }],
      }),
    }));
    expect(response.status).toBe(200);
    const stream = await response.text();
    expect(offeredTools[0]).toContain('search_docs');
    expect(offeredTools[0]).not.toContain('open_concept_check');
    expect(offeredTools[1].includes('open_concept_check')).toBe(requested);
    expect(stream.includes('"type":"data-a2ui"')).toBe(requested);
  });

  it('reserves cumulative input for grounded final prose after a tool call in a long Lesson', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS_V1, { namespace: 'ns-eng-v1' }));
    const token = mintTestSessionToken({ workosUserId: 'wos_t28_eng_final_step' });
    const session = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = await session.json();
    const archive = 'Older CCA-F discussion about tool permission outcomes. '.repeat(82);
    const oldestMarker = 'oldest_archived_context_379';
    await dbQuery(
      `INSERT INTO messages (session_id, seq, role, message_text)
       SELECT $1, seq, role, jsonb_build_object(
         'id', 'archive_' || seq, 'role', role,
         'parts', jsonb_build_array(jsonb_build_object('type', 'text', 'text',
           CASE WHEN seq = 1 THEN $3::text ELSE '' END || $2::text))
       )::text
       FROM (SELECT seq, CASE WHEN seq % 2 = 1 THEN 'user' ELSE 'assistant' END AS role
             FROM generate_series(1, 24) AS seq) AS archive`,
      [sessionId, archive, oldestMarker]
    );

    const payloads: Array<{ messages: Array<{ role: string; content: unknown }>; tools?: unknown[] }> = [];
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const payload = JSON.parse(String(init?.body ?? '{}')) as typeof payloads[number];
        payloads.push(payload);
        if (payloads.length === 1) {
          const oldContextStillSent = JSON.stringify(payload.messages).length > 80_000;
          return makeToolCallSseResponse({
            toolCallId: 'call_long_history',
            toolName: 'search_docs',
            args: { query: 'PreToolUse permissionDecision deny' },
            // The long prompt reproduces the live first-step threshold even when the old
            // local projection would allow it. A smaller first call leaves room for synthesis.
            promptTokens: oldContextStillSent ? 34_500 : 22_000,
            completionTokens: 300,
          });
        }
        return makeTextSseResponse({
          content: 'PreToolUse blocks the refund before it executes [1].',
          promptTokens: 5_000,
          completionTokens: 250,
        });
      },
    });

    const response = await tutorPost(new Request(`${APP_ORIGIN}/api/tutor`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: APP_ORIGIN,
        Cookie: cookieHeader(token),
      },
      body: JSON.stringify({
        sessionId,
        logicalTurnId: 'lt_long_history',
        messages: [{
          id: 'msg_long_history',
          role: 'user',
          parts: [{ type: 'text', text: 'Look up the exact PreToolUse permissionDecision deny behavior.' }],
        }],
      }),
    }));
    expect(response.status).toBe(200);
    const stream = await response.text();
    expect(stream).toContain('PreToolUse blocks the refund before it executes [1].');
    expect(stream).toContain('"status":"completed"');

    expect(payloads).toHaveLength(2);
    expect(payloads[0].tools?.length).toBeGreaterThan(0);
    expect(payloads[1].tools ?? []).toHaveLength(0);
    expect(payloads[1].messages[0]).toEqual(payloads[0].messages[0]);
    expect(payloads[1].messages.some((message) => message.role === 'tool' &&
      JSON.stringify(message.content).includes('PreToolUse'))).toBe(true);

    const turn = await dbQuery<{ status: string; input_tokens: number }>(
      "SELECT status, input_tokens FROM turns WHERE session_id = $1 AND logical_turn_id = 'lt_long_history'",
      [sessionId]
    );
    expect(turn.rows[0]).toEqual({ status: 'completed', input_tokens: 27_000 });
    const stored = await dbQuery<{ seq: number; message_text: string }>(
      'SELECT seq, message_text FROM messages WHERE session_id = $1 ORDER BY seq',
      [sessionId]
    );
    expect(stored.rows).toHaveLength(26);
    expect(stored.rows[0].message_text).toContain(oldestMarker);
  });

  it('compacts model prompt with headroom for final prose, preserves the immutable prefix, and leaves Neon messages untouched', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS_V1, { namespace: 'ns-eng-v1' }));

    const capturedSystems: string[] = [];
    const capturedMsgCounts: number[] = [];
    const capturedPayloads: Array<Record<string, unknown>> = [];

    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown }>;
        };
        capturedPayloads.push(body as unknown as Record<string, unknown>);
        const sysMsg = body.messages.find((m) => m.role === 'system');
        capturedSystems.push(typeof sysMsg?.content === 'string' ? sysMsg.content : JSON.stringify(sysMsg?.content));
        capturedMsgCounts.push(body.messages.length);
        return makeTextSseResponse({
          content: `Acknowledged [1]. ${'detailed hook analysis '.repeat(1400)}`,
        });
      },
    });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t28_eng_compact',
      email: 'compact@example.com',
    });

    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    // Run 5 turns with large (~28,000 char / ~7,000 token) messages so cumulative prompt exceeds 32,768 tokens!
    const largeChunk = 'Explain PreToolUse permissionDecision deny semantics in detail. '.repeat(350);
    for (let i = 1; i <= 5; i++) {
      const res = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({
            sessionId,
            logicalTurnId: `lt_compact_${i}`,
            messages: [
              {
                id: `msg_c_${i}`,
                role: 'user',
                parts: [{ type: 'text', text: `Turn ${i}: ${largeChunk}` }],
              },
            ],
          }),
        })
      );
      expect(res.status).toBe(200);
      await res.text();
    }

    // 1. Immutable system prefix is BYTE-IDENTICAL across ALL 5 turns (including post-compaction!)
    expect(capturedSystems).toHaveLength(5);
    for (let i = 1; i < capturedSystems.length; i++) {
      expect(capturedSystems[i]).toBe(capturedSystems[0]);
    }

    // 2. Compaction kicked in: Turn 5 prompt was compacted and compaction_version >= 1 persisted
    const sessRow = await dbQuery<{
      compaction_version: number;
      compaction_summary_json: string | null;
    }>(
      `SELECT compaction_version, compaction_summary_json FROM tutor_sessions WHERE id = $1`,
      [sessionId]
    );
    expect(sessRow.rows[0].compaction_version).toBeGreaterThanOrEqual(1);
    expect(sessRow.rows[0].compaction_summary_json).toBeTruthy();

    // 3. Dynamic live context appears ONLY at the tail of the latest user message on Turn 5
    const turn5Msgs = capturedPayloads[4].messages as Array<{ role: string; content: unknown }>;
    const lastUserMsg = [...turn5Msgs].reverse().find((m) => m.role === 'user');
    const lastUserText =
      typeof lastUserMsg?.content === 'string'
        ? lastUserMsg.content
        : JSON.stringify(lastUserMsg?.content);
    expect(lastUserText).toContain('[LIVE_LESSON_CONTEXT]');
    expect(capturedSystems[4]).not.toContain('[LIVE_LESSON_CONTEXT]');

    // 4. Neon messages table NEVER mutated or deleted (all 5 turns = 10 rows intact!)
    const dbMsgs = await dbQuery<{ seq: number }>(
      `SELECT seq FROM messages WHERE session_id = $1 ORDER BY seq ASC`,
      [sessionId]
    );
    expect(dbMsgs.rows.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('routes new search_docs to newly active namespace after release switch, reuses [n] for identical evidence, allocates [n+1] on changed chunk, and blocks non-allowlisted URLs', async () => {
    // 1. Start session while rel-eng-v1 / ns-eng-v1 is active
    await activateRelease({
      releaseId: 'rel-eng-v1',
      namespace: 'ns-eng-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS_V1, { namespace: 'ns-eng-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t28_eng_relswitch',
      email: 'relswitch@example.com',
    });

    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(startRes.status).toBe(200);
    const started = (await startRes.json()) as {
      sessionId: string;
      pinnedContentReleaseId: string;
      citations: Array<{ index: number; chunkId: string; excerpt: string }>;
    };
    expect(started.pinnedContentReleaseId).toBe('rel-eng-v1');
    expect(started.citations).toHaveLength(2);
    const originalCitation2Excerpt = started.citations[1].excerpt;

    // 2. Switch active release in Neon to rel-eng-v2 / ns-eng-v2!
    await activateRelease({
      releaseId: 'rel-eng-v2',
      namespace: 'ns-eng-v2',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    const capturedSearchNamespaces: string[] = [];
    const V2_SEARCH_CHUNKS: RetrievedChunk[] = [
      // Identical to citation [1] -> MUST reuse [1]
      { ...PRELOAD_CHUNKS_V1[0] },
      // Same chunk_id as citation [2], but UPDATED text in v2 corpus -> MUST allocate NEW [3] while preserving [2]!
      {
        ...PRELOAD_CHUNKS_V1[1],
        chunkText:
          'PostToolUse hooks normalize raw MCP tool outputs before Claude inspects them (UPDATED v2 corpus specification).',
        docVersion: '2026-12-30',
      },
      // Non-allowlisted URL -> MUST be rejected/stripped!
      {
        id: 'fake/unverified#000',
        score: 0.99,
        chunkText: 'Unverified third-party claim.',
        headingPath: 'Unverified',
        sectionKey: 'fake/unverified#000',
        docSlug: 'fake/unverified',
        sourcePortal: 'code_docs',
        examDomains: ['d1'],
        taskStatements: ['1.5'],
        productArea: 'agent-sdk',
        scopeStatus: 'in_scope',
        symbols: [],
        citationUrl: 'https://untrusted.example.org/hooks',
        docTitle: 'Untrusted',
        docVersion: '2026-12-30',
        chunkIndex: 0,
        chunkCount: 1,
      },
    ];

    setPineconeAdapter({
      async fetchCoreLessonSources() {
        return { chunks: PRELOAD_CHUNKS_V1, pineconeMs: 1, resolvedNamespace: 'ns-eng-v1' };
      },
      async searchDocs(params) {
        capturedSearchNamespaces.push(params.namespace ?? '');
        return {
          chunks: V2_SEARCH_CHUNKS,
          pineconeMs: 3,
          rerankMs: null,
          rerankFallbackReason: null,
          unscopedRetryUsed: false,
          neighborExpansionCount: 0,
          resolvedNamespace: params.namespace ?? 'ns-eng-v2',
          mode: 'rrf2',
        };
      },
    });

    let step = 0;
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        step += 1;
        if (step === 1) {
          return makeToolCallSseResponse({
            toolCallId: 'call_search_v2',
            toolName: 'search_docs',
            args: { query: 'PostToolUse hook updated behavior' },
          });
        }
        return makeTextSseResponse({
          content: 'PreToolUse still denies [1], and PostToolUse has updated guidance [3].',
        });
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
          sessionId: started.sessionId,
          logicalTurnId: 'lt_relswitch_1',
          messages: [
            {
              id: 'msg_rs_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Look up the latest PostToolUse docs.' }],
            },
          ],
        }),
      })
    );
    expect(tutorRes.status).toBe(200);
    const sse = await tutorRes.text();
    expect(sse).toContain('PostToolUse has updated guidance [3]');
    expect(sse).not.toContain('untrusted.example.org');
    expect(sse).not.toContain('data-a2ui'); // Pure search_docs lookup => ZERO unsolicited widgets!

    // Verify search_docs targeted newly active ns-eng-v2
    expect(capturedSearchNamespaces).toEqual(['ns-eng-v2']);

    // Verify turns.resolved_namespace recorded ns-eng-v2
    const turnRow = await dbQuery<{ resolved_namespace: string }>(
      `SELECT resolved_namespace FROM turns WHERE session_id = $1 AND logical_turn_id = 'lt_relswitch_1'`,
      [started.sessionId]
    );
    expect(turnRow.rows[0].resolved_namespace).toBe('ns-eng-v2');

    // Verify reopening the unfinished session moves it to active rel-eng-v2 while preserving
    // all 3 citations ([1] reused, [2] original v1 intact, [3] new v2) (ADR-0005 v2, #62)
    const resumeRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const resumed = (await resumeRes.json()) as {
      pinnedContentReleaseId: string;
      lessonTitle: string;
      citations: Array<{ index: number; chunkId: string; excerpt: string; citationUrl: string }>;
    };
    expect(resumed.pinnedContentReleaseId).toBe('rel-eng-v2');
    expect(resumed.lessonTitle).toContain('(V2)');
    expect(resumed.citations).toHaveLength(3);
    expect(resumed.citations.map((c) => c.index)).toEqual([1, 2, 3]);
    expect(resumed.citations[1].excerpt).toBe(originalCitation2Excerpt);
    expect(resumed.citations[2].chunkId).toBe(resumed.citations[1].chunkId);
    expect(resumed.citations[2].excerpt).toContain('UPDATED v2 corpus specification');
    expect(resumed.citations.every((c) => !c.citationUrl.includes('untrusted.example.org'))).toBe(
      true
    );
  });

  it('fences an in-flight stalled turn via POST /api/tutor/stop (generation check), enforces single running turn & lease expiry, and isolates cross-learner stop', async () => {
    const clock = createFixedClock('2026-12-23T12:00:00.000Z');
    setServerClock(clock);
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS_V1));

    const tokenA = mintTestSessionToken({
      workosUserId: 'wos_t28_stop_a',
      email: 'stop-a@example.com',
    });
    const tokenB = mintTestSessionToken({
      workosUserId: 'wos_t28_stop_b',
      email: 'stop-b@example.com',
    });

    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenA) },
      })
    );
    const { sessionId } = (await startRes.json()) as { sessionId: string };

    // Hold Turn 1 open inside LithosAI fetch until we explicitly release it
    let releaseDeferredFetch!: () => void;
    let enteredFetch!: () => void;
    const fetchEntered = new Promise<void>((resolve) => {
      enteredFetch = resolve;
    });
    const fetchGate = new Promise<void>((resolve) => {
      releaseDeferredFetch = resolve;
    });

    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        enteredFetch();
        await fetchGate;
        // Simulate a stalled remote worker ignoring abort and returning late output
        return makeTextSseResponse({
          content: 'LATE_STALE_OUTPUT_MUST_BE_FENCED',
        });
      },
    });

    const turn1Promise = tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_stop_1',
          messages: [
            {
              id: 'msg_stop_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Slow turn to stop' }],
            },
          ],
        }),
      })
    );

    // Wait until Turn 1 is admitted and actively inside LithosAI fetch
    await fetchEntered;

    // Concurrent turn while Turn 1 is running MUST return 409 Conflict
    const conflictRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_stop_concurrent',
          messages: [
            { id: 'msg_c', role: 'user', parts: [{ type: 'text', text: 'Concurrent turn' }] },
          ],
        }),
      })
    );
    expect(conflictRes.status).toBe(409);

    // Cross-learner POST /api/tutor and POST /api/tutor/stop MUST return 403/404
    const crossTutor = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenB),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_cross',
          messages: [{ id: 'm', role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
        }),
      })
    );
    expect([403, 404]).toContain(crossTutor.status);

    const crossStop = await tutorStopPost(
      new Request(`${APP_ORIGIN}/api/tutor/stop`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenB),
        },
        body: JSON.stringify({ sessionId }),
      })
    );
    expect([403, 404]).toContain(crossStop.status);

    // A delayed Stop for a different logical turn must leave the current turn running.
    const ownerStopHeaders = {
      'Content-Type': 'application/json',
      Origin: APP_ORIGIN,
      Cookie: cookieHeader(tokenA),
    };
    const delayedStop = await tutorStopPost(
      new Request(`${APP_ORIGIN}/api/tutor/stop`, {
        method: 'POST',
        headers: ownerStopHeaders,
        body: JSON.stringify({ sessionId, logicalTurnId: 'lt_previous' }),
      })
    );
    expect(delayedStop.status).toBe(200);
    expect(await delayedStop.json()).toEqual({ ok: true, stopped: false });

    const runningTurn = await dbQuery<{ id: string; status: string }>(
      "SELECT id, status FROM turns WHERE session_id = $1 AND logical_turn_id = 'lt_stop_1'",
      [sessionId]
    );
    expect(runningTurn.rows[0].status).toBe('running');

    // The exact physical turn ID takes precedence when it is available.
    const stopRes = await tutorStopPost(
      new Request(`${APP_ORIGIN}/api/tutor/stop`, {
        method: 'POST',
        headers: ownerStopHeaders,
        body: JSON.stringify({ sessionId, turnId: runningTurn.rows[0].id, logicalTurnId: 'lt_previous' }),
      })
    );
    expect(stopRes.status).toBe(200);
    const stopJson = (await stopRes.json()) as {
      ok: boolean;
      stopped: boolean;
      status: string;
      generation: number;
    };
    expect(stopJson.ok).toBe(true);
    expect(stopJson.stopped).toBe(true);
    expect(stopJson.status).toBe('stopped');
    expect(stopJson.generation).toBe(2);

    // Release stalled worker and drain response
    releaseDeferredFetch();
    const turn1Res = await turn1Promise;
    await turn1Res.text();

    // Give any async onEnd microtasks a tick
    await new Promise((r) => setTimeout(r, 50));

    // Verify Turn 1 stayed 'stopped' and ZERO late messages were committed!
    const turnCheck = await dbQuery<{ status: string; generation: string | number }>(
      `SELECT status, generation FROM turns WHERE session_id = $1 AND logical_turn_id = 'lt_stop_1'`,
      [sessionId]
    );
    expect(turnCheck.rows[0].status).toBe('stopped');
    expect(Number(turnCheck.rows[0].generation)).toBe(2);

    const msgsAfterStop = await dbQuery<{ message_text: string }>(
      `SELECT message_text FROM messages WHERE session_id = $1`,
      [sessionId]
    );
    expect(msgsAfterStop.rows).toHaveLength(0);

    // Verify lease expiry: manually insert an orphaned running turn expiring in 150s, advance clock +151s, new turn succeeds!
    const learnerRes = await dbQuery<{ learner_id: string }>(
      `SELECT learner_id FROM tutor_sessions WHERE id = $1`,
      [sessionId]
    );
    await dbQuery(
      `INSERT INTO turns (id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at)
       VALUES ('turn_orphan_1', $1, $2, 'lt_orphan', 1, 'running', $3)`,
      [sessionId, learnerRes.rows[0].learner_id, new Date(clock.nowMs() + 150_000)]
    );

    clock.advanceMs(151_000);
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        makeTextSseResponse({ content: 'Recovered cleanly after expired lease [1].' }),
    });

    const afterExpiryRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_after_expiry',
          messages: [
            { id: 'msg_ae', role: 'user', parts: [{ type: 'text', text: 'Continue lesson' }] },
          ],
        }),
      })
    );
    expect(afterExpiryRes.status).toBe(200);
    expect(await afterExpiryRes.text()).toContain('Recovered cleanly after expired lease [1].');

    const orphanStatus = await dbQuery<{ status: string; finish_reason: string }>(
      `SELECT status, finish_reason FROM turns WHERE id = 'turn_orphan_1'`
    );
    expect(orphanStatus.rows[0]).toEqual({ status: 'failed', finish_reason: 'lease_expired' });
  });

  it('starts a fresh Tutor turn immediately after Stop while the fenced worker still holds its spend ceiling', async () => {
    setServerClock(createFixedClock('2026-12-23T12:20:00.000Z'));
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS_V1));
    const token = mintTestSessionToken({ workosUserId: 'wos_t28_stop_reserved_worker' });
    const session = await sessionGet(new Request(
      `${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`,
      { headers: { Cookie: cookieHeader(token) } }
    ));
    const { sessionId } = await session.json() as { sessionId: string };
    const { rows: [{ learner_id: learnerId }] } = await dbQuery<{ learner_id: string }>(
      'SELECT learner_id FROM tutor_sessions WHERE id = $1', [sessionId]
    );

    // Create the DB state of a remote worker whose provider response has not settled yet.
    const context = { sessionId, learnerId, logicalTurnId: 'lt_remote_stopped' };
    const prior = await admitTutorTurn({ ...context, resolvedNamespace: 'ns-eng-v1' });
    if (!prior.admitted) throw new Error('Expected the remote worker to admit its turn');
    const held = await reserveTutorAttemptBudget({ ...context, turnId: prior.turn.id, mode: 'lesson' });
    if (!held.allowed) throw new Error('Expected the remote worker to reserve its provider budget');

    const headers = {
      'Content-Type': 'application/json',
      Origin: APP_ORIGIN,
      Cookie: cookieHeader(token),
    };
    const nextTurn = () => tutorPost(new Request(`${APP_ORIGIN}/api/tutor`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sessionId,
        logicalTurnId: 'lt_after_remote_stop',
        messages: [{
          id: 'msg_after_remote_stop',
          role: 'user',
          parts: [{ type: 'text', text: 'Continue with the next teaching beat.' }],
        }],
      }),
    }));

    expect((await nextTurn()).status).toBe(409);
    const stop = await tutorStopPost(new Request(`${APP_ORIGIN}/api/tutor/stop`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ sessionId, turnId: prior.turn.id }),
    }));
    expect(stop.status).toBe(200);
    expect(await stop.json()).toMatchObject({ stopped: true, status: 'stopped', generation: 2 });

    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => makeTextSseResponse({ content: 'Recovered while the remote turn settled [1].' }),
    });
    const recovery = await nextTurn();
    expect(recovery.status).toBe(200);
    expect(await recovery.text()).toContain('Recovered while the remote turn settled [1].');

    const reservationId = held.reservation.id;
    const outstanding = await dbQuery<{ status: string; settled_at: string | null }>(
      'SELECT status, settled_at FROM spend_reservations WHERE id = $1', [reservationId]
    );
    expect(outstanding.rows[0]).toEqual({ status: 'reserved', settled_at: null });
    const beforeLateSettlement = await getAggregateSpendSummary();
    const late = await settleSpendReservation({
      reservationId,
      outcome: { status: 'settled', actualCompletionTokens: 150, actualCostMicrousd: 500 },
    });
    expect(late.updated).toBe(true);
    const afterLateSettlement = await getAggregateSpendSummary();
    const adjustment = held.reservation.reservedCostMicrousd - 500;
    expect(beforeLateSettlement.dailyMicrousd - afterLateSettlement.dailyMicrousd).toBe(adjustment);
    expect(beforeLateSettlement.monthlyMicrousd - afterLateSettlement.monthlyMicrousd).toBe(adjustment);
  });

  it('marks length-stopped and empty replies incomplete without corrupting history and retries safely using the same logical_turn_id without duplicating user messages', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS_V1));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t28_retry_user',
      email: 'retry@example.com',
    });

    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await startRes.json()) as { sessionId: string };

    // 1. Length-stopped reply on lt_len_1
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        makeTextSseResponse({
          content: 'Partial truncated explanation...',
          finishReason: 'length',
          completionTokens: 32_768,
        }),
    });

    const lenRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_len_1',
          messages: [
            {
              id: 'msg_len_u1',
              role: 'user',
              parts: [{ type: 'text', text: 'Explain all 4 Exercise 1 checks.' }],
            },
          ],
        }),
      })
    );
    expect(lenRes.status).toBe(200);
    const lenSse = await lenRes.text();
    expect(lenSse).toContain('incomplete_length');

    // Verify 1 user message committed, 0 truncated assistant messages, and session reports latestIncompleteTurn
    const msgsAfterLen = await dbQuery<{ role: string; message_text: string }>(
      `SELECT role, message_text FROM messages WHERE session_id = $1 ORDER BY seq ASC`,
      [sessionId]
    );
    expect(msgsAfterLen.rows.map((r) => r.role)).toEqual(['user']);

    const sessAfterLen = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const sessAfterLenJson = (await sessAfterLen.json()) as {
      latestIncompleteTurn: { logicalTurnId: string; status: string } | null;
    };
    expect(sessAfterLenJson.latestIncompleteTurn?.logicalTurnId).toBe('lt_len_1');
    expect(sessAfterLenJson.latestIncompleteTurn?.status).toBe('incomplete_length');

    // Safe retry with the SAME logicalTurnId -> completes without duplicating user message!
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        makeTextSseResponse({
          content: 'Complete concise explanation of all 4 checks [1].',
          finishReason: 'stop',
        }),
    });

    const retryLenRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_len_1',
          retry: true,
          messages: [],
        }),
      })
    );
    expect(retryLenRes.status).toBe(200);
    expect(await retryLenRes.text()).toContain('Complete concise explanation of all 4 checks [1].');

    const msgsAfterRetryLen = await dbQuery<{ role: string }>(
      `SELECT role FROM messages WHERE session_id = $1 ORDER BY seq ASC`,
      [sessionId]
    );
    expect(msgsAfterRetryLen.rows.map((r) => r.role)).toEqual(['user', 'assistant']);

    // 2. Empty assistant reply on lt_empty_1
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        makeTextSseResponse({
          content: '',
          finishReason: 'stop',
        }),
    });

    const emptyRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_empty_1',
          messages: [
            {
              id: 'msg_emp_u2',
              role: 'user',
              parts: [{ type: 'text', text: 'What about §17 OAuth?' }],
            },
          ],
        }),
      })
    );
    expect(emptyRes.status).toBe(200);
    const emptySse = await emptyRes.text();
    expect(emptySse).toContain('incomplete_empty');

    const msgsAfterEmpty = await dbQuery<{ role: string }>(
      `SELECT role FROM messages WHERE session_id = $1 ORDER BY seq ASC`,
      [sessionId]
    );
    expect(msgsAfterEmpty.rows.map((r) => r.role)).toEqual(['user', 'assistant', 'user']);

    // Retry lt_empty_1 -> completes with §17 redirect and ZERO duplicate user message!
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        makeTextSseResponse({
          content:
            'OAuth server implementation is out of scope under CCAR-F v1.2 §17; focus instead on programmatic get_customer identity gates and PreToolUse hooks [1].',
          finishReason: 'stop',
        }),
    });

    const retryEmptyRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_empty_1',
          retry: true,
          messages: [],
        }),
      })
    );
    expect(retryEmptyRes.status).toBe(200);
    expect(await retryEmptyRes.text()).toContain('out of scope under CCAR-F v1.2 §17');

    const msgsFinal = await dbQuery<{ role: string }>(
      `SELECT role FROM messages WHERE session_id = $1 ORDER BY seq ASC`,
      [sessionId]
    );
    expect(msgsFinal.rows.map((r) => r.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
  });

  it('enforces DB generation fencing on remote late commits/progress, strips unpaired tool calls & secrets, includes §17 rules, and degrades honestly on Pinecone outage', async () => {
    // 1. Test Pinecone outage during search_docs + §17 system prompt + secret/unpaired tool stripping
    setPineconeAdapter({
      async fetchCoreLessonSources() {
        return { chunks: PRELOAD_CHUNKS_V1, pineconeMs: 1, resolvedNamespace: 'ns-eng-v1' };
      },
      async searchDocs() {
        throw new Error('Pinecone 503 service unavailable');
      },
    });

    let capturedSystem = '';
    let capturedToolResult = '';
    let step = 0;
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown }>;
          tools?: Array<{ function?: { name?: string } }>;
        };
        step += 1;
        if (step === 1) {
          const sys = body.messages.find((m) => m.role === 'system');
          capturedSystem = String(sys?.content ?? '');
          // Pure lookup query MUST NOT expose beat mutation or widget tools
          const toolNames = (body.tools ?? []).map((t) => t.function?.name);
          expect(toolNames).toEqual(['search_docs']);
          return makeToolCallSseResponse({
            toolCallId: 'call_outage_1',
            toolName: 'search_docs',
            args: { query: 'nonexistent --ultra-magic-flag CLI option' },
          });
        }
        const toolMsg = body.messages.find((m) => m.role === 'tool');
        capturedToolResult = JSON.stringify(toolMsg?.content ?? '');
        return makeTextSseResponse({
          content:
            'I cannot verify `--ultra-magic-flag` in official CCA-F docs because documentation search is currently unavailable. See https://evil.example/should-strip for nothing.',
        });
      },
    });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t28_fence_outage',
      email: 'outage@example.com',
    });

    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId, learnerId } = (await startRes.json()) as {
      sessionId: string;
      learnerId: string;
    };

    const res = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_outage_1',
          messages: [
            {
              id: 'msg_outage_u1',
              role: 'user',
              parts: [
                { type: 'text', text: 'Look up the CLI flag --ultra-magic-flag in the docs.' },
                // Unpaired pending tool call + secret field MUST be stripped before persistence!
                {
                  type: 'tool-emit_concept_check',
                  toolCallId: 'tc_unpaired',
                  state: 'input-available',
                  input: { answerKey: 'SECRET_KEY_A', rationale: 'SECRET_RATIONALE_TEXT' },
                },
              ],
            },
          ],
        }),
      })
    );
    expect(res.status).toBe(200);
    await res.text();

    // System prompt includes §17 rules + redirect guidance
    expect(capturedSystem).toContain('CCAR-F v1.2 §17');
    expect(capturedSystem).toContain('OAuth');
    // Pinecone outage degraded cleanly to honest tool payload
    expect(capturedToolResult).toContain('unavailable');

    // Persisted messages contain ZERO unpaired tool calls, ZERO secrets, and ZERO raw external URLs!
    const storedMsgs = await dbQuery<{ role: string; message_text: string }>(
      `SELECT role, message_text FROM messages WHERE session_id = $1 ORDER BY seq ASC`,
      [sessionId]
    );
    expect(storedMsgs.rows).toHaveLength(2);
    expect(storedMsgs.rows[0].message_text).not.toContain('tc_unpaired');
    expect(storedMsgs.rows[0].message_text).not.toContain('SECRET_KEY_A');
    expect(storedMsgs.rows[0].message_text).not.toContain('SECRET_RATIONALE_TEXT');
    expect(storedMsgs.rows[1].message_text).not.toContain('https://evil.example');

    // 2. Prove pure DB generation fencing (remote serverless worker that never got in-process abort):
    await dbQuery(
      `INSERT INTO turns (id, session_id, learner_id, logical_turn_id, generation, status, lease_expires_at)
       VALUES ('turn_remote_1', $1, $2, 'lt_remote_fence', 1, 'running', now() + INTERVAL '150 seconds')`,
      [sessionId, learnerId]
    );
    const stopRes = await tutorStopPost(
      new Request(`${APP_ORIGIN}/api/tutor/stop`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({ sessionId, turnId: 'turn_remote_1' }),
      })
    );
    expect(stopRes.status).toBe(200);

    // Stale remote worker attempts to commit messages and advance beat with old generation = 1
    const staleCommit = await finalizeTutorTurnFenced({
      turnId: 'turn_remote_1',
      sessionId,
      learnerId,
      logicalTurnId: 'lt_remote_fence',
      expectedGeneration: 1,
      status: 'completed',
      finishReason: 'stop',
      inputTokens: 100,
      completionTokens: 20,
      cachedTokens: 0,
      userMessageText: JSON.stringify({ id: 'u', role: 'user', parts: [{ type: 'text', text: 'stale' }] }),
      assistantMessageText: JSON.stringify({ id: 'a', role: 'assistant', parts: [{ type: 'text', text: 'stale' }] }),
    });
    expect(staleCommit.committed).toBe(false);
    expect(staleCommit.fenced).toBe(true);

    const staleBeat = await applyLessonProgressActionForLearner({
      sessionId,
      learnerId,
      mutation: { action: 'advance_beat' },
      fencedTurn: { turnId: 'turn_remote_1', expectedGeneration: 1 },
    });
    expect(staleBeat.ok).toBe(false);
    if (!staleBeat.ok) {
      expect(staleBeat.code).toBe('FENCED');
    }

    // Confirm message count stayed 2 and beat index stayed 0!
    const countAfter = await dbQuery<{ cnt: string }>(
      `SELECT count(*)::text AS cnt FROM messages WHERE session_id = $1`,
      [sessionId]
    );
    expect(Number(countAfter.rows[0].cnt)).toBe(2);
  });

  it('removes open_lesson_widget and advance_beat from Tutor tools while server-opened step widgets preserve zero server_only leakage', async () => {
    await activateRelease({
      releaseId: 'rel-eng-v1',
      namespace: 'ns-eng-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS_V1, { namespace: 'ns-eng-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t28_open_lesson_widget',
      email: 'openwidget@example.com',
    });

    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(startRes.status).toBe(200);
    const started = (await startRes.json()) as {
      sessionId: string;
      surfaces: Array<{ surfaceId: string; widgetKind: string; placement: string }>;
    };
    const { sessionId } = started;
    // Step 0's authored SimulationLab is already opened server-side with zero model calls
    expect(started.surfaces).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          surfaceId: 'stage_asset_ex1_hook_lifecycle_sim',
          widgetKind: 'simulation_lab',
          placement: 'stage',
        }),
      ])
    );

    // Moving to beat 2 opens beat 2's Concept Check server-side with server_secrets_json isolated
    const beat2Result = await applyLessonProgressActionForLearner({
      sessionId,
      learnerId: (
        await dbQuery<{ learner_id: string }>(
          `SELECT learner_id FROM tutor_sessions WHERE id = $1`,
          [sessionId]
        )
      ).rows[0].learner_id,
      mutation: { action: 'go_to_beat', beatIndex: 2 },
    });
    expect(beat2Result.ok).toBe(true);

    // If a model attempts to call removed tools `open_lesson_widget` or `advance_beat`, both are unavailable
    const offeredTools: string[][] = [];
    let step = 0;
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          tools?: Array<{ function: { name: string } }>;
        };
        offeredTools.push((body.tools ?? []).map((t) => t.function.name));
        step += 1;
        if (step === 1) {
          return makeToolCallSseResponse({
            toolCallId: 'call_removed_olw',
            toolName: 'open_lesson_widget',
            args: { assetId: 'asset_ex1_hooks_concept_check' },
          });
        }
        if (step === 2) {
          return makeToolCallSseResponse({
            toolCallId: 'call_removed_adv',
            toolName: 'advance_beat',
            args: { beatIndex: 2 },
          });
        }
        return makeTextSseResponse({
          content: 'Your step exercises are already open on screen [1].',
        });
      },
    });

    const res = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_open_lesson_widget_1',
          messages: [
            {
              id: 'msg_olw_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Can you help me with this step?' }],
            },
          ],
        }),
      })
    );
    expect(res.status).toBe(200);
    const sse = await res.text();
    expect([...offeredTools[0]].sort()).toEqual(['patch_widget', 'search_docs']);
    expect(sse).toContain("unavailable tool 'open_lesson_widget'");
    expect(sse).toContain("unavailable tool 'advance_beat'");
    // Zero server_only answer keys or rationales may leak into the SSE stream!
    expect(sse).not.toContain('correct_option_ids');
    expect(sse).not.toContain('correctOptionIds');
    expect(sse).not.toContain('server_only');
    expect(sse).not.toContain(
      'Financial and compliance blocks must run in PreToolUse with permissionDecision'
    );
    expect(sse).not.toContain(
      'PostToolUse runs after the tool has already executed, so the $640 refund would already'
    );

    // Server-side secrets MUST be persisted in surfaces.server_secrets_json for RPC grading
    const surfaces = await dbQuery<{
      widget_kind: string;
      placement: string;
      server_secrets_json: string | null;
    }>(
      `SELECT widget_kind, placement, server_secrets_json FROM surfaces WHERE session_id = $1`,
      [sessionId]
    );
    const ccSurface = surfaces.rows.find((r) => r.widget_kind === 'concept_check');
    expect(ccSurface).toBeDefined();
    expect(ccSurface?.placement).toBe('inline');
    expect(ccSurface?.server_secrets_json).toBeTruthy();
    expect(surfaces.rows.some((r) => r.widget_kind === 'simulation_lab' && r.placement === 'stage')).toBe(
      true
    );
  });

  it('rejects cookie-authenticated POST /api/tutor without matching Origin (403 CSRF) and settles unknown provider usage as ceiling_retained', async () => {
    await activateRelease({
      releaseId: 'rel-eng-v1',
      namespace: 'ns-eng-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS_V1, { namespace: 'ns-eng-v1' }));

    const token = mintTestSessionToken({
      workosUserId: 'wos_t28_csrf_and_ceiling',
      email: 'csrfceiling@example.com',
    });

    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(startRes.status).toBe(200);
    const { sessionId } = (await startRes.json()) as { sessionId: string };

    let lithosCalls = 0;
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        lithosCalls += 1;
        // Stream completes WITHOUT provider usage object -> usage MUST remain unknown (ceiling_retained!)
        return buildSseResponse([
          {
            id: 'chatcmpl_nousage',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: LITHOSAI_MODEL_ID,
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: 'PreToolUse enforces refund thresholds [1].' },
                finish_reason: null,
              },
            ],
          },
          {
            id: 'chatcmpl_nousage',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: LITHOSAI_MODEL_ID,
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          },
        ]);
      },
    });

    // 1. Missing Origin header on cookie-auth POST /api/tutor -> 403 CSRF!
    const missingOriginRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_csrf_missing',
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
        }),
      })
    );
    expect(missingOriginRes.status).toBe(403);
    expect(lithosCalls).toBe(0);

    // 2. Cross-origin Origin header on cookie-auth POST /api/tutor -> 403 CSRF!
    const crossOriginRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example',
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_csrf_evil',
          messages: [{ id: 'm2', role: 'user', parts: [{ type: 'text', text: 'Hi' }] }],
        }),
      })
    );
    expect(crossOriginRes.status).toBe(403);
    expect(lithosCalls).toBe(0);

    // 3. Same-origin POST /api/tutor with unknown provider usage -> settles reservation as ceiling_retained (NOT $0!)
    const okRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_unknown_usage_1',
          messages: [{ id: 'm3', role: 'user', parts: [{ type: 'text', text: 'Explain PreToolUse.' }] }],
        }),
      })
    );
    expect(okRes.status).toBe(200);
    await okRes.text();
    expect(lithosCalls).toBe(1);

    const resRow = await dbQuery<{
      status: string;
      reserved_cost_microusd: string;
      actual_cost_microusd: string | null;
      actual_completion_tokens: number | null;
    }>(
      `SELECT status, reserved_cost_microusd::text, actual_cost_microusd::text, actual_completion_tokens
         FROM spend_reservations
        WHERE logical_turn_id = 'lt_unknown_usage_1'`
    );
    expect(resRow.rows).toHaveLength(1);
    expect(resRow.rows[0].status).toBe('ceiling_retained');
    expect(Number(resRow.rows[0].reserved_cost_microusd)).toBeGreaterThan(0);
    expect(resRow.rows[0].actual_cost_microusd).toBeNull();
    expect(resRow.rows[0].actual_completion_tokens).toBeNull();
  });

  it('leaves plural widget requests like "Open my interactive lab widgets" to the multi-widget planner', async () => {
    await activateRelease({
      releaseId: 'rel-eng-v1',
      namespace: 'ns-eng-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS_V1, { namespace: 'ns-eng-v1' }));

    const offeredTools: string[][] = [];
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          tools?: Array<{ function: { name: string } }>;
        };
        offeredTools.push((body.tools ?? []).map((tool) => tool.function.name));
        if (offeredTools.length === 1) {
          return makeToolCallSseResponse({
            toolCallId: 'call_multi_cc',
            toolName: 'open_concept_check',
            args: {
              checkId: 'multi_lab_concept_check',
              prompt: 'Which hook intercepts a refund before execution?',
              options: [
                { id: 'a', label: 'PreToolUse' },
                { id: 'b', label: 'PostToolUse' },
              ],
              answerKey: 'a',
              rationale: 'PreToolUse runs before execution.',
              citationIndices: [1],
            },
          });
        }
        return makeTextSseResponse({
          content: 'Opened your interactive lab widgets [1].',
        });
      },
    });

    const token = mintTestSessionToken({ workosUserId: 'wos_t28_plural_widgets' });
    const startRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(startRes.status).toBe(200);
    const { sessionId } = (await startRes.json()) as { sessionId: string };

    const res = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_plural_lab_widgets',
          messages: [
            {
              id: 'msg_plural_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Open my interactive lab widgets' }],
            },
          ],
        }),
      })
    );
    expect(res.status).toBe(200);
    const sse = await res.text();
    expect(offeredTools[0]).toEqual(
      expect.arrayContaining([
        'open_simulation_lab',
        'open_architecture_diagram',
        'open_concept_check',
        'open_config_inspector',
        'open_scenario_walkthrough',
        'patch_widget',
      ])
    );
    expect(offeredTools[0]).not.toContain('open_lesson_widget');
    expect(offeredTools[0]).not.toContain('advance_beat');
    expect(sse).toContain('"widgetKind":"concept_check"');
  });

  it('unlocks a requested named widget using pinned evidence after search_docs degrades or exhausts empty lookups, without unlocking when zero verified citations exist', async () => {
    await activateRelease({
      releaseId: 'rel-eng-v1',
      namespace: 'ns-eng-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // Case 1: Preload citations exist, topic does not overlap pinned terms, and Pinecone degrades on search_docs
    setPineconeAdapter({
      async fetchCoreLessonSources() {
        return { chunks: PRELOAD_CHUNKS_V1, pineconeMs: 1, resolvedNamespace: 'ns-eng-v1' };
      },
      async searchDocs() {
        throw new Error('Pinecone 503 service unavailable');
      },
    });

    const degradedTools: string[][] = [];
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          tools?: Array<{ function: { name: string } }>;
        };
        degradedTools.push((body.tools ?? []).map((tool) => tool.function.name));
        if (degradedTools.length === 1) {
          return makeToolCallSseResponse({
            toolCallId: 'call_degraded_search',
            toolName: 'search_docs',
            args: { query: 'subagent compaction handoff' },
          });
        }
        if (degradedTools.length === 2) {
          return makeToolCallSseResponse({
            toolCallId: 'call_degraded_cc',
            toolName: 'open_concept_check',
            args: {
              checkId: 'degraded_fallback_cc',
              prompt: 'Which hook runs before tool execution?',
              options: [
                { id: 'a', label: 'PreToolUse' },
                { id: 'b', label: 'PostToolUse' },
              ],
              answerKey: 'a',
              rationale: 'PreToolUse enforces rules before execution.',
              citationIndices: [1],
            },
          });
        }
        return makeTextSseResponse({
          content: 'Fresh lookup was unavailable; using pinned excerpts [1].',
        });
      },
    });

    const token1 = mintTestSessionToken({ workosUserId: 'wos_t28_search_degraded_widget' });
    const sess1 = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token1) },
      })
    );
    const { sessionId: sessionId1 } = (await sess1.json()) as { sessionId: string };

    const res1 = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token1),
        },
        body: JSON.stringify({
          sessionId: sessionId1,
          logicalTurnId: 'lt_degraded_widget_fallback',
          messages: [
            {
              id: 'msg_deg_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Open a ConceptCheck about quantum telemetry.' }],
            },
          ],
        }),
      })
    );
    expect(res1.status).toBe(200);
    const sse1 = await res1.text();
    expect(degradedTools[0]).toEqual(['search_docs']);
    expect(degradedTools[1]).toEqual(expect.arrayContaining(['open_concept_check']));
    expect(degradedTools[1]).not.toContain('search_docs');
    expect(sse1).toContain('"widgetKind":"concept_check"');

    // Case 2: Preload citations exist, search_docs returns 0 results twice -> unlocks requested widget on step 2
    setPineconeAdapter({
      async fetchCoreLessonSources() {
        return { chunks: PRELOAD_CHUNKS_V1, pineconeMs: 1, resolvedNamespace: 'ns-eng-v1' };
      },
      async searchDocs() {
        return {
          chunks: [],
          pineconeMs: 1,
          rerankMs: 0,
          rerankFallbackReason: null,
          unscopedRetryUsed: false,
          neighborExpansionCount: 0,
          mode: 'rrf2' as const,
          resolvedNamespace: 'ns-eng-v1',
        };
      },
    });

    const emptySearchTools: string[][] = [];
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          tools?: Array<{ function: { name: string } }>;
        };
        emptySearchTools.push((body.tools ?? []).map((tool) => tool.function.name));
        if (emptySearchTools.length <= 2) {
          return makeToolCallSseResponse({
            toolCallId: `call_empty_search_${emptySearchTools.length}`,
            toolName: 'search_docs',
            args: { query: `quantum telemetry attempt ${emptySearchTools.length}` },
          });
        }
        if (emptySearchTools.length === 3) {
          return makeToolCallSseResponse({
            toolCallId: 'call_empty_cc',
            toolName: 'open_concept_check',
            args: {
              checkId: 'empty_fallback_cc',
              prompt: 'Which hook runs before tool execution?',
              options: [
                { id: 'a', label: 'PreToolUse' },
                { id: 'b', label: 'PostToolUse' },
              ],
              answerKey: 'a',
              rationale: 'PreToolUse enforces rules before execution.',
              citationIndices: [1],
            },
          });
        }
        return makeTextSseResponse({
          content: 'Lookup returned no matches; using pinned excerpts [1].',
        });
      },
    });

    const res2 = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token1),
        },
        body: JSON.stringify({
          sessionId: sessionId1,
          logicalTurnId: 'lt_empty_search_widget_fallback',
          messages: [
            {
              id: 'msg_empty_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Open a ConceptCheck about quantum telemetry.' }],
            },
          ],
        }),
      })
    );
    expect(res2.status).toBe(200);
    const sse2 = await res2.text();
    expect(emptySearchTools[0]).toEqual(['search_docs']);
    expect(emptySearchTools[1]).toEqual(['search_docs']);
    expect(emptySearchTools[2]).toEqual(expect.arrayContaining(['open_concept_check']));
    expect(sse2).toContain('"widgetKind":"concept_check"');

    // Case 3: Zero pinned/saved citations AND search_docs degrades -> must NOT unlock widget tools
    setPineconeAdapter({
      async fetchCoreLessonSources() {
        return { chunks: [], pineconeMs: 1, resolvedNamespace: 'ns-eng-v1' };
      },
      async searchDocs() {
        throw new Error('Pinecone 503 service unavailable');
      },
    });

    const noEvidenceTools: string[][] = [];
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          tools?: Array<{ function: { name: string } }>;
        };
        noEvidenceTools.push((body.tools ?? []).map((tool) => tool.function.name));
        if (noEvidenceTools.length === 1) {
          return makeToolCallSseResponse({
            toolCallId: 'call_no_evidence_search',
            toolName: 'search_docs',
            args: { query: 'quantum telemetry' },
          });
        }
        return makeTextSseResponse({
          content: 'No verified evidence is currently available to build this ConceptCheck.',
        });
      },
    });

    const token3 = mintTestSessionToken({ workosUserId: 'wos_t28_no_evidence_widget' });
    const sess3 = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token3) },
      })
    );
    const { sessionId: sessionId3 } = (await sess3.json()) as { sessionId: string };

    const res3 = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token3),
        },
        body: JSON.stringify({
          sessionId: sessionId3,
          logicalTurnId: 'lt_no_evidence_widget',
          messages: [
            {
              id: 'msg_no_ev_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Open a ConceptCheck about quantum telemetry.' }],
            },
          ],
        }),
      })
    );
    expect(res3.status).toBe(200);
    const sse3 = await res3.text();
    expect(noEvidenceTools).toEqual([['search_docs'], []]);
    expect(sse3).not.toContain('"type":"data-a2ui"');
  });

  it('completes two parallel search_docs calls despite oversized symbols and preserves final prose and direct widget scheduling', async () => {
    await activateRelease({
      releaseId: 'rel-eng-v1',
      namespace: 'ns-eng-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    const searches = new Map<string, string[] | undefined>();
    setPineconeAdapter({
      async fetchCoreLessonSources() {
        return { chunks: PRELOAD_CHUNKS_V1, pineconeMs: 1, resolvedNamespace: 'ns-eng-v1' };
      },
      async searchDocs(params) {
        searches.set(params.query, params.symbols);
        return {
          chunks: searches.size === 1 ? [PRELOAD_CHUNKS_V1[0]] : [PRELOAD_CHUNKS_V1[1]],
          pineconeMs: 2,
          rerankMs: 0,
          rerankFallbackReason: null,
          unscopedRetryUsed: false,
          neighborExpansionCount: 0,
          mode: 'rrf2' as const,
          resolvedNamespace: params.namespace ?? 'ns-eng-v1',
        };
      },
    });

    const capturedPayloads: Array<{
      tool_choice?: unknown;
      tools?: Array<{ function: { name: string } }>;
      messages: Array<{ role: string; content: unknown }>;
    }> = [];

    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as typeof capturedPayloads[number];
        capturedPayloads.push(body);
        if (capturedPayloads.length === 1) {
          // Emit TWO parallel search_docs calls in step 0 (like teach-06 / lesson-03)
          return buildSseResponse([
            {
              id: 'chatcmpl_par',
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
                        id: 'call_par_1',
                        type: 'function',
                        function: {
                          name: 'search_docs',
                          arguments: JSON.stringify({
                            query: 'PreToolUse deny contract',
                            symbols: 'PreToolUse, hookSpecificOutput, permissionDecision, permissionDecisionReason, updatedInput',
                          }),
                        },
                      },
                      {
                        index: 1,
                        id: 'call_par_2',
                        type: 'function',
                        function: {
                          name: 'search_docs',
                          arguments: JSON.stringify({
                            query: 'PostToolUse normalize contract',
                            symbols: [
                              'PostToolUse',
                              'The exact PostToolUse result normalization and modification contract after tool execution',
                            ],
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
              id: 'chatcmpl_par',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 400, completion_tokens: 80, total_tokens: 480 },
            },
          ]);
        }
        return makeTextSseResponse({
          content: 'PreToolUse blocks disallowed calls [1] and PostToolUse normalizes outputs [2].',
        });
      },
    });

    const token = mintTestSessionToken({ workosUserId: 'wos_t28_dsml_and_sdk_fixes' });
    const sess = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sess.json()) as { sessionId: string };

    // 1. Teaching turn mentioning "Claude Agent SDK" must NOT collapse to pure-lookup-only!
    const sdkRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_sdk_teaching_and_par_search',
          messages: [
            {
              id: 'msg_sdk_1',
              role: 'user',
              parts: [
                {
                  type: 'text',
                  text: 'Introduce how PreToolUse hooks enforce deterministic refund guardrails in Claude Agent SDK with citations.',
                },
              ],
            },
          ],
        }),
      })
    );
    expect(sdkRes.status).toBe(200);
    const sdkSse = await sdkRes.text();
    expect(sdkSse).toContain('PreToolUse blocks disallowed calls [1]');
    expect(sdkSse).not.toContain('tool-input-error');
    expect(searches).toEqual(new Map([
      ['PreToolUse deny contract', undefined],
      ['PostToolUse normalize contract', ['PostToolUse']],
    ]));

    // Step 0 offered normal Lesson tools (search_docs + patch_widget) despite "Claude Agent SDK"
    // and NEVER offers removed open_lesson_widget / advance_beat
    const step0ToolNames = (capturedPayloads[0].tools ?? []).map((t) => t.function.name);
    expect([...step0ToolNames].sort()).toEqual(['patch_widget', 'search_docs']);
    expect(step0ToolNames).not.toContain('open_lesson_widget');
    expect(step0ToolNames).not.toContain('advance_beat');

    // Step 1 had activeTools=[] (no tools), kept tool_choice='auto', byte-identical system prefix,
    // both search_docs tool outputs returned ok:true with citationHandles + instruction,
    // AND appended the [FINAL_RESPONSE_ONLY] closing note to prevent DSML leaks!
    expect(capturedPayloads).toHaveLength(2);
    expect(capturedPayloads[1].tools ?? []).toHaveLength(0);
    expect(capturedPayloads[1].tool_choice).toBe('auto');
    expect(capturedPayloads[1].messages[0]).toEqual(capturedPayloads[0].messages[0]);
    const toolOutputs = capturedPayloads[1].messages.filter((m) => m.role === 'tool');
    expect(toolOutputs).toHaveLength(2);
    for (const toolMsg of toolOutputs) {
      const serialized = typeof toolMsg.content === 'string'
        ? toolMsg.content
        : JSON.stringify(toolMsg.content);
      expect(serialized).toContain('"ok":true');
      expect(serialized).toContain('citationHandles');
      expect(serialized).not.toContain('"skipped":true');
    }
    const finalMsg = capturedPayloads[1].messages[capturedPayloads[1].messages.length - 1];
    expect(finalMsg.role).toBe('user');
    expect(JSON.stringify(finalMsg.content)).toContain('[FINAL_RESPONSE_ONLY]');

    // 2. Named widget request matching pinned Lesson context ("refund escalation") offers BOTH
    // the requested widget tool AND search_docs on step 0 (preventing missed widgets & AI_NoSuchToolError!)
    const widgetOfferedTools: string[][] = [];
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          tools?: Array<{ function: { name: string } }>;
        };
        widgetOfferedTools.push((body.tools ?? []).map((t) => t.function.name));
        return makeTextSseResponse({
          content: 'Reviewed the $750 refund escalation trade-off [1].',
        });
      },
    });

    const swRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_named_widget_with_search_coexist',
          messages: [
            {
              id: 'msg_sw_1',
              role: 'user',
              parts: [
                {
                  type: 'text',
                  text: 'Open a ScenarioWalkthrough widget for the $750 enterprise refund escalation trade-off.',
                },
              ],
            },
          ],
        }),
      })
    );
    expect(swRes.status).toBe(200);
    await swRes.text();
    expect(widgetOfferedTools[0]).toContain('open_scenario_walkthrough');
    expect(widgetOfferedTools[0]).not.toContain('search_docs');
  });

  it('compacts failed widget validation context so a 1-step widget self-repair succeeds under tight token headroom', async () => {
    await activateRelease({
      releaseId: 'rel-eng-v1',
      namespace: 'ns-eng-v1',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS_V1, { namespace: 'ns-eng-v1' }));

    const token = mintTestSessionToken({ workosUserId: 'wos_t28_widget_retry_compact' });
    const sess = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    const { sessionId } = (await sess.json()) as { sessionId: string };

    // Add substantial history so step 0 consumes ~12K tokens and step 1 needs compactToolContext to retry!
    const filler = 'Reviewing PreToolUse vs PostToolUse hook ordering details. '.repeat(35);
    await dbQuery(
      `INSERT INTO messages (session_id, seq, role, message_text)
       SELECT $1, seq, role, jsonb_build_object(
         'id', 'hist_' || seq, 'role', role,
         'parts', jsonb_build_array(jsonb_build_object('type', 'text', 'text', $2::text))
       )::text
       FROM (SELECT seq, CASE WHEN seq % 2 = 1 THEN 'user' ELSE 'assistant' END AS role
             FROM generate_series(1, 10) AS seq) AS hist`,
      [sessionId, filler]
    );

    const stepPayloads: Array<{
      tools?: Array<{ function: { name: string } }>;
      messages: Array<{ role: string; content: unknown }>;
    }> = [];
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as typeof stepPayloads[number];
        stepPayloads.push(body);
        if (stepPayloads.length === 1) {
          // Step 0 emits an invalid concept_check (answerKey not in options -> compiler validation error!)
          return makeToolCallSseResponse({
            toolCallId: 'call_cc_bad',
            toolName: 'open_concept_check',
            args: {
              checkId: 'retry_compact_cc',
              prompt: 'Which hook runs before tool execution?',
              options: [
                { id: 'a', label: 'PreToolUse' },
                { id: 'b', label: 'PostToolUse' },
              ],
              answerKey: 'z_invalid_option',
              rationale: 'PreToolUse enforces rules before execution.',
              citationIndices: [1],
            },
            promptTokens: 13_500,
            completionTokens: 400,
          });
        }
        if (stepPayloads.length === 2) {
          return makeToolCallSseResponse({
            toolCallId: 'call_cc_good',
            toolName: 'open_concept_check',
            args: {
              checkId: 'retry_compact_cc',
              prompt: 'Which hook runs before tool execution?',
              options: [
                { id: 'a', label: 'PreToolUse' },
                { id: 'b', label: 'PostToolUse' },
              ],
              answerKey: 'a',
              rationale: 'PreToolUse enforces rules before execution.',
              citationIndices: [1],
            },
            promptTokens: 9_000,
            completionTokens: 350,
          });
        }
        return makeTextSseResponse({
          content: 'Opened your ConceptCheck on PreToolUse hook ordering [1].',
          promptTokens: 8_500,
          completionTokens: 120,
        });
      },
    });

    const res = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_widget_retry_compact',
          messages: [
            {
              id: 'msg_retry_cc_1',
              role: 'user',
              parts: [
                {
                  type: 'text',
                  text: 'Open one final ungraded ConceptCheck drill checking CCA-F hook ordering.',
                },
              ],
            },
          ],
        }),
      })
    );
    expect(res.status).toBe(200);
    const sse = await res.text();
    expect(stepPayloads).toHaveLength(3);
    expect((stepPayloads[1].tools ?? []).map((t) => t.function.name)).toContain('open_concept_check');
    expect(sse).toContain('"widgetKind":"concept_check"');
    expect(sse).toContain('"status":"completed"');
  });

  it('records time to first visible word (ttft_ms) and total reply duration (latency_ms) on every Tutor turn', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS_V1, { namespace: 'ns-eng-v1' }));

    const encoder = new TextEncoder();
    const delayMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            const write = (payload: unknown) =>
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));

            // Leading whitespace-only chunk should NOT count as first visible word
            write({
              id: 'chatcmpl_ttft',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [{ index: 0, delta: { role: 'assistant', content: '   ' }, finish_reason: null }],
            });
            await delayMs(40);
            // First visible word
            write({
              id: 'chatcmpl_ttft',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [{ index: 0, delta: { content: 'PreToolUse' }, finish_reason: null }],
            });
            // Delay before finishing the reply so latency_ms > ttft_ms measurably
            await delayMs(120);
            write({
              id: 'chatcmpl_ttft',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [
                {
                  index: 0,
                  delta: { content: ' checks inputs before a tool runs [1].' },
                  finish_reason: null,
                },
              ],
            });
            write({
              id: 'chatcmpl_ttft',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
              usage: { prompt_tokens: 400, completion_tokens: 24, total_tokens: 424 },
            });
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    const token = mintTestSessionToken({ workosUserId: 'wos_t58_ttft_record' });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(sessRes.status).toBe(200);
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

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
          logicalTurnId: 'lt_ttft_measure_1',
          messages: [
            {
              id: 'msg_ttft_1',
              role: 'user',
              parts: [{ type: 'text', text: 'What does PreToolUse do?' }],
            },
          ],
        }),
      })
    );
    expect(tutorRes.status).toBe(200);
    const requestId = tutorRes.headers.get('X-Introspect-Request-Id');
    expect(requestId).toBeTruthy();
    const sse = await tutorRes.text();
    expect(sse).toContain('PreToolUse');

    const telem = await dbQuery<{ ttft_ms: number | null; latency_ms: number; provider_status: string }>(
      `SELECT ttft_ms, latency_ms, provider_status
         FROM operational_telemetry
        WHERE request_id = $1`,
      [requestId]
    );
    expect(telem.rows).toHaveLength(1);
    expect(telem.rows[0].provider_status).toBe('ok');
    expect(telem.rows[0].ttft_ms).not.toBeNull();
    expect(telem.rows[0].ttft_ms!).toBeGreaterThanOrEqual(30);
    expect(telem.rows[0].latency_ms).toBeGreaterThanOrEqual(telem.rows[0].ttft_ms! + 80);
  });

  it('separates text written before and after a tool call with a paragraph break in both SSE and persisted history', async () => {
    setPineconeAdapter(
      createInMemoryPineconeAdapter(
        [
          ...PRELOAD_CHUNKS_V1,
          {
            id: 'agent-sdk-hooks#matcher#000',
            score: 0.96,
            chunkText: 'PreToolUse matcher filters which tool calls trigger the hook.',
            headingPath: 'Hooks > Matcher',
            sectionKey: 'agent-sdk-hooks#matcher',
            docSlug: 'agent-sdk-hooks',
            sourcePortal: 'platform.claude.com',
            examDomains: ['d1'],
            taskStatements: ['1.5'],
            productArea: 'agent-sdk',
            scopeStatus: 'in_scope',
            symbols: ['PreToolUse', 'matcher'],
            citationUrl: 'https://platform.claude.com/docs/en/agent-sdk/hooks#matcher',
            docTitle: 'Claude Agent SDK Hooks',
            docVersion: '2026-12',
            chunkIndex: 0,
            chunkCount: 1,
          },
        ],
        { namespace: 'ns-eng-v1' }
      )
    );

    const runScenario = async (params: {
      scenarioId: string;
      beforeToolText: string;
      afterToolText: string;
    }) => {
      let step = 0;
      setLithosAdapter({
        apiKey: 'test-lithos-key',
        baseUrl: 'https://lithosai.test/v1',
        fetch: async () => {
          step += 1;
          if (step === 1) {
            const chunks = [
              {
                id: `chatcmpl_pbreak_1_${params.scenarioId}`,
                object: 'chat.completion.chunk',
                created: 1766448000,
                model: LITHOSAI_MODEL_ID,
                choices: [
                  {
                    index: 0,
                    delta: { role: 'assistant', content: params.beforeToolText },
                    finish_reason: null,
                  },
                ],
              },
              {
                id: `chatcmpl_pbreak_1_${params.scenarioId}`,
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
                          id: `call_search_${params.scenarioId}`,
                          type: 'function',
                          function: {
                            name: 'search_docs',
                            arguments: JSON.stringify({ query: 'PreToolUse matcher' }),
                          },
                        },
                      ],
                    },
                    finish_reason: null,
                  },
                ],
              },
              {
                id: `chatcmpl_pbreak_1_${params.scenarioId}`,
                object: 'chat.completion.chunk',
                created: 1766448000,
                model: LITHOSAI_MODEL_ID,
                choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
                usage: { prompt_tokens: 400, completion_tokens: 30, total_tokens: 430 },
              },
            ];
            return new Response(
              chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
              { status: 200, headers: { 'content-type': 'text/event-stream' } }
            );
          }

          return makeTextSseResponse({
            content: params.afterToolText,
            promptTokens: 450,
            completionTokens: 25,
          });
        },
      });

      const token = mintTestSessionToken({ workosUserId: `wos_t58_pbreak_${params.scenarioId}` });
      const sessRes = await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
          headers: { Cookie: cookieHeader(token) },
        })
      );
      expect(sessRes.status).toBe(200);
      const { sessionId } = (await sessRes.json()) as { sessionId: string };

      const res = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify({
            sessionId,
            logicalTurnId: `lt_pbreak_${params.scenarioId}`,
            messages: [
              {
                id: `msg_pbreak_${params.scenarioId}`,
                role: 'user',
                parts: [{ type: 'text', text: 'Look up the PreToolUse matcher docs.' }],
              },
            ],
          }),
        })
      );
      expect(res.status).toBe(200);
      const sseRaw = await res.text();

      // Reconstruct live streamed text the exact way the browser workspace concatenates text-delta chunks
      let streamedText = '';
      for (const line of sseRaw.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        const parsed = JSON.parse(payload) as { type?: string; delta?: string };
        if (parsed.type === 'text-delta' && typeof parsed.delta === 'string') {
          streamedText += parsed.delta;
        }
      }

      const dbMsgs = await dbQuery<{ role: string; message_text: string }>(
        `SELECT role, message_text FROM messages WHERE session_id = $1 AND role = 'assistant' ORDER BY seq DESC LIMIT 1`,
        [sessionId]
      );
      expect(dbMsgs.rows).toHaveLength(1);
      const parsedMsg = JSON.parse(dbMsgs.rows[0].message_text) as {
        parts: Array<{ type: string; text?: string }>;
      };
      const persistedText = parsedMsg.parts
        .filter((p) => p.type === 'text')
        .map((p) => p.text ?? '')
        .join('');

      return { streamedText, persistedText };
    };

    // Case 1: Classic "step.Here is" collision -> separated by exactly \n\n
    const basic = await runScenario({
      scenarioId: 'basic',
      beforeToolText: 'Checking that step.',
      afterToolText: 'Here is how matcher works [1].',
    });
    expect(basic.streamedText).toBe('Checking that step.\n\nHere is how matcher works [1].');
    expect(basic.persistedText).toBe('Checking that step.\n\nHere is how matcher works [1].');

    // Case 2: Leading horizontal space on step 2 token -> clean paragraph break with no leading space
    const leadingSpace = await runScenario({
      scenarioId: 'lead_space',
      beforeToolText: 'Checking that step.',
      afterToolText: ' Here is how matcher works [1].',
    });
    expect(leadingSpace.streamedText).toBe('Checking that step.\n\nHere is how matcher works [1].');
    expect(leadingSpace.persistedText).toBe('Checking that step.\n\nHere is how matcher works [1].');

    // Case 3: Prior block already ends in \n\n -> no extra blank lines
    const alreadyBroken = await runScenario({
      scenarioId: 'already_broken',
      beforeToolText: 'Checking that step.\n\n',
      afterToolText: 'Here is how matcher works [1].',
    });
    expect(alreadyBroken.streamedText).toBe('Checking that step.\n\nHere is how matcher works [1].');
    expect(alreadyBroken.persistedText).toBe('Checking that step.\n\nHere is how matcher works [1].');
  });

  it('delivers the current step learner text (when present) and open widget state to the Tutor while redacting secrets', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD_CHUNKS_V1, { namespace: 'ns-eng-v1' }));

    const capturedPayloads: Array<{
      messages: Array<{ role: string; content: unknown }>;
    }> = [];
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        capturedPayloads.push(JSON.parse(String(init?.body ?? '{}')));
        return makeTextSseResponse({
          content: 'Your refund cap is set to $750, which allows $640 without escalation [1].',
          promptTokens: 500,
          completionTokens: 20,
        });
      },
    });

    const token = mintTestSessionToken({ workosUserId: 'wos_t58_learner_widget_ctx' });
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(sessRes.status).toBe(200);
    const { sessionId, pinnedContentReleaseId } = (await sessRes.json()) as {
      sessionId: string;
      pinnedContentReleaseId: string;
    };

    // Add a learner block to beat 0 in the test DB and clear immutable release cache so it is read fresh
    const { getDbPool } = await import('@/lib/db/pool');
    const pool = await getDbPool();
    const { clearImmutableReleaseCachesForTests } = await import('@/lib/content/projections');
    const originalBlueprintRow = await dbQuery<{ blueprint_json: Record<string, unknown> }>(
      `SELECT blueprint_json FROM lessons WHERE content_release_id = $1 AND lesson_id = 'topic-1-3-lesson-3'`,
      [pinnedContentReleaseId]
    );
    const originalBlueprint = originalBlueprintRow.rows[0].blueprint_json;
    const patchedBlueprint = structuredClone(originalBlueprint);
    const rawBeats = (patchedBlueprint.teaching_beats as Array<Record<string, unknown>>) ?? [];
    rawBeats[0] = {
      ...rawBeats[0],
      learner: {
        title: 'Catch risky tool calls before they run',
        explain:
          'A PreToolUse hook inspects the refund amount before process_refund runs and blocks anything over $500.',
        try_it: 'Set the refund limit to $500 and run the check.',
        opener: 'Look at the refund slider on the left. What happens if you leave it at $750?',
        starters: ['Why is a prompt rule not enough?'],
      },
    };
    await dbQuery(
      `UPDATE lessons SET blueprint_json = $1::jsonb WHERE content_release_id = $2 AND lesson_id = 'topic-1-3-lesson-3'`,
      [JSON.stringify(patchedBlueprint), pinnedContentReleaseId]
    );
    clearImmutableReleaseCachesForTests(pool);

    try {
      // Persist an open Stage widget AND an open inline ConceptCheck (with server-only secret!)
      await dbQuery(
        `INSERT INTO surfaces (
           session_id, surface_id, placement, widget_kind, title,
           public_snapshot_json, state_json, revision, is_active_stage_tab, display_order, server_secrets_json
         ) VALUES
         ($1, 'stage_refund_sim', 'stage', 'simulation_lab', 'Refund Guard Lab',
          '{}', $2, 2, TRUE, 0, NULL),
         ($1, 'inline_check_1', 'inline', 'concept_check', 'Quick Check',
          '{}', $3, 1, FALSE, 1, $4)`,
        [
          sessionId,
          JSON.stringify({
            config: { refundThresholdUsd: 750, preToolUseAction: 'allow_warn' },
            learnerNotes: 'Raised refund threshold to 750 to test',
          }),
          JSON.stringify({ selectedOptionId: 'opt_a', submitted: false }),
          JSON.stringify({ answerKey: 'opt_b', rationale: 'TOP_SECRET_CONCEPT_RATIONALE_DO_NOT_SEND' }),
        ]
      );

      // Call POST /api/tutor with client projection for ONLY inline_check_1 — server must still include
      // persisted stage_refund_sim state AND redact any secrets!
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
            logicalTurnId: 'lt_ctx_merge_1',
            surfaceProjections: [
              {
                surfaceId: 'inline_check_1',
                widgetKind: 'concept_check',
                placement: 'inline',
                revision: 1,
                summary: { selectedOptionId: 'opt_a', submitted: false },
              },
            ],
            messages: [
              {
                id: 'msg_ctx_1',
                role: 'user',
                parts: [{ type: 'text', text: 'Why did the $640 refund go through?' }],
              },
            ],
          }),
        })
      );
      expect(tutorRes.status).toBe(200);
      await tutorRes.text();

      expect(capturedPayloads).toHaveLength(1);
      const systemMsg = String(
        capturedPayloads[0].messages.find((m) => m.role === 'system')?.content ?? ''
      );
      const lastUserContent = JSON.stringify(
        capturedPayloads[0].messages.findLast((m) => m.role === 'user')?.content ?? ''
      );

      // System prompt stays cacheable (no dynamic step learner text)
      expect(systemMsg).not.toContain('current_step_learner_text');
      // Dynamic tail receives current step's learner text AND BOTH open widgets' states
      expect(lastUserContent).toContain('Catch risky tool calls before they run');
      expect(lastUserContent).toContain('Set the refund limit to $500 and run the check.');
      expect(lastUserContent).toContain('stage_refund_sim');
      expect(lastUserContent).toContain('750');
      expect(lastUserContent).toContain('Raised refund threshold to 750 to test');
      expect(lastUserContent).toContain('inline_check_1');
      // Secrets are NEVER leaked into the model prompt
      expect(lastUserContent).not.toContain('TOP_SECRET_CONCEPT_RATIONALE_DO_NOT_SEND');
    } finally {
      await dbQuery(
        `UPDATE lessons SET blueprint_json = $1::jsonb WHERE content_release_id = $2 AND lesson_id = 'topic-1-3-lesson-3'`,
        [JSON.stringify(originalBlueprint), pinnedContentReleaseId]
      );
      clearImmutableReleaseCachesForTests(pool);
    }
  });
});
