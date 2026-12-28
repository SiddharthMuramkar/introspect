import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { assertNoSecretFields } from '@/lib/content/projections';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import { computeLearnerMastery } from '@/lib/mastery';
import { gradeAttemptInTx } from '@/lib/assessments/grading';
import { isApprovedCitationUrl } from '@/lib/pinecone/corpus-manifest';
import type { ActiveAttemptDetailDTO, AttemptResultsDTO } from '@/lib/assessments/types';
import type { TopicDetailDTO } from '@/lib/course/home-service';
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
import { GET as topicDetailGet } from '@/app/api/course/topics/[topicId]/route';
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

    expect(results.title).toBe('Topic test: Workflow Enforcement, SDK Hooks & Handoffs');
    expect(results.title).not.toContain('Topic 1.3 Test:');
    expect(results.deterministicCostLabel).toBe('Instant score');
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
      bandLabel: 'Almost there',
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
    // (Use a next-day clock after abandoning so this retake counts per #148 same-day practice rule.)
    setServerClock(createFixedClock('2026-12-24T12:00:00.000Z'));
    const tokenADay2 = mintTestSessionToken({
      workosUserId: learnerA.workosUserId,
      email: learnerA.email,
    });
    const tokenBDay2 = mintTestSessionToken({
      workosUserId: learnerB.workosUserId,
      email: learnerB.email,
    });
    const perfectAttempt = await startAttempt(tokenADay2, 'tt-1-3-end');
    const correctByItem = await loadCorrectOptionByItemId(RELEASE_ID);
    for (const item of perfectAttempt.items) {
      await saveAnswer(
        tokenADay2,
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
        headers: { Cookie: cookieHeader(tokenADay2), Origin: APP_ORIGIN },
      }),
      { params: Promise.resolve({ attemptId: perfectAttempt.attemptId }) }
    );
    expect(submitPerfect.status).toBe(200);

    const perfectRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${perfectAttempt.attemptId}/results`, {
        headers: { Cookie: cookieHeader(tokenADay2) },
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
        headers: { Cookie: cookieHeader(tokenBDay2) },
      }),
      { params: Promise.resolve({ attemptId: perfectAttempt.attemptId }) }
    );
    expect(crossLearnerRes.status).toBe(404);
    const crossBody = await crossLearnerRes.json();
    assertNoSecretFields(crossBody, 'GET /results (other learner)');
  });

  it('backfills legacy pre-0007 submitted attempts safely on concurrent Results reads, idempotent submit, computeLearnerMastery, and Topic Detail history', async () => {
    const pool = await getDbPool();
    const correctByItem = await loadCorrectOptionByItemId(RELEASE_ID);

    // Helper: insert a raw pre-0007 submitted attempt directly in Postgres with ZERO attempt_outcomes rows
    const insertPre0007SubmittedAttempt = async (opts: {
      attemptId: string;
      learnerId: string;
      startedAtIso: string;
      submittedAtIso: string | null;
      updatedAtIso: string;
      correctTarget: number;
      leaveRestBlank?: boolean;
    }) => {
      await dbQuery(
        `INSERT INTO attempts (
           id, learner_id, form_id, form_kind, topic_id,
           pinned_content_release_id, pinned_corpus_namespace,
           status, started_at, submitted_at, updated_at
         )
         VALUES ($1, $2, 'tt-1-3-end', 'topic_test', 'topic-1-3', $3, $4, 'submitted', $5, $6, $7)`,
        [
          opts.attemptId,
          opts.learnerId,
          RELEASE_ID,
          NAMESPACE,
          opts.startedAtIso,
          opts.submittedAtIso,
          opts.updatedAtIso,
        ]
      );

      const itemsRes = await dbQuery<{
        item_id: string;
        content_version: number;
        slot_id: string;
      }>(
        `SELECT i.item_id, i.content_version, i.slot_id
           FROM form_items fi
           JOIN items i
             ON i.content_release_id = fi.content_release_id
            AND i.item_id = fi.item_id
          WHERE fi.content_release_id = $1
            AND fi.form_id = 'tt-1-3-end'
          ORDER BY fi.display_order ASC`,
        [RELEASE_ID]
      );
      expect(itemsRes.rows).toHaveLength(6);

      const letters = ['A', 'B', 'C', 'D'] as const;
      for (let pos = 0; pos < itemsRes.rows.length; pos += 1) {
        const item = itemsRes.rows[pos];
        await dbQuery(
          `INSERT INTO attempt_items (attempt_id, item_position, item_id, item_revision_id, slot_id, scenario_id)
           VALUES ($1, $2, $3, $4, $5, NULL)`,
          [
            opts.attemptId,
            pos,
            item.item_id,
            `${RELEASE_ID}:${item.item_id}:v${item.content_version}`,
            item.slot_id,
          ]
        );

        const itemOptsRes = await dbQuery<{ option_id: string }>(
          `SELECT option_id
             FROM item_options
            WHERE content_release_id = $1
              AND item_id = $2
            ORDER BY display_order ASC`,
          [RELEASE_ID, item.item_id]
        );
        for (let oIdx = 0; oIdx < itemOptsRes.rows.length; oIdx += 1) {
          await dbQuery(
            `INSERT INTO attempt_options (attempt_id, item_position, display_letter, option_id, display_order)
             VALUES ($1, $2, $3, $4, $5)`,
            [opts.attemptId, pos, letters[oIdx], itemOptsRes.rows[oIdx].option_id, oIdx]
          );
        }

        const correctOpt = correctByItem.get(item.item_id)!;
        const wrongOpt = itemOptsRes.rows.find((o) => o.option_id !== correctOpt)!.option_id;

        if (pos < opts.correctTarget) {
          await dbQuery(
            `INSERT INTO responses (attempt_id, item_position, selected_option_id, flagged, sequence_rev, updated_at)
             VALUES ($1, $2, $3, false, 1, $4)`,
            [opts.attemptId, pos, correctOpt, opts.updatedAtIso]
          );
        } else if (!opts.leaveRestBlank) {
          await dbQuery(
            `INSERT INTO responses (attempt_id, item_position, selected_option_id, flagged, sequence_rev, updated_at)
             VALUES ($1, $2, $3, true, 1, $4)`,
            [opts.attemptId, pos, wrongOpt, opts.updatedAtIso]
          );
        }
      }

      // Confirm ZERO attempt_outcomes rows exist prior to upgrade backfill
      const checkRes = await dbQuery<{ count: string }>(
        `SELECT count(*)::text AS count FROM attempt_outcomes WHERE attempt_id = $1`,
        [opts.attemptId]
      );
      expect(Number(checkRes.rows[0].count)).toBe(0);
    };

    // Case A: Concurrent GET /api/attempts/[id]/results + idempotent POST /submit on a pre-0007 attempt
    const learnerA = await upsertLearnerByWorkOsUserId('wos_t33_legacy_a', 'legacy-a@example.com');
    const tokenA = mintTestSessionToken({ workosUserId: learnerA.workosUserId, email: learnerA.email });
    const legacyIdA = 'att_pre0007_concurrent_a';

    await insertPre0007SubmittedAttempt({
      attemptId: legacyIdA,
      learnerId: learnerA.id,
      startedAtIso: '2026-12-23T08:00:00.000Z',
      submittedAtIso: '2026-12-23T08:04:10.000Z', // 250s elapsed
      updatedAtIso: '2026-12-23T08:04:10.000Z',
      correctTarget: 5,
      leaveRestBlank: true, // 5 correct, 1 blank -> 83.33%
    });

    const concurrentResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        attemptResultsGet(
          new Request(`${APP_ORIGIN}/api/attempts/${legacyIdA}/results`, {
            headers: { Cookie: cookieHeader(tokenA) },
          }),
          { params: Promise.resolve({ attemptId: legacyIdA }) }
        )
      )
    );
    for (const res of concurrentResponses) {
      expect(res.status).toBe(200);
    }
    const payloadsA = (await Promise.all(
      concurrentResponses.map((r) => r.json())
    )) as AttemptResultsDTO[];
    for (const dto of payloadsA) {
      expect(dto.correctCount).toBe(5);
      expect(dto.totalItems).toBe(6);
      expect(dto.unansweredCount).toBe(1);
      expect(dto.accuracyPct).toBe(83.33);
      expect(dto.elapsedSeconds).toBe(250);
      expect(dto.defaultFilter).toBe('missed');
      expect(dto.masteryDelta.topic?.after.band).toBe('mastered');
      expect(dto.items).toHaveLength(6);
      for (const item of dto.items) {
        expect(item.options).toHaveLength(4);
        for (const opt of item.options) {
          expect(opt.rationale.length).toBeGreaterThan(10);
        }
        expect(item.sourceRefs.length).toBeGreaterThanOrEqual(1);
        for (const ref of item.sourceRefs) {
          expect(isAllowedOfficialUrl(ref.url)).toBe(true);
        }
      }
    }

    // Exactly ONE outcome row & SIX item rows written atomically
    const outcomeCountA = await dbQuery<{ outcomes: string; items: string }>(
      `SELECT
         (SELECT count(*)::text FROM attempt_outcomes WHERE attempt_id = $1) AS outcomes,
         (SELECT count(*)::text FROM attempt_outcome_items WHERE attempt_id = $1) AS items`,
      [legacyIdA]
    );
    expect(Number(outcomeCountA.rows[0].outcomes)).toBe(1);
    expect(Number(outcomeCountA.rows[0].items)).toBe(6);

    // Idempotent POST /submit still succeeds cleanly and returns the Results URL
    const replaySubmitA = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${legacyIdA}/submit`, {
        method: 'POST',
        headers: { Cookie: cookieHeader(tokenA), Origin: APP_ORIGIN },
      }),
      { params: Promise.resolve({ attemptId: legacyIdA }) }
    );
    expect(replaySubmitA.status).toBe(200);
    expect(await replaySubmitA.json()).toMatchObject({
      ok: true,
      attemptId: legacyIdA,
      status: 'submitted',
      resultsUrl: `/attempts/${legacyIdA}/results`,
    });

    // Case B: Direct computeLearnerMastery + Topic Detail BEFORE calling /results or /submit
    // (including NULL submitted_at falling back deterministically to updated_at!)
    const learnerB = await upsertLearnerByWorkOsUserId('wos_t33_legacy_b', 'legacy-b@example.com');
    const tokenB = mintTestSessionToken({ workosUserId: learnerB.workosUserId, email: learnerB.email });
    const legacyIdB = 'att_pre0007_mastery_b';

    await insertPre0007SubmittedAttempt({
      attemptId: legacyIdB,
      learnerId: learnerB.id,
      startedAtIso: '2026-12-23T09:00:00.000Z',
      submittedAtIso: null,
      updatedAtIso: '2026-12-23T09:02:00.000Z', // 120s elapsed via COALESCE(submitted_at, updated_at, started_at)
      correctTarget: 5,
      leaveRestBlank: false,
    });

    const masteryB = await computeLearnerMastery(pool, learnerB.id);
    expect(masteryB.topicsById['topic-1-3']).toMatchObject({
      band: 'mastered',
      accuracyPct: 83.33,
      coveredSlots: 6,
      requiredSlots: 6,
      correctSlots: 5,
    });
    expect(masteryB.domainsById['d1']).toMatchObject({
      band: 'mastered',
      accuracyPct: 83.33,
    });

    // Topic Detail also shows the backfilled pre-0007 attempt immediately!
    const topicResB = await topicDetailGet(
      new Request(`${APP_ORIGIN}/api/course/topics/topic-1-3`, {
        headers: { Cookie: cookieHeader(tokenB) },
      }),
      { params: Promise.resolve({ topicId: 'topic-1-3' }) }
    );
    expect(topicResB.status).toBe(200);
    const topicB = (await topicResB.json()) as TopicDetailDTO;
    expect(topicB.mastery.band).toBe('mastered');
    expect(topicB.pastAttempts).toHaveLength(1);
    expect(topicB.pastAttempts[0]).toMatchObject({
      attemptId: legacyIdB,
      correctCount: 5,
      totalItems: 6,
      accuracyPct: 83.33,
      elapsedSeconds: 120,
      resultsUrl: `/attempts/${legacyIdB}/results`,
    });

    // Case C: Direct idempotent POST /submit on a pre-0007 attempt materializes outcome immediately
    const learnerC = await upsertLearnerByWorkOsUserId('wos_t33_legacy_c', 'legacy-c@example.com');
    const tokenC = mintTestSessionToken({ workosUserId: learnerC.workosUserId, email: learnerC.email });
    const legacyIdC = 'att_pre0007_submit_c';

    await insertPre0007SubmittedAttempt({
      attemptId: legacyIdC,
      learnerId: learnerC.id,
      startedAtIso: '2026-12-23T09:30:00.000Z',
      submittedAtIso: '2026-12-23T09:31:30.000Z',
      updatedAtIso: '2026-12-23T09:31:30.000Z',
      correctTarget: 6,
    });

    const submitC = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${legacyIdC}/submit`, {
        method: 'POST',
        headers: { Cookie: cookieHeader(tokenC), Origin: APP_ORIGIN },
      }),
      { params: Promise.resolve({ attemptId: legacyIdC }) }
    );
    expect(submitC.status).toBe(200);
    expect(await submitC.json()).toMatchObject({
      ok: true,
      attemptId: legacyIdC,
      status: 'submitted',
      resultsUrl: `/attempts/${legacyIdC}/results`,
    });

    const outcomeC = await dbQuery<{ correct_count: number; elapsed_seconds: number }>(
      `SELECT correct_count, elapsed_seconds FROM attempt_outcomes WHERE attempt_id = $1`,
      [legacyIdC]
    );
    expect(outcomeC.rows).toEqual([{ correct_count: 6, elapsed_seconds: 90 }]);
  });

  it('returns generic 500 on grading integrity failure with zero correct_option_id or secret leakage and rolls back submit cleanly', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_t33_err_500', 'err500@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });

    const attempt = await startAttempt(token, 'tt-1-3-end');
    const correctByItem = await loadCorrectOptionByItemId(RELEASE_ID);
    const item0 = attempt.items[0];
    const secretCorrectOptId = correctByItem.get(item0.itemId)!;

    // Deliberately delete the correct option row from attempt_options to trigger OPTION_KEY_MISMATCH
    await dbQuery(
      `DELETE FROM attempt_options
        WHERE attempt_id = $1
          AND item_position = 0
          AND option_id = $2`,
      [attempt.attemptId, secretCorrectOptId]
    );

    const submitRes = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${attempt.attemptId}/submit`, {
        method: 'POST',
        headers: { Cookie: cookieHeader(token), Origin: APP_ORIGIN },
      }),
      { params: Promise.resolve({ attemptId: attempt.attemptId }) }
    );
    expect(submitRes.status).toBe(500);

    const body = (await submitRes.json()) as Record<string, unknown>;
    expect(body).toEqual({ error: 'Unable to complete assessment submission.' });
    assertNoSecretFields(body, 'POST /submit (500 integrity error)');
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(secretCorrectOptId);
    expect(serialized).not.toContain('correct_option_id');
    expect(serialized).not.toContain('opt_');

    // Verify atomic transaction rolled back completely
    const statusRes = await dbQuery<{ status: string }>(
      `SELECT status FROM attempts WHERE id = $1`,
      [attempt.attemptId]
    );
    expect(statusRes.rows[0].status).toBe('in_progress');
    const outcomeRes = await dbQuery<{ count: string }>(
      `SELECT count(*)::text AS count FROM attempt_outcomes WHERE attempt_id = $1`,
      [attempt.attemptId]
    );
    expect(Number(outcomeRes.rows[0].count)).toBe(0);

    // Clean up attempt so learner is tidy
    await attemptAbandonPost(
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
  });

  it('pins ONE active content_release_id for both pre-submit and post-submit Mastery inside gradeAttemptInTx even under concurrent active_release cutover', async () => {
    const pool = await getDbPool();
    const cutoverReleaseId = 'rel-t33-cutover-v2';
    const cutoverNamespace = 'ns-t33-cutover-v2';
    const cutoverTitle = 'CUTOVER_V2_TOPIC_TITLE_MUST_NOT_MIX';

    // Publish a second release that renames topic-1-3 and drops carry-forward on slot 1 via objective_changed
    const manifestHash = crypto.createHash('sha256').update(cutoverReleaseId).digest('hex');
    await dbQuery(
      `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, created_by)
       VALUES ($1, $2, 'v2-cutover', 'published', '{}'::jsonb, 't33-pin-test')`,
      [cutoverReleaseId, manifestHash]
    );
    await dbQuery(
      `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
       VALUES ($1, $2, '2026-12-23')`,
      [cutoverReleaseId, cutoverNamespace]
    );
    await dbQuery(
      `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version, summary, out_of_scope_rules_json, metadata_json)
       SELECT $2, course_id, title, exam_code, exam_guide_version, summary, out_of_scope_rules_json, metadata_json
         FROM courses WHERE content_release_id = $1`,
      [RELEASE_ID, cutoverReleaseId]
    );
    await dbQuery(
      `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
       SELECT $2, domain_id, course_id, title, weight_percent, display_order
         FROM exam_domains WHERE content_release_id = $1`,
      [RELEASE_ID, cutoverReleaseId]
    );
    await dbQuery(
      `INSERT INTO task_statements (content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, is_v1_2_addition, display_order)
       SELECT $2, task_statement_id, domain_id, title, description, exam_guide_version, is_v1_2_addition, display_order
         FROM task_statements WHERE content_release_id = $1`,
      [RELEASE_ID, cutoverReleaseId]
    );
    await dbQuery(
      `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
       SELECT $2, topic_id, domain_id, $3, summary, display_order
         FROM topics WHERE content_release_id = $1`,
      [RELEASE_ID, cutoverReleaseId, cutoverTitle]
    );
    await dbQuery(
      `INSERT INTO assessment_forms (content_release_id, form_id, form_kind, stable_form_id, topic_id, title, slug, time_limit_seconds, display_order, form_role, description)
       SELECT $2, form_id, form_kind, stable_form_id, topic_id, title, slug, time_limit_seconds, display_order, form_role, description
         FROM assessment_forms WHERE content_release_id = $1`,
      [RELEASE_ID, cutoverReleaseId]
    );
    // Keep only 5 of 6 items active in cutoverReleaseId + replace item 1 with objective_changed so
    // any unpinned second active_release read would produce a totally different title & slot count!
    await dbQuery(
      `INSERT INTO items (
         content_release_id, item_id, content_version, content_sha256, item_kind, slot_id,
         supersedes_item_id, supersedes_reason, supersedes_confirmed_by, supersedes_confirmed_at,
         primary_task_statement_id, secondary_task_statement_ids, difficulty, stem_markdown, source_refs_json, status
       )
       SELECT $2,
              CASE WHEN slot_id = 'slot_tt_d1_t3_01' THEN 'item_tt_d1_t3_01_v2_cutover' ELSE item_id END,
              content_version, content_sha256, item_kind, slot_id,
              CASE WHEN slot_id = 'slot_tt_d1_t3_01' THEN item_id ELSE NULL END,
              CASE WHEN slot_id = 'slot_tt_d1_t3_01' THEN 'objective_changed' ELSE NULL END,
              NULL, NULL,
              primary_task_statement_id, secondary_task_statement_ids, difficulty, stem_markdown, source_refs_json, status
         FROM items
        WHERE content_release_id = $1
          AND item_kind = 'topic_test'`,
      [RELEASE_ID, cutoverReleaseId]
    );
    await dbQuery(
      `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
       SELECT $2, fi.form_id, fi.scenario_id,
              CASE WHEN i.slot_id = 'slot_tt_d1_t3_01' THEN 'item_tt_d1_t3_01_v2_cutover' ELSE fi.item_id END,
              fi.display_order
         FROM form_items fi
         JOIN items i ON i.content_release_id = fi.content_release_id AND i.item_id = fi.item_id
        WHERE fi.content_release_id = $1
          AND i.item_kind = 'topic_test'`,
      [RELEASE_ID, cutoverReleaseId]
    );

    const learner = await upsertLearnerByWorkOsUserId('wos_t33_pin_rel', 'pinrel@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });
    const attempt = await startAttempt(token, 'tt-1-3-end');
    const correctByItem = await loadCorrectOptionByItemId(RELEASE_ID);

    for (const item of attempt.items) {
      await saveAnswer(
        token,
        attempt.attemptId,
        item.itemPosition,
        correctByItem.get(item.itemId)!,
        false,
        1
      );
    }

    // Run gradeAttemptInTx inside a real Postgres transaction while simulating a concurrent
    // committed active_release cutover on a SEPARATE connection right after INSERT INTO attempt_outcomes!
    const client = await pool.connect();
    let cutoverTriggered = false;
    try {
      await client.query('BEGIN');
      await client.query(
        `UPDATE attempts SET status = 'submitted', submitted_at = now(), updated_at = now() WHERE id = $1`,
        [attempt.attemptId]
      );

      const proxyClient = new Proxy(client, {
        get(target, prop, receiver) {
          if (prop === 'query') {
            return async (...args: unknown[]) => {
              const sql = typeof args[0] === 'string' ? args[0] : '';
              const res = await (target.query as (...a: unknown[]) => Promise<unknown>)(...args);
              if (!cutoverTriggered && sql.includes('INSERT INTO attempt_outcomes')) {
                cutoverTriggered = true;
                // Commit an out-of-band release cutover on a SEPARATE pooled connection!
                await pool.query(
                  `UPDATE active_release
                      SET content_release_id = $1,
                          pinecone_namespace = $2,
                          activated_at = now()
                    WHERE singleton_id = 1`,
                  [cutoverReleaseId, cutoverNamespace]
                );
              }
              return res;
            };
          }
          const val = Reflect.get(target, prop, receiver);
          return typeof val === 'function' ? val.bind(target) : val;
        },
      }) as PoolClient;

      const graded = await gradeAttemptInTx(proxyClient, {
        attemptId: attempt.attemptId,
        learnerId: learner.id,
        formId: attempt.formId,
        formKind: attempt.formKind,
        topicId: attempt.topicId,
        pinnedContentReleaseId: RELEASE_ID,
        startedAt: new Date(attempt.startedAt),
        finalizedAt: new Date(),
        finalStatus: 'submitted',
      });

      await client.query('COMMIT');

      expect(cutoverTriggered).toBe(true);
      // Because active_release was pinned ONCE at tx start to RELEASE_ID:
      // - Title MUST match RELEASE_ID (NOT CUTOVER_V2_TOPIC_TITLE_MUST_NOT_MIX!)
      // - Post-submit Mastery MUST be Mastered (6/6 on RELEASE_ID), NOT Developing (5/6 on cutoverReleaseId)!
      expect(graded.masteryDelta.topic?.title).not.toBe(cutoverTitle);
      expect(graded.masteryDelta.topic?.before.band).toBe('not_started');
      expect(graded.masteryDelta.topic?.after).toMatchObject({
        band: 'mastered',
        accuracyPct: 100,
        coveredSlots: 6,
        requiredSlots: 6,
      });
    } finally {
      client.release();
      // Restore RELEASE_ID as active so any subsequent tests stay unaffected
      await pool.query(
        `UPDATE active_release
            SET content_release_id = $1,
                pinecone_namespace = $2,
                activated_at = now()
          WHERE singleton_id = 1`,
        [RELEASE_ID, NAMESPACE]
      );
    }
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
