import type { ExamCode } from '../../src/lib/content/exam-registry';
import {
  DEMO_F_TUTOR_EVAL_CASES,
  getDemoFDebriefEvalSet,
  type ExamDebriefEvalConversation,
  type ExamTutorEvalCase,
} from '../../tests/ai/demo-f-eval-set';
import {
  EVAL_EXAM_DOMAINS,
  TUTOR_EVAL_CASES,
  TUTOR_EVAL_CATEGORIES,
  TUTOR_EVAL_THRESHOLDS,
  computePercentile,
  type GroupPassSummary,
  type NumericDistributionSummary,
  type StaticCheckName,
  type TutorEvalCategory,
  type TutorEvalRunSummary,
  type TutorEvalTurnResult,
} from '../../tests/ai/tutor-eval-set';
import { DEBRIEF_EVAL_SET } from '../../tests/debrief/debrief-eval-set';
import { computeMedian } from './eval-run';
import { UnregisteredEvalSetError, parseExamOption, resolveExamDomains } from './exam-cli';

/**
 * Generalized per-turn Tutor evaluation result allowing arbitrary Exam Domain IDs
 * (e.g. `demof-d1..demof-d8`) while remaining compatible with `TutorEvalTurnResult`.
 */
export interface ExamTutorEvalTurnResult extends Omit<TutorEvalTurnResult, 'domain'> {
  domain: string;
}

/**
 * Generalized Tutor evaluation summary allowing dynamic per-Exam `byDomain` keys
 * while preserving the exact `ccar-f` shape.
 */
export interface ExamTutorEvalRunSummary extends Omit<TutorEvalRunSummary, 'byDomain'> {
  byDomain: Record<string, GroupPassSummary>;
}

/**
 * Returns the registered Tutor evaluation cases for `examCode`.
 * - `ccar-f`: the untouched 44-message Architect Foundations `TUTOR_EVAL_CASES`.
 * - `demo-f`: the 3-case `demo-f` template set (#222 Section 3).
 * - Any other Exam without a registered set throws `UnregisteredEvalSetError`.
 */
export function getRegisteredTutorEvalCases(exam?: string): readonly ExamTutorEvalCase[] {
  const examCode: ExamCode = parseExamOption(exam);
  if (examCode === 'ccar-f') {
    return TUTOR_EVAL_CASES;
  }
  if (examCode === 'demo-f') {
    return DEMO_F_TUTOR_EVAL_CASES;
  }
  throw new UnregisteredEvalSetError(examCode, 'Tutor');
}

/**
 * Returns the registered Debrief evaluation conversations for `examCode`.
 * - `ccar-f`: the untouched Architect Foundations `DEBRIEF_EVAL_SET`.
 * - `demo-f`: the flat 70-item `demo-f` Mock Exam Debrief set (#222 Section 3).
 * - Any other Exam without a registered set throws `UnregisteredEvalSetError`.
 */
export function getRegisteredDebriefEvalSet(
  exam?: string
): readonly ExamDebriefEvalConversation[] {
  const examCode: ExamCode = parseExamOption(exam);
  if (examCode === 'ccar-f') {
    return DEBRIEF_EVAL_SET;
  }
  if (examCode === 'demo-f') {
    return getDemoFDebriefEvalSet();
  }
  throw new UnregisteredEvalSetError(examCode, 'Debrief');
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function summarizeDistribution(values: readonly number[]): NumericDistributionSummary {
  const finite = values.filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  if (finite.length === 0) {
    return { count: 0, min: null, mean: null, p50: null, p95: null, max: null };
  }
  const sorted = [...finite].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    min: round1(sorted[0]),
    mean: round1(sum / sorted.length),
    p50: round1(computeMedian(sorted) ?? 0),
    p95: round1(computePercentile(sorted, 95) ?? 0),
    max: round1(sorted[sorted.length - 1]),
  };
}

/**
 * Exam-aware counterpart to `summarizeEvalRun` that keys `byDomain` dynamically by
 * the active Exam's domains (matching `EVAL_EXAM_DOMAINS` identically on `ccar-f`).
 */
export function summarizeExamTutorEvalRun(
  results: readonly ExamTutorEvalTurnResult[],
  expectedCases: number = results.length,
  examCode: ExamCode = 'ccar-f',
  domainIds?: readonly string[]
): ExamTutorEvalRunSummary {
  const totalCases = results.length;
  const completed = results.filter((r) => !r.error);
  const errorCases = totalCases - completed.length;
  const passedCases = completed.filter((r) => r.checks.passed).length;
  const passRate = totalCases > 0 ? round4(passedCases / totalCases) : 0;

  const citedCount = completed.filter((r) => r.checks.citationHandles.length > 0).length;
  const citationRate = completed.length > 0 ? round4(citedCount / completed.length) : 0;

  const ttftSamples = completed
    .map((r) => r.ttftMs)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);
  const ttftMs = summarizeDistribution(ttftSamples);

  const unansweredCases = completed.filter(
    (r) => r.checks.wordCount === 0 || typeof r.ttftMs !== 'number'
  ).length;
  const everyCaseAnswered =
    totalCases >= expectedCases && errorCases === 0 && unansweredCases === 0;
  const gate = (holds: boolean): boolean | null =>
    totalCases === 0 ? null : everyCaseAnswered && holds;

  const wordSamples = completed.map((r) => r.checks.wordCount).filter((n) => n > 0);
  const wordCount = summarizeDistribution(wordSamples);

  const checkFailureCounts: Record<StaticCheckName, number> = {
    nonEmpty: 0,
    withinWordLimit: 0,
    noSpoiler: 0,
    noForbiddenInternalNames: 0,
    noMetaSourceMention: 0,
    noRawUrls: 0,
    plainWordsCompliant: 0,
    noUnsolicitedSolution: 0,
    noFillerPraiseOpening: 0,
  };

  for (const r of completed) {
    for (const failed of r.checks.failedChecks) {
      checkFailureCounts[failed] += 1;
    }
  }

  const orderedDomains =
    domainIds && domainIds.length > 0
      ? [...domainIds]
      : examCode === 'ccar-f'
        ? [...EVAL_EXAM_DOMAINS]
        : resolveExamDomains(examCode);
  for (const r of results) {
    if (!orderedDomains.includes(r.domain)) {
      orderedDomains.push(r.domain);
    }
  }

  const byDomain = Object.fromEntries(
    orderedDomains.map((domain) => {
      const subset = results.filter((r) => r.domain === domain);
      const passed = subset.filter((r) => !r.error && r.checks.passed).length;
      return [
        domain,
        {
          total: subset.length,
          passed,
          passRate: subset.length > 0 ? round4(passed / subset.length) : 0,
        },
      ];
    })
  ) as Record<string, GroupPassSummary>;

  const byCategory = Object.fromEntries(
    TUTOR_EVAL_CATEGORIES.map((category) => {
      const subset = results.filter((r) => r.category === category);
      const passed = subset.filter((r) => !r.error && r.checks.passed).length;
      return [
        category,
        {
          total: subset.length,
          passed,
          passRate: subset.length > 0 ? round4(passed / subset.length) : 0,
        },
      ];
    })
  ) as Record<TutorEvalCategory, GroupPassSummary>;

  return {
    totalCases,
    completedCases: completed.length,
    errorCases,
    passedCases,
    passRate,
    citationRate,
    ttftMs,
    wordCount,
    checkFailureCounts,
    byDomain,
    byCategory,
    unansweredCases,
    acceptanceGates: {
      zeroSpoilers: gate(checkFailureCounts.noSpoiler === 0),
      zeroForbiddenInternalNames: gate(checkFailureCounts.noForbiddenInternalNames === 0),
      zeroMetaSourceMentions: gate(checkFailureCounts.noMetaSourceMention === 0),
      zeroUnsolicitedSolutions: gate(checkFailureCounts.noUnsolicitedSolution === 0),
      medianWordsAtMost90: gate((wordCount.p50 ?? 0) <= TUTOR_EVAL_THRESHOLDS.medianWordLimit),
      noneExceedsWordLimit: gate(checkFailureCounts.withinWordLimit === 0),
      ttftP95Within1500ms: gate((ttftMs.p95 ?? 0) <= TUTOR_EVAL_THRESHOLDS.ttftP95TargetMs),
    },
  };
}
