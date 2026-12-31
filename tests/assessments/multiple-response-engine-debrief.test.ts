import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { GET as briefingGet } from '@/app/api/assessments/[formId]/briefing/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { GET as resultsGet } from '@/app/api/attempts/[attemptId]/results/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { POST as debriefPost } from '@/app/api/debrief/route';
import { GET as mockBriefingGet } from '@/app/api/mocks/[formId]/route';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import { compileDebriefSummarySurface } from '@/lib/a2ui/server-compiler';
import { buildDebriefImmutableSystemPrompt } from '@/lib/ai/compaction';
import { formatPinnedDebriefItemBlock } from '@/lib/ai/prompt/debrief-attempt';
import { debriefReplyRulesSection } from '@/lib/ai/prompt/debrief-reply-rules';
import { questionFromAttempt } from '@/lib/ai/question-on-screen';
import type {
  ActiveAttemptDetailDTO,
  AssessmentBriefingDTO,
  AttemptResultsDTO,
  DisplayLetter,
  SaveResponseResultDTO,
} from '@/lib/assessments/types';
import { getExamContract } from '@/lib/content/exam-contracts';
import {
  assertNoSecretFields,
  clearImmutableReleaseCachesForTests,
} from '@/lib/content/projections';
import { createSampleFingerprint } from '@/lib/content/qa/fingerprints';
import {
  activateRelease,
  publishRelease,
  setPreviewAccess,
} from '@/lib/content/release-cli';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import {
  DEBRIEF_SUMMARY_SURFACE_ID,
  MAX_MOCK_PRELOADED_ITEMS,
  buildMockDebriefExtraTools,
  loadAttemptItemForDebrief,
  loadDebriefSessionById,
  loadScenarioMissesForDebrief,
  reprojectDebriefSummarySurface,
  startOrResumeDebriefSession,
  type DebriefPreloadedItemDTO,
  type DebriefSessionApiResponse,
} from '@/lib/debrief';
import type { MockExamBriefingDTO } from '@/lib/mocks/types';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setDeterministicShuffleForTests,
  setPineconeAdapter,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3221';
const DEMO_F_FIXTURE_DIR = path.resolve(process.cwd(), 'content/fixtures/demo-f');
const DEMOF_RELEASE_ID = 'rel-mrq-221-demof-v1';
const DEMOF_NAMESPACE = 'ns-mrq-221-demof-v1';
const TEST_MOCK_FORM_ID = 'demof-mock-mrq-test';
const TEST_MOCK_SCENARIO_1 = 'demof_mrq_s1';
const TEST_MOCK_SCENARIO_2 = 'demof_mrq_s2';
const PICK2_ITEM_ID = 'demof-mock-mrq-pick2';
const PICK3_ITEM_ID = 'demof-mock-mrq-pick3';

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function buildDemoFChunks(): RetrievedChunk[] {
  const contract = getExamContract('demo-f', '1.0');
  const manifestBySlug = new Map(contract.corpusManifest.map((e) => [e.docSlug, e]));

  const defs: Array<{
    id: string;
    docSlug: string;
    sectionKey: string;
    headingPath: string;
    text: string;
    pdfPage?: number;
  }> = [
    {
      id: 'chk_mrq_demof_guide_1',
      docSlug: 'exam-guide/demo-f-v1.0',
      sectionKey: 'exam-guide/demo-f-v1.0#page-1-overview',
      headingPath: 'Demo Foundations Guide > Core Requests & Tool Loops',
      text: 'Claude Certified Demo – Foundations exam guide v1.0 covers Messages API system instructions, content blocks, tool schemas, structured tool errors, and stop_reason handling (tool_use, end_turn, max_tokens).',
      pdfPage: 1,
    },
    {
      id: 'chk_mrq_demof_agent_loop_1',
      docSlug: 'agent-sdk/agent-loop',
      sectionKey: 'agent-sdk/agent-loop#turns-and-messages',
      headingPath: 'Agent SDK > Agent Loop > Turns and Messages',
      text: 'The agentic loop resends conversation messages each turn, executes requested tool calls in the harness, and returns matching tool_result blocks until stop_reason equals end_turn.',
    },
    {
      id: 'chk_mrq_demof_agent_overview_1',
      docSlug: 'agent-sdk/overview',
      sectionKey: 'agent-sdk/overview#core-concepts',
      headingPath: 'Agent SDK > Overview',
      text: 'The Claude Agent SDK automates the harness loop around Claude API tool use, message history accumulation, and safe round limits.',
    },
    {
      id: 'chk_mrq_demof_effective_agents_1',
      docSlug: 'anthropic-research/building-effective-agents',
      sectionKey: 'anthropic-research/building-effective-agents#agents',
      headingPath: 'Building Effective Agents > Agents',
      text: 'Model-driven agents dynamically pick tools based on returned environment feedback rather than running rigid pre-fetched scripts.',
    },
    {
      id: 'chk_mrq_demof_handle_tool_calls_1',
      docSlug: 'platform/handle-tool-calls',
      sectionKey: 'platform/handle-tool-calls#handling-errors-with-iserror',
      headingPath: 'Tool Use > Handle Tool Calls > Errors',
      text: 'Return a matching tool_result block for every tool_use_id in the next user message, setting is_error: true when a tool execution or validation fails.',
    },
    {
      id: 'chk_mrq_demof_stop_reasons_1',
      docSlug: 'platform/handling-stop-reasons',
      sectionKey: 'platform/handling-stop-reasons#quick-reference',
      headingPath: 'Messages API > Handling Stop Reasons > Quick Reference',
      text: 'Inspect response.stop_reason programmatically: tool_use requests tools, end_turn finishes normally, max_tokens means the reply was cut off and partial tool_use blocks must be discarded before retrying.',
    },
    {
      id: 'chk_mrq_demof_how_tool_use_1',
      docSlug: 'platform/how-tool-use-works',
      sectionKey: 'platform/how-tool-use-works#user-defined-tools-client-executed',
      headingPath: 'Tool Use > How Tool Use Works > Client-Executed Tools',
      text: 'User-defined tools execute inside your application harness, never on Anthropic servers; Claude emits structured tool_use requests with tool definitions and reads your tool_result replies.',
    },
    {
      id: 'chk_mrq_demof_how_tool_use_2',
      docSlug: 'platform/how-tool-use-works',
      sectionKey: 'platform/how-tool-use-works#the-agentic-loop-client-tools',
      headingPath: 'Tool Use > How Tool Use Works > The Agentic Loop',
      text: 'In the agentic loop for client tools, inspect stop_reason tool_use, run requested tools, keep the assistant content array intact, and send tool_result content blocks back.',
    },
  ];

  return defs.map((def, idx) => {
    const meta = manifestBySlug.get(def.docSlug);
    if (!meta) {
      throw new Error(`Missing manifest entry for demo-f chunk docSlug "${def.docSlug}"`);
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
      symbols: ['tool_use', 'tool_result'],
      docVersion: '2026-12-30',
      chunkIndex: 0,
      chunkCount: 1,
      ...(def.pdfPage ? { pdfPage: def.pdfPage } : {}),
    };
  });
}

function buildDemoFFingerprints() {
  return [
    createSampleFingerprint(
      'mrq_221_fp_1',
      'Cedarbrook Municipal Library circulation kiosk checks patron card tiers before lending rare atlases.'
    ),
    createSampleFingerprint(
      'mrq_221_fp_2',
      'Maple Street branch hold shelves expire unclaimed book reservations after seven calendar days.'
    ),
    createSampleFingerprint(
      'mrq_221_fp_3',
      'Bookmobile crate manifests track interlibrary hardcover transfers between Riverview and Westside branches.'
    ),
  ];
}

async function createPreviewLearnerToken(params: {
  workosUserId: string;
  email: string;
  databaseUrl: string;
}): Promise<{ learnerId: string; token: string }> {
  const learner = await upsertLearnerByWorkOsUserId(params.workosUserId, params.email);
  await setPreviewAccess({
    email: params.email,
    enabled: true,
    databaseUrl: params.databaseUrl,
  });
  const token = mintTestSessionToken({
    workosUserId: learner.workosUserId,
    email: learner.email,
    ttlMs: 14 * 24 * 60 * 60 * 1000,
  });
  return { learnerId: learner.id, token };
}

async function startAttemptApi(token: string, formId: string): Promise<ActiveAttemptDetailDTO> {
  const startRes = await assessmentStartPost(
    new Request(`${APP_ORIGIN}/api/assessments/${formId}/start?exam=demo-f`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader(token),
        Origin: APP_ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'start' }),
    }),
    { params: Promise.resolve({ formId }) }
  );
  expect([200, 201]).toContain(startRes.status);
  const started = (await startRes.json()) as { attemptId: string };
  const readRes = await attemptGet(
    new Request(`${APP_ORIGIN}/api/attempts/${started.attemptId}`, {
      headers: { Cookie: cookieHeader(token) },
    }),
    { params: Promise.resolve({ attemptId: started.attemptId }) }
  );
  expect(readRes.status).toBe(200);
  const detail = (await readRes.json()) as ActiveAttemptDetailDTO;
  assertNoSecretFields(detail, `GET /api/attempts/${started.attemptId}`);
  return detail;
}

async function putResponseApi(
  token: string,
  attemptId: string,
  itemPosition: number,
  body: Record<string, unknown>
): Promise<Response> {
  return responsePut(
    new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/${itemPosition}`, {
      method: 'PUT',
      headers: {
        Cookie: cookieHeader(token),
        Origin: APP_ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ attemptId, itemPosition: String(itemPosition) }) }
  );
}

async function submitAttemptApi(token: string, attemptId: string): Promise<AttemptResultsDTO> {
  const submitRes = await attemptSubmitPost(
    new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/submit`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader(token),
        Origin: APP_ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ attemptId }) }
  );
  expect(submitRes.status).toBe(200);
  const resultsRes = await resultsGet(
    new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/results`, {
      headers: { Cookie: cookieHeader(token) },
    }),
    { params: Promise.resolve({ attemptId }) }
  );
  expect(resultsRes.status).toBe(200);
  return (await resultsRes.json()) as AttemptResultsDTO;
}

/**
 * Seeds a test-only 2-scenario, 10-item Mock Exam inside the active `demo-f` release:
 * - Scenario 1: 6 single-answer items (`demof-ts-1`) + 2 single-answer items (`demof-ts-2`)
 *   (missing all 8 fills `MAX_MOCK_PRELOADED_ITEMS = 6` exclusively with single-answer items!)
 * - Scenario 2: 1 pick-2 item (`demof-ts-3`) + 1 pick-3 item (`demof-ts-4`)
 *   (strictly OUTSIDE `preloadedItems` when the 8 single-answer items are missed!).
 */
async function seedTestOnlyMockWithMultiResponseItems(pool: Pool): Promise<{
  singleItems: Array<{ itemId: string; correctOptionId: string; wrongOptionId: string }>;
  pick2CorrectIds: [string, string];
  pick2WrongIds: [string, string];
  pick3CorrectIds: [string, string, string];
  pick3WrongId: string;
}> {
  const contract = getExamContract('demo-f', '1.0');
  const firstDocSlug = contract.corpusManifest[0]?.docSlug ?? 'platform/how-tool-use-works';
  const sourceRefsJson = JSON.stringify([
    { ref_type: 'doc_slug', ref_value: firstDocSlug, scope_constraint: 'standard' },
  ]);

  await pool.query(
    `INSERT INTO assessment_forms (
       content_release_id, form_id, stable_form_id, form_kind, form_role, topic_id,
       title, slug, description, time_limit_seconds, display_order
     ) VALUES ($1, $2, $2, 'mock_exam', 'mock', NULL, $3, $2, $4, 7200, 99)`,
    [
      DEMOF_RELEASE_ID,
      TEST_MOCK_FORM_ID,
      'Demo – Foundations Multi-Response Mock Test',
      'Test-only 2-scenario Mock Exam containing pick-2 and pick-3 Multiple-Response Questions.',
    ]
  );

  await pool.query(
    `INSERT INTO scenarios (
       content_release_id, scenario_id, form_id, archetype, title, body_markdown,
       artifacts_json, display_order
     ) VALUES
       ($1, $2, $3, 'A1', 'Scenario 1: Circulation Desk Intake', 'Brief for scenario 1.', '[]'::jsonb, 1),
       ($1, $4, $3, 'A2', 'Scenario 2: Branch Hold Policies', 'Brief for scenario 2 with multi-response questions.', '[]'::jsonb, 2)`,
    [
      DEMOF_RELEASE_ID,
      TEST_MOCK_SCENARIO_1,
      TEST_MOCK_FORM_ID,
      TEST_MOCK_SCENARIO_2,
    ]
  );

  const singleItems: Array<{ itemId: string; correctOptionId: string; wrongOptionId: string }> = [];

  for (let idx = 0; idx < 8; idx += 1) {
    const itemId = `demof-mock-mrq-s-${idx + 1}`;
    const slotId = `demof-slot-mrq-s-${idx + 1}`;
    const tsId = idx < 6 ? 'demof-ts-1' : 'demof-ts-2';
    const optA = `opt_mrqs${idx}_a`;
    const optB = `opt_mrqs${idx}_b`;
    const optC = `opt_mrqs${idx}_c`;
    const optD = `opt_mrqs${idx}_d`;

    await pool.query(
      `INSERT INTO items (
         content_release_id, item_id, content_version, content_sha256, item_kind, slot_id,
         primary_task_statement_id, secondary_task_statement_ids, difficulty, pick_count,
         stem_markdown, source_refs_json, teaching_steps_json, status
       ) VALUES ($1, $2, 1, $3, 'mock_exam', $4, $5, '{}'::text[], 'applied', NULL, $6, $7::jsonb, '[]'::jsonb, 'active')`,
      [
        DEMOF_RELEASE_ID,
        itemId,
        `sha256_${itemId}`,
        slotId,
        tsId,
        `Single-answer mock question ${idx + 1}: which lending check runs in server code?`,
        sourceRefsJson,
      ]
    );
    await pool.query(
      `INSERT INTO form_items (
         content_release_id, form_id, scenario_id, item_id, display_order
       ) VALUES ($1, $2, $3, $4, $5)`,
      [DEMOF_RELEASE_ID, TEST_MOCK_FORM_ID, TEST_MOCK_SCENARIO_1, itemId, idx + 1]
    );

    const opts = [
      { id: optA, text: 'Run deterministic validation in tool code.', flaw: null },
      { id: optB, text: 'Skip validation and ask the model to guess.', flaw: 'probabilistic_vs_deterministic' },
      { id: optC, text: 'Grant direct SQL root access to the model.', flaw: 'invented_or_misnamed_mechanic' },
      { id: optD, text: 'Defer checks until after checkout completes.', flaw: 'wrong_scope_or_precedence' },
    ];
    for (let o = 0; o < opts.length; o += 1) {
      await pool.query(
        `INSERT INTO item_options (
           content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
         ) VALUES ($1, $2, $3, $4, $5, $6)`,
        [DEMOF_RELEASE_ID, itemId, opts[o].id, opts[o].text, opts[o].flaw, o + 1]
      );
    }

    await pool.query(
      `INSERT INTO item_keys (
         content_release_id, item_id, correct_option_id, correct_option_ids,
         per_option_rationales_json, explanation_summary, grading_source_refs_json
       ) VALUES ($1, $2, $3, NULL, $4::jsonb, $5, $6::jsonb)`,
      [
        DEMOF_RELEASE_ID,
        itemId,
        optA,
        JSON.stringify({
          [optA]: 'Tool code runs deterministically.',
          [optB]: 'Guessing is probabilistic.',
          [optC]: 'Model cannot run SQL directly.',
          [optD]: 'Checking after checkout is too late.',
        }),
        'Validate deterministically in server tool code before saving.',
        sourceRefsJson,
      ]
    );

    singleItems.push({ itemId, correctOptionId: optA, wrongOptionId: optB });
  }

  // Pick-2 item in Scenario 2 (`demof-ts-3`): authored order 1(wrong), 2(right), 3(wrong), 4(right)
  const pick2Opts = [
    { id: 'opt_mrqp2_0w', text: 'Bypass member directory checks.', flaw: 'wrong_scope_or_precedence' },
    { id: 'opt_mrqp2_1r', text: 'Validate barcode format inside the intake tool.', flaw: null },
    { id: 'opt_mrqp2_2w', text: 'Let Claude execute direct SQL deletes.', flaw: 'invented_or_misnamed_mechanic' },
    { id: 'opt_mrqp2_3r', text: 'Verify patron card expiration before checkout.', flaw: null },
  ];
  const pick2CorrectIds: [string, string] = ['opt_mrqp2_1r', 'opt_mrqp2_3r'];
  const pick2WrongIds: [string, string] = ['opt_mrqp2_0w', 'opt_mrqp2_2w'];

  await pool.query(
    `INSERT INTO items (
       content_release_id, item_id, content_version, content_sha256, item_kind, slot_id,
       primary_task_statement_id, secondary_task_statement_ids, difficulty, pick_count,
       stem_markdown, source_refs_json, teaching_steps_json, status
     ) VALUES ($1, $2, 1, $3, 'mock_exam', $4, 'demof-ts-3', '{}'::text[], 'applied', 2, $5, $6::jsonb, '[]'::jsonb, 'active')`,
    [
      DEMOF_RELEASE_ID,
      PICK2_ITEM_ID,
      `sha256_${PICK2_ITEM_ID}`,
      'demof-slot-mrq-pick2',
      'Which two checks must run in server code during branch hold pickup? Choose two.',
      sourceRefsJson,
    ]
  );
  await pool.query(
    `INSERT INTO form_items (
       content_release_id, form_id, scenario_id, item_id, display_order
     ) VALUES ($1, $2, $3, $4, 9)`,
    [DEMOF_RELEASE_ID, TEST_MOCK_FORM_ID, TEST_MOCK_SCENARIO_2, PICK2_ITEM_ID]
  );
  for (let o = 0; o < pick2Opts.length; o += 1) {
    await pool.query(
      `INSERT INTO item_options (
         content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
       ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [DEMOF_RELEASE_ID, PICK2_ITEM_ID, pick2Opts[o].id, pick2Opts[o].text, pick2Opts[o].flaw, o + 1]
    );
  }
  await pool.query(
    `INSERT INTO item_keys (
       content_release_id, item_id, correct_option_id, correct_option_ids,
       per_option_rationales_json, explanation_summary, grading_source_refs_json
     ) VALUES ($1, $2, $3, $4::text[], $5::jsonb, $6, $7::jsonb)`,
    [
      DEMOF_RELEASE_ID,
      PICK2_ITEM_ID,
      pick2CorrectIds[0],
      pick2CorrectIds,
      JSON.stringify({
        opt_mrqp2_0w: 'Skipping directory checks permits expired cards.',
        opt_mrqp2_1r: 'Barcode validation prevents malformed circulation entries.',
        opt_mrqp2_2w: 'Claude does not connect directly to SQL tables.',
        opt_mrqp2_3r: 'Checking card expiration enforces active borrowing status.',
      }),
      'Both barcode format validation and patron card expiration verification belong in server tool code.',
      sourceRefsJson,
    ]
  );

  // Pick-3 item in Scenario 2 (`demof-ts-4`): authored order 1(right), 2(wrong), 3(right), 4(right)
  const pick3Opts = [
    { id: 'opt_mrqp3_0r', text: 'Log branch transfer receipt IDs deterministically.', flaw: null },
    { id: 'opt_mrqp3_1w', text: 'Ask Claude to memorize crate inventory across sessions.', flaw: 'context_sla_or_isolation_mismatch' },
    { id: 'opt_mrqp3_2r', text: 'Verify interlibrary hold expiration dates in tool code.', flaw: null },
    { id: 'opt_mrqp3_3r', text: 'Confirm destination branch shelf capacity before dispatch.', flaw: null },
  ];
  const pick3CorrectIds: [string, string, string] = [
    'opt_mrqp3_0r',
    'opt_mrqp3_2r',
    'opt_mrqp3_3r',
  ];
  const pick3WrongId = 'opt_mrqp3_1w';

  await pool.query(
    `INSERT INTO items (
       content_release_id, item_id, content_version, content_sha256, item_kind, slot_id,
       primary_task_statement_id, secondary_task_statement_ids, difficulty, pick_count,
       stem_markdown, source_refs_json, teaching_steps_json, status
     ) VALUES ($1, $2, 1, $3, 'mock_exam', $4, 'demof-ts-4', '{}'::text[], 'applied', 3, $5, $6::jsonb, '[]'::jsonb, 'active')`,
    [
      DEMOF_RELEASE_ID,
      PICK3_ITEM_ID,
      `sha256_${PICK3_ITEM_ID}`,
      'demof-slot-mrq-pick3',
      'Which three safeguards belong in the interlibrary crate transfer service? Choose three.',
      sourceRefsJson,
    ]
  );
  await pool.query(
    `INSERT INTO form_items (
       content_release_id, form_id, scenario_id, item_id, display_order
     ) VALUES ($1, $2, $3, $4, 10)`,
    [DEMOF_RELEASE_ID, TEST_MOCK_FORM_ID, TEST_MOCK_SCENARIO_2, PICK3_ITEM_ID]
  );
  for (let o = 0; o < pick3Opts.length; o += 1) {
    await pool.query(
      `INSERT INTO item_options (
         content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
       ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [DEMOF_RELEASE_ID, PICK3_ITEM_ID, pick3Opts[o].id, pick3Opts[o].text, pick3Opts[o].flaw, o + 1]
    );
  }
  await pool.query(
    `INSERT INTO item_keys (
       content_release_id, item_id, correct_option_id, correct_option_ids,
       per_option_rationales_json, explanation_summary, grading_source_refs_json
     ) VALUES ($1, $2, $3, $4::text[], $5::jsonb, $6, $7::jsonb)`,
    [
      DEMOF_RELEASE_ID,
      PICK3_ITEM_ID,
      pick3CorrectIds[0],
      pick3CorrectIds,
      JSON.stringify({
        opt_mrqp3_0r: 'Deterministic receipt logging keeps transfer audits accurate.',
        opt_mrqp3_1w: 'Models do not retain reliable crate inventory across sessions.',
        opt_mrqp3_2r: 'Checking hold expirations in code avoids shipping canceled holds.',
        opt_mrqp3_3r: 'Verifying destination shelf capacity prevents branch overflow.',
      }),
      'Receipt logging, hold expiration checks, and destination shelf checks all belong in deterministic service tools.',
      sourceRefsJson,
    ]
  );

  clearImmutableReleaseCachesForTests(pool);

  return {
    singleItems,
    pick2CorrectIds,
    pick2WrongIds,
    pick3CorrectIds,
    pick3WrongId,
  };
}

describe('Issue #221 Part 2 — Multiple-Response Save API, Exact-Set Grading, Lazy Expiry & Debrief Backend', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  let mockSeed: Awaited<ReturnType<typeof seedTestOnlyMockWithMultiResponseItems>>;

  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
    INTROSPECT_ENABLE_TEST_EXAMS: process.env.INTROSPECT_ENABLE_TEST_EXAMS,
  };

  beforeAll(async () => {
    process.env.INTROSPECT_ENABLE_TEST_EXAMS = 'true';
    process.env.APP_ORIGIN = APP_ORIGIN;

    db = await createIsolatedTestDatabase('mrq_221_engine');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;

    await closeDbPools();
    await runMigrations({ connectionString: db.connectionString });
    pool = await getDbPool();

    const pineconeAdapter = createInMemoryPineconeAdapter(buildDemoFChunks());
    setPineconeAdapter(pineconeAdapter);

    const pub = await publishRelease({
      dir: DEMO_F_FIXTURE_DIR,
      exam: 'demo-f',
      releaseId: DEMOF_RELEASE_ID,
      namespace: DEMOF_NAMESPACE,
      releaseProfile: 'hidden_course',
      sampleFingerprints: buildDemoFFingerprints(),
      pineconeAdapter,
      enforceLatencyGate: false,
      databaseUrl: db.connectionString,
      actor: 'mrq-221-test',
    });
    expect(pub.ok).toBe(true);

    const act = await activateRelease({
      exam: 'demo-f',
      releaseId: DEMOF_RELEASE_ID,
      namespace: DEMOF_NAMESPACE,
      releaseProfile: 'hidden_course',
      sampleFingerprints: buildDemoFFingerprints(),
      pineconeAdapter,
      enforceLatencyGate: false,
      databaseUrl: db.connectionString,
      actor: 'mrq-221-test',
      reason: 'activate demo-f for #221 engine & debrief tests',
    });
    expect(act.ok).toBe(true);

    mockSeed = await seedTestOnlyMockWithMultiResponseItems(pool);
  }, 120_000);

  afterEach(() => {
    setServerClock(null);
    setDeterministicShuffleForTests(false);
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    if (prevEnv.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    if (prevEnv.DATABASE_URL_UNPOOLED === undefined) delete process.env.DATABASE_URL_UNPOOLED;
    else process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    if (prevEnv.APP_ORIGIN === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    if (prevEnv.INTROSPECT_ENABLE_TEST_EXAMS === undefined) {
      delete process.env.INTROSPECT_ENABLE_TEST_EXAMS;
    } else {
      process.env.INTROSPECT_ENABLE_TEST_EXAMS = prevEnv.INTROSPECT_ENABLE_TEST_EXAMS;
    }
    if (db) {
      await db.drop();
    }
  });

  it('enforces save API validation, selectedOptionIds precedence, authored-order sorting, single-answer NULL column, equal-ms array tie-breaking, and partial draft answered_count', async () => {
    const { token: singleToken } = await createPreviewLearnerToken({
      workosUserId: 'wos_mrq_save_single',
      email: 'mrq-save-single@example.com',
      databaseUrl: db.connectionString,
    });
    const { token: multiToken } = await createPreviewLearnerToken({
      workosUserId: 'wos_mrq_save_multi',
      email: 'mrq-save-multi@example.com',
      databaseUrl: db.connectionString,
    });

    // --- Single-answer item invariants (`demof-tt-1`) ---
    const singleAttempt = await startAttemptApi(singleToken, 'demof-tt-1');
    const singleItem = singleAttempt.items[0];
    expect(singleItem.pickCount).toBeNull();
    expect(singleItem.response.selectedOptionIds).toBeNull();
    const [sOpt0, sOpt1] = singleItem.options.map((o) => o.optionId);

    // PUT { selectedOptionIds: ['opt_x'] } on single-answer MUST keep selected_option_ids = NULL!
    const sPut1 = await putResponseApi(singleToken, singleAttempt.attemptId, 0, {
      selectedOptionIds: [sOpt0],
      sequenceRev: 1,
    });
    expect(sPut1.status).toBe(200);
    const sBody1 = (await sPut1.json()) as SaveResponseResultDTO;
    expect(sBody1.selectedOptionId).toBe(sOpt0);
    expect(sBody1.selectedOptionIds).toBeNull();

    const sDb1 = await pool.query<{
      selected_option_id: string | null;
      selected_option_ids: string[] | null;
    }>(
      `SELECT selected_option_id, selected_option_ids FROM responses WHERE attempt_id = $1 AND item_position = 0`,
      [singleAttempt.attemptId]
    );
    expect(sDb1.rows[0]).toEqual({
      selected_option_id: sOpt0,
      selected_option_ids: null,
    });

    // Reject > 1 pick on single-answer
    const sOver = await putResponseApi(singleToken, singleAttempt.attemptId, 0, {
      selectedOptionIds: [sOpt0, sOpt1],
      sequenceRev: 2,
    });
    expect(sOver.status).toBe(400);

    // selectedOptionIds takes precedence over selectedOptionId when both are sent
    const sPrec = await putResponseApi(singleToken, singleAttempt.attemptId, 0, {
      selectedOptionIds: [sOpt1],
      selectedOptionId: sOpt0,
      sequenceRev: 3,
    });
    expect(sPrec.status).toBe(200);
    const sPrecBody = (await sPrec.json()) as SaveResponseResultDTO;
    expect(sPrecBody.selectedOptionId).toBe(sOpt1);
    expect(sPrecBody.selectedOptionIds).toBeNull();

    // Empty array clears both columns to NULL
    const sClear = await putResponseApi(singleToken, singleAttempt.attemptId, 0, {
      selectedOptionIds: [],
      sequenceRev: 4,
    });
    expect(sClear.status).toBe(200);
    const sClearBody = (await sClear.json()) as SaveResponseResultDTO;
    expect(sClearBody.selectedOptionId).toBeNull();
    expect(sClearBody.selectedOptionIds).toBeNull();

    // --- Multi-response item invariants (`demof-tt-multi`, pick_count = 2) ---
    const multiAttempt = await startAttemptApi(multiToken, 'demof-tt-multi');
    expect(multiAttempt.items).toHaveLength(1);
    expect(multiAttempt.items[0].pickCount).toBe(2);
    expect(multiAttempt.items[0].response.selectedOptionIds).toBeNull();
    expect(multiAttempt.answeredCount).toBe(0);

    // Ownership validation: unknown option rejected with 400
    const badOwner = await putResponseApi(multiToken, multiAttempt.attemptId, 0, {
      selectedOptionIds: ['opt_dmr1p3n7', 'opt_not_in_attempt'],
      sequenceRev: 1,
    });
    expect(badOwner.status).toBe(400);

    // Reject duplicates with 400
    const dupRes = await putResponseApi(multiToken, multiAttempt.attemptId, 0, {
      selectedOptionIds: ['opt_dmr1p3n7', 'opt_dmr1p3n7'],
      sequenceRev: 1,
    });
    expect(dupRes.status).toBe(400);

    // Reject over-pick (> pick_count) with 400
    const overRes = await putResponseApi(multiToken, multiAttempt.attemptId, 0, {
      selectedOptionIds: ['opt_dmr1k8v4', 'opt_dmr1p3n7', 'opt_dmr1w6t2'],
      sequenceRev: 1,
    });
    expect(overRes.status).toBe(400);

    // Authored order sorting (authored order: 0=opt_dmr1k8v4, 1=opt_dmr1p3n7, 2=opt_dmr1w6t2, 3=opt_dmr1h9c5)
    // Send reverse authored order -> MUST sort into authored order and mirror element [0].
    const sortRes = await putResponseApi(multiToken, multiAttempt.attemptId, 0, {
      selectedOptionIds: ['opt_dmr1h9c5', 'opt_dmr1k8v4'],
      sequenceRev: 2,
    });
    expect(sortRes.status).toBe(200);
    const sortBody = (await sortRes.json()) as SaveResponseResultDTO;
    expect(sortBody.selectedOptionIds).toEqual(['opt_dmr1k8v4', 'opt_dmr1h9c5']);
    expect(sortBody.selectedOptionId).toBe('opt_dmr1k8v4');

    // Precedence: selectedOptionIds overrides selectedOptionId when both are sent
    const precRes = await putResponseApi(multiToken, multiAttempt.attemptId, 0, {
      selectedOptionIds: ['opt_dmr1w6t2', 'opt_dmr1p3n7'],
      selectedOptionId: 'opt_dmr1k8v4',
      sequenceRev: 3,
    });
    expect(precRes.status).toBe(200);
    const precBody = (await precRes.json()) as SaveResponseResultDTO;
    expect(precBody.selectedOptionIds).toEqual(['opt_dmr1p3n7', 'opt_dmr1w6t2']);
    expect(precBody.selectedOptionId).toBe('opt_dmr1p3n7');

    // Active attempt read counts full pick-2 as answered (answeredCount = 1)
    const fullRead = (await (
      await attemptGet(
        new Request(`${APP_ORIGIN}/api/attempts/${multiAttempt.attemptId}`, {
          headers: { Cookie: cookieHeader(multiToken) },
        }),
        { params: Promise.resolve({ attemptId: multiAttempt.attemptId }) }
      )
    ).json()) as ActiveAttemptDetailDTO;
    expect(fullRead.answeredCount).toBe(1);
    expect(fullRead.items[0].response.selectedOptionIds).toEqual(['opt_dmr1p3n7', 'opt_dmr1w6t2']);

    // Real answer clear via [] (even alongside a non-null selectedOptionId) writes NULL to BOTH columns
    const clearArrRes = await putResponseApi(multiToken, multiAttempt.attemptId, 0, {
      selectedOptionIds: [],
      selectedOptionId: 'opt_dmr1k8v4',
      sequenceRev: 4,
    });
    expect(clearArrRes.status).toBe(200);
    expect((await clearArrRes.json()) as SaveResponseResultDTO).toMatchObject({
      selectedOptionId: null,
      selectedOptionIds: null,
    });
    const clearedDb = await pool.query<{
      selected_option_id: string | null;
      selected_option_ids: string[] | null;
    }>(
      `SELECT selected_option_id, selected_option_ids FROM responses WHERE attempt_id = $1 AND item_position = 0`,
      [multiAttempt.attemptId]
    );
    expect(clearedDb.rows[0]).toEqual({
      selected_option_id: null,
      selected_option_ids: null,
    });

    // Legacy selectedOptionId-only on multi-response mirrors into [selectedOptionId] partial draft
    const legacyPartial = await putResponseApi(multiToken, multiAttempt.attemptId, 0, {
      selectedOptionId: 'opt_dmr1p3n7',
      sequenceRev: 5,
    });
    expect(legacyPartial.status).toBe(200);
    expect((await legacyPartial.json()) as SaveResponseResultDTO).toMatchObject({
      selectedOptionId: 'opt_dmr1p3n7',
      selectedOptionIds: ['opt_dmr1p3n7'],
    });

    // Partial draft (1 of 2) MUST NOT increment answeredCount on active-attempt read!
    const partialRead = (await (
      await attemptGet(
        new Request(`${APP_ORIGIN}/api/attempts/${multiAttempt.attemptId}`, {
          headers: { Cookie: cookieHeader(multiToken) },
        }),
        { params: Promise.resolve({ attemptId: multiAttempt.attemptId }) }
      )
    ).json()) as ActiveAttemptDetailDTO;
    expect(partialRead.answeredCount).toBe(0);
    expect(partialRead.items[0].response.selectedOptionIds).toEqual(['opt_dmr1p3n7']);

    // Clear via null selectedOptionIds
    const clearNullRes = await putResponseApi(multiToken, multiAttempt.attemptId, 0, {
      selectedOptionIds: null,
      sequenceRev: 6,
    });
    expect(clearNullRes.status).toBe(200);
    expect((await clearNullRes.json()) as SaveResponseResultDTO).toMatchObject({
      selectedOptionId: null,
      selectedOptionIds: null,
    });

    // --- Equal-millisecond timestamp comparison on full arrays ({A, B} vs {A, C}) ---
    const equalMs = Date.now() + 60_000;
    const tsSave1 = await putResponseApi(multiToken, multiAttempt.attemptId, 0, {
      selectedOptionIds: ['opt_dmr1k8v4', 'opt_dmr1p3n7'],
      sequenceRev: 10,
      answerUpdatedAtMs: equalMs,
    });
    expect(tsSave1.status).toBe(200);
    expect((await tsSave1.json()) as SaveResponseResultDTO).toMatchObject({
      stale: false,
      selectedOptionId: 'opt_dmr1k8v4',
      selectedOptionIds: ['opt_dmr1k8v4', 'opt_dmr1p3n7'],
    });

    // Identical set in reversed order at equal ms with lower rev is idempotent (stale: false)
    const tsSameRevLower = await putResponseApi(multiToken, multiAttempt.attemptId, 0, {
      selectedOptionIds: ['opt_dmr1p3n7', 'opt_dmr1k8v4'],
      sequenceRev: 9,
      answerUpdatedAtMs: equalMs,
    });
    expect(tsSameRevLower.status).toBe(200);
    expect((await tsSameRevLower.json()) as SaveResponseResultDTO).toMatchObject({
      stale: false,
      selectedOptionIds: ['opt_dmr1k8v4', 'opt_dmr1p3n7'],
    });

    // Different set sharing element [0] (`{A, C}` vs `{A, B}`) at equal ms with lower rev MUST be stale!
    const tsDiffLower = await putResponseApi(multiToken, multiAttempt.attemptId, 0, {
      selectedOptionIds: ['opt_dmr1k8v4', 'opt_dmr1w6t2'],
      sequenceRev: 9,
      answerUpdatedAtMs: equalMs,
    });
    expect(tsDiffLower.status).toBe(200);
    expect((await tsDiffLower.json()) as SaveResponseResultDTO).toMatchObject({
      stale: true,
      selectedOptionId: 'opt_dmr1k8v4',
      selectedOptionIds: ['opt_dmr1k8v4', 'opt_dmr1p3n7'],
    });

    // Different set sharing element [0] (`{A, C}` vs `{A, B}`) at equal ms with HIGHER rev MUST update!
    const tsDiffHigher = await putResponseApi(multiToken, multiAttempt.attemptId, 0, {
      selectedOptionIds: ['opt_dmr1k8v4', 'opt_dmr1w6t2'],
      sequenceRev: 11,
      answerUpdatedAtMs: equalMs,
    });
    expect(tsDiffHigher.status).toBe(200);
    expect((await tsDiffHigher.json()) as SaveResponseResultDTO).toMatchObject({
      stale: false,
      selectedOptionId: 'opt_dmr1k8v4',
      selectedOptionIds: ['opt_dmr1k8v4', 'opt_dmr1w6t2'],
    });

    // Flag-only update preserves selected_option_ids
    const flagOnly = await putResponseApi(multiToken, multiAttempt.attemptId, 0, {
      flagged: true,
      sequenceRev: 12,
      flagUpdatedAtMs: 1_700_000_060_000,
    });
    expect(flagOnly.status).toBe(200);
    expect((await flagOnly.json()) as SaveResponseResultDTO).toMatchObject({
      stale: false,
      flagged: true,
      selectedOptionId: 'opt_dmr1k8v4',
      selectedOptionIds: ['opt_dmr1k8v4', 'opt_dmr1w6t2'],
    });
  });

  it('runs demof-tt-multi end to end on Postgres: partial draft, zero partial credit, exact right set, Topic Test briefing answered_count, Debrief summary & pre-0038 reprojectDebriefSummarySurface backfill', async () => {
    const { token } = await createPreviewLearnerToken({
      workosUserId: 'wos_mrq_demof_e2e',
      email: 'mrq-demof-e2e@example.com',
      databaseUrl: db.connectionString,
    });

    const sortLetters = (letters: DisplayLetter[]) =>
      [...letters].sort((a, b) => a.localeCompare(b));

    // --- Run 1: Partial draft (1 of 2 right options) -> isCorrect=false, isUnanswered=true, unansweredCount=1 ---
    const attemptPartial = await startAttemptApi(token, 'demof-tt-multi');
    const partialLetterById = new Map(
      attemptPartial.items[0].options.map((o) => [o.optionId, o.displayLetter])
    );
    expect(
      (
        await putResponseApi(token, attemptPartial.attemptId, 0, {
          selectedOptionIds: ['opt_dmr1p3n7'],
          sequenceRev: 1,
        })
      ).status
    ).toBe(200);

    const resultsPartial = await submitAttemptApi(token, attemptPartial.attemptId);
    expect(resultsPartial.correctCount).toBe(0);
    expect(resultsPartial.unansweredCount).toBe(1);
    expect(resultsPartial.answeredCount).toBe(0);
    expect(resultsPartial.accuracyPct).toBe(0);

    const partialItem = resultsPartial.items[0];
    const expectedPartialCorrectLetters = sortLetters([
      partialLetterById.get('opt_dmr1p3n7')!,
      partialLetterById.get('opt_dmr1w6t2')!,
    ]);
    const expectedPartialPickedLetter = partialLetterById.get('opt_dmr1p3n7')!;

    expect(partialItem.pickCount).toBe(2);
    expect(partialItem.isCorrect).toBe(false);
    expect(partialItem.isUnanswered).toBe(true);
    expect(partialItem.selectedOptionId).toBe('opt_dmr1p3n7');
    expect(partialItem.selectedOptionIds).toEqual(['opt_dmr1p3n7']);
    expect(partialItem.correctOptionId).toBe('opt_dmr1p3n7');
    expect(partialItem.correctOptionIds).toEqual(['opt_dmr1p3n7', 'opt_dmr1w6t2']);
    expect(partialItem.selectedDisplayLetters).toEqual([expectedPartialPickedLetter]);
    expect(partialItem.correctDisplayLetters).toEqual(expectedPartialCorrectLetters);
    expect(partialItem.options.filter((o) => o.isCorrect).map((o) => o.optionId).sort()).toEqual([
      'opt_dmr1p3n7',
      'opt_dmr1w6t2',
    ]);
    expect(partialItem.options.filter((o) => o.isSelected).map((o) => o.optionId)).toEqual([
      'opt_dmr1p3n7',
    ]);

    // Verify frozen DB columns on attempt_outcome_items
    const frozenPartialDb = await pool.query<{
      selected_option_id: string | null;
      selected_option_ids: string[] | null;
      correct_option_id: string;
      correct_option_ids: string[] | null;
      is_correct: boolean;
    }>(
      `SELECT selected_option_id, selected_option_ids, correct_option_id, correct_option_ids, is_correct
         FROM attempt_outcome_items
        WHERE attempt_id = $1 AND item_position = 0`,
      [attemptPartial.attemptId]
    );
    expect(frozenPartialDb.rows[0]).toEqual({
      selected_option_id: 'opt_dmr1p3n7',
      selected_option_ids: ['opt_dmr1p3n7'],
      correct_option_id: 'opt_dmr1p3n7',
      correct_option_ids: ['opt_dmr1p3n7', 'opt_dmr1w6t2'],
      is_correct: false,
    });

    // Topic Test briefing answered_count MUST be 0 for partial draft attempt!
    const briefingAfterPartial = (await (
      await briefingGet(
        new Request(`${APP_ORIGIN}/api/assessments/demof-tt-multi/briefing?exam=demo-f`, {
          headers: { Cookie: cookieHeader(token) },
        }),
        { params: Promise.resolve({ formId: 'demof-tt-multi' }) }
      )
    ).json()) as AssessmentBriefingDTO;
    expect(briefingAfterPartial.pastAttempts[0]).toMatchObject({
      attemptId: attemptPartial.attemptId,
      answeredCount: 0,
      questionCount: 1,
      correctCount: 0,
    });

    // Open Debrief session on Run 1 (partial pick) & verify zero secrets + pre-0038 reprojection backfill
    const debriefRes = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: attemptPartial.attemptId, focusItemPosition: 0 }),
      })
    );
    expect(debriefRes.status).toBe(200);
    const debriefPayload = (await debriefRes.json()) as DebriefSessionApiResponse;

    const chip0 = debriefPayload.debriefSummary.itemChips[0];
    expect(chip0.pickCount).toBe(2);
    expect(chip0.selectedDisplayLetters).toEqual([expectedPartialPickedLetter]);
    expect(chip0.correctDisplayLetters).toEqual(expectedPartialCorrectLetters);
    expect('correctOptionIds' in chip0).toBe(false);
    expect('selectedOptionIds' in chip0).toBe(false);

    // Compiled DebriefSummary surface passes assertZeroSecretsSerialized
    const compiledSummary = compileDebriefSummarySurface(debriefPayload.debriefSummary);
    expect(() =>
      assertZeroSecretsSerialized(compiledSummary.createSurfaceMessage, 'test:compileDebriefSummary')
    ).not.toThrow();

    // Simulate a persisted pre-0038 stage_debrief_summary surface (missing pickCount/letter arrays,
    // plus test defensive stripping if stray secret/ID keys ever existed on a chip).
    const persistedSummary = debriefPayload.surfaces.find(
      (s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID
    );
    expect(persistedSummary).toBeDefined();
    const pre0038Surface = structuredClone(persistedSummary!);
    const stripChipToPre0038 = (rawChip: Record<string, unknown>) => {
      const clone = { ...rawChip };
      delete clone.pickCount;
      delete clone.selectedDisplayLetters;
      delete clone.correctDisplayLetters;
      // Inject stray keys to verify reproject strips them cleanly
      clone.correctOptionIds = ['opt_dmr1p3n7', 'opt_dmr1w6t2'];
      clone.selectedOptionIds = ['opt_dmr1p3n7'];
      return clone;
    };
    const stateChips = (pre0038Surface.state as { itemChips: Array<Record<string, unknown>> })
      .itemChips;
    stateChips[0] = stripChipToPre0038(stateChips[0]);
    const csDataModel = (
      pre0038Surface.createSurfaceMessage.createSurface as {
        dataModel: { debriefSummary: { itemChips: Array<Record<string, unknown>> } };
      }
    ).dataModel;
    csDataModel.debriefSummary.itemChips[0] = stripChipToPre0038(
      csDataModel.debriefSummary.itemChips[0]
    );

    const reprojected = reprojectDebriefSummarySurface(
      pre0038Surface,
      debriefPayload.debriefSummary
    );
    expect(() =>
      assertZeroSecretsSerialized(reprojected.createSurfaceMessage, 'test:reproject:cs')
    ).not.toThrow();
    expect(() =>
      assertZeroSecretsSerialized(reprojected.state, 'test:reproject:state')
    ).not.toThrow();

    const reprojectedStateChip = (
      reprojected.state as { itemChips: Array<Record<string, unknown>> }
    ).itemChips[0];
    const reprojectedDmChip = (
      reprojected.createSurfaceMessage.createSurface as {
        dataModel: { debriefSummary: { itemChips: Array<Record<string, unknown>> } };
      }
    ).dataModel.debriefSummary.itemChips[0];

    for (const rChip of [reprojectedStateChip, reprojectedDmChip]) {
      expect(rChip.pickCount).toBe(2);
      expect(rChip.selectedDisplayLetters).toEqual([expectedPartialPickedLetter]);
      expect(rChip.correctDisplayLetters).toEqual(expectedPartialCorrectLetters);
      expect(rChip.isCorrect).toBe(false);
      expect(rChip.isUnanswered).toBe(true);
      expect('correctOptionIds' in rChip).toBe(false);
      expect('selectedOptionIds' in rChip).toBe(false);
    }

    // Verify questionFromAttempt & formatPinnedDebriefItemBlock on partial pick
    expect(debriefPayload.focusedItem).not.toBeNull();
    const qos = questionFromAttempt(debriefPayload.focusedItem!);
    expect(qos.hasSeveralAnswers).toBe(true);
    expect(qos.correctLetters).toEqual(expectedPartialCorrectLetters);

    const pinnedBlockPartial = formatPinnedDebriefItemBlock(debriefPayload.focusedItem!);
    expect(pinnedBlockPartial).toContain(
      `Required picks: 2 | Learner picks: ${expectedPartialPickedLetter} (1 of 2 picked, incomplete) | Correct answers: ${expectedPartialCorrectLetters.join(', ')}`
    );

    // --- Run 2: Full wrong pick (1 right + 1 wrong) -> zero partial credit, isUnanswered=false ---
    const attemptWrong = await startAttemptApi(token, 'demof-tt-multi');
    const wrongLetterById = new Map(
      attemptWrong.items[0].options.map((o) => [o.optionId, o.displayLetter])
    );
    expect(
      (
        await putResponseApi(token, attemptWrong.attemptId, 0, {
          selectedOptionIds: ['opt_dmr1p3n7', 'opt_dmr1k8v4'],
          sequenceRev: 1,
        })
      ).status
    ).toBe(200);
    const resultsWrong = await submitAttemptApi(token, attemptWrong.attemptId);
    expect(resultsWrong.correctCount).toBe(0);
    expect(resultsWrong.unansweredCount).toBe(0);
    expect(resultsWrong.answeredCount).toBe(1);
    expect(resultsWrong.items[0].isCorrect).toBe(false);
    expect(resultsWrong.items[0].isUnanswered).toBe(false);
    expect(resultsWrong.items[0].selectedOptionIds).toEqual(['opt_dmr1k8v4', 'opt_dmr1p3n7']);
    const wrongPickedLetters = sortLetters([
      wrongLetterById.get('opt_dmr1k8v4')!,
      wrongLetterById.get('opt_dmr1p3n7')!,
    ]);
    const wrongCorrectLetters = sortLetters([
      wrongLetterById.get('opt_dmr1p3n7')!,
      wrongLetterById.get('opt_dmr1w6t2')!,
    ]);
    expect(resultsWrong.items[0].selectedDisplayLetters).toEqual(wrongPickedLetters);
    expect(resultsWrong.items[0].correctDisplayLetters).toEqual(wrongCorrectLetters);

    const wrongPinnedBlock = formatPinnedDebriefItemBlock({
      ...resultsWrong.items[0],
      questionNumber: 1,
    });
    expect(wrongPinnedBlock).toContain(
      `Required picks: 2 | Learner picks: ${wrongPickedLetters.join(', ')} | Correct answers: ${wrongCorrectLetters.join(', ')}`
    );

    // --- Run 3: Zero picks -> selected_option_ids=NULL, selectedDisplayLetters=[], Unanswered ---
    const attemptBlank = await startAttemptApi(token, 'demof-tt-multi');
    const resultsBlank = await submitAttemptApi(token, attemptBlank.attemptId);
    expect(resultsBlank.correctCount).toBe(0);
    expect(resultsBlank.unansweredCount).toBe(1);
    expect(resultsBlank.items[0].selectedOptionId).toBeNull();
    expect(resultsBlank.items[0].selectedOptionIds).toBeNull();
    expect(resultsBlank.items[0].selectedDisplayLetters).toEqual([]);
    expect(resultsBlank.items[0].isUnanswered).toBe(true);
    const blankPinnedBlock = formatPinnedDebriefItemBlock({
      ...resultsBlank.items[0],
      questionNumber: 1,
    });
    expect(blankPinnedBlock).toContain('Required picks: 2 | Learner picks: Unanswered | Correct answers:');

    // --- Run 4: Exact right set (sent in reverse authored order) -> 100%, answeredCount=1 in briefing ---
    const attemptRight = await startAttemptApi(token, 'demof-tt-multi');
    expect(
      (
        await putResponseApi(token, attemptRight.attemptId, 0, {
          selectedOptionIds: ['opt_dmr1w6t2', 'opt_dmr1p3n7'],
          sequenceRev: 1,
        })
      ).status
    ).toBe(200);
    const resultsRight = await submitAttemptApi(token, attemptRight.attemptId);
    expect(resultsRight.correctCount).toBe(1);
    expect(resultsRight.unansweredCount).toBe(0);
    expect(resultsRight.accuracyPct).toBe(100);
    expect(resultsRight.items[0].isCorrect).toBe(true);
    expect(resultsRight.items[0].isUnanswered).toBe(false);
    expect(resultsRight.items[0].selectedOptionIds).toEqual(['opt_dmr1p3n7', 'opt_dmr1w6t2']);

    const briefingAfterRight = (await (
      await briefingGet(
        new Request(`${APP_ORIGIN}/api/assessments/demof-tt-multi/briefing?exam=demo-f`, {
          headers: { Cookie: cookieHeader(token) },
        }),
        { params: Promise.resolve({ formId: 'demof-tt-multi' }) }
      )
    ).json()) as AssessmentBriefingDTO;
    const rightHistoryRow = briefingAfterRight.pastAttempts.find(
      (p) => p.attemptId === attemptRight.attemptId
    );
    expect(rightHistoryRow).toMatchObject({
      answeredCount: 1,
      questionCount: 1,
      correctCount: 1,
      accuracyPct: 100,
    });
  });

  it('supports pick-2 & pick-3 Mock Exam items on Postgres: Mock briefing answered_count, lazy expiry, lazy Debrief loaders, and full-attempt Debrief system prompt detection when outside preloadedItems', async () => {
    const startMs = Date.parse('2026-12-30T10:00:00.000Z');
    let currentMs = startMs;
    setServerClock({ now: () => new Date(currentMs), nowMs: () => currentMs });
    setDeterministicShuffleForTests(true);

    const { learnerId, token } = await createPreviewLearnerToken({
      workosUserId: 'wos_mrq_mock_e2e',
      email: 'mrq-mock-e2e@example.com',
      databaseUrl: db.connectionString,
    });

    const mockAttempt = await startAttemptApi(token, TEST_MOCK_FORM_ID);
    expect(mockAttempt.items).toHaveLength(10);

    const singleMap = new Map(mockSeed.singleItems.map((s) => [s.itemId, s]));
    const pick2Item = mockAttempt.items.find((i) => i.itemId === PICK2_ITEM_ID)!;
    const pick3Item = mockAttempt.items.find((i) => i.itemId === PICK3_ITEM_ID)!;
    expect(pick2Item.pickCount).toBe(2);
    expect(pick3Item.pickCount).toBe(3);

    // 1. Answer all 8 single-answer items WRONG (creates an 8-item single-answer gap cluster in Scenario 1)
    for (const item of mockAttempt.items) {
      const single = singleMap.get(item.itemId);
      if (!single) continue;
      expect(item.pickCount).toBeNull();
      const putRes = await putResponseApi(token, mockAttempt.attemptId, item.itemPosition, {
        selectedOptionId: single.wrongOptionId,
        sequenceRev: 1,
      });
      expect(putRes.status).toBe(200);
    }

    // 2. Save partial 1-of-2 draft on pick-2 AND partial 2-of-3 draft on pick-3
    expect(
      (
        await putResponseApi(token, mockAttempt.attemptId, pick2Item.itemPosition, {
          selectedOptionIds: [mockSeed.pick2CorrectIds[0]],
          sequenceRev: 1,
        })
      ).status
    ).toBe(200);
    expect(
      (
        await putResponseApi(token, mockAttempt.attemptId, pick3Item.itemPosition, {
          selectedOptionIds: [mockSeed.pick3CorrectIds[0], mockSeed.pick3CorrectIds[1]],
          sequenceRev: 1,
        })
      ).status
    ).toBe(200);

    // Active-attempt read MUST count ONLY the 8 single-answer items (neither partial draft counts!)
    const partialMockRead = (await (
      await attemptGet(
        new Request(`${APP_ORIGIN}/api/attempts/${mockAttempt.attemptId}`, {
          headers: { Cookie: cookieHeader(token) },
        }),
        { params: Promise.resolve({ attemptId: mockAttempt.attemptId }) }
      )
    ).json()) as ActiveAttemptDetailDTO;
    expect(partialMockRead.answeredCount).toBe(8);

    // 3. Complete pick-3 with all 3 right answers (sent out of authored order!) while leaving pick-2 at 1-of-2 partial draft
    const pick3SaveRes = await putResponseApi(token, mockAttempt.attemptId, pick3Item.itemPosition, {
      selectedOptionIds: [
        mockSeed.pick3CorrectIds[2],
        mockSeed.pick3CorrectIds[0],
        mockSeed.pick3CorrectIds[1],
      ],
      sequenceRev: 2,
    });
    expect(pick3SaveRes.status).toBe(200);
    expect((await pick3SaveRes.json()) as SaveResponseResultDTO).toMatchObject({
      selectedOptionId: mockSeed.pick3CorrectIds[0],
      selectedOptionIds: mockSeed.pick3CorrectIds,
    });

    const updatedMockRead = (await (
      await attemptGet(
        new Request(`${APP_ORIGIN}/api/attempts/${mockAttempt.attemptId}`, {
          headers: { Cookie: cookieHeader(token) },
        }),
        { params: Promise.resolve({ attemptId: mockAttempt.attemptId }) }
      )
    ).json()) as ActiveAttemptDetailDTO;
    expect(updatedMockRead.answeredCount).toBe(9);

    // 4. Advance clock past 120-minute expiry WITHOUT submitting -> triggers lazy expiry & grading!
    currentMs = startMs + 121 * 60 * 1000;

    // Mock Exam briefing triggers lazy expiry and reports answeredCount = 9 (8 single + 1 full pick-3; excludes 1-of-2 partial draft!)
    const mockBriefingRes = await mockBriefingGet(
      new Request(`${APP_ORIGIN}/api/mocks/${TEST_MOCK_FORM_ID}?exam=demo-f`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ formId: TEST_MOCK_FORM_ID }) }
    );
    expect(mockBriefingRes.status).toBe(200);
    const mockBriefing = (await mockBriefingRes.json()) as MockExamBriefingDTO;
    expect(mockBriefing.pastAttempts).toHaveLength(1);
    expect(mockBriefing.pastAttempts[0]).toMatchObject({
      attemptId: mockAttempt.attemptId,
      status: 'expired',
      questionCount: 10,
      answeredCount: 9,
      correctCount: 1,
      accuracyPct: 10,
    });

    // Verify lazy-expired Results DTO
    const expiredResultsRes = await resultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${mockAttempt.attemptId}/results`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId: mockAttempt.attemptId }) }
    );
    expect(expiredResultsRes.status).toBe(200);
    const expiredResults = (await expiredResultsRes.json()) as AttemptResultsDTO;
    expect(expiredResults.status).toBe('expired');
    expect(expiredResults.correctCount).toBe(1);
    expect(expiredResults.unansweredCount).toBe(1);
    expect(expiredResults.answeredCount).toBe(9);

    const gradedPick2 = expiredResults.items.find((i) => i.itemId === PICK2_ITEM_ID)!;
    const gradedPick3 = expiredResults.items.find((i) => i.itemId === PICK3_ITEM_ID)!;

    expect(gradedPick2.pickCount).toBe(2);
    expect(gradedPick2.isCorrect).toBe(false);
    expect(gradedPick2.isUnanswered).toBe(true);
    expect(gradedPick2.selectedOptionIds).toEqual([mockSeed.pick2CorrectIds[0]]);
    expect(gradedPick2.correctOptionIds).toEqual(mockSeed.pick2CorrectIds);
    expect(gradedPick2.selectedDisplayLetters).toHaveLength(1);
    expect(gradedPick2.correctDisplayLetters).toHaveLength(2);

    expect(gradedPick3.pickCount).toBe(3);
    expect(gradedPick3.isCorrect).toBe(true);
    expect(gradedPick3.isUnanswered).toBe(false);
    expect(gradedPick3.selectedOptionIds).toEqual(mockSeed.pick3CorrectIds);
    expect(gradedPick3.correctOptionIds).toEqual(mockSeed.pick3CorrectIds);
    expect(gradedPick3.selectedDisplayLetters).toHaveLength(3);
    expect(gradedPick3.correctDisplayLetters).toHaveLength(3);
    expect(gradedPick3.options.filter((o) => o.isCorrect)).toHaveLength(3);
    expect(gradedPick3.options.filter((o) => o.isSelected)).toHaveLength(3);

    // 5. Start Mock Exam Debrief session and verify BOTH pick-2 & pick-3 are OUTSIDE preloadedItems!
    const startedDebrief = await startOrResumeDebriefSession({
      learnerId,
      attemptId: mockAttempt.attemptId,
      examCode: 'demo-f',
    });
    expect(startedDebrief.ok).toBe(true);
    if (!startedDebrief.ok) throw new Error('expected debrief session');

    const { context } = startedDebrief;
    expect(context.preloadedItems.length).toBeLessThanOrEqual(MAX_MOCK_PRELOADED_ITEMS);
    expect(context.preloadedItems.length).toBe(6);
    expect(
      context.preloadedItems.every((item) => item.pickCount === null)
    ).toBe(true);
    expect(
      context.preloadedItems.some((item) => item.itemId === PICK2_ITEM_ID || item.itemId === PICK3_ITEM_ID)
    ).toBe(false);

    // DebriefSummary itemChips STILL carry pickCount & display letters across all 10 items with zero secrets
    const chipPick2 = context.debriefSummary.itemChips.find((c) => c.itemId === PICK2_ITEM_ID)!;
    const chipPick3 = context.debriefSummary.itemChips.find((c) => c.itemId === PICK3_ITEM_ID)!;
    expect(chipPick2.pickCount).toBe(2);
    expect(chipPick2.selectedDisplayLetters).toEqual(gradedPick2.selectedDisplayLetters);
    expect(chipPick2.correctDisplayLetters).toEqual(gradedPick2.correctDisplayLetters);
    expect('correctOptionIds' in chipPick2).toBe(false);
    expect('selectedOptionIds' in chipPick2).toBe(false);
    expect(chipPick3.pickCount).toBe(3);
    expect(chipPick3.selectedDisplayLetters).toEqual(gradedPick3.selectedDisplayLetters);
    expect(chipPick3.correctDisplayLetters).toEqual(gradedPick3.correctDisplayLetters);

    // 6. Full-attempt Debrief immutable system prompt detects Multiple-Response Questions via itemChips
    //    EVEN THOUGH zero Multiple-Response items are in `preloadedItems`!
    const demoFContract = getExamContract('demo-f', '1.0');
    const multiMockPrompt = buildDebriefImmutableSystemPrompt({
      debriefSummary: context.debriefSummary,
      preloadedItems: context.preloadedItems,
      triageSummaryLines: context.triageSummaryLines,
      preloadedCitations: context.citations,
      outOfScopeRules: context.outOfScopeRules,
      exam: demoFContract,
    });
    expect(multiMockPrompt).toContain('Multiple-response questions (pick 2 or pick 3');

    // Contrast: when every item chip is single-answer (`pickCount: null`), the multi-response rule is OMITTED!
    const singleOnlySummary = {
      ...context.debriefSummary,
      itemChips: context.debriefSummary.itemChips.map((c) => ({
        ...c,
        pickCount: null,
      })),
    };
    const singleOnlyPrompt = buildDebriefImmutableSystemPrompt({
      debriefSummary: singleOnlySummary,
      preloadedItems: context.preloadedItems,
      triageSummaryLines: context.triageSummaryLines,
      preloadedCitations: context.citations,
      outOfScopeRules: context.outOfScopeRules,
      exam: demoFContract,
    });
    expect(singleOnlyPrompt).not.toContain('Multiple-response questions (pick 2 or pick 3');

    // 7. Lazy loader `loadAttemptItemForDebrief` returns full multi-response fields on out-of-preload items
    const lazyPick2 = await loadAttemptItemForDebrief({
      learnerId,
      boundAttemptId: mockAttempt.attemptId,
      itemPosition: gradedPick2.itemPosition,
      db: pool,
    });
    expect(lazyPick2.ok).toBe(true);
    if (!lazyPick2.ok) throw new Error('expected lazy pick2');
    expect(lazyPick2.item.pickCount).toBe(2);
    expect(lazyPick2.item.selectedOptionIds).toEqual([mockSeed.pick2CorrectIds[0]]);
    expect(lazyPick2.item.correctOptionIds).toEqual(mockSeed.pick2CorrectIds);
    expect(lazyPick2.item.selectedDisplayLetters).toEqual(gradedPick2.selectedDisplayLetters);
    expect(lazyPick2.item.correctDisplayLetters).toEqual(gradedPick2.correctDisplayLetters);
    expect(lazyPick2.item.isUnanswered).toBe(true);

    const lazyPick3 = await loadAttemptItemForDebrief({
      learnerId,
      boundAttemptId: mockAttempt.attemptId,
      itemId: PICK3_ITEM_ID,
      db: pool,
    });
    expect(lazyPick3.ok).toBe(true);
    if (!lazyPick3.ok) throw new Error('expected lazy pick3');
    expect(lazyPick3.item.pickCount).toBe(3);
    expect(lazyPick3.item.selectedOptionIds).toEqual(mockSeed.pick3CorrectIds);
    expect(lazyPick3.item.correctOptionIds).toEqual(mockSeed.pick3CorrectIds);
    expect(lazyPick3.item.selectedDisplayLetters).toEqual(gradedPick3.selectedDisplayLetters);
    expect(lazyPick3.item.correctDisplayLetters).toEqual(gradedPick3.correctDisplayLetters);
    expect(lazyPick3.item.isUnanswered).toBe(false);

    // 8. Lazy loader `loadScenarioMissesForDebrief` + `load_scenario_misses` tool `toModelOutput`
    const scenario2Misses = await loadScenarioMissesForDebrief({
      learnerId,
      boundAttemptId: mockAttempt.attemptId,
      scenarioNumber: 2,
      db: pool,
    });
    expect(scenario2Misses.ok).toBe(true);
    if (!scenario2Misses.ok) throw new Error('expected scenario 2 misses');
    expect(scenario2Misses.score).toMatchObject({
      totalCount: 2,
      correctCount: 1,
      missedCount: 1,
      unansweredCount: 1,
    });
    expect(scenario2Misses.missedItems).toHaveLength(1);
    expect(scenario2Misses.missedItems[0]).toMatchObject({
      itemId: PICK2_ITEM_ID,
      pickCount: 2,
      selectedOptionIds: [mockSeed.pick2CorrectIds[0]],
      correctOptionIds: mockSeed.pick2CorrectIds,
      selectedDisplayLetters: gradedPick2.selectedDisplayLetters,
      correctDisplayLetters: gradedPick2.correctDisplayLetters,
      isUnanswered: true,
    });

    const loadedCtx = await loadDebriefSessionById({
      learnerId,
      sessionId: context.session.id,
    });
    expect(loadedCtx.ok).toBe(true);
    if (!loadedCtx.ok) throw new Error('expected loaded debrief session');

    const extraTools = buildMockDebriefExtraTools(loadedCtx.context);
    const scenarioTool = extraTools.load_scenario_misses as unknown as {
      execute: (input: { scenarioNumber: number }, opts: { toolCallId: string }) => Promise<unknown>;
      toModelOutput: (args: { toolCallId: string; output: unknown }) => { type: string; value: Record<string, unknown> };
    };
    const toolExecOut = await scenarioTool.execute(
      { scenarioNumber: 2 },
      { toolCallId: 'tc_mrq_sc2' }
    );
    const modelOut = scenarioTool.toModelOutput({
      toolCallId: 'tc_mrq_sc2',
      output: toolExecOut,
    });
    const missedSummaries = modelOut.value.missedItems as Array<Record<string, unknown>>;
    expect(missedSummaries).toHaveLength(1);
    expect(missedSummaries[0]).toMatchObject({
      itemId: PICK2_ITEM_ID,
      pickCount: 2,
      selectedDisplayLetters: gradedPick2.selectedDisplayLetters,
      correctDisplayLetters: gradedPick2.correctDisplayLetters,
      isUnanswered: true,
    });

    // 9. Second Mock Exam attempt: pick-3 with 2 right + 1 wrong -> zero partial credit!
    currentMs += 60 * 1000;
    const mockAttempt2 = await startAttemptApi(token, TEST_MOCK_FORM_ID);
    const pick3Item2 = mockAttempt2.items.find((i) => i.itemId === PICK3_ITEM_ID)!;
    expect(
      (
        await putResponseApi(token, mockAttempt2.attemptId, pick3Item2.itemPosition, {
          selectedOptionIds: [
            mockSeed.pick3CorrectIds[0],
            mockSeed.pick3CorrectIds[1],
            mockSeed.pick3WrongId,
          ],
          sequenceRev: 1,
        })
      ).status
    ).toBe(200);
    const results2 = await submitAttemptApi(token, mockAttempt2.attemptId);
    const gradedPick3Wrong = results2.items.find((i) => i.itemId === PICK3_ITEM_ID)!;
    expect(gradedPick3Wrong.pickCount).toBe(3);
    expect(gradedPick3Wrong.isCorrect).toBe(false);
    expect(gradedPick3Wrong.isUnanswered).toBe(false);
    expect(gradedPick3Wrong.selectedOptionIds).toEqual([
      mockSeed.pick3CorrectIds[0],
      mockSeed.pick3WrongId,
      mockSeed.pick3CorrectIds[1],
    ]);
    expect(gradedPick3Wrong.selectedDisplayLetters).toHaveLength(3);
  });

  it('preserves single-answer Debrief pinned item block, reply rules, and questionFromAttempt byte-for-byte', () => {
    // Reply rules byte-for-byte identity when hasMultipleResponseQuestions is omitted/false
    expect(debriefReplyRulesSection(false)).toBe(
      debriefReplyRulesSection(false, { hasMultipleResponseQuestions: false })
    );
    expect(debriefReplyRulesSection(true)).toBe(
      debriefReplyRulesSection(true, { hasMultipleResponseQuestions: false })
    );
    expect(debriefReplyRulesSection(false, { hasMultipleResponseQuestions: true })).toContain(
      'Multiple-response questions (pick 2 or pick 3'
    );

    const legacySingleItem: DebriefPreloadedItemDTO = {
      itemPosition: 0,
      questionNumber: 1,
      itemId: 'item_single_01',
      itemRevisionId: 'item_single_01:v1',
      slotId: 'slot_single_01',
      domainId: 'd1',
      topicId: 'topic-1-1',
      primaryTaskStatementId: '1.1',
      selectedOptionId: 'opt_a',
      selectedDisplayLetter: 'A',
      correctOptionId: 'opt_b',
      correctDisplayLetter: 'B',
      isCorrect: false,
      isUnanswered: false,
      flagged: false,
      stemMarkdown: 'What stops the loop?',
      options: [
        {
          displayLetter: 'A',
          optionId: 'opt_a',
          textMarkdown: 'Parse text',
          rationale: 'Fragile',
          isCorrect: false,
          isSelected: true,
        },
        {
          displayLetter: 'B',
          optionId: 'opt_b',
          textMarkdown: 'Check stop_reason',
          rationale: 'Deterministic',
          isCorrect: true,
          isSelected: false,
        },
      ],
      explanationSummary: 'Inspect stop_reason explicitly.',
      sourceRefs: [],
    };

    const hydratedSingleItem: DebriefPreloadedItemDTO = {
      ...legacySingleItem,
      pickCount: null,
      selectedOptionIds: null,
      correctOptionIds: null,
      selectedDisplayLetters: ['A'],
      correctDisplayLetters: ['B'],
    };

    expect(formatPinnedDebriefItemBlock(hydratedSingleItem)).toBe(
      formatPinnedDebriefItemBlock(legacySingleItem)
    );
    expect(formatPinnedDebriefItemBlock(hydratedSingleItem)).toContain(
      'Learner pick: A | Correct answer: B'
    );

    const qosSingle = questionFromAttempt(hydratedSingleItem);
    expect(qosSingle.hasSeveralAnswers).toBe(false);
    expect(qosSingle.correctLetters).toEqual(['B']);
  });
});
