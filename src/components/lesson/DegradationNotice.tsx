'use client';

import type { DependencyDegradationMode } from '@/lib/limits/degradation';

export interface DegradationNoticeProps {
  mode: DependencyDegradationMode;
  /** Optional server-provided calm detail message overriding the default copy. */
  message?: string | null;
  /** Optional retry guidance in seconds (rendered cleanly for quota/outage notices). */
  retryAfterSeconds?: number | null;
  /** True while a retry action is currently in flight. */
  retrying?: boolean;
  /** Optional retry button handler. */
  onRetry?: () => void;
  /** Optional dismiss handler for non-blocking notices. */
  onDismiss?: () => void;
}

interface NoticeCopy {
  title: string;
  body: string;
  borderClass: string;
  role: 'status' | 'alert';
  ariaLive: 'polite' | 'assertive';
}

function formatRetryWait(seconds: number | null | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return ` Retry in ~${Math.ceil(seconds)}s.`;
  const mins = Math.ceil(seconds / 60);
  if (mins < 60) return ` Retry in ~${mins}m.`;
  const hours = Math.ceil(mins / 60);
  return ` Retry in ~${hours}h.`;
}

function getNoticeCopy(
  mode: DependencyDegradationMode,
  customMessage: string | null | undefined,
  retryAfterSeconds: number | null | undefined
): NoticeCopy {
  const retrySuffix = formatRetryWait(retryAfterSeconds);

  switch (mode) {
    case 'lithosai_unavailable':
      return {
        title: 'Live Tutor temporarily unavailable',
        body:
          customMessage ||
          `The Tutor is temporarily unreachable.${retrySuffix} Interactive activities, topic tests, mock exams, saved work, and your results remain available.`,
        borderClass: 'border-warn',
        role: 'status',
        ariaLive: 'polite',
      };
    case 'quota_exceeded':
      return {
        title: 'Tutor usage limit reached',
        body:
          customMessage ||
          `You have reached your current Tutor limit.${retrySuffix} Interactive activities, topic tests, mock exams, saved work, and your results remain available.`,
        borderClass: 'border-warn',
        role: 'status',
        ariaLive: 'polite',
      };
    case 'guest_limit_reached':
      return {
        title: 'Free Tutor message limit reached',
        body:
          customMessage ||
          'Create a free account to keep asking the Tutor and save your progress. The lesson text, activities, and quiz keep working right here.',
        borderClass: 'border-warn',
        role: 'status',
        ariaLive: 'polite',
      };
    case 'spend_cap_reached':
      return {
        title: 'Live Tutor temporarily paused',
        body:
          customMessage ||
          `Tutor capacity is temporarily paused.${retrySuffix} Interactive activities, topic tests, mock exams, saved work, and your results remain available.`,
        borderClass: 'border-warn',
        role: 'status',
        ariaLive: 'polite',
      };
    case 'answer_disclosure_paused':
      return {
        title: 'Live Tutor temporarily paused',
        body:
          customMessage ||
          'Tutor replies are paused briefly and will resume shortly. Interactive activities, topic tests, mock exams, and saved work remain available.',
        borderClass: 'border-bad',
        role: 'alert',
        ariaLive: 'assertive',
      };
    case 'pinecone_unavailable':
    case 'pinecone_ru_capped':
      return {
        title: 'Fresh documentation lookup unavailable',
        body:
          customMessage ||
          'Fresh official documentation search is temporarily unavailable. Lessons and mistake reviews continue using already verified saved sources where sufficient, and the Tutor will tell you whenever fresh verification is unavailable.',
        borderClass: 'border-warn',
        role: 'status',
        ariaLive: 'polite',
      };
    case 'neon_unavailable':
      return {
        title: 'Save unconfirmed — local draft preserved',
        body:
          customMessage ||
          `Database connectivity is temporarily unavailable, so ownership checks and mutations are failing closed. Your save is unconfirmed and your local draft remains preserved untouched.${retrySuffix}`,
        borderClass: 'border-bad',
        role: 'alert',
        ariaLive: 'assertive',
      };
    case 'auth_provider_unavailable':
      return {
        title: 'Sign-in and session renewal temporarily unavailable',
        body:
          customMessage ||
          `Our authentication provider is experiencing a temporary issue.${retrySuffix} If you already have an active signed-in session, you can keep studying normally.`,
        borderClass: 'border-warn',
        role: 'status',
        ariaLive: 'polite',
      };
  }
}

/**
 * Calm, dark-token accessible banner rendering honest per-dependency graceful
 * degradation notices across Lessons, Debriefs, and account flows.
 * Uses only Introspect visual tokens (no gradients, glows, shadows, or badge rows).
 */
export function DegradationNotice({
  mode,
  message,
  retryAfterSeconds,
  retrying = false,
  onRetry,
  onDismiss,
}: DegradationNoticeProps) {
  const copy = getNoticeCopy(mode, message, retryAfterSeconds);

  return (
    <div
      role={copy.role}
      aria-live={copy.ariaLive}
      data-testid="degradation-notice"
      data-degradation-mode={mode}
      className={`shrink-0 border-b ${copy.borderClass} bg-surface px-4 py-3 sm:px-6`}
    >
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <p className="text-ui font-medium text-ink">{copy.title}</p>
          <p className="mt-0.5 text-note text-ink-muted">{copy.body}</p>
        </div>

        {(onRetry || onDismiss) && (
          <div className="flex shrink-0 flex-wrap items-center gap-3">
            {onRetry && (
              <button
                type="button"
                disabled={retrying}
                onClick={onRetry}
                data-testid="degradation-notice-retry"
                className="btn-secondary"
              >
                {retrying ? 'Retrying…' : 'Retry'}
              </button>
            )}
            {onDismiss && (
              <button
                type="button"
                onClick={onDismiss}
                data-testid="degradation-notice-dismiss"
                className="btn-quiet"
              >
                Dismiss
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
