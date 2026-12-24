import { NextResponse } from 'next/server';
import { requireLearner } from '@/lib/auth/session';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import { ensureOverdueAttemptsFinalized } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import { getMockResultMetadataForAttempt } from '@/lib/mocks/service';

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
    // Run lazy Mock Exam expiry before reading results so overdue attempts resolve to 200 immediately
    await ensureOverdueAttemptsFinalized(learner.learnerId);

    const outcome = await getAttemptResultsForLearner(learner.learnerId, attemptId);
    if (!outcome.ok) {
      return NextResponse.json(
        { error: outcome.error, message: outcome.message },
        { status: outcome.status }
      );
    }

    if (outcome.results.formKind === 'mock_exam') {
      const pool = await getDbPool();
      const mockMeta = await getMockResultMetadataForAttempt(
        pool,
        learner.learnerId,
        attemptId,
        outcome.results.pinnedContentReleaseId,
        outcome.results.formId
      );
      return NextResponse.json(
        {
          ...outcome.results,
          mockMeta,
        },
        { status: 200 }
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
