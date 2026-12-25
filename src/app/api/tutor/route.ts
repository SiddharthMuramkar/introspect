import crypto from 'node:crypto';
import { createUIMessageStreamResponse, type UIMessageChunk } from 'ai';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  getProductionSubmission,
  linkSubmissionToLogicalTurn,
} from '@/lib/a2ui/surface-store';
import {
  LITHOSAI_MODEL_ID,
  LITHOSAI_TOOL_CHOICE,
  createTutorTurnRuntimeContext,
  getVerifiedTutorAttemptUsage,
  resolveTutorReasoningEffort,
  runWithTutorTurnContext,
  type TutorTurnKind,
  type TutorTurnRuntimeContext,
} from '@/lib/ai/lithosai';
import { runTutorTurn } from '@/lib/ai/tutor-agent';
import { runProductionTutorTurn } from '@/lib/ai/tutor-turn-engine';
import { isGuestAllowedLessonId } from '@/lib/auth/guest';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveLearnerOrGuest } from '@/lib/auth/session';
import { getActiveReleasePair } from '@/lib/content/projections';
import type { DataTurnStatusPayload, TutorRequestBody } from '@/lib/contracts';
import {
  assertNoActiveAssessmentLock,
  buildAssessmentLockErrorPayload,
} from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import {
  acquireTurnLock,
  findSubmission,
  getSessionForUser,
  releaseTurnLockOnly,
} from '@/lib/db/store';
import {
  admitTutorTurn,
  finalizeTutorTurnFenced,
  getTutorSessionForLearner,
} from '@/lib/db/tutor-sessions';
import {
  buildNeonOutagePayload,
  buildTutorDegradationPayload,
  isNeonOutageError,
  quotaReasonToDegradationMode,
} from '@/lib/limits/degradation';
import { computeLithosAttemptCostMicrousd } from '@/lib/limits/pricing';
import {
  quotaRejectionToHttpStatus,
  type TutorQuotaMode,
} from '@/lib/limits/quotas';
import {
  reserveTutorAttemptBudget,
  settleSpendReservation,
} from '@/lib/limits/spend';
import {
  evaluateDependencyOutageAlert,
  evaluateTutorFailureRateAlert,
  getActiveTrafficPause,
} from '@/lib/telemetry/alerts';
import { recordOperationalTelemetry } from '@/lib/telemetry/logger';
import {
  normalizeRedactedErrorClass,
} from '@/lib/telemetry/redaction';
import { getServerClock, isTestAdaptersEnabled } from '@/lib/testing/adapters';

export const dynamic = 'force-dynamic';
export const maxDuration = 150;

const WidgetActionEventSchema = z.object({
  name: z.string().min(1).max(120),
  surfaceId: z.string().min(1).max(80),
  sourceComponentId: z.string().min(1).max(80),
  submissionId: z.string().min(1).max(120),
  context: z.record(z.string(), z.unknown()),
});

const SurfaceProjectionSchema = z.object({
  surfaceId: z.string().min(1).max(80),
  widgetKind: z.enum([
    'config_inspector',
    'architecture_diagram',
    'simulation_lab',
    'scenario_walkthrough',
    'concept_check',
    'debrief_summary',
  ]),
  placement: z.enum(['stage', 'inline']),
  revision: z.number().int().min(1),
  summary: z.record(z.string(), z.unknown()),
});

/**
 * Zod strips unknown properties (including any client reasoningEffort/reasoning_effort/
 * thinking/modelVariant keys) so Tutor inference remains governed strictly by the
 * server-side turn-kind reasoning policy table (ADR-0007).
 */
const TutorRequestSchema = z.object({
  sessionId: z.string().min(1).max(120),
  messages: z.array(z.any()).default([]),
  logicalTurnId: z.string().min(1).max(120).optional(),
  retry: z.boolean().optional(),
  showAnotherWay: z.boolean().optional(),
  submissionId: z.string().min(1).max(120).optional(),
  widgetEvent: WidgetActionEventSchema.optional(),
  surfaceProjections: z.array(SurfaceProjectionSchema).optional(),
  injectWidgetFault: z.enum(['retry_then_succeed', 'force_fallback']).optional(),
});

function isMissingTableError(err: unknown): boolean {
  return Boolean(
    err &&
      typeof err === 'object' &&
      (err as { code?: unknown }).code === '42P01'
  );
}

function buildDegradationJsonResponse(
  status: 429 | 503,
  payload: ReturnType<typeof buildTutorDegradationPayload>,
  extraHeaders?: Record<string, string>
) {
  const headers: Record<string, string> = {
    ...(extraHeaders ?? {}),
  };
  if (payload.retryAfterSeconds !== null && payload.retryAfterSeconds > 0) {
    headers['Retry-After'] = String(payload.retryAfterSeconds);
  }
  return NextResponse.json(payload, { status, headers });
}

function isPreOutputControlChunk(chunk: UIMessageChunk): boolean {
  const type = (chunk as { type?: string }).type ?? '';
  return type === 'start' || type === 'start-step' || type === 'finish-step';
}

function isErrorChunk(chunk: UIMessageChunk): boolean {
  return (chunk as { type?: string }).type === 'error';
}

function isFirstVisibleWordChunk(chunk: UIMessageChunk): boolean {
  if (chunk.type !== 'text-delta') return false;
  return typeof chunk.delta === 'string' && /\S/.test(chunk.delta);
}

function extractTurnStatusChunk(chunk: UIMessageChunk): DataTurnStatusPayload | null {
  const raw = chunk as { type?: string; data?: unknown };
  if (raw.type !== 'data-turn-status' || !raw.data || typeof raw.data !== 'object') {
    return null;
  }
  return raw.data as DataTurnStatusPayload;
}

async function safeRecordTelemetry(
  params: Parameters<typeof recordOperationalTelemetry>[0]
): Promise<void> {
  try {
    await recordOperationalTelemetry(params);
  } catch (err) {
    if (!isMissingTableError(err)) {
      // Never leak telemetry storage errors into learner streams
      console.warn(
        '[api/tutor] telemetry write skipped:',
        normalizeRedactedErrorClass(err)
      );
    }
  }
}

export async function POST(request: Request) {
  const requestStartMs = performance.now();
  const requestId = `req_${crypto.randomUUID().replace(/-/g, '').slice(0, 18)}`;
  const traceId =
    request.headers.get('x-trace-id')?.trim() ||
    request.headers.get('traceparent')?.trim() ||
    `trace_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

  const csrfCheck = verifyCookieCsrf(request);
  if (!csrfCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: csrfCheck.reason },
      { status: 403 }
    );
  }

  let learner: Awaited<ReturnType<typeof resolveLearnerOrGuest>>;
  try {
    learner = await resolveLearnerOrGuest(request);
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  }

  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Parse the JSON payload in memory (0 DB RTTs) before running independent DB pre-checks
  // in ONE parallel wave while strictly preserving HTTP status precedence:
  // 503 pause -> 403 assessment lock -> 400 invalid JSON/schema -> 404 session not found.
  let rawBody: unknown;
  let jsonParseError = false;
  try {
    rawBody = await request.json();
  } catch {
    jsonParseError = true;
  }
  const parsed = jsonParseError ? null : TutorRequestSchema.safeParse(rawBody);
  const candidateSessionId = parsed?.success ? parsed.data.sessionId : null;

  let pool: Awaited<ReturnType<typeof getDbPool>>;
  try {
    pool = await getDbPool();
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  }

  // Run independent pre-admission checks in ONE parallel Postgres wave (1 RTT instead of 4 serial RTTs)
  const [pauseResult, lockResult, prodSessionResult, activePairResult] =
    await Promise.allSettled([
      getActiveTrafficPause(pool, 'tutor'),
      assertNoActiveAssessmentLock(learner.learnerId),
      candidateSessionId
        ? getTutorSessionForLearner(candidateSessionId, learner.learnerId)
        : Promise.resolve(null),
      candidateSessionId
        ? getActiveReleasePair(pool)
        : Promise.resolve(null),
    ]);

  // 0. Check confirmed answer-disclosure traffic-pause circuit breaker FIRST
  if (pauseResult.status === 'rejected') {
    const err = pauseResult.reason;
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    if (!isMissingTableError(err)) {
      throw err;
    }
  } else if (pauseResult.value.paused) {
    await safeRecordTelemetry({
      requestId,
      traceId,
      learnerId: learner.learnerId,
      mode: 'lesson',
      provider: 'introspect_limits',
      providerStatus: 'paused_traffic',
      httpStatus: 503,
      latencyMs: Math.round(performance.now() - requestStartMs),
      redactedErrorClass: 'answer_disclosure_paused',
      retryCount: 0,
      lockOutcome: 'circuit_breaker_paused',
    });
    return buildDegradationJsonResponse(
      503,
      buildTutorDegradationPayload({
        degradationMode: 'answer_disclosure_paused',
        code: 'ANSWER_DISCLOSURE_PAUSED',
        retryAfterSeconds: 60,
      }),
      { 'X-Introspect-Request-Id': requestId }
    );
  }

  // Enforce global unassisted assessment lock across all Tutor requests (ADR-0001, ADR-0005)
  if (lockResult.status === 'rejected') {
    const err = lockResult.reason;
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  }

  const lockCheck = lockResult.value;
  if (!lockCheck.ok) {
    return NextResponse.json(lockCheck.payload, { status: 403 });
  }

  if (jsonParseError) {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  if (!parsed || !parsed.success) {
    return NextResponse.json(
      { error: 'Invalid tutor request payload', details: parsed?.error.flatten() },
      { status: 400 }
    );
  }

  const parsedBody = parsed.data as TutorRequestBody;
  const body: TutorRequestBody = isTestAdaptersEnabled()
    ? parsedBody
    : { ...parsedBody, injectWidgetFault: undefined };

  // 1. Production pinned `tutor_sessions` path (ADR-0004, ADR-0005, ADR-0006)
  if (prodSessionResult.status === 'rejected') {
    const err = prodSessionResult.reason;
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  }
  const prodSession = prodSessionResult.value;

  if (
    learner.isGuest &&
    (!prodSession ||
      prodSession.sessionKind !== 'lesson' ||
      !isGuestAllowedLessonId(prodSession.lessonId))
  ) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  if (prodSession) {
    const mode: TutorQuotaMode =
      prodSession.sessionKind === 'debrief' ? 'debrief' : 'lesson';
    const turnKind: TutorTurnKind =
      prodSession.sessionKind === 'debrief'
        ? 'debrief'
        : body.showAnotherWay
          ? 'show_another_way'
          : 'lesson_chat';

    if (activePairResult.status === 'rejected') {
      const err = activePairResult.reason;
      if (isNeonOutageError(err)) {
        return NextResponse.json(
          buildNeonOutagePayload({ operation: 'read' }),
          { status: 503, headers: { 'Retry-After': '15' } }
        );
      }
      throw err;
    }
    const activePair = activePairResult.value;
    const resolvedNamespace =
      activePair?.pineconeNamespace ?? prodSession.pinnedCorpusNamespace;

    let logicalTurnId =
      body.logicalTurnId ||
      (body.submissionId
        ? `lt_sub_${body.submissionId}`
        : `lt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`);

    // Decoupled submission <-> logical_turn_id 1-to-1 linking (retrying a missing Tutor reply
    // reuses the same logicalTurnId and NEVER re-runs the committed RPC submission!)
    if (body.submissionId) {
      try {
        const existingSub = await getProductionSubmission(prodSession.id, body.submissionId);
        if (existingSub?.logicalTurnId) {
          if (body.logicalTurnId && body.logicalTurnId !== existingSub.logicalTurnId) {
            return NextResponse.json(
              {
                error: 'Submission is already linked to a different logical Tutor turn.',
                code: 'SUBMISSION_ALREADY_LINKED',
                existingLogicalTurnId: existingSub.logicalTurnId,
              },
              { status: 409 }
            );
          }
          logicalTurnId = existingSub.logicalTurnId;
        }

        const linkRes = await linkSubmissionToLogicalTurn({
          sessionId: prodSession.id,
          submissionId: body.submissionId,
          logicalTurnId,
        });
        if (!linkRes.ok) {
          return NextResponse.json(
            {
              error:
                linkRes.reason === 'SUBMISSION_ALREADY_LINKED'
                  ? 'Submission is already linked to another logical Tutor turn.'
                  : 'Logical turn ID is already linked to another submission.',
              code: linkRes.reason,
              ...(linkRes.existingLogicalTurnId
                ? { existingLogicalTurnId: linkRes.existingLogicalTurnId }
                : {}),
            },
            { status: 409 }
          );
        }
        logicalTurnId = linkRes.logicalTurnId;
      } catch (err) {
        if (isNeonOutageError(err)) {
          return NextResponse.json(
            buildNeonOutagePayload({ operation: 'mutation' }),
            { status: 503, headers: { 'Retry-After': '15' } }
          );
        }
        throw err;
      }
    }

    let admission: Awaited<ReturnType<typeof admitTutorTurn>>;
    try {
      admission = await admitTutorTurn({
        sessionId: prodSession.id,
        learnerId: learner.learnerId,
        logicalTurnId,
        resolvedNamespace,
        submissionId: body.submissionId ?? null,
      });
    } catch (err) {
      if (isNeonOutageError(err)) {
        return NextResponse.json(
          buildNeonOutagePayload({ operation: 'mutation' }),
          { status: 503, headers: { 'Retry-After': '15' } }
        );
      }
      throw err;
    }

    if (!admission.admitted) {
      if (admission.reason === 'ASSESSMENT_LOCK_ACTIVE') {
        await safeRecordTelemetry({
          requestId,
          traceId,
          learnerId: learner.learnerId,
          mode,
          provider: 'introspect_limits',
          providerStatus: 'locked',
          httpStatus: 403,
          latencyMs: Math.round(performance.now() - requestStartMs),
          redactedErrorClass: 'assessment_lock_active',
          retryCount: 0,
          lockOutcome: 'assessment_lock_active',
        });
        return NextResponse.json(
          buildAssessmentLockErrorPayload(admission.activeAttempt),
          { status: 403 }
        );
      }
      if (admission.reason === 'LOGICAL_TURN_ALREADY_COMPLETED') {
        return NextResponse.json(
          {
            ok: true,
            idempotentReplay: true,
            code: admission.reason,
            turn: admission.existingTurn,
          },
          { status: 200 }
        );
      }
      await safeRecordTelemetry({
        requestId,
        traceId,
        learnerId: learner.learnerId,
        mode,
        provider: 'introspect_limits',
        providerStatus: 'locked',
        httpStatus: 409,
        latencyMs: Math.round(performance.now() - requestStartMs),
        redactedErrorClass: 'turn_lock_conflict',
        retryCount: 0,
        lockOutcome: 'turn_lock_conflict',
      });
      return NextResponse.json(
        {
          error: 'A tutor turn is already in progress for this learner.',
          code: 'TURN_LOCK_CONFLICT',
          runningTurnId: admission.existingTurn.id,
        },
        { status: 409 }
      );
    }

    const turn = admission.turn;

    // 2. Atomic rolling quota & pre-spend cash/token reservation BEFORE provider attempt
    let activeReservationId: string | null = null;
    try {
      const budgetRes = await reserveTutorAttemptBudget({
        learnerId: learner.learnerId,
        mode,
        sessionId: prodSession.id,
        turnId: turn.id,
        logicalTurnId: turn.logicalTurnId,
        attemptNumber: 1,
        pool,
      });

      if (!budgetRes.allowed) {
        await finalizeTutorTurnFenced({
          turnId: turn.id,
          sessionId: prodSession.id,
          learnerId: learner.learnerId,
          logicalTurnId: turn.logicalTurnId,
          expectedGeneration: turn.generation,
          status: 'failed',
          finishReason: budgetRes.reason.toLowerCase(),
          inputTokens: null,
          completionTokens: null,
          cachedTokens: null,
          userMessageText: null,
          assistantMessageText: null,
        }).catch(() => {});

        const httpStatus = quotaRejectionToHttpStatus(budgetRes.reason);
        await safeRecordTelemetry({
          requestId,
          traceId,
          learnerId: learner.learnerId,
          mode,
          provider: 'introspect_limits',
          providerStatus: 'quota_rejected',
          httpStatus,
          latencyMs: Math.round(performance.now() - requestStartMs),
          redactedErrorClass: budgetRes.reason.toLowerCase(),
          retryCount: 0,
          lockOutcome: budgetRes.reason.toLowerCase(),
        });

        if (budgetRes.reason === 'IN_FLIGHT_TURN_EXCEEDED') {
          return NextResponse.json(
            {
              error: 'A tutor turn is already in progress for this learner.',
              code: 'TURN_LOCK_CONFLICT',
            },
            { status: 409 }
          );
        }

        return buildDegradationJsonResponse(
          httpStatus === 503 ? 503 : 429,
          buildTutorDegradationPayload({
            degradationMode: quotaReasonToDegradationMode(budgetRes.reason),
            code: budgetRes.reason,
            retryAfterSeconds: budgetRes.retryAfterSeconds,
            message: budgetRes.message,
          }),
          { 'X-Introspect-Request-Id': requestId }
        );
      }

      activeReservationId = budgetRes.reservation.id;
    } catch (err) {
      if (!isMissingTableError(err)) {
        await finalizeTutorTurnFenced({
          turnId: turn.id,
          sessionId: prodSession.id,
          learnerId: learner.learnerId,
          logicalTurnId: turn.logicalTurnId,
          expectedGeneration: turn.generation,
          status: 'failed',
          finishReason: 'reservation_error',
          inputTokens: null,
          completionTokens: null,
          cachedTokens: null,
          userMessageText: null,
          assistantMessageText: null,
        }).catch(() => {});

        if (isNeonOutageError(err)) {
          return NextResponse.json(
            buildNeonOutagePayload({ operation: 'mutation' }),
            { status: 503, headers: { 'Retry-After': '15' } }
          );
        }
        throw err;
      }
    }

    // 3. Prepare per-turn runtime context with atomic pre-output retry budget reservation
    const turnCtx: TutorTurnRuntimeContext = createTutorTurnRuntimeContext({
      requestId,
      traceId,
      startedAtMs: getServerClock().nowMs(),
      reserveRetryBudget: async (retryInfo) => {
        if (!activeReservationId) {
          return { allowed: true };
        }
        const prevOutcome =
          retryInfo.errorClass === 'http_429' || retryInfo.errorClass === 'http_5xx'
            ? 'released'
            : 'ceiling_retained';
        const nextBudget = await reserveTutorAttemptBudget({
          learnerId: learner.learnerId,
          mode,
          sessionId: prodSession.id,
          turnId: turn.id,
          logicalTurnId: turn.logicalTurnId,
          attemptNumber: retryInfo.attemptNumber,
          releasePreviousReservationId: activeReservationId,
          previousReservationOutcome: prevOutcome,
          pool,
        });
        if (!nextBudget.allowed) {
          return { allowed: false, reason: nextBudget.reason };
        }
        activeReservationId = nextBudget.reservation.id;
        return { allowed: true, reservationId: nextBudget.reservation.id };
      },
    });

    let settledAndLogged = false;
    let observedTurnStatus: DataTurnStatusPayload | null = null;
    let firstVisibleWordPerfMs: number | null = null;

    const observeVisibleWord = (chunk: UIMessageChunk) => {
      if (firstVisibleWordPerfMs === null && isFirstVisibleWordChunk(chunk)) {
        firstVisibleWordPerfMs = performance.now();
      }
    };

    const settleAndLogOnce = async (finalState: {
      providerStatus: string;
      httpStatus: number | null;
      errorClass: string | null;
      abortedBeforeSend?: boolean;
      lockOutcome?: string;
    }) => {
      if (settledAndLogged) return;
      settledAndLogged = true;

      const usage = getVerifiedTutorAttemptUsage(turnCtx);
      const inputTokens = usage?.inputTokens ?? null;
      const completionTokens = usage?.completionTokens ?? null;
      const cachedTokens = usage?.cachedTokens ?? null;
      const costMicrousd = usage ? computeLithosAttemptCostMicrousd(usage) : null;

      if (activeReservationId) {
        try {
          if (usage && costMicrousd !== null) {
            await settleSpendReservation({
              reservationId: activeReservationId,
              outcome: {
                status: 'settled',
                actualCompletionTokens: usage.completionTokens,
                actualCostMicrousd: costMicrousd,
              },
              pool,
            });
          } else if (
            finalState.abortedBeforeSend ||
            !turnCtx.providerAttempted ||
            (!turnCtx.usage.receivedSuccessfulResponse &&
              turnCtx.lastHttpStatus !== null &&
              turnCtx.lastHttpStatus >= 400)
          ) {
            await settleSpendReservation({
              reservationId: activeReservationId,
              outcome: { status: 'released' },
              pool,
            });
          } else {
            // Provider/stream terminated with UNKNOWN usage -> retain full reservation ceiling!
            await settleSpendReservation({
              reservationId: activeReservationId,
              outcome: { status: 'ceiling_retained' },
              pool,
            });
          }
        } catch {
          // ignore secondary settlement error
        }
      }

      const latencyMs = Math.max(0, Math.round(performance.now() - requestStartMs));
      const ttftMs =
        firstVisibleWordPerfMs !== null
          ? Math.min(latencyMs, Math.max(0, Math.round(firstVisibleWordPerfMs - requestStartMs)))
          : observedTurnStatus?.ttftMs !== undefined && observedTurnStatus.ttftMs !== null
            ? Math.min(latencyMs, Math.max(0, Math.round(observedTurnStatus.ttftMs)))
            : null;

      await safeRecordTelemetry({
        requestId,
        traceId: turnCtx.lastTraceresponse || traceId,
        learnerId: learner.learnerId,
        mode,
        provider: 'lithosai',
        providerStatus: finalState.providerStatus,
        httpStatus: finalState.httpStatus ?? turnCtx.lastHttpStatus,
        ttftMs,
        latencyMs,
        inputTokens,
        completionTokens,
        cachedTokens,
        costMicrousd,
        redactedErrorClass: finalState.errorClass ?? turnCtx.lastErrorClass,
        retryCount: turnCtx.retriesAttempted,
        lockOutcome: finalState.lockOutcome ?? 'admitted',
      });

      await Promise.all([
        evaluateTutorFailureRateAlert({ pool }).catch(() => {}),
        finalState.providerStatus === 'error' || finalState.providerStatus === 'unavailable'
          ? evaluateDependencyOutageAlert({ provider: 'lithosai', pool }).catch(() => {})
          : Promise.resolve(),
      ]);
    };

    try {
      const rawStream = await runWithTutorTurnContext(turnCtx, () =>
        runProductionTutorTurn({
          sessionId: prodSession.id,
          learnerId: learner.learnerId,
          turn,
          turnKind,
          requestBody: body,
          abortSignal: request.signal,
          requestStartMs,
          existingSession: prodSession,
          activeReleasePair: activePair,
        })
      );

      // Peek pre-output control chunks so an upstream LithosAI outage before first public
      // output returns a clean HTTP 503 degradation JSON instead of a 200 broken stream.
      const reader = rawStream.getReader();
      const bufferedChunks: UIMessageChunk[] = [];
      let streamDone = false;

      while (true) {
        const { done, value } = await reader.read();
        if (done) {
          streamDone = true;
          break;
        }
        observeVisibleWord(value);
        const statusChunk = extractTurnStatusChunk(value);
        if (statusChunk) {
          observedTurnStatus = statusChunk;
        }
        if (isErrorChunk(value) && turnCtx.providerFailure && !turnCtx.hasPublicOutput) {
          await reader.cancel().catch(() => {});
          await finalizeTutorTurnFenced({
            turnId: turn.id,
            sessionId: prodSession.id,
            learnerId: learner.learnerId,
            logicalTurnId: turn.logicalTurnId,
            expectedGeneration: turn.generation,
            status: 'failed',
            finishReason: turnCtx.providerFailure.errorClass,
            inputTokens: null,
            completionTokens: null,
            cachedTokens: null,
            userMessageText: null,
            assistantMessageText: null,
          }).catch(() => {});

          await settleAndLogOnce({
            providerStatus: 'unavailable',
            httpStatus: turnCtx.providerFailure.httpStatus ?? 503,
            errorClass: turnCtx.providerFailure.errorClass,
          });

          return buildDegradationJsonResponse(
            503,
            buildTutorDegradationPayload({
              degradationMode: 'lithosai_unavailable',
              code: 'LITHOSAI_UNAVAILABLE',
              retryAfterSeconds: turnCtx.providerFailure.retryAfterSeconds ?? 15,
            }),
            {
              'X-Introspect-Request-Id': requestId,
              'X-Introspect-Turn-Id': turn.id,
            }
          );
        }

        bufferedChunks.push(value);
        if (!isPreOutputControlChunk(value)) {
          break;
        }
      }

      if (streamDone && turnCtx.providerFailure && !turnCtx.hasPublicOutput) {
        await settleAndLogOnce({
          providerStatus: 'unavailable',
          httpStatus: turnCtx.providerFailure.httpStatus ?? 503,
          errorClass: turnCtx.providerFailure.errorClass,
        });
        return buildDegradationJsonResponse(
          503,
          buildTutorDegradationPayload({
            degradationMode: 'lithosai_unavailable',
            code: 'LITHOSAI_UNAVAILABLE',
            retryAfterSeconds: turnCtx.providerFailure.retryAfterSeconds ?? 15,
          }),
          {
            'X-Introspect-Request-Id': requestId,
            'X-Introspect-Turn-Id': turn.id,
          }
        );
      }

      // Wrap stream to replay peeked chunks, track usage, and settle reservation before close!
      let bufferIdx = 0;
      const wrappedStream = new ReadableStream<UIMessageChunk>({
        async pull(controller) {
          if (bufferIdx < bufferedChunks.length) {
            const chunk = bufferedChunks[bufferIdx++];
            controller.enqueue(chunk);
            if (streamDone && bufferIdx >= bufferedChunks.length) {
              await settleAndLogOnce({
                providerStatus:
                  observedTurnStatus?.status === 'incomplete_empty'
                    ? 'incomplete_empty'
                    : observedTurnStatus?.status === 'completed' ||
                        observedTurnStatus?.status === 'incomplete_length'
                      ? 'ok'
                      : 'stopped',
                httpStatus: turnCtx.lastHttpStatus ?? 200,
                errorClass: null,
              });
              controller.close();
            }
            return;
          }

          if (streamDone) {
            await settleAndLogOnce({
              providerStatus: observedTurnStatus?.status === 'completed' ? 'ok' : 'stopped',
              httpStatus: turnCtx.lastHttpStatus ?? 200,
              errorClass: null,
            });
            controller.close();
            return;
          }

          try {
            const { done, value } = await reader.read();
            if (done) {
              streamDone = true;
              const finalStatus =
                observedTurnStatus?.status === 'completed' ||
                observedTurnStatus?.status === 'incomplete_length'
                  ? 'ok'
                  : observedTurnStatus?.status === 'incomplete_empty'
                    ? 'incomplete_empty'
                    : turnCtx.providerFailure
                      ? 'error'
                      : 'stopped';
              await settleAndLogOnce({
                providerStatus: finalStatus,
                httpStatus: turnCtx.lastHttpStatus ?? 200,
                errorClass: turnCtx.providerFailure?.errorClass ?? null,
              });
              controller.close();
              return;
            }
            observeVisibleWord(value);
            const statusChunk = extractTurnStatusChunk(value);
            if (statusChunk) {
              observedTurnStatus = statusChunk;
            }
            if ((value as { type?: string }).type === 'text-delta' || (value as { type?: string }).type === 'data-a2ui') {
              turnCtx.hasPublicOutput = true;
            }
            controller.enqueue(value);
          } catch (err) {
            await settleAndLogOnce({
              providerStatus: 'error',
              httpStatus: turnCtx.lastHttpStatus ?? 503,
              errorClass: normalizeRedactedErrorClass(err),
            });
            controller.error(err);
          }
        },
        async cancel(reason) {
          await reader.cancel(reason).catch(() => {});
          await settleAndLogOnce({
            providerStatus: 'stopped',
            httpStatus: turnCtx.lastHttpStatus,
            errorClass: 'client_cancelled',
            abortedBeforeSend: !turnCtx.providerAttempted,
          });
        },
      });

      // Measure real non-model server preparation up to the first outbound provider
      // dispatch so pre-output stream peeking (for clean 503 outage responses) does
      // not count upstream LithosAI network/reasoning wait or retry backoff (#39/#49).
      const serverOverheadEndMs =
        turnCtx.firstProviderDispatchPerfMs ?? performance.now();
      const serverOverheadMs = Math.max(
        0,
        Math.round(serverOverheadEndMs - requestStartMs)
      );

      const resolvedEffortHeader = resolveTutorReasoningEffort(
        turnCtx.effectiveTurnKind ?? turnKind
      );

      return createUIMessageStreamResponse({
        stream: wrappedStream,
        headers: {
          'X-Introspect-Request-Id': requestId,
          'X-Introspect-Turn-Id': turn.id,
          'X-Introspect-Logical-Turn-Id': turn.logicalTurnId,
          'X-Introspect-Turn-Generation': String(turn.generation),
          'X-Introspect-Model': LITHOSAI_MODEL_ID,
          'X-Introspect-Reasoning-Effort': resolvedEffortHeader,
          'X-Introspect-Tool-Choice': LITHOSAI_TOOL_CHOICE,
          'X-Introspect-Server-Overhead-Ms': String(serverOverheadMs),
          'X-Introspect-Region': process.env.VERCEL_REGION || 'local',
        },
      });
    } catch (err) {
      console.error(
        '[api/tutor] production turn setup error:',
        normalizeRedactedErrorClass(err)
      );
      await finalizeTutorTurnFenced({
        turnId: turn.id,
        sessionId: prodSession.id,
        learnerId: learner.learnerId,
        logicalTurnId: turn.logicalTurnId,
        expectedGeneration: turn.generation,
        status: 'failed',
        finishReason: 'setup_error',
        inputTokens: null,
        completionTokens: null,
        cachedTokens: null,
        userMessageText: null,
        assistantMessageText: null,
      }).catch(() => {});

      await settleAndLogOnce({
        providerStatus: 'error',
        httpStatus: turnCtx.providerFailure?.httpStatus ?? 503,
        errorClass: normalizeRedactedErrorClass(err),
        abortedBeforeSend: !turnCtx.providerAttempted,
      });

      if (isNeonOutageError(err)) {
        return NextResponse.json(
          buildNeonOutagePayload({ operation: 'mutation' }),
          { status: 503, headers: { 'Retry-After': '15' } }
        );
      }

      if (turnCtx.providerFailure) {
        return buildDegradationJsonResponse(
          503,
          buildTutorDegradationPayload({
            degradationMode: 'lithosai_unavailable',
            code: 'LITHOSAI_UNAVAILABLE',
            retryAfterSeconds: turnCtx.providerFailure.retryAfterSeconds ?? 15,
          }),
          { 'X-Introspect-Request-Id': requestId }
        );
      }

      return NextResponse.json(
        { error: 'Failed to start tutor turn' },
        { status: 500 }
      );
    }
  }

  // 2. Legacy prototype `lesson_workspace_sessions` fallback (test/dev adapters only)
  if (!isTestAdaptersEnabled()) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  let legacySession: Awaited<ReturnType<typeof getSessionForUser>>;
  try {
    legacySession = await getSessionForUser(body.sessionId, learner.learnerId);
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    throw err;
  }

  if (!legacySession) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  if (body.submissionId) {
    const existingSub = await findSubmission(body.sessionId, body.submissionId);
    if (existingSub) {
      return NextResponse.json(
        {
          ok: true,
          idempotentReplay: true,
          submissionId: body.submissionId,
          result: JSON.parse(existingSub.responseJson),
        },
        { status: 200 }
      );
    }
  }

  const turnId = `turn_${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`;
  const locked = await acquireTurnLock(body.sessionId, learner.learnerId, turnId);
  if (!locked) {
    return NextResponse.json(
      {
        error: 'A tutor turn is already in progress for this session.',
        code: 'TURN_LOCK_CONFLICT',
      },
      { status: 409 }
    );
  }

  try {
    const stream = await runTutorTurn({
      sessionId: body.sessionId,
      learnerId: learner.learnerId,
      turnId,
      requestBody: body,
      abortSignal: request.signal,
      requestStartMs,
    });

    return createUIMessageStreamResponse({
      stream,
      headers: {
        'X-Introspect-Request-Id': requestId,
        'X-Introspect-Turn-Id': turnId,
        'X-Introspect-Region': process.env.VERCEL_REGION || 'local',
      },
    });
  } catch (err) {
    console.error('[api/tutor] setup error:', normalizeRedactedErrorClass(err));
    await releaseTurnLockOnly(body.sessionId, turnId).catch(() => {});
    return NextResponse.json(
      { error: 'Failed to start tutor turn' },
      { status: 500 }
    );
  }
}
