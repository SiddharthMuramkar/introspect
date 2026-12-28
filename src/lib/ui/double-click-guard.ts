export const DOUBLE_CLICK_GUARD_MS = 500;

export interface DoubleClickGuard {
  arm(durationMs?: number): void;
  clear(): void;
  isGuarded(): boolean;
  remainingMs(): number;
}

function defaultNowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function createDoubleClickGuard(
  nowFn: () => number = defaultNowMs
): DoubleClickGuard {
  let guardedUntil = -Infinity;
  return {
    arm(durationMs = DOUBLE_CLICK_GUARD_MS) {
      const target = nowFn() + durationMs;
      if (target > guardedUntil) guardedUntil = target;
    },
    clear() {
      guardedUntil = -Infinity;
    },
    isGuarded() {
      return nowFn() < guardedUntil;
    },
    remainingMs() {
      return Math.max(0, guardedUntil - nowFn());
    },
  };
}
