import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isGuestAllowedLessonId } from '@/lib/auth/guest';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveLearnerOrGuest } from '@/lib/auth/session';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';
import type { SurfaceStatePatchResponse } from '@/lib/contracts';
import { findForbiddenSecretKeyPath } from '@/lib/a2ui/redaction';
import {
  applyLearnerDraftMerge,
  extractSurfaceState,
} from '@/lib/a2ui/server-compiler';
import { patchProductionSurfaceWithRevision } from '@/lib/a2ui/surface-store';
import { getServerClock } from '@/lib/testing/adapters';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import { getTutorSessionForLearner } from '@/lib/db/tutor-sessions';

export const dynamic = 'force-dynamic';

class DraftPatchValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DraftPatchValidationError';
  }
}

const PatchStateSchema = z
  .object({
    sessionId: z.string().min(1).max(120),
    expectedRevision: z.number().int().min(1),
    expectedAuthoredContentSha256: z.string().min(1).max(128).nullable().optional(),
    patch: z.record(z.string(), z.unknown()).optional(),
    draftPatch: z.record(z.string(), z.unknown()).optional(),
    baseState: z.record(z.string(), z.unknown()).optional(),
    activeStageTab: z.boolean().optional(),
  })
  .superRefine((val, ctx) => {
    if (!val.patch && !val.draftPatch && val.activeStageTab === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['patch'],
        message: 'Must provide patch, draftPatch, or activeStageTab',
      });
    }
  });

export async function PATCH(
  request: Request,
  context: { params: Promise<{ surfaceId: string }> }
) {
  const originCheck = verifyCookieCsrf(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: originCheck.reason },
      { status: 403 }
    );
  }

  let learner: Awaited<ReturnType<typeof resolveLearnerOrGuest>>;
  try {
    learner = await resolveLearnerOrGuest(request);
    if (!learner) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const lockCheck = await assertNoActiveAssessmentLock(learner.learnerId);
    if (!lockCheck.ok) {
      return NextResponse.json(lockCheck.payload, { status: 403 });
    }
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  }

  const { surfaceId } = await context.params;
  if (!surfaceId || surfaceId.length > 80) {
    return NextResponse.json({ error: 'Invalid surfaceId' }, { status: 400 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = PatchStateSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid state patch payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { sessionId, expectedRevision, expectedAuthoredContentSha256, activeStageTab } = parsed.data;
  const effectivePatch = parsed.data.patch ?? parsed.data.draftPatch ?? {};

  // Reject any attempt to mutate secret fields (answerKey, correctOptionId, rationale, serverSecrets, etc.)
  const secretHit = findForbiddenSecretKeyPath(effectivePatch);
  if (secretHit) {
    return NextResponse.json(
      {
        error: 'forbidden_secret_field',
        message: `Secret field mutation rejected at ${secretHit}`,
      },
      { status: 400 }
    );
  }

  let prodSession: Awaited<ReturnType<typeof getTutorSessionForLearner>>;
  try {
    prodSession = await getTutorSessionForLearner(sessionId, learner.learnerId);
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  }
  if (
    !prodSession ||
    (learner.isGuest &&
      (prodSession.sessionKind !== 'lesson' || !isGuestAllowedLessonId(prodSession.lessonId)))
  ) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  try {
    const patchRes = await patchProductionSurfaceWithRevision({
      sessionId: prodSession.id,
      surfaceId,
      expectedRevision,
      ...(expectedAuthoredContentSha256 !== undefined
        ? { expectedAuthoredContentSha256 }
        : {}),
      activateStageTab: activeStageTab,
      computeNext: (current) => {
        try {
          const nextCreateSurfaceMessage =
            Object.keys(effectivePatch).length > 0
              ? applyLearnerDraftMerge(current.publicSnapshot, effectivePatch)
              : current.publicSnapshot;
          const nextState = extractSurfaceState(nextCreateSurfaceMessage);
          return { nextCreateSurfaceMessage, nextState };
        } catch (mergeErr) {
          throw new DraftPatchValidationError(
            mergeErr instanceof Error ? mergeErr.message : 'Invalid learner draft patch'
          );
        }
      },
    });

    if (patchRes.status === 'not_found') {
      return NextResponse.json({ error: `Surface "${surfaceId}" not found` }, { status: 404 });
    }

    if (patchRes.status === 'conflict') {
      const conflictBody: SurfaceStatePatchResponse = {
        ok: false,
        conflict: true,
        error: 'revision_conflict',
        surfaceId,
        revision: patchRes.currentRevision,
        currentRevision: patchRes.currentRevision,
        currentState: patchRes.currentState,
        surface: patchRes.currentSurface,
      };
      return NextResponse.json(conflictBody, { status: 409 });
    }

    if (
      prodSession.sessionKind === 'lesson' &&
      prodSession.lessonId &&
      !learner.isGuest
    ) {
      const pool = await getDbPool();
      await pool.query(
        `UPDATE lesson_progress
            SET status = CASE WHEN status = 'not_started' THEN 'in_progress' ELSE status END,
                updated_at = CASE WHEN status = 'not_started' THEN $3 ELSE updated_at END,
                last_worked_at = $3
          WHERE learner_id = $1
            AND lesson_id = $2`,
        [learner.learnerId, prodSession.lessonId, getServerClock().now()]
      );
    }

    const okBody: SurfaceStatePatchResponse = {
      ok: true,
      surfaceId,
      revision: patchRes.revision,
      state: patchRes.state,
      surface: patchRes.surface,
    };
    return NextResponse.json(okBody, { status: 200 });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    if (err instanceof DraftPatchValidationError) {
      return NextResponse.json({ error: err.message }, { status: 400 });
    }
    console.error(
      '[api/a2ui/surfaces/state] PATCH error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Failed to update surface state' },
      { status: 500 }
    );
  }
}
