import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveAuthenticatedLearner, type AuthenticatedLearner } from '@/lib/auth/session';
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
    const learner = await resolveAuthenticatedLearner(request);
    if (!learner) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const url = new URL(request.url);
    const requestedSessionId = url.searchParams.get('sessionId')?.trim() || null;
    const requestedLessonId = url.searchParams.get('lessonId')?.trim() || null;

    // 1. Direct lookup by sessionId: check production tutor_sessions first, then legacy fallback
    if (requestedSessionId) {
      const prodSession = await getTutorSessionForLearner(
        requestedSessionId,
        learner.learnerId
      );
      if (prodSession) {
        const res = await startOrResumeLessonSession({
          learnerId: learner.learnerId,
          sessionId: requestedSessionId,
        });
        if (!res.ok) {
          return NextResponse.json({ error: res.error, code: res.code }, { status: 404 });
        }
        return NextResponse.json(buildProductionSessionStateResponse(res.context, learner));
      }

      if (!isTestAdaptersEnabled()) {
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
    const pool = await getDbPool();
    const activePair = await getActiveReleasePair(pool);
    if (requestedLessonId || activePair) {
      const targetLessonId = requestedLessonId || LESSON_ID;
      const res = await startOrResumeLessonSession({
        learnerId: learner.learnerId,
        lessonId: targetLessonId,
        activeReleasePair: activePair,
      });
      if (!res.ok) {
        const status = res.code === 'NO_ACTIVE_RELEASE' ? 503 : 404;
        return NextResponse.json({ error: res.error, code: res.code }, { status });
      }
      return NextResponse.json(buildProductionSessionStateResponse(res.context, learner));
    }

    // 3. Fallback when no content release is published yet & no lessonId specified
    //    (test/dev prototype adapters only; never exposed in production/preview)
    if (!isTestAdaptersEnabled()) {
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
