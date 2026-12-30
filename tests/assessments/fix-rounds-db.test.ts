import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { POST as fixRoundStartPost } from '@/app/api/fix-rounds/route';
import { POST as fixRoundAdvancePost } from '@/app/api/fix-rounds/[roundId]/advance/route';
import { POST as fixRoundStopPost } from '@/app/api/fix-rounds/[roundId]/stop/route';
import {
  advanceFixRoundStep,
  buildMockFixRoundSummaryForAttempt,
  buildTopicTestFixRoundSummaryForAttempt,
  getActiveFixRoundForLearner,
  getLatestFixRoundForAttempt,
  getSuggestedNextMockForLearner,
  startFixRoundForAttempt,
  stopFixRound,
} from '@/lib/assessments/fix-rounds';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import {
  getAttemptForLearner,
  saveAttemptResponse,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import { runMigrations } from '@/lib/db/migrate';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { getMockResultMetadataForAttempt } from '@/lib/mocks/service';
import {
  TEST_SESSION_COOKIE_NAME,
  createFixedClock,
  mintTestSessionToken,
  resetAllTestAdapters,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import {
  loadReleaseAnswerKeys,
  seedFullMockExamCourseRelease,
  type ItemKeyMeta,
} from '../mocks/mock-fixture';

const APP_ORIGIN = 'http://127.0.0.1:3215';
const RELEASE_ID = 'rel-165-fix-rounds-v1';
const NAMESPACE = 'ns-165-fix-rounds-v1';

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

async function takeAndSubmitForm(params: {
  learnerId: string;
  formId: string;
  answerKeys: Map<string, ItemKeyMeta>;
  answerAllWrong?: boolean;
}): Promise<string> {
  const started = await startAssessmentAttempt({
    learnerId: params.learnerId,
    formId: params.formId,
    action: 'start',
  });
  if (!started.ok) {
    throw new Error(`Failed to start ${params.formId}: ${started.error}`);
  }
  const attempt = await getAttemptForLearner(params.learnerId, started.attemptId);
  if (!attempt) {
    throw new Error(`Failed to load started attempt ${started.attemptId}`);
  }

  for (const item of attempt.items) {
    const key = params.answerKeys.get(item.itemId);
    if (!key) continue;
    const option = params.answerAllWrong
      ? item.options.find((o) => o.optionId !== key.correctOptionId) ?? item.options[0]
      : item.options.find((o) => o.optionId === key.correctOptionId) ?? item.options[0];
    const saved = await saveAttemptResponse({
      learnerId: params.learnerId,
      attemptId: attempt.attemptId,
      itemPosition: item.itemPosition,
      selectedOptionId: option.optionId,
      flagged: false,
      sequenceRev: 1,
    });
    if (!saved.ok) {
      throw new Error(`Failed to save response: ${saved.error}`);
    }
  }

  const submitted = await submitAttempt({
    learnerId: params.learnerId,
    attemptId: attempt.attemptId,
  });
  if (!submitted.ok) {
    throw new Error(`Failed to submit ${params.formId}: ${submitted.error}`);
  }
  return attempt.attemptId;
}

describe('Fix Rounds (#165) — migration, DB lifecycle, mock hooks & API routes', () => {
  let db: IsolatedTestDatabase;
  let answerKeys: Map<string, ItemKeyMeta>;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('fix_rounds_165');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await seedFullMockExamCourseRelease({
      connectionString: db.connectionString,
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      activate: true,
    });
    answerKeys = await loadReleaseAnswerKeys(db.connectionString, RELEASE_ID);

    // Ensure published lessons have 3 distinct teaching beats each so fix rounds can resolve steps.
    await dbQuery(
      `UPDATE lessons
          SET blueprint_json = jsonb_set(
            COALESCE(blueprint_json, '{}'::jsonb),
            '{teaching_beats}',
            jsonb_build_array(
              jsonb_build_object('beat_id', 'beat_1', 'title', 'First concept', 'learner', jsonb_build_object('title', 'First step for ' || lesson_id)),
              jsonb_build_object('beat_id', 'beat_2', 'title', 'Second concept', 'learner', jsonb_build_object('title', 'Second step for ' || lesson_id)),
              jsonb_build_object('beat_id', 'beat_3', 'title', 'Third concept', 'learner', jsonb_build_object('title', 'Third step for ' || lesson_id))
            )
          )
        WHERE content_release_id = $1`,
      [RELEASE_ID]
    );

    // Attach teaching_steps_json to topic test items (tt-1-1-end) and mock-exam-1 items
    // spanning multiple lessons/beats so greedy selection produces multi-step rounds.
    await dbQuery(
      `WITH tt_items AS (
         SELECT fi.item_id,
                (ROW_NUMBER() OVER (ORDER BY fi.display_order ASC, fi.item_id ASC) - 1) AS rn
           FROM form_items fi
          WHERE fi.content_release_id = $1
            AND fi.form_id = 'tt-1-1-end'
       )
       UPDATE items i
          SET teaching_steps_json = CASE
            WHEN ti.rn IN (0, 1, 2) THEN '[{"lesson_id":"topic-1-1-lesson-1","beat_id":"beat_1"}]'::jsonb
            WHEN ti.rn IN (3, 4) THEN '[{"lesson_id":"topic-1-1-lesson-1","beat_id":"beat_2"}]'::jsonb
            ELSE '[{"lesson_id":"topic-1-1-lesson-1","beat_id":"beat_3"}]'::jsonb
          END
         FROM tt_items ti
        WHERE i.content_release_id = $1
          AND i.item_id = ti.item_id`,
      [RELEASE_ID]
    );

    await dbQuery(
      `WITH mock_items AS (
         SELECT fi.item_id, fi.display_order, ts.domain_id
           FROM form_items fi
           JOIN items i
             ON i.content_release_id = fi.content_release_id
            AND i.item_id = fi.item_id
           JOIN task_statements ts
             ON ts.content_release_id = i.content_release_id
            AND ts.task_statement_id = i.primary_task_statement_id
          WHERE fi.content_release_id = $1
            AND fi.form_id = 'mock-exam-1'
       )
       UPDATE items i
          SET teaching_steps_json = CASE mi.domain_id
            WHEN 'd1' THEN '[{"lesson_id":"topic-1-1-lesson-1","beat_id":"beat_1"}]'::jsonb
            WHEN 'd2' THEN '[{"lesson_id":"topic-2-1-lesson-1","beat_id":"beat_1"}]'::jsonb
            WHEN 'd3' THEN '[{"lesson_id":"topic-3-1-lesson-1","beat_id":"beat_1"}]'::jsonb
            WHEN 'd4' THEN '[{"lesson_id":"topic-4-1-lesson-1","beat_id":"beat_1"}]'::jsonb
            ELSE '[{"lesson_id":"topic-5-1-lesson-1","beat_id":"beat_1"}]'::jsonb
          END
         FROM mock_items mi
        WHERE i.content_release_id = $1
          AND i.item_id = mi.item_id`,
      [RELEASE_ID]
    );

    clearImmutableReleaseCachesForTests(await getDbPool());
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

  it('applies migration 0030_fix_rounds.sql and enforces at most one open round per learner via partial unique index', async () => {
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_165_unique_idx',
      'unique@example.com'
    );
    const ttAttemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'tt-1-1-end',
      answerKeys,
      answerAllWrong: true,
    });

    await dbQuery(
      `INSERT INTO fix_rounds (id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index)
       VALUES ('frnd_u1', $1, $2, 'topic_test', 'open', '[{"lessonId":"l1","beatId":"b1","stepTitle":"S1","lessonTitle":"L1","href":"/lessons/l1?beat=b1","reviewedAt":null}]'::jsonb, 0)`,
      [learner.id, ttAttemptId]
    );

    await expect(
      dbQuery(
        `INSERT INTO fix_rounds (id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index)
         VALUES ('frnd_u2', $1, $2, 'topic_test', 'open', '[{"lessonId":"l1","beatId":"b1","stepTitle":"S1","lessonTitle":"L1","href":"/lessons/l1?beat=b1","reviewedAt":null}]'::jsonb, 0)`,
        [learner.id, ttAttemptId]
      )
    ).rejects.toMatchObject({ code: '23505' });

    // Stopping frnd_u1 allows a new open row for the same learner
    await dbQuery(`UPDATE fix_rounds SET status = 'stopped', stopped_at = NOW() WHERE id = 'frnd_u1'`);
    await dbQuery(
      `INSERT INTO fix_rounds (id, learner_id, source_attempt_id, source_kind, status, steps_json, current_index)
       VALUES ('frnd_u2', $1, $2, 'topic_test', 'open', '[{"lessonId":"l1","beatId":"b1","stepTitle":"S1","lessonTitle":"L1","href":"/lessons/l1?beat=b1","reviewedAt":null}]'::jsonb, 0)`,
      [learner.id, ttAttemptId]
    );
  });

  it('supports start, idempotent restart, supersede, double-click advance, complete, and stop', async () => {
    setServerClock(createFixedClock('2026-12-28T12:00:00.000Z'));
    const pool = await getDbPool();
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_165_lifecycle',
      'lifecycle@example.com'
    );

    const ttAttemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'tt-1-1-end',
      answerKeys,
      answerAllWrong: true,
    });
    const mock1AttemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'mock-exam-1',
      answerKeys,
      answerAllWrong: true,
    });

    // Verify Topic Test & Mock summaries compute cleanly with enriched domain weights
    const ttResults = await getAttemptResultsForLearner(learner.id, ttAttemptId, pool);
    expect(ttResults.ok).toBe(true);
    if (!ttResults.ok) return;
    const ttSummary = await buildTopicTestFixRoundSummaryForAttempt(pool, {
      learnerId: learner.id,
      results: ttResults.results,
    });
    expect(ttSummary.eligible).toBe(true);
    expect(ttSummary.steps).toHaveLength(3);
    expect(ttSummary.steps[0].domainWeightPercent).toBe(27);

    const mockResults = await getAttemptResultsForLearner(learner.id, mock1AttemptId, pool);
    expect(mockResults.ok).toBe(true);
    if (!mockResults.ok) return;
    const mockMeta = await getMockResultMetadataForAttempt(
      pool,
      learner.id,
      mock1AttemptId,
      mockResults.results.pinnedContentReleaseId,
      mockResults.results.formId
    );
    const mockSummary = await buildMockFixRoundSummaryForAttempt(pool, {
      learnerId: learner.id,
      results: mockResults.results,
      mockMeta,
    });
    expect(mockSummary).not.toBeNull();
    expect(mockSummary!.steps.length).toBeGreaterThanOrEqual(2);
    expect(mockSummary!.steps.length).toBeLessThanOrEqual(8);
    expect(mockSummary!.suggestedNextAction).toEqual({
      kind: 'mock_exam',
      label: 'Open mock exam 2',
      href: '/mocks/mock-exam-2',
    });

    // Start topic test round
    const start1 = await startFixRoundForAttempt(pool, {
      learnerId: learner.id,
      attemptId: ttAttemptId,
    });
    expect(start1.ok).toBe(true);
    if (!start1.ok) return;
    expect(start1.round.totalSteps).toBe(3);
    expect(start1.firstHref).toBe('/lessons/topic-1-1-lesson-1?beat=beat_1');

    // Idempotent re-start returns the same open roundId
    const start1Again = await startFixRoundForAttempt(pool, {
      learnerId: learner.id,
      attemptId: ttAttemptId,
    });
    expect(start1Again.ok).toBe(true);
    if (!start1Again.ok) return;
    expect(start1Again.roundId).toBe(start1.roundId);

    // Starting mock round supersedes open topic test round
    const startMock = await startFixRoundForAttempt(pool, {
      learnerId: learner.id,
      attemptId: mock1AttemptId,
    });
    expect(startMock.ok).toBe(true);
    if (!startMock.ok) return;
    expect(startMock.roundId).not.toBe(start1.roundId);
    const oldRoundState = await getLatestFixRoundForAttempt(pool, learner.id, ttAttemptId);
    expect(oldRoundState?.status).toBe('stopped');

    // Stop the mock round, verify advancing stopped round returns 409 ROUND_STOPPED
    const stopped = await stopFixRound(pool, {
      learnerId: learner.id,
      roundId: startMock.roundId,
    });
    expect(stopped).toEqual({ ok: true, stopped: true });
    const advStopped = await advanceFixRoundStep(pool, {
      learnerId: learner.id,
      roundId: startMock.roundId,
      expectedStepIndex: 0,
    });
    expect(advStopped).toMatchObject({ ok: false, status: 409, error: 'ROUND_STOPPED' });

    // Start a fresh topic test round and walk through double-click advance -> completion
    const roundRes = await startFixRoundForAttempt(pool, {
      learnerId: learner.id,
      attemptId: ttAttemptId,
    });
    expect(roundRes.ok).toBe(true);
    if (!roundRes.ok) return;
    const roundId = roundRes.roundId;

    const advFuture = await advanceFixRoundStep(pool, {
      learnerId: learner.id,
      roundId,
      expectedStepIndex: 2,
    });
    expect(advFuture).toMatchObject({ ok: false, status: 409, error: 'STEP_MISMATCH' });

    const adv0a = await advanceFixRoundStep(pool, {
      learnerId: learner.id,
      roundId,
      expectedStepIndex: 0,
    });
    expect(adv0a).toMatchObject({
      ok: true,
      advanced: true,
      completed: false,
      nextHref: '/lessons/topic-1-1-lesson-1?beat=beat_2',
    });

    // Double-click with same expectedStepIndex=0 MUST be idempotent and NOT skip step 1!
    const adv0b = await advanceFixRoundStep(pool, {
      learnerId: learner.id,
      roundId,
      expectedStepIndex: 0,
    });
    expect(adv0b).toMatchObject({
      ok: true,
      advanced: false,
      completed: false,
      nextHref: '/lessons/topic-1-1-lesson-1?beat=beat_2',
    });
    if (adv0b.ok) {
      expect(adv0b.fixRound?.currentIndex).toBe(1);
    }

    const adv1 = await advanceFixRoundStep(pool, {
      learnerId: learner.id,
      roundId,
      expectedStepIndex: 1,
    });
    expect(adv1).toMatchObject({
      ok: true,
      advanced: true,
      completed: false,
      nextHref: '/lessons/topic-1-1-lesson-1?beat=beat_3',
    });

    const adv2 = await advanceFixRoundStep(pool, {
      learnerId: learner.id,
      roundId,
      expectedStepIndex: 2,
    });
    expect(adv2).toMatchObject({
      ok: true,
      advanced: true,
      completed: true,
      nextHref: `/attempts/${encodeURIComponent(ttAttemptId)}/results`,
      nextStep: null,
      fixRound: null,
    });

    // Completed round is no longer active
    expect(await getActiveFixRoundForLearner(pool, learner.id, 'ccar-f')).toBeNull();
    const completedState = await getLatestFixRoundForAttempt(pool, learner.id, ttAttemptId);
    expect(completedState?.status).toBe('completed');
    expect(completedState?.steps.every((s) => s.reviewedAt !== null)).toBe(true);

    // Idempotent advance after completion
    const advAfterDone = await advanceFixRoundStep(pool, {
      learnerId: learner.id,
      roundId,
      expectedStepIndex: 2,
    });
    expect(advAfterDone).toMatchObject({
      ok: true,
      advanced: false,
      completed: true,
      nextHref: `/attempts/${encodeURIComponent(ttAttemptId)}/results`,
    });
  });

  it('closes open fix round on first_attempt of another Mock Exam, NOT on practice retakes', async () => {
    const pool = await getDbPool();
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_165_mock_close',
      'mockclose@example.com'
    );

    const mock1First = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'mock-exam-1',
      answerKeys,
      answerAllWrong: true,
    });

    const started = await startFixRoundForAttempt(pool, {
      learnerId: learner.id,
      attemptId: mock1First,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    // Practice retake of mock-exam-1 MUST leave the open fix round untouched!
    const mock1Practice = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'mock-exam-1',
      answerKeys,
      answerAllWrong: false,
    });
    const practiceResults = await getAttemptResultsForLearner(learner.id, mock1Practice, pool);
    expect(practiceResults.ok).toBe(true);
    if (practiceResults.ok) {
      const practiceMeta = await getMockResultMetadataForAttempt(
        pool,
        learner.id,
        mock1Practice,
        practiceResults.results.pinnedContentReleaseId,
        practiceResults.results.formId
      );
      expect(practiceMeta?.isPractice).toBe(true);
      expect(
        await buildMockFixRoundSummaryForAttempt(pool, {
          learnerId: learner.id,
          results: practiceResults.results,
          mockMeta: practiceMeta,
        })
      ).toBeNull();
    }

    const stillOpen = await getActiveFixRoundForLearner(pool, learner.id, 'ccar-f');
    expect(stillOpen?.roundId).toBe(started.roundId);

    // First attempt of mock-exam-2 MUST stop the open fix round!
    await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'mock-exam-2',
      answerKeys,
      answerAllWrong: false,
    });

    expect(await getActiveFixRoundForLearner(pool, learner.id, 'ccar-f')).toBeNull();
    const afterOtherMock = await getLatestFixRoundForAttempt(pool, learner.id, mock1First);
    expect(afterOtherMock?.status).toBe('stopped');

    // Suggested next mock now advances past taken mock-exam-1 & mock-exam-2
    const nextSuggested = await getSuggestedNextMockForLearner(pool, learner.id, RELEASE_ID);
    expect(nextSuggested.kind === 'mock_exam' ? nextSuggested.href : '/course').not.toBe(
      '/mocks/mock-exam-1'
    );
    expect(nextSuggested.kind === 'mock_exam' ? nextSuggested.href : '/course').not.toBe(
      '/mocks/mock-exam-2'
    );
  });

  it('enforces auth (401), CSRF origin (403), cross-learner ownership (404), and happy paths on fix-rounds API routes', async () => {
    const tokenA = mintTestSessionToken({
      workosUserId: 'wos_165_api_a',
      email: 'api-a@example.com',
    });
    const tokenB = mintTestSessionToken({
      workosUserId: 'wos_165_api_b',
      email: 'api-b@example.com',
    });
    const learnerA = await upsertLearnerByWorkOsUserId(
      'wos_165_api_a',
      'api-a@example.com'
    );
    const ttAttemptA = await takeAndSubmitForm({
      learnerId: learnerA.id,
      formId: 'tt-1-1-end',
      answerKeys,
      answerAllWrong: true,
    });

    // 401 unauthenticated
    const unauthRes = await fixRoundStartPost(
      new Request(`${APP_ORIGIN}/api/fix-rounds`, {
        method: 'POST',
        headers: { Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ attemptId: ttAttemptA }),
      })
    );
    expect(unauthRes.status).toBe(401);

    // 403 bad Origin CSRF
    const csrfRes = await fixRoundStartPost(
      new Request(`${APP_ORIGIN}/api/fix-rounds`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: 'https://evil.example',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: ttAttemptA }),
      })
    );
    expect(csrfRes.status).toBe(403);

    // 404 cross-learner start attempt
    const crossStartRes = await fixRoundStartPost(
      new Request(`${APP_ORIGIN}/api/fix-rounds`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenB),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: ttAttemptA }),
      })
    );
    expect(crossStartRes.status).toBe(404);

    // 200 happy start
    const startRes = await fixRoundStartPost(
      new Request(`${APP_ORIGIN}/api/fix-rounds`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: ttAttemptA }),
      })
    );
    expect(startRes.status).toBe(200);
    const startBody = (await startRes.json()) as {
      ok: true;
      roundId: string;
      firstHref: string;
    };
    expect(startBody.ok).toBe(true);
    expect(startBody.firstHref).toBe('/lessons/topic-1-1-lesson-1?beat=beat_1');

    // 404 cross-learner advance & stop
    const crossAdvRes = await fixRoundAdvancePost(
      new Request(`${APP_ORIGIN}/api/fix-rounds/${startBody.roundId}/advance`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenB),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ expectedStepIndex: 0 }),
      }),
      { params: Promise.resolve({ roundId: startBody.roundId }) }
    );
    expect(crossAdvRes.status).toBe(404);

    const crossStopRes = await fixRoundStopPost(
      new Request(`${APP_ORIGIN}/api/fix-rounds/${startBody.roundId}/stop`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenB),
          Origin: APP_ORIGIN,
        },
      }),
      { params: Promise.resolve({ roundId: startBody.roundId }) }
    );
    expect(crossStopRes.status).toBe(404);

    // 200 happy advance & stop
    const advRes = await fixRoundAdvancePost(
      new Request(`${APP_ORIGIN}/api/fix-rounds/${startBody.roundId}/advance`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ expectedStepIndex: 0 }),
      }),
      { params: Promise.resolve({ roundId: startBody.roundId }) }
    );
    expect(advRes.status).toBe(200);
    expect(await advRes.json()).toMatchObject({
      ok: true,
      advanced: true,
      completed: false,
      nextHref: '/lessons/topic-1-1-lesson-1?beat=beat_2',
    });

    const stopRes = await fixRoundStopPost(
      new Request(`${APP_ORIGIN}/api/fix-rounds/${startBody.roundId}/stop`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
        },
      }),
      { params: Promise.resolve({ roundId: startBody.roundId }) }
    );
    expect(stopRes.status).toBe(200);
    expect(await stopRes.json()).toEqual({ ok: true, stopped: true });
  });
});
