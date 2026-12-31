import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { requireLearner } from '@/lib/auth/session';
import { startAssessmentAttempt } from '@/lib/assessments/service';
import { requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { getDbPool } from '@/lib/db/pool';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

const StartAssessmentSchema = z
  .object({
    action: z.enum(['start', 'stop_tutor_and_start']).default('start'),
    clientTimeZone: z.string().trim().min(1).max(100).optional(),
    clientTzOffsetMinutes: z.number().int().min(-840).max(840).optional(),
  })
  .strict();

export async function POST(
  request: Request,
  context: { params: Promise<{ formId: string }> }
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
      '[api/assessments/[formId]/start] auth error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to start assessment' },
      { status: 500 }
    );
  }
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { formId } = await context.params;
  if (!formId || formId.length > 120) {
    return NextResponse.json({ error: 'Invalid formId' }, { status: 400 });
  }

  let action: 'start' | 'stop_tutor_and_start' = 'start';
  let clientTimeZone: string | undefined;
  let clientTzOffsetMinutes: number | undefined;
  const rawText = await request.text();
  if (rawText.trim().length > 0) {
    let rawBody: unknown;
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }
    const parsed = StartAssessmentSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid start request payload', details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    action = parsed.data.action;
    clientTimeZone = parsed.data.clientTimeZone;
    clientTzOffsetMinutes = parsed.data.clientTzOffsetMinutes;
  }

  try {
    return await withExamVisibilityCache(async () => {
      const pool = await getDbPool();
      const examCtx = await requireExam(learner, { id: formId }, pool, { request });
      if (!examCtx) {
        return NextResponse.json(
          { error: 'form_not_found', message: 'Assessment form not found.' },
          { status: 404 }
        );
      }

      const result = await startAssessmentAttempt({
        learnerId: learner.learnerId,
        formId,
        action,
        examContext: examCtx,
        clientCalendar:
          clientTimeZone !== undefined || clientTzOffsetMinutes !== undefined
            ? {
                ...(clientTimeZone !== undefined ? { timeZone: clientTimeZone } : {}),
                ...(clientTzOffsetMinutes !== undefined
                  ? { tzOffsetMinutes: clientTzOffsetMinutes }
                  : {}),
              }
            : undefined,
      });

      if (!result.ok) {
        if (result.status === 409) {
          if (result.error === 'attempt_active') {
            return NextResponse.json(
              { error: 'attempt_active', activeAttempt: result.activeAttempt },
              { status: 409 }
            );
          }
          return NextResponse.json(
            { error: 'tutor_turn_active', activeTurn: result.activeTurn },
            { status: 409 }
          );
        }
        return NextResponse.json(
          { error: result.error, message: result.message },
          { status: result.status }
        );
      }

      return NextResponse.json(result, { status: 201 });
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      '[api/assessments/[formId]/start] POST error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to start assessment' },
      { status: 500 }
    );
  }
}
