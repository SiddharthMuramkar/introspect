import { useCallback, useEffect, useState } from 'react';
import type { TutorUsage } from '@/lib/limits/tutor-usage';

/** From here on, the Learner sees how many messages are left. */
const FEW_LEFT = 10;

interface TutorCount {
  used: number;
  limit: number;
  changesAtMs: number;
}

/**
 * A reply brings the new count but not when it changes next, so the known time stays. With none
 * known (the page is older than the first message) it is due at once, and the hook asks.
 */
export function nextTutorCount(
  prev: TutorCount | null,
  { used, limit, nextChangeInSeconds }: TutorUsage,
  nowMs: number
): TutorCount {
  return {
    used,
    limit,
    changesAtMs:
      nextChangeInSeconds !== null
        ? nowMs + nextChangeInSeconds * 1000
        : (prev?.changesAtMs ?? 0),
  };
}

/** Returns when `/api/tutor/usage` should next be checked, or `null` when polling is unnecessary. */
export function nextTutorUsageCheckAtMs(state: TutorCount | null): number | null {
  if (!state) return null;
  const left = Math.max(0, state.limit - state.used);
  return left <= FEW_LEFT && state.used > 0 ? state.changesAtMs : null;
}

/** The signed-in Learner's Tutor messages, kept right when used messages come back. */
export function useTutorUsage(): {
  /** "10 of 100 left", or `null` while the Learner has plenty. */
  fewLeftText: string | null;
  applyTutorUsage: (usage: TutorUsage | null | undefined) => void;
} {
  const [state, setState] = useState<TutorCount | null>(null);

  const applyTutorUsage = useCallback((usage: TutorUsage | null | undefined) => {
    if (!usage) return;
    setState((prev) => nextTutorCount(prev, usage, Date.now()));
  }, []);

  const left = state ? Math.max(0, state.limit - state.used) : null;
  const fewLeft = left !== null && left <= FEW_LEFT;
  const changesAtMs = nextTutorUsageCheckAtMs(state);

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
