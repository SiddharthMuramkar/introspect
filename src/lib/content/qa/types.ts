import type { RetrievalEvalReport } from '@/lib/pinecone/eval';
import type { GuessingCheckReport, GuessingSetScore } from './guessing-check';

export type QaFindingSeverity = 'blocker' | 'warning';

export interface QaFinding {
  code: string;
  severity: QaFindingSeverity;
  category:
    | 'schema'
    | 'structural_integrity'
    | 'a2ui_compilation'
    | 'rpc_dry_run'
    | 'secret_stripping'
    | 'section_17'
    | 'duplicate'
    | 'exam_guide_sample'
    | 'editorial'
    | 'guessing'
    | 'exam_words'
    | 'guide_differences'
    | 'private_prerequisites'
    | 'release_inventory'
    | 'approvals'
    | 'adjudication'
    | 'pinecone_anchors'
    | 'retrieval_eval';
  targetType?:
    | 'course'
    | 'syllabus'
    | 'lesson'
    | 'shared_lesson'
    | 'lesson_asset'
    | 'topic_test'
    | 'mock_exam'
    | 'scenario'
    | 'item'
    | 'pinecone'
    | 'guide_differences'
    | 'exam_words';
  targetId?: string;
  message: string;
  detail?: Record<string, unknown>;
}

export interface NearDuplicatePairFlag {
  itemA: string;
  itemB: string;
  similarity: number;
}

export interface Section17BoundaryFlag {
  targetType: 'lesson' | 'lesson_asset' | 'scenario' | 'item';
  targetId: string;
  ruleId: string;
  field: string;
  matchedText: string;
}

export interface DraftPrQaSummary {
  syllabusScope: 'full' | 'subset' | 'unknown';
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
  manifestHash?: string;
  mockDomainSplits?: Record<string, Record<'d1' | 'd2' | 'd3' | 'd4' | 'd5', number>>;
}

export interface DraftPrQaReport {
  ok: boolean;
  evaluatedAt: string;
  publicDir: string;
  privateDir?: string;
  summary: DraftPrQaSummary;
  blockers: QaFinding[];
  warnings: QaFinding[];
  adjudicationFlags: {
    nearDuplicates: NearDuplicatePairFlag[];
    section17BoundaryFlags: Section17BoundaryFlag[];
  };
  guessingCheck?: GuessingCheckReport;
}

export type ReleaseProfile = 'full_course' | 'hidden_course' | 'fixture_slice';

export interface ReleaseGatesReport {
  ok: boolean;
  evaluatedAt: string;
  releaseProfile: ReleaseProfile;
  namespace: string;
  gates: {
    privatePrerequisites?: {
      passed: boolean;
      blockerCount: number;
      sampleFingerprintsChecked: number;
    };
    draftPrQa: { passed: boolean; blockerCount: number; warningCount: number };
    inventoryAndSplits: { passed: boolean; blockerCount: number };
    approvalsAndAdjudications: { passed: boolean; blockerCount: number };
    pineconeAnchorsAndEval: {
      passed: boolean;
      blockerCount: number;
      checkedSourceRefs: number;
      unresolvedRefs: number;
      /** Steps checked for a docs passage and an exam guide passage, and how many lack one. */
      checkedSteps?: number;
      stepSourceGaps?: number;
      retrievalEval?: {
        gatePassed: boolean;
        recallAt5: number;
        mrrAt5: number;
        anchorRegressions: number;
        p95Ms: number;
      };
    };
  };
  blockers: QaFinding[];
  warnings: QaFinding[];
  retrievalEvalReport?: RetrievalEvalReport;
  guessingCheck?: GuessingCheckReport;
}

function formatGuessingRuleCells(setScore: GuessingSetScore): string {
  const byStrategy = new Map(setScore.rules.map((r) => [r.strategy, r]));
  const fmt = (strategy: GuessingSetScore['rules'][number]['strategy']): string => {
    const r = byStrategy.get(strategy);
    if (!r || !r.applicable) return 'n/a';
    const pct = (r.rate * 100).toFixed(1);
    return `${r.correctCount}/${r.totalCount} (${pct}%)${r.exceeded ? ' !' : ''}`;
  };
  return [
    fmt('longest_option'),
    fmt('shortest_option'),
    fmt('most_joining_punctuation'),
    fmt('fewest_absolute_words'),
    fmt('authored_position'),
  ].join(' | ');
}

function appendGuessingMarkdownSection(
  lines: string[],
  guessing: GuessingCheckReport | undefined
): void {
  if (!guessing) return;
  const rows: GuessingSetScore[] = [
    ...guessing.topicTests,
    ...guessing.mockExams,
    ...guessing.lessonSets,
    ...(guessing.bankTotals.allTopicTests.itemCount > 0 ? [guessing.bankTotals.allTopicTests] : []),
    ...(guessing.bankTotals.allMockExams.itemCount > 0 ? [guessing.bankTotals.allMockExams] : []),
    ...(guessing.bankTotals.allLessonQuestions.itemCount > 0
      ? [
          guessing.bankTotals.allLessonQuestions,
          guessing.bankTotals.lessonStepChecks,
          guessing.bankTotals.lessonQuizQuestions,
        ]
      : []),
  ];
  if (rows.length === 0) return;

  lines.push(
    '',
    '## Blind Guessing Check Scores',
    '',
    '| Set | Items | Mode | Status | Longest | Shortest | Punctuation | Fewest Absolutes | Position |',
    '| --- | ---: | --- | --- | ---: | ---: | ---: | ---: | ---: |'
  );
  for (const row of rows) {
    lines.push(
      `| \`${row.setId}\` | ${row.itemCount} | \`${row.gateMode}\` | ${row.status.toUpperCase()} | ${formatGuessingRuleCells(row)} |`
    );
  }
}

export function formatDraftPrQaMarkdown(report: DraftPrQaReport): string {
  const lines: string[] = [
    '# Content QA Validation Report (Draft PR)',
    '',
    `- **Status:** ${report.ok ? 'PASS' : 'FAIL'}`,
    `- **Evaluated At:** ${report.evaluatedAt}`,
    `- **Public Dir:** \`${report.publicDir}\``,
    ...(report.privateDir ? [`- **Private Dir:** \`${report.privateDir}\``] : []),
    `- **Blockers:** ${report.blockers.length}`,
    `- **Editorial Warnings (Non-Blocking):** ${report.warnings.length}`,
    '',
    '## Inventory Checked',
    '',
    `| Metric | Count |`,
    `| --- | ---: |`,
    `| Exam Domains | ${report.summary.examDomains} |`,
    `| Task Statements | ${report.summary.taskStatements} |`,
    `| Topics | ${report.summary.topics} |`,
    `| Lessons | ${report.summary.lessons} |`,
    `| Widget Assets (Compiled + RPC Dry-Run) | ${report.summary.widgetAssets} (${report.summary.widgetDryRunsExecuted} ran) |`,
    `| Topic Tests / Items | ${report.summary.topicTests} / ${report.summary.topicTestItems} |`,
    `| Mock Exams / Scenarios / Items | ${report.summary.mockExams} / ${report.summary.scenarios} / ${report.summary.mockExamItems} |`,
    `| Exam Guide v1.2 Sample Fingerprints Checked | ${report.summary.sampleFingerprintsChecked} |`,
  ];

  appendGuessingMarkdownSection(lines, report.guessingCheck);

  if (report.blockers.length > 0) {
    lines.push('', '## Hard Blockers', '');
    for (const b of report.blockers) {
      const target = b.targetId ? ` \`${b.targetType ?? 'target'}:${b.targetId}\`` : '';
      lines.push(`- **[${b.code}]**${target}: ${b.message}`);
    }
  }

  if (report.warnings.length > 0) {
    lines.push('', '## Non-Blocking Editorial Warnings', '');
    for (const w of report.warnings) {
      const target = w.targetId ? ` \`${w.targetType ?? 'target'}:${w.targetId}\`` : '';
      lines.push(`- **[${w.code}]**${target}: ${w.message}`);
    }
  }

  return `${lines.join('\n')}\n`;
}

export function formatReleaseGatesMarkdown(report: ReleaseGatesReport): string {
  const lines: string[] = [
    '# Content Release Gate Evaluation Report',
    '',
    `- **Status:** ${report.ok ? 'PASS' : 'FAIL'}`,
    `- **Profile:** \`${report.releaseProfile}\``,
    `- **Candidate Pinecone Namespace:** \`${report.namespace}\``,
    `- **Evaluated At:** ${report.evaluatedAt}`,
    '',
    '## Gate Summary',
    '',
    '| Gate | Status | Blockers |',
    '| --- | --- | ---: |',
    `| Draft PR Deterministic QA | ${report.gates.draftPrQa.passed ? 'PASS' : 'FAIL'} | ${report.gates.draftPrQa.blockerCount} |`,
    `| Gate 1: Release Inventory & Mock Domain Splits | ${report.gates.inventoryAndSplits.passed ? 'PASS' : 'FAIL'} | ${report.gates.inventoryAndSplits.blockerCount} |`,
    `| Gate 2: Exact-Revision Approvals & Adjudications | ${report.gates.approvalsAndAdjudications.passed ? 'PASS' : 'FAIL'} | ${report.gates.approvalsAndAdjudications.blockerCount} |`,
    `| Gate 3: Pinecone Anchors & Golden Retrieval Eval | ${report.gates.pineconeAnchorsAndEval.passed ? 'PASS' : 'FAIL'} | ${report.gates.pineconeAnchorsAndEval.blockerCount} |`,
  ];

  appendGuessingMarkdownSection(lines, report.guessingCheck);

  if (report.blockers.length > 0) {
    lines.push('', '## Release Blockers', '');
    for (const b of report.blockers) {
      const target = b.targetId ? ` \`${b.targetType ?? 'target'}:${b.targetId}\`` : '';
      lines.push(`- **[${b.code}]**${target}: ${b.message}`);
    }
  }

  if (report.warnings.length > 0) {
    lines.push('', '## Editorial Warnings (Non-Blocking)', '');
    for (const w of report.warnings) {
      const target = w.targetId ? ` \`${w.targetType ?? 'target'}:${w.targetId}\`` : '';
      lines.push(`- **[${w.code}]**${target}: ${w.message}`);
    }
  }

  return `${lines.join('\n')}\n`;
}
