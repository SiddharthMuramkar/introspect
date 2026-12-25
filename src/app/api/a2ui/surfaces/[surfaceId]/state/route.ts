import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isGuestAllowedLessonId } from '@/lib/auth/guest';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveLearnerOrGuest } from '@/lib/auth/session';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { isTestAdaptersEnabled } from '@/lib/testing/adapters';
import type {
  PersistedSurfaceDTO,
  SurfaceStatePatchResponse,
} from '@/lib/contracts';
import { findForbiddenSecretKeyPath } from '@/lib/a2ui/redaction';
import {
  applyLearnerDraftMerge,
  extractSurfaceState,
} from '@/lib/a2ui/server-compiler';
import { patchProductionSurfaceWithRevision } from '@/lib/a2ui/surface-store';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import {
  getSessionForUser,
  getSurfaceRow,
  updateSurfaceWithRevision,
  type SurfaceRowInternal,
} from '@/lib/db/store';
import { getTutorSessionForLearner } from '@/lib/db/tutor-sessions';

export const dynamic = 'force-dynamic';

const PatchStateSchema = z
  .object({
    sessionId: z.string().min(1).max(120),
    expectedRevision: z.number().int().min(1),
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

function toLegacyPublicSurfaceDto(row: SurfaceRowInternal): PersistedSurfaceDTO {
  return {
    surfaceId: row.surfaceId,
    placement: row.placement,
    widgetKind: row.widgetKind,
    catalogId: row.catalogId,
    title: row.title,
    revision: row.revision,
    createSurfaceMessage: row.createSurfaceMessage,
  };
}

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

  const { sessionId, expectedRevision, activeStageTab } = parsed.data;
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

  // 1. Production `tutor_sessions` + `surfaces` table path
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
    learner.isGuest &&
    (!prodSession ||
      prodSession.sessionKind !== 'lesson' ||
      !isGuestAllowedLessonId(prodSession.lessonId))
  ) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  if (prodSession) {
    try {
      const patchRes = await patchProductionSurfaceWithRevision({
        sessionId: prodSession.id,
        surfaceId,
        expectedRevision,
        activateStageTab: activeStageTab,
        computeNext: (current) => {
          const nextCreateSurfaceMessage =
            Object.keys(effectivePatch).length > 0
              ? applyLearnerDraftMerge(current.publicSnapshot, effectivePatch)
              : current.publicSnapshot;
          const nextState = extractSurfaceState(nextCreateSurfaceMessage);
          return { nextCreateSurfaceMessage, nextState };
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
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Invalid learner draft patch' },
        { status: 400 }
      );
    }
  }

  // 2. Legacy prototype `lesson_workspace_sessions` fallback (test/dev adapters only; never for guests)
  if (learner.isGuest || !isTestAdaptersEnabled()) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }
  const session = await getSessionForUser(sessionId, learner.learnerId);
  if (!session) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  const surfaceRow = await getSurfaceRow(sessionId, surfaceId);
  if (!surfaceRow) {
    return NextResponse.json({ error: `Surface "${surfaceId}" not found` }, { status: 404 });
  }

  if (surfaceRow.revision !== expectedRevision) {
    const currentState = extractSurfaceState(surfaceRow.createSurfaceMessage);
    const conflictBody: SurfaceStatePatchResponse = {
      ok: false,
      conflict: true,
      error: 'revision_conflict',
      surfaceId,
      revision: surfaceRow.revision,
      currentRevision: surfaceRow.revision,
      currentState,
      surface: toLegacyPublicSurfaceDto(surfaceRow),
    };
    return NextResponse.json(conflictBody, { status: 409 });
  }

  let nextCreateSurfaceMessage: Record<string, unknown>;
  try {
    nextCreateSurfaceMessage = applyLearnerDraftMerge(
      surfaceRow.createSurfaceMessage,
      effectivePatch
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Invalid learner draft patch' },
      { status: 400 }
    );
  }

  const updated = await updateSurfaceWithRevision(
    sessionId,
    surfaceId,
    expectedRevision,
    JSON.stringify(nextCreateSurfaceMessage)
  );

  if (!updated.updated) {
    const current = updated.currentRow ?? toLegacyPublicSurfaceDto(surfaceRow);
    const currentState = extractSurfaceState(current.createSurfaceMessage);
    const conflictBody: SurfaceStatePatchResponse = {
      ok: false,
      conflict: true,
      error: 'revision_conflict',
      surfaceId,
      revision: current.revision,
      currentRevision: current.revision,
      currentState,
      surface: current,
    };
    return NextResponse.json(conflictBody, { status: 409 });
  }

  const okBody: SurfaceStatePatchResponse = {
    ok: true,
    surfaceId,
    revision: updated.revision,
    state: extractSurfaceState(updated.surface.createSurfaceMessage),
    surface: updated.surface,
  };
  return NextResponse.json(okBody, { status: 200 });
}
