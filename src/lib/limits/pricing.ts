/** $1.00 USD expressed in integer micro-dollars (zero floating-point drift). */
export const MICROUSD_PER_USD = 1_000_000 as const;

/** Locked Base 1214 / turn-scoped reasoning / auto policy constants (kept cycle-free from ai/lithosai.ts; ADR-0006 & ADR-0007). */
const LOCKED_LITHOSAI_MODEL_ID = 'deepseek-ai/DeepSeek-V4.1-Flash' as const;
const ALLOWED_LITHOSAI_REASONING_LEVELS = Object.freeze(['none', 'low'] as const);
const LOCKED_LITHOSAI_TOOL_CHOICE = 'auto' as const;
const LOCKED_MAX_ATTEMPT_INPUT_TOKENS = 32_768 as const;
const LOCKED_MAX_ATTEMPT_COMPLETION_TOKENS = 32_768 as const;

export interface LithosTokenPricing {
  readonly modelId: typeof LOCKED_LITHOSAI_MODEL_ID;
  readonly tier: 'base';
  readonly checkpoint: '1214';
  /** Turn-scoped reasoning levels allowed by server policy — NO turn uses "max" (ADR-0007). */
  readonly allowedReasoningLevels: typeof ALLOWED_LITHOSAI_REASONING_LEVELS;
  readonly lockedToolChoice: typeof LOCKED_LITHOSAI_TOOL_CHOICE;
  /** Integer micro-USD per 1,000,000 uncached input tokens. */
  readonly inputMicrousdPer1M: number;
  /** Integer micro-USD per 1,000,000 cached prefix input tokens. */
  readonly cachedInputMicrousdPer1M: number;
  /** Integer micro-USD per 1,000,000 completion tokens (including thinking tokens). */
  readonly completionMicrousdPer1M: number;
  readonly maxAttemptInputTokens: number;
  readonly maxAttemptCompletionTokens: number;
}

/**
 * LithosAI Base `1214` (`deepseek-ai/DeepSeek-V4.1-Flash`) regular token pricing
 * table in integer micro-USD (recorded from LithosAI pricing in Issue #50 / Ticket #58).
 *
 * Regular Base rates (conservative over early-access $0.60/1M output):
 * - Uncached input:   $0.15  / 1M tokens   (150,000 microusd / 1M)
 * - Cached input:     $0.003 / 1M tokens     (3,000 microusd / 1M)
 * - Completion+think: $1.20  / 1M tokens (1,200,000 microusd / 1M)
 *
 * Worst-case single provider attempt (32,768 input + 32,768 completion):
 * - Input ceiling:      4,915.2 microusd ($0.0049152)
 * - Completion ceiling: 39,321.6 microusd ($0.0393216)
 * - Total ceiling:      44,237 microusd ($0.044237, BigInt ceiling division)
 */
export const LITHOSAI_BASE_PRICING: LithosTokenPricing = Object.freeze({
  modelId: LOCKED_LITHOSAI_MODEL_ID,
  tier: 'base',
  checkpoint: '1214',
  allowedReasoningLevels: ALLOWED_LITHOSAI_REASONING_LEVELS,
  lockedToolChoice: LOCKED_LITHOSAI_TOOL_CHOICE,
  inputMicrousdPer1M: 150_000,
  cachedInputMicrousdPer1M: 3_000,
  completionMicrousdPer1M: 1_200_000,
  maxAttemptInputTokens: LOCKED_MAX_ATTEMPT_INPUT_TOKENS,
  maxAttemptCompletionTokens: LOCKED_MAX_ATTEMPT_COMPLETION_TOKENS,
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

/**
 * Computes exact integer micro-USD cost for a LithosAI Base attempt using
 * BigInt ceiling division (zero floating-point drift).
 */
export function computeLithosAttemptCostMicrousd(
  usage: AttemptTokenUsage,
  pricing: Pick<
    LithosTokenPricing,
    'inputMicrousdPer1M' | 'cachedInputMicrousdPer1M' | 'completionMicrousdPer1M'
  > = LITHOSAI_BASE_PRICING
): number {
  const safeInput = Math.max(0, Math.floor(Number.isFinite(usage.inputTokens) ? usage.inputTokens : 0));
  const safeCached = Math.max(
    0,
    Math.min(
      safeInput,
      Math.floor(Number.isFinite(usage.cachedTokens ?? 0) ? (usage.cachedTokens ?? 0) : 0)
    )
  );
  const uncachedInput = safeInput - safeCached;
  const safeCompletion = Math.max(
    0,
    Math.floor(Number.isFinite(usage.completionTokens) ? usage.completionTokens : 0)
  );

  const weightedTokens =
    BigInt(uncachedInput) * BigInt(pricing.inputMicrousdPer1M) +
    BigInt(safeCached) * BigInt(pricing.cachedInputMicrousdPer1M) +
    BigInt(safeCompletion) * BigInt(pricing.completionMicrousdPer1M);

  return Number(ceilDivBigInt(weightedTokens, 1_000_000n));
}

export interface WorstCaseAttemptReservation {
  reservedInputTokens: number;
  reservedCompletionTokens: number;
  reservedCostMicrousd: number;
}

/**
 * Returns the conservative worst-case per-attempt cash & completion-token reservation
 * ceiling (`32,768` uncached input + `32,768` completion tokens) for LithosAI Base.
 */
export function computeWorstCaseAttemptReservation(
  pricing: LithosTokenPricing = LITHOSAI_BASE_PRICING
): WorstCaseAttemptReservation {
  const reservedCostMicrousd = computeLithosAttemptCostMicrousd(
    {
      inputTokens: pricing.maxAttemptInputTokens,
      completionTokens: pricing.maxAttemptCompletionTokens,
      cachedTokens: 0,
    },
    pricing
  );
  return {
    reservedInputTokens: pricing.maxAttemptInputTokens,
    reservedCompletionTokens: pricing.maxAttemptCompletionTokens,
    reservedCostMicrousd,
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

export function computePineconeRuCostMicrousd(
  ruUnits: number,
  ruMicrousdPer1M: number = PINECONE_RU_PRICING.ruMicrousdPer1M
): number {
  if (!Number.isFinite(ruUnits) || ruUnits <= 0) return 0;
  // Scale RU to 1e-4 precision (matches NUMERIC(12,4)) for exact BigInt arithmetic
  const scaledRu = BigInt(Math.round(ruUnits * 10_000));
  return Number(ceilDivBigInt(scaledRu * BigInt(ruMicrousdPer1M), 10_000_000_000n));
}

export function formatMicrousdAsUsd(microusd: number): string {
  const sign = microusd < 0 ? '-' : '';
  const abs = Math.abs(Math.round(microusd));
  const dollars = Math.floor(abs / MICROUSD_PER_USD);
  const fraction = String(abs % MICROUSD_PER_USD).padStart(6, '0');
  return `${sign}$${dollars}.${fraction}`;
}
