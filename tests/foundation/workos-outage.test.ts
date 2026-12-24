import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { saveSession } from '@workos-inc/authkit-nextjs';
import { GET as signIn } from '@/app/(auth)/sign-in/google/route';
import { POST as signOut } from '@/app/sign-out/route';
import { GET as callback } from '@/app/callback/route';
import proxy from '@/proxy';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const serverCookies = vi.hoisted(() => {
  // AuthKit reads these at import time. Every provider request uses the fetch stub below.
  vi.stubEnv('WORKOS_CLIENT_ID', 'client_workos_outage_fixture');
  vi.stubEnv('WORKOS_API_KEY', 'sk_test_outage_fixture');
  vi.stubEnv('WORKOS_API_HOSTNAME', 'api.workos.com');
  const sessionCookieName = 'workos-outage-fixture-session';
  vi.stubEnv('WORKOS_COOKIE_NAME', sessionCookieName);
  vi.stubEnv('WORKOS_COOKIE_PASSWORD', 'workos-outage-fixture-cookie-password');
  vi.stubEnv('WORKOS_ISSUER', 'https://api.workos.com');
  const entries = new Map<string, { name: string; value: string }>();
  return {
    sessionCookieName,
    get: (name: string) => entries.get(name),
    getAll: () => [...entries.values()],
    set: (name: string, value: string) => entries.set(name, { name, value }),
    clear: () => entries.clear(),
  };
});

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => serverCookies,
}));

const ORIGIN = 'https://introspect.example.test';
const USER_ID = 'user_workos_outage_fixture';
const KID = 'outage-test-key';
const keys = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: KID, alg: 'RS256' };

function configureWorkOsTransport(failure: 'transport' | 'invalid_grant') {
  const exchange = vi.fn();
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === 'api.workos.com' && url.pathname.startsWith('/sso/jwks/')) {
      return Response.json({ keys: [jwk] });
    }
    if (url.hostname !== 'api.workos.com' || !url.pathname.endsWith('/authenticate')) {
      throw new Error(`Unexpected fixture request: ${url.origin}${url.pathname}`);
    }
    const grant = JSON.parse(String(init?.body)) as { grant_type: string };
    exchange(grant.grant_type);
    if (failure === 'transport') {
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error('Fixture provider socket closed'), { code: 'ECONNRESET' }),
      });
    }
    return Response.json({
      error: 'invalid_grant',
      error_description: 'The WorkOS grant is expired or invalid',
    }, { status: 400 });
  });
  return exchange;
}

function sessionAccessToken(expiresInSeconds: number): string {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid: KID };
  const claims = {
    iss: 'https://api.workos.com',
    sub: USER_ID,
    sid: 'session_outage_fixture',
    auth_time: now - 60,
    iat: now - 60,
    exp: now + expiresInSeconds,
  };
  const input = [header, claims]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.');
  return `${input}.${crypto.sign('RSA-SHA256', Buffer.from(input), keys.privateKey).toString('base64url')}`;
}

async function beforeRenewal(
  expiresInSeconds: number,
  request: { path?: string; method?: string; headers?: HeadersInit } = {}
) {
  const now = new Date();
  const accessToken = sessionAccessToken(expiresInSeconds);
  if (expiresInSeconds < 0) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now.getTime() + (expiresInSeconds - 10) * 1_000);
  }
  try {
    await saveSession({
      accessToken,
      refreshToken: 'refresh_outage_fixture',
      user: {
        object: 'user',
        id: USER_ID,
        name: 'Outage Fixture',
        locale: 'en',
        email: 'learner@example.test',
        emailVerified: true,
        firstName: null,
        lastName: null,
        profilePictureUrl: null,
        lastSignInAt: null,
        createdAt: now,
        updatedAt: now,
        externalId: null,
        metadata: {},
      },
    }, ORIGIN);
  } finally {
    vi.useRealTimers();
  }
  const sessionCookie = serverCookies.get(serverCookies.sessionCookieName)!;
  const headers = new Headers(request.headers);
  headers.set('cookie', `${sessionCookie.name}=${sessionCookie.value}`);
  return new NextRequest(`${ORIGIN}${request.path ?? '/api/course/home'}`, {
    headers,
    method: request.method,
  });
}

async function beforeCallback(): Promise<NextRequest> {
  const signInResponse = await signIn(new NextRequest(`${ORIGIN}/sign-in/google`));
  const authorizationUrl = new URL(signInResponse.headers.get('location')!);
  const state = authorizationUrl.searchParams.get('state')!;
  const verifier = serverCookies.getAll().find((cookie) => cookie.value === state)!;
  const query = new URLSearchParams({ code: 'fixture-code', state });
  return new NextRequest(`${ORIGIN}/callback?${query}`, {
    headers: { cookie: `${verifier.name}=${verifier.value}` },
  });
}

describe('WorkOS outage handling through AuthKit callback and proxy', () => {
  let db: IsolatedTestDatabase;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('workos_outage');
    vi.stubEnv('DATABASE_URL', db.connectionString);
    vi.stubEnv('APP_ORIGIN', ORIGIN);
    await runMigrations({ connectionString: db.connectionString });
  });

  beforeEach(() => {
    serverCookies.clear();
    // The SDK logs its own fixture failure before invoking the application onError hook.
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await closeDbPools();
    vi.unstubAllEnvs();
    await db.drop();
  });

  it('classifies a failed provider exchange as unavailable and expires the PKCE cookie', async () => {
    const exchange = configureWorkOsTransport('transport');
    const response = await callback(await beforeCallback());

    expect(exchange).toHaveBeenCalledWith('authorization_code');
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('30');
    expect(response.headers.getSetCookie()).toEqual(
      expect.arrayContaining([expect.stringMatching(/^wos-auth-verifier.*Max-Age=0/i)])
    );
    expect(response.headers.getSetCookie()).not.toContainEqual(
      expect.stringMatching(new RegExp(`^${serverCookies.sessionCookieName}=`))
    );
    expect(await response.json()).toMatchObject({ code: 'AUTH_PROVIDER_UNAVAILABLE' });

    const { rows } = await dbQuery(
      `SELECT provider, provider_status, redacted_error_class FROM operational_telemetry
       WHERE request_id = $1`,
      [response.headers.get('x-introspect-request-id')]
    );
    expect(rows).toEqual([{
      provider: 'workos',
      provider_status: 'unavailable',
      redacted_error_class: 'auth_provider_unavailable',
    }]);
  });

  it('returns a client error for missing callback state and terminal provider grants', async () => {
    const exchange = configureWorkOsTransport('invalid_grant');
    const noState = await callback(new NextRequest(`${ORIGIN}/callback?code=fixture-code`));
    expect(noState.status).toBe(400);
    expect(exchange).not.toHaveBeenCalled();

    const expiredGrant = await callback(await beforeCallback());
    expect(exchange).toHaveBeenCalledWith('authorization_code');
    expect(expiredGrant.status).toBe(400);
    expect(expiredGrant.headers.get('retry-after')).toBeNull();
  });

  it('keeps a valid session usable through a failed proactive refresh', async () => {
    const exchange = configureWorkOsTransport('transport');
    const response = await proxy(await beforeRenewal(25));

    expect(exchange).toHaveBeenCalledWith('refresh_token');
    expect(response.status).toBe(200);
    expect(response.headers.get('x-middleware-request-x-workos-session')).toBeTruthy();
    expect(response.headers.has('x-workos-session')).toBe(false);
  });

  it('returns a retryable document response without clearing the session or setting a verifier cookie', async () => {
    const exchange = configureWorkOsTransport('transport');
    const response = await proxy(await beforeRenewal(-5, {
      path: '/',
      headers: { accept: 'text/html' },
    }));

    expect(exchange).toHaveBeenCalledWith('refresh_token');
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('30');
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(response.headers.has('x-workos-session')).toBe(false);
    expect(await response.json()).toMatchObject({ code: 'AUTH_PROVIDER_UNAVAILABLE' });
  });

  it('allows explicit sign-out during a transient expired-session renewal failure', async () => {
    const exchange = configureWorkOsTransport('transport');
    const request = await beforeRenewal(-5, {
      path: '/sign-out',
      method: 'POST',
      headers: { accept: 'text/html', origin: ORIGIN },
    });

    const continuation = await proxy(request);
    expect(exchange).toHaveBeenCalledWith('refresh_token');
    expect(continuation.headers.get('x-middleware-next')).toBe('1');
    expect(continuation.headers.get('retry-after')).toBeNull();

    const response = await signOut(request);
    expect(response.status).toBe(303);
    expect(response.headers.getSetCookie()).toContainEqual(
      expect.stringMatching(new RegExp(`^${serverCookies.sessionCookieName}=;.*Max-Age=0.*Secure`, 'i'))
    );
  });

  it('keeps AuthKit terminal renewal behavior for an invalid grant', async () => {
    const exchange = configureWorkOsTransport('invalid_grant');
    const response = await proxy(await beforeRenewal(-5));

    expect(exchange).toHaveBeenCalledWith('refresh_token');
    expect(response.status).toBe(200);
    expect(response.headers.get('retry-after')).toBeNull();
    expect(response.headers.getSetCookie()).toContainEqual(
      expect.stringContaining(`${serverCookies.sessionCookieName}=;`)
    );
  });
});
