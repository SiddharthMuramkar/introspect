import { describe, expect, it } from 'vitest';
import { nextTutorCount } from '@/components/lesson/useTutorUsage';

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
});
