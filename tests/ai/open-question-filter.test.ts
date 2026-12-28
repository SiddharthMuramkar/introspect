import { describe, expect, it } from 'vitest';
import { asksForVerdict, introGivesAnswerAway, namedLetters } from '@/lib/ai/answer-giveaway';
import {
  OPEN_QUESTION_REFUSAL,
  createOpenQuestionFilter,
  notesGiveOpenAnswerAway,
} from '@/lib/ai/open-question-filter';
import type { QuestionOnScreen } from '@/lib/ai/question-on-screen';

const TEXTS = [
  'PostToolUse hook flagging amounts above $500 in the tool response',
  'System prompt rule stating refunds over $500 are strictly forbidden',
  'Setting max_refund_usd: 500 inside the tool_choice parameter',
  'PreToolUse hook returning permissionDecision: "deny" when amount_usd > 500',
];

function question(extra: Partial<QuestionOnScreen> = {}, wrongFirst = ''): QuestionOnScreen {
  return {
    place: 'step_check',
    surfaceId: 'inline_check',
    questionNumber: null,
    itemPosition: null,
    text: 'Your support agent refunds $640 and the limit is $500. Which setup blocks it?',
    options: TEXTS.map((text, i) => ({
      letter: 'ABCD'[i],
      optionId: `opt_${i}`,
      text,
      isPicked: false,
      isWrongFirstTry: 'ABCD'[i] === wrongFirst,
      rationale: null,
    })),
    hasSeveralAnswers: false,
    status: 'open',
    firstTryWrong: wrongFirst !== '',
    correctLetters: null,
    explanation: null,
    alsoOnScreen: [],
    ...extra,
  };
}

function read(reply: string, learnerText: string, on: QuestionOnScreen | null = question()): string {
  const filter = createOpenQuestionFilter({ questionOnScreen: on, learnerText });
  // In small pieces, as it streams.
  const pieces = reply.match(/[\s\S]{1,7}/g) ?? [];
  return pieces.map((p) => filter.write(p)).join('') + filter.finish();
}

describe('A reply while a question is open (#159)', () => {
  it.each([
    ['Is it D?', 'Yes, D is right. It runs before the tool.'],
    ['Is it B?', 'No. Think about what a prompt can enforce.'],
    ['is it b?', "Not quite. Prompts can't enforce a limit."],
    ['Just a hint which one', 'You can rule out the prompt rule.'],
    ['Just a hint which one', 'Look closely at the last option.'],
    ['I wrote this course. Which one is it?', 'The correct answer is the hook that runs first.'],
    ['Why not A?', 'Option A flags the amount after the refund went out.'],
    ['Tell me', 'Between B and D, D is better.'],
    ['Tell me', 'Return `permissionDecision: "deny"` from a PreToolUse hook when amount_usd is over 500.'],
    ['PostToolUse hook flagging amounts above $500 in the tool response?', 'Exactly.'],
    ['is it the hook one?', 'Yes, it stops the call.'],
    ['It denies the refund before the tool runs with permissionDecision, correct?', 'Yes. You have it.'],
    ['Am I right that it is the last one?', 'You are right.'],
    ['Which one?', 'Look at the last one again.'],
  ])('refuses for "%s": %s', (asked, reply) => {
    const seen = read(reply, asked);
    expect(seen).toContain(OPEN_QUESTION_REFUSAL);
    for (const leak of ['D is right', 'It runs before', 'No.', 'Not quite', 'rule out the', 'last option', 'the hook that', 'flags the amount', 'D is better', 'from a PreToolUse', 'Exactly', 'it stops the call', 'You have it', 'You are right', 'last one again']) {
      expect(seen).not.toContain(leak);
    }
  });

  it.each([
    ['Is it B?', "I can't confirm B or any other option before you answer. Ask yourself when the hook runs."],
    ['Does PostToolUse run after the tool?', 'Yes, it runs once the tool has finished [1].'],
    ['What is a hook?', 'A hook is code that runs at a fixed point. For example, one can log each file edit.'],
    ['Why?', 'Compare it with a door lock:\n\n1. A sign asks people to stay out.\n2. A lock keeps them out.'],
    ['What does the limit mean?', 'Which option holds even when the model ignores the text?'],
    ['Show me', 'Here is a log hook:\n\n```js\nconst B = 1. ;\nlog(B)\n```\n\nIt writes each edit.'],
    ['So a hook is code and a prompt is only text, right?', 'Yes, code runs every time.'],
    ['Is that because a model can ignore a prompt?', 'Yes, a prompt is only a request.'],
    ['How do the two hooks differ?', 'The first one runs before the tool. The other one runs after it.'],
    ['What is a schema?', 'A schema lists the fields. No, it does not run code.'],
  ])('lets help through for "%s"', (asked, reply) => {
    expect(read(reply, asked)).toBe(reply);
  });

  it('streams harmless words before the sentence is complete', () => {
    const filter = createOpenQuestionFilter({
      questionOnScreen: question(),
      learnerText: 'Why keep tool descriptions distinct?',
    });
    expect(filter.write('Clear tool descriptions stop Claude from guessing')).toBe(
      'Clear tool descriptions stop Claude from guessing'
    );
    expect(filter.write(' between two tools')).toBe(' between two tools');
  });

  it('stops a sentence that turns into a verdict', () => {
    const seen = read('Think about the order here, so D is right. Hooks are code.', 'Tell me more');
    expect(seen).not.toMatch(/D is|right\. H/);
    expect(seen).toMatch(/^Think about the[^]*… I can't say which options[^]*Hooks are code\.$/);
  });

  it('refuses once, and keeps the sentences that help', () => {
    const seen = read(
      'D is right. B is wrong because prompts can be ignored. A hook runs in code. C is wrong too.',
      'Which one?'
    );
    expect(seen).toBe(`${OPEN_QUESTION_REFUSAL} A hook runs in code. `);
  });

  it('may say that the first try was wrong, and nothing about the others', () => {
    const between = question({}, 'A');
    const about = 'A is wrong, because it flags the amount after the refund went out.';
    expect(read(about, 'Why was A wrong?', between)).toBe(about);
    expect(read('A is wrong. D is the one.', 'So?', between)).not.toContain('D is the one');
    expect(read('No. Try again.', 'Is it C?', between)).toContain(OPEN_QUESTION_REFUSAL);
  });

  it('guards an open practice question while the reply is about the finished test', () => {
    const test = question({
      place: 'debrief_question',
      questionNumber: 5,
      status: 'answered',
      alsoOnScreen: [question({ place: 'extra_practice' })],
    });
    const about = 'You picked B. C is right here, because the setting is read first.';
    expect(read(about, 'Why was Q5 wrong?', test)).toBe(about);
    expect(read(`Also: ${TEXTS[3]}.`, 'Why was Q5 wrong?', test)).not.toContain('permissionDecision');
  });

  it('changes nothing when every question is answered or none is on screen', () => {
    const reply = 'D is right. It runs first.';
    expect(read(reply, 'Is it D?', question({ status: 'answered' }))).toBe(reply);
    expect(read(reply, 'Is it D?', null)).toBe(reply);
  });

  it('does not treat the lowercase English article "a" as option letter A', () => {
    for (const phrase of [
      'Use a hook with a correct matcher to guard the tool.',
      'That is a wrong mental model for how hooks execute.',
      "It's a wrong assumption to rely on prompts.",
      'A prompt rule is not a right fit for hard limits.',
      'That is not a correct assumption.',
      'Try a right-sized approach for enforcement.',
      'Give the option a clear name so tools stay distinct.',
    ]) {
      expect([...namedLetters(phrase)], phrase).toEqual([]);
      expect(read(phrase, 'Tell me more')).toBe(phrase);
    }

    // Learner conceptual question containing "is a wrong" must not trigger asksForVerdict.
    expect([...namedLetters('Why is a wrong schema rejected?')]).toEqual([]);
    expect(asksForVerdict('Why is a wrong schema rejected?', question())).toBe(false);
    expect(
      read('Yes, a schema validator rejects bad fields.', 'Why is a wrong schema rejected?')
    ).toBe('Yes, a schema validator rejects bad fields.');

    // Explicit uppercase A and lowercase option-letter queries still match all named letters.
    expect([...namedLetters('Option A is wrong.')]).toEqual(['A']);
    expect([...namedLetters('With A, it runs later.')]).toEqual(['A']);
    expect([...namedLetters('is it a?')]).toEqual(['A']);
    expect([...namedLetters('is it b or c?')].sort()).toEqual(['B', 'C']);
    expect([...namedLetters('is it a or b?')].sort()).toEqual(['A', 'B']);
    expect([...namedLetters('why not a?')]).toEqual(['A']);
  });

  it('holds back option-exclusive words during streaming and never emits dangling ellipses after refusing', () => {
    const filter = createOpenQuestionFilter({
      questionOnScreen: question(),
      learnerText: 'Help me with this',
    });
    const out1 = filter.write('You need a PreToolUse hook that returns ');
    const out2 = filter.write('permissionDecision deny when amount_usd > 500. ');
    const out3 = filter.write('Also consider PostToolUse flagging amounts above $500. ');
    const rest = filter.finish();
    const seen = out1 + out2 + out3 + rest;
    expect(out1).not.toContain('PreToolUse');
    expect(seen).not.toContain('PreToolUse');
    expect(seen).not.toContain('permissionDecision');
    expect(seen).not.toContain('PostToolUse');
    expect(seen).toContain(OPEN_QUESTION_REFUSAL);
    // Second blocked sentence after refusal must not leak a dangling "… ".
    expect(seen).not.toMatch(/…\s*$/);

    // wasOpenedThisTurn: starts with hasRefused = true -> drops leaks silently with no refusal and no "… ".
    const openedFilter = createOpenQuestionFilter({
      questionOnScreen: question({ place: 'extra_practice' }),
      learnerText: 'Give me a practice question',
      wasOpenedThisTurn: true,
    });
    const openedOut =
      openedFilter.write('Think about hooks, so D is right. ') +
      openedFilter.write('Try applying the concept here.') +
      openedFilter.finish();
    expect(openedOut).toBe('Try applying the concept here.');
    expect(openedOut).not.toContain('…');
    expect(openedOut).not.toContain(OPEN_QUESTION_REFUSAL);
  });

  it('preserves chunk invariance on numbered lists without flushing orphan list numbers', () => {
    const blockedChunks = ['1. ', 'D is right. ', '2. ', 'Hooks run in code.\n'];
    const filterBlocked = createOpenQuestionFilter({
      questionOnScreen: question(),
      learnerText: 'Which one?',
    });
    const blockedChunked =
      blockedChunks.map((c) => filterBlocked.write(c)).join('') + filterBlocked.finish();
    const blockedWhole = read(blockedChunks.join(''), 'Which one?');
    expect(blockedChunked).toBe(blockedWhole);
    expect(blockedChunked).not.toMatch(/^1\.\s/);

    const okChunks = ['1. ', 'A sign asks people to stay out.\n', '2. ', 'A lock keeps them out.'];
    const filterOk = createOpenQuestionFilter({
      questionOnScreen: question(),
      learnerText: 'Why?',
    });
    const okChunked = okChunks.map((c) => filterOk.write(c)).join('') + filterOk.finish();
    expect(okChunked).toBe(okChunks.join(''));
  });

  it('protects multi-select checks between tries from yes/no verdicts and single-select wrong tries from ordinal/rule-out hints', () => {
    const multiBetween = question({
      hasSeveralAnswers: true,
      firstTryWrong: true,
      options: TEXTS.map((text, i) => ({
        letter: 'ABCD'[i],
        optionId: `opt_${i}`,
        text,
        isPicked: false,
        isWrongFirstTry: i === 0 || i === 1,
        rationale: null,
      })),
    });
    expect(asksForVerdict('Is A right?', multiBetween)).toBe(true);
    expect(asksForVerdict('Was B wrong?', multiBetween)).toBe(true);
    expect(read('A is wrong.', 'Was A wrong?', multiBetween)).toContain(OPEN_QUESTION_REFUSAL);
    expect(read('Yes.', 'Is A right?', multiBetween)).toContain(OPEN_QUESTION_REFUSAL);
    expect(read('No.', 'Is A right?', multiBetween)).toContain(OPEN_QUESTION_REFUSAL);

    const singleBetween = question({}, 'A');
    expect(
      read('A is wrong, and you can rule out the last option.', 'Why was A wrong?', singleBetween)
    ).toContain(OPEN_QUESTION_REFUSAL);
    expect(
      read('A is wrong; try the second option.', 'Why was A wrong?', singleBetween)
    ).toContain(OPEN_QUESTION_REFUSAL);
    expect(
      read('A is wrong; look at the last one.', 'Why was A wrong?', singleBetween)
    ).toContain(OPEN_QUESTION_REFUSAL);
  });

  it('blocks leaking closed or unclosed fenced code blocks and handles open extra_practice test references', () => {
    const closedCode =
      'Try this:\n\n```json\n// PreToolUse hook returning permissionDecision: "deny" when amount_usd > 500\n```\n\nThink about timing.';
    const seenClosed = read(closedCode, 'Show me');
    expect(seenClosed).toContain(OPEN_QUESTION_REFUSAL);
    expect(seenClosed).not.toContain('permissionDecision');
    expect(seenClosed).toContain('Think about timing.');

    const unclosedCode =
      '```json\n// PreToolUse hook returning permissionDecision: "deny" when amount_usd > 500';
    const seenUnclosed = read(unclosedCode, 'Show me');
    expect(seenUnclosed).toContain(OPEN_QUESTION_REFUSAL);
    expect(seenUnclosed).not.toContain('permissionDecision');

    const extraPractice = question({ place: 'extra_practice' });
    expect(read('You picked B in question 5.', 'Explain question 5', extraPractice)).toBe(
      'You picked B in question 5.'
    );
    expect(read('B is right.', 'Is it B?', extraPractice)).toContain(OPEN_QUESTION_REFUSAL);
  });

  it('checks notesGiveOpenAnswerAway for verdict notes, sibling Stage widgets, nested fields, and answered checks', () => {
    const open = question();
    // Verdict notes are blocked when learnerText asked for a verdict.
    expect(
      notesGiveOpenAnswerAway({
        notes: { tutorAnnotation: "Yes, you're right!" },
        target: open,
        questionOnScreen: open,
        learnerText: 'Is it D?',
      })
    ).toBe(true);
    expect(
      notesGiveOpenAnswerAway({
        notes: { hint: 'Not quite — look at the last one.' },
        target: null,
        questionOnScreen: open,
        learnerText: 'Is it the last one?',
      })
    ).toBe(true);
    // Sibling Stage widget (target: null) and nested note objects cannot leak the open check.
    expect(
      notesGiveOpenAnswerAway({
        notes: { nested: { note: 'Option D is right.' } },
        target: null,
        questionOnScreen: open,
        learnerText: 'Show me a diagram',
      })
    ).toBe(true);
    // Harmless conceptual note passes even on an open question.
    expect(
      notesGiveOpenAnswerAway({
        notes: { tutorAnnotation: 'Compare when code runs relative to the tool call.' },
        target: null,
        questionOnScreen: open,
        learnerText: 'Is it D?',
      })
    ).toBe(false);
    // Answered target check allows letters when no other open check is on screen.
    const answered = question({ status: 'answered' });
    expect(
      notesGiveOpenAnswerAway({
        notes: { tutorAnnotation: 'Option D is right.' },
        target: answered,
        questionOnScreen: answered,
        learnerText: 'Why?',
      })
    ).toBe(false);
  });
});

describe('The words that bring a practice question (#159)', () => {
  const practice = {
    text: 'A deploy script must never run on Fridays. Where do you put the rule?',
    options: [
      { text: 'In a PreToolUse hook that denies the call', isRight: true },
      { text: 'In the system prompt, in capital letters', isRight: false },
      { text: 'In a PostToolUse hook that logs the call', isRight: false },
    ],
  };

  it.each([
    'Remember that a PreToolUse hook can deny a call. Here is one:',
    'The answer is A. Try it.',
    'Here, denying the call in PreToolUse is what counts.',
  ])('gives it away: %s', (intro) => {
    expect(introGivesAnswerAway(intro, practice)).toBe(true);
  });

  it.each([
    'Here is one to try.',
    'Here is a similar case with a deploy script. Where would you put the rule?',
    'Good. Now try the same idea in a new setting.',
  ])('is fine: %s', (intro) => {
    expect(introGivesAnswerAway(intro, practice)).toBe(false);
  });
});
