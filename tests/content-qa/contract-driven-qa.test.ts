import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';
import { stringify as stringifyYaml } from 'yaml';
import {
  getDefaultCcarFContract,
  getExamContract,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import { computeItemContentSha256, computeLessonBundleSha256 } from '@/lib/content/hash';
import {
  computeScenarioContentSha256,
  loadContentRelease,
  type LoadedContentRelease,
} from '@/lib/content/loader';
import {
  computeCanonicalSampleFingerprintsDigest,
  computeSampleFingerprintsReleaseBinding,
  createSampleFingerprint,
  detectDuplicateAndSampleMatches,
  getDefaultSampleFingerprintRelPaths,
  inferGuideLabelFromFingerprintPath,
  loadSampleFingerprintsFileWithMetadata,
  SampleFingerprintsFileSchema,
  validateCanonicalSampleFingerprints,
  type SampleQuestionFingerprint,
} from '@/lib/content/qa/fingerprints';
import {
  buildGuessingGateModeMapForRelease,
  buildTeachingStepGateModeMapForRelease,
  GUESSING_CHECK_MODE,
  LESSON_SET_IDS,
  lessonSetIdForExamDomain,
  MOCK_EXAM_FORM_IDS,
  resolveGateMode,
  TEACHING_STEP_CHECK_MODE,
  TOPIC_TEST_FORM_IDS,
  type QaGateMode,
} from '@/lib/content/qa/gate-config';
import {
  computeGuessingCapForSet,
  computeQuestionRandomLuck,
  DEFAULT_NON_CCAR_F_GUESSING_CAP,
  evaluateReleaseGuessingChecks,
  type GuessingQuestion,
} from '@/lib/content/qa/guessing-check';
import { evaluateReleaseGates } from '@/lib/content/qa/release-gates';
import {
  formatSafeAggregateDraftPrMarkdown,
  toSafeAggregateDraftPrReport,
} from '@/lib/content/qa/safe-aggregate';
import {
  scanSection17Exclusions,
  SECTION_17_EXCLUSION_PATTERNS,
} from '@/lib/content/qa/section17-scanner';
import {
  runDraftPrQaOnLoadedRelease,
  validateContentRelease,
} from '@/lib/content/qa/validator';
import { publishRelease } from '@/lib/content/release-cli';
import type {
  ApprovalsLedgerDocument,
  ContentApprovalDocument,
  LessonDocument,
  MockExamItemDocument,
  MockScenarioDocument,
  SourceRefInput,
  SyllabusDocument,
  TopicTestDocument,
  TopicTestItemDocument,
  WidgetAssetDocument,
} from '@/lib/content/schemas';
import { summarizeStepSources, type SelectedStepSources } from '@/lib/content/step-sources';
import { computeChunkSha256 } from '@/lib/lesson/citations';
import {
  DEMO_F_EXAM_GUIDE_PDF_URL,
  detectOutOfScopeSubtree,
} from '@/lib/lesson/official-urls';
import { runMigrations } from '@/lib/db/migrate';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import type { GoldenRetrievalQuery } from '@/lib/pinecone/golden-queries';
import {
  createInMemoryPineconeAdapter,
  type PineconeTestAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase } from '../helpers/pg-test-db';

function makeOpaqueOptionId(seed: string): string {
  const alphabet = 'bcdfghjkmnpqrstvwxyz23456789';
  const digest = crypto.createHash('sha256').update(seed).digest();
  let token = '';
  for (let i = 0; i < 8; i++) {
    token += alphabet[digest[i] % alphabet.length];
  }
  return `opt_${token}`;
}

function buildSampleFingerprints(prefix: string, count: number): SampleQuestionFingerprint[] {
  return Array.from({ length: count }, (_, idx) =>
    createSampleFingerprint(
      `${prefix}_sample_${String(idx + 1).padStart(2, '0')}`,
      `Synthetic ${prefix} exam guide sample stem number ${idx + 1} with unique token ${prefix}_anchor_tok_${idx + 701} for fingerprint scanning.`
    )
  );
}

function buildBalancedOptionSet(params: {
  seed: string;
  tag: string;
  biasLongest?: boolean;
}): {
  options: Array<{ option_id: string; text: string; distractor_flaw_type: 'wrong_scope_or_precedence' | null }>;
  correctOptionId: string;
} {
  const opt0 = makeOpaqueOptionId(`${params.seed}:0`);
  const opt1 = makeOpaqueOptionId(`${params.seed}:1`);
  const opt2 = makeOpaqueOptionId(`${params.seed}:2`);
  const opt3 = makeOpaqueOptionId(`${params.seed}:3`);

  if (params.biasLongest) {
    return {
      correctOptionId: opt0,
      options: [
        {
          option_id: opt0,
          text: `Validate ${params.tag} with strict deterministic runtime schema verification across all payloads in application code`,
          distractor_flaw_type: null,
        },
        {
          option_id: opt1,
          text: `Skip check ${params.tag}`,
          distractor_flaw_type: 'wrong_scope_or_precedence',
        },
        {
          option_id: opt2,
          text: `Defer check ${params.tag}`,
          distractor_flaw_type: 'wrong_scope_or_precedence',
        },
        {
          option_id: opt3,
          text: `Ignore rule ${params.tag}`,
          distractor_flaw_type: 'wrong_scope_or_precedence',
        },
      ],
    };
  }

  // Correct option in middle length tier with 0 joining punctuation;
  // distractors take shortest (opt1) and longest + punctuation (opt2), keeping all 4 strategies <= 25%.
  return {
    correctOptionId: opt0,
    options: [
      {
        option_id: opt0,
        text: `Apply strict schema check for ${params.tag} in code keeping clean state across normal runs`,
        distractor_flaw_type: null,
      },
      {
        option_id: opt1,
        text: `Repeat prose note for ${params.tag} keeping clean state across runs`,
        distractor_flaw_type: 'wrong_scope_or_precedence',
      },
      {
        option_id: opt2,
        text: `Set invented header toggle for ${params.tag} in runtime handler code, keeping clean state; logs (policy checked)`,
        distractor_flaw_type: 'wrong_scope_or_precedence',
      },
      {
        option_id: opt3,
        text: `Defer schema validation run for ${params.tag} in handler code, keeping clean state across fresh runs`,
        distractor_flaw_type: 'wrong_scope_or_precedence',
      },
    ],
  };
}

function toYaml(doc: unknown): string {
  return stringifyYaml(doc, { aliasDuplicateObjects: false });
}

const DISTINCT_STEM_SCENARIOS = [
  'billing invoice reconciliation service encounters partial timeout bursts while persisting ledger checkpoints',
  'clinical document intake pipeline drops malformed metadata headers whenever retry workers restart abruptly',
  'warehouse inventory dispatcher receives duplicate webhook payloads across regional edge proxies during failover',
  'shipping manifest parser truncates nested line arrays under high concurrency across stateless worker pods',
  'support triage router misclassifies urgent compliance tickets after stale cache snapshots expire overnight',
  'analytics ingestion daemon stalls on oversized JSON batches when downstream storage throttles write throughput',
  'developer CLI assistant emits invalid parameter names when local workspace configs override global defaults',
  'customer onboarding workflow skips verification callbacks after asynchronous queue consumers rebalance shards',
  'fraud screening gateway logs inconsistent risk scores when parallel model calls return unparsed prose fragments',
  'telemetry aggregation job duplicates hourly metrics after rolling container deployments drain in-flight connections',
];

function makeGradedItem(params: {
  itemId: string;
  slotId?: string | null;
  primaryTs: string;
  lessonId: string;
  beatId: string;
  sourceRef: SourceRefInput;
  stem?: string;
  biasLongest?: boolean;
  includeTeachingSteps?: boolean;
  difficulty?: 'foundational' | 'applied' | 'architectural';
  variantIndex?: number;
}): TopicTestItemDocument | MockExamItemDocument {
  const { options, correctOptionId } = buildBalancedOptionSet({
    seed: params.itemId,
    tag: params.itemId.replace(/-/g, '_'),
    biasLongest: params.biasLongest,
  });
  const vIdx = params.variantIndex ?? 0;
  const scenarioClause = DISTINCT_STEM_SCENARIOS[vIdx % DISTINCT_STEM_SCENARIOS.length];
  const uniqueToken = `case_${params.itemId.replace(/[^a-z0-9]/gi, '_')}_v${vIdx}`;

  const base = {
    item_id: params.itemId,
    content_version: 1,
    primary_task_statement_id: params.primaryTs,
    secondary_task_statement_ids: [] as string[],
    difficulty: params.difficulty ?? 'applied',
    stem_markdown:
      params.stem ??
      `In ${uniqueToken} (${params.primaryTs}), a ${scenarioClause}. Which engineering change fixes the failure cleanly?`,
    source_refs: [{ ...params.sourceRef }],
    ...(params.includeTeachingSteps !== false
      ? { teaching_steps: [{ lesson_id: params.lessonId, beat_id: params.beatId }] }
      : {}),
    status: 'active' as const,
    options: options.map((o) => ({
      option_id: o.option_id,
      text_markdown: o.text,
      distractor_flaw_type: o.distractor_flaw_type,
    })),
    answer_key: {
      correct_option_id: correctOptionId,
      per_option_rationales: Object.fromEntries(
        options.map((o) => [
          o.option_id,
          o.option_id === correctOptionId
            ? `Deterministic validation directly satisfies ${params.primaryTs}.`
            : `This alternative fails deterministic enforcement for ${params.primaryTs}.`,
        ])
      ),
      explanation_summary: `Enforce deterministic contract checks for ${params.primaryTs}.`,
      grading_source_refs: [{ ...params.sourceRef }],
    },
  };

  if (params.slotId !== undefined) {
    return { ...base, slot_id: params.slotId } as TopicTestItemDocument;
  }
  return base as MockExamItemDocument;
}

function makeConceptCheckAsset(params: {
  assetId: string;
  lessonId: string;
  beatId: string;
  taskStatementIds: string[];
  sourceRef: SourceRefInput;
  prompt?: string;
  biasLongest?: boolean;
  multiSelect?: { optionCount: number; pickCount: number; biasCorrectToLongest?: boolean };
}): WidgetAssetDocument {
  if (params.multiSelect) {
    const { optionCount, pickCount, biasCorrectToLongest } = params.multiSelect;
    const opts = Array.from({ length: optionCount }, (_, idx) => {
      const optionId = makeOpaqueOptionId(`${params.assetId}:ms:${idx}`);
      const isCorrect = idx < pickCount;
      // If biased, make the correct options the strictly longest ones so longest_option hits 100%;
      // otherwise put distractors at the longest & shortest extremes so longest/shortest score 0.
      const pad = biasCorrectToLongest
        ? isCorrect
          ? ' with extended deterministic validation clauses for production execution safety'
          : ' short'
        : isCorrect
          ? ' with checked request payload in code'
          : idx === pickCount
            ? ' with extended distractor payload in runtime handler code, keeping state; logs (checked)'
            : idx === optionCount - 1
              ? ' tiny'
              : ' with extra distractor payload in handler code, keeping state';
      return {
        option_id: optionId,
        label: `Choice ${idx + 1} for ${params.assetId}${pad}`,
        isCorrect,
      };
    });
    const correctIds = opts.filter((o) => o.isCorrect).map((o) => o.option_id);
    return {
      asset_id: params.assetId,
      lesson_id: params.lessonId,
      widget_kind: 'concept_check',
      title: `Multi-select check ${params.assetId}`,
      task_statement_ids: params.taskStatementIds,
      source_refs: [{ ...params.sourceRef }],
      check_id: `chk_${params.assetId}`,
      check_kind: 'multi_select',
      covers_beat_id: params.beatId,
      prompt_markdown:
        params.prompt ??
        `Select the ${pickCount} strict practices for ${params.assetId} in ${params.lessonId}.`,
      options: opts.map((o) => ({ option_id: o.option_id, label: o.label })),
      server_only: {
        correct_option_ids: correctIds,
        per_option_rationales: Object.fromEntries(
          opts.map((o) => [
            o.option_id,
            o.isCorrect
              ? `Correct multi-select requirement for ${params.assetId}.`
              : `Incorrect distractor for ${params.assetId}.`,
          ])
        ),
        explanation_summary: `Select all ${pickCount} required strict rules.`,
        grading_source_refs: [{ ...params.sourceRef }],
      },
    };
  }

  const { options, correctOptionId } = buildBalancedOptionSet({
    seed: params.assetId,
    tag: params.assetId,
    biasLongest: params.biasLongest,
  });
  return {
    asset_id: params.assetId,
    lesson_id: params.lessonId,
    widget_kind: 'concept_check',
    title: `Quiz ${params.assetId}`,
    task_statement_ids: params.taskStatementIds,
    source_refs: [{ ...params.sourceRef }],
    check_id: `chk_${params.assetId}`,
    check_kind: 'single_choice',
    covers_beat_id: params.beatId,
    prompt_markdown:
      params.prompt ??
      `Which strict practice applies for ${params.assetId} in ${params.lessonId}?`,
    options: options.map((o) => ({ option_id: o.option_id, label: o.text })),
    server_only: {
      correct_option_ids: [correctOptionId],
      per_option_rationales: Object.fromEntries(
        options.map((o) => [
          o.option_id,
          o.option_id === correctOptionId
            ? `Strict schema enforcement satisfies ${params.assetId}.`
            : `Alternative fails contract enforcement for ${params.assetId}.`,
        ])
      ),
      explanation_summary: `Apply strict rules for ${params.assetId}.`,
      grading_source_refs: [{ ...params.sourceRef }],
    },
  };
}

interface SyntheticExamReleaseOptions {
  examCode: string;
  guideVersion: string;
  syllabusScope: 'full' | 'subset';
  idPrefix: string; // e.g., 'demof-' or 'ccdvf-' or ''
  widgetPrefix: string; // e.g., 'demof_' or 'ccdvf_' or ''
  domainIds: string[];
  namespace?: string;
  splitPrivateDir?: boolean;
  lessonExtraText?: string;
  lessonSourceRef?: SourceRefInput;
  checkedFactOfficialUrl?: string;
  quizBiasLongestCount?: number;
  topicTestItemCount?: number;
  topicTestBiasLongestCount?: number;
  topicTestOmitTeachingStepCount?: number;
  mockExamItemCount?: number;
  mockExamDomainSplit?: Record<string, number>;
  mockExamBiasLongestCount?: number;
  mockExamOmitTeachingStepCount?: number;
  customQuizPrompt?: string;
  customTopicTestStem?: string;
  multiSelectQuizConfig?: { optionCount: number; pickCount: number; biasCorrectToLongest?: boolean; biasedCount?: number };
  ownFingerprintsFile?: { fileName: string; content: unknown };
  siblingFingerprintFiles?: Array<{ fileName: string; content: unknown }>;
  includeApprovals?: boolean;
}

async function buildSyntheticExamRelease(opts: SyntheticExamReleaseOptions): Promise<{
  rootDir: string;
  publicDir: string;
  privateDir: string;
  lessons: LessonDocument[];
  cleanup: () => Promise<void>;
}> {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), `introspect-210-${opts.examCode.toLowerCase()}-`));
  const publicDir = path.join(rootDir, 'public');
  const privateDir = opts.splitPrivateDir ? path.join(rootDir, 'private') : publicDir;

  await fs.mkdir(path.join(publicDir, 'lessons'), { recursive: true });
  await fs.mkdir(path.join(publicDir, 'assets'), { recursive: true });
  await fs.mkdir(path.join(privateDir, 'topic-tests'), { recursive: true });
  await fs.mkdir(path.join(privateDir, 'mock-exams', 'mock-1', 'scenarios'), { recursive: true });
  await fs.mkdir(path.join(privateDir, 'approvals'), { recursive: true });
  await fs.mkdir(path.join(privateDir, 'fingerprints'), { recursive: true });

  const normalizedExam = opts.examCode.toLowerCase();
  const isCcarF = normalizedExam === 'ccar-f';
  const defaultSourceRef: SourceRefInput = opts.lessonSourceRef ?? {
    ref_type: 'section_key',
    ref_value: 'platform/how-tool-use-works#tool-definitions',
    scope_constraint: 'standard',
  };
  const guideDocSlug =
    isCcarF ? 'exam-guide/ccar-f-v1.2' : `exam-guide/${normalizedExam}-v${opts.guideVersion}`;
  const defaultFactUrl =
    opts.checkedFactOfficialUrl ??
    'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works#tool-definitions';

  const weightBase = Math.floor(100 / opts.domainIds.length);
  const weightRem = 100 - weightBase * opts.domainIds.length;
  const examDomains = opts.domainIds.map((domainId, i) => ({
    domain_id: domainId,
    title: `Domain ${i + 1} (${domainId})`,
    weight_percent: weightBase + (i === 0 ? weightRem : 0),
    display_order: i + 1,
  }));

  const taskStatements = opts.domainIds.map((domainId, i) => ({
    task_statement_id: isCcarF ? `${i + 1}.1` : `${opts.idPrefix}ts-${i + 1}`,
    domain_id: domainId,
    title: `Task statement ${i + 1} for ${domainId}`,
    ...(isCcarF ? {} : { learner_label: `Building reliable workflows for ${domainId}` }),
    description: `Apply deterministic engineering practices for ${domainId}.`,
    exam_guide_version: opts.guideVersion,
    is_v1_2_addition: false,
    display_order: i + 1,
  }));

  const topics = opts.domainIds.map((domainId, i) => ({
    topic_id: isCcarF ? `topic-${i + 1}-1` : `${opts.idPrefix}topic-${i + 1}`,
    domain_id: domainId,
    title: `Topic ${i + 1} (${domainId})`,
    learner_title: `Learn topic ${i + 1}`,
    summary: `Core concepts for ${domainId}.`,
    task_statement_ids: [taskStatements[i].task_statement_id],
    display_order: i + 1,
  }));

  const syllabus: SyllabusDocument = {
    syllabus_scope: opts.syllabusScope,
    course_id: `${normalizedExam}-v${opts.guideVersion}`,
    title: `Synthetic ${opts.examCode} Course`,
    exam_code: opts.examCode,
    exam_guide_version: opts.guideVersion,
    summary: `Synthetic test syllabus for ${opts.examCode}.`,
    exam_domains: examDomains,
    task_statements: taskStatements,
    topics,
    out_of_scope_rules: isCcarF
      ? [
          {
            rule_id: 'sec17_third_party_cloud_providers',
            title: 'No third-party cloud providers',
            section_ref: '§17',
            description: 'Excluded from Architect Foundations.',
            redirect_concept: 'Focus on the direct Anthropic Messages API.',
            keywords: ['Bedrock'],
          },
        ]
      : [],
  };
  await fs.writeFile(path.join(publicDir, 'syllabus.yaml'), toYaml(syllabus), 'utf8');

  const lessons: LessonDocument[] = [];
  const allAssets: WidgetAssetDocument[] = [];
  const lessonRelPaths: string[] = [];
  const assetRelPaths: string[] = [];

  for (let i = 0; i < opts.domainIds.length; i++) {
    const topic = topics[i];
    const ts = taskStatements[i];
    const lessonId = isCcarF ? `topic-${i + 1}-1-lesson-1` : `${opts.idPrefix}lesson-${i + 1}`;
    const diagramId = `${opts.widgetPrefix}diag_${i + 1}`;
    const beatId = `step_${i + 1}_core`;
    const quizIds = [1, 2, 3].map((q) => `${opts.widgetPrefix}quiz_${i + 1}_${q}`);

    const diagram: WidgetAssetDocument = {
      asset_id: diagramId,
      lesson_id: lessonId,
      widget_kind: 'architecture_diagram',
      title: `Diagram ${i + 1}`,
      subtitle: 'Deterministic request flow',
      task_statement_ids: [ts.task_statement_id],
      source_refs: [defaultSourceRef],
      layout: 'dag_lr',
      nodes: [
        { id: 'n1', label: 'Request', detail: 'system + max_tokens', role: 'user' },
        { id: 'n2', label: 'Validator', detail: 'strict schema', role: 'tool' },
      ],
      edges: [{ from: 'n1', to: 'n2', label: 'checks', kind: 'data' }],
    };

    const quizzes = quizIds.map((qid, qIdx) => {
      const biasQuiz = i === 0 && qIdx < (opts.quizBiasLongestCount ?? 0);
      const ms = opts.multiSelectQuizConfig;
      return makeConceptCheckAsset({
        assetId: qid,
        lessonId,
        beatId,
        taskStatementIds: [ts.task_statement_id],
        sourceRef: defaultSourceRef,
        ...(i === 0 && qIdx === 0 && opts.customQuizPrompt ? { prompt: opts.customQuizPrompt } : {}),
        biasLongest: biasQuiz,
        ...(ms
          ? {
              multiSelect: {
                optionCount: ms.optionCount,
                pickCount: ms.pickCount,
                biasCorrectToLongest:
                  ms.biasCorrectToLongest && qIdx < (ms.biasedCount ?? 3),
              },
            }
          : {}),
      });
    });

    const extraText = i === 0 && opts.lessonExtraText ? ` ${opts.lessonExtraText}` : '';
    const lesson: LessonDocument = {
      lesson_id: lessonId,
      topic_id: topic.topic_id,
      title: `Lesson ${i + 1} for ${topic.topic_id}`,
      learner_title: `Build workflow ${i + 1}`,
      slug: lessonId,
      display_order: 1,
      is_lab: false,
      learning_goal: `Master deterministic design for ${topic.topic_id}.${extraText}`,
      summary: `Practical walkthrough for ${topic.topic_id}.`,
      task_statement_ids: [ts.task_statement_id],
      v1_2_flags: [],
      core_source_refs: [
        { ref_type: 'doc_slug', ref_value: guideDocSlug, scope_constraint: 'standard' },
        defaultSourceRef,
      ],
      out_of_scope_guardrails: [],
      checked_facts: [1, 2, 3].map((fIdx) => ({
        id: `fact_${i + 1}_${fIdx}`,
        wrong_belief: `Assuming prose replaces schema rule ${fIdx} in lesson ${i + 1}.`,
        fact: `Deterministic schema rule ${fIdx} governs lesson ${i + 1}.`,
        sources: [defaultSourceRef.ref_value],
        steps: [beatId],
        official_url: defaultFactUrl,
      })),
      teaching_beats: [
        {
          beat_id: beatId,
          title: `Inspect core design for ${topic.topic_id}`,
          target_concept: `Core contract behavior for ${ts.task_statement_id}.`,
          exam_traps: ['Relying on free-form prose instead of schema enforcement.'],
          check_goal: `Verify deterministic contract checks for ${ts.task_statement_id}.`,
          asset_ids: [diagramId],
          learner: {
            title: `Check core contract ${i + 1}`,
            explain: `Enforce strict schema checks in application code.${extraText}`,
            try_it: 'Trace each node from request assembly into strict schema validation.',
            opener: 'Why should schema validation run in application code?',
            starters: [
              'How does strict schema validation prevent drift?',
              'What happens when an optional field is missing?',
              'Why keep policy rules outside user input?',
            ],
          },
        },
      ],
      widget_asset_ids: [diagramId],
      quiz_asset_ids: quizIds,
    };

    lessons.push(lesson);
    allAssets.push(diagram, ...quizzes);

    const lRel = `lessons/${lessonId}.yaml`;
    lessonRelPaths.push(lRel);
    await fs.writeFile(path.join(publicDir, lRel), toYaml(lesson), 'utf8');
    for (const a of [diagram, ...quizzes]) {
      const aRel = `assets/${a.asset_id}.yaml`;
      assetRelPaths.push(aRel);
      await fs.writeFile(path.join(publicDir, aRel), toYaml(a), 'utf8');
    }
  }

  const privPrefix = opts.splitPrivateDir ? 'private:' : '';
  const topicTests: TopicTestDocument[] = [];
  const topicTestRelPaths: string[] = [];

  if ((opts.topicTestItemCount ?? 0) > 0) {
    const count = opts.topicTestItemCount!;
    const formId = isCcarF ? 'tt-1-1-end' : `${opts.idPrefix}tt-1-end`;
    const items: TopicTestItemDocument[] = Array.from({ length: count }, (_, idx) =>
      makeGradedItem({
        itemId: isCcarF
          ? `q-tt11-${String(idx + 1).padStart(2, '0')}`
          : `${opts.idPrefix}q-tt1-${String(idx + 1).padStart(2, '0')}`,
        slotId: isCcarF
          ? `slot-tt11-${String(idx + 1).padStart(2, '0')}`
          : `${opts.idPrefix}slot-tt1-${String(idx + 1).padStart(2, '0')}`,
        primaryTs: taskStatements[0].task_statement_id,
        lessonId: lessons[0].lesson_id,
        beatId: lessons[0].teaching_beats[0].beat_id,
        sourceRef: defaultSourceRef,
        ...(idx === 0 && opts.customTopicTestStem ? { stem: opts.customTopicTestStem } : {}),
        biasLongest: idx < (opts.topicTestBiasLongestCount ?? 0),
        includeTeachingSteps: idx >= (opts.topicTestOmitTeachingStepCount ?? 0),
        variantIndex: idx,
      }) as TopicTestItemDocument
    );
    const tt: TopicTestDocument = {
      form_id: formId,
      stable_form_id: formId,
      form_kind: 'topic_test',
      form_role: 'end_of_topic',
      topic_id: topics[0].topic_id,
      title: `Topic Test ${formId}`,
      slug: formId,
      display_order: 1,
      description: `Synthetic Topic Test ${formId}.`,
      items,
    };
    topicTests.push(tt);
    const rel = `topic-tests/${formId}.yaml`;
    await fs.writeFile(path.join(privateDir, rel), toYaml(tt), 'utf8');
    topicTestRelPaths.push(`${privPrefix}${rel}`);
  }

  const mockExamRelPaths: string[] = [];
  const scenarios: MockScenarioDocument[] = [];
  const flatMockItems: MockExamItemDocument[] = [];
  const totalMockItems =
    opts.mockExamDomainSplit
      ? Object.values(opts.mockExamDomainSplit).reduce((a, b) => a + b, 0)
      : (opts.mockExamItemCount ?? 0);

  if (totalMockItems > 0) {
    const formId = isCcarF ? 'mock-exam-1' : `${opts.idPrefix}mock-1`;
    const tsSequence: Array<{ tsId: string; lessonIdx: number }> = [];
    if (opts.mockExamDomainSplit) {
      for (const [domainId, count] of Object.entries(opts.mockExamDomainSplit)) {
        const dIdx = opts.domainIds.indexOf(domainId);
        const safeIdx = dIdx >= 0 ? dIdx : 0;
        for (let k = 0; k < count; k++) {
          tsSequence.push({ tsId: taskStatements[safeIdx].task_statement_id, lessonIdx: safeIdx });
        }
      }
    } else {
      for (let k = 0; k < totalMockItems; k++) {
        const dIdx = k % taskStatements.length;
        tsSequence.push({ tsId: taskStatements[dIdx].task_statement_id, lessonIdx: dIdx });
      }
    }

    const mockItems: MockExamItemDocument[] = tsSequence.map((entry, idx) => {
      const lesson = lessons[entry.lessonIdx];
      return makeGradedItem({
        itemId: isCcarF
          ? `q-m1-${String(idx + 1).padStart(3, '0')}`
          : `${opts.idPrefix}q-m1-${String(idx + 1).padStart(3, '0')}`,
        slotId: null,
        primaryTs: entry.tsId,
        lessonId: lesson.lesson_id,
        beatId: lesson.teaching_beats[0].beat_id,
        sourceRef: defaultSourceRef,
        biasLongest: idx < (opts.mockExamBiasLongestCount ?? 0),
        includeTeachingSteps: idx >= (opts.mockExamOmitTeachingStepCount ?? 0),
        variantIndex: idx,
        difficulty:
          idx % 10 < 2 ? 'foundational' : idx % 10 < 7 ? 'applied' : 'architectural',
      }) as MockExamItemDocument;
    });

    if (isCcarF) {
      const scen: MockScenarioDocument = {
        scenario_id: 'mock-1-s1',
        archetype: 'A1',
        title: `Scenario 1 for ${formId}`,
        body_markdown: 'Engineering team runs strict request and schema checks.',
        artifacts: [
          {
            artifact_id: 'art_s1_1',
            title: 'Pipeline Spec',
            kind: 'markdown',
            content: '- Strict JSON Schema validation\n- Safe retries',
          },
        ],
        source_refs: [{ ...defaultSourceRef }],
        display_order: 1,
        items: mockItems,
      };
      scenarios.push(scen);
      await fs.writeFile(
        path.join(privateDir, 'mock-exams', 'mock-1', 'scenarios', 's1.yaml'),
        toYaml(scen),
        'utf8'
      );
      const mockManifest = {
        form_id: formId,
        stable_form_id: formId,
        form_kind: 'mock_exam' as const,
        form_role: 'mock' as const,
        title: `Mock Exam ${formId}`,
        slug: formId,
        time_limit_seconds: 7200 as const,
        display_order: 1,
        description: `Scenario-based Mock Exam ${formId}.`,
        scenarios: ['scenarios/s1.yaml'],
      };
      await fs.writeFile(
        path.join(privateDir, 'mock-exams', 'mock-1', 'manifest.yaml'),
        toYaml(mockManifest),
        'utf8'
      );
    } else {
      flatMockItems.push(...mockItems);
      const mockManifest = {
        form_id: formId,
        stable_form_id: formId,
        form_kind: 'mock_exam' as const,
        form_role: 'mock' as const,
        title: `Mock Exam ${formId}`,
        slug: formId,
        time_limit_seconds: 7200 as const,
        display_order: 1,
        description: `Flat Mock Exam ${formId}.`,
        items: mockItems,
      };
      await fs.writeFile(
        path.join(privateDir, 'mock-exams', 'mock-1', 'manifest.yaml'),
        toYaml(mockManifest),
        'utf8'
      );
    }
    mockExamRelPaths.push(`${privPrefix}mock-exams/mock-1/manifest.yaml`);
  }

  const approvals: ContentApprovalDocument[] = [];
  if (opts.includeApprovals !== false) {
    const approvedAt = '2026-12-27T12:00:00Z';
    for (const l of lessons) {
      const lAssets = allAssets.filter((a) => a.lesson_id === l.lesson_id);
      approvals.push({
        target_type: 'lesson',
        target_id: l.lesson_id,
        content_sha256: computeLessonBundleSha256(l as Record<string, unknown>, lAssets),
        approved_by: 'reviewer@introspect.test',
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
          approved_by: 'reviewer@introspect.test',
          approved_at: approvedAt,
          blind_solve_status: 'agreed',
          blind_solver: 'solver@introspect.test',
          blind_solved_at: approvedAt,
          blind_solve_selected_option_id: item.answer_key.correct_option_id,
          adjudications: [],
        });
      }
    }
    for (const scen of scenarios) {
      approvals.push({
        target_type: 'scenario',
        target_id: scen.scenario_id,
        content_sha256: computeScenarioContentSha256(scen),
        approved_by: 'reviewer@introspect.test',
        approved_at: approvedAt,
        adjudications: [],
      });
      for (const item of scen.items) {
        approvals.push({
          target_type: 'item',
          target_id: item.item_id,
          content_sha256: computeItemContentSha256(item as Record<string, unknown>),
          approved_by: 'reviewer@introspect.test',
          approved_at: approvedAt,
          blind_solve_status: 'agreed',
          blind_solver: 'solver@introspect.test',
          blind_solved_at: approvedAt,
          blind_solve_selected_option_id: item.answer_key.correct_option_id,
          adjudications: [],
        });
      }
    }
    for (const item of flatMockItems) {
      approvals.push({
        target_type: 'item',
        target_id: item.item_id,
        content_sha256: computeItemContentSha256(item as Record<string, unknown>),
        approved_by: 'reviewer@introspect.test',
        approved_at: approvedAt,
        blind_solve_status: 'agreed',
        blind_solver: 'solver@introspect.test',
        blind_solved_at: approvedAt,
        blind_solve_selected_option_id: item.answer_key.correct_option_id,
        adjudications: [],
      });
    }
  }
  const ledger: ApprovalsLedgerDocument = { schema_version: 1, approvals };
  await fs.writeFile(
    path.join(privateDir, 'approvals', 'approvals.yaml'),
    toYaml(ledger),
    'utf8'
  );

  const writeFpFile = async (fileName: string, content: unknown) => {
    const fpPath = path.join(privateDir, 'fingerprints', fileName);
    const body = fileName.endsWith('.json')
      ? JSON.stringify(content, null, 2)
      : toYaml(content);
    await fs.writeFile(fpPath, body, 'utf8');
  };
  if (opts.ownFingerprintsFile) {
    await writeFpFile(opts.ownFingerprintsFile.fileName, opts.ownFingerprintsFile.content);
  }
  for (const sib of opts.siblingFingerprintFiles ?? []) {
    await writeFpFile(sib.fileName, sib.content);
  }

  const manifestObj = {
    schema_version: 1,
    version_label: `${normalizedExam}-210-v1`,
    pinecone_namespace: opts.namespace ?? `ns-${normalizedExam}-210`,
    corpus_version: '2026-12-27',
    syllabus: 'syllabus.yaml',
    lessons: lessonRelPaths,
    widget_assets: assetRelPaths,
    topic_tests: topicTestRelPaths,
    mock_exams: mockExamRelPaths,
    approvals: `${privPrefix}approvals/approvals.yaml`,
  };
  await fs.writeFile(
    path.join(publicDir, 'release-manifest.yaml'),
    toYaml(manifestObj),
    'utf8'
  );

  return {
    rootDir,
    publicDir,
    privateDir,
    lessons,
    cleanup: async () => {
      await fs.rm(rootDir, { recursive: true, force: true });
    },
  };
}

function buildDemoFPineconeFixtures(params: {
  namespace: string;
  extraChunks?: RetrievedChunk[];
}): {
  adapter: PineconeTestAdapter;
  goldenQueries: GoldenRetrievalQuery[];
} {
  const chunks: RetrievedChunk[] = [
    {
      id: 'chunk-demof-guide',
      score: 0.99,
      chunkText: 'DEMO-F Exam Guide v1.0 covers Messages API requests, streaming, tool schemas, and structured outputs.',
      docSlug: 'exam-guide/demo-f-v1.0',
      docTitle: 'DEMO-F Exam Guide v1.0',
      sectionKey: 'exam-guide/demo-f-v1.0#overview',
      headingPath: 'Exam Guide > Overview',
      citationUrl: `${DEMO_F_EXAM_GUIDE_PDF_URL}#page=1`,
      sourcePortal: 'exam_guide',
      examDomains: ['demof-d1'],
      taskStatements: ['demof-ts-1'],
      scopeStatus: 'official',
      productArea: 'anthropic-api',
      chunkIndex: 0,
      chunkCount: 1,
      docVersion: '2026-12-27',
      symbols: ['messages'],
    },
    {
      id: 'chunk-demof-tools',
      score: 0.98,
      chunkText: 'Define explicit tool schemas and return structured is_error tool results.',
      docSlug: 'platform/how-tool-use-works',
      docTitle: 'How Tool Use Works',
      sectionKey: 'platform/how-tool-use-works#tool-definitions',
      headingPath: 'Tool Use > Tool Definitions',
      citationUrl:
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works#tool-definitions',
      sourcePortal: 'platform.claude.com',
      examDomains: ['demof-d1'],
      taskStatements: ['demof-ts-1'],
      scopeStatus: 'official',
      productArea: 'anthropic-api',
      chunkIndex: 0,
      chunkCount: 1,
      docVersion: '2026-12-27',
      symbols: ['is_error'],
    },
    ...(params.extraChunks ?? []),
  ];

  const adapter = createInMemoryPineconeAdapter(chunks, { namespace: params.namespace });
  const goldenQueries: GoldenRetrievalQuery[] = [
    {
      id: 'demof_210_q1',
      query: 'How should tool definitions and is_error results be structured?',
      category: 'd2_tools_and_mcp',
      expectedDocSlugs: ['platform/how-tool-use-works'],
      expectedTerm: 'tool',
    },
  ];
  return { adapter, goldenQueries };
}

function buildStepSourcesForDemoLesson(params: {
  lessonId: string;
  beatId: string;
  docsDocSlug: string;
  docsSectionKey: string;
  docsUrl: string;
  docsText: string;
}): SelectedStepSources[] {
  const guideText = 'DEMO-F Exam Guide v1.0 objective overview.';
  return [
    {
      lessonId: params.lessonId,
      beatId: params.beatId,
      sources: [
        {
          rank: 1,
          origin: 'docs',
          sectionKey: params.docsSectionKey,
          docSlug: params.docsDocSlug,
          docTitle: 'Claude API Docs',
          headingPath: 'Docs > Section',
          citationUrl: params.docsUrl,
          scopeStatus: 'official',
          corpusVersion: '2026-12-27',
          closestChunkId: 'chunk-docs',
          parts: [
            {
              chunkId: 'chunk-docs',
              chunkIndex: 0,
              contentSha256: computeChunkSha256(params.docsText),
              citationUrl: params.docsUrl,
              text: params.docsText,
            },
          ],
        },
        {
          rank: 2,
          origin: 'exam_guide',
          sectionKey: 'exam-guide/demo-f-v1.0#overview',
          docSlug: 'exam-guide/demo-f-v1.0',
          docTitle: 'DEMO-F Exam Guide v1.0',
          headingPath: 'Exam Guide > Overview',
          citationUrl: `${DEMO_F_EXAM_GUIDE_PDF_URL}#page=1`,
          scopeStatus: 'official',
          corpusVersion: '2026-12-27',
          closestChunkId: 'chunk-demof-guide',
          parts: [
            {
              chunkId: 'chunk-demof-guide',
              chunkIndex: 0,
              contentSha256: computeChunkSha256(guideText),
              citationUrl: `${DEMO_F_EXAM_GUIDE_PDF_URL}#page=1`,
              text: guideText,
            },
          ],
        },
      ],
    },
  ];
}

describe('Ticket #210 — Section 1: Contract-driven off-limits scope scanner & Mock domain splits', () => {
  it('reads all 8 ccar-f text & 8 URL-subtree rules from server-only contract with exact IDs and keeps official-urls.ts zero-import', async () => {
    const ccarContract = getDefaultCcarFContract();
    const expectedTextRuleIds = [
      'sec17_third_party_cloud_providers',
      'sec17_voice_and_audio',
      'sec17_admin_enterprise_iam_sso_billing',
      'sec17_non_ccaf_exams',
      'sec17_streaming_and_sse',
      'sec17_vision_multimodal_computer_use',
      'sec17_embeddings_and_finetuning',
      'sec17_oauth_and_mcp_hosting',
    ];
    const expectedSubtreeRuleIds = [
      'sec17_third_party_cloud_providers',
      'sec17_voice_and_audio',
      'sec17_admin_enterprise_iam_sso_billing',
      'sec17_non_ccaf_exams',
      'sec17_streaming_and_sse',
      'sec17_vision_multimodal_computer_use',
      'sec17_embeddings_and_finetuning',
      'sec17_remote_mcp_hosting',
    ];

    expect(SECTION_17_EXCLUSION_PATTERNS).toBe(ccarContract.offLimitsPolicy.contentScannerPatterns);
    expect(SECTION_17_EXCLUSION_PATTERNS.map((r) => r.ruleId)).toEqual(expectedTextRuleIds);
    expect(ccarContract.offLimitsPolicy.excludedUrlSubtreeRules.map((r) => r.ruleId)).toEqual(
      expectedSubtreeRuleIds
    );

    // official-urls.ts must stay zero-import (client & server share it cleanly)
    const officialUrlsSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/lib/lesson/official-urls.ts'),
      'utf8'
    );
    expect(/^\s*import\s+/m.test(officialUrlsSrc)).toBe(false);

    // #211 Part 1: official-urls.ts removed ccar-f off-limits subtrees from Part 1 (only site-wide
    // authored_content_forbidden runs by default), while passing examScopedRules enforces exam subtrees
    const streamingUrl = 'https://platform.claude.com/docs/en/build-with-claude/streaming';
    expect(detectOutOfScopeSubtree(streamingUrl).excluded).toBe(false);
    expect(
      detectOutOfScopeSubtree(streamingUrl, undefined, {
        examScopedRules: ccarContract.offLimitsPolicy.excludedUrlSubtreeRules,
      }).excluded
    ).toBe(true);
    expect(detectOutOfScopeSubtree(streamingUrl, undefined, { examScopedRules: [] }).excluded).toBe(
      false
    );
    expect(
      detectOutOfScopeSubtree(
        'https://platform.claude.com/docs/en/answer_keys/secret.yaml',
        undefined,
        { examScopedRules: [] }
      )
    ).toMatchObject({ excluded: true, ruleId: 'authored_content_forbidden' });
  });

  it('passes streaming, vision, OAuth, embeddings, fine-tuning, Files API, and cloud copy on empty contracts across scanner, draft validator, and Gate 3 while keeping authored_content_forbidden active', async () => {
    const demoContract = getExamContract('demo-f', '1.0');
    expect(demoContract.offLimitsPolicy.contentScannerPatterns).toEqual([]);
    expect(demoContract.offLimitsPolicy.excludedUrlSubtreeRules).toEqual([]);

    const allEightExcludedProse = [
      'Stream events with text/event-stream, content_block_delta, message_delta, and SSE streaming.',
      'Process images with image_block, Vision API, computer_use, and Files API.',
      'Authenticate remote MCP servers with OAuth 2.0 and remote MCP server hosting.',
      'Build semantic search with text embeddings, vector database indexes, and fine-tuning.',
      'Deploy through Amazon Bedrock, Google Vertex AI, and Microsoft Foundry.',
      'Enable voice mode speech-to-text, enterprise SSO SAML SCIM billing rate limits, and ccar-p prep.',
      'Docs: https://platform.claude.com/docs/en/build-with-claude/streaming',
      'Docs: https://platform.claude.com/docs/en/build-with-claude/vision',
      'Docs: https://platform.claude.com/docs/en/build-with-claude/files-api',
      'Docs: https://platform.claude.com/docs/en/build-with-claude/embeddings',
      'Docs: https://platform.claude.com/docs/en/build-with-claude/amazon-bedrock',
      'Docs: https://platform.claude.com/docs/en/oauth/setup',
      'Docs: https://modelcontextprotocol.io/docs/remote-mcp-hosting',
    ].join(' ');

    // 1. Scanner call site: ccar-f blocks all 8 topics; demo-f empty contract passes all 8, still blocks authored_content_forbidden
    const ccarViolations = scanSection17Exclusions([
      { targetType: 'lesson', targetId: 'topic-1-1-lesson-1', field: 'explain', text: allEightExcludedProse },
    ]);
    expect(ccarViolations.length).toBeGreaterThanOrEqual(8);

    const demoViolations = scanSection17Exclusions(
      [{ targetType: 'lesson', targetId: 'demof-lesson-1', field: 'explain', text: allEightExcludedProse }],
      [],
      { contract: demoContract }
    );
    expect(demoViolations).toEqual([]);

    const authoredForbiddenScan = scanSection17Exclusions(
      [
        {
          targetType: 'lesson',
          targetId: 'demof-lesson-1',
          field: 'explain',
          text: 'Never link https://platform.claude.com/docs/en/answer_keys/mock-1.yaml here.',
        },
      ],
      [],
      { contract: demoContract }
    );
    expect(authoredForbiddenScan).toHaveLength(1);
    expect(authoredForbiddenScan[0].ruleId).toBe('authored_content_forbidden');

    // 2. Draft validator + 3. Gate 3 call sites on demo-f release containing streaming/Bedrock prose & streaming source_ref
    const streamingRef: SourceRefInput = {
      ref_type: 'section_key',
      ref_value: 'platform/streaming#sse-events',
      scope_constraint: 'standard',
    };
    const ns = 'ns-demof-empty-scope-210';
    const fixture = await buildSyntheticExamRelease({
      examCode: 'DEMO-F',
      guideVersion: '1.0',
      syllabusScope: 'subset',
      idPrefix: 'demof-',
      widgetPrefix: 'demof_',
      domainIds: ['demof-d1'],
      namespace: ns,
      lessonExtraText: allEightExcludedProse,
      lessonSourceRef: streamingRef,
      checkedFactOfficialUrl: 'https://platform.claude.com/docs/en/build-with-claude/streaming#sse-events',
    });

    try {
      const draftReport = await validateContentRelease({
        publicDir: fixture.publicDir,
        exam: 'demo-f',
      });
      expect(draftReport.blockers).toEqual([]);
      expect(draftReport.ok).toBe(true);

      // Gate 3 with contract allowing platform/streaming passes detectOutOfScopeSubtree with zero GATE3_OUT_OF_SCOPE_SOURCE_REF!
      const loaded = await loadContentRelease({ dir: fixture.publicDir, requireApprovals: false });
      const demoWithStreamingSlug: ExamContract = {
        ...demoContract,
        allowedDocSlugs: [...demoContract.allowedDocSlugs, 'platform/streaming'],
      };
      const { adapter, goldenQueries } = buildDemoFPineconeFixtures({
        namespace: ns,
        extraChunks: [
          {
            id: 'chunk-streaming',
            score: 0.99,
            chunkText: 'Streaming SSE emits content_block_delta and message_delta events over text/event-stream.',
            docSlug: 'platform/streaming',
            docTitle: 'Streaming Messages',
            sectionKey: 'platform/streaming#sse-events',
            headingPath: 'Streaming > SSE Events',
            // Keep citationUrl on a host/path accepted by pre-#211 `isAllowedOfficialUrl` in
            // `src/lib/pinecone/eval.ts` (#211 splits `isAllowedOfficialUrl`), while `docSlug` and
            // `sectionKey` (`platform/streaming#sse-events`) exercise Gate 3's contract-driven
            // `detectOutOfScopeSubtree` check directly.
            citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/overview#sse-events',
            sourcePortal: 'platform.claude.com',
            examDomains: ['demof-d1'],
            taskStatements: ['demof-ts-1'],
            scopeStatus: 'official',
            productArea: 'anthropic-api',
            chunkIndex: 0,
            chunkCount: 1,
            docVersion: '2026-12-27',
            symbols: ['content_block_delta'],
          },
        ],
      });
      const stepSources = buildStepSourcesForDemoLesson({
        lessonId: 'demof-lesson-1',
        beatId: 'step_1_core',
        docsDocSlug: 'platform/streaming',
        docsSectionKey: 'platform/streaming#sse-events',
        docsUrl: 'https://platform.claude.com/docs/en/build-with-claude/overview#sse-events',
        docsText: 'Streaming events emit content_block_delta and message_delta over SSE.',
      });

      const gateReport = await evaluateReleaseGates({
        loaded,
        namespace: ns,
        releaseProfile: 'hidden_course',
        examContractOverride: demoWithStreamingSlug,
        pineconeAdapter: adapter,
        goldenQueries,
        enforceLatencyGate: false,
        isAllowedUrl: () => true,
        stepSources: async () => summarizeStepSources(stepSources),
      });
      expect(gateReport.blockers).toEqual([]);
      expect(gateReport.ok).toBe(true);

      // Same release evaluated against ccar-f's URL-subtree rules MUST block platform/streaming in Gate 3
      const ccarSubtreeGate = await evaluateReleaseGates({
        loaded,
        namespace: ns,
        releaseProfile: 'hidden_course',
        examContractOverride: {
          ...demoWithStreamingSlug,
          offLimitsPolicy: getDefaultCcarFContract().offLimitsPolicy,
        },
        pineconeAdapter: adapter,
        goldenQueries,
        enforceLatencyGate: false,
        isAllowedUrl: () => true,
        stepSources: async () => summarizeStepSources(stepSources),
      });
      expect(
        ccarSubtreeGate.blockers.some(
          (b) =>
            b.code === 'GATE3_OUT_OF_SCOPE_SOURCE_REF' &&
            b.message.includes('sec17_streaming_and_sse')
        )
      ).toBe(true);

      // authored_content_forbidden MUST STILL block draft validator & Gate 3 even on empty contract!
      const loadedForbidden: LoadedContentRelease = {
        ...loaded,
        lessons: loaded.lessons.map((b) => ({
          ...b,
          lesson: {
            ...b.lesson,
            core_source_refs: [
              ...b.lesson.core_source_refs,
              {
                ref_type: 'section_key',
                ref_value: 'answer_keys/demo-f/demof-tt-1#secret',
                scope_constraint: 'standard',
              },
            ],
          },
        })),
      };
      const forbiddenDraft = runDraftPrQaOnLoadedRelease(loadedForbidden);
      expect(
        forbiddenDraft.blockers.some(
          (b) =>
            b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
            b.detail?.ruleId === 'authored_content_forbidden'
        )
      ).toBe(true);

      const forbiddenGate = await evaluateReleaseGates({
        loaded: loadedForbidden,
        namespace: ns,
        releaseProfile: 'hidden_course',
        examContractOverride: demoWithStreamingSlug,
        pineconeAdapter: adapter,
        goldenQueries,
        enforceLatencyGate: false,
        isAllowedUrl: () => true,
        stepSources: async () => [],
      });
      expect(
        forbiddenGate.blockers.some(
          (b) =>
            b.code === 'GATE3_OUT_OF_SCOPE_SOURCE_REF' &&
            b.message.includes('authored_content_forbidden')
        )
      ).toBe(true);

      // Custom non-empty contract rules ARE enforced across scanner, draft validator, and Gate 3!
      const customContract: ExamContract = {
        ...demoWithStreamingSlug,
        offLimitsPolicy: {
          ...demoWithStreamingSlug.offLimitsPolicy,
          contentScannerPatterns: [
            {
              ruleId: 'custom_forbidden_topic',
              reason: 'Synthetic forbidden phrase for contract DI test',
              pattern: /\btext\/event-stream\b/i,
            },
          ],
          excludedUrlSubtreeRules: [
            {
              ruleId: 'custom_forbidden_subtree',
              description: 'Synthetic forbidden subtree for contract DI test',
              pattern: /(?:^|\/)streaming(?:\/|#|$)/i,
            },
          ],
        },
      };
      const customDraft = runDraftPrQaOnLoadedRelease(loaded, {
        examContractOverride: customContract,
      });
      expect(
        customDraft.blockers.some(
          (b) =>
            b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
            b.detail?.ruleId === 'custom_forbidden_topic'
        )
      ).toBe(true);
      expect(
        customDraft.blockers.some(
          (b) =>
            b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
            b.detail?.ruleId === 'custom_forbidden_subtree'
        )
      ).toBe(true);

      const customGate = await evaluateReleaseGates({
        loaded,
        namespace: ns,
        releaseProfile: 'hidden_course',
        examContractOverride: customContract,
        pineconeAdapter: adapter,
        goldenQueries,
        enforceLatencyGate: false,
        isAllowedUrl: () => true,
        stepSources: async () => [],
      });
      expect(
        customGate.blockers.some(
          (b) =>
            b.code === 'GATE3_OUT_OF_SCOPE_SOURCE_REF' &&
            b.message.includes('custom_forbidden_subtree')
        )
      ).toBe(true);
    } finally {
      await fixture.cleanup();
    }
  });

  it('falls back on contract-less registered production exams (ccdv-f) in publicOnly/subset draft validation while failing closed in releaseMode and Gate 0', async () => {
    const ccdvFullPublic = await buildSyntheticExamRelease({
      examCode: 'CCDV-F',
      guideVersion: '1.0',
      syllabusScope: 'full',
      idPrefix: 'ccdvf-',
      widgetPrefix: 'ccdvf_',
      domainIds: ['ccdvf-d1'],
      // Streaming & Bedrock prose should pass empty off-limits fallback
      lessonExtraText: 'Use text/event-stream SSE streaming and Amazon Bedrock safely.',
      // 1 of 3 quizzes biased longest -> 33.3% > 30% non-Architect cap, MUST warn (not block!) in contract-less non-release fallback
      quizBiasLongestCount: 1,
    });
    const ccdvSubset = await buildSyntheticExamRelease({
      examCode: 'CCDV-F',
      guideVersion: '1.0',
      syllabusScope: 'subset',
      idPrefix: 'ccdvf-',
      widgetPrefix: 'ccdvf_',
      domainIds: ['ccdvf-d1'],
      lessonExtraText: 'Use OAuth 2.0, Vision API, and Google Vertex AI.',
      quizBiasLongestCount: 1,
    });

    try {
      // 1. publicOnly draft validation on full-syllabus contract-less ccdv-f succeeds with empty off-limits + non-Architect 30% cap in warning mode
      const pubOnlyReport = await validateContentRelease({
        publicDir: ccdvFullPublic.publicDir,
        exam: 'ccdv-f',
        publicOnly: true,
      });
      expect(pubOnlyReport.blockers).toEqual([]);
      expect(pubOnlyReport.ok).toBe(true);
      expect(
        pubOnlyReport.warnings.some(
          (w) =>
            w.code === 'GUESSING_CHECK_LESSON_SET_EXCEEDED' &&
            w.targetId === 'lessons_ccdvf-d1' &&
            w.detail?.limitRate === 0.3
        )
      ).toBe(true);

      // 2. subset non-release draft validation ALSO falls back cleanly
      const subsetReport = await validateContentRelease({
        publicDir: ccdvSubset.publicDir,
        exam: 'ccdv-f',
      });
      expect(subsetReport.blockers).toEqual([]);
      expect(subsetReport.ok).toBe(true);
      expect(
        subsetReport.warnings.some(
          (w) => w.code === 'GUESSING_CHECK_LESSON_SET_EXCEEDED' && w.detail?.limitRate === 0.3
        )
      ).toBe(true);

      // 3. authored_content_forbidden STILL blocks during contract-less fallback
      const loadedCcdv = await loadContentRelease({
        dir: ccdvFullPublic.publicDir,
        publicOnly: true,
        requireApprovals: false,
      });
      const withAuthoredLeak: LoadedContentRelease = {
        ...loadedCcdv,
        lessons: loadedCcdv.lessons.map((b) => ({
          ...b,
          lesson: {
            ...b.lesson,
            learning_goal: `${b.lesson.learning_goal} https://platform.claude.com/docs/en/approvals/leak.yaml`,
          },
        })),
      };
      const leakReport = runDraftPrQaOnLoadedRelease(withAuthoredLeak, { publicOnly: true });
      expect(
        leakReport.blockers.some(
          (b) =>
            b.code === 'SECTION_17_EXCLUSION_VIOLATION' &&
            b.detail?.ruleId === 'authored_content_forbidden'
        )
      ).toBe(true);

      // 4. releaseMode: true FAILS CLOSED with GATE0_UNREGISTERED_EXAM_CONTRACT
      const releaseModeReport = await validateContentRelease({
        publicDir: ccdvFullPublic.publicDir,
        exam: 'ccdv-f',
        releaseMode: true,
      });
      expect(releaseModeReport.ok).toBe(false);
      expect(
        releaseModeReport.blockers.some((b) => b.code === 'GATE0_UNREGISTERED_EXAM_CONTRACT')
      ).toBe(true);

      // 5. Gate 0 FAILS CLOSED on contract-less exams in full_course (even lesson-only!) AND in
      //    hidden_course whenever sample fingerprints or graded items are present
      const { adapter, goldenQueries } = buildDemoFPineconeFixtures({
        namespace: 'ns-ccdvf-gate0',
      });
      const fullGateReport = await evaluateReleaseGates({
        loaded: loadedCcdv,
        namespace: 'ns-ccdvf-gate0',
        releaseProfile: 'full_course',
        pineconeAdapter: adapter,
        goldenQueries,
        enforceLatencyGate: false,
        stepSources: async () => [],
      });
      expect(fullGateReport.ok).toBe(false);
      expect(fullGateReport.gates.privatePrerequisites?.passed).toBe(false);
      expect(
        fullGateReport.blockers.some((b) => b.code === 'GATE0_UNREGISTERED_EXAM_CONTRACT')
      ).toBe(true);

      const hiddenWithFpGateReport = await evaluateReleaseGates({
        loaded: loadedCcdv,
        namespace: 'ns-ccdvf-gate0',
        releaseProfile: 'hidden_course',
        sampleFingerprints: buildSampleFingerprints('ccdvf_attempt', 3),
        fingerprintsExplicitlySupplied: true,
        pineconeAdapter: adapter,
        goldenQueries,
        enforceLatencyGate: false,
        stepSources: async () => [],
      });
      expect(hiddenWithFpGateReport.ok).toBe(false);
      expect(hiddenWithFpGateReport.gates.privatePrerequisites?.passed).toBe(false);
      expect(
        hiddenWithFpGateReport.blockers.some((b) => b.code === 'GATE0_UNREGISTERED_EXAM_CONTRACT')
      ).toBe(true);
    } finally {
      await ccdvFullPublic.cleanup();
      await ccdvSubset.cleanup();
    }
  });

  it('validates own Lessons and post-replacement Shared Lesson copies by Course membership (never home_exam_id/examOfId) without crawling sibling Course folders', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-210-shared-scope-'));
    const coursesDir = path.join(tmpRoot, 'courses');
    const ccarHomeDir = path.join(coursesDir, 'ccar-f');
    const demoCopyDir = path.join(coursesDir, 'demo-f');
    const poisonedSiblingDir = path.join(coursesDir, 'ccdv-f');

    const ccarFixture = await buildSyntheticExamRelease({
      examCode: 'CCAR-F',
      guideVersion: '1.2',
      syllabusScope: 'subset',
      idPrefix: '',
      widgetPrefix: 'ccarf_',
      domainIds: ['d1'],
      lessonExtraText: 'Keep architecture grounded in the Messages API.',
    });
    const demoFixture = await buildSyntheticExamRelease({
      examCode: 'DEMO-F',
      guideVersion: '1.0',
      syllabusScope: 'subset',
      idPrefix: 'demof-',
      widgetPrefix: 'demof_',
      domainIds: ['demof-d1'],
    });

    try {
      await fs.mkdir(coursesDir, { recursive: true });
      await fs.cp(ccarFixture.publicDir, ccarHomeDir, { recursive: true });
      await fs.cp(demoFixture.publicDir, demoCopyDir, { recursive: true });

      // Put a broken sibling Course folder right beside demo-f; validateContentRelease must NOT crawl it!
      await fs.mkdir(path.join(poisonedSiblingDir, 'lessons'), { recursive: true });
      await fs.writeFile(
        path.join(poisonedSiblingDir, 'lessons', 'poison.yaml'),
        '::: invalid yaml [{{',
        'utf8'
      );

      // Case A: Copy ccar-f Lesson (`topic-1-1-lesson-1`, home_exam_id='ccar-f') into demo-f,
      // replacing a sentence to introduce Amazon Bedrock & text/event-stream -> MUST PASS under demo-f's empty contract!
      const sharedYaml = {
        schema_version: 1,
        exam: 'demo-f',
        shared_lessons: [
          {
            lesson_id: 'topic-1-1-lesson-1',
            topic_id: 'demof-topic-1',
            display_order: 2,
            skills: ['demof-ts-1'],
            sentences: [
              {
                step: 'step_1_core',
                home_says: 'Keep architecture grounded in the Messages API.',
                this_exam_says:
                  'Run streaming over text/event-stream and deploy cleanly on Amazon Bedrock.',
              },
            ],
          },
        ],
      };
      await fs.writeFile(
        path.join(demoCopyDir, 'shared-lessons.yaml'),
        stringifyYaml(sharedYaml),
        'utf8'
      );
      const demoManifestPath = path.join(demoCopyDir, 'release-manifest.yaml');
      const demoManifestRaw = await fs.readFile(demoManifestPath, 'utf8');
      await fs.writeFile(
        demoManifestPath,
        `${demoManifestRaw}\nshared_lessons: shared-lessons.yaml\n`,
        'utf8'
      );

      const demoWithCcarCopy = await validateContentRelease({
        publicDir: demoCopyDir,
        coursesDir,
        exam: 'demo-f',
        publicOnly: true,
      });
      expect(demoWithCcarCopy.blockers).toEqual([]);
      expect(demoWithCcarCopy.ok).toBe(true);

      // Case B: Copy demo-f Lesson (`demof-lesson-1`, home_exam_id='demo-f', examOfId='demo-f') into ccar-f
      // with post-replacement text mentioning Amazon Bedrock and OAuth 2.0 -> MUST BLOCK under ccar-f's contract!
      const ccarCopyDir = path.join(tmpRoot, 'ccar-copy-course');
      await fs.cp(ccarFixture.publicDir, ccarCopyDir, { recursive: true });
      const ccarSharedYaml = {
        schema_version: 1,
        exam: 'ccar-f',
        shared_lessons: [
          {
            lesson_id: 'demof-lesson-1',
            topic_id: 'topic-1-1',
            display_order: 2,
            skills: ['1.1'],
            sentences: [
              {
                step: 'step_1_core',
                home_says: 'Enforce strict schema checks in application code.',
                this_exam_says:
                  'Configure Amazon Bedrock endpoints with OAuth 2.0 remote MCP hosting.',
              },
            ],
          },
        ],
      };
      await fs.writeFile(
        path.join(ccarCopyDir, 'shared-lessons.yaml'),
        stringifyYaml(ccarSharedYaml),
        'utf8'
      );
      const ccarManifestPath = path.join(ccarCopyDir, 'release-manifest.yaml');
      const ccarManifestRaw = await fs.readFile(ccarManifestPath, 'utf8');
      await fs.writeFile(
        ccarManifestPath,
        `${ccarManifestRaw}\nshared_lessons: shared-lessons.yaml\n`,
        'utf8'
      );

      const ccarWithDemoCopy = await validateContentRelease({
        publicDir: ccarCopyDir,
        homePublicDir: demoFixture.publicDir,
        exam: 'ccar-f',
        publicOnly: true,
      });
      expect(ccarWithDemoCopy.ok).toBe(false);
      const sec17RuleIds = new Set(
        ccarWithDemoCopy.blockers
          .filter((b) => b.code === 'SECTION_17_EXCLUSION_VIOLATION')
          .map((b) => b.detail?.ruleId)
      );
      expect(sec17RuleIds.has('sec17_third_party_cloud_providers')).toBe(true);
      expect(sec17RuleIds.has('sec17_oauth_and_mcp_hosting')).toBe(true);
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
      await ccarFixture.cleanup();
      await demoFixture.cleanup();
    }
  });

  it('derives Draft PR mockDomainSplits from syllabus task_statements for 8-domain 70-item flat Mock Exams and renders all 8 domains in safe-aggregate reports', async () => {
    const eightDomains = Array.from({ length: 8 }, (_, i) => `demof-d${i + 1}`);
    const expectedSplit: Record<string, number> = {
      'demof-d1': 10,
      'demof-d2': 9,
      'demof-d3': 10,
      'demof-d4': 9,
      'demof-d5': 8,
      'demof-d6': 8,
      'demof-d7': 8,
      'demof-d8': 8,
    };
    const fixture = await buildSyntheticExamRelease({
      examCode: 'DEMO-F',
      guideVersion: '1.0',
      syllabusScope: 'full',
      idPrefix: 'demof-',
      widgetPrefix: 'demof_',
      domainIds: eightDomains,
      splitPrivateDir: true,
      mockExamDomainSplit: expectedSplit,
      ownFingerprintsFile: {
        fileName: 'exam-guide-demo-f-samples.yaml',
        content: { schema_version: 1, samples: buildSampleFingerprints('demof', 3) },
      },
    });

    try {
      const report = await validateContentRelease({
        publicDir: fixture.publicDir,
        privateDir: fixture.privateDir,
        exam: 'demo-f',
        releaseMode: true,
      });
      expect(report.blockers).toEqual([]);
      expect(report.ok).toBe(true);
      expect(report.summary.scenarios).toBe(0);
      expect(report.summary.mockExamItems).toBe(70);
      expect(report.summary.mockDomainSplits?.['demof-mock-1']).toEqual(expectedSplit);

      const safe = toSafeAggregateDraftPrReport(report);
      expect(safe.mockDomainSplits.mock_1).toEqual(expectedSplit);
      const md = formatSafeAggregateDraftPrMarkdown(safe);
      for (const domainId of eightDomains) {
        expect(md).toContain(domainId);
      }
      expect(md).toContain('| `mock_1` | 10 | 9 | 10 | 9 | 8 | 8 | 8 | 8 |');
    } finally {
      await fixture.cleanup();
    }
  });
});

describe('Ticket #210 — Section 2: Exact-count, cross-guide sample-question fingerprints', () => {
  it('enforces exact contract counts (rejecting 11/13 for 12 and 2/4 for 3) and supports optional guide field (no default) + stem fallback on strict schema', async () => {
    // 1. Exact count validation in validateCanonicalSampleFingerprints
    expect(validateCanonicalSampleFingerprints(buildSampleFingerprints('ccarf', 11)).ok).toBe(false);
    expect(validateCanonicalSampleFingerprints(buildSampleFingerprints('ccarf', 12)).ok).toBe(true);
    expect(validateCanonicalSampleFingerprints(buildSampleFingerprints('ccarf', 13)).ok).toBe(false);

    expect(
      validateCanonicalSampleFingerprints(buildSampleFingerprints('demof', 2), {
        requiredCount: 3,
        label: 'demo-f Exam Guide v1.0',
      }).ok
    ).toBe(false);
    expect(
      validateCanonicalSampleFingerprints(buildSampleFingerprints('demof', 3), {
        requiredCount: 3,
        label: 'demo-f Exam Guide v1.0',
      }).ok
    ).toBe(true);
    expect(
      validateCanonicalSampleFingerprints(buildSampleFingerprints('demof', 4), {
        requiredCount: 3,
        label: 'demo-f Exam Guide v1.0',
      }).ok
    ).toBe(false);

    // 2. Default ccar-f filename & digest formula unchanged
    expect(getDefaultSampleFingerprintRelPaths('ccar-f')).toEqual([
      path.join('fingerprints', 'exam-guide-v1.2-samples.yaml'),
      path.join('fingerprints', 'exam-guide-v1.2-samples.json'),
    ]);
    expect(getDefaultSampleFingerprintRelPaths('demo-f')).toEqual([
      path.join('fingerprints', 'exam-guide-demo-f-samples.yaml'),
      path.join('fingerprints', 'exam-guide-demo-f-samples.json'),
    ]);

    const ccarSamples12 = buildSampleFingerprints('ccarf', 12);
    const digestA = computeCanonicalSampleFingerprintsDigest(ccarSamples12);
    const digestB = computeCanonicalSampleFingerprintsDigest([...ccarSamples12].reverse());
    expect(digestA).toBe(digestB);
    expect(digestA).toMatch(/^[a-f0-9]{64}$/);

    // 3. Optional `guide` (NO default!) on strict schema + stem fallback
    const withoutGuide = SampleFingerprintsFileSchema.parse({
      schema_version: 1,
      samples: buildSampleFingerprints('x', 1),
    });
    expect(Array.isArray(withoutGuide)).toBe(false);
    if (!Array.isArray(withoutGuide)) {
      expect('guide' in withoutGuide).toBe(false);
      expect(withoutGuide.guide).toBeUndefined();
    }

    const withGuide = SampleFingerprintsFileSchema.parse({
      schema_version: 1,
      guide: 'Custom Guide Label v2.0',
      fingerprints: buildSampleFingerprints('y', 1),
    });
    if (!Array.isArray(withGuide)) {
      expect(withGuide.guide).toBe('Custom Guide Label v2.0');
    }

    // Strict schema rejects unknown keys and empty guide strings
    expect(
      SampleFingerprintsFileSchema.safeParse({
        schema_version: 1,
        guide: 'Valid',
        extra_unknown_key: true,
        samples: buildSampleFingerprints('z', 1),
      }).success
    ).toBe(false);
    expect(
      SampleFingerprintsFileSchema.safeParse({
        schema_version: 1,
        guide: '   ',
        samples: buildSampleFingerprints('z', 1),
      }).success
    ).toBe(false);

    // Stem fallback labels
    expect(inferGuideLabelFromFingerprintPath('/priv/fingerprints/exam-guide-v1.2-samples.yaml')).toBe(
      'Exam Guide v1.2'
    );
    expect(inferGuideLabelFromFingerprintPath('/priv/fingerprints/exam-guide-demo-f-samples.yaml')).toBe(
      'demo-f (Demo – Foundations)'
    );
    expect(inferGuideLabelFromFingerprintPath('/priv/fingerprints/exam-guide-ccdv-f-samples.json')).toBe(
      'ccdv-f (Developer – Foundations)'
    );
    expect(inferGuideLabelFromFingerprintPath('/priv/fingerprints/exam-guide-future-x-samples.yaml')).toBe(
      'future-x'
    );

    // Metadata loader uses explicit `guide` when present and stem fallback when omitted
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-210-fpmeta-'));
    try {
      const noGuidePath = path.join(tmpDir, 'exam-guide-v1.2-samples.yaml');
      await fs.writeFile(
        noGuidePath,
        stringifyYaml({ schema_version: 1, samples: buildSampleFingerprints('ng', 2) }),
        'utf8'
      );
      const loadedNoGuide = await loadSampleFingerprintsFileWithMetadata(noGuidePath);
      expect(loadedNoGuide.guide).toBeUndefined();
      expect(loadedNoGuide.guideLabel).toBe('Exam Guide v1.2');

      const withGuidePath = path.join(tmpDir, 'exam-guide-demo-f-samples.json');
      await fs.writeFile(
        withGuidePath,
        JSON.stringify({
          schema_version: 1,
          guide: 'Explicit Demo Guide v1.0',
          samples: buildSampleFingerprints('wg', 2),
        }),
        'utf8'
      );
      const loadedWithGuide = await loadSampleFingerprintsFileWithMetadata(withGuidePath);
      expect(loadedWithGuide.guide).toBe('Explicit Demo Guide v1.0');
      expect(loadedWithGuide.guideLabel).toBe('Explicit Demo Guide v1.0');
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('scans sibling fingerprints/exam-guide-*-samples under --private-dir (graded + Concept Checks, guide labels, combined DraftPrQaSummary count, injected sets) while enforcing containment & sibling schema without own-exam count checks', async () => {
    const demoOwnSamples = buildSampleFingerprints('demof', 3);
    const ccarSiblingSamples = buildSampleFingerprints('ccarf_sib', 12);
    const ccdvSiblingStem =
      'A pipeline routes structured JSON extraction requests across deterministic tool boundaries for compliance verification.';
    const ccdvSiblingSample = createSampleFingerprint('ccdvf_sib_01', ccdvSiblingStem);
    const ccdvSiblingSamples = [
      ccdvSiblingSample,
      ...buildSampleFingerprints('ccdvf_sib_extra', 1), // total 2 (intentionally != 3 and != 12!)
    ];
    const injectedStem =
      'Deterministic cache prefix ordering isolates static instructions ahead of volatile user turns in requests.';
    const injectedSet = {
      guideLabel: 'Injected Guide v9.0',
      fingerprints: [createSampleFingerprint('inj_01', injectedStem)],
    };

    const cleanFixture = await buildSyntheticExamRelease({
      examCode: 'DEMO-F',
      guideVersion: '1.0',
      syllabusScope: 'full',
      idPrefix: 'demof-',
      widgetPrefix: 'demof_',
      domainIds: ['demof-d1'],
      splitPrivateDir: true,
      topicTestItemCount: 4,
      ownFingerprintsFile: {
        fileName: 'exam-guide-demo-f-samples.yaml',
        content: { schema_version: 1, samples: demoOwnSamples },
      },
      siblingFingerprintFiles: [
        {
          fileName: 'exam-guide-v1.2-samples.yaml',
          content: { schema_version: 1, samples: ccarSiblingSamples },
        },
        {
          fileName: 'exam-guide-ccdv-f-samples.json',
          content: {
            schema_version: 1,
            guide: 'CCDV-F Private Guide v1.0',
            samples: ccdvSiblingSamples,
          },
        },
      ],
    });

    const matchFixture = await buildSyntheticExamRelease({
      examCode: 'DEMO-F',
      guideVersion: '1.0',
      syllabusScope: 'subset',
      idPrefix: 'demof-',
      widgetPrefix: 'demof_',
      domainIds: ['demof-d1'],
      splitPrivateDir: true,
      topicTestItemCount: 4,
      // Graded Topic Test item matches ccar-f sibling sample #1 EXACTLY
      customTopicTestStem:
        'Synthetic ccarf_sib exam guide sample stem number 1 with unique token ccarf_sib_anchor_tok_701 for fingerprint scanning.',
      // Lesson Concept Check matches ccdv-f sibling sample #1 via SHINGLE overlap (slightly paraphrased)
      customQuizPrompt:
        'A pipeline routes structured JSON extraction requests across deterministic tool boundaries for compliance verification today?',
      ownFingerprintsFile: {
        fileName: 'exam-guide-demo-f-samples.yaml',
        content: { schema_version: 1, samples: demoOwnSamples },
      },
      siblingFingerprintFiles: [
        {
          fileName: 'exam-guide-v1.2-samples.yaml',
          content: { schema_version: 1, samples: ccarSiblingSamples },
        },
        {
          fileName: 'exam-guide-ccdv-f-samples.json',
          content: {
            schema_version: 1,
            guide: 'CCDV-F Private Guide v1.0',
            samples: ccdvSiblingSamples,
          },
        },
      ],
    });

    const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-210-outside-'));
    try {
      // 1. Clean release passes releaseMode exact count (3 own) AND scans siblings (12 + 2) + injected (1) = 18 combined!
      const cleanReport = await validateContentRelease({
        publicDir: cleanFixture.publicDir,
        privateDir: cleanFixture.privateDir,
        exam: 'demo-f',
        releaseMode: true,
        additionalSampleFingerprintSets: [injectedSet],
      });
      expect(cleanReport.blockers).toEqual([]);
      expect(cleanReport.ok).toBe(true);
      expect(cleanReport.summary.sampleFingerprintsChecked).toBe(3 + 12 + 2 + 1);

      // 2. Cross-guide scan catches BOTH graded Topic Test exact match (naming Exam Guide v1.2)
      //    AND Lesson Concept Check shingle match (naming CCDV-F Private Guide v1.0)!
      const matchReport = await validateContentRelease({
        publicDir: matchFixture.publicDir,
        privateDir: matchFixture.privateDir,
        exam: 'demo-f',
      });
      expect(matchReport.ok).toBe(false);
      expect(matchReport.summary.sampleFingerprintsChecked).toBe(3 + 12 + 2);

      const exactBlocker = matchReport.blockers.find((b) => b.code === 'EXAM_GUIDE_SAMPLE_MATCH');
      expect(exactBlocker).toBeDefined();
      expect(exactBlocker?.targetId).toBe('demof-q-tt1-01');
      expect(exactBlocker?.message).toContain('ccarf_sib_sample_01');
      expect(exactBlocker?.message).toContain('Exam Guide v1.2');
      expect(exactBlocker?.detail?.guideLabel).toBe('Exam Guide v1.2');

      const shingleBlocker = matchReport.blockers.find(
        (b) => b.code === 'EXAM_GUIDE_SAMPLE_SHINGLE_MATCH'
      );
      expect(shingleBlocker).toBeDefined();
      expect(shingleBlocker?.targetId).toBe('demof_quiz_1_1');
      expect(shingleBlocker?.message).toContain('ccdvf_sib_01');
      expect(shingleBlocker?.message).toContain('CCDV-F Private Guide v1.0');
      expect(shingleBlocker?.detail?.guideLabel).toBe('CCDV-F Private Guide v1.0');

      // 3. Pure detector also catches injected multi-guide sets with exact guideLabel
      const injectedScan = detectDuplicateAndSampleMatches(
        [{ itemId: 'chk_inj', bank: 'concept_check', stem: injectedStem }],
        { sampleFingerprintSets: [injectedSet] }
      );
      expect(injectedScan.sampleMatches).toHaveLength(1);
      expect(injectedScan.sampleMatches[0]).toMatchObject({
        itemId: 'chk_inj',
        sampleId: 'inj_01',
        guideLabel: 'Injected Guide v9.0',
        matchKind: 'exact_sha256',
      });

      // 4. Malformed sibling file fails closed (schema-validated!)
      const malformedPath = path.join(
        cleanFixture.privateDir,
        'fingerprints',
        'exam-guide-bad-samples.yaml'
      );
      await fs.writeFile(
        malformedPath,
        stringifyYaml({ schema_version: 1, bad_unknown_key: true, samples: [] }),
        'utf8'
      );
      const malformedReport = await validateContentRelease({
        publicDir: cleanFixture.publicDir,
        privateDir: cleanFixture.privateDir,
        exam: 'demo-f',
      });
      expect(malformedReport.ok).toBe(false);
      expect(malformedReport.blockers.some((b) => b.code === 'FINGERPRINTS_LOAD_ERROR')).toBe(true);
      await fs.unlink(malformedPath);

      // 5. Symlink escape on sibling file fails closed under assertPathStrictlyContained!
      const outsideFp = path.join(outsideDir, 'escaped-samples.yaml');
      await fs.writeFile(
        outsideFp,
        stringifyYaml({ schema_version: 1, samples: buildSampleFingerprints('esc', 2) }),
        'utf8'
      );
      const symlinkSibling = path.join(
        cleanFixture.privateDir,
        'fingerprints',
        'exam-guide-escape-samples.yaml'
      );
      await fs.symlink(outsideFp, symlinkSibling);
      const escapedReport = await validateContentRelease({
        publicDir: cleanFixture.publicDir,
        privateDir: cleanFixture.privateDir,
        exam: 'demo-f',
      });
      expect(escapedReport.ok).toBe(false);
      expect(escapedReport.blockers.some((b) => b.code === 'FINGERPRINTS_LOAD_ERROR')).toBe(true);
      await fs.unlink(symlinkSibling);
    } finally {
      await cleanFixture.cleanup();
      await matchFixture.cleanup();
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('keeps release binding digest, Postgres sample_fingerprints_checked, and Gate 0 sampleFingerprintsChecked at own-file count only (and rejects persisted over-count in Gate 0)', async () => {
    const db = await createIsolatedTestDatabase('fp_binding_210');
    const pool = new Pool({ connectionString: db.connectionString });
    const ownDemoSamples = buildSampleFingerprints('demof_own', 3);
    const ccarSiblingSamples = buildSampleFingerprints('ccarf_sib', 12);
    const ns = 'ns-demof-fp-binding-210';

    const fixture = await buildSyntheticExamRelease({
      examCode: 'DEMO-F',
      guideVersion: '1.0',
      syllabusScope: 'subset',
      idPrefix: 'demof-',
      widgetPrefix: 'demof_',
      domainIds: ['demof-d1'],
      namespace: ns,
      splitPrivateDir: true,
      topicTestItemCount: 4,
      ownFingerprintsFile: {
        fileName: 'exam-guide-demo-f-samples.yaml',
        content: { schema_version: 1, samples: ownDemoSamples },
      },
      siblingFingerprintFiles: [
        {
          fileName: 'exam-guide-v1.2-samples.yaml',
          content: { schema_version: 1, samples: ccarSiblingSamples },
        },
      ],
    });

    try {
      await runMigrations({ connectionString: db.connectionString });
      const { adapter, goldenQueries } = buildDemoFPineconeFixtures({ namespace: ns });
      const stepSources = buildStepSourcesForDemoLesson({
        lessonId: 'demof-lesson-1',
        beatId: 'step_1_core',
        docsDocSlug: 'platform/how-tool-use-works',
        docsSectionKey: 'platform/how-tool-use-works#tool-definitions',
        docsUrl:
          'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works#tool-definitions',
        docsText: 'Define explicit tool schemas and return structured is_error tool results.',
      });

      const published = await publishRelease({
        dir: fixture.publicDir,
        privateDir: fixture.privateDir,
        exam: 'demo-f',
        releaseId: 'rel-demof-fp-210',
        namespace: ns,
        databaseUrl: db.connectionString,
        releaseProfile: 'hidden_course',
        pineconeAdapter: adapter,
        goldenQueries,
        enforceLatencyGate: false,
        stepSources,
      });

      // Gate 0 MUST report OWN-file count (3), NOT combined (15)!
      expect(published.gateReport?.gates.privatePrerequisites?.passed).toBe(true);
      expect(published.gateReport?.gates.privatePrerequisites?.sampleFingerprintsChecked).toBe(3);

      // Postgres persisted qa_metadata MUST store own-file digest, count=3, and own-file binding!
      const expectedOwnDigest = computeCanonicalSampleFingerprintsDigest(ownDemoSamples);
      const expectedOwnBinding = computeSampleFingerprintsReleaseBinding(
        published.manifestHash,
        expectedOwnDigest,
        3
      );
      const row = await pool.query<{
        qa_meta: {
          sample_fingerprints_checked?: number;
          sample_fingerprints_digest_sha256?: string;
          sample_fingerprints_binding_sha256?: string;
        };
      }>(
        `SELECT manifest_json->'qa_metadata' AS qa_meta FROM content_releases WHERE id = $1`,
        ['rel-demof-fp-210']
      );
      expect(row.rows[0].qa_meta.sample_fingerprints_checked).toBe(3);
      expect(row.rows[0].qa_meta.sample_fingerprints_digest_sha256).toBe(expectedOwnDigest);
      expect(row.rows[0].qa_meta.sample_fingerprints_binding_sha256).toBe(expectedOwnBinding);

      // Gate 0 rejects persisted count=4 (over-count) and count=2 (under-count) for demo-f (exact 3)!
      const loaded = await loadContentRelease({
        dir: fixture.publicDir,
        privateDir: fixture.privateDir,
        requireApprovals: false,
      });
      for (const badCount of [2, 4]) {
        const badSamples = buildSampleFingerprints('bad_persisted', badCount);
        const badDigest = computeCanonicalSampleFingerprintsDigest(badSamples);
        const gateBad = await evaluateReleaseGates({
          loaded,
          namespace: ns,
          releaseProfile: 'hidden_course',
          persistedSampleFingerprints: {
            checkedCount: badCount,
            digestSha256: badDigest,
            boundManifestHash: loaded.manifestHash,
            bindingSha256: computeSampleFingerprintsReleaseBinding(
              loaded.manifestHash,
              badDigest,
              badCount
            ),
          },
          pineconeAdapter: adapter,
          goldenQueries,
          enforceLatencyGate: false,
          stepSources: async () => [],
        });
        expect(gateBad.gates.privatePrerequisites?.passed).toBe(false);
        expect(
          gateBad.blockers.some((b) => b.code === 'GATE0_MISSING_SAMPLE_FINGERPRINTS')
        ).toBe(true);
      }
    } finally {
      await pool.end();
      await db.drop();
      await fixture.cleanup();
    }
  });
});

describe('Ticket #210 — Section 3: Manifest- and contract-driven guessing gate & step-link check', () => {
  it('keeps ccar-f 7 Lesson sets, 22 Topic Tests, 4 Mock Exams, legacy caps, and resolveGateMode non-release warning behavior untouched', () => {
    expect(LESSON_SET_IDS).toHaveLength(7);
    expect(TOPIC_TEST_FORM_IDS).toHaveLength(22);
    expect(MOCK_EXAM_FORM_IDS).toHaveLength(4);
    expect(Object.keys(TEACHING_STEP_CHECK_MODE)).toHaveLength(26);

    // resolveGateMode returns 'warning' for unregistered keys in non-release mode for ccar-f & custom maps
    expect(resolveGateMode(GUESSING_CHECK_MODE, 'unregistered-form-x', false)).toBe('warning');
    expect(resolveGateMode(GUESSING_CHECK_MODE, 'unregistered-form-x')).toBe('warning');
    expect(resolveGateMode(GUESSING_CHECK_MODE, 'unregistered-form-x', true)).toBe('blocker');
    expect(resolveGateMode({ 'custom-form': 'blocker' }, 'missing-custom', false)).toBe('warning');
    expect(resolveGateMode({ 'custom-form': 'blocker' }, 'missing-custom', true)).toBe('blocker');

    // Legacy ccar-f caps exact check via computeGuessingCapForSet
    const ccarCap = getDefaultCcarFContract().guessingCap;
    const dummyQuestions = (n: number): Pick<GuessingQuestion, 'options' | 'correctOptionIds'>[] =>
      Array.from({ length: n }, () => ({
        options: [
          { optionId: 'a', text: 'A' },
          { optionId: 'b', text: 'B' },
          { optionId: 'c', text: 'C' },
          { optionId: 'd', text: 'D' },
        ],
        correctOptionIds: ['a'],
      }));

    expect(
      computeGuessingCapForSet({ kind: 'topic_test', questions: dummyQuestions(8), guessingCap: ccarCap })
    ).toMatchObject({ limitKind: 'count', limitCount: 3 });
    expect(
      computeGuessingCapForSet({ kind: 'mock_exam', questions: dummyQuestions(60), guessingCap: ccarCap })
    ).toMatchObject({ limitKind: 'count', limitCount: 20 });
    expect(
      computeGuessingCapForSet({ kind: 'mock_exam', questions: dummyQuestions(15), guessingCap: ccarCap })
    ).toMatchObject({ limitKind: 'rate', limitRate: 20 / 60 });
    expect(
      computeGuessingCapForSet({ kind: 'lesson_set', questions: dummyQuestions(10), guessingCap: ccarCap })
    ).toMatchObject({ limitKind: 'rate', limitRate: 0.35 });
    expect(
      computeGuessingCapForSet({ kind: 'bank_total', questions: dummyQuestions(10), guessingCap: ccarCap })
    ).toMatchObject({ limitKind: 'rate', limitRate: 0.35 });
  });

  it('enforces non-Architect single-answer ceil(itemCount * 0.30) and 30% caps across Exam Domain Lesson sets (no lessons_other), Topic Tests, and flat 70-item & partial Mock Exams', async () => {
    const eightDomains = Array.from({ length: 8 }, (_, i) => `demof-d${i + 1}`);
    const passingSplit: Record<string, number> = {
      'demof-d1': 10,
      'demof-d2': 9,
      'demof-d3': 10,
      'demof-d4': 9,
      'demof-d5': 8,
      'demof-d6': 8,
      'demof-d7': 8,
      'demof-d8': 8,
    };

    // Pass boundary: Topic Test 3/8 (<= ceil(8*0.30)=3), Mock Exam 21/70 (<= ceil(70*0.30)=21), Lesson sets 0% (<= 30%)
    const passFixture = await buildSyntheticExamRelease({
      examCode: 'DEMO-F',
      guideVersion: '1.0',
      syllabusScope: 'full',
      idPrefix: 'demof-',
      widgetPrefix: 'demof_',
      domainIds: eightDomains,
      splitPrivateDir: true,
      topicTestItemCount: 8,
      topicTestBiasLongestCount: 3, // 3/8 -> passes form cap 3, wait: 3/8 = 37.5% > 30% bank total! Check form vs bank!
      mockExamDomainSplit: passingSplit,
      mockExamBiasLongestCount: 21, // 21/70 = 30.0% -> passes BOTH form cap (21) AND bank total (30%)!
    });

    // Exceed boundary: Topic Test 4/8 (> 3), Mock Exam 22/70 (> 21), Lesson set 1/3 (33.3% > 30%)
    const failFixture = await buildSyntheticExamRelease({
      examCode: 'DEMO-F',
      guideVersion: '1.0',
      syllabusScope: 'full',
      idPrefix: 'demof-',
      widgetPrefix: 'demof_',
      domainIds: ['demof-d1', 'demof-d2'],
      splitPrivateDir: true,
      quizBiasLongestCount: 1, // 1/3 = 33.3% > 30%
      topicTestItemCount: 8,
      topicTestBiasLongestCount: 4, // 4/8 > ceil(8*0.30)=3
      mockExamItemCount: 15, // partial Mock Exam: ceil(15*0.30) = 5
      mockExamBiasLongestCount: 6, // 6/15 > 5
    });

    try {
      const passLoaded = await loadContentRelease({
        dir: passFixture.publicDir,
        privateDir: passFixture.privateDir,
        requireApprovals: false,
      });
      const passEval = evaluateReleaseGuessingChecks(passLoaded);

      // Lesson sets MUST be keyed by Exam Domain (never 'lessons_other')!
      expect(passEval.report.lessonSets.map((s) => s.setId)).toEqual(
        eightDomains.map((d) => lessonSetIdForExamDomain(d))
      );
      expect(passEval.report.lessonSets.some((s) => s.setId === 'lessons_other')).toBe(false);
      expect(passEval.report.lessonSets.every((s) => s.limitKind === 'rate' && s.limitRate === 0.3)).toBe(
        true
      );

      // 8-item Topic Test: cap = ceil(8 * 0.30) = 3 -> 3 passes on the Topic Test form itself!
      const ttPassScore = passEval.report.topicTests[0];
      expect(ttPassScore.setId).toBe('demof-tt-1-end');
      expect(ttPassScore.limitKind).toBe('count');
      expect(ttPassScore.limitCount).toBe(3);
      expect(ttPassScore.passed).toBe(true);

      // 70-item flat Mock Exam: cap = ceil(70 * 0.30) = 21 -> 21 passes BOTH form AND bank total (21/70 = 30.0%)!
      const mock70Score = passEval.report.mockExams[0];
      expect(mock70Score.setId).toBe('demof-mock-1');
      expect(mock70Score.itemCount).toBe(70);
      expect(mock70Score.limitKind).toBe('count');
      expect(mock70Score.limitCount).toBe(21);
      expect(mock70Score.passed).toBe(true);
      expect(passEval.report.bankTotals.allMockExams.passed).toBe(true);
      expect(passEval.report.bankTotals.allMockExams.limitRate).toBe(0.3);

      // Exceed boundary checks on Topic Test (4 > 3), partial 15-item Mock Exam (6 > 5), and Lesson set (33.3% > 30%)
      const failLoaded = await loadContentRelease({
        dir: failFixture.publicDir,
        privateDir: failFixture.privateDir,
        requireApprovals: false,
      });
      const failEval = evaluateReleaseGuessingChecks(failLoaded);

      expect(failEval.report.topicTests[0]).toMatchObject({
        limitKind: 'count',
        limitCount: 3,
        passed: false,
        status: 'blocker',
      });
      expect(failEval.report.mockExams[0]).toMatchObject({
        itemCount: 15,
        limitKind: 'count',
        limitCount: 5,
        passed: false,
        status: 'blocker',
      });
      const partialMockBlocker = failEval.blockers.find(
        (b) => b.code === 'GUESSING_CHECK_MOCK_EXAM_EXCEEDED'
      );
      expect(partialMockBlocker?.message).toContain('limit of 5/15');

      const lessonSetBlocker = failEval.blockers.find(
        (b) => b.code === 'GUESSING_CHECK_LESSON_SET_EXCEEDED' && b.targetId === 'lessons_demof-d1'
      );
      expect(lessonSetBlocker).toBeDefined();
      expect(lessonSetBlocker?.message).toContain('limit of 30%');
    } finally {
      await passFixture.cleanup();
      await failFixture.cleanup();
    }
  });

  it('computes and enforces multiple-response guessing caps: ceil(1.2 * sum(1 / C(options_i, pickCount_i))) per form and 1.2 * meanLuck on Lesson sets & banks', async () => {
    // 1. Exact luck math
    expect(computeQuestionRandomLuck(4, 1)).toBeCloseTo(1 / 4, 10);
    expect(computeQuestionRandomLuck(4, 2)).toBeCloseTo(1 / 6, 10);
    expect(computeQuestionRandomLuck(5, 2)).toBeCloseTo(1 / 10, 10);
    expect(computeQuestionRandomLuck(5, 3)).toBeCloseTo(1 / 10, 10);
    expect(computeQuestionRandomLuck(6, 2)).toBeCloseTo(1 / 15, 10);

    const makeQ = (optionCount: number, pickCount: number) => ({
      options: Array.from({ length: optionCount }, (_, i) => ({
        optionId: `opt_${i}`,
        text: `Option ${i}`,
      })),
      correctOptionIds: Array.from({ length: pickCount }, (_, i) => `opt_${i}`),
    });

    // Exact float boundary: 10 items of C(4,2)=6 -> sumLuck = 10/6, 1.2 * 10/6 = 2.0 -> ceil MUST be 2 (not 3!)
    const tenC42 = Array.from({ length: 10 }, () => makeQ(4, 2));
    expect(
      computeGuessingCapForSet({
        kind: 'topic_test',
        questions: tenC42,
        guessingCap: DEFAULT_NON_CCAR_F_GUESSING_CAP,
      })
    ).toMatchObject({ limitKind: 'count', limitCount: 2, hasMultipleResponse: true });
    expect(
      computeGuessingCapForSet({
        kind: 'lesson_set',
        questions: tenC42,
        guessingCap: DEFAULT_NON_CCAR_F_GUESSING_CAP,
      })
    ).toMatchObject({ limitKind: 'rate', hasMultipleResponse: true });
    expect(
      computeGuessingCapForSet({
        kind: 'lesson_set',
        questions: tenC42,
        guessingCap: DEFAULT_NON_CCAR_F_GUESSING_CAP,
      }).limitRate
    ).toBeCloseTo(0.2, 10);

    // 11 items of C(4,2)=6 -> 1.2 * 11/6 = 2.2 -> ceil = 3
    const elevenC42 = Array.from({ length: 11 }, () => makeQ(4, 2));
    expect(
      computeGuessingCapForSet({
        kind: 'mock_exam',
        questions: elevenC42,
        guessingCap: DEFAULT_NON_CCAR_F_GUESSING_CAP,
      })
    ).toMatchObject({ limitKind: 'count', limitCount: 3, hasMultipleResponse: true });

    // Mixed single-answer (6 x C(4,1)=4 -> sum=1.5) + multi-response (4 x C(5,2)=10 -> sum=0.4):
    // sumLuck = 1.9, meanLuck = 0.19, form cap = ceil(1.2 * 1.9) = ceil(2.28) = 3, bank rate = 1.2 * 0.19 = 0.228
    const mixedForm = [
      ...Array.from({ length: 6 }, () => makeQ(4, 1)),
      ...Array.from({ length: 4 }, () => makeQ(5, 2)),
    ];
    expect(
      computeGuessingCapForSet({
        kind: 'mock_exam',
        questions: mixedForm,
        guessingCap: DEFAULT_NON_CCAR_F_GUESSING_CAP,
      })
    ).toMatchObject({ limitKind: 'count', limitCount: 3, hasMultipleResponse: true });
    expect(
      computeGuessingCapForSet({
        kind: 'bank_total',
        questions: mixedForm,
        guessingCap: DEFAULT_NON_CCAR_F_GUESSING_CAP,
      }).limitRate
    ).toBeCloseTo(0.228, 10);

    // 2. End-to-end multi_select ConceptCheck evaluation in evaluateReleaseGuessingChecks:
    //    5 options, pick 2 -> C(5,2) = 10 -> meanLuck = 0.10 -> 1.2 * meanLuck = 0.12 (12%)!
    //    Unbiased quizzes (0% on longest/shortest/punct, 1/10 = 10% on fewest_absolute_words <= 12%) PASS;
    //    1 biased quiz out of 3 (33.3% > 12%) BLOCKS with limitRate = 0.12!
    const msPassFixture = await buildSyntheticExamRelease({
      examCode: 'DEMO-F',
      guideVersion: '1.0',
      syllabusScope: 'full',
      idPrefix: 'demof-',
      widgetPrefix: 'demof_',
      domainIds: ['demof-d1'],
      multiSelectQuizConfig: { optionCount: 5, pickCount: 2, biasCorrectToLongest: false },
    });
    const msFailFixture = await buildSyntheticExamRelease({
      examCode: 'DEMO-F',
      guideVersion: '1.0',
      syllabusScope: 'full',
      idPrefix: 'demof-',
      widgetPrefix: 'demof_',
      domainIds: ['demof-d1'],
      multiSelectQuizConfig: {
        optionCount: 5,
        pickCount: 2,
        biasCorrectToLongest: true,
        biasedCount: 1,
      },
    });

    try {
      const msPassLoaded = await loadContentRelease({
        dir: msPassFixture.publicDir,
        requireApprovals: false,
      });
      const msPassEval = evaluateReleaseGuessingChecks(msPassLoaded);
      expect(msPassEval.report.lessonSets[0].limitRate).toBeCloseTo(0.12, 10);
      expect(msPassEval.report.lessonSets[0].passed).toBe(true);
      expect(msPassEval.blockers).toEqual([]);

      const msFailLoaded = await loadContentRelease({
        dir: msFailFixture.publicDir,
        requireApprovals: false,
      });
      const msFailEval = evaluateReleaseGuessingChecks(msFailLoaded);
      expect(msFailEval.report.lessonSets[0].limitRate).toBeCloseTo(0.12, 10);
      expect(msFailEval.report.lessonSets[0].passed).toBe(false);
      expect(msFailEval.blockers.some((b) => b.code === 'GUESSING_CHECK_LESSON_SET_EXCEEDED')).toBe(
        true
      );
      expect(msFailEval.blockers[0].message).toContain('limit of 12%');
    } finally {
      await msPassFixture.cleanup();
      await msFailFixture.cleanup();
    }
  });

  it('defaults non-Architect full-syllabus guessing and step-link maps to blocker and fails closed in PR checks (releaseMode: false) when partial maps omit loaded keys, while honoring overrides, subset, and publishedBeforeChecks', async () => {
    const fixture = await buildSyntheticExamRelease({
      examCode: 'DEMO-F',
      guideVersion: '1.0',
      syllabusScope: 'full',
      idPrefix: 'demof-',
      widgetPrefix: 'demof_',
      domainIds: ['demof-d1', 'demof-d2'],
      splitPrivateDir: true,
      quizBiasLongestCount: 1, // exceeds 30% on lessons_demof-d1
      topicTestItemCount: 8,
      topicTestBiasLongestCount: 4, // exceeds ceil(8*0.30)=3 on demof-tt-1-end
      topicTestOmitTeachingStepCount: 1, // missing teaching_steps on demof-tt-1-end
      mockExamItemCount: 15,
      mockExamBiasLongestCount: 6, // exceeds ceil(15*0.30)=5 on demof-mock-1
      mockExamOmitTeachingStepCount: 1, // missing teaching_steps on demof-mock-1
    });

    try {
      const loaded = await loadContentRelease({
        dir: fixture.publicDir,
        privateDir: fixture.privateDir,
        requireApprovals: false,
      });

      // 1. Default generated maps mark every loaded Domain Lesson set, Topic Test, Mock Exam, and bank total as 'blocker'
      const defaultGuessingMap = buildGuessingGateModeMapForRelease(loaded, { isCcarF: false });
      expect(defaultGuessingMap).toEqual({
        'lessons_demof-d1': 'blocker',
        'lessons_demof-d2': 'blocker',
        'demof-tt-1-end': 'blocker',
        'demof-mock-1': 'blocker',
        all_topic_tests: 'blocker',
        all_mock_exams: 'blocker',
        all_lesson_questions: 'blocker',
      });
      const defaultStepMap = buildTeachingStepGateModeMapForRelease(loaded, { isCcarF: false });
      expect(defaultStepMap).toEqual({
        'demof-tt-1-end': 'blocker',
        'demof-mock-1': 'blocker',
      });

      // 2. Partial mode maps omitting loaded forms/sets/totals MUST fail closed to 'blocker' even in PR checks (releaseMode: false)!
      const partialGuessingMap: Record<string, QaGateMode> = {
        'lessons_demof-d2': 'warning', // omits lessons_demof-d1, demof-tt-1-end, demof-mock-1, all_topic_tests, all_mock_exams, all_lesson_questions
      };
      const partialStepMap: Record<string, QaGateMode> = {
        'unrelated-other-form': 'warning', // omits demof-tt-1-end and demof-mock-1
      };
      const prPartialReport = runDraftPrQaOnLoadedRelease(loaded, {
        releaseMode: false,
        guessingGateModeMap: partialGuessingMap,
        teachingStepGateModeMap: partialStepMap,
      });
      expect(prPartialReport.ok).toBe(false);
      expect(
        prPartialReport.blockers.some(
          (b) => b.code === 'GUESSING_CHECK_LESSON_SET_EXCEEDED' && b.targetId === 'lessons_demof-d1'
        )
      ).toBe(true);
      expect(
        prPartialReport.blockers.some(
          (b) => b.code === 'GUESSING_CHECK_TOPIC_TEST_EXCEEDED' && b.targetId === 'demof-tt-1-end'
        )
      ).toBe(true);
      expect(
        prPartialReport.blockers.some(
          (b) => b.code === 'GUESSING_CHECK_MOCK_EXAM_EXCEEDED' && b.targetId === 'demof-mock-1'
        )
      ).toBe(true);
      expect(
        prPartialReport.blockers.some(
          (b) => b.code === 'GUESSING_CHECK_BANK_EXCEEDED' && b.targetId === 'all_topic_tests'
        )
      ).toBe(true);
      expect(
        prPartialReport.blockers.some(
          (b) => b.code === 'MISSING_TEACHING_STEPS' && b.targetId === 'demof-q-tt1-01'
        )
      ).toBe(true);
      expect(
        prPartialReport.blockers.some(
          (b) => b.code === 'MISSING_TEACHING_STEPS' && b.targetId === 'demof-q-m1-001'
        )
      ).toBe(true);

      // 3. Overrides ARE honored even when a partial map omits those keys
      const overriddenReport = runDraftPrQaOnLoadedRelease(loaded, {
        releaseMode: false,
        guessingGateModeMap: partialGuessingMap,
        teachingStepGateModeMap: partialStepMap,
        guessingGateOverrides: {
          'lessons_demof-d1': 'warning',
          'demof-tt-1-end': 'warning',
          'demof-mock-1': 'warning',
          all_topic_tests: 'warning',
          all_mock_exams: 'warning',
          all_lesson_questions: 'warning',
        },
        teachingStepGateOverrides: {
          'demof-tt-1-end': 'warning',
          'demof-mock-1': 'warning',
        },
      });
      expect(overriddenReport.blockers.filter((b) => b.category === 'guessing')).toEqual([]);
      expect(
        overriddenReport.blockers.filter((b) => b.code === 'MISSING_TEACHING_STEPS')
      ).toEqual([]);
      expect(
        overriddenReport.warnings.some(
          (w) => w.code === 'GUESSING_CHECK_TOPIC_TEST_EXCEEDED' && w.targetId === 'demof-tt-1-end'
        )
      ).toBe(true);
      expect(
        overriddenReport.warnings.some(
          (w) => w.code === 'MISSING_TEACHING_STEPS' && w.targetId === 'demof-q-tt1-01'
        )
      ).toBe(true);

      // 4. `subset` syllabus downgrades non-Architect guessing & step-link checks to 'warning'
      const subsetLoaded: LoadedContentRelease = {
        ...loaded,
        syllabus: { ...loaded.syllabus, syllabus_scope: 'subset' },
      };
      const subsetReport = runDraftPrQaOnLoadedRelease(subsetLoaded, {
        releaseMode: false,
        guessingGateModeMap: partialGuessingMap,
        teachingStepGateModeMap: partialStepMap,
      });
      expect(subsetReport.blockers.filter((b) => b.category === 'guessing')).toEqual([]);
      expect(
        subsetReport.blockers.filter((b) => b.code === 'MISSING_TEACHING_STEPS')
      ).toEqual([]);
      expect(subsetReport.warnings.some((w) => w.category === 'guessing')).toBe(true);
      expect(subsetReport.warnings.some((w) => w.code === 'MISSING_TEACHING_STEPS')).toBe(true);

      // 5. `publishedBeforeChecks: true` downgrades non-Architect guessing & step-link checks to 'warning'
      const legacyReport = runDraftPrQaOnLoadedRelease(loaded, {
        releaseMode: false,
        publishedBeforeChecks: true,
        guessingGateModeMap: partialGuessingMap,
        teachingStepGateModeMap: partialStepMap,
      });
      expect(legacyReport.blockers.filter((b) => b.category === 'guessing')).toEqual([]);
      expect(
        legacyReport.blockers.filter((b) => b.code === 'MISSING_TEACHING_STEPS')
      ).toEqual([]);
      expect(legacyReport.warnings.some((w) => w.category === 'guessing')).toBe(true);
      expect(legacyReport.warnings.some((w) => w.code === 'MISSING_TEACHING_STEPS')).toBe(true);
    } finally {
      await fixture.cleanup();
    }
  });
});
