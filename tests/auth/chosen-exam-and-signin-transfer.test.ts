import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { signInAction, signUpAction, verifyEmailAction } from '@/app/(auth)/actions';
import { GET as googleSignIn } from '@/app/(auth)/sign-in/google/route';
import { POST as examChoicePost } from '@/app/api/exam-choice/route';
import { GET as authCallbackGet } from '@/app/auth/callback/route';
import { POST as testSessionPost } from '@/app/auth/test-session/route';
import { GET as callbackGet } from '@/app/callback/route';
import {
  CHOSEN_EXAM_COOKIE_NAME,
  applyInitialChosenExamOnSignIn,
  resolvePageExam,
  resolveSharedLessonExam,
} from '@/lib/auth/chosen-exam';
import type { AuthFormState } from '@/lib/auth/form-state';
import {
  GUEST_LESSON_ID,
  GUEST_SESSION_COOKIE_NAME,
  createGuestLearnerWithIpLimit,
} from '@/lib/auth/guest';
import { OAUTH_RETURN_TO_COOKIE } from '@/lib/auth/oauth-return-to';
import {
  PENDING_VERIFICATION_COOKIE,
  readPendingVerification,
} from '@/lib/auth/pending-verification';
import { openExams, openExamsForLesson } from '@/lib/content/exam-visibility';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import {
  TEST_SESSION_COOKIE_NAME,
  createFixedClock,
  mintTestSessionToken,
  resetAllTestAdapters,
  setServerClock,
  setWorkOsTestAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const ORIGIN = 'https://introspect.example.test';
const HTTP_ORIGIN = 'http://127.0.0.1:3220';
const PASSWORD = 'Chosen-exam-passphrase-123!';
const PENDING_TOKEN = 'pending_auth_token_220_fixture';

const CCARF_RELEASE = 'rel-220-ccarf-v1';
const CCARF_NS = 'ns-220-ccarf-v1';
const DEMOF_RELEASE = 'rel-220-demof-v1';
const DEMOF_NS = 'ns-220-demof-v1';
const DEMOF_OWN_LESSON_ID = 'demof-own-lesson-1';

const server = vi.hoisted(() => {
  vi.stubEnv('AUTH_SIGN_UP_ENABLED', 'true');
  vi.stubEnv('WORKOS_CLIENT_ID', 'client_220_chosen_exam_fixture');
  vi.stubEnv('WORKOS_API_KEY', 'sk_test_220_chosen_exam_fixture');
  vi.stubEnv('WORKOS_API_HOSTNAME', 'api.workos.com');
  vi.stubEnv('WORKOS_COOKIE_NAME', 'chosen-exam-fixture-session');
  vi.stubEnv('WORKOS_COOKIE_PASSWORD', 'chosen-exam-fixture-password-32ch');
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
const jwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'chosen-exam-key', alg: 'RS256' };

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
    refresh_token: 'refresh_220_fixture',
    authentication_method: 'Password',
  });
}

function emailVerificationRequiredResponse(email: string) {
  return Response.json(
    {
      code: 'email_verification_required',
      message: 'Email ownership must be verified before authentication.',
      pending_authentication_token: PENDING_TOKEN,
      email_verification_id: 'email_verification_220_fixture',
      email,
    },
    { status: 403 }
  );
}

function stubWorkOs(handler: (path: string, body: Record<string, unknown>) => Response) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== 'api.workos.com') {
      throw new Error(`Unexpected host: ${url.hostname}`);
    }
    if (url.pathname.startsWith('/sso/jwks/')) return Response.json({ keys: [jwk] });
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    return handler(url.pathname, body);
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

function extractSetCookieRaw(response: Response, cookieName: string): string | null {
  return response.headers.getSetCookie().find((c) => c.startsWith(`${cookieName}=`)) ?? null;
}

function extractCookieValue(response: Response, cookieName: string): string | null {
  const raw = extractSetCookieRaw(response, cookieName);
  if (!raw) return null;
  const pair = raw.split(';')[0] ?? '';
  const eq = pair.indexOf('=');
  return eq >= 0 ? decodeURIComponent(pair.slice(eq + 1)) : null;
}

async function seedExamReleases(pool: Pool): Promise<void> {
  // 1. ccar-f release (row 1)
  await pool.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, exam_id)
     VALUES ($1, $2, 'v1', '{}'::jsonb, 'ccar-f')`,
    [CCARF_RELEASE, `hash_${CCARF_RELEASE}`]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace) VALUES ($1, $2)`,
    [CCARF_RELEASE, CCARF_NS]
  );
  await pool.query(
    `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version)
     VALUES ($1, 'ccar-f-course', 'Architect Foundations', 'CCAR-F', '1.2')`,
    [CCARF_RELEASE]
  );
  await pool.query(
    `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
     VALUES ($1, 'd1', 'ccar-f-course', 'Domain 1', 100, 1)`,
    [CCARF_RELEASE]
  );
  await pool.query(
    `INSERT INTO topics (content_release_id, topic_id, domain_id, title, display_order)
     VALUES ($1, 'topic-1-1', 'd1', 'Topic 1.1', 1)`,
    [CCARF_RELEASE]
  );
  await pool.query(
    `INSERT INTO lessons (content_release_id, lesson_id, topic_id, title, slug, display_order, is_lab, blueprint_json, content_sha256)
     VALUES
       ($1, 'topic-1-1-lesson-1', 'topic-1-1', 'Agent Loops', 'agent-loops', 1, FALSE, '{"teaching_beats":[]}'::jsonb, 'sha_ccar_l1'),
       ($1, 'topic-1-1-lesson-2', 'topic-1-1', 'Tool Errors', 'tool-errors', 2, FALSE, '{"teaching_beats":[]}'::jsonb, 'sha_ccar_l2')`,
    [CCARF_RELEASE]
  );

  // 2. demo-f release (row 90) sharing topic-1-1-lesson-1 as first Lesson + its own lesson
  await pool.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, exam_id)
     VALUES ($1, $2, 'v1', '{}'::jsonb, 'demo-f')`,
    [DEMOF_RELEASE, `hash_${DEMOF_RELEASE}`]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace) VALUES ($1, $2)`,
    [DEMOF_RELEASE, DEMOF_NS]
  );
  await pool.query(
    `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version)
     VALUES ($1, 'demo-f-course', 'Demo Foundations', 'DEMO-F', '1.0')`,
    [DEMOF_RELEASE]
  );
  await pool.query(
    `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
     VALUES ($1, 'demof-d1', 'demo-f-course', 'Demo Domain 1', 100, 1)`,
    [DEMOF_RELEASE]
  );
  await pool.query(
    `INSERT INTO topics (content_release_id, topic_id, domain_id, title, display_order)
     VALUES ($1, 'demof-topic-requests', 'demof-d1', 'Demo Requests', 1)`,
    [DEMOF_RELEASE]
  );
  await pool.query(
    `INSERT INTO lessons (content_release_id, lesson_id, topic_id, title, slug, display_order, is_lab, blueprint_json, content_sha256)
     VALUES
       ($1, 'topic-1-1-lesson-1', 'demof-topic-requests', 'Agent Loops', 'agent-loops', 1, FALSE, '{"teaching_beats":[]}'::jsonb, 'sha_ccar_l1'),
       ($1, $2, 'demof-topic-requests', 'Demo Own Lesson', 'demo-own', 2, FALSE, '{"teaching_beats":[]}'::jsonb, 'sha_demof_own_1')`,
    [DEMOF_RELEASE, DEMOF_OWN_LESSON_ID]
  );

  // Activate both as visitor-live initially
  await pool.query(
    `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, exam_id, live_since)
     VALUES
       (1, $1, $2, 'ccar-f', NOW()),
       (90, $3, $4, 'demo-f', NOW())`,
    [CCARF_RELEASE, CCARF_NS, DEMOF_RELEASE, DEMOF_NS]
  );
}

async function setDemoFLive(isLive: boolean): Promise<void> {
  await dbQuery(
    `UPDATE active_release
        SET live_since = CASE WHEN $1 THEN NOW() ELSE NULL END
      WHERE exam_id = 'demo-f'`,
    [isLive]
  );
  clearImmutableReleaseCachesForTests(await getDbPool());
}

async function createCompletedGuestLesson111(ip: string): Promise<{
  guestLearnerId: string;
  cookieToken: string;
  sessionId: string;
}> {
  const created = await createGuestLearnerWithIpLimit({
    request: new Request(ORIGIN, {
      headers: { 'x-forwarded-for': ip },
    }),
  });
  expect(created.ok).toBe(true);
  if (!created.ok) {
    throw new Error('Failed to create guest learner');
  }

  const guestLearnerId = created.learner.learnerId;
  const sessionId = `sess_${crypto.randomUUID()}`;
  await dbQuery(
    `INSERT INTO tutor_sessions (
       id, learner_id, session_kind, lesson_id, pinned_content_release_id, pinned_corpus_namespace
     )
     VALUES ($1, $2, 'lesson', $3, $4, $5)`,
    [sessionId, guestLearnerId, GUEST_LESSON_ID, DEMOF_RELEASE, DEMOF_NS]
  );

  await dbQuery(
    `INSERT INTO lesson_progress (
       learner_id, lesson_id, status, current_beat_index, completed_beats_json,
       completed_at, worked_by_exam
     )
     VALUES ($1, $2, 'completed', 2, '[0,1,2]'::jsonb, NOW(), '{"demo-f":"2026-12-30T10:00:00.000Z"}'::jsonb)`,
    [guestLearnerId, GUEST_LESSON_ID]
  );

  return {
    guestLearnerId,
    cookieToken: created.token,
    sessionId,
  };
}

async function getLearnerRowByWorkOsId(workosUserId: string) {
  const res = await dbQuery<{ id: string; chosen_exam_id: string | null }>(
    `SELECT id, chosen_exam_id FROM learners WHERE workos_user_id = $1`,
    [workosUserId]
  );
  return res.rows[0] ?? null;
}

describe('Chosen Exam API, fallback semantics, Google OAuth returnTo, and all 4 sign-in transfer paths (#220)', () => {
  let testDb: IsolatedTestDatabase;
  let originalDatabaseUrl: string | undefined;
  let originalUnpooledUrl: string | undefined;

  beforeAll(async () => {
    originalDatabaseUrl = process.env.DATABASE_URL;
    originalUnpooledUrl = process.env.DATABASE_URL_UNPOOLED;
    testDb = await createIsolatedTestDatabase('chosen_exam_220');
    process.env.DATABASE_URL = testDb.connectionString;
    process.env.DATABASE_URL_UNPOOLED = testDb.connectionString;
    await closeDbPools();
    await runMigrations({ connectionString: testDb.connectionString });
    await seedExamReleases(await getDbPool());
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalUnpooledUrl === undefined) delete process.env.DATABASE_URL_UNPOOLED;
    else process.env.DATABASE_URL_UNPOOLED = originalUnpooledUrl;
    await testDb.drop();
  });

  beforeEach(async () => {
    resetAllTestAdapters();
    setServerClock(createFixedClock('2026-12-30T10:00:00.000Z'));
    server.reset();
    server.requestHeaders = new Headers({
      host: new URL(ORIGIN).host,
      origin: ORIGIN,
      'x-forwarded-proto': 'https',
    });
    await setDemoFLive(true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetAllTestAdapters();
  });

  describe('POST /api/exam-choice & strict writer rule', () => {
    it('enforces CSRF, payload schema, signed-out account_menu 401, and closed/unknown 404 with zero writes', async () => {
      // Cross-origin CSRF rejected
      const csrfRes = await examChoicePost(
        new Request(`${ORIGIN}/api/exam-choice`, {
          method: 'POST',
          headers: {
            Origin: 'https://evil.example',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ exam: 'demo-f', source: 'home' }),
        })
      );
      expect(csrfRes.status).toBe(403);
      expect(csrfRes.headers.get('cache-control')).toBe('private, no-store, max-age=0');
      expect(csrfRes.headers.get('vary')).toBe('Cookie, Authorization');

      // Invalid payload rejected with 400
      const badBodyRes = await examChoicePost(
        new Request(`${ORIGIN}/api/exam-choice`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ exam: 'demo-f', source: 'unknown_source' }),
        })
      );
      expect(badBodyRes.status).toBe(400);

      // Signed-out account_menu rejected with 401 and zero cookies
      const unauthMenuRes = await examChoicePost(
        new Request(`${ORIGIN}/api/exam-choice`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ exam: 'demo-f', source: 'account_menu' }),
        })
      );
      expect(unauthMenuRes.status).toBe(401);
      expect(unauthMenuRes.headers.getSetCookie()).toHaveLength(0);

      // Unknown exam rejected with 404 and zero cookies
      const unknownRes = await examChoicePost(
        new Request(`${ORIGIN}/api/exam-choice`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ exam: 'not-a-real-exam', source: 'home' }),
        })
      );
      expect(unknownRes.status).toBe(404);
      expect(unknownRes.headers.getSetCookie()).toHaveLength(0);

      // Closed exam (demo-f live_since = NULL) rejected with 404 and zero writes
      await setDemoFLive(false);
      const learner = await upsertLearnerByWorkOsUserId('user_closed_404', 'closed404@example.test');
      const learnerCookie = `${TEST_SESSION_COOKIE_NAME}=${mintTestSessionToken({
        workosUserId: learner.workosUserId,
        email: learner.email,
      })}`;

      const visitorClosedRes = await examChoicePost(
        new Request(`${ORIGIN}/api/exam-choice`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ exam: 'demo-f', source: 'home' }),
        })
      );
      expect(visitorClosedRes.status).toBe(404);
      expect(visitorClosedRes.headers.getSetCookie()).toHaveLength(0);

      const signedInClosedRes = await examChoicePost(
        new Request(`${ORIGIN}/api/exam-choice`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Cookie: learnerCookie,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ exam: 'demo-f', source: 'account_menu' }),
        })
      );
      expect(signedInClosedRes.status).toBe(404);
      expect((await getLearnerRowByWorkOsId(learner.workosUserId))?.chosen_exam_id).toBeNull();
    });

    it('sets HttpOnly 1-year introspect-exam cookie for visitors on home and returns exam-aware /course/overview redirect', async () => {
      // 2 open courses -> carries ?exam=demo-f
      const httpsRes = await examChoicePost(
        new Request(`${ORIGIN}/api/exam-choice`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ exam: 'demo-f', source: 'home' }),
        })
      );
      expect(httpsRes.status).toBe(200);
      expect(httpsRes.headers.get('cache-control')).toBe('private, no-store, max-age=0');
      expect(httpsRes.headers.get('vary')).toBe('Cookie, Authorization');
      expect(await httpsRes.json()).toEqual({
        ok: true,
        exam: 'demo-f',
        redirectTo: '/course/overview?exam=demo-f',
      });
      const setCookie = extractSetCookieRaw(httpsRes, CHOSEN_EXAM_COOKIE_NAME);
      expect(setCookie).toBeTruthy();
      expect(setCookie).toContain(`${CHOSEN_EXAM_COOKIE_NAME}=demo-f`);
      expect(setCookie).toMatch(/HttpOnly/i);
      expect(setCookie).toMatch(/SameSite=Lax/i);
      expect(setCookie).toMatch(/Path=\//i);
      expect(setCookie).toMatch(/Max-Age=31536000/i);
      expect(setCookie).toMatch(/Secure/i);

      // Plain HTTP omits Secure attribute; 1 open course omits ?exam=
      await setDemoFLive(false);
      const httpRes = await examChoicePost(
        new Request(`${HTTP_ORIGIN}/api/exam-choice`, {
          method: 'POST',
          headers: { Origin: HTTP_ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({ exam: 'ccar-f', source: 'home' }),
        })
      );
      expect(httpRes.status).toBe(200);
      expect(await httpRes.json()).toEqual({
        ok: true,
        exam: 'ccar-f',
        redirectTo: '/course/overview',
      });
      const httpCookie = extractSetCookieRaw(httpRes, CHOSEN_EXAM_COOKIE_NAME);
      expect(httpCookie).toContain(`${CHOSEN_EXAM_COOKIE_NAME}=ccar-f`);
      expect(httpCookie).not.toMatch(/Secure/i);
    });

    it('updates learners.chosen_exam_id for signed-in learners (home and account_menu) and supports preview learners on hidden courses', async () => {
      const learner = await upsertLearnerByWorkOsUserId('user_choice_writer', 'writer@example.test');
      const cookie = `${TEST_SESSION_COOKIE_NAME}=${mintTestSessionToken({
        workosUserId: learner.workosUserId,
        email: learner.email,
      })}`;

      const homeRes = await examChoicePost(
        new Request(`${ORIGIN}/api/exam-choice`, {
          method: 'POST',
          headers: { Origin: ORIGIN, Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ exam: 'demo-f', source: 'home' }),
        })
      );
      expect(homeRes.status).toBe(200);
      expect(await homeRes.json()).toEqual({
        ok: true,
        exam: 'demo-f',
        redirectTo: '/course?exam=demo-f',
      });
      expect(extractSetCookieRaw(homeRes, CHOSEN_EXAM_COOKIE_NAME)).toBeNull();
      expect((await getLearnerRowByWorkOsId(learner.workosUserId))?.chosen_exam_id).toBe('demo-f');

      const menuRes = await examChoicePost(
        new Request(`${ORIGIN}/api/exam-choice`, {
          method: 'POST',
          headers: { Origin: ORIGIN, Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ exam: 'ccar-f', source: 'account_menu' }),
        })
      );
      expect(menuRes.status).toBe(200);
      expect(await menuRes.json()).toEqual({
        ok: true,
        exam: 'ccar-f',
        redirectTo: '/course?exam=ccar-f',
      });
      expect((await getLearnerRowByWorkOsId(learner.workosUserId))?.chosen_exam_id).toBe('ccar-f');

      // Preview learner can save hidden demo-f via account_menu
      await setDemoFLive(false);
      await dbQuery(`UPDATE learners SET can_open_hidden_courses = TRUE WHERE id = $1`, [learner.id]);
      const previewRes = await examChoicePost(
        new Request(`${ORIGIN}/api/exam-choice`, {
          method: 'POST',
          headers: { Origin: ORIGIN, Cookie: cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify({ exam: 'demo-f', source: 'account_menu' }),
        })
      );
      expect(previewRes.status).toBe(200);
      expect(await previewRes.json()).toEqual({
        ok: true,
        exam: 'demo-f',
        redirectTo: '/course?exam=demo-f',
      });
      expect((await getLearnerRowByWorkOsId(learner.workosUserId))?.chosen_exam_id).toBe('demo-f');
    });

    it('falls back to Architect Foundations without mutating closed chosen_exam_id and enforces page/shared-lesson precedence', async () => {
      const learner = await upsertLearnerByWorkOsUserId('user_closed_fallback', 'fallback@example.test');
      await dbQuery(`UPDATE learners SET chosen_exam_id = 'demo-f' WHERE id = $1`, [learner.id]);

      // Close demo-f
      await setDemoFLive(false);
      const pool = await getDbPool();
      const openForStandard = await openExams(
        { id: learner.id, isGuest: false, canOpenHiddenCourses: false },
        pool
      );
      const resolvedPage = resolvePageExam({
        viewer: { id: learner.id, isGuest: false, chosenExamId: 'demo-f' },
        openCourses: openForStandard,
        queryExam: null,
        cookieExam: 'demo-f',
      });
      expect(resolvedPage?.exam.examCode).toBe('ccar-f');
      expect(resolvedPage?.showExamParam).toBe(false);
      expect(resolvedPage?.source).toBe('default');

      const lessonMeta = await openExamsForLesson(
        { id: learner.id, isGuest: false, canOpenHiddenCourses: false },
        GUEST_LESSON_ID,
        pool
      );
      const resolvedLesson = resolveSharedLessonExam({
        viewer: { id: learner.id, isGuest: false, chosenExamId: 'demo-f' },
        lessonOpenCourses: lessonMeta.openCourses,
        homeExamCode: lessonMeta.homeExamCode,
        queryExam: null,
        cookieExam: 'demo-f',
        totalOpenCourseCount: openForStandard.length,
      });
      expect(resolvedLesson?.exam.examCode).toBe('ccar-f');
      expect(resolvedLesson?.showExamParam).toBe(false);

      // Stored chosen_exam_id MUST remain 'demo-f' untouched
      expect((await getLearnerRowByWorkOsId(learner.workosUserId))?.chosen_exam_id).toBe('demo-f');

      // When both open, signed-in learner ignores introspect-exam cookie and respects ?exam= > chosen_exam_id > ccar-f
      await setDemoFLive(true);
      const bothOpen = await openExams(
        { id: learner.id, isGuest: false, canOpenHiddenCourses: false },
        pool
      );
      const ignoredCookie = resolvePageExam({
        viewer: { id: learner.id, isGuest: false, chosenExamId: null },
        openCourses: bothOpen,
        cookieExam: 'demo-f',
      });
      expect(ignoredCookie?.exam.examCode).toBe('ccar-f');
      expect(ignoredCookie?.source).toBe('default');

      const visitorCookie = resolvePageExam({
        viewer: null,
        openCourses: bothOpen,
        cookieExam: 'demo-f',
      });
      expect(visitorCookie?.exam.examCode).toBe('demo-f');
      expect(visitorCookie?.source).toBe('saved');
      expect(visitorCookie?.showExamParam).toBe(true);
    });
  });

  describe('Google OAuth returnTo signed cookie and callback recovery/clearing', () => {
    it('sets signed HttpOnly introspect-oauth-return-to and passes state=returnTo; omits cookie only when WORKOS_COOKIE_PASSWORD unset in testAdapter', async () => {
      const captured: Array<{ redirectUri: string; returnTo?: string; state?: string }> = [];
      setWorkOsTestAdapter({
        getSignInUrl: async (opts) => {
          captured.push(opts);
          return `${ORIGIN}/callback?test_code=1`;
        },
      });

      const resWithSecret = await googleSignIn(
        new NextRequest(`${ORIGIN}/sign-in/google?returnTo=%2Fcourse%3Fexam%3Ddemo-f`)
      );
      expect(resWithSecret.status).toBe(307);
      expect(captured).toHaveLength(1);
      expect(captured[0]?.returnTo).toBe('/course?exam=demo-f');
      expect(captured[0]?.state).toBe('/course?exam=demo-f');
      const oauthCookieRaw = extractSetCookieRaw(resWithSecret, OAUTH_RETURN_TO_COOKIE);
      expect(oauthCookieRaw).toBeTruthy();
      expect(oauthCookieRaw).toMatch(/HttpOnly/i);
      expect(oauthCookieRaw).toMatch(/SameSite=Lax/i);
      expect(oauthCookieRaw).toMatch(/Secure/i);

      // Test adapter branch when WORKOS_COOKIE_PASSWORD is unset -> omits cookie cleanly without throwing
      const prevSecret = process.env.WORKOS_COOKIE_PASSWORD;
      delete process.env.WORKOS_COOKIE_PASSWORD;
      try {
        const resNoSecret = await googleSignIn(
          new NextRequest(`${ORIGIN}/sign-in/google?returnTo=%2Fcourse%3Fexam%3Ddemo-f`)
        );
        expect(resNoSecret.status).toBe(307);
        expect(extractSetCookieRaw(resNoSecret, OAUTH_RETURN_TO_COOKIE)).toBeNull();
      } finally {
        process.env.WORKOS_COOKIE_PASSWORD = prevSecret;
      }
    });

    it('recovers real returnTo on email_verification_required into pending-verification and clears introspect-oauth-return-to on every callback response', async () => {
      const start = await googleSignIn(
        new NextRequest(`${ORIGIN}/sign-in/google?returnTo=%2Fcourse%3Fexam%3Ddemo-f`)
      );
      const authUrl = new URL(start.headers.get('location')!);
      const state = authUrl.searchParams.get('state')!;
      const verifier = server.cookies.getAll().find((c) => c.value === state)!;
      const oauthCookieVal = extractCookieValue(start, OAUTH_RETURN_TO_COOKIE)!;
      expect(oauthCookieVal).toBeTruthy();

      stubWorkOs(() => emailVerificationRequiredResponse('google-verify@example.test'));
      const cbVerifyRes = await authCallbackGet(
        new NextRequest(`${ORIGIN}/auth/callback?code=code_verify&state=${encodeURIComponent(state)}`, {
          headers: {
            accept: 'text/html',
            cookie: `${verifier.name}=${verifier.value}; ${OAUTH_RETURN_TO_COOKIE}=${encodeURIComponent(oauthCookieVal)}`,
          },
        })
      );

      expect([302, 307]).toContain(cbVerifyRes.status);
      expect(cbVerifyRes.headers.get('location')).toBe(`${ORIGIN}/verify-email`);
      const clearedOauth = extractSetCookieRaw(cbVerifyRes, OAUTH_RETURN_TO_COOKIE);
      expect(clearedOauth).toBeTruthy();
      expect(clearedOauth).toMatch(/Max-Age=0/i);

      const pendingCookieVal = extractCookieValue(cbVerifyRes, PENDING_VERIFICATION_COOKIE);
      expect(pendingCookieVal).toBeTruthy();
      server.cookies.set(PENDING_VERIFICATION_COOKIE, pendingCookieVal!);
      const pendingPayload = await readPendingVerification();
      expect(pendingPayload?.returnTo).toBe('/course?exam=demo-f');
      expect(pendingPayload?.google).toBe(true);

      // Generic error callback ALSO clears introspect-oauth-return-to
      const cbErrorRes = await callbackGet(
        new NextRequest(`${ORIGIN}/callback?error=access_denied`, {
          headers: {
            accept: 'text/html',
            cookie: `${OAUTH_RETURN_TO_COOKIE}=${encodeURIComponent(oauthCookieVal)}`,
          },
        })
      );
      expect(cbErrorRes.status).toBe(302);
      const clearedOnErr = extractSetCookieRaw(cbErrorRes, OAUTH_RETURN_TO_COOKIE);
      expect(clearedOnErr).toBeTruthy();
      expect(clearedOnErr).toMatch(/Max-Age=0/i);
    });
  });

  describe('All 4 sign-in transfer paths (a) cookie+guest, (b) no-cookie returnTo, (c) existing AF account', () => {
    it('Path 1 (Password sign-up/sign-in): covers (a), (b), and (c)', async () => {
      // (a) Visitor picks demo-f cookie, completes Lesson 1.1.1 as guest, signs up -> chosen_exam_id='demo-f' + guest transferred
      const guestA = await createCompletedGuestLesson111('198.51.100.11');
      server.cookies.set(CHOSEN_EXAM_COOKIE_NAME, 'demo-f');
      server.cookies.set(GUEST_SESSION_COOKIE_NAME, guestA.cookieToken);

      const userA = workOsUser('user_p1_a', 'p1a@example.test');
      stubWorkOs((path) => {
        if (path === '/user_management/users') return Response.json(userA);
        return authenticatedResponse(userA);
      });

      const resA = await runAction(signUpAction, {
        email: userA.email,
        password: PASSWORD,
        returnTo: '/course',
      });
      expect(resA.redirect?.pathname).toBe('/course');

      const rowA = await getLearnerRowByWorkOsId(userA.id);
      expect(rowA?.chosen_exam_id).toBe('demo-f');
      const progressA = await dbQuery<{ status: string }>(
        `SELECT status FROM lesson_progress WHERE learner_id = $1 AND lesson_id = $2`,
        [rowA!.id, GUEST_LESSON_ID]
      );
      expect(progressA.rows[0]?.status).toBe('completed');

      const openForA = await openExams({ id: rowA!.id, isGuest: false }, await getDbPool());
      expect(
        resolvePageExam({
          viewer: { id: rowA!.id, isGuest: false, chosenExamId: rowA!.chosen_exam_id },
          openCourses: openForA,
        })?.exam.examCode
      ).toBe('demo-f');

      // (b) No-cookie visitor signs up from /course?exam=demo-f -> saves demo-f
      server.reset();
      const userB = workOsUser('user_p1_b', 'p1b@example.test');
      stubWorkOs((path) => {
        if (path === '/user_management/users') return Response.json(userB);
        return authenticatedResponse(userB);
      });
      const resB = await runAction(signUpAction, {
        email: userB.email,
        password: PASSWORD,
        returnTo: '/course?exam=demo-f',
      });
      expect(resB.redirect?.pathname).toBe('/course');
      expect(resB.redirect?.search).toBe('?exam=demo-f');
      expect((await getLearnerRowByWorkOsId(userB.id))?.chosen_exam_id).toBe('demo-f');

      // (c) Existing Architect Foundations account (with prior progress) signs in from /course?exam=demo-f -> keeps AF, lands on demo-f
      server.reset();
      const existingC = await upsertLearnerByWorkOsUserId('user_p1_c', 'p1c@example.test');
      await dbQuery(
        `INSERT INTO lesson_progress (learner_id, lesson_id, status) VALUES ($1, $2, 'in_progress')`,
        [existingC.id, GUEST_LESSON_ID]
      );
      server.cookies.set(CHOSEN_EXAM_COOKIE_NAME, 'demo-f');
      stubWorkOs(() => authenticatedResponse(workOsUser(existingC.workosUserId, existingC.email!)));
      const resC = await runAction(signInAction, {
        email: existingC.email!,
        password: PASSWORD,
        returnTo: '/course?exam=demo-f',
      });
      expect(resC.redirect?.pathname).toBe('/course');
      expect(resC.redirect?.search).toBe('?exam=demo-f');
      expect((await getLearnerRowByWorkOsId(existingC.workosUserId))?.chosen_exam_id).toBeNull();
    });

    it('Path 2 (Email verification code): covers (a), (b), and (c)', async () => {
      // (a) cookie + guest -> signUpAction returns email_verification_required -> verifyEmailAction transfers chosen_exam_id BEFORE guest progress
      const guestA = await createCompletedGuestLesson111('198.51.100.12');
      server.cookies.set(CHOSEN_EXAM_COOKIE_NAME, 'demo-f');
      server.cookies.set(GUEST_SESSION_COOKIE_NAME, guestA.cookieToken);

      const userA = workOsUser('user_p2_a', 'p2a@example.test');
      stubWorkOs((path, body) => {
        if (path === '/user_management/users') return Response.json(userA);
        if (body.grant_type === 'password') return emailVerificationRequiredResponse(userA.email);
        return authenticatedResponse(userA);
      });

      const step1A = await runAction(signUpAction, {
        email: userA.email,
        password: PASSWORD,
        returnTo: '/course',
      });
      expect(step1A.redirect?.pathname).toBe('/verify-email');

      const step2A = await runAction(verifyEmailAction, { code: '123456' });
      expect(step2A.redirect?.pathname).toBe('/course');
      const rowA = await getLearnerRowByWorkOsId(userA.id);
      expect(rowA?.chosen_exam_id).toBe('demo-f');
      const progressA = await dbQuery<{ status: string }>(
        `SELECT status FROM lesson_progress WHERE learner_id = $1 AND lesson_id = $2`,
        [rowA!.id, GUEST_LESSON_ID]
      );
      expect(progressA.rows[0]?.status).toBe('completed');

      // (b) No-cookie visitor signs up from /course?exam=demo-f via email verification
      server.reset();
      const userB = workOsUser('user_p2_b', 'p2b@example.test');
      stubWorkOs((path, body) => {
        if (path === '/user_management/users') return Response.json(userB);
        if (body.grant_type === 'password') return emailVerificationRequiredResponse(userB.email);
        return authenticatedResponse(userB);
      });
      const step1B = await runAction(signUpAction, {
        email: userB.email,
        password: PASSWORD,
        returnTo: '/course?exam=demo-f',
      });
      expect(step1B.redirect?.pathname).toBe('/verify-email');
      const step2B = await runAction(verifyEmailAction, { code: '654321' });
      expect(step2B.redirect?.pathname).toBe('/course');
      expect(step2B.redirect?.search).toBe('?exam=demo-f');
      expect((await getLearnerRowByWorkOsId(userB.id))?.chosen_exam_id).toBe('demo-f');

      // (c) Existing AF account (chosen_exam_id = 'ccar-f') verifies email from /course?exam=demo-f -> keeps 'ccar-f'
      server.reset();
      const existingC = await upsertLearnerByWorkOsUserId('user_p2_c', 'p2c@example.test');
      await dbQuery(`UPDATE learners SET chosen_exam_id = 'ccar-f' WHERE id = $1`, [existingC.id]);
      const userC = workOsUser(existingC.workosUserId, existingC.email!);
      stubWorkOs((_path, body) => {
        if (body.grant_type === 'password') return emailVerificationRequiredResponse(userC.email);
        return authenticatedResponse(userC);
      });
      const step1C = await runAction(signInAction, {
        email: userC.email,
        password: PASSWORD,
        returnTo: '/course?exam=demo-f',
      });
      expect(step1C.redirect?.pathname).toBe('/verify-email');
      const step2C = await runAction(verifyEmailAction, { code: '111222' });
      expect(step2C.redirect?.pathname).toBe('/course');
      expect(step2C.redirect?.search).toBe('?exam=demo-f');
      expect((await getLearnerRowByWorkOsId(existingC.workosUserId))?.chosen_exam_id).toBe('ccar-f');
    });

    it('Path 3 (Google OAuth /sign-in/google -> /callback direct AND email_verification_required -> verifyEmailAction): covers (a), (b), and (c)', async () => {
      // (a) Direct Google OAuth with introspect-exam=demo-f cookie + completed guest Lesson 1.1.1
      const guestA = await createCompletedGuestLesson111('198.51.100.13');
      const startA = await googleSignIn(new NextRequest(`${ORIGIN}/sign-in/google?returnTo=%2Fcourse`));
      const stateA = new URL(startA.headers.get('location')!).searchParams.get('state')!;
      const verifierA = server.cookies.getAll().find((c) => c.value === stateA)!;
      const oauthCookieA = extractCookieValue(startA, OAUTH_RETURN_TO_COOKIE)!;

      const userA = workOsUser('user_p3_a', 'p3a@example.test');
      stubWorkOs(() => authenticatedResponse(userA));
      const cbA = await callbackGet(
        new NextRequest(`${ORIGIN}/callback?code=g_a&state=${encodeURIComponent(stateA)}`, {
          headers: {
            accept: 'text/html',
            cookie: [
              `${verifierA.name}=${verifierA.value}`,
              `${OAUTH_RETURN_TO_COOKIE}=${encodeURIComponent(oauthCookieA)}`,
              `${CHOSEN_EXAM_COOKIE_NAME}=demo-f`,
              `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(guestA.cookieToken)}`,
            ].join('; '),
          },
        })
      );
      expect([302, 307]).toContain(cbA.status);
      expect(cbA.headers.get('location')).toBe(`${ORIGIN}/course`);
      expect(extractSetCookieRaw(cbA, OAUTH_RETURN_TO_COOKIE)).toMatch(/Max-Age=0/i);

      const rowA = await getLearnerRowByWorkOsId(userA.id);
      expect(rowA?.chosen_exam_id).toBe('demo-f');
      const progressA = await dbQuery<{ status: string }>(
        `SELECT status FROM lesson_progress WHERE learner_id = $1 AND lesson_id = $2`,
        [rowA!.id, GUEST_LESSON_ID]
      );
      expect(progressA.rows[0]?.status).toBe('completed');

      // (b) No-cookie Google OAuth from /course?exam=demo-f hitting email_verification_required -> verifyEmailAction
      server.reset();
      const startB = await googleSignIn(
        new NextRequest(`${ORIGIN}/sign-in/google?returnTo=%2Fcourse%3Fexam%3Ddemo-f`)
      );
      const stateB = new URL(startB.headers.get('location')!).searchParams.get('state')!;
      const verifierB = server.cookies.getAll().find((c) => c.value === stateB)!;
      const oauthCookieB = extractCookieValue(startB, OAUTH_RETURN_TO_COOKIE)!;

      const userB = workOsUser('user_p3_b', 'p3b@example.test');
      stubWorkOs(() => emailVerificationRequiredResponse(userB.email));
      const cbB = await callbackGet(
        new NextRequest(`${ORIGIN}/callback?code=g_b&state=${encodeURIComponent(stateB)}`, {
          headers: {
            accept: 'text/html',
            cookie: [
              `${verifierB.name}=${verifierB.value}`,
              `${OAUTH_RETURN_TO_COOKIE}=${encodeURIComponent(oauthCookieB)}`,
            ].join('; '),
          },
        })
      );
      expect(cbB.headers.get('location')).toBe(`${ORIGIN}/verify-email`);
      const pendingB = extractCookieValue(cbB, PENDING_VERIFICATION_COOKIE)!;
      server.cookies.set(PENDING_VERIFICATION_COOKIE, pendingB);

      stubWorkOs(() => authenticatedResponse(userB));
      const verifyB = await runAction(verifyEmailAction, { code: '777888' });
      expect(verifyB.redirect?.pathname).toBe('/course');
      expect(verifyB.redirect?.search).toBe('?exam=demo-f');
      expect((await getLearnerRowByWorkOsId(userB.id))?.chosen_exam_id).toBe('demo-f');

      // (c) Existing AF account (with chosen_exam_id = 'ccar-f') signing in via Google OAuth from /course?exam=demo-f
      server.reset();
      const existingC = await upsertLearnerByWorkOsUserId('user_p3_c', 'p3c@example.test');
      await dbQuery(`UPDATE learners SET chosen_exam_id = 'ccar-f' WHERE id = $1`, [existingC.id]);
      const startC = await googleSignIn(
        new NextRequest(`${ORIGIN}/sign-in/google?returnTo=%2Fcourse%3Fexam%3Ddemo-f`)
      );
      const stateC = new URL(startC.headers.get('location')!).searchParams.get('state')!;
      const verifierC = server.cookies.getAll().find((c) => c.value === stateC)!;
      const oauthCookieC = extractCookieValue(startC, OAUTH_RETURN_TO_COOKIE)!;

      stubWorkOs(() => authenticatedResponse(workOsUser(existingC.workosUserId, existingC.email!)));
      const cbC = await callbackGet(
        new NextRequest(`${ORIGIN}/callback?code=g_c&state=${encodeURIComponent(stateC)}`, {
          headers: {
            accept: 'text/html',
            cookie: [
              `${verifierC.name}=${verifierC.value}`,
              `${OAUTH_RETURN_TO_COOKIE}=${encodeURIComponent(oauthCookieC)}`,
              `${CHOSEN_EXAM_COOKIE_NAME}=demo-f`,
            ].join('; '),
          },
        })
      );
      expect(cbC.headers.get('location')).toBe(`${ORIGIN}/course?exam=demo-f`);
      expect((await getLearnerRowByWorkOsId(existingC.workosUserId))?.chosen_exam_id).toBe('ccar-f');
    });

    it('Path 4 (POST /auth/test-session with optional returnTo): covers (a), (b), and (c)', async () => {
      // (a) cookie + guest -> chosen_exam_id='demo-f' + guest transferred
      const guestA = await createCompletedGuestLesson111('198.51.100.14');
      const resA = await testSessionPost(
        new Request(`${ORIGIN}/auth/test-session`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            'Content-Type': 'application/json',
            Cookie: [
              `${CHOSEN_EXAM_COOKIE_NAME}=demo-f`,
              `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(guestA.cookieToken)}`,
            ].join('; '),
          },
          body: JSON.stringify({
            workosUserId: 'user_p4_a',
            email: 'p4a@example.test',
          }),
        })
      );
      expect(resA.status).toBe(200);
      const bodyA = (await resA.json()) as { ok: boolean; learnerId: string; guestTransferOutcome?: string };
      expect(bodyA.ok).toBe(true);
      expect(bodyA.guestTransferOutcome).toBe('transferred');
      expect((await getLearnerRowByWorkOsId('user_p4_a'))?.chosen_exam_id).toBe('demo-f');
      const progressA = await dbQuery<{ status: string }>(
        `SELECT status FROM lesson_progress WHERE learner_id = $1 AND lesson_id = $2`,
        [bodyA.learnerId, GUEST_LESSON_ID]
      );
      expect(progressA.rows[0]?.status).toBe('completed');

      // (b) No-cookie with returnTo: '/course?exam=demo-f' -> saves 'demo-f'
      const resB = await testSessionPost(
        new Request(`${ORIGIN}/auth/test-session`, {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            workosUserId: 'user_p4_b',
            email: 'p4b@example.test',
            returnTo: '/course?exam=demo-f',
          }),
        })
      );
      expect(resB.status).toBe(200);
      expect((await getLearnerRowByWorkOsId('user_p4_b'))?.chosen_exam_id).toBe('demo-f');

      // (c) Existing AF account (with attempts row) + returnTo: '/course?exam=demo-f' -> keeps chosen_exam_id untouched
      const existingC = await upsertLearnerByWorkOsUserId('user_p4_c', 'p4c@example.test');
      await dbQuery(
        `INSERT INTO attempts (
           id, learner_id, form_id, form_kind, pinned_content_release_id, pinned_corpus_namespace, status
         )
         VALUES ($1, $2, 'mock-exam-1', 'mock_exam', $3, $4, 'submitted')`,
        ['att_p4_c_existing', existingC.id, CCARF_RELEASE, CCARF_NS]
      );
      const resC = await testSessionPost(
        new Request(`${ORIGIN}/auth/test-session`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            'Content-Type': 'application/json',
            Cookie: `${CHOSEN_EXAM_COOKIE_NAME}=demo-f`,
          },
          body: JSON.stringify({
            workosUserId: existingC.workosUserId,
            email: existingC.email,
            returnTo: '/course?exam=demo-f',
          }),
        })
      );
      expect(resC.status).toBe(200);
      expect((await getLearnerRowByWorkOsId(existingC.workosUserId))?.chosen_exam_id).toBeNull();
    });

    it('resolves Exam-owned returnTo paths accurately and ignores bare Shared Lesson and /attempts/... paths', async () => {
      const pool = await getDbPool();

      const cases: Array<{
        userId: string;
        returnTo: string;
        expectedExam: string | null;
      }> = [
        { userId: 'user_rt_topic', returnTo: '/topics/demof-topic-requests', expectedExam: 'demo-f' },
        { userId: 'user_rt_tt', returnTo: '/topics/demof-topic-requests/tests/demof-tt-1', expectedExam: 'demo-f' },
        { userId: 'user_rt_mock', returnTo: '/mocks/demof-mock-1', expectedExam: 'demo-f' },
        { userId: 'user_rt_own_lesson', returnTo: `/lessons/${DEMOF_OWN_LESSON_ID}`, expectedExam: 'demo-f' },
        { userId: 'user_rt_shared_query', returnTo: '/lessons/topic-1-1-lesson-1?exam=demo-f', expectedExam: 'demo-f' },
        // Bare Shared Lesson carries NO non-AF pick
        { userId: 'user_rt_shared_bare', returnTo: '/lessons/topic-1-1-lesson-1', expectedExam: null },
        // /attempts/... carries NO pick (even with stray ?exam=)
        { userId: 'user_rt_attempt', returnTo: '/attempts/att-123/results?exam=demo-f', expectedExam: null },
        // Unknown / closed exam ignored
        { userId: 'user_rt_unknown', returnTo: '/course?exam=bogus-x', expectedExam: null },
      ];

      for (const c of cases) {
        const learner = await upsertLearnerByWorkOsUserId(c.userId, `${c.userId}@example.test`);
        const result = await applyInitialChosenExamOnSignIn({
          learner,
          cookieExam: null,
          returnTo: c.returnTo,
          db: pool,
        });
        expect(result.exam, `returnTo=${c.returnTo}`).toBe(c.expectedExam);
        expect((await getLearnerRowByWorkOsId(c.userId))?.chosen_exam_id, `DB for ${c.returnTo}`).toBe(
          c.expectedExam
        );
      }
    });
  });
});
