import path from 'node:path';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { SessionStateResponse } from '@/lib/contracts';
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
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3272';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const RELEASE = { releaseId: 'rel-turn-fence-v1', namespace: 'ns-turn-fence-v1' };
const SIM_SURFACE_ID = 'stage_asset_ex1_hook_lifecycle_sim';

const CHUNK: RetrievedChunk = {
  id: 'agent-sdk/hooks#matchers#000',
  score: 0.9,
  chunkText: 'Hook matchers select which tool calls a PreToolUse hook runs for.',
  headingPath: 'Claude Agent SDK Hooks > Matchers',
  sectionKey: 'agent-sdk/hooks#matchers',
  docSlug: 'agent-sdk/hooks',
  sourcePortal: 'code_docs',
  examDomains: ['d1'],
  taskStatements: ['1.5'],
  productArea: 'agent-sdk',
  scopeStatus: 'core',
  symbols: ['PreToolUse'],
  citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#matchers',
  docTitle: 'Claude Agent SDK — Hooks',
  docVersion: '2026-12-23',
  chunkIndex: 0,
  chunkCount: 1,
};

function sse(delta: Record<string, unknown>, finishReason: string): Response {
  const base = {
    id: 'chatcmpl_fence',
    object: 'chat.completion.chunk',
    created: 1766448000,
    model: LITHOSAI_MODEL_ID,
  };
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: null }] },
    {
      ...base,
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    },
  ];
  return new Response(
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

const textSse = (content: string, finishReason = 'stop') => sse({ content }, finishReason);
const toolSse = (name: string, args: Record<string, unknown>) =>
  sse(
    {
      tool_calls: [
        { index: 0, id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } },
      ],
    },
    'tool_calls'
  );

describe('Tutor turns against concurrent stops, edits and retries (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  /** Plays the other tab: it holds the session row while the Tutor's write waits. */
  let otherTab: Client;
  let seq = 0;
  let cookie: string;
  let sessionId: string;
  let modelRequests: Array<{ reasoning_effort?: string; tools?: Array<{ function: { name: string } }> }>;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('turn_fence');
    vi.stubEnv('DATABASE_URL', db.connectionString);
    vi.stubEnv('DATABASE_URL_UNPOOLED', db.connectionString);
    vi.stubEnv('APP_ORIGIN', APP_ORIGIN);
    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      ...RELEASE,
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({ ...RELEASE, actor: 'test', databaseUrl: db.connectionString });
  });

  beforeEach(async () => {
    seq += 1;
    modelRequests = [];
    otherTab = new Client({ connectionString: db.connectionString });
    await otherTab.connect();
    setPineconeAdapter(createInMemoryPineconeAdapter([CHUNK], { namespace: RELEASE.namespace }));
    const workosUserId = `wos_turn_fence_${seq}`;
    const token = mintTestSessionToken({ workosUserId, email: `${workosUserId}@example.com` });
    cookie = `${TEST_SESSION_COOKIE_NAME}=${token}`;
    const opened = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookie },
      })
    );
    const body = (await opened.json()) as SessionStateResponse;
    sessionId = body.sessionId;
    expect(body.surfaces.map((s) => s.surfaceId)).toContain(SIM_SURFACE_ID);
  });

  afterEach(async () => {
    resetAllTestAdapters();
    await otherTab.end();
  });

  afterAll(async () => {
    await closeDbPools();
    vi.unstubAllEnvs();
    await db.drop();
  });

  function useModel(respond: (call: number) => Response | Promise<Response>): void {
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        modelRequests.push(JSON.parse(String(init?.body ?? '{}')));
        return respond(modelRequests.length);
      },
    });
  }

  function sendTurn(extra: Record<string, unknown> = {}): Promise<Response> {
    return tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, Cookie: cookie },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: `lt_turn_fence_${seq}`,
          messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Help me' }] }],
          ...extra,
        }),
      })
    );
  }

  async function untilWaitingOnLock(): Promise<void> {
    for (let i = 0; i < 800; i += 1) {
      const res = await otherTab.query<{ waiting: number }>(
        `SELECT COUNT(*)::int AS waiting
           FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`
      );
      if (res.rows[0].waiting > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error('nothing waited on the session lock');
  }

  /** Runs one tool call whose write waits until the other tab's change has committed. */
  async function runToolCallAgainst(
    name: string,
    args: Record<string, unknown>,
    otherTabChange: () => Promise<unknown>,
    extra: Record<string, unknown> = {}
  ): Promise<string> {
    useModel(async (call) => {
      if (call > 1) return textSse('Done.');
      await otherTab.query('BEGIN');
      await otherTab.query(`SELECT id FROM tutor_sessions WHERE id = $1 FOR UPDATE`, [sessionId]);
      return toolSse(name, args);
    });
    const turn = sendTurn(extra).then((res) => res.text());
    await vi.waitFor(() => expect(modelRequests).toHaveLength(1), { timeout: 10_000 });
    await untilWaitingOnLock();
    await otherTabChange();
    await otherTab.query('COMMIT');
    return turn;
  }

  const stopTurn = () =>
    otherTab.query(
      `UPDATE turns SET status = 'stopped', generation = generation + 1 WHERE session_id = $1`,
      [sessionId]
    );

  const snapshot = async () =>
    (
      await dbQuery(
        `SELECT surface_id, revision, state_json FROM surfaces WHERE session_id = $1 ORDER BY surface_id`,
        [sessionId]
      )
    ).rows;

  it.each([
    [
      'opening a widget',
      'open_architecture_diagram',
      {
        title: 'Late diagram',
        layout: 'dag_lr',
        nodes: [
          { id: 'a', label: 'Agent', role: 'agent' },
          { id: 'b', label: 'PreToolUse hook', role: 'hook' },
        ],
        edges: [{ from: 'a', to: 'b', label: 'Agent sends refund request', kind: 'data' }],
      },
      { showAnotherWay: true },
    ],
    ['patching a widget', 'patch_widget', { surfaceId: SIM_SURFACE_ID, tutorAnnotation: 'Too late' }, {}],
    ['saving citations', 'search_docs', { query: 'hook matchers PreToolUse' }, {}],
  ])('a turn stopped while %s writes nothing and is not retried', async (_label, tool, args, extra) => {
    const surfacesBefore = await snapshot();
    const citationsBefore = await dbQuery(`SELECT 1 FROM citations WHERE session_id = $1`, [sessionId]);

    const stream = await runToolCallAgainst(tool, args, stopTurn, extra);

    expect(await snapshot()).toEqual(surfacesBefore);
    const citationsAfter = await dbQuery(`SELECT 1 FROM citations WHERE session_id = $1`, [sessionId]);
    expect(citationsAfter.rowCount).toBe(citationsBefore.rowCount);
    expect(modelRequests).toHaveLength(1);
    expect(stream).not.toContain('data-widget-fallback');
    expect(stream).not.toContain('data-a2ui');
  });

  it('patch_widget keeps a Learner edit saved while the patch was waiting', async () => {
    await runToolCallAgainst(
      'patch_widget',
      { surfaceId: SIM_SURFACE_ID, tutorAnnotation: 'Look at the hook step.' },
      () =>
        otherTab.query(
          `UPDATE surfaces
              SET public_snapshot_json = jsonb_set(
                    public_snapshot_json::jsonb,
                    '{createSurface,dataModel,simulation,notes}', '"My saved note"'),
                  state_json = jsonb_set(state_json::jsonb, '{notes}', '"My saved note"'),
                  revision = revision + 1
            WHERE session_id = $1 AND surface_id = $2`,
          [sessionId, SIM_SURFACE_ID]
        )
    );

    const row = (await snapshot()).find((s) => s.surface_id === SIM_SURFACE_ID);
    expect(JSON.parse(row?.state_json)).toMatchObject({
      notes: 'My saved note',
      tutorAnnotation: 'Look at the hook step.',
    });
  });

  it('retrying a cut-off "Show me another way" turn keeps that mode', async () => {
    useModel(() => textSse('Cut off', 'length'));
    await (await sendTurn({ showAnotherWay: true })).text();
    expect(modelRequests[0].reasoning_effort).toBe('low');

    modelRequests = [];
    useModel(() => textSse('Here is the rest.'));
    await (await sendTurn({ retry: true })).text();
    expect(modelRequests[0].reasoning_effort).toBe('low');
  });

  it('uses the session as it stands after admission, not the copy read before it', async () => {
    useModel(() => textSse('Answer.'));
    await otherTab.query('BEGIN');
    await otherTab.query(
      `SELECT l.id FROM learners l JOIN tutor_sessions s ON s.learner_id = l.id WHERE s.id = $1 FOR UPDATE OF l`,
      [sessionId]
    );
    const turn = sendTurn({ showAnotherWay: true }).then((res) => res.text());
    await untilWaitingOnLock();
    await otherTab.query(`UPDATE tutor_sessions SET lesson_view = 'quiz' WHERE id = $1`, [sessionId]);
    await otherTab.query('COMMIT');
    await turn;

    expect(modelRequests[0].reasoning_effort).toBe('none');
    expect(modelRequests[0].tools?.map((t) => t.function.name) ?? []).not.toContain('show_another_way');
  });
});
