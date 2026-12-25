import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { PATCH as surfacePatch } from '@/app/api/a2ui/surfaces/[surfaceId]/state/route';
import { GET as gateStatusGet } from '@/app/api/assessments/gate-status/route';
import { GET as courseHomeGet } from '@/app/api/course/home/route';
import { GET as draftsGet } from '@/app/api/lesson/drafts/route';
import { GET as progressGet, POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet, POST as sessionPost } from '@/app/api/lesson/session/route';
import { GET as mocksGet } from '@/app/api/mocks/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { POST as tutorStopPost } from '@/app/api/tutor/stop/route';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import {
  GUEST_LESSON_ID,
  GUEST_SESSION_COOKIE_NAME,
  signGuestCookieToken,
} from '@/lib/auth/guest';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { SessionStateResponse } from '@/lib/contracts';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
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

const APP_ORIGIN = 'http://127.0.0.1:3199';
const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const RELEASE_ID = 'rel-t67-guest-http-v1';
const NAMESPACE = 'ns-t67-guest-http-v1';

const Q1_SURFACE_ID = 'inline_asset_d1_t1_l1_quiz_1';
const Q2_SURFACE_ID = 'inline_asset_d1_t1_l1_quiz_2';
const Q3_SURFACE_ID = 'inline_asset_d1_t1_l1_quiz_3';
const Q1_CORRECT = 'opt_v3p9k6w4';
const Q2_CORRECT = 'opt_j4v7b6q3';
const Q3_CORRECT = 'opt_w9f3k7m2';

async function createGuestFixtureDir(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t67-fixture-'));
  await fs.cp(MILESTONE_1_DIR, dir, { recursive: true });

  const syllabusPath = path.join(dir, 'syllabus.yaml');
  const syllabus = parseYaml(await fs.readFile(syllabusPath, 'utf8')) as {
    task_statements: Array<Record<string, unknown>>;
    topics: Array<Record<string, unknown>>;
  };
  syllabus.task_statements.unshift({
    task_statement_id: '1.1',
    domain_id: 'd1',
    title: 'Design and implement agentic loops for autonomous task execution',
    description: 'Model-driven tool loops branching on stop_reason.',
    exam_guide_version: '1.2',
    is_v1_2_addition: false,
    display_order: 1,
  });
  syllabus.topics.unshift({
    topic_id: 'topic-1-1',
    domain_id: 'd1',
    title: 'Topic 1.1: Agentic Loop Architecture',
    learner_title: 'How agent loops work',
    summary: 'How Claude asks for tools and decides when to stop.',
    task_statement_ids: ['1.1'],
    display_order: 1,
  });
  await fs.writeFile(syllabusPath, stringifyYaml(syllabus), 'utf8');

  for (const lessonFile of ['topic-1-1-lesson-1.yaml', 'topic-1-1-lesson-2.yaml']) {
    await fs.copyFile(
      path.join(PUBLIC_CONTENT_DIR, 'lessons/domain-1', lessonFile),
      path.join(dir, 'lessons', lessonFile)
    );
  }
  for (const assetFile of [
    'asset_d1_t1_l1_loop_arch.yaml',
    'asset_d1_t1_l1_stop_reason_check.yaml',
    'asset_d1_t1_l1_limit_check.yaml',
    'asset_d1_t1_l1_quiz_1.yaml',
    'asset_d1_t1_l1_quiz_2.yaml',
    'asset_d1_t1_l1_quiz_3.yaml',
    'asset_d1_t1_l2_loop_sim.yaml',
    'asset_d1_t1_l2_recovery_check.yaml',
    'asset_d1_t1_l2_quiz_1.yaml',
    'asset_d1_t1_l2_quiz_2.yaml',
    'asset_d1_t1_l2_quiz_3.yaml',
  ]) {
    await fs.copyFile(
      path.join(PUBLIC_CONTENT_DIR, 'assets/domain-1', assetFile),
      path.join(dir, 'assets', assetFile)
    );
  }

  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as {
    lessons: string[];
    widget_assets: string[];
  };
  manifest.lessons.unshift('lessons/topic-1-1-lesson-1.yaml', 'lessons/topic-1-1-lesson-2.yaml');
  manifest.widget_assets.unshift(
    'assets/asset_d1_t1_l1_loop_arch.yaml',
    'assets/asset_d1_t1_l1_stop_reason_check.yaml',
    'assets/asset_d1_t1_l1_limit_check.yaml',
    'assets/asset_d1_t1_l1_quiz_1.yaml',
    'assets/asset_d1_t1_l1_quiz_2.yaml',
    'assets/asset_d1_t1_l1_quiz_3.yaml',
    'assets/asset_d1_t1_l2_loop_sim.yaml',
    'assets/asset_d1_t1_l2_recovery_check.yaml',
    'assets/asset_d1_t1_l2_quiz_1.yaml',
    'assets/asset_d1_t1_l2_quiz_2.yaml',
    'assets/asset_d1_t1_l2_quiz_3.yaml'
  );
  await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

  const loaded = await loadContentRelease({ dir, requireApprovals: false });
  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = parseYaml(await fs.readFile(approvalsPath, 'utf8')) as {
    approvals: Array<Record<string, unknown>>;
  };
  for (const lid of ['topic-1-1-lesson-1', 'topic-1-1-lesson-2']) {
    const entry = loaded.lessons.find((l) => l.lesson.lesson_id === lid)!;
    const sha = computeLessonBundleSha256(
      entry.lesson as unknown as Record<string, unknown>,
      entry.assets.map((a) => a.asset)
    );
    approvals.approvals.push({
      target_type: 'lesson',
      target_id: lid,
      content_sha256: sha,
      approved_by: 'ticket-67-test',
      approved_at: '2026-12-25T00:00:00Z',
    });
  }
  await fs.writeFile(approvalsPath, stringifyYaml(approvals), 'utf8');

  return {
    dir,
    cleanup: () => fs.rm(dir, { recursive: true, force: true }),
  };
}

function makePineconeChunks(): RetrievedChunk[] {
  return [
    {
      id: 'chunk_agent_loop_1',
      docSlug: 'agent-sdk/agent-loop',
      sectionKey: 'agent-sdk/agent-loop#overview',
      docTitle: 'Agent loop',
      headingPath: 'Agent loop > Overview',
      citationUrl: 'https://docs.anthropic.com/en/docs/agent-sdk/agent-loop',
      sourcePortal: 'docs.anthropic.com',
      scopeStatus: 'official',
      chunkText: 'Claude returns tool_use blocks until stop_reason equals end_turn.',
      score: 0.99,
      examDomains: ['d1'],
      taskStatements: ['1.1'],
      productArea: 'agent-sdk',
      symbols: ['stop_reason'],
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
    },
    {
      id: 'chunk_stop_reasons_1',
      docSlug: 'platform/handling-stop-reasons',
      sectionKey: 'platform/handling-stop-reasons#stop-reason',
      docTitle: 'Handling stop reasons',
      headingPath: 'Handling stop reasons > Values',
      citationUrl: 'https://docs.anthropic.com/en/api/handling-stop-reasons',
      sourcePortal: 'docs.anthropic.com',
      scopeStatus: 'official',
      chunkText: 'Inspect response.stop_reason for tool_use, end_turn, or max_tokens.',
      score: 0.98,
      examDomains: ['d1'],
      taskStatements: ['1.1'],
      productArea: 'platform',
      symbols: ['stop_reason'],
      docVersion: '2026-12-23',
      chunkIndex: 0,
      chunkCount: 1,
    },
  ];
}

function makeTutorSse(text: string): Response {
  const chunks = [
    {
      id: 'chatcmpl_guest',
      object: 'chat.completion.chunk',
      created: 1766640000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_guest',
      object: 'chat.completion.chunk',
      created: 1766640000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 },
    },
  ];
  return new Response(
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

function extractGuestCookiePair(res: Response): string {
  const setCookie = res.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${GUEST_SESSION_COOKIE_NAME}=`));
  if (!setCookie) throw new Error('Expected guest Set-Cookie header');
  return setCookie.split(';')[0];
}

describe('Ticket #67 — Guest Lesson 1.1.1 HTTP Routes, Scoping, Tenant Isolation & 5-Message Cap (Real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let fixture: { dir: string; cleanup: () => Promise<void> };
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
    WORKOS_COOKIE_PASSWORD: process.env.WORKOS_COOKIE_PASSWORD,
    LITHOSAI_API_KEY: process.env.LITHOSAI_API_KEY,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t67_guest_http');
    fixture = await createGuestFixtureDir();
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    process.env.WORKOS_COOKIE_PASSWORD = 't67-guest-http-cookie-password-32chars';
    process.env.LITHOSAI_API_KEY = 'test-lithosai-key';

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: fixture.dir,
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't67-http-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't67-http-test',
      databaseUrl: db.connectionString,
    });
  });

  afterEach(async () => {
    resetAllTestAdapters();
    await dbQuery(`TRUNCATE guest_ip_creations, spend_reservations RESTART IDENTITY CASCADE`);
    await dbQuery(`DELETE FROM learners`);
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    await fixture.cleanup();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    process.env.WORKOS_COOKIE_PASSWORD = prevEnv.WORKOS_COOKIE_PASSWORD;
    process.env.LITHOSAI_API_KEY = prevEnv.LITHOSAI_API_KEY;
    await db.drop();
  });

  it('mints a signed HttpOnly guest cookie on Lesson 1.1.1 with 0 LithosAI calls, reuses it on reload, and rejects all other lessons & protected routes', async () => {
    const clock = createFixedClock('2026-12-25T12:00:00.000Z');
    setServerClock(clock);
    setPineconeAdapter(createInMemoryPineconeAdapter(makePineconeChunks()));
    let lithosCalls = 0;
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => {
        lithosCalls += 1;
        return makeTutorSse('Unexpected call');
      },
    });

    // 0. Unauthenticated GET is strictly read-only (401, never mints a guest cookie)
    //    and POST without Origin/Referer is rejected with 403!
    const unauthGetRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { 'x-forwarded-for': '198.51.100.50' },
      })
    );
    expect(unauthGetRes.status).toBe(401);
    expect(unauthGetRes.headers.getSetCookie()).toEqual([]);

    const missingOriginPostRes = await sessionPost(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        method: 'POST',
        headers: { 'x-forwarded-for': '198.51.100.50' },
      })
    );
    expect(missingOriginPostRes.status).toBe(403);
    expect(missingOriginPostRes.headers.getSetCookie()).toEqual([]);

    // 1. Visitor opens Lesson 1.1.1 without an account via same-origin POST
    const openRes = await sessionPost(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        method: 'POST',
        headers: { Origin: APP_ORIGIN, 'x-forwarded-for': '198.51.100.50' },
      })
    );
    expect(openRes.status).toBe(200);
    expect(lithosCalls).toBe(0);

    const guestCookie = extractGuestCookiePair(openRes);
    const body1 = (await openRes.json()) as SessionStateResponse;
    expect(body1.lessonId).toBe(GUEST_LESSON_ID);
    expect(body1.isGuest).toBe(true);
    expect(body1.guestTutorMessagesUsed).toBe(0);
    expect(body1.guestTutorMessageLimit).toBe(5);
    expect(body1.surfaces.length).toBeGreaterThanOrEqual(1);
    expect(body1.messages.length).toBeGreaterThanOrEqual(1);

    // 2. Reload with guest cookie reuses exact same guest learner & session (no new Set-Cookie minted)
    const reloadRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: {
          Cookie: guestCookie,
          'x-forwarded-for': '198.51.100.50',
        },
      })
    );
    expect(reloadRes.status).toBe(200);
    expect(reloadRes.headers.getSetCookie()).toEqual([]);
    const body2 = (await reloadRes.json()) as SessionStateResponse;
    expect(body2.learnerId).toBe(body1.learnerId);
    expect(body2.sessionId).toBe(body1.sessionId);

    // 3. Every other Lesson and protected API rejects guests with 401
    const deniedChecks = await Promise.all([
      sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-1-lesson-2`, {
          headers: { Cookie: guestCookie },
        })
      ),
      sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session`, {
          headers: { Cookie: guestCookie },
        })
      ),
      progressGet(
        new Request(`${APP_ORIGIN}/api/lesson/progress?lessonId=topic-1-1-lesson-2`, {
          headers: { Cookie: guestCookie },
        })
      ),
      courseHomeGet(
        new Request(`${APP_ORIGIN}/api/course/home`, {
          headers: { Cookie: guestCookie },
        })
      ),
      mocksGet(
        new Request(`${APP_ORIGIN}/api/mocks`, {
          headers: { Cookie: guestCookie },
        })
      ),
      gateStatusGet(
        new Request(`${APP_ORIGIN}/api/assessments/gate-status`, {
          headers: { Cookie: guestCookie },
        })
      ),
      draftsGet(
        new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
          headers: { Cookie: guestCookie },
        })
      ),
      // Invalid Bearer header (including bare "Bearer") NEVER falls back to guest cookie
      sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
          headers: {
            Authorization: 'Bearer invalid.jwt.token',
            Cookie: guestCookie,
          },
        })
      ),
      sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
          headers: {
            Authorization: 'Bearer',
            Cookie: guestCookie,
          },
        })
      ),
    ]);
    for (const res of deniedChecks) {
      expect(res.status).toBe(401);
    }
  });

  it('enforces strict tenant isolation: Guest B cannot read or mutate Guest A or a signed-in learner session/widgets/progress', async () => {
    const clock = createFixedClock('2026-12-25T13:00:00.000Z');
    setServerClock(clock);
    setPineconeAdapter(createInMemoryPineconeAdapter(makePineconeChunks()));
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => makeTutorSse('Grounded answer.'),
    });

    // Guest A opens Lesson 1.1.1
    const resA = await sessionPost(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        method: 'POST',
        headers: { Origin: APP_ORIGIN, 'x-forwarded-for': '198.51.100.61' },
      })
    );
    const cookieA = extractGuestCookiePair(resA);
    const sessionA = (await resA.json()) as SessionStateResponse;
    const surfaceA = sessionA.surfaces[0];

    // Guest B opens Lesson 1.1.1
    const resB = await sessionPost(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        method: 'POST',
        headers: { Origin: APP_ORIGIN, 'x-forwarded-for': '198.51.100.62' },
      })
    );
    const cookieB = extractGuestCookiePair(resB);
    const sessionB = (await resB.json()) as SessionStateResponse;
    expect(sessionB.learnerId).not.toBe(sessionA.learnerId);
    expect(sessionB.sessionId).not.toBe(sessionA.sessionId);

    // Signed-in Learner C opens Lesson 1.1.1
    const tokenC = mintTestSessionToken({
      workosUserId: 'wos_learner_c',
      email: 'c@example.test',
    });
    const cookieC = `${TEST_SESSION_COOKIE_NAME}=${tokenC}`;
    const resC = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { Cookie: cookieC },
      })
    );
    const sessionC = (await resC.json()) as SessionStateResponse;
    const surfaceC = sessionC.surfaces[0];

    // Guest B tries to access/mutate Guest A and Learner C across all guest-enabled routes -> ALL 404!
    for (const victim of [
      { sessionId: sessionA.sessionId, surfaceId: surfaceA.surfaceId },
      { sessionId: sessionC.sessionId, surfaceId: surfaceC.surfaceId },
    ]) {
      const readRes = await sessionGet(
        new Request(`${APP_ORIGIN}/api/lesson/session?sessionId=${victim.sessionId}`, {
          headers: { Cookie: cookieB },
        })
      );
      expect(readRes.status).toBe(404);

      const progRes = await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: cookieB,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: victim.sessionId,
            action: 'go_to_beat',
            beatIndex: 1,
          }),
        })
      );
      expect(progRes.status).toBe(404);

      const tutorRes = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: cookieB,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: victim.sessionId,
            logicalTurnId: `lt_attack_${victim.sessionId}`,
            messages: [
              { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Hijack' }] },
            ],
          }),
        })
      );
      expect(tutorRes.status).toBe(404);

      const stopRes = await tutorStopPost(
        new Request(`${APP_ORIGIN}/api/tutor/stop`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: cookieB,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ sessionId: victim.sessionId }),
        })
      );
      expect(stopRes.status).toBe(404);

      const rpcRes = await rpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: cookieB,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: victim.sessionId,
            surfaceId: victim.surfaceId,
            submissionId: `sub_attack_${victim.sessionId}`,
            fn: 'checkConceptAnswer',
            args: { selectedOptionId: 'opt_1' },
          }),
        })
      );
      expect(rpcRes.status).toBe(404);

      const patchRes = await surfacePatch(
        new Request(`${APP_ORIGIN}/api/a2ui/surfaces/${victim.surfaceId}/state`, {
          method: 'PATCH',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: cookieB,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: victim.sessionId,
            expectedRevision: 1,
            patch: { notes: 'hijack' },
          }),
        }),
        { params: Promise.resolve({ surfaceId: victim.surfaceId }) }
      );
      expect(patchRes.status).toBe(404);
    }

    // Even a validly-signed guest cookie forged with Learner C's real UUID is rejected (`is_guest = TRUE` check in SQL)!
    const forgedLearnerCToken = signGuestCookieToken({
      guestLearnerId: sessionC.learnerId,
      expMs: clock.nowMs() + 60_000,
    });
    const forgedRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?sessionId=${sessionC.sessionId}`, {
        headers: { Cookie: `${GUEST_SESSION_COOKIE_NAME}=${forgedLearnerCToken}` },
      })
    );
    expect(forgedRes.status).toBe(401);

    // Guest A can still read their own session untouched
    const ownRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?sessionId=${sessionA.sessionId}`, {
        headers: { Cookie: cookieA },
      })
    );
    expect(ownRes.status).toBe(200);
  });

  it('enforces 5 Tutor messages over HTTP for a guest while keeping step navigation, widget RPCs, drafts, and the 3-question quiz working', async () => {
    const clock = createFixedClock('2026-12-25T14:00:00.000Z');
    setServerClock(clock);
    setPineconeAdapter(createInMemoryPineconeAdapter(makePineconeChunks()));
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => makeTutorSse('Check response.stop_reason to decide what to do next.'),
    });

    const openRes = await sessionPost(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        method: 'POST',
        headers: { Origin: APP_ORIGIN, 'x-forwarded-for': '198.51.100.70' },
      })
    );
    const guestCookie = extractGuestCookiePair(openRes);
    const session = (await openRes.json()) as SessionStateResponse;

    // Send 5 Tutor messages — all 5 succeed and stream cleanly!
    for (let i = 1; i <= 5; i++) {
      const res = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: guestCookie,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: session.sessionId,
            logicalTurnId: `lt_guest_http_${i}`,
            messages: [
              { id: `u_${i}`, role: 'user', parts: [{ type: 'text', text: `Question ${i}` }] },
            ],
          }),
        })
      );
      expect(res.status, `message ${i}`).toBe(200);
      await res.text();
    }

    // 6th Tutor message is rejected with 429 GUEST_MESSAGE_LIMIT_REACHED
    const sixthRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Origin: APP_ORIGIN,
          Cookie: guestCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: session.sessionId,
          logicalTurnId: 'lt_guest_http_6',
          messages: [
            { id: 'u_6', role: 'user', parts: [{ type: 'text', text: 'Question 6' }] },
          ],
        }),
      })
    );
    expect(sixthRes.status).toBe(429);
    const sixthBody = (await sixthRes.json()) as { code: string; degradationMode: string };
    expect(sixthBody.code).toBe('GUEST_MESSAGE_LIMIT_REACHED');
    expect(sixthBody.degradationMode).toBe('guest_limit_reached');

    // Session reload reports 5/5 messages used
    const reloadRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { Cookie: guestCookie },
      })
    );
    const reloaded = (await reloadRes.json()) as SessionStateResponse;
    expect(reloaded.guestTutorMessagesUsed).toBe(5);
    expect(reloaded.guestTutorMessageLimit).toBe(5);

    // AFTER hitting the 5-message cap, step navigation, widgets, and the 3-question quiz STILL work!
    const step2Res = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          Origin: APP_ORIGIN,
          Cookie: guestCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: session.sessionId,
          action: 'go_to_beat',
          beatIndex: 1,
        }),
      })
    );
    expect(step2Res.status).toBe(200);

    // Start the 3-question quiz
    const startQuizRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          Origin: APP_ORIGIN,
          Cookie: guestCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: session.sessionId,
          action: 'start_quiz',
        }),
      })
    );
    expect(startQuizRes.status).toBe(200);

    // Answer all 3 quiz questions via deterministic RPC
    for (const [idx, [surfaceId, optId]] of [
      [Q1_SURFACE_ID, Q1_CORRECT],
      [Q2_SURFACE_ID, Q2_CORRECT],
      [Q3_SURFACE_ID, Q3_CORRECT],
    ].entries()) {
      const gradeRes = await rpcPost(
        new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: guestCookie,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: session.sessionId,
            surfaceId,
            submissionId: `guest_quiz_${idx}`,
            fn: 'checkConceptAnswer',
            args: { selectedOptionId: optId },
          }),
        })
      );
      expect(gradeRes.status).toBe(200);
    }

    // Complete Lesson 1.1.1
    const completeRes = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: {
          Origin: APP_ORIGIN,
          Cookie: guestCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: session.sessionId,
          action: 'complete_lesson',
        }),
      })
    );
    expect(completeRes.status).toBe(200);
    const completeBody = (await completeRes.json()) as {
      progress: { status: string };
      lessonView: string;
    };
    expect(completeBody.progress.status).toBe('completed');
    expect(completeBody.lessonView).toBe('complete');
  });

  it('returns 429 GUEST_IP_LIMIT_REACHED on the 11th fresh guest session from the same IP in a UTC day', async () => {
    const clock = createFixedClock('2026-12-25T15:00:00.000Z');
    setServerClock(clock);
    setPineconeAdapter(createInMemoryPineconeAdapter(makePineconeChunks()));

    const ip = '198.51.100.88';
    for (let i = 1; i <= 10; i++) {
      const res = await sessionPost(
        new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
          method: 'POST',
          headers: { Origin: APP_ORIGIN, 'x-forwarded-for': ip },
        })
      );
      expect(res.status, `guest #${i}`).toBe(200);
    }

    const eleventh = await sessionPost(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        method: 'POST',
        headers: { Origin: APP_ORIGIN, 'x-forwarded-for': ip },
      })
    );
    expect(eleventh.status).toBe(429);
    const body = (await eleventh.json()) as { code: string };
    expect(body.code).toBe('GUEST_IP_LIMIT_REACHED');
  });

  it('prevents guests from bypassing the 5-message Tutor limit by stopping turns and reusing logicalTurnId', async () => {
    const clock = createFixedClock('2026-12-25T16:00:00.000Z');
    setServerClock(clock);
    setPineconeAdapter(createInMemoryPineconeAdapter(makePineconeChunks()));

    const openRes = await sessionPost(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        method: 'POST',
        headers: { Origin: APP_ORIGIN, 'x-forwarded-for': '198.51.100.91' },
      })
    );
    expect(openRes.status).toBe(200);
    const guestCookie = extractGuestCookiePair(openRes);
    const session = (await openRes.json()) as SessionStateResponse;

    const encoder = new TextEncoder();
    const makeSlowPartialSse = (signal?: AbortSignal | null) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            const firstChunk = {
              id: 'chatcmpl_bypass_probe',
              object: 'chat.completion.chunk',
              created: 1735142400,
              model: LITHOSAI_MODEL_ID,
              choices: [
                {
                  index: 0,
                  delta: { role: 'assistant', content: 'Here is a partial answer [1] ' },
                  finish_reason: null,
                },
              ],
            };
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(firstChunk)}\n\n`));
            signal?.addEventListener(
              'abort',
              () => {
                try {
                  controller.close();
                } catch {
                  // already closed
                }
              },
              { once: true }
            );
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );

    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_url, init) => makeSlowPartialSse(init?.signal),
    });

    const startAndStop = async (logicalTurnId: string, prompt: string) => {
      const turnRes = await tutorPost(
        new Request(`${APP_ORIGIN}/api/tutor`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: guestCookie,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            sessionId: session.sessionId,
            logicalTurnId,
            messages: [
              { id: `u_${logicalTurnId}`, role: 'user', parts: [{ type: 'text', text: prompt }] },
            ],
          }),
        })
      );
      expect(turnRes.status).toBe(200);
      const reader = turnRes.body!.getReader();
      await reader.read();

      const stopRes = await tutorStopPost(
        new Request(`${APP_ORIGIN}/api/tutor/stop`, {
          method: 'POST',
          headers: {
            Origin: APP_ORIGIN,
            Cookie: guestCookie,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ sessionId: session.sessionId, logicalTurnId }),
        })
      );
      expect(stopRes.status).toBe(200);
      await reader.cancel().catch(() => {});
    };

    // 1. Start and stop turn 1 with logicalTurnId = 'lt_guest_bypass'
    await startAndStop('lt_guest_bypass', 'Prompt 1');

    // 2. Attempting to reuse the stopped logicalTurnId MUST be rejected (HTTP 409)
    const reuseRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Origin: APP_ORIGIN,
          Cookie: guestCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: session.sessionId,
          logicalTurnId: 'lt_guest_bypass',
          messages: [
            { id: 'u_reuse_1', role: 'user', parts: [{ type: 'text', text: 'Bypass prompt 2' }] },
          ],
        }),
      })
    );
    expect(reuseRes.status).toBe(409);
    const reuseBody = (await reuseRes.json()) as { code: string };
    expect(reuseBody.code).toBe('LOGICAL_TURN_ALREADY_USED');

    // Even with retry: true, a stopped logicalTurnId CANNOT be reused
    const reuseRetryRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Origin: APP_ORIGIN,
          Cookie: guestCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: session.sessionId,
          logicalTurnId: 'lt_guest_bypass',
          retry: true,
          messages: [],
        }),
      })
    );
    expect(reuseRetryRes.status).toBe(409);

    // 3. Even using distinct logicalTurnIds, stopped turns still count against the 5-message guest cap
    for (let i = 2; i <= 5; i++) {
      await startAndStop(`lt_guest_stop_${i}`, `Prompt ${i}`);
    }

    const sixthRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Origin: APP_ORIGIN,
          Cookie: guestCookie,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: session.sessionId,
          logicalTurnId: 'lt_guest_stop_6',
          messages: [
            { id: 'u_stop_6', role: 'user', parts: [{ type: 'text', text: 'Prompt 6' }] },
          ],
        }),
      })
    );
    expect(sixthRes.status).toBe(429);
    const sixthBody = (await sixthRes.json()) as { code: string };
    expect(sixthBody.code).toBe('GUEST_MESSAGE_LIMIT_REACHED');
  });
});
