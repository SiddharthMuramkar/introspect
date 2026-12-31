'use client';

import { useEffect, useRef, useState } from 'react';
import type { DependencyDegradationMode } from '@/lib/limits/degradation';
import {
  isShortWait,
  shortWaitText,
  tutorLimitText,
  type TutorLimit,
} from '@/lib/limits/tutor-limit-notice';

export interface DegradationNoticeProps {
  mode: DependencyDegradationMode;
  /** Optional server-provided calm detail message overriding the default copy. */
  message?: string | null;
  /** Optional retry guidance in seconds (rendered cleanly for quota/outage notices). */
  retryAfterSeconds?: number | null;
  /** The Tutor limit behind the notice: adds when it ends to `message`. */
  limit?: TutorLimit | null;
  /** True while a retry action is currently in flight. */
  retrying?: boolean;
  /** Optional retry button handler. */
  onRetry?: () => void;
  /** Optional dismiss handler for non-blocking notices. */
  onDismiss?: () => void;
  appearance?: 'default' | 'tutor';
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
  limit,
  retrying = false,
  onRetry,
  onDismiss,
  appearance = 'default',
}: DegradationNoticeProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const waitEndsAtMs = limit && isShortWait(limit) ? limit.endsAtMs : null;
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  // A short wait counts down each second and then closes. Other limits are looked at once a minute,
  // so that "tomorrow" is still right after midnight.
  useEffect(() => {
    if (!limit) return;
    let timer: ReturnType<typeof setTimeout>;
    const update = () => {
      const now = Date.now();
      if (waitEndsAtMs !== null && now >= waitEndsAtMs) {
        onDismissRef.current?.();
        return;
      }
      setNowMs(now);
      timer = setTimeout(
        update,
        waitEndsAtMs !== null ? (waitEndsAtMs - now) % 1000 || 1000 : 60_000
      );
    };
    update();
    return () => clearTimeout(timer);
  }, [limit, waitEndsAtMs]);

  const displayNowMs =
    limit && retryAfterSeconds && retryAfterSeconds > 0
      ? Math.max(nowMs, limit.endsAtMs - retryAfterSeconds * 1000)
      : nowMs;

  const base = getNoticeCopy(mode, message, retryAfterSeconds);
  const copy =
    limit && message
      ? {
          ...base,
          title: waitEndsAtMs !== null ? 'Short wait' : base.title,
          body: tutorLimitText(limit, message, displayNowMs),
        }
      : base;
  // The seconds on screen change, so screen readers get their own sentence and hear it once
  const spokenWait =
    waitEndsAtMs !== null && message && retryAfterSeconds
      ? shortWaitText(message, retryAfterSeconds)
      : null;

  return (
    <div
      role={copy.role}
      aria-live={copy.ariaLive}
      data-testid="degradation-notice"
      data-degradation-mode={mode}
      className={
        appearance === 'tutor'
          ? 'shrink-0 border-b border-line bg-surface px-4 py-2 sm:px-6'
          : `shrink-0 border-b ${copy.borderClass} bg-surface px-4 py-3 sm:px-6`
      }
    >
      <div
        className={`mx-auto flex w-full max-w-5xl ${
          appearance === 'tutor'
            ? `flex-wrap items-center justify-between gap-x-4 gap-y-1 border-s-2 ps-3 ${
                copy.role === 'alert' ? 'border-bad/60' : 'border-warn/60'
              }`
            : 'flex-col gap-3 sm:flex-row sm:items-center sm:justify-between'
        }`}
      >
        <div className={appearance === 'tutor' ? 'min-w-0 flex-[1_1_18rem]' : 'min-w-0'}>
          <p data-testid="degradation-notice-title" className="text-ui font-medium text-ink">
            {copy.title}
          </p>
          <p
            aria-hidden={spokenWait ? true : undefined}
            data-testid="degradation-notice-body"
            className="mt-0.5 text-note text-ink-muted"
          >
            {copy.body}
          </p>
          {spokenWait && <p className="sr-only">{spokenWait}</p>}
        </div>

        {(onRetry || onDismiss) && (
          <div className="flex shrink-0 flex-wrap items-center gap-3">
            {onRetry && (
              <button
                type="button"
                disabled={retrying}
                onClick={onRetry}
                data-testid="degradation-notice-retry"
                className={appearance === 'tutor' ? 'btn-secondary min-h-11 lg:min-h-10' : 'btn-secondary'}
              >
                {retrying ? 'Retrying…' : 'Retry'}
              </button>
            )}
            {onDismiss && (
              <button
                type="button"
                onClick={onDismiss}
                data-testid="degradation-notice-dismiss"
                className={appearance === 'tutor' ? 'btn-quiet min-h-11 lg:min-h-10' : 'btn-quiet'}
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
