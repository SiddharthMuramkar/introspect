'use client';

import {
  START_NOT_RUNNING_MESSAGE,
  TEST_REQUEST_TIMEOUT_MS,
  fetchWithTimeout,
} from '@/lib/assessments/offline-save';
import { isSameFormActiveAttempt } from '@/lib/mocks/format-remaining';
import type {
  ActiveAssessmentAttemptSummary,
  ActiveTutorTurnHint,
  AssessmentFormKind,
  AssessmentGateStatusDTO,
} from '@/lib/assessments/types';

export type StartOutcomeCheckResult =
  | { kind: 'open_attempt'; attemptId: string; resumeUrl: string }
  | { kind: 'other_attempt'; activeAttempt: ActiveAssessmentAttemptSummary }
  | { kind: 'tutor_active'; activeTutorTurn: ActiveTutorTurnHint }
  | { kind: 'not_running'; message: string }
  | { kind: 'unauthorized'; message: string }
  | { kind: 'retry' };

/**
 * Checks `/api/assessments/gate-status` once after a lost Start reply to determine
 * whether the server actually started this test, another gate is active, or nothing started.
 */
export async function checkStartOutcomeOnce(
  briefingForm: {
    formId: string;
    stableFormId?: string | null;
    formKind: AssessmentFormKind;
  },
  signal?: AbortSignal
): Promise<StartOutcomeCheckResult> {
  try {
    const res = await fetchWithTimeout(
      '/api/assessments/gate-status',
      {
        cache: 'no-store',
        credentials: 'same-origin',
        ...(signal ? { signal } : {}),
      },
      TEST_REQUEST_TIMEOUT_MS
    );

    if (res.status === 401) {
      return {
        kind: 'unauthorized',
        message: 'Your session expired. Sign in and try again.',
      };
    }

    if (!res.ok) {
      return { kind: 'retry' };
    }

    const status = (await res.json()) as AssessmentGateStatusDTO;

    if (status.activeAttempt) {
      if (
        isSameFormActiveAttempt(
          {
            formId: briefingForm.formId,
            stableFormId: briefingForm.stableFormId ?? briefingForm.formId,
            formKind: briefingForm.formKind,
          },
          status.activeAttempt
        )
      ) {
        return {
          kind: 'open_attempt',
          attemptId: status.activeAttempt.attemptId,
          resumeUrl: status.activeAttempt.resumeUrl,
        };
      }
      return {
        kind: 'other_attempt',
        activeAttempt: status.activeAttempt,
      };
    }

    if (status.hasActiveTutorTurn && status.activeTutorTurn) {
      return {
        kind: 'tutor_active',
        activeTutorTurn: status.activeTutorTurn,
      };
    }

    return {
      kind: 'not_running',
      message: START_NOT_RUNNING_MESSAGE,
    };
  } catch {
    return { kind: 'retry' };
  }
}
