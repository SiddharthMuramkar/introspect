/** One provider call that counts against a Learner's limits. A message can need more than one. */
export interface LearnerCall {
  turnKey: string;
  createdAtMs: number;
  completionTokens: number;
}

/** When each message stops counting, soonest first: once its last call leaves the window. */
export function messageReturnTimesMs(calls: readonly LearnerCall[], windowMs: number): number[] {
  const lastCallByTurn = new Map<string, number>();
  for (const call of calls) {
    lastCallByTurn.set(
      call.turnKey,
      Math.max(call.createdAtMs, lastCallByTurn.get(call.turnKey) ?? 0)
    );
  }
  return [...lastCallByTurn.values()].map((ms) => ms + windowMs).sort((a, b) => a - b);
}

/** When fewer than `max` messages are left in the window. */
export function messagesAllowedAtMs(
  calls: readonly LearnerCall[],
  options: { max: number; windowMs: number; nowMs: number }
): number {
  const active = messageReturnTimesMs(calls, options.windowMs).filter((ms) => ms > options.nowMs);
  return active[active.length - options.max] ?? options.nowMs + options.windowMs;
}

/** When enough output has left the window for a reply of `reserved` tokens to fit under `max`. */
export function tokensAllowedAtMs(
  calls: readonly LearnerCall[],
  options: { reserved: number; max: number; windowMs: number; nowMs: number }
): number {
  const active = calls
    .filter((call) => call.createdAtMs + options.windowMs > options.nowMs)
    .sort((a, b) => a.createdAtMs - b.createdAtMs);
  let used = active.reduce((sum, call) => sum + call.completionTokens, 0);
  for (const call of active) {
    used -= call.completionTokens;
    if (used + options.reserved <= options.max) return call.createdAtMs + options.windowMs;
  }
  return options.nowMs + options.windowMs;
}
