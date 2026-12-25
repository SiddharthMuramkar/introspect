import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  createGuestLearnerWithIpLimit,
  getGuestTutorUsage,
  isGuestAllowedLessonId,
  resolveGuestLearner,
} from '@/lib/auth/guest';
import { hasBearerAuth, verifyCookieCsrf } from '@/lib/auth/security';
import { resolveAuthenticatedLearner, type AuthenticatedLearner } from '@/lib/auth/session';
import { resolveTutorQuotaConfig } from '@/lib/limits/quotas';
import {
  LESSON_ID,
  LESSON_TITLE,
  type SessionStateResponse,
} from '@/lib/contracts';
import { getActiveReleasePair } from '@/lib/content/projections';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import {
  createFreshSession,
  getOrCreateActiveSession,
  getSessionForUser,
  loadSessionBundle,
  logTelemetry,
  markSessionPreloaded,
  upsertCitations,
  type SessionRow,
} from '@/lib/db/store';
import { getTutorSessionForLearner } from '@/lib/db/tutor-sessions';
import { CORE_LESSON_SOURCE_REFS } from '@/lib/lesson/lesson-1-3-blueprint';
import {
  buildProductionSessionStateResponse,
  startOrResumeLessonSession,
} from '@/lib/lesson/session-service';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';
import { fetchLessonSources, isTestAdaptersEnabled } from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

const PostSessionSchema = z
  .object({
    action: z.enum(['reset']),
    sessionId: z.string().min(1).max(120).optional(),
  })
  .strict();

async function ensureLegacySessionPreloaded(session: SessionRow): Promise<number | undefined> {
  if (session.preloadedAt) return undefined;

  const region = process.env.VERCEL_REGION || 'local';
  const preloadRes = await fetchLessonSources(CORE_LESSON_SOURCE_REFS, {
    maxChunks: 16,
  });

  const { allCitations } = await upsertCitations(
    session.id,
    preloadRes.chunks,
    'preload'
  );
  await markSessionPreloaded(session.id);

  await logTelemetry(session.id, {
    eventType: 'preload',
    pineconeMs: preloadRes.pineconeMs,
    totalMs: preloadRes.pineconeMs,
    region,
    meta: {
      chunkCount: preloadRes.chunks.length,
      citationCount: allCitations.length,
      resolvedNamespace: preloadRes.resolvedNamespace,
    },
  });

  return preloadRes.pineconeMs;
}

async function buildLegacySessionStateResponse(
  sessionId: string,
  learner: AuthenticatedLearner,
  preloadPineconeMs?: number
): Promise<SessionStateResponse | null> {
  const bundle = await loadSessionBundle(sessionId, learner.learnerId);
  if (!bundle) return null;

  return {
    sessionId: bundle.session.id,
    lessonId: bundle.session.lessonId,
    lessonTitle: LESSON_TITLE,
    learnerId: learner.learnerId,
    workosUserId: learner.workosUserId,
    userEmail: learner.email,
    phase: bundle.session.phase,
    activeTurnId: bundle.session.activeTurnId,
    messages: bundle.messages,
    surfaces: bundle.surfaces,
    citations: bundle.citations,
    telemetry: bundle.telemetry,
    ...(preloadPineconeMs !== undefined ? { preloadPineconeMs } : {}),
    region: process.env.VERCEL_REGION || 'local',
  };
}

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

    // 1. Direct lookup by sessionId: check production tutor_sessions first, then legacy fallback
    if (requestedSessionId) {
      const prodSession = await getTutorSessionForLearner(
        requestedSessionId,
        learner.learnerId
      );
      if (prodSession) {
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

      if (learner.isGuest || !isTestAdaptersEnabled()) {
        return NextResponse.json({ error: 'Session not found' }, { status: 404 });
      }

      const legacySession = await getSessionForUser(requestedSessionId, learner.learnerId);
      if (!legacySession) {
        return NextResponse.json({ error: 'Session not found' }, { status: 404 });
      }
      const preloadPineconeMs = await ensureLegacySessionPreloaded(legacySession);
      const payload = await buildLegacySessionStateResponse(
        legacySession.id,
        learner,
        preloadPineconeMs
      );
      if (!payload) {
        return NextResponse.json({ error: 'Failed to load session' }, { status: 500 });
      }
      return NextResponse.json(payload);
    }

    // 2. Explicit lessonId OR active published release -> production pinned tutor_sessions flow
    const activePair = await getActiveReleasePair(pool);
    if (requestedLessonId || activePair) {
      const targetLessonId = requestedLessonId || LESSON_ID;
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
    }

    // 3. Fallback when no content release is published yet & no lessonId specified
    //    (test/dev prototype adapters only; never exposed in production/preview or for guests)
    if (learner.isGuest || !isTestAdaptersEnabled()) {
      return NextResponse.json(
        { error: 'No active published content release.', code: 'NO_ACTIVE_RELEASE' },
        { status: 503 }
      );
    }

    const resolved = await getOrCreateActiveSession(learner.learnerId, LESSON_ID);
    const preloadPineconeMs = await ensureLegacySessionPreloaded(resolved.session);
    const payload = await buildLegacySessionStateResponse(
      resolved.session.id,
      learner,
      preloadPineconeMs
    );
    if (!payload) {
      return NextResponse.json({ error: 'Failed to load session' }, { status: 500 });
    }

    return NextResponse.json(payload);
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

export async function POST(request: Request) {
  if (!isTestAdaptersEnabled()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const csrfCheck = verifyCookieCsrf(request);
  if (!csrfCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: csrfCheck.reason },
      { status: 403 }
    );
  }

  try {
    const learner = await resolveAuthenticatedLearner(request);
    if (!learner) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const lockCheck = await assertNoActiveAssessmentLock(learner.learnerId);
    if (!lockCheck.ok) {
      return NextResponse.json(lockCheck.payload, { status: 403 });
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }

    const parsed = PostSessionSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid request body', details: parsed.error.flatten() },
        { status: 400 }
      );
    }

    const fresh = await createFreshSession(learner.learnerId, LESSON_ID);
    const preloadPineconeMs = await ensureLegacySessionPreloaded(fresh);
    const payload = await buildLegacySessionStateResponse(fresh.id, learner, preloadPineconeMs);
    if (!payload) {
      return NextResponse.json({ error: 'Failed to initialize fresh session' }, { status: 500 });
    }
    return NextResponse.json(payload);
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error('[api/lesson/session] POST error:', normalizeRedactedErrorClass(err));
    return NextResponse.json(
      { error: 'Failed to initialize fresh session' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  if (!isTestAdaptersEnabled()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }

  const csrfCheck = verifyCookieCsrf(request);
  if (!csrfCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: csrfCheck.reason },
      { status: 403 }
    );
  }

  try {
    const learner = await resolveAuthenticatedLearner(request);
    if (!learner) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const lockCheck = await assertNoActiveAssessmentLock(learner.learnerId);
    if (!lockCheck.ok) {
      return NextResponse.json(lockCheck.payload, { status: 403 });
    }

    const fresh = await createFreshSession(learner.learnerId, LESSON_ID);
    const preloadPineconeMs = await ensureLegacySessionPreloaded(fresh);
    const payload = await buildLegacySessionStateResponse(fresh.id, learner, preloadPineconeMs);
    if (!payload) {
      return NextResponse.json({ error: 'Failed to initialize fresh session' }, { status: 500 });
    }
    return NextResponse.json(payload);
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error('[api/lesson/session] DELETE error:', normalizeRedactedErrorClass(err));
    return NextResponse.json(
      { error: 'Failed to initialize fresh session' },
      { status: 500 }
    );
  }
}
