import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifySameOrigin } from '@/lib/auth/security';
import { requireLearner } from '@/lib/auth/session';
import { startAssessmentAttempt } from '@/lib/assessments/service';

export const dynamic = 'force-dynamic';

const StartAssessmentSchema = z
  .object({
    action: z.enum(['start', 'stop_tutor_and_start']).default('start'),
  })
  .strict();

function hasBearerAuth(request: Request): boolean {
  return Boolean(request.headers.get('authorization')?.trim().match(/^Bearer\s+/i));
}

export async function POST(
  request: Request,
  context: { params: Promise<{ formId: string }> }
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

  const { formId } = await context.params;
  if (!formId || formId.length > 120) {
    return NextResponse.json({ error: 'Invalid formId' }, { status: 400 });
  }

  let action: 'start' | 'stop_tutor_and_start' = 'start';
  const rawText = await request.text();
  if (rawText.trim().length > 0) {
    let rawBody: unknown;
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }
    const parsed = StartAssessmentSchema.safeParse(rawBody);
    if (!parsed.success) {
      return NextResponse.json(
        { error: 'Invalid start request payload', details: parsed.error.flatten() },
        { status: 400 }
      );
    }
    action = parsed.data.action;
  }

  try {
    const result = await startAssessmentAttempt({
      learnerId: learner.learnerId,
      formId,
      action,
    });

    if (!result.ok) {
      if (result.status === 409) {
        if (result.error === 'attempt_active') {
          return NextResponse.json(
            { error: 'attempt_active', activeAttempt: result.activeAttempt },
            { status: 409 }
          );
        }
        return NextResponse.json(
          { error: 'tutor_turn_active', activeTurn: result.activeTurn },
          { status: 409 }
        );
      }
      return NextResponse.json(
        { error: result.error, message: result.message },
        { status: result.status }
      );
    }

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    console.error('[api/assessments/[formId]/start] POST error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to start assessment' },
      { status: 500 }
    );
  }
}
