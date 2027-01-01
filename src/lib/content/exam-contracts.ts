import { buildCcarPContract } from './ccar-p-contract';
import { buildCcdvPContract } from './ccdv-p-contract';
import {
  isTestExamEnvironment,
  normalizeExamCode,
  type ExamCode,
  type ReservedEntityIdPrefix,
  type ReservedWidgetIdPrefix,
} from './exam-registry';
import {
  CCDV_F_EXAM_GUIDE_PDF_URL,
  DEMO_F_EXAM_GUIDE_PDF_URL,
  EXAM_GUIDE_V1_2_PDF_URL,
} from '../lesson/official-urls';
import {
  CURATED_CORPUS_MANIFEST,
  type CuratedDocEntry,
  type ProductArea,
} from '../pinecone/corpus-manifest';

/**
 * Server-only versioned Exam contracts keyed by `(examCode, guideVersion)`.
 *
 * Stored outside authored content hashes (`content_sha256`) so contract updates
 * never invalidate existing approvals and older guide versions stay readable for
 * pinned releases (ADR-0004, ADR-0010).
 *
 * SERVER-ONLY MODULE: Do NOT import at runtime from any `'use client'` file or
 * shared browser helper. Isolation is enforced statically by
 * `tests/content/client-contract-import-guard.test.ts` rather than Next.js's
 * `server-only` package so `tsx`-executed CLI scripts (`pnpm content:cli`) run cleanly.
 */

export interface ExamGuideMetadata {
  readonly version: string;
  readonly url: string;
  readonly docSlug: string;
  /** ISO YYYY-MM-DD logistics/guide check date (distinct from corpus docVersion and guide-differences file dates). */
  readonly checkedDate: string;
}

export interface ExamContractDomain {
  readonly domainId: string;
  /**
   * Short display code (e.g., `'D1'`). Always present on registered contracts (`RegisteredExamContractDomain`).
   */
  readonly code?: string;
  readonly title: string;
  readonly weightPercent: number;
  /** One-word Exam Domain bar label from the exam spec, when it names one. */
  readonly barLabel?: string;
  readonly plainLabel: string;
  /**
   * Concise area label for the Course jump strip and Topic area pill (#224).
   * Stored outside authored content hashes (`content_sha256`).
   */
  readonly shortLabel?: string;
  /**
   * Plain area line for Course and Mock Exams "Scores by exam area" (#224).
   * Stored outside authored content hashes (`content_sha256`).
   */
  readonly plainLine?: string;
  readonly displayOrder: number;
  /**
   * Planned Topic count for this domain in the exam contract. Always present on registered contracts (`RegisteredExamContractDomain`).
   */
  readonly plannedTopicCount?: number;
  readonly taskStatementRange?: string;
}

export interface RegisteredExamContractDomain extends ExamContractDomain {
  readonly code: string;
  readonly shortLabel: string;
  readonly plainLine: string;
  readonly plannedTopicCount: number;
}

export interface ExamContractPlannedMock {
  readonly formId: string;
  readonly stableFormId: string;
  readonly title: string;
  readonly timeLimitSeconds: number;
  readonly scenarioCount: number;
  readonly itemCount: number;
  readonly displayOrder: number;
  readonly description: string;
}

export interface ExamContractTaskStatement {
  readonly taskStatementId: string;
  readonly domainId: string;
  readonly title: string;
  /** Optional/omitted for `ccar-f`; required non-empty single-line plain description for non-`ccar-f` exams. */
  readonly learner_label?: string;
  readonly displayOrder: number;
  readonly isV12Addition?: boolean;
}

export interface ExamInventoryCounts {
  readonly examDomains: number;
  readonly taskStatements: number;
  readonly topics: number;
  readonly lessons: number;
  readonly topicTests: number;
  readonly topicTestItems: number;
  readonly requiredMidEndSplitTopicIds: readonly string[];
}

export interface ExamCognitiveMix {
  /** Basic / foundational recall & comprehension share (e.g., 0.20 = 20%). */
  readonly foundational: number;
  /** Applied problem-solving share (e.g., 0.50 = 50%). */
  readonly applied: number;
  /** Design / architectural reasoning share (e.g., 0.30 = 30%). */
  readonly architectural: number;
}

export interface LegacyCcarFGuessingCap {
  readonly kind: 'legacy_ccar_f';
  /** Fixed max correct per Topic Test form (3). */
  readonly topicTestMaxCorrect: number;
  /** Fixed max correct per canonical-size Mock Exam form (20). */
  readonly mockExamMaxCorrect: number;
  /** Canonical Mock Exam item count at which `mockExamMaxCorrect` applies (60). */
  readonly mockExamCanonicalItems: number;
  /** Max guessing rate on smaller Mock Exam forms (`20 / 60`). */
  readonly mockExamSmallerFormMaxRate: number;
  /** Bank-total and Lesson-set max guessing rate (`0.35`). */
  readonly bankAndLessonSetMaxRate: number;
}

export interface RateBasedGuessingCap {
  readonly kind: 'rate_based';
  /** Single-answer cap per form as a rate (`0.30`), rounded up (`Math.ceil`). */
  readonly singleAnswerFormMaxRate: number;
  readonly singleAnswerFormRounding: 'ceil';
  /** Single-answer bank/Lesson-set max rate (`0.30`). */
  readonly singleAnswerBankMaxRate: number;
  /** Multiple-response cap (`1.2 * average luck`, rounded up) when `mockShape.allowsMultipleResponse` is true. */
  readonly multipleResponseCap: {
    readonly averageLuckMultiplier: number;
    readonly rounding: 'ceil';
  } | null;
}

export type ExamGuessingCap = LegacyCcarFGuessingCap | RateBasedGuessingCap;

export interface ExamMockShape {
  readonly mockExams: number;
  readonly questionsPerMock: number;
  readonly scoredQuestionsPerMock: number;
  readonly timeLimitMinutes: number;
  readonly passMark: number;
  readonly maxScaledScore: number;
  readonly scenariosEnabled: boolean;
  readonly scenariosPerMock: number | null;
  readonly itemsPerScenario: number | null;
  readonly totalMockItems: number;
  /** Active questions per Exam Domain on every Mock Exam not listed in `domainSplitByFormId`. */
  readonly domainSplit: Readonly<Record<string, number>>;
  /** Exact per-form splits, for exams whose Mock Exams do not all share one split. */
  readonly domainSplitByFormId?: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** Minimum active questions per Task Statement across all Mock Exams combined. */
  readonly minMockItemsPerTaskStatement?: number;
  readonly allowsMultipleResponse: boolean;
  readonly requiredTaskStatementsPerMock: readonly string[];
}

export interface ExamContentScannerPattern {
  readonly ruleId: string;
  readonly reason: string;
  readonly pattern: RegExp;
}

export interface ExamExcludedUrlSubtreeRule {
  readonly ruleId: string;
  readonly description: string;
  readonly pattern: RegExp;
}

export interface ExamAboutExclusionItem {
  readonly id: string;
  readonly category: 'exam_guide_sec17' | 'app_v1_scope';
  readonly title: string;
  readonly reference: string;
  readonly summary: string;
}

export interface ExamOffLimitsPolicy {
  readonly requireNonEmptySyllabusOutOfScopeRules: boolean;
  readonly showsNotOnExamSection: boolean;
  readonly contentScannerPatterns: readonly ExamContentScannerPattern[];
  readonly excludedUrlSubtreeRules: readonly ExamExcludedUrlSubtreeRule[];
  readonly aboutExamExclusions: readonly ExamAboutExclusionItem[];
}

export interface ExamGoldenRetrievalQuery {
  readonly id: string;
  readonly query: string;
  readonly category: string;
  readonly examDomain?: string;
  readonly productArea?: ProductArea;
  readonly symbols?: readonly string[];
  readonly expectedDocSlugs: readonly string[];
  readonly expectedTerm?: string;
  readonly expectedSectionKeys?: readonly string[];
  readonly taskStatements?: readonly string[];
  readonly isMixedTopic?: boolean;
}

export interface ExamWordPatternSpec {
  readonly word: string;
  readonly pattern: RegExp;
}

export interface ExamContract {
  readonly examCode: ExamCode;
  readonly guideVersion: string;
  readonly aliases: readonly string[];
  readonly idPrefix: ReservedEntityIdPrefix | null;
  readonly widgetPrefix: ReservedWidgetIdPrefix | null;
  readonly liveRowId: number;
  readonly fullName: string;
  readonly shortName: string;
  readonly blueprintLabel: string;
  /**
   * Single-line Home picker description for this exam (#223).
   * Stored outside authored content hashes (`content_sha256`).
   * Always present and non-empty on registered contracts (`RegisteredExamContract`).
   */
  readonly homeDescription?: string;
  /**
   * Fallback course summary used when the release `courses.summary` is empty (#213).
   * Always present on registered contracts (`RegisteredExamContract`).
   */
  readonly courseSummary?: string;
  readonly prerequisiteExamCode: ExamCode | null;
  readonly guestLessonId: string;
  readonly guide: ExamGuideMetadata;
  readonly examDomains: readonly ExamContractDomain[];
  readonly taskStatements: readonly ExamContractTaskStatement[];
  readonly inventory: ExamInventoryCounts;
  readonly mockShape: ExamMockShape;
  /**
   * Planned Mock Exam slots (populated for Architect Foundations; empty for flat-mock exams) (#213).
   * Always present on registered contracts (`RegisteredExamContract`).
   */
  readonly plannedMocks?: readonly ExamContractPlannedMock[];
  /**
   * Stable/form IDs treated as optional cold-baseline practice mocks (`['mock-exam-1']` for Architect Foundations; `[]` for flat-mock exams) (#213).
   * Always present on registered contracts (`RegisteredExamContract`).
   */
  readonly coldBaselineFormIds?: readonly string[];
  readonly feeUsd: number;
  /**
   * Verified official exam delivery languages (#224). Empty when unverified so the
   * delivery language sentence is omitted on About the exam.
   */
  readonly verifiedLanguages?: readonly string[];
  /**
   * Unscored pretest questions per real exam (`0` on Architect Foundations, `10` on 70-question flat exams) (#224).
   */
  readonly unscoredQuestions?: number;
  /**
   * About-the-exam out-of-scope exclusion items (#224). Empty omits the "What isn't on the exam" accordion.
   */
  readonly overviewExclusions?: readonly ExamAboutExclusionItem[];
  readonly cognitiveMix: ExamCognitiveMix;
  readonly minGradedItemsPerTaskStatement: number;
  readonly guessingCap: ExamGuessingCap;
  readonly offLimitsPolicy: ExamOffLimitsPolicy;
  readonly allowedDocSlugs: readonly string[];
  /**
   * Per-exam curated corpus manifest reconciled with `allowedDocSlugs` (#211).
   * Always present on registered contracts (`RegisteredExamContract`).
   */
  readonly corpusManifest?: readonly CuratedDocEntry[];
  /**
   * Which Topic asks for which pages, in study order, for the exams that keep one source list per
   * Topic (#256). The author guide prints them by Topic.
   */
  readonly topicSources?: readonly {
    readonly topicId: string;
    readonly docSlugs: readonly string[];
  }[];
  /**
   * Per-exam word pattern specs enforced by `evaluateLessonExamWords` and learner copy checks (#211).
   * Always present on registered contracts (`RegisteredExamContract`).
   */
  readonly examWordPatterns?: readonly ExamWordPatternSpec[];
  /**
   * True when the exam tests API bills and prices, so its Lessons, widgets and syllabus may say
   * `tokens billed` or `$0.80` (#250). The learner copy checks read it. A bare `$0` stays banned.
   */
  readonly teachesApiBilling?: boolean;
  /** Integer count only — sample-question fingerprint values always stay in the private repo. */
  readonly sampleFingerprintCount: number;
  readonly goldenRetrievalQueries: readonly ExamGoldenRetrievalQuery[];
  readonly testOnly: boolean;
}

/**
 * Immutable registered Exam contract returned by `getExamContract`, `getDefaultCcarFContract`,
 * `listProductionExamContracts`, and `listRegisteredExamContracts`. Guarantees non-optional
 * `corpusManifest` (reconciled with `allowedDocSlugs`) and `examWordPatterns`.
 */
export interface RegisteredExamContract extends ExamContract {
  readonly homeDescription: string;
  readonly courseSummary: string;
  readonly examDomains: readonly RegisteredExamContractDomain[];
  readonly plannedMocks: readonly ExamContractPlannedMock[];
  readonly coldBaselineFormIds: readonly string[];
  readonly verifiedLanguages: readonly string[];
  readonly unscoredQuestions: number;
  readonly overviewExclusions: readonly ExamAboutExclusionItem[];
  readonly corpusManifest: readonly CuratedDocEntry[];
  readonly examWordPatterns: readonly ExamWordPatternSpec[];
}

export class UnknownExamContractError extends Error {
  readonly examCode: string;
  readonly guideVersion: string;

  constructor(examCode: string, guideVersion: string) {
    super(`Unknown exam contract for (${examCode}, ${guideVersion})`);
    this.name = 'UnknownExamContractError';
    this.examCode = examCode;
    this.guideVersion = guideVersion;
  }
}

export const CCAR_F_EXAM_WORD_PATTERNS: readonly ExamWordPatternSpec[] = [
  { word: 'deterministic', pattern: /\b(?:non)?deterministic(?:ally)?\b/gi },
  { word: 'probabilistic', pattern: /\b(?:non)?probabilistic(?:ally)?\b/gi },
  { word: 'orthogonal', pattern: /\borthogonal(?:ly)?\b/gi },
  { word: 'brittle', pattern: /\bbrittle(?:ness)?\b/gi },
  { word: 'DAG', pattern: /\bDAGs?\b/g },
] as const;

const DEMO_F_CORPUS_MANIFEST: readonly CuratedDocEntry[] = [
  {
    docSlug: 'exam-guide/demo-f-v1.0',
    docTitle: 'Claude Certified Demo – Foundations Exam Guide (v1.0)',
    sourceUrl: DEMO_F_EXAM_GUIDE_PDF_URL,
    canonicalUrl: DEMO_F_EXAM_GUIDE_PDF_URL,
    sourcePortal: 'exam_guide',
    examDomains: [
      'demof-d1',
      'demof-d2',
      'demof-d3',
      'demof-d4',
      'demof-d5',
      'demof-d6',
      'demof-d7',
      'demof-d8',
    ],
    taskStatements: [
      'demof-ts-1',
      'demof-ts-2',
      'demof-ts-3',
      'demof-ts-4',
      'demof-ts-5',
      'demof-ts-6',
      'demof-ts-7',
      'demof-ts-8',
    ],
    productArea: 'exam-guide',
    scopeStatus: 'core',
    kind: 'exam_guide_pdf',
  },
  {
    docSlug: 'agent-sdk/agent-loop',
    docTitle: 'Claude Agent SDK — The Agent Loop',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
    sourcePortal: 'code_docs',
    examDomains: ['demof-d3'],
    taskStatements: ['demof-ts-3'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/overview',
    docTitle: 'Claude Agent SDK — Overview',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/overview.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/overview',
    sourcePortal: 'code_docs',
    examDomains: ['demof-d3'],
    taskStatements: ['demof-ts-3'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'anthropic-research/building-effective-agents',
    docTitle: 'Anthropic Research — Building Effective Agents',
    sourceUrl: 'https://www.anthropic.com/research/building-effective-agents',
    canonicalUrl: 'https://www.anthropic.com/research/building-effective-agents',
    sourcePortal: 'anthropic_research',
    examDomains: ['demof-d3'],
    taskStatements: ['demof-ts-3'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'html_article',
  },
  {
    docSlug: 'platform/handle-tool-calls',
    docTitle: 'Claude API — Handle Tool Calls and Errors',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls',
    sourcePortal: 'platform_docs',
    examDomains: ['demof-d1'],
    taskStatements: ['demof-ts-1'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/handling-stop-reasons',
    docTitle: 'Claude API — Handling Stop Reasons',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
    sourcePortal: 'platform_docs',
    examDomains: ['demof-d1', 'demof-d3'],
    taskStatements: ['demof-ts-1', 'demof-ts-3'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/how-tool-use-works',
    docTitle: 'Claude API — How to Implement Tool Use',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works',
    sourcePortal: 'platform_docs',
    examDomains: ['demof-d2'],
    taskStatements: ['demof-ts-2'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
] as const;

/**
 * Seeded server-only corpus manifest for `('ccdv-f', '1.1')`: the v1.1 Exam Guide plus the 6 core docs
 * that the Shared Lessons `topic-1-1-lesson-1` and `topic-1-1-lesson-2` cite (#232), then the pages
 * that each Topic adds.
 */
const CCDV_F_CORPUS_MANIFEST: readonly CuratedDocEntry[] = [
  {
    docSlug: 'exam-guide/ccdv-f-v1.1',
    docTitle: 'Claude Certified Developer – Foundations Exam Guide (v1.1)',
    sourceUrl: CCDV_F_EXAM_GUIDE_PDF_URL,
    canonicalUrl: CCDV_F_EXAM_GUIDE_PDF_URL,
    sourcePortal: 'exam_guide',
    examDomains: [
      'ccdvf-d1',
      'ccdvf-d2',
      'ccdvf-d3',
      'ccdvf-d4',
      'ccdvf-d5',
      'ccdvf-d6',
      'ccdvf-d7',
      'ccdvf-d8',
    ],
    taskStatements: [
      'ccdvf-architecture-and-runtime-selection',
      'ccdvf-agent-sdk-construction-and-hooks',
      'ccdvf-agent-pattern-diagnosis',
      'ccdvf-messages-api-mechanics',
      'ccdvf-application-boundary-and-surface-behavior',
      'ccdvf-configuration-and-sdlc-integration',
      'ccdvf-integration-resilience',
      'ccdvf-claude-code-operation',
      'ccdvf-claude-code-customization-and-extension',
      'ccdvf-evaluation-design',
      'ccdvf-failure-mode-diagnosis',
      'ccdvf-generation-mechanics-and-model-options',
      'ccdvf-model-tier-selection-and-release-planning',
      'ccdvf-cost-diagnosis-and-optimization',
      'ccdvf-context-management-for-long-running-sessions',
      'ccdvf-prompt-revision',
      'ccdvf-structured-output-and-defensive-parsing',
      'ccdvf-grounding-and-source-citation',
      'ccdvf-prompt-injection-and-jailbreak-defense',
      'ccdvf-deterministic-guardrails-and-least-privilege',
      'ccdvf-api-key-and-credential-handling',
      'ccdvf-tool-design-and-response-shaping',
      'ccdvf-mcp-server-development-and-integration',
      'ccdvf-capability-mechanism-selection',
    ],
    productArea: 'exam-guide',
    scopeStatus: 'core',
    kind: 'exam_guide_pdf',
  },
  {
    docSlug: 'agent-sdk/agent-loop',
    docTitle: 'Claude Agent SDK — The Agent Loop',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d1'],
    taskStatements: ['ccdvf-agent-sdk-construction-and-hooks', 'ccdvf-agent-pattern-diagnosis'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/overview',
    docTitle: 'Claude Agent SDK — Overview',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/overview.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/overview',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d1'],
    taskStatements: ['ccdvf-architecture-and-runtime-selection', 'ccdvf-agent-sdk-construction-and-hooks'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/handling-stop-reasons',
    docTitle: 'Claude API — Handling Stop Reasons',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-messages-api-mechanics'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/handle-tool-calls',
    docTitle: 'Claude API — Handle Tool Calls and Errors',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-tool-design-and-response-shaping'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/how-tool-use-works',
    docTitle: 'Claude API — How to Implement Tool Use',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d8'],
    taskStatements: ['ccdvf-messages-api-mechanics', 'ccdvf-tool-design-and-response-shaping'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'anthropic-research/building-effective-agents',
    docTitle: 'Anthropic Research — Building Effective Agents',
    sourceUrl: 'https://www.anthropic.com/research/building-effective-agents',
    canonicalUrl: 'https://www.anthropic.com/research/building-effective-agents',
    sourcePortal: 'anthropic_research',
    examDomains: ['ccdvf-d1'],
    taskStatements: ['ccdvf-architecture-and-runtime-selection'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'html_article',
  },
  // Topic 1: ccdvf-requests (#233)
  {
    docSlug: 'platform/working-with-messages',
    docTitle: 'Claude API — Using the Messages API',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/working-with-messages.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/working-with-messages',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-messages-api-mechanics'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/files',
    docTitle: 'Claude API — Files API',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/files.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/files',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-integration-resilience', 'ccdvf-messages-api-mechanics'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/messages-create',
    docTitle: 'Claude API — Create a Message Reference',
    sourceUrl: 'https://platform.claude.com/docs/en/api/messages/create.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/api/messages/create',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-messages-api-mechanics'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/server-tools',
    docTitle: 'Claude API — Server Tools',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/server-tools.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/server-tools',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d8'],
    taskStatements: ['ccdvf-messages-api-mechanics', 'ccdvf-tool-design-and-response-shaping'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/vision',
    docTitle: 'Claude API — Vision',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/vision.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/vision',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-messages-api-mechanics'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/pdf-support',
    docTitle: 'Claude API — PDF Support',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/pdf-support.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/pdf-support',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-messages-api-mechanics', 'ccdvf-integration-resilience'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/streaming',
    docTitle: 'Claude API — Streaming Messages',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/streaming.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/streaming',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-messages-api-mechanics', 'ccdvf-integration-resilience'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/strict-tool-use',
    docTitle: 'Claude API — Strict Tool Use',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/strict-tool-use.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/strict-tool-use',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d8'],
    taskStatements: ['ccdvf-messages-api-mechanics', 'ccdvf-tool-design-and-response-shaping'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/handle-streaming-refusals',
    docTitle: 'Claude API — Streaming Refusals',
    sourceUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/handle-streaming-refusals.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/handle-streaming-refusals',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-integration-resilience'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/handle-errors',
    docTitle: 'Claude API — Handle Errors with the SDK',
    sourceUrl: 'https://platform.claude.com/docs/en/api/handle-errors.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/api/handle-errors',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-integration-resilience'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/errors',
    docTitle: 'Claude API — Errors',
    sourceUrl: 'https://platform.claude.com/docs/en/api/errors.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/api/errors',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-integration-resilience'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/rate-limits',
    docTitle: 'Claude API — Rate Limits',
    sourceUrl: 'https://platform.claude.com/docs/en/api/rate-limits.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/api/rate-limits',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-integration-resilience'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/server-side-fallback',
    docTitle: 'Claude API — Server-Side Fallback',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/server-side-fallback.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/server-side-fallback',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-integration-resilience'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/model-config',
    docTitle: 'Claude Code — Model Configuration',
    sourceUrl: 'https://code.claude.com/docs/en/model-config.md',
    canonicalUrl: 'https://code.claude.com/docs/en/model-config',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-integration-resilience'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/refusals-and-fallback',
    docTitle: 'Claude API — Refusals and Fallback',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-integration-resilience'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/refusals-and-fallback-troubleshooting',
    docTitle: 'Claude API — Refusals and Fallback Troubleshooting',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/troubleshooting.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/refusals-and-fallback/troubleshooting',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-integration-resilience'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/troubleshooting-tool-use',
    docTitle: 'Claude API — Troubleshooting Tool Use',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/troubleshooting-tool-use.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/troubleshooting-tool-use',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d8'],
    taskStatements: ['ccdvf-integration-resilience', 'ccdvf-tool-design-and-response-shaping'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  // Topic 2: ccdvf-claude-code (#238)
  {
    docSlug: 'claude-code/debug-your-config',
    docTitle: 'Claude Code — Debug Your Configuration',
    sourceUrl: 'https://code.claude.com/docs/en/debug-your-config.md',
    canonicalUrl: 'https://code.claude.com/docs/en/debug-your-config',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-operation'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/claude-code-on-the-web',
    docTitle: 'Claude Code — Use Claude Code in the Cloud',
    sourceUrl: 'https://code.claude.com/docs/en/claude-code-on-the-web.md',
    canonicalUrl: 'https://code.claude.com/docs/en/claude-code-on-the-web',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-operation'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/platforms',
    docTitle: 'Claude Code — Platforms and Integrations',
    sourceUrl: 'https://code.claude.com/docs/en/platforms.md',
    canonicalUrl: 'https://code.claude.com/docs/en/platforms',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-operation'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/permission-modes',
    docTitle: 'Claude Code — Permission Modes',
    sourceUrl: 'https://code.claude.com/docs/en/permission-modes.md',
    canonicalUrl: 'https://code.claude.com/docs/en/permission-modes',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-operation'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/remote-control',
    docTitle: 'Claude Code — Remote Control',
    sourceUrl: 'https://code.claude.com/docs/en/remote-control.md',
    canonicalUrl: 'https://code.claude.com/docs/en/remote-control',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-operation'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/cloud-environments',
    docTitle: 'Claude Code — Cloud Environments',
    sourceUrl: 'https://code.claude.com/docs/en/cloud-environments.md',
    canonicalUrl: 'https://code.claude.com/docs/en/cloud-environments',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3', 'ccdvf-d2'],
    taskStatements: [
      'ccdvf-claude-code-operation',
      'ccdvf-application-boundary-and-surface-behavior',
    ],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/desktop',
    docTitle: 'Claude Code — Desktop App',
    sourceUrl: 'https://code.claude.com/docs/en/desktop.md',
    canonicalUrl: 'https://code.claude.com/docs/en/desktop',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-operation'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/mobile',
    docTitle: 'Claude Code — Mobile',
    sourceUrl: 'https://code.claude.com/docs/en/mobile.md',
    canonicalUrl: 'https://code.claude.com/docs/en/mobile',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-operation'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/sessions',
    docTitle: 'Claude Code — Manage Sessions',
    sourceUrl: 'https://code.claude.com/docs/en/sessions.md',
    canonicalUrl: 'https://code.claude.com/docs/en/sessions',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-operation'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/checkpointing',
    docTitle: 'Claude Code — Checkpointing',
    sourceUrl: 'https://code.claude.com/docs/en/checkpointing.md',
    canonicalUrl: 'https://code.claude.com/docs/en/checkpointing',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-operation'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/quickstart',
    docTitle: 'Claude Code — Quickstart',
    sourceUrl: 'https://code.claude.com/docs/en/quickstart.md',
    canonicalUrl: 'https://code.claude.com/docs/en/quickstart',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-operation'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/features-overview',
    docTitle: 'Claude Code — Extend Claude Code',
    sourceUrl: 'https://code.claude.com/docs/en/features-overview.md',
    canonicalUrl: 'https://code.claude.com/docs/en/features-overview',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3', 'ccdvf-d8'],
    taskStatements: [
      'ccdvf-claude-code-customization-and-extension',
      'ccdvf-capability-mechanism-selection',
    ],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/plugins-overview',
    docTitle: 'Claude Code — Plugins Overview',
    sourceUrl: 'https://code.claude.com/docs/en/plugins/overview.md',
    canonicalUrl: 'https://code.claude.com/docs/en/plugins/overview',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-customization-and-extension'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/plugins-create',
    docTitle: 'Claude Code — Create a Plugin',
    sourceUrl: 'https://code.claude.com/docs/en/plugins/create.md',
    canonicalUrl: 'https://code.claude.com/docs/en/plugins/create',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-customization-and-extension'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/plugins-components',
    docTitle: 'Claude Code — Plugin Components',
    sourceUrl: 'https://code.claude.com/docs/en/plugins/components.md',
    canonicalUrl: 'https://code.claude.com/docs/en/plugins/components',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-customization-and-extension'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/plugins-manifest-reference',
    docTitle: 'Claude Code — Plugin Manifest Reference',
    sourceUrl: 'https://code.claude.com/docs/en/plugins/manifest-reference.md',
    canonicalUrl: 'https://code.claude.com/docs/en/plugins/manifest-reference',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-customization-and-extension'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/plugins-publish',
    docTitle: 'Claude Code — Publish and Distribute a Plugin',
    sourceUrl: 'https://code.claude.com/docs/en/plugins/publish.md',
    canonicalUrl: 'https://code.claude.com/docs/en/plugins/publish',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-customization-and-extension'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/plugins-create-marketplace',
    docTitle: 'Claude Code — Create a Plugin Marketplace',
    sourceUrl: 'https://code.claude.com/docs/en/plugins/create-marketplace.md',
    canonicalUrl: 'https://code.claude.com/docs/en/plugins/create-marketplace',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-customization-and-extension'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/plugins-install',
    docTitle: 'Claude Code — Install and Manage Plugins',
    sourceUrl: 'https://code.claude.com/docs/en/plugins/install.md',
    canonicalUrl: 'https://code.claude.com/docs/en/plugins/install',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3'],
    taskStatements: ['ccdvf-claude-code-customization-and-extension'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/memory',
    docTitle: 'Claude Code — Memory, CLAUDE.md, and Path Rules',
    sourceUrl: 'https://code.claude.com/docs/en/memory.md',
    canonicalUrl: 'https://code.claude.com/docs/en/memory',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3', 'ccdvf-d1', 'ccdvf-d2'],
    taskStatements: [
      'ccdvf-claude-code-operation',
      'ccdvf-claude-code-customization-and-extension',
      'ccdvf-agent-pattern-diagnosis',
      'ccdvf-application-boundary-and-surface-behavior',
    ],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/best-practices',
    docTitle: 'Claude Code — Best Practices for Agentic Coding',
    sourceUrl: 'https://code.claude.com/docs/en/best-practices.md',
    canonicalUrl: 'https://code.claude.com/docs/en/best-practices',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3', 'ccdvf-d6', 'ccdvf-d1', 'ccdvf-d2'],
    taskStatements: [
      'ccdvf-claude-code-operation',
      'ccdvf-context-management-for-long-running-sessions',
      'ccdvf-agent-pattern-diagnosis',
      'ccdvf-configuration-and-sdlc-integration',
    ],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/context-window',
    docTitle: 'Claude Code — Context Window Management',
    sourceUrl: 'https://code.claude.com/docs/en/context-window.md',
    canonicalUrl: 'https://code.claude.com/docs/en/context-window',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3', 'ccdvf-d6'],
    taskStatements: [
      'ccdvf-claude-code-operation',
      'ccdvf-context-management-for-long-running-sessions',
    ],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/settings',
    docTitle: 'Claude Code — Settings & Configuration Precedence',
    sourceUrl: 'https://code.claude.com/docs/en/settings.md',
    canonicalUrl: 'https://code.claude.com/docs/en/settings',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3', 'ccdvf-d2'],
    taskStatements: ['ccdvf-claude-code-operation', 'ccdvf-configuration-and-sdlc-integration'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/permissions',
    docTitle: 'Claude Code — Permissions & Settings Rules',
    sourceUrl: 'https://code.claude.com/docs/en/permissions.md',
    canonicalUrl: 'https://code.claude.com/docs/en/permissions',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3', 'ccdvf-d2', 'ccdvf-d7'],
    taskStatements: [
      'ccdvf-claude-code-operation',
      'ccdvf-configuration-and-sdlc-integration',
      'ccdvf-deterministic-guardrails-and-least-privilege',
    ],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/hooks',
    docTitle: 'Claude Code — Hooks Reference',
    sourceUrl: 'https://code.claude.com/docs/en/hooks.md',
    canonicalUrl: 'https://code.claude.com/docs/en/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3', 'ccdvf-d1', 'ccdvf-d7'],
    taskStatements: [
      'ccdvf-claude-code-customization-and-extension',
      'ccdvf-agent-sdk-construction-and-hooks',
      'ccdvf-deterministic-guardrails-and-least-privilege',
    ],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/hooks-guide',
    docTitle: 'Claude Code — Automate Workflows with Hooks',
    sourceUrl: 'https://code.claude.com/docs/en/hooks-guide.md',
    canonicalUrl: 'https://code.claude.com/docs/en/hooks-guide',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3', 'ccdvf-d1'],
    taskStatements: [
      'ccdvf-claude-code-customization-and-extension',
      'ccdvf-agent-sdk-construction-and-hooks',
    ],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/skills',
    docTitle: 'Claude Code — Extend with Skills',
    sourceUrl: 'https://code.claude.com/docs/en/skills.md',
    canonicalUrl: 'https://code.claude.com/docs/en/skills',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3', 'ccdvf-d8', 'ccdvf-d1'],
    taskStatements: [
      'ccdvf-claude-code-customization-and-extension',
      'ccdvf-capability-mechanism-selection',
      'ccdvf-agent-pattern-diagnosis',
    ],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/sub-agents',
    docTitle: 'Claude Code — Create Custom Subagents',
    sourceUrl: 'https://code.claude.com/docs/en/sub-agents.md',
    canonicalUrl: 'https://code.claude.com/docs/en/sub-agents',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3', 'ccdvf-d6', 'ccdvf-d1'],
    taskStatements: [
      'ccdvf-claude-code-customization-and-extension',
      'ccdvf-claude-code-operation',
      'ccdvf-context-management-for-long-running-sessions',
      'ccdvf-architecture-and-runtime-selection',
      'ccdvf-agent-pattern-diagnosis',
    ],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  // Topic 3: ccdvf-tools-and-mcp (#239)
  {
    docSlug: 'platform/programmatic-tool-calling',
    docTitle: 'Claude API — Programmatic Tool Calling',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/programmatic-tool-calling',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-tool-design-and-response-shaping'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/parallel-tool-use',
    docTitle: 'Claude API — Parallel Tool Use',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/parallel-tool-use.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/parallel-tool-use',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-tool-design-and-response-shaping'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'anthropic-research/writing-tools-for-agents',
    docTitle: 'Anthropic Research — Writing Tools for Agents',
    sourceUrl: 'https://www.anthropic.com/research/writing-tools-for-agents',
    canonicalUrl: 'https://www.anthropic.com/research/writing-tools-for-agents',
    sourcePortal: 'anthropic_research',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-tool-design-and-response-shaping'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'html_article',
  },
  {
    docSlug: 'platform/tool-use-overview',
    docTitle: 'Claude API — Tool Use Overview',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-tool-design-and-response-shaping', 'ccdvf-capability-mechanism-selection'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'mcp/server-concepts',
    docTitle: 'MCP — Server Concepts',
    sourceUrl: 'https://modelcontextprotocol.io/docs/2026-07-28/learn/server-concepts.md',
    canonicalUrl: 'https://modelcontextprotocol.io/docs/2026-07-28/learn/server-concepts',
    sourcePortal: 'mcp_spec',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-mcp-server-development-and-integration'],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'mcp/build-server',
    docTitle: 'MCP — Build an MCP Server',
    sourceUrl: 'https://modelcontextprotocol.io/docs/2026-07-28/develop/build-server.md',
    canonicalUrl: 'https://modelcontextprotocol.io/docs/2026-07-28/develop/build-server',
    sourcePortal: 'mcp_spec',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-mcp-server-development-and-integration'],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'mcp/inspector',
    docTitle: 'MCP — Inspector',
    sourceUrl: 'https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector.md',
    canonicalUrl: 'https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector',
    sourcePortal: 'mcp_spec',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-mcp-server-development-and-integration'],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'mcp/stdio',
    docTitle: 'MCP Specification (2026-07-28) — stdio Transport',
    sourceUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio.md',
    canonicalUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio',
    sourcePortal: 'mcp_spec',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-mcp-server-development-and-integration'],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'mcp/streamable-http',
    docTitle: 'MCP Specification (2026-07-28) — Streamable HTTP Transport',
    sourceUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http.md',
    canonicalUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http',
    sourcePortal: 'mcp_spec',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-mcp-server-development-and-integration'],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'mcp/authorization',
    docTitle: 'MCP — Authorization Tutorial',
    sourceUrl: 'https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/authorization.md',
    canonicalUrl: 'https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/authorization',
    sourcePortal: 'mcp_spec',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-mcp-server-development-and-integration'],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'mcp/security-best-practices',
    docTitle: 'MCP — Security Best Practices',
    sourceUrl: 'https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices.md',
    canonicalUrl: 'https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices',
    sourcePortal: 'mcp_spec',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-mcp-server-development-and-integration'],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/mcp-connector',
    docTitle: 'Claude API — MCP Connector',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/mcp-connector.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/mcp-connector',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-mcp-server-development-and-integration', 'ccdvf-capability-mechanism-selection'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/tool-reference',
    docTitle: 'Claude API — Tool Reference',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-reference.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-reference',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-capability-mechanism-selection', 'ccdvf-tool-design-and-response-shaping'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/agent-skills-overview',
    docTitle: 'Claude API — Agent Skills Overview',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/agent-skills/overview',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-capability-mechanism-selection'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/define-tools',
    docTitle: 'Claude API — Define Tools',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d8', 'ccdvf-d6'],
    taskStatements: [
      'ccdvf-tool-design-and-response-shaping',
      'ccdvf-structured-output-and-defensive-parsing',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/tool-search-tool',
    docTitle: 'Claude API — Tool Search Tool',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-tool-design-and-response-shaping'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/mcp',
    docTitle: 'Claude Code — Connect to MCP Servers',
    sourceUrl: 'https://code.claude.com/docs/en/mcp.md',
    canonicalUrl: 'https://code.claude.com/docs/en/mcp',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d8', 'ccdvf-d3'],
    taskStatements: [
      'ccdvf-mcp-server-development-and-integration',
      'ccdvf-capability-mechanism-selection',
      'ccdvf-tool-design-and-response-shaping',
      'ccdvf-claude-code-operation',
    ],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/mcp',
    docTitle: 'Claude Agent SDK — Connect to MCP Servers',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/mcp.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/mcp',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d8'],
    taskStatements: [
      'ccdvf-mcp-server-development-and-integration',
      'ccdvf-capability-mechanism-selection',
    ],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/tools-reference',
    docTitle: 'Claude Code — Built-In Tools Reference',
    sourceUrl: 'https://code.claude.com/docs/en/tools-reference.md',
    canonicalUrl: 'https://code.claude.com/docs/en/tools-reference',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-capability-mechanism-selection'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'mcp/spec-server-tools',
    docTitle: 'MCP Specification (2026-07-28) — Server Tools',
    sourceUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/server/tools.md',
    canonicalUrl: 'https://modelcontextprotocol.io/specification/2026-07-28/server/tools',
    sourcePortal: 'mcp_spec',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-tool-design-and-response-shaping', 'ccdvf-mcp-server-development-and-integration'],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'mcp/architecture-overview',
    docTitle: 'MCP — Architecture Overview',
    sourceUrl: 'https://modelcontextprotocol.io/docs/learn/architecture.md',
    canonicalUrl: 'https://modelcontextprotocol.io/docs/learn/architecture',
    sourcePortal: 'mcp_spec',
    examDomains: ['ccdvf-d8'],
    taskStatements: ['ccdvf-mcp-server-development-and-integration'],
    productArea: 'mcp',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/structured-outputs',
    docTitle: 'Claude API — Structured Outputs',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d8', 'ccdvf-d6', 'ccdvf-d2'],
    taskStatements: [
      'ccdvf-tool-design-and-response-shaping',
      'ccdvf-structured-output-and-defensive-parsing',
      'ccdvf-messages-api-mechanics',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/structured-outputs-schema-rules',
    docTitle: 'Claude API — Structured Outputs Schema Rules',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d8', 'ccdvf-d6'],
    taskStatements: [
      'ccdvf-tool-design-and-response-shaping',
      'ccdvf-structured-output-and-defensive-parsing',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  // Topic 4: ccdvf-prompts-and-data (#240)
  {
    docSlug: 'platform/prompt-engineering-be-clear',
    docTitle: 'Claude API — Be Clear, Direct, and Explicit',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/be-clear-and-direct.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/be-clear-and-direct',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: ['ccdvf-prompt-revision'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/prompt-engineering-xml-tags',
    docTitle: 'Claude API — Use XML Tags to Structure Prompts',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/use-xml-tags.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/use-xml-tags',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: ['ccdvf-prompt-revision'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/code-review-customize',
    docTitle: 'Claude Code — Customize Code Review (REVIEW.md)',
    sourceUrl: 'https://code.claude.com/docs/en/code-review-customize.md',
    canonicalUrl: 'https://code.claude.com/docs/en/code-review-customize',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: ['ccdvf-prompt-revision'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/multishot-prompting',
    docTitle: 'Claude API — Multishot (Few-Shot) Prompting',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/multishot-prompting.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/multishot-prompting',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: ['ccdvf-prompt-revision'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/reduce-hallucinations',
    docTitle: 'Claude API — Reduce Hallucinations & Grounding',
    sourceUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-hallucinations',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: [
      'ccdvf-prompt-revision',
      'ccdvf-structured-output-and-defensive-parsing',
      'ccdvf-grounding-and-source-citation',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/chain-prompts',
    docTitle: 'Claude API — Chain Complex Prompts & Multi-Pass Verification',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/chain-prompts.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/chain-prompts',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: ['ccdvf-structured-output-and-defensive-parsing', 'ccdvf-prompt-revision'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/claude-prompting-best-practices',
    docTitle: 'Claude API — Prompting Best Practices',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6', 'ccdvf-d4'],
    taskStatements: [
      'ccdvf-prompt-revision',
      'ccdvf-structured-output-and-defensive-parsing',
      'ccdvf-grounding-and-source-citation',
      'ccdvf-failure-mode-diagnosis',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/structured-outputs-earlier-models',
    docTitle: 'Claude API — Structured Outputs on Claude 5.5 and Earlier',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs/earlier-models.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs/earlier-models',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: ['ccdvf-structured-output-and-defensive-parsing'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/structured-outputs-sdk-helpers',
    docTitle: 'Claude API — Structured Outputs SDK Helpers',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs/sdk-helpers.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs/sdk-helpers',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: ['ccdvf-structured-output-and-defensive-parsing'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/fine-grained-tool-streaming',
    docTitle: 'Claude API — Fine-Grained Tool Streaming',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/fine-grained-tool-streaming',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6', 'ccdvf-d8'],
    taskStatements: [
      'ccdvf-structured-output-and-defensive-parsing',
      'ccdvf-tool-design-and-response-shaping',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/structured-outputs-troubleshooting',
    docTitle: 'Claude API — Structured Outputs Troubleshooting',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs/troubleshooting.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs/troubleshooting',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: [
      'ccdvf-structured-output-and-defensive-parsing',
      'ccdvf-grounding-and-source-citation',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/citations',
    docTitle: 'Claude API — Citations & Source Provenance',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/citations.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/citations',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: [
      'ccdvf-structured-output-and-defensive-parsing',
      'ccdvf-grounding-and-source-citation',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  // Topic 5: ccdvf-documents-and-long-chats (#241)
  {
    docSlug: 'platform/prompt-caching-overview',
    docTitle: 'Claude API — Prompt Caching',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-caching.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-caching',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d5', 'ccdvf-d6', 'ccdvf-d2'],
    taskStatements: [
      'ccdvf-cost-diagnosis-and-optimization',
      'ccdvf-context-management-for-long-running-sessions',
      'ccdvf-grounding-and-source-citation',
      'ccdvf-messages-api-mechanics',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/search-results',
    docTitle: 'Claude API — Search Results',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/search-results.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/search-results',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: ['ccdvf-grounding-and-source-citation'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/customer-support-chat',
    docTitle: 'Claude API — Customer Support Agent',
    sourceUrl: 'https://platform.claude.com/docs/en/about-claude/use-case-guides/customer-support-chat.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/about-claude/use-case-guides/customer-support-chat',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: ['ccdvf-grounding-and-source-citation'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/glossary',
    docTitle: 'Claude API — Glossary',
    sourceUrl: 'https://platform.claude.com/docs/en/about-claude/glossary.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/about-claude/glossary',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6', 'ccdvf-d4', 'ccdvf-d5'],
    taskStatements: [
      'ccdvf-grounding-and-source-citation',
      'ccdvf-context-management-for-long-running-sessions',
      'ccdvf-failure-mode-diagnosis',
      'ccdvf-generation-mechanics-and-model-options',
      'ccdvf-model-tier-selection-and-release-planning',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'anthropic-research/contextual-retrieval',
    docTitle: 'Anthropic Research — Introducing Contextual Retrieval',
    sourceUrl: 'https://www.anthropic.com/research/contextual-retrieval',
    canonicalUrl: 'https://www.anthropic.com/research/contextual-retrieval',
    sourcePortal: 'anthropic_research',
    examDomains: ['ccdvf-d6'],
    taskStatements: ['ccdvf-grounding-and-source-citation'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'html_article',
  },
  {
    docSlug: 'platform/compaction-on-demand',
    docTitle: 'Claude API — Compaction on Demand',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: ['ccdvf-context-management-for-long-running-sessions'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/context-windows',
    docTitle: 'Claude API — Context Windows',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/context-windows.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/context-windows',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6', 'ccdvf-d4'],
    taskStatements: [
      'ccdvf-context-management-for-long-running-sessions',
      'ccdvf-failure-mode-diagnosis',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/context-editing',
    docTitle: 'Claude API — Context Editing',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/context-editing.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/context-editing',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: ['ccdvf-context-management-for-long-running-sessions'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/manage-tool-context',
    docTitle: 'Claude API — Manage Tool Context',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/manage-tool-context.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/manage-tool-context',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6', 'ccdvf-d8'],
    taskStatements: ['ccdvf-context-management-for-long-running-sessions', 'ccdvf-tool-design-and-response-shaping'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/preserved-thinking-prefix-checks',
    docTitle: 'Claude API — Preserved Thinking Prefix Checks',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: ['ccdvf-context-management-for-long-running-sessions'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'anthropic-articles/effective-context-engineering',
    docTitle: 'Anthropic — Effective Context Engineering for AI Agents',
    sourceUrl: 'https://www.anthropic.com/research/effective-context-engineering-for-ai-agents',
    canonicalUrl: 'https://www.anthropic.com/research/effective-context-engineering-for-ai-agents',
    sourcePortal: 'anthropic_research',
    examDomains: ['ccdvf-d6', 'ccdvf-d1'],
    taskStatements: [
      'ccdvf-context-management-for-long-running-sessions',
      'ccdvf-architecture-and-runtime-selection',
      'ccdvf-agent-pattern-diagnosis',
    ],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'html_article',
  },
  {
    docSlug: 'agent-sdk/subagents',
    docTitle: 'Claude Agent SDK — Subagents',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/subagents.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/subagents',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d1', 'ccdvf-d6'],
    taskStatements: [
      'ccdvf-agent-sdk-construction-and-hooks',
      'ccdvf-context-management-for-long-running-sessions',
      'ccdvf-architecture-and-runtime-selection',
      'ccdvf-agent-pattern-diagnosis',
    ],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/common-workflows',
    docTitle: 'Claude Code — Common Workflows (Plan Mode & Iterative Refinement)',
    sourceUrl: 'https://code.claude.com/docs/en/common-workflows.md',
    canonicalUrl: 'https://code.claude.com/docs/en/common-workflows',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d3', 'ccdvf-d1'],
    taskStatements: ['ccdvf-claude-code-operation', 'ccdvf-agent-pattern-diagnosis'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/compaction',
    docTitle: 'Claude API — Context Compaction',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/compaction.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/compaction',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: ['ccdvf-context-management-for-long-running-sessions'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  // Topic 6: ccdvf-agent-design (#242)
  {
    docSlug: 'claude-code/workflows',
    docTitle: 'Claude Code — Dynamic Workflows',
    sourceUrl: 'https://code.claude.com/docs/en/workflows.md',
    canonicalUrl: 'https://code.claude.com/docs/en/workflows',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d1'],
    taskStatements: ['ccdvf-architecture-and-runtime-selection'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/observability',
    docTitle: 'Claude Agent SDK — Observability with OpenTelemetry',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/observability.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/observability',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d1', 'ccdvf-d4'],
    taskStatements: ['ccdvf-architecture-and-runtime-selection', 'ccdvf-failure-mode-diagnosis'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/managed-agents-secure-deployment-monitoring',
    docTitle: 'Claude Managed Agents — Monitor and Retain Sessions',
    sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/secure-deployment-monitoring.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/secure-deployment-monitoring',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d1'],
    taskStatements: ['ccdvf-architecture-and-runtime-selection'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/managed-agents-multiagent-orchestration',
    docTitle: 'Claude Managed Agents — Multiagent Orchestration',
    sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/multiagent-orchestration.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/multiagent-orchestration',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d1'],
    taskStatements: ['ccdvf-architecture-and-runtime-selection'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/session-storage',
    docTitle: 'Claude Agent SDK — Session Storage',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/session-storage.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/session-storage',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d1', 'ccdvf-d2'],
    taskStatements: ['ccdvf-architecture-and-runtime-selection', 'ccdvf-application-boundary-and-surface-behavior'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/api-and-data-retention',
    docTitle: 'Claude API — API and Data Retention',
    sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/api-and-data-retention.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/api-and-data-retention',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d1', 'ccdvf-d2', 'ccdvf-d5'],
    taskStatements: [
      'ccdvf-architecture-and-runtime-selection',
      'ccdvf-application-boundary-and-surface-behavior',
      'ccdvf-model-tier-selection-and-release-planning',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/managed-agents-overview',
    docTitle: 'Claude Managed Agents — Overview',
    sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/overview.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/overview',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d1'],
    taskStatements: ['ccdvf-architecture-and-runtime-selection'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/hosting',
    docTitle: 'Claude Agent SDK — Hosting',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/hosting.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/hosting',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d1'],
    taskStatements: ['ccdvf-architecture-and-runtime-selection'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/managed-agents-migration',
    docTitle: 'Claude Managed Agents — Migration',
    sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/migration.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/migration',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d1'],
    taskStatements: ['ccdvf-architecture-and-runtime-selection', 'ccdvf-agent-sdk-construction-and-hooks'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/managed-agents-choosing-an-environment',
    docTitle: 'Claude Managed Agents — Choosing an Environment',
    sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/choosing-an-environment.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/choosing-an-environment',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d1', 'ccdvf-d2'],
    taskStatements: ['ccdvf-architecture-and-runtime-selection', 'ccdvf-application-boundary-and-surface-behavior'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/secure-deployment',
    docTitle: 'Claude Agent SDK — Secure Deployment',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/secure-deployment.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/secure-deployment',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d1', 'ccdvf-d7'],
    taskStatements: ['ccdvf-architecture-and-runtime-selection', 'ccdvf-deterministic-guardrails-and-least-privilege'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'anthropic-research/multi-agent-research-system',
    docTitle: 'Anthropic Research — How We Built Our Multi-Agent Research System',
    sourceUrl: 'https://www.anthropic.com/research/multi-agent-research-system',
    canonicalUrl: 'https://www.anthropic.com/research/multi-agent-research-system',
    sourcePortal: 'anthropic_research',
    examDomains: ['ccdvf-d1', 'ccdvf-d4'],
    taskStatements: [
      'ccdvf-architecture-and-runtime-selection',
      'ccdvf-agent-pattern-diagnosis',
      'ccdvf-evaluation-design',
    ],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'html_article',
  },
  {
    docSlug: 'agent-sdk/hooks',
    docTitle: 'Claude Agent SDK — Hooks',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d1', 'ccdvf-d8'],
    taskStatements: [
      'ccdvf-architecture-and-runtime-selection',
      'ccdvf-agent-sdk-construction-and-hooks',
      'ccdvf-tool-design-and-response-shaping',
    ],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/sessions',
    docTitle: 'Claude Agent SDK — Sessions',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/sessions.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/sessions',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d1'],
    taskStatements: [
      'ccdvf-architecture-and-runtime-selection',
      'ccdvf-agent-sdk-construction-and-hooks',
      'ccdvf-agent-pattern-diagnosis',
    ],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  // Topic 7: ccdvf-agent-rules (#243)
  {
    docSlug: 'platform/tool-runner',
    docTitle: 'Claude API — Tool Runner',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-runner.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-runner',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d1', 'ccdvf-d8'],
    taskStatements: ['ccdvf-agent-sdk-construction-and-hooks', 'ccdvf-tool-design-and-response-shaping'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/claude-code-features',
    docTitle: 'Claude Agent SDK — Claude Code Features and Settings',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/claude-code-features.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/claude-code-features',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d1'],
    taskStatements: ['ccdvf-agent-sdk-construction-and-hooks'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/modifying-system-prompts',
    docTitle: 'Claude Agent SDK — Modifying System Prompts',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d1', 'ccdvf-d2'],
    taskStatements: [
      'ccdvf-agent-sdk-construction-and-hooks',
      'ccdvf-application-boundary-and-surface-behavior',
      'ccdvf-configuration-and-sdlc-integration',
    ],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/memory-tool',
    docTitle: 'Claude API — Memory Tool',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d1'],
    taskStatements: ['ccdvf-agent-pattern-diagnosis'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'anthropic-research/effective-harnesses-for-long-running-agents',
    docTitle: 'Anthropic Research — Effective Harnesses for Long-Running Agents',
    sourceUrl: 'https://www.anthropic.com/research/effective-harnesses-for-long-running-agents',
    canonicalUrl: 'https://www.anthropic.com/research/effective-harnesses-for-long-running-agents',
    sourcePortal: 'anthropic_research',
    examDomains: ['ccdvf-d1'],
    taskStatements: ['ccdvf-agent-pattern-diagnosis'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'html_article',
  },
  {
    docSlug: 'platform/managed-agents-session-observability',
    docTitle: 'Claude Managed Agents — Inspect Sessions and Track Usage',
    sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/session-observability.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/session-observability',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d1', 'ccdvf-d4'],
    taskStatements: ['ccdvf-agent-pattern-diagnosis', 'ccdvf-failure-mode-diagnosis'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/managed-agents-memory',
    docTitle: 'Claude Managed Agents — Agent Memory',
    sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/memory.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/memory',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d1'],
    taskStatements: ['ccdvf-agent-pattern-diagnosis'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/user-input',
    docTitle: 'Claude Agent SDK — Handle Approvals and User Input',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/user-input.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/user-input',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d1', 'ccdvf-d8'],
    taskStatements: ['ccdvf-agent-sdk-construction-and-hooks', 'ccdvf-tool-design-and-response-shaping'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'agent-sdk/permissions',
    docTitle: 'Claude Agent SDK — Permissions',
    sourceUrl: 'https://code.claude.com/docs/en/agent-sdk/permissions.md',
    canonicalUrl: 'https://code.claude.com/docs/en/agent-sdk/permissions',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d1', 'ccdvf-d8'],
    taskStatements: ['ccdvf-agent-sdk-construction-and-hooks', 'ccdvf-tool-design-and-response-shaping'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  // Topic 8: ccdvf-test-and-debug (#248)
  {
    docSlug: 'platform/develop-tests',
    docTitle: 'Claude API — Define Success Criteria and Build Evaluations',
    sourceUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/develop-tests.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/develop-tests',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d4', 'ccdvf-d6', 'ccdvf-d5', 'ccdvf-d7'],
    taskStatements: [
      'ccdvf-evaluation-design',
      'ccdvf-prompt-revision',
      'ccdvf-model-tier-selection-and-release-planning',
      'ccdvf-prompt-injection-and-jailbreak-defense',
    ],
    productArea: 'evals-observability',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'anthropic-research/demystifying-evals-for-ai-agents',
    docTitle: 'Anthropic Research — Demystifying Evals for AI Agents',
    sourceUrl: 'https://www.anthropic.com/research/demystifying-evals-for-ai-agents',
    canonicalUrl: 'https://www.anthropic.com/research/demystifying-evals-for-ai-agents',
    sourcePortal: 'anthropic_research',
    examDomains: ['ccdvf-d4', 'ccdvf-d6'],
    taskStatements: ['ccdvf-evaluation-design', 'ccdvf-failure-mode-diagnosis', 'ccdvf-prompt-revision'],
    productArea: 'evals-observability',
    scopeStatus: 'core',
    kind: 'html_article',
  },
  {
    docSlug: 'claude-code/eval-builder',
    docTitle: 'Claude Code — Eval Builder',
    sourceUrl: 'https://code.claude.com/docs/en/eval-builder.md',
    canonicalUrl: 'https://code.claude.com/docs/en/eval-builder',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d4'],
    taskStatements: ['ccdvf-evaluation-design'],
    productArea: 'evals-observability',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'anthropic-research/statistical-approach-to-model-evals',
    docTitle: 'Anthropic Research — A Statistical Approach to Model Evaluations',
    sourceUrl: 'https://www.anthropic.com/research/statistical-approach-to-model-evals',
    canonicalUrl: 'https://www.anthropic.com/research/statistical-approach-to-model-evals',
    sourcePortal: 'anthropic_research',
    examDomains: ['ccdvf-d4'],
    taskStatements: ['ccdvf-evaluation-design'],
    productArea: 'evals-observability',
    scopeStatus: 'core',
    kind: 'html_article',
  },
  {
    docSlug: 'claude-code/plugin-evals',
    docTitle: 'Claude Code — Plugin Evals',
    sourceUrl: 'https://code.claude.com/docs/en/plugin-evals.md',
    canonicalUrl: 'https://code.claude.com/docs/en/plugin-evals',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d4', 'ccdvf-d6'],
    taskStatements: ['ccdvf-evaluation-design', 'ccdvf-prompt-revision'],
    productArea: 'evals-observability',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/increase-consistency',
    docTitle: 'Claude API — Increase Output Consistency',
    sourceUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/increase-consistency.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/increase-consistency',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d4'],
    taskStatements: ['ccdvf-failure-mode-diagnosis'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/prompt-engineering-overview',
    docTitle: 'Claude API — Prompt Engineering Overview',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/overview.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/overview',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6'],
    taskStatements: ['ccdvf-prompt-revision'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/optimizing-for-cost-and-intelligence',
    docTitle: 'Claude API — Optimizing for Cost and Intelligence',
    sourceUrl: 'https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/about-claude/models/optimizing-for-cost-and-intelligence',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d5', 'ccdvf-d6', 'ccdvf-d2'],
    taskStatements: [
      'ccdvf-model-tier-selection-and-release-planning',
      'ccdvf-cost-diagnosis-and-optimization',
      'ccdvf-prompt-revision',
      'ccdvf-configuration-and-sdlc-integration',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/model-deprecations',
    docTitle: 'Claude API — Model Deprecations',
    sourceUrl: 'https://platform.claude.com/docs/en/about-claude/model-deprecations.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/about-claude/model-deprecations',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d5', 'ccdvf-d6', 'ccdvf-d2'],
    taskStatements: [
      'ccdvf-model-tier-selection-and-release-planning',
      'ccdvf-prompt-revision',
      'ccdvf-configuration-and-sdlc-integration',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/api-migration-2026-10-21',
    docTitle: 'Claude API — Migrate to API Version 2026-10-21',
    sourceUrl: 'https://platform.claude.com/docs/en/api/migration-2026-10-21.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/api/migration-2026-10-21',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d4', 'ccdvf-d5', 'ccdvf-d2'],
    taskStatements: [
      'ccdvf-failure-mode-diagnosis',
      'ccdvf-generation-mechanics-and-model-options',
      'ccdvf-messages-api-mechanics',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/tool-use-with-prompt-caching',
    docTitle: 'Claude API — Tool Use with Prompt Caching',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-use-with-prompt-caching.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-use-with-prompt-caching',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d5'],
    taskStatements: ['ccdvf-messages-api-mechanics', 'ccdvf-cost-diagnosis-and-optimization'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/batch-processing',
    docTitle: 'Claude API — Message Batches API',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/batch-processing.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/batch-processing',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d5'],
    taskStatements: ['ccdvf-messages-api-mechanics', 'ccdvf-cost-diagnosis-and-optimization'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/mid-conversation-system-messages',
    docTitle: 'Claude API — Mid-Conversation System Messages',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/mid-conversation-system-messages',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d6', 'ccdvf-d7'],
    taskStatements: [
      'ccdvf-application-boundary-and-surface-behavior',
      'ccdvf-prompt-revision',
      'ccdvf-prompt-injection-and-jailbreak-defense',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/system-prompts-release-notes',
    docTitle: 'Claude Release Notes — System Prompts',
    sourceUrl: 'https://platform.claude.com/docs/en/release-notes/system-prompts/overview.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/release-notes/system-prompts/overview',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-application-boundary-and-surface-behavior'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/headless',
    docTitle: 'Claude Code — Run Programmatically (CI/CD & Headless)',
    sourceUrl: 'https://code.claude.com/docs/en/headless.md',
    canonicalUrl: 'https://code.claude.com/docs/en/headless',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d3'],
    taskStatements: [
      'ccdvf-configuration-and-sdlc-integration',
      'ccdvf-claude-code-operation',
      'ccdvf-application-boundary-and-surface-behavior',
    ],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/github-actions',
    docTitle: 'Claude Code — GitHub Actions CI/CD Integration',
    sourceUrl: 'https://code.claude.com/docs/en/github-actions.md',
    canonicalUrl: 'https://code.claude.com/docs/en/github-actions',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-configuration-and-sdlc-integration'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/model-ids-and-versions',
    docTitle: 'Claude API — Model IDs and Versioning',
    sourceUrl: 'https://platform.claude.com/docs/en/about-claude/models/model-ids-and-versions.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/about-claude/models/model-ids-and-versions',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d5'],
    taskStatements: [
      'ccdvf-configuration-and-sdlc-integration',
      'ccdvf-model-tier-selection-and-release-planning',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/managed-agents-agent-setup',
    docTitle: 'Claude Managed Agents — Define Your Agent',
    sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/agent-setup.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/agent-setup',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: ['ccdvf-configuration-and-sdlc-integration'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/managed-agents-sessions',
    docTitle: 'Claude Managed Agents — Start a Session',
    sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/sessions.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/sessions',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2'],
    taskStatements: [
      'ccdvf-configuration-and-sdlc-integration',
      'ccdvf-application-boundary-and-surface-behavior',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/plugins-dependencies',
    docTitle: 'Claude Code — Plugin Dependencies',
    sourceUrl: 'https://code.claude.com/docs/en/plugins/dependencies.md',
    canonicalUrl: 'https://code.claude.com/docs/en/plugins/dependencies',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d3'],
    taskStatements: [
      'ccdvf-configuration-and-sdlc-integration',
      'ccdvf-claude-code-customization-and-extension',
    ],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  // Topic 10: ccdvf-model-and-cost (#250)
  {
    docSlug: 'platform/thinking-configuration',
    docTitle: 'Claude API — Thinking Configuration',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d5'],
    taskStatements: ['ccdvf-messages-api-mechanics', 'ccdvf-generation-mechanics-and-model-options'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/thinking-troubleshooting',
    docTitle: 'Claude API — Thinking Troubleshooting',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking-troubleshooting.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking-troubleshooting',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d5'],
    taskStatements: ['ccdvf-messages-api-mechanics', 'ccdvf-generation-mechanics-and-model-options'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/effort',
    docTitle: 'Claude API — Effort',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/effort.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/effort',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d5'],
    taskStatements: ['ccdvf-generation-mechanics-and-model-options'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/thinking',
    docTitle: 'Claude API — Thinking',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d5'],
    taskStatements: ['ccdvf-messages-api-mechanics', 'ccdvf-generation-mechanics-and-model-options'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/thinking-comparing-effort-levels',
    docTitle: 'Claude API — Comparing Effort Levels',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking/examples/comparing-effort-levels.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking/examples/comparing-effort-levels',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d5'],
    taskStatements: ['ccdvf-generation-mechanics-and-model-options'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/thinking-adaptive',
    docTitle: 'Claude API — Adaptive Thinking',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking/adaptive.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking/adaptive',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d5'],
    taskStatements: ['ccdvf-messages-api-mechanics', 'ccdvf-generation-mechanics-and-model-options'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/thinking-context-and-caching',
    docTitle: 'Claude API — Thinking Context and Caching',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking/reference/context-and-caching.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/thinking/reference/context-and-caching',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d5'],
    taskStatements: ['ccdvf-messages-api-mechanics', 'ccdvf-generation-mechanics-and-model-options'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/choosing-a-model',
    docTitle: 'Claude API — Choosing the Right Model',
    sourceUrl: 'https://platform.claude.com/docs/en/about-claude/models/choosing-a-model.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/about-claude/models/choosing-a-model',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d5'],
    taskStatements: ['ccdvf-model-tier-selection-and-release-planning'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/models-overview',
    docTitle: 'Claude API — Models Overview',
    sourceUrl: 'https://platform.claude.com/docs/en/models/overview.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/models/overview',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d5'],
    taskStatements: ['ccdvf-model-tier-selection-and-release-planning'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/reduce-latency',
    docTitle: 'Claude API — Reduce Latency',
    sourceUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-latency.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-latency',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d5'],
    taskStatements: ['ccdvf-model-tier-selection-and-release-planning'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/pricing',
    docTitle: 'Claude API — Pricing',
    sourceUrl: 'https://platform.claude.com/docs/en/about-claude/pricing.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/about-claude/pricing',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d5'],
    taskStatements: [
      'ccdvf-model-tier-selection-and-release-planning',
      'ccdvf-cost-diagnosis-and-optimization',
    ],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/usage-cost-analytics-api',
    docTitle: 'Claude API — Usage and Cost Analytics API',
    sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d5'],
    taskStatements: ['ccdvf-cost-diagnosis-and-optimization'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/task-budgets',
    docTitle: 'Claude API — Task Budgets',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/task-budgets.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/task-budgets',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d5'],
    taskStatements: ['ccdvf-cost-diagnosis-and-optimization'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/managed-agents-budgets',
    docTitle: 'Claude Managed Agents — Session Budgets',
    sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/budgets.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/budgets',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d5'],
    taskStatements: ['ccdvf-cost-diagnosis-and-optimization'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  // Topic 11: ccdvf-security (#251)
  {
    docSlug: 'platform/mitigate-jailbreaks',
    docTitle: 'Claude API — Mitigate Jailbreaks and Prompt Injections',
    sourceUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/mitigate-jailbreaks.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/mitigate-jailbreaks',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d2', 'ccdvf-d6', 'ccdvf-d7'],
    taskStatements: ['ccdvf-prompt-injection-and-jailbreak-defense', 'ccdvf-deterministic-guardrails-and-least-privilege', 'ccdvf-application-boundary-and-surface-behavior', 'ccdvf-prompt-revision'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/managed-agents-secure-deployment',
    docTitle: 'Claude Managed Agents — Secure Your Deployment',
    sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/secure-deployment.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/secure-deployment',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-prompt-injection-and-jailbreak-defense', 'ccdvf-deterministic-guardrails-and-least-privilege'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/managed-agents-secure-deployment-risks',
    docTitle: 'Claude Managed Agents — Security Risks and Sandbox Boundaries',
    sourceUrl: 'https://platform.claude.com/docs/en/managed-agents/secure-deployment-risks.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/managed-agents/secure-deployment-risks',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-prompt-injection-and-jailbreak-defense', 'ccdvf-deterministic-guardrails-and-least-privilege'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/web-fetch-tool',
    docTitle: 'Claude API — Web Fetch Tool',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-fetch-tool.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-fetch-tool',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-prompt-injection-and-jailbreak-defense', 'ccdvf-deterministic-guardrails-and-least-privilege'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/prompting-claude-sonnet-5-6',
    docTitle: 'Claude API — Prompting Claude Sonnet 5.6',
    sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-sonnet-5-6',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d6', 'ccdvf-d7'],
    taskStatements: ['ccdvf-prompt-revision', 'ccdvf-prompt-injection-and-jailbreak-defense'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/reduce-prompt-leak',
    docTitle: 'Claude API — Reduce Prompt Leak',
    sourceUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-prompt-leak.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-prompt-leak',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-prompt-injection-and-jailbreak-defense', 'ccdvf-deterministic-guardrails-and-least-privilege'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/sandboxing',
    docTitle: 'Claude Code — Bash Sandboxing',
    sourceUrl: 'https://code.claude.com/docs/en/sandboxing.md',
    canonicalUrl: 'https://code.claude.com/docs/en/sandboxing',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-deterministic-guardrails-and-least-privilege', 'ccdvf-prompt-injection-and-jailbreak-defense'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'claude-code/sandbox-environments',
    docTitle: 'Claude Code — Choose a Sandbox Environment',
    sourceUrl: 'https://code.claude.com/docs/en/sandbox-environments.md',
    canonicalUrl: 'https://code.claude.com/docs/en/sandbox-environments',
    sourcePortal: 'code_docs',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-deterministic-guardrails-and-least-privilege', 'ccdvf-prompt-injection-and-jailbreak-defense'],
    productArea: 'claude-code',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/bash-tool',
    docTitle: 'Claude API — Bash Tool',
    sourceUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/bash-tool.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/bash-tool',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-deterministic-guardrails-and-least-privilege'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/usage-cost-api',
    docTitle: 'Claude API — Usage and Cost API',
    sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/usage-cost-api.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/usage-cost-api',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-api-key-and-credential-handling'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'help-center/compromised-api-key',
    docTitle: 'Claude Help Center — What to Do if an API Key Is Compromised',
    sourceUrl: 'https://support.claude.com/en/articles/8384961-what-should-i-do-if-i-suspect-my-api-key-has-been-compromised',
    canonicalUrl: 'https://support.claude.com/en/articles/8384961-what-should-i-do-if-i-suspect-my-api-key-has-been-compromised',
    sourcePortal: 'anthropic_articles',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-api-key-and-credential-handling'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'html_article',
  },
  {
    docSlug: 'help-center/api-key-best-practices',
    docTitle: 'Claude Help Center — API Key Best Practices',
    sourceUrl: 'https://support.claude.com/en/articles/9767949-api-key-best-practices-keep-your-keys-safe-and-secure',
    canonicalUrl: 'https://support.claude.com/en/articles/9767949-api-key-best-practices-keep-your-keys-safe-and-secure',
    sourcePortal: 'anthropic_articles',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-api-key-and-credential-handling'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'html_article',
  },
  {
    docSlug: 'platform/authentication',
    docTitle: 'Claude API — Authentication',
    sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/authentication.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/authentication',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-api-key-and-credential-handling'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/api-keys',
    docTitle: 'Claude API — Developer API Keys',
    sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/api-keys.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/api-keys',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-api-key-and-credential-handling'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/admin-api-keys',
    docTitle: 'Claude API — Admin API Keys and Tokens',
    sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/admin-api-keys.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/admin-api-keys',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-api-key-and-credential-handling'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/workspaces',
    docTitle: 'Claude API — Workspaces',
    sourceUrl: 'https://platform.claude.com/docs/en/manage-claude/workspaces.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/manage-claude/workspaces',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-api-key-and-credential-handling'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/typescript-sdk',
    docTitle: 'Claude API — TypeScript SDK',
    sourceUrl: 'https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/typescript.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/cli-sdks-libraries/sdks/typescript',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-api-key-and-credential-handling'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
  {
    docSlug: 'platform/get-api-key',
    docTitle: 'Claude API — Get Your Claude API Key',
    sourceUrl: 'https://platform.claude.com/docs/en/get-api-key.md',
    canonicalUrl: 'https://platform.claude.com/docs/en/get-api-key',
    sourcePortal: 'platform_docs',
    examDomains: ['ccdvf-d7'],
    taskStatements: ['ccdvf-api-key-and-credential-handling'],
    productArea: 'anthropic-api',
    scopeStatus: 'core',
    kind: 'markdown',
  },
] as const;

const CCAR_F_OVERVIEW_EXCLUSIONS: readonly ExamAboutExclusionItem[] = [
  {
    id: 'sec17_third_party_cloud_hosts',
    category: 'exam_guide_sec17',
    title: 'Third-party cloud hosts (Amazon Bedrock, Google Vertex AI, Microsoft Foundry)',
    reference: 'Not on the exam',
    summary:
      'Cloud-provider IAM, VPC networking, region quotas, and deployment configuration for Amazon Bedrock, Google Vertex AI, and Microsoft Foundry / Azure are excluded from the exam.',
  },
  {
    id: 'sec17_api_auth_billing_admin',
    category: 'exam_guide_sec17',
    title: 'API auth, billing, quotas, rate limits & enterprise admin (SSO/SAML/SCIM, OAuth)',
    reference: 'Not on the exam',
    summary:
      'Claude API authentication, API key rotation, account management, billing, API pricing calculations, rate limiting, quotas, organization RBAC, SSO/SAML/SCIM directory sync, and OAuth server implementation are out of scope.',
  },
  {
    id: 'sec17_model_internals_training_benchmarks',
    category: 'exam_guide_sec17',
    title: 'Model internals, fine-tuning, safety training & benchmarking',
    reference: 'Not on the exam',
    summary:
      "Fine-tuning and custom model training, Claude's internal architecture, training process, model weights, Constitutional AI, RLHF, safety training methodologies, and performance benchmarking or model comparison metrics are excluded.",
  },
  {
    id: 'sec17_voice_vision_computer_use',
    category: 'exam_guide_sec17',
    title: 'Vision/image analysis, GUI computer use & voice features',
    reference: 'Not on the exam',
    summary:
      'Computer use (GUI computer use coordinates), vision and image analysis pipelines, Files API multimodal uploads, and voice features or real-time audio are excluded.',
  },
  {
    id: 'sec17_streaming_caching_tokens_embeddings',
    category: 'exam_guide_sec17',
    title: 'Streaming/SSE, prompt caching internals, tokenization, embeddings & vector databases',
    reference: 'Not on the exam',
    summary:
      'Streaming API / SSE chunk framing, prompt caching implementation details (beyond knowing it exists), token counting algorithms or tokenization specifics, embedding models, and vector databases are excluded.',
  },
  {
    id: 'sec17_frameworks_and_mcp_hosting',
    category: 'exam_guide_sec17',
    title: 'Language/framework implementation details & deploying/hosting MCP servers',
    reference: 'Not on the exam',
    summary:
      'Detailed implementation of specific programming languages or frameworks (beyond tool and schema configuration) and deploying or hosting MCP servers in production are excluded.',
  },
  {
    id: 'scope_ccar_p_and_non_v1',
    category: 'app_v1_scope',
    title: 'CCAR-P certification, billing/subscriptions & live container sandboxes',
    reference: 'Not in this course',
    summary:
      'Claude Certified Architect – Professional (CCAR-P), paid subscriptions, live CLI/container execution sandboxes, and invasive webcam proctoring are excluded from this course.',
  },
] as const;

const CCAR_F_V1_2_CONTRACT_BASE: Omit<RegisteredExamContract, 'corpusManifest'> = {
  examCode: 'ccar-f',
  guideVersion: '1.2',
  aliases: ['CCA-F', 'CCAR-F', 'ccar-f-v1.2'],
  idPrefix: null,
  widgetPrefix: null,
  liveRowId: 1,
  fullName: 'Claude Certified Architect – Foundations',
  shortName: 'Architect – Foundations',
  blueprintLabel: 'CCAR-F v1.2',
  homeDescription: 'Plan how agents, tools and Claude Code fit together. Starts from zero.',
  courseSummary: 'Interactive preparation course covering all five exam areas.',
  prerequisiteExamCode: null,
  guestLessonId: 'topic-1-1-lesson-1',
  guide: {
    version: '1.2',
    url: EXAM_GUIDE_V1_2_PDF_URL,
    docSlug: 'exam-guide/ccar-f-v1.2',
    checkedDate: '2026-12-27',
  },
  examDomains: [
    {
      domainId: 'd1',
      code: 'D1',
      title: 'Agentic Architecture & Orchestration',
      weightPercent: 27,
      plainLabel: 'How agents work, alone and in teams',
      shortLabel: 'Agents',
      plainLine: 'How agents work, alone and in teams',
      displayOrder: 1,
      plannedTopicCount: 4,
      taskStatementRange: '1.1–1.7',
    },
    {
      domainId: 'd2',
      code: 'D2',
      title: 'Tool Design & MCP Integration',
      weightPercent: 18,
      plainLabel: 'Giving Claude tools it can use without mistakes',
      shortLabel: 'Tools & MCP',
      plainLine: 'Giving Claude tools it can use without mistakes',
      displayOrder: 2,
      plannedTopicCount: 4,
      taskStatementRange: '2.1–2.5',
    },
    {
      domainId: 'd3',
      code: 'D3',
      title: 'Claude Code Configuration & Workflows',
      weightPercent: 20,
      plainLabel: 'Setting up Claude Code for a real project',
      shortLabel: 'Claude Code',
      plainLine: 'Setting up Claude Code for a real project',
      displayOrder: 3,
      plannedTopicCount: 4,
      taskStatementRange: '3.1–3.6',
    },
    {
      domainId: 'd4',
      code: 'D4',
      title: 'Prompt Engineering & Structured Output',
      weightPercent: 20,
      plainLabel: 'Asking clearly and getting answers you can use',
      shortLabel: 'Prompts',
      plainLine: 'Asking clearly and getting answers you can use',
      displayOrder: 4,
      plannedTopicCount: 4,
      taskStatementRange: '4.1–4.6',
    },
    {
      domainId: 'd5',
      code: 'D5',
      title: 'Context Management & Reliability',
      weightPercent: 15,
      plainLabel: 'Keeping long tasks on track',
      shortLabel: 'Context',
      plainLine: 'Keeping long tasks on track',
      displayOrder: 5,
      plannedTopicCount: 3,
      taskStatementRange: '5.1–5.6',
    },
  ],
  taskStatements: [
    // Domain 1 — Agentic Architecture & Orchestration (27%)
    {
      taskStatementId: '1.1',
      domainId: 'd1',
      title: 'Design and implement agentic loops for autonomous task execution',
      displayOrder: 1,
      isV12Addition: false,
    },
    {
      taskStatementId: '1.2',
      domainId: 'd1',
      title: 'Orchestrate multi-agent systems with coordinator-subagent patterns',
      displayOrder: 2,
      isV12Addition: false,
    },
    {
      taskStatementId: '1.3',
      domainId: 'd1',
      title: 'Configure subagent invocation, context passing, and spawning',
      displayOrder: 3,
      isV12Addition: false,
    },
    {
      taskStatementId: '1.4',
      domainId: 'd1',
      title: 'Implement multi-step workflows with enforcement and handoff patterns',
      displayOrder: 4,
      isV12Addition: false,
    },
    {
      taskStatementId: '1.5',
      domainId: 'd1',
      title: 'Apply Agent SDK hooks for tool call interception and data normalization',
      displayOrder: 5,
      isV12Addition: false,
    },
    {
      taskStatementId: '1.6',
      domainId: 'd1',
      title: 'Design task decomposition strategies for complex workflows',
      displayOrder: 6,
      isV12Addition: false,
    },
    {
      taskStatementId: '1.7',
      domainId: 'd1',
      title: 'Manage session state, resumption, and forking',
      displayOrder: 7,
      isV12Addition: false,
    },
    // Domain 2 — Tool Design & MCP Integration (18%)
    {
      taskStatementId: '2.1',
      domainId: 'd2',
      title: 'Design effective tool interfaces with clear descriptions and boundaries',
      displayOrder: 8,
      isV12Addition: false,
    },
    {
      taskStatementId: '2.2',
      domainId: 'd2',
      title: 'Implement structured error responses for MCP tools',
      displayOrder: 9,
      isV12Addition: false,
    },
    {
      taskStatementId: '2.3',
      domainId: 'd2',
      title: 'Distribute tools appropriately across agents and configure tool choice',
      displayOrder: 10,
      isV12Addition: false,
    },
    {
      taskStatementId: '2.4',
      domainId: 'd2',
      title: 'Integrate MCP servers into Claude Code and agent workflows',
      displayOrder: 11,
      isV12Addition: false,
    },
    {
      taskStatementId: '2.5',
      domainId: 'd2',
      title: 'Select and apply built-in tools effectively',
      displayOrder: 12,
      isV12Addition: false,
    },
    // Domain 3 — Claude Code Configuration & Workflows (20%)
    {
      taskStatementId: '3.1',
      domainId: 'd3',
      title: 'Configure CLAUDE.md files with appropriate hierarchy, scoping, and modular organization',
      displayOrder: 13,
      isV12Addition: true,
    },
    {
      taskStatementId: '3.2',
      domainId: 'd3',
      title: 'Create and configure custom slash commands and skills',
      displayOrder: 14,
      isV12Addition: false,
    },
    {
      taskStatementId: '3.3',
      domainId: 'd3',
      title: 'Apply path-specific rules for conditional convention loading',
      displayOrder: 15,
      isV12Addition: false,
    },
    {
      taskStatementId: '3.4',
      domainId: 'd3',
      title: 'Determine when to use Plan Mode versus direct execution',
      displayOrder: 16,
      isV12Addition: false,
    },
    {
      taskStatementId: '3.5',
      domainId: 'd3',
      title: 'Apply iterative refinement techniques for progressive improvement',
      displayOrder: 17,
      isV12Addition: false,
    },
    {
      taskStatementId: '3.6',
      domainId: 'd3',
      title: 'Integrate Claude Code into CI/CD pipelines and automated code review',
      displayOrder: 18,
      isV12Addition: true,
    },
    // Domain 4 — Prompt Engineering & Structured Output (20%)
    {
      taskStatementId: '4.1',
      domainId: 'd4',
      title: 'Design prompts with explicit criteria to improve precision and reduce false positives',
      displayOrder: 19,
      isV12Addition: false,
    },
    {
      taskStatementId: '4.2',
      domainId: 'd4',
      title: 'Apply few-shot prompting to improve output consistency and quality',
      displayOrder: 20,
      isV12Addition: false,
    },
    {
      taskStatementId: '4.3',
      domainId: 'd4',
      title: 'Enforce structured output using tool use and JSON schemas',
      displayOrder: 21,
      isV12Addition: false,
    },
    {
      taskStatementId: '4.4',
      domainId: 'd4',
      title: 'Implement validation, retry, and feedback loops for extraction quality',
      displayOrder: 22,
      isV12Addition: false,
    },
    {
      taskStatementId: '4.5',
      domainId: 'd4',
      title: 'Design efficient batch processing strategies',
      displayOrder: 23,
      isV12Addition: false,
    },
    {
      taskStatementId: '4.6',
      domainId: 'd4',
      title: 'Design multi-instance and multi-pass review architectures',
      displayOrder: 24,
      isV12Addition: false,
    },
    // Domain 5 — Context Management & Reliability (15%)
    {
      taskStatementId: '5.1',
      domainId: 'd5',
      title: 'Manage conversation context to preserve critical information across long interactions',
      displayOrder: 25,
      isV12Addition: true,
    },
    {
      taskStatementId: '5.2',
      domainId: 'd5',
      title: 'Design effective escalation and ambiguity resolution patterns',
      displayOrder: 26,
      isV12Addition: false,
    },
    {
      taskStatementId: '5.3',
      domainId: 'd5',
      title: 'Implement error propagation strategies across multi-agent systems',
      displayOrder: 27,
      isV12Addition: false,
    },
    {
      taskStatementId: '5.4',
      domainId: 'd5',
      title: 'Manage context effectively in large codebase exploration',
      displayOrder: 28,
      isV12Addition: false,
    },
    {
      taskStatementId: '5.5',
      domainId: 'd5',
      title: 'Design human review workflows and confidence calibration',
      displayOrder: 29,
      isV12Addition: false,
    },
    {
      taskStatementId: '5.6',
      domainId: 'd5',
      title: 'Preserve information provenance and handle uncertainty in multi-source synthesis',
      displayOrder: 30,
      isV12Addition: false,
    },
  ],
  inventory: {
    examDomains: 5,
    taskStatements: 30,
    topics: 19,
    lessons: 38,
    topicTests: 22,
    topicTestItems: 162,
    requiredMidEndSplitTopicIds: ['topic-1-2', 'topic-3-1', 'topic-4-2'],
  },
  mockShape: {
    mockExams: 4,
    questionsPerMock: 60,
    scoredQuestionsPerMock: 60,
    timeLimitMinutes: 120,
    passMark: 720,
    maxScaledScore: 1000,
    scenariosEnabled: true,
    scenariosPerMock: 4,
    itemsPerScenario: 15,
    totalMockItems: 240,
    domainSplit: {
      d1: 16,
      d2: 11,
      d3: 12,
      d4: 12,
      d5: 9,
    },
    allowsMultipleResponse: false,
    requiredTaskStatementsPerMock: ['3.1', '3.6', '5.1'],
  },
  plannedMocks: [
    {
      formId: 'mock-exam-1',
      stableFormId: 'mock-exam-1',
      title: 'Mock exam 1',
      timeLimitSeconds: 7200,
      scenarioCount: 4,
      itemCount: 60,
      displayOrder: 1,
      description:
        'Optional baseline or full-length timed mock exam across 4 enterprise scenarios.',
    },
    {
      formId: 'mock-exam-2',
      stableFormId: 'mock-exam-2',
      title: 'Mock exam 2',
      timeLimitSeconds: 7200,
      scenarioCount: 4,
      itemCount: 60,
      displayOrder: 2,
      description:
        'Original 60-question, 120-minute mock exam without the Tutor across 4 enterprise scenarios.',
    },
    {
      formId: 'mock-exam-3',
      stableFormId: 'mock-exam-3',
      title: 'Mock exam 3',
      timeLimitSeconds: 7200,
      scenarioCount: 4,
      itemCount: 60,
      displayOrder: 3,
      description:
        'Original 60-question, 120-minute mock exam without the Tutor covering all 5 exam areas.',
    },
    {
      formId: 'mock-exam-4',
      stableFormId: 'mock-exam-4',
      title: 'Mock exam 4',
      timeLimitSeconds: 7200,
      scenarioCount: 4,
      itemCount: 60,
      displayOrder: 4,
      description:
        'Final full-length mock exam without the Tutor covering all 30 exam objectives.',
    },
  ],
  coldBaselineFormIds: ['mock-exam-1'],
  feeUsd: 125,
  verifiedLanguages: ['English', 'Japanese'],
  unscoredQuestions: 0,
  overviewExclusions: CCAR_F_OVERVIEW_EXCLUSIONS,
  cognitiveMix: {
    foundational: 0.2,
    applied: 0.5,
    architectural: 0.3,
  },
  minGradedItemsPerTaskStatement: 4,
  guessingCap: {
    kind: 'legacy_ccar_f',
    topicTestMaxCorrect: 3,
    mockExamMaxCorrect: 20,
    mockExamCanonicalItems: 60,
    mockExamSmallerFormMaxRate: 20 / 60,
    bankAndLessonSetMaxRate: 0.35,
  },
  offLimitsPolicy: {
    requireNonEmptySyllabusOutOfScopeRules: true,
    showsNotOnExamSection: true,
    contentScannerPatterns: [
      {
        ruleId: 'sec17_third_party_cloud_providers',
        reason: 'Third-party cloud deployment providers (Amazon Bedrock, Google Vertex AI, Azure AI Foundry) are excluded by CCAR-F v1.2 §17',
        pattern:
          /\b(?:amazon\s+bedrock|aws\s+bedrock|google\s+vertex(?:\s+ai)?|vertex\s+ai|azure\s+ai\s+foundry|microsoft\s+foundry|azure\s+openai)\b/i,
      },
      {
        ruleId: 'sec17_voice_and_audio',
        reason: 'Claude Code Voice and audio/voice dictation modalities are excluded by CCAR-F v1.2 §17',
        pattern: /\b(?:claude\s+code\s+voice|voice\s+dictation|voice\s+mode)\b/i,
      },
      {
        ruleId: 'sec17_admin_enterprise_iam_sso_billing',
        reason: 'Enterprise SSO/SAML/SCIM, ZDR, billing arithmetic, and rate-limit pricing math are excluded by CCAR-F v1.2 §17',
        pattern:
          /\b(?:enterprise\s+sso|saml(?:\s*2(?:\.0)?)?|scim|zero\s+data\s+retention|billing\s+math|rate[- ]limit\s+math|token\s+pricing\s+calculation)\b/i,
      },
      {
        ruleId: 'sec17_non_ccaf_exams',
        reason: 'Non-CCA-F certifications (CCAR-P / Practitioner) are excluded by CCAR-F v1.2 §17',
        pattern: /\b(?:ccar-p|claude\s+certified\s+architect\s*[-–—]\s*practitioner)\b/i,
      },
      {
        ruleId: 'sec17_streaming_and_sse',
        reason: 'Low-level Messages API streaming and SSE transport protocols are excluded by CCAR-F v1.2 §17',
        pattern:
          /\b(?:text\/event-stream|content_block_delta|message_delta|sse\s+streaming|messages\s+api\s+streaming)\b/i,
      },
      {
        ruleId: 'sec17_vision_multimodal_computer_use',
        reason: 'Vision APIs, image/PDF pixel upload, Files API, and Computer Use are excluded by CCAR-F v1.2 §17',
        pattern:
          /\b(?:computer_use|computer\s+use\s+tool|image_block|vision\s+api|files\s+api)\b/i,
      },
      {
        ruleId: 'sec17_embeddings_and_finetuning',
        reason: 'Fine-tuning, embedding models, and vector database setup are excluded by CCAR-F v1.2 §17',
        pattern:
          /\b(?:fine[- ]tuning|finetuning|vector\s+database|embedding\s+model|text\s+embeddings)\b/i,
      },
      {
        ruleId: 'sec17_oauth_and_mcp_hosting',
        reason: 'OAuth server flows and remote MCP server hosting infrastructure are excluded by CCAR-F v1.2 §17',
        pattern:
          /\b(?:oauth(?:\s*2(?:\.0)?)?|remote\s+mcp\s+(?:server\s+)?hosting|mcp\s+server\s+hosting)\b/i,
      },
    ],
    excludedUrlSubtreeRules: [
      {
        ruleId: 'sec17_third_party_cloud_providers',
        description: 'Third-party cloud deployment providers (Bedrock, Vertex AI, Microsoft Foundry, Azure)',
        pattern:
          /(?:^|\/)(?:amazon-bedrock|aws-bedrock|bedrock|google-vertex(?:-ai)?|vertex-ai|microsoft-foundry|azure(?:-ai)?|third-party)(?:\/|\.md|$)/i,
      },
      {
        ruleId: 'sec17_voice_and_audio',
        description: 'Voice dictation and audio modality docs',
        pattern: /(?:^|\/)(?:voice|voice-dictation|voice-mode|audio)(?:\/|\.md|$)/i,
      },
      {
        ruleId: 'sec17_admin_enterprise_iam_sso_billing',
        description: 'Enterprise admin, SSO/SAML/SCIM, IAM, OAuth, analytics, pricing, billing, rate limits',
        pattern:
          /(?:^|\/)(?:iam|sso|saml|scim|enterprise(?:-[a-z0-9-]+)?|admin(?:-[a-z0-9-]+)?|analytics|billing|pricing|rate-limits|costs|usage-and-cost|oauth|authorization|zero-data-retention)(?:\/|\.md|$)/i,
      },
      {
        ruleId: 'sec17_non_ccaf_exams',
        description: 'CCAR-P / Practitioner or non-CCA-F certification materials',
        pattern: /(?:^|\/|[-_])(?:ccar-p|practitioner)(?:\/|\.md|[-_]|$)/i,
      },
      {
        ruleId: 'sec17_streaming_and_sse',
        description: 'Streaming / SSE transport APIs',
        pattern: /(?:^|\/)(?:streaming|messages-streaming|sse)(?:\/|\.md|$)/i,
      },
      {
        ruleId: 'sec17_vision_multimodal_computer_use',
        description: 'Vision, multimodal image/PDF upload APIs, and computer use',
        pattern:
          /(?:^|\/)(?:vision|computer-use(?:-tool)?|pdf-support|files-api|multimodal)(?:\/|\.md|$)/i,
      },
      {
        ruleId: 'sec17_embeddings_and_finetuning',
        description: 'Embeddings, vector databases, and fine-tuning',
        pattern:
          /(?:^|\/)(?:embeddings|fine-tuning|finetuning|vector-database|vector-databases)(?:\/|\.md|$)/i,
      },
      {
        ruleId: 'sec17_remote_mcp_hosting',
        description: 'Remote MCP server hosting / deployment infrastructure',
        pattern: /(?:^|\/)(?:mcp-hosting|remote-mcp-hosting|hosting-mcp)(?:\/|\.md|$)/i,
      },
    ],
    aboutExamExclusions: CCAR_F_OVERVIEW_EXCLUSIONS,
  },
  allowedDocSlugs: [
    'exam-guide/ccar-f-v1.2',
    'agent-sdk/hooks',
    'claude-code/hooks',
    'claude-code/hooks-guide',
    'agent-sdk/agent-loop',
    'agent-sdk/overview',
    'agent-sdk/permissions',
    'agent-sdk/user-input',
    'agent-sdk/subagents',
    'claude-code/sub-agents',
    'agent-sdk/sessions',
    'platform/handling-stop-reasons',
    'platform/how-tool-use-works',
    'platform/define-tools',
    'platform/handle-tool-calls',
    'platform/tool-search-tool',
    'claude-code/mcp',
    'agent-sdk/mcp',
    'claude-code/tools-reference',
    'mcp/spec-server-tools',
    'mcp/spec-server-resources',
    'mcp/architecture-overview',
    'claude-code/memory',
    'claude-code/settings',
    'claude-code/permissions',
    'claude-code/skills',
    'claude-code/common-workflows',
    'claude-code/best-practices',
    'claude-code/headless',
    'claude-code/code-review-customize',
    'claude-code/github-actions',
    'platform/prompt-engineering-be-clear',
    'platform/prompt-engineering-xml-tags',
    'platform/multishot-prompting',
    'platform/structured-outputs',
    'platform/structured-outputs-troubleshooting',
    'platform/chain-prompts',
    'platform/batch-processing',
    'platform/reduce-hallucinations',
    'platform/compaction',
    'platform/preserved-thinking-prefix-checks',
    'claude-code/context-window',
    'platform/citations',
    'platform/prompt-caching-overview',
    'anthropic-research/building-effective-agents',
    'anthropic-research/multi-agent-research-system',
    'anthropic-articles/effective-context-engineering',
  ],
  examWordPatterns: CCAR_F_EXAM_WORD_PATTERNS,
  sampleFingerprintCount: 12,
  goldenRetrievalQueries: [
    // === Domain 1: Agentic Architecture & Orchestration ===
    {
      id: 'q01_pretooluse_block',
      query: 'How does a PreToolUse hook block a tool call and return permissionDecision deny in the Claude Agent SDK?',
      category: 'd1_hooks_and_loop',
      examDomain: 'd1',
      taskStatements: ['1.4', '1.5'],
      expectedDocSlugs: ['agent-sdk/hooks', 'claude-code/hooks'],
      expectedTerm: 'PreToolUse',
    },
    {
      id: 'q02_posttooluse_normalize',
      query: 'How can PostToolUse hooks intercept and transform or inspect tool outputs after execution?',
      category: 'd1_hooks_and_loop',
      examDomain: 'd1',
      taskStatements: ['1.5'],
      expectedDocSlugs: ['agent-sdk/hooks', 'claude-code/hooks', 'exam-guide/ccar-f-v1.2'],
      expectedTerm: 'PostToolUse',
    },
    {
      id: 'q03_stop_reason_loop',
      query: 'How should the agentic loop branch on stop_reason tool_use versus end_turn?',
      category: 'd1_hooks_and_loop',
      examDomain: 'd1',
      taskStatements: ['1.1'],
      expectedDocSlugs: ['platform/handling-stop-reasons', 'platform/how-tool-use-works', 'exam-guide/ccar-f-v1.2'],
      expectedTerm: 'tool_use',
    },
    {
      id: 'q04_subagent_definition',
      query: 'How do you define subagents programmatically with AgentDefinition and restrict their tools?',
      category: 'd1_hooks_and_loop',
      examDomain: 'd1',
      taskStatements: ['1.2', '1.3'],
      expectedDocSlugs: ['agent-sdk/subagents'],
      expectedTerm: 'AgentDefinition',
    },
    {
      id: 'q05_session_resume_fork',
      query: 'When should you use resume versus fork_session to branch an existing Claude Agent SDK session?',
      category: 'd1_hooks_and_loop',
      examDomain: 'd1',
      taskStatements: ['1.7'],
      expectedDocSlugs: ['agent-sdk/sessions', 'exam-guide/ccar-f-v1.2'],
      expectedTerm: 'fork',
    },
    {
      id: 'q06_permission_modes',
      query: 'What are the permission modes available in the Claude Agent SDK like acceptEdits, dontAsk, and bypassPermissions?',
      category: 'd1_hooks_and_loop',
      examDomain: 'd1',
      taskStatements: ['1.4', '1.5'],
      expectedDocSlugs: ['agent-sdk/permissions'],
      expectedTerm: 'acceptEdits',
    },
    {
      id: 'q07_user_input_approvals',
      query: 'How does canUseTool handle interactive tool approval requests and user clarifying questions in the Agent SDK?',
      category: 'd1_hooks_and_loop',
      examDomain: 'd1',
      taskStatements: ['1.4', '5.2'],
      isMixedTopic: true,
      expectedDocSlugs: ['agent-sdk/user-input'],
      expectedTerm: 'canUseTool',
    },
    {
      id: 'q08_exam_guide_ex1_hooks',
      query: 'Exercise 1 multi-tool customer support agent hooks refund threshold enforcement and escalation handoff',
      category: 'd1_hooks_and_loop',
      examDomain: 'd1',
      taskStatements: ['1.4', '1.5'],
      expectedDocSlugs: ['exam-guide/ccar-f-v1.2'],
      expectedTerm: 'Exercise 1',
    },
    {
      id: 'q09_hook_exit_code_2',
      query: 'What happens when a Claude Code command hook exits with exit code 2 versus exit code 0?',
      category: 'd1_hooks_and_loop',
      taskStatements: ['1.5', '3.1'],
      isMixedTopic: true,
      expectedDocSlugs: ['claude-code/hooks', 'claude-code/hooks-guide'],
      expectedTerm: 'exit code 2',
    },
    // === Domain 2: Tool Design & MCP Integration ===
    {
      id: 'q10_tool_choice_forcing',
      query: 'How does tool_choice auto versus any versus tool work to force tool calls in the Claude API?',
      category: 'd2_tools_and_mcp',
      examDomain: 'd2',
      taskStatements: ['2.3'],
      expectedDocSlugs: ['platform/define-tools'],
      expectedTerm: 'tool_choice',
    },
    {
      id: 'q11_tool_error_is_error',
      query: 'How should tool execution errors be returned to Claude using is_error on a tool_result block?',
      category: 'd2_tools_and_mcp',
      examDomain: 'd2',
      taskStatements: ['2.2'],
      expectedDocSlugs: ['platform/handle-tool-calls', 'mcp/spec-server-tools'],
      expectedTerm: 'is_error',
    },
    {
      id: 'q12_mcp_iserror_spec',
      query: 'In the MCP specification how do server tools report tool execution errors with isError versus protocol errors?',
      category: 'd2_tools_and_mcp',
      examDomain: 'd2',
      taskStatements: ['2.2'],
      expectedDocSlugs: ['mcp/spec-server-tools'],
      expectedTerm: 'isError',
    },
    {
      id: 'q13_mcp_resources_read',
      query: 'How do MCP server resources expose URIs and handle resources/read requests?',
      category: 'd2_tools_and_mcp',
      examDomain: 'd2',
      taskStatements: ['2.4'],
      expectedDocSlugs: ['mcp/spec-server-resources'],
      expectedTerm: 'resources/read',
    },
    {
      id: 'q14_mcp_json_scope',
      query: 'Where is .mcp.json stored for project-scoped MCP servers versus ~/.claude.json in Claude Code?',
      category: 'd2_tools_and_mcp',
      examDomain: 'd2',
      taskStatements: ['2.4', '3.1'],
      isMixedTopic: true,
      expectedDocSlugs: ['claude-code/mcp'],
      expectedTerm: '.mcp.json',
    },
    {
      id: 'q15_builtin_tools_grep_glob',
      query: 'When should Claude Code use Grep versus Glob versus Read built-in tools?',
      category: 'd2_tools_and_mcp',
      examDomain: 'd2',
      taskStatements: ['2.5'],
      expectedDocSlugs: ['claude-code/tools-reference', 'exam-guide/ccar-f-v1.2'],
      expectedTerm: 'Grep',
    },
    // === Domain 3: Claude Code Configuration & Workflows ===
    {
      id: 'q16_claudemd_rules_paths',
      query: 'How does Claude Code load CLAUDE.md hierarchy and path-specific rules under .claude/rules/ with YAML frontmatter?',
      category: 'd3_claude_code_config',
      examDomain: 'd3',
      taskStatements: ['3.1', '3.3'],
      expectedDocSlugs: ['claude-code/memory', 'exam-guide/ccar-f-v1.2'],
      expectedTerm: '.claude/rules',
    },
    {
      id: 'q17_skills_context_fork',
      query: 'How do Claude Code skills configure SKILL.md frontmatter including context: fork and allowed-tools?',
      category: 'd3_claude_code_config',
      examDomain: 'd3',
      taskStatements: ['3.2'],
      expectedDocSlugs: ['claude-code/skills'],
      expectedTerm: 'SKILL.md',
    },
    {
      id: 'q18_headless_ci_flags',
      query: 'How do you run Claude Code headlessly in CI/CD with -p --output-format json and --json-schema?',
      category: 'd3_claude_code_config',
      examDomain: 'd3',
      taskStatements: ['3.6'],
      expectedDocSlugs: ['claude-code/headless'],
      expectedTerm: '--output-format',
    },
    {
      id: 'q19_review_md_customize',
      query: 'How does REVIEW.md customize automated pull request code review criteria in Claude Code?',
      category: 'd3_claude_code_config',
      examDomain: 'd3',
      taskStatements: ['3.6', '4.6'],
      isMixedTopic: true,
      expectedDocSlugs: ['claude-code/code-review-customize'],
      expectedTerm: 'REVIEW.md',
    },
    {
      id: 'q20_permissions_deny_precedence',
      query: 'How are allow, ask, and deny permission rules evaluated in Claude Code settings?',
      category: 'd3_claude_code_config',
      examDomain: 'd3',
      taskStatements: ['3.1'],
      expectedDocSlugs: ['claude-code/permissions', 'agent-sdk/permissions'],
      expectedTerm: 'deny',
    },
    // === Domain 4: Prompt Engineering & Structured Output ===
    {
      id: 'q21_structured_outputs_schema',
      query: 'How do Structured Outputs guarantee JSON Schema conformance and avoid syntax errors?',
      category: 'd4_prompts_and_batch',
      examDomain: 'd4',
      taskStatements: ['4.3', '4.4'],
      expectedDocSlugs: ['platform/structured-outputs'],
      expectedTerm: 'schema',
    },
    {
      id: 'q22_batch_custom_id',
      query: 'How does the Message Batches API use custom_id to correlate asynchronous batch results and handle 50% cost reduction?',
      category: 'd4_prompts_and_batch',
      examDomain: 'd4',
      taskStatements: ['4.5'],
      expectedDocSlugs: ['platform/batch-processing'],
      expectedTerm: 'custom_id',
    },
    {
      id: 'q23_reduce_hallucinations',
      query: 'What prompting techniques reduce hallucinations and enforce grounded quotes or abstention when information is missing?',
      category: 'd4_prompts_and_batch',
      examDomain: 'd4',
      taskStatements: ['4.2', '5.6'],
      isMixedTopic: true,
      expectedDocSlugs: ['platform/reduce-hallucinations'],
      expectedTerm: 'hallucination',
    },
    // === Domain 5: Context Management & Reliability ===
    {
      id: 'q24_compaction_api',
      query: 'How does server-side context compaction summarize older conversation turns when approaching context limits?',
      category: 'd5_context_and_reliability',
      examDomain: 'd5',
      taskStatements: ['5.1', '5.4'],
      expectedDocSlugs: ['platform/compaction', 'claude-code/context-window'],
      expectedTerm: 'compact',
    },
    {
      id: 'q25_context_window_slash_compact',
      query: 'How does /compact manage the Claude Code context window and what consumes context tokens?',
      category: 'd5_context_and_reliability',
      examDomain: 'd5',
      taskStatements: ['5.1', '5.4'],
      expectedDocSlugs: ['claude-code/context-window', 'agent-sdk/agent-loop'],
      expectedTerm: '/compact',
    },
    // === Exact-Symbol Probes ===
    {
      id: 'q26_exact_symbol_hook_decision',
      query: 'hookEventName permissionDecision updatedInput',
      category: 'exact_symbol',
      symbols: ['PreToolUse', 'permissionDecision', 'hookEventName'],
      taskStatements: ['1.5'],
      expectedDocSlugs: ['agent-sdk/hooks', 'claude-code/hooks'],
      expectedTerm: 'permissionDecision',
    },
    {
      id: 'q27_exact_symbol_max_turns',
      query: '--max-turns --output-format --json-schema',
      category: 'exact_symbol',
      symbols: ['--output-format', '--json-schema'],
      taskStatements: ['3.6'],
      expectedDocSlugs: ['claude-code/headless'],
      expectedTerm: '--output-format',
    },
    // === §17 Out-of-Scope Rule & Mixed Cross-Domain Probes ===
    {
      id: 'q28_out_of_scope_section_17',
      query: 'Which topics are explicitly out of scope on the CCA-F exam such as fine-tuning, pricing, or Bedrock deployment?',
      category: 'out_of_scope_rule',
      expectedDocSlugs: ['exam-guide/ccar-f-v1.2'],
      expectedTerm: 'Out-of-Scope',
    },
    {
      id: 'q29_mixed_d1_d5_subagent_error_context',
      query: 'How should multi-agent subagents isolate context windows and propagate structured failure context back to the coordinator?',
      category: 'd5_context_and_reliability',
      taskStatements: ['1.2', '1.3', '5.3'],
      isMixedTopic: true,
      expectedDocSlugs: ['agent-sdk/subagents', 'anthropic-research/multi-agent-research-system'],
      expectedTerm: 'subagent',
    },
    {
      id: 'q30_out_of_scope_conceptual_caching_and_sec17',
      query: 'What are the conceptual benefits of prompt caching versus §17 out-of-scope streaming, vision, computer use, and OAuth topics?',
      category: 'out_of_scope_rule',
      taskStatements: ['5.1'],
      isMixedTopic: true,
      expectedDocSlugs: ['platform/prompt-caching-overview', 'exam-guide/ccar-f-v1.2'],
      expectedTerm: 'caching',
    },
  ],
  testOnly: false,
};

const CCDV_F_MOCK_1_DOMAIN_SPLIT = {
  'ccdvf-d1': 12,
  'ccdvf-d2': 14,
  'ccdvf-d3': 6,
  'ccdvf-d4': 7,
  'ccdvf-d5': 8,
  'ccdvf-d6': 10,
  'ccdvf-d7': 6,
  'ccdvf-d8': 7,
} as const;

/**
 * Developer – Foundations contract for `('ccdv-f', '1.1')` (#232).
 * `learner_label` lines live here only, never in the public `syllabus.yaml`.
 */
const CCDV_F_V1_1_CONTRACT: RegisteredExamContract = {
  examCode: 'ccdv-f',
  guideVersion: '1.1',
  aliases: ['CCDV-F', 'ccdv-f-v1.1'],
  idPrefix: 'ccdvf-',
  widgetPrefix: 'ccdvf_',
  liveRowId: 2,
  fullName: 'Claude Certified Developer – Foundations',
  shortName: 'Developer – Foundations',
  blueprintLabel: 'CCDV-F v1.1',
  homeDescription: 'Build apps and agents with the Claude API. Starts from zero.',
  courseSummary: 'Interactive preparation course covering all eight exam areas.',
  prerequisiteExamCode: null,
  guestLessonId: 'topic-1-1-lesson-1',
  guide: {
    version: '1.1',
    url: CCDV_F_EXAM_GUIDE_PDF_URL,
    docSlug: 'exam-guide/ccdv-f-v1.1',
    checkedDate: '2026-12-27',
  },
  examDomains: [
    {
      domainId: 'ccdvf-d1',
      code: 'D1',
      title: 'Agents and Workflows',
      weightPercent: 17,
      barLabel: 'Agents',
      plainLabel: 'How to build agents that stay on course',
      shortLabel: 'Agents',
      plainLine: 'How to build agents that stay on course',
      displayOrder: 1,
      plannedTopicCount: 2,
    },
    {
      domainId: 'ccdvf-d2',
      code: 'D2',
      title: 'Applications and Integration',
      weightPercent: 20,
      barLabel: 'Apps',
      plainLabel: 'Putting Claude into a real app',
      shortLabel: 'Apps',
      plainLine: 'Putting Claude into a real app',
      displayOrder: 2,
      plannedTopicCount: 2,
    },
    {
      domainId: 'ccdvf-d3',
      code: 'D3',
      title: 'Claude Code',
      weightPercent: 8,
      barLabel: 'Code',
      plainLabel: 'Setting up Claude Code for you and your team',
      shortLabel: 'Code',
      plainLine: 'Setting up Claude Code for you and your team',
      displayOrder: 3,
      plannedTopicCount: 1,
    },
    {
      domainId: 'ccdvf-d4',
      code: 'D4',
      title: 'Eval, Testing, and Debugging',
      weightPercent: 10,
      barLabel: 'Testing',
      plainLabel: 'Finding out what goes wrong, and proving a fix',
      shortLabel: 'Testing',
      plainLine: 'Finding out what goes wrong, and proving a fix',
      displayOrder: 4,
      plannedTopicCount: 1,
    },
    {
      domainId: 'ccdvf-d5',
      code: 'D5',
      title: 'Model Selection and Optimization',
      weightPercent: 12,
      barLabel: 'Models',
      plainLabel: 'Choosing a model and keeping the bill small',
      shortLabel: 'Models',
      plainLine: 'Choosing a model and keeping the bill small',
      displayOrder: 5,
      plannedTopicCount: 1,
    },
    {
      domainId: 'ccdvf-d6',
      code: 'D6',
      title: 'Prompt and Context Engineering',
      weightPercent: 15,
      barLabel: 'Prompts',
      plainLabel: 'Asking clearly and getting answers you can use',
      shortLabel: 'Prompts',
      plainLine: 'Asking clearly and getting answers you can use',
      displayOrder: 6,
      plannedTopicCount: 2,
    },
    {
      domainId: 'ccdvf-d7',
      code: 'D7',
      title: 'Security and Safety',
      weightPercent: 8,
      barLabel: 'Security',
      plainLabel: 'Keeping attackers and leaks out',
      shortLabel: 'Security',
      plainLine: 'Keeping attackers and leaks out',
      displayOrder: 7,
      plannedTopicCount: 1,
    },
    {
      domainId: 'ccdvf-d8',
      code: 'D8',
      title: 'Tools and MCP',
      weightPercent: 10,
      barLabel: 'Tools',
      plainLabel: 'Giving Claude tools, skills and servers',
      shortLabel: 'Tools',
      plainLine: 'Giving Claude tools, skills and servers',
      displayOrder: 8,
      plannedTopicCount: 1,
    },
  ],
  taskStatements: [
    {
      taskStatementId: 'ccdvf-architecture-and-runtime-selection',
      domainId: 'ccdvf-d1',
      title: 'Architecture and Runtime Selection',
      learner_label: 'Choose between fixed steps and an agent, and decide who runs it',
      displayOrder: 1,
    },
    {
      taskStatementId: 'ccdvf-agent-sdk-construction-and-hooks',
      domainId: 'ccdvf-d1',
      title: 'Agent SDK Construction and Hooks',
      learner_label: 'Build an agent in code, with hooks for the rules that must hold',
      displayOrder: 2,
    },
    {
      taskStatementId: 'ccdvf-agent-pattern-diagnosis',
      domainId: 'ccdvf-d1',
      title: 'Agent Pattern Diagnosis',
      learner_label: 'Find out why an agent forgets, goes in circles or stops too early',
      displayOrder: 3,
    },
    {
      taskStatementId: 'ccdvf-messages-api-mechanics',
      domainId: 'ccdvf-d2',
      title: 'Messages API Mechanics',
      learner_label: 'Build requests to Claude and read its replies',
      displayOrder: 4,
    },
    {
      taskStatementId: 'ccdvf-application-boundary-and-surface-behavior',
      domainId: 'ccdvf-d2',
      title: 'Application Boundary and Surface Behavior',
      learner_label: 'Know what reaches Claude and which instructions it follows',
      displayOrder: 5,
    },
    {
      taskStatementId: 'ccdvf-configuration-and-sdlc-integration',
      domainId: 'ccdvf-d2',
      title: 'Configuration and SDLC Integration',
      learner_label: 'Set up versions, settings and CI so that a change brings no surprise',
      displayOrder: 6,
    },
    {
      taskStatementId: 'ccdvf-integration-resilience',
      domainId: 'ccdvf-d2',
      title: 'Integration Resilience',
      learner_label: 'Handle broken streams, API errors and file uploads',
      displayOrder: 7,
    },
    {
      taskStatementId: 'ccdvf-claude-code-operation',
      domainId: 'ccdvf-d3',
      title: 'Claude Code Operation',
      learner_label: 'Use Claude Code in the right place with the right permissions',
      displayOrder: 8,
    },
    {
      taskStatementId: 'ccdvf-claude-code-customization-and-extension',
      domainId: 'ccdvf-d3',
      title: 'Claude Code Customization and Extension',
      learner_label: "Turn a team's routine into a rule file, skill, hook or plugin",
      displayOrder: 9,
    },
    {
      taskStatementId: 'ccdvf-evaluation-design',
      domainId: 'ccdvf-d4',
      title: 'Evaluation Design',
      learner_label: "Measure if your app's answers are good",
      displayOrder: 10,
    },
    {
      taskStatementId: 'ccdvf-failure-mode-diagnosis',
      domainId: 'ccdvf-d4',
      title: 'Failure-Mode Diagnosis',
      learner_label: 'Find out what went wrong, and if it was your code or Claude',
      displayOrder: 11,
    },
    {
      taskStatementId: 'ccdvf-generation-mechanics-and-model-options',
      domainId: 'ccdvf-d5',
      title: 'Generation Mechanics and Model Options',
      learner_label: 'Give Claude the thinking and the room that a task needs',
      displayOrder: 12,
    },
    {
      taskStatementId: 'ccdvf-model-tier-selection-and-release-planning',
      domainId: 'ccdvf-d5',
      title: 'Model Tier Selection and Release Planning',
      learner_label: 'Choose a model and plan the move to the next one',
      displayOrder: 13,
    },
    {
      taskStatementId: 'ccdvf-cost-diagnosis-and-optimization',
      domainId: 'ccdvf-d5',
      title: 'Cost Diagnosis and Optimization',
      learner_label: 'Find what makes the bill big and cut it',
      displayOrder: 14,
    },
    {
      taskStatementId: 'ccdvf-context-management-for-long-running-sessions',
      domainId: 'ccdvf-d6',
      title: 'Context Management for Long-Running Sessions',
      learner_label: 'Keep a long chat from filling up',
      displayOrder: 15,
    },
    {
      taskStatementId: 'ccdvf-prompt-revision',
      domainId: 'ccdvf-d6',
      title: 'Prompt Revision',
      learner_label: 'Fix a prompt and prove that it stays fixed',
      displayOrder: 16,
    },
    {
      taskStatementId: 'ccdvf-structured-output-and-defensive-parsing',
      domainId: 'ccdvf-d6',
      title: 'Structured Output and Defensive Parsing',
      learner_label: "Check Claude's data before your code uses it",
      displayOrder: 17,
    },
    {
      taskStatementId: 'ccdvf-grounding-and-source-citation',
      domainId: 'ccdvf-d6',
      title: 'Grounding and Source Citation',
      learner_label: 'Answer only from given documents, and name the source',
      displayOrder: 18,
    },
    {
      taskStatementId: 'ccdvf-prompt-injection-and-jailbreak-defense',
      domainId: 'ccdvf-d7',
      title: 'Prompt Injection and Jailbreak Defense',
      learner_label: "Stop a stranger's text from giving Claude orders",
      displayOrder: 19,
    },
    {
      taskStatementId: 'ccdvf-deterministic-guardrails-and-least-privilege',
      domainId: 'ccdvf-d7',
      title: 'Deterministic Guardrails and Least Privilege',
      learner_label: 'Block dangerous actions in code, whatever Claude is told',
      displayOrder: 20,
    },
    {
      taskStatementId: 'ccdvf-api-key-and-credential-handling',
      domainId: 'ccdvf-d7',
      title: 'API Key and Credential Handling',
      learner_label: 'Keep API keys out of the wrong hands',
      displayOrder: 21,
    },
    {
      taskStatementId: 'ccdvf-tool-design-and-response-shaping',
      domainId: 'ccdvf-d8',
      title: 'Tool Design and Response Shaping',
      learner_label: 'Write tools that Claude picks and uses well',
      displayOrder: 22,
    },
    {
      taskStatementId: 'ccdvf-mcp-server-development-and-integration',
      domainId: 'ccdvf-d8',
      title: 'MCP Server Development and Integration',
      learner_label: 'Build an MCP server and connect it to Claude',
      displayOrder: 23,
    },
    {
      taskStatementId: 'ccdvf-capability-mechanism-selection',
      domainId: 'ccdvf-d8',
      title: 'Capability Mechanism Selection',
      learner_label: 'Choose between a built-in tool, your own tool, a skill and a server',
      displayOrder: 24,
    },
  ],
  inventory: {
    examDomains: 8,
    taskStatements: 24,
    topics: 11,
    lessons: 50,
    topicTests: 11,
    topicTestItems: 98,
    requiredMidEndSplitTopicIds: [],
  },
  mockShape: {
    mockExams: 2,
    questionsPerMock: 70,
    scoredQuestionsPerMock: 60,
    timeLimitMinutes: 120,
    passMark: 720,
    maxScaledScore: 1000,
    scenariosEnabled: false,
    scenariosPerMock: null,
    itemsPerScenario: null,
    totalMockItems: 140,
    domainSplit: CCDV_F_MOCK_1_DOMAIN_SPLIT,
    domainSplitByFormId: {
      'ccdvf-mock-1': CCDV_F_MOCK_1_DOMAIN_SPLIT,
      'ccdvf-mock-2': {
        'ccdvf-d1': 12,
        'ccdvf-d2': 14,
        'ccdvf-d3': 5,
        'ccdvf-d4': 7,
        'ccdvf-d5': 9,
        'ccdvf-d6': 11,
        'ccdvf-d7': 5,
        'ccdvf-d8': 7,
      },
    },
    minMockItemsPerTaskStatement: 3,
    allowsMultipleResponse: false,
    requiredTaskStatementsPerMock: [],
  },
  plannedMocks: [],
  coldBaselineFormIds: [],
  feeUsd: 125,
  verifiedLanguages: [],
  unscoredQuestions: 10,
  overviewExclusions: [],
  cognitiveMix: {
    foundational: 0.2,
    applied: 0.5,
    architectural: 0.3,
  },
  minGradedItemsPerTaskStatement: 4,
  guessingCap: {
    kind: 'rate_based',
    singleAnswerFormMaxRate: 0.3,
    singleAnswerFormRounding: 'ceil',
    singleAnswerBankMaxRate: 0.3,
    multipleResponseCap: null,
  },
  offLimitsPolicy: {
    requireNonEmptySyllabusOutOfScopeRules: false,
    showsNotOnExamSection: false,
    contentScannerPatterns: [],
    excludedUrlSubtreeRules: [],
    aboutExamExclusions: [],
  },
  allowedDocSlugs: CCDV_F_CORPUS_MANIFEST.map((entry) => entry.docSlug),
  corpusManifest: CCDV_F_CORPUS_MANIFEST,
  examWordPatterns: [],
  teachesApiBilling: true,
  sampleFingerprintCount: 3,
  goldenRetrievalQueries: [
    {
      id: 'ccdvf_q01_blueprint_messages_api',
      query: 'What does the Developer Foundations exam cover under Messages API Mechanics including streaming, vision, caching, and stop reasons?',
      category: 'ccdvf_blueprint',
      expectedDocSlugs: ['exam-guide/ccdv-f-v1.1'],
      expectedTerm: 'Messages API Mechanics',
    },
    {
      id: 'ccdvf_q02_blueprint_resilience',
      query: 'What error classes, streaming events, and Files API defects are tested in Integration Resilience on CCDV-F?',
      category: 'ccdvf_blueprint',
      expectedDocSlugs: ['exam-guide/ccdv-f-v1.1'],
      expectedTerm: 'Integration Resilience',
    },
    {
      id: 'ccdvf_q03_blueprint_claude_code',
      query: 'Which Claude Code surfaces, settings, permission modes, and extension mechanisms does Developer Foundations test?',
      category: 'ccdvf_blueprint',
      expectedDocSlugs: ['exam-guide/ccdv-f-v1.1'],
      expectedTerm: 'Claude Code Operation',
    },
    {
      id: 'ccdvf_q04_blueprint_tools_mcp',
      query: 'How does Developer Foundations separate Tool Design, MCP Server Development, and Capability Mechanism Selection?',
      category: 'ccdvf_blueprint',
      expectedDocSlugs: ['exam-guide/ccdv-f-v1.1'],
      expectedTerm: 'Capability Mechanism Selection',
    },
    {
      id: 'ccdvf_q05_blueprint_security',
      query: 'What does Developer Foundations test for prompt injection defense, deterministic guardrails, and API key handling?',
      category: 'ccdvf_blueprint',
      expectedDocSlugs: ['exam-guide/ccdv-f-v1.1'],
      expectedTerm: 'API Key and Credential Handling',
    },
    {
      id: 'ccdvf_q06_blueprint_scoring',
      query: 'How many scored and unscored questions, minutes, and scaled passing score does Claude Certified Developer Foundations use?',
      category: 'ccdvf_blueprint',
      expectedDocSlugs: ['exam-guide/ccdv-f-v1.1'],
      expectedTerm: '720',
    },
    {
      id: 'ccdvf_q07_stop_reason_values',
      query: 'Which stop_reason values can the Messages API return including tool_use, end_turn, max_tokens, pause_turn, and refusal?',
      category: 'ccdvf_core_docs',
      expectedDocSlugs: ['platform/handling-stop-reasons'],
      expectedTerm: 'pause_turn',
    },
    {
      id: 'ccdvf_q08_tool_use_loop',
      query: 'How does the client-executed tool loop match tool_result blocks to tool_use_id and preserve assistant tool_use blocks?',
      category: 'ccdvf_core_docs',
      expectedDocSlugs: ['platform/how-tool-use-works', 'agent-sdk/agent-loop'],
      expectedTerm: 'tool_use_id',
    },
    {
      id: 'ccdvf_q09_tool_is_error',
      query: 'How do you report a failed tool execution back to Claude using is_error true on a tool_result block?',
      category: 'ccdvf_core_docs',
      expectedDocSlugs: ['platform/handle-tool-calls'],
      expectedTerm: 'is_error',
    },
    {
      id: 'ccdvf_q10_effective_agents',
      query: 'When should a developer use a fixed workflow instead of an autonomous agent loop?',
      category: 'ccdvf_core_docs',
      expectedDocSlugs: ['anthropic-research/building-effective-agents', 'exam-guide/ccdv-f-v1.1'],
      expectedTerm: 'workflow',
    },
    // Topic 1: ccdvf-requests (#233)
    {
      id: 'ccdvf_q11_request_fields',
      query: 'Where do the system prompt and the earlier conversation turns go in a Messages API request?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/working-with-messages'],
      expectedTerm: 'system',
    },
    {
      id: 'ccdvf_q12_files_api_blocks',
      query: 'Which content block takes a file_id from the Files API for a PDF, an image, or a dataset for code execution?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/files'],
      expectedTerm: 'container_upload',
    },
    {
      id: 'ccdvf_q13_max_tokens_field',
      query: 'What does the max_tokens body parameter of Create a Message limit?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/messages-create'],
      expectedTerm: 'max_tokens',
    },
    {
      id: 'ccdvf_q14_pause_turn_continue',
      query: 'How do I continue a paused server tool turn such as web search after pause_turn?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/server-tools', 'platform/handling-stop-reasons'],
      expectedTerm: 'pause_turn',
    },
    {
      id: 'ccdvf_q15_image_sources',
      query: 'Which image sources can a vision request use, and should the image come before the text?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/vision'],
      expectedTerm: 'base64',
    },
    {
      id: 'ccdvf_q16_pdf_limits',
      query: 'What are the PDF support limits on pages, request size, and password-protected files?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/pdf-support'],
      expectedTerm: 'pages',
    },
    {
      id: 'ccdvf_q17_stream_events',
      query: 'In what order do streaming events such as content_block_delta, message_delta, and message_stop arrive?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/streaming'],
      expectedTerm: 'message_stop',
    },
    {
      id: 'ccdvf_q18_run_streamed_tool_calls',
      query: 'When is it safe to run strict tool calls from a stream that ends with message_stop?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/strict-tool-use'],
      expectedTerm: 'message_stop',
    },
    {
      id: 'ccdvf_q19_streaming_refusal',
      query: 'How does a stream end when a safety classifier stops it with a streaming refusal?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/handle-streaming-refusals'],
      expectedTerm: 'refusal',
    },
    {
      id: 'ccdvf_q20_sdk_stream_error',
      query: 'Does the SDK retry an error that arrives in a stream, and which error.type should I check?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/handle-errors', 'platform/errors'],
      expectedTerm: 'error.type',
    },
    {
      id: 'ccdvf_q21_error_statuses',
      query: 'What do the HTTP error statuses 400, 429, 504, and 529 mean, and how many times does the SDK retry?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/errors'],
      expectedTerm: 'overloaded_error',
    },
    {
      id: 'ccdvf_q22_retry_after_spend_cap',
      query: 'How do I tell a rate limit with retry-after from the monthly spend cap on a 429?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/rate-limits', 'platform/errors'],
      expectedTerm: 'retry-after',
    },
    {
      id: 'ccdvf_q23_server_side_fallback',
      query: 'Does server-side fallback run after a rate limit or an overload, or only after a refusal?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/server-side-fallback'],
      expectedTerm: 'overload',
    },
    {
      id: 'ccdvf_q24_fallback_model_chain',
      query: 'How does a fallback model chain in Claude Code react when the primary model is overloaded?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['claude-code/model-config'],
      expectedTerm: 'fallback',
    },
    {
      id: 'ccdvf_q25_refusal_response',
      query: 'What does a declined request with stop_reason refusal and status 200 look like, and how do I get an answer from another model?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/refusals-and-fallback'],
      expectedTerm: 'refusal',
    },
    {
      id: 'ccdvf_q26_refusal_symptoms',
      query: 'How do I fix an empty response or a repeated refusal that no fallback retried?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/refusals-and-fallback-troubleshooting'],
      expectedTerm: 'refusal',
    },
    {
      id: 'ccdvf_q27_tool_result_instructions',
      query: 'Why does Claude decline when my app puts its own instructions inside a tool_result?',
      category: 'ccdvf_requests',
      expectedDocSlugs: ['platform/troubleshooting-tool-use'],
      expectedTerm: 'tool_result',
    },
    // Topic 2: ccdvf-claude-code (#238)
    {
      id: 'ccdvf_q28_debug_your_config',
      query: 'Which command shows what loaded into context when Claude Code ignores my configuration?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/debug-your-config'],
      expectedTerm: '/context',
    },
    {
      id: 'ccdvf_q29_cloud_flag_push_first',
      query: 'Why must I push my branch before claude --cloud starts a cloud session from my terminal?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/claude-code-on-the-web'],
      expectedTerm: '--cloud',
    },
    {
      id: 'ccdvf_q30_choose_a_platform',
      query: 'Which platform should I choose for terminal scripting, visual review, or work away from my computer?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/platforms'],
      expectedTerm: 'Desktop',
    },
    {
      id: 'ccdvf_q31_unattended_permission_mode',
      query: 'Which permission mode denies every tool call that needs approval in an unattended run?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/permission-modes'],
      expectedTerm: 'dontAsk',
    },
    {
      id: 'ccdvf_q32_remote_control_local_process',
      query: 'Does Remote Control keep working from my phone after the local claude process stops?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/remote-control'],
      expectedTerm: 'Remote Control',
    },
    {
      id: 'ccdvf_q33_cloud_session_setup',
      query: 'What carries over from my setup to a cloud session, and what about my personal CLAUDE.md?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/cloud-environments'],
      expectedTerm: 'CLAUDE.md',
    },
    {
      id: 'ccdvf_q34_desktop_interactive_only',
      query: 'Can the Desktop app use --print and --output-format, or is it interactive only?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/desktop'],
      expectedTerm: 'interactive only',
    },
    {
      id: 'ccdvf_q35_phone_client',
      query: 'What can I start and monitor in the Claude app on my phone?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/mobile'],
      expectedTerm: 'phone',
    },
    {
      id: 'ccdvf_q36_branch_a_session',
      query: 'How do I branch a session with --fork-session and leave the original intact?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/sessions'],
      expectedTerm: '--fork-session',
    },
    {
      id: 'ccdvf_q37_rewind_shell_changes',
      query: 'Does /rewind undo file changes that a Bash command made?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/checkpointing'],
      expectedTerm: '/rewind',
    },
    {
      id: 'ccdvf_q38_start_first_session',
      query: 'How do I start my first Claude Code session in a project folder?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/quickstart'],
      expectedTerm: 'claude',
    },
    {
      id: 'ccdvf_q39_compare_extensions',
      query: 'When should I use a skill, a subagent, or a hook to extend Claude Code?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/features-overview'],
      expectedTerm: 'Hook',
    },
    {
      id: 'ccdvf_q40_plugin_or_standalone',
      query: 'Do I need a plugin, or are standalone .claude/ files enough for one project?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/plugins-overview'],
      expectedTerm: 'standalone',
    },
    {
      id: 'ccdvf_q41_plugin_folder_layout',
      query: 'Which file goes inside the .claude-plugin/ folder when I create a plugin?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/plugins-create'],
      expectedTerm: 'plugin.json',
    },
    {
      id: 'ccdvf_q42_plugin_root_variable',
      query: 'Which path variable does a plugin hook use for its bundled script?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/plugins-components', 'claude-code/plugins-manifest-reference'],
      expectedTerm: 'CLAUDE_PLUGIN_ROOT',
    },
    {
      id: 'ccdvf_q43_plugin_manifest_fields',
      query: 'Which plugin manifest field is the only required key in plugin.json?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/plugins-manifest-reference'],
      expectedTerm: 'name',
    },
    {
      id: 'ccdvf_q44_ship_plugin_update',
      query: 'Why do users keep the old copy when I publish a plugin update without a new version?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/plugins-publish'],
      expectedTerm: 'version',
    },
    {
      id: 'ccdvf_q45_marketplace_file',
      query: 'What does the marketplace.json file list when I create a marketplace?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/plugins-create-marketplace'],
      expectedTerm: 'marketplace.json',
    },
    {
      id: 'ccdvf_q46_plugin_install_scope',
      query: 'Does project scope install a plugin for each collaborator, or must they run the install command?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/plugins-install'],
      expectedTerm: 'scope',
    },
    {
      id: 'ccdvf_q47_path_rule_loading',
      query: 'When does a path-specific rule in .claude/rules/ load?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/memory'],
      expectedTerm: 'paths',
    },
    {
      id: 'ccdvf_q48_effective_claude_md',
      query: 'What should I include in an effective CLAUDE.md, and what should I leave out?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/best-practices', 'claude-code/memory'],
      expectedTerm: 'CLAUDE.md',
    },
    {
      id: 'ccdvf_q49_context_window_startup',
      query: 'What fills the context window before I type my first prompt?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/context-window'],
      expectedTerm: 'context window',
    },
    {
      id: 'ccdvf_q50_settings_precedence',
      query: 'Which settings file wins when managed, local, project, and user settings differ?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/settings'],
      expectedTerm: 'settings',
    },
    {
      id: 'ccdvf_q51_deny_ask_allow',
      query: 'In what order does Claude Code check deny, ask, and allow permission rules?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/permissions'],
      expectedTerm: 'deny',
    },
    {
      id: 'ccdvf_q52_hook_exit_code',
      query: 'What does exit code 2 do in a PreToolUse hook compared with a PostToolUse hook?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/hooks'],
      expectedTerm: 'PreToolUse',
    },
    {
      id: 'ccdvf_q53_format_after_edit_hook',
      query: 'How do I auto-format code after Claude edits a file with a hook?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/hooks-guide', 'claude-code/hooks', 'claude-code/plugins-components'],
      expectedTerm: 'PostToolUse',
    },
    {
      id: 'ccdvf_q54_skill_allowed_tools',
      query: 'Does allowed-tools limit a skill, or only skip the approval question?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/skills'],
      expectedTerm: 'allowed-tools',
    },
    {
      id: 'ccdvf_q55_subagent_tool_inheritance',
      query: 'Which tools does a custom subagent inherit when its file omits the tools field?',
      category: 'ccdvf_claude_code',
      expectedDocSlugs: ['claude-code/sub-agents'],
      expectedTerm: 'tools',
    },
    // Topic 3: ccdvf-tools-and-mcp (#239)
    {
      id: 'ccdvf_q28_programmatic_tool_calling',
      query: 'When should Claude call many tools from one script with programmatic tool calling, so that only the summary enters the context?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['platform/programmatic-tool-calling'],
      expectedTerm: 'script',
    },
    {
      id: 'ccdvf_q29_parallel_tool_calls',
      query: 'When can Claude make several parallel tool calls at once, and where do all their tool_result blocks go?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['platform/parallel-tool-use'],
      expectedTerm: 'parallel',
    },
    {
      id: 'ccdvf_q30_truncated_tool_reply',
      query: 'Should a tool response use pagination, filtering, or truncation, and how does it steer agents to a smaller search?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['anthropic-research/writing-tools-for-agents'],
      expectedTerm: 'pagination',
    },
    {
      id: 'ccdvf_q31_missing_tool_input',
      query: 'What does Claude do when the user leaves out a required tool parameter?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['platform/tool-use-overview'],
      expectedTerm: 'required',
    },
    {
      id: 'ccdvf_q32_who_controls_primitives',
      query: 'Who controls each building block of an MCP server: tools, resources, and prompts?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['mcp/server-concepts'],
      expectedTerm: 'resources',
    },
    {
      id: 'ccdvf_q33_server_logs_stderr',
      query: 'Why should print never write logs to stdout when I build a STDIO-based MCP server?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['mcp/build-server'],
      expectedTerm: 'stdout',
    },
    {
      id: 'ccdvf_q34_inspector_calls_tools',
      query: 'How do I launch the MCP Inspector with npx to test and debug a server?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['mcp/inspector'],
      expectedTerm: 'inspector',
    },
    {
      id: 'ccdvf_q35_stdio_stdout_rule',
      query: 'What must a server not write to its stdout on the stdio transport?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['mcp/stdio'],
      expectedTerm: 'stdout',
    },
    {
      id: 'ccdvf_q36_origin_header',
      query: 'Which Origin header check must a Streamable HTTP server make on incoming connections?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['mcp/streamable-http'],
      expectedTerm: 'Origin',
    },
    {
      id: 'ccdvf_q37_token_401_403',
      query: 'When does an MCP server answer an access token with 401 Unauthorized, and when with 403 Forbidden?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['mcp/authorization'],
      expectedTerm: '403',
    },
    {
      id: 'ccdvf_q38_token_passthrough',
      query: 'Why is token passthrough forbidden when an MCP server calls a downstream API?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['mcp/security-best-practices'],
      expectedTerm: 'passthrough',
    },
    {
      id: 'ccdvf_q39_connector_toolset',
      query: 'How do mcp_servers and mcp_toolset connect a remote server in the Messages API MCP connector?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['platform/mcp-connector'],
      expectedTerm: 'mcp_toolset',
    },
    {
      id: 'ccdvf_q40_anthropic_provided_tools',
      query: 'Which type string and execution side, server or client, does each Anthropic-provided tool such as bash or web search have?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['platform/tool-reference'],
      expectedTerm: 'bash_20250124',
    },
    {
      id: 'ccdvf_q41_api_skill_container',
      query: 'How do I list a Skill in container.skills with the code execution tool?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['platform/agent-skills-overview'],
      expectedTerm: 'container.skills',
    },
    {
      id: 'ccdvf_q42_forced_tool_choice',
      query: 'Which models return a 400 error for forced tool use with tool_choice?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['platform/define-tools'],
      expectedTerm: 'tool_choice',
    },
    {
      id: 'ccdvf_q43_all_tools_deferred',
      query: 'Why does the tool search tool return a 400 error when all tools set defer_loading?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['platform/tool-search-tool'],
      expectedTerm: 'defer_loading',
    },
    {
      id: 'ccdvf_q44_claude_code_mcp_scope',
      query: 'How does environment variable expansion work for an MCP server in .mcp.json?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['claude-code/mcp'],
      expectedTerm: 'expansion',
    },
    {
      id: 'ccdvf_q45_sdk_mcp_servers',
      query: 'How do I pass an MCP server to the Agent SDK in the mcpServers option of query()?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['agent-sdk/mcp'],
      expectedTerm: 'mcpServers',
    },
    {
      id: 'ccdvf_q46_claude_code_builtin_tools',
      query: 'On which systems does Claude Code leave the built-in Glob and Grep tools out by default?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['claude-code/tools-reference'],
      expectedTerm: 'Glob',
    },
    {
      id: 'ccdvf_q47_mcp_tool_execution_error',
      query: 'How does an MCP server report a tool execution error with isError instead of a protocol error?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['mcp/spec-server-tools'],
      expectedTerm: 'isError',
    },
    {
      id: 'ccdvf_q48_mcp_layers',
      query: 'What do the data layer and the transport layer do in the MCP architecture?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['mcp/architecture-overview'],
      expectedTerm: 'transport',
    },
    {
      id: 'ccdvf_q49_when_structured_outputs',
      query: 'When should I use structured outputs instead of strict tool use?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['platform/structured-outputs'],
      expectedTerm: 'structured outputs',
    },
    {
      id: 'ccdvf_q50_numeric_schema_bounds',
      query: 'Which numerical constraints such as minimum and maximum are unsupported in a JSON Schema?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['platform/structured-outputs-schema-rules'],
      expectedTerm: 'minimum',
    },
    {
      id: 'ccdvf_q51_manual_skill',
      query: 'What does disable-model-invocation change about who invokes a skill in Claude Code?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['claude-code/skills'],
      expectedTerm: 'disable-model-invocation',
    },
    {
      id: 'ccdvf_q52_mcp_or_skill',
      query: 'MCP vs Skill in Claude Code: which one connects external services, and which one adds knowledge?',
      category: 'ccdvf_tools_and_mcp',
      expectedDocSlugs: ['claude-code/features-overview'],
      expectedTerm: 'external',
    },
    // Topic 4: ccdvf-prompts-and-data (#240)
    {
      id: 'ccdvf_t4_q1_clear_instructions',
      query: 'How specific should prompt instructions be, and how do I test them on a colleague?',
      category: 'ccdvf_prompts_and_data',
      expectedDocSlugs: ['platform/prompt-engineering-be-clear', 'platform/claude-prompting-best-practices'],
      expectedTerm: 'colleague',
    },
    {
      id: 'ccdvf_t4_q2_xml_tags',
      query: 'Why wrap instructions, context, and examples in separate XML tags?',
      category: 'ccdvf_prompts_and_data',
      expectedDocSlugs: ['platform/prompt-engineering-xml-tags', 'platform/claude-prompting-best-practices'],
      expectedTerm: 'XML',
    },
    {
      id: 'ccdvf_t4_q3_review_rules_files',
      query: 'Which rules belong in REVIEW.md and which in CLAUDE.md for Code Review?',
      category: 'ccdvf_prompts_and_data',
      expectedDocSlugs: ['claude-code/code-review-customize'],
      expectedTerm: 'REVIEW.md',
    },
    {
      id: 'ccdvf_t4_q4_number_of_examples',
      query: 'How many few-shot examples give the best results, and how should they vary?',
      category: 'ccdvf_prompts_and_data',
      expectedDocSlugs: ['platform/multishot-prompting', 'platform/claude-prompting-best-practices'],
      expectedTerm: 'few-shot',
    },
    {
      id: 'ccdvf_t4_q5_admit_uncertainty',
      query: 'How do I let Claude admit uncertainty, so that it does not give false information?',
      category: 'ccdvf_prompts_and_data',
      expectedDocSlugs: ['platform/reduce-hallucinations'],
      expectedTerm: 'uncertainty',
    },
    {
      id: 'ccdvf_t4_q6_json_and_strict_tool',
      query: 'Can JSON outputs with output_config.format and strict tool use work in the same request?',
      category: 'ccdvf_prompts_and_data',
      expectedDocSlugs: ['platform/structured-outputs'],
      expectedTerm: 'output_config.format',
    },
    {
      id: 'ccdvf_t4_q7_forced_tool_error',
      query: 'Which models return an error when tool_choice forces a tool call with any or a named tool?',
      category: 'ccdvf_prompts_and_data',
      expectedDocSlugs: ['platform/define-tools'],
      expectedTerm: 'tool_choice',
    },
    {
      id: 'ccdvf_t4_q8_prompt_chaining',
      query: 'When is prompt chaining with a self-correction review step still useful?',
      category: 'ccdvf_prompts_and_data',
      expectedDocSlugs: ['platform/chain-prompts', 'platform/claude-prompting-best-practices'],
      expectedTerm: 'self-correction',
    },
    {
      id: 'ccdvf_t4_q9_schema_keywords_400',
      query: 'Which JSON Schema keywords such as minimum, maximum, and oneOf return a 400 error in structured outputs?',
      category: 'ccdvf_prompts_and_data',
      expectedDocSlugs: ['platform/structured-outputs-schema-rules'],
      expectedTerm: 'oneOf',
    },
    {
      id: 'ccdvf_t4_q10_replace_prefill',
      query: 'How do I replace a prefilled response and strip an occasional preamble?',
      category: 'ccdvf_prompts_and_data',
      expectedDocSlugs: ['platform/claude-prompting-best-practices', 'platform/working-with-messages'],
      expectedTerm: 'preamble',
    },
    {
      id: 'ccdvf_t4_q11_enum_capitalization',
      query: 'Can an enum value come back with different capitalization on Claude 5.5 and earlier models?',
      category: 'ccdvf_prompts_and_data',
      expectedDocSlugs: ['platform/structured-outputs-earlier-models'],
      expectedTerm: 'capitalization',
    },
    {
      id: 'ccdvf_t4_q12_sdk_schema_helpers',
      query: 'How do SDK helpers transform a schema that has unsupported constraints?',
      category: 'ccdvf_prompts_and_data',
      expectedDocSlugs: ['platform/structured-outputs-sdk-helpers'],
      expectedTerm: 'constraints',
    },
    {
      id: 'ccdvf_t4_q13_unparseable_tool_input',
      query: 'How do I return unparseable tool input to Claude when fine-grained tool streaming gives invalid JSON?',
      category: 'ccdvf_prompts_and_data',
      expectedDocSlugs: ['platform/fine-grained-tool-streaming'],
      expectedTerm: 'is_error',
    },
    {
      id: 'ccdvf_t4_q14_schema_enforcement_failed',
      query: 'Should my code discard the reply and send the same request again at schema_enforcement_failed?',
      category: 'ccdvf_prompts_and_data',
      expectedDocSlugs: ['platform/structured-outputs-troubleshooting', 'platform/handling-stop-reasons'],
      expectedTerm: 'schema_enforcement_failed',
    },
    {
      id: 'ccdvf_t4_q15_citation_per_value',
      query: 'How do I get a citation for each extracted value with one line per field?',
      category: 'ccdvf_prompts_and_data',
      expectedDocSlugs: ['platform/citations'],
      expectedTerm: 'citation',
    },
    // Topic 5: ccdvf-documents-and-long-chats (#241)
    {
      id: 'ccdvf_t5_q01_cache_breakpoint_prefix',
      query: 'Which part of a request does prompt caching reuse up to a cache_control breakpoint, and how long does a cache entry last?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/prompt-caching-overview'],
      expectedTerm: 'cache_control',
    },
    {
      id: 'ccdvf_t5_q02_empty_search_result',
      query: 'What should a search tool return when no search results are found, and which fields does a search_result block need?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/search-results'],
      expectedTerm: 'No results found',
    },
    {
      id: 'ccdvf_t5_q03_real_time_data_tool',
      query: 'When should a customer support agent call a tool for real-time data instead of using RAG?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/customer-support-chat'],
      expectedTerm: 'real-time',
    },
    {
      id: 'ccdvf_t5_q04_rag_definition',
      query: 'What does retrieval augmented generation (RAG) mean in the glossary?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/glossary'],
      expectedTerm: 'retrieval',
    },
    {
      id: 'ccdvf_t5_q05_small_knowledge_base',
      query: 'Can a knowledge base smaller than 200,000 tokens go into the prompt without contextual retrieval?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['anthropic-research/contextual-retrieval'],
      expectedTerm: '200,000 tokens',
    },
    {
      id: 'ccdvf_t5_q06_compaction_instructions',
      query: 'What happens to the default summarization prompt when I send my own instructions with compaction on demand?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/compaction-on-demand'],
      expectedTerm: 'instructions',
    },
    {
      id: 'ccdvf_t5_q07_what_fills_the_window',
      query: 'What counts toward the context window, and what error comes back when the prompt is too long?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/context-windows'],
      expectedTerm: 'context window',
    },
    {
      id: 'ccdvf_t5_q08_clear_old_tool_results',
      query: 'How does context editing clear old tool results, and how do I exclude a tool with exclude_tools?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/context-editing'],
      expectedTerm: 'exclude_tools',
    },
    {
      id: 'ccdvf_t5_q09_match_context_pressure',
      query: 'Which approach fits when tool definitions or old tool_result blocks fill the context: tool search, prompt caching, or context editing?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/manage-tool-context'],
      expectedTerm: 'tool search',
    },
    {
      id: 'ccdvf_t5_q10_allow_i_dont_know',
      query: 'How do I reduce hallucinations by letting Claude say that it does not know and by using only the provided documents?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/reduce-hallucinations'],
      expectedTerm: 'general knowledge',
    },
    {
      id: 'ccdvf_t5_q11_citations_on_every_document',
      query: 'Do citations have to be enabled on every document in a request, and do they work with structured outputs?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/citations'],
      expectedTerm: 'citations',
    },
    {
      id: 'ccdvf_t5_q12_schema_rejected',
      query: 'Why does structured outputs return a 400 error for my schema, and which unsupported features do I remove?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/structured-outputs-troubleshooting'],
      expectedTerm: 'unsupported',
    },
    {
      id: 'ccdvf_t5_q13_documents_above_question',
      query: 'Should long documents go at the top of the prompt, above the query?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/claude-prompting-best-practices', 'platform/chain-prompts'],
      expectedTerm: 'top of your prompt',
    },
    {
      id: 'ccdvf_t5_q14_edited_history_400',
      query: 'Why does a request fail with a 400 error after my code changes earlier turns that hold preserved thinking blocks?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/preserved-thinking-prefix-checks'],
      expectedTerm: 'prefix',
    },
    {
      id: 'ccdvf_t5_q15_context_rot',
      query: 'What is context rot, and why does effective context engineering call attention a limited budget?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['anthropic-articles/effective-context-engineering'],
      expectedTerm: 'context rot',
    },
    {
      id: 'ccdvf_t5_q16_two_failed_corrections',
      query: 'What should I do in Claude Code after two failed corrections of the same mistake?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['claude-code/best-practices'],
      expectedTerm: '/clear',
    },
    {
      id: 'ccdvf_t5_q17_what_survives_compact',
      query: 'Which instructions survive compaction in Claude Code: the project-root CLAUDE.md or rules with paths?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['claude-code/context-window'],
      expectedTerm: 'CLAUDE.md',
    },
    {
      id: 'ccdvf_t5_q18_subagent_or_main',
      query: 'When should I use the main conversation instead of a Claude Code subagent?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['claude-code/sub-agents'],
      expectedTerm: 'main conversation',
    },
    {
      id: 'ccdvf_t5_q19_write_tool_definition',
      query: 'What goes into a tool definition: the name, the description, and the input_schema?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/define-tools'],
      expectedTerm: 'input_schema',
    },
    {
      id: 'ccdvf_t5_q20_mcp_tool_search',
      query: 'How does MCP tool search in Claude Code keep tool definitions out of the context window?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['claude-code/mcp', 'agent-sdk/mcp'],
      expectedTerm: 'tool search',
    },
    {
      id: 'ccdvf_t5_q21_sdk_mcp_tool_search',
      query: 'How do I turn on MCP tool search for MCP servers in the Agent SDK?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['agent-sdk/mcp', 'claude-code/mcp'],
      expectedTerm: 'tool search',
    },
    {
      id: 'ccdvf_t5_q22_subagents_inherit',
      query: 'What do subagents inherit from the parent in the Agent SDK, and what do they not see?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['agent-sdk/subagents'],
      expectedTerm: 'inherit',
    },
    {
      id: 'ccdvf_t5_q23_explore_codebase',
      query: 'How do I use common workflows in Claude Code to understand a new codebase?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['claude-code/common-workflows'],
      expectedTerm: 'codebase',
    },
    {
      id: 'ccdvf_t5_q24_migration_append_only',
      query: 'Which migration considerations for prompts say to pass thinking blocks back unchanged and keep history append-only?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/chain-prompts', 'platform/claude-prompting-best-practices'],
      expectedTerm: 'append-only',
    },
    {
      id: 'ccdvf_t5_q25_compaction_kinds',
      query: 'How do compaction on demand and compaction at a token threshold differ?',
      category: 'ccdvf_documents_and_long_chats',
      expectedDocSlugs: ['platform/compaction', 'platform/compaction-on-demand'],
      expectedTerm: 'threshold',
    },
    // Topic 6: ccdvf-agent-design (#242)
    {
      id: 'ccdvf_t6_q01_fixed_path_or_agent',
      query: 'Should my code keep a fixed path when the steps are known and a mistake is costly, or should an agent choose the path?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['anthropic-research/building-effective-agents'],
      expectedTerm: 'fixed',
    },
    {
      id: 'ccdvf_t6_q02_who_holds_the_plan',
      query: 'Who decides what runs next with subagents, and who with a dynamic workflow script?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['claude-code/workflows'],
      expectedTerm: 'script',
    },
    {
      id: 'ccdvf_t6_q03_per_user_audit_trail',
      query: 'Which Agent SDK telemetry events give a per-user audit trail of allowed and denied tool calls?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['agent-sdk/observability'],
      expectedTerm: 'tool_decision',
    },
    {
      id: 'ccdvf_t6_q04_session_history_kept',
      query: 'How long is session history kept in Managed Agents, and how do I copy the events to my own logs before I delete a session?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['platform/managed-agents-secure-deployment-monitoring'],
      expectedTerm: 'session history',
    },
    {
      id: 'ccdvf_t6_q05_multiagent_patterns',
      query: 'Which multiagent patterns work well: parallelization, specialization, or escalation?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['platform/managed-agents-multiagent-orchestration'],
      expectedTerm: 'escalation',
    },
    {
      id: 'ccdvf_t6_q06_shared_session_store',
      query: 'How does a SessionStore adapter mirror transcripts so that another host can resume the session?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['agent-sdk/session-storage'],
      expectedTerm: 'SessionStore',
    },
    {
      id: 'ccdvf_t6_q07_retention_by_feature',
      query: 'Which API features need data retention and are not eligible for zero data retention?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['platform/api-and-data-retention'],
      expectedTerm: 'retention',
    },
    {
      id: 'ccdvf_t6_q08_own_loop_or_managed',
      query: 'Should I build custom agent loops with the Messages API or use the managed harness for long-running tasks?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['platform/managed-agents-overview'],
      expectedTerm: 'harness',
    },
    {
      id: 'ccdvf_t6_q09_hosted_process_state',
      query: 'What local state does a hosted Agent SDK process lose when its container restarts?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['agent-sdk/hosting'],
      expectedTerm: 'restart',
    },
    {
      id: 'ccdvf_t6_q10_moves_to_your_client',
      query: 'Which features, such as hooks and max_turns, move to my client in a migration to Managed Agents?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['platform/managed-agents-migration'],
      expectedTerm: 'max_turns',
    },
    {
      id: 'ccdvf_t6_q11_own_sandbox_history',
      query: 'With a self-hosted sandbox, do the conversation history and tool results still go to Anthropic?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['platform/managed-agents-choosing-an-environment'],
      expectedTerm: 'conversation history',
    },
    {
      id: 'ccdvf_t6_q12_credentials_outside',
      query: 'How do I keep credentials outside the security boundary of an agent that I host?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['agent-sdk/secure-deployment'],
      expectedTerm: 'boundary',
    },
    {
      id: 'ccdvf_t6_q13_forked_subagent',
      query: 'Does a forked subagent in the SDK inherit the parent conversation?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['agent-sdk/subagents', 'claude-code/sub-agents'],
      expectedTerm: 'fork',
    },
    {
      id: 'ccdvf_t6_q14_multi_agent_fit',
      query: 'Which tasks are a good fit for a multi-agent research system, and which have too many dependencies between agents?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['anthropic-research/multi-agent-research-system'],
      expectedTerm: 'dependencies',
    },
    {
      id: 'ccdvf_t6_q15_hook_after_tool',
      query: 'Which hook runs after a tool call, so that I can log its result?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['agent-sdk/hooks'],
      expectedTerm: 'PostToolUse',
    },
    {
      id: 'ccdvf_t6_q16_phases_share_context',
      query: 'Should planning, implementation, and testing that share context stay in the main conversation or go to subagents?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['claude-code/sub-agents'],
      expectedTerm: 'main conversation',
    },
    {
      id: 'ccdvf_t6_q17_condensed_summary',
      query: 'How do sub-agent architectures return a condensed summary to the lead agent?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['anthropic-articles/effective-context-engineering'],
      expectedTerm: 'summary',
    },
    {
      id: 'ccdvf_t6_q18_resume_on_another_host',
      query: 'How do I resume an SDK session file across hosts?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['agent-sdk/sessions', 'agent-sdk/session-storage'],
      expectedTerm: 'resume',
    },
    {
      id: 'ccdvf_t6_q19_mcp_tool_search',
      query: 'How does MCP tool search keep tool definitions out of context until Claude needs them?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['claude-code/mcp'],
      expectedTerm: 'tool search',
    },
    {
      id: 'ccdvf_t6_q20_skill_in_subagent',
      query: 'How do I run a skill in a subagent with context: fork?',
      category: 'ccdvf_agent_design',
      expectedDocSlugs: ['claude-code/skills'],
      expectedTerm: 'context: fork',
    },
    // Topic 7: ccdvf-agent-rules (#243)
    {
      id: 'ccdvf_t7_q01_tool_runner_or_manual_loop',
      query: 'When should I write the manual loop instead of using the tool runner, for example for human-in-the-loop approval?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['platform/tool-runner'],
      expectedTerm: 'manual loop',
    },
    {
      id: 'ccdvf_t7_q02_setting_sources_default',
      query: 'Which settings, hooks included, does query() load when I omit settingSources, and what does an empty array do?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['agent-sdk/claude-code-features'],
      expectedTerm: 'settingSources',
    },
    {
      id: 'ccdvf_t7_q03_default_system_prompt',
      query: 'Which system prompt does the Agent SDK use when I do not set systemPrompt?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['agent-sdk/modifying-system-prompts'],
      expectedTerm: 'minimal',
    },
    {
      id: 'ccdvf_t7_q04_memory_tool_directory',
      query: 'How does the memory tool store files in a memory directory and read them back in later conversations?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['platform/memory-tool'],
      expectedTerm: '/memories',
    },
    {
      id: 'ccdvf_t7_q05_declares_victory_early',
      query: 'Why does a long-running agent declare victory on the project too early, and how does a feature list help?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['anthropic-research/effective-harnesses-for-long-running-agents'],
      expectedTerm: 'feature list',
    },
    {
      id: 'ccdvf_t7_q06_session_viewer_tool_failures',
      query: 'Where does the session viewer show the tool failures that explain unexpected agent behavior?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['platform/managed-agents-session-observability'],
      expectedTerm: 'tool failures',
    },
    {
      id: 'ccdvf_t7_q07_memory_store_per_user',
      query: 'Does a Managed Agents session start with a fresh context, and should each user get one memory store?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['platform/managed-agents-memory'],
      expectedTerm: 'memory store',
    },
    {
      id: 'ccdvf_t7_q08_can_use_tool_response',
      query: 'How does a canUseTool callback answer a tool approval request with allow or deny?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['agent-sdk/user-input'],
      expectedTerm: 'canUseTool',
    },
    {
      id: 'ccdvf_t7_q09_stop_hook_input',
      query: 'What does the stop_hook_active field tell a Stop hook, and what is the 8-consecutive-continuation cap?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['claude-code/hooks', 'claude-code/hooks-guide'],
      expectedTerm: 'stop_hook_active',
    },
    {
      id: 'ccdvf_t7_q10_allowed_tools_bypass',
      query: 'Do deny rules still count in bypassPermissions mode, and does allowed_tools limit which tools exist?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['agent-sdk/permissions'],
      expectedTerm: 'bypassPermissions',
    },
    {
      id: 'ccdvf_t7_q11_subagent_inherits',
      query: 'What does an Agent SDK subagent inherit, and does it see the full conversation history of its parent?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['agent-sdk/subagents'],
      expectedTerm: 'subagent',
    },
    {
      id: 'ccdvf_t7_q12_stop_hook_runs_forever',
      query: 'How do I fix a Stop hook that keeps Claude working and blocks eight times in a row?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['claude-code/hooks-guide', 'claude-code/hooks'],
      expectedTerm: 'eight times',
    },
    {
      id: 'ccdvf_t7_q13_callback_fails',
      query: 'What happens to the tool call when a PreToolUse callback throws or returns nothing and onFailure is not set?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['agent-sdk/hooks'],
      expectedTerm: 'onFailure',
    },
    {
      id: 'ccdvf_t7_q14_structured_note_taking',
      query: 'What is structured note-taking, and how does it help next to compaction and sub-agent architectures?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['anthropic-articles/effective-context-engineering'],
      expectedTerm: 'note-taking',
    },
    {
      id: 'ccdvf_t7_q15_production_tracing',
      query: 'How did full production tracing show why research agents were not finding obvious information?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['anthropic-research/multi-agent-research-system'],
      expectedTerm: 'tracing',
    },
    {
      id: 'ccdvf_t7_q16_auto_memory',
      query: 'What is the difference between CLAUDE.md files and auto memory across Claude Code sessions?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['claude-code/memory'],
      expectedTerm: 'auto memory',
    },
    {
      id: 'ccdvf_t7_q17_fork_session',
      query: 'How do I resume a session by ID, or fork it to explore alternatives and keep the original unchanged?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['agent-sdk/sessions'],
      expectedTerm: 'fork',
    },
    {
      id: 'ccdvf_t7_q18_clear_after_corrections',
      query: 'Should I run /clear after two failed corrections and write a better prompt?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['claude-code/best-practices'],
      expectedTerm: '/clear',
    },
    {
      id: 'ccdvf_t7_q19_resume_previous_conversations',
      query: 'How do I resume previous conversations or run parallel sessions with worktrees in common workflows?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['claude-code/common-workflows'],
      expectedTerm: 'resume',
    },
    {
      id: 'ccdvf_t7_q20_custom_subagent_file',
      query: 'Which frontmatter fields does a custom subagent file need, and where do I save it?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['claude-code/sub-agents'],
      expectedTerm: 'frontmatter',
    },
    {
      id: 'ccdvf_t7_q21_skill_context_fork',
      query: 'What does context: fork do when a skill runs in a subagent?',
      category: 'ccdvf_agent_rules',
      expectedDocSlugs: ['claude-code/skills'],
      expectedTerm: 'context: fork',
    },
    // Topic 8: ccdvf-test-and-debug (#248)
    {
      id: 'ccdvf_t8_q01_success_criteria',
      query: 'What makes good success criteria measurable, and why check them on a held-out test set?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['platform/develop-tests'],
      expectedTerm: 'held-out',
    },
    {
      id: 'ccdvf_t8_q02_calibrated_judge',
      query: 'How is an LLM-as-judge calibrated against human experts, and when may it return Unknown?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['anthropic-research/demystifying-evals-for-ai-agents'],
      expectedTerm: 'calibrated',
    },
    {
      id: 'ccdvf_t8_q03_recall_and_noise',
      query: 'What do recall for known bugs and noise on healthy pull requests say about a review?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['claude-code/eval-builder'],
      expectedTerm: 'recall',
    },
    {
      id: 'ccdvf_t8_q04_eval_size',
      query: 'How many questions does an eval need to detect a small difference between two models?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['anthropic-research/statistical-approach-to-model-evals'],
      expectedTerm: 'power analysis',
    },
    {
      id: 'ccdvf_t8_q05_forbidden_tool_call',
      query: 'How does a tool_used grader assert that a forbidden tool was never called?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['claude-code/plugin-evals'],
      expectedTerm: 'tool_used',
    },
    {
      id: 'ccdvf_t8_q06_output_consistency',
      query: 'How do I increase output consistency when the output format changes between replies?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['platform/increase-consistency'],
      expectedTerm: 'consistency',
    },
    {
      id: 'ccdvf_t8_q07_before_prompting',
      query: 'What do I need before prompt engineering, and is every failing eval solved by a new prompt?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['platform/prompt-engineering-overview'],
      expectedTerm: 'first draft prompt',
    },
    {
      id: 'ccdvf_t8_q08_own_workload',
      query: 'How do I baseline model tiers on tasks from production logs and run the winner in shadow?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['platform/optimizing-for-cost-and-intelligence'],
      expectedTerm: 'shadow',
    },
    {
      id: 'ccdvf_t8_q09_model_retirement',
      query: 'When should I test a replacement model before the retirement date of a deprecated model?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['platform/model-deprecations'],
      expectedTerm: 'retirement date',
    },
    {
      id: 'ccdvf_t8_q10_sampling_parameters',
      query: 'What happens when a request sends temperature, top_p or top_k in API version 2026-10-21?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['platform/api-migration-2026-10-21'],
      expectedTerm: 'top_k',
    },
    {
      id: 'ccdvf_t8_q11_single_judge_call',
      query: 'Did a single LLM call with one rubric or several judges match human judgements best?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['anthropic-research/multi-agent-research-system'],
      expectedTerm: 'judgements',
    },
    {
      id: 'ccdvf_t8_q12_context_rot',
      query: 'Why do accuracy and recall degrade as the token count in the context window grows?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['platform/context-windows'],
      expectedTerm: 'context rot',
    },
    {
      id: 'ccdvf_t8_q13_suggest_or_act',
      query: 'Why does Claude only suggest some changes when I want it to act and change the function?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['platform/claude-prompting-best-practices'],
      expectedTerm: 'suggest',
    },
    {
      id: 'ccdvf_t8_q14_debug_session',
      query: 'How do I debug a session with unexpected agent behavior and review its tool failures?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['platform/managed-agents-session-observability'],
      expectedTerm: 'tool failures',
    },
    {
      id: 'ccdvf_t8_q15_agent_traces',
      query: 'Which span do agent traces hold for each model request and tool call?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['agent-sdk/observability'],
      expectedTerm: 'span',
    },
    {
      id: 'ccdvf_t8_q16_temperature_zero',
      query: 'Do identical inputs give identical outputs across API calls with temperature set to 0?',
      category: 'ccdvf_test_and_debug',
      expectedDocSlugs: ['platform/glossary'],
      expectedTerm: 'non-determinism',
    },
    // Topic 9: ccdvf-production (#249)
    {
      id: 'ccdvf_t9_prompt_caching_breakpoints',
      query: 'Where do I place cache_control breakpoints for prompt caching, and how far back does the lookback window go?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['platform/prompt-caching-overview'],
      expectedTerm: 'cache_control',
    },
    {
      id: 'ccdvf_t9_cache_tool_definitions',
      query: 'Where does the cache_control breakpoint go in a tools array, and what does changing the tool definitions invalidate?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['platform/tool-use-with-prompt-caching'],
      expectedTerm: 'tools',
    },
    {
      id: 'ccdvf_t9_compare_models_on_cases',
      query: 'How do I measure cost and intelligence on my own evaluation cases before I move to another model?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['platform/optimizing-for-cost-and-intelligence'],
      expectedTerm: 'evaluation',
    },
    {
      id: 'ccdvf_t9_message_batches_window',
      query: 'When do Message Batches expire, and in what order do the batch results come back by custom_id?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['platform/batch-processing'],
      expectedTerm: 'custom_id',
    },
    {
      id: 'ccdvf_t9_structured_outputs_format',
      query: 'How do structured outputs with output_config.format differ from strict tool use?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['platform/structured-outputs'],
      expectedTerm: 'output_config.format',
    },
    {
      id: 'ccdvf_t9_data_retention_features',
      query: 'Which API features are not eligible for zero data retention because they store data?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['platform/api-and-data-retention'],
      expectedTerm: 'retention',
    },
    {
      id: 'ccdvf_t9_mid_conversation_system',
      query: 'How do I add an operator instruction mid-conversation with a role system message?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['platform/mid-conversation-system-messages'],
      expectedTerm: 'system',
    },
    {
      id: 'ccdvf_t9_app_system_prompt_updates',
      query: 'Do the system prompt updates for claude.ai and the mobile apps apply to the Claude API?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['platform/system-prompts-release-notes'],
      expectedTerm: 'API',
    },
    {
      id: 'ccdvf_t9_cloud_session_setup',
      query: 'What carries over from my setup to a cloud session that starts from a fresh clone of the repository?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['claude-code/cloud-environments'],
      expectedTerm: 'clone',
    },
    {
      id: 'ccdvf_t9_sdk_default_system_prompt',
      query: 'Which system prompt does the Agent SDK use by default, and how do I select the claude_code preset?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['agent-sdk/modifying-system-prompts'],
      expectedTerm: 'claude_code',
    },
    {
      id: 'ccdvf_t9_headless_output_formats',
      query: 'How do I run claude -p and choose between the text, json and stream-json output formats?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['claude-code/headless'],
      expectedTerm: 'stream-json',
    },
    {
      id: 'ccdvf_t9_settings_precedence',
      query: 'What is the settings precedence between managed, command line, local, project and user settings?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['claude-code/settings'],
      expectedTerm: 'precedence',
    },
    {
      id: 'ccdvf_t9_claude_md_locations',
      query: 'Where do CLAUDE.md files live for the project, the user and the organization, and does Claude Code read AGENTS.md?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['claude-code/memory'],
      expectedTerm: 'CLAUDE.md',
    },
    {
      id: 'ccdvf_t9_project_mcp_servers',
      query: 'How does Claude Code approve project-scoped MCP servers from .mcp.json?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['claude-code/mcp'],
      expectedTerm: '.mcp.json',
    },
    {
      id: 'ccdvf_t9_github_actions_secret',
      query: 'How do I set up Claude Code GitHub Actions with the ANTHROPIC_API_KEY repository secret?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['claude-code/github-actions'],
      expectedTerm: 'ANTHROPIC_API_KEY',
    },
    {
      id: 'ccdvf_t9_allow_rules_untrusted_folder',
      query: 'Do committed permissions.allow rules apply in a folder that was never trusted, and do deny rules still hold?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['claude-code/permissions'],
      expectedTerm: 'permissions.allow',
    },
    {
      id: 'ccdvf_t9_run_claude_from_script',
      query: 'How do best practices suggest that I run Claude from a script with non-interactive mode?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['claude-code/best-practices'],
      expectedTerm: 'script',
    },
    {
      id: 'ccdvf_t9_model_id_snapshot',
      query: 'Is a dateless model ID a fixed snapshot or an alias that moves to a newer version?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['platform/model-ids-and-versions'],
      expectedTerm: 'snapshot',
    },
    {
      id: 'ccdvf_t9_retired_model_requests',
      query: 'What happens to requests when a deprecated model reaches its retirement date?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['platform/model-deprecations'],
      expectedTerm: 'retire',
    },
    {
      id: 'ccdvf_t9_agent_config_versions',
      query: 'Does updating a managed agent create a new version of its system prompt configuration?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['platform/managed-agents-agent-setup'],
      expectedTerm: 'version',
    },
    {
      id: 'ccdvf_t9_session_pins_agent_version',
      query: 'How do I pin a session to a specific agent version instead of the latest?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['platform/managed-agents-sessions'],
      expectedTerm: 'version',
    },
    {
      id: 'ccdvf_t9_plugin_dependency_range',
      query: 'How do I constrain a plugin dependency to a version range in plugin.json?',
      category: 'ccdvf_production',
      expectedDocSlugs: ['claude-code/plugins-dependencies'],
      expectedTerm: 'dependencies',
    },
    // Topic 10: ccdvf-model-and-cost (#250)
    {
      id: 'ccdvf_t10_q01_thinking_types_by_model',
      query: 'Which models return a 400 error for thinking type enabled with budget_tokens or for disabled?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/thinking-configuration'],
      expectedTerm: '400',
    },
    {
      id: 'ccdvf_t10_q02_empty_answer_after_thinking',
      query: 'Why does the response stop before the answer is done when thinking uses all of max_tokens?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/thinking-troubleshooting'],
      expectedTerm: 'max_tokens',
    },
    {
      id: 'ccdvf_t10_q03_effort_levels_default',
      query: 'Which effort levels exist from low to max, and is effort a strict token budget or a signal?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/effort'],
      expectedTerm: 'xhigh',
    },
    {
      id: 'ccdvf_t10_q04_thinking_block_before_answer',
      query: 'What is a thinking block, and how do I return it unchanged with a tool result?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/thinking'],
      expectedTerm: 'thinking',
    },
    {
      id: 'ccdvf_t10_q05_compare_effort_runs',
      query: 'How do thinking_tokens change when I loop over the effort levels with the same question?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/thinking-comparing-effort-levels'],
      expectedTerm: 'thinking_tokens',
    },
    {
      id: 'ccdvf_t10_q06_adaptive_skips_easy',
      query: 'When does adaptive thinking skip the thinking block on an easy request?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/thinking-adaptive'],
      expectedTerm: 'adaptive',
    },
    {
      id: 'ccdvf_t10_q07_thinking_billed_as_output',
      query: 'Does thinking from the current request count toward max_tokens and the context window, and is it billed as output?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/thinking-context-and-caching'],
      expectedTerm: 'output',
    },
    {
      id: 'ccdvf_t10_q08_model_selection_matrix',
      query: 'Which model should I start with, efficiency-first or capability-first?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/choosing-a-model'],
      expectedTerm: 'Haiku',
    },
    {
      id: 'ccdvf_t10_q09_models_comparative_latency',
      query: 'How do the latest models compare on comparative latency, price, context window, and retirement date?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/models-overview'],
      expectedTerm: 'latency',
    },
    {
      id: 'ccdvf_t10_q10_time_to_first_token',
      query: 'What is the difference between baseline latency and time to first token (TTFT)?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/reduce-latency', 'platform/glossary'],
      expectedTerm: 'TTFT',
    },
    {
      id: 'ccdvf_t10_q11_price_per_token_type',
      query: 'What are the prices per MTok for base input, cache writes, cache hits, and output tokens, and the batch discount?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/pricing'],
      expectedTerm: 'cache',
    },
    {
      id: 'ccdvf_t10_q12_cost_by_token_type',
      query: 'How do I group a usage and cost report by model, cost type, and token type?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/usage-cost-analytics-api'],
      expectedTerm: 'token_type',
    },
    {
      id: 'ccdvf_t10_q13_task_budget_advisory',
      query: 'Is a task budget a hard cap or an advisory hint across the full agentic loop?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/task-budgets'],
      expectedTerm: 'advisory',
    },
    {
      id: 'ccdvf_t10_q14_session_dollar_cap',
      query: 'How does a Managed Agents session budget stop at a hard dollar cap with budget_reached?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/managed-agents-budgets'],
      expectedTerm: 'budget_reached',
    },
    {
      id: 'ccdvf_t10_q15_glossary_tokens',
      query: 'How does the glossary define tokens, temperature, and latency?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/glossary'],
      expectedTerm: 'tokens',
    },
    {
      id: 'ccdvf_t10_q16_cache_ttl_choice',
      query: 'When does the 1-hour cache duration pay off compared with the 5-minute cache?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/prompt-caching-overview', 'platform/pricing'],
      expectedTerm: '1-hour',
    },
    {
      id: 'ccdvf_t10_q17_covered_models_retention',
      query: 'Which Covered Models require 30-day data retention instead of zero data retention?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/api-and-data-retention'],
      expectedTerm: '30-day',
    },
    {
      id: 'ccdvf_t10_q18_api_version_sampling',
      query: 'What happens to temperature, top_p, and top_k in API version 2026-10-21?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/api-migration-2026-10-21', 'platform/thinking-configuration'],
      expectedTerm: 'temperature',
    },
    {
      id: 'ccdvf_t10_q19_measure_own_test_set',
      query: 'How do I define measurable success criteria and build an evaluation before I choose a model?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/develop-tests'],
      expectedTerm: 'success criteria',
    },
    {
      id: 'ccdvf_t10_q20_cost_per_task',
      query: 'How do I compare models on cost per task, with failed runs included?',
      category: 'ccdvf_model_and_cost',
      expectedDocSlugs: ['platform/optimizing-for-cost-and-intelligence'],
      expectedTerm: 'cost per task',
    },
    // Topic 11: ccdvf-security (#251)
    {
      id: 'ccdvf_t11_q01_untrusted_tool_result',
      query: 'How do I hand untrusted content such as an inbound email to Claude as a JSON-encoded tool_result?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/mitigate-jailbreaks'],
      expectedTerm: 'tool_result',
    },
    {
      id: 'ccdvf_t11_q02_reader_split_from_actor',
      query: 'Which three designs let a managed agent read untrusted input and still act with powerful tools?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/managed-agents-secure-deployment'],
      expectedTerm: 'untrusted',
    },
    {
      id: 'ccdvf_t11_q03_sandbox_boundaries',
      query: 'What can go wrong when hidden instructions steer a managed agent, and what can the sandbox not stop?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/managed-agents-secure-deployment-risks'],
      expectedTerm: 'sandbox',
    },
    {
      id: 'ccdvf_t11_q04_web_fetch_exfiltration',
      query: 'How do I limit data exfiltration through the web fetch tool with allowed_domains and URL validation?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/web-fetch-tool'],
      expectedTerm: 'allowed_domains',
    },
    {
      id: 'ccdvf_t11_q05_wrap_user_text_in_json',
      query: 'Why wrap user text in JSON when the system prompt of Claude Sonnet 5.6 has confidential information?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/prompting-claude-sonnet-5-6'],
      expectedTerm: 'JSON',
    },
    {
      id: 'ccdvf_t11_q06_screen_output_for_leaks',
      query: 'Should I reduce prompt leak with output screening before leak-resistant prompt engineering?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/reduce-prompt-leak'],
      expectedTerm: 'leak',
    },
    {
      id: 'ccdvf_t11_q07_bash_sandbox_coverage',
      query: 'Which commands does Bash sandboxing cover, and do file tools, hooks and MCP servers run outside the sandbox?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['claude-code/sandboxing'],
      expectedTerm: 'sandbox',
    },
    {
      id: 'ccdvf_t11_q08_isolate_unattended_run',
      query: 'Which sandbox environment isolates an unattended Claude Code session: a dev container or a virtual machine?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['claude-code/sandbox-environments'],
      expectedTerm: 'container',
    },
    {
      id: 'ccdvf_t11_q09_bash_allowlist',
      query: 'Why should the bash tool validate commands with an allowlist rather than a blocklist?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/bash-tool'],
      expectedTerm: 'allowlist',
    },
    {
      id: 'ccdvf_t11_q10_usage_by_key',
      query: 'How do I filter the usage report by api_key_ids and workspace_ids?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/usage-cost-api'],
      expectedTerm: 'api_key_ids',
    },
    {
      id: 'ccdvf_t11_q11_compromised_key',
      query: 'What should I do first if I suspect that my API key has been compromised?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['help-center/compromised-api-key', 'help-center/api-key-best-practices'],
      expectedTerm: 'revok',
    },
    {
      id: 'ccdvf_t11_q12_env_file_and_separate_keys',
      query: 'Why add .env to .gitignore and use separate API keys for development, testing and production?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['help-center/api-key-best-practices'],
      expectedTerm: '.gitignore',
    },
    {
      id: 'ccdvf_t11_q13_browser_app_back_end',
      query: 'Should a browser-based application call the Claude API from its own back end?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/authentication', 'platform/typescript-sdk'],
      expectedTerm: 'back end',
    },
    {
      id: 'ccdvf_t11_q14_disable_or_delete_key',
      query: 'What is the difference between Disable and Delete for a leaked Developer API key?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/api-keys'],
      expectedTerm: 'Disable',
    },
    {
      id: 'ccdvf_t11_q15_admin_key_scope',
      query: 'Can an Admin API key call Claude, or does it only manage an organization?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/admin-api-keys', 'platform/authentication'],
      expectedTerm: 'Admin API key',
    },
    {
      id: 'ccdvf_t11_q16_workspace_isolation',
      query: 'Which resources, such as files, message batches and skills, are isolated in one workspace?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/workspaces'],
      expectedTerm: 'workspace',
    },
    {
      id: 'ccdvf_t11_q17_dangerously_allow_browser',
      query: 'What does dangerouslyAllowBrowser do in the TypeScript SDK, even for an internal tool?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/typescript-sdk'],
      expectedTerm: 'dangerouslyAllowBrowser',
    },
    {
      id: 'ccdvf_t11_q18_full_key_shown_once',
      query: 'How many times does the Console show the full key after I click Create key?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/get-api-key'],
      expectedTerm: 'only once',
    },
    {
      id: 'ccdvf_t11_q19_bash_rule_limits',
      query: 'Is a Bash deny rule such as Bash(rm *) a security boundary around the program?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['claude-code/permissions'],
      expectedTerm: 'security boundary',
    },
    {
      id: 'ccdvf_t11_q20_hook_failure',
      query: 'What happens when a PreToolUse hook fails or times out, and what does onFailure block change?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['claude-code/hooks'],
      expectedTerm: 'onFailure',
    },
    {
      id: 'ccdvf_t11_q21_credential_proxy',
      query: 'How does a proxy outside the agent inject a credential that the agent never sees?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['agent-sdk/secure-deployment'],
      expectedTerm: 'proxy',
    },
    {
      id: 'ccdvf_t11_q22_attack_test_cases',
      query: 'Which success criteria and evaluations test an app with edge cases before launch?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/develop-tests'],
      expectedTerm: 'success criteria',
    },
    {
      id: 'ccdvf_t11_q23_operator_authority',
      query: 'Why must untrusted content stay out of a mid-conversation system message with operator authority?',
      category: 'ccdvf_security',
      expectedDocSlugs: ['platform/mid-conversation-system-messages'],
      expectedTerm: 'operator',
    },
  ],
  testOnly: false,
};

/**
 * Test-only synthetic Exam contract for `('demo-f', '1.0')`.
 * Active strictly when `isTestExamEnvironment()` is true and excluded from `listProductionExamContracts()`.
 */
const DEMO_F_V1_0_CONTRACT: RegisteredExamContract = {
  examCode: 'demo-f',
  guideVersion: '1.0',
  aliases: ['DEMO-F'],
  idPrefix: 'demof-',
  widgetPrefix: 'demof_',
  liveRowId: 90,
  fullName: 'Claude Certified Demo – Foundations',
  shortName: 'Demo – Foundations',
  blueprintLabel: 'DEMO-F v1.0',
  homeDescription: 'Build and test apps in the sample course. Starts from zero.',
  courseSummary: 'Interactive preparation course for Claude Certified Demo – Foundations.',
  prerequisiteExamCode: null,
  guestLessonId: 'topic-1-1-lesson-1',
  guide: {
    version: '1.0',
    url: DEMO_F_EXAM_GUIDE_PDF_URL,
    docSlug: 'exam-guide/demo-f-v1.0',
    checkedDate: '2026-01-01',
  },
  examDomains: [
    {
      domainId: 'demof-d1',
      code: 'D1',
      title: 'Demo Foundations Core Requests',
      weightPercent: 14,
      plainLabel: 'Sending your first structured requests',
      shortLabel: 'Requests',
      plainLine: 'Sending your first structured requests',
      displayOrder: 1,
      plannedTopicCount: 1,
    },
    {
      domainId: 'demof-d2',
      code: 'D2',
      title: 'Demo Prompt Clarity & Framing',
      weightPercent: 12,
      plainLabel: 'Writing instructions Claude follows cleanly',
      shortLabel: 'Prompts',
      plainLine: 'Writing instructions Claude follows cleanly',
      displayOrder: 2,
      plannedTopicCount: 1,
    },
    {
      domainId: 'demof-d3',
      code: 'D3',
      title: 'Demo Tool Definitions & Results',
      weightPercent: 14,
      plainLabel: 'Defining safe tools and handling replies',
      shortLabel: 'Tools',
      plainLine: 'Defining safe tools and handling replies',
      displayOrder: 3,
      plannedTopicCount: 1,
    },
    {
      domainId: 'demof-d4',
      code: 'D4',
      title: 'Demo Structured Output Schemas',
      weightPercent: 12,
      plainLabel: 'Getting reliable JSON back every time',
      shortLabel: 'Schemas',
      plainLine: 'Getting reliable JSON back every time',
      displayOrder: 4,
      plannedTopicCount: 1,
    },
    {
      domainId: 'demof-d5',
      code: 'D5',
      title: 'Demo Streaming & Interactive Loops',
      weightPercent: 12,
      plainLabel: 'Handling incremental replies and events',
      shortLabel: 'Streams',
      plainLine: 'Handling incremental replies and events',
      displayOrder: 5,
      plannedTopicCount: 1,
    },
    {
      domainId: 'demof-d6',
      code: 'D6',
      title: 'Demo Context Sizing & Caching',
      weightPercent: 12,
      plainLabel: 'Keeping long conversations fast and lean',
      shortLabel: 'Context',
      plainLine: 'Keeping long conversations fast and lean',
      displayOrder: 6,
      plannedTopicCount: 1,
    },
    {
      domainId: 'demof-d7',
      code: 'D7',
      title: 'Demo Evaluation & Error Recovery',
      weightPercent: 12,
      plainLabel: 'Checking outputs and handling edge cases',
      shortLabel: 'Evals',
      plainLine: 'Checking outputs and handling edge cases',
      displayOrder: 7,
      plannedTopicCount: 1,
    },
    {
      domainId: 'demof-d8',
      code: 'D8',
      title: 'Demo Deployment & Guardrails',
      weightPercent: 12,
      plainLabel: 'Running safely in production apps',
      shortLabel: 'Deploy',
      plainLine: 'Running safely in production apps',
      displayOrder: 8,
      plannedTopicCount: 1,
    },
  ],
  taskStatements: [
    {
      taskStatementId: 'demof-ts-1',
      domainId: 'demof-d1',
      title: 'Construct valid Messages API requests with system instructions and content blocks',
      learner_label: 'Building well-formed requests with system instructions and message blocks',
      displayOrder: 1,
    },
    {
      taskStatementId: 'demof-ts-2',
      domainId: 'demof-d2',
      title: 'Separate instructions from untrusted user input using clear delimiters',
      learner_label: 'Keeping instructions separate from user-supplied text',
      displayOrder: 2,
    },
    {
      taskStatementId: 'demof-ts-3',
      domainId: 'demof-d3',
      title: 'Define unambiguous tool schemas and return structured tool errors',
      learner_label: 'Writing clear tool definitions and helpful error replies',
      displayOrder: 3,
    },
    {
      taskStatementId: 'demof-ts-4',
      domainId: 'demof-d4',
      title: 'Constrain model output to strict JSON schemas with explicit nullable fields',
      learner_label: 'Locking responses to a JSON schema without invented values',
      displayOrder: 4,
    },
    {
      taskStatementId: 'demof-ts-5',
      domainId: 'demof-d5',
      title: 'Consume streaming events safely and assemble final assistant turns',
      learner_label: 'Reading streamed reply events cleanly from start to finish',
      displayOrder: 5,
    },
    {
      taskStatementId: 'demof-ts-6',
      domainId: 'demof-d6',
      title: 'Order stable prompt prefixes ahead of per-turn dynamic content',
      learner_label: 'Placing stable context first so repeated prefixes stay reusable',
      displayOrder: 6,
    },
    {
      taskStatementId: 'demof-ts-7',
      domainId: 'demof-d7',
      title: 'Validate extracted fields deterministically and handle retryable failures',
      learner_label: 'Checking extracted fields in code and retrying only recoverable errors',
      displayOrder: 7,
    },
    {
      taskStatementId: 'demof-ts-8',
      domainId: 'demof-d8',
      title: 'Enforce policy guardrails outside prompt text with predictable fallbacks',
      learner_label: 'Enforcing safety and business rules in application code',
      displayOrder: 8,
    },
  ],
  inventory: {
    examDomains: 8,
    taskStatements: 8,
    topics: 8,
    lessons: 8,
    topicTests: 8,
    topicTestItems: 48,
    requiredMidEndSplitTopicIds: [],
  },
  mockShape: {
    mockExams: 2,
    questionsPerMock: 70,
    scoredQuestionsPerMock: 60,
    timeLimitMinutes: 120,
    passMark: 720,
    maxScaledScore: 1000,
    scenariosEnabled: false,
    scenariosPerMock: null,
    itemsPerScenario: null,
    totalMockItems: 140,
    domainSplit: {
      'demof-d1': 10,
      'demof-d2': 9,
      'demof-d3': 10,
      'demof-d4': 9,
      'demof-d5': 8,
      'demof-d6': 8,
      'demof-d7': 8,
      'demof-d8': 8,
    },
    allowsMultipleResponse: true,
    requiredTaskStatementsPerMock: [],
  },
  plannedMocks: [],
  coldBaselineFormIds: [],
  feeUsd: 125,
  verifiedLanguages: [],
  unscoredQuestions: 10,
  overviewExclusions: [],
  cognitiveMix: {
    foundational: 0.2,
    applied: 0.5,
    architectural: 0.3,
  },
  minGradedItemsPerTaskStatement: 4,
  guessingCap: {
    kind: 'rate_based',
    singleAnswerFormMaxRate: 0.3,
    singleAnswerFormRounding: 'ceil',
    singleAnswerBankMaxRate: 0.3,
    multipleResponseCap: {
      averageLuckMultiplier: 1.2,
      rounding: 'ceil',
    },
  },
  offLimitsPolicy: {
    requireNonEmptySyllabusOutOfScopeRules: false,
    showsNotOnExamSection: false,
    contentScannerPatterns: [],
    excludedUrlSubtreeRules: [],
    aboutExamExclusions: [],
  },
  allowedDocSlugs: DEMO_F_CORPUS_MANIFEST.map((entry) => entry.docSlug),
  corpusManifest: DEMO_F_CORPUS_MANIFEST,
  examWordPatterns: [],
  sampleFingerprintCount: 3,
  goldenRetrievalQueries: [
    {
      id: 'demof_q01_messages_request',
      query: 'How should Messages API requests structure system instructions and content blocks?',
      category: 'demof_core_requests',
      examDomain: 'demof-d1',
      taskStatements: ['demof-ts-1'],
      expectedDocSlugs: ['exam-guide/demo-f-v1.0'],
      expectedTerm: 'content',
    },
    {
      id: 'demof_q02_tool_errors',
      query: 'How should tool schemas and structured tool errors be defined?',
      category: 'demof_tools',
      examDomain: 'demof-d3',
      taskStatements: ['demof-ts-3'],
      expectedDocSlugs: ['platform/how-tool-use-works', 'exam-guide/demo-f-v1.0'],
      expectedTerm: 'tool',
    },
  ],
  testOnly: true,
};

function contractKey(examCode: ExamCode, guideVersion: string): string {
  return `${examCode}::${guideVersion}`;
}

function assertContractManifestReconciled(contract: RegisteredExamContract): void {
  if (
    typeof contract.homeDescription !== 'string' ||
    contract.homeDescription.trim().length === 0 ||
    /[\r\n]/.test(contract.homeDescription)
  ) {
    throw new Error(
      `Exam contract (${contract.examCode}, ${contract.guideVersion}) must define a non-empty single-line homeDescription`
    );
  }
  const manifestSlugs = contract.corpusManifest.map((entry) => entry.docSlug);
  if (
    manifestSlugs.length !== contract.allowedDocSlugs.length ||
    manifestSlugs.some((slug, idx) => slug !== contract.allowedDocSlugs[idx])
  ) {
    throw new Error(
      `Exam contract (${contract.examCode}, ${contract.guideVersion}) corpusManifest slugs do not match allowedDocSlugs`
    );
  }
  const uniqueSlugs = new Set(manifestSlugs);
  if (uniqueSlugs.size !== manifestSlugs.length) {
    throw new Error(
      `Exam contract (${contract.examCode}, ${contract.guideVersion}) corpusManifest contains duplicate docSlugs`
    );
  }
}

interface ContractRegistryState {
  readonly ccarF: RegisteredExamContract;
  readonly ccdvF: RegisteredExamContract;
  readonly ccarP: RegisteredExamContract;
  readonly ccdvP: RegisteredExamContract;
  readonly demoF: RegisteredExamContract;
  readonly productionContracts: readonly RegisteredExamContract[];
  readonly allContracts: readonly RegisteredExamContract[];
  readonly byKey: ReadonlyMap<string, RegisteredExamContract>;
}

let cachedContractState: ContractRegistryState | null = null;

/**
 * Lazily initializes and memoizes registered Exam contracts so binding `('ccar-f', '1.2')`
 * verbatim to `CURATED_CORPUS_MANIFEST` never hits ESM circular-import TDZ when
 * `corpus-manifest.ts` or `exam-url-policy.ts` is imported first.
 */
function getContractState(): ContractRegistryState {
  if (cachedContractState) {
    return cachedContractState;
  }
  const ccarF: RegisteredExamContract = {
    ...CCAR_F_V1_2_CONTRACT_BASE,
    corpusManifest: CURATED_CORPUS_MANIFEST,
  };
  const ccdvF: RegisteredExamContract = CCDV_F_V1_1_CONTRACT;
  // Developer – Foundations first: its entry for prompt caching covers the whole page.
  const foundationsPages = [...ccdvF.corpusManifest, ...ccarF.corpusManifest];
  const ccarP: RegisteredExamContract = buildCcarPContract(foundationsPages);
  const ccdvP: RegisteredExamContract = buildCcdvPContract(foundationsPages);
  const demoF: RegisteredExamContract = DEMO_F_V1_0_CONTRACT;
  const productionContracts: readonly RegisteredExamContract[] = [ccarF, ccdvF, ccarP, ccdvP];
  const allContracts: readonly RegisteredExamContract[] = [...productionContracts, demoF];
  for (const contract of allContracts) {
    assertContractManifestReconciled(contract);
  }
  const byKey: ReadonlyMap<string, RegisteredExamContract> = new Map(
    allContracts.map((contract) => [
      contractKey(contract.examCode, contract.guideVersion),
      contract,
    ])
  );
  cachedContractState = {
    ccarF,
    ccdvF,
    ccarP,
    ccdvP,
    demoF,
    productionContracts,
    allContracts,
    byKey,
  };
  return cachedContractState;
}

/**
 * Looks up the immutable server-only contract for `(examCode, guideVersion)`.
 *
 * - Normalizes `examCode` via `normalizeExamCode` (accepts canonical codes and aliases;
 *   rejects unknown codes and `demo-f` whenever `isTestExamEnvironment()` is false).
 * - Throws `UnknownExamContractError` if no contract is registered for `(examCode, guideVersion)`
 *   (e.g., another guide version of a registered exam).
 */
export function getExamContract(examCode: string, guideVersion: string): RegisteredExamContract {
  const normalizedCode = normalizeExamCode(examCode);
  if (typeof guideVersion !== 'string' || guideVersion.trim().length === 0) {
    throw new UnknownExamContractError(normalizedCode, String(guideVersion));
  }
  const normalizedVersion = guideVersion.trim();
  const contract = getContractState().byKey.get(contractKey(normalizedCode, normalizedVersion));
  if (!contract) {
    throw new UnknownExamContractError(normalizedCode, normalizedVersion);
  }
  if (contract.testOnly && !isTestExamEnvironment()) {
    throw new UnknownExamContractError(normalizedCode, normalizedVersion);
  }
  return contract;
}

/**
 * Returns true iff a contract is registered for `(examCode, guideVersion)` in the active environment.
 */
export function hasExamContract(examCode: string, guideVersion: string): boolean {
  try {
    getExamContract(examCode, guideVersion);
    return true;
  } catch {
    return false;
  }
}

/**
 * Lists all production Exam contracts, ALWAYS excluding test-only `demo-f`
 * (even when `NODE_ENV === 'test'`) so doc generation and Vitest match identically.
 */
export function listProductionExamContracts(): readonly RegisteredExamContract[] {
  return getContractState().productionContracts;
}

/**
 * Lists all Exam contracts active in the current environment (includes `demo-f` only under
 * `isTestExamEnvironment()`, matching `getExamContract`).
 */
export function listRegisteredExamContracts(): readonly RegisteredExamContract[] {
  const state = getContractState();
  return isTestExamEnvironment() ? state.allContracts : state.productionContracts;
}

/**
 * The guide version of the contract an exam is registered with, for callers that only know the exam
 * code. Reads the registered contract, so a newly registered exam needs no other list changed.
 * `undefined` when no contract is registered (including `demo-f` outside test environments).
 */
export function defaultGuideVersionForExam(examCode: ExamCode): string | undefined {
  return listRegisteredExamContracts().find((c) => c.examCode === examCode)?.guideVersion;
}

/**
 * Returns the set of every registered exam's guide `docSlug` (plus any test-injected override
 * contract's guide `docSlug`), used by `selectStepSources` and Gate 3 so no exam's guide counts
 * as a "docs" passage or leaks into another exam's Step sources (#207).
 */
export function listRegisteredGuideDocSlugs(
  extraContract?: ExamContract | null
): ReadonlySet<string> {
  const state = getContractState();
  const slugs = new Set<string>([state.ccarF.guide.docSlug]);
  for (const contract of listRegisteredExamContracts()) {
    slugs.add(contract.guide.docSlug);
  }
  if (extraContract?.guide.docSlug) {
    slugs.add(extraContract.guide.docSlug);
  }
  return slugs;
}

/**
 * Resolves a Home exam's guide `(docSlug, url)` from #204 contracts (defaulting to
 * `CCAR_F_V1_2_CONTRACT` for `ccar-f`) so copy-publishing and `loadLessonFacts` strip Home-guide
 * citations, pins, and fact `sources`/`official_url` cleanly (#207).
 */
export function resolveHomeGuideMetadata(
  homeExamCode: ExamCode,
  homeGuideVersion?: string | null,
  extraContract?: ExamContract | null
): { docSlug: string; url: string | null } {
  const trimmedVersion = homeGuideVersion?.trim() || undefined;
  if (
    extraContract &&
    extraContract.examCode === homeExamCode &&
    (!trimmedVersion || extraContract.guideVersion === trimmedVersion)
  ) {
    return { docSlug: extraContract.guide.docSlug, url: extraContract.guide.url };
  }
  if (trimmedVersion && hasExamContract(homeExamCode, trimmedVersion)) {
    const c = getExamContract(homeExamCode, trimmedVersion);
    return { docSlug: c.guide.docSlug, url: c.guide.url };
  }
  if (homeExamCode === 'ccar-f') {
    const ccarF = getContractState().ccarF;
    return {
      docSlug: ccarF.guide.docSlug,
      url: ccarF.guide.url,
    };
  }
  const match = listRegisteredExamContracts().find((c) => c.examCode === homeExamCode);
  if (match) {
    return { docSlug: match.guide.docSlug, url: match.guide.url };
  }
  return {
    docSlug: trimmedVersion
      ? `exam-guide/${homeExamCode}-v${trimmedVersion}`
      : `exam-guide/${homeExamCode}`,
    url: null,
  };
}

/**
 * Returns the canonical Architect Foundations (`ccar-f`, `1.2`) Exam contract.
 */
export function getDefaultCcarFContract(): RegisteredExamContract {
  return getContractState().ccarF;
}

/**
 * Builds an explicit `taskStatementId -> domainId` lookup map from an Exam contract.
 */
export function buildTaskStatementDomainMap(contract: ExamContract): ReadonlyMap<string, string> {
  return new Map(
    contract.taskStatements.map((ts) => [ts.taskStatementId, ts.domainId] as const)
  );
}
