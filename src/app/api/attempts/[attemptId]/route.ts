import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { assertNoSecretFields } from '@/lib/content/projections';
import { getAttemptForLearner } from '@/lib/assessments/service';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { params: Promise<{ attemptId: string }> }
) {
  const learner = await requireLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { attemptId } = await context.params;
  if (!attemptId || attemptId.length > 120) {
    return NextResponse.json({ error: 'Invalid attemptId' }, { status: 400 });
  }

  try {
    const attempt = await getAttemptForLearner(learner.learnerId, attemptId);
    if (!attempt) {
      return NextResponse.json({ error: 'Attempt not found' }, { status: 404 });
    }
    assertNoSecretFields(attempt, 'GET /api/attempts/[attemptId]');
    return NextResponse.json(attempt, { status: 200 });
  } catch (err) {
    console.error('[api/attempts/[attemptId]] GET error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load attempt' },
      { status: 500 }
    );
  }
}
