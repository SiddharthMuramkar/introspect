import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { POST as debriefPost } from '@/app/api/debrief/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import type { ActiveAttemptDetailDTO } from '@/lib/assessments/types';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import type { DebriefSessionApiResponse } from '@/lib/debrief';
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
import {
  loadReleaseAnswerKeys,
  seedFullMockExamCourseRelease,
  type ItemKeyMeta,
} from '../mocks/mock-fixture';

const APP_ORIGIN = 'http://127.0.0.1:3254';
const RELEASE = 'rel-t154-debrief';
const NAMESPACE = 'ns-t154-debrief';
/** Question 58 of the fixture's first Mock Exam is on Task Statement 5.1. */
const QUESTION_58 = 57;

interface ModelRequest {
  messages: Array<{ role: string; content: unknown }>;
}

/** The parts of one official section, each `chars` long and with its own first and last words. */
function section(sectionKey: string, name: string, parts: number, chars = 1_800): RetrievedChunk[] {
  const [docSlug, anchor] = sectionKey.split('#');
  return Array.from({ length: parts }, (_, part) => {
    const start = `${name} ${part + 1} begins here. `;
    const end = ` ${name} ${part + 1} ends here.`;
    return {
      id: `${sectionKey}#${String(part).padStart(3, '0')}`,
      score: null,
      chunkText: start + 'Filler words. '.repeat(300).slice(0, chars - start.length - end.length) + end,
      headingPath: `${docSlug} > ${anchor}`,
      sectionKey,
      docSlug,
      sourcePortal: 'code_docs',
      examDomains: ['d1'],
      taskStatements: ['1.1'],
      productArea: 'agent-sdk',
      scopeStatus: 'core',
      symbols: [],
      citationUrl: `https://code.claude.com/docs/en/${docSlug}#${anchor}`,
      docTitle: `Page ${docSlug}`,
      docVersion: '2026-12-23',
      chunkIndex: part,
      chunkCount: parts,
    };
  });
}

function sse(delta: Record<string, unknown>, finish: string, promptTokens: number): Response {
  const base = { id: 'c1', object: 'chat.completion.chunk', created: 1, model: LITHOSAI_MODEL_ID };
  const usage = { prompt_tokens: promptTokens, completion_tokens: 40, total_tokens: promptTokens + 40 };
  const events = [
    { ...base, choices: [{ index: 0, delta: { role: 'assistant', ...delta }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }], usage },
  ];
  return new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

const reply = (content: string) => sse({ content }, 'stop', 3_000);
const toolCall = (name: string, args: Record<string, unknown>) =>
  sse(
    {
      tool_calls: [
        { index: 0, id: `call_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } },
      ],
    },
    'tool_calls',
    3_000
  );

const systemText = (request: ModelRequest) => JSON.stringify(request.messages[0]);
const afterSystem = (request: ModelRequest) => JSON.stringify(request.messages.slice(1));
/** The parts whose whole text is there. */
const partsIn = (text: string, parts: RetrievedChunk[]) =>
  parts.filter((part) => text.includes(part.chunkText)).map((part) => part.chunkIndex + 1);
const occurrences = (text: string, sub: string) => text.split(sub).length - 1;
const totalEmittedSourceChars = (request: ModelRequest, parts: RetrievedChunk[]) => {
  const serialized = JSON.stringify(request);
  return parts.reduce((sum, part) => sum + occurrences(serialized, part.chunkText) * part.chunkText.length, 0);
};
function toolOutputJson(request: ModelRequest): Record<string, unknown> {
  const toolMsg = request.messages.findLast((m) => m.role === 'tool');
  return JSON.parse(String(toolMsg?.content ?? '{}')) as Record<string, unknown>;
}

describe('Official text in a Debrief', () => {
  let db: IsolatedTestDatabase;
  let answerKeys: Map<string, ItemKeyMeta>;
  let learner = 0;
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t154_debrief');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    await runMigrations({ connectionString: db.connectionString });
    await seedFullMockExamCourseRelease({
      connectionString: db.connectionString,
      releaseId: RELEASE,
      namespace: NAMESPACE,
      activate: true,
    });
    answerKeys = await loadReleaseAnswerKeys(db.connectionString, RELEASE);
  });

  afterEach(() => resetAllTestAdapters());

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = previousEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = previousEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = previousEnv.APP_ORIGIN;
    await db.drop();
  });

  function useModel(respond: (call: number) => Response): ModelRequest[] {
    const requests: ModelRequest[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        requests.push(JSON.parse(String(init?.body)) as ModelRequest);
        return respond(requests.length);
      },
    });
    return requests;
  }

  /** A Mock Exam with only the questions on these Task Statements, and Question 58, wrong. */
  async function openMockDebrief(missed: string[], indexed: RetrievedChunk[]) {
    setPineconeAdapter(createInMemoryPineconeAdapter(indexed, { namespace: NAMESPACE }));
    const cookie = `${TEST_SESSION_COOKIE_NAME}=${mintTestSessionToken({ workosUserId: `wos_t154_d_${++learner}` })}`;
    const headers = { Cookie: cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' };
    const post = (path: string, body: unknown) =>
      new Request(`${APP_ORIGIN}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });

    const start = await assessmentStartPost(
      post('/api/assessments/mock-exam-1/start', { action: 'start' }),
      { params: Promise.resolve({ formId: 'mock-exam-1' }) }
    );
    const { attemptId } = (await start.json()) as { attemptId: string };
    const attempt = (await (
      await attemptGet(new Request(`${APP_ORIGIN}/api/attempts/${attemptId}`, { headers }), {
        params: Promise.resolve({ attemptId }),
      })
    ).json()) as ActiveAttemptDetailDTO;
    for (const item of attempt.items) {
      const key = answerKeys.get(item.itemId)!;
      const wrong = missed.includes(key.primaryTaskStatementId) || item.itemPosition === QUESTION_58;
      const saved = await responsePut(
        new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/${item.itemPosition}`, {
          method: 'PUT',
          headers,
          body: JSON.stringify({
            selectedOptionId: wrong
              ? item.options.find((option) => option.optionId !== key.correctOptionId)!.optionId
              : key.correctOptionId,
            flagged: false,
            sequenceRev: 1,
          }),
        }),
        { params: Promise.resolve({ attemptId, itemPosition: String(item.itemPosition) }) }
      );
      expect(saved.status).toBe(200);
    }
    await attemptSubmitPost(post(`/api/attempts/${attemptId}/submit`, {}), {
      params: Promise.resolve({ attemptId }),
    });

    const open = async (focusItemPosition?: number) => {
      const response = await debriefPost(post('/api/debrief', { attemptId, focusItemPosition }));
      expect(response.status).toBe(200);
      return (await response.json()) as DebriefSessionApiResponse;
    };
    const debrief = await open();
    let turn = 0;
    const ask = async (text: string, context: Record<string, unknown> = {}) => {
      turn += 1;
      const response = await tutorPost(
        post('/api/tutor', {
          sessionId: debrief.session.id,
          logicalTurnId: `lt_${learner}_${turn}`,
          messages: [{ id: `m_${learner}_${turn}`, role: 'user', parts: [{ type: 'text', text }] }],
          ...context,
        })
      );
      const stream = await response.text();
      expect(response.status, stream).toBe(200);
      return stream;
    };
    return { debrief, open, ask };
  }

  const loop = (parts: number, chars?: number) =>
    section('agent-sdk/agent-loop#stop-reasons', 'Loop', parts, chars);
  const compaction = (parts: number, chars?: number) =>
    section('agent-sdk/sessions#compaction', 'Compaction', parts, chars);

  it('goes over mistakes with the whole passages, one number for each section', async () => {
    const mistakes = loop(3);
    const requests = useModel(() => reply('Look at stop_reason [1].'));
    const { debrief, ask } = await openMockDebrief(['1.1'], mistakes);

    expect(debrief.citations.map((c) => [c.index, c.sectionKey])).toEqual([
      [1, mistakes[0].sectionKey],
    ]);
    const stream = await ask('What did I miss?');

    expect(partsIn(systemText(requests[0]), mistakes)).toEqual([1, 2, 3]);
    expect(stream).not.toContain('ends here.');
    expect(JSON.stringify(debrief)).not.toContain('ends here.');
  });

  it('adds the whole passages of the question the Learner opens, which are the last to go', async () => {
    const mistakes = loop(12, 2_000);
    const question = compaction(3, 2_000);
    const requests = useModel(() => reply('Yes [1].'));
    const { open, ask } = await openMockDebrief(['1.1'], [...mistakes, ...question]);
    await ask('What did I miss?');
    await open(QUESTION_58);
    await ask('And this one?', {
      widgetEvent: {
        name: 'ask_about_question',
        surfaceId: 'debrief_summary',
        sourceComponentId: 'question',
        submissionId: 'submission_1',
        context: { focusItemPosition: QUESTION_58 },
      },
    });

    expect(partsIn(systemText(requests[0]), mistakes)).toHaveLength(12);
    expect(partsIn(afterSystem(requests[1]), question)).toEqual([1, 2, 3]);
    // 24,000 characters: the question's 6,000 leave room for 9 of the 12.
    expect(partsIn(systemText(requests[1]), mistakes)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('gets a question that it loads itself with the whole passages, and makes room for them', async () => {
    const mistakes = loop(12, 2_000);
    const question = compaction(3, 2_000);
    const requests = useModel((call) =>
      call === 1 ? toolCall('load_attempt_item', { questionNumber: 58 }) : reply('Yes [2].')
    );
    const { ask } = await openMockDebrief(['1.1'], [...mistakes, ...question]);
    const stream = await ask('What about Question 58?');

    expect(requests).toHaveLength(2);
    expect(partsIn(afterSystem(requests[1]), question)).toEqual([1, 2, 3]);
    expect(partsIn(systemText(requests[1]), mistakes)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const verified = toolOutputJson(requests[1]).verifiedCitations as Array<{ citationIndex: number }>;
    expect(verified.map((c) => c.citationIndex)).toEqual([2]);
    const sent = JSON.stringify(requests[1]);
    for (const part of question) {
      expect(occurrences(sent, part.chunkText)).toBe(1);
    }
    expect(totalEmittedSourceChars(requests[1], [...mistakes, ...question])).toBeLessThanOrEqual(24_000);
    expect(stream).not.toContain('ends here.');
  });

  it('gets scenario misses with each section once and stays within 24,000 source characters', async () => {
    const mistakes = loop(12, 2_000);
    const question = compaction(3, 2_000);
    const requests = useModel((call) =>
      call === 1 ? toolCall('load_scenario_misses', { scenarioNumber: 4 }) : reply('Yes [2].')
    );
    const { ask } = await openMockDebrief(['1.1'], [...mistakes, ...question]);
    const stream = await ask('What did I miss in Scenario 4?');

    expect(requests).toHaveLength(2);
    expect(partsIn(afterSystem(requests[1]), question)).toEqual([1, 2, 3]);
    expect(partsIn(systemText(requests[1]), mistakes)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const verified = toolOutputJson(requests[1]).verifiedCitations as Array<{ citationIndex: number }>;
    expect(new Set(verified.map((c) => c.citationIndex)).size).toBe(verified.length);
    expect(verified.map((c) => c.citationIndex)).toContain(2);
    const sent = JSON.stringify(requests[1]);
    for (const part of question) {
      expect(occurrences(sent, part.chunkText)).toBe(1);
    }
    expect(totalEmittedSourceChars(requests[1], [...mistakes, ...question])).toBeLessThanOrEqual(24_000);
    expect(stream).not.toContain('ends here.');
  });

  it('makes room for what a search finds', async () => {
    const mistakes = loop(12, 2_000);
    const zebra = section('claude-code/mcp#zebra', 'Zebra', 2, 2_000);
    const requests = useModel((call) =>
      call === 1 ? toolCall('search_docs', { query: 'zebra' }) : reply('Yes [2].')
    );
    const { ask } = await openMockDebrief(['1.1'], [...mistakes, ...zebra]);
    await ask('And zebras?');

    const sent = JSON.stringify(requests[1]);
    expect(partsIn(sent, zebra)).toEqual([1, 2]);
    const used = [...mistakes, ...zebra].filter((part) => sent.includes(part.chunkText));
    expect(used.reduce((sum, part) => sum + part.chunkText.length, 0)).toBeLessThanOrEqual(24_000);
    expect(used.length).toBe(12);
  });

  it('keeps as many old messages as with short passages', async () => {
    const requests = useModel(() => reply('Yes [1].'));

    /** The longest that eight old messages can be for the Tutor to still get all of them. */
    async function longestWithAll(mistakes: RetrievedChunk[]): Promise<number> {
      const { debrief, ask } = await openMockDebrief(['1.1'], mistakes);
      const getsAll = async (chars: number) => {
        await dbQuery('DELETE FROM messages WHERE session_id = $1', [debrief.session.id]);
        await dbQuery(
          `INSERT INTO messages (session_id, seq, role, message_text)
           SELECT $1, seq, CASE WHEN seq % 2 = 1 THEN 'user' ELSE 'assistant' END,
                  jsonb_build_object('id', 'old_' || seq,
                    'role', CASE WHEN seq % 2 = 1 THEN 'user' ELSE 'assistant' END,
                    'parts', jsonb_build_array(jsonb_build_object('type', 'text', 'text',
                      'Old ' || seq || ' ' || repeat('x', $2::int))))::text
             FROM generate_series(1, 8) AS seq`,
          [debrief.session.id, chars]
        );
        await dbQuery("UPDATE spend_reservations SET created_at = created_at - interval '10 minutes'");
        await ask('What did I miss?');
        return afterSystem(requests.at(-1)!).includes(`Old 1 ${'x'.repeat(chars)}`);
      };
      let low = 500;
      let high = 12_000;
      expect(await getsAll(low)).toBe(true);
      expect(await getsAll(high)).toBe(false);
      while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (await getsAll(middle)) low = middle;
        else high = middle;
      }
      return low;
    }

    const long = loop(12, 2_000);
    const withLong = await longestWithAll(long);
    expect(partsIn(systemText(requests.at(-1)!), long)).toHaveLength(12);
    expect(withLong).toBe(await longestWithAll(loop(12, 380)));
  }, 60_000);
});
