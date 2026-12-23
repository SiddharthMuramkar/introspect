import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import {
  deleteLearnerDraftByKey,
  listLearnerDrafts,
  upsertLearnerDraft,
} from '@/lib/db/learners';

export const dynamic = 'force-dynamic';

const UpsertDraftSchema = z.object({
  draftKey: z.string().min(1).max(128),
  payload: z.record(z.string(), z.unknown()),
});

export async function GET(request: Request) {
  const learner = await resolveAuthenticatedLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const drafts = await listLearnerDrafts(learner.learnerId);
  return NextResponse.json({
    learnerId: learner.learnerId,
    workosUserId: learner.workosUserId,
    email: learner.email,
    authMethod: learner.authMethod,
    drafts,
  });
}

export async function PUT(request: Request) {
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

  const parsed = UpsertDraftSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid draft payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const draft = await upsertLearnerDraft({
    learnerId: learner.learnerId,
    draftKey: parsed.data.draftKey,
    payload: parsed.data.payload,
  });

  return NextResponse.json({ ok: true, draft });
}

export async function DELETE(request: Request) {
  const learner = await resolveAuthenticatedLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const url = new URL(request.url);
  const draftKey = url.searchParams.get('draftKey')?.trim();
  if (!draftKey) {
    return NextResponse.json({ error: 'draftKey query parameter is required' }, { status: 400 });
  }

  const deleted = await deleteLearnerDraftByKey(learner.learnerId, draftKey);
  if (!deleted) {
    return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
  }
  return NextResponse.json({ ok: true, deleted: true });
}
