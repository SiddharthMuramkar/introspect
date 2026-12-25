import crypto from 'node:crypto';
import util from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import {
  requestPasswordResetAction,
  resetPasswordAction,
  signInAction,
  signUpAction,
  verifyEmailAction,
} from '@/app/(auth)/actions';
import { GET as googleSignIn } from '@/app/(auth)/sign-in/google/route';
import { GET as callback } from '@/app/callback/route';
import type { AuthFormState } from '@/lib/auth/form-state';
import {
  GUEST_SESSION_COOKIE_NAME,
  signGuestCookieToken,
} from '@/lib/auth/guest';
import {
  pendingVerificationCookie,
  readPendingVerification,
} from '@/lib/auth/pending-verification';
import { isSignUpEnabled } from '@/lib/auth/sign-up-policy';
import { unsealWorkOsSessionCookie } from '@/lib/auth/session';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const ORIGIN = 'https://introspect.example.test';
const SESSION_COOKIE = 'auth-flows-fixture-session';
const PENDING_COOKIE = 'introspect-pending-verification';
const PASSWORD = 'Sup3r-secret-passphrase!';
const PENDING_TOKEN = 'pending_token_secret_fixture';
const RESET_TOKEN = 'reset_token_secret_fixture';
const REFRESH_TOKEN = 'refresh_token_secret_fixture';
const EMAIL = 'learner@example.test';

const server = vi.hoisted(() => {
  // AuthKit reads these at import time. Every provider request uses the fetch stub below.
  vi.stubEnv('WORKOS_CLIENT_ID', 'client_auth_flows_fixture');
  vi.stubEnv('WORKOS_API_KEY', 'sk_test_auth_flows_fixture');
  vi.stubEnv('WORKOS_API_HOSTNAME', 'api.workos.com');
  vi.stubEnv('WORKOS_COOKIE_NAME', 'auth-flows-fixture-session');
  vi.stubEnv('WORKOS_COOKIE_PASSWORD', 'auth-flows-fixture-cookie-password-32ch');
  vi.stubEnv('WORKOS_ISSUER', 'https://api.workos.com');
  type Cookie = { name: string; value: string; options?: Record<string, unknown> };
  const entries = new Map<string, Cookie>();
  const writes: Cookie[] = [];
  const set = (
    name: string | Cookie & Record<string, unknown>,
    value?: string,
    options?: Record<string, unknown>
  ) => {
    const cookie: Cookie = typeof name === 'string'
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

// AuthKit verifies the access token before it seals a session.
const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'auth-flows-key', alg: 'RS256' };

interface ProviderCall {
  method: string;
  path: string;
  body: Record<string, unknown>;
}
type Reply = Response | 'network';
type Handler = (call: ProviderCall) => Reply;

let calls: ProviderCall[] = [];
let consoleOutput: string[] = [];

function stubWorkOs(handler: Handler) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== 'api.workos.com') throw new Error(`Unexpected fixture host: ${url.hostname}`);
    if (url.pathname.startsWith('/sso/jwks/')) return Response.json({ keys: [jwk] });
    const call = {
      method: init?.method ?? 'GET',
      path: url.pathname,
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
    };
    calls.push(call);
    const reply = handler(call);
    if (reply === 'network') {
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error('Fixture provider socket closed'), { code: 'ECONNRESET' }),
      });
    }
    return reply;
  });
}

const json = (body: unknown, status = 200) => Response.json(body, { status });

function workOsUser(id: string, email = EMAIL, createdAt = '2025-01-01T00:00:00.000Z') {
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
    created_at: createdAt,
    updated_at: createdAt,
  };
}

function authenticated(user: ReturnType<typeof workOsUser>) {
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
  return json({
    user,
    access_token: `${signingInput}.${signature.toString('base64url')}`,
    refresh_token: REFRESH_TOKEN,
    authentication_method: 'Password',
  });
}

const verificationRequired = () =>
  json({
    code: 'email_verification_required',
    message: 'Email ownership must be verified before authentication.',
    pending_authentication_token: PENDING_TOKEN,
    email_verification_id: 'email_verification_fixture',
    email: EMAIL,
  }, 403);

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};
const IDLE: AuthFormState = { status: 'idle' };
const credentials = (extra: Record<string, string> = {}) =>
  form({ email: EMAIL, password: PASSWORD, ...extra });

type Action = (prev: AuthFormState, data: FormData) => Promise<AuthFormState>;

/** Runs an action and reports either its returned state or its redirect target. */
async function run(action: Action, data: FormData) {
  try {
    return { state: await action(IDLE, data), redirect: undefined };
  } catch (error) {
    const digest = (error as { digest?: unknown }).digest;
    if (typeof digest !== 'string' || !digest.startsWith('NEXT_REDIRECT')) throw error;
    return { state: undefined, redirect: new URL(digest.split(';')[2], ORIGIN) };
  }
}

const session = () => server.cookies.get(SESSION_COOKIE);
const sessionWasWritten = () =>
  server.writes.some((cookie) => cookie.name === SESSION_COOKIE && cookie.value !== '');

async function learnerCount(workosUserId: string): Promise<number> {
  const { rows } = await dbQuery('SELECT 1 FROM learners WHERE workos_user_id = $1', [workosUserId]);
  return rows.length;
}

function browserHeaders(origin: string | null = ORIGIN) {
  server.requestHeaders = new Headers({
    host: new URL(ORIGIN).host,
    'user-agent': 'auth-flows-agent',
    'x-forwarded-for': '203.0.113.9',
  });
  if (origin !== null) server.requestHeaders.set('origin', origin);
}

describe('first-party auth', () => {
  let db: IsolatedTestDatabase;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('auth_flows');
    vi.stubEnv('DATABASE_URL', db.connectionString);
    vi.stubEnv('APP_ORIGIN', ORIGIN);
    await runMigrations({ connectionString: db.connectionString });
  });

  beforeEach(() => {
    vi.stubEnv('AUTH_SIGN_UP_ENABLED', 'true');
    server.reset();
    browserHeaders();
    calls = [];
    consoleOutput = [];
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        consoleOutput.push(util.format(...args.map((arg) => util.inspect(arg, { depth: 10 }))));
      });
    }
  });

  afterEach(() => {
    const output = consoleOutput.join('\n');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    // Passwords and tokens must never reach the logs, on any path exercised above.
    for (const secret of [PASSWORD, PENDING_TOKEN, RESET_TOKEN, REFRESH_TOKEN]) {
      expect(output).not.toContain(secret);
    }
  });

  afterAll(async () => {
    await closeDbPools();
    vi.unstubAllEnvs();
    await db.drop();
  });

  describe('sign in', () => {
    it('saves the learner and the session, then redirects to /course', async () => {
      stubWorkOs(() => authenticated(workOsUser('user_signin_ok')));
      const result = await run(signInAction, credentials());

      expect(result.redirect?.pathname).toBe('/course');
      expect(await learnerCount('user_signin_ok')).toBe(1);
      expect(session()?.value).toBeTruthy();
      expect(session()?.value).not.toContain(REFRESH_TOKEN);
      expect(calls).toHaveLength(1);
      expect(calls[0].body).toMatchObject({
        grant_type: 'password',
        ip_address: '203.0.113.9',
        user_agent: 'auth-flows-agent',
      });
    });

    it('keeps a safe returnTo', async () => {
      stubWorkOs(() => authenticated(workOsUser('user_signin_return')));
      const result = await run(signInAction, credentials({ returnTo: '/mocks?tab=1' }));
      expect(result.redirect?.href).toBe(`${ORIGIN}/mocks?tab=1`);
    });

    it.each(['//evil.com', 'https://evil.com', '/\\evil'])(
      'falls back to /course for returnTo %s',
      async (returnTo) => {
        stubWorkOs(() => authenticated(workOsUser('user_signin_unsafe')));
        const result = await run(signInAction, credentials({ returnTo }));
        expect(result.redirect?.href).toBe(`${ORIGIN}/course`);
      }
    );

    it('creates no session when the learner row cannot be written', async () => {
      await dbQuery(`CREATE FUNCTION refuse_learner() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'fixture outage' USING ERRCODE = 'connection_failure'; END $$`);
      await dbQuery(`CREATE TRIGGER refuse_learner BEFORE INSERT OR UPDATE ON learners
        FOR EACH ROW EXECUTE FUNCTION refuse_learner()`);
      try {
        stubWorkOs(() => authenticated(workOsUser('user_signin_dbfail')));
        const result = await run(signInAction, credentials());
        expect(result.redirect).toBeUndefined();
        expect(result.state).toMatchObject({ status: 'error', code: 'service_unavailable' });
        expect(sessionWasWritten()).toBe(false);
      } finally {
        await dbQuery('DROP TRIGGER refuse_learner ON learners');
        await dbQuery('DROP FUNCTION refuse_learner()');
      }
    });

    it('gives a wrong password and an unknown email identical state', async () => {
      stubWorkOs(() => json({ code: 'invalid_credentials', message: 'Invalid credentials.' }, 400));
      const wrongPassword = await run(signInAction, credentials());
      stubWorkOs(() => json({ code: 'entity_not_found', message: 'User not found.' }, 404));
      const unknownEmail = await run(signInAction, credentials());

      expect(wrongPassword.state).toMatchObject({ status: 'error', code: 'invalid_credentials' });
      expect(unknownEmail.state).toEqual(wrongPassword.state);
      expect(JSON.stringify(wrongPassword.state)).not.toContain(PASSWORD);
      expect(sessionWasWritten()).toBe(false);
    });

    it.each([
      ['429', () => json({ message: 'Too many requests' }, 429), 'rate_limited'],
      ['500', () => json({ message: 'Server error' }, 500), 'service_unavailable'],
      ['a network failure', () => 'network' as const, 'service_unavailable'],
    ])('reports %s from WorkOS', async (_label, reply, code) => {
      stubWorkOs(reply);
      const result = await run(signInAction, credentials());
      expect(result.state).toMatchObject({ status: 'error', code });
      expect(sessionWasWritten()).toBe(false);
    });

    it('reports a sign-in step the app does not support', async () => {
      stubWorkOs(() => json({
        code: 'mfa_challenge',
        message: 'MFA required.',
        pending_authentication_token: PENDING_TOKEN,
      }, 403));
      const result = await run(signInAction, credentials());
      expect(result.state).toMatchObject({ status: 'error', code: 'unsupported_sign_in' });
      expect(sessionWasWritten()).toBe(false);
    });
  });

  describe('email verification', () => {
    async function startVerification() {
      stubWorkOs(verificationRequired);
      return run(signInAction, credentials());
    }

    it('holds the pending token in a short-lived httpOnly cookie and redirects', async () => {
      const result = await startVerification();

      expect(result.redirect?.pathname).toBe('/verify-email');
      expect(result.redirect?.href).not.toContain(PENDING_TOKEN);
      expect(server.cookies.get(PENDING_COOKIE)?.options).toMatchObject({
        httpOnly: true,
        sameSite: 'lax',
        maxAge: 600,
      });
      expect(sessionWasWritten()).toBe(false);
    });

    it('signs in with a good code', async () => {
      await startVerification();
      calls = [];
      stubWorkOs(() => authenticated(workOsUser('user_verified')));
      const result = await run(verifyEmailAction, form({ code: '123456' }));

      expect(result.redirect?.pathname).toBe('/course');
      expect(calls[0].body).toMatchObject({
        grant_type: 'urn:workos:oauth:grant-type:email-verification:code',
        pending_authentication_token: PENDING_TOKEN,
        code: '123456',
      });
      expect(await learnerCount('user_verified')).toBe(1);
      expect(session()?.value).toBeTruthy();
      expect(server.cookies.get(PENDING_COOKIE)).toBeUndefined();
    });

    it('rejects a bad code', async () => {
      await startVerification();
      stubWorkOs(() => json({ code: 'invalid_one_time_code', message: 'Invalid code.' }, 400));
      const result = await run(verifyEmailAction, form({ code: '000000' }));
      expect(result.state).toMatchObject({ status: 'error', code: 'invalid_code' });
      expect(sessionWasWritten()).toBe(false);
    });

    it('asks to start again when the pending cookie is missing or expired', async () => {
      stubWorkOs(() => authenticated(workOsUser('user_no_pending')));
      const result = await run(verifyEmailAction, form({ code: '123456' }));
      expect(result.state).toMatchObject({ status: 'error', code: 'verification_expired' });
      expect(calls).toEqual([]);
      expect(sessionWasWritten()).toBe(false);
    });
  });

  describe('sign up', () => {
    it.each([undefined, '', 'false', 'TRUE', '1'])(
      'is closed for AUTH_SIGN_UP_ENABLED=%s and makes no WorkOS call',
      async (value) => {
        vi.stubEnv('AUTH_SIGN_UP_ENABLED', value);
        stubWorkOs(() => authenticated(workOsUser('user_closed')));
        expect(isSignUpEnabled()).toBe(false);
        const result = await run(signUpAction, credentials());
        expect(result.state).toMatchObject({ status: 'error', code: 'sign_up_closed' });
        expect(calls).toEqual([]);
        expect(sessionWasWritten()).toBe(false);
      }
    );

    it('creates the user, signs in and saves the learner when open', async () => {
      expect(isSignUpEnabled()).toBe(true);
      const user = workOsUser('user_signup_ok', EMAIL, new Date().toISOString());
      stubWorkOs((call) => (call.path === '/user_management/users' ? json(user, 201) : authenticated(user)));
      const result = await run(signUpAction, credentials());

      expect(result.redirect?.pathname).toBe('/course');
      expect(calls.map((call) => call.path)).toEqual([
        '/user_management/users',
        '/user_management/authenticate',
      ]);
      expect(await learnerCount('user_signup_ok')).toBe(1);
      expect(session()?.value).toBeTruthy();
    });

    it('goes to email verification when WorkOS requires it', async () => {
      stubWorkOs((call) =>
        call.path === '/user_management/users'
          ? json(workOsUser('user_signup_unverified'), 201)
          : verificationRequired()
      );
      const result = await run(signUpAction, credentials());
      expect(result.redirect?.pathname).toBe('/verify-email');
      expect(server.cookies.get(PENDING_COOKIE)).toBeDefined();
      expect(sessionWasWritten()).toBe(false);
    });

    it('does not reveal that an email is already registered', async () => {
      stubWorkOs((call) =>
        call.path === '/user_management/users'
          ? json({
              code: 'user_creation_error',
              message: 'Could not create user.',
              errors: [{ code: 'email_not_available', message: 'This email is not available.' }],
            }, 422)
          : json({ code: 'invalid_credentials', message: 'Invalid credentials.' }, 400)
      );
      const result = await run(signUpAction, credentials());
      expect(result.state).toMatchObject({ status: 'error', code: 'sign_up_failed' });
      expect(result.state?.message).not.toMatch(/already|exists|taken|in use|registered|not available/i);
      expect(sessionWasWritten()).toBe(false);
    });
  });

  describe('password reset', () => {
    it.each([
      ['a known email', () => json({
        object: 'password_reset',
        id: 'password_reset_fixture',
        user_id: 'user_reset',
        email: EMAIL,
        password_reset_token: RESET_TOKEN,
        password_reset_url: `${ORIGIN}/reset-password?token=${RESET_TOKEN}`,
        expires_at: '2030-01-01T00:00:00.000Z',
        created_at: '2025-01-01T00:00:00.000Z',
      }, 201)],
      ['an unknown email', () => json({ code: 'entity_not_found', message: 'User not found.' }, 404)],
    ])('always answers sent for %s', async (_label, reply) => {
      stubWorkOs(reply);
      const result = await run(requestPasswordResetAction, form({ email: EMAIL }));
      expect(result.state?.status).toBe('sent');
      expect(result.state?.code).toBeUndefined();
      expect(JSON.stringify(result.state)).not.toContain(RESET_TOKEN);
      expect(calls[0]?.path).toBe('/user_management/password_reset');
    });

    it('sends the token and new password to WorkOS', async () => {
      stubWorkOs(() => json({ user: workOsUser('user_reset') }));
      const result = await run(resetPasswordAction, form({ token: RESET_TOKEN, password: PASSWORD }));
      expect(result.state?.status).not.toBe('error');
      expect(calls[0]).toMatchObject({
        path: '/user_management/password_reset/confirm',
        body: { token: RESET_TOKEN, new_password: PASSWORD },
      });
    });

    it.each([
      ['a bad token', 404, { code: 'password_reset_token_not_found', message: 'Token not found.' }, 'invalid_token'],
      ['a weak password', 400, {
        code: 'password_strength_error',
        message: 'Password does not meet strength requirements.',
        errors: [{ code: 'password_too_weak', message: 'Password is too weak.' }],
      }, 'weak_password'],
    ])('rejects %s', async (_label, status, body, code) => {
      stubWorkOs(() => json(body, status));
      const result = await run(resetPasswordAction, form({ token: RESET_TOKEN, password: PASSWORD }));
      expect(result.state).toMatchObject({ status: 'error', code });
      expect(JSON.stringify(result.state)).not.toContain(PASSWORD);
    });
  });

  describe('same-origin checks', () => {
    it.each([
      ['foreign', 'https://evil.example'],
      ['missing', null],
    ])('refuses every action with a %s Origin and calls nothing', async (_label, origin) => {
      browserHeaders(origin);
      server.cookies.set(PENDING_COOKIE, PENDING_TOKEN);
      stubWorkOs(() => authenticated(workOsUser('user_csrf')));
      const actions: Action[] = [
        signInAction,
        signUpAction,
        verifyEmailAction,
        requestPasswordResetAction,
        resetPasswordAction,
      ];
      for (const action of actions) {
        const result = await run(action, credentials({ code: '123456', token: RESET_TOKEN }));
        expect(result.state, action.name).toMatchObject({ status: 'error', code: 'forbidden_origin' });
      }
      expect(calls).toEqual([]);
      expect(sessionWasWritten()).toBe(false);
    });
  });

  describe('Google callback', () => {
    async function callbackRequest(accept: string): Promise<NextRequest> {
      const start = await googleSignIn(new NextRequest(`${ORIGIN}/sign-in/google`));
      const authorization = new URL(start.headers.get('location')!);
      expect(authorization.searchParams.get('provider')).toBe('GoogleOAuth');
      const state = authorization.searchParams.get('state')!;
      const verifier = server.cookies.getAll().find((cookie) => cookie.value === state)!;
      const query = new URLSearchParams({ code: 'fixture-code', state });
      return new NextRequest(`${ORIGIN}/callback?${query}`, {
        headers: { accept, cookie: `${verifier.name}=${verifier.value}` },
      });
    }

    it('refuses a brand-new user while sign-up is closed', async () => {
      vi.stubEnv('AUTH_SIGN_UP_ENABLED', undefined);
      stubWorkOs(() => authenticated(workOsUser('user_google_new', EMAIL, new Date().toISOString())));
      const response = await callback(await callbackRequest('text/html'));

      const location = new URL(response.headers.get('location')!);
      expect(`${location.origin}${location.pathname}`).toBe(`${ORIGIN}/sign-in`);
      expect(location.searchParams.get('error')).toBe('sign_up_closed');
      expect(session()).toBeUndefined();
      expect(response.headers.getSetCookie().join('\n')).not.toMatch(
        new RegExp(`${SESSION_COOKIE}=[^;]`)
      );
      expect(await learnerCount('user_google_new')).toBe(0);
    });

    it('keeps a refused account out of password sign-in while sign-up is closed', async () => {
      vi.stubEnv('AUTH_SIGN_UP_ENABLED', undefined);
      stubWorkOs(() => authenticated({
        ...workOsUser('user_refused'),
        metadata: { introspect_sign_up_refused: 'true' },
      }));
      const result = await run(signInAction, credentials());

      expect(result.state).toMatchObject({ status: 'error', code: 'sign_up_closed' });
      expect(sessionWasWritten()).toBe(false);
      expect(await learnerCount('user_refused')).toBe(0);
    });

    it('lets an existing learner in while sign-up is closed', async () => {
      vi.stubEnv('AUTH_SIGN_UP_ENABLED', undefined);
      await dbQuery('INSERT INTO learners (workos_user_id, email) VALUES ($1, $2)', [
        'user_google_existing',
        EMAIL,
      ]);
      stubWorkOs(() => authenticated(workOsUser('user_google_existing')));
      const response = await callback(await callbackRequest('text/html'));

      expect(response.headers.get('location')).toBe(`${ORIGIN}/course`);
      expect(session()?.value).toBeTruthy();
    });

    it('admits a brand-new user when sign-up is open', async () => {
      stubWorkOs(() => authenticated(workOsUser('user_google_open', EMAIL, new Date().toISOString())));
      const response = await callback(await callbackRequest('text/html'));

      expect(response.headers.get('location')).toBe(`${ORIGIN}/course`);
      expect(session()?.value).toBeTruthy();
      expect(await learnerCount('user_google_open')).toBe(1);
    });

    it.each([
      ['an expired grant', () => json({ error: 'invalid_grant', error_description: 'expired' }, 400), 400],
      ['a provider outage', () => 'network' as const, 503],
    ])('returns browsers to /sign-in and keeps JSON for others after %s', async (_label, reply, status) => {
      stubWorkOs(reply);
      const browser = await callback(await callbackRequest('text/html'));
      const location = new URL(browser.headers.get('location')!);
      expect(`${location.origin}${location.pathname}`).toBe(`${ORIGIN}/sign-in`);
      expect(location.searchParams.get('error')).toMatch(/^[a-z_]+$/);
      expect(browser.headers.getSetCookie()).toEqual(
        expect.arrayContaining([expect.stringMatching(/^wos-auth-verifier.*Max-Age=0/i)])
      );

      const other = await callback(await callbackRequest('application/json'));
      expect(other.status).toBe(status);
      expect(other.headers.get('location')).toBeNull();
      expect(await other.json()).toBeTruthy();
      expect(sessionWasWritten()).toBe(false);
    });
  });

  describe('pending verification cookie hardening (auth-csrf-F5)', () => {
    it('fails closed when WORKOS_COOKIE_PASSWORD is unset or blank', async () => {
      const validCookie = pendingVerificationCookie(
        { token: PENDING_TOKEN, email: EMAIL, returnTo: '/course' },
        ORIGIN
      );
      server.cookies.set(validCookie.name, validCookie.value, validCookie.options);

      const prevSecret = process.env.WORKOS_COOKIE_PASSWORD;
      vi.stubEnv('WORKOS_COOKIE_PASSWORD', '');
      try {
        expect(() =>
          pendingVerificationCookie(
            { token: PENDING_TOKEN, email: EMAIL, returnTo: '/course' },
            ORIGIN
          )
        ).toThrow();
        expect(await readPendingVerification()).toBeNull();

        // Clearing (null payload) still works without secret
        expect(pendingVerificationCookie(null, ORIGIN).value).toBe('');
      } finally {
        vi.stubEnv('WORKOS_COOKIE_PASSWORD', prevSecret);
      }
    });

    it('rejects expired pending verification payloads and extra dot segments', async () => {
      const validCookie = pendingVerificationCookie(
        { token: PENDING_TOKEN, email: EMAIL, returnTo: '/course' },
        ORIGIN
      );
      // Extra dot segment must be rejected
      server.cookies.set(validCookie.name, `${validCookie.value}.extra`, validCookie.options);
      expect(await readPendingVerification()).toBeNull();

      // Valid cookie works before expiry
      server.cookies.set(validCookie.name, validCookie.value, validCookie.options);
      expect(await readPendingVerification()).toMatchObject({
        token: PENDING_TOKEN,
        email: EMAIL,
        returnTo: '/course',
      });

      // Expired payload (past 10m TTL) must be rejected server-side even if browser keeps sending cookie
      vi.useFakeTimers({ toFake: ['Date'] });
      try {
        vi.advanceTimersByTime(11 * 60 * 1000);
        expect(await readPendingVerification()).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('WorkOS WAF 403 and HTML ParseError outage classification (flaky-missing-tests-F1)', () => {
    it.each([
      [
        'JSON WAF 403',
        () => json({ error: { code: 1020, title: 'WAF blocked' } }, 403),
      ],
      [
        'HTML 403 ParseError',
        () =>
          new Response('<html><body>Access Denied</body></html>', {
            status: 403,
            headers: { 'content-type': 'text/html' },
          }),
      ],
    ])(
      'classifies %s as service_unavailable (never invalid_credentials/invalid_code/invalid_token) and records outage telemetry',
      async (_label, makeReply) => {
        stubWorkOs(() => makeReply());
        const signInRes = await run(signInAction, credentials());
        expect(signInRes.state).toMatchObject({ status: 'error', code: 'service_unavailable' });

        const pendingCookie = pendingVerificationCookie(
          { token: PENDING_TOKEN, email: EMAIL, returnTo: '/course' },
          ORIGIN
        );
        server.cookies.set(pendingCookie.name, pendingCookie.value, pendingCookie.options);
        const verifyRes = await run(verifyEmailAction, form({ code: '123456' }));
        expect(verifyRes.state).toMatchObject({ status: 'error', code: 'service_unavailable' });

        const resetRes = await run(
          resetPasswordAction,
          form({ token: RESET_TOKEN, password: PASSWORD })
        );
        expect(resetRes.state).toMatchObject({ status: 'error', code: 'service_unavailable' });

        const { rows } = await dbQuery<{ count: string }>(
          `SELECT COUNT(*)::text AS count FROM operational_telemetry
           WHERE provider = 'workos' AND provider_status = 'unavailable'`
        );
        expect(Number(rows[0]?.count ?? 0)).toBeGreaterThanOrEqual(3);
      }
    );
  });

  describe('completeSignIn guest transfer safety', () => {
    it('does not run transferGuestProgressToLearner and leaves guest DB row + cookie intact when saveSession fails (JWKS 503 outage)', async () => {
      const fakeGuestId = '00000000-0000-4000-8000-000000000098';
      await dbQuery(
        `INSERT INTO learners (id, workos_user_id, email, is_guest, guest_expires_at)
         VALUES ($1, $2, NULL, TRUE, NOW() + INTERVAL '7 days')`,
        [fakeGuestId, `guest:${fakeGuestId}`]
      );

      // Advance clock past jose's 10m JWKS cache TTL so saveSession must refetch /sso/jwks/.
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.advanceTimersByTime(11 * 60 * 1000);
      try {
        const guestToken = signGuestCookieToken({
          guestLearnerId: fakeGuestId,
          expMs: Date.now() + 60 * 60 * 1000,
        });
        server.cookies.set(GUEST_SESSION_COOKIE_NAME, guestToken);

        let jwksAttempts = 0;
        vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = new URL(input instanceof Request ? input.url : input);
          if (url.hostname !== 'api.workos.com') {
            throw new Error(`Unexpected fixture host: ${url.hostname}`);
          }
          if (url.pathname.startsWith('/sso/jwks/')) {
            jwksAttempts += 1;
            return new Response('JWKS temporarily unavailable', { status: 503 });
          }
          calls.push({
            method: init?.method ?? 'GET',
            path: url.pathname,
            body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {},
          });
          return authenticated(workOsUser('user_signin_jwks_503'));
        });

        const result = await run(signInAction, credentials());
        expect(jwksAttempts).toBeGreaterThanOrEqual(1);
        expect(result.redirect).toBeUndefined();
        expect(result.state).toMatchObject({ status: 'error', code: 'service_unavailable' });
        expect(sessionWasWritten()).toBe(false);
        expect(session()).toBeUndefined();
        expect(server.cookies.get(GUEST_SESSION_COOKIE_NAME)?.value).toBe(guestToken);

        const { rows: guestRows } = await dbQuery<{ id: string; is_guest: boolean }>(
          'SELECT id, is_guest FROM learners WHERE id = $1',
          [fakeGuestId]
        );
        expect(guestRows).toEqual([{ id: fakeGuestId, is_guest: true }]);
      } finally {
        vi.useRealTimers();
        await dbQuery('DELETE FROM learners WHERE id = $1', [fakeGuestId]);
      }
    });

    it('expires the WorkOS session cookie, returns service_unavailable, and leaves guest cookie + DB row intact when transfer fails after saveSession', async () => {
      const fakeGuestId = '00000000-0000-4000-8000-000000000099';
      const guestToken = signGuestCookieToken({
        guestLearnerId: fakeGuestId,
        expMs: Date.now() + 60 * 60 * 1000,
      });
      server.cookies.set(GUEST_SESSION_COOKIE_NAME, guestToken);

      await dbQuery(
        `INSERT INTO learners (id, workos_user_id, email, is_guest, guest_expires_at)
         VALUES ($1, $2, NULL, TRUE, NOW() + INTERVAL '7 days')`,
        [fakeGuestId, `guest:${fakeGuestId}`]
      );
      await dbQuery(`CREATE FUNCTION fail_guest_transfer() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'transfer fixture error'; END $$`);
      await dbQuery(`CREATE TRIGGER fail_guest_transfer BEFORE DELETE ON learners
        FOR EACH ROW EXECUTE FUNCTION fail_guest_transfer()`);
      try {
        stubWorkOs(() => authenticated(workOsUser('user_signin_transfer_fail')));
        const result = await run(signInAction, credentials());

        expect(result.redirect).toBeUndefined();
        expect(result.state).toMatchObject({ status: 'error', code: 'service_unavailable' });
        expect(session()).toBeUndefined();

        const sessionWrites = server.writes.filter((cookie) => cookie.name === SESSION_COOKIE);
        expect(sessionWrites.length).toBeGreaterThanOrEqual(2);
        const lastSessionWrite = sessionWrites.at(-1);
        expect(lastSessionWrite).toMatchObject({
          name: SESSION_COOKIE,
          value: '',
          options: expect.objectContaining({
            httpOnly: true,
            sameSite: 'lax',
            secure: true,
            path: '/',
            maxAge: 0,
          }),
        });

        expect(server.cookies.get(GUEST_SESSION_COOKIE_NAME)?.value).toBe(guestToken);
        const { rows: guestRows } = await dbQuery<{ id: string; is_guest: boolean }>(
          'SELECT id, is_guest FROM learners WHERE id = $1',
          [fakeGuestId]
        );
        expect(guestRows).toEqual([{ id: fakeGuestId, is_guest: true }]);
      } finally {
        await dbQuery('DROP TRIGGER fail_guest_transfer ON learners');
        await dbQuery('DROP FUNCTION fail_guest_transfer()');
        await dbQuery('DELETE FROM learners WHERE id = $1', [fakeGuestId]);
      }
    });
  });

  describe('unsealWorkOsSessionCookie Fe26.2 hardening', () => {
    function buildIronV2Token(opts: { encSalt: string; hmacSalt: string; suffix?: string }): string {
      const password = process.env.WORKOS_COOKIE_PASSWORD!;
      const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
      const jwt = `${part({ alg: 'RS256' })}.${part({ sub: 'user_fe26_test', sid: 'sid_fe26_test' })}.sig`;
      const payload = JSON.stringify({ accessToken: jwt, user: { id: 'user_fe26_test' } });
      const iv = crypto.randomBytes(16);
      const encKey = crypto.pbkdf2Sync(password, opts.encSalt, 1, 32, 'sha1');
      const cipher = crypto.createCipheriv('aes-256-cbc', encKey, iv);
      const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
      const macBase = `Fe26.2**${opts.encSalt}*${iv.toString('base64url')}*${encrypted.toString('base64url')}*`;
      const hmacKey = crypto.pbkdf2Sync(password, opts.hmacSalt, 1, 32, 'sha1');
      const hmac = crypto.createHmac('sha256', hmacKey).update(macBase, 'utf8').digest('base64url');
      return `${macBase}*${opts.hmacSalt}*${hmac}${opts.suffix ?? '~2'}`;
    }

    it('rejects Fe26.2 cookies with > 2 tilde segments or empty encSalt/hmacSalt', () => {
      const valid = buildIronV2Token({ encSalt: 'encsaltfixture', hmacSalt: 'hmacsaltfixture' });
      const makeReq = (value: string) =>
        new Request(ORIGIN, { headers: { cookie: `${SESSION_COOKIE}=${value}` } });

      expect(unsealWorkOsSessionCookie(makeReq(valid))).toEqual({
        sessionId: 'sid_fe26_test',
        workosUserId: 'user_fe26_test',
      });

      const extraTilde = buildIronV2Token({
        encSalt: 'encsaltfixture',
        hmacSalt: 'hmacsaltfixture',
        suffix: '~2~extra',
      });
      expect(unsealWorkOsSessionCookie(makeReq(extraTilde))).toBeNull();

      const emptyEncSalt = buildIronV2Token({ encSalt: '', hmacSalt: 'hmacsaltfixture' });
      expect(unsealWorkOsSessionCookie(makeReq(emptyEncSalt))).toBeNull();

      const emptyHmacSalt = buildIronV2Token({ encSalt: 'encsaltfixture', hmacSalt: '' });
      expect(unsealWorkOsSessionCookie(makeReq(emptyHmacSalt))).toBeNull();
    });
  });
});
