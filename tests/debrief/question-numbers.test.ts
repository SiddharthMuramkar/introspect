import { describe, expect, it } from 'vitest';
import {
  namedQuestionNumbers,
  questionTheReplyIsAbout,
  resolveDebriefQuestion,
} from '@/lib/debrief/question-numbers';

describe('Numbers that mean a question of this attempt (#159)', () => {
  it.each([
    ['Q44', [44]],
    ['why was q44 right?', [44]],
    ['Explain question 44 please', [44]],
    ['Question #7', [7]],
    ['#12?', [12]],
    ['number 12', [12]],
    ['the 44th question', [44]],
    ['question forty-four', [44]],
    ['question five', [5]],
    ['44', [44]],
    ['what about 9?', [9]],
    ['compare questions 2 and 5', [2, 5]],
    ['Q2, Q5 and Q9', [2, 5, 9]],
  ])('reads %s', (text, numbers) => {
    expect(namedQuestionNumbers(text, 60)).toEqual(numbers);
  });

  it.each([
    'I got 44 right',
    'What does exam objective 1.5 say?',
    'question 1.5',
    'Question 61',
    'question 0',
    'Why is a 500 dollar limit a problem?',
    'I have 3 questions',
    'Scenario 3',
    'practice question 2',
    'question 2 of the Lesson Quiz',
  ])('finds no question in "%s"', (text) => {
    expect(namedQuestionNumbers(text, 60)).toEqual([]);
  });
});

describe('The question a message means (#159)', () => {
  const base = {
    totalItems: 60,
    missedPositions: [4, 11, 30],
    cardPosition: null as number | null,
    messages: [] as Array<{ role: 'user' | 'assistant'; text: string }>,
  };

  it('takes the named question before the one on the card', () => {
    expect(resolveDebriefQuestion({ ...base, cardPosition: 4, learnerText: 'Q44?' })).toBe(43);
  });

  it('takes the card when no number is named', () => {
    expect(resolveDebriefQuestion({ ...base, cardPosition: 4, learnerText: 'Why not B?' })).toBe(4);
  });

  it('keeps the card when it is one of several named questions', () => {
    expect(
      resolveDebriefQuestion({ ...base, cardPosition: 4, learnerText: 'Compare Q2 and Q5' })
    ).toBe(4);
  });

  it('moves to the next missed question that was not discussed yet', () => {
    const messages = [
      { role: 'user' as const, text: 'Where should we start?' },
      { role: 'assistant' as const, text: "Let's start with question 5 (2 left after this)." },
    ];
    expect(
      resolveDebriefQuestion({ ...base, cardPosition: 4, messages, learnerText: 'next' })
    ).toBe(11);
    expect(
      resolveDebriefQuestion({
        ...base,
        cardPosition: 4,
        messages: [
          ...messages,
          { role: 'user', text: 'I see' },
          { role: 'assistant', text: 'Right. Ready for your next miss?' },
        ],
        learnerText: 'yes',
      })
    ).toBe(11);
  });

  it('does not move on a yes that answers something else', () => {
    const messages = [{ role: 'assistant' as const, text: 'Do you want an extra practice check?' }];
    expect(
      resolveDebriefQuestion({ ...base, cardPosition: 4, messages, learnerText: 'yes' })
    ).toBe(4);
  });

  it('follows the conversation when no card is open', () => {
    const messages = [
      { role: 'assistant' as const, text: "Let's look at question 12. Why did you pick B?" },
      { role: 'user' as const, text: 'It looked right' },
      { role: 'assistant' as const, text: 'B runs too late.' },
    ];
    expect(resolveDebriefQuestion({ ...base, messages, learnerText: 'Why too late?' })).toBe(11);
    expect(resolveDebriefQuestion({ ...base, learnerText: 'Where should we start?' })).toBeNull();
  });
});

describe('The question a reply is about (#159)', () => {
  it.each([
    ['Moving to question 12, your last miss (0 left after this).', 5, 12],
    ['You picked B. In question 12 the order matters.', 5, 12],
    ['Good. This is the same trap as in question 3: B runs too late.', 5, null],
    ['That is it. Ready for question 12?', 5, null],
    ['Questions 2 and 9 share the same cause.', 5, null],
    ['Question 5 asks about hooks.', 5, null],
    ['You scored 70%.', 5, null],
    ["Question 5 is done. Let's look at question 12. Why did you pick B?", 5, 12],
  ])('%s', (text, current, expected) => {
    const moved = questionTheReplyIsAbout(text, 60, current - 1);
    expect(moved === null || moved === current - 1 ? null : moved + 1).toBe(expected);
  });
});
