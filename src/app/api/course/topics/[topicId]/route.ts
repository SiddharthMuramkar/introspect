import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { requireExam, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { assertNoSecretFields } from '@/lib/content/projections';
import { getTopicDetailForLearner } from '@/lib/course/home-service';
import { getDbPool } from '@/lib/db/pool';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ topicId: string }> }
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
      '[api/course/topics/[topicId]] auth error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to load Topic detail' },
      { status: 500 }
    );
  }
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { topicId } = await context.params;
  const cleanTopicId = topicId?.trim();
  if (!cleanTopicId) {
    return NextResponse.json({ error: 'Topic not found' }, { status: 404 });
  }

  try {
    return await withExamVisibilityCache(async () => {
      const pool = await getDbPool();
      const examCtx = await requireExam(learner, { id: cleanTopicId }, pool, { request });
      if (!examCtx) {
        return NextResponse.json({ error: 'Topic not found' }, { status: 404 });
      }
      const detail = await getTopicDetailForLearner(pool, learner.learnerId, cleanTopicId, {
        releaseId: examCtx.releaseId,
        examCode: examCtx.examCode,
      });
      if (!detail) {
        return NextResponse.json({ error: 'Topic not found' }, { status: 404 });
      }
      assertNoSecretFields(detail, 'GET /api/course/topics/[topicId]');
      return NextResponse.json(detail, { status: 200 });
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'read' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      '[api/course/topics/[topicId]] GET error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to load Topic detail' },
      { status: 500 }
    );
  }
}
