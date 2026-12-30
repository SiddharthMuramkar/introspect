import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import { assertNoSecretFields } from '@/lib/content/projections';
import type {
  BlindGuessingStrategyId,
  GuessingCheckReport,
  GuessingLimitKind,
  GuessingSetScore,
} from './guessing-check';
import type { QaGateMode } from './gate-config';
import type { DraftPrQaReport, QaFinding, ReleaseGatesReport, ReleaseProfile } from './types';

export interface SafeAggregateGuessingRuleScore {
  strategy: BlindGuessingStrategyId;
  applicable: boolean;
  correctCount: number;
  totalCount: number;
  rate: number;
  exceeded: boolean;
}

export interface SafeAggregateGuessingSetScore {
  setId: string;
  label: string;
  kind: GuessingSetScore['kind'];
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
  rules: SafeAggregateGuessingRuleScore[];
}

export interface SafeAggregateGuessingCheckReport {
  topicTests: SafeAggregateGuessingSetScore[];
  mockExams: SafeAggregateGuessingSetScore[];
  lessonSets: SafeAggregateGuessingSetScore[];
  bankTotals: {
    allTopicTests: SafeAggregateGuessingSetScore;
    allMockExams: SafeAggregateGuessingSetScore;
    allLessonQuestions: SafeAggregateGuessingSetScore;
    lessonStepChecks: SafeAggregateGuessingSetScore;
    lessonQuizQuestions: SafeAggregateGuessingSetScore;
  };
}

export interface SafeAggregateDraftPrReport {
  mode: 'safe_aggregate_only';
  ok: boolean;
  evaluatedAt: string;
  syllabusScope: 'full' | 'subset' | 'unknown';
  manifestHash?: string;
  counts: {
    examDomains: number;
    taskStatements: number;
    topics: number;
    lessons: number;
    widgetAssets: number;
    topicTests: number;
    topicTestItems: number;
    mockExams: number;
    scenarios: number;
    mockExamItems: number;
    totalItems: number;
    widgetDryRunsExecuted: number;
    sampleFingerprintsChecked: number;
    blockerCount: number;
    warningCount: number;
  };
  mockDomainSplits: Record<string, Record<string, number>>;
  blockerCountsByCode: Record<string, number>;
  blockerCountsByCategory: Record<string, number>;
  warningCountsByCode: Record<string, number>;
  warningCountsByCategory: Record<string, number>;
  adjudicationFlagCounts: {
    nearDuplicates: number;
    section17BoundaryFlags: number;
  };
  guessingCheck?: SafeAggregateGuessingCheckReport;
}

export interface SafeAggregateReleaseGatesReport {
  mode: 'safe_aggregate_only';
  ok: boolean;
  evaluatedAt: string;
  releaseProfile: ReleaseProfile;
  namespace: string;
  manifestHash?: string;
  gates: ReleaseGatesReport['gates'];
  blockerCount: number;
  warningCount: number;
  blockerCountsByCode: Record<string, number>;
  blockerCountsByCategory: Record<string, number>;
  warningCountsByCode: Record<string, number>;
  warningCountsByCategory: Record<string, number>;
  guessingCheck?: SafeAggregateGuessingCheckReport;
}

function countByCode(findings: ReadonlyArray<QaFinding>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of findings) {
    out[f.code] = (out[f.code] ?? 0) + 1;
  }
  return out;
}

function countByCategory(findings: ReadonlyArray<QaFinding>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const f of findings) {
    out[f.category] = (out[f.category] ?? 0) + 1;
  }
  return out;
}

function sanitizeGuessingSetScore(
  setScore: GuessingSetScore
): SafeAggregateGuessingSetScore {
  return {
    setId: String(setScore.setId),
    label: String(setScore.label),
    kind: setScore.kind,
    itemCount: Number(setScore.itemCount),
    ...(setScore.stepCheckCount !== undefined
      ? { stepCheckCount: Number(setScore.stepCheckCount) }
      : {}),
    ...(setScore.lessonQuizCount !== undefined
      ? { lessonQuizCount: Number(setScore.lessonQuizCount) }
      : {}),
    shuffled: Boolean(setScore.shuffled),
    limitKind: setScore.limitKind,
    ...(setScore.limitCount !== undefined ? { limitCount: Number(setScore.limitCount) } : {}),
    ...(setScore.limitRate !== undefined ? { limitRate: Number(setScore.limitRate) } : {}),
    gateMode: setScore.gateMode,
    passed: Boolean(setScore.passed),
    status: setScore.status,
    rules: setScore.rules.map((r) => ({
      strategy: r.strategy,
      applicable: Boolean(r.applicable),
      correctCount: Number(r.correctCount),
      totalCount: Number(r.totalCount),
      rate: Number(r.rate),
      exceeded: Boolean(r.exceeded),
    })),
  };
}

/**
 * Strictly allowlisted safe-aggregate projection of a GuessingCheckReport.
 * Emits ONLY form/set IDs, strategy names, and numeric counts/rates/statuses —
 * NEVER item IDs, option IDs, question wording, option text, keys, or localItemDetails.
 */
export function toSafeAggregateGuessingCheckReport(
  report: GuessingCheckReport
): SafeAggregateGuessingCheckReport {
  return {
    topicTests: report.topicTests.map(sanitizeGuessingSetScore),
    mockExams: report.mockExams.map(sanitizeGuessingSetScore),
    lessonSets: report.lessonSets.map(sanitizeGuessingSetScore),
    bankTotals: {
      allTopicTests: sanitizeGuessingSetScore(report.bankTotals.allTopicTests),
      allMockExams: sanitizeGuessingSetScore(report.bankTotals.allMockExams),
      allLessonQuestions: sanitizeGuessingSetScore(report.bankTotals.allLessonQuestions),
      lessonStepChecks: sanitizeGuessingSetScore(report.bankTotals.lessonStepChecks),
      lessonQuizQuestions: sanitizeGuessingSetScore(report.bankTotals.lessonQuizQuestions),
    },
  };
}

/**
 * Produces a strictly allowlisted safe aggregate-only Draft PR QA report suitable for
 * cross-boundary logging, CI Step Summaries, and artifacts leaving a private content lane.
 * Emits ONLY numeric counts, domain splits, pass/fail booleans, blocker/warning codes & counts,
 * and SHA-256 digests — NEVER item stems, options, rationales, answer keys, private IDs,
 * filesystem paths, or raw text excerpts.
 */
export function toSafeAggregateDraftPrReport(
  report: DraftPrQaReport,
  options?: { manifestHash?: string }
): SafeAggregateDraftPrReport {
  const manifestHash = options?.manifestHash ?? report.summary.manifestHash;
  const sanitizedSplits: Record<string, Record<string, number>> = {};
  const rawSplits = report.summary.mockDomainSplits ?? {};
  const orderedMockKeys = Object.keys(rawSplits).sort();
  for (let i = 0; i < orderedMockKeys.length; i++) {
    const s = rawSplits[orderedMockKeys[i]];
    const safeSplit: Record<string, number> = {};
    for (const [domainId, count] of Object.entries(s)) {
      safeSplit[String(domainId)] = Number(count ?? 0);
    }
    sanitizedSplits[`mock_${i + 1}`] = safeSplit;
  }

  const safe: SafeAggregateDraftPrReport = {
    mode: 'safe_aggregate_only',
    ok: Boolean(report.ok),
    evaluatedAt: report.evaluatedAt,
    syllabusScope: report.summary.syllabusScope,
    ...(manifestHash && /^[a-f0-9]{64}$/.test(manifestHash) ? { manifestHash } : {}),
    counts: {
      examDomains: report.summary.examDomains,
      taskStatements: report.summary.taskStatements,
      topics: report.summary.topics,
      lessons: report.summary.lessons,
      widgetAssets: report.summary.widgetAssets,
      topicTests: report.summary.topicTests,
      topicTestItems: report.summary.topicTestItems,
      mockExams: report.summary.mockExams,
      scenarios: report.summary.scenarios,
      mockExamItems: report.summary.mockExamItems,
      totalItems: report.summary.totalItems,
      widgetDryRunsExecuted: report.summary.widgetDryRunsExecuted,
      sampleFingerprintsChecked: report.summary.sampleFingerprintsChecked,
      blockerCount: report.blockers.length,
      warningCount: report.warnings.length,
    },
    mockDomainSplits: sanitizedSplits,
    blockerCountsByCode: countByCode(report.blockers),
    blockerCountsByCategory: countByCategory(report.blockers),
    warningCountsByCode: countByCode(report.warnings),
    warningCountsByCategory: countByCategory(report.warnings),
    adjudicationFlagCounts: {
      nearDuplicates: report.adjudicationFlags.nearDuplicates.length,
      section17BoundaryFlags: report.adjudicationFlags.section17BoundaryFlags.length,
    },
    ...(report.guessingCheck
      ? { guessingCheck: toSafeAggregateGuessingCheckReport(report.guessingCheck) }
      : {}),
  };

  assertNoSecretFields(safe, 'toSafeAggregateDraftPrReport');
  assertZeroSecretsSerialized(safe, 'toSafeAggregateDraftPrReport');
  return safe;
}

export function formatSafeAggregateDraftPrMarkdown(report: SafeAggregateDraftPrReport): string {
  const lines: string[] = [
    '# Content QA Validation Summary (Safe Aggregate Only)',
    '',
    `- **Status:** ${report.ok ? 'PASS' : 'FAIL'}`,
    `- **Mode:** \`${report.mode}\``,
    `- **Syllabus Scope:** \`${report.syllabusScope}\``,
    ...(report.manifestHash ? [`- **Manifest SHA-256:** \`${report.manifestHash}\``] : []),
    `- **Evaluated At:** ${report.evaluatedAt}`,
    `- **Blockers:** ${report.counts.blockerCount}`,
    `- **Editorial Warnings (Non-Blocking):** ${report.counts.warningCount}`,
    '',
    '## Aggregate Inventory',
    '',
    '| Metric | Count |',
    '| --- | ---: |',
    `| Exam Domains | ${report.counts.examDomains} |`,
    `| Task Statements | ${report.counts.taskStatements} |`,
    `| Topics | ${report.counts.topics} |`,
    `| Lessons | ${report.counts.lessons} |`,
    `| Widget Assets (Dry-Run) | ${report.counts.widgetAssets} (${report.counts.widgetDryRunsExecuted}) |`,
    `| Topic Tests / Items | ${report.counts.topicTests} / ${report.counts.topicTestItems} |`,
    `| Mock Exams / Scenarios / Items | ${report.counts.mockExams} / ${report.counts.scenarios} / ${report.counts.mockExamItems} |`,
    `| Sample Fingerprints Checked | ${report.counts.sampleFingerprintsChecked} |`,
    `| Near-Duplicate Flags | ${report.adjudicationFlagCounts.nearDuplicates} |`,
    `| §17 Boundary Flags | ${report.adjudicationFlagCounts.section17BoundaryFlags} |`,
  ];

  const splitEntries = Object.entries(report.mockDomainSplits);
  if (splitEntries.length > 0) {
    const domainCols: string[] = [];
    const seenDomains = new Set<string>();
    for (const [, split] of splitEntries) {
      for (const domainId of Object.keys(split)) {
        if (!seenDomains.has(domainId)) {
          seenDomains.add(domainId);
          domainCols.push(domainId);
        }
      }
    }
    const headerCols = domainCols.map((d) => (/^d\d+$/i.test(d) ? d.toUpperCase() : d));
    lines.push(
      '',
      '## Mock Exam Domain Splits',
      '',
      `| Form | ${headerCols.join(' | ')} |`,
      `| --- | ${domainCols.map(() => '---:').join(' | ')} |`
    );
    for (const [formKey, split] of splitEntries) {
      lines.push(
        `| \`${formKey}\` | ${domainCols.map((d) => split[d] ?? 0).join(' | ')} |`
      );
    }
  }

  if (report.guessingCheck) {
    const gc = report.guessingCheck;
    const rows: SafeAggregateGuessingSetScore[] = [
      ...gc.topicTests,
      ...gc.mockExams,
      ...gc.lessonSets,
      ...(gc.bankTotals.allTopicTests.itemCount > 0 ? [gc.bankTotals.allTopicTests] : []),
      ...(gc.bankTotals.allMockExams.itemCount > 0 ? [gc.bankTotals.allMockExams] : []),
      ...(gc.bankTotals.allLessonQuestions.itemCount > 0
        ? [
            gc.bankTotals.allLessonQuestions,
            gc.bankTotals.lessonStepChecks,
            gc.bankTotals.lessonQuizQuestions,
          ]
        : []),
    ];
    if (rows.length > 0) {
      lines.push(
        '',
        '## Blind Guessing Check Scores (Safe Aggregate)',
        '',
        '| Set | Items | Mode | Status | Longest | Shortest | Punctuation | Fewest Absolutes | Position |',
        '| --- | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |'
      );
      for (const row of rows) {
        const byStrat = new Map(row.rules.map((r) => [r.strategy, r]));
        const cell = (s: BlindGuessingStrategyId): string => {
          const r = byStrat.get(s);
          if (!r || !r.applicable) return 'n/a';
          return `${r.correctCount}/${r.totalCount} (${(r.rate * 100).toFixed(1)}%)${r.exceeded ? ' !' : ''}`;
        };
        lines.push(
          `| \`${row.setId}\` | ${row.itemCount} | \`${row.gateMode}\` | ${row.status.toUpperCase()} | ${cell('longest_option')} | ${cell('shortest_option')} | ${cell('most_joining_punctuation')} | ${cell('fewest_absolute_words')} | ${cell('authored_position')} |`
        );
      }
    }
  }

  const blockerCodes = Object.entries(report.blockerCountsByCode).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  if (blockerCodes.length > 0) {
    lines.push('', '## Blocker Counts by Code', '', '| Code | Count |', '| --- | ---: |');
    for (const [code, count] of blockerCodes) {
      lines.push(`| \`${code}\` | ${count} |`);
    }
  }

  const warningCodes = Object.entries(report.warningCountsByCode).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  if (warningCodes.length > 0) {
    lines.push(
      '',
      '## Editorial Warning Counts by Code (Non-Blocking)',
      '',
      '| Code | Count |',
      '| --- | ---: |'
    );
    for (const [code, count] of warningCodes) {
      lines.push(`| \`${code}\` | ${count} |`);
    }
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Produces a strictly allowlisted safe aggregate-only Release Gates report with ZERO
 * raw blocker messages, private item IDs, stems, options, rationales, keys, or excerpts.
 */
export function toSafeAggregateReleaseGatesReport(
  report: ReleaseGatesReport,
  options?: { manifestHash?: string }
): SafeAggregateReleaseGatesReport {
  const safe: SafeAggregateReleaseGatesReport = {
    mode: 'safe_aggregate_only',
    ok: Boolean(report.ok),
    evaluatedAt: report.evaluatedAt,
    releaseProfile: report.releaseProfile,
    namespace: report.namespace,
    ...(options?.manifestHash && /^[a-f0-9]{64}$/.test(options.manifestHash)
      ? { manifestHash: options.manifestHash }
      : {}),
    gates: report.gates,
    blockerCount: report.blockers.length,
    warningCount: report.warnings.length,
    blockerCountsByCode: countByCode(report.blockers),
    blockerCountsByCategory: countByCategory(report.blockers),
    warningCountsByCode: countByCode(report.warnings),
    warningCountsByCategory: countByCategory(report.warnings),
    ...(report.guessingCheck
      ? { guessingCheck: toSafeAggregateGuessingCheckReport(report.guessingCheck) }
      : {}),
  };

  assertNoSecretFields(safe, 'toSafeAggregateReleaseGatesReport');
  assertZeroSecretsSerialized(safe, 'toSafeAggregateReleaseGatesReport');
  return safe;
}

export function formatSafeAggregateReleaseGatesMarkdown(
  report: SafeAggregateReleaseGatesReport
): string {
  const lines: string[] = [
    '# Content Release Gate Summary (Safe Aggregate Only)',
    '',
    `- **Status:** ${report.ok ? 'PASS' : 'FAIL'}`,
    `- **Mode:** \`${report.mode}\``,
    `- **Profile:** \`${report.releaseProfile}\``,
    `- **Namespace:** \`${report.namespace}\``,
    ...(report.manifestHash ? [`- **Manifest SHA-256:** \`${report.manifestHash}\``] : []),
    `- **Evaluated At:** ${report.evaluatedAt}`,
    `- **Blockers:** ${report.blockerCount}`,
    `- **Editorial Warnings:** ${report.warningCount}`,
    '',
    '## Gate Pass/Fail Matrix',
    '',
    '| Gate | Status | Blockers |',
    '| --- | --- | ---: |',
    ...(report.gates.privatePrerequisites
      ? [
          `| Gate 0: Private Prerequisites | ${report.gates.privatePrerequisites.passed ? 'PASS' : 'FAIL'} | ${report.gates.privatePrerequisites.blockerCount} |`,
        ]
      : []),
    `| Draft PR Deterministic QA | ${report.gates.draftPrQa.passed ? 'PASS' : 'FAIL'} | ${report.gates.draftPrQa.blockerCount} |`,
    `| Gate 1: Inventory & Splits | ${report.gates.inventoryAndSplits.passed ? 'PASS' : 'FAIL'} | ${report.gates.inventoryAndSplits.blockerCount} |`,
    `| Gate 2: Approvals & Adjudications | ${report.gates.approvalsAndAdjudications.passed ? 'PASS' : 'FAIL'} | ${report.gates.approvalsAndAdjudications.blockerCount} |`,
    `| Gate 3: Pinecone Anchors & Golden Eval | ${report.gates.pineconeAnchorsAndEval.passed ? 'PASS' : 'FAIL'} | ${report.gates.pineconeAnchorsAndEval.blockerCount} |`,
  ];

  if (report.guessingCheck) {
    const gc = report.guessingCheck;
    const rows: SafeAggregateGuessingSetScore[] = [
      ...gc.topicTests,
      ...gc.mockExams,
      ...gc.lessonSets,
      ...(gc.bankTotals.allTopicTests.itemCount > 0 ? [gc.bankTotals.allTopicTests] : []),
      ...(gc.bankTotals.allMockExams.itemCount > 0 ? [gc.bankTotals.allMockExams] : []),
      ...(gc.bankTotals.allLessonQuestions.itemCount > 0
        ? [
            gc.bankTotals.allLessonQuestions,
            gc.bankTotals.lessonStepChecks,
            gc.bankTotals.lessonQuizQuestions,
          ]
        : []),
    ];
    if (rows.length > 0) {
      lines.push(
        '',
        '## Blind Guessing Check Scores (Safe Aggregate)',
        '',
        '| Set | Items | Mode | Status | Longest | Shortest | Punctuation | Fewest Absolutes | Position |',
        '| --- | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |'
      );
      for (const row of rows) {
        const byStrat = new Map(row.rules.map((r) => [r.strategy, r]));
        const cell = (s: BlindGuessingStrategyId): string => {
          const r = byStrat.get(s);
          if (!r || !r.applicable) return 'n/a';
          return `${r.correctCount}/${r.totalCount} (${(r.rate * 100).toFixed(1)}%)${r.exceeded ? ' !' : ''}`;
        };
        lines.push(
          `| \`${row.setId}\` | ${row.itemCount} | \`${row.gateMode}\` | ${row.status.toUpperCase()} | ${cell('longest_option')} | ${cell('shortest_option')} | ${cell('most_joining_punctuation')} | ${cell('fewest_absolute_words')} | ${cell('authored_position')} |`
        );
      }
    }
  }

  const blockerCodes = Object.entries(report.blockerCountsByCode).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  if (blockerCodes.length > 0) {
    lines.push('', '## Blocker Counts by Code', '', '| Code | Count |', '| --- | ---: |');
    for (const [code, count] of blockerCodes) {
      lines.push(`| \`${code}\` | ${count} |`);
    }
  }

  return `${lines.join('\n')}\n`;
}
