import { NextResponse } from 'next/server';
import { z } from 'zod';
import { advanceFixRoundStep } from '@/lib/assessments/fix-rounds';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { requireLearner } from '@/lib/auth/session';
import { assertNoSecretFields } from '@/lib/content/projections';
import { getDbPool } from '@/lib/db/pool';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

const AdvanceFixRoundSchema = z
  .object({
    expectedStepIndex: z.number().int().min(0).max(20),
  })
  .strict();

export async function POST(
  request: Request,
  context: { params: Promise<{ roundId: string }> }
) {
  const originCheck = verifyCookieCsrf(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: originCheck.reason },
      { status: 403 }
    );
  }

  let learner: Awaited<ReturnType<typeof requireLearner>>;
  try {
    learner = await requireLearner(request);
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      '[api/fix-rounds/[roundId]/advance] auth error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to advance fix round' },
      { status: 500 }
    );
  }
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { roundId } = await context.params;
  if (!roundId || roundId.length > 120) {
    return NextResponse.json({ error: 'Invalid roundId' }, { status: 400 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = AdvanceFixRoundSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid advance payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  try {
    const pool = await getDbPool();
    const result = await advanceFixRoundStep(pool, {
      learnerId: learner.learnerId,
      roundId,
      expectedStepIndex: parsed.data.expectedStepIndex,
    });

    if (!result.ok) {
      return NextResponse.json(
        { error: result.error, message: result.message },
        { status: result.status }
      );
    }

    assertNoSecretFields(result, 'POST /api/fix-rounds/[roundId]/advance');
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      '[api/fix-rounds/[roundId]/advance] POST error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to advance fix round' },
      { status: 500 }
    );
  }
}
