import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveGuestLessonEligibility } from '@/lib/auth/guest';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveLearnerOrGuest } from '@/lib/auth/session';
import { openExams, requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import {
  buildRequestAssessmentLockPayload,
  extractBodyLockHints,
} from '@/lib/assessments/lock-error-context';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import { getLessonProgress, getTutorSessionForLearner } from '@/lib/db/tutor-sessions';
import { applyLessonProgressActionForLearner } from '@/lib/lesson/session-service';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { readCalendarContextFromRequest } from '@/lib/recall/calendar';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

const ProgressActionSchema = z.discriminatedUnion('action', [
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('advance_beat'),
      beatIndex: z.number().int().min(0).max(50).optional(),
      exam: z.string().trim().min(1).max(64).optional(),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('go_to_beat'),
      beatIndex: z.number().int().min(0).max(50),
      fromQuestions: z.boolean().optional(),
      exam: z.string().trim().min(1).max(64).optional(),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('complete_lesson'),
      exam: z.string().trim().min(1).max(64).optional(),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('start_quiz'),
      questionIndex: z.number().int().min(0).max(2).optional(),
      exam: z.string().trim().min(1).max(64).optional(),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('go_to_quiz_question'),
      questionIndex: z.number().int().min(0).max(2),
      exam: z.string().trim().min(1).max(64).optional(),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('retake_quiz'),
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
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const url = new URL(request.url);
  const lessonId = url.searchParams.get('lessonId')?.trim();
  const requestedExam = url.searchParams.get('exam')?.trim() || null;
  if (!lessonId) {
    return NextResponse.json({ error: 'lessonId query parameter is required' }, { status: 400 });
  }

  try {
    return await withExamVisibilityCache(async () => {
      const pool = await getDbPool();
      if (learner.isGuest) {
        const eligibility = await resolveGuestLessonEligibility({
          lessonId,
          requestedExam,
          db: pool,
          options: { request },
        });
        if (!eligibility.eligible) {
          return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
      } else {
        const examCtx = await requireExam(
          learner,
          { lessonId, exam: requestedExam },
          pool,
          { request }
        );
        if (!examCtx) {
          return NextResponse.json({ error: 'Lesson progress not found' }, { status: 404 });
        }
      }

      const progress = await getLessonProgress(learner.learnerId, lessonId);
      if (!progress) {
        return NextResponse.json({ error: 'Lesson progress not found' }, { status: 404 });
      }

      return NextResponse.json({ ok: true, progress });
    });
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
      const hints = await extractBodyLockHints(request);
      const payload = await buildRequestAssessmentLockPayload({
        learner,
        request,
        activeAttempt: lockCheck.activeAttempt,
        explicitExam: hints.exam,
        sessionId: hints.sessionId,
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
      : data.action === 'go_to_beat'
        ? { action: 'go_to_beat' as const, beatIndex: data.beatIndex }
        : data.action === 'start_quiz'
          ? { action: 'start_quiz' as const, questionIndex: data.questionIndex }
          : data.action === 'go_to_quiz_question'
            ? { action: 'go_to_quiz_question' as const, questionIndex: data.questionIndex }
            : data.action === 'retake_quiz'
              ? { action: 'retake_quiz' as const }
              : { action: 'complete_lesson' as const };

  try {
    return await withExamVisibilityCache(async () => {
      const ownedSession = await getTutorSessionForLearner(data.sessionId, learner.learnerId);
      if (
        !ownedSession ||
        ownedSession.sessionKind !== 'lesson' ||
        !ownedSession.lessonId
      ) {
        return NextResponse.json(
          { error: 'Session not found', code: 'SESSION_NOT_FOUND' },
          { status: 404 }
        );
      }

      const pool = await getDbPool();
      let availableOpenExams: Awaited<ReturnType<typeof openExams>>;
      let examCtx: Awaited<ReturnType<typeof requireExam>>;
      if (learner.isGuest) {
        const eligibility = await resolveGuestLessonEligibility({
          lessonId: ownedSession.lessonId,
          requestedExam: data.exam ?? null,
          db: pool,
          options: { request },
        });
        if (!eligibility.eligible) {
          return NextResponse.json(
            { error: 'Session not found', code: 'SESSION_NOT_FOUND' },
            { status: 404 }
          );
        }
        availableOpenExams = [...eligibility.openExams];
        examCtx = eligibility.exam;
      } else {
        [availableOpenExams, examCtx] = await Promise.all([
          openExams(learner, pool, { request }),
          requireExam(
            learner,
            { lessonId: ownedSession.lessonId, exam: data.exam ?? null },
            pool,
            { request }
          ),
        ]);
      }
      if (!examCtx) {
        return NextResponse.json(
          { error: 'This lesson is not in the current course.', code: 'LESSON_NOT_FOUND' },
          { status: 404 }
        );
      }

      const result = await applyLessonProgressActionForLearner({
        sessionId: data.sessionId,
        learnerId: learner.learnerId,
        mutation,
        addressExam: examCtx,
        openExams: availableOpenExams,
        calendarCtx: readCalendarContextFromRequest(request),
        isGuest: learner.isGuest,
        fromQuestions: data.action === 'go_to_beat' ? Boolean(data.fromQuestions) : false,
      });

      if (!result.ok) {
        const status =
          result.code === 'SESSION_NOT_FOUND'
            ? 404
            : result.code === 'FENCED' || result.code === 'RELEASE_CHANGED'
              ? 409
              : 400;
        return NextResponse.json({ error: result.error, code: result.code }, { status });
      }

      return NextResponse.json({
        ok: true,
        progress: result.progress,
        lessonView: result.lessonView,
        quizQuestionIndex: result.quizQuestionIndex,
        pinnedContentReleaseId: result.pinnedContentReleaseId,
        ...(result.quizQuestions !== undefined ? { quizQuestions: result.quizQuestions } : {}),
        ...(result.nextStep !== undefined ? { nextStep: result.nextStep } : {}),
        ...(result.surfaces !== undefined ? { surfaces: result.surfaces } : {}),
        ...('stepSources' in result && result.stepSources !== undefined
          ? { stepSources: result.stepSources }
          : {}),
        ...(result.messages !== undefined ? { messages: result.messages } : {}),
        ...('messageSeqs' in result && result.messageSeqs
          ? { messageSeqs: result.messageSeqs }
          : {}),
        ...('messageStatuses' in result &&
        result.messageStatuses &&
        Object.keys(result.messageStatuses).length > 0
          ? { messageStatuses: result.messageStatuses }
          : {}),
        ...(result.widgetErrors && result.widgetErrors.length > 0
          ? { widgetErrors: result.widgetErrors }
          : {}),
      });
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
