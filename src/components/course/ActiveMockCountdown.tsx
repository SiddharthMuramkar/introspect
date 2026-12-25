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

/**
 * Live remaining-time line rendered under the Course hero headline when a timed Mock Exam
 * is `in_progress`. Re-syncs against `serverNow` whenever the prop updates and refreshes
 * Course Home with bounded retries once `0:00 left` is reached so server lazy expiry
 * reliably transitions Course Home out of the active-attempt state.
 */
export function ActiveMockCountdown({
  expiresAt,
  serverNow,
  onExpired,
}: ActiveMockCountdownProps) {
  const router = useRouter();
  const expiresMs = Date.parse(expiresAt);
  const initialOffsetRef = useRef<number>(
    Number.isFinite(Date.parse(serverNow)) ? Date.parse(serverNow) - Date.now() : 0
  );
  const expiryRefreshCountRef = useRef<number>(0);
  const lastExpiryRefreshAtRef = useRef<number | null>(null);
  const onExpiredRef = useRef<(() => void) | undefined>(onExpired);
  onExpiredRef.current = onExpired;

  const computeRemaining = useCallback((): number => {
    return computeCountdownRemainingSeconds(expiresMs, initialOffsetRef.current, Date.now());
  }, [expiresMs]);

  const [remainingSeconds, setRemainingSeconds] = useState<number>(computeRemaining);

  // Re-sync clock offset whenever serverNow updates from router.refresh()
  useEffect(() => {
    const parsedServerNow = Date.parse(serverNow);
    if (Number.isFinite(parsedServerNow)) {
      initialOffsetRef.current = parsedServerNow - Date.now();
    }
    const next = computeRemaining();
    setRemainingSeconds(next);
    if (next > 0) {
      expiryRefreshCountRef.current = 0;
      lastExpiryRefreshAtRef.current = null;
    }
  }, [serverNow, computeRemaining]);

  useEffect(() => {
    const tick = () => {
      const nowMs = Date.now();
      const next = computeCountdownRemainingSeconds(expiresMs, initialOffsetRef.current, nowMs);
      setRemainingSeconds(next);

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
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [expiresMs, router]);

  const urgencyClass =
    remainingSeconds <= 300
      ? 'text-bad'
      : remainingSeconds <= 900
        ? 'text-warn'
        : 'text-ink-muted';

  return (
    <span
      data-testid="course-home-active-mock-timer"
      role="timer"
      aria-live="off"
      className={`tabular-nums ${urgencyClass}`}
    >
      {formatCountdownLeft(remainingSeconds)}
    </span>
  );
}
