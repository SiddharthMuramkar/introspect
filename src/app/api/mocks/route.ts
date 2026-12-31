import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { assertNoSecretFields } from '@/lib/content/projections';
import { getDbPool } from '@/lib/db/pool';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { getMockExamsIndexForLearner } from '@/lib/mocks/service';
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
      '[api/mocks] auth error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to load Mock Exams' },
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
      const payload = await getMockExamsIndexForLearner(
        pool,
        learner.learnerId,
        examCtx ? { releaseId: examCtx.releaseId, examCode: examCtx.examCode } : undefined
      );
      assertNoSecretFields(payload, 'GET /api/mocks');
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
      '[api/mocks] GET error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to load Mock Exams' },
      { status: 500 }
    );
  }
}
