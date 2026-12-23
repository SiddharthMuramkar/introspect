'use client';

import Link from 'next/link';
import type { ActiveAssessmentAttemptSummary } from '@/lib/assessments/types';

export interface AssessmentLockBannerProps {
  lock: ActiveAssessmentAttemptSummary;
  checking: boolean;
  onCheckAgain: () => void;
}

/**
 * Calm, non-destructive cross-tab assessment lock banner displayed inside Lesson
 * workspaces while an unassisted Topic Test or Mock Exam is `in_progress`.
 * Preserves full Lesson readability and local drafts, and clears automatically on
 * window focus or when clicking "Check again" once the attempt closes.
 */
export function AssessmentLockBanner({
  lock,
  checking,
  onCheckAgain,
}: AssessmentLockBannerProps) {
  const kindLabel = lock.formKind === 'mock_exam' ? 'Mock Exam' : 'Topic Test';

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="assessment-lock-banner"
      className="shrink-0 border-b border-warn bg-surface px-4 py-3 sm:px-6"
    >
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-ui font-medium text-ink">
            Unassisted {kindLabel} in progress: {lock.title}
          </p>
          <p className="mt-0.5 text-note text-ink-muted">
            Tutor replies, widget actions, and draft sync are paused until your assessment ends.
            This Lesson stays readable and your unsaved drafts remain safe locally.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <Link
            href={lock.resumeUrl}
            data-testid="lock-banner-resume"
            className="btn-secondary"
          >
            Resume attempt
          </Link>
          <button
            type="button"
            disabled={checking}
            onClick={onCheckAgain}
            data-testid="lock-banner-check-again"
            className="btn-quiet"
          >
            {checking ? 'Checking…' : 'Check again'}
          </button>
        </div>
      </div>
    </div>
  );
}
