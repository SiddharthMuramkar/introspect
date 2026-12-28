/**
 * Which LithosAI tier and reasoning effort each kind of Tutor turn uses, and how many tokens it
 * may produce (ADR-0009). Server-side only: no request, session or page can choose another one.
 * This file imports nothing, so pricing and limits can read it without an import cycle.
 */
export type TutorTurnKind = 'lesson_chat' | 'show_another_way' | 'debrief' | 'drill';
export type TutorTier = 'base' | 'ultra';
export type TutorReasoningEffort = 'none' | 'low';

export const LITHOSAI_MODEL_ID_BY_TIER = Object.freeze({
  base: 'deepseek-ai/DeepSeek-V4.1-Flash',
  ultra: 'deepseek-ai/DeepSeek-V4.1-Flash-ultra',
} as const satisfies Record<TutorTier, string>);

/** The Base model, which answers every Lesson chat turn. */
export const LITHOSAI_MODEL_ID = LITHOSAI_MODEL_ID_BY_TIER.base;

interface TutorInference {
  readonly tier: TutorTier;
  readonly reasoningEffort: TutorReasoningEffort;
}

export interface TutorTurnPolicyRow {
  /** Used while `TUTOR_ULTRA_ENABLED` is off. */
  readonly ultraOff: TutorInference;
  /** Used while `TUTOR_ULTRA_ENABLED` is `1`. */
  readonly ultraOn: TutorInference;
  /** Most output tokens, reasoning included, that a whole turn may produce and reserves. */
  readonly maxCompletionTokens: number;
}

/**
 * A Debrief turn becomes extra practice (`drill`) only once it opens an activity, after its amount
 * is reserved. The two rows must therefore stay equal unless the engine also raises the reservation.
 */
export const TUTOR_TURN_POLICY: Readonly<Record<TutorTurnKind, TutorTurnPolicyRow>> = Object.freeze({
  lesson_chat: {
    ultraOff: { tier: 'base', reasoningEffort: 'none' },
    ultraOn: { tier: 'base', reasoningEffort: 'none' },
    maxCompletionTokens: 4_096,
  },
  show_another_way: {
    ultraOff: { tier: 'base', reasoningEffort: 'low' },
    ultraOn: { tier: 'ultra', reasoningEffort: 'low' },
    maxCompletionTokens: 16_384,
  },
  debrief: {
    ultraOff: { tier: 'base', reasoningEffort: 'low' },
    ultraOn: { tier: 'ultra', reasoningEffort: 'low' },
    maxCompletionTokens: 16_384,
  },
  drill: {
    ultraOff: { tier: 'base', reasoningEffort: 'low' },
    ultraOn: { tier: 'ultra', reasoningEffort: 'low' },
    maxCompletionTokens: 16_384,
  },
});

/** Every effort the table contains, for checks that must follow the table. */
export const TUTOR_ALLOWED_REASONING_EFFORTS: readonly TutorReasoningEffort[] = Object.freeze([
  ...new Set(
    Object.values(TUTOR_TURN_POLICY).flatMap((row) => [
      row.ultraOff.reasoningEffort,
      row.ultraOn.reasoningEffort,
    ])
  ),
]);

export const TUTOR_MAX_INPUT_TOKENS = 32_768 as const;
/** The largest output limit in the table. A turn's own limit comes from `resolveTutorTurnPolicy`. */
export const TUTOR_MAX_COMPLETION_TOKENS = Math.max(
  ...Object.values(TUTOR_TURN_POLICY).map((row) => row.maxCompletionTokens)
);

/** Off unless the server variable is exactly `1`, so a missing or mistyped value stays on Base. */
export function isTutorUltraEnabled(): boolean {
  return process.env.TUTOR_ULTRA_ENABLED === '1';
}

export interface ResolvedTutorTurnPolicy extends TutorInference {
  readonly modelId: string;
  readonly maxCompletionTokens: number;
}

export function resolveTutorTurnPolicy(turnKind: TutorTurnKind): ResolvedTutorTurnPolicy {
  const row = TUTOR_TURN_POLICY[turnKind];
  if (!row) {
    throw new Error(`Unsupported Tutor turn kind: ${String(turnKind)}`);
  }
  const inference = isTutorUltraEnabled() ? row.ultraOn : row.ultraOff;
  return {
    ...inference,
    modelId: LITHOSAI_MODEL_ID_BY_TIER[inference.tier],
    maxCompletionTokens: row.maxCompletionTokens,
  };
}

export function resolveTutorReasoningEffort(turnKind: TutorTurnKind): TutorReasoningEffort {
  return resolveTutorTurnPolicy(turnKind).reasoningEffort;
}
