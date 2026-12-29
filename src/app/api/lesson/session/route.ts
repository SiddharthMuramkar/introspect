import { NextResponse } from 'next/server';
import {
  createGuestLearnerWithIpLimit,
  getGuestTutorUsage,
  isGuestAllowedLessonId,
  resolveGuestLearner,
} from '@/lib/auth/guest';
import { hasBearerAuth, verifySameOrigin } from '@/lib/auth/security';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import { resolveTutorQuotaConfig } from '@/lib/limits/quotas';
import { getActiveReleasePair } from '@/lib/content/projections';
import { getDbPool } from '@/lib/db/pool';
import { getTutorSessionForLearner } from '@/lib/db/tutor-sessions';
import {
  buildProductionSessionStateResponse,
  startOrResumeLessonSession,
} from '@/lib/lesson/session-service';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { getLearnerTutorUsage } from '@/lib/limits/spend';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

function hasAnyBearerAuthHeader(request: Request): boolean {
  if (hasBearerAuth(request)) return true;
  const rawAuth = request.headers.get('authorization')?.trim();
  return Boolean(rawAuth && /^Bearer(?:\s|$)/i.test(rawAuth));
}

async function handleLessonSession(
  request: Request,
  options: { allowGuestMint: boolean; methodLabel: 'GET' | 'POST' }
) {
  try {
    const url = new URL(request.url);
    let requestedSessionId = url.searchParams.get('sessionId')?.trim() || null;
    let requestedLessonId = url.searchParams.get('lessonId')?.trim() || null;
    const requestedBeatId = url.searchParams.get('beatId')?.trim() || null;
    const rawFrom = url.searchParams.get('from')?.trim();
    const fromQuestions = rawFrom === 'questions';
    const fromLookup = rawFrom === 'lookup';
    const rawBeatIndex = url.searchParams.get('beatIndex')?.trim() || null;
    const parsedBeatIndex =
      rawBeatIndex !== null && /^\d+$/.test(rawBeatIndex) ? Number(rawBeatIndex) : null;
    const requestedBeatIndex =
      parsedBeatIndex !== null && Number.isInteger(parsedBeatIndex) && parsedBeatIndex <= 50
        ? parsedBeatIndex
        : null;

    if (options.methodLabel === 'POST' && !requestedSessionId && !requestedLessonId) {
      try {
        const text = await request.text();
        if (text.trim().length > 0) {
          const parsed = JSON.parse(text) as { sessionId?: unknown; lessonId?: unknown };
          if (typeof parsed?.sessionId === 'string' && parsed.sessionId.trim()) {
            requestedSessionId = parsed.sessionId.trim();
          }
          if (typeof parsed?.lessonId === 'string' && parsed.lessonId.trim()) {
            requestedLessonId = parsed.lessonId.trim();
          }
        }
      } catch {
        // Ignore malformed optional body when query params are used
      }
    }

    let learner = await resolveAuthenticatedLearner(request);
    let newlyMintedGuestCookie: string | null = null;
    const pool = await getDbPool();

    if (!learner) {
      if (hasAnyBearerAuthHeader(request)) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }

      if (requestedSessionId) {
        learner = await resolveGuestLearner(request, pool);
        if (!learner) {
          return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
      } else if (isGuestAllowedLessonId(requestedLessonId)) {
        learner = await resolveGuestLearner(request, pool);
        if (!learner) {
          if (!options.allowGuestMint) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
          }
          const created = await createGuestLearnerWithIpLimit({ request, pool });
          if (!created.ok) {
            return NextResponse.json(
              {
                error:
                  'Too many guest sessions were started from this network today. Create a free account or sign in to continue.',
                code: 'GUEST_IP_LIMIT_REACHED',
                retryAfterSeconds: created.retryAfterSeconds,
              },
              {
                status: 429,
                headers: {
                  'Retry-After': String(created.retryAfterSeconds),
                  'Cache-Control': 'no-store',
                },
              }
            );
          }
          learner = created.learner;
          newlyMintedGuestCookie = created.setCookieHeader;
        }
      } else {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
      }
    }

    const withGuestCookie = (res: NextResponse) => {
      if (newlyMintedGuestCookie) {
        res.headers.append('Set-Cookie', newlyMintedGuestCookie);
        res.headers.set('Cache-Control', 'no-store');
      }
      return res;
    };

    const { learnerId, isGuest } = learner;
    const loadUsage = async () =>
      isGuest
        ? {
            guest: await getGuestTutorUsage(learnerId, {
              pool,
              limit: resolveTutorQuotaConfig().guestMaxMessages,
            }),
          }
        : { tutor: await getLearnerTutorUsage(learnerId, { pool }) };

    // 1. Direct lookup by sessionId
    if (requestedSessionId) {
      const prodSession = await getTutorSessionForLearner(
        requestedSessionId,
        learner.learnerId
      );
      if (!prodSession) {
        return NextResponse.json({ error: 'Session not found' }, { status: 404 });
      }
      if (
        learner.isGuest &&
        (prodSession.sessionKind !== 'lesson' || !isGuestAllowedLessonId(prodSession.lessonId))
      ) {
        return NextResponse.json({ error: 'Session not found' }, { status: 404 });
      }
      const [res, usage] = await Promise.all([
        startOrResumeLessonSession({
          learnerId: learner.learnerId,
          sessionId: requestedSessionId,
          ensureBeatId: requestedBeatId,
          ensureBeatIndex: requestedBeatIndex,
          fromQuestions,
          fromLookup,
        }),
        loadUsage(),
      ]);
      if (!res.ok) {
        return NextResponse.json({ error: res.error, code: res.code }, { status: 404 });
      }
      return withGuestCookie(
        NextResponse.json(buildProductionSessionStateResponse(res.context, learner, usage))
      );
    }

    // 2. Require an explicit lessonId when sessionId is omitted (no legacy prototype fallback)
    if (!requestedLessonId) {
      return NextResponse.json(
        { error: 'lessonId or sessionId query parameter is required', code: 'MISSING_LESSON_ID' },
        { status: 400 }
      );
    }

    // 3. Active published release -> production Lesson session flow
    const activePair = await getActiveReleasePair(pool);
    if (!activePair) {
      return withGuestCookie(
        NextResponse.json(
          { error: 'No active published content release.', code: 'NO_ACTIVE_RELEASE' },
          { status: 503 }
        )
      );
    }

    const targetLessonId = requestedLessonId;
    if (learner.isGuest && !isGuestAllowedLessonId(targetLessonId)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const [res, usage] = await Promise.all([
      startOrResumeLessonSession({
        learnerId: learner.learnerId,
        lessonId: targetLessonId,
        activeReleasePair: activePair,
        ensureBeatId: requestedBeatId,
        ensureBeatIndex: requestedBeatIndex,
        fromQuestions,
        fromLookup,
      }),
      loadUsage(),
    ]);
    if (!res.ok) {
      const status = res.code === 'NO_ACTIVE_RELEASE' ? 503 : 404;
      return withGuestCookie(
        NextResponse.json({ error: res.error, code: res.code }, { status })
      );
    }
    return withGuestCookie(
      NextResponse.json(buildProductionSessionStateResponse(res.context, learner, usage))
    );
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: options.allowGuestMint ? 'mutation' : 'read' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      `[api/lesson/session] ${options.methodLabel} error:`,
      normalizeRedactedErrorClass(err)
    );
    return NextResponse.json(
      { error: 'Failed to load lesson session' },
      { status: 500 }
    );
  }
}

/**
 * Strictly read-only for unauthenticated callers: requires either a signed-in session
 * or an already-minted verified guest cookie (`401` otherwise). Never mints guest rows on GET.
 */
export async function GET(request: Request) {
  return handleLessonSession(request, { allowGuestMint: false, methodLabel: 'GET' });
}

/**
 * Same-origin protected Lesson session bootstrap (`POST /api/lesson/session`):
 * mints a new guest learner + HttpOnly cookie for `topic-1-1-lesson-1` (when unauthenticated
 * and no guest cookie exists) or resumes an existing guest/signed-in session.
 */
export async function POST(request: Request) {
  const originCheck = verifySameOrigin(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: originCheck.reason },
      { status: 403 }
    );
  }
  return handleLessonSession(request, { allowGuestMint: true, methodLabel: 'POST' });
}
