import { NextResponse } from 'next/server';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { requireLearner } from '@/lib/auth/session';
import { examOfAttempt, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { assertNoSecretFields } from '@/lib/content/projections';
import { submitAttempt } from '@/lib/assessments/service';
import { assessmentNeonOutage, recoverAssessmentOutage } from '@/lib/assessments/outage-receipt';
import { getDbPool } from '@/lib/db/pool';
import { isNeonOutageError } from '@/lib/limits/degradation';
import { readCalendarContextFromRequest } from '@/lib/recall/calendar';
import { recordInterruptedMockIncident } from '@/lib/telemetry/incidents';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { params: Promise<{ attemptId: string }> }
) {
  const originCheck = verifyCookieCsrf(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: originCheck.reason },
      { status: 403 }
    );
  }

  const { attemptId } = await context.params;
  let workosUserId: string | undefined;
  let learner: Awaited<ReturnType<typeof requireLearner>>;
  try {
    learner = await requireLearner(request, (subject) => {
      workosUserId = subject;
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return assessmentNeonOutage(request, attemptId, workosUserId, 'ownership_check', 'submit');
    }
    throw err;
  }
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!attemptId || attemptId.length > 120) {
    return NextResponse.json({ error: 'Invalid attemptId' }, { status: 400 });
  }

  try {
    return await withExamVisibilityCache(async () => {
      const recovered = await recoverAssessmentOutage(request, attemptId, learner);
      const pool = await getDbPool();
      const attemptResolution = await examOfAttempt(learner, attemptId, pool, { request });
      if (!attemptResolution) {
        return recovered(
          NextResponse.json(
            { error: 'attempt_not_found', message: 'Attempt not found.' },
            { status: 404 }
          )
        );
      }

      const result = await submitAttempt({
        learnerId: learner.learnerId,
        attemptId,
        calendarCtx: readCalendarContextFromRequest(request),
      });

      if (!result.ok) {
        return recovered(NextResponse.json(
          { error: result.error, message: result.message },
          { status: result.status }
        ));
      }

      assertNoSecretFields(result, 'POST /api/attempts/[attemptId]/submit');
      return recovered(NextResponse.json(result, { status: 200 }));
    });
  } catch (err) {
    const errorTag = normalizeRedactedErrorClass(err);
    console.error(`[api/attempts/[attemptId]/submit] POST error (${errorTag})`);

    if (isNeonOutageError(err)) {
      return assessmentNeonOutage(request, attemptId, learner.workosUserId, 'mutation', 'submit');
    }

    // Best-effort audit for platform interruptions while the database is reachable.
    await recordInterruptedMockIncident({
      attemptId,
      learnerId: learner.learnerId,
      incidentKind: 'mock_exam_platform_interruption',
      notes: `submit_error:${errorTag}`,
    }).catch(() => {});

    return NextResponse.json(
      { error: 'Unable to complete assessment submission.' },
      { status: 500 }
    );
  }
}
