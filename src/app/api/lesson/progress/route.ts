import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import { getLessonProgress } from '@/lib/db/tutor-sessions';
import { applyLessonProgressActionForLearner } from '@/lib/lesson/session-service';

export const dynamic = 'force-dynamic';

const ProgressActionSchema = z.discriminatedUnion('action', [
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('advance_beat'),
      beatIndex: z.number().int().min(0).max(50).optional(),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('skip_beat'),
      beatIndex: z.number().int().min(0).max(50).optional(),
      reason: z.string().max(400).optional(),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('add_followup'),
      beatIndex: z.number().int().min(0).max(50).optional(),
      note: z.string().trim().min(1).max(600),
    })
    .strict(),
  z
    .object({
      sessionId: z.string().min(1).max(120),
      action: z.literal('complete_lesson'),
    })
    .strict(),
]);

export async function GET(request: Request) {
  const learner = await resolveAuthenticatedLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const url = new URL(request.url);
  const lessonId = url.searchParams.get('lessonId')?.trim();
  if (!lessonId) {
    return NextResponse.json({ error: 'lessonId query parameter is required' }, { status: 400 });
  }

  const progress = await getLessonProgress(learner.learnerId, lessonId);
  if (!progress) {
    return NextResponse.json({ error: 'Lesson progress not found' }, { status: 404 });
  }

  return NextResponse.json({ ok: true, progress });
}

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

  const parsed = ProgressActionSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid progress action payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const data = parsed.data;
  const mutation =
    data.action === 'advance_beat'
      ? { action: 'advance_beat' as const, beatIndex: data.beatIndex }
      : data.action === 'skip_beat'
        ? { action: 'skip_beat' as const, beatIndex: data.beatIndex, reason: data.reason }
        : data.action === 'add_followup'
          ? { action: 'add_followup' as const, beatIndex: data.beatIndex, note: data.note }
          : { action: 'complete_lesson' as const };

  try {
    const result = await applyLessonProgressActionForLearner({
      sessionId: data.sessionId,
      learnerId: learner.learnerId,
      mutation,
    });

    if (!result.ok) {
      const status =
        result.code === 'SESSION_NOT_FOUND'
          ? 404
          : result.code === 'FENCED'
            ? 409
            : 400;
      return NextResponse.json({ error: result.error, code: result.code }, { status });
    }

    return NextResponse.json({ ok: true, progress: result.progress });
  } catch (err) {
    console.error('[api/lesson/progress] POST error:', err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to update lesson progress' },
      { status: 500 }
    );
  }
}
