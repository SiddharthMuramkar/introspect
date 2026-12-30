import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { GET as briefingGet } from '@/app/api/assessments/[formId]/briefing/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { POST as abandonPost } from '@/app/api/attempts/[attemptId]/abandon/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { GET as resultsGet } from '@/app/api/attempts/[attemptId]/results/route';
import { POST as submitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import type {
  ActiveAttemptDetailDTO,
  AssessmentBriefingDTO,
  AttemptResultsDTO,
} from '@/lib/assessments/types';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { getCourseHomeForLearner, getTopicDetailForLearner } from '@/lib/course/home-service';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { buildDebriefSummaryDTO } from '@/lib/debrief/service';
import { computeLearnerMastery } from '@/lib/mastery/engine';
import { getOpenReviewFlagsForLearner } from '@/lib/mocks/review-flags';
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

const APP_ORIGIN = 'http://localhost:3000';

describe('Ticket #148 — Same-day Topic Test practice rule (DB, API, Mastery, Review Flags, Course/Topic)', () => {
  let db: IsolatedTestDatabase;
  let itemKeysById: Map<string, ItemKeyMeta>;
  const prevDbUrl = process.env.DATABASE_URL;
  const prevDbUnpooled = process.env.DATABASE_URL_UNPOOLED;
  const prevAppOrigin = process.env.APP_ORIGIN;
  const prevTestAdapters = process.env.INTROSPECT_TEST_ADAPTERS;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('same_day_practice_148');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    process.env.INTROSPECT_TEST_ADAPTERS = '1';

    await runMigrations({ connectionString: db.connectionString });
    await seedFullMockExamCourseRelease({
      connectionString: db.connectionString,
      releaseId: 'rel_same_day_148_v1',
      namespace: 'ns_same_day_148_v1',
      activate: true,
    });
    itemKeysById = await loadReleaseAnswerKeys(db.connectionString, 'rel_same_day_148_v1');

    // Add a sibling mid-topic test `tt-1-1-mid` to `topic-1-1` so we can verify
    // two-test Topics remain completely independent for same-day practice!
    await dbQuery(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, stable_form_id, form_kind, topic_id,
         slug, title, description, form_role, time_limit_seconds, display_order
       )
       VALUES (
         'rel_same_day_148_v1', 'tt-1-1-mid', 'tt-1-1-mid', 'topic_test', 'topic-1-1',
         'tt-1-1-mid', 'Topic 1.1 Mid Test', 'Mid-topic check', 'mid_topic', NULL, 0
       )`
    );
    // Attach two separate items for tt-1-1-mid (distinct item_ids & slot_ids)
    for (let i = 1; i <= 2; i += 1) {
      const itemId = `item_tt_1_1_mid_${i}`;
      const slotId = `slot_tt_1_1_mid_${i}`;
      await dbQuery(
        `INSERT INTO items (
           content_release_id, item_id, content_version, content_sha256,
           item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
           difficulty, stem_markdown, source_refs_json, status
         )
         VALUES (
           'rel_same_day_148_v1', $1, 1, 'sha_mid_' || $1,
           'topic_test', $2, '1.1', '{}',
           'applied', 'Mid question ' || $3, '[]'::jsonb, 'active'
         )`,
        [itemId, slotId, String(i)]
      );
      for (let o = 0; o < 4; o += 1) {
        await dbQuery(
          `INSERT INTO item_options (content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order)
           VALUES ('rel_same_day_148_v1', $1, $2, $3, $4, $5)`,
          [itemId, `opt_${o + 1}`, `Option ${o + 1}`, o === 0 ? null : 'over_engineering', o + 1]
        );
      }
      await dbQuery(
        `INSERT INTO item_keys (
           content_release_id, item_id, correct_option_id,
           per_option_rationales_json, explanation_summary, grading_source_refs_json
         )
         VALUES (
           'rel_same_day_148_v1', $1, 'opt_1',
           '{"opt_1":"Correct","opt_2":"Wrong","opt_3":"Wrong","opt_4":"Wrong"}'::jsonb,
           'Summary',
           '[]'::jsonb
         )`,
        [itemId]
      );
      await dbQuery(
        `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
         VALUES ('rel_same_day_148_v1', 'tt-1-1-mid', NULL, $1, $2)`,
        [itemId, i]
      );
      itemKeysById.set(itemId, {
        itemId,
        correctOptionId: 'opt_1',
        primaryTaskStatementId: '1.1',
        domainId: 'd1',
      });
    }
  }, 60_000);

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    if (prevDbUrl !== undefined) process.env.DATABASE_URL = prevDbUrl;
    else delete process.env.DATABASE_URL;
    if (prevDbUnpooled !== undefined) process.env.DATABASE_URL_UNPOOLED = prevDbUnpooled;
    else delete process.env.DATABASE_URL_UNPOOLED;
    if (prevAppOrigin !== undefined) process.env.APP_ORIGIN = prevAppOrigin;
    else delete process.env.APP_ORIGIN;
    if (prevTestAdapters !== undefined) process.env.INTROSPECT_TEST_ADAPTERS = prevTestAdapters;
    else delete process.env.INTROSPECT_TEST_ADAPTERS;
    await db.drop();
  });

  async function createAuthLearner(suffix: string) {
    const learner = await upsertLearnerByWorkOsUserId(
      `wos_148_${suffix}`,
      `learner-148-${suffix}@example.com`
    );
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email ?? `learner-148-${suffix}@example.com`,
    });
    return { learner, token };
  }

  async function fetchBriefing(token: string, formId: string): Promise<AssessmentBriefingDTO> {
    const res = await briefingGet(
      new Request(`${APP_ORIGIN}/api/assessments/${formId}/briefing`, {
        headers: { cookie: `${TEST_SESSION_COOKIE_NAME}=${token}` },
      }),
      { params: Promise.resolve({ formId }) }
    );
    expect(res.status).toBe(200);
    return (await res.json()) as AssessmentBriefingDTO;
  }

  async function startViaApi(
    token: string,
    formId: string,
    calendar?: { clientTimeZone?: string; clientTzOffsetMinutes?: number }
  ): Promise<{ attemptId: string; isPractice?: boolean; detail: ActiveAttemptDetailDTO }> {
    const startRes = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/${formId}/start`, {
        method: 'POST',
        headers: {
          origin: APP_ORIGIN,
          'content-type': 'application/json',
          cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({
          action: 'start',
          ...(calendar?.clientTimeZone ? { clientTimeZone: calendar.clientTimeZone } : {}),
          ...(typeof calendar?.clientTzOffsetMinutes === 'number'
            ? { clientTzOffsetMinutes: calendar.clientTzOffsetMinutes }
            : {}),
        }),
      }),
      { params: Promise.resolve({ formId }) }
    );
    expect(startRes.status).toBe(201);
    const body = (await startRes.json()) as { ok: true; attemptId: string; isPractice?: boolean };

    const getRes = await attemptGet(
      new Request(`${APP_ORIGIN}/api/attempts/${body.attemptId}`, {
        headers: { cookie: `${TEST_SESSION_COOKIE_NAME}=${token}` },
      }),
      { params: Promise.resolve({ attemptId: body.attemptId }) }
    );
    expect(getRes.status).toBe(200);
    const detail = (await getRes.json()) as ActiveAttemptDetailDTO;
    return { attemptId: body.attemptId, isPractice: body.isPractice, detail };
  }

  async function answerAndSubmit(
    token: string,
    attempt: ActiveAttemptDetailDTO,
    correctPredicate: (itemIndex: number, itemId: string) => boolean
  ): Promise<AttemptResultsDTO> {
    for (let idx = 0; idx < attempt.items.length; idx += 1) {
      const item = attempt.items[idx];
      const meta = itemKeysById.get(item.itemId);
      if (!meta) throw new Error(`Missing key metadata for ${item.itemId}`);
      const wantCorrect = correctPredicate(idx, item.itemId);
      const chosen = wantCorrect
        ? meta.correctOptionId
        : (item.options.find((o) => o.optionId !== meta.correctOptionId)?.optionId ?? null);

      const putRes = await responsePut(
        new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}/responses/${item.itemPosition}`, {
          method: 'PUT',
          headers: {
            origin: APP_ORIGIN,
            'content-type': 'application/json',
            cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
          },
          body: JSON.stringify({
            selectedOptionId: chosen,
            flagged: false,
            sequenceRev: 1,
          }),
        }),
        { params: Promise.resolve({ attemptId: attempt.attemptId, itemPosition: String(item.itemPosition) }) }
      );
      expect(putRes.status).toBe(200);
    }

    const submitRes = await submitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}/submit`, {
        method: 'POST',
        headers: {
          origin: APP_ORIGIN,
          'content-type': 'application/json',
          cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ attemptId: attempt.attemptId }) }
    );
    expect(submitRes.status).toBe(200);

    const resultsRes = await resultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}/results`, {
        headers: { cookie: `${TEST_SESSION_COOKIE_NAME}=${token}` },
      }),
      { params: Promise.resolve({ attemptId: attempt.attemptId }) }
    );
    expect(resultsRes.status).toBe(200);
    return (await resultsRes.json()) as AttemptResultsDTO;
  }

  async function abandonViaApi(token: string, attemptId: string) {
    const res = await abandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/abandon`, {
        method: 'POST',
        headers: {
          origin: APP_ORIGIN,
          'content-type': 'application/json',
          cookie: `${TEST_SESSION_COOKIE_NAME}=${token}`,
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(res.status).toBe(200);
  }

  it('AC1 & AC2: 50% fail then same-day 100% retake is practice (Needs review + 50% row); next-day 100% grants Mastered', async () => {
    const pool = await getDbPool();
    const { learner, token } = await createAuthLearner('fail_then_practice');

    // Day 1 10:00 UTC: fail tt-2-1-end (single-test Topic) with 3/6 = 50%
    setServerClock(createFixedClock('2026-06-15T10:00:00.000Z'));
    const briefingBefore = await fetchBriefing(token, 'tt-2-1-end');
    expect(briefingBefore.lastEndedAt).toBeNull();

    const first = await startViaApi(token, 'tt-2-1-end', { clientTimeZone: 'UTC' });
    expect(first.isPractice).toBe(false);
    setServerClock(createFixedClock('2026-06-15T10:05:00.000Z'));
    const firstResults = await answerAndSubmit(token, first.detail, (idx) => idx < 3);
    expect(firstResults.accuracyPct).toBe(50);
    expect(firstResults.isPractice).toBe(false);
    expect(firstResults.masteryDelta.appliesToMastery).toBe(true);

    // Briefing now reports lastEndedAt on Day 1
    const briefingAfterFail = await fetchBriefing(token, 'tt-2-1-end');
    expect(briefingAfterFail.lastEndedAt).toBe('2026-06-15T10:05:00.000Z');
    expect(briefingAfterFail.pastAttempts).toHaveLength(1);
    expect(briefingAfterFail.pastAttempts[0].isPractice).toBe(false);

    // Day 1 10:10 UTC: retake immediately with 6/6 = 100% -> MUST be practice!
    setServerClock(createFixedClock('2026-06-15T10:10:00.000Z'));
    const practiceRun = await startViaApi(token, 'tt-2-1-end', { clientTimeZone: 'UTC' });
    expect(practiceRun.isPractice).toBe(true);
    setServerClock(createFixedClock('2026-06-15T10:15:00.000Z'));
    const practiceResults = await answerAndSubmit(token, practiceRun.detail, () => true);

    expect(practiceResults.accuracyPct).toBe(100);
    expect(practiceResults.isPractice).toBe(true);
    expect(practiceResults.masteryDelta.appliesToMastery).toBe(false);
    expect(practiceResults.masteryDelta.topic).toBeNull();
    expect(practiceResults.masteryDelta.examDomain).toBeNull();

    // Debrief summary for practice run also has NO masteryDelta update
    const debriefSummary = buildDebriefSummaryDTO(practiceResults, []);
    expect(debriefSummary.masteryDelta.appliesToMastery).toBe(false);
    expect(debriefSummary.masteryDelta.topic).toBeNull();
    expect(debriefSummary.masteryDelta.examDomain).toBeNull();

    // Topic Mastery stays Needs review (50%)
    const masteryAfterPractice = await computeLearnerMastery(pool, learner.id);
    expect(masteryAfterPractice.topicsById['topic-2-1'].band).toBe('needs_review');
    expect(masteryAfterPractice.topicsById['topic-2-1'].accuracyPct).toBe(50);

    // Course page and Topic page test rows still show 50% (last COUNTING score)
    const homeAfterPractice = await getCourseHomeForLearner(pool, learner.id);
    const homeTopic21 = homeAfterPractice.examDomains
      .flatMap((d) => d.topics)
      .find((t) => t.topicId === 'topic-2-1');
    expect(homeTopic21?.mastery.band).toBe('needs_review');
    expect(homeTopic21?.topicTests[0].completed).toBe(true);
    expect(homeTopic21?.topicTests[0].latestAccuracyPct).toBe(50);

    const detailAfterPractice = await getTopicDetailForLearner(pool, learner.id, 'topic-2-1');
    expect(detailAfterPractice?.mastery.band).toBe('needs_review');
    expect(detailAfterPractice?.topicTests[0].completed).toBe(true);
    expect(detailAfterPractice?.topicTests[0].latestAccuracyPct).toBe(50);

    // Both lists ("Past attempts" and "Your results") list BOTH runs and tag ONLY the practice run
    const briefingAfterPractice = await fetchBriefing(token, 'tt-2-1-end');
    expect(briefingAfterPractice.pastAttempts).toHaveLength(2);
    expect(briefingAfterPractice.pastAttempts[0]).toMatchObject({
      attemptId: practiceRun.attemptId,
      accuracyPct: 100,
      isPractice: true,
    });
    expect(briefingAfterPractice.pastAttempts[1]).toMatchObject({
      attemptId: first.attemptId,
      accuracyPct: 50,
      isPractice: false,
    });

    expect(detailAfterPractice?.pastAttempts).toHaveLength(2);
    expect(detailAfterPractice?.pastAttempts[0]).toMatchObject({
      attemptId: practiceRun.attemptId,
      accuracyPct: 100,
      isPractice: true,
    });
    expect(detailAfterPractice?.pastAttempts[1]).toMatchObject({
      attemptId: first.attemptId,
      accuracyPct: 50,
      isPractice: false,
    });

    // Day 2 09:00 UTC: retake with 100% -> counts and grants Mastered!
    setServerClock(createFixedClock('2026-06-16T09:00:00.000Z'));
    const nextDayRun = await startViaApi(token, 'tt-2-1-end', { clientTimeZone: 'UTC' });
    expect(nextDayRun.isPractice).toBe(false);
    setServerClock(createFixedClock('2026-06-16T09:05:00.000Z'));
    const nextDayResults = await answerAndSubmit(token, nextDayRun.detail, () => true);
    expect(nextDayResults.isPractice).toBe(false);
    expect(nextDayResults.masteryDelta.appliesToMastery).toBe(true);
    expect(nextDayResults.masteryDelta.topic?.after.band).toBe('mastered');

    const detailAfterNextDay = await getTopicDetailForLearner(pool, learner.id, 'topic-2-1');
    expect(detailAfterNextDay?.mastery.band).toBe('mastered');
    expect(detailAfterNextDay?.topicTests[0].latestAccuracyPct).toBe(100);
  });

  it('AC3: pass a Topic Test, then fail a same-day practice run -> Topic stays Mastered and row keeps 100%', async () => {
    const pool = await getDbPool();
    const { learner, token } = await createAuthLearner('pass_then_fail_practice');

    setServerClock(createFixedClock('2026-06-15T10:00:00.000Z'));
    const passRun = await startViaApi(token, 'tt-2-1-end', { clientTimeZone: 'UTC' });
    expect(passRun.isPractice).toBe(false);
    await answerAndSubmit(token, passRun.detail, () => true);

    const masteryBefore = await computeLearnerMastery(pool, learner.id);
    expect(masteryBefore.topicsById['topic-2-1'].band).toBe('mastered');

    // Same-day practice run scoring 0%
    setServerClock(createFixedClock('2026-06-15T11:00:00.000Z'));
    const failPractice = await startViaApi(token, 'tt-2-1-end', { clientTimeZone: 'UTC' });
    expect(failPractice.isPractice).toBe(true);
    const failResults = await answerAndSubmit(token, failPractice.detail, () => false);
    expect(failResults.accuracyPct).toBe(0);
    expect(failResults.isPractice).toBe(true);
    expect(failResults.masteryDelta.appliesToMastery).toBe(false);

    const masteryAfter = await computeLearnerMastery(pool, learner.id);
    expect(masteryAfter.topicsById['topic-2-1'].band).toBe('mastered');
    expect(masteryAfter.topicsById['topic-2-1'].accuracyPct).toBe(100);

    const home = await getCourseHomeForLearner(pool, learner.id);
    const topic21 = home.examDomains
      .flatMap((d) => d.topics)
      .find((t) => t.topicId === 'topic-2-1');
    expect(topic21?.topicTests[0].latestAccuracyPct).toBe(100);
  });

  it('AC4: a 100% practice run does NOT clear a Mock Exam review suggestion; a counting run DOES', async () => {
    const pool = await getDbPool();
    const { learner, token } = await createAuthLearner('review_flag_practice');

    // Day 1 08:00: submit Mock exam 1 missing all TS 2.1 / 2.2 questions to raise open review flags on topic-2-1
    setServerClock(createFixedClock('2026-06-15T08:00:00.000Z'));
    const mockRun = await startViaApi(token, 'mock-exam-1');
    setServerClock(createFixedClock('2026-06-15T08:30:00.000Z'));
    await answerAndSubmit(token, mockRun.detail, (_, itemId) => {
      const meta = itemKeysById.get(itemId);
      return meta?.primaryTaskStatementId !== '2.1' && meta?.primaryTaskStatementId !== '2.2';
    });

    const openFlagsInitial = await getOpenReviewFlagsForLearner(pool, learner.id, undefined, 'ccar-f');
    expect(openFlagsInitial.map((f) => f.taskStatementId)).toEqual(
      expect.arrayContaining(['2.1', '2.2'])
    );

    // Day 1 09:00: fail tt-2-1-end (0%) -> counting run (doesn't clear flags because < 80%)
    setServerClock(createFixedClock('2026-06-15T09:00:00.000Z'));
    const countingFail = await startViaApi(token, 'tt-2-1-end', { clientTimeZone: 'UTC' });
    await answerAndSubmit(token, countingFail.detail, () => false);

    // Day 1 09:10: retake tt-2-1-end with 100% (same-day practice) -> MUST NOT clear open review flags!
    setServerClock(createFixedClock('2026-06-15T09:10:00.000Z'));
    const practicePerfect = await startViaApi(token, 'tt-2-1-end', { clientTimeZone: 'UTC' });
    expect(practicePerfect.isPractice).toBe(true);
    const practicePerfectRes = await answerAndSubmit(token, practicePerfect.detail, () => true);
    expect(practicePerfectRes.accuracyPct).toBe(100);

    const openFlagsAfterPractice = await getOpenReviewFlagsForLearner(pool, learner.id, undefined, 'ccar-f');
    expect(openFlagsAfterPractice.map((f) => f.taskStatementId)).toEqual(
      expect.arrayContaining(['2.1', '2.2'])
    );

    // Day 2 09:00: counting 100% run on tt-2-1-end -> CLEARS both review flags!
    setServerClock(createFixedClock('2026-06-16T09:00:00.000Z'));
    const countingPerfect = await startViaApi(token, 'tt-2-1-end', { clientTimeZone: 'UTC' });
    expect(countingPerfect.isPractice).toBe(false);
    await answerAndSubmit(token, countingPerfect.detail, () => true);

    const openFlagsAfterCounting = await getOpenReviewFlagsForLearner(pool, learner.id, undefined, 'ccar-f');
    expect(openFlagsAfterCounting.find((f) => f.taskStatementId === '2.1')).toBeUndefined();
    expect(openFlagsAfterCounting.find((f) => f.taskStatementId === '2.2')).toBeUndefined();
  });

  it('AC5: abandoning a Topic Test makes a same-day restart practice; after 100%, Topic is NOT Mastered and test still looks untaken & suggested', async () => {
    const pool = await getDbPool();
    const { learner, token } = await createAuthLearner('abandon_then_practice');

    // Mark lesson completed so Topic/Course primary action suggests taking the Topic Test
    await dbQuery(
      `INSERT INTO lesson_progress (learner_id, lesson_id, status, current_beat_index, total_beats, completed_at)
       VALUES ($1, 'topic-2-1-lesson-1', 'completed', 0, 1, '2026-06-15T08:00:00.000Z')`,
      [learner.id]
    );

    setServerClock(createFixedClock('2026-06-15T10:00:00.000Z'));
    const run1 = await startViaApi(token, 'tt-2-1-end', { clientTimeZone: 'UTC' });
    expect(run1.isPractice).toBe(false);

    setServerClock(createFixedClock('2026-06-15T10:02:00.000Z'));
    await abandonViaApi(token, run1.attemptId);

    // Briefing has NO pastAttempts (abandoned never listed), but lastEndedAt is set!
    const briefing = await fetchBriefing(token, 'tt-2-1-end');
    expect(briefing.pastAttempts).toHaveLength(0);
    expect(briefing.lastEndedAt).toBe('2026-06-15T10:02:00.000Z');

    // Restart same day -> MUST be practice!
    setServerClock(createFixedClock('2026-06-15T10:05:00.000Z'));
    const run2 = await startViaApi(token, 'tt-2-1-end', { clientTimeZone: 'UTC' });
    expect(run2.isPractice).toBe(true);
    const run2Results = await answerAndSubmit(token, run2.detail, () => true);
    expect(run2Results.accuracyPct).toBe(100);
    expect(run2Results.isPractice).toBe(true);

    // Topic is NOT Mastered (still not_started), test row still looks untaken, and app still suggests taking it!
    const detail = await getTopicDetailForLearner(pool, learner.id, 'topic-2-1');
    expect(detail?.mastery.band).toBe('not_started');
    expect(detail?.topicTests[0].completed).toBe(false);
    expect(detail?.topicTests[0].latestAccuracyPct).toBeNull();
    expect(detail?.primaryAction.kind).toBe('take_topic_test');
    expect(detail?.primaryAction.formId).toBe('tt-2-1-end');
    // "Your results" still lists the practice run with isPractice: true
    expect(detail?.pastAttempts).toHaveLength(1);
    expect(detail?.pastAttempts[0]).toMatchObject({
      attemptId: run2.attemptId,
      accuracyPct: 100,
      isPractice: true,
    });

    const home = await getCourseHomeForLearner(pool, learner.id);
    const homeTopic21 = home.examDomains
      .flatMap((d) => d.topics)
      .find((t) => t.topicId === 'topic-2-1');
    expect(homeTopic21?.mastery.band).toBe('not_started');
    expect(homeTopic21?.topicTests[0].completed).toBe(false);
    expect(homeTopic21?.topicTests[0].latestAccuracyPct).toBeNull();
  });

  it('AC6: midnight & device-vs-server timezone boundaries (23:50 -> 00:10 counts, 00:05 -> 00:10 practice, 23:50 practice -> 00:10 stays practice)', async () => {
    const { token } = await createAuthLearner('midnight_tokyo');
    const tokyo = { clientTimeZone: 'Asia/Tokyo', clientTzOffsetMinutes: -540 };

    // 1. Run 1 ends at 23:50 Tokyo (2026-06-15T14:50:00Z — UTC is June 15)
    setServerClock(createFixedClock('2026-06-15T14:40:00.000Z'));
    const r1 = await startViaApi(token, 'tt-2-1-end', tokyo);
    expect(r1.isPractice).toBe(false);
    setServerClock(createFixedClock('2026-06-15T14:50:00.000Z'));
    await answerAndSubmit(token, r1.detail, () => false);

    // 2. Run 2 starts at 00:10 Tokyo next local day (2026-06-15T15:10:00Z — server UTC is STILL June 15!) -> COUNTS!
    setServerClock(createFixedClock('2026-06-15T15:10:00.000Z'));
    const r2 = await startViaApi(token, 'tt-2-1-end', tokyo);
    expect(r2.isPractice).toBe(false);
    setServerClock(createFixedClock('2026-06-15T15:12:00.000Z'));
    await answerAndSubmit(token, r2.detail, () => true);

    // 3. Separate learner: last ended at 00:05 Tokyo (15:05Z), next starts at 00:10 Tokyo (15:10Z) -> PRACTICE!
    const { token: tokenB } = await createAuthLearner('midnight_tokyo_b');
    setServerClock(createFixedClock('2026-06-15T15:00:00.000Z'));
    const b1 = await startViaApi(tokenB, 'tt-2-1-end', tokyo);
    expect(b1.isPractice).toBe(false);
    setServerClock(createFixedClock('2026-06-15T15:05:00.000Z'));
    await answerAndSubmit(tokenB, b1.detail, () => false);

    setServerClock(createFixedClock('2026-06-15T15:10:00.000Z'));
    const b2 = await startViaApi(tokenB, 'tt-2-1-end', tokyo);
    expect(b2.isPractice).toBe(true);
    await answerAndSubmit(tokenB, b2.detail, () => true);

    // 4. Separate learner: practice run starts at 23:50 Tokyo (14:50Z) and ends at 00:10 Tokyo (15:10Z) -> STAYS PRACTICE!
    const { learner: learnerC, token: tokenC } = await createAuthLearner('midnight_tokyo_c');
    setServerClock(createFixedClock('2026-06-15T12:00:00.000Z')); // 21:00 Tokyo June 15
    const c1 = await startViaApi(tokenC, 'tt-2-1-end', tokyo);
    await answerAndSubmit(tokenC, c1.detail, () => false);

    setServerClock(createFixedClock('2026-06-15T14:50:00.000Z')); // 23:50 Tokyo June 15 -> practice!
    const c2 = await startViaApi(tokenC, 'tt-2-1-end', tokyo);
    expect(c2.isPractice).toBe(true);
    setServerClock(createFixedClock('2026-06-15T15:10:00.000Z')); // 00:10 Tokyo June 16 -> STILL practice!
    const c2Results = await answerAndSubmit(tokenC, c2.detail, () => true);
    expect(c2Results.isPractice).toBe(true);
    expect(c2Results.masteryDelta.appliesToMastery).toBe(false);

    const pool = await getDbPool();
    const masteryC = await computeLearnerMastery(pool, learnerC.id);
    expect(masteryC.topicsById['topic-2-1'].band).toBe('needs_review');

    // 5. Device behind UTC (America/Los_Angeles, UTC-7): ends 16:50 local (23:50Z), restarts 17:10 local (00:10Z next UTC day) -> PRACTICE!
    setServerClock(createFixedClock('2026-06-15T23:40:00.000Z'));
    const { token: tokenLA } = await createAuthLearner('midnight_la');
    const la = { clientTimeZone: 'America/Los_Angeles', clientTzOffsetMinutes: 420 };
    const la1 = await startViaApi(tokenLA, 'tt-2-1-end', la);
    expect(la1.isPractice).toBe(false);
    setServerClock(createFixedClock('2026-06-15T23:50:00.000Z')); // 16:50 LA June 15
    await answerAndSubmit(tokenLA, la1.detail, () => false);

    setServerClock(createFixedClock('2026-06-16T00:10:00.000Z')); // 17:10 LA June 15 (UTC is June 16!)
    const la2 = await startViaApi(tokenLA, 'tt-2-1-end', la);
    expect(la2.isPractice).toBe(true);
  });

  it('AC7: a run of one test does NOT make the other test of the same Topic practice; viewing old results does not trigger practice', async () => {
    const { token } = await createAuthLearner('two_tests_independent');

    setServerClock(createFixedClock('2026-06-15T10:00:00.000Z'));
    const midRun = await startViaApi(token, 'tt-1-1-mid', { clientTimeZone: 'UTC' });
    expect(midRun.isPractice).toBe(false);
    await answerAndSubmit(token, midRun.detail, () => true);

    // Same day, start tt-1-1-end in the SAME topic-1-1 -> MUST count (NOT practice)!
    setServerClock(createFixedClock('2026-06-15T10:05:00.000Z'));
    const endBriefing = await fetchBriefing(token, 'tt-1-1-end');
    expect(endBriefing.lastEndedAt).toBeNull();
    const endRun = await startViaApi(token, 'tt-1-1-end', { clientTimeZone: 'UTC' });
    expect(endRun.isPractice).toBe(false);
    await answerAndSubmit(token, endRun.detail, () => true);

    // Next day: open old results of tt-1-1-end, then start tt-1-1-end -> MUST still count!
    setServerClock(createFixedClock('2026-06-16T10:00:00.000Z'));
    const oldResultsRes = await resultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${endRun.attemptId}/results`, {
        headers: { cookie: `${TEST_SESSION_COOKIE_NAME}=${token}` },
      }),
      { params: Promise.resolve({ attemptId: endRun.attemptId }) }
    );
    expect(oldResultsRes.status).toBe(200);

    const nextDayEndRun = await startViaApi(token, 'tt-1-1-end', { clientTimeZone: 'UTC' });
    expect(nextDayEndRun.isPractice).toBe(false);
  });

  it('AC8 & Mock Exams: pre-existing attempts (is_practice = FALSE default) keep Mastery, and Mock Exams are unaffected', async () => {
    const pool = await getDbPool();
    const { learner, token } = await createAuthLearner('legacy_and_mocks');

    // Insert a pre-existing attempt without specifying is_practice (verifies DEFAULT FALSE)
    setServerClock(createFixedClock('2026-06-10T10:00:00.000Z'));
    const initialRun = await startViaApi(token, 'tt-3-1-end', { clientTimeZone: 'UTC' });
    await answerAndSubmit(token, initialRun.detail, () => true);

    const colCheck = await dbQuery<{ is_practice: boolean }>(
      `SELECT is_practice FROM attempts WHERE id = $1`,
      [initialRun.attemptId]
    );
    expect(colCheck.rows[0]?.is_practice).toBe(false);

    const mastery = await computeLearnerMastery(pool, learner.id);
    expect(mastery.topicsById['topic-3-1'].band).toBe('mastered');

    // Mock Exam: same-day second run keeps attempts.is_practice = false (mock_results handles attempt_kind)
    setServerClock(createFixedClock('2026-06-15T10:00:00.000Z'));
    const mock1 = await startViaApi(token, 'mock-exam-1');
    expect(mock1.isPractice).toBe(false);
    await answerAndSubmit(token, mock1.detail, () => true);

    setServerClock(createFixedClock('2026-06-15T12:00:00.000Z'));
    const mock2 = await startViaApi(token, 'mock-exam-1');
    expect(mock2.isPractice).toBe(false);
  });
});
