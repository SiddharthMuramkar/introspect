import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { assertNoSecretFields } from '@/lib/content/projections';
import { getDbPool } from '@/lib/db/pool';
import { getMockExamBriefingForLearner } from '@/lib/mocks/service';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ formId: string }> }
) {
  const learner = await requireLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { formId } = await context.params;
  if (!formId || formId.length > 120) {
    return NextResponse.json({ error: 'Invalid formId' }, { status: 400 });
  }

  try {
    const pool = await getDbPool();
    const briefing = await getMockExamBriefingForLearner(pool, learner.learnerId, formId);
    if (!briefing) {
      return NextResponse.json({ error: 'Mock Exam not found' }, { status: 404 });
    }
    assertNoSecretFields(briefing, 'GET /api/mocks/[formId]');
    return NextResponse.json(briefing, { status: 200 });
  } catch (err) {
    console.error('[api/mocks/[formId]] GET error:', err);
    return NextResponse.json(
      { error: 'Failed to load Mock Exam briefing' },
      { status: 500 }
    );
  }
}
