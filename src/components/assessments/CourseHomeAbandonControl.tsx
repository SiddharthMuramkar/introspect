'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { clearAttemptOfflineBuffer } from '@/lib/assessments/offline-buffer';
import {
  ABANDON_NO_REPLY_MESSAGE,
  TEST_REQUEST_TIMEOUT_MS,
  fetchWithTimeout,
} from '@/lib/assessments/offline-save';
import {
  formatCourseAbandonConfirmMessage,
  type CrossExamActiveAttemptSource,
} from '@/lib/course/learner-copy';
import { extractClientErrorMessage } from '@/lib/http/client-error';

export interface CourseHomeAbandonControlProps {
  attemptId: string;
  learnerId: string;
  activeAttempt?: CrossExamActiveAttemptSource | null;
  targetExamCode?: string | null;
  openCourseCount?: number;
}

export function CourseHomeAbandonControl({
  attemptId,
  learnerId,
  activeAttempt = null,
  targetExamCode = null,
  openCourseCount = 1,
}: CourseHomeAbandonControlProps) {
  const router = useRouter();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [abandoned, setAbandoned] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inFlightRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (confirmOpen) {
      wasOpenRef.current = true;
      cancelRef.current?.focus();
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && !busy) {
          e.preventDefault();
          setConfirmOpen(false);
          setError(null);
        }
      };
      document.addEventListener('keydown', onKeyDown);
      return () => document.removeEventListener('keydown', onKeyDown);
    }

    if (wasOpenRef.current) {
      wasOpenRef.current = false;
      if (!abandoned) {
        triggerRef.current?.focus();
      }
    }
  }, [abandoned, busy, confirmOpen]);

  const handleConfirmAbandon = async () => {
    if (inFlightRef.current || abandoned) return;
    inFlightRef.current = true;
    setBusy(true);
    setError(null);
    let didRefresh = false;
    try {
      const res = await fetchWithTimeout(
        `/api/attempts/${encodeURIComponent(attemptId)}/abandon`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmed: true }),
        },
        TEST_REQUEST_TIMEOUT_MS
      );
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: unknown;
        message?: unknown;
      } | null;

      if (!res.ok || !body?.ok) {
        setError(extractClientErrorMessage(body, 'Could not abandon attempt', res.status));
        return;
      }

      clearAttemptOfflineBuffer(learnerId, attemptId);
      didRefresh = true;
      setAbandoned(true);
      setConfirmOpen(false);
      router.refresh();
    } catch {
      setError(ABANDON_NO_REPLY_MESSAGE);
    } finally {
      if (!didRefresh) {
        inFlightRef.current = false;
        setBusy(false);
      }
    }
  };

  return (
    <>
      {!confirmOpen ? (
        <button
          ref={triggerRef}
          type="button"
          disabled={abandoned || busy}
          aria-busy={abandoned || busy}
          aria-expanded={false}
          onClick={() => setConfirmOpen(true)}
          data-testid="course-home-abandon-trigger"
          className="btn-quiet min-h-11 hover:text-bad sm:min-h-10"
        >
          {abandoned ? 'Abandoning…' : 'Abandon attempt'}
        </button>
      ) : (
        <div
          role="region"
          aria-label="Confirm abandon attempt"
          data-testid="course-home-abandon-confirm-panel"
          className="basis-full max-w-md border-l-2 border-warn py-1 pl-3"
        >
          <p className="text-ui text-ink-muted">
            {formatCourseAbandonConfirmMessage({
              activeAttempt,
              targetExamCode,
              openCourseCount,
            })}
          </p>
          {error && (
            <p role="alert" className="mt-2 text-note text-bad">
              {error}
            </p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
            <button
              type="button"
              disabled={busy}
              aria-busy={busy}
              onClick={() => void handleConfirmAbandon()}
              data-testid="course-home-abandon-confirm"
              className="btn-secondary text-bad"
            >
              {busy ? 'Abandoning…' : 'Confirm abandon'}
            </button>
            <button
              ref={cancelRef}
              type="button"
              disabled={busy}
              onClick={() => {
                setConfirmOpen(false);
                setError(null);
              }}
              data-testid="course-home-abandon-cancel"
              className="btn-quiet min-h-11 min-w-11 sm:min-h-10 sm:min-w-10"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </>
  );
}
