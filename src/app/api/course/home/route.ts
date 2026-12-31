import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { openExams, requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { assertNoSecretFields } from '@/lib/content/projections';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { getDbPool } from '@/lib/db/pool';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { readCalendarContextFromRequest } from '@/lib/recall/calendar';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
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
      '[api/course/home] auth error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to load course' },
      { status: 500 }
    );
  }
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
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

      const openExamList = await openExams(learner, pool, { request });
      const calendarCtx = readCalendarContextFromRequest(request);
      const payload = await getCourseHomeForLearner(pool, learner.learnerId, {
        calendarCtx,
        ...(examCtx ? { releaseId: examCtx.releaseId, examCode: examCtx.examCode } : {}),
        openExams: openExamList,
        viewer: learner,
        requestedOpenExam: Boolean(hasExamParam && examCtx),
        includeExamParam: openExamList.length > 1,
      });
      assertNoSecretFields(payload, 'GET /api/course/home');
      return NextResponse.json(payload, { status: 200 });
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'read' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      '[api/course/home] GET error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to load course' },
      { status: 500 }
    );
  }
}
