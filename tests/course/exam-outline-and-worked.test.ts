import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  cookiesMap: new Map<string, string>(),
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('next/headers', () => ({
  headers: async () => new Headers({ host: '127.0.0.1:3208' }),
  cookies: async () => ({
    get: (name: string) => {
      const val = hoisted.cookiesMap.get(name);
      return val === undefined ? undefined : { name, value: val };
    },
    getAll: () => Array.from(hoisted.cookiesMap.entries(), ([name, value]) => ({ name, value })),
  }),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/lessons/topic-1-1-lesson-1',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  redirect: hoisted.redirect,
  notFound: hoisted.notFound,
}));

import { GET as lessonSessionGet, POST as lessonSessionPost } from '@/app/api/lesson/session/route';
import { POST as lessonProgressPost } from '@/app/api/lesson/progress/route';
import { PATCH as surfaceStatePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { POST as a2uiRpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import LessonPage from '@/app/lessons/[lessonId]/page';
import { runConfigValidationRpc } from '@/components/a2ui/widgets/ConfigInspector';
import { resolveWidgetExamParam } from '@/components/a2ui/widgets/shared';
import { fetchLessonSessionOnce } from '@/components/lesson/ProductionLessonWorkspace';
import {
  requestLessonSession,
  requestLinkedStep,
} from '@/components/lesson/lesson-workspace-logic';
import { flushSurfaceDraftKeepalive } from '@/lib/a2ui/draft-sync';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { GUEST_SESSION_COOKIE_NAME, transferGuestProgressToLearner } from '@/lib/auth/guest';
import { getExamContract, type ExamContract } from '@/lib/content/exam-contracts';
import { requireExam } from '@/lib/content/exam-visibility';
import {
  clearImmutableReleaseCachesForTests,
  getCourseOutline,
  type CourseOutlineDTO,
} from '@/lib/content/projections';
import {
  buildLessonOrderByIdFromOutline,
  buildMergedExamDomains,
  buildMockExamSummaries,
  collectOrderedCourseLessons,
  getCourseHomeForLearner,
  resolveCourseHomePrimaryAction,
  type CourseHomeExamDomainDTO,
  type CourseHomeMockExamDTO,
  type CourseHomeTopicSummaryDTO,
} from '@/lib/course/home-service';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import { migrateUnfinishedLessonSession } from '@/lib/db/tutor-sessions';
import { startOrResumeLessonSession } from '@/lib/lesson/session-service';
import {
  createNotStartedMastery,
  type LearnerMasterySnapshot,
} from '@/lib/mastery/types';
import {
  buildMockReadinessGaps,
  getLearnerMockResultsByForm,
  getMockExamBriefingForLearner,
  getMockExamsIndexForLearner,
} from '@/lib/mocks/service';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3208';
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const SHARED_LESSON_ID = 'topic-1-1-lesson-1';
const REL_CCARF = 'rel-208-ccarf-v1';
const NS_CCARF = 'ns-208-ccarf-v1';
const REL_DEMOF_PARTIAL = 'rel-208-demof-partial-v1';
const NS_DEMOF_PARTIAL = 'ns-208-demof-partial-v1';
const REL_DEMOF_FULL = 'rel-208-demof-full-v1';
const NS_DEMOF_FULL = 'ns-208-demof-full-v1';
const REL_DEMOF_NO_COURSE = 'rel-208-demof-nocourse-v1';
const NS_DEMOF_NO_COURSE = 'ns-208-demof-nocourse-v1';
const REL_DEMOF_V2 = 'rel-208-demof-v2';
const NS_DEMOF_V2 = 'ns-208-demof-v2';

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function sqlOf(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (
    arg &&
    typeof arg === 'object' &&
    'text' in arg &&
    typeof (arg as { text?: unknown }).text === 'string'
  ) {
    return (arg as { text: string }).text;
  }
  return '';
}

function makeTextSse(content: string): Response {
  const chunks = [
    {
      id: 'chatcmpl_208_txt',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_208_txt',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150 },
    },
  ];
  const body =
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

const TUTOR_CHUNKS: RetrievedChunk[] = [
  {
    id: 'platform/how-tool-use-works#loop#000',
    score: null,
    chunkText: 'Inspect stop_reason on each response and return tool_result blocks in the next turn.',
    headingPath: 'Tool Use > Loop Control',
    sectionKey: 'platform/how-tool-use-works#loop',
    docSlug: 'platform/how-tool-use-works',
    sourcePortal: 'platform_docs',
    examDomains: ['d1', 'demof-d1'],
    taskStatements: ['1.1', 'demof-ts-1'],
    productArea: 'messages-api',
    scopeStatus: 'in_scope',
    symbols: ['stop_reason', 'tool_result'],
    citationUrl: 'https://docs.anthropic.com/en/docs/agents-and-tools/tool-use/overview#loop',
    docTitle: 'How tool use works',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
];

function makeSharedLessonBlueprint(lessonId: string, topicId: string, title: string) {
  return {
    lesson_id: lessonId,
    topic_id: topicId,
    title,
    slug: lessonId,
    display_order: 1,
    is_lab: false,
    learning_goal: `Master ${title}.`,
    summary: `Interactive lesson for ${title}.`,
    task_statement_ids: ['1.1'],
    teaching_beats: [
      {
        beat_id: 'beat_1_loop',
        title: 'Inspect stop_reason',
        target_concept: 'Inspect stop_reason on every turn.',
        check_goal: 'Choose the deterministic termination condition.',
        asset_ids: ['asset_cfg_1'],
      },
      {
        beat_id: 'beat_2_handoff',
        title: 'Handle tool results',
        target_concept: 'Return structured tool_result blocks.',
        check_goal: 'Verify clean loop exit.',
        asset_ids: [],
      },
    ],
  };
}

function makeConfigInspectorAsset(lessonId: string) {
  return {
    asset_id: 'asset_cfg_1',
    lesson_id: lessonId,
    title: 'Guard Configuration',
    task_statement_ids: ['1.1'],
    source_refs: [
      {
        ref_type: 'section_key',
        ref_value: 'platform/how-tool-use-works#loop',
      },
    ],
    widget_kind: 'config_inspector',
    subtitle: 'Inspect the config file.',
    config_format: 'json',
    tabs: [
      {
        id: 'settings_json',
        label: '.claude/settings.json',
        file_kind: 'settings_json',
        path: '.claude/settings.json',
        language: 'json',
        content: '{\n  "permissions": {\n    "allow": ["Read"]\n  }\n}\n',
      },
    ],
    validation_rules: [
      {
        id: 'require_allow_list',
        file_id: 'settings_json',
        type: 'settings_permissions',
        require_lists: ['allow'],
        message: 'Settings must define an allow list.',
      },
    ],
  };
}

async function insertLessonRow(
  pool: Pool,
  params: {
    releaseId: string;
    lessonId: string;
    topicId: string;
    title: string;
    displayOrder: number;
    homeExamId?: string | null;
    courseFitJson?: Record<string, unknown> | null;
    withConfigAsset?: boolean;
  }
): Promise<void> {
  const blueprint = makeSharedLessonBlueprint(params.lessonId, params.topicId, params.title);
  await pool.query(
    `INSERT INTO lessons (
       content_release_id, lesson_id, topic_id, title, slug,
       display_order, is_lab, blueprint_json, content_sha256,
       home_exam_id, course_fit_json
     ) VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7::jsonb, $8, $9, $10::jsonb)`,
    [
      params.releaseId,
      params.lessonId,
      params.topicId,
      params.title,
      params.lessonId,
      params.displayOrder,
      JSON.stringify(blueprint),
      sha256(`${params.releaseId}:${params.lessonId}`),
      params.homeExamId ?? null,
      params.courseFitJson ? JSON.stringify(params.courseFitJson) : null,
    ]
  );

  if (params.withConfigAsset) {
    const assetDoc = makeConfigInspectorAsset(params.lessonId);
    await pool.query(
      `INSERT INTO lesson_assets (
         content_release_id, asset_id, lesson_id, widget_kind, title,
         asset_json, content_sha256, display_order
       ) VALUES ($1, 'asset_cfg_1', $2, 'config_inspector', $3, $4::jsonb, $5, 1)`,
      [
        params.releaseId,
        params.lessonId,
        assetDoc.title,
        JSON.stringify(assetDoc),
        sha256(`${params.releaseId}:${params.lessonId}:asset_cfg_1`),
      ]
    );
  }
}

async function insertTopicTestForm(
  pool: Pool,
  params: {
    releaseId: string;
    formId: string;
    topicId: string;
    title: string;
    taskStatementId: string;
    itemCount?: number;
  }
): Promise<void> {
  const itemCount = params.itemCount ?? 2;
  await pool.query(
    `INSERT INTO assessment_forms (
       content_release_id, form_id, form_kind, stable_form_id, topic_id,
       title, slug, time_limit_seconds, display_order, form_role, description
     ) VALUES ($1, $2, 'topic_test', $2, $3, $4, $2, NULL, 1, 'end_of_topic', $5)`,
    [
      params.releaseId,
      params.formId,
      params.topicId,
      params.title,
      `Unassisted topic test for ${params.title}.`,
    ]
  );
  for (let i = 1; i <= itemCount; i += 1) {
    const itemId = `item_${params.formId.replace(/[^a-z0-9]/gi, '_')}_${i}`;
    const slotId = `slot_${params.formId.replace(/[^a-z0-9]/gi, '_')}_${i}`;
    await pool.query(
      `INSERT INTO items (
         content_release_id, item_id, content_version, content_sha256,
         item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
         difficulty, stem_markdown, source_refs_json, status
       ) VALUES ($1, $2, 1, $3, 'topic_test', $4, $5, '{}', 'applied', $6, '[]'::jsonb, 'active')`,
      [
        params.releaseId,
        itemId,
        sha256(`${params.releaseId}:${itemId}`),
        slotId,
        params.taskStatementId,
        `Question ${i} stem for ${params.formId}`,
      ]
    );
    await pool.query(
      `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
       VALUES ($1, $2, NULL, $3, $4)`,
      [params.releaseId, params.formId, itemId, i]
    );
  }
}

async function insertMockExamForm(
  pool: Pool,
  params: {
    releaseId: string;
    formId: string;
    stableFormId?: string;
    title: string;
    displayOrder: number;
    description: string;
    timeLimitSeconds: number | null;
    itemCount: number;
    taskStatementId: string;
  }
): Promise<void> {
  const stableFormId = params.stableFormId ?? params.formId;
  await pool.query(
    `INSERT INTO assessment_forms (
       content_release_id, form_id, form_kind, stable_form_id, topic_id,
       title, slug, time_limit_seconds, display_order, form_role, description
     ) VALUES ($1, $2, 'mock_exam', $3, NULL, $4, $2, $5, $6, 'mock', $7)`,
    [
      params.releaseId,
      params.formId,
      stableFormId,
      params.title,
      params.timeLimitSeconds,
      params.displayOrder,
      params.description,
    ]
  );

  for (let i = 1; i <= params.itemCount; i += 1) {
    const itemId = `item_${params.formId.replace(/[^a-z0-9]/gi, '_')}_${i}`;
    await pool.query(
      `INSERT INTO items (
         content_release_id, item_id, content_version, content_sha256,
         item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
         difficulty, stem_markdown, source_refs_json, status
       ) VALUES ($1, $2, 1, $3, 'mock_exam', NULL, $4, '{}', 'applied', $5, '[]'::jsonb, 'active')`,
      [
        params.releaseId,
        itemId,
        sha256(`${params.releaseId}:${itemId}`),
        params.taskStatementId,
        `Mock question ${i} for ${params.formId}`,
      ]
    );
    await pool.query(
      `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
       VALUES ($1, $2, NULL, $3, $4)`,
      [params.releaseId, params.formId, itemId, i]
    );
  }
}

async function seedAllReleases(pool: Pool): Promise<void> {
  const demoContract = getExamContract('demo-f', '1.0');

  // 1. Architect Foundations (`ccar-f`) release
  await pool.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, exam_id)
     VALUES ($1, $2, 'ccarf-v1.2', 'published', '{}'::jsonb, 'ccar-f')`,
    [REL_CCARF, sha256(REL_CCARF)]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
     VALUES ($1, $2, '2026-12-23')`,
    [REL_CCARF, NS_CCARF]
  );
  await pool.query(
    `INSERT INTO courses (
       content_release_id, course_id, title, exam_code, exam_guide_version, summary, metadata_json
     ) VALUES (
       $1, 'ccar-f-v1.2', 'Claude Certified Architect – Foundations (CCAR-F v1.2)',
       'CCA-F', '1.2', 'Interactive preparation course covering all five exam areas.', '{}'::jsonb
     )`,
    [REL_CCARF]
  );
  await pool.query(
    `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
     VALUES
       ($1, 'd1', 'ccar-f-v1.2', 'Agentic Architecture & Orchestration', 27, 1),
       ($1, 'd2', 'ccar-f-v1.2', 'Tool Design & MCP Integration', 18, 2)`,
    [REL_CCARF]
  );
  await pool.query(
    `INSERT INTO task_statements (
       content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order
     ) VALUES
       ($1, '1.1', 'd1', 'Design agentic loops', 'Stop reason control.', '1.2', 1),
       ($1, '2.1', 'd2', 'Design tool schemas', 'Clear schemas.', '1.2', 1)`,
    [REL_CCARF]
  );
  await pool.query(
    `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
     VALUES
       ($1, 'topic-1-1', 'd1', 'Agentic Loops', 'How agents loop.', 1),
       ($1, 'topic-2-1', 'd2', 'Tool Design', 'Unambiguous tools.', 1)`,
    [REL_CCARF]
  );
  await insertLessonRow(pool, {
    releaseId: REL_CCARF,
    lessonId: SHARED_LESSON_ID,
    topicId: 'topic-1-1',
    title: 'How the agentic loop runs',
    displayOrder: 1,
    withConfigAsset: true,
  });
  await insertLessonRow(pool, {
    releaseId: REL_CCARF,
    lessonId: 'topic-2-1-lesson-1',
    topicId: 'topic-2-1',
    title: 'Writing clear tool descriptions',
    displayOrder: 1,
  });
  await insertTopicTestForm(pool, {
    releaseId: REL_CCARF,
    formId: 'tt-1-1-end',
    topicId: 'topic-1-1',
    title: 'Topic 1.1 Test',
    taskStatementId: '1.1',
  });
  await insertMockExamForm(pool, {
    releaseId: REL_CCARF,
    formId: 'mock-exam-1',
    title: 'Mock Exam 1',
    displayOrder: 1,
    description: 'Baseline mock exam.',
    timeLimitSeconds: 7200,
    itemCount: 2,
    taskStatementId: '1.1',
  });

  // 2. Partial Lesson-only `demo-f` release (only 2 of 8 domains published, 0 mocks)
  await pool.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, exam_id)
     VALUES ($1, $2, 'demof-partial-v1.0', 'published', '{}'::jsonb, 'demo-f')`,
    [REL_DEMOF_PARTIAL, sha256(REL_DEMOF_PARTIAL)]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
     VALUES ($1, $2, '2026-12-23')`,
    [REL_DEMOF_PARTIAL, NS_DEMOF_PARTIAL]
  );
  await pool.query(
    `INSERT INTO courses (
       content_release_id, course_id, title, exam_code, exam_guide_version, summary, metadata_json
     ) VALUES (
       $1, 'demo-f-v1.0', 'Claude Certified Demo – Foundations (DEMO-F v1.0)',
       'DEMO-F', '1.0', 'Partial Demo Foundations release.', $2::jsonb
     )`,
    [REL_DEMOF_PARTIAL, JSON.stringify({ topic_study_order: ['demof-t-d6', 'demof-t-d2'] })]
  );
  for (const domainId of ['demof-d2', 'demof-d6'] as const) {
    const spec = demoContract.examDomains.find((d) => d.domainId === domainId)!;
    await pool.query(
      `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
       VALUES ($1, $2, 'demo-f-v1.0', $3, $4, $5)`,
      [REL_DEMOF_PARTIAL, spec.domainId, spec.title, spec.weightPercent, spec.displayOrder]
    );
  }
  await pool.query(
    `INSERT INTO task_statements (
       content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order
     ) VALUES
       ($1, 'demof-ts-2', 'demof-d2', 'Separate instructions', 'Delimiters.', '1.0', 2),
       ($1, 'demof-ts-6', 'demof-d6', 'Order stable prefixes', 'Caching.', '1.0', 6)`,
    [REL_DEMOF_PARTIAL]
  );
  await pool.query(
    `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
     VALUES
       ($1, 'demof-t-d2', 'demof-d2', 'Prompt Delimiters', 'Separate trusted and untrusted text.', 1),
       ($1, 'demof-t-d6', 'demof-d6', 'Prompt Caching Order', 'Stable prefixes first.', 1)`,
    [REL_DEMOF_PARTIAL]
  );
  await insertLessonRow(pool, {
    releaseId: REL_DEMOF_PARTIAL,
    lessonId: 'demof-lesson-2',
    topicId: 'demof-t-d2',
    title: 'Separating user text with delimiters',
    displayOrder: 1,
  });
  await insertLessonRow(pool, {
    releaseId: REL_DEMOF_PARTIAL,
    lessonId: 'demof-lesson-6a',
    topicId: 'demof-t-d6',
    title: 'Ordering stable prompt prefixes',
    displayOrder: 1,
  });

  // 3. Multi-domain `demo-f` release with Shared Lesson, cross-area `topic_study_order`,
  //    2 published mocks (custom description + blank description) & 1 unpublished mock (0 items)
  await pool.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, exam_id)
     VALUES ($1, $2, 'demof-full-v1.0', 'published', '{}'::jsonb, 'demo-f')`,
    [REL_DEMOF_FULL, sha256(REL_DEMOF_FULL)]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
     VALUES ($1, $2, '2026-12-23')`,
    [REL_DEMOF_FULL, NS_DEMOF_FULL]
  );
  await pool.query(
    `INSERT INTO courses (
       content_release_id, course_id, title, exam_code, exam_guide_version, summary, metadata_json
     ) VALUES (
       $1, 'demo-f-v1.0', 'Claude Certified Demo – Foundations (DEMO-F v1.0)',
       'DEMO-F', '1.0', 'Demo Foundations course across eight exam areas.', $2::jsonb
     )`,
    [
      REL_DEMOF_FULL,
      JSON.stringify({ topic_study_order: ['demof-t-d6', 'demof-t-d2', 'demof-t-d1'] }),
    ]
  );
  for (const domainId of ['demof-d1', 'demof-d2', 'demof-d6'] as const) {
    const spec = demoContract.examDomains.find((d) => d.domainId === domainId)!;
    await pool.query(
      `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
       VALUES ($1, $2, 'demo-f-v1.0', $3, $4, $5)`,
      [REL_DEMOF_FULL, spec.domainId, spec.title, spec.weightPercent, spec.displayOrder]
    );
  }
  await pool.query(
    `INSERT INTO task_statements (
       content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order
     ) VALUES
       ($1, 'demof-ts-1', 'demof-d1', 'Messages API requests', 'System & blocks.', '1.0', 1),
       ($1, 'demof-ts-2', 'demof-d2', 'Separate instructions', 'Delimiters.', '1.0', 2),
       ($1, 'demof-ts-6', 'demof-d6', 'Order stable prefixes', 'Caching.', '1.0', 6)`,
    [REL_DEMOF_FULL]
  );
  await pool.query(
    `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
     VALUES
       ($1, 'demof-t-d1', 'demof-d1', 'Messages API Loops', 'Core request loop.', 1),
       ($1, 'demof-t-d2', 'demof-d2', 'Prompt Delimiters', 'Separate trusted and untrusted text.', 1),
       ($1, 'demof-t-d6', 'demof-d6', 'Prompt Caching Order', 'Stable prefixes first.', 1)`,
    [REL_DEMOF_FULL]
  );
  await insertLessonRow(pool, {
    releaseId: REL_DEMOF_FULL,
    lessonId: SHARED_LESSON_ID,
    topicId: 'demof-t-d1',
    title: 'How the agentic loop runs',
    displayOrder: 1,
    homeExamId: 'ccar-f',
    courseFitJson: { skills: ['demof-ts-1'], sentences: [] },
    withConfigAsset: true,
  });
  await insertLessonRow(pool, {
    releaseId: REL_DEMOF_FULL,
    lessonId: 'demof-lesson-1',
    topicId: 'demof-t-d1',
    title: 'Structuring Messages API content blocks',
    displayOrder: 2,
  });
  await insertLessonRow(pool, {
    releaseId: REL_DEMOF_FULL,
    lessonId: 'demof-lesson-2',
    topicId: 'demof-t-d2',
    title: 'Separating user text with delimiters',
    displayOrder: 1,
  });
  await insertLessonRow(pool, {
    releaseId: REL_DEMOF_FULL,
    lessonId: 'demof-lesson-6a',
    topicId: 'demof-t-d6',
    title: 'Ordering stable prompt prefixes',
    displayOrder: 1,
  });
  await insertLessonRow(pool, {
    releaseId: REL_DEMOF_FULL,
    lessonId: 'demof-lesson-6b',
    topicId: 'demof-t-d6',
    title: 'Measuring cache hit savings',
    displayOrder: 2,
  });
  await insertTopicTestForm(pool, {
    releaseId: REL_DEMOF_FULL,
    formId: 'demof-tt-d1',
    topicId: 'demof-t-d1',
    title: 'Topic Test: Messages API Loops',
    taskStatementId: 'demof-ts-1',
  });
  await insertTopicTestForm(pool, {
    releaseId: REL_DEMOF_FULL,
    formId: 'demof-tt-d2',
    topicId: 'demof-t-d2',
    title: 'Topic Test: Prompt Delimiters',
    taskStatementId: 'demof-ts-2',
  });
  await insertTopicTestForm(pool, {
    releaseId: REL_DEMOF_FULL,
    formId: 'demof-tt-d6',
    topicId: 'demof-t-d6',
    title: 'Topic Test: Prompt Caching Order',
    taskStatementId: 'demof-ts-6',
  });
  await insertMockExamForm(pool, {
    releaseId: REL_DEMOF_FULL,
    formId: 'demof-mock-1',
    title: 'Demo Mock Exam 1: Messages API & Caching',
    displayOrder: 1,
    description: '  Timed 70-question Demo Foundations practice exam without the Tutor.  ',
    timeLimitSeconds: 7200,
    itemCount: 3,
    taskStatementId: 'demof-ts-1',
  });
  await insertMockExamForm(pool, {
    releaseId: REL_DEMOF_FULL,
    formId: 'demof-mock-2',
    title: 'Demo Mock Exam 2: Guardrails & Recovery',
    displayOrder: 2,
    description: '   ',
    timeLimitSeconds: 7200,
    itemCount: 3,
    taskStatementId: 'demof-ts-2',
  });
  await insertMockExamForm(pool, {
    releaseId: REL_DEMOF_FULL,
    formId: 'demof-mock-empty',
    title: 'Demo Mock Exam 3 (Draft)',
    displayOrder: 3,
    description: 'Unpublished empty shell.',
    timeLimitSeconds: 7200,
    itemCount: 0,
    taskStatementId: 'demof-ts-6',
  });

  // 4. `demo-f` release with NO courses row (null outline fallback)
  await pool.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, exam_id)
     VALUES ($1, $2, 'demof-nocourse-v1.0', 'published', '{}'::jsonb, 'demo-f')`,
    [REL_DEMOF_NO_COURSE, sha256(REL_DEMOF_NO_COURSE)]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
     VALUES ($1, $2, '2026-12-23')`,
    [REL_DEMOF_NO_COURSE, NS_DEMOF_NO_COURSE]
  );

  // 5. Second `demo-f` release (v2) for `migrateUnfinishedLessonSession` tests
  await pool.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, exam_id)
     VALUES ($1, $2, 'demof-v2.0', 'published', '{}'::jsonb, 'demo-f')`,
    [REL_DEMOF_V2, sha256(REL_DEMOF_V2)]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
     VALUES ($1, $2, '2026-12-23')`,
    [REL_DEMOF_V2, NS_DEMOF_V2]
  );

  // Activate ccar-f (open to all) and demo-f (hidden preview exam)
  await pool.query(
    `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, exam_id, live_since)
     VALUES
       (1, $1, $2, 'ccar-f', '2026-12-01T00:00:00Z'),
       (90, $3, $4, 'demo-f', NULL)
     ON CONFLICT (singleton_id) DO UPDATE
       SET content_release_id = EXCLUDED.content_release_id,
           pinecone_namespace = EXCLUDED.pinecone_namespace,
           exam_id = EXCLUDED.exam_id,
           live_since = EXCLUDED.live_since`,
    [REL_CCARF, NS_CCARF, REL_DEMOF_FULL, NS_DEMOF_FULL]
  );
}

function makeCourseTopic(
  overrides: Partial<CourseHomeTopicSummaryDTO> & { topicId: string; title: string }
): CourseHomeTopicSummaryDTO {
  return {
    domainId: 'demof-d1',
    summary: '',
    displayOrder: 1,
    taskStatementIds: [],
    href: `/topics/${overrides.topicId}`,
    unlocked: true,
    totalLessons: 0,
    completedLessons: 0,
    inProgressLessons: 0,
    notStartedLessons: 0,
    topicTestCount: overrides.topicTests?.length ?? 0,
    hasSplitTopicTests: (overrides.topicTests?.length ?? 0) > 1,
    mastery: createNotStartedMastery(4),
    openReviewFlags: [],
    lessons: [],
    topicTests: [],
    ...overrides,
  };
}

function makeCourseDomain(
  overrides: Partial<CourseHomeExamDomainDTO> & { domainId: string; displayOrder: number }
): CourseHomeExamDomainDTO {
  const topics = overrides.topics ?? [];
  return {
    code: `D${overrides.displayOrder}`,
    title: `Domain ${overrides.displayOrder}`,
    plainLine: `Domain ${overrides.displayOrder}`,
    weightPercent: 12,
    taskStatementRange: '',
    plannedTopicCount: topics.length,
    hasPublishedContent: topics.length > 0,
    totalLessons: topics.reduce((sum, t) => sum + t.lessons.length, 0),
    completedLessons: topics.reduce(
      (sum, t) => sum + t.lessons.filter((l) => l.status === 'completed').length,
      0
    ),
    inProgressLessons: topics.reduce(
      (sum, t) => sum + t.lessons.filter((l) => l.status === 'in_progress').length,
      0
    ),
    mastery: createNotStartedMastery(4),
    openReviewFlagCount: 0,
    openReviewFlags: [],
    topics,
    ...overrides,
  };
}

describe('Ticket #208 (208-outline-worked) — Course outline, study order, Mock lists, worked_by_exam & client forwarding', () => {
  let testDb: IsolatedTestDatabase;
  let pool: Pool;
  let previewLearnerId: string;
  let previewLearnerToken: string;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    testDb = await createIsolatedTestDatabase('exam_outline_worked_208');
    process.env.DATABASE_URL = testDb.connectionString;
    process.env.DATABASE_URL_UNPOOLED = testDb.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: testDb.connectionString });
    pool = new Pool({ connectionString: testDb.connectionString });
    await seedAllReleases(pool);

    const previewRow = await upsertLearnerByWorkOsUserId(
      'wos_208_preview',
      'preview-208@example.com'
    );
    await pool.query(
      `UPDATE learners SET can_open_hidden_courses = TRUE WHERE id = $1`,
      [previewRow.id]
    );
    previewLearnerId = previewRow.id;
    previewLearnerToken = mintTestSessionToken({
      workosUserId: previewRow.workosUserId,
      email: previewRow.email ?? 'preview-208@example.com',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAllTestAdapters();
    hoisted.cookiesMap.clear();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    resetAllTestAdapters();
    await pool.end();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await testDb.drop();
  });

  describe('1. Course outline, Exam Domain merging, Mock lists/briefings & null-outline fallback', () => {
    it('merges 8 demo-f contract Exam Domains, pads unpublished partial-release areas with unmastered readiness gaps, emits 0 mocks on Lesson-only release, and keeps ccar-f unchanged', async () => {
      const learner = await upsertLearnerByWorkOsUserId('wos_208_partial', 'partial-208@example.com');
      const demoContract = getExamContract('demo-f', '1.0');

      const partialHome = await getCourseHomeForLearner(pool, learner.id, {
        releaseId: REL_DEMOF_PARTIAL,
      });

      // All 8 demo-f contract domains in guide order, zero CANONICAL_EXAM_DOMAINS
      expect(partialHome.examDomains.map((d) => d.domainId)).toEqual(
        demoContract.examDomains.map((d) => d.domainId)
      );
      expect(partialHome.examDomains.map((d) => d.code)).toEqual([
        'D1',
        'D2',
        'D3',
        'D4',
        'D5',
        'D6',
        'D7',
        'D8',
      ]);
      for (const domain of partialHome.examDomains) {
        const spec = demoContract.examDomains.find((d) => d.domainId === domain.domainId)!;
        expect(domain.taskStatementRange).toBe('');
        expect(domain.plannedTopicCount).toBe(domain.topics.length);
        expect(domain.plainLine).toBe(spec.plainLabel);
        if (domain.domainId === 'demof-d2' || domain.domainId === 'demof-d6') {
          expect(domain.hasPublishedContent).toBe(true);
          expect(domain.topics.length).toBe(1);
        } else {
          expect(domain.hasPublishedContent).toBe(false);
          expect(domain.topics).toEqual([]);
          expect(domain.mastery.band).toBe('not_started');
        }
      }

      // Lesson-only Hidden Course emits 0 mocks (never padded to 4 or contract.mockCount)
      expect(partialHome.mockExams).toEqual([]);
      expect(JSON.stringify(partialHome)).not.toContain('across 4 enterprise scenarios');

      // buildMockReadinessGaps: even if the 2 published domains are Mastered, the 6 unpublished
      // padded contract areas still count as unmastered readiness gaps (allDomainsMastered === false)
      const partialOutline = await getCourseOutline(pool, REL_DEMOF_PARTIAL);
      const twoDomainsMasteredSnapshot: LearnerMasterySnapshot = {
        learnerId: learner.id,
        contentReleaseId: REL_DEMOF_PARTIAL,
        topicsById: {},
        domainsById: {
          'demof-d2': {
            domainId: 'demof-d2',
            title: 'Demo Prompting & Injection Defense',
            displayOrder: 2,
            topicCount: 1,
            topicsWithRequiredTests: 1,
            allTopicsFullyCovered: true,
            everyConstituentTopicAtLeast65: true,
            band: 'mastered',
            bandLabel: 'Mastered',
            accuracyPct: 100,
            coveredSlots: 4,
            requiredSlots: 4,
            correctSlots: 4,
          },
          'demof-d6': {
            domainId: 'demof-d6',
            title: 'Demo Context Sizing & Caching',
            displayOrder: 6,
            topicCount: 1,
            topicsWithRequiredTests: 1,
            allTopicsFullyCovered: true,
            everyConstituentTopicAtLeast65: true,
            band: 'mastered',
            bandLabel: 'Mastered',
            accuracyPct: 100,
            coveredSlots: 4,
            requiredSlots: 4,
            correctSlots: 4,
          },
          // Even if stale snapshot claimed demof-d1 mastered, unpublished areas must stay not_started
          'demof-d1': {
            domainId: 'demof-d1',
            title: 'Demo Messages API & Request Structure',
            displayOrder: 1,
            topicCount: 0,
            topicsWithRequiredTests: 0,
            allTopicsFullyCovered: true,
            everyConstituentTopicAtLeast65: true,
            band: 'mastered',
            bandLabel: 'Mastered',
            accuracyPct: 100,
            coveredSlots: 4,
            requiredSlots: 4,
            correctSlots: 4,
          },
        },
        slots: [],
      };
      const demoGaps = buildMockReadinessGaps({
        outline: partialOutline,
        masterySnapshot: twoDomainsMasteredSnapshot,
        openReviewFlags: [],
        examCode: 'demo-f',
      });
      expect(demoGaps.allDomainsMastered).toBe(false);
      expect(demoGaps.readinessGaps.map((g) => g.domainId)).toEqual([
        'demof-d1',
        'demof-d3',
        'demof-d4',
        'demof-d5',
        'demof-d7',
        'demof-d8',
      ]);

      // Omitted-exam calls to buildMockReadinessGaps continue defaulting to Architect Foundations (5 areas)
      const defaultGaps = buildMockReadinessGaps({
        outline: null,
        masterySnapshot: null,
        openReviewFlags: [],
      });
      expect(defaultGaps.allDomainsMastered).toBe(false);
      expect(defaultGaps.readinessGaps.map((g) => g.domainId)).toEqual([
        'd1',
        'd2',
        'd3',
        'd4',
        'd5',
      ]);

      // Custom contract with empty plainLabel falls back to live release title or contract domain title
      const customContractWithoutPlainLabel: ExamContract = {
        ...demoContract,
        examDomains: demoContract.examDomains.map((d) => ({
          domainId: d.domainId,
          title: d.title,
          weightPercent: d.weightPercent,
          plainLabel: '',
          displayOrder: d.displayOrder,
        })),
      };
      const mergedFallbackPlain = buildMergedExamDomains(
        partialOutline,
        new Map(),
        null,
        [],
        new Set(),
        new Map(),
        new Map(),
        new Set(),
        { examCode: 'demo-f', contract: customContractWithoutPlainLabel }
      );
      expect(mergedFallbackPlain).toHaveLength(8);
      for (const dom of mergedFallbackPlain) {
        const spec = demoContract.examDomains.find((d) => d.domainId === dom.domainId)!;
        expect(dom.plainLine).toBe(spec.title);
      }

      // Architect Foundations keeps 5 areas, 4 planned mocks, and cold-baseline mock-exam-1 verbatim
      const ccarHome = await getCourseHomeForLearner(pool, learner.id, {
        releaseId: REL_CCARF,
      });
      expect(ccarHome.examDomains.map((d) => d.domainId)).toEqual(['d1', 'd2', 'd3', 'd4', 'd5']);
      expect(ccarHome.mockExams).toHaveLength(4);
      expect(ccarHome.mockExams[0].formId).toBe('mock-exam-1');
    });

    it('derives non-ccar-f null-outline fallback from resolved exam context and contract while keeping ccar-f null-outline fallback verbatim', async () => {
      const learner = await upsertLearnerByWorkOsUserId('wos_208_null', 'null-208@example.com');
      const demoContract = getExamContract('demo-f', '1.0');

      const demoNullHome = await getCourseHomeForLearner(pool, learner.id, {
        releaseId: REL_DEMOF_NO_COURSE,
      });
      expect(demoNullHome.course.courseId).toBe('demo-f-v1.0');
      expect(demoNullHome.course.examCode).toBe('DEMO-F');
      expect(demoNullHome.course.examGuideVersion).toBe('1.0');
      expect(demoNullHome.course.title).toContain(demoContract.fullName);
      expect(demoNullHome.course.summary).not.toMatch(/five exam areas/i);
      expect(demoNullHome.course.summary).toContain(demoContract.fullName);
      expect(demoNullHome.examDomains).toHaveLength(8);
      expect(demoNullHome.mockExams).toEqual([]);

      const ccarNullHome = await getCourseHomeForLearner(pool, learner.id, {
        releaseId: 'rel-nonexistent-ccarf',
        examCode: 'ccar-f',
      });
      expect(ccarNullHome.course.courseId).toBe('ccar-f-v1.2');
      expect(ccarNullHome.course.examCode).toBe('CCAR-F');
      expect(ccarNullHome.course.summary).toContain('five exam areas');
      expect(ccarNullHome.examDomains).toHaveLength(5);
      expect(ccarNullHome.mockExams).toHaveLength(4);
    });

    it('emits only published non-ccar-f Mock Exams with scenario-free fallback, strict form matching, isColdBaselineForm: false, published-only buildMockExamAction, and per-exam Mock result isolation', async () => {
      const learner = await upsertLearnerByWorkOsUserId('wos_208_mocks', 'mocks-208@example.com');

      // Seed a submitted ccar-f mock-exam-1 result AND a submitted demo-f demof-mock-1 result
      await pool.query(
        `INSERT INTO attempts (
           id, learner_id, form_id, form_kind, pinned_content_release_id,
           pinned_corpus_namespace, status, submitted_at
         ) VALUES
           ('att_208_ccarf_m1', $1, 'mock-exam-1', 'mock_exam', $2, $3, 'submitted', now() - interval '2 hours'),
           ('att_208_demof_m1', $1, 'demof-mock-1', 'mock_exam', $4, $5, 'submitted', now() - interval '1 hour')`,
        [learner.id, REL_CCARF, NS_CCARF, REL_DEMOF_FULL, NS_DEMOF_FULL]
      );
      await pool.query(
        `INSERT INTO mock_results (
           attempt_id, learner_id, stable_form_id, form_id, attempt_kind,
           auto_submitted_on_expiry, overall_correct, overall_total,
           overall_accuracy_pct, domain_breakdown_json, scenario_breakdown_json,
           raised_task_statements_json, cleared_task_statements_json
         ) VALUES
           ('att_208_ccarf_m1', $1, 'mock-exam-1', 'mock-exam-1', 'first_attempt', FALSE, 2, 2, 100, '[]'::jsonb, '[{"archetype":"A1","correct":2,"total":2}]'::jsonb, '[]'::jsonb, '[]'::jsonb),
           ('att_208_demof_m1', $1, 'demof-mock-1', 'demof-mock-1', 'first_attempt', FALSE, 2, 3, 66.7, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb)`,
        [learner.id]
      );

      // Exam-scoped mock results never mix across exams
      const ccarResults = await getLearnerMockResultsByForm(pool, learner.id, 'ccar-f');
      expect([...ccarResults.firstAttemptByStableFormId.keys()]).toEqual(['mock-exam-1']);
      expect(ccarResults.practicedScenarioArchetypes).toEqual(['A1']);

      const demoResults = await getLearnerMockResultsByForm(pool, learner.id, 'demo-f');
      expect([...demoResults.firstAttemptByStableFormId.keys()]).toEqual(['demof-mock-1']);
      expect(demoResults.practicedScenarioArchetypes).toEqual([]);

      // Mock Exams index for demo-f: ONLY the 2 published mocks (excludes demof-mock-empty with 0 items)
      const demoIndex = await getMockExamsIndexForLearner(pool, learner.id, {
        releaseId: REL_DEMOF_FULL,
      });
      expect(demoIndex.mocks.map((m) => m.formId)).toEqual(['demof-mock-1', 'demof-mock-2']);
      expect(demoIndex.mocks[0].title).toBe('Mock exam 1');
      expect(demoIndex.mocks[0].description).toBe(
        'Timed 70-question Demo Foundations practice exam without the Tutor.'
      );
      expect(demoIndex.mocks[0].isColdBaselineForm).toBe(false);
      expect(demoIndex.mocks[0].firstAttempt?.attemptId).toBe('att_208_demof_m1');

      expect(demoIndex.mocks[1].title).toBe('Mock exam 2');
      expect(demoIndex.mocks[1].description).toBe(
        'Full-length timed mock exam without the Tutor.'
      );
      expect(demoIndex.mocks[1].timeLimitMinutes).toBe(120);
      expect(demoIndex.mocks[1].isColdBaselineForm).toBe(false);
      expect(demoIndex.mocks[1].firstAttempt).toBeNull();
      expect(JSON.stringify(demoIndex)).not.toContain('across 4 enterprise scenarios');

      // Architect Foundations Mock Exams index keeps 4 canonical slots and mock-exam-1 cold baseline
      const ccarIndex = await getMockExamsIndexForLearner(pool, learner.id, {
        releaseId: REL_CCARF,
      });
      expect(ccarIndex.mocks).toHaveLength(4);
      expect(ccarIndex.mocks[0].isColdBaselineForm).toBe(true);
      expect(ccarIndex.mocks[0].firstAttempt?.attemptId).toBe('att_208_ccarf_m1');

      // Briefings: strict matching on demo-f (null for mock-exam-1 or topic_test formId)
      const missingOnDemo = await getMockExamBriefingForLearner(pool, learner.id, 'mock-exam-1', {
        releaseId: REL_DEMOF_FULL,
      });
      expect(missingOnDemo).toBeNull();
      const topicTestAsMock = await getMockExamBriefingForLearner(
        pool,
        learner.id,
        'demof-tt-d2',
        { releaseId: REL_DEMOF_FULL }
      );
      expect(topicTestAsMock).toBeNull();

      const demoBriefing1 = await getMockExamBriefingForLearner(pool, learner.id, 'demof-mock-1', {
        releaseId: REL_DEMOF_FULL,
      });
      expect(demoBriefing1).not.toBeNull();
      expect(demoBriefing1!.isColdBaselineForm).toBe(false);
      expect(demoBriefing1!.description).toBe(
        'Timed 70-question Demo Foundations practice exam without the Tutor.'
      );
      expect(demoBriefing1!.pastAttempts.map((a) => a.attemptId)).toEqual(['att_208_demof_m1']);

      const demoBriefing2 = await getMockExamBriefingForLearner(pool, learner.id, 'demof-mock-2', {
        releaseId: REL_DEMOF_FULL,
      });
      expect(demoBriefing2).not.toBeNull();
      expect(demoBriefing2!.isColdBaselineForm).toBe(false);
      expect(demoBriefing2!.description).toBe('Full-length timed mock exam without the Tutor.');
      expect(demoBriefing2!.timeLimitMinutes).toBe(120);
      expect(demoBriefing2!.showReadinessWarning).toBe(true);

      // buildMockExamAction considers ONLY published mocks & uses contract fallback question count (70)
      const publishedZeroCountMock: CourseHomeMockExamDTO = {
        formId: 'demof-mock-1',
        stableFormId: 'demof-mock-1',
        title: 'Mock exam 1',
        timeLimitSeconds: 0,
        scenarioCount: 0,
        itemCount: 0,
        scenarios: [],
        displayOrder: 1,
        description: 'Full-length timed mock exam without the Tutor.',
        isPublished: true,
        href: '/mocks/demof-mock-1',
        unlocked: true,
        firstAttemptScore: null,
        practiceCount: 0,
        isActiveAttempt: false,
        activeAttemptId: null,
      };
      const unpublishedMock: CourseHomeMockExamDTO = {
        ...publishedZeroCountMock,
        formId: 'demof-mock-unpub',
        stableFormId: 'demof-mock-unpub',
        displayOrder: 2,
        isPublished: false,
      };
      const doneDomain = makeCourseDomain({
        domainId: 'demof-d1',
        displayOrder: 1,
        mastery: {
          band: 'mastered',
          bandLabel: 'Mastered',
          accuracyPct: 90,
          coveredSlots: 4,
          requiredSlots: 4,
          correctSlots: 4,
        },
        topics: [
          makeCourseTopic({
            topicId: 'demof-t-d1',
            title: 'Messages API Loops',
            mastery: {
              band: 'mastered',
              bandLabel: 'Mastered',
              accuracyPct: 90,
              coveredSlots: 4,
              requiredSlots: 4,
              correctSlots: 4,
            },
            lessons: [
              {
                lessonId: 'demof-lesson-1',
                title: 'Messages API blocks',
                slug: 'demof-lesson-1',
                displayOrder: 1,
                isLab: false,
                status: 'completed',
                href: '/lessons/demof-lesson-1',
                unlocked: true,
              },
            ],
            topicTests: [
              {
                formId: 'demof-tt-d1',
                stableFormId: 'demof-tt-d1',
                title: 'Topic Test 1',
                formRole: 'end_of_topic',
                displayOrder: 1,
                itemCount: 4,
                href: '/topics/demof-t-d1/tests/demof-tt-d1',
                unlocked: true,
                completed: true,
                latestAccuracyPct: 90,
              },
            ],
          }),
        ],
      });

      const nextMockAction = resolveCourseHomePrimaryAction({
        examDomains: [doneDomain],
        mockExams: [publishedZeroCountMock, unpublishedMock],
        inProgressLessonsByRecency: [],
        examCode: 'demo-f',
        contractDomainCount: 1,
      });
      expect(nextMockAction.kind).toBe('take_mock_exam');
      expect(nextMockAction.mockFormId).toBe('demof-mock-1');
      // Uses demo-f contract's 70 questions & 120 minutes, never 60
      expect(nextMockAction.description).toBe('70 questions in 120 minutes');

      // Completing the ONLY published mock (while an unpublished slot exists) enters Priority 7 polish
      const completedPublishedMock: CourseHomeMockExamDTO = {
        ...publishedZeroCountMock,
        itemCount: 70,
        timeLimitSeconds: 7200,
        firstAttemptScore: {
          attemptId: 'att_done_1',
          overallCorrect: 55,
          overallTotal: 70,
          overallAccuracyPct: 78.6,
          autoSubmittedOnExpiry: false,
          domainBreakdown: [],
          recordedAt: '2026-12-28T12:00:00Z',
          resultsUrl: '/attempts/att_done_1/results',
        },
      };
      const allPublishedDoneAction = resolveCourseHomePrimaryAction({
        examDomains: [doneDomain],
        mockExams: [completedPublishedMock, unpublishedMock],
        inProgressLessonsByRecency: [],
        examCode: 'demo-f',
        contractDomainCount: 1,
      });
      expect(allPublishedDoneAction.kind).toBe('post_mocks_polish');

      // Non-ccar-f buildMockExamSummaries never matches by displayOrder against unrelated stableFormId
      const demoOutline = await getCourseOutline(pool, REL_DEMOF_FULL);
      const summaries = buildMockExamSummaries(
        demoOutline,
        {
          firstAttemptByStableFormId: new Map([
            [
              'mock-exam-1',
              {
                attemptId: 'att_wrong_exam',
                overallCorrect: 1,
                overallTotal: 1,
                overallAccuracyPct: 100,
                autoSubmittedOnExpiry: false,
                domainBreakdown: [],
                recordedAt: '2026-12-28T12:00:00Z',
                resultsUrl: '/attempts/att_wrong_exam/results',
              },
            ],
          ]),
          practiceCountByStableFormId: new Map(),
        },
        null,
        { examCode: 'demo-f' }
      );
      expect(summaries.map((s) => s.formId)).toEqual(['demof-mock-1', 'demof-mock-2']);
      expect(summaries[0].firstAttemptScore).toBeNull();
    });
  });

  describe('2. Topic study order progression & tie-breakers while keeping guide display order', () => {
    it('keeps examDomains and topics in guide order on screen while driving starter Lesson, Lesson n of N, next Lesson, Topic Tests, listNextStep, buildLessonOrderByIdFromOutline, and all Topic tie-breakers from topic_study_order', async () => {
      const learner = await upsertLearnerByWorkOsUserId('wos_208_order', 'order-208@example.com');
      const studyOrder = ['demof-t-d6', 'demof-t-d2', 'demof-t-d1'];

      const home = await getCourseHomeForLearner(pool, learner.id, {
        releaseId: REL_DEMOF_FULL,
      });

      // Screen order remains strictly guide order (demof-d1 -> demof-d2 -> ... -> demof-d6 -> ... -> demof-d8)
      expect(home.examDomains.map((d) => d.domainId)).toEqual([
        'demof-d1',
        'demof-d2',
        'demof-d3',
        'demof-d4',
        'demof-d5',
        'demof-d6',
        'demof-d7',
        'demof-d8',
      ]);

      // collectOrderedCourseLessons follows topic_study_rank * 100 + displayOrder
      const ordered = collectOrderedCourseLessons(home.examDomains, studyOrder);
      expect(ordered.map((l) => l.lesson.lessonId)).toEqual([
        'demof-lesson-6a',
        'demof-lesson-6b',
        'demof-lesson-2',
        SHARED_LESSON_ID,
        'demof-lesson-1',
      ]);

      // buildLessonOrderByIdFromOutline walks collectOrderedCourseLessons
      const demoOutline = await getCourseOutline(pool, REL_DEMOF_FULL);
      const orderById = buildLessonOrderByIdFromOutline(demoOutline, studyOrder);
      expect(orderById.get('demof-lesson-6a')).toBe(0);
      expect(orderById.get('demof-lesson-6b')).toBe(1);
      expect(orderById.get('demof-lesson-2')).toBe(2);
      expect(orderById.get(SHARED_LESSON_ID)).toBe(3);
      expect(orderById.get('demof-lesson-1')).toBe(4);

      // Starter Lesson drops topic-1-1-lesson-1 / topic-1-1 / d1 fallback on demo-f -> starts at orderedLessons[0]
      expect(home.primaryAction.kind).toBe('start_lesson');
      expect(home.primaryAction.lessonId).toBe('demof-lesson-6a');
      expect(home.primaryAction.description).toBe('Lesson 1 of 5 · Prompt Caching Order');

      // Architect Foundations WITH explicit topic_study_order ALSO drops topic-1-1-lesson-1 fallback
      const ccarWithOrder = await getCourseHomeForLearner(pool, learner.id, {
        releaseId: REL_CCARF,
        topicStudyOrder: ['topic-2-1', 'topic-1-1'],
      });
      expect(ccarWithOrder.primaryAction.kind).toBe('start_lesson');
      expect(ccarWithOrder.primaryAction.lessonId).toBe('topic-2-1-lesson-1');
      expect(ccarWithOrder.primaryAction.description).toBe('Lesson 1 of 2 · Tool Design');

      // Architect Foundations WITHOUT topic_study_order stays unchanged (topic-1-1-lesson-1 first)
      const ccarDefault = await getCourseHomeForLearner(pool, learner.id, {
        releaseId: REL_CCARF,
      });
      expect(ccarDefault.primaryAction.kind).toBe('start_lesson');
      expect(ccarDefault.primaryAction.lessonId).toBe(SHARED_LESSON_ID);
      expect(ccarDefault.primaryAction.description).toBe('Lesson 1 of 2 · Agentic Loops');

      // Next incomplete Lesson follows topic_study_order after demof-lesson-6a + 6b are completed
      const domainsWith6Done = structuredClone(home.examDomains);
      const d6Topic = domainsWith6Done.find((d) => d.domainId === 'demof-d6')!.topics[0];
      for (const l of d6Topic.lessons) l.status = 'completed';
      // First due Topic Test picks demof-tt-d6 (rank 0) BEFORE demof-tt-d1 (even if d1 lessons are done!)
      const d1Topic = domainsWith6Done.find((d) => d.domainId === 'demof-d1')!.topics[0];
      for (const l of d1Topic.lessons) l.status = 'completed';

      const dueTestAction = resolveCourseHomePrimaryAction({
        examDomains: domainsWith6Done,
        mockExams: home.mockExams,
        inProgressLessonsByRecency: [],
        examCode: 'demo-f',
        topicStudyOrder: studyOrder,
      });
      expect(dueTestAction.kind).toBe('take_topic_test');
      expect(dueTestAction.formId).toBe('demof-tt-d6');

      // Once demof-tt-d6 is taken while d1 lessons are done, the next due test is demof-tt-d1
      const secondDueTest = resolveCourseHomePrimaryAction({
        examDomains: domainsWith6Done,
        mockExams: home.mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: new Set(['demof-tt-d6']),
        examCode: 'demo-f',
        topicStudyOrder: studyOrder,
      });
      expect(secondDueTest.kind).toBe('take_topic_test');
      expect(secondDueTest.formId).toBe('demof-tt-d1');

      // When only d6 lessons + demof-tt-d6 are complete, next incomplete Lesson is demof-lesson-2 ("Lesson 3 of 5")
      const domainsWithOnlyD6Done = structuredClone(home.examDomains);
      for (const l of domainsWithOnlyD6Done.find((d) => d.domainId === 'demof-d6')!.topics[0].lessons) {
        l.status = 'completed';
      }
      const nextAfterD6Test = resolveCourseHomePrimaryAction({
        examDomains: domainsWithOnlyD6Done,
        mockExams: home.mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: new Set(['demof-tt-d6']),
        examCode: 'demo-f',
        topicStudyOrder: studyOrder,
      });
      expect(nextAfterD6Test.kind).toBe('next_lesson');
      expect(nextAfterD6Test.lessonId).toBe('demof-lesson-2');
      expect(nextAfterD6Test.description).toBe('Lesson 3 of 5 · Prompt Delimiters');

      // Review Topics tie-breaker + listNextStep follow topic_study_order
      const tiedReviewDomains = structuredClone(home.examDomains);
      const revD1 = tiedReviewDomains.find((d) => d.domainId === 'demof-d1')!.topics[0];
      const revD6 = tiedReviewDomains.find((d) => d.domainId === 'demof-d6')!.topics[0];
      for (const t of [revD1, revD6]) {
        t.mastery = {
          band: 'needs_review',
          bandLabel: 'Needs review',
          accuracyPct: 50,
          coveredSlots: 2,
          requiredSlots: 2,
          correctSlots: 1,
        };
        t.topicTests[0].completed = true;
        t.topicTests[0].latestAccuracyPct = 50;
      }
      const reviewTieAction = resolveCourseHomePrimaryAction({
        examDomains: tiedReviewDomains,
        mockExams: home.mockExams,
        inProgressLessonsByRecency: [],
        examCode: 'demo-f',
        topicStudyOrder: studyOrder,
      });
      expect(reviewTieAction.kind).toBe('review_topic');
      expect(reviewTieAction.topicId).toBe('demof-t-d6');
      expect(reviewTieAction.listNextStep).toEqual({ kind: 'lesson', id: 'demof-lesson-6a' });

      // Next untaken Topic Test when all Lessons are completed follows topic_study_order
      // Keep demof-t-d2's Lesson + Topic Test completed so completedCount > 0, and give
      // demof-t-d6 (study rank 0) and demof-t-d1 (guide order 1, study rank 2) 0 Lessons
      // so neither triggers firstDueTopicTest and we hit nextUntakenTopicTest directly.
      const allLessonsDoneDomains = structuredClone(home.examDomains);
      for (const dom of allLessonsDoneDomains) {
        for (const t of dom.topics) {
          if (t.topicId === 'demof-t-d2') {
            for (const l of t.lessons) l.status = 'completed';
            for (const tt of t.topicTests) tt.completed = true;
          } else {
            t.lessons = [];
          }
        }
      }
      const untakenTestAction = resolveCourseHomePrimaryAction({
        examDomains: allLessonsDoneDomains,
        mockExams: home.mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: new Set(['demof-tt-d2']),
        examCode: 'demo-f',
        topicStudyOrder: studyOrder,
      });
      expect(untakenTestAction.kind).toBe('all_lessons_completed');
      expect(untakenTestAction.formId).toBe('demof-tt-d6');

      // First unmastered Topic fallback (no topic tests) follows topic_study_order
      const noTestsDomains = structuredClone(home.examDomains);
      for (const dom of noTestsDomains) {
        for (const t of dom.topics) {
          for (const l of t.lessons) l.status = 'completed';
          t.topicTests = [];
        }
      }
      const firstUnmasteredAction = resolveCourseHomePrimaryAction({
        examDomains: noTestsDomains,
        mockExams: [],
        inProgressLessonsByRecency: [],
        examCode: 'demo-f',
        topicStudyOrder: studyOrder,
      });
      expect(firstUnmasteredAction.kind).toBe('all_lessons_completed');
      expect(firstUnmasteredAction.topicId).toBe('demof-t-d6');

      // Post-mocks polish weakest Topic tie-breaker inside a Domain follows topic_study_order
      const polishDomain = makeCourseDomain({
        domainId: 'demof-d6',
        displayOrder: 6,
        topics: [
          makeCourseTopic({
            topicId: 'demof-t-6-first-guide',
            title: 'Guide First Topic',
            displayOrder: 1,
            mastery: {
              band: 'mastered',
              bandLabel: 'Mastered',
              accuracyPct: 80,
              coveredSlots: 5,
              requiredSlots: 5,
              correctSlots: 4,
            },
          }),
          makeCourseTopic({
            topicId: 'demof-t-6-study-first',
            title: 'Study First Topic',
            displayOrder: 2,
            mastery: {
              band: 'mastered',
              bandLabel: 'Mastered',
              accuracyPct: 80,
              coveredSlots: 5,
              requiredSlots: 5,
              correctSlots: 4,
            },
          }),
        ],
        mastery: {
          band: 'mastered',
          bandLabel: 'Mastered',
          accuracyPct: 80,
          coveredSlots: 10,
          requiredSlots: 10,
          correctSlots: 8,
        },
      });
      const doneMock: CourseHomeMockExamDTO = {
        formId: 'demof-mock-1',
        stableFormId: 'demof-mock-1',
        title: 'Mock exam 1',
        timeLimitSeconds: 7200,
        scenarioCount: 0,
        itemCount: 70,
        scenarios: [],
        displayOrder: 1,
        description: 'Full-length timed mock exam without the Tutor.',
        isPublished: true,
        href: '/mocks/demof-mock-1',
        unlocked: true,
        firstAttemptScore: {
          attemptId: 'att_p1',
          overallCorrect: 56,
          overallTotal: 70,
          overallAccuracyPct: 80,
          autoSubmittedOnExpiry: false,
          domainBreakdown: [],
          recordedAt: '2026-12-28T12:00:00Z',
          resultsUrl: '/attempts/att_p1/results',
        },
        practiceCount: 0,
        isActiveAttempt: false,
        activeAttemptId: null,
      };
      const polishAction = resolveCourseHomePrimaryAction({
        examDomains: [polishDomain],
        mockExams: [doneMock],
        inProgressLessonsByRecency: [],
        examCode: 'demo-f',
        topicStudyOrder: ['demof-t-6-study-first', 'demof-t-6-first-guide'],
        contractDomainCount: 1,
      });
      expect(polishAction.kind).toBe('post_mocks_polish');
      expect(polishAction.topicId).toBe('demof-t-6-study-first');
    });
  });

  describe('3. Per-exam "Continue" card via worked_by_exam (real Postgres + all 5 Lesson APIs + guest transfer)', () => {
    it('stamps new, not_started, and exam-unstamped in_progress rows on open, keeps warm opens write-free, and ignores forTutorTurn/fromQuestions/fromLookup', async () => {
      setPineconeAdapter(createInMemoryPineconeAdapter(TUTOR_CHUNKS, { namespace: NS_CCARF }));
      const learner = await upsertLearnerByWorkOsUserId('wos_208_open', 'open-208@example.com');
      await pool.query(
        `UPDATE learners SET can_open_hidden_courses = TRUE WHERE id = $1`,
        [learner.id]
      );
      const dbPool = await getDbPool();
      const demoCtx = await requireExam(
        {
          learnerId: learner.id,
          canOpenHiddenCourses: true,
        },
        { lessonId: SHARED_LESSON_ID, exam: 'demo-f' },
        dbPool
      );
      expect(demoCtx?.examCode).toBe('demo-f');

      // 1. Cold open in demo-f creates in_progress row with worked_by_exam['demo-f'] and NULL last_worked_at
      const coldDemo = await startOrResumeLessonSession({
        learnerId: learner.id,
        lessonId: SHARED_LESSON_ID,
        addressExam: demoCtx!,
      });
      expect(coldDemo.ok).toBe(true);
      if (!coldDemo.ok) return;

      const rowAfterCold = await pool.query<{
        status: string;
        last_worked_at: Date | null;
        worked_by_exam: Record<string, string>;
        updated_at: Date;
      }>(
        `SELECT status, last_worked_at, worked_by_exam, updated_at
           FROM lesson_progress
          WHERE learner_id = $1 AND lesson_id = $2`,
        [learner.id, SHARED_LESSON_ID]
      );
      expect(rowAfterCold.rows[0].status).toBe('in_progress');
      expect(rowAfterCold.rows[0].last_worked_at).toBeNull();
      expect(typeof rowAfterCold.rows[0].worked_by_exam['demo-f']).toBe('string');

      // 2. Warm re-open of already-stamped in_progress Lesson in demo-f performs 0 writes to lesson_progress
      const querySpy = vi.spyOn(dbPool, 'query');
      const warmDemo = await startOrResumeLessonSession({
        learnerId: learner.id,
        sessionId: coldDemo.context.session.id,
        addressExam: demoCtx!,
      });
      expect(warmDemo.ok).toBe(true);
      const warmSqls = querySpy.mock.calls.map((c) => sqlOf(c[0]));
      expect(
        warmSqls.filter((s) => /\b(INSERT|UPDATE)\b[\s\S]*lesson_progress\b/i.test(s))
      ).toHaveLength(0);
      querySpy.mockRestore();

      // 3. Open same in_progress row in ccar-f (unstamped for ccar-f) -> stamps last_worked_at while preserving worked_by_exam['demo-f']
      const ccarCtx = await requireExam(
        {
          learnerId: learner.id,
          canOpenHiddenCourses: true,
        },
        { lessonId: SHARED_LESSON_ID, exam: 'ccar-f' },
        dbPool
      );
      expect(ccarCtx?.examCode).toBe('ccar-f');
      const demoStampBeforeCcar = rowAfterCold.rows[0].worked_by_exam['demo-f'];
      await startOrResumeLessonSession({
        learnerId: learner.id,
        lessonId: SHARED_LESSON_ID,
        addressExam: ccarCtx!,
      });
      const rowAfterCcar = await pool.query<{
        last_worked_at: Date | null;
        worked_by_exam: Record<string, string>;
      }>(
        `SELECT last_worked_at, worked_by_exam
           FROM lesson_progress
          WHERE learner_id = $1 AND lesson_id = $2`,
        [learner.id, SHARED_LESSON_ID]
      );
      expect(rowAfterCcar.rows[0].last_worked_at).not.toBeNull();
      expect(rowAfterCcar.rows[0].worked_by_exam['demo-f']).toBe(demoStampBeforeCcar);

      // 4. Warm re-open in ccar-f performs 0 writes
      const ccarSpy = vi.spyOn(dbPool, 'query');
      await startOrResumeLessonSession({
        learnerId: learner.id,
        sessionId: coldDemo.context.session.id,
        addressExam: ccarCtx!,
      });
      expect(
        ccarSpy.mock.calls
          .map((c) => sqlOf(c[0]))
          .filter((s) => /\b(INSERT|UPDATE)\b[\s\S]*lesson_progress\b/i.test(s))
      ).toHaveLength(0);
      ccarSpy.mockRestore();

      // 5. fromQuestions, fromLookup, and forTutorTurn do NOT stamp an unstamped row
      const quietLearner = await upsertLearnerByWorkOsUserId(
        'wos_208_quiet',
        'quiet-208@example.com'
      );
      await pool.query(
        `UPDATE learners SET can_open_hidden_courses = TRUE WHERE id = $1`,
        [quietLearner.id]
      );
      const tOrig = '2026-12-20T09:00:00.000Z';
      await pool.query(
        `INSERT INTO lesson_progress (
           learner_id, lesson_id, status, current_beat_index, total_beats,
           completed_beats_json, skipped_beats_json, followups_json,
           last_worked_at, worked_by_exam, updated_at
         ) VALUES ($1, $2, 'in_progress', 0, 2, '[]', '[]', '[]', $3, '{"ccar-f":"2026-12-19T08:00:00.000Z"}'::jsonb, $3)`,
        [quietLearner.id, SHARED_LESSON_ID, tOrig]
      );
      const fromLookupRes = await startOrResumeLessonSession({
        learnerId: quietLearner.id,
        lessonId: SHARED_LESSON_ID,
        addressExam: demoCtx!,
        fromLookup: true,
      });
      expect(fromLookupRes.ok).toBe(true);
      const fromQuestionsRes = await startOrResumeLessonSession({
        learnerId: quietLearner.id,
        lessonId: SHARED_LESSON_ID,
        addressExam: demoCtx!,
        fromQuestions: true,
      });
      expect(fromQuestionsRes.ok).toBe(true);
      if (fromQuestionsRes.ok) {
        await startOrResumeLessonSession({
          learnerId: quietLearner.id,
          sessionId: fromQuestionsRes.context.session.id,
          addressExam: demoCtx!,
          forTutorTurn: true,
        });
      }
      const quietRow = await pool.query<{
        last_worked_at: Date;
        worked_by_exam: Record<string, string>;
        updated_at: Date;
      }>(
        `SELECT last_worked_at, worked_by_exam, updated_at
           FROM lesson_progress
          WHERE learner_id = $1 AND lesson_id = $2`,
        [quietLearner.id, SHARED_LESSON_ID]
      );
      expect(quietRow.rows[0].worked_by_exam['demo-f']).toBeUndefined();
      expect(quietRow.rows[0].last_worked_at.toISOString()).toBe(tOrig);
      expect(quietRow.rows[0].updated_at.toISOString()).toBe(tOrig);

      // 6. Opening a not_started row in demo-f stamps worked_by_exam['demo-f'] and leaves last_worked_at NULL
      const notStartedLearner = await upsertLearnerByWorkOsUserId(
        'wos_208_not_started',
        'not-started-208@example.com'
      );
      await pool.query(
        `INSERT INTO lesson_progress (
           learner_id, lesson_id, status, current_beat_index, total_beats,
           completed_beats_json, skipped_beats_json, followups_json,
           last_worked_at, worked_by_exam, updated_at
         ) VALUES ($1, $2, 'not_started', 0, 2, '[]', '[]', '[]', NULL, '{}'::jsonb, $3)`,
        [notStartedLearner.id, SHARED_LESSON_ID, tOrig]
      );
      await startOrResumeLessonSession({
        learnerId: notStartedLearner.id,
        lessonId: SHARED_LESSON_ID,
        addressExam: demoCtx!,
      });
      const afterNotStarted = await pool.query<{
        status: string;
        last_worked_at: Date | null;
        worked_by_exam: Record<string, string>;
        updated_at: Date;
      }>(
        `SELECT status, last_worked_at, worked_by_exam, updated_at
           FROM lesson_progress
          WHERE learner_id = $1 AND lesson_id = $2`,
        [notStartedLearner.id, SHARED_LESSON_ID]
      );
      expect(afterNotStarted.rows[0].status).toBe('in_progress');
      expect(afterNotStarted.rows[0].last_worked_at).toBeNull();
      expect(typeof afterNotStarted.rows[0].worked_by_exam['demo-f']).toBe('string');
      expect(afterNotStarted.rows[0].updated_at.toISOString()).toBe(tOrig);
    });

    it('keeps non-Architect work isolated to worked_by_exam[exam] without touching last_worked_at, worked_by_exam["ccar-f"], or updated_at across all 5 Lesson APIs and migrateUnfinishedLessonSession', async () => {
      setPineconeAdapter(createInMemoryPineconeAdapter(TUTOR_CHUNKS, { namespace: NS_CCARF }));
      setLithosAdapter({
        fetch: async () => makeTextSse('Check stop_reason === "tool_use" before calling tools.'),
        apiKey: 'test-lithos-key',
      });

      const tCcarf = '2026-12-20T10:00:00.000Z';
      const tLegacyCcarf = '2026-12-18T08:00:00.000Z';
      const tUpdated = '2026-12-20T10:00:00.000Z';
      await pool.query(
        `INSERT INTO lesson_progress (
           learner_id, lesson_id, status, current_beat_index, total_beats,
           completed_beats_json, skipped_beats_json, followups_json,
           last_worked_at, worked_by_exam, updated_at
         ) VALUES ($1, $2, 'in_progress', 0, 2, '[]', '[]', '[]', $3, $4::jsonb, $5)
         ON CONFLICT (learner_id, lesson_id) DO UPDATE
           SET status = 'in_progress',
               current_beat_index = 0,
               last_worked_at = EXCLUDED.last_worked_at,
               worked_by_exam = EXCLUDED.worked_by_exam,
               updated_at = EXCLUDED.updated_at`,
        [
          previewLearnerId,
          SHARED_LESSON_ID,
          tCcarf,
          JSON.stringify({ 'ccar-f': tLegacyCcarf }),
          tUpdated,
        ]
      );

      const authHeaders = {
        cookie: `${TEST_SESSION_COOKIE_NAME}=${previewLearnerToken}`,
        origin: APP_ORIGIN,
        'content-type': 'application/json',
      };

      const readProgressRow = async () => {
        const res = await pool.query<{
          last_worked_at: Date | null;
          worked_by_exam: Record<string, string>;
          updated_at: Date;
        }>(
          `SELECT last_worked_at, worked_by_exam, updated_at
             FROM lesson_progress
            WHERE learner_id = $1 AND lesson_id = $2`,
          [previewLearnerId, SHARED_LESSON_ID]
        );
        return res.rows[0];
      };

      const assertCcarfUntouched = (
        row: {
          last_worked_at: Date | null;
          worked_by_exam: Record<string, string>;
          updated_at: Date;
        },
        stepName: string
      ) => {
        expect(row.last_worked_at?.toISOString(), `${stepName}: last_worked_at`).toBe(tCcarf);
        expect(row.worked_by_exam['ccar-f'], `${stepName}: worked_by_exam['ccar-f']`).toBe(
          tLegacyCcarf
        );
        expect(row.updated_at.toISOString(), `${stepName}: updated_at`).toBe(tUpdated);
        expect(typeof row.worked_by_exam['demo-f'], `${stepName}: worked_by_exam['demo-f']`).toBe(
          'string'
        );
      };

      // (1) GET /api/lesson/session?lessonId=...&exam=demo-f
      const sessionRes = await lessonSessionGet(
        new Request(
          `${APP_ORIGIN}/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=demo-f`,
          { method: 'GET', headers: authHeaders }
        )
      );
      expect(sessionRes.status).toBe(200);
      const sessionBody = (await sessionRes.json()) as {
        sessionId: string;
        surfaces: Array<{ surfaceId: string; revision: number }>;
      };
      const sessionId = sessionBody.sessionId;
      const surface = sessionBody.surfaces[0];
      expect(surface).toBeTruthy();

      const afterOpen = await readProgressRow();
      assertCcarfUntouched(afterOpen, 'lesson open');

      // (2) POST /api/lesson/progress with exam: 'demo-f'
      const progressRes = await lessonProgressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            sessionId,
            action: 'go_to_beat',
            beatIndex: 1,
            exam: 'demo-f',
          }),
        })
      );
      expect(progressRes.status).toBe(200);
      const afterProgress = await readProgressRow();
      assertCcarfUntouched(afterProgress, 'lesson progress');

      // (3) PATCH /api/a2ui/surfaces/[surfaceId]/state with exam: 'demo-f'
      const patchRes = await surfaceStatePatch(
        new Request(
          `${APP_ORIGIN}/api/a2ui/surfaces/${encodeURIComponent(surface.surfaceId)}/state`,
          {
            method: 'PATCH',
            headers: authHeaders,
            body: JSON.stringify({
              sessionId,
              expectedRevision: surface.revision,
              patch: { notes: 'Testing demo-f draft save' },
              exam: 'demo-f',
            }),
          }
        ),
        { params: Promise.resolve({ surfaceId: surface.surfaceId }) }
      );
      expect(patchRes.status).toBe(200);
      const afterPatch = await readProgressRow();
      assertCcarfUntouched(afterPatch, 'widget state patch');

      // (4) POST /api/a2ui/rpc with exam: 'demo-f'
      const rpcRes = await a2uiRpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            sessionId,
            surfaceId: surface.surfaceId,
            submissionId: `sub_208_${Date.now()}`,
            fn: 'validateConfig',
            args: {
              files: { settings_json: '{"allow":["Read"]}' },
              activeFileId: 'settings_json',
            },
            exam: 'demo-f',
          }),
        })
      );
      expect(rpcRes.status).toBe(200);
      const afterRpc = await readProgressRow();
      assertCcarfUntouched(afterRpc, 'widget rpc');

      // (5) POST /api/tutor with exam: 'demo-f'
      const tutorRes = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            sessionId,
            logicalTurnId: `turn_208_${Date.now()}`,
            beatIndex: 0,
            beatId: 'beat_1_loop',
            lessonView: 'step',
            exam: 'demo-f',
            messages: [
              {
                id: 'msg_208_u1',
                role: 'user',
                parts: [{ type: 'text', text: 'Why check stop_reason?' }],
              },
            ],
          }),
        })
      );
      expect(tutorRes.status).toBe(200);
      await tutorRes.text();
      const afterTutor = await readProgressRow();
      assertCcarfUntouched(afterTutor, 'tutor turn');

      // (6a) migrateUnfinishedLessonSession on existing row with examCode: 'demo-f'
      const migExisting = await migrateUnfinishedLessonSession({
        sessionId,
        learnerId: previewLearnerId,
        targetContentReleaseId: REL_DEMOF_V2,
        targetCorpusNamespace: NS_DEMOF_V2,
        newTotalBeats: 2,
        examCode: 'demo-f',
        resolveBeatIndex: () => 0,
      });
      expect(migExisting.outcome).toBe('migrated');
      const afterMigExisting = await readProgressRow();
      assertCcarfUntouched(afterMigExisting, 'migrate existing');

      // (6b) migrateUnfinishedLessonSession on missing lesson_progress row NEVER synthesizes an unstamped row
      const migFreshLearner = await upsertLearnerByWorkOsUserId(
        'wos_208_mig_fresh',
        'mig-fresh-208@example.com'
      );
      const syntheticSess = await pool.query<{ id: string }>(
        `INSERT INTO tutor_sessions (
           id, learner_id, session_kind, lesson_id, pinned_content_release_id, pinned_corpus_namespace
         ) VALUES ('ts_208_mig_fresh', $1, 'lesson', $2, $3, $4)
         RETURNING id`,
        [migFreshLearner.id, SHARED_LESSON_ID, REL_DEMOF_FULL, NS_DEMOF_FULL]
      );
      const migFreshRes = await migrateUnfinishedLessonSession({
        sessionId: syntheticSess.rows[0].id,
        learnerId: migFreshLearner.id,
        targetContentReleaseId: REL_DEMOF_V2,
        targetCorpusNamespace: NS_DEMOF_V2,
        newTotalBeats: 2,
        examCode: 'demo-f',
        resolveBeatIndex: () => 0,
      });
      expect(migFreshRes.outcome).toBe('migrated');
      const migFreshRow = await pool.query<{
        status: string;
        last_worked_at: Date | null;
        worked_by_exam: Record<string, string>;
      }>(
        `SELECT status, last_worked_at, worked_by_exam
           FROM lesson_progress
          WHERE learner_id = $1 AND lesson_id = $2`,
        [migFreshLearner.id, SHARED_LESSON_ID]
      );
      expect(migFreshRow.rows[0].status).toBe('in_progress');
      expect(migFreshRow.rows[0].last_worked_at).toBeNull();
      expect(typeof migFreshRow.rows[0].worked_by_exam['demo-f']).toBe('string');
    });

    it('stamps guest opens and preserves worked_by_exam alongside last_worked_at on guest-to-learner transfer', async () => {
      setPineconeAdapter(createInMemoryPineconeAdapter(TUTOR_CHUNKS, { namespace: NS_CCARF }));

      // Guest opens topic-1-1-lesson-1 via POST /api/lesson/session
      const guestRes = await lessonSessionPost(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${SHARED_LESSON_ID}&exam=ccar-f`, {
          method: 'POST',
          headers: {
            origin: APP_ORIGIN,
            'x-forwarded-for': '203.0.113.208',
          },
        })
      );
      expect(guestRes.status).toBe(200);
      const guestBody = (await guestRes.json()) as { learnerId: string };
      const setCookie = guestRes.headers.get('set-cookie') ?? '';
      expect(setCookie).toContain(`${GUEST_SESSION_COOKIE_NAME}=`);

      const guestBeforeTransfer = await pool.query<{
        last_worked_at: Date | null;
        worked_by_exam: Record<string, string>;
      }>(
        `SELECT last_worked_at, worked_by_exam
           FROM lesson_progress
          WHERE learner_id = $1 AND lesson_id = $2`,
        [guestBody.learnerId, SHARED_LESSON_ID]
      );
      expect(guestBeforeTransfer.rows[0].last_worked_at).not.toBeNull();

      // Stamp an additional worked_by_exam key on the guest row before transfer
      const demoWorkedIso = '2026-12-28T15:30:00.000Z';
      await pool.query(
        `UPDATE lesson_progress
            SET worked_by_exam = jsonb_set(worked_by_exam, '{demo-f}', to_jsonb($1::text), true)
          WHERE learner_id = $2 AND lesson_id = $3`,
        [demoWorkedIso, guestBody.learnerId, SHARED_LESSON_ID]
      );

      const targetLearner = await upsertLearnerByWorkOsUserId(
        'wos_208_guest_target',
        'guest-target-208@example.com'
      );
      await transferGuestProgressToLearner({
        guestLearnerId: guestBody.learnerId,
        targetLearnerId: targetLearner.id,
        pool,
      });

      const transferred = await pool.query<{
        last_worked_at: Date | null;
        worked_by_exam: Record<string, string>;
      }>(
        `SELECT last_worked_at, worked_by_exam
           FROM lesson_progress
          WHERE learner_id = $1 AND lesson_id = $2`,
        [targetLearner.id, SHARED_LESSON_ID]
      );
      expect(transferred.rows).toHaveLength(1);
      expect(transferred.rows[0].last_worked_at?.toISOString()).toBe(
        guestBeforeTransfer.rows[0].last_worked_at?.toISOString()
      );
      expect(transferred.rows[0].worked_by_exam['demo-f']).toBe(demoWorkedIso);
    });

    it('isolates Course Home "Continue" (Priorities 3 & 5) per exam, keeps pre-0031 ccar-f rows out of Priority 3 but inside Priority 5, and renders "Next lesson" / "Continue lesson" for externally started lessons (including Priority 5a & 5b)', async () => {
      // A. Pre-0031 ccar-f row (last_worked_at IS NULL, worked_by_exam['ccar-f'] = today):
      //    Must NOT claim Priority 3 ahead of due daily recall, MUST still appear in Priority 5!
      const legacyLearner = await upsertLearnerByWorkOsUserId(
        'wos_208_legacy_p3_p5',
        'legacy-p3-p5@example.com'
      );
      const todayIso = new Date().toISOString();
      await pool.query(
        `INSERT INTO lesson_progress (
           learner_id, lesson_id, status, current_beat_index, total_beats,
           completed_beats_json, skipped_beats_json, followups_json,
           last_worked_at, worked_by_exam, updated_at
         ) VALUES ($1, $2, 'in_progress', 1, 2, '[]', '[]', '[]', NULL, $3::jsonb, $4)`,
        [legacyLearner.id, SHARED_LESSON_ID, JSON.stringify({ 'ccar-f': todayIso }), todayIso]
      );

      // Priority 5 picks up the pre-0031 row when no recall is due
      const ccarHomeP5 = await getCourseHomeForLearner(pool, legacyLearner.id, {
        releaseId: REL_CCARF,
      });
      expect(ccarHomeP5.primaryAction.kind).toBe('continue_lesson');
      expect(ccarHomeP5.primaryAction.lessonId).toBe(SHARED_LESSON_ID);

      // Priority 3 ignores pre-0031 row (last_worked_at IS NULL), so due recall wins!
      const withRecall = resolveCourseHomePrimaryAction({
        examDomains: ccarHomeP5.examDomains,
        mockExams: ccarHomeP5.mockExams,
        inProgressLessonsByRecency: [
          {
            lessonId: SHARED_LESSON_ID,
            topicId: 'topic-1-1',
            title: 'How the agentic loop runs',
            updatedAt: todayIso,
            lastWorkedAt: null,
          },
        ],
        recallSummary: {
          dueCount: 2,
          remainingCount: 2,
          completedToday: false,
          skippedToday: false,
        },
        todayLocalDate: todayIso.slice(0, 10),
        examCode: 'ccar-f',
      });
      expect(withRecall.kind).toBe('recall_questions');

      // Priority 5 ordering on ccar-f: last_worked_at DESC NULLS LAST, (worked_by_exam->>'ccar-f')::timestamptz DESC
      const olderLastWorked = '2026-12-21T10:00:00.000Z';
      await pool.query(
        `INSERT INTO lesson_progress (
           learner_id, lesson_id, status, current_beat_index, total_beats,
           completed_beats_json, skipped_beats_json, followups_json,
           last_worked_at, worked_by_exam, updated_at
         ) VALUES ($1, 'topic-2-1-lesson-1', 'in_progress', 0, 2, '[]', '[]', '[]', $2, '{}'::jsonb, $2)`,
        [legacyLearner.id, olderLastWorked]
      );
      const ccarHomeOrdered = await getCourseHomeForLearner(pool, legacyLearner.id, {
        releaseId: REL_CCARF,
      });
      expect(ccarHomeOrdered.primaryAction.kind).toBe('continue_lesson');
      expect(ccarHomeOrdered.primaryAction.lessonId).toBe('topic-2-1-lesson-1');

      // B. Shared Lesson worked ONLY in ccar-f, viewed from demo-f:
      //    Does NOT claim "Continue" in demo-f; shows in_progress in Course list;
      //    renders label "Next lesson" and CTA "Continue lesson" in BOTH Priority 5a AND Priority 5b!
      const sharedOnlyCcarLearner = await upsertLearnerByWorkOsUserId(
        'wos_208_ext_started',
        'ext-started-208@example.com'
      );
      await pool.query(
        `INSERT INTO lesson_progress (
           learner_id, lesson_id, status, current_beat_index, total_beats,
           completed_beats_json, skipped_beats_json, followups_json,
           last_worked_at, worked_by_exam, updated_at
         ) VALUES ($1, $2, 'in_progress', 1, 2, '[]', '[]', '[]', $3, '{}'::jsonb, $3)`,
        [sharedOnlyCcarLearner.id, SHARED_LESSON_ID, todayIso]
      );

      // Priority 5a: brand-new demo-f learner whose first study-order Lesson is the externally started Shared Lesson
      const demoHome5a = await getCourseHomeForLearner(pool, sharedOnlyCcarLearner.id, {
        releaseId: REL_DEMOF_FULL,
        topicStudyOrder: ['demof-t-d1', 'demof-t-d2', 'demof-t-d6'],
      });
      const sharedInDemoList = demoHome5a.examDomains
        .find((d) => d.domainId === 'demof-d1')!
        .topics[0].lessons.find((l) => l.lessonId === SHARED_LESSON_ID)!;
      expect(sharedInDemoList.status).toBe('in_progress');
      expect(demoHome5a.primaryAction.kind).toBe('next_lesson');
      expect(demoHome5a.primaryAction.isBrandNewLearner).toBe(false);
      expect(demoHome5a.primaryAction.label).toBe('Next lesson');
      expect(demoHome5a.primaryAction.ctaLabel).toBe('Continue lesson');
      expect(demoHome5a.primaryAction.lessonId).toBe(SHARED_LESSON_ID);

      // Priority 5b: learner completed demof-lesson-6a + 6b + demof-lesson-2 (and their Topic Tests),
      // so the externally started Shared Lesson is next incomplete in default study order
      for (const doneLessonId of ['demof-lesson-6a', 'demof-lesson-6b', 'demof-lesson-2']) {
        await pool.query(
          `INSERT INTO lesson_progress (
             learner_id, lesson_id, status, current_beat_index, total_beats,
             completed_beats_json, skipped_beats_json, followups_json,
             completed_at, worked_by_exam, updated_at
           ) VALUES ($1, $2, 'completed', 2, 2, '[]', '[]', '[]', $3, $4::jsonb, $3)`,
          [
            sharedOnlyCcarLearner.id,
            doneLessonId,
            todayIso,
            JSON.stringify({ 'demo-f': todayIso }),
          ]
        );
      }
      const demoHome5b = await getCourseHomeForLearner(pool, sharedOnlyCcarLearner.id, {
        releaseId: REL_DEMOF_FULL,
        completedTopicTestFormIds: new Set(['demof-tt-d6', 'demof-tt-d2']),
      });
      expect(demoHome5b.primaryAction.kind).toBe('next_lesson');
      expect(demoHome5b.primaryAction.label).toBe('Next lesson');
      expect(demoHome5b.primaryAction.ctaLabel).toBe('Continue lesson');
      expect(demoHome5b.primaryAction.lessonId).toBe(SHARED_LESSON_ID);

      // C. Two in_progress Lessons in demo-f: picks newest worked_by_exam['demo-f'] even if the other has newer ccar-f last_worked_at
      const multiInProgLearner = await upsertLearnerByWorkOsUserId(
        'wos_208_demo_recency',
        'demo-recency-208@example.com'
      );
      await pool.query(
        `INSERT INTO lesson_progress (
           learner_id, lesson_id, status, current_beat_index, total_beats,
           completed_beats_json, skipped_beats_json, followups_json,
           last_worked_at, worked_by_exam, updated_at
         ) VALUES
           ($1, $2, 'in_progress', 0, 2, '[]', '[]', '[]', '2026-12-29T23:00:00Z', '{"demo-f":"2026-12-25T10:00:00Z"}'::jsonb, '2026-12-29T23:00:00Z'),
           ($1, 'demof-lesson-2', 'in_progress', 0, 2, '[]', '[]', '[]', NULL, '{"demo-f":"2026-12-28T10:00:00Z"}'::jsonb, '2026-12-20T10:00:00Z')`,
        [multiInProgLearner.id, SHARED_LESSON_ID]
      );
      const demoRecencyHome = await getCourseHomeForLearner(pool, multiInProgLearner.id, {
        releaseId: REL_DEMOF_FULL,
      });
      expect(demoRecencyHome.primaryAction.kind).toBe('continue_lesson');
      expect(demoRecencyHome.primaryAction.lessonId).toBe('demof-lesson-2');
    });

    it('never silently falls back to ccar-f when releaseId is omitted or absent from content_releases in Course Home and Mocks services (#208 B3)', async () => {
      const learner = await upsertLearnerByWorkOsUserId(
        'wos_208_b3_no_ccarf_fallback',
        'b3-no-fallback-208@example.com'
      );

      // Seed ccar-f mock attempt, mock_results, open review_flag, and open fix_round (ZERO demo-f data!)
      await pool.query(
        `INSERT INTO attempts (
           id, learner_id, form_id, form_kind, pinned_content_release_id,
           pinned_corpus_namespace, status, submitted_at
         ) VALUES (
           'att_208_b3_ccarf_m1', $1, 'mock-exam-1', 'mock_exam', $2, $3, 'submitted', now() - interval '1 hour'
         )`,
        [learner.id, REL_CCARF, NS_CCARF]
      );
      await pool.query(
        `INSERT INTO mock_results (
           attempt_id, learner_id, stable_form_id, form_id, attempt_kind,
           auto_submitted_on_expiry, overall_correct, overall_total,
           overall_accuracy_pct, domain_breakdown_json, scenario_breakdown_json,
           raised_task_statements_json, cleared_task_statements_json
         ) VALUES (
           'att_208_b3_ccarf_m1', $1, 'mock-exam-1', 'mock-exam-1', 'first_attempt',
           FALSE, 1, 3, 33.33, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb, '[]'::jsonb
         )`,
        [learner.id]
      );
      await pool.query(
        `INSERT INTO review_flags (
           learner_id, task_statement_id, topic_id, domain_id, status,
           last_correct, last_total, last_accuracy_pct,
           source_attempt_id, source_stable_form_id, raised_at, updated_at
         ) VALUES (
           $1, '1.1', 'topic-1-1', 'd1', 'open', 1, 3, 33.33,
           'att_208_b3_ccarf_m1', 'mock-exam-1', now() - interval '1 hour', now() - interval '1 hour'
         )`,
        [learner.id]
      );
      await pool.query(
        `INSERT INTO fix_rounds (
           id, learner_id, exam_id, source_attempt_id, source_kind, status,
           steps_json, current_index, created_at, updated_at
         ) VALUES (
           'fr_208_b3_ccarf', $1, 'ccar-f', 'att_208_b3_ccarf_m1', 'mock_exam', 'open',
           $2::jsonb, 0, now() - interval '30 minutes', now() - interval '30 minutes'
         )`,
        [
          learner.id,
          JSON.stringify([
            {
              lessonId: SHARED_LESSON_ID,
              beatId: 'beat_1_loop',
              stepNumber: 1,
              lessonTitle: 'How the agentic loop runs',
              stepTitle: 'Inspect stop_reason',
              href: `/lessons/${SHARED_LESSON_ID}?beat=beat_1_loop`,
              reviewedAt: null,
            },
          ]),
        ]
      );

      // 1. Absent releaseId (null-outline case) with examCode: 'demo-f' -> ZERO ccar-f leakage
      const missingRelHome = await getCourseHomeForLearner(pool, learner.id, {
        examCode: 'demo-f',
        releaseId: 'rel-does-not-exist-demof',
      });
      expect(missingRelHome.course.examCode).toBe('DEMO-F');
      expect(missingRelHome.examDomains).toHaveLength(8);
      expect(missingRelHome.openReviewFlags).toEqual([]);
      expect(missingRelHome.mockExams).toEqual([]);
      expect(missingRelHome.primaryAction.kind).not.toBe('fix_round');
      expect(missingRelHome.primaryAction.fixRoundId ?? null).toBeNull();
      expect(missingRelHome.primaryAction.kind).not.toBe('review_flag');

      const missingRelMocks = await getMockExamsIndexForLearner(pool, learner.id, {
        examCode: 'demo-f',
        releaseId: 'rel-does-not-exist-demof',
      });
      expect(missingRelMocks.mocks).toEqual([]);
      expect(missingRelMocks.readinessGaps.filter((g) => g.kind === 'open_review_flag')).toEqual(
        []
      );
      expect(missingRelMocks.readinessGaps.every((g) => g.domainId.startsWith('demof-'))).toBe(
        true
      );
      expect(JSON.stringify(missingRelMocks)).not.toContain('att_208_b3_ccarf_m1');

      const missingRelBriefing = await getMockExamBriefingForLearner(
        pool,
        learner.id,
        'mock-exam-1',
        {
          examCode: 'demo-f',
          releaseId: 'rel-does-not-exist-demof',
        }
      );
      expect(missingRelBriefing).toBeNull();

      // 2. Omitted releaseId while demo-f IS active -> resolves demo-f's active release, NOT ccar-f
      const omittedRelHome = await getCourseHomeForLearner(pool, learner.id, {
        examCode: 'demo-f',
      });
      expect(omittedRelHome.course.examCode).toBe('DEMO-F');
      expect(omittedRelHome.examDomains).toHaveLength(8);
      expect(omittedRelHome.openReviewFlags).toEqual([]);
      expect(omittedRelHome.primaryAction.kind).not.toBe('fix_round');
      expect(omittedRelHome.primaryAction.fixRoundId ?? null).toBeNull();
      expect(omittedRelHome.mockExams.map((m) => m.formId)).toEqual([
        'demof-mock-1',
        'demof-mock-2',
      ]);

      const omittedRelMocks = await getMockExamsIndexForLearner(pool, learner.id, {
        examCode: 'demo-f',
      });
      expect(omittedRelMocks.mocks.map((m) => m.formId)).toEqual(['demof-mock-1', 'demof-mock-2']);
      expect(omittedRelMocks.readinessGaps.filter((g) => g.kind === 'open_review_flag')).toEqual(
        []
      );

      const omittedRelBriefing = await getMockExamBriefingForLearner(
        pool,
        learner.id,
        'demof-mock-1',
        { examCode: 'demo-f' }
      );
      expect(omittedRelBriefing?.formId).toBe('demof-mock-1');
      expect(
        omittedRelBriefing?.readinessGaps.filter((g) => g.kind === 'open_review_flag')
      ).toEqual([]);

      // 3. Omitted releaseId while demo-f has NO active_release row -> still ZERO ccar-f fallback!
      const savedActive = await pool.query<{
        singleton_id: number;
        exam_id: string;
        content_release_id: string;
        pinecone_namespace: string;
        live_since: Date | null;
        activated_at: Date;
      }>(
        `SELECT singleton_id, exam_id, content_release_id, pinecone_namespace, live_since, activated_at
           FROM active_release
          WHERE exam_id = 'demo-f'`
      );
      try {
        await pool.query(`DELETE FROM active_release WHERE exam_id = 'demo-f'`);
        clearImmutableReleaseCachesForTests(pool);

        const noActiveHome = await getCourseHomeForLearner(pool, learner.id, {
          examCode: 'demo-f',
        });
        expect(noActiveHome.course.examCode).toBe('DEMO-F');
        expect(noActiveHome.examDomains).toHaveLength(8);
        expect(noActiveHome.openReviewFlags).toEqual([]);
        expect(noActiveHome.mockExams).toEqual([]);
        expect(noActiveHome.primaryAction.kind).not.toBe('fix_round');
        expect(noActiveHome.primaryAction.fixRoundId ?? null).toBeNull();
        expect(noActiveHome.primaryAction.kind).not.toBe('review_flag');

        const noActiveMocks = await getMockExamsIndexForLearner(pool, learner.id, {
          examCode: 'demo-f',
        });
        expect(noActiveMocks.mocks).toEqual([]);
        expect(
          noActiveMocks.readinessGaps.filter((g) => g.kind === 'open_review_flag')
        ).toEqual([]);
        expect(JSON.stringify(noActiveMocks)).not.toContain('mock-exam-1');

        const noActiveBriefing = await getMockExamBriefingForLearner(
          pool,
          learner.id,
          'mock-exam-1',
          { examCode: 'demo-f' }
        );
        expect(noActiveBriefing).toBeNull();
      } finally {
        for (const row of savedActive.rows) {
          await pool.query(
            `INSERT INTO active_release (
               singleton_id, exam_id, content_release_id, pinecone_namespace, live_since, activated_at
             )
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (exam_id) DO UPDATE
               SET content_release_id = EXCLUDED.content_release_id,
                   pinecone_namespace = EXCLUDED.pinecone_namespace,
                   live_since = EXCLUDED.live_since,
                   activated_at = EXCLUDED.activated_at`,
            [
              row.singleton_id,
              row.exam_id,
              row.content_release_id,
              row.pinecone_namespace,
              row.live_since,
              row.activated_at,
            ]
          );
        }
        clearImmutableReleaseCachesForTests(pool);
      }
    });
  });

  describe('4. Client exam forwarding across Lesson page, workspace client, keepalive sync, Config Inspector & Scenario Walkthrough', () => {
    it('passes resolved address exam from LessonPage into ProductionLessonWorkspace for both explicit ?exam= and default ccar-f routes', async () => {
      hoisted.cookiesMap.set(TEST_SESSION_COOKIE_NAME, previewLearnerToken);

      const demoElement = await LessonPage({
        params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
        searchParams: Promise.resolve({ exam: 'demo-f' }),
      });
      expect((demoElement as { props: Record<string, unknown> }).props.initialExam).toBe('demo-f');

      const defaultCcarElement = await LessonPage({
        params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
        searchParams: Promise.resolve({}),
      });
      expect((defaultCcarElement as { props: Record<string, unknown> }).props.initialExam).toBe(
        'ccar-f'
      );
    });

    it('includes exam in fetchLessonSessionOnce deduplication key and forwards exam on requestLessonSession, requestLinkedStep, flushSurfaceDraftKeepalive & runConfigValidationRpc', async () => {
      const calls: Array<{ url: string; init?: RequestInit }> = [];
      let releaseDemo!: () => void;
      let releaseCcar!: () => void;
      const demoGate = new Promise<void>((resolve) => {
        releaseDemo = resolve;
      });
      const ccarGate = new Promise<void>((resolve) => {
        releaseCcar = resolve;
      });

      const fetchStub = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, init });
        if (url.includes('exam=demo-f') && url.startsWith('/api/lesson/session')) {
          await demoGate;
        } else if (url.includes('exam=ccar-f') && url.startsWith('/api/lesson/session')) {
          await ccarGate;
        }
        return new Response(JSON.stringify({ ok: true, sessionId: 'sess_1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      });
      vi.stubGlobal('fetch', fetchStub);

      // Concurrent same-(lessonId, exam) calls deduplicate to 1 fetch; different exams stay separate
      const pDemo1 = fetchLessonSessionOnce(SHARED_LESSON_ID, false, { exam: 'demo-f' });
      const pDemo2 = fetchLessonSessionOnce(SHARED_LESSON_ID, false, { exam: 'demo-f' });
      const pCcar1 = fetchLessonSessionOnce(SHARED_LESSON_ID, false, { exam: 'ccar-f' });
      releaseDemo();
      releaseCcar();
      await Promise.all([pDemo1, pDemo2, pCcar1]);

      const sessionUrls = calls.map((c) => c.url);
      expect(sessionUrls.filter((u) => u.includes('exam=demo-f'))).toHaveLength(1);
      expect(sessionUrls.filter((u) => u.includes('exam=ccar-f'))).toHaveLength(1);

      // requestLessonSession forwards exam
      calls.length = 0;
      await requestLessonSession(SHARED_LESSON_ID, 'GET', { exam: 'demo-f' });
      expect(calls[0].url).toContain('exam=demo-f');

      // requestLinkedStep forwards exam to /api/lesson/progress
      calls.length = 0;
      await requestLinkedStep('sess_1', 1, 10, { exam: 'demo-f' });
      expect(calls[0].url).toBe('/api/lesson/progress');
      expect(JSON.parse(String(calls[0].init?.body))).toMatchObject({
        sessionId: 'sess_1',
        action: 'go_to_beat',
        beatIndex: 1,
        exam: 'demo-f',
      });

      // flushSurfaceDraftKeepalive forwards exam to PATCH /api/a2ui/surfaces/[surfaceId]/state
      calls.length = 0;
      await flushSurfaceDraftKeepalive({
        sessionId: 'sess_1',
        surfaceId: 'surf_1',
        expectedRevision: 1,
        patch: { notes: 'hello' },
        exam: 'demo-f',
      });
      expect(calls[0].url).toBe('/api/a2ui/surfaces/surf_1/state');
      expect(calls[0].init?.keepalive).toBe(true);
      expect(JSON.parse(String(calls[0].init?.body))).toMatchObject({
        sessionId: 'sess_1',
        expectedRevision: 1,
        exam: 'demo-f',
      });

      // runConfigValidationRpc forwards exam to POST /api/a2ui/rpc
      calls.length = 0;
      await runConfigValidationRpc({
        surfaceId: 'surf_cfg',
        validateArgs: {
          files: { settings_json: '{}' },
          activeFileId: 'settings_json',
        },
        resolveSessionId: async () => 'sess_1',
        exam: 'demo-f',
        fetchImpl: fetchStub as unknown as typeof fetch,
      });
      expect(calls[0].url).toBe('/api/a2ui/rpc');
      expect(JSON.parse(String(calls[0].init?.body))).toMatchObject({
        sessionId: 'sess_1',
        surfaceId: 'surf_cfg',
        fn: 'validateConfig',
        exam: 'demo-f',
      });

      // resolveWidgetExamParam prefers explicit callback exam and returns null when absent
      expect(resolveWidgetExamParam('  demo-f  ')).toBe('demo-f');
      expect(resolveWidgetExamParam(null)).toBeNull();

      vi.unstubAllGlobals();
    });

    it('forwards exam across all five Lesson work APIs in ProductionLessonWorkspace, ConfigInspector, and ScenarioWalkthrough', () => {
      const workspaceSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'src/components/lesson/ProductionLessonWorkspace.tsx'),
        'utf8'
      );
      const configInspectorSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'src/components/a2ui/widgets/ConfigInspector.tsx'),
        'utf8'
      );
      const scenarioSrc = fs.readFileSync(
        path.join(REPO_ROOT, 'src/components/a2ui/widgets/ScenarioWalkthrough.tsx'),
        'utf8'
      );

      // Workspace passes exam to flushSurfaceDraftKeepalive (both call sites), every
      // requestLessonSession(...) call (including handleRefreshSurfaceState), and widgetCallbacks
      const keepaliveMatches = workspaceSrc.match(/flushSurfaceDraftKeepalive\(\{[\s\S]*?\}\)/g) ?? [];
      expect(keepaliveMatches.length).toBeGreaterThanOrEqual(2);
      for (const call of keepaliveMatches) {
        expect(call).toContain('exam: initialExam');
      }
      const requestSessionMatches =
        workspaceSrc.match(/requestLessonSession\([\s\S]*?\)/g) ?? [];
      expect(requestSessionMatches.length).toBeGreaterThanOrEqual(3);
      for (const call of requestSessionMatches) {
        expect(call).toMatch(/exam:\s*(?:initialExam|options\?\.exam)/);
      }
      const refreshSurfaceBlock = workspaceSrc.match(
        /const handleRefreshSurfaceState = useCallback\([\s\S]*?\n    \},\n    \[([^\]]*)\]\n  \);/
      );
      expect(refreshSurfaceBlock).not.toBeNull();
      expect(refreshSurfaceBlock![0]).toContain('exam: initialExam');
      expect(refreshSurfaceBlock![1]).toContain('initialExam');
      expect(workspaceSrc).toContain('exam: initialExam,');

      // ConfigInspector forwards resolved exam on both /api/lesson/session and /api/a2ui/rpc
      expect(configInspectorSrc).toContain('resolveWidgetExamParam(callbacks.exam)');
      expect(configInspectorSrc).toContain('&exam=${encodeURIComponent(exam)}');
      expect(configInspectorSrc).toContain('...(exam ? { exam } : {})');

      // ScenarioWalkthrough forwards resolved exam on /api/lesson/session and both commit/reset /api/a2ui/rpc fallbacks
      expect(scenarioSrc).toContain('resolveWidgetExamParam(callbacks.exam)');
      expect(scenarioSrc).toContain('&exam=${encodeURIComponent(exam)}');
      const scenarioExamForwards = scenarioSrc.match(/\.\.\.\(exam \? \{ exam \} : \{\}\)/g) ?? [];
      expect(scenarioExamForwards.length).toBe(2);
    });
  });
});
