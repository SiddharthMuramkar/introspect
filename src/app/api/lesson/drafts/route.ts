import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import {
  LearnerDraftLimitError,
  MAX_LEARNER_DRAFT_BYTES,
  deleteLearnerDraftByKey,
  listLearnerDrafts,
  upsertLearnerDraft,
} from '@/lib/db/learners';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

const UpsertDraftSchema = z.object({
  draftKey: z.string().min(1).max(128),
  payload: z.record(z.string(), z.unknown()),
});

export async function GET(request: Request) {
  try {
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

export async function PUT(request: Request) {
  const csrfCheck = verifyCookieCsrf(request);
  if (!csrfCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: csrfCheck.reason },
      { status: 403 }
    );
  }

  let learner: Awaited<ReturnType<typeof resolveAuthenticatedLearner>>;
  try {
    learner = await resolveAuthenticatedLearner(request);
    if (!learner) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const lockCheck = await assertNoActiveAssessmentLock(learner.learnerId);
    if (!lockCheck.ok) {
      return NextResponse.json(lockCheck.payload, { status: 403 });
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

  const parsed = UpsertDraftSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid draft payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  if (Buffer.byteLength(JSON.stringify(parsed.data.payload), 'utf8') > MAX_LEARNER_DRAFT_BYTES) {
    return NextResponse.json(
      { error: 'Draft payload too large', code: 'DRAFT_PAYLOAD_TOO_LARGE' },
      { status: 413 }
    );
  }

  try {
    const draft = await upsertLearnerDraft({
      learnerId: learner.learnerId,
      draftKey: parsed.data.draftKey,
      payload: parsed.data.payload,
    });

    return NextResponse.json({ ok: true, draft });
  } catch (err) {
    if (err instanceof LearnerDraftLimitError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status });
    }
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error('[api/lesson/drafts] PUT error:', normalizeRedactedErrorClass(err));
    return NextResponse.json({ error: 'Failed to save draft' }, { status: 500 });
  }
}

export async function DELETE(request: Request) {
  const csrfCheck = verifyCookieCsrf(request);
  if (!csrfCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: csrfCheck.reason },
      { status: 403 }
    );
  }

  let learner: Awaited<ReturnType<typeof resolveAuthenticatedLearner>>;
  try {
    learner = await resolveAuthenticatedLearner(request);
    if (!learner) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const lockCheck = await assertNoActiveAssessmentLock(learner.learnerId);
    if (!lockCheck.ok) {
      return NextResponse.json(lockCheck.payload, { status: 403 });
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

  const url = new URL(request.url);
  const draftKey = url.searchParams.get('draftKey')?.trim();
  if (!draftKey) {
    return NextResponse.json({ error: 'draftKey query parameter is required' }, { status: 400 });
  }

  try {
    const deleted = await deleteLearnerDraftByKey(learner.learnerId, draftKey);
    if (!deleted) {
      return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
    }
    return NextResponse.json({ ok: true, deleted: true });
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
