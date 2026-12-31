import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveLearnerOrGuest } from '@/lib/auth/session';
import { requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import {
  buildRequestAssessmentLockPayload,
  extractBodyLockHints,
} from '@/lib/assessments/lock-error-context';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { readCalendarContextFromRequest } from '@/lib/recall/calendar';
import { skipRecallForToday } from '@/lib/recall/service';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

const SkipRecallBodySchema = z
  .object({
    exam: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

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
  if (!learner || learner.isGuest) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const lockCheck = await assertNoActiveAssessmentLock(learner.learnerId);
    if (!lockCheck.ok) {
      const hints = await extractBodyLockHints(request);
      const payload = await buildRequestAssessmentLockPayload({
        learner,
        request,
        activeAttempt: lockCheck.activeAttempt,
        explicitExam: hints.exam,
      });
      return NextResponse.json(payload, { status: 403 });
    }
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  }

  let requestedExam: string | undefined;
  const rawText = await request.text();
  if (rawText.trim().length > 0) {
    let rawBody: unknown;
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }
    const parsed = SkipRecallBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid recall skip payload', details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    requestedExam = parsed.data.exam;
  }

  try {
    return await withExamVisibilityCache(async () => {
      const pool = await getDbPool();
      const examCtx = await requireExam(
        learner,
        { exam: requestedExam ?? 'ccar-f' },
        pool,
        { request }
      );
      if (requestedExam !== undefined && !examCtx) {
        return NextResponse.json({ error: 'Course not found' }, { status: 404 });
      }

      const calendarCtx = readCalendarContextFromRequest(request);
      const result = await skipRecallForToday({
        learnerId: learner.learnerId,
        examId: examCtx?.examCode ?? 'ccar-f',
        calendarCtx,
      });
      return NextResponse.json({ ok: true, ...result }, { status: 200 });
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error('[api/recall/skip] POST error:', normalizeRedactedErrorClass(err));
    return NextResponse.json(
      { error: 'Failed to skip recall questions for today' },
      { status: 500 }
    );
  }
}
