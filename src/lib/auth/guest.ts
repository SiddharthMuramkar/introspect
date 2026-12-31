import crypto from 'node:crypto';
import { isIP } from 'node:net';
import { cookies } from 'next/headers';
import type { Pool } from 'pg';
import {
  createExamVisibilityCache,
  openExams,
  openExamsForLesson,
  requireExam,
  type ExamContext,
  type ExamVisibilityOptions,
} from '@/lib/content/exam-visibility';
import type { DbQueryable } from '@/lib/content/projections';
import { TX_BEGIN_WITH_LOCAL_TIMEOUTS_SQL, getDbPool } from '@/lib/db/pool';
import {
  resolveTutorQuotaConfig,
  spendReservationTurnKeySql,
} from '@/lib/limits/quotas';
import { getServerClock, isTestAdaptersEnabled } from '@/lib/testing/adapters';
import { resolveSharedLessonExam } from './chosen-exam';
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

/**
 * Resolves the visitor-eligible first Lesson in study order for a live `ExamContext` (#220).
 *
 * - Production Exam contracts (`ccar-f`, `ccdv-f`, `ccar-p`, `ccdv-p`) use
 *   `examCtx.contract.guestLessonId` directly (`topic-1-1-lesson-1`, `ccarp-who-does-each-part`,
 *   `ccdvp-record-a-run`).
 * - Test-only contracts (`demo-f`) resolve the active release's first Lesson in syllabus study
 *   order (`courses.metadata_json->'topic_study_order'`, then domain/topic/lesson `display_order`),
 *   falling back to `examCtx.contract.guestLessonId` if no lesson rows are published.
 */
export async function resolveGuestLessonIdForExamContext(
  examCtx: ExamContext,
  db?: DbQueryable
): Promise<string> {
  if (!examCtx.contract.testOnly) {
    return examCtx.contract.guestLessonId;
  }

  const queryable = db ?? (await getDbPool());
  try {
    const res = await queryable.query<{ lesson_id: string }>(
      `SELECT l.lesson_id
         FROM lessons l
         LEFT JOIN topics t
           ON t.content_release_id = l.content_release_id
          AND t.topic_id = l.topic_id
         LEFT JOIN exam_domains d
           ON d.content_release_id = t.content_release_id
          AND d.domain_id = t.domain_id
         LEFT JOIN courses c
           ON c.content_release_id = d.content_release_id
          AND c.course_id = d.course_id
         LEFT JOIN LATERAL (
           SELECT MIN(ord.ordinality)::int AS topic_study_rank
             FROM jsonb_array_elements_text(
               CASE
                 WHEN jsonb_typeof(c.metadata_json->'topic_study_order') = 'array'
                   THEN c.metadata_json->'topic_study_order'
                 ELSE '[]'::jsonb
               END
             ) WITH ORDINALITY AS ord(topic_id, ordinality)
            WHERE BTRIM(ord.topic_id) = l.topic_id
         ) tso ON TRUE
        WHERE l.content_release_id = $1
        ORDER BY
          CASE WHEN tso.topic_study_rank IS NOT NULL THEN 0 ELSE 1 END ASC,
          COALESCE(tso.topic_study_rank, 0) ASC,
          COALESCE(d.display_order, 0) ASC,
          COALESCE(t.display_order, 0) ASC,
          COALESCE(l.display_order, 0) ASC,
          l.lesson_id ASC
        LIMIT 1`,
      [examCtx.releaseId]
    );
    const firstLessonId = res.rows[0]?.lesson_id?.trim();
    if (firstLessonId) {
      return firstLessonId;
    }
  } catch (err) {
    const pgCode =
      typeof err === 'object' && err !== null && 'code' in err
        ? String((err as { code?: unknown }).code ?? '')
        : '';
    if (pgCode !== '42P01') {
      throw err;
    }
  }

  return examCtx.contract.guestLessonId;
}

/**
 * Returns the deduplicated list of visitor-eligible first-Lesson IDs across every
 * visitor-live Course (`openExams(null)` — strictly independent of hidden preview access).
 */
export async function listVisitorEligibleGuestLessonIds(
  db?: DbQueryable,
  options?: ExamVisibilityOptions
): Promise<string[]> {
  const queryable = db ?? (await getDbPool());
  const visitorOpenExams = await openExams(null, queryable, options);
  const seen = new Set<string>();
  const eligible: string[] = [];
  for (const examCtx of visitorOpenExams) {
    const lessonId = await resolveGuestLessonIdForExamContext(examCtx, queryable);
    if (lessonId && !seen.has(lessonId)) {
      seen.add(lessonId);
      eligible.push(lessonId);
    }
  }
  return eligible;
}

export type GuestLessonEligibilityResult =
  | {
      readonly eligible: true;
      readonly lessonId: string;
      readonly exam: ExamContext;
      readonly openExams: readonly ExamContext[];
      readonly isSharedLesson: boolean;
      readonly guestLessonId: string;
    }
  | {
      readonly eligible: false;
      readonly reason: 'INVALID_LESSON_ID' | 'NO_ACTIVE_RELEASE' | 'NOT_ELIGIBLE';
    };

/**
 * Single multi-exam guest eligibility check shared across initial Lesson admission,
 * session get/create, progress, A2UI RPC and state, and Tutor turns and stop (#220).
 *
 * Rules:
 * - Resolves visitor-live contracts strictly via `openExams(null)` (Hidden Courses confer
 *   zero guest eligibility, independent of any preview access).
 * - Resolves the address Exam holding `lessonId` (using `cookieExam` only when provided
 *   by SSR page admission; exam-less API routes omit `cookieExam` so they default to Home Course).
 * - Requires the resolved address Exam to offer `lessonId` as its first Lesson (`guestLessonId`).
 */
export async function resolveGuestLessonEligibility(params: {
  readonly lessonId: string | null | undefined;
  readonly requestedExam?: string | null;
  readonly cookieExam?: string | null;
  readonly db?: DbQueryable;
  readonly options?: ExamVisibilityOptions;
}): Promise<GuestLessonEligibilityResult> {
  const trimmedLessonId = typeof params.lessonId === 'string' ? params.lessonId.trim() : '';
  if (!trimmedLessonId) {
    return { eligible: false, reason: 'INVALID_LESSON_ID' };
  }

  const queryable = params.db ?? (await getDbPool());
  const visitorOpenExams = await openExams(null, queryable, params.options);
  if (visitorOpenExams.length === 0) {
    return { eligible: false, reason: 'NO_ACTIVE_RELEASE' };
  }

  const lessonCourses = await openExamsForLesson(
    null,
    trimmedLessonId,
    queryable,
    params.options
  );
  if (lessonCourses.openCourses.length === 0) {
    return { eligible: false, reason: 'NOT_ELIGIBLE' };
  }

  let resolvedExam: ExamContext | null = null;
  if (params.cookieExam !== undefined) {
    resolvedExam =
      resolveSharedLessonExam({
        viewer: null,
        lessonOpenCourses: lessonCourses.openCourses,
        homeExamCode: lessonCourses.homeExamCode,
        queryExam: params.requestedExam ?? null,
        cookieExam: params.cookieExam,
        totalOpenCourseCount: visitorOpenExams.length,
      })?.exam ?? null;
  } else {
    resolvedExam = await requireExam(
      null,
      { lessonId: trimmedLessonId, exam: params.requestedExam ?? null },
      queryable,
      params.options
    );
  }

  if (!resolvedExam) {
    return { eligible: false, reason: 'NOT_ELIGIBLE' };
  }

  const guestLessonId = await resolveGuestLessonIdForExamContext(resolvedExam, queryable);
  if (guestLessonId !== trimmedLessonId) {
    return { eligible: false, reason: 'NOT_ELIGIBLE' };
  }

  const isSharedLesson =
    lessonCourses.openCourses.length > 1 ||
    (lessonCourses.homeExamCode !== null &&
      resolvedExam.examCode !== lessonCourses.homeExamCode);

  return {
    eligible: true,
    lessonId: trimmedLessonId,
    exam: resolvedExam,
    openExams: visitorOpenExams,
    isSharedLesson,
    guestLessonId,
  };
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
    overrideSalt?.trim() ||
    process.env.GUEST_IP_HASH_SALT?.trim() ||
    process.env.TELEMETRY_PSEUDONYM_SALT?.trim() ||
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

function expandIpv6ToGroups(raw: string): number[] | null {
  const withoutZone = raw.split('%')[0].toLowerCase();
  const halves = withoutZone.split('::');
  if (halves.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      if (tok.includes('.')) {
        if (i !== tokens.length - 1) return null;
        const octets = tok.split('.');
        if (octets.length !== 4) return null;
        const nums = octets.map((o) => Number.parseInt(o, 10));
        if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
        out.push((nums[0] << 8) | nums[1], (nums[2] << 8) | nums[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };

  const left = parseSide(halves[0]);
  if (!left) return null;
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const right = parseSide(halves[1]);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * Canonicalizes an IP address for guest rate-limit bucketing:
 * - IPv4 -> canonical dotted-decimal `a.b.c.d`
 * - IPv4-mapped IPv6 (`::ffff:a.b.c.d` or `::ffff:xxxx:yyyy`) -> canonical IPv4 `a.b.c.d`
 * - IPv6 -> `/64` prefix `g0:g1:g2:g3::/64` so rotating interface IDs share one bucket
 * - Non-IP sentinels (e.g. `'missing-ip'`) -> trimmed lowercase string
 */
export function canonicalizeGuestIpKey(ipAddress: string): string {
  const trimmed = ipAddress.trim();
  const version = isIP(trimmed);
  if (version === 4) {
    return trimmed
      .split('.')
      .map((octet) => String(Number.parseInt(octet, 10)))
      .join('.');
  }
  if (version === 6) {
    const groups = expandIpv6ToGroups(trimmed);
    if (groups) {
      const isIpv4Mapped =
        groups[0] === 0 &&
        groups[1] === 0 &&
        groups[2] === 0 &&
        groups[3] === 0 &&
        groups[4] === 0 &&
        groups[5] === 0xffff;
      if (isIpv4Mapped) {
        const a = (groups[6] >> 8) & 0xff;
        const b = groups[6] & 0xff;
        const c = (groups[7] >> 8) & 0xff;
        const d = groups[7] & 0xff;
        return `${a}.${b}.${c}.${d}`;
      }
      return `${groups[0].toString(16)}:${groups[1].toString(16)}:${groups[2].toString(16)}:${groups[3].toString(16)}::/64`;
    }
  }
  return trimmed.toLowerCase();
}

/**
 * Produces an irreversible salted HMAC-SHA-256 hex digest of a visitor's IP address.
 * Raw IP addresses are NEVER stored in Postgres or telemetry.
 */
export function hashGuestIpAddress(ipAddress: string, saltOverride?: string): string {
  const normalized = canonicalizeGuestIpKey(ipAddress);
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
    canOpenHiddenCourses: false,
    chosenExamId: null,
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
    await client.query(TX_BEGIN_WITH_LOCAL_TIMEOUTS_SQL);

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
        canOpenHiddenCourses: false,
        chosenExamId: null,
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
 * Counts how many distinct billable Tutor turns a guest has used across their lifetime
 * (excluding `'released'` attempts that failed before output), matching `spend.ts` `turn_key`
 * semantics identically so UI counts never drift from server quota enforcement.
 */
export async function getGuestTutorUsage(
  guestLearnerId: string,
  options?: { pool?: Pool; limit?: number; now?: Date; inFlightLeaseMs?: number }
): Promise<{ used: number; limit: number }> {
  const pool = options?.pool ?? (await getDbPool());
  const limit = options?.limit ?? GUEST_MAX_TUTOR_MESSAGES;
  const now = options?.now ?? getServerClock().now();
  const leaseMs = options?.inFlightLeaseMs ?? resolveTutorQuotaConfig().inFlightLeaseMs;
  const leaseCutoff = new Date(now.getTime() - leaseMs);
  const res = await pool.query<{ cnt: number }>(
    `WITH learner_resv AS (
       SELECT
         ${spendReservationTurnKeySql('s')} AS turn_key,
         CASE
           WHEN s.status = 'reserved' AND s.created_at <= $2
             THEN COALESCE(t.has_visible_output, FALSE)
           ELSE COALESCE(s.counts_for_guest_limit, TRUE)
         END AS eff_counts_for_guest
       FROM spend_reservations s
       LEFT JOIN turns t ON t.id = s.turn_id
      WHERE s.learner_id = $1
        AND s.status IN ('reserved', 'settled', 'ceiling_retained')
     )
     SELECT COUNT(DISTINCT turn_key) FILTER (WHERE eff_counts_for_guest = TRUE)::int AS cnt
       FROM learner_resv`,
    [guestLearnerId, leaseCutoff]
  );
  return {
    used: Number(res.rows[0]?.cnt ?? 0),
    limit,
  };
}

export type TransferGuestProgressResult =
  | { outcome: 'noop'; stoppedTurnIds: string[] }
  | {
      outcome: 'transferred';
      transferredSessionId: string | null;
      transferredSessionIds?: string[];
      transferredLessonIds?: string[];
      stoppedTurnIds: string[];
    }
  | { outcome: 'kept_existing_account_progress'; stoppedTurnIds: string[] };

async function resolveTransferEligibleLessonIds(pool: Pool): Promise<string[]> {
  const eligible = await listVisitorEligibleGuestLessonIds(pool, {
    cache: createExamVisibilityCache(),
  });
  if (eligible.length > 0) {
    return eligible;
  }
  // Legacy unit-test compatibility: if no Courses (even hidden ones) are active in
  // the DB (e.g. direct table fixtures in lifecycle/lock tests), fall back to `GUEST_LESSON_ID`.
  const allOpenIncludingHidden = await openExams(
    { id: '__guest_transfer_check__', isGuest: false, canOpenHiddenCourses: true },
    pool,
    { cache: createExamVisibilityCache() }
  );
  if (allOpenIncludingHidden.length === 0) {
    return [GUEST_LESSON_ID];
  }
  return [];
}

/**
 * Atomically moves a guest learner's visitor-eligible first-Lesson progress, tutor
 * sessions, chat messages, citations, surfaces (widgets + edits), and submissions to
 * a signed-in account across all currently visitor-live Courses (`openExams(null)`).
 *
 * - Enforces global acyclic lock ordering: `learners (ORDER BY id ASC)` ->
 *   `tutor_sessions (ORDER BY id ASC)` -> `turns` -> `lesson_progress` across both
 *   transfer and keep-existing-account branches so concurrent turn finalization cannot deadlock.
 * - Deduplicates eligible Lesson IDs so a Shared Lesson open in multiple live Courses is
 *   transferred at most once (preserving `worked_by_exam`).
 * - Courses closed since the guest started contribute no new eligible Lesson ID.
 * - If the target account ALREADY has a session or progress for an eligible Lesson ID, keeps
 *   the account's existing data untouched for that Lesson while still transferring any other
 *   nonconflicting eligible Lesson IDs.
 * - Returns `stoppedTurnIds` so callers can best-effort abort in-process streams post-COMMIT
 *   without importing `tutor-turn-engine.ts` into `guest.ts`.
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
    return { outcome: 'noop', stoppedTurnIds: [] };
  }
  if (!UUID_RE.test(guestLearnerId) || !UUID_RE.test(targetLearnerId)) {
    return { outcome: 'noop', stoppedTurnIds: [] };
  }

  const pool = params.pool ?? (await getDbPool());
  const now = params.now ?? getServerClock().now();
  const eligibleLessonIds = await resolveTransferEligibleLessonIds(pool);
  const client = await pool.connect();

  try {
    await client.query(TX_BEGIN_WITH_LOCAL_TIMEOUTS_SQL);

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
      return { outcome: 'noop', stoppedTurnIds: [] };
    }

    // Lock all guest tutor_sessions rows deterministically BEFORE both branches
    // to preserve global `learners -> tutor_sessions -> turns` lock hierarchy with zero AB-BA deadlocks.
    await client.query<{ id: string }>(
      `SELECT id
         FROM tutor_sessions
        WHERE learner_id = $1
        ORDER BY id ASC
        FOR UPDATE`,
      [guestLearnerId]
    );

    // Fence and collect any running guest turns in ALL branches before mutating/deleting.
    const stoppedRes = await client.query<{ id: string }>(
      `UPDATE turns
          SET status = 'stopped',
              generation = generation + 1,
              finish_reason = 'guest_transfer',
              updated_at = $2
        WHERE learner_id = $1
          AND status = 'running'
       RETURNING id`,
      [guestLearnerId, now]
    );
    const stoppedTurnIds = stoppedRes.rows.map((r) => r.id);

    const transferredSessionIds: string[] = [];
    const transferredLessonIds: string[] = [];
    const conflictedLessonIds: string[] = [];

    if (eligibleLessonIds.length > 0) {
      const [
        targetSessionsRes,
        targetProgressRes,
        guestSessionsRes,
        guestProgressRes,
      ] = await Promise.all([
        client.query<{ lesson_id: string }>(
          `SELECT DISTINCT lesson_id
             FROM tutor_sessions
            WHERE learner_id = $1
              AND session_kind = 'lesson'
              AND lesson_id = ANY($2::text[])`,
          [targetLearnerId, eligibleLessonIds]
        ),
        client.query<{ lesson_id: string }>(
          `SELECT lesson_id
             FROM lesson_progress
            WHERE learner_id = $1
              AND lesson_id = ANY($2::text[])`,
          [targetLearnerId, eligibleLessonIds]
        ),
        client.query<{ id: string; lesson_id: string }>(
          `SELECT id, lesson_id
             FROM tutor_sessions
            WHERE learner_id = $1
              AND session_kind = 'lesson'
              AND lesson_id = ANY($2::text[])
            ORDER BY id ASC`,
          [guestLearnerId, eligibleLessonIds]
        ),
        client.query<{ lesson_id: string }>(
          `SELECT lesson_id
             FROM lesson_progress
            WHERE learner_id = $1
              AND lesson_id = ANY($2::text[])`,
          [guestLearnerId, eligibleLessonIds]
        ),
      ]);

      const targetConflictSet = new Set<string>([
        ...targetSessionsRes.rows.map((r) => r.lesson_id),
        ...targetProgressRes.rows.map((r) => r.lesson_id),
      ]);
      const guestSessionByLessonId = new Map<string, string>();
      for (const row of guestSessionsRes.rows) {
        if (!guestSessionByLessonId.has(row.lesson_id)) {
          guestSessionByLessonId.set(row.lesson_id, row.id);
        }
      }
      const guestProgressSet = new Set<string>(
        guestProgressRes.rows.map((r) => r.lesson_id)
      );

      for (const lessonId of eligibleLessonIds) {
        const guestSessionId = guestSessionByLessonId.get(lessonId) ?? null;
        const guestHasProgress = guestProgressSet.has(lessonId);
        const hasGuestData = guestSessionId !== null || guestHasProgress;

        if (targetConflictSet.has(lessonId)) {
          if (hasGuestData || eligibleLessonIds.length === 1) {
            conflictedLessonIds.push(lessonId);
          }
          continue;
        }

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

          transferredSessionIds.push(guestSessionId);
        }

        if (guestHasProgress) {
          await client.query(
            `UPDATE lesson_progress
                SET learner_id = $1,
                    updated_at = $3
              WHERE learner_id = $2
                AND lesson_id = $4`,
            [targetLearnerId, guestLearnerId, now, lessonId]
          );
        }

        if (hasGuestData) {
          transferredLessonIds.push(lessonId);
        }
      }
    }

    // Deleting the guest row cascades any remaining non-transferred / conflicted /
    // closed-course guest state while `spend_reservations` stays preserved
    // (`ON DELETE SET NULL`) for daily/monthly spend caps.
    await client.query(`DELETE FROM learners WHERE id = $1 AND is_guest = TRUE`, [
      guestLearnerId,
    ]);

    await client.query('COMMIT');

    if (transferredLessonIds.length === 0 && conflictedLessonIds.length > 0) {
      return { outcome: 'kept_existing_account_progress', stoppedTurnIds };
    }

    return {
      outcome: 'transferred',
      transferredSessionId: transferredSessionIds[0] ?? null,
      transferredSessionIds,
      transferredLessonIds,
      stoppedTurnIds,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

const PRUNE_GUEST_BATCH_SIZE = 200;
const PRUNE_GUEST_MAX_BATCHES = 10_000;

/**
 * Deletes expired guest learner rows (`is_guest = TRUE AND guest_expires_at <= now`)
 * in bounded batches of 200, cascading their sessions/chat/widgets/progress while NEVER
 * touching signed-in accounts and preserving `spend_reservations` via `ON DELETE SET NULL`.
 * Also cleans up salted IP buckets older than 7 days.
 */
export async function pruneExpiredGuestLearners(
  poolOverride?: Pool,
  now: Date = getServerClock().now()
): Promise<{ deletedGuestCount: number; deletedIpBucketCount: number }> {
  const pool = poolOverride ?? (await getDbPool());
  let deletedGuestCount = 0;

  for (let batch = 0; batch < PRUNE_GUEST_MAX_BATCHES; batch += 1) {
    const guestRes = await pool.query(
      `DELETE FROM learners
        WHERE id IN (
          SELECT id
            FROM learners
           WHERE is_guest = TRUE
             AND guest_expires_at IS NOT NULL
             AND guest_expires_at <= $1
           LIMIT $2
        )`,
      [now, PRUNE_GUEST_BATCH_SIZE]
    );
    const removed = guestRes.rowCount ?? 0;
    deletedGuestCount += removed;
    if (removed < PRUNE_GUEST_BATCH_SIZE) {
      break;
    }
  }

  const ipCutoff = new Date(now.getTime() - GUEST_RETENTION_MS);
  const ipCutoffDay = getUtcDateString(ipCutoff);
  const ipRes = await pool.query(
    `DELETE FROM guest_ip_creations
      WHERE utc_day < $1::date`,
    [ipCutoffDay]
  );

  return {
    deletedGuestCount,
    deletedIpBucketCount: ipRes.rowCount ?? 0,
  };
}
