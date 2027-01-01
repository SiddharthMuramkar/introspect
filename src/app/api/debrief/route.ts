import { NextResponse } from 'next/server';
import { z } from 'zod';
import { resolveAttemptResultsVisibilityOptions } from '@/lib/assessments/grading';
import { verifyCookieCsrf } from '@/lib/auth/security';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import {
  activeReleaseForExam,
  examOfAttempt,
  withExamVisibilityCache,
} from '@/lib/content/exam-visibility';
import { getReleasePairMetadata } from '@/lib/content/projections';
import { buildRequestAssessmentLockPayload } from '@/lib/assessments/lock-error-context';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import {
  buildDebriefSessionApiResponse,
  findDebriefSessionForLearnerAndAttempt,
  startOrResumeDebriefSession,
} from '@/lib/debrief';
import {
  buildNeonOutagePayload,
  isNeonOutageError,
} from '@/lib/limits/degradation';
import { normalizeRedactedErrorClass } from '@/lib/telemetry/redaction';

export const dynamic = 'force-dynamic';

const StartDebriefRequestSchema = z
  .object({
    attemptId: z.string().trim().min(1).max(120),
    focusItemPosition: z.number().int().min(0).max(500).optional(),
  })
  .strict();

/**
 * Lightweight read-only existence check (`GET /api/debrief?attemptId=...`) so Results
 * pages can label "Resume Debrief" vs. "Open Debrief with Tutor" at $0 without ever
 * creating a Debrief session prematurely.
 */
export async function GET(request: Request) {
  let learner: Awaited<ReturnType<typeof resolveAuthenticatedLearner>>;
  try {
    learner = await resolveAuthenticatedLearner(request);
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      '[api/debrief] GET auth error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json({ error: 'Unable to check debrief status' }, { status: 500 });
  }
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const url = new URL(request.url);
  const attemptId = url.searchParams.get('attemptId')?.trim() ?? '';
  if (!attemptId || attemptId.length > 120) {
    return NextResponse.json({ error: 'attemptId query parameter is required' }, { status: 400 });
  }

  try {
    return await withExamVisibilityCache(async () => {
      const pool = await getDbPool();
      const resolution = await examOfAttempt(learner, attemptId, pool, { request });
      if (!resolution) {
        return NextResponse.json(
          { error: 'attempt_not_found', message: 'Attempt not found.' },
          { status: 404 }
        );
      }

      const existing = await findDebriefSessionForLearnerAndAttempt(
        learner.learnerId,
        attemptId
      );
      return NextResponse.json({
        exists: existing !== null,
        sessionId: existing?.id ?? null,
      });
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'read' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      '[api/debrief] GET error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json({ error: 'Unable to check debrief status' }, { status: 500 });
  }
}

/**
 * Opt-in 1-to-1 resumable Debrief creation/resume (`POST /api/debrief`):
 * - Enforces authentication (401), CSRF origin check (403), and global unassisted
 *   assessment lock (`assertNoActiveAssessmentLock` -> 403 `assessment_lock_active`).
 * - Verifies learner ownership (404), rejects `in_progress` (409) and `abandoned` (403).
 * - Creates or resumes exactly ONE `tutor_sessions (session_kind = 'debrief')` row pinned
 *   to the attempt's starting `(content_release_id, pinecone_namespace)`.
 * - Anchors the 100% server-built `DebriefSummary` Stage widget and preloads missed items,
 *   pinned rationales, and verified official `[n]` citations.
 */
export async function POST(request: Request) {
  const originCheck = verifyCookieCsrf(request);
  if (!originCheck.ok) {
    return NextResponse.json(
      { error: 'Cross-origin request forbidden', reason: originCheck.reason },
      { status: 403 }
    );
  }

  let learner: Awaited<ReturnType<typeof resolveAuthenticatedLearner>>;
  try {
    learner = await resolveAuthenticatedLearner(request);
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'ownership_check' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      '[api/debrief] POST auth error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Unable to open debrief session.' },
      { status: 500 }
    );
  }
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const parsed = StartDebriefRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid debrief request payload', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  // Enforce global unassisted assessment lock across all Tutor/Debrief entry points:
  // - If the target attemptId itself is currently in_progress -> 409 attempt_in_progress.
  // - If a DIFFERENT attempt is currently in_progress -> 403 assessment_lock_active.
  try {
    const lockCheck = await assertNoActiveAssessmentLock(learner.learnerId);
    if (!lockCheck.ok) {
      if (lockCheck.activeAttempt.attemptId === parsed.data.attemptId) {
        return NextResponse.json(
          {
            error: 'attempt_in_progress',
            message: 'Debrief is not available while this attempt is still in progress.',
          },
          { status: 409 }
        );
      }
      const payload = await buildRequestAssessmentLockPayload({
        learner,
        request,
        activeAttempt: lockCheck.activeAttempt,
        attemptId: parsed.data.attemptId,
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
    console.error(
      '[api/debrief] POST lock check error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Unable to open debrief session.' },
      { status: 500 }
    );
  }

  try {
    return await withExamVisibilityCache(async () => {
      const pool = await getDbPool();
      const vis = await resolveAttemptResultsVisibilityOptions(
        pool,
        learner,
        parsed.data.attemptId,
        { request }
      );
      if (!vis) {
        return NextResponse.json(
          { error: 'attempt_not_found', message: 'Attempt not found.' },
          { status: 404 }
        );
      }

      const sameExamActive = await activeReleaseForExam(
        vis.resolution.exam.examCode,
        pool,
        { request }
      );
      const activePair = sameExamActive
        ? await getReleasePairMetadata(pool, sameExamActive.releaseId, sameExamActive.namespace)
        : await getReleasePairMetadata(
            pool,
            vis.resolution.exam.releaseId,
            vis.resolution.exam.namespace
          );

      const outcome = await startOrResumeDebriefSession({
        learnerId: learner.learnerId,
        attemptId: parsed.data.attemptId,
        focusItemPosition: parsed.data.focusItemPosition ?? null,
        examCode: vis.resolution.exam.examCode,
        activeReleaseId: vis.activeReleaseId,
        activeReleasePair: activePair,
        isCourseOpen: vis.isCourseOpen,
        openLessonIds: vis.openLessonIds,
      });

      if (!outcome.ok) {
        return NextResponse.json(
          { error: outcome.error, message: outcome.message },
          { status: outcome.status }
        );
      }

      return NextResponse.json(
        buildDebriefSessionApiResponse(outcome.context, null),
        { status: 200 }
      );
    });
  } catch (err) {
    if (isNeonOutageError(err)) {
      return NextResponse.json(
        buildNeonOutagePayload({ operation: 'mutation' }),
        { status: 503, headers: { 'Retry-After': '15' } }
      );
    }
    console.error(
      '[api/debrief] POST error:',
      normalizeRedactedErrorClass(err) ?? 'unknown_error'
    );
    return NextResponse.json(
      { error: 'Unable to open debrief session.' },
      { status: 500 }
    );
  }
}
