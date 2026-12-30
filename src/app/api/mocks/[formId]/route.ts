import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { assertNoSecretFields } from '@/lib/content/projections';
import { getDbPool } from '@/lib/db/pool';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { getMockExamBriefingForLearner } from '@/lib/mocks/service';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ formId: string }> }
) {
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
      '[api/mocks/[formId]] auth error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to load Mock Exam briefing' },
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

  try {
    return await withExamVisibilityCache(async () => {
      const pool = await getDbPool();
      const examCtx = await requireExam(learner, { id: formId }, pool, { request });
      if (!examCtx) {
        return NextResponse.json({ error: 'Mock Exam not found' }, { status: 404 });
      }
      const briefing = await getMockExamBriefingForLearner(pool, learner.learnerId, formId, {
        releaseId: examCtx.releaseId,
        examCode: examCtx.examCode,
      });
      if (!briefing) {
        return NextResponse.json({ error: 'Mock Exam not found' }, { status: 404 });
      }
      assertNoSecretFields(briefing, 'GET /api/mocks/[formId]');
      return NextResponse.json(briefing, { status: 200 });
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'read' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      '[api/mocks/[formId]] GET error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to load Mock Exam briefing' },
      { status: 500 }
    );
  }
}
