import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import type { Pool } from 'pg';
import { getDbPool } from '@/lib/db/pool';
import { getServerClock, isTestAdaptersEnabled } from '@/lib/testing/adapters';
import { clientDetails } from './request-context';
import {
  buildClearedCookieHeader,
  getTrustedAppOrigin,
  parseCookieHeader,
} from './security';
import type { AuthenticatedLearner } from './session';

export const GUEST_LESSON_ID = 'topic-1-1-lesson-1' as const;
export const GUEST_SESSION_COOKIE_NAME = 'introspect-guest-session' as const;
export const GUEST_RETENTION_DAYS = 7 as const;
export const GUEST_RETENTION_SECONDS = GUEST_RETENTION_DAYS * 24 * 60 * 60;
export const GUEST_RETENTION_MS = GUEST_RETENTION_SECONDS * 1000;
export const GUEST_MAX_TUTOR_MESSAGES = 5 as const;
export const GUEST_MAX_NEW_PER_IP_PER_DAY = 10 as const;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface GuestCookiePayload {
  guestLearnerId: string;
  expMs: number;
}

export function isGuestAllowedLessonId(lessonId: string | null | undefined): boolean {
  return typeof lessonId === 'string' && lessonId.trim() === GUEST_LESSON_ID;
}

function resolveGuestCookieSecret(): string | null {
  const configured = process.env.WORKOS_COOKIE_PASSWORD?.trim();
  if (configured && configured.length > 0) return configured;
  if (isTestAdaptersEnabled()) {
    return 'introspect-test-guest-cookie-secret-v1';
  }
  return null;
}

function resolveGuestIpHashSalt(overrideSalt?: string): string {
  const secret =
    overrideSalt ??
    process.env.GUEST_IP_HASH_SALT?.trim() ??
    process.env.TELEMETRY_PSEUDONYM_SALT?.trim() ??
    process.env.WORKOS_COOKIE_PASSWORD?.trim();
  if (secret && secret.length > 0) return secret;
  if (isTestAdaptersEnabled()) {
    return 'introspect-test-guest-ip-hash-salt-v1';
  }
  throw new Error('Missing cryptographic salt for guest IP hashing');
}

function signBody(body: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${GUEST_SESSION_COOKIE_NAME}.${body}`, 'utf8')
    .digest('base64url');
}

/**
 * Signs a guest cookie payload using HMAC-SHA-256 keyed by `WORKOS_COOKIE_PASSWORD`.
 */
export function signGuestCookieToken(payload: GuestCookiePayload): string {
  const secret = resolveGuestCookieSecret();
  if (!secret) {
    throw new Error('WORKOS_COOKIE_PASSWORD is required to sign guest session cookies');
  }
  if (!UUID_RE.test(payload.guestLearnerId)) {
    throw new Error('Invalid guestLearnerId');
  }
  const body = Buffer.from(
    JSON.stringify({
      gid: payload.guestLearnerId,
      exp: Math.floor(payload.expMs),
    }),
    'utf8'
  ).toString('base64url');
  return `${body}.${signBody(body, secret)}`;
}

/**
 * Verifies an HMAC-SHA-256 guest cookie token using constant-time comparison and checks expiry.
 */
export function verifyGuestCookieToken(
  rawToken: string | null | undefined,
  nowMs: number = getServerClock().nowMs()
): GuestCookiePayload | null {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const secret = resolveGuestCookieSecret();
  if (!secret) return null;

  const dotIdx = rawToken.indexOf('.');
  if (dotIdx <= 0 || rawToken.indexOf('.', dotIdx + 1) !== -1) return null;

  const body = rawToken.slice(0, dotIdx);
  const signature = rawToken.slice(dotIdx + 1);
  if (!body || !signature) return null;

  const expected = Buffer.from(signBody(body, secret), 'utf8');
  const actual = Buffer.from(signature, 'utf8');
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as {
      gid?: unknown;
      exp?: unknown;
    };
    if (typeof parsed.gid !== 'string' || !UUID_RE.test(parsed.gid)) return null;
    if (typeof parsed.exp !== 'number' || !Number.isFinite(parsed.exp)) return null;
    if (parsed.exp <= nowMs) return null;
    return {
      guestLearnerId: parsed.gid,
      expMs: parsed.exp,
    };
  } catch {
    return null;
  }
}

export function buildGuestSetCookieHeader(
  token: string,
  options?: { secure?: boolean; maxAgeSeconds?: number }
): string {
  const maxAge = Math.max(0, Math.floor(options?.maxAgeSeconds ?? GUEST_RETENTION_SECONDS));
  const segments = [
    `${GUEST_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAge}`,
    'SameSite=Lax',
    'HttpOnly',
  ];
  if (options?.secure) {
    segments.push('Secure');
  }
  return segments.join('; ');
}

export function buildClearedGuestCookieHeader(options?: { secure?: boolean }): string {
  return buildClearedCookieHeader(GUEST_SESSION_COOKIE_NAME, {
    secure: options?.secure,
    httpOnly: true,
  });
}

export async function clearGuestSessionCookie(origin: string): Promise<void> {
  try {
    (await cookies()).set(GUEST_SESSION_COOKIE_NAME, '', {
      httpOnly: true,
      sameSite: 'lax',
      secure: origin.startsWith('https://'),
      path: '/',
      maxAge: 0,
    });
  } catch {
    // Ignore outside request cookie context
  }
}

/**
 * Reads and verifies the signed guest cookie from an explicit HTTP Request or Next `cookies()`.
 */
export async function readGuestCookiePayload(
  request?: Request
): Promise<GuestCookiePayload | null> {
  let rawToken: string | null = null;
  if (request) {
    rawToken = parseCookieHeader(request.headers.get('cookie'), GUEST_SESSION_COOKIE_NAME);
  } else {
    try {
      rawToken = (await cookies()).get(GUEST_SESSION_COOKIE_NAME)?.value ?? null;
    } catch {
      rawToken = null;
    }
  }
  return verifyGuestCookieToken(rawToken);
}

/**
 * Produces an irreversible salted HMAC-SHA-256 hex digest of a visitor's IP address.
 * Raw IP addresses are NEVER stored in Postgres or telemetry.
 */
export function hashGuestIpAddress(ipAddress: string, saltOverride?: string): string {
  const normalized = ipAddress.trim().toLowerCase();
  const salt = resolveGuestIpHashSalt(saltOverride);
  return crypto
    .createHmac('sha256', salt)
    .update(`guest-ip-v1:${normalized}`, 'utf8')
    .digest('hex');
}

function getNextUtcDayRetrySeconds(now: Date): number {
  const nextDay = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0,
    0
  );
  return Math.max(1, Math.ceil((nextDay - now.getTime()) / 1000));
}

function getUtcDateString(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Resolves an existing, unexpired guest learner from the signed HttpOnly cookie.
 * Always checks BOTH HMAC signature AND `learners.is_guest = TRUE` AND `guest_expires_at > now`.
 */
export async function resolveGuestLearner(
  request?: Request,
  poolOverride?: Pool
): Promise<AuthenticatedLearner | null> {
  const now = getServerClock().now();
  const payload = await readGuestCookiePayload(request);
  if (!payload) return null;

  const pool = poolOverride ?? (await getDbPool());
  const res = await pool.query<{
    id: string;
    workos_user_id: string;
    email: string | null;
  }>(
    `SELECT id, workos_user_id, email
       FROM learners
      WHERE id = $1
        AND is_guest = TRUE
        AND (guest_expires_at IS NULL OR guest_expires_at > $2)
      LIMIT 1`,
    [payload.guestLearnerId, now]
  );

  if (res.rows.length === 0) return null;
  const row = res.rows[0];
  return {
    learnerId: row.id,
    workosUserId: row.workos_user_id,
    userId: row.id,
    email: row.email,
    authMethod: 'guest_cookie',
    sessionId: null,
    isGuest: true,
  };
}

export type CreateGuestLearnerResult =
  | {
      ok: true;
      learner: AuthenticatedLearner;
      token: string;
      setCookieHeader: string;
      expiresAt: string;
    }
  | {
      ok: false;
      reason: 'IP_LIMIT_EXCEEDED';
      retryAfterSeconds: number;
    };

/**
 * Atomically enforces at most 10 new guest learners per salted IP hash per UTC day
 * and inserts a real `learners` row (`is_guest = TRUE`, 7-day `guest_expires_at`).
 */
export async function createGuestLearnerWithIpLimit(params: {
  request: Request;
  pool?: Pool;
  now?: Date;
  maxPerIpPerDay?: number;
}): Promise<CreateGuestLearnerResult> {
  const pool = params.pool ?? (await getDbPool());
  const now = params.now ?? getServerClock().now();
  const maxPerDay = Math.max(
    1,
    Math.floor(params.maxPerIpPerDay ?? GUEST_MAX_NEW_PER_IP_PER_DAY)
  );

  const details = clientDetails(params.request.headers);
  const ipAddress = details.ipAddress;

  // In local Playwright loopback runs (`INTROSPECT_TEST_ADAPTERS=1` without a forwarding
  // header), avoid exhausting a shared loopback bucket across repeated browser specs while
  // ALWAYS enforcing the cap whenever an IP header is present or in non-loopback/prod runs.
  const skipLocalLoopbackIpCap =
    !ipAddress &&
    isTestAdaptersEnabled() &&
    process.env.INTROSPECT_TEST_ADAPTERS === '1' &&
    process.env.NODE_ENV !== 'production';

  const ipHash = skipLocalLoopbackIpCap
    ? null
    : hashGuestIpAddress(ipAddress ?? 'missing-ip');
  const utcDay = getUtcDateString(now);

  const guestId = crypto.randomUUID();
  const syntheticWorkosId = `guest:${guestId}`;
  const expiresAt = new Date(now.getTime() + GUEST_RETENTION_MS);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (ipHash !== null) {
      const bucketRes = await client.query<{ created_count: number }>(
        `INSERT INTO guest_ip_creations (ip_hash, utc_day, created_count, updated_at)
         VALUES ($1, $2::date, 1, $3)
         ON CONFLICT (ip_hash, utc_day) DO UPDATE
           SET created_count = guest_ip_creations.created_count + 1,
               updated_at = $3
         WHERE guest_ip_creations.created_count < $4
         RETURNING created_count`,
        [ipHash, utcDay, now, maxPerDay]
      );

      if (bucketRes.rows.length === 0) {
        await client.query('ROLLBACK');
        return {
          ok: false,
          reason: 'IP_LIMIT_EXCEEDED',
          retryAfterSeconds: getNextUtcDayRetrySeconds(now),
        };
      }
    }

    const learnerRes = await client.query<{
      id: string;
      workos_user_id: string;
      email: string | null;
    }>(
      `INSERT INTO learners (
         id, workos_user_id, email, is_guest, guest_expires_at, created_at, updated_at
       )
       VALUES ($1, $2, NULL, TRUE, $3, $4, $4)
       RETURNING id, workos_user_id, email`,
      [guestId, syntheticWorkosId, expiresAt, now]
    );

    await client.query('COMMIT');

    const row = learnerRes.rows[0];
    const token = signGuestCookieToken({
      guestLearnerId: row.id,
      expMs: expiresAt.getTime(),
    });
    const isSecure = getTrustedAppOrigin(params.request).startsWith('https://');

    return {
      ok: true,
      learner: {
        learnerId: row.id,
        workosUserId: row.workos_user_id,
        userId: row.id,
        email: row.email,
        authMethod: 'guest_cookie',
        sessionId: null,
        isGuest: true,
      },
      token,
      setCookieHeader: buildGuestSetCookieHeader(token, {
        secure: isSecure,
        maxAgeSeconds: GUEST_RETENTION_SECONDS,
      }),
      expiresAt: expiresAt.toISOString(),
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Counts how many distinct logical Tutor messages a guest has used across their lifetime
 * (excluding `'released'` attempts that failed before output).
 */
export async function getGuestTutorUsage(
  guestLearnerId: string,
  options?: { pool?: Pool; limit?: number }
): Promise<{ used: number; limit: number }> {
  const pool = options?.pool ?? (await getDbPool());
  const limit = options?.limit ?? GUEST_MAX_TUTOR_MESSAGES;
  const res = await pool.query<{ cnt: number }>(
    `SELECT COUNT(DISTINCT COALESCE(logical_turn_id, id))::int AS cnt
       FROM spend_reservations
      WHERE learner_id = $1
        AND status IN ('reserved', 'settled', 'ceiling_retained')`,
    [guestLearnerId]
  );
  return {
    used: Number(res.rows[0]?.cnt ?? 0),
    limit,
  };
}

export type TransferGuestProgressResult =
  | { outcome: 'noop' }
  | { outcome: 'transferred'; transferredSessionId: string | null }
  | { outcome: 'kept_existing_account_progress' };

/**
 * Atomically moves a guest learner's Lesson 1.1.1 progress, tutor session, chat messages,
 * citations, surfaces (widgets + edits), and submissions to a signed-in account.
 *
 * - Locks both learner rows in deterministic UUID order (`id ASC`) to avoid deadlocks.
 * - If the target account ALREADY has a session or progress in Lesson 1.1.1, keeps the
 *   account's existing data untouched and deletes the guest record cleanly.
 * - `spend_reservations` stays in Postgres with `learner_id = NULL` & `is_guest = TRUE`
 *   (`ON DELETE SET NULL`) so guest spend still counts against the $1/day guest pool and
 *   $10/day platform cap without consuming the signed-in account's rolling 24h turn quota.
 */
export async function transferGuestProgressToLearner(params: {
  guestLearnerId: string;
  targetLearnerId: string;
  pool?: Pool;
  now?: Date;
}): Promise<TransferGuestProgressResult> {
  const { guestLearnerId, targetLearnerId } = params;
  if (!guestLearnerId || !targetLearnerId || guestLearnerId === targetLearnerId) {
    return { outcome: 'noop' };
  }
  if (!UUID_RE.test(guestLearnerId) || !UUID_RE.test(targetLearnerId)) {
    return { outcome: 'noop' };
  }

  const pool = params.pool ?? (await getDbPool());
  const now = params.now ?? getServerClock().now();
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    // Deterministic ascending lock order prevents deadlocks across concurrent sign-ins.
    const lockedRes = await client.query<{ id: string; is_guest: boolean }>(
      `SELECT id, is_guest
         FROM learners
        WHERE id IN ($1, $2)
        ORDER BY id ASC
        FOR UPDATE`,
      [guestLearnerId, targetLearnerId]
    );

    const guestRow = lockedRes.rows.find((r) => r.id === guestLearnerId);
    const targetRow = lockedRes.rows.find((r) => r.id === targetLearnerId);

    if (!guestRow || !guestRow.is_guest || !targetRow || targetRow.is_guest) {
      await client.query('ROLLBACK');
      return { outcome: 'noop' };
    }

    const stateRes = await client.query<{
      target_has_session: boolean;
      target_has_progress: boolean;
      guest_session_id: string | null;
    }>(
      `SELECT
         EXISTS (
           SELECT 1
             FROM tutor_sessions
            WHERE learner_id = $1
              AND session_kind = 'lesson'
              AND lesson_id = $3
         ) AS target_has_session,
         EXISTS (
           SELECT 1
             FROM lesson_progress
            WHERE learner_id = $1
              AND lesson_id = $3
         ) AS target_has_progress,
         (
           SELECT id
             FROM tutor_sessions
            WHERE learner_id = $2
              AND session_kind = 'lesson'
              AND lesson_id = $3
            LIMIT 1
         ) AS guest_session_id`,
      [targetLearnerId, guestLearnerId, GUEST_LESSON_ID]
    );

    const stateRow = stateRes.rows[0];
    const accountAlreadyHasProgress = Boolean(
      stateRow?.target_has_session || stateRow?.target_has_progress
    );

    if (accountAlreadyHasProgress) {
      await client.query(`DELETE FROM learners WHERE id = $1 AND is_guest = TRUE`, [
        guestLearnerId,
      ]);
      await client.query('COMMIT');
      return { outcome: 'kept_existing_account_progress' };
    }

    const guestSessionId = stateRow?.guest_session_id ?? null;

    // Fence any running guest turns before reparenting so we never collide with
    // `idx_turns_one_running_per_learner` on the target account.
    await client.query(
      `UPDATE turns
          SET status = 'stopped',
              generation = generation + 1,
              finish_reason = 'guest_transfer',
              updated_at = $2
        WHERE learner_id = $1
          AND status = 'running'`,
      [guestLearnerId, now]
    );

    if (guestSessionId) {
      await client.query(
        `UPDATE tutor_sessions
            SET learner_id = $1,
                updated_at = $3
          WHERE id = $2
            AND learner_id = $4`,
        [targetLearnerId, guestSessionId, now, guestLearnerId]
      );

      await client.query(
        `UPDATE turns
            SET learner_id = $1,
                updated_at = $3
          WHERE session_id = $2
            AND learner_id = $4`,
        [targetLearnerId, guestSessionId, now, guestLearnerId]
      );
    }

    await client.query(
      `UPDATE lesson_progress
          SET learner_id = $1,
              updated_at = $3
        WHERE learner_id = $2
          AND lesson_id = $4`,
      [targetLearnerId, guestLearnerId, now, GUEST_LESSON_ID]
    );

    // Deleting the guest row cascades any remaining non-transferred guest state while
    // `spend_reservations` stays preserved (`ON DELETE SET NULL`) for daily/monthly spend caps.
    await client.query(`DELETE FROM learners WHERE id = $1 AND is_guest = TRUE`, [
      guestLearnerId,
    ]);

    await client.query('COMMIT');
    return {
      outcome: 'transferred',
      transferredSessionId: guestSessionId,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Deletes expired guest learner rows (`is_guest = TRUE AND guest_expires_at <= now`),
 * cascading their sessions/chat/widgets/progress while NEVER touching signed-in accounts
 * and preserving `spend_reservations` via `ON DELETE SET NULL`.
 * Also cleans up salted IP buckets older than 7 days.
 */
export async function pruneExpiredGuestLearners(
  poolOverride?: Pool,
  now: Date = getServerClock().now()
): Promise<{ deletedGuestCount: number; deletedIpBucketCount: number }> {
  const pool = poolOverride ?? (await getDbPool());
  const guestRes = await pool.query(
    `DELETE FROM learners
      WHERE is_guest = TRUE
        AND guest_expires_at IS NOT NULL
        AND guest_expires_at <= $1`,
    [now]
  );

  const ipCutoff = new Date(now.getTime() - GUEST_RETENTION_MS);
  const ipCutoffDay = getUtcDateString(ipCutoff);
  const ipRes = await pool.query(
    `DELETE FROM guest_ip_creations
      WHERE utc_day < $1::date`,
    [ipCutoffDay]
  );

  return {
    deletedGuestCount: guestRes.rowCount ?? 0,
    deletedIpBucketCount: ipRes.rowCount ?? 0,
  };
}
