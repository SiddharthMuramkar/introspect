/**
 * Exam-word rule (#104 / #101):
 * Technical exam words that appear in graded questions (`deterministic`, `probabilistic`,
 * `orthogonal`, `brittle`, `DAG`) are allowed in Lesson learner text AT MOST ONCE per
 * Lesson, and ONLY when introduced next to a plain-English explanation (e.g.,
 * "enforced in code, every time (the exam says *deterministic*)").
 *
 * Used alone (without an adjacent plain explanation) or used twice or more in the same
 * Lesson, the check fails. Outside Lesson prose (UI chrome, lib DTO copy, widgets),
 * bare exam words remain banned.
 */

export const EXAM_WORDS = [
  'deterministic',
  'probabilistic',
  'orthogonal',
  'brittle',
  'DAG',
] as const;

export type ExamWord = (typeof EXAM_WORDS)[number];

const EXAM_WORD_SET: ReadonlySet<string> = new Set(EXAM_WORDS);

export interface ExamWordPatternSpec {
  readonly word: string;
  readonly pattern: RegExp;
}

export const EXAM_WORD_PATTERNS: readonly ExamWordPatternSpec[] = [
  { word: 'deterministic', pattern: /\b(?:non)?deterministic(?:ally)?\b/gi },
  { word: 'probabilistic', pattern: /\b(?:non)?probabilistic(?:ally)?\b/gi },
  { word: 'orthogonal', pattern: /\borthogonal(?:ly)?\b/gi },
  { word: 'brittle', pattern: /\bbrittle(?:ness)?\b/gi },
  { word: 'DAG', pattern: /\bDAGs?\b/g },
];

export interface ExamWordTextSlice {
  field: string;
  text: string;
}

export interface ExamWordOccurrence {
  word: string;
  matchedText: string;
  field: string;
  hasPlainExplanation: boolean;
  sentence: string;
}

export interface ExamWordViolation {
  word: string;
  reason: 'missing_plain_explanation' | 'used_more_than_once';
  count: number;
  field: string;
  matchedText: string;
  message: string;
}

export interface LessonExamWordEvaluation {
  ok: boolean;
  occurrences: ExamWordOccurrence[];
  countsByWord: Record<string, number>;
  violations: ExamWordViolation[];
}

export function isExamWordRule(rule: string): rule is ExamWord {
  return EXAM_WORD_SET.has(rule);
}

/**
 * Framing / function words excluded when verifying that an accompanying plain explanation
 * carries real explanatory content rather than boilerplate like "the exam says" or "Left -> Right".
 */
const EXPLANATION_NON_CONTENT_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'call',
  'called',
  'calling',
  'calls',
  'course',
  'described',
  'describes',
  'exam',
  'for',
  'from',
  'in',
  'is',
  'it',
  'its',
  'known',
  'mean',
  'meaning',
  'means',
  'name',
  'named',
  'names',
  'of',
  'on',
  'or',
  'plain',
  'refer',
  'referred',
  'refers',
  'said',
  'say',
  'saying',
  'says',
  'term',
  'terms',
  'test',
  'that',
  'the',
  'these',
  'this',
  'those',
  'to',
  'use',
  'used',
  'uses',
  'what',
  'which',
  'with',
  'word',
  'words',
]);

const ASIDE_FRAMING_CUE_RE =
  /\b(?:the\s+exam\s+(?:says|calls|uses)|on\s+the\s+exam|exam\s+(?:says|calls|term|word|uses)|also\s+called|known\s+as|called)\b/i;

const INLINE_DEFINITION_AFTER_RE =
  /^\s*(?:,\s*(?:which\s+means|meaning)\s+|(?:is|are)\s+(?:a\s+|an\s+|the\s+)?(?:term|word)\s+(?:for|meaning)\s+|(?:means|to\s+mean|refers\s+to|describes)\s+)(.+)$/i;

const INLINE_FRAMING_BEFORE_RE =
  /^(.+?)(?:,?\s+(?:which|that)\s+(?:the\s+exam|the\s+test|this\s+course|engineers|people)\s+(?:calls?|says?|names?|terms?)|,?\s+(?:is|are)\s+what\s+(?:the\s+exam|the\s+test)\s+(?:calls?|says?)|,?\s+called\s+on\s+the\s+exam)\s*$/i;

/** Drops Markdown emphasis and quote marks (keeping apostrophes) so `"deterministic"` reads like `*deterministic*`. */
function stripMarkdownFormatting(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`~"“”]/g, '')
    .replace(/(?<!\w)['‘’]|['‘’](?!\w)/g, '');
}

/** "see step 3", "read the docs": sends the reader elsewhere instead of explaining the word. */
const POINTER_RE = /^(?:see|read|check|refer\s+to|go\s+to|look\s+at)\b/i;

/** Up to two noun modifiers after the exam word: "deterministic pre-tool check". */
const NOUN_MODIFIERS = String.raw`((?:\s+\w+(?:-\w+)*){0,2})`;

const PAREN_AFTER_RE = new RegExp(String.raw`^,?${NOUN_MODIFIERS}\s*\(([^)]+)\)`);

const DELIMITER_AFTER_RE = new RegExp(
  String.raw`^${NOUN_MODIFIERS}\s*(?::|—|–|--)\s*([^—–.!?;]+?)(?:\s*(?:—|–|--|[.!?;])|$)`
);

/** Openings that define the noun just named: "one that breaks…", "a check that runs…". */
const DEFINITION_LEAD_RE = /^(?:one|ones|something|it|they|that|which|meaning|a|an|the)\b/i;

function tokenizeWords(fragment: string): string[] {
  return fragment
    .toLowerCase()
    .replace(/[^a-z0-9'-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0 && /[a-z0-9]/.test(w));
}

function containsExamWord(fragment: string, spec: ExamWordPatternSpec): boolean {
  const fresh = new RegExp(spec.pattern.source, spec.pattern.flags.replace('g', ''));
  return fresh.test(fragment);
}

/**
 * Checks whether a candidate plain-explanation fragment contains genuine plain-English
 * explanation rather than boilerplate framing, circular reuse of the exam word, or a
 * tiny non-explanatory label like "Left -> Right".
 */
function isSubstantivePlainExplanation(
  fragment: string,
  spec: ExamWordPatternSpec,
  minTotalWords: number,
  minContentWords: number
): boolean {
  const cleaned = fragment.trim();
  if (!cleaned) return false;
  if (containsExamWord(cleaned, spec)) return false;
  if (POINTER_RE.test(cleaned)) return false;

  const words = tokenizeWords(cleaned);
  if (words.length < minTotalWords) return false;

  let contentCount = 0;
  for (const w of words) {
    if (!EXPLANATION_NON_CONTENT_WORDS.has(w)) {
      contentCount += 1;
    }
  }
  return contentCount >= minContentWords;
}

/** True when the character at `index` ends a sentence, not an abbreviation such as "e.g." */
function isSentenceEnd(text: string, index: number): boolean {
  if (!/[.!?]/.test(text[index])) return false;
  if (index + 1 < text.length && !/\s/.test(text[index + 1])) return false;
  return !/\b(?:e\.g|i\.e|vs)\.$/i.test(text.slice(Math.max(0, index - 4), index + 1));
}

function extractContainingSentence(cleanText: string, matchStart: number, matchEnd: number): {
  sentence: string;
  offsetStart: number;
  offsetEnd: number;
} {
  // Walk backwards to previous sentence delimiter or newline
  let start = 0;
  for (let i = matchStart - 1; i >= 0; i--) {
    const ch = cleanText[i];
    if (ch === '\n' || ch === '\r') {
      start = i + 1;
      break;
    }
    if (isSentenceEnd(cleanText, i)) {
      start = i + 1;
      break;
    }
  }

  // Walk forwards to next sentence delimiter or newline
  let end = cleanText.length;
  for (let i = matchEnd; i < cleanText.length; i++) {
    const ch = cleanText[i];
    if (ch === '\n' || ch === '\r') {
      end = i;
      break;
    }
    if (isSentenceEnd(cleanText, i)) {
      end = i + 1;
      break;
    }
  }

  const rawSlice = cleanText.slice(start, end);
  const leadingTrim = rawSlice.length - rawSlice.trimStart().length;
  const sentence = rawSlice.trim();
  const adjustedStart = Math.max(0, matchStart - start - leadingTrim);
  const adjustedEnd = Math.max(adjustedStart, matchEnd - start - leadingTrim);

  return {
    sentence,
    offsetStart: adjustedStart,
    offsetEnd: adjustedEnd,
  };
}

/**
 * Determines whether a single occurrence of an exam word at `[offsetStart, offsetEnd)`
 * inside `sentence` (already stripped of Markdown emphasis) is immediately paired with
 * a plain-English explanation.
 */
function hasAdjacentPlainExplanation(
  sentence: string,
  offsetStart: number,
  offsetEnd: number,
  spec: ExamWordPatternSpec
): boolean {
  const before = sentence.slice(0, offsetStart);
  const after = sentence.slice(offsetEnd);

  // Pattern 1a: Exam word introduced inside parentheses following plain explanation:
  // e.g. "enforced in code, every time (the exam says deterministic)"
  const openParenIdx = before.lastIndexOf('(');
  const closeParenBeforeIdx = before.lastIndexOf(')');
  if (openParenIdx !== -1 && openParenIdx > closeParenBeforeIdx) {
    const closeParenAfterRel = after.indexOf(')');
    if (closeParenAfterRel !== -1) {
      const asideContent = `${before.slice(openParenIdx + 1)}${sentence.slice(offsetStart, offsetEnd)}${after.slice(0, closeParenAfterRel)}`;
      const precedingPlain = before.slice(0, openParenIdx).replace(/[,;:\s—–-]+$/, '');
      // A short plain name counts when the rest of the sentence says what it does:
      // e.g. "Fragile rules (the exam says brittle) break when prompts change."
      const wholeSentence = `${precedingPlain} ${after.slice(closeParenAfterRel + 1)}`;
      if (
        ASIDE_FRAMING_CUE_RE.test(asideContent) &&
        (isSubstantivePlainExplanation(precedingPlain, spec, 4, 3) ||
          (isSubstantivePlainExplanation(precedingPlain, spec, 2, 2) &&
            isSubstantivePlainExplanation(wholeSentence, spec, 4, 3)))
      ) {
        return true;
      }
      // Also allow "(deterministic: enforced in code, every time)" inside parens
      const afterInParen = after.slice(0, closeParenAfterRel).replace(/^[\s,;—–:-]+/, '');
      if (isSubstantivePlainExplanation(afterInParen, spec, 4, 3)) {
        return true;
      }
    }
  }

  // Pattern 1b: Exam word introduced inside a dash aside following plain explanation:
  // e.g. "prompts can vary from run to run — the exam calls this probabilistic — so put hard rules in code"
  const dashAsideBefore = before.match(/^(.+?)\s*(?:—|–|--)\s*([^—–]+)$/);
  if (dashAsideBefore) {
    const precedingPlain = dashAsideBefore[1].trim();
    const asideFragment = `${dashAsideBefore[2]}${sentence.slice(offsetStart, offsetEnd)}${after.split(/[—–]/)[0] ?? ''}`;
    if (
      ASIDE_FRAMING_CUE_RE.test(asideFragment) &&
      isSubstantivePlainExplanation(precedingPlain, spec, 4, 3)
    ) {
      return true;
    }
  }

  // Pattern 2a: Parenthetical plain explanation immediately after the exam word
  // (allowing up to 2 noun modifiers like "deterministic check (...)" or "brittle rule (...)"):
  // e.g. "The exam calls this deterministic (enforced in code, every time)."
  // Rejects short labels like "DAG (Left -> Right)" via minTotalWords=4, minContentWords=3.
  const parenAfterMatch = after.match(PAREN_AFTER_RE);
  if (parenAfterMatch && isSubstantivePlainExplanation(parenAfterMatch[2], spec, 4, 3)) {
    return true;
  }

  // Pattern 2b: Em-dash, en-dash, or colon plain explanation immediately after the exam word:
  // e.g. "The exam calls this deterministic: enforced in code, every single time."
  // e.g. "A brittle check — one that breaks on small wording changes — fails in production."
  // After "deterministic checks:" a plain list is not an explanation, so a noun in between
  // needs either an exam cue before the word or a gloss that reads as a definition.
  const delimAfterMatch = after.match(DELIMITER_AFTER_RE);
  if (delimAfterMatch) {
    const [, modifiers, gloss] = delimAfterMatch;
    const definesWord =
      modifiers.trim() === '' ||
      ASIDE_FRAMING_CUE_RE.test(before) ||
      DEFINITION_LEAD_RE.test(gloss);
    if (definesWord && isSubstantivePlainExplanation(gloss, spec, 4, 3)) {
      return true;
    }
  }

  // Pattern 3a: Inline definition after exam word:
  // e.g. "In plain words, deterministic means enforced in code every single time."
  // e.g. "The exam uses the word deterministic to mean enforced in code, every time."
  const defAfterMatch = after.match(INLINE_DEFINITION_AFTER_RE);
  if (defAfterMatch) {
    const gloss = defAfterMatch[1].replace(/[.!?]+$/, '');
    if (isSubstantivePlainExplanation(gloss, spec, 4, 3)) {
      return true;
    }
  }

  // Pattern 3b: Plain explanation clause followed by "which the exam calls <word>" / "is what the exam calls <word>":
  // e.g. "Code checks run the same rule every time, which the exam calls deterministic."
  const defBeforeMatch = before.match(INLINE_FRAMING_BEFORE_RE);
  if (defBeforeMatch) {
    const plainClause = defBeforeMatch[1];
    if (isSubstantivePlainExplanation(plainClause, spec, 4, 3)) {
      return true;
    }
  }

  return false;
}

/**
 * Finds all exam-word occurrences in a single text slice and annotates whether each
 * occurrence has an adjacent plain-English explanation.
 */
export function findExamWordOccurrencesInText(
  text: string,
  field = 'text',
  patterns: readonly ExamWordPatternSpec[] = EXAM_WORD_PATTERNS
): ExamWordOccurrence[] {
  if (patterns.length === 0) return [];
  const cleanText = stripMarkdownFormatting(text);
  const occurrences: ExamWordOccurrence[] = [];

  for (const spec of patterns) {
    const flags = spec.pattern.flags.includes('g') ? spec.pattern.flags : `${spec.pattern.flags}g`;
    const re = new RegExp(spec.pattern.source, flags);
    let match: RegExpExecArray | null;
    while ((match = re.exec(cleanText)) !== null) {
      if (match[0].length === 0) {
        re.lastIndex += 1;
        continue;
      }
      const start = match.index;
      const end = start + match[0].length;
      const { sentence, offsetStart, offsetEnd } = extractContainingSentence(
        cleanText,
        start,
        end
      );
      occurrences.push({
        word: spec.word,
        matchedText: match[0],
        field,
        hasPlainExplanation: hasAdjacentPlainExplanation(
          sentence,
          offsetStart,
          offsetEnd,
          spec
        ),
        sentence,
      });
    }
  }

  return occurrences;
}

/**
 * Evaluates all learner-facing text slices of a single Lesson against #104/#211's exam-word rule:
 * each exam word in `patterns` (defaulting to `ccar-f`'s five `EXAM_WORD_PATTERNS`) may appear
 * AT MOST ONCE per Lesson, and ONLY next to a plain explanation.
 */
export function evaluateLessonExamWords(
  slices: ReadonlyArray<ExamWordTextSlice>,
  options?: { patterns?: readonly ExamWordPatternSpec[] } | readonly ExamWordPatternSpec[]
): LessonExamWordEvaluation {
  const patterns: readonly ExamWordPatternSpec[] = Array.isArray(options)
    ? options
    : (options && 'patterns' in options && options.patterns !== undefined
        ? options.patterns
        : EXAM_WORD_PATTERNS);

  const occurrences: ExamWordOccurrence[] = [];
  const countsByWord: Record<string, number> = {};
  const orderedWords: string[] = [];
  for (const spec of patterns) {
    if (!(spec.word in countsByWord)) {
      countsByWord[spec.word] = 0;
      orderedWords.push(spec.word);
    }
  }

  if (patterns.length === 0) {
    return {
      ok: true,
      occurrences: [],
      countsByWord: {},
      violations: [],
    };
  }

  for (const slice of slices) {
    if (!slice.text || !slice.text.trim()) continue;
    const found = findExamWordOccurrencesInText(slice.text, slice.field, patterns);
    for (const occ of found) {
      occurrences.push(occ);
      countsByWord[occ.word] = (countsByWord[occ.word] ?? 0) + 1;
    }
  }

  const violations: ExamWordViolation[] = [];

  for (const occ of occurrences) {
    if (!occ.hasPlainExplanation) {
      violations.push({
        word: occ.word,
        reason: 'missing_plain_explanation',
        count: countsByWord[occ.word] ?? 1,
        field: occ.field,
        matchedText: occ.matchedText,
        message: `Exam word "${occ.word}" in ${occ.field} must appear next to a plain-English explanation (for example: "enforced in code, every time (the exam says *${occ.word}*)").`,
      });
    }
  }

  for (const word of orderedWords) {
    const count = countsByWord[word] ?? 0;
    if (count > 1) {
      const secondOcc =
        occurrences.filter((o) => o.word === word)[1] ??
        occurrences.find((o) => o.word === word)!;
      violations.push({
        word,
        reason: 'used_more_than_once',
        count,
        field: secondOcc.field,
        matchedText: secondOcc.matchedText,
        message: `Exam word "${word}" appears ${count} times in the same Lesson (allowed at most once per Lesson, next to a plain-English explanation).`,
      });
    }
  }

  return {
    ok: violations.length === 0,
    occurrences,
    countsByWord,
    violations,
  };
}
