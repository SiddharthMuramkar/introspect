import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { assertNoSecretFields } from '@/lib/content/projections';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { getDbPool } from '@/lib/db/pool';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const learner = await requireLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const pool = await getDbPool();
    const payload = await getCourseHomeForLearner(pool, learner.learnerId);
    assertNoSecretFields(payload, 'GET /api/course/home');
    return NextResponse.json(payload, { status: 200 });
  } catch (err) {
    console.error('[api/course/home] GET error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load Course Home' },
      { status: 500 }
    );
  }
}
