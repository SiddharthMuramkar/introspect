import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

class RedirectSignal extends Error {
  readonly location: string;
  constructor(location: string) {
    super(`NEXT_REDIRECT:${location}`);
    this.location = location;
  }
}

const ssrHoisted = vi.hoisted(() => ({
  currentLearner: null as {
    learnerId: string;
    workosUserId: string;
    userId: string;
    email: string | null;
    authMethod: 'cookie';
    sessionId: string | null;
    isGuest: boolean;
    canOpenHiddenCourses: boolean;
    chosenExamId: string | null;
  } | null,
  cookieMap: new Map<string, string>(),
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = ssrHoisted.cookieMap.get(name);
      return value !== undefined ? { name, value } : undefined;
    },
  }),
}));

vi.mock('next/navigation', () => ({
  redirect: (location: string) => {
    throw new RedirectSignal(location);
  },
  usePathname: () => '/questions',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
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

vi.mock('@/lib/auth/session', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/session')>('@/lib/auth/session');
  return {
    ...actual,
    getCurrentLearner: async () => ssrHoisted.currentLearner,
  };
});

import RecallQuestionsPage from '@/app/questions/page';
import { GET as courseHomeGet } from '@/app/api/course/home/route';
import { POST as a2uiRpcPost } from '@/app/api/a2ui/rpc/route';
import { PATCH as surfaceStatePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import {
  GET as recallSessionGet,
  POST as recallSessionPost,
} from '@/app/api/recall/session/route';
import { POST as recallSkipPost } from '@/app/api/recall/skip/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { POST as tutorStopPost } from '@/app/api/tutor/stop/route';
import { getDefaultCcarFContract } from '@/lib/content/exam-contracts';
import { openExams, type ExamViewer } from '@/lib/content/exam-visibility';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import { storeStepSources } from '@/lib/content/step-sources';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool, withTransaction } from '@/lib/db/pool';
import { admitTutorTurn } from '@/lib/db/tutor-sessions';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  RECALL_DAILY_SESSION_CONFLICT_ERROR_CODE,
  RECALL_DAILY_SESSION_CONFLICT_MESSAGE,
  RecallDailySessionConflictError,
  getCourseHomeRecallSummary,
  getOrCreateDailyRecallSession,
  getRecallQuestionContextForTutor,
  recordLessonFinishedInTx,
  recordLessonQuizMiss,
  recordRecallSurfaceAnswer,
  skipRecallForToday,
} from '@/lib/recall/service';
import {
  TEST_SESSION_COOKIE_NAME,
  createFixedClock,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setDeterministicShuffleForTests,
  setLithosAdapter,
  setPineconeAdapter,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3209';

const REL_CCARF = 'rel-209-ccarf-v1';
const NS_CCARF = 'ns-209-ccarf-v1';

const REL_DEMOF = 'rel-209-demof-v1';
const NS_DEMOF = 'ns-209-demof-v1';

const HOME_GUIDE_URL = getDefaultCcarFContract().guide.url;
const HOME_GUIDE_SLUG = getDefaultCcarFContract().guide.docSlug;

const SHARED_LESSON_1 = 'topic-1-1-lesson-1';
const SHARED_LESSON_2 = 'topic-1-2-lesson-1';
const CCARF_OWN_LESSONS = [
  'topic-2-1-lesson-1',
  'topic-2-2-lesson-1',
  'topic-3-1-lesson-1',
  'topic-3-2-lesson-1',
  'topic-4-1-lesson-1',
] as const;
const DEMOF_OWN_LESSONS = [
  'demof-topic-1-1-lesson-1',
  'demof-topic-1-2-lesson-1',
  'demof-topic-2-1-lesson-1',
  'demof-topic-2-2-lesson-1',
  'demof-topic-3-1-lesson-1',
  'demof-topic-3-2-lesson-1',
] as const;

interface SeedLessonSpec {
  lessonId: string;
  topicId: string;
  domainId: string;
  displayOrder: number;
  title: string;
  beatId: string;
  quizAssetId: string;
  twinAssetId: string;
  extraTwinAssetId?: string;
  extraQuizAssetId?: string;
  homeExamId?: string | null;
  courseFitJson?: Record<string, unknown> | null;
  checkedFacts?: Array<{
    id: string;
    wrong_belief: string;
    fact: string;
    sources: string[];
    official_url?: string;
    steps: string[];
  }>;
  sourceRefs?: Array<{ ref_type: string; ref_value: string; scope_constraint: string }>;
  targetConcept?: string;
  checkGoal?: string;
  examTraps?: string[];
}

function makeConceptCheckAsset(params: {
  assetId: string;
  lessonId: string;
  beatId: string;
  twinOfAssetId?: string;
  prompt: string;
  correctOptionId: string;
  sourceRefs?: Array<{ ref_type: string; ref_value: string; scope_constraint: string }>;
}) {
  return {
    asset_id: params.assetId,
    lesson_id: params.lessonId,
    widget_kind: 'concept_check',
    title: `Check ${params.assetId}`,
    check_id: `chk_${params.assetId}`,
    check_kind: 'single_choice',
    covers_beat_id: params.beatId,
    ...(params.twinOfAssetId ? { twin_of_asset_id: params.twinOfAssetId } : {}),
    task_statement_ids: ['1.1'],
    source_refs: params.sourceRefs ?? [
      { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
    ],
    tutor_notes: `Author tutor notes for ${params.assetId}.`,
    prompt_markdown: params.prompt,
    options: [
      { option_id: params.correctOptionId, label: 'Correct structured option', detail: 'Right' },
      { option_id: `${params.correctOptionId}_d1`, label: 'Distractor 1', detail: 'Wrong 1' },
      { option_id: `${params.correctOptionId}_d2`, label: 'Distractor 2', detail: 'Wrong 2' },
      { option_id: `${params.correctOptionId}_d3`, label: 'Distractor 3', detail: 'Wrong 3' },
    ],
    server_only: {
      correct_option_ids: [params.correctOptionId],
      per_option_rationales: {
        [params.correctOptionId]: 'Right rationale.',
        [`${params.correctOptionId}_d1`]: 'Wrong 1.',
        [`${params.correctOptionId}_d2`]: 'Wrong 2.',
        [`${params.correctOptionId}_d3`]: 'Wrong 3.',
      },
      explanation_summary: 'Structured summary explanation.',
      grading_source_refs: [
        { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
      ],
    },
  };
}

function sha256(val: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(val)).digest('hex');
}

async function seedExamRelease(
  pool: Pool,
  params: {
    releaseId: string;
    examId: 'ccar-f' | 'demo-f';
    namespace: string;
    activeRowId: number;
    liveSince: Date | null;
    courseId: string;
    courseTitle: string;
    examCodeLabel: string;
    examGuideVersion: string;
    lessons: SeedLessonSpec[];
  }
): Promise<void> {
  await pool.query(
    `INSERT INTO content_releases (
       id, exam_id, manifest_hash, version_label, status, manifest_json
     )
     VALUES ($1, $2, $3, $4, 'published', '{}'::jsonb)
     ON CONFLICT (id) DO NOTHING`,
    [params.releaseId, params.examId, `hash_${params.releaseId}`, params.releaseId]
  );

  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
     VALUES ($1, $2, $3)
     ON CONFLICT (content_release_id, pinecone_namespace) DO NOTHING`,
    [params.releaseId, params.namespace, `cv_${params.releaseId}`]
  );

  await pool.query(
    `INSERT INTO courses (
       content_release_id, course_id, title, exam_code, exam_guide_version, summary, metadata_json
     )
     VALUES ($1, $2, $3, $4, $5, 'Summary', '{}'::jsonb)
     ON CONFLICT (content_release_id, course_id) DO NOTHING`,
    [
      params.releaseId,
      params.courseId,
      params.courseTitle,
      params.examCodeLabel,
      params.examGuideVersion,
    ]
  );

  const seenDomains = new Set<string>();
  const seenTopics = new Set<string>();
  let domainOrder = 1;
  let topicOrder = 1;

  for (const spec of params.lessons) {
    if (!seenDomains.has(spec.domainId)) {
      seenDomains.add(spec.domainId);
      await pool.query(
        `INSERT INTO exam_domains (
           content_release_id, domain_id, course_id, title, weight_percent, display_order
         )
         VALUES ($1, $2, $3, $4, 50, $5)
         ON CONFLICT (content_release_id, domain_id) DO NOTHING`,
        [params.releaseId, spec.domainId, params.courseId, `Domain ${spec.domainId}`, domainOrder++]
      );
    }

    if (!seenTopics.has(spec.topicId)) {
      seenTopics.add(spec.topicId);
      await pool.query(
        `INSERT INTO topics (
           content_release_id, topic_id, domain_id, title, summary, display_order
         )
         VALUES ($1, $2, $3, $4, 'Topic summary', $5)
         ON CONFLICT (content_release_id, topic_id) DO NOTHING`,
        [params.releaseId, spec.topicId, spec.domainId, `Topic ${spec.topicId}`, topicOrder++]
      );
    }

    const quizAssetIds = [
      spec.quizAssetId,
      ...(spec.extraQuizAssetId ? [spec.extraQuizAssetId] : []),
    ];
    const blueprint = {
      lesson_id: spec.lessonId,
      title: spec.title,
      learner_title: spec.title,
      summary: `Summary for ${spec.title}`,
      task_statement_ids: ['1.1'],
      estimated_minutes: 5,
      quiz_asset_ids: quizAssetIds,
      teaching_beats: [
        {
          beat_id: spec.beatId,
          title: `Step for ${spec.lessonId}`,
          target_concept: spec.targetConcept ?? `Target concept for ${spec.lessonId}`,
          check_goal: spec.checkGoal ?? `Check goal for ${spec.lessonId}`,
          exam_traps: spec.examTraps ?? [`Trap for ${spec.lessonId}`],
          learner: {
            title: `Step for ${spec.lessonId}`,
            explain: `Explain ${spec.lessonId}`,
            try_it: 'Try it',
            opener: 'Opener',
            starters: ['Starter'],
          },
          source_refs: spec.sourceRefs ?? [
            { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
          ],
        },
      ],
      ...(spec.checkedFacts ? { checked_facts: spec.checkedFacts } : {}),
    };

    await pool.query(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug, display_order,
         is_lab, blueprint_json, content_sha256, home_exam_id, course_fit_json
       )
       VALUES ($1, $2, $3, $4, $5, $6, FALSE, $7::jsonb, $8, $9, $10::jsonb)
       ON CONFLICT (content_release_id, lesson_id) DO UPDATE
         SET blueprint_json = EXCLUDED.blueprint_json,
             content_sha256 = EXCLUDED.content_sha256,
             home_exam_id = EXCLUDED.home_exam_id,
             course_fit_json = EXCLUDED.course_fit_json`,
      [
        params.releaseId,
        spec.lessonId,
        spec.topicId,
        spec.title,
        spec.lessonId,
        spec.displayOrder,
        JSON.stringify(blueprint),
        sha256(blueprint),
        spec.homeExamId ?? null,
        spec.courseFitJson ? JSON.stringify(spec.courseFitJson) : null,
      ]
    );

    const assetsToInsert = [
      makeConceptCheckAsset({
        assetId: spec.quizAssetId,
        lessonId: spec.lessonId,
        beatId: spec.beatId,
        prompt: `Parent quiz prompt for ${spec.lessonId}`,
        correctOptionId: `opt_${spec.quizAssetId}_ok`,
        sourceRefs: spec.sourceRefs,
      }),
      makeConceptCheckAsset({
        assetId: spec.twinAssetId,
        lessonId: spec.lessonId,
        beatId: spec.beatId,
        twinOfAssetId: spec.quizAssetId,
        prompt: `Recall twin prompt for ${spec.lessonId} (${spec.twinAssetId})`,
        correctOptionId: `opt_${spec.twinAssetId}_ok`,
        sourceRefs: spec.sourceRefs,
      }),
    ];
    if (spec.extraQuizAssetId && spec.extraTwinAssetId) {
      assetsToInsert.push(
        makeConceptCheckAsset({
          assetId: spec.extraQuizAssetId,
          lessonId: spec.lessonId,
          beatId: spec.beatId,
          prompt: `Extra parent quiz prompt for ${spec.lessonId}`,
          correctOptionId: `opt_${spec.extraQuizAssetId}_ok`,
          sourceRefs: spec.sourceRefs,
        }),
        makeConceptCheckAsset({
          assetId: spec.extraTwinAssetId,
          lessonId: spec.lessonId,
          beatId: spec.beatId,
          twinOfAssetId: spec.extraQuizAssetId,
          prompt: `Extra recall twin prompt for ${spec.lessonId}`,
          correctOptionId: `opt_${spec.extraTwinAssetId}_ok`,
          sourceRefs: spec.sourceRefs,
        })
      );
    }

    for (let i = 0; i < assetsToInsert.length; i += 1) {
      const asset = assetsToInsert[i];
      await pool.query(
        `INSERT INTO lesson_assets (
           content_release_id, asset_id, lesson_id, widget_kind, title,
           display_order, content_sha256, asset_json
         )
         VALUES ($1, $2, $3, 'concept_check', $4, $5, $6, $7::jsonb)
         ON CONFLICT (content_release_id, asset_id) DO UPDATE
           SET title = EXCLUDED.title,
               asset_json = EXCLUDED.asset_json,
               content_sha256 = EXCLUDED.content_sha256`,
        [
          params.releaseId,
          asset.asset_id,
          spec.lessonId,
          asset.title,
          i,
          sha256(asset),
          JSON.stringify(asset),
        ]
      );
    }
  }

  await pool.query(
    `INSERT INTO active_release (
       singleton_id, exam_id, content_release_id, pinecone_namespace, live_since, activated_at
     )
     VALUES ($1, $2, $3, $4, $5, NOW())
     ON CONFLICT (exam_id) DO UPDATE
       SET content_release_id = EXCLUDED.content_release_id,
           pinecone_namespace = EXCLUDED.pinecone_namespace,
           live_since = EXCLUDED.live_since,
           activated_at = NOW()`,
    [params.activeRowId, params.examId, params.releaseId, params.namespace, params.liveSince]
  );
}

async function seedTwoExams(pool: Pool, options?: { demoLive?: boolean }): Promise<void> {
  const ccarfSpecs: SeedLessonSpec[] = [
    {
      lessonId: SHARED_LESSON_1,
      topicId: 'topic-1-1',
      domainId: 'd1',
      displayOrder: 1,
      title: 'Shared Loop Lesson',
      beatId: 'beat_1_shared_loop',
      quizAssetId: 'asset_shared_1_q1',
      twinAssetId: 'asset_shared_1_twin_1',
      extraQuizAssetId: 'asset_shared_1_q2',
      extraTwinAssetId: 'asset_shared_1_twin_2',
      checkedFacts: [
        {
          id: 'cf_shared_home_fact',
          wrong_belief: 'Home wrong belief',
          fact: 'HOME_ORIGINAL_FACT_PHRASE for Architect Foundations',
          sources: [`${HOME_GUIDE_SLUG}#d1-1-1`, 'agent-sdk/agent-loop#stop-reasons'],
          official_url: HOME_GUIDE_URL,
          steps: ['beat_1_shared_loop'],
        },
      ],
      sourceRefs: [
        { ref_type: 'section_key', ref_value: `${HOME_GUIDE_SLUG}#d1-1-1`, scope_constraint: 'standard' },
        { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
      ],
      targetConcept: 'HOME_TARGET_CONCEPT_ORIGINAL',
      checkGoal: 'HOME_CHECK_GOAL_ORIGINAL',
      examTraps: ['HOME_TRAP_ORIGINAL'],
    },
    {
      lessonId: SHARED_LESSON_2,
      topicId: 'topic-1-2',
      domainId: 'd1',
      displayOrder: 2,
      title: 'Shared Tool Lesson',
      beatId: 'beat_1_shared_tool',
      quizAssetId: 'asset_shared_2_q1',
      twinAssetId: 'asset_shared_2_twin_1',
    },
    ...CCARF_OWN_LESSONS.map((lessonId, idx) => ({
      lessonId,
      topicId: `topic-ccarf-${idx + 1}`,
      domainId: 'd2',
      displayOrder: 10 + idx,
      title: `Architect Own Lesson ${idx + 1}`,
      beatId: `beat_1_ccarf_${idx + 1}`,
      quizAssetId: `asset_ccarf_${idx + 1}_q1`,
      twinAssetId: `asset_ccarf_${idx + 1}_twin_1`,
    })),
  ];

  const demofSpecs: SeedLessonSpec[] = [
    {
      lessonId: SHARED_LESSON_1,
      topicId: 'demof-topic-shared',
      domainId: 'demof-d1',
      displayOrder: 1,
      title: 'Shared Loop Lesson',
      beatId: 'beat_1_shared_loop',
      quizAssetId: 'asset_shared_1_q1',
      twinAssetId: 'asset_shared_1_twin_1',
      extraQuizAssetId: 'asset_shared_1_q2',
      extraTwinAssetId: 'asset_shared_1_twin_2',
      homeExamId: 'ccar-f',
      courseFitJson: {
        skills: ['1.1'],
        sentences: [
          {
            fact: 'cf_shared_home_fact',
            this_exam_says: 'DEMOF_REPLACED_FACT_PHRASE for Demo Foundations',
          },
          {
            step: 'beat_1_shared_loop',
            field: 'target_concept',
            home_says: 'HOME_TARGET_CONCEPT_ORIGINAL',
            this_exam_says: 'DEMOF_REPLACED_TARGET_CONCEPT',
          },
          {
            step: 'beat_1_shared_loop',
            field: 'exam_traps',
            home_says: 'HOME_TRAP_ORIGINAL',
            this_exam_says: 'DEMOF_REPLACED_EXAM_TRAP',
          },
        ],
      },
      checkedFacts: [
        {
          id: 'cf_shared_home_fact',
          wrong_belief: 'Home wrong belief',
          fact: 'HOME_ORIGINAL_FACT_PHRASE for Architect Foundations',
          sources: [`${HOME_GUIDE_SLUG}#d1-1-1`, 'agent-sdk/agent-loop#stop-reasons'],
          official_url: HOME_GUIDE_URL,
          steps: ['beat_1_shared_loop'],
        },
      ],
      sourceRefs: [
        { ref_type: 'section_key', ref_value: `${HOME_GUIDE_SLUG}#d1-1-1`, scope_constraint: 'standard' },
        { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
      ],
      targetConcept: 'HOME_TARGET_CONCEPT_ORIGINAL',
      checkGoal: 'HOME_CHECK_GOAL_ORIGINAL',
      examTraps: ['HOME_TRAP_ORIGINAL'],
    },
    {
      lessonId: SHARED_LESSON_2,
      topicId: 'demof-topic-shared',
      domainId: 'demof-d1',
      displayOrder: 2,
      title: 'Shared Tool Lesson',
      beatId: 'beat_1_shared_tool',
      quizAssetId: 'asset_shared_2_q1',
      twinAssetId: 'asset_shared_2_twin_1',
      homeExamId: 'ccar-f',
      courseFitJson: {
        skills: ['1.1'],
        sentences: [],
      },
    },
    ...DEMOF_OWN_LESSONS.map((lessonId, idx) => ({
      lessonId,
      topicId: `demof-topic-own-${idx + 1}`,
      domainId: 'demof-d2',
      displayOrder: 10 + idx,
      title: `Demo Own Lesson ${idx + 1}`,
      beatId: `beat_1_demof_${idx + 1}`,
      quizAssetId: `asset_demof_${idx + 1}_q1`,
      twinAssetId: `asset_demof_${idx + 1}_twin_1`,
    })),
  ];

  await seedExamRelease(pool, {
    releaseId: REL_CCARF,
    examId: 'ccar-f',
    namespace: NS_CCARF,
    activeRowId: 1,
    liveSince: new Date('2026-01-01T00:00:00.000Z'),
    courseId: 'course-ccar-f',
    courseTitle: 'Claude Certified Architect – Foundations',
    examCodeLabel: 'CCA-F',
    examGuideVersion: '1.2',
    lessons: ccarfSpecs,
  });

  await seedExamRelease(pool, {
    releaseId: REL_DEMOF,
    examId: 'demo-f',
    namespace: NS_DEMOF,
    activeRowId: 2,
    liveSince: options?.demoLive === false ? null : new Date('2026-01-02T00:00:00.000Z'),
    courseId: 'course-demo-f',
    courseTitle: 'Demo Foundations',
    examCodeLabel: 'DEMO-F',
    examGuideVersion: '1.0',
    lessons: demofSpecs,
  });
}

async function createLearner(
  pool: Pool,
  tag: string,
  opts?: { canOpenHiddenCourses?: boolean; chosenExamId?: string | null }
) {
  const row = await upsertLearnerByWorkOsUserId(
    `wos_209_${tag}_${crypto.randomUUID().slice(0, 8)}`,
    `${tag}@example.com`
  );
  await pool.query(
    `UPDATE learners
        SET can_open_hidden_courses = $2,
            chosen_exam_id = $3
      WHERE id = $1`,
    [row.id, Boolean(opts?.canOpenHiddenCourses), opts?.chosenExamId ?? null]
  );
  const viewer: ExamViewer = {
    learnerId: row.id,
    isGuest: false,
    canOpenHiddenCourses: Boolean(opts?.canOpenHiddenCourses),
  };
  const token = mintTestSessionToken({ workosUserId: row.workosUserId, email: row.email });
  return { row, viewer, token };
}

function makeAuthedRequest(
  pathWithQuery: string,
  token: string,
  options?: { method?: string; body?: unknown; rawBody?: string }
): Request {
  const method = options?.method ?? 'GET';
  const headers: Record<string, string> = {
    origin: APP_ORIGIN,
    cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
  };
  let body: string | undefined;
  if (options?.rawBody !== undefined) {
    body = options.rawBody;
    if (options.rawBody.length > 0) {
      headers['content-type'] = 'application/json';
    }
  } else if (options?.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  return new Request(`${APP_ORIGIN}${pathWithQuery}`, {
    method,
    headers,
    ...(body !== undefined ? { body } : {}),
  });
}

async function setDemoLiveSince(pool: Pool, liveSince: Date | null): Promise<void> {
  await pool.query(
    `UPDATE active_release SET live_since = $1, activated_at = NOW() WHERE exam_id = 'demo-f'`,
    [liveSince]
  );
}

describe('Ticket #209 — Pre-#219 legacy constraint conflict handling (pinned to 0001–0036)', () => {
  let testDb: IsolatedTestDatabase;
  let pre0037MigrationsDir: string;
  let prevDbUrl: string | undefined;
  let prevDbUnpooled: string | undefined;
  let prevAppOrigin: string | undefined;

  beforeAll(async () => {
    prevDbUrl = process.env.DATABASE_URL;
    prevDbUnpooled = process.env.DATABASE_URL_UNPOOLED;
    prevAppOrigin = process.env.APP_ORIGIN;

    const migrationsRoot = path.resolve(process.cwd(), 'migrations');
    pre0037MigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-209-pre-0037-'));
    const files = (await fs.readdir(migrationsRoot)).filter(
      (name) => name.endsWith('.sql') && name <= '0036_exam_scoped_daily_recall.sql'
    );
    for (const name of files) {
      await fs.copyFile(path.join(migrationsRoot, name), path.join(pre0037MigrationsDir, name));
    }

    testDb = await createIsolatedTestDatabase('recall_209_pre219');
    process.env.DATABASE_URL = testDb.connectionString;
    process.env.DATABASE_URL_UNPOOLED = testDb.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await closeDbPools();
    await runMigrations({
      connectionString: testDb.connectionString,
      migrationsDir: pre0037MigrationsDir,
    });

    const pool = await getDbPool();
    clearImmutableReleaseCachesForTests(pool);
    await seedTwoExams(pool, { demoLive: true });
    setDeterministicShuffleForTests(true);
  }, 60_000);

  afterEach(() => {
    resetAllTestAdapters();
    setDeterministicShuffleForTests(true);
    ssrHoisted.currentLearner = null;
    ssrHoisted.cookieMap.clear();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevDbUrl;
    process.env.DATABASE_URL_UNPOOLED = prevDbUnpooled;
    process.env.APP_ORIGIN = prevAppOrigin;
    await testDb.drop();
    await fs.rm(pre0037MigrationsDir, { recursive: true, force: true });
  });

  it('rolls back cleanly with RecallDailySessionConflictError (0 orphaned rows), returns HTTP 409 from GET /api/recall/session, and renders non-crashing /questions conflict view without naming the other exam', async () => {
    const pool = await getDbPool();
    const { row: learner, viewer, token } = await createLearner(pool, 'pre219_conflict');
    const clock = createFixedClock('2026-06-10T14:00:00.000Z');
    setServerClock(clock);

    // Queue 1 own miss in ccar-f and 1 own miss in demo-f
    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: CCARF_OWN_LESSONS[0],
      beatId: 'beat_1_ccarf_1',
      quizAssetId: 'asset_ccarf_1_q1',
      now: clock.now(),
    });
    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: DEMOF_OWN_LESSONS[0],
      beatId: 'beat_1_demof_1',
      quizAssetId: 'asset_demof_1_q1',
      now: clock.now(),
    });

    clock.set('2026-06-11T14:00:00.000Z');
    const open = await openExams(viewer, pool);
    expect(open.map((e) => e.examCode).sort()).toEqual(['ccar-f', 'demo-f']);

    // Open ccar-f daily set today
    const ccarfSession = await getOrCreateDailyRecallSession({
      learnerId: learner.id,
      examId: 'ccar-f',
      openExams: open,
      viewer,
      now: clock.now(),
    });
    expect(ccarfSession).not.toBeNull();
    expect(ccarfSession!.examId).toBe('ccar-f');

    const beforeTutorCount = Number(
      (
        await dbQuery<{ c: string }>(
          `SELECT COUNT(*)::text AS c FROM tutor_sessions WHERE learner_id = $1 AND session_kind = 'recall'`,
          [learner.id]
        )
      ).rows[0].c
    );
    const beforeSurfaceCount = Number(
      (
        await dbQuery<{ c: string }>(
          `SELECT COUNT(*)::text AS c
             FROM surfaces s
             JOIN tutor_sessions ts ON ts.id = s.session_id
            WHERE ts.learner_id = $1`,
          [learner.id]
        )
      ).rows[0].c
    );

    // 1. Direct service call on Exam B hits legacy uq_tutor_sessions_learner_recall_date -> clean rollback + typed error
    await expect(
      getOrCreateDailyRecallSession({
        learnerId: learner.id,
        examId: 'demo-f',
        openExams: open,
        viewer,
        now: clock.now(),
      })
    ).rejects.toBeInstanceOf(RecallDailySessionConflictError);

    const afterTutorCount = Number(
      (
        await dbQuery<{ c: string }>(
          `SELECT COUNT(*)::text AS c FROM tutor_sessions WHERE learner_id = $1 AND session_kind = 'recall'`,
          [learner.id]
        )
      ).rows[0].c
    );
    const afterSurfaceCount = Number(
      (
        await dbQuery<{ c: string }>(
          `SELECT COUNT(*)::text AS c
             FROM surfaces s
             JOIN tutor_sessions ts ON ts.id = s.session_id
            WHERE ts.learner_id = $1`,
          [learner.id]
        )
      ).rows[0].c
    );
    expect(afterTutorCount).toBe(beforeTutorCount);
    expect(afterSurfaceCount).toBe(beforeSurfaceCount);

    // 2. GET /api/recall/session?exam=demo-f returns HTTP 409 (not 500) and never names the other exam
    const apiRes = await recallSessionGet(makeAuthedRequest('/api/recall/session?exam=demo-f', token));
    expect(apiRes.status).toBe(409);
    const apiJson = (await apiRes.json()) as { error: string; message: string };
    expect(apiJson.error).toBe(RECALL_DAILY_SESSION_CONFLICT_ERROR_CODE);
    expect(apiJson.message).toBe(RECALL_DAILY_SESSION_CONFLICT_MESSAGE);
    expect(apiJson.message.toLowerCase()).not.toContain('architect');
    expect(apiJson.message.toLowerCase()).not.toContain('ccar-f');
    expect(apiJson.message.toLowerCase()).not.toContain('cca-f');

    // 3. /questions?exam=demo-f SSR renders non-crashing conflict view with TopNav, panel, btn-secondary,
    //    exact heading & copy, Back to course -> /course?exam=demo-f, and zero redirect loop
    ssrHoisted.currentLearner = {
      learnerId: learner.id,
      workosUserId: learner.workosUserId,
      userId: learner.id,
      email: learner.email,
      authMethod: 'cookie',
      sessionId: 'sess_pre219',
      isGuest: false,
      canOpenHiddenCourses: false,
      chosenExamId: null,
    };
    const conflictElement = await RecallQuestionsPage({
      searchParams: Promise.resolve({ exam: 'demo-f' }),
    });
    const html = renderToStaticMarkup(conflictElement);
    expect(html).toContain('Questions from earlier lessons');
    expect(html).toContain('panel');
    expect(html).toContain('btn-secondary');
    expect(html).toContain('Another course&#x27;s daily questions are already open for today.');
    expect(html).toContain('Come back tomorrow, or return to your course.');
    expect(html).toContain('Back to course');
    expect(html).toContain('href="/course?exam=demo-f"');
    expect(html).toContain(learner.email!);
    // Conflict body (<main>) never names the other exam; #account-menu carries the #223 open-exam switcher.
    const mainMatch = html.match(/<main\b[^>]*>[\s\S]*?<\/main>/);
    expect(mainMatch).not.toBeNull();
    expect(mainMatch![0].toLowerCase()).not.toContain('architect');
    expect(mainMatch![0].toLowerCase()).not.toContain('ccar-f');
    expect(html).toContain('aria-label="Your exam"');

    // 4. Also verify rollback when hitting recall_daily_sessions_learner_id_local_date_key specifically
    //    (after dropping ONLY uq_tutor_sessions_learner_recall_date on this isolated pre-#219 test DB):
    //    both the newly inserted tutor_sessions row AND its surfaces MUST roll back cleanly!
    await pool.query(`DROP INDEX uq_tutor_sessions_learner_recall_date`);
    await expect(
      getOrCreateDailyRecallSession({
        learnerId: learner.id,
        examId: 'demo-f',
        openExams: open,
        viewer,
        now: clock.now(),
      })
    ).rejects.toMatchObject({
      name: 'RecallDailySessionConflictError',
      code: RECALL_DAILY_SESSION_CONFLICT_ERROR_CODE,
      constraint: 'recall_daily_sessions_learner_id_local_date_key',
    });

    const afterSecondConstraintTutorCount = Number(
      (
        await dbQuery<{ c: string }>(
          `SELECT COUNT(*)::text AS c FROM tutor_sessions WHERE learner_id = $1 AND session_kind = 'recall'`,
          [learner.id]
        )
      ).rows[0].c
    );
    const afterSecondConstraintSurfaceCount = Number(
      (
        await dbQuery<{ c: string }>(
          `SELECT COUNT(*)::text AS c
             FROM surfaces s
             JOIN tutor_sessions ts ON ts.id = s.session_id
            WHERE ts.learner_id = $1`,
          [learner.id]
        )
      ).rows[0].c
    );
    expect(afterSecondConstraintTutorCount).toBe(beforeTutorCount);
    expect(afterSecondConstraintSurfaceCount).toBe(beforeSurfaceCount);
  });
});

describe('Ticket #209 — Exam-scoped daily recall sets, Skip today, routes, and Exam B Tutor (migrated DB 0001–0037)', () => {
  let testDb: IsolatedTestDatabase;
  let prevDbUrl: string | undefined;
  let prevDbUnpooled: string | undefined;
  let prevAppOrigin: string | undefined;

  beforeAll(async () => {
    prevDbUrl = process.env.DATABASE_URL;
    prevDbUnpooled = process.env.DATABASE_URL_UNPOOLED;
    prevAppOrigin = process.env.APP_ORIGIN;

    testDb = await createIsolatedTestDatabase('recall_209_multiexam');
    process.env.DATABASE_URL = testDb.connectionString;
    process.env.DATABASE_URL_UNPOOLED = testDb.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await closeDbPools();
    await runMigrations({ connectionString: testDb.connectionString });

    const pool = await getDbPool();
    clearImmutableReleaseCachesForTests(pool);

    await seedTwoExams(pool, { demoLive: true });
    setDeterministicShuffleForTests(true);
  }, 60_000);

  afterEach(async () => {
    resetAllTestAdapters();
    setDeterministicShuffleForTests(true);
    ssrHoisted.currentLearner = null;
    ssrHoisted.cookieMap.clear();
    const pool = await getDbPool();
    await setDemoLiveSince(pool, new Date('2026-01-02T00:00:00.000Z'));
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevDbUrl;
    process.env.DATABASE_URL_UNPOOLED = prevDbUnpooled;
    process.env.APP_ORIGIN = prevAppOrigin;
    await testDb.drop();
  });

  it('caps each exam at 5/day (10 across two open exams), enforces strict ordering (ignoring lessonCurriculumOrder), and matches Course count with /questions', async () => {
    const pool = await getDbPool();
    const { row: learner, viewer } = await createLearner(pool, 'cap_and_order');
    const clock = createFixedClock('2026-06-01T10:00:00.000Z');
    setServerClock(clock);

    // Finish a mistake-free lesson (lower curriculum order) 7+ days before review day -> lesson_review
    await withTransaction((client) =>
      recordLessonFinishedInTx(client, {
        learnerId: learner.id,
        lessonId: SHARED_LESSON_2,
        now: new Date('2026-06-01T10:00:00.000Z'),
      })
    );

    // Queue 5 ccar-f own misses in REVERSE display_order with explicit queued_at timestamps
    for (let i = 0; i < CCARF_OWN_LESSONS.length; i += 1) {
      const idx = CCARF_OWN_LESSONS.length - 1 - i; // reverse curriculum order
      await recordLessonQuizMiss({
        learnerId: learner.id,
        lessonId: CCARF_OWN_LESSONS[idx],
        beatId: `beat_1_ccarf_${idx + 1}`,
        quizAssetId: `asset_ccarf_${idx + 1}_q1`,
        now: new Date(`2026-06-08T10:0${i}:00.000Z`),
      });
    }

    // Queue 6 demo-f own misses
    for (let i = 0; i < DEMOF_OWN_LESSONS.length; i += 1) {
      await recordLessonQuizMiss({
        learnerId: learner.id,
        lessonId: DEMOF_OWN_LESSONS[i],
        beatId: `beat_1_demof_${i + 1}`,
        quizAssetId: `asset_demof_${i + 1}_q1`,
        now: new Date(`2026-06-08T11:0${i}:00.000Z`),
      });
    }

    clock.set('2026-06-09T14:00:00.000Z');
    const open = await openExams(viewer, pool);

    // Course summaries both cap at 5
    const ccarfSummary = await getCourseHomeRecallSummary({
      learnerId: learner.id,
      examId: 'ccar-f',
      openExams: open,
      viewer,
      now: clock.now(),
      db: pool,
    });
    const demofSummary = await getCourseHomeRecallSummary({
      learnerId: learner.id,
      examId: 'demo-f',
      openExams: open,
      viewer,
      now: clock.now(),
      db: pool,
    });
    expect(ccarfSummary.dueCount).toBe(5);
    expect(demofSummary.dueCount).toBe(5);

    // Open BOTH daily sets on the SAME local date (5 + 5 = 10 total!)
    const ccarfSession = await getOrCreateDailyRecallSession({
      learnerId: learner.id,
      examId: 'ccar-f',
      openExams: open,
      viewer,
      now: clock.now(),
    });
    const demofSession = await getOrCreateDailyRecallSession({
      learnerId: learner.id,
      examId: 'demo-f',
      openExams: open,
      viewer,
      now: clock.now(),
    });

    expect(ccarfSession!.questions).toHaveLength(5);
    expect(demofSession!.questions).toHaveLength(5);
    expect(ccarfSession!.sessionId).not.toBe(demofSession!.sessionId);

    // Verify ccar-f ordering: missed items came BEFORE the older mistake-free SHARED_LESSON_2 review,
    // and oldest queued_at came first despite reversed curriculum order!
    const ccarfInternalRes = await dbQuery<{ items_json: Array<{ lessonId: string }> }>(
      `SELECT items_json FROM recall_daily_sessions WHERE id = $1`,
      [ccarfSession!.dailySessionId]
    );
    expect(ccarfInternalRes.rows[0].items_json.map((i) => i.lessonId)).toEqual([
      CCARF_OWN_LESSONS[4],
      CCARF_OWN_LESSONS[3],
      CCARF_OWN_LESSONS[2],
      CCARF_OWN_LESSONS[1],
      CCARF_OWN_LESSONS[0],
    ]);
  });

  it('excludes unanswered questions (by recall_item_id and twinAssetId) open in another exam from Course count and /questions, hides card at 0, redirects empty/locked /questions to Exam B Course, ignores hidden courses, and serializes concurrent opens', async () => {
    const pool = await getDbPool();
    const clock = createFixedClock('2026-06-12T10:00:00.000Z');
    setServerClock(clock);

    // --- Part A: Cross-exam exclusion hides Exam B card at 0 and redirects /questions?exam=demo-f -> /course?exam=demo-f ---
    const { row: learnerA, viewer: viewerA } = await createLearner(pool, 'cross_excl');
    await recordLessonQuizMiss({
      learnerId: learnerA.id,
      lessonId: SHARED_LESSON_1,
      beatId: 'beat_1_shared_loop',
      quizAssetId: 'asset_shared_1_q1',
      now: clock.now(),
    });

    clock.set('2026-06-13T14:00:00.000Z');
    const openA = await openExams(viewerA, pool);

    // Before opening either set, both exams report 1 due question
    expect(
      (
        await getCourseHomeRecallSummary({
          learnerId: learnerA.id,
          examId: 'demo-f',
          openExams: openA,
          viewer: viewerA,
          now: clock.now(),
          db: pool,
        })
      ).dueCount
    ).toBe(1);

    // Open ccar-f set (claims the shared question as unanswered)
    const ccarfSetA = await getOrCreateDailyRecallSession({
      learnerId: learnerA.id,
      examId: 'ccar-f',
      openExams: openA,
      viewer: viewerA,
      now: clock.now(),
    });
    expect(ccarfSetA!.questions).toHaveLength(1);

    // Also insert a DIFFERENT recall_item_id for learnerA whose resolved twinAssetId is STILL `asset_shared_1_twin_1`
    // (proving matching twinAssetId exclusion too!)
    await dbQuery(
      `INSERT INTO recall_items (
         id, learner_id, target_key, lesson_id, beat_id,
         preferred_quiz_asset_id, source_kind, stage,
         due_local_date, queued_at, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, $5, NULL, 'lesson_review', 'pending_first', '2026-06-13', $6, $6, $6)`,
      [
        `rci_twin_dup_${crypto.randomUUID().slice(0, 8)}`,
        learnerA.id,
        `${SHARED_LESSON_1}::lesson_review`,
        SHARED_LESSON_1,
        'beat_1_shared_loop',
        clock.now(),
      ]
    );

    // Exam B Course summary & CourseHomeDTO MUST exclude both the recall_item_id and twinAssetId -> 0 due -> card hidden!
    const demofSummaryAfter = await getCourseHomeRecallSummary({
      learnerId: learnerA.id,
      examId: 'demo-f',
      openExams: openA,
      viewer: viewerA,
      now: clock.now(),
      db: pool,
    });
    expect(demofSummaryAfter.dueCount).toBe(0);
    expect(demofSummaryAfter.remainingCount).toBe(0);

    const demofHome = await getCourseHomeForLearner(pool, learnerA.id, {
      releaseId: REL_DEMOF,
      examCode: 'demo-f',
      openExams: openA,
      viewer: viewerA,
      requestedOpenExam: true,
    });
    expect(demofHome.primaryAction.kind).not.toBe('recall_questions');

    // /questions?exam=demo-f returns null from service and redirects SSR to /course?exam=demo-f
    const demofSetAfter = await getOrCreateDailyRecallSession({
      learnerId: learnerA.id,
      examId: 'demo-f',
      openExams: openA,
      viewer: viewerA,
      now: clock.now(),
    });
    expect(demofSetAfter).toBeNull();

    ssrHoisted.currentLearner = {
      learnerId: learnerA.id,
      workosUserId: learnerA.workosUserId,
      userId: learnerA.id,
      email: learnerA.email,
      authMethod: 'cookie',
      sessionId: 'sess_empty_demof',
      isGuest: false,
      canOpenHiddenCourses: false,
      chosenExamId: null,
    };
    await expect(
      RecallQuestionsPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
    ).rejects.toMatchObject({ location: '/course?exam=demo-f' });

    // --- Part B: Active assessment lock redirects /questions?exam=demo-f -> /course?exam=demo-f and single-course /questions -> /course ---
    await pool.query(
      `INSERT INTO attempts (
         id, learner_id, form_id, form_kind, status,
         pinned_content_release_id, pinned_corpus_namespace,
         started_at, updated_at
       )
       VALUES ('att_lock_209', $1, 'mock-lock-1', 'mock_exam', 'in_progress', $2, $3, NOW(), NOW())`,
      [learnerA.id, REL_DEMOF, NS_DEMOF]
    );
    await expect(
      RecallQuestionsPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
    ).rejects.toMatchObject({ location: '/course?exam=demo-f' });

    // Hide demo-f so only 1 course (ccar-f) is open -> bare /questions redirects to bare /course
    await setDemoLiveSince(pool, null);
    await expect(RecallQuestionsPage()).rejects.toMatchObject({ location: '/course' });
    await pool.query(`DELETE FROM attempts WHERE id = 'att_lock_209'`);

    // --- Part C: Closed Hidden Course daily set is IGNORED for ordinary learners (zero leak) ---
    const { row: learnerHidden, viewer: ordinaryViewer } = await createLearner(pool, 'hidden_ign');
    const previewViewer: ExamViewer = {
      learnerId: learnerHidden.id,
      isGuest: false,
      canOpenHiddenCourses: true,
    };
    await recordLessonQuizMiss({
      learnerId: learnerHidden.id,
      lessonId: SHARED_LESSON_1,
      beatId: 'beat_1_shared_loop',
      quizAssetId: 'asset_shared_1_q1',
      now: new Date('2026-06-12T10:00:00.000Z'),
    });
    // demo-f is currently hidden (live_since = NULL); open demo-f daily set via preview viewer
    const previewOpen = await openExams(previewViewer, pool);
    const hiddenDemoSet = await getOrCreateDailyRecallSession({
      learnerId: learnerHidden.id,
      examId: 'demo-f',
      openExams: previewOpen,
      viewer: previewViewer,
      now: clock.now(),
    });
    expect(hiddenDemoSet!.questions).toHaveLength(1);

    // Ordinary learner cannot see hidden demo-f -> ccar-f MUST ignore demo-f's hidden row!
    const ordinaryOpen = await openExams(ordinaryViewer, pool);
    expect(ordinaryOpen.map((e) => e.examCode)).toEqual(['ccar-f']);
    const ccarfOrdinarySummary = await getCourseHomeRecallSummary({
      learnerId: learnerHidden.id,
      examId: 'ccar-f',
      openExams: ordinaryOpen,
      viewer: ordinaryViewer,
      now: clock.now(),
      db: pool,
    });
    expect(ccarfOrdinarySummary.dueCount).toBe(1);
    const ccarfOrdinarySet = await getOrCreateDailyRecallSession({
      learnerId: learnerHidden.id,
      examId: 'ccar-f',
      openExams: ordinaryOpen,
      viewer: ordinaryViewer,
      now: clock.now(),
    });
    expect(ccarfOrdinarySet!.questions).toHaveLength(1);

    // --- Part D: Concurrent opens serialized under Learner row lock never put the same question in both sets ---
    await setDemoLiveSince(pool, new Date('2026-01-02T00:00:00.000Z'));
    const { row: learnerConc, viewer: viewerConc } = await createLearner(pool, 'concurrent_lock');
    await recordLessonQuizMiss({
      learnerId: learnerConc.id,
      lessonId: SHARED_LESSON_1,
      beatId: 'beat_1_shared_loop',
      quizAssetId: 'asset_shared_1_q1',
      now: new Date('2026-06-12T10:00:00.000Z'),
    });
    const openConc = await openExams(viewerConc, pool);
    const [resCcarf, resDemof] = await Promise.all([
      getOrCreateDailyRecallSession({
        learnerId: learnerConc.id,
        examId: 'ccar-f',
        openExams: openConc,
        viewer: viewerConc,
        now: clock.now(),
      }),
      getOrCreateDailyRecallSession({
        learnerId: learnerConc.id,
        examId: 'demo-f',
        openExams: openConc,
        viewer: viewerConc,
        now: clock.now(),
      }),
    ]);
    const nonNullSets = [resCcarf, resDemof].filter((s) => s !== null);
    expect(nonNullSets).toHaveLength(1);
    expect(nonNullSets[0]!.questions).toHaveLength(1);
  });

  it('scopes Skip today per exam (skipped_by_exam for non-ccar-f, skipped_local_date compatibility for ccar-f) and enforces same-day stage-advance guard on shared recall_items', async () => {
    const pool = await getDbPool();
    const { row: learner, viewer, token } = await createLearner(pool, 'skip_and_guard', {
      chosenExamId: 'demo-f',
    });
    const clock = createFixedClock('2026-06-14T10:00:00.000Z');
    setServerClock(clock);

    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: CCARF_OWN_LESSONS[0],
      beatId: 'beat_1_ccarf_1',
      quizAssetId: 'asset_ccarf_1_q1',
      now: clock.now(),
    });
    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: DEMOF_OWN_LESSONS[0],
      beatId: 'beat_1_demof_1',
      quizAssetId: 'asset_demof_1_q1',
      now: clock.now(),
    });

    clock.set('2026-06-15T14:00:00.000Z');
    const open = await openExams(viewer, pool);

    // 1. Skip demo-f via route -> writes ONLY skipped_by_exam['demo-f'], leaves skipped_local_date NULL & ccar-f card visible
    const skipDemoRes = await recallSkipPost(
      makeAuthedRequest('/api/recall/skip', token, {
        method: 'POST',
        body: { exam: 'demo-f' },
      })
    );
    expect(skipDemoRes.status).toBe(200);

    const settingsAfterDemo = await dbQuery<{
      skipped_local_date: string | null;
      skipped_by_exam: Record<string, string>;
    }>(
      `SELECT skipped_local_date, skipped_by_exam FROM recall_learner_settings WHERE learner_id = $1`,
      [learner.id]
    );
    expect(settingsAfterDemo.rows[0].skipped_local_date).toBeNull();
    expect(settingsAfterDemo.rows[0].skipped_by_exam).toEqual({ 'demo-f': '2026-06-15' });

    const ccarfSumAfterDemoSkip = await getCourseHomeRecallSummary({
      learnerId: learner.id,
      examId: 'ccar-f',
      openExams: open,
      viewer,
      now: clock.now(),
      db: pool,
    });
    const demofSumAfterDemoSkip = await getCourseHomeRecallSummary({
      learnerId: learner.id,
      examId: 'demo-f',
      openExams: open,
      viewer,
      now: clock.now(),
      db: pool,
    });
    expect(ccarfSumAfterDemoSkip.skippedToday).toBe(false);
    expect(demofSumAfterDemoSkip.skippedToday).toBe(true);

    // 2. Skip ccar-f via empty body (defaults to ccar-f even though chosen_exam_id = 'demo-f') -> writes skipped_local_date
    const skipEmptyRes = await recallSkipPost(
      makeAuthedRequest('/api/recall/skip', token, {
        method: 'POST',
        rawBody: '',
      })
    );
    expect(skipEmptyRes.status).toBe(200);
    const settingsAfterCcarf = await dbQuery<{
      skipped_local_date: string | null;
      skipped_by_exam: Record<string, string>;
    }>(
      `SELECT skipped_local_date, skipped_by_exam FROM recall_learner_settings WHERE learner_id = $1`,
      [learner.id]
    );
    expect(settingsAfterCcarf.rows[0].skipped_local_date).toBe('2026-06-15');
    expect(settingsAfterCcarf.rows[0].skipped_by_exam).toEqual({ 'demo-f': '2026-06-15' });

    // Also verify skipped_by_exam['ccar-f'] is honored if skipped_local_date is NULL
    await dbQuery(
      `UPDATE recall_learner_settings
          SET skipped_local_date = NULL,
              skipped_by_exam = '{"ccar-f":"2026-06-15"}'::jsonb
        WHERE learner_id = $1`,
      [learner.id]
    );
    expect(
      (
        await getCourseHomeRecallSummary({
          learnerId: learner.id,
          examId: 'ccar-f',
          openExams: open,
          viewer,
          now: clock.now(),
          db: pool,
        })
      ).skippedToday
    ).toBe(true);
    expect(
      (
        await getCourseHomeRecallSummary({
          learnerId: learner.id,
          examId: 'demo-f',
          openExams: open,
          viewer,
          now: clock.now(),
          db: pool,
        })
      ).skippedToday
    ).toBe(false);

    // 3. Same-day stage-advance guard on shared recall_items
    const { row: learnerGuard, viewer: viewerGuard } = await createLearner(pool, 'same_day_guard');
    await recordLessonQuizMiss({
      learnerId: learnerGuard.id,
      lessonId: SHARED_LESSON_1,
      beatId: 'beat_1_shared_loop',
      quizAssetId: 'asset_shared_1_q1',
      now: new Date('2026-06-14T10:00:00.000Z'),
    });

    const openGuard = await openExams(viewerGuard, pool);
    const set1 = await getOrCreateDailyRecallSession({
      learnerId: learnerGuard.id,
      examId: 'ccar-f',
      openExams: openGuard,
      viewer: viewerGuard,
      now: clock.now(),
    });
    expect(set1!.questions).toHaveLength(1);

    // Grab the recall_item_id and also seed a second same-day recall_daily_sessions row for demo-f referencing the SAME recall_item_id
    const ccarfItemsRes = await dbQuery<{ items_json: Array<Record<string, unknown>> }>(
      `SELECT items_json FROM recall_daily_sessions WHERE id = $1`,
      [set1!.dailySessionId]
    );
    const sharedItemInternal = ccarfItemsRes.rows[0].items_json[0];
    const sharedRecallItemId = String(sharedItemInternal.recallItemId);
    const dupTutorId = `tsr_dup_guard_${crypto.randomUUID().slice(0, 8)}`;
    const dupDailyId = `rds_dup_guard_${crypto.randomUUID().slice(0, 8)}`;
    const dupSurfaceId = 'inline_rq_1_dupguard';
    await dbQuery(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, recall_date,
         pinned_content_release_id, pinned_corpus_namespace,
         current_beat_index, lesson_view, quiz_question_index, created_at, updated_at
       )
       VALUES ($1, $2, 'recall', '2026-06-15', $3, $4, 0, 'quiz', 0, $5, $5)`,
      [dupTutorId, learnerGuard.id, REL_DEMOF, NS_DEMOF, clock.now()]
    );
    await dbQuery(
      `INSERT INTO recall_daily_sessions (
         id, learner_id, exam_id, local_date, tutor_session_id,
         content_release_id, items_json, current_question_index, created_at, updated_at
       )
       VALUES ($1, $2, 'demo-f', '2026-06-15', $3, $4, $5::jsonb, 0, $6, $6)`,
      [
        dupDailyId,
        learnerGuard.id,
        dupTutorId,
        REL_DEMOF,
        JSON.stringify([{ ...sharedItemInternal, surfaceId: dupSurfaceId, answered: false }]),
        clock.now(),
      ]
    );

    // First answer in ccar-f advances stage pending_first -> pending_confirm (+7d)
    const reveal1 = await recordRecallSurfaceAnswer({
      sessionId: set1!.sessionId,
      learnerId: learnerGuard.id,
      examId: 'ccar-f',
      surfaceId: set1!.questions[0].surfaceId,
      isCorrect: true,
      openExams: openGuard,
      viewer: viewerGuard,
      now: clock.now(),
    });
    expect(reveal1?.stepHref).toBe(
      `/lessons/${SHARED_LESSON_1}?beat=beat_1_shared_loop&from=questions&exam=ccar-f`
    );

    const itemAfterFirst = await dbQuery<{
      stage: string;
      due_local_date: string | null;
      last_answered_local_date: string | null;
    }>(
      `SELECT stage, due_local_date, last_answered_local_date FROM recall_items WHERE id = $1`,
      [sharedRecallItemId]
    );
    expect(itemAfterFirst.rows[0]).toEqual({
      stage: 'pending_confirm',
      due_local_date: '2026-06-22',
      last_answered_local_date: '2026-06-15',
    });

    // Second answer on the SAME local_date in demo-f MUST update items_json ONLY and NOT advance stage to 'done'!
    const reveal2 = await recordRecallSurfaceAnswer({
      sessionId: dupTutorId,
      learnerId: learnerGuard.id,
      examId: 'demo-f',
      surfaceId: dupSurfaceId,
      isCorrect: true,
      openExams: openGuard,
      viewer: viewerGuard,
      now: clock.now(),
    });
    expect(reveal2?.stepHref).toBe(
      `/lessons/${SHARED_LESSON_1}?beat=beat_1_shared_loop&from=questions&exam=demo-f`
    );

    const itemAfterSecond = await dbQuery<{
      stage: string;
      due_local_date: string | null;
      last_answered_local_date: string | null;
    }>(
      `SELECT stage, due_local_date, last_answered_local_date FROM recall_items WHERE id = $1`,
      [sharedRecallItemId]
    );
    expect(itemAfterSecond.rows[0]).toEqual({
      stage: 'pending_confirm',
      due_local_date: '2026-06-22',
      last_answered_local_date: '2026-06-15',
    });

    const dupRowAfter = await dbQuery<{ items_json: Array<{ answered: boolean; isCorrect: boolean }> }>(
      `SELECT items_json FROM recall_daily_sessions WHERE id = $1`,
      [dupDailyId]
    );
    expect(dupRowAfter.rows[0].items_json[0].answered).toBe(true);
    expect(dupRowAfter.rows[0].items_json[0].isCorrect).toBe(true);
  });

  it('rebuilds stale/pre-migration stepHref links on load and post-answer and applies the unified ?exam= rule to applyRecallQuestions ctaHref', async () => {
    const pool = await getDbPool();
    const { row: learner, viewer } = await createLearner(pool, 'links_rebuild');
    const clock = createFixedClock('2026-06-16T10:00:00.000Z');
    setServerClock(clock);

    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: SHARED_LESSON_1,
      beatId: 'beat_1_shared_loop',
      quizAssetId: 'asset_shared_1_q1',
      now: clock.now(),
    });
    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: DEMOF_OWN_LESSONS[0],
      beatId: 'beat_1_demof_1',
      quizAssetId: 'asset_demof_1_q1',
      now: clock.now(),
    });

    clock.set('2026-06-17T14:00:00.000Z');

    // 1. Single open course (hide demo-f) -> applyRecallQuestions ctaHref is bare /questions (or /questions?exam=ccar-f when requested)
    await setDemoLiveSince(pool, null);
    const singleOpen = await openExams(viewer, pool);
    expect(singleOpen).toHaveLength(1);

    const singleCourseBare = await getCourseHomeForLearner(pool, learner.id, {
      releaseId: REL_CCARF,
      examCode: 'ccar-f',
      openExams: singleOpen,
      viewer,
      requestedOpenExam: false,
    });
    expect(singleCourseBare.primaryAction.kind).toBe('recall_questions');
    expect(singleCourseBare.primaryAction.ctaHref).toBe('/questions');

    const singleCourseRequested = await getCourseHomeForLearner(pool, learner.id, {
      releaseId: REL_CCARF,
      examCode: 'ccar-f',
      openExams: singleOpen,
      viewer,
      requestedOpenExam: true,
    });
    // #220: with 1 open Course, emit bare /questions even on explicit ?exam= requests.
    expect(singleCourseRequested.primaryAction.ctaHref).toBe('/questions');

    // Open ccar-f session, answer Q1, then corrupt stored stepHref in items_json to simulate a pre-migration row
    const ccarfSess = await getOrCreateDailyRecallSession({
      learnerId: learner.id,
      examId: 'ccar-f',
      openExams: singleOpen,
      viewer,
      now: clock.now(),
    });
    const singleReveal = await recordRecallSurfaceAnswer({
      sessionId: ccarfSess!.sessionId,
      learnerId: learner.id,
      examId: 'ccar-f',
      surfaceId: ccarfSess!.questions[0].surfaceId,
      isCorrect: false,
      openExams: singleOpen,
      viewer,
      now: clock.now(),
    });
    expect(singleReveal!.stepHref).toBe(
      `/lessons/${SHARED_LESSON_1}?beat=beat_1_shared_loop&from=questions`
    );

    await dbQuery(
      `UPDATE recall_daily_sessions
          SET items_json = jsonb_set(items_json, '{0,stepHref}', '"/lessons/stale-old-href?beat=stale&from=questions"'::jsonb)
        WHERE id = $1`,
      [ccarfSess!.dailySessionId]
    );

    // Reloading with 1 open course ignores stale stored stepHref and rebuilds bare link
    const reloadedSingle = await getOrCreateDailyRecallSession({
      learnerId: learner.id,
      examId: 'ccar-f',
      openExams: singleOpen,
      viewer,
      now: clock.now(),
    });
    expect(reloadedSingle!.questions[0].stepHref).toBe(
      `/lessons/${SHARED_LESSON_1}?beat=beat_1_shared_loop&from=questions`
    );

    // 2. Open second course (demo-f live) -> same pre-migration ccar-f row now rebuilds WITH &exam=ccar-f!
    await setDemoLiveSince(pool, new Date('2026-01-02T00:00:00.000Z'));
    const multiOpen = await openExams(viewer, pool);
    expect(multiOpen).toHaveLength(2);

    const reloadedMulti = await getOrCreateDailyRecallSession({
      learnerId: learner.id,
      examId: 'ccar-f',
      openExams: multiOpen,
      viewer,
      now: clock.now(),
    });
    expect(reloadedMulti!.questions[0].stepHref).toBe(
      `/lessons/${SHARED_LESSON_1}?beat=beat_1_shared_loop&from=questions&exam=ccar-f`
    );

    // Replay recordRecallSurfaceAnswer with 2 open courses ALSO rebuilds with &exam=ccar-f
    const replayMultiReveal = await recordRecallSurfaceAnswer({
      sessionId: ccarfSess!.sessionId,
      learnerId: learner.id,
      examId: 'ccar-f',
      surfaceId: ccarfSess!.questions[0].surfaceId,
      isCorrect: false,
      openExams: multiOpen,
      viewer,
      now: clock.now(),
    });
    expect(replayMultiReveal!.stepHref).toBe(
      `/lessons/${SHARED_LESSON_1}?beat=beat_1_shared_loop&from=questions&exam=ccar-f`
    );

    // Multi-course applyRecallQuestions ctaHref includes ?exam=ccar-f and ?exam=demo-f
    const multiDemoCourse = await getCourseHomeForLearner(pool, learner.id, {
      releaseId: REL_DEMOF,
      examCode: 'demo-f',
      openExams: multiOpen,
      viewer,
      requestedOpenExam: false,
    });
    expect(multiDemoCourse.primaryAction.ctaHref).toBe('/questions?exam=demo-f');

    // Demo-f session rebuilds stepHref with &exam=demo-f
    const demofSess = await getOrCreateDailyRecallSession({
      learnerId: learner.id,
      examId: 'demo-f',
      openExams: multiOpen,
      viewer,
      now: clock.now(),
    });
    const demofReveal = await recordRecallSurfaceAnswer({
      sessionId: demofSess!.sessionId,
      learnerId: learner.id,
      examId: 'demo-f',
      surfaceId: demofSess!.questions[0].surfaceId,
      isCorrect: false,
      openExams: multiOpen,
      viewer,
      now: clock.now(),
    });
    expect(demofReveal!.stepHref).toBe(
      `/lessons/${DEMOF_OWN_LESSONS[0]}?beat=beat_1_demof_1&from=questions&exam=demo-f`
    );
  });

  it('enforces recall route contracts and 404/zero-mutation on hidden course or unknown/closed/mismatched body.exam across GET/POST /api/recall/session, POST /api/recall/skip, POST /api/a2ui/rpc, PATCH /api/a2ui/surfaces/[id]/state, POST /api/tutor, and POST /api/tutor/stop', async () => {
    const pool = await getDbPool();
    const { row: learner, viewer, token } = await createLearner(pool, 'routes_guard', {
      chosenExamId: 'demo-f',
    });
    const clock = createFixedClock('2026-06-18T10:00:00.000Z');
    setServerClock(clock);

    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: CCARF_OWN_LESSONS[0],
      beatId: 'beat_1_ccarf_1',
      quizAssetId: 'asset_ccarf_1_q1',
      now: clock.now(),
    });
    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: CCARF_OWN_LESSONS[1],
      beatId: 'beat_1_ccarf_2',
      quizAssetId: 'asset_ccarf_2_q1',
      now: new Date('2026-06-18T10:05:00.000Z'),
    });
    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: DEMOF_OWN_LESSONS[0],
      beatId: 'beat_1_demof_1',
      quizAssetId: 'asset_demof_1_q1',
      now: clock.now(),
    });
    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: DEMOF_OWN_LESSONS[1],
      beatId: 'beat_1_demof_2',
      quizAssetId: 'asset_demof_2_q1',
      now: new Date('2026-06-18T10:05:00.000Z'),
    });

    clock.set('2026-06-19T14:00:00.000Z');

    // 1. Omitted exam on GET /api/recall/session defaults strictly to ccar-f (never chosen_exam_id='demo-f')
    const defaultGetRes = await recallSessionGet(makeAuthedRequest('/api/recall/session', token));
    expect(defaultGetRes.status).toBe(200);
    const defaultGetJson = (await defaultGetRes.json()) as {
      ok: boolean;
      session: { sessionId: string; examId: string; questions: Array<{ surfaceId: string }> };
    };
    expect(defaultGetJson.session.examId).toBe('ccar-f');
    const ccarfSessionId = defaultGetJson.session.sessionId;

    // Open demo-f session too via GET /api/recall/session?exam=demo-f
    const demoGetRes = await recallSessionGet(
      makeAuthedRequest('/api/recall/session?exam=demo-f', token)
    );
    expect(demoGetRes.status).toBe(200);
    const demoGetJson = (await demoGetRes.json()) as {
      ok: boolean;
      session: { sessionId: string; examId: string; questions: Array<{ surfaceId: string }> };
    };
    expect(demoGetJson.session.examId).toBe('demo-f');
    const demoSessionId = demoGetJson.session.sessionId;
    const demoSurfaceId = demoGetJson.session.questions[0].surfaceId;

    // Unknown exam -> 404 with 0 mutations on GET /api/recall/session and POST /api/recall/skip
    expect(
      (await recallSessionGet(makeAuthedRequest('/api/recall/session?exam=unknown-exam', token)))
        .status
    ).toBe(404);
    expect(
      (
        await recallSkipPost(
          makeAuthedRequest('/api/recall/skip', token, {
            method: 'POST',
            body: { exam: 'unknown-exam' },
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await dbQuery(`SELECT 1 FROM recall_learner_settings WHERE learner_id = $1`, [learner.id])
      ).rows
    ).toHaveLength(0);

    // 2. POST /api/recall/session: rejects mismatched & unknown exam with 404 + 0 mutations; accepts omitted & matching
    for (const badExam of ['ccar-f', 'unknown-exam']) {
      const badNavRes = await recallSessionPost(
        makeAuthedRequest('/api/recall/session', token, {
          method: 'POST',
          body: { sessionId: demoSessionId, action: 'go_to_question', questionIndex: 1, exam: badExam },
        })
      );
      expect(badNavRes.status).toBe(404);
    }
    const navIdxBefore = (
      await dbQuery<{ current_question_index: number }>(
        `SELECT current_question_index FROM recall_daily_sessions WHERE tutor_session_id = $1`,
        [demoSessionId]
      )
    ).rows[0].current_question_index;
    expect(navIdxBefore).toBe(0);

    // Matching exam succeeds
    const okNavRes = await recallSessionPost(
      makeAuthedRequest('/api/recall/session', token, {
        method: 'POST',
        body: { sessionId: demoSessionId, action: 'go_to_question', questionIndex: 1, exam: 'demo-f' },
      })
    );
    expect(okNavRes.status).toBe(200);
    // Omitted exam derives from owned session and succeeds
    const okNavOmittedRes = await recallSessionPost(
      makeAuthedRequest('/api/recall/session', token, {
        method: 'POST',
        body: { sessionId: demoSessionId, action: 'go_to_question', questionIndex: 0 },
      })
    );
    expect(okNavOmittedRes.status).toBe(200);

    // 3. ALL FOUR session_kind='recall' endpoints reject mismatched & unknown body.exam with 404 + 0 mutations
    //    (a) POST /api/a2ui/rpc
    for (const badExam of ['ccar-f', 'unknown-exam']) {
      const rpcRes = await a2uiRpcPost(
        makeAuthedRequest('/api/a2ui/rpc', token, {
          method: 'POST',
          body: {
            sessionId: demoSessionId,
            surfaceId: demoSurfaceId,
            submissionId: `sub_bad_${badExam}`,
            fn: 'checkConceptAnswer',
            args: { selectedOptionId: 'opt_asset_demof_1_twin_1_ok' },
            exam: badExam,
          },
        })
      );
      expect(rpcRes.status).toBe(404);
    }
    expect(
      (await dbQuery(`SELECT 1 FROM submissions WHERE session_id = $1`, [demoSessionId])).rows
    ).toHaveLength(0);

    //    (b) PATCH /api/a2ui/surfaces/[surfaceId]/state
    for (const badExam of ['ccar-f', 'unknown-exam']) {
      const patchRes = await surfaceStatePatch(
        makeAuthedRequest(`/api/a2ui/surfaces/${demoSurfaceId}/state`, token, {
          method: 'PATCH',
          body: {
            sessionId: demoSessionId,
            expectedRevision: 1,
            patch: { selectedOptionId: 'opt_asset_demof_1_twin_1_ok' },
            exam: badExam,
          },
        }),
        { params: Promise.resolve({ surfaceId: demoSurfaceId }) }
      );
      expect(patchRes.status).toBe(404);
    }
    const revAfterBadPatch = (
      await dbQuery<{ revision: number }>(
        `SELECT revision FROM surfaces WHERE session_id = $1 AND surface_id = $2`,
        [demoSessionId, demoSurfaceId]
      )
    ).rows[0].revision;
    expect(revAfterBadPatch).toBe(1);

    //    (c) POST /api/tutor
    for (const badExam of ['ccar-f', 'unknown-exam']) {
      const tutorRes = await tutorPost(
        makeAuthedRequest('/api/tutor', token, {
          method: 'POST',
          body: {
            sessionId: demoSessionId,
            logicalTurnId: `lt_bad_${badExam}`,
            lessonView: 'quiz',
            quizQuestionIndex: 0,
            messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Hint?' }] }],
            exam: badExam,
          },
        })
      );
      expect(tutorRes.status).toBe(404);
    }
    expect(
      (await dbQuery(`SELECT 1 FROM turns WHERE session_id = $1`, [demoSessionId])).rows
    ).toHaveLength(0);

    //    (d) POST /api/tutor/stop (widened .strict() StopTurnSchema accepts optional exam, still rejects extra unknown keys!)
    const strictRejectRes = await tutorStopPost(
      makeAuthedRequest('/api/tutor/stop', token, {
        method: 'POST',
        body: {
          sessionId: demoSessionId,
          exam: 'demo-f',
          unexpectedExtraField: 'nope',
        },
      })
    );
    expect(strictRejectRes.status).toBe(400);

    const admitted = await admitTutorTurn({
      sessionId: demoSessionId,
      learnerId: learner.id,
      logicalTurnId: 'lt_stop_guard_1',
      resolvedNamespace: NS_DEMOF,
      submissionId: null,
      showAnotherWay: false,
      userMessageJson: null,
      allowIncompleteRetry: false,
      beatIndex: null,
      beatId: null,
      lessonView: 'quiz',
    });
    expect(admitted.admitted).toBe(true);
    const turnId = admitted.admitted ? admitted.turn.id : '';

    for (const badExam of ['ccar-f', 'unknown-exam']) {
      const badStopRes = await tutorStopPost(
        makeAuthedRequest('/api/tutor/stop', token, {
          method: 'POST',
          body: {
            sessionId: demoSessionId,
            turnId,
            logicalTurnId: 'lt_stop_guard_1',
            exam: badExam,
          },
        })
      );
      expect(badStopRes.status).toBe(404);
    }
    // Verify turn is STILL running (0 mutation from rejected stop calls!)
    expect(
      (
        await dbQuery<{ status: string }>(`SELECT status FROM turns WHERE id = $1`, [turnId])
      ).rows[0].status
    ).toBe('running');

    // 4. Hide demo-f -> ALL routes (including closed body.exam sent to an open ccar-f session AND hidden demo-f session) return 404 with 0 mutations!
    await setDemoLiveSince(pool, null);

    expect(
      (await recallSessionGet(makeAuthedRequest('/api/recall/session?exam=demo-f', token))).status
    ).toBe(404);
    expect(
      (
        await recallSkipPost(
          makeAuthedRequest('/api/recall/skip', token, {
            method: 'POST',
            body: { exam: 'demo-f' },
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await recallSessionPost(
          makeAuthedRequest('/api/recall/session', token, {
            method: 'POST',
            body: { sessionId: demoSessionId, action: 'go_to_question', questionIndex: 1 },
          })
        )
      ).status
    ).toBe(404);

    // Closed demo-f session on all 4 endpoints -> 404, 0 mutations
    expect(
      (
        await a2uiRpcPost(
          makeAuthedRequest('/api/a2ui/rpc', token, {
            method: 'POST',
            body: {
              sessionId: demoSessionId,
              surfaceId: demoSurfaceId,
              submissionId: 'sub_hidden_demo',
              fn: 'checkConceptAnswer',
              args: { selectedOptionId: 'opt_asset_demof_1_twin_1_ok' },
            },
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await surfaceStatePatch(
          makeAuthedRequest(`/api/a2ui/surfaces/${demoSurfaceId}/state`, token, {
            method: 'PATCH',
            body: {
              sessionId: demoSessionId,
              expectedRevision: 1,
              patch: { selectedOptionId: 'opt_asset_demof_1_twin_1_ok' },
            },
          }),
          { params: Promise.resolve({ surfaceId: demoSurfaceId }) }
        )
      ).status
    ).toBe(404);
    expect(
      (
        await tutorPost(
          makeAuthedRequest('/api/tutor', token, {
            method: 'POST',
            body: {
              sessionId: demoSessionId,
              logicalTurnId: 'lt_hidden_demo',
              lessonView: 'quiz',
              quizQuestionIndex: 0,
              messages: [{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Hint?' }] }],
            },
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await tutorStopPost(
          makeAuthedRequest('/api/tutor/stop', token, {
            method: 'POST',
            body: { sessionId: demoSessionId, turnId, logicalTurnId: 'lt_stop_guard_1' },
          })
        )
      ).status
    ).toBe(404);

    // Closed exam ('demo-f') sent explicitly on OPEN ccar-f session -> 404 across all 4 endpoints too!
    const ccarfSurfaceId = defaultGetJson.session.questions[0].surfaceId;
    expect(
      (
        await a2uiRpcPost(
          makeAuthedRequest('/api/a2ui/rpc', token, {
            method: 'POST',
            body: {
              sessionId: ccarfSessionId,
              surfaceId: ccarfSurfaceId,
              submissionId: 'sub_closed_on_open',
              fn: 'checkConceptAnswer',
              args: { selectedOptionId: 'opt_asset_ccarf_1_twin_1_ok' },
              exam: 'demo-f',
            },
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await surfaceStatePatch(
          makeAuthedRequest(`/api/a2ui/surfaces/${ccarfSurfaceId}/state`, token, {
            method: 'PATCH',
            body: {
              sessionId: ccarfSessionId,
              expectedRevision: 1,
              patch: { selectedOptionId: 'opt_asset_ccarf_1_twin_1_ok' },
              exam: 'demo-f',
            },
          }),
          { params: Promise.resolve({ surfaceId: ccarfSurfaceId }) }
        )
      ).status
    ).toBe(404);
    expect(
      (
        await tutorPost(
          makeAuthedRequest('/api/tutor', token, {
            method: 'POST',
            body: {
              sessionId: ccarfSessionId,
              logicalTurnId: 'lt_closed_on_open',
              lessonView: 'quiz',
              quizQuestionIndex: 0,
              exam: 'demo-f',
              messages: [{ id: 'u_closed', role: 'user', parts: [{ type: 'text', text: 'Hint?' }] }],
            },
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await tutorStopPost(
          makeAuthedRequest('/api/tutor/stop', token, {
            method: 'POST',
            body: { sessionId: ccarfSessionId, exam: 'demo-f' },
          })
        )
      ).status
    ).toBe(404);

    // Turn is STILL running after hidden stop attempt
    expect(
      (
        await dbQuery<{ status: string }>(`SELECT status FROM turns WHERE id = $1`, [turnId])
      ).rows[0].status
    ).toBe('running');

    // Re-open demo-f -> matching exam succeeds on POST /api/tutor/stop, PATCH surface state, and POST /api/a2ui/rpc
    await setDemoLiveSince(pool, new Date('2026-01-02T00:00:00.000Z'));

    const okStopRes = await tutorStopPost(
      makeAuthedRequest('/api/tutor/stop', token, {
        method: 'POST',
        body: {
          sessionId: demoSessionId,
          turnId,
          logicalTurnId: 'lt_stop_guard_1',
          exam: 'demo-f',
        },
      })
    );
    expect(okStopRes.status).toBe(200);
    expect(
      (
        await dbQuery<{ status: string }>(`SELECT status FROM turns WHERE id = $1`, [turnId])
      ).rows[0].status
    ).toBe('stopped');

    const okPatchRes = await surfaceStatePatch(
      makeAuthedRequest(`/api/a2ui/surfaces/${demoSurfaceId}/state`, token, {
        method: 'PATCH',
        body: {
          sessionId: demoSessionId,
          expectedRevision: 1,
          patch: { selectedOptionId: 'opt_asset_demof_1_twin_1_ok' },
          exam: 'demo-f',
        },
      }),
      { params: Promise.resolve({ surfaceId: demoSurfaceId }) }
    );
    expect(okPatchRes.status).toBe(200);

    const okRpcRes = await a2uiRpcPost(
      makeAuthedRequest('/api/a2ui/rpc', token, {
        method: 'POST',
        body: {
          sessionId: demoSessionId,
          surfaceId: demoSurfaceId,
          submissionId: 'sub_ok_demo_1',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'opt_asset_demof_1_twin_1_ok' },
          exam: 'demo-f',
        },
      })
    );
    expect(okRpcRes.status).toBe(200);
    const okRpcJson = (await okRpcRes.json()) as {
      ok: boolean;
      recallMeta?: { stepHref: string };
    };
    expect(okRpcJson.recallMeta?.stepHref).toBe(
      `/lessons/${DEMOF_OWN_LESSONS[0]}?beat=beat_1_demof_1&from=questions&exam=demo-f`
    );
  });

  it('pins Exam B recall Tutor sessions to Exam B live release & namespace, passes live ExamContext to resolveTurnSources & search_docs, and applies #207 Shared Lesson replacements', async () => {
    const pool = await getDbPool();
    const { row: learner, viewer, token } = await createLearner(pool, 'demof_tutor_e2e');
    const clock = createFixedClock('2026-06-20T10:00:00.000Z');
    setServerClock(clock);

    // Store distinct step_sources for SHARED_LESSON_1 in ccar-f vs demo-f live releases
    await storeStepSources(
      pool,
      { contentReleaseId: REL_CCARF, pineconeNamespace: NS_CCARF },
      [
        {
          lessonId: SHARED_LESSON_1,
          beatId: 'beat_1_shared_loop',
          sources: [
            {
              rank: 1,
              origin: 'docs',
              sectionKey: 'agent-sdk/agent-loop#ccarf-only',
              docSlug: 'agent-sdk/agent-loop',
              docTitle: 'CCARF Only Step Source',
              headingPath: 'CCARF Only Heading',
              citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
              scopeStatus: 'in_scope',
              corpusVersion: NS_CCARF,
              closestChunkId: 'chunk-ccarf-step-1',
              parts: [
                {
                  chunkId: 'chunk-ccarf-step-1',
                  chunkIndex: 0,
                  contentSha256: sha256('chunk-ccarf-step-1'),
                  citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
                  text: 'CCARF_STEP_SOURCE_EXCERPT_ONLY_FOR_ARCHITECT',
                },
              ],
            },
          ],
        },
      ]
    );
    await storeStepSources(
      pool,
      { contentReleaseId: REL_DEMOF, pineconeNamespace: NS_DEMOF },
      [
        {
          lessonId: SHARED_LESSON_1,
          beatId: 'beat_1_shared_loop',
          sources: [
            {
              rank: 1,
              origin: 'docs',
              sectionKey: 'agent-sdk/agent-loop#demof-only',
              docSlug: 'agent-sdk/agent-loop',
              docTitle: 'DEMOF Live Step Source',
              headingPath: 'DEMOF Live Heading',
              citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
              scopeStatus: 'in_scope',
              corpusVersion: NS_DEMOF,
              closestChunkId: 'chunk-demof-step-1',
              parts: [
                {
                  chunkId: 'chunk-demof-step-1',
                  chunkIndex: 0,
                  contentSha256: sha256('chunk-demof-step-1'),
                  citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
                  text: 'DEMOF_STEP_SOURCE_EXCERPT_FOR_DEMO_EXAM',
                },
              ],
            },
          ],
        },
      ]
    );

    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: SHARED_LESSON_1,
      beatId: 'beat_1_shared_loop',
      quizAssetId: 'asset_shared_1_q1',
      now: clock.now(),
    });

    clock.set('2026-06-21T14:00:00.000Z');
    const open = await openExams(viewer, pool);
    const demoSession = await getOrCreateDailyRecallSession({
      learnerId: learner.id,
      examId: 'demo-f',
      openExams: open,
      viewer,
      now: clock.now(),
    });
    expect(demoSession).not.toBeNull();

    // Verify tutor_sessions row is pinned to Exam B's live release and namespace!
    const tsRow = await dbQuery<{
      pinned_content_release_id: string;
      pinned_corpus_namespace: string;
    }>(
      `SELECT pinned_content_release_id, pinned_corpus_namespace
         FROM tutor_sessions
        WHERE id = $1`,
      [demoSession!.sessionId]
    );
    expect(tsRow.rows[0]).toEqual({
      pinned_content_release_id: REL_DEMOF,
      pinned_corpus_namespace: NS_DEMOF,
    });

    // Verify getRecallQuestionContextForTutor applies #207 Shared Lesson replacements & strips Home guide refs
    const recallCtx = await getRecallQuestionContextForTutor({
      sessionId: demoSession!.sessionId,
      learnerId: learner.id,
      examId: 'demo-f',
      surfaceId: demoSession!.questions[0].surfaceId,
    });
    expect(recallCtx).not.toBeNull();
    expect(JSON.stringify(recallCtx!.checkedFacts)).toContain(
      'DEMOF_REPLACED_FACT_PHRASE for Demo Foundations'
    );
    expect(JSON.stringify(recallCtx!.checkedFacts)).not.toContain('HOME_ORIGINAL_FACT_PHRASE');
    expect(JSON.stringify(recallCtx!.checkedFacts)).not.toContain(HOME_GUIDE_SLUG);
    expect(JSON.stringify(recallCtx!.checkedFacts)).not.toContain(HOME_GUIDE_URL);
    expect(recallCtx!.sourceRefs.some((r) => r.refValue.startsWith(HOME_GUIDE_SLUG))).toBe(false);
    expect(recallCtx!.stepNotes?.targetConcept).toBe('DEMOF_REPLACED_TARGET_CONCEPT');
    expect(recallCtx!.stepNotes?.examTraps).toContain('DEMOF_REPLACED_EXAM_TRAP');

    // Configure namespace-recording Pinecone test adapter + Lithos adapter triggering search_docs
    const searchedNamespaces: string[] = [];
    const demoChunk: RetrievedChunk = {
      id: 'chunk-demof-search-1',
      chunkText: 'DEMOF_PINECONE_SEARCH_PASSAGE_TEXT',
      headingPath: 'Demo Loop > Stop',
      sectionKey: 'agent-sdk/agent-loop#demof-search',
      docSlug: 'agent-sdk/agent-loop',
      sourcePortal: 'code_claude_com',
      docTitle: 'Demo SDK Docs',
      citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
      docVersion: '2026-06-15',
      examDomains: ['D1'],
      taskStatements: ['1.1'],
      productArea: 'agent-sdk',
      scopeStatus: 'standard',
      symbols: ['stop_reason'],
      chunkIndex: 0,
      chunkCount: 1,
      score: 0.95,
    };
    const ccarfChunk: RetrievedChunk = {
      ...demoChunk,
      id: 'chunk-ccarf-search-1',
      chunkText: 'CCARF_PINECONE_SEARCH_PASSAGE_SHOULD_NOT_APPEAR',
      sectionKey: 'agent-sdk/agent-loop#ccarf-search',
    };
    const demoInner = createInMemoryPineconeAdapter([demoChunk], { namespace: NS_DEMOF });
    const ccarfInner = createInMemoryPineconeAdapter([ccarfChunk], { namespace: NS_CCARF });
    setPineconeAdapter({
      async fetchCoreLessonSources(refs, opts) {
        const ns = opts?.namespace ?? NS_CCARF;
        return ns === NS_DEMOF
          ? demoInner.fetchCoreLessonSources(refs, opts)
          : ccarfInner.fetchCoreLessonSources(refs, opts);
      },
      async searchDocs(searchParams) {
        const ns = searchParams.namespace ?? '';
        searchedNamespaces.push(ns);
        return ns === NS_DEMOF
          ? demoInner.searchDocs(searchParams)
          : ccarfInner.searchDocs(searchParams);
      },
    });

    const capturedSystemPrompts: string[] = [];
    let callNum = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'http://127.0.0.1:1/v1',
      fetch: async (_url, init) => {
        callNum += 1;
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages?: Array<{ role: string; content: unknown }>;
        };
        const sys = body.messages?.find((m) => m.role === 'system');
        if (sys) {
          capturedSystemPrompts.push(
            typeof sys.content === 'string' ? sys.content : JSON.stringify(sys.content)
          );
        }
        if (callNum === 1) {
          // Trigger search_docs tool call on step 1
          const sse = [
            `data: ${JSON.stringify({
              id: 'c1',
              object: 'chat.completion.chunk',
              created: 0,
              model: 'test',
              choices: [
                {
                  index: 0,
                  delta: {
                    role: 'assistant',
                    tool_calls: [
                      {
                        index: 0,
                        id: 'call_search_demof_1',
                        type: 'function',
                        function: {
                          name: 'search_docs',
                          arguments: JSON.stringify({ query: 'stop_reason loop' }),
                        },
                      },
                    ],
                  },
                  finish_reason: null,
                },
              ],
            })}`,
            `data: ${JSON.stringify({
              id: 'c1',
              object: 'chat.completion.chunk',
              created: 0,
              model: 'test',
              choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
              usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
            })}`,
            'data: [DONE]',
            '',
          ].join('\n\n');
          return new Response(sse, {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          });
        }
        const sse = [
          `data: ${JSON.stringify({
            id: 'c2',
            object: 'chat.completion.chunk',
            created: 0,
            model: 'test',
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: 'Inspect the structured signal [1].' },
                finish_reason: null,
              },
            ],
          })}`,
          `data: ${JSON.stringify({
            id: 'c2',
            object: 'chat.completion.chunk',
            created: 0,
            model: 'test',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 25, completion_tokens: 8, total_tokens: 33 },
          })}`,
          'data: [DONE]',
          '',
        ].join('\n\n');
        return new Response(sse, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });

    const tutorRes = await tutorPost(
      makeAuthedRequest('/api/tutor', token, {
        method: 'POST',
        body: {
          sessionId: demoSession!.sessionId,
          logicalTurnId: 'lt_demof_tutor_e2e_1',
          lessonView: 'quiz',
          quizQuestionIndex: 0,
          exam: 'demo-f',
          messages: [{ id: 'u_demo_1', role: 'user', parts: [{ type: 'text', text: 'Give me a hint on stop_reason' }] }],
        },
      })
    );
    expect(tutorRes.status).toBe(200);
    await tutorRes.text();

    // 1. Outbound system prompt includes Exam B's step_sources (NOT ccar-f's!)
    expect(capturedSystemPrompts.length).toBeGreaterThanOrEqual(1);
    const sysPrompt = capturedSystemPrompts[0];
    expect(sysPrompt).toContain('DEMOF_STEP_SOURCE_EXCERPT_FOR_DEMO_EXAM');
    expect(sysPrompt).not.toContain('CCARF_STEP_SOURCE_EXCERPT_ONLY_FOR_ARCHITECT');

    // 2. Outbound system prompt includes #207 replaced fact & replaced step notes and excludes Home originals/guide slug
    expect(sysPrompt).toContain('DEMOF_REPLACED_FACT_PHRASE for Demo Foundations');
    expect(sysPrompt).toContain('DEMOF_REPLACED_TARGET_CONCEPT');
    expect(sysPrompt).toContain('DEMOF_REPLACED_EXAM_TRAP');
    expect(sysPrompt).not.toContain('HOME_ORIGINAL_FACT_PHRASE');
    expect(sysPrompt).not.toContain('HOME_TARGET_CONCEPT_ORIGINAL');
    expect(sysPrompt).not.toContain(HOME_GUIDE_SLUG);

    // 3. search_docs queried ONLY Exam B's live namespace (NS_DEMOF), NEVER NS_CCARF!
    expect(searchedNamespaces).toEqual([NS_DEMOF]);
  });

  it('GET /api/course/home enforces cross-exam recall exclusion, multi-course ?exam= CTA consistency, and Fix Round includeExamParam (#209 B2 / #208 B1)', async () => {
    const pool = await getDbPool();
    await setDemoLiveSince(pool, new Date('2026-01-02T00:00:00.000Z'));

    const clock = createFixedClock('2026-06-26T10:00:00.000Z');
    setServerClock(clock);
    const day1 = new Date('2026-06-25T10:00:00.000Z');

    // 1. Cross-exam exclusion on GET /api/course/home?exam=demo-f
    const { row: exclLearner, token: exclToken } = await createLearner(
      pool,
      'api_home_cross_exam_excl'
    );
    await recordLessonQuizMiss({
      learnerId: exclLearner.id,
      lessonId: SHARED_LESSON_1,
      beatId: 'beat_1_shared_loop',
      quizAssetId: 'asset_shared_1_q1',
      now: day1,
    });

    // Open ccar-f daily recall session so SHARED_LESSON_1's due question is open & unanswered in ccar-f
    const openCcarRecallRes = await recallSessionGet(
      makeAuthedRequest('/api/recall/session', exclToken)
    );
    expect(openCcarRecallRes.status).toBe(200);
    const openCcarRecallJson = (await openCcarRecallRes.json()) as {
      ok: boolean;
      session: { questions: unknown[] } | null;
    };
    expect(openCcarRecallJson.session?.questions).toHaveLength(1);

    // GET /api/course/home (ccar-f) shows recall_questions with ?exam=ccar-f (2 courses open)
    const ccarHomeRes = await courseHomeGet(makeAuthedRequest('/api/course/home', exclToken));
    expect(ccarHomeRes.status).toBe(200);
    const ccarHomeJson = (await ccarHomeRes.json()) as {
      primaryAction: { kind: string; ctaHref: string };
      activeFixRound: { steps: Array<{ href: string }> } | null;
    };
    expect(ccarHomeJson.primaryAction.kind).toBe('recall_questions');
    expect(ccarHomeJson.primaryAction.ctaHref).toBe('/questions?exam=ccar-f');

    // GET /api/course/home?exam=demo-f MUST exclude the question open in ccar-f (matching /api/recall/session?exam=demo-f)!
    const demoHomeRes = await courseHomeGet(
      makeAuthedRequest('/api/course/home?exam=demo-f', exclToken)
    );
    expect(demoHomeRes.status).toBe(200);
    const demoHomeJson = (await demoHomeRes.json()) as {
      primaryAction: { kind: string; ctaHref: string };
    };
    expect(demoHomeJson.primaryAction.kind).not.toBe('recall_questions');

    const demoRecallRes = await recallSessionGet(
      makeAuthedRequest('/api/recall/session?exam=demo-f', exclToken)
    );
    expect(demoRecallRes.status).toBe(200);
    expect(await demoRecallRes.json()).toEqual({ ok: true, session: null });

    // 2. Multi-course vs single-course ?exam= CTA consistency and Fix Round includeExamParam
    const { row: ctaLearner, token: ctaToken } = await createLearner(
      pool,
      'api_home_cta_consistency'
    );
    await recordLessonQuizMiss({
      learnerId: ctaLearner.id,
      lessonId: CCARF_OWN_LESSONS[0],
      beatId: 'beat_1_ccarf_1',
      quizAssetId: 'asset_ccarf_1_q1',
      now: day1,
    });
    await recordLessonQuizMiss({
      learnerId: ctaLearner.id,
      lessonId: DEMOF_OWN_LESSONS[0],
      beatId: 'beat_1_demof_1',
      quizAssetId: 'asset_demof_1_q1',
      now: day1,
    });

    // With 2 open courses: bare GET /api/course/home emits /questions?exam=ccar-f; ?exam=demo-f emits /questions?exam=demo-f
    const twoOpenCcar = (await (
      await courseHomeGet(makeAuthedRequest('/api/course/home', ctaToken))
    ).json()) as { primaryAction: { kind: string; ctaHref: string } };
    expect(twoOpenCcar.primaryAction.kind).toBe('recall_questions');
    expect(twoOpenCcar.primaryAction.ctaHref).toBe('/questions?exam=ccar-f');

    const twoOpenDemo = (await (
      await courseHomeGet(makeAuthedRequest('/api/course/home?exam=demo-f', ctaToken))
    ).json()) as { primaryAction: { kind: string; ctaHref: string } };
    expect(twoOpenDemo.primaryAction.kind).toBe('recall_questions');
    expect(twoOpenDemo.primaryAction.ctaHref).toBe('/questions?exam=demo-f');

    // Seed an open ccar-f Fix Round on a third learner to verify includeExamParam on GET /api/course/home
    const { row: frLearner, token: frToken } = await createLearner(pool, 'api_home_fix_round_link');
    await pool.query(
      `INSERT INTO attempts (
         id, learner_id, form_id, form_kind, pinned_content_release_id,
         pinned_corpus_namespace, status, submitted_at
       ) VALUES (
         'att_209_home_fr_ccarf', $1, 'mock-exam-1', 'mock_exam', $2, $3, 'submitted', now()
       )`,
      [frLearner.id, REL_CCARF, NS_CCARF]
    );
    await pool.query(
      `INSERT INTO fix_rounds (
         id, learner_id, exam_id, source_attempt_id, source_kind, status,
         steps_json, current_index, created_at, updated_at
       ) VALUES (
         'fr_209_home_ccarf', $1, 'ccar-f', 'att_209_home_fr_ccarf', 'mock_exam', 'open',
         $2::jsonb, 0, now(), now()
       )`,
      [
        frLearner.id,
        JSON.stringify([
          {
            lessonId: SHARED_LESSON_1,
            beatId: 'beat_1_shared_loop',
            stepNumber: 1,
            lessonTitle: 'Shared Loop',
            stepTitle: 'Inspect stop_reason',
            href: `/lessons/${SHARED_LESSON_1}?beat=beat_1_shared_loop`,
            reviewedAt: null,
          },
        ]),
      ]
    );

    // With 2 open courses: ccar-f Fix Round hrefs include &exam=ccar-f, and demo-f does NOT leak ccar-f's Fix Round
    const frHomeTwoOpenCcar = (await (
      await courseHomeGet(makeAuthedRequest('/api/course/home', frToken))
    ).json()) as {
      primaryAction: { kind: string; fixRoundId?: string | null; ctaHref: string };
    };
    expect(frHomeTwoOpenCcar.primaryAction.kind).toBe('fix_round');
    expect(frHomeTwoOpenCcar.primaryAction.fixRoundId).toBe('fr_209_home_ccarf');
    expect(frHomeTwoOpenCcar.primaryAction.ctaHref).toContain('&exam=ccar-f');

    const frHomeTwoOpenDemo = (await (
      await courseHomeGet(makeAuthedRequest('/api/course/home?exam=demo-f', frToken))
    ).json()) as {
      primaryAction: { kind: string; fixRoundId?: string | null };
    };
    expect(frHomeTwoOpenDemo.primaryAction.kind).not.toBe('fix_round');
    expect(frHomeTwoOpenDemo.primaryAction.fixRoundId ?? null).toBeNull();

    // Hide demo-f (1 open course): both bare and explicit ?exam=ccar-f emit bare /questions & bare Fix Round hrefs (#220),
    // and closed ?exam=demo-f returns 404.
    try {
      await setDemoLiveSince(pool, null);

      const oneOpenBare = (await (
        await courseHomeGet(makeAuthedRequest('/api/course/home', ctaToken))
      ).json()) as { primaryAction: { kind: string; ctaHref: string } };
      expect(oneOpenBare.primaryAction.kind).toBe('recall_questions');
      expect(oneOpenBare.primaryAction.ctaHref).toBe('/questions');

      const oneOpenExplicit = (await (
        await courseHomeGet(makeAuthedRequest('/api/course/home?exam=ccar-f', ctaToken))
      ).json()) as { primaryAction: { kind: string; ctaHref: string } };
      expect(oneOpenExplicit.primaryAction.kind).toBe('recall_questions');
      expect(oneOpenExplicit.primaryAction.ctaHref).toBe('/questions');

      const oneOpenClosed = await courseHomeGet(
        makeAuthedRequest('/api/course/home?exam=demo-f', ctaToken)
      );
      expect(oneOpenClosed.status).toBe(404);

      const frHomeOneOpen = (await (
        await courseHomeGet(makeAuthedRequest('/api/course/home', frToken))
      ).json()) as {
        primaryAction: { kind: string; fixRoundId?: string | null; ctaHref: string };
      };
      expect(frHomeOneOpen.primaryAction.kind).toBe('fix_round');
      expect(frHomeOneOpen.primaryAction.fixRoundId).toBe('fr_209_home_ccarf');
      expect(frHomeOneOpen.primaryAction.ctaHref).not.toContain('exam=');
    } finally {
      await setDemoLiveSince(pool, new Date('2026-01-02T00:00:00.000Z'));
    }
  });
});
