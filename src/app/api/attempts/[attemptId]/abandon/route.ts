import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { requireLearner } from '@/lib/auth/session';
import { examOfAttempt, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { assertNoSecretFields } from '@/lib/content/projections';
import { abandonAttempt } from '@/lib/assessments/service';
import { getDbPool } from '@/lib/db/pool';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

const AbandonSchema = z
  .object({
    confirmed: z.boolean(),
  })
  .strict();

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
    console.error(
      '[api/attempts/[attemptId]/abandon] auth error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to abandon attempt' },
      { status: 500 }
    );
  }
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { attemptId } = await context.params;
  if (!attemptId || attemptId.length > 120) {
    return NextResponse.json({ error: 'Invalid attemptId' }, { status: 400 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = AbandonSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid abandon payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    return await withExamVisibilityCache(async () => {
      const pool = await getDbPool();
      const attemptResolution = await examOfAttempt(learner, attemptId, pool, { request });
      if (!attemptResolution) {
        return NextResponse.json(
          { error: 'attempt_not_found', message: 'Attempt not found.' },
          { status: 404 }
        );
      }

      const result = await abandonAttempt({
        learnerId: learner.learnerId,
        attemptId,
        confirmed: parsed.data.confirmed,
        isCourseOpen: attemptResolution.isCourseOpen,
      });

      if (!result.ok) {
        return NextResponse.json(
          { error: result.error, message: result.message },
          { status: result.status }
        );
      }

      assertNoSecretFields(result, 'POST /api/attempts/[attemptId]/abandon');
      return NextResponse.json(result, { status: 200 });
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      '[api/attempts/[attemptId]/abandon] POST error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to abandon attempt' },
      { status: 500 }
    );
  }
}
