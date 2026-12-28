/**
 * Compares the words of a sentence with the words of a passage, without a model call.
 * Pure text functions, safe in the browser and on the server.
 */

/** Words that say nothing about the subject, so sharing one doesn't count. */
const COMMON_WORDS = new Set(
  `a about above after again all almost already also although always am an and another any anyone anything are
  around as ask at away back be because been before being below best better between both but by came can cannot
  come could did do does doing done down each either else enough even ever every everything exact exactly few
  first for from full get give go goes going gone good got had happen has have having he help helps her here
  him his how however i if in instead into is it its itself just keep kept know last least less let like
  likely little ll look lot made make many may me mean might mine more most much must my need never new next no
  none nor not nothing now of off often ok on once one only onto or other others our out over own part per
  perhaps please put quite rather re really right same say see seem set she should show similar simply since so
  some something soon still such sure take than that the their them then there these they thing think this
  those though three through thus to together too toward try two under unless until up upon us use used useful
  using usually ve very via want was way we well were what when where whether which while who whole whom whose
  why will with within without won work would yes yet you your yourself
  don doesn didn isn aren wasn weren hasn haven hadn wouldn shouldn couldn ain
  actually directly different example simple plain real whatever
  claude anthropic`.split(/\s+/)
);

const WORD_RE = /[\p{L}\p{N}]+(?:[_.\-/@][\p{L}\p{N}]+)*/gu;
const CAMEL_EDGE_RE = /(?<=[\p{Ll}\p{N}])(?=\p{Lu})/gu;

/** "running", "runs" and "run" count as one word. Rough on purpose: a mark is kept when in doubt. */
function stem(word: string): string {
  let w = word;
  if (/\d/.test(w) || w.length < 4) return w;
  if (w.endsWith('ies') && w.length > 4) w = `${w.slice(0, -3)}y`;
  else if (w.endsWith('sses')) w = w.slice(0, -2);
  else if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) w = w.slice(0, -1);
  if (w.endsWith('ing') && w.length > 5) w = w.slice(0, -3);
  else if (w.endsWith('ed') && w.length > 4) w = w.slice(0, -2);
  else if (w.endsWith('ly') && w.length > 5) w = w.slice(0, -2);
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1);
  if (w.length > 3 && /([bdgmnprt])\1$/.test(w)) w = w.slice(0, -1);
  return w;
}

/** The words that say something, each as its stem. `stop_reason` also counts as "stop" and "reason". */
export function contentWords(text: string): Set<string> {
  const words = new Set<string>();
  for (const [raw] of text.normalize('NFKC').matchAll(WORD_RE)) {
    const pieces = raw.split(/[_.\-/@]/).flatMap((piece) => piece.split(CAMEL_EDGE_RE));
    for (const piece of [...(pieces.length > 1 ? [raw] : []), ...pieces]) {
      const lower = piece.toLowerCase();
      if (COMMON_WORDS.has(lower) || (lower.length < 2 && !/\d/.test(lower))) continue;
      words.add(stem(lower));
    }
  }
  return words;
}

export function haveWordInCommon(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const word of small) if (large.has(word)) return true;
  return false;
}

const ABBREVIATION_RE = /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|approx|incl|no|fig)\.$/i;
/** A sentence's last characters: the stop, then closing quotes, brackets and markdown. */
export const SENTENCE_END_RE = /[.!?…]["')\]*_”’]*$/;

export function endsSentence(text: string): boolean {
  if (!SENTENCE_END_RE.test(text)) return false;
  if (ABBREVIATION_RE.test(text)) return false;
  return !/^\s*(?:[-*+]\s+)?\d{1,3}\.$/.test(text); // the number of a list item
}

/** Sentences of one paragraph. */
export function splitSentences(paragraph: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  for (const gap of paragraph.matchAll(/\s+/g)) {
    const sentence = paragraph.slice(start, gap.index);
    if (sentence && endsSentence(sentence)) {
      sentences.push(sentence.trim());
      start = gap.index + gap[0].length;
    }
  }
  const rest = paragraph.slice(start).trim();
  if (rest) sentences.push(rest);
  return sentences;
}

/**
 * Names one mark by the text in front of it. The server and the page both read it from the reply
 * itself, so a saved excerpt finds its mark again after a reload, in a stopped reply and in another tab.
 */
export function markKey(textBeforeMark: string): string {
  return textBeforeMark
    .slice(-600)
    .replace(/^[ \t]*\d{1,3}\.[ \t]+/gm, '') // list numbers: the page counts them itself
    .replace(/^[ \t]*(?:```|~~~).*$/gm, '') // a code block's language isn't shown
    .replace(/\[\d{1,3}\]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .slice(-60)
    .toLowerCase();
}
