import crypto from 'node:crypto';
import { createUIMessageStreamResponse } from 'ai';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import {
  getProductionSubmission,
  linkSubmissionToLogicalTurn,
} from '@/lib/a2ui/surface-store';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import { getActiveReleasePair } from '@/lib/content/projections';
import type { TutorRequestBody } from '@/lib/contracts';
import { runTutorTurn } from '@/lib/ai/tutor-agent';
import { runProductionTutorTurn } from '@/lib/ai/tutor-turn-engine';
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
 * Zod strips unknown properties (including any legacy reasoningEffort/modelVariant keys)
 * so Tutor inference remains permanently locked to LithosAI Base 1214 / max / auto (ADR-0006).
 */
const TutorRequestSchema = z.object({
  sessionId: z.string().min(1).max(120),
  messages: z.array(z.any()).default([]),
  logicalTurnId: z.string().min(1).max(120).optional(),
  retry: z.boolean().optional(),
  submissionId: z.string().min(1).max(120).optional(),
  widgetEvent: WidgetActionEventSchema.optional(),
  surfaceProjections: z.array(SurfaceProjectionSchema).optional(),
  injectWidgetFault: z.enum(['retry_then_succeed', 'force_fallback']).optional(),
});

export async function POST(request: Request) {
  const requestStartMs = performance.now();
  const learner = await resolveAuthenticatedLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  // Enforce global unassisted assessment lock across all Tutor requests (ADR-0001, ADR-0005)
  const lockCheck = await assertNoActiveAssessmentLock(learner.learnerId);
  if (!lockCheck.ok) {
    return NextResponse.json(lockCheck.payload, { status: 403 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = TutorRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid tutor request payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const body = parsed.data as TutorRequestBody;

  // 1. Production pinned `tutor_sessions` path (ADR-0004, ADR-0005, ADR-0006)
  const prodSession = await getTutorSessionForLearner(body.sessionId, learner.learnerId);
  if (prodSession) {
    const pool = await getDbPool();
    const activePair = await getActiveReleasePair(pool);
    const resolvedNamespace =
      activePair?.pineconeNamespace ?? prodSession.pinnedCorpusNamespace;

    let logicalTurnId =
      body.logicalTurnId ||
      (body.submissionId ? `lt_sub_${body.submissionId}` : `lt_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`);

    // Decoupled submission <-> logical_turn_id 1-to-1 linking (retrying a missing Tutor reply
    // reuses the same logicalTurnId and NEVER re-runs the committed RPC submission!)
    if (body.submissionId) {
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
    }

    const admission = await admitTutorTurn({
      sessionId: prodSession.id,
      learnerId: learner.learnerId,
      logicalTurnId,
      resolvedNamespace,
      submissionId: body.submissionId ?? null,
    });

    if (!admission.admitted) {
      if (admission.reason === 'ASSESSMENT_LOCK_ACTIVE') {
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

    try {
      const stream = await runProductionTutorTurn({
        sessionId: prodSession.id,
        learnerId: learner.learnerId,
        turn,
        requestBody: body,
        abortSignal: request.signal,
        requestStartMs,
      });

      return createUIMessageStreamResponse({
        stream,
        headers: {
          'X-Introspect-Turn-Id': turn.id,
          'X-Introspect-Logical-Turn-Id': turn.logicalTurnId,
          'X-Introspect-Turn-Generation': String(turn.generation),
          'X-Introspect-Region': process.env.VERCEL_REGION || 'local',
        },
      });
    } catch (err) {
      console.error('[api/tutor] production turn setup error:', err);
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
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Failed to start tutor turn' },
        { status: 500 }
      );
    }
  }

  // 2. Legacy prototype `lesson_workspace_sessions` fallback (keeps foundation tests & prototype green)
  const legacySession = await getSessionForUser(body.sessionId, learner.learnerId);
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
        'X-Introspect-Turn-Id': turnId,
        'X-Introspect-Region': process.env.VERCEL_REGION || 'local',
      },
    });
  } catch (err) {
    console.error('[api/tutor] setup error:', err);
    await releaseTurnLockOnly(body.sessionId, turnId).catch(() => {});
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to start tutor turn' },
      { status: 500 }
    );
  }
}
