import { useCallback, useEffect, useState } from 'react';
import type { TutorUsage } from '@/lib/limits/tutor-usage';

/** From here on, the Learner sees how many messages are left. */
const FEW_LEFT = 10;

/** The signed-in Learner's Tutor messages, kept right when used messages come back. */
export function useTutorUsage(): {
  /** "10 of 100 left", or `null` while the Learner has plenty. */
  fewLeftText: string | null;
  applyTutorUsage: (usage: TutorUsage | null | undefined) => void;
} {
  const [state, setState] = useState<{
    used: number;
    limit: number;
    changesAtMs: number | null;
  } | null>(null);

  const applyTutorUsage = useCallback((usage: TutorUsage | null | undefined) => {
    if (!usage) return;
    const { used, limit, nextChangeInSeconds } = usage;
    setState((prev) => ({
      used,
      limit,
      changesAtMs:
        nextChangeInSeconds !== null
          ? Date.now() + nextChangeInSeconds * 1000
          : (prev?.changesAtMs ?? null),
    }));
  }, []);

  const left = state ? Math.max(0, state.limit - state.used) : null;
  const fewLeft = left !== null && left <= FEW_LEFT;
  const changesAtMs = fewLeft ? (state?.changesAtMs ?? null) : null;

  useEffect(() => {
    if (changesAtMs === null) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      clearTimeout(timer);
      const waitMs = changesAtMs - Date.now();
      if (waitMs > 0) {
        // A sleeping computer pauses timers, so look at the clock at least once a minute
        timer = setTimeout(check, Math.min(waitMs, 60_000));
        return;
      }
      const res = await fetch('/api/tutor/usage', {
        cache: 'no-store',
        credentials: 'same-origin',
      }).catch(() => null);
      const usage = res?.ok ? ((await res.json().catch(() => null)) as TutorUsage | null) : null;
      if (stopped) return;
      if (usage) applyTutorUsage(usage);
      else timer = setTimeout(check, 60_000);
    };
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [changesAtMs, applyTutorUsage]);

  return {
    fewLeftText: state && fewLeft ? `${left} of ${state.limit} left` : null,
    applyTutorUsage,
  };
}
