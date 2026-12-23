import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifySameOrigin } from '@/lib/auth/security';
import { requireLearner } from '@/lib/auth/session';
import { saveAttemptResponse } from '@/lib/assessments/service';

export const dynamic = 'force-dynamic';

const SaveResponseSchema = z
  .object({
    selectedOptionId: z.string().min(1).max(120).nullable(),
    flagged: z.boolean().default(false),
    sequenceRev: z.number().int().min(1).max(1_000_000),
  })
  .strict();

function hasBearerAuth(request: Request): boolean {
  return Boolean(request.headers.get('authorization')?.trim().match(/^Bearer\s+/i));
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ attemptId: string; itemPosition: string }> }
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

  const { attemptId, itemPosition: rawPos } = await context.params;
  if (!attemptId || attemptId.length > 120) {
    return NextResponse.json({ error: 'Invalid attemptId' }, { status: 400 });
  }
  if (!/^\d+$/.test(rawPos)) {
    return NextResponse.json({ error: 'Invalid itemPosition' }, { status: 400 });
  }
  const itemPosition = Number.parseInt(rawPos, 10);

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = SaveResponseSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid response payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const result = await saveAttemptResponse({
      learnerId: learner.learnerId,
      attemptId,
      itemPosition,
      selectedOptionId: parsed.data.selectedOptionId,
      flagged: parsed.data.flagged,
      sequenceRev: parsed.data.sequenceRev,
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, message: result.message },
        { status: result.status }
      );
    }

    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    console.error('[api/attempts/[attemptId]/responses/[itemPosition]] PUT error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to save response' },
      { status: 500 }
    );
  }
}
