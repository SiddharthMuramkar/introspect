import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { assertNoSecretFields } from '@/lib/content/projections';
import { getTopicDetailForLearner } from '@/lib/course/home-service';
import { getDbPool } from '@/lib/db/pool';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ topicId: string }> }
) {
  const learner = await requireLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { topicId } = await context.params;
  const cleanTopicId = topicId?.trim();
  if (!cleanTopicId) {
    return NextResponse.json({ error: 'Topic not found' }, { status: 404 });
  }

  try {
    const pool = await getDbPool();
    const detail = await getTopicDetailForLearner(pool, learner.learnerId, cleanTopicId);
    if (!detail) {
      return NextResponse.json({ error: 'Topic not found' }, { status: 404 });
    }
    assertNoSecretFields(detail, 'GET /api/course/topics/[topicId]');
    return NextResponse.json(detail, { status: 200 });
  } catch (err) {
    console.error('[api/course/topics/[topicId]] GET error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load Topic detail' },
      { status: 500 }
    );
  }
}
