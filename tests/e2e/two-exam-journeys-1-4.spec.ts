import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Pool } from 'pg';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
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
  'postgresql://introspect:introspect@127.0.0.1:5439/introspect_test_s2_e2e_d';

const CCARF_NAMESPACE = 'ns-e2e-228-j14-ccarf-v1';
const DEMOF_NAMESPACE = 'ns-e2e-228-j14-demof-v1';

const DAY_1_ISO = '2026-06-15T14:00:00.000Z';
const DAY_2_ISO = '2026-06-16T14:00:00.000Z';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const SINGLE_COURSE_ROOT_TITLE = 'Introclaude · Claude Certified Architect exam prep';
const SINGLE_COURSE_ROOT_DESCRIPTION =
  'Lessons, labs and a tutor for the Claude Certified Architect – Foundations exam.';
const SINGLE_COURSE_SHARE_IMAGE_ALT =
  'Introclaude: practice for the Claude Certified Architect exam';

const MULTI_EXAM_ROOT_TITLE = 'Introclaude · Claude certification exam prep';
const MULTI_EXAM_ROOT_DESCRIPTION =
  'Lessons, labs and a tutor for Claude certification exams.';
const MULTI_EXAM_SHARE_IMAGE_ALT =
  'Introclaude: practice for your Claude certification exam';

const CCAR_F_ABOUT_DESCRIPTION =
  'Format, passing score, domain weights, all 30 exam objectives, eligibility, fees, and booking details for the Claude Certified Architect – Foundations exam.';
const DEMO_F_ABOUT_DESCRIPTION =
  'Format, passing score, area weights, all 8 exam skills, eligibility, fees, and booking details for the Claude Certified Demo – Foundations exam.';

const L1_QUIZ_CORRECT = ['opt_v3p9k6w4', 'opt_j4v7b6q3', 'opt_w9f3k7m2'] as const;
const L2_QUIZ_CORRECT = ['opt_b7k3m9p4', 'opt_m2f6r4x9', 'opt_q4b8h6w3'] as const;
const DEMOF_OWN_QUIZ_CORRECT = ['opt_df1n4r8w', 'opt_df2t3x7n', 'opt_df3m7k4v'] as const;

const AF_DIFF_ID = 'e2e_j14_af_diff_stop_reasons';
const DEMOF_WORD_ID = 'demof-word-lending-card';
const DEMOF_DIFF_ID = 'demof-diff-catalog-intake';

interface SeededReleases {
  ccarfDir: string;
  demofDir: string;
  ccarfReleaseId: string;
  demofReleaseId: string;
  demofPublished: boolean;
}

let seededReleases: SeededReleases | null = null;
let capturedSingleCourseOgSha256: string | null = null;

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function readPngDimensions(buf: Buffer): { width: number; height: number } {
  expect(buf.length, 'PNG must be at least 24 bytes').toBeGreaterThanOrEqual(24);
  expect(buf.subarray(0, 8).equals(PNG_SIGNATURE), 'Valid PNG signature').toBe(true);
  expect(buf.subarray(12, 16).toString('ascii'), 'PNG IHDR chunk').toBe('IHDR');
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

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
      id: `chk_j14_${examCode}_agent_loop`,
      docSlug: 'agent-sdk/agent-loop',
      sectionKey: 'agent-sdk/agent-loop#turns-and-messages',
      headingPath: 'Agent SDK > Agent Loop > Turns and Messages',
      text: 'The agentic loop resends conversation messages each turn, runs requested tools in the harness, and returns matching tool_result blocks until stop_reason equals end_turn.',
    },
    {
      id: `chk_j14_${examCode}_stop_reasons`,
      docSlug: 'platform/handling-stop-reasons',
      sectionKey: 'platform/handling-stop-reasons#quick-reference',
      headingPath: 'Messages API > Handling Stop Reasons > Quick Reference',
      text: 'Inspect response.stop_reason programmatically: tool_use requests tools, end_turn finishes normally, and max_tokens means the reply was cut off.',
    },
    {
      id: `chk_j14_${examCode}_handle_tools`,
      docSlug: 'platform/handle-tool-calls',
      sectionKey: 'platform/handle-tool-calls#handling-errors-with-iserror',
      headingPath: 'Tool Use > Handle Tool Calls > Errors',
      text: 'Return a matching tool_result block for every tool_use_id in the next user message, setting is_error: true when tool execution fails.',
    },
    {
      id: `chk_j14_${examCode}_how_tool_use`,
      docSlug: 'platform/how-tool-use-works',
      sectionKey: 'platform/how-tool-use-works#user-defined-tools-client-executed',
      headingPath: 'Tool Use > How Tool Use Works > Client-Executed Tools',
      text: 'User-defined tools execute inside your application harness, never on Anthropic servers.',
    },
    ...(examCode === 'demo-f'
      ? [
          {
            id: 'chk_j14_demof_guide',
            docSlug: 'exam-guide/demo-f-v1.0',
            sectionKey: 'exam-guide/demo-f-v1.0#page-1-overview',
            headingPath: 'Demo Foundations Guide > Core Requests & Tool Loops',
            text: 'Claude Certified Demo – Foundations covers Messages API requests, tool schemas, structured tool errors, and stop_reason handling.',
            pdfPage: 1,
          },
        ]
      : [
          {
            id: 'chk_j14_ccarf_guide',
            docSlug: 'exam-guide/ccar-f-v1.2',
            sectionKey: 'exam-guide/ccar-f-v1.2#page-5-task-statement-11-design-and-implement-a',
            headingPath: 'Exam Guide v1.2 > Task Statement 1.1',
            text: 'Task Statement 1.1 covers designing agentic loops that branch deterministically on stop_reason.',
            pdfPage: 5,
          },
          {
            id: 'chk_j14_ccarf_overview',
            docSlug: 'agent-sdk/overview',
            sectionKey: 'agent-sdk/overview#core-concepts',
            headingPath: 'Agent SDK > Overview',
            text: 'The Claude Agent SDK automates the harness loop around Claude API tool use and message history.',
          },
          {
            id: 'chk_j14_ccarf_effective',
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
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-228-j14-ccarf-'));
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
      'Architect Foundations subset fixture with real shared Lesson 1.1.1, Lesson 1.1.2, Topic Test, Mock Exam, Exam Words, and Guide Differences.',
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
        item_id: 'item_j14_af_tt_01',
        content_version: 1,
        slot_id: 'slot_j14_af_tt_01',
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
            option_id: 'opt_j14_af1_ok',
            text_markdown:
              'Stop normally on stop_reason end_turn while keeping a generous safety round limit.',
            distractor_flaw_type: null,
          },
          {
            option_id: 'opt_j14_af1_d1',
            text_markdown:
              'Hardcode a two-round exit cap and return partial warehouse totals as complete.',
            distractor_flaw_type: 'context_sla_or_isolation_mismatch',
          },
          {
            option_id: 'opt_j14_af1_d2',
            text_markdown:
              'Remove round limits completely and rely on prompt prose to prevent loops.',
            distractor_flaw_type: 'probabilistic_vs_deterministic',
          },
          {
            option_id: 'opt_j14_af1_d3',
            text_markdown:
              'Parse assistant text for the word DONE instead of inspecting stop_reason.',
            distractor_flaw_type: 'probabilistic_vs_deterministic',
          },
        ],
        answer_key: {
          correct_option_id: 'opt_j14_af1_ok',
          per_option_rationales: {
            opt_j14_af1_ok: 'Finish on end_turn and keep a generous safety round cap.',
            opt_j14_af1_d1: 'A low cap cuts off valid multi-round work.',
            opt_j14_af1_d2: 'Prompt wording cannot halt runaway tool loops.',
            opt_j14_af1_d3: 'Text parsing is brittle compared with stop_reason.',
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
        item_id: 'item_j14_af_tt_02',
        content_version: 1,
        slot_id: 'slot_j14_af_tt_02',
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
            option_id: 'opt_j14_af2_d1',
            text_markdown:
              'Fabricate a final success summary pretending all lookups finished.',
            distractor_flaw_type: 'broken_error_or_escalation_handling',
          },
          {
            option_id: 'opt_j14_af2_ok',
            text_markdown:
              'Stop the loop and surface an explicit unfinished-work notice to the caller.',
            distractor_flaw_type: null,
          },
          {
            option_id: 'opt_j14_af2_d2',
            text_markdown: 'Reset the round counter to zero and restart the same prompt silently.',
            distractor_flaw_type: 'broken_error_or_escalation_handling',
          },
          {
            option_id: 'opt_j14_af2_d3',
            text_markdown:
              'Drop earlier assistant tool_use blocks and keep sending new tool_result blocks.',
            distractor_flaw_type: 'wrong_scope_or_precedence',
          },
        ],
        answer_key: {
          correct_option_id: 'opt_j14_af2_ok',
          per_option_rationales: {
            opt_j14_af2_d1: 'Never claim incomplete work succeeded.',
            opt_j14_af2_ok:
              'Stopping cleanly with an explicit unfinished notice prevents runaway loops safely.',
            opt_j14_af2_d2: 'Resetting the counter defeats the safety cap.',
            opt_j14_af2_d3: 'Dropping tool_use blocks breaks tool_result pairing.',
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
      {
        item_id: 'item_j14_af_tt_03',
        content_version: 1,
        slot_id: 'slot_j14_af_tt_03',
        primary_task_statement_id: '1.1',
        secondary_task_statement_ids: [],
        difficulty: 'applied',
        stem_markdown:
          'When Claude requests parallel warehouse lookups in round 1, how many minimum model rounds does the loop need before producing a final end_turn report?',
        source_refs: [
          {
            ref_type: 'doc_slug',
            ref_value: 'platform/how-tool-use-works',
            scope_constraint: 'standard',
          },
        ],
        teaching_steps: [
          { lesson_id: 'topic-1-1-lesson-1', beat_id: 'beat_4_termination_antipatterns' },
        ],
        status: 'active',
        options: [
          {
            option_id: 'opt_j14_af3_d1',
            text_markdown: 'One round because parallel calls complete before the first reply ends.',
            distractor_flaw_type: 'invented_or_misnamed_mechanic',
          },
          {
            option_id: 'opt_j14_af3_d2',
            text_markdown: 'Zero rounds because the API executes user tools server-side.',
            distractor_flaw_type: 'invented_or_misnamed_mechanic',
          },
          {
            option_id: 'opt_j14_af3_ok',
            text_markdown:
              'At least two rounds so Claude can read the tool results and write the final answer.',
            distractor_flaw_type: null,
          },
          {
            option_id: 'opt_j14_af3_d3',
            text_markdown:
              'Exactly nine rounds because each tool result requires its own separate user turn.',
            distractor_flaw_type: 'over_engineering',
          },
        ],
        answer_key: {
          correct_option_id: 'opt_j14_af3_ok',
          per_option_rationales: {
            opt_j14_af3_d1: 'Round 1 only requests tools; round 2 reads results.',
            opt_j14_af3_d2: 'Client tools execute in your harness.',
            opt_j14_af3_ok:
              'Even parallel tool requests require a follow-up round for Claude to read results and emit end_turn.',
            opt_j14_af3_d3: 'All tool_result blocks return together in one user message.',
          },
          explanation_summary:
            'Parallel tool calls still require at least two rounds: request tools, then return results for final synthesis.',
          grading_source_refs: [
            {
              ref_type: 'doc_slug',
              ref_value: 'platform/how-tool-use-works',
              scope_constraint: 'standard',
            },
          ],
        },
      },
      {
        item_id: 'item_j14_af_tt_04',
        content_version: 1,
        slot_id: 'slot_j14_af_tt_04',
        primary_task_statement_id: '1.1',
        secondary_task_statement_ids: [],
        difficulty: 'architectural',
        stem_markdown:
          'A loop receives stop_reason max_tokens with a half-formed JSON tool_use input. What should the harness do before retrying with a larger max_tokens limit?',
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
            option_id: 'opt_j14_af4_d1',
            text_markdown:
              'Append the truncated assistant reply to messages and ask Claude to continue the JSON.',
            distractor_flaw_type: 'wrong_scope_or_precedence',
          },
          {
            option_id: 'opt_j14_af4_d2',
            text_markdown:
              'Execute the tool with partial arguments and patch missing fields afterward.',
            distractor_flaw_type: 'broken_error_or_escalation_handling',
          },
          {
            option_id: 'opt_j14_af4_d3',
            text_markdown:
              'Show the truncated tool JSON directly to the end user as the final answer.',
            distractor_flaw_type: 'broken_error_or_escalation_handling',
          },
          {
            option_id: 'opt_j14_af4_ok',
            text_markdown:
              'Discard the cut-off assistant reply without running the tool and resend the prior messages with higher max_tokens.',
            distractor_flaw_type: null,
          },
        ],
        answer_key: {
          correct_option_id: 'opt_j14_af4_ok',
          per_option_rationales: {
            opt_j14_af4_d1: 'Keeping an unanswered tool_use block breaks API message pairing.',
            opt_j14_af4_d2: 'Never execute a cut-off tool request.',
            opt_j14_af4_d3: 'Truncated output must not be presented as final.',
            opt_j14_af4_ok:
              'Discard the cut-off reply and resend prior messages unchanged with a higher max_tokens cap.',
          },
          explanation_summary:
            'Discard cut-off max_tokens tool replies and resend prior messages with a higher cap.',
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
    path.join(dir, 'topic-tests/tt-1-1-end.yaml'),
    stringifyYaml(topicTest),
    'utf8'
  );

  const scenarioDoc = {
    scenario_id: 'sc-j14-af-1',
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
        item_id: 'item_j14_af_mk_01',
        content_version: 1,
        slot_id: 'slot_j14_af_mk_01',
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
            option_id: 'opt_j14_am1_ok',
            text_markdown:
              'Inspect response.stop_reason for tool_use versus end_turn before deciding the next loop step.',
            distractor_flaw_type: null,
          },
          {
            option_id: 'opt_j14_am1_d1',
            text_markdown: 'Scan the assistant reply text for the word DISPATCHED.',
            distractor_flaw_type: 'probabilistic_vs_deterministic',
          },
          {
            option_id: 'opt_j14_am1_d2',
            text_markdown: 'Check the length of the assistant text block in characters.',
            distractor_flaw_type: 'invented_or_misnamed_mechanic',
          },
          {
            option_id: 'opt_j14_am1_d3',
            text_markdown: 'Always run exactly three tool calls regardless of model output.',
            distractor_flaw_type: 'context_sla_or_isolation_mismatch',
          },
        ],
        answer_key: {
          correct_option_id: 'opt_j14_am1_ok',
          per_option_rationales: {
            opt_j14_am1_ok: 'Branch directly on response.stop_reason.',
            opt_j14_am1_d1: 'Prose markers are unreliable.',
            opt_j14_am1_d2: 'Text length does not indicate tool requests.',
            opt_j14_am1_d3: 'Fixed iteration counts ignore model decisions.',
          },
          explanation_summary:
            'Always drive loop continuation from response.stop_reason.',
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

  const examWords = {
    course_id: 'ccar-f-v1.2',
    exam_guide_version: '1.2',
    verified_date: '2026-06-15',
    entries: [
      {
        id: 'e2e-j14-af-word-loop',
        word: 'Agentic loop',
        plain_sentence:
          'The repeat cycle where your harness sends messages, runs requested tools, and returns results until the model stops.',
        lesson_id: 'topic-1-1-lesson-1',
        lesson_title: 'How an agent knows when to stop',
        beat_id: 'beat_1_loop_structure',
        step_number: 1,
        doc_url: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
      },
      {
        id: 'e2e-j14-af-word-tool-result',
        word: 'tool_result',
        plain_sentence:
          'A user-turn content block carrying the outcome of a requested tool call matched by tool_use_id.',
        lesson_id: 'topic-1-1-lesson-2',
        lesson_title: 'Run the loop yourself',
        beat_id: 'beat_1_dispatch_tool_use',
        step_number: 1,
        doc_url: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls',
      },
    ],
  };
  await fs.writeFile(path.join(dir, 'exam-words.yaml'), stringifyYaml(examWords), 'utf8');

  const guideDifferences = {
    schema_version: 1,
    checked_date: '2026-06-15',
    exam_guide_version: 'v1.2',
    page_title: "Where the exam guide and today's docs differ",
    intro: 'Verified differences for Architect Foundations.',
    differences: [
      {
        id: AF_DIFF_ID,
        domain_id: 'd1',
        exam_objective: '1.1',
        situation: 'Checking stop_reason to decide whether an agent loop continues',
        exam_guide_says: 'Continue on tool_use and stop on end_turn.',
        today_says:
          "Today's docs list nine stop_reason values including max_tokens, pause_turn, and refusal.",
        lesson_id: 'topic-1-1-lesson-1',
        lesson_title: 'How an agent knows when to stop',
        beat_id: 'beat_2_stop_reason_branching',
        step_number: 2,
        doc_title: 'Handling stop reasons',
        doc_url: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
        doc_slug: 'platform/handling-stop-reasons',
        checked_date: '2026-06-15',
      },
    ],
  };
  await fs.writeFile(
    path.join(dir, 'guide-differences.yaml'),
    stringifyYaml(guideDifferences),
    'utf8'
  );

  await fs.writeFile(
    path.join(dir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals: [] }),
    'utf8'
  );

  const manifest = {
    schema_version: 1,
    version_label: 'ccar-f-e2e-228-j14-v1',
    pinecone_namespace: CCARF_NAMESPACE,
    corpus_version: '2026-12-30',
    syllabus: 'syllabus.yaml',
    lessons: ['lessons/topic-1-1-lesson-1.yaml', 'lessons/topic-1-1-lesson-2.yaml'],
    widget_assets: assetFiles.map((f) => `assets/${f}`),
    topic_tests: ['topic-tests/tt-1-1-end.yaml'],
    mock_exams: ['mock-exams/mock-1/manifest.yaml'],
    exam_words: 'exam-words.yaml',
    guide_differences: 'guide-differences.yaml',
    approvals: 'approvals.yaml',
  };
  await fs.writeFile(path.join(dir, 'release-manifest.yaml'), stringifyYaml(manifest), 'utf8');

  const initialLoaded = await loadContentRelease({ dir, requireApprovals: false });
  const approvals = [
    ...initialLoaded.lessons.map((l) => ({
      target_type: 'lesson' as const,
      target_id: l.lesson.lesson_id,
      content_sha256: l.contentSha256,
      approved_by: 'e2e-228-j14-reviewer@introspect.test',
      approved_at: '2026-12-30T00:00:00Z',
      adjudications: [],
    })),
    ...Array.from(initialLoaded.itemHashes.entries()).map(([itemId, hash]) => ({
      target_type: 'item' as const,
      target_id: itemId,
      content_sha256: hash,
      approved_by: 'e2e-228-j14-reviewer@introspect.test',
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
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-e2e-228-j14-demof-'));
  await fs.cp(DEMO_F_FIXTURE_DIR, dir, { recursive: true });

  const examWords = {
    course_id: 'demo-f-v1.0',
    exam_guide_version: '1.0',
    verified_date: '2026-06-15',
    entries: [
      {
        id: DEMOF_WORD_ID,
        word: 'Patron card gate',
        plain_sentence:
          'Server-side verification confirming a library card is active before authorizing checkout.',
        lesson_id: 'demof-lesson-own',
        lesson_title: 'Running the library lending desk',
        beat_id: 'beat_1_catalog_intake',
        step_number: 1,
        doc_url: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/how-tool-use-works',
      },
    ],
  };
  await fs.writeFile(path.join(dir, 'exam-words.yaml'), stringifyYaml(examWords), 'utf8');

  const guideDifferences = {
    schema_version: 1,
    checked_date: '2026-06-15',
    exam_guide_version: 'v1.0',
    page_title: "Where the exam guide and today's docs differ",
    intro: 'Verified differences for Demo – Foundations.',
    differences: [
      {
        id: DEMOF_DIFF_ID,
        domain_id: 'demof-d1',
        exam_objective: 'demof-ts-1',
        situation: 'Returning structured error flags when checkout quotas reject a book loan',
        exam_guide_says: 'Return is_error: true inside tool_result with a concise quota reason.',
        today_says:
          'Every emitted tool_use block still requires a matching tool_result block in the next user turn.',
        lesson_id: 'demof-lesson-own',
        lesson_title: 'Running the library lending desk',
        beat_id: 'beat_2_loan_rules',
        step_number: 2,
        doc_title: 'Handle tool calls',
        doc_url: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls',
        doc_slug: 'platform/handle-tool-calls',
        checked_date: '2026-06-15',
      },
    ],
  };
  await fs.writeFile(
    path.join(dir, 'guide-differences.yaml'),
    stringifyYaml(guideDifferences),
    'utf8'
  );

  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as Record<string, unknown>;
  manifest.pinecone_namespace = DEMOF_NAMESPACE;
  manifest.exam_words = 'exam-words.yaml';
  manifest.guide_differences = 'guide-differences.yaml';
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

    const ccarfReleaseId = `rel-e2e-228-j14-ccarf-${loadedCcarF.manifestHash.slice(0, 10)}`;
    const demofReleaseId = `rel-e2e-228-j14-demof-${loadedDemoF.manifestHash.slice(0, 10)}`;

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
      actor: 'e2e-228-j14',
    });
    await activateRelease({
      exam: 'ccar-f',
      releaseId: ccarfReleaseId,
      namespace: CCARF_NAMESPACE,
      databaseUrl: TEST_DB_URL,
      releaseProfile: 'fixture_slice',
      pineconeAdapter: ccarfPinecone,
      enforceLatencyGate: false,
      actor: 'e2e-228-j14',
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
        actor: 'e2e-228-j14',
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
        await pool.query(
          `UPDATE active_release SET live_since = NULL WHERE singleton_id = 90`
        );
      }
      await activateRelease({
        exam: 'demo-f',
        releaseId: releases.demofReleaseId,
        namespace: DEMOF_NAMESPACE,
        databaseUrl: TEST_DB_URL,
        releaseProfile: 'fixture_slice',
        pineconeAdapter: demofPinecone,
        enforceLatencyGate: false,
        actor: 'e2e-228-j14',
      });
    }

    if (mode === 'hidden') {
      await pool.query(
        `UPDATE active_release
            SET live_since = NULL,
                live_changed_by = 'e2e-228-j14',
                live_reason = 'Journey 1 hidden demo-f check'
          WHERE singleton_id = 90`
      );
    } else {
      await pool.query(
        `UPDATE active_release
            SET live_since = COALESCE(live_since, now()),
                live_changed_by = 'e2e-228-j14',
                live_reason = 'Journeys 2-4 live demo-f'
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

async function configureOfflineTutorAdapter(
  page: Page,
  options?: { fixedNowIso?: string | null; reset?: boolean }
): Promise<void> {
  const origin = getTestOrigin(page);
  const res = await page.request.post('/api/tutor/test-adapter', {
    headers: { 'content-type': 'application/json', origin },
    data: {
      reset: options?.reset ?? true,
      namespace: CCARF_NAMESPACE,
      chunks: [
        {
          id: 'e2e-j14-stop-reasons',
          chunkText:
            'Inspect response.stop_reason: tool_use runs tools, end_turn finishes, and max_tokens means the reply was cut off.',
          headingPath: 'Messages API > Handling stop reasons',
          sectionKey: 'platform/handling-stop-reasons#quick-reference',
          docSlug: 'platform/handling-stop-reasons',
          docTitle: 'Handling stop reasons',
          citationUrl:
            'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons#quick-reference',
          docVersion: '2026-12-30',
        },
        {
          id: 'e2e-j14-agent-loop',
          chunkText:
            'The agentic loop sends messages and tool schemas to Claude until stop_reason equals end_turn.',
          headingPath: 'Agent SDK > The Agent Loop',
          sectionKey: 'agent-sdk/agent-loop#turns-and-messages',
          docSlug: 'agent-sdk/agent-loop',
          docTitle: 'Agent loop',
          citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#turns-and-messages',
          docVersion: '2026-12-30',
        },
      ],
      fixedNowIso: options?.fixedNowIso ?? null,
      deterministicShuffle: true,
      replies: [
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
  const result = await page.evaluate(async (payload) => {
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
  }, {
    workosUserId: input.workosUserId,
    email: input.email ?? `${input.workosUserId}@example.com`,
    ...(input.returnTo !== undefined ? { returnTo: input.returnTo } : {}),
  });
  expect(result.status, 'POST /auth/test-session should succeed').toBe(200);
  return result.body;
}

async function getLearnerChosenExamId(learnerId: string): Promise<string | null> {
  const pool = new Pool({ connectionString: TEST_DB_URL });
  try {
    const res = await pool.query<{ chosen_exam_id: string | null }>(
      `SELECT chosen_exam_id FROM learners WHERE id = $1`,
      [learnerId]
    );
    return res.rows[0]?.chosen_exam_id ?? null;
  } finally {
    await pool.end();
  }
}

async function setLearnerCanOpenHiddenCourses(
  learnerId: string,
  enabled: boolean
): Promise<void> {
  const pool = new Pool({ connectionString: TEST_DB_URL });
  try {
    await pool.query(
      `UPDATE learners SET can_open_hidden_courses = $2 WHERE id = $1`,
      [learnerId, enabled]
    );
  } finally {
    await pool.end();
  }
}

async function readHeadMetadata(page: Page) {
  return page.evaluate(() => {
    const meta = (selector: string) =>
      document.querySelector<HTMLMetaElement>(selector)?.getAttribute('content') ?? null;
    return {
      title: document.title,
      description: meta('meta[name="description"]'),
      ogTitle: meta('meta[property="og:title"]'),
      ogDescription: meta('meta[property="og:description"]'),
      ogImage: meta('meta[property="og:image"]'),
      ogImageAlt: meta('meta[property="og:image:alt"]'),
      twitterCard: meta('meta[name="twitter:card"]'),
      twitterImage: meta('meta[name="twitter:image"]'),
      twitterImageAlt: meta('meta[name="twitter:image:alt"]'),
    };
  });
}

async function assertSingleCourseRootMetadata(page: Page, contextLabel: string): Promise<void> {
  const meta = await readHeadMetadata(page);
  expect(meta.title, `${contextLabel} title`).toBe(SINGLE_COURSE_ROOT_TITLE);
  expect(meta.description, `${contextLabel} description`).toBe(SINGLE_COURSE_ROOT_DESCRIPTION);
  expect(meta.ogTitle, `${contextLabel} og:title`).toBe(SINGLE_COURSE_ROOT_TITLE);
  expect(meta.ogDescription, `${contextLabel} og:description`).toBe(SINGLE_COURSE_ROOT_DESCRIPTION);
  expect(meta.ogImage, `${contextLabel} og:image`).toContain('/opengraph-image');
  expect(meta.ogImageAlt, `${contextLabel} og:image:alt`).toBe(SINGLE_COURSE_SHARE_IMAGE_ALT);
  expect(meta.twitterCard, `${contextLabel} twitter:card`).toBe('summary_large_image');
  expect(meta.twitterImage, `${contextLabel} twitter:image`).toContain('/opengraph-image');
  expect(meta.twitterImageAlt, `${contextLabel} twitter:image:alt`).toBe(
    SINGLE_COURSE_SHARE_IMAGE_ALT
  );
}

async function assertMultiExamRootMetadata(page: Page, contextLabel: string): Promise<void> {
  const meta = await readHeadMetadata(page);
  expect(meta.title, `${contextLabel} title`).toBe(MULTI_EXAM_ROOT_TITLE);
  expect(meta.description, `${contextLabel} description`).toBe(MULTI_EXAM_ROOT_DESCRIPTION);
  expect(meta.ogTitle, `${contextLabel} og:title`).toBe(MULTI_EXAM_ROOT_TITLE);
  expect(meta.ogDescription, `${contextLabel} og:description`).toBe(MULTI_EXAM_ROOT_DESCRIPTION);
  expect(meta.ogImage, `${contextLabel} og:image`).toContain('/opengraph-image');
  expect(meta.ogImageAlt, `${contextLabel} og:image:alt`).toBe(MULTI_EXAM_SHARE_IMAGE_ALT);
  expect(meta.twitterCard, `${contextLabel} twitter:card`).toBe('summary_large_image');
  expect(meta.twitterImage, `${contextLabel} twitter:image`).toContain('/opengraph-image');
  expect(meta.twitterImageAlt, `${contextLabel} twitter:image:alt`).toBe(
    MULTI_EXAM_SHARE_IMAGE_ALT
  );
}

async function fetchOpenGraphPng(
  request: APIRequestContext
): Promise<{ bytes: Buffer; sha256: string; width: number; height: number }> {
  const res = await request.get('/opengraph-image');
  expect(res.status(), 'GET /opengraph-image status').toBe(200);
  expect(res.headers()['content-type'] ?? '').toContain('image/png');
  const bytes = await res.body();
  const { width, height } = readPngDimensions(bytes);
  expect(width, 'OG PNG width').toBe(1200);
  expect(height, 'OG PNG height').toBe(630);
  return { bytes, sha256: sha256Hex(bytes), width, height };
}

async function assertNoExamQueryLinks(page: Page, pageLabel: string): Promise<void> {
  const examLinks = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]'))
      .map((a) => a.getAttribute('href') ?? '')
      .filter((href) => href.startsWith('/') && /[?&]exam=/.test(href))
  );
  expect(examLinks, `${pageLabel} should omit ?exam= on all links`).toEqual([]);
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

async function clickAccountExamRow(
  page: Page,
  shortName: string,
  expectedExamCode: 'ccar-f' | 'demo-f',
  options?: { expectAlreadyCurrent?: boolean }
): Promise<void> {
  const menu = await openAccountMenu(page);
  const btn = menu
    .getByRole('group', { name: 'Your exam' })
    .getByRole('button', { name: shortName });
  if (options?.expectAlreadyCurrent) {
    await expect(btn).toHaveAttribute('aria-current', 'true');
  }
  await Promise.all([
    page.waitForResponse(
      (res) =>
        res.url().includes('/api/exam-choice') &&
        res.request().method() === 'POST' &&
        res.status() === 200
    ),
    page.waitForEvent('load', { timeout: 20_000 }),
    btn.click(),
  ]);
  await expect(page).toHaveURL(new RegExp(`/course\\?exam=${expectedExamCode}$`), {
    timeout: 15_000,
  });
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

test.describe('Issue #228 Part 1 — Two-Exam E2E Journeys 1–4 (ccar-f + demo-f)', () => {
  test.beforeAll(async () => {
    await ensureSeededReleases();
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await pool.query(`DELETE FROM active_release WHERE singleton_id = 90`);
      await pool.query(`DELETE FROM guest_ip_creations`);
    } finally {
      await pool.end();
    }
  });

  test.afterAll(async () => {
    const pool = new Pool({ connectionString: TEST_DB_URL });
    try {
      await pool.query(`DELETE FROM active_release WHERE singleton_id = 90`);
      await pool.query(
        `DELETE FROM learners
          WHERE is_guest = TRUE
             OR workos_user_id LIKE 'wos_e2e_228_j14_%'`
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

  test('Journey 1 — Single-course parity (AF live alone, AND with demo-f published hidden)', async ({
    page,
    context,
  }, testInfo) => {
    test.setTimeout(120_000);
    const isMobile = testInfo.project.name.includes('mobile');
    const verifyOffline = attachOfflineNetworkGuard(page);

    try {
      await configureOfflineTutorAdapter(page, { reset: true });
      const verifySingleCourseExperience = async (
        phaseLabel: string,
        ordinaryUid: string
      ): Promise<string> => {
        // 1. Visitor checks on /, /course/overview, /sitemap.xml, /opengraph-image
        await context.clearCookies();
        await page.goto('/');
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(
          'Get ready for the Claude Certified Architect exam'
        );
        await expect(page.locator('#domains-heading')).toHaveText("What you'll learn");
        await expect(page.locator('[data-testid^="home-exam-link-"]')).toHaveCount(0);
        await assertSingleCourseRootMetadata(page, `${phaseLabel} visitor /`);
        await assertNoExamQueryLinks(page, `${phaseLabel} visitor /`);

        await page.goto('/course/overview');
        const overviewMeta = await readHeadMetadata(page);
        expect(overviewMeta.title, `${phaseLabel} visitor overview title`).toBe(
          'About the exam · Introclaude'
        );
        expect(overviewMeta.description, `${phaseLabel} visitor overview description`).toBe(
          CCAR_F_ABOUT_DESCRIPTION
        );
        await expect(page.locator('.btn-primary')).toHaveText('Try the first lesson');
        await expect(page.locator('.btn-primary')).toHaveAttribute(
          'href',
          '/lessons/topic-1-1-lesson-1'
        );
        await assertNoExamQueryLinks(page, `${phaseLabel} visitor /course/overview`);

        const sitemapRes = await page.request.get('/sitemap.xml');
        expect(sitemapRes.status()).toBe(200);
        const sitemapXml = await sitemapRes.text();
        expect(sitemapXml).toContain('/course/overview</loc>');
        expect(sitemapXml).not.toContain('?exam=ccar-f');
        expect(sitemapXml).not.toContain('?exam=demo-f');
        expect(sitemapXml).not.toContain('demo-f');

        const og = await fetchOpenGraphPng(page.request);

        // 2. Ordinary signed-in account checks
        await signInViaTestSession(page, { workosUserId: ordinaryUid });

        await page.goto('/');
        await expect(page.locator('#domains-heading')).toHaveText("What you'll learn");
        await expect(page.locator('[data-testid^="home-exam-link-"]')).toHaveCount(0);
        await expect(page.locator('.btn-primary')).toHaveAttribute('href', '/course');
        await assertSingleCourseRootMetadata(page, `${phaseLabel} signed-in /`);
        await assertNoExamQueryLinks(page, `${phaseLabel} signed-in /`);

        const homeMenu = await openAccountMenu(page);
        await expect(homeMenu.getByRole('group', { name: 'Your exam' })).toHaveCount(0);
        await assertPhoneAboutInAccountMenu(homeMenu, '/course/overview', isMobile);
        await closeAccountMenu(page);

        const signedInChecks: Array<{ path: string; expectedTitle: string }> = [
          { path: '/course', expectedTitle: 'Course · Introclaude' },
          { path: '/mocks', expectedTitle: 'Mock exams · Introclaude' },
          { path: '/course/overview', expectedTitle: 'About the exam · Introclaude' },
          {
            path: '/topics/topic-1-1',
            expectedTitle: 'Agentic loops and stop reasons · Introclaude',
          },
          {
            path: '/lessons/topic-1-1-lesson-1',
            expectedTitle: 'How an agent knows when to stop · Introclaude',
          },
        ];

        for (const check of signedInChecks) {
          await page.goto(check.path);
          await expect(page).toHaveTitle(check.expectedTitle);
          expect(await page.title()).not.toContain('Architect – Foundations');
          await assertNoExamQueryLinks(page, `${phaseLabel} signed-in ${check.path}`);

          const menu = await openAccountMenu(page);
          await expect(menu.getByRole('group', { name: 'Your exam' })).toHaveCount(0);
          await assertPhoneAboutInAccountMenu(menu, '/course/overview', isMobile);
          await closeAccountMenu(page);
        }

        return og.sha256;
      };

      // Phase 1A: Architect Foundations live alone (no row 90)
      await setDemoFCourseState('absent');
      const aloneOgSha = await verifySingleCourseExperience(
        'Phase 1A (AF alone)',
        `wos_e2e_228_j14_j1a_${testInfo.project.name}_${Date.now()}`
      );
      capturedSingleCourseOgSha256 = aloneOgSha;

      // Phase 1B: demo-f published & activated HIDDEN (live_since IS NULL)
      await setDemoFCourseState('hidden');
      const hiddenOgSha = await verifySingleCourseExperience(
        'Phase 1B (demo-f hidden)',
        `wos_e2e_228_j14_j1b_${testInfo.project.name}_${Date.now()}`
      );
      expect(hiddenOgSha, 'Hidden demo-f must keep identical single-course OG PNG').toBe(
        aloneOgSha
      );

      // Hidden demo-f exam-owned routes vs unknown IDs
      const routePairs: ReadonlyArray<readonly [string, string]> = [
        ['/topics/demof-topic-alpha', '/topics/unknown-topic-j14'],
        ['/topics/demof-topic-alpha/tests/demof-tt-1', '/topics/unknown-topic-j14/tests/unknown-tt-j14'],
        ['/mocks/demof-mock-1', '/mocks/unknown-mock-j14'],
        ['/lessons/demof-lesson-own', '/lessons/unknown-lesson-j14'],
      ];

      // 1) Signed-out visitor: redirects to /sign-in?returnTo=... identically to unknown IDs
      await context.clearCookies();
      for (const [hiddenRoute, unknownRoute] of routePairs) {
        const hiddenRes = await page.request.get(hiddenRoute, { maxRedirects: 0 });
        const unknownRes = await page.request.get(unknownRoute, { maxRedirects: 0 });
        expect([302, 303, 307]).toContain(hiddenRes.status());
        expect(hiddenRes.status(), `Redirect status parity for ${hiddenRoute}`).toBe(
          unknownRes.status()
        );
        expect(hiddenRes.headers()['location']).toBe(
          `/sign-in?returnTo=${encodeURIComponent(hiddenRoute)}`
        );
        expect(unknownRes.headers()['location']).toBe(
          `/sign-in?returnTo=${encodeURIComponent(unknownRoute)}`
        );
      }

      // Also verify real browser navigation redirects signed-out visitor to /sign-in?returnTo=...
      await page.goto('/topics/demof-topic-alpha');
      await expect(page).toHaveURL(/\/sign-in\?returnTo=%2Ftopics%2Fdemof-topic-alpha$/);
      await page.goto('/lessons/demof-lesson-own');
      await expect(page).toHaveURL(/\/sign-in\?returnTo=%2Flessons%2Fdemof-lesson-own$/);

      // 2) Ordinary signed-in account: returns 404 identically to unknown IDs
      const ordinaryUid2 = `wos_e2e_228_j14_j1b_404_${testInfo.project.name}_${Date.now()}`;
      await signInViaTestSession(page, { workosUserId: ordinaryUid2 });
      for (const [hiddenRoute, unknownRoute] of routePairs) {
        const hiddenRes = await page.request.get(hiddenRoute);
        const unknownRes = await page.request.get(unknownRoute);
        expect(hiddenRes.status(), `Signed-in 404 on hidden ${hiddenRoute}`).toBe(404);
        expect(unknownRes.status(), `Signed-in 404 on unknown ${unknownRoute}`).toBe(404);
      }
      const hiddenBrowserRes = await page.goto('/topics/demof-topic-alpha');
      expect(hiddenBrowserRes?.status()).toBe(404);
      const hiddenLessonBrowserRes = await page.goto('/lessons/demof-lesson-own');
      expect(hiddenLessonBrowserRes?.status()).toBe(404);

      // 3) Hidden-course preview account (can_open_hidden_courses = TRUE):
      // Root metadata, /sitemap.xml, and /opengraph-image MUST STILL stay 100% single-exam!
      const previewUid = `wos_e2e_228_j14_j1b_prev_${testInfo.project.name}_${Date.now()}`;
      const { learnerId: previewLearnerId } = await signInViaTestSession(page, {
        workosUserId: previewUid,
      });
      await setLearnerCanOpenHiddenCourses(previewLearnerId, true);

      await page.goto('/');
      // Sanity check: preview learner DOES see 2 open courses interactively
      await expect(page.locator('#domains-heading')).toHaveText('Pick your exam');
      await expect(page.getByTestId('home-exam-link-demo-f')).toBeVisible();
      // Yet root metadata remains 100% single-course!
      await assertSingleCourseRootMetadata(page, 'Phase 1B preview-access account /');

      const previewSitemapRes = await page.request.get('/sitemap.xml');
      expect(previewSitemapRes.status()).toBe(200);
      const previewSitemapXml = await previewSitemapRes.text();
      expect(previewSitemapXml).toContain('/course/overview</loc>');
      expect(previewSitemapXml).not.toContain('?exam=ccar-f');
      expect(previewSitemapXml).not.toContain('?exam=demo-f');
      expect(previewSitemapXml).not.toContain('demo-f');

      const previewOg = await fetchOpenGraphPng(page.request);
      expect(previewOg.sha256, 'Preview account still receives single-course OG PNG').toBe(
        aloneOgSha
      );
    } finally {
      verifyOffline();
    }
  });

  test('Journey 2 — Two-live-Course metadata switch -> visitor pick -> Lesson 1.1.1 -> sign-in transfer', async ({
    page,
    context,
  }, testInfo) => {
    test.setTimeout(120_000);
    const isMobile = testInfo.project.name.includes('mobile');
    const verifyOffline = attachOfflineNetworkGuard(page);

    try {
      // Ensure we have the single-course OG SHA-256 baseline even if Journey 2 runs standalone
      if (!capturedSingleCourseOgSha256) {
        await setDemoFCourseState('absent');
        capturedSingleCourseOgSha256 = (await fetchOpenGraphPng(page.request)).sha256;
      }

      // Open demo-f publicly (live_since set) and clear guest rate-limit table
      await setDemoFCourseState('live');
      const pool = new Pool({ connectionString: TEST_DB_URL });
      try {
        await pool.query(`DELETE FROM guest_ip_creations`);
      } finally {
        await pool.end();
      }
      await context.clearCookies();
      await configureOfflineTutorAdapter(page, { reset: true, fixedNowIso: DAY_1_ISO });

      // 1. Two-live-Course metadata switch on /, /sitemap.xml, /opengraph-image
      await page.goto('/');
      await assertMultiExamRootMetadata(page, 'Journey 2 live multi-exam /');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        'Get ready for your Claude certification exam'
      );
      await expect(page.locator('#domains-heading')).toHaveText('Pick your exam');

      const sitemapRes = await page.request.get('/sitemap.xml');
      expect(sitemapRes.status()).toBe(200);
      const sitemapXml = await sitemapRes.text();
      expect(sitemapXml).toContain('/course/overview?exam=ccar-f</loc>');
      expect(sitemapXml).toContain('/course/overview?exam=demo-f</loc>');

      const multiOg = await fetchOpenGraphPng(page.request);
      expect(multiOg.sha256, 'Multi-exam OG PNG must differ from single-course OG PNG').not.toBe(
        capturedSingleCourseOgSha256
      );

      // 2. Visitor picks demo-f on Home -> sets introspect-exam cookie -> /course/overview?exam=demo-f
      await page.getByTestId('home-exam-link-demo-f').click();
      await expect(page).toHaveURL(/\/course\/overview\?exam=demo-f$/, { timeout: 15_000 });

      const cookiesAfterPick = await context.cookies();
      const examCookie = cookiesAfterPick.find((c) => c.name === 'introspect-exam');
      expect(examCookie?.value, 'introspect-exam cookie set to demo-f').toBe('demo-f');

      const demoOverviewMeta = await readHeadMetadata(page);
      expect(demoOverviewMeta.title).toBe('About the exam · Demo – Foundations · Introclaude');
      expect(demoOverviewMeta.description).toBe(DEMO_F_ABOUT_DESCRIPTION);

      // 3. "Try the first lesson" -> /lessons/topic-1-1-lesson-1?exam=demo-f
      const tryFirstLesson = page.locator('.btn-primary');
      await expect(tryFirstLesson).toHaveText('Try the first lesson');
      await expect(tryFirstLesson).toHaveAttribute(
        'href',
        '/lessons/topic-1-1-lesson-1?exam=demo-f'
      );
      await tryFirstLesson.click();
      await expect(page).toHaveURL(/\/lessons\/topic-1-1-lesson-1\?exam=demo-f$/, {
        timeout: 20_000,
      });

      // 4. Start & complete Lesson 1.1.1 as guest under demo-f
      await expect(page.getByTestId('guest-lesson-header')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4');

      // Guest header auth links preserve demo-f returnTo while in progress
      await expect(page.getByTestId('guest-header-signin-link')).toHaveAttribute(
        'href',
        '/sign-in?returnTo=%2Flessons%2Ftopic-1-1-lesson-1%3Fexam%3Ddemo-f'
      );
      await expect(page.getByTestId('guest-header-signup-link')).toHaveAttribute(
        'href',
        '/sign-up?returnTo=%2Flessons%2Ftopic-1-1-lesson-1%3Fexam%3Ddemo-f'
      );

      // Send one guest Tutor message so chat transfer is also covered
      await openTutorIfMobile(page, isMobile);
      await page.locator('#lesson-tutor-composer').fill('Guest demo-f question on stop_reason');
      await page.getByTestId('tutor-send-button').click();
      await expect(page.getByTestId('message-user')).toHaveCount(1, { timeout: 15_000 });
      await expect(page.getByTestId('message-assistant')).toHaveCount(2, { timeout: 15_000 });
      await closeTutorIfMobile(page, isMobile);

      // Complete all 3 quiz questions and finish Lesson 1.1.1
      await completeLessonQuiz(page, L1_QUIZ_CORRECT);
      await expect(page.getByTestId('lesson-end-guest-note')).toBeVisible();

      // Verify guest end-screen and header auth links preserve a demo-f returnTo
      const endSignUpHref = await page.getByTestId('lesson-end-next-cta').getAttribute('href');
      const endSignInHref = await page.getByTestId('lesson-end-signin-link').getAttribute('href');
      const headerSignInHref = await page
        .getByTestId('guest-header-signin-link')
        .getAttribute('href');
      expect(endSignUpHref).toBeTruthy();
      expect(endSignInHref).toBeTruthy();
      expect(headerSignInHref).toBeTruthy();

      const parsedEndSignIn = new URL(endSignInHref!, getTestOrigin(page));
      const endReturnTo = parsedEndSignIn.searchParams.get('returnTo');
      expect(endReturnTo, 'End screen sign-in preserves demo-f returnTo').toBeTruthy();
      expect(
        endReturnTo!.includes('demof-') || endReturnTo!.includes('exam=demo-f'),
        `Expected demo-f returnTo, got "${endReturnTo}"`
      ).toBe(true);
      expect(new URL(endSignUpHref!, getTestOrigin(page)).searchParams.get('returnTo')).toBe(
        endReturnTo
      );
      expect(new URL(headerSignInHref!, getTestOrigin(page)).searchParams.get('returnTo')).toBe(
        endReturnTo
      );

      // 5. Navigate to /sign-in via guest sign-in link -> forwards returnTo to Google & sign-up links
      await page.getByTestId('lesson-end-signin-link').click();
      await expect(page).toHaveURL(
        new RegExp(`/sign-in\\?returnTo=${encodeURIComponent(endReturnTo!).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
        { timeout: 15_000 }
      );
      await expect(page.getByRole('link', { name: 'Continue with Google' })).toHaveAttribute(
        'href',
        `/sign-in/google?returnTo=${encodeURIComponent(endReturnTo!)}`
      );
      await expect(page.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
        'href',
        `/sign-up?returnTo=${encodeURIComponent(endReturnTo!)}`
      );

      // Also confirm /sign-in forwards explicit demo-f lesson returnTo
      const demoLessonReturnTo = '/lessons/topic-1-1-lesson-1?exam=demo-f';
      await page.goto(`/sign-in?returnTo=${encodeURIComponent(demoLessonReturnTo)}`);
      await expect(page.getByRole('link', { name: 'Continue with Google' })).toHaveAttribute(
        'href',
        `/sign-in/google?returnTo=${encodeURIComponent(demoLessonReturnTo)}`
      );
      await expect(page.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
        'href',
        `/sign-up?returnTo=${encodeURIComponent(demoLessonReturnTo)}`
      );

      // 6. Create new account via POST /auth/test-session carrying BOTH introspect-exam & guest cookies
      //    (no returnTo passed -> verifies cookie exam transfer executes BEFORE guest progress transfer!)
      const cookiesBeforeAuth = await context.cookies();
      expect(cookiesBeforeAuth.find((c) => c.name === 'introspect-exam')?.value).toBe('demo-f');
      expect(cookiesBeforeAuth.some((c) => c.name === 'introspect-guest-session')).toBe(true);

      const newUid = `wos_e2e_228_j14_j2_${testInfo.project.name}_${Date.now()}`;
      const authResult = await signInViaTestSession(page, { workosUserId: newUid });
      expect(authResult.guestTransferOutcome).toBe('transferred');
      expect(await getLearnerChosenExamId(authResult.learnerId)).toBe('demo-f');

      // 7. Visit bare /course -> lands in demo-f with Lesson 1.1.1 progress intact
      await page.goto('/course');
      await expect(page.locator('#exam-domains-heading')).toHaveText('Demo – Foundations', {
        timeout: 15_000,
      });
      // Since Lesson 1.1.1 is completed, primary action advances past starting Lesson 1.1.1
      await expect(page.getByTestId('course-home-primary-action')).not.toHaveAttribute(
        'data-priority-kind',
        'start_lesson'
      );
      const courseMenu = await openAccountMenu(page);
      await expect(
        courseMenu
          .getByRole('group', { name: 'Your exam' })
          .getByRole('button', { name: 'Demo – Foundations' })
      ).toHaveAttribute('aria-current', 'true');
      await closeAccountMenu(page);

      // Re-open Lesson 1.1.1 under demo-f -> completed end screen & transferred Tutor chat intact!
      await page.goto('/lessons/topic-1-1-lesson-1?exam=demo-f');
      await expect(page.getByTestId('lesson-end-screen')).toBeVisible({ timeout: 20_000 });
      await expect(page.getByTestId('lesson-end-guest-note')).toHaveCount(0);
      await openTutorIfMobile(page, isMobile);
      await expect(page.getByTestId('message-user')).toHaveCount(1);
      await expect(page.getByTestId('message-user').first()).toContainText(
        'Guest demo-f question on stop_reason'
      );
      await expect(page.locator('#lesson-tutor-composer')).toBeVisible();
      await closeTutorIfMobile(page, isMobile);
    } finally {
      await configureOfflineTutorAdapter(page, { reset: true }).catch(() => {});
      verifyOffline();
    }
  });

  test('Journey 3 — Colleague link without a cookie (new empty account vs existing AF account)', async ({
    page,
    context,
  }, testInfo) => {
    test.setTimeout(120_000);
    const verifyOffline = attachOfflineNetworkGuard(page);

    try {
      await setDemoFCourseState('live');
      await configureOfflineTutorAdapter(page, { reset: true });
      const colleagueReturnTo = '/course?exam=demo-f';
      const encodedReturnTo = encodeURIComponent(colleagueReturnTo);

      // --- Part 3A: Brand-new empty account without introspect-exam cookie ---
      await context.clearCookies();
      expect((await context.cookies()).find((c) => c.name === 'introspect-exam')).toBeUndefined();

      await page.goto(colleagueReturnTo);
      await expect(page).toHaveURL(new RegExp(`/sign-in\\?returnTo=${encodedReturnTo}$`), {
        timeout: 15_000,
      });
      await expect(page.getByRole('link', { name: 'Continue with Google' })).toHaveAttribute(
        'href',
        `/sign-in/google?returnTo=${encodedReturnTo}`
      );
      await expect(page.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
        'href',
        `/sign-up?returnTo=${encodedReturnTo}`
      );

      const newEmptyUid = `wos_e2e_228_j14_j3_new_${testInfo.project.name}_${Date.now()}`;
      const newEmptyAuth = await signInViaTestSession(page, {
        workosUserId: newEmptyUid,
        returnTo: colleagueReturnTo,
      });
      expect(await getLearnerChosenExamId(newEmptyAuth.learnerId)).toBe('demo-f');

      await page.goto(colleagueReturnTo);
      await expect(page.locator('#exam-domains-heading')).toHaveText('Demo – Foundations', {
        timeout: 15_000,
      });

      // Later bare /course stays in demo-f
      await page.goto('/course');
      await expect(page.locator('#exam-domains-heading')).toHaveText('Demo – Foundations', {
        timeout: 15_000,
      });
      const newMenu = await openAccountMenu(page);
      await expect(
        newMenu
          .getByRole('group', { name: 'Your exam' })
          .getByRole('button', { name: 'Demo – Foundations' })
      ).toHaveAttribute('aria-current', 'true');
      await closeAccountMenu(page);

      // --- Part 3B: Existing AF account with prior progress and chosen_exam_id = 'ccar-f' ---
      await context.clearCookies();
      const existingAfUid = `wos_e2e_228_j14_j3_af_${testInfo.project.name}_${Date.now()}`;
      const existingAfAuth = await signInViaTestSession(page, {
        workosUserId: existingAfUid,
      });

      // Save chosen_exam_id = 'ccar-f' and create real AF lesson progress
      await page.goto('/course?exam=ccar-f');
      await clickAccountExamRow(page, 'Architect – Foundations', 'ccar-f');

      await page.goto('/lessons/topic-1-1-lesson-2');
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 1 of 4', {
        timeout: 20_000,
      });
      await page.waitForTimeout(550);
      await page.getByTestId('step-next-button').click();
      await expect(page.getByTestId('step-indicator')).toHaveText('Step 2 of 4', {
        timeout: 15_000,
      });
      expect(await getLearnerChosenExamId(existingAfAuth.learnerId)).toBe('ccar-f');

      // Clear ALL cookies (no session, no introspect-exam) and open colleague link
      await context.clearCookies();
      expect((await context.cookies()).find((c) => c.name === 'introspect-exam')).toBeUndefined();

      await page.goto(colleagueReturnTo);
      await expect(page).toHaveURL(new RegExp(`/sign-in\\?returnTo=${encodedReturnTo}$`), {
        timeout: 15_000,
      });
      await expect(page.getByRole('link', { name: 'Continue with Google' })).toHaveAttribute(
        'href',
        `/sign-in/google?returnTo=${encodedReturnTo}`
      );
      await expect(page.getByRole('link', { name: 'Create an account' })).toHaveAttribute(
        'href',
        `/sign-up?returnTo=${encodedReturnTo}`
      );

      // Sign in as the EXISTING AF account passing colleague returnTo
      await signInViaTestSession(page, {
        workosUserId: existingAfUid,
        returnTo: colleagueReturnTo,
      });

      // Opening linked demo-f page shows demo-f while keeping chosen_exam_id = 'ccar-f'
      await page.goto(colleagueReturnTo);
      await expect(page.locator('#exam-domains-heading')).toHaveText('Demo – Foundations', {
        timeout: 15_000,
      });
      expect(await getLearnerChosenExamId(existingAfAuth.learnerId)).toBe('ccar-f');

      // Later bare /course stays in Architect Foundations
      await page.goto('/course');
      await expect(page.locator('#exam-domains-heading')).toHaveText('Architect – Foundations', {
        timeout: 15_000,
      });
      const afMenu = await openAccountMenu(page);
      await expect(
        afMenu
          .getByRole('group', { name: 'Your exam' })
          .getByRole('button', { name: 'Architect – Foundations' })
      ).toHaveAttribute('aria-current', 'true');
      await closeAccountMenu(page);
    } finally {
      verifyOffline();
    }
  });

  test('Journey 4 — Two parallel tabs (AF tab + demo-f tab)', async ({
    page: afTab,
    context,
  }, testInfo) => {
    test.setTimeout(180_000);
    const isMobile = testInfo.project.name.includes('mobile');
    const demoTab = await context.newPage();
    const verifyOfflineAf = attachOfflineNetworkGuard(afTab);
    const verifyOfflineDemo = attachOfflineNetworkGuard(demoTab);

    try {
      await setDemoFCourseState('live');
      await context.clearCookies();
      await configureOfflineTutorAdapter(afTab, { reset: true, fixedNowIso: DAY_1_ISO });

      const uid = `wos_e2e_228_j14_j4_${testInfo.project.name}_${Date.now()}`;
      const { learnerId } = await signInViaTestSession(afTab, { workosUserId: uid });
      await context.addCookies([
        {
          name: 'introspect_tz',
          value: 'UTC',
          url: getTestOrigin(afTab),
        },
      ]);

      // Start with chosen_exam_id = 'ccar-f'
      const pool = new Pool({ connectionString: TEST_DB_URL });
      try {
        await pool.query(`UPDATE learners SET chosen_exam_id = 'ccar-f' WHERE id = $1`, [
          learnerId,
        ]);
      } finally {
        await pool.end();
      }

      // =========================================================================
      // 4.1 Multi-exam ?exam= links, <Page> · <short name> · Introclaude titles,
      //     #account-menu ticking open page vs Chosen Exam on Home, & ticked-row click
      // =========================================================================
      await Promise.all([
        afTab.goto('/course?exam=ccar-f'),
        demoTab.goto('/course?exam=demo-f'),
      ]);

      await expect(afTab).toHaveTitle('Course · Architect – Foundations · Introclaude');
      await expect(demoTab).toHaveTitle('Course · Demo – Foundations · Introclaude');

      // Multi-exam links carry ?exam= in both tabs
      await expect(afTab.locator('nav[aria-label="Primary"] a', { hasText: 'Course' })).toHaveAttribute(
        'href',
        '/course?exam=ccar-f'
      );
      await expect(afTab.locator('nav[aria-label="Primary"] a', { hasText: 'Mock exams' })).toHaveAttribute(
        'href',
        '/mocks?exam=ccar-f'
      );
      await expect(afTab.getByTestId('course-home-all-mocks-link')).toHaveAttribute(
        'href',
        '/mocks?exam=ccar-f'
      );
      await expect(afTab.getByTestId('primary-action-cta')).toHaveAttribute(
        'href',
        '/lessons/topic-1-1-lesson-1?exam=ccar-f'
      );

      await expect(demoTab.locator('nav[aria-label="Primary"] a', { hasText: 'Course' })).toHaveAttribute(
        'href',
        '/course?exam=demo-f'
      );
      await expect(demoTab.locator('nav[aria-label="Primary"] a', { hasText: 'Mock exams' })).toHaveAttribute(
        'href',
        '/mocks?exam=demo-f'
      );
      await expect(demoTab.getByTestId('course-home-all-mocks-link')).toHaveAttribute(
        'href',
        '/mocks?exam=demo-f'
      );
      await expect(demoTab.getByTestId('primary-action-cta')).toHaveAttribute(
        'href',
        '/lessons/topic-1-1-lesson-1?exam=demo-f'
      );

      // #account-menu ticks the open page's exam in each tab (+ phone-only "About the exam" ?exam=)
      const afCourseMenu = await openAccountMenu(afTab);
      const afCourseGroup = afCourseMenu.getByRole('group', { name: 'Your exam' });
      await expect(afCourseGroup.getByRole('button', { name: 'Architect – Foundations' })).toHaveAttribute(
        'aria-current',
        'true'
      );
      await expect(afCourseGroup.getByRole('button', { name: 'Demo – Foundations' })).not.toHaveAttribute(
        'aria-current',
        'true'
      );
      await assertPhoneAboutInAccountMenu(afCourseMenu, '/course/overview?exam=ccar-f', isMobile);
      await closeAccountMenu(afTab);

      const demoCourseMenu = await openAccountMenu(demoTab);
      const demoCourseGroup = demoCourseMenu.getByRole('group', { name: 'Your exam' });
      await expect(demoCourseGroup.getByRole('button', { name: 'Demo – Foundations' })).toHaveAttribute(
        'aria-current',
        'true'
      );
      await expect(demoCourseGroup.getByRole('button', { name: 'Architect – Foundations' })).not.toHaveAttribute(
        'aria-current',
        'true'
      );
      await assertPhoneAboutInAccountMenu(demoCourseMenu, '/course/overview?exam=demo-f', isMobile);
      await closeAccountMenu(demoTab);

      // Check Mocks & About tab titles in parallel
      await Promise.all([
        afTab.goto('/mocks?exam=ccar-f'),
        demoTab.goto('/mocks?exam=demo-f'),
      ]);
      await expect(afTab).toHaveTitle('Mock exams · Architect – Foundations · Introclaude');
      await expect(demoTab).toHaveTitle('Mock exams · Demo – Foundations · Introclaude');

      // On Home (/), #account-menu ticks Chosen Exam ('ccar-f')
      await afTab.goto('/');
      const homeMenuBefore = await openAccountMenu(afTab);
      await expect(
        homeMenuBefore
          .getByRole('group', { name: 'Your exam' })
          .getByRole('button', { name: 'Architect – Foundations' })
      ).toHaveAttribute('aria-current', 'true');
      await closeAccountMenu(afTab);

      // Clicking EVEN THE ALREADY-TICKED row in demoTab (/mocks?exam=demo-f) saves Chosen Exam='demo-f' & opens /course?exam=demo-f!
      expect(await getLearnerChosenExamId(learnerId)).toBe('ccar-f');
      await clickAccountExamRow(demoTab, 'Demo – Foundations', 'demo-f', {
        expectAlreadyCurrent: true,
      });
      expect(await getLearnerChosenExamId(learnerId)).toBe('demo-f');

      // Reload Home in afTab -> #account-menu now ticks Chosen Exam ('demo-f'); switch back to 'ccar-f' via #account-menu
      await afTab.reload();
      const homeMenuAfter = await openAccountMenu(afTab);
      await expect(
        homeMenuAfter
          .getByRole('group', { name: 'Your exam' })
          .getByRole('button', { name: 'Demo – Foundations' })
      ).toHaveAttribute('aria-current', 'true');
      await clickAccountExamRow(afTab, 'Architect – Foundations', 'ccar-f');
      expect(await getLearnerChosenExamId(learnerId)).toBe('ccar-f');

      // =========================================================================
      // 4.2 Same-exam "Continue" vs cross-exam "Next lesson" + "Continue lesson"
      //     AND Shared Lesson Step/chat continuity across tabs
      // =========================================================================
      await afTab.goto('/lessons/topic-1-1-lesson-1?exam=ccar-f');
      await expect(afTab).toHaveTitle(
        'How an agent knows when to stop · Architect – Foundations · Introclaude'
      );
      await expect(afTab.getByTestId('step-indicator')).toHaveText('Step 1 of 4', {
        timeout: 20_000,
      });
      await afTab.waitForTimeout(550);
      await afTab.getByTestId('step-next-button').click();
      await expect(afTab.getByTestId('step-indicator')).toHaveText('Step 2 of 4', {
        timeout: 15_000,
      });

      await openTutorIfMobile(afTab, isMobile);
      await afTab.locator('#lesson-tutor-composer').fill('AF tab shared chat ping');
      await afTab.getByTestId('tutor-send-button').click();
      await expect(afTab.getByTestId('message-user')).toHaveCount(1, { timeout: 15_000 });
      await expect(afTab.getByTestId('message-assistant')).toHaveCount(2, { timeout: 15_000 });
      await closeTutorIfMobile(afTab, isMobile);

      // Before opening Shared Lesson under demo-f:
      // - AF Course Home shows "Continue" + "Continue lesson" (same-exam work)
      // - demo-f Course Home shows "Next lesson" + "Continue lesson" (cross-exam work)
      await Promise.all([
        afTab.goto('/course?exam=ccar-f'),
        demoTab.goto('/course?exam=demo-f'),
      ]);

      await expect(afTab.getByTestId('course-home-primary-action')).toHaveAttribute(
        'data-priority-kind',
        'continue_lesson'
      );
      await expect(afTab.getByTestId('course-home-primary-label')).toHaveText('Continue');
      await expect(afTab.getByTestId('primary-action-cta')).toHaveText('Continue lesson');
      await expect(afTab.getByTestId('primary-action-cta')).toHaveAttribute(
        'href',
        '/lessons/topic-1-1-lesson-1?exam=ccar-f'
      );

      await expect(demoTab.getByTestId('course-home-primary-action')).toHaveAttribute(
        'data-priority-kind',
        'next_lesson'
      );
      await expect(demoTab.getByTestId('course-home-primary-label')).toHaveText('Next lesson');
      await expect(demoTab.getByTestId('primary-action-cta')).toHaveText('Continue lesson');
      await expect(demoTab.getByTestId('primary-action-cta')).toHaveAttribute(
        'href',
        '/lessons/topic-1-1-lesson-1?exam=demo-f'
      );

      // Open Shared Lesson in demoTab -> lands on SAME Step 2 with SAME chat!
      await demoTab.goto('/lessons/topic-1-1-lesson-1?exam=demo-f');
      await expect(demoTab).toHaveTitle(
        'How an agent knows when to stop · Demo – Foundations · Introclaude'
      );
      await expect(demoTab.getByTestId('step-indicator')).toHaveText('Step 2 of 4', {
        timeout: 20_000,
      });
      await openTutorIfMobile(demoTab, isMobile);
      await expect(demoTab.getByTestId('message-user')).toHaveCount(1);
      await expect(demoTab.getByTestId('message-user').first()).toContainText(
        'AF tab shared chat ping'
      );
      await demoTab.waitForTimeout(550);
      await demoTab.locator('#lesson-tutor-composer').fill('Demo tab shared chat follow-up');
      await demoTab.getByTestId('tutor-send-button').click();
      await expect(demoTab.getByTestId('message-user')).toHaveCount(2, { timeout: 15_000 });
      await expect(demoTab.getByTestId('message-assistant')).toHaveCount(3, { timeout: 15_000 });
      await closeTutorIfMobile(demoTab, isMobile);

      await demoTab.waitForTimeout(550);
      await demoTab.getByTestId('step-next-button').click();
      await expect(demoTab.getByTestId('step-indicator')).toHaveText('Step 3 of 4', {
        timeout: 15_000,
      });

      // Open Shared Lesson in afTab -> reflects Step 3 and BOTH shared messages!
      await afTab.goto('/lessons/topic-1-1-lesson-1?exam=ccar-f');
      await expect(afTab.getByTestId('step-indicator')).toHaveText('Step 3 of 4', {
        timeout: 20_000,
      });
      await openTutorIfMobile(afTab, isMobile);
      await expect(afTab.getByTestId('message-user')).toHaveCount(2);
      await expect(afTab.getByTestId('message-user').nth(1)).toContainText(
        'Demo tab shared chat follow-up'
      );
      await closeTutorIfMobile(afTab, isMobile);

      // =========================================================================
      // 4.3 Empty /questions?exam=demo-f redirects to /course?exam=demo-f
      // =========================================================================
      await demoTab.goto('/questions?exam=demo-f');
      await expect(demoTab).toHaveURL(/\/course\?exam=demo-f$/, { timeout: 15_000 });

      // =========================================================================
      // 4.4 Isolated Fix Rounds with rebuilt links
      // =========================================================================
      // AF Topic Test -> miss all / Q1 -> submit -> start AF Fix Round
      await afTab.goto('/topics/topic-1-1/tests/tt-1-1-end');
      await afTab.getByTestId('start-assessment-button').click();
      await expect(afTab).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      await expect(afTab.getByTestId('topic-test-runner')).toBeVisible();
      await afTab.getByTestId('review-submit-button').click();
      await afTab.waitForTimeout(550);
      await afTab.getByTestId('confirm-submit-button').click();
      await expect(afTab).toHaveURL(/\/attempts\/att_[^/]+\/results$/, { timeout: 20_000 });
      await expect(afTab.getByTestId('attempt-results-view')).toBeVisible();
      await afTab.waitForTimeout(550);
      await afTab.locator('.btn-primary').first().click();
      await expect(afTab).toHaveURL(/\/lessons\/topic-1-1-lesson-1\?.*exam=ccar-f/, {
        timeout: 20_000,
      });

      // demo-f Topic Test -> submit blank (missed) -> start demo-f Fix Round
      await demoTab.goto('/topics/demof-topic-alpha/tests/demof-tt-1');
      await demoTab.getByTestId('start-assessment-button').click();
      await expect(demoTab).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });
      await expect(demoTab.getByTestId('topic-test-runner')).toBeVisible();
      await demoTab.getByTestId('review-submit-button').click();
      await demoTab.waitForTimeout(550);
      await demoTab.getByTestId('confirm-submit-button').click();
      await expect(demoTab).toHaveURL(/\/attempts\/att_[^/]+\/results$/, { timeout: 20_000 });
      await expect(demoTab.getByTestId('attempt-results-view')).toBeVisible();
      await demoTab.waitForTimeout(550);
      await demoTab.locator('.btn-primary').first().click();
      await expect(demoTab).toHaveURL(/\/lessons\/topic-1-1-lesson-1\?.*exam=demo-f/, {
        timeout: 20_000,
      });

      // Corrupt stored href in BOTH fix_rounds.steps_json rows to prove links are rebuilt on read
      const fixPool = new Pool({ connectionString: TEST_DB_URL });
      try {
        const frRes = await fixPool.query<{ id: string; exam_id: string; steps_json: unknown }>(
          `SELECT id, exam_id, steps_json FROM fix_rounds WHERE learner_id = $1 AND status = 'open'`,
          [learnerId]
        );
        expect(frRes.rows.map((r) => r.exam_id).sort()).toEqual(['ccar-f', 'demo-f']);
        for (const row of frRes.rows) {
          const steps = (
            Array.isArray(row.steps_json) ? row.steps_json : JSON.parse(String(row.steps_json))
          ) as Array<Record<string, unknown>>;
          const tampered = steps.map((s) => ({ ...s, href: '/lessons/stale-fix-round-href' }));
          await fixPool.query(`UPDATE fix_rounds SET steps_json = $2::jsonb WHERE id = $1`, [
            row.id,
            JSON.stringify(tampered),
          ]);
        }
      } finally {
        await fixPool.end();
      }

      // Reload both tabs at Course Home -> each shows its own Fix Round with rebuilt ?exam= link!
      await Promise.all([
        afTab.goto('/course?exam=ccar-f'),
        demoTab.goto('/course?exam=demo-f'),
      ]);

      await expect(afTab.getByTestId('course-home-primary-action')).toHaveAttribute(
        'data-priority-kind',
        'fix_round'
      );
      const afFixHref = await afTab.getByTestId('primary-action-cta').getAttribute('href');
      expect(afFixHref).toContain('/lessons/topic-1-1-lesson-1?');
      expect(afFixHref).toContain('exam=ccar-f');
      expect(afFixHref).not.toContain('stale-fix-round-href');

      await expect(demoTab.getByTestId('course-home-primary-action')).toHaveAttribute(
        'data-priority-kind',
        'fix_round'
      );
      const demoFixHref = await demoTab.getByTestId('primary-action-cta').getAttribute('href');
      expect(demoFixHref).toContain('/lessons/topic-1-1-lesson-1?');
      expect(demoFixHref).toContain('exam=demo-f');
      expect(demoFixHref).not.toContain('stale-fix-round-href');

      // Stopping AF Fix Round isolates demo-f Fix Round (still open!)
      await afTab.getByTestId('course-stop-fix-round').click();
      await afTab.getByTestId('course-stop-fix-round-confirm').click();
      await expect(afTab.getByTestId('course-home-primary-action')).not.toHaveAttribute(
        'data-priority-kind',
        'fix_round',
        { timeout: 15_000 }
      );

      await demoTab.reload();
      await expect(demoTab.getByTestId('course-home-primary-action')).toHaveAttribute(
        'data-priority-kind',
        'fix_round'
      );

      // Stop demo-f Fix Round so daily recall sets surface next
      await demoTab.getByTestId('course-stop-fix-round').click();
      await demoTab.getByTestId('course-stop-fix-round-confirm').click();
      await expect(demoTab.getByTestId('course-home-primary-action')).not.toHaveAttribute(
        'data-priority-kind',
        'fix_round',
        { timeout: 15_000 }
      );

      // =========================================================================
      // 4.5 Isolated Daily Sets (/questions) with rebuilt links & locked redirect
      // =========================================================================
      // On Day 1, finish topic-1-1-lesson-2 (AF) and demof-lesson-own (demo-f) each with 1 miss
      await afTab.goto('/lessons/topic-1-1-lesson-2');
      await completeLessonQuiz(afTab, L2_QUIZ_CORRECT, { missFirstQuestion: true });

      await demoTab.goto('/lessons/demof-lesson-own');
      await completeLessonQuiz(demoTab, DEMOF_OWN_QUIZ_CORRECT, { missFirstQuestion: true });

      // Advance offline clock to Day 2 so both exams have due daily recall questions,
      // and refresh the 1-hour test session cookie under the new Day 2 server clock.
      await configureOfflineTutorAdapter(afTab, { reset: false, fixedNowIso: DAY_2_ISO });
      await signInViaTestSession(afTab, { workosUserId: uid });

      await Promise.all([
        afTab.goto('/course?exam=ccar-f'),
        demoTab.goto('/course?exam=demo-f'),
      ]);
      await expect(afTab.getByTestId('course-home-primary-action')).toHaveAttribute(
        'data-priority-kind',
        'recall_questions',
        { timeout: 15_000 }
      );
      await expect(afTab.getByTestId('primary-action-cta')).toHaveAttribute(
        'href',
        '/questions?exam=ccar-f'
      );

      await expect(demoTab.getByTestId('course-home-primary-action')).toHaveAttribute(
        'data-priority-kind',
        'recall_questions',
        { timeout: 15_000 }
      );
      await expect(demoTab.getByTestId('primary-action-cta')).toHaveAttribute(
        'href',
        '/questions?exam=demo-f'
      );

      // Open daily sets in both tabs
      await afTab.goto('/questions?exam=ccar-f');
      await expect(afTab).toHaveTitle(
        'Questions from earlier lessons · Architect – Foundations · Introclaude'
      );
      await expect(afTab.getByTestId('quiz-back-to-course-link')).toHaveAttribute(
        'href',
        '/course?exam=ccar-f'
      );

      await demoTab.goto('/questions?exam=demo-f');
      await expect(demoTab).toHaveTitle(
        'Questions from earlier lessons · Demo – Foundations · Introclaude'
      );
      await expect(demoTab.getByTestId('quiz-back-to-course-link')).toHaveAttribute(
        'href',
        '/course?exam=demo-f'
      );

      // Tamper with stored stepHref in BOTH recall_daily_sessions.items_json to prove rebuild on read,
      // and verify each exam's daily set only contains lessons belonging to that exam.
      const recallPool = new Pool({ connectionString: TEST_DB_URL });
      try {
        const rsRes = await recallPool.query<{ id: string; exam_id: string; items_json: unknown }>(
          `SELECT id, exam_id, items_json FROM recall_daily_sessions WHERE learner_id = $1`,
          [learnerId]
        );
        expect(rsRes.rows.map((r) => r.exam_id).sort()).toEqual(['ccar-f', 'demo-f']);
        for (const row of rsRes.rows) {
          const items = (
            Array.isArray(row.items_json) ? row.items_json : JSON.parse(String(row.items_json))
          ) as Array<Record<string, unknown>>;
          const lessonIds = items.map((item) => String(item.lessonId ?? ''));
          if (row.exam_id === 'ccar-f') {
            expect(lessonIds.every((id) => id === 'topic-1-1-lesson-1' || id === 'topic-1-1-lesson-2')).toBe(
              true
            );
            expect(lessonIds).not.toContain('demof-lesson-own');
          } else {
            expect(lessonIds.every((id) => id === 'topic-1-1-lesson-1' || id === 'demof-lesson-own')).toBe(
              true
            );
            expect(lessonIds).not.toContain('topic-1-1-lesson-2');
          }
          const tampered = items.map((item) => ({
            ...item,
            stepHref: '/lessons/stale-recall-step-href',
          }));
          await recallPool.query(
            `UPDATE recall_daily_sessions SET items_json = $2::jsonb WHERE id = $1`,
            [row.id, JSON.stringify(tampered)]
          );
        }
      } finally {
        await recallPool.end();
      }

      // Reload both daily sets and intentionally miss Q1 in each to inspect rebuilt stepHref links
      await Promise.all([afTab.reload(), demoTab.reload()]);

      const ALL_CORRECT_QUIZ_OPTION_IDS = new Set([
        // topic-1-1-lesson-1 quizzes + twins
        'opt_v3p9k6w4',
        'opt_t1c3r8n6',
        'opt_j4v7b6q3',
        'opt_t2b6k2x5',
        'opt_w9f3k7m2',
        'opt_t3c9f5n1',
        // topic-1-1-lesson-2 quizzes + twins
        'opt_b7k3m9p4',
        'opt_t1121a_k7m2',
        'opt_m2f6r4x9',
        'opt_t1122c_m3t7',
        'opt_q4b8h6w3',
        'opt_t1123b_j7p2',
        // demof-lesson-own quizzes + twins
        'opt_df1n4r8w',
        'opt_dt1f4q7x',
        'opt_df2t3x7n',
        'opt_dt2k5p8m',
        'opt_df3m7k4v',
        'opt_dt3p2k7x',
      ]);

      const submitWrongRecallOption = async (tab: Page) => {
        const opts = tab.locator('[data-testid^="concept-check-option-"]');
        await expect(opts.first()).toBeVisible({ timeout: 15_000 });
        const count = await opts.count();
        for (let i = 0; i < count; i += 1) {
          const tid = await opts.nth(i).getAttribute('data-testid');
          const optId = tid?.replace(/^concept-check-option-/, '') ?? '';
          if (optId && !ALL_CORRECT_QUIZ_OPTION_IDS.has(optId)) {
            await opts.nth(i).click();
            break;
          }
        }
        await tab.getByTestId('concept-check-submit').click();
        await expect(tab.getByTestId('quiz-missed-step-link')).toBeVisible({ timeout: 15_000 });
        return tab.getByTestId('quiz-missed-step-link').getAttribute('href');
      };

      const afRecallStepHref = await submitWrongRecallOption(afTab);
      expect(afRecallStepHref).toBeTruthy();
      expect(afRecallStepHref).not.toContain('stale-recall-step-href');
      const afRecallUrl = new URL(afRecallStepHref!, 'http://localhost');
      expect(['/lessons/topic-1-1-lesson-1', '/lessons/topic-1-1-lesson-2']).toContain(
        afRecallUrl.pathname
      );
      expect(afRecallUrl.searchParams.get('beat')).toBeTruthy();
      expect(afRecallUrl.searchParams.get('from')).toBe('questions');
      expect(afRecallUrl.searchParams.get('exam')).toBe('ccar-f');

      // Finishing AF's entire daily set leaves demo-f's daily set open & isolated
      for (let guard = 0; guard < 10; guard += 1) {
        await afTab.waitForTimeout(550);
        const finishBtn = afTab.getByTestId('quiz-finish-button');
        if (await finishBtn.isVisible()) {
          await finishBtn.click();
          break;
        }
        const nextBtn = afTab.getByTestId('quiz-next-button');
        await expect(nextBtn).toBeVisible({ timeout: 10_000 });
        await nextBtn.click();
        const nextHref = await submitWrongRecallOption(afTab);
        expect(nextHref).toContain('exam=ccar-f');
        expect(nextHref).not.toContain('stale-recall-step-href');
      }
      await expect(afTab.getByTestId('lesson-end-screen')).toBeVisible({ timeout: 15_000 });
      await expect(afTab.getByTestId('lesson-end-next-cta')).toHaveAttribute(
        'href',
        '/course?exam=ccar-f'
      );

      // Verify locked /questions?exam=demo-f redirects to /course?exam=demo-f while a test is active
      await afTab.goto('/topics/topic-1-1/tests/tt-1-1-end');
      await afTab.getByTestId('start-assessment-button').click();
      await expect(afTab).toHaveURL(/\/attempts\/att_/, { timeout: 20_000 });

      await demoTab.goto('/questions?exam=demo-f');
      await expect(demoTab).toHaveURL(/\/course\?exam=demo-f$/, { timeout: 15_000 });

      // Abandon the AF test cleanly -> demo-f daily set is still open & works with rebuilt exam=demo-f link
      await afTab.getByTestId('runner-menu-trigger').click();
      await afTab.getByTestId('runner-abandon-trigger').click();
      await afTab.getByTestId('abandon-confirm').click();
      await expect(afTab).toHaveURL(/\/topics\/topic-1-1\/tests\/tt-1-1-end$/, { timeout: 15_000 });

      await demoTab.goto('/questions?exam=demo-f');
      const demoRecallStepHref = await submitWrongRecallOption(demoTab);
      expect(demoRecallStepHref).toBeTruthy();
      expect(demoRecallStepHref).not.toContain('stale-recall-step-href');
      const demoRecallUrl = new URL(demoRecallStepHref!, 'http://localhost');
      expect(['/lessons/topic-1-1-lesson-1', '/lessons/demof-lesson-own']).toContain(
        demoRecallUrl.pathname
      );
      expect(demoRecallUrl.searchParams.get('beat')).toBeTruthy();
      expect(demoRecallUrl.searchParams.get('from')).toBe('questions');
      expect(demoRecallUrl.searchParams.get('exam')).toBe('demo-f');

      // =========================================================================
      // 4.6 Exam-isolated About lookup & scroll/section restoration
      // =========================================================================
      await afTab.goto('/course/overview?exam=ccar-f');
      await expect(afTab).toHaveTitle(
        'About the exam · Architect – Foundations · Introclaude'
      );
      await afTab.getByTestId('overview-section-differences').locator(':scope > summary').click();
      const afDiffItem = afTab.getByTestId(`guide-diff-item-${AF_DIFF_ID}`);
      await afDiffItem.locator(':scope > summary').click();
      const afDiffLink = afDiffItem.locator('a[data-overview-lookup-link="differences"]');
      await expect(afDiffLink).toHaveAttribute(
        'href',
        '/lessons/topic-1-1-lesson-1?exam=ccar-f&beat=beat_2_stop_reason_branching&from=lookup'
      );
      await afDiffLink.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await afTab.waitForTimeout(100);
      const afScrollBefore = await afTab.evaluate(() => window.scrollY);
      expect(afScrollBefore).toBeGreaterThan(0);

      await afDiffLink.click();
      await expect(afTab).toHaveURL(
        /\/lessons\/topic-1-1-lesson-1\?exam=ccar-f&beat=beat_2_stop_reason_branching&from=lookup$/,
        { timeout: 15_000 }
      );

      // Navigate in the SAME tab to demo-f About -> must NOT consume or open ccar-f's saved section!
      await afTab.goto('/course/overview?exam=demo-f');
      await expect(afTab).toHaveTitle('About the exam · Demo – Foundations · Introclaude');
      await expect(afTab.getByTestId('overview-section-differences')).toHaveJSProperty(
        'open',
        false
      );
      await expect(afTab.getByTestId('overview-section-words')).toHaveJSProperty('open', false);
      const preservedAfKey = await afTab.evaluate(() =>
        window.sessionStorage.getItem('introspect:overview-lookup:v1:ccar-f')
      );
      expect(preservedAfKey, 'ccar-f lookup key stays untouched when visiting demo-f About').toBeTruthy();

      // Open demo-f's Exam words section (different section from AF's Differences) and click lookup link
      await afTab.getByTestId('overview-section-words').locator(':scope > summary').click();
      const demoWordLink = afTab
        .getByTestId('overview-exam-words')
        .locator('a[data-overview-lookup-link="words"]')
        .first();
      await expect(demoWordLink).toHaveAttribute(
        'href',
        '/lessons/demof-lesson-own?beat=beat_1_catalog_intake&from=lookup'
      );
      await demoWordLink.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await afTab.waitForTimeout(100);
      const demoScrollBefore = await afTab.evaluate(() => window.scrollY);
      expect(demoScrollBefore).toBeGreaterThan(0);

      await demoWordLink.click();
      await expect(afTab).toHaveURL(
        /\/lessons\/demof-lesson-own\?beat=beat_1_catalog_intake&from=lookup$/,
        { timeout: 15_000 }
      );

      // Browser Back to demo-f About -> restores ONLY demo-f's Exam words section + scroll
      await afTab.goBack();
      await expect(afTab).toHaveURL(/\/course\/overview\?exam=demo-f$/, { timeout: 15_000 });
      await expect(afTab.getByTestId('overview-section-words')).toHaveJSProperty('open', true);
      await expect(afTab.getByTestId('overview-section-differences')).toHaveJSProperty(
        'open',
        false
      );
      await expect
        .poll(
          async () => Math.abs((await afTab.evaluate(() => window.scrollY)) - demoScrollBefore),
          { timeout: 5_000 }
        )
        .toBeLessThanOrEqual(50);

      // Returning to ccar-f About restores ccar-f's Differences section + exact diff item + scroll!
      await afTab.goto('/course/overview?exam=ccar-f');
      await expect(afTab.getByTestId('overview-section-differences')).toHaveJSProperty(
        'open',
        true
      );
      await expect(afTab.getByTestId(`guide-diff-item-${AF_DIFF_ID}`)).toHaveJSProperty(
        'open',
        true
      );
      await expect(afTab.getByTestId('overview-section-words')).toHaveJSProperty('open', false);
      await expect
        .poll(
          async () => Math.abs((await afTab.evaluate(() => window.scrollY)) - afScrollBefore),
          { timeout: 5_000 }
        )
        .toBeLessThanOrEqual(50);

      // Also verify demoTab independently restores its own demo-f Differences lookup on Back
      await demoTab.goto('/course/overview?exam=demo-f');
      await demoTab.getByTestId('overview-section-differences').locator(':scope > summary').click();
      const demoDiffItem = demoTab.getByTestId(`guide-diff-item-${DEMOF_DIFF_ID}`);
      await demoDiffItem.locator(':scope > summary').click();
      const demoDiffLink = demoDiffItem.locator('a[data-overview-lookup-link="differences"]');
      await expect(demoDiffLink).toHaveAttribute(
        'href',
        '/lessons/demof-lesson-own?beat=beat_2_loan_rules&from=lookup'
      );
      await demoDiffLink.click();
      await expect(demoTab).toHaveURL(
        /\/lessons\/demof-lesson-own\?beat=beat_2_loan_rules&from=lookup$/,
        { timeout: 15_000 }
      );
      await demoTab.goBack();
      await expect(demoTab).toHaveURL(/\/course\/overview\?exam=demo-f$/, { timeout: 15_000 });
      await expect(demoTab.getByTestId('overview-section-differences')).toHaveJSProperty(
        'open',
        true
      );
      await expect(demoTab.getByTestId(`guide-diff-item-${DEMOF_DIFF_ID}`)).toHaveJSProperty(
        'open',
        true
      );
    } finally {
      await configureOfflineTutorAdapter(afTab, { reset: true }).catch(() => {});
      verifyOfflineAf();
      verifyOfflineDemo();
      await demoTab.close().catch(() => {});
    }
  });
});
