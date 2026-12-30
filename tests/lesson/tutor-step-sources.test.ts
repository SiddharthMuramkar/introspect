import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { computeLithosAttemptCostMicrousd } from '@/lib/limits/pricing';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { StepSource, StepSourceOrigin } from '@/lib/content/step-sources';
import type { CitationRecord } from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { computeChunkSha256 } from '@/lib/lesson/citations';
import { partitionStepSources } from '@/lib/lesson/step-sources';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { EXAM_GUIDE_V1_2_PDF_URL } from '@/lib/pinecone/corpus-manifest';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const FIXTURE_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const LESSON_ID = 'topic-1-3-lesson-3';
const RELEASE = 'rel-step-sources';
const NAMESPACE = 'ns-step-sources';
const CORPUS = '2026-12-23';

/**
 * The longest that eight old messages can be for the Tutor to still get all of them. Measured with
 * this Lesson and the 16 listed passages of the test that uses it (was 3_075 on 7ead187 before
 * #155/#156/#159/#167 lowered it to 3_000 and Spec 3 lab prompt rules lowered it to 2_928; both
 * empty and full Step sources share the exact same boundary, proving Step sources take zero extra
 * compaction budget).
 */
const LAST_LENGTH_WITH_ALL = 2_928;

interface ModelRequest {
  messages: Array<{ role: string; content: unknown }>;
  tools?: Array<{ function: { name: string } }>;
}

/** Text of a stored passage: a first sentence that says which it is, and a last one behind the 380 characters. */
function passage(name: string, chars = 900): string {
  const start = `${name} begins here.`;
  const end = `${name} ends here.`;
  return `${start} ${'Filler words of the official text. '.repeat(200).slice(0, chars - start.length - end.length - 2)} ${end}`;
}

function chunk(
  sectionKey: string,
  part: number,
  text: string,
  extra: Partial<RetrievedChunk> = {}
): RetrievedChunk {
  const [docSlug, anchor] = sectionKey.split('#');
  return {
    id: `${sectionKey}#${String(part).padStart(3, '0')}`,
    score: null,
    chunkText: text,
    headingPath: `${docSlug} > ${anchor}`,
    sectionKey,
    docSlug,
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'in_scope',
    symbols: [],
    citationUrl: `https://code.claude.com/docs/en/${docSlug}#${anchor}`,
    docTitle: `Page ${docSlug}`,
    docVersion: CORPUS,
    chunkIndex: part,
    chunkCount: part + 1,
    ...extra,
  };
}

function stepSource(
  rank: number,
  origin: StepSourceOrigin,
  chunks: RetrievedChunk[],
  closest = chunks[0]
): StepSource {
  return {
    rank,
    origin,
    sectionKey: closest.sectionKey,
    docSlug: closest.docSlug,
    docTitle: closest.docTitle,
    headingPath: closest.headingPath,
    citationUrl: closest.citationUrl,
    scopeStatus: closest.scopeStatus,
    corpusVersion: closest.docVersion,
    closestChunkId: closest.id,
    parts: chunks.map((c) => ({
      chunkId: c.id,
      chunkIndex: c.chunkIndex,
      contentSha256: computeChunkSha256(c.chunkText),
      citationUrl: c.citationUrl,
      text: c.chunkText,
    })),
  };
}

function sse(chunks: Array<Record<string, unknown>>): Response {
  return new Response(
    chunks
      .map(
        (c) =>
          `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: LITHOSAI_MODEL_ID, ...c })}\n\n`
      )
      .join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

function reply(content: string, promptTokens = 240): Response {
  return sse([
    { choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] },
    {
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: promptTokens, completion_tokens: 40, total_tokens: promptTokens + 40 },
    },
  ]);
}

function toolCall(
  calls: Array<{ name: string; args: Record<string, unknown> }>,
  promptTokens = 300
): Response {
  return sse([
    {
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: calls.map((call, index) => ({
              index,
              id: `call_${Math.random().toString(36).slice(2)}`,
              type: 'function',
              function: { name: call.name, arguments: JSON.stringify(call.args) },
            })),
          },
          finish_reason: null,
        },
      ],
    },
    {
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: promptTokens, completion_tokens: 40, total_tokens: promptTokens + 40 },
    },
  ]);
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  return (content as Array<{ text?: string }>).map((part) => part.text ?? '').join('');
}

const systemText = (request: ModelRequest) => textOf(request.messages[0].content);
const lastUserText = (request: ModelRequest) =>
  textOf(request.messages.findLast((m) => m.role === 'user' && textOf(m.content).includes('[LIVE_LESSON_CONTEXT]'))?.content ?? '');

/** The number in front of the passage with this text in what the Tutor gets. */
function numberOf(text: string, name: string): number {
  const before = text.slice(0, text.indexOf(`${name} begins here.`));
  return Number([...before.matchAll(/<official_source index="(\d+)">/g)].at(-1)?.[1]);
}

describe('Sources of the Step in a Tutor message', () => {
  let db: IsolatedTestDatabase;
  let beatIds: string[];
  let learner = 0;
  const previousEnv = { ...process.env };

  const listedA = chunk('agent-sdk/hooks#outputs', 0, passage('Listed A'));
  const listedB = chunk('claude-code/hooks#posttooluse', 0, passage('Listed B'), {
    productArea: 'claude-code',
    citationUrl: 'https://code.claude.com/docs/en/hooks#posttooluse',
  });

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t154_tutor');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: FIXTURE_DIR,
      releaseId: RELEASE,
      namespace: NAMESPACE,
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE,
      namespace: NAMESPACE,
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    const lesson = await dbQuery<{ blueprint_json: unknown }>(
      'SELECT blueprint_json FROM lessons WHERE content_release_id = $1 AND lesson_id = $2',
      [RELEASE, LESSON_ID]
    );
    const raw = lesson.rows[0].blueprint_json;
    const blueprint = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
      teaching_beats: Array<{ beat_id: string }>;
    };
    beatIds = blueprint.teaching_beats.map((beat) => beat.beat_id);
  });

  afterEach(async () => {
    resetAllTestAdapters();
    await dbQuery('DELETE FROM lesson_step_sources');
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = previousEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = previousEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = previousEnv.APP_ORIGIN;
    await db.drop();
  });

  async function storeStepSources(step: number, sources: StepSource[], namespace = NAMESPACE) {
    await dbQuery(
      `INSERT INTO lesson_step_sources (
         content_release_id, pinecone_namespace, lesson_id, beat_id, rank, origin, section_key,
         doc_slug, doc_title, heading_path, citation_url, scope_status, corpus_version,
         closest_chunk_id, parts)
       SELECT $1, $2, $3, $4, s.rank, s.origin, s."sectionKey", s."docSlug", s."docTitle",
              s."headingPath", s."citationUrl", s."scopeStatus", s."corpusVersion",
              s."closestChunkId", s.parts
         FROM jsonb_to_recordset($5::jsonb) AS s(
           rank int, origin text, "sectionKey" text, "docSlug" text, "docTitle" text,
           "headingPath" text, "citationUrl" text, "scopeStatus" text, "corpusVersion" text,
           "closestChunkId" text, parts jsonb)`,
      [RELEASE, namespace, LESSON_ID, beatIds[step], JSON.stringify(sources)]
    );
  }

  function useIndex(chunks: RetrievedChunk[]) {
    setPineconeAdapter(createInMemoryPineconeAdapter(chunks, { namespace: NAMESPACE }));
  }

  function useModel(respond: (request: ModelRequest, call: number) => Response): ModelRequest[] {
    const requests: ModelRequest[] = [];
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        requests.push(JSON.parse(String(init?.body)) as ModelRequest);
        return respond(requests.at(-1)!, requests.length);
      },
    });
    return requests;
  }

  async function openLesson() {
    const cookie = `${TEST_SESSION_COOKIE_NAME}=${mintTestSessionToken({ workosUserId: `wos_t154_${++learner}` })}`;
    const load = async () => {
      const response = await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${LESSON_ID}`, {
          headers: { Cookie: cookie },
        })
      );
      expect(response.status).toBe(200);
      return (await response.json()) as {
        sessionId: string;
        citations: CitationRecord[];
        surfaces: Parameters<typeof partitionStepSources>[1];
      };
    };
    const session = await load();
    let turn = 0;
    const ask = async (text: string, extra: Record<string, unknown> = {}) => {
      turn += 1;
      // Not more than five questions a minute.
      await dbQuery("UPDATE spend_reservations SET created_at = created_at - interval '10 minutes'");
      const response = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, Cookie: cookie },
          body: JSON.stringify({
            sessionId: session.sessionId,
            logicalTurnId: `lt_${learner}_${turn}`,
            messages: [{ id: `m_${learner}_${turn}`, role: 'user', parts: [{ type: 'text', text }] }],
            ...extra,
          }),
        })
      );
      const stream = await response.text();
      expect(response.status, stream).toBe(200);
      return stream;
    };
    return { ...session, load, ask };
  }

  it('gives the Tutor every passage of the Step in full, at the end of the message, under numbers that open', async () => {
    useIndex([listedA, listedB]);
    const near = chunk('claude-code/hooks#blocking', 1, passage('Near'));
    const nearNext = chunk('claude-code/hooks#blocking', 2, passage('Near next'));
    const guide = chunk('exam-guide/ccar-f-v1.2#1-5', 0, passage('Guide', 1700));
    await storeStepSources(0, [
      stepSource(1, 'docs', [near, nearNext], nearNext),
      stepSource(2, 'docs', [listedA]),
      stepSource(3, 'exam_guide', [guide]),
    ]);
    const requests = useModel(() => reply('It is blocked [3].'));

    const lesson = await openLesson();
    const stream = await lesson.ask('How do I block a tool call?');

    const context = lastUserText(requests[0]);
    for (const part of [near, nearNext, listedA, guide]) {
      expect(context).toContain(part.chunkText);
      expect(systemText(requests[0])).not.toContain(part.chunkText.slice(0, 60));
    }
    expect(systemText(requests[0])).not.toContain('Listed B begins here.');
    expect(context.indexOf('reply_rules:')).toBeGreaterThan(context.indexOf('Guide ends here.'));

    // The page's own source keeps its number, a new section gets one, its parts share it.
    expect(numberOf(context, 'Listed A')).toBe(
      lesson.citations.find((c) => c.sectionKey === listedA.sectionKey)!.index
    );
    expect(numberOf(context, 'Near')).toBe(numberOf(context, 'Near next'));

    const after = await lesson.load();
    const opened = after.citations.find((c) => c.index === numberOf(context, 'Near'))!;
    expect(opened.excerpt).toMatch(/^Near next begins here\./);
    expect(opened.excerpt.length).toBeLessThanOrEqual(380);
    expect(stream).toContain(opened.excerpt.slice(0, 40));

    // The "Sources:" row stays as it was.
    expect(partitionStepSources(after.citations, after.surfaces)).toEqual(
      partitionStepSources(lesson.citations, lesson.surfaces)
    );
  });

  const sourceChars = (text: string, chunks: RetrievedChunk[]) =>
    chunks.filter((c) => text.includes(c.chunkText)).reduce((sum, c) => sum + c.chunkText.length, 0);

  it('leaves out the least close passages when they are too much, never a pin or the exam guide', async () => {
    useIndex([listedA]);
    const pinned = chunk('claude-code/hooks#pinned', 0, passage('Pinned', 1800));
    const docs = Array.from({ length: 13 }, (_, i) =>
      chunk(`claude-code/settings#s${i + 1}`, 0, passage(`Doc ${i + 1},`, 1800))
    );
    const guides = [1, 2].map((n) =>
      chunk(`exam-guide/ccar-f-v1.2#1-${n}`, 0, passage(`Guide ${n},`, 1700))
    );
    const all = [pinned, ...docs, ...guides];
    await storeStepSources(0, [
      stepSource(1, 'pinned', [pinned]),
      ...docs.map((c, i) => stepSource(i + 2, 'docs', [c])),
      ...guides.map((c, i) => stepSource(i + 15, 'exam_guide', [c])),
    ]);
    const requests = useModel(() => reply('Yes [1].'));

    const lesson = await openLesson();
    await lesson.ask('What does it do?');

    const context = lastUserText(requests[0]);
    const kept = all.filter((c) => context.includes(c.chunkText));
    // 24,000 characters: the pin and both guide passages take 5,200, so 10 of the 13 fit.
    expect(kept).toEqual([pinned, ...docs.slice(0, 10), ...guides]);
    expect(sourceChars(context, all)).toBeLessThanOrEqual(24_000);
    for (const c of all.filter((x) => !kept.includes(x))) {
      expect(JSON.stringify(requests[0])).not.toContain(c.chunkText.slice(0, 20));
    }
  });

  it('follows the Learner: the Step on screen, the Step a quiz question covers, the last Step after the quiz', async () => {
    useIndex([listedA]);
    const perStep = beatIds.map((_, i) =>
      chunk(`claude-code/hooks#step-${i}`, 0, passage(`Step ${i},`))
    );
    const shared = chunk('exam-guide/ccar-f-v1.2#shared', 0, passage('Shared'));
    for (const [i, c] of perStep.entries()) {
      await storeStepSources(i, [stepSource(1, 'docs', [c]), stepSource(2, 'exam_guide', [shared])]);
    }
    const requests = useModel(() => reply('Yes [1].'));
    const lesson = await openLesson();
    const row = partitionStepSources(lesson.citations, []);
    const stepsIn = (request: ModelRequest) =>
      perStep.flatMap((c, i) => (JSON.stringify(request).includes(c.chunkText) ? [i] : []));

    await lesson.ask('First Step?');
    await lesson.ask('Second Step?', { beatIndex: 1, beatId: beatIds[1] });
    // The second question of the fixture's quiz covers the second Step, the third the last one.
    await lesson.ask('Quiz?', { lessonView: 'quiz', quizQuestionIndex: 1 });
    await lesson.ask('Quiz?', { lessonView: 'quiz', quizQuestionIndex: 0 });
    await lesson.ask('Quiz?', { lessonView: 'quiz', quizQuestionIndex: 2 });
    await dbQuery("UPDATE tutor_sessions SET lesson_view = 'complete' WHERE id = $1", [
      lesson.sessionId,
    ]);
    await lesson.ask('After the quiz?', { lessonView: 'step', beatIndex: 0 });
    await lesson.ask('Back on a Step?', { lessonView: 'step', beatIndex: 2 });

    expect(requests.map(stepsIn)).toEqual([
      [0],
      [1],
      [1],
      [0],
      [beatIds.length - 1],
      [beatIds.length - 1],
      [2],
    ]);
    // The same section keeps its number on every Step, and the start of the prompt stays the same.
    expect(new Set(requests.map((r) => numberOf(lastUserText(r), 'Shared'))).size).toBe(1);
    expect(new Set(requests.map(systemText)).size).toBe(1);

    const after = await lesson.load();
    expect(partitionStepSources(after.citations, [])).toEqual(row);
  });

  it('gives a finished Lesson the sources of the active release, and without any those it was opened with', async () => {
    const newer = 'ns-step-sources-newer';
    const release = { releaseId: RELEASE, actor: 'test', databaseUrl: db.connectionString };
    await publishRelease({ dir: FIXTURE_DIR, namespace: newer, ...release });
    useIndex([listedA, listedB]);
    const old = chunk('claude-code/hooks#old', 0, passage('Old'));
    const current = chunk('claude-code/hooks#current', 0, passage('Current'));
    const requests = useModel(() => reply('Yes [1].'));
    const lesson = await openLesson();
    await dbQuery("UPDATE lesson_progress SET status = 'completed', completed_at = now() WHERE lesson_id = $1", [LESSON_ID]);

    try {
      await activateRelease({ namespace: newer, ...release });
      await storeStepSources(0, [stepSource(1, 'docs', [old])]);
      await storeStepSources(1, [stepSource(1, 'docs', [old])]);
      await storeStepSources(0, [stepSource(1, 'docs', [current])], newer);
      await lesson.ask('First Step?', { beatIndex: 0 });
      await lesson.ask('Second Step?', { beatIndex: 1 });
    } finally {
      // Activating checks that every Step has sources as soon as one has.
      await dbQuery('DELETE FROM lesson_step_sources');
      await activateRelease({ namespace: NAMESPACE, ...release });
    }

    expect(lastUserText(requests[0])).toContain(current.chunkText);
    expect(JSON.stringify(requests)).not.toContain('Old begins here.');
    for (const listed of [listedA, listedB]) {
      expect(systemText(requests[1])).toContain(listed.chunkText.slice(0, 300));
      expect(JSON.stringify(requests[1])).not.toContain(listed.chunkText);
    }
    const { rows } = await dbQuery<{ pinned_corpus_namespace: string }>(
      'SELECT pinned_corpus_namespace FROM tutor_sessions WHERE id = $1',
      [lesson.sessionId]
    );
    expect(rows[0].pinned_corpus_namespace).toBe(NAMESPACE);
  });

  describe('when the Tutor searches', () => {
    const guide = chunk('exam-guide/ccar-f-v1.2#1-5', 0, passage('Guide', 1700));
    const docs = Array.from({ length: 12 }, (_, i) =>
      chunk(`claude-code/settings#s${i + 1}`, 0, passage(`Doc ${i + 1},`, 1800))
    );
    const found = [1, 2, 3].map((n) =>
      chunk(`claude-code/mcp#zebra-${n}`, 0, passage(`Zebra ${n},`, 1800))
    );
    const storeFullStep = () =>
      storeStepSources(0, [
        ...docs.map((c, i) => stepSource(i + 1, 'docs', [c])),
        stepSource(13, 'exam_guide', [guide]),
      ]);
    const everyPassage = [...docs, guide, ...found, listedA];
    /** How often each passage is in the request, by its first words. */
    const copies = (request: ModelRequest) =>
      everyPassage.map((c) => JSON.stringify(request).split(c.chunkText.slice(0, 22)).length - 1);

    function searchThenReply(promptTokens?: number) {
      return useModel((_request, call) =>
        call === 1
          ? toolCall([{ name: 'search_docs', args: { query: 'zebra' } }], promptTokens)
          : reply('Zebra [15].')
      );
    }

    it('gets what it found in full, and the least close passages of the Step make room', async () => {
      useIndex([listedA, ...found]);
      await storeFullStep();
      const requests = searchThenReply();
      const lesson = await openLesson();
      const stream = await lesson.ask('And zebras?');

      expect(requests).toHaveLength(2);
      const sent = JSON.stringify(requests[1]);
      const used = everyPassage.filter((c) => sent.includes(c.chunkText));
      expect(used).toEqual(expect.arrayContaining([guide, ...found, listedA]));
      // 1,700 for the guide and 6,300 for the search, which also finds `listedA`, leave room for 8.
      expect(used.filter((c) => docs.includes(c))).toEqual(docs.slice(0, 8));
      expect(copies(requests[1])).toEqual(everyPassage.map((c) => (used.includes(c) ? 1 : 0)));

      // The full text stays on the server.
      expect(stream).not.toContain('ends here.');
      const { rows } = await dbQuery<{ message_text: string }>(
        'SELECT message_text FROM messages WHERE session_id = $1',
        [lesson.sessionId]
      );
      expect(rows.map((row) => row.message_text).join()).not.toContain('ends here.');
    });

    it('is booked at what it used, although the full passages are sent twice', async () => {
      useIndex([listedA, ...found]);
      await storeFullStep();
      useModel((_request, call) =>
        call === 1
          ? toolCall([{ name: 'search_docs', args: { query: 'zebra' } }], 20_000)
          : reply('Zebra [15].', 20_000)
      );
      const lesson = await openLesson();
      await lesson.ask('And zebras?');

      const { rows } = await dbQuery<{ status: string; cost: number }>(
        `SELECT status, actual_cost_microusd::int AS cost
           FROM spend_reservations WHERE session_id = $1`,
        [lesson.sessionId]
      );
      expect(rows).toEqual([{ status: 'settled', cost: expect.any(Number) }]);
      expect(rows[0].cost).toBeLessThan(20_000);
    });

    it('settles a single step over 32,768 input tokens at verified cost instead of retaining ceiling', async () => {
      useIndex([listedA]);
      await storeFullStep();
      useModel(() => reply('Yes [1].', 36_000));
      const lesson = await openLesson();
      await lesson.ask('What does it do?');

      const { rows } = await dbQuery<{
        status: string;
        completionTokens: number;
        cost: number;
      }>(
        `SELECT status,
                actual_completion_tokens::int AS "completionTokens",
                actual_cost_microusd::int AS cost
           FROM spend_reservations WHERE session_id = $1`,
        [lesson.sessionId]
      );
      expect(rows).toEqual([
        {
          status: 'settled',
          completionTokens: 40,
          cost: computeLithosAttemptCostMicrousd({
            inputTokens: 36_000,
            completionTokens: 40,
            cachedTokens: 0,
          }),
        },
      ]);
    });

    it('gets a passage once when the Step already has it', async () => {
      useIndex([listedA, docs[11], found[0]]);
      await storeFullStep();
      const requests = useModel((_request, call) =>
        call === 1
          ? toolCall([{ name: 'search_docs', args: { query: 'Doc 12, zebra' } }])
          : reply('Yes [1].')
      );
      const lesson = await openLesson();
      await lesson.ask('And number twelve?');

      const sent = JSON.stringify(requests[1]);
      for (const c of [docs[11], found[0], guide]) {
        expect(sent.split(c.chunkText).length - 1, c.id).toBe(1);
      }
      const after = await lesson.load();
      expect(after.citations.filter((c) => c.sectionKey === docs[11].sectionKey)).toHaveLength(1);
    });

    it('still has the sources of the Step when the conversation is too long to send twice', async () => {
      useIndex([listedA, ...found]);
      await storeFullStep();
      const requests = searchThenReply(29_000);
      const lesson = await openLesson();
      await dbQuery(
        `INSERT INTO messages (session_id, seq, role, message_text)
         SELECT $1, seq, CASE WHEN seq % 2 = 0 THEN 'user' ELSE 'assistant' END,
                jsonb_build_object('id', 'old_' || seq,
                  'role', CASE WHEN seq % 2 = 0 THEN 'user' ELSE 'assistant' END,
                  'parts', jsonb_build_array(jsonb_build_object('type', 'text', 'text', $2::text)))::text
           FROM generate_series(2, 9) AS seq`,
        [lesson.sessionId, 'An older remark about permissions. '.repeat(60)]
      );
      const stream = await lesson.ask('And zebras?');
      expect(stream).toContain('Zebra [15].');

      expect(requests).toHaveLength(2);
      const sent = JSON.stringify(requests[1]);
      expect(sent).toContain('VERIFIED_CURRENT_TURN_TOOL_CONTEXT');
      for (const c of [docs[0], docs[7], guide, ...found]) expect(sent).toContain(c.chunkText);
      expect(sent).not.toContain('Doc 9, begins here.');
    });
  });

  it('keeps the same old messages in a long conversation as with the short sources before', async () => {
    useIndex(Array.from({ length: 16 }, (_, i) =>
      chunk(`${i % 2 ? 'agent-sdk' : 'claude-code'}/hooks#listed-${i}`, 0, passage(`Listed ${i},`))
    ));
    const requests = useModel(() => reply('Yes [1].'));
    const full = [
      ...Array.from({ length: 13 }, (_, i) =>
        stepSource(i + 1, 'docs', [
          chunk(`claude-code/settings#s${i + 1}`, 0, passage(`Doc ${i + 1},`, 1700)),
        ])
      ),
      stepSource(14, 'exam_guide', [
        chunk('exam-guide/ccar-f-v1.2#1-5', 0, passage('Guide', 1800)),
      ]),
    ];

    /** Which of eight old messages of this length the Tutor still gets in full. */
    async function keptMessages(chars: number): Promise<string[]> {
      const lesson = await openLesson();
      await dbQuery(
        `INSERT INTO messages (session_id, seq, role, message_text)
         SELECT $1, seq + 1, CASE WHEN seq % 2 = 1 THEN 'user' ELSE 'assistant' END,
                jsonb_build_object('id', 'old_' || seq,
                  'role', CASE WHEN seq % 2 = 1 THEN 'user' ELSE 'assistant' END,
                  'parts', jsonb_build_array(jsonb_build_object('type', 'text', 'text',
                    'Old ' || seq || ' ' || repeat('x', $2::int))))::text
           FROM generate_series(1, 8) AS seq`,
        [lesson.sessionId, chars]
      );
      await lesson.ask('What does it do?');
      return requests
        .at(-1)!
        .messages.flatMap((m) => textOf(m.content).match(/^(?:<learner_message>\n)?(Old \d) x+/)?.[1] ?? []);
    }

    const all = ['Old 1', 'Old 2', 'Old 3', 'Old 4', 'Old 5', 'Old 6', 'Old 7', 'Old 8'];
    for (const sources of [[], full]) {
      if (sources.length > 0) await storeStepSources(0, sources);
      expect(await keptMessages(LAST_LENGTH_WITH_ALL)).toEqual(all);
      expect(await keptMessages(LAST_LENGTH_WITH_ALL + 1)).toEqual(all.slice(4));
      expect(await keptMessages(11_500)).toEqual(all.slice(6));
      expect(await keptMessages(12_000)).toEqual([]);
    }
    expect(lastUserText(requests.at(-1)!)).toContain(full[12].parts[0].text);
  });

  it('leaves the marks of an old conversation as they are and uses the new sources in new replies', async () => {
    const partOne = chunk('agent-sdk/hooks#outputs', 0, passage('Part one'));
    const partTwo = chunk('agent-sdk/hooks#outputs', 1, passage('Part two'));
    const outdated = chunk('claude-code/hooks#posttooluse', 0, passage('Outdated'));
    useIndex([partOne, partTwo, outdated]);
    const lesson = await openLesson();
    // As a session from before this change: one number for each stored part, and no full text.
    await dbQuery('DELETE FROM citations WHERE session_id = $1', [lesson.sessionId]);
    for (const [i, c] of [partOne, partTwo, outdated].entries()) {
      await dbQuery(
        `INSERT INTO citations (session_id, citation_index, chunk_id, content_sha256, doc_slug,
           section_key, doc_title, heading_path, citation_url, excerpt, corpus_version, source_stage)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'preload')`,
        [lesson.sessionId, i + 1, c.id, computeChunkSha256(c.chunkText), c.docSlug, c.sectionKey,
          c.docTitle, c.headingPath, c.citationUrl, c.chunkText.slice(0, 380), c.docVersion]
      );
    }
    await dbQuery(
      `INSERT INTO messages (session_id, seq, role, message_text) VALUES ($1, 2, 'assistant', $2)`,
      [lesson.sessionId, JSON.stringify({ id: 'old', role: 'assistant', parts: [{ type: 'text', text: 'It blocks [1][2] and logs [3].' }] })]
    );
    const before = await lesson.load();

    const renewed = chunk('claude-code/hooks#posttooluse', 0, passage('Renewed'), { docVersion: '2026-12-27' });
    await storeStepSources(0, [
      stepSource(1, 'docs', [partOne, partTwo], partTwo),
      stepSource(2, 'docs', [renewed]),
    ]);
    const requests = useModel(() => reply('Yes [1].'));
    await lesson.ask('What does it do now?');
    await lesson.ask('And again?');

    const after = await lesson.load();
    expect(after.citations.slice(0, 3)).toEqual(before.citations);
    expect(after.citations.slice(3).map((c) => [c.index, c.chunkId, c.excerpt.slice(0, 7)])).toEqual([
      [4, renewed.id, 'Renewed'],
    ]);
    for (const request of requests) {
      expect(numberOf(lastUserText(request), 'Part one')).toBe(1);
      expect(numberOf(lastUserText(request), 'Part two')).toBe(1);
      expect(numberOf(lastUserText(request), 'Renewed')).toBe(4);
    }
  });

  it('makes no call to the search service for a Step, an old session or a question', async () => {
    const index = createInMemoryPineconeAdapter([listedA, listedB], { namespace: NAMESPACE });
    const calls: string[] = [];
    setPineconeAdapter({
      fetchCoreLessonSources: (...args) => {
        calls.push('fetch');
        return index.fetchCoreLessonSources(...args);
      },
      searchDocs: (...args) => {
        calls.push('search');
        return index.searchDocs(...args);
      },
    });
    for (const step of [0, 1]) {
      await storeStepSources(step, [
        stepSource(1, 'docs', [chunk(`claude-code/hooks#quiet-${step}`, 0, passage('Quiet'))]),
      ]);
    }
    useModel(() => reply('Yes [1].'));

    const lesson = await openLesson();
    expect(calls).toEqual(['fetch']);
    await lesson.load();
    await lesson.ask('First Step?', { beatIndex: 0 });
    await lesson.ask('Second Step?', { beatIndex: 1 });
    await lesson.load();
    expect(calls).toEqual(['fetch']);
  });

  it('gives the Tutor what publishing chose for the Step', async () => {
    const published = 'ns-step-sources-published';
    const release = { releaseId: RELEASE, actor: 'test', databaseUrl: db.connectionString };
    const { lessons } = await loadContentRelease({ dir: FIXTURE_DIR });
    const ids = [...new Set(lessons.flatMap((l) => l.lesson.task_statement_ids))];
    const objectives = ids.map((id) =>
      chunk(`exam-guide/ccar-f-v1.2#page-5-task-statement-${id}`, 0, passage(`Objective ${id}`), {
        headingPath: `Exam Guide > Task Statement ${id}: Something`,
        citationUrl: `${EXAM_GUIDE_V1_2_PDF_URL}#page=5`,
      })
    );
    await publishRelease({
      dir: FIXTURE_DIR,
      namespace: published,
      pineconeAdapter: createInMemoryPineconeAdapter([listedA, listedB, ...objectives]),
      withStepSources: true,
      ...release,
    });
    useIndex([listedA]);
    const requests = useModel(() => reply('Yes [1].'));
    try {
      await activateRelease({ namespace: published, ...release });
      const lesson = await openLesson();
      await lesson.ask('How do I block a tool call?');
    } finally {
      await activateRelease({ namespace: NAMESPACE, ...release });
    }

    const context = lastUserText(requests[0]);
    for (const part of [listedA, listedB, ...objectives]) {
      expect(context).toContain(part.chunkText);
    }
  });
});
