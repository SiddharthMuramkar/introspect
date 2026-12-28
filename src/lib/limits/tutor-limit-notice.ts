import { TUTOR_FALLBACK_AVAILABILITY_GUIDANCE } from './degradation';

const TUTOR_LIMIT_CODES = [
  'STARTS_PER_MINUTE_EXCEEDED',
  'DAILY_LOGICAL_TURNS_EXCEEDED',
  'DAILY_COMPLETION_TOKENS_EXCEEDED',
  'AGGREGATE_DAILY_SPEND_CAP_REACHED',
  'AGGREGATE_MONTHLY_SPEND_CAP_REACHED',
] as const;

/** A limit the Tutor refused a message for, and when it ends. */
export interface TutorLimit {
  code: (typeof TUTOR_LIMIT_CODES)[number];
  /** The time at which sending works again. */
  retryAt: string;
  /** The same moment on this browser's own clock, for counting down. */
  endsAtMs: number;
}

/** Reads the limit from a refused `/api/tutor` response body. */
export function readTutorLimit(body: Record<string, unknown>): TutorLimit | null {
  const code = TUTOR_LIMIT_CODES.find((known) => known === body.code);
  const { retryAt, retryAfterSeconds } = body;
  if (
    !code ||
    typeof retryAt !== 'string' ||
    Number.isNaN(Date.parse(retryAt)) ||
    typeof retryAfterSeconds !== 'number' ||
    !Number.isFinite(retryAfterSeconds)
  ) {
    return null;
  }
  return { code, retryAt, endsAtMs: Date.now() + retryAfterSeconds * 1000 };
}

export function isShortWait(limit: TutorLimit): boolean {
  return limit.code === 'STARTS_PER_MINUTE_EXCEEDED';
}

/** `reason` is the first sentence, from the server. This adds when it ends and what still works. */
export function tutorLimitText(limit: TutorLimit, reason: string, nowMs: number): string {
  if (isShortWait(limit)) {
    return shortWaitText(reason, Math.ceil((limit.endsAtMs - nowMs) / 1000));
  }
  const when = formatLimitEnd(Date.parse(limit.retryAt), nowMs);
  const end =
    limit.code === 'AGGREGATE_DAILY_SPEND_CAP_REACHED' ||
    limit.code === 'AGGREGATE_MONTHLY_SPEND_CAP_REACHED'
      ? `It's back ${when}.`
      : `You can ask again ${when}.`;
  return `${reason} ${end} ${TUTOR_FALLBACK_AVAILABILITY_GUIDANCE}`;
}

export function shortWaitText(reason: string, secondsLeft: number): string {
  const seconds = Math.max(1, secondsLeft);
  return `${reason} You can ask again in ${seconds} ${seconds === 1 ? 'second' : 'seconds'}.`;
}

/** Local time, rounded up to a full minute: "at 9:40 PM", "tomorrow at …" or "on Jan 1 at …". */
function formatLimitEnd(endMs: number, nowMs: number): string {
  const end = new Date(Math.ceil(endMs / 60_000) * 60_000);
  // Some browsers put a narrow no-break space before "PM"
  const time = `at ${end
    .toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
    .replace(/\s/g, ' ')}`;
  const now = new Date(nowMs);
  if (end.toDateString() === now.toDateString()) return time;
  now.setDate(now.getDate() + 1);
  if (end.toDateString() === now.toDateString()) return `tomorrow ${time}`;
  return `on ${end.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${time}`;
}
