import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveLearnerOrGuest } from '@/lib/auth/session';
import { openExams, requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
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
import {
  getOrCreateDailyRecallSession,
  getOwnedRecallDailySessionExamId,
  updateRecallSessionNavigation,
} from '@/lib/recall/service';
import { isRecallDailySessionConflictError } from '@/lib/recall/types';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

const RecallNavigationSchema = z.discriminatedUnion('action', [
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('go_to_question'),
      questionIndex: z.number().int().min(0).max(4),
      exam: z.string().trim().min(1).max(64).optional(),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('complete'),
      exam: z.string().trim().min(1).max(64).optional(),
    })
    .strict(),
]);

export async function GET(request: Request) {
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
      const payload = await buildRequestAssessmentLockPayload({
        learner,
        request,
        activeAttempt: lockCheck.activeAttempt,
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

  try {
    return await withExamVisibilityCache(async () => {
      const pool = await getDbPool();
      const url = new URL(request.url);
      const hasExamParam = url.searchParams.has('exam');
      const requestedExam = hasExamParam ? (url.searchParams.get('exam') ?? '') : 'ccar-f';
      const examCtx = await requireExam(learner, { exam: requestedExam }, pool, { request });
      if (hasExamParam && !examCtx) {
        return NextResponse.json({ error: 'Course not found' }, { status: 404 });
      }
      if (!examCtx) {
        return NextResponse.json({ ok: true, session: null }, { status: 200 });
      }

      const openExamList = await openExams(learner, pool, { request });
      const calendarCtx = readCalendarContextFromRequest(request);
      const session = await getOrCreateDailyRecallSession({
        learnerId: learner.learnerId,
        examId: examCtx.examCode,
        calendarCtx,
        examContext: examCtx,
        openExams: openExamList,
        viewer: learner,
      });
      if (!session) {
        return NextResponse.json({ ok: true, session: null }, { status: 200 });
      }
      return NextResponse.json({ ok: true, session }, { status: 200 });
    });
  } catch (err) {
    if (isRecallDailySessionConflictError(err)) {
      return NextResponse.json(
        {
          error: err.code,
          message: err.message,
        },
        { status: 409 }
      );
    }
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'read' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error('[api/recall/session] GET error:', normalizeRedactedErrorClass(err));
    return NextResponse.json(
      { error: 'Failed to load recall questions session' },
      { status: 500 }
    );
  }
}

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
        recallSessionId: hints.sessionId,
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

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = RecallNavigationSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid recall action payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    return await withExamVisibilityCache(async () => {
      const pool = await getDbPool();
      const ownedExamId = await getOwnedRecallDailySessionExamId({
        sessionId: parsed.data.sessionId,
        learnerId: learner.learnerId,
        db: pool,
      });
      if (!ownedExamId) {
        return NextResponse.json({ error: 'Recall session not found.' }, { status: 404 });
      }
      const sessionExam = await requireExam(learner, { exam: ownedExamId }, pool, {
        request,
      });
      if (!sessionExam) {
        return NextResponse.json({ error: 'Recall session not found.' }, { status: 404 });
      }
      if (parsed.data.exam !== undefined) {
        const bodyExam = await requireExam(learner, { exam: parsed.data.exam }, pool, {
          request,
        });
        if (!bodyExam || bodyExam.examCode !== sessionExam.examCode) {
          return NextResponse.json({ error: 'Recall session not found.' }, { status: 404 });
        }
      }

      const result = await updateRecallSessionNavigation({
        learnerId: learner.learnerId,
        sessionId: parsed.data.sessionId,
        examId: sessionExam.examCode,
        action: parsed.data.action,
        questionIndex:
          parsed.data.action === 'go_to_question'
            ? parsed.data.questionIndex
            : undefined,
      });
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: result.status });
      }
      return NextResponse.json(result, { status: 200 });
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error('[api/recall/session] POST error:', normalizeRedactedErrorClass(err));
    return NextResponse.json(
      { error: 'Failed to update recall questions session' },
      { status: 500 }
    );
  }
}
