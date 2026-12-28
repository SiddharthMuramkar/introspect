import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { mergeCitations } from '@/lib/a2ui/client-surface-utils';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import type { TurnSources } from '@/lib/ai/turn-sources';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { CitationRecord } from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { computeChunkSha256 } from '@/lib/lesson/citations';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { CitationText } from '@/components/lesson/CitationText';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

/** Full text by number. A number that is not in it has an unknown passage. */
const passages = vi.hoisted(() => new Map<number, string>());

vi.mock('@/lib/ai/turn-sources', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/ai/turn-sources')>();
  return {
    ...original,
    async resolveTurnSources(input: Parameters<typeof original.resolveTurnSources>[0]) {
      const sources: TurnSources = await original.resolveTurnSources(input);
      return {
        ...sources,
        passages: new Map(
          [...passages].map(([index, text]) => [
            index,
            [{ chunkId: `p${index}`, chunkIndex: 0, contentSha256: '', citationUrl: '', text }],
          ])
        ),
      };
    },
  };
});

const APP_ORIGIN = 'http://127.0.0.1:3199';
const FILLER = 'This paragraph only describes the general layout of the page for new readers. '.repeat(8);
const CAP = 'The --max-budget-usd flag stops a run once its spending reaches the amount you pass.';
const TURNS = 'The --max-turns flag ends a run after the given number of agent turns.';
const LIMITS_PASSAGE = `[Command line > Limits]\n${FILLER}${CAP} ${FILLER}${TURNS} ${FILLER}`;

function chunk(id: string, text: string): RetrievedChunk {
  const sectionKey = id.slice(0, id.lastIndexOf('#'));
  return {
    id,
    score: null,
    chunkText: text,
    headingPath: 'Command line > Limits',
    sectionKey,
    docSlug: sectionKey.split('#')[0],
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.5'],
    productArea: 'claude-code',
    scopeStatus: 'in_scope',
    symbols: [],
    citationUrl: `https://code.claude.com/docs/en/${sectionKey}`,
    docTitle: 'Claude Code — Command line',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  };
}

const PRELOAD = [
  chunk('agent-sdk/hooks#outputs#000', LIMITS_PASSAGE),
  chunk('claude-code/hooks#posttooluse#000', 'PreToolUse hooks can deny a tool call before it runs.'),
];

function sse(chunks: Array<Record<string, unknown>>): Response {
  return new Response(
    chunks
      .map((c) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: LITHOSAI_MODEL_ID, ...c })}\n\n`)
      .join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

const usage = { prompt_tokens: 200, completion_tokens: 50, total_tokens: 250 };

/** Streams the reply in small pieces, so that marks are cut in the middle. */
function reply(content: string): Response {
  const pieces = content.match(/[\s\S]{1,3}/g) ?? [];
  return sse([
    ...pieces.map((piece) => ({
      choices: [{ index: 0, delta: { role: 'assistant', content: piece }, finish_reason: null }],
    })),
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage },
  ]);
}

function toolCall(name: string, args: Record<string, unknown>): Response {
  return sse([
    {
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }],
          },
          finish_reason: null,
        },
      ],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage },
  ]);
}

function textThenToolCall(content: string, name: string, args: Record<string, unknown>): Response {
  return sse([
    { choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }] },
    {
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name, arguments: JSON.stringify(args) } }],
          },
          finish_reason: null,
        },
      ],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage },
  ]);
}

type StreamEvent = { type: string; delta?: string; data?: Record<string, unknown> };

function eventsOf(stream: string): StreamEvent[] {
  return stream
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice(6)) as StreamEvent);
}

/** Which text the card gets for each mark of a rendered reply, in order. */
function openedAt(content: string, citations: CitationRecord[]) {
  const opened: Array<{ index: number; excerpt: string | undefined }> = [];
  const visit = (node: React.ReactNode): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!React.isValidElement<Record<string, unknown>>(node)) return;
    if (node.type === 'button') {
      (node.props.onClick as (e: { currentTarget: null }) => void)({ currentTarget: null });
    }
    visit(node.props.children as React.ReactNode);
  };
  let tree: React.ReactNode;
  const Probe = () => {
    const inner = (CitationText as unknown as { type: (props: object) => React.ReactNode }).type;
    tree = inner({
      text: content,
      citations,
      onOpenCitation: (index: number, _pill: unknown, excerpt?: string) => opened.push({ index, excerpt }),
    });
    return null;
  };
  renderToStaticMarkup(React.createElement(Probe));
  visit(tree);
  return opened;
}

describe('Source marks in a Tutor reply', () => {
  let db: IsolatedTestDatabase;
  let learner = 0;
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t155_marks');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    await runMigrations({ connectionString: db.connectionString });
    const release = { releaseId: 'rel-marks', namespace: 'ns-marks', actor: 'test', databaseUrl: db.connectionString };
    await publishRelease({ dir: path.resolve(process.cwd(), 'content/fixtures/milestone-1'), ...release });
    await activateRelease(release);
  });

  beforeEach(() => {
    setPineconeAdapter(createInMemoryPineconeAdapter(PRELOAD, { namespace: 'ns-marks' }));
  });

  afterEach(() => {
    passages.clear();
    resetAllTestAdapters();
  });

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = previousEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = previousEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = previousEnv.APP_ORIGIN;
    await db.drop();
  });

  async function openLesson() {
    const headers = {
      'Content-Type': 'application/json',
      Origin: APP_ORIGIN,
      Cookie: `${TEST_SESSION_COOKIE_NAME}=${mintTestSessionToken({ workosUserId: `wos_marks_${++learner}` })}`,
    };
    const load = async () => {
      const res = await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, { headers })
      );
      expect(res.status).toBe(200);
      return (await res.json()) as {
        sessionId: string;
        citations: CitationRecord[];
        messages: Array<{ role: string; parts: Array<{ type: string; text?: string }> }>;
      };
    };
    const first = await load();
    let turn = 0;
    return {
      ...first,
      headers,
      load,
      async ask(text: string, responses: Response[], extra: Record<string, unknown> = {}) {
        let call = 0;
        setLithosAdapter({
          apiKey: 'test-key',
          baseUrl: 'https://lithosai.test/v1',
          fetch: async () => responses[Math.min(call++, responses.length - 1)].clone(),
        });
        const res = await tutorPost(
          new Request(`${APP_ORIGIN}/api/tutor`, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              sessionId: first.sessionId,
              logicalTurnId: `lt_marks_${learner}_${++turn}`,
              messages: [{ id: `u_${learner}_${turn}`, role: 'user', parts: [{ type: 'text', text }] }],
              ...extra,
            }),
          })
        );
        const stream = await res.text();
        expect(res.status, stream).toBe(200);
        const events = eventsOf(stream);
        const citations = events
          .filter((e) => e.type === 'data-citation')
          .reduce(
            (all, e) => mergeCitations(all, (e.data as { citations: CitationRecord[] }).citations),
            first.citations
          );
        return {
          events,
          citations,
          text: events.filter((e) => e.type === 'text-delta').map((e) => e.delta).join(''),
        };
      },
    };
  }

  const savedReply = (messages: Awaited<ReturnType<Awaited<ReturnType<typeof openLesson>>['load']>>['messages']) =>
    messages.findLast((m) => m.role === 'assistant')!.parts.map((p) => p.text ?? '').join('');

  it('keeps only the mark that fits, while the reply arrives and after a reload', async () => {
    passages.set(1, LIMITS_PASSAGE);
    passages.set(2, 'PreToolUse hooks can deny a tool call before it runs.');
    const lesson = await openLesson();
    const live = await lesson.ask('How do I cap spending?', [
      reply('The budget flag stops a run at an amount [1]. Bananas ripen quickly in warm kitchens [2]. Nobody knows this one [9].'),
    ]);

    const expected =
      'The budget flag stops a run at an amount [1]. Bananas ripen quickly in warm kitchens. Nobody knows this one.';
    expect(live.text).toBe(expected);
    expect(savedReply((await lesson.load()).messages)).toBe(expected);
  });

  it('opens the same number at the fact of each mark, also after a reload', async () => {
    passages.set(1, LIMITS_PASSAGE);
    const lesson = await openLesson();
    const live = await lesson.ask('Which limits are there?', [
      reply('- `--max-budget-usd` stops a run when spending reaches an amount [1].\n- `--max-turns` ends it after a number of agent turns [1].'),
    ]);

    const shown = openedAt(live.text, live.citations);
    expect(shown.map((o) => o.index)).toEqual([1, 1]);
    expect(shown[0].excerpt?.startsWith(CAP)).toBe(true);
    expect(shown[1].excerpt?.startsWith(TURNS)).toBe(true);
    for (const { excerpt } of shown) expect(excerpt!.length).toBeLessThanOrEqual(380);

    const again = await lesson.load();
    expect(openedAt(savedReply(again.messages), again.citations)).toEqual(shown);
    // The page itself keeps the usual text.
    expect(again.citations.map(({ markExcerpts: _marks, ...rest }) => rest)).toEqual(lesson.citations);
  });

  it('opens every mark in an "and"/"or" group at its own fact, live and after a reload', async () => {
    const STDERR = 'Exit code 2 sends stderr back to the model as feedback.';
    passages.set(1, LIMITS_PASSAGE);
    passages.set(2, `[Hooks > PreToolUse]\nPreToolUse hooks can deny a tool call before it runs.\n${FILLER}${STDERR}`);
    const lesson = await openLesson();
    const live = await lesson.ask('How do spending limits and exit code 2 work?', [
      reply(
        'The --max-budget-usd flag stops spending and exit code 2 sends stderr back to the model (see [1] and [2]).\n\n' +
          'The --max-turns flag ends a run after turns and exit code 2 sends stderr back to the model [1], [2] and [1].'
      ),
    ]);

    const shown = openedAt(live.text, live.citations);
    expect(shown.map((o) => o.index)).toEqual([1, 2, 1, 2, 1]);
    expect(shown[0].excerpt?.startsWith(CAP)).toBe(true);
    expect(shown[1].excerpt?.startsWith(STDERR)).toBe(true);
    expect(shown[2].excerpt?.startsWith(TURNS)).toBe(true);
    expect(shown[3].excerpt?.startsWith(STDERR)).toBe(true);
    expect(shown[4].excerpt?.startsWith(TURNS)).toBe(true);

    const again = await lesson.load();
    expect(openedAt(savedReply(again.messages), again.citations)).toEqual(shown);
  });

  it('matches fact excerpts after a paragraph break before an ordered list or fenced code block', async () => {
    passages.set(1, LIMITS_PASSAGE);
    const lesson = await openLesson();

    const orderedLive = await lesson.ask('Check the budget flag rule.', [
      textThenToolCall('Checking that rule.', 'search_docs', { query: 'max budget usd' }),
      reply('1. The --max-budget-usd flag stops spending once it reaches the amount [1].'),
    ]);
    expect(orderedLive.text).toBe(
      'Checking that rule.\n\n1. The --max-budget-usd flag stops spending once it reaches the amount [1].'
    );
    const orderedShown = openedAt(orderedLive.text, orderedLive.citations);
    expect(orderedShown).toHaveLength(1);
    expect(orderedShown[0].index).toBe(1);
    expect(orderedShown[0].excerpt?.startsWith(CAP)).toBe(true);

    const orderedReload = await lesson.load();
    expect(openedAt(savedReply(orderedReload.messages), orderedReload.citations)).toEqual(orderedShown);

    const fenceLive = await lesson.ask('Check the turns flag rule.', [
      textThenToolCall('Checking that rule.', 'search_docs', { query: 'max turns flag' }),
      reply('```bash\nclaude -p "hi"\n```\nThe --max-turns flag ends a run after the given number of agent turns [1].'),
    ]);
    expect(fenceLive.text).toBe(
      'Checking that rule.\n\n```bash\nclaude -p "hi"\n```\nThe --max-turns flag ends a run after the given number of agent turns [1].'
    );
    const fenceShown = openedAt(fenceLive.text, fenceLive.citations);
    expect(fenceShown).toHaveLength(1);
    expect(fenceShown[0].index).toBe(1);
    expect(fenceShown[0].excerpt?.startsWith(TURNS)).toBe(true);

    const fenceReload = await lesson.load();
    expect(openedAt(savedReply(fenceReload.messages), fenceReload.citations)).toEqual(fenceShown);
  });

  it('leaves marks alone when the passage text is not known', async () => {
    const lesson = await openLesson();
    const live = await lesson.ask('Tell me more.', [reply('Bananas ripen quickly in warm kitchens [2].')]);
    expect(live.text).toBe('Bananas ripen quickly in warm kitchens [2].');
    expect(openedAt(live.text, live.citations)).toEqual([{ index: 2, excerpt: undefined }]);
    const rows = await dbQuery('SELECT 1 FROM citation_mark_excerpts WHERE session_id = $1', [lesson.sessionId]);
    expect(rows.rows).toHaveLength(0);
  });

  it.each([
    ['named none', undefined, []],
    ['named one that does not exist', [77], []],
    ['named a real one', [2], [2]],
  ])('shows the sources of a Quick check only when the Tutor %s', async (_name, citationIndices, expected) => {
    const lesson = await openLesson();
    const live = await lesson.ask(
      'Show me another way',
      [
        toolCall('open_concept_check', {
          surfaceId: 'cc_marks',
          checkId: 'chk_marks',
          checkKind: 'single_choice',
          prompt: 'Which hook runs before a tool?',
          options: [
            { id: 'A', label: 'PreToolUse' },
            { id: 'B', label: 'PostToolUse' },
          ],
          answerKey: 'A',
          rationale: 'PreToolUse runs before the tool does.',
          perOptionRationales: {
            A: 'PreToolUse fires before the tool runs so it can deny or modify the call.',
            B: 'PostToolUse fires only after the tool has already finished executing.',
          },
          ...(citationIndices ? { citationIndices } : {}),
        }),
        reply('Try this short question.'),
      ],
      { showAnotherWay: true }
    );
    const surface = live.events.find((e) => e.type === 'data-a2ui')!.data as { surfaceId: string; revision: number };
    const res = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: lesson.headers,
        body: JSON.stringify({
          sessionId: lesson.sessionId,
          surfaceId: surface.surfaceId,
          submissionId: `sub_marks_${learner}`,
          expectedRevision: surface.revision,
          fn: 'checkConceptAnswer',
          args: { checkId: 'chk_marks', selectedOptionIds: ['A'] },
        }),
      })
    );
    const body = JSON.stringify(await res.json());
    expect(res.status, body).toBe(200);
    expect(JSON.parse(/"citationIndices":(\[[^\]]*\])/.exec(body)![1])).toEqual(expected);
  });
});
