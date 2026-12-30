import type { CitationRecord } from '@/lib/contracts';
import { findFactExcerpt } from '@/lib/lesson/fact-excerpt';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import { formatSourceCardExcerpt } from '@/lib/lesson/source-card-excerpt';
import { contentWords, endsSentence, haveWordInCommon, markKey } from '@/lib/lesson/source-words';
import type { TutorProseFilter } from './prose-filters';
import {
  isCitationAllowedForTurn,
  type CitationPassages,
  type TurnCitationFilterOptions,
} from './turn-sources';

/** The source card of one mark starts at another place than usual. */
export interface MarkExcerptFound {
  index: number;
  /** Which mark it is, see `markKey`. */
  mark: string;
  excerpt: string;
}

/** One per message: a reply can have several text parts, and a mark is named by the text before it. */
export interface SourceMarkLog {
  append(text: string): void;
  text(): string;
  onExcerpt(found: MarkExcerptFound): void;
}

export function createSourceMarkLog(onExcerpt: (found: MarkExcerptFound) => void = () => {}): SourceMarkLog {
  let tail = '';
  return {
    append(text) {
      tail = (tail + text).slice(-1200);
    },
    text: () => tail,
    onExcerpt,
  };
}

/** What has to go together with a mark: the space before it, "(" or "(see ". */
const MARK_RE = /^([ \t]*)(\([ \t]*(?:(?:see|sources?|docs)[ \t]*:?[ \t]*)?)?\[(\d{1,3})\]/i;
const UNFINISHED_MARK_RE = /^[ \t]*(?:\([ \t]*(?:[a-z]{0,7}[ \t]*:?[ \t]*)?)?(?:\[\d{0,3})?$/i;
/** What stands between marks of one group: "[1], [2] and [3]". */
const NEXT_MARK_RE = /^[ \t]*(?:[,;&–-][ \t]*)?(?:(?:and|or)[ \t]+)?\[(\d{1,3})\]/i;
const UNFINISHED_NEXT_MARK_RE = /^[ \t]*(?:[,;&–-][ \t]*)?(?:an?|and[ \t]*|or?|or[ \t]+)?(?:\[\d{0,3})?$/i;
const CUT_OFF_MARK_RE = /^[ \t]*\(?\[\d{1,3}$/;
const FENCE_RE = /^[ \t]*(?:```|~~~)/;
const UNFINISHED_FENCE_RE = /^[ \t]*(?:`{0,2}|~{0,2})$/;
const LIST_PREFIX_RE = /^\s*(?:[-*+>]|\d{1,3}\.)?\s*$/;
const PLAIN_RUN_RE = /^[^`\s([]+/;

/** "That's why it has to travel along" is about what the sentence before it says. */
const POINTS_BACK_RE = /^[^\p{L}]*(?:that|this|these|those|so|it|they|both|either)\b|\b(?:it|them)\b/iu;

/** Sentences are shorter. The limits only keep text without a full stop from waiting or piling up. */
const MAX_WAIT_CHARS = 400;
const MAX_SENTENCE_CHARS = 800;

interface SettledGroup {
  output: string;
  end: number;
}

export interface SourceMarkFilterContext {
  getCitations(): readonly CitationRecord[];
  getPassages(): CitationPassages;
  log: SourceMarkLog;
  /**
   * Optional active exam code for Part 2 allowed-documents filtering (#211, #212).
   * When omitted (and `citationFilter` / `isCitationAllowed` are omitted), keeps Part 1
   * `isAllowedOfficialUrl` filtering unchanged for single-course `ccar-f` Home Course turns.
   */
  examCode?: string;
  /** Optional full Part 2 citation filter options (takes precedence over `examCode`). */
  citationFilter?: TurnCitationFilterOptions | null;
  /** Optional explicit citation allowlist predicate (takes precedence over `citationFilter` / `examCode`). */
  isCitationAllowed?: (citation: CitationRecord) => boolean;
}

/**
 * Takes out every mark whose passage doesn't exist, fails the active exam's citation policy, or has
 * no word in common with its sentence, and finds where the source card starts for the marks that
 * stay. A mark whose passage text isn't known stays as it is (provided its citation is allowed).
 * Text waits only behind a mark that doesn't fit so far, until its sentence ends, so the first
 * words aren't delayed.
 */
export function createSourceMarkFilter(ctx: SourceMarkFilterContext): TutorProseFilter {
  let buffer = ''; // from the start of the current sentence
  let shownLength = 0; // how much of this sentence's output is already out
  let settled = new Map<number, SettledGroup>(); // mark groups of this sentence, by position
  let previousSentence = '';
  let atLineStart = true;
  let inFence = false;
  const wordsByParts = new WeakMap<object, Set<string>>();

  const activeCitationFilter: TurnCitationFilterOptions | null =
    ctx.citationFilter !== undefined
      ? ctx.citationFilter
      : ctx.examCode
        ? { examCode: ctx.examCode }
        : null;

  const isAllowedCitation = (citation: CitationRecord): boolean => {
    if (ctx.isCitationAllowed) {
      return ctx.isCitationAllowed(citation);
    }
    if (activeCitationFilter) {
      return isCitationAllowedForTurn(citation, activeCitationFilter);
    }
    return isAllowedOfficialUrl(citation.citationUrl);
  };

  const send = (text: string) => {
    ctx.log.append(text);
    return text;
  };

  const passageOf = (index: number): 'missing' | 'unknown' | readonly { text: string }[] => {
    const citation = ctx.getCitations().find((c) => c.index === index);
    if (!citation || !isAllowedCitation(citation)) return 'missing';
    const parts = ctx.getPassages().get(index);
    return parts?.some((part) => part.text.trim()) ? parts : 'unknown';
  };

  const fits = (words: ReadonlySet<string>, parts: readonly { text: string }[]) => {
    let passageWords = wordsByParts.get(parts);
    if (!passageWords) {
      passageWords = contentWords(parts.map((part) => part.text).join('\n'));
      wordsByParts.set(parts, passageWords);
    }
    return haveWordInCommon(words, passageWords);
  };

  /** A sentence like "It can't." says too little by itself and borrows the one before it. */
  const claimWords = (claim: string) => {
    const words = contentWords(claim);
    return words.size < 2 || POINTS_BACK_RE.test(claim) ? contentWords(`${previousSentence} ${claim}`) : words;
  };

  const excerptFor = (index: number, clause: string, fullClaim: string): string | null => {
    const parts = passageOf(index);
    const citation = ctx.getCitations().find((c) => c.index === index);
    if (!citation || typeof parts === 'string') return null;
    let searchClaim = clause.trim() ? clause : fullClaim;
    if (!clause.trim() || !fits(contentWords(clause), parts)) {
      if (fullClaim.trim() && fits(contentWords(fullClaim), parts)) {
        searchClaim = fullClaim;
      } else if (previousSentence && fits(contentWords(`${previousSentence} ${fullClaim}`), parts)) {
        searchClaim = `${previousSentence} ${fullClaim}`;
      }
    }
    return findFactExcerpt({
      claim: searchClaim,
      shownText: formatSourceCardExcerpt(citation.excerpt, citation.headingPath),
      parts,
    });
  };

  /** Reads and settles the marks at `start`. Null while that needs more text. */
  const settleGroup = (
    start: number,
    match: RegExpExecArray,
    said: { sentence: string; clause: string; shown: string },
    isEnd: boolean
  ): SettledGroup | null => {
    const [, space, bracket = ''] = match;
    const marks = [Number(match[3])];
    const firstMarkAt = start + space.length + bracket.length;
    let end = start + match[0].length;
    for (;;) {
      const rest = buffer.slice(end);
      const next = NEXT_MARK_RE.exec(rest);
      if (!next) {
        if (!isEnd && UNFINISHED_NEXT_MARK_RE.test(rest)) return null;
        break;
      }
      marks.push(Number(next[1]));
      end += next[0].length;
    }

    const rest = buffer.slice(end);
    const startsLine = LIST_PREFIX_RE.test(said.sentence);
    const standsAlone = startsLine && /^[ \t]*(?:\n|$)/.test(rest);
    const isAfterSentence = standsAlone || endsSentence(said.sentence);
    const claim = standsAlone ? previousSentence : startsLine ? '' : said.sentence;

    let sentenceTail = '';
    let tailIsOpen = false;
    if (!isAfterSentence) {
      let length = rest.length > MAX_WAIT_CHARS ? MAX_WAIT_CHARS : -1;
      for (const gap of rest.slice(0, MAX_WAIT_CHARS).matchAll(/\s/g)) {
        if (gap[0] === '\n' || endsSentence(rest.slice(0, gap.index))) {
          length = gap.index;
          break;
        }
      }
      tailIsOpen = length < 0 && !isEnd;
      sentenceTail = (length < 0 ? rest : rest.slice(0, length)).replace(/\[\d{1,3}\]/g, '');
    }

    const kept: number[] = [];
    for (const index of marks) {
      const passage = passageOf(index);
      if (passage === 'missing') continue;
      if (
        passage === 'unknown' ||
        (claim.trim() !== '' && fits(claimWords(claim), passage)) ||
        (sentenceTail.trim() !== '' && fits(claimWords(`${claim} ${sentenceTail}`), passage))
      ) {
        kept.push(index);
      } else if (tailIsOpen) {
        return null;
      }
    }

    if (kept.length > 0) {
      const text =
        kept.length === marks.length
          ? buffer.slice(firstMarkAt, end)
          : kept.map((index) => `[${index}]`).join('');
      const clause = contentWords(said.clause).size >= 2 ? said.clause : claim;
      const fullClaim = `${claim} ${sentenceTail}`.trim();
      const prefix = ctx.log.text() + said.shown + space + bracket;
      const excerpts = new Map<number, string | null>();
      const seen = new Set<string>();
      for (const item of text.matchAll(/\[(\d{1,3})\]/g)) {
        const index = Number(item[1]);
        let excerpt = excerpts.get(index);
        if (excerpt === undefined) {
          excerpt = excerptFor(index, clause, fullClaim);
          excerpts.set(index, excerpt);
        }
        if (!excerpt) continue;
        const mark = markKey(prefix + text.slice(0, item.index));
        const key = `${index}:${mark}`;
        if (seen.has(key)) continue;
        seen.add(key);
        ctx.log.onExcerpt({ index, mark, excerpt });
      }
      return { output: space + bracket + text, end };
    }

    const closing = bracket ? /^[ \t]*\)/.exec(rest) : null;
    if (closing) return { output: '', end: end + closing[0].length };
    const gap = /^[ \t]*/.exec(rest)![0].length;
    if (bracket) return { output: `${space}(`, end: end + gap };
    return startsLine ? { output: space, end: end + gap } : { output: '', end };
  };

  /** Reads one sentence with the marks behind it. `done` is false while more text can change it. */
  const readSentence = (isEnd: boolean): { output: string; length: number; sentence: string; done: boolean } => {
    let output = '';
    let sentence = '';
    let clause = '';
    let at = 0;
    const take = (length: number) => {
      const text = buffer.slice(at, at + length);
      output += text;
      sentence += text;
      clause += text;
      at += length;
    };
    const waiting = () => ({ output, length: at, sentence, done: false });

    while (at < buffer.length) {
      const rest = buffer.slice(at);
      const char = rest[0];
      if (char === '\n') return { output, length: at, sentence, done: true };
      if (char === '`') {
        const close = rest.indexOf('`', 1);
        const newline = rest.indexOf('\n');
        const isOpen = close < 0 && newline < 0;
        if (isOpen && !isEnd) return waiting();
        take(close > 1 && (newline < 0 || close < newline) ? close + 1 : 1);
        continue;
      }
      if (/[ \t([]/.test(char)) {
        const known = settled.get(at);
        const match = known ? null : MARK_RE.exec(rest);
        if (known || match) {
          const group = known ?? settleGroup(at, match!, { sentence, clause, shown: output.slice(shownLength) }, isEnd);
          if (!group) return waiting();
          settled.set(at, group);
          output += group.output;
          at = group.end;
          clause = '';
          continue;
        }
        if (!isEnd && UNFINISHED_MARK_RE.test(rest)) return waiting();
        if (isEnd && CUT_OFF_MARK_RE.test(rest)) {
          at = buffer.length;
          continue;
        }
        if (char !== '(' && char !== '[' && endsSentence(sentence)) {
          return { output, length: at, sentence, done: true };
        }
        take(1);
        continue;
      }
      take(PLAIN_RUN_RE.exec(rest)?.[0].length ?? 1);
    }
    return isEnd ? { output, length: at, sentence, done: true } : waiting();
  };

  const run = (isEnd: boolean): string => {
    let output = '';
    while (buffer) {
      if (buffer[0] === '\n') {
        output += send('\n');
        buffer = buffer.slice(1);
        atLineStart = true;
        continue;
      }
      if (atLineStart && shownLength === 0) {
        if (!isEnd && UNFINISHED_FENCE_RE.test(buffer)) return output;
        if (FENCE_RE.test(buffer)) {
          if (!isEnd && !buffer.includes('\n')) return output;
          inFence = !inFence;
          const length = buffer.includes('\n') ? buffer.indexOf('\n') : buffer.length;
          output += send(buffer.slice(0, length));
          buffer = buffer.slice(length);
          atLineStart = false;
          continue;
        }
      }
      if (inFence) {
        const length = buffer.includes('\n') ? buffer.indexOf('\n') : buffer.length;
        output += send(buffer.slice(0, length));
        buffer = buffer.slice(length);
        atLineStart = false;
        continue;
      }

      const read = readSentence(isEnd);
      output += send(read.output.slice(shownLength));
      if (!read.done && read.length < MAX_SENTENCE_CHARS) {
        shownLength = read.output.length;
        return output;
      }
      if (contentWords(read.sentence).size > 0) previousSentence = read.sentence;
      buffer = buffer.slice(read.length);
      shownLength = 0;
      settled = new Map();
      atLineStart = false;
      if (!read.done) return output;
    }
    return output;
  };

  return {
    write(delta) {
      buffer += delta;
      return run(false);
    },
    finish: () => run(true),
  };
}
