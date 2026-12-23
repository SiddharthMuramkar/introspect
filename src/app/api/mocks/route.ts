import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { assertNoSecretFields } from '@/lib/content/projections';
import { getDbPool } from '@/lib/db/pool';
import { getMockExamsIndexForLearner } from '@/lib/mocks/service';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const learner = await requireLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const pool = await getDbPool();
    const payload = await getMockExamsIndexForLearner(pool, learner.learnerId);
    assertNoSecretFields(payload, 'GET /api/mocks');
    return NextResponse.json(payload, { status: 200 });
  } catch (err) {
    console.error('[api/mocks] GET error:', err);
    return NextResponse.json(
      { error: 'Failed to load Mock Exams' },
      { status: 500 }
    );
  }
}
