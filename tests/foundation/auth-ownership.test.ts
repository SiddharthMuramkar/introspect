import crypto from 'node:crypto';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { sanitizeReturnTo, verifySameOrigin } from '@/lib/auth/security';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
  setWorkOsTestAdapter,
} from '@/lib/testing/adapters';
import { GET as signInGet } from '@/app/(auth)/sign-in/google/route';
import { GET as callbackGet } from '@/app/callback/route';
import { GET as authCallbackGet } from '@/app/auth/callback/route';
import { GET as signOutGet, POST as signOutPost } from '@/app/sign-out/route';
import {
  DELETE as draftsDelete,
  GET as draftsGet,
  PUT as draftsPut,
} from '@/app/api/lesson/drafts/route';
import {
  DELETE as draftByIdDelete,
  GET as draftByIdGet,
  PATCH as draftByIdPatch,
} from '@/app/api/lesson/drafts/[draftId]/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as tutorPost } from '@/app/api/tutor/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3199';

function signRs256Jwt(params: {
  privateKey: crypto.KeyObject;
  kid: string;
  payload: Record<string, unknown>;
  headerOverrides?: Record<string, unknown>;
}): string {
  const header = {
    alg: 'RS256',
    typ: 'JWT',
    kid: params.kid,
    ...(params.headerOverrides ?? {}),
  };
  const headerB64 = Buffer.from(JSON.stringify(header), 'utf8').toString('base64url');
  const payloadB64 = Buffer.from(JSON.stringify(params.payload), 'utf8').toString('base64url');
  const signingInput = `${headerB64}.${payloadB64}`;
  const signature = crypto
    .sign('RSA-SHA256', Buffer.from(signingInput, 'utf8'), params.privateKey)
    .toString('base64url');
  return `${signingInput}.${signature}`;
}

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

describe('WorkOS AuthKit security, RS256 Bearer JWT, immutable learner ownership & locked /api/tutor', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
    WORKOS_CLIENT_ID: process.env.WORKOS_CLIENT_ID,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('auth_own');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    process.env.WORKOS_CLIENT_ID = 'client_test_introspect_123';
    await runMigrations({ connectionString: db.connectionString });
    const m1Dir = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
    await publishRelease({
      dir: m1Dir,
      releaseId: 'rel-auth-own-v1',
      namespace: 'ns-auth-own',
      releaseProfile: 'fixture_slice',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-auth-own-v1',
      namespace: 'ns-auth-own',
      releaseProfile: 'fixture_slice',
      databaseUrl: db.connectionString,
    });
    clearImmutableReleaseCachesForTests(await getDbPool());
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
    process.env.WORKOS_CLIENT_ID = prevEnv.WORKOS_CLIENT_ID;
    await db.drop();
  });

  it('validates internal redirects strictly on sanitizeReturnTo, /sign-in/google, /callback, and /auth/callback', async () => {
    expect(sanitizeReturnTo('/topics/1-3?tab=lessons#hooks')).toBe(
      '/topics/1-3?tab=lessons#hooks'
    );
    expect(sanitizeReturnTo('/')).toBe('/');
    expect(sanitizeReturnTo('https://evil.example/steal')).toBe('/');
    expect(sanitizeReturnTo('//evil.example/steal')).toBe('/');
    expect(sanitizeReturnTo('/\\evil.example/steal')).toBe('/');
    expect(sanitizeReturnTo('javascript:alert(1)')).toBe('/');
    expect(sanitizeReturnTo('  //evil.example')).toBe('/');
    expect(sanitizeReturnTo('/good\r\nSet-Cookie: evil=1')).toBe('/');
    expect(sanitizeReturnTo('')).toBe('/');
    expect(sanitizeReturnTo(null)).toBe('/');

    let capturedReturnTo: string | null = null;
    setWorkOsTestAdapter({
      async getSignInUrl(opts) {
        capturedReturnTo = opts.returnTo;
        return `https://auth.example.test/authorize?redirect_uri=${encodeURIComponent(opts.redirectUri)}&return_to=${encodeURIComponent(opts.returnTo)}`;
      },
    });

    const badSignIn = await signInGet(
      new Request(`${APP_ORIGIN}/sign-in/google?returnTo=//evil.example/phish`)
    );
    expect(badSignIn.status).toBe(307);
    expect(capturedReturnTo).toBe('/course');

    const goodSignIn = await signInGet(
      new Request(`${APP_ORIGIN}/sign-in/google?returnTo=${encodeURIComponent('/topics/1-3?view=labs')}`)
    );
    expect(goodSignIn.status).toBe(307);
    expect(capturedReturnTo).toBe('/topics/1-3?view=labs');

    // /callback and /auth/callback must reject external returnTo redirects
    const cbRes = await callbackGet(
      new NextRequest(`${APP_ORIGIN}/callback?test_code=ok&returnTo=https://evil.example/pwn`)
    );
    expect([302, 303, 307]).toContain(cbRes.status);
    expect(cbRes.headers.get('location')).toBe(`${APP_ORIGIN}/course`);

    const authCbRes = await authCallbackGet(
      new NextRequest(`${APP_ORIGIN}/auth/callback?test_code=ok&returnTo=//evil.example/pwn`)
    );
    expect([302, 303, 307]).toContain(authCbRes.status);
    expect(authCbRes.headers.get('location')).toBe(`${APP_ORIGIN}/course`);
  });

  it('verifies RS256 JWKS Bearer JWTs and NEVER falls back to cookies when an invalid Bearer token is presented', async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    const publicJwk = {
      ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>),
      kid: 'kid_test_rsa_1',
      alg: 'RS256',
      use: 'sig',
    };

    setWorkOsTestAdapter({
      async jwksFetcher() {
        return new Map([[String(publicJwk.kid), publicJwk]]);
      },
    });

    const nowSec = Math.floor(Date.now() / 1000);
    const validJwt = signRs256Jwt({
      privateKey,
      kid: 'kid_test_rsa_1',
      payload: {
        sub: 'wos_bearer_user_1',
        email: 'bearer1@example.com',
        sid: 'sid_bearer_user_1',
        auth_time: nowSec - 10,
        iss: `https://api.workos.com/user_management/${process.env.WORKOS_CLIENT_ID}`,
        exp: nowSec + 300,
        nbf: nowSec - 10,
      },
    });

    const okRes = await draftsGet(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        headers: {
          Authorization: `Bearer ${validJwt}`,
        },
      })
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { learnerId: string; workosUserId: string; email: string };
    expect(okJson.workosUserId).toBe('wos_bearer_user_1');
    expect(okJson.email).toBe('bearer1@example.com');
    expect(okJson.learnerId).toMatch(/^[0-9a-f-]{36}$/i);

    // Prepare a valid cookie for another learner
    const validCookie = mintTestSessionToken({
      workosUserId: 'wos_cookie_victim',
      email: 'cookie@example.com',
    });

    // Sanity check: cookie alone works
    const cookieOnlyRes = await draftsGet(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        headers: { Cookie: cookieHeader(validCookie) },
      })
    );
    expect(cookieOnlyRes.status).toBe(200);

    // Invalid/tampered Bearer token + valid cookie MUST return 401 (ZERO cookie fallback!)
    const tamperedJwt = `${validJwt.slice(0, -4)}AAAA`;
    const tamperedRes = await draftsGet(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        headers: {
          Authorization: `Bearer ${tamperedJwt}`,
          Cookie: cookieHeader(validCookie),
        },
      })
    );
    expect(tamperedRes.status).toBe(401);

    // Expired Bearer token + valid cookie MUST return 401
    const expiredJwt = signRs256Jwt({
      privateKey,
      kid: 'kid_test_rsa_1',
      payload: {
        sub: 'wos_bearer_user_1',
        email: 'bearer1@example.com',
        sid: 'sid_bearer_user_1',
        auth_time: nowSec - 300,
        iss: `https://api.workos.com/user_management/${process.env.WORKOS_CLIENT_ID}`,
        exp: nowSec - 120,
      },
    });
    const expiredRes = await draftsGet(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        headers: {
          Authorization: `Bearer ${expiredJwt}`,
          Cookie: cookieHeader(validCookie),
        },
      })
    );
    expect(expiredRes.status).toBe(401);

    // auth-csrf-F2: non-user access tokens (missing sid/auth_time, agent sub_type, widget sub_profile) MUST return 401
    for (const badClaims of [
      { sid: undefined },
      { auth_time: undefined },
      { sub_type: 'agent' },
      { sub_profile: 'widget' },
    ]) {
      const payload: Record<string, unknown> = {
        sub: 'wos_bearer_user_1',
        email: 'bearer1@example.com',
        sid: 'sid_bearer_user_1',
        auth_time: nowSec - 10,
        iss: `https://api.workos.com/user_management/${process.env.WORKOS_CLIENT_ID}`,
        exp: nowSec + 300,
        ...badClaims,
      };
      for (const [k, v] of Object.entries(payload)) {
        if (v === undefined) delete payload[k];
      }
      const badJwt = signRs256Jwt({ privateKey, kid: 'kid_test_rsa_1', payload });
      const badRes = await draftsGet(
        new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
          headers: { Authorization: `Bearer ${badJwt}` },
        })
      );
      expect(badRes.status).toBe(401);
    }
  });

  it('preserves learner data across email changes, strictly isolates a second WorkOS identity sharing that email, and revokes server sessions on origin-verified sign-out', async () => {
    setPineconeAdapter(
      createInMemoryPineconeAdapter([
        {
          id: 'agent-sdk-hooks#pretooluse#000',
          score: null,
          chunkText: 'PreToolUse hooks enforce deterministic refund checks.',
          headingPath: 'Hooks > PreToolUse',
          sectionKey: 'agent-sdk-hooks#pretooluse',
          docSlug: 'agent-sdk-hooks',
          sourcePortal: 'platform.claude.com',
          examDomains: ['d1'],
          taskStatements: ['1.5'],
          productArea: 'agent-sdk',
          scopeStatus: 'in_scope',
          symbols: ['PreToolUse'],
          citationUrl: 'https://platform.claude.com/docs/en/agent-sdk/hooks#pretooluse',
          docTitle: 'Agent SDK Hooks',
          docVersion: '2026-12',
          chunkIndex: 0,
          chunkCount: 1,
        },
      ])
    );

    // 1. Learner A signs in and saves a draft + initializes a lesson session
    const tokenA1 = mintTestSessionToken({
      workosUserId: 'wos_learner_alpha',
      email: 'alpha-original@example.com',
      sessionId: 'sess_alpha_1',
    });

    const saveRes = await draftsPut(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA1),
        },
        body: JSON.stringify({
          draftKey: 'lesson-1-3-notes',
          payload: { notes: 'Private PreToolUse notes from Alpha' },
        }),
      })
    );
    expect(saveRes.status).toBe(200);
    const savedDraft = (await saveRes.json()) as {
      draft: { id: string; learnerId: string; payload: { notes: string } };
    };
    const alphaLearnerId = savedDraft.draft.learnerId;
    const alphaDraftId = savedDraft.draft.id;

    const sessResA = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(tokenA1) },
      })
    );
    expect(sessResA.status).toBe(200);
    const sessJsonA = (await sessResA.json()) as Record<string, unknown>;
    expect(sessJsonA.learnerId).toBe(alphaLearnerId);
    expect(sessJsonA.reasoningEffort).toBeUndefined();
    const alphaSessionId = String(sessJsonA.sessionId);

    // 2. Learner A changes their email address (same immutable workos_user_id)
    const tokenA2 = mintTestSessionToken({
      workosUserId: 'wos_learner_alpha',
      email: 'alpha-changed@example.com',
      sessionId: 'sess_alpha_2',
    });

    const afterEmailChange = await draftsGet(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        headers: { Cookie: cookieHeader(tokenA2) },
      })
    );
    expect(afterEmailChange.status).toBe(200);
    const afterJson = (await afterEmailChange.json()) as {
      learnerId: string;
      email: string;
      drafts: Array<{ id: string; payload: { notes: string } }>;
    };
    expect(afterJson.learnerId).toBe(alphaLearnerId);
    expect(afterJson.email).toBe('alpha-changed@example.com');
    expect(afterJson.drafts).toHaveLength(1);
    expect(afterJson.drafts[0].id).toBe(alphaDraftId);
    expect(afterJson.drafts[0].payload.notes).toBe('Private PreToolUse notes from Alpha');

    // 3. Distinct WorkOS user with the EXACT SAME email cannot read or mutate Alpha's records
    const tokenB = mintTestSessionToken({
      workosUserId: 'wos_learner_beta',
      email: 'alpha-changed@example.com',
      sessionId: 'sess_beta_1',
    });

    const betaListRes = await draftsGet(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        headers: { Cookie: cookieHeader(tokenB) },
      })
    );
    expect(betaListRes.status).toBe(200);
    const betaListJson = (await betaListRes.json()) as {
      learnerId: string;
      drafts: unknown[];
    };
    expect(betaListJson.learnerId).not.toBe(alphaLearnerId);
    expect(betaListJson.drafts).toEqual([]);

    const betaReadAlphaDraft = await draftByIdGet(
      new Request(`${APP_ORIGIN}/api/lesson/drafts/${alphaDraftId}`, {
        headers: { Cookie: cookieHeader(tokenB) },
      }),
      { params: Promise.resolve({ draftId: alphaDraftId }) }
    );
    expect([403, 404]).toContain(betaReadAlphaDraft.status);

    const betaMutateAlphaDraft = await draftByIdPatch(
      new Request(`${APP_ORIGIN}/api/lesson/drafts/${alphaDraftId}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenB),
        },
        body: JSON.stringify({ payload: { notes: 'Hijacked by Beta' } }),
      }),
      { params: Promise.resolve({ draftId: alphaDraftId }) }
    );
    expect([403, 404]).toContain(betaMutateAlphaDraft.status);

    const betaDeleteAlphaDraft = await draftByIdDelete(
      new Request(`${APP_ORIGIN}/api/lesson/drafts/${alphaDraftId}`, {
        method: 'DELETE',
        headers: {
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenB),
        },
      }),
      { params: Promise.resolve({ draftId: alphaDraftId }) }
    );
    expect([403, 404]).toContain(betaDeleteAlphaDraft.status);

    const betaReadAlphaSession = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?sessionId=${encodeURIComponent(alphaSessionId)}`, {
        headers: { Cookie: cookieHeader(tokenB) },
      })
    );
    expect([403, 404]).toContain(betaReadAlphaSession.status);

    // 4. Origin checks on POST /sign-out & GET /sign-out CSRF guard
    expect(
      verifySameOrigin(
        new Request(`${APP_ORIGIN}/sign-out`, {
          method: 'POST',
          headers: { Origin: 'https://evil.example' },
        })
      ).ok
    ).toBe(false);

    const crossOriginSignOut = await signOutPost(
      new Request(`${APP_ORIGIN}/sign-out`, {
        method: 'POST',
        headers: {
          Origin: 'https://evil.example',
          Cookie: cookieHeader(tokenA2),
        },
      })
    );
    expect(crossOriginSignOut.status).toBe(403);

    const crossRefererSignOut = await signOutPost(
      new Request(`${APP_ORIGIN}/sign-out`, {
        method: 'POST',
        headers: {
          Referer: 'https://evil.example/attack',
          Cookie: cookieHeader(tokenA2),
        },
      })
    );
    expect(crossRefererSignOut.status).toBe(403);

    expect(
      verifySameOrigin(
        new Request(`${APP_ORIGIN}/sign-out`, {
          method: 'POST',
          headers: { Referer: `${APP_ORIGIN}/lessons/1-1` },
        })
      ).ok
    ).toBe(true);

    const missingOriginSignOut = await signOutPost(
      new Request(`${APP_ORIGIN}/sign-out`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(tokenA2),
        },
      })
    );
    expect(missingOriginSignOut.status).toBe(403);

    const getSignOutRes = await signOutGet();
    expect(getSignOutRes.status).toBe(405);

    // Session must STILL be active after blocked cross-origin / GET sign-out attempts
    const stillActiveRes = await draftsGet(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        headers: { Cookie: cookieHeader(tokenA2) },
      })
    );
    expect(stillActiveRes.status).toBe(200);

    // 5. Valid same-origin POST /sign-out revokes server session and clears cookies
    const validSignOut = await signOutPost(
      new Request(`${APP_ORIGIN}/sign-out`, {
        method: 'POST',
        headers: {
          Origin: APP_ORIGIN,
          Accept: 'application/json',
          Cookie: cookieHeader(tokenA2),
        },
      })
    );
    expect(validSignOut.status).toBe(200);
    const setCookies = validSignOut.headers.getSetCookie().join('; ');
    expect(setCookies).toContain(TEST_SESSION_COOKIE_NAME);
    expect(setCookies).toMatch(/Max-Age=0/i);

    // Replaying tokenA2 after sign-out MUST fail with 401!
    const replayedRes = await draftsGet(
      new Request(`${APP_ORIGIN}/api/lesson/drafts`, {
        headers: { Cookie: cookieHeader(tokenA2) },
      })
    );
    expect(replayedRes.status).toBe(401);

    // Cleanup draft via a fresh session for Alpha to verify delete works for owner
    const tokenA3 = mintTestSessionToken({
      workosUserId: 'wos_learner_alpha',
      email: 'alpha-changed@example.com',
      sessionId: 'sess_alpha_3',
    });
    const delRes = await draftsDelete(
      new Request(`${APP_ORIGIN}/api/lesson/drafts?draftKey=lesson-1-3-notes`, {
        method: 'DELETE',
        headers: {
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(tokenA3),
        },
      })
    );
    expect(delRes.status).toBe(200);
  });

  it('locks /api/tutor to Base 1214 / none / auto on Lesson chat even when caller sends override params', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: 'ns-auth-own' }));

    const capturedBodies: Array<Record<string, unknown>> = [];
    setLithosAdapter({
      apiKey: 'test-lithos-key',
      baseUrl: 'https://lithosai.test/v1',
      fetch: async (_input, init) => {
        capturedBodies.push(JSON.parse(String(init?.body ?? '{}')));
        const sse =
          `data: ${JSON.stringify({
            id: 'chatcmpl_tutor_1',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: 'deepseek-ai/DeepSeek-V4.1-Flash',
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: 'Locked Base policy reply.' },
                finish_reason: null,
              },
            ],
          })}\n\n` +
          `data: ${JSON.stringify({
            id: 'chatcmpl_tutor_1',
            object: 'chat.completion.chunk',
            created: 1766448000,
            model: 'deepseek-ai/DeepSeek-V4.1-Flash',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
          })}\n\n` +
          'data: [DONE]\n\n';
        return new Response(sse, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream',
            traceresponse: '00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01',
          },
        });
      },
    });

    const token = mintTestSessionToken({
      workosUserId: 'wos_tutor_locked_user',
      email: 'locked@example.com',
      sessionId: 'sess_locked_1',
    });

    // Initialize production Lesson session
    const initRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(initRes.status).toBe(200);
    const { sessionId } = (await initRes.json()) as { sessionId: string };

    // Send /api/tutor with legacy override fields; outbound LithosAI body must stay locked
    const tutorRes = await tutorPost(
      new Request(`${APP_ORIGIN}/api/tutor`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: APP_ORIGIN,
          Cookie: cookieHeader(token),
        },
        body: JSON.stringify({
          sessionId,
          reasoningEffort: 'max',
          reasoning_effort: 'max',
          modelVariant: 'fast',
          messages: [
            {
              id: 'msg_u1',
              role: 'user',
              parts: [{ type: 'text', text: 'What does a PreToolUse hook return?' }],
            },
          ],
        }),
      })
    );
    expect(tutorRes.status).toBe(200);
    const streamText = await tutorRes.text();
    expect(streamText).toContain('Locked Base policy reply.');

    expect(capturedBodies).toHaveLength(1);
    expect(capturedBodies[0].model).toBe('deepseek-ai/DeepSeek-V4.1-Flash');
    expect(capturedBodies[0].reasoning_effort).toBe('none');
    expect(capturedBodies[0].tool_choice).toBe('auto');
    expect(capturedBodies[0].stream_options).toEqual({ include_usage: true });
    expect(capturedBodies[0].reasoningEffort).toBeUndefined();
    expect(capturedBodies[0].modelVariant).toBeUndefined();
  });
});
