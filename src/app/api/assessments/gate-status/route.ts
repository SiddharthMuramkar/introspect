import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { getAssessmentGateStatus } from '@/lib/assessments/service';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const learner = await requireLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const status = await getAssessmentGateStatus(learner.learnerId);
    return NextResponse.json(status, { status: 200 });
  } catch (err) {
    console.error('[api/assessments/gate-status] GET error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to check assessment gate status' },
      { status: 500 }
    );
  }
}
