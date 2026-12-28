import { afterEach, describe, expect, it } from 'vitest';
import { POST as configureTestAdapter } from '@/app/api/tutor/test-adapter/route';
import { cryptoShuffle, shuffleOptionsToDisplayLetters } from '@/lib/assessments/shuffle';
import { resolveTutorQuotaConfig, setTutorQuotaConfigOverrideForTests } from '@/lib/limits/quotas';
import {
  getServerClock,
  hasCustomServerClock,
  isDeterministicShuffleEnabled,
  resetAllTestAdapters,
  setDeterministicShuffleForTests,
} from '@/lib/testing/adapters';

describe('Look-lock determinism test adapters', () => {
  afterEach(() => {
    resetAllTestAdapters();
    setTutorQuotaConfigOverrideForTests(null);
  });

  it('preserves exact option order when deterministic shuffle is enabled and resets cleanly', () => {
    const options = [
      { optionId: 'opt_first' },
      { optionId: 'opt_second' },
      { optionId: 'opt_third' },
      { optionId: 'opt_fourth' },
    ];

    setDeterministicShuffleForTests(true);
    expect(isDeterministicShuffleEnabled()).toBe(true);

    for (let i = 0; i < 15; i += 1) {
      expect(cryptoShuffle(options)).toEqual(options);
      expect(shuffleOptionsToDisplayLetters(options).map((o) => [o.displayLetter, o.optionId])).toEqual([
        ['A', 'opt_first'],
        ['B', 'opt_second'],
        ['C', 'opt_third'],
        ['D', 'opt_fourth'],
      ]);
    }

    resetAllTestAdapters();
    expect(isDeterministicShuffleEnabled()).toBe(false);
  });

  it('configures fixed server clock, deterministic shuffle, and quota override via /api/tutor/test-adapter and clears on reset', async () => {
    const req = new Request('http://127.0.0.1:3241/api/tutor/test-adapter', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://127.0.0.1:3241',
      },
      body: JSON.stringify({
        fixedNowIso: '2026-06-15T14:00:00.000Z',
        deterministicShuffle: true,
        quotaOverride: {
          maxLogicalTurnsPer24h: 1,
        },
      }),
    });

    const res = await configureTestAdapter(req);
    expect(res.status).toBe(200);
    expect(hasCustomServerClock()).toBe(true);
    expect(getServerClock().now().toISOString()).toBe('2026-06-15T14:00:00.000Z');
    expect(isDeterministicShuffleEnabled()).toBe(true);
    expect(resolveTutorQuotaConfig().maxLogicalTurnsPer24h).toBe(1);

    const resetReq = new Request('http://127.0.0.1:3241/api/tutor/test-adapter', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://127.0.0.1:3241',
      },
      body: JSON.stringify({ reset: true }),
    });
    const resetRes = await configureTestAdapter(resetReq);
    expect(resetRes.status).toBe(200);
    expect(hasCustomServerClock()).toBe(false);
    expect(isDeterministicShuffleEnabled()).toBe(false);
    expect(resolveTutorQuotaConfig().maxLogicalTurnsPer24h).toBe(100);
  });
});
