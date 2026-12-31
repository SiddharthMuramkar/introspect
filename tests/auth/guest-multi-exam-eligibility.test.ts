import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { PATCH as surfaceStatePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { GET as progressGet, POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet, POST as sessionPost } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { POST as tutorStopPost } from '@/app/api/tutor/stop/route';
import { compileConceptCheckSurface } from '@/lib/a2ui/server-compiler';
import { upsertProductionSurface } from '@/lib/a2ui/surface-store';
import { extractAssessmentLockFrom403 } from '@/lib/a2ui/workspace-client';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import {
  GUEST_LESSON_ID,
  GUEST_SESSION_COOKIE_NAME,
  createGuestLearnerWithIpLimit,
  listVisitorEligibleGuestLessonIds,
  resolveGuestLessonEligibility,
  transferGuestProgressToLearner,
} from '@/lib/auth/guest';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import type { SessionStateResponse } from '@/lib/contracts';
import {
  buildAssessmentLockErrorPayload,
  getActiveAssessmentAttempt,
} from '@/lib/db/learner-lock';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { admitTutorTurn } from '@/lib/db/tutor-sessions';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  createFixedClock,
  createInMemoryPineconeAdapter,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3221';

const CCARF_RELEASE = 'rel-220-guest-ccarf-v1';
const CCARF_NS = 'ns-220-guest-ccarf-v1';
const DEMOF_RELEASE_DISTINCT = 'rel-220-guest-demof-distinct-v1';
const DEMOF_NS_DISTINCT = 'ns-220-guest-demof-distinct-v1';
const DEMOF_RELEASE_SHARED = 'rel-220-guest-demof-shared-v1';
const DEMOF_NS_SHARED = 'ns-220-guest-demof-shared-v1';

const DEMOF_FIRST_LESSON_ID = 'demof-own-first-lesson';
const CCARF_SECOND_LESSON_ID = 'topic-1-1-lesson-2';
const DEMOF_QUIZ_ASSET_ID = 'demof_quiz_first_1';
const DEMOF_QUIZ_SURFACE_ID = `inline_asset_${DEMOF_QUIZ_ASSET_ID}`;

function makeBlueprint(lessonId: string, quizAssetId?: string) {
  return {
    lesson_id: lessonId,
    title: `Lesson ${lessonId}`,
    estimated_minutes: 10,
    teaching_beats: [
      {
        beat_id: 'beat_1',
        title: 'First concept',
        learner: {
          title: 'First concept',
          body_markdown: 'Intro body for beat 1.',
        },
        ...(quizAssetId ? { widget_asset_ids: [quizAssetId] } : {}),
      },
      {
        beat_id: 'beat_2',
        title: 'Second concept',
        learner: {
          title: 'Second concept',
          body_markdown: 'Follow-up body for beat 2.',
        },
      },
    ],
    ...(quizAssetId
      ? {
          quiz_asset_ids: [quizAssetId],
        }
      : {}),
  };
}

function makeQuizAssetSpec(assetId: string) {
  return {
    asset_id: assetId,
    kind: 'concept_check',
    title: 'Quick check',
    question: 'Which field caps output length in a Messages API request?',
    options: [
      { id: 'opt_correct', label: 'max_tokens', is_correct: true, feedback: 'Correct.' },
      { id: 'opt_wrong', label: 'stop_reason', is_correct: false, feedback: 'Try again.' },
    ],
  };
}

function makeTutorSse(text: string): Response {
  const chunks = [
    {
      id: 'chatcmpl_guest_220',
      object: 'chat.completion.chunk',
      created: 1766640000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_guest_220',
      object: 'chat.completion.chunk',
      created: 1766640000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 50, completion_tokens: 15, total_tokens: 65 },
    },
  ];
  return new Response(
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

function makePineconeChunks(): RetrievedChunk[] {
  return [
    {
      id: 'chunk_demof_1',
      docSlug: 'api/messages',
      sectionKey: 'api/messages#overview',
      docTitle: 'Messages API',
      headingPath: 'Messages API > Overview',
      citationUrl: 'https://docs.anthropic.com/en/api/messages',
      sourcePortal: 'docs.anthropic.com',
      scopeStatus: 'official',
      chunkText: 'Every Messages API request requires max_tokens.',
      score: 0.99,
      examDomains: ['demof-d1', 'd1'],
      taskStatements: ['demof-ts-1', '1.1'],
      productArea: 'messages-api',
      symbols: ['max_tokens'],
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
    },
  ];
}

function extractGuestCookieValue(response: Response): string {
  const raw = response.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${GUEST_SESSION_COOKIE_NAME}=`));
  if (!raw) throw new Error('Missing guest session Set-Cookie');
  const pair = raw.split(';')[0] ?? '';
  return decodeURIComponent(pair.slice(pair.indexOf('=') + 1));
}

async function seedReleasesAndAssessments(pool: Pool): Promise<void> {
  // 1. ccar-f release
  await pool.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, exam_id)
     VALUES ($1, $2, 'v1', '{}'::jsonb, 'ccar-f')`,
    [CCARF_RELEASE, `hash_${CCARF_RELEASE}`]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace) VALUES ($1, $2)`,
    [CCARF_RELEASE, CCARF_NS]
  );
  await pool.query(
    `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version)
     VALUES ($1, 'ccar-f-course', 'Architect Foundations', 'CCAR-F', '1.2')`,
    [CCARF_RELEASE]
  );
  await pool.query(
    `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
     VALUES ($1, 'd1', 'ccar-f-course', 'Domain 1', 100, 1)`,
    [CCARF_RELEASE]
  );
  await pool.query(
    `INSERT INTO task_statements (content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order)
     VALUES ($1, '1.1', 'd1', 'Agentic loops', 'Loop design', '1.2', 1)`,
    [CCARF_RELEASE]
  );
  await pool.query(
    `INSERT INTO topics (content_release_id, topic_id, domain_id, title, display_order)
     VALUES ($1, 'topic-1-1', 'd1', 'Agentic Loops', 1)`,
    [CCARF_RELEASE]
  );
  await pool.query(
    `INSERT INTO lessons (content_release_id, lesson_id, topic_id, title, slug, display_order, is_lab, blueprint_json, content_sha256)
     VALUES
       ($1, $2, 'topic-1-1', 'Agent Loops 1', 'agent-loops-1', 1, FALSE, $4::jsonb, 'sha_ccar_g1'),
       ($1, $3, 'topic-1-1', 'Agent Loops 2', 'agent-loops-2', 2, FALSE, $5::jsonb, 'sha_ccar_g2')`,
    [
      CCARF_RELEASE,
      GUEST_LESSON_ID,
      CCARF_SECOND_LESSON_ID,
      JSON.stringify(makeBlueprint(GUEST_LESSON_ID)),
      JSON.stringify(makeBlueprint(CCARF_SECOND_LESSON_ID)),
    ]
  );
  await pool.query(
    `INSERT INTO assessment_forms (content_release_id, form_id, stable_form_id, form_kind, form_role, topic_id, title, slug, display_order, time_limit_seconds, description)
     VALUES
       ($1, 'tt-1-1', 'tt-1-1', 'topic_test', 'end_of_topic', 'topic-1-1', 'Topic Test 1.1', 'tt-1-1', 1, NULL, 'Test 1.1'),
       ($1, 'mock-exam-1', 'mock-exam-1', 'mock_exam', 'mock', NULL, 'Mock Exam 1', 'mock-exam-1', 1, 7200, 'Mock 1')`,
    [CCARF_RELEASE]
  );

  // 2. demo-f release (distinct first lesson: demof-own-first-lesson comes BEFORE topic-1-1-lesson-1)
  await pool.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, exam_id)
     VALUES ($1, $2, 'v1', '{}'::jsonb, 'demo-f')`,
    [DEMOF_RELEASE_DISTINCT, `hash_${DEMOF_RELEASE_DISTINCT}`]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace) VALUES ($1, $2)`,
    [DEMOF_RELEASE_DISTINCT, DEMOF_NS_DISTINCT]
  );
  await pool.query(
    `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version)
     VALUES ($1, 'demo-f-course', 'Demo Foundations', 'DEMO-F', '1.0')`,
    [DEMOF_RELEASE_DISTINCT]
  );
  await pool.query(
    `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
     VALUES ($1, 'demof-d1', 'demo-f-course', 'Demo Domain 1', 100, 1)`,
    [DEMOF_RELEASE_DISTINCT]
  );
  await pool.query(
    `INSERT INTO task_statements (content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order)
     VALUES ($1, 'demof-ts-1', 'demof-d1', 'Demo requests', 'Demo desc', '1.0', 1)`,
    [DEMOF_RELEASE_DISTINCT]
  );
  await pool.query(
    `INSERT INTO topics (content_release_id, topic_id, domain_id, title, display_order)
     VALUES ($1, 'demof-topic-requests', 'demof-d1', 'Demo Requests', 1)`,
    [DEMOF_RELEASE_DISTINCT]
  );
  await pool.query(
    `INSERT INTO lessons (content_release_id, lesson_id, topic_id, title, slug, display_order, is_lab, blueprint_json, content_sha256)
     VALUES
       ($1, $2, 'demof-topic-requests', 'Demo First Lesson', 'demo-first', 1, FALSE, $4::jsonb, 'sha_demof_first'),
       ($1, $3, 'demof-topic-requests', 'Agent Loops Shared', 'agent-loops-shared', 2, FALSE, $5::jsonb, 'sha_ccar_g1')`,
    [
      DEMOF_RELEASE_DISTINCT,
      DEMOF_FIRST_LESSON_ID,
      GUEST_LESSON_ID,
      JSON.stringify(makeBlueprint(DEMOF_FIRST_LESSON_ID)),
      JSON.stringify(makeBlueprint(GUEST_LESSON_ID)),
    ]
  );
  await pool.query(
    `INSERT INTO lesson_assets (content_release_id, asset_id, lesson_id, widget_kind, title, asset_json, content_sha256, display_order)
     VALUES ($1, $2, $3, 'concept_check', 'Quick check', $4::jsonb, 'sha_demof_quiz_1', 1)`,
    [
      DEMOF_RELEASE_DISTINCT,
      DEMOF_QUIZ_ASSET_ID,
      DEMOF_FIRST_LESSON_ID,
      JSON.stringify(makeQuizAssetSpec(DEMOF_QUIZ_ASSET_ID)),
    ]
  );
  await pool.query(
    `INSERT INTO assessment_forms (content_release_id, form_id, stable_form_id, form_kind, form_role, topic_id, title, slug, display_order, time_limit_seconds, description)
     VALUES
       ($1, 'demof-tt-1', 'demof-tt-1', 'topic_test', 'end_of_topic', 'demof-topic-requests', 'Demo Topic Test 1', 'demof-tt-1', 1, NULL, 'Demo Test 1'),
       ($1, 'demof-mock-1', 'demof-mock-1', 'mock_exam', 'mock', NULL, 'Demo Mock Exam 1', 'demof-mock-1', 1, 5400, 'Demo Mock 1')`,
    [DEMOF_RELEASE_DISTINCT]
  );

  // 3. Alternate demo-f release where topic-1-1-lesson-1 IS the first lesson (shared first Lesson)
  await pool.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, exam_id)
     VALUES ($1, $2, 'v2', '{}'::jsonb, 'demo-f')`,
    [DEMOF_RELEASE_SHARED, `hash_${DEMOF_RELEASE_SHARED}`]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace) VALUES ($1, $2)`,
    [DEMOF_RELEASE_SHARED, DEMOF_NS_SHARED]
  );
  await pool.query(
    `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version)
     VALUES ($1, 'demo-f-course', 'Demo Foundations', 'DEMO-F', '1.0')`,
    [DEMOF_RELEASE_SHARED]
  );
  await pool.query(
    `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
     VALUES ($1, 'demof-d1', 'demo-f-course', 'Demo Domain 1', 100, 1)`,
    [DEMOF_RELEASE_SHARED]
  );
  await pool.query(
    `INSERT INTO topics (content_release_id, topic_id, domain_id, title, display_order)
     VALUES ($1, 'demof-topic-requests', 'demof-d1', 'Demo Requests', 1)`,
    [DEMOF_RELEASE_SHARED]
  );
  await pool.query(
    `INSERT INTO lessons (content_release_id, lesson_id, topic_id, title, slug, display_order, is_lab, blueprint_json, content_sha256)
     VALUES ($1, $2, 'demof-topic-requests', 'Agent Loops Shared First', 'agent-loops-first', 1, FALSE, $3::jsonb, 'sha_ccar_g1')`,
    [DEMOF_RELEASE_SHARED, GUEST_LESSON_ID, JSON.stringify(makeBlueprint(GUEST_LESSON_ID))]
  );

  // Activate ccar-f live and demo-f distinct live
  await pool.query(
    `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, exam_id, live_since)
     VALUES
       (1, $1, $2, 'ccar-f', NOW()),
       (90, $3, $4, 'demo-f', NOW())`,
    [CCARF_RELEASE, CCARF_NS, DEMOF_RELEASE_DISTINCT, DEMOF_NS_DISTINCT]
  );
}

async function setDemoFReleaseState(params: {
  releaseId: string;
  namespace: string;
  live: boolean;
}): Promise<void> {
  await dbQuery(
    `UPDATE active_release
        SET content_release_id = $1,
            pinecone_namespace = $2,
            live_since = CASE WHEN $3 THEN NOW() ELSE NULL END
      WHERE exam_id = 'demo-f'`,
    [params.releaseId, params.namespace, params.live]
  );
  clearImmutableReleaseCachesForTests(await getDbPool());
}

describe('Multi-exam guest eligibility, transactional transfer, and Assessment DTO exam metadata (#220)', () => {
  let testDb: IsolatedTestDatabase;
  let originalDatabaseUrl: string | undefined;
  let originalUnpooledUrl: string | undefined;

  beforeAll(async () => {
    originalDatabaseUrl = process.env.DATABASE_URL;
    originalUnpooledUrl = process.env.DATABASE_URL_UNPOOLED;
    testDb = await createIsolatedTestDatabase('guest_multi_exam_220');
    process.env.DATABASE_URL = testDb.connectionString;
    process.env.DATABASE_URL_UNPOOLED = testDb.connectionString;
    await closeDbPools();
    await runMigrations({ connectionString: testDb.connectionString });
    await seedReleasesAndAssessments(await getDbPool());
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalUnpooledUrl === undefined) delete process.env.DATABASE_URL_UNPOOLED;
    else process.env.DATABASE_URL_UNPOOLED = originalUnpooledUrl;
    await testDb.drop();
  });

  beforeEach(async () => {
    resetAllTestAdapters();
    setServerClock(createFixedClock('2026-12-30T11:00:00.000Z'));
    setPineconeAdapter(createInMemoryPineconeAdapter(makePineconeChunks()));
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => makeTutorSse('Here is a concise explanation of max_tokens.'),
    });
    await setDemoFReleaseState({
      releaseId: DEMOF_RELEASE_DISTINCT,
      namespace: DEMOF_NS_DISTINCT,
      live: true,
    });
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  describe('Multi-exam guest eligibility across all 6 endpoints', () => {
    it('confers ZERO guest eligibility for Hidden Courses (even if preview users exist) and blocks non-first lessons before DB/IP mutations', async () => {
      // Seed a preview user to prove hidden preview access never leaks into guest eligibility
      const previewUser = await upsertLearnerByWorkOsUserId('user_preview_only', 'preview@example.test');
      await dbQuery(`UPDATE learners SET can_open_hidden_courses = TRUE WHERE id = $1`, [previewUser.id]);

      await setDemoFReleaseState({
        releaseId: DEMOF_RELEASE_DISTINCT,
        namespace: DEMOF_NS_DISTINCT,
        live: false,
      });

      const pool = await getDbPool();
      const eligible = await listVisitorEligibleGuestLessonIds(pool);
      expect(eligible).toEqual([GUEST_LESSON_ID]);

      const guestCountBefore = Number(
        (await dbQuery<{ c: string }>(`SELECT COUNT(*)::text AS c FROM learners WHERE is_guest = TRUE`)).rows[0].c
      );
      const ipBucketBefore = Number(
        (await dbQuery<{ c: string }>(`SELECT COUNT(*)::text AS c FROM guest_ip_creations`)).rows[0].c
      );

      // Hidden Course first lesson MUST return 401 before minting guest row or incrementing IP bucket
      const hiddenPost = await sessionPost(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${DEMOF_FIRST_LESSON_ID}`, {
          method: 'POST',
          headers: { Origin: APP_ORIGIN, 'x-forwarded-for': '198.51.100.71' },
        })
      );
      expect(hiddenPost.status).toBe(401);
      expect(hiddenPost.headers.getSetCookie()).toHaveLength(0);

      // Non-first ccar-f lesson MUST return 401 before minting guest row or incrementing IP bucket
      const nonFirstPost = await sessionPost(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${CCARF_SECOND_LESSON_ID}`, {
          method: 'POST',
          headers: { Origin: APP_ORIGIN, 'x-forwarded-for': '198.51.100.72' },
        })
      );
      expect(nonFirstPost.status).toBe(401);
      expect(nonFirstPost.headers.getSetCookie()).toHaveLength(0);

      const guestCountAfter = Number(
        (await dbQuery<{ c: string }>(`SELECT COUNT(*)::text AS c FROM learners WHERE is_guest = TRUE`)).rows[0].c
      );
      const ipBucketAfter = Number(
        (await dbQuery<{ c: string }>(`SELECT COUNT(*)::text AS c FROM guest_ip_creations`)).rows[0].c
      );
      expect(guestCountAfter).toBe(guestCountBefore);
      expect(ipBucketAfter).toBe(ipBucketBefore);

      // GET /api/lesson/session & GET /api/lesson/progress on hidden lesson also return 401
      const hiddenSessionGet = await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${DEMOF_FIRST_LESSON_ID}`)
      );
      expect(hiddenSessionGet.status).toBe(401);

      const hiddenProgressGet = await progressGet(
        new Request(`${APP_ORIGIN}/api/lesson/progress?lessonId=${DEMOF_FIRST_LESSON_ID}`)
      );
      expect(hiddenProgressGet.status).toBe(401);
    });

    it('allows visitor-live distinct first Lesson across all 6 endpoints and denies immediately once Course closes', async () => {
      const pool = await getDbPool();
      const eligible = await listVisitorEligibleGuestLessonIds(pool);
      expect(eligible).toEqual([GUEST_LESSON_ID, DEMOF_FIRST_LESSON_ID]);

      // Shared Lesson ?exam= mismatch: topic-1-1-lesson-1 is NOT demo-f's first lesson in distinct release!
      const mismatchCheck = await resolveGuestLessonEligibility({
        lessonId: GUEST_LESSON_ID,
        requestedExam: 'demo-f',
        db: pool,
      });
      expect(mismatchCheck.eligible).toBe(false);

      const mismatchRes = await sessionPost(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}&exam=demo-f`, {
          method: 'POST',
          headers: { Origin: APP_ORIGIN, 'x-forwarded-for': '198.51.100.73' },
        })
      );
      expect(mismatchRes.status).toBe(401);
      expect(mismatchRes.headers.getSetCookie()).toHaveLength(0);

      // 1. POST /api/lesson/session on live distinct demo-f first Lesson succeeds & pins demo-f release
      const createRes = await sessionPost(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${DEMOF_FIRST_LESSON_ID}`, {
          method: 'POST',
          headers: { Origin: APP_ORIGIN, 'x-forwarded-for': '198.51.100.74' },
        })
      );
      expect(createRes.status).toBe(200);
      const guestCookieVal = extractGuestCookieValue(createRes);
      const guestCookieHeader = `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(guestCookieVal)}`;
      const sessionBody = (await createRes.json()) as SessionStateResponse;
      expect(sessionBody.lessonId).toBe(DEMOF_FIRST_LESSON_ID);
      expect(sessionBody.pinnedContentReleaseId).toBe(DEMOF_RELEASE_DISTINCT);

      // 2. GET /api/lesson/session & GET /api/lesson/progress succeed
      const getSessRes = await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${DEMOF_FIRST_LESSON_ID}`, {
          headers: { Cookie: guestCookieHeader },
        })
      );
      expect(getSessRes.status).toBe(200);

      const getProgRes = await progressGet(
        new Request(`${APP_ORIGIN}/api/lesson/progress?lessonId=${DEMOF_FIRST_LESSON_ID}`, {
          headers: { Cookie: guestCookieHeader },
        })
      );
      expect(getProgRes.status).toBe(200);

      // 3. POST /api/lesson/progress succeeds
      const postProgRes = await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: guestCookieHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: sessionBody.sessionId,
            action: 'go_to_beat',
            beatIndex: 1,
          }),
        })
      );
      expect(postProgRes.status).toBe(200);

      // 4. POST /api/a2ui/rpc & PATCH /api/a2ui/surfaces/[surfaceId]/state succeed (not blocked by guest gate)
      const surfaceId = DEMOF_QUIZ_SURFACE_ID;
      const compiled = compileConceptCheckSurface({
        surfaceId,
        checkId: 'chk_demof_guest_1',
        checkKind: 'single_choice',
        prompt: 'Which field caps output length in a Messages API request?',
        examDomain: 'demof-d1',
        taskStatement: 'demof-ts-1',
        options: [
          { id: 'opt_correct', label: 'max_tokens' },
          { id: 'opt_wrong', label: 'stop_reason' },
        ],
        correctOptionIds: ['opt_correct'],
        rationale: 'max_tokens caps output tokens.',
        citationIndices: [],
      });
      await upsertProductionSurface({
        sessionId: sessionBody.sessionId,
        surfaceId: compiled.surfaceId,
        placement: 'inline',
        widgetKind: 'concept_check',
        title: compiled.title,
        createSurfaceMessage: compiled.createSurfaceMessage,
        state: compiled.state,
        serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      });

      const patchRes = await surfaceStatePatch(
        new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${surfaceId}/state`, {
          method: 'PATCH',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: guestCookieHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: sessionBody.sessionId,
            expectedRevision: 1,
            patch: { selectedOptionId: 'opt_correct' },
          }),
        }),
        { params: Promise.resolve({ surfaceId }) }
      );
      expect(patchRes.status).toBe(200);

      const rpcRes = await rpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: guestCookieHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: sessionBody.sessionId,
            surfaceId,
            submissionId: 'sub_demof_live_1',
            fn: 'checkConceptAnswer',
            args: { selectedOptionIds: ['opt_correct'] },
          }),
        })
      );
      expect(rpcRes.status).toBe(200);

      // 5. POST /api/tutor & POST /api/tutor/stop succeed for distinct live first Lesson
      const tutorRes = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: guestCookieHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: sessionBody.sessionId,
            lessonId: DEMOF_FIRST_LESSON_ID,
            logicalTurnId: 'turn-demof-guest-1',
            message: 'What does max_tokens control?',
            beatIndex: 0,
            beatId: 'beat_1',
          }),
        })
      );
      expect(tutorRes.status).toBe(200);
      const sseBody = await tutorRes.text(); // Drain SSE stream cleanly
      expect(sseBody).toContain('max_tokens');

      const stopRes = await tutorStopPost(
        new Request(`${APP_ORIGIN}/api/tutor/stop`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: guestCookieHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ sessionId: sessionBody.sessionId }),
        })
      );
      expect(stopRes.status).toBe(200);

      // 6. Now CLOSE demo-f: ALL 6 endpoints immediately deny the existing guest session BEFORE mutation!
      await setDemoFReleaseState({
        releaseId: DEMOF_RELEASE_DISTINCT,
        namespace: DEMOF_NS_DISTINCT,
        live: false,
      });

      const closedSessionGet = await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${DEMOF_FIRST_LESSON_ID}`, {
          headers: { Cookie: guestCookieHeader },
        })
      );
      expect(closedSessionGet.status).toBe(401);

      const closedProgPost = await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: guestCookieHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: sessionBody.sessionId,
            action: 'go_to_beat',
            beatIndex: 0,
          }),
        })
      );
      expect(closedProgPost.status).toBe(404);

      const closedPatch = await surfaceStatePatch(
        new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${surfaceId}/state`, {
          method: 'PATCH',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: guestCookieHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: sessionBody.sessionId,
            expectedRevision: 2,
            patch: { selectedOptionId: 'opt_wrong' },
          }),
        }),
        { params: Promise.resolve({ surfaceId }) }
      );
      expect(closedPatch.status).toBe(404);

      const closedRpc = await rpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: guestCookieHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: sessionBody.sessionId,
            surfaceId,
            submissionId: 'sub_demof_closed_1',
            fn: 'checkConceptAnswer',
            args: { selectedOptionIds: ['opt_correct'] },
          }),
        })
      );
      expect(closedRpc.status).toBe(404);

      const closedTutor = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: guestCookieHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: sessionBody.sessionId,
            lessonId: DEMOF_FIRST_LESSON_ID,
            logicalTurnId: 'turn-demof-guest-closed',
            message: 'Should be blocked now.',
            beatIndex: 0,
            beatId: 'beat_1',
          }),
        })
      );
      expect(closedTutor.status).toBe(404);

      const closedStop = await tutorStopPost(
        new Request(`${APP_ORIGIN}/api/tutor/stop`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: guestCookieHeader,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ sessionId: sessionBody.sessionId }),
        })
      );
      expect(closedStop.status).toBe(404);
    });
  });

  describe('Transactional multi-exam transferGuestProgressToLearner', () => {
    it('transfers multiple distinct eligible first Lessons preserving worked_by_exam', async () => {
      const guest = await createGuestLearnerWithIpLimit({
        request: new Request(APP_ORIGIN, { headers: { 'x-forwarded-for': '198.51.100.81' } }),
      });
      expect(guest.ok).toBe(true);
      if (!guest.ok) return;

      const guestId = guest.learner.learnerId;
      await dbQuery(
        `INSERT INTO tutor_sessions (
           id, learner_id, session_kind, lesson_id, pinned_content_release_id, pinned_corpus_namespace
         )
         VALUES
           ($1, $2, 'lesson', $3, $4, $5),
           ($6, $2, 'lesson', $7, $8, $9)`,
        [
          `sess_${crypto.randomUUID()}`,
          guestId,
          GUEST_LESSON_ID,
          CCARF_RELEASE,
          CCARF_NS,
          `sess_${crypto.randomUUID()}`,
          DEMOF_FIRST_LESSON_ID,
          DEMOF_RELEASE_DISTINCT,
          DEMOF_NS_DISTINCT,
        ]
      );
      await dbQuery(
        `INSERT INTO lesson_progress (learner_id, lesson_id, status, current_beat_index, worked_by_exam)
         VALUES
           ($1, $2, 'completed', 1, '{"ccar-f":"2026-12-30T11:00:00.000Z"}'::jsonb),
           ($1, $3, 'in_progress', 1, '{"demo-f":"2026-12-30T11:01:00.000Z"}'::jsonb)`,
        [guestId, GUEST_LESSON_ID, DEMOF_FIRST_LESSON_ID]
      );

      const target = await upsertLearnerByWorkOsUserId('user_multi_transfer_1', 'mt1@example.test');
      const result = await transferGuestProgressToLearner({
        guestLearnerId: guestId,
        targetLearnerId: target.id,
      });
      expect(result.outcome).toBe('transferred');

      const rows = await dbQuery<{ lesson_id: string; status: string; worked_by_exam: Record<string, string> }>(
        `SELECT lesson_id, status, worked_by_exam
           FROM lesson_progress
          WHERE learner_id = $1
          ORDER BY lesson_id ASC`,
        [target.id]
      );
      expect(rows.rows).toHaveLength(2);
      const byLesson = new Map(rows.rows.map((r) => [r.lesson_id, r]));
      expect(byLesson.get(GUEST_LESSON_ID)?.worked_by_exam).toEqual({
        'ccar-f': '2026-12-30T11:00:00.000Z',
      });
      expect(byLesson.get(DEMOF_FIRST_LESSON_ID)?.worked_by_exam).toEqual({
        'demo-f': '2026-12-30T11:01:00.000Z',
      });

      // Guest row deleted
      expect(
        (await dbQuery(`SELECT 1 FROM learners WHERE id = $1`, [guestId])).rows
      ).toHaveLength(0);
    });

    it('transfers a Shared Lesson open in 2 Courses strictly once without duplication and preserves worked_by_exam', async () => {
      await setDemoFReleaseState({
        releaseId: DEMOF_RELEASE_SHARED,
        namespace: DEMOF_NS_SHARED,
        live: true,
      });

      const pool = await getDbPool();
      expect(await listVisitorEligibleGuestLessonIds(pool)).toEqual([GUEST_LESSON_ID]);

      const guest = await createGuestLearnerWithIpLimit({
        request: new Request(APP_ORIGIN, { headers: { 'x-forwarded-for': '198.51.100.82' } }),
      });
      if (!guest.ok) throw new Error('guest create failed');
      const guestId = guest.learner.learnerId;

      await dbQuery(
        `INSERT INTO tutor_sessions (
           id, learner_id, session_kind, lesson_id, pinned_content_release_id, pinned_corpus_namespace
         )
         VALUES ($1, $2, 'lesson', $3, $4, $5)`,
        [`sess_${crypto.randomUUID()}`, guestId, GUEST_LESSON_ID, DEMOF_RELEASE_SHARED, DEMOF_NS_SHARED]
      );
      await dbQuery(
        `INSERT INTO lesson_progress (learner_id, lesson_id, status, current_beat_index, worked_by_exam)
         VALUES ($1, $2, 'completed', 1, '{"ccar-f":"2026-12-30T11:00:00.000Z","demo-f":"2026-12-30T11:02:00.000Z"}'::jsonb)`,
        [guestId, GUEST_LESSON_ID]
      );

      const target = await upsertLearnerByWorkOsUserId('user_shared_transfer_1', 'st1@example.test');
      const result = await transferGuestProgressToLearner({
        guestLearnerId: guestId,
        targetLearnerId: target.id,
      });
      expect(result.outcome).toBe('transferred');

      const progRows = await dbQuery<{ worked_by_exam: Record<string, string> }>(
        `SELECT worked_by_exam FROM lesson_progress WHERE learner_id = $1 AND lesson_id = $2`,
        [target.id, GUEST_LESSON_ID]
      );
      expect(progRows.rows).toHaveLength(1);
      expect(progRows.rows[0].worked_by_exam).toEqual({
        'ccar-f': '2026-12-30T11:00:00.000Z',
        'demo-f': '2026-12-30T11:02:00.000Z',
      });
    });

    it('keeps existing signed-in progress on per-lesson conflict while still transferring nonconflicting eligible lessons, and discards closed-course guest state', async () => {
      // Part 1: per-lesson conflict on topic-1-1-lesson-1, nonconflicting on demof-own-first-lesson
      const guest1 = await createGuestLearnerWithIpLimit({
        request: new Request(APP_ORIGIN, { headers: { 'x-forwarded-for': '198.51.100.83' } }),
      });
      if (!guest1.ok) throw new Error('guest1 create failed');
      const guest1Id = guest1.learner.learnerId;

      await dbQuery(
        `INSERT INTO lesson_progress (learner_id, lesson_id, status, current_beat_index, worked_by_exam)
         VALUES
           ($1, $2, 'in_progress', 0, '{"ccar-f":"2026-12-30T11:00:00.000Z"}'::jsonb),
           ($1, $3, 'completed', 1, '{"demo-f":"2026-12-30T11:05:00.000Z"}'::jsonb)`,
        [guest1Id, GUEST_LESSON_ID, DEMOF_FIRST_LESSON_ID]
      );

      const target1 = await upsertLearnerByWorkOsUserId('user_conflict_partial', 'cp1@example.test');
      await dbQuery(
        `INSERT INTO lesson_progress (learner_id, lesson_id, status, current_beat_index, worked_by_exam)
         VALUES ($1, $2, 'completed', 3, '{"ccar-f":"2026-12-20T09:00:00.000Z"}'::jsonb)`,
        [target1.id, GUEST_LESSON_ID]
      );

      const res1 = await transferGuestProgressToLearner({
        guestLearnerId: guest1Id,
        targetLearnerId: target1.id,
      });
      expect(res1.outcome).toBe('transferred');

      const rows1 = await dbQuery<{
        lesson_id: string;
        current_beat_index: number;
        worked_by_exam: Record<string, string>;
      }>(
        `SELECT lesson_id, current_beat_index, worked_by_exam
           FROM lesson_progress
          WHERE learner_id = $1`,
        [target1.id]
      );
      const map1 = new Map(rows1.rows.map((r) => [r.lesson_id, r]));
      // Existing ccar-f progress preserved untouched
      expect(map1.get(GUEST_LESSON_ID)?.current_beat_index).toBe(3);
      expect(map1.get(GUEST_LESSON_ID)?.worked_by_exam).toEqual({
        'ccar-f': '2026-12-20T09:00:00.000Z',
      });
      // Nonconflicting demo-f progress transferred cleanly
      expect(map1.get(DEMOF_FIRST_LESSON_ID)?.current_beat_index).toBe(1);
      expect(map1.get(DEMOF_FIRST_LESSON_ID)?.worked_by_exam).toEqual({
        'demo-f': '2026-12-30T11:05:00.000Z',
      });

      // Part 2: demo-f closed since guest started -> demof-own-first-lesson discarded, ccar-f transferred
      const guest2 = await createGuestLearnerWithIpLimit({
        request: new Request(APP_ORIGIN, { headers: { 'x-forwarded-for': '198.51.100.84' } }),
      });
      if (!guest2.ok) throw new Error('guest2 create failed');
      const guest2Id = guest2.learner.learnerId;

      await dbQuery(
        `INSERT INTO lesson_progress (learner_id, lesson_id, status, current_beat_index)
         VALUES
           ($1, $2, 'in_progress', 1),
           ($1, $3, 'completed', 1)`,
        [guest2Id, GUEST_LESSON_ID, DEMOF_FIRST_LESSON_ID]
      );

      await setDemoFReleaseState({
        releaseId: DEMOF_RELEASE_DISTINCT,
        namespace: DEMOF_NS_DISTINCT,
        live: false,
      });

      const target2 = await upsertLearnerByWorkOsUserId('user_closed_discard', 'cd2@example.test');
      const res2 = await transferGuestProgressToLearner({
        guestLearnerId: guest2Id,
        targetLearnerId: target2.id,
      });
      expect(res2.outcome).toBe('transferred');

      const rows2 = await dbQuery<{ lesson_id: string }>(
        `SELECT lesson_id FROM lesson_progress WHERE learner_id = $1`,
        [target2.id]
      );
      expect(rows2.rows.map((r) => r.lesson_id)).toEqual([GUEST_LESSON_ID]);
    });
  });

  describe('Assessment DTO examId and examShortName (Topic Tests & Mock Exams across ccar-f and demo-f)', () => {
    it('populates exact examId and examShortName on ActiveAssessmentAttemptSummary, AssessmentLockErrorPayload, admitTutorTurn, extractAssessmentLockFrom403, and AttemptResultsDTO', async () => {
      const pool = await getDbPool();
      const learner = await upsertLearnerByWorkOsUserId('user_dto_exams', 'dto@example.test');

      const cases: Array<{
        releaseId: string;
        formId: string;
        formKind: 'topic_test' | 'mock_exam';
        topicId: string | null;
        expectedExamId: 'ccar-f' | 'demo-f';
        expectedShortName: string;
      }> = [
        {
          releaseId: CCARF_RELEASE,
          formId: 'tt-1-1',
          formKind: 'topic_test',
          topicId: 'topic-1-1',
          expectedExamId: 'ccar-f',
          expectedShortName: 'Architect – Foundations',
        },
        {
          releaseId: CCARF_RELEASE,
          formId: 'mock-exam-1',
          formKind: 'mock_exam',
          topicId: null,
          expectedExamId: 'ccar-f',
          expectedShortName: 'Architect – Foundations',
        },
        {
          releaseId: DEMOF_RELEASE_DISTINCT,
          formId: 'demof-tt-1',
          formKind: 'topic_test',
          topicId: 'demof-topic-requests',
          expectedExamId: 'demo-f',
          expectedShortName: 'Demo – Foundations',
        },
        {
          releaseId: DEMOF_RELEASE_DISTINCT,
          formId: 'demof-mock-1',
          formKind: 'mock_exam',
          topicId: null,
          expectedExamId: 'demo-f',
          expectedShortName: 'Demo – Foundations',
        },
      ];

      // Create a lesson session so we can also test admitTutorTurn's active_attempt CTE!
      const tutorSessionId = `sess_${crypto.randomUUID()}`;
      await dbQuery(
        `INSERT INTO tutor_sessions (
           id, learner_id, session_kind, lesson_id, pinned_content_release_id, pinned_corpus_namespace
         )
         VALUES ($1, $2, 'lesson', $3, $4, $5)`,
        [tutorSessionId, learner.id, GUEST_LESSON_ID, CCARF_RELEASE, CCARF_NS]
      );

      for (let i = 0; i < cases.length; i += 1) {
        const c = cases[i];
        const attemptId = `att_dto_220_${i}`;
        const ns = c.expectedExamId === 'demo-f' ? DEMOF_NS_DISTINCT : CCARF_NS;
        await dbQuery(
          `INSERT INTO attempts (
             id, learner_id, form_id, form_kind, topic_id, pinned_content_release_id, pinned_corpus_namespace, status, started_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'in_progress', '2026-12-30T10:50:00.000Z')`,
          [attemptId, learner.id, c.formId, c.formKind, c.topicId, c.releaseId, ns]
        );

        // 1. ActiveAssessmentAttemptSummary from getActiveAssessmentAttempt
        const active = await getActiveAssessmentAttempt(learner.id, pool);
        expect(active).not.toBeNull();
        expect(active?.attemptId).toBe(attemptId);
        expect(active?.examId).toBe(c.expectedExamId);
        expect(active?.examShortName).toBe(c.expectedShortName);

        // 2. AssessmentLockErrorPayload & client 403 parser
        const lockPayload = buildAssessmentLockErrorPayload(active!);
        expect(lockPayload.examId).toBe(c.expectedExamId);
        expect(lockPayload.examShortName).toBe(c.expectedShortName);

        const parsedClientLock = extractAssessmentLockFrom403(lockPayload);
        expect(parsedClientLock?.examId).toBe(c.expectedExamId);
        expect(parsedClientLock?.examShortName).toBe(c.expectedShortName);

        // 3. admitTutorTurn active_attempt CTE
        const admission = await admitTutorTurn({
          learnerId: learner.id,
          sessionId: tutorSessionId,
          logicalTurnId: `dto-lock-turn-${i}`,
          resolvedNamespace: CCARF_NS,
        });
        expect(admission.admitted).toBe(false);
        if (!admission.admitted && admission.reason === 'ASSESSMENT_LOCK_ACTIVE') {
          expect(admission.activeAttempt.examId).toBe(c.expectedExamId);
          expect(admission.activeAttempt.examShortName).toBe(c.expectedShortName);
        } else {
          throw new Error('Expected ASSESSMENT_LOCK_ACTIVE');
        }

        // 4. Finalize attempt & insert outcome -> verify loadAttemptResults populates examId & examShortName
        await dbQuery(
          `UPDATE attempts
              SET status = 'submitted', submitted_at = '2026-12-30T11:00:00.000Z'
            WHERE id = $1`,
          [attemptId]
        );
        await dbQuery(
          `INSERT INTO attempt_outcomes (
             attempt_id, learner_id, form_id, form_kind, topic_id, pinned_content_release_id,
             total_items, correct_count, unanswered_count, accuracy_pct, elapsed_seconds,
             topic_breakdown_json, task_statement_breakdown_json, mastery_delta_json, graded_at
           )
           VALUES (
             $1, $2, $3, $4, $5, $6,
             1, 1, 0, 100, 600,
             '[]'::jsonb, '[]'::jsonb, '{"appliesToMastery":false,"topic":null,"examDomain":null}'::jsonb, '2026-12-30T11:00:00.000Z'
           )`,
          [attemptId, learner.id, c.formId, c.formKind, c.topicId, c.releaseId]
        );
        await dbQuery(
          `INSERT INTO attempt_outcome_items (
             attempt_id, learner_id, item_position, item_id, item_revision_id, form_kind,
             domain_id, topic_id, primary_task_statement_id, selected_option_id, selected_display_letter,
             correct_option_id, correct_display_letter, is_correct, flagged,
             pinned_stem_markdown, pinned_options_json, pinned_explanation_summary, pinned_grading_source_refs_json
           )
           VALUES (
             $1, $2, 0, $3, 'rev-1', $4,
             $5, $6, $7, 'opt_a', 'A',
             'opt_a', 'A', TRUE, FALSE,
             'Sample stem', '[]'::jsonb, 'Sample explanation', '[]'::jsonb
           )`,
          [
            attemptId,
            learner.id,
            `item_${i}`,
            c.formKind,
            c.expectedExamId === 'demo-f' ? 'demof-d1' : 'd1',
            c.topicId,
            c.expectedExamId === 'demo-f' ? 'demof-ts-1' : '1.1',
          ]
        );

        const loaded = await getAttemptResultsForLearner(learner.id, attemptId, pool);
        expect(loaded.ok).toBe(true);
        if (loaded.ok) {
          expect(loaded.results.examId).toBe(c.expectedExamId);
          expect(loaded.results.examShortName).toBe(c.expectedShortName);
        }
      }
    });
  });
});
