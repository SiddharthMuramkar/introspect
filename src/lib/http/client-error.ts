/**
 * Safely extracts a human-readable string error message from an unknown JSON
 * error response body (including nested edge/WAF/platform error objects like
 * `{ error: { code, message } }`), preventing React #31 crashes and
 * `"[object Object]"` leaks in learner-facing UI.
 */
export function extractClientErrorMessage(
  body: unknown,
  fallback: string,
  status?: number
): string {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const record = body as Record<string, unknown>;

    if (typeof record.message === 'string') {
      const trimmed = record.message.trim();
      if (trimmed.length > 0) return trimmed;
    }

    if (typeof record.error === 'string') {
      const trimmed = record.error.trim();
      if (trimmed.length > 0) return trimmed;
    }

    if (record.error && typeof record.error === 'object' && !Array.isArray(record.error)) {
      const nested = record.error as Record<string, unknown>;
      if (typeof nested.message === 'string') {
        const trimmed = nested.message.trim();
        if (trimmed.length > 0) return trimmed;
      }
    }
  }

  if (status === 429) {
    return 'Too many requests right now. Wait a moment and try again.';
  }

  return fallback;
}
