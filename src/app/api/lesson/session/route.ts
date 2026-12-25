import { NextResponse } from 'next/server';
import {
  createGuestLearnerWithIpLimit,
  getGuestTutorUsage,
  isGuestAllowedLessonId,
  resolveGuestLearner,
} from '@/lib/auth/guest';
import { hasBearerAuth } from '@/lib/auth/security';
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
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const requestedSessionId = url.searchParams.get('sessionId')?.trim() || null;
    const requestedLessonId = url.searchParams.get('lessonId')?.trim() || null;

    let learner = await resolveAuthenticatedLearner(request);
    let newlyMintedGuestCookie: string | null = null;
    const pool = await getDbPool();

    if (!learner) {
      if (hasBearerAuth(request)) {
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
          const secFetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase();
          if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
            return NextResponse.json(
              { error: 'Cross-origin request forbidden' },
              { status: 403 }
            );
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

    const loadGuestUsage = async () =>
      learner?.isGuest
        ? getGuestTutorUsage(learner.learnerId, {
            pool,
            limit: resolveTutorQuotaConfig().guestMaxMessages,
          })
        : undefined;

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
      const [res, guestUsage] = await Promise.all([
        startOrResumeLessonSession({
          learnerId: learner.learnerId,
          sessionId: requestedSessionId,
        }),
        loadGuestUsage(),
      ]);
      if (!res.ok) {
        return NextResponse.json({ error: res.error, code: res.code }, { status: 404 });
      }
      return withGuestCookie(
        NextResponse.json(buildProductionSessionStateResponse(res.context, learner, guestUsage))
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
    const [res, guestUsage] = await Promise.all([
      startOrResumeLessonSession({
        learnerId: learner.learnerId,
        lessonId: targetLessonId,
        activeReleasePair: activePair,
      }),
      loadGuestUsage(),
    ]);
    if (!res.ok) {
      const status = res.code === 'NO_ACTIVE_RELEASE' ? 503 : 404;
      return withGuestCookie(
        NextResponse.json({ error: res.error, code: res.code }, { status })
      );
    }
    return withGuestCookie(
      NextResponse.json(buildProductionSessionStateResponse(res.context, learner, guestUsage))
    );
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'read' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error('[api/lesson/session] GET error:', normalizeRedactedErrorClass(err));
    return NextResponse.json(
      { error: 'Failed to load lesson session' },
      { status: 500 }
    );
  }
}
