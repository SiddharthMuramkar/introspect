import { NextResponse } from 'next/server';
import { verifySameOrigin } from '@/lib/auth/security';
import { requireLearner } from '@/lib/auth/session';
import { assertNoSecretFields } from '@/lib/content/projections';
import { submitAttempt } from '@/lib/assessments/service';

export const dynamic = 'force-dynamic';

function hasBearerAuth(request: Request): boolean {
  return Boolean(request.headers.get('authorization')?.trim().match(/^Bearer\s+/i));
}

export async function POST(
  request: Request,
  context: { params: Promise<{ attemptId: string }> }
) {
  if (!hasBearerAuth(request) || request.headers.get('origin')) {
    const originCheck = verifySameOrigin(request);
    if (!originCheck.ok) {
      return NextResponse.json(
        { error: 'Cross-origin request forbidden', reason: originCheck.reason },
        { status: 403 }
      );
    }
  }

  const learner = await requireLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { attemptId } = await context.params;
  if (!attemptId || attemptId.length > 120) {
    return NextResponse.json({ error: 'Invalid attemptId' }, { status: 400 });
  }

  try {
    const result = await submitAttempt({
      learnerId: learner.learnerId,
      attemptId,
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, message: result.message },
        { status: result.status }
      );
    }

    assertNoSecretFields(result, 'POST /api/attempts/[attemptId]/submit');
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    const errorTag = err instanceof Error ? err.name : 'UnknownError';
    console.error(`[api/attempts/[attemptId]/submit] POST error (${errorTag})`);
    return NextResponse.json(
      { error: 'Unable to complete assessment submission.' },
      { status: 500 }
    );
  }
}
