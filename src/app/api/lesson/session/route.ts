import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveAuthenticatedLearner, type AuthenticatedLearner } from '@/lib/auth/session';
import {
  LESSON_ID,
  LESSON_TITLE,
  type SessionStateResponse,
} from '@/lib/contracts';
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
import { CORE_LESSON_SOURCE_REFS } from '@/lib/lesson/lesson-1-3-blueprint';
import { fetchLessonSources } from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

const PostSessionSchema = z
  .object({
    action: z.enum(['reset']),
    sessionId: z.string().min(1).max(120).optional(),
  })
  .strict();

async function ensureSessionPreloaded(session: SessionRow): Promise<number | undefined> {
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

async function buildSessionStateResponse(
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
  const learner = await resolveAuthenticatedLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const url = new URL(request.url);
    const requestedSessionId = url.searchParams.get('sessionId');

    let session: SessionRow | null = null;
    if (requestedSessionId) {
      session = await getSessionForUser(requestedSessionId, learner.learnerId);
      if (!session) {
        return NextResponse.json({ error: 'Session not found' }, { status: 404 });
      }
    } else {
      const resolved = await getOrCreateActiveSession(learner.learnerId, LESSON_ID);
      session = resolved.session;
    }

    const preloadPineconeMs = await ensureSessionPreloaded(session);
    const payload = await buildSessionStateResponse(session.id, learner, preloadPineconeMs);
    if (!payload) {
      return NextResponse.json({ error: 'Failed to load session' }, { status: 500 });
    }

    return NextResponse.json(payload);
  } catch (err) {
    console.error('[api/lesson/session] GET error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  const learner = await resolveAuthenticatedLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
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

  try {
    const fresh = await createFreshSession(learner.learnerId, LESSON_ID);
    const preloadPineconeMs = await ensureSessionPreloaded(fresh);
    const payload = await buildSessionStateResponse(fresh.id, learner, preloadPineconeMs);
    if (!payload) {
      return NextResponse.json({ error: 'Failed to initialize fresh session' }, { status: 500 });
    }
    return NextResponse.json(payload);
  } catch (err) {
    console.error('[api/lesson/session] POST error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal server error' },
      { status: 500 }
    );
  }
}

export async function DELETE(request: Request) {
  const learner = await resolveAuthenticatedLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const fresh = await createFreshSession(learner.learnerId, LESSON_ID);
    const preloadPineconeMs = await ensureSessionPreloaded(fresh);
    const payload = await buildSessionStateResponse(fresh.id, learner, preloadPineconeMs);
    if (!payload) {
      return NextResponse.json({ error: 'Failed to initialize fresh session' }, { status: 500 });
    }
    return NextResponse.json(payload);
  } catch (err) {
    console.error('[api/lesson/session] DELETE error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Internal server error' },
      { status: 500 }
    );
  }
}
