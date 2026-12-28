import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { PATCH as surfacePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet, POST as sessionPost } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { decideStoredDraft, type StoredSurfaceDraft } from '@/lib/a2ui/draft-sync';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import {
  compileArchitectureDiagramSurface,
  extractSurfaceState,
} from '@/lib/a2ui/server-compiler';
import { upsertProductionSurface } from '@/lib/a2ui/surface-store';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { GUEST_LESSON_ID } from '@/lib/auth/guest';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { PersistedSurfaceDTO, SessionStateResponse } from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  TEST_SESSION_COOKIE_NAME,
  createFixedClock,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3571';
const CONTENT_DIR = path.resolve(process.cwd(), 'content');

const LESSON_111 = 'topic-1-1-lesson-1';
const LESSON_221 = 'topic-2-2-lesson-1';
const LESSON_511 = 'topic-5-1-lesson-1';

const LESSON_SOURCE_PATHS = [
  { lessonId: LESSON_111, domainDir: 'domain-1', file: 'lessons/domain-1/topic-1-1-lesson-1.yaml' },
  { lessonId: LESSON_221, domainDir: 'domain-2', file: 'lessons/domain-2/topic-2-2-lesson-1.yaml' },
  { lessonId: LESSON_511, domainDir: 'domain-5', file: 'lessons/domain-5/topic-5-1-lesson-1.yaml' },
] as const;

const PRE160_ASSET_IDS = {
  [LESSON_111]: [
    'asset_d1_t1_l1_loop_arch',
    'asset_d1_t1_l1_stop_reason_check',
    'asset_d1_t1_l1_limit_check',
  ],
  [LESSON_221]: [
    'asset_d2_t2_l1_error_walkthrough',
    'asset_d2_t2_l1_concept_check',
  ],
  [LESSON_511]: [
    'asset_d5_t1_l1_request_tools_check',
    'asset_d5_t1_l1_request_guides_check',
    'asset_d5_t1_l1_request_results_check',
    'asset_d5_t1_l1_budget_concept_check',
  ],
} as const;

const POST160_LAB_SURFACES = {
  [LESSON_111]: [
    { surfaceId: 'stage_asset_d1_t1_l1_visit_request', assetId: 'asset_d1_t1_l1_visit_request', kind: 'request_lab', form: 'turns' },
    { surfaceId: 'stage_asset_d1_t1_l1_stop_rule_lab', assetId: 'asset_d1_t1_l1_stop_rule_lab', kind: 'what_if_lab', form: 'guess_and_run' },
    { surfaceId: 'stage_asset_d1_t1_l1_next_message', assetId: 'asset_d1_t1_l1_next_message', kind: 'request_lab', form: 'build' },
    { surfaceId: 'stage_asset_d1_t1_l1_round_limit_lab', assetId: 'asset_d1_t1_l1_round_limit_lab', kind: 'what_if_lab', form: 'guess_and_run' },
  ],
  [LESSON_221]: [
    { surfaceId: 'stage_asset_d2_t2_l1_visible_failure_lab', assetId: 'asset_d2_t2_l1_visible_failure_lab', kind: 'what_if_lab', form: 'guess_and_run' },
    { surfaceId: 'stage_asset_d2_t2_l1_error_fields_lab', assetId: 'asset_d2_t2_l1_error_fields_lab', kind: 'what_if_lab', form: 'guess_and_run' },
    { surfaceId: 'stage_asset_d2_t2_l1_owl_search_lab', assetId: 'asset_d2_t2_l1_owl_search_lab', kind: 'what_if_lab', form: 'change_a_fact' },
    { surfaceId: 'stage_asset_d2_t2_l1_partial_invites_lab', assetId: 'asset_d2_t2_l1_partial_invites_lab', kind: 'what_if_lab', form: 'guess_and_run' },
  ],
  [LESSON_511]: [
    { surfaceId: 'stage_asset_d5_t1_l1_tools_request', assetId: 'asset_d5_t1_l1_tools_request', kind: 'request_lab', form: 'size' },
    { surfaceId: 'stage_asset_d5_t1_l1_guides_request', assetId: 'asset_d5_t1_l1_guides_request', kind: 'request_lab', form: 'size' },
    { surfaceId: 'stage_asset_d5_t1_l1_pitches_request', assetId: 'asset_d5_t1_l1_pitches_request', kind: 'request_lab', form: 'size' },
    { surfaceId: 'stage_asset_d5_t1_l1_cache_request', assetId: 'asset_d5_t1_l1_cache_request', kind: 'request_lab', form: 'order' },
  ],
} as const;

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function extractGuestCookiePair(res: Response): string {
  const cookies = res.headers.getSetCookie();
  expect(cookies.length).toBeGreaterThanOrEqual(1);
  return cookies[0].split(';')[0];
}

function makeTextSseResponse(content: string): Response {
  const body =
    [
      {
        id: 'chatcmpl_t171_txt',
        object: 'chat.completion.chunk',
        created: 1766900000,
        model: LITHOSAI_MODEL_ID,
        choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
      },
      {
        id: 'chatcmpl_t171_txt',
        object: 'chat.completion.chunk',
        created: 1766900000,
        model: LITHOSAI_MODEL_ID,
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: { prompt_tokens: 210, completion_tokens: 48, total_tokens: 258 },
      },
    ]
      .map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`)
      .join('') + 'data: [DONE]\n\n';
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function makeCorpusChunks(): RetrievedChunk[] {
  return [
    {
      id: 'agent-sdk/agent-loop#overview#000',
      score: null,
      chunkText:
        'Your harness calls the Messages API, inspects stop_reason, executes requested tools, and returns matched tool_result blocks in the next user message.',
      headingPath: 'Claude Agent SDK > Agent Loop',
      sectionKey: 'agent-sdk/agent-loop#overview',
      docSlug: 'agent-sdk/agent-loop',
      sourcePortal: 'code_docs',
      examDomains: ['d1'],
      taskStatements: ['1.1'],
      productArea: 'agent-sdk',
      scopeStatus: 'in_scope',
      symbols: ['stop_reason', 'tool_use', 'tool_result'],
      citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#overview',
      docTitle: 'Claude Agent SDK — Agent Loop',
      docVersion: '2026-12-28',
      chunkIndex: 0,
      chunkCount: 1,
    },
    {
      id: 'platform/handling-stop-reasons#overview#000',
      score: null,
      chunkText:
        'Always branch on stop_reason (tool_use, end_turn, max_tokens). Never execute partial tool_use blocks when stop_reason is max_tokens.',
      headingPath: 'Claude Platform > Handling Stop Reasons',
      sectionKey: 'platform/handling-stop-reasons#overview',
      docSlug: 'platform/handling-stop-reasons',
      sourcePortal: 'platform_docs',
      examDomains: ['d1'],
      taskStatements: ['1.1'],
      productArea: 'messages-api',
      scopeStatus: 'in_scope',
      symbols: ['stop_reason', 'end_turn', 'max_tokens'],
      citationUrl: 'https://docs.anthropic.com/en/docs/build-with-claude/handling-stop-reasons',
      docTitle: 'Handling Stop Reasons',
      docVersion: '2026-12-28',
      chunkIndex: 0,
      chunkCount: 1,
    },
    {
      id: 'mcp/spec-server-tools#errors#000',
      score: null,
      chunkText:
        'Return execution failures as tool results with isError: true so Claude can recover; distinguish empty query results (isError: false) from tool errors.',
      headingPath: 'MCP Specification > Tools > Error Handling',
      sectionKey: 'mcp/spec-server-tools#errors',
      docSlug: 'mcp/spec-server-tools',
      sourcePortal: 'mcp_spec',
      examDomains: ['d2'],
      taskStatements: ['2.2'],
      productArea: 'mcp',
      scopeStatus: 'in_scope',
      symbols: ['isError'],
      citationUrl: 'https://modelcontextprotocol.io/specification/server/tools#error-handling',
      docTitle: 'MCP Specification — Server Tools',
      docVersion: '2026-12-28',
      chunkIndex: 0,
      chunkCount: 1,
    },
    {
      id: 'claude-code/context-window#budget#000',
      score: null,
      chunkText:
        'Keep tool definitions focused, load specialty guides progressively, trim raw tool outputs, and place static prefix content before dynamic per-turn values.',
      headingPath: 'Claude Code > Context Window',
      sectionKey: 'claude-code/context-window#budget',
      docSlug: 'claude-code/context-window',
      sourcePortal: 'code_docs',
      examDomains: ['d5'],
      taskStatements: ['5.1'],
      productArea: 'claude-code',
      scopeStatus: 'in_scope',
      symbols: ['tools', 'system', 'messages'],
      citationUrl: 'https://code.claude.com/docs/en/context-window',
      docTitle: 'Claude Code — Context Window',
      docVersion: '2026-12-28',
      chunkIndex: 0,
      chunkCount: 1,
    },
  ];
}

function buildLegacyPre160Assets(): Record<string, Record<string, unknown>> {
  const makeCheck = (params: {
    asset_id: string;
    lesson_id: string;
    title: string;
    check_id: string;
    check_kind: 'single_choice' | 'spot_the_bug';
    task_statement_id: string;
    doc_slug: string;
    prompt_markdown: string;
    code_snippet?: string;
    options: Array<{ option_id: string; label: string; rationale: string }>;
    correct_option_id: string;
    explanation_summary: string;
  }): Record<string, unknown> => ({
    asset_id: params.asset_id,
    lesson_id: params.lesson_id,
    widget_kind: 'concept_check',
    title: params.title,
    check_id: params.check_id,
    check_kind: params.check_kind,
    task_statement_ids: [params.task_statement_id],
    source_refs: [{ ref_type: 'doc_slug', ref_value: params.doc_slug, scope_constraint: 'standard' }],
    tutor_notes: 'Legacy pre-#160 check used to verify release migration.',
    prompt_markdown: params.prompt_markdown,
    ...(params.code_snippet
      ? { code_language: 'typescript', code_snippet: params.code_snippet }
      : {}),
    options: params.options.map(({ option_id, label }) => ({ option_id, label })),
    server_only: {
      correct_option_ids: [params.correct_option_id],
      per_option_rationales: Object.fromEntries(
        params.options.map((o) => [o.option_id, o.rationale])
      ),
      explanation_summary: params.explanation_summary,
      grading_source_refs: [
        { ref_type: 'doc_slug', ref_value: params.doc_slug, scope_constraint: 'standard' },
      ],
    },
  });

  return {
    // 1.1.1 legacy widgets: architecture_diagram (Steps 1 & 3), concept_check (Steps 2 & 4)
    asset_d1_t1_l1_loop_arch: {
      asset_id: 'asset_d1_t1_l1_loop_arch',
      lesson_id: LESSON_111,
      widget_kind: 'architecture_diagram',
      title: 'Model-Driven Agentic Loop Control Flow',
      subtitle: 'How stop_reason drives tool runs, clean endings, and cut-off replies',
      layout: 'dag_tb',
      task_statement_ids: ['1.1'],
      source_refs: [
        { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
        {
          ref_type: 'doc_slug',
          ref_value: 'platform/handling-stop-reasons',
          scope_constraint: 'standard',
        },
      ],
      tutor_notes: 'Legacy pre-#160 architecture diagram for Steps 1 and 3 of Lesson 1.1.1.',
      nodes: [
        { id: 'user_goal', label: 'User Request', role: 'user', detail: 'Initial task prompt.' },
        { id: 'loop_harness', label: 'Agentic Loop Harness', role: 'agent', detail: 'Sends messages and tools.' },
        { id: 'stop_router', label: 'stop_reason Evaluator', role: 'policy', detail: 'Checks tool_use, end_turn, max_tokens.' },
        { id: 'tool_runner', label: 'Tool Executor', role: 'tool', detail: 'Runs requested tools and returns tool_result.' },
      ],
      edges: [
        { from: 'user_goal', to: 'loop_harness', label: 'Append prompt', kind: 'data' },
        { from: 'loop_harness', to: 'stop_router', label: 'Inspect stop_reason', kind: 'data' },
        { from: 'stop_router', to: 'tool_runner', label: "stop_reason === 'tool_use'", kind: 'data' },
        { from: 'tool_runner', to: 'loop_harness', label: 'Append tool_result', kind: 'data' },
      ],
    },
    asset_d1_t1_l1_stop_reason_check: makeCheck({
      asset_id: 'asset_d1_t1_l1_stop_reason_check',
      lesson_id: LESSON_111,
      title: 'Spot the Bug: Fragile Agentic Loop Termination',
      check_id: 'chk_d1_t1_l1_stop_reason',
      check_kind: 'spot_the_bug',
      task_statement_id: '1.1',
      doc_slug: 'platform/handling-stop-reasons',
      prompt_markdown: 'Which change fixes how the loop decides what to do next?',
      code_snippet:
        'if (text.includes("FINAL_ANSWER") || !hasToolBlock(res.content)) { return text; }',
      options: [
        { option_id: 'opt_r9dwq6s4', label: 'Keep checking FINAL_ANSWER alongside stop_reason.', rationale: 'Prose markers still misfire.' },
        { option_id: 'opt_gb5qh55c', label: 'Branch strictly on res.stop_reason (tool_use, end_turn, max_tokens).', rationale: 'stop_reason is authoritative.' },
        { option_id: 'opt_d39gyzmf', label: 'Always execute any tool block even on max_tokens.', rationale: 'Cut-off tool calls are incomplete.' },
        { option_id: 'opt_pczpg7hb', label: 'Stop as soon as any text block appears.', rationale: 'Claude often narrates beside a tool call.' },
      ],
      correct_option_id: 'opt_gb5qh55c',
      explanation_summary: 'Always branch on stop_reason instead of text heuristics.',
    }),
    asset_d1_t1_l1_limit_check: makeCheck({
      asset_id: 'asset_d1_t1_l1_limit_check',
      lesson_id: LESSON_111,
      title: 'Quick Check: Safe Round Caps',
      check_id: 'chk_d1_t1_l1_limit',
      check_kind: 'single_choice',
      task_statement_id: '1.1',
      doc_slug: 'agent-sdk/agent-loop',
      prompt_markdown: 'How should a loop limit protect against runaway tool calls?',
      options: [
        { option_id: 'opt_k4m9w2p7', label: 'Use stop_reason as the normal stop rule plus a round cap as a safety ceiling.', rationale: 'Combines normal completion with bounded failure.' },
        { option_id: 'opt_v6n3x8b5', label: 'Stop every task after exactly two tool calls.', rationale: 'Cuts off valid multi-step tasks.' },
        { option_id: 'opt_r7j2q5t9', label: 'Remove round limits entirely so long tasks finish.', rationale: 'Leaves retry loops unbounded.' },
        { option_id: 'opt_h8d4c6f3', label: 'Count only failed tool calls toward the cap.', rationale: 'Successful loops can still spin forever.' },
      ],
      correct_option_id: 'opt_k4m9w2p7',
      explanation_summary: 'Let stop_reason end normal turns and keep a safety ceiling for runaway loops.',
    }),

    // 2.2.1 legacy widgets: scenario_walkthrough (Steps 1, 2, 4), concept_check (Step 3)
    asset_d2_t2_l1_error_walkthrough: {
      asset_id: 'asset_d2_t2_l1_error_walkthrough',
      lesson_id: LESSON_221,
      widget_kind: 'scenario_walkthrough',
      title: 'Handling MCP Tool Failures in Production',
      subtitle: 'Pre-#160 multi-stage error walkthrough',
      task_statement_ids: ['2.2'],
      source_refs: [
        { ref_type: 'doc_slug', ref_value: 'mcp/spec-server-tools', scope_constraint: 'standard' },
      ],
      tutor_notes: 'Legacy pre-#160 scenario walkthrough for Steps 1, 2, and 4 of Lesson 2.2.1.',
      stages: [
        {
          stage_id: 'stage_1_timeout',
          beat_id: 'beat_1_protocol_vs_tool_errors',
          title: 'Upstream Timeout',
          prompt_markdown: 'The booking backend timed out while fetching open seats.',
          choices: [
            {
              choice_id: 'ch_s1_retryable_tool_error',
              label: 'Return tool result with isError: true, transient, isRetryable: true',
              summary: 'Keeps the failure visible to Claude for a safe retry.',
              consequence_markdown: 'Claude sees the transient tool error and retries safely.',
              tradeoff_note: 'Execution failures belong in tool results with isError: true.',
              risk_level: 'low',
              next_stage_id: 'stage_2_category_sort',
            },
            {
              choice_id: 'ch_s1_protocol_error',
              label: 'Return JSON-RPC protocol error -32603',
              summary: 'Hides recovery details behind a protocol error.',
              consequence_markdown: 'The host may hide the protocol error from Claude.',
              tradeoff_note: 'Reserve JSON-RPC errors for protocol failures.',
              risk_level: 'high',
              next_stage_id: 'stage_2_category_sort',
            },
          ],
        },
        {
          stage_id: 'stage_2_category_sort',
          beat_id: 'beat_2_structured_error_taxonomy',
          title: 'Category & Retry Metadata',
          prompt_markdown: 'A caller passed a malformed customer ID.',
          choices: [
            {
              choice_id: 'ch_s2_validation_no_retry',
              label: 'Return isError: true, validation, isRetryable: false with format guidance',
              summary: 'Guides Claude to fix the input instead of retrying blindly.',
              consequence_markdown: 'Claude corrects the malformed ID on the next call.',
              tradeoff_note: 'Validation errors are not retryable unchanged.',
              risk_level: 'low',
              next_stage_id: 'stage_4_partial_success',
            },
            {
              choice_id: 'ch_s2_generic_retry',
              label: 'Return isError: true, transient, isRetryable: true',
              summary: 'Encourages useless retries with the same bad ID.',
              consequence_markdown: 'Claude repeats the same invalid call.',
              tradeoff_note: 'Never mark validation failures as retryable.',
              risk_level: 'high',
              next_stage_id: 'stage_4_partial_success',
            },
          ],
        },
        {
          stage_id: 'stage_4_partial_success',
          beat_id: 'beat_4_actionable_recovery_and_escalation',
          title: 'Partial Failure Recovery',
          prompt_markdown: 'Two items succeeded and the third failed on a brief outage.',
          choices: [
            {
              choice_id: 'ch_s4_partial_scoped_retry',
              label: 'Name the two saved items and scope the retry to the one that failed',
              summary: 'Prevents duplicate side effects on retry.',
              consequence_markdown: 'Claude retries only the failed item safely.',
              tradeoff_note: 'Always name what succeeded before retrying.',
              risk_level: 'low',
              next_stage_id: null,
            },
            {
              choice_id: 'ch_s4_retry_all',
              label: 'Ask Claude to re-run all three items from scratch',
              summary: 'Risks duplicating the two already-saved items.',
              consequence_markdown: 'The first two items get duplicated.',
              tradeoff_note: 'Scope retries to only the unfinished item.',
              risk_level: 'high',
              next_stage_id: null,
            },
          ],
        },
      ],
    },
    asset_d2_t2_l1_concept_check: makeCheck({
      asset_id: 'asset_d2_t2_l1_concept_check',
      lesson_id: LESSON_221,
      title: 'Quick check: Reporting a Long Search Result',
      check_id: 'chk_d2_t2_l1_mcp_iserror',
      check_kind: 'single_choice',
      task_statement_id: '2.2',
      doc_slug: 'mcp/spec-server-tools',
      prompt_markdown: 'The search succeeded with 120 matches and returns 50 per page. What should it return?',
      options: [
        { option_id: 'opt_mmwbvgty', label: 'isError: false with 50 items and totalCount: 50', rationale: 'Hides the other 70 matches.' },
        { option_id: 'opt_vqy32kf6', label: 'isError: false with 50 items, totalCount: 120, and page 2 hint', rationale: 'Accurate success with pagination hint.' },
        { option_id: 'opt_vdmydrr7', label: 'isError: true with retryable transient flag', rationale: 'Nothing failed.' },
        { option_id: 'opt_22rbr4mx', label: 'isError: false with an empty list and totalCount: 120', rationale: 'Drops 50 valid results.' },
      ],
      correct_option_id: 'opt_vqy32kf6',
      explanation_summary: 'Report successful partial lists with isError: false, full totalCount, and next-page guidance.',
    }),

    // 5.1.1 legacy widgets: 4 inline concept_checks across Steps 1..4
    asset_d5_t1_l1_request_tools_check: makeCheck({
      asset_id: 'asset_d5_t1_l1_request_tools_check',
      lesson_id: LESSON_511,
      title: 'Spot the Bug: The Tools in a Clinic Request',
      check_id: 'chk_d5_t1_l1_request_tools',
      check_kind: 'spot_the_bug',
      task_statement_id: '5.1',
      doc_slug: 'claude-code/context-window',
      prompt_markdown: 'Which change to tools frees context space without breaking calls?',
      code_snippet: 'const request = { model, tools: [findOpenSlots, bookVisit, moveVisit, sendReminder], messages };',
      options: [
        { option_id: 'opt_q7mzk3wd', label: 'Strip every tool down to its bare name.', rationale: 'Claude cannot infer inputs.' },
        { option_id: 'opt_h4vtr8xn', label: 'Add a rule asking Claude to ignore sample responses.', rationale: 'Tokens are still consumed.' },
        { option_id: 'opt_c9wfp2jb', label: 'Keep parameter descriptions and trim bloated sample responses.', rationale: 'Preserves accuracy while shrinking context.' },
        { option_id: 'opt_n3xgd6ty', label: 'Merge all four tools and keep the sample pages.', rationale: 'Same bloat plus tool confusion.' },
      ],
      correct_option_id: 'opt_c9wfp2jb',
      explanation_summary: 'Keep concise parameter descriptions and cut redundant sample payloads.',
    }),
    asset_d5_t1_l1_request_guides_check: makeCheck({
      asset_id: 'asset_d5_t1_l1_request_guides_check',
      lesson_id: LESSON_511,
      title: 'Spot the Bug: The Manuals in a Clinic Request',
      check_id: 'chk_d5_t1_l1_request_guides',
      check_kind: 'spot_the_bug',
      task_statement_id: '5.1',
      doc_slug: 'claude-code/context-window',
      prompt_markdown: 'How should specialty manuals be loaded into system context?',
      code_snippet: 'const system = [BOOKING_POLICY, MRI_SEDATION, FASTING_BLOODWORK, ...OTHER_MANUALS].join("\\n\\n");',
      options: [
        { option_id: 'opt_guides_all', label: 'Keep all 14 manuals preloaded on every request.', rationale: 'Fills context on routine turns.' },
        { option_id: 'opt_guides_index', label: 'Keep core booking policy loaded and fetch specialty guides from an index on demand.', rationale: 'Progressive disclosure keeps routine turns lean.' },
        { option_id: 'opt_guides_none', label: 'Delete all specialty manuals without an index.', rationale: 'Claude misses required safety rules.' },
        { option_id: 'opt_guides_user', label: 'Repeat all manuals inside every user message.', rationale: 'Wastes even more context.' },
      ],
      correct_option_id: 'opt_guides_index',
      explanation_summary: 'Keep core rules loaded and retrieve rare guides on demand.',
    }),
    asset_d5_t1_l1_request_results_check: makeCheck({
      asset_id: 'asset_d5_t1_l1_request_results_check',
      lesson_id: LESSON_511,
      title: 'Spot the Bug: Raw Tool Output Bloat',
      check_id: 'chk_d5_t1_l1_request_results',
      check_kind: 'spot_the_bug',
      task_statement_id: '5.1',
      doc_slug: 'claude-code/context-window',
      prompt_markdown: 'How should verbose tool payloads be shaped before adding them to messages?',
      code_snippet: 'return { type: "tool_result", tool_use_id, content: JSON.stringify(fullDatabaseDump) };',
      options: [
        { option_id: 'opt_results_trim', label: 'Return only the needed fields plus a compact summary count.', rationale: 'Saves context without losing key facts.' },
        { option_id: 'opt_results_raw', label: 'Always return every column and audit log.', rationale: 'Floods the context window.' },
        { option_id: 'opt_results_drop', label: 'Return an empty string and let Claude guess.', rationale: 'Removes facts Claude needs.' },
        { option_id: 'opt_results_repeat', label: 'Duplicate the payload in system and user.', rationale: 'Doubles token usage.' },
      ],
      correct_option_id: 'opt_results_trim',
      explanation_summary: 'Trim raw tool outputs to relevant fields before returning them to Claude.',
    }),
    asset_d5_t1_l1_budget_concept_check: makeCheck({
      asset_id: 'asset_d5_t1_l1_budget_concept_check',
      lesson_id: LESSON_511,
      title: 'Quick Check: Prefix Stability',
      check_id: 'chk_d5_t1_l1_budget_concept',
      check_kind: 'single_choice',
      task_statement_id: '5.1',
      doc_slug: 'claude-code/context-window',
      prompt_markdown: 'Where should changing per-request values sit to preserve cached prefix reuse?',
      options: [
        { option_id: 'opt_prefix_end', label: 'Place stable tools and rules first, and changing values last.', rationale: 'Longest identical prefix stays reusable.' },
        { option_id: 'opt_prefix_start', label: 'Put timestamps and counters right at the start of the system prompt.', rationale: 'Invalidates everything after them.' },
        { option_id: 'opt_prefix_middle', label: 'Shuffle sections between requests.', rationale: 'Reordering breaks prefix matching.' },
        { option_id: 'opt_prefix_reset', label: 'Drop earlier conversation turns on every call.', rationale: 'Loses necessary context.' },
      ],
      correct_option_id: 'opt_prefix_end',
      explanation_summary: 'Put unchanging instructions first and per-request values last.',
    }),
  };
}

async function writeSubsetSyllabus(targetDir: string): Promise<void> {
  const fullSyllabus = parseYaml(
    await fs.readFile(path.join(CONTENT_DIR, 'syllabus.yaml'), 'utf8')
  ) as {
    exam_domains: Array<{ domain_id: string }>;
    task_statements: Array<{ task_statement_id: string; domain_id: string }>;
    topics: Array<{ topic_id: string; domain_id: string; task_statement_ids: string[] }>;
    [key: string]: unknown;
  };
  const keepTopics = new Set(['topic-1-1', 'topic-2-2', 'topic-5-1']);
  const keptTopics = fullSyllabus.topics.filter((t) => keepTopics.has(t.topic_id));
  const keepTasks = new Set(keptTopics.flatMap((t) => t.task_statement_ids));
  const keepDomains = new Set(keptTopics.map((t) => t.domain_id));
  const subsetSyllabus = {
    ...fullSyllabus,
    syllabus_scope: 'subset',
    exam_domains: fullSyllabus.exam_domains.filter((d) => keepDomains.has(d.domain_id)),
    task_statements: fullSyllabus.task_statements.filter((t) =>
      keepTasks.has(t.task_statement_id)
    ),
    topics: keptTopics,
  };
  await fs.writeFile(path.join(targetDir, 'syllabus.yaml'), stringifyYaml(subsetSyllabus), 'utf8');
}

async function writeComputedApprovals(targetDir: string): Promise<void> {
  // Write stub approvals first so manifest reference exists, then compute exact lesson hashes.
  await fs.writeFile(
    path.join(targetDir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals: [] }),
    'utf8'
  );
  const loaded = await loadContentRelease({ dir: targetDir, requireApprovals: false });
  const approvals = loaded.lessons.map((entry) => ({
    target_type: 'lesson',
    target_id: entry.lesson.lesson_id,
    content_sha256: computeLessonBundleSha256(
      entry.lesson as Record<string, unknown>,
      entry.assets.map((a) => a.asset)
    ),
    approved_by: 'migration-test@introspect.test',
    approved_at: '2026-12-28T12:00:00Z',
    adjudications: [],
  }));
  await fs.writeFile(
    path.join(targetDir, 'approvals.yaml'),
    stringifyYaml({ schema_version: 1, approvals }),
    'utf8'
  );
}

async function buildPre160ReleaseDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t171-pre160-'));
  await fs.mkdir(path.join(dir, 'lessons'), { recursive: true });
  await fs.mkdir(path.join(dir, 'assets'), { recursive: true });
  await writeSubsetSyllabus(dir);

  const legacyAssets = buildLegacyPre160Assets();
  const widgetAssetPaths: string[] = [];
  const lessonPaths: string[] = [];

  const beatBindingsByLesson: Record<string, string[][]> = {
    [LESSON_111]: [
      ['asset_d1_t1_l1_loop_arch'],
      ['asset_d1_t1_l1_stop_reason_check'],
      ['asset_d1_t1_l1_loop_arch'],
      ['asset_d1_t1_l1_limit_check'],
    ],
    [LESSON_221]: [
      ['asset_d2_t2_l1_error_walkthrough'],
      ['asset_d2_t2_l1_error_walkthrough'],
      ['asset_d2_t2_l1_concept_check'],
      ['asset_d2_t2_l1_error_walkthrough'],
    ],
    [LESSON_511]: [
      ['asset_d5_t1_l1_request_tools_check'],
      ['asset_d5_t1_l1_request_guides_check'],
      ['asset_d5_t1_l1_request_results_check'],
      ['asset_d5_t1_l1_budget_concept_check'],
    ],
  };

  for (const [assetId, doc] of Object.entries(legacyAssets)) {
    const relPath = `assets/${assetId}.yaml`;
    await fs.writeFile(path.join(dir, relPath), stringifyYaml(doc), 'utf8');
    widgetAssetPaths.push(relPath);
  }

  for (const spec of LESSON_SOURCE_PATHS) {
    const rawLesson = parseYaml(
      await fs.readFile(path.join(CONTENT_DIR, spec.file), 'utf8')
    ) as {
      lesson_id: string;
      widget_asset_ids: string[];
      quiz_asset_ids: string[];
      teaching_beats: Array<{ beat_id: string; asset_ids?: string[]; [key: string]: unknown }>;
      [key: string]: unknown;
    };

    const bindings = beatBindingsByLesson[spec.lessonId];
    rawLesson.widget_asset_ids = [...PRE160_ASSET_IDS[spec.lessonId]];
    rawLesson.teaching_beats = rawLesson.teaching_beats.map((beat, idx) => {
      const nextBeat: Record<string, unknown> = { ...beat, asset_ids: bindings[idx] };
      delete nextBeat.another_way_simulators;
      return nextBeat as { beat_id: string; asset_ids?: string[]; [key: string]: unknown };
    });

    const lessonRel = `lessons/${spec.lessonId}.yaml`;
    await fs.writeFile(path.join(dir, lessonRel), stringifyYaml(rawLesson), 'utf8');
    lessonPaths.push(lessonRel);

    for (const qid of rawLesson.quiz_asset_ids) {
      const srcQuizPath = path.join(CONTENT_DIR, 'assets', spec.domainDir, `${qid}.yaml`);
      const quizRel = `assets/${qid}.yaml`;
      if (spec.lessonId === LESSON_111) {
        // Mirror the real pre-#160 vs post-#160 git diff where Lesson 1.1.1 quiz text was updated
        // (producing a different authored_content_sha256) while 2.2.1 and 5.1.1 quizzes stayed identical.
        const quizDoc = parseYaml(await fs.readFile(srcQuizPath, 'utf8')) as {
          server_only: { explanation_summary: string; [k: string]: unknown };
          [k: string]: unknown;
        };
        quizDoc.server_only.explanation_summary = `${quizDoc.server_only.explanation_summary} (pre-160 wording)`;
        await fs.writeFile(path.join(dir, quizRel), stringifyYaml(quizDoc), 'utf8');
      } else {
        await fs.copyFile(srcQuizPath, path.join(dir, quizRel));
      }
      widgetAssetPaths.push(quizRel);
    }
  }

  await fs.writeFile(
    path.join(dir, 'release-manifest.yaml'),
    stringifyYaml({
      schema_version: 1,
      version_label: 't171-pre160-v1',
      pinecone_namespace: 'ns-t171-pre160',
      corpus_version: '2026-12-23',
      syllabus: 'syllabus.yaml',
      lessons: lessonPaths,
      widget_assets: widgetAssetPaths,
      topic_tests: [],
      mock_exams: [],
      approvals: 'approvals.yaml',
    }),
    'utf8'
  );
  await writeComputedApprovals(dir);
  return dir;
}

async function buildPost160ReleaseDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t171-post160-'));
  await fs.mkdir(path.join(dir, 'lessons'), { recursive: true });
  await fs.mkdir(path.join(dir, 'assets'), { recursive: true });
  await writeSubsetSyllabus(dir);

  const lessonPaths: string[] = [];
  const widgetAssetPaths: string[] = [];

  for (const spec of LESSON_SOURCE_PATHS) {
    const srcLessonPath = path.join(CONTENT_DIR, spec.file);
    const lessonDoc = parseYaml(await fs.readFile(srcLessonPath, 'utf8')) as {
      lesson_id: string;
      widget_asset_ids: string[];
      quiz_asset_ids: string[];
      teaching_beats: Array<Record<string, unknown>>;
      [key: string]: unknown;
    };
    lessonDoc.teaching_beats = lessonDoc.teaching_beats.map((beat) => {
      const nextBeat = { ...beat };
      delete nextBeat.another_way_simulators;
      return nextBeat;
    });
    const lessonRel = `lessons/${spec.lessonId}.yaml`;
    await fs.writeFile(path.join(dir, lessonRel), stringifyYaml(lessonDoc), 'utf8');
    lessonPaths.push(lessonRel);

    for (const assetId of [...lessonDoc.widget_asset_ids, ...lessonDoc.quiz_asset_ids]) {
      const srcAssetPath = path.join(CONTENT_DIR, 'assets', spec.domainDir, `${assetId}.yaml`);
      const assetRel = `assets/${assetId}.yaml`;
      await fs.copyFile(srcAssetPath, path.join(dir, assetRel));
      widgetAssetPaths.push(assetRel);
    }
  }

  await fs.writeFile(
    path.join(dir, 'release-manifest.yaml'),
    stringifyYaml({
      schema_version: 1,
      version_label: 't171-post160-v2',
      pinecone_namespace: 'ns-t171-post160',
      corpus_version: '2026-12-28',
      syllabus: 'syllabus.yaml',
      lessons: lessonPaths,
      widget_assets: widgetAssetPaths,
      topic_tests: [],
      mock_exams: [],
      approvals: 'approvals.yaml',
    }),
    'utf8'
  );
  await writeComputedApprovals(dir);
  return dir;
}

async function getLessonSession(
  cookie: string,
  query: { lessonId?: string; sessionId?: string }
): Promise<SessionStateResponse & { progress: NonNullable<SessionStateResponse['progress']> }> {
  const params = new URLSearchParams();
  if (query.lessonId) params.set('lessonId', query.lessonId);
  if (query.sessionId) params.set('sessionId', query.sessionId);
  const res = await sessionGet(
    new Request(`${APP_ORIGIN}/api/lesson/session?${params.toString()}`, {
      headers: { Cookie: cookie },
    })
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as SessionStateResponse;
  assertZeroSecretsSerialized(body, 'GET /api/lesson/session', {
    allowGradedFeedbackSlice: true,
  });
  expect(body.progress).toBeDefined();
  return body as SessionStateResponse & {
    progress: NonNullable<SessionStateResponse['progress']>;
  };
}

async function postProgress(
  cookie: string,
  payload: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await progressPost(
    new Request(`${APP_ORIGIN}/api/lesson/progress`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: APP_ORIGIN,
        Cookie: cookie,
      },
      body: JSON.stringify(payload),
    })
  );
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

async function patchSurfaceDraft(
  cookie: string,
  surfaceId: string,
  payload: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await surfacePatch(
    new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${encodeURIComponent(surfaceId)}/state`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Origin: APP_ORIGIN,
        Cookie: cookie,
      },
      body: JSON.stringify(payload),
    }),
    { params: Promise.resolve({ surfaceId }) }
  );
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

async function postSurfaceRpc(
  cookie: string,
  payload: Record<string, unknown>
): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await rpcPost(
    new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: APP_ORIGIN,
        Cookie: cookie,
      },
      body: JSON.stringify(payload),
    })
  );
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

function findSurface(surfaces: readonly PersistedSurfaceDTO[], surfaceId: string): PersistedSurfaceDTO {
  const found = surfaces.find((s) => s.surfaceId === surfaceId);
  expect(found, `Expected surface "${surfaceId}" to exist`).toBeDefined();
  return found!;
}

function getLabForm(surface: PersistedSurfaceDTO): string | null {
  const state = extractSurfaceState(surface.createSurfaceMessage);
  const lab = state.lab;
  if (lab && typeof lab === 'object' && !Array.isArray(lab) && typeof (lab as Record<string, unknown>).form === 'string') {
    return (lab as Record<string, unknown>).form as string;
  }
  return null;
}

describe('Ticket #171: Legacy Learner migration from pre-#160 Lesson widgets to new lab surfaces (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  const tempDirs: string[] = [];
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
    WORKOS_COOKIE_PASSWORD: process.env.WORKOS_COOKIE_PASSWORD,
    LITHOSAI_API_KEY: process.env.LITHOSAI_API_KEY,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('spec3_t171_mig');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    process.env.WORKOS_COOKIE_PASSWORD = 't171-migration-cookie-secret-at-least-32-bytes!';
    process.env.LITHOSAI_API_KEY = 't171-test-lithos-key';

    await runMigrations({ connectionString: db.connectionString });

    const pre160Dir = await buildPre160ReleaseDir();
    tempDirs.push(pre160Dir);
    await publishRelease({
      dir: pre160Dir,
      releaseId: 'rel-t171-pre160',
      namespace: 'ns-t171-pre160',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    const post160Dir = await buildPost160ReleaseDir();
    tempDirs.push(post160Dir);
    await publishRelease({
      dir: post160Dir,
      releaseId: 'rel-t171-post160',
      namespace: 'ns-t171-post160',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
  }, 60_000);

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    process.env.WORKOS_COOKIE_PASSWORD = prevEnv.WORKOS_COOKIE_PASSWORD;
    process.env.LITHOSAI_API_KEY = prevEnv.LITHOSAI_API_KEY;
    for (const dir of tempDirs) {
      await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
    await db.drop();
  });

  function installDefaultTestAdapters(): void {
    setServerClock(createFixedClock('2026-12-28T15:00:00.000Z'));
    setPineconeAdapter(createInMemoryPineconeAdapter(makeCorpusChunks()));
    setLithosAdapter({
      apiKey: 't171-test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        throw new Error('Unexpected LithosAI call during deterministic Lesson migration test');
      },
    });
  }

  it('migrates an in-progress Learner across Lessons 1.1.1, 2.2.1, and 5.1.1 with zero errors, preserving finished Steps and opening all 12 new lab surfaces cleanly', async () => {
    installDefaultTestAdapters();
    await activateRelease({
      releaseId: 'rel-t171-pre160',
      namespace: 'ns-t171-pre160',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    const learnerId = 'learner_t171_core';
    const cookie = cookieHeader(
      mintTestSessionToken({ workosUserId: learnerId, email: `${learnerId}@introspect.test` })
    );

    // ------------------------------------------------------------------------
    // 1. Seed pre-#160 Learner progress & drafts across 1.1.1, 2.2.1, and 5.1.1
    // ------------------------------------------------------------------------

    // Lesson 1.1.1: architecture_diagram on Step 1 (completed), concept_check on Step 2 (draft saved)
    const old111Start = await getLessonSession(cookie, { lessonId: LESSON_111 });
    expect(old111Start.pinnedContentReleaseId).toBe('rel-t171-pre160');
    expect(old111Start.widgetErrors ?? []).toEqual([]);
    const old111Step1Surface = findSurface(old111Start.surfaces, 'stage_asset_d1_t1_l1_loop_arch');
    expect(old111Step1Surface.widgetKind).toBe('architecture_diagram');

    const patch111Step1 = await patchSurfaceDraft(cookie, old111Step1Surface.surfaceId, {
      sessionId: old111Start.sessionId,
      expectedRevision: old111Step1Surface.revision,
      patch: { notes: 'Pre-160 Step 1 diagram note' },
    });
    expect(patch111Step1.status).toBe(200);

    const adv111 = await postProgress(cookie, {
      sessionId: old111Start.sessionId,
      action: 'advance_beat',
    });
    expect(adv111.status).toBe(200);

    const old111Step2 = await getLessonSession(cookie, { lessonId: LESSON_111 });
    expect(old111Step2.progress.completedBeats).toEqual([0]);
    expect(old111Step2.progress.currentBeatIndex).toBe(1);
    const old111Step2Surface = findSurface(
      old111Step2.surfaces,
      'inline_asset_d1_t1_l1_stop_reason_check'
    );
    expect(old111Step2Surface.widgetKind).toBe('concept_check');

    const patch111Step2 = await patchSurfaceDraft(cookie, old111Step2Surface.surfaceId, {
      sessionId: old111Start.sessionId,
      expectedRevision: old111Step2Surface.revision,
      patch: { selectedOptionId: 'opt_gb5qh55c' },
    });
    expect(patch111Step2.status).toBe(200);

    // Lesson 2.2.1: scenario_walkthrough on Step 1 (committed stage + completed),
    // Step 2 walkthrough draft + Step 3 concept_check draft, then back on Step 2
    const old221Start = await getLessonSession(cookie, { lessonId: LESSON_221 });
    expect(old221Start.pinnedContentReleaseId).toBe('rel-t171-pre160');
    expect(old221Start.widgetErrors ?? []).toEqual([]);
    const old221Walkthrough = findSurface(
      old221Start.surfaces,
      'stage_asset_d2_t2_l1_error_walkthrough'
    );
    expect(old221Walkthrough.widgetKind).toBe('scenario_walkthrough');

    const rpc221Stage1 = await postSurfaceRpc(cookie, {
      sessionId: old221Start.sessionId,
      surfaceId: old221Walkthrough.surfaceId,
      submissionId: 'sub_t171_221_s1',
      fn: 'commitScenarioStage',
      args: { stageId: 'stage_1_timeout', choiceId: 'ch_s1_retryable_tool_error' },
    });
    expect(rpc221Stage1.status).toBe(200);

    const adv221 = await postProgress(cookie, {
      sessionId: old221Start.sessionId,
      action: 'advance_beat',
    });
    expect(adv221.status).toBe(200);

    const old221Step2 = await getLessonSession(cookie, { lessonId: LESSON_221 });
    expect(old221Step2.progress.completedBeats).toEqual([0]);
    expect(old221Step2.progress.currentBeatIndex).toBe(1);
    const old221WalkthroughAfterRpc = findSurface(
      old221Step2.surfaces,
      'stage_asset_d2_t2_l1_error_walkthrough'
    );
    const patch221Step2 = await patchSurfaceDraft(cookie, old221WalkthroughAfterRpc.surfaceId, {
      sessionId: old221Start.sessionId,
      expectedRevision: old221WalkthroughAfterRpc.revision,
      patch: { selectedChoiceId: 'ch_s2_validation_no_retry' },
    });
    expect(patch221Step2.status).toBe(200);

    // Peek at Step 3 to open and draft the legacy concept_check, then return to Step 2
    expect(
      (await postProgress(cookie, { sessionId: old221Start.sessionId, action: 'go_to_beat', beatIndex: 2 }))
        .status
    ).toBe(200);
    const old221Step3 = await getLessonSession(cookie, { lessonId: LESSON_221 });
    const old221Check = findSurface(old221Step3.surfaces, 'inline_asset_d2_t2_l1_concept_check');
    expect(
      (
        await patchSurfaceDraft(cookie, old221Check.surfaceId, {
          sessionId: old221Start.sessionId,
          expectedRevision: old221Check.revision,
          patch: { selectedOptionId: 'opt_vqy32kf6' },
        })
      ).status
    ).toBe(200);
    expect(
      (await postProgress(cookie, { sessionId: old221Start.sessionId, action: 'go_to_beat', beatIndex: 1 }))
        .status
    ).toBe(200);

    // Lesson 5.1.1: inline concept_check on Step 1 (graded + completed), inline concept_check on Step 2 (draft saved)
    const old511Start = await getLessonSession(cookie, { lessonId: LESSON_511 });
    expect(old511Start.pinnedContentReleaseId).toBe('rel-t171-pre160');
    expect(old511Start.widgetErrors ?? []).toEqual([]);
    const old511Step1Check = findSurface(
      old511Start.surfaces,
      'inline_asset_d5_t1_l1_request_tools_check'
    );
    expect(old511Step1Check.widgetKind).toBe('concept_check');

    const rpc511Step1 = await postSurfaceRpc(cookie, {
      sessionId: old511Start.sessionId,
      surfaceId: old511Step1Check.surfaceId,
      submissionId: 'sub_t171_511_s1',
      fn: 'checkConceptAnswer',
      args: { selectedOptionId: 'opt_c9wfp2jb' },
    });
    expect(rpc511Step1.status).toBe(200);

    const adv511 = await postProgress(cookie, {
      sessionId: old511Start.sessionId,
      action: 'advance_beat',
    });
    expect(adv511.status).toBe(200);

    const old511Step2 = await getLessonSession(cookie, { lessonId: LESSON_511 });
    expect(old511Step2.progress.completedBeats).toEqual([0]);
    expect(old511Step2.progress.currentBeatIndex).toBe(1);
    const old511Step2Check = findSurface(
      old511Step2.surfaces,
      'inline_asset_d5_t1_l1_request_guides_check'
    );
    const patch511Step2 = await patchSurfaceDraft(cookie, old511Step2Check.surfaceId, {
      sessionId: old511Start.sessionId,
      expectedRevision: old511Step2Check.revision,
      patch: { selectedOptionId: 'opt_guides_index' },
    });
    expect(patch511Step2.status).toBe(200);

    // ------------------------------------------------------------------------
    // 2. Activate the new post-#160 release with the 12 new lab assets
    // ------------------------------------------------------------------------
    await activateRelease({
      releaseId: 'rel-t171-post160',
      namespace: 'ns-t171-post160',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // ------------------------------------------------------------------------
    // 3. Reopen all 3 Lessons and verify clean migration & preserved progress
    // ------------------------------------------------------------------------
    const cases = [
      {
        lessonId: LESSON_111,
        sessionId: old111Start.sessionId,
        oldStep2Surface: old111Step2Surface,
        oldSurfaceIds: [
          'stage_asset_d1_t1_l1_loop_arch',
          'inline_asset_d1_t1_l1_stop_reason_check',
        ],
        expectedStep2: POST160_LAB_SURFACES[LESSON_111][1],
        allExpectedSteps: POST160_LAB_SURFACES[LESSON_111],
      },
      {
        lessonId: LESSON_221,
        sessionId: old221Start.sessionId,
        oldStep2Surface: old221WalkthroughAfterRpc,
        oldSurfaceIds: [
          'stage_asset_d2_t2_l1_error_walkthrough',
          'inline_asset_d2_t2_l1_concept_check',
        ],
        expectedStep2: POST160_LAB_SURFACES[LESSON_221][1],
        allExpectedSteps: POST160_LAB_SURFACES[LESSON_221],
      },
      {
        lessonId: LESSON_511,
        sessionId: old511Start.sessionId,
        oldStep2Surface: old511Step2Check,
        oldSurfaceIds: [
          'inline_asset_d5_t1_l1_request_tools_check',
          'inline_asset_d5_t1_l1_request_guides_check',
        ],
        expectedStep2: POST160_LAB_SURFACES[LESSON_511][1],
        allExpectedSteps: POST160_LAB_SURFACES[LESSON_511],
      },
    ] as const;

    for (const c of cases) {
      const migrated = await getLessonSession(cookie, { lessonId: c.lessonId });
      expect(migrated.sessionId).toBe(c.sessionId);
      expect(migrated.pinnedContentReleaseId).toBe('rel-t171-post160');
      expect(migrated.widgetErrors ?? []).toEqual([]);
      expect(migrated.progress.status).toBe('in_progress');
      expect(migrated.progress.completedBeats).toEqual([0]);
      expect(migrated.progress.currentBeatIndex).toBe(1);
      expect(migrated.progress.totalBeats).toBe(4);

      // Zero pre-#160 surfaces survive in HTTP response or Postgres `surfaces` table
      const returnedIds = new Set(migrated.surfaces.map((s) => s.surfaceId));
      for (const oldId of c.oldSurfaceIds) {
        expect(returnedIds.has(oldId)).toBe(false);
      }
      const dbSurfaces = await dbQuery<{ surface_id: string; widget_kind: string }>(
        `SELECT surface_id, widget_kind FROM surfaces WHERE session_id = $1`,
        [c.sessionId]
      );
      for (const oldId of c.oldSurfaceIds) {
        expect(dbSurfaces.rows.some((r) => r.surface_id === oldId)).toBe(false);
      }

      // Old submissions belonging to deleted legacy surfaces cascaded cleanly
      const orphanSubmissions = await dbQuery<{ submission_id: string }>(
        `SELECT submission_id FROM submissions
          WHERE session_id = $1 AND surface_id = ANY($2::text[])`,
        [c.sessionId, [...c.oldSurfaceIds]]
      );
      expect(orphanSubmissions.rows).toEqual([]);

      // New Step 2 lab opened cleanly as the active stage tab
      const step2Lab = findSurface(migrated.surfaces, c.expectedStep2.surfaceId);
      expect(step2Lab.placement).toBe('stage');
      expect(step2Lab.isActiveStageTab).toBe(true);
      expect(step2Lab.widgetKind).toBe(c.expectedStep2.kind);
      expect(step2Lab.assetId).toBe(c.expectedStep2.assetId);
      expect(getLabForm(step2Lab)).toBe(c.expectedStep2.form);
      assertZeroSecretsSerialized(step2Lab, `migrated lab ${step2Lab.surfaceId}`, {
        allowGradedFeedbackSlice: false,
      });

      // Stale client PATCH / RPC targeting the removed old Step 2 surface fails cleanly with 404
      const stalePatch = await patchSurfaceDraft(cookie, c.oldStep2Surface.surfaceId, {
        sessionId: c.sessionId,
        expectedRevision: c.oldStep2Surface.revision + 1,
        patch: { notes: 'stale offline edit' },
      });
      expect(stalePatch.status).toBe(404);

      const staleRpc = await postSurfaceRpc(cookie, {
        sessionId: c.sessionId,
        surfaceId: c.oldStep2Surface.surfaceId,
        submissionId: `sub_stale_${c.lessonId}`,
        fn: c.oldStep2Surface.widgetKind === 'scenario_walkthrough'
          ? 'commitScenarioStage'
          : 'checkConceptAnswer',
        args: c.oldStep2Surface.widgetKind === 'scenario_walkthrough'
          ? { stageId: 'stage_2_category_sort', choiceId: 'ch_s2_validation_no_retry' }
          : { selectedOptionId: 'opt_gb5qh55c' },
      });
      expect(staleRpc.status).toBe(404);

      // Client browser draft reconciliation discards stale draft for vanished pre-#160 surface cleanly
      const staleBrowserDraft: StoredSurfaceDraft = {
        learnerId,
        sessionId: c.sessionId,
        surfaceId: c.oldStep2Surface.surfaceId,
        baseRevision: c.oldStep2Surface.revision,
        baseState: {},
        patch: { selectedOptionId: 'stale_pre160_choice' },
        dirty: true,
        updatedAt: '2026-12-28T15:00:00.000Z',
        authoredContentSha256: c.oldStep2Surface.authoredContentSha256,
      };
      expect(decideStoredDraft(staleBrowserDraft, null)).toBe('purge');
    }

    // ------------------------------------------------------------------------
    // 4. Navigate across ALL 4 Steps of all 3 Lessons (all 12 new lab surfaces)
    //    and exercise real draft PATCH + live RPC across all 6 lab forms
    // ------------------------------------------------------------------------
    for (const c of cases) {
      for (const beatIndex of [0, 2, 3, 1]) {
        const nav = await postProgress(cookie, {
          sessionId: c.sessionId,
          action: 'go_to_beat',
          beatIndex,
        });
        expect(nav.status).toBe(200);
        const reloaded = await getLessonSession(cookie, { lessonId: c.lessonId });
        expect(reloaded.widgetErrors ?? []).toEqual([]);
        // Step 1 stays finished throughout navigation
        expect(reloaded.progress.completedBeats).toEqual([0]);
        expect(reloaded.progress.currentBeatIndex).toBe(beatIndex);
        const expected = c.allExpectedSteps[beatIndex];
        const labSurface = findSurface(reloaded.surfaces, expected.surfaceId);
        expect(labSurface.widgetKind).toBe(expected.kind);
        expect(labSurface.placement).toBe('stage');
        expect(getLabForm(labSurface)).toBe(expected.form);
      }
    }

    // Live RPC 1 — turns (1.1.1 Step 1: asset_d1_t1_l1_visit_request)
    const rpcTurns = await postSurfaceRpc(cookie, {
      sessionId: old111Start.sessionId,
      surfaceId: 'stage_asset_d1_t1_l1_visit_request',
      submissionId: 'sub_post160_turns_1',
      fn: 'runRequestLab',
      args: { action: { type: 'send' }, labDraft: { cardId: null }, actionCount: 0 },
    });
    expect(rpcTurns.status).toBe(200);
    expect((rpcTurns.body.result as Record<string, unknown>).form).toBe('turns');
    expect((rpcTurns.body.result as Record<string, unknown>).actionCount).toBe(1);

    // Live RPC 2 — guess_and_run (1.1.1 Step 2: asset_d1_t1_l1_stop_rule_lab) with draft PATCH first
    const reloaded111 = await getLessonSession(cookie, { lessonId: LESSON_111 });
    const stopRuleSurface = findSurface(reloaded111.surfaces, 'stage_asset_d1_t1_l1_stop_rule_lab');
    expect(
      (
        await patchSurfaceDraft(cookie, stopRuleSurface.surfaceId, {
          sessionId: old111Start.sessionId,
          expectedRevision: stopRuleSurface.revision,
          patch: {
            labDraft: {
              settings: { rule: 'stop_reason', cut_off: 'retry_higher' },
              guess: 'all_4',
            },
          },
        })
      ).status
    ).toBe(200);
    const rpcGuess111 = await postSurfaceRpc(cookie, {
      sessionId: old111Start.sessionId,
      surfaceId: stopRuleSurface.surfaceId,
      submissionId: 'sub_post160_guess_111',
      fn: 'runWhatIfLab',
      args: {
        action: { type: 'run' },
        labDraft: {
          settings: { rule: 'stop_reason', cut_off: 'retry_higher' },
          guess: 'all_4',
        },
        actionCount: 0,
      },
    });
    expect(rpcGuess111.status).toBe(200);
    expect((rpcGuess111.body.result as Record<string, unknown>).completed).toBe(true);

    // Live RPC 3 — build (1.1.1 Step 3: asset_d1_t1_l1_next_message)
    const rpcBuild = await postSurfaceRpc(cookie, {
      sessionId: old111Start.sessionId,
      surfaceId: 'stage_asset_d1_t1_l1_next_message',
      submissionId: 'sub_post160_build_1',
      fn: 'runRequestLab',
      args: {
        action: { type: 'send' },
        labDraft: { pieces: ['result_101', 'new_text'] },
        actionCount: 0,
      },
    });
    expect(rpcBuild.status).toBe(200);
    expect((rpcBuild.body.result as Record<string, unknown>).form).toBe('build');

    // Live RPC 4 — guess_and_run on 2.2.1 Step 2 (asset_d2_t2_l1_error_fields_lab)
    const rpcGuess221 = await postSurfaceRpc(cookie, {
      sessionId: old221Start.sessionId,
      surfaceId: 'stage_asset_d2_t2_l1_error_fields_lab',
      submissionId: 'sub_post160_guess_221',
      fn: 'runWhatIfLab',
      args: {
        action: { type: 'run' },
        labDraft: {
          settings: {
            lock_category: 'lock_transient',
            lock_retry_group: { lock_retry: true },
            access_category: 'access_permission',
            access_retry_group: { access_retry: false },
          },
          guess: 'guess_both',
        },
        actionCount: 0,
      },
    });
    expect(rpcGuess221.status).toBe(200);
    expect((rpcGuess221.body.result as Record<string, unknown>).completed).toBe(true);

    // Live RPC 5 — change_a_fact (2.2.1 Step 3: asset_d2_t2_l1_owl_search_lab)
    const rpcChangeFact = await postSurfaceRpc(cookie, {
      sessionId: old221Start.sessionId,
      surfaceId: 'stage_asset_d2_t2_l1_owl_search_lab',
      submissionId: 'sub_post160_caf_1',
      fn: 'runWhatIfLab',
      args: {
        action: { type: 'click_sentence', sentenceId: 'search' },
        labDraft: {},
        actionCount: 0,
      },
    });
    expect(rpcChangeFact.status).toBe(200);
    expect((rpcChangeFact.body.result as Record<string, unknown>).form).toBe('change_a_fact');

    // Live RPC 6 — size (5.1.1 Step 2: asset_d5_t1_l1_guides_request)
    const rpcSize = await postSurfaceRpc(cookie, {
      sessionId: old511Start.sessionId,
      surfaceId: 'stage_asset_d5_t1_l1_guides_request',
      submissionId: 'sub_post160_size_1',
      fn: 'runRequestLab',
      args: {
        action: { type: 'send' },
        labDraft: { settings: { guides: 'index', question: 'heater' }, changed: true },
        actionCount: 0,
      },
    });
    expect(rpcSize.status).toBe(200);
    expect((rpcSize.body.result as Record<string, unknown>).form).toBe('size');

    // Live RPC 7 — order (5.1.1 Step 4: asset_d5_t1_l1_cache_request)
    const rpcOrder = await postSurfaceRpc(cookie, {
      sessionId: old511Start.sessionId,
      surfaceId: 'stage_asset_d5_t1_l1_cache_request',
      submissionId: 'sub_post160_order_1',
      fn: 'runRequestLab',
      args: {
        action: { type: 'send' },
        labDraft: { order: ['rules', 'prices', 'pitches'], moved: true },
        actionCount: 0,
      },
    });
    expect(rpcOrder.status).toBe(200);
    expect((rpcOrder.body.result as Record<string, unknown>).form).toBe('order');
  });

  it('migrates pre-0012 legacy rows (NULL asset_id / hash, preload_version=1), preserves Tutor dynamic surfaces, and runs a Tutor turn cleanly on the new lab', async () => {
    installDefaultTestAdapters();
    await activateRelease({
      releaseId: 'rel-t171-pre160',
      namespace: 'ns-t171-pre160',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    const learnerId = 'learner_t171_legacy_null';
    const cookie = cookieHeader(
      mintTestSessionToken({ workosUserId: learnerId, email: `${learnerId}@introspect.test` })
    );

    // Start 1.1.1 on pre-#160, finish Step 1, save draft on Step 2
    const started = await getLessonSession(cookie, { lessonId: LESSON_111 });
    expect(
      (await postProgress(cookie, { sessionId: started.sessionId, action: 'advance_beat' })).status
    ).toBe(200);
    const step2 = await getLessonSession(cookie, { lessonId: LESSON_111 });
    const oldCheck = findSurface(step2.surfaces, 'inline_asset_d1_t1_l1_stop_reason_check');
    expect(
      (
        await patchSurfaceDraft(cookie, oldCheck.surfaceId, {
          sessionId: started.sessionId,
          expectedRevision: oldCheck.revision,
          patch: { selectedOptionId: 'opt_r9dwq6s4' },
        })
      ).status
    ).toBe(200);

    // Add a dynamic Tutor-created surface (must survive release migration)
    const tutorDiagram = compileArchitectureDiagramSurface({
      surfaceId: 'stage_tutor_example_171',
      title: 'Tutor Extra Diagram',
      layout: 'dag_tb',
      nodes: [
        { id: 'n1', label: 'Caller', role: 'user' },
        { id: 'n2', label: 'Loop', role: 'agent' },
      ],
      edges: [{ from: 'n1', to: 'n2', label: 'request', kind: 'data' }],
    });
    await upsertProductionSurface({
      sessionId: started.sessionId,
      surfaceId: tutorDiagram.surfaceId,
      placement: 'stage',
      widgetKind: 'architecture_diagram',
      title: tutorDiagram.title,
      createSurfaceMessage: tutorDiagram.createSurfaceMessage,
      state: tutorDiagram.state,
      serverSecrets: null,
      activateStageTab: false,
      assetId: null,
      authoredContentSha256: null,
    });

    // Simulate a pre-0012 database session where authored metadata columns were NULL and preload_version = 1
    await dbQuery(
      `UPDATE surfaces SET asset_id = NULL, authored_content_sha256 = NULL WHERE session_id = $1`,
      [started.sessionId]
    );
    await dbQuery(
      `UPDATE tutor_sessions SET preload_version = 1 WHERE id = $1`,
      [started.sessionId]
    );

    await activateRelease({
      releaseId: 'rel-t171-post160',
      namespace: 'ns-t171-post160',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // Reopen directly by sessionId (common bookmarked / restored URL path)
    const reopened = await getLessonSession(cookie, { sessionId: started.sessionId });
    expect(reopened.pinnedContentReleaseId).toBe('rel-t171-post160');
    expect(reopened.widgetErrors ?? []).toEqual([]);
    expect(reopened.progress.completedBeats).toEqual([0]);
    expect(reopened.progress.currentBeatIndex).toBe(1);

    // Legacy authored surfaces removed despite NULL metadata; Tutor surface kept; new lab opened
    const surfaceIds = reopened.surfaces.map((s) => s.surfaceId);
    expect(surfaceIds).not.toContain('stage_asset_d1_t1_l1_loop_arch');
    expect(surfaceIds).not.toContain('inline_asset_d1_t1_l1_stop_reason_check');
    expect(surfaceIds).toContain('stage_tutor_example_171');
    const newLab = findSurface(reopened.surfaces, 'stage_asset_d1_t1_l1_stop_rule_lab');
    expect(newLab.widgetKind).toBe('what_if_lab');
    expect(newLab.isActiveStageTab).toBe(true);

    const sessionRow = await dbQuery<{ preload_version: number }>(
      `SELECT preload_version FROM tutor_sessions WHERE id = $1`,
      [started.sessionId]
    );
    expect(sessionRow.rows[0]?.preload_version).toBe(2);

    // Verify a post-migration Tutor turn works cleanly with the new lab summary in context
    setLithosAdapter({
      apiKey: 't171-test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        makeTextSseResponse(
          'Look at how stop_reason separates end_turn, tool_use, and max_tokens [1]. Try testing a rule in the lab.'
        ),
    });
    const tutorRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookie,
        },
        body: JSON.stringify({
          sessionId: started.sessionId,
          logicalTurnId: 'lt_t171_post_mig_1',
          messages: [
            {
              id: 'm_t171_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Why does max_tokens need its own branch?' }],
            },
          ],
        }),
      })
    );
    expect(tutorRes.status).toBe(200);
    const sseText = await tutorRes.text();
    expect(sseText).toContain('stop_reason');
  });

  it('handles mid-quiz sessions (changed vs unchanged quiz assets), already-completed Lessons, and Guest Learners on 1.1.1 cleanly', async () => {
    installDefaultTestAdapters();
    await activateRelease({
      releaseId: 'rel-t171-pre160',
      namespace: 'ns-t171-pre160',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    const learnerId = 'learner_t171_edges';
    const cookie = cookieHeader(
      mintTestSessionToken({ workosUserId: learnerId, email: `${learnerId}@introspect.test` })
    );

    // A) Mid-quiz 1.1.1 (quiz assets change in post-#160): finish all 4 steps, start quiz, answer Q1
    const s111 = await getLessonSession(cookie, { lessonId: LESSON_111 });
    for (let i = 0; i < 4; i++) {
      expect(
        (await postProgress(cookie, { sessionId: s111.sessionId, action: 'advance_beat' })).status
      ).toBe(200);
    }
    expect(
      (await postProgress(cookie, { sessionId: s111.sessionId, action: 'start_quiz' })).status
    ).toBe(200);
    const s111Quiz = await getLessonSession(cookie, { lessonId: LESSON_111 });
    expect(s111Quiz.progress.completedBeats).toEqual([0, 1, 2, 3]);
    expect(s111Quiz.lessonView).toBe('quiz');
    expect(
      (
        await postSurfaceRpc(cookie, {
          sessionId: s111.sessionId,
          surfaceId: 'inline_asset_d1_t1_l1_quiz_1',
          submissionId: 'sub_t171_111_q1_old',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'opt_v3p9k6w4' },
        })
      ).status
    ).toBe(200);

    // B) Mid-quiz 2.2.1 (quiz assets unchanged in post-#160): finish all 4 steps, start quiz, answer Q1
    const s221 = await getLessonSession(cookie, { lessonId: LESSON_221 });
    for (let i = 0; i < 4; i++) {
      expect(
        (await postProgress(cookie, { sessionId: s221.sessionId, action: 'advance_beat' })).status
      ).toBe(200);
    }
    expect(
      (await postProgress(cookie, { sessionId: s221.sessionId, action: 'start_quiz' })).status
    ).toBe(200);
    expect(
      (
        await postSurfaceRpc(cookie, {
          sessionId: s221.sessionId,
          surfaceId: 'inline_asset_d2_t2_l1_quiz_1',
          submissionId: 'sub_t171_221_q1_old',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'opt_cbxmb39z' },
        })
      ).status
    ).toBe(200);

    // C) Completed Lesson 5.1.1 on pre-#160: stays pinned and finished
    const s511 = await getLessonSession(cookie, { lessonId: LESSON_511 });
    for (let i = 0; i < 4; i++) {
      expect(
        (await postProgress(cookie, { sessionId: s511.sessionId, action: 'advance_beat' })).status
      ).toBe(200);
    }
    expect(
      (await postProgress(cookie, { sessionId: s511.sessionId, action: 'start_quiz' })).status
    ).toBe(200);
    for (const [idx, [surfaceId, optionId]] of [
      ['inline_asset_d5_t1_l1_quiz_1', 'opt_fphsgd5t'],
      ['inline_asset_d5_t1_l1_quiz_2', 'opt_392xde7x'],
      ['inline_asset_d5_t1_l1_quiz_3', 'opt_eeu6fvug'],
    ].entries()) {
      expect(
        (
          await postSurfaceRpc(cookie, {
            sessionId: s511.sessionId,
            surfaceId,
            submissionId: `sub_t171_511_q${idx + 1}`,
            fn: 'checkConceptAnswer',
            args: { selectedOptionId: optionId },
          })
        ).status
      ).toBe(200);
    }
    const complete511 = await postProgress(cookie, {
      sessionId: s511.sessionId,
      action: 'complete_lesson',
    });
    expect(complete511.status).toBe(200);

    // D) Guest Learner on Lesson 1.1.1: finish Step 1, draft Step 2
    const guestOpenRes = await sessionPost(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        method: 'POST',
        headers: { Origin: APP_ORIGIN, 'x-forwarded-for': '198.51.100.71' },
      })
    );
    expect(guestOpenRes.status).toBe(200);
    const guestCookie = extractGuestCookiePair(guestOpenRes);
    const guestStart = (await guestOpenRes.json()) as SessionStateResponse;
    expect(guestStart.isGuest).toBe(true);
    expect(guestStart.pinnedContentReleaseId).toBe('rel-t171-pre160');

    expect(
      (await postProgress(guestCookie, { sessionId: guestStart.sessionId, action: 'advance_beat' }))
        .status
    ).toBe(200);
    const guestStep2 = await getLessonSession(guestCookie, { lessonId: GUEST_LESSON_ID });
    const guestOldCheck = findSurface(
      guestStep2.surfaces,
      'inline_asset_d1_t1_l1_stop_reason_check'
    );
    expect(
      (
        await patchSurfaceDraft(guestCookie, guestOldCheck.surfaceId, {
          sessionId: guestStart.sessionId,
          expectedRevision: guestOldCheck.revision,
          patch: { selectedOptionId: 'opt_gb5qh55c' },
        })
      ).status
    ).toBe(200);

    // Activate post-#160 release!
    await activateRelease({
      releaseId: 'rel-t171-post160',
      namespace: 'ns-t171-post160',
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    // Verify A) Mid-quiz 1.1.1: finished steps preserved, updated quiz reopened cleanly, can finish Lesson
    const migrated111Quiz = await getLessonSession(cookie, { lessonId: LESSON_111 });
    expect(migrated111Quiz.pinnedContentReleaseId).toBe('rel-t171-post160');
    expect(migrated111Quiz.widgetErrors ?? []).toEqual([]);
    expect(migrated111Quiz.progress.completedBeats).toEqual([0, 1, 2, 3]);
    expect(migrated111Quiz.lessonView).toBe('quiz');
    expect(migrated111Quiz.surfaces.some((s) => s.surfaceId === 'stage_asset_d1_t1_l1_loop_arch')).toBe(false);
    // Changed quiz Q1 was replaced cleanly and reopened fresh
    const reopenedQ1 = findSurface(migrated111Quiz.surfaces, 'inline_asset_d1_t1_l1_quiz_1');
    expect(extractSurfaceState(reopenedQ1.createSurfaceMessage).grading ?? null).toBeNull();
    for (const [idx, [surfaceId, optionId]] of [
      ['inline_asset_d1_t1_l1_quiz_1', 'opt_v3p9k6w4'],
      ['inline_asset_d1_t1_l1_quiz_2', 'opt_j4v7b6q3'],
      ['inline_asset_d1_t1_l1_quiz_3', 'opt_w9f3k7m2'],
    ].entries()) {
      expect(
        (
          await postSurfaceRpc(cookie, {
            sessionId: s111.sessionId,
            surfaceId,
            submissionId: `sub_t171_111_q${idx + 1}_new`,
            fn: 'checkConceptAnswer',
            args: { selectedOptionId: optionId },
          })
        ).status
      ).toBe(200);
    }
    expect(
      (await postProgress(cookie, { sessionId: s111.sessionId, action: 'complete_lesson' })).status
    ).toBe(200);

    // Verify B) Mid-quiz 2.2.1: finished steps preserved, legacy step widgets removed, unchanged graded Q1 kept
    const migrated221Quiz = await getLessonSession(cookie, { lessonId: LESSON_221 });
    expect(migrated221Quiz.pinnedContentReleaseId).toBe('rel-t171-post160');
    expect(migrated221Quiz.widgetErrors ?? []).toEqual([]);
    expect(migrated221Quiz.progress.completedBeats).toEqual([0, 1, 2, 3]);
    expect(migrated221Quiz.lessonView).toBe('quiz');
    expect(
      migrated221Quiz.surfaces.some((s) => s.surfaceId === 'stage_asset_d2_t2_l1_error_walkthrough')
    ).toBe(false);
    const preserved221Q1 = findSurface(migrated221Quiz.surfaces, 'inline_asset_d2_t2_l1_quiz_1');
    const preserved221Q1State = extractSurfaceState(preserved221Q1.createSurfaceMessage);
    expect((preserved221Q1State.grading as Record<string, unknown> | undefined)?.isCorrect).toBe(true);

    // Verify C) Completed 5.1.1 stays pinned on pre-#160, opens without error, stays completed
    const reopened511Done = await getLessonSession(cookie, { lessonId: LESSON_511 });
    expect(reopened511Done.pinnedContentReleaseId).toBe('rel-t171-pre160');
    expect(reopened511Done.widgetErrors ?? []).toEqual([]);
    expect(reopened511Done.progress.status).toBe('completed');
    expect(reopened511Done.progress.completedBeats).toEqual([0, 1, 2, 3]);

    // Verify D) Guest Learner on 1.1.1 migrates cleanly, keeps Step 1 finished, and can run Step 2 lab
    const migratedGuest = await getLessonSession(guestCookie, { lessonId: GUEST_LESSON_ID });
    expect(migratedGuest.isGuest).toBe(true);
    expect(migratedGuest.sessionId).toBe(guestStart.sessionId);
    expect(migratedGuest.pinnedContentReleaseId).toBe('rel-t171-post160');
    expect(migratedGuest.widgetErrors ?? []).toEqual([]);
    expect(migratedGuest.progress.completedBeats).toEqual([0]);
    expect(migratedGuest.progress.currentBeatIndex).toBe(1);
    expect(
      migratedGuest.surfaces.some((s) => s.surfaceId === 'inline_asset_d1_t1_l1_stop_reason_check')
    ).toBe(false);
    const guestLab = findSurface(migratedGuest.surfaces, 'stage_asset_d1_t1_l1_stop_rule_lab');
    expect(guestLab.widgetKind).toBe('what_if_lab');
    const guestRpc = await postSurfaceRpc(guestCookie, {
      sessionId: guestStart.sessionId,
      surfaceId: guestLab.surfaceId,
      submissionId: 'sub_t171_guest_run_1',
      fn: 'runWhatIfLab',
      args: {
        action: { type: 'run' },
        labDraft: {
          settings: { rule: 'stop_reason', cut_off: 'retry_higher' },
          guess: 'all_4',
        },
        actionCount: 0,
      },
    });
    expect(guestRpc.status).toBe(200);
    expect((guestRpc.body.result as Record<string, unknown>).completed).toBe(true);
  });
});
