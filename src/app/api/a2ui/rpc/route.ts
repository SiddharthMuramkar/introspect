import { NextResponse } from 'next/server';
import { z } from 'zod';
import { GUEST_LESSON_ID } from '@/lib/auth/guest';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveLearnerOrGuest } from '@/lib/auth/session';
import { getServerClock, isTestAdaptersEnabled } from '@/lib/testing/adapters';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';
import type {
  ConceptCheckGradingResult,
  RpcResponse,
  SimulationRunResult,
} from '@/lib/contracts';
import {
  RpcValidationError,
  executeDeterministicRpcHandler,
} from '@/lib/a2ui/rpc-handlers';
import {
  applyRpcResultToSurface,
  extractSurfaceState,
} from '@/lib/a2ui/server-compiler';
import {
  type AtomicSurfaceRpcResult,
  executeAtomicSurfaceRpc,
} from '@/lib/a2ui/surface-store';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import {
  findSubmission,
  getSessionForUser,
  getSurfaceRow,
  logTelemetry,
  recordSubmission,
  updateSurfaceForce,
} from '@/lib/db/store';
import {
  DEFAULT_SIMULATION_CONFIG,
  normalizeSimulationConfig,
  runHookLifecycleSimulation,
} from '@/lib/lesson/lesson-1-3-blueprint';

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
  ]),
  args: z.record(z.string(), z.unknown()).default({}),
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

  const { sessionId, surfaceId, submissionId, fn, args } = parsed.data;

  // 1. Production `tutor_sessions` + atomic `surfaces` & `submissions` path
  //    Active-assessment lock presence is checked inside the initial probe query so
  //    unlocked RPCs skip the standalone lock round trip while preserving exact
  //    403-before-404 precedence and overdue mock lazy-expiry when an attempt is active.
  try {
    const runAtomicRpc = () =>
      executeAtomicSurfaceRpc({
        sessionId,
        learnerId: learner.learnerId,
        surfaceId,
        submissionId,
        fn,
        args,
        startedAtMs: t0,
        ...(learner.isGuest ? { allowedLessonId: GUEST_LESSON_ID } : {}),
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
      } catch (err) {
        if (isNeonOutageError(err)) {
          return NextResponse.json(
            buildNeonOutagePayload({ operation: 'ownership_check' }),
            { status: 503, headers: { 'Retry-After': '15' } }
          );
        }
        throw err;
      }
      if (!lockCheck.ok) {
        return NextResponse.json(lockCheck.payload, { status: 403 });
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
    if (outcome.kind === 'not_found') {
      return NextResponse.json({ error: outcome.error }, { status: 404 });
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
    if (outcome.kind !== 'session_not_found') {
      return NextResponse.json(outcome.response, { status: 200 });
    }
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

  // 2. Legacy prototype `lesson_workspace_sessions` fallback (test/dev adapters only; never for guests)
  if (learner.isGuest || !isTestAdaptersEnabled()) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }
  const region = process.env.VERCEL_REGION || 'local';
  const session = await getSessionForUser(sessionId, learner.learnerId);
  if (!session) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  if (fn !== 'stepSimulation' && fn !== 'checkConceptAnswer') {
    return NextResponse.json(
      { error: `RPC fn "${fn}" is only supported on production tutor_sessions` },
      { status: 400 }
    );
  }

  const existingSubmission = await findSubmission(sessionId, submissionId);
  if (existingSubmission) {
    const cached = JSON.parse(existingSubmission.responseJson) as RpcResponse;
    return NextResponse.json({
      ...cached,
      idempotentReplay: true,
      rpcMs: Math.round(performance.now() - t0),
    } satisfies RpcResponse);
  }

  const surfaceRow = await getSurfaceRow(sessionId, surfaceId);
  if (!surfaceRow) {
    return NextResponse.json({ error: `Surface "${surfaceId}" not found` }, { status: 404 });
  }

  try {
    let result: SimulationRunResult | ConceptCheckGradingResult;
    let nextCreateSurfaceMessage: Record<string, unknown>;
    let telemetryMeta: Record<string, unknown> = { fn, surfaceId, submissionId };

    if (fn === 'stepSimulation') {
      if (surfaceRow.widgetKind !== 'simulation_lab') {
        return NextResponse.json(
          { error: `Surface "${surfaceId}" is not a simulation_lab` },
          { status: 400 }
        );
      }

      const currentState = extractSurfaceState(surfaceRow.createSurfaceMessage);
      const existingConfig = normalizeSimulationConfig(
        currentState.config ?? DEFAULT_SIMULATION_CONFIG
      );
      const prevRunCount =
        currentState.lastRun &&
        typeof currentState.lastRun === 'object' &&
        typeof (currentState.lastRun as Record<string, unknown>).runCount === 'number'
          ? Number((currentState.lastRun as Record<string, unknown>).runCount)
          : 0;

      const configInput =
        args.config && typeof args.config === 'object' ? args.config : args;
      const mergedConfig = normalizeSimulationConfig(configInput, existingConfig);
      const simResult = runHookLifecycleSimulation(mergedConfig, submissionId, prevRunCount);

      result = simResult;
      nextCreateSurfaceMessage = applyRpcResultToSurface(
        surfaceRow.createSurfaceMessage,
        'simulation_lab',
        simResult,
        { config: mergedConfig }
      );
      telemetryMeta = {
        ...telemetryMeta,
        passed: simResult.passed,
        score: simResult.score,
        maxScore: simResult.maxScore,
        runCount: simResult.runCount,
      };
    } else {
      if (surfaceRow.widgetKind !== 'concept_check') {
        return NextResponse.json(
          { error: `Surface "${surfaceId}" is not a concept_check` },
          { status: 400 }
        );
      }

      const selectedOptionId =
        typeof args.selectedOptionId === 'string'
          ? args.selectedOptionId.trim()
          : typeof args.optionId === 'string'
            ? args.optionId.trim()
            : '';
      if (!selectedOptionId) {
        return NextResponse.json(
          { error: 'args.selectedOptionId is required for checkConceptAnswer' },
          { status: 400 }
        );
      }

      const secrets = surfaceRow.serverSecrets;
      if (
        !secrets ||
        typeof secrets.correctOptionId !== 'string' ||
        typeof secrets.rationale !== 'string'
      ) {
        return NextResponse.json(
          { error: 'ConceptCheck server grading key is missing' },
          { status: 500 }
        );
      }

      const citationIndices = Array.isArray(secrets.citationIndices)
        ? secrets.citationIndices.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : [];

      const gradingResult: ConceptCheckGradingResult = {
        submissionId,
        selectedOptionId,
        isCorrect: selectedOptionId === secrets.correctOptionId,
        correctOptionId: secrets.correctOptionId,
        rationale: secrets.rationale,
        citationIndices,
        excludedFromMastery: true,
        scoredAt: getServerClock().now().toISOString(),
      };

      result = gradingResult;
      nextCreateSurfaceMessage = applyRpcResultToSurface(
        surfaceRow.createSurfaceMessage,
        'concept_check',
        gradingResult
      );
      telemetryMeta = {
        ...telemetryMeta,
        isCorrect: gradingResult.isCorrect,
        selectedOptionId,
      };
    }

    const updatedSurface = await updateSurfaceForce(
      sessionId,
      surfaceId,
      JSON.stringify(nextCreateSurfaceMessage)
    );
    if (!updatedSurface) {
      return NextResponse.json(
        { error: `Failed to persist surface "${surfaceId}"` },
        { status: 500 }
      );
    }

    const rpcMs = Math.round(performance.now() - t0);
    const responsePayload: RpcResponse = {
      ok: true,
      idempotentReplay: false,
      rpcMs,
      revision: updatedSurface.revision,
      submissionId,
      surfaceId,
      fn,
      result,
      surface: updatedSurface,
    };

    const recorded = await recordSubmission({
      sessionId,
      submissionId,
      surfaceId,
      kind: fn,
      requestJson: JSON.stringify(parsed.data),
      responseJson: JSON.stringify(responsePayload),
    });

    if (!recorded.inserted) {
      const winner = JSON.parse(recorded.row.responseJson) as RpcResponse;
      return NextResponse.json({
        ...winner,
        idempotentReplay: true,
        rpcMs: Math.round(performance.now() - t0),
      } satisfies RpcResponse);
    }

    await logTelemetry(sessionId, {
      eventType: 'rpc',
      rpcMs,
      totalMs: rpcMs,
      promptTokens: 0,
      completionTokens: 0,
      region,
      meta: telemetryMeta,
    });

    return NextResponse.json(responsePayload);
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error('[api/a2ui/rpc] error:', normalizeRedactedErrorClass(err));
    return NextResponse.json(
      { error: 'RPC execution failed' },
      { status: 500 }
    );
  }
}
