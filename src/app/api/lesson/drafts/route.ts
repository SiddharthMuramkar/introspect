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
  openExams,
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

async function isDraftExamOpen(
  viewer: ExamViewer,
  examCode: ExamCode,
  request: Request
): Promise<boolean> {
  if (examCode === 'ccar-f') {
    return true;
  }
  const pool = await getDbPool();
  const ctx = await requireExam(viewer, { exam: examCode }, pool, { request });
  return ctx !== null;
}

export async function GET(request: Request) {
  try {
    const learner = await resolveAuthenticatedLearner(request);
    if (!learner) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    return await withExamVisibilityCache(async () => {
      const url = new URL(request.url);
      const hasExamParam = url.searchParams.has('exam');
      let filterExamCode: ExamCode | null = null;
      if (hasExamParam) {
        const requested = tryNormalizeRequestedExam(url.searchParams.get('exam') ?? '');
        if (!requested || !(await isDraftExamOpen(learner, requested, request))) {
          return NextResponse.json({ error: 'Course not found' }, { status: 404 });
        }
        filterExamCode = requested;
      }

      const pool = await getDbPool();
      const [allDrafts, openList] = await Promise.all([
        listLearnerDrafts(learner.learnerId),
        openExams(learner, pool, { request }),
      ]);
      const openCodes = new Set<ExamCode>(['ccar-f', ...openList.map((e) => e.examCode)]);
      const drafts = allDrafts.filter((draft) => {
        const code = tryExamOfDraftKey(draft.draftKey);
        if (!code || !openCodes.has(code)) return false;
        if (filterExamCode && code !== filterExamCode) return false;
        return true;
      });

      return NextResponse.json({
        learnerId: learner.learnerId,
        workosUserId: learner.workosUserId,
        email: learner.email,
        authMethod: learner.authMethod,
        drafts,
      });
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
    return await withExamVisibilityCache(async () => {
      const keyExam = tryExamOfDraftKey(parsed.data.draftKey);
      if (!keyExam || !(await isDraftExamOpen(learner, keyExam, request))) {
        return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
      }
      const url = new URL(request.url);
      const explicitExamRaw =
        parsed.data.exam !== undefined
          ? parsed.data.exam
          : url.searchParams.has('exam')
            ? (url.searchParams.get('exam') ?? '')
            : undefined;
      if (explicitExamRaw !== undefined) {
        const explicitExam = tryNormalizeRequestedExam(explicitExamRaw);
        if (
          !explicitExam ||
          explicitExam !== keyExam ||
          !(await isDraftExamOpen(learner, explicitExam, request))
        ) {
          return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
        }
      }

      const draft = await upsertLearnerDraft({
        learnerId: learner.learnerId,
        draftKey: parsed.data.draftKey,
        payload: parsed.data.payload,
      });

      return NextResponse.json({ ok: true, draft });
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

  const url = new URL(request.url);
  const draftKey = url.searchParams.get('draftKey')?.trim();
  if (!draftKey) {
    return NextResponse.json({ error: 'draftKey query parameter is required' }, { status: 400 });
  }

  try {
    return await withExamVisibilityCache(async () => {
      const keyExam = tryExamOfDraftKey(draftKey);
      if (!keyExam || !(await isDraftExamOpen(learner, keyExam, request))) {
        return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
      }
      if (url.searchParams.has('exam')) {
        const explicitExam = tryNormalizeRequestedExam(url.searchParams.get('exam') ?? '');
        if (
          !explicitExam ||
          explicitExam !== keyExam ||
          !(await isDraftExamOpen(learner, explicitExam, request))
        ) {
          return NextResponse.json({ error: 'Draft not found' }, { status: 404 });
        }
      }

      const deleted = await deleteLearnerDraftByKey(learner.learnerId, draftKey);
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
