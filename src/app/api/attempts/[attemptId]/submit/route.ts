import { NextResponse } from 'next/server';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { requireLearner } from '@/lib/auth/session';
import { assertNoSecretFields } from '@/lib/content/projections';
import { submitAttempt } from '@/lib/assessments/service';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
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

  let learner: Awaited<ReturnType<typeof requireLearner>>;
  try {
    learner = await requireLearner(request);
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

  const { attemptId } = await context.params;
  if (!attemptId || attemptId.length > 120) {
    return NextResponse.json({ error: 'Invalid attemptId' }, { status: 400 });
  }

  try {
    const result = await submitAttempt({
      learnerId: learner.learnerId,
      attemptId,
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, message: result.message },
        { status: result.status }
      );
    }

    assertNoSecretFields(result, 'POST /api/attempts/[attemptId]/submit');
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    const errorTag = normalizeRedactedErrorClass(err);
    console.error(`[api/attempts/[attemptId]/submit] POST error (${errorTag})`);

    // Best-effort audit trail for interrupted Mock Exam submissions (never pauses or extends expires_at)
    await recordInterruptedMockIncident({
      attemptId,
      learnerId: learner.learnerId,
      incidentKind: isNeonOutageError(err)
        ? 'mock_exam_dependency_outage'
        : 'mock_exam_platform_interruption',
      notes: `submit_error:${errorTag}`,
    }).catch(() => {});

    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }

    return NextResponse.json(
      { error: 'Unable to complete assessment submission.' },
      { status: 500 }
    );
  }
}
