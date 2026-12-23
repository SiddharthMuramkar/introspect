import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifySameOrigin } from '@/lib/auth/security';
import { requireLearner } from '@/lib/auth/session';
import { assertNoSecretFields } from '@/lib/content/projections';
import { abandonAttempt } from '@/lib/assessments/service';

export const dynamic = 'force-dynamic';

const AbandonSchema = z
  .object({
    confirmed: z.boolean(),
  })
  .strict();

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

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = AbandonSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid abandon payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const result = await abandonAttempt({
      learnerId: learner.learnerId,
      attemptId,
      confirmed: parsed.data.confirmed,
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, message: result.message },
        { status: result.status }
      );
    }

    assertNoSecretFields(result, 'POST /api/attempts/[attemptId]/abandon');
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    console.error('[api/attempts/[attemptId]/abandon] POST error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to abandon attempt' },
      { status: 500 }
    );
  }
}
