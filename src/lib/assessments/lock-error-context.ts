import type { ExamCode } from '@/lib/content/exam-registry';
import {
  examOfAttempt,
  openExams,
  requireExam,
  withExamVisibilityCache,
  type ExamViewer,
} from '@/lib/content/exam-visibility';
import type { DbQueryable } from '@/lib/content/projections';
import {
  buildAssessmentLockErrorPayload,
  type AssessmentLockErrorContext,
} from '@/lib/db/learner-lock';
import { getDbPool } from '@/lib/db/pool';
import { isNeonOutageError } from '@/lib/limits/degradation';
import { getOwnedRecallDailySessionExamId } from '@/lib/recall/service';
import type {
  ActiveAssessmentAttemptSummary,
  AssessmentLockErrorPayload,
} from './types';

export interface RequestBodyLockHints {
  exam: string | null;
  sessionId: string | null;
}

/**
 * Non-destructively reads optional `exam` and `sessionId` hints from a JSON request body
 * inside an already-confirmed 403 assessment-lock branch so unlocked requests incur zero
 * extra parsing or DB work.
 */
export async function extractBodyLockHints(
  request: Request
): Promise<RequestBodyLockHints> {
  try {
    let raw: unknown;
    if (typeof request.clone === 'function') {
      const text = await request.clone().text();
      if (!text.trim()) {
        return { exam: null, sessionId: null };
      }
      raw = JSON.parse(text);
    } else if (typeof request.json === 'function') {
      raw = await request.json();
    } else {
      return { exam: null, sessionId: null };
    }

    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { exam: null, sessionId: null };
    }
    const obj = raw as Record<string, unknown>;
    const exam =
      typeof obj.exam === 'string' && obj.exam.trim().length > 0
        ? obj.exam.trim()
        : null;
    const sessionId =
      typeof obj.sessionId === 'string' && obj.sessionId.trim().length > 0
        ? obj.sessionId.trim()
        : null;
    return { exam, sessionId };
  } catch {
    return { exam: null, sessionId: null };
  }
}

export interface ResolveAssessmentLockErrorContextParams {
  learner: Exclude<ExamViewer, null> & { readonly learnerId: string };
  request: Request;
  activeAttempt: ActiveAssessmentAttemptSummary;
  /** Optional explicit `exam` parsed from JSON body (takes precedence over query `?exam=`). */
  explicitExam?: string | null;
  /** Optional target `attemptId` (e.g. `POST /api/debrief`). */
  attemptId?: string | null;
  /** Optional `tutor_sessions.id` (e.g. Tutor, A2UI RPC/surface state, lesson progress). */
  sessionId?: string | null;
  /** Optional `recall_daily_sessions.id` (e.g. `POST /api/recall/session`). */
  recallSessionId?: string | null;
  /** Already-resolved target Exam code when the route already verified visibility. */
  knownTargetExamCode?: ExamCode | null;
  /** Already-resolved count of open Courses for the viewer when known. */
  knownOpenCourseCount?: number | null;
  db?: DbQueryable;
}

function readQueryExamParam(request: Request): string | null {
  try {
    const raw = new URL(request.url).searchParams.get('exam');
    const trimmed = raw?.trim() ?? '';
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

/**
 * Resolves `(targetExamCode, openCourseCount)` for HTTP 403 `assessment_lock_active`
 * responses (#224 Row 6), executed strictly inside locked 403 branches:
 *  (a) forwarded open `exam` from JSON body or query string,
 *  (b) `examOfAttempt` from `attemptId` (`POST /api/debrief`),
 *  (c) session `exam_id` on session-keyed recall/Debrief/Lesson calls without `exam`,
 *  (d) `'ccar-f'` (never `chosen_exam_id`) when no open Exam is supplied.
 */
export async function resolveAssessmentLockErrorContext(
  params: ResolveAssessmentLockErrorContextParams
): Promise<AssessmentLockErrorContext> {
  const { activeAttempt, learner, request } = params;
  if (!activeAttempt.examId || !activeAttempt.examShortName) {
    return { targetExamCode: null, openCourseCount: 1 };
  }
  if (
    typeof params.knownOpenCourseCount === 'number' &&
    params.knownOpenCourseCount < 2
  ) {
    return {
      targetExamCode: params.knownTargetExamCode ?? null,
      openCourseCount: params.knownOpenCourseCount,
    };
  }

  return withExamVisibilityCache(async () => {
    const pool = params.db ?? (await getDbPool());
    const openCourseCount =
      typeof params.knownOpenCourseCount === 'number'
        ? params.knownOpenCourseCount
        : (await openExams(learner, pool, { request })).length;

    if (openCourseCount < 2) {
      return {
        targetExamCode: params.knownTargetExamCode ?? null,
        openCourseCount,
      };
    }

    if (params.knownTargetExamCode) {
      return {
        targetExamCode: params.knownTargetExamCode,
        openCourseCount,
      };
    }

    // (a) Forwarded open `exam` from JSON body or query string
    const forwardedExam =
      (params.explicitExam?.trim() || null) ?? readQueryExamParam(request);
    if (forwardedExam) {
      const openForwarded = await requireExam(
        learner,
        { exam: forwardedExam },
        pool,
        { request }
      );
      if (openForwarded) {
        return {
          targetExamCode: openForwarded.examCode,
          openCourseCount,
        };
      }
    }

    // (b) `examOfAttempt` from `attemptId` (`POST /api/debrief`)
    const trimmedAttemptId = params.attemptId?.trim() || null;
    if (trimmedAttemptId) {
      const resolution = await examOfAttempt(
        learner,
        trimmedAttemptId,
        pool,
        { request }
      );
      if (resolution) {
        return {
          targetExamCode: resolution.exam.examCode,
          openCourseCount,
        };
      }
    }

    // (c) Session `exam_id` on session-keyed recall, Debrief, or Lesson calls without `exam`
    const trimmedRecallSessionId = params.recallSessionId?.trim() || null;
    if (trimmedRecallSessionId) {
      const ownedExamId = await getOwnedRecallDailySessionExamId({
        sessionId: trimmedRecallSessionId,
        learnerId: learner.learnerId,
        db: pool,
      });
      if (ownedExamId) {
        const recallExam = await requireExam(
          learner,
          { exam: ownedExamId },
          pool,
          { request }
        );
        if (recallExam) {
          return {
            targetExamCode: recallExam.examCode,
            openCourseCount,
          };
        }
      }
    }

    const trimmedSessionId = params.sessionId?.trim() || null;
    if (trimmedSessionId) {
      const sessionRes = await pool.query<{
        session_kind: string;
        attempt_id: string | null;
        lesson_id: string | null;
        exam_id: string | null;
      }>(
        `SELECT ts.session_kind, ts.attempt_id, ts.lesson_id, cr.exam_id
           FROM tutor_sessions ts
           LEFT JOIN content_releases cr
             ON cr.id = ts.pinned_content_release_id
          WHERE ts.id = $1
            AND ts.learner_id = $2
          LIMIT 1`,
        [trimmedSessionId, learner.learnerId]
      );
      const row = sessionRes.rows[0];
      if (row) {
        if (row.session_kind === 'debrief' && row.attempt_id) {
          const resolution = await examOfAttempt(
            learner,
            row.attempt_id,
            pool,
            { request }
          );
          if (resolution) {
            return {
              targetExamCode: resolution.exam.examCode,
              openCourseCount,
            };
          }
        } else if (row.session_kind === 'recall' && row.exam_id) {
          const recallExam = await requireExam(
            learner,
            { exam: row.exam_id },
            pool,
            { request }
          );
          if (recallExam) {
            return {
              targetExamCode: recallExam.examCode,
              openCourseCount,
            };
          }
        } else if (row.session_kind === 'lesson' && row.lesson_id) {
          const lessonExam = await requireExam(
            learner,
            { lessonId: row.lesson_id, exam: null },
            pool,
            { request }
          );
          if (lessonExam) {
            return {
              targetExamCode: lessonExam.examCode,
              openCourseCount,
            };
          }
        }
      }
    }

    // (d) Default `'ccar-f'` (never `chosen_exam_id`)
    return {
      targetExamCode: 'ccar-f',
      openCourseCount,
    };
  });
}

/**
 * Builds an HTTP 403 `assessment_lock_active` payload for a lock-checked API route,
 * keeping `payload.title` unsuffixed and suffixing `payload.message` only when 2+
 * Courses are open and the active attempt belongs to a different Exam than the request.
 */
export async function buildRequestAssessmentLockPayload(
  params: ResolveAssessmentLockErrorContextParams
): Promise<AssessmentLockErrorPayload> {
  try {
    const context = await resolveAssessmentLockErrorContext(params);
    return buildAssessmentLockErrorPayload(params.activeAttempt, context);
  } catch (err) {
    if (isNeonOutageError(err)) {
      throw err;
    }
    return buildAssessmentLockErrorPayload(params.activeAttempt);
  }
}
