import type { TutorTurnKind } from '../../src/lib/ai/lithosai';

/**
 * What a deployment should report for each kind of turn, in both states of TUTOR_ULTRA_ENABLED.
 * The table is written out here, not imported from the app, so the check stays independent of the
 * code it checks: a wrong app table can't also move the expectation.
 */
export type UltraSetting = 'off' | 'on';
export type TutorTier = 'base' | 'ultra';

const TIER_BY_MODEL_ID = new Map<string, TutorTier>([
  ['deepseek-ai/DeepSeek-V4.1-Flash', 'base'],
  ['deepseek-ai/DeepSeek-V4.1-Flash-ultra', 'ultra'],
]);

/** Regular prices in micro-USD per token, without the early discount. */
const PRICES: Record<TutorTier, { input: number; cached: number; completion: number }> = {
  base: { input: 0.3, cached: 0.006, completion: 1.2 },
  ultra: { input: 0.7, cached: 0.014, completion: 2.8 },
};

export interface ObservedTutorPolicy {
  observedModelId: string | null;
  observedReasoningEffort: string | null;
}

export function tierOfModel(modelId: string | null): TutorTier | null {
  return (modelId && TIER_BY_MODEL_ID.get(modelId)) || null;
}

/** The settings that explain what this turn reported. Lesson chat looks the same in both. */
export function settingsThatFit(kind: TutorTurnKind, turn: ObservedTutorPolicy): UltraSetting[] {
  const tier = tierOfModel(turn.observedModelId);
  if (kind === 'lesson_chat') {
    return tier === 'base' && turn.observedReasoningEffort === 'none' ? ['off', 'on'] : [];
  }
  if (!tier || turn.observedReasoningEffort !== 'low') return [];
  return [tier === 'ultra' ? 'on' : 'off'];
}

/** One run must fit one setting: a mix means that a redeploy happened in the middle. */
export function commonSettings(turns: readonly UltraSetting[][]): UltraSetting[] {
  return (['off', 'on'] as const).filter((setting) => turns.every((fits) => fits.includes(setting)));
}

export function costMicrousd(
  tier: TutorTier,
  usage: { inputTokens: number; completionTokens: number; cachedTokens: number | null }
): number {
  const price = PRICES[tier];
  const cached = Math.min(usage.inputTokens, usage.cachedTokens ?? 0);
  return (
    (usage.inputTokens - cached) * price.input +
    cached * price.cached +
    usage.completionTokens * price.completion
  );
}
