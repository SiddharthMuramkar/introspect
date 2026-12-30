import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import {
  computeItemContentSha256,
  computeLessonBundleSha256,
} from '@/lib/content/hash';
import { computeScenarioContentSha256 } from '@/lib/content/loader';
import {
  createSampleFingerprint,
  type SampleQuestionFingerprint,
} from '@/lib/content/qa/fingerprints';
import {
  CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS,
  DISTRACTOR_FLAW_TYPES,
  SCENARIO_ARCHETYPES,
  type ApprovalsLedgerDocument,
  type ContentApprovalDocument,
  type LessonDocument,
  type MockExamItemDocument,
  type MockScenarioDocument,
  type SourceRefInput,
  type SyllabusDocument,
  type TeachingStepRef,
  type TopicTestDocument,
  type TopicTestItemDocument,
  type WidgetAssetDocument,
} from '@/lib/content/schemas';
import { GOLDEN_RETRIEVAL_QUERIES } from '@/lib/pinecone/golden-queries';
import { CURATED_CORPUS_MANIFEST } from '@/lib/pinecone/corpus-manifest';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  createInMemoryPineconeAdapter,
  type PineconeTestAdapter,
} from '@/lib/testing/adapters';

const TOPIC_BLUEPRINT: ReadonlyArray<{
  topicId: string;
  domainId: 'd1' | 'd2' | 'd3' | 'd4' | 'd5';
  title: string;
  taskStatements: string[];
  hasMidTest?: boolean;
}> = [
  // Domain 1 (27%) — 4 Topics covering 1.1..1.7
  { topicId: 'topic-1-1', domainId: 'd1', title: 'Agentic Loops & Autonomous Control', taskStatements: ['1.1', '1.6'] },
  { topicId: 'topic-1-2', domainId: 'd1', title: 'Multi-Agent Subagents & Context Isolation', taskStatements: ['1.2', '1.3'], hasMidTest: true },
  { topicId: 'topic-1-3', domainId: 'd1', title: 'Workflow Enforcement, SDK Hooks & Handoffs', taskStatements: ['1.4', '1.5'] },
  { topicId: 'topic-1-4', domainId: 'd1', title: 'Session Lifecycle, Resume & Forking', taskStatements: ['1.7'] },
  // Domain 2 (18%) — 4 Topics covering 2.1..2.5
  { topicId: 'topic-2-1', domainId: 'd2', title: 'Tool Definitions & Clear Descriptions', taskStatements: ['2.1'] },
  { topicId: 'topic-2-2', domainId: 'd2', title: 'Tool Error Handling & tool_choice Routing', taskStatements: ['2.2', '2.3'] },
  { topicId: 'topic-2-3', domainId: 'd2', title: 'MCP Servers, Transports & Resources', taskStatements: ['2.4'] },
  { topicId: 'topic-2-4', domainId: 'd2', title: 'Claude Code Built-in Tool Selection', taskStatements: ['2.5'] },
  // Domain 3 (20%) — 4 Topics covering 3.1..3.6
  { topicId: 'topic-3-1', domainId: 'd3', title: 'CLAUDE.md Hierarchy, Settings & Path Rules', taskStatements: ['3.1', '3.3'], hasMidTest: true },
  { topicId: 'topic-3-2', domainId: 'd3', title: 'Custom Skills & Agent Extensions', taskStatements: ['3.2'] },
  { topicId: 'topic-3-3', domainId: 'd3', title: 'Plan Mode & Iterative Refinement', taskStatements: ['3.4', '3.5'] },
  { topicId: 'topic-3-4', domainId: 'd3', title: 'Headless CI/CD & REVIEW.md Automation', taskStatements: ['3.6'] },
  // Domain 4 (20%) — 4 Topics covering 4.1..4.6
  { topicId: 'topic-4-1', domainId: 'd4', title: 'Explicit Criteria & Few-Shot Prompting', taskStatements: ['4.1', '4.2'] },
  { topicId: 'topic-4-2', domainId: 'd4', title: 'Structured Outputs & Bounded Repair Loops', taskStatements: ['4.3', '4.4'], hasMidTest: true },
  { topicId: 'topic-4-3', domainId: 'd4', title: 'Message Batches API Workflows', taskStatements: ['4.5'] },
  { topicId: 'topic-4-4', domainId: 'd4', title: 'Multi-Pass Review & Verification', taskStatements: ['4.6'] },
  // Domain 5 (15%) — 3 Topics covering 5.1..5.6
  { topicId: 'topic-5-1', domainId: 'd5', title: 'Context Window Preservation & Compaction', taskStatements: ['5.1', '5.4'] },
  { topicId: 'topic-5-2', domainId: 'd5', title: 'Escalation Triggers & Error Propagation', taskStatements: ['5.2', '5.3'] },
  { topicId: 'topic-5-3', domainId: 'd5', title: 'Codebase Exploration & Grounded Provenance', taskStatements: ['5.5', '5.6'] },
];

const DOMAIN_SOURCE_REF: Record<string, SourceRefInput> = {
  d1: { ref_type: 'section_key', ref_value: 'agent-sdk/hooks#outputs', scope_constraint: 'standard' },
  d2: { ref_type: 'section_key', ref_value: 'claude-code/mcp#project-scope', scope_constraint: 'standard' },
  d3: { ref_type: 'section_key', ref_value: 'claude-code/memory#claude-md-hierarchy', scope_constraint: 'standard' },
  d4: { ref_type: 'section_key', ref_value: 'platform/structured-outputs#json-schema', scope_constraint: 'standard' },
  d5: { ref_type: 'section_key', ref_value: 'platform/compaction#server-side-compaction', scope_constraint: 'standard' },
};

const DOMAIN_CANONICAL_URLS: Record<string, { docSlug: string; url: string; title: string; productArea: string }> = {
  d1: {
    docSlug: 'agent-sdk/hooks',
    url: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
    title: 'Claude Agent SDK — Hooks',
    productArea: 'agent-sdk',
  },
  d2: {
    docSlug: 'claude-code/mcp',
    url: 'https://code.claude.com/docs/en/mcp#project-scope',
    title: 'Claude Code — Connect to MCP Servers',
    productArea: 'mcp',
  },
  d3: {
    docSlug: 'claude-code/memory',
    url: 'https://code.claude.com/docs/en/memory#claude-md-hierarchy',
    title: 'Claude Code — Memory, CLAUDE.md, and Path Rules',
    productArea: 'claude-code',
  },
  d4: {
    docSlug: 'platform/structured-outputs',
    url: 'https://platform.claude.com/docs/en/build-with-claude/structured-outputs#json-schema',
    title: 'Claude API — Structured Outputs',
    productArea: 'anthropic-api',
  },
  d5: {
    docSlug: 'platform/compaction',
    url: 'https://platform.claude.com/docs/en/build-with-claude/compaction#server-side-compaction',
    title: 'Claude API — Context Compaction',
    productArea: 'anthropic-api',
  },
};

function makeOpaqueOptionId(seed: string): string {
  // Deterministic 10-char base36-ish safe token (digits + non-vowel consonants avoiding any hinting words)
  const alphabet = 'bcdfghjkmnpqrstvwxyz23456789';
  const digest = crypto.createHash('sha256').update(seed).digest();
  let token = '';
  for (let i = 0; i < 8; i++) {
    token += alphabet[digest[i] % alphabet.length];
  }
  return `opt_${token}`;
}

// Distinct engineering domain labels so no two generated stems ever look like near-duplicates
const UNIQUE_CONTEXT_DOMAINS = [
  'billing reconciliation ledger',
  'warehouse inventory dispatcher',
  'clinical triage coordinator',
  'freight customs validator',
  'semiconductor fab telemetry',
  'maritime container router',
  'telecommunications fault analyzer',
  'energy grid load balancer',
  'aerospace maintenance scheduler',
  'municipal transit controller',
  'pharmaceutical coldchain auditor',
  'underwriting claims adjudicator',
  'payroll compliance processor',
  'retail fulfillment orchestrator',
  'agricultural sensor aggregator',
  'satellite downlink verifier',
  'hydroelectric turbine monitor',
  'robotics assembly supervisor',
  'railway signaling inspector',
  'insurance policy underwriter',
  'treasury settlement gateway',
  'port crane telemetry broker',
  'biotech assay pipeline',
];

const UNIQUE_OPERATIONS = [
  'enforces deterministic boundary checks',
  'validates schema constraints cleanly',
  'isolates scoped worker state',
  'normalizes legacy payload fields',
  'correlates asynchronous batch IDs',
  'preserves immutable prefix tokens',
  'evaluates permission precedence rules',
  'routes structured tool dispatch',
  'constructs complete escalation packets',
  'verifies path-scoped markdown rules',
  'prevents unbounded retry storms',
  'guards subagent tool permissions',
  'reconciles forked session transcripts',
];

const UNIQUE_SYMPTOMS = [
  'intermittent timeout failures during high load',
  'silent schema drift across downstream consumers',
  'cross-tenant session state bleed under concurrency',
  'stale context summaries dropping exact dollar thresholds',
  'unintended tool execution before prerequisite verification',
  'ambiguous numeric error codes misleading model reasoning',
  'broken CI exit status reporting in headless pipelines',
  'unbounded token inflation across long tool traces',
  'overly permissive workspace settings overriding project policy',
  'missed grounding references in multi-document synthesis',
  'redundant subagent spawning for trivial single-file lookups',
];

const UNIQUE_QUESTIONS = [
  'Which architectural remediation aligns cleanly with CCA-F v1.2?',
  'How should the engineering team redesign this control path?',
  'What deterministic change resolves the defect reliably?',
  'Which configuration update enforces the required invariant?',
  'What implementation strategy eliminates this failure mode?',
  'How should the harness structure this boundary check?',
  'Which workflow adjustment guarantees repeatable compliance?',
];

/** The step of the first fixture Lesson (two per Topic) that covers a Task Statement. */
/** The Lesson step in this fixture that teaches a Task Statement. */
export function teachingStepFor(taskStatementId: string): TeachingStepRef {
  const topicIdx = TOPIC_BLUEPRINT.findIndex((t) => t.taskStatements.includes(taskStatementId));
  return {
    lesson_id: `${TOPIC_BLUEPRINT[topicIdx].topicId}-lesson-1`,
    beat_id: `beat_${topicIdx * 2 + 1}_1`,
  };
}

function buildUniqueItem(params: {
  itemId: string;
  slotId?: string | null;
  primaryTs: string;
  difficulty: 'foundational' | 'applied' | 'architectural';
  index: number;
  domainId: 'd1' | 'd2' | 'd3' | 'd4' | 'd5';
  bankTag: string;
}): TopicTestItemDocument | MockExamItemDocument {
  // Pairwise coprime moduli (23, 13, 11, 7) -> 23*13*11*7 = 23,023 unique stem combinations!
  const ctx = UNIQUE_CONTEXT_DOMAINS[params.index % UNIQUE_CONTEXT_DOMAINS.length];
  const op = UNIQUE_OPERATIONS[params.index % UNIQUE_OPERATIONS.length];
  const symptom = UNIQUE_SYMPTOMS[params.index % UNIQUE_SYMPTOMS.length];
  const question = UNIQUE_QUESTIONS[params.index % UNIQUE_QUESTIONS.length];
  const codeTag = `svc_${params.bankTag}_${params.index}_${params.primaryTs.replace('.', '_')}`;
  const ticketRef = `INC-${1000 + params.index * 7}`;

  const opt0 = makeOpaqueOptionId(`${params.itemId}:0`);
  const opt1 = makeOpaqueOptionId(`${params.itemId}:1`);
  const opt2 = makeOpaqueOptionId(`${params.itemId}:2`);
  const opt3 = makeOpaqueOptionId(`${params.itemId}:3`);
  const ref = DOMAIN_SOURCE_REF[params.domainId];

  const flaw1 = DISTRACTOR_FLAW_TYPES[params.index % DISTRACTOR_FLAW_TYPES.length];
  const flaw2 = DISTRACTOR_FLAW_TYPES[(params.index + 1) % DISTRACTOR_FLAW_TYPES.length];
  const flaw3 = DISTRACTOR_FLAW_TYPES[(params.index + 2) % DISTRACTOR_FLAW_TYPES.length];

  // Rotate length rank and joining-punctuation rank orthogonally across the 4 options
  // (punctTiers all have equal character length so length rank is strictly controlled by lenTiers)
  // so every blind guessing strategy scores ~25% across every Topic Test, Mock Exam, and bank rollup,
  // while keeping all option lengths tightly clustered well below the 1.6x editorial ratio.
  const lenTiers = [
    'with checked state.',
    'with checked state in runtime.',
    'with checked state in runtime handlers.',
    'with checked state in runtime policy handlers.',
  ];
  // Equal-length (44 chars) suffixes with 0, 1, 2, and 3 joining punctuation marks
  const punctTiers = [
    ' keeping clean state across normal execution',
    ', keeping clean state across fresh execution',
    ', keeping clean state; auditing normal steps',
    ', keeping clean state; logs (policy checked)',
  ];
  const lenShift = params.index % 4;
  const punctShift = (params.index + 1) % 4;

  // Equal-length (42 chars) option prefixes so length rank is determined purely by lenTiers
  const rawOptions = [
    {
      option_id: opt0,
      text_markdown: `Apply official CCA-F workflow rule for    ${codeTag} on TS ${params.primaryTs} ${lenTiers[(0 + lenShift) % 4]}${punctTiers[(0 + punctShift) % 4]}`.replace('    ', ' '),
      distractor_flaw_type: null as (typeof DISTRACTOR_FLAW_TYPES)[number] | null,
    },
    {
      option_id: opt1,
      text_markdown: `Use repeated system prose note for        ${codeTag} on TS ${params.primaryTs} ${lenTiers[(1 + lenShift) % 4]}${punctTiers[(1 + punctShift) % 4]}`.replace('        ', ' '),
      distractor_flaw_type: flaw1 as (typeof DISTRACTOR_FLAW_TYPES)[number] | null,
    },
    {
      option_id: opt2,
      text_markdown: `Add an unsupported config flag for        ${codeTag} on TS ${params.primaryTs} ${lenTiers[(2 + lenShift) % 4]}${punctTiers[(2 + punctShift) % 4]}`.replace('        ', ' '),
      distractor_flaw_type: flaw2 as (typeof DISTRACTOR_FLAW_TYPES)[number] | null,
    },
    {
      option_id: opt3,
      text_markdown: `Defer safety checks to post-run job for   ${codeTag} on TS ${params.primaryTs} ${lenTiers[(3 + lenShift) % 4]}${punctTiers[(3 + punctShift) % 4]}`.replace('   ', ' '),
      distractor_flaw_type: flaw3 as (typeof DISTRACTOR_FLAW_TYPES)[number] | null,
    },
  ];
  const posShift = params.index % 4;
  const rotatedOptions = [
    rawOptions[(0 + posShift) % 4],
    rawOptions[(1 + posShift) % 4],
    rawOptions[(2 + posShift) % 4],
    rawOptions[(3 + posShift) % 4],
  ];

  const base = {
    item_id: params.itemId,
    content_version: 1,
    primary_task_statement_id: params.primaryTs,
    secondary_task_statement_ids: [] as string[],
    difficulty: params.difficulty,
    stem_markdown: `During incident ${ticketRef}, component ${codeTag} inside the ${ctx} (target TS ${params.primaryTs}) experienced ${symptom} while attempting to ${op}. ${question}`,
    source_refs: [ref],
    teaching_steps: [teachingStepFor(params.primaryTs)],
    status: 'active' as const,
    options: rotatedOptions,
    answer_key: {
      correct_option_id: opt0,
      per_option_rationales: {
        [opt0]: `Deterministic enforcement aligned to Task Statement ${params.primaryTs} guarantees reliable behavior for ${codeTag}.`,
        [opt1]: `Natural-language reminders alone remain probabilistic and cannot enforce strict guarantees on ${codeTag}.`,
        [opt2]: `Invented mechanics do not exist in the official Anthropic SDK, Claude Code, or MCP specifications.`,
        [opt3]: `Post-execution checks run too late to prevent side effects in ${codeTag}.`,
      },
      explanation_summary: `Use the canonical deterministic CCA-F v1.2 mechanism for Task Statement ${params.primaryTs} in ${codeTag}.`,
      grading_source_refs: [ref],
    },
  };

  if (params.slotId) {
    return { ...base, slot_id: params.slotId };
  }
  return { ...base, slot_id: null };
}

export interface FullCourseFixtureHandle {
  dir: string;
  namespace: string;
  fingerprintsFile: string;
  sampleFingerprints: SampleQuestionFingerprint[];
  syllabus: SyllabusDocument;
  lessons: LessonDocument[];
  assets: WidgetAssetDocument[];
  topicTests: TopicTestDocument[];
  mockExams: Array<{
    formId: string;
    scenarios: MockScenarioDocument[];
  }>;
  approvalsLedger: ApprovalsLedgerDocument;
  pineconeChunks: RetrievedChunk[];
  pineconeAdapter: PineconeTestAdapter;
  rewriteApprovals: (mutate?: (ledger: ApprovalsLedgerDocument) => void) => Promise<void>;
  cleanup: () => Promise<void>;
}

/**
 * Generates an in-memory set of Pinecone chunks covering:
 * - Every official source_ref used in the synthetic full course
 * - All 30 GOLDEN_RETRIEVAL_QUERIES in src/lib/pinecone/golden-queries.ts
 *   so `runRetrievalEval` achieves Recall@5 = 100%, MRR@5 = 1.0, 0 anchor regressions!
 */
export function buildPassingGoldenPineconeChunks(extraChunks: RetrievedChunk[] = []): RetrievedChunk[] {
  const chunks: RetrievedChunk[] = [];
  const seenIds = new Set<string>();

  const addChunk = (chunk: RetrievedChunk) => {
    if (seenIds.has(chunk.id)) return;
    seenIds.add(chunk.id);
    chunks.push(chunk);
  };

  // 1. Domain source_ref chunks referenced by the synthetic full course
  for (const [domainId, ref] of Object.entries(DOMAIN_SOURCE_REF)) {
    const meta = DOMAIN_CANONICAL_URLS[domainId];
    addChunk({
      id: `${ref.ref_value}#000`,
      score: 1,
      chunkText: `Official CCA-F v1.2 documentation for ${meta.title} (${ref.ref_value}).`,
      headingPath: `${meta.title} > Reference`,
      sectionKey: ref.ref_value,
      docSlug: meta.docSlug,
      sourcePortal: 'code_docs',
      examDomains: [domainId],
      taskStatements: CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS.filter((ts) =>
        ts.startsWith(domainId.slice(1))
      ),
      productArea: meta.productArea,
      scopeStatus: 'core',
      symbols: [],
      citationUrl: meta.url,
      docTitle: meta.title,
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
    });
  }

  // 2. Chunks guaranteeing 100% Recall@5 & 1.0 MRR@5 across all 30 GOLDEN_RETRIEVAL_QUERIES
  const manifestBySlug = new Map(CURATED_CORPUS_MANIFEST.map((e) => [e.docSlug, e]));

  for (const q of GOLDEN_RETRIEVAL_QUERIES) {
    const primarySlug = q.expectedDocSlugs[0];
    const manifestEntry = manifestBySlug.get(primarySlug);
    const canonicalBase = manifestEntry?.canonicalUrl ?? `https://code.claude.com/docs/en/${primarySlug}`;
    const anchor = manifestEntry?.kind === 'exam_guide_pdf' ? 'page=1' : `sec-${q.id}`;
    const citationUrl = `${canonicalBase}#${anchor}`;
    const sectionKey = `${primarySlug}#${anchor}`;

    addChunk({
      id: `${sectionKey}#000`,
      score: 1,
      chunkText: `${q.query} ${q.expectedTerm ?? ''} ${(q.symbols ?? []).join(' ')}`,
      headingPath: `${manifestEntry?.docTitle ?? primarySlug} > ${q.expectedTerm ?? q.id}`,
      sectionKey,
      docSlug: primarySlug,
      sourcePortal: manifestEntry?.sourcePortal ?? 'code_docs',
      examDomains: q.examDomain ? [q.examDomain] : (manifestEntry?.examDomains ?? ['d1']),
      taskStatements: [...(q.taskStatements ?? manifestEntry?.taskStatements ?? ['1.1'])],
      productArea: q.productArea ?? (manifestEntry?.productArea ?? 'agent-sdk'),
      scopeStatus: manifestEntry?.scopeStatus ?? 'core',
      symbols: [...(q.symbols ?? [])],
      citationUrl,
      docTitle: manifestEntry?.docTitle ?? primarySlug,
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
    });
  }

  // 3. The exam guide's text for each objective, which every Step needs to be published (#154)
  const guide = manifestBySlug.get('exam-guide/ccar-f-v1.2')!;
  for (const id of CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS) {
    const sectionKey = `${guide.docSlug}#page-5-task-statement-${id.replace('.', '')}`;
    addChunk({
      id: `${sectionKey}#000`,
      score: null,
      chunkText: `Objective ${id}.`,
      headingPath: `${guide.docTitle} > Task Statement ${id}: Objective`,
      sectionKey,
      docSlug: guide.docSlug,
      sourcePortal: guide.sourcePortal,
      examDomains: guide.examDomains,
      taskStatements: guide.taskStatements,
      productArea: guide.productArea,
      scopeStatus: guide.scopeStatus,
      symbols: [],
      citationUrl: `${guide.canonicalUrl}#page=5`,
      docTitle: guide.docTitle,
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
      pdfPage: 5,
    });
  }

  for (const extra of extraChunks) {
    addChunk(extra);
  }

  return chunks;
}

/**
 * Generates a complete, valid CCAR-F v1.2 full-course synthetic YAML tree on disk:
 * - 5 Exam Domains (27/18/20/20/15 = 100%)
 * - 30 / 30 Task Statements (3.1, 3.6, 5.1 flagged is_v1_2_addition)
 * - 19 Topics
 * - 38 Lessons (including ALL 5 Interactive Widget asset kinds!)
 * - 22 Topic Tests totaling 162 items (7x6 + 15x8, Mid/End splits on 1.2, 3.1, 4.2)
 * - 4 Mock Exams totaling 240 items (4 x 15-item Scenarios, exact 16/11/12/12/9 domain split,
 *   30/30 Task Statements, v1.2 3.1/3.6/5.1 in EVERY Mock Exam, exact 20/50/30% difficulty!)
 * - Exact-revision content_sha256 approvals for all 38 Lessons, 16 Scenarios, and 402 Items + blind-solve records!
 */
export async function createFullCourseFixture(options?: {
  namespace?: string;
  versionLabel?: string;
  extraChunks?: RetrievedChunk[];
}): Promise<FullCourseFixtureHandle> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t38-full-'));
  const namespace = options?.namespace ?? 'cca-f-knowledge-v20261223-full';
  const versionLabel = options?.versionLabel ?? 'ccar-f-v1.2-full-synthetic';

  await Promise.all([
    fs.mkdir(path.join(dir, 'lessons'), { recursive: true }),
    fs.mkdir(path.join(dir, 'assets'), { recursive: true }),
    fs.mkdir(path.join(dir, 'topic-tests'), { recursive: true }),
    fs.mkdir(path.join(dir, 'mock-exams'), { recursive: true }),
    fs.mkdir(path.join(dir, 'fingerprints'), { recursive: true }),
  ]);

  // 1. Syllabus (5 domains, 30 Task Statements, 19 Topics)
  const syllabus: SyllabusDocument = {
    syllabus_scope: 'full',
    course_id: 'ccar-f-v1.2',
    title: 'Claude Certified Architect – Foundations (CCAR-F v1.2) Full Synthetic Fixture',
    exam_code: 'CCA-F',
    exam_guide_version: '1.2',
    summary: 'Complete 19-topic, 38-lesson, 22-topic-test, 4-mock-exam synthetic QA fixture.',
    exam_domains: [
      { domain_id: 'd1', title: 'Agentic Architecture & Orchestration', weight_percent: 27, display_order: 1 },
      { domain_id: 'd2', title: 'Tool Design & MCP Integration', weight_percent: 18, display_order: 2 },
      { domain_id: 'd3', title: 'Claude Code Configuration & Workflows', weight_percent: 20, display_order: 3 },
      { domain_id: 'd4', title: 'Prompt Engineering & Structured Output', weight_percent: 20, display_order: 4 },
      { domain_id: 'd5', title: 'Context Management & Reliability', weight_percent: 15, display_order: 5 },
    ],
    task_statements: CANONICAL_CCAR_F_V1_2_TASK_STATEMENTS.map((tsId, idx) => ({
      task_statement_id: tsId,
      domain_id: `d${tsId.split('.')[0]}`,
      title: `Task Statement ${tsId}`,
      description: `Official CCAR-F v1.2 requirement for Task Statement ${tsId}.`,
      exam_guide_version: '1.2',
      is_v1_2_addition: tsId === '3.1' || tsId === '3.6' || tsId === '5.1',
      display_order: idx + 1,
    })),
    topics: TOPIC_BLUEPRINT.map((t, idx) => ({
      topic_id: t.topicId,
      domain_id: t.domainId,
      title: t.title,
      summary: `Covers Task Statements ${t.taskStatements.join(', ')}.`,
      task_statement_ids: t.taskStatements,
      display_order: idx + 1,
    })),
    out_of_scope_rules: [
      {
        rule_id: 'sec17_third_party_clouds',
        title: 'Third-Party Cloud Providers',
        section_ref: 'CCAR-F v1.2 §17',
        description: 'Cloud deployment setup on third-party providers is out of scope.',
        redirect_concept: 'Claude Agent SDK hooks and tool orchestration (Domain 1)',
        keywords: ['bedrock', 'vertex', 'foundry'],
      },
    ],
  };

  await fs.writeFile(path.join(dir, 'syllabus.yaml'), stringifyYaml(syllabus), 'utf8');

  // 2. 38 Lessons (2 per Topic) + rich Interactive Widget assets covering ALL 5 widget kinds
  const lessons: LessonDocument[] = [];
  const assets: WidgetAssetDocument[] = [];
  const lessonRelPaths: string[] = [];
  const assetRelPaths: string[] = [];
  const assetsByLesson = new Map<string, WidgetAssetDocument[]>();

  for (let tIdx = 0; tIdx < TOPIC_BLUEPRINT.length; tIdx++) {
    const topic = TOPIC_BLUEPRINT[tIdx];
    const domainRef = DOMAIN_SOURCE_REF[topic.domainId];

    for (let lNum = 1; lNum <= 2; lNum++) {
      const lessonIndex = tIdx * 2 + lNum;
      const lessonId = `${topic.topicId}-lesson-${lNum}`;
      const lessonAssets: WidgetAssetDocument[] = [];

      // Attach all 5 widget kinds cleanly across the first 5 lessons so every compiler & RPC runs!
      if (lessonIndex === 1) {
        lessonAssets.push({
          asset_id: 'asset_sim_hook_lifecycle',
          lesson_id: lessonId,
          widget_kind: 'simulation_lab',
          title: 'Hook Lifecycle Simulation Lab',
          archetype: 'hook_lifecycle',
          task_statement_ids: [topic.taskStatements[0]],
          source_refs: [domainRef],
          scenario_summary: 'Configure deterministic PreToolUse and PostToolUse policy controls.',
          initial_state: {
            config: {
              requireIdentityGate: false,
              refundThresholdUsd: 1000,
              preToolUseAction: 'prompt_only',
              postToolUseNormalize: false,
              handoffFields: {
                customerId: true,
                rootCause: false,
                refundAmount: true,
                recommendedAction: false,
              },
              learnerNotes: '',
            },
          },
          expected_passing_config: {
            requireIdentityGate: true,
            refundThresholdUsd: 500,
            preToolUseAction: 'deny_and_escalate',
            postToolUseNormalize: true,
            handoffFields: {
              customerId: true,
              rootCause: true,
              refundAmount: true,
              recommendedAction: true,
            },
            learnerNotes: '',
          },
        });
      } else if (lessonIndex === 2) {
        const mcpConfig = (env: Record<string, string>) =>
          JSON.stringify(
            { mcpServers: { support: { command: 'node', args: ['dist/mcp-server.js'], env } } },
            null,
            2
          );
        lessonAssets.push({
          asset_id: 'asset_cfg_mcp_inspector',
          lesson_id: lessonId,
          widget_kind: 'config_inspector',
          title: 'Project MCP Config Inspector',
          task_statement_ids: [topic.taskStatements[0]],
          source_refs: [domainRef],
          config_format: 'json',
          tabs: [
            {
              id: 'mcp',
              label: '.mcp.json',
              file_kind: 'mcp_json',
              language: 'json',
              content: mcpConfig({}),
            },
          ],
          validation_rules: [
            {
              id: 'support_key_from_env',
              type: 'value_present',
              file_id: 'mcp',
              path: 'mcpServers.support.env.SUPPORT_API_KEY',
              message: 'The support server still has no API key.',
            },
          ],
          reference_solution: { mcp: mcpConfig({ SUPPORT_API_KEY: '${SUPPORT_API_KEY}' }) },
        });
      } else if (lessonIndex === 3) {
        lessonAssets.push({
          asset_id: 'asset_arch_orchestration',
          lesson_id: lessonId,
          widget_kind: 'architecture_diagram',
          title: 'Coordinator to Subagent Flow',
          task_statement_ids: [topic.taskStatements[0]],
          source_refs: [domainRef],
          layout: 'dag_lr',
          nodes: [
            { id: 'coord', label: 'Coordinator Agent', role: 'agent' },
            { id: 'worker', label: 'Scoped Subagent', role: 'agent' },
          ],
          edges: [{ from: 'coord', to: 'worker', label: 'delegate scoped task', kind: 'data' }],
        });
      } else if (lessonIndex === 4) {
        lessonAssets.push({
          asset_id: 'asset_walk_escalation',
          lesson_id: lessonId,
          widget_kind: 'scenario_walkthrough',
          title: 'Enterprise Policy Escalation Walkthrough',
          task_statement_ids: [topic.taskStatements[0]],
          source_refs: [domainRef],
          stages: [
            {
              stage_id: 'st_gate',
              prompt_markdown: 'Choose how to block unauthorized downstream tool invocations.',
              choices: [
                {
                  choice_id: 'ch_pretool',
                  label: 'PreToolUse deterministic deny',
                  consequence_markdown: 'Blocked cleanly before side effects.',
                  next_stage_id: 'st_handoff',
                },
                {
                  choice_id: 'ch_prompt',
                  label: 'System prompt reminder',
                  consequence_markdown: 'Probabilistic risk remains.',
                  next_stage_id: null,
                },
              ],
            },
            {
              stage_id: 'st_handoff',
              prompt_markdown: 'Choose the human escalation packet format.',
              choices: [
                {
                  choice_id: 'ch_structured',
                  label: 'Structured verified packet',
                  consequence_markdown: 'Tier-2 resolves immediately.',
                  next_stage_id: null,
                },
                {
                  choice_id: 'ch_raw',
                  label: 'Raw chat transcript',
                  consequence_markdown: 'Requires manual triage.',
                  next_stage_id: null,
                },
              ],
            },
          ],
        });
      } else if (lessonIndex === 5) {
        const ccOpt0 = makeOpaqueOptionId('asset_cc_hooks:0');
        const ccOpt1 = makeOpaqueOptionId('asset_cc_hooks:1');
        const ccOpt2 = makeOpaqueOptionId('asset_cc_hooks:2');
        const ccOpt3 = makeOpaqueOptionId('asset_cc_hooks:3');
        lessonAssets.push({
          asset_id: 'asset_cc_hooks',
          lesson_id: lessonId,
          widget_kind: 'concept_check',
          title: 'Concept Check: PreToolUse Interception',
          check_id: 'chk_full_hooks_01',
          check_kind: 'single_choice',
          task_statement_ids: [topic.taskStatements[0]],
          source_refs: [domainRef],
          prompt_markdown: 'Which Agent SDK hook executes prior to tool invocation to enforce deterministic policy caps?',
          options: [
            { option_id: ccOpt1, label: 'PostToolUse hook logging completed receipts after tool calls run' },
            { option_id: ccOpt0, label: 'PreToolUse hook returning permissionDecision deny before execution' },
            { option_id: ccOpt2, label: 'System prompt note reminding Claude to review refund limits carefully' },
            { option_id: ccOpt3, label: 'Client retry wrapper checking status codes after tool dispatch returns' },
          ],
          server_only: {
            correct_option_ids: [ccOpt0],
            per_option_rationales: {
              [ccOpt0]: 'PreToolUse intercepts the tool call before execution and blocks disallowed actions.',
              [ccOpt1]: 'PostToolUse runs after the tool has already executed.',
              [ccOpt2]: 'Prompt notes are advisory and cannot block a tool call before execution.',
              [ccOpt3]: 'Post-dispatch retry wrappers run too late to stop disallowed side effects.',
            },
            explanation_summary: 'Enforce hard pre-execution caps inside PreToolUse with permissionDecision deny.',
            grading_source_refs: [domainRef],
          },
        });
      } else {
        lessonAssets.push({
          asset_id: `asset_arch_l${lessonIndex}`,
          lesson_id: lessonId,
          widget_kind: 'architecture_diagram',
          title: `${topic.title} Flow ${lNum}`,
          task_statement_ids: [topic.taskStatements[0]],
          source_refs: [domainRef],
          layout: 'dag_tb',
          nodes: [
            { id: 'input_node', label: 'Request', role: 'user' },
            { id: 'guard_node', label: 'Policy Guard', role: 'hook' },
          ],
          edges: [{ from: 'input_node', to: 'guard_node', label: 'check', kind: 'data' }],
        });
      }

      const stepBeatId = `beat_${lessonIndex}_1`;
      const stepAssetIds = lessonAssets.map((a) => a.asset_id);
      const quizAssetIds: string[] = [];
      const quizContextPool = [
        'ledger audit',
        'cargo manifest',
        'triage queue',
        'customs broker',
        'wafer scanner',
        'dock crane',
        'relay switch',
        'substation grid',
        'hangar logbook',
        'rail depot',
        'coldchain vault',
        'claims desk',
        'payroll batch',
        'parcel sorter',
        'greenhouse probe',
        'orbital groundstation',
        'spillway sensor',
        'gantry controller',
        'signal box',
        'actuary docket',
        'clearing house',
        'ferry terminal',
        'lab centrifuge',
        'ceramic kiln',
        'pipeline valve',
        'harbor buoy',
        'radar beacon',
        'weather mast',
        'fleet dispatch',
        'quarry hoist',
        'brewery vat',
        'textile loom',
        'solar inverter',
        'wind nacelle',
        'tunnel vent',
        'bridge strain',
        'lock gate',
        'silo auger',
      ];
      const quizAnglePool = [
        'handling unexpected upstream rejections without silent retries',
        'separating runtime policy gates from advisory wording',
        'recording structured handoff metadata for specialist review',
      ];
      const quizSeed = quizContextPool[(lessonIndex - 1) % quizContextPool.length];
      const quizAssets: WidgetAssetDocument[] = [];
      for (let qIdx = 0; qIdx < 3; qIdx++) {
        const qAssetId = `asset_quiz_l${lessonIndex}_q${qIdx + 1}`;
        quizAssetIds.push(qAssetId);
        const qOpt0 = makeOpaqueOptionId(`${qAssetId}:0`);
        const qOpt1 = makeOpaqueOptionId(`${qAssetId}:1`);
        const qOpt2 = makeOpaqueOptionId(`${qAssetId}:2`);
        const qOpt3 = makeOpaqueOptionId(`${qAssetId}:3`);
        const uniqTag = `${quizSeed} unit ${lessonIndex * 7 + qIdx * 13} checkpoint ${qIdx + 1}`;
        const qSeq = (lessonIndex - 1) * 3 + qIdx;
        const qLenTiers = [
          'in code.',
          'in runtime code.',
          'in runtime code paths.',
          'in runtime code paths cleanly.',
        ];
        // Equal-length (38 chars) suffixes with 0, 1, 2, and 3 joining punctuation marks
        const qPunctTiers = [
          ' keeping clean state for normal checks',
          ', keeping clean state for fresh checks',
          ', keeping clean state; auditing events',
          ', keeping clean state; logs (verified)',
        ];
        const qLenShift = qSeq % 4;
        const qPunctShift = (qSeq + 1) % 4;
        const qRawOptions = [
          {
            option_id: qOpt0,
            label: `Apply official ${topic.topicId} check for ${uniqTag} ${qLenTiers[(0 + qLenShift) % 4]}${qPunctTiers[(0 + qPunctShift) % 4]}`,
          },
          {
            option_id: qOpt1,
            label: `Bypass safety ${topic.topicId} check for ${uniqTag} ${qLenTiers[(1 + qLenShift) % 4]}${qPunctTiers[(1 + qPunctShift) % 4]}`,
          },
          {
            option_id: qOpt2,
            label: `Use prose note ${topic.topicId} check for ${uniqTag} ${qLenTiers[(2 + qLenShift) % 4]}${qPunctTiers[(2 + qPunctShift) % 4]}`,
          },
          {
            option_id: qOpt3,
            label: `Defer runtime ${topic.topicId} check for ${uniqTag} ${qLenTiers[(3 + qLenShift) % 4]}${qPunctTiers[(3 + qPunctShift) % 4]}`,
          },
        ];
        const qPosShift = qSeq % 4;
        const qRotatedOptions = [
          qRawOptions[(0 + qPosShift) % 4],
          qRawOptions[(1 + qPosShift) % 4],
          qRawOptions[(2 + qPosShift) % 4],
          qRawOptions[(3 + qPosShift) % 4],
        ];
        quizAssets.push({
          asset_id: qAssetId,
          lesson_id: lessonId,
          widget_kind: 'concept_check',
          title: `Quiz Q${qIdx + 1}: ${topic.title} (${lNum})`,
          check_id: `chk_quiz_l${lessonIndex}_q${qIdx + 1}`,
          check_kind: 'single_choice',
          covers_beat_id: stepBeatId,
          task_statement_ids: [topic.taskStatements[0]],
          source_refs: [domainRef],
          prompt_markdown: `In ${uniqTag} (${topic.topicId} objective ${topic.taskStatements[0]}), which approach properly covers ${quizAnglePool[qIdx]}?`,
          options: qRotatedOptions,
          server_only: {
            correct_option_ids: [qOpt0],
            per_option_rationales: {
              [qOpt0]: `Applies the official ${topic.topicId} control cleanly for ${uniqTag}.`,
              [qOpt1]: `Skipping structured verification breaks reliability for ${uniqTag}.`,
              [qOpt2]: `Prose notes alone cannot enforce reliable runtime boundaries for ${uniqTag}.`,
              [qOpt3]: `Deferred verification runs too late to prevent errors during ${uniqTag}.`,
            },
            explanation_summary: `Use the documented ${topic.topicId} control when ${quizAnglePool[qIdx]} in ${uniqTag}.`,
            grading_source_refs: [domainRef],
          },
        });
      }

      const allLessonAssets = [...lessonAssets, ...quizAssets];
      for (const asset of allLessonAssets) {
        assets.push(asset);
        const rel = `assets/${asset.asset_id}.yaml`;
        assetRelPaths.push(rel);
        await fs.writeFile(path.join(dir, rel), stringifyYaml(asset), 'utf8');
      }
      assetsByLesson.set(lessonId, allLessonAssets);

      const lesson: LessonDocument = {
        lesson_id: lessonId,
        topic_id: topic.topicId,
        title: `${topic.title} — Lesson ${lNum}`,
        learner_title: `${topic.title.slice(0, 48)} (${lNum})`,
        slug: `${topic.topicId}-lesson-${lNum}`,
        display_order: lNum,
        is_lab: lessonIndex <= 4,
        learning_goal: `Master CCA-F v1.2 mechanics for ${topic.title} (Lesson ${lNum}) across Task Statements ${topic.taskStatements.join(', ')}.`,
        summary: `Interactive lesson covering ${topic.title} concepts and practical verification.`,
        task_statement_ids: topic.taskStatements,
        v1_2_flags: topic.taskStatements.filter((ts) => ts === '3.1' || ts === '3.6' || ts === '5.1'),
        core_source_refs: [domainRef],
        out_of_scope_guardrails: [],
        widget_asset_ids: stepAssetIds,
        quiz_asset_ids: quizAssetIds,
        teaching_beats: [
          {
            beat_id: stepBeatId,
            title: `Core Concepts for ${topic.title}`,
            target_concept: `Apply canonical CCA-F v1.2 architecture patterns for Task Statements ${topic.taskStatements.join(', ')}.`,
            exam_traps: ['Confusing probabilistic prompt hints with deterministic programmatic controls'],
            check_goal: 'Learner identifies the authoritative mechanism and explains why alternatives fail.',
            asset_ids: stepAssetIds,
            learner: {
              title: `Core rule for ${topic.title.slice(0, 40)}`,
              explain: `This step introduces the core architecture rule for ${topic.title} using a concrete ${quizSeed} workflow so you can see where code enforcement beats prompt reminders.`,
              try_it: 'Inspect the widget below and test the primary control.',
              opener: `Look at the ${quizSeed} setup on the left. What keeps the rule reliable here?`,
              starters: [
                'Why is code enforcement safer here?',
                'What breaks if we skip this check?',
                'How does this show up on the exam?',
              ],
            },
          },
        ],
        checked_facts: ['one', 'two', 'three'].map((n) => ({
          id: `fact_${n}`,
          wrong_belief: `The prompt alone enforces rule ${n}.`,
          fact: `Code enforces rule ${n}.`,
          sources: [domainRef.ref_value],
          steps: [stepBeatId],
        })),
      };

      lessons.push(lesson);
      const relLesson = `lessons/${lessonId}.yaml`;
      lessonRelPaths.push(relLesson);
      await fs.writeFile(path.join(dir, relLesson), stringifyYaml(lesson), 'utf8');
    }
  }

  // 3. 22 Topic Tests totaling EXACTLY 162 items (7 tests x 6 items + 15 tests x 8 items = 162)
  //    Including Mid/End split tests on topic-1-2, topic-3-1, topic-4-2
  const topicTestSpecs: Array<{
    topic: (typeof TOPIC_BLUEPRINT)[number];
    formRole: 'mid_topic' | 'end_of_topic';
    formId: string;
    displayOrder: number;
  }> = [];

  for (const topic of TOPIC_BLUEPRINT) {
    if (topic.hasMidTest) {
      topicTestSpecs.push({
        topic,
        formRole: 'mid_topic',
        formId: `tt-${topic.topicId.replace('topic-', '')}-mid`,
        displayOrder: 1,
      });
      topicTestSpecs.push({
        topic,
        formRole: 'end_of_topic',
        formId: `tt-${topic.topicId.replace('topic-', '')}-end`,
        displayOrder: 2,
      });
    } else {
      topicTestSpecs.push({
        topic,
        formRole: 'end_of_topic',
        formId: `tt-${topic.topicId.replace('topic-', '')}-end`,
        displayOrder: 1,
      });
    }
  }

  // Sanity check: 19 + 3 = 22 Topic Tests
  const topicTests: TopicTestDocument[] = [];
  const topicTestRelPaths: string[] = [];
  let globalItemIdx = 1;

  const difficulties: Array<'foundational' | 'applied' | 'architectural'> = [
    'foundational',
    'applied',
    'applied',
    'architectural',
  ];

  for (let idx = 0; idx < topicTestSpecs.length; idx++) {
    const spec = topicTestSpecs[idx];
    const itemCount = idx < 7 ? 6 : 8; // 7*6 + 15*8 = 42 + 120 = 162!
    const items: TopicTestItemDocument[] = [];

    for (let k = 0; k < itemCount; k++) {
      const ts = spec.topic.taskStatements[k % spec.topic.taskStatements.length];
      const itemId = `item_${spec.formId.replace(/-/g, '_')}_${String(k + 1).padStart(2, '0')}_v1`;
      const slotId = `slot_${spec.formId.replace(/-/g, '_')}_${String(k + 1).padStart(2, '0')}`;
      const built = buildUniqueItem({
        itemId,
        slotId,
        primaryTs: ts,
        difficulty: difficulties[(idx + k) % difficulties.length],
        index: globalItemIdx++,
        domainId: spec.topic.domainId,
        bankTag: 'tt',
      }) as TopicTestItemDocument;
      items.push(built);
    }

    const ttDoc: TopicTestDocument = {
      form_id: spec.formId,
      stable_form_id: spec.formId,
      form_kind: 'topic_test',
      form_role: spec.formRole,
      topic_id: spec.topic.topicId,
      title: `${spec.topic.title} (${spec.formRole === 'mid_topic' ? 'Mid-Topic' : 'End-of-Topic'} Test)`,
      slug: spec.formId,
      display_order: spec.displayOrder,
      description: `Unassisted Topic Test for ${spec.topic.title}.`,
      items,
    };
    topicTests.push(ttDoc);
    const rel = `topic-tests/${spec.formId}.yaml`;
    topicTestRelPaths.push(rel);
    await fs.writeFile(path.join(dir, rel), stringifyYaml(ttDoc), 'utf8');
  }

  // 4. 4 Mock Exams totaling EXACTLY 240 items:
  //    Each form: 4 Scenarios x 15 items = 60 items
  //    EXACT domain split per form: D1=16, D2=11, D3=12, D4=12, D5=9 (total 60)
  //    Covers ALL 30 Task Statements in EVERY Mock Exam (including v1.2 3.1, 3.6, 5.1!)
  //    EXACT 20/50/30% difficulty per form: 12 foundational, 30 applied, 18 architectural
  const perMockTaskStatements: string[] = [
    // D1: 16 items across 1.1..1.7 (all 7 covered)
    '1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '1.7',
    '1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '1.7',
    '1.4', '1.5',
    // D2: 11 items across 2.1..2.5 (all 5 covered)
    '2.1', '2.2', '2.3', '2.4', '2.5',
    '2.1', '2.2', '2.3', '2.4', '2.5',
    '2.4',
    // D3: 12 items across 3.1..3.6 (all 6 covered, including v1.2 3.1 & 3.6)
    '3.1', '3.2', '3.3', '3.4', '3.5', '3.6',
    '3.1', '3.2', '3.3', '3.4', '3.5', '3.6',
    // D4: 12 items across 4.1..4.6 (all 6 covered)
    '4.1', '4.2', '4.3', '4.4', '4.5', '4.6',
    '4.1', '4.2', '4.3', '4.4', '4.5', '4.6',
    // D5: 9 items across 5.1..5.6 (all 6 covered, including v1.2 5.1)
    '5.1', '5.2', '5.3', '5.4', '5.5', '5.6',
    '5.1', '5.4', '5.6',
  ];

  const perMockDifficulties: Array<'foundational' | 'applied' | 'architectural'> = [
    ...Array<'foundational'>(12).fill('foundational'),
    ...Array<'applied'>(30).fill('applied'),
    ...Array<'architectural'>(18).fill('architectural'),
  ];

  const mockExamRelPaths: string[] = [];
  const mockExams: Array<{ formId: string; scenarios: MockScenarioDocument[] }> = [];

  for (let m = 1; m <= 4; m++) {
    const formId = `mock-exam-${m}`;
    const mockDir = path.join(dir, 'mock-exams', formId);
    const scenariosDir = path.join(mockDir, 'scenarios');
    await fs.mkdir(scenariosDir, { recursive: true });

    const scenarioRelPaths: string[] = [];
    const scenarios: MockScenarioDocument[] = [];

    for (let s = 1; s <= 4; s++) {
      const scenarioId = `${formId}-s${s}`;
      const archetype = SCENARIO_ARCHETYPES[((m - 1) * 4 + (s - 1)) % SCENARIO_ARCHETYPES.length];
      const scenarioItems: MockExamItemDocument[] = [];

      for (let q = 0; q < 15; q++) {
        const flatIdx = (s - 1) * 15 + q;
        const ts = perMockTaskStatements[flatIdx];
        const domainId = `d${ts.split('.')[0]}` as 'd1' | 'd2' | 'd3' | 'd4' | 'd5';
        const diff = perMockDifficulties[flatIdx];
        const itemId = `item_mk${m}_s${s}_${String(q + 1).padStart(2, '0')}_v1`;

        const built = buildUniqueItem({
          itemId,
          slotId: null,
          primaryTs: ts,
          difficulty: diff,
          index: globalItemIdx++,
          domainId,
          bankTag: `mk${m}`,
        }) as MockExamItemDocument;
        scenarioItems.push(built);
      }

      const scenarioDoc: MockScenarioDocument = {
        scenario_id: scenarioId,
        archetype,
        title: `Mock ${m} Scenario ${s}: Enterprise Architecture Case (${archetype})`,
        body_markdown: `Enterprise engineering case study for Mock Exam ${m}, Scenario ${s} (archetype ${archetype}) testing end-to-end CCA-F v1.2 system design across Claude Agent SDK, MCP, and Claude Code workflows.`,
        artifacts: [
          {
            artifact_id: `art_${scenarioId}_1`,
            title: `System Architecture Specification (${scenarioId})`,
            kind: 'markdown',
            content: `- Service cluster: ${scenarioId}\n- Archetype: ${archetype}\n- SLA: deterministic guardrails & verified provenance`,
          },
        ],
        source_refs: [DOMAIN_SOURCE_REF[`d${((s - 1) % 5) + 1}`]],
        display_order: s,
        items: scenarioItems,
      };

      scenarios.push(scenarioDoc);
      const relScen = `scenarios/s${s}.yaml`;
      scenarioRelPaths.push(relScen);
      await fs.writeFile(path.join(mockDir, relScen), stringifyYaml(scenarioDoc), 'utf8');
    }

    const mockManifest = {
      form_id: formId,
      stable_form_id: formId,
      form_kind: 'mock_exam' as const,
      form_role: 'mock' as const,
      title: `CCA-F v1.2 Mock Exam ${m}`,
      slug: formId,
      time_limit_seconds: 7200 as const,
      display_order: m,
      description: `Full-length 60-item, 120-minute CCA-F v1.2 Mock Exam ${m}.`,
      scenarios: scenarioRelPaths,
    };

    const relMock = `mock-exams/${formId}/manifest.yaml`;
    mockExamRelPaths.push(relMock);
    await fs.writeFile(path.join(dir, relMock), stringifyYaml(mockManifest), 'utf8');
    mockExams.push({ formId, scenarios });
  }

  // 5. Exact-revision Approvals Ledger (all 38 Lessons + all 16 Scenarios + all 402 Items + blind-solve)
  const approvedAt = '2026-12-23T12:00:00Z';
  const approvals: ContentApprovalDocument[] = [];

  for (const lesson of lessons) {
    const refAssets = assetsByLesson.get(lesson.lesson_id) ?? [];
    approvals.push({
      target_type: 'lesson',
      target_id: lesson.lesson_id,
      content_sha256: computeLessonBundleSha256(lesson as Record<string, unknown>, refAssets),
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

  for (const mock of mockExams) {
    for (const scenario of mock.scenarios) {
      approvals.push({
        target_type: 'scenario',
        target_id: scenario.scenario_id,
        content_sha256: computeScenarioContentSha256(scenario),
        approved_by: 'assessment-reviewer@introspect.test',
        approved_at: approvedAt,
        adjudications: [],
      });

      for (const item of scenario.items) {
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
  }

  const approvalsLedger: ApprovalsLedgerDocument = {
    schema_version: 1,
    approvals,
  };
  await fs.writeFile(path.join(dir, 'approvals.yaml'), stringifyYaml(approvalsLedger), 'utf8');

  // 6. 12 distinct canonical Exam Guide v1.2 sample-question fingerprints (synthetic, distinct from course items)
  const sampleFingerprints: SampleQuestionFingerprint[] = Array.from({ length: 12 }, (_, idx) =>
    createSampleFingerprint(
      `eg_v1_2_sample_${String(idx + 1).padStart(2, '0')}`,
      `Canonical Exam Guide v1.2 sample placeholder fingerprint number ${idx + 1} covering synthetic unique anchor token eg_v12_ref_${idx + 101} across blueprint evaluation.`
    )
  );
  const fingerprintsRelPath = 'fingerprints/exam-guide-v1.2-samples.yaml';
  const fingerprintsFile = path.join(dir, fingerprintsRelPath);
  await fs.writeFile(
    fingerprintsFile,
    stringifyYaml({ schema_version: 1, samples: sampleFingerprints }),
    'utf8'
  );

  // 7. Release Manifest
  const releaseManifest = {
    schema_version: 1,
    version_label: versionLabel,
    pinecone_namespace: namespace,
    corpus_version: '2026-12-23',
    syllabus: 'syllabus.yaml',
    lessons: lessonRelPaths,
    widget_assets: assetRelPaths,
    topic_tests: topicTestRelPaths,
    mock_exams: mockExamRelPaths,
    approvals: 'approvals.yaml',
    fingerprints: fingerprintsRelPath,
  };
  await fs.writeFile(
    path.join(dir, 'release-manifest.yaml'),
    stringifyYaml(releaseManifest),
    'utf8'
  );

  const pineconeChunks = buildPassingGoldenPineconeChunks(options?.extraChunks);
  const pineconeAdapter = createInMemoryPineconeAdapter(pineconeChunks, { namespace });

  return {
    dir,
    namespace,
    fingerprintsFile,
    sampleFingerprints,
    syllabus,
    lessons,
    assets,
    topicTests,
    mockExams,
    approvalsLedger,
    pineconeChunks,
    pineconeAdapter,
    async rewriteApprovals(mutate) {
      if (mutate) mutate(approvalsLedger);
      await fs.writeFile(path.join(dir, 'approvals.yaml'), stringifyYaml(approvalsLedger), 'utf8');
    },
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}
