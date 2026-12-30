import { NextResponse } from 'next/server';
import { z } from 'zod';
import { startFixRoundForAttempt } from '@/lib/assessments/fix-rounds';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { requireLearner } from '@/lib/auth/session';
import {
  examOfAttempt,
  openExams,
  withExamVisibilityCache,
} from '@/lib/content/exam-visibility';
import { assertNoSecretFields } from '@/lib/content/projections';
import { getDbPool } from '@/lib/db/pool';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

const StartFixRoundSchema = z
  .object({
    attemptId: z.string().min(1).max(120),
  })
  .strict();

export async function POST(request: Request) {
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
      '[api/fix-rounds] auth error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to start fix round' },
      { status: 500 }
    );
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

  const parsed = StartFixRoundSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid fix round payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    return await withExamVisibilityCache(async () => {
      const pool = await getDbPool();
      const attemptResolution = await examOfAttempt(
        learner,
        parsed.data.attemptId,
        pool,
        { request }
      );
      if (!attemptResolution || !attemptResolution.isCourseOpen) {
        return NextResponse.json(
          { error: 'attempt_not_found', message: 'Attempt not found.' },
          { status: 404 }
        );
      }

      const openCourses = await openExams(learner, pool, { request });
      const includeExamParam = openCourses.length > 1;
      const targetReleaseId =
        openCourses.find((e) => e.examCode === attemptResolution.exam.examCode)
          ?.releaseId ?? attemptResolution.exam.releaseId;

      const result = await startFixRoundForAttempt(pool, {
        learnerId: learner.learnerId,
        attemptId: parsed.data.attemptId,
        targetReleaseId,
        examId: attemptResolution.exam.examCode,
        includeExamParam,
      });

      if (!result.ok) {
        return NextResponse.json(
          { error: result.error, message: result.message },
          { status: result.status }
        );
      }

      assertNoSecretFields(result, 'POST /api/fix-rounds');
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
      '[api/fix-rounds] POST error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to start fix round' },
      { status: 500 }
    );
  }
}
