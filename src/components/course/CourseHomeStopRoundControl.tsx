'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { extractClientErrorMessage } from '@/lib/http/client-error';
import { createDoubleClickGuard } from '@/lib/ui/double-click-guard';

export interface CourseHomeStopRoundControlProps {
  roundId: string;
}

export function CourseHomeStopRoundControl({
  roundId,
}: CourseHomeStopRoundControlProps) {
  const router = useRouter();
  const inFlightRef = useRef(false);
  const clickGuardRef = useRef(createDoubleClickGuard());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleStop = async () => {
    if (busy || inFlightRef.current || clickGuardRef.current.isGuarded()) {
      return;
    }
    inFlightRef.current = true;
    clickGuardRef.current.arm();
    setBusy(true);
    setError(null);
    let didRefresh = false;

    try {
      const res = await fetch(
        `/api/fix-rounds/${encodeURIComponent(roundId)}/stop`,
        {
          method: 'POST',
          credentials: 'same-origin',
        }
      );
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: unknown;
        message?: unknown;
      } | null;

      if (!res.ok || !body?.ok) {
        setError(
          extractClientErrorMessage(body, 'Could not stop this round', res.status)
        );
        return;
      }

      didRefresh = true;
      router.refresh();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to stop this round'
      );
    } finally {
      if (!didRefresh) {
        inFlightRef.current = false;
        setBusy(false);
      }
    }
  };

  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() => void handleStop()}
        data-testid="course-stop-fix-round"
        className="btn-quiet"
      >
        Stop this round
      </button>
      {error && (
        <p role="alert" className="basis-full text-note text-bad">
          {error}
        </p>
      )}
    </>
  );
}
