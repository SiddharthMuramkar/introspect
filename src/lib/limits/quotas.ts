import { TUTOR_MAX_COMPLETION_TOKENS } from '@/lib/ai/turn-policy';
import { isTestAdaptersEnabled } from '@/lib/testing/adapters';
import { MICROUSD_PER_USD, computeTutorTurnReservation } from './pricing';

export type TutorQuotaMode = 'lesson' | 'debrief' | 'drill';

export type QuotaRejectionReason =
  | 'TURN_FENCED'
  | 'ASSESSMENT_LOCK_ACTIVE'
  | 'IN_FLIGHT_TURN_EXCEEDED'
  | 'GUEST_MESSAGE_LIMIT_REACHED'
  | 'STARTS_PER_MINUTE_EXCEEDED'
  | 'DAILY_LOGICAL_TURNS_EXCEEDED'
  | 'DAILY_COMPLETION_TOKENS_EXCEEDED'
  | 'GUEST_DAILY_SPEND_CAP_REACHED'
  | 'AGGREGATE_DAILY_SPEND_CAP_REACHED'
  | 'AGGREGATE_MONTHLY_SPEND_CAP_REACHED';

export interface TutorQuotaConfig {
  /** Max concurrent active Tutor turns per learner (spec: 1). */
  maxInFlightPerLearner: number;
  /** Active reservation / turn lease expiry window in ms (spec: 150s). */
  inFlightLeaseMs: number;
  /** Max lifetime Tutor messages per guest visitor (spec: 5). */
  guestMaxMessages: number;
  /** Max new logical Tutor turn starts per rolling 60s per learner (spec: 5). */
  maxStartsPerMinute: number;
  /** Rolling starts rate-limit window in ms (spec: 60,000ms). */
  startsWindowMs: number;
  /** Max distinct logical Tutor turns per rolling 24h per learner (#158: 100). */
  maxLogicalTurnsPer24h: number;
  /** Max billed/reserved completion tokens per rolling 24h per learner (spec: 250,000). */
  maxCompletionTokensPer24h: number;
  /** Rolling 24h window in ms. */
  rolling24hWindowMs: number;
  /** Aggregate inference cap per UTC day across ALL guests in micro-USD (spec: $1/day within $10/day cap). */
  guestAggregateDailyCapMicrousd: number;
  /** Aggregate inference cap per UTC day across ALL learners in micro-USD (spec: $10/day). */
  aggregateDailyCapMicrousd: number;
  /** Aggregate inference cap per UTC calendar month across ALL learners in micro-USD (spec: $200/month). */
  aggregateMonthlyCapMicrousd: number;
  /** Spend warning alert threshold ratio (spec: 70%). */
  spendAlert70Ratio: number;
  /** Spend critical alert threshold ratio (spec: 90%). */
  spendAlert90Ratio: number;
  /** Output tokens reserved when a caller names no amount. The Tutor route names one per turn kind. */
  reservedCompletionTokensPerAttempt: number;
  /** Micro-USD reserved when a caller names no amount (Base prices). */
  reservedCostMicrousdPerAttempt: number;
}

const DEFAULT_RESERVATION = computeTutorTurnReservation({
  tier: 'base',
  maxCompletionTokens: TUTOR_MAX_COMPLETION_TOKENS,
});

export const DEFAULT_TUTOR_QUOTA_CONFIG: Readonly<TutorQuotaConfig> = Object.freeze({
  maxInFlightPerLearner: 1,
  inFlightLeaseMs: 150_000,
  guestMaxMessages: 5,
  maxStartsPerMinute: 5,
  startsWindowMs: 60_000,
  maxLogicalTurnsPer24h: 100,
  maxCompletionTokensPer24h: 250_000,
  rolling24hWindowMs: 24 * 60 * 60 * 1000,
  guestAggregateDailyCapMicrousd: 1 * MICROUSD_PER_USD, // $1.00/day guest pool
  aggregateDailyCapMicrousd: 10 * MICROUSD_PER_USD, // $10.00/day
  aggregateMonthlyCapMicrousd: 200 * MICROUSD_PER_USD, // $200.00/month
  spendAlert70Ratio: 0.7,
  spendAlert90Ratio: 0.9,
  reservedCompletionTokensPerAttempt: DEFAULT_RESERVATION.reservedCompletionTokens,
  reservedCostMicrousdPerAttempt: DEFAULT_RESERVATION.reservedCostMicrousd,
});

declare global {
  var __introspectTutorQuotaConfigOverride: Partial<TutorQuotaConfig> | null | undefined;
}

/**
 * Test-only override seam for exercising tight quota/spend caps through HTTP routes.
 * Strictly disabled in production builds/deployments.
 */
export function setTutorQuotaConfigOverrideForTests(
  override: Partial<TutorQuotaConfig> | null
): void {
  if (override !== null && !isTestAdaptersEnabled()) {
    throw new Error('Quota config overrides cannot be registered outside test mode.');
  }
  globalThis.__introspectTutorQuotaConfigOverride = override;
}

export function resolveTutorQuotaConfig(
  override?: Partial<TutorQuotaConfig>
): TutorQuotaConfig {
  const testOverride = isTestAdaptersEnabled()
    ? globalThis.__introspectTutorQuotaConfigOverride ?? undefined
    : undefined;
  return {
    ...DEFAULT_TUTOR_QUOTA_CONFIG,
    ...(testOverride ?? {}),
    ...(override ?? {}),
  };
}

export function isAggregateSpendCapReason(reason: QuotaRejectionReason): boolean {
  return (
    reason === 'GUEST_DAILY_SPEND_CAP_REACHED' ||
    reason === 'AGGREGATE_DAILY_SPEND_CAP_REACHED' ||
    reason === 'AGGREGATE_MONTHLY_SPEND_CAP_REACHED'
  );
}

export function quotaRejectionToHttpStatus(reason: QuotaRejectionReason): 403 | 409 | 429 | 503 {
  if (reason === 'ASSESSMENT_LOCK_ACTIVE') return 403;
  if (reason === 'IN_FLIGHT_TURN_EXCEEDED' || reason === 'TURN_FENCED') return 409;
  if (isAggregateSpendCapReason(reason)) return 503;
  return 429;
}

/**
 * Shared canonical `turn_key` SQL expression used by `reserveTutorAttemptBudget`
 * and guest usage counters (`getGuestTutorUsage`) so UI counts and quota enforcement
 * count billable turns identically (tutor-quota-F11 / observability-spend-telemetry-F11).
 */
export function spendReservationTurnKeySql(alias = ''): string {
  const p = alias ? `${alias}.` : '';
  return `CASE
  WHEN ${p}turn_id IS NOT NULL THEN 'turn:' || ${p}turn_id
  WHEN ${p}attempt_number = 1
    AND ${p}logical_turn_id IS NOT NULL
    AND ROW_NUMBER() OVER (
          PARTITION BY ${p}logical_turn_id, ${p}attempt_number
          ORDER BY ${p}created_at ASC, ${p}id ASC
        ) > 1
    THEN 'dup:' || ${p}id
  ELSE 'lt:' || COALESCE(${p}logical_turn_id, ${p}id)
END`;
}

export const SPEND_RESERVATION_TURN_KEY_SQL = spendReservationTurnKeySql();
