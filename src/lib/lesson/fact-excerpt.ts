import { formatSourceCardExcerpt } from './source-card-excerpt';
import { contentWords, endsSentence, splitSentences } from './source-words';

export const SOURCE_CARD_MAX_CHARS = 380;

const FENCE_RE = /^\s*(`{3,}|~{3,})/;
const HEADING_RE = /^\s*(?:>\s*)?#{1,6}\s/;
/** Every stored part starts with its heading path in brackets. */
const PART_HEADER_RE = /^\s*\[[^\]]*>[^\]]*\]\s*$/;
const TABLE_ROW_RE = /^\s*\|.*\|\s*$/;
const RULE_RE = /^[\s:|-]+$/;
const LIST_ITEM_RE = /^\s*(?:[-*+•]|\d{1,3}[.)])(?:\s+|$)/;
/** Labels and page footers of the exam guide's PDF. */
const EXAM_GUIDE_LABEL_RE = /^\s*(?:Knowledge of:|Skills in:|Claude Certification Program|Exam guide|\d{1,3})\s*$/;

interface PassageSentence {
  text: string;
  /** The passage was cut here, so the start of the sentence is missing. */
  isTail: boolean;
}

/** The sentences of one stored part as plain text, without headings and code blocks. */
function partSentences(passage: string): PassageSentence[] {
  const paragraphs: Array<{ text: string; isTableRow: boolean }> = [];
  let current = '';
  let lastWasTableRow = false;
  let startsMidSentence: boolean | null = null;
  const close = () => {
    if (current.trim()) paragraphs.push({ text: current, isTableRow: false });
    current = '';
  };
  let fence: string | null = null;
  for (const line of passage.replace(/\r\n?/g, '\n').split('\n')) {
    if (PART_HEADER_RE.test(line)) continue;
    if (startsMidSentence === null && line.trim()) startsMidSentence = /^\s*\p{Ll}/u.test(line);
    const marker = FENCE_RE.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      continue;
    }
    const isTableRow = TABLE_ROW_RE.test(line) && !RULE_RE.test(line);
    if (marker) {
      close();
      fence = marker;
    } else if (!line.trim() || HEADING_RE.test(line) || EXAM_GUIDE_LABEL_RE.test(line)) {
      close();
    } else if (RULE_RE.test(line)) {
      close();
      if (lastWasTableRow) paragraphs.pop(); // column names state no fact
    } else if (isTableRow) {
      close();
      const cells = line.trim().slice(1, -1).split(/(?<!\\)\|/);
      const text = cells.map((cell) => cell.trim()).filter(Boolean).join(' · ');
      paragraphs.push({ text, isTableRow: true });
    } else if (LIST_ITEM_RE.test(line)) {
      close();
      current = line.replace(LIST_ITEM_RE, '');
    } else {
      current += `${current ? ' ' : ''}${line.trim().replace(/^>\s?/, '')}`;
    }
    lastWasTableRow = isTableRow;
  }
  close();
  return paragraphs
    .flatMap(({ text, isTableRow }) =>
      isTableRow
        ? [formatSourceCardExcerpt(text)]
        : text
            .split(/\s+•\s+/) // some exam guide parts are one long line
            .flatMap((paragraph) => splitSentences(formatSourceCardExcerpt(paragraph)))
    )
    .filter(Boolean)
    .map((text, i) => ({ text, isTail: i === 0 && startsMidSentence === true }));
}

/** The whole sentences of a section, in reading order. */
export function passageSentences(parts: readonly { text: string }[]): string[] {
  const sentences: string[] = [];
  for (const part of parts) {
    for (const { text, isTail } of partSentences(part.text)) {
      const previous = sentences.at(-1);
      if (isTail) {
        if (previous && !endsSentence(previous)) sentences[sentences.length - 1] = `${previous} ${text}`;
      } else if (!sentences.includes(text)) {
        sentences.push(text); // neighbouring parts can repeat a few lines
      }
    }
  }
  return sentences;
}

function fitToCard(sentences: readonly string[]): string {
  let text = '';
  for (const sentence of sentences) {
    const next = text ? `${text}${endsSentence(text) ? ' ' : ' • '}${sentence}` : sentence;
    if (next.length <= SOURCE_CARD_MAX_CHARS) {
      text = next;
      continue;
    }
    const cut = next.slice(0, SOURCE_CARD_MAX_CHARS - 1);
    const words = cut.slice(0, cut.lastIndexOf(' ')).replace(/[\s,;:(\-–—•·]+$/, '');
    // A last sentence that would show only a few words is left out.
    if (!text || words.length - text.length > 40) text = `${words}…`;
    break;
  }
  return text;
}

/**
 * Where the source card starts for one mark: at the sentence of the passage that shares the most
 * telling words with the claim. Null when the card's usual text already holds that sentence, or
 * when no sentence matches, so the card stays as it is.
 */
export function findFactExcerpt(input: {
  claim: string;
  /** What the card shows when it is opened from anywhere else. */
  shownText: string;
  parts: readonly { text: string }[];
}): string | null {
  const claimWords = contentWords(input.claim);
  if (claimWords.size === 0) return null;
  const sentences = passageSentences(input.parts);
  const wordsOf = sentences.map(contentWords);

  // A word in one sentence tells more than one in every sentence. Exact names tell the most.
  const weights = new Map<string, number>();
  for (const word of claimWords) {
    const count = wordsOf.filter((words) => words.has(word)).length;
    if (count === 0) continue;
    weights.set(word, Math.log(1 + sentences.length / count) * (/[_\-./\d]/.test(word) ? 1.5 : 1));
  }
  const score = (words: ReadonlySet<string>) => {
    let sum = 0;
    for (const [word, weight] of weights) if (words.has(word)) sum += weight;
    return sum;
  };

  const scores = wordsOf.map(score);
  const bestScore = Math.max(0, ...scores);
  if (bestScore === 0) return null;
  const tie = bestScore - 1e-9;
  if (splitSentences(input.shownText).some((shown) => score(contentWords(shown)) >= tie)) return null;
  return fitToCard(sentences.slice(scores.findIndex((value) => value >= tie)));
}
