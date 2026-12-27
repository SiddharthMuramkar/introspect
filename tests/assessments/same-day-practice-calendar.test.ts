import { describe, expect, it } from 'vitest';
import {
  formatCalendarDate,
  getMsUntilNextLocalMidnight,
  isSameCalendarDate,
} from '@/lib/assessments/same-day-practice';

describe('same-day-practice calendar date logic', () => {
  it('detects midnight rollover in a timezone ahead of UTC (Asia/Tokyo, UTC+9) when server UTC date has not changed', () => {
    const ctx = { timeZone: 'Asia/Tokyo', tzOffsetMinutes: -540 };

    // 2026-06-15T14:50:00Z => 2026-06-15 23:50 in Tokyo
    const endedAt2350 = '2026-06-15T14:50:00.000Z';
    // 2026-06-15T15:05:00Z => 2026-06-16 00:05 in Tokyo
    const endedAt0005 = '2026-06-15T15:05:00.000Z';
    // 2026-06-15T15:10:00Z => 2026-06-16 00:10 in Tokyo
    const startAt0010 = '2026-06-15T15:10:00.000Z';

    expect(formatCalendarDate(endedAt2350, ctx)).toBe('2026-06-15');
    expect(formatCalendarDate(endedAt0005, ctx)).toBe('2026-06-16');
    expect(formatCalendarDate(startAt0010, ctx)).toBe('2026-06-16');

    // Ended 23:50, started 00:10 next day -> counts (NOT practice)
    expect(isSameCalendarDate(endedAt2350, startAt0010, ctx)).toBe(false);
    // Ended 00:05, started 00:10 same day -> practice
    expect(isSameCalendarDate(endedAt0005, startAt0010, ctx)).toBe(true);
  });

  it('detects same local date in a timezone behind UTC (America/Los_Angeles, UTC-7) even after UTC midnight', () => {
    const ctx = { timeZone: 'America/Los_Angeles', tzOffsetMinutes: 420 };

    // 2026-06-15T23:50:00Z => 2026-06-15 16:50 in Los Angeles
    const endedAt1650 = '2026-06-15T23:50:00.000Z';
    // 2026-06-16T00:10:00Z => 2026-06-15 17:10 in Los Angeles (next UTC day, same local day)
    const startAt1710 = '2026-06-16T00:10:00.000Z';
    // 2026-06-16T06:50:00Z => 2026-06-15 23:50 in Los Angeles
    const endedAt2350 = '2026-06-16T06:50:00.000Z';
    // 2026-06-16T07:10:00Z => 2026-06-16 00:10 in Los Angeles
    const startAt0010 = '2026-06-16T07:10:00.000Z';

    expect(isSameCalendarDate(endedAt1650, startAt1710, ctx)).toBe(true);
    expect(isSameCalendarDate(endedAt2350, startAt0010, ctx)).toBe(false);
  });

  it('supports half-hour offset timezones (Asia/Kolkata, UTC+5:30) and tzOffsetMinutes fallback when IANA zone is missing or invalid', () => {
    const ist = { timeZone: 'Asia/Kolkata' };
    // 2026-06-15T18:20:00Z => 2026-06-15 23:50 IST
    // 2026-06-15T18:40:00Z => 2026-06-16 00:10 IST
    expect(isSameCalendarDate('2026-06-15T18:20:00.000Z', '2026-06-15T18:40:00.000Z', ist)).toBe(
      false
    );

    const fallbackOffset = { timeZone: 'Not/A_Zone', tzOffsetMinutes: -330 };
    expect(
      isSameCalendarDate('2026-06-15T18:20:00.000Z', '2026-06-15T18:40:00.000Z', fallbackOffset)
    ).toBe(false);
    expect(
      isSameCalendarDate('2026-06-15T18:35:00.000Z', '2026-06-15T18:40:00.000Z', fallbackOffset)
    ).toBe(true);
  });

  it('falls back cleanly to UTC when no client calendar context is provided', () => {
    expect(isSameCalendarDate('2026-06-15T23:50:00.000Z', '2026-06-16T00:10:00.000Z')).toBe(false);
    expect(isSameCalendarDate('2026-06-15T10:00:00.000Z', '2026-06-15T23:59:59.000Z')).toBe(true);
  });

  it('handles DST spring-forward and fall-back boundaries cleanly with IANA timezones', () => {
    const ny = { timeZone: 'America/New_York' };
    // US spring-forward 2026-03-08: 04:50Z is 23:50 EST on Mar 7; 05:10Z is 00:10 EST on Mar 8
    expect(isSameCalendarDate('2026-03-08T04:50:00.000Z', '2026-03-08T05:10:00.000Z', ny)).toBe(
      false
    );
    // 2026-03-08 00:10 EST (05:10Z) vs 2026-03-08 23:50 EDT (2026-03-09T03:50Z) -> same calendar date Mar 8
    expect(isSameCalendarDate('2026-03-08T05:10:00.000Z', '2026-03-09T03:50:00.000Z', ny)).toBe(
      true
    );
  });

  it('computes milliseconds until next local midnight accurately', () => {
    // 2026-06-15T14:50:00Z => 2026-06-15 23:50:00 in Asia/Tokyo (10 minutes = 600_000 ms until midnight)
    const ms = getMsUntilNextLocalMidnight(new Date('2026-06-15T14:50:00.000Z'), {
      timeZone: 'Asia/Tokyo',
    });
    expect(ms).toBe(10 * 60 * 1000);
  });
});
