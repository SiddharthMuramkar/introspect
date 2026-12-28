import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import {
  createInMemoryPineconeAdapter,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { TUTOR_TEST_ORIGIN, createTutorLearner } from '../helpers/tutor-turns';
import {
  loadReleaseAnswerKeys,
  seedFullMockExamCourseRelease,
  type ItemKeyMeta,
} from '../mocks/mock-fixture';

const RELEASE = 'rel-t159-debrief';
const NAMESPACE = 'ns-t159-debrief';

function questionBlock(context: string): string {
  const start = context.indexOf('question_on_screen');
  if (start < 0) return '';
  const end = context.indexOf('surface_projections:', start);
  return context.slice(start, end < 0 ? undefined : end);
}

describe('The Tutor and the focused card in "Go over your mistakes" (#159)', () => {
  let db: IsolatedTestDatabase;
  let keys: Map<string, ItemKeyMeta>;
  /** Item id and option ids by question number, in the form's order. */
  let items: Array<{ itemId: string; right: string; wrong: string }>;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t159_debrief');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = TUTOR_TEST_ORIGIN;
    await runMigrations({ connectionString: db.connectionString });
    await seedFullMockExamCourseRelease({
      connectionString: db.connectionString,
      releaseId: RELEASE,
      namespace: NAMESPACE,
      activate: true,
    });
    keys = await loadReleaseAnswerKeys(db.connectionString, RELEASE);
    const rows = await dbQuery<{ item_id: string; option_id: string }>(
      `SELECT fi.item_id, io.option_id
         FROM form_items fi
         JOIN item_options io
           ON io.content_release_id = fi.content_release_id AND io.item_id = fi.item_id
        WHERE fi.content_release_id = $1 AND fi.form_id = 'mock-exam-1' AND io.display_order IN (1, 2)
        ORDER BY fi.display_order, io.display_order`,
      [RELEASE]
    );
    items = [];
    for (let i = 0; i < rows.rows.length; i += 2) {
      const right = keys.get(rows.rows[i].item_id)!.correctOptionId;
      const other = rows.rows.slice(i, i + 2).find((r) => r.option_id !== right)!;
      items.push({ itemId: rows.rows[i].item_id, right, wrong: other.option_id });
    }
  }, 120_000);

  beforeEach(() => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: NAMESPACE }));
  });
  afterEach(() => resetAllTestAdapters());
  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    Object.assign(process.env, prevEnv);
    await db.drop();
  });

  /** Questions 1-20 wrong, 21-55 right, the last five blank. */
  async function mockExamDebrief(name: string) {
    const learner = createTutorLearner(name);
    const picks: Record<number, string> = {};
    for (let i = 0; i < 55; i += 1) picks[i] = i < 20 ? items[i].wrong : items[i].right;
    const attemptId = await learner.takeTest('mock-exam-1', picks);
    const debrief = await learner.openDebrief(attemptId);
    return { learner, debrief, sessionId: debrief.session.id };
  }

  it('answers about a question of this attempt by its number, also one answered right', async () => {
    const { learner, sessionId } = await mockExamDebrief('t159_numbers');
    const asked: Array<[string, number, string]> = [
      ['Q44', 44, 'the Learner got it right'],
      ['What about question 3?', 3, 'the Learner got it wrong'],
      ['question 58 please', 58, 'left blank'],
      ['Explain question seventeen', 17, 'the Learner got it wrong'],
      ['And the 21st question?', 21, 'the Learner got it right'],
    ];
    for (const [text, number, result] of asked) {
      const turn = await learner.ask(sessionId, text, [{ text: 'Here is why.' }], {
        focusItemPosition: 7,
      });
      const block = questionBlock(turn.context);
      expect(block).toContain(`question ${number} of the submitted test — ANSWERED, ${result}`);
      const { rows } = await dbQuery<{ stem_markdown: string }>(
        `SELECT stem_markdown FROM items WHERE content_release_id = $1 AND item_id = $2`,
        [RELEASE, items[number - 1].itemId]
      );
      expect(block).toContain(rows[0].stem_markdown);
      const pickLine = block.split('\n').find((l) => l.includes("the Learner's pick"));
      expect(Boolean(pickLine)).toBe(result !== 'left blank');
      if (result === 'the Learner got it right') expect(pickLine).toContain('right answer');
      if (result === 'the Learner got it wrong') expect(pickLine).not.toContain('right answer');
    }
  }, 60_000);

  it('means the question on the card when no number is named', async () => {
    const { learner, sessionId } = await mockExamDebrief('t159_card');
    for (const text of ['Why is my answer wrong?', 'And why not the third option?']) {
      const turn = await learner.ask(sessionId, text, [{ text: 'It runs too late.' }], {
        focusItemPosition: 7,
      });
      expect(questionBlock(turn.context)).toContain('question 8 of the submitted test');
    }
  });

  it('gives every question a message names', async () => {
    const { learner, sessionId } = await mockExamDebrief('t159_several');
    const { context } = await learner.ask(sessionId, 'Compare questions 8 and 30', undefined, {
      focusItemPosition: 7,
    });
    expect(context).toContain('question_on_screen: question 8 of the submitted test');
    expect(context).toContain('also_on_screen: question 30 of the submitted test');
  });

  const cardMoves = (turn: { chunks: Array<Record<string, unknown>> }) =>
    turn.chunks.filter((c) => c.type === 'data-question-focus').map((c) => c.data);

  it('moves the card to a question the Learner names, before the first word', async () => {
    const { learner, debrief, sessionId } = await mockExamDebrief('t159_move_named');
    const turn = await learner.ask(sessionId, 'Q44', [{ text: 'You got this one right.' }], {
      focusItemPosition: 7,
    });
    expect(cardMoves(turn)).toEqual([{ from: 7, to: 43 }]);
    const types = turn.chunks.map((c) => c.type);
    expect(types.indexOf('data-question-focus')).toBeLessThan(types.indexOf('text-delta'));

    // Saved with the reply, for a page that was reloaded meanwhile.
    const reloaded = await learner.reloadDebrief(sessionId, 43);
    expect(reloaded.focusedItem?.questionNumber).toBe(44);
    expect(reloaded.messages.at(-1)?.parts).toContainEqual({
      type: 'data-question-focus',
      data: { from: 7, to: 43 },
    });
    expect(debrief.focusedItem).toBeNull();
  });

  it('moves the card when the Tutor moves to another mistake', async () => {
    const { learner, sessionId } = await mockExamDebrief('t159_move_tutor');
    const turn = await learner.ask(
      sessionId,
      'I understand now',
      [{ text: ['Good. Moving to ques', 'tion 9 (18 left after this). Why did you pick B?'] }],
      { focusItemPosition: 7 }
    );
    expect(cardMoves(turn)).toEqual([{ from: 7, to: 8 }]);
  });

  it('leaves the card for a reply that is not about one question', async () => {
    const { learner, sessionId } = await mockExamDebrief('t159_stay');
    for (const reply of [
      'You scored 58%.',
      'Questions 3 and 9 share the same cause.',
      'It runs too late. Ready for question 9?',
    ]) {
      const turn = await learner.ask(sessionId, 'What was my score?', [{ text: reply }], {
        focusItemPosition: 7,
      });
      expect(cardMoves(turn)).toEqual([]);
    }
  });

  it('opens no card when none is on screen', async () => {
    const { learner, sessionId } = await mockExamDebrief('t159_no_card');
    const turn = await learner.ask(sessionId, 'Q44', [{ text: "Let's look at question 44." }]);
    expect(cardMoves(turn)).toEqual([]);
    expect(questionBlock(turn.context)).toContain('question 44 of the submitted test');
  });

  it('keeps practice and search when a long exam leaves no room for the loaders', async () => {
    const toolsWith = async (words: number) => {
      await dbQuery(
        `UPDATE items SET stem_markdown = split_part(stem_markdown, ' LONG', 1) || ' LONG' || repeat(' word', $2)
          WHERE content_release_id = $1 AND item_id = ANY($3)`,
        [RELEASE, words, items.slice(0, 20).map((i) => i.itemId)]
      );
      const { learner, sessionId } = await mockExamDebrief(`t159_long_${words}`);
      const turn = await learner.ask(sessionId, 'Give me a practice question', undefined, {
        focusItemPosition: 7,
      });
      const [first] = JSON.parse(turn.sentToModel) as Array<{
        tools?: Array<{ function: { name: string } }>;
      }>;
      return (first.tools ?? []).map((t) => t.function.name);
    };
    let words = 0;
    let tools = await toolsWith(words);
    expect(tools).toContain('load_attempt_item');
    while (tools.includes('load_attempt_item')) tools = await toolsWith((words += 100));
    expect(tools).toEqual(expect.arrayContaining(['open_concept_check', 'search_docs']));
  }, 60_000);

  it('keeps open_concept_check available on a 60-Q Mock Exam Debrief with 16 preloaded citations', async () => {
    const chunks = Array.from({ length: 16 }, (_, i) => ({
      id: `t159_cite_chk_${i + 1}`,
      score: 0.9,
      chunkText:
        `Official documentation guidance for topic ${i + 1} explaining hooks, permissions, tool definitions, structured outputs, and batch processing rules in detail. `.repeat(
          10
        ),
      headingPath: `Section ${i + 1} > Subsection ${i + 1}`,
      sectionKey: `agent-sdk/doc-${i + 1}#section-${i + 1}`,
      docSlug: `agent-sdk/doc-${i + 1}`,
      sourcePortal: 'claude-code',
      examDomains: ['d1'],
      taskStatements: ['1.1'],
      productArea: 'agent-sdk',
      scopeStatus: 'in_scope',
      symbols: [],
      citationUrl: `https://code.claude.com/docs/en/agent-sdk/doc-${i + 1}#section-${i + 1}`,
      docTitle: `Official Claude Documentation Part ${i + 1}`,
      docVersion: 'v2.0',
      chunkIndex: 0,
      chunkCount: 1,
    }));
    setPineconeAdapter({
      fetchCoreLessonSources: async () => ({
        chunks,
        resolvedNamespace: NAMESPACE,
        degraded: false,
        pineconeMs: 5,
      }),
      searchDocs: async () => ({
        chunks: chunks.slice(0, 4),
        resolvedNamespace: NAMESPACE,
        degraded: false,
        unscopedRetryUsed: false,
        pineconeMs: 5,
        rerankMs: 0,
        rerankFallbackReason: null,
        neighborExpansionCount: 0,
        mode: 'rrf2',
      }),
    });

    const { learner, sessionId } = await mockExamDebrief('t159_16_cites');
    const turn1 = await learner.ask(
      sessionId,
      'Give me an extra practice question about this.',
      [{ text: 'What made you pick that option?' }],
      { focusItemPosition: 7 }
    );
    const [first1] = JSON.parse(turn1.sentToModel) as Array<{
      tools?: Array<{ function: { name: string } }>;
    }>;
    const tools1 = (first1.tools ?? []).map((t) => t.function.name);
    expect(tools1).toContain('open_concept_check');

    const turn2 = await learner.ask(
      sessionId,
      'I am not sure. Please give me the practice question now.',
      [{ text: 'Here is one to try.' }],
      { focusItemPosition: 7 }
    );
    const [first2] = JSON.parse(turn2.sentToModel) as Array<{
      tools?: Array<{ function: { name: string } }>;
    }>;
    const tools2 = (first2.tools ?? []).map((t) => t.function.name);
    expect(tools2).toContain('open_concept_check');
  }, 60_000);

  it('resolves extra_practice while open, alongside named Q44, and immediately after answering', async () => {
    const { learner, sessionId } = await mockExamDebrief('t159_extra_practice_lifecycle');
    const SECRET_RATIONALE = 'Only deterministic PreToolUse code blocks Friday deploys every time.';

    // Turn 1: open an extra practice check in Debrief.
    const openTurn = await learner.ask(
      sessionId,
      'Give me a practice question',
      [
        {
          tool: {
            name: 'open_concept_check',
            args: {
              checkKind: 'single_choice',
              prompt: 'A deploy script must never run on Fridays. Where do you put the rule?',
              options: [
                { id: 'opt_right', label: 'In a PreToolUse hook that denies Friday deploys' },
                { id: 'opt_wrong', label: 'In a capitalized reminder in the system prompt' },
              ],
              answerKey: 'opt_right',
              rationale: SECRET_RATIONALE,
            },
          },
        },
        { text: 'Here is a similar case to try.' },
      ],
      { focusItemPosition: 7 }
    );
    const a2ui = openTurn.chunks.find((c) => c.type === 'data-a2ui') as
      | { data: { surfaceId: string } }
      | undefined;
    expect(a2ui?.data.surfaceId).toBeTruthy();
    const practiceSurfaceId = a2ui!.data.surfaceId;

    // Turn 2: follow-up without a question number -> extra_practice is primary and NOT ANSWERED YET.
    const openFollowup = await learner.ask(
      sessionId,
      'Is it A?',
      [{ text: 'Yes, A is right. Think about hooks.' }],
      { focusItemPosition: 7 }
    );
    const openBlock = questionBlock(openFollowup.context);
    expect(openBlock).toContain('question_on_screen: extra practice question — NOT ANSWERED YET');
    expect(openBlock).toContain('deploy script must never run on Fridays');
    expect(openFollowup.sentToModel).not.toContain(SECRET_RATIONALE);
    expect(openFollowup.text).not.toContain('A is right');

    // Turn 3: naming Q44 while extra_practice is still open makes Q44 primary and keeps extra_practice in also_on_screen + protected.
    const namedWhileOpen = await learner.ask(
      sessionId,
      'Wait, what about Q44?',
      [
        {
          text: 'You got question 44 right. Also use a PreToolUse hook that denies Friday deploys.',
        },
      ],
      { focusItemPosition: 7 }
    );
    expect(namedWhileOpen.context).toContain('question_on_screen: question 44 of the submitted test');
    expect(namedWhileOpen.context).toContain(
      'also_on_screen: extra practice question — NOT ANSWERED YET'
    );
    expect(namedWhileOpen.text).toContain('You got question 44 right.');
    expect(namedWhileOpen.text).not.toContain('denies Friday deploys');

    // Turn 4: answer the extra_practice check -> next turn without a number prioritizes extra_practice (isJustAnswered) as ANSWERED with explanation.
    await learner.answerCheck(sessionId, practiceSurfaceId, { selectedOptionId: 'opt_right' });
    const afterAnswer = await learner.ask(
      sessionId,
      'Why does that work?',
      [{ text: 'Because hooks run in code before execution.' }],
      { focusItemPosition: 7 }
    );
    const answeredBlock = questionBlock(afterAnswer.context);
    expect(answeredBlock).toContain('question_on_screen: extra practice question — ANSWERED');
    expect(answeredBlock).not.toContain('NOT ANSWERED YET');
    expect(answeredBlock).toContain(SECRET_RATIONALE);
  }, 60_000);
});
