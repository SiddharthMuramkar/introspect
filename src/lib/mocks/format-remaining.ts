import type {
  ActiveAssessmentAttemptSummary,
  AssessmentFormKind,
} from '@/lib/assessments/types';

/**
 * Formats remaining timed Mock Exam seconds in the exact format of the Mock exams page:
 * - `>= 1h`: `"1h 12m left"`, `"1h 05m left"`
 * - `1m..59m`: `"45m left"`
 * - `1s..59s`: `"< 1m left"`
 * - `0s`: `"Time up"`
 */
export function formatRemainingTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  if (safe === 0) return 'Time up';
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m left`;
  }
  if (minutes > 0) {
    return `${minutes}m left`;
  }
  return '< 1m left';
}

/**
 * Computes remaining seconds for an active timed Mock Exam on a start page using
 * the server-adjusted offset when available so wrong device clocks do not skew it.
 */
export function computeBriefingRemainingSeconds(
  activeAttempt: Pick<ActiveAssessmentAttemptSummary, 'expiresAt' | 'remainingSeconds'>,
  serverOffsetMs: number | null,
  nowMs: number = Date.now()
): number {
  if (activeAttempt.expiresAt && serverOffsetMs !== null && Number.isFinite(serverOffsetMs)) {
    const expMs = Date.parse(activeAttempt.expiresAt);
    if (Number.isFinite(expMs)) {
      const diffMs = expMs - (nowMs + serverOffsetMs);
      if (diffMs <= 0) return 0;
      return Math.ceil(diffMs / 1000);
    }
  }
  if (typeof activeAttempt.remainingSeconds === 'number' && Number.isFinite(activeAttempt.remainingSeconds)) {
    return Math.max(0, Math.floor(activeAttempt.remainingSeconds));
  }
  if (activeAttempt.expiresAt) {
    const expMs = Date.parse(activeAttempt.expiresAt);
    if (Number.isFinite(expMs)) {
      const diffMs = expMs - nowMs;
      if (diffMs <= 0) return 0;
      return Math.ceil(diffMs / 1000);
    }
  }
  return 0;
}

/**
 * Checks whether an active in-progress attempt belongs to the exact same form
 * currently displayed on a Topic Test or Mock Exam start page.
 */
export function isSameFormActiveAttempt(
  form: { formId: string; stableFormId: string; formKind: AssessmentFormKind },
  active: ActiveAssessmentAttemptSummary | null
): boolean {
  if (!active || active.formKind !== form.formKind) return false;
  if (active.formId === form.formId) return true;
  if (active.stableFormId && active.stableFormId === form.stableFormId) return true;
  return false;
}
