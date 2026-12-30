import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import { waitUntil } from '@vercel/functions';
import { withAuth } from '@workos-inc/authkit-nextjs';
import { upsertLearnerForSession } from '@/lib/db/learners';
import {
  TEST_SESSION_COOKIE_NAME,
  getServerClock,
  getWorkOsTestAdapter,
  isTestAdaptersEnabled,
  verifyTestSessionToken,
} from '@/lib/testing/adapters';
import { hasBearerAuth, parseCookieHeader } from './security';
import { resolveGuestLearner } from './guest';

export interface AuthenticatedLearner {
  /** Internal immutable Postgres UUID (`learners.id`) used for all ownership checks. */
  learnerId: string;
  /** Immutable WorkOS subject ID (`learners.workos_user_id`), or synthetic `guest:<uuid>` for guests. */
  workosUserId: string;
  /** Alias for `learnerId` kept for internal route compatibility. */
  userId: string;
  email: string | null;
  authMethod: 'cookie' | 'bearer_jwt' | 'test_cookie' | 'test_bearer' | 'guest_cookie';
  sessionId: string | null;
  isGuest?: boolean;
  /** Hidden-course preview access (`learners.can_open_hidden_courses`). Always `false` for guests. */
  canOpenHiddenCourses?: boolean;
  /** Read-only saved Chosen Exam preference (`learners.chosen_exam_id`; unused until #201). */
  chosenExamId?: string | null;
}

interface JwkKey {
  kty: string;
  kid?: string;
  use?: string;
  alg?: string;
  n?: string;
  e?: string;
  [key: string]: unknown;
}

interface JwksCacheEntry {
  clientId: string;
  fetchedAt: number;
  keysByKid: Map<string, JwkKey>;
}

const JWKS_SOFT_REFRESH_MS = 10 * 60 * 1000;
const JWKS_TTL_MS = 20 * 60 * 1000;
const JWKS_MIN_REFRESH_INTERVAL_MS = 10 * 1000;
const JWKS_FETCH_TIMEOUT_MS = 5 * 1000;

let jwksCacheGeneration = 0;
let jwksCache: JwksCacheEntry | null = null;
let lastJwksRefreshAttempt: {
  clientId: string;
  attemptedAt: number;
} | null = null;
let inflightJwksRefresh: {
  clientId: string;
  promise: Promise<Map<string, JwkKey> | null>;
} | null = null;
const parsedPublicKeyCache = new WeakMap<JwkKey, crypto.KeyObject>();

export function clearJwksCacheForTests(): void {
  jwksCacheGeneration += 1;
  jwksCache = null;
  lastJwksRefreshAttempt = null;
  inflightJwksRefresh = null;
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | null {
  try {
    const raw = Buffer.from(segment, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

function isValidRs256SigningJwk(jwk: JwkKey): boolean {
  return (
    jwk.kty === 'RSA' &&
    (!jwk.use || jwk.use === 'sig') &&
    (!jwk.alg || jwk.alg === 'RS256')
  );
}

function getOrCreatePublicKey(jwk: JwkKey): crypto.KeyObject | null {
  if (!isValidRs256SigningJwk(jwk)) return null;

  const fromWeak = parsedPublicKeyCache.get(jwk);
  if (fromWeak) {
    return fromWeak.asymmetricKeyType === 'rsa' ? fromWeak : null;
  }

  try {
    const keyObj = crypto.createPublicKey({
      key: jwk,
      format: 'jwk',
    });
    if (keyObj.asymmetricKeyType !== 'rsa') return null;
    parsedPublicKeyCache.set(jwk, keyObj);
    return keyObj;
  } catch {
    return null;
  }
}

function refreshWorkOsJwksFromNetwork(clientId: string): Promise<Map<string, JwkKey> | null> {
  if (inflightJwksRefresh && inflightJwksRefresh.clientId === clientId) {
    return inflightJwksRefresh.promise;
  }

  const generation = jwksCacheGeneration;
  lastJwksRefreshAttempt = {
    clientId,
    attemptedAt: getServerClock().nowMs(),
  };

  const jwksUrl = `https://api.workos.com/sso/jwks/${encodeURIComponent(clientId)}`;
  const refreshPromise = (async (): Promise<Map<string, JwkKey> | null> => {
    try {
      const res = await fetch(jwksUrl, {
        method: 'GET',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(JWKS_FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        console.error(`[auth] failed to fetch WorkOS JWKS (${res.status})`);
        return jwksCache?.clientId === clientId ? jwksCache.keysByKid : null;
      }
      const body = (await res.json()) as { keys?: unknown } | null;
      if (!body || !Array.isArray(body.keys)) {
        console.error('[auth] WorkOS JWKS response missing keys array; preserving cached keys');
        return jwksCache?.clientId === clientId ? jwksCache.keysByKid : null;
      }

      const map = new Map<string, JwkKey>();
      for (const rawKey of body.keys) {
        if (!rawKey || typeof rawKey !== 'object' || Array.isArray(rawKey)) continue;
        const key = rawKey as JwkKey;
        if (typeof key.kid !== 'string' || key.kid.length === 0) continue;
        if (!getOrCreatePublicKey(key)) continue;
        map.set(key.kid, key);
      }

      if (map.size === 0) {
        console.error(
          '[auth] WorkOS JWKS response contained 0 valid RSA signing keys; preserving cached keys'
        );
        return jwksCache?.clientId === clientId ? jwksCache.keysByKid : null;
      }

      if (jwksCacheGeneration === generation) {
        jwksCache = {
          clientId,
          fetchedAt: getServerClock().nowMs(),
          keysByKid: map,
        };
      }
      return map;
    } catch (err) {
      console.error(
        '[auth] WorkOS JWKS fetch error:',
        err instanceof Error ? err.message : String(err)
      );
      return jwksCache?.clientId === clientId ? jwksCache.keysByKid : null;
    }
  })();

  inflightJwksRefresh = { clientId, promise: refreshPromise };
  void refreshPromise.finally(() => {
    if (inflightJwksRefresh?.promise === refreshPromise) {
      inflightJwksRefresh = null;
    }
  });
  return refreshPromise;
}

async function fetchWorkOsJwks(
  clientId: string,
  forceRefresh = false
): Promise<Map<string, JwkKey> | null> {
  const testAdapter = getWorkOsTestAdapter();
  if (testAdapter?.jwksFetcher) {
    const injected = await testAdapter.jwksFetcher(clientId, forceRefresh);
    return injected as Map<string, JwkKey> | null;
  }

  const now = getServerClock().nowMs();
  const hasMatchingCache = jwksCache !== null && jwksCache.clientId === clientId;
  const hasRecentRefreshAttempt =
    lastJwksRefreshAttempt !== null &&
    lastJwksRefreshAttempt.clientId === clientId &&
    now - lastJwksRefreshAttempt.attemptedAt < JWKS_MIN_REFRESH_INTERVAL_MS;

  if (!forceRefresh && hasMatchingCache && jwksCache) {
    const ageMs = now - jwksCache.fetchedAt;
    if (ageMs < JWKS_SOFT_REFRESH_MS) {
      return jwksCache.keysByKid;
    }
    if (ageMs < JWKS_TTL_MS) {
      // Stale-while-revalidate: serve warm cached keys immediately without blocking the turn,
      // and refresh in the background (with cooldown backoff + Vercel waitUntil registration).
      if (inflightJwksRefresh?.clientId !== clientId && !hasRecentRefreshAttempt) {
        waitUntil(refreshWorkOsJwksFromNetwork(clientId));
      }
      return jwksCache.keysByKid;
    }
  }

  // Deduplicate concurrent callers onto an already in-flight refresh before checking cooldown.
  if (inflightJwksRefresh && inflightJwksRefresh.clientId === clientId) {
    return inflightJwksRefresh.promise;
  }

  if (
    hasRecentRefreshAttempt ||
    (forceRefresh &&
      hasMatchingCache &&
      jwksCache &&
      now - jwksCache.fetchedAt < JWKS_MIN_REFRESH_INTERVAL_MS)
  ) {
    return hasMatchingCache && jwksCache ? jwksCache.keysByKid : null;
  }

  return refreshWorkOsJwksFromNetwork(clientId);
}

function isValidWorkOsIssuer(iss: unknown, clientId: string): boolean {
  if (typeof iss !== 'string' || iss.trim().length === 0) return false;
  const normalizedIss = iss.trim().replace(/\/+$/, '');

  const configuredIssuers = process.env.WORKOS_ISSUER?.split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (configuredIssuers && configuredIssuers.length > 0) {
    return configuredIssuers.includes(normalizedIss);
  }

  if (
    normalizedIss === `https://api.workos.com/user_management/${clientId}` ||
    normalizedIss === 'https://api.workos.com'
  ) {
    return true;
  }

  try {
    const url = new URL(normalizedIss);
    if (url.protocol !== 'https:') return false;
    if (url.hostname.endsWith('.authkit.app')) return true;
  } catch {
    return false;
  }

  return false;
}

interface VerifiedIdentity {
  workosUserId: string;
  email: string | null;
  authMethod: AuthenticatedLearner['authMethod'];
  sessionId: string | null;
}

async function verifyBearerWorkOsJwt(token: string): Promise<VerifiedIdentity | null> {
  const testAdapter = getWorkOsTestAdapter();
  if (testAdapter?.verifyBearerToken) {
    const res = await testAdapter.verifyBearerToken(token);
    if (!res) return null;
    return {
      workosUserId: res.workosUserId,
      email: res.email,
      authMethod: 'test_bearer',
      sessionId: res.sessionId ?? null,
    };
  }

  const clientId = process.env.WORKOS_CLIENT_ID;
  if (!clientId) {
    console.error('[auth] WORKOS_CLIENT_ID not set; cannot verify Bearer JWT');
    return null;
  }

  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  if (!headerB64 || !payloadB64 || !sigB64) return null;

  const header = decodeBase64UrlJson(headerB64);
  const payload = decodeBase64UrlJson(payloadB64);
  if (!header || !payload) return null;

  if (header.alg !== 'RS256') return null;
  const kid = typeof header.kid === 'string' ? header.kid : null;
  if (!kid) return null;

  const sub =
    typeof payload.sub === 'string' && payload.sub.trim().length > 0
      ? payload.sub.trim()
      : null;
  if (!sub) return null;

  // Match @workos-inc/authkit-nextjs isUserAccessTokenPayload: reject non-user tokens
  // (agent/widget tokens or tokens missing session/auth_time claims).
  const sid =
    typeof payload.sid === 'string' && payload.sid.trim().length > 0
      ? payload.sid.trim()
      : null;
  if (!sid) return null;
  if (typeof payload.auth_time !== 'number' || !Number.isFinite(payload.auth_time)) {
    return null;
  }
  if (payload.sub_profile !== undefined && payload.sub_profile !== 'user') {
    return null;
  }
  if (payload.sub_type !== undefined) {
    return null;
  }

  const nowSec = Math.floor(getServerClock().nowMs() / 1000);
  if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null;
  if (payload.exp <= nowSec - 5) return null;
  if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 5) return null;

  if (!isValidWorkOsIssuer(payload.iss, clientId)) return null;

  let keys = await fetchWorkOsJwks(clientId, false);
  let jwk = keys?.get(kid);
  if (!jwk) {
    keys = await fetchWorkOsJwks(clientId, true);
    jwk = keys?.get(kid);
  }
  if (!jwk) return null;

  try {
    const publicKey = getOrCreatePublicKey(jwk);
    if (!publicKey) return null;
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
    const signature = Buffer.from(sigB64, 'base64url');
    const valid = crypto.verify('RSA-SHA256', signingInput, publicKey, signature);
    if (!valid) return null;
  } catch {
    return null;
  }

  const email =
    typeof payload.email === 'string' && payload.email.length > 0 ? payload.email : null;
  return {
    workosUserId: sub,
    email,
    authMethod: 'bearer_jwt',
    sessionId: sid,
  };
}

const IRON_MAC_PREFIX = 'Fe26.2';
const IRON_TIMESTAMP_SKEW_MS = 60 * 1000;
const IRON_MIN_PASSWORD_LENGTH = 32;

function unsealIronSessionPayload(sealed: string, password: string): Record<string, unknown> | null {
  if (!sealed || password.length < IRON_MIN_PASSWORD_LENGTH) return null;

  const tildeParts = sealed.split('~');
  if (tildeParts.length > 2) return null;
  const [sealWithoutVersion, versionStr] = tildeParts;
  if (versionStr !== undefined && !/^\d+$/.test(versionStr)) return null;
  const tokenVersion = versionStr === undefined ? null : Number.parseInt(versionStr, 10);
  const parts = sealWithoutVersion.split('*');
  if (parts.length !== 8) return null;

  const [prefix, passwordId, encSalt, encIvB64, encB64, expiration, hmacSalt, hmacB64] = parts;
  if (prefix !== IRON_MAC_PREFIX) return null;
  if (passwordId !== '' && passwordId !== '1' && passwordId !== 'default') return null;
  if (!encSalt || !hmacSalt) return null;

  if (expiration) {
    if (!/^\d+$/.test(expiration)) return null;
    const expMs = Number.parseInt(expiration, 10);
    if (!Number.isFinite(expMs) || expMs <= Date.now() - IRON_TIMESTAMP_SKEW_MS) {
      return null;
    }
  }

  try {
    const macBaseString = `${prefix}*${passwordId}*${encSalt}*${encIvB64}*${encB64}*${expiration}`;
    const hmacKey = crypto.pbkdf2Sync(password, hmacSalt, 1, 32, 'sha1');
    const expectedHmac = crypto
      .createHmac('sha256', hmacKey)
      .update(macBaseString, 'utf8')
      .digest('base64url');
    const expectedBuf = Buffer.from(expectedHmac, 'utf8');
    const actualBuf = Buffer.from(hmacB64, 'utf8');
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return null;
    }

    const encKey = crypto.pbkdf2Sync(password, encSalt, 1, 32, 'sha1');
    const iv = Buffer.from(encIvB64, 'base64url');
    if (iv.length !== 16) return null;
    const ciphertext = Buffer.from(encB64, 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-cbc', encKey, iv);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(decrypted) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (tokenVersion === 2) {
      return record;
    }
    const persistent = record.persistent;
    return persistent && typeof persistent === 'object' && !Array.isArray(persistent)
      ? (persistent as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Unseals the AuthKit `wos-session` cookie directly to recover `sessionId` and `workosUserId`
 * during WorkOS outages when middleware could not attach `x-workos-session` for `withAuth()`.
 * Enforces SEC-1219 binding between sealed `user.id` and the access token `sub`.
 */
export function unsealWorkOsSessionCookie(
  request: Request
): { sessionId: string; workosUserId: string | null } | null {
  const password = process.env.WORKOS_COOKIE_PASSWORD;
  if (!password || password.length < IRON_MIN_PASSWORD_LENGTH) return null;

  const cookieName = process.env.WORKOS_COOKIE_NAME || 'wos-session';
  const sealed = parseCookieHeader(request.headers.get('cookie'), cookieName);
  if (!sealed) return null;

  const session = unsealIronSessionPayload(sealed, password);
  if (!session || typeof session.accessToken !== 'string') return null;

  const jwtParts = session.accessToken.split('.');
  if (jwtParts.length !== 3 || !jwtParts[1]) return null;
  const jwtPayload = decodeBase64UrlJson(jwtParts[1]);
  if (!jwtPayload) return null;

  const sub =
    typeof jwtPayload.sub === 'string' && jwtPayload.sub.trim().length > 0
      ? jwtPayload.sub.trim()
      : null;
  const sid =
    typeof jwtPayload.sid === 'string' && jwtPayload.sid.trim().length > 0
      ? jwtPayload.sid.trim()
      : null;
  if (!sid) return null;

  const sealedUser = session.user as { id?: unknown } | undefined;
  if (sealedUser && typeof sealedUser.id === 'string' && sub && sealedUser.id !== sub) {
    return null;
  }

  return { sessionId: sid, workosUserId: sub };
}

async function resolveTestCookieIdentity(request?: Request): Promise<VerifiedIdentity | null> {
  if (!isTestAdaptersEnabled()) return null;

  const testAdapter = getWorkOsTestAdapter();
  if (testAdapter?.resolveCookieIdentity) {
    const resolved = await testAdapter.resolveCookieIdentity(request);
    if (resolved) {
      return {
        workosUserId: resolved.workosUserId,
        email: resolved.email,
        authMethod: 'test_cookie',
        sessionId: resolved.sessionId ?? null,
      };
    }
  }

  let rawToken: string | null = null;
  if (request) {
    rawToken = parseCookieHeader(request.headers.get('cookie'), TEST_SESSION_COOKIE_NAME);
  } else {
    try {
      const cookieStore = await cookies();
      rawToken = cookieStore.get(TEST_SESSION_COOKIE_NAME)?.value ?? null;
    } catch {
      rawToken = null;
    }
  }

  if (!rawToken) return null;
  const payload = verifyTestSessionToken(rawToken);
  if (!payload) return null;

  return {
    workosUserId: payload.workosUserId,
    email: payload.email,
    authMethod: 'test_cookie',
    sessionId: payload.sessionId,
  };
}

async function resolveWorkOsCookieIdentity(): Promise<VerifiedIdentity | null> {
  // In test mode when WorkOS credentials are unset, skip calling AuthKit withAuth()
  if (
    isTestAdaptersEnabled() &&
    (!process.env.WORKOS_CLIENT_ID || !process.env.WORKOS_COOKIE_PASSWORD)
  ) {
    return null;
  }

  try {
    const auth = await withAuth();
    if (auth.user) {
      return {
        workosUserId: auth.user.id,
        email: auth.user.email ?? null,
        authMethod: 'cookie',
        sessionId: 'sessionId' in auth && typeof auth.sessionId === 'string' ? auth.sessionId : null,
      };
    }
  } catch {
    return null;
  }

  return null;
}

async function finalizeAuthenticatedLearner(
  identity: VerifiedIdentity | null,
  onVerifiedSubject?: (workosUserId: string) => void
): Promise<AuthenticatedLearner | null> {
  if (!identity) return null;
  // A verified provider subject alone is not an authorized learner. Routes may
  // bind a failure receipt before the database checks have completed.
  onVerifiedSubject?.(identity.workosUserId);

  const learnerRow = await upsertLearnerForSession(
    identity.workosUserId,
    identity.email,
    identity.sessionId
  );
  if (!learnerRow) return null;

  return {
    learnerId: learnerRow.id,
    workosUserId: learnerRow.workosUserId,
    userId: learnerRow.id,
    email: learnerRow.email,
    authMethod: identity.authMethod,
    sessionId: identity.sessionId,
    canOpenHiddenCourses: learnerRow.canOpenHiddenCourses,
    chosenExamId: learnerRow.chosenExamId,
  };
}

/**
 * Resolves and verifies the authenticated learner from an incoming HTTP Request,
 * upserting the internal `learners` row keyed by immutable `workos_user_id`.
 *
 * Security invariants:
 * - When an `Authorization: Bearer ...` header is present, ONLY Bearer JWT verification
 *   runs — invalid or expired Bearer tokens NEVER fall back to cookies.
 * - Revoked sessions (`revoked_sessions`) are rejected immediately even if a cookie or
 *   token has not yet expired.
 */
export async function resolveAuthenticatedLearner(
  request?: Request,
  onVerifiedSubject?: (workosUserId: string) => void
): Promise<AuthenticatedLearner | null> {
  if (request) {
    const authHeader = request.headers.get('authorization');
    if (authHeader && /^Bearer\b/i.test(authHeader.trim())) {
      const token = authHeader.trim().replace(/^Bearer\s+/i, '').trim();
      if (!token) return null;
      const bearerIdentity = await verifyBearerWorkOsJwt(token);
      return finalizeAuthenticatedLearner(bearerIdentity, onVerifiedSubject);
    }
  }

  const testIdentity = await resolveTestCookieIdentity(request);
  if (testIdentity) {
    return finalizeAuthenticatedLearner(testIdentity, onVerifiedSubject);
  }

  const cookieIdentity = await resolveWorkOsCookieIdentity();
  return finalizeAuthenticatedLearner(cookieIdentity, onVerifiedSubject);
}

/**
 * Alias for `resolveAuthenticatedLearner` used by API route handlers.
 */
export const requireLearner = resolveAuthenticatedLearner;

/**
 * Server Component helper to resolve the signed-in learner (supporting both
 * WorkOS AuthKit cookies and test adapter cookies in non-production test mode).
 * Strictly returns `null` for guests so protected pages continue to require sign-in.
 */
export async function getCurrentLearner(): Promise<AuthenticatedLearner | null> {
  return resolveAuthenticatedLearner(undefined);
}

/**
 * Resolves a signed-in learner first, falling back to an existing verified guest cookie
 * ONLY when no `Authorization: Bearer` header is present.
 * Use ONLY on Lesson 1.1.1-scoped seams; every other route must use `resolveAuthenticatedLearner`.
 */
export async function resolveLearnerOrGuest(
  request?: Request,
  onVerifiedSubject?: (workosUserId: string) => void
): Promise<AuthenticatedLearner | null> {
  const authenticated = await resolveAuthenticatedLearner(request, onVerifiedSubject);
  if (authenticated) return authenticated;
  if (request && hasBearerAuth(request)) return null;
  return resolveGuestLearner(request);
}
