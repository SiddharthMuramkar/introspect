import crypto from 'node:crypto';
import type { Pool, QueryResult, QueryResultRow } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GUEST_SESSION_COOKIE_NAME,
  createGuestLearnerWithIpLimit,
  resolveGuestLearner,
} from '@/lib/auth/guest';
import {
  resolveAuthenticatedLearner,
  resolveLearnerOrGuest,
} from '@/lib/auth/session';
import {
  UnknownExamContractError,
  getDefaultCcarFContract,
  getExamContract,
} from '@/lib/content/exam-contracts';
import {
  MissingCourseMetadataError,
  activeReleaseForExam,
  canViewerOpenHiddenCourses,
  createExamVisibilityCache,
  examOfAttempt,
  listActiveReleasesForDrift,
  normalizeGuideVersion,
  openExams,
  openExamsForLesson,
  requireExam,
  withExamVisibilityCache,
  type ExamViewer,
  type VisibilityDbQueryable,
} from '@/lib/content/exam-visibility';
import { UnknownExamCodeError } from '@/lib/content/exam-registry';
import {
  upsertLearnerByWorkOsUserId,
  upsertLearnerForSession,
} from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import {
  TEST_SESSION_COOKIE_NAME,
  mintTestSessionToken,
  resetAllTestAdapters,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

function setNodeEnv(value: string | undefined): void {
  if (value === undefined) {
    delete (process.env as Record<string, string | undefined>).NODE_ENV;
  } else {
    (process.env as Record<string, string | undefined>).NODE_ENV = value;
  }
}

async function seedRelease(
  pool: Pool,
  params: {
    releaseId: string;
    namespace: string;
    examId: string;
    guideVersion?: string | null;
    courseId?: string;
    lessonIds?: readonly string[];
  }
): Promise<void> {
  const manifestHash = `hash_${params.releaseId}`;
  await pool.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, exam_id)
     VALUES ($1, $2, 'v1', '{}'::jsonb, $3)`,
    [params.releaseId, manifestHash, params.examId]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace)
     VALUES ($1, $2)`,
    [params.releaseId, params.namespace]
  );

  if (params.guideVersion !== null && params.guideVersion !== undefined) {
    const courseId = params.courseId ?? `${params.examId}-course`;
    await pool.query(
      `INSERT INTO courses (
         content_release_id, course_id, title, exam_code, exam_guide_version
       )
       VALUES ($1, $2, $3, $4, $5)`,
      [
        params.releaseId,
        courseId,
        `Course ${params.examId}`,
        params.examId.toUpperCase(),
        params.guideVersion,
      ]
    );

    if (params.lessonIds && params.lessonIds.length > 0) {
      const domainId = params.examId === 'ccar-f' ? 'd1' : `${params.examId.replace('-', '')}-d1`;
      const topicId = params.examId === 'ccar-f' ? 'topic-1-1' : `${params.examId.replace('-', '')}-topic-1-1`;
      await pool.query(
        `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
         VALUES ($1, $2, $3, 'Domain 1', 100, 1)`,
        [params.releaseId, domainId, courseId]
      );
      await pool.query(
        `INSERT INTO topics (content_release_id, topic_id, domain_id, title, display_order)
         VALUES ($1, $2, $3, 'Topic 1', 1)`,
        [params.releaseId, topicId, domainId]
      );
      for (let i = 0; i < params.lessonIds.length; i += 1) {
        const lessonId = params.lessonIds[i];
        await pool.query(
          `INSERT INTO lessons (
             content_release_id, lesson_id, topic_id, title, slug,
             display_order, is_lab, blueprint_json, content_sha256
           )
           VALUES ($1, $2, $3, $4, $5, $6, FALSE, '{}'::jsonb, $7)`,
          [
            params.releaseId,
            lessonId,
            topicId,
            `Lesson ${lessonId}`,
            `slug-${lessonId}`,
            i + 1,
            `sha_${params.releaseId}_${lessonId}`,
          ]
        );
      }
    }
  }
}

async function setActiveRelease(
  pool: Pool,
  params: {
    rowNumber: number;
    examId: string;
    releaseId: string;
    namespace: string;
    liveSince?: Date | null;
  }
): Promise<void> {
  await pool.query(
    `INSERT INTO active_release (
       singleton_id, content_release_id, pinecone_namespace, exam_id, live_since
     )
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (singleton_id) DO UPDATE
       SET content_release_id = EXCLUDED.content_release_id,
           pinecone_namespace = EXCLUDED.pinecone_namespace,
           exam_id = EXCLUDED.exam_id,
           live_since = EXCLUDED.live_since`,
    [
      params.rowNumber,
      params.releaseId,
      params.namespace,
      params.examId,
      params.liveSince ?? null,
    ]
  );
}

async function seedAttempt(
  pool: Pool,
  params: {
    attemptId: string;
    learnerId: string;
    formId: string;
    formKind?: 'topic_test' | 'mock_exam';
    topicId?: string | null;
    pinnedReleaseId: string;
    pinnedNamespace: string;
    status?: 'in_progress' | 'submitted' | 'abandoned' | 'expired';
    isPractice?: boolean;
  }
): Promise<void> {
  await pool.query(
    `INSERT INTO attempts (
       id, learner_id, form_id, form_kind, topic_id,
       pinned_content_release_id, pinned_corpus_namespace, status, is_practice
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      params.attemptId,
      params.learnerId,
      params.formId,
      params.formKind ?? 'topic_test',
      params.topicId ?? null,
      params.pinnedReleaseId,
      params.pinnedNamespace,
      params.status ?? 'in_progress',
      params.isPractice ?? false,
    ]
  );
}

function createCountingQueryable(
  inner: VisibilityDbQueryable
): {
  db: VisibilityDbQueryable;
  sqlLog: string[];
  activeReleaseQueryCount(): number;
  reset(): void;
} {
  const sqlLog: string[] = [];
  const db: VisibilityDbQueryable = {
    async query<T extends QueryResultRow = QueryResultRow>(
      sql: string,
      params?: unknown[]
    ): Promise<QueryResult<T>> {
      sqlLog.push(sql);
      return inner.query<T>(sql, params);
    },
  };
  return {
    db,
    sqlLog,
    activeReleaseQueryCount: () =>
      sqlLog.filter((sql) => /\bFROM\s+active_release\b/i.test(sql)).length,
    reset: () => {
      sqlLog.length = 0;
    },
  };
}

describe('Server exam visibility core & session learner flags (#206, 206-visibility-core)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('exam_vis_206');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = 'http://127.0.0.1:3199';
    await runMigrations({ connectionString: db.connectionString });
    pool = await getDbPool();
  });

  beforeEach(async () => {
    setNodeEnv('test');
    await pool.query(
      `TRUNCATE TABLE
         attempts,
         lessons,
         topics,
         exam_domains,
         courses,
         active_release,
         release_pairs,
         content_releases,
         revoked_sessions,
         guest_ip_creations,
         learners
       RESTART IDENTITY CASCADE`
    );
  });

  afterEach(() => {
    setNodeEnv(ORIGINAL_NODE_ENV);
    resetAllTestAdapters();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    setNodeEnv(ORIGINAL_NODE_ENV);
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  describe('Session & learners lookup (zero extra DB queries)', () => {
    it('selects can_open_hidden_courses and chosen_exam_id in the existing learners query on both upsert and fast paths', async () => {
      const created = await upsertLearnerByWorkOsUserId('wos_vis_1', 'vis1@example.com');
      expect(created.canOpenHiddenCourses).toBe(false);
      expect(created.chosenExamId).toBeNull();

      await pool.query(
        `UPDATE learners
            SET can_open_hidden_courses = TRUE,
                chosen_exam_id = 'demo-f'
          WHERE id = $1`,
        [created.id]
      );

      // Spy on pool.query to verify zero extra DB queries on the read-only fast path!
      const querySpy = vi.spyOn(pool, 'query');
      const token = mintTestSessionToken({
        workosUserId: 'wos_vis_1',
        email: 'vis1@example.com',
        sessionId: 'sess_vis_fast_1',
      });
      const req = new Request('http://127.0.0.1:3199/api/course/home', {
        headers: { cookie: `${TEST_SESSION_COOKIE_NAME}=${token}` },
      });

      const resolved = await resolveAuthenticatedLearner(req);
      expect(querySpy).toHaveBeenCalledTimes(1);
      expect(resolved).toMatchObject({
        learnerId: created.id,
        userId: created.id,
        workosUserId: 'wos_vis_1',
        email: 'vis1@example.com',
        canOpenHiddenCourses: true,
        chosenExamId: 'demo-f',
      });

      // Email update path (ON CONFLICT DO UPDATE) preserves flags and returns them in RETURNING.
      const updated = await upsertLearnerForSession(
        'wos_vis_1',
        'vis1-new@example.com',
        'sess_vis_fast_2'
      );
      expect(updated).toMatchObject({
        id: created.id,
        email: 'vis1-new@example.com',
        canOpenHiddenCourses: true,
        chosenExamId: 'demo-f',
      });
    });

    it('keeps guest learners at canOpenHiddenCourses = false even if the DB column is flipped', async () => {
      const req = new Request('http://127.0.0.1:3199/api/lesson/session', {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.42' },
      });
      const minted = await createGuestLearnerWithIpLimit({ request: req, pool });
      expect(minted.ok).toBe(true);
      if (!minted.ok) return;

      expect(minted.learner.isGuest).toBe(true);
      expect(minted.learner.canOpenHiddenCourses).toBe(false);
      expect(minted.learner.chosenExamId).toBeNull();

      // Even if a guest row somehow has can_open_hidden_courses = TRUE in Postgres,
      // both guest session resolution and exam visibility deny hidden-course access.
      await pool.query(
        `UPDATE learners SET can_open_hidden_courses = TRUE WHERE id = $1`,
        [minted.learner.learnerId]
      );

      const guestReq = new Request('http://127.0.0.1:3199/api/lesson/session', {
        headers: { cookie: `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(minted.token)}` },
      });
      const resolvedGuest = await resolveGuestLearner(guestReq, pool);
      expect(resolvedGuest).toMatchObject({
        learnerId: minted.learner.learnerId,
        isGuest: true,
        canOpenHiddenCourses: false,
        chosenExamId: null,
      });

      const resolvedViaOrGuest = await resolveLearnerOrGuest(guestReq);
      expect(resolvedViaOrGuest).toMatchObject({
        learnerId: minted.learner.learnerId,
        isGuest: true,
        canOpenHiddenCourses: false,
      });
    });
  });

  describe('canViewerOpenHiddenCourses & normalizeGuideVersion', () => {
    it('denies hidden-course access to visitors, guests, empty IDs, and ordinary learners', () => {
      expect(canViewerOpenHiddenCourses(null)).toBe(false);
      expect(
        canViewerOpenHiddenCourses({
          id: '00000000-0000-0000-0000-000000000001',
          isGuest: true,
          canOpenHiddenCourses: true,
        })
      ).toBe(false);
      expect(
        canViewerOpenHiddenCourses({
          learnerId: '00000000-0000-0000-0000-000000000001',
          isGuest: true,
          canOpenHiddenCourses: true,
        })
      ).toBe(false);
      expect(
        canViewerOpenHiddenCourses({
          id: '   ',
          isGuest: false,
          canOpenHiddenCourses: true,
        })
      ).toBe(false);
      expect(
        canViewerOpenHiddenCourses({
          id: '00000000-0000-0000-0000-000000000001',
          isGuest: false,
          canOpenHiddenCourses: false,
        })
      ).toBe(false);
      expect(
        canViewerOpenHiddenCourses({
          id: '00000000-0000-0000-0000-000000000001',
          isGuest: false,
          canOpenHiddenCourses: true,
        })
      ).toBe(true);
      expect(
        canViewerOpenHiddenCourses({
          learnerId: '00000000-0000-0000-0000-000000000001',
          canOpenHiddenCourses: true,
        })
      ).toBe(true);
    });

    it('strips a single leading v/V prefix from guide versions', () => {
      expect(normalizeGuideVersion('v1.2')).toBe('1.2');
      expect(normalizeGuideVersion('V1.0')).toBe('1.0');
      expect(normalizeGuideVersion(' 1.2 ')).toBe('1.2');
      expect(normalizeGuideVersion('vv1.2')).toBe('v1.2');
    });
  });

  describe('openExams(viewer, db?)', () => {
    it('returns [] when active_release is empty', async () => {
      expect(await openExams(null, pool)).toEqual([]);
    });

    it('enforces ccar-f always open, hidden exams preview-only, live exams open to all, ordered by singleton_id ASC', async () => {
      await seedRelease(pool, {
        releaseId: 'rel_ccar_1',
        namespace: 'ns_ccar_1',
        examId: 'ccar-f',
        guideVersion: 'v1.2',
      });
      await seedRelease(pool, {
        releaseId: 'rel_demo_1',
        namespace: 'ns_demo_1',
        examId: 'demo-f',
        guideVersion: 'v1.0',
      });

      // Insert row 90 BEFORE row 1 to prove ordering is by singleton_id ASC, not insertion order.
      await setActiveRelease(pool, {
        rowNumber: 90,
        examId: 'demo-f',
        releaseId: 'rel_demo_1',
        namespace: 'ns_demo_1',
        liveSince: null, // Hidden Course
      });
      await setActiveRelease(pool, {
        rowNumber: 1,
        examId: 'ccar-f',
        releaseId: 'rel_ccar_1',
        namespace: 'ns_ccar_1',
        liveSince: null, // Unbackfilled post-0033 row 1 — still always open as 'live'!
      });

      const visitor: ExamViewer = null;
      const guestWithFlippedFlag: ExamViewer = {
        id: crypto.randomUUID(),
        isGuest: true,
        canOpenHiddenCourses: true,
      };
      const ordinaryLearner: ExamViewer = {
        id: crypto.randomUUID(),
        isGuest: false,
        canOpenHiddenCourses: false,
      };
      const previewLearnerById: ExamViewer = {
        id: crypto.randomUUID(),
        isGuest: false,
        canOpenHiddenCourses: true,
      };
      const previewLearnerByLearnerId: ExamViewer = {
        learnerId: crypto.randomUUID(),
        isGuest: false,
        canOpenHiddenCourses: true,
      };

      const expectedCcar = {
        examCode: 'ccar-f',
        rowNumber: 1,
        contract: getExamContract('ccar-f', '1.2'),
        releaseId: 'rel_ccar_1',
        namespace: 'ns_ccar_1',
        visibility: 'live',
      };
      const expectedDemoHidden = {
        examCode: 'demo-f',
        rowNumber: 90,
        contract: getExamContract('demo-f', '1.0'),
        releaseId: 'rel_demo_1',
        namespace: 'ns_demo_1',
        visibility: 'hidden',
      };

      // Hidden demo-f: ONLY non-guest preview learners see it.
      expect(await openExams(visitor, pool)).toEqual([expectedCcar]);
      expect(await openExams(guestWithFlippedFlag, pool)).toEqual([expectedCcar]);
      expect(await openExams(ordinaryLearner, pool)).toEqual([expectedCcar]);
      expect(await openExams(previewLearnerById, pool)).toEqual([
        expectedCcar,
        expectedDemoHidden,
      ]);
      expect(await openExams(previewLearnerByLearnerId, pool)).toEqual([
        expectedCcar,
        expectedDemoHidden,
      ]);

      // Flip demo-f LIVE (`live_since IS NOT NULL`): everyone sees both ordered by rowNumber ASC.
      await setActiveRelease(pool, {
        rowNumber: 90,
        examId: 'demo-f',
        releaseId: 'rel_demo_1',
        namespace: 'ns_demo_1',
        liveSince: new Date('2026-12-29T12:00:00Z'),
      });

      const expectedDemoLive = {
        ...expectedDemoHidden,
        visibility: 'live' as const,
      };
      for (const viewer of [
        visitor,
        guestWithFlippedFlag,
        ordinaryLearner,
        previewLearnerById,
      ]) {
        expect(await openExams(viewer, pool)).toEqual([expectedCcar, expectedDemoLive]);
      }
    });
  });

  describe('Guide version contract resolution & error semantics', () => {
    it('defaults ONLY minimal ccar-f rows missing courses to latest registered ccar-f contract (1.2)', async () => {
      await seedRelease(pool, {
        releaseId: 'rel_ccar_minimal',
        namespace: 'ns_ccar_minimal',
        examId: 'ccar-f',
        guideVersion: null, // No `courses` row!
      });
      await setActiveRelease(pool, {
        rowNumber: 1,
        examId: 'ccar-f',
        releaseId: 'rel_ccar_minimal',
        namespace: 'ns_ccar_minimal',
      });

      const exams = await openExams(null, pool);
      expect(exams).toHaveLength(1);
      expect(exams[0].contract).toBe(getDefaultCcarFContract());
      expect(exams[0].contract.guideVersion).toBe('1.2');
    });

    it('throws UnknownExamContractError on unknown courses.exam_guide_version (including on ccar-f when courses row exists)', async () => {
      await seedRelease(pool, {
        releaseId: 'rel_ccar_bad_ver',
        namespace: 'ns_ccar_bad_ver',
        examId: 'ccar-f',
        guideVersion: 'v9.9',
      });
      await setActiveRelease(pool, {
        rowNumber: 1,
        examId: 'ccar-f',
        releaseId: 'rel_ccar_bad_ver',
        namespace: 'ns_ccar_bad_ver',
      });

      await expect(openExams(null, pool)).rejects.toThrow(UnknownExamContractError);
      await expect(requireExam(null, { exam: 'ccar-f' }, pool)).rejects.toThrow(
        UnknownExamContractError
      );
    });

    it('throws MissingCourseMetadataError on missing non-ccar-f courses rows, while keeping hidden broken rows isolated from non-preview viewers', async () => {
      await seedRelease(pool, {
        releaseId: 'rel_ccar_ok',
        namespace: 'ns_ccar_ok',
        examId: 'ccar-f',
        guideVersion: '1.2',
      });
      await seedRelease(pool, {
        releaseId: 'rel_demo_no_course',
        namespace: 'ns_demo_no_course',
        examId: 'demo-f',
        guideVersion: null, // Missing `courses` row on non-ccar-f!
      });
      await setActiveRelease(pool, {
        rowNumber: 1,
        examId: 'ccar-f',
        releaseId: 'rel_ccar_ok',
        namespace: 'ns_ccar_ok',
      });
      await setActiveRelease(pool, {
        rowNumber: 90,
        examId: 'demo-f',
        releaseId: 'rel_demo_no_course',
        namespace: 'ns_demo_no_course',
        liveSince: null,
      });

      const preview: ExamViewer = {
        id: crypto.randomUUID(),
        isGuest: false,
        canOpenHiddenCourses: true,
      };

      // Visitors and ordinary learners do NOT see hidden demo-f and do not crash on it.
      const visitorExams = await openExams(null, pool);
      expect(visitorExams.map((e) => e.examCode)).toEqual(['ccar-f']);
      expect(await requireExam(null, { exam: 'demo-f' }, pool)).toBeNull();

      // Preview learner opening hidden demo-f without `courses` row throws MissingCourseMetadataError.
      await expect(openExams(preview, pool)).rejects.toThrow(MissingCourseMetadataError);
      await expect(requireExam(preview, { exam: 'demo-f' }, pool)).rejects.toThrow(
        MissingCourseMetadataError
      );

      // Once demo-f is live, visitors opening it ALSO throw MissingCourseMetadataError.
      await setActiveRelease(pool, {
        rowNumber: 90,
        examId: 'demo-f',
        releaseId: 'rel_demo_no_course',
        namespace: 'ns_demo_no_course',
        liveSince: new Date(),
      });
      await expect(openExams(null, pool)).rejects.toThrow(MissingCourseMetadataError);
    });

    it('throws UnknownExamContractError on non-ccar-f release with an unknown guide version', async () => {
      await seedRelease(pool, {
        releaseId: 'rel_demo_bad_ver',
        namespace: 'ns_demo_bad_ver',
        examId: 'demo-f',
        guideVersion: 'v4.2',
      });
      await setActiveRelease(pool, {
        rowNumber: 90,
        examId: 'demo-f',
        releaseId: 'rel_demo_bad_ver',
        namespace: 'ns_demo_bad_ver',
        liveSince: new Date(),
      });

      await expect(openExams(null, pool)).rejects.toThrow(UnknownExamContractError);
    });
  });

  describe('requireExam(viewer, target, db?) & Shared Lesson resolution', () => {
    const ordinary: ExamViewer = {
      id: crypto.randomUUID(),
      isGuest: false,
      canOpenHiddenCourses: false,
    };
    const preview: ExamViewer = {
      id: crypto.randomUUID(),
      isGuest: false,
      canOpenHiddenCourses: true,
    };

    beforeEach(async () => {
      await seedRelease(pool, {
        releaseId: 'rel_ccar_shared',
        namespace: 'ns_ccar_shared',
        examId: 'ccar-f',
        guideVersion: 'v1.2',
        lessonIds: ['topic-1-1-lesson-1', 'ccar-only-lesson', 'demof-shared-into-ccar'],
      });
      await seedRelease(pool, {
        releaseId: 'rel_demo_shared',
        namespace: 'ns_demo_shared',
        examId: 'demo-f',
        guideVersion: 'v1.0',
        lessonIds: ['topic-1-1-lesson-1', 'demof-own-lesson-1', 'demof-shared-into-ccar'],
      });
      await setActiveRelease(pool, {
        rowNumber: 1,
        examId: 'ccar-f',
        releaseId: 'rel_ccar_shared',
        namespace: 'ns_ccar_shared',
        liveSince: null,
      });
      await setActiveRelease(pool, {
        rowNumber: 90,
        examId: 'demo-f',
        releaseId: 'rel_demo_shared',
        namespace: 'ns_demo_shared',
        liveSince: null, // Hidden initially
      });
    });

    it('treats closed and unknown exams and IDs identically (all return null)', async () => {
      // Explicit exam code
      expect((await requireExam(ordinary, { exam: 'CCAR-F' }, pool))?.examCode).toBe('ccar-f');
      expect((await requireExam(ordinary, { exam: 'CCA-F' }, pool))?.examCode).toBe('ccar-f');
      expect(await requireExam(ordinary, { exam: 'demo-f' }, pool)).toBeNull();
      expect(await requireExam(ordinary, { exam: 'unknown-exam' }, pool)).toBeNull();
      expect(await requireExam(ordinary, { exam: '' }, pool)).toBeNull();
      expect(await requireExam(ordinary, {}, pool)).toBeNull();

      // Preview sees hidden demo-f
      const demoCtx = await requireExam(preview, { exam: 'DEMO-F' }, pool);
      expect(demoCtx).toMatchObject({
        examCode: 'demo-f',
        rowNumber: 90,
        releaseId: 'rel_demo_shared',
        namespace: 'ns_demo_shared',
        visibility: 'hidden',
      });

      // Exam-owned IDs via examOfId
      expect((await requireExam(ordinary, { id: 'topic-1-1' }, pool))?.examCode).toBe('ccar-f');
      expect(await requireExam(ordinary, { id: 'demof-topic-1-1' }, pool)).toBeNull();
      expect(await requireExam(ordinary, { id: 'ccdvf-topic-1-1' }, pool)).toBeNull();
      expect(await requireExam(ordinary, { id: '   ' }, pool)).toBeNull();
      expect((await requireExam(preview, { id: 'demof-mock-1' }, pool))?.examCode).toBe('demo-f');

      // Both exam & id agreeing vs disagreeing
      expect(
        (await requireExam(preview, { exam: 'demo-f', id: 'demof-mock-1' }, pool))?.examCode
      ).toBe('demo-f');
      expect(
        await requireExam(preview, { exam: 'ccar-f', id: 'demof-mock-1' }, pool)
      ).toBeNull();
      expect(
        await requireExam(preview, { exam: 'demo-f', id: 'topic-1-1' }, pool)
      ).toBeNull();
    });

    it('resolves own Lessons and Shared Lessons with exact precedence (requested open exam -> home exam -> first open course)', async () => {
      // 1. Own Lesson of hidden demo-f: identical null to unknown lesson for non-preview; open for preview.
      expect(await requireExam(null, { lessonId: 'demof-own-lesson-1' }, pool)).toBeNull();
      expect(await requireExam(ordinary, { lessonId: 'demof-own-lesson-1' }, pool)).toBeNull();
      expect(await requireExam(ordinary, { lessonId: 'does-not-exist' }, pool)).toBeNull();
      expect(await requireExam(ordinary, { lessonId: '   ' }, pool)).toBeNull();
      expect(
        (await requireExam(preview, { lessonId: 'demof-own-lesson-1' }, pool))?.examCode
      ).toBe('demo-f');

      // 2. Shared Lesson `topic-1-1-lesson-1` (home = ccar-f, also in demo-f) while demo-f is HIDDEN:
      //    Ordinary learner requesting closed `?exam=demo-f` gets identical fallback to unknown `?exam=bogus` -> ccar-f.
      expect(
        (
          await requireExam(
            ordinary,
            { lessonId: 'topic-1-1-lesson-1', exam: 'demo-f' },
            pool
          )
        )?.examCode
      ).toBe('ccar-f');
      expect(
        (
          await requireExam(
            ordinary,
            { lessonId: 'topic-1-1-lesson-1', exam: 'bogus-exam' },
            pool
          )
        )?.examCode
      ).toBe('ccar-f');
      // Preview learner CAN open it under hidden demo-f when requested, and defaults to home ccar-f when omitted.
      expect(
        (
          await requireExam(
            preview,
            { lessonId: 'topic-1-1-lesson-1', exam: 'demo-f' },
            pool
          )
        )?.examCode
      ).toBe('demo-f');
      expect(
        (await requireExam(preview, { lessonId: 'topic-1-1-lesson-1' }, pool))?.examCode
      ).toBe('ccar-f');

      // 3. Reverse Shared Lesson `demof-shared-into-ccar` (home = demo-f, copied into ccar-f) while demo-f is HIDDEN:
      //    - Ordinary learner: home (demo-f) is closed -> falls back to open Course holding it (ccar-f)!
      //    - Preview learner: home (demo-f) is open -> defaults to home (demo-f), unless `?exam=ccar-f` is requested!
      expect(
        (await requireExam(ordinary, { lessonId: 'demof-shared-into-ccar' }, pool))?.examCode
      ).toBe('ccar-f');
      expect(
        (
          await requireExam(
            ordinary,
            { lessonId: 'demof-shared-into-ccar', exam: 'demo-f' },
            pool
          )
        )?.examCode
      ).toBe('ccar-f');
      expect(
        (await requireExam(preview, { lessonId: 'demof-shared-into-ccar' }, pool))?.examCode
      ).toBe('demo-f');
      expect(
        (
          await requireExam(
            preview,
            { lessonId: 'demof-shared-into-ccar', exam: 'ccar-f' },
            pool
          )
        )?.examCode
      ).toBe('ccar-f');

      // 4. Requested open exam that does NOT contain the lesson is ignored and falls back to home exam.
      expect(
        (
          await requireExam(
            preview,
            { lessonId: 'ccar-only-lesson', exam: 'demo-f' },
            pool
          )
        )?.examCode
      ).toBe('ccar-f');

      // 5. openExamsForLesson exposes homeExamCode and all openCourses ordered by live row number.
      const forPreview = await openExamsForLesson(preview, 'topic-1-1-lesson-1', pool);
      expect(forPreview.homeExamCode).toBe('ccar-f');
      expect(forPreview.openCourses.map((e) => e.examCode)).toEqual(['ccar-f', 'demo-f']);

      const forOrdinary = await openExamsForLesson(ordinary, 'topic-1-1-lesson-1', pool);
      expect(forOrdinary.homeExamCode).toBe('ccar-f');
      expect(forOrdinary.openCourses.map((e) => e.examCode)).toEqual(['ccar-f']);

      // 6. Outside NODE_ENV === 'test', demo-f code and demof- IDs return null cleanly.
      setNodeEnv('production');
      expect(await requireExam(preview, { exam: 'demo-f' }, pool)).toBeNull();
      expect(await requireExam(preview, { id: 'demof-topic-1-1' }, pool)).toBeNull();
    });
  });

  describe('examOfAttempt(viewer, attemptId, db?)', () => {
    it('loads owned attempts via pinned release without checking hidden state, rejects non-owners/visitors, and computes isCourseOpen accurately', async () => {
      const owner = await upsertLearnerByWorkOsUserId('wos_attempt_owner', 'owner@example.com');
      const other = await upsertLearnerByWorkOsUserId('wos_attempt_other', 'other@example.com');

      // Seed ccar-f + two sequential demo-f releases (v1 pinned by attempt, v2 later activated & hidden).
      await seedRelease(pool, {
        releaseId: 'rel_ccar_a1',
        namespace: 'ns_ccar_a1',
        examId: 'ccar-f',
        guideVersion: null, // minimal ccar-f missing courses -> defaults to 1.2
      });
      await seedRelease(pool, {
        releaseId: 'rel_demo_pinned_v1',
        namespace: 'ns_demo_pinned_v1',
        examId: 'demo-f',
        guideVersion: 'v1.0',
      });
      await seedRelease(pool, {
        releaseId: 'rel_demo_active_v2',
        namespace: 'ns_demo_active_v2',
        examId: 'demo-f',
        guideVersion: '1.0',
      });
      await setActiveRelease(pool, {
        rowNumber: 1,
        examId: 'ccar-f',
        releaseId: 'rel_ccar_a1',
        namespace: 'ns_ccar_a1',
      });
      await setActiveRelease(pool, {
        rowNumber: 90,
        examId: 'demo-f',
        releaseId: 'rel_demo_active_v2',
        namespace: 'ns_demo_active_v2',
        liveSince: null, // Hidden AFTER attempt started!
      });

      await seedAttempt(pool, {
        attemptId: 'att_demo_pinned',
        learnerId: owner.id,
        formId: 'demof-topic-1-test',
        formKind: 'topic_test',
        topicId: 'demof-topic-1',
        pinnedReleaseId: 'rel_demo_pinned_v1',
        pinnedNamespace: 'ns_demo_pinned_v1',
        status: 'in_progress',
      });
      await seedAttempt(pool, {
        attemptId: 'att_ccar_minimal',
        learnerId: owner.id,
        formId: 'topic-1-1-test',
        formKind: 'topic_test',
        topicId: 'topic-1-1',
        pinnedReleaseId: 'rel_ccar_a1',
        pinnedNamespace: 'ns_ccar_a1',
        status: 'submitted',
        isPractice: true,
      });

      // Visitor, empty attemptId, unknown attempt, and non-owner (even preview!) all get null.
      expect(await examOfAttempt(null, 'att_demo_pinned', pool)).toBeNull();
      expect(await examOfAttempt(owner, '   ', pool)).toBeNull();
      expect(await examOfAttempt(owner, 'att_does_not_exist', pool)).toBeNull();
      expect(
        await examOfAttempt(
          { id: other.id, isGuest: false, canOpenHiddenCourses: true },
          'att_demo_pinned',
          pool
        )
      ).toBeNull();

      // Ordinary owner still accesses their hidden-course attempt via PINNED release/namespace with isCourseOpen: false!
      const hiddenForOrdinary = await examOfAttempt(owner, 'att_demo_pinned', pool);
      expect(hiddenForOrdinary).not.toBeNull();
      expect(hiddenForOrdinary!.exam).toEqual({
        examCode: 'demo-f',
        rowNumber: 90,
        contract: getExamContract('demo-f', '1.0'),
        releaseId: 'rel_demo_pinned_v1',
        namespace: 'ns_demo_pinned_v1',
        visibility: 'hidden',
      });
      expect(hiddenForOrdinary!.isCourseOpen).toBe(false);
      expect(hiddenForOrdinary!.attempt).toMatchObject({
        id: 'att_demo_pinned',
        learnerId: owner.id,
        formId: 'demof-topic-1-test',
        formKind: 'topic_test',
        topicId: 'demof-topic-1',
        pinnedContentReleaseId: 'rel_demo_pinned_v1',
        pinnedCorpusNamespace: 'ns_demo_pinned_v1',
        status: 'in_progress',
        isPractice: false,
      });

      // Preview owner gets the same pinned release/namespace with isCourseOpen: true!
      const hiddenForPreview = await examOfAttempt(
        { learnerId: owner.id, isGuest: false, canOpenHiddenCourses: true },
        'att_demo_pinned',
        pool
      );
      expect(hiddenForPreview!.exam.releaseId).toBe('rel_demo_pinned_v1');
      expect(hiddenForPreview!.exam.namespace).toBe('ns_demo_pinned_v1');
      expect(hiddenForPreview!.exam.visibility).toBe('hidden');
      expect(hiddenForPreview!.isCourseOpen).toBe(true);

      // When demo-f becomes live again, ordinary owner sees visibility: 'live' & isCourseOpen: true (still pinned to v1!).
      await setActiveRelease(pool, {
        rowNumber: 90,
        examId: 'demo-f',
        releaseId: 'rel_demo_active_v2',
        namespace: 'ns_demo_active_v2',
        liveSince: new Date(),
      });
      const liveForOrdinary = await examOfAttempt(owner, 'att_demo_pinned', pool);
      expect(liveForOrdinary!.exam.releaseId).toBe('rel_demo_pinned_v1');
      expect(liveForOrdinary!.exam.visibility).toBe('live');
      expect(liveForOrdinary!.isCourseOpen).toBe(true);

      // When demo-f is removed from active_release completely, attempt STILL resolves with rowNumber 90 & isCourseOpen: false!
      await pool.query(`DELETE FROM active_release WHERE singleton_id = 90`);
      const removedActive = await examOfAttempt(owner, 'att_demo_pinned', pool);
      expect(removedActive!.exam).toEqual({
        examCode: 'demo-f',
        rowNumber: 90,
        contract: getExamContract('demo-f', '1.0'),
        releaseId: 'rel_demo_pinned_v1',
        namespace: 'ns_demo_pinned_v1',
        visibility: 'hidden',
      });
      expect(removedActive!.isCourseOpen).toBe(false);

      // Minimal ccar-f attempt without courses row defaults to 1.2 contract and isCourseOpen: true.
      const ccarRes = await examOfAttempt(owner, 'att_ccar_minimal', pool);
      expect(ccarRes!.exam.contract).toBe(getDefaultCcarFContract());
      expect(ccarRes!.exam.visibility).toBe('live');
      expect(ccarRes!.isCourseOpen).toBe(true);
      expect(ccarRes!.attempt.isPractice).toBe(true);

      // Non-ccar-f pinned release missing courses row throws MissingCourseMetadataError.
      await seedRelease(pool, {
        releaseId: 'rel_demo_no_course_pin',
        namespace: 'ns_demo_no_course_pin',
        examId: 'demo-f',
        guideVersion: null,
      });
      await seedAttempt(pool, {
        attemptId: 'att_demo_missing_course',
        learnerId: owner.id,
        formId: 'demof-topic-1-test',
        pinnedReleaseId: 'rel_demo_no_course_pin',
        pinnedNamespace: 'ns_demo_no_course_pin',
        status: 'submitted',
      });
      await expect(examOfAttempt(owner, 'att_demo_missing_course', pool)).rejects.toThrow(
        MissingCourseMetadataError
      );
    });
  });

  describe('activeReleaseForExam(examCode, db?)', () => {
    it('ignores live_since, strictly matches the requested exam, and never falls back to another exam', async () => {
      await seedRelease(pool, {
        releaseId: 'rel_ccar_act',
        namespace: 'ns_ccar_act',
        examId: 'ccar-f',
        guideVersion: '1.2',
      });
      await seedRelease(pool, {
        releaseId: 'rel_demo_act',
        namespace: 'ns_demo_act',
        examId: 'demo-f',
        guideVersion: '1.0',
      });
      await setActiveRelease(pool, {
        rowNumber: 1,
        examId: 'ccar-f',
        releaseId: 'rel_ccar_act',
        namespace: 'ns_ccar_act',
        liveSince: null,
      });
      await setActiveRelease(pool, {
        rowNumber: 90,
        examId: 'demo-f',
        releaseId: 'rel_demo_act',
        namespace: 'ns_demo_act',
        liveSince: null, // Hidden, yet activeReleaseForExam MUST still resolve it!
      });

      expect(await activeReleaseForExam('CCAR-F', pool)).toEqual({
        examCode: 'ccar-f',
        releaseId: 'rel_ccar_act',
        namespace: 'ns_ccar_act',
      });
      expect(await activeReleaseForExam('demo-f', pool)).toEqual({
        examCode: 'demo-f',
        releaseId: 'rel_demo_act',
        namespace: 'ns_demo_act',
      });

      // Unactivated registered exam returns null — NEVER falls back to row 1 (ccar-f)!
      expect(await activeReleaseForExam('ccdv-f', pool)).toBeNull();
      expect(await activeReleaseForExam('unknown-exam', pool)).toBeNull();

      // Outside NODE_ENV === 'test', demo-f returns null.
      setNodeEnv('production');
      expect(await activeReleaseForExam('demo-f', pool)).toBeNull();
    });
  });

  describe('Per-request active_release caching (at most 1 query per request)', () => {
    it('executes at most 1 active_release query across sequential and concurrent calls inside withExamVisibilityCache, and refreshes on the next request', async () => {
      const owner = await upsertLearnerByWorkOsUserId('wos_cache_1', 'cache1@example.com');
      await seedRelease(pool, {
        releaseId: 'rel_ccar_c1',
        namespace: 'ns_ccar_c1',
        examId: 'ccar-f',
        guideVersion: '1.2',
        lessonIds: ['topic-1-1-lesson-1'],
      });
      await seedRelease(pool, {
        releaseId: 'rel_demo_c1',
        namespace: 'ns_demo_c1',
        examId: 'demo-f',
        guideVersion: '1.0',
        lessonIds: ['topic-1-1-lesson-1'],
      });
      await setActiveRelease(pool, {
        rowNumber: 1,
        examId: 'ccar-f',
        releaseId: 'rel_ccar_c1',
        namespace: 'ns_ccar_c1',
      });
      await setActiveRelease(pool, {
        rowNumber: 90,
        examId: 'demo-f',
        releaseId: 'rel_demo_c1',
        namespace: 'ns_demo_c1',
        liveSince: null,
      });
      await seedAttempt(pool, {
        attemptId: 'att_cache_1',
        learnerId: owner.id,
        formId: 'demof-topic-1-test',
        pinnedReleaseId: 'rel_demo_c1',
        pinnedNamespace: 'ns_demo_c1',
      });

      const counted = createCountingQueryable(pool);
      const preview: ExamViewer = {
        id: owner.id,
        isGuest: false,
        canOpenHiddenCourses: true,
      };

      // Request 1: concurrent + sequential + nested withExamVisibilityCache calls -> EXACTLY 1 active_release query!
      await withExamVisibilityCache(async () => {
        const [opened, byCode, byId, byLesson, activeDemo] = await Promise.all([
          openExams(preview, counted.db),
          requireExam(preview, { exam: 'demo-f' }, counted.db),
          requireExam(null, { id: 'topic-1-1' }, counted.db),
          requireExam(preview, { lessonId: 'topic-1-1-lesson-1', exam: 'demo-f' }, counted.db),
          activeReleaseForExam('demo-f', counted.db),
        ]);
        expect(opened.map((e) => e.examCode)).toEqual(['ccar-f', 'demo-f']);
        expect(byCode?.examCode).toBe('demo-f');
        expect(byId?.examCode).toBe('ccar-f');
        expect(byLesson?.examCode).toBe('demo-f');
        expect(activeDemo?.releaseId).toBe('rel_demo_c1');

        const attemptRes = await withExamVisibilityCache(() =>
          examOfAttempt(owner, 'att_cache_1', counted.db)
        );
        expect(attemptRes?.isCourseOpen).toBe(false);
        expect(await openExams(null, counted.db)).toHaveLength(1);
      });

      expect(counted.activeReleaseQueryCount()).toBe(1);

      // Flip demo-f LIVE between requests -> Request 2 executes 1 fresh query and sees the new state!
      await setActiveRelease(pool, {
        rowNumber: 90,
        examId: 'demo-f',
        releaseId: 'rel_demo_c1',
        namespace: 'ns_demo_c1',
        liveSince: new Date(),
      });

      counted.reset();
      await withExamVisibilityCache(async () => {
        const visitorExams = await openExams(null, counted.db);
        expect(visitorExams.map((e) => e.examCode)).toEqual(['ccar-f', 'demo-f']);
        const attemptRes = await examOfAttempt(owner, 'att_cache_1', counted.db);
        expect(attemptRes?.isCourseOpen).toBe(true);
      });
      expect(counted.activeReleaseQueryCount()).toBe(1);
    });

    it('memoizes per Request via { request } option and per explicit { cache } handle, and evicts transient failures', async () => {
      await seedRelease(pool, {
        releaseId: 'rel_ccar_r1',
        namespace: 'ns_ccar_r1',
        examId: 'ccar-f',
        guideVersion: '1.2',
      });
      await setActiveRelease(pool, {
        rowNumber: 1,
        examId: 'ccar-f',
        releaseId: 'rel_ccar_r1',
        namespace: 'ns_ccar_r1',
      });

      const counted = createCountingQueryable(pool);
      const req1 = new Request('http://127.0.0.1:3199/api/course/home');
      const req2 = new Request('http://127.0.0.1:3199/api/course/home');

      await openExams(null, counted.db, { request: req1 });
      await requireExam(null, { exam: 'ccar-f' }, counted.db, { request: req1 });
      await activeReleaseForExam('ccar-f', counted.db, { request: req1 });
      expect(counted.activeReleaseQueryCount()).toBe(1);

      // A separate Request executes a fresh query.
      await openExams(null, counted.db, { request: req2 });
      expect(counted.activeReleaseQueryCount()).toBe(2);

      // Explicit cache holder deduplicates calls too.
      counted.reset();
      const cache = createExamVisibilityCache();
      await Promise.all([
        openExams(null, counted.db, { cache }),
        requireExam(null, { exam: 'ccar-f' }, counted.db, { cache }),
        activeReleaseForExam('ccar-f', counted.db, { cache }),
      ]);
      expect(counted.activeReleaseQueryCount()).toBe(1);

      // Transient error does NOT poison the cache holder for a retry.
      let attemptCount = 0;
      const flakyDb: VisibilityDbQueryable = {
        async query<T extends QueryResultRow = QueryResultRow>(
          sql: string,
          params?: unknown[]
        ): Promise<QueryResult<T>> {
          attemptCount += 1;
          if (attemptCount === 1) {
            throw new Error('simulated transient DB timeout');
          }
          return pool.query<T>(sql, params);
        },
      };
      const retryCache = createExamVisibilityCache();
      await expect(openExams(null, flakyDb, { cache: retryCache })).rejects.toThrow(
        'simulated transient DB timeout'
      );
      const recovered = await openExams(null, flakyDb, { cache: retryCache });
      expect(recovered.map((e) => e.examCode)).toEqual(['ccar-f']);
      expect(attemptCount).toBe(2);
    });

    it('works end-to-end with default getDbPool() (db omitted) and AuthenticatedLearner from resolveAuthenticatedLearner', async () => {
      const learnerRow = await upsertLearnerByWorkOsUserId(
        'wos_e2e_vis_preview',
        'e2e-preview@example.com'
      );
      await pool.query(
        `UPDATE learners
            SET can_open_hidden_courses = TRUE,
                chosen_exam_id = 'demo-f'
          WHERE id = $1`,
        [learnerRow.id]
      );
      await seedRelease(pool, {
        releaseId: 'rel_ccar_e2e',
        namespace: 'ns_ccar_e2e',
        examId: 'ccar-f',
        guideVersion: 'v1.2',
        lessonIds: ['topic-1-1-lesson-1'],
      });
      await seedRelease(pool, {
        releaseId: 'rel_demo_e2e',
        namespace: 'ns_demo_e2e',
        examId: 'demo-f',
        guideVersion: 'v1.0',
        lessonIds: ['demof-e2e-lesson-1'],
      });
      await setActiveRelease(pool, {
        rowNumber: 1,
        examId: 'ccar-f',
        releaseId: 'rel_ccar_e2e',
        namespace: 'ns_ccar_e2e',
      });
      await setActiveRelease(pool, {
        rowNumber: 90,
        examId: 'demo-f',
        releaseId: 'rel_demo_e2e',
        namespace: 'ns_demo_e2e',
        liveSince: null,
      });
      await seedAttempt(pool, {
        attemptId: 'att_e2e_demo',
        learnerId: learnerRow.id,
        formId: 'demof-topic-1-test',
        pinnedReleaseId: 'rel_demo_e2e',
        pinnedNamespace: 'ns_demo_e2e',
      });

      const token = mintTestSessionToken({
        workosUserId: 'wos_e2e_vis_preview',
        email: 'e2e-preview@example.com',
        sessionId: 'sess_e2e_vis_preview',
      });
      const req = new Request('http://127.0.0.1:3199/api/course/home', {
        headers: { cookie: `${TEST_SESSION_COOKIE_NAME}=${token}` },
      });
      const viewer = await resolveAuthenticatedLearner(req);
      expect(viewer?.canOpenHiddenCourses).toBe(true);
      expect(viewer?.chosenExamId).toBe('demo-f');

      const querySpy = vi.spyOn(pool, 'query');
      await withExamVisibilityCache(async () => {
        const opened = await openExams(viewer);
        const byLesson = await requireExam(viewer, { lessonId: 'demof-e2e-lesson-1' });
        const attRes = await examOfAttempt(viewer, 'att_e2e_demo');
        const activeDemo = await activeReleaseForExam('demo-f');

        expect(opened.map((e) => e.examCode)).toEqual(['ccar-f', 'demo-f']);
        expect(byLesson?.examCode).toBe('demo-f');
        expect(attRes?.isCourseOpen).toBe(true);
        expect(attRes?.exam.releaseId).toBe('rel_demo_e2e');
        expect(activeDemo?.releaseId).toBe('rel_demo_e2e');
      });

      const activeReleaseQueries = querySpy.mock.calls.filter(
        ([sql]) => typeof sql === 'string' && /\bFROM\s+active_release\b/i.test(sql)
      );
      expect(activeReleaseQueries).toHaveLength(1);
    });
  });

  describe('listActiveReleasesForDrift(db, options?) (#222)', () => {
    it('returns live releases when liveOnly=true (default), all active releases when liveOnly=false, queries only active_release, and filters/normalizes examCode', async () => {
      // Seed minimal releases WITHOUT courses rows to prove drift lookup never depends on courses/contracts.
      await seedRelease(pool, {
        releaseId: 'rel_drift_ccar',
        namespace: 'ns_drift_ccar',
        examId: 'ccar-f',
        guideVersion: null,
      });
      await seedRelease(pool, {
        releaseId: 'rel_drift_ccdv',
        namespace: 'ns_drift_ccdv',
        examId: 'ccdv-f',
        guideVersion: null,
      });
      await seedRelease(pool, {
        releaseId: 'rel_drift_demo',
        namespace: 'ns_drift_demo',
        examId: 'demo-f',
        guideVersion: null,
      });

      const liveSince = new Date('2026-12-30T10:00:00Z');
      // Insert out of singleton_id order to verify ORDER BY singleton_id ASC.
      await setActiveRelease(pool, {
        rowNumber: 90,
        examId: 'demo-f',
        releaseId: 'rel_drift_demo',
        namespace: 'ns_drift_demo',
        liveSince: null, // Hidden Course
      });
      await setActiveRelease(pool, {
        rowNumber: 2,
        examId: 'ccdv-f',
        releaseId: 'rel_drift_ccdv',
        namespace: 'ns_drift_ccdv',
        liveSince, // Live Course
      });
      await setActiveRelease(pool, {
        rowNumber: 1,
        examId: 'ccar-f',
        releaseId: 'rel_drift_ccar',
        namespace: 'ns_drift_ccar',
        liveSince: null, // ccar-f is ALWAYS live even when live_since is null
      });

      const counted = createCountingQueryable(pool);

      // Default (liveOnly = true): ccar-f + live ccdv-f only; hidden demo-f skipped!
      const liveDefault = await listActiveReleasesForDrift(counted.db);
      expect(liveDefault).toEqual([
        {
          examCode: 'ccar-f',
          rowNumber: 1,
          releaseId: 'rel_drift_ccar',
          namespace: 'ns_drift_ccar',
          visibility: 'live',
          liveSince: null,
        },
        {
          examCode: 'ccdv-f',
          rowNumber: 2,
          releaseId: 'rel_drift_ccdv',
          namespace: 'ns_drift_ccdv',
          visibility: 'live',
          liveSince: liveSince.toISOString(),
        },
      ]);
      // Must query ONLY active_release (never courses).
      expect(counted.sqlLog).toHaveLength(1);
      expect(counted.sqlLog[0]).toMatch(/\bFROM\s+active_release\b/i);
      expect(counted.sqlLog[0]).not.toMatch(/\bcourses\b/i);

      // liveOnly = false (boolean shorthand and options object): includes hidden demo-f in row order.
      const allBool = await listActiveReleasesForDrift(pool, false);
      const allObj = await listActiveReleasesForDrift(pool, { liveOnly: false });
      expect(allBool).toEqual(allObj);
      expect(allObj.map((r) => ({ exam: r.examCode, vis: r.visibility }))).toEqual([
        { exam: 'ccar-f', vis: 'live' },
        { exam: 'ccdv-f', vis: 'live' },
        { exam: 'demo-f', vis: 'hidden' },
      ]);

      // examCode filter normalizes aliases and honors liveOnly.
      expect(
        (await listActiveReleasesForDrift(pool, { liveOnly: true, examCode: 'CCA-F' })).map(
          (r) => r.examCode
        )
      ).toEqual(['ccar-f']);
      expect(
        await listActiveReleasesForDrift(pool, { liveOnly: true, examCode: 'DEMO-F' })
      ).toEqual([]);
      expect(
        (await listActiveReleasesForDrift(pool, { liveOnly: false, examCode: 'DEMO-F' })).map(
          (r) => r.releaseId
        )
      ).toEqual(['rel_drift_demo']);

      // Unknown exam code rejects loudly.
      await expect(
        listActiveReleasesForDrift(pool, { liveOnly: true, examCode: 'not-an-exam' })
      ).rejects.toThrow(UnknownExamCodeError);

      // Outside NODE_ENV === 'test', demo-f rows are skipped and demo-f filter throws.
      setNodeEnv('production');
      expect(
        (await listActiveReleasesForDrift(pool, { liveOnly: false })).map((r) => r.examCode)
      ).toEqual(['ccar-f', 'ccdv-f']);
      await expect(
        listActiveReleasesForDrift(pool, { liveOnly: false, examCode: 'demo-f' })
      ).rejects.toThrow(UnknownExamCodeError);
    });
  });
});
