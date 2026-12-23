'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { clearAttemptOfflineBuffer } from '@/lib/assessments/offline-buffer';

export interface CourseHomeAbandonControlProps {
  attemptId: string;
  learnerId: string;
}

export function CourseHomeAbandonControl({
  attemptId,
  learnerId,
}: CourseHomeAbandonControlProps) {
  const router = useRouter();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirmAbandon = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/attempts/${encodeURIComponent(attemptId)}/abandon`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true }),
      });
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: string;
        message?: string;
      } | null;

      if (!res.ok || !body?.ok) {
        setError(body?.message || body?.error || 'Could not abandon attempt');
        return;
      }

      clearAttemptOfflineBuffer(learnerId, attemptId);
      setConfirmOpen(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to abandon attempt');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="inline-flex flex-col items-start gap-2">
      {!confirmOpen ? (
        <button
          type="button"
          onClick={() => setConfirmOpen(true)}
          data-testid="course-home-abandon-trigger"
          className="btn-quiet"
        >
          Abandon attempt
        </button>
      ) : (
        <div
          role="region"
          aria-label="Confirm abandon attempt"
          data-testid="course-home-abandon-confirm-panel"
          className="panel mt-2 max-w-md border-warn p-4"
        >
          <p className="text-ui text-ink-muted">
            Abandoning ends this attempt immediately, unlocks the Tutor, and records zero answer
            keys, history, or Mastery evidence.
          </p>
          {error && (
            <p role="alert" className="mt-2 text-note text-bad">
              {error}
            </p>
          )}
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleConfirmAbandon()}
              data-testid="course-home-abandon-confirm"
              className="btn-secondary text-bad"
            >
              {busy ? 'Abandoning…' : 'Confirm abandon'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setConfirmOpen(false);
                setError(null);
              }}
              data-testid="course-home-abandon-cancel"
              className="btn-quiet"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
