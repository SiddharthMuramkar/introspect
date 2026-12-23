import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';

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
    const outcome = await getAttemptResultsForLearner(learner.learnerId, attemptId);
    if (!outcome.ok) {
      return NextResponse.json(
        { error: outcome.error, message: outcome.message },
        { status: outcome.status }
      );
    }

    return NextResponse.json(outcome.results, { status: 200 });
  } catch (err) {
    const errorTag = err instanceof Error ? err.name : 'UnknownError';
    console.error(`[api/attempts/[attemptId]/results] GET error (${errorTag})`);
    return NextResponse.json(
      { error: 'Unable to load assessment results.' },
      { status: 500 }
    );
  }
}
