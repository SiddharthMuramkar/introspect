export type AuthFormState = {
  status: 'idle' | 'error' | 'sent';
  code?: string;
  message?: string;
  email?: string;
};

export const IDLE_AUTH_STATE: AuthFormState = { status: 'idle' };

/** Every message the auth screens can show for an error code. */
export const AUTH_MESSAGES = {
  invalid_credentials: 'Wrong email or password.',
  invalid_input: 'Check the highlighted fields and try again.',
  sign_up_closed: "New accounts aren't open right now.",
  sign_up_failed: "We couldn't create that account. Try signing in instead.",
  weak_password: 'Choose a stronger password. Longer is better, and avoid common words or your email.',
  invalid_code: "That code isn't right. Check the latest email and try again.",
  verification_expired: 'That code has expired. Sign in again to get a new one.',
  rate_limited: 'Too many attempts. Wait a minute and try again.',
  service_unavailable: 'Sign-in is temporarily unavailable. Try again shortly.',
  invalid_token: 'That reset link is no longer valid. Ask for a new one.',
  forbidden_origin: "This request didn't come from this site. Reload the page and try again.",
  unsupported_sign_in: "This account needs a sign-in method we don't support yet.",
  sign_in_expired: 'That sign-in attempt expired. Please try again.',
  sign_in_failed: "We couldn't complete sign-in. Please try again.",
} as const;

export type AuthErrorCode = keyof typeof AUTH_MESSAGES;

export function authError(code: AuthErrorCode, email?: string): AuthFormState {
  return { status: 'error', code, message: AUTH_MESSAGES[code], ...(email ? { email } : {}) };
}

/** Maps an untrusted `?error=` value to a fixed message. The raw value is never rendered. */
export function authMessageFor(code: unknown): string | null {
  return typeof code === 'string' && Object.hasOwn(AUTH_MESSAGES, code)
    ? AUTH_MESSAGES[code as AuthErrorCode]
    : null;
}
