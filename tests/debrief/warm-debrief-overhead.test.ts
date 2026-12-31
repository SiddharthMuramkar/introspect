import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { POST as attemptAbandonPost } from '@/app/api/attempts/[attemptId]/abandon/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { GET as debriefSessionGet } from '@/app/api/debrief/[sessionId]/route';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import type { ActiveAttemptDetailDTO } from '@/lib/assessments/types';
import { getActiveReleasePair } from '@/lib/content/projections';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { getTutorSessionForLearner } from '@/lib/db/tutor-sessions';
import {
  DEBRIEF_SUMMARY_SURFACE_ID,
  loadDebriefSessionById,
  startOrResumeDebriefSession,
} from '@/lib/debrief';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3214';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const RELEASE_V1 = 'rel-warm-debrief-v1';
const NAMESPACE_V1 = 'ns-warm-debrief-v1';

const OFFICIAL_CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/hooks#add-context-and-block-a-tool#000',
    score: 0.96,
    chunkText:
      'PreToolUse hooks return permissionDecision: "deny" inside hookSpecificOutput to deterministically block disallowed actions before execution.',
    headingPath: 'Claude Agent SDK Hooks > Add Context and Block a Tool',
    sectionKey: 'agent-sdk/hooks#add-context-and-block-a-tool',
    docSlug: 'agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    symbols: ['PreToolUse', 'permissionDecision'],
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#add-context-and-block-a-tool',
    docTitle: 'Claude Agent SDK — Hooks',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
];

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function sqlOf(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg && typeof arg === 'object' && 'text' in arg && typeof (arg as { text?: unknown }).text === 'string') {
    return (arg as { text: string }).text;
  }
  return '';
}

async function startAttempt(token: string, formId = 'tt-1-3-end'): Promise<{
  attemptId: string;
  firstOptionId: string;
}> {
  const res = await assessmentStartPost(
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
  expect([200, 201]).toContain(res.status);
  const { attemptId } = (await res.json()) as { attemptId: string };
  const detailRes = await attemptGet(
    new Request(`${APP_ORIGIN}/api/attempts/${attemptId}`, {
      headers: { Cookie: cookieHeader(token) },
    }),
    { params: Promise.resolve({ attemptId }) }
  );
  expect(detailRes.status).toBe(200);
  const detail = (await detailRes.json()) as ActiveAttemptDetailDTO;
  return {
    attemptId,
    firstOptionId: detail.items[0].options[0].optionId,
  };
}

describe('Warm Debrief overhead & getAttemptResultsForLearner parallel query guarantees (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let learnerAId: string;
  let learnerBId: string;
  let tokenA: string;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('warm_debrief');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: RELEASE_V1,
      namespace: NAMESPACE_V1,
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE_V1,
      namespace: NAMESPACE_V1,
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    const learnerA = await upsertLearnerByWorkOsUserId(
      'wos_warm_debrief_a',
      'warm-debrief-a@example.com'
    );
    const learnerB = await upsertLearnerByWorkOsUserId(
      'wos_warm_debrief_b',
      'warm-debrief-b@example.com'
    );
    learnerAId = learnerA.id;
    learnerBId = learnerB.id;

    tokenA = mintTestSessionToken({
      workosUserId: 'wos_warm_debrief_a',
      email: 'warm-debrief-a@example.com',
      sessionId: 'sess_warm_debrief_a',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAllTestAdapters();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  it('preserves 404/409/403 semantics identically in getAttemptResultsForLearner while parallelizing attempt + outcome + items queries', async () => {
    // Unknown attempt -> 404
    const missingRes = await getAttemptResultsForLearner(learnerAId, 'att_does_not_exist');
    expect(missingRes).toEqual({
      ok: false,
      status: 404,
      error: 'attempt_not_found',
      message: 'Attempt not found.',
    });

    // In-progress attempt -> 409 for owner, 404 for another learner
    const started = await startAttempt(tokenA);
    const inProgressOwner = await getAttemptResultsForLearner(learnerAId, started.attemptId);
    expect(inProgressOwner.ok).toBe(false);
    if (!inProgressOwner.ok) {
      expect(inProgressOwner.status).toBe(409);
      expect(inProgressOwner.error).toBe('attempt_in_progress');
    }

    const inProgressOther = await getAttemptResultsForLearner(learnerBId, started.attemptId);
    expect(inProgressOther.ok).toBe(false);
    if (!inProgressOther.ok) {
      expect(inProgressOther.status).toBe(404);
      expect(inProgressOther.error).toBe('attempt_not_found');
    }

    // Abandoned attempt -> 403 for owner, 404 for another learner
    const abandonRes = await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${started.attemptId}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId: started.attemptId }) }
    );
    expect(abandonRes.status).toBe(200);

    const abandonedOwner = await getAttemptResultsForLearner(learnerAId, started.attemptId);
    expect(abandonedOwner.ok).toBe(false);
    if (!abandonedOwner.ok) {
      expect(abandonedOwner.status).toBe(403);
      expect(abandonedOwner.error).toBe('attempt_abandoned');
    }

    const abandonedOther = await getAttemptResultsForLearner(learnerBId, started.attemptId);
    expect(abandonedOther.ok).toBe(false);
    if (!abandonedOther.ok) {
      expect(abandonedOther.status).toBe(404);
      expect(abandonedOther.error).toBe('attempt_not_found');
    }

    // Submitted attempt -> 200 with all 3 queries issued in parallel (1 RTT)
    const submitted = await startAttempt(tokenA);
    const saveRes = await responsePut(
      new Request(`${APP_ORIGIN}/api/attempts/${submitted.attemptId}/responses/0`, {
        method: 'PUT',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          selectedOptionId: submitted.firstOptionId,
          flagged: false,
          sequenceRev: 1,
        }),
      }),
      { params: Promise.resolve({ attemptId: submitted.attemptId, itemPosition: '0' }) }
    );
    expect(saveRes.status).toBe(200);

    const submitRes = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${submitted.attemptId}/submit`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
        },
      }),
      { params: Promise.resolve({ attemptId: submitted.attemptId }) }
    );
    expect(submitRes.status).toBe(200);

    // Other learner still gets 404 on submitted attempt
    const submittedOther = await getAttemptResultsForLearner(learnerBId, submitted.attemptId);
    expect(submittedOther.ok).toBe(false);
    if (!submittedOther.ok) {
      expect(submittedOther.status).toBe(404);
      expect(submittedOther.error).toBe('attempt_not_found');
    }

    // Verify all 3 queries launch synchronously before any resolves
    const pool = await getDbPool();
    let inFlight = 0;
    let maxInFlight = 0;
    const origQuery = pool.query.bind(pool);
    const spy = vi.spyOn(pool, 'query').mockImplementation((...args: Parameters<typeof pool.query>) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const promise = (origQuery as (...a: unknown[]) => Promise<unknown>)(...args);
      return promise.finally(() => {
        inFlight -= 1;
      }) as unknown as ReturnType<typeof pool.query>;
    });

    // Standalone call without activeReleaseId performs 1 visibility active_release lookup
    // followed by 3 parallel attempt + outcome + items queries (#206).
    const outcome = await getAttemptResultsForLearner(learnerAId, submitted.attemptId, pool);
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.results.attemptId).toBe(submitted.attemptId);
      expect(outcome.results.items.length).toBeGreaterThan(0);
    }
    expect(spy.mock.calls).toHaveLength(4);
    expect(maxInFlight).toBe(3);

    // Passing the resolved activeReleaseId skips the active_release lookup and runs
    // strictly the 3 parallel attempt + outcome + items queries.
    spy.mockClear();
    maxInFlight = 0;
    const outcomeWithRelease = await getAttemptResultsForLearner(
      learnerAId,
      submitted.attemptId,
      pool,
      { activeReleaseId: RELEASE_V1 }
    );
    expect(outcomeWithRelease.ok).toBe(true);
    expect(spy.mock.calls).toHaveLength(3);
    expect(maxInFlight).toBe(3);
  });

  it('reuses existingSession + activeReleasePair and skips turn/duplicate surface queries on warm loadDebriefSessionById(forTutorTurn: true)', async () => {
    const fetchCoreSpy = vi.fn();
    const baseAdapter = createInMemoryPineconeAdapter(OFFICIAL_CHUNKS, {
      namespace: NAMESPACE_V1,
    });
    setPineconeAdapter({
      async fetchCoreLessonSources(refs, opts) {
        fetchCoreSpy(refs, opts);
        return baseAdapter.fetchCoreLessonSources(refs, opts);
      },
      searchDocs: baseAdapter.searchDocs,
    });

    // Create & submit an attempt, then start its Debrief session (cold preload)
    const started = await startAttempt(tokenA);
    const submitRes = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${started.attemptId}/submit`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
        },
      }),
      { params: Promise.resolve({ attemptId: started.attemptId }) }
    );
    expect(submitRes.status).toBe(200);

    const debriefStart = await startOrResumeDebriefSession({
      learnerId: learnerAId,
      attemptId: started.attemptId,
    });
    expect(debriefStart.ok).toBe(true);
    if (!debriefStart.ok) return;

    const sessionId = debriefStart.context.session.id;
    const pool = await getDbPool();
    const existingSession = await getTutorSessionForLearner(sessionId, learnerAId);
    expect(existingSession?.preloadedAt).toBeTruthy();
    const activeReleasePair = await getActiveReleasePair(pool);
    expect(activeReleasePair?.contentReleaseId).toBe(RELEASE_V1);

    fetchCoreSpy.mockClear();

    // 1. Standard warm loadDebriefSessionById (without overrides / forTutorTurn: false)
    const querySpy = vi.spyOn(pool, 'query');
    const baseline = await loadDebriefSessionById({
      learnerId: learnerAId,
      sessionId,
    });
    expect(baseline.ok).toBe(true);
    if (!baseline.ok) return;
    const baselineSqls = querySpy.mock.calls.map((c) => sqlOf(c[0]));

    // 2. Warm Tutor-turn loadDebriefSessionById (existingSession + activeReleasePair + forTutorTurn: true)
    querySpy.mockClear();
    const fast = await loadDebriefSessionById({
      learnerId: learnerAId,
      sessionId,
      existingSession: existingSession!,
      activeReleasePair,
      forTutorTurn: true,
    });
    expect(fast.ok).toBe(true);
    if (!fast.ok) return;
    const fastSqls = querySpy.mock.calls.map((c) => sqlOf(c[0]));

    // Identical context except runningTurn / latestIncompleteTurn are null on forTutorTurn
    expect(fast.context.runningTurn).toBeNull();
    expect(fast.context.latestIncompleteTurn).toBeNull();
    expect(fast.context).toEqual({
      ...baseline.context,
      runningTurn: null,
      latestIncompleteTurn: null,
    });

    // Strictly fewer DB queries & zero redundant/duplicate calls.
    // Immutable per-release out-of-scope rules and release lesson summaries are cached by
    // (pool, releaseId), so warm Debrief fast path runs ONLY 6 dynamic queries in ONE Promise.all
    // (3 attempt/results + messages + surfaces + citations), vs 10 on standard warm loadDebriefSessionById
    // (down from 12/8 before release memoization and 20 across 9 sequential RTTs originally).
    expect(baselineSqls).toHaveLength(10);
    expect(fastSqls).toHaveLength(6);
    expect(fastSqls.length).toBeLessThan(baselineSqls.length);
    expect(baselineSqls.filter((s) => /FROM\s+tutor_sessions\b/i.test(s))).toHaveLength(1);
    expect(baselineSqls.filter((s) => /FROM\s+active_release\b/i.test(s))).toHaveLength(1);
    expect(baselineSqls.filter((s) => /FROM\s+turns\b/i.test(s))).toHaveLength(2);
    expect(fastSqls.filter((s) => /FROM\s+tutor_sessions\b/i.test(s))).toHaveLength(0);
    expect(fastSqls.filter((s) => /FROM\s+active_release\b/i.test(s))).toHaveLength(0);
    expect(fastSqls.filter((s) => /FROM\s+turns\b/i.test(s))).toHaveLength(0);
    expect(fastSqls.filter((s) => /FROM\s+surfaces\b/i.test(s))).toHaveLength(1);
    expect(fastSqls.filter((s) => /FROM\s+exam_domains\b/i.test(s))).toHaveLength(0);
    expect(fastSqls.filter((s) => /FROM\s+courses\b/i.test(s))).toHaveLength(0);
    expect(fastSqls.filter((s) => /FROM\s+lessons\b/i.test(s))).toHaveLength(0);
    expect(fetchCoreSpy).not.toHaveBeenCalled();

    // Ownership enforcement: mismatched existingSession must NEVER bypass learner check
    const crossLearner = await loadDebriefSessionById({
      learnerId: learnerBId,
      sessionId,
      existingSession: existingSession!,
      activeReleasePair,
      forTutorTurn: true,
    });
    expect(crossLearner.ok).toBe(false);
    if (!crossLearner.ok) {
      expect(crossLearner.status).toBe(404);
      expect(crossLearner.error).toBe('session_not_found');
    }

    // Missing anchor DebriefSummary surface on warm session is recreated and returned
    await dbQuery(
      `DELETE FROM surfaces WHERE session_id = $1 AND surface_id = $2`,
      [sessionId, DEBRIEF_SUMMARY_SURFACE_ID]
    );
    const recreated = await loadDebriefSessionById({
      learnerId: learnerAId,
      sessionId,
      existingSession: existingSession!,
      activeReleasePair,
      forTutorTurn: true,
    });
    expect(recreated.ok).toBe(true);
    if (recreated.ok) {
      expect(
        recreated.context.surfaces.some((s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID)
      ).toBe(true);
    }
  });

  it('fetches Pinecone ONCE with ruTracking.learnerId when focusing a non-preloaded item and performs 0 calls on repeats, and supports deferPreload (debrief-drill-F5 / bundle-render-speed-F7)', async () => {
    const pool = await getDbPool();

    // Start an attempt on tt-1-3-end and look up item 0's true correct option & source_refs
    const started = await startAttempt(tokenA);
    const keyRes = await pool.query<{
      item_id: string;
      correct_option_id: string;
    }>(
      `SELECT ai.item_id,
              ik.correct_option_id
         FROM attempt_items ai
         JOIN attempts a ON a.id = ai.attempt_id
         JOIN item_keys ik
           ON ik.content_release_id = a.pinned_content_release_id
          AND ik.item_id = ai.item_id
        WHERE ai.attempt_id = $1 AND ai.item_position = 0
        LIMIT 1`,
      [started.attemptId]
    );
    const item0 = keyRes.rows[0];
    expect(item0).toBeTruthy();

    // Answer item 0 CORRECTLY (unflagged) and leave remaining items unanswered (missed)
    // so item 0 is NOT in preloadedItems (missed-only) while remaining items ARE!
    const saveRes = await responsePut(
      new Request(`${APP_ORIGIN}/api/attempts/${started.attemptId}/responses/0`, {
        method: 'PUT',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          selectedOptionId: item0.correct_option_id,
          flagged: false,
          sequenceRev: 1,
        }),
      }),
      { params: Promise.resolve({ attemptId: started.attemptId, itemPosition: '0' }) }
    );
    expect(saveRes.status).toBe(200);

    const submitRes = await attemptSubmitPost(
      new Request(`${APP_ORIGIN}/api/attempts/${started.attemptId}/submit`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
        },
      }),
      { params: Promise.resolve({ attemptId: started.attemptId }) }
    );
    expect(submitRes.status).toBe(200);

    // Give item 0 a distinct section_key + doc_slug source ref not present in the missed items' preload
    const distinctSectionKey = 'claude-code/memory#focused-item-distinct-anchor';
    const distinctCitationUrl = 'https://code.claude.com/docs/en/memory#focused-item-distinct-anchor';
    await pool.query(
      `UPDATE attempt_outcome_items
          SET pinned_grading_source_refs_json = $2::jsonb
        WHERE attempt_id = $1 AND item_position = 0`,
      [
        started.attemptId,
        JSON.stringify([
          {
            refType: 'section_key',
            refValue: distinctSectionKey,
            label: 'Distinct Focused Anchor',
            url: distinctCitationUrl,
          },
        ]),
      ]
    );

    const focusedChunk: RetrievedChunk = {
      ...OFFICIAL_CHUNKS[0],
      id: `${distinctSectionKey}#000`,
      sectionKey: distinctSectionKey,
      docSlug: 'claude-code/memory',
      examDomains: ['d3'],
      taskStatements: ['3.1'],
      chunkText: 'CLAUDE.md hierarchy loads project memory files deterministically.',
      citationUrl: distinctCitationUrl,
    };

    const fetchCoreSpy = vi.fn();
    const coldAdapter = createInMemoryPineconeAdapter(OFFICIAL_CHUNKS, {
      namespace: NAMESPACE_V1,
    });
    const fullAdapter = createInMemoryPineconeAdapter([...OFFICIAL_CHUNKS, focusedChunk], {
      namespace: NAMESPACE_V1,
    });
    setPineconeAdapter({
      async fetchCoreLessonSources(refs, opts) {
        fetchCoreSpy(refs, opts);
        return coldAdapter.fetchCoreLessonSources(refs, opts);
      },
      searchDocs: coldAdapter.searchDocs,
    });

    // 1. Test bundle-render-speed-F7 opt-in deferPreload: true -> 0 Pinecone calls + preloadPending: true
    const deferred = await startOrResumeDebriefSession({
      learnerId: learnerAId,
      attemptId: started.attemptId,
      deferPreload: true,
    });
    expect(deferred.ok).toBe(true);
    if (!deferred.ok) return;
    expect(deferred.context.preloadPending).toBe(true);
    expect(fetchCoreSpy).toHaveBeenCalledTimes(0);

    // 2. Run normal cold preload (without focus) so session.preloadedAt is set
    const coldRes = await startOrResumeDebriefSession({
      learnerId: learnerAId,
      attemptId: started.attemptId,
    });
    expect(coldRes.ok).toBe(true);
    if (!coldRes.ok) return;
    const sessionId = coldRes.context.session.id;
    expect(coldRes.context.preloadedItems.some((p) => p.itemPosition === 0)).toBe(false);
    expect(coldRes.context.citations.some((c) => c.sectionKey === distinctSectionKey)).toBe(false);

    fetchCoreSpy.mockClear();
    setPineconeAdapter({
      async fetchCoreLessonSources(refs, opts) {
        fetchCoreSpy(refs, opts);
        return fullAdapter.fetchCoreLessonSources(refs, opts);
      },
      searchDocs: fullAdapter.searchDocs,
    });

    // 3. First focus on non-preloaded item 0: MUST call Pinecone ONCE with ruTracking.learnerId
    //    and return numeric preloadPineconeMs (NOT undefined)!
    const firstFocus = await loadDebriefSessionById({
      learnerId: learnerAId,
      sessionId,
      focusItemPosition: 0,
    });
    expect(firstFocus.ok).toBe(true);
    if (!firstFocus.ok) return;
    expect(fetchCoreSpy).toHaveBeenCalledTimes(1);
    expect(fetchCoreSpy.mock.calls[0]?.[1]).toMatchObject({
      ruTracking: { learnerId: learnerAId },
    });
    expect(typeof firstFocus.context.preloadPineconeMs).toBe('number');
    expect(firstFocus.context.citations.some((c) => c.sectionKey === distinctSectionKey)).toBe(true);

    // 4. Repeat focus on item 0 (direct service + HTTP GET /api/debrief/[sessionId]?focusItem=0):
    //    MUST perform ZERO additional Pinecone calls!
    fetchCoreSpy.mockClear();
    const repeatFocus = await loadDebriefSessionById({
      learnerId: learnerAId,
      sessionId,
      focusItemPosition: 0,
    });
    expect(repeatFocus.ok).toBe(true);
    expect(fetchCoreSpy).toHaveBeenCalledTimes(0);

    const httpFocusRes = await debriefSessionGet(
      new Request(`${APP_ORIGIN}/api/debrief/${sessionId}?focusItem=0`, {
        headers: { Cookie: cookieHeader(tokenA) },
      }),
      { params: Promise.resolve({ sessionId }) }
    );
    expect(httpFocusRes.status).toBe(200);
    expect(fetchCoreSpy).toHaveBeenCalledTimes(0);
  });
});
