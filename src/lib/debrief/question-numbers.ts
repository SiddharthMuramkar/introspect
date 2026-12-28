/** Which question of the submitted test a message is about. Positions count from 0, numbers from 1. */

const ONES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const TEENS = [
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
  'seventeen',
  'eighteen',
  'nineteen',
];
const TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

const NUMBER_BY_WORD = new Map<string, number>([
  ...ONES.map((w, i): [string, number] => [w, i + 1]),
  ...TEENS.map((w, i): [string, number] => [w, i + 10]),
  ...TENS.flatMap((ten, i): Array<[string, number]> => [
    [ten, (i + 2) * 10],
    ...ONES.map((one, j): [string, number] => [`${ten}-${one}`, (i + 2) * 10 + j + 1]),
  ]),
]);
// The longest word first, so that "forty-four" is not read as "forty".
const WORDS = [...NUMBER_BY_WORD.keys()].sort((a, b) => b.length - a.length).join('|');
const NUMBER = String.raw`(?:\d{1,3}(?![\d%]|\.\d|(?:st|nd|rd|th)\b)|(?:${WORDS})\b)`;
const LINK = String.raw`\s*(?:,\s*(?:and|or)?|and|or|&|vs\.?|with|to)\s*`;
const LEAD = String.raw`(?:\bquestions?\s*(?:number\s*|no\.?\s*)?#?|\bq\.?\s?#?|\bnumber\s+|(?<![\w&])#)`;
/** A lead word, one number, and the numbers listed after it. */
const NAMED_RE = new RegExp(`${LEAD}\\s*(${NUMBER}(?:${LINK}(?:${LEAD}\\s*)?${NUMBER})*)`, 'gi');
const ORDINAL_RE = /\b(\d{1,3})(?:st|nd|rd|th)\s+question\b/gi;
const BARE_RE = /^\s*(?:(?:and|what about|how about|why|explain|show me|open|go to)\s+)?(\d{1,3})\s*[?.!]*\s*$/i;
const OTHER_PLACE_BEFORE_RE = /\b(?:practice|quiz|check|lesson|sample|example)\s*$/i;
const OTHER_PLACE_AFTER_RE = /^\s*(?:of|in|from)\s+(?:the\s+|my\s+|this\s+)?(?:lesson|quiz|practice)\b/i;

interface Mention {
  number: number;
  index: number;
}

function findMentions(text: string, totalItems: number): Mention[] {
  const mentions: Mention[] = [];
  const add = (raw: string, index: number) => {
    const number = NUMBER_BY_WORD.get(raw.toLowerCase().replace(/\s+/g, '-')) ?? Number(raw);
    if (Number.isInteger(number) && number >= 1 && number <= totalItems) {
      mentions.push({ number, index });
    }
  };
  for (const match of text.matchAll(NAMED_RE)) {
    const end = match.index + match[0].length;
    if (OTHER_PLACE_BEFORE_RE.test(text.slice(0, match.index))) continue;
    if (OTHER_PLACE_AFTER_RE.test(text.slice(end))) continue;
    for (const one of match[1].matchAll(new RegExp(NUMBER, 'gi'))) add(one[0], match.index);
  }
  for (const match of text.matchAll(ORDINAL_RE)) add(match[1], match.index);
  return mentions.sort((a, b) => a.index - b.index);
}

/** The questions a Learner's message names, in order and without repeats. */
export function namedQuestionNumbers(text: string, totalItems: number): number[] {
  const bare = BARE_RE.exec(text);
  const numbers = bare
    ? [Number(bare[1])].filter((n) => n >= 1 && n <= totalItems)
    : findMentions(text, totalItems).map((m) => m.number);
  return [...new Set(numbers)];
}

const COMPARED_RE =
  /\b(?:as|like|unlike|than|earlier|before|similar to|compared (?:with|to)|same \w+(?: \w+)? (?:as|in)|back (?:to|in))\s+(?:in\s+|with\s+|on\s+|for\s+)?(?:your\s+|the\s+)?$/i;
const OFFER_RE = /^(?:ready|want|shall we|should we|would you|do you want|next up|next:|when you)/i;
const MOVE_RE =
  /\b(?:mov(?:e|ing)|turn(?:ing)?|switch(?:ing)?|start(?:ing)?|go(?:ing)?|jump(?:ing)?|on)\s+(?:\w+\s+){0,2}?(?:to|with|at|on|into)\s+$|\b(?:look at|take|open|on to|onto|here is|here's|this is|now)\s+$/i;

/**
 * The position of the one question a reply is about, or null when it is about several or none. A
 * question that is only compared with, or offered as the next one, does not count.
 */
export function questionTheReplyIsAbout(
  reply: string,
  totalItems: number,
  currentPosition: number | null
): number | null {
  const about = new Set<number>();
  let movedTo: number | null = null;
  for (const sentence of reply.split(/(?<=[.!?])\s+|\n+/)) {
    if (OFFER_RE.test(sentence.trim())) continue;
    const mentions = findMentions(sentence, totalItems);
    for (const { number, index } of mentions) {
      const before = sentence.slice(0, index);
      if (COMPARED_RE.test(before)) continue;
      about.add(number - 1);
      if (mentions.length === 1 && MOVE_RE.test(before)) movedTo = number - 1;
    }
  }
  if (movedTo !== null) return movedTo;
  if (about.size === 1) return [...about][0];
  return currentPosition !== null && about.has(currentPosition) ? currentPosition : null;
}

const NEXT_RE =
  /^(?:(?:ok(?:ay)?|yes|sure|great|good|thanks|thank you|got it|alright|right|cool|and)[,.!]?\s+)*(?:(?:let'?s|can we|could we|please)\s+)?(?:(?:go|move|jump|skip)\s+(?:on\s+)?(?:to\s+)?)?(?:the\s+|my\s+)?(?:next(?:\s+(?:one|question|miss|mistake|missed question))?|move on|on)(?:\s*,?\s*please)?\s*[.!?]*$/i;
const YES_RE =
  /^(?:yes|yeah|yep|yup|ok(?:ay)?|sure|ready|go(?: ahead| on)?|let'?s go|i'?m ready|continue|please do)(?:[\s,]+(?:please|i'?m ready|let'?s go|go ahead|sure|ready))*\s*[.!]*$/i;
const NEXT_OFFER_RE =
  /\b(?:next|another|move on|other|last|remaining)\b[^.?!]*\b(?:miss(?:es)?|mistakes?|questions?|one)\b[^.?!]*\?\s*$|\bready for question\b[^.?!]*\?\s*$|\bmove on\?\s*$/i;

export interface DebriefConversationLine {
  role: 'user' | 'assistant';
  text: string;
}

/**
 * The position of the question a Learner's message means: one it names, the next missed one when
 * they ask to go on, the one on the card, or the one the conversation is about. Null when there is
 * none yet. `missedPositions` is in the order the Tutor should take them.
 */
export function resolveDebriefQuestion(params: {
  learnerText: string;
  cardPosition: number | null;
  totalItems: number;
  missedPositions: readonly number[];
  /** Earlier messages, oldest first, without this one. */
  messages: readonly DebriefConversationLine[];
}): number | null {
  const { cardPosition, totalItems, messages } = params;
  const learnerText = params.learnerText.trim();

  const named = namedQuestionNumbers(learnerText, totalItems).map((n) => n - 1);
  if (named.length > 0) {
    return cardPosition !== null && named.includes(cardPosition) ? cardPosition : named[0];
  }

  let current: number | null = null;
  const discussed = new Set<number>(cardPosition === null ? [] : [cardPosition]);
  for (const line of messages) {
    if (line.role === 'user') {
      const asked = namedQuestionNumbers(line.text, totalItems);
      if (asked.length > 0) current = asked[0] - 1;
    } else {
      current = questionTheReplyIsAbout(line.text, totalItems, current) ?? current;
    }
    if (current !== null) discussed.add(current);
  }

  const lastReply = messages.findLast((line) => line.role === 'assistant')?.text.trim() ?? '';
  const wantsNext =
    NEXT_RE.test(learnerText) || (YES_RE.test(learnerText) && NEXT_OFFER_RE.test(lastReply));
  if (wantsNext) {
    const next = params.missedPositions.find((p) => !discussed.has(p));
    if (next !== undefined) return next;
  }
  return cardPosition ?? current;
}
