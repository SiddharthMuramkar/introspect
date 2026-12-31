import { NextResponse } from 'next/server';
import { resolveAttemptResultsVisibilityOptions } from '@/lib/assessments/grading';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import {
  activeReleaseForExam,
  withExamVisibilityCache,
} from '@/lib/content/exam-visibility';
import { getReleasePairMetadata } from '@/lib/content/projections';
import { getActiveAssessmentAttempt } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import { getTutorSessionForLearner } from '@/lib/db/tutor-sessions';
import {
  buildDebriefSessionApiResponse,
  loadDebriefSessionById,
} from '@/lib/debrief';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

/**
 * Loads an owned resumable Debrief session (`GET /api/debrief/[sessionId]`):
 * - Enforces learner ownership (401 unauth, 404 unknown/other-learner session).
 * - Remains readable even while an unassisted assessment is active in another tab,
 *   returning `activeAssessmentLock` so the UI renders `AssessmentLockBanner` non-destructively.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ sessionId: string }> }
) {
  let learner: Awaited<ReturnType<typeof resolveAuthenticatedLearner>>;
  try {
    learner = await resolveAuthenticatedLearner(request);
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      '[api/debrief/[sessionId]] auth error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Unable to load debrief session.' },
      { status: 500 }
    );
  }
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { sessionId } = await context.params;
  const cleanSessionId = sessionId?.trim() ?? '';
  if (!cleanSessionId || cleanSessionId.length > 120) {
    return NextResponse.json({ error: 'Invalid sessionId' }, { status: 400 });
  }

  const url = new URL(request.url);
  const rawFocus = url.searchParams.get('focusItem');
  let focusItemPosition: number | null = null;
  if (rawFocus !== null && rawFocus.trim() !== '') {
    const parsedFocus = Number(rawFocus);
    if (Number.isInteger(parsedFocus) && parsedFocus >= 0) {
      focusItemPosition = parsedFocus;
    }
  }

  try {
    return await withExamVisibilityCache(async () => {
      const pool = await getDbPool();
      const [session, activeAssessmentLock] = await Promise.all([
        getTutorSessionForLearner(cleanSessionId, learner.learnerId),
        getActiveAssessmentAttempt(learner.learnerId),
      ]);
      if (!session || session.sessionKind !== 'debrief' || !session.attemptId) {
        return NextResponse.json(
          { error: 'session_not_found', message: 'Debrief session not found.' },
          { status: 404 }
        );
      }

      const vis = await resolveAttemptResultsVisibilityOptions(
        pool,
        learner,
        session.attemptId,
        { request }
      );
      if (!vis) {
        return NextResponse.json(
          { error: 'attempt_not_found', message: 'Attempt not found.' },
          { status: 404 }
        );
      }

      const sameExamActive = await activeReleaseForExam(
        vis.resolution.exam.examCode,
        pool,
        { request }
      );
      const activePair = sameExamActive
        ? await getReleasePairMetadata(pool, sameExamActive.releaseId, sameExamActive.namespace)
        : await getReleasePairMetadata(
            pool,
            vis.resolution.exam.releaseId,
            vis.resolution.exam.namespace
          );

      const outcome = await loadDebriefSessionById({
        learnerId: learner.learnerId,
        sessionId: cleanSessionId,
        focusItemPosition,
        existingSession: session,
        examCode: vis.resolution.exam.examCode,
        activeReleasePair: activePair,
        isCourseOpen: vis.isCourseOpen,
        openLessonIds: vis.openLessonIds,
      });

      if (!outcome.ok) {
        return NextResponse.json(
          { error: outcome.error, message: outcome.message },
          { status: outcome.status }
        );
      }

      return NextResponse.json(
        buildDebriefSessionApiResponse(outcome.context, activeAssessmentLock),
        { status: 200 }
      );
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'read' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      '[api/debrief/[sessionId]] GET error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Unable to load debrief session.' },
      { status: 500 }
    );
  }
}
