import { afterEach, describe, expect, it } from 'vitest';
import { POST as configureTestAdapter } from '@/app/api/tutor/test-adapter/route';
import { TUTOR_MAX_COMPLETION_TOKENS, TUTOR_TURN_POLICY } from '@/lib/ai/turn-policy';
import { cryptoShuffle, shuffleOptionsToDisplayLetters } from '@/lib/assessments/shuffle';
import { resolveTutorQuotaConfig, setTutorQuotaConfigOverrideForTests } from '@/lib/limits/quotas';
import {
  getLithosAdapter,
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

  it('emits in-range completion_tokens for finishReason length within TUTOR_MAX_COMPLETION_TOKENS', async () => {
    const req = new Request('http://127.0.0.1:3241/api/tutor/test-adapter', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://127.0.0.1:3241',
      },
      body: JSON.stringify({
        replies: [
          {
            matchUserText: 'cut off chat',
            content: 'Partial reply...',
            finishReason: 'length',
          },
          {
            matchUserText: 'cut off view',
            content: 'Partial view...',
            finishReason: 'length',
          },
          {
            matchUserText: 'cut off streamed',
            streamChunks: [{ content: 'Streamed partial...', delayMs: 0 }],
            finishReason: 'length',
          },
        ],
      }),
    });

    const res = await configureTestAdapter(req);
    expect(res.status).toBe(200);

    const adapter = getLithosAdapter();
    expect(adapter?.fetch).toBeTypeOf('function');

    const readUsage = async (userText: string, maxTokens?: number) => {
      const response = await adapter!.fetch!('https://lithosai.e2e.test/v1/chat/completions', {
        method: 'POST',
        body: JSON.stringify({
          messages: [{ role: 'user', content: userText }],
          ...(maxTokens !== undefined ? { max_tokens: maxTokens } : {}),
        }),
      });
      const sse = await response.text();
      const dataLines = sse
        .split('\n')
        .filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
        .map((line) => JSON.parse(line.slice(6)) as { usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number } });
      const withUsage = dataLines.find((chunk) => chunk.usage);
      return withUsage?.usage;
    };

    const chatUsage = await readUsage('cut off chat', TUTOR_TURN_POLICY.lesson_chat.maxCompletionTokens);
    expect(chatUsage).toBeDefined();
    expect(chatUsage!.completion_tokens).toBe(TUTOR_TURN_POLICY.lesson_chat.maxCompletionTokens);
    expect(chatUsage!.completion_tokens).toBeLessThanOrEqual(TUTOR_MAX_COMPLETION_TOKENS);
    expect(chatUsage!.total_tokens).toBe(chatUsage!.prompt_tokens + chatUsage!.completion_tokens);

    const defaultUsage = await readUsage('cut off view');
    expect(defaultUsage).toBeDefined();
    expect(defaultUsage!.completion_tokens).toBe(TUTOR_MAX_COMPLETION_TOKENS);
    expect(defaultUsage!.total_tokens).toBe(defaultUsage!.prompt_tokens + defaultUsage!.completion_tokens);

    const streamedUsage = await readUsage(
      'cut off streamed',
      TUTOR_TURN_POLICY.lesson_chat.maxCompletionTokens
    );
    expect(streamedUsage).toBeDefined();
    expect(streamedUsage!.completion_tokens).toBe(TUTOR_TURN_POLICY.lesson_chat.maxCompletionTokens);
    expect(streamedUsage!.total_tokens).toBe(
      streamedUsage!.prompt_tokens + streamedUsage!.completion_tokens
    );
  });
});
