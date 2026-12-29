import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { getSuggestedNextMockForLearner } from '@/lib/assessments/fix-rounds';
import {
  assertNoSecretFields,
  clearImmutableReleaseCachesForTests,
  getCourseOutline,
} from '@/lib/content/projections';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { resetDefaultLazyAttemptExpiryHandler } from '@/lib/db/learner-lock';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { analyzeMockExamScenarios } from '@/lib/mocks/scenarios';
import { getMockExamsIndexForLearner } from '@/lib/mocks/service';
import {
  TEST_SESSION_COOKIE_NAME,
  createFixedClock,
  mintTestSessionToken,
  resetAllTestAdapters,
  setServerClock,
} from '@/lib/testing/adapters';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { POST as attemptAbandonPost } from '@/app/api/attempts/[attemptId]/abandon/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { upsertTestLessonProgress } from '../course/seed-fixtures';
import {
  loadReleaseAnswerKeys,
  seedFullMockExamCourseRelease,
  type ItemKeyMeta,
} from './mock-fixture';

const APP_ORIGIN = 'http://127.0.0.1:3219';
const RELEASE_ID = 'rel-spec5-189-v1';
const NAMESPACE = 'ns-spec5-189-v1';

// Exact real-world scenario distribution across the 4 Mock Exams:
// Mock 1: A1, A3, A5, A6
// Mock 2: A1, A2, A4, A6
// Mock 3: A3, A4, A2, A5
// Mock 4: A1, A4, A5, A6
const REAL_SCENARIO_LAYOUT: Record<string, readonly string[]> = {
  'mock-exam-1': ['A1', 'A3', 'A5', 'A6'],
  'mock-exam-2': ['A1', 'A2', 'A4', 'A6'],
  'mock-exam-3': ['A3', 'A4', 'A2', 'A5'],
  'mock-exam-4': ['A1', 'A4', 'A5', 'A6'],
};

function makeAuthHeaders(token: string, withJson = false): Record<string, string> {
  return {
    Cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
    Origin: APP_ORIGIN,
    ...(withJson ? { 'Content-Type': 'application/json' } : {}),
  };
}

async function startAndFetchAttempt(formId: string, token: string): Promise<{
  attemptId: string;
  items: Array<{ itemPosition: number; itemId: string }>;
}> {
  const startRes = await assessmentStartPost(
    new Request(`${APP_ORIGIN}/api/assessments/${formId}/start`, {
      method: 'POST',
      headers: makeAuthHeaders(token, true),
      body: JSON.stringify({ action: 'start' }),
    }),
    { params: Promise.resolve({ formId }) }
  );
  expect([200, 201]).toContain(startRes.status);
  const { attemptId } = (await startRes.json()) as { attemptId: string };
  expect(attemptId).toBeTruthy();

  const getRes = await attemptGet(
    new Request(`${APP_ORIGIN}/api/attempts/${attemptId}`, {
      method: 'GET',
      headers: makeAuthHeaders(token),
    }),
    { params: Promise.resolve({ attemptId }) }
  );
  expect(getRes.status).toBe(200);
  const detail = (await getRes.json()) as {
    items: Array<{ itemPosition: number; itemId: string }>;
  };
  return { attemptId, items: detail.items };
}

async function masterAllDomainsAndLessons(params: {
  connectionString: string;
  learnerId: string;
  token: string;
  answerKeys: Map<string, ItemKeyMeta>;
}): Promise<void> {
  const { connectionString, learnerId, token, answerKeys } = params;
  const topics = [
    { lessonId: 'topic-1-1-lesson-1', formId: 'tt-1-1-end' },
    { lessonId: 'topic-2-1-lesson-1', formId: 'tt-2-1-end' },
    { lessonId: 'topic-3-1-lesson-1', formId: 'tt-3-1-end' },
    { lessonId: 'topic-4-1-lesson-1', formId: 'tt-4-1-end' },
    { lessonId: 'topic-5-1-lesson-1', formId: 'tt-5-1-end' },
  ];

  for (const t of topics) {
    await upsertTestLessonProgress({
      connectionString,
      learnerId,
      lessonId: t.lessonId,
      status: 'completed',
      updatedAtIso: '2026-12-28T08:00:00.000Z',
      currentBeatIndex: 1,
      totalBeats: 1,
    });

    const started = await startAndFetchAttempt(t.formId, token);

    for (const item of started.items) {
      const key = answerKeys.get(item.itemId)!;
      const putRes = await responsePut(
        new Request(
          `${APP_ORIGIN}/api/attempts/${started.attemptId}/responses/${item.itemPosition}`,
          {
            method: 'PUT',
            headers: makeAuthHeaders(token, true),
            body: JSON.stringify({
              selectedOptionId: key.correctOptionId,
              flagged: false,
              sequenceRev: 1,
            }),
          }
        ),
        {
          params: Promise.resolve({
            attemptId: started.attemptId,
            itemPosition: String(item.itemPosition),
          }),
        }
      );
      expect(putRes.status).toBe(200);
    }

    const submitRes = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${started.attemptId}/submit`, {
        method: 'POST',
        headers: makeAuthHeaders(token),
      }),
      { params: Promise.resolve({ attemptId: started.attemptId }) }
    );
    expect(submitRes.status).toBe(200);
  }
}

async function startAndSubmitMockAllCorrect(params: {
  formId: string;
  token: string;
  answerKeys: Map<string, ItemKeyMeta>;
}): Promise<string> {
  const { formId, token, answerKeys } = params;
  const started = await startAndFetchAttempt(formId, token);

  for (const item of started.items) {
    const key = answerKeys.get(item.itemId)!;
    const putRes = await responsePut(
      new Request(
        `${APP_ORIGIN}/api/attempts/${started.attemptId}/responses/${item.itemPosition}`,
        {
          method: 'PUT',
          headers: makeAuthHeaders(token, true),
          body: JSON.stringify({
            selectedOptionId: key.correctOptionId,
            flagged: false,
            sequenceRev: 1,
          }),
        }
      ),
      {
        params: Promise.resolve({
          attemptId: started.attemptId,
          itemPosition: String(item.itemPosition),
        }),
      }
    );
    expect(putRes.status).toBe(200);
  }

  const submitRes = await attemptSubmitPost(
    new Request(`${APP_ORIGIN}/api/attempts/${started.attemptId}/submit`, {
      method: 'POST',
      headers: makeAuthHeaders(token),
    }),
    { params: Promise.resolve({ attemptId: started.attemptId }) }
  );
  expect(submitRes.status).toBe(200);
  return started.attemptId;
}

describe('Issue #189 — Postgres end-to-end scenario names, abandon, expiry, and shared suggestion agreement', () => {
  let testDb: IsolatedTestDatabase;
  let prevDatabaseUrl: string | undefined;
  let answerKeys: Map<string, ItemKeyMeta>;

  beforeAll(async () => {
    prevDatabaseUrl = process.env.DATABASE_URL;
    testDb = await createIsolatedTestDatabase('spec5_189');
    process.env.DATABASE_URL = testDb.connectionString;
    await closeDbPools();

    await runMigrations({ connectionString: testDb.connectionString });
    await seedFullMockExamCourseRelease({
      connectionString: testDb.connectionString,
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      activate: true,
    });

    // Align seeded scenario archetypes to the exact 4-mock distribution
    const pool = await getDbPool();
    for (const [formId, archetypes] of Object.entries(REAL_SCENARIO_LAYOUT)) {
      for (let i = 0; i < archetypes.length; i += 1) {
        await pool.query(
          `UPDATE scenarios
              SET archetype = $1
            WHERE content_release_id = $2
              AND form_id = $3
              AND display_order = $4`,
          [archetypes[i], RELEASE_ID, formId, i + 1]
        );
      }
    }
    clearImmutableReleaseCachesForTests(pool);

    answerKeys = await loadReleaseAnswerKeys(testDb.connectionString, RELEASE_ID);
  }, 60_000);

  afterEach(() => {
    resetAllTestAdapters();
    resetDefaultLazyAttemptExpiryHandler();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    resetDefaultLazyAttemptExpiryHandler();
    await closeDbPools();
    if (prevDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = prevDatabaseUrl;
    }
    if (testDb) {
      await testDb.drop();
    }
  }, 30_000);

  it('projects ordered scenarios in getCourseOutline and keeps abandoned mocks out of practiced scenarios and suggestions', async () => {
    const pool = await getDbPool();
    const outline = await getCourseOutline(pool, RELEASE_ID);
    expect(outline).not.toBeNull();
    assertNoSecretFields(outline, 'outline-189');
    expect(outline!.mockExams.map((m) => (m.scenarios ?? []).map((s) => s.archetype))).toEqual([
      ['A1', 'A3', 'A5', 'A6'],
      ['A1', 'A2', 'A4', 'A6'],
      ['A3', 'A4', 'A2', 'A5'],
      ['A1', 'A4', 'A5', 'A6'],
    ]);

    const uid = `wos_189_abandon_${crypto.randomBytes(4).toString('hex')}`;
    const learner = await upsertLearnerByWorkOsUserId(uid, `${uid}@example.com`);
    const token = mintTestSessionToken({ workosUserId: uid, email: `${uid}@example.com` });

    setServerClock(createFixedClock('2026-12-28T09:00:00.000Z'));
    await masterAllDomainsAndLessons({
      connectionString: testDb.connectionString,
      learnerId: learner.id,
      token,
      answerKeys,
    });

    // Start Mock exam 4: while in progress, it must not mark scenarios as practiced
    const startedAbandon = await startAndFetchAttempt('mock-exam-4', token);
    const indexWhileRunning = await getMockExamsIndexForLearner(pool, learner.id);
    expect(indexWhileRunning.practicedScenarioArchetypes).toEqual([]);
    expect(indexWhileRunning.activeAttempt?.formId).toBe('mock-exam-4');

    // ABANDON Mock exam 4 -> must change neither practiced scenarios nor suggestion!
    const abandonRes = await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${startedAbandon.attemptId}/abandon`, {
        method: 'POST',
        headers: makeAuthHeaders(token, true),
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId: startedAbandon.attemptId }) }
    );
    expect(abandonRes.status).toBe(200);

    const [indexDto, homeDto, suggestedNext] = await Promise.all([
      getMockExamsIndexForLearner(pool, learner.id),
      getCourseHomeForLearner(pool, learner.id),
      getSuggestedNextMockForLearner(pool, learner.id, RELEASE_ID),
    ]);

    expect(indexDto.practicedScenarioArchetypes).toEqual([]);
    const analysis = analyzeMockExamScenarios({
      mocks: indexDto.mocks.map((m) => ({
        formId: m.formId,
        stableFormId: m.stableFormId,
        displayOrder: m.displayOrder,
        isSubmitted: m.firstAttempt !== null,
        scenarios: m.scenarios,
      })),
      practicedScenarioArchetypes: indexDto.practicedScenarioArchetypes,
    });
    expect(analysis.hasSubmittedAnyMock).toBe(false);
    expect(analysis.suggestedMock?.formId).toBe('mock-exam-1');
    expect(homeDto.primaryAction.kind).toBe('take_mock_exam');
    expect(homeDto.primaryAction.mockFormId).toBe('mock-exam-1');
    expect(suggestedNext).toEqual({
      kind: 'mock_exam',
      label: 'Open mock exam 1',
      href: '/mocks/mock-exam-1',
    });
  }, 30_000);

  it('after submitting only Mock exam 4, Mock Exams page, Course page, and fix-round suggestion all agree on Mock exam 3', async () => {
    const pool = await getDbPool();
    const uid = `wos_189_mock4_${crypto.randomBytes(4).toString('hex')}`;
    const learner = await upsertLearnerByWorkOsUserId(uid, `${uid}@example.com`);
    const token = mintTestSessionToken({ workosUserId: uid, email: `${uid}@example.com` });

    setServerClock(createFixedClock('2026-12-28T10:00:00.000Z'));
    await masterAllDomainsAndLessons({
      connectionString: testDb.connectionString,
      learnerId: learner.id,
      token,
      answerKeys,
    });
    await startAndSubmitMockAllCorrect({ formId: 'mock-exam-4', token, answerKeys });

    const [indexDto, homeDto, suggestedNext] = await Promise.all([
      getMockExamsIndexForLearner(pool, learner.id),
      getCourseHomeForLearner(pool, learner.id),
      getSuggestedNextMockForLearner(pool, learner.id, RELEASE_ID),
    ]);

    expect(indexDto.practicedScenarioArchetypes).toEqual(['A1', 'A4', 'A5', 'A6']);
    const analysis = analyzeMockExamScenarios({
      mocks: indexDto.mocks.map((m) => ({
        formId: m.formId,
        stableFormId: m.stableFormId,
        displayOrder: m.displayOrder,
        isSubmitted: m.firstAttempt !== null,
        scenarios: m.scenarios,
      })),
      practicedScenarioArchetypes: indexDto.practicedScenarioArchetypes,
    });
    expect(analysis.suggestedMock?.formId).toBe('mock-exam-3');
    expect(analysis.suggestedNewScenarioCount).toBe(2);

    expect(homeDto.primaryAction.kind).toBe('take_mock_exam');
    expect(homeDto.primaryAction.mockFormId).toBe('mock-exam-3');
    expect(homeDto.primaryAction.headline).toBe('Mock exam 3');
    expect(homeDto.primaryAction.ctaHref).toBe('/mocks/mock-exam-3');

    expect(suggestedNext).toEqual({
      kind: 'mock_exam',
      label: 'Open mock exam 3',
      href: '/mocks/mock-exam-3',
    });
  }, 30_000);

  it('treats timer-expired Mock exam 1 as practiced and marks all 6 practiced after Mock exam 2', async () => {
    const pool = await getDbPool();
    const uid = `wos_189_expiry_${crypto.randomBytes(4).toString('hex')}`;
    const learner = await upsertLearnerByWorkOsUserId(uid, `${uid}@example.com`);
    const token = mintTestSessionToken({ workosUserId: uid, email: `${uid}@example.com` });

    setServerClock(createFixedClock('2026-12-28T11:00:00.000Z'));
    await masterAllDomainsAndLessons({
      connectionString: testDb.connectionString,
      learnerId: learner.id,
      token,
      answerKeys,
    });

    // Start Mock exam 1 and answer all 60 items correctly, then let timer expire (auto-submit!)
    const started = await startAndFetchAttempt('mock-exam-1', token);
    for (const item of started.items) {
      const key = answerKeys.get(item.itemId)!;
      await responsePut(
        new Request(
          `${APP_ORIGIN}/api/attempts/${started.attemptId}/responses/${item.itemPosition}`,
          {
            method: 'PUT',
            headers: makeAuthHeaders(token, true),
            body: JSON.stringify({
              selectedOptionId: key.correctOptionId,
              flagged: false,
              sequenceRev: 1,
            }),
          }
        ),
        {
          params: Promise.resolve({
            attemptId: started.attemptId,
            itemPosition: String(item.itemPosition),
          }),
        }
      );
    }

    // Advance clock past the 120-minute limit so lazy expiry finalizes Mock exam 1
    setServerClock(createFixedClock('2026-12-28T13:05:00.000Z'));

    const indexAfterM1 = await getMockExamsIndexForLearner(pool, learner.id);
    const homeAfterM1 = await getCourseHomeForLearner(pool, learner.id);
    const nextAfterM1 = await getSuggestedNextMockForLearner(pool, learner.id, RELEASE_ID);

    expect(indexAfterM1.mocks[0].firstAttempt?.autoSubmittedOnExpiry).toBe(true);
    expect(indexAfterM1.practicedScenarioArchetypes).toEqual(['A1', 'A3', 'A5', 'A6']);
    const analysisM1 = analyzeMockExamScenarios({
      mocks: indexAfterM1.mocks.map((m) => ({
        formId: m.formId,
        stableFormId: m.stableFormId,
        displayOrder: m.displayOrder,
        isSubmitted: m.firstAttempt !== null,
        scenarios: m.scenarios,
      })),
      practicedScenarioArchetypes: indexAfterM1.practicedScenarioArchetypes,
    });
    expect(analysisM1.suggestedMock?.formId).toBe('mock-exam-2');
    expect(analysisM1.suggestedNewScenarioCount).toBe(2);
    expect(homeAfterM1.primaryAction.mockFormId).toBe('mock-exam-2');
    expect(nextAfterM1.href).toBe('/mocks/mock-exam-2');

    // Now submit Mock exam 2 -> all 6 scenarios practiced -> nothing new, Mock 3 suggested
    await startAndSubmitMockAllCorrect({ formId: 'mock-exam-2', token, answerKeys });
    const indexAfterM2 = await getMockExamsIndexForLearner(pool, learner.id);
    const homeAfterM2 = await getCourseHomeForLearner(pool, learner.id);

    expect(indexAfterM2.practicedScenarioArchetypes).toEqual(['A1', 'A2', 'A3', 'A4', 'A5', 'A6']);
    const analysisM2 = analyzeMockExamScenarios({
      mocks: indexAfterM2.mocks.map((m) => ({
        formId: m.formId,
        stableFormId: m.stableFormId,
        displayOrder: m.displayOrder,
        isSubmitted: m.firstAttempt !== null,
        scenarios: m.scenarios,
      })),
      practicedScenarioArchetypes: indexAfterM2.practicedScenarioArchetypes,
    });
    expect(analysisM2.allSixPracticed).toBe(true);
    expect(analysisM2.suggestedMock?.formId).toBe('mock-exam-3');
    expect(analysisM2.suggestedNewScenarioCount).toBe(0);
    expect(homeAfterM2.primaryAction.mockFormId).toBe('mock-exam-3');
  }, 45_000);
});
