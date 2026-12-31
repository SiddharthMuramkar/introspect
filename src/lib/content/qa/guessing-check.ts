import {
  getDefaultCcarFContract,
  getExamContract,
  hasExamContract,
  type ExamContract,
  type ExamGuessingCap,
  type RateBasedGuessingCap,
} from '@/lib/content/exam-contracts';
import { normalizeExamCode, type ExamCode } from '@/lib/content/exam-registry';
import type { LoadedContentRelease } from '@/lib/content/loader';
import { getMockExamItems } from '@/lib/content/schemas';
import {
  GUESSING_CHECK_MODE,
  LESSON_SET_IDS,
  LESSON_SET_LABELS,
  buildGuessingGateModeMapForRelease,
  lessonSetIdForExamDomain,
  resolveLessonSetIdForTopic,
  resolveReleaseGateMode,
  type LessonSetId,
  type QaGateMode,
} from './gate-config';
import type { QaFinding } from './types';

export const GUESSING_TOPIC_TEST_MAX_CORRECT = 3 as const;
export const GUESSING_MOCK_EXAM_MAX_CORRECT = 20 as const;
export const GUESSING_MOCK_EXAM_CANONICAL_ITEMS = 60 as const;
export const GUESSING_BANK_MAX_RATE = 0.35 as const;

/**
 * Default non-Architect guessing cap policy (used on registered non-`ccar-f` production
 * exams during `publicOnly`/`subset` fallback before their contract lands):
 * - Single-answer forms: `ceil(itemCount * 0.30)`; Lesson sets & bank totals: `30%`.
 * - Multiple-response (`pickCount > 1`): `ceil(1.2 * sum(1 / C(optionCount_i, pickCount_i)))`
 *   per form; `1.2 * meanLuck` on Lesson sets & bank totals.
 */
export const DEFAULT_NON_CCAR_F_GUESSING_CAP: RateBasedGuessingCap = {
  kind: 'rate_based',
  singleAnswerFormMaxRate: 0.3,
  singleAnswerFormRounding: 'ceil',
  singleAnswerBankMaxRate: 0.3,
  multipleResponseCap: {
    averageLuckMultiplier: 1.2,
    rounding: 'ceil',
  },
};

const FLOAT_EPSILON = 1e-9;
const CEIL_EPSILON = 1e-12;

export const BLIND_GUESSING_STRATEGIES = [
  'longest_option',
  'shortest_option',
  'most_joining_punctuation',
  'fewest_absolute_words',
  'authored_position',
] as const;

export type BlindGuessingStrategyId = (typeof BLIND_GUESSING_STRATEGIES)[number];

export const TEXT_GUESSING_STRATEGIES = [
  'longest_option',
  'shortest_option',
  'most_joining_punctuation',
  'fewest_absolute_words',
] as const;

export type TextGuessingStrategyId = (typeof TEXT_GUESSING_STRATEGIES)[number];

export const BLIND_GUESSING_STRATEGY_LABELS: Readonly<Record<BlindGuessingStrategyId, string>> = {
  longest_option: 'Longest option',
  shortest_option: 'Shortest option',
  most_joining_punctuation: 'Most joining punctuation',
  fewest_absolute_words: 'Fewest absolute words',
  authored_position: 'Authored position',
};

export type GuessingQuestionSource =
  | 'topic_test'
  | 'mock_exam'
  | 'lesson_step_check'
  | 'lesson_quiz';

export interface GuessingOption {
  optionId: string;
  text: string;
}

export interface GuessingQuestion {
  questionId: string;
  source: GuessingQuestionSource;
  setId: string;
  shuffled: boolean;
  options: readonly GuessingOption[];
  correctOptionIds: readonly string[];
}

export interface GuessingStrategyScore {
  strategy: BlindGuessingStrategyId;
  applicable: boolean;
  correctCount: number;
  totalCount: number;
  rate: number;
  exceeded: boolean;
}

export type GuessingLimitKind = 'count' | 'rate';

export interface GuessingSetScore {
  setId: string;
  label: string;
  kind: 'topic_test' | 'mock_exam' | 'lesson_set' | 'bank_total';
  itemCount: number;
  stepCheckCount?: number;
  lessonQuizCount?: number;
  shuffled: boolean;
  limitKind: GuessingLimitKind;
  limitCount?: number;
  limitRate?: number;
  gateMode: QaGateMode;
  passed: boolean;
  status: 'pass' | 'warning' | 'blocker';
  rules: GuessingStrategyScore[];
}

/**
 * Local-only per-item diagnostic summary (NEVER emitted in `--safe-aggregate-only`
 * or public CI output; NEVER contains stems, option text, option IDs, keys, or rationales).
 */
export interface LocalGuessingItemDetail {
  questionId: string;
  setId: string;
  source: GuessingQuestionSource;
  matchedStrategies: TextGuessingStrategyId[];
}

export interface GuessingCheckReport {
  topicTests: GuessingSetScore[];
  mockExams: GuessingSetScore[];
  lessonSets: GuessingSetScore[];
  bankTotals: {
    allTopicTests: GuessingSetScore;
    allMockExams: GuessingSetScore;
    allLessonQuestions: GuessingSetScore;
    lessonStepChecks: GuessingSetScore;
    lessonQuizQuestions: GuessingSetScore;
  };
  /** Present ONLY when private content is evaluated locally; stripped in safe-aggregate reports. */
  localItemDetails?: LocalGuessingItemDetail[];
}

export interface GuessingCheckEvaluationResult {
  report: GuessingCheckReport;
  blockers: QaFinding[];
  warnings: QaFinding[];
}

/**
 * Classic extreme / absolute qualifiers that commonly telegraph wrong MCQ distractors.
 * Hyphenated technical compounds (`read-only`, `review-only`) are not absolutes.
 */
const ABSOLUTE_WORDS_RE =
  /(?<![\w-])(?:always|never|only|solely|exclusively|every|everything|none|nothing|completely|entirely|totally|universally|impossible|unconditionally|guarantee[sd]?|forever|everywhere|nowhere)(?![\w-])/gi;

/** Inline code spans are technical copy, not prose style, so their punctuation never counts. */
const INLINE_CODE_RE = /(`+)[\s\S]*?\1/g;

/**
 * Measures the length a Learner sees: Markdown syntax is dropped and YAML line-folding
 * is normalized so neither distorts character counts.
 */
export function measureOptionLength(text: string): number {
  return text
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1')
    .replace(/\*\*(\S[^*]*)\*\*/g, '$1')
    .replace(/`/g, '')
    .trim()
    .replace(/\s+/g, ' ').length;
}

/**
 * Counts clause-joining punctuation marks that compound overly hedged or detailed options:
 * commas, semicolons, prose colons (`word: `), em/en/double/spaced dashes (`—`, `–`, ` -- `, ` - `),
 * parenthetical openings, and spaced slash/plus joiners (` / `, ` + `).
 *
 * Technical copy is excluded: inline code spans, hyphenated compounds (`multi-agent`), URLs,
 * CLI flags (`--output-format`), calls and permission specs (`fn(a, b)`, `Read(.env)`),
 * thousands separators (`3,000`), and number ranges (`1–2`).
 */
export function countJoiningPunctuation(text: string): number {
  const prose = text
    .replace(INLINE_CODE_RE, 'code')
    // Calls and permission specs: drop the whole `(…)` so inner commas do not count either
    .replace(/(?<=\w)\([^()]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!prose) return 0;

  const count = (re: RegExp): number => (prose.match(re) ?? []).length;
  return (
    // Commas and semicolons, except thousands separators
    count(/;|,(?!\d{3}(?!\d))|(?<!\d),/g) +
    // Prose colons (e.g. "Step 1: ..."), avoiding URLs (`://`) and compact literals (`a:b`)
    count(/[^\s/:]:(?=\s)/g) +
    // Em-dash, en-dash (except number ranges), or spaced ASCII hyphen clause joiners
    count(/—|(?<!\d)–|–(?!\d)|(?<=\s)--?(?=\s)/g) +
    // Parenthetical clauses (count the opening paren once per parenthetical)
    count(/(?<!\w)\(/g) +
    // Spaced slash or plus compound joiners
    count(/(?<=\s)[/+](?=\s)/g)
  );
}

/**
 * Counts occurrences of absolute qualifier words (case-insensitive whole-word matches).
 */
export function countAbsoluteWords(text: string): number {
  return (text.match(ABSOLUTE_WORDS_RE) ?? []).length;
}

function binomial(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  const r = Math.min(k, n - k);
  let res = 1;
  for (let i = 1; i <= r; i++) {
    res = (res * (n - r + i)) / i;
  }
  return res;
}

/**
 * Random-guessing luck probability `1 / C(optionCount, pickCount)` for one question.
 */
export function computeQuestionRandomLuck(optionCount: number, pickCount: number): number {
  if (optionCount <= 0 || pickCount <= 0 || pickCount > optionCount) return 0;
  const ways = binomial(optionCount, pickCount);
  return ways > 0 ? 1 / ways : 0;
}

export interface ComputedGuessingLimit {
  limitKind: GuessingLimitKind;
  limitCount?: number;
  limitRate?: number;
  hasMultipleResponse: boolean;
  meanLuck: number;
}

/**
 * Computes the effective guessing cap for a question set from an Exam contract's
 * `ExamGuessingCap`:
 * - `legacy_ccar_f` (Architect Foundations): exact legacy caps unchanged (`3` per Topic Test;
 *   `20` on 60-item Mock Exam; `20/60` rate on partial Mock Exams; `35%` on Lesson sets & banks).
 * - `rate_based` (non-Architect courses):
 *   - Per-form count cap (Topic Tests, full or partial Mock Exams):
 *     - Single-answer: `ceil(itemCount * singleAnswerFormMaxRate)` (e.g., `3`/8, `21`/70).
 *     - Multiple-response (`pickCount > 1` on any item when `multipleResponseCap` is set):
 *       `ceil(multiplier * sum(1 / C(optionCount_i, pickCount_i)))` = `ceil(itemCount * multiplier * meanLuck)`.
 *   - Rate cap (Lesson sets and bank totals):
 *     - Single-answer: `singleAnswerBankMaxRate` (`30%`).
 *     - Multiple-response (`pickCount > 1` on any item when `multipleResponseCap` is set):
 *       `multiplier * meanLuck` (`1.2 * meanLuck`).
 */
export function computeGuessingCapForSet(params: {
  kind: GuessingSetScore['kind'];
  questions: ReadonlyArray<Pick<GuessingQuestion, 'options' | 'correctOptionIds'>>;
  guessingCap: ExamGuessingCap;
}): ComputedGuessingLimit {
  const { kind, questions, guessingCap } = params;
  const itemCount = questions.length;
  let sumLuck = 0;
  let hasMultipleResponse = false;

  for (const q of questions) {
    const pickCount = q.correctOptionIds.length;
    if (pickCount > 1) hasMultipleResponse = true;
    sumLuck += computeQuestionRandomLuck(q.options.length, pickCount);
  }
  const meanLuck = itemCount > 0 ? sumLuck / itemCount : 0;

  if (guessingCap.kind === 'legacy_ccar_f') {
    if (kind === 'topic_test') {
      return {
        limitKind: 'count',
        limitCount: guessingCap.topicTestMaxCorrect,
        hasMultipleResponse,
        meanLuck,
      };
    }
    if (kind === 'mock_exam') {
      if (itemCount === guessingCap.mockExamCanonicalItems) {
        return {
          limitKind: 'count',
          limitCount: guessingCap.mockExamMaxCorrect,
          hasMultipleResponse,
          meanLuck,
        };
      }
      return {
        limitKind: 'rate',
        limitRate: guessingCap.mockExamSmallerFormMaxRate,
        hasMultipleResponse,
        meanLuck,
      };
    }
    return {
      limitKind: 'rate',
      limitRate: guessingCap.bankAndLessonSetMaxRate,
      hasMultipleResponse,
      meanLuck,
    };
  }

  const useMultiResponseFormula =
    hasMultipleResponse && guessingCap.multipleResponseCap !== null;

  if (kind === 'topic_test' || kind === 'mock_exam') {
    if (itemCount === 0) {
      return {
        limitKind: 'count',
        limitCount: 0,
        hasMultipleResponse,
        meanLuck,
      };
    }
    if (useMultiResponseFormula) {
      const multiplier = guessingCap.multipleResponseCap!.averageLuckMultiplier;
      return {
        limitKind: 'count',
        limitCount: Math.ceil(multiplier * sumLuck - CEIL_EPSILON),
        hasMultipleResponse,
        meanLuck,
      };
    }
    return {
      limitKind: 'count',
      limitCount: Math.ceil(itemCount * guessingCap.singleAnswerFormMaxRate - CEIL_EPSILON),
      hasMultipleResponse,
      meanLuck,
    };
  }

  if (useMultiResponseFormula) {
    const multiplier = guessingCap.multipleResponseCap!.averageLuckMultiplier;
    return {
      limitKind: 'rate',
      limitRate: multiplier * meanLuck,
      hasMultipleResponse,
      meanLuck,
    };
  }
  return {
    limitKind: 'rate',
    limitRate: guessingCap.singleAnswerBankMaxRate,
    hasMultipleResponse,
    meanLuck,
  };
}

function computeOptionMetric(text: string, strategy: TextGuessingStrategyId): number {
  switch (strategy) {
    case 'longest_option':
      return measureOptionLength(text);
    case 'shortest_option':
      return -measureOptionLength(text);
    case 'most_joining_punctuation':
      return countJoiningPunctuation(text);
    case 'fewest_absolute_words':
      return -countAbsoluteWords(text);
  }
}

/**
 * Deterministically computes the expected blind-guessing score in `[0, 1]` for a single
 * question under a text-based blind strategy, breaking ties uniformly at random.
 *
 * - For single-choice questions (`k = 1`): if the key is uniquely best, returns `1`;
 *   if the key is among `t` tied winners, returns `1 / t`; otherwise returns `0`.
 * - For multi-select questions (`k > 1`): selects all options strictly above the k-th
 *   threshold plus `r` uniformly at random from the boundary tie group `T`; returns
 *   `1 / C(|T|, r)` iff all strictly-better options are correct and `r` of `T` are correct.
 *
 * Completely invariant under option shuffling.
 */
export function scoreQuestionByStrategy(
  question: GuessingQuestion,
  strategy: TextGuessingStrategyId
): number {
  const { options, correctOptionIds } = question;
  const k = correctOptionIds.length;
  if (options.length === 0 || k === 0 || k > options.length) {
    return 0;
  }

  const correctSet = new Set(correctOptionIds);
  const scored = options.map((opt) => ({
    optionId: opt.optionId,
    isCorrect: correctSet.has(opt.optionId),
    metric: computeOptionMetric(opt.text, strategy),
  }));

  // Sort descending by strategy preference (higher metric = preferred by rule)
  scored.sort((a, b) => b.metric - a.metric);

  const thresholdMetric = scored[k - 1].metric;
  const strictlyBetter = scored.filter((s) => s.metric > thresholdMetric);
  const tiedBoundary = scored.filter((s) => s.metric === thresholdMetric);

  // Every strictly preferred option must be correct for an exact match
  if (strictlyBetter.some((s) => !s.isCorrect)) {
    return 0;
  }

  const neededFromTie = k - strictlyBetter.length;
  const correctInTie = tiedBoundary.filter((s) => s.isCorrect).length;
  if (correctInTie !== neededFromTie) {
    return 0;
  }

  const ways = binomial(tiedBoundary.length, neededFromTie);
  return ways > 0 ? 1 / ways : 0;
}

/** Every way to pick `size` of the first `count` positions, as sorted index lists. */
function positionSubsets(count: number, size: number, from = 0): number[][] {
  if (size === 0) return [[]];
  const subsets: number[][] = [];
  for (let first = from; first <= count - size; first++) {
    for (const rest of positionSubsets(count, size - 1, first + 1)) {
      subsets.push([first, ...rest]);
    }
  }
  return subsets;
}

/**
 * Scores the best fixed authored-position strategy across an unshuffled question set
 * ("always pick option 1", or for pick-two questions "always pick options 1 and 2").
 * A question counts only on an exact match, the same way ConceptChecks are graded.
 */
export function scoreSetByAuthoredPosition(
  questions: ReadonlyArray<GuessingQuestion>
): number {
  const bySelectCount = new Map<number, GuessingQuestion[]>();
  for (const q of questions) {
    const k = q.correctOptionIds.length;
    if (k === 0 || k > q.options.length) continue;
    bySelectCount.set(k, [...(bySelectCount.get(k) ?? []), q]);
  }

  let total = 0;
  for (const [k, group] of bySelectCount) {
    const maxOptions = Math.max(...group.map((q) => q.options.length));
    const scores = positionSubsets(maxOptions, k).map(
      (positions) =>
        group.filter((q) =>
          positions.every((pos) => {
            const option = q.options[pos];
            return option !== undefined && q.correctOptionIds.includes(option.optionId);
          })
        ).length
    );
    total += Math.max(...scores);
  }
  return total;
}

function roundScore(value: number): number {
  return Number(value.toFixed(2));
}

function roundRate(value: number): number {
  return Number(value.toFixed(4));
}

export interface EvaluateQuestionSetParams {
  setId: string;
  label: string;
  kind: GuessingSetScore['kind'];
  questions: ReadonlyArray<GuessingQuestion>;
  shuffled: boolean;
  limitKind: GuessingLimitKind;
  limitCount?: number;
  limitRate?: number;
  gateMode: QaGateMode;
  stepCheckCount?: number;
  lessonQuizCount?: number;
}

function isExceeded(
  rawScore: number,
  totalCount: number,
  limitKind: GuessingLimitKind,
  limitCount: number | undefined,
  limitRate: number | undefined
): boolean {
  if (totalCount === 0) return false;
  if (limitKind === 'count' && limitCount !== undefined) {
    return rawScore > limitCount + FLOAT_EPSILON;
  }
  if (limitRate !== undefined) {
    return rawScore / totalCount > limitRate + FLOAT_EPSILON;
  }
  return false;
}

/**
 * Pure deterministic evaluator for any collection of questions (one Topic Test,
 * one Mock Exam, one Lesson set, or a bank-wide rollup).
 */
export function evaluateQuestionSet(params: EvaluateQuestionSetParams): GuessingSetScore {
  const {
    setId,
    label,
    kind,
    questions,
    shuffled,
    limitKind,
    limitCount,
    limitRate,
    gateMode,
    stepCheckCount,
    lessonQuizCount,
  } = params;
  const totalCount = questions.length;
  const rules: GuessingStrategyScore[] = [];

  for (const strategy of TEXT_GUESSING_STRATEGIES) {
    let rawScore = 0;
    for (const q of questions) {
      rawScore += scoreQuestionByStrategy(q, strategy);
    }
    const rawRate = totalCount > 0 ? rawScore / totalCount : 0;
    const exceeded = isExceeded(rawScore, totalCount, limitKind, limitCount, limitRate);
    rules.push({
      strategy,
      applicable: true,
      correctCount: roundScore(rawScore),
      totalCount,
      rate: roundRate(rawRate),
      exceeded,
    });
  }

  if (shuffled) {
    rules.push({
      strategy: 'authored_position',
      applicable: false,
      correctCount: 0,
      totalCount,
      rate: 0,
      exceeded: false,
    });
  } else {
    const bestScore = scoreSetByAuthoredPosition(questions);
    const rawRate = totalCount > 0 ? bestScore / totalCount : 0;
    const exceeded = isExceeded(bestScore, totalCount, limitKind, limitCount, limitRate);
    rules.push({
      strategy: 'authored_position',
      applicable: true,
      correctCount: roundScore(bestScore),
      totalCount,
      rate: roundRate(rawRate),
      exceeded,
    });
  }

  const anyExceeded = rules.some((r) => r.applicable && r.exceeded);
  const status: GuessingSetScore['status'] = !anyExceeded
    ? 'pass'
    : gateMode === 'blocker'
      ? 'blocker'
      : 'warning';

  return {
    setId,
    label,
    kind,
    itemCount: totalCount,
    ...(stepCheckCount !== undefined ? { stepCheckCount } : {}),
    ...(lessonQuizCount !== undefined ? { lessonQuizCount } : {}),
    shuffled,
    limitKind,
    ...(limitCount !== undefined ? { limitCount } : {}),
    ...(limitRate !== undefined ? { limitRate: roundRate(limitRate) } : {}),
    gateMode,
    passed: !anyExceeded,
    status,
    rules,
  };
}

function buildFindingForExceededRule(
  setScore: GuessingSetScore,
  rule: GuessingStrategyScore
): QaFinding {
  const severity = setScore.gateMode;
  const code =
    setScore.kind === 'topic_test'
      ? 'GUESSING_CHECK_TOPIC_TEST_EXCEEDED'
      : setScore.kind === 'mock_exam'
        ? 'GUESSING_CHECK_MOCK_EXAM_EXCEEDED'
        : setScore.kind === 'lesson_set'
          ? 'GUESSING_CHECK_LESSON_SET_EXCEEDED'
          : 'GUESSING_CHECK_BANK_EXCEEDED';

  const targetType: QaFinding['targetType'] =
    setScore.kind === 'topic_test'
      ? 'topic_test'
      : setScore.kind === 'mock_exam'
        ? 'mock_exam'
        : 'course';

  const pct = (rule.rate * 100).toFixed(1);
  const formatLimitRatePct = (rate: number): string => {
    const pctVal = rate * 100;
    const roundedInt = Math.round(pctVal);
    if (Math.abs(pctVal - roundedInt) < 0.05) {
      return `${roundedInt}%`;
    }
    if (
      Math.abs(rate - GUESSING_MOCK_EXAM_MAX_CORRECT / GUESSING_MOCK_EXAM_CANONICAL_ITEMS) < 1e-4
    ) {
      return '33%';
    }
    return `${pctVal.toFixed(1)}%`;
  };
  const limitDescription =
    setScore.limitKind === 'count' && setScore.limitCount !== undefined
      ? setScore.kind === 'mock_exam'
        ? `${setScore.limitCount}/${setScore.itemCount}`
        : `${setScore.limitCount}`
      : formatLimitRatePct(setScore.limitRate ?? GUESSING_BANK_MAX_RATE);

  // Strictly safe message: form/set ID, strategy name, numeric counts/rates ONLY (zero graded text or option IDs)
  return {
    code,
    severity,
    category: 'guessing',
    targetType,
    targetId: setScore.setId,
    message: `Blind guessing rule "${rule.strategy}" scored ${rule.correctCount}/${rule.totalCount} (${pct}%) on ${setScore.kind} "${setScore.setId}", exceeding limit of ${limitDescription}`,
    detail: {
      setId: setScore.setId,
      kind: setScore.kind,
      strategy: rule.strategy,
      correctCount: rule.correctCount,
      totalCount: rule.totalCount,
      rate: rule.rate,
      ...(setScore.limitCount !== undefined ? { limitCount: setScore.limitCount } : {}),
      ...(setScore.limitRate !== undefined ? { limitRate: setScore.limitRate } : {}),
      gateMode: setScore.gateMode,
    },
  };
}

function collectLocalItemDetails(
  questions: ReadonlyArray<GuessingQuestion>
): LocalGuessingItemDetail[] {
  const details: LocalGuessingItemDetail[] = [];
  for (const q of questions) {
    const matchedStrategies: TextGuessingStrategyId[] = [];
    for (const strategy of TEXT_GUESSING_STRATEGIES) {
      // Flag items where the blind strategy uniquely selects the answer (score === 1)
      if (scoreQuestionByStrategy(q, strategy) >= 1 - FLOAT_EPSILON) {
        matchedStrategies.push(strategy);
      }
    }
    if (matchedStrategies.length > 0) {
      details.push({
        questionId: q.questionId,
        setId: q.setId,
        source: q.source,
        matchedStrategies,
      });
    }
  }
  return details;
}

export interface EvaluateReleaseGuessingChecksOptions {
  releaseMode?: boolean;
  gateModeOverrides?: Readonly<Record<string, QaGateMode>>;
  /**
   * Optional explicit gate mode map (e.g., partial mode map in tests).
   * - For `ccar-f`, defaults to `GUESSING_CHECK_MODE`.
   * - For non-Architect courses, defaults to the manifest/syllabus-driven map with every loaded
   *   Exam Domain Lesson set, Topic Test, Mock Exam, and bank total set to `'blocker'` (or
   *   `'warning'` on contract-less non-release fallback).
   * - For non-Architect full-syllabus releases with a contract (excluding `subset` and
   *   `publishedBeforeChecks`), keys omitted from a partial map fail closed to `'blocker'`
   *   even when `releaseMode` is false (honoring `gateModeOverrides`).
   */
  gateModeMap?: Readonly<Record<string, QaGateMode>>;
  /**
   * Optional server-only Exam contract. When omitted (`undefined`), auto-resolved from
   * `(loaded.syllabus.exam_code, loaded.syllabus.exam_guide_version)`. Pass `null` explicitly
   * for contract-less non-release fallback (non-Architect caps in warning mode).
   */
  contract?: ExamContract | null;
  includeLocalItemDetails?: boolean;
  publishedBeforeChecks?: boolean;
}

/**
 * Evaluates all blind guessing strategies across every Topic Test, Mock Exam, Lesson
 * set (step checks + Lesson Quiz questions), and bank-wide totals in a loaded release.
 */
export function evaluateReleaseGuessingChecks(
  loaded: LoadedContentRelease,
  options?: EvaluateReleaseGuessingChecksOptions
): GuessingCheckEvaluationResult {
  let examCode: ExamCode | null = null;
  try {
    examCode = normalizeExamCode(loaded.syllabus.exam_code);
  } catch {
    examCode = null;
  }
  const isCcarF = examCode === 'ccar-f';
  const guideVersion = loaded.syllabus.exam_guide_version.trim();
  const contract: ExamContract | null =
    options && 'contract' in options
      ? (options.contract ?? null)
      : examCode && hasExamContract(examCode, guideVersion)
        ? getExamContract(examCode, guideVersion)
        : null;

  const guessingCap: ExamGuessingCap = contract
    ? contract.guessingCap
    : isCcarF
      ? getDefaultCcarFContract().guessingCap
      : DEFAULT_NON_CCAR_F_GUESSING_CAP;

  const isContractlessFallback = !isCcarF && contract === null && !options?.releaseMode;
  const effectiveGateModeMap =
    options?.gateModeMap ??
    (isCcarF
      ? GUESSING_CHECK_MODE
      : buildGuessingGateModeMapForRelease(loaded, {
          isCcarF: false,
          defaultMode: isContractlessFallback ? 'warning' : 'blocker',
        }));
  const failClosedOnMissingKey = !isCcarF && !isContractlessFallback;

  const gateModeFor = (setId: string): QaGateMode =>
    resolveReleaseGateMode(effectiveGateModeMap, setId, {
      syllabusScope: loaded.syllabus.syllabus_scope,
      releaseMode: options?.releaseMode,
      overrides: options?.gateModeOverrides,
      publishedBeforeChecks: options?.publishedBeforeChecks,
      failClosedOnMissingKey,
    });

  // 1. Topic Tests (shuffled at runtime; cap derived from Exam contract)
  const topicTestScores: GuessingSetScore[] = [];
  const allTopicTestQuestions: GuessingQuestion[] = [];
  for (const tt of loaded.topicTests) {
    const questions: GuessingQuestion[] = tt.items
      .filter((item) => item.status === 'active')
      .map((item) => ({
        questionId: item.item_id,
        source: 'topic_test',
        setId: tt.form_id,
        shuffled: true,
        options: item.options.map((o) => ({
          optionId: o.option_id,
          text: o.text_markdown,
        })),
        correctOptionIds:
          item.answer_key.correct_option_ids ?? [item.answer_key.correct_option_id],
      }));
    allTopicTestQuestions.push(...questions);
    const cap = computeGuessingCapForSet({ kind: 'topic_test', questions, guessingCap });

    topicTestScores.push(
      evaluateQuestionSet({
        setId: tt.form_id,
        label: tt.form_id,
        kind: 'topic_test',
        questions,
        shuffled: true,
        limitKind: cap.limitKind,
        limitCount: cap.limitCount,
        limitRate: cap.limitRate,
        gateMode: gateModeFor(tt.form_id),
      })
    );
  }

  // 2. Mock Exams (shuffled at runtime; supports both Scenario-grouped and flat items; cap derived from Exam contract)
  const mockExamScores: GuessingSetScore[] = [];
  const allMockExamQuestions: GuessingQuestion[] = [];
  for (const mock of loaded.mockExams) {
    const questions: GuessingQuestion[] = [];
    for (const item of getMockExamItems(mock)) {
      if (item.status !== 'active') continue;
      questions.push({
        questionId: item.item_id,
        source: 'mock_exam',
        setId: mock.form_id,
        shuffled: true,
        options: item.options.map((o) => ({
          optionId: o.option_id,
          text: o.text_markdown,
        })),
        correctOptionIds:
          item.answer_key.correct_option_ids ?? [item.answer_key.correct_option_id],
      });
    }
    allMockExamQuestions.push(...questions);
    const cap = computeGuessingCapForSet({ kind: 'mock_exam', questions, guessingCap });

    mockExamScores.push(
      evaluateQuestionSet({
        setId: mock.form_id,
        label: mock.form_id,
        kind: 'mock_exam',
        questions,
        shuffled: true,
        limitKind: cap.limitKind,
        limitCount: cap.limitCount,
        limitRate: cap.limitRate,
        gateMode: gateModeFor(mock.form_id),
      })
    );
  }

  // 3. Lesson questions (step checks + Lesson Quiz questions). The server shuffles their options
  //    when it opens them (#105), so authored position does not apply.
  //    - `ccar-f`: keeps its 7 canonical Lesson sets untouched.
  //    - Non-Architect courses: groups by Exam Domain from syllabus (never `'lessons_other'`).
  const lessonSetBuckets = new Map<
    string,
    { label: string; stepChecks: GuessingQuestion[]; quizzes: GuessingQuestion[] }
  >();
  const topicToDomainId = new Map(
    loaded.syllabus.topics.map((t) => [t.topic_id.trim(), t.domain_id.trim()] as const)
  );
  const tsToDomainId = new Map(
    loaded.syllabus.task_statements.map((ts) => [ts.task_statement_id.trim(), ts.domain_id.trim()] as const)
  );
  const domainTitleById = new Map(
    loaded.syllabus.exam_domains.map((d) => [d.domain_id.trim(), d.title] as const)
  );

  if (isCcarF) {
    for (const setId of LESSON_SET_IDS) {
      lessonSetBuckets.set(setId, {
        label: LESSON_SET_LABELS[setId],
        stepChecks: [],
        quizzes: [],
      });
    }
  } else {
    const orderedDomains = [...loaded.syllabus.exam_domains].sort(
      (a, b) => a.display_order - b.display_order
    );
    for (const domain of orderedDomains) {
      const setId = lessonSetIdForExamDomain(domain.domain_id);
      lessonSetBuckets.set(setId, {
        label: domain.title,
        stepChecks: [],
        quizzes: [],
      });
    }
  }

  const allStepChecks: GuessingQuestion[] = [];
  const allQuizQuestions: GuessingQuestion[] = [];

  for (const bundle of loaded.lessons) {
    const lesson = bundle.sharedCopy?.effectiveLesson ?? bundle.lesson;
    const quizIds = new Set(lesson.quiz_asset_ids);
    let resolvedSetId: LessonSetId | string;
    let resolvedLabel: string;

    if (isCcarF) {
      resolvedSetId = resolveLessonSetIdForTopic(lesson.topic_id) ?? 'lessons_other';
      resolvedLabel =
        resolvedSetId in LESSON_SET_LABELS
          ? LESSON_SET_LABELS[resolvedSetId as LessonSetId]
          : resolvedSetId;
    } else {
      const domainId =
        topicToDomainId.get(lesson.topic_id.trim()) ??
        (lesson.task_statement_ids[0]
          ? tsToDomainId.get(lesson.task_statement_ids[0].trim())
          : undefined) ??
        loaded.syllabus.exam_domains[0]?.domain_id.trim() ??
        lesson.topic_id.trim();
      resolvedSetId = lessonSetIdForExamDomain(domainId);
      resolvedLabel = domainTitleById.get(domainId) ?? domainId;
    }

    if (!lessonSetBuckets.has(resolvedSetId)) {
      lessonSetBuckets.set(resolvedSetId, {
        label: resolvedLabel,
        stepChecks: [],
        quizzes: [],
      });
    }
    const bucket = lessonSetBuckets.get(resolvedSetId)!;

    for (const loadedAsset of bundle.assets) {
      const asset = loadedAsset.asset;
      if (asset.widget_kind !== 'concept_check') continue;
      const isQuiz = quizIds.has(asset.asset_id) || Boolean(asset.twin_of_asset_id);
      const q: GuessingQuestion = {
        questionId: asset.asset_id,
        source: isQuiz ? 'lesson_quiz' : 'lesson_step_check',
        setId: resolvedSetId,
        shuffled: true,
        options: asset.options.map((o) => ({
          optionId: o.option_id,
          text: o.label,
        })),
        correctOptionIds: asset.server_only.correct_option_ids,
      };
      if (isQuiz) {
        bucket.quizzes.push(q);
        allQuizQuestions.push(q);
      } else {
        bucket.stepChecks.push(q);
        allStepChecks.push(q);
      }
    }
  }

  const lessonSetScores: GuessingSetScore[] = [];
  for (const [setId, bucket] of lessonSetBuckets.entries()) {
    const combined = [...bucket.stepChecks, ...bucket.quizzes];
    if (combined.length === 0) continue;
    const cap = computeGuessingCapForSet({
      kind: 'lesson_set',
      questions: combined,
      guessingCap,
    });
    lessonSetScores.push(
      evaluateQuestionSet({
        setId,
        label: bucket.label,
        kind: 'lesson_set',
        questions: combined,
        shuffled: true,
        limitKind: cap.limitKind,
        limitCount: cap.limitCount,
        limitRate: cap.limitRate,
        gateMode: gateModeFor(setId),
        stepCheckCount: bucket.stepChecks.length,
        lessonQuizCount: bucket.quizzes.length,
      })
    );
  }

  // 4. Per-exam bank-wide totals (no cross-exam pooling; cap derived from Exam contract)
  const allLessonQuestionsList = [...allStepChecks, ...allQuizQuestions];

  const allTopicTestsCap = computeGuessingCapForSet({
    kind: 'bank_total',
    questions: allTopicTestQuestions,
    guessingCap,
  });
  const allTopicTestsScore = evaluateQuestionSet({
    setId: 'all_topic_tests',
    label: 'All Topic Tests',
    kind: 'bank_total',
    questions: allTopicTestQuestions,
    shuffled: true,
    limitKind: allTopicTestsCap.limitKind,
    limitCount: allTopicTestsCap.limitCount,
    limitRate: allTopicTestsCap.limitRate,
    gateMode: gateModeFor('all_topic_tests'),
  });

  const allMockExamsCap = computeGuessingCapForSet({
    kind: 'bank_total',
    questions: allMockExamQuestions,
    guessingCap,
  });
  const allMockExamsScore = evaluateQuestionSet({
    setId: 'all_mock_exams',
    label: 'All Mock Exams',
    kind: 'bank_total',
    questions: allMockExamQuestions,
    shuffled: true,
    limitKind: allMockExamsCap.limitKind,
    limitCount: allMockExamsCap.limitCount,
    limitRate: allMockExamsCap.limitRate,
    gateMode: gateModeFor('all_mock_exams'),
  });

  const allLessonQuestionsCap = computeGuessingCapForSet({
    kind: 'bank_total',
    questions: allLessonQuestionsList,
    guessingCap,
  });
  const allLessonQuestionsScore = evaluateQuestionSet({
    setId: 'all_lesson_questions',
    label: 'All Lesson Questions',
    kind: 'bank_total',
    questions: allLessonQuestionsList,
    shuffled: true,
    limitKind: allLessonQuestionsCap.limitKind,
    limitCount: allLessonQuestionsCap.limitCount,
    limitRate: allLessonQuestionsCap.limitRate,
    gateMode: gateModeFor('all_lesson_questions'),
    stepCheckCount: allStepChecks.length,
    lessonQuizCount: allQuizQuestions.length,
  });

  // Informational breakdowns of the enforced `all_lesson_questions` total: never blockers.
  const lessonStepChecksCap = computeGuessingCapForSet({
    kind: 'bank_total',
    questions: allStepChecks,
    guessingCap,
  });
  const lessonStepChecksScore = evaluateQuestionSet({
    setId: 'lesson_step_checks',
    label: 'Lesson Step Checks',
    kind: 'bank_total',
    questions: allStepChecks,
    shuffled: true,
    limitKind: lessonStepChecksCap.limitKind,
    limitCount: lessonStepChecksCap.limitCount,
    limitRate: lessonStepChecksCap.limitRate,
    gateMode: 'warning',
  });

  const lessonQuizQuestionsCap = computeGuessingCapForSet({
    kind: 'bank_total',
    questions: allQuizQuestions,
    guessingCap,
  });
  const lessonQuizQuestionsScore = evaluateQuestionSet({
    setId: 'lesson_quiz_questions',
    label: 'Lesson Quiz Questions',
    kind: 'bank_total',
    questions: allQuizQuestions,
    shuffled: true,
    limitKind: lessonQuizQuestionsCap.limitKind,
    limitCount: lessonQuizQuestionsCap.limitCount,
    limitRate: lessonQuizQuestionsCap.limitRate,
    gateMode: 'warning',
  });

  // 5. Emit QaFindings (warnings vs blockers per resolved gate mode)
  const blockers: QaFinding[] = [];
  const warnings: QaFinding[] = [];

  const enforcedSets: GuessingSetScore[] = [
    ...topicTestScores,
    ...mockExamScores,
    ...lessonSetScores,
    ...(allTopicTestQuestions.length > 0 ? [allTopicTestsScore] : []),
    ...(allMockExamQuestions.length > 0 ? [allMockExamsScore] : []),
    ...(allLessonQuestionsList.length > 0 ? [allLessonQuestionsScore] : []),
  ];

  for (const setScore of enforcedSets) {
    for (const rule of setScore.rules) {
      if (!rule.applicable || !rule.exceeded) continue;
      const finding = buildFindingForExceededRule(setScore, rule);
      if (finding.severity === 'blocker') {
        blockers.push(finding);
      } else {
        warnings.push(finding);
      }
    }
  }

  const report: GuessingCheckReport = {
    topicTests: topicTestScores,
    mockExams: mockExamScores,
    lessonSets: lessonSetScores,
    bankTotals: {
      allTopicTests: allTopicTestsScore,
      allMockExams: allMockExamsScore,
      allLessonQuestions: allLessonQuestionsScore,
      lessonStepChecks: lessonStepChecksScore,
      lessonQuizQuestions: lessonQuizQuestionsScore,
    },
    ...(options?.includeLocalItemDetails
      ? {
          localItemDetails: collectLocalItemDetails(
            [...allTopicTestQuestions, ...allMockExamQuestions, ...allLessonQuestionsList]
          ),
        }
      : {}),
  };

  return { report, blockers, warnings };
}
