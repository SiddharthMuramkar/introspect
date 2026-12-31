import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { requireLearner } from '@/lib/auth/session';
import { examOfAttempt, withExamVisibilityCache } from '@/lib/content/exam-visibility';
import { saveAttemptResponse } from '@/lib/assessments/service';
import { assessmentNeonOutage, recoverAssessmentOutage } from '@/lib/assessments/outage-receipt';
import { getDbPool } from '@/lib/db/pool';
import { isNeonOutageError } from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

const MAX_ITEM_POSITION = 10_000;

const SaveResponseSchema = z
  .object({
    selectedOptionId: z.string().min(1).max(120).nullable().optional(),
    selectedOptionIds: z.array(z.string().min(1).max(120)).max(10).nullable().optional(),
    flagged: z.boolean().optional(),
    sequenceRev: z.number().int().min(1).max(1_000_000),
    answerUpdatedAtMs: z.number().int().min(0).max(9_000_000_000_000).optional(),
    flagUpdatedAtMs: z.number().int().min(0).max(9_000_000_000_000).optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.selectedOptionIds !== undefined ||
      data.selectedOptionId !== undefined ||
      data.flagged !== undefined,
    {
      message:
        'At least one of selectedOptionIds, selectedOptionId, or flagged must be provided.',
    }
  );

export async function PUT(
  request: Request,
  context: { params: Promise<{ attemptId: string; itemPosition: string }> }
) {
  const originCheck = verifyCookieCsrf(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: originCheck.reason },
      { status: 403 }
    );
  }

  const { attemptId, itemPosition: rawPos } = await context.params;
  let workosUserId: string | undefined;
  let learner: Awaited<ReturnType<typeof requireLearner>>;
  try {
    learner = await requireLearner(request, (subject) => {
      workosUserId = subject;
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return assessmentNeonOutage(request, attemptId, workosUserId, 'ownership_check', 'save');
    }
    throw err;
  }
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!attemptId || attemptId.length > 120) {
    return NextResponse.json({ error: 'Invalid attemptId' }, { status: 400 });
  }
  if (!/^\d{1,5}$/.test(rawPos)) {
    return NextResponse.json({ error: 'Invalid itemPosition' }, { status: 400 });
  }
  const itemPosition = Number.parseInt(rawPos, 10);
  if (!Number.isSafeInteger(itemPosition) || itemPosition < 0 || itemPosition > MAX_ITEM_POSITION) {
    return NextResponse.json({ error: 'Invalid itemPosition' }, { status: 400 });
  }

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
    return await withExamVisibilityCache(async () => {
      const recovered = await recoverAssessmentOutage(request, attemptId, learner);
      const pool = await getDbPool();
      const attemptResolution = await examOfAttempt(learner, attemptId, pool, { request });
      if (!attemptResolution) {
        return recovered(
          NextResponse.json(
            { error: 'attempt_not_found', message: 'Attempt not found.' },
            { status: 404 }
          )
        );
      }

      const result = await saveAttemptResponse({
        learnerId: learner.learnerId,
        attemptId,
        itemPosition,
        selectedOptionId: parsed.data.selectedOptionId,
        selectedOptionIds: parsed.data.selectedOptionIds,
        flagged: parsed.data.flagged,
        sequenceRev: parsed.data.sequenceRev,
        answerUpdatedAtMs: parsed.data.answerUpdatedAtMs,
        flagUpdatedAtMs: parsed.data.flagUpdatedAtMs,
      });

      if (!result.ok) {
        return recovered(NextResponse.json(
          { error: result.error, message: result.message },
          { status: result.status }
        ));
      }

      return recovered(NextResponse.json(result, { status: 200 }));
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return assessmentNeonOutage(request, attemptId, learner.workosUserId, 'mutation', 'save');
    }
    console.error(
      '[api/attempts/[attemptId]/responses/[itemPosition]] PUT error:',
      normalizeRedactedErrorClass(err)
    );
    return NextResponse.json(
      { error: 'Failed to save response' },
      { status: 500 }
    );
  }
}
