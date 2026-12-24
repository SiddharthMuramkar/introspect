import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { assertNoSecretFields } from '@/lib/content/projections';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import {
  TEST_SESSION_COOKIE_NAME,
  mintTestSessionToken,
  resetAllTestAdapters,
} from '@/lib/testing/adapters';
import { resolveCourseHomePrimaryAction } from '@/lib/course/home-service';
import type { CourseHomeDTO, TopicDetailDTO } from '@/lib/course/home-service';
import { GET as courseHomeGet } from '@/app/api/course/home/route';
import { GET as topicDetailGet } from '@/app/api/course/topics/[topicId]/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { seedMultiDomainCourseRelease, upsertTestLessonProgress } from './seed-fixtures';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

describe('Ticket #29 — Course Home, Primary Action Resolver, Topic Detail & Multi-Learner Isolation', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t29');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    await runMigrations({ connectionString: db.connectionString });
    await seedMultiDomainCourseRelease({
      connectionString: db.connectionString,
      releaseId: 'rel-t29-multi-v1',
      namespace: 'ns-t29-multi-v1',
      activate: true,
    });
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  it('rejects unauthenticated requests to /api/course/home and /api/course/topics/[topicId] with 401 (and never falls back to cookies on invalid Bearer)', async () => {
    const unauthHome = await courseHomeGet(new Request(`${APP_ORIGIN}/api/course/home`));
    expect(unauthHome.status).toBe(401);

    const unauthTopic = await topicDetailGet(
      new Request(`${APP_ORIGIN}/api/course/topics/topic-1-2`),
      { params: Promise.resolve({ topicId: 'topic-1-2' }) }
    );
    expect(unauthTopic.status).toBe(401);

    const validCookie = mintTestSessionToken({
      workosUserId: 'wos_t29_cookie_only',
      email: 'cookie-only@example.com',
    });
    const invalidBearerWithCookie = await courseHomeGet(
      new Request(`${APP_ORIGIN}/api/course/home`, {
        headers: {
          Authorization: 'Bearer invalid.jwt.token',
          Cookie: cookieHeader(validCookie),
        },
      })
    );
    expect(invalidBearerWithCookie.status).toBe(401);
  });

  it('serves brand-new learner Course Home with all 5 weighted Exam Domains (27/18/20/20/15%), Lesson 1.1 CTA, quiet baseline Mock Exam 1 & Course overview links, zero hard locks, and zero secrets', async () => {
    const token = mintTestSessionToken({
      workosUserId: 'wos_t29_brand_new',
      email: 'new-learner@example.com',
      sessionId: 'sess_t29_new_1',
    });

    const res = await courseHomeGet(
      new Request(`${APP_ORIGIN}/api/course/home`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(res.status).toBe(200);

    const body = (await res.json()) as CourseHomeDTO;
    assertNoSecretFields(body, 'GET /api/course/home');
    expect(JSON.stringify(body)).not.toContain('SECRET_RATIONALE');
    expect(JSON.stringify(body)).not.toContain('SECRET_EXPLANATION');

    // All 5 canonical weighted Exam Domains in order
    expect(body.examDomains.map((d) => [d.domainId, d.weightPercent])).toEqual([
      ['d1', 27],
      ['d2', 18],
      ['d3', 20],
      ['d4', 20],
      ['d5', 15],
    ]);

    // Brand-new learner primary action points to Lesson 1.1 + quiet Mock Exam 1 & Course overview links
    expect(body.primaryAction.kind).toBe('start_lesson');
    expect(body.primaryAction.isBrandNewLearner).toBe(true);
    expect(body.primaryAction.lessonId).toBe('topic-1-1-lesson-1');
    expect(body.primaryAction.ctaHref).toBe('/lessons/topic-1-1-lesson-1');
    expect(body.primaryAction.ctaLabel).toContain('Lesson 1.1');

    const secondaryHrefs = body.primaryAction.secondaryActions.map((a) => a.href);
    expect(secondaryHrefs).toContain('/mocks/mock-exam-1');
    expect(secondaryHrefs).toContain('/course/overview');

    // Zero hard locks & clean 0/N lesson counts on every Topic
    const allTopics = body.examDomains.flatMap((d) => d.topics);
    expect(allTopics.length).toBeGreaterThanOrEqual(6);
    for (const topic of allTopics) {
      expect(topic.unlocked).toBe(true);
      expect(topic.completedLessons).toBe(0);
      expect(topic.inProgressLessons).toBe(0);
      expect(topic.totalLessons).toBeGreaterThanOrEqual(1);
    }
  });

  it('prioritizes the most recently updated in_progress Lesson, updates per-Topic counts, isolates learners strictly, and handles all-lessons-completed + activeAttempt seam', async () => {
    const learnerA = await upsertLearnerByWorkOsUserId('wos_t29_learner_a', 'shared-email@example.com');
    const learnerB = await upsertLearnerByWorkOsUserId('wos_t29_learner_b', 'shared-email@example.com');
    expect(learnerA.id).not.toBe(learnerB.id);

    const tokenA = mintTestSessionToken({
      workosUserId: learnerA.workosUserId,
      email: learnerA.email,
      sessionId: 'sess_t29_a_1',
    });
    const tokenB = mintTestSessionToken({
      workosUserId: learnerB.workosUserId,
      email: learnerB.email,
      sessionId: 'sess_t29_b_1',
    });

    // Learner A completes Lesson 1.1 and has two in_progress Lessons (3.1.2 newer than 1.2.1)
    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learnerA.id,
      lessonId: 'topic-1-1-lesson-1',
      status: 'completed',
      updatedAtIso: '2026-12-23T10:00:00.000Z',
    });
    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learnerA.id,
      lessonId: 'topic-1-2-lesson-1',
      status: 'in_progress',
      updatedAtIso: '2026-12-23T10:15:00.000Z',
    });
    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learnerA.id,
      lessonId: 'topic-3-1-lesson-2',
      status: 'in_progress',
      updatedAtIso: '2026-12-23T10:45:00.000Z',
    });

    const homeARes = await courseHomeGet(
      new Request(`${APP_ORIGIN}/api/course/home`, {
        headers: { Cookie: cookieHeader(tokenA) },
      })
    );
    expect(homeARes.status).toBe(200);
    const homeA = (await homeARes.json()) as CourseHomeDTO;

    // Priority 1: most recently updated in_progress Lesson is topic-3-1-lesson-2
    expect(homeA.primaryAction.kind).toBe('continue_lesson');
    expect(homeA.primaryAction.lessonId).toBe('topic-3-1-lesson-2');
    expect(homeA.primaryAction.ctaLabel).toBe(
      'Continue Lesson 3.1.2: Path-Scoped Rules & Settings Inspection'
    );
    expect(homeA.primaryAction.ctaHref).toBe('/lessons/topic-3-1-lesson-2');

    // Live per-Topic Lesson counts for Learner A
    const topicsA = new Map(homeA.examDomains.flatMap((d) => d.topics).map((t) => [t.topicId, t]));
    expect(topicsA.get('topic-1-1')).toMatchObject({
      completedLessons: 1,
      inProgressLessons: 0,
      totalLessons: 1,
    });
    expect(topicsA.get('topic-1-2')).toMatchObject({
      completedLessons: 0,
      inProgressLessons: 1,
      totalLessons: 2,
    });
    expect(topicsA.get('topic-3-1')).toMatchObject({
      completedLessons: 0,
      inProgressLessons: 1,
      totalLessons: 2,
    });

    // Updating topic-1-2-lesson-1 to a newer timestamp switches primary action to it immediately
    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learnerA.id,
      lessonId: 'topic-1-2-lesson-1',
      status: 'in_progress',
      updatedAtIso: '2026-12-23T11:10:00.000Z',
    });

    const homeA2 = (await (
      await courseHomeGet(
        new Request(`${APP_ORIGIN}/api/course/home`, {
          headers: { Cookie: cookieHeader(tokenA) },
        })
      )
    ).json()) as CourseHomeDTO;
    expect(homeA2.primaryAction.kind).toBe('continue_lesson');
    expect(homeA2.primaryAction.lessonId).toBe('topic-1-2-lesson-1');
    expect(homeA2.primaryAction.ctaLabel).toBe(
      'Continue Lesson 1.2.1: Coordinator & Subagent Topologies'
    );
    expect(homeA2.primaryAction.ctaHref).toBe('/lessons/topic-1-2-lesson-1');

    // Strict multi-learner isolation: Learner B sees ZERO of Learner A's progress & gets Lesson 1.1!
    const homeB = (await (
      await courseHomeGet(
        new Request(`${APP_ORIGIN}/api/course/home`, {
          headers: { Cookie: cookieHeader(tokenB) },
        })
      )
    ).json()) as CourseHomeDTO;
    expect(homeB.learnerId).toBe(learnerB.id);
    expect(homeB.primaryAction.kind).toBe('start_lesson');
    expect(homeB.primaryAction.isBrandNewLearner).toBe(true);
    expect(homeB.primaryAction.lessonId).toBe('topic-1-1-lesson-1');
    expect(homeB.primaryAction.ctaHref).toBe('/lessons/topic-1-1-lesson-1');

    for (const topic of homeB.examDomains.flatMap((d) => d.topics)) {
      expect(topic.completedLessons).toBe(0);
      expect(topic.inProgressLessons).toBe(0);
    }

    // Future #32 seam: passing activeAttempt prepends resume_attempt above in_progress Lesson
    const resumePrimary = resolveCourseHomePrimaryAction({
      examDomains: homeA2.examDomains,
      mockExams: homeA2.mockExams,
      inProgressLessonsByRecency: [
        {
          lessonId: 'topic-1-2-lesson-1',
          topicId: 'topic-1-2',
          title: 'Lesson 1.2.1: Coordinator & Subagent Topologies',
          updatedAt: '2026-12-23T11:10:00.000Z',
        },
      ],
      activeAttempt: {
        attemptId: 'att_mock_active_1',
        formId: 'mock-exam-1',
        formKind: 'mock_exam',
        title: 'Mock Exam 1',
        remainingSeconds: 5400,
      },
    });
    expect(resumePrimary.kind).toBe('resume_attempt');
    expect(resumePrimary.ctaHref).toBe('/attempts/att_mock_active_1');
    expect(resumePrimary.ctaLabel).toContain('Mock Exam 1');

    // Priority 4: complete ALL lessons (without mastering all 5 Exam Domains) ->
    // primary CTA points to next unattempted Topic Test (NOT Mock Exam 1, which is Priority 5),
    // while keeping Mock Exam 1 available as an optional secondary baseline action.
    const allLessonsRes = await dbQuery<{ lesson_id: string }>(
      `SELECT lesson_id FROM lessons WHERE content_release_id = 'rel-t29-multi-v1'`
    );
    for (const row of allLessonsRes.rows) {
      await upsertTestLessonProgress({
        connectionString: db.connectionString,
        learnerId: learnerA.id,
        lessonId: row.lesson_id,
        status: 'completed',
        updatedAtIso: '2026-12-23T12:00:00.000Z',
      });
    }

    const homeAComplete = (await (
      await courseHomeGet(
        new Request(`${APP_ORIGIN}/api/course/home`, {
          headers: { Cookie: cookieHeader(tokenA) },
        })
      )
    ).json()) as CourseHomeDTO;
    expect(homeAComplete.primaryAction.kind).toBe('all_lessons_completed');
    expect(homeAComplete.primaryAction.ctaHref).toMatch(/^\/topics\/[^/]+\/tests\//);
    expect(homeAComplete.primaryAction.secondaryActions.map((a) => a.href)).toContain(
      '/mocks/mock-exam-1'
    );
  });

  it('serves Topic detail with live learner statuses, Mid/End split Topic Tests on Topics 1.2, 3.1, and 4.2, zero hard locks, zero secrets, and 404 for unknown topicId', async () => {
    const learnerA = await upsertLearnerByWorkOsUserId('wos_t29_topic_a', 'topic-a@example.com');
    const learnerB = await upsertLearnerByWorkOsUserId('wos_t29_topic_b', 'topic-b@example.com');

    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learnerA.id,
      lessonId: 'topic-1-2-lesson-1',
      status: 'completed',
      updatedAtIso: '2026-12-23T09:00:00.000Z',
    });
    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learnerA.id,
      lessonId: 'topic-1-2-lesson-2',
      status: 'in_progress',
      updatedAtIso: '2026-12-23T09:30:00.000Z',
    });

    const tokenA = mintTestSessionToken({
      workosUserId: learnerA.workosUserId,
      email: learnerA.email,
      sessionId: 'sess_t29_topic_a',
    });
    const tokenB = mintTestSessionToken({
      workosUserId: learnerB.workosUserId,
      email: learnerB.email,
      sessionId: 'sess_t29_topic_b',
    });

    // Unknown topicId returns 404
    const notFoundRes = await topicDetailGet(
      new Request(`${APP_ORIGIN}/api/course/topics/topic-does-not-exist`),
      { params: Promise.resolve({ topicId: 'topic-does-not-exist' }) }
    );
    expect(notFoundRes.status).toBe(401); // unauth still 401

    const authNotFoundRes = await topicDetailGet(
      new Request(`${APP_ORIGIN}/api/course/topics/topic-does-not-exist`, {
        headers: { Cookie: cookieHeader(tokenA) },
      }),
      { params: Promise.resolve({ topicId: 'topic-does-not-exist' }) }
    );
    expect(authNotFoundRes.status).toBe(404);

    // Check Mid/End split Topic Tests across Topics 1.2, 3.1, and 4.2
    for (const splitTopicId of ['topic-1-2', 'topic-3-1', 'topic-4-2']) {
      const res = await topicDetailGet(
        new Request(`${APP_ORIGIN}/api/course/topics/${splitTopicId}`, {
          headers: { Cookie: cookieHeader(tokenA) },
        }),
        { params: Promise.resolve({ topicId: splitTopicId }) }
      );
      expect(res.status).toBe(200);
      const detail = (await res.json()) as TopicDetailDTO;
      assertNoSecretFields(detail, `GET /api/course/topics/${splitTopicId}`);
      expect(JSON.stringify(detail)).not.toContain('SECRET_RATIONALE');
      expect(JSON.stringify(detail)).not.toContain('SECRET_EXPLANATION');

      expect(detail.topic.topicId).toBe(splitTopicId);
      expect(detail.topicTests).toHaveLength(2);
      expect(detail.topicTests[0]).toMatchObject({
        formRole: 'mid_topic',
        splitLabel: 'Mid',
        timingPolicy: 'untimed',
        assistancePolicy: 'unassisted',
        unlocked: true,
      });
      expect(detail.topicTests[1]).toMatchObject({
        formRole: 'end_of_topic',
        splitLabel: 'End',
        timingPolicy: 'untimed',
        assistancePolicy: 'unassisted',
        unlocked: true,
      });
      expect(detail.topicTests[0].href).toBe(
        `/topics/${splitTopicId}/tests/${detail.topicTests[0].formId}`
      );
      expect(detail.topicTests[1].href).toBe(
        `/topics/${splitTopicId}/tests/${detail.topicTests[1].formId}`
      );
      expect(detail.topicTests[0].itemCount).toBe(6);
      expect(detail.topicTests[1].itemCount).toBe(8);
    }

    // Verify Learner A's live Lesson statuses on topic-1-2 vs Learner B's isolated clean statuses
    const detailA = (await (
      await topicDetailGet(
        new Request(`${APP_ORIGIN}/api/course/topics/topic-1-2`, {
          headers: { Cookie: cookieHeader(tokenA) },
        }),
        { params: Promise.resolve({ topicId: 'topic-1-2' }) }
      )
    ).json()) as TopicDetailDTO;
    expect(detailA.lessons.map((l) => [l.lessonId, l.status, l.unlocked, l.href])).toEqual([
      ['topic-1-2-lesson-1', 'completed', true, '/lessons/topic-1-2-lesson-1'],
      ['topic-1-2-lesson-2', 'in_progress', true, '/lessons/topic-1-2-lesson-2'],
    ]);
    expect(detailA.primaryAction.ctaHref).toBe('/lessons/topic-1-2-lesson-2');
    expect(detailA.primaryAction.ctaLabel).toContain('Continue');

    const detailB = (await (
      await topicDetailGet(
        new Request(`${APP_ORIGIN}/api/course/topics/topic-1-2`, {
          headers: { Cookie: cookieHeader(tokenB) },
        }),
        { params: Promise.resolve({ topicId: 'topic-1-2' }) }
      )
    ).json()) as TopicDetailDTO;
    expect(detailB.lessons.map((l) => [l.lessonId, l.status, l.unlocked])).toEqual([
      ['topic-1-2-lesson-1', 'not_started', true],
      ['topic-1-2-lesson-2', 'not_started', true],
    ]);
    expect(detailB.primaryAction.ctaHref).toBe('/lessons/topic-1-2-lesson-1');
  });

  it('keeps all 5 weighted Exam Domains visible cleanly when active Content Release is a partial Milestone 1 slice', async () => {
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-t29-m1-slice',
      namespace: 'ns-t29-m1-slice',
      actor: 't29-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t29-m1-slice',
      namespace: 'ns-t29-m1-slice',
      actor: 't29-test',
      databaseUrl: db.connectionString,
    });

    const token = mintTestSessionToken({
      workosUserId: 'wos_t29_m1_partial',
      email: 'm1-partial@example.com',
      sessionId: 'sess_t29_m1_1',
    });

    const res = await courseHomeGet(
      new Request(`${APP_ORIGIN}/api/course/home`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as CourseHomeDTO;
    assertNoSecretFields(body, 'GET /api/course/home (partial release)');

    // Still renders all 5 weighted Exam Domains (27%, 18%, 20%, 20%, 15%)
    expect(body.examDomains.map((d) => [d.domainId, d.weightPercent])).toEqual([
      ['d1', 27],
      ['d2', 18],
      ['d3', 20],
      ['d4', 20],
      ['d5', 15],
    ]);
    expect(body.examDomains[0].hasPublishedContent).toBe(true);
    expect(body.examDomains[0].topics.map((t) => t.topicId)).toEqual(['topic-1-3']);
    expect(body.examDomains[1].hasPublishedContent).toBe(false);
    expect(body.examDomains[1].topics).toEqual([]);

    // Brand-new learner falls back to first available Domain 1 Lesson + quiet Mock Exam 1 & overview links
    expect(body.primaryAction.kind).toBe('start_lesson');
    expect(body.primaryAction.lessonId).toBe('topic-1-3-lesson-3');
    expect(body.primaryAction.ctaHref).toBe('/lessons/topic-1-3-lesson-3');
    expect(body.primaryAction.secondaryActions.map((a) => a.href)).toEqual([
      '/mocks/mock-1-fixture',
      '/course/overview',
    ]);
  });
});
