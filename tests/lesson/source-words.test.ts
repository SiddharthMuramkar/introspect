import { describe, expect, it } from 'vitest';
import { findFactExcerpt, passageSentences, SOURCE_CARD_MAX_CHARS } from '@/lib/lesson/fact-excerpt';
import { contentWords, haveWordInCommon, markKey, splitSentences } from '@/lib/lesson/source-words';

const share = (a: string, b: string) => haveWordInCommon(contentWords(a), contentWords(b));

// Sentences of real Tutor replies with the passage their mark pointed to.
const HAND_OFF_PASSAGE =
  'Compiling structured handoff summaries (customer ID, root cause, refund amount, recommended action) when escalating to human agents who lack access to the conversation transcript';
const CONTEXT_PASSAGE =
  'Providing context or motivation behind your instructions, such as explaining to Claude why such behavior is important, can give Claude more information about your goals and help it deliver more targeted responses. Claude can generalize from the explanation.';
const BATCH_PASSAGE =
  'Batch processing is available on every model. Managed Agents: Not available. Messages API: Available, all models.';
const HALLUCINATION_PASSAGE =
  'Allow Claude to say “I don’t know”: Explicitly give Claude permission to admit uncertainty. This technique can drastically reduce false information.';

describe('words of a sentence and its passage', () => {
  it.each([
    ['The packet is the only thing they\'ll have: who and what, the exact policy rule that stopped the agent, the figures in dispute, and a recommended next action.', HAND_OFF_PASSAGE],
    ['When several records match, list the concrete options and ask one targeted question.', 'Instructing the agent to ask for additional identifiers when tool results return multiple matches'],
    ['The batch itself can take up to 24 hours.', 'Batches expire if processing does not complete within 24 hours.'],
    ['It waits for tools that stopped.', 'The `stop_reason` tells you why the model stops.'],
    ['Set allowedTools for it.', 'The allowed tools of a subagent.'],
    ['Pass --bare there.', 'Use the bare flag.'],
  ])('fit: %s', (sentence, passage) => expect(share(sentence, passage)).toBe(true));

  it.each([
    ['What it catches is how modules agree with each other—renamed fields, changed signatures.', CONTEXT_PASSAGE],
    ["That's also why a handful is enough: you're steering the close calls, not teaching from scratch.", CONTEXT_PASSAGE],
    ['Each line reports its own `result.type` (`succeeded`, `errored`, `canceled`, or `expired`), and a failing request never stops the rest.', BATCH_PASSAGE],
    ['Few-shot examples work by demonstration rather than by rule wording, so a negative case calibrates when to hold back.', HALLUCINATION_PASSAGE],
    ['Claude can do that for you.', 'What Claude can do is up to you and Anthropic.'],
  ])('do not fit: %s', (sentence, passage) => expect(share(sentence, passage)).toBe(false));

  it('splits sentences at full stops, not at abbreviations, versions or list numbers', () => {
    expect(splitSentences('Use v2.1 e.g. in `.env`. It works! "Really?" Yes')).toEqual([
      'Use v2.1 e.g. in `.env`.',
      'It works!',
      '"Really?"',
      'Yes',
    ]);
    expect(splitSentences('1. First thing')).toEqual(['1. First thing']);
  });

  it('names a mark by the words before it, whatever the markdown around them', () => {
    const page = 'Two rules\nExit code 2 **blocks** the `call`';
    expect(markKey(`## Two rules\n\n1. Exit code 2 blocks the call`)).toBe(markKey(page));
    expect(markKey('Exit code 2 [1] blocks')).toBe(markKey('Exit code 2 blocks'));
    expect(markKey('```json\n{"a": 1}\n```\nDone')).toBe(markKey('{"a": 1}\nDone'));
    expect(markKey('It blocks')).not.toBe(markKey('It waits'));
  });
});

describe('where the source card starts', () => {
  const passage = [
    '[Claude Code — Hooks > Exit codes]',
    '',
    '### Exit codes',
    '',
    `${'A hook is a shell command that runs at a fixed point of the loop. '.repeat(7)}`.trim(),
    '',
    '* `0`: the call goes on',
    '* `2`: blocks the tool call and sends **stderr** to [Claude](https://code.claude.com/docs/en/hooks)',
    '',
    '```json',
    '{ "blocks": "tool call stderr 2" }',
    '```',
    '',
    '| Event | Can it block? |',
    '| --- | --- |',
    '| PreToolUse | Yes. It stops the call |',
    '| PostToolUse | No, the tool already ran |',
  ].join('\n');
  const shownText = 'A hook is a shell command that runs at a fixed point of the loop.';
  const find = (claim: string, text = passage) => findFactExcerpt({ claim, shownText, parts: [{ text }] });

  it('starts at the sentence with the fact, as plain text', () => {
    expect(find('Exit code 2 blocks the call and passes stderr on')).toMatch(
      /^2: blocks the tool call and sends stderr to Claude • PreToolUse · Yes\. It stops the call/
    );
    expect(find('PostToolUse can not block, the tool ran before')).toBe('PostToolUse · No, the tool already ran');
  });

  it('changes nothing when the card already shows the fact or nothing matches', () => {
    expect(find('A hook is a shell command')).toBeNull();
    expect(find('Pandas eat bamboo')).toBeNull();
    expect(find('It is the one')).toBeNull();
  });

  it('keeps to the length of the card and ends at a whole word', () => {
    const long = `${passage}\n\nThe timeout is sixty seconds. ${'Every other limit stays exactly the same for commands. '.repeat(12)}`;
    const excerpt = find('The timeout is sixty seconds', long)!;
    expect(excerpt.startsWith('The timeout is sixty seconds. Every')).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(SOURCE_CARD_MAX_CHARS);
    expect(excerpt).toMatch(/(?:commands\.|\w…)$/);
    const oneSentence = find('zebra', `Zebra ${'word '.repeat(200)}`)!;
    expect(oneSentence.length).toBeLessThanOrEqual(SOURCE_CARD_MAX_CHARS);
    expect(oneSentence).toMatch(/^Zebra .*word…$/);
  });

  it('looks in every part of the section and never starts in the middle of a sentence', () => {
    const parts = [
      { text: '[A > B]\n\nFirst part. A cut sentence about the zebra' },
      { text: '[A > B]\n\nand the giraffe. The lion sleeps at noon.' },
    ];
    expect(passageSentences(parts)).toEqual([
      'First part.',
      'A cut sentence about the zebra and the giraffe.',
      'The lion sleeps at noon.',
    ]);
    expect(findFactExcerpt({ claim: 'giraffe', shownText: '', parts })).toMatch(/^A cut sentence/);
    expect(findFactExcerpt({ claim: 'giraffe', shownText: '', parts: [parts[1]] })).toBeNull();
  });

  it("reads the exam guide's bullets", () => {
    const guide =
      '[Exam Guide > Task Statement 1.2]\n\nKnowledge of:\n•\nHub-and-spoke architecture where a coordinator\nmanages all communication\nExam guide\n\n•\nHow subagents operate with isolated context\nSkills in:\n•\nRouting work';
    expect(passageSentences([{ text: guide }])).toEqual([
      'Hub-and-spoke architecture where a coordinator manages all communication',
      'How subagents operate with isolated context',
      'Routing work',
    ]);
  });
});
