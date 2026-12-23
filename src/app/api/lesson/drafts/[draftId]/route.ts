import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import {
  deleteLearnerDraftById,
  getLearnerDraftById,
  patchLearnerDraftById,
} from '@/lib/db/learners';

export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PatchDraftSchema = z.object({
  payload: z.record(z.string(), z.unknown()),
});

export async function GET(
  request: Request,
  context: { params: Promise<{ draftId: string }> }
) {
  const learner = await resolveAuthenticatedLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { draftId } = await context.params;
  if (!UUID_RE.test(draftId)) {
    return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
  }

  const draft = await getLearnerDraftById(draftId, learner.learnerId);
  if (!draft) {
    return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
  }

  return NextResponse.json({ draft });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ draftId: string }> }
) {
  const learner = await resolveAuthenticatedLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { draftId } = await context.params;
  if (!UUID_RE.test(draftId)) {
    return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = PatchDraftSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid draft patch', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const updated = await patchLearnerDraftById({
    draftId,
    learnerId: learner.learnerId,
    payload: parsed.data.payload,
  });
  if (!updated) {
    return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
  }

  return NextResponse.json({ ok: true, draft: updated });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ draftId: string }> }
) {
  const learner = await resolveAuthenticatedLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { draftId } = await context.params;
  if (!UUID_RE.test(draftId)) {
    return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
  }

  const deleted = await deleteLearnerDraftById(draftId, learner.learnerId);
  if (!deleted) {
    return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
  }

  return NextResponse.json({ ok: true, deleted: true });
}
