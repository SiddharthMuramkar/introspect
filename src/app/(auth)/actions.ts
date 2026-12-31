'use server';

import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getWorkOS, saveSession } from '@workos-inc/authkit-nextjs';
import { isRefusedNewLearner } from '@/lib/auth/admission';
import {
  applyInitialChosenExamOnSignIn,
  readChosenExamCookie,
} from '@/lib/auth/chosen-exam';
import { authError, type AuthErrorCode, type AuthFormState } from '@/lib/auth/form-state';
import {
  clearGuestSessionCookie,
  readGuestCookiePayload,
  transferGuestProgressToLearner,
} from '@/lib/auth/guest';
import { readPendingVerification, setPendingVerification } from '@/lib/auth/pending-verification';
import {
  authReturnTo,
  clientDetails,
  isWorkOsConfigured,
  requestFromHeaders,
} from '@/lib/auth/request-context';
import { getTrustedAppOrigin, verifySameOrigin } from '@/lib/auth/security';
import { isSignUpEnabled } from '@/lib/auth/sign-up-policy';
import { stopTransferredGuestTurns } from '@/lib/auth/stop-transferred-turns';
import { recordWorkOsOutage } from '@/lib/auth/workos-outage-response';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { getWorkOsErrorStatus, isWorkOsOutageError } from '@/lib/limits/degradation';

type AuthResponse = Awaited<
  ReturnType<ReturnType<typeof getWorkOS>['userManagement']['authenticateWithPassword']>
>;

interface ActionContext {
  request: Request;
  origin: string;
  startedAt: number;
  client: ReturnType<typeof clientDetails>;
}

const RESET_SENT: AuthFormState = {
  status: 'sent',
  message: "If that account exists, we've sent a link.",
};

/** Next skips its own origin check when the header is absent, so every action checks it. */
async function actionContext(): Promise<ActionContext | null> {
  const startedAt = performance.now();
  const requestHeaders = await headers();
  const request = requestFromHeaders(requestHeaders);
  if (!requestHeaders.get('origin') || !verifySameOrigin(request).ok) return null;
  return {
    request,
    origin: getTrustedAppOrigin(request),
    startedAt,
    client: clientDetails(requestHeaders),
  };
}

const field = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === 'string' ? value : '';
};

const emailField = (formData: FormData) => field(formData, 'email').trim();

const isEmail = (email: string) => email.length <= 320 && /^[^\s@]+@[^\s@]+$/.test(email);

/** Logs the kind of failure only: WorkOS errors can carry tokens. */
function logFailure(step: string, error: unknown) {
  console.error(`[auth] ${step} failed`, {
    name: error instanceof Error ? error.name : typeof error,
    status: getWorkOsErrorStatus(error),
  });
}

/** Rate limits and outages, which every step reports the same way. */
async function providerFailure(
  context: ActionContext,
  error: unknown
): Promise<AuthErrorCode | null> {
  // Checked first: the outage helper also counts 429.
  if (getWorkOsErrorStatus(error) === 429) return 'rate_limited';
  if (isWorkOsOutageError(error)) {
    await recordWorkOsOutage(context.request, context.startedAt);
    return 'service_unavailable';
  }
  return null;
}

/** WorkOS rejected what the Learner sent, as opposed to our configuration or an unknown fault. */
function isRejection(error: unknown): boolean {
  if (isWorkOsOutageError(error)) return false;
  const status = getWorkOsErrorStatus(error);
  return status !== undefined && status < 500 && status !== 401;
}

function errorCodes(error: unknown): string[] {
  const { code, errors, rawData } = (error ?? {}) as {
    code?: unknown;
    errors?: unknown;
    rawData?: { code?: unknown; errors?: unknown };
  };
  const nested = [errors, rawData?.errors]
    .flatMap((list) => (Array.isArray(list) ? list : []))
    .map((item) => (item as { code?: unknown } | null)?.code);
  return [code, rawData?.code, ...nested].filter((value): value is string => typeof value === 'string');
}

const isWeakPassword = (error: unknown) =>
  errorCodes(error).some((code) =>
    /weak|strength|too_short|too_long|pwned|breach|password_contains/i.test(code)
  );

/** Codes that ask for a step (MFA, SSO, organization choice) we do not offer. */
const needsUnsupportedStep = (error: unknown) =>
  errorCodes(error).some((code) =>
    /^(mfa_|sso_required|organization_selection_required|radar_)/.test(code)
  );

async function clearWorkOsSessionCookie(origin: string): Promise<void> {
  const cookieName = process.env.WORKOS_COOKIE_NAME || 'wos-session';
  const rawSameSite = process.env.WORKOS_COOKIE_SAMESITE?.toLowerCase();
  const sameSite: 'lax' | 'strict' | 'none' =
    rawSameSite === 'strict' || rawSameSite === 'none' ? rawSameSite : 'lax';
  const secure =
    sameSite === 'none' ||
    origin.startsWith('https://') ||
    (process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI?.startsWith('https://') ?? false);
  const domain = process.env.WORKOS_COOKIE_DOMAIN;
  (await cookies()).set(cookieName, '', {
    httpOnly: true,
    sameSite,
    secure,
    path: '/',
    maxAge: 0,
    ...(domain ? { domain } : {}),
  });
}

/** Saves the Learner row before the session, so a failed write leaves nobody signed in. */
async function completeSignIn(
  context: ActionContext,
  auth: AuthResponse,
  { checkAge = false, returnTo }: { checkAge?: boolean; returnTo: string }
): Promise<AuthErrorCode | null> {
  const [guestCookie, cookieExam] = await Promise.all([
    readGuestCookiePayload().catch(() => null),
    readChosenExamCookie().catch(() => null),
  ]);
  let learner: Awaited<ReturnType<typeof upsertLearnerByWorkOsUserId>>;
  try {
    if (await isRefusedNewLearner(auth.user, { checkAge })) return 'sign_up_closed';
    learner = await upsertLearnerByWorkOsUserId(auth.user.id, auth.user.email ?? null);
    await saveSession(auth, context.origin);
  } catch (error) {
    logFailure('saving the session', error);
    return 'service_unavailable';
  }
  await setPendingVerification(null, context.origin);
  try {
    await applyInitialChosenExamOnSignIn({
      learner,
      cookieExam,
      returnTo,
    });
    if (guestCookie) {
      const transfer = await transferGuestProgressToLearner({
        guestLearnerId: guestCookie.guestLearnerId,
        targetLearnerId: learner.id,
      });
      await stopTransferredGuestTurns(transfer.stoppedTurnIds);
    }
  } catch (error) {
    logFailure('transferring guest progress', error);
    await clearWorkOsSessionCookie(context.origin);
    return 'service_unavailable';
  }
  if (guestCookie) {
    await clearGuestSessionCookie(context.origin);
  }
  return null;
}

/** Password authentication shared by sign-in and sign-up. Redirects unless it fails. */
async function passwordSignIn(
  context: ActionContext,
  email: string,
  password: string,
  returnTo: string,
  rejected: AuthErrorCode
): Promise<AuthFormState> {
  let auth: AuthResponse;
  try {
    auth = await getWorkOS().userManagement.authenticateWithPassword({
      clientId: process.env.WORKOS_CLIENT_ID,
      email,
      password,
      ...context.client,
    });
  } catch (error) {
    const failure = await providerFailure(context, error);
    if (failure) return authError(failure, email);

    const token = (error as { pendingAuthenticationToken?: unknown } | null)
      ?.pendingAuthenticationToken;
    if (errorCodes(error).includes('email_verification_required') && typeof token === 'string') {
      await setPendingVerification({ token, email, returnTo }, context.origin);
      redirect('/verify-email');
    }
    if (needsUnsupportedStep(error)) return authError('unsupported_sign_in', email);
    logFailure('password sign-in', error);
    return authError(isRejection(error) ? rejected : 'service_unavailable', email);
  }

  const failure = await completeSignIn(context, auth, { returnTo });
  if (failure) return authError(failure, email);
  redirect(returnTo);
}

export async function signInAction(
  _prev: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  const email = emailField(formData);
  const password = field(formData, 'password');
  const context = await actionContext();
  if (!context) return authError('forbidden_origin', email);
  if (!isEmail(email) || !password) return authError('invalid_input', email);
  if (!isWorkOsConfigured()) return authError('service_unavailable', email);

  const returnTo = authReturnTo(formData.get('returnTo'));
  return passwordSignIn(context, email, password, returnTo, 'invalid_credentials');
}

export async function signUpAction(
  _prev: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  const email = emailField(formData);
  const password = field(formData, 'password');
  const context = await actionContext();
  if (!context) return authError('forbidden_origin', email);
  if (!isSignUpEnabled()) return authError('sign_up_closed', email);
  if (!isEmail(email) || !password) return authError('invalid_input', email);
  if (!isWorkOsConfigured()) return authError('service_unavailable', email);

  try {
    await getWorkOS().userManagement.createUser({ email, password, ...context.client });
  } catch (error) {
    const failure = await providerFailure(context, error);
    if (failure) return authError(failure, email);
    if (isWeakPassword(error)) return authError('weak_password', email);
    logFailure('sign-up', error);
    // Deliberately vague: an existing account must not be revealed.
    return authError(isRejection(error) ? 'sign_up_failed' : 'service_unavailable', email);
  }

  const returnTo = authReturnTo(formData.get('returnTo'));
  return passwordSignIn(context, email, password, returnTo, 'sign_up_failed');
}

export async function verifyEmailAction(
  _prev: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  const context = await actionContext();
  if (!context) return authError('forbidden_origin');
  const code = field(formData, 'code').replace(/\s/g, '');
  if (!code) return authError('invalid_input');
  if (!isWorkOsConfigured()) return authError('service_unavailable');
  const pending = await readPendingVerification();
  if (!pending) return authError('verification_expired');

  let auth: AuthResponse;
  try {
    auth = await getWorkOS().userManagement.authenticateWithEmailVerification({
      clientId: process.env.WORKOS_CLIENT_ID,
      code,
      pendingAuthenticationToken: pending.token,
      ...context.client,
    });
  } catch (error) {
    const failure = await providerFailure(context, error);
    if (failure) return authError(failure, pending.email);
    if (errorCodes(error).some((value) => /pending_auth/i.test(value))) {
      await setPendingVerification(null, context.origin);
      return authError('verification_expired', pending.email);
    }
    if (needsUnsupportedStep(error)) return authError('unsupported_sign_in', pending.email);
    logFailure('email verification', error);
    return authError(isRejection(error) ? 'invalid_code' : 'service_unavailable', pending.email);
  }

  const failure = await completeSignIn(context, auth, {
    checkAge: pending.google === true,
    returnTo: pending.returnTo,
  });
  if (failure) return authError(failure, pending.email);
  redirect(pending.returnTo);
}

export async function requestPasswordResetAction(
  _prev: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  const email = emailField(formData);
  const context = await actionContext();
  if (!context) return authError('forbidden_origin', email);
  if (!isEmail(email)) return authError('invalid_input', email);
  if (!isWorkOsConfigured()) return authError('service_unavailable', email);

  try {
    await getWorkOS().userManagement.createPasswordReset({ email });
  } catch (error) {
    const failure = await providerFailure(context, error);
    if (failure) return authError(failure, email);
    // Same answer whether or not the account exists.
    logFailure('password reset request', error);
  }
  return { ...RESET_SENT, email };
}

export async function resetPasswordAction(
  _prev: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  const context = await actionContext();
  if (!context) return authError('forbidden_origin');
  const token = field(formData, 'token');
  const password = field(formData, 'password');
  if (!token) return authError('invalid_token');
  if (!password) return authError('invalid_input');
  if (!isWorkOsConfigured()) return authError('service_unavailable');

  try {
    await getWorkOS().userManagement.resetPassword({ token, newPassword: password });
  } catch (error) {
    const failure = await providerFailure(context, error);
    if (failure) return authError(failure);
    if (isWeakPassword(error)) return authError('weak_password');
    logFailure('password reset', error);
    return authError(isRejection(error) ? 'invalid_token' : 'service_unavailable');
  }
  return { status: 'sent', message: 'Password updated. Sign in with your new password.' };
}
