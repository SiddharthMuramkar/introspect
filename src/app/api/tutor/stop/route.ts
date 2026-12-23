import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import { abortActiveTurnInProcess } from '@/lib/ai/tutor-turn-engine';
import {
  getTutorSessionForLearner,
  stopRunningTutorTurn,
} from '@/lib/db/tutor-sessions';

export const dynamic = 'force-dynamic';

const StopTurnSchema = z
  .object({
    sessionId: z.string().min(1).max(120),
    turnId: z.string().min(1).max(120).optional(),
  })
  .strict();

/**
 * Atomically marks the active running turn `stopped` and bumps its generation
 * counter under the learner row lock so any in-flight/stalled worker is fenced
 * and cannot commit late messages or progress (ADR-0005).
 */
export async function POST(request: Request) {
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

  const parsed = StopTurnSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid stop request payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const { sessionId, turnId } = parsed.data;
  const session = await getTutorSessionForLearner(sessionId, learner.learnerId);
  if (!session) {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }

  try {
    const stopped = await stopRunningTutorTurn({
      sessionId: session.id,
      learnerId: learner.learnerId,
      turnId,
    });

    if (stopped) {
      abortActiveTurnInProcess(stopped.id);
      return NextResponse.json({
        ok: true,
        stopped: true,
        turnId: stopped.id,
        logicalTurnId: stopped.logicalTurnId,
        generation: stopped.generation,
        status: stopped.status,
      });
    }

    return NextResponse.json({
      ok: true,
      stopped: false,
    });
  } catch (err) {
    console.error('[api/tutor/stop] POST error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to stop turn' },
      { status: 500 }
    );
  }
}
