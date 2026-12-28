import {
  TUTOR_MAX_INPUT_TOKENS,
  type ResolvedTutorTurnPolicy,
  type TutorTier,
} from '@/lib/ai/turn-policy';

/** $1.00 USD expressed in integer micro-dollars (zero floating-point drift). */
export const MICROUSD_PER_USD = 1_000_000 as const;

/** Regular token prices of one LithosAI tier in integer micro-USD per 1,000,000 tokens. */
export interface LithosTokenPricing {
  readonly inputMicrousdPer1M: number;
  readonly cachedInputMicrousdPer1M: number;
  /** Reasoning tokens count as output. */
  readonly completionMicrousdPer1M: number;
}

/**
 * Regular prices from the provider's console on 27 December 2026 (ADR-0009). An early discount
 * halves them for now, but the caps must still hold on the day it ends, so the app books these.
 *
 * | Tier  | Input | Cached input | Output |
 * | Base  | $0.30 | $0.006       | $1.20  |
 * | Ultra | $0.70 | $0.014       | $2.80  |
 */
export const LITHOSAI_PRICING_BY_TIER: Readonly<Record<TutorTier, LithosTokenPricing>> =
  Object.freeze({
    base: {
      inputMicrousdPer1M: 300_000,
      cachedInputMicrousdPer1M: 6_000,
      completionMicrousdPer1M: 1_200_000,
    },
    ultra: {
      inputMicrousdPer1M: 700_000,
      cachedInputMicrousdPer1M: 14_000,
      completionMicrousdPer1M: 2_800_000,
    },
  });

export interface AttemptTokenUsage {
  inputTokens: number;
  completionTokens: number;
  cachedTokens?: number;
}

function ceilDivBigInt(numerator: bigint, denominator: bigint): bigint {
  if (numerator <= 0n) return 0n;
  return (numerator + denominator - 1n) / denominator;
}

function toTokenCount(value: number | undefined): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value!)) : 0;
}

/**
 * Exact cost in integer micro-USD of a turn's provider responses, each at the regular price of its
 * own tier. The sum is rounded up once (BigInt, zero floating-point drift).
 */
export function computeTutorTurnCostMicrousd(
  responses: ReadonlyArray<AttemptTokenUsage & { tier: TutorTier }>
): number {
  let weightedTokens = 0n;
  for (const { tier, ...usage } of responses) {
    const pricing = LITHOSAI_PRICING_BY_TIER[tier];
    const input = toTokenCount(usage.inputTokens);
    const cached = Math.min(input, toTokenCount(usage.cachedTokens));
    weightedTokens +=
      BigInt(input - cached) * BigInt(pricing.inputMicrousdPer1M) +
      BigInt(cached) * BigInt(pricing.cachedInputMicrousdPer1M) +
      BigInt(toTokenCount(usage.completionTokens)) * BigInt(pricing.completionMicrousdPer1M);
  }
  return Number(ceilDivBigInt(weightedTokens, 1_000_000n));
}

/** Cost of one response, or of several from the same tier. */
export function computeLithosAttemptCostMicrousd(
  usage: AttemptTokenUsage,
  tier: TutorTier = 'base'
): number {
  return computeTutorTurnCostMicrousd([{ ...usage, tier }]);
}

export interface TutorTurnReservation {
  reservedCompletionTokens: number;
  reservedCostMicrousd: number;
}

/**
 * The most a turn can use: every input token uncached and every allowed output token, at the
 * price of its tier. A chat turn that becomes a new view is covered by the amount of the new view.
 */
export function computeTutorTurnReservation(
  policy: Pick<ResolvedTutorTurnPolicy, 'tier' | 'maxCompletionTokens'>
): TutorTurnReservation {
  return {
    reservedCompletionTokens: policy.maxCompletionTokens,
    reservedCostMicrousd: computeLithosAttemptCostMicrousd(
      { inputTokens: TUTOR_MAX_INPUT_TOKENS, completionTokens: policy.maxCompletionTokens },
      policy.tier
    ),
  };
}

export type PineconeRuOperation = 'search_docs' | 'preload' | 'rerank' | 'eval' | 'ingest';

export interface PineconeRuPricingConfig {
  /** Monthly Read Unit (RU) operating budget for alerting & 95% discretionary cap. */
  readonly monthlyRuBudget: number;
  /** Builder reference pricing in integer micro-USD per 1,000,000 Read Units. */
  readonly ruMicrousdPer1M: number;
  readonly alert70Ratio: number;
  readonly alert90Ratio: number;
  readonly discretionaryCap95Ratio: number;
  readonly estimatedRuByOperation: Readonly<Record<PineconeRuOperation, number>>;
}

export const PINECONE_RU_PRICING: PineconeRuPricingConfig = Object.freeze({
  monthlyRuBudget: 1_000_000,
  ruMicrousdPer1M: 16_000_000, // $16.00 / 1M RU
  alert70Ratio: 0.7,
  alert90Ratio: 0.9,
  discretionaryCap95Ratio: 0.95,
  estimatedRuByOperation: Object.freeze({
    search_docs: 10,
    preload: 4,
    rerank: 5,
    eval: 10,
    ingest: 1,
  }),
});

export function formatMicrousdAsUsd(microusd: number): string {
  const sign = microusd < 0 ? '-' : '';
  const abs = Math.abs(Math.round(microusd));
  const dollars = Math.floor(abs / MICROUSD_PER_USD);
  const fraction = String(abs % MICROUSD_PER_USD).padStart(6, '0');
  return `${sign}$${dollars}.${fraction}`;
}
