import path from 'node:path';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  GUEST_SESSION_COOKIE_NAME,
  createGuestLearnerWithIpLimit,
} from '@/lib/auth/guest';
import {
  clearImmutableReleaseCachesForTests,
  assertNoSecretFields,
} from '@/lib/content/projections';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import {
  admitTutorTurn,
  createOrGetPinnedLessonSession,
} from '@/lib/db/tutor-sessions';
import {
  upsertProductionSurface,
  listProductionSurfaces,
} from '@/lib/a2ui/surface-store';
import {
  compileConceptCheckSurface,
  compileSimulationLabSurface,
} from '@/lib/a2ui/server-compiler';
import {
  loadAttemptItemForDebrief,
  loadScenarioMissesForDebrief,
} from '@/lib/debrief/mock-tools';
import {
  DEBRIEF_SUMMARY_SURFACE_ID,
  type DebriefSummaryDTO,
} from '@/lib/debrief/types';
import { getCourseHomeRecallSummary } from '@/lib/recall/service';
import type {
  ActiveAttemptDetailDTO,
  AttemptResultsDTO,
} from '@/lib/assessments/types';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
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
import { GET as courseHomeGet } from '@/app/api/course/home/route';
import { GET as topicDetailGet } from '@/app/api/course/topics/[topicId]/route';
import { GET as mocksIndexGet } from '@/app/api/mocks/route';
import { GET as mockBriefingGet } from '@/app/api/mocks/[formId]/route';
import { GET as assessmentBriefingGet } from '@/app/api/assessments/[formId]/briefing/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { POST as attemptAbandonPost } from '@/app/api/attempts/[attemptId]/abandon/route';
import { GET as attemptResultsGet } from '@/app/api/attempts/[attemptId]/results/route';
import { GET as debriefGet, POST as debriefPost } from '@/app/api/debrief/route';
import { GET as debriefByIdGet } from '@/app/api/debrief/[sessionId]/route';
import { POST as fixRoundsPost } from '@/app/api/fix-rounds/route';
import { POST as fixRoundAdvancePost } from '@/app/api/fix-rounds/[roundId]/advance/route';
import { POST as fixRoundStopPost } from '@/app/api/fix-rounds/[roundId]/stop/route';
import {
  GET as recallSessionGet,
  POST as recallSessionPost,
} from '@/app/api/recall/session/route';
import { POST as recallSkipPost } from '@/app/api/recall/skip/route';
import {
  GET as lessonSessionGet,
  POST as lessonSessionPost,
} from '@/app/api/lesson/session/route';
import {
  GET as lessonProgressGet,
  POST as lessonProgressPost,
} from '@/app/api/lesson/progress/route';
import {
  GET as draftsGet,
  PUT as draftsPut,
  DELETE as draftsDelete,
} from '@/app/api/lesson/drafts/route';
import {
  GET as draftByIdGet,
  PATCH as draftByIdPatch,
  DELETE as draftByIdDelete,
} from '@/app/api/lesson/drafts/[draftId]/route';
import { PATCH as surfaceStatePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { POST as a2uiRpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { POST as tutorStopPost } from '@/app/api/tutor/stop/route';
import { GET as healthGet } from '@/app/api/health/route';
import { GET as gateStatusGet } from '@/app/api/assessments/gate-status/route';
import { GET as tutorUsageGet } from '@/app/api/tutor/usage/route';
import {
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3206';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

const CCARF_RELEASE = 'rel-vis-ccarf-v1';
const CCARF_NS = 'ns-vis-ccarf-v1';

const DEMOF_RELEASE_V1 = 'rel-vis-demof-v1';
const DEMOF_NS_V1 = 'ns-vis-demof-v1';
const DEMOF_RELEASE_V2 = 'rel-vis-demof-v2';
const DEMOF_NS_V2 = 'ns-vis-demof-v2';

const CCARF_SHARED_LESSON_ID = 'topic-1-3-lesson-3';
const DEMOF_OWN_LESSON_ID = 'demof-own-lesson-1';
const DEMOF_SHARED_LESSON_ID = 'demof-shared-lesson-1';
const DEMOF_TOPIC_ID = 'demof-topic-requests';
const DEMOF_TT_FORM_ID = 'demof-tt-1-1';
const DEMOF_MOCK_FORM_ID = 'demof-mock-1';
const DEMOF_SCENARIO_ID = 'demof-sc-1';
const DEMOF_TT_ITEM_1 = 'demof-item-tt-1';
const DEMOF_TT_ITEM_2 = 'demof-item-tt-2';
const DEMOF_MOCK_ITEM_1 = 'demof-item-mock-1';
const DEMOF_MOCK_ITEM_2 = 'demof-item-mock-2';

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function guestCookieHeader(rawToken: string): string {
  return `${GUEST_SESSION_COOKIE_NAME}=${rawToken}`;
}

function buildLessonBlueprint(lessonId: string, quizAssetId: string): Record<string, unknown> {
  return {
    lesson_id: lessonId,
    title: `Lesson ${lessonId}`,
    estimated_minutes: 8,
    summary: `Summary for ${lessonId}`,
    teaching_beats: [
      {
        beat_id: 'beat_1',
        title: `Step 1 for ${lessonId}`,
        target_concept: 'Core request structure',
        exam_traps: [],
        check_goal: 'Confirm understanding',
        asset_ids: [quizAssetId],
      },
      {
        beat_id: 'beat_2',
        title: `Step 2 for ${lessonId}`,
        target_concept: 'Retry handling',
        exam_traps: [],
        check_goal: 'Confirm understanding',
        asset_ids: [],
      },
    ],
    quiz_asset_ids: [quizAssetId],
    source_refs: [{ ref_type: 'doc_slug', ref_value: 'exam-guide/demo-f-v1.0' }],
  };
}

function makeTextSse(content: string): Response {
  const chunks = [
    {
      id: 'chatcmpl_vis_txt',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_vis_txt',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 },
    },
  ];
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function buildConceptCheckAsset(
  assetId: string,
  opts: { coversBeatId?: string; twinOfAssetId?: string; lessonId?: string } = {}
): Record<string, unknown> {
  return {
    asset_id: assetId,
    lesson_id: opts.lessonId ?? DEMOF_OWN_LESSON_ID,
    widget_kind: 'concept_check',
    title: `Quick Check ${assetId}`,
    task_statement_ids: ['demof-ts-1'],
    check_id: `chk_${assetId}`,
    check_kind: 'single_choice',
    prompt_markdown: `Choose the valid setting for ${assetId}.`,
    options: [
      { option_id: 'opt_m4x9v2k7', label: 'Set max_tokens explicitly' },
      { option_id: 'opt_p8d3q6n2', label: 'Omit required fields' },
      { option_id: 'opt_t5h1w7c9', label: 'Use an invalid role' },
      { option_id: 'opt_y2l6s4r8', label: 'Ignore stop_reason' },
    ],
    server_only: {
      correct_option_ids: ['opt_m4x9v2k7'],
      per_option_rationales: {
        opt_m4x9v2k7: 'Explicit max_tokens is required on every Messages request.',
        opt_p8d3q6n2: 'Omitting required fields fails request validation.',
        opt_t5h1w7c9: 'Only user and assistant roles are valid in messages.',
        opt_y2l6s4r8: 'stop_reason indicates why generation stopped.',
      },
      explanation_summary: 'Explicit max_tokens is required on every Messages request.',
      grading_source_refs: [
        { ref_type: 'doc_slug', ref_value: 'exam-guide/demo-f-v1.0', scope_constraint: 'standard' },
      ],
    },
    ...(opts.coversBeatId ? { covers_beat_id: opts.coversBeatId } : {}),
    ...(opts.twinOfAssetId ? { twin_of_asset_id: opts.twinOfAssetId } : {}),
    source_refs: [
      { ref_type: 'doc_slug', ref_value: 'exam-guide/demo-f-v1.0', scope_constraint: 'standard' },
    ],
  };
}

async function seedDemoFRelease(
  pool: Pool,
  params: {
    releaseId: string;
    namespace: string;
    versionLabel: string;
    item1ContentVersion: number;
    item1Stem: string;
    item1CorrectOptionId: 'opt_v1_a' | 'opt_v2_c';
  }
): Promise<void> {
  const { releaseId, namespace } = params;

  await pool.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, status, exam_id)
     VALUES ($1, $2, $3, '{}'::jsonb, 'published', 'demo-f')`,
    [releaseId, `sha_${releaseId}`, params.versionLabel]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
     VALUES ($1, $2, $3)`,
    [releaseId, namespace, params.versionLabel]
  );
  await pool.query(
    `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version, summary)
     VALUES ($1, 'demo-f-v1.0', 'Claude Certified Demo – Foundations', 'DEMO-F', '1.0', 'Demo test exam course.')`,
    [releaseId]
  );
  await pool.query(
    `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
     VALUES ($1, 'demof-d1', 'demo-f-v1.0', 'API Requests & Message Structure', 100, 1)`,
    [releaseId]
  );
  await pool.query(
    `INSERT INTO task_statements (content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order)
     VALUES ($1, 'demof-ts-1', 'demof-d1', 'Construct valid Messages API requests', 'Assemble valid requests.', '1.0', 1)`,
    [releaseId]
  );
  await pool.query(
    `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
     VALUES ($1, $2, 'demof-d1', 'Messages Request Structure', 'Build clean Messages requests.', 1)`,
    [releaseId, DEMOF_TOPIC_ID]
  );
  await pool.query(
    `INSERT INTO topic_task_statements (content_release_id, topic_id, task_statement_id, display_order)
     VALUES ($1, $2, 'demof-ts-1', 1)`,
    [releaseId, DEMOF_TOPIC_ID]
  );

  // Seed 3 lessons in demo-f:
  // 1) Own lesson ONLY in demo-f
  // 2) Shared lesson whose home exam is ccar-f (also in ccar-f release)
  // 3) Shared lesson whose home exam is demo-f (also inserted into ccar-f release below)
  const lessonsToInsert = [
    {
      lessonId: DEMOF_OWN_LESSON_ID,
      title: 'Demo-F Own Request Lesson',
      slug: 'demof-own-lesson-1',
      displayOrder: 1,
      quizId: 'demof_quiz_own_1',
      twinId: 'demof_twin_own_1',
    },
    {
      lessonId: CCARF_SHARED_LESSON_ID,
      title: 'Shared Hooks & Escalation Lesson',
      slug: 'shared-topic-1-3-lesson-3',
      displayOrder: 2,
      quizId: 'demof_quiz_shared_ccarf',
      twinId: null,
    },
    {
      lessonId: DEMOF_SHARED_LESSON_ID,
      title: 'Shared Demo-F Home Lesson',
      slug: 'demof-shared-lesson-1',
      displayOrder: 3,
      quizId: 'demof_quiz_shared_demof',
      twinId: null,
    },
  ];

  for (const l of lessonsToInsert) {
    await pool.query(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug,
         display_order, is_lab, blueprint_json, content_sha256
       )
       VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7::jsonb, $8)`,
      [
        releaseId,
        l.lessonId,
        DEMOF_TOPIC_ID,
        l.title,
        l.slug,
        l.displayOrder,
        JSON.stringify(buildLessonBlueprint(l.lessonId, l.quizId)),
        `sha_${releaseId}_${l.lessonId}`,
      ]
    );
    await pool.query(
      `INSERT INTO lesson_assets (
         content_release_id, asset_id, lesson_id, widget_kind, title,
         asset_json, content_sha256, display_order
       )
       VALUES ($1, $2, $3, 'concept_check', $4, $5::jsonb, $6, 1)`,
      [
        releaseId,
        l.quizId,
        l.lessonId,
        `Quiz ${l.quizId}`,
        JSON.stringify(
          buildConceptCheckAsset(l.quizId, { coversBeatId: 'beat_1', lessonId: l.lessonId })
        ),
        `sha_${releaseId}_${l.quizId}`,
      ]
    );
    if (l.twinId) {
      await pool.query(
        `INSERT INTO lesson_assets (
           content_release_id, asset_id, lesson_id, widget_kind, title,
           asset_json, content_sha256, display_order
         )
         VALUES ($1, $2, $3, 'concept_check', $4, $5::jsonb, $6, 2)`,
        [
          releaseId,
          l.twinId,
          l.lessonId,
          `Recall Twin ${l.twinId}`,
          JSON.stringify(
            buildConceptCheckAsset(l.twinId, {
              coversBeatId: 'beat_1',
              twinOfAssetId: l.quizId,
              lessonId: l.lessonId,
            })
          ),
          `sha_${releaseId}_${l.twinId}`,
        ]
      );
    }
  }

  // Topic Test form + 2 items:
  // - Item 1: stem/revision/correctOptionId differ between v1 and v2; linked to closed own Lesson
  // - Item 2: linked to BOTH closed own Lesson AND open Shared Lesson (topic-1-3-lesson-3)
  await pool.query(
    `INSERT INTO assessment_forms (
       content_release_id, form_id, form_kind, stable_form_id, topic_id,
       title, slug, time_limit_seconds, display_order, form_role, description
     )
     VALUES ($1, $2, 'topic_test', $2, $3, 'Demo-F Topic Test 1', 'demof-tt-1-1', NULL, 1, 'end_of_topic', 'Demo topic test')`,
    [releaseId, DEMOF_TT_FORM_ID, DEMOF_TOPIC_ID]
  );

  // Mock Exam form + 1 scenario + 2 items
  await pool.query(
    `INSERT INTO assessment_forms (
       content_release_id, form_id, form_kind, stable_form_id, topic_id,
       title, slug, time_limit_seconds, display_order, form_role, description
     )
     VALUES ($1, $2, 'mock_exam', $2, NULL, 'Demo-F Mock Exam 1', 'demof-mock-1', 7200, 2, 'mock', 'Demo mock exam')`,
    [releaseId, DEMOF_MOCK_FORM_ID]
  );
  await pool.query(
    `INSERT INTO scenarios (
       content_release_id, scenario_id, form_id, archetype, title,
       body_markdown, artifacts_json, display_order
     )
     VALUES ($1, $2, $3, 'A1', 'Demo Request Pipeline Scenario', 'Scenario context for demo mock exam.', '[]'::jsonb, 1)`,
    [releaseId, DEMOF_SCENARIO_ID, DEMOF_MOCK_FORM_ID]
  );

  const ttItems = [
    {
      itemId: DEMOF_TT_ITEM_1,
      slotId: 'demof-slot-tt-1',
      contentVersion: params.item1ContentVersion,
      stem: params.item1Stem,
      correctOptionId: params.item1CorrectOptionId,
      teachingSteps: [{ lesson_id: DEMOF_OWN_LESSON_ID, beat_id: 'beat_1' }],
      displayOrder: 0,
    },
    {
      itemId: DEMOF_TT_ITEM_2,
      slotId: 'demof-slot-tt-2',
      contentVersion: 1,
      stem: 'Which step applies to both shared and own lessons in Demo-F?',
      correctOptionId: 'opt_v1_b',
      teachingSteps: [
        { lesson_id: DEMOF_OWN_LESSON_ID, beat_id: 'beat_1' },
        { lesson_id: CCARF_SHARED_LESSON_ID, beat_id: 'beat_1' },
      ],
      displayOrder: 1,
    },
  ];

  for (const item of ttItems) {
    await pool.query(
      `INSERT INTO items (
         content_release_id, item_id, content_version, content_sha256,
         item_kind, slot_id, primary_task_statement_id, difficulty,
         stem_markdown, source_refs_json, teaching_steps_json, status
       )
       VALUES ($1, $2, $3, $4, 'topic_test', $5, 'demof-ts-1', 'applied', $6, $7::jsonb, $8::jsonb, 'active')`,
      [
        releaseId,
        item.itemId,
        item.contentVersion,
        `sha_${releaseId}_${item.itemId}_v${item.contentVersion}`,
        item.slotId,
        item.stem,
        JSON.stringify([{ ref_type: 'doc_slug', ref_value: 'exam-guide/demo-f-v1.0' }]),
        JSON.stringify(item.teachingSteps),
      ]
    );
    await pool.query(
      `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
       VALUES ($1, $2, NULL, $3, $4)`,
      [releaseId, DEMOF_TT_FORM_ID, item.itemId, item.displayOrder]
    );
    const opts = [
      { id: 'opt_v1_a', text: 'Option Alpha (V1 key)', order: 0 },
      { id: 'opt_v1_b', text: 'Option Beta', order: 1 },
      { id: 'opt_v2_c', text: 'Option Gamma (V2 key)', order: 2 },
      { id: 'opt_d', text: 'Option Delta', order: 3 },
    ];
    for (const opt of opts) {
      await pool.query(
        `INSERT INTO item_options (content_release_id, item_id, option_id, text_markdown, display_order)
         VALUES ($1, $2, $3, $4, $5)`,
        [releaseId, item.itemId, opt.id, opt.text, opt.order]
      );
    }
    await pool.query(
      `INSERT INTO item_keys (
         content_release_id, item_id, correct_option_id,
         per_option_rationales_json, explanation_summary, grading_source_refs_json
       )
       VALUES ($1, $2, $3, $4::jsonb, $5, $6::jsonb)`,
      [
        releaseId,
        item.itemId,
        item.correctOptionId,
        JSON.stringify({
          opt_v1_a: 'Alpha rationale',
          opt_v1_b: 'Beta rationale',
          opt_v2_c: 'Gamma rationale',
          opt_d: 'Delta rationale',
        }),
        `Key for ${item.itemId} in ${releaseId}`,
        JSON.stringify([{ ref_type: 'doc_slug', ref_value: 'exam-guide/demo-f-v1.0' }]),
      ]
    );
  }

  const mockItems = [
    {
      itemId: DEMOF_MOCK_ITEM_1,
      stem: 'Demo Mock Question 1 (own lesson step)',
      correctOptionId: 'opt_v1_a',
      teachingSteps: [{ lesson_id: DEMOF_OWN_LESSON_ID, beat_id: 'beat_1' }],
      displayOrder: 0,
    },
    {
      itemId: DEMOF_MOCK_ITEM_2,
      stem: 'Demo Mock Question 2 (shared + own lesson steps)',
      correctOptionId: 'opt_v1_b',
      teachingSteps: [
        { lesson_id: DEMOF_OWN_LESSON_ID, beat_id: 'beat_1' },
        { lesson_id: CCARF_SHARED_LESSON_ID, beat_id: 'beat_1' },
      ],
      displayOrder: 1,
    },
  ];

  for (const item of mockItems) {
    await pool.query(
      `INSERT INTO items (
         content_release_id, item_id, content_version, content_sha256,
         item_kind, slot_id, primary_task_statement_id, difficulty,
         stem_markdown, source_refs_json, teaching_steps_json, status
       )
       VALUES ($1, $2, 1, $3, 'mock_exam', NULL, 'demof-ts-1', 'applied', $4, $5::jsonb, $6::jsonb, 'active')`,
      [
        releaseId,
        item.itemId,
        `sha_${releaseId}_${item.itemId}`,
        item.stem,
        JSON.stringify([{ ref_type: 'doc_slug', ref_value: 'exam-guide/demo-f-v1.0' }]),
        JSON.stringify(item.teachingSteps),
      ]
    );
    await pool.query(
      `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
       VALUES ($1, $2, $3, $4, $5)`,
      [releaseId, DEMOF_MOCK_FORM_ID, DEMOF_SCENARIO_ID, item.itemId, item.displayOrder]
    );
    const opts = [
      { id: 'opt_v1_a', text: 'Mock Option A', order: 0 },
      { id: 'opt_v1_b', text: 'Mock Option B', order: 1 },
      { id: 'opt_v2_c', text: 'Mock Option C', order: 2 },
      { id: 'opt_d', text: 'Mock Option D', order: 3 },
    ];
    for (const opt of opts) {
      await pool.query(
        `INSERT INTO item_options (content_release_id, item_id, option_id, text_markdown, display_order)
         VALUES ($1, $2, $3, $4, $5)`,
        [releaseId, item.itemId, opt.id, opt.text, opt.order]
      );
    }
    await pool.query(
      `INSERT INTO item_keys (
         content_release_id, item_id, correct_option_id,
         per_option_rationales_json, explanation_summary, grading_source_refs_json
       )
       VALUES ($1, $2, $3, $4::jsonb, $5, $6::jsonb)`,
      [
        releaseId,
        item.itemId,
        item.correctOptionId,
        JSON.stringify({
          opt_v1_a: 'Mock A rationale',
          opt_v1_b: 'Mock B rationale',
          opt_v2_c: 'Mock C rationale',
          opt_d: 'Mock D rationale',
        }),
        `Mock key for ${item.itemId}`,
        JSON.stringify([{ ref_type: 'doc_slug', ref_value: 'exam-guide/demo-f-v1.0' }]),
      ]
    );
  }
}

async function setDemoFActiveState(
  pool: Pool,
  params: { releaseId: string; namespace: string; liveSince: Date | null }
): Promise<void> {
  await pool.query(
    `INSERT INTO active_release (
       singleton_id, content_release_id, pinecone_namespace, exam_id, live_since
     )
     VALUES (5, $1, $2, 'demo-f', $3)
     ON CONFLICT (singleton_id) DO UPDATE
       SET content_release_id = EXCLUDED.content_release_id,
           pinecone_namespace = EXCLUDED.pinecone_namespace,
           exam_id = EXCLUDED.exam_id,
           live_since = EXCLUDED.live_since`,
    [params.releaseId, params.namespace, params.liveSince]
  );
  clearImmutableReleaseCachesForTests(pool);
}

describe('Ticket #206 — Server Exam Visibility Enforcement Across All APIs & Services (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;

  let ordinaryLearnerId: string;
  let ordinaryToken: string;
  let previewLearnerId: string;
  let previewToken: string;
  let otherLearnerId: string;
  let otherToken: string;
  let guestRawCookie: string;
  let guestLearnerId: string;

  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t206_api_vis');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: CCARF_RELEASE,
      namespace: CCARF_NS,
      actor: 't206-api-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: CCARF_RELEASE,
      namespace: CCARF_NS,
      actor: 't206-api-test',
      databaseUrl: db.connectionString,
    });

    pool = await getDbPool();

    // Add the demo-f-home Shared Lesson (`demof-shared-lesson-1`) into ccar-f's active release too
    await pool.query(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug,
         display_order, is_lab, blueprint_json, content_sha256
       )
       VALUES ($1, $2, 'topic-1-3', 'Shared Demo-F Home Lesson (in CCAR-F)', 'shared-demof-lesson-1', 99, FALSE, $3::jsonb, $4)`,
      [
        CCARF_RELEASE,
        DEMOF_SHARED_LESSON_ID,
        JSON.stringify(buildLessonBlueprint(DEMOF_SHARED_LESSON_ID, 'ccarf_quiz_shared_demof')),
        `sha_${CCARF_RELEASE}_${DEMOF_SHARED_LESSON_ID}`,
      ]
    );
    await pool.query(
      `INSERT INTO lesson_assets (
         content_release_id, asset_id, lesson_id, widget_kind, title,
         asset_json, content_sha256, display_order
       )
       VALUES ($1, 'ccarf_quiz_shared_demof', $2, 'concept_check', 'Shared Quiz', $3::jsonb, 'sha_ccarf_shared_quiz', 1)`,
      [
        CCARF_RELEASE,
        DEMOF_SHARED_LESSON_ID,
        JSON.stringify(
          buildConceptCheckAsset('ccarf_quiz_shared_demof', {
            coversBeatId: 'beat_1',
            lessonId: DEMOF_SHARED_LESSON_ID,
          })
        ),
      ]
    );

    // Seed demo-f V1 (active, initially hidden) and demo-f V2 (staged for mid-test cutover)
    await seedDemoFRelease(pool, {
      releaseId: DEMOF_RELEASE_V1,
      namespace: DEMOF_NS_V1,
      versionLabel: 'demo-v1',
      item1ContentVersion: 1,
      item1Stem: 'V1 PINNED STEM: Which field is required in Demo-F V1?',
      item1CorrectOptionId: 'opt_v1_a',
    });
    await seedDemoFRelease(pool, {
      releaseId: DEMOF_RELEASE_V2,
      namespace: DEMOF_NS_V2,
      versionLabel: 'demo-v2',
      item1ContentVersion: 2,
      item1Stem: 'V2 UPDATED STEM: Which field changed in Demo-F V2?',
      item1CorrectOptionId: 'opt_v2_c',
    });
    await setDemoFActiveState(pool, {
      releaseId: DEMOF_RELEASE_V1,
      namespace: DEMOF_NS_V1,
      liveSince: null, // initially hidden!
    });

    // Provision ordinary, preview, other, and guest learners
    const ordinary = await upsertLearnerByWorkOsUserId('wos_206_ordinary', 'ordinary206@example.com');
    ordinaryLearnerId = ordinary.id;
    // Set chosen_exam_id = 'demo-f' to prove APIs NEVER default to chosen_exam_id in #206!
    await pool.query(
      `UPDATE learners SET chosen_exam_id = 'demo-f' WHERE id = $1`,
      [ordinaryLearnerId]
    );
    ordinaryToken = mintTestSessionToken({
      workosUserId: ordinary.workosUserId,
      email: ordinary.email,
    });

    const preview = await upsertLearnerByWorkOsUserId('wos_206_preview', 'preview206@example.com');
    previewLearnerId = preview.id;
    await pool.query(
      `UPDATE learners SET can_open_hidden_courses = TRUE, chosen_exam_id = 'demo-f' WHERE id = $1`,
      [previewLearnerId]
    );
    previewToken = mintTestSessionToken({
      workosUserId: preview.workosUserId,
      email: preview.email,
    });

    const other = await upsertLearnerByWorkOsUserId('wos_206_other', 'other206@example.com');
    otherLearnerId = other.id;
    otherToken = mintTestSessionToken({
      workosUserId: other.workosUserId,
      email: other.email,
    });

    const guestCreated = await createGuestLearnerWithIpLimit({
      request: new Request(APP_ORIGIN, {
        headers: { 'x-forwarded-for': '127.0.0.206' },
      }),
      pool,
    });
    expect(guestCreated.ok).toBe(true);
    if (!guestCreated.ok) throw new Error('guest creation failed');
    guestRawCookie = guestCreated.token;
    guestLearnerId = guestCreated.learner.learnerId;
    // Even if DB flag were flipped on a guest row, guest must NEVER get hidden-course access!
    await pool.query(
      `UPDATE learners SET can_open_hidden_courses = TRUE, chosen_exam_id = 'demo-f' WHERE id = $1`,
      [guestLearnerId]
    );
  });

  afterEach(async () => {
    resetAllTestAdapters();
    // Always restore demo-f to hidden V1 after each test
    await setDemoFActiveState(pool, {
      releaseId: DEMOF_RELEASE_V1,
      namespace: DEMOF_NS_V1,
      liveSince: null,
    });
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  it('enforces identical closed/unknown 404s, strict ccar-f default (never chosen_exam_id), and preview access on Course, Topic, Mock, and Briefing APIs', async () => {
    // 1. GET /api/course/home: omitted exam defaults to ccar-f even though chosen_exam_id = 'demo-f'
    const homeDefault = await courseHomeGet(
      new Request(`${APP_ORIGIN}/api/course/home`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    expect(homeDefault.status).toBe(200);
    const homeDefaultBody = (await homeDefault.json()) as { contentReleaseId: string };
    expect(homeDefaultBody.contentReleaseId).toBe(CCARF_RELEASE);

    // Closed vs unknown ?exam= produce identical 404 status and JSON shape
    const homeClosed = await courseHomeGet(
      new Request(`${APP_ORIGIN}/api/course/home?exam=demo-f`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    const homeUnknown = await courseHomeGet(
      new Request(`${APP_ORIGIN}/api/course/home?exam=not-a-real-exam`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    expect(homeClosed.status).toBe(404);
    expect(homeUnknown.status).toBe(404);
    expect(await homeClosed.json()).toEqual(await homeUnknown.json());

    // Preview learner (non-guest can_open_hidden_courses = true) sees hidden demo-f
    const homePreview = await courseHomeGet(
      new Request(`${APP_ORIGIN}/api/course/home?exam=demo-f`, {
        headers: { Cookie: cookieHeader(previewToken) },
      })
    );
    expect(homePreview.status).toBe(200);
    expect(((await homePreview.json()) as { contentReleaseId: string }).contentReleaseId).toBe(
      DEMOF_RELEASE_V1
    );

    // Even for preview learner with chosen_exam_id = 'demo-f', omitted ?exam= STILL defaults to ccar-f!
    const homePreviewDefault = await courseHomeGet(
      new Request(`${APP_ORIGIN}/api/course/home`, {
        headers: { Cookie: cookieHeader(previewToken) },
      })
    );
    expect(homePreviewDefault.status).toBe(200);
    expect(
      ((await homePreviewDefault.json()) as { contentReleaseId: string }).contentReleaseId
    ).toBe(CCARF_RELEASE);

    // 2. GET /api/course/topics/[topicId]
    const topicClosed = await topicDetailGet(
      new Request(`${APP_ORIGIN}/api/course/topics/${DEMOF_TOPIC_ID}`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      }),
      { params: Promise.resolve({ topicId: DEMOF_TOPIC_ID }) }
    );
    const topicUnknown = await topicDetailGet(
      new Request(`${APP_ORIGIN}/api/course/topics/ccdvf-topic-nope`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      }),
      { params: Promise.resolve({ topicId: 'ccdvf-topic-nope' }) }
    );
    expect(topicClosed.status).toBe(404);
    expect(topicUnknown.status).toBe(404);
    expect(await topicClosed.json()).toEqual(await topicUnknown.json());

    const topicPreview = await topicDetailGet(
      new Request(`${APP_ORIGIN}/api/course/topics/${DEMOF_TOPIC_ID}`, {
        headers: { Cookie: cookieHeader(previewToken) },
      }),
      { params: Promise.resolve({ topicId: DEMOF_TOPIC_ID }) }
    );
    expect(topicPreview.status).toBe(200);

    // 3. GET /api/mocks & GET /api/mocks/[formId]
    const mocksDefault = await mocksIndexGet(
      new Request(`${APP_ORIGIN}/api/mocks`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    expect(mocksDefault.status).toBe(200);
    const mocksDefaultBody = (await mocksDefault.json()) as { contentReleaseId: string };
    expect(mocksDefaultBody.contentReleaseId).toBe(CCARF_RELEASE);

    const mocksClosed = await mocksIndexGet(
      new Request(`${APP_ORIGIN}/api/mocks?exam=demo-f`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    const mocksUnknown = await mocksIndexGet(
      new Request(`${APP_ORIGIN}/api/mocks?exam=invalid-exam`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    expect(mocksClosed.status).toBe(404);
    expect(mocksUnknown.status).toBe(404);
    expect(await mocksClosed.json()).toEqual(await mocksUnknown.json());

    const mocksPreview = await mocksIndexGet(
      new Request(`${APP_ORIGIN}/api/mocks?exam=demo-f`, {
        headers: { Cookie: cookieHeader(previewToken) },
      })
    );
    expect(mocksPreview.status).toBe(200);
    expect(((await mocksPreview.json()) as { contentReleaseId: string }).contentReleaseId).toBe(
      DEMOF_RELEASE_V1
    );

    const mockBriefClosed = await mockBriefingGet(
      new Request(`${APP_ORIGIN}/api/mocks/${DEMOF_MOCK_FORM_ID}`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      }),
      { params: Promise.resolve({ formId: DEMOF_MOCK_FORM_ID }) }
    );
    const mockBriefUnknown = await mockBriefingGet(
      new Request(`${APP_ORIGIN}/api/mocks/ccdvf-mock-99`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      }),
      { params: Promise.resolve({ formId: 'ccdvf-mock-99' }) }
    );
    expect(mockBriefClosed.status).toBe(404);
    expect(mockBriefUnknown.status).toBe(404);
    expect(await mockBriefClosed.json()).toEqual(await mockBriefUnknown.json());

    const mockBriefPreview = await mockBriefingGet(
      new Request(`${APP_ORIGIN}/api/mocks/${DEMOF_MOCK_FORM_ID}`, {
        headers: { Cookie: cookieHeader(previewToken) },
      }),
      { params: Promise.resolve({ formId: DEMOF_MOCK_FORM_ID }) }
    );
    expect(mockBriefPreview.status).toBe(200);

    // 4. GET /api/assessments/[formId]/briefing
    const assessClosed = await assessmentBriefingGet(
      new Request(`${APP_ORIGIN}/api/assessments/${DEMOF_TT_FORM_ID}/briefing`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      }),
      { params: Promise.resolve({ formId: DEMOF_TT_FORM_ID }) }
    );
    const assessUnknown = await assessmentBriefingGet(
      new Request(`${APP_ORIGIN}/api/assessments/ccdvf-tt-99/briefing`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      }),
      { params: Promise.resolve({ formId: 'ccdvf-tt-99' }) }
    );
    expect(assessClosed.status).toBe(404);
    expect(assessUnknown.status).toBe(404);
    expect(await assessClosed.json()).toEqual(await assessUnknown.json());

    const assessPreview = await assessmentBriefingGet(
      new Request(`${APP_ORIGIN}/api/assessments/${DEMOF_TT_FORM_ID}/briefing`, {
        headers: { Cookie: cookieHeader(previewToken) },
      }),
      { params: Promise.resolve({ formId: DEMOF_TT_FORM_ID }) }
    );
    expect(assessPreview.status).toBe(200);
  });

  it('POST /api/assessments/[formId]/start checks visibility & form existence BEFORE attempt_active / tutor_turn_active and performs zero mutations', async () => {
    // Create an active running Tutor turn for ordinaryLearner
    const { session: ccarfSession } = await createOrGetPinnedLessonSession({
      learnerId: ordinaryLearnerId,
      lessonId: CCARF_SHARED_LESSON_ID,
      pinnedContentReleaseId: CCARF_RELEASE,
      pinnedCorpusNamespace: CCARF_NS,
      totalBeats: 2,
    });
    const admitted = await admitTutorTurn({
      sessionId: ccarfSession.id,
      learnerId: ordinaryLearnerId,
      logicalTurnId: 'lt_vis_active_guard',
      resolvedNamespace: CCARF_NS,
    });
    expect(admitted.admitted).toBe(true);
    if (!admitted.admitted) throw new Error('expected admitted tutor turn');
    const turn = admitted.turn;
    const beforeGen = await dbQuery<{
      status: string;
      turn_generation: string;
    }>(
      `SELECT status, generation::text AS turn_generation
         FROM turns
        WHERE id = $1`,
      [turn.id]
    );

    // Closed demo-f form with stop_tutor_and_start MUST 404 (NOT 409 tutor_turn_active) and NOT stop Tutor!
    const startClosed = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/${DEMOF_TT_FORM_ID}/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'stop_tutor_and_start' }),
      }),
      { params: Promise.resolve({ formId: DEMOF_TT_FORM_ID }) }
    );
    // Unknown ccar-f form with stop_tutor_and_start MUST also 404 identically and NOT stop Tutor!
    const startUnknown = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-nonexistent-form/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'stop_tutor_and_start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-nonexistent-form' }) }
    );

    expect(startClosed.status).toBe(404);
    expect(startUnknown.status).toBe(404);
    expect(await startClosed.json()).toEqual(await startUnknown.json());

    // Verify running Tutor turn and generation are completely untouched (ZERO mutations!)
    const afterGen = await dbQuery<{
      status: string;
      turn_generation: string;
    }>(
      `SELECT status, generation::text AS turn_generation
         FROM turns
        WHERE id = $1`,
      [turn.id]
    );
    expect(afterGen.rows[0]).toEqual(beforeGen.rows[0]);

    // Clean up running turn, start a real ccar-f attempt so attempt_active exists, then verify
    // closed/unknown formIds STILL return 404 (BEFORE attempt_active 409!)
    await dbQuery(`UPDATE turns SET status = 'completed' WHERE id = $1`, [turn.id]);

    const realStart = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    expect([200, 201]).toContain(realStart.status);
    const { attemptId: ccarfAttemptId } = (await realStart.json()) as { attemptId: string };

    const startClosedWhileActive = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/${DEMOF_TT_FORM_ID}/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: DEMOF_TT_FORM_ID }) }
    );
    expect(startClosedWhileActive.status).toBe(404);

    // Abandon the ccar-f attempt so global lock is released for subsequent tests
    const abandonRes = await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${ccarfAttemptId}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId: ccarfAttemptId }) }
    );
    expect(abandonRes.status).toBe(200);
  });

  it('enforces Recall API visibility, same-day cross-exam/closed row null fallback (zero leakage/23505), body.exam mismatch 404, and recall skip', async () => {
    setServerClock(createFixedClock('2026-12-28T15:00:00.000Z'));

    // 1. Closed & unknown ?exam= on GET /api/recall/session -> identical 404, zero mutations
    const recallClosed = await recallSessionGet(
      new Request(`${APP_ORIGIN}/api/recall/session?exam=demo-f`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    const recallUnknown = await recallSessionGet(
      new Request(`${APP_ORIGIN}/api/recall/session?exam=bogus-exam`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    expect(recallClosed.status).toBe(404);
    expect(recallUnknown.status).toBe(404);
    expect(await recallClosed.json()).toEqual(await recallUnknown.json());

    // 2. POST /api/recall/skip: closed/unknown { exam } -> 404 zero mutations; empty body -> 200 ccar-f
    const skipClosed = await recallSkipPost(
      new Request(`${APP_ORIGIN}/api/recall/skip`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ exam: 'demo-f' }),
      })
    );
    const skipUnknown = await recallSkipPost(
      new Request(`${APP_ORIGIN}/api/recall/skip`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ exam: 'nope' }),
      })
    );
    expect(skipClosed.status).toBe(404);
    expect(skipUnknown.status).toBe(404);
    expect(await skipClosed.json()).toEqual(await skipUnknown.json());

    const settingsBefore = await dbQuery<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM recall_learner_settings WHERE learner_id = $1`,
      [ordinaryLearnerId]
    );
    expect(Number(settingsBefore.rows[0].count)).toBe(0);

    const skipEmptyBody = await recallSkipPost(
      new Request(`${APP_ORIGIN}/api/recall/skip`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
        },
      })
    );
    expect(skipEmptyBody.status).toBe(200);
    await dbQuery(`DELETE FROM recall_learner_settings WHERE learner_id = $1`, [
      ordinaryLearnerId,
    ]);

    // 3. Seed a due demo-f recall item while demo-f is OPEN, create today's recall session for demo-f,
    //    then HIDE demo-f and verify:
    //    - GET /api/recall/session (default ccar-f) returns 200 { ok: true, session: null } (NO leakage, NO 23505!)
    //    - getCourseHomeRecallSummary for ccar-f reports dueCount = 0, remainingCount = 0
    //    - POST /api/recall/session targeting the hidden demo-f session returns 404 with zero mutations
    //    - A2UI state/rpc & Tutor/stop on that hidden recall session ALL return 404 with zero mutations
    await setDemoFActiveState(pool, {
      releaseId: DEMOF_RELEASE_V1,
      namespace: DEMOF_NS_V1,
      liveSince: new Date('2026-12-20T00:00:00.000Z'),
    });

    await dbQuery(
      `INSERT INTO recall_items (
         id, learner_id, target_key, lesson_id, beat_id, preferred_quiz_asset_id,
         source_kind, stage, due_local_date, queued_at
       )
       VALUES ('ri_demof_vis_1', $1, $2, $3, 'beat_1', 'demof_quiz_own_1', 'missed', 'pending_first', '2026-12-28', NOW())`,
      [ordinaryLearnerId, `${DEMOF_OWN_LESSON_ID}::beat_1`, DEMOF_OWN_LESSON_ID]
    );

    const openRecallRes = await recallSessionGet(
      new Request(`${APP_ORIGIN}/api/recall/session?exam=demo-f`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    expect(openRecallRes.status).toBe(200);
    const openRecallBody = (await openRecallRes.json()) as {
      ok: boolean;
      session: {
        dailySessionId: string;
        sessionId: string;
        questions: Array<{ surfaceId: string }>;
      } | null;
    };
    expect(openRecallBody.ok).toBe(true);
    expect(openRecallBody.session).not.toBeNull();
    const demoDailySessionId = openRecallBody.session!.dailySessionId;
    const demoRecallTutorSessionId = openRecallBody.session!.sessionId;
    const demoRecallSurfaceId = openRecallBody.session!.questions[0].surfaceId;

    // Preview/open body.exam mismatch on POST /api/recall/session MUST 404 with zero mutations
    const mismatchNav = await recallSessionPost(
      new Request(`${APP_ORIGIN}/api/recall/session`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'go_to_question',
          sessionId: demoRecallTutorSessionId,
          questionIndex: 0,
          exam: 'ccar-f',
        }),
      })
    );
    expect(mismatchNav.status).toBe(404);

    // Now HIDE demo-f!
    await setDemoFActiveState(pool, {
      releaseId: DEMOF_RELEASE_V1,
      namespace: DEMOF_NS_V1,
      liveSince: null,
    });

    // GET /api/recall/session (default ccar-f) must return { ok: true, session: null } — no leakage, no 23505
    const afterHideDefaultRecall = await recallSessionGet(
      new Request(`${APP_ORIGIN}/api/recall/session`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    expect(afterHideDefaultRecall.status).toBe(200);
    expect(await afterHideDefaultRecall.json()).toEqual({ ok: true, session: null });

    // Course Home recall summary for ccar-f must report 0 due / 0 remaining
    const homeRecallSummary = await getCourseHomeRecallSummary({
      learnerId: ordinaryLearnerId,
      examId: 'ccar-f',
      contentReleaseId: CCARF_RELEASE,
      db: pool,
    });
    expect(homeRecallSummary.dueCount).toBe(0);
    expect(homeRecallSummary.remainingCount).toBe(0);

    // POST /api/recall/session without body.exam on hidden demo-f session -> 404, zero mutations
    const hiddenNav = await recallSessionPost(
      new Request(`${APP_ORIGIN}/api/recall/session`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'go_to_question',
          sessionId: demoRecallTutorSessionId,
          questionIndex: 0,
        }),
      })
    );
    expect(hiddenNav.status).toBe(404);

    // Session-based routes on hidden session_kind = 'recall' -> ALL 404 with ZERO mutations!
    const surfBefore = await listProductionSurfaces(demoRecallTutorSessionId);
    const revBefore = surfBefore.find((s) => s.surfaceId === demoRecallSurfaceId)!.revision;

    const recallPatch = await surfaceStatePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${demoRecallSurfaceId}/state`, {
        method: 'PATCH',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: demoRecallTutorSessionId,
          expectedRevision: revBefore,
          patch: { selectedOptionId: 'opt_m4x9v2k7' },
        }),
      }),
      { params: Promise.resolve({ surfaceId: demoRecallSurfaceId }) }
    );
    expect(recallPatch.status).toBe(404);

    const recallRpc = await a2uiRpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: demoRecallTutorSessionId,
          surfaceId: demoRecallSurfaceId,
          submissionId: 'sub_hidden_recall_blocked',
          fn: 'checkConceptAnswer',
          args: { selectedOptionIds: ['opt_m4x9v2k7'] },
        }),
      })
    );
    expect(recallRpc.status).toBe(404);

    const recallTutor = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: demoRecallTutorSessionId,
          logicalTurnId: 'lt_vis_hidden_recall_1',
          messages: [
            { id: 'm_rec_1', role: 'user', parts: [{ type: 'text', text: 'Hint please?' }] },
          ],
        }),
      })
    );
    expect(recallTutor.status).toBe(404);

    const recallStop = await tutorStopPost(
      new Request(`${APP_ORIGIN}/api/tutor/stop`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sessionId: demoRecallTutorSessionId }),
      })
    );
    expect(recallStop.status).toBe(404);

    // Confirm ZERO mutations occurred on surface, submissions, or recall_items
    const surfAfter = await listProductionSurfaces(demoRecallTutorSessionId);
    expect(surfAfter.find((s) => s.surfaceId === demoRecallSurfaceId)!.revision).toBe(revBefore);
    const recallSubCount = await dbQuery<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM submissions WHERE session_id = $1`,
      [demoRecallTutorSessionId]
    );
    expect(Number(recallSubCount.rows[0].count)).toBe(0);
    const recallItemStage = await dbQuery<{ stage: string }>(
      `SELECT stage FROM recall_items WHERE learner_id = $1 AND lesson_id = $2`,
      [ordinaryLearnerId, DEMOF_OWN_LESSON_ID]
    );
    expect(recallItemStage.rows[0].stage).toBe('pending_first');
  });

  it('enforces Shared Lesson open-Course fallback, hidden own-Lesson 404s, non-lesson progress 404, and learner_drafts prefix gating', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: CCARF_NS }));

    // 1. Shared Lesson (`demof-shared-lesson-1`, home = demo-f, ALSO held by open ccar-f):
    //    When demo-f is hidden, ?exam=demo-f and ?exam=unknown BOTH fall back cleanly to open ccar-f!
    const sharedClosedExam = await lessonSessionGet(
      new Request(
        `${APP_ORIGIN}/api/lesson/session?lessonId=${DEMOF_SHARED_LESSON_ID}&exam=demo-f`,
        { headers: { Cookie: cookieHeader(ordinaryToken) } }
      )
    );
    expect(sharedClosedExam.status).toBe(200);
    const sharedBody = (await sharedClosedExam.json()) as {
      sessionId: string;
      pinnedContentReleaseId: string;
    };
    expect(sharedBody.pinnedContentReleaseId).toBe(CCARF_RELEASE);

    const sharedUnknownExam = await lessonProgressGet(
      new Request(
        `${APP_ORIGIN}/api/lesson/progress?lessonId=${DEMOF_SHARED_LESSON_ID}&exam=unknown-exam`,
        { headers: { Cookie: cookieHeader(ordinaryToken) } }
      )
    );
    expect(sharedUnknownExam.status).toBe(200);

    const sharedProgressPost = await lessonProgressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: sharedBody.sessionId,
          action: 'go_to_beat',
          beatIndex: 1,
          exam: 'demo-f',
        }),
      })
    );
    expect(sharedProgressPost.status).toBe(200);

    // 2. Hidden own Lesson (`demof-own-lesson-1`, ONLY in demo-f):
    //    Open a session while demo-f is LIVE (with a SimulationLab surface), then HIDE demo-f
    await setDemoFActiveState(pool, {
      releaseId: DEMOF_RELEASE_V1,
      namespace: DEMOF_NS_V1,
      liveSince: new Date('2026-12-20T00:00:00.000Z'),
    });
    const ownSessOpen = await lessonSessionPost(
      new Request(`${APP_ORIGIN}/api/lesson/session`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ lessonId: DEMOF_OWN_LESSON_ID }),
      })
    );
    expect(ownSessOpen.status).toBe(200);
    const { sessionId: ownDemoSessionId } = (await ownSessOpen.json()) as { sessionId: string };

    const sim = compileSimulationLabSurface({
      surfaceId: 'sim_demof_own_1',
      useStagePrefix: true,
      archetype: 'hook_lifecycle',
    });
    await upsertProductionSurface({
      sessionId: ownDemoSessionId,
      surfaceId: sim.surfaceId,
      placement: 'stage',
      widgetKind: 'simulation_lab',
      title: sim.title,
      createSurfaceMessage: sim.createSurfaceMessage,
      state: sim.state,
    });

    // HIDE demo-f!
    await setDemoFActiveState(pool, {
      releaseId: DEMOF_RELEASE_V1,
      namespace: DEMOF_NS_V1,
      liveSince: null,
    });

    // GET/POST /api/lesson/session & GET/POST /api/lesson/progress on hidden own Lesson -> 404 zero mutations
    const ownSessGetHidden = await lessonSessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${DEMOF_OWN_LESSON_ID}`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    const ownSessUnknown = await lessonSessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=ccdvf-missing-lesson`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    expect(ownSessGetHidden.status).toBe(404);
    expect(ownSessUnknown.status).toBe(404);
    expect(await ownSessGetHidden.json()).toEqual(await ownSessUnknown.json());

    // Guest (even with flipped DB flag) is denied hidden own Lesson across lesson APIs
    const guestOwnLesson = await lessonSessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${DEMOF_OWN_LESSON_ID}`, {
        headers: { Cookie: guestCookieHeader(guestRawCookie) },
      })
    );
    expect([401, 404]).toContain(guestOwnLesson.status);
    const guestOwnProgress = await lessonProgressGet(
      new Request(`${APP_ORIGIN}/api/lesson/progress?lessonId=${DEMOF_OWN_LESSON_ID}`, {
        headers: { Cookie: guestCookieHeader(guestRawCookie) },
      })
    );
    expect([401, 404]).toContain(guestOwnProgress.status);

    // Preview account (non-guest) CAN open hidden own Lesson
    const previewOwnLesson = await lessonSessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${DEMOF_OWN_LESSON_ID}`, {
        headers: { Cookie: cookieHeader(previewToken) },
      })
    );
    expect(previewOwnLesson.status).toBe(200);

    const ownProgPostHidden = await lessonProgressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: ownDemoSessionId,
          action: 'advance_beat',
          beatIndex: 0,
        }),
      })
    );
    expect(ownProgPostHidden.status).toBe(404);

    // Session-based routes on hidden own Lesson -> ALL 404 with zero mutations!
    const ownPatch = await surfaceStatePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${sim.surfaceId}/state`, {
        method: 'PATCH',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: ownDemoSessionId,
          expectedRevision: 1,
          patch: { note: 'blocked' },
        }),
      }),
      { params: Promise.resolve({ surfaceId: sim.surfaceId }) }
    );
    expect(ownPatch.status).toBe(404);

    const ownRpc = await a2uiRpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: ownDemoSessionId,
          surfaceId: sim.surfaceId,
          submissionId: 'sub_hidden_own_lesson',
          fn: 'stepSimulation',
          args: { action: 'step' },
        }),
      })
    );
    expect(ownRpc.status).toBe(404);

    const ownTutor = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: ownDemoSessionId,
          logicalTurnId: 'lt_vis_hidden_own_1',
          messages: [
            {
              id: 'm_own_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Explain this hidden lesson' }],
            },
          ],
        }),
      })
    );
    expect(ownTutor.status).toBe(404);

    const ownStop = await tutorStopPost(
      new Request(`${APP_ORIGIN}/api/tutor/stop`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sessionId: ownDemoSessionId }),
      })
    );
    expect(ownStop.status).toBe(404);

    const ownSimAfter = (await listProductionSurfaces(ownDemoSessionId)).find(
      (s) => s.surfaceId === sim.surfaceId
    );
    expect(ownSimAfter?.revision).toBe(1);

    // 3. learner_drafts prefix gating: unprefixed keys stay valid; closed prefixed drafts filtered/404 with zero mutations
    const putLegacy = await draftsPut(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        method: 'PUT',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          draftKey: 'lesson-1-3-notes',
          payload: { text: 'ccar-f note' },
        }),
      })
    );
    expect(putLegacy.status).toBe(200);

    // Seed a closed-exam prefixed draft directly in DB (as if written before hiding)
    const insertedClosedDraft = await dbQuery<{ id: string }>(
      `INSERT INTO learner_drafts (learner_id, draft_key, payload_json)
       VALUES ($1, 'demof-notes-1', '{"text":"secret hidden note"}'::jsonb)
       RETURNING id`,
      [ordinaryLearnerId]
    );
    const closedDraftId = insertedClosedDraft.rows[0].id;

    // GET /api/lesson/drafts filters out closed prefixed draft while keeping legacy key
    const listDraftsRes = await draftsGet(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    expect(listDraftsRes.status).toBe(200);
    const listDraftsBody = (await listDraftsRes.json()) as {
      drafts: Array<{ draftKey: string }>;
    };
    expect(listDraftsBody.drafts.map((d) => d.draftKey)).toContain('lesson-1-3-notes');
    expect(listDraftsBody.drafts.map((d) => d.draftKey)).not.toContain('demof-notes-1');

    // GET /api/lesson/drafts?exam=demo-f and ?exam=bogus -> identical 404
    const draftsClosedExam = await draftsGet(
      new Request(`${APP_ORIGIN}/api/lesson/drafts?exam=demo-f`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    const draftsUnknownExam = await draftsGet(
      new Request(`${APP_ORIGIN}/api/lesson/drafts?exam=bogus`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    expect(draftsClosedExam.status).toBe(404);
    expect(draftsUnknownExam.status).toBe(404);
    expect(await draftsClosedExam.json()).toEqual(await draftsUnknownExam.json());

    // PUT & DELETE /api/lesson/drafts and GET/PATCH/DELETE /api/lesson/drafts/[draftId] -> 404 zero mutations
    const putClosedDraft = await draftsPut(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        method: 'PUT',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ draftKey: 'demof-notes-2', payload: { text: 'blocked' } }),
      })
    );
    expect(putClosedDraft.status).toBe(404);

    const delClosedByKey = await draftsDelete(
      new Request(`${APP_ORIGIN}/api/lesson/drafts?draftKey=demof-notes-1`, {
        method: 'DELETE',
        headers: { Cookie: cookieHeader(ordinaryToken), Origin: APP_ORIGIN },
      })
    );
    expect(delClosedByKey.status).toBe(404);

    const getClosedById = await draftByIdGet(
      new Request(`${APP_ORIGIN}/api/lesson/drafts/${closedDraftId}`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      }),
      { params: Promise.resolve({ draftId: closedDraftId }) }
    );
    expect(getClosedById.status).toBe(404);

    const patchClosedById = await draftByIdPatch(
      new Request(`${APP_ORIGIN}/api/lesson/drafts/${closedDraftId}`, {
        method: 'PATCH',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ payload: { text: 'mutated' } }),
      }),
      { params: Promise.resolve({ draftId: closedDraftId }) }
    );
    expect(patchClosedById.status).toBe(404);

    const delClosedById = await draftByIdDelete(
      new Request(`${APP_ORIGIN}/api/lesson/drafts/${closedDraftId}`, {
        method: 'DELETE',
        headers: { Cookie: cookieHeader(ordinaryToken), Origin: APP_ORIGIN },
      }),
      { params: Promise.resolve({ draftId: closedDraftId }) }
    );
    expect(delClosedById.status).toBe(404);

    // Verify closed draft row is untouched in DB
    const closedDraftAfter = await dbQuery<{ payload_json: string }>(
      `SELECT payload_json FROM learner_drafts WHERE id = $1`,
      [closedDraftId]
    );
    expect(closedDraftAfter.rows).toHaveLength(1);
    expect(JSON.parse(closedDraftAfter.rows[0].payload_json)).toEqual({
      text: 'secret hidden note',
    });
  });

  it('supports mid-test hiding + same-exam V1->V2 release cutover across attempt read/save/submit/abandon, results, Fix Rounds blocking, and Debrief (Drills, Tutor, stop, mock tools, non-mutating re-projection)', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: DEMOF_NS_V1 }));
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () =>
        makeTextSse('Let us walk through why option A matches the pinned V1 specification.'),
    });

    // Step 1: Open demo-f on V1 so ordinaryLearner can start attempts cleanly
    await setDemoFActiveState(pool, {
      releaseId: DEMOF_RELEASE_V1,
      namespace: DEMOF_NS_V1,
      liveSince: new Date('2026-12-20T00:00:00.000Z'),
    });

    // 1a) Start, answer WRONG on both items, submit a Mock Exam on V1 AND open a Fix Round + Mock Debrief WHILE OPEN
    //     so we can verify:
    //     - Existing open Fix Round advance/stop 404 with zero mutations after hiding
    //     - Existing saved DebriefSummary surface is re-projected on read (topicUrl/topicHref = null) WITHOUT mutating DB rows!
    const startMockRes = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/${DEMOF_MOCK_FORM_ID}/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: DEMOF_MOCK_FORM_ID }) }
    );
    expect([200, 201]).toContain(startMockRes.status);
    const { attemptId: mockAttemptId } = (await startMockRes.json()) as { attemptId: string };

    // Submit mock attempt unanswered (0/2 -> raises review flag + gap cluster + Fix Round candidate!)
    const submitMockRes = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${mockAttemptId}/submit`, {
        method: 'POST',
        headers: { Cookie: cookieHeader(ordinaryToken), Origin: APP_ORIGIN },
      }),
      { params: Promise.resolve({ attemptId: mockAttemptId }) }
    );
    expect(submitMockRes.status).toBe(200);

    // Open a Fix Round while demo-f is open
    const startFixRes = await fixRoundsPost(
      new Request(`${APP_ORIGIN}/api/fix-rounds`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: mockAttemptId }),
      })
    );
    expect([200, 201]).toContain(startFixRes.status);
    const fixRoundBody = (await startFixRes.json()) as { roundId: string };
    const demoFixRoundId = fixRoundBody.roundId;
    expect(demoFixRoundId).toBeTruthy();

    // Create Mock Debrief session while demo-f is open (persisting open topicHref in surfaces table!)
    const openMockDebriefRes = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: mockAttemptId }),
      })
    );
    expect(openMockDebriefRes.status).toBe(200);
    const openMockDebriefBody = (await openMockDebriefRes.json()) as {
      session: { sessionId: string };
      debriefSummary: DebriefSummaryDTO;
    };
    const mockDebriefSessionId = openMockDebriefBody.session.sessionId;
    expect(
      openMockDebriefBody.debriefSummary.mockSummary?.reviewSuggestionsRaised[0]?.topicHref
    ).toBe(`/topics/${DEMOF_TOPIC_ID}`);

    // Snapshot raw saved state_json in Postgres BEFORE hiding
    const savedMockSurfaceBeforeHide = await dbQuery<{ state_json: string }>(
      `SELECT state_json FROM surfaces WHERE session_id = $1 AND surface_id = $2`,
      [mockDebriefSessionId, DEBRIEF_SUMMARY_SURFACE_ID]
    );
    const rawStateBeforeHide = savedMockSurfaceBeforeHide.rows[0].state_json;

    // 1b) Start a demo-f Topic Test on V1 (in_progress when cutover + hide happens!)
    const startTtRes = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/${DEMOF_TT_FORM_ID}/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: DEMOF_TT_FORM_ID }) }
    );
    expect([200, 201]).toContain(startTtRes.status);
    const { attemptId: ttAttemptId } = (await startTtRes.json()) as { attemptId: string };

    // Step 2: MID-TEST CUTOVER + HIDE!
    // Activate demo-f V2 (where demof-item-tt-1 has V2 stem + correct key opt_v2_c instead of V1's opt_v1_a)
    // AND hide demo-f (live_since = NULL) BEFORE ordinaryLearner submits!
    await setDemoFActiveState(pool, {
      releaseId: DEMOF_RELEASE_V2,
      namespace: DEMOF_NS_V2,
      liveSince: null,
    });

    // Step 3: Non-owner gets 404 on ALL attempt & debrief endpoints
    const otherAttemptGet = await attemptGet(
      new Request(`${APP_ORIGIN}/api/attempts/${ttAttemptId}`, {
        headers: { Cookie: cookieHeader(otherToken) },
      }),
      { params: Promise.resolve({ attemptId: ttAttemptId }) }
    );
    expect(otherAttemptGet.status).toBe(404);

    const otherResultsGet = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${mockAttemptId}/results`, {
        headers: { Cookie: cookieHeader(otherToken) },
      }),
      { params: Promise.resolve({ attemptId: mockAttemptId }) }
    );
    expect(otherResultsGet.status).toBe(404);

    const otherDebriefGet = await debriefByIdGet(
      new Request(`${APP_ORIGIN}/api/debrief/${mockDebriefSessionId}`, {
        headers: { Cookie: cookieHeader(otherToken) },
      }),
      { params: Promise.resolve({ sessionId: mockDebriefSessionId }) }
    );
    expect(otherDebriefGet.status).toBe(404);

    // Step 4: Fix Rounds APIs MUST 404 with ZERO mutations now that demo-f is hidden!
    const fixStartHidden = await fixRoundsPost(
      new Request(`${APP_ORIGIN}/api/fix-rounds`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: mockAttemptId }),
      })
    );
    expect(fixStartHidden.status).toBe(404);

    const fixAdvanceHidden = await fixRoundAdvancePost(
      new Request(`${APP_ORIGIN}/api/fix-rounds/${demoFixRoundId}/advance`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ expectedStepIndex: 0 }),
      }),
      { params: Promise.resolve({ roundId: demoFixRoundId }) }
    );
    expect(fixAdvanceHidden.status).toBe(404);

    const fixStopHidden = await fixRoundStopPost(
      new Request(`${APP_ORIGIN}/api/fix-rounds/${demoFixRoundId}/stop`, {
        method: 'POST',
        headers: { Cookie: cookieHeader(ordinaryToken), Origin: APP_ORIGIN },
      }),
      { params: Promise.resolve({ roundId: demoFixRoundId }) }
    );
    expect(fixStopHidden.status).toBe(404);

    const fixRowAfter = await dbQuery<{ status: string; current_index: number }>(
      `SELECT status, current_index FROM fix_rounds WHERE id = $1`,
      [demoFixRoundId]
    );
    expect(fixRowAfter.rows[0]).toEqual({ status: 'open', current_index: 0 });

    // Step 5: Owner reads, saves V1-correct answer on item 1 & wrong answer on item 2, and submits the hidden V1 Topic Test
    const ownerAttemptRes = await attemptGet(
      new Request(`${APP_ORIGIN}/api/attempts/${ttAttemptId}`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      }),
      { params: Promise.resolve({ attemptId: ttAttemptId }) }
    );
    expect(ownerAttemptRes.status).toBe(200);
    const ownerAttempt = (await ownerAttemptRes.json()) as ActiveAttemptDetailDTO;
    assertNoSecretFields(ownerAttempt, 'GET hidden attempt');
    expect(ownerAttempt.returnUrl).toBe('/course');

    // Find shuffled positions of item 1 and item 2 via V1 stem text (proving pinned V1 items are served!)
    const pos1 = ownerAttempt.items.find((i) =>
      i.stemMarkdown.includes('V1 PINNED STEM')
    )!;
    const pos2 = ownerAttempt.items.find((i) =>
      i.stemMarkdown.includes('both shared and own lessons')
    )!;
    expect(pos1).toBeDefined();
    expect(pos2).toBeDefined();
    expect(pos1.stemMarkdown).not.toContain('V2 UPDATED STEM');

    // Save V1-correct option (`opt_v1_a`, which is WRONG in V2!) on item 1, and WRONG option (`opt_d`) on item 2
    const save1 = await responsePut(
      new Request(`${APP_ORIGIN}/api/attempts/${ttAttemptId}/responses/${pos1.itemPosition}`, {
        method: 'PUT',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          selectedOptionId: 'opt_v1_a',
          flagged: false,
          sequenceRev: 1,
        }),
      }),
      { params: Promise.resolve({ attemptId: ttAttemptId, itemPosition: String(pos1.itemPosition) }) }
    );
    expect(save1.status).toBe(200);

    const save2 = await responsePut(
      new Request(`${APP_ORIGIN}/api/attempts/${ttAttemptId}/responses/${pos2.itemPosition}`, {
        method: 'PUT',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          selectedOptionId: 'opt_d',
          flagged: true,
          sequenceRev: 2,
        }),
      }),
      { params: Promise.resolve({ attemptId: ttAttemptId, itemPosition: String(pos2.itemPosition) }) }
    );
    expect(save2.status).toBe(200);

    // Spy on SQL during submit to verify Mastery uses demo-f's active V2 release (NEVER ccar-f!)
    const submitSqlParams: unknown[][] = [];
    const origQuery = pool.query.bind(pool);
    const origConnect = pool.connect.bind(pool);
    const releaseIdsSeenInMastery = new Set<string>();
    (pool as unknown as { connect: (...a: unknown[]) => unknown }).connect = (...a: unknown[]) => {
      if (typeof a[0] === 'function') {
        return (origConnect as (...args: unknown[]) => unknown)(...a);
      }
      return (origConnect as (...args: unknown[]) => Promise<unknown>)(...a).then((client) => {
        const c = client as { query: (...q: unknown[]) => unknown };
        const origClientQuery = c.query.bind(c);
        c.query = (...q: unknown[]) => {
          const sql = typeof q[0] === 'string' ? q[0] : (q[0] as { text?: string })?.text ?? '';
          const params = Array.isArray(q[1]) ? q[1] : [];
          if (/FROM\s+task_statements/i.test(sql) || /FROM\s+exam_domains/i.test(sql)) {
            submitSqlParams.push(params);
            for (const p of params) {
              if (typeof p === 'string') releaseIdsSeenInMastery.add(p);
            }
          }
          return origClientQuery(...q);
        };
        return client;
      });
    };

    let submitTtRes: Response;
    try {
      submitTtRes = await attemptSubmitPost(
        new Request(`${APP_ORIGIN}/api/attempts/${ttAttemptId}/submit`, {
          method: 'POST',
          headers: { Cookie: cookieHeader(ordinaryToken), Origin: APP_ORIGIN },
        }),
        { params: Promise.resolve({ attemptId: ttAttemptId }) }
      );
    } finally {
      pool.connect = origConnect;
      pool.query = origQuery;
    }

    expect(submitTtRes.status).toBe(200);
    // Mastery during submit used ONLY demo-f's active V2 release (NEVER ccar-f!)
    expect(releaseIdsSeenInMastery.has(DEMOF_RELEASE_V2)).toBe(true);
    expect(releaseIdsSeenInMastery.has(CCARF_RELEASE)).toBe(false);

    // Step 6: Verify hidden Topic Test results (`GET /api/attempts/[id]/results`)
    const ttResultsRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${ttAttemptId}/results`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      }),
      { params: Promise.resolve({ attemptId: ttAttemptId }) }
    );
    expect(ttResultsRes.status).toBe(200);
    const ttResults = (await ttResultsRes.json()) as AttemptResultsDTO & {
      fixRoundSummary?: {
        eligible: boolean;
        round: unknown;
        steps: unknown[];
      };
    };
    expect(ttResults.isCourseOpen).toBe(false);
    expect(ttResults.returnUrl).toBe('/course');
    expect(ttResults.topicUrl).toBeNull();
    // Item 1 graded against PINNED V1 key (`opt_v1_a` = CORRECT!) despite active V2 having `opt_v2_c`!
    const gradedItem1 = ttResults.items.find((i) => i.itemId === DEMOF_TT_ITEM_1)!;
    expect(gradedItem1.isCorrect).toBe(true);
    expect(gradedItem1.stemMarkdown).toContain('V1 PINNED STEM');
    // Item 2 was missed: closed own-Lesson step (`demof-own-lesson-1`) MUST be omitted,
    // while open Shared Lesson step (`topic-1-3-lesson-3`) MUST remain!
    const gradedItem2 = ttResults.items.find((i) => i.itemId === DEMOF_TT_ITEM_2)!;
    expect(gradedItem2.isCorrect).toBe(false);
    const item2StepLessons = (gradedItem2.teachingSteps ?? []).map((s) => s.lessonId);
    expect(item2StepLessons).not.toContain(DEMOF_OWN_LESSON_ID);
    expect(item2StepLessons).toContain(CCARF_SHARED_LESSON_ID);
    // Fix Round controls suppressed when !isCourseOpen
    expect(ttResults.fixRoundSummary).toEqual({
      eligible: false,
      round: null,
      steps: [],
    });

    // Step 7: Verify hidden Mock Exam results (`GET /api/attempts/[mockAttemptId]/results`)
    const mockResultsRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${mockAttemptId}/results`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      }),
      { params: Promise.resolve({ attemptId: mockAttemptId }) }
    );
    expect(mockResultsRes.status).toBe(200);
    const mockResults = (await mockResultsRes.json()) as AttemptResultsDTO & {
      fixRoundSummary: {
        steps: unknown[];
        round: unknown;
        suggestedNextAction: { kind: string; label: string; href: string };
      } | null;
    };
    expect(mockResults.isCourseOpen).toBe(false);
    expect(mockResults.returnUrl).toBe('/course');
    expect(mockResults.topicUrl).toBeNull();
    expect(mockResults.fixRoundSummary).toMatchObject({
      steps: [],
      round: null,
      suggestedNextAction: {
        kind: 'course',
        label: 'Back to course',
        href: '/course',
      },
    });
    const mockItem2 = mockResults.items.find((i) => i.itemId === DEMOF_MOCK_ITEM_2)!;
    expect((mockItem2.teachingSteps ?? []).map((s) => s.lessonId)).toEqual([
      CCARF_SHARED_LESSON_ID,
    ]);

    // Step 8: Verify hidden Debrief (GET /api/debrief, GET /api/debrief/[sessionId], non-mutating re-projection,
    //         Drills PATCH/RPC, Tutor POST, stop POST, and Debrief mock tools)
    const debriefCheckRes = await debriefGet(
      new Request(`${APP_ORIGIN}/api/debrief?attemptId=${mockAttemptId}`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    expect(debriefCheckRes.status).toBe(200);
    expect((await debriefCheckRes.json()) as { exists: boolean }).toMatchObject({
      exists: true,
      sessionId: mockDebriefSessionId,
    });

    const hiddenMockDebriefGet = await debriefByIdGet(
      new Request(`${APP_ORIGIN}/api/debrief/${mockDebriefSessionId}`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      }),
      { params: Promise.resolve({ sessionId: mockDebriefSessionId }) }
    );
    expect(hiddenMockDebriefGet.status).toBe(200);
    const hiddenMockDebrief = (await hiddenMockDebriefGet.json()) as {
      debriefSummary: DebriefSummaryDTO;
      surfaces: Array<{ surfaceId: string; state: Record<string, unknown> }>;
    };
    expect(hiddenMockDebrief.debriefSummary.topicUrl).toBeNull();
    expect(
      hiddenMockDebrief.debriefSummary.mockSummary?.reviewSuggestionsRaised.every(
        (ev) => ev.topicHref === null
      )
    ).toBe(true);
    expect(
      hiddenMockDebrief.debriefSummary.mockSummary?.topGapCluster?.taskStatements.every(
        (ts) => ts.topicHref === null
      )
    ).toBe(true);
    // Closed own-Lesson review links omitted; open Shared Lesson retained
    const recLessonIds = hiddenMockDebrief.debriefSummary.recommendedLessons.map(
      (l) => l.lessonId
    );
    expect(recLessonIds).not.toContain(DEMOF_OWN_LESSON_ID);
    expect(recLessonIds).toContain(CCARF_SHARED_LESSON_ID);

    // Re-projected surface in response also has null topicHref, while saved DB row was NOT mutated!
    const projectedSurface = hiddenMockDebrief.surfaces.find(
      (s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID
    );
    const projectedMockSummary = projectedSurface?.state?.mockSummary as
      | { reviewSuggestionsRaised?: Array<{ topicHref: string | null }> }
      | undefined;
    expect(projectedMockSummary?.reviewSuggestionsRaised?.[0]?.topicHref).toBeNull();

    const savedMockSurfaceAfterHide = await dbQuery<{ state_json: string }>(
      `SELECT state_json FROM surfaces WHERE session_id = $1 AND surface_id = $2`,
      [mockDebriefSessionId, DEBRIEF_SUMMARY_SURFACE_ID]
    );
    expect(savedMockSurfaceAfterHide.rows[0].state_json).toBe(rawStateBeforeHide);

    // Non-'lesson' session on POST /api/lesson/progress MUST return 404 with zero mutations!
    const progressOnDebrief = await lessonProgressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: mockDebriefSessionId,
          action: 'go_to_beat',
          beatIndex: 0,
        }),
      })
    );
    expect(progressOnDebrief.status).toBe(404);

    // Debrief mock tools (`loadAttemptItemForDebrief`, `loadScenarioMissesForDebrief`) work after hiding
    // and filter closed own-Lesson teaching steps while retaining open Shared Lesson steps
    const openLessonIds = new Set<string>([CCARF_SHARED_LESSON_ID, DEMOF_SHARED_LESSON_ID]);
    const toolItem = await loadAttemptItemForDebrief({
      learnerId: ordinaryLearnerId,
      boundAttemptId: mockAttemptId,
      itemPosition: 1,
      isCourseOpen: false,
      openLessonIds,
    });
    expect(toolItem.ok).toBe(true);
    if (toolItem.ok) {
      const lessonIds = (toolItem.item.teachingSteps ?? []).map((s) => s.lessonId);
      expect(lessonIds).not.toContain(DEMOF_OWN_LESSON_ID);
    }
    const toolScenario = await loadScenarioMissesForDebrief({
      learnerId: ordinaryLearnerId,
      boundAttemptId: mockAttemptId,
      scenarioId: DEMOF_SCENARIO_ID,
      isCourseOpen: false,
      openLessonIds,
    });
    expect(toolScenario.ok).toBe(true);

    // Debrief Drill (PATCH state + POST rpc) & Debrief Tutor + stop ALL work for owner while demo-f is hidden!
    const drillSurface = compileConceptCheckSurface({
      surfaceId: 'stage_debrief_drill_vis_1',
      checkId: 'chk_demof_drill_vis_1',
      checkKind: 'single_choice',
      prompt: 'Choose the required field for Demo-F requests.',
      examDomain: 'demof-d1',
      taskStatement: 'demof-ts-1',
      options: [
        { id: 'opt_m4x9v2k7', label: 'Set max_tokens explicitly' },
        { id: 'opt_p8d3q6n2', label: 'Omit required fields' },
        { id: 'opt_t5h1w7c9', label: 'Use an invalid role' },
        { id: 'opt_y2l6s4r8', label: 'Ignore stop_reason' },
      ],
      correctOptionIds: ['opt_m4x9v2k7'],
      rationale: 'Explicit max_tokens is required on every Messages request.',
      citationIndices: [],
    });
    await upsertProductionSurface({
      sessionId: mockDebriefSessionId,
      surfaceId: drillSurface.surfaceId,
      placement: 'stage',
      widgetKind: 'concept_check',
      title: drillSurface.title,
      createSurfaceMessage: drillSurface.createSurfaceMessage,
      state: drillSurface.state,
      serverSecrets: drillSurface.serverSecrets as unknown as Record<string, unknown>,
    });

    const debriefPatch = await surfaceStatePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${drillSurface.surfaceId}/state`, {
        method: 'PATCH',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: mockDebriefSessionId,
          expectedRevision: 1,
          patch: { selectedOptionId: 'opt_m4x9v2k7' },
        }),
      }),
      { params: Promise.resolve({ surfaceId: drillSurface.surfaceId }) }
    );
    expect(debriefPatch.status).toBe(200);

    const debriefRpc = await a2uiRpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: mockDebriefSessionId,
          surfaceId: drillSurface.surfaceId,
          submissionId: 'sub_hidden_debrief_drill_1',
          fn: 'checkConceptAnswer',
          args: { selectedOptionIds: ['opt_m4x9v2k7'] },
        }),
      })
    );
    expect(debriefRpc.status).toBe(200);

    const debriefTutor = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: mockDebriefSessionId,
          logicalTurnId: 'lt_vis_hidden_debrief_1',
          messages: [
            {
              id: 'm_deb_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Why did I miss question 1?' }],
            },
          ],
        }),
      })
    );
    expect(debriefTutor.status).toBe(200);
    await debriefTutor.text();

    const debriefStop = await tutorStopPost(
      new Request(`${APP_ORIGIN}/api/tutor/stop`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sessionId: mockDebriefSessionId }),
      })
    );
    expect(debriefStop.status).toBe(200);

    // Step 9: Start a third demo-f attempt while open, hide demo-f, and verify owner can ABANDON
    //         releasing global lock with returnUrl: '/course'
    await setDemoFActiveState(pool, {
      releaseId: DEMOF_RELEASE_V1,
      namespace: DEMOF_NS_V1,
      liveSince: new Date('2026-12-20T00:00:00.000Z'),
    });
    const startAbandonRes = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/${DEMOF_TT_FORM_ID}/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: DEMOF_TT_FORM_ID }) }
    );
    expect([200, 201]).toContain(startAbandonRes.status);
    const { attemptId: abandonAttemptId } = (await startAbandonRes.json()) as {
      attemptId: string;
    };

    await setDemoFActiveState(pool, {
      releaseId: DEMOF_RELEASE_V1,
      namespace: DEMOF_NS_V1,
      liveSince: null,
    });

    const abandonHiddenRes = await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${abandonAttemptId}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(ordinaryToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId: abandonAttemptId }) }
    );
    expect(abandonHiddenRes.status).toBe(200);
    const abandonHiddenBody = (await abandonHiddenRes.json()) as {
      ok: boolean;
      returnUrl: string;
    };
    expect(abandonHiddenBody.ok).toBe(true);
    expect(abandonHiddenBody.returnUrl).toBe('/course');
  });

  it('keeps global routes (/api/health, /api/assessments/gate-status, /api/tutor/usage) global and unchanged', async () => {
    const healthRes = await healthGet();
    expect([200, 503]).toContain(healthRes.status);
    const healthBody = (await healthRes.json()) as { dbOk: boolean };
    expect(healthBody.dbOk).toBe(true);

    const gateRes = await gateStatusGet(
      new Request(`${APP_ORIGIN}/api/assessments/gate-status`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    expect(gateRes.status).toBe(200);

    const usageRes = await tutorUsageGet(
      new Request(`${APP_ORIGIN}/api/tutor/usage`, {
        headers: { Cookie: cookieHeader(ordinaryToken) },
      })
    );
    expect(usageRes.status).toBe(200);
  });
});
