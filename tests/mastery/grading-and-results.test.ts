import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { assertNoSecretFields } from '@/lib/content/projections';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import { isApprovedCitationUrl } from '@/lib/pinecone/corpus-manifest';
import type { ActiveAttemptDetailDTO, AttemptResultsDTO } from '@/lib/assessments/types';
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
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { POST as attemptAbandonPost } from '@/app/api/attempts/[attemptId]/abandon/route';
import { GET as attemptResultsGet } from '@/app/api/attempts/[attemptId]/results/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const RELEASE_ID = 'rel-t33-grading-v1';
const NAMESPACE = 'ns-t33-grading-v1';

const FIXTURE_CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/hooks#outputs#000',
    score: 0.95,
    chunkText: 'PreToolUse hooks return permissionDecision deny to block unsafe refunds.',
    headingPath: 'Claude Agent SDK Hooks > Outputs',
    sectionKey: 'agent-sdk/hooks#outputs',
    docSlug: 'agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.4', '1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    symbols: ['PreToolUse', 'permissionDecision'],
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
    docTitle: 'Claude Agent SDK — Hooks',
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
      id: 'chatcmpl_t33',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_t33',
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

async function startAttempt(token: string, formId = 'tt-1-3-end'): Promise<ActiveAttemptDetailDTO> {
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
  flagged: boolean,
  sequenceRev = 1
): Promise<void> {
  const res = await responsePut(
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
  expect(res.status).toBe(200);
}

async function loadCorrectOptionByItemId(releaseId: string): Promise<Map<string, string>> {
  const res = await dbQuery<{ item_id: string; correct_option_id: string }>(
    `SELECT item_id, correct_option_id FROM item_keys WHERE content_release_id = $1`,
    [releaseId]
  );
  return new Map(res.rows.map((r) => [r.item_id, r.correct_option_id]));
}

describe('Ticket #33 — Atomic $0 Grading, Immutable Outcomes, Tutor Unlock & Results API Guards', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t33_grading');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't33-grading-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't33-grading-test',
      databaseUrl: db.connectionString,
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

  it('atomically grades on submit (blanks incorrect), computes elapsed time via ServerClock, unlocks Tutor immediately, and returns immutable $0 Results with Mastery delta, <80% highlights, rationales, and verified official links', async () => {
    const clock = createFixedClock('2026-12-23T14:00:00.000Z');
    setServerClock(clock);
    setPineconeAdapter(createInMemoryPineconeAdapter(FIXTURE_CHUNKS, { namespace: NAMESPACE }));
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => makeSimpleSse('Tutor unlocked cleanly after submit [1].'),
    });

    const learner = await upsertLearnerByWorkOsUserId('wos_t33_grad_1', 'grad1@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });

    // Open a lesson session so we can prove Tutor locks during attempt & unlocks immediately on submit
    const sessRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(sessRes.status).toBe(200);
    const { sessionId } = (await sessRes.json()) as { sessionId: string };

    const attempt = await startAttempt(token, 'tt-1-3-end');
    const correctByItem = await loadCorrectOptionByItemId(RELEASE_ID);

    // While in_progress: Tutor is locked (403) AND /results is strictly blocked (409, zero keys!)
    const lockedTutor = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_locked_1',
          messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'Help?' }] }],
        }),
      })
    );
    expect(lockedTutor.status).toBe(403);

    const inProgressResults = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}/results`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId: attempt.attemptId }) }
    );
    expect(inProgressResults.status).toBe(409);
    const inProgressBody = await inProgressResults.json();
    assertNoSecretFields(inProgressBody, 'GET /results (in_progress)');

    // Answer:
    // - All 3 TS 1.5 items CORRECT (3/3 = 100% -> belowThreshold: false)
    // - 1 of 3 TS 1.4 items CORRECT, 1 WRONG (flagged), 1 BLANK -> TS 1.4 = 1/3 = 33.33% (belowThreshold: true)
    // Overall: 4/6 = 66.67% (Developing), 1 unanswered, 2 missed, 1 flagged
    const itemTsRes = await dbQuery<{ item_id: string; primary_task_statement_id: string }>(
      `SELECT item_id, primary_task_statement_id FROM items WHERE content_release_id = $1`,
      [RELEASE_ID]
    );
    const tsByItem = new Map(itemTsRes.rows.map((r) => [r.item_id, r.primary_task_statement_id]));

    let ts14Index = 0;
    for (const item of attempt.items) {
      const correctOptId = correctByItem.get(item.itemId)!;
      const wrongOptId = item.options.find((o) => o.optionId !== correctOptId)!.optionId;
      const ts = tsByItem.get(item.itemId);

      if (ts === '1.5') {
        await saveAnswer(token, attempt.attemptId, item.itemPosition, correctOptId, false, 1);
      } else {
        if (ts14Index === 0) {
          await saveAnswer(token, attempt.attemptId, item.itemPosition, correctOptId, false, 1);
        } else if (ts14Index === 1) {
          await saveAnswer(token, attempt.attemptId, item.itemPosition, wrongOptId, true, 1);
        } else {
          // Leave blank intentionally (no response saved or null pick)
        }
        ts14Index += 1;
      }
    }

    // Advance ServerClock by exactly 3m 25s (205 seconds) before submitting
    clock.advanceMs(205_000);

    const submitRes = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}/submit`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
        },
      }),
      { params: Promise.resolve({ attemptId: attempt.attemptId }) }
    );
    expect(submitRes.status).toBe(200);
    const submitBody = await submitRes.json();
    assertNoSecretFields(submitBody, 'POST /submit');

    // Submitting a second time is 100% idempotent (zero duplicate rows or mutation)
    clock.advanceMs(60_000);
    const submitRes2 = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}/submit`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
        },
      }),
      { params: Promise.resolve({ attemptId: attempt.attemptId }) }
    );
    expect(submitRes2.status).toBe(200);

    // Verify immutable DB rows in attempt_outcomes & attempt_outcome_items
    const outcomeRows = await dbQuery<{
      total_items: number;
      correct_count: number;
      unanswered_count: number;
      accuracy_pct: string;
      elapsed_seconds: number;
    }>(`SELECT total_items, correct_count, unanswered_count, accuracy_pct, elapsed_seconds FROM attempt_outcomes WHERE attempt_id = $1`, [
      attempt.attemptId,
    ]);
    expect(outcomeRows.rows).toHaveLength(1);
    expect(outcomeRows.rows[0]).toMatchObject({
      total_items: 6,
      correct_count: 4,
      unanswered_count: 1,
      elapsed_seconds: 205, // stayed 205s even after idempotent 2nd submit!
    });
    expect(Number(outcomeRows.rows[0].accuracy_pct)).toBe(66.67);

    // Tutor endpoint is IMMEDIATELY unlocked after submit!
    const unlockedTutor = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId,
          logicalTurnId: 'lt_unlocked_1',
          messages: [{ id: 'm2', role: 'user', parts: [{ type: 'text', text: 'Great!' }] }],
        }),
      })
    );
    expect(unlockedTutor.status).toBe(200);
    await unlockedTutor.text();

    // Fetch deterministic $0 Results
    const resultsRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}/results`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId: attempt.attemptId }) }
    );
    expect(resultsRes.status).toBe(200);
    const results = (await resultsRes.json()) as AttemptResultsDTO;

    expect(results.deterministicCostLabel).toBe('$0 deterministic');
    expect(results.totalItems).toBe(6);
    expect(results.correctCount).toBe(4);
    expect(results.missedCount).toBe(2);
    expect(results.unansweredCount).toBe(1);
    expect(results.answeredCount).toBe(5);
    expect(results.flaggedCount).toBe(1);
    expect(results.accuracyPct).toBe(66.67);
    expect(results.elapsedSeconds).toBe(205);
    // Score < 100% -> defaults to 'missed'
    expect(results.defaultFilter).toBe('missed');

    // Topic breakdown (< 80% highlighted)
    expect(results.topicBreakdown).toHaveLength(1);
    expect(results.topicBreakdown[0]).toMatchObject({
      topicId: 'topic-1-3',
      correct: 4,
      total: 6,
      accuracyPct: 66.67,
      belowThreshold: true,
    });

    // Task Statement breakdown: 1.4 is 1/3 (33.33% < 80% highlighted), 1.5 is 3/3 (100% not belowThreshold)
    const ts14 = results.taskStatementBreakdown.find((r) => r.taskStatementId === '1.4');
    const ts15 = results.taskStatementBreakdown.find((r) => r.taskStatementId === '1.5');
    expect(ts14).toMatchObject({
      taskStatementId: '1.4',
      correct: 1,
      total: 3,
      accuracyPct: 33.33,
      belowThreshold: true,
    });
    expect(ts15).toMatchObject({
      taskStatementId: '1.5',
      correct: 3,
      total: 3,
      accuracyPct: 100,
      belowThreshold: false,
    });

    // Mastery Delta: Not Started -> Developing (66.67%) for both Topic and Exam Domain
    expect(results.masteryDelta.appliesToMastery).toBe(true);
    expect(results.masteryDelta.topic?.before.band).toBe('not_started');
    expect(results.masteryDelta.topic?.after).toMatchObject({
      band: 'developing',
      bandLabel: 'Developing',
      accuracyPct: 66.67,
      coveredSlots: 6,
      requiredSlots: 6,
      correctSlots: 4,
    });
    expect(results.masteryDelta.examDomain?.before.band).toBe('not_started');
    expect(results.masteryDelta.examDomain?.after.band).toBe('developing');

    // Every item has all 4 options with non-empty pinned rationales, explanationSummary, and verified official URLs
    expect(results.items).toHaveLength(6);
    const blankItems = results.items.filter((i) => i.isUnanswered);
    expect(blankItems).toHaveLength(1);
    expect(blankItems[0].isCorrect).toBe(false);
    expect(blankItems[0].selectedOptionId).toBeNull();
    expect(blankItems[0].selectedDisplayLetter).toBeNull();

    for (const item of results.items) {
      expect(item.options).toHaveLength(4);
      expect(item.explanationSummary.length).toBeGreaterThan(10);
      expect(item.sourceRefs.length).toBeGreaterThanOrEqual(1);
      for (const opt of item.options) {
        expect(opt.rationale.length).toBeGreaterThan(10);
      }
      for (const ref of item.sourceRefs) {
        expect(isAllowedOfficialUrl(ref.url)).toBe(true);
        expect(isApprovedCitationUrl(ref.url)).toBe(true);
      }
    }

    // Verify Exam Guide PDF page anchors resolved cleanly to #page=7 and #page=25
    const allUrls = results.items.flatMap((i) => i.sourceRefs.map((r) => r.url));
    expect(allUrls.some((u) => u.endsWith('#page=7'))).toBe(true);
    expect(allUrls.some((u) => u.endsWith('#page=25'))).toBe(true);
  });

  it('rejects /api/attempts/[attemptId]/results for unauthenticated, abandoned, and other-learner requests, and defaults 100% score to All tab', async () => {
    const learnerA = await upsertLearnerByWorkOsUserId('wos_t33_guard_a', 'guard-a@example.com');
    const learnerB = await upsertLearnerByWorkOsUserId('wos_t33_guard_b', 'guard-b@example.com');
    const tokenA = mintTestSessionToken({ workosUserId: learnerA.workosUserId, email: learnerA.email });
    const tokenB = mintTestSessionToken({ workosUserId: learnerB.workosUserId, email: learnerB.email });

    // Unauthenticated -> 401
    const unauth = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/att_any/results`),
      { params: Promise.resolve({ attemptId: 'att_any' }) }
    );
    expect(unauth.status).toBe(401);

    // Abandoned attempt -> 403, zero keys/rationales, zero attempt_outcomes rows
    const abandonedAttempt = await startAttempt(tokenA, 'tt-1-3-end');
    const abandonRes = await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${abandonedAttempt.attemptId}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId: abandonedAttempt.attemptId }) }
    );
    expect(abandonRes.status).toBe(200);

    const abandonedResults = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${abandonedAttempt.attemptId}/results`, {
        headers: { Cookie: cookieHeader(tokenA) },
      }),
      { params: Promise.resolve({ attemptId: abandonedAttempt.attemptId }) }
    );
    expect(abandonedResults.status).toBe(403);
    const abandonedBody = await abandonedResults.json();
    assertNoSecretFields(abandonedBody, 'GET /results (abandoned)');
    expect(JSON.stringify(abandonedBody)).not.toContain('PreToolUse runs deterministically');

    const outcomeCount = await dbQuery<{ count: string }>(
      `SELECT count(*)::text AS count FROM attempt_outcomes WHERE attempt_id = $1`,
      [abandonedAttempt.attemptId]
    );
    expect(Number(outcomeCount.rows[0].count)).toBe(0);

    // 100% score -> defaultFilter === 'all' & cross-learner isolation returns 404
    const perfectAttempt = await startAttempt(tokenA, 'tt-1-3-end');
    const correctByItem = await loadCorrectOptionByItemId(RELEASE_ID);
    for (const item of perfectAttempt.items) {
      await saveAnswer(
        tokenA,
        perfectAttempt.attemptId,
        item.itemPosition,
        correctByItem.get(item.itemId)!,
        false,
        1
      );
    }
    const submitPerfect = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${perfectAttempt.attemptId}/submit`, {
        method: 'POST',
        headers: { Cookie: cookieHeader(tokenA), Origin: APP_ORIGIN },
      }),
      { params: Promise.resolve({ attemptId: perfectAttempt.attemptId }) }
    );
    expect(submitPerfect.status).toBe(200);

    const perfectRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${perfectAttempt.attemptId}/results`, {
        headers: { Cookie: cookieHeader(tokenA) },
      }),
      { params: Promise.resolve({ attemptId: perfectAttempt.attemptId }) }
    );
    expect(perfectRes.status).toBe(200);
    const perfect = (await perfectRes.json()) as AttemptResultsDTO;
    expect(perfect.accuracyPct).toBe(100);
    expect(perfect.correctCount).toBe(6);
    expect(perfect.missedCount).toBe(0);
    expect(perfect.defaultFilter).toBe('all');
    expect(perfect.masteryDelta.topic?.after.band).toBe('mastered');
    expect(perfect.masteryDelta.examDomain?.after.band).toBe('mastered');

    // Learner B MUST NOT read Learner A's Results
    const crossLearnerRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${perfectAttempt.attemptId}/results`, {
        headers: { Cookie: cookieHeader(tokenB) },
      }),
      { params: Promise.resolve({ attemptId: perfectAttempt.attemptId }) }
    );
    expect(crossLearnerRes.status).toBe(404);
    const crossBody = await crossLearnerRes.json();
    assertNoSecretFields(crossBody, 'GET /results (other learner)');
  });

  it('keeps src/components/results and src/lib/mastery 100% free of A2UI runtime imports and dangerouslySetInnerHTML', async () => {
    const dirs = [
      path.resolve(process.cwd(), 'src/components/results'),
      path.resolve(process.cwd(), 'src/lib/mastery'),
    ];
    for (const dir of dirs) {
      const entries = await fs.readdir(dir);
      for (const file of entries) {
        if (!/\.(ts|tsx)$/.test(file)) continue;
        const content = await fs.readFile(path.join(dir, file), 'utf8');
        expect(content).not.toMatch(/@a2ui\/|components\/a2ui|lib\/a2ui|dangerouslySetInnerHTML/);
      }
    }
  });
});
