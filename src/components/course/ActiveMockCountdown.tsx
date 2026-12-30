'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

export interface ActiveMockCountdownProps {
  expiresAt: string;
  serverNow: string;
  onExpired?: () => void;
}

const MAX_EXPIRY_REFRESH_ATTEMPTS = 5;
const EXPIRY_REFRESH_RETRY_INTERVAL_MS = 2_000;

/**
 * Deterministic initial seconds derived purely from `expiresMs - serverNowMs` so
 * SSR and initial client hydration always match without reading `Date.now()` in render.
 */
export function computeInitialCountdownSeconds(
  expiresMs: number,
  serverNowMs: number
): number {
  if (!Number.isFinite(expiresMs) || !Number.isFinite(serverNowMs)) return 0;
  return Math.max(0, Math.ceil((expiresMs - serverNowMs) / 1000));
}

export function computeCountdownRemainingSeconds(
  expiresMs: number,
  offsetMs: number,
  nowMs: number = Date.now()
): number {
  if (!Number.isFinite(expiresMs)) return 0;
  const nowServerMs = nowMs + offsetMs;
  return Math.max(0, Math.ceil((expiresMs - nowServerMs) / 1000));
}

export function nextExpiryRefreshAction(params: {
  remainingSeconds: number;
  attemptCount: number;
  lastRefreshAtMs: number | null;
  nowMs: number;
}): { shouldRefresh: boolean; nextAttemptCount: number; nextLastRefreshAtMs: number | null } {
  if (params.remainingSeconds > 0) {
    return {
      shouldRefresh: false,
      nextAttemptCount: 0,
      nextLastRefreshAtMs: null,
    };
  }

  if (params.attemptCount >= MAX_EXPIRY_REFRESH_ATTEMPTS) {
    return {
      shouldRefresh: false,
      nextAttemptCount: params.attemptCount,
      nextLastRefreshAtMs: params.lastRefreshAtMs,
    };
  }

  if (
    params.lastRefreshAtMs !== null &&
    params.nowMs - params.lastRefreshAtMs < EXPIRY_REFRESH_RETRY_INTERVAL_MS
  ) {
    return {
      shouldRefresh: false,
      nextAttemptCount: params.attemptCount,
      nextLastRefreshAtMs: params.lastRefreshAtMs,
    };
  }

  return {
    shouldRefresh: true,
    nextAttemptCount: params.attemptCount + 1,
    nextLastRefreshAtMs: params.nowMs,
  };
}

export function formatCountdownLeft(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')} left`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')} left`;
}

function getMilestoneAnnouncement(prevSeconds: number, nextSeconds: number): string | null {
  if (nextSeconds === 0 && prevSeconds > 0) {
    return 'Time is up. Updating exam status.';
  }
  if (prevSeconds > 60 && nextSeconds <= 60 && nextSeconds > 0) {
    return '1 minute left';
  }
  if (prevSeconds > 300 && nextSeconds <= 300 && nextSeconds > 60) {
    return '5 minutes left';
  }
  if (prevSeconds > 900 && nextSeconds <= 900 && nextSeconds > 300) {
    return '15 minutes left';
  }
  return null;
}

/**
 * Live remaining-time line rendered under the Course hero headline when a timed Mock Exam
 * is `in_progress`. Re-syncs against `serverNow` whenever the prop updates, announces key
 * time milestones to assistive technologies, and offers a manual refresh fallback if bounded
 * server expiry retries are exhausted.
 */
export function ActiveMockCountdown({
  expiresAt,
  serverNow,
  onExpired,
}: ActiveMockCountdownProps) {
  const router = useRouter();
  const expiresMs = Date.parse(expiresAt);
  const parsedServerNow = Date.parse(serverNow);
  const initialSeconds = computeInitialCountdownSeconds(expiresMs, parsedServerNow);

  const initialOffsetRef = useRef<number | null>(null);
  const expiryRefreshCountRef = useRef<number>(0);
  const lastExpiryRefreshAtRef = useRef<number | null>(null);
  const prevSecondsRef = useRef<number>(initialSeconds);
  const announcedZeroRef = useRef<boolean>(false);
  const onExpiredRef = useRef<(() => void) | undefined>(undefined);

  const [remainingSeconds, setRemainingSeconds] = useState<number>(initialSeconds);
  const [retriesExhausted, setRetriesExhausted] = useState<boolean>(false);
  const [announcement, setAnnouncement] = useState<string>('');

  useEffect(() => {
    onExpiredRef.current = onExpired;
  }, [onExpired]);

  // Initialize and re-sync clock offset whenever serverNow updates from router.refresh()
  useEffect(() => {
    const offsetMs = Number.isFinite(parsedServerNow) ? parsedServerNow - Date.now() : 0;
    initialOffsetRef.current = offsetMs;
    const next = computeCountdownRemainingSeconds(expiresMs, offsetMs, Date.now());
    prevSecondsRef.current = next;
    setRemainingSeconds(next);
    if (next > 0) {
      expiryRefreshCountRef.current = 0;
      lastExpiryRefreshAtRef.current = null;
      announcedZeroRef.current = false;
      setRetriesExhausted(false);
    }
  }, [expiresMs, parsedServerNow]);

  useEffect(() => {
    const tick = () => {
      const nowMs = Date.now();
      const offsetMs =
        initialOffsetRef.current ??
        (Number.isFinite(parsedServerNow) ? parsedServerNow - nowMs : 0);
      initialOffsetRef.current = offsetMs;

      const next = computeCountdownRemainingSeconds(expiresMs, offsetMs, nowMs);
      const prev = prevSecondsRef.current;
      prevSecondsRef.current = next;
      setRemainingSeconds(next);

      const milestone = getMilestoneAnnouncement(prev, next);
      if (milestone) {
        if (next === 0) announcedZeroRef.current = true;
        setAnnouncement(milestone);
      } else if (next === 0 && !announcedZeroRef.current) {
        announcedZeroRef.current = true;
        setAnnouncement('Time is up. Updating exam status.');
      }

      const action = nextExpiryRefreshAction({
        remainingSeconds: next,
        attemptCount: expiryRefreshCountRef.current,
        lastRefreshAtMs: lastExpiryRefreshAtRef.current,
        nowMs,
      });
      expiryRefreshCountRef.current = action.nextAttemptCount;
      lastExpiryRefreshAtRef.current = action.nextLastRefreshAtMs;

      if (action.shouldRefresh) {
        onExpiredRef.current?.();
        router.refresh();
      } else if (
        next === 0 &&
        expiryRefreshCountRef.current >= MAX_EXPIRY_REFRESH_ATTEMPTS &&
        lastExpiryRefreshAtRef.current !== null &&
        nowMs - lastExpiryRefreshAtRef.current >= EXPIRY_REFRESH_RETRY_INTERVAL_MS
      ) {
        setRetriesExhausted(true);
        setAnnouncement('Time is up. Refresh the page to see your results.');
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [expiresMs, parsedServerNow, router]);

  const handleManualRefresh = useCallback(() => {
    expiryRefreshCountRef.current = 0;
    lastExpiryRefreshAtRef.current = null;
    setRetriesExhausted(false);
    setAnnouncement('Updating exam status.');
    onExpiredRef.current?.();
    router.refresh();
  }, [router]);

  const urgencyClass =
    remainingSeconds <= 300
      ? 'font-semibold text-bad'
      : remainingSeconds <= 900
        ? 'font-medium text-warn'
        : 'text-ink-muted';

  return (
    <span className={`inline-flex flex-wrap items-center gap-x-2 gap-y-1 tabular-nums ${urgencyClass}`}>
      <span
        data-testid="course-home-active-mock-timer"
        role="timer"
        aria-live="off"
      >
        {retriesExhausted ? 'Time is up.' : formatCountdownLeft(remainingSeconds)}
      </span>
      {retriesExhausted && (
        <button
          type="button"
          onClick={handleManualRefresh}
          data-testid="course-home-active-mock-refresh"
          className="inline-flex min-h-11 items-center py-1 text-note font-medium text-accent underline underline-offset-4 transition-colors hover:text-accent-hover sm:min-h-10"
        >
          Refresh status
        </button>
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </span>
  );
}
