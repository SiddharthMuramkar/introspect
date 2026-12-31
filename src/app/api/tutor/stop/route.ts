import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveGuestLessonEligibility } from '@/lib/auth/guest';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveLearnerOrGuest } from '@/lib/auth/session';
import {
  examOfAttempt,
  requireExam,
  withExamVisibilityCache,
} from '@/lib/content/exam-visibility';
import {
  abortActiveTurnInProcess,
  getActiveTurnVisibleSnapshot,
  waitForActiveTurnSettlement,
} from '@/lib/ai/tutor-turn-engine';
import { getDbPool } from '@/lib/db/pool';
import {
  getTutorSessionForLearner,
  stopRunningTutorTurn,
} from '@/lib/db/tutor-sessions';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

const SAFE_CLIENT_ID_RE = /^[A-Za-z0-9._:-]{1,120}$/;

const StopTurnSchema = z
  .object({
    sessionId: z.string().trim().regex(SAFE_CLIENT_ID_RE),
    turnId: z.string().trim().regex(SAFE_CLIENT_ID_RE).optional(),
    logicalTurnId: z.string().trim().regex(SAFE_CLIENT_ID_RE).optional(),
    exam: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

/**
 * Atomically marks the active running turn `stopped` and bumps its generation
 * counter under the learner row lock so any in-flight/stalled worker is fenced
 * and cannot commit late messages or progress (ADR-0005).
 */
export async function POST(request: Request) {
  const csrfCheck = verifyCookieCsrf(request);
  if (!csrfCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: csrfCheck.reason },
      { status: 403 }
    );
  }

  let learner: Awaited<ReturnType<typeof resolveLearnerOrGuest>>;
  try {
    learner = await resolveLearnerOrGuest(request);
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  }
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = StopTurnSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid stop request payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { sessionId, turnId, logicalTurnId } = parsed.data;
  const requestedExam =
    parsed.data.exam ?? (new URL(request.url).searchParams.get('exam')?.trim() || undefined);
  try {
    return await withExamVisibilityCache(async () => {
      const session = await getTutorSessionForLearner(sessionId, learner.learnerId);
      if (
        !session ||
        (learner.isGuest && (session.sessionKind !== 'lesson' || !session.lessonId))
      ) {
        return NextResponse.json({ error: 'Session not found' }, { status: 404 });
      }

      const pool = await getDbPool();
      if (session.sessionKind === 'debrief') {
        if (!session.attemptId) {
          return NextResponse.json({ error: 'Session not found' }, { status: 404 });
        }
        const attemptResolution = await examOfAttempt(
          learner,
          session.attemptId,
          pool,
          { request }
        );
        if (!attemptResolution) {
          return NextResponse.json({ error: 'Session not found' }, { status: 404 });
        }
      } else if (session.sessionKind === 'lesson') {
        if (!session.lessonId) {
          return NextResponse.json({ error: 'Session not found' }, { status: 404 });
        }
        if (learner.isGuest) {
          const eligibility = await resolveGuestLessonEligibility({
            lessonId: session.lessonId,
            requestedExam,
            db: pool,
            options: { request },
          });
          if (!eligibility.eligible) {
            return NextResponse.json({ error: 'Session not found' }, { status: 404 });
          }
        } else {
          const examCtx = await requireExam(
            learner,
            { lessonId: session.lessonId, exam: requestedExam },
            pool,
            { request }
          );
          if (!examCtx) {
            return NextResponse.json({ error: 'Session not found' }, { status: 404 });
          }
        }
      } else if (session.sessionKind === 'recall') {
        const relRes = await pool.query<{ exam_id: string }>(
          `SELECT exam_id FROM content_releases WHERE id = $1 LIMIT 1`,
          [session.pinnedContentReleaseId]
        );
        const recallExamId = relRes.rows[0]?.exam_id ?? null;
        const examCtx = recallExamId
          ? await requireExam(learner, { exam: recallExamId }, pool, { request })
          : null;
        if (!examCtx) {
          return NextResponse.json({ error: 'Session not found' }, { status: 404 });
        }
        if (requestedExam !== undefined) {
          const bodyExam = await requireExam(
            learner,
            { exam: requestedExam },
            pool,
            { request }
          );
          if (!bodyExam || bodyExam.examCode !== examCtx.examCode) {
            return NextResponse.json({ error: 'Session not found' }, { status: 404 });
          }
        }
      } else {
        return NextResponse.json({ error: 'Session not found' }, { status: 404 });
      }

      const snapshot = getActiveTurnVisibleSnapshot(turnId ?? null, session.id);

      const stopped = await stopRunningTutorTurn({
        sessionId: session.id,
        learnerId: learner.learnerId,
        turnId,
        logicalTurnId,
        visibleAssistantText: snapshot?.visibleAssistantText ?? null,
        userMessageJson: snapshot?.userMessageJson ?? null,
      });

      if (stopped) {
        abortActiveTurnInProcess(stopped.id);
        await waitForActiveTurnSettlement(stopped.id, 1_500);
        return NextResponse.json({
          ok: true,
          stopped: true,
          turnId: stopped.id,
          logicalTurnId: stopped.logicalTurnId,
          generation: stopped.generation,
          status: stopped.status,
          hasVisibleOutput: Boolean(stopped.hasVisibleOutput),
          partialAssistantText: stopped.partialAssistantText ?? null,
        });
      }

      return NextResponse.json({
        ok: true,
        stopped: false,
      });
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error('[api/tutor/stop] POST error:', normalizeRedactedErrorClass(err));
    return NextResponse.json(
      { error: 'Failed to stop turn' },
      { status: 500 }
    );
  }
}
