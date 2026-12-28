import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PLAIN_PRACTICE_INTRO, mayBringPractice } from '@/lib/ai/practice-intro';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import {
  createInMemoryPineconeAdapter,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import {
  TUTOR_TEST_ORIGIN,
  createTutorLearner,
  type ScriptedStep,
  type TutorTurnResult,
} from '../helpers/tutor-turns';
import { seedFullMockExamCourseRelease } from '../mocks/mock-fixture';

const NAMESPACE = 'ns-t159-practice';

const practice = (labels = ['Deny the call in a PreToolUse hook', 'Ask in the system prompt']) => ({
  name: 'open_concept_check',
  args: {
    checkKind: 'single_choice',
    prompt: 'A deploy script must never run on Fridays. Where do you put the rule?',
    options: labels.map((label, i) => ({ id: `opt_${i}`, label })),
    answerKey: 'opt_0',
    rationale: 'Only code that runs before the tool can stop it every time.',
  },
});
const LEAK = 'Remember to deny the call in a PreToolUse hook.';

describe('Turns that may bring a practice question (#159)', () => {
  it.each([
    ['Give me a similar practice question for Question 3.', ''],
    ['quiz me', ''],
    ['yes', 'It runs too late. Want to try a quick practice check?'],
    ['Sure, go ahead', 'Would you like another one?'],
  ])('%s', (text, lastReply) => {
    expect(mayBringPractice(text, lastReply)).toBe(true);
  });

  it.each([
    ['Why is B wrong?', 'Want to try a quick practice check?'],
    ['yes', 'Was it the word "always" that made you pick B?'],
    ['next', 'Ready for your next miss?'],
  ])('not: %s', (text, lastReply) => {
    expect(mayBringPractice(text, lastReply)).toBe(false);
  });
});

describe('The introduction of a practice question (#159)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t159_practice');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = TUTOR_TEST_ORIGIN;
    await runMigrations({ connectionString: db.connectionString });
    await seedFullMockExamCourseRelease({
      connectionString: db.connectionString,
      releaseId: 'rel-t159-practice',
      namespace: NAMESPACE,
      activate: true,
    });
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

  async function ask(name: string, text: string, steps: ScriptedStep[]) {
    const learner = createTutorLearner(name);
    const sessionId = (await learner.openDebrief(await learner.takeTest('tt-1-1-end', {}))).session
      .id;
    const turn = await learner.ask(sessionId, text, steps);
    const saved = (await learner.reloadDebrief(sessionId)).messages.at(-1);
    const savedText = (saved?.parts ?? [])
      .map((p) => (p.type === 'text' ? p.text : ''))
      .join('');
    return { turn, savedText };
  }
  const opened = (turn: TutorTurnResult) => turn.chunks.filter((c) => c.type === 'data-a2ui').length;

  it('replaces words that give the answer away, on screen and in what is saved', async () => {
    const { turn, savedText } = await ask('t159_intro_leak', 'Give me a practice question', [
      { text: ['Remember to deny the ca', 'll in a PreToolUse hook.'], tool: practice() },
      { text: 'Denying in a PreToolUse hook is the key here.' },
    ]);
    expect(opened(turn)).toBe(1);
    expect(turn.text).toBe(PLAIN_PRACTICE_INTRO);
    expect(savedText).toBe(PLAIN_PRACTICE_INTRO);
    expect(
      turn.chunks.filter((c) => c.type === 'text-delta').some((c) => /PreToolUse/.test(String(c.delta)))
    ).toBe(false);
  });

  it('keeps an introduction that gives nothing away', async () => {
    const intro = 'Good. Here is the same idea with a deploy script.';
    const { turn, savedText } = await ask('t159_intro_fine', 'Give me a practice question', [
      { text: intro, tool: practice() },
      { text: 'Take your time.' },
    ]);
    expect(turn.text).toBe(`${intro}\n\nTake your time.`);
    expect(savedText).toBe(turn.text);
  });

  it('shows the whole reply when no question was opened', async () => {
    const reply = 'You left it blank. What felt unclear about hooks?';
    const { turn } = await ask('t159_intro_none', 'Can we do some extra practice?', [
      { text: reply },
    ]);
    expect(turn.text).toBe(reply);
  });

  it('asks for another question when text that is on screen already holds its answer', async () => {
    const { turn } = await ask('t159_intro_late', 'I understand now', [
      { text: LEAK, tool: practice() },
      { tool: practice(['Read the exit code of the script', 'Trust the log text']) },
      { text: 'Here is one.' },
    ]);
    expect(turn.text).toContain(LEAK);
    expect(opened(turn)).toBe(1);
    expect(JSON.stringify(turn.chunks.find((c) => c.type === 'data-a2ui'))).toContain('exit code');
  });

  it('does not hold the text of other turns', async () => {
    const { turn } = await ask('t159_intro_stream', 'Why is it wrong?', [
      { text: ['First words. ', 'More words.'] },
    ]);
    const words = turn.chunks.filter((c) => c.type === 'text-delta').map((c) => c.delta);
    expect(words).toEqual(['First words.', ' More words.']);
  });

  it('replaces a leaking Step-2 intro on tool-first practice turns with "Here is one to try."', async () => {
    for (const [name, step2Text] of [
      ['t159_tool_first_leak_words', LEAK],
      ['t159_tool_first_leak_letter', 'The answer is A. Try it.'],
      ['t159_tool_first_leak_ordinal', 'Look closely at the last option.'],
    ] as const) {
      const { turn, savedText } = await ask(name, 'Give me a practice question', [
        { tool: practice() },
        { text: step2Text },
      ]);
      expect(opened(turn), name).toBe(1);
      expect(turn.text, name).toBe(PLAIN_PRACTICE_INTRO);
      expect(savedText, name).toBe(PLAIN_PRACTICE_INTRO);
      expect(turn.text, name).not.toContain('workspace view');
      expect(turn.text, name).not.toContain('…');
    }

    // Tool-first with whitespace-padded answerKey still resolves canonical right option and catches leaks.
    const paddedPractice = practice();
    paddedPractice.args.answerKey = ' opt_0 ';
    const padded = await ask('t159_tool_first_padded_key', 'Give me a practice question', [
      { tool: paddedPractice },
      { text: LEAK },
    ]);
    expect(padded.turn.text).toBe(PLAIN_PRACTICE_INTRO);
    expect(padded.savedText).toBe(PLAIN_PRACTICE_INTRO);

    // Tool-first with safe Step-2 intro preserves the safe intro verbatim.
    const safeIntro = 'Try applying the same timing principle to a deploy script.';
    const safe = await ask('t159_tool_first_safe', 'Give me a practice question', [
      { tool: practice() },
      { text: safeIntro },
    ]);
    expect(safe.turn.text).toBe(safeIntro);
    expect(safe.savedText).toBe(safeIntro);

    // Tool-first with no Step-2 text at all falls back to PLAIN_PRACTICE_INTRO (not generic workspace copy).
    const empty = await ask('t159_tool_first_empty', 'Give me a practice question', [
      { tool: practice() },
      {},
    ]);
    expect(empty.turn.text).toBe(PLAIN_PRACTICE_INTRO);
    expect(empty.savedText).toBe(PLAIN_PRACTICE_INTRO);
  });
});
