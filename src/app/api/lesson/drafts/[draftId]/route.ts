import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import {
  UnknownExamCodeError,
  examOfId,
  normalizeExamCode,
  type ExamCode,
} from '@/lib/content/exam-registry';
import {
  requireExam,
  withExamVisibilityCache,
  type ExamViewer,
} from '@/lib/content/exam-visibility';
import {
  buildRequestAssessmentLockPayload,
  extractBodyLockHints,
} from '@/lib/assessments/lock-error-context';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import {
  LearnerDraftLimitError,
  MAX_LEARNER_DRAFT_BYTES,
  deleteLearnerDraftById,
  getLearnerDraftById,
  patchLearnerDraftById,
} from '@/lib/db/learners';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PatchDraftSchema = z.object({
  payload: z.record(z.string(), z.unknown()),
  exam: z.string().trim().min(1).max(64).optional(),
});

function tryExamOfDraftKey(draftKey: string): ExamCode | null {
  try {
    return examOfId(draftKey);
  } catch (err) {
    if (err instanceof UnknownExamCodeError) return null;
    throw err;
  }
}

function tryNormalizeRequestedExam(raw: string): ExamCode | null {
  try {
    return normalizeExamCode(raw);
  } catch (err) {
    if (err instanceof UnknownExamCodeError) return null;
    throw err;
  }
}

async function isDraftAccessible(
  viewer: ExamViewer,
  draftKey: string,
  request: Request,
  explicitExam?: string
): Promise<boolean> {
  const keyExam = tryExamOfDraftKey(draftKey);
  if (!keyExam) return false;

  const url = new URL(request.url);
  const rawExam =
    explicitExam !== undefined
      ? explicitExam
      : url.searchParams.has('exam')
        ? (url.searchParams.get('exam') ?? '')
        : undefined;
  if (rawExam !== undefined) {
    const requestedExam = tryNormalizeRequestedExam(rawExam);
    if (!requestedExam || requestedExam !== keyExam) return false;
  }

  if (keyExam === 'ccar-f') {
    return true;
  }
  const pool = await getDbPool();
  const ctx = await requireExam(viewer, { exam: keyExam }, pool, { request });
  return ctx !== null;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ draftId: string }> }
) {
  try {
    const learner = await resolveAuthenticatedLearner(request);
    if (!learner) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { draftId } = await context.params;
    if (!UUID_RE.test(draftId)) {
      return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
    }

    return await withExamVisibilityCache(async () => {
      const draft = await getLearnerDraftById(draftId, learner.learnerId);
      if (!draft || !(await isDraftAccessible(learner, draft.draftKey, request))) {
        return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
      }

      return NextResponse.json({ draft });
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

export async function PATCH(
  request: Request,
  context: { params: Promise<{ draftId: string }> }
) {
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
      const hints = await extractBodyLockHints(request);
      const payload = await buildRequestAssessmentLockPayload({
        learner,
        request,
        activeAttempt: lockCheck.activeAttempt,
        explicitExam: hints.exam,
      });
      return NextResponse.json(payload, { status: 403 });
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

  if (Buffer.byteLength(JSON.stringify(parsed.data.payload), 'utf8') > MAX_LEARNER_DRAFT_BYTES) {
    return NextResponse.json(
      { error: 'Draft payload too large', code: 'DRAFT_PAYLOAD_TOO_LARGE' },
      { status: 413 }
    );
  }

  try {
    return await withExamVisibilityCache(async () => {
      const existing = await getLearnerDraftById(draftId, learner.learnerId);
      if (
        !existing ||
        !(await isDraftAccessible(learner, existing.draftKey, request, parsed.data.exam))
      ) {
        return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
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
    });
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
    console.error('[api/lesson/drafts/[draftId]] PATCH error:', normalizeRedactedErrorClass(err));
    return NextResponse.json({ error: 'Failed to update draft' }, { status: 500 });
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ draftId: string }> }
) {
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
      const payload = await buildRequestAssessmentLockPayload({
        learner,
        request,
        activeAttempt: lockCheck.activeAttempt,
      });
      return NextResponse.json(payload, { status: 403 });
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

  const { draftId } = await context.params;
  if (!UUID_RE.test(draftId)) {
    return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
  }

  try {
    return await withExamVisibilityCache(async () => {
      const existing = await getLearnerDraftById(draftId, learner.learnerId);
      if (!existing || !(await isDraftAccessible(learner, existing.draftKey, request))) {
        return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
      }

      const deleted = await deleteLearnerDraftById(draftId, learner.learnerId);
      if (!deleted) {
        return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
      }

      return NextResponse.json({ ok: true, deleted: true });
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
}
