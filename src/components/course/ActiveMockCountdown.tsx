'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

export interface ActiveMockCountdownProps {
  expiresAt: string;
  serverNow: string;
}

function formatHms(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Live remaining-time badge rendered on Course Home when a timed Mock Exam is `in_progress`.
 * Syncs against `serverNow` on mount and refreshes Course Home once `0:00:00` is reached so
 * server lazy expiry immediately transitions Course Home out of the active-attempt state.
 */
export function ActiveMockCountdown({ expiresAt, serverNow }: ActiveMockCountdownProps) {
  const router = useRouter();
  const expiresMs = Date.parse(expiresAt);
  const initialOffsetRef = useRef<number>(
    Number.isFinite(Date.parse(serverNow)) ? Date.parse(serverNow) - Date.now() : 0
  );
  const refreshedOnExpiryRef = useRef<boolean>(false);

  const computeRemaining = (): number => {
    if (!Number.isFinite(expiresMs)) return 0;
    const nowServerMs = Date.now() + initialOffsetRef.current;
    return Math.max(0, Math.ceil((expiresMs - nowServerMs) / 1000));
  };

  const [remainingSeconds, setRemainingSeconds] = useState<number>(computeRemaining);

  useEffect(() => {
    const tick = () => {
      const next = computeRemaining();
      setRemainingSeconds(next);
      if (next <= 0 && !refreshedOnExpiryRef.current) {
        refreshedOnExpiryRef.current = true;
        router.refresh();
      }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expiresAt, router]);

  const urgencyClass =
    remainingSeconds <= 300
      ? 'border-bad bg-raised text-bad'
      : remainingSeconds <= 900
        ? 'border-warn bg-raised text-warn'
        : 'border-line bg-raised text-accent';

  return (
    <span
      data-testid="course-home-active-mock-timer"
      className={`inline-flex items-center rounded border px-2.5 py-0.5 font-mono text-note font-medium tabular-nums ${urgencyClass}`}
    >
      {formatHms(remainingSeconds)} remaining
    </span>
  );
}
