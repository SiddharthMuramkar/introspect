import { describe, expect, it } from 'vitest';
import { commonSettings, costMicrousd, settingsThatFit } from '../../scripts/lib/tutor-policy';

const BASE = 'deepseek-ai/DeepSeek-V4.1-Flash';
const ULTRA = 'deepseek-ai/DeepSeek-V4.1-Flash-ultra';
const turn = (observedModelId: string | null, observedReasoningEffort: string | null) => ({
  observedModelId,
  observedReasoningEffort,
});

describe('Tutor policy in both states of TUTOR_ULTRA_ENABLED (#157)', () => {
  it('keeps Lesson chat on Base with effort none in both states', () => {
    expect(settingsThatFit('lesson_chat', turn(BASE, 'none'))).toEqual(['off', 'on']);
    expect(settingsThatFit('lesson_chat', turn(ULTRA, 'none'))).toEqual([]);
    expect(settingsThatFit('lesson_chat', turn(BASE, 'low'))).toEqual([]);
  });

  it.each(['show_another_way', 'debrief', 'drill'] as const)('tells the state apart by the tier of %s', (kind) => {
    expect(settingsThatFit(kind, turn(BASE, 'low'))).toEqual(['off']);
    expect(settingsThatFit(kind, turn(ULTRA, 'low'))).toEqual(['on']);
    expect(settingsThatFit(kind, turn(ULTRA, 'max'))).toEqual([]);
    expect(settingsThatFit(kind, turn('some-other-model', 'low'))).toEqual([]);
    expect(settingsThatFit(kind, turn(null, null))).toEqual([]);
  });

  it('refuses a run that mixes both states', () => {
    expect(commonSettings([['off', 'on'], ['on']])).toEqual(['on']);
    expect(commonSettings([['off'], ['on']])).toEqual([]);
  });

  it('prices each tier at its regular price', () => {
    const usage = { inputTokens: 1_000_000, completionTokens: 1_000_000, cachedTokens: 500_000 };
    expect(costMicrousd('base', usage)).toBeCloseTo(150_000 + 3_000 + 1_200_000);
    expect(costMicrousd('ultra', usage)).toBeCloseTo(350_000 + 7_000 + 2_800_000);
  });
});
