/** How many of the day's Tutor messages a signed-in Learner has used. Safe to import in the browser. */
export interface TutorUsage {
  used: number;
  limit: number;
  /** Seconds until the next used message comes back. `null` when not known, or when none is used. */
  nextChangeInSeconds: number | null;
}

const USED_HEADER = 'X-Introspect-Tutor-Messages-Used';
const LIMIT_HEADER = 'X-Introspect-Tutor-Messages-Limit';
const NEXT_CHANGE_HEADER = 'X-Introspect-Tutor-Messages-Next-Change';

/** Headers for a `/api/tutor` response. Empty for guests, whose count has its own fields. */
export function tutorUsageHeaders(usage: TutorUsage | null): Record<string, string> {
  if (!usage) return {};
  return {
    [USED_HEADER]: String(usage.used),
    [LIMIT_HEADER]: String(usage.limit),
    ...(usage.nextChangeInSeconds !== null
      ? { [NEXT_CHANGE_HEADER]: String(usage.nextChangeInSeconds) }
      : {}),
  };
}

export function readTutorUsageHeaders(headers: Headers): TutorUsage | null {
  const read = (name: string): number | null => {
    const raw = headers.get(name);
    const value = raw === null ? NaN : Number(raw);
    return Number.isInteger(value) && value >= 0 ? value : null;
  };
  const used = read(USED_HEADER);
  const limit = read(LIMIT_HEADER);
  if (used === null || limit === null) return null;
  return { used, limit, nextChangeInSeconds: read(NEXT_CHANGE_HEADER) };
}
