import { NextResponse } from 'next/server';
import { z } from 'zod';
import { verifySameOrigin } from '@/lib/auth/security';
import { resolveAuthenticatedLearner } from '@/lib/auth/session';
import { assertNoActiveAssessmentLock } from '@/lib/db/learner-lock';
import {
  buildDebriefSessionApiResponse,
  findDebriefSessionForLearnerAndAttempt,
  startOrResumeDebriefSession,
} from '@/lib/debrief';

export const dynamic = 'force-dynamic';

const StartDebriefRequestSchema = z
  .object({
    attemptId: z.string().trim().min(1).max(120),
    focusItemPosition: z.number().int().min(0).max(500).optional(),
  })
  .strict();

function hasBearerAuth(request: Request): boolean {
  return Boolean(request.headers.get('authorization')?.trim().match(/^Bearer\s+/i));
}

/**
 * Lightweight read-only existence check (`GET /api/debrief?attemptId=...`) so Results
 * pages can label "Resume Debrief" vs. "Open Debrief with Tutor" at $0 without ever
 * creating a Debrief session prematurely.
 */
export async function GET(request: Request) {
  const learner = await resolveAuthenticatedLearner(request);
  if (!learner) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const url = new URL(request.url);
  const attemptId = url.searchParams.get('attemptId')?.trim() ?? '';
  if (!attemptId || attemptId.length > 120) {
    return NextResponse.json({ error: 'attemptId query parameter is required' }, { status: 400 });
  }

  try {
    const existing = await findDebriefSessionForLearnerAndAttempt(
      learner.learnerId,
      attemptId
    );
    return NextResponse.json({
      exists: existing !== null,
      sessionId: existing?.id ?? null,
    });
  } catch (err) {
    console.error('[api/debrief] GET error:', err);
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
  if (!hasBearerAuth(request) || request.headers.get('origin')) {
    const originCheck = verifySameOrigin(request);
    if (!originCheck.ok) {
      return NextResponse.json(
        { error: 'Cross-origin request forbidden', reason: originCheck.reason },
        { status: 403 }
      );
    }
  }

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
    return NextResponse.json(lockCheck.payload, { status: 403 });
  }

  try {
    const outcome = await startOrResumeDebriefSession({
      learnerId: learner.learnerId,
      attemptId: parsed.data.attemptId,
      focusItemPosition: parsed.data.focusItemPosition ?? null,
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
  } catch (err) {
    console.error('[api/debrief] POST error:', err);
    return NextResponse.json(
      { error: 'Unable to open debrief session.' },
      { status: 500 }
    );
  }
}
