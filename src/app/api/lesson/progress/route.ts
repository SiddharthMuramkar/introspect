import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isGuestAllowedLessonId } from '@/lib/auth/guest';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveLearnerOrGuest } from '@/lib/auth/session';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import { getLessonProgress, getTutorSessionForLearner } from '@/lib/db/tutor-sessions';
import { applyLessonProgressActionForLearner } from '@/lib/lesson/session-service';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

const ProgressActionSchema = z.discriminatedUnion('action', [
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('advance_beat'),
      beatIndex: z.number().int().min(0).max(50).optional(),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('skip_beat'),
      beatIndex: z.number().int().min(0).max(50).optional(),
      reason: z.string().max(400).optional(),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('go_to_beat'),
      beatIndex: z.number().int().min(0).max(50),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('add_followup'),
      beatIndex: z.number().int().min(0).max(50).optional(),
      note: z.string().trim().min(1).max(600),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('complete_lesson'),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('start_quiz'),
      questionIndex: z.number().int().min(0).max(2).optional(),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('go_to_quiz_question'),
      questionIndex: z.number().int().min(0).max(2),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('retake_quiz'),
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
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const url = new URL(request.url);
  const lessonId = url.searchParams.get('lessonId')?.trim();
  if (!lessonId) {
    return NextResponse.json({ error: 'lessonId query parameter is required' }, { status: 400 });
  }
  if (learner.isGuest && !isGuestAllowedLessonId(lessonId)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const progress = await getLessonProgress(learner.learnerId, lessonId);
    if (!progress) {
      return NextResponse.json({ error: 'Lesson progress not found' }, { status: 404 });
    }

    return NextResponse.json({ ok: true, progress });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'read' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error('[api/lesson/progress] GET error:', normalizeRedactedErrorClass(err));
    return NextResponse.json(
      { error: 'Failed to load lesson progress' },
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
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const lockCheck = await assertNoActiveAssessmentLock(learner.learnerId);
    if (!lockCheck.ok) {
      return NextResponse.json(lockCheck.payload, { status: 403 });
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

  const parsed = ProgressActionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid progress action payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const data = parsed.data;
  const mutation =
    data.action === 'advance_beat'
      ? { action: 'advance_beat' as const, beatIndex: data.beatIndex }
      : data.action === 'skip_beat'
        ? { action: 'skip_beat' as const, beatIndex: data.beatIndex, reason: data.reason }
        : data.action === 'go_to_beat'
          ? { action: 'go_to_beat' as const, beatIndex: data.beatIndex }
          : data.action === 'add_followup'
            ? { action: 'add_followup' as const, beatIndex: data.beatIndex, note: data.note }
            : data.action === 'start_quiz'
              ? { action: 'start_quiz' as const, questionIndex: data.questionIndex }
              : data.action === 'go_to_quiz_question'
                ? { action: 'go_to_quiz_question' as const, questionIndex: data.questionIndex }
                : data.action === 'retake_quiz'
                  ? { action: 'retake_quiz' as const }
                  : { action: 'complete_lesson' as const };

  try {
    if (learner.isGuest) {
      const guestSession = await getTutorSessionForLearner(data.sessionId, learner.learnerId);
      if (
        !guestSession ||
        guestSession.sessionKind !== 'lesson' ||
        !isGuestAllowedLessonId(guestSession.lessonId)
      ) {
        return NextResponse.json(
          { error: 'Session not found', code: 'SESSION_NOT_FOUND' },
          { status: 404 }
        );
      }
    }

    const result = await applyLessonProgressActionForLearner({
      sessionId: data.sessionId,
      learnerId: learner.learnerId,
      mutation,
    });

    if (!result.ok) {
      const status =
        result.code === 'SESSION_NOT_FOUND'
          ? 404
          : result.code === 'FENCED'
            ? 409
            : 400;
      return NextResponse.json({ error: result.error, code: result.code }, { status });
    }

    return NextResponse.json({
      ok: true,
      progress: result.progress,
      lessonView: result.lessonView,
      quizQuestionIndex: result.quizQuestionIndex,
      ...(result.quizQuestions !== undefined ? { quizQuestions: result.quizQuestions } : {}),
      ...(result.nextStep !== undefined ? { nextStep: result.nextStep } : {}),
      ...(result.surfaces !== undefined ? { surfaces: result.surfaces } : {}),
      ...(result.messages !== undefined ? { messages: result.messages } : {}),
      ...(result.widgetErrors && result.widgetErrors.length > 0
        ? { widgetErrors: result.widgetErrors }
        : {}),
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error('[api/lesson/progress] POST error:', normalizeRedactedErrorClass(err));
    return NextResponse.json(
      { error: 'Failed to update lesson progress' },
      { status: 500 }
    );
  }
}
