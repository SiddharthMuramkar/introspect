import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client, Pool } from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import type { ExamContract } from '@/lib/content/exam-contracts';
import {
  computeItemContentSha256,
  computeLessonBundleSha256,
} from '@/lib/content/hash';
import {
  computeScenarioContentSha256,
  loadContentRelease,
} from '@/lib/content/loader';
import { assertNoSecretFields } from '@/lib/content/projections';
import {
  createSampleFingerprint,
  getDefaultSampleFingerprintRelPaths,
  type SampleQuestionFingerprint,
} from '@/lib/content/qa/fingerprints';
import {
  checkStepSources,
  loadPersistedReleaseForGates,
  ReleaseGateError,
} from '@/lib/content/qa/release-gates';
import { validateContentRelease } from '@/lib/content/qa/validator';
import {
  activateRelease,
  getReleaseStatus,
  hideCourse,
  openCourse,
  publishRelease,
  ReleaseConflictError,
  resolveDefaultPublicDirForExam,
  rollbackRelease,
  runContentCliDetailed,
  setPreviewAccess,
} from '@/lib/content/release-cli';
import {
  DISTRACTOR_FLAW_TYPES,
  ReleaseManifestSchema,
  type ApprovalsLedgerDocument,
  type ContentApprovalDocument,
  type LessonDocument,
  type MockExamItemDocument,
  type MockScenarioDocument,
  type SourceRefInput,
  type SyllabusDocument,
  type TopicTestDocument,
  type TopicTestItemDocument,
  type WidgetAssetDocument,
} from '@/lib/content/schemas';
import type { SelectedStepSources } from '@/lib/content/step-sources';
import { runMigrations } from '@/lib/db/migrate';
import { computeChunkSha256 } from '@/lib/lesson/citations';
import {
  CCDV_F_EXAM_GUIDE_PDF_URL,
  DEMO_F_EXAM_GUIDE_PDF_URL,
} from '@/lib/lesson/official-urls';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import type { GoldenRetrievalQuery } from '@/lib/pinecone/golden-queries';
import {
  createInMemoryPineconeAdapter,
  type PineconeTestAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase } from '../helpers/pg-test-db';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const REAL_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const DEMO_F_FIXTURE_DIR = path.resolve(process.cwd(), 'tests/fixtures/demo-f');

const DEMO_F_GUIDE_DOC_SLUG = 'exam-guide/demo-f-v1.0';
const DEMO_F_DOCS_SLUG_1 = 'platform/how-tool-use-works';
const DEMO_F_DOCS_SLUG_2 = 'platform/handling-stop-reasons';

const DEMO_F_PRIVATE_SECRET_SENTINEL = 'PRIVATE_DEMOF_SECRET_STEM_TOKEN_ZXQ9471';

function makeOpaqueOptionId(seed: string): string {
  const alphabet = 'bcdfghjkmnpqrstvwxyz23456789';
  const digest = crypto.createHash('sha256').update(seed).digest();
  let token = '';
  for (let i = 0; i < 8; i++) {
    token += alphabet[digest[i] % alphabet.length];
  }
  return `opt_${token}`;
}

/**
 * Small Scenario-enabled test-only `demo-f` ExamContract override for #205
 * (real `DEMO_F_V1_0_CONTRACT` uses flat Mock Exams, which land in #213).
 */
function createScenarioEnabledDemoFContract(): ExamContract {
  return {
    examCode: 'demo-f',
    guideVersion: '1.0',
    aliases: ['DEMO-F', 'demo-f-v1.0'],
    idPrefix: 'demof-',
    widgetPrefix: 'demof_',
    liveRowId: 90,
    fullName: 'Claude Certified Demo – Foundations',
    shortName: 'Demo – Foundations',
    blueprintLabel: 'DEMO-F v1.0',
    prerequisiteExamCode: null,
    guestLessonId: 'demof-lesson-1',
    guide: {
      version: '1.0',
      url: DEMO_F_EXAM_GUIDE_PDF_URL,
      docSlug: DEMO_F_GUIDE_DOC_SLUG,
      checkedDate: '2026-12-27',
    },
    examDomains: [
      {
        domainId: 'demof-d1',
        title: 'Messages API & Tool Contracts',
        weightPercent: 50,
        plainLabel: 'Building clean Messages API calls and tool contracts',
        displayOrder: 1,
      },
      {
        domainId: 'demof-d2',
        title: 'Structured Outputs & Validation',
        weightPercent: 50,
        plainLabel: 'Validating structured responses in code',
        displayOrder: 2,
      },
    ],
    taskStatements: [
      {
        taskStatementId: 'demof-ts-1',
        domainId: 'demof-d1',
        title: 'Build valid Messages API requests with system instructions and max_tokens',
        learner_label: 'Building well-formed requests with system rules and token caps',
        displayOrder: 1,
      },
      {
        taskStatementId: 'demof-ts-2',
        domainId: 'demof-d1',
        title: 'Define unambiguous tool input schemas and return structured is_error replies',
        learner_label: 'Writing clear tool definitions and helpful error replies',
        displayOrder: 2,
      },
      {
        taskStatementId: 'demof-ts-3',
        domainId: 'demof-d2',
        title: 'Constrain model outputs to strict JSON schemas with nullable fields',
        learner_label: 'Locking responses to a JSON schema without invented values',
        displayOrder: 3,
      },
      {
        taskStatementId: 'demof-ts-4',
        domainId: 'demof-d2',
        title: 'Validate extracted fields in application code and handle retries cleanly',
        learner_label: 'Checking extracted fields in code and retrying only transient failures',
        displayOrder: 4,
      },
    ],
    inventory: {
      examDomains: 2,
      taskStatements: 4,
      topics: 2,
      lessons: 2,
      topicTests: 2,
      topicTestItems: 8,
      requiredMidEndSplitTopicIds: [],
    },
    mockShape: {
      mockExams: 1,
      questionsPerMock: 8,
      scoredQuestionsPerMock: 8,
      timeLimitMinutes: 120,
      passMark: 700,
      maxScaledScore: 1000,
      scenariosEnabled: true,
      scenariosPerMock: 1,
      itemsPerScenario: 8,
      totalMockItems: 8,
      domainSplit: {
        'demof-d1': 4,
        'demof-d2': 4,
      },
      allowsMultipleResponse: false,
      requiredTaskStatementsPerMock: ['demof-ts-1', 'demof-ts-4'],
    },
    feeUsd: 125,
    cognitiveMix: {
      foundational: 0.25,
      applied: 0.5,
      architectural: 0.25,
    },
    minGradedItemsPerTaskStatement: 2,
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
    allowedDocSlugs: [DEMO_F_GUIDE_DOC_SLUG, DEMO_F_DOCS_SLUG_1, DEMO_F_DOCS_SLUG_2],
    corpusManifest: [
      {
        docSlug: DEMO_F_GUIDE_DOC_SLUG,
        docTitle: 'DEMO-F v1.0 Exam Guide',
        sourceUrl: DEMO_F_EXAM_GUIDE_PDF_URL,
        canonicalUrl: DEMO_F_EXAM_GUIDE_PDF_URL,
        sourcePortal: 'exam_guide',
        examDomains: ['demof-d1', 'demof-d2'],
        taskStatements: ['demof-ts-1', 'demof-ts-2', 'demof-ts-3', 'demof-ts-4'],
        productArea: 'exam-guide',
        scopeStatus: 'core',
        kind: 'exam_guide_pdf',
      },
      {
        docSlug: DEMO_F_DOCS_SLUG_1,
        docTitle: 'Claude API — How Tool Use Works',
        sourceUrl:
          'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works.md',
        canonicalUrl:
          'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works',
        sourcePortal: 'platform_docs',
        examDomains: ['demof-d1'],
        taskStatements: ['demof-ts-1', 'demof-ts-2'],
        productArea: 'anthropic-api',
        scopeStatus: 'core',
        kind: 'markdown',
      },
      {
        docSlug: DEMO_F_DOCS_SLUG_2,
        docTitle: 'Claude API — Handling Stop Reasons',
        sourceUrl:
          'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons.md',
        canonicalUrl:
          'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
        sourcePortal: 'platform_docs',
        examDomains: ['demof-d2'],
        taskStatements: ['demof-ts-3', 'demof-ts-4'],
        productArea: 'anthropic-api',
        scopeStatus: 'core',
        kind: 'markdown',
      },
    ],
    sampleFingerprintCount: 3,
    goldenRetrievalQueries: [
      {
        id: 'demof_q01_tools',
        query: 'How should tool input schemas and structured tool errors be defined?',
        category: 'tool_use',
        examDomain: 'demof-d1',
        taskStatements: ['demof-ts-2'],
        expectedDocSlugs: [DEMO_F_DOCS_SLUG_1],
        expectedTerm: 'tool',
      },
      {
        id: 'demof_q02_json_schema',
        query: 'How do strict JSON schema structured outputs handle nullable fields?',
        category: 'structured_outputs',
        examDomain: 'demof-d2',
        taskStatements: ['demof-ts-3'],
        expectedDocSlugs: [DEMO_F_DOCS_SLUG_2],
        expectedTerm: 'schema',
      },
    ],
    testOnly: true,
  };
}

function buildDemoFGoldenQueries(): GoldenRetrievalQuery[] {
  return [
    {
      id: 'demof_q01_tools',
      query: 'How should tool input schemas and structured tool errors be defined?',
      category: 'd2_tools_and_mcp',
      examDomain: 'd2',
      productArea: 'anthropic-api',
      expectedDocSlugs: [DEMO_F_DOCS_SLUG_1],
      expectedTerm: 'tool',
      taskStatements: ['2.1'],
    },
    {
      id: 'demof_q02_json_schema',
      query: 'How do strict JSON schema structured outputs handle nullable fields?',
      category: 'd4_prompts_and_batch',
      examDomain: 'd4',
      productArea: 'anthropic-api',
      expectedDocSlugs: [DEMO_F_DOCS_SLUG_2],
      expectedTerm: 'schema',
      taskStatements: ['4.3'],
    },
  ];
}

function buildDemoFPineconeAdapter(namespace: string): {
  chunks: RetrievedChunk[];
  adapter: PineconeTestAdapter;
} {
  const chunks: RetrievedChunk[] = [
    {
      id: 'demof_chunk_guide_1',
      score: 0.99,
      docSlug: DEMO_F_GUIDE_DOC_SLUG,
      sectionKey: `${DEMO_F_GUIDE_DOC_SLUG}#overview`,
      headingPath: 'DEMO-F v1.0 Exam Guide > Domain 1 & 2 Objectives',
      docTitle: 'DEMO-F v1.0 Exam Guide',
      citationUrl: `${DEMO_F_EXAM_GUIDE_PDF_URL}#page=1`,
      chunkText:
        'DEMO-F v1.0 Exam Guide objectives covering Messages API requests, tool definitions, structured JSON schema outputs, and validation.',
      chunkIndex: 0,
      chunkCount: 1,
      sourcePortal: 'platform.claude.com',
      examDomains: ['demof-d1', 'demof-d2'],
      taskStatements: ['demof-ts-1', 'demof-ts-2', 'demof-ts-3', 'demof-ts-4'],
      symbols: [],
      docVersion: '2026-12-27',
      productArea: 'exam-guide',
      scopeStatus: 'official',
    },
    {
      id: 'demof_chunk_tools_1',
      score: 0.98,
      docSlug: DEMO_F_DOCS_SLUG_1,
      sectionKey: `${DEMO_F_DOCS_SLUG_1}#tool-definitions`,
      headingPath: 'Tool Use > How Tool Use Works > Tool Definitions',
      docTitle: 'Claude API — How Tool Use Works',
      citationUrl:
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works#tool-definitions',
      chunkText:
        'Define clear tool input schemas with explicit required properties and return structured is_error tool result payloads when tool execution fails.',
      chunkIndex: 0,
      chunkCount: 1,
      sourcePortal: 'platform.claude.com',
      examDomains: ['demof-d1'],
      taskStatements: ['demof-ts-1', 'demof-ts-2'],
      symbols: ['is_error'],
      docVersion: '2026-12-27',
      productArea: 'anthropic-api',
      scopeStatus: 'official',
    },
    {
      id: 'demof_chunk_structured_1',
      score: 0.97,
      docSlug: DEMO_F_DOCS_SLUG_2,
      sectionKey: `${DEMO_F_DOCS_SLUG_2}#json-schema`,
      headingPath: 'Structured Outputs > JSON Schema',
      docTitle: 'Claude API — Handling Stop Reasons',
      citationUrl:
        'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#json-schema',
      chunkText:
        'Constrain responses with strict JSON schema structured outputs and explicit nullable fields so extraction never invents missing schema values.',
      chunkIndex: 0,
      chunkCount: 1,
      sourcePortal: 'platform.claude.com',
      examDomains: ['demof-d2'],
      taskStatements: ['demof-ts-3', 'demof-ts-4'],
      symbols: ['json_schema'],
      docVersion: '2026-12-27',
      productArea: 'anthropic-api',
      scopeStatus: 'official',
    },
  ];

  return {
    chunks,
    adapter: createInMemoryPineconeAdapter(chunks, { namespace }),
  };
}

function buildDemoFStepSources(
  lessons: ReadonlyArray<LessonDocument>,
  guideDocSlug = DEMO_F_GUIDE_DOC_SLUG
): SelectedStepSources[] {
  const out: SelectedStepSources[] = [];
  const docsText =
    'Official Claude API reference passage covering Messages API tool schemas and strict JSON schema validation.';
  const guideText =
    'DEMO-F v1.0 Exam Guide objective overview for Messages API requests, tools, and structured outputs.';
  for (const lesson of lessons) {
    for (const beat of lesson.teaching_beats) {
      out.push({
        lessonId: lesson.lesson_id,
        beatId: beat.beat_id,
        sources: [
          {
            rank: 1,
            origin: 'docs',
            sectionKey: `${DEMO_F_DOCS_SLUG_1}#tool-definitions`,
            docSlug: DEMO_F_DOCS_SLUG_1,
            docTitle: 'Claude API — How Tool Use Works',
            headingPath: 'Tool Use > Tool Definitions',
            citationUrl:
              'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works#tool-definitions',
            scopeStatus: 'official',
            corpusVersion: '2026-12-27',
            closestChunkId: 'demof_chunk_tools_1',
            parts: [
              {
                chunkId: 'demof_chunk_tools_1',
                chunkIndex: 0,
                contentSha256: computeChunkSha256(docsText),
                citationUrl:
                  'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works#tool-definitions',
                text: docsText,
              },
            ],
          },
          {
            rank: 2,
            origin: 'exam_guide',
            sectionKey: `${guideDocSlug}#overview`,
            docSlug: guideDocSlug,
            docTitle: 'DEMO-F v1.0 Exam Guide',
            headingPath: 'DEMO-F v1.0 Exam Guide > Objectives',
            citationUrl: `${DEMO_F_EXAM_GUIDE_PDF_URL}#page=1`,
            scopeStatus: 'official',
            corpusVersion: '2026-12-27',
            closestChunkId: 'demof_chunk_guide_1',
            parts: [
              {
                chunkId: 'demof_chunk_guide_1',
                chunkIndex: 0,
                contentSha256: computeChunkSha256(guideText),
                citationUrl: `${DEMO_F_EXAM_GUIDE_PDF_URL}#page=1`,
                text: guideText,
              },
            ],
          },
        ],
      });
    }
  }
  return out;
}

function buildDemoFSampleFingerprints(count = 3): SampleQuestionFingerprint[] {
  return Array.from({ length: count }, (_, idx) =>
    createSampleFingerprint(
      `demof_sample_${String(idx + 1).padStart(2, '0')}`,
      `Synthetic DEMO-F v1.0 exam guide sample placeholder number ${idx + 1} with distinct anchor token demof_fp_anchor_${idx + 501} for release gating.`
    )
  );
}

interface DemoFFixtureBundle {
  rootDir: string;
  publicDir: string;
  privateDir: string;
  fingerprintsFile: string;
  sampleFingerprints: SampleQuestionFingerprint[];
  lessons: LessonDocument[];
  stepSources: SelectedStepSources[];
  goldenQueries: GoldenRetrievalQuery[];
  pineconeAdapter: PineconeTestAdapter;
  contract: ExamContract;
  cleanup: () => Promise<void>;
}

const DEMO_F_CONTEXTS = [
  'invoice routing pipeline',
  'shipment dispatch service',
  'claims intake processor',
  'inventory sync coordinator',
  'order telemetry verifier',
  'contract extraction worker',
  'catalog metadata normalizer',
  'support ticket classifier',
  'payment ledger auditor',
  'fleet alert aggregator',
  'warehouse scanner proxy',
  'compliance log inspector',
  'customer onboarding broker',
  'sensor drift monitor',
  'vendor quote validator',
  'dispatch queue handler',
];

function buildBalancedDemoFItem(params: {
  itemId: string;
  slotId?: string | null;
  primaryTs: string;
  index: number;
  lessonId: string;
  beatId: string;
  sourceRef: SourceRefInput;
  includeSecretSentinel?: boolean;
}): TopicTestItemDocument | MockExamItemDocument {
  const ctx = DEMO_F_CONTEXTS[params.index % DEMO_F_CONTEXTS.length];
  const opt0 = makeOpaqueOptionId(`${params.itemId}:0`);
  const opt1 = makeOpaqueOptionId(`${params.itemId}:1`);
  const opt2 = makeOpaqueOptionId(`${params.itemId}:2`);
  const opt3 = makeOpaqueOptionId(`${params.itemId}:3`);
  const codeTag = `demof_svc_${params.index}_${params.primaryTs.replace(/-/g, '_')}`;

  const lenTiers = [
    'with checked payload.',
    'with checked payload in handler.',
    'with checked payload in runtime handler.',
    'with checked payload in runtime policy handler.',
  ];
  const punctTiers = [
    ' keeping clean state across normal execution',
    ', keeping clean state across fresh execution',
    ', keeping clean state; auditing normal steps',
    ', keeping clean state; logs (policy checked)',
  ];
  const lenShift = params.index % 4;
  const punctShift = (params.index + 1) % 4;

  const rawOptions = [
    {
      option_id: opt0,
      text_markdown: `Apply strict API schema check for ${codeTag} on ${params.primaryTs} ${lenTiers[(0 + lenShift) % 4]}${punctTiers[(0 + punctShift) % 4]}`,
      distractor_flaw_type: null as (typeof DISTRACTOR_FLAW_TYPES)[number] | null,
    },
    {
      option_id: opt1,
      text_markdown: `Add repeated prose reminder for   ${codeTag} on ${params.primaryTs} ${lenTiers[(1 + lenShift) % 4]}${punctTiers[(1 + punctShift) % 4]}`.replace('   ', ' '),
      distractor_flaw_type: DISTRACTOR_FLAW_TYPES[params.index % DISTRACTOR_FLAW_TYPES.length] as
        | (typeof DISTRACTOR_FLAW_TYPES)[number]
        | null,
    },
    {
      option_id: opt2,
      text_markdown: `Set an invented header toggle for ${codeTag} on ${params.primaryTs} ${lenTiers[(2 + lenShift) % 4]}${punctTiers[(2 + punctShift) % 4]}`,
      distractor_flaw_type: DISTRACTOR_FLAW_TYPES[
        (params.index + 1) % DISTRACTOR_FLAW_TYPES.length
      ] as (typeof DISTRACTOR_FLAW_TYPES)[number] | null,
    },
    {
      option_id: opt3,
      text_markdown: `Defer schema checks post-run for  ${codeTag} on ${params.primaryTs} ${lenTiers[(3 + lenShift) % 4]}${punctTiers[(3 + punctShift) % 4]}`.replace('  ', ' '),
      distractor_flaw_type: DISTRACTOR_FLAW_TYPES[
        (params.index + 2) % DISTRACTOR_FLAW_TYPES.length
      ] as (typeof DISTRACTOR_FLAW_TYPES)[number] | null,
    },
  ];
  const posShift = params.index % 4;
  const rotatedOptions = [
    rawOptions[(0 + posShift) % 4],
    rawOptions[(1 + posShift) % 4],
    rawOptions[(2 + posShift) % 4],
    rawOptions[(3 + posShift) % 4],
  ];

  const secretSuffix = params.includeSecretSentinel
    ? ` (${DEMO_F_PRIVATE_SECRET_SENTINEL})`
    : '';

  const base = {
    item_id: params.itemId,
    content_version: 1,
    primary_task_statement_id: params.primaryTs,
    secondary_task_statement_ids: [] as string[],
    difficulty: (['foundational', 'applied', 'applied', 'architectural'] as const)[
      params.index % 4
    ],
    stem_markdown: `In ${ctx}, component ${codeTag} covering ${params.primaryTs} encountered validation failures during request processing${secretSuffix}. Which deterministic remediation resolves this reliably?`,
    source_refs: [params.sourceRef],
    teaching_steps: [{ lesson_id: params.lessonId, beat_id: params.beatId }],
    status: 'active' as const,
    options: rotatedOptions,
    answer_key: {
      correct_option_id: opt0,
      per_option_rationales: {
        [opt0]: `Deterministic API schema enforcement directly satisfies ${params.primaryTs} for ${codeTag}.`,
        [opt1]: `Prose reminders remain probabilistic and fail to guarantee contract compliance on ${codeTag}.`,
        [opt2]: `No such custom header exists in the Claude API specification for ${codeTag}.`,
        [opt3]: `Post-run checks execute too late to prevent invalid payloads in ${codeTag}.`,
      },
      explanation_summary: `Enforce strict API schema rules for ${params.primaryTs} in ${codeTag}.`,
      grading_source_refs: [params.sourceRef],
    },
  };

  if (params.slotId !== undefined) {
    return {
      ...base,
      slot_id: params.slotId,
    } as TopicTestItemDocument;
  }
  return base as MockExamItemDocument;
}

function buildQuizAssetForLesson(params: {
  assetId: string;
  lessonId: string;
  beatId: string;
  taskStatementIds: string[];
  sourceRef: SourceRefInput;
  quizIdx: number;
}): WidgetAssetDocument {
  const opt0 = makeOpaqueOptionId(`${params.assetId}:0`);
  const opt1 = makeOpaqueOptionId(`${params.assetId}:1`);
  const opt2 = makeOpaqueOptionId(`${params.assetId}:2`);
  const opt3 = makeOpaqueOptionId(`${params.assetId}:3`);
  const lenTiers = [
    'for request checks.',
    'for request checks in code.',
    'for request checks in handler code.',
    'for request checks in runtime handler code.',
  ];
  const punctTiers = [
    ' keeping clean state across normal execution',
    ', keeping clean state across fresh execution',
    ', keeping clean state; auditing normal steps',
    ', keeping clean state; logs (policy checked)',
  ];
  // Keep the correct option in the middle length tier with zero joining punctuation so each
  // 3-item Exam Domain Lesson set stays at <= 25% blind-guessing accuracy under #210's 30% cap.
  const posShift = params.quizIdx % 4;
  const rawOpts = [
    {
      option_id: opt0,
      label: `Use official schema rule ${params.quizIdx + 1} ${lenTiers[1]}${punctTiers[0]}`,
    },
    {
      option_id: opt1,
      label: `Repeat free-form prose ${params.quizIdx + 1} ${lenTiers[0]}${punctTiers[0]}`,
    },
    {
      option_id: opt2,
      label: `Set custom HTTP header ${params.quizIdx + 1} ${lenTiers[3]}${punctTiers[3]}`,
    },
    {
      option_id: opt3,
      label: `Defer schema checks run ${params.quizIdx + 1} ${lenTiers[2]}${punctTiers[1]}`,
    },
  ];
  const options = [
    rawOpts[(0 + posShift) % 4],
    rawOpts[(1 + posShift) % 4],
    rawOpts[(2 + posShift) % 4],
    rawOpts[(3 + posShift) % 4],
  ];
  return {
    asset_id: params.assetId,
    lesson_id: params.lessonId,
    widget_kind: 'concept_check',
    title: `Quiz ${params.quizIdx + 1}: Deterministic API Contract Check`,
    task_statement_ids: params.taskStatementIds,
    source_refs: [params.sourceRef],
    check_id: `chk_${params.assetId}`,
    check_kind: 'single_choice',
    covers_beat_id: params.beatId,
    prompt_markdown: `Which deterministic API practice applies for check ${params.quizIdx + 1} in ${params.lessonId}?`,
    options,
    server_only: {
      correct_option_ids: [opt0],
      per_option_rationales: {
        [opt0]: 'Official deterministic schema enforcement satisfies the Messages API contract.',
        [opt1]: 'Free-form prose reminders remain probabilistic.',
        [opt2]: 'Custom HTTP headers are not interpreted as model instructions.',
        [opt3]: 'Deferring validation allows invalid payloads through.',
      },
      explanation_summary: 'Enforce deterministic schema and contract rules in application code.',
      grading_source_refs: [params.sourceRef],
    },
  };
}

/**
 * Builds a self-contained `demo-f` release directory on disk supporting:
 * - `mode: 'lesson_only'` (for `hidden_course` partial publish/activate + failing `open-course`)
 * - `mode: 'topic_test_only'` (graded items without mock exams)
 * - `mode: 'full_scenario'` (passes full Scenario-enabled `demo-f` contract + `open-course`)
 * Also supports separated `publicDir` + `privateDir` with `private:` manifest references!
 */
async function createDemoFFixture(options: {
  mode: 'lesson_only' | 'topic_test_only' | 'full_scenario';
  namespace: string;
  versionLabel?: string;
  splitPrivateDir?: boolean;
  includeCheckedFacts?: boolean;
  includeFingerprintsInPrivate?: 'yaml' | 'json' | 'none';
  includeManifestFingerprints?: boolean;
  includeScenarioApprovals?: boolean;
  learnerLabelVariant?: string;
  examCodeOverride?: string;
  examGuideVersionOverride?: string;
  syllabusScopeOverride?: 'full' | 'subset';
  includeSecretSentinel?: boolean;
}): Promise<DemoFFixtureBundle> {
  const contract = createScenarioEnabledDemoFContract();
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-demof-205-'));
  const publicDir = path.join(rootDir, 'public');
  const privateDir = options.splitPrivateDir ? path.join(rootDir, 'private') : publicDir;

  await fs.mkdir(path.join(publicDir, 'lessons'), { recursive: true });
  await fs.mkdir(path.join(publicDir, 'assets'), { recursive: true });
  await fs.mkdir(path.join(privateDir, 'topic-tests', 'demo-f'), { recursive: true });
  await fs.mkdir(path.join(privateDir, 'mock-exams', 'demo-f', 'demof-mock-1', 'scenarios'), {
    recursive: true,
  });
  await fs.mkdir(path.join(privateDir, 'approvals', 'demo-f'), { recursive: true });
  await fs.mkdir(path.join(privateDir, 'fingerprints'), { recursive: true });

  const labelSuffix = options.learnerLabelVariant ? ` (${options.learnerLabelVariant})` : '';
  const syllabus: SyllabusDocument = {
    syllabus_scope:
      options.syllabusScopeOverride ??
      (options.mode === 'full_scenario' ? 'full' : 'subset'),
    course_id: 'demo-f-v1.0',
    title: 'Claude Certified Demo – Foundations',
    exam_code: options.examCodeOverride ?? 'DEMO-F',
    exam_guide_version: options.examGuideVersionOverride ?? '1.0',
    summary: 'Synthetic 2-domain Scenario-enabled DEMO-F test Course.',
    exam_domains: [
      {
        domain_id: 'demof-d1',
        title: 'Messages API & Tool Contracts',
        weight_percent: 50,
        display_order: 1,
      },
      {
        domain_id: 'demof-d2',
        title: 'Structured Outputs & Validation',
        weight_percent: 50,
        display_order: 2,
      },
    ],
    task_statements: [
      {
        task_statement_id: 'demof-ts-1',
        domain_id: 'demof-d1',
        title: 'Build valid Messages API requests with system instructions and max_tokens',
        learner_label: `Building well-formed requests with system rules${labelSuffix}`,
        description: 'Assemble system prompts, content blocks, and required max_tokens.',
        exam_guide_version: '1.0',
        is_v1_2_addition: false,
        display_order: 1,
      },
      {
        task_statement_id: 'demof-ts-2',
        domain_id: 'demof-d1',
        title: 'Define unambiguous tool input schemas and return structured is_error replies',
        learner_label: `Writing clear tool definitions and error replies${labelSuffix}`,
        description: 'Define clear JSON Schema inputs and return is_error tool results.',
        exam_guide_version: '1.0',
        is_v1_2_addition: false,
        display_order: 2,
      },
      {
        task_statement_id: 'demof-ts-3',
        domain_id: 'demof-d2',
        title: 'Constrain model outputs to strict JSON schemas with nullable fields',
        learner_label: `Locking responses to a JSON schema${labelSuffix}`,
        description: 'Use strict JSON schema with explicit nullable fields for absent data.',
        exam_guide_version: '1.0',
        is_v1_2_addition: false,
        display_order: 3,
      },
      {
        task_statement_id: 'demof-ts-4',
        domain_id: 'demof-d2',
        title: 'Validate extracted fields in application code and handle retries cleanly',
        learner_label: `Checking extracted fields in code${labelSuffix}`,
        description: 'Verify extracted values in code and retry only transient errors.',
        exam_guide_version: '1.0',
        is_v1_2_addition: false,
        display_order: 4,
      },
    ],
    topics: [
      {
        topic_id: 'demof-topic-1',
        domain_id: 'demof-d1',
        title: 'Messages & Tool Contracts',
        learner_title: 'Requests and tool contracts',
        summary: 'Structure Messages API calls and tool input schemas cleanly.',
        task_statement_ids: ['demof-ts-1', 'demof-ts-2'],
        display_order: 1,
      },
      {
        topic_id: 'demof-topic-2',
        domain_id: 'demof-d2',
        title: 'Structured Output & Code Validation',
        learner_title: 'Strict JSON schemas and validation',
        summary: 'Use strict JSON schemas and deterministic application-side checks.',
        task_statement_ids: ['demof-ts-3', 'demof-ts-4'],
        display_order: 2,
      },
    ],
    topic_study_order: ['demof-topic-2', 'demof-topic-1'],
    out_of_scope_rules: [],
  };

  await fs.writeFile(path.join(publicDir, 'syllabus.yaml'), stringifyYaml(syllabus), 'utf8');

  const ref1: SourceRefInput = {
    ref_type: 'section_key',
    ref_value: `${DEMO_F_DOCS_SLUG_1}#tool-definitions`,
    scope_constraint: 'standard',
  };
  const ref2: SourceRefInput = {
    ref_type: 'section_key',
    ref_value: `${DEMO_F_DOCS_SLUG_2}#json-schema`,
    scope_constraint: 'standard',
  };

  const asset1: WidgetAssetDocument = {
    asset_id: 'demof_tools_diagram',
    lesson_id: 'demof-lesson-1',
    widget_kind: 'architecture_diagram',
    title: 'Messages API & Tool Contract Map',
    subtitle: 'Top-level fields and tool input schemas',
    task_statement_ids: ['demof-ts-1', 'demof-ts-2'],
    source_refs: [ref1],
    layout: 'dag_lr',
    nodes: [
      { id: 'req', label: 'Messages Request', detail: 'system + messages + max_tokens', role: 'user' },
      { id: 'tool', label: 'Tool Schema', detail: 'strict input schema + is_error', role: 'tool' },
    ],
    edges: [{ from: 'req', to: 'tool', label: 'dispatches', kind: 'data' }],
  };
  const asset2: WidgetAssetDocument = {
    asset_id: 'demof_schema_diagram',
    lesson_id: 'demof-lesson-2',
    widget_kind: 'architecture_diagram',
    title: 'Structured JSON Validation Flow',
    subtitle: 'Nullable JSON fields and app validation',
    task_statement_ids: ['demof-ts-3', 'demof-ts-4'],
    source_refs: [ref2],
    layout: 'dag_lr',
    nodes: [
      { id: 'schema', label: 'JSON Schema', detail: 'explicit nullable fields', role: 'policy' },
      { id: 'code', label: 'App Validator', detail: 'deterministic checks', role: 'agent' },
    ],
    edges: [{ from: 'schema', to: 'code', label: 'validates', kind: 'data' }],
  };

  const includeFacts = options.includeCheckedFacts ?? options.mode === 'full_scenario';
  const makeCheckedFacts = (lessonIdx: 1 | 2) => {
    const slug = lessonIdx === 1 ? DEMO_F_DOCS_SLUG_1 : DEMO_F_DOCS_SLUG_2;
    const anchor = lessonIdx === 1 ? 'tool-definitions' : 'json-schema';
    const beatId = lessonIdx === 1 ? 'step_req_tools' : 'step_schema_validation';
    const url =
      lessonIdx === 1
        ? 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works#tool-definitions'
        : 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#json-schema';
    return [
      {
        id: `fact_${lessonIdx}_1`,
        wrong_belief: `Assuming optional prose replaces deterministic schema rule 1 in lesson ${lessonIdx}.`,
        fact: `Deterministic contract fact 1 for demo-f lesson ${lessonIdx}.`,
        sources: [`${slug}#${anchor}`],
        steps: [beatId],
        official_url: url,
      },
      {
        id: `fact_${lessonIdx}_2`,
        wrong_belief: `Assuming optional prose replaces deterministic schema rule 2 in lesson ${lessonIdx}.`,
        fact: `Deterministic contract fact 2 for demo-f lesson ${lessonIdx}.`,
        sources: [`${slug}#${anchor}`],
        steps: [beatId],
        official_url: url,
      },
      {
        id: `fact_${lessonIdx}_3`,
        wrong_belief: `Assuming optional prose replaces deterministic schema rule 3 in lesson ${lessonIdx}.`,
        fact: `Deterministic contract fact 3 for demo-f lesson ${lessonIdx}.`,
        sources: [`${slug}#${anchor}`],
        steps: [beatId],
        official_url: url,
      },
    ];
  };

  const lesson1: LessonDocument = {
    lesson_id: 'demof-lesson-1',
    topic_id: 'demof-topic-1',
    title: 'Messages API Requests and Tool Contracts',
    learner_title: 'Build clean requests and tools',
    slug: 'demof-lesson-1',
    display_order: 1,
    is_lab: false,
    learning_goal: 'Assemble clean Messages API requests and unambiguous tool definitions.',
    summary: 'Walk through request fields and tool schemas with structured error handling.',
    task_statement_ids: ['demof-ts-1', 'demof-ts-2'],
    v1_2_flags: [],
    core_source_refs: [
      { ref_type: 'doc_slug', ref_value: DEMO_F_GUIDE_DOC_SLUG, scope_constraint: 'standard' },
      ref1,
    ],
    out_of_scope_guardrails: [],
    ...(includeFacts ? { checked_facts: makeCheckedFacts(1) } : {}),
    teaching_beats: [
      {
        beat_id: 'step_req_tools',
        title: 'Trace top-level request fields and tool contracts',
        target_concept: 'Top-level system rules, max_tokens, and explicit tool schemas.',
        exam_traps: ['Omitting max_tokens or returning unstructured error strings.'],
        check_goal: 'Identify required request and tool schema fields.',
        asset_ids: ['demof_tools_diagram'],
        learner: {
          title: 'Inspect request and tool fields',
          explain: 'Keep steady policy rules in top-level system and define clear tool schemas with explicit is_error payloads.',
          try_it: 'Trace each node from the Messages request into the tool schema.',
          opener: 'Why should policy instructions stay in the top-level system field?',
          starters: [
            'Why is max_tokens required on every request?',
            'How should a tool signal a recoverable error?',
            'What belongs inside the top-level system field?',
          ],
        },
      },
    ],
    widget_asset_ids: ['demof_tools_diagram'],
    quiz_asset_ids: ['demof_quiz_l1_1', 'demof_quiz_l1_2', 'demof_quiz_l1_3'],
  };

  const lesson2: LessonDocument = {
    lesson_id: 'demof-lesson-2',
    topic_id: 'demof-topic-2',
    title: 'Strict JSON Schemas and Code Validation',
    learner_title: 'Lock outputs to strict JSON',
    slug: 'demof-lesson-2',
    display_order: 1,
    is_lab: false,
    learning_goal: 'Use strict JSON schemas with nullable fields and code-level validation.',
    summary: 'Keep extracted values faithful to source data and retry only transient failures.',
    task_statement_ids: ['demof-ts-3', 'demof-ts-4'],
    v1_2_flags: [],
    core_source_refs: [
      { ref_type: 'doc_slug', ref_value: DEMO_F_GUIDE_DOC_SLUG, scope_constraint: 'standard' },
      ref2,
    ],
    out_of_scope_guardrails: [],
    ...(includeFacts ? { checked_facts: makeCheckedFacts(2) } : {}),
    teaching_beats: [
      {
        beat_id: 'step_schema_validation',
        title: 'Enforce strict JSON schemas with nullable fields',
        target_concept: 'Nullable fields prevent fabricated values and code checks catch drift.',
        exam_traps: ['Making every extracted field required when source text can omit it.'],
        check_goal: 'Design nullable JSON schema fields and deterministic checks.',
        asset_ids: ['demof_schema_diagram'],
        learner: {
          title: 'Validate strict JSON schemas',
          explain: 'Make optional extracted fields nullable so the model returns null instead of inventing values, then verify in code.',
          try_it: 'Trace how JSON Schema hands off to the code-enforced application validator.',
          opener: 'Why do nullable schema fields prevent fabricated data?',
          starters: [
            'Which errors should be retried versus escalated?',
            'Why verify extracted fields in application code?',
            'When should a schema field be nullable?',
          ],
        },
      },
    ],
    widget_asset_ids: ['demof_schema_diagram'],
    quiz_asset_ids: ['demof_quiz_l2_1', 'demof_quiz_l2_2', 'demof_quiz_l2_3'],
  };

  const l1Quizzes: WidgetAssetDocument[] = [0, 1, 2].map((qIdx) =>
    buildQuizAssetForLesson({
      assetId: `demof_quiz_l1_${qIdx + 1}`,
      lessonId: 'demof-lesson-1',
      beatId: 'step_req_tools',
      taskStatementIds: ['demof-ts-1', 'demof-ts-2'],
      sourceRef: ref1,
      quizIdx: qIdx,
    })
  );
  const l2Quizzes: WidgetAssetDocument[] = [0, 1, 2].map((qIdx) =>
    buildQuizAssetForLesson({
      assetId: `demof_quiz_l2_${qIdx + 1}`,
      lessonId: 'demof-lesson-2',
      beatId: 'step_schema_validation',
      taskStatementIds: ['demof-ts-3', 'demof-ts-4'],
      sourceRef: ref2,
      quizIdx: qIdx + 3,
    })
  );

  const lessons = options.mode === 'lesson_only' ? [lesson1] : [lesson1, lesson2];
  const assets =
    options.mode === 'lesson_only'
      ? [asset1, ...l1Quizzes]
      : [asset1, ...l1Quizzes, asset2, ...l2Quizzes];

  const lessonRelPaths: string[] = [];
  for (const l of lessons) {
    const rel = `lessons/${l.lesson_id}.yaml`;
    lessonRelPaths.push(rel);
    await fs.writeFile(path.join(publicDir, rel), stringifyYaml(l), 'utf8');
  }

  const assetRelPaths: string[] = [];
  for (const a of assets) {
    const rel = `assets/${a.asset_id}.yaml`;
    assetRelPaths.push(rel);
    await fs.writeFile(path.join(publicDir, rel), stringifyYaml(a), 'utf8');
  }

  const privPrefix = options.splitPrivateDir ? 'private:' : '';
  const topicTests: TopicTestDocument[] = [];
  const topicTestRelPaths: string[] = [];
  let itemCounter = 0;

  if (options.mode === 'topic_test_only' || options.mode === 'full_scenario') {
    const ttSpecs: Array<{
      formId: string;
      topicId: string;
      tsList: [string, string];
      lessonId: string;
      beatId: string;
      ref: SourceRefInput;
    }> = [
      {
        formId: 'demof-tt-1-end',
        topicId: 'demof-topic-1',
        tsList: ['demof-ts-1', 'demof-ts-2'],
        lessonId: 'demof-lesson-1',
        beatId: 'step_req_tools',
        ref: ref1,
      },
      {
        formId: 'demof-tt-2-end',
        topicId: 'demof-topic-2',
        tsList: ['demof-ts-3', 'demof-ts-4'],
        lessonId: 'demof-lesson-2',
        beatId: 'step_schema_validation',
        ref: ref2,
      },
    ];

    for (let tIdx = 0; tIdx < ttSpecs.length; tIdx++) {
      const spec = ttSpecs[tIdx];
      const items: TopicTestItemDocument[] = [];
      for (let k = 0; k < 4; k++) {
        const idx = itemCounter++;
        const num = String(k + 1).padStart(2, '0');
        items.push(
          buildBalancedDemoFItem({
            itemId: `demof-q-tt${tIdx + 1}-${num}`,
            slotId: `demof-slot-tt${tIdx + 1}-${num}`,
            primaryTs: spec.tsList[k % 2],
            index: idx,
            lessonId: spec.lessonId,
            beatId: spec.beatId,
            sourceRef: spec.ref,
            includeSecretSentinel: options.includeSecretSentinel && idx === 0,
          }) as TopicTestItemDocument
        );
      }
      const tt: TopicTestDocument = {
        form_id: spec.formId,
        stable_form_id: spec.formId,
        form_kind: 'topic_test',
        form_role: 'end_of_topic',
        topic_id: spec.topicId,
        title: `DEMO-F Topic ${tIdx + 1} End-of-Topic Test`,
        slug: spec.formId,
        display_order: 1,
        description: `Topic Test for ${spec.topicId}.`,
        items,
      };
      topicTests.push(tt);
      const relInPriv = `topic-tests/demo-f/${spec.formId}.yaml`;
      await fs.writeFile(path.join(privateDir, relInPriv), stringifyYaml(tt), 'utf8');
      topicTestRelPaths.push(`${privPrefix}${relInPriv}`);
    }
  }

  const mockExamRelPaths: string[] = [];
  const scenarios: MockScenarioDocument[] = [];
  if (options.mode === 'full_scenario') {
    const mockTsOrder: Array<{
      ts: string;
      lessonId: string;
      beatId: string;
      ref: SourceRefInput;
    }> = [
      { ts: 'demof-ts-1', lessonId: 'demof-lesson-1', beatId: 'step_req_tools', ref: ref1 },
      { ts: 'demof-ts-2', lessonId: 'demof-lesson-1', beatId: 'step_req_tools', ref: ref1 },
      { ts: 'demof-ts-1', lessonId: 'demof-lesson-1', beatId: 'step_req_tools', ref: ref1 },
      { ts: 'demof-ts-2', lessonId: 'demof-lesson-1', beatId: 'step_req_tools', ref: ref1 },
      { ts: 'demof-ts-3', lessonId: 'demof-lesson-2', beatId: 'step_schema_validation', ref: ref2 },
      { ts: 'demof-ts-4', lessonId: 'demof-lesson-2', beatId: 'step_schema_validation', ref: ref2 },
      { ts: 'demof-ts-3', lessonId: 'demof-lesson-2', beatId: 'step_schema_validation', ref: ref2 },
      { ts: 'demof-ts-4', lessonId: 'demof-lesson-2', beatId: 'step_schema_validation', ref: ref2 },
    ];
    const mockItems: MockExamItemDocument[] = mockTsOrder.map((entry, k) => {
      const idx = itemCounter++;
      return buildBalancedDemoFItem({
        itemId: `demof-q-mock1-${String(k + 1).padStart(2, '0')}`,
        slotId: null,
        primaryTs: entry.ts,
        index: idx,
        lessonId: entry.lessonId,
        beatId: entry.beatId,
        sourceRef: entry.ref,
      }) as MockExamItemDocument;
    });

    const scen: MockScenarioDocument = {
      scenario_id: 'demof-mock-1-s1',
      archetype: 'A1',
      title: 'DEMO-F Mock 1 Scenario 1: Extraction & Tool Orchestration',
      body_markdown:
        'An engineering team builds a Messages API document extraction service with tool contracts and strict JSON schema validation.',
      artifacts: [
        {
          artifact_id: 'art_demof_s1_1',
          title: 'Extraction Pipeline Spec',
          kind: 'markdown',
          content: '- Top-level system rules + max_tokens\n- Nullable JSON schema fields',
        },
      ],
      source_refs: [ref1, ref2],
      display_order: 1,
      items: mockItems,
    };
    scenarios.push(scen);
    const scenRel = 'scenarios/s1.yaml';
    await fs.writeFile(
      path.join(privateDir, 'mock-exams', 'demo-f', 'demof-mock-1', scenRel),
      stringifyYaml(scen),
      'utf8'
    );

    const mockManifest = {
      form_id: 'demof-mock-1',
      stable_form_id: 'demof-mock-1',
      form_kind: 'mock_exam' as const,
      form_role: 'mock' as const,
      title: 'DEMO-F v1.0 Mock Exam 1',
      slug: 'demof-mock-1',
      time_limit_seconds: 7200 as const,
      display_order: 1,
      description: 'Scenario-enabled DEMO-F test Mock Exam.',
      scenarios: [scenRel],
    };
    const relMock = 'mock-exams/demo-f/demof-mock-1/manifest.yaml';
    await fs.writeFile(path.join(privateDir, relMock), stringifyYaml(mockManifest), 'utf8');
    mockExamRelPaths.push(`${privPrefix}${relMock}`);
  }

  // Exact-revision approvals ledger
  const approvedAt = '2026-12-27T12:00:00Z';
  const approvals: ContentApprovalDocument[] = [];
  for (const l of lessons) {
    const lessonAssets = assets.filter((a) => a.lesson_id === l.lesson_id);
    approvals.push({
      target_type: 'lesson',
      target_id: l.lesson_id,
      content_sha256: computeLessonBundleSha256(l as Record<string, unknown>, lessonAssets),
      approved_by: 'curriculum-reviewer@introspect.test',
      approved_at: approvedAt,
      adjudications: [],
    });
  }
  for (const tt of topicTests) {
    for (const item of tt.items) {
      approvals.push({
        target_type: 'item',
        target_id: item.item_id,
        content_sha256: computeItemContentSha256(item as Record<string, unknown>),
        approved_by: 'assessment-reviewer@introspect.test',
        approved_at: approvedAt,
        blind_solve_status: 'agreed',
        blind_solver: 'blind-solver@introspect.test',
        blind_solved_at: approvedAt,
        blind_solve_selected_option_id: item.answer_key.correct_option_id,
        adjudications: [],
      });
    }
  }
  const includeScenarioApprovals = options.includeScenarioApprovals ?? true;
  for (const scen of scenarios) {
    if (includeScenarioApprovals) {
      approvals.push({
        target_type: 'scenario',
        target_id: scen.scenario_id,
        content_sha256: computeScenarioContentSha256(scen),
        approved_by: 'assessment-reviewer@introspect.test',
        approved_at: approvedAt,
        adjudications: [],
      });
    }
    for (const item of scen.items) {
      approvals.push({
        target_type: 'item',
        target_id: item.item_id,
        content_sha256: computeItemContentSha256(item as Record<string, unknown>),
        approved_by: 'assessment-reviewer@introspect.test',
        approved_at: approvedAt,
        blind_solve_status: 'agreed',
        blind_solver: 'blind-solver@introspect.test',
        blind_solved_at: approvedAt,
        blind_solve_selected_option_id: item.answer_key.correct_option_id,
        adjudications: [],
      });
    }
  }

  const approvalsLedger: ApprovalsLedgerDocument = { schema_version: 1, approvals };
  const approvalsRelInPriv = 'approvals/demo-f/approvals.yaml';
  await fs.writeFile(
    path.join(privateDir, approvalsRelInPriv),
    stringifyYaml(approvalsLedger),
    'utf8'
  );

  const sampleFingerprints = buildDemoFSampleFingerprints(3);
  const fpMode =
    options.includeFingerprintsInPrivate ??
    (options.mode === 'lesson_only' ? 'none' : 'yaml');
  const fpRelYaml = 'fingerprints/exam-guide-demo-f-samples.yaml';
  const fpRelJson = 'fingerprints/exam-guide-demo-f-samples.json';
  const fingerprintsFile = path.join(
    privateDir,
    fpMode === 'json' ? fpRelJson : fpRelYaml
  );
  if (fpMode === 'yaml') {
    await fs.writeFile(
      fingerprintsFile,
      stringifyYaml({ schema_version: 1, samples: sampleFingerprints }),
      'utf8'
    );
  } else if (fpMode === 'json') {
    await fs.writeFile(
      fingerprintsFile,
      JSON.stringify({ schema_version: 1, samples: sampleFingerprints }, null, 2),
      'utf8'
    );
  }

  const manifestObj: Record<string, unknown> = {
    schema_version: 1,
    version_label: options.versionLabel ?? `demo-f-${options.mode}-v1`,
    pinecone_namespace: options.namespace,
    corpus_version: '2026-12-27',
    syllabus: 'syllabus.yaml',
    lessons: lessonRelPaths,
    widget_assets: assetRelPaths,
    topic_tests: topicTestRelPaths,
    mock_exams: mockExamRelPaths,
    approvals: `${privPrefix}${approvalsRelInPriv}`,
    ...(options.includeManifestFingerprints && fpMode !== 'none'
      ? { fingerprints: `${privPrefix}${fpMode === 'json' ? fpRelJson : fpRelYaml}` }
      : {}),
  };
  await fs.writeFile(
    path.join(publicDir, 'release-manifest.yaml'),
    stringifyYaml(manifestObj),
    'utf8'
  );

  const { adapter: pineconeAdapter } = buildDemoFPineconeAdapter(options.namespace);
  return {
    rootDir,
    publicDir,
    privateDir,
    fingerprintsFile,
    sampleFingerprints,
    lessons,
    stepSources: buildDemoFStepSources(lessons),
    goldenQueries: buildDemoFGoldenQueries(),
    pineconeAdapter,
    contract,
    cleanup: () => fs.rm(rootDir, { recursive: true, force: true }),
  };
}

/**
 * Minimal valid `ccdv-f` (unregistered contract) Lesson-only fixture for testing
 * `status` `STATUS_UNREGISTERED_EXAM_CONTRACT` handling without throwing.
 */
async function createUnregisteredCcdvFFixture(namespace: string): Promise<{
  dir: string;
  lessons: LessonDocument[];
  contract: ExamContract;
  stepSources: SelectedStepSources[];
  goldenQueries: GoldenRetrievalQuery[];
  pineconeAdapter: PineconeTestAdapter;
  cleanup: () => Promise<void>;
}> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-ccdvf-205-'));
  await fs.mkdir(path.join(dir, 'lessons'), { recursive: true });
  await fs.mkdir(path.join(dir, 'assets'), { recursive: true });

  const guideSlug = 'exam-guide/ccdv-f-v1.0';
  const ref1: SourceRefInput = {
    ref_type: 'section_key',
    ref_value: `${DEMO_F_DOCS_SLUG_1}#tool-definitions`,
    scope_constraint: 'standard',
  };

  const syllabus: SyllabusDocument = {
    syllabus_scope: 'subset',
    course_id: 'ccdv-f-v1.0',
    title: 'Claude Certified Developer – Foundations',
    exam_code: 'CCDV-F',
    exam_guide_version: '1.0',
    summary: 'Minimal hidden Developer Foundations test fixture.',
    exam_domains: [
      {
        domain_id: 'ccdvf-d1',
        title: 'API Fundamentals',
        weight_percent: 100,
        display_order: 1,
      },
    ],
    task_statements: [
      {
        task_statement_id: 'ccdvf-ts-1',
        domain_id: 'ccdvf-d1',
        title: 'Send well-formed Messages API requests',
        learner_label: 'Building well-formed Messages API requests',
        description: 'Build clean Messages API requests with system rules.',
        exam_guide_version: '1.0',
        is_v1_2_addition: false,
        display_order: 1,
      },
    ],
    topics: [
      {
        topic_id: 'ccdvf-topic-1',
        domain_id: 'ccdvf-d1',
        title: 'API Basics',
        learner_title: 'Messages API basics',
        summary: 'Core Messages API concepts.',
        task_statement_ids: ['ccdvf-ts-1'],
        display_order: 1,
      },
    ],
    out_of_scope_rules: [],
  };
  await fs.writeFile(path.join(dir, 'syllabus.yaml'), stringifyYaml(syllabus), 'utf8');

  const asset: WidgetAssetDocument = {
    asset_id: 'ccdvf_api_map',
    lesson_id: 'ccdvf-lesson-1',
    widget_kind: 'architecture_diagram',
    title: 'Developer API Map',
    subtitle: 'Client to Messages API flow',
    task_statement_ids: ['ccdvf-ts-1'],
    source_refs: [ref1],
    layout: 'dag_lr',
    nodes: [
      { id: 'client', label: 'Client', detail: 'caller', role: 'user' },
      { id: 'api', label: 'API', detail: 'handler', role: 'agent' },
    ],
    edges: [{ from: 'client', to: 'api', label: 'calls', kind: 'data' }],
  };
  await fs.writeFile(path.join(dir, 'assets/ccdvf_api_map.yaml'), stringifyYaml(asset), 'utf8');

  const lesson: LessonDocument = {
    lesson_id: 'ccdvf-lesson-1',
    topic_id: 'ccdvf-topic-1',
    title: 'Messages API Basics for Developers',
    learner_title: 'Messages API basics',
    slug: 'ccdvf-lesson-1',
    display_order: 1,
    is_lab: false,
    learning_goal: 'Send structured Messages API requests.',
    summary: 'Core Messages API fundamentals.',
    task_statement_ids: ['ccdvf-ts-1'],
    v1_2_flags: [],
    core_source_refs: [ref1],
    out_of_scope_guardrails: [],
    teaching_beats: [
      {
        beat_id: 'step_api_basics',
        title: 'Inspect request shape',
        target_concept: 'Top-level Messages API fields.',
        exam_traps: ['Putting system prompt inside user turn.'],
        check_goal: 'Verify required Messages API fields.',
        asset_ids: ['ccdvf_api_map'],
        learner: {
          title: 'Inspect request shape',
          explain: 'Send top-level system guidance and max_tokens with typed message blocks.',
          try_it: 'Trace the client request to the API handler.',
          opener: 'What belongs at the top level of a Messages API request?',
          starters: [
            'Why keep system separate from user turns?',
            'Why must max_tokens always be set?',
            'How should typed content blocks be structured?',
          ],
        },
      },
    ],
    widget_asset_ids: ['ccdvf_api_map'],
    quiz_asset_ids: ['ccdvf_quiz_1', 'ccdvf_quiz_2', 'ccdvf_quiz_3'],
  };
  await fs.writeFile(path.join(dir, 'lessons/ccdvf-lesson-1.yaml'), stringifyYaml(lesson), 'utf8');

  const ccdvfQuizzes: WidgetAssetDocument[] = [0, 1, 2].map((qIdx) =>
    buildQuizAssetForLesson({
      assetId: `ccdvf_quiz_${qIdx + 1}`,
      lessonId: 'ccdvf-lesson-1',
      beatId: 'step_api_basics',
      taskStatementIds: ['ccdvf-ts-1'],
      sourceRef: ref1,
      quizIdx: qIdx,
    })
  );
  for (const qa of ccdvfQuizzes) {
    await fs.writeFile(path.join(dir, `assets/${qa.asset_id}.yaml`), stringifyYaml(qa), 'utf8');
  }

  const allCcdvfAssets = [asset, ...ccdvfQuizzes];
  const ledger: ApprovalsLedgerDocument = {
    schema_version: 1,
    approvals: [
      {
        target_type: 'lesson',
        target_id: lesson.lesson_id,
        content_sha256: computeLessonBundleSha256(lesson as Record<string, unknown>, allCcdvfAssets),
        approved_by: 'reviewer@introspect.test',
        approved_at: '2026-12-27T12:00:00Z',
        adjudications: [],
      },
    ],
  };
  await fs.writeFile(path.join(dir, 'approvals.yaml'), stringifyYaml(ledger), 'utf8');

  const manifest = {
    schema_version: 1,
    version_label: 'ccdv-f-hidden-v1',
    pinecone_namespace: namespace,
    corpus_version: '2026-12-27',
    syllabus: 'syllabus.yaml',
    lessons: ['lessons/ccdvf-lesson-1.yaml'],
    widget_assets: allCcdvfAssets.map((a) => `assets/${a.asset_id}.yaml`),
    topic_tests: [],
    mock_exams: [],
    approvals: 'approvals.yaml',
  };
  await fs.writeFile(path.join(dir, 'release-manifest.yaml'), stringifyYaml(manifest), 'utf8');

  const { chunks: baseChunks } = buildDemoFPineconeAdapter(namespace);
  const ccdvfChunks: RetrievedChunk[] = baseChunks.map((chunk) =>
    chunk.docSlug === DEMO_F_GUIDE_DOC_SLUG
      ? {
          ...chunk,
          id: 'ccdvf_chunk_guide_1',
          docSlug: guideSlug,
          sectionKey: `${guideSlug}#overview`,
          docTitle: 'CCDV-F v1.0 Exam Guide',
          citationUrl: `${CCDV_F_EXAM_GUIDE_PDF_URL}#page=1`,
          examDomains: ['ccdvf-d1'],
          taskStatements: ['ccdvf-ts-1'],
        }
      : {
          ...chunk,
          examDomains: ['ccdvf-d1'],
          taskStatements: ['ccdvf-ts-1'],
        }
  );
  const ccdvfStepSources = buildDemoFStepSources([lesson], guideSlug).map((step) => ({
    ...step,
    sources: step.sources.map((src) =>
      src.origin === 'exam_guide'
        ? {
            ...src,
            citationUrl: `${CCDV_F_EXAM_GUIDE_PDF_URL}#page=1`,
            parts: src.parts.map((p) => ({ ...p, citationUrl: `${CCDV_F_EXAM_GUIDE_PDF_URL}#page=1` })),
          }
        : src
    ),
  }));
  const ccdvfContract: ExamContract = {
    ...createScenarioEnabledDemoFContract(),
    examCode: 'ccdv-f',
    guideVersion: '1.0',
    aliases: ['CCDV-F'],
    idPrefix: 'ccdvf-',
    widgetPrefix: 'ccdvf_',
    liveRowId: 2,
    fullName: 'Claude Certified Developer – Foundations',
    shortName: 'Developer – Foundations',
    blueprintLabel: 'CCDV-F v1.0',
    guestLessonId: 'ccdvf-lesson-1',
    guide: {
      version: '1.0',
      url: CCDV_F_EXAM_GUIDE_PDF_URL,
      docSlug: guideSlug,
      checkedDate: '2026-12-27',
    },
    examDomains: [
      {
        domainId: 'ccdvf-d1',
        title: 'API Fundamentals',
        weightPercent: 100,
        plainLabel: 'API fundamentals',
        displayOrder: 1,
      },
    ],
    taskStatements: [
      {
        taskStatementId: 'ccdvf-ts-1',
        domainId: 'ccdvf-d1',
        title: 'Send well-formed Messages API requests',
        learner_label: 'Building well-formed Messages API requests',
        displayOrder: 1,
      },
    ],
    allowedDocSlugs: [guideSlug, DEMO_F_DOCS_SLUG_1, DEMO_F_DOCS_SLUG_2],
    corpusManifest: [
      {
        docSlug: guideSlug,
        docTitle: 'CCDV-F v1.0 Exam Guide',
        sourceUrl: CCDV_F_EXAM_GUIDE_PDF_URL,
        canonicalUrl: CCDV_F_EXAM_GUIDE_PDF_URL,
        sourcePortal: 'exam_guide',
        examDomains: ['ccdvf-d1'],
        taskStatements: ['ccdvf-ts-1'],
        productArea: 'exam-guide',
        scopeStatus: 'core',
        kind: 'exam_guide_pdf',
      },
      {
        docSlug: DEMO_F_DOCS_SLUG_1,
        docTitle: 'Claude API — How Tool Use Works',
        sourceUrl:
          'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works.md',
        canonicalUrl:
          'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works',
        sourcePortal: 'platform_docs',
        examDomains: ['ccdvf-d1'],
        taskStatements: ['ccdvf-ts-1'],
        productArea: 'anthropic-api',
        scopeStatus: 'core',
        kind: 'markdown',
      },
      {
        docSlug: DEMO_F_DOCS_SLUG_2,
        docTitle: 'Claude API — Handling Stop Reasons',
        sourceUrl:
          'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons.md',
        canonicalUrl:
          'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
        sourcePortal: 'platform_docs',
        examDomains: ['ccdvf-d1'],
        taskStatements: ['ccdvf-ts-1'],
        productArea: 'anthropic-api',
        scopeStatus: 'core',
        kind: 'markdown',
      },
    ],
    testOnly: false,
  };
  return {
    dir,
    lessons: [lesson],
    contract: ccdvfContract,
    stepSources: ccdvfStepSources,
    goldenQueries: buildDemoFGoldenQueries(),
    pineconeAdapter: createInMemoryPineconeAdapter(ccdvfChunks, { namespace }),
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

describe('Per-exam release lifecycle, hidden_course, concurrent guards, and status (#205)', () => {
  it('resolves per-exam public/private folders, sample fingerprints lookup order (YAML & JSON), symlink containment, --exam agreement, and preserves manifest schema & learner_label hash exclusion', async () => {
    // 1. Default public folder & sample fingerprint rel paths
    expect(resolveDefaultPublicDirForExam('ccar-f')).toBe('content');
    expect(resolveDefaultPublicDirForExam('CCA-F')).toBe('content');
    expect(resolveDefaultPublicDirForExam('demo-f')).toBe('content/courses/demo-f');
    expect(resolveDefaultPublicDirForExam('DEMO-F')).toBe('content/courses/demo-f');
    expect(resolveDefaultPublicDirForExam('ccdv-f')).toBe('content/courses/ccdv-f');

    expect(getDefaultSampleFingerprintRelPaths('ccar-f')).toEqual([
      'fingerprints/exam-guide-v1.2-samples.yaml',
      'fingerprints/exam-guide-v1.2-samples.json',
    ]);
    expect(getDefaultSampleFingerprintRelPaths('demo-f')).toEqual([
      'fingerprints/exam-guide-demo-f-samples.yaml',
      'fingerprints/exam-guide-demo-f-samples.json',
    ]);

    // 2. Strict ReleaseManifestSchema does NOT add an exam field (ccar-f manifest_hash unchanged!)
    const badManifest = ReleaseManifestSchema.safeParse({
      schema_version: 1,
      exam: 'demo-f',
      version_label: 'v1',
      pinecone_namespace: 'ns-1',
      syllabus: 'syllabus.yaml',
      lessons: [],
      widget_assets: [],
      topic_tests: [],
      mock_exams: [],
      approvals: 'approvals.yaml',
    });
    expect(badManifest.success).toBe(false);

    // 3. Separated public/private fixture: explicit --public-dir and --private-dir used directly,
    //    omitted --private-dir never guesses on disk, JSON & YAML fingerprints auto-discovered,
    //    and --fingerprints-file overrides auto-discovery while enforcing symlink containment.
    const splitYaml = await createDemoFFixture({
      mode: 'topic_test_only',
      namespace: 'ns-demof-yaml',
      splitPrivateDir: true,
      includeFingerprintsInPrivate: 'yaml',
    });
    const splitJson = await createDemoFFixture({
      mode: 'topic_test_only',
      namespace: 'ns-demof-json',
      splitPrivateDir: true,
      includeFingerprintsInPrivate: 'json',
    });
    const labelVariantA = await createDemoFFixture({
      mode: 'lesson_only',
      namespace: 'ns-label-a',
      versionLabel: 'demo-f-label-same',
      learnerLabelVariant: 'phrasing A',
    });
    const labelVariantB = await createDemoFFixture({
      mode: 'lesson_only',
      namespace: 'ns-label-a',
      versionLabel: 'demo-f-label-same',
      learnerLabelVariant: 'completely different learner phrasing B',
    });
    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-outside-fp-'));

    try {
      // Editing task_statements[].learner_label leaves manifest_hash byte-identical!
      const loadedA = await loadContentRelease({ dir: labelVariantA.publicDir, requireApprovals: false });
      const loadedB = await loadContentRelease({ dir: labelVariantB.publicDir, requireApprovals: false });
      expect(loadedA.manifestHash).toBe(loadedB.manifestHash);

      // Omitted --private-dir fails cleanly on private: refs (never guesses on disk!)
      const missingPriv = await validateContentRelease({
        publicDir: splitYaml.publicDir,
        exam: 'DEMO-F',
      });
      expect(missingPriv.ok).toBe(false);
      expect(missingPriv.blockers.some((b) => /private-dir/i.test(b.message))).toBe(true);

      // Auto-discover fingerprints/exam-guide-demo-f-samples.yaml under --private-dir
      const validYaml = await validateContentRelease({
        publicDir: splitYaml.publicDir,
        privateDir: splitYaml.privateDir,
        exam: 'DEMO-F',
        releaseMode: true,
      });
      expect(validYaml.ok).toBe(true);
      expect(validYaml.summary.sampleFingerprintsChecked).toBe(3);

      // Auto-discover fingerprints/exam-guide-demo-f-samples.json under --private-dir
      const validJson = await validateContentRelease({
        publicDir: splitJson.publicDir,
        privateDir: splitJson.privateDir,
        exam: 'demo-f',
        releaseMode: true,
      });
      expect(validJson.ok).toBe(true);
      expect(validJson.summary.sampleFingerprintsChecked).toBe(3);

      // manifest.fingerprints takes priority over auto-discovered exam-guide-demo-f-samples.yaml
      // (#210 exact count: 5 samples passes Draft PR scanning and is rejected in releaseMode for count=3)
      const manifestFpFile = path.join(splitYaml.privateDir, 'fingerprints', 'manifest-5.yaml');
      await fs.writeFile(
        manifestFpFile,
        stringifyYaml({ schema_version: 1, samples: buildDemoFSampleFingerprints(5) }),
        'utf8'
      );
      const manifestPath = path.join(splitYaml.publicDir, 'release-manifest.yaml');
      const rawManifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as Record<
        string,
        unknown
      >;
      await fs.writeFile(
        manifestPath,
        stringifyYaml({ ...rawManifest, fingerprints: 'private:fingerprints/manifest-5.yaml' }),
        'utf8'
      );
      const manifestFpDraftReport = await validateContentRelease({
        publicDir: splitYaml.publicDir,
        privateDir: splitYaml.privateDir,
        exam: 'demo-f',
      });
      expect(manifestFpDraftReport.ok).toBe(true);
      expect(manifestFpDraftReport.summary.sampleFingerprintsChecked).toBe(5);
      const manifestFpReleaseReport = await validateContentRelease({
        publicDir: splitYaml.publicDir,
        privateDir: splitYaml.privateDir,
        exam: 'demo-f',
        releaseMode: true,
      });
      expect(manifestFpReleaseReport.ok).toBe(false);
      expect(
        manifestFpReleaseReport.blockers.some((b) => b.code === 'GATE0_MISSING_SAMPLE_FINGERPRINTS')
      ).toBe(true);

      // Explicit --fingerprints-file takes priority over manifest.fingerprints and auto-discovered file
      const overrideFpFile = path.join(splitYaml.privateDir, 'fingerprints', 'custom-3.yaml');
      await fs.writeFile(
        overrideFpFile,
        stringifyYaml({ schema_version: 1, samples: buildDemoFSampleFingerprints(3) }),
        'utf8'
      );
      const overrideReport = await validateContentRelease({
        publicDir: splitYaml.publicDir,
        privateDir: splitYaml.privateDir,
        exam: 'demo-f',
        fingerprintsFile: overrideFpFile,
        releaseMode: true,
      });
      expect(overrideReport.ok).toBe(true);
      expect(overrideReport.summary.sampleFingerprintsChecked).toBe(3);

      // Exact count check rejects 4 samples for demo-f (contract requires exactly 3)
      const overrideFourFile = path.join(splitYaml.privateDir, 'fingerprints', 'custom-4.yaml');
      await fs.writeFile(
        overrideFourFile,
        stringifyYaml({ schema_version: 1, samples: buildDemoFSampleFingerprints(4) }),
        'utf8'
      );
      const overrideFourReport = await validateContentRelease({
        publicDir: splitYaml.publicDir,
        privateDir: splitYaml.privateDir,
        exam: 'demo-f',
        fingerprintsFile: overrideFourFile,
        releaseMode: true,
      });
      expect(overrideFourReport.ok).toBe(false);
      expect(
        overrideFourReport.blockers.some((b) => b.code === 'GATE0_MISSING_SAMPLE_FINGERPRINTS')
      ).toBe(true);
      // Restore manifest without manifest.fingerprints
      await fs.writeFile(manifestPath, stringifyYaml(rawManifest), 'utf8');

      // Symlink escape on --fingerprints-file outside allowed roots is rejected!
      const outsideTarget = path.join(outsideDir, 'escaped.yaml');
      await fs.writeFile(
        outsideTarget,
        stringifyYaml({ schema_version: 1, samples: buildDemoFSampleFingerprints(3) }),
        'utf8'
      );
      const symlinkFp = path.join(splitYaml.privateDir, 'fingerprints', 'escape-link.yaml');
      await fs.symlink(outsideTarget, symlinkFp);
      const escapedReport = await validateContentRelease({
        publicDir: splitYaml.publicDir,
        privateDir: splitYaml.privateDir,
        exam: 'demo-f',
        fingerprintsFile: symlinkFp,
        releaseMode: true,
      });
      expect(escapedReport.ok).toBe(false);
      expect(escapedReport.blockers.some((b) => b.code === 'FINGERPRINTS_LOAD_ERROR')).toBe(true);

      // --exam mismatch against syllabus.exam_code is refused on validate
      const mismatchReport = await validateContentRelease({
        publicDir: splitYaml.publicDir,
        privateDir: splitYaml.privateDir,
        exam: 'ccar-f',
      });
      expect(mismatchReport.ok).toBe(false);
      expect(mismatchReport.blockers.some((b) => b.code === 'EXAM_CODE_MISMATCH')).toBe(true);

      // Unknown --exam code is rejected before loading
      await expect(
        validateContentRelease({
          publicDir: splitYaml.publicDir,
          exam: 'unknown-x',
        })
      ).rejects.toThrow(/Unknown exam code/i);

      // Real existing tests/fixtures/demo-f public-only validates cleanly via CLI with --exam DEMO-F
      const cliDemoRes = await runContentCliDetailed([
        'validate',
        '--exam',
        'DEMO-F',
        '--public-dir',
        DEMO_F_FIXTURE_DIR,
        '--public-only',
        '--json',
      ]);
      expect(cliDemoRes.exitCode).toBe(0);

      // Architect Foundations public-only validates cleanly via default `content` dir
      const cliCcarRes = await runContentCliDetailed([
        'validate',
        '--exam',
        'CCA-F',
        '--public-dir',
        REAL_CONTENT_DIR,
        '--public-only',
        '--json',
      ]);
      expect(cliCcarRes.exitCode).toBe(0);
    } finally {
      await splitYaml.cleanup();
      await splitJson.cleanup();
      await labelVariantA.cleanup();
      await labelVariantB.cleanup();
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('publishes & activates Lesson-only demo-f under hidden_course with topic_study_order round-trip, stepSources DI, contract guideDocSlug check, fingerprint rules, and exam-scoped activation', async () => {
    const db = await createIsolatedTestDatabase('demof_hidden_lifecycle');
    const pool = new Pool({ connectionString: db.connectionString });
    const lessonOnly = await createDemoFFixture({
      mode: 'lesson_only',
      namespace: 'ns-demof-hidden-1',
      includeCheckedFacts: false,
      includeFingerprintsInPrivate: 'none',
    });
    const topicTestOnly = await createDemoFFixture({
      mode: 'topic_test_only',
      namespace: 'ns-demof-tt-1',
      includeFingerprintsInPrivate: 'none',
    });

    try {
      await runMigrations({ connectionString: db.connectionString });

      // 1. Refuse syllabus exam_code mismatch with --exam BEFORE any DB write
      await expect(
        publishRelease({
          dir: lessonOnly.publicDir,
          exam: 'ccar-f',
          releaseId: 'rel-mismatch',
          namespace: 'ns-demof-hidden-1',
          databaseUrl: db.connectionString,
          releaseProfile: 'fixture_slice',
        })
      ).rejects.toThrow(/does not match requested --exam/i);
      const zeroRelCount = await pool.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM content_releases`
      );
      expect(zeroRelCount.rows[0].cnt).toBe(0);

      // 2. checkStepSources verifies contract guideDocSlug (`exam-guide/demo-f-v1.0`):
      //    passing ccar-f's `exam-guide/ccar-f-v1.2` as stepSources MUST fail Gate 3 for demo-f!
      await expect(
        publishRelease({
          dir: lessonOnly.publicDir,
          exam: 'demo-f',
          releaseId: 'rel-wrong-guide',
          namespace: 'ns-demof-hidden-1',
          databaseUrl: db.connectionString,
          releaseProfile: 'hidden_course',
          pineconeAdapter: lessonOnly.pineconeAdapter,
          goldenQueries: lessonOnly.goldenQueries,
          stepSources: buildDemoFStepSources(lessonOnly.lessons, 'exam-guide/ccar-f-v1.2'),
        })
      ).rejects.toThrow(/GATE3_STEP_WITHOUT_SOURCES/);

      // 3. Gate 0 fingerprints in hidden_course:
      //    - Graded items present without fingerprints -> BLOCKS!
      await expect(
        publishRelease({
          dir: topicTestOnly.publicDir,
          exam: 'demo-f',
          releaseId: 'rel-tt-no-fp',
          namespace: 'ns-demof-tt-1',
          databaseUrl: db.connectionString,
          releaseProfile: 'hidden_course',
          pineconeAdapter: topicTestOnly.pineconeAdapter,
          goldenQueries: topicTestOnly.goldenQueries,
          stepSources: topicTestOnly.stepSources,
        })
      ).rejects.toThrow(/GATE0_MISSING_SAMPLE_FINGERPRINTS/);

      //    - Lesson-only with explicit --fingerprints-file having < 3 samples -> BLOCKS!
      const badFpFile = path.join(lessonOnly.publicDir, 'bad-1-fp.yaml');
      await fs.writeFile(
        badFpFile,
        stringifyYaml({ schema_version: 1, samples: buildDemoFSampleFingerprints(1) }),
        'utf8'
      );
      await expect(
        publishRelease({
          dir: lessonOnly.publicDir,
          exam: 'demo-f',
          releaseId: 'rel-bad-fp',
          namespace: 'ns-demof-hidden-1',
          databaseUrl: db.connectionString,
          releaseProfile: 'hidden_course',
          fingerprintsFile: badFpFile,
          pineconeAdapter: lessonOnly.pineconeAdapter,
          goldenQueries: lessonOnly.goldenQueries,
          stepSources: lessonOnly.stepSources,
        })
      ).rejects.toThrow(/GATE0_MISSING_SAMPLE_FINGERPRINTS/);
      await fs.rm(badFpFile, { force: true });

      // 4. Publish Lesson-only demo-f under hidden_course WITH stepSources DI (persists lesson_step_sources!)
      const pub1 = await publishRelease({
        dir: lessonOnly.publicDir,
        exam: 'DEMO-F',
        releaseId: 'rel-demof-hidden-1',
        namespace: 'ns-demof-hidden-1',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        pineconeAdapter: lessonOnly.pineconeAdapter,
        goldenQueries: lessonOnly.goldenQueries,
        stepSources: lessonOnly.stepSources,
        actor: 'author@introspect.test',
      });
      expect(pub1.ok).toBe(true);
      expect(pub1.examId).toBe('demo-f');
      expect(pub1.releaseProfile).toBe('hidden_course');

      // Verify content_releases.exam_id, courses.metadata_json.topic_study_order, and lesson_step_sources
      const courseRow = await pool.query<{
        exam_id: string;
        metadata_json: Record<string, unknown>;
      }>(
        `SELECT cr.exam_id, c.metadata_json
           FROM content_releases cr
           JOIN courses c ON c.content_release_id = cr.id
          WHERE cr.id = 'rel-demof-hidden-1'`
      );
      expect(courseRow.rows[0].exam_id).toBe('demo-f');
      expect(courseRow.rows[0].metadata_json.topic_study_order).toEqual([
        'demof-topic-2',
        'demof-topic-1',
      ]);

      const stepSourceRows = await pool.query<{ doc_slug: string }>(
        `SELECT doc_slug
           FROM lesson_step_sources
          WHERE content_release_id = 'rel-demof-hidden-1'
            AND pinecone_namespace = 'ns-demof-hidden-1'
          ORDER BY rank ASC`
      );
      expect(stepSourceRows.rows.map((r) => r.doc_slug)).toEqual([
        DEMO_F_DOCS_SLUG_1,
        DEMO_F_GUIDE_DOC_SLUG,
      ]);

      // Verify loadPersistedReleaseForGates restores topic_study_order & computes matching manifest_hash
      const client = await pool.connect();
      try {
        const persisted = await loadPersistedReleaseForGates(client, 'rel-demof-hidden-1');
        expect(persisted.examId).toBe('demo-f');
        expect(persisted.loaded.syllabus.topic_study_order).toEqual([
          'demof-topic-2',
          'demof-topic-1',
        ]);
        expect(persisted.manifestHashMismatch).toBeNull();
        // Verify checkStepSources directly with custom guideDocSlug
        const stepCheck = await checkStepSources(
          persisted.loaded,
          'ns-demof-hidden-1',
          lessonOnly.pineconeAdapter,
          async () => [
            {
              lessonId: 'demof-lesson-1',
              beatId: 'step_req_tools',
              origin: 'docs',
              docSlug: DEMO_F_DOCS_SLUG_1,
              characters: 100,
            },
            {
              lessonId: 'demof-lesson-1',
              beatId: 'step_req_tools',
              origin: 'exam_guide',
              docSlug: DEMO_F_GUIDE_DOC_SLUG,
              characters: 100,
            },
          ],
          DEMO_F_GUIDE_DOC_SLUG
        );
        expect(stepCheck.blockers).toHaveLength(0);
      } finally {
        client.release();
      }

      // 4b. Verify hidden_course sets strictGateModes=false (warns on missing checked_facts on full syllabus)
      //     and requireScenarioApprovals=false (passes without scenario approval) while STILL blocking
      //     missing/stale item approvals or un-adjudicated blind-solve disagreements on present items!
      const noScenApproval = await createDemoFFixture({
        mode: 'full_scenario',
        namespace: 'ns-demof-noscen-app',
        includeCheckedFacts: false,
        includeScenarioApprovals: false,
        includeFingerprintsInPrivate: 'yaml',
      });
      try {
        const pubNoScen = await publishRelease({
          dir: noScenApproval.publicDir,
          exam: 'demo-f',
          releaseId: 'rel-demof-noscen-hidden',
          namespace: 'ns-demof-noscen-app',
          databaseUrl: db.connectionString,
          releaseProfile: 'hidden_course',
          examContractOverride: noScenApproval.contract,
          sampleFingerprints: noScenApproval.sampleFingerprints,
          pineconeAdapter: noScenApproval.pineconeAdapter,
          goldenQueries: noScenApproval.goldenQueries,
          stepSources: noScenApproval.stepSources,
        });
        expect(pubNoScen.ok).toBe(true);
        expect(
          pubNoScen.gateReport?.warnings.some((w) => w.code === 'LESSON_FACTS_NOT_THREE')
        ).toBe(true);

        // Mutate one present item approval to an un-adjudicated blind-solve disagreement -> MUST block hidden_course!
        const appPath = path.join(noScenApproval.privateDir, 'approvals/demo-f/approvals.yaml');
        const ledger = parseYaml(await fs.readFile(appPath, 'utf8')) as ApprovalsLedgerDocument;
        const firstItemApp = ledger.approvals.find((a) => a.target_type === 'item')!;
        firstItemApp.blind_solve_status = 'disagreement';
        firstItemApp.blind_solve_selected_option_id = 'opt_a9b8c7d6';
        await fs.writeFile(appPath, stringifyYaml(ledger), 'utf8');

        await expect(
          publishRelease({
            dir: noScenApproval.publicDir,
            exam: 'demo-f',
            releaseId: 'rel-demof-bad-adj',
            namespace: 'ns-demof-noscen-app',
            databaseUrl: db.connectionString,
            releaseProfile: 'hidden_course',
            examContractOverride: noScenApproval.contract,
            sampleFingerprints: noScenApproval.sampleFingerprints,
            pineconeAdapter: noScenApproval.pineconeAdapter,
            goldenQueries: noScenApproval.goldenQueries,
            stepSources: noScenApproval.stepSources,
          })
        ).rejects.toThrow(/GATE2_MISSING_BLIND_SOLVE_ADJUDICATION/);
      } finally {
        await noScenApproval.cleanup();
      }

      // 5. Idempotent replay with same (releaseId, examId, manifestHash) succeeds; different hash conflicts
      const replay = await publishRelease({
        dir: lessonOnly.publicDir,
        exam: 'demo-f',
        releaseId: 'rel-demof-hidden-1',
        namespace: 'ns-demof-hidden-1',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        pineconeAdapter: lessonOnly.pineconeAdapter,
        goldenQueries: lessonOnly.goldenQueries,
        stepSources: lessonOnly.stepSources,
      });
      expect(replay.idempotentReplay).toBe(true);

      await expect(
        publishRelease({
          dir: topicTestOnly.publicDir,
          exam: 'demo-f',
          releaseId: 'rel-demof-hidden-1',
          namespace: 'ns-demof-tt-1',
          databaseUrl: db.connectionString,
          releaseProfile: 'hidden_course',
          sampleFingerprints: topicTestOnly.sampleFingerprints,
          pineconeAdapter: topicTestOnly.pineconeAdapter,
          goldenQueries: topicTestOnly.goldenQueries,
          stepSources: topicTestOnly.stepSources,
        })
      ).rejects.toThrow(ReleaseConflictError);

      // Re-publishing the same releaseId under a different --exam also fails with ReleaseConflictError
      await expect(
        publishRelease({
          dir: MILESTONE_1_DIR,
          exam: 'ccar-f',
          releaseId: 'rel-demof-hidden-1',
          namespace: 'ns-ccarf-conflict-1',
          databaseUrl: db.connectionString,
          releaseProfile: 'fixture_slice',
        })
      ).rejects.toThrow(ReleaseConflictError);
      await expect(
        publishRelease({
          dir: MILESTONE_1_DIR,
          exam: 'ccar-f',
          releaseId: 'rel-demof-hidden-1',
          namespace: 'ns-ccarf-conflict-1',
          databaseUrl: db.connectionString,
          releaseProfile: 'fixture_slice',
        })
      ).rejects.toThrow(/already exists for exam "demo-f"/i);

      // 6. Activate refuses omitted --exam for non-Architect release!
      await expect(
        activateRelease({
          releaseId: 'rel-demof-hidden-1',
          namespace: 'ns-demof-hidden-1',
          databaseUrl: db.connectionString,
          releaseProfile: 'hidden_course',
          pineconeAdapter: lessonOnly.pineconeAdapter,
          goldenQueries: lessonOnly.goldenQueries,
        })
      ).rejects.toThrow(/hidden_course.*forbidden|belongs to exam/i);

      await expect(
        activateRelease({
          releaseId: 'rel-demof-hidden-1',
          namespace: 'ns-demof-hidden-1',
          databaseUrl: db.connectionString,
          releaseProfile: 'fixture_slice',
        })
      ).rejects.toThrow(/belongs to exam "demo-f"/i);

      // 7. Activate with --exam demo-f upserts singleton_id = 90 with live_since = NULL
      const act1 = await activateRelease({
        exam: 'demo-f',
        releaseId: 'rel-demof-hidden-1',
        namespace: 'ns-demof-hidden-1',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        pineconeAdapter: lessonOnly.pineconeAdapter,
        goldenQueries: lessonOnly.goldenQueries,
        actor: 'ops@introspect.test',
        reason: 'Initial hidden preview activation',
      });
      expect(act1.ok).toBe(true);
      expect(act1.examId).toBe('demo-f');
      expect(act1.examFullName).toBe('Claude Certified Demo – Foundations');
      expect(act1.liveSince).toBeNull();

      const activeRow = await pool.query<{
        singleton_id: number;
        exam_id: string;
        content_release_id: string;
        live_since: Date | null;
      }>(`SELECT singleton_id, exam_id, content_release_id, live_since FROM active_release`);
      expect(activeRow.rows).toEqual([
        {
          singleton_id: 90,
          exam_id: 'demo-f',
          content_release_id: 'rel-demof-hidden-1',
          live_since: null,
        },
      ]);
    } finally {
      await pool.end();
      await db.drop();
      await lessonOnly.cleanup();
      await topicTestOnly.cleanup();
    }
  });

  it('enforces DB live-row guard and shell NODE_ENV/VERCEL_ENV guard across ccar-f (subset vs full/live) and non-Architect exams', async () => {
    const db = await createIsolatedTestDatabase('live_row_guard_205');
    const pool = new Pool({ connectionString: db.connectionString });
    const fullDemo = await createDemoFFixture({
      mode: 'full_scenario',
      namespace: 'ns-demof-guard',
      includeFingerprintsInPrivate: 'yaml',
    });
    const lessonDemo = await createDemoFFixture({
      mode: 'lesson_only',
      namespace: 'ns-demof-guard-h',
      includeFingerprintsInPrivate: 'none',
    });

    try {
      await runMigrations({ connectionString: db.connectionString });

      // 1. hidden_course is ALWAYS refused for ccar-f (publish & activate)
      await expect(
        publishRelease({
          dir: MILESTONE_1_DIR,
          exam: 'ccar-f',
          releaseId: 'rel-ccarf-hidden',
          namespace: 'ns-ccarf-hidden',
          databaseUrl: db.connectionString,
          releaseProfile: 'hidden_course',
        })
      ).rejects.toThrow(/hidden_course.*permanently forbidden/i);

      // 2. Shell NODE_ENV=production / VERCEL_ENV=production guard on fixture_slice preserved
      const prevVercelEnv = process.env.VERCEL_ENV;
      try {
        process.env.VERCEL_ENV = 'production';
        await expect(
          publishRelease({
            dir: MILESTONE_1_DIR,
            exam: 'ccar-f',
            releaseId: 'rel-ccarf-prod-shell',
            namespace: 'ns-ccarf-prod-shell',
            databaseUrl: db.connectionString,
            releaseProfile: 'fixture_slice',
          })
        ).rejects.toThrow(/forbidden in production/i);
      } finally {
        if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
        else process.env.VERCEL_ENV = prevVercelEnv;
      }

      // 3. fixture_slice for ccar-f ALLOWED over empty DB and over subset row 1
      await publishRelease({
        dir: MILESTONE_1_DIR,
        exam: 'ccar-f',
        releaseId: 'rel-ccarf-sub-1',
        namespace: 'ns-ccarf-sub-1',
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
      });
      await activateRelease({
        exam: 'ccar-f',
        releaseId: 'rel-ccarf-sub-1',
        namespace: 'ns-ccarf-sub-1',
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
      });
      // Second fixture_slice over subset row 1 STILL allowed!
      await publishRelease({
        dir: MILESTONE_1_DIR,
        exam: 'ccar-f',
        releaseId: 'rel-ccarf-sub-2',
        namespace: 'ns-ccarf-sub-2',
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
      });
      await activateRelease({
        exam: 'ccar-f',
        releaseId: 'rel-ccarf-sub-2',
        namespace: 'ns-ccarf-sub-2',
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
      });

      // 4. Mark row 1's course metadata_json syllabus_scope = 'full' -> fixture_slice REFUSED!
      await pool.query(
        `UPDATE courses
            SET metadata_json = jsonb_set(metadata_json, '{syllabus_scope}', '"full"'::jsonb)
          WHERE content_release_id = 'rel-ccarf-sub-2'`
      );
      await expect(
        publishRelease({
          dir: MILESTONE_1_DIR,
          exam: 'ccar-f',
          releaseId: 'rel-ccarf-blocked-full',
          namespace: 'ns-ccarf-blocked-full',
          databaseUrl: db.connectionString,
          releaseProfile: 'fixture_slice',
        })
      ).rejects.toThrow(/Refusing release profile "fixture_slice" for "ccar-f"/i);
      await expect(
        activateRelease({
          exam: 'ccar-f',
          releaseId: 'rel-ccarf-sub-1',
          namespace: 'ns-ccarf-sub-1',
          databaseUrl: db.connectionString,
          releaseProfile: 'fixture_slice',
        })
      ).rejects.toThrow(/Refusing release profile "fixture_slice" for "ccar-f"/i);

      // 5. Restore syllabus_scope = 'subset', set live_since = now() on row 1 -> fixture_slice REFUSED!
      await pool.query(
        `UPDATE courses
            SET metadata_json = jsonb_set(metadata_json, '{syllabus_scope}', '"subset"'::jsonb)
          WHERE content_release_id = 'rel-ccarf-sub-2'`
      );
      await pool.query(`UPDATE active_release SET live_since = now() WHERE singleton_id = 1`);
      await expect(
        publishRelease({
          dir: MILESTONE_1_DIR,
          exam: 'ccar-f',
          releaseId: 'rel-ccarf-blocked-live',
          namespace: 'ns-ccarf-blocked-live',
          databaseUrl: db.connectionString,
          releaseProfile: 'fixture_slice',
        })
      ).rejects.toThrow(/Refusing release profile "fixture_slice" for "ccar-f"/i);

      // 6. Non-Architect (demo-f): hidden_course & fixture_slice allowed while hidden,
      //    BOTH refused once live_since IS NOT NULL!
      await publishRelease({
        dir: fullDemo.publicDir,
        exam: 'demo-f',
        releaseId: 'rel-demof-live-1',
        namespace: 'ns-demof-guard',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        examContractOverride: fullDemo.contract,
        sampleFingerprints: fullDemo.sampleFingerprints,
        pineconeAdapter: fullDemo.pineconeAdapter,
        goldenQueries: fullDemo.goldenQueries,
        stepSources: fullDemo.stepSources,
      });
      await activateRelease({
        exam: 'demo-f',
        releaseId: 'rel-demof-live-1',
        namespace: 'ns-demof-guard',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        examContractOverride: fullDemo.contract,
        pineconeAdapter: fullDemo.pineconeAdapter,
        goldenQueries: fullDemo.goldenQueries,
      });
      // Also pre-publish a hidden lesson-only release while demo-f is still hidden
      await publishRelease({
        dir: lessonDemo.publicDir,
        exam: 'demo-f',
        releaseId: 'rel-demof-partial-pre',
        namespace: 'ns-demof-guard-h',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        pineconeAdapter: lessonDemo.pineconeAdapter,
        goldenQueries: lessonDemo.goldenQueries,
        stepSources: lessonDemo.stepSources,
      });

      // Now open demo-f!
      const opened = await openCourse({
        exam: 'demo-f',
        reason: 'Launch demo-f for guard verification',
        actor: 'owner@introspect.test',
        databaseUrl: db.connectionString,
        examContractOverride: fullDemo.contract,
        pineconeAdapter: fullDemo.pineconeAdapter,
        goldenQueries: fullDemo.goldenQueries,
      });
      expect(opened.liveSince).not.toBeNull();

      // Both hidden_course and fixture_slice are now REFUSED on publish & activate for live demo-f!
      for (const forbiddenProfile of ['hidden_course', 'fixture_slice'] as const) {
        await expect(
          publishRelease({
            dir: lessonDemo.publicDir,
            exam: 'demo-f',
            releaseId: `rel-demof-blocked-${forbiddenProfile}`,
            namespace: 'ns-demof-guard-h',
            databaseUrl: db.connectionString,
            releaseProfile: forbiddenProfile,
            pineconeAdapter: lessonDemo.pineconeAdapter,
            goldenQueries: lessonDemo.goldenQueries,
            stepSources: lessonDemo.stepSources,
          })
        ).rejects.toThrow(new RegExp(`Refusing release profile "${forbiddenProfile}" for live exam "demo-f"`, 'i'));

        await expect(
          activateRelease({
            exam: 'demo-f',
            releaseId: 'rel-demof-partial-pre',
            namespace: 'ns-demof-guard-h',
            databaseUrl: db.connectionString,
            releaseProfile: forbiddenProfile,
            pineconeAdapter: lessonDemo.pineconeAdapter,
            goldenQueries: lessonDemo.goldenQueries,
          })
        ).rejects.toThrow(new RegExp(`Refusing release profile "${forbiddenProfile}" for live exam "demo-f"`, 'i'));
      }
    } finally {
      await pool.end();
      await db.drop();
      await fullDemo.cleanup();
      await lessonDemo.cleanup();
    }
  });

  it('exercises Scenario-enabled demo-f open-course (blocking gaps, extraOpenChecks hook, safe-aggregate redaction, --skip-latency-gate, live_since = now()), live re-activation, and hide-course', async () => {
    const db = await createIsolatedTestDatabase('demof_open_hide');
    const pool = new Pool({ connectionString: db.connectionString });
    const partial = await createDemoFFixture({
      mode: 'topic_test_only',
      namespace: 'ns-demof-partial',
      splitPrivateDir: true,
      includeFingerprintsInPrivate: 'yaml',
      includeSecretSentinel: true,
    });
    const fullV1 = await createDemoFFixture({
      mode: 'full_scenario',
      namespace: 'ns-demof-full-v1',
      versionLabel: 'demo-f-full-v1',
      includeFingerprintsInPrivate: 'yaml',
    });
    const fullV2 = await createDemoFFixture({
      mode: 'full_scenario',
      namespace: 'ns-demof-full-v2',
      versionLabel: 'demo-f-full-v2',
      includeFingerprintsInPrivate: 'yaml',
    });

    try {
      await runMigrations({ connectionString: db.connectionString });

      // 1. open-course & hide-course refuse ccar-f and unactivated exams
      await expect(
        openCourse({
          exam: 'ccar-f',
          reason: 'invalid',
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/permanently live/i);
      await expect(
        hideCourse({
          exam: 'ccar-f',
          reason: 'invalid',
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/permanently live/i);
      await expect(
        openCourse({
          exam: 'ccdv-f',
          reason: 'not yet activated',
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/not activated/i);

      // 2. Publish & activate partial release -> open-course blocks with gaps + CLI auto-enables
      //    safe-aggregate when --private-dir is supplied and leaks ZERO private text!
      await publishRelease({
        dir: partial.publicDir,
        privateDir: partial.privateDir,
        exam: 'demo-f',
        releaseId: 'rel-demof-partial',
        namespace: 'ns-demof-partial',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        examContractOverride: partial.contract,
        pineconeAdapter: partial.pineconeAdapter,
        goldenQueries: partial.goldenQueries,
        stepSources: partial.stepSources,
      });
      await activateRelease({
        exam: 'demo-f',
        releaseId: 'rel-demof-partial',
        namespace: 'ns-demof-partial',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        examContractOverride: partial.contract,
        pineconeAdapter: partial.pineconeAdapter,
        goldenQueries: partial.goldenQueries,
      });

      const cliOpenFail = await runContentCliDetailed(
        [
          'open-course',
          '--exam',
          'demo-f',
          '--reason',
          'Attempt open on partial release',
          '--private-dir',
          partial.privateDir,
          '--database-url',
          db.connectionString,
          '--skip-latency-gate',
        ],
        {
          pineconeAdapter: partial.pineconeAdapter,
          goldenQueries: partial.goldenQueries,
          examContractOverride: partial.contract,
        }
      );
      expect(cliOpenFail.exitCode).toBe(1);
      expect(cliOpenFail.output).not.toContain(DEMO_F_PRIVATE_SECRET_SENTINEL);
      const parsedFail = JSON.parse(cliOpenFail.output) as Record<string, unknown>;
      expect(parsedFail.mode).toBe('safe_aggregate_only');
      expect(parsedFail.ok).toBe(false);
      assertNoSecretFields(parsedFail, 'openCourseCliFail');
      assertZeroSecretsSerialized(parsedFail, 'openCourseCliFail');

      // live_since MUST still be NULL
      const stillHidden = await pool.query<{ live_since: Date | null }>(
        `SELECT live_since FROM active_release WHERE exam_id = 'demo-f'`
      );
      expect(stillHidden.rows[0].live_since).toBeNull();

      // 3. Publish & activate complete Scenario-enabled demo-f release
      await publishRelease({
        dir: fullV1.publicDir,
        exam: 'demo-f',
        releaseId: 'rel-demof-full-v1',
        namespace: 'ns-demof-full-v1',
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        examContractOverride: fullV1.contract,
        sampleFingerprints: fullV1.sampleFingerprints,
        pineconeAdapter: fullV1.pineconeAdapter,
        goldenQueries: fullV1.goldenQueries,
        stepSources: fullV1.stepSources,
      });
      await activateRelease({
        exam: 'demo-f',
        releaseId: 'rel-demof-full-v1',
        namespace: 'ns-demof-full-v1',
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        examContractOverride: fullV1.contract,
        pineconeAdapter: fullV1.pineconeAdapter,
        goldenQueries: fullV1.goldenQueries,
      });

      // 4. Verify #207 extraOpenChecks extension hook can block open-course cleanly
      await expect(
        openCourse({
          exam: 'demo-f',
          reason: 'Blocked by #207 hook',
          databaseUrl: db.connectionString,
          examContractOverride: fullV1.contract,
          pineconeAdapter: fullV1.pineconeAdapter,
          goldenQueries: fullV1.goldenQueries,
          extraOpenChecks: async () => [
            {
              code: 'SHARED_LESSON_MISSING_EXAM_ANSWER',
              severity: 'blocker',
              category: 'structural_integrity',
              targetType: 'lesson',
              targetId: 'demof-lesson-1',
              message: 'Shared lesson missing exam_answer override for demo-f',
            },
          ],
        })
      ).rejects.toThrow(/SHARED_LESSON_MISSING_EXAM_ANSWER/);

      // 5. Passing open-course via CLI with --skip-latency-gate sets live_since = now()
      const cliOpenOk = await runContentCliDetailed(
        [
          'open-course',
          '--exam',
          'DEMO-F',
          '--reason',
          'All gates passed for demo-f launch',
          '--actor',
          'launch-ops@introspect.test',
          '--database-url',
          db.connectionString,
          '--skip-latency-gate',
        ],
        {
          pineconeAdapter: fullV1.pineconeAdapter,
          goldenQueries: fullV1.goldenQueries,
          examContractOverride: fullV1.contract,
        }
      );
      expect(cliOpenOk.exitCode).toBe(0);
      const openData = JSON.parse(cliOpenOk.output) as {
        ok: boolean;
        alreadyLive: boolean;
        liveSince: string;
        liveChangedBy: string;
        liveReason: string;
      };
      expect(openData.ok).toBe(true);
      expect(openData.alreadyLive).toBe(false);
      expect(openData.liveSince).toBeTruthy();
      expect(openData.liveChangedBy).toBe('launch-ops@introspect.test');
      expect(openData.liveReason).toBe('All gates passed for demo-f launch');

      // Calling open-course again is a clean no-op preserving live_since
      const noopOpen = await openCourse({
        exam: 'demo-f',
        reason: 'Second open call',
        databaseUrl: db.connectionString,
      });
      expect(noopOpen.alreadyLive).toBe(true);
      expect(noopOpen.liveSince).toBe(openData.liveSince);

      // 6. Re-activating a newer full_course release preserves live_since & supersedes only demo-f's prior release
      await publishRelease({
        dir: fullV2.publicDir,
        exam: 'demo-f',
        releaseId: 'rel-demof-full-v2',
        namespace: 'ns-demof-full-v2',
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        examContractOverride: fullV2.contract,
        sampleFingerprints: fullV2.sampleFingerprints,
        pineconeAdapter: fullV2.pineconeAdapter,
        goldenQueries: fullV2.goldenQueries,
        stepSources: fullV2.stepSources,
      });
      const actV2 = await activateRelease({
        exam: 'demo-f',
        releaseId: 'rel-demof-full-v2',
        namespace: 'ns-demof-full-v2',
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        examContractOverride: fullV2.contract,
        pineconeAdapter: fullV2.pineconeAdapter,
        goldenQueries: fullV2.goldenQueries,
      });
      expect(actV2.liveSince).toBe(openData.liveSince);
      const v1Status = await pool.query<{ status: string }>(
        `SELECT status FROM content_releases WHERE id = 'rel-demof-full-v1'`
      );
      expect(v1Status.rows[0].status).toBe('superseded');

      // 7. Create a learner with chosen_exam_id = 'demo-f' and an attempt, then run hide-course:
      //    clears live_since to NULL, records actor & reason, leaves active_release, chosen_exam_id, attempts & learner intact!
      const learnerRes = await pool.query<{ id: string }>(
        `INSERT INTO learners (workos_user_id, email, is_guest, chosen_exam_id)
         VALUES ('workos_student_demof', 'student-demof@introspect.test', FALSE, 'demo-f')
         RETURNING id`
      );
      const learnerId = learnerRes.rows[0].id;
      await pool.query(
        `INSERT INTO attempts (
           id, learner_id, form_id, form_kind, pinned_content_release_id, pinned_corpus_namespace, status
         ) VALUES (
           'att-hide-check-1', $1, 'demof-tt-1-end', 'topic_test',
           'rel-demof-full-v2', 'ns-demof-full-v2', 'in_progress'
         )`,
        [learnerId]
      );

      const hidden = await hideCourse({
        exam: 'demo-f',
        reason: 'Temporarily hiding for content patch',
        actor: 'ops-hide@introspect.test',
        databaseUrl: db.connectionString,
      });
      expect(hidden.ok).toBe(true);
      expect(hidden.alreadyHidden).toBe(false);
      expect(hidden.liveSince).toBeNull();
      expect(hidden.liveChangedBy).toBe('ops-hide@introspect.test');
      expect(hidden.liveReason).toBe('Temporarily hiding for content patch');

      // Verify learner, chosen_exam_id, active_release, and attempt are untouched!
      const afterHide = await pool.query<{
        chosen_exam_id: string;
        attempt_cnt: number;
        active_rel: string;
        live_since: Date | null;
      }>(
        `SELECT l.chosen_exam_id,
                (SELECT COUNT(*)::int FROM attempts WHERE learner_id = l.id) AS attempt_cnt,
                ar.content_release_id AS active_rel,
                ar.live_since
           FROM learners l
           JOIN active_release ar ON ar.exam_id = 'demo-f'
          WHERE l.id = $1`,
        [learnerId]
      );
      expect(afterHide.rows[0]).toEqual({
        chosen_exam_id: 'demo-f',
        attempt_cnt: 1,
        active_rel: 'rel-demof-full-v2',
        live_since: null,
      });

      // Second hide-course is a clean no-op
      const noopHide = await hideCourse({
        exam: 'demo-f',
        reason: 'Already hidden',
        databaseUrl: db.connectionString,
      });
      expect(noopHide.alreadyHidden).toBe(true);
    } finally {
      await pool.end();
      await db.drop();
      await partial.cleanup();
      await fullV1.cleanup();
      await fullV2.cleanup();
    }
  });

  it('enforces per-exam rollback (2+ rows require --exam, exam-scoped history, cross-exam refusal, and pre-open rollback floor)', async () => {
    const db = await createIsolatedTestDatabase('per_exam_rollback_205');
    const pool = new Pool({ connectionString: db.connectionString });
    const preOpen = await createDemoFFixture({
      mode: 'lesson_only',
      namespace: 'ns-demof-pre',
      versionLabel: 'demo-f-pre',
      includeFingerprintsInPrivate: 'none',
    });
    const opening = await createDemoFFixture({
      mode: 'full_scenario',
      namespace: 'ns-demof-open',
      versionLabel: 'demo-f-open',
      includeFingerprintsInPrivate: 'yaml',
    });
    const postOpen1 = await createDemoFFixture({
      mode: 'full_scenario',
      namespace: 'ns-demof-post1',
      versionLabel: 'demo-f-post1',
      includeFingerprintsInPrivate: 'yaml',
    });
    const postOpen2 = await createDemoFFixture({
      mode: 'full_scenario',
      namespace: 'ns-demof-post2',
      versionLabel: 'demo-f-post2',
      includeFingerprintsInPrivate: 'yaml',
    });

    try {
      await runMigrations({ connectionString: db.connectionString });

      // 1. Seed 2 ccar-f fixture releases (1 row in active_release) -> omitted --exam defaults to ccar-f!
      await publishRelease({
        dir: MILESTONE_1_DIR,
        exam: 'ccar-f',
        releaseId: 'rel-ccarf-1',
        namespace: 'ns-ccarf-1',
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
      });
      await activateRelease({
        exam: 'ccar-f',
        releaseId: 'rel-ccarf-1',
        namespace: 'ns-ccarf-1',
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
      });
      await publishRelease({
        dir: MILESTONE_1_DIR,
        exam: 'ccar-f',
        releaseId: 'rel-ccarf-2',
        namespace: 'ns-ccarf-2',
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
      });
      await activateRelease({
        exam: 'ccar-f',
        releaseId: 'rel-ccarf-2',
        namespace: 'ns-ccarf-2',
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
      });

      const singleRowRb = await rollbackRelease({
        databaseUrl: db.connectionString,
        reason: 'Single-row default ccar-f rollback',
      });
      expect(singleRowRb.examId).toBe('ccar-f');
      expect(singleRowRb.active.contentReleaseId).toBe('rel-ccarf-1');

      // 2. Publish & activate pre-open hidden demo-f, then opening demo-f -> now 2 rows exist in active_release!
      await publishRelease({
        dir: preOpen.publicDir,
        exam: 'demo-f',
        releaseId: 'rel-demof-pre',
        namespace: 'ns-demof-pre',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        pineconeAdapter: preOpen.pineconeAdapter,
        goldenQueries: preOpen.goldenQueries,
        stepSources: preOpen.stepSources,
      });
      await activateRelease({
        exam: 'demo-f',
        releaseId: 'rel-demof-pre',
        namespace: 'ns-demof-pre',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        pineconeAdapter: preOpen.pineconeAdapter,
        goldenQueries: preOpen.goldenQueries,
      });

      // With 2+ active_release rows, rollback without --exam MUST fail!
      await expect(
        rollbackRelease({ databaseUrl: db.connectionString })
      ).rejects.toThrow(/requires --exam/i);

      // Cross-exam --to-release-id MUST fail!
      await expect(
        rollbackRelease({
          exam: 'demo-f',
          toReleaseId: 'rel-ccarf-1',
          namespace: 'ns-ccarf-1',
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/belongs to exam "ccar-f"/i);

      // Activate opening full release, open demo-f, then activate postOpen1 & postOpen2
      await publishRelease({
        dir: opening.publicDir,
        exam: 'demo-f',
        releaseId: 'rel-demof-open',
        namespace: 'ns-demof-open',
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        examContractOverride: opening.contract,
        sampleFingerprints: opening.sampleFingerprints,
        pineconeAdapter: opening.pineconeAdapter,
        goldenQueries: opening.goldenQueries,
        stepSources: opening.stepSources,
      });
      await activateRelease({
        exam: 'demo-f',
        releaseId: 'rel-demof-open',
        namespace: 'ns-demof-open',
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        examContractOverride: opening.contract,
        pineconeAdapter: opening.pineconeAdapter,
        goldenQueries: opening.goldenQueries,
      });

      await openCourse({
        exam: 'demo-f',
        reason: 'Open demo-f on rel-demof-open',
        databaseUrl: db.connectionString,
        examContractOverride: opening.contract,
        pineconeAdapter: opening.pineconeAdapter,
        goldenQueries: opening.goldenQueries,
      });

      await publishRelease({
        dir: postOpen1.publicDir,
        exam: 'demo-f',
        releaseId: 'rel-demof-post1',
        namespace: 'ns-demof-post1',
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        examContractOverride: postOpen1.contract,
        sampleFingerprints: postOpen1.sampleFingerprints,
        pineconeAdapter: postOpen1.pineconeAdapter,
        goldenQueries: postOpen1.goldenQueries,
        stepSources: postOpen1.stepSources,
      });
      await activateRelease({
        exam: 'demo-f',
        releaseId: 'rel-demof-post1',
        namespace: 'ns-demof-post1',
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        examContractOverride: postOpen1.contract,
        pineconeAdapter: postOpen1.pineconeAdapter,
        goldenQueries: postOpen1.goldenQueries,
      });
      await publishRelease({
        dir: postOpen2.publicDir,
        exam: 'demo-f',
        releaseId: 'rel-demof-post2',
        namespace: 'ns-demof-post2',
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        examContractOverride: postOpen2.contract,
        sampleFingerprints: postOpen2.sampleFingerprints,
        pineconeAdapter: postOpen2.pineconeAdapter,
        goldenQueries: postOpen2.goldenQueries,
        stepSources: postOpen2.stepSources,
      });
      await activateRelease({
        exam: 'demo-f',
        releaseId: 'rel-demof-post2',
        namespace: 'ns-demof-post2',
        databaseUrl: db.connectionString,
        releaseProfile: 'full_course',
        examContractOverride: postOpen2.contract,
        pineconeAdapter: postOpen2.pineconeAdapter,
        goldenQueries: postOpen2.goldenQueries,
      });

      // 3. While live:
      //    - Rolling back to postOpen1 (post-open 'activate' with id > opening.id) SUCCEEDS!
      const rbPost1 = await rollbackRelease({
        exam: 'demo-f',
        databaseUrl: db.connectionString,
        reason: 'Rollback to postOpen1',
      });
      expect(rbPost1.active.contentReleaseId).toBe('rel-demof-post1');

      //    - Rolling back to rel-demof-open (opening pair) SUCCEEDS!
      const rbOpening = await rollbackRelease({
        exam: 'demo-f',
        databaseUrl: db.connectionString,
        reason: 'Rollback to opening release',
      });
      expect(rbOpening.active.contentReleaseId).toBe('rel-demof-open');

      //    - Rolling back to rel-demof-pre (strictly pre-open!) is REFUSED instructing hide-course first!
      await expect(
        rollbackRelease({
          exam: 'demo-f',
          databaseUrl: db.connectionString,
          reason: 'Should fail pre-open floor',
        })
      ).rejects.toThrow(/hide-course/i);

      await expect(
        rollbackRelease({
          exam: 'demo-f',
          toReleaseId: 'rel-demof-pre',
          namespace: 'ns-demof-pre',
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/hide-course/i);

      // Verify ccar-f row 1 was NEVER touched by any demo-f rollback!
      const ccarRow = await pool.query<{ content_release_id: string }>(
        `SELECT content_release_id FROM active_release WHERE singleton_id = 1`
      );
      expect(ccarRow.rows[0].content_release_id).toBe('rel-ccarf-1');

      // 4. After hide-course, rolling back to rel-demof-pre SUCCEEDS!
      await hideCourse({
        exam: 'demo-f',
        reason: 'Hide before pre-open rollback',
        databaseUrl: db.connectionString,
      });
      const rbPre = await rollbackRelease({
        exam: 'demo-f',
        toReleaseId: 'rel-demof-pre',
        namespace: 'ns-demof-pre',
        databaseUrl: db.connectionString,
      });
      expect(rbPre.active.contentReleaseId).toBe('rel-demof-pre');
    } finally {
      await pool.end();
      await db.drop();
      await preOpen.cleanup();
      await opening.cleanup();
      await postOpen1.cleanup();
      await postOpen2.cleanup();
    }
  });

  it('toggles preview-access by case/whitespace-insensitive non-guest email and refuses 0 or 2+ matches with zero writes', async () => {
    const db = await createIsolatedTestDatabase('preview_access_205');
    const pool = new Pool({ connectionString: db.connectionString });
    try {
      await runMigrations({ connectionString: db.connectionString });

      // Insert 1 non-guest + 1 guest with same email (guest MUST be ignored)
      const nonGuestRes = await pool.query<{ id: string }>(
        `INSERT INTO learners (workos_user_id, email, is_guest) VALUES ('workos_alice_1', 'Alice.Preview@Example.com', FALSE) RETURNING id`
      );
      const nonGuestId = nonGuestRes.rows[0].id;
      const guestRes = await pool.query<{ id: string }>(
        `INSERT INTO learners (workos_user_id, email, is_guest) VALUES ('workos_alice_guest', 'alice.preview@example.com', TRUE) RETURNING id`
      );
      const guestId = guestRes.rows[0].id;

      // Enable via CLI with mixed case + whitespace
      const cliOn = await runContentCliDetailed([
        'preview-access',
        '--email',
        '  ALICE.preview@example.COM  ',
        '--on',
        '--database-url',
        db.connectionString,
      ]);
      expect(cliOn.exitCode).toBe(0);
      const onData = JSON.parse(cliOn.output) as {
        learnerId: string;
        canOpenHiddenCourses: boolean;
      };
      expect(onData.learnerId).toBe(nonGuestId);
      expect(onData.canOpenHiddenCourses).toBe(true);

      // Guest stays false; non-guest is true
      const checkRows = await pool.query<{ id: string; can_open_hidden_courses: boolean }>(
        `SELECT id, can_open_hidden_courses FROM learners WHERE id IN ($1, $2)`,
        [nonGuestId, guestId]
      );
      expect(checkRows.rows.find((r) => r.id === nonGuestId)?.can_open_hidden_courses).toBe(true);
      expect(checkRows.rows.find((r) => r.id === guestId)?.can_open_hidden_courses).toBe(false);

      // Disable via --off
      const offRes = await setPreviewAccess({
        email: 'alice.preview@example.com',
        enabled: false,
        databaseUrl: db.connectionString,
      });
      expect(offRes.canOpenHiddenCourses).toBe(false);

      // 0 matches -> refused
      await expect(
        setPreviewAccess({
          email: 'nobody@example.com',
          enabled: true,
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/no non-guest learner matches/i);

      // 2+ non-guest rows matching LOWER(TRIM(email)) -> refused with ZERO writes!
      const dup1 = await pool.query<{ id: string }>(
        `INSERT INTO learners (workos_user_id, email, is_guest) VALUES ('workos_dup_1', 'DupUser@Example.com', FALSE) RETURNING id`
      );
      const dup2 = await pool.query<{ id: string }>(
        `INSERT INTO learners (workos_user_id, email, is_guest) VALUES ('workos_dup_2', ' dupuser@example.com ', FALSE) RETURNING id`
      );
      await expect(
        setPreviewAccess({
          email: 'dupuser@example.com',
          enabled: true,
          databaseUrl: db.connectionString,
        })
      ).rejects.toThrow(/2 non-guest learners match/i);
      const dupCheck = await pool.query<{ can_open_hidden_courses: boolean }>(
        `SELECT can_open_hidden_courses FROM learners WHERE id IN ($1, $2)`,
        [dup1.rows[0].id, dup2.rows[0].id]
      );
      expect(dupCheck.rows.every((r) => r.can_open_hidden_courses === false)).toBe(true);

      // CLI refuses missing or both --on/--off
      await expect(
        runContentCliDetailed([
          'preview-access',
          '--email',
          'alice.preview@example.com',
          '--database-url',
          db.connectionString,
        ])
      ).rejects.toThrow(/exactly one of --on or --off/i);
      await expect(
        runContentCliDetailed([
          'preview-access',
          '--email',
          'alice.preview@example.com',
          '--on',
          '--off',
          '--database-url',
          db.connectionString,
        ])
      ).rejects.toThrow(/exactly one of --on or --off/i);
    } finally {
      await pool.end();
      await db.drop();
    }
  });

  it('serializes interleaved concurrent Postgres transitions so activate racing open-course and live-profile guard never expose an ungated release or overwrite a live exam', async () => {
    const db = await createIsolatedTestDatabase('concurrent_lifecycle_205');
    const pool = new Pool({ connectionString: db.connectionString });
    const full1 = await createDemoFFixture({
      mode: 'full_scenario',
      namespace: 'ns-race-full1',
      versionLabel: 'race-full-1',
      includeFingerprintsInPrivate: 'yaml',
    });
    const full2 = await createDemoFFixture({
      mode: 'full_scenario',
      namespace: 'ns-race-full2',
      versionLabel: 'race-full-2',
      includeFingerprintsInPrivate: 'yaml',
    });
    const partialBad = await createDemoFFixture({
      mode: 'lesson_only',
      namespace: 'ns-race-partial',
      versionLabel: 'race-partial',
      includeFingerprintsInPrivate: 'none',
    });

    try {
      await runMigrations({ connectionString: db.connectionString });

      // Publish all 3 candidate releases while demo-f is hidden
      await publishRelease({
        dir: full1.publicDir,
        exam: 'demo-f',
        releaseId: 'rel-race-full1',
        namespace: 'ns-race-full1',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        examContractOverride: full1.contract,
        sampleFingerprints: full1.sampleFingerprints,
        pineconeAdapter: full1.pineconeAdapter,
        goldenQueries: full1.goldenQueries,
        stepSources: full1.stepSources,
      });
      await publishRelease({
        dir: full2.publicDir,
        exam: 'demo-f',
        releaseId: 'rel-race-full2',
        namespace: 'ns-race-full2',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        examContractOverride: full2.contract,
        sampleFingerprints: full2.sampleFingerprints,
        pineconeAdapter: full2.pineconeAdapter,
        goldenQueries: full2.goldenQueries,
        stepSources: full2.stepSources,
      });
      await publishRelease({
        dir: partialBad.publicDir,
        exam: 'demo-f',
        releaseId: 'rel-race-partial',
        namespace: 'ns-race-partial',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        pineconeAdapter: partialBad.pineconeAdapter,
        goldenQueries: partialBad.goldenQueries,
        stepSources: partialBad.stepSources,
      });

      // Activate full1 (hidden)
      await activateRelease({
        exam: 'demo-f',
        releaseId: 'rel-race-full1',
        namespace: 'ns-race-full1',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        examContractOverride: full1.contract,
        pineconeAdapter: full1.pineconeAdapter,
        goldenQueries: full1.goldenQueries,
      });

      // RACE A: `activate(partialBad)` races `open-course(full1)` between Gate 3 and the commit lock!
      // open-course MUST detect the concurrent activation, re-run gates on partialBad, FAIL closed,
      // and leave live_since = NULL (NEVER exposing partialBad as live!).
      let injectedPartialRace = false;
      await expect(
        openCourse({
          exam: 'demo-f',
          reason: 'Race test A',
          databaseUrl: db.connectionString,
          examContractOverride: full1.contract,
          pineconeAdapter: full1.pineconeAdapter,
          goldenQueries: full1.goldenQueries,
          onBeforeCommitLock: async (attempt) => {
            if (attempt === 0 && !injectedPartialRace) {
              injectedPartialRace = true;
              await activateRelease({
                exam: 'demo-f',
                releaseId: 'rel-race-partial',
                namespace: 'ns-race-partial',
                databaseUrl: db.connectionString,
                releaseProfile: 'hidden_course',
                pineconeAdapter: partialBad.pineconeAdapter,
                goldenQueries: partialBad.goldenQueries,
              });
            }
          },
        })
      ).rejects.toThrow(ReleaseGateError);

      const afterRaceA = await pool.query<{
        content_release_id: string;
        live_since: Date | null;
      }>(`SELECT content_release_id, live_since FROM active_release WHERE exam_id = 'demo-f'`);
      expect(afterRaceA.rows[0]).toEqual({
        content_release_id: 'rel-race-partial',
        live_since: null,
      });

      // RACE B: `activate(full2)` races `open-course(full1)` -> open-course retries from fresh gates
      //         and opens full2 with retriedCount === 1!
      await activateRelease({
        exam: 'demo-f',
        releaseId: 'rel-race-full1',
        namespace: 'ns-race-full1',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        examContractOverride: full1.contract,
        pineconeAdapter: full1.pineconeAdapter,
        goldenQueries: full1.goldenQueries,
      });
      // Combined adapter serving both full1 & full2 namespaces
      const combinedAdapter: PineconeTestAdapter = {
        fetchCoreLessonSources: (refs, opts) =>
          opts?.namespace === 'ns-race-full2'
            ? full2.pineconeAdapter.fetchCoreLessonSources(refs, opts)
            : full1.pineconeAdapter.fetchCoreLessonSources(refs, opts),
        searchDocs: (params) =>
          params.namespace === 'ns-race-full2'
            ? full2.pineconeAdapter.searchDocs(params)
            : full1.pineconeAdapter.searchDocs(params),
      };

      let injectedFull2Race = false;
      const raceBRes = await openCourse({
        exam: 'demo-f',
        reason: 'Race test B',
        databaseUrl: db.connectionString,
        examContractOverride: full1.contract,
        pineconeAdapter: combinedAdapter,
        goldenQueries: full1.goldenQueries,
        onBeforeCommitLock: async (attempt) => {
          if (attempt === 0 && !injectedFull2Race) {
            injectedFull2Race = true;
            await activateRelease({
              exam: 'demo-f',
              releaseId: 'rel-race-full2',
              namespace: 'ns-race-full2',
              databaseUrl: db.connectionString,
              releaseProfile: 'hidden_course',
              examContractOverride: full2.contract,
              pineconeAdapter: full2.pineconeAdapter,
              goldenQueries: full2.goldenQueries,
            });
          }
        },
      });
      expect(raceBRes.ok).toBe(true);
      expect(raceBRes.retriedCount).toBe(1);
      expect(raceBRes.active.contentReleaseId).toBe('rel-race-full2');
      expect(raceBRes.liveSince).not.toBeNull();

      // RACE C: Hide demo-f, then start `activate(partialBad, hidden_course)` while hidden;
      //         inside `onBeforeCommitLock`, `open-course(full2)` opens demo-f BEFORE activate acquires
      //         the exam advisory lock! activate MUST repeat the live-profile guard under the lock
      //         and REFUSE replacing the newly live release!
      await hideCourse({
        exam: 'demo-f',
        reason: 'Reset to hidden for Race C',
        databaseUrl: db.connectionString,
      });

      await expect(
        activateRelease({
          exam: 'demo-f',
          releaseId: 'rel-race-partial',
          namespace: 'ns-race-partial',
          databaseUrl: db.connectionString,
          releaseProfile: 'hidden_course',
          pineconeAdapter: partialBad.pineconeAdapter,
          goldenQueries: partialBad.goldenQueries,
          onBeforeCommitLock: async () => {
            await openCourse({
              exam: 'demo-f',
              reason: 'Interleaved open-course during hidden_course activate',
              databaseUrl: db.connectionString,
              examContractOverride: full2.contract,
              pineconeAdapter: full2.pineconeAdapter,
              goldenQueries: full2.goldenQueries,
            });
          },
        })
      ).rejects.toThrow(/Refusing release profile "hidden_course" for live exam "demo-f"/i);

      const afterRaceC = await pool.query<{
        content_release_id: string;
        live_since: Date | null;
      }>(`SELECT content_release_id, live_since FROM active_release WHERE exam_id = 'demo-f'`);
      expect(afterRaceC.rows[0].content_release_id).toBe('rel-race-full2');
      expect(afterRaceC.rows[0].live_since).not.toBeNull();
    } finally {
      await pool.end();
      await db.drop();
      await full1.cleanup();
      await full2.cleanup();
      await partialBad.cleanup();
    }
  });

  it('implements status JSON contract (CLI flag guard, row-1 live, DB-only openGaps, unregistered & flat-mock safe codes, and all rollbackSafeDeployFloor tiers including isolated items.pick_count)', async () => {
    const db = await createIsolatedTestDatabase('status_contract_205');
    const pool = new Pool({ connectionString: db.connectionString });
    const partialDemo = await createDemoFFixture({
      mode: 'topic_test_only',
      namespace: 'ns-status-partial',
      includeFingerprintsInPrivate: 'yaml',
      includeSecretSentinel: true,
    });
    const fullDemo = await createDemoFFixture({
      mode: 'full_scenario',
      namespace: 'ns-status-full',
      includeFingerprintsInPrivate: 'yaml',
    });
    const ccdvF = await createUnregisteredCcdvFFixture('ns-status-ccdvf');

    try {
      await runMigrations({ connectionString: db.connectionString });

      // 1. CLI status rejects --private-dir / --dir / --exam and accepts --database-url only
      await expect(
        runContentCliDetailed([
          'status',
          '--private-dir',
          partialDemo.privateDir,
          '--database-url',
          db.connectionString,
        ])
      ).rejects.toThrow(/status accepts only --database-url/i);
      await expect(
        runContentCliDetailed([
          'status',
          '--exam',
          'demo-f',
          '--database-url',
          db.connectionString,
        ])
      ).rejects.toThrow(/status accepts only --database-url/i);

      // 2. Empty DB + ccar-f row 1 (live_since = NULL) + learner chosen_exam_id='ccar-f' -> floor === 'any'
      await publishRelease({
        dir: MILESTONE_1_DIR,
        exam: 'ccar-f',
        releaseId: 'rel-status-ccarf',
        namespace: 'ns-status-ccarf',
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
      });
      await activateRelease({
        exam: 'ccar-f',
        releaseId: 'rel-status-ccarf',
        namespace: 'ns-status-ccarf',
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
      });
      const ccarLearner = await pool.query<{ id: string }>(
        `INSERT INTO learners (workos_user_id, email, is_guest, chosen_exam_id) VALUES ('workos_ccarf_1', 'ccarf@introspect.test', FALSE, 'ccar-f') RETURNING id`
      );

      // Activate hidden partial demo-f AND hidden unregistered ccdv-f
      await publishRelease({
        dir: partialDemo.publicDir,
        exam: 'demo-f',
        releaseId: 'rel-status-demof-partial',
        namespace: 'ns-status-partial',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        examContractOverride: partialDemo.contract,
        sampleFingerprints: partialDemo.sampleFingerprints,
        pineconeAdapter: partialDemo.pineconeAdapter,
        goldenQueries: partialDemo.goldenQueries,
        stepSources: partialDemo.stepSources,
      });
      await activateRelease({
        exam: 'demo-f',
        releaseId: 'rel-status-demof-partial',
        namespace: 'ns-status-partial',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        examContractOverride: partialDemo.contract,
        pineconeAdapter: partialDemo.pineconeAdapter,
        goldenQueries: partialDemo.goldenQueries,
      });
      await publishRelease({
        dir: ccdvF.dir,
        exam: 'ccdv-f',
        releaseId: 'rel-status-ccdvf',
        namespace: 'ns-status-ccdvf',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        examContractOverride: ccdvF.contract,
        pineconeAdapter: ccdvF.pineconeAdapter,
        goldenQueries: ccdvF.goldenQueries,
        stepSources: ccdvF.stepSources,
      });
      await activateRelease({
        exam: 'ccdv-f',
        releaseId: 'rel-status-ccdvf',
        namespace: 'ns-status-ccdvf',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        examContractOverride: ccdvF.contract,
        pineconeAdapter: ccdvF.pineconeAdapter,
        goldenQueries: ccdvF.goldenQueries,
      });

      // 3. CLI status WITHOUT examContractOverride:
      //    - Never throws even though ccdv-f has no contract & demo-f has flat-mock contract!
      //    - Zero Pinecone calls & zero private text leaked!
      const cliStatusRes = await runContentCliDetailed([
        'status',
        '--database-url',
        db.connectionString,
      ]);
      expect(cliStatusRes.exitCode).toBe(0);
      expect(cliStatusRes.output).not.toContain(DEMO_F_PRIVATE_SECRET_SENTINEL);
      const statusNoOverride = JSON.parse(cliStatusRes.output) as Awaited<
        ReturnType<typeof getReleaseStatus>
      >;
      expect(statusNoOverride.active?.contentReleaseId).toBe('rel-status-ccarf');
      expect(statusNoOverride.releases.length).toBeGreaterThanOrEqual(3);
      expect(statusNoOverride.history.length).toBeGreaterThanOrEqual(3);
      expect(statusNoOverride.rollbackSafeDeployFloor).toBe('any');

      const ccarEntry = statusNoOverride.exams.find((e) => e.examId === 'ccar-f')!;
      expect(ccarEntry.state).toBe('live'); // Row 1 ALWAYS live even with live_since = NULL!
      expect(ccarEntry.liveSince).toBeNull();
      expect(ccarEntry.openGaps).toBeNull();

      const ccdvEntry = statusNoOverride.exams.find((e) => e.examId === 'ccdv-f')!;
      expect(ccdvEntry.state).toBe('hidden');
      expect(ccdvEntry.openGaps?.readyToOpen).toBe(false);
      expect(ccdvEntry.openGaps?.blockerCountsByCode).toEqual({
        STATUS_UNREGISTERED_EXAM_CONTRACT: 1,
      });

      const demoFlatEntry = statusNoOverride.exams.find((e) => e.examId === 'demo-f')!;
      expect(demoFlatEntry.state).toBe('hidden');
      expect(demoFlatEntry.openGaps?.readyToOpen).toBe(false);
      expect(demoFlatEntry.openGaps?.blockerCountsByCode.GATE0_MISSING_PRIVATE_GRADED_BANK).toBe(1);
      expect(demoFlatEntry.openGaps?.blockerCountsByCode.GATE1_DOMAIN_COUNT_MISMATCH).toBe(1);
      expect(demoFlatEntry.openGaps?.blockerCountsByCode.GATE1_MOCK_EXAM_COUNT_MISMATCH).toBe(1);
      expect(demoFlatEntry.differingSharedLessonCopies).toEqual([]);

      const unactivatedEntry = statusNoOverride.exams.find((e) => e.examId === 'ccar-p')!;
      expect(unactivatedEntry.state).toBe('not_activated');
      expect(unactivatedEntry.active).toBeNull();

      // 4. Programmatic status WITH Scenario-enabled demo-f override shows concrete DB-only Gate 0/1/2/StepSource gaps
      const statusWithOverridePartial = await getReleaseStatus({
        databaseUrl: db.connectionString,
        examContractOverride: partialDemo.contract,
      });
      const demoGapsPartial = statusWithOverridePartial.exams.find((e) => e.examId === 'demo-f')!
        .openGaps!;
      expect(demoGapsPartial.readyToOpen).toBe(false);
      expect(demoGapsPartial.blockerCountsByCode.GATE0_MISSING_PRIVATE_GRADED_BANK).toBe(1);
      expect(demoGapsPartial.blockerCountsByCode.GATE1_MOCK_EXAM_COUNT_MISMATCH).toBe(1);
      expect(JSON.stringify(demoGapsPartial)).not.toContain(DEMO_F_PRIVATE_SECRET_SENTINEL);

      // Activate full Scenario-enabled demo-f (still hidden) -> DB-only openGaps reports readyToOpen === true!
      await publishRelease({
        dir: fullDemo.publicDir,
        exam: 'demo-f',
        releaseId: 'rel-status-demof-full',
        namespace: 'ns-status-full',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        examContractOverride: fullDemo.contract,
        sampleFingerprints: fullDemo.sampleFingerprints,
        pineconeAdapter: fullDemo.pineconeAdapter,
        goldenQueries: fullDemo.goldenQueries,
        stepSources: fullDemo.stepSources,
      });
      await activateRelease({
        exam: 'demo-f',
        releaseId: 'rel-status-demof-full',
        namespace: 'ns-status-full',
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        examContractOverride: fullDemo.contract,
        pineconeAdapter: fullDemo.pineconeAdapter,
        goldenQueries: fullDemo.goldenQueries,
      });

      const statusWithOverrideFull = await getReleaseStatus({
        databaseUrl: db.connectionString,
        examContractOverride: fullDemo.contract,
      });
      const demoFullEntry = statusWithOverrideFull.exams.find((e) => e.examId === 'demo-f')!;
      expect(demoFullEntry.openGaps?.readyToOpen).toBe(true);
      expect(demoFullEntry.openGaps?.blockerCount).toBe(0);
      expect(demoFullEntry.implicitRollbackTarget).toEqual({
        contentReleaseId: 'rel-status-demof-partial',
        pineconeNamespace: 'ns-status-partial',
      });

      // Verify DB-only openGaps detects missing stored lesson_step_sources without touching Pinecone!
      await pool.query(
        `DELETE FROM lesson_step_sources
          WHERE content_release_id = 'rel-status-demof-full'
            AND pinecone_namespace = 'ns-status-full'`
      );
      const statusMissingStepSources = await getReleaseStatus({
        databaseUrl: db.connectionString,
        examContractOverride: fullDemo.contract,
      });
      const demoMissingStepGaps = statusMissingStepSources.exams.find((e) => e.examId === 'demo-f')!
        .openGaps!;
      expect(demoMissingStepGaps.readyToOpen).toBe(false);
      expect(demoMissingStepGaps.blockerCountsByCode.GATE3_STEP_WITHOUT_SOURCES).toBeGreaterThan(0);

      // Restore step sources by re-publishing under a new release for the pick_count + open/hide checks below
      await pool.query(
        `INSERT INTO lesson_step_sources (
           content_release_id, pinecone_namespace, lesson_id, beat_id, rank, origin,
           section_key, doc_slug, doc_title, heading_path, citation_url,
           scope_status, corpus_version, closest_chunk_id, parts
         )
         SELECT 'rel-status-demof-full', 'ns-status-full', lesson_id, beat_id, rank, origin,
                section_key, doc_slug, doc_title, heading_path, citation_url,
                scope_status, corpus_version, closest_chunk_id, parts
           FROM lesson_step_sources
          WHERE content_release_id = 'rel-status-demof-partial'
            AND pinecone_namespace = 'ns-status-partial'`
      );

      // 5. All 3 'multi_exam' triggers independently raise floor from 'any' -> 'multi_exam'
      // 5a: learners.chosen_exam_id <> 'ccar-f'
      await pool.query(
        `UPDATE learners SET chosen_exam_id = 'demo-f' WHERE id = $1`,
        [ccarLearner.rows[0].id]
      );
      expect(
        (await getReleaseStatus({ databaseUrl: db.connectionString })).rollbackSafeDeployFloor
      ).toBe('multi_exam');
      await pool.query(
        `UPDATE learners SET chosen_exam_id = 'ccar-f' WHERE id = $1`,
        [ccarLearner.rows[0].id]
      );
      expect(
        (await getReleaseStatus({ databaseUrl: db.connectionString })).rollbackSafeDeployFloor
      ).toBe('any');

      // 5b: attempts pinned to non-ccar-f release
      const attRes = await pool.query<{ id: string }>(
        `INSERT INTO attempts (
           id, learner_id, form_id, form_kind, pinned_content_release_id, pinned_corpus_namespace, status
         ) VALUES (
           'att-floor-check-1', $1, 'demof-tt-1-end', 'topic_test',
           'rel-status-demof-full', 'ns-status-full', 'in_progress'
         ) RETURNING id`,
        [ccarLearner.rows[0].id]
      );
      expect(
        (await getReleaseStatus({ databaseUrl: db.connectionString })).rollbackSafeDeployFloor
      ).toBe('multi_exam');
      await pool.query(`DELETE FROM attempts WHERE id = $1`, [attRes.rows[0].id]);
      expect(
        (await getReleaseStatus({ databaseUrl: db.connectionString })).rollbackSafeDeployFloor
      ).toBe('any');

      // 5c: tutor_sessions pinned to non-ccar-f release
      const tsRes = await pool.query<{ id: string }>(
        `INSERT INTO tutor_sessions (
           id, learner_id, session_kind, lesson_id, pinned_content_release_id, pinned_corpus_namespace
         ) VALUES (
           'ts-floor-check-1', $1, 'lesson', 'demof-lesson-1',
           'rel-status-demof-full', 'ns-status-full'
         ) RETURNING id`,
        [ccarLearner.rows[0].id]
      );
      expect(
        (await getReleaseStatus({ databaseUrl: db.connectionString })).rollbackSafeDeployFloor
      ).toBe('multi_exam');
      await pool.query(`DELETE FROM tutor_sessions WHERE id = $1`, [tsRes.rows[0].id]);
      expect(
        (await getReleaseStatus({ databaseUrl: db.connectionString })).rollbackSafeDeployFloor
      ).toBe('any');

      // 6. Isolated items.pick_count test covering ALL 4 sub-cases from Comment 1 §3!
      //    Migration 0038 adds nullable items.pick_count (NULL on single-answer items, 2 or 3 on
      //    multi-response items). Case 1 (all single-answer items -> pick_count IS NULL -> 'any')
      //    is already verified above.

      //    Case 2: Hidden active release containing an item with pick_count = 2 -> 'multi_response'
      await pool.query(
        `UPDATE items
            SET pick_count = 2
          WHERE content_release_id = 'rel-status-demof-full'
            AND item_id = 'demof-q-tt1-01'`
      );
      expect(
        (await getReleaseStatus({ databaseUrl: db.connectionString })).rollbackSafeDeployFloor
      ).toBe('multi_response');

      //    Post-#221 Gate 2 also rejects raw DB-tampered pick_count on openCourse; restore clean
      //    single-answer state for openCourse, then re-tag pick_count = 2 before hide + rollback
      //    so Case 3 tests a historical pinned multi-response release.
      await pool.query(
        `UPDATE items
            SET pick_count = NULL
          WHERE content_release_id = 'rel-status-demof-full'
            AND item_id = 'demof-q-tt1-01'`
      );

      //    Case 3: Historical release with pick_count = 2 pinned by an attempt AFTER open -> hide -> rollback
      //            to single-answer release -> STILL 'multi_response'!
      const mrAttempt = await pool.query<{ id: string }>(
        `INSERT INTO attempts (
           id, learner_id, form_id, form_kind, pinned_content_release_id, pinned_corpus_namespace, status
         ) VALUES (
           'att-mr-floor-1', $1, 'demof-tt-1-end', 'topic_test',
           'rel-status-demof-full', 'ns-status-full', 'submitted'
         ) RETURNING id`,
        [ccarLearner.rows[0].id]
      );
      await openCourse({
        exam: 'demo-f',
        reason: 'Open before hide+rollback pick_count test',
        databaseUrl: db.connectionString,
        examContractOverride: fullDemo.contract,
        pineconeAdapter: fullDemo.pineconeAdapter,
        goldenQueries: fullDemo.goldenQueries,
      });
      // While live, implicitRollbackTarget respects the pre-open floor (pre-open partial is hidden from target)
      const statusWhileLive = await getReleaseStatus({ databaseUrl: db.connectionString });
      expect(
        statusWhileLive.exams.find((e) => e.examId === 'demo-f')?.implicitRollbackTarget
      ).toBeNull();

      await pool.query(
        `UPDATE items
            SET pick_count = 2
          WHERE content_release_id = 'rel-status-demof-full'
            AND item_id = 'demof-q-tt1-01'`
      );

      await hideCourse({
        exam: 'demo-f',
        reason: 'Hide before rollback to single-answer release',
        databaseUrl: db.connectionString,
      });
      await rollbackRelease({
        exam: 'demo-f',
        toReleaseId: 'rel-status-demof-partial',
        namespace: 'ns-status-partial',
        databaseUrl: db.connectionString,
      });
      expect(
        (await getReleaseStatus({ databaseUrl: db.connectionString })).rollbackSafeDeployFloor
      ).toBe('multi_response');

      //    Case 4: Inactive unreferenced release with pick_count = 2 (delete pinning attempt so
      //            rel-status-demof-full is neither active nor referenced by any attempt) -> stays BELOW 'multi_response'!
      await pool.query(`DELETE FROM attempts WHERE id = $1`, [mrAttempt.rows[0].id]);
      expect(
        (await getReleaseStatus({ databaseUrl: db.connectionString })).rollbackSafeDeployFloor
      ).toBe('any');
    } finally {
      await pool.end();
      await db.drop();
      await partialDemo.cleanup();
      await fullDemo.cleanup();
      await ccdvF.cleanup();
    }
  });

  it('proves constant query counts across 1-course vs 2-course databases (publish <= 30, activate <= 12 on 1 pool, active_release read constant)', async () => {
    const db = await createIsolatedTestDatabase('two_course_query_budget');
    const demoA = await createDemoFFixture({
      mode: 'full_scenario',
      namespace: 'ns-budget-demof-1',
      versionLabel: 'budget-demof-1',
      includeFingerprintsInPrivate: 'yaml',
    });
    const demoB = await createDemoFFixture({
      mode: 'full_scenario',
      namespace: 'ns-budget-demof-2',
      versionLabel: 'budget-demof-2',
      includeFingerprintsInPrivate: 'yaml',
    });

    try {
      await runMigrations({ connectionString: db.connectionString });

      // Measure 1-course DB (ccar-f only)
      const measurePublish = async (fn: () => Promise<unknown>) => {
        const spy = vi.spyOn(Client.prototype, 'query');
        try {
          spy.mockClear();
          await fn();
          return spy.mock.calls.length;
        } finally {
          spy.mockRestore();
        }
      };

      const measureActivate = async (fn: () => Promise<unknown>) => {
        const qSpy = vi.spyOn(Client.prototype, 'query');
        const pSpy = vi.spyOn(Pool.prototype, 'end');
        try {
          qSpy.mockClear();
          pSpy.mockClear();
          await fn();
          return { queries: qSpy.mock.calls.length, pools: pSpy.mock.calls.length };
        } finally {
          qSpy.mockRestore();
          pSpy.mockRestore();
        }
      };

      const ccarPub1Queries = await measurePublish(() =>
        publishRelease({
          dir: MILESTONE_1_DIR,
          exam: 'ccar-f',
          releaseId: 'rel-budget-ccarf-1',
          namespace: 'ns-budget-ccarf-1',
          databaseUrl: db.connectionString,
          releaseProfile: 'fixture_slice',
        })
      );
      const ccarAct1 = await measureActivate(() =>
        activateRelease({
          exam: 'ccar-f',
          releaseId: 'rel-budget-ccarf-1',
          namespace: 'ns-budget-ccarf-1',
          databaseUrl: db.connectionString,
          releaseProfile: 'fixture_slice',
        })
      );

      // Now add a second active course (demo-f) so DB holds 2 active courses!
      const demoPub1Queries = await measurePublish(() =>
        publishRelease({
          dir: demoA.publicDir,
          exam: 'demo-f',
          releaseId: 'rel-budget-demof-1',
          namespace: 'ns-budget-demof-1',
          databaseUrl: db.connectionString,
          releaseProfile: 'full_course',
          examContractOverride: demoA.contract,
          sampleFingerprints: demoA.sampleFingerprints,
          pineconeAdapter: demoA.pineconeAdapter,
          goldenQueries: demoA.goldenQueries,
          stepSources: demoA.stepSources,
        })
      );
      const demoAct1 = await measureActivate(() =>
        activateRelease({
          exam: 'demo-f',
          releaseId: 'rel-budget-demof-1',
          namespace: 'ns-budget-demof-1',
          databaseUrl: db.connectionString,
          releaseProfile: 'full_course',
          examContractOverride: demoA.contract,
          pineconeAdapter: demoA.pineconeAdapter,
          goldenQueries: demoA.goldenQueries,
        })
      );

      // Measure second publish & activate in the 2-course DB for BOTH exams
      const ccarPub2Queries = await measurePublish(() =>
        publishRelease({
          dir: MILESTONE_1_DIR,
          exam: 'ccar-f',
          releaseId: 'rel-budget-ccarf-2',
          namespace: 'ns-budget-ccarf-2',
          databaseUrl: db.connectionString,
          releaseProfile: 'fixture_slice',
        })
      );
      const ccarAct2 = await measureActivate(() =>
        activateRelease({
          exam: 'ccar-f',
          releaseId: 'rel-budget-ccarf-2',
          namespace: 'ns-budget-ccarf-2',
          databaseUrl: db.connectionString,
          releaseProfile: 'fixture_slice',
        })
      );

      const demoPub2Queries = await measurePublish(() =>
        publishRelease({
          dir: demoB.publicDir,
          exam: 'demo-f',
          releaseId: 'rel-budget-demof-2',
          namespace: 'ns-budget-demof-2',
          databaseUrl: db.connectionString,
          releaseProfile: 'full_course',
          examContractOverride: demoB.contract,
          sampleFingerprints: demoB.sampleFingerprints,
          pineconeAdapter: demoB.pineconeAdapter,
          goldenQueries: demoB.goldenQueries,
          stepSources: demoB.stepSources,
        })
      );
      const demoAct2 = await measureActivate(() =>
        activateRelease({
          exam: 'demo-f',
          releaseId: 'rel-budget-demof-2',
          namespace: 'ns-budget-demof-2',
          databaseUrl: db.connectionString,
          releaseProfile: 'full_course',
          examContractOverride: demoB.contract,
          pineconeAdapter: demoB.pineconeAdapter,
          goldenQueries: demoB.goldenQueries,
        })
      );

      // Budgets strictly respected AND constant between 1-course and 2-course databases!
      expect(ccarPub1Queries).toBeLessThanOrEqual(30);
      expect(ccarPub2Queries).toBeLessThanOrEqual(30);
      expect(ccarPub2Queries).toBe(ccarPub1Queries);

      expect(demoPub1Queries).toBeLessThanOrEqual(30);
      expect(demoPub2Queries).toBeLessThanOrEqual(30);
      expect(demoPub2Queries).toBe(demoPub1Queries);

      expect(ccarAct1.queries).toBeLessThanOrEqual(12);
      expect(ccarAct1.pools).toBe(1);
      expect(ccarAct2.queries).toBeLessThanOrEqual(12);
      expect(ccarAct2.pools).toBe(1);
      expect(ccarAct2.queries).toBe(ccarAct1.queries);

      expect(demoAct1.queries).toBeLessThanOrEqual(12);
      expect(demoAct1.pools).toBe(1);
      expect(demoAct2.queries).toBeLessThanOrEqual(12);
      expect(demoAct2.pools).toBe(1);
      expect(demoAct2.queries).toBe(demoAct1.queries);

      // Direct active_release read query count stays 1 regardless of number of active courses
      const checkPool = new Pool({ connectionString: db.connectionString });
      try {
        const readSpy = vi.spyOn(Client.prototype, 'query');
        try {
          readSpy.mockClear();
          const row1 = await checkPool.query(
            `SELECT content_release_id, pinecone_namespace FROM active_release WHERE singleton_id = 1`
          );
          const read1Count = readSpy.mock.calls.length;
          readSpy.mockClear();
          const demoRow = await checkPool.query(
            `SELECT content_release_id, pinecone_namespace FROM active_release WHERE exam_id = 'demo-f'`
          );
          const read2Count = readSpy.mock.calls.length;
          expect(row1.rows).toHaveLength(1);
          expect(demoRow.rows).toHaveLength(1);
          expect(read1Count).toBe(1);
          expect(read2Count).toBe(1);
        } finally {
          readSpy.mockRestore();
        }
      } finally {
        await checkPool.end();
      }
    } finally {
      await db.drop();
      await demoA.cleanup();
      await demoB.cleanup();
    }
  });

  it('reports STATUS_UNREGISTERED_EXAM_CONTRACT without throwing for an extra unregistered hidden active_release row and enforces stored step sources on non-ccar-f activation', async () => {
    const db = await createIsolatedTestDatabase('status_unreg_extra_205');
    const pool = new Pool({ connectionString: db.connectionString });
    const lessonDemo = await createDemoFFixture({
      mode: 'lesson_only',
      namespace: 'ns-demof-nostep',
      includeFingerprintsInPrivate: 'none',
    });

    try {
      await runMigrations({ connectionString: db.connectionString });

      // 1. Activate registered row 1 (ccar-f) so status also reports registered exams alongside the extra row
      await publishRelease({
        dir: MILESTONE_1_DIR,
        exam: 'ccar-f',
        releaseId: 'rel-extra-ccarf',
        namespace: 'ns-extra-ccarf',
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
      });
      await activateRelease({
        exam: 'ccar-f',
        releaseId: 'rel-extra-ccarf',
        namespace: 'ns-extra-ccarf',
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
      });

      // 2. Insert an extra unregistered hidden active_release row (exam_id = 'abcd-f', matching 0033's format check)
      await pool.query(
        `INSERT INTO content_releases (id, exam_id, manifest_hash, version_label, manifest_json)
         VALUES ('rel-extra-abcdf', 'abcd-f', 'sha256_extra_abcdf', 'v1.0-abcdf', '{}'::jsonb)`
      );
      await pool.query(
        `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version)
         VALUES ('rel-extra-abcdf', 'abcd-f-v1.0', 'Unregistered Future Exam', 'abcd-f', '1.0')`
      );
      await pool.query(
        `INSERT INTO release_pairs (content_release_id, pinecone_namespace)
         VALUES ('rel-extra-abcdf', 'ns-extra-abcdf')`
      );
      await pool.query(
        `INSERT INTO active_release (singleton_id, exam_id, content_release_id, pinecone_namespace, live_since)
         VALUES (91, 'abcd-f', 'rel-extra-abcdf', 'ns-extra-abcdf', NULL)`
      );

      const status = await getReleaseStatus({ databaseUrl: db.connectionString });
      expect(status.ok).toBe(true);
      expect(status.active?.contentReleaseId).toBe('rel-extra-ccarf');

      const ccarEntry = status.exams.find((e) => e.examId === 'ccar-f')!;
      expect(ccarEntry.state).toBe('live');
      expect(ccarEntry.openGaps).toBeNull();

      const ccdvEntry = status.exams.find((e) => e.examId === 'ccdv-f')!;
      expect(ccdvEntry.state).toBe('not_activated');

      const extraEntry = status.exams.find((e) => e.examId === 'abcd-f')!;
      expect(extraEntry).toBeDefined();
      expect(extraEntry.liveRowId).toBe(91);
      expect(extraEntry.state).toBe('hidden');
      expect(extraEntry.active?.contentReleaseId).toBe('rel-extra-abcdf');
      expect(extraEntry.openGaps).toEqual({
        readyToOpen: false,
        blockerCount: 1,
        blockerCountsByCode: { STATUS_UNREGISTERED_EXAM_CONTRACT: 1 },
        blockerCountsByCategory: { release_inventory: 1 },
      });

      // 3. Non-ccar-f release published under fixture_slice without stepSources must NOT bypass
      //    Gate 3 checkStepSources when activated under hidden_course (legacy fallback is ccar-f only).
      await publishRelease({
        dir: lessonDemo.publicDir,
        exam: 'demo-f',
        releaseId: 'rel-demof-nostep',
        namespace: 'ns-demof-nostep',
        databaseUrl: db.connectionString,
        releaseProfile: 'fixture_slice',
      });

      await expect(
        activateRelease({
          exam: 'demo-f',
          releaseId: 'rel-demof-nostep',
          namespace: 'ns-demof-nostep',
          databaseUrl: db.connectionString,
          releaseProfile: 'hidden_course',
          pineconeAdapter: lessonDemo.pineconeAdapter,
          goldenQueries: lessonDemo.goldenQueries,
        })
      ).rejects.toThrow(/GATE3_STEP_WITHOUT_SOURCES/);
    } finally {
      await pool.end();
      await db.drop();
      await lessonDemo.cleanup();
    }
  });
});
