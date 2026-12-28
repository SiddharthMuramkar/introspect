import { NextResponse } from 'next/server';
import { z } from 'zod';
import { GUEST_LESSON_ID } from '@/lib/auth/guest';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveLearnerOrGuest } from '@/lib/auth/session';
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
  type AtomicSurfaceRpcResult,
  executeAtomicSurfaceRpc,
} from '@/lib/a2ui/surface-store';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';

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
  } = parsed.data;

  // Production `tutor_sessions` + atomic `surfaces` & `submissions` path
  // Active-assessment lock presence is checked inside the initial probe query so
  // unlocked RPCs skip the standalone lock round trip while preserving exact
  // 403-before-404 precedence and overdue mock lazy-expiry when an attempt is active.
  try {
    const isDryRunValidation =
      fn === 'validateConfig' && args.dryRun === true && args.action !== 'reset';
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
        ...(learner.isGuest ? { allowedLessonId: GUEST_LESSON_ID } : {}),
        ...(expectedAuthoredContentSha256 !== undefined
          ? { expectedAuthoredContentSha256 }
          : {}),
        ...(expectedContentReleaseId !== undefined
          ? { expectedContentReleaseId }
          : {}),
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
    if (outcome.kind === 'not_found' || outcome.kind === 'session_not_found') {
      return NextResponse.json(
        { error: outcome.kind === 'not_found' ? outcome.error : 'Session not found' },
        { status: 404 }
      );
    }
    if (outcome.kind === 'stale_surface_conflict') {
      return NextResponse.json(
        {
          error: 'surface_stale_conflict',
          surfaceId,
          surface: outcome.currentSurface,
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
    return NextResponse.json(outcome.response, { status: 200 });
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
