import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveGuestLessonEligibility } from '@/lib/auth/guest';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveLearnerOrGuest } from '@/lib/auth/session';
import { examOfId } from '@/lib/content/exam-registry';
import {
  examOfAttempt,
  requireExam,
  withExamVisibilityCache,
  type ExamContext,
} from '@/lib/content/exam-visibility';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';
import type { PersistedSurfaceDTO, SurfaceStatePatchResponse } from '@/lib/contracts';
import { findForbiddenSecretKeyPath } from '@/lib/a2ui/redaction';
import {
  applyLearnerDraftMerge,
  extractSurfaceState,
} from '@/lib/a2ui/server-compiler';
import {
  buildAddressExamCitationPolicy,
  projectSurfaceForSharedLesson,
} from '@/lib/a2ui/shared-lesson-projection';
import { patchProductionSurfaceWithRevision } from '@/lib/a2ui/surface-store';
import { getServerClock } from '@/lib/testing/adapters';
import {
  buildRequestAssessmentLockPayload,
  extractBodyLockHints,
} from '@/lib/assessments/lock-error-context';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import {
  getTutorSessionForLearner,
  listTutorSessionCitations,
} from '@/lib/db/tutor-sessions';
import { touchLessonWorkedForExam } from '@/lib/lesson/progress';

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
    exam: z.string().trim().min(1).max(64).optional(),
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
      const hints = await extractBodyLockHints(request);
      const payload = await buildRequestAssessmentLockPayload({
        learner,
        request,
        activeAttempt: lockCheck.activeAttempt,
        explicitExam: hints.exam,
        sessionId: hints.sessionId,
      });
      return NextResponse.json(payload, { status: 403 });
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
  const requestedExam =
    parsed.data.exam ?? (new URL(request.url).searchParams.get('exam')?.trim() || null);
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
    (learner.isGuest && (prodSession.sessionKind !== 'lesson' || !prodSession.lessonId))
  ) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  try {
    return await withExamVisibilityCache(async () => {
      const pool = await getDbPool();
      let resolvedLessonExamCtx: ExamContext | null = null;
      if (prodSession.sessionKind === 'lesson') {
        if (!prodSession.lessonId) {
          return NextResponse.json({ error: 'Session not found' }, { status: 404 });
        }
        if (learner.isGuest) {
          const eligibility = await resolveGuestLessonEligibility({
            lessonId: prodSession.lessonId,
            requestedExam,
            db: pool,
            options: { request },
          });
          if (!eligibility.eligible) {
            return NextResponse.json({ error: 'Session not found' }, { status: 404 });
          }
          resolvedLessonExamCtx = eligibility.exam;
        } else {
          const examCtx = await requireExam(
            learner,
            { lessonId: prodSession.lessonId, exam: requestedExam },
            pool,
            { request }
          );
          if (!examCtx) {
            return NextResponse.json({ error: 'Session not found' }, { status: 404 });
          }
          resolvedLessonExamCtx = examCtx;
        }
      } else if (prodSession.sessionKind === 'debrief') {
        if (!prodSession.attemptId) {
          return NextResponse.json({ error: 'Session not found' }, { status: 404 });
        }
        const attemptResolution = await examOfAttempt(
          learner,
          prodSession.attemptId,
          pool,
          { request }
        );
        if (!attemptResolution) {
          return NextResponse.json({ error: 'Session not found' }, { status: 404 });
        }
      } else if (prodSession.sessionKind === 'recall') {
        const relRes = await pool.query<{ exam_id: string }>(
          `SELECT exam_id FROM content_releases WHERE id = $1 LIMIT 1`,
          [prodSession.pinnedContentReleaseId]
        );
        const recallExamId = relRes.rows[0]?.exam_id ?? null;
        const examCtx = recallExamId
          ? await requireExam(learner, { exam: recallExamId }, pool, { request })
          : null;
        if (!examCtx) {
          return NextResponse.json({ error: 'Session not found' }, { status: 404 });
        }
        if (requestedExam !== null) {
          const bodyExam = await requireExam(
            learner,
            { exam: requestedExam },
            pool,
            { request }
          );
          if (!bodyExam || bodyExam.examCode !== examCtx.examCode) {
            return NextResponse.json({ error: 'Session not found' }, { status: 404 });
          }
        }
      } else {
        return NextResponse.json({ error: 'Session not found' }, { status: 404 });
      }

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

      const projectForSharedLesson = async (
        surface: PersistedSurfaceDTO,
        rawState: Record<string, unknown>
      ): Promise<{ surface: PersistedSurfaceDTO; state: Record<string, unknown> }> => {
        if (
          prodSession.sessionKind === 'lesson' &&
          prodSession.lessonId &&
          resolvedLessonExamCtx &&
          resolvedLessonExamCtx.examCode !== examOfId(prodSession.lessonId)
        ) {
          const homeExamCode = examOfId(prodSession.lessonId);
          const sessionCitations = await listTutorSessionCitations(prodSession.id);
          const policy = buildAddressExamCitationPolicy({
            addressExamCode: resolvedLessonExamCtx.examCode,
            homeExamCode,
            addressContract: resolvedLessonExamCtx.contract,
          });
          const projectedSurface = projectSurfaceForSharedLesson(surface, {
            policy,
            sessionCitations,
          });
          return {
            surface: projectedSurface,
            state:
              projectedSurface.state ??
              extractSurfaceState(projectedSurface.createSurfaceMessage),
          };
        }
        return { surface, state: rawState };
      };

      if (patchRes.status === 'conflict') {
        const projected = await projectForSharedLesson(
          patchRes.currentSurface,
          patchRes.currentState
        );
        const conflictBody: SurfaceStatePatchResponse = {
          ok: false,
          conflict: true,
          error: 'revision_conflict',
          surfaceId,
          revision: patchRes.currentRevision,
          currentRevision: patchRes.currentRevision,
          currentState: projected.state,
          surface: projected.surface,
        };
        return NextResponse.json(conflictBody, { status: 409 });
      }

      if (
        prodSession.sessionKind === 'lesson' &&
        prodSession.lessonId &&
        !learner.isGuest
      ) {
        await touchLessonWorkedForExam(pool, {
          learnerId: learner.learnerId,
          lessonId: prodSession.lessonId,
          examCode: resolvedLessonExamCtx?.examCode ?? examOfId(prodSession.lessonId),
          now: getServerClock().now(),
        });
      }

      const projected = await projectForSharedLesson(patchRes.surface, patchRes.state);
      const okBody: SurfaceStatePatchResponse = {
        ok: true,
        surfaceId,
        revision: patchRes.revision,
        state: projected.state,
        surface: projected.surface,
      };
      return NextResponse.json(okBody, { status: 200 });
    });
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
