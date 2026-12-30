import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveLearnerOrGuest } from '@/lib/auth/session';
import { requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { readCalendarContextFromRequest } from '@/lib/recall/calendar';
import {
  getOrCreateDailyRecallSession,
  updateRecallSessionNavigation,
} from '@/lib/recall/service';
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

      const calendarCtx = readCalendarContextFromRequest(request);
      const session = await getOrCreateDailyRecallSession({
        learnerId: learner.learnerId,
        calendarCtx,
        examContext: examCtx,
        viewer: learner,
      });
      if (!session) {
        return NextResponse.json({ ok: true, session: null }, { status: 200 });
      }
      return NextResponse.json({ ok: true, session }, { status: 200 });
    });
  } catch (err) {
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
      const ownedRes = await pool.query<{ exam_id: string }>(
        `SELECT cr.exam_id
           FROM recall_daily_sessions rds
           JOIN content_releases cr
             ON cr.id = rds.content_release_id
          WHERE rds.tutor_session_id = $1
            AND rds.learner_id = $2
          LIMIT 1`,
        [parsed.data.sessionId, learner.learnerId]
      );
      const ownedRow = ownedRes.rows[0];
      if (!ownedRow) {
        return NextResponse.json({ error: 'Recall session not found.' }, { status: 404 });
      }
      const sessionExam = await requireExam(learner, { exam: ownedRow.exam_id }, pool, {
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
