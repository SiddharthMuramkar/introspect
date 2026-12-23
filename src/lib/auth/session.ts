import crypto from 'node:crypto';
import { withAuth } from '@workos-inc/authkit-nextjs';

export interface AuthenticatedLearner {
  userId: string;
  email: string | null;
  authMethod: 'cookie' | 'bearer_jwt';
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
  fetchedAt: number;
  keysByKid: Map<string, JwkKey>;
}

const JWKS_TTL_MS = 10 * 60 * 1000;
const JWKS_MIN_REFRESH_INTERVAL_MS = 10 * 1000;

let jwksCache: JwksCacheEntry | null = null;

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

async function fetchWorkOsJwks(clientId: string, forceRefresh = false): Promise<Map<string, JwkKey> | null> {
  const now = Date.now();
  if (
    !forceRefresh &&
    jwksCache &&
    now - jwksCache.fetchedAt < JWKS_TTL_MS
  ) {
    return jwksCache.keysByKid;
  }
  if (
    forceRefresh &&
    jwksCache &&
    now - jwksCache.fetchedAt < JWKS_MIN_REFRESH_INTERVAL_MS
  ) {
    return jwksCache.keysByKid;
  }

  const jwksUrl = `https://api.workos.com/sso/jwks/${encodeURIComponent(clientId)}`;
  try {
    const res = await fetch(jwksUrl, {
      method: 'GET',
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      console.error(`[auth] failed to fetch WorkOS JWKS (${res.status})`);
      return jwksCache?.keysByKid ?? null;
    }
    const body = (await res.json()) as { keys?: JwkKey[] };
    const map = new Map<string, JwkKey>();
    for (const key of body.keys ?? []) {
      if (key && typeof key.kid === 'string' && key.kid.length > 0) {
        map.set(key.kid, key);
      }
    }
    jwksCache = { fetchedAt: now, keysByKid: map };
    return map;
  } catch (err) {
    console.error('[auth] WorkOS JWKS fetch error:', err instanceof Error ? err.message : String(err));
    return jwksCache?.keysByKid ?? null;
  }
}

function isValidWorkOsIssuer(iss: unknown, clientId: string): boolean {
  if (typeof iss !== 'string' || iss.trim().length === 0) return false;
  const normalizedIss = iss.trim().replace(/\/+$/, '');

  const configuredIssuers = process.env.WORKOS_ISSUER
    ?.split(',')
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
    // Allow WorkOS hosted AuthKit domain issuers (e.g., https://<slug>.authkit.app)
    if (url.hostname.endsWith('.authkit.app')) return true;
  } catch {
    return false;
  }

  return false;
}

async function verifyBearerWorkOsJwt(token: string): Promise<AuthenticatedLearner | null> {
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

  const sub = typeof payload.sub === 'string' && payload.sub.trim().length > 0 ? payload.sub.trim() : null;
  if (!sub) return null;

  const nowSec = Math.floor(Date.now() / 1000);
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
    const publicKey = crypto.createPublicKey({
      key: jwk as crypto.JsonWebKey,
      format: 'jwk',
    });
    const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
    const signature = Buffer.from(sigB64, 'base64url');
    const valid = crypto.verify('RSA-SHA256', signingInput, publicKey, signature);
    if (!valid) return null;
  } catch {
    return null;
  }

  const email = typeof payload.email === 'string' && payload.email.length > 0 ? payload.email : null;
  return {
    userId: sub,
    email,
    authMethod: 'bearer_jwt',
  };
}

export async function requireLearner(request: Request): Promise<AuthenticatedLearner | null> {
  const authHeader = request.headers.get('authorization');
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!token) return null;
    // Never bypass or fall back to cookies when an invalid Bearer token is presented
    return verifyBearerWorkOsJwt(token);
  }

  try {
    const auth = await withAuth();
    if (auth.user) {
      return {
        userId: auth.user.id,
        email: auth.user.email ?? null,
        authMethod: 'cookie',
      };
    }
  } catch {
    return null;
  }

  return null;
}
