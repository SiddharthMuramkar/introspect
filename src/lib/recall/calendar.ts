import {
  formatCalendarDate,
  isSameCalendarDate,
  isValidIanaTimeZone,
  type ClientCalendarContext,
} from '@/lib/assessments/same-day-practice';

export const INTROSPECT_TZ_COOKIE = 'introspect_tz';
export const INTROSPECT_TZ_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;

const YYYY_MM_DD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export { formatCalendarDate, isSameCalendarDate, isValidIanaTimeZone };
export type { ClientCalendarContext };

/**
 * Pure UTC arithmetic on `YYYY-MM-DD` strings (immune to DST shifts and server timezone).
 */
export function addLocalCalendarDays(yyyyMmDd: string, deltaDays: number): string {
  const match = YYYY_MM_DD_RE.exec(yyyyMmDd.trim());
  if (!match) {
    throw new Error(`Invalid local calendar date: "${yyyyMmDd}"`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + deltaDays);
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function resolveLocalCalendarDate(
  instant: Date | string,
  ctx?: ClientCalendarContext | null
): string {
  const formatted = formatCalendarDate(instant, ctx);
  if (formatted) return formatted;
  const fallback = formatCalendarDate(new Date(), null);
  return fallback ?? '1970-01-01';
}

function parseTzCookieValue(rawValue: string | null | undefined): ClientCalendarContext | null {
  if (!rawValue) return null;
  let decoded = rawValue.trim();
  try {
    decoded = decodeURIComponent(decoded).trim();
  } catch {
    // Keep raw trimmed value
  }
  if (!decoded) return null;
  if (isValidIanaTimeZone(decoded)) {
    return { timeZone: decoded };
  }
  if (/^-?\d{1,4}$/.test(decoded)) {
    const offset = Number(decoded);
    if (Number.isInteger(offset) && offset >= -840 && offset <= 840) {
      return { tzOffsetMinutes: offset };
    }
  }
  return null;
}

export function readCalendarContextFromRequest(request: Request): ClientCalendarContext | null {
  const headerTz = request.headers.get('x-introspect-tz');
  const fromHeader = parseTzCookieValue(headerTz);
  if (fromHeader) return fromHeader;

  const cookieHeader = request.headers.get('cookie');
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const eqIdx = pair.indexOf('=');
    if (eqIdx === -1) continue;
    const name = pair.slice(0, eqIdx).trim();
    if (name !== INTROSPECT_TZ_COOKIE) continue;
    return parseTzCookieValue(pair.slice(eqIdx + 1));
  }
  return null;
}

export function readCalendarContextFromCookies(
  cookieStore: { get(name: string): { value: string } | undefined } | null | undefined
): ClientCalendarContext | null {
  if (!cookieStore) return null;
  const entry = cookieStore.get(INTROSPECT_TZ_COOKIE);
  return parseTzCookieValue(entry?.value);
}
