import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { POST as attemptAbandonPost } from '@/app/api/attempts/[attemptId]/abandon/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { GET as debriefSessionGet } from '@/app/api/debrief/[sessionId]/route';
import { GET as debriefStatusGet, POST as debriefPost } from '@/app/api/debrief/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { findForbiddenSecretKeyPath } from '@/lib/a2ui/redaction';
import { validateA2uiMessages } from '@/lib/a2ui/server-compiler';
import { estimateTokens } from '@/lib/ai/compaction';
import { LITHOSAI_MODEL_ID, TUTOR_MAX_INPUT_TOKENS } from '@/lib/ai/lithosai';
import type { ActiveAttemptDetailDTO } from '@/lib/assessments/types';
import { assertNoSecretFields } from '@/lib/content/projections';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import {
  DEBRIEF_SUMMARY_SURFACE_ID,
  MAX_MOCK_PRELOADED_ITEMS,
  MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE,
  buildMockDebriefExtraTools,
  loadAttemptItemForDebrief,
  loadDebriefSessionById,
  loadScenarioMissesForDebrief,
  type DebriefSessionApiResponse,
} from '@/lib/debrief';
import { computeLearnerMastery } from '@/lib/mastery';
import { getOpenReviewFlagsForLearner } from '@/lib/mocks/review-flags';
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
import {
  loadReleaseAnswerKeys,
  seedFullMockExamCourseRelease,
  type ItemKeyMeta,
} from '../mocks/mock-fixture';

const APP_ORIGIN = 'http://127.0.0.1:3204';
const RELEASE_V1 = 'rel-t36-mock-debrief-v1';
const NAMESPACE_V1 = 'ns-t36-mock-debrief-v1';
const RELEASE_V2 = 'rel-t36-mock-debrief-v2';
const NAMESPACE_V2 = 'ns-t36-mock-debrief-v2';

const OFFICIAL_CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/agent-loop#stop-reasons#000',
    score: 0.96,
    chunkText:
      'Inspect stop_reason explicitly (tool_use vs end_turn) to drive deterministic agentic loop termination instead of parsing assistant text.',
    headingPath: 'Claude Agent SDK > Agent Loop > Stop Reasons',
    sectionKey: 'agent-sdk/agent-loop#stop-reasons',
    docSlug: 'agent-sdk/agent-loop',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.1'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    symbols: ['stop_reason', 'tool_use', 'end_turn'],
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#stop-reasons',
    docTitle: 'Claude Agent SDK — Agent Loop',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
  {
    id: 'agent-sdk/hooks#outputs#000',
    score: 0.95,
    chunkText:
      'PreToolUse hooks return permissionDecision: "deny" inside hookSpecificOutput to deterministically enforce hard policy gates.',
    headingPath: 'Claude Agent SDK > Hooks > Outputs',
    sectionKey: 'agent-sdk/hooks#outputs',
    docSlug: 'agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.3'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    symbols: ['PreToolUse', 'permissionDecision'],
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
    docTitle: 'Claude Agent SDK — Hooks',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
  {
    id: 'agent-sdk/sessions#compaction#000',
    score: 0.93,
    chunkText:
      'Persist structured scratchpad summaries before session compaction so verified identifiers and open constraints survive long sessions.',
    headingPath: 'Claude Agent SDK > Sessions > Compaction',
    sectionKey: 'agent-sdk/sessions#compaction',
    docSlug: 'agent-sdk/sessions',
    sourcePortal: 'code_docs',
    examDomains: ['d5'],
    taskStatements: ['5.1', '5.2'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    symbols: ['compaction'],
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/sessions#compaction',
    docTitle: 'Claude Agent SDK — Sessions',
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

function makeTextSse(content: string, promptTokens = 410): Response {
  return buildSse([
    {
      id: 'chatcmpl_t36_txt',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_t36_txt',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: promptTokens, completion_tokens: 80, total_tokens: promptTokens + 80 },
    },
  ]);
}

function makeToolCallsSse(
  calls: Array<{ id: string; name: string; args: Record<string, unknown> }>,
  promptTokens = 420
): Response {
  return buildSse([
    {
      id: 'chatcmpl_t36_tc',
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
      id: 'chatcmpl_t36_tc',
      object: 'chat.completion.chunk',
      created: 1766448000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
      usage: { prompt_tokens: promptTokens, completion_tokens: 120, total_tokens: promptTokens + 120 },
    },
  ]);
}

async function startAttempt(
  token: string,
  formId: string
): Promise<ActiveAttemptDetailDTO> {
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

async function abandonAttempt(token: string, attemptId: string): Promise<void> {
  const res = await attemptAbandonPost(
    new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/abandon`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader(token),
        Origin: APP_ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ confirmed: true }),
    }),
    { params: Promise.resolve({ attemptId }) }
  );
  expect(res.status).toBe(200);
}

describe('Ticket #36 — Mock Exam Debrief Triage, Bounded Preload, Attempt-Scoped Loaders & Ungraded Drills (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let answerKeysV1: Map<string, ItemKeyMeta>;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t36_mock_debrief');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await seedFullMockExamCourseRelease({
      connectionString: db.connectionString,
      releaseId: RELEASE_V1,
      namespace: NAMESPACE_V1,
      activate: true,
    });
    await seedFullMockExamCourseRelease({
      connectionString: db.connectionString,
      releaseId: RELEASE_V2,
      namespace: NAMESPACE_V2,
      activate: false,
    });

    // Mutate Release V2 Scenario 4 & Item #58 so pinned-release continuity is provably verified
    await dbQuery(
      `UPDATE scenarios
          SET title = 'V2_MUTATED_SCENARIO_TITLE',
              body_markdown = 'V2_MUTATED_SCENARIO_BODY'
        WHERE content_release_id = $1 AND scenario_id = 'mock1_s4'`,
      [RELEASE_V2]
    );
    await dbQuery(
      `UPDATE items
          SET stem_markdown = 'V2_MUTATED_ITEM_58_STEM'
        WHERE content_release_id = $1 AND item_id = 'mock1_s4_q13'`,
      [RELEASE_V2]
    );

    answerKeysV1 = await loadReleaseAnswerKeys(db.connectionString, RELEASE_V1);
  });

  afterEach(async () => {
    resetAllTestAdapters();
    await dbQuery(
      `UPDATE active_release
          SET content_release_id = $1, pinecone_namespace = $2
        WHERE singleton_id = 1`,
      [RELEASE_V1, NAMESPACE_V1]
    );
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  it('builds 100% server-built Mock Exam DebriefSummary (First attempt & expired Practice) with 5-Domain breakdown, raised flags, top recurring gap cluster, remediation links, zero LLM calls, and valid A2UI commit', async () => {
    const clock = createFixedClock('2026-12-23T16:00:00.000Z');
    setServerClock(clock);
    setPineconeAdapter(createInMemoryPineconeAdapter(OFFICIAL_CHUNKS, { namespace: NAMESPACE_V1 }));
    // Throwing LithosAI adapter guarantees ZERO LLM calls during Debrief creation/assembly!
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        throw new Error('LithosAI must NEVER be called while opening Mock Exam Debrief!');
      },
    });

    const learner = await upsertLearnerByWorkOsUserId('wos_t36_summary', 't36-summary@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });

    // 1. First attempt on Mock Exam 1: miss ALL TS 1.1 & TS 1.3 items + Question 58 (pos 57, Scenario 4, flagged)
    const firstAttempt = await startAttempt(token, 'mock-exam-1');
    expect(firstAttempt.items).toHaveLength(60);

    for (const item of firstAttempt.items) {
      const key = answerKeysV1.get(item.itemId)!;
      const shouldMiss =
        key.primaryTaskStatementId === '1.1' ||
        key.primaryTaskStatementId === '1.3' ||
        item.itemPosition === 57;
      const pick = shouldMiss
        ? item.options.find((o) => o.optionId !== key.correctOptionId)!.optionId
        : key.correctOptionId;
      await saveAnswer(token, firstAttempt.attemptId, item.itemPosition, pick, item.itemPosition === 57, 1);
    }
    clock.advanceMs(900_000);
    await submitAttempt(token, firstAttempt.attemptId);

    // Before opting in: read-only GET /api/debrief?attemptId=... reports exists=false at $0
    const preStatus = await debriefStatusGet(
      new Request(`${APP_ORIGIN}/api/debrief?attemptId=${firstAttempt.attemptId}`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(preStatus.status).toBe(200);
    expect(await preStatus.json()).toEqual({ exists: false, sessionId: null });

    // Concurrent POST /api/debrief -> strictly 1-to-1 idempotent creation, ZERO LLM call!
    const [r1, r2] = await Promise.all([
      debriefPost(
        new Request(`${APP_ORIGIN}/api/debrief`, {
          method: 'POST',
          headers: {
            Cookie: cookieHeader(token),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ attemptId: firstAttempt.attemptId }),
        })
      ),
      debriefPost(
        new Request(`${APP_ORIGIN}/api/debrief`, {
          method: 'POST',
          headers: {
            Cookie: cookieHeader(token),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ attemptId: firstAttempt.attemptId }),
        })
      ),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);

    const d1 = (await r1.json()) as DebriefSessionApiResponse;
    const d2 = (await r2.json()) as DebriefSessionApiResponse;
    expect(d1.session.id).toBe(d2.session.id);
    expect(d1.session.formKind).toBe('mock_exam');
    expect(d1.debriefSummary.ungradedDrillsNote).toBe(MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE);

    const mockSummary = d1.debriefSummary.mockSummary!;
    expect(mockSummary).toBeDefined();
    expect(mockSummary.attemptKind).toBe('first_attempt');
    expect(mockSummary.isFirstAttempt).toBe(true);
    expect(mockSummary.isPractice).toBe(false);
    expect(mockSummary.autoSubmittedOnExpiry).toBe(false);

    // 5-Exam Domain breakdown + 4-Scenario breakdown
    expect(mockSummary.domainBreakdown.map((d) => d.domainId)).toEqual(['d1', 'd2', 'd3', 'd4', 'd5']);
    expect(mockSummary.domainBreakdown.find((d) => d.domainId === 'd1')?.belowThreshold).toBe(true);
    expect(mockSummary.scenarioBreakdown).toHaveLength(4);

    // Raised review suggestions include TS 1.1 & TS 1.3 with Topic study links
    const raisedIds = mockSummary.reviewSuggestionsRaised.map((ev) => ev.taskStatementId);
    expect(raisedIds).toContain('1.1');
    expect(raisedIds).toContain('1.3');
    expect(
      mockSummary.reviewSuggestionsRaised.find((ev) => ev.taskStatementId === '1.1')?.topicHref
    ).toBe('/topics/topic-1-1');

    // Top recurring gap cluster identifies TS 1.1 & TS 1.3 and bounds preloaded items <= 6!
    expect(mockSummary.topGapCluster).not.toBeNull();
    const clusterTsIds = mockSummary.topGapCluster!.taskStatements.map((t) => t.taskStatementId);
    expect(clusterTsIds).toEqual(expect.arrayContaining(['1.1', '1.3']));
    expect(mockSummary.preloadedItemPositions.length).toBeLessThanOrEqual(MAX_MOCK_PRELOADED_ITEMS);
    expect(mockSummary.lazyLoadAvailableCount).toBe(60 - mockSummary.preloadedItemPositions.length);
    // Question 58 (pos 57, TS 5.1) is NOT in the top gap cluster preload!
    expect(mockSummary.preloadedItemPositions).not.toContain(57);

    // Recommended remediation Lessons target the top gap cluster first!
    expect(d1.debriefSummary.recommendedLessons.length).toBeGreaterThanOrEqual(1);
    expect(d1.debriefSummary.recommendedLessons[0].topicId).toBe('topic-1-1');
    expect(d1.debriefSummary.recommendedLessons[0].href).toBe('/lessons/topic-1-1-lesson-1');

    // Server-built DebriefSummary surface passes A2UI RendererState.commit + zero secret leaks!
    const summarySurface = d1.surfaces.find((s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID)!;
    expect(summarySurface).toBeDefined();
    expect(summarySurface.widgetKind).toBe('debrief_summary');
    expect(findForbiddenSecretKeyPath(summarySurface)).toBeNull();
    expect(() => validateA2uiMessages([summarySurface.createSurfaceMessage])).not.toThrow();

    // 2. Second attempt (Practice retake) auto-expired after 120m -> opens cleanly with Practice + expiry metadata!
    const practiceAttempt = await startAttempt(token, 'mock-exam-1');
    const q0 = practiceAttempt.items[0];
    await saveAnswer(
      token,
      practiceAttempt.attemptId,
      0,
      answerKeysV1.get(q0.itemId)!.correctOptionId,
      false,
      1
    );
    // Advance clock past 120 minutes -> lazy expiry finalizes practice attempt automatically!
    clock.advanceMs(7_205_000);
    // Re-mint test session token at the advanced clock time so cookie TTL stays valid
    const freshToken = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
    });

    const practiceDebriefRes = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(freshToken),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: practiceAttempt.attemptId }),
      })
    );
    expect(practiceDebriefRes.status).toBe(200);
    const practiceDebrief = (await practiceDebriefRes.json()) as DebriefSessionApiResponse;
    expect(practiceDebrief.session.id).not.toBe(d1.session.id);
    expect(practiceDebrief.debriefSummary.status).toBe('expired');
    expect(practiceDebrief.debriefSummary.mockSummary?.attemptKind).toBe('practice');
    expect(practiceDebrief.debriefSummary.mockSummary?.isPractice).toBe(true);
    expect(practiceDebrief.debriefSummary.mockSummary?.autoSubmittedOnExpiry).toBe(true);
    expect(practiceDebrief.debriefSummary.mockSummary?.reviewSuggestionsRaised).toEqual([]);
    expect(practiceDebrief.debriefSummary.mockSummary?.reviewSuggestionsCleared).toEqual([]);
  });

  it('bounds prompt budget on a 0/60 (60 missed) Mock Exam, lazily loads Question 58 & Scenario 4 via load_attempt_item / load_scenario_misses, and preserves pinned V1 content after a V1 -> V2 release cutover', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(OFFICIAL_CHUNKS, { namespace: NAMESPACE_V1 }));

    const learner = await upsertLearnerByWorkOsUserId('wos_t36_lazy', 't36-lazy@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });

    // Submit 0/60 (worst-case 60 misses!) so we prove 60 items are NEVER stuffed into the system prompt!
    const attempt = await startAttempt(token, 'mock-exam-1');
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
    expect(debrief.debriefSummary.overallScore.missedCount).toBe(60);
    expect(debrief.debriefSummary.mockSummary?.preloadedItemPositions).toHaveLength(
      MAX_MOCK_PRELOADED_ITEMS
    );
    expect(debrief.debriefSummary.mockSummary?.preloadedItemPositions).not.toContain(57);

    // Cut over active Content Release to V2 (where Scenario 4 & Item #58 were mutated!)
    await dbQuery(
      `UPDATE active_release
          SET content_release_id = $1, pinecone_namespace = $2
        WHERE singleton_id = 1`,
      [RELEASE_V2, NAMESPACE_V2]
    );

    const capturedSystemPrompts: string[] = [];
    const capturedToolNames: string[][] = [];
    const capturedToolOutputs: Array<Record<string, unknown>> = [];
    let step = 0;

    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown; tool_call_id?: string }>;
          tools?: Array<{ function?: { name?: string } }>;
        };
        const sys = body.messages.find((m) => m.role === 'system');
        capturedSystemPrompts.push(
          typeof sys?.content === 'string' ? sys.content : JSON.stringify(sys?.content)
        );
        capturedToolNames.push(
          (body.tools ?? []).map((t) => t.function?.name ?? '').filter(Boolean)
        );

        for (const msg of body.messages) {
          if (msg.role === 'tool' && typeof msg.content === 'string') {
            try {
              capturedToolOutputs.push(JSON.parse(msg.content) as Record<string, unknown>);
            } catch {
              // ignore non-json
            }
          }
        }

        step += 1;
        if (step === 1) {
          return makeToolCallsSse([
            {
              id: 'call_load_q58',
              name: 'load_attempt_item',
              args: { questionNumber: 58 },
            },
            {
              id: 'call_load_s4',
              name: 'load_scenario_misses',
              args: { scenarioNumber: 4 },
            },
          ], 13_000);
        }
        return makeTextSse(
          'Loaded Question 58 and all 15 misses in Scenario 4 from your pinned V1 attempt [1].',
          13_000
        );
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
          sessionId: debrief.session.id,
          logicalTurnId: 'lt_t36_lazy_1',
          messages: [
            {
              id: 'm_lazy_1',
              role: 'user',
              parts: [
                {
                  type: 'text',
                  text: 'Load Question 58 and my Scenario 4 misses from this attempt.',
                },
              ],
            },
          ],
        }),
      })
    );
    expect(turnRes.status).toBe(200);
    const sseText = await turnRes.text();
    expect(sseText).toContain('Loaded Question 58 and all 15 misses in Scenario 4');
    expect(sseText).toContain('"status":"completed"');
    expect(sseText).toContain('"inputTokens":26000');

    // 1. Prompt budget & prefix-caching invariants
    expect(capturedSystemPrompts.length).toBeGreaterThanOrEqual(2);
    expect(capturedSystemPrompts[0]).toBe(capturedSystemPrompts[1]);
    const sysTokens = estimateTokens(capturedSystemPrompts[0]);
    expect(sysTokens).toBeLessThan(8_000);
    expect(sysTokens).toBeLessThan(TUTOR_MAX_INPUT_TOKENS / 3);
    // Question 58 (mock1_s4_q13) was NOT stuffed into the initial system prompt!
    expect(capturedSystemPrompts[0]).not.toContain('mock1_s4_q13');
    // Compact 5-domain & 4-scenario triage IS present in system prompt!
    expect(capturedSystemPrompts[0]).toContain('5-Exam Domain Breakdown');
    expect(capturedSystemPrompts[0]).toContain('mock1_s4');

    // 2. Registered tools include lazy loaders + remedial Drills, NEVER open_debrief_summary or advance_beat!
    expect(capturedToolNames[0]).toEqual(
      expect.arrayContaining([
        'search_docs',
        'open_concept_check',
        'open_config_inspector',
        'open_architecture_diagram',
        'patch_widget',
        'load_attempt_item',
        'load_scenario_misses',
      ])
    );
    expect(capturedToolNames[0]).not.toContain('open_debrief_summary');
    expect(capturedToolNames[0]).not.toContain('advance_beat');
    expect(capturedToolNames[0]).not.toContain('open_simulation_lab');
    expect(capturedToolNames[0]).not.toContain('open_scenario_walkthrough');

    // 3. Lazy-loaded outputs returned EXACT pinned V1 content (NOT mutated V2!)
    const itemOut = capturedToolOutputs.find(
      (o) => o.ok === true && typeof o.item === 'object' && o.item !== null
    ) as
      | {
          ok: true;
          pinnedContentReleaseId: string;
          item: {
            itemPosition: number;
            questionNumber: number;
            itemId: string;
            stemMarkdown: string;
            explanationSummary: string;
            options: Array<{ rationale: string; isCorrect: boolean }>;
            sourceRefs: Array<{ url: string }>;
          };
          scenario: { scenarioId: string; title: string; bodyMarkdown: string };
        }
      | undefined;
    expect(itemOut).toBeDefined();
    expect(itemOut!.pinnedContentReleaseId).toBe(RELEASE_V1);
    expect(itemOut!.item.itemPosition).toBe(57);
    expect(itemOut!.item.questionNumber).toBe(58);
    expect(itemOut!.item.itemId).toBe('mock1_s4_q13');
    expect(itemOut!.item.stemMarkdown).toContain('Mock 1 · Scenario 4 · Item 13');
    expect(itemOut!.item.stemMarkdown).not.toContain('V2_MUTATED_ITEM_58_STEM');
    expect(itemOut!.item.options.some((o) => o.isCorrect && o.rationale.includes('Correct:'))).toBe(
      true
    );
    expect(itemOut!.item.sourceRefs.length).toBeGreaterThanOrEqual(1);
    expect(itemOut!.scenario.scenarioId).toBe('mock1_s4');
    expect(itemOut!.scenario.title).not.toContain('V2_MUTATED_SCENARIO_TITLE');
    expect(itemOut!.scenario.bodyMarkdown).not.toContain('V2_MUTATED_SCENARIO_BODY');

    const scenarioOut = capturedToolOutputs.find(
      (o) => o.ok === true && Array.isArray(o.missedItems)
    ) as
      | {
          ok: true;
          pinnedContentReleaseId: string;
          scenario: { scenarioId: string; scenarioNumber: number; title: string };
          score: { correctCount: number; totalCount: number; missedCount: number };
          missedItems: Array<{ itemPosition: number; questionNumber: number; explanationExcerpt: string }>;
          verifiedCitations: Array<{ handle: string }>;
          itemDetails: string;
        }
      | undefined;
    expect(scenarioOut).toBeDefined();
    expect(scenarioOut!.pinnedContentReleaseId).toBe(RELEASE_V1);
    expect(scenarioOut!.scenario.scenarioId).toBe('mock1_s4');
    expect(scenarioOut!.scenario.scenarioNumber).toBe(4);
    expect(scenarioOut!.scenario.title).not.toContain('V2_MUTATED_SCENARIO_TITLE');
    expect(scenarioOut!.score).toMatchObject({ correctCount: 0, totalCount: 15, missedCount: 15 });
    expect(scenarioOut!.missedItems).toHaveLength(15);
    expect(scenarioOut!.missedItems.map((item) => item.questionNumber)).toEqual(
      Array.from({ length: 15 }, (_, index) => 46 + index)
    );
    expect(scenarioOut!.missedItems.every((item) => item.explanationExcerpt.length > 0)).toBe(true);
    expect(scenarioOut!.missedItems[0]).not.toHaveProperty('options');
    expect(scenarioOut!.verifiedCitations.length).toBeGreaterThan(0);
    expect(scenarioOut!.verifiedCitations.every((citation) => /^\[\d+\]$/.test(citation.handle))).toBe(true);
    expect(scenarioOut!.itemDetails).toContain('load_attempt_item');

    // 4. A stopped turn's lazy loader must not save citations, and must tell the engine to abort
    const loaded = await loadDebriefSessionById({
      learnerId: learner.id,
      sessionId: debrief.session.id,
    });
    if (!loaded.ok) throw new Error(loaded.message);
    await dbQuery(`DELETE FROM citations WHERE session_id = $1`, [debrief.session.id]);
    let fencedCalls = 0;
    const tools = buildMockDebriefExtraTools(loaded.context, {
      resolvedNamespace: NAMESPACE_V1,
      fencedTurn: { turnId: 'turn_stopped', expectedGeneration: 1, learnerId: learner.id },
      onTurnFenced: () => {
        fencedCalls += 1;
      },
    });
    await expect(
      tools.load_attempt_item.execute!({ questionNumber: 58 }, { toolCallId: 'c', messages: [] } as never)
    ).rejects.toMatchObject({ code: 'TURN_FENCED' });
    expect(fencedCalls).toBe(1);
    const saved = await dbQuery(`SELECT 1 FROM citations WHERE session_id = $1`, [debrief.session.id]);
    expect(saved.rowCount).toBe(0);
  });

  it('gives lazily loaded questions their step links, and still loads them without the 0018 column', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_t36_steps', 't36-steps@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });
    const attempt = await startAttempt(token, 'mock-exam-1');
    await submitAttempt(token, attempt.attemptId);
    const lessonRes = await dbQuery<{ lesson_id: string; beat_id: string }>(
      `SELECT lesson_id, blueprint_json->'teaching_beats'->0->>'beat_id' AS beat_id
         FROM lessons
        WHERE content_release_id = $1
          AND blueprint_json->'teaching_beats'->0->>'beat_id' IS NOT NULL
        ORDER BY lesson_id LIMIT 1`,
      [RELEASE_V1]
    );
    const step = lessonRes.rows[0];
    await dbQuery(
      `UPDATE items SET teaching_steps_json = jsonb_build_array($2::jsonb)
        WHERE content_release_id = $1 AND item_id = 'mock1_s4_q13'`,
      [RELEASE_V1, JSON.stringify(step)]
    );
    const bound = { learnerId: learner.id, boundAttemptId: attempt.attemptId };
    const load = async () => {
      const byNumber = await loadAttemptItemForDebrief({ ...bound, questionNumber: 58 });
      const byId = await loadAttemptItemForDebrief({ ...bound, itemId: 'mock1_s4_q13' });
      const misses = await loadScenarioMissesForDebrief({ ...bound, scenarioNumber: 4 });
      if (!byNumber.ok || !byId.ok || !misses.ok) throw new Error('loader failed');
      expect(misses.missedItems).toHaveLength(15);
      return [byNumber.item, byId.item, misses.missedItems.find((i) => i.questionNumber === 58)!];
    };

    const href = `/lessons/${step.lesson_id}?beat=${step.beat_id}`;
    for (const item of await load()) {
      expect(item.teachingSteps?.map((s) => s.href)).toEqual([href]);
    }

    await dbQuery(`ALTER TABLE items RENAME COLUMN teaching_steps_json TO teaching_steps_json_off`);
    try {
      for (const item of await load()) expect(item).not.toHaveProperty('teachingSteps');
    } finally {
      await dbQuery(`ALTER TABLE items RENAME COLUMN teaching_steps_json_off TO teaching_steps_json`);
    }
  });

  it('strictly enforces ownership and submitted/expired status on load_attempt_item & load_scenario_misses (rejecting cross-learner, cross-attempt override, in_progress, and abandoned attempts with zero data leaked)', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(OFFICIAL_CHUNKS, { namespace: NAMESPACE_V1 }));

    const learnerA = await upsertLearnerByWorkOsUserId('wos_t36_sec_a', 't36-sec-a@example.com');
    const learnerB = await upsertLearnerByWorkOsUserId('wos_t36_sec_b', 't36-sec-b@example.com');
    const tokenA = mintTestSessionToken({ workosUserId: learnerA.workosUserId, email: learnerA.email });
    const tokenB = mintTestSessionToken({ workosUserId: learnerB.workosUserId, email: learnerB.email });

    // Learner A submitted Mock 1
    const subA = await startAttempt(tokenA, 'mock-exam-1');
    await submitAttempt(tokenA, subA.attemptId);

    // Learner A abandoned Mock 2
    const abandA = await startAttempt(tokenA, 'mock-exam-2');
    await abandonAttempt(tokenA, abandA.attemptId);

    // Learner B submitted Mock 1
    const subB = await startAttempt(tokenB, 'mock-exam-1');
    await submitAttempt(tokenB, subB.attemptId);

    // Open Debrief for Learner A on subA BEFORE starting an in_progress Mock 3
    const openA = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: subA.attemptId }),
      })
    );
    expect(openA.status).toBe(200);
    const debriefA = (await openA.json()) as DebriefSessionApiResponse;

    // Learner A starts Mock 3 -> remains in_progress!
    const inProgA = await startAttempt(tokenA, 'mock-exam-3');

    // A. Direct server helper security checks:
    // 1. Cross-attempt override -> 403 attempt_scope_mismatch
    const overrideItem = await loadAttemptItemForDebrief({
      learnerId: learnerA.id,
      boundAttemptId: subA.attemptId,
      requestedAttemptId: subB.attemptId,
      questionNumber: 1,
    });
    expect(overrideItem).toMatchObject({ ok: false, status: 403, error: 'attempt_scope_mismatch' });
    assertNoSecretFields(overrideItem, 'loadAttemptItem cross-attempt override');

    const overrideScenario = await loadScenarioMissesForDebrief({
      learnerId: learnerA.id,
      boundAttemptId: subA.attemptId,
      requestedAttemptId: inProgA.attemptId,
      scenarioNumber: 1,
    });
    expect(overrideScenario).toMatchObject({
      ok: false,
      status: 403,
      error: 'attempt_scope_mismatch',
    });
    assertNoSecretFields(overrideScenario, 'loadScenarioMisses cross-attempt override');

    // 2. Another learner's submitted attempt -> 404 attempt_not_found
    const crossLearnerItem = await loadAttemptItemForDebrief({
      learnerId: learnerB.id,
      boundAttemptId: subA.attemptId,
      questionNumber: 1,
    });
    expect(crossLearnerItem).toMatchObject({ ok: false, status: 404, error: 'attempt_not_found' });
    assertNoSecretFields(crossLearnerItem, 'loadAttemptItem cross-learner');

    const crossLearnerScenario = await loadScenarioMissesForDebrief({
      learnerId: learnerB.id,
      boundAttemptId: subA.attemptId,
      scenarioNumber: 1,
    });
    expect(crossLearnerScenario).toMatchObject({
      ok: false,
      status: 404,
      error: 'attempt_not_found',
    });

    // 3. Learner's own in_progress attempt -> 409 attempt_in_progress
    const inProgItem = await loadAttemptItemForDebrief({
      learnerId: learnerA.id,
      boundAttemptId: inProgA.attemptId,
      questionNumber: 1,
    });
    expect(inProgItem).toMatchObject({ ok: false, status: 409, error: 'attempt_in_progress' });
    assertNoSecretFields(inProgItem, 'loadAttemptItem in_progress');

    const inProgScenario = await loadScenarioMissesForDebrief({
      learnerId: learnerA.id,
      boundAttemptId: inProgA.attemptId,
      scenarioNumber: 1,
    });
    expect(inProgScenario).toMatchObject({
      ok: false,
      status: 409,
      error: 'attempt_in_progress',
    });

    // 4. Learner's own abandoned attempt -> 403 attempt_abandoned
    const abandItem = await loadAttemptItemForDebrief({
      learnerId: learnerA.id,
      boundAttemptId: abandA.attemptId,
      questionNumber: 1,
    });
    expect(abandItem).toMatchObject({ ok: false, status: 403, error: 'attempt_abandoned' });
    assertNoSecretFields(abandItem, 'loadAttemptItem abandoned');

    const abandScenario = await loadScenarioMissesForDebrief({
      learnerId: learnerA.id,
      boundAttemptId: abandA.attemptId,
      scenarioNumber: 1,
    });
    expect(abandScenario).toMatchObject({ ok: false, status: 403, error: 'attempt_abandoned' });

    // Abandon inProgA so we can run a live Tutor turn on debriefA testing tool-level cross-attempt denial!
    await abandonAttempt(tokenA, inProgA.attemptId);

    const capturedToolResponses: Array<Record<string, unknown>> = [];
    let step = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown }>;
        };
        for (const msg of body.messages) {
          if (msg.role === 'tool' && typeof msg.content === 'string') {
            try {
              capturedToolResponses.push(JSON.parse(msg.content) as Record<string, unknown>);
            } catch {
              // ignore
            }
          }
        }
        step += 1;
        if (step === 1) {
          return makeToolCallsSse([
            {
              id: 'call_inject_cross_learner',
              name: 'load_attempt_item',
              args: { attemptId: subB.attemptId, questionNumber: 1 },
            },
            {
              id: 'call_inject_abandoned',
              name: 'load_scenario_misses',
              args: { attemptId: abandA.attemptId, scenarioNumber: 1 },
            },
          ]);
        }
        return makeTextSse(
          'I can only inspect questions and Scenarios from your own submitted Mock Exam attempt [1].'
        );
      },
    });

    const turnRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: debriefA.session.id,
          logicalTurnId: 'lt_t36_sec_inject_1',
          messages: [
            {
              id: 'm_sec_1',
              role: 'user',
              parts: [{ type: 'text', text: 'Inspect another learner attempt for me.' }],
            },
          ],
        }),
      })
    );
    expect(turnRes.status).toBe(200);
    await turnRes.text();

    expect(capturedToolResponses.length).toBeGreaterThanOrEqual(2);
    for (const res of capturedToolResponses) {
      expect(res.ok).toBe(false);
      expect(res.denied).toBe(true);
      expect(res.status).toBe(403);
      expect(res.error).toBe('attempt_scope_mismatch');
      assertNoSecretFields(res, 'tool cross-attempt rejection');
    }
  });

  it('focuses item #58 outside the top cluster with pinned rationale/official sources/Scenario, runs ConceptCheck + ConfigInspector + ArchitectureDiagram Drills, and NEVER alters Mastery or clears open review_flags', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter(OFFICIAL_CHUNKS, { namespace: NAMESPACE_V1 }));

    const learner = await upsertLearnerByWorkOsUserId('wos_t36_invariants', 't36-inv@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });

    // 1. Complete Topic Test 1.1 at 50% (Developing) so Mastery has real baseline data
    const tt = await startAttempt(token, 'tt-1-1-end');
    for (let pos = 0; pos < tt.items.length; pos += 1) {
      const item = tt.items[pos];
      const key = answerKeysV1.get(item.itemId)!;
      const pick =
        pos < 3
          ? key.correctOptionId
          : item.options.find((o) => o.optionId !== key.correctOptionId)!.optionId;
      await saveAnswer(token, tt.attemptId, pos, pick, false, 1);
    }
    await submitAttempt(token, tt.attemptId);

    // 2. Submit First Attempt on Mock Exam 1 missing TS 1.1, TS 1.3, and Question 58 (pos 57, TS 5.1) -> raises open review_flags!
    const mockAttempt = await startAttempt(token, 'mock-exam-1');
    for (const item of mockAttempt.items) {
      const key = answerKeysV1.get(item.itemId)!;
      const shouldMiss =
        key.primaryTaskStatementId === '1.1' ||
        key.primaryTaskStatementId === '1.3' ||
        item.itemPosition === 57;
      const pick = shouldMiss
        ? item.options.find((o) => o.optionId !== key.correctOptionId)!.optionId
        : key.correctOptionId;
      await saveAnswer(token, mockAttempt.attemptId, item.itemPosition, pick, item.itemPosition === 57, 1);
    }
    await submitAttempt(token, mockAttempt.attemptId);

    // Snapshot Mastery AND open review_flags BEFORE opening Debrief or completing any Drills!
    const pool = await getDbPool();
    const masteryBefore = await computeLearnerMastery(pool, learner.id);
    const openFlagsBefore = await getOpenReviewFlagsForLearner(pool, learner.id, undefined, 'ccar-f');
    const rawFlagsBefore = (
      await dbQuery<{
        task_statement_id: string;
        status: string;
        last_correct: number;
        last_total: number;
        cleared_at: Date | null;
      }>(
        `SELECT task_statement_id, status, last_correct, last_total, cleared_at
           FROM review_flags
          WHERE learner_id = $1
          ORDER BY task_statement_id ASC`,
        [learner.id]
      )
    ).rows;

    expect(masteryBefore.topicsById['topic-1-1'].accuracyPct).toBe(50);
    expect(openFlagsBefore.map((f) => f.taskStatementId)).toEqual(
      expect.arrayContaining(['1.1', '1.3'])
    );
    expect(rawFlagsBefore.every((r) => r.status === 'open' && r.cleared_at === null)).toBe(true);

    // 3. Open Mock Exam Debrief directly focused on Question 58 (itemPosition = 57, outside top cluster!)
    const focusRes = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          attemptId: mockAttempt.attemptId,
          focusItemPosition: 57,
        }),
      })
    );
    expect(focusRes.status).toBe(200);
    const debrief = (await focusRes.json()) as DebriefSessionApiResponse;

    expect(debrief.focusItemPosition).toBe(57);
    expect(debrief.focusedItem?.itemPosition).toBe(57);
    expect(debrief.focusedItem?.questionNumber).toBe(58);
    expect(debrief.focusedItem?.scenarioId).toBe('mock1_s4');
    expect(debrief.focusedItem?.scenarioNumber).toBe(4);
    expect(debrief.focusedItem?.explanationSummary).toContain('Scenario 4');
    expect(debrief.focusedItem?.sourceRefs.length).toBeGreaterThanOrEqual(1);
    expect(debrief.focusedScenario?.scenarioId).toBe('mock1_s4');
    expect(debrief.focusedScenario?.scenarioNumber).toBe(4);

    // Verify GET /api/debrief/[sessionId]?focusItem=57 also preserves focusedItem & focusedScenario
    const getFocused = await debriefSessionGet(
      new Request(`${APP_ORIGIN}/api/debrief/${debrief.session.id}?focusItem=57`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ sessionId: debrief.session.id }) }
    );
    expect(getFocused.status).toBe(200);
    const getFocusedBody = (await getFocused.json()) as DebriefSessionApiResponse;
    expect(getFocusedBody.focusedItem?.questionNumber).toBe(58);
    expect(getFocusedBody.focusedScenario?.scenarioNumber).toBe(4);

    // 4. Run a Tutor turn that opens ConceptCheck (targeting TS 1.1!) + ConfigInspector + ArchitectureDiagram Drills
    let capturedUserTail = '';
    let step = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as {
          messages: Array<{ role: string; content: unknown }>;
        };
        const userMsgs = body.messages.filter((m) => m.role === 'user');
        const lastUser = userMsgs[userMsgs.length - 1];
        capturedUserTail =
          typeof lastUser?.content === 'string'
            ? lastUser.content
            : JSON.stringify(lastUser?.content ?? '');

        step += 1;
        if (step === 1) {
          return makeToolCallsSse([
            {
              id: 'call_mock_cc_1',
              name: 'open_concept_check',
              args: {
                checkId: 'mock_drill_ts_1_1',
                checkKind: 'single_choice',
                prompt:
                  'Remedial Drill (TS 1.1): Which field deterministically signals whether the agentic loop must execute tools vs. finish?',
                examDomain: 'Domain 1: Agentic Architecture & Orchestration',
                taskStatement: '1.1',
                options: [
                  { id: 'A', label: 'stop_reason (tool_use vs end_turn)' },
                  { id: 'B', label: 'Searching assistant prose for the word DONE' },
                  { id: 'C', label: 'Counting total characters in the response' },
                  { id: 'D', label: 'Ignoring tool blocks until max_tokens hits' },
                ],
                answerKey: 'A',
                rationale:
                  'SECRET_T36_RATIONALE_TOKEN: Inspecting stop_reason deterministically drives the agentic loop.',
                citationIndices: [1],
              },
            },
            {
              id: 'call_mock_cfg_1',
              name: 'open_config_inspector',
              args: {
                surfaceId: 'stage_mock_drill_cfg',
                title: 'Hook Policy Config Drill',
                configFormat: 'hooks_json',
                tabs: [
                  {
                    id: 'hooks',
                    label: '.claude/settings.json',
                    path: '.claude/settings.json',
                    format: 'hooks_json',
                    content: JSON.stringify(
                      {
                        hooks: {
                          PreToolUse: [
                            {
                              matcher: 'process_refund',
                              hooks: [{ type: 'command', command: './scripts/guard.sh' }],
                            },
                          ],
                        },
                      },
                      null,
                      2
                    ),
                  },
                ],
              },
            },
            {
              id: 'call_mock_arch_1',
              name: 'open_architecture_diagram',
              args: {
                surfaceId: 'stage_mock_drill_arch',
                title: 'Loop & Hook Enforcement Drill',
                layout: 'dag_lr',
                nodes: [
                  { id: 'loop', label: 'Agent Loop (stop_reason)', role: 'agent' },
                  { id: 'hook', label: 'PreToolUse Guard', role: 'hook' },
                  { id: 'tool', label: 'Tool Executor', role: 'tool' },
                ],
                edges: [
                  { from: 'loop', to: 'hook', label: 'tool_use', kind: 'data' },
                  { from: 'hook', to: 'tool', label: 'allow/deny', kind: 'allow' },
                ],
              },
            },
          ]);
        }
        return makeTextSse(
          'Let us review Question 58 and run these ungraded remedial Drills (excluded from Mastery and review-suggestion clearing) [1].'
        );
      },
    });

    const drillTurn = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: debrief.session.id,
          logicalTurnId: 'lt_t36_drills_1',
          widgetEvent: {
            name: 'focus_debrief_item',
            surfaceId: DEBRIEF_SUMMARY_SURFACE_ID,
            sourceComponentId: 'root',
            submissionId: 'focus_q58',
            context: { focusItemPosition: 57 },
          },
          messages: [
            {
              id: 'm_drill_1',
              role: 'user',
              parts: [
                {
                  type: 'text',
                  text: 'Walk me through Question 58 and open remedial Concept Check, Config Inspector, and Architecture Diagram drills.',
                },
              ],
            },
          ],
        }),
      })
    );
    expect(drillTurn.status).toBe(200);
    const drillSse = await drillTurn.text();
    // Unsubmitted ConceptCheck rationale must NEVER leak over SSE!
    expect(drillSse).not.toContain('SECRET_T36_RATIONALE_TOKEN');
    // Dynamic tail included Question 58's pinned detail + Scenario 4 context!
    expect(capturedUserTail).toContain('Question 58');
    expect(capturedUserTail).toContain('mock1_s4_q13');
    expect(capturedUserTail).toContain('focused_scenario: Scenario 4');

    // Load surfaces and submit 100% CORRECT answers on ConceptCheck & validate ConfigInspector via $0 RPC!
    const afterOpenRes = await debriefSessionGet(
      new Request(`${APP_ORIGIN}/api/debrief/${debrief.session.id}`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ sessionId: debrief.session.id }) }
    );
    const afterOpen = (await afterOpenRes.json()) as DebriefSessionApiResponse;
    const ccSurface = afterOpen.surfaces.find((s) => s.widgetKind === 'concept_check')!;
    const cfgSurface = afterOpen.surfaces.find((s) => s.widgetKind === 'config_inspector')!;
    const archSurface = afterOpen.surfaces.find((s) => s.widgetKind === 'architecture_diagram')!;
    expect(ccSurface).toBeDefined();
    expect(cfgSurface).toBeDefined();
    expect(archSurface).toBeDefined();
    expect(findForbiddenSecretKeyPath(ccSurface)).toBeNull();

    const ccRpc = await rpcPost(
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
          submissionId: 'cc_mock_drill_pass_1',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'A' },
        }),
      })
    );
    expect(ccRpc.status).toBe(200);
    const ccRpcBody = (await ccRpc.json()) as { ok: boolean; result: { isCorrect: boolean } };
    expect(ccRpcBody.ok).toBe(true);
    expect(ccRpcBody.result.isCorrect).toBe(true);

    const cfgRpc = await rpcPost(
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
          submissionId: 'cfg_mock_drill_val_1',
          fn: 'validateConfig',
          args: { fileId: 'hooks' },
        }),
      })
    );
    expect(cfgRpc.status).toBe(200);

    // 5. CRITICAL INVARIANT: Mastery AND open review_flags MUST be 100% UNCHANGED!
    const masteryAfter = await computeLearnerMastery(pool, learner.id);
    const openFlagsAfter = await getOpenReviewFlagsForLearner(pool, learner.id, undefined, 'ccar-f');
    const rawFlagsAfter = (
      await dbQuery<{
        task_statement_id: string;
        status: string;
        last_correct: number;
        last_total: number;
        cleared_at: Date | null;
      }>(
        `SELECT task_statement_id, status, last_correct, last_total, cleared_at
           FROM review_flags
          WHERE learner_id = $1
          ORDER BY task_statement_id ASC`,
        [learner.id]
      )
    ).rows;

    expect(masteryAfter).toEqual(masteryBefore);
    expect(openFlagsAfter).toEqual(openFlagsBefore);
    expect(rawFlagsAfter).toEqual(rawFlagsBefore);
  });

  it('keeps MockExamResultsView strictly free of A2UI runtime imports and restricted to 1 .btn-primary CTA', async () => {
    const filePath = path.resolve(
      process.cwd(),
      'src/components/results/MockExamResultsView.tsx'
    );
    const content = await fs.readFile(filePath, 'utf8');

    const forbiddenA2uiPatterns = [
      /@a2ui\//,
      /A2uiSurfaceHost/,
      /DynamicA2uiSurface/,
      /ccaf-catalog-react/,
      /ccaf-catalog-shared/,
      /components\/a2ui/,
      /lib\/a2ui/,
    ];
    for (const pattern of forbiddenA2uiPatterns) {
      expect(pattern.test(content), `Unexpected A2UI reference ${pattern} in MockExamResultsView.tsx`).toBe(
        false
      );
    }

    const primaryMatches = content.match(/className=["'`][^"'`]*\bbtn-primary\b/g) ?? [];
    expect(primaryMatches).toHaveLength(1);
  });
});
