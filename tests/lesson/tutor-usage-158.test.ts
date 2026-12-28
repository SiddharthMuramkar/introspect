import { describe, expect, it } from 'vitest';
import { nextTutorCount, nextTutorUsageCheckAtMs } from '@/components/lesson/useTutorUsage';

const NOW = Date.parse('2026-12-28T12:30:00Z');

describe('#158 when the count of messages left is looked up again', () => {
  it('uses the time the server gives, and keeps it when a reply brings only a new count', () => {
    const loaded = nextTutorCount(null, { used: 90, limit: 100, nextChangeInSeconds: 60 }, NOW);
    expect(loaded.changesAtMs).toBe(NOW + 60_000);
    const replied = nextTutorCount(
      loaded,
      { used: 91, limit: 100, nextChangeInSeconds: null },
      NOW + 5_000
    );
    expect(replied).toEqual({ used: 91, limit: 100, changesAtMs: NOW + 60_000 });
  });

  it('is due at once when the page was opened before the first message', () => {
    const opened = nextTutorCount(null, { used: 0, limit: 100, nextChangeInSeconds: null }, NOW);
    const replied = nextTutorCount(
      opened,
      { used: 91, limit: 100, nextChangeInSeconds: null },
      NOW + 5_000
    );
    expect(replied.changesAtMs).toBeLessThanOrEqual(NOW + 5_000);
  });

  it('does not schedule usage polling when nothing has been used yet or plenty remain', () => {
    const zeroUsedSmallLimit = nextTutorCount(
      null,
      { used: 0, limit: 5, nextChangeInSeconds: null },
      NOW
    );
    expect(nextTutorUsageCheckAtMs(zeroUsedSmallLimit)).toBeNull();

    const plentyLeft = nextTutorCount(
      null,
      { used: 50, limit: 100, nextChangeInSeconds: 120 },
      NOW
    );
    expect(nextTutorUsageCheckAtMs(plentyLeft)).toBeNull();

    const fewLeft = nextTutorCount(
      null,
      { used: 90, limit: 100, nextChangeInSeconds: 120 },
      NOW
    );
    expect(nextTutorUsageCheckAtMs(fewLeft)).toBe(NOW + 120_000);
  });
});
