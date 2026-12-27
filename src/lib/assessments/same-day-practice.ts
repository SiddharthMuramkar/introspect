export interface ClientCalendarContext {
  /** IANA time zone identifier from the learner's device (e.g. "America/Los_Angeles"). */
  timeZone?: string | null;
  /**
   * Fallback offset from `Date.prototype.getTimezoneOffset()` (minutes behind UTC:
   * UTC+2 => -120, UTC-5 => 300), used only when `timeZone` is missing or invalid.
   */
  tzOffsetMinutes?: number | null;
}

export function isValidIanaTimeZone(timeZone: string): boolean {
  const trimmed = timeZone.trim();
  if (!trimmed || trimmed.length > 100) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

function normalizeOffsetMinutes(raw: number | null | undefined): number | null {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) return null;
  if (raw < -840 || raw > 840) return null;
  return raw;
}

/**
 * Formats an instant as `YYYY-MM-DD` in the learner's device calendar.
 * Prefers the IANA time zone (handles DST accurately); falls back to fixed
 * `tzOffsetMinutes`, and finally UTC when no client calendar context is provided.
 */
export function formatCalendarDate(
  instant: Date | string,
  ctx?: ClientCalendarContext | null
): string | null {
  const date = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(date.getTime())) return null;

  const tz = typeof ctx?.timeZone === 'string' ? ctx.timeZone.trim() : '';
  if (tz && isValidIanaTimeZone(tz)) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (year && month && day) {
      return `${year}-${month}-${day}`;
    }
  }

  const offsetMinutes = normalizeOffsetMinutes(ctx?.tzOffsetMinutes);
  if (offsetMinutes !== null) {
    // getTimezoneOffset() returns UTC - local in minutes, so local = UTC - offset.
    const shifted = new Date(date.getTime() - offsetMinutes * 60_000);
    const year = shifted.getUTCFullYear();
    const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const day = String(shifted.getUTCDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Returns true iff two instants fall on the exact same calendar date in the
 * learner's device time zone.
 */
export function isSameCalendarDate(
  previousInstant: Date | string | null | undefined,
  currentInstant: Date | string,
  ctx?: ClientCalendarContext | null
): boolean {
  if (!previousInstant) return false;
  const prevDate = formatCalendarDate(previousInstant, ctx);
  const currDate = formatCalendarDate(currentInstant, ctx);
  if (!prevDate || !currDate) return false;
  return prevDate === currDate;
}

/**
 * Reads the current browser's IANA time zone and UTC offset for same-day practice checks.
 */
export function getBrowserCalendarContext(): ClientCalendarContext {
  let timeZone: string | undefined;
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof resolved === 'string' && resolved.trim().length > 0) {
      timeZone = resolved.trim();
    }
  } catch {
    // fall back to offset below
  }
  const tzOffsetMinutes = new Date().getTimezoneOffset();
  return {
    ...(timeZone ? { timeZone } : {}),
    ...(Number.isInteger(tzOffsetMinutes) ? { tzOffsetMinutes } : {}),
  };
}

/**
 * Estimates milliseconds remaining until the next local midnight in `ctx` so an open
 * Topic Test start page can clear its same-day practice notice once midnight passes.
 */
export function getMsUntilNextLocalMidnight(
  now: Date,
  ctx?: ClientCalendarContext | null
): number {
  const tz = typeof ctx?.timeZone === 'string' ? ctx.timeZone.trim() : '';
  let hours = now.getUTCHours();
  let minutes = now.getUTCMinutes();
  let seconds = now.getUTCSeconds();

  if (tz && isValidIanaTimeZone(tz)) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(now);
    hours = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
    minutes = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
    seconds = Number(parts.find((p) => p.type === 'second')?.value ?? 0);
  } else {
    const offsetMinutes = normalizeOffsetMinutes(ctx?.tzOffsetMinutes);
    if (offsetMinutes !== null) {
      const shifted = new Date(now.getTime() - offsetMinutes * 60_000);
      hours = shifted.getUTCHours();
      minutes = shifted.getUTCMinutes();
      seconds = shifted.getUTCSeconds();
    }
  }

  const elapsedMsToday =
    ((hours * 60 + minutes) * 60 + seconds) * 1000 + now.getUTCMilliseconds();
  const remaining = 24 * 60 * 60 * 1000 - elapsedMsToday;
  return Math.max(1000, remaining);
}
