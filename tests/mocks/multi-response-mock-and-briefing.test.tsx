import path from 'node:path';
import type { Pool } from 'pg';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/mocks/demof-mock-1',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement('a', { href, ...rest }, children),
}));

import { TopicTestBriefingView } from '@/components/assessments/TopicTestBriefingView';
import { MockExamBriefingView } from '@/components/mocks/MockExamBriefingView';
import { MockExamRunner } from '@/components/mocks/MockExamRunner';
import {
  getAttemptBufferStorageKey,
  markAttemptFreshStart,
  readAttemptExpiredUnsavedAnswers,
  readAttemptOfflineBuffer,
  writeAttemptOfflineEntry,
} from '@/lib/assessments/offline-buffer';
import { computeResultsExpiredUnsavedDiff } from '@/lib/assessments/offline-save';
import { getAssessmentBriefing } from '@/lib/assessments/service';
import type {
  ActiveAttemptDetailDTO,
  AssessmentBriefingDTO,
  AttemptItemDTO,
  AttemptScenarioDTO,
  SaveResponseResultDTO,
} from '@/lib/assessments/types';
import { getExamContract } from '@/lib/content/exam-contracts';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import { createSampleFingerprint } from '@/lib/content/qa/fingerprints';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import { getMockExamBriefingForLearner } from '@/lib/mocks/service';
import type { MockExamBriefingDTO } from '@/lib/mocks/types';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  createInMemoryPineconeAdapter,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { seedFullMockExamCourseRelease } from './mock-fixture';

const EXPECTED_MULTI_RESPONSE_POLICY_SENTENCE =
  'Questions with several right answers need every right pick—there is no partial credit, and picking fewer than asked counts as unanswered.';

const DEMO_F_FIXTURE_DIR = path.resolve(process.cwd(), 'content/fixtures/demo-f');
const CCAR_RELEASE_ID = 'rel-226b1-ccar-f-v1';
const CCAR_NAMESPACE = 'ns-226b1-ccar-f-v1';
const DEMOF_RELEASE_ID = 'rel-226b1-demo-f-v1';
const DEMOF_NAMESPACE = 'ns-226b1-demo-f-v1';

const DEMOF_MOCK_ACTIVE_MULTI_ID = 'demof-mock-226b1-multi-active';
const DEMOF_MOCK_RETIRED_MULTI_ID = 'demof-mock-226b1-multi-retired';
const DEMOF_TT_RETIRED_MULTI_ID = 'demof-tt-226b1-multi-retired';

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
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
      id: 'chk_226b1_guide',
      docSlug: 'exam-guide/demo-f-v1.0',
      sectionKey: 'exam-guide/demo-f-v1.0#page-1-overview',
      headingPath: 'Demo Foundations Guide > Core Requests & Tool Loops',
      text: 'Claude Certified Demo – Foundations exam guide v1.0 covers Messages API system instructions, content blocks, tool schemas, structured tool errors, and stop_reason handling.',
      pdfPage: 1,
    },
    {
      id: 'chk_226b1_agent_loop',
      docSlug: 'agent-sdk/agent-loop',
      sectionKey: 'agent-sdk/agent-loop#turns-and-messages',
      headingPath: 'Agent SDK > Agent Loop > Turns and Messages',
      text: 'The agentic loop resends conversation messages each turn, executes requested tool calls in the harness, and returns matching tool_result blocks until stop_reason equals end_turn.',
    },
    {
      id: 'chk_226b1_overview',
      docSlug: 'agent-sdk/overview',
      sectionKey: 'agent-sdk/overview#core-concepts',
      headingPath: 'Agent SDK > Overview',
      text: 'The Claude Agent SDK automates the harness loop around Claude API tool use, message history accumulation, and safe round limits.',
    },
    {
      id: 'chk_226b1_effective_agents',
      docSlug: 'anthropic-research/building-effective-agents',
      sectionKey: 'anthropic-research/building-effective-agents#agents',
      headingPath: 'Building Effective Agents > Agents',
      text: 'Model-driven agents dynamically pick tools based on returned environment feedback rather than running rigid pre-fetched scripts.',
    },
    {
      id: 'chk_226b1_tool_errors',
      docSlug: 'platform/handle-tool-calls',
      sectionKey: 'platform/handle-tool-calls#handling-errors-with-iserror',
      headingPath: 'Tool Use > Handle Tool Calls > Errors',
      text: 'Return a matching tool_result block for every tool_use_id in the next user message, setting is_error: true when a tool execution or validation fails.',
    },
    {
      id: 'chk_226b1_stop_reasons',
      docSlug: 'platform/handling-stop-reasons',
      sectionKey: 'platform/handling-stop-reasons#quick-reference',
      headingPath: 'Messages API > Handling Stop Reasons > Quick Reference',
      text: 'Inspect response.stop_reason programmatically: tool_use requests tools, end_turn finishes normally, max_tokens means the reply was cut off.',
    },
    {
      id: 'chk_226b1_tool_use_1',
      docSlug: 'platform/how-tool-use-works',
      sectionKey: 'platform/how-tool-use-works#user-defined-tools-client-executed',
      headingPath: 'Tool Use > How Tool Use Works > Client-Executed Tools',
      text: 'User-defined tools execute inside your application harness, never on Anthropic servers; Claude emits structured tool_use requests and reads tool_result replies.',
    },
    {
      id: 'chk_226b1_tool_use_2',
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
      'mrq_226b1_fp_1',
      'Cedarbrook Municipal Library circulation kiosk checks patron card tiers before lending rare atlases.'
    ),
    createSampleFingerprint(
      'mrq_226b1_fp_2',
      'Maple Street branch hold shelves expire unclaimed book reservations after seven calendar days.'
    ),
    createSampleFingerprint(
      'mrq_226b1_fp_3',
      'Bookmobile crate manifests track interlibrary hardcover transfers between Riverview and Westside branches.'
    ),
  ];
}

async function insertSyntheticItem(params: {
  pool: Pool;
  releaseId: string;
  formId: string;
  itemId: string;
  itemKind: 'topic_test' | 'mock_exam';
  primaryTaskStatementId: string;
  pickCount: 2 | 3 | null;
  status: 'active' | 'retired';
  displayOrder: number;
  sourceDocSlug: string;
}): Promise<void> {
  const {
    pool,
    releaseId,
    formId,
    itemId,
    itemKind,
    primaryTaskStatementId,
    pickCount,
    status,
    displayOrder,
    sourceDocSlug,
  } = params;
  const sourceRefsJson = JSON.stringify([
    { ref_type: 'doc_slug', ref_value: sourceDocSlug, scope_constraint: 'standard' },
  ]);
  await pool.query(
    `INSERT INTO items (
       content_release_id, item_id, content_version, content_sha256, item_kind, slot_id,
       primary_task_statement_id, secondary_task_statement_ids, difficulty, pick_count,
       stem_markdown, source_refs_json, teaching_steps_json, status
     ) VALUES ($1, $2, 1, $3, $4, $5, $6, '{}'::text[], 'applied', $7, $8, $9::jsonb, '[]'::jsonb, $10)`,
    [
      releaseId,
      itemId,
      `sha_${itemId}`,
      itemKind,
      `slot_${itemId}`,
      primaryTaskStatementId,
      pickCount,
      `Stem for ${itemId}.`,
      sourceRefsJson,
      status,
    ]
  );
  await pool.query(
    `INSERT INTO form_items (
       content_release_id, form_id, scenario_id, item_id, display_order
     ) VALUES ($1, $2, NULL, $3, $4)`,
    [releaseId, formId, itemId, displayOrder]
  );
  const optIds = ['a', 'b', 'c', 'd'].map((l) => `opt_${itemId}_${l}`);
  for (let i = 0; i < optIds.length; i += 1) {
    await pool.query(
      `INSERT INTO item_options (
         content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
       ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [releaseId, itemId, optIds[i], `Option ${i + 1}`, null, i + 1]
    );
  }
  const correctIds =
    pickCount === 2 ? [optIds[0], optIds[2]] : pickCount === 3 ? [optIds[0], optIds[1], optIds[3]] : null;
  await pool.query(
    `INSERT INTO item_keys (
       content_release_id, item_id, correct_option_id, correct_option_ids,
       per_option_rationales_json, explanation_summary, grading_source_refs_json
     ) VALUES ($1, $2, $3, $4::text[], $5::jsonb, $6, $7::jsonb)`,
    [
      releaseId,
      itemId,
      correctIds ? correctIds[0] : optIds[0],
      correctIds,
      JSON.stringify(
        Object.fromEntries(optIds.map((id, idx) => [id, `Rationale ${idx + 1}.`]))
      ),
      'Explanation summary.',
      sourceRefsJson,
    ]
  );
}

describe('Issue #226 Part B1 — Briefing policy sentence (real Postgres + SSR views)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  let learnerId: string;

  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    INTROSPECT_ENABLE_TEST_EXAMS: process.env.INTROSPECT_ENABLE_TEST_EXAMS,
  };

  beforeAll(async () => {
    process.env.INTROSPECT_ENABLE_TEST_EXAMS = 'true';

    db = await createIsolatedTestDatabase('s2_226b1_briefing');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;

    await closeDbPools();
    await runMigrations({ connectionString: db.connectionString });
    pool = await getDbPool();

    // 1. Seed CCAR-F release (allowsMultipleResponse === false)
    await seedFullMockExamCourseRelease({
      connectionString: db.connectionString,
      releaseId: CCAR_RELEASE_ID,
      namespace: CCAR_NAMESPACE,
      activate: true,
    });

    // 2. Publish and activate demo-f fixture release (allowsMultipleResponse === true)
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
      actor: '226b1-test',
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
      actor: '226b1-test',
      reason: 'activate demo-f for #226b1 briefing policy tests',
    });
    expect(act.ok).toBe(true);

    // 3. Seed synthetic demo-f Mock Exams & Topic Test covering active vs retired pick_count > 1
    const demoDocSlug =
      getExamContract('demo-f', '1.0').corpusManifest[0]?.docSlug ?? 'platform/how-tool-use-works';

    // 3a. Published demo-f Mock Exam with an active pick_count = 2 item and an active single-answer item
    await pool.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, stable_form_id, form_kind, form_role, topic_id,
         title, slug, description, time_limit_seconds, display_order
       ) VALUES ($1, $2, $2, 'mock_exam', 'mock', NULL, $3, $2, $4, 3600, 10)`,
      [
        DEMOF_RELEASE_ID,
        DEMOF_MOCK_ACTIVE_MULTI_ID,
        'Demo – Foundations Multi-Response Mock Exam',
        'Published mock exam containing an active multiple-response question.',
      ]
    );
    await insertSyntheticItem({
      pool,
      releaseId: DEMOF_RELEASE_ID,
      formId: DEMOF_MOCK_ACTIVE_MULTI_ID,
      itemId: 'demof-226b1-m-active-single',
      itemKind: 'mock_exam',
      primaryTaskStatementId: 'demof-ts-1',
      pickCount: null,
      status: 'active',
      displayOrder: 1,
      sourceDocSlug: demoDocSlug,
    });
    await insertSyntheticItem({
      pool,
      releaseId: DEMOF_RELEASE_ID,
      formId: DEMOF_MOCK_ACTIVE_MULTI_ID,
      itemId: 'demof-226b1-m-active-pick2',
      itemKind: 'mock_exam',
      primaryTaskStatementId: 'demof-ts-2',
      pickCount: 2,
      status: 'active',
      displayOrder: 2,
      sourceDocSlug: demoDocSlug,
    });

    // 3b. Published demo-f Mock Exam where the ONLY pick_count > 1 item is retired (inactive)
    await pool.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, stable_form_id, form_kind, form_role, topic_id,
         title, slug, description, time_limit_seconds, display_order
       ) VALUES ($1, $2, $2, 'mock_exam', 'mock', NULL, $3, $2, $4, 3600, 11)`,
      [
        DEMOF_RELEASE_ID,
        DEMOF_MOCK_RETIRED_MULTI_ID,
        'Demo – Foundations Retired-Multi Mock Exam',
        'Published mock exam whose only multiple-response item is retired.',
      ]
    );
    await insertSyntheticItem({
      pool,
      releaseId: DEMOF_RELEASE_ID,
      formId: DEMOF_MOCK_RETIRED_MULTI_ID,
      itemId: 'demof-226b1-m-retired-single',
      itemKind: 'mock_exam',
      primaryTaskStatementId: 'demof-ts-1',
      pickCount: null,
      status: 'active',
      displayOrder: 1,
      sourceDocSlug: demoDocSlug,
    });
    await insertSyntheticItem({
      pool,
      releaseId: DEMOF_RELEASE_ID,
      formId: DEMOF_MOCK_RETIRED_MULTI_ID,
      itemId: 'demof-226b1-m-retired-pick2',
      itemKind: 'mock_exam',
      primaryTaskStatementId: 'demof-ts-2',
      pickCount: 2,
      status: 'retired',
      displayOrder: 2,
      sourceDocSlug: demoDocSlug,
    });

    // 3c. demo-f Topic Test where the ONLY pick_count > 1 item is retired (inactive)
    const demoTopicRes = await pool.query<{ topic_id: string }>(
      `SELECT topic_id FROM topics WHERE content_release_id = $1 ORDER BY display_order ASC LIMIT 1`,
      [DEMOF_RELEASE_ID]
    );
    const demoTopicId = demoTopicRes.rows[0].topic_id;
    await pool.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, stable_form_id, form_kind, form_role, topic_id,
         title, slug, description, time_limit_seconds, display_order
       ) VALUES ($1, $2, $2, 'topic_test', 'end_of_topic', $3, $4, $2, $5, NULL, 99)`,
      [
        DEMOF_RELEASE_ID,
        DEMOF_TT_RETIRED_MULTI_ID,
        demoTopicId,
        'Demo – Retired Multi Topic Test',
        'Topic test whose only multiple-response item is retired.',
      ]
    );
    await insertSyntheticItem({
      pool,
      releaseId: DEMOF_RELEASE_ID,
      formId: DEMOF_TT_RETIRED_MULTI_ID,
      itemId: 'demof-226b1-tt-retired-single',
      itemKind: 'topic_test',
      primaryTaskStatementId: 'demof-ts-1',
      pickCount: null,
      status: 'active',
      displayOrder: 1,
      sourceDocSlug: demoDocSlug,
    });
    await insertSyntheticItem({
      pool,
      releaseId: DEMOF_RELEASE_ID,
      formId: DEMOF_TT_RETIRED_MULTI_ID,
      itemId: 'demof-226b1-tt-retired-pick2',
      itemKind: 'topic_test',
      primaryTaskStatementId: 'demof-ts-2',
      pickCount: 2,
      status: 'retired',
      displayOrder: 2,
      sourceDocSlug: demoDocSlug,
    });

    // 4. Inject an active pick_count = 2 item onto CCAR-F tt-2-1-end and mock-exam-2
    //    to prove that allowsMultipleResponse === false on the contract still blocks appending!
    await pool.query(
      `UPDATE items
          SET pick_count = 2
        WHERE content_release_id = $1
          AND item_id IN (
            SELECT fi.item_id
              FROM form_items fi
             WHERE fi.content_release_id = $1
               AND fi.form_id IN ('tt-2-1-end', 'mock-exam-2')
               AND fi.display_order = 1
          )`,
      [CCAR_RELEASE_ID]
    );

    clearImmutableReleaseCachesForTests(pool);

    const learner = await upsertLearnerByWorkOsUserId(
      'workos_226b1_briefing',
      'briefing-226b1@example.com'
    );
    learnerId = learner.id;
  }, 120_000);

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    if (prevEnv.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    if (prevEnv.DATABASE_URL_UNPOOLED === undefined) delete process.env.DATABASE_URL_UNPOOLED;
    else process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    if (prevEnv.INTROSPECT_ENABLE_TEST_EXAMS === undefined) {
      delete process.env.INTROSPECT_ENABLE_TEST_EXAMS;
    } else {
      process.env.INTROSPECT_ENABLE_TEST_EXAMS = prevEnv.INTROSPECT_ENABLE_TEST_EXAMS;
    }
    if (db) {
      await db.drop();
    }
  });

  it('keeps Architect Foundations single-answer Topic Test and Mock Exam briefing policy byte-for-byte unchanged, and blocks appending when contract disables multi-response', async () => {
    expect(getExamContract('ccar-f', '1.2').mockShape.allowsMultipleResponse).toBe(false);

    const ccarTt = await getAssessmentBriefing(learnerId, 'tt-1-1-end', {
      releaseId: CCAR_RELEASE_ID,
    });
    expect(ccarTt).not.toBeNull();
    expect(ccarTt!.unassistedPolicySummary).toBe(
      'This topic test has 6 multiple-choice questions with no time limit. The Tutor is off until you finish.'
    );

    const ccarMock = await getMockExamBriefingForLearner(pool, learnerId, 'mock-exam-1', {
      releaseId: CCAR_RELEASE_ID,
      examCode: 'ccar-f',
    });
    expect(ccarMock).not.toBeNull();
    expect(ccarMock!.unassistedPolicySummary).toBe(
      'This mock exam has 60 questions and a strict 120-minute timer with no pause. The Tutor is off until you finish, and answers stay hidden until you submit.'
    );

    // Even when DB items have pick_count = 2 on a CCAR-F form, contract allowsMultipleResponse === false suppresses the sentence.
    const ccarTtWithPick2 = await getAssessmentBriefing(learnerId, 'tt-2-1-end', {
      releaseId: CCAR_RELEASE_ID,
    });
    expect(ccarTtWithPick2).not.toBeNull();
    expect(ccarTtWithPick2!.unassistedPolicySummary).toBe(
      'This topic test has 6 multiple-choice questions with no time limit. The Tutor is off until you finish.'
    );
    expect(ccarTtWithPick2!.unassistedPolicySummary).not.toContain(
      EXPECTED_MULTI_RESPONSE_POLICY_SENTENCE
    );

    const ccarMockWithPick2 = await getMockExamBriefingForLearner(pool, learnerId, 'mock-exam-2', {
      releaseId: CCAR_RELEASE_ID,
      examCode: 'ccar-f',
    });
    expect(ccarMockWithPick2).not.toBeNull();
    expect(ccarMockWithPick2!.unassistedPolicySummary).toBe(
      'This mock exam has 60 questions and a strict 120-minute timer with no pause. The Tutor is off until you finish, and answers stay hidden until you submit.'
    );
    expect(ccarMockWithPick2!.unassistedPolicySummary).not.toContain(
      EXPECTED_MULTI_RESPONSE_POLICY_SENTENCE
    );
  });

  it('keeps demo-f single-answer forms (demof-tt-1, demof-mock-1) and retired-multi forms byte-for-byte unchanged', async () => {
    expect(getExamContract('demo-f', '1.0').mockShape.allowsMultipleResponse).toBe(true);

    const demofTtSingle = await getAssessmentBriefing(learnerId, 'demof-tt-1', {
      releaseId: DEMOF_RELEASE_ID,
    });
    expect(demofTtSingle).not.toBeNull();
    expect(demofTtSingle!.unassistedPolicySummary).toBe(
      `This topic test has ${demofTtSingle!.questionCount} multiple-choice ${demofTtSingle!.questionCount === 1 ? 'question' : 'questions'} with no time limit. The Tutor is off until you finish.`
    );
    expect(demofTtSingle!.unassistedPolicySummary).not.toContain(
      EXPECTED_MULTI_RESPONSE_POLICY_SENTENCE
    );

    const demofMockSingle = await getMockExamBriefingForLearner(pool, learnerId, 'demof-mock-1', {
      releaseId: DEMOF_RELEASE_ID,
      examCode: 'demo-f',
    });
    expect(demofMockSingle).not.toBeNull();
    expect(demofMockSingle!.unassistedPolicySummary).toBe(
      `This mock exam has ${demofMockSingle!.questionCount} questions and a strict ${demofMockSingle!.timeLimitMinutes}-minute timer with no pause. The Tutor is off until you finish, and answers stay hidden until you submit.`
    );
    expect(demofMockSingle!.unassistedPolicySummary).not.toContain(
      EXPECTED_MULTI_RESPONSE_POLICY_SENTENCE
    );

    // Retired pick_count > 1 items must NOT trigger the policy sentence on either briefing.
    const demofTtRetired = await getAssessmentBriefing(learnerId, DEMOF_TT_RETIRED_MULTI_ID, {
      releaseId: DEMOF_RELEASE_ID,
    });
    expect(demofTtRetired).not.toBeNull();
    expect(demofTtRetired!.questionCount).toBe(1);
    expect(demofTtRetired!.unassistedPolicySummary).toBe(
      'This topic test has 1 multiple-choice question with no time limit. The Tutor is off until you finish.'
    );

    const demofMockRetired = await getMockExamBriefingForLearner(
      pool,
      learnerId,
      DEMOF_MOCK_RETIRED_MULTI_ID,
      {
        releaseId: DEMOF_RELEASE_ID,
        examCode: 'demo-f',
      }
    );
    expect(demofMockRetired).not.toBeNull();
    expect(demofMockRetired!.questionCount).toBe(1);
    expect(demofMockRetired!.unassistedPolicySummary).toBe(
      'This mock exam has 1 questions and a strict 60-minute timer with no pause. The Tutor is off until you finish, and answers stay hidden until you submit.'
    );
  });

  it('appends the exact identical policy sentence to both Topic Test and Mock Exam briefings when contract allows multi-response and the form has an active pick_count > 1 item', async () => {
    const demofTtMulti = await getAssessmentBriefing(learnerId, 'demof-tt-multi', {
      releaseId: DEMOF_RELEASE_ID,
    });
    expect(demofTtMulti).not.toBeNull();
    const expectedTtBase = `This topic test has ${demofTtMulti!.questionCount} multiple-choice ${demofTtMulti!.questionCount === 1 ? 'question' : 'questions'} with no time limit. The Tutor is off until you finish.`;
    expect(demofTtMulti!.unassistedPolicySummary).toBe(
      `${expectedTtBase} ${EXPECTED_MULTI_RESPONSE_POLICY_SENTENCE}`
    );

    const demofMockMulti = await getMockExamBriefingForLearner(
      pool,
      learnerId,
      DEMOF_MOCK_ACTIVE_MULTI_ID,
      {
        releaseId: DEMOF_RELEASE_ID,
        examCode: 'demo-f',
      }
    );
    expect(demofMockMulti).not.toBeNull();
    const expectedMockBase =
      'This mock exam has 2 questions and a strict 60-minute timer with no pause. The Tutor is off until you finish, and answers stay hidden until you submit.';
    expect(demofMockMulti!.unassistedPolicySummary).toBe(
      `${expectedMockBase} ${EXPECTED_MULTI_RESPONSE_POLICY_SENTENCE}`
    );

    // Also verify the generic assessment briefing endpoint for a multi-response mock exam appends the exact same sentence.
    const demofMockViaAssessmentBriefing = await getAssessmentBriefing(
      learnerId,
      DEMOF_MOCK_ACTIVE_MULTI_ID,
      { releaseId: DEMOF_RELEASE_ID }
    );
    expect(demofMockViaAssessmentBriefing).not.toBeNull();
    expect(demofMockViaAssessmentBriefing!.unassistedPolicySummary).toBe(
      `This mock exam has 2 questions and a strict 60-minute timer with no pause. The Tutor is off until you finish. ${EXPECTED_MULTI_RESPONSE_POLICY_SENTENCE}`
    );

    // Verify both briefing view components render the exact appended policy summary in SSR output.
    const ttHtml = renderToStaticMarkup(
      React.createElement(TopicTestBriefingView, {
        topicId: demofTtMulti!.topicId ?? 'demof-topic-1',
        initialBriefing: demofTtMulti as AssessmentBriefingDTO,
        examCode: 'demo-f',
        showExamParam: true,
        openCourseCount: 2,
      })
    );
    expect(stripHtml(ttHtml)).toContain(demofTtMulti!.unassistedPolicySummary);

    const mockHtml = renderToStaticMarkup(
      React.createElement(MockExamBriefingView, {
        initialBriefing: demofMockMulti as MockExamBriefingDTO,
        examCode: 'demo-f',
        showExamParam: true,
        openCourseCount: 2,
      })
    );
    expect(stripHtml(mockHtml)).toContain(demofMockMulti!.unassistedPolicySummary);
  });
});

// ---------------------------------------------------------------------------
// Part 2 — MockExamRunner SSR & Interactive Multi-Response Tests
// ---------------------------------------------------------------------------

function makeFourOptions(prefix: string) {
  return [
    { optionId: `${prefix}_a`, displayLetter: 'A' as const, textMarkdown: 'Choice A', displayOrder: 0 },
    { optionId: `${prefix}_b`, displayLetter: 'B' as const, textMarkdown: 'Choice B', displayOrder: 1 },
    { optionId: `${prefix}_c`, displayLetter: 'C' as const, textMarkdown: 'Choice C', displayOrder: 2 },
    { optionId: `${prefix}_d`, displayLetter: 'D' as const, textMarkdown: 'Choice D', displayOrder: 3 },
  ];
}

function makeMockItem(
  itemPosition: number,
  pickCount: 2 | 3 | null,
  overrides?: {
    scenarioId?: string | null;
    response?: Partial<AttemptItemDTO['response']>;
  }
): AttemptItemDTO {
  const prefix = `q${itemPosition}`;
  return {
    itemPosition,
    itemId: `mock_item_${itemPosition}`,
    itemRevisionId: `rev_${itemPosition}`,
    slotId: `slot_${itemPosition}`,
    scenarioId: overrides?.scenarioId ?? null,
    pickCount,
    stemMarkdown: `Mock question ${itemPosition + 1} stem text.`,
    options: makeFourOptions(prefix),
    response: {
      selectedOptionId: null,
      selectedOptionIds: null,
      flagged: false,
      sequenceRev: 0,
      updatedAt: null,
      answerUpdatedAtMs: null,
      flagUpdatedAtMs: null,
      ...overrides?.response,
    },
  };
}

function makeMockAttempt(
  items: AttemptItemDTO[],
  options?: {
    attemptId?: string;
    learnerId?: string;
    scenarios?: AttemptScenarioDTO[];
  }
): ActiveAttemptDetailDTO {
  const attemptId = options?.attemptId ?? 'att_mock_mrq_1';
  const learnerId = options?.learnerId ?? 'lrn_mock_mrq_1';
  return {
    attemptId,
    learnerId,
    formId: 'demof-mock-mrq',
    formKind: 'mock_exam',
    title: 'Mock exam 1',
    description: 'Timed mock exam with multiple-response items.',
    pinnedContentReleaseId: 'rel_mock_mrq_1',
    topicId: null,
    returnUrl: '/mocks/demof-mock-mrq?exam=demo-f',
    resultsUrl: `/attempts/${attemptId}/results`,
    status: 'in_progress',
    startedAt: '2026-12-30T10:00:00.000Z',
    submittedAt: null,
    abandonedAt: null,
    expiresAt: '2026-12-30T12:00:00.000Z',
    serverNow: '2026-12-30T10:00:00.000Z',
    questionCount: items.length,
    answeredCount: 0,
    flaggedCount: 0,
    scenarios: options?.scenarios ?? [],
    items,
  };
}

interface HookEffectRecord {
  deps: readonly unknown[] | undefined;
  fn: () => void | (() => void);
  cleanup: (() => void) | void;
  layout: boolean;
}

function depsChanged(
  prev: readonly unknown[] | undefined,
  next: readonly unknown[] | undefined
): boolean {
  if (prev === undefined || next === undefined) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i += 1) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

function findElements(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<Record<string, unknown>>) => boolean,
  out: Array<React.ReactElement<Record<string, unknown>>> = []
): Array<React.ReactElement<Record<string, unknown>>> {
  if (
    node == null ||
    typeof node === 'boolean' ||
    typeof node === 'string' ||
    typeof node === 'number'
  ) {
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      findElements(child, predicate, out);
    }
    return out;
  }
  if (React.isValidElement(node)) {
    const el = node as React.ReactElement<Record<string, unknown>>;
    if (predicate(el)) {
      out.push(el);
    }
    if (
      typeof el.type === 'function' &&
      (el.type as { name?: string }).name === 'AttemptQuestionChoices'
    ) {
      const rendered = (el.type as (props: Record<string, unknown>) => React.ReactNode)(el.props);
      findElements(rendered, predicate, out);
    } else if (el.props && 'children' in el.props) {
      findElements(el.props.children as React.ReactNode, predicate, out);
    }
  }
  return out;
}

function extractTreeText(node: React.ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) {
    let acc = '';
    let prevWasElement = false;
    for (const child of node) {
      const text = extractTreeText(child);
      if (!text) continue;
      const isEl = React.isValidElement(child);
      if (acc.length > 0 && (isEl || prevWasElement)) {
        acc += ' ';
      }
      acc += text;
      prevWasElement = isEl;
    }
    return acc.replace(/\s+/g, ' ').trim();
  }
  if (React.isValidElement(node)) {
    const el = node as React.ReactElement<Record<string, unknown>>;
    if (
      typeof el.type === 'function' &&
      (el.type as { name?: string }).name === 'AttemptQuestionChoices'
    ) {
      return extractTreeText(
        (el.type as (props: Record<string, unknown>) => React.ReactNode)(el.props)
      );
    }
    if (el.props && 'children' in el.props) {
      return extractTreeText(el.props.children as React.ReactNode);
    }
  }
  return '';
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

async function mountInteractiveMockRunner(
  initialAttempt: ActiveAttemptDetailDTO,
  options?: {
    initialMode?: 'question' | 'review';
    onLine?: boolean;
    fetchMock?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    freshStart?: boolean;
  }
) {
  const stateSlots: unknown[] = [];
  const effectSlots: Array<HookEffectRecord | undefined> = [];
  let pendingEffects: Array<{
    index: number;
    fn: () => void | (() => void);
    deps: readonly unknown[] | undefined;
    layout: boolean;
  }> = [];
  let cursor = 0;
  let dirty = false;
  let mounted = true;

  const hooks = {
    useState<T>(initial: T | (() => T)): [T, React.Dispatch<React.SetStateAction<T>>] {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
      }
      const setState: React.Dispatch<React.SetStateAction<T>> = (update) => {
        const prev = stateSlots[idx] as T;
        const next = typeof update === 'function' ? (update as (p: T) => T)(prev) : update;
        if (!Object.is(prev, next)) {
          stateSlots[idx] = next;
          dirty = true;
        }
      };
      return [stateSlots[idx] as T, setState];
    },
    useId(): string {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = `:r${idx}:`;
      }
      return stateSlots[idx] as string;
    },
    useRef<T>(initial: T): React.MutableRefObject<T> {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = { current: initial };
      }
      return stateSlots[idx] as React.MutableRefObject<T>;
    },
    useMemo<T>(factory: () => T, deps?: readonly unknown[]): T {
      const idx = cursor++;
      const existing = stateSlots[idx] as
        | { value: T; deps: readonly unknown[] | undefined }
        | undefined;
      if (!existing || depsChanged(existing.deps, deps)) {
        const value = factory();
        stateSlots[idx] = { value, deps };
        return value;
      }
      return existing.value;
    },
    useCallback<T extends (...args: never[]) => unknown>(fn: T, deps?: readonly unknown[]): T {
      return hooks.useMemo(() => fn, deps);
    },
    useEffect(fn: () => void | (() => void), deps?: readonly unknown[]) {
      const idx = cursor++;
      pendingEffects.push({ index: idx, fn, deps, layout: false });
    },
    useLayoutEffect(fn: () => void | (() => void), deps?: readonly unknown[]) {
      const idx = cursor++;
      pendingEffects.push({ index: idx, fn, deps, layout: true });
    },
  };

  const store = new Map<string, string>();
  const sessionStore = new Map<string, string>();
  if (options?.initialMode === 'review') {
    store.set(
      `introspect:attempt-state:${initialAttempt.learnerId}:${initialAttempt.attemptId}`,
      JSON.stringify({
        currentPosition: 0,
        mode: 'review',
        expiresAtMs: Date.parse(initialAttempt.expiresAt!),
        serverOffsetMs: 0,
        updatedAt: '2026-12-30T10:01:00.000Z',
      })
    );
  }
  const makeStorage = (backing: Map<string, string>): Storage => ({
    get length() {
      return backing.size;
    },
    clear() {
      backing.clear();
    },
    getItem(key: string) {
      return backing.has(key) ? (backing.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(backing.keys())[index] ?? null;
    },
    removeItem(key: string) {
      backing.delete(key);
    },
    setItem(key: string, value: string) {
      backing.set(key, String(value));
    },
  });

  const localStorageMock = makeStorage(store);
  const sessionStorageMock = makeStorage(sessionStore);
  const windowListeners = new Map<string, Set<(ev: unknown) => void>>();

  const navigatorMock = { onLine: options?.onLine ?? false };
  const windowMock = {
    localStorage: localStorageMock,
    sessionStorage: sessionStorageMock,
    location: {
      hash: options?.initialMode === 'review' ? '#review' : '',
      pathname: `/attempts/${initialAttempt.attemptId}`,
      search: '',
    },
    history: {
      state:
        options?.initialMode === 'review'
          ? { introspectReview: initialAttempt.attemptId }
          : null,
      replaceState: vi.fn(),
      pushState: vi.fn(),
      back: vi.fn(),
    },
    scrollTo: vi.fn(),
    addEventListener: (type: string, cb: (ev: unknown) => void) => {
      const set = windowListeners.get(type) ?? new Set();
      set.add(cb);
      windowListeners.set(type, set);
    },
    removeEventListener: (type: string, cb: (ev: unknown) => void) => {
      windowListeners.get(type)?.delete(cb);
    },
    dispatchEvent: (type: string, ev: unknown = {}) => {
      const set = windowListeners.get(type);
      if (!set) return;
      for (const cb of Array.from(set)) {
        cb(ev);
      }
    },
  };

  vi.stubGlobal('window', windowMock);
  vi.stubGlobal('sessionStorage', sessionStorageMock);
  if (options?.freshStart !== false) {
    markAttemptFreshStart(initialAttempt.attemptId);
  }
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('navigator', navigatorMock);

  const defaultFetch = vi.fn(async () => new Response(JSON.stringify({ ok: false }), { status: 500 }));
  const fetchSpy = vi.fn(options?.fetchMock ?? defaultFetch);
  vi.stubGlobal('fetch', fetchSpy);

  vi.resetModules();
  vi.doMock('react', async () => {
    const actual = await vi.importActual<typeof import('react')>('react');
    return {
      ...actual,
      default: { ...actual, ...hooks },
      ...hooks,
    };
  });
  vi.doMock('next/navigation', () => ({
    usePathname: () => `/attempts/${initialAttempt.attemptId}`,
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  }));
  vi.doMock('next/link', () => ({
    default: ({
      href,
      children,
      ...rest
    }: {
      href: string;
      children?: React.ReactNode;
      [key: string]: unknown;
    }) => React.createElement('a', { href, ...rest }, children),
  }));

  const { MockExamRunner: BehavioralRunner } = await import('@/components/mocks/MockExamRunner');

  let currentTree: React.ReactElement | null = null;
  const runEffects = (layoutOnly: boolean) => {
    for (const pending of pendingEffects) {
      if (pending.layout !== layoutOnly) continue;
      const prev = effectSlots[pending.index];
      if (!prev || depsChanged(prev.deps, pending.deps)) {
        if (prev && typeof prev.cleanup === 'function') {
          prev.cleanup();
        }
        const cleanup = pending.fn();
        effectSlots[pending.index] = {
          deps: pending.deps,
          fn: pending.fn,
          cleanup,
          layout: pending.layout,
        };
      }
    }
  };
  const renderOnce = () => {
    cursor = 0;
    dirty = false;
    pendingEffects = [];
    currentTree = BehavioralRunner({ initialAttempt });
    runEffects(true);
    runEffects(false);
  };
  const flush = () => {
    for (let guard = 0; guard < 25 && dirty && mounted; guard += 1) {
      renderOnce();
    }
  };

  renderOnce();
  flush();

  return {
    tree: () => currentTree,
    flush,
    fetchSpy,
    localStorage: localStorageMock,
    navigatorMock,
    dispatchWindowEvent: (type: string, ev?: unknown) => {
      windowMock.dispatchEvent(type, ev);
      flush();
    },
    setOnline: (online: boolean) => {
      navigatorMock.onLine = online;
      windowMock.dispatchEvent(online ? 'online' : 'offline', {});
      flush();
    },
    cleanup: () => {
      mounted = false;
      for (const rec of effectSlots) {
        if (rec && typeof rec.cleanup === 'function') {
          rec.cleanup();
        }
      }
      vi.doUnmock('react');
      vi.doUnmock('next/navigation');
      vi.doUnmock('next/link');
      vi.resetModules();
      vi.unstubAllGlobals();
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('Issue #226 Part B1 — MockExamRunner multiple-response UI, cap, Review grid & sync', () => {
  it('keeps single-answer Mock Exam questions byte-for-byte unchanged (radios, legend, no instruction row, single-option PUT body, Review badge)', async () => {
    const items = [
      makeMockItem(0, null, {
        response: { selectedOptionId: 'q0_b', selectedOptionIds: null, sequenceRev: 1 },
      }),
      makeMockItem(1, null),
    ];
    const html = renderToStaticMarkup(
      React.createElement(MockExamRunner, { initialAttempt: makeMockAttempt(items) })
    );

    expect(html).toContain('Select one best answer for Question 1');
    expect((html.match(/type="radio"/g) ?? []).length).toBe(4);
    expect(html).not.toContain('type="checkbox"');
    expect(html).not.toContain('multi-response-instruction-row');
    expect(html).not.toContain('Choose 2 answers.');
    expect(html).toContain('1/2 answered');
    expect(html).toContain('Unanswered (1)');
    expect(html).toContain('aria-label="Question 1, answered"');

    // Interactive online single-answer click sends single-option wire body WITHOUT selectedOptionIds
    const sentBodies: Array<Record<string, unknown>> = [];
    const harness = await mountInteractiveMockRunner(
      makeMockAttempt([makeMockItem(0, null)]),
      {
        onLine: true,
        fetchMock: async (_url, init) => {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          sentBodies.push(parsed);
          const reply: SaveResponseResultDTO = {
            ok: true,
            stale: false,
            itemPosition: 0,
            selectedOptionId: String(parsed.selectedOptionId),
            selectedOptionIds: [String(parsed.selectedOptionId)],
            flagged: false,
            sequenceRev: Number(parsed.sequenceRev),
            savedAt: '2026-12-30T10:01:00.000Z',
            answerUpdatedAtMs: Number(parsed.answerUpdatedAtMs),
            flagUpdatedAtMs: null,
          };
          return new Response(JSON.stringify(reply), { status: 200 });
        },
      }
    );
    try {
      const radioC = findElements(
        harness.tree(),
        (el) => el.type === 'input' && el.props.type === 'radio' && el.props.value === 'q0_c'
      )[0];
      expect(radioC).toBeDefined();
      (radioC.props.onChange as () => void)();
      harness.flush();
      await flushMicrotasks();
      harness.flush();

      expect(sentBodies).toHaveLength(1);
      expect(sentBodies[0].selectedOptionId).toBe('q0_c');
      expect(Object.prototype.hasOwnProperty.call(sentBodies[0], 'selectedOptionIds')).toBe(false);
    } finally {
      harness.cleanup();
    }
  });

  it('renders pick-2 and pick-3 instruction row, counters, checkboxes, selection cap, and unanswered navigator aria-labels', () => {
    const pick2Partial = makeMockItem(0, 2, {
      response: {
        selectedOptionId: 'q0_b',
        selectedOptionIds: ['q0_b'],
        flagged: true,
        sequenceRev: 1,
        updatedAt: '2026-12-30T10:05:00.000Z',
        answerUpdatedAtMs: 5_000,
      },
    });
    const pick3Partial = makeMockItem(1, 3, {
      response: {
        selectedOptionId: 'q1_a',
        selectedOptionIds: ['q1_a', 'q1_c'],
        sequenceRev: 2,
        updatedAt: '2026-12-30T10:02:00.000Z',
        answerUpdatedAtMs: 2_000,
      },
    });
    const pick3Complete = makeMockItem(2, 3, {
      response: {
        selectedOptionId: 'q2_a',
        selectedOptionIds: ['q2_a', 'q2_c', 'q2_d'],
        sequenceRev: 3,
        updatedAt: '2026-12-30T10:01:00.000Z',
        answerUpdatedAtMs: 1_000,
      },
    });

    // Q1 (pick-2 partial, flagged) is rendered first
    const html1 = renderToStaticMarkup(
      React.createElement(MockExamRunner, {
        initialAttempt: makeMockAttempt([pick2Partial, pick3Partial, pick3Complete]),
      })
    );
    expect(html1).toContain('Choose 2 answers.');
    expect(html1).toContain('1 of 2 selected');
    expect(html1).toMatch(/data-testid="multi-response-selection-count"[^>]*text-ink-muted/);
    expect(html1).toContain('Select 2 answers for Question 1');
    expect((html1.match(/type="checkbox"/g) ?? []).length).toBe(4);
    expect(html1).not.toContain('type="radio"');
    // Only Q3 (3 of 3) counts as answered!
    expect(html1).toContain('1/3 answered');
    expect(html1).toContain('Unanswered (2)');
    expect(html1).toContain('aria-label="Question 1, unanswered (1 of 2 selected), flagged"');
    expect(html1).toContain('aria-label="Question 2, unanswered (2 of 3 selected)"');
    expect(html1).toContain('aria-label="Question 3, answered"');
    const boxes1 = html1.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(boxes1).toHaveLength(4);
    for (const b of boxes1) {
      expect(b).not.toContain('disabled');
    }

    // Render Q3 (pick-3 complete) as the active question (only item in attempt)
    const html3 = renderToStaticMarkup(
      React.createElement(MockExamRunner, {
        initialAttempt: makeMockAttempt([
          makeMockItem(0, 3, {
            response: {
              selectedOptionId: 'q0_a',
              selectedOptionIds: ['q0_a', 'q0_c', 'q0_d'],
              sequenceRev: 3,
            },
          }),
        ]),
      })
    );
    expect(html3).toContain('Choose 3 answers.');
    expect(html3).toContain('3 of 3 selected');
    expect(html3).toMatch(/data-testid="multi-response-selection-count"[^>]*text-ok/);
    expect(html3).toContain('Select 3 answers for Question 1');
    expect(html3).toContain('1/1 answered');
    const boxes3 = html3.match(/<input[^>]*type="checkbox"[^>]*>/g) ?? [];
    expect(boxes3).toHaveLength(4);
    expect(boxes3[0]).toContain('checked');
    expect(boxes3[0]).not.toContain('disabled');
    expect(boxes3[1]).not.toContain('checked');
    expect(boxes3[1]).toContain('disabled');
    expect(boxes3[2]).toContain('checked');
    expect(boxes3[2]).not.toContain('disabled');
    expect(boxes3[3]).toContain('checked');
    expect(boxes3[3]).not.toContain('disabled');
  });

  it('toggles pick-2 checkboxes online in A–D order, enforces selection cap, re-enables on untick, clears to null, and shares isQuestionAnswered across counts and Unanswered filter', async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const attempt = makeMockAttempt([makeMockItem(0, 2), makeMockItem(1, 2)]);

    const harness = await mountInteractiveMockRunner(attempt, {
      onLine: true,
      fetchMock: async (_url, init) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        sentBodies.push(parsed);
        const ids = (parsed.selectedOptionIds as string[] | null | undefined) ?? null;
        const reply: SaveResponseResultDTO = {
          ok: true,
          stale: false,
          itemPosition: 0,
          selectedOptionId: ids?.[0] ?? null,
          selectedOptionIds: ids,
          flagged: false,
          sequenceRev: Number(parsed.sequenceRev),
          savedAt: '2026-12-30T10:01:00.000Z',
          answerUpdatedAtMs: Number(parsed.answerUpdatedAtMs),
          flagUpdatedAtMs: null,
        };
        return new Response(JSON.stringify(reply), { status: 200 });
      },
    });

    const getCheckboxes = () =>
      findElements(
        harness.tree(),
        (el) => el.type === 'input' && el.props.type === 'checkbox'
      );
    const getCounter = () =>
      findElements(
        harness.tree(),
        (el) => el.props['data-testid'] === 'multi-response-selection-count'
      )[0];

    try {
      // 1. Tick D first -> partial draft (1 of 2), stays unanswered, sends ['q0_d'] immediately
      (getCheckboxes()[3].props.onChange as () => void)();
      harness.flush();
      await flushMicrotasks();
      harness.flush();

      expect(extractTreeText(getCounter())).toBe('1 of 2 selected');
      expect(String(getCounter().props.className)).toContain('text-ink-muted');
      expect(extractTreeText(harness.tree())).toContain('0/2 answered');
      expect(extractTreeText(harness.tree())).toContain('Unanswered (2)');
      expect(sentBodies[0]).toMatchObject({
        sequenceRev: 1,
        selectedOptionId: 'q0_d',
        selectedOptionIds: ['q0_d'],
      });
      // Navigator button announces partial count and stays unanswered
      const nav0Partial = findElements(
        harness.tree(),
        (el) => el.props['data-testid'] === 'nav-item-0'
      )[0];
      expect(nav0Partial.props['data-answered']).toBe('false');
      expect(nav0Partial.props['aria-label']).toBe('Question 1, unanswered (1 of 2 selected)');

      // Unanswered filter includes partial draft
      const unansweredFilterBtn = findElements(
        harness.tree(),
        (el) => el.props['data-testid'] === 'nav-filter-unanswered'
      )[0];
      (unansweredFilterBtn.props.onClick as () => void)();
      harness.flush();
      expect(
        findElements(
          harness.tree(),
          (el) =>
            typeof el.props['data-testid'] === 'string' &&
            el.props['data-testid'].startsWith('nav-item-')
        ).map((b) => b.props['data-testid'])
      ).toEqual(['nav-item-0', 'nav-item-1']);

      // 2. Tick B -> normalizes to A–D order ['q0_b', 'q0_d'], counts as answered, disables A & C
      (getCheckboxes()[1].props.onChange as () => void)();
      harness.flush();
      await flushMicrotasks();
      harness.flush();

      expect(extractTreeText(getCounter())).toBe('2 of 2 selected');
      expect(String(getCounter().props.className)).toContain('text-ok');
      expect(extractTreeText(harness.tree())).toContain('1/2 answered');
      expect(extractTreeText(harness.tree())).toContain('Unanswered (1)');
      expect(sentBodies[1]).toMatchObject({
        sequenceRev: 2,
        selectedOptionId: 'q0_b',
        selectedOptionIds: ['q0_b', 'q0_d'],
      });
      const atCapBoxes = getCheckboxes();
      expect(atCapBoxes[0].props.disabled).toBe(true);
      expect(atCapBoxes[2].props.disabled).toBe(true);
      expect(atCapBoxes[1].props.disabled).toBe(false);
      expect(atCapBoxes[3].props.disabled).toBe(false);
      // Unanswered filter now excludes Q1 and shows only Q2
      expect(
        findElements(
          harness.tree(),
          (el) =>
            typeof el.props['data-testid'] === 'string' &&
            el.props['data-testid'].startsWith('nav-item-')
        ).map((b) => b.props['data-testid'])
      ).toEqual(['nav-item-1']);

      // Attempting to tick A while at cap is ignored (no 3rd pick, no extra PUT)
      (atCapBoxes[0].props.onChange as () => void)();
      harness.flush();
      await flushMicrotasks();
      expect(sentBodies).toHaveLength(2);

      // 3. Untick D -> drops back to ['q0_b'], re-enables A & C, drops back to unanswered
      (getCheckboxes()[3].props.onChange as () => void)();
      harness.flush();
      await flushMicrotasks();
      harness.flush();

      expect(extractTreeText(getCounter())).toBe('1 of 2 selected');
      expect(extractTreeText(harness.tree())).toContain('0/2 answered');
      expect(sentBodies[2]).toMatchObject({
        sequenceRev: 3,
        selectedOptionId: 'q0_b',
        selectedOptionIds: ['q0_b'],
      });
      const afterUntickBoxes = getCheckboxes();
      expect(afterUntickBoxes[0].props.disabled).toBe(false);
      expect(afterUntickBoxes[2].props.disabled).toBe(false);

      // 4. Untick B (last remaining) -> stores null (never []), sends both null
      (getCheckboxes()[1].props.onChange as () => void)();
      harness.flush();
      await flushMicrotasks();
      harness.flush();

      expect(extractTreeText(getCounter())).toBe('0 of 2 selected');
      expect(sentBodies[3]).toMatchObject({
        sequenceRev: 4,
        selectedOptionId: null,
        selectedOptionIds: null,
      });
      const nav0Cleared = findElements(
        harness.tree(),
        (el) => el.props['data-testid'] === 'nav-item-0'
      )[0];
      expect(nav0Cleared.props['aria-label']).toBe('Question 1, unanswered');
    } finally {
      harness.cleanup();
    }
  });

  it('renders Mock Exam Review grid with dashed-warn partial tiles (no letter, no dot), compact multi-letter complete tiles, and accurate counts/Submit label', async () => {
    const attempt = makeMockAttempt([
      // Q1: pick-2 partial (1 of 2)
      makeMockItem(0, 2, {
        response: { selectedOptionId: 'q0_b', selectedOptionIds: ['q0_b'], sequenceRev: 1 },
      }),
      // Q2: pick-3 partial (2 of 3)
      makeMockItem(1, 3, {
        response: {
          selectedOptionId: 'q1_a',
          selectedOptionIds: ['q1_a', 'q1_d'],
          sequenceRev: 2,
        },
      }),
      // Q3: pick-2 complete (B, D)
      makeMockItem(2, 2, {
        response: {
          selectedOptionId: 'q2_b',
          selectedOptionIds: ['q2_d', 'q2_b'],
          sequenceRev: 2,
        },
      }),
      // Q4: pick-3 complete (A, C, D)
      makeMockItem(3, 3, {
        response: {
          selectedOptionId: 'q3_a',
          selectedOptionIds: ['q3_d', 'q3_a', 'q3_c'],
          sequenceRev: 3,
        },
      }),
      // Q5: pick-2 zero picked
      makeMockItem(4, 2),
      // Q6: single-answer answered (C)
      makeMockItem(5, null, {
        response: { selectedOptionId: 'q5_c', selectedOptionIds: null, sequenceRev: 1 },
      }),
    ]);

    const harness = await mountInteractiveMockRunner(attempt, { initialMode: 'review' });
    try {
      const reviewSection = findElements(
        harness.tree(),
        (el) => el.props['data-testid'] === 'review-before-submit'
      )[0];
      expect(reviewSection).toBeDefined();

      // Counts: only Q3, Q4, Q6 are answered (3 answered, 3 unanswered)
      expect(
        extractTreeText(
          findElements(reviewSection, (el) => el.props['data-testid'] === 'review-answered-count')[0]
        )
      ).toBe('3');
      expect(
        extractTreeText(
          findElements(reviewSection, (el) => el.props['data-testid'] === 'review-unanswered-count')[0]
        )
      ).toBe('3');
      expect(
        extractTreeText(
          findElements(reviewSection, (el) => el.props['data-testid'] === 'confirm-submit-button')[0]
        )
      ).toBe('Submit with 3 unanswered');

      // Q1 partial pick-2: warn-ring unanswered style, NO letter, NO dot
      const jump0 = findElements(reviewSection, (el) => el.props['data-testid'] === 'review-jump-0')[0];
      expect(String(jump0.props.className)).toContain('bg-raised');
      expect(String(jump0.props.className)).toContain('ring-warn');
      expect(jump0.props['aria-label']).toBe('Question 1, unanswered (1 of 2 selected)');
      expect(extractTreeText(jump0)).toBe('1');
      expect(
        findElements(jump0, (el) => String(el.props.className ?? '').includes('rounded-full'))
      ).toHaveLength(0);

      // Q2 partial pick-3: warn-ring unanswered style, NO letter, NO dot
      const jump1 = findElements(reviewSection, (el) => el.props['data-testid'] === 'review-jump-1')[0];
      expect(String(jump1.props.className)).toContain('bg-raised');
      expect(String(jump1.props.className)).toContain('ring-warn');
      expect(jump1.props['aria-label']).toBe('Question 2, unanswered (2 of 3 selected)');
      expect(extractTreeText(jump1)).toBe('2');
      expect(
        findElements(jump1, (el) => String(el.props.className ?? '').includes('rounded-full'))
      ).toHaveLength(0);

      // Q3 complete pick-2: answered style + compact letters "B, D" + prose aria-label "B and D"
      const jump2 = findElements(reviewSection, (el) => el.props['data-testid'] === 'review-jump-2')[0];
      expect(String(jump2.props.className)).toContain('bg-selection');
      expect(String(jump2.props.className)).toContain('text-accent');
      expect(String(jump2.props.className)).not.toContain('ring-warn');
      expect(jump2.props['aria-label']).toBe('Question 3, answered, selected B and D');
      expect(extractTreeText(jump2)).toBe('3 B, D');

      // Q4 complete pick-3: answered style + compact letters "A, C, D" + prose aria-label "A, C, and D"
      const jump3 = findElements(reviewSection, (el) => el.props['data-testid'] === 'review-jump-3')[0];
      expect(jump3.props['aria-label']).toBe('Question 4, answered, selected A, C, and D');
      expect(extractTreeText(jump3)).toBe('4 A, C, D');

      // Q5 zero-picked pick-2: default unanswered style (no warn ring)
      const jump4 = findElements(reviewSection, (el) => el.props['data-testid'] === 'review-jump-4')[0];
      expect(String(jump4.props.className)).toContain('bg-raised');
      expect(String(jump4.props.className)).not.toContain('ring-warn');
      expect(jump4.props['aria-label']).toBe('Question 5, unanswered');
      expect(extractTreeText(jump4)).toBe('5');

      // Q6 single-answer: unchanged badge and aria-label
      const jump5 = findElements(reviewSection, (el) => el.props['data-testid'] === 'review-jump-5')[0];
      expect(jump5.props['aria-label']).toBe('Question 6, answered, selected C');
      expect(extractTreeText(jump5)).toBe('6 C');
    } finally {
      harness.cleanup();
    }
  });

  it('applies shared isQuestionAnswered to scenario-grouped Mock Exams (answeredInGroup excludes partial picks)', () => {
    const scenarios: AttemptScenarioDTO[] = [
      {
        scenarioId: 'sc_1',
        displayOrder: 1,
        title: 'Scenario 1: Library Orchestrator',
        archetype: 'A1',
        bodyMarkdown: 'Scenario body.',
        artifacts: [],
      },
    ];
    const items = [
      makeMockItem(0, 2, {
        scenarioId: 'sc_1',
        response: { selectedOptionId: 'q0_a', selectedOptionIds: ['q0_a'], sequenceRev: 1 },
      }),
      makeMockItem(1, 2, {
        scenarioId: 'sc_1',
        response: {
          selectedOptionId: 'q1_a',
          selectedOptionIds: ['q1_a', 'q1_b'],
          sequenceRev: 2,
        },
      }),
    ];
    const html = renderToStaticMarkup(
      React.createElement(MockExamRunner, {
        initialAttempt: makeMockAttempt(items, { scenarios }),
      })
    );
    const text = stripHtml(html);
    expect(text).toContain('1/2 answered');
    expect(text).toContain('Unanswered (1)');
    expect(html).toContain('data-testid="nav-scenario-group-sc_1"');
    // Group header shows 1/2 (not 2/2)
    expect(text).toContain('1/2');
  });

  it('detects swapping 2nd option offline ([A, B] -> [A, C]) via sameAnswer, shows earlier-answer blocked-submit guard, and syncs on reconnect', async () => {
    const attempt = makeMockAttempt(
      [
        makeMockItem(0, 2, {
          response: {
            selectedOptionId: 'q0_a',
            selectedOptionIds: ['q0_a', 'q0_b'],
            sequenceRev: 2,
            answerUpdatedAtMs: 1_000,
          },
        }),
      ],
      { attemptId: 'att_offline_swap', learnerId: 'lrn_offline_swap' }
    );

    const putBodies: Array<Record<string, unknown>> = [];
    const harness = await mountInteractiveMockRunner(attempt, {
      onLine: false,
      fetchMock: async (url, init) => {
        const urlStr = String(url);
        if (init?.method === 'PUT') {
          const parsed = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
          putBodies.push(parsed);
          const ids = (parsed.selectedOptionIds as string[] | null) ?? null;
          const reply: SaveResponseResultDTO = {
            ok: true,
            stale: false,
            itemPosition: 0,
            selectedOptionId: ids?.[0] ?? null,
            selectedOptionIds: ids,
            flagged: false,
            sequenceRev: Number(parsed.sequenceRev),
            savedAt: '2026-12-30T10:02:00.000Z',
            answerUpdatedAtMs: Number(parsed.answerUpdatedAtMs),
            flagUpdatedAtMs: null,
          };
          return new Response(JSON.stringify(reply), { status: 200 });
        }
        // GET /api/attempts/:id on reconnect
        if (urlStr.includes('/api/attempts/')) {
          return new Response(
            JSON.stringify({
              ...attempt,
              items: [
                makeMockItem(0, 2, {
                  response: {
                    selectedOptionId: 'q0_a',
                    selectedOptionIds: ['q0_a', 'q0_c'],
                    sequenceRev: 4,
                    answerUpdatedAtMs: 2_000,
                  },
                }),
              ],
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ ok: false }), { status: 500 });
      },
    });

    const getCheckboxes = () =>
      findElements(
        harness.tree(),
        (el) => el.type === 'input' && el.props.type === 'checkbox'
      );

    try {
      // Offline: untick B, tick C -> local is [A, C] while server confirmed [A, B]
      (getCheckboxes()[1].props.onChange as () => void)();
      harness.flush();
      (getCheckboxes()[2].props.onChange as () => void)();
      harness.flush();

      // Must show offline waiting status (first option A matches, yet sameAnswer sees [A, C] != [A, B])
      expect(
        findElements(harness.tree(), (el) => el.props['data-testid'] === 'mock-offline-bar')
      ).toHaveLength(1);
      expect(putBodies).toHaveLength(0);

      // Open Review offline and attempt submit -> blocked-submit guard reports earlier answer on server
      const reviewBtn = findElements(
        harness.tree(),
        (el) => el.props['data-testid'] === 'review-submit-button'
      )[0];
      (reviewBtn.props.onClick as () => void)();
      harness.flush();

      const submitBtn = findElements(
        harness.tree(),
        (el) => el.props['data-testid'] === 'confirm-submit-button'
      )[0];
      // Stub fetch to fail while offline when forced flush runs
      harness.fetchSpy.mockImplementationOnce(async () => {
        throw new Error('offline');
      });
      (submitBtn.props.onClick as () => void)();
      await flushMicrotasks();
      harness.flush();

      const guard = findElements(
        harness.tree(),
        (el) => el.props['data-testid'] === 'pre-submit-flush-guard'
      )[0];
      expect(guard).toBeDefined();
      expect(extractTreeText(guard)).toContain('For question 1, your earlier answer counts.');

      // Reconnect -> retries PUT with full ['q0_a', 'q0_c'] and settles on Saved
      harness.setOnline(true);
      await flushMicrotasks();
      harness.flush();

      expect(putBodies).toHaveLength(1);
      expect(putBodies[0]).toMatchObject({
        selectedOptionId: 'q0_a',
        selectedOptionIds: ['q0_a', 'q0_c'],
      });
      expect(
        findElements(harness.tree(), (el) => el.props['data-testid'] === 'pre-submit-flush-guard')
      ).toHaveLength(0);
      expect(
        extractTreeText(
          findElements(harness.tree(), (el) => el.props['data-testid'] === 'save-status')[0]
        )
      ).toBe('Saved');
    } finally {
      harness.cleanup();
    }
  });

  it('keeps unticking all checkboxes offline ([A, C] -> null) unconfirmed across blocked-submit guard, time-up snapshot/banner, and reconnect retry', async () => {
    const attempt = makeMockAttempt(
      [
        makeMockItem(0, 2, {
          response: {
            selectedOptionId: 'q0_a',
            selectedOptionIds: ['q0_a', 'q0_c'],
            sequenceRev: 2,
            answerUpdatedAtMs: 1_000,
          },
        }),
      ],
      { attemptId: 'att_offline_clear', learnerId: 'lrn_offline_clear' }
    );

    // 1. Offline clear -> blocked-submit guard + reconnect retry sends both null
    const reconnectPutBodies: Array<Record<string, unknown>> = [];
    const harness1 = await mountInteractiveMockRunner(attempt, {
      onLine: false,
      fetchMock: async (_url, init) => {
        if (init?.method === 'PUT') {
          const parsed = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
          reconnectPutBodies.push(parsed);
          const reply: SaveResponseResultDTO = {
            ok: true,
            stale: false,
            itemPosition: 0,
            selectedOptionId: null,
            selectedOptionIds: null,
            flagged: false,
            sequenceRev: Number(parsed.sequenceRev),
            savedAt: '2026-12-30T10:03:00.000Z',
            answerUpdatedAtMs: Number(parsed.answerUpdatedAtMs),
            flagUpdatedAtMs: null,
          };
          return new Response(JSON.stringify(reply), { status: 200 });
        }
        return new Response(
          JSON.stringify({
            ...attempt,
            items: [
              makeMockItem(0, 2, {
                response: {
                  selectedOptionId: null,
                  selectedOptionIds: null,
                  sequenceRev: 4,
                  answerUpdatedAtMs: 2_000,
                },
              }),
            ],
          }),
          { status: 200 }
        );
      },
    });

    try {
      const getCheckboxes = () =>
        findElements(
          harness1.tree(),
          (el) => el.type === 'input' && el.props.type === 'checkbox'
        );

      // Untick A and C offline
      (getCheckboxes()[0].props.onChange as () => void)();
      harness1.flush();
      (getCheckboxes()[2].props.onChange as () => void)();
      harness1.flush();

      // Buffer stores selectedOptionId: null, selectedOptionIds: null, answerConfirmed: false
      const buf = readAttemptOfflineBuffer('lrn_offline_clear', 'att_offline_clear');
      expect(buf['0']).toMatchObject({
        selectedOptionId: null,
        selectedOptionIds: null,
        answerConfirmed: false,
        serverConfirmedOptionIds: ['q0_a', 'q0_c'],
      });

      // Open Review & try submit -> blocked-submit guard lists Q1 as earlier answer on server
      const reviewBtn = findElements(
        harness1.tree(),
        (el) => el.props['data-testid'] === 'review-submit-button'
      )[0];
      (reviewBtn.props.onClick as () => void)();
      harness1.flush();
      const submitBtn = findElements(
        harness1.tree(),
        (el) => el.props['data-testid'] === 'confirm-submit-button'
      )[0];
      harness1.fetchSpy.mockImplementationOnce(async () => {
        throw new Error('offline');
      });
      (submitBtn.props.onClick as () => void)();
      await flushMicrotasks();
      harness1.flush();

      const guard = findElements(
        harness1.tree(),
        (el) => el.props['data-testid'] === 'pre-submit-flush-guard'
      )[0];
      expect(guard).toBeDefined();
      expect(extractTreeText(guard)).toContain('For question 1, your earlier answer counts.');

      // Reconnect retries PUT with both null (never dropped as empty!)
      harness1.setOnline(true);
      await flushMicrotasks();
      harness1.flush();

      expect(reconnectPutBodies).toHaveLength(1);
      expect(reconnectPutBodies[0]).toMatchObject({
        selectedOptionId: null,
        selectedOptionIds: null,
      });
    } finally {
      harness1.cleanup();
    }

    // 2. Offline clear + time-up (409 attempt_expired on PUT when reconnecting) captures null snapshot & earlier-answer banner
    const expiredAttempt = makeMockAttempt(
      [
        makeMockItem(0, 2, {
          response: {
            selectedOptionId: 'q0_a',
            selectedOptionIds: ['q0_a', 'q0_c'],
            sequenceRev: 2,
            answerUpdatedAtMs: 1_000,
          },
        }),
        makeMockItem(1, 2, {
          response: {
            selectedOptionId: null,
            selectedOptionIds: null,
            sequenceRev: 0,
          },
        }),
      ],
      { attemptId: 'att_expired_clear', learnerId: 'lrn_expired_clear' }
    );

    const harness2 = await mountInteractiveMockRunner(expiredAttempt, {
      onLine: false,
      fetchMock: async (_url, init) => {
        if (init?.method === 'PUT') {
          return new Response(JSON.stringify({ error: 'attempt_expired' }), { status: 409 });
        }
        return new Response(JSON.stringify({ ...expiredAttempt, status: 'expired' }), {
          status: 200,
        });
      },
    });

    try {
      const getCheckboxes = () =>
        findElements(
          harness2.tree(),
          (el) => el.type === 'input' && el.props.type === 'checkbox'
        );

      // Q1: untick A and C offline (server had [A, C])
      (getCheckboxes()[0].props.onChange as () => void)();
      harness2.flush();
      (getCheckboxes()[2].props.onChange as () => void)();
      harness2.flush();

      // Navigate to Q2 and pick B offline (server was blank)
      const nav1 = findElements(
        harness2.tree(),
        (el) => el.props['data-testid'] === 'nav-item-1'
      )[0];
      (nav1.props.onClick as () => void)();
      harness2.flush();
      (getCheckboxes()[1].props.onChange as () => void)();
      harness2.flush();

      // Reconnect -> PUT receives 409 attempt_expired -> captures unsaved snapshot & shows time-up banner
      harness2.setOnline(true);
      await flushMicrotasks();
      harness2.flush();

      const snapshot = readAttemptExpiredUnsavedAnswers('lrn_expired_clear', 'att_expired_clear');
      expect(snapshot).toEqual([
        {
          itemPosition: 0,
          selectedOptionId: null,
          selectedOptionIds: null,
          answerUpdatedAtMs: expect.any(Number),
        },
        {
          itemPosition: 1,
          selectedOptionId: 'q1_b',
          selectedOptionIds: ['q1_b'],
          answerUpdatedAtMs: expect.any(Number),
        },
      ]);

      const banner = findElements(
        harness2.tree(),
        (el) => el.props['data-testid'] === 'mock-expiry-lock-banner'
      )[0];
      expect(banner).toBeDefined();
      expect(extractTreeText(banner)).toContain(
        "Time's up. Question 2 wasn't saved in time and counts as blank. For question 1, your earlier answer counts."
      );

      // Expired results diff against server items matches both Q1 earlier and Q2 blank
      const diff = computeResultsExpiredUnsavedDiff(snapshot, [
        { itemPosition: 0, selectedOptionId: 'q0_a', selectedOptionIds: ['q0_a', 'q0_c'] },
        { itemPosition: 1, selectedOptionId: null, selectedOptionIds: null },
      ]);
      expect(diff.earlierNumbers).toEqual([1]);
      expect(diff.blankNumbers).toEqual([2]);
    } finally {
      harness2.cleanup();
    }
  });

  it('clears pending state when toggling offline back to server-confirmed set, normalizes reordered server echoes, adopts cross-tab storage updates, and resumes on partial multi-response drafts', async () => {
    // 1. Offline toggle back to server-confirmed set clears pending immediately via sameAnswer
    const attemptBack = makeMockAttempt(
      [
        makeMockItem(0, 2, {
          response: {
            selectedOptionId: 'q0_a',
            selectedOptionIds: ['q0_a', 'q0_b'],
            sequenceRev: 2,
          },
        }),
      ],
      { attemptId: 'att_back', learnerId: 'lrn_back' }
    );
    const harnessBack = await mountInteractiveMockRunner(attemptBack, { onLine: false });
    try {
      const getCheckboxes = () =>
        findElements(
          harnessBack.tree(),
          (el) => el.type === 'input' && el.props.type === 'checkbox'
        );
      (getCheckboxes()[1].props.onChange as () => void)();
      harnessBack.flush();
      expect(
        findElements(harnessBack.tree(), (el) => el.props['data-testid'] === 'mock-offline-bar')
      ).toHaveLength(1);

      // Re-tick B -> matches server-confirmed [A, B] -> clears offline waiting bar immediately
      (getCheckboxes()[1].props.onChange as () => void)();
      harnessBack.flush();
      expect(
        findElements(harnessBack.tree(), (el) => el.props['data-testid'] === 'mock-offline-bar')
      ).toHaveLength(0);
    } finally {
      harnessBack.cleanup();
    }

    // 2. Server reordered echo ([C, A] for [A, C]) settles on Saved with normalized A–D order
    const attemptEcho = makeMockAttempt(
      [
        makeMockItem(0, 2, {
          response: {
            selectedOptionId: 'q0_a',
            selectedOptionIds: ['q0_a'],
            sequenceRev: 1,
            answerUpdatedAtMs: 1_000,
          },
        }),
      ],
      { attemptId: 'att_echo', learnerId: 'lrn_echo' }
    );
    const harnessEcho = await mountInteractiveMockRunner(attemptEcho, {
      onLine: true,
      fetchMock: async (_url, init) => {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        const reply: SaveResponseResultDTO = {
          ok: true,
          stale: false,
          itemPosition: 0,
          selectedOptionId: 'q0_c',
          selectedOptionIds: ['q0_c', 'q0_a'], // deliberately reversed server order
          flagged: false,
          sequenceRev: Number(parsed.sequenceRev),
          savedAt: '2026-12-30T10:04:00.000Z',
          answerUpdatedAtMs: Number(parsed.answerUpdatedAtMs),
          flagUpdatedAtMs: null,
        };
        return new Response(JSON.stringify(reply), { status: 200 });
      },
    });
    try {
      const boxes = findElements(
        harnessEcho.tree(),
        (el) => el.type === 'input' && el.props.type === 'checkbox'
      );
      (boxes[2].props.onChange as () => void)();
      harnessEcho.flush();
      await flushMicrotasks();
      harnessEcho.flush();

      expect(
        extractTreeText(
          findElements(harnessEcho.tree(), (el) => el.props['data-testid'] === 'save-status')[0]
        )
      ).toBe('Saved');
      expect(
        extractTreeText(
          findElements(
            harnessEcho.tree(),
            (el) => el.props['data-testid'] === 'multi-response-selection-count'
          )[0]
        )
      ).toBe('2 of 2 selected');
      const buf = readAttemptOfflineBuffer('lrn_echo', 'att_echo');
      expect(buf['0'].selectedOptionIds).toEqual(['q0_a', 'q0_c']);
      expect(buf['0'].answerConfirmed).toBe(true);
    } finally {
      harnessEcho.cleanup();
    }

    // 3. Cross-tab storage sync adopts Tab 2's confirmed [A, C] without sticking on Not saved yet
    const attemptTabs = makeMockAttempt(
      [
        makeMockItem(0, 2, {
          response: {
            selectedOptionId: 'q0_a',
            selectedOptionIds: ['q0_a'],
            sequenceRev: 1,
            answerUpdatedAtMs: 1_000,
          },
        }),
      ],
      { attemptId: 'att_tabs', learnerId: 'lrn_tabs' }
    );
    const harnessTabs = await mountInteractiveMockRunner(attemptTabs, { onLine: true });
    try {
      const storageKey = getAttemptBufferStorageKey('lrn_tabs', 'att_tabs');
      const updatedBuf = writeAttemptOfflineEntry('lrn_tabs', 'att_tabs', {
        itemPosition: 0,
        selectedOptionId: 'q0_a',
        selectedOptionIds: ['q0_a', 'q0_c'],
        flagged: false,
        sequenceRev: 2,
        updatedAt: '2026-12-30T10:05:00.000Z',
        confirmed: true,
        answerUpdatedAtMs: 2_000,
        flagUpdatedAtMs: null,
        answerConfirmed: true,
        flagConfirmed: true,
        serverConfirmedOptionId: 'q0_a',
        serverConfirmedOptionIds: ['q0_a', 'q0_c'],
      });
      harnessTabs.dispatchWindowEvent('storage', {
        key: storageKey,
        newValue: JSON.stringify(updatedBuf),
      });

      expect(
        extractTreeText(
          findElements(
            harnessTabs.tree(),
            (el) => el.props['data-testid'] === 'multi-response-selection-count'
          )[0]
        )
      ).toBe('2 of 2 selected');
      expect(extractTreeText(harnessTabs.tree())).toContain('1/1 answered');
      expect(
        extractTreeText(
          findElements(harnessTabs.tree(), (el) => el.props['data-testid'] === 'save-status')[0]
        )
      ).toBe('Saved');
    } finally {
      harnessTabs.cleanup();
    }

    // 4. Resume selection opens on Question 2 when Question 2 has the most recently touched partial multi-response draft
    const resumeAttempt = makeMockAttempt([
      makeMockItem(0, null, {
        response: {
          selectedOptionId: 'q0_a',
          selectedOptionIds: null,
          sequenceRev: 1,
          updatedAt: '2026-12-30T10:00:05.000Z',
          answerUpdatedAtMs: 1_000,
        },
      }),
      makeMockItem(1, 2, {
        response: {
          selectedOptionId: null,
          selectedOptionIds: ['q1_c'],
          sequenceRev: 1,
          updatedAt: '2026-12-30T10:00:10.000Z',
          answerUpdatedAtMs: 2_000,
        },
      }),
    ]);
    const resumeHtml = renderToStaticMarkup(
      React.createElement(MockExamRunner, { initialAttempt: resumeAttempt })
    );
    expect(stripHtml(resumeHtml)).toContain('Question 2 of 2');
    expect(resumeHtml).toContain('Choose 2 answers.');
    expect(resumeHtml).toContain('1 of 2 selected');
  });
});
