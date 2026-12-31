import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify as stringifyYaml } from 'yaml';
import {
  getActiveFixRoundForLearner,
  startFixRoundForAttempt,
} from '@/lib/assessments/fix-rounds';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import {
  getAttemptForLearner,
  saveAttemptResponse,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import { getExamContract } from '@/lib/content/exam-contracts';
import { computeItemContentSha256, computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import { createSampleFingerprint, type SampleQuestionFingerprint } from '@/lib/content/qa/fingerprints';
import {
  evaluateReleaseGates,
  loadPersistedReleaseForGates,
} from '@/lib/content/qa/release-gates';
import {
  runDraftPrQaOnLoadedRelease,
  validateContentRelease,
} from '@/lib/content/qa/validator';
import {
  activateRelease,
  openCourse,
  publishRelease,
  runContentCliDetailed,
} from '@/lib/content/release-cli';
import {
  getMockExamItems,
  MockExamManifestSchema,
  type ContentApprovalDocument,
  type LessonDocument,
  type MockExamItemDocument,
  type MockExamManifestDocument,
  type SourceRefInput,
  type SyllabusDocument,
  type TopicTestDocument,
  type TopicTestItemDocument,
  type WidgetAssetDocument,
} from '@/lib/content/schemas';
import { summarizeStepSources, type SelectedStepSources } from '@/lib/content/step-sources';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import { computeChunkSha256 } from '@/lib/lesson/citations';
import { DEMO_F_EXAM_GUIDE_PDF_URL } from '@/lib/lesson/official-urls';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  formatDriftErrataIssue,
  lookupImpactedContentInPostgres,
  type DriftMonitorReport,
} from '@/lib/pinecone/drift';
import {
  createInMemoryPineconeAdapter,
  type PineconeTestAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const REPO_ROOT = process.cwd();
const MILESTONE_1_DIR = path.resolve(REPO_ROOT, 'content/fixtures/milestone-1');
const DEMO_F_FIXTURE_DIR = path.resolve(REPO_ROOT, 'tests/fixtures/demo-f');
const DEMO_F_GUIDE_DOC_SLUG = 'exam-guide/demo-f-v1.0';
const DEMO_F_TOOLS_DOC_SLUG = 'platform/how-tool-use-works';

async function loadPersistedReleaseWithPool(pool: Pool, releaseId: string) {
  const client = await pool.connect();
  try {
    return await loadPersistedReleaseForGates(client, releaseId);
  } finally {
    client.release();
  }
}

function toYaml(doc: unknown): string {
  return stringifyYaml(doc, { aliasDuplicateObjects: false });
}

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
      `Synthetic ${prefix} exam guide sample stem number ${idx + 1} with unique marker ${prefix}_fp_anchor_${idx + 901} for similarity check.`
    )
  );
}

const UNIQUE_DOMAIN_SUBJECTS = [
  'invoice reconciliation ledger',
  'clinical intake processor',
  'warehouse pallet router',
  'maritime customs manifest',
  'compliance escalation inbox',
  'telemetry batch collector',
  'workspace manifest loader',
  'merchant onboarding queue',
  'fraud threshold verifier',
  'shipment tracking broker',
  'payroll audit exporter',
  'catalog pricing indexer',
  'warranty claim validator',
  'fleet dispatch coordinator',
  'energy meter aggregator',
  'reservation ledger sync',
  'insurance claim classifier',
];

const UNIQUE_FAILURE_MODES = [
  'stalls during burst retries',
  'drops nested array metadata',
  'emits unparsed prose tokens',
  'duplicates webhook callbacks',
  'truncates long payload frames',
  'skips schema boundary checks',
  'ignores transient backoff limits',
  'mixes untrusted user tags',
  'leaks stale cache segments',
  'breaks strict enum decoding',
  'mishandles partial stream chunks',
  'overwrites static prompt headers',
  'rejects malformed tool outputs',
];

const UNIQUE_CONTEXTS = [
  'regional failover',
  'nightly reconciliation',
  'multi-tenant ingestion',
  'peak checkout traffic',
  'cold worker startup',
  'schema migration rollout',
  'cross-zone replication',
  'batch replay recovery',
  'canary deployment verification',
  'partner webhook surge',
  'audit snapshot export',
];

const UNIQUE_VERBS = [
  'stabilizes',
  'hardens',
  'enforces',
  'verifies',
  'isolates',
  'constrains',
  'validates',
  'preserves',
  'safeguards',
  'guarantees',
  'normalizes',
  'protects',
];

function buildBalancedOptionSet(params: { seed: string; tag: string }): {
  options: Array<{
    option_id: string;
    text_markdown: string;
    distractor_flaw_type: 'wrong_scope_or_precedence' | null;
  }>;
  correctOptionId: string;
} {
  const opt0 = makeOpaqueOptionId(`${params.seed}:0`);
  const opt1 = makeOpaqueOptionId(`${params.seed}:1`);
  const opt2 = makeOpaqueOptionId(`${params.seed}:2`);
  const opt3 = makeOpaqueOptionId(`${params.seed}:3`);

  return {
    correctOptionId: opt0,
    options: [
      {
        option_id: opt0,
        text_markdown: `Apply strict schema check for ${params.tag} in code keeping clean state across normal runs`,
        distractor_flaw_type: null,
      },
      {
        option_id: opt1,
        text_markdown: `Repeat prose note for ${params.tag} keeping clean state across runs`,
        distractor_flaw_type: 'wrong_scope_or_precedence',
      },
      {
        option_id: opt2,
        text_markdown: `Set invented header toggle for ${params.tag} in runtime handler code, keeping clean state; logs (policy checked)`,
        distractor_flaw_type: 'wrong_scope_or_precedence',
      },
      {
        option_id: opt3,
        text_markdown: `Defer schema validation run for ${params.tag} in handler code, keeping clean state across fresh runs`,
        distractor_flaw_type: 'wrong_scope_or_precedence',
      },
    ],
  };
}

function makeGradedItem(params: {
  itemId: string;
  slotId?: string | null;
  omitSlotId?: boolean;
  primaryTs: string;
  lessonId: string;
  beatId: string;
  sourceRef: SourceRefInput;
  difficulty: 'foundational' | 'applied' | 'architectural';
  variantIndex: number;
  status?: 'active' | 'retired';
}): MockExamItemDocument {
  const { options, correctOptionId } = buildBalancedOptionSet({
    seed: params.itemId,
    tag: params.itemId.replace(/-/g, '_'),
  });
  const subj = UNIQUE_DOMAIN_SUBJECTS[params.variantIndex % UNIQUE_DOMAIN_SUBJECTS.length];
  const fail = UNIQUE_FAILURE_MODES[params.variantIndex % UNIQUE_FAILURE_MODES.length];
  const ctx = UNIQUE_CONTEXTS[params.variantIndex % UNIQUE_CONTEXTS.length];
  const verb = UNIQUE_VERBS[(params.variantIndex * 7) % UNIQUE_VERBS.length];
  const uniqueCode = `case_${params.itemId.replace(/[^a-z0-9]/gi, '_')}_${params.variantIndex}`;

  const item: MockExamItemDocument = {
    item_id: params.itemId,
    content_version: 1,
    primary_task_statement_id: params.primaryTs,
    secondary_task_statement_ids: [],
    difficulty: params.difficulty,
    stem_markdown: `During ${ctx} in ${uniqueCode} (${params.primaryTs}), a ${subj} ${fail} on worker shard ${params.variantIndex + 101}. Which implementation ${verb} reliable handling for ${uniqueCode}?`,
    source_refs: [{ ...params.sourceRef }],
    teaching_steps: [{ lesson_id: params.lessonId, beat_id: params.beatId }],
    status: params.status ?? 'active',
    options,
    answer_key: {
      correct_option_id: correctOptionId,
      per_option_rationales: Object.fromEntries(
        options.map((o) => [
          o.option_id,
          o.option_id === correctOptionId
            ? `Deterministic code-level contract validation directly satisfies ${params.primaryTs}.`
            : `This distractor omits deterministic contract enforcement required by ${params.primaryTs}.`,
        ])
      ),
      explanation_summary: `Enforce explicit deterministic validation in code for ${params.primaryTs}.`,
      grading_source_refs: [{ ...params.sourceRef }],
    },
  };

  if (!params.omitSlotId && params.slotId !== undefined) {
    item.slot_id = params.slotId;
  }

  return item;
}

function makeDiagramAsset(params: {
  assetId: string;
  lessonId: string;
  taskStatementIds: string[];
  sourceRef: SourceRefInput;
}): WidgetAssetDocument {
  return {
    asset_id: params.assetId,
    lesson_id: params.lessonId,
    widget_kind: 'architecture_diagram',
    title: `Architecture flow for ${params.lessonId}`,
    subtitle: 'Deterministic validation step along the request lifecycle',
    task_statement_ids: params.taskStatementIds,
    source_refs: [{ ...params.sourceRef }],
    layout: 'dag_lr',
    nodes: [
      { id: 'n_req', label: 'Typed Request', detail: 'Incoming payload', role: 'user' },
      { id: 'n_val', label: 'Code Validator', detail: 'Strict contract check', role: 'policy' },
      { id: 'n_out', label: 'Verified Reply', detail: 'Checked output', role: 'agent' },
    ],
    edges: [
      { from: 'n_req', to: 'n_val', label: 'check', kind: 'data' },
      { from: 'n_val', to: 'n_out', label: 'pass', kind: 'data' },
    ],
  };
}

function makeQuizAsset(params: {
  assetId: string;
  lessonId: string;
  beatId: string;
  taskStatementIds: string[];
  sourceRef: SourceRefInput;
}): WidgetAssetDocument {
  const { options, correctOptionId } = buildBalancedOptionSet({
    seed: params.assetId,
    tag: params.assetId,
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
    prompt_markdown: `Which practice ensures deterministic reliability for ${params.assetId}?`,
    options: options.map((o) => ({ option_id: o.option_id, label: o.text_markdown })),
    server_only: {
      correct_option_ids: [correctOptionId],
      per_option_rationales: Object.fromEntries(
        options.map((o) => [
          o.option_id,
          o.option_id === correctOptionId
            ? `Correct deterministic choice for ${params.assetId}.`
            : `Incorrect choice for ${params.assetId}.`,
        ])
      ),
      explanation_summary: `Always validate deterministic boundaries in application code for ${params.assetId}.`,
      grading_source_refs: [{ ...params.sourceRef }],
    },
  };
}

function buildDemoFPineconeAdapter(namespace: string): {
  chunks: RetrievedChunk[];
  adapter: PineconeTestAdapter;
} {
  const chunks: RetrievedChunk[] = [
    {
      id: 'demof_flat_chunk_guide_1',
      score: 0.99,
      docSlug: DEMO_F_GUIDE_DOC_SLUG,
      sectionKey: `${DEMO_F_GUIDE_DOC_SLUG}#overview`,
      headingPath: 'DEMO-F v1.0 Exam Guide > Messages API & Tool Overview',
      docTitle: 'DEMO-F v1.0 Exam Guide',
      citationUrl: `${DEMO_F_EXAM_GUIDE_PDF_URL}#page=1`,
      chunkText:
        'Messages API requests structure system instructions at the top level and alternating user and assistant content blocks with required max_tokens and clear tool definitions.',
      chunkIndex: 0,
      chunkCount: 1,
      sourcePortal: 'platform.claude.com',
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
      symbols: [],
      docVersion: '2026-12-29',
      productArea: 'exam-guide',
      scopeStatus: 'official',
    },
    {
      id: 'demof_flat_chunk_tools_1',
      score: 0.98,
      docSlug: DEMO_F_TOOLS_DOC_SLUG,
      sectionKey: `${DEMO_F_TOOLS_DOC_SLUG}#tool-definitions`,
      headingPath: 'Tool Use > How Tool Use Works > Tool Definitions',
      docTitle: 'Claude API — How Tool Use Works',
      citationUrl:
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works#tool-definitions',
      chunkText:
        'Define clear tool input schemas with explicit required properties and return structured is_error tool result payloads when tool calls fail.',
      chunkIndex: 0,
      chunkCount: 1,
      sourcePortal: 'platform.claude.com',
      examDomains: ['demof-d3'],
      taskStatements: ['demof-ts-3'],
      symbols: ['is_error'],
      docVersion: '2026-12-29',
      productArea: 'anthropic-api',
      scopeStatus: 'official',
    },
  ];
  return {
    chunks,
    adapter: createInMemoryPineconeAdapter(chunks, { namespace }),
  };
}

function buildDemoFStepSources(lessons: ReadonlyArray<LessonDocument>): SelectedStepSources[] {
  const guideText =
    'DEMO-F v1.0 Exam Guide objective overview for Messages API requests, content blocks, and deterministic validation.';
  const toolsText =
    'Official Claude API reference passage covering clear tool definitions and structured is_error responses.';

  const out: SelectedStepSources[] = [];
  for (const lesson of lessons) {
    for (const beat of lesson.teaching_beats) {
      out.push({
        lessonId: lesson.lesson_id,
        beatId: beat.beat_id,
        sources: [
          {
            rank: 1,
            origin: 'docs',
            sectionKey: `${DEMO_F_TOOLS_DOC_SLUG}#tool-definitions`,
            docSlug: DEMO_F_TOOLS_DOC_SLUG,
            docTitle: 'Claude API — How Tool Use Works',
            headingPath: 'Tool Use > How Tool Use Works > Tool Definitions',
            citationUrl:
              'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works#tool-definitions',
            scopeStatus: 'core',
            corpusVersion: '2026-12-29',
            closestChunkId: 'demof_flat_chunk_tools_1',
            parts: [
              {
                chunkId: 'demof_flat_chunk_tools_1',
                chunkIndex: 0,
                contentSha256: computeChunkSha256(toolsText),
                citationUrl:
                  'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works#tool-definitions',
                text: toolsText,
              },
            ],
          },
          {
            rank: 2,
            origin: 'exam_guide',
            sectionKey: `${DEMO_F_GUIDE_DOC_SLUG}#overview`,
            docSlug: DEMO_F_GUIDE_DOC_SLUG,
            docTitle: 'DEMO-F v1.0 Exam Guide',
            headingPath: 'DEMO-F v1.0 Exam Guide > Messages API & Tool Overview',
            citationUrl: `${DEMO_F_EXAM_GUIDE_PDF_URL}#page=1`,
            scopeStatus: 'core',
            corpusVersion: '2026-12-29',
            closestChunkId: 'demof_flat_chunk_guide_1',
            parts: [
              {
                chunkId: 'demof_flat_chunk_guide_1',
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

interface GeneratedDemoFRelease {
  rootDir: string;
  publicDir: string;
  privateDir: string;
  lessons: LessonDocument[];
  mockExamItemIdsByForm: Record<string, string[]>;
  correctOptionByItemId: Map<string, string>;
  cleanup: () => Promise<void>;
}

/**
 * Generates either a complete `full_course` DEMO-F v1.0 release (matching `DEMO_F_V1_0_CONTRACT`
 * verbatim: 8 domains, 8 TS, 8 topics, 8 lessons, 8 topic tests x 6 = 48 items, 2 x 70 flat mocks = 140 items)
 * OR a compact `hidden_course` flat-mock slice (2 lessons, 1 topic test, 1 x 6-item flat mock).
 */
async function generateSyntheticFlatDemoFRelease(options: {
  mode: 'full_course' | 'hidden_slice';
  namespace: string;
}): Promise<GeneratedDemoFRelease> {
  const contract = getExamContract('demo-f', '1.0');
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), `introspect-flat-demof-${options.mode}-`));
  const publicDir = path.join(rootDir, 'public');
  const privateDir = path.join(rootDir, 'private');

  await fs.mkdir(path.join(publicDir, 'lessons'), { recursive: true });
  await fs.mkdir(path.join(publicDir, 'assets'), { recursive: true });
  await fs.mkdir(path.join(privateDir, 'topic-tests'), { recursive: true });
  await fs.mkdir(path.join(privateDir, 'mock-exams'), { recursive: true });
  await fs.mkdir(path.join(privateDir, 'approvals'), { recursive: true });
  await fs.mkdir(path.join(privateDir, 'fingerprints'), { recursive: true });

  const isFull = options.mode === 'full_course';
  const activeDomainIds = isFull
    ? contract.examDomains.map((d) => d.domainId)
    : ['demof-d1', 'demof-d3'];

  const syllabus: SyllabusDocument = {
    syllabus_scope: isFull ? 'full' : 'subset',
    course_id: 'demo-f-v1.0',
    title: 'Claude Certified Demo – Foundations (Synthetic Flat Mock Test)',
    exam_code: 'DEMO-F',
    exam_guide_version: '1.0',
    summary:
      'Synthetic 8-domain test Course verifying flat Mock Exams, Gate 1 contract checks, and Postgres round-trips.',
    exam_domains: contract.examDomains.map((d) => ({
      domain_id: d.domainId,
      title: d.title,
      weight_percent: d.weightPercent,
      display_order: d.displayOrder,
    })),
    task_statements: contract.taskStatements.map((ts) => ({
      task_statement_id: ts.taskStatementId,
      domain_id: ts.domainId,
      title: ts.title,
      learner_label: ts.learner_label,
      description: `Practice deterministic patterns for ${ts.taskStatementId}.`,
      exam_guide_version: '1.0',
      is_v1_2_addition: false,
      display_order: ts.displayOrder,
    })),
    topics: contract.examDomains.map((d, idx) => ({
      topic_id: `demof-topic-${idx + 1}`,
      domain_id: d.domainId,
      title: `Topic ${idx + 1}: ${d.title}`,
      learner_title: `Applying ${d.title.toLowerCase()}`,
      summary: `Build reliable production behavior for ${d.title}.`,
      task_statement_ids: [`demof-ts-${idx + 1}`],
      display_order: idx + 1,
    })),
    topic_study_order: contract.examDomains.map((_, idx) => `demof-topic-${idx + 1}`),
    out_of_scope_rules: [],
  };

  await fs.writeFile(path.join(publicDir, 'syllabus.yaml'), toYaml(syllabus), 'utf8');

  const sourceRefTools: SourceRefInput = {
    ref_type: 'section_key',
    ref_value: `${DEMO_F_TOOLS_DOC_SLUG}#tool-definitions`,
    scope_constraint: 'standard',
  };
  const sourceRefGuide: SourceRefInput = {
    ref_type: 'section_key',
    ref_value: `${DEMO_F_GUIDE_DOC_SLUG}#overview`,
    scope_constraint: 'standard',
  };

  const lessons: LessonDocument[] = [];
  const lessonPaths: string[] = [];
  const assetPaths: string[] = [];
  const topicTestPaths: string[] = [];
  const mockExamPaths: string[] = [];
  const approvals: ContentApprovalDocument[] = [];
  const mockExamItemIdsByForm: Record<string, string[]> = {};
  const correctOptionByItemId = new Map<string, string>();
  let variantCounter = 0;

  // 1. Lessons & Widget Assets (8 for full_course, 2 for hidden_slice)
  for (const domainId of activeDomainIds) {
    const idx = Number(domainId.replace('demof-d', ''));
    const topicId = `demof-topic-${idx}`;
    const tsId = `demof-ts-${idx}`;
    const lessonId = `demof-lesson-${idx}`;
    const beatId = 'step_1_core';
    const diagramId = `demof_diag_${idx}`;
    const quizIds = [`demof_quiz_${idx}_1`, `demof_quiz_${idx}_2`, `demof_quiz_${idx}_3`];

    const diagram = makeDiagramAsset({
      assetId: diagramId,
      lessonId,
      taskStatementIds: [tsId],
      sourceRef: sourceRefTools,
    });
    const quizzes = quizIds.map((qid) =>
      makeQuizAsset({
        assetId: qid,
        lessonId,
        beatId,
        taskStatementIds: [tsId],
        sourceRef: sourceRefTools,
      })
    );
    const allLessonAssets = [diagram, ...quizzes];
    for (const asset of allLessonAssets) {
      const rel = `assets/${asset.asset_id}.yaml`;
      assetPaths.push(rel);
      await fs.writeFile(path.join(publicDir, rel), toYaml(asset), 'utf8');
    }

    const lesson: LessonDocument = {
      lesson_id: lessonId,
      topic_id: topicId,
      title: `Lesson ${idx}: Deterministic ${tsId} patterns`,
      learner_title: `Build clean ${tsId} code`,
      slug: lessonId,
      display_order: 1,
      is_lab: false,
      learning_goal: `Implement reliable application checks for ${tsId}.`,
      summary: `Step-by-step walkthrough of deterministic contracts for ${tsId}.`,
      task_statement_ids: [tsId],
      v1_2_flags: [],
      core_source_refs: [sourceRefTools, sourceRefGuide],
      out_of_scope_guardrails: [],
      checked_facts: [
        {
          id: `demof_fact_${idx}_a`,
          wrong_belief: `Prompt wording alone replaces code validation for ${tsId}.`,
          fact: `Application code must enforce deterministic schema checks for ${tsId}.`,
          sources: [`${DEMO_F_TOOLS_DOC_SLUG}#tool-definitions`],
          official_url:
            'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works',
          steps: [beatId],
        },
        {
          id: `demof_fact_${idx}_b`,
          wrong_belief: `Errors from ${tsId} calls should be ignored silently.`,
          fact: `Structured error payloads should be surfaced explicitly for ${tsId}.`,
          sources: [`${DEMO_F_GUIDE_DOC_SLUG}#overview`],
          official_url: `${DEMO_F_EXAM_GUIDE_PDF_URL}#page=1`,
          steps: [beatId],
        },
        {
          id: `demof_fact_${idx}_c`,
          wrong_belief: `Optional fields can be invented when missing in ${tsId}.`,
          fact: `Missing source values stay null rather than invented in ${tsId}.`,
          sources: [`${DEMO_F_TOOLS_DOC_SLUG}#tool-definitions`],
          official_url:
            'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works',
          steps: [beatId],
        },
      ],
      teaching_beats: [
        {
          beat_id: beatId,
          title: `Core deterministic check for ${tsId}`,
          target_concept: `Validate ${tsId} constraints in code rather than relying on prose alone.`,
          exam_traps: [`Skipping code-level checks for ${tsId}.`],
          check_goal: `Identify the deterministic validation boundary for ${tsId}.`,
          asset_ids: [diagramId],
          pinned_source_refs: [`${DEMO_F_TOOLS_DOC_SLUG}#tool-definitions`],
          learner: {
            title: `Check ${tsId} boundaries`,
            explain: `When handling ${tsId} in production services, place mandatory structural checks in deterministic application code so malformed values fail predictably before downstream steps run.`,
            try_it: 'Trace each box in the request flow diagram from input to verified reply.',
            opener: `Look at the flow diagram for ${tsId}. Where does strict validation sit?`,
            starters: [
              `Why validate ${tsId} in code?`,
              'What happens when a payload field is missing?',
              'How do structured errors help recovery?',
            ],
          },
        },
      ],
      widget_asset_ids: [diagramId],
      quiz_asset_ids: quizIds,
    };

    const lessonRel = `lessons/${lessonId}.yaml`;
    lessonPaths.push(lessonRel);
    lessons.push(lesson);
    await fs.writeFile(path.join(publicDir, lessonRel), toYaml(lesson), 'utf8');

    approvals.push({
      target_type: 'lesson',
      target_id: lessonId,
      content_sha256: computeLessonBundleSha256(lesson, allLessonAssets),
      approved_by: 'qa-bot@introspect.test',
      approved_at: '2026-12-29T12:00:00Z',
      adjudications: [],
    });
  }

  // 2. Topic Tests (8 x 6 = 48 items for full_course; 1 x 2 items for hidden_slice so failing opens a Fix Round)
  const topicTestDomains = isFull ? activeDomainIds : ['demof-d1'];
  const itemsPerTopicTest = isFull ? 6 : 2;
  for (const domainId of topicTestDomains) {
    const idx = Number(domainId.replace('demof-d', ''));
    const topicId = `demof-topic-${idx}`;
    const tsId = `demof-ts-${idx}`;
    const lessonId = `demof-lesson-${idx}`;
    const formId = `demof-tt-${idx}-end`;

    const ttItems: TopicTestItemDocument[] = [];
    for (let q = 1; q <= itemsPerTopicTest; q++) {
      const itemId = `demof-q-tt${idx}-${String(q).padStart(2, '0')}`;
      const slotId = `demof-slot-tt${idx}-${String(q).padStart(2, '0')}`;
      const difficulty =
        q === 1 ? 'foundational' : q <= 4 ? 'applied' : 'architectural';
      const item = makeGradedItem({
        itemId,
        slotId,
        primaryTs: tsId,
        lessonId,
        beatId: 'step_1_core',
        sourceRef: q % 2 === 0 ? sourceRefGuide : sourceRefTools,
        difficulty,
        variantIndex: variantCounter++,
      }) as TopicTestItemDocument;
      ttItems.push(item);
      correctOptionByItemId.set(itemId, item.answer_key.correct_option_id);

      approvals.push({
        target_type: 'item',
        target_id: itemId,
        content_sha256: computeItemContentSha256(item),
        approved_by: 'qa-bot@introspect.test',
        approved_at: '2026-12-29T12:00:00Z',
        blind_solve_status: 'agreed',
        blind_solver: 'blind-solver@introspect.test',
        blind_solved_at: '2026-12-29T12:05:00Z',
        blind_solve_selected_option_id: item.answer_key.correct_option_id,
        adjudications: [],
      });
    }

    const ttDoc: TopicTestDocument = {
      form_id: formId,
      stable_form_id: formId,
      form_kind: 'topic_test',
      form_role: 'end_of_topic',
      topic_id: topicId,
      title: `Topic ${idx} End Test`,
      slug: formId,
      display_order: 1,
      description: `Check understanding of ${tsId}.`,
      items: ttItems,
    };

    const ttRel = `topic-tests/${formId}.yaml`;
    topicTestPaths.push(`private:${ttRel}`);
    await fs.writeFile(path.join(privateDir, ttRel), toYaml(ttDoc), 'utf8');
  }

  // 3. Flat Mock Exams (NO `scenarios` key!)
  const mockConfigs: Array<{
    mockNum: number;
    split: Array<[string, number]>;
  }> = isFull
    ? [1, 2].map((mockNum) => ({
        mockNum,
        split: Object.entries(contract.mockShape.domainSplit),
      }))
    : [
        {
          mockNum: 1,
          split: [
            ['demof-d1', 3],
            ['demof-d3', 3],
          ],
        },
      ];

  for (const cfg of mockConfigs) {
    const formId = `demof-mock-${cfg.mockNum}`;
    const flatItems: MockExamItemDocument[] = [];
    let seq = 0;

    for (const [domainId, count] of cfg.split) {
      const domainIdx = Number(domainId.replace('demof-d', ''));
      const tsId = `demof-ts-${domainIdx}`;
      const lessonId = `demof-lesson-${domainIdx}`;

      for (let i = 0; i < count; i++) {
        seq++;
        const itemId = `demof-q-mock${cfg.mockNum}-${String(seq).padStart(2, '0')}`;
        // Distribute difficulty 20% foundational (14/70), 50% applied (35/70), 30% architectural (21/70)
        const difficulty: 'foundational' | 'applied' | 'architectural' =
          seq <= 14 ? 'foundational' : seq <= 49 ? 'applied' : 'architectural';

        // Exercise omitted slot_id, explicit null slot_id, AND optional valid prefixed slot_id!
        const slotMode = seq % 3;
        const item = makeGradedItem({
          itemId,
          omitSlotId: slotMode === 1,
          slotId:
            slotMode === 2
              ? null
              : slotMode === 0
                ? `demof-slot-mock${cfg.mockNum}-${String(seq).padStart(2, '0')}`
                : undefined,
          primaryTs: tsId,
          lessonId,
          beatId: 'step_1_core',
          sourceRef: isFull && seq % 2 === 0 ? sourceRefGuide : sourceRefTools,
          difficulty,
          variantIndex: variantCounter++,
        });

        flatItems.push(item);
        correctOptionByItemId.set(itemId, item.answer_key.correct_option_id);

        approvals.push({
          target_type: 'item',
          target_id: itemId,
          content_sha256: computeItemContentSha256(item),
          approved_by: 'qa-bot@introspect.test',
          approved_at: '2026-12-29T12:00:00Z',
          blind_solve_status: 'agreed',
          blind_solver: 'blind-solver@introspect.test',
          blind_solved_at: '2026-12-29T12:05:00Z',
          blind_solve_selected_option_id: item.answer_key.correct_option_id,
          adjudications: [],
        });
      }
    }

    mockExamItemIdsByForm[formId] = flatItems.map((it) => it.item_id);

    // Strictly omit `scenarios` so hashes match Gate 2 Postgres rebuilds!
    const mockManifest: MockExamManifestDocument = {
      form_id: formId,
      stable_form_id: formId,
      form_kind: 'mock_exam',
      form_role: 'mock',
      title: `Demo Foundations Mock Exam ${cfg.mockNum}`,
      slug: `demo-mock-${cfg.mockNum}`,
      time_limit_seconds: 7200,
      display_order: cfg.mockNum,
      description: `Full-length timed flat mock exam ${cfg.mockNum} for Demo Foundations.`,
      items: flatItems,
    };

    const mockRel = `mock-exams/${formId}.yaml`;
    mockExamPaths.push(`private:${mockRel}`);
    await fs.writeFile(path.join(privateDir, mockRel), toYaml(mockManifest), 'utf8');
  }

  // 4. Approvals ledger (0 Scenario approvals for flat mocks!) & 3 synthetic sample fingerprints
  await fs.writeFile(
    path.join(privateDir, 'approvals', 'approvals.yaml'),
    toYaml({ schema_version: 1, approvals }),
    'utf8'
  );
  await fs.writeFile(
    path.join(privateDir, 'fingerprints', 'exam-guide-demo-f-samples.yaml'),
    toYaml({ schema_version: 1, samples: buildSampleFingerprints('demof', 3) }),
    'utf8'
  );

  // 5. Public release-manifest.yaml
  const releaseManifest = {
    schema_version: 1,
    version_label: `demo-f-flat-${options.mode}-v1`,
    pinecone_namespace: options.namespace,
    syllabus: 'syllabus.yaml',
    lessons: lessonPaths,
    widget_assets: assetPaths,
    topic_tests: topicTestPaths,
    mock_exams: mockExamPaths,
    approvals: 'private:approvals/approvals.yaml',
  };
  await fs.writeFile(
    path.join(publicDir, 'release-manifest.yaml'),
    toYaml(releaseManifest),
    'utf8'
  );

  return {
    rootDir,
    publicDir,
    privateDir,
    lessons,
    mockExamItemIdsByForm,
    correctOptionByItemId,
    cleanup: async () => {
      await fs.rm(rootDir, { recursive: true, force: true });
    },
  };
}

describe('Ticket #213 Checkpoint 1 — Flat Mock Exam schemas, loader & Draft PR validator', () => {
  const sampleFlatItem = makeGradedItem({
    itemId: 'demof-q-schema-01',
    omitSlotId: true,
    primaryTs: 'demof-ts-1',
    lessonId: 'demof-lesson-1',
    beatId: 'step_1_core',
    sourceRef: {
      ref_type: 'section_key',
      ref_value: `${DEMO_F_GUIDE_DOC_SLUG}#overview`,
      scope_constraint: 'standard',
    },
    difficulty: 'applied',
    variantIndex: 1,
  });

  const baseManifest = {
    form_id: 'demof-mock-1',
    stable_form_id: 'demof-mock-1',
    form_kind: 'mock_exam' as const,
    form_role: 'mock' as const,
    title: 'Demo Foundations Mock Exam 1',
    slug: 'demo-mock-1',
    time_limit_seconds: 7200,
    display_order: 1,
    description: 'Timed flat mock exam.',
  };

  it('MockExamManifestSchema enforces mutual exclusion, omits unused fields (no defaults), validates positive-int timer, and checks flat item_id & active slot_id uniqueness', () => {
    // 1. Rejects neither scenarios nor items
    expect(MockExamManifestSchema.safeParse(baseManifest).success).toBe(false);

    // 2. Rejects both scenarios and items
    expect(
      MockExamManifestSchema.safeParse({
        ...baseManifest,
        scenarios: ['scenarios/s1.yaml'],
        items: [sampleFlatItem],
      }).success
    ).toBe(false);

    // 3. Rejects non-positive / non-integer time_limit_seconds; accepts positive integer (3600 or 7200)
    expect(
      MockExamManifestSchema.safeParse({
        ...baseManifest,
        time_limit_seconds: 0,
        items: [sampleFlatItem],
      }).success
    ).toBe(false);
    expect(
      MockExamManifestSchema.safeParse({
        ...baseManifest,
        time_limit_seconds: -120,
        items: [sampleFlatItem],
      }).success
    ).toBe(false);
    expect(
      MockExamManifestSchema.safeParse({
        ...baseManifest,
        time_limit_seconds: 7200.5,
        items: [sampleFlatItem],
      }).success
    ).toBe(false);
    expect(
      MockExamManifestSchema.safeParse({
        ...baseManifest,
        time_limit_seconds: 3600,
        items: [sampleFlatItem],
      }).success
    ).toBe(true);

    // 4. Preserves NO defaults on omitted fields so canonical hashes stay byte-identical
    const parsedFlat = MockExamManifestSchema.parse({
      ...baseManifest,
      items: [sampleFlatItem],
    });
    expect('scenarios' in parsedFlat).toBe(false);
    expect(parsedFlat.scenarios).toBeUndefined();
    expect(parsedFlat.items).toHaveLength(1);
    expect('slot_id' in parsedFlat.items![0]).toBe(false);

    const parsedScenario = MockExamManifestSchema.parse({
      ...baseManifest,
      scenarios: ['scenarios/s1.yaml'],
    });
    expect('items' in parsedScenario).toBe(false);
    expect(parsedScenario.items).toBeUndefined();

    // 5. Rejects duplicate item_id in flat items
    expect(
      MockExamManifestSchema.safeParse({
        ...baseManifest,
        items: [sampleFlatItem, { ...sampleFlatItem }],
      }).success
    ).toBe(false);

    // 6. Rejects duplicate non-null active slot_id in flat items, while allowing multiple null/omitted & retired duplicates
    const itemWithSlotA = makeGradedItem({
      itemId: 'demof-q-slot-01',
      slotId: 'demof-slot-dup-01',
      primaryTs: 'demof-ts-1',
      lessonId: 'demof-lesson-1',
      beatId: 'step_1_core',
      sourceRef: {
        ref_type: 'section_key',
        ref_value: `${DEMO_F_GUIDE_DOC_SLUG}#overview`,
        scope_constraint: 'standard',
      },
      difficulty: 'applied',
      variantIndex: 2,
    });
    const itemWithSlotB = makeGradedItem({
      itemId: 'demof-q-slot-02',
      slotId: 'demof-slot-dup-01',
      primaryTs: 'demof-ts-1',
      lessonId: 'demof-lesson-1',
      beatId: 'step_1_core',
      sourceRef: {
        ref_type: 'section_key',
        ref_value: `${DEMO_F_GUIDE_DOC_SLUG}#overview`,
        scope_constraint: 'standard',
      },
      difficulty: 'applied',
      variantIndex: 3,
    });
    expect(
      MockExamManifestSchema.safeParse({
        ...baseManifest,
        items: [itemWithSlotA, itemWithSlotB],
      }).success
    ).toBe(false);

    const retiredDup = { ...itemWithSlotB, status: 'retired' as const };
    const nullSlot1 = makeGradedItem({
      itemId: 'demof-q-slot-03',
      slotId: null,
      primaryTs: 'demof-ts-1',
      lessonId: 'demof-lesson-1',
      beatId: 'step_1_core',
      sourceRef: {
        ref_type: 'section_key',
        ref_value: `${DEMO_F_GUIDE_DOC_SLUG}#overview`,
        scope_constraint: 'standard',
      },
      difficulty: 'applied',
      variantIndex: 4,
    });
    const nullSlot2 = makeGradedItem({
      itemId: 'demof-q-slot-04',
      slotId: null,
      primaryTs: 'demof-ts-1',
      lessonId: 'demof-lesson-1',
      beatId: 'step_1_core',
      sourceRef: {
        ref_type: 'section_key',
        ref_value: `${DEMO_F_GUIDE_DOC_SLUG}#overview`,
        scope_constraint: 'standard',
      },
      difficulty: 'applied',
      variantIndex: 5,
    });
    const mixedValid = MockExamManifestSchema.safeParse({
      ...baseManifest,
      items: [sampleFlatItem, itemWithSlotA, retiredDup, nullSlot1, nullSlot2],
    });
    expect(mixedValid.success).toBe(true);

    // 7. getMockExamItems helper works identically for flat & scenario shapes
    expect(getMockExamItems({ items: [sampleFlatItem, nullSlot1] }).map((i) => i.item_id)).toEqual([
      sampleFlatItem.item_id,
      nullSlot1.item_id,
    ]);
    expect(
      getMockExamItems({
        scenarios: [
          {
            scenario_id: 'demof-s1',
            archetype: 'A1',
            title: 'Scenario 1',
            body_markdown: 'A realistic scenario setup body with more than twenty characters.',
            artifacts: [],
            source_refs: [],
            display_order: 1,
            items: [sampleFlatItem],
          },
          {
            scenario_id: 'demof-s2',
            archetype: 'A2',
            title: 'Scenario 2',
            body_markdown: 'Another realistic scenario setup body with more than twenty characters.',
            artifacts: [],
            source_refs: [],
            display_order: 2,
            items: [nullSlot1],
          },
        ],
      }).map((i) => i.item_id)
    ).toEqual([sampleFlatItem.item_id, nullSlot1.item_id]);
  });

  it('enforces exam contract Scenario mode, time_limit_seconds, missing-contract rejection, and domain-less Topic blocker', async () => {
    const slice = await generateSyntheticFlatDemoFRelease({
      mode: 'hidden_slice',
      namespace: 'demo-f-contract-checks',
    });

    try {
      // 1. Refuse time_limit_seconds != 7200 on demo-f in both loader and validator
      const mockFile = path.join(slice.privateDir, 'mock-exams', 'demof-mock-1.yaml');
      const originalMockYaml = await fs.readFile(mockFile, 'utf8');
      await fs.writeFile(
        mockFile,
        originalMockYaml.replace('time_limit_seconds: 7200', 'time_limit_seconds: 3600'),
        'utf8'
      );

      await expect(
        loadContentRelease({ dir: slice.publicDir, privateDir: slice.privateDir })
      ).rejects.toThrow(/time_limit_seconds/i);

      const timerReport = await validateContentRelease({
        publicDir: slice.publicDir,
        privateDir: slice.privateDir,
        exam: 'demo-f',
      });
      expect(timerReport.ok).toBe(false);
      expect(timerReport.blockers.some((b) => b.code === 'MOCK_EXAM_TIME_LIMIT_MISMATCH')).toBe(
        true
      );

      // Restore valid flat mock
      await fs.writeFile(mockFile, originalMockYaml, 'utf8');

      // 2. Refuse Scenario-based mock on flat demo-f contract
      const scenarioMock = {
        form_id: 'demof-mock-1',
        stable_form_id: 'demof-mock-1',
        form_kind: 'mock_exam',
        form_role: 'mock',
        title: 'Demo Foundations Mock Exam 1',
        slug: 'demo-mock-1',
        time_limit_seconds: 7200,
        display_order: 1,
        description: 'Wrong shape for demo-f.',
        scenarios: [
          {
            scenario_id: 'demof-scen-1',
            archetype: 'A1',
            title: 'Disallowed Scenario',
            body_markdown: 'This Scenario should be rejected on flat-mock exam demo-f.',
            artifacts: [],
            source_refs: [],
            display_order: 1,
            items: [sampleFlatItem],
          },
        ],
      };
      await fs.writeFile(mockFile, toYaml(scenarioMock), 'utf8');
      await expect(
        loadContentRelease({ dir: slice.publicDir, privateDir: slice.privateDir })
      ).rejects.toThrow(/flat items.*scenariosEnabled=false|scenarios/i);

      const shapeReport = await validateContentRelease({
        publicDir: slice.publicDir,
        privateDir: slice.privateDir,
        exam: 'demo-f',
      });
      expect(shapeReport.ok).toBe(false);
      expect(shapeReport.blockers.some((b) => b.code === 'MOCK_EXAM_SHAPE_MISMATCH')).toBe(true);

      // Restore valid flat mock
      await fs.writeFile(mockFile, originalMockYaml, 'utf8');

      // 3. Refuse flat mock on Scenario-based ccar-f contract
      const ccarfRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-ccarf-flat-reject-'));
      try {
        await fs.cp(MILESTONE_1_DIR, ccarfRoot, { recursive: true });
        const ccarfMockPath = path.join(ccarfRoot, 'mock-exams', 'mock-1-fixture', 'manifest.yaml');
        const flatCcarfItem = makeGradedItem({
          itemId: 'q-m1-flat-01',
          omitSlotId: true,
          primaryTs: '1.4',
          lessonId: 'topic-1-3-lesson-3',
          beatId: 'beat_1_identity_gate',
          sourceRef: {
            ref_type: 'section_key',
            ref_value: 'agent-sdk/hooks#outputs',
            scope_constraint: 'standard',
          },
          difficulty: 'applied',
          variantIndex: 10,
        });
        await fs.writeFile(
          ccarfMockPath,
          toYaml({
            form_id: 'mock-exam-1',
            stable_form_id: 'mock-exam-1',
            form_kind: 'mock_exam',
            form_role: 'mock',
            title: 'Mock Exam 1',
            slug: 'mock-exam-1',
            time_limit_seconds: 7200,
            display_order: 1,
            description: 'Disallowed flat mock on ccar-f.',
            items: [flatCcarfItem],
          }),
          'utf8'
        );

        await expect(loadContentRelease({ dir: ccarfRoot })).rejects.toThrow(/scenarios/i);
        const ccarfReport = await validateContentRelease({
          publicDir: ccarfRoot,
          exam: 'ccar-f',
        });
        expect(ccarfReport.ok).toBe(false);
        expect(ccarfReport.blockers.some((b) => b.code === 'MOCK_EXAM_SHAPE_MISMATCH')).toBe(true);
      } finally {
        await fs.rm(ccarfRoot, { recursive: true, force: true });
      }

      // 4. Reject non-public-only read of a registered exam with no contract (ccdv-f)
      const ccdvfRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-ccdvf-nocontract-'));
      try {
        await fs.cp(slice.publicDir, path.join(ccdvfRoot, 'public'), { recursive: true });
        await fs.cp(slice.privateDir, path.join(ccdvfRoot, 'private'), { recursive: true });

        // Rewrite demof- / DEMO-F / demof_ -> ccdvf- / CCDV-F / ccdvf_
        const rewriteDir = async (dirPath: string) => {
          const entries = await fs.readdir(dirPath, { withFileTypes: true });
          for (const entry of entries) {
            const full = path.join(dirPath, entry.name);
            if (entry.isDirectory()) {
              await rewriteDir(full);
            } else if (entry.name.endsWith('.yaml')) {
              const raw = await fs.readFile(full, 'utf8');
              const rewritten = raw
                .replace(/DEMO-F/g, 'CCDV-F')
                .replace(/demo-f/g, 'ccdv-f')
                .replace(/demof-/g, 'ccdvf-')
                .replace(/demof_/g, 'ccdvf_');
              const newName = entry.name.replace(/demof-/g, 'ccdvf-').replace(/demof_/g, 'ccdvf_');
              const newFull = path.join(dirPath, newName);
              await fs.writeFile(newFull, rewritten, 'utf8');
              if (newFull !== full) await fs.unlink(full);
            }
          }
        };
        await rewriteDir(ccdvfRoot);

        await expect(
          loadContentRelease({
            dir: path.join(ccdvfRoot, 'public'),
            privateDir: path.join(ccdvfRoot, 'private'),
          })
        ).rejects.toThrow(/No registered Exam contract/i);

        const noContractReport = await validateContentRelease({
          publicDir: path.join(ccdvfRoot, 'public'),
          privateDir: path.join(ccdvfRoot, 'private'),
          exam: 'ccdv-f',
        });
        expect(noContractReport.ok).toBe(false);
        expect(
          noContractReport.blockers.some((b) => b.code === 'GATE0_UNREGISTERED_EXAM_CONTRACT')
        ).toBe(true);
      } finally {
        await fs.rm(ccdvfRoot, { recursive: true, force: true });
      }

      // 5. Draft PR validator blocks a domain-less / unknown-domain Topic instead of silently falling back to 'd1'
      const loaded = await loadContentRelease({
        dir: slice.publicDir,
        privateDir: slice.privateDir,
        requireApprovals: true,
      });
      const mutated = structuredClone(loaded);
      // Force an empty/unknown domain_id on Topic 1 to test defense-in-depth blocker
      (mutated.syllabus.topics[0] as { domain_id: string }).domain_id = '';
      const qaReport = runDraftPrQaOnLoadedRelease(mutated);
      expect(qaReport.ok).toBe(false);
      expect(qaReport.blockers.some((b) => b.code === 'UNKNOWN_TOPIC_EXAM_DOMAIN')).toBe(true);
    } finally {
      await slice.cleanup();
    }
  });
});

describe('Ticket #213 Checkpoint 1 — Complete 2x70 flat demo-f full_course open-course in Postgres', () => {
  it(
    'publishes, activates, opens (Gates 0–3), rebuilds null-Scenario flat mocks with exact hashes, and enforces Gate 1 contract checks',
    async () => {
      const namespace = 'demo-f-full-flat-v1';
      const releaseId = 'rel-demof-full-flat-v1';
      const fixture = await generateSyntheticFlatDemoFRelease({
        mode: 'full_course',
        namespace,
      });
      const db = await createIsolatedTestDatabase('flat_full_213');
      const pool = new Pool({ connectionString: db.connectionString });

      try {
        await runMigrations({ connectionString: db.connectionString });
        const { adapter: pineconeAdapter } = buildDemoFPineconeAdapter(namespace);
        const selectedStepSources = buildDemoFStepSources(fixture.lessons);
        const gateStepSources = async () => summarizeStepSources(selectedStepSources);

        // 1. Draft PR validation in releaseMode passes cleanly with 0 blockers & 0 Scenarios
        const qa = await validateContentRelease({
          publicDir: fixture.publicDir,
          privateDir: fixture.privateDir,
          exam: 'demo-f',
          releaseMode: true,
        });
        expect(qa.blockers).toEqual([]);
        expect(qa.ok).toBe(true);
        expect(qa.summary.scenarios).toBe(0);
        expect(qa.summary.mockExams).toBe(2);
        expect(qa.summary.mockExamItems).toBe(140);
        expect(qa.summary.topicTests).toBe(8);
        expect(qa.summary.topicTestItems).toBe(48);

        // 2. Publish with full_course profile (NO examContractOverride — uses registered DEMO_F_V1_0_CONTRACT!)
        const published = await publishRelease({
          dir: fixture.publicDir,
          privateDir: fixture.privateDir,
          exam: 'demo-f',
          releaseId,
          namespace,
          actor: 'flat-mock-test@introspect.test',
          databaseUrl: db.connectionString,
          releaseProfile: 'full_course',
          pineconeAdapter,
          stepSources: selectedStepSources,
          enforceLatencyGate: false,
        });
        expect(published.counts.scenarios).toBe(0);
        expect(published.counts.mockExams).toBe(2);
        expect(published.counts.topicTests).toBe(8);
        expect(published.counts.items).toBe(188);
        expect(published.gateReport?.ok).toBe(true);

        // 3. Verify Postgres persistence: 0 rows in scenarios, 140 null-scenario_id form_items in display_order 1..70
        const scenCountRes = await pool.query<{ count: string }>(
          `SELECT count(*)::text AS count FROM scenarios WHERE content_release_id = $1`,
          [releaseId]
        );
        expect(Number(scenCountRes.rows[0].count)).toBe(0);

        for (const formId of ['demof-mock-1', 'demof-mock-2']) {
          const formRowRes = await pool.query<{ time_limit_seconds: number | null }>(
            `SELECT time_limit_seconds FROM assessment_forms WHERE content_release_id = $1 AND form_id = $2`,
            [releaseId, formId]
          );
          expect(Number(formRowRes.rows[0].time_limit_seconds)).toBe(7200);

          const fiRes = await pool.query<{
            item_id: string;
            scenario_id: string | null;
            display_order: number;
          }>(
            `SELECT item_id, scenario_id, display_order
               FROM form_items
              WHERE content_release_id = $1
                AND form_id = $2
              ORDER BY display_order ASC`,
            [releaseId, formId]
          );
          expect(fiRes.rows).toHaveLength(70);
          expect(fiRes.rows.every((r) => r.scenario_id === null)).toBe(true);
          expect(fiRes.rows.map((r) => Number(r.display_order))).toEqual(
            Array.from({ length: 70 }, (_, idx) => idx + 1)
          );
          expect(fiRes.rows.map((r) => r.item_id)).toEqual(fixture.mockExamItemIdsByForm[formId]);
        }

        // 4. Verify Gate 2 Postgres rebuilder round-trips null-Scenario flat mocks with IDENTICAL manifest_hash
        const rebuilt = await loadPersistedReleaseWithPool(pool, releaseId);
        expect(rebuilt.manifestHashMismatch).toBeNull();
        expect(rebuilt.loaded.manifestHash).toBe(published.manifestHash);
        expect(rebuilt.loaded.mockExams).toHaveLength(2);
        for (const rebuiltMock of rebuilt.loaded.mockExams) {
          expect('scenarios' in rebuiltMock).toBe(false);
          expect(rebuiltMock.scenarios).toBeUndefined();
          expect(rebuiltMock.items).toHaveLength(70);
          expect(rebuiltMock.time_limit_seconds).toBe(7200);
          expect(rebuiltMock.items!.map((it) => it.item_id)).toEqual(
            fixture.mockExamItemIdsByForm[rebuiltMock.form_id]
          );
        }

        // 5. Activate with full_course profile
        const activated = await activateRelease({
          exam: 'demo-f',
          releaseId,
          namespace,
          actor: 'flat-mock-test@introspect.test',
          reason: 'Activate full 2x70 flat demo-f release',
          databaseUrl: db.connectionString,
          releaseProfile: 'full_course',
          pineconeAdapter,
          enforceLatencyGate: false,
        });
        expect(activated.ok).toBe(true);
        expect(activated.gateReport?.ok).toBe(true);

        // 6. Open course (full Gates 0–3 on persisted release -> live_since IS NOT NULL)
        const opened = await openCourse({
          exam: 'demo-f',
          actor: 'flat-mock-test@introspect.test',
          reason: 'Open full 2x70 flat demo-f course after Gates 0-3',
          databaseUrl: db.connectionString,
          pineconeAdapter,
          enforceLatencyGate: false,
        });
        expect(opened.ok).toBe(true);
        expect(opened.liveSince).not.toBeNull();
        expect(opened.gateReport?.ok).toBe(true);

        // 7. Gate 1 contract checks: full_course blocks flat mock count/split/weight mismatches,
        //    while hidden_course & fixture_slice skip full-course inventory counts
        const mutatedMissingItem = structuredClone(rebuilt.loaded);
        mutatedMissingItem.mockExams[0].items!.pop();
        const fullGateFail = await evaluateReleaseGates({
          loaded: mutatedMissingItem,
          namespace,
          releaseProfile: 'full_course',
          sampleFingerprints: buildSampleFingerprints('demof', 3),
          pineconeAdapter,
          stepSources: gateStepSources,
          enforceLatencyGate: false,
        });
        expect(fullGateFail.ok).toBe(false);
        const failCodes = new Set(fullGateFail.blockers.map((b) => b.code));
        expect(failCodes.has('GATE1_MOCK_ITEM_COUNT_MISMATCH')).toBe(true);
        expect(failCodes.has('GATE1_MOCK_DOMAIN_SPLIT_MISMATCH')).toBe(true);

        for (const nonFullProfile of ['hidden_course', 'fixture_slice'] as const) {
          const relaxedReport = await evaluateReleaseGates({
            loaded: mutatedMissingItem,
            namespace,
            releaseProfile: nonFullProfile,
            sampleFingerprints: buildSampleFingerprints('demof', 3),
            pineconeAdapter,
            stepSources: gateStepSources,
            enforceLatencyGate: false,
          });
          const gate1Blockers = relaxedReport.blockers.filter(
            (b) => b.category === 'release_inventory'
          );
          expect(gate1Blockers, `${nonFullProfile} should skip Gate 1 full-course counts`).toEqual([]);
        }
      } finally {
        await pool.end();
        await db.drop();
        await fixture.cleanup();
      }
    },
    90_000
  );
});

describe('Ticket #213 Checkpoint 1 — Hidden-course flat-mock slice Postgres attempt, grading, Fix Round & drift checks', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  let fixture: GeneratedDemoFRelease;
  const demoReleaseId = 'rel-demof-hidden-flat-v1';
  const demoNamespace = 'demo-f-hidden-flat-v1';
  const ccarfReleaseId = 'rel-ccarf-m1-coexist-v1';
  const ccarfNamespace = 'cca-f-m1-coexist-v1';

  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    fixture = await generateSyntheticFlatDemoFRelease({
      mode: 'hidden_slice',
      namespace: demoNamespace,
    });
    db = await createIsolatedTestDatabase('flat_hidden_213');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await closeDbPools();

    await runMigrations({ connectionString: db.connectionString });
    pool = new Pool({ connectionString: db.connectionString });
    clearImmutableReleaseCachesForTests(pool);

    // 1. Publish & activate ccar-f milestone-1 so we can hold an open ccar-f Fix Round concurrently
    await publishRelease({
      dir: MILESTONE_1_DIR,
      exam: 'ccar-f',
      releaseId: ccarfReleaseId,
      namespace: ccarfNamespace,
      actor: 'flat-test@introspect.test',
      databaseUrl: db.connectionString,
      releaseProfile: 'fixture_slice',
    });
    await activateRelease({
      exam: 'ccar-f',
      releaseId: ccarfReleaseId,
      namespace: ccarfNamespace,
      actor: 'flat-test@introspect.test',
      reason: 'Seed active ccar-f release for cross-exam Fix Round isolation check',
      databaseUrl: db.connectionString,
      releaseProfile: 'fixture_slice',
    });
    // Attach teaching_steps_json to ccar-f tt-1-3-end items so startFixRoundForAttempt produces an open ccar-f Fix Round
    await pool.query(
      `UPDATE items
          SET teaching_steps_json = '[{"lesson_id":"topic-1-3-lesson-3","beat_id":"beat_1_identity_gate"}]'::jsonb
        WHERE content_release_id = $1
          AND item_id IN (
            SELECT item_id FROM form_items
             WHERE content_release_id = $1 AND form_id = 'tt-1-3-end'
          )`,
      [ccarfReleaseId]
    );

    // 2. Publish & activate smaller demo-f hidden_course flat-mock slice
    const { adapter: pineconeAdapter } = buildDemoFPineconeAdapter(demoNamespace);
    const selectedStepSources = buildDemoFStepSources(fixture.lessons);

    const pub = await publishRelease({
      dir: fixture.publicDir,
      privateDir: fixture.privateDir,
      exam: 'demo-f',
      releaseId: demoReleaseId,
      namespace: demoNamespace,
      actor: 'flat-test@introspect.test',
      databaseUrl: db.connectionString,
      releaseProfile: 'hidden_course',
      pineconeAdapter,
      stepSources: selectedStepSources,
      enforceLatencyGate: false,
    });
    expect(pub.counts.scenarios).toBe(0);
    expect(pub.counts.mockExams).toBe(1);

    await activateRelease({
      exam: 'demo-f',
      releaseId: demoReleaseId,
      namespace: demoNamespace,
      actor: 'flat-test@introspect.test',
      reason: 'Activate hidden demo-f flat-mock slice',
      databaseUrl: db.connectionString,
      releaseProfile: 'hidden_course',
      pineconeAdapter,
      enforceLatencyGate: false,
    });
  }, 60_000);

  afterAll(async () => {
    clearImmutableReleaseCachesForTests(pool);
    await closeDbPools();
    if (prevEnv.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    if (prevEnv.DATABASE_URL_UNPOOLED === undefined) delete process.env.DATABASE_URL_UNPOOLED;
    else process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;

    await pool.end();
    await db.drop();
    await fixture.cleanup();
  });

  it('rebuilds with identical hash, starts flat mock in display_order, grades, writes empty scenario_breakdown_json, updates prefixed review_flags, and closes only demo-f Fix Round', async () => {
    // 1. Gate 2 DB rebuilder produces exact manifest_hash & omits scenarios
    const rebuilt = await loadPersistedReleaseWithPool(pool, demoReleaseId);
    expect(rebuilt.manifestHashMismatch).toBeNull();
    expect(rebuilt.loaded.mockExams).toHaveLength(1);
    expect(rebuilt.loaded.mockExams[0].scenarios).toBeUndefined();
    expect(rebuilt.loaded.mockExams[0].items?.map((i) => i.item_id)).toEqual(
      fixture.mockExamItemIdsByForm['demof-mock-1']
    );

    // 2. Seed learner and open BOTH a ccar-f Fix Round and a demo-f Fix Round
    const learner = await upsertLearnerByWorkOsUserId(
      'workos_flat_mock_learner_213',
      'flat-learner@introspect.test'
    );

    // 2a. Fail ccar-f Topic Test -> start open ccar-f Fix Round
    const ccarfKeysRes = await pool.query<{ item_id: string; correct_option_id: string }>(
      `SELECT item_id, correct_option_id FROM item_keys WHERE content_release_id = $1`,
      [ccarfReleaseId]
    );
    const ccarfKeyMap = new Map(ccarfKeysRes.rows.map((r) => [r.item_id, r.correct_option_id]));

    const ccarfStart = await startAssessmentAttempt({
      learnerId: learner.id,
      formId: 'tt-1-3-end',
      action: 'start',
      examContext: {
        examCode: 'ccar-f',
        releaseId: ccarfReleaseId,
        namespace: ccarfNamespace,
      },
    });
    expect(ccarfStart.ok).toBe(true);
    if (!ccarfStart.ok) throw new Error(JSON.stringify(ccarfStart));
    const ccarfAttempt = await getAttemptForLearner(learner.id, ccarfStart.attemptId);
    expect(ccarfAttempt).not.toBeNull();
    for (const item of ccarfAttempt!.items) {
      const wrongOpt = item.options.find((o) => o.optionId !== ccarfKeyMap.get(item.itemId))!;
      const saved = await saveAttemptResponse({
        learnerId: learner.id,
        attemptId: ccarfAttempt!.attemptId,
        itemPosition: item.itemPosition,
        selectedOptionId: wrongOpt.optionId,
        flagged: false,
        sequenceRev: 1,
      });
      expect(saved.ok).toBe(true);
    }
    const ccarfSubmit = await submitAttempt({
      learnerId: learner.id,
      attemptId: ccarfAttempt!.attemptId,
    });
    expect(ccarfSubmit.ok).toBe(true);

    const ccarfFix = await startFixRoundForAttempt(pool, {
      learnerId: learner.id,
      attemptId: ccarfAttempt!.attemptId,
      examId: 'ccar-f',
      targetReleaseId: ccarfReleaseId,
    });
    expect(ccarfFix.ok).toBe(true);

    // 2b. Fail demo-f Topic Test -> start open demo-f Fix Round
    const demoTtStart = await startAssessmentAttempt({
      learnerId: learner.id,
      formId: 'demof-tt-1-end',
      action: 'start',
      examContext: {
        examCode: 'demo-f',
        releaseId: demoReleaseId,
        namespace: demoNamespace,
      },
    });
    expect(demoTtStart.ok).toBe(true);
    if (!demoTtStart.ok) throw new Error(JSON.stringify(demoTtStart));
    const demoTtAttempt = await getAttemptForLearner(learner.id, demoTtStart.attemptId);
    expect(demoTtAttempt).not.toBeNull();
    for (const item of demoTtAttempt!.items) {
      const wrongOpt = item.options.find(
        (o) => o.optionId !== fixture.correctOptionByItemId.get(item.itemId)
      )!;
      await saveAttemptResponse({
        learnerId: learner.id,
        attemptId: demoTtAttempt!.attemptId,
        itemPosition: item.itemPosition,
        selectedOptionId: wrongOpt.optionId,
        flagged: false,
        sequenceRev: 1,
      });
    }
    const demoTtSubmit = await submitAttempt({
      learnerId: learner.id,
      attemptId: demoTtAttempt!.attemptId,
    });
    expect(demoTtSubmit.ok, JSON.stringify(demoTtSubmit)).toBe(true);

    // Drop legacy single-learner index (pre-#219 rollback guard) on this isolated test DB
    // so the same learner can hold simultaneous open ccar-f and demo-f Fix Rounds, matching
    // tests/mastery/exam-mastery-and-fix-rounds.test.ts.
    await pool.query(`DROP INDEX IF EXISTS fix_rounds_one_open_per_learner_idx`);

    const demoFix = await startFixRoundForAttempt(pool, {
      learnerId: learner.id,
      attemptId: demoTtAttempt!.attemptId,
      examId: 'demo-f',
      targetReleaseId: demoReleaseId,
    });
    expect(demoFix.ok, JSON.stringify(demoFix)).toBe(true);

    // Confirm BOTH Fix Rounds are open prior to submitting the flat mock
    expect(await getActiveFixRoundForLearner(pool, learner.id, 'ccar-f')).not.toBeNull();
    expect(await getActiveFixRoundForLearner(pool, learner.id, 'demo-f')).not.toBeNull();

    // 3. Start flat Mock Exam -> verify empty scenarios, null scenarioId, and exact display_order
    const mockStart = await startAssessmentAttempt({
      learnerId: learner.id,
      formId: 'demof-mock-1',
      action: 'start',
      examContext: {
        examCode: 'demo-f',
        releaseId: demoReleaseId,
        namespace: demoNamespace,
      },
    });
    expect(mockStart.ok).toBe(true);
    if (!mockStart.ok) throw new Error(JSON.stringify(mockStart));

    const mockAttempt = await getAttemptForLearner(learner.id, mockStart.attemptId);
    expect(mockAttempt).not.toBeNull();
    expect(mockAttempt!.scenarios).toEqual([]);
    expect(mockAttempt!.items).toHaveLength(6);
    expect(mockAttempt!.items.every((i) => i.scenarioId === null)).toBe(true);
    expect(mockAttempt!.items.map((i) => i.itemId)).toEqual(
      fixture.mockExamItemIdsByForm['demof-mock-1']
    );

    // 4. Answer items 1–3 (demof-ts-1) CORRECTLY and items 4–6 (demof-ts-3) INCORRECTLY, then submit
    for (let idx = 0; idx < mockAttempt!.items.length; idx++) {
      const item = mockAttempt!.items[idx];
      const correctId = fixture.correctOptionByItemId.get(item.itemId)!;
      const chosenOption =
        idx < 3
          ? item.options.find((o) => o.optionId === correctId)!
          : item.options.find((o) => o.optionId !== correctId)!;
      const saved = await saveAttemptResponse({
        learnerId: learner.id,
        attemptId: mockAttempt!.attemptId,
        itemPosition: item.itemPosition,
        selectedOptionId: chosenOption.optionId,
        flagged: false,
        sequenceRev: 1,
      });
      expect(saved.ok).toBe(true);
    }

    const mockSubmit = await submitAttempt({
      learnerId: learner.id,
      attemptId: mockAttempt!.attemptId,
    });
    expect(mockSubmit.ok).toBe(true);
    if (!mockSubmit.ok) throw new Error(mockSubmit.message);
    expect(mockSubmit.status).toBe('submitted');

    const gradedResults = await getAttemptResultsForLearner(
      learner.id,
      mockAttempt!.attemptId,
      pool,
      { activeReleaseId: demoReleaseId }
    );
    expect(gradedResults.ok).toBe(true);
    if (!gradedResults.ok) throw new Error(gradedResults.message);
    expect(gradedResults.results.correctCount).toBe(3);
    expect(gradedResults.results.totalItems).toBe(6);
    expect(gradedResults.results.accuracyPct).toBe(50);

    // 5. Verify mock_results row: empty scenario_breakdown_json & accurate domain_breakdown_json
    const mockResRow = await pool.query<{
      attempt_kind: string;
      overall_correct: number;
      overall_total: number;
      scenario_breakdown_json: unknown[];
      domain_breakdown_json: Array<{
        domainId: string;
        correct: number;
        total: number;
        accuracyPct: number;
      }>;
    }>(
      `SELECT attempt_kind, overall_correct, overall_total, scenario_breakdown_json, domain_breakdown_json
         FROM mock_results
        WHERE attempt_id = $1`,
      [mockAttempt!.attemptId]
    );
    expect(mockResRow.rows).toHaveLength(1);
    const mr = mockResRow.rows[0];
    expect(mr.attempt_kind).toBe('first_attempt');
    expect(Number(mr.overall_correct)).toBe(3);
    expect(Number(mr.overall_total)).toBe(6);
    expect(mr.scenario_breakdown_json).toEqual([]);
    const byDomain = new Map(mr.domain_breakdown_json.map((d) => [d.domainId, d]));
    expect(byDomain.get('demof-d1')).toMatchObject({ correct: 3, total: 3, accuracyPct: 100 });
    expect(byDomain.get('demof-d3')).toMatchObject({ correct: 0, total: 3, accuracyPct: 0 });

    // 6. Verify prefixed review_flags updated for demo-f (demof-ts-3 raised, demof-ts-1 not open)
    const flagsRes = await pool.query<{ task_statement_id: string; status: string }>(
      `SELECT task_statement_id, status
         FROM review_flags
        WHERE learner_id = $1
          AND task_statement_id LIKE 'demof-%'
        ORDER BY task_statement_id ASC`,
      [learner.id]
    );
    expect(flagsRes.rows).toEqual([{ task_statement_id: 'demof-ts-3', status: 'open' }]);

    // 7. Verify ONLY demo-f's open Fix Round closed — ccar-f's open Fix Round stays open!
    expect(await getActiveFixRoundForLearner(pool, learner.id, 'demo-f')).toBeNull();
    const ccarfStillOpen = await getActiveFixRoundForLearner(pool, learner.id, 'ccar-f');
    expect(ccarfStillOpen).not.toBeNull();
    expect(ccarfStillOpen?.roundId).toBe(ccarfFix.ok ? ccarfFix.roundId : '');
  });

  it('drift-checker regression: null-scenario_id flat mock items return empty impactedScenarios list', async () => {
    const { activeRelease, impacted } = await lookupImpactedContentInPostgres(
      pool,
      new Set([DEMO_F_TOOLS_DOC_SLUG]),
      demoReleaseId
    );
    expect(activeRelease?.contentReleaseId).toBe(demoReleaseId);
    expect(impacted.mockExams).toHaveLength(1);
    const impactedMock = impacted.mockExams[0];
    expect(impactedMock.formId).toBe('demof-mock-1');
    expect(impactedMock.impactedScenarios).toEqual([]);
    expect(impactedMock.impactedItems).toHaveLength(6);
    expect(impactedMock.impactedItems.every((i) => i.scenarioId === null)).toBe(true);

    // Ensure errata formatter renders cleanly with empty impactedScenarios and null scenarioId items
    const report: DriftMonitorReport = {
      checkedAt: '2026-12-30T00:00:00Z',
      baselineVersion: 'flat-mock-regression',
      hasDrift: true,
      llmsTxtDrifts: [],
      urlDrifts: [
        {
          docSlug: DEMO_F_TOOLS_DOC_SLUG,
          sourceUrl:
            'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works.md',
          canonicalUrl:
            'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works',
          sourcePortal: 'platform_docs',
          driftKind: 'content_sha256_changed',
          httpStatus: 200,
          expectedSha256: 'a'.repeat(64),
          actualSha256: 'b'.repeat(64),
        },
      ],
      examGuidePdfDrift: null,
      driftedDocSlugs: [DEMO_F_TOOLS_DOC_SLUG],
      activeRelease,
      impacted,
      issuePayload: null,
      createdIssue: null,
    };
    const issue = formatDriftErrataIssue(report);
    expect(issue.body).toContain('demof-mock-1');
    expect(issue.body).toContain('1 Mock Exam(s)');
  });
});

// ---------------------------------------------------------------------------
// 4. Fresh-author guide verification (`content/README.md` Mock Exams section)
// ---------------------------------------------------------------------------

/**
 * Verbatim flat Mock Exam YAML + exact-revision approvals ledger authored by a
 * fresh agent that read ONLY `content/README.md` and the `tests/fixtures/demo-f`
 * public slice + 3 synthetic sample fingerprints (zero source-code inspection).
 */
const FRESH_AUTHOR_FLAT_MOCK_YAML = `form_id: demof-mock-1
stable_form_id: demof-mock-1
form_kind: mock_exam
form_role: mock
title: "Demo Foundations Mock Exam 1"
slug: demo-mock-1
time_limit_seconds: 7200
display_order: 1
description: "Timed flat mock exam for Demo Foundations covering Messages API request anatomy, required fields, payload contracts, and streamed completion handling."
items:
  - item_id: demof-q-mock1-01
    content_version: 1
    primary_task_statement_id: demof-ts-1
    secondary_task_statement_ids: []
    difficulty: foundational
    stem_markdown: "An engineering team migrates a billing assistant to the Messages API and needs to pass persistent compliance guidelines alongside a three-turn customer history containing typed text entries. How should the JSON request body organize these fields?"
    source_refs:
      - ref_type: section_key
        ref_value: "exam-guide/demo-f-v1.0#request-structure"
        scope_constraint: standard
    teaching_steps:
      - lesson_id: demof-core-requests-lesson-1
        beat_id: step_request_anatomy
    status: active
    options:
      - option_id: opt_k4m8p2v9
        text_markdown: "Put compliance guidelines in the top-level system field and store alternating user and assistant turns in messages."
        distractor_flaw_type: null
      - option_id: opt_r7n3w5z2
        text_markdown: "Place compliance guidelines in a role system entry inside messages, and flatten all prior turns into one block."
        distractor_flaw_type: wrong_scope_or_precedence
      - option_id: opt_c9f2h6q4
        text_markdown: "Attach compliance guidelines inside a custom X-Compliance header while leaving conversation history in messages."
        distractor_flaw_type: invented_or_misnamed_mechanic
      - option_id: opt_b5t8j3x7
        text_markdown: "Deploy a reverse proxy microservice to inject compliance guidelines into each outgoing message before delivery."
        distractor_flaw_type: over_engineering
    answer_key:
      correct_option_id: opt_k4m8p2v9
      per_option_rationales:
        opt_k4m8p2v9: "The top-level system parameter keeps steady compliance rules separate from alternating user and assistant message turns."
        opt_r7n3w5z2: "The messages array accepts user and assistant roles rather than a system role, and flattening turns breaks role alternation."
        opt_c9f2h6q4: "Custom HTTP headers such as X-Compliance are ignored as prompt instructions by the Messages API."
        opt_b5t8j3x7: "Building a reverse proxy microservice adds unnecessary infrastructure for behavior already supported by the top-level system field."
      explanation_summary: "Send persistent compliance rules in the top-level system parameter and preserve alternating user and assistant turns with typed content blocks in messages."
      grading_source_refs:
        - ref_type: section_key
          ref_value: "exam-guide/demo-f-v1.0#request-structure"
          scope_constraint: standard
  - item_id: demof-q-mock1-02
    content_version: 1
    primary_task_statement_id: demof-ts-1
    secondary_task_statement_ids: []
    difficulty: applied
    stem_markdown: "A triage worker submits a Messages API payload containing model, top-level system guidance, one user text turn, and an internal correlation header, yet the endpoint rejects the call prior to generation. Which modification resolves the immediate validation failure?"
    source_refs:
      - ref_type: section_key
        ref_value: "exam-guide/demo-f-v1.0#required-fields"
        scope_constraint: standard
    teaching_steps:
      - lesson_id: demof-core-requests-lesson-1
        beat_id: step_switching_facts
    status: active
    options:
      - option_id: opt_p8z4q7n1
        text_markdown: "Remove the internal correlation header from HTTP transport, and retry the request body as written."
        distractor_flaw_type: broken_error_or_escalation_handling
      - option_id: opt_d6v2x9m4
        text_markdown: "Include a positive integer max_tokens parameter at the top level of every request JSON body."
        distractor_flaw_type: null
      - option_id: opt_w3h9k5b8
        text_markdown: "Copy the top-level system guidance string into the initial user content block inside the messages array."
        distractor_flaw_type: wrong_scope_or_precedence
      - option_id: opt_f2j6r8c5
        text_markdown: "Add a client-side token estimator service to precompute prompt length in a custom X-Max-Length header."
        distractor_flaw_type: over_engineering
    answer_key:
      correct_option_id: opt_d6v2x9m4
      per_option_rationales:
        opt_p8z4q7n1: "Optional internal correlation headers do not cause payload rejection, so retrying without max_tokens still fails."
        opt_d6v2x9m4: "Messages API requests require an explicit integer max_tokens field at the top level or validation rejects the request before generation."
        opt_w3h9k5b8: "Moving steady guidance into a user block weakens instruction separation and does not supply the required max_tokens field."
        opt_f2j6r8c5: "Adding an external token estimator service and custom header over-engineers the request without supplying the required max_tokens body field."
      explanation_summary: "Provide an explicit positive integer max_tokens field at the top level of the request JSON because omitting it triggers immediate request rejection."
      grading_source_refs:
        - ref_type: section_key
          ref_value: "exam-guide/demo-f-v1.0#required-fields"
          scope_constraint: standard
  - item_id: demof-q-mock1-03
    content_version: 1
    primary_task_statement_id: demof-ts-1
    secondary_task_statement_ids: []
    difficulty: applied
    stem_markdown: "During a client migration from another provider, a gateway builder emits a Messages API payload whose messages list starts with a system role object and nests the model string inside a text block. Which payload revision satisfies the Messages API contract?"
    source_refs:
      - ref_type: section_key
        ref_value: "exam-guide/demo-f-v1.0#request-structure"
        scope_constraint: standard
      - ref_type: section_key
        ref_value: "exam-guide/demo-f-v1.0#required-fields"
        scope_constraint: standard
    teaching_steps:
      - lesson_id: demof-core-requests-lesson-1
        beat_id: step_quick_check
    status: active
    options:
      - option_id: opt_n4q7z2w8
        text_markdown: "Keep the system role entry first inside the messages list, and move the model identifier into a top-level metadata block."
        distractor_flaw_type: invented_or_misnamed_mechanic
      - option_id: opt_h5x8b3r6
        text_markdown: "Leave the model string inside the opening user block and rely on prompt wording to enforce the target model route."
        distractor_flaw_type: probabilistic_vs_deterministic
      - option_id: opt_v9k3m6t2
        text_markdown: "Declare model and system as top-level fields alongside max_tokens while keeping user and assistant roles in messages."
        distractor_flaw_type: null
      - option_id: opt_m7c4p9f1
        text_markdown: "Keep a single system role message inside the messages array while omitting max_tokens so the API chooses length."
        distractor_flaw_type: wrong_scope_or_precedence
    answer_key:
      correct_option_id: opt_v9k3m6t2
      per_option_rationales:
        opt_n4q7z2w8: "The Messages API rejects a system role inside messages and requires model as a top-level field rather than inside metadata."
        opt_h5x8b3r6: "Prompt text inside a user content block cannot select the API model deterministically because model is a required top-level field."
        opt_v9k3m6t2: "Putting model, system, and max_tokens at the top level while limiting messages to user and assistant roles matches the Messages API schema."
        opt_m7c4p9f1: "Both placing a system role inside messages and omitting max_tokens violate required Messages API request rules."
      explanation_summary: "Move model and system to top-level parameters alongside an explicit integer max_tokens value and restrict messages entries to user and assistant roles."
      grading_source_refs:
        - ref_type: section_key
          ref_value: "exam-guide/demo-f-v1.0#request-structure"
          scope_constraint: standard
        - ref_type: section_key
          ref_value: "exam-guide/demo-f-v1.0#required-fields"
          scope_constraint: standard
  - item_id: demof-q-mock1-04
    content_version: 1
    primary_task_statement_id: demof-ts-1
    secondary_task_statement_ids: []
    difficulty: architectural
    stem_markdown: "An automated report pipeline streams Messages API replies and persists generated summaries to a warehouse database once generation finishes. To prevent truncated outputs from being saved as complete records, how should the consumer process incoming events?"
    source_refs:
      - ref_type: doc_slug
        ref_value: "platform/handling-stop-reasons"
        scope_constraint: standard
      - ref_type: doc_slug
        ref_value: "exam-guide/demo-f-v1.0"
        scope_constraint: standard
    teaching_steps:
      - lesson_id: demof-core-requests-lesson-1
        beat_id: step_streaming_flow
    status: active
    options:
      - option_id: opt_q8b5t3v7
        text_markdown: "Read stop_reason directly from the opening message_start envelope and persist incoming text as each chunk streams in."
        distractor_flaw_type: broken_error_or_escalation_handling
      - option_id: opt_x6n9h2p5
        text_markdown: "Commit the database record right after the first content_block_delta fragment arrives and ignore trailing events."
        distractor_flaw_type: context_sla_or_isolation_mismatch
      - option_id: opt_j4f7c8m3
        text_markdown: "Ask the model in system instructions to append a DONE token instead of checking API stop_reason metadata."
        distractor_flaw_type: probabilistic_vs_deterministic
      - option_id: opt_z2w6r9k4
        text_markdown: "Buffer content_block_delta text chunks, then check stop_reason in message_delta before saving at message_stop."
        distractor_flaw_type: null
    answer_key:
      correct_option_id: opt_z2w6r9k4
      per_option_rationales:
        opt_q8b5t3v7: "The opening message_start event initializes stop_reason as null before generation finishes, so it cannot verify completion."
        opt_x6n9h2p5: "Saving after the first content_block_delta persists partial fragments and skips the final completion status."
        opt_j4f7c8m3: "Relying on prompt-generated marker text is probabilistic and less reliable than checking the API stop_reason field."
        opt_z2w6r9k4: "Accumulating content_block_delta fragments and verifying stop_reason on message_delta before message_stop detects truncation reliably."
      explanation_summary: "Accumulate streamed content_block_delta chunks and inspect the final stop_reason delivered in message_delta before persisting the reply at message_stop."
      grading_source_refs:
        - ref_type: doc_slug
          ref_value: "platform/handling-stop-reasons"
          scope_constraint: standard
        - ref_type: doc_slug
          ref_value: "exam-guide/demo-f-v1.0"
          scope_constraint: standard
`;

const FRESH_AUTHOR_APPROVALS_YAML = `schema_version: 1
approvals:
  - target_type: lesson
    target_id: demof-core-requests-lesson-1
    content_sha256: ce4ca509ad9d62f03ed2a52c9befb3864120dd9c5ff6c117e3cf7585551cba67
    approved_by: slice-setup@introspect.test
    approved_at: 2026-12-29T12:00:00Z
    adjudications: []
  - target_type: item
    target_id: demof-q-mock1-01
    content_sha256: f3587892b87018fd2bcd70bca42e2aeb5b342bbade76491c44d87594eff6554f
    approved_by: reviewer@introspect.test
    approved_at: "2026-12-30T12:20:00Z"
    blind_solve_status: agreed
    blind_solver: solver@introspect.test
    blind_solved_at: "2026-12-30T12:25:00Z"
    blind_solve_selected_option_id: opt_k4m8p2v9
    adjudications: []
  - target_type: item
    target_id: demof-q-mock1-02
    content_sha256: 244a0aeed958aa7cbcfe585ec8369d26fb92f40dc576c3d917785851d3b77a17
    approved_by: reviewer@introspect.test
    approved_at: "2026-12-30T12:20:00Z"
    blind_solve_status: agreed
    blind_solver: solver@introspect.test
    blind_solved_at: "2026-12-30T12:25:00Z"
    blind_solve_selected_option_id: opt_d6v2x9m4
    adjudications: []
  - target_type: item
    target_id: demof-q-mock1-03
    content_sha256: fdc9dcb2a744288e210aa6dd7416a10e8b2454224f3a66b3abe67c14087e3b13
    approved_by: reviewer@introspect.test
    approved_at: "2026-12-30T12:20:00Z"
    blind_solve_status: agreed
    blind_solver: solver@introspect.test
    blind_solved_at: "2026-12-30T12:25:00Z"
    blind_solve_selected_option_id: opt_v9k3m6t2
    adjudications: []
  - target_type: item
    target_id: demof-q-mock1-04
    content_sha256: 5c4bb10a11fcd266e9f258aab8072df30683c40cc8f9b96900d31b91a1c285b8
    approved_by: reviewer@introspect.test
    approved_at: "2026-12-30T12:20:00Z"
    blind_solve_status: agreed
    blind_solver: solver@introspect.test
    blind_solved_at: "2026-12-30T12:25:00Z"
    blind_solve_selected_option_id: opt_z2w6r9k4
    adjudications: []
`;

describe('Ticket #213 Checkpoint 1 — Fresh-author guide verification (content/README.md)', () => {
  it('documents both Scenario and flat Mock Exam shapes in content/README.md and validates the fresh-authored demo-f flat mock via CLI validate + exact approvals loader', async () => {
    const readmeText = await fs.readFile(path.join(REPO_ROOT, 'content/README.md'), 'utf8');
    expect(readmeText).toContain('# Introspect Content Releases & YAML Authoring Contracts');
    expect(readmeText).toContain('## Mock Exams');
    expect(readmeText).toContain('MockExamManifestSchema');
    expect(readmeText).toContain('MockScenarioSchema');
    expect(readmeText).toContain('MockExamItemSchema');
    expect(readmeText).toContain('ApprovalsLedgerSchema');
    expect(readmeText).toContain('time_limit_seconds');
    expect(readmeText).toContain('slot_id');

    const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-fresh-author-213-'));
    const pubDir = path.join(rootDir, 'public');
    const privDir = path.join(rootDir, 'private');
    const prevTestAdapters = process.env.INTROSPECT_TEST_ADAPTERS;

    try {
      await fs.cp(DEMO_F_FIXTURE_DIR, pubDir, { recursive: true });
      await fs.mkdir(path.join(privDir, 'mock-exams'), { recursive: true });
      await fs.mkdir(path.join(privDir, 'approvals'), { recursive: true });
      await fs.mkdir(path.join(privDir, 'fingerprints'), { recursive: true });

      const manifestPath = path.join(pubDir, 'release-manifest.yaml');
      const baseManifest = await fs.readFile(manifestPath, 'utf8');
      const updatedManifest = baseManifest
        .replace('mock_exams: []', 'mock_exams:\n  - private:mock-exams/demof-mock-1.yaml')
        .replace('approvals: approvals.yaml', 'approvals: private:approvals/approvals.yaml');
      await fs.writeFile(manifestPath, updatedManifest, 'utf8');

      await fs.writeFile(
        path.join(privDir, 'mock-exams', 'demof-mock-1.yaml'),
        FRESH_AUTHOR_FLAT_MOCK_YAML,
        'utf8'
      );
      await fs.writeFile(
        path.join(privDir, 'approvals', 'approvals.yaml'),
        FRESH_AUTHOR_APPROVALS_YAML,
        'utf8'
      );
      await fs.writeFile(
        path.join(privDir, 'fingerprints', 'exam-guide-demo-f-samples.yaml'),
        toYaml({ schema_version: 1, samples: buildSampleFingerprints('demof', 3) }),
        'utf8'
      );

      process.env.INTROSPECT_TEST_ADAPTERS = '1';

      // 1. Validate via CLI with public + private dirs (NO --public-only, NO --release-profile)
      const cliResult = await runContentCliDetailed([
        'validate',
        '--exam',
        'demo-f',
        '--public-dir',
        pubDir,
        '--private-dir',
        privDir,
      ]);
      expect(cliResult.exitCode, cliResult.output).toBe(0);
      const cliData = cliResult.data as {
        ok: boolean;
        manifestHash: string;
        counts: {
          mockExams: number;
          scenarios: number;
          mockExamItems: number;
          blockerCount: number;
          sampleFingerprintsChecked: number;
        };
      };
      expect(cliData.ok).toBe(true);
      expect(cliData.counts.mockExams).toBe(1);
      expect(cliData.counts.scenarios).toBe(0);
      expect(cliData.counts.mockExamItems).toBe(4);
      expect(cliData.counts.blockerCount).toBe(0);
      expect(cliData.counts.sampleFingerprintsChecked).toBe(3);

      // 2. Load the exact same release with requireApprovals: true -> proves byte-exact SHA-256 hashes
      const loaded = await loadContentRelease({
        dir: pubDir,
        privateDir: privDir,
        requireApprovals: true,
      });
      expect(loaded.manifestHash).toBe(cliData.manifestHash);
      expect(loaded.mockExams).toHaveLength(1);
      expect(loaded.mockExams[0].scenarios).toBeUndefined();
      expect(loaded.mockExams[0].items).toHaveLength(4);

      // 3. Tamper 1 character in an item stem -> exact-revision approval check MUST fail
      await fs.writeFile(
        path.join(privDir, 'mock-exams', 'demof-mock-1.yaml'),
        FRESH_AUTHOR_FLAT_MOCK_YAML.replace(
          'billing assistant to the Messages API',
          'billing assistant to the Messages API!'
        ),
        'utf8'
      );
      await expect(
        loadContentRelease({
          dir: pubDir,
          privateDir: privDir,
          requireApprovals: true,
        })
      ).rejects.toThrow(/approval|hash|mismatch/i);
    } finally {
      if (prevTestAdapters === undefined) delete process.env.INTROSPECT_TEST_ADAPTERS;
      else process.env.INTROSPECT_TEST_ADAPTERS = prevTestAdapters;
      await fs.rm(rootDir, { recursive: true, force: true });
    }
  });
});
