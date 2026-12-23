import crypto from 'node:crypto';
import { createUIMessageStreamResponse } from 'ai';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import type { TutorRequestBody } from '@/lib/contracts';
import { runTutorTurn } from '@/lib/ai/tutor-agent';
import {
  acquireTurnLock,
  findSubmission,
  getSessionForUser,
  releaseTurnLockOnly,
} from '@/lib/db/store';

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
    'simulation_lab',
    'concept_check',
    'config_inspector',
    'architecture_diagram',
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

  const session = await getSessionForUser(body.sessionId, learner.learnerId);
  if (!session) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  // Idempotent checkpoint deduplication when submissionId is already recorded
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
