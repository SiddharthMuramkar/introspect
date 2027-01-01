import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type Page } from '@playwright/test';
import { getDefaultCcarFContract, getExamContract } from '@/lib/content/exam-contracts';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { createInMemoryPineconeAdapter } from '@/lib/testing/adapters';

const REPO_ROOT = process.cwd();
const CONTENT_DIR = path.resolve(REPO_ROOT, 'content');
const DEMO_F_FIXTURE_DIR = path.resolve(REPO_ROOT, 'content/fixtures/demo-f');
const TEST_DB_URL =
  process.env.TEST_DATABASE_URL ||
  process.env.DATABASE_URL ||
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test_s2_e2e_m';

const CCARF_NAMESPACE = 'ns-e2e-228-j57-ccarf-v1';
const DEMOF_NAMESPACE = 'ns-e2e-228-j57-demof-v1';

const DAY_1_ISO = '2026-06-15T14:00:00.000Z';
const DAY_2_ISO = '2026-06-16T14:00:00.000Z';

const CCAR_F_ABOUT_DESCRIPTION =
  'Format, passing score, domain weights, all 30 exam objectives, eligibility, fees, and booking details for the Claude Certified Architect – Foundations exam.';

const L1_QUIZ_CORRECT = ['opt_v3p9k6w4', 'opt_j4v7b6q3', 'opt_w9f3k7m2'] as const;
const L2_QUIZ_CORRECT = ['opt_b7k3m9p4', 'opt_m2f6r4x9', 'opt_q4b8h6w3'] as const;
const DEMOF_OWN_QUIZ_CORRECT = ['opt_df1n4r8w', 'opt_df2t3x7n', 'opt_df3m7k4v'] as const;

const DEMOF_TT1_CORRECT_OPTIONS = [
  'opt_da1r4n9w',
  'opt_da2w3j8f',
  'opt_da3q2w9p',
  'opt_da4t7n4r',
] as const;

const DEMOF_MULTI_RIGHT_OPTIONS = ['opt_dmr1p3n7', 'opt_dmr1w6t2'] as const;
const DEMOF_MULTI_WRONG_OPTIONS = ['opt_dmr1k8v4', 'opt_dmr1h9c5'] as const;

const DEMOF_MOCK1_Q1_RIGHT = 'opt_dm1r7n2x';
const DEMOF_MOCK1_Q2_WRONG = 'opt_dm2w8m4k';

const DEMOF_SHORT_NAME = 'Demo – Foundations';
const DEMOF_TT1_CLEAN_NAME = 'Topic test: Controlling the lending loop';
const DEMOF_MOCK1_CLEAN_NAME = 'Mock exam 1';

const DEMOF_FACT_REPLACEMENT_SNIPPET =
  'Demo – Foundations tests continuing on `tool_use`, stopping on `end_turn`, and handling `max_tokens` safely';
const DEMOF_FACT_VERIFIED_MARKER = 'VERIFIED_DEMOF_NINE_STOP_REASONS_FACT_ACTIVE';

interface SeededReleases {
  ccarfDir: string;
  demofDir: string;
  ccarfReleaseId: string;
  demofReleaseId: string;
  demofPublished: boolean;
}

let seededReleases: SeededReleases | null = null;

function buildChunksForContract(examCode: 'ccar-f' | 'demo-f'): RetrievedChunk[] {
  const contract =
    examCode === 'ccar-f' ? getDefaultCcarFContract() : getExamContract('demo-f', '1.0');
  const manifestBySlug = new Map(contract.corpusManifest.map((entry) => [entry.docSlug, entry]));

  const baseDefs: Array<{
    id: string;
    docSlug: string;
    sectionKey: string;
    headingPath: string;
    text: string;
    pdfPage?: number;
  }> = [
    {
      id: `chk_j57_${examCode}_agent_loop`,
      docSlug: 'agent-sdk/agent-loop',
      sectionKey: 'agent-sdk/agent-loop#turns-and-messages',
      headingPath: 'Agent SDK > Agent Loop > Turns and Messages',
      text: 'The agentic loop resends conversation messages each turn, runs requested tools in the harness, and returns matching tool_result blocks until stop_reason equals end_turn.',
    },
    {
      id: `chk_j57_${examCode}_stop_reasons`,
      docSlug: 'platform/handling-stop-reasons',
      sectionKey: 'platform/handling-stop-reasons#quick-reference',
      headingPath: 'Messages API > Handling Stop Reasons > Quick Reference',
      text: 'Inspect response.stop_reason programmatically: tool_use requests tools, end_turn finishes normally, and max_tokens means the reply was cut off.',
    },
    {
      id: `chk_j57_${examCode}_handle_tools`,
      docSlug: 'platform/handle-tool-calls',
      sectionKey: 'platform/handle-tool-calls#handling-errors-with-iserror',
      headingPath: 'Tool Use > Handle Tool Calls > Errors',
      text: 'Return a matching tool_result block for every tool_use_id in the next user message, setting is_error: true when tool execution fails.',
    },
    {
      id: `chk_j57_${examCode}_how_tool_use`,
      docSlug: 'platform/how-tool-use-works',
      sectionKey: 'platform/how-tool-use-works#user-defined-tools-client-executed',
      headingPath: 'Tool Use > How Tool Use Works > Client-Executed Tools',
      text: 'User-defined tools execute inside your application harness, never on Anthropic servers.',
    },
    ...(examCode === 'demo-f'
      ? [
          {
            id: 'chk_j57_demof_guide',
            docSlug: 'exam-guide/demo-f-v1.0',
            sectionKey: 'exam-guide/demo-f-v1.0#page-1-overview',
            headingPath: 'Demo Foundations Guide > Core Requests & Tool Loops',
            text: 'Claude Certified Demo – Foundations covers Messages API requests, tool schemas, structured tool errors, and stop_reason handling.',
            pdfPage: 1,
          },
        ]
      : [
          {
            id: 'chk_j57_ccarf_guide',
            docSlug: 'exam-guide/ccar-f-v1.2',
            sectionKey: 'exam-guide/ccar-f-v1.2#page-5-task-statement-11-design-and-implement-a',
            headingPath: 'Exam Guide v1.2 > Task Statement 1.1',
            text: 'Task Statement 1.1 covers designing agentic loops that branch deterministically on stop_reason.',
            pdfPage: 5,
          },
          {
            id: 'chk_j57_ccarf_overview',
            docSlug: 'agent-sdk/overview',
            sectionKey: 'agent-sdk/overview#core-concepts',
            headingPath: 'Agent SDK > Overview',
            text: 'The Claude Agent SDK automates the harness loop around Claude API tool use and message history.',
          },
          {
            id: 'chk_j57_ccarf_effective',
            docSlug: 'anthropic-research/building-effective-agents',
            sectionKey: 'anthropic-research/building-effective-agents#agents',
            headingPath: 'Building Effective Agents > Agents',
            text: 'Model-driven agents select tools based on environment feedback rather than rigid scripts.',
          },
        ]),
  ];

  return baseDefs.map((def, idx) => {
    const meta = manifestBySlug.get(def.docSlug);
    if (!meta) {
      throw new Error(`Missing manifest entry for "${def.docSlug}" in exam "${examCode}"`);
    }
    const anchor = def.sectionKey.includes('#') ? def.sectionKey.split('#')[1] : '';
    const citationUrl = meta.canonicalUrl.endsWith('.pdf')
      ? `${meta.canonicalUrl}#page=${def.pdfPage ?? 1}`
      : anchor && !meta.canonicalUrl.includes('#')
        ? `${meta.canonicalUrl}#${anchor}`
        : meta.canonicalUrl;
    return {
      id: def.id,
      score: 0.96 - idx * 0.005,
      chunkText: def.text,
      docSlug: def.docSlug,
      docTitle: meta.docTitle,
      headingPath: def.headingPath,
      sectionKey: def.sectionKey,
      citationUrl,
      sourcePortal: meta.sourcePortal,
      productArea: meta.productArea,
      examDomains: [...meta.examDomains],
      taskStatements: [...meta.taskStatements],
      scopeStatus: meta.scopeStatus,
      symbols: [],
      docVersion: '2026-12-30',
      chunkIndex: 0,
      chunkCount: 1,
      ...(def.pdfPage ? { pdfPage: def.pdfPage } : {}),
    };
  });
}

async function copyFileEnsureDir(src: string, dst: string): Promise<void> {
  await fs.mkdir(path.dirname(dst), { recursive: true });
  await fs.copyFile(src, dst);
}

async function buildCcarFReleaseDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-228-j57-ccarf-'));
  await fs.mkdir(path.join(dir, 'lessons'), { recursive: true });
  await fs.mkdir(path.join(dir, 'assets'), { recursive: true });
  await fs.mkdir(path.join(dir, 'topic-tests'), { recursive: true });
  await fs.mkdir(path.join(dir, 'mock-exams', 'mock-1'), { recursive: true });

  await copyFileEnsureDir(
    path.join(CONTENT_DIR, 'lessons/domain-1/topic-1-1-lesson-1.yaml'),
    path.join(dir, 'lessons/topic-1-1-lesson-1.yaml')
  );
  await copyFileEnsureDir(
    path.join(CONTENT_DIR, 'lessons/domain-1/topic-1-1-lesson-2.yaml'),
    path.join(dir, 'lessons/topic-1-1-lesson-2.yaml')
  );

  const assetFiles = [
    'asset_d1_t1_l1_visit_request.yaml',
    'asset_d1_t1_l1_stop_rule_lab.yaml',
    'asset_d1_t1_l1_next_message.yaml',
    'asset_d1_t1_l1_round_limit_lab.yaml',
    'asset_d1_t1_l1_quiz_1.yaml',
    'asset_d1_t1_l1_quiz_1_twin.yaml',
    'asset_d1_t1_l1_quiz_2.yaml',
    'asset_d1_t1_l1_quiz_2_twin.yaml',
    'asset_d1_t1_l1_quiz_3.yaml',
    'asset_d1_t1_l1_quiz_3_twin.yaml',
    'asset_d1_t1_l2_loop_sim.yaml',
    'asset_d1_t1_l2_recovery_check.yaml',
    'asset_d1_t1_l2_broken_tool_lab.yaml',
    'asset_d1_t1_l2_shortcuts_lab.yaml',
    'asset_d1_t1_l2_quiz_1.yaml',
    'asset_d1_t1_l2_quiz_1_twin.yaml',
    'asset_d1_t1_l2_quiz_2.yaml',
    'asset_d1_t1_l2_quiz_2_twin.yaml',
    'asset_d1_t1_l2_quiz_3.yaml',
    'asset_d1_t1_l2_quiz_3_twin.yaml',
  ];
  for (const filename of assetFiles) {
    await copyFileEnsureDir(
      path.join(CONTENT_DIR, 'assets/domain-1', filename),
      path.join(dir, 'assets', filename)
    );
  }

  const syllabus = {
    syllabus_scope: 'subset',
    course_id: 'ccar-f-v1.2',
    title: 'Claude Certified Architect – Foundations (CCAR-F v1.2)',
    exam_code: 'CCA-F',
    exam_guide_version: '1.2',
    summary:
      'Architect Foundations subset fixture with real shared Lesson 1.1.1, Lesson 1.1.2, Topic Test, and Mock Exam.',
    exam_domains: [
      {
        domain_id: 'd1',
        title: 'Agentic Architecture & Orchestration',
        weight_percent: 27,
        display_order: 1,
      },
    ],
    task_statements: [
      {
        task_statement_id: '1.1',
        domain_id: 'd1',
        title: 'Design and implement agentic loops for autonomous task execution',
        description:
          'Branch programmatically on stop_reason, run client tools in the harness, return matched tool_result blocks, and bound loops safely.',
        exam_guide_version: '1.2',
        is_v1_2_addition: false,
        display_order: 1,
      },
    ],
    topics: [
      {
        topic_id: 'topic-1-1',
        domain_id: 'd1',
        title: 'Agentic Loops & Stop Reasons',
        learner_title: 'Agentic loops and stop reasons',
        summary: 'Build reliable model-driven tool loops and control termination safely.',
        task_statement_ids: ['1.1'],
        display_order: 1,
      },
    ],
    out_of_scope_rules: [
      {
        rule_id: 'sec17_streaming_sse',
        title: 'Streaming & Server-Sent Events (SSE)',
        section_ref: 'CCAR-F v1.2 §17',
        description: 'Low-level SSE streaming chunk protocols are out of scope.',
        redirect_concept: 'Turn-level stop_reason control flow (Task Statement 1.1)',
        keywords: ['sse', 'text/event-stream'],
      },
    ],
  };
  await fs.writeFile(path.join(dir, 'syllabus.yaml'), stringifyYaml(syllabus), 'utf8');

  const topicTest = {
    form_id: 'tt-1-1-end',
    stable_form_id: 'tt-1-1-end',
    form_kind: 'topic_test',
    form_role: 'end_of_topic',
    topic_id: 'topic-1-1',
    title: 'Topic Test: Agentic Loop Control',
    slug: 'tt-1-1-end',
    display_order: 1,
    description: 'End-of-topic test for Agentic Loops and Stop Reasons.',
    items: [
      {
        item_id: 'item_j57_af_tt_01',
        content_version: 1,
        slot_id: 'slot_j57_af_tt_01',
        primary_task_statement_id: '1.1',
        secondary_task_statement_ids: [],
        difficulty: 'foundational',
        stem_markdown:
          'An inventory coordinator harness runs multi-round lookups across eight warehouses. How should normal loop termination be controlled while guarding against infinite loops?',
        source_refs: [
          {
            ref_type: 'doc_slug',
            ref_value: 'platform/handling-stop-reasons',
            scope_constraint: 'standard',
          },
        ],
        teaching_steps: [
          { lesson_id: 'topic-1-1-lesson-1', beat_id: 'beat_4_termination_antipatterns' },
        ],
        status: 'active',
        options: [
          {
            option_id: 'opt_j57_af1_ok',
            text_markdown:
              'Stop normally on stop_reason end_turn while keeping a generous safety round limit.',
            distractor_flaw_type: null,
          },
          {
            option_id: 'opt_j57_af1_d1',
            text_markdown:
              'Hardcode a two-round exit cap and return partial warehouse totals as complete.',
            distractor_flaw_type: 'context_sla_or_isolation_mismatch',
          },
          {
            option_id: 'opt_j57_af1_d2',
            text_markdown:
              'Remove round limits completely and rely on prompt prose to prevent loops.',
            distractor_flaw_type: 'probabilistic_vs_deterministic',
          },
          {
            option_id: 'opt_j57_af1_d3',
            text_markdown:
              'Parse assistant text for the word DONE instead of inspecting stop_reason.',
            distractor_flaw_type: 'probabilistic_vs_deterministic',
          },
        ],
        answer_key: {
          correct_option_id: 'opt_j57_af1_ok',
          per_option_rationales: {
            opt_j57_af1_ok: 'Finish on end_turn and keep a generous safety round cap.',
            opt_j57_af1_d1: 'A low cap cuts off valid multi-round work.',
            opt_j57_af1_d2: 'Prompt wording cannot halt runaway tool loops.',
            opt_j57_af1_d3: 'Text parsing is brittle compared with stop_reason.',
          },
          explanation_summary:
            'Use stop_reason end_turn for normal exit and keep a generous safety round limit.',
          grading_source_refs: [
            {
              ref_type: 'doc_slug',
              ref_value: 'platform/handling-stop-reasons',
              scope_constraint: 'standard',
            },
          ],
        },
      },
      {
        item_id: 'item_j57_af_tt_02',
        content_version: 1,
        slot_id: 'slot_j57_af_tt_02',
        primary_task_statement_id: '1.1',
        secondary_task_statement_ids: [],
        difficulty: 'applied',
        stem_markdown:
          'A loop reaches its safety round limit after fifteen consecutive tool calls without an end_turn reply. What should the harness return to the caller?',
        source_refs: [
          { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
        ],
        teaching_steps: [
          { lesson_id: 'topic-1-1-lesson-1', beat_id: 'beat_4_termination_antipatterns' },
        ],
        status: 'active',
        options: [
          {
            option_id: 'opt_j57_af2_d1',
            text_markdown:
              'Fabricate a final success summary pretending all lookups finished.',
            distractor_flaw_type: 'broken_error_or_escalation_handling',
          },
          {
            option_id: 'opt_j57_af2_ok',
            text_markdown:
              'Stop the loop and surface an explicit unfinished-work notice to the caller.',
            distractor_flaw_type: null,
          },
          {
            option_id: 'opt_j57_af2_d2',
            text_markdown: 'Reset the round counter to zero and restart the same prompt silently.',
            distractor_flaw_type: 'broken_error_or_escalation_handling',
          },
          {
            option_id: 'opt_j57_af2_d3',
            text_markdown:
              'Drop earlier assistant tool_use blocks and keep sending new tool_result blocks.',
            distractor_flaw_type: 'wrong_scope_or_precedence',
          },
        ],
        answer_key: {
          correct_option_id: 'opt_j57_af2_ok',
          per_option_rationales: {
            opt_j57_af2_d1: 'Never claim incomplete work succeeded.',
            opt_j57_af2_ok:
              'Stopping cleanly with an explicit unfinished notice prevents runaway loops safely.',
            opt_j57_af2_d2: 'Resetting the counter defeats the safety cap.',
            opt_j57_af2_d3: 'Dropping tool_use blocks breaks tool_result pairing.',
          },
          explanation_summary:
            'Halt at the safety round limit and report unfinished work explicitly.',
          grading_source_refs: [
            {
              ref_type: 'doc_slug',
              ref_value: 'agent-sdk/agent-loop',
              scope_constraint: 'standard',
            },
          ],
        },
      },
    ],
  };
  await fs.writeFile(
    path.join(dir, 'topic-tests/tt-1-1-end.yaml'),
    stringifyYaml(topicTest),
    'utf8'
  );

  const scenarioDoc = {
    scenario_id: 'sc-j57-af-1',
    archetype: 'A1',
    title: 'Warehouse Dispatch Coordinator Agent',
    display_order: 1,
    body_markdown:
      'A logistics team runs an agentic dispatch coordinator using Claude API tools to verify warehouse stock, schedule carrier pickups, and return structured dispatch summaries.',
    artifacts: [],
    source_refs: [
      { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
    ],
    items: [
      {
        item_id: 'item_j57_af_mk_01',
        content_version: 1,
        slot_id: 'slot_j57_af_mk_01',
        primary_task_statement_id: '1.1',
        secondary_task_statement_ids: [],
        difficulty: 'foundational',
        stem_markdown:
          'In the Warehouse Dispatch Coordinator, which response property determines whether the harness must invoke requested tools or finish the turn?',
        source_refs: [
          {
            ref_type: 'doc_slug',
            ref_value: 'platform/handling-stop-reasons',
            scope_constraint: 'standard',
          },
        ],
        teaching_steps: [
          { lesson_id: 'topic-1-1-lesson-1', beat_id: 'beat_2_stop_reason_branching' },
        ],
        status: 'active',
        options: [
          {
            option_id: 'opt_j57_am1_ok',
            text_markdown:
              'Inspect response.stop_reason for tool_use versus end_turn before deciding the next loop step.',
            distractor_flaw_type: null,
          },
          {
            option_id: 'opt_j57_am1_d1',
            text_markdown: 'Scan the assistant reply text for the word DISPATCHED.',
            distractor_flaw_type: 'probabilistic_vs_deterministic',
          },
          {
            option_id: 'opt_j57_am1_d2',
            text_markdown: 'Check the length of the assistant text block in characters.',
            distractor_flaw_type: 'invented_or_misnamed_mechanic',
          },
          {
            option_id: 'opt_j57_am1_d3',
            text_markdown: 'Always run exactly three tool calls regardless of model output.',
            distractor_flaw_type: 'context_sla_or_isolation_mismatch',
          },
        ],
        answer_key: {
          correct_option_id: 'opt_j57_am1_ok',
          per_option_rationales: {
            opt_j57_am1_ok: 'Branch directly on response.stop_reason.',
            opt_j57_am1_d1: 'Prose markers are unreliable.',
            opt_j57_am1_d2: 'Text length does not indicate tool requests.',
            opt_j57_am1_d3: 'Fixed iteration counts ignore model decisions.',
          },
          explanation_summary: 'Always drive loop continuation from response.stop_reason.',
          grading_source_refs: [
            {
              ref_type: 'doc_slug',
              ref_value: 'platform/handling-stop-reasons',
              scope_constraint: 'standard',
            },
          ],
        },
      },
    ],
  };
  await fs.writeFile(
    path.join(dir, 'mock-exams/mock-1/scenario-1.yaml'),
    stringifyYaml(scenarioDoc),
    'utf8'
  );
  await fs.writeFile(
    path.join(dir, 'mock-exams/mock-1/manifest.yaml'),
    stringifyYaml({
      form_id: 'mock-1',
      stable_form_id: 'mock-1',
      form_kind: 'mock_exam',
      form_role: 'mock',
      title: 'Mock Exam 1: Architect Foundations Practice',
      slug: 'mock-1',
      display_order: 1,
      time_limit_seconds: 7200,
      description: 'Practice mock exam for Architect Foundations.',
      scenarios: ['scenario-1.yaml'],
    }),
    'utf8'
  );

  await fs.writeFile(
    path.join(dir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals: [] }),
    'utf8'
  );

  const manifest = {
    schema_version: 1,
    version_label: 'ccar-f-e2e-228-j57-v1',
    pinecone_namespace: CCARF_NAMESPACE,
    corpus_version: '2026-12-30',
    syllabus: 'syllabus.yaml',
    lessons: ['lessons/topic-1-1-lesson-1.yaml', 'lessons/topic-1-1-lesson-2.yaml'],
    widget_assets: assetFiles.map((f) => `assets/${f}`),
    topic_tests: ['topic-tests/tt-1-1-end.yaml'],
    mock_exams: ['mock-exams/mock-1/manifest.yaml'],
    approvals: 'approvals.yaml',
  };
  await fs.writeFile(path.join(dir, 'release-manifest.yaml'), stringifyYaml(manifest), 'utf8');

  const initialLoaded = await loadContentRelease({ dir, requireApprovals: false });
  const approvals = [
    ...initialLoaded.lessons.map((l) => ({
      target_type: 'lesson' as const,
      target_id: l.lesson.lesson_id,
      content_sha256: l.contentSha256,
      approved_by: 'e2e-228-j57-reviewer@introspect.test',
      approved_at: '2026-12-30T00:00:00Z',
      adjudications: [],
    })),
    ...Array.from(initialLoaded.itemHashes.entries()).map(([itemId, hash]) => ({
      target_type: 'item' as const,
      target_id: itemId,
      content_sha256: hash,
      approved_by: 'e2e-228-j57-reviewer@introspect.test',
      approved_at: '2026-12-30T00:00:00Z',
      adjudications: [],
    })),
  ];
  await fs.writeFile(
    path.join(dir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals }),
    'utf8'
  );

  return dir;
}

async function buildDemoFReleaseDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-228-j57-demof-'));
  await fs.cp(DEMO_F_FIXTURE_DIR, dir, { recursive: true });

  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as Record<string, unknown>;
  manifest.pinecone_namespace = DEMOF_NAMESPACE;
  await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

  return dir;
}

async function ensureSeededReleases(): Promise<SeededReleases> {
  if (seededReleases) return seededReleases;

  const prevTestAdapters = process.env.INTROSPECT_TEST_ADAPTERS;
  process.env.INTROSPECT_TEST_ADAPTERS = '1';
  try {
    const ccarfDir = await buildCcarFReleaseDir();
    const demofDir = await buildDemoFReleaseDir();

    const loadedCcarF = await loadContentRelease({ dir: ccarfDir, requireApprovals: false });
    const loadedDemoF = await loadContentRelease({ dir: demofDir, requireApprovals: false });

    const ccarfReleaseId = `rel-e2e-228-j57-ccarf-${loadedCcarF.manifestHash.slice(0, 10)}`;
    const demofReleaseId = `rel-e2e-228-j57-demof-${loadedDemoF.manifestHash.slice(0, 10)}`;

    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await pool.query(`DELETE FROM active_release WHERE singleton_id = 90`);
    } finally {
      await pool.end();
    }

    const ccarfPinecone = createInMemoryPineconeAdapter(buildChunksForContract('ccar-f'), {
      namespace: CCARF_NAMESPACE,
    });
    await publishRelease({
      dir: ccarfDir,
      exam: 'ccar-f',
      releaseId: ccarfReleaseId,
      namespace: CCARF_NAMESPACE,
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice',
      requireApprovals: false,
      withStepSources: true,
      pineconeAdapter: ccarfPinecone,
      enforceLatencyGate: false,
      actor: 'e2e-228-j57',
    });
    await activateRelease({
      exam: 'ccar-f',
      releaseId: ccarfReleaseId,
      namespace: CCARF_NAMESPACE,
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice',
      pineconeAdapter: ccarfPinecone,
      enforceLatencyGate: false,
      actor: 'e2e-228-j57',
    });

    seededReleases = {
      ccarfDir,
      demofDir,
      ccarfReleaseId,
      demofReleaseId,
      demofPublished: false,
    };
    return seededReleases;
  } finally {
    if (prevTestAdapters === undefined) {
      delete process.env.INTROSPECT_TEST_ADAPTERS;
    } else {
      process.env.INTROSPECT_TEST_ADAPTERS = prevTestAdapters;
    }
  }
}

async function setDemoFCourseState(mode: 'absent' | 'hidden' | 'live'): Promise<void> {
  const releases = await ensureSeededReleases();
  const pool = new Pool({ connectionString: TEST_DB_URL });
  const prevTestAdapters = process.env.INTROSPECT_TEST_ADAPTERS;
  process.env.INTROSPECT_TEST_ADAPTERS = '1';
  try {
    if (mode === 'absent') {
      await pool.query(`DELETE FROM active_release WHERE singleton_id = 90`);
      return;
    }

    const demofPinecone = createInMemoryPineconeAdapter(buildChunksForContract('demo-f'), {
      namespace: DEMOF_NAMESPACE,
    });
    if (!releases.demofPublished) {
      await publishRelease({
        dir: releases.demofDir,
        exam: 'demo-f',
        releaseId: releases.demofReleaseId,
        namespace: DEMOF_NAMESPACE,
        databaseUrl: TEST_DB_URL,
        releaseProfile: 'fixture_slice',
        requireApprovals: false,
        withStepSources: true,
        pineconeAdapter: demofPinecone,
        enforceLatencyGate: false,
        actor: 'e2e-228-j57',
      });
      releases.demofPublished = true;
    }

    const existingRes = await pool.query<{
      content_release_id: string;
      live_since: Date | null;
    }>(`SELECT content_release_id, live_since FROM active_release WHERE singleton_id = 90`);
    const existingRow = existingRes.rows[0] ?? null;

    if (!existingRow || existingRow.content_release_id !== releases.demofReleaseId) {
      if (existingRow && existingRow.live_since !== null) {
        await pool.query(`UPDATE active_release SET live_since = NULL WHERE singleton_id = 90`);
      }
      await activateRelease({
        exam: 'demo-f',
        releaseId: releases.demofReleaseId,
        namespace: DEMOF_NAMESPACE,
        databaseUrl: TEST_DB_URL,
        releaseProfile: 'fixture_slice',
        pineconeAdapter: demofPinecone,
        enforceLatencyGate: false,
        actor: 'e2e-228-j57',
      });
    }

    if (mode === 'hidden') {
      await pool.query(
        `UPDATE active_release
            SET live_since = NULL,
                live_changed_by = 'e2e-228-j57',
                live_reason = 'Journeys 5-6 hidden demo-f check'
          WHERE singleton_id = 90`
      );
    } else {
      await pool.query(
        `UPDATE active_release
            SET live_since = COALESCE(live_since, now()),
                live_changed_by = 'e2e-228-j57',
                live_reason = 'Journeys 5-7 live demo-f'
          WHERE singleton_id = 90`
      );
    }
  } finally {
    await pool.end();
    if (prevTestAdapters === undefined) {
      delete process.env.INTROSPECT_TEST_ADAPTERS;
    } else {
      process.env.INTROSPECT_TEST_ADAPTERS = prevTestAdapters;
    }
  }
}

function getTestOrigin(page: Page): string {
  const url = page.url();
  if (url.startsWith('http://') || url.startsWith('https://')) {
    return new URL(url).origin;
  }
  return (
    process.env.PLAYWRIGHT_BASE_URL ||
    `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 3199}`
  );
}

function buildTestAdapterChunks(examCode: 'ccar-f' | 'demo-f') {
  return buildChunksForContract(examCode).map((chunk) => ({
    id: chunk.id,
    chunkText: chunk.chunkText,
    headingPath: chunk.headingPath,
    sectionKey: chunk.sectionKey,
    docSlug: chunk.docSlug,
    docTitle: chunk.docTitle,
    citationUrl: chunk.citationUrl,
    docVersion: chunk.docVersion,
    examDomains: chunk.examDomains,
    taskStatements: chunk.taskStatements,
    sourcePortal: chunk.sourcePortal,
    productArea: chunk.productArea,
    scopeStatus: chunk.scopeStatus,
  }));
}

async function configureOfflineTutorAdapter(
  page: Page,
  options?: {
    fixedNowIso?: string | null;
    reset?: boolean;
    extraReplies?: Array<{
      matchUserText?: string;
      matchPromptText?: string;
      content: string;
      delayMs?: number;
    }>;
  }
): Promise<void> {
  const origin = getTestOrigin(page);
  const ccarfChunks = buildTestAdapterChunks('ccar-f');
  const demofChunks = buildTestAdapterChunks('demo-f');
  const res = await page.request.post('/api/tutor/test-adapter', {
    headers: { 'content-type': 'application/json', origin },
    data: {
      reset: options?.reset ?? true,
      namespace: CCARF_NAMESPACE,
      chunks: ccarfChunks,
      chunksByNamespace: {
        [CCARF_NAMESPACE]: ccarfChunks,
        [DEMOF_NAMESPACE]: demofChunks,
      },
      fixedNowIso: options?.fixedNowIso ?? null,
      deterministicShuffle: true,
      replies: [
        ...(options?.extraReplies ?? []),
        {
          content: 'Branch on `stop_reason`: run tools on `tool_use` and finish on `end_turn` [1].',
          finishReason: 'stop',
          delayMs: 10,
        },
      ],
    },
  });
  expect(res.ok(), `test-adapter config failed: ${res.status()}`).toBe(true);
}

async function signInViaTestSession(
  page: Page,
  input: { workosUserId: string; email?: string; returnTo?: string }
): Promise<{ learnerId: string; guestTransferOutcome?: string }> {
  if (!page.url().startsWith('http')) {
    await page.goto('/');
  }
  const result = await page.evaluate(
    async (payload) => {
      const res = await fetch('/auth/test-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return {
        status: res.status,
        body: (await res.json()) as {
          learnerId: string;
          guestTransferOutcome?: string;
        },
      };
    },
    {
      workosUserId: input.workosUserId,
      email: input.email ?? `${input.workosUserId}@example.com`,
      ...(input.returnTo !== undefined ? { returnTo: input.returnTo } : {}),
    }
  );
  expect(result.status, 'POST /auth/test-session should succeed').toBe(200);
  return result.body;
}

async function fetchJsonInPage<T = Record<string, unknown>>(
  page: Page,
  url: string,
  init?: { method?: string; body?: unknown }
): Promise<{ status: number; body: T | null; rawText: string }> {
  return page.evaluate(
    async ({ targetUrl, method, body }) => {
      const res = await fetch(targetUrl, {
        method: method ?? 'GET',
        credentials: 'same-origin',
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      const rawText = await res.text();
      let parsed: unknown = null;
      try {
        parsed = rawText ? JSON.parse(rawText) : null;
      } catch {
        parsed = null;
      }
      return { status: res.status, body: parsed as T | null, rawText };
    },
    { targetUrl: url, method: init?.method, body: init?.body }
  );
}

async function openAccountMenu(page: Page) {
  const menu = page.getByTestId('account-menu');
  if (!(await menu.isVisible())) {
    await page.getByRole('button', { name: 'Account menu' }).click();
    await expect(menu).toBeVisible();
  }
  return menu;
}

async function closeAccountMenu(page: Page): Promise<void> {
  const menu = page.getByTestId('account-menu');
  if (await menu.isVisible()) {
    await page.keyboard.press('Escape');
    await expect(menu).not.toBeVisible();
  }
}

async function assertPhoneAboutInAccountMenu(
  menu: ReturnType<Page['getByTestId']>,
  expectedHref: string,
  isMobile: boolean
): Promise<void> {
  const phoneAbout = menu.locator('a', { hasText: 'About the exam' });
  await expect(phoneAbout).toHaveAttribute('href', expectedHref);
  if (isMobile) {
    await expect(phoneAbout).toBeVisible();
  } else {
    await expect(phoneAbout).toBeHidden();
  }
}

async function openTutorIfMobile(page: Page, isMobile: boolean): Promise<void> {
  if (!isMobile) return;
  const sheet = page.getByTestId('tutor-sheet');
  if (!(await sheet.isVisible())) {
    await page.getByTestId('open-tutor-sheet-button').click();
    await expect(sheet).toBeVisible();
  }
}

async function closeTutorIfMobile(page: Page, isMobile: boolean): Promise<void> {
  if (!isMobile) return;
  const sheet = page.getByTestId('tutor-sheet');
  if (await sheet.isVisible()) {
    await page.getByTestId('tutor-sheet-close').click();
    await expect(sheet).toHaveCount(0);
  }
}

function attachOfflineNetworkGuard(page: Page): () => void {
  const forbidden: string[] = [];
  const listener = (req: { url(): string }) => {
    try {
      const host = new URL(req.url()).hostname.toLowerCase();
      if (
        host.includes('workos') ||
        host.includes('pinecone') ||
        host.includes('lithosai') ||
        host.includes('anthropic')
      ) {
        forbidden.push(req.url());
      }
    } catch {
      // Ignore non-URL requests
    }
  };
  page.on('request', listener);
  return () => {
    page.off('request', listener);
    expect(forbidden, 'Zero external WorkOS/Pinecone/Tutor network calls').toEqual([]);
  };
}

async function assertNoExamQueryLinks(page: Page, pageLabel: string): Promise<void> {
  const examLinks = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))
      .map((a) => a.getAttribute('href') ?? '')
      .filter((href) => href.startsWith('/') && /[?&]exam=/.test(href))
  );
  expect(examLinks, `${pageLabel} should omit ?exam= on all links`).toEqual([]);
}

async function completeLessonQuiz(
  page: Page,
  correctOptionIds: readonly string[],
  options?: { missFirstQuestion?: boolean }
): Promise<void> {
  await expect(page.getByTestId('step-indicator')).toBeVisible({ timeout: 20_000 });
  await page.getByTestId('step-indicator').click();
  await page.getByTestId('step-menu-item-3').click();
  await expect(page.getByTestId('step-indicator')).toHaveText('Step 4 of 4');
  await page.waitForTimeout(550);
  await page.getByTestId('take-quiz-button').click();
  await expect(page.getByTestId('lesson-quiz-panel')).toBeVisible({ timeout: 15_000 });

  for (let q = 0; q < correctOptionIds.length; q += 1) {
    await expect(page.getByTestId('quiz-progress-indicator')).toContainText(
      `Question ${q + 1} of ${correctOptionIds.length}`
    );
    const correctId = correctOptionIds[q];
    if (options?.missFirstQuestion && q === 0) {
      const optionLocator = page.locator('[data-testid^="concept-check-option-"]');
      // `count()` doesn't wait, and the progress text can show before the options do.
      await expect(optionLocator.first()).toBeVisible({ timeout: 15_000 });
      const count = await optionLocator.count();
      let clickedWrong = false;
      for (let i = 0; i < count; i += 1) {
        const testId = await optionLocator.nth(i).getAttribute('data-testid');
        if (testId && testId !== `concept-check-option-${correctId}`) {
          await optionLocator.nth(i).click();
          clickedWrong = true;
          break;
        }
      }
      expect(clickedWrong, 'Expected a wrong distractor option to click').toBe(true);
    } else {
      await page.getByTestId(`concept-check-option-${correctId}`).click();
    }
    await page.getByTestId('concept-check-submit').click();
    await expect(page.getByTestId('concept-check-feedback')).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(550);
    if (q < correctOptionIds.length - 1) {
      await page.getByTestId('quiz-next-button').click();
    } else {
      await page.getByTestId('quiz-finish-button').click();
    }
  }
  await expect(page.getByTestId('lesson-end-screen')).toBeVisible({ timeout: 15_000 });
}

async function findOptionLetterByOptionId(page: Page, optionId: string): Promise<string> {
  const label = page.locator(`label[data-option-id="${optionId}"]`);
  await expect(label).toBeVisible({ timeout: 10_000 });
  const testId = await label.getAttribute('data-testid');
  expect(testId, `Expected data-testid for option ${optionId}`).toMatch(/^option-[A-Z]$/);
  return testId!.replace(/^option-/, '');
}

test.describe('Issue #228 Part 2 — Two-Exam E2E Journeys 5–7 (ccar-f + demo-f)', () => {
  test.beforeAll(async () => {
    await ensureSeededReleases();
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await pool.query(`DELETE FROM active_release WHERE singleton_id = 90`);
      await pool.query(`DELETE FROM guest_ip_creations`);
    } finally {
      await pool.end();
    }

    // Warm Next.js dev-mode route compilation for assessment APIs so the browser's
    // 10s TEST_REQUEST_TIMEOUT_MS never trips on a cold dynamic-route compile.
    const origin =
      process.env.PLAYWRIGHT_BASE_URL ||
      `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 3199}`;
    await Promise.all([
      fetch(`${origin}/api/assessments/tt-1-1-end/briefing`).catch(() => {}),
      fetch(`${origin}/api/assessments/tt-1-1-end/start`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ action: 'start' }),
      }).catch(() => {}),
      fetch(`${origin}/api/attempts/att_warmup/submit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({}),
      }).catch(() => {}),
      fetch(`${origin}/api/attempts/att_warmup/abandon`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ confirmed: true }),
      }).catch(() => {}),
      fetch(`${origin}/api/attempts/att_warmup/responses/0`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ selectedOptionId: null }),
      }).catch(() => {}),
    ]);
  });

  test.afterAll(async () => {
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await pool.query(`DELETE FROM active_release WHERE singleton_id = 90`);
      await pool.query(
        `DELETE FROM learners
          WHERE is_guest = TRUE
             OR workos_user_id LIKE 'wos_e2e_228_j57_%'`
      );
      await pool.query(`DELETE FROM guest_ip_creations`);
    } finally {
      await pool.end();
    }
    if (seededReleases) {
      await fs.rm(seededReleases.ccarfDir, { recursive: true, force: true }).catch(() => {});
      await fs.rm(seededReleases.demofDir, { recursive: true, force: true }).catch(() => {});
      seededReleases = null;
    }
  });

  test('Journey 5 — Cross-exam running test labels & abandon dialogs across all 6 surfaces, all 3 dialogs, same-exam, and 1-open-course mode', async ({
    page,
    context,
  }, testInfo) => {
    test.setTimeout(180_000);
    const verifyOffline = attachOfflineNetworkGuard(page);

    try {
      await setDemoFCourseState('live');
      await context.clearCookies();
      await configureOfflineTutorAdapter(page, { reset: true });

      const uid = `wos_e2e_228_j57_j5_${testInfo.project.name}_${Date.now()}`;
      await signInViaTestSession(page, { workosUserId: uid });

      // Prepare an AF Debrief attempt AND an AF Lesson session + demo-f Lesson session
      // so we can assert locked Debrief notices AND server 403 save/Tutor messages.
      await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
      await page.getByTestId('start-assessment-button').click();
      await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      const afAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];
      await page.getByTestId('review-submit-button').click();
      await page.waitForTimeout(550);
      await page.getByTestId('confirm-submit-button').click();
      await expect(page).toHaveURL(new RegExp(`/attempts/${afAttemptId}/results$`), {
        timeout: 20_000,
      });

      const afLessonSessionRes = await fetchJsonInPage<{
        sessionId: string;
        surfaces: Array<{ surfaceId: string; revision: number }>;
      }>(page, '/api/lesson/session?lessonId=topic-1-1-lesson-2&exam=ccar-f');
      expect(afLessonSessionRes.status).toBe(200);
      const afLessonSessionId = afLessonSessionRes.body!.sessionId;

      const demofLessonSessionRes = await fetchJsonInPage<{
        sessionId: string;
      }>(page, '/api/lesson/session?lessonId=demof-lesson-own&exam=demo-f');
      expect(demofLessonSessionRes.status).toBe(200);
      const demofLessonSessionId = demofLessonSessionRes.body!.sessionId;

      // =========================================================================
      // Part 5A — Running demo-f Mock Exam 1 viewed from AF pages (2+ open Courses)
      // =========================================================================
      await page.goto('/mocks/demof-mock-1');
      await expect(page.getByTestId('start-mock-button')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('start-mock-button').click();
      await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });

      const mockBracketed = `${DEMOF_MOCK1_CLEAN_NAME} (${DEMOF_SHORT_NAME})`;

      // Surface 1: Course page top card + Dialog 1: Course page abandon confirmation
      await page.goto('/course?exam=ccar-f');
      await expect(page.getByTestId('course-home-primary-action')).toHaveAttribute(
        'data-priority-kind',
        'resume_attempt'
      );
      await expect(page.locator('#course-home-headline')).toHaveText(mockBracketed);
      await page.getByTestId('course-home-abandon-trigger').click();
      const courseAbandonPanel = page.getByTestId('course-home-abandon-confirm-panel');
      await expect(courseAbandonPanel).toBeVisible();
      await expect(courseAbandonPanel).toContainText(
        `Abandoning ends ${mockBracketed} immediately and unlocks the Tutor. No answers, history, or progress will be saved.`
      );
      await expect(page.getByTestId('course-home-abandon-confirm')).toHaveText('Confirm abandon');
      await expect(page.getByTestId('course-home-abandon-cancel')).toHaveText('Cancel');
      await page.getByTestId('course-home-abandon-cancel').click();
      await expect(courseAbandonPanel).toHaveCount(0);

      // Surface 2: Mock exams page & Topic page Resume button
      await page.goto('/mocks?exam=ccar-f');
      await expect(page.getByTestId('mocks-index-primary-cta')).toHaveText(
        `Resume mock exam 1 (${DEMOF_SHORT_NAME})`
      );

      await page.goto('/topics/topic-1-1');
      await expect(page.getByTestId('topic-primary-cta')).toHaveText(
        `Resume mock exam 1 (${DEMOF_SHORT_NAME})`
      );

      // Surface 3: Locked Lesson AND Locked Debrief notice
      await page.goto('/lessons/topic-1-1-lesson-2');
      await expect(page.getByTestId('assessment-lock-banner')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('assessment-lock-banner')).toContainText(
        `In progress: ${mockBracketed}`
      );

      await page.goto(`/attempts/${afAttemptId}/debrief`);
      await expect(page.getByTestId('assessment-lock-banner')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('assessment-lock-banner')).toContainText(
        `In progress: ${mockBracketed}`
      );

      // Surface 4: Mock Exam start page + Dialog 2: Mock Exam start page abandon confirmation
      await page.goto('/mocks/mock-1');
      const mockGate = page.getByTestId('attempt-active-gate');
      await expect(mockGate).toBeVisible({ timeout: 15_000 });
      await expect(mockGate).toContainText(
        `Only one active assessment can run at a time. Resume ${mockBracketed} or explicitly abandon it before starting a new timed mock exam.`
      );
      await page.getByTestId('gate-abandon-trigger').click();
      const mockAbandonPanel = page.getByTestId('gate-abandon-confirm-panel');
      await expect(mockAbandonPanel).toBeVisible();
      await expect(mockAbandonPanel).toContainText(
        `Abandoning ends ${mockBracketed} now and discards it. You get no answer key or explanations, it stays out of your history, and it does not affect your progress.`
      );
      await expect(page.getByTestId('gate-abandon-confirm')).toHaveText('Confirm abandon attempt');
      await expect(page.getByTestId('gate-abandon-cancel')).toHaveText('Cancel');
      await page.getByTestId('gate-abandon-cancel').click();
      await expect(mockAbandonPanel).toHaveCount(0);

      // Surface 5: Topic Test start page + Dialog 3: Topic Test start page abandon confirmation
      await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
      const topicTestGate = page.getByTestId('attempt-active-gate');
      await expect(topicTestGate).toBeVisible({ timeout: 15_000 });
      await expect(topicTestGate).toContainText(
        `Only one test can run at a time. Resume ${mockBracketed} or abandon it before starting a new attempt.`
      );
      await page.getByTestId('gate-abandon-trigger').click();
      const topicTestAbandonPanel = page.getByTestId('gate-abandon-confirm-panel');
      await expect(topicTestAbandonPanel).toBeVisible();
      await expect(topicTestAbandonPanel).toContainText(
        `Abandoning ends ${mockBracketed} now and unlocks the Tutor. No answers, explanations, history, or progress will be saved.`
      );
      await expect(page.getByTestId('gate-abandon-confirm')).toHaveText('Confirm abandon attempt');
      await expect(page.getByTestId('gate-abandon-cancel')).toHaveText('Cancel');
      await page.getByTestId('gate-abandon-cancel').click();
      await expect(topicTestAbandonPanel).toHaveCount(0);

      // Surface 6: Server 403 refusal message (both save AND Tutor)
      const expectedMock403 = `${mockBracketed} is currently in progress. Finish or abandon it before using the Tutor or saving changes.`;

      const mockSave403 = await fetchJsonInPage<{ error?: string; message?: string }>(
        page,
        '/api/lesson/progress',
        {
          method: 'POST',
          body: {
            sessionId: afLessonSessionId,
            action: 'go_to_beat',
            beatIndex: 1,
            exam: 'ccar-f',
          },
        }
      );
      expect(mockSave403.status).toBe(403);
      expect(mockSave403.body?.error).toBe('assessment_lock_active');
      expect(mockSave403.body?.message).toBe(expectedMock403);

      const mockDraft403 = await fetchJsonInPage<{ error?: string; message?: string }>(
        page,
        '/api/lesson/drafts',
        {
          method: 'PUT',
          body: {
            draftKey: 'topic-1-1-lesson-2:j5-check',
            payload: { note: 'blocked' },
            exam: 'ccar-f',
          },
        }
      );
      expect(mockDraft403.status).toBe(403);
      expect(mockDraft403.body?.error).toBe('assessment_lock_active');
      expect(mockDraft403.body?.message).toBe(expectedMock403);

      const mockTutor403 = await fetchJsonInPage<{ error?: string; message?: string }>(
        page,
        '/api/tutor',
        {
          method: 'POST',
          body: {
            sessionId: afLessonSessionId,
            messages: [{ role: 'user', parts: [{ type: 'text', text: 'locked tutor check' }] }],
            exam: 'ccar-f',
          },
        }
      );
      expect(mockTutor403.status).toBe(403);
      expect(mockTutor403.body?.error).toBe('assessment_lock_active');
      expect(mockTutor403.body?.message).toBe(expectedMock403);

      // =========================================================================
      // Part 5B — Same-exam pages (demo-f) omit ` (Demo – Foundations)`
      // =========================================================================
      await page.goto('/course?exam=demo-f');
      await expect(page.locator('#course-home-headline')).toHaveText(DEMOF_MOCK1_CLEAN_NAME);
      await page.getByTestId('course-home-abandon-trigger').click();
      await expect(page.getByTestId('course-home-abandon-confirm-panel')).toContainText(
        'Abandoning ends this attempt immediately and unlocks the Tutor. No answers, history, or progress will be saved.'
      );
      expect(
        await page.getByTestId('course-home-abandon-confirm-panel').innerText()
      ).not.toContain(`(${DEMOF_SHORT_NAME})`);
      await page.getByTestId('course-home-abandon-cancel').click();

      await page.goto('/mocks?exam=demo-f');
      await expect(page.getByTestId('mocks-index-primary-cta')).toHaveText('Resume mock exam');

      await page.goto('/topics/demof-topic-alpha');
      await expect(page.getByTestId('topic-primary-cta')).toHaveText('Resume mock exam');

      await page.goto('/lessons/demof-lesson-own');
      await expect(page.getByTestId('assessment-lock-banner')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('assessment-lock-banner')).toContainText(
        `In progress: ${DEMOF_MOCK1_CLEAN_NAME}`
      );
      expect(await page.getByTestId('assessment-lock-banner').innerText()).not.toContain(
        `(${DEMOF_SHORT_NAME})`
      );

      await page.goto('/topics/demof-topic-alpha/tests/demof-tt-1');
      await expect(page.getByTestId('attempt-active-gate')).toContainText(
        `Only one test can run at a time. Resume ${DEMOF_MOCK1_CLEAN_NAME} or abandon it before starting a new attempt.`
      );
      expect(await page.getByTestId('attempt-active-gate').innerText()).not.toContain(
        `(${DEMOF_SHORT_NAME})`
      );
      await page.getByTestId('gate-abandon-trigger').click();
      await expect(page.getByTestId('gate-abandon-confirm-panel')).toContainText(
        'Abandoning ends this attempt now and unlocks the Tutor. No answers, explanations, history, or progress will be saved.'
      );
      expect(await page.getByTestId('gate-abandon-confirm-panel').innerText()).not.toContain(
        `(${DEMOF_SHORT_NAME})`
      );
      await page.getByTestId('gate-abandon-cancel').click();

      const sameExam403 = await fetchJsonInPage<{ error?: string; message?: string }>(
        page,
        '/api/lesson/progress',
        {
          method: 'POST',
          body: {
            sessionId: demofLessonSessionId,
            action: 'go_to_beat',
            beatIndex: 1,
            exam: 'demo-f',
          },
        }
      );
      expect(sameExam403.status).toBe(403);
      expect(sameExam403.body?.error).toBe('assessment_lock_active');
      expect(sameExam403.body?.message).toBe(
        `${DEMOF_MOCK1_CLEAN_NAME} is currently in progress. Finish or abandon it before using the Tutor or saving changes.`
      );

      // =========================================================================
      // Part 5C — 1-open-course mode omits ` (Demo – Foundations)` even across exams
      // =========================================================================
      await setDemoFCourseState('hidden');

      await page.goto('/course');
      await expect(page.locator('#course-home-headline')).toHaveText(DEMOF_MOCK1_CLEAN_NAME);
      await page.getByTestId('course-home-abandon-trigger').click();
      await expect(page.getByTestId('course-home-abandon-confirm-panel')).toContainText(
        'Abandoning ends this attempt immediately and unlocks the Tutor. No answers, history, or progress will be saved.'
      );
      expect(
        await page.getByTestId('course-home-abandon-confirm-panel').innerText()
      ).not.toContain(`(${DEMOF_SHORT_NAME})`);
      await page.getByTestId('course-home-abandon-cancel').click();

      await page.goto('/mocks');
      await expect(page.getByTestId('mocks-index-primary-cta')).toHaveText('Resume mock exam');

      await page.goto('/topics/topic-1-1');
      await expect(page.getByTestId('topic-primary-cta')).toHaveText('Resume mock exam');

      await page.goto('/lessons/topic-1-1-lesson-2');
      await expect(page.getByTestId('assessment-lock-banner')).toContainText(
        `In progress: ${DEMOF_MOCK1_CLEAN_NAME}`
      );
      expect(await page.getByTestId('assessment-lock-banner').innerText()).not.toContain(
        `(${DEMOF_SHORT_NAME})`
      );

      await page.goto('/mocks/mock-1');
      await expect(page.getByTestId('attempt-active-gate')).toContainText(
        `Only one active assessment can run at a time. Resume ${DEMOF_MOCK1_CLEAN_NAME} or explicitly abandon it before starting a new timed mock exam.`
      );
      await page.getByTestId('gate-abandon-trigger').click();
      await expect(page.getByTestId('gate-abandon-confirm-panel')).toContainText(
        'Abandoning ends that attempt now and discards it. You get no answer key or explanations, it stays out of your history, and it does not affect your progress.'
      );
      await page.getByTestId('gate-abandon-cancel').click();

      const singleCourse403 = await fetchJsonInPage<{ error?: string; message?: string }>(
        page,
        '/api/tutor',
        {
          method: 'POST',
          body: {
            sessionId: afLessonSessionId,
            messages: [{ role: 'user', parts: [{ type: 'text', text: '1-course lock check' }] }],
          },
        }
      );
      expect(singleCourse403.status).toBe(403);
      expect(singleCourse403.body?.error).toBe('assessment_lock_active');
      expect(singleCourse403.body?.message).toBe(
        `${DEMOF_MOCK1_CLEAN_NAME} is currently in progress. Finish or abandon it before using the Tutor or saving changes.`
      );

      // Abandon the running mock exam from AF Topic Test start page (also checking single-course dialog 3)
      await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
      await expect(page.getByTestId('attempt-active-gate')).toContainText(
        `Only one test can run at a time. Resume ${DEMOF_MOCK1_CLEAN_NAME} or abandon it before starting a new attempt.`
      );
      await page.getByTestId('gate-abandon-trigger').click();
      await expect(page.getByTestId('gate-abandon-confirm-panel')).toContainText(
        'Abandoning ends this attempt now and unlocks the Tutor. No answers, explanations, history, or progress will be saved.'
      );
      await page.getByTestId('gate-abandon-confirm').click();
      await expect(page.getByTestId('start-assessment-button')).toBeVisible({ timeout: 15_000 });

      // =========================================================================
      // Part 5D — Running demo-f Topic Test viewed from AF pages (2+ open Courses)
      // =========================================================================
      await setDemoFCourseState('live');
      await page.goto('/topics/demof-topic-alpha/tests/demof-tt-1');
      await page.getByTestId('start-assessment-button').click();
      await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });

      const ttBracketed = `${DEMOF_TT1_CLEAN_NAME} (${DEMOF_SHORT_NAME})`;

      // Surface 1 + Dialog 1
      await page.goto('/course?exam=ccar-f');
      await expect(page.locator('#course-home-headline')).toHaveText(ttBracketed);
      await page.getByTestId('course-home-abandon-trigger').click();
      await expect(page.getByTestId('course-home-abandon-confirm-panel')).toContainText(
        `Abandoning ends ${ttBracketed} immediately and unlocks the Tutor. No answers, history, or progress will be saved.`
      );
      await page.getByTestId('course-home-abandon-cancel').click();

      // Surface 2: Mocks page & Topic page Resume button -> "Resume topic test (Demo – Foundations)"
      await page.goto('/mocks?exam=ccar-f');
      await expect(page.getByTestId('mocks-index-primary-cta')).toHaveText(
        `Resume topic test (${DEMOF_SHORT_NAME})`
      );

      await page.goto('/topics/topic-1-1');
      await expect(page.getByTestId('topic-primary-cta')).toHaveText(
        `Resume topic test (${DEMOF_SHORT_NAME})`
      );

      // Surface 3: Locked Lesson & Locked Debrief
      await page.goto('/lessons/topic-1-1-lesson-2');
      await expect(page.getByTestId('assessment-lock-banner')).toContainText(
        `In progress: ${ttBracketed}`
      );
      await page.goto(`/attempts/${afAttemptId}/debrief`);
      await expect(page.getByTestId('assessment-lock-banner')).toContainText(
        `In progress: ${ttBracketed}`
      );

      // Surface 4 + Dialog 2
      await page.goto('/mocks/mock-1');
      await expect(page.getByTestId('attempt-active-gate')).toContainText(
        `Only one active assessment can run at a time. Resume ${ttBracketed} or explicitly abandon it before starting a new timed mock exam.`
      );
      await page.getByTestId('gate-abandon-trigger').click();
      await expect(page.getByTestId('gate-abandon-confirm-panel')).toContainText(
        `Abandoning ends ${ttBracketed} now and discards it. You get no answer key or explanations, it stays out of your history, and it does not affect your progress.`
      );
      await page.getByTestId('gate-abandon-cancel').click();

      // Surface 5 + Dialog 3
      await page.goto('/topics/topic-1-1/tests/tt-1-1-end');
      await expect(page.getByTestId('attempt-active-gate')).toContainText(
        `Only one test can run at a time. Resume ${ttBracketed} or abandon it before starting a new attempt.`
      );
      await page.getByTestId('gate-abandon-trigger').click();
      await expect(page.getByTestId('gate-abandon-confirm-panel')).toContainText(
        `Abandoning ends ${ttBracketed} now and unlocks the Tutor. No answers, explanations, history, or progress will be saved.`
      );
      await page.getByTestId('gate-abandon-cancel').click();

      // Surface 6: Server 403 refusal
      const tt403 = await fetchJsonInPage<{ error?: string; message?: string }>(
        page,
        '/api/tutor',
        {
          method: 'POST',
          body: {
            sessionId: afLessonSessionId,
            messages: [{ role: 'user', parts: [{ type: 'text', text: 'tt lock check' }] }],
            exam: 'ccar-f',
          },
        }
      );
      expect(tt403.status).toBe(403);
      expect(tt403.body?.error).toBe('assessment_lock_active');
      expect(tt403.body?.message).toBe(
        `${ttBracketed} is currently in progress. Finish or abandon it before using the Tutor or saving changes.`
      );

      // Same-exam Topic page & Course page omit ` (Demo – Foundations)` for running Topic Test
      await page.goto('/topics/demof-topic-alpha');
      await expect(page.getByTestId('topic-primary-cta')).toHaveText('Resume topic test');
      await page.goto('/course?exam=demo-f');
      await expect(page.locator('#course-home-headline')).toHaveText(DEMOF_TT1_CLEAN_NAME);
      await page.getByTestId('course-home-abandon-trigger').click();
      await page.getByTestId('course-home-abandon-confirm').click();
      await expect(page.getByTestId('course-home-primary-action')).not.toHaveAttribute(
        'data-priority-kind',
        'resume_attempt',
        { timeout: 15_000 }
      );
    } finally {
      await configureOfflineTutorAdapter(page, { reset: true }).catch(() => {});
      verifyOffline();
    }
  });

  test('Journey 6 — Mid-session hidden-course guards (Locked & Unlocked phases on Learner A and Learner B)', async ({
    page: pageA,
    context: contextA,
    browser,
  }, testInfo) => {
    test.setTimeout(240_000);
    const isMobile = testInfo.project.name.includes('mobile');
    const contextB = await browser.newContext({
      viewport: pageA.viewportSize() ?? (isMobile ? { width: 390, height: 844 } : { width: 1280, height: 800 }),
      isMobile,
      hasTouch: isMobile,
      baseURL: getTestOrigin(pageA),
    });
    const pageB = await contextB.newPage();

    const verifyOfflineA = attachOfflineNetworkGuard(pageA);
    const verifyOfflineB = attachOfflineNetworkGuard(pageB);

    try {
      const releases = await ensureSeededReleases();
      await setDemoFCourseState('live');
      await contextA.clearCookies();
      await configureOfflineTutorAdapter(pageA, { reset: true, fixedNowIso: DAY_1_ISO });

      const stamp = Date.now();
      const uidA = `wos_e2e_228_j57_j6_a_${testInfo.project.name}_${stamp}`;
      const uidB = `wos_e2e_228_j57_j6_b_${testInfo.project.name}_${stamp}`;

      const { learnerId: learnerAId } = await signInViaTestSession(pageA, { workosUserId: uidA });
      const { learnerId: learnerBId } = await signInViaTestSession(pageB, { workosUserId: uidB });

      const origin = getTestOrigin(pageA);
      await contextA.addCookies([{ name: 'introspect_tz', value: 'UTC', url: origin }]);
      await contextB.addCookies([{ name: 'introspect_tz', value: 'UTC', url: origin }]);

      // =========================================================================
      // Pre-hide setup (demo-f live):
      // Learner A:
      //  - Due AF daily question (miss Q1 in topic-1-1-lesson-2 on Day 1)
      //  - Due demo-f daily question (miss Q1 in demof-lesson-own on Day 1)
      //  - Shared Lesson session + surface + unprefixed & demof-prefixed drafts
      //  - Pre-hide demo-f Fix Round + AF Fix Round (to prove zero AF mutations)
      //  - Pre-hide demo-f recall session on Day 2
      //  - Running demo-f Topic Test (demof-tt-1)
      // Learner B:
      //  - Running demo-f Topic Test (demof-tt-1)
      // =========================================================================
      await pageA.goto('/lessons/topic-1-1-lesson-2');
      await completeLessonQuiz(pageA, L2_QUIZ_CORRECT, { missFirstQuestion: true });

      await pageA.goto('/lessons/demof-lesson-own');
      await completeLessonQuiz(pageA, DEMOF_OWN_QUIZ_CORRECT, { missFirstQuestion: true });

      // Open Shared Lesson session under AF and capture surfaceId & revision
      const sharedSessionRes = await fetchJsonInPage<{
        sessionId: string;
        surfaces: Array<{ surfaceId: string; revision: number }>;
      }>(pageA, '/api/lesson/session?lessonId=topic-1-1-lesson-1&exam=ccar-f');
      expect(sharedSessionRes.status).toBe(200);
      const sharedLessonSessionId = sharedSessionRes.body!.sessionId;
      const sharedSurfaceId = sharedSessionRes.body!.surfaces[0].surfaceId;
      const sharedSurfaceRevision = sharedSessionRes.body!.surfaces[0].revision;

      // Seed both an unprefixed draft and a demof-prefixed draft before hiding demo-f
      const afDraftCreate = await fetchJsonInPage<{ ok: boolean; draft: { id: string } }>(
        pageA,
        '/api/lesson/drafts',
        {
          method: 'PUT',
          body: {
            draftKey: 'topic-1-1-lesson-1:j6-notes',
            payload: { text: 'initial af note' },
          },
        }
      );
      expect(afDraftCreate.status).toBe(200);
      const afDraftId = afDraftCreate.body!.draft.id;

      const demofDraftCreate = await fetchJsonInPage<{ ok: boolean; draft: { id: string } }>(
        pageA,
        '/api/lesson/drafts',
        {
          method: 'PUT',
          body: {
            draftKey: 'demof-lesson-own:j6-notes',
            payload: { text: 'initial demof note' },
            exam: 'demo-f',
          },
        }
      );
      expect(demofDraftCreate.status).toBe(200);
      const demofDraftId = demofDraftCreate.body!.draft.id;

      // Create an AF Fix Round AND a demo-f Fix Round on Learner A
      await pageA.goto('/topics/topic-1-1/tests/tt-1-1-end');
      await pageA.getByTestId('start-assessment-button').click();
      await expect(pageA).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      const afSubmittedAttemptId = pageA.url().split('/attempts/')[1].split(/[/?#]/)[0];
      await pageA.getByTestId('review-submit-button').click();
      await pageA.waitForTimeout(550);
      await pageA.getByTestId('confirm-submit-button').click();
      await expect(pageA).toHaveURL(new RegExp(`/attempts/${afSubmittedAttemptId}/results$`), {
        timeout: 20_000,
      });
      const afFixStartRes = await fetchJsonInPage<{
        ok: boolean;
        roundId: string;
        round: { roundId: string };
      }>(pageA, '/api/fix-rounds', {
        method: 'POST',
        body: { attemptId: afSubmittedAttemptId },
      });
      expect(afFixStartRes.status).toBe(200);
      const afFixRoundId = afFixStartRes.body!.roundId;
      expect(afFixRoundId).toBeTruthy();

      await pageA.goto('/topics/demof-topic-alpha/tests/demof-tt-1');
      await pageA.getByTestId('start-assessment-button').click();
      await expect(pageA).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      const demoSubmittedAttemptId = pageA.url().split('/attempts/')[1].split(/[/?#]/)[0];
      await pageA.getByTestId('review-submit-button').click();
      await pageA.waitForTimeout(550);
      await pageA.getByTestId('confirm-submit-button').click();
      await expect(pageA).toHaveURL(new RegExp(`/attempts/${demoSubmittedAttemptId}/results$`), {
        timeout: 20_000,
      });
      const demoFixStartRes = await fetchJsonInPage<{
        ok: boolean;
        roundId: string;
        round: { roundId: string };
      }>(pageA, '/api/fix-rounds', {
        method: 'POST',
        body: { attemptId: demoSubmittedAttemptId },
      });
      expect(demoFixStartRes.status).toBe(200);
      const demoFixRoundId = demoFixStartRes.body!.roundId;
      expect(demoFixRoundId).toBeTruthy();

      // Advance clock to Day 2, refresh both sessions, and open demo-f daily recall session pre-hide
      await configureOfflineTutorAdapter(pageA, { reset: false, fixedNowIso: DAY_2_ISO });
      await signInViaTestSession(pageA, { workosUserId: uidA });
      await signInViaTestSession(pageB, { workosUserId: uidB });

      const demoRecallPreHide = await fetchJsonInPage<{
        ok: boolean;
        session: { sessionId: string } | null;
      }>(pageA, '/api/recall/session?exam=demo-f');
      expect(demoRecallPreHide.status).toBe(200);
      expect(demoRecallPreHide.body?.session?.sessionId).toBeTruthy();
      const demoRecallSessionId = demoRecallPreHide.body!.session!.sessionId;

      // Start one running demo-f Topic Test on Learner A AND one on Learner B
      await pageA.goto('/topics/demof-topic-alpha/tests/demof-tt-1');
      await pageA.getByTestId('start-assessment-button').click();
      await expect(pageA).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      const learnerAAttemptId = pageA.url().split('/attempts/')[1].split(/[/?#]/)[0];

      await pageB.goto('/topics/demof-topic-alpha/tests/demof-tt-1');
      await pageB.getByTestId('start-assessment-button').click();
      await expect(pageB).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      const learnerBAttemptId = pageB.url().split('/attempts/')[1].split(/[/?#]/)[0];

      // =========================================================================
      // HIDE demo-f mid-session!
      // =========================================================================
      await setDemoFCourseState('hidden');

      const snapshotLearnerAAfState = async () => {
        const pool = new Pool({ connectionString: TEST_DB_URL });
        try {
          const [fixRounds, recallSessions, recallSettings, attemptsCount] = await Promise.all([
            pool.query<{
              id: string;
              status: string;
              current_index: number;
              updated_at: Date;
            }>(
              `SELECT id, status, current_index, updated_at
                 FROM fix_rounds
                WHERE learner_id = $1 AND exam_id = 'ccar-f'
                ORDER BY id`,
              [learnerAId]
            ),
            pool.query<{
              id: string;
              current_question_index: number;
              completed_at: Date | null;
              items_json: unknown;
              updated_at: Date;
            }>(
              `SELECT id, current_question_index, completed_at, items_json, updated_at
                 FROM recall_daily_sessions
                WHERE learner_id = $1 AND exam_id = 'ccar-f'
                ORDER BY id`,
              [learnerAId]
            ),
            pool.query<{
              skipped_local_date: string | null;
              skipped_by_exam: Record<string, unknown>;
              updated_at: Date;
            }>(
              `SELECT skipped_local_date, skipped_by_exam, updated_at
                 FROM recall_learner_settings
                WHERE learner_id = $1`,
              [learnerAId]
            ),
            pool.query<{ cnt: string }>(
              `SELECT count(*)::text AS cnt
                 FROM attempts a
                 JOIN content_releases cr ON cr.id = a.pinned_content_release_id
                WHERE a.learner_id = $1 AND cr.exam_id = 'ccar-f'`,
              [learnerAId]
            ),
          ]);
          return {
            fixRounds: fixRounds.rows.map((r) => ({
              id: r.id,
              status: r.status,
              current_index: r.current_index,
              updated_at: r.updated_at.toISOString(),
            })),
            recallSessions: recallSessions.rows.map((r) => ({
              id: r.id,
              current_question_index: r.current_question_index,
              completed_at: r.completed_at ? r.completed_at.toISOString() : null,
              items_json: r.items_json,
              updated_at: r.updated_at.toISOString(),
            })),
            recallSettings: recallSettings.rows.map((r) => ({
              skipped_local_date: r.skipped_local_date,
              skipped_by_exam: r.skipped_by_exam,
              updated_at: r.updated_at.toISOString(),
            })),
            afAttemptsCount: Number(attemptsCount.rows[0]?.cnt ?? 0),
          };
        } finally {
          await pool.end();
        }
      };

      // =========================================================================
      // PHASE A — LOCKED PHASE (demo-f hidden, both demo-f Topic Tests in_progress)
      // =========================================================================

      // A1. Silently ignore ?exam=demo-f identically to ?exam=nope (open under AF)
      for (const param of ['demo-f', 'nope'] as const) {
        await pageA.goto(`/course?exam=${param}`);
        await expect(pageA).toHaveTitle('Course · Introclaude');
        await expect(pageA.locator('#exam-domains-heading')).toHaveText('Your course');
        await expect(pageA.getByTestId('exam-domain-d1')).toBeVisible();
        await expect(pageA.getByTestId('exam-domain-demof-d1')).toHaveCount(0);
        await assertNoExamQueryLinks(pageA, `Phase A /course?exam=${param}`);

        await pageA.goto(`/course/overview?exam=${param}`);
        await expect(pageA).toHaveTitle('About the exam · Introclaude');
        const desc = await pageA
          .locator('meta[name="description"]')
          .getAttribute('content');
        expect(desc).toBe(CCAR_F_ABOUT_DESCRIPTION);

        await pageA.goto(`/mocks?exam=${param}`);
        await expect(pageA).toHaveTitle('Mock exams · Introclaude');
        await expect(pageA.getByTestId('mock-index-card-mock-1')).toBeVisible();
        await expect(pageA.getByTestId('mock-index-card-demof-mock-1')).toHaveCount(0);

        await pageA.goto(`/lessons/topic-1-1-lesson-1?exam=${param}`);
        await expect(pageA).toHaveTitle('How an agent knows when to stop · Introclaude');
        await expect(pageA.getByTestId('assessment-lock-banner')).toBeVisible({ timeout: 15_000 });
        await expect(pageA.getByTestId('assessment-lock-banner')).toContainText(
          `In progress: ${DEMOF_TT1_CLEAN_NAME}`
        );
      }

      // GET /api/lesson/session ignores ?exam=demo-f identically to ?exam=nope (opens under AF)
      const lessonSessionDemoRes = await fetchJsonInPage<{
        sessionId: string;
        pinnedContentReleaseId: string;
        beats: Array<{ beatId: string; learner?: { explain?: string } }>;
      }>(pageA, '/api/lesson/session?lessonId=topic-1-1-lesson-1&exam=demo-f');
      const lessonSessionNopeRes = await fetchJsonInPage<{
        sessionId: string;
        pinnedContentReleaseId: string;
        beats: Array<{ beatId: string; learner?: { explain?: string } }>;
      }>(pageA, '/api/lesson/session?lessonId=topic-1-1-lesson-1&exam=nope');
      expect(lessonSessionDemoRes.status).toBe(200);
      expect(lessonSessionNopeRes.status).toBe(200);
      expect(lessonSessionDemoRes.body!.pinnedContentReleaseId).toBe(releases.ccarfReleaseId);
      expect(lessonSessionNopeRes.body!.pinnedContentReleaseId).toBe(releases.ccarfReleaseId);
      expect(lessonSessionDemoRes.body!.sessionId).toBe(lessonSessionNopeRes.body!.sessionId);
      const beat2Demo = lessonSessionDemoRes.body!.beats.find(
        (b) => b.beatId === 'beat_2_stop_reason_branching'
      );
      expect(beat2Demo?.learner?.explain).toContain('The exam guide names two');
      expect(beat2Demo?.learner?.explain).not.toContain('lending-service loops');

      // A2. /questions?exam=demo-f redirects to /course identically to ?exam=nope on active lock
      for (const param of ['demo-f', 'nope'] as const) {
        const redirectRes = await pageA.request.get(`/questions?exam=${param}`, {
          maxRedirects: 0,
        });
        expect([302, 303, 307]).toContain(redirectRes.status());
        const redirectLoc = redirectRes.headers()['location'] ?? '';
        const redirectUrl = new URL(redirectLoc, origin);
        expect(redirectUrl.pathname).toBe('/course');
        expect(redirectUrl.search).toBe('');

        await pageA.goto(`/questions?exam=${param}`);
        await expect(pageA).toHaveURL(/\/course$/, { timeout: 15_000 });
      }

      // A3. Hidden demo-f exam-owned pages return 404 identically to unknown IDs
      const hiddenPagePairs: ReadonlyArray<readonly [string, string]> = [
        ['/topics/demof-topic-alpha', '/topics/unknown-topic-j6'],
        [
          '/topics/demof-topic-alpha/tests/demof-tt-1',
          '/topics/unknown-topic-j6/tests/unknown-tt-j6',
        ],
        ['/mocks/demof-mock-1', '/mocks/unknown-mock-j6'],
        ['/lessons/demof-lesson-own', '/lessons/unknown-lesson-j6'],
      ];
      for (const [hiddenPath, unknownPath] of hiddenPagePairs) {
        const [hiddenRes, unknownRes] = await Promise.all([
          pageA.request.get(hiddenPath),
          pageA.request.get(unknownPath),
        ]);
        expect(hiddenRes.status(), `404 on hidden ${hiddenPath}`).toBe(404);
        expect(unknownRes.status(), `404 on unknown ${unknownPath}`).toBe(404);
      }

      // A4. Unlocked stale demo-f APIs return 404 and mutate ZERO Architect Foundations rows
      const afSnapshotBeforePhaseA = await snapshotLearnerAAfState();

      const staleCourseHome = await fetchJsonInPage(pageA, '/api/course/home?exam=demo-f');
      expect(staleCourseHome.status).toBe(404);

      const staleMocks = await fetchJsonInPage(pageA, '/api/mocks?exam=demo-f');
      expect(staleMocks.status).toBe(404);

      const staleFixStart = await fetchJsonInPage(pageA, '/api/fix-rounds', {
        method: 'POST',
        body: { attemptId: demoSubmittedAttemptId },
      });
      expect(staleFixStart.status).toBe(404);

      const staleFixAdvance = await fetchJsonInPage(
        pageA,
        `/api/fix-rounds/${demoFixRoundId}/advance`,
        {
          method: 'POST',
          body: { expectedStepIndex: 0 },
        }
      );
      expect(staleFixAdvance.status).toBe(404);

      const staleFixStop = await fetchJsonInPage(
        pageA,
        `/api/fix-rounds/${demoFixRoundId}/stop`,
        {
          method: 'POST',
          body: {},
        }
      );
      expect(staleFixStop.status).toBe(404);

      const afSnapshotAfterPhaseA = await snapshotLearnerAAfState();
      expect(afSnapshotAfterPhaseA, 'Phase A stale demo-f APIs must mutate zero AF rows').toEqual(
        afSnapshotBeforePhaseA
      );
      expect(afFixRoundId).toBeTruthy();

      // A5. Shared Lesson mutation & Tutor routes remain locked with HTTP 403 assessment_lock_active
      const lockedProgress = await fetchJsonInPage<{ error?: string }>(
        pageA,
        '/api/lesson/progress',
        {
          method: 'POST',
          body: {
            sessionId: sharedLessonSessionId,
            action: 'go_to_beat',
            beatIndex: 1,
            exam: 'demo-f',
          },
        }
      );
      expect(lockedProgress.status).toBe(403);
      expect(lockedProgress.body?.error).toBe('assessment_lock_active');

      const lockedPutDraft = await fetchJsonInPage<{ error?: string }>(
        pageA,
        '/api/lesson/drafts',
        {
          method: 'PUT',
          body: {
            draftKey: 'topic-1-1-lesson-1:j6-notes',
            payload: { text: 'locked write' },
          },
        }
      );
      expect(lockedPutDraft.status).toBe(403);
      expect(lockedPutDraft.body?.error).toBe('assessment_lock_active');

      const lockedDeleteDraftByKey = await fetchJsonInPage<{ error?: string }>(
        pageA,
        '/api/lesson/drafts?draftKey=topic-1-1-lesson-1%3Aj6-notes',
        { method: 'DELETE' }
      );
      expect(lockedDeleteDraftByKey.status).toBe(403);
      expect(lockedDeleteDraftByKey.body?.error).toBe('assessment_lock_active');

      const lockedPatchDraftById = await fetchJsonInPage<{ error?: string }>(
        pageA,
        `/api/lesson/drafts/${afDraftId}`,
        {
          method: 'PATCH',
          body: { payload: { text: 'locked patch' } },
        }
      );
      expect(lockedPatchDraftById.status).toBe(403);
      expect(lockedPatchDraftById.body?.error).toBe('assessment_lock_active');

      const lockedDeleteDraftById = await fetchJsonInPage<{ error?: string }>(
        pageA,
        `/api/lesson/drafts/${afDraftId}`,
        { method: 'DELETE' }
      );
      expect(lockedDeleteDraftById.status).toBe(403);
      expect(lockedDeleteDraftById.body?.error).toBe('assessment_lock_active');

      const lockedSurfaceState = await fetchJsonInPage<{ error?: string }>(
        pageA,
        `/api/a2ui/surfaces/${sharedSurfaceId}/state`,
        {
          method: 'PATCH',
          body: {
            sessionId: sharedLessonSessionId,
            expectedRevision: sharedSurfaceRevision,
            activeStageTab: true,
            exam: 'demo-f',
          },
        }
      );
      expect(lockedSurfaceState.status).toBe(403);
      expect(lockedSurfaceState.body?.error).toBe('assessment_lock_active');

      const lockedRpc = await fetchJsonInPage<{ error?: string }>(pageA, '/api/a2ui/rpc', {
        method: 'POST',
        body: {
          sessionId: sharedLessonSessionId,
          surfaceId: sharedSurfaceId,
          submissionId: `sub_j6_locked_${stamp}`,
          fn: 'runRequestLab',
          args: { action: { type: 'reset' }, labDraft: {}, actionCount: 0 },
          exam: 'demo-f',
        },
      });
      expect(lockedRpc.status).toBe(403);
      expect(lockedRpc.body?.error).toBe('assessment_lock_active');

      const lockedTutor = await fetchJsonInPage<{ error?: string }>(pageA, '/api/tutor', {
        method: 'POST',
        body: {
          sessionId: sharedLessonSessionId,
          messages: [{ role: 'user', parts: [{ type: 'text', text: 'locked tutor' }] }],
          exam: 'demo-f',
        },
      });
      expect(lockedTutor.status).toBe(403);
      expect(lockedTutor.body?.error).toBe('assessment_lock_active');

      // A6. Attempt owner access via examOfAttempt:
      // --- Learner A (finish path): save, submit, Results, Debrief ---
      await pageA.goto(`/attempts/${learnerAAttemptId}`);
      await expect(pageA.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
      await pageA.getByTestId('option-A').click();
      await expect(pageA.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });

      await pageA.getByTestId('review-submit-button').click();
      await pageA.waitForTimeout(550);
      await pageA.getByTestId('confirm-submit-button').click();
      await expect(pageA).toHaveURL(new RegExp(`/attempts/${learnerAAttemptId}/results$`), {
        timeout: 20_000,
      });
      await expect(pageA.getByTestId('attempt-results-view')).toBeVisible({ timeout: 15_000 });

      // Results: bare /course back link, no ?exam= links, no closed retake or Fix Round links,
      // and bare phone "About the exam" -> /course/overview
      await expect(
        pageA.locator('nav[aria-label="Breadcrumb"] a', { hasText: 'Course' })
      ).toHaveAttribute('href', '/course');
      await assertNoExamQueryLinks(pageA, 'Phase A Learner A hidden demo-f Results');
      const closedRetakeOrTopicLinks = await pageA.evaluate(() =>
        Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))
          .map((a) => a.getAttribute('href') ?? '')
          .filter((href) => href.includes('demof-'))
      );
      expect(closedRetakeOrTopicLinks, 'No closed retake or demo-f links on hidden Results').toEqual(
        []
      );
      await expect(pageA.getByTestId('results-retake-link')).toHaveCount(0);
      await expect(pageA.getByTestId('results-primary-cta')).toHaveAttribute('href', '/course');
      const hiddenAttemptFixStart = await fetchJsonInPage(pageA, '/api/fix-rounds', {
        method: 'POST',
        body: { attemptId: learnerAAttemptId },
      });
      expect(hiddenAttemptFixStart.status).toBe(404);

      const resultsMenu = await openAccountMenu(pageA);
      await expect(resultsMenu.getByRole('group', { name: 'Your exam' })).toHaveCount(0);
      await assertPhoneAboutInAccountMenu(resultsMenu, '/course/overview', isMobile);
      await closeAccountMenu(pageA);

      // Open Debrief for Learner A's hidden demo-f attempt
      await pageA.getByTestId('results-open-debrief-cta').click();
      await expect(pageA).toHaveURL(new RegExp(`/attempts/${learnerAAttemptId}/debrief`), {
        timeout: 20_000,
      });
      await expect(pageA.getByTestId('debrief-workspace')).toBeVisible({ timeout: 15_000 });
      await expect(
        pageA.locator('nav[aria-label="Breadcrumb"] a', { hasText: 'Course' })
      ).toHaveAttribute('href', '/course');
      await assertNoExamQueryLinks(pageA, 'Phase A Learner A hidden demo-f Debrief');

      const debriefMenu = await openAccountMenu(pageA);
      await expect(debriefMenu.getByRole('group', { name: 'Your exam' })).toHaveCount(0);
      await assertPhoneAboutInAccountMenu(debriefMenu, '/course/overview', isMobile);
      await closeAccountMenu(pageA);

      // --- Learner B (abandon path): abandon cleanly -> bare /course, unlocking AF tests & Tutor ---
      await pageB.goto(`/attempts/${learnerBAttemptId}`);
      await expect(pageB.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });
      await pageB.getByTestId('runner-menu-trigger').click();
      await pageB.getByTestId('runner-abandon-trigger').click();
      await pageB.getByTestId('abandon-confirm').click();
      await expect(pageB).toHaveURL(/\/course$/, { timeout: 20_000 });
      await assertNoExamQueryLinks(pageB, 'Phase A Learner B post-abandon /course');

      // Confirm AF Tutor is unlocked for Learner B
      await pageB.goto('/lessons/topic-1-1-lesson-2');
      await expect(pageB.getByTestId('assessment-lock-banner')).toHaveCount(0);
      await openTutorIfMobile(pageB, isMobile);
      await pageB.locator('#lesson-tutor-composer').fill('Learner B post-abandon unlock check');
      await pageB.getByTestId('tutor-send-button').click();
      await expect(pageB.getByTestId('message-user')).toHaveCount(1, { timeout: 15_000 });
      await expect(pageB.getByTestId('message-assistant')).toHaveCount(2, { timeout: 15_000 });
      await closeTutorIfMobile(pageB, isMobile);

      // Confirm AF Topic Tests are unlocked for Learner B
      await pageB.goto('/topics/topic-1-1/tests/tt-1-1-end');
      await expect(pageB.getByTestId('attempt-active-gate')).toHaveCount(0);
      await expect(pageB.getByTestId('start-assessment-button')).toBeEnabled();
      const learnerBStartAf = await fetchJsonInPage<{ ok?: boolean; attemptId?: string }>(
        pageB,
        '/api/assessments/tt-1-1-end/start',
        { method: 'POST', body: { action: 'start' } }
      );
      expect(learnerBStartAf.status).toBe(201);
      expect(learnerBStartAf.body?.attemptId).toBeTruthy();
      const learnerBAbandonCleanup = await fetchJsonInPage(
        pageB,
        `/api/attempts/${learnerBStartAf.body!.attemptId}/abandon`,
        { method: 'POST', body: { confirmed: true } }
      );
      expect(learnerBAbandonCleanup.status).toBe(200);
      expect(learnerBId).toBeTruthy();

      // =========================================================================
      // PHASE B — UNLOCKED PHASE (Learner A's demo-f test finished, demo-f STILL hidden)
      // =========================================================================

      // B1. With a due AF daily question, /questions?exam=demo-f opens under AF identically to ?exam=nope
      await pageA.goto('/questions?exam=demo-f');
      await expect(pageA).toHaveURL(/\/questions\?exam=demo-f$/, { timeout: 15_000 });
      await expect(pageA).toHaveTitle('Questions from earlier lessons · Introclaude');
      await expect(pageA.getByTestId('questions-header-title')).toHaveText(
        'Questions from earlier lessons'
      );
      await assertNoExamQueryLinks(pageA, 'Phase B /questions?exam=demo-f');
      await expect(pageA.locator('[data-testid^="concept-check-option-"]').first()).toBeVisible({
        timeout: 15_000,
      });

      const afRecallRes = await fetchJsonInPage<{
        ok: boolean;
        session: {
          sessionId: string;
          examId: string;
          contentReleaseId: string;
          questions: Array<{ questionIndex: number; surfaceId: string }>;
        } | null;
      }>(pageA, '/api/recall/session');
      expect(afRecallRes.status).toBe(200);
      expect(afRecallRes.body?.session?.sessionId).toBeTruthy();
      const afRecallSessionId = afRecallRes.body!.session!.sessionId;
      expect(afRecallRes.body!.session!.examId).toBe('ccar-f');
      expect(afRecallRes.body!.session!.contentReleaseId).toBe(releases.ccarfReleaseId);
      expect(afRecallRes.body!.session!.questions.length).toBeGreaterThan(0);

      await pageA.goto('/questions?exam=nope');
      await expect(pageA).toHaveURL(/\/questions\?exam=nope$/, { timeout: 15_000 });
      await expect(pageA).toHaveTitle('Questions from earlier lessons · Introclaude');
      await expect(pageA.getByTestId('questions-header-title')).toHaveText(
        'Questions from earlier lessons'
      );
      await assertNoExamQueryLinks(pageA, 'Phase B /questions?exam=nope');

      // B2. Stale demo-f recall & start APIs return 404 and mutate ZERO Architect Foundations rows
      const afSnapshotBeforePhaseB = await snapshotLearnerAAfState();

      const staleGetRecall = await fetchJsonInPage(pageA, '/api/recall/session?exam=demo-f');
      expect(staleGetRecall.status).toBe(404);

      const stalePostRecallByDemoSession = await fetchJsonInPage(pageA, '/api/recall/session', {
        method: 'POST',
        body: {
          sessionId: demoRecallSessionId,
          action: 'go_to_question',
          questionIndex: 0,
        },
      });
      expect(stalePostRecallByDemoSession.status).toBe(404);

      const stalePostRecallWithClosedExam = await fetchJsonInPage(pageA, '/api/recall/session', {
        method: 'POST',
        body: {
          sessionId: afRecallSessionId,
          action: 'go_to_question',
          questionIndex: 0,
          exam: 'demo-f',
        },
      });
      expect(stalePostRecallWithClosedExam.status).toBe(404);

      const staleSkipRecall = await fetchJsonInPage(pageA, '/api/recall/skip', {
        method: 'POST',
        body: { exam: 'demo-f' },
      });
      expect(staleSkipRecall.status).toBe(404);

      const staleStartTopicTest = await fetchJsonInPage(
        pageA,
        '/api/assessments/demof-tt-1/start',
        { method: 'POST', body: { action: 'start' } }
      );
      expect(staleStartTopicTest.status).toBe(404);

      const staleStartMock = await fetchJsonInPage(
        pageA,
        '/api/assessments/demof-mock-1/start',
        { method: 'POST', body: { action: 'start' } }
      );
      expect(staleStartMock.status).toBe(404);

      const afSnapshotAfterPhaseB = await snapshotLearnerAAfState();
      expect(afSnapshotAfterPhaseB, 'Phase B stale demo-f APIs must mutate zero AF rows').toEqual(
        afSnapshotBeforePhaseB
      );

      // B3. Shared Lesson mutation & Tutor APIs continue cleanly under AF (even with closed exam: 'demo-f')
      const unlockedProgress = await fetchJsonInPage<{
        ok?: boolean;
        pinnedContentReleaseId?: string;
      }>(pageA, '/api/lesson/progress', {
        method: 'POST',
        body: {
          sessionId: sharedLessonSessionId,
          action: 'go_to_beat',
          beatIndex: 0,
          exam: 'demo-f',
        },
      });
      expect(unlockedProgress.status).toBe(200);
      expect(unlockedProgress.body?.ok).toBe(true);
      expect(unlockedProgress.body?.pinnedContentReleaseId).toBe(releases.ccarfReleaseId);

      // Fetch latest revision for sharedSurfaceId before PATCH /state
      const refreshedSharedSession = await fetchJsonInPage<{
        surfaces: Array<{ surfaceId: string; revision: number }>;
      }>(pageA, `/api/lesson/session?sessionId=${sharedLessonSessionId}&exam=demo-f`);
      expect(refreshedSharedSession.status).toBe(200);
      const currentSurface = refreshedSharedSession.body!.surfaces.find(
        (s) => s.surfaceId === sharedSurfaceId
      )!;

      const unlockedSurfaceState = await fetchJsonInPage<{ ok?: boolean }>(
        pageA,
        `/api/a2ui/surfaces/${sharedSurfaceId}/state`,
        {
          method: 'PATCH',
          body: {
            sessionId: sharedLessonSessionId,
            expectedRevision: currentSurface.revision,
            activeStageTab: true,
            exam: 'demo-f',
          },
        }
      );
      expect(unlockedSurfaceState.status).toBe(200);

      const unlockedRpc = await fetchJsonInPage<{ ok?: boolean }>(pageA, '/api/a2ui/rpc', {
        method: 'POST',
        body: {
          sessionId: sharedLessonSessionId,
          surfaceId: sharedSurfaceId,
          submissionId: `sub_j6_unlocked_${stamp}`,
          fn: 'runRequestLab',
          args: { action: { type: 'reset' }, labDraft: {}, actionCount: 0 },
          exam: 'demo-f',
        },
      });
      expect(unlockedRpc.status).toBe(200);

      const unlockedTutor = await fetchJsonInPage(pageA, '/api/tutor', {
        method: 'POST',
        body: {
          sessionId: sharedLessonSessionId,
          messages: [
            {
              role: 'user',
              parts: [{ type: 'text', text: 'Unlocked Phase B shared lesson check' }],
            },
          ],
          exam: 'demo-f',
        },
      });
      expect(unlockedTutor.status).toBe(200);

      // B4. Unprefixed learner_drafts writes without closed exam succeed under AF,
      //     while demo-f-prefixed or closed-exam draft writes return 404 per #206
      const unlockedAfPutDraft = await fetchJsonInPage<{ ok?: boolean; draft?: { id: string } }>(
        pageA,
        '/api/lesson/drafts',
        {
          method: 'PUT',
          body: {
            draftKey: 'topic-1-1-lesson-1:j6-notes',
            payload: { text: 'unlocked af update' },
          },
        }
      );
      expect(unlockedAfPutDraft.status).toBe(200);
      expect(unlockedAfPutDraft.body?.ok).toBe(true);

      const unlockedAfPatchDraft = await fetchJsonInPage<{ ok?: boolean }>(
        pageA,
        `/api/lesson/drafts/${afDraftId}`,
        {
          method: 'PATCH',
          body: { payload: { text: 'unlocked af patch' } },
        }
      );
      expect(unlockedAfPatchDraft.status).toBe(200);
      expect(unlockedAfPatchDraft.body?.ok).toBe(true);

      // Closed-exam and demo-f-prefixed draft mutations -> 404
      const blockedDemofPrefixPut = await fetchJsonInPage(pageA, '/api/lesson/drafts', {
        method: 'PUT',
        body: {
          draftKey: 'demof-lesson-own:j6-notes',
          payload: { text: 'should 404' },
        },
      });
      expect(blockedDemofPrefixPut.status).toBe(404);

      const blockedClosedExamPut = await fetchJsonInPage(pageA, '/api/lesson/drafts', {
        method: 'PUT',
        body: {
          draftKey: 'topic-1-1-lesson-1:j6-closed-exam',
          payload: { text: 'should 404' },
          exam: 'demo-f',
        },
      });
      expect(blockedClosedExamPut.status).toBe(404);

      const blockedDemofPatchById = await fetchJsonInPage(
        pageA,
        `/api/lesson/drafts/${demofDraftId}`,
        {
          method: 'PATCH',
          body: { payload: { text: 'should 404' } },
        }
      );
      expect(blockedDemofPatchById.status).toBe(404);

      const blockedClosedExamPatchById = await fetchJsonInPage(
        pageA,
        `/api/lesson/drafts/${afDraftId}`,
        {
          method: 'PATCH',
          body: { payload: { text: 'should 404' }, exam: 'demo-f' },
        }
      );
      expect(blockedClosedExamPatchById.status).toBe(404);

      const blockedDemofDeleteById = await fetchJsonInPage(
        pageA,
        `/api/lesson/drafts/${demofDraftId}`,
        { method: 'DELETE' }
      );
      expect(blockedDemofDeleteById.status).toBe(404);

      const blockedDemofDeleteByKey = await fetchJsonInPage(
        pageA,
        '/api/lesson/drafts?draftKey=demof-lesson-own%3Aj6-notes',
        { method: 'DELETE' }
      );
      expect(blockedDemofDeleteByKey.status).toBe(404);

      const blockedClosedExamDeleteByKey = await fetchJsonInPage(
        pageA,
        '/api/lesson/drafts?draftKey=topic-1-1-lesson-1%3Aj6-notes&exam=demo-f',
        { method: 'DELETE' }
      );
      expect(blockedClosedExamDeleteByKey.status).toBe(404);

      // Unprefixed DELETE without closed exam succeeds
      const unlockedAfDeleteDraft = await fetchJsonInPage<{ ok?: boolean }>(
        pageA,
        `/api/lesson/drafts/${afDraftId}`,
        { method: 'DELETE' }
      );
      expect(unlockedAfDeleteDraft.status).toBe(200);
      expect(unlockedAfDeleteDraft.body?.ok).toBe(true);
    } finally {
      await contextB.close().catch(() => {});
      await configureOfflineTutorAdapter(pageA, { reset: true }).catch(() => {});
      verifyOfflineA();
      verifyOfflineB();
    }
  });

  test('Journey 7 — Complete demo-f Learner walk (8-area Course, Shared Lesson, own Lesson, demof-tt-1, demof-tt-multi, flat demof-mock-1, scenario-free Debrief)', async ({
    page,
    context,
  }, testInfo) => {
    test.setTimeout(240_000);
    const isMobile = testInfo.project.name.includes('mobile');
    const verifyOffline = attachOfflineNetworkGuard(page);

    try {
      await setDemoFCourseState('live');
      await context.clearCookies();
      await configureOfflineTutorAdapter(page, {
        reset: true,
        extraReplies: [
          {
            matchPromptText: DEMOF_FACT_REPLACEMENT_SNIPPET,
            content: `${DEMOF_FACT_VERIFIED_MARKER} — handle \`tool_use\`, \`end_turn\`, and \`max_tokens\` cleanly [1].`,
            delayMs: 10,
          },
        ],
      });

      const uid = `wos_e2e_228_j57_j7_${testInfo.project.name}_${Date.now()}`;
      await signInViaTestSession(page, { workosUserId: uid });

      // =========================================================================
      // 7.1 Pick demo-f from Home -> 8-area Course page (6-color bar cycle,
      //     `Topic N of M · `, cross-area study order)
      // =========================================================================
      await page.goto('/');
      await expect(page.getByTestId('home-exam-link-demo-f')).toBeVisible({ timeout: 15_000 });
      await page.getByTestId('home-exam-link-demo-f').click();
      await expect(page).toHaveURL(/\/course\?exam=demo-f$/, { timeout: 20_000 });
      await expect(page.locator('#exam-domains-heading')).toHaveText(DEMOF_SHORT_NAME);

      // Verify all 8 areas render and follow the exact 6-color role cycle:
      // 1: role-agent, 2: role-tool, 3: role-hook, 4: role-policy, 5: role-user,
      // 6: role-human, 7: role-agent, 8: role-tool
      const expectedDotClasses = [
        'bg-role-agent',
        'bg-role-tool',
        'bg-role-hook',
        'bg-role-policy',
        'bg-role-user',
        'bg-role-human',
        'bg-role-agent',
        'bg-role-tool',
      ] as const;

      for (let i = 1; i <= 8; i += 1) {
        const domainId = `demof-d${i}`;
        const summary = page.getByTestId(`exam-domain-summary-${domainId}`);
        await expect(summary).toBeVisible();
        const dotClass = await summary.locator('.rounded-full').first().getAttribute('class');
        expect(dotClass, `6-color cycle dot on ${domainId}`).toContain(expectedDotClasses[i - 1]);

        const jumpTestId = isMobile
          ? `exam-domain-jump-mobile-${domainId}`
          : `exam-domain-jump-${domainId}`;
        await expect(page.getByTestId(jumpTestId)).toBeVisible();
      }

      // Cross-area study order: demof-topic-alpha (in Area 3 / demof-d3) is Topic 1 of 2 and starts OPEN!
      await expect(page.getByTestId('exam-domain-demof-d3')).toHaveAttribute('open', '');
      await expect(page.getByTestId('exam-domain-demof-d1')).not.toHaveAttribute('open', '');
      await expect(page.getByTestId('primary-action-cta')).toHaveAttribute(
        'href',
        '/lessons/topic-1-1-lesson-1?exam=demo-f'
      );

      // Expand all to verify BOTH `Topic 1 of 2 · ` (Area 3) and `Topic 2 of 2 · ` (Area 1)
      await page.getByTestId('course-toggle-all-domains').click();
      await expect(page.getByTestId('course-topic-demof-topic-alpha')).toContainText(
        'Topic 1 of 2 · 1 lesson · 1 test'
      );
      await expect(page.getByTestId('course-topic-demof-topic-beta')).toContainText(
        'Topic 2 of 2 · 1 lesson · 1 test'
      );

      // =========================================================================
      // 7.2 Shared Lesson (topic-1-1-lesson-1?exam=demo-f):
      //     sentence, starter, and fact replacements applied;
      //     no AF guide sources; no `Exam objective N.N`
      // =========================================================================
      await page.getByTestId('primary-action-cta').click();
      await expect(page).toHaveURL(/\/lessons\/topic-1-1-lesson-1\?exam=demo-f$/, {
        timeout: 20_000,
      });
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4', {
        timeout: 20_000,
      });

      // Advance to Step 2 (`beat_2_stop_reason_branching`), where replacements live
      await page.waitForTimeout(550);
      await page.getByTestId('step-next-button').click();
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4', {
        timeout: 15_000,
      });

      // Sentence replacement + leave_out verified on Step 2 explanation
      const step2Explain = await page.getByTestId('step-explanation').innerText();
      expect(step2Explain).toContain(
        'Demo – Foundations covers tool_use, end_turn, and max_tokens as core stop_reason signals for lending-service loops.'
      );
      expect(step2Explain).not.toContain('The exam guide names two');
      expect(step2Explain).not.toContain('deterministic');

      // Zero AF guide sources in Step 2 sources strip
      const sourceSlugs = await page
        .getByTestId('lesson-source-link')
        .evaluateAll((els) => els.map((el) => el.getAttribute('data-doc-slug') ?? ''));
      const sourceLabels = await page
        .getByTestId('lesson-source-link')
        .evaluateAll((els) => els.map((el) => el.textContent ?? ''));
      expect(
        sourceSlugs.some((slug) => slug.includes('exam-guide/ccar-f')),
        `Expected no AF guide doc_slug, got ${JSON.stringify(sourceSlugs)}`
      ).toBe(false);
      expect(
        sourceLabels.some((label) => /ccar-f|architect/i.test(label)),
        `Expected no AF guide label, got ${JSON.stringify(sourceLabels)}`
      ).toBe(false);

      // Zero `Exam objective N.N` label on Shared Lesson
      const sharedLessonBodyText = await page.locator('main').innerText();
      expect(sharedLessonBodyText).not.toMatch(/Exam objective\s+\d+\.\d+/i);

      // Starter replacement AND fact replacement verified via Tutor pane (opening sheet on mobile)
      await openTutorIfMobile(page, isMobile);
      await expect(page.getByTestId('tutor-starters')).toBeVisible({ timeout: 10_000 });
      const starterTexts = await page
        .locator('[data-testid^="tutor-starter-"]')
        .evaluateAll((els) => els.map((el) => el.textContent?.trim() ?? ''));
      expect(starterTexts).toContain('How should the library lending loop handle max_tokens?');
      expect(starterTexts).not.toContain('What other stop_reason values exist?');

      // Click the replaced starter -> proves the Tutor prompt receives the replaced `nine_stop_reasons` fact!
      await page
        .locator('[data-testid^="tutor-starter-"]', {
          hasText: 'How should the library lending loop handle max_tokens?',
        })
        .click();
      await expect(page.getByTestId('message-user')).toHaveCount(1, { timeout: 15_000 });
      await expect(page.getByTestId('message-assistant').last()).toContainText(
        DEMOF_FACT_VERIFIED_MARKER,
        { timeout: 15_000 }
      );
      await closeTutorIfMobile(page, isMobile);

      // Complete Shared Lesson 1.1.1 quiz
      await completeLessonQuiz(page, L1_QUIZ_CORRECT);

      // =========================================================================
      // 7.3 demof-tt-1 (single-answer Topic Test in Topic 1 / Area 3)
      // =========================================================================
      await page.goto('/topics/demof-topic-alpha/tests/demof-tt-1');
      await page.getByTestId('start-assessment-button').click();
      await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      await expect(page.getByTestId('topic-test-runner')).toBeVisible({ timeout: 15_000 });

      // Single-answer radio inputs (zero multi-response checkboxes or "Choose N answers.")
      await expect(
        page.getByTestId('active-question-panel').locator('input[type="radio"]')
      ).toHaveCount(4);
      await expect(
        page.getByTestId('active-question-panel').locator('input[type="checkbox"]')
      ).toHaveCount(0);
      await expect(page.getByTestId('multi-response-instruction')).toHaveCount(0);

      for (let idx = 0; idx < DEMOF_TT1_CORRECT_OPTIONS.length; idx += 1) {
        if (idx > 0) {
          await page.getByTestId(`nav-item-${idx}`).click();
          await expect(page.getByTestId('question-counter')).toHaveText(
            `Question ${idx + 1} of ${DEMOF_TT1_CORRECT_OPTIONS.length}`
          );
        }
        const letter = await findOptionLetterByOptionId(page, DEMOF_TT1_CORRECT_OPTIONS[idx]);
        await page.getByTestId(`option-${letter}`).click();
        await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
      }

      await page.getByTestId('review-submit-button').click();
      await page.waitForTimeout(550);
      await page.getByTestId('confirm-submit-button').click();
      await expect(page).toHaveURL(/\/attempts\/att_[^/]+\/results$/, { timeout: 20_000 });
      await expect(page.getByTestId('results-accuracy-pct')).toHaveText('100%');

      // Verify cross-area study order advances from Area 3 (demof-d3) -> Area 1 (demof-d1 / demof-lesson-own)!
      await page.goto('/course?exam=demo-f');
      await expect(page.getByTestId('exam-domain-demof-d1')).toHaveAttribute('open', '');
      await expect(page.getByTestId('primary-action-cta')).toHaveAttribute(
        'href',
        '/lessons/demof-lesson-own'
      );

      // =========================================================================
      // 7.4 demo-f own Lesson (demof-lesson-own)
      // =========================================================================
      await page.getByTestId('primary-action-cta').click();
      await expect(page).toHaveURL(/\/lessons\/demof-lesson-own$/, { timeout: 20_000 });
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4', {
        timeout: 20_000,
      });
      await expect(page.getByTestId('step-explanation')).toContainText(
        'Cedarbrook Municipal Library'
      );
      await completeLessonQuiz(page, DEMOF_OWN_QUIZ_CORRECT);

      // =========================================================================
      // 7.5 demof-tt-multi (pick-2 checkboxes, "Choose 2 answers.", "1 of 2 selected",
      //     "0/1 answered", incomplete draft counted unanswered & graded wrong,
      //     exact 2-of-2 graded right, multi-letter results & Debrief)
      // =========================================================================

      // --- Run 1: Incomplete 1-of-2 draft -> counted unanswered & graded wrong ---
      await page.goto('/topics/demof-topic-beta/tests/demof-tt-multi');
      await page.getByTestId('start-assessment-button').click();
      await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      const multiPartialAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

      await expect(
        page.getByTestId('active-question-panel').locator('input[type="checkbox"]')
      ).toHaveCount(4);
      await expect(
        page.getByTestId('active-question-panel').locator('input[type="radio"]')
      ).toHaveCount(0);
      await expect(page.getByTestId('multi-response-instruction')).toHaveText('Choose 2 answers.');
      await expect(page.getByTestId('multi-response-selection-count')).toHaveText(
        '0 of 2 selected'
      );

      const multiRightLetter0 = await findOptionLetterByOptionId(
        page,
        DEMOF_MULTI_RIGHT_OPTIONS[0]
      );
      const multiRightLetter1 = await findOptionLetterByOptionId(
        page,
        DEMOF_MULTI_RIGHT_OPTIONS[1]
      );
      const multiCorrectSorted = [multiRightLetter0, multiRightLetter1].sort();

      // Tick only 1 of 2 options
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(`/api/attempts/${multiPartialAttemptId}/responses/0`) &&
            res.status() === 200
        ),
        page.getByTestId(`option-${multiRightLetter0}`).click(),
      ]);
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
      await expect(page.getByTestId('multi-response-selection-count')).toHaveText(
        '1 of 2 selected'
      );
      await expect(page.getByTestId('question-navigator')).toContainText('0/1 answered');
      await expect(page.getByTestId('nav-item-0')).toHaveAttribute('data-answered', 'false');

      // Review screen counts 1-of-2 draft as unanswered
      await page.getByTestId('review-submit-button').click();
      await expect(page.getByTestId('review-answered-count')).toHaveText('0');
      await expect(page.getByTestId('review-unanswered-count')).toHaveText('1');
      await expect(page.getByTestId('review-before-submit')).toContainText(
        'Unanswered (1 of 2 selected)'
      );

      // Submit incomplete 1-of-2 draft -> graded wrong (0%) with multi-letter correct answers
      await page.waitForTimeout(550);
      await page.getByTestId('confirm-submit-button').click();
      await expect(page).toHaveURL(new RegExp(`/attempts/${multiPartialAttemptId}/results$`), {
        timeout: 20_000,
      });
      await expect(page.getByTestId('results-accuracy-pct')).toHaveText('0%');
      await expect(page.getByTestId('results-item-0')).toHaveAttribute('data-result', 'unanswered');
      await expect(page.getByTestId('results-item-pick-summary-0')).toHaveText(
        `Your answers: Unanswered (graded incorrect) · Correct answers: ${multiCorrectSorted[0]} and ${multiCorrectSorted[1]}`
      );

      // Check incomplete multi-letter Debrief
      await page.getByTestId('ask-tutor-debrief-0').click();
      await expect(page).toHaveURL(
        new RegExp(`/attempts/${multiPartialAttemptId}/debrief\\?focusItem=0$`),
        { timeout: 20_000 }
      );
      await expect(page.getByTestId('debrief-focused-item-picks')).toContainText(
        'Your picks: (incomplete — graded incorrect)'
      );
      await expect(page.getByTestId('debrief-focused-item-picks')).toContainText(
        `${multiRightLetter0}.`
      );
      await expect(page.getByTestId('debrief-focused-item-picks')).toContainText('Correct:');
      await expect(page.getByTestId('debrief-focused-item-picks')).toContainText(
        `${multiCorrectSorted[0]}.`
      );
      await expect(page.getByTestId('debrief-focused-item-picks')).toContainText(
        `${multiCorrectSorted[1]}.`
      );

      // --- Run 2: Exact 2-of-2 right -> graded right (100%) with multi-letter Results & Debrief ---
      await page.goto('/topics/demof-topic-beta/tests/demof-tt-multi');
      await page.getByTestId('start-assessment-button').click();
      await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      const multiRightAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];

      const run2RightLetter0 = await findOptionLetterByOptionId(page, DEMOF_MULTI_RIGHT_OPTIONS[0]);
      const run2RightLetter1 = await findOptionLetterByOptionId(page, DEMOF_MULTI_RIGHT_OPTIONS[1]);
      const run2WrongLetter0 = await findOptionLetterByOptionId(page, DEMOF_MULTI_WRONG_OPTIONS[0]);
      const run2CorrectSorted = [run2RightLetter0, run2RightLetter1].sort();

      await page.getByTestId(`option-${run2RightLetter0}`).click();
      await expect(page.getByTestId('multi-response-selection-count')).toHaveText(
        '1 of 2 selected'
      );
      await expect(page.getByTestId('question-navigator')).toContainText('0/1 answered');

      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(`/api/attempts/${multiRightAttemptId}/responses/0`) &&
            res.status() === 200
        ),
        page.getByTestId(`option-${run2RightLetter1}`).click(),
      ]);
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });
      await expect(page.getByTestId('multi-response-selection-count')).toHaveText(
        '2 of 2 selected'
      );
      await expect(page.getByTestId('question-navigator')).toContainText('1/1 answered');
      await expect(page.getByTestId('nav-item-0')).toHaveAttribute('data-answered', 'true');

      // Cap enforcement: unchecked boxes disabled at 2-of-2, checked boxes remain enabled
      await expect(
        page.getByTestId(`option-${run2WrongLetter0}`).locator('input[type="checkbox"]')
      ).toBeDisabled();
      await expect(
        page.getByTestId(`option-${run2RightLetter0}`).locator('input[type="checkbox"]')
      ).toBeEnabled();

      await page.getByTestId('review-submit-button').click();
      await expect(page.getByTestId('review-answered-count')).toHaveText('1');
      await expect(page.getByTestId('review-unanswered-count')).toHaveText('0');
      await page.waitForTimeout(550);
      await page.getByTestId('confirm-submit-button').click();
      await expect(page).toHaveURL(new RegExp(`/attempts/${multiRightAttemptId}/results$`), {
        timeout: 20_000,
      });

      await expect(page.getByTestId('results-accuracy-pct')).toHaveText('100%');
      await expect(page.getByTestId('results-item-0')).toHaveAttribute('data-result', 'correct');
      await expect(page.getByTestId('results-item-pick-summary-0')).toHaveText(
        `Your answers: ${run2CorrectSorted[0]} and ${run2CorrectSorted[1]} · Correct answers: ${run2CorrectSorted[0]} and ${run2CorrectSorted[1]}`
      );
      // Correct Topic Test items start collapsed in TopicTestReviewItem; expand to inspect options & Debrief CTA
      const run2ItemDetails = page.getByTestId('results-item-0').locator('details').first();
      if (!(await run2ItemDetails.evaluate((el) => (el as HTMLDetailsElement).open))) {
        await run2ItemDetails.locator('summary').click();
      }
      await expect(page.getByTestId(`results-option-0-${run2CorrectSorted[0]}`)).toHaveAttribute(
        'data-is-selected',
        'true'
      );
      await expect(page.getByTestId(`results-option-0-${run2CorrectSorted[1]}`)).toHaveAttribute(
        'data-is-selected',
        'true'
      );

      // Multi-letter Debrief on exact 2-of-2 right
      await page.getByTestId('ask-tutor-debrief-0').click();
      await expect(page).toHaveURL(
        new RegExp(`/attempts/${multiRightAttemptId}/debrief\\?focusItem=0$`),
        { timeout: 20_000 }
      );
      await expect(page.getByTestId('debrief-focused-item-picks')).toContainText('Your picks:');
      await expect(page.getByTestId('debrief-focused-item-picks')).not.toContainText('incomplete');
      await expect(page.getByTestId('debrief-focused-item-picks')).toContainText(
        `${run2CorrectSorted[0]}.`
      );
      await expect(page.getByTestId('debrief-focused-item-picks')).toContainText(
        `${run2CorrectSorted[1]}.`
      );

      // =========================================================================
      // 7.6 demof-mock-1 (flat Mock Exam: zero Scenario UI including omitted mobile
      //     Scenario tabs on mobile-390, timer, review, results with "exam skill"
      //     + guide skill name + plain line) -> scenario-free Debrief
      // =========================================================================
      await page.goto('/mocks/demof-mock-1');
      await expect(page.getByTestId('mock-briefing-view')).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('h1')).toHaveText('Mock exam 1');
      await expect(page.getByTestId('mock-briefing-format')).toHaveText('8 questions');
      expect((await page.getByTestId('mock-briefing-hero').innerText()).toLowerCase()).not.toContain(
        'scenario'
      );

      await page.getByTestId('start-mock-button').click();
      await expect(page).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      const flatMockAttemptId = page.url().split('/attempts/')[1].split(/[/?#]/)[0];
      await expect(page.getByTestId('mock-exam-runner')).toBeVisible({ timeout: 15_000 });

      // Zero Scenario UI (including omitted mobile Scenario tabs on mobile-390!)
      await expect(page.getByTestId('mock-scenario-pane')).toHaveCount(0);
      await expect(page.getByTestId('mock-mobile-tabs')).toHaveCount(0);
      await expect(page.getByTestId('mock-mobile-tab-scenario')).toHaveCount(0);
      await expect(page.locator('[data-testid^="nav-scenario-group-"]')).toHaveCount(0);
      await expect(page.getByTestId('nav-flat-grid')).toBeVisible();
      await expect(page.locator('[data-testid^="nav-item-"]')).toHaveCount(8);
      expect(await page.getByTestId('mock-exam-runner').innerText()).not.toContain('Scenario');

      // Timer display + hide/show toggle
      await expect(page.getByTestId('mock-timer-display')).toBeVisible();
      await page.getByTestId('mock-timer-toggle').click();
      await expect(page.getByTestId('mock-timer-hidden-indicator')).toBeVisible();
      await page.getByTestId('mock-timer-toggle').click();
      await expect(page.getByTestId('mock-timer-display')).toBeVisible();

      // Answer Q1 correctly and Q2 wrongly so Results & Debrief show both strong & missed exam skills
      const mockQ1Letter = await findOptionLetterByOptionId(page, DEMOF_MOCK1_Q1_RIGHT);
      await page.getByTestId(`option-${mockQ1Letter}`).click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });

      await page.getByTestId('nav-item-1').click();
      await expect(page.getByTestId('question-counter')).toHaveText('Question 2 of 8');
      const mockQ2WrongLetter = await findOptionLetterByOptionId(page, DEMOF_MOCK1_Q2_WRONG);
      await page.getByTestId(`option-${mockQ2WrongLetter}`).click();
      await expect(page.getByTestId('save-status')).toHaveText('Saved', { timeout: 10_000 });

      // Review screen (flat, zero Scenario headings)
      await page.getByTestId('review-submit-button').click();
      await expect(page.getByTestId('review-before-submit')).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId('review-flat-grid')).toBeVisible();
      await expect(page.getByTestId('review-flat-grid').locator('h2')).toHaveCount(0);
      await expect(page.getByTestId('review-answered-count')).toHaveText('2');
      await expect(page.getByTestId('review-unanswered-count')).toHaveText('6');
      expect(await page.getByTestId('review-before-submit').innerText()).not.toContain('Scenario');

      // Submit -> flat Mock Exam Results with "exam skill", guide skill name + plain line, zero Scenario UI
      await page.waitForTimeout(550);
      await page.getByTestId('confirm-submit-button').click();
      await expect(page).toHaveURL(new RegExp(`/attempts/${flatMockAttemptId}/results$`), {
        timeout: 20_000,
      });
      await expect(page.getByTestId('mock-exam-results-view')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('results-scenario-filter')).toHaveCount(0);
      await expect(page.locator('[data-testid^="domain-breakdown-demof-d"]')).toHaveCount(8);

      const mockResultsText = await page.getByTestId('mock-exam-results-view').innerText();
      expect(mockResultsText).toContain('exam skill');
      expect(mockResultsText).not.toMatch(/exam objective/i);
      expect(mockResultsText).not.toMatch(/\bScenario\b/);

      // Expand Breakdown by exam skill -> verify guide skill name + plain line (learner_label)
      const skillBreakdown = page.getByTestId('results-breakdown');
      await expect(skillBreakdown).toContainText('Breakdown by exam skill');
      await skillBreakdown.locator('summary').click();

      const ts1Row = page.getByTestId('ts-breakdown-demof-ts-1');
      await expect(ts1Row).toBeVisible();
      await expect(ts1Row).toContainText(
        'Validate incoming book catalog records and ISBN metadata'
      );
      await expect(ts1Row).toContainText(
        'Building well-formed requests with system instructions and message blocks'
      );

      const ts2Row = page.getByTestId('ts-breakdown-demof-ts-2');
      await expect(ts2Row).toBeVisible();
      await expect(ts2Row).toContainText(
        'Verify patron library cards and branch borrowing tiers'
      );
      await expect(ts2Row).toContainText(
        'Keeping instructions separate from user-supplied text'
      );

      // =========================================================================
      // 7.7 Scenario-free Debrief on flat Mock Exam
      // =========================================================================
      await page.getByTestId('results-open-debrief-cta').click();
      await expect(page).toHaveURL(new RegExp(`/attempts/${flatMockAttemptId}/debrief$`), {
        timeout: 20_000,
      });
      await expect(page.getByTestId('debrief-workspace')).toBeVisible({ timeout: 15_000 });

      // On mobile-390, switch to Stage tab to inspect the server-built DebriefSummary & MockTriagePanel
      if (isMobile) {
        await page.getByTestId('mobile-tab-stage').click();
      }
      await expect(page.getByTestId('debrief-summary-widget')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('debrief-mock-triage-panel')).toBeVisible();
      await expect(page.locator('[data-testid^="debrief-scenario-"]')).toHaveCount(0);
      await expect(page.locator('[data-testid^="debrief-domain-breakdown-demof-d"]')).toHaveCount(
        8
      );

      const debriefStageText = await page.getByTestId('debrief-summary-widget').innerText();
      expect(debriefStageText).toContain('exam skill');
      expect(debriefStageText).not.toMatch(/exam objective/i);
      expect(debriefStageText).not.toMatch(/\bScenario\b/);

      // Focus a missed question from the top gap cluster -> verify scenario-free FocusedQuestion & Tutor turn
      await page.locator('[data-testid^="debrief-cluster-item-"]').first().click();
      if (isMobile) {
        const tutorTab = page.getByTestId('mobile-tab-tutor');
        if ((await tutorTab.getAttribute('aria-selected')) !== 'true') {
          await tutorTab.click();
        }
      }
      await expect(page.getByTestId('debrief-focused-item-card')).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId('debrief-focused-scenario-context')).toHaveCount(0);
      expect(await page.getByTestId('debrief-focused-item-card').innerText()).not.toMatch(
        /\bScenario\b|Exam objective/i
      );

      // Send a Tutor message in scenario-free Debrief to prove full end-to-end offline Tutor flow
      await page.getByTestId('tutor-send-button').click();
      await expect(page.getByTestId('message-user')).toHaveCount(1, { timeout: 15_000 });
      await expect(page.getByTestId('message-assistant').last()).toContainText('stop_reason', {
        timeout: 15_000,
      });
    } finally {
      await configureOfflineTutorAdapter(page, { reset: true }).catch(() => {});
      verifyOffline();
    }
  });
});
