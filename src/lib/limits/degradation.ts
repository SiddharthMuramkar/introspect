import type { QuotaRejectionReason } from './quotas';

export type DependencyDegradationMode =
  | 'lithosai_unavailable'
  | 'quota_exceeded'
  | 'guest_limit_reached'
  | 'spend_cap_reached'
  | 'answer_disclosure_paused'
  | 'pinecone_unavailable'
  | 'pinecone_ru_capped'
  | 'neon_unavailable'
  | 'auth_provider_unavailable';

export const DETERMINISTIC_AVAILABLE_FEATURES = [
  'deterministic_widget_rpcs',
  'topic_tests',
  'mock_exams',
  'saved_work',
  'zero_dollar_results',
] as const;

export const TUTOR_FALLBACK_AVAILABILITY_GUIDANCE =
  'Interactive activities, topic tests, mock exams, saved work, and your results remain available.' as const;

export interface TutorDegradationPayload {
  error: string;
  code: string;
  degradationMode:
    | 'lithosai_unavailable'
    | 'quota_exceeded'
    | 'guest_limit_reached'
    | 'spend_cap_reached'
    | 'answer_disclosure_paused';
  retryAfterSeconds: number | null;
  /** For a limit: when sending works again. The workspace shows it in the Learner's local time. */
  retryAt?: string;
  guidance: string;
  availableFeatures: readonly string[];
  /** Confirms Base max inference is NEVER downgraded under quota pressure or outages (ADR-0006). */
  inferenceDowngraded: false;
}

export function buildTutorDegradationPayload(params: {
  degradationMode: TutorDegradationPayload['degradationMode'];
  code: string;
  retryAfterSeconds: number | null;
  retryAt?: string;
  message?: string;
}): TutorDegradationPayload {
  const retryPart =
    params.retryAfterSeconds !== null && params.retryAfterSeconds > 0
      ? ` Please retry in about ${formatRetryDuration(params.retryAfterSeconds)}.`
      : ' Please retry shortly.';

  const defaultMessageByMode: Record<TutorDegradationPayload['degradationMode'], string> = {
    lithosai_unavailable: `The live Tutor inference service is temporarily unavailable.${retryPart}`,
    quota_exceeded: `You have reached your current Tutor usage limit.${retryPart}`,
    guest_limit_reached:
      "You've used your 5 free Tutor messages. Create a free account to keep asking the Tutor and save your progress.",
    spend_cap_reached: `Live Tutor inference is temporarily paused because the platform inference budget cap was reached.${retryPart}`,
    answer_disclosure_paused:
      'Live Tutor replies are temporarily paused during an automated integrity review and will resume once recovery is verified.',
  };

  return {
    error: params.message ?? defaultMessageByMode[params.degradationMode],
    code: params.code,
    degradationMode: params.degradationMode,
    retryAfterSeconds: params.retryAfterSeconds,
    ...(params.retryAt ? { retryAt: params.retryAt } : {}),
    guidance: TUTOR_FALLBACK_AVAILABILITY_GUIDANCE,
    availableFeatures: DETERMINISTIC_AVAILABLE_FEATURES,
    inferenceDowngraded: false,
  };
}

export function quotaReasonToDegradationMode(
  reason: QuotaRejectionReason
): 'quota_exceeded' | 'guest_limit_reached' | 'spend_cap_reached' {
  if (reason === 'GUEST_MESSAGE_LIMIT_REACHED') {
    return 'guest_limit_reached';
  }
  if (
    reason === 'GUEST_DAILY_SPEND_CAP_REACHED' ||
    reason === 'AGGREGATE_DAILY_SPEND_CAP_REACHED' ||
    reason === 'AGGREGATE_MONTHLY_SPEND_CAP_REACHED'
  ) {
    return 'spend_cap_reached';
  }
  return 'quota_exceeded';
}

function formatRetryDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.ceil(seconds / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.ceil(mins / 60);
  return `${hours}h`;
}

// ============================================================================
// Pinecone Degradation (Outage or 95% Discretionary RU Cap)
// ============================================================================

export interface PineconeDegradationPayload {
  degraded: true;
  code: 'PINECONE_UNAVAILABLE' | 'PINECONE_RU_95_CAP';
  degradationMode: 'pinecone_unavailable' | 'pinecone_ru_capped';
  useSavedVerifiedEvidence: boolean;
  savedCitationsAvailable: number;
  freshLookupUnavailable: true;
  message: string;
}

export function buildPineconeDegradationPayload(params: {
  reason: 'pinecone_unavailable' | 'pinecone_ru_capped';
  savedCitationsAvailable: number;
}): PineconeDegradationPayload {
  const hasSaved = params.savedCitationsAvailable > 0;
  return {
    degraded: true,
    code: params.reason === 'pinecone_ru_capped' ? 'PINECONE_RU_95_CAP' : 'PINECONE_UNAVAILABLE',
    degradationMode: params.reason,
    useSavedVerifiedEvidence: hasSaved,
    savedCitationsAvailable: params.savedCitationsAvailable,
    freshLookupUnavailable: true,
    message: hasSaved
      ? 'Fresh official documentation lookup is temporarily unavailable. Using already verified saved sources where sufficient; claims outside saved evidence cannot be freshly verified right now.'
      : 'Fresh official documentation lookup is temporarily unavailable and no saved evidence covers this query. Claims cannot be verified until retrieval recovers.',
  };
}

export function isPineconeOutageError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object') {
    const rec = err as { status?: unknown; statusCode?: unknown; code?: unknown; message?: unknown };
    if (typeof rec.status === 'number' && (rec.status >= 500 || rec.status === 429)) return true;
    if (typeof rec.statusCode === 'number' && (rec.statusCode >= 500 || rec.statusCode === 429)) {
      return true;
    }
    if (
      typeof rec.code === 'string' &&
      /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|UND_ERR/i.test(rec.code)
    ) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /pinecone|503|502|504|500|429|timeout|fetch failed|unavailable|econnreset|econnrefused/i.test(
    msg
  );
}

// ============================================================================
// Neon Postgres Degradation (Fail Closed + Unconfirmed Save + Local Draft Retained)
// ============================================================================

const NEON_OUTAGE_SQLSTATES = new Set([
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '08007',
  '08P01',
  '57P01',
  '57P02',
  '57P03',
  '53300',
]);

export function isNeonOutageError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'object') {
    const rec = err as { code?: unknown; cause?: unknown; message?: unknown };
    if (typeof rec.code === 'string') {
      if (NEON_OUTAGE_SQLSTATES.has(rec.code)) return true;
      if (/^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN|ENOTFOUND)$/i.test(rec.code)) {
        return true;
      }
    }
    if (rec.cause && rec.cause !== err && isNeonOutageError(rec.cause)) {
      return true;
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /connection terminated|connect econnrefused|timeout expired|timeout exceeded when trying to connect|too many clients|cannot connect|database.*unavailable|neon.*unavailable|the database system is starting up|terminating connection/i.test(
    msg
  );
}

export interface NeonOutagePayload {
  error: string;
  code: 'NEON_UNAVAILABLE';
  degradationMode: 'neon_unavailable';
  failedClosed: true;
  saveConfirmed: false;
  retainLocalDraft: true;
  retryAfterSeconds: number;
}

export function buildNeonOutagePayload(options?: {
  operation?: 'ownership_check' | 'mutation' | 'read';
  retryAfterSeconds?: number;
}): NeonOutagePayload {
  const op = options?.operation ?? 'mutation';
  const error =
    op === 'ownership_check'
      ? 'Account verification and data storage are temporarily unavailable. Access is blocked for safety and your local draft has been preserved.'
      : 'Could not confirm save because storage is temporarily unavailable. Your local draft has been preserved and will not be overwritten.';
  return {
    error,
    code: 'NEON_UNAVAILABLE',
    degradationMode: 'neon_unavailable',
    failedClosed: true,
    saveConfirmed: false,
    retainLocalDraft: true,
    retryAfterSeconds: options?.retryAfterSeconds ?? 15,
  };
}

export type NeonFailClosedResult<T> =
  | { ok: true; value: T; saveConfirmed: true }
  | { ok: false; status: 503; payload: NeonOutagePayload };

/**
 * Wraps ownership checks and mutations so any Neon/Postgres outage fails closed
 * (`503 neon_unavailable`), marks saves unconfirmed (`saveConfirmed: false`), and
 * instructs the client to retain local drafts (`retainLocalDraft: true`).
 */
export async function executeWithNeonFailClosed<T>(
  operation: 'ownership_check' | 'mutation' | 'read',
  fn: () => Promise<T>
): Promise<NeonFailClosedResult<T>> {
  try {
    const value = await fn();
    return { ok: true, value, saveConfirmed: true };
  } catch (err) {
    if (isNeonOutageError(err)) {
      return {
        ok: false,
        status: 503,
        payload: buildNeonOutagePayload({ operation }),
      };
    }
    throw err;
  }
}

// ============================================================================
// WorkOS Auth Degradation (Existing Valid Sessions Continue; Sign-In/Renewal -> 503)
// ============================================================================

export function getWorkOsErrorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const { status, statusCode } = error as { status?: unknown; statusCode?: unknown };
  return [status, statusCode].find(
    (value): value is number => typeof value === 'number' && value >= 400 && value <= 599
  );
}

function hasStructuredWorkOsRejectionCode(error: object): boolean {
  const rec = error as {
    code?: unknown;
    error?: unknown;
    errors?: unknown;
    rawData?: { code?: unknown; error?: unknown; errors?: unknown } | null;
  };
  if (typeof rec.code === 'string' && rec.code.trim().length > 0) return true;
  if (typeof rec.error === 'string' && rec.error.trim().length > 0) return true;
  if (Array.isArray(rec.errors) && rec.errors.length > 0) return true;
  const rawData = rec.rawData;
  if (rawData && typeof rawData === 'object') {
    if (typeof rawData.code === 'string' && rawData.code.trim().length > 0) return true;
    if (typeof rawData.error === 'string' && rawData.error.trim().length > 0) return true;
    if (Array.isArray(rawData.errors) && rawData.errors.length > 0) return true;
  }
  return false;
}

export function isWorkOsOutageError(error: unknown): boolean {
  const visited = new Set<object>();
  while (error && typeof error === 'object' && !visited.has(error)) {
    visited.add(error);

    const status = getWorkOsErrorStatus(error);
    if (status !== undefined) {
      if (status === 408 || status === 429 || status >= 500) {
        return true;
      }
      // Code-less 403 responses (e.g. edge/WAF JSON blocks with no WorkOS code/errors)
      // are upstream availability outages, not learner credential rejections.
      if (status === 403 && !hasStructuredWorkOsRejectionCode(error)) {
        return true;
      }
      return false;
    }

    const { code, cause, name, message } = error as {
      code?: unknown;
      cause?: unknown;
      name?: unknown;
      message?: unknown;
    };
    if (
      name === 'TimeoutError' ||
      name === 'ParseError' ||
      (typeof code === 'string' &&
        /^(ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|UND_ERR_[A-Z_]+)$/i.test(code))
    ) {
      return true;
    }
    if (
      typeof message === 'string' &&
      /^(?:Unexpected error:\s*)?ParseError:/i.test(message)
    ) {
      return true;
    }
    if (!cause && typeof message === 'string' && /^(fetch failed|network error)$/i.test(message)) {
      return true;
    }
    error = cause;
  }
  return false;
}

export interface WorkOsOutagePayload {
  error: string;
  code: 'AUTH_PROVIDER_UNAVAILABLE';
  degradationMode: 'auth_provider_unavailable';
  retryAfterSeconds: number;
}

type WorkOsFlow = 'existing_session' | 'sign_in' | 'session_renewal';

export function buildWorkOsOutagePayload(
  flow: WorkOsFlow,
  retryAfterSeconds = 30
): WorkOsOutagePayload {
  return {
    error:
      flow === 'sign_in'
        ? 'Sign-in is temporarily unavailable while our authentication provider recovers. Please try again shortly.'
        : 'Session renewal is temporarily unavailable while our authentication provider recovers. Please try again shortly.',
    code: 'AUTH_PROVIDER_UNAVAILABLE',
    degradationMode: 'auth_provider_unavailable',
    retryAfterSeconds,
  };
}

export type WorkOsDegradationResult<TSession> =
  | {
      allowed: true;
      session: TSession;
      degraded: boolean;
      canRenewSession: boolean;
    }
  | {
      allowed: false;
      status: 503;
      payload: WorkOsOutagePayload;
    };

/**
 * Implements WorkOS graceful degradation:
 * - If a learner already holds a valid, non-expired existing session, allow requests to continue
 *   even when WorkOS sign-in/JWKS/renewal endpoints are experiencing an outage.
 * - For sign-in or session renewal (no valid existing session, or explicit renewal/sign-in flow),
 *   return a clean `503 auth_provider_unavailable` temporary error rather than a 500 crash.
 */
export async function evaluateWorkOsWithDegradation<TSession>(params: {
  flow: WorkOsFlow;
  verifyExistingSession?: () => Promise<TSession | null>;
  callWorkOsProvider: () => Promise<TSession | null>;
  retryAfterSeconds?: number;
}): Promise<WorkOsDegradationResult<TSession>> {
  const outagePayload = buildWorkOsOutagePayload(params.flow, params.retryAfterSeconds);

  if (params.flow === 'existing_session' && params.verifyExistingSession) {
    const existing = await params.verifyExistingSession();
    if (existing) {
      return {
        allowed: true,
        session: existing,
        degraded: false,
        canRenewSession: true,
      };
    }
  }

  try {
    const resolved = await params.callWorkOsProvider();
    if (resolved) {
      return {
        allowed: true,
        session: resolved,
        degraded: false,
        canRenewSession: true,
      };
    }
  } catch (err) {
    if (isWorkOsOutageError(err)) {
      if (params.flow === 'existing_session' && params.verifyExistingSession) {
        const fallbackExisting = await params.verifyExistingSession().catch(() => null);
        if (fallbackExisting) {
          return {
            allowed: true,
            session: fallbackExisting,
            degraded: true,
            canRenewSession: false,
          };
        }
      }
      return {
        allowed: false,
        status: 503,
        payload: outagePayload,
      };
    }
    throw err;
  }

  return {
    allowed: false,
    status: 503,
    payload: outagePayload,
  };
}
