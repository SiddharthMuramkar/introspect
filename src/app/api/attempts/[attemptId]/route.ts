import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { examOfAttempt, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { assertNoSecretFields } from '@/lib/content/projections';
import { assessmentNeonOutage, recoverAssessmentOutage } from '@/lib/assessments/outage-receipt';
import { getAttemptForLearner } from '@/lib/assessments/service';
import { getDbPool } from '@/lib/db/pool';
import { isNeonOutageError } from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ attemptId: string }> }
) {
  const { attemptId } = await context.params;

  let workosUserId: string | undefined;
  let operation: 'ownership_check' | 'read' = 'ownership_check';
  try {
    const learner = await requireLearner(request, (subject) => {
      workosUserId = subject;
    });
    if (!learner) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    if (!attemptId || attemptId.length > 120) {
      return NextResponse.json({ error: 'Invalid attemptId' }, { status: 400 });
    }

    operation = 'read';
    return await withExamVisibilityCache(async () => {
      const recovered = await recoverAssessmentOutage(request, attemptId, learner);
      const pool = await getDbPool();
      const attemptResolution = await examOfAttempt(learner, attemptId, pool, { request });
      if (!attemptResolution) {
        return recovered(NextResponse.json({ error: 'Attempt not found' }, { status: 404 }));
      }
      const attempt = await getAttemptForLearner(learner.learnerId, attemptId, {
        isCourseOpen: attemptResolution.isCourseOpen,
      });
      if (!attempt) {
        return recovered(NextResponse.json({ error: 'Attempt not found' }, { status: 404 }));
      }
      assertNoSecretFields(attempt, 'GET /api/attempts/[attemptId]');
      return recovered(NextResponse.json(attempt, { status: 200 }));
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return assessmentNeonOutage(request, attemptId, workosUserId, operation, 'read');
    }
    console.error('[api/attempts/[attemptId]] GET error:', normalizeRedactedErrorClass(err));
    return NextResponse.json(
      { error: 'Failed to load attempt' },
      { status: 500 }
    );
  }
}
