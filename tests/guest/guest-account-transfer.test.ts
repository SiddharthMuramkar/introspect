import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { signInAction, signUpAction, verifyEmailAction } from '@/app/(auth)/actions';
import { GET as googleSignIn } from '@/app/(auth)/sign-in/google/route';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet, POST as sessionPost } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { POST as testSessionPost } from '@/app/auth/test-session/route';
import { GET as callbackGet } from '@/app/callback/route';
import { LITHOSAI_MODEL_ID } from '@/lib/ai/lithosai';
import { registerActiveTurnAbort } from '@/lib/ai/tutor-turn-engine';
import type { AuthFormState } from '@/lib/auth/form-state';
import { GUEST_LESSON_ID, GUEST_SESSION_COOKIE_NAME } from '@/lib/auth/guest';
import { stopTransferredGuestTurns } from '@/lib/auth/stop-transferred-turns';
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

const ORIGIN = 'https://introspect.example.test';
const PASSWORD = 'Guest-transfer-passphrase-123!';
const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const RELEASE_ID = 'rel-t67-transfer-v1';
const NAMESPACE = 'ns-t67-transfer-v1';

const Q1_SURFACE_ID = 'inline_asset_d1_t1_l1_quiz_1';
const Q2_SURFACE_ID = 'inline_asset_d1_t1_l1_quiz_2';
const Q3_SURFACE_ID = 'inline_asset_d1_t1_l1_quiz_3';
const Q1_CORRECT = 'opt_v3p9k6w4';
const Q2_CORRECT = 'opt_j4v7b6q3';
const Q3_CORRECT = 'opt_w9f3k7m2';

const server = vi.hoisted(() => {
  vi.stubEnv('WORKOS_CLIENT_ID', 'client_guest_transfer_fixture');
  vi.stubEnv('WORKOS_API_KEY', 'sk_test_guest_transfer_fixture');
  vi.stubEnv('WORKOS_API_HOSTNAME', 'api.workos.com');
  vi.stubEnv('WORKOS_COOKIE_NAME', 'guest-transfer-fixture-session');
  vi.stubEnv('WORKOS_COOKIE_PASSWORD', 'guest-transfer-fixture-password-32ch');
  vi.stubEnv('WORKOS_ISSUER', 'https://api.workos.com');

  type Cookie = { name: string; value: string; options?: Record<string, unknown> };
  const entries = new Map<string, Cookie>();
  const writes: Cookie[] = [];
  const set = (
    name: string | (Cookie & Record<string, unknown>),
    value?: string,
    options?: Record<string, unknown>
  ) => {
    const cookie: Cookie =
      typeof name === 'string'
        ? { name, value: value!, options }
        : { name: name.name, value: name.value, options: name };
    writes.push(cookie);
    if (cookie.value === '' || cookie.options?.maxAge === 0) entries.delete(cookie.name);
    else entries.set(cookie.name, cookie);
  };
  return {
    writes,
    requestHeaders: new Headers(),
    cookies: {
      get: (name: string) => entries.get(name),
      getAll: () => [...entries.values()],
      has: (name: string) => entries.has(name),
      set,
      delete: (name: string | { name: string }) =>
        set(typeof name === 'string' ? name : name.name, '', { maxAge: 0 }),
    },
    reset() {
      entries.clear();
      writes.length = 0;
    },
  };
});

vi.mock('next/headers', () => ({
  headers: async () => server.requestHeaders,
  cookies: async () => server.cookies,
}));

const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'transfer-key', alg: 'RS256' };

function workOsUser(id: string, email: string) {
  const nowIso = new Date().toISOString();
  return {
    object: 'user',
    id,
    email,
    email_verified: true,
    first_name: null,
    last_name: null,
    profile_picture_url: null,
    last_sign_in_at: null,
    external_id: null,
    metadata: {},
    created_at: nowIso,
    updated_at: nowIso,
  };
}

function authenticatedResponse(user: ReturnType<typeof workOsUser>) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = {
    iss: 'https://api.workos.com',
    sub: user.id,
    sid: `sid_${user.id}`,
    auth_time: now,
    iat: now,
    exp: now + 300,
  };
  const signingInput = `${part({ alg: 'RS256', kid: jwk.kid })}.${part(claims)}`;
  const signature = crypto.sign('RSA-SHA256', Buffer.from(signingInput), keys.privateKey);
  return Response.json({
    user,
    access_token: `${signingInput}.${signature.toString('base64url')}`,
    refresh_token: 'refresh_guest_transfer_fixture',
    authentication_method: 'Password',
  });
}

function stubWorkOs(handler: (path: string) => Response) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== 'api.workos.com') {
      throw new Error(`Unexpected host: ${url.hostname}`);
    }
    if (url.pathname.startsWith('/sso/jwks/')) return Response.json({ keys: [jwk] });
    return handler(url.pathname);
  });
}

async function runAction(
  action: (prev: AuthFormState, data: FormData) => Promise<AuthFormState>,
  fields: Record<string, string>
) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  try {
    return { state: await action({ status: 'idle' }, fd), redirect: undefined };
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest !== 'string' || !digest.startsWith('NEXT_REDIRECT')) throw error;
    return { state: undefined, redirect: new URL(digest.split(';')[2], ORIGIN) };
  }
}

function makePineconeChunks(): RetrievedChunk[] {
  return [
    {
      id: 'chunk_t_loop',
      docSlug: 'agent-sdk/agent-loop',
      sectionKey: 'agent-sdk/agent-loop#overview',
      docTitle: 'Agent loop',
      headingPath: 'Agent loop > Overview',
      citationUrl: 'https://docs.anthropic.com/en/docs/agent-sdk/agent-loop',
      sourcePortal: 'docs.anthropic.com',
      scopeStatus: 'official',
      chunkText: 'Claude returns tool_use until stop_reason equals end_turn.',
      score: 0.99,
      examDomains: ['d1'],
      taskStatements: ['1.1'],
      productArea: 'agent-sdk',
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
      id: 'chatcmpl_tr',
      object: 'chat.completion.chunk',
      created: 1766640000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: null }],
    },
    {
      id: 'chatcmpl_tr',
      object: 'chat.completion.chunk',
      created: 1766640000,
      model: LITHOSAI_MODEL_ID,
      choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    },
  ];
  return new Response(
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

async function createFixtureDir(): Promise<{ dir: string; cleanup: () => Promise<void> }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-t67-tr-'));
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
      approved_by: 't67-transfer-test',
      approved_at: '2026-12-25T00:00:00Z',
    });
  }
  await fs.writeFile(approvalsPath, stringifyYaml(approvals), 'utf8');
  return { dir, cleanup: () => fs.rm(dir, { recursive: true, force: true }) };
}

function extractGuestCookieValue(res: Response): string {
  const raw = res.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${GUEST_SESSION_COOKIE_NAME}=`));
  if (!raw) throw new Error('Expected guest Set-Cookie header');
  return decodeURIComponent(raw.split(';')[0].slice(GUEST_SESSION_COOKIE_NAME.length + 1));
}

describe('Ticket #67 — Guest -> Account progress transfer on sign-up, sign-in, Google callback & test-session (Real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let fixture: { dir: string; cleanup: () => Promise<void> };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t67_transfer');
    fixture = await createFixtureDir();
    vi.stubEnv('DATABASE_URL', db.connectionString);
    vi.stubEnv('DATABASE_URL_UNPOOLED', db.connectionString);
    vi.stubEnv('APP_ORIGIN', ORIGIN);
    vi.stubEnv('LITHOSAI_API_KEY', 'test-lithosai-key');

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: fixture.dir,
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't67-transfer',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      actor: 't67-transfer',
      databaseUrl: db.connectionString,
    });
  });

  beforeEach(() => {
    vi.stubEnv('AUTH_SIGN_UP_ENABLED', 'true');
    server.reset();
    server.requestHeaders = new Headers({
      host: new URL(ORIGIN).host,
      origin: ORIGIN,
      'user-agent': 'guest-transfer-agent',
      'x-forwarded-for': '203.0.113.55',
    });
    setServerClock(createFixedClock('2026-12-25T16:00:00.000Z'));
    setPineconeAdapter(createInMemoryPineconeAdapter(makePineconeChunks()));
    setLithosAdapter({
      apiKey: 'test-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async () => makeTutorSse('Guest transferred Tutor reply.'),
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    resetAllTestAdapters();
    await dbQuery(`TRUNCATE guest_ip_creations, spend_reservations RESTART IDENTITY CASCADE`);
    await dbQuery(`DELETE FROM learners`);
  });

  afterAll(async () => {
    await closeDbPools();
    vi.unstubAllEnvs();
    await fixture.cleanup();
    await db.drop();
  });

  it('transfers completed Lesson 1.1.1 progress, chat, widgets & quiz on signUpAction, clears guest cookie, and redirects to next lesson', async () => {
    // 1. Guest opens Lesson 1.1.1, sends a Tutor message, completes quiz & lesson
    const openRes = await sessionPost(
      new Request(`${ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'x-forwarded-for': '203.0.113.55' },
      })
    );
    const guestCookieVal = extractGuestCookieValue(openRes);
    const guestCookieHeader = `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(guestCookieVal)}`;
    const guestSession = (await openRes.json()) as SessionStateResponse;

    const tutorRes = await tutorPost(
      new Request(`${ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          Cookie: guestCookieHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId: guestSession.sessionId,
          logicalTurnId: 'lt_guest_transfer_1',
          messages: [
            { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Explain stop_reason' }] },
          ],
        }),
      })
    );
    expect(tutorRes.status).toBe(200);
    await tutorRes.text();

    await progressPost(
      new Request(`${ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: guestCookieHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: guestSession.sessionId, action: 'start_quiz' }),
      })
    );
    for (const [idx, [surfaceId, optId]] of [
      [Q1_SURFACE_ID, Q1_CORRECT],
      [Q2_SURFACE_ID, Q2_CORRECT],
      [Q3_SURFACE_ID, Q3_CORRECT],
    ].entries()) {
      await rpcPost(
        new Request(`${ORIGIN}/api/a2ui/rpc`, {
          method: 'POST',
          headers: { Origin: ORIGIN, Cookie: guestCookieHeader, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: guestSession.sessionId,
            surfaceId,
            submissionId: `tr_q_${idx}`,
            fn: 'checkConceptAnswer',
            args: { selectedOptionId: optId },
          }),
        })
      );
    }
    await progressPost(
      new Request(`${ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: guestCookieHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: guestSession.sessionId, action: 'complete_lesson' }),
      })
    );

    // 2. Guest signs up with returnTo=/lessons/topic-1-1-lesson-2
    server.cookies.set(GUEST_SESSION_COOKIE_NAME, guestCookieVal);
    const newUser = workOsUser('user_from_guest_signup', 'new-guest@example.test');
    stubWorkOs((p) =>
      p === '/user_management/users' ? Response.json(newUser, { status: 201 }) : authenticatedResponse(newUser)
    );

    const signUpRes = await runAction(signUpAction, {
      email: 'new-guest@example.test',
      password: PASSWORD,
      returnTo: '/lessons/topic-1-1-lesson-2',
    });

    expect(signUpRes.redirect?.pathname).toBe('/lessons/topic-1-1-lesson-2');
    // Guest cookie must be cleared
    expect(server.cookies.get(GUEST_SESSION_COOKIE_NAME)).toBeUndefined();

    // Guest learner row deleted; real account owns the exact session, chat, widgets & completed progress
    const guestRowCheck = await dbQuery(`SELECT 1 FROM learners WHERE id = $1`, [
      guestSession.learnerId,
    ]);
    expect(guestRowCheck.rows).toHaveLength(0);

    const signedInCookie = `${TEST_SESSION_COOKIE_NAME}=${mintTestSessionToken({
      workosUserId: 'user_from_guest_signup',
      email: 'new-guest@example.test',
    })}`;
    const afterSessionRes = await sessionGet(
      new Request(`${ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { Cookie: signedInCookie },
      })
    );
    expect(afterSessionRes.status).toBe(200);
    const afterSession = (await afterSessionRes.json()) as SessionStateResponse;
    expect(afterSession.sessionId).toBe(guestSession.sessionId);
    expect(afterSession.isGuest).toBeUndefined();
    expect(afterSession.progress?.status).toBe('completed');
    expect(afterSession.lessonView).toBe('complete');
    expect(
      afterSession.messages.some((m) =>
        m.parts.some((p) => p.type === 'text' && p.text.includes('Explain stop_reason'))
      )
    ).toBe(true);
    expect(afterSession.surfaces.some((s) => s.surfaceId === Q1_SURFACE_ID)).toBe(true);

    // Guest spend row survived with learner_id = NULL and is_guest = TRUE!
    const spendRows = await dbQuery<{ learner_id: string | null; is_guest: boolean }>(
      `SELECT learner_id, is_guest FROM spend_reservations WHERE logical_turn_id = 'lt_guest_transfer_1'`
    );
    expect(spendRows.rows).toEqual([{ learner_id: null, is_guest: true }]);
  });

  it('keeps the existing account progress if the account already has progress in Lesson 1.1.1 on signInAction', async () => {
    // 1. Existing account starts Lesson 1.1.1 and advances to Step 3 with its own message
    const existingCookie = `${TEST_SESSION_COOKIE_NAME}=${mintTestSessionToken({
      workosUserId: 'user_existing_progress',
      email: 'existing@example.test',
    })}`;
    const existingOpen = await sessionGet(
      new Request(`${ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { Cookie: existingCookie },
      })
    );
    const existingSession = (await existingOpen.json()) as SessionStateResponse;
    await progressPost(
      new Request(`${ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: existingCookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: existingSession.sessionId,
          action: 'go_to_beat',
          beatIndex: 2,
        }),
      })
    );

    // 2. Separate guest opens Lesson 1.1.1 on Step 1
    const guestOpen = await sessionPost(
      new Request(`${ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'x-forwarded-for': '203.0.113.56' },
      })
    );
    const guestCookieVal = extractGuestCookieValue(guestOpen);
    const guestSession = (await guestOpen.json()) as SessionStateResponse;

    // 3. Guest signs into existing account
    server.cookies.set(GUEST_SESSION_COOKIE_NAME, guestCookieVal);
    stubWorkOs(() => authenticatedResponse(workOsUser('user_existing_progress', 'existing@example.test')));
    const signInRes = await runAction(signInAction, {
      email: 'existing@example.test',
      password: PASSWORD,
      returnTo: '/course',
    });
    expect(signInRes.redirect?.pathname).toBe('/course');
    expect(server.cookies.get(GUEST_SESSION_COOKIE_NAME)).toBeUndefined();

    // Existing account's Step 3 session is kept untouched and guest row is deleted!
    const guestRowCheck = await dbQuery(`SELECT 1 FROM learners WHERE id = $1`, [
      guestSession.learnerId,
    ]);
    expect(guestRowCheck.rows).toHaveLength(0);

    const verifyRes = await sessionGet(
      new Request(`${ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { Cookie: existingCookie },
      })
    );
    const verifySession = (await verifyRes.json()) as SessionStateResponse;
    expect(verifySession.sessionId).toBe(existingSession.sessionId);
    expect(verifySession.progress?.currentBeatIndex).toBe(2);
  });

  it('transfers guest Lesson 1.1.1 progress during Google OAuth GET /callback and clears the guest cookie', async () => {
    const guestOpen = await sessionPost(
      new Request(`${ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'x-forwarded-for': '203.0.113.57' },
      })
    );
    const guestCookieVal = extractGuestCookieValue(guestOpen);
    const guestCookieHeader = `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(guestCookieVal)}`;
    const guestSession = (await guestOpen.json()) as SessionStateResponse;

    await progressPost(
      new Request(`${ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: guestCookieHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: guestSession.sessionId,
          action: 'go_to_beat',
          beatIndex: 1,
        }),
      })
    );

    const start = await googleSignIn(
      new NextRequest(`${ORIGIN}/sign-in/google?returnTo=%2Flessons%2Ftopic-1-1-lesson-2`)
    );
    const authorization = new URL(start.headers.get('location')!);
    const state = authorization.searchParams.get('state')!;
    const verifier = server.cookies.getAll().find((c) => c.value === state)!;

    stubWorkOs(() => authenticatedResponse(workOsUser('user_google_transfer', 'google-tr@example.test')));
    const cbRes = await callbackGet(
      new NextRequest(`${ORIGIN}/callback?code=fixture-code&state=${encodeURIComponent(state)}`, {
        headers: {
          accept: 'text/html',
          cookie: `${verifier.name}=${verifier.value}; ${guestCookieHeader}`,
        },
      })
    );

    expect([302, 307]).toContain(cbRes.status);
    expect(cbRes.headers.get('location')).toBe(`${ORIGIN}/lessons/topic-1-1-lesson-2`);
    expect(
      cbRes.headers
        .getSetCookie()
        .some((c) => c.startsWith(`${GUEST_SESSION_COOKIE_NAME}=`) && /Max-Age=0/i.test(c))
    ).toBe(true);

    const signedInCookie = `${TEST_SESSION_COOKIE_NAME}=${mintTestSessionToken({
      workosUserId: 'user_google_transfer',
      email: 'google-tr@example.test',
    })}`;
    const afterRes = await sessionGet(
      new Request(`${ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { Cookie: signedInCookie },
      })
    );
    const afterSession = (await afterRes.json()) as SessionStateResponse;
    expect(afterSession.sessionId).toBe(guestSession.sessionId);
    expect(afterSession.progress?.currentBeatIndex).toBe(1);
  });

  it('transfers guest Lesson 1.1.1 progress during POST /auth/test-session and clears the guest cookie', async () => {
    const guestOpen = await sessionPost(
      new Request(`${ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'x-forwarded-for': '203.0.113.58' },
      })
    );
    const guestCookieVal = extractGuestCookieValue(guestOpen);
    const guestCookieHeader = `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(guestCookieVal)}`;
    const guestSession = (await guestOpen.json()) as SessionStateResponse;

    await progressPost(
      new Request(`${ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: guestCookieHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: guestSession.sessionId,
          action: 'go_to_beat',
          beatIndex: 2,
        }),
      })
    );

    // A guest Tutor turn is still streaming in this process when the guest signs in.
    await dbQuery(
      `INSERT INTO turns (id, session_id, learner_id, logical_turn_id, generation, status,
                          lease_expires_at, resolved_namespace)
       SELECT 'turn_guest_live', id, learner_id, 'lt_guest_live', 1, 'running',
              now() + interval '2 minutes', pinned_corpus_namespace
         FROM tutor_sessions WHERE id = $1`,
      [guestSession.sessionId]
    );
    const guestTurn = new AbortController();
    registerActiveTurnAbort('turn_guest_live', guestTurn);

    const testAuthRes = await testSessionPost(
      new Request(`${ORIGIN}/auth/test-session`, {
        method: 'POST',
        headers: {
          Origin: ORIGIN,
          Cookie: guestCookieHeader,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          workosUserId: 'wos_test_session_transfer',
          email: 'test-tr@example.test',
        }),
      })
    );
    expect(testAuthRes.status).toBe(200);
    expect(guestTurn.signal.aborted).toBe(true);
    expect(
      testAuthRes.headers
        .getSetCookie()
        .some((c) => c.startsWith(`${GUEST_SESSION_COOKIE_NAME}=`) && /Max-Age=0/i.test(c))
    ).toBe(true);

    const signedInCookie = testAuthRes.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${TEST_SESSION_COOKIE_NAME}=`))!
      .split(';')[0];

    const afterRes = await sessionGet(
      new Request(`${ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { Cookie: signedInCookie },
      })
    );
    const afterSession = (await afterRes.json()) as SessionStateResponse;
    expect(afterSession.sessionId).toBe(guestSession.sessionId);
    expect(afterSession.progress?.currentBeatIndex).toBe(2);
  });

  it('never fails sign-in when stopping the guest turns goes wrong', async () => {
    const broken = new AbortController();
    vi.spyOn(broken, 'abort').mockImplementation(() => {
      throw new Error('abort failed');
    });
    registerActiveTurnAbort('turn_guest_broken', broken);
    await expect(stopTransferredGuestTurns(['turn_guest_broken', 'turn_gone'])).resolves.toBeUndefined();

    vi.doMock('@/lib/ai/tutor-turn-engine', () => {
      throw new Error('engine failed to load');
    });
    try {
      await expect(stopTransferredGuestTurns(['turn_any'])).resolves.toBeUndefined();
    } finally {
      vi.doUnmock('@/lib/ai/tutor-turn-engine');
    }
  });

  it('transfers guest Lesson 1.1.1 progress during verifyEmailAction and clears the guest cookie (flaky-missing-tests-F5)', async () => {
    const guestOpen = await sessionPost(
      new Request(`${ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        method: 'POST',
        headers: { Origin: ORIGIN, 'x-forwarded-for': '203.0.113.59' },
      })
    );
    const guestCookieVal = extractGuestCookieValue(guestOpen);
    const guestCookieHeader = `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(guestCookieVal)}`;
    const guestSession = (await guestOpen.json()) as SessionStateResponse;

    await progressPost(
      new Request(`${ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: guestCookieHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: guestSession.sessionId,
          action: 'go_to_beat',
          beatIndex: 1,
        }),
      })
    );

    server.cookies.set(GUEST_SESSION_COOKIE_NAME, guestCookieVal);
    stubWorkOs((url) => {
      if (url.endsWith('/user_management/users')) {
        return new Response(
          JSON.stringify(workOsUser('user_verify_email_tr', 'verify-tr@example.test')),
          { status: 201, headers: { 'content-type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          code: 'email_verification_required',
          message: 'Email verification required',
          pending_authentication_token: 'pending_tok_verify_1',
          email: 'verify-tr@example.test',
        }),
        { status: 403, headers: { 'content-type': 'application/json' } }
      );
    });
    const signUpPending = await runAction(signUpAction, {
      email: 'verify-tr@example.test',
      password: PASSWORD,
      returnTo: '/lessons/topic-1-1-lesson-2',
    });
    expect(signUpPending.redirect?.pathname).toBe('/verify-email');

    // Now verify email with code -> transfers guest progress & clears guest cookie!
    stubWorkOs(() => authenticatedResponse(workOsUser('user_verify_email_tr', 'verify-tr@example.test')));
    const verifyRes = await runAction(verifyEmailAction, {
      code: '123456',
    });
    expect(verifyRes.redirect?.pathname).toBe('/lessons/topic-1-1-lesson-2');
    expect(server.cookies.get(GUEST_SESSION_COOKIE_NAME)).toBeUndefined();

    const signedInCookie = `${TEST_SESSION_COOKIE_NAME}=${mintTestSessionToken({
      workosUserId: 'user_verify_email_tr',
      email: 'verify-tr@example.test',
    })}`;
    const afterRes = await sessionGet(
      new Request(`${ORIGIN}/api/lesson/session?lessonId=${GUEST_LESSON_ID}`, {
        headers: { Cookie: signedInCookie },
      })
    );
    expect(afterRes.status).toBe(200);
    const afterSession = (await afterRes.json()) as SessionStateResponse;
    expect(afterSession.sessionId).toBe(guestSession.sessionId);
    expect(afterSession.progress?.currentBeatIndex).toBe(1);
  });
});
