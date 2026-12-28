import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { PATCH as surfacePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { POST as attemptAbandonPost } from '@/app/api/attempts/[attemptId]/abandon/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { GET as debriefSessionGet } from '@/app/api/debrief/[sessionId]/route';
import { GET as debriefStatusGet, POST as debriefPost } from '@/app/api/debrief/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { POST as tutorStopPost } from '@/app/api/tutor/stop/route';
import { findForbiddenSecretKeyPath } from '@/lib/a2ui/redaction';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import type { ActiveAttemptDetailDTO } from '@/lib/assessments/types';
import { computeItemContentSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { assertNoSecretFields } from '@/lib/content/projections';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { listTutorSessionMessages } from '@/lib/db/tutor-sessions';
import {
  DEBRIEF_SUMMARY_SURFACE_ID,
  DEBRIEF_UNGRADED_DRILLS_NOTE,
  type DebriefSessionApiResponse,
} from '@/lib/debrief';
import { computeLearnerMastery } from '@/lib/mastery';
import type { RetrievedChunk } from '@/lib/pinecone/client';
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
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3202';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const RELEASE_V1 = 'rel-t34-debrief-v1';
const NAMESPACE_V1 = 'ns-t34-debrief-v1';
const RELEASE_V2 = 'rel-t34-debrief-v2';
const NAMESPACE_V2 = 'ns-t34-debrief-v2';

const V1_OFFICIAL_CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/hooks#add-context-and-block-a-tool#000',
    score: 0.96,
    chunkText:
      'PreToolUse hooks return permissionDecision: "deny" inside hookSpecificOutput to deterministically block disallowed refunds before execution.',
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
  {
    id: 'agent-sdk/hooks#how-hooks-work#000',
    score: 0.92,
    chunkText:
      'Programmatic session state combined with PreToolUse gates enforces mandatory multi-step prerequisites such as verifying customer identity before order lookup.',
    headingPath: 'Claude Agent SDK Hooks > How Hooks Work',
    sectionKey: 'agent-sdk/hooks#how-hooks-work',
    docSlug: 'agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.4', '1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    symbols: ['PreToolUse', 'PostToolUse'],
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#how-hooks-work',
    docTitle: 'Claude Agent SDK — Hooks',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
];

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function buildSse(chunks: Array<Record<string, unknown>>): Response {
  const body =
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'text/event-stream',
      traceresponse: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
    },
  });
}

function makeTextSse(content: string | string[], reasoning?: string, promptTokens = 320): Response {
  const chunks: Array<Record<string, unknown>> = [];
  if (reasoning) {
    chunks.push({
      id: 'chatcmpl_debrief_txt',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        { index: 0, delta: { role: 'assistant', reasoning_content: reasoning }, finish_reason: null },
      ],
    });
  }
  for (const text of Array.isArray(content) ? content : [content]) {
    chunks.push({
      id: 'chatcmpl_debrief_txt',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
    });
  }
  chunks.push({
    id: 'chatcmpl_debrief_txt',
    object: 'chat.completion.chunk',
    created: 1766448000,
    model: LITHOSAI_MODEL_ID,
    choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
    usage: { prompt_tokens: promptTokens, completion_tokens: 70, total_tokens: promptTokens + 70 },
  });
  return buildSse(chunks);
}

function makeToolCallsSse(
  calls: Array<{ id: string; name: string; args: Record<string, unknown> }>,
  promptTokens = 350
): Response {
  return buildSse([
    {
      id: 'chatcmpl_debrief_tc',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            tool_calls: calls.map((c, idx) => ({
              index: idx,
              id: c.id,
              type: 'function',
              function: { name: c.name, arguments: JSON.stringify(c.args) },
            })),
          },
          finish_reason: null,
        },
      ],
    },
    {
      id: 'chatcmpl_debrief_tc',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: promptTokens, completion_tokens: 140, total_tokens: promptTokens + 140 },
    },
  ]);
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

async function submitAttempt(token: string, attemptId: string): Promise<void> {
  const res = await attemptSubmitPost(
    new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/submit`, {
      method: 'POST',
      headers: { Cookie: cookieHeader(token), Origin: APP_ORIGIN },
    }),
    { params: Promise.resolve({ attemptId }) }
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

describe('Ticket #34 — Opt-in 1-to-1 Resumable Topic Test Debrief, Server-Built DebriefSummary & Ungraded Remedial Drills (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let v2TmpDir: string;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t34_debrief');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: RELEASE_V1,
      namespace: NAMESPACE_V1,
      actor: 't34-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE_V1,
      namespace: NAMESPACE_V1,
      actor: 't34-test',
      databaseUrl: db.connectionString,
    });

    // Prepare Release V2 with mutated item stem + rationale to test pinned-release Debrief continuity
    v2TmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t34-v2-'));
    await fs.cp(MILESTONE_1_DIR, v2TmpDir, { recursive: true });
    const manifestPath = path.join(v2TmpDir, 'release-manifest.yaml');
    const rawManifest = await fs.readFile(manifestPath, 'utf8');
    await fs.writeFile(
      manifestPath,
      rawManifest
        .replace('milestone-1-fixture-v1', 'milestone-1-fixture-v2')
        .replace('2026-12-23', '2026-12-30'),
      'utf8'
    );

    const ttPath = path.join(v2TmpDir, 'topic-tests/tt-1-3-end.yaml');
    const rawTt = await fs.readFile(ttPath, 'utf8');
    const mutatedTt = rawTt
      .replace(
        'Company policy strictly prohibits autonomous refunds above $500.',
        'V2_MUTATED_STEM: Company policy strictly prohibits autonomous refunds above $999.'
      )
      .replace(
        'blocks any refund over $500 with zero reliance on model compliance.',
        'V2_MUTATED_RATIONALE: blocks any refund over $999 in release v2.'
      );
    await fs.writeFile(ttPath, mutatedTt, 'utf8');

    const loadedV2 = await loadContentRelease({ dir: v2TmpDir, requireApprovals: false });
    const mutatedItem = loadedV2.topicTests[0].items.find(
      (i) => i.item_id === 'item_tt_d1_t3_01_v1'
    )!;
    const newItemHash = computeItemContentSha256(mutatedItem as unknown as Record<string, unknown>);
    const oldItemHash = loadedV2.approvals.find(
      (a) => a.target_type === 'item' && a.target_id === 'item_tt_d1_t3_01_v1'
    )!.content_sha256;

    const approvalsPath = path.join(v2TmpDir, 'approvals.yaml');
    const rawApprovals = await fs.readFile(approvalsPath, 'utf8');
    await fs.writeFile(approvalsPath, rawApprovals.replace(oldItemHash, newItemHash), 'utf8');

    await publishRelease({
      dir: v2TmpDir,
      releaseId: RELEASE_V2,
      namespace: NAMESPACE_V2,
      actor: 't34-test',
      databaseUrl: db.connectionString,
    });
  });

  afterEach(async () => {
    resetAllTestAdapters();
    await activateRelease({
      releaseId: RELEASE_V1,
      namespace: NAMESPACE_V1,
      actor: 't34-test-reset',
      databaseUrl: db.connectionString,
    });
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await fs.rm(v2TmpDir, { recursive: true, force: true });
    await db.drop();
  });

  it('creates/resumes strictly 1-to-1 Debrief per owned submitted attempt (including 100% scores), assembles server-built DebriefSummary with ZERO LLM calls, and rejects unauth/cross-learner/in_progress/abandoned', async () => {
    const clock = createFixedClock('2026-12-23T15:00:00.000Z');
    setServerClock(clock);
    setPineconeAdapter(createInMemoryPineconeAdapter(V1_OFFICIAL_CHUNKS, { namespace: NAMESPACE_V1 }));
    // Deliberately register a LithosAI adapter that THROWS if called -> proves Debrief open is $0!
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        throw new Error('LithosAI must NEVER be called while opening Debrief or assembling DebriefSummary!');
      },
    });

    const learnerA = await upsertLearnerByWorkOsUserId('wos_t34_one_a', 't34-a@example.com');
    const learnerB = await upsertLearnerByWorkOsUserId('wos_t34_one_b', 't34-b@example.com');
    const tokenA = mintTestSessionToken({ workosUserId: learnerA.workosUserId, email: learnerA.email });
    const tokenB = mintTestSessionToken({ workosUserId: learnerB.workosUserId, email: learnerB.email });

    // Unauthenticated -> 401
    const unauthPost = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: { Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ attemptId: 'att_missing' }),
      })
    );
    expect(unauthPost.status).toBe(401);

    const unauthGet = await debriefSessionGet(
      new Request(`${APP_ORIGIN}/api/debrief/dsess_any`),
      { params: Promise.resolve({ sessionId: 'dsess_any' }) }
    );
    expect(unauthGet.status).toBe(401);

    // 1. Start attempt -> while in_progress, POST /api/debrief MUST reject with 409 attempt_in_progress
    const liveAttempt = await startAttempt(tokenA, 'tt-1-3-end');
    const inProgRes = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: liveAttempt.attemptId }),
      })
    );
    expect(inProgRes.status).toBe(409);
    const inProgBody = (await inProgRes.json()) as { error: string };
    expect(inProgBody.error).toBe('attempt_in_progress');
    assertNoSecretFields(inProgBody, 'POST /api/debrief (in_progress)');

    // 2. Abandon attempt -> POST /api/debrief MUST reject with 403 attempt_abandoned
    const abandonRes = await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${liveAttempt.attemptId}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId: liveAttempt.attemptId }) }
    );
    expect(abandonRes.status).toBe(200);

    const abandonedDebriefRes = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: liveAttempt.attemptId }),
      })
    );
    expect(abandonedDebriefRes.status).toBe(403);
    const abandonedBody = (await abandonedDebriefRes.json()) as { error: string };
    expect(abandonedBody.error).toBe('attempt_abandoned');
    assertNoSecretFields(abandonedBody, 'POST /api/debrief (abandoned)');

    // 3. Submit a Topic Test with 2 right, 2 wrong (1 flagged), 2 blank -> 33.33%
    const submittedAttempt = await startAttempt(tokenA, 'tt-1-3-end');
    const correctByItem = await loadCorrectOptionByItemId(RELEASE_V1);

    for (let pos = 0; pos < 4; pos += 1) {
      const item = submittedAttempt.items[pos];
      const correctOpt = correctByItem.get(item.itemId)!;
      const pick =
        pos < 2
          ? correctOpt
          : item.options.find((o) => o.optionId !== correctOpt)!.optionId;
      await saveAnswer(tokenA, submittedAttempt.attemptId, pos, pick, pos === 2, 1);
    }
    clock.advanceMs(125_000);
    await submitAttempt(tokenA, submittedAttempt.attemptId);

    // Before opting in: read-only status returns exists=false
    const preStatus = await debriefStatusGet(
      new Request(`${APP_ORIGIN}/api/debrief?attemptId=${submittedAttempt.attemptId}`, {
        headers: { Cookie: cookieHeader(tokenA) },
      })
    );
    expect(preStatus.status).toBe(200);
    expect(await preStatus.json()).toEqual({ exists: false, sessionId: null });

    // Cross-learner POST /api/debrief MUST return 404 (zero data leakage!)
    const crossPost = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenB),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: submittedAttempt.attemptId }),
      })
    );
    expect(crossPost.status).toBe(404);
    assertNoSecretFields(await crossPost.json(), 'POST /api/debrief (cross-learner)');

    // 4. Concurrent POST /api/debrief calls -> strictly 1-to-1 idempotent creation, ZERO LLM call!
    const [res1, res2] = await Promise.all([
      debriefPost(
        new Request(`${APP_ORIGIN}/api/debrief`, {
          method: 'POST',
          headers: {
            Cookie: cookieHeader(tokenA),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            attemptId: submittedAttempt.attemptId,
            focusItemPosition: 2,
          }),
        })
      ),
      debriefPost(
        new Request(`${APP_ORIGIN}/api/debrief`, {
          method: 'POST',
          headers: {
            Cookie: cookieHeader(tokenA),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            attemptId: submittedAttempt.attemptId,
            focusItemPosition: 2,
          }),
        })
      ),
    ]);
    expect(res1.status).toBe(200);
    expect(res2.status).toBe(200);

    const payload1 = (await res1.json()) as DebriefSessionApiResponse;
    const payload2 = (await res2.json()) as DebriefSessionApiResponse;
    expect(payload1.session.id).toBe(payload2.session.id);
    expect(payload1.session.sessionKind).toBe('debrief');
    expect(payload1.session.attemptId).toBe(submittedAttempt.attemptId);
    expect(payload1.session.pinnedContentReleaseId).toBe(RELEASE_V1);
    expect(payload1.session.pinnedCorpusNamespace).toBe(NAMESPACE_V1);
    expect(payload1.focusItemPosition).toBe(2);
    expect(payload1.focusedItem?.itemPosition).toBe(2);
    expect(payload1.focusedItem?.flagged).toBe(true);

    // Exactly ONE tutor_sessions (session_kind = 'debrief') row in Postgres!
    const sessCount = await dbQuery<{ count: string }>(
      `SELECT count(*)::text AS count
         FROM tutor_sessions
        WHERE learner_id = $1 AND session_kind = 'debrief' AND attempt_id = $2`,
      [learnerA.id, submittedAttempt.attemptId]
    );
    expect(Number(sessCount.rows[0].count)).toBe(1);

    // Server-built DebriefSummary matches frozen Neon outcomes exactly!
    expect(payload1.debriefSummary.overallScore).toMatchObject({
      accuracyPct: 33.33,
      correctCount: 2,
      totalItems: 6,
      missedCount: 4,
      unansweredCount: 2,
      flaggedCount: 1,
      elapsedSeconds: 125,
      isPerfectScore: false,
    });
    expect(payload1.debriefSummary.ungradedDrillsNote).toBe(DEBRIEF_UNGRADED_DRILLS_NOTE);
    expect(payload1.debriefSummary.recommendedLessons.length).toBeGreaterThanOrEqual(1);
    expect(payload1.debriefSummary.recommendedLessons[0].href).toBe(
      '/lessons/topic-1-3-lesson-3'
    );

    // Anchor Stage surface persisted & validated with zero forbidden secret keys
    const summarySurface = payload1.surfaces.find(
      (s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID
    );
    expect(summarySurface).toBeDefined();
    expect(summarySurface!.placement).toBe('stage');
    expect(summarySurface!.widgetKind).toBe('debrief_summary');
    expect(findForbiddenSecretKeyPath(summarySurface)).toBeNull();

    // Preloaded verified official [n] citations ready from turn 1!
    expect(payload1.citations.length).toBeGreaterThanOrEqual(1);
    expect(payload1.citations[0].index).toBe(1);
    expect(payload1.citations[0].sourceStage).toBe('preload');

    // GET /api/debrief/[sessionId] returns 200 for owner and 404 for another learner
    const getOwn = await debriefSessionGet(
      new Request(`${APP_ORIGIN}/api/debrief/${payload1.session.id}`, {
        headers: { Cookie: cookieHeader(tokenA) },
      }),
      { params: Promise.resolve({ sessionId: payload1.session.id }) }
    );
    expect(getOwn.status).toBe(200);
    const getOwnBody = (await getOwn.json()) as DebriefSessionApiResponse;
    expect(getOwnBody.session.id).toBe(payload1.session.id);
    expect(getOwnBody.activeAssessmentLock).toBeNull();

    const getCross = await debriefSessionGet(
      new Request(`${APP_ORIGIN}/api/debrief/${payload1.session.id}`, {
        headers: { Cookie: cookieHeader(tokenB) },
      }),
      { params: Promise.resolve({ sessionId: payload1.session.id }) }
    );
    expect(getCross.status).toBe(404);

    // 5. 100% score submitted attempt can STILL opt into Debrief cleanly!
    const perfectAttempt = await startAttempt(tokenA, 'tt-1-3-end');
    for (const item of perfectAttempt.items) {
      await saveAnswer(
        tokenA,
        perfectAttempt.attemptId,
        item.itemPosition,
        correctByItem.get(item.itemId)!,
        item.itemPosition === 0,
        1
      );
    }
    await submitAttempt(tokenA, perfectAttempt.attemptId);

    const perfectDebriefRes = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: perfectAttempt.attemptId }),
      })
    );
    expect(perfectDebriefRes.status).toBe(200);
    const perfectDebrief = (await perfectDebriefRes.json()) as DebriefSessionApiResponse;
    expect(perfectDebrief.debriefSummary.overallScore.accuracyPct).toBe(100);
    expect(perfectDebrief.debriefSummary.overallScore.isPerfectScore).toBe(true);
    expect(perfectDebrief.debriefSummary.overallScore.missedCount).toBe(0);
    expect(perfectDebrief.debriefSummary.itemChips).toHaveLength(6);
    expect(perfectDebrief.session.id).not.toBe(payload1.session.id);
  });

  it('preserves pinned v1 item revisions, rationales, and preloaded [n] citations when resuming Debrief after a Content Release v1 -> v2 switch', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(V1_OFFICIAL_CHUNKS, { namespace: NAMESPACE_V1 }));

    const learner = await upsertLearnerByWorkOsUserId('wos_t34_pin', 't34-pin@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });

    // Submit attempt under Release V1, intentionally missing item_tt_d1_t3_01_v1 (the $500 refund cap item)
    const attempt = await startAttempt(token, 'tt-1-3-end');
    const correctByItem = await loadCorrectOptionByItemId(RELEASE_V1);
    const refundItem = attempt.items.find((i) => i.itemId === 'item_tt_d1_t3_01_v1')!;
    expect(refundItem).toBeDefined();

    for (const item of attempt.items) {
      const correctOpt = correctByItem.get(item.itemId)!;
      const pick =
        item.itemId === 'item_tt_d1_t3_01_v1'
          ? item.options.find((o) => o.optionId !== correctOpt)!.optionId
          : correctOpt;
      await saveAnswer(token, attempt.attemptId, item.itemPosition, pick, false, 1);
    }
    await submitAttempt(token, attempt.attemptId);

    // Open Debrief under Release V1
    const openV1Res = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          attemptId: attempt.attemptId,
          focusItemPosition: refundItem.itemPosition,
        }),
      })
    );
    expect(openV1Res.status).toBe(200);
    const v1Debrief = (await openV1Res.json()) as DebriefSessionApiResponse;
    expect(v1Debrief.focusedItem?.stemMarkdown).toContain('autonomous refunds above $500');
    expect(v1Debrief.focusedItem?.stemMarkdown).not.toContain('V2_MUTATED_STEM');

    // Switch active Content Release in Neon to V2 (which mutated stem to $999 and rationale to V2_MUTATED_RATIONALE!)
    await activateRelease({
      releaseId: RELEASE_V2,
      namespace: NAMESPACE_V2,
      actor: 't34-switch-test',
      databaseUrl: db.connectionString,
    });

    // Resume Debrief after V2 activation -> MUST still display exact pinned V1 stem & rationale!
    const resumeV2Res = await debriefSessionGet(
      new Request(
        `${APP_ORIGIN}/api/debrief/${v1Debrief.session.id}?focusItem=${refundItem.itemPosition}`,
        { headers: { Cookie: cookieHeader(token) } }
      ),
      { params: Promise.resolve({ sessionId: v1Debrief.session.id }) }
    );
    expect(resumeV2Res.status).toBe(200);
    const resumed = (await resumeV2Res.json()) as DebriefSessionApiResponse;
    expect(resumed.session.pinnedContentReleaseId).toBe(RELEASE_V1);
    expect(resumed.session.activeContentReleaseId).toBe(RELEASE_V2);
    expect(resumed.focusedItem?.stemMarkdown).toContain('autonomous refunds above $500');
    expect(resumed.focusedItem?.stemMarkdown).not.toContain('V2_MUTATED_STEM');
    const correctOptAfter = resumed.focusedItem?.options.find((o) => o.isCorrect);
    expect(correctOptAfter?.rationale).toContain('blocks any refund over $500');
    expect(correctOptAfter?.rationale).not.toContain('V2_MUTATED_RATIONALE');

    // Send a Debrief Tutor turn after V2 activation -> immutable system prompt STILL uses pinned V1 stem & rationale!
    const capturedSystems: string[] = [];
    const capturedSearchNamespaces: string[] = [];
    setPineconeAdapter({
      async fetchCoreLessonSources() {
        return { chunks: V1_OFFICIAL_CHUNKS, pineconeMs: 1, resolvedNamespace: NAMESPACE_V1 };
      },
      async searchDocs(params) {
        capturedSearchNamespaces.push(params.namespace ?? '');
        return {
          chunks: [
            {
              ...V1_OFFICIAL_CHUNKS[0],
              id: 'claude-code/hooks#pretooluse-decision-control#000',
              sectionKey: 'claude-code/hooks#pretooluse-decision-control',
              docSlug: 'claude-code/hooks',
              citationUrl: 'https://code.claude.com/docs/en/hooks#pretooluse-decision-control',
              docTitle: 'Claude Code — Hooks Reference',
              chunkText: 'V2 active corpus guidance on PreToolUse permissionDecision.',
              docVersion: '2026-12-30',
            },
          ],
          pineconeMs: 2,
          rerankMs: null,
          rerankFallbackReason: null,
          unscopedRetryUsed: false,
          neighborExpansionCount: 0,
          resolvedNamespace: params.namespace ?? NAMESPACE_V2,
          mode: 'rrf2',
        };
      },
    });

    let step = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown }>;
        };
        const sys = body.messages.find((m) => m.role === 'system');
        capturedSystems.push(typeof sys?.content === 'string' ? sys.content : JSON.stringify(sys?.content));
        step += 1;
        if (step === 1) {
          return makeToolCallsSse([
            {
              id: 'call_debrief_search',
              name: 'search_docs',
              args: { query: 'PreToolUse permissionDecision deny' },
            },
          ]);
        }
        return makeTextSse('Your pinned v1 question enforced the $500 cap via PreToolUse [1] [3].');
      },
    });

    const turnRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: v1Debrief.session.id,
          logicalTurnId: 'lt_pin_v2_1',
          messages: [
            {
              id: 'm_pin_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Explain why my answer missed the $500 refund rule.' }],
            },
          ],
        }),
      })
    );
    expect(turnRes.status).toBe(200);
    await turnRes.text();

    // Immutable system prompt stays byte-identical across steps and strictly carries V1 stem & rationale!
    expect(capturedSystems.length).toBeGreaterThanOrEqual(2);
    expect(capturedSystems[0]).toBe(capturedSystems[1]);
    expect(capturedSystems[0]).toContain('autonomous refunds above $500');
    expect(capturedSystems[0]).toContain('blocks any refund over $500');
    expect(capturedSystems[0]).not.toContain('V2_MUTATED_STEM');
    expect(capturedSystems[0]).not.toContain('V2_MUTATED_RATIONALE');
    // Runtime search_docs targets the active V2 namespace!
    expect(capturedSearchNamespaces).toEqual([NAMESPACE_V2]);
  });

  it('opens Debrief Drills despite an oversized ConfigInspector annotation and leaves Mastery unchanged', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(V1_OFFICIAL_CHUNKS, { namespace: NAMESPACE_V1 }));

    const learner = await upsertLearnerByWorkOsUserId('wos_t34_drills', 't34-drills@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });

    // Submit Topic Test with 2/6 correct (33.33%, Needs Review)
    const attempt = await startAttempt(token, 'tt-1-3-end');
    const correctByItem = await loadCorrectOptionByItemId(RELEASE_V1);
    for (let pos = 0; pos < 6; pos += 1) {
      const item = attempt.items[pos];
      const correctOpt = correctByItem.get(item.itemId)!;
      const pick =
        pos < 2
          ? correctOpt
          : item.options.find((o) => o.optionId !== correctOpt)!.optionId;
      await saveAnswer(token, attempt.attemptId, pos, pick, false, 1);
    }
    await submitAttempt(token, attempt.attemptId);

    const pool = await getDbPool();
    const masteryBefore = await computeLearnerMastery(pool, learner.id);
    expect(masteryBefore.topicsById['topic-1-3'].band).toBe('needs_review');
    expect(masteryBefore.topicsById['topic-1-3'].accuracyPct).toBe(33.33);

    // Open Debrief
    const openRes = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: attempt.attemptId }),
      })
    );
    expect(openRes.status).toBe(200);
    const debrief = (await openRes.json()) as DebriefSessionApiResponse;

    const SECRET_RATIONALE = 'TOP_SECRET_DRILL_RATIONALE_NEVER_LEAK_BEFORE_SUBMIT_4242';
    const SECRET_REASONING = 'SECRET_DEBRIEF_COT_NEVER_LEAK_8888';
    const annotationPrefix = 'Check that the PreToolUse matcher names the exact refund tool [1].';
    const annotationDetail = ' Compare the draft matcher with the hook reference before running the validation.';
    const capturedBodies: Array<Record<string, unknown>> = [];

    let callNum = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        capturedBodies.push(body);
        callNum += 1;
        if (callNum === 1) {
          return makeToolCallsSse([
            {
              id: 'call_drill_cc',
              name: 'open_concept_check',
              args: {
                checkId: 'drill_cc_hooks_1',
                checkKind: 'single_choice',
                prompt: 'Which hook event deterministically blocks an over-cap refund before execution?',
                examDomain: 'Domain 1: Agentic Architecture & Orchestration',
                taskStatement: '1.5',
                options: [
                  { id: 'A', label: 'PreToolUse returning permissionDecision: "deny"' },
                  { id: 'B', label: 'PostToolUse logging a warning after the call' },
                  { id: 'C', label: 'Adding a stronger system prompt rule' },
                  { id: 'D', label: 'Setting temperature to 0' },
                ],
                answerKey: 'A',
                rationale: SECRET_RATIONALE,
                perOptionRationales: {
                  A: 'PreToolUse intercepts deterministically prior to tool invocation.',
                  B: 'PostToolUse runs only after the refund already executed.',
                },
                flawTypes: { B: 'wrong_scope_or_precedence' },
                citationIndices: [1],
              },
            },
            {
              id: 'call_drill_cfg',
              name: 'open_config_inspector',
              args: {
                surfaceId: 'stage_drill_hooks_cfg',
                title: 'Hook Precedence Drill',
                configFormat: 'hooks_json',
                tutorAnnotation: annotationPrefix + annotationDetail.repeat(8),
                citations: [1],
                tabs: [
                  {
                    id: 'hooks',
                    label: 'hooks.json',
                    path: '.claude/hooks.json',
                    format: 'hooks_json',
                    content: '{"hooks":{"PreToolUse":[{"matcher":"process_refund","hooks":[{"type":"command","command":"node guard.js"}]}]}}',
                  },
                ],
              },
            },
            {
              id: 'call_drill_arch',
              name: 'open_architecture_diagram',
              args: {
                surfaceId: 'stage_drill_hooks_arch',
                title: 'PreToolUse Gate Flow Drill',
                layout: 'dag_lr',
                nodes: [
                  { id: 'agent', label: 'Claude Agent', role: 'agent' },
                  { id: 'hook', label: 'PreToolUse Gate', role: 'hook' },
                  { id: 'tool', label: 'process_refund', role: 'tool' },
                ],
                edges: [
                  { from: 'agent', to: 'hook', label: 'amount_usd=640', kind: 'data' },
                  { from: 'hook', to: 'tool', label: 'deny (> $500)', kind: 'deny' },
                ],
              },
            },
          ]);
        }
        return makeTextSse(
          'Try these ungraded remedial drills based on PreToolUse rules [1]. Drills are excluded from Mastery.',
          SECRET_REASONING
        );
      },
    });

    // Run Debrief Tutor turn opening all 3 remedial Drill types
    const turnRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: debrief.session.id,
          logicalTurnId: 'lt_debrief_drills_1',
          reasoningEffort: 'max',
          reasoning_effort: 'none',
          messages: [
            {
              id: 'm_drill_1',
              role: 'user',
              parts: [
                {
                  type: 'text',
                  text: 'Give me an ungraded remedial drill with a concept check, config inspector, and architecture diagram.',
                },
              ],
            },
          ],
        }),
      })
    );
    expect(turnRes.status).toBe(200);
    expect(turnRes.headers.get('X-Introspect-Reasoning-Effort')).toBe('low');
    const sseText = await turnRes.text();

    // 1. Outbound policy & strict toolset verification (Debrief/Drill uses low, never max)
    expect(capturedBodies.length).toBeGreaterThanOrEqual(2);
    for (const body of capturedBodies) {
      expect(body.model).toBe(LITHOSAI_MODEL_ID);
      expect(body.reasoning_effort).toBe('low');
      expect(body.tool_choice).toBe('auto');
    }
    const step1Tools = ((capturedBodies[0].tools ?? []) as Array<{ function?: { name?: string } }>).map(
      (t) => t.function?.name
    );
    expect(step1Tools).toContain('search_docs');
    expect(step1Tools).toContain('open_concept_check');
    expect(step1Tools).toContain('open_config_inspector');
    expect(step1Tools).toContain('open_architecture_diagram');
    expect(step1Tools).toContain('patch_widget');
    expect(step1Tools).not.toContain('open_debrief_summary');
    expect(step1Tools).not.toContain('advance_beat');
    expect(step1Tools).not.toContain('open_simulation_lab');
    expect(step1Tools).not.toContain('open_scenario_walkthrough');

    // 2. ZERO secret leakage in live SSE stream!
    expect(sseText).not.toContain(SECRET_RATIONALE);
    expect(sseText).not.toContain(SECRET_REASONING);
    expect(sseText).not.toContain('answerKey');
    expect(sseText).not.toContain('wrong_scope_or_precedence');
    expect(sseText).not.toContain('tool-input-error');
    expect(sseText).toContain('"widgetKind":"config_inspector"');

    // 3. Reload Debrief via GET /api/debrief/[sessionId] -> verify all 4 surfaces & zero secret leaks!
    const reloadRes = await debriefSessionGet(
      new Request(`${APP_ORIGIN}/api/debrief/${debrief.session.id}`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ sessionId: debrief.session.id }) }
    );
    expect(reloadRes.status).toBe(200);
    const reloaded = (await reloadRes.json()) as DebriefSessionApiResponse;
    expect(reloaded.surfaces.map((s) => s.widgetKind).sort()).toEqual([
      'architecture_diagram',
      'concept_check',
      'config_inspector',
      'debrief_summary',
    ]);
    const ccSurface = reloaded.surfaces.find((s) => s.widgetKind === 'concept_check')!;
    const cfgSurface = reloaded.surfaces.find((s) => s.widgetKind === 'config_inspector')!;
    const annotation = cfgSurface.state?.tutorAnnotation as string;
    expect(annotation).toContain(annotationPrefix);
    expect(annotation).toMatch(/…$/);
    expect(annotation.length).toBeLessThanOrEqual(600);
    expect(cfgSurface.state?.citations).toEqual([1]);
    expect(JSON.stringify(ccSurface)).not.toContain(SECRET_RATIONALE);
    expect(findForbiddenSecretKeyPath(ccSurface)).toBeNull();

    // 4. Execute $0 deterministic RPCs on remedial ConceptCheck & ConfigInspector Drills!
    const ccRpcRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: debrief.session.id,
          surfaceId: ccSurface.surfaceId,
          submissionId: 'sub_debrief_cc_1',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'A' },
        }),
      })
    );
    expect(ccRpcRes.status).toBe(200);
    const ccRpcBody = (await ccRpcRes.json()) as {
      ok: boolean;
      result: { isCorrect: boolean; excludedFromMastery: boolean; rationale: string };
    };
    expect(ccRpcBody.ok).toBe(true);
    expect(ccRpcBody.result.isCorrect).toBe(true);
    expect(ccRpcBody.result.excludedFromMastery).toBe(true);
    expect(ccRpcBody.result.rationale).toBe(SECRET_RATIONALE);

    const cfgRpcRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: debrief.session.id,
          surfaceId: cfgSurface.surfaceId,
          submissionId: 'sub_debrief_cfg_1',
          fn: 'validateConfig',
          args: {},
        }),
      })
    );
    expect(cfgRpcRes.status).toBe(200);
    const cfgRpcBody = (await cfgRpcRes.json()) as { ok: boolean; result: { valid: boolean } };
    expect(cfgRpcBody.ok).toBe(true);
    expect(cfgRpcBody.result.valid).toBe(true);

    // 5. Prove Mastery is 100% UNCHANGED after completing remedial Drills!
    const masteryAfter = await computeLearnerMastery(pool, learner.id);
    expect(masteryAfter.topicsById['topic-1-3']).toEqual(masteryBefore.topicsById['topic-1-3']);
    expect(masteryAfter.domainsById['d1']).toEqual(masteryBefore.domainsById['d1']);

    const outcomeCount = await dbQuery<{ count: string }>(
      `SELECT count(*)::text AS count FROM attempt_outcomes WHERE learner_id = $1`,
      [learner.id]
    );
    expect(Number(outcomeCount.rows[0].count)).toBe(1);
  });

  it('opens every new Drill as its own widget, even when the Tutor omits or reuses the surface id', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(V1_OFFICIAL_CHUNKS, { namespace: NAMESPACE_V1 }));
    const learner = await upsertLearnerByWorkOsUserId('wos_drill_ids', 'drill-ids@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });
    const attempt = await startAttempt(token, 'tt-1-3-end');
    await submitAttempt(token, attempt.attemptId);
    const headers = {
      Cookie: cookieHeader(token),
      Origin: APP_ORIGIN,
      'Content-Type': 'application/json',
    };
    const openRes = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ attemptId: attempt.attemptId }),
      })
    );
    const { session } = (await openRes.json()) as DebriefSessionApiResponse;

    const drills = [
      { title: 'Omitted one' },
      { title: 'Omitted two' },
      { title: 'Named one', surfaceId: 'my_drill' },
      { title: 'Named two', surfaceId: 'my_drill' },
    ];
    for (const [index, drill] of drills.entries()) {
      let calls = 0;
      setLithosAdapter({
        apiKey: 'test-key',
        baseUrl: 'https://lithosai.test/v1',
        fetch: async () => {
          calls += 1;
          return calls === 1
            ? makeToolCallsSse([
                {
                  id: `call_drill_${index}`,
                  name: 'open_architecture_diagram',
                  args: {
                    ...drill,
                    nodes: [
                      { id: 'a', label: 'Agent', role: 'agent' },
                      { id: 'b', label: 'Hook', role: 'hook' },
                    ],
                    edges: [{ from: 'a', to: 'b', label: 'calls', kind: 'data' }],
                  },
                },
              ])
            : makeTextSse('Try this Drill.');
        },
      });
      const res = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            sessionId: session.id,
            logicalTurnId: `lt_drill_ids_${index}`,
            messages: [{ id: `u${index}`, role: 'user', parts: [{ type: 'text', text: 'Another Drill' }] }],
          }),
        })
      );
      expect(await res.text()).toContain(drill.title);
    }

    const saved = await dbQuery<{ title: string }>(
      `SELECT title FROM surfaces
        WHERE session_id = $1 AND widget_kind = 'architecture_diagram' ORDER BY display_order`,
      [session.id]
    );
    expect(saved.rows.map((r) => r.title)).toEqual(drills.map((d) => d.title));
  });

  it('enforces Wait/Stop assessment start gate, generation fencing, and cross-tab 403 assessment lock identically on Debrief sessions', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(V1_OFFICIAL_CHUNKS, { namespace: NAMESPACE_V1 }));

    const learner = await upsertLearnerByWorkOsUserId('wos_t34_lock', 't34-lock@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });

    // Submit attempt & open Debrief
    const attempt = await startAttempt(token, 'tt-1-3-end');
    await submitAttempt(token, attempt.attemptId);

    const openRes = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: attempt.attemptId }),
      })
    );
    expect(openRes.status).toBe(200);
    const debrief = (await openRes.json()) as DebriefSessionApiResponse;

    // Hold a Debrief Tutor turn open to test Wait/Stop gate + fencing
    let enteredFetch!: () => void;
    let releaseFetch!: () => void;
    const fetchEntered = new Promise<void>((resolve) => {
      enteredFetch = resolve;
    });
    const fetchGate = new Promise<void>((resolve) => {
      releaseFetch = resolve;
    });

    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        enteredFetch();
        await fetchGate;
        return makeTextSse('STALE_DEBRIEF_OUTPUT_MUST_BE_FENCED');
      },
    });

    const slowTurnPromise = tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: debrief.session.id,
          logicalTurnId: 'lt_debrief_gate_1',
          messages: [
            { id: 'm_g1', role: 'user', parts: [{ type: 'text', text: 'Slow debrief question' }] },
          ],
        }),
      })
    );

    await fetchEntered;

    // Starting a new assessment while Debrief turn is streaming -> 409 tutor_turn_active!
    const blockedStart = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    expect(blockedStart.status).toBe(409);
    const blockedBody = (await blockedStart.json()) as {
      error: string;
      activeTurn: { sessionId: string };
    };
    expect(blockedBody.error).toBe('tutor_turn_active');
    expect(blockedBody.activeTurn.sessionId).toBe(debrief.session.id);

    // Stop reply & start -> atomically stops/fences Debrief turn & starts active attempt!
    const stopAndStart = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-3-end/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'stop_tutor_and_start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-1-3-end' }) }
    );
    expect(stopAndStart.status).toBe(201);
    const { attemptId: newAttemptId } = (await stopAndStart.json()) as { attemptId: string };

    // Release stalled worker -> verify late output was FENCED and never committed!
    releaseFetch();
    const slowRes = await slowTurnPromise;
    await slowRes.text().catch(() => {});

    const dbMsgs = await dbQuery<{ message_text: string }>(
      `SELECT message_text FROM messages WHERE session_id = $1`,
      [debrief.session.id]
    );
    expect(dbMsgs.rows).toHaveLength(0);

    // While newAttemptId is active:
    // 1. POST /api/debrief for earlier submitted attempt -> 403 assessment_lock_active!
    const lockedDebriefOpen = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: attempt.attemptId }),
      })
    );
    expect(lockedDebriefOpen.status).toBe(403);
    expect((await lockedDebriefOpen.json()).error).toBe('assessment_lock_active');

    // 2. POST /api/tutor on Debrief session -> 403 assessment_lock_active!
    const lockedTutor = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: debrief.session.id,
          logicalTurnId: 'lt_debrief_locked',
          messages: [{ id: 'm_lk', role: 'user', parts: [{ type: 'text', text: 'Help?' }] }],
        }),
      })
    );
    expect(lockedTutor.status).toBe(403);
    expect((await lockedTutor.json()).error).toBe('assessment_lock_active');

    // 3. PATCH /api/a2ui/surfaces/[surfaceId]/state -> 403 assessment_lock_active!
    const lockedPatch = await surfacePatch(
      new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${DEBRIEF_SUMMARY_SURFACE_ID}/state`, {
        method: 'PATCH',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: debrief.session.id,
          expectedRevision: 1,
          patch: { notes: 'blocked' },
        }),
      }),
      { params: Promise.resolve({ surfaceId: DEBRIEF_SUMMARY_SURFACE_ID }) }
    );
    expect(lockedPatch.status).toBe(403);

    // 4. GET /api/debrief/[sessionId] remains readable (200) and reports activeAssessmentLock!
    const readWhileLocked = await debriefSessionGet(
      new Request(`${APP_ORIGIN}/api/debrief/${debrief.session.id}`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ sessionId: debrief.session.id }) }
    );
    expect(readWhileLocked.status).toBe(200);
    const readLockedBody = (await readWhileLocked.json()) as DebriefSessionApiResponse;
    expect(readLockedBody.activeAssessmentLock?.attemptId).toBe(newAttemptId);

    // 5. Stop endpoint works cleanly on Debrief session
    const stopRes = await tutorStopPost(
      new Request(`${APP_ORIGIN}/api/tutor/stop`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ sessionId: debrief.session.id }),
      })
    );
    expect(stopRes.status).toBe(200);

    // 6. Abandon active attempt -> Debrief unlocks immediately!
    const abandonNew = await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${newAttemptId}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId: newAttemptId }) }
    );
    expect(abandonNew.status).toBe(200);

    const unlockedOpen = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: attempt.attemptId }),
      })
    );
    expect(unlockedOpen.status).toBe(200);
  });

  it.each([
    {
      name: 'opens a directly requested ConfigInspector from pinned official evidence',
      id: 'direct',
      text: 'Open a ConfigInspector to practice deterministic PreToolUse hooks.',
      searchFirst: false,
    },
    {
      name: 'preserves an explicit lookup before the requested Drill within the live cumulative input budget',
      id: 'lookup',
      text: 'Look up the official hooks docs, then start an ungraded ConceptCheck on PreToolUse and PostToolUse.',
      searchFirst: true,
    },
  ])('$name', async ({ id, text, searchFirst }) => {
    const token = mintTestSessionToken({ workosUserId: 'wos_t34_budgeted_drill_' + id });
    const attempt = await startAttempt(token);
    await submitAttempt(token, attempt.attemptId);

    const pinecone = createInMemoryPineconeAdapter(V1_OFFICIAL_CHUNKS, { namespace: NAMESPACE_V1 });
    const requestedSymbols: Array<string[] | undefined> = [];
    setPineconeAdapter({
      ...pinecone,
      searchDocs: async (params) => {
        requestedSymbols.push(params.symbols);
        const result = await pinecone.searchDocs(params);
        return {
          ...result,
          chunks: V1_OFFICIAL_CHUNKS.flatMap((chunk) =>
            Array.from({ length: 4 }, (_, chunkIndex) => ({
              ...chunk,
              id: chunk.id + '_' + chunkIndex,
              chunkIndex,
              chunkCount: 4,
              chunkText: chunk.chunkText + ' Verified tool policy detail.'.repeat(15) + ' SEARCH_EXCERPT_END',
            }))
          ),
        };
      },
    });

    const debriefResponse = await debriefPost(new Request(`${APP_ORIGIN}/api/debrief`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader(token),
        Origin: APP_ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ attemptId: attempt.attemptId }),
    }));
    expect(debriefResponse.status).toBe(200);
    const debrief = (await debriefResponse.json()) as DebriefSessionApiResponse;
    const sessionId = debrief.session.id;
    await dbQuery(
      `INSERT INTO messages (session_id, seq, role, message_text)
       SELECT $1, seq, role, jsonb_build_object(
         'id', 'archive_' || seq, 'role', role,
         'parts', jsonb_build_array(jsonb_build_object('type', 'text', 'text', $2::text))
       )::text
       FROM (SELECT seq, CASE WHEN seq % 2 = 1 THEN 'user' ELSE 'assistant' END AS role
             FROM generate_series(1, 16) AS seq) AS archive`,
      [sessionId, 'Archived discussion about enforcing tool guardrails and retry trade-offs. '.repeat(40)]
    );

    const payloads: Array<{
      model: string;
      reasoning_effort: string;
      tool_choice: string;
      messages: Array<{ role: string; content: unknown }>;
      tools?: Array<{ function: { name: string } }>;
    }> = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const payload = JSON.parse(String(init?.body ?? '{}')) as typeof payloads[number];
        payloads.push(payload);
        const tools = payload.tools?.map((entry) => entry.function.name) ?? [];
        if (!searchFirst && payloads.length === 1 && tools.includes('open_config_inspector')) {
          return makeToolCallsSse([{
            id: 'budget_config',
            name: 'open_config_inspector',
            args: {
              surfaceId: 'stage_direct_hook_policy',
              title: 'Deterministic Hook Policy',
              configFormat: 'hooks_json',
              tabs: [{
                id: 'hooks',
                label: 'hooks.json',
                path: '.claude/hooks.json',
                format: 'hooks_json',
                content: '{"hooks":{"PreToolUse":[{"matcher":"process_refund","hooks":[{"type":"command","command":"node guard.js"}]}]}}',
              }],
              citations: [1],
            },
          }], 12_450);
        }
        if (searchFirst && payloads.length === 1 && tools.includes('search_docs')) {
          return makeToolCallsSse([
            { id: 'budget_search', name: 'search_docs', args: { query: 'PreToolUse hooks', symbols: 'PreToolUse' } },
            { id: 'redundant_search', name: 'search_docs', args: { query: 'PreToolUse hooks', symbols: ['PreToolUse'] } },
          ], 12_450);
        }
        if (searchFirst && payloads.length === 2 && tools.includes('open_concept_check')) {
          return makeToolCallsSse([{
            id: 'budget_drill',
            name: 'open_concept_check',
            args: {
              checkId: 'budget_drill_guardrail',
              prompt: 'Which hook intercepts a tool before it runs?',
              options: [{ id: 'a', label: 'PreToolUse' }, { id: 'b', label: 'PostToolUse' }],
              answerKey: 'a',
              rationale: 'BUDGET_DRILL_SERVER_ONLY_RATIONALE',
              citationIndices: [1],
            },
          }], 8_610);
        }
        return makeTextSse('The PreToolUse hook gates the tool before execution [1].', undefined, 8_420);
      },
    });

    const response = await tutorPost(new Request(`${APP_ORIGIN}/api/tutor`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader(token),
        Origin: APP_ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sessionId,
        logicalTurnId: 'lt_budgeted_drill',
        messages: [{
          id: 'msg_budgeted_drill',
          role: 'user',
          parts: [{ type: 'text', text }],
        }],
      }),
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get('X-Introspect-Reasoning-Effort')).toBe('low');
    const stream = await response.text();
    expect(requestedSymbols).toEqual(searchFirst ? [['PreToolUse']] : []);
    const offeredSets = payloads.map(({ tools }) => tools?.map((tool) => tool.function.name) ?? []);
    if (searchFirst) {
      expect(offeredSets[0]).toContain('search_docs');
      expect(offeredSets[1]).toContain('open_concept_check');
      expect(offeredSets[1]).not.toContain('search_docs');
      expect(offeredSets.at(-1)).toEqual([]);
    } else {
      expect(offeredSets[0]).toContain('open_config_inspector');
    }
    for (const payload of payloads) {
      expect(payload.model).toBe(LITHOSAI_MODEL_ID);
      expect(payload.reasoning_effort).toBe('low');
      expect(payload.tool_choice).toBe('auto');
      expect(payload.messages[0]).toEqual(payloads[0].messages[0]);
    }
    const finalPrompt = JSON.stringify(payloads.at(-1)?.messages);
    expect(finalPrompt).toContain('[1]');
    if (searchFirst) {
      expect(JSON.stringify(payloads.at(-1)?.messages.slice(1))).toContain('hookSpecificOutput');
      // Search results reach the Tutor uncut.
      expect(finalPrompt).toContain('SEARCH_EXCERPT_END');
    }
    expect(stream).toContain(searchFirst ? '"widgetKind":"concept_check"' : '"widgetKind":"config_inspector"');
    expect(stream).toContain('The PreToolUse hook gates the tool before execution [1].');
    const persistedCitations = await dbQuery<{ index: number }>(
      'SELECT citation_index AS index FROM citations WHERE session_id = $1 AND citation_index = 1',
      [sessionId]
    );
    expect(persistedCitations.rows).toEqual([{ index: 1 }]);
    expect(stream).toContain('"status":"completed"');
    expect(stream).not.toContain('BUDGET_DRILL_SERVER_ONLY_RATIONALE');
    const turn = await dbQuery<{ status: string; input_tokens: number }>(
      "SELECT status, input_tokens FROM turns WHERE session_id = $1 AND logical_turn_id = 'lt_budgeted_drill'",
      [sessionId]
    );
    expect(turn.rows[0]).toEqual({ status: 'completed', input_tokens: searchFirst ? 29_480 : 20_870 });
  });

  it('protects server-built DebriefSummary from non-allowlisted patch_widget mutations, blocks unsolicited widgets on pure search_docs lookup, supports non-duplicating incomplete-length retry, and pins first-time post-cutover Debriefs to v1', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(V1_OFFICIAL_CHUNKS, { namespace: NAMESPACE_V1 }));

    const learner = await upsertLearnerByWorkOsUserId('wos_t34_edge', 't34-edge@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });

    // Submit attempt under V1, then activate V2 BEFORE opening Debrief for the first time
    const attempt = await startAttempt(token, 'tt-1-3-end');
    const correctByItem = await loadCorrectOptionByItemId(RELEASE_V1);
    const refundItem = attempt.items.find((i) => i.itemId === 'item_tt_d1_t3_01_v1')!;
    for (const item of attempt.items) {
      const correctOpt = correctByItem.get(item.itemId)!;
      const pick =
        item.itemId === 'item_tt_d1_t3_01_v1'
          ? item.options.find((o) => o.optionId !== correctOpt)!.optionId
          : correctOpt;
      await saveAnswer(token, attempt.attemptId, item.itemPosition, pick, false, 1);
    }
    await submitAttempt(token, attempt.attemptId);

    // Cutover to V2 BEFORE first Debrief creation
    await activateRelease({
      releaseId: RELEASE_V2,
      namespace: NAMESPACE_V2,
      actor: 't34-edge-cutover',
      databaseUrl: db.connectionString,
    });

    const openPostCutover = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          attemptId: attempt.attemptId,
          focusItemPosition: refundItem.itemPosition,
        }),
      })
    );
    expect(openPostCutover.status).toBe(200);
    const debrief = (await openPostCutover.json()) as DebriefSessionApiResponse;
    expect(debrief.session.pinnedContentReleaseId).toBe(RELEASE_V1);
    expect(debrief.focusedItem?.stemMarkdown).toContain('autonomous refunds above $500');
    expect(debrief.focusedItem?.stemMarkdown).not.toContain('V2_MUTATED_STEM');

    // 1. patch_widget: reject non-allowlisted score override, allow tutorAnnotation on DebriefSummary
    let patchStep = 0;
    const capturedToolResults: string[] = [];
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages?: Array<{ role?: string; content?: unknown }>;
        };
        for (const m of body.messages ?? []) {
          if (m.role === 'tool') {
            capturedToolResults.push(
              typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
            );
          }
        }
        patchStep += 1;
        if (patchStep === 1) {
          return makeToolCallsSse([
            {
              id: 'call_bad_patch',
              name: 'patch_widget',
              args: {
                surfaceId: DEBRIEF_SUMMARY_SURFACE_ID,
                patch: { overallScore: { accuracyPct: 100 } },
              },
            },
            {
              id: 'call_good_patch',
              name: 'patch_widget',
              args: {
                surfaceId: DEBRIEF_SUMMARY_SURFACE_ID,
                tutorAnnotation: 'Focus on Task Statement 1.5 PreToolUse denial semantics.',
              },
            },
          ]);
        }
        return makeTextSse('Annotated your Debrief Summary cleanly [1].');
      },
    });

    const patchTurn = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: debrief.session.id,
          logicalTurnId: 'lt_edge_patch_1',
          messages: [
            {
              id: 'm_ep_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Add a short note on what to focus on first.' }],
            },
          ],
        }),
      })
    );
    expect(patchTurn.status).toBe(200);
    await patchTurn.text();
    expect(capturedToolResults.some((t) => t.includes('policyRejected'))).toBe(true);

    const afterPatch = (await (
      await debriefSessionGet(
        new Request(`${APP_ORIGIN}/api/debrief/${debrief.session.id}`, {
          headers: { Cookie: cookieHeader(token) },
        }),
        { params: Promise.resolve({ sessionId: debrief.session.id }) }
      )
    ).json()) as DebriefSessionApiResponse;
    const summaryAfter = afterPatch.surfaces.find(
      (s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID
    )!;
    expect(
      (summaryAfter.state?.overallScore as { accuracyPct: number }).accuracyPct
    ).toBe(83.33);
    expect(summaryAfter.state?.tutorAnnotation).toBe(
      'Focus on Task Statement 1.5 PreToolUse denial semantics.'
    );

    // 2. Pure search_docs lookup blocks unsolicited widgets in Debrief
    let lookupStep = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        lookupStep += 1;
        if (lookupStep === 1) {
          return makeToolCallsSse([
            {
              id: 'call_pure_lookup',
              name: 'search_docs',
              args: { query: 'PreToolUse CLI flag documentation' },
            },
          ]);
        }
        return makeTextSse([
          'PreToolUse hooks return permissionDecision deny in official docs [1].',
          ' Unverified [spec](ht', 'TPS:/', '/unverified.example/spec).',
          ' Another PreToolUse URL: h', 'ttp://other.example', '[2]', '. Keep this path  ',
        ]);
      },
    });

    const lookupTurn = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: debrief.session.id,
          logicalTurnId: 'lt_edge_lookup_1',
          messages: [
            {
              id: 'm_el_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Look up official documentation for PreToolUse.' }],
            },
          ],
        }),
      })
    );
    expect(lookupTurn.status).toBe(200);
    const lookupSse = await lookupTurn.text();
    expect(lookupSse).not.toContain('data-a2ui');
    const lookupText = lookupSse.split('\n')
      .filter((line) => line.startsWith('data: {'))
      .map((line) => JSON.parse(line.slice(6)))
      .filter((chunk) => chunk.type === 'text-delta')
      .map((chunk) => chunk.delta)
      .join('');
    expect(lookupText).toContain('official docs [1].');
    expect(lookupText).toContain('[2]. Keep this path  ');
    expect(lookupText).not.toMatch(/https?:\/\/|unverified\.example|other\.example/i);
    const storedLookup = (await listTutorSessionMessages(debrief.session.id))
      .filter((row) => row.role === 'assistant').at(-1);
    expect(storedLookup?.message.parts).toContainEqual({ type: 'text', text: lookupText });

    // 3. Incomplete-length reply -> retry same logicalTurnId without duplicating user message!
    let retryAttempt = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        retryAttempt += 1;
        if (retryAttempt === 1) {
          return buildSse([
            {
              id: 'chatcmpl_trunc',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [
                { index: 0, delta: { role: 'assistant', content: 'Partial...' }, finish_reason: null },
              ],
            },
            {
              id: 'chatcmpl_trunc',
              object: 'chat.completion.chunk',
              created: 1766448000,
              model: LITHOSAI_MODEL_ID,
              choices: [{ index: 0, delta: {}, finish_reason: 'length' }],
              usage: { prompt_tokens: 300, completion_tokens: 16_384, total_tokens: 16_684 },
            },
          ]);
        }
        return makeTextSse('Complete retry answer on PreToolUse hooks [1].');
      },
    });

    const truncTurn = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: debrief.session.id,
          logicalTurnId: 'lt_edge_retry_1',
          messages: [
            {
              id: 'm_er_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Summarize the refund cap mistake briefly.' }],
            },
          ],
        }),
      })
    );
    expect(truncTurn.status).toBe(200);
    await truncTurn.text();

    const retryTurn = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: debrief.session.id,
          logicalTurnId: 'lt_edge_retry_1',
          retry: true,
          messages: [],
        }),
      })
    );
    expect(retryTurn.status).toBe(200);
    const retrySse = await retryTurn.text();
    expect(retrySse).toContain('Complete retry answer on PreToolUse hooks [1].');

    // Verify user message for lt_edge_retry_1 was stored EXACTLY ONCE!
    const retryUserMsgs = await dbQuery<{ count: string }>(
      `SELECT count(*)::text AS count
         FROM messages
        WHERE session_id = $1
          AND role = 'user'
          AND message_text LIKE '%Summarize the refund cap mistake briefly.%'`,
      [debrief.session.id]
    );
    expect(Number(retryUserMsgs.rows[0].count)).toBe(1);
  });
});
