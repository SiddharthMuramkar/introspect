import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { assertNoSecretFields } from '@/lib/content/projections';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { resetDefaultLazyAttemptExpiryHandler } from '@/lib/db/learner-lock';
import { computeLearnerMastery } from '@/lib/mastery';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import type {
  ActiveAttemptDetailDTO,
  AttemptResultsDTO,
} from '@/lib/assessments/types';
import type { CourseHomeDTO, TopicDetailDTO } from '@/lib/course/home-service';
import type { MockExamBriefingDTO, MockExamIndexDTO } from '@/lib/mocks/types';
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
import { GET as mocksIndexGet } from '@/app/api/mocks/route';
import { GET as mockBriefingGet } from '@/app/api/mocks/[formId]/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { GET as gateStatusGet } from '@/app/api/assessments/gate-status/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { POST as attemptAbandonPost } from '@/app/api/attempts/[attemptId]/abandon/route';
import { GET as attemptResultsGet } from '@/app/api/attempts/[attemptId]/results/route';
import { GET as courseHomeGet } from '@/app/api/course/home/route';
import { GET as topicDetailGet } from '@/app/api/course/topics/[topicId]/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { upsertTestLessonProgress } from '../course/seed-fixtures';
import {
  loadReleaseAnswerKeys,
  seedFullMockExamCourseRelease,
  type ItemKeyMeta,
} from './mock-fixture';

const APP_ORIGIN = 'http://127.0.0.1:3203';
const RELEASE_ID = 'rel-t35-mocks-v1';
const NAMESPACE = 'ns-t35-mocks-v1';

const FIXTURE_CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/agent-loop#stop-reasons#000',
    score: 0.96,
    chunkText: 'Inspect stop_reason tool_use vs end_turn to control agentic loop termination.',
    headingPath: 'Claude Agent SDK > Agent Loop > Stop Reasons',
    sectionKey: 'agent-sdk/agent-loop#stop-reasons',
    docSlug: 'agent-sdk/agent-loop',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.1'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    symbols: ['stop_reason', 'end_turn', 'tool_use'],
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#stop-reasons',
    docTitle: 'Claude Agent SDK — Agent Loop',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
];

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function makeSimpleSse(content: string): Response {
  const chunks = [
    {
      id: 'chatcmpl_t35',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_t35',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    },
  ];
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

async function collectTsFiles(dir: string): Promise<string[]> {
  const results: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await collectTsFiles(full)));
    } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
      results.push(full);
    }
  }
  return results;
}

describe('Ticket #35 — Timed Mock Exam Lifecycle, 120m Server Expiry, Separate Scoring, Review Flags & Course Home Cascade', () => {
  let db: IsolatedTestDatabase;
  let answerKeys: Map<string, ItemKeyMeta>;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t35');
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
  });

  afterEach(() => {
    resetAllTestAdapters();
    resetDefaultLazyAttemptExpiryHandler();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    resetDefaultLazyAttemptExpiryHandler();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  async function startAttempt(token: string, formId: string): Promise<ActiveAttemptDetailDTO> {
    const startRes = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/${formId}/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId }) }
    );
    expect([200, 201]).toContain(startRes.status);
    const { attemptId } = (await startRes.json()) as { attemptId: string };

    const getRes = await attemptGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
    expect(getRes.status).toBe(200);
    return (await getRes.json()) as ActiveAttemptDetailDTO;
  }

  async function saveAnswer(
    token: string,
    attemptId: string,
    itemPosition: number,
    selectedOptionId: string | null,
    flagged = false,
    sequenceRev = 1
  ): Promise<Response> {
    return responsePut(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/${itemPosition}`, {
        method: 'PUT',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ selectedOptionId, flagged, sequenceRev }),
      }),
      { params: Promise.resolve({ attemptId, itemPosition: String(itemPosition) }) }
    );
  }

  async function submitAttemptViaHttp(token: string, attemptId: string): Promise<Response> {
    return attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/submit`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
        },
      }),
      { params: Promise.resolve({ attemptId }) }
    );
  }

  async function completeAssessmentWithRule(
    token: string,
    formId: string,
    shouldAnswerCorrectly: (item: ActiveAttemptDetailDTO['items'][number], key: ItemKeyMeta) => boolean | 'blank'
  ): Promise<{ attemptId: string; results: AttemptResultsDTO }> {
    const attempt = await startAttempt(token, formId);
    for (const item of attempt.items) {
      const key = answerKeys.get(item.itemId)!;
      const decision = shouldAnswerCorrectly(item, key);
      if (decision === 'blank') continue;
      const opt = decision
        ? item.options.find((o) => o.optionId === key.correctOptionId)!
        : item.options.find((o) => o.optionId !== key.correctOptionId)!;
      const saveRes = await saveAnswer(token, attempt.attemptId, item.itemPosition, opt.optionId, false, 1);
      expect(saveRes.status).toBe(200);
    }
    const subRes = await submitAttemptViaHttp(token, attempt.attemptId);
    expect(subRes.status).toBe(200);

    const resGet = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}/results`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId: attempt.attemptId }) }
    );
    expect(resGet.status).toBe(200);
    const results = (await resGet.json()) as AttemptResultsDTO;
    return { attemptId: attempt.attemptId, results };
  }

  async function masterAllFiveDomains(token: string): Promise<void> {
    for (const formId of ['tt-1-1-end', 'tt-2-1-end', 'tt-3-1-end', 'tt-4-1-end', 'tt-5-1-end']) {
      await completeAssessmentWithRule(token, formId, () => true);
    }
  }

  it('audits ZERO A2UI imports in mock runner/views/services and ZERO TopNav imports in MockExamRunner', async () => {
    const dirs = [
      path.resolve(process.cwd(), 'src/lib/mocks'),
      path.resolve(process.cwd(), 'src/components/mocks'),
      path.resolve(process.cwd(), 'src/app/mocks'),
    ];
    const files = [
      ...(await Promise.all(dirs.map(collectTsFiles))).flat(),
      path.resolve(process.cwd(), 'src/components/results/MockExamResultsView.tsx'),
      path.resolve(process.cwd(), 'src/lib/assessments/mock-expiry.ts'),
    ];

    const forbiddenA2ui = [/@a2ui\//, /A2uiSurfaceHost/, /DynamicA2uiSurface/, /components\/a2ui/, /lib\/a2ui/];
    for (const file of files) {
      const content = await fs.readFile(file, 'utf8');
      for (const pat of forbiddenA2ui) {
        expect(pat.test(content), `Forbidden A2UI ref ${pat} in ${file}`).toBe(false);
      }
    }

    const runnerSrc = await fs.readFile(
      path.resolve(process.cwd(), 'src/components/mocks/MockExamRunner.tsx'),
      'utf8'
    );
    expect(runnerSrc).not.toMatch(/import\s+.*TopNav|<TopNav\b|components\/chrome\/TopNav/);
  });

  it('serves read-only Mock Index & Briefings (no clock started, Mock 1 omits warning, Mocks 2-4 show gaps, zero secrets, 401 unauth)', async () => {
    const unauthIndex = await mocksIndexGet(new Request(`${APP_ORIGIN}/api/mocks`));
    expect(unauthIndex.status).toBe(401);

    const unauthBriefing = await mockBriefingGet(
      new Request(`${APP_ORIGIN}/api/mocks/mock-exam-1`),
      { params: Promise.resolve({ formId: 'mock-exam-1' }) }
    );
    expect(unauthBriefing.status).toBe(401);

    const learner = await upsertLearnerByWorkOsUserId('wos_t35_briefing', 't35-briefing@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });

    // GET /api/mocks returns all 4 fixed 60-item Mock Exams
    const idxRes = await mocksIndexGet(
      new Request(`${APP_ORIGIN}/api/mocks`, { headers: { Cookie: cookieHeader(token) } })
    );
    expect(idxRes.status).toBe(200);
    const idxData = (await idxRes.json()) as MockExamIndexDTO;
    assertNoSecretFields(idxData, 'GET /api/mocks');
    expect(idxData.mocks).toHaveLength(4);
    expect(idxData.mocks.map((m) => [m.formId, m.itemCount, m.scenarioCount, m.timeLimitMinutes])).toEqual([
      ['mock-exam-1', 60, 4, 120],
      ['mock-exam-2', 60, 4, 120],
      ['mock-exam-3', 60, 4, 120],
      ['mock-exam-4', 60, 4, 120],
    ]);

    // Mock Exam 1 briefing: cold baseline -> showReadinessWarning === false!
    const m1Res = await mockBriefingGet(
      new Request(`${APP_ORIGIN}/api/mocks/mock-exam-1`, { headers: { Cookie: cookieHeader(token) } }),
      { params: Promise.resolve({ formId: 'mock-exam-1' }) }
    );
    expect(m1Res.status).toBe(200);
    const m1 = (await m1Res.json()) as MockExamBriefingDTO;
    assertNoSecretFields(m1, 'GET /api/mocks/mock-exam-1');
    expect(m1.isColdBaselineForm).toBe(true);
    expect(m1.nextAttemptKind).toBe('first_attempt');
    expect(m1.showReadinessWarning).toBe(false);

    // Mock Exam 2 briefing: gaps exist (5 domains not mastered) -> showReadinessWarning === true with study links!
    const m2Res = await mockBriefingGet(
      new Request(`${APP_ORIGIN}/api/mocks/mock-exam-2`, { headers: { Cookie: cookieHeader(token) } }),
      { params: Promise.resolve({ formId: 'mock-exam-2' }) }
    );
    expect(m2Res.status).toBe(200);
    const m2 = (await m2Res.json()) as MockExamBriefingDTO;
    assertNoSecretFields(m2, 'GET /api/mocks/mock-exam-2');
    expect(m2.isColdBaselineForm).toBe(false);
    expect(m2.nextAttemptKind).toBe('first_attempt');
    expect(m2.showReadinessWarning).toBe(true);
    expect(m2.readinessGaps.filter((g) => g.kind === 'domain_below_mastered')).toHaveLength(5);
    expect(m2.readinessGaps.every((g) => g.href.startsWith('/topics/'))).toBe(true);

    // Strictly read-only: ZERO attempts rows created!
    const attemptsCount = await dbQuery<{ c: string }>(
      `SELECT count(*)::text AS c FROM attempts WHERE learner_id = $1`,
      [learner.id]
    );
    expect(Number(attemptsCount.rows[0].c)).toBe(0);
  });

  it('enforces 120m clock, preserves Scenario/item order, serializes expiry-vs-submit race atomically, rejects late PUT 409, and releases Tutor lock BEFORE 403', async () => {
    const clock = createFixedClock('2026-12-23T14:00:00.000Z');
    setServerClock(clock);
    setPineconeAdapter(createInMemoryPineconeAdapter(FIXTURE_CHUNKS, { namespace: NAMESPACE }));
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => makeSimpleSse('Grounded explanation [1].'),
    });

    const learner = await upsertLearnerByWorkOsUserId('wos_t35_expiry_race', 't35-expiry@example.com');
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
      ttlMs: 12 * 60 * 60 * 1000,
    });

    // Open a Lesson session first so we can test Tutor 403 lock vs lazy expiry release
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-1`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(sessRes.status).toBe(200);
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    // Start Mock Exam 1 at T0 = 14:00:00Z -> expiresAt = 16:00:00Z
    const attempt = await startAttempt(token, 'mock-exam-1');
    expect(attempt.formKind).toBe('mock_exam');
    expect(attempt.questionCount).toBe(60);
    expect(attempt.scenarios).toHaveLength(4);
    expect(attempt.expiresAt).toBe('2026-12-23T16:00:00.000Z');
    assertNoSecretFields(attempt, 'GET /api/attempts/[mockId]');

    // Verify Scenario order (1..4) and within-Scenario item order (q01..q15) are preserved!
    expect(attempt.scenarios!.map((s) => s.scenarioId)).toEqual([
      'mock1_s1',
      'mock1_s2',
      'mock1_s3',
      'mock1_s4',
    ]);
    for (let pos = 0; pos < 60; pos += 1) {
      const expectedScenario = `mock1_s${Math.floor(pos / 15) + 1}`;
      const expectedItemId = `mock1_s${Math.floor(pos / 15) + 1}_q${String((pos % 15) + 1).padStart(2, '0')}`;
      expect(attempt.items[pos].scenarioId).toBe(expectedScenario);
      expect(attempt.items[pos].itemId).toBe(expectedItemId);
      expect(attempt.items[pos].options.map((o) => o.displayLetter)).toEqual(['A', 'B', 'C', 'D']);
    }

    // Answer first 12 items (10 correct, 2 wrong, leaving 48 blank) at T0 + 15m
    clock.advanceMs(15 * 60 * 1000);
    for (let pos = 0; pos < 12; pos += 1) {
      const item = attempt.items[pos];
      const key = answerKeys.get(item.itemId)!;
      const opt =
        pos < 10
          ? item.options.find((o) => o.optionId === key.correctOptionId)!
          : item.options.find((o) => o.optionId !== key.correctOptionId)!;
      const putRes = await saveAnswer(token, attempt.attemptId, pos, opt.optionId, pos === 10, 1);
      expect(putRes.status).toBe(200);
    }

    // While BEFORE expiresAt (T0 + 60m), Tutor route MUST return 403 assessment_lock_active!
    clock.advanceMs(45 * 60 * 1000);
    const lockedTutorRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId,
          messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Help me' }] }],
        }),
      })
    );
    expect(lockedTutorRes.status).toBe(403);
    const lockedBody = (await lockedTutorRes.json()) as { error: string };
    expect(lockedBody.error).toBe('assessment_lock_active');

    // Advance ServerClock strictly to exact 120m expiry deadline (16:00:00.000Z)
    clock.set('2026-12-23T16:00:00.000Z');

    // Fire concurrent expiry-vs-submit + late-write + Tutor-lock-check race!
    const lateOptionId = attempt.items[15].options[0].optionId;
    const [submit1, submit2, latePut, attemptRead, tutorAfterExpiry] = await Promise.all([
      submitAttemptViaHttp(token, attempt.attemptId),
      submitAttemptViaHttp(token, attempt.attemptId),
      saveAnswer(token, attempt.attemptId, 15, lateOptionId, false, 1),
      attemptGet(
        new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}`, {
          headers: { Cookie: cookieHeader(token) },
        }),
        { params: Promise.resolve({ attemptId: attempt.attemptId }) }
      ),
      tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            Cookie: cookieHeader(token),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId,
            messages: [{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'Explain stop_reason' }] }],
          }),
        })
      ),
    ]);

    // Both concurrent submits serialize cleanly to status='expired'
    expect(submit1.status).toBe(200);
    expect(submit2.status).toBe(200);
    expect(((await submit1.json()) as { status: string }).status).toBe('expired');
    expect(((await submit2.json()) as { status: string }).status).toBe('expired');

    // Late PUT at/after expires_at is rejected with 409 attempt_expired and NEVER written!
    expect(latePut.status).toBe(409);
    const lateErr = (await latePut.json()) as { error: string };
    expect(lateErr.error).toBe('attempt_expired');

    const lateRow = await dbQuery<{ item_position: number }>(
      `SELECT item_position FROM responses WHERE attempt_id = $1 AND item_position = 15`,
      [attempt.attemptId]
    );
    expect(lateRow.rows).toHaveLength(0);

    // Attempt read reflects expired
    expect(attemptRead.status).toBe(200);
    expect(((await attemptRead.json()) as ActiveAttemptDetailDTO).status).toBe('expired');

    // Lazy expiry finalized BEFORE 403 check so Tutor NEVER stuck with 403!
    expect(tutorAfterExpiry.status).not.toBe(403);
    expect(tutorAfterExpiry.status).toBe(200);
    await tutorAfterExpiry.text(); // drain SSE cleanly

    // Single atomic attempt_outcomes + single mock_results row
    const mrRows = await dbQuery<{
      attempt_kind: string;
      auto_submitted_on_expiry: boolean;
      overall_correct: number;
      overall_total: number;
    }>(
      `SELECT attempt_kind, auto_submitted_on_expiry, overall_correct, overall_total
         FROM mock_results
        WHERE attempt_id = $1`,
      [attempt.attemptId]
    );
    expect(mrRows.rows).toEqual([
      {
        attempt_kind: 'first_attempt',
        auto_submitted_on_expiry: true,
        overall_correct: 10,
        overall_total: 60,
      },
    ]);

    // Results API returns 200 with autoSubmittedOnExpiry=true, blanks=incorrect, 5-domain breakdown
    const resultsRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}/results`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId: attempt.attemptId }) }
    );
    expect(resultsRes.status).toBe(200);
    const results = (await resultsRes.json()) as AttemptResultsDTO;
    expect(results.status).toBe('expired');
    expect(results.correctCount).toBe(10);
    expect(results.unansweredCount).toBe(48);
    expect(results.mockMeta?.attemptKind).toBe('first_attempt');
    expect(results.mockMeta?.autoSubmittedOnExpiry).toBe(true);
    expect(results.mockMeta?.domainBreakdown.map((d) => [d.domainId, d.total])).toEqual([
      ['d1', 16],
      ['d2', 11],
      ['d3', 12],
      ['d4', 12],
      ['d5', 9],
    ]);
    expect(results.mockMeta?.scenarioBreakdown).toHaveLength(4);
    expect(results.mockMeta?.reviewSuggestionsRaised.length).toBeGreaterThan(0);

    // Cold Mock Exam 1 baseline NEVER altered Topic or Exam Domain Mastery!
    const mastery = await computeLearnerMastery(await (await import('@/lib/db/pool')).getDbPool(), learner.id);
    for (const domainId of ['d1', 'd2', 'd3', 'd4', 'd5']) {
      expect(mastery.domainsById[domainId].band).toBe('not_started');
    }
  });

  it('abandons Mock Exam before expiry with ZERO keys, ZERO mock_results, ZERO review_flags, and preserves first_attempt eligibility', async () => {
    const clock = createFixedClock('2026-12-23T10:00:00.000Z');
    setServerClock(clock);

    const learner = await upsertLearnerByWorkOsUserId('wos_t35_abandon', 't35-abandon@example.com');
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
      ttlMs: 12 * 60 * 60 * 1000,
    });

    const attempt = await startAttempt(token, 'mock-exam-1');
    // Save 3 picks
    for (let pos = 0; pos < 3; pos += 1) {
      await saveAnswer(token, attempt.attemptId, pos, attempt.items[pos].options[0].optionId, false, 1);
    }

    // Abandon before expiry
    clock.advanceMs(10 * 60 * 1000);
    const abandonRes = await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId: attempt.attemptId }) }
    );
    expect(abandonRes.status).toBe(200);
    const abandonBody = await abandonRes.json();
    assertNoSecretFields(abandonBody, 'abandon mock');

    // Lock released immediately
    const gateRes = await gateStatusGet(
      new Request(`${APP_ORIGIN}/api/assessments/gate-status`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(((await gateRes.json()) as { activeAttempt: unknown }).activeAttempt).toBeNull();

    // Abandoned attempt reveals zero items & results returns 403
    const getAbandoned = await attemptGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId: attempt.attemptId }) }
    );
    const abandonedDto = (await getAbandoned.json()) as ActiveAttemptDetailDTO;
    expect(abandonedDto.status).toBe('abandoned');
    expect(abandonedDto.items).toEqual([]);
    assertNoSecretFields(abandonedDto, 'get abandoned mock');

    const resAbandoned = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}/results`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId: attempt.attemptId }) }
    );
    expect(resAbandoned.status).toBe(403);

    // Zero mock_results, zero review_flags, briefing still shows nextAttemptKind = 'first_attempt' & empty history!
    const counts = await dbQuery<{ mr: string; rf: string }>(
      `SELECT
         (SELECT count(*)::text FROM mock_results WHERE learner_id = $1) AS mr,
         (SELECT count(*)::text FROM review_flags WHERE learner_id = $1) AS rf`,
      [learner.id]
    );
    expect(Number(counts.rows[0].mr)).toBe(0);
    expect(Number(counts.rows[0].rf)).toBe(0);

    const briefing = (await (
      await mockBriefingGet(
        new Request(`${APP_ORIGIN}/api/mocks/mock-exam-1`, { headers: { Cookie: cookieHeader(token) } }),
        { params: Promise.resolve({ formId: 'mock-exam-1' }) }
      )
    ).json()) as MockExamBriefingDTO;
    expect(briefing.nextAttemptKind).toBe('first_attempt');
    expect(briefing.pastAttempts).toEqual([]);
  });

  it('enforces separate first_attempt vs Practice scoring, raises review_flags on Mastered Topics, blocks same-form Practice/Lesson clearance, and clears via Topic Test or DIFFERENT Mock Exam', async () => {
    const clock = createFixedClock('2026-12-23T08:00:00.000Z');
    setServerClock(clock);

    const learner = await upsertLearnerByWorkOsUserId('wos_t35_scoring_flags', 't35-flags@example.com');
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
      ttlMs: 72 * 60 * 60 * 1000,
    });

    // 1. Master ALL 5 Exam Domains via Topic Tests (100% across all 5 Domains!)
    await masterAllFiveDomains(token);
    await dbQuery(
      `UPDATE courses SET metadata_json = $2::jsonb WHERE content_release_id = $1`,
      [RELEASE_ID, JSON.stringify({ topic_learner_titles: { 'topic-1-1': 'How agents loop' } })]
    );

    // Verify Mock Exam 2 briefing has ZERO readiness warning when all 5 domains are Mastered & 0 open flags!
    const m2Ready = (await (
      await mockBriefingGet(
        new Request(`${APP_ORIGIN}/api/mocks/mock-exam-2`, { headers: { Cookie: cookieHeader(token) } }),
        { params: Promise.resolve({ formId: 'mock-exam-2' }) }
      )
    ).json()) as MockExamBriefingDTO;
    expect(m2Ready.showReadinessWarning).toBe(false);
    expect(m2Ready.readinessGaps).toEqual([]);

    // 2. Take Mock Exam 1 (first_attempt): miss TS 1.1 (0/6 = 0%) and TS 3.1 (2/6 = 33.3%), ace all other TS!
    clock.advanceMs(10 * 60 * 1000);
    let ts31Seen = 0;
    const mock1First = await completeAssessmentWithRule(token, 'mock-exam-1', (_item, key) => {
      if (key.primaryTaskStatementId === '1.1') return false;
      if (key.primaryTaskStatementId === '3.1') {
        ts31Seen += 1;
        return ts31Seen <= 2; // 2/6 = 33.3% (< 80%)
      }
      return true;
    });

    expect(mock1First.results.correctCount).toBe(50);
    expect(mock1First.results.accuracyPct).toBe(83.33);
    expect(mock1First.results.mockMeta?.attemptKind).toBe('first_attempt');
    expect(mock1First.results.mockMeta?.reviewSuggestionsRaised.map((r) => r.taskStatementId)).toEqual([
      '1.1',
      '3.1',
    ]);
    // Results use the Course's plain Topic name where there is one
    expect(mock1First.results.mockMeta?.reviewSuggestionsRaised.map((r) => r.topicTitle)).toEqual([
      'How agents loop',
      'CLAUDE.md Hierarchy & Settings Precedence',
    ]);

    // Verify Topic & Domain Mastery STILL Mastered (100%) — Mock Exam NEVER drags down Mastery!
    const homeAfterMock1 = (await (
      await courseHomeGet(
        new Request(`${APP_ORIGIN}/api/course/home`, { headers: { Cookie: cookieHeader(token) } })
      )
    ).json()) as CourseHomeDTO;
    expect(homeAfterMock1.examDomains.every((d) => d.mastery.band === 'mastered')).toBe(true);

    // Even though Topics 1.1 & 3.1 are Mastered, open review suggestions appear on Course Home & Topic Detail!
    expect(homeAfterMock1.openReviewFlags.map((f) => f.taskStatementId)).toEqual(['1.1', '3.1']);
    // Tie-breaker check: both raised at same timestamp -> lowest correct/total (0/6 for 1.1 < 2/6 for 3.1) wins Priority 3!
    expect(homeAfterMock1.primaryAction.kind).toBe('review_suggestion');
    expect(homeAfterMock1.primaryAction.taskStatementId).toBe('1.1');

    // Topic Detail for topic-1-1 shows open review flag; topic-2-1 has ZERO open flags!
    const topic11 = (await (
      await topicDetailGet(
        new Request(`${APP_ORIGIN}/api/course/topics/topic-1-1`, { headers: { Cookie: cookieHeader(token) } }),
        { params: Promise.resolve({ topicId: 'topic-1-1' }) }
      )
    ).json()) as TopicDetailDTO;
    expect(topic11.openReviewFlags.map((f) => f.taskStatementId)).toEqual(['1.1']);

    const topic21 = (await (
      await topicDetailGet(
        new Request(`${APP_ORIGIN}/api/course/topics/topic-2-1`, { headers: { Cookie: cookieHeader(token) } }),
        { params: Promise.resolve({ topicId: 'topic-2-1' }) }
      )
    ).json()) as TopicDetailDTO;
    expect(topic21.openReviewFlags).toEqual([]);

    // Mock Exam 2 briefing NOW shows readiness warning due to open review flags (even though all 5 domains are Mastered!)
    const m2WithFlags = (await (
      await mockBriefingGet(
        new Request(`${APP_ORIGIN}/api/mocks/mock-exam-2`, { headers: { Cookie: cookieHeader(token) } }),
        { params: Promise.resolve({ formId: 'mock-exam-2' }) }
      )
    ).json()) as MockExamBriefingDTO;
    expect(m2WithFlags.showReadinessWarning).toBe(true);
    expect(m2WithFlags.readinessGaps.map((g) => g.id)).toEqual(['ts:1.1', 'ts:3.1']);

    // 3. Same-form Practice retake of Mock Exam 1 scoring 100%:
    //    - Briefing labels it Practice
    //    - NEVER overwrites first-attempt score (83.33% / 50/60)
    //    - NEVER clears open review flags (1.1 and 3.1 stay OPEN!)
    clock.advanceMs(30 * 60 * 1000);
    const m1BeforeRetake = (await (
      await mockBriefingGet(
        new Request(`${APP_ORIGIN}/api/mocks/mock-exam-1`, { headers: { Cookie: cookieHeader(token) } }),
        { params: Promise.resolve({ formId: 'mock-exam-1' }) }
      )
    ).json()) as MockExamBriefingDTO;
    expect(m1BeforeRetake.nextAttemptKind).toBe('practice');
    expect(m1BeforeRetake.showReadinessWarning).toBe(false);
    expect(m1BeforeRetake.firstAttemptScore?.overallCorrect).toBe(50);

    const mock1Practice = await completeAssessmentWithRule(token, 'mock-exam-1', () => true);
    expect(mock1Practice.results.correctCount).toBe(60);
    expect(mock1Practice.results.mockMeta?.attemptKind).toBe('practice');
    expect(mock1Practice.results.mockMeta?.isPractice).toBe(true);
    expect(mock1Practice.results.mockMeta?.reviewSuggestionsRaised).toEqual([]);
    expect(mock1Practice.results.mockMeta?.reviewSuggestionsCleared).toEqual([]);

    // Verify first-attempt score is preserved unchanged & practiceCount === 1
    const mocksIdx = (await (
      await mocksIndexGet(
        new Request(`${APP_ORIGIN}/api/mocks`, { headers: { Cookie: cookieHeader(token) } })
      )
    ).json()) as MockExamIndexDTO;
    const m1Summary = mocksIdx.mocks.find((m) => m.formId === 'mock-exam-1')!;
    expect(m1Summary.firstAttempt?.overallCorrect).toBe(50);
    expect(m1Summary.practiceCount).toBe(1);
    expect(m1Summary.latestPracticeAttempt?.overallCorrect).toBe(60);

    // Verify Completing a Lesson NEVER clears review flags
    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      status: 'completed',
      updatedAtIso: clock.now().toISOString(),
    });

    const flagsAfterPracticeAndLesson = await dbQuery<{ task_statement_id: string; status: string }>(
      `SELECT task_statement_id, status FROM review_flags WHERE learner_id = $1 ORDER BY task_statement_id`,
      [learner.id]
    );
    expect(flagsAfterPracticeAndLesson.rows).toEqual([
      { task_statement_id: '1.1', status: 'open' },
      { task_statement_id: '3.1', status: 'open' },
    ]);

    // 4. Counting Topic Test (next day per #148) at >= 80% on TS 1.1 DOES clear TS 1.1 (leaving 3.1 open)!
    clock.advanceMs(24 * 60 * 60 * 1000);
    const ttClear = await completeAssessmentWithRule(token, 'tt-1-1-end', () => true);
    const flagsAfterTopicTest = await dbQuery<{
      task_statement_id: string;
      status: string;
      cleared_by_attempt_id: string | null;
    }>(
      `SELECT task_statement_id, status, cleared_by_attempt_id
         FROM review_flags
        WHERE learner_id = $1
        ORDER BY task_statement_id`,
      [learner.id]
    );
    expect(flagsAfterTopicTest.rows).toEqual([
      { task_statement_id: '1.1', status: 'cleared', cleared_by_attempt_id: ttClear.attemptId },
      { task_statement_id: '3.1', status: 'open', cleared_by_attempt_id: null },
    ]);

    // 5. First attempt on a DIFFERENT Mock Exam form (mock-exam-2) scoring >= 80% on TS 3.1 DOES clear TS 3.1!
    //    Also test raising TS 5.1 (< 80%) on mock-exam-2 and verify recency ordering!
    clock.advanceMs(20 * 60 * 1000);
    const mock2First = await completeAssessmentWithRule(token, 'mock-exam-2', (_item, key) => {
      if (key.primaryTaskStatementId === '5.1') return false; // 0/5 -> raises 5.1
      return true; // 3.1 gets 6/6 = 100% on DIFFERENT form mock-exam-2 -> CLEARS 3.1!
    });
    expect(mock2First.results.mockMeta?.attemptKind).toBe('first_attempt');
    expect(mock2First.results.mockMeta?.reviewSuggestionsCleared.map((c) => c.taskStatementId)).toEqual([
      '3.1',
    ]);
    expect(mock2First.results.mockMeta?.reviewSuggestionsRaised.map((r) => r.taskStatementId)).toEqual([
      '5.1',
    ]);

    const flagsAfterMock2 = await dbQuery<{
      task_statement_id: string;
      status: string;
      cleared_by_attempt_id: string | null;
    }>(
      `SELECT task_statement_id, status, cleared_by_attempt_id
         FROM review_flags
        WHERE learner_id = $1
        ORDER BY task_statement_id`,
      [learner.id]
    );
    expect(flagsAfterMock2.rows).toEqual([
      { task_statement_id: '1.1', status: 'cleared', cleared_by_attempt_id: ttClear.attemptId },
      { task_statement_id: '3.1', status: 'cleared', cleared_by_attempt_id: mock2First.attemptId },
      { task_statement_id: '5.1', status: 'open', cleared_by_attempt_id: null },
    ]);
  });

  it('implements the complete 7-level Course Home priority cascade (0..6) and Topic Detail Debrief link continuity', async () => {
    const clock = createFixedClock('2026-12-23T09:00:00.000Z');
    setServerClock(clock);

    const learner = await upsertLearnerByWorkOsUserId('wos_t35_cascade', 't35-cascade@example.com');
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
      ttlMs: 72 * 60 * 60 * 1000,
    });

    const fetchHome = async (): Promise<CourseHomeDTO> => {
      const res = await courseHomeGet(
        new Request(`${APP_ORIGIN}/api/course/home`, { headers: { Cookie: cookieHeader(token) } })
      );
      expect(res.status).toBe(200);
      return (await res.json()) as CourseHomeDTO;
    };

    // Level 4 (brand-new learner): Lesson 1.1
    const homeNew = await fetchHome();
    expect(homeNew.primaryAction.kind).toBe('start_lesson');
    expect(homeNew.primaryAction.ctaHref).toBe('/lessons/topic-1-1-lesson-1');

    // Level 4 (due Topic Test): complete Lesson 1.1 -> due Topic Test tt-1-1-end before Topic 2.1
    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      status: 'completed',
      updatedAtIso: clock.now().toISOString(),
    });
    const homeDueTest = await fetchHome();
    expect(homeDueTest.primaryAction.kind).toBe('take_topic_test');
    expect(homeDueTest.primaryAction.ctaHref).toBe('/topics/topic-1-1/tests/tt-1-1-end');

    // Take tt-1-1-end -> next incomplete Topic Lesson 2.1
    await completeAssessmentWithRule(token, 'tt-1-1-end', () => true);
    const homeNext = await fetchHome();
    expect(homeNext.primaryAction.kind).toBe('next_lesson');
    expect(homeNext.primaryAction.ctaHref).toBe('/lessons/topic-2-1-lesson-1');

    // Master all 5 Exam Domains!
    await masterAllFiveDomains(token);

    // Level 5: All 5 Domains Mastered + 0 open flags -> Next untouched Mock Exam 1!
    const homeMock1 = await fetchHome();
    expect(homeMock1.primaryAction.kind).toBe('take_mock_exam');
    expect(homeMock1.primaryAction.ctaHref).toBe('/mocks/mock-exam-1');

    // Level 0: Start Mock Exam 1 -> active attempt with remainingSeconds wins over everything!
    const activeMock1 = await startAttempt(token, 'mock-exam-1');
    const homeActive = await fetchHome();
    expect(homeActive.primaryAction.kind).toBe('resume_attempt');
    expect(homeActive.primaryAction.ctaHref).toBe(`/attempts/${activeMock1.attemptId}`);
    expect(homeActive.activeAttempt?.remainingSeconds).toBe(7200);

    // Answer Mock Exam 1 (miss TS 2.1 so review flag raises, keep others 100%) and submit
    for (const item of activeMock1.items) {
      const key = answerKeys.get(item.itemId)!;
      const opt =
        key.primaryTaskStatementId === '2.1'
          ? item.options.find((o) => o.optionId !== key.correctOptionId)!
          : item.options.find((o) => o.optionId === key.correctOptionId)!;
      await saveAnswer(token, activeMock1.attemptId, item.itemPosition, opt.optionId, false, 1);
    }
    await submitAttemptViaHttp(token, activeMock1.attemptId);

    // Level 3: Open review suggestion (TS 2.1) beats Priority 5 (Mock Exam 2)!
    const homeFlag = await fetchHome();
    expect(homeFlag.primaryAction.kind).toBe('review_suggestion');
    expect(homeFlag.primaryAction.taskStatementId).toBe('2.1');
    expect(homeFlag.primaryAction.ctaHref).toBe('/topics/topic-2-1');

    // Level 2: Needs Review Topic (tt-4-1-end at 1/6 = 16.7% on next day so retake counts per #148) beats Level 3 (open review flag)!
    clock.advanceMs(24 * 60 * 60 * 1000);
    const tt41Fail = await completeAssessmentWithRule(token, 'tt-4-1-end', (item) => item.itemPosition === 0);
    const homeNeedsReview = await fetchHome();
    expect(homeNeedsReview.primaryAction.kind).toBe('review_topic');
    expect(homeNeedsReview.primaryAction.topicId).toBe('topic-4-1');

    // Level 1: In-progress Lesson beats Level 2 (Needs Review Topic)!
    clock.advanceMs(5 * 60 * 1000);
    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learner.id,
      lessonId: 'topic-3-1-lesson-1',
      status: 'in_progress',
      updatedAtIso: clock.now().toISOString(),
    });
    const homeInProgress = await fetchHome();
    expect(homeInProgress.primaryAction.kind).toBe('continue_lesson');
    expect(homeInProgress.primaryAction.lessonId).toBe('topic-3-1-lesson-1');

    // Topic Detail Debrief link continuity check (for #34): insert a debrief tutor_sessions row for tt41Fail!
    await dbQuery(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, lesson_id, attempt_id,
         pinned_content_release_id, pinned_corpus_namespace
       ) VALUES ($1, $2, 'debrief', NULL, $3, $4, $5)`,
      ['sess_debrief_t35_check', learner.id, tt41Fail.attemptId, RELEASE_ID, NAMESPACE]
    );
    const topic41Detail = (await (
      await topicDetailGet(
        new Request(`${APP_ORIGIN}/api/course/topics/topic-4-1`, { headers: { Cookie: cookieHeader(token) } }),
        { params: Promise.resolve({ topicId: 'topic-4-1' }) }
      )
    ).json()) as TopicDetailDTO;
    const failedPastAttempt = topic41Detail.pastAttempts.find((a) => a.attemptId === tt41Fail.attemptId);
    expect(failedPastAttempt?.hasDebriefSession).toBe(true);
    expect(failedPastAttempt?.debriefUrl).toBe(`/attempts/${tt41Fail.attemptId}/debrief`);

    // Resolve in-progress Lesson, restore Topic 4.1 Mastery, clear TS 2.1 flag via Topic Test
    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learner.id,
      lessonId: 'topic-3-1-lesson-1',
      status: 'completed',
      updatedAtIso: clock.now().toISOString(),
    });
    // Next day so retakes of tt-4-1-end and tt-2-1-end count per #148.
    clock.advanceMs(24 * 60 * 60 * 1000);
    await completeAssessmentWithRule(token, 'tt-4-1-end', () => true);
    await completeAssessmentWithRule(token, 'tt-2-1-end', () => true);

    // Level 5 now recommends Mock Exam 2 (since Mock 1 has first_attempt)!
    const homeMock2 = await fetchHome();
    expect(homeMock2.primaryAction.kind).toBe('take_mock_exam');
    expect(homeMock2.primaryAction.ctaHref).toBe('/mocks/mock-exam-2');

    // Complete Mock Exams 2, 3, and 4 (with D5 slightly weaker at 8/9 = 88.9% vs 100% elsewhere -> still >= 80% so 0 open flags!)
    for (const mockFormId of ['mock-exam-2', 'mock-exam-3', 'mock-exam-4']) {
      clock.advanceMs(10 * 60 * 1000);
      let d5MissedOne = false;
      await completeAssessmentWithRule(token, mockFormId, (_item, key) => {
        // Miss exactly 1 item of TS 5.1 (4/5 = 80%, no flag raised!) so D5 is 8/9 = 88.9% weakest domain!
        if (key.primaryTaskStatementId === '5.1' && !d5MissedOne) {
          d5MissedOne = true;
          return false;
        }
        return true;
      });
    }

    // Level 6: All 4 Mock Exams completed + all 5 Domains Mastered + 0 open flags ->
    // D2 scored 38/44 (86.4%) across first Mock attempts (5/11 on Mock 1, 11/11 on Mocks 2..4)
    // vs D5 at 33/36 (91.7%) -> weakest Exam Domain is D2 (`topic-2-1`)!
    const homePolish = await fetchHome();
    expect(homePolish.primaryAction.kind).toBe('post_mocks_polish');
    expect(homePolish.primaryAction.label).toBe('Worth another look');
    expect(homePolish.primaryAction.topicId).toBe('topic-2-1');
    expect(homePolish.primaryAction.headline).toBe('Tool Design & MCP Server Interfaces');
    expect(homePolish.primaryAction.description).toBe('Your lowest score so far');
    expect(homePolish.primaryAction.ctaHref).toBe('/topics/topic-2-1');
    expect(homePolish.primaryAction.ctaLabel).toBe('Review topic');
    expect(homePolish.primaryAction.headline).not.toMatch(/\bD[1-5]\b/);
    expect(homePolish.primaryAction.secondaryActions).toEqual([]);
  });

  it('re-evaluates authoritative server time AFTER acquiring learners FOR UPDATE so queued save/abandon/submit across expires_at finalize as expired (mastery-grading-F1)', async () => {
    const clock = createFixedClock('2026-12-25T10:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    // Learner 1: saveAttemptResponse enters 100ms before expiry, lock releases 5s after expiry
    const learner1 = await upsertLearnerByWorkOsUserId('wos_f1_save_race', 'f1-save@example.com');
    const token1 = mintTestSessionToken({
      workosUserId: learner1.workosUserId,
      email: learner1.email,
      ttlMs: 12 * 60 * 60 * 1000,
    });
    const att1 = await startAttempt(token1, 'mock-exam-1');
    const opt1 = att1.items[0].options[0].optionId;

    clock.set('2026-12-25T11:59:59.900Z');
    const locker1 = await pool.connect();
    let saveRes: Response;
    try {
      await locker1.query('BEGIN');
      await locker1.query(`SELECT id FROM learners WHERE id = $1 FOR UPDATE`, [learner1.id]);

      const savePromise = responsePut(
        new Request(`${APP_ORIGIN}/api/attempts/${att1.attemptId}/responses/0`, {
          method: 'PUT',
          headers: {
            Cookie: cookieHeader(token1),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ selectedOptionId: opt1, flagged: true, sequenceRev: 1 }),
        }),
        { params: Promise.resolve({ attemptId: att1.attemptId, itemPosition: '0' }) }
      );

      // Allow savePromise to reach learners FOR UPDATE wait, then advance clock past expires_at
      await new Promise((r) => setTimeout(r, 80));
      clock.set('2026-12-25T12:00:05.000Z');
      await locker1.query('COMMIT');
      saveRes = await savePromise;
    } finally {
      await locker1.query('ROLLBACK').catch(() => {});
      locker1.release();
    }

    expect(saveRes.status).toBe(409);
    const saveJson = (await saveRes.json()) as { error: string };
    expect(saveJson.error).toBe('attempt_expired');

    const att1Row = await dbQuery<{ status: string }>(
      `SELECT status FROM attempts WHERE id = $1`,
      [att1.attemptId]
    );
    expect(att1Row.rows[0].status).toBe('expired');

    // Learner 2: abandonAttempt enters 100ms before expiry, lock releases 5s after expiry
    clock.set('2026-12-25T10:00:00.000Z');
    const learner2 = await upsertLearnerByWorkOsUserId('wos_f1_abandon_race', 'f1-abandon@example.com');
    const token2 = mintTestSessionToken({
      workosUserId: learner2.workosUserId,
      email: learner2.email,
      ttlMs: 12 * 60 * 60 * 1000,
    });
    const att2 = await startAttempt(token2, 'mock-exam-1');

    clock.set('2026-12-25T11:59:59.900Z');
    const locker2 = await pool.connect();
    let abandonRes: Response;
    try {
      await locker2.query('BEGIN');
      await locker2.query(`SELECT id FROM learners WHERE id = $1 FOR UPDATE`, [learner2.id]);

      const abandonPromise = attemptAbandonPost(
        new Request(`${APP_ORIGIN}/api/attempts/${att2.attemptId}/abandon`, {
          method: 'POST',
          headers: {
            Cookie: cookieHeader(token2),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ confirmed: true }),
        }),
        { params: Promise.resolve({ attemptId: att2.attemptId }) }
      );

      await new Promise((r) => setTimeout(r, 80));
      clock.set('2026-12-25T12:00:05.000Z');
      await locker2.query('COMMIT');
      abandonRes = await abandonPromise;
    } finally {
      await locker2.query('ROLLBACK').catch(() => {});
      locker2.release();
    }

    expect(abandonRes.status).toBe(409);
    const att2Row = await dbQuery<{ status: string }>(
      `SELECT status FROM attempts WHERE id = $1`,
      [att2.attemptId]
    );
    expect(att2Row.rows[0].status).toBe('expired');

    // Learner 3: submitAttempt enters 100ms before expiry, lock releases 5s after expiry -> expired
    clock.set('2026-12-25T10:00:00.000Z');
    const learner3 = await upsertLearnerByWorkOsUserId('wos_f1_submit_race', 'f1-submit@example.com');
    const token3 = mintTestSessionToken({
      workosUserId: learner3.workosUserId,
      email: learner3.email,
      ttlMs: 12 * 60 * 60 * 1000,
    });
    const att3 = await startAttempt(token3, 'mock-exam-1');

    clock.set('2026-12-25T11:59:59.900Z');
    const locker3 = await pool.connect();
    let submitRes: Response;
    try {
      await locker3.query('BEGIN');
      await locker3.query(`SELECT id FROM learners WHERE id = $1 FOR UPDATE`, [learner3.id]);

      const submitPromise = attemptSubmitPost(
        new Request(`${APP_ORIGIN}/api/attempts/${att3.attemptId}/submit`, {
          method: 'POST',
          headers: {
            Cookie: cookieHeader(token3),
            Origin: APP_ORIGIN,
          },
        }),
        { params: Promise.resolve({ attemptId: att3.attemptId }) }
      );

      await new Promise((r) => setTimeout(r, 80));
      clock.set('2026-12-25T12:00:05.000Z');
      await locker3.query('COMMIT');
      submitRes = await submitPromise;
    } finally {
      await locker3.query('ROLLBACK').catch(() => {});
      locker3.release();
    }

    expect(submitRes.status).toBe(200);
    const submitJson = (await submitRes.json()) as { status: string };
    expect(submitJson.status).toBe('expired');
  });
});
