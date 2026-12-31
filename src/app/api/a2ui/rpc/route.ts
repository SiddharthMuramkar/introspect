import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveGuestLessonEligibility } from '@/lib/auth/guest';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveLearnerOrGuest } from '@/lib/auth/session';
import { examOfId, type ExamCode } from '@/lib/content/exam-registry';
import {
  examOfAttempt,
  openExams,
  requireExam,
  withExamVisibilityCache,
  type ExamContext,
} from '@/lib/content/exam-visibility';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';
import {
  RpcValidationError,
  executeDeterministicRpcHandler,
} from '@/lib/a2ui/rpc-handlers';
import {
  buildAddressExamCitationPolicy,
  projectRpcResponseForSharedLesson,
  projectSurfaceForSharedLesson,
} from '@/lib/a2ui/shared-lesson-projection';
import {
  type AtomicSurfaceRpcResult,
  executeAtomicSurfaceRpc,
} from '@/lib/a2ui/surface-store';
import { buildRequestAssessmentLockPayload } from '@/lib/assessments/lock-error-context';
import { dbQuery, getDbPool } from '@/lib/db/pool';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import { listTutorSessionCitations } from '@/lib/db/tutor-sessions';
import { readCalendarContextFromRequest } from '@/lib/recall/calendar';
import {
  recordLessonQuizMiss,
  recordRecallSurfaceAnswer,
} from '@/lib/recall/service';
import { getServerClock } from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';

const RpcRequestSchema = z.object({
  sessionId: z.string().min(1).max(120),
  surfaceId: z.string().min(1).max(80),
  submissionId: z.string().min(1).max(120),
  fn: z.enum([
    'validateConfig',
    'stepSimulation',
    'commitScenarioStage',
    'checkConceptAnswer',
    'runRequestLab',
    'runWhatIfLab',
  ]),
  args: z.record(z.string(), z.unknown()).default({}),
  expectedAuthoredContentSha256: z.string().min(1).max(128).nullable().optional(),
  expectedContentReleaseId: z.string().min(1).max(120).nullable().optional(),
  exam: z.string().trim().min(1).max(64).optional(),
});

export async function POST(request: Request) {
  const t0 = performance.now();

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
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = RpcRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid RPC payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const {
    sessionId,
    surfaceId,
    submissionId,
    fn,
    args,
    expectedAuthoredContentSha256,
    expectedContentReleaseId,
    exam: requestedExam,
  } = parsed.data;

  // Production `tutor_sessions` + atomic `surfaces` & `submissions` path
  // Active-assessment lock presence and session ownership are checked inside the
  // single optimistic probe query, with exam visibility verified by session_kind
  // before any replay or surface/submission/recall mutation (keeping warm ccar-f
  // RPCs at <= 3 DB round trips, 2 on replay/mismatch).
  try {
    return await withExamVisibilityCache(async () => {
      const isDryRunValidation =
        fn === 'validateConfig' && args.dryRun === true && args.action !== 'reset';
      let resolvedLessonExamCtx: ExamContext | null = null;
      let resolvedLessonExamCode: ExamCode = 'ccar-f';
      let resolvedLessonId: string | null = null;
      let resolvedRecallExamCode: ExamCode = 'ccar-f';
      let resolvedRecallOpenExams: readonly ExamContext[] | undefined;
      const runAtomicRpc = () =>
        executeAtomicSurfaceRpc({
          sessionId,
          learnerId: learner.learnerId,
          surfaceId,
          submissionId,
          fn,
          args,
          startedAtMs: t0,
          ...(isDryRunValidation ? { dryRun: true } : {}),
          touchLessonLastWorkedAt: !learner.isGuest && !isDryRunValidation,
          resolveLessonWorkExamCode: () => resolvedLessonExamCode,
          ...(expectedAuthoredContentSha256 !== undefined
            ? { expectedAuthoredContentSha256 }
            : {}),
          ...(expectedContentReleaseId !== undefined
            ? { expectedContentReleaseId }
            : {}),
          verifySessionVisibility: async (sessionMeta) => {
            if (sessionMeta.sessionKind === 'lesson') {
              if (!sessionMeta.lessonId) return false;
              resolvedLessonId = sessionMeta.lessonId;
              if (learner.isGuest) {
                const pool = await getDbPool();
                const eligibility = await resolveGuestLessonEligibility({
                  lessonId: sessionMeta.lessonId,
                  requestedExam: requestedExam ?? null,
                  db: pool,
                  options: { request },
                });
                if (!eligibility.eligible) return false;
                resolvedLessonExamCtx = eligibility.exam;
                resolvedLessonExamCode = eligibility.exam.examCode;
                return true;
              }
              const isDefaultOrCcarFRequest =
                !requestedExam || requestedExam.trim().toLowerCase() === 'ccar-f';
              // ccar-f is always open; skip extra active_release/lessons RTTs on owned ccar-f
              // sessions when no non-home exam is requested.
              if (
                isDefaultOrCcarFRequest &&
                sessionMeta.pinnedExamId === 'ccar-f' &&
                examOfId(sessionMeta.lessonId) === 'ccar-f'
              ) {
                resolvedLessonExamCtx = null;
                resolvedLessonExamCode = 'ccar-f';
                return true;
              }
              const pool = await getDbPool();
              const examCtx = await requireExam(
                learner,
                { lessonId: sessionMeta.lessonId, exam: requestedExam ?? null },
                pool,
                { request }
              );
              resolvedLessonExamCtx = examCtx;
              if (examCtx) {
                resolvedLessonExamCode = examCtx.examCode;
              }
              return Boolean(examCtx);
            }
            if (learner.isGuest) {
              return false;
            }
            if (sessionMeta.sessionKind === 'debrief') {
              if (!sessionMeta.attemptId) return false;
              const pool = await getDbPool();
              const attemptResolution = await examOfAttempt(
                learner,
                sessionMeta.attemptId,
                pool,
                { request }
              );
              return Boolean(attemptResolution);
            }
            if (sessionMeta.sessionKind === 'recall') {
              if (!sessionMeta.pinnedExamId) return false;
              const pool = await getDbPool();
              const sessionExam = await requireExam(
                learner,
                { exam: sessionMeta.pinnedExamId },
                pool,
                { request }
              );
              if (!sessionExam) return false;
              if (requestedExam !== undefined) {
                const bodyExam = await requireExam(
                  learner,
                  { exam: requestedExam },
                  pool,
                  { request }
                );
                if (!bodyExam || bodyExam.examCode !== sessionExam.examCode) {
                  return false;
                }
              }
              resolvedRecallExamCode = sessionExam.examCode;
              resolvedRecallOpenExams = await openExams(learner, pool, { request });
              return true;
            }
            return false;
          },
          execute: (surfaceRow) =>
            executeDeterministicRpcHandler({
              fn,
              surface: surfaceRow,
              submissionId,
              args,
            }),
        });

      let outcome: AtomicSurfaceRpcResult | null = null;
      for (let lockAttempt = 0; lockAttempt < 3; lockAttempt += 1) {
        outcome = await runAtomicRpc();
        if (outcome.kind !== 'active_assessment_lock_check_required') {
          break;
        }

        let lockCheck: Awaited<ReturnType<typeof assertNoActiveAssessmentLock>>;
        try {
          lockCheck = await assertNoActiveAssessmentLock(learner.learnerId);
          if (!lockCheck.ok) {
            const payload = await buildRequestAssessmentLockPayload({
              learner,
              request,
              activeAttempt: lockCheck.activeAttempt,
              explicitExam: requestedExam ?? null,
              sessionId,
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
      }

      if (!outcome || outcome.kind === 'active_assessment_lock_check_required') {
        return NextResponse.json(
          {
            error: 'assessment_lock_active',
            message: 'An unassisted assessment attempt is currently in progress.',
          },
          { status: 403 }
        );
      }

      if (outcome.kind === 'ownership_unavailable') {
        return NextResponse.json(
          buildNeonOutagePayload({ operation: 'ownership_check' }),
          { status: 503, headers: { 'Retry-After': '15' } }
        );
      }
      if (outcome.kind === 'not_found' || outcome.kind === 'session_not_found') {
        return NextResponse.json(
          { error: outcome.kind === 'not_found' ? outcome.error : 'Session not found' },
          { status: 404 }
        );
      }
      if (outcome.kind === 'stale_surface_conflict') {
        let currentSurface = outcome.currentSurface;
        const lessonCtx = resolvedLessonExamCtx as ExamContext | null;
        if (lessonCtx && resolvedLessonId && lessonCtx.examCode !== examOfId(resolvedLessonId)) {
          // Project stale surface on non-home copies without mutating persisted state.
          const sessionCitations = await listTutorSessionCitations(sessionId);
          const policy = buildAddressExamCitationPolicy({
            addressExamCode: lessonCtx.examCode,
            homeExamCode: examOfId(resolvedLessonId),
            addressContract: lessonCtx.contract,
          });
          currentSurface = projectSurfaceForSharedLesson(currentSurface, {
            policy,
            sessionCitations,
          });
        }
        return NextResponse.json(
          {
            error: 'surface_stale_conflict',
            surfaceId,
            surface: currentSurface,
          },
          { status: 409 }
        );
      }
      if (outcome.kind === 'payload_mismatch') {
        return NextResponse.json(
          {
            error: 'submission_payload_mismatch',
            message: `submissionId "${submissionId}" was already committed with different RPC arguments.`,
            submissionId,
            surfaceId,
          },
          { status: 409 }
        );
      }
      if (outcome.kind === 'executed' || outcome.kind === 'replay') {
        const resultObj =
          outcome.response.result &&
          typeof outcome.response.result === 'object' &&
          !Array.isArray(outcome.response.result)
            ? (outcome.response.result as Record<string, unknown>)
            : null;

        if (
          outcome.sessionKind === 'recall' &&
          fn === 'checkConceptAnswer' &&
          typeof resultObj?.isCorrect === 'boolean'
        ) {
          const recallMeta = await recordRecallSurfaceAnswer({
            sessionId,
            learnerId: learner.learnerId,
            examId: resolvedRecallExamCode,
            surfaceId,
            isCorrect: resultObj.isCorrect,
            ...(resolvedRecallOpenExams !== undefined
              ? { openExams: resolvedRecallOpenExams }
              : {}),
            viewer: learner,
          });
          return NextResponse.json(
            {
              ...outcome.response,
              ...(recallMeta ? { recallMeta } : {}),
            },
            { status: 200 }
          );
        }

        if (
          outcome.sessionKind === 'lesson' &&
          !learner.isGuest &&
          !isDryRunValidation &&
          outcome.lessonId &&
          fn === 'checkConceptAnswer' &&
          resultObj?.isCorrect === false &&
          outcome.assetId &&
          outcome.contentReleaseId
        ) {
          const calendarCtx = readCalendarContextFromRequest(request);
          const now = getServerClock().now();
          const quizMetaRes = await dbQuery<{
            is_quiz_asset: boolean;
            covers_beat_id: string | null;
          }>(
            `SELECT
               EXISTS (
                 SELECT 1
                   FROM lessons l,
                        jsonb_array_elements_text(COALESCE(l.blueprint_json->'quiz_asset_ids', '[]'::jsonb)) AS qid
                  WHERE l.content_release_id = $1
                    AND l.lesson_id = $2
                    AND qid = $3
               ) AS is_quiz_asset,
               (
                 SELECT NULLIF(BTRIM(la.asset_json->>'covers_beat_id'), '')
                   FROM lesson_assets la
                  WHERE la.content_release_id = $1
                    AND la.asset_id = $3
                  LIMIT 1
               ) AS covers_beat_id`,
            [outcome.contentReleaseId, outcome.lessonId, outcome.assetId]
          );
          const metaRow = quizMetaRes.rows[0];
          if (metaRow?.is_quiz_asset) {
            await recordLessonQuizMiss({
              learnerId: learner.learnerId,
              lessonId: outcome.lessonId,
              beatId: metaRow.covers_beat_id ?? outcome.beatId ?? 'beat_1',
              quizAssetId: outcome.assetId,
              calendarCtx,
              now,
            });
          }
        }

        const lessonCtx = resolvedLessonExamCtx as ExamContext | null;
        if (
          outcome.sessionKind === 'lesson' &&
          outcome.lessonId &&
          lessonCtx &&
          lessonCtx.examCode !== examOfId(outcome.lessonId)
        ) {
          const homeExamCode = examOfId(outcome.lessonId);
          const sessionCitations = await listTutorSessionCitations(sessionId);
          const policy = buildAddressExamCitationPolicy({
            addressExamCode: lessonCtx.examCode,
            homeExamCode,
            addressContract: lessonCtx.contract,
          });
          const projectedResponse = projectRpcResponseForSharedLesson(
            outcome.response,
            {
              policy,
              sessionCitations,
            }
          );
          return NextResponse.json(projectedResponse, { status: 200 });
        }
      }

      return NextResponse.json(outcome.response, { status: 200 });
    });
  } catch (err) {
    if (err instanceof RpcValidationError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error('[api/a2ui/rpc] production error:', normalizeRedactedErrorClass(err));
    return NextResponse.json(
      { error: 'RPC execution failed' },
      { status: 500 }
    );
  }
}
