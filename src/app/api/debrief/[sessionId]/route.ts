import { NextResponse } from 'next/server';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import { getActiveAssessmentAttempt } from '@/lib/db/learner-lock';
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
    const [outcome, activeAssessmentLock] = await Promise.all([
      loadDebriefSessionById({
        learnerId: learner.learnerId,
        sessionId: cleanSessionId,
        focusItemPosition,
      }),
      getActiveAssessmentAttempt(learner.learnerId),
    ]);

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
