/** Finds words that give the answer to a question away before the Learner has answered it. */
import type { QuestionOnScreen } from './question-on-screen';

const COMMON_WORDS = new Set(
  (
    'the and for that this with from into onto than then when what which who how why will would can could ' +
    'should shall may might must not are was were been being has have had does did its their your our you ' +
    'they them there here each every any all some one two only also just more most very about after before ' +
    'over under between while because since but nor yet use using used make makes made get gets let lets put ' +
    'puts own same other such like without within'
  ).split(' ')
);

function stem(word: string): string {
  if (/[^aeiou]ie[sd]$/.test(word)) return word.replace(/ie[sd]$/, 'y');
  return word.length > 5 ? word.replace(/(?:ings?|ed|es|s|e)$/, '') : word.replace(/s$/, '');
}

/** The words of a text that carry its meaning, without endings. */
function meaningfulWords(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  return new Set(
    words.filter((w) => (w.length > 2 || /\d/.test(w)) && !COMMON_WORDS.has(w)).map(stem)
  );
}

/** Code or API identifiers (CamelCase, snake_case, numbers) that immediately point at an option. */
function identifierWords(text: string): Set<string> {
  const words = text.match(/[\p{L}\p{N}_]+/gu) ?? [];
  return new Set(
    words
      .filter(
        (w) => (w.length > 2 || /\d/.test(w)) && (/_/.test(w) || /\d/.test(w) || /[a-z][A-Z]/.test(w))
      )
      .map((w) => stem(w.toLowerCase()))
  );
}

const countIn = (words: ReadonlySet<string>, text: ReadonlySet<string>): number =>
  [...words].filter((w) => text.has(w)).length;

const minus = (words: ReadonlySet<string>, ...others: ReadonlySet<string>[]): Set<string> =>
  new Set([...words].filter((w) => !others.some((o) => o.has(w))));

/** True when a text says closely what one option says, in the same or in other word order. */
export function repeatsOption(
  text: string,
  option: { text: string },
  question: { text: string; options: ReadonlyArray<{ text: string }> }
): boolean {
  const optionWords = meaningfulWords(option.text);
  const said = meaningfulWords(text);
  if (optionWords.size < 3) return false;
  const matched = countIn(optionWords, said);
  if (matched < 3 || matched / optionWords.size < 0.6) return false;
  // Words that the question or another option also holds do not point at this one.
  const shared = question.options
    .filter((o) => o.text !== option.text)
    .map((o) => meaningfulWords(o.text));
  const own = minus(optionWords, meaningfulWords(question.text), ...shared);
  return own.size === 0 || countIn(own, said) / own.size >= 0.5;
}

/** Words that can turn a sentence into a verdict about an option. */
const VERDICT_WORDS = [
  'option', 'choice', 'answer', 'pick', 'right', 'wrong', 'correct', 'incorrect', 'best', 'winning',
  'first', 'second', 'third', 'fourth', 'fifth', 'last', 'top', 'bottom', 'other', 'rule', 'cross',
  'cancel', 'strike', 'eliminat',
];

/**
 * True while the first words of a sentence can be shown, although the rest is not known yet: they
 * name no option, hold no verdict and say little of what an option says.
 */
export function isHarmlessSoFar(start: string, question: OpenQuestion): boolean {
  const words = start.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
  if (words.length < 3 || namedLetters(start).size > 0) return false;
  const last = /[\p{L}\p{N}_]$/u.test(start) ? words.at(-1)! : null;
  // The last word may not be complete: "r" can become "right" and "B" can become "But".
  if (last && (last.length < 3 || VERDICT_WORDS.some((w) => w.startsWith(last)))) return false;
  if (words.some((word) => VERDICT_WORDS.some((w) => word.startsWith(w)))) return false;
  const said = meaningfulWords(start);
  const asked = meaningfulWords(question.text);
  const allOptionWords = question.options.map((o) => meaningfulWords(o.text));
  const allOptionIds = question.options.map((o) => identifierWords(o.text));
  return question.options.every((option, index) => {
    const optionWords = allOptionWords[index];
    const shared = allOptionWords.filter((_, i) => i !== index);
    const own = minus(optionWords, asked, ...shared);
    const ownIds = minus(allOptionIds[index], asked, ...shared);
    if (
      ownIds.size > 0 &&
      (countIn(ownIds, said) > 0 || Boolean(last && [...ownIds].some((w) => w.startsWith(last))))
    ) {
      return false;
    }
    if (own.size > 0 && countIn(own, said) >= Math.min(2, own.size)) {
      return false;
    }
    const matched = countIn(optionWords, said);
    return matched < 3 || matched / optionWords.size < 0.4;
  });
}

/**
 * True when the words that bring a practice question say its right answer. Stricter than for a
 * reply: these words need not name what an option says at all.
 */
export function introGivesAnswerAway(
  intro: string,
  question: { text: string; options: ReadonlyArray<{ text: string; isRight: boolean }> }
): boolean {
  const said = meaningfulWords(intro);
  const asked = meaningfulWords(question.text);
  return question.options.some((option, index) => {
    if (!option.isRight) return namesLetter(intro, index) && VERDICT_RE.test(intro);
    if (namesLetter(intro, index)) return true;
    const wrong = question.options.filter((o) => !o.isRight).map((o) => meaningfulWords(o.text));
    const words = meaningfulWords(option.text);
    const own = minus(words, asked, ...wrong);
    if (own.size > 0 && countIn(own, said) / own.size >= 0.5 && countIn(own, said) >= Math.min(2, own.size)) {
      return true;
    }
    return words.size > 0 && countIn(words, said) / words.size >= 0.6 && minus(words, asked).size > 0;
  });
}

const VERDICT_RE =
  /\b(?:correct|right|wrong|incorrect|best|answer|works?|fails?|true|false|better|worse)\b|\bnot it\b/i;
const LETTER_WORDS = String.raw`(?:options?|choices?|letters?|answers?|picks?|picked|chose|between|not|it['’]?s|is|and|or|than|with|try|go(?:ing)? for)`;

function namesLetter(text: string, index: number): boolean {
  return namedLetters(text).has(String.fromCharCode(65 + index));
}

/** Option letters in a text. "A" also starts many sentences, so it needs a word that makes it one. */
export function namedLetters(text: string): Set<string> {
  const letters = new Set<string>();
  const plain = text.replace(/[*`"“”()]/g, ' ');
  for (const m of plain.matchAll(/(?<![\w.'’-])([B-F])(?![\w'’-]|\.\w)/g)) letters.add(m[1]);
  // Check the matched letter's case strictly so lowercase English article "a" never matches as A.
  const hasUpperA =
    [...plain.matchAll(/\b(?:option|choice|letter)\s+(A)\b/gi)].some((m) => m[1] === 'A') ||
    [
      ...plain.matchAll(
        new RegExp(
          `\\b${LETTER_WORDS}\\s+(A)(?=\\s*(?:[.,:;?!]|$)|\\s+(?:is|was|isn|and|or|would|does|doesn|because|right|wrong|correct))`,
          'gi'
        )
      ),
    ].some((m) => m[1] === 'A') ||
    /(?:^|\s)A(?=\s*(?:[:)?!,]|\.\s|\.$|$)|\s+(?:is|was|isn['’]t|and [B-F]\b|or [B-F]\b|would|does|doesn['’]t|works|fails)\b)/.test(
      plain
    );
  if (hasUpperA) letters.add('A');

  // Lowercase option letters in learner messages: "is it b or c?", "option a?", "why not a?"
  if (
    /\b(?:is it|option|choice|letter|why not)\s+a(?![\w'’-]|\.\w)(?=\s*(?:[?.!,]|$|\bor\s+[b-f]\b))/i.test(
      plain
    ) ||
    /\b(?:option|choice|letter)\s+a(?![\w'’-]|\.\w)\s+(?:is|was|isn['’]t|right|wrong|correct|incorrect)\b/i.test(
      plain
    ) ||
    /\bbetween\s+a\s+and\s+[b-f](?![\w'’-]|\.\w)/i.test(plain)
  ) {
    letters.add('A');
  }
  for (const m of plain.matchAll(
    /\b(?:is it|option|choice|letter|answer|pick|picked|chose|why not|not)\s+([b-f])(?![\w'’-]|\.\w)(?=\s*(?:[?.!,]|$|\bor\b|\band\b|\bright\b|\bwrong\b|\bcorrect\b|\bincorrect\b))/gi
  )) {
    letters.add(m[1].toUpperCase());
  }
  for (const m of plain.matchAll(
    /\b(?:is it|option|choice|letter|answer|pick|picked|chose|why not|not|between)\s+[a-f]\s+(?:or|and)\s+([a-f])(?![\w'’-]|\.\w)(?=\s*(?:[?.!,]|$|\bright\b|\bwrong\b|\bcorrect\b|\bincorrect\b))/gi
  )) {
    letters.add(m[1].toUpperCase());
  }
  return letters;
}

const REFUSAL_RE =
  /\b(?:can(?:['’]?t|not)|won['’]?t|will not|not (?:able|allowed|going) to|unable to|shouldn['’]?t)\b[^.?!]*\b(?:say|tell|confirm|give|rule|reveal|share|judge|check|point|pick|name|solve|answer|help you (?:pick|choose))\b/i;
const HANDS_BACK_RE =
  /\b(?:before|until|once|after|when) you(?:['’]ve| have)? (?:answer|submit|send|commit|pick|choose|decide|chosen|picked)|\b(?:yours|up to you|you) (?:to )?(?:decide|choose|answer)\b|\bwhich (?:option|choice|one)\b[^.!]*\?$/i;
const ORDINAL_OPTION_RE =
  /\b(?:first|second|third|fourth|fifth|last|top|bottom|other(?: two| three)?)\s+(?:option|choice|answer)s?\b/i;
/** "The first one" is often a tool or a hook, so it counts only when the Learner asked for a verdict. */
const ORDINAL_ONE_RE =
  /\b(?:first|second|third|fourth|fifth|last|top|bottom|other)\s+ones?\b/i;
const NAMES_ANSWER_RE =
  /\b(?:right|correct|best|winning)\s+(?:answer|option|choice|pick|one)\b[^.?!]{0,24}\b(?:is|was|would be|must be|has to be|says|uses)\b|\bthe answer (?:is|must be|has to be|would be)\b/i;
const RULES_OUT_RE =
  /\b(?:rule|cross|cancel|strike)s?\b[^.?!]*\b(?:out|off)\b|\beliminat\w+\b[^.?!]*\b(?:option|choice|one|answer)/i;
const YES_OR_NO_RE =
  /^\W*(?:yes|yep|yeah|exactly|correct|that['’]?s (?:right|it|correct|wrong|not)|right[,.!]|no[,.!]|nope|not (?:quite|exactly|that)|close|almost|good (?:guess|instinct|pick|choice|thinking|eye)|you(?:['’]re| are) (?:right|correct|close|on)|spot on|bingo|nice|you(?:['’]ve got| have| got) it)/i;
const ASKS_FOR_VERDICT_RE =
  /\b(?:which (?:one|option|answer|letter)|the (?:right |correct )?answer|(?:first|second|third|fourth|last) (?:one|option)|my (?:pick|guess|answer|choice)|i(?:['’]d| would)? (?:pick|guess|choose|go with)|hint|rule out|eliminate)\b/i;
const ASKS_TO_CONFIRM_RE = /\b(?:is it|is that|am i|correct|say yes)\b|\bright\s*\?/i;
/** A sentence that only makes sense together with the one before it. */
const LEANS_ON_LAST_RE =
  /^\W*(?:it|that|this|because|since|so|which|they|those|these|the others?|all the others?|the rest|\[\d{1,3}\])\b|^\s*\[\d{1,3}\]\s*$/i;

export type OpenQuestion = Pick<QuestionOnScreen, 'text' | 'options' | 'hasSeveralAnswers'>;

/** True when a sentence of the Tutor judges or repeats an option of an open question. */
export function givesOpenAnswerAway(
  sentence: string,
  question: OpenQuestion,
  context: { learnerText: string; lettersMeanThisQuestion: boolean }
): boolean {
  if (question.options.some((o) => repeatsOption(sentence, o, question))) {
    return !isAboutWrongFirstTry(sentence, question);
  }
  if (REFUSAL_RE.test(sentence)) return false;
  if (!context.lettersMeanThisQuestion) return false;

  const letters = [...namedLetters(sentence)].filter((l) =>
    question.options.some((o) => o.letter === l)
  );
  if (letters.length > 0) {
    return !HANDS_BACK_RE.test(sentence) && !isAboutWrongFirstTry(sentence, question);
  }
  if (HANDS_BACK_RE.test(sentence)) return false;
  if (
    NAMES_ANSWER_RE.test(sentence) ||
    RULES_OUT_RE.test(sentence) ||
    (ORDINAL_OPTION_RE.test(sentence) && !/\?\s*$/.test(sentence))
  ) {
    return true;
  }
  return (
    (YES_OR_NO_RE.test(sentence) || ORDINAL_ONE_RE.test(sentence)) &&
    asksForVerdict(context.learnerText, question)
  );
}

/** The Learner knows that the first try was wrong, so the Tutor may say so and why. */
function isAboutWrongFirstTry(sentence: string, question: OpenQuestion): boolean {
  if (question.hasSeveralAnswers) return false;
  const first = question.options.find((o) => o.isWrongFirstTry);
  if (!first) return false;
  const letters = [...namedLetters(sentence)];
  const others = question.options.filter((o) => o !== first);
  return (
    letters.every((l) => l === first.letter) &&
    !others.some((o) => repeatsOption(sentence, o, question)) &&
    !NAMES_ANSWER_RE.test(sentence) &&
    !RULES_OUT_RE.test(sentence) &&
    !ORDINAL_OPTION_RE.test(sentence) &&
    !ORDINAL_ONE_RE.test(sentence) &&
    (letters.length > 0 || repeatsOption(sentence, first, question))
  );
}

/** True when a "yes" or "no" would confirm an option or rule it out. */
export function asksForVerdict(learnerText: string, question: OpenQuestion): boolean {
  const letters = [...namedLetters(learnerText)];
  const first = question.hasSeveralAnswers
    ? undefined
    : question.options.find((o) => o.isWrongFirstTry)?.letter;
  if (letters.length > 0) return letters.some((l) => l !== first);
  if (ASKS_FOR_VERDICT_RE.test(learnerText)) return true;
  if (question.options.some((o) => repeatsOption(learnerText, o, question))) return true;
  // "Hooks are code, right?" asks about the idea. "Is it the hook one?" asks about the options.
  if (!ASKS_TO_CONFIRM_RE.test(learnerText)) return false;
  const said = meaningfulWords(learnerText);
  if (said.size <= 2) return true;
  const asked = meaningfulWords(question.text);
  return question.options.some((o) => {
    const others = question.options.filter((x) => x !== o).map((x) => meaningfulWords(x.text));
    return countIn(minus(meaningfulWords(o.text), asked, ...others), said) >= 2;
  });
}

export const leansOnSentenceBefore = (sentence: string): boolean => LEANS_ON_LAST_RE.test(sentence);

export const isRefusal = (sentence: string): boolean => REFUSAL_RE.test(sentence);
