'use client';

import Link from 'next/link';
import { signInHref as buildSignInHref } from '@/lib/course/exam-urls';
import { useActionState, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Check, Mail } from 'lucide-react';
import { IDLE_AUTH_STATE, type AuthFormState } from '@/lib/auth/form-state';
import {
  requestPasswordResetAction,
  resetPasswordAction,
  signInAction,
  signUpAction,
  verifyEmailAction,
} from '../actions';
import { Alert, EmailField, FieldError, invalidProps, PasswordField, SubmitButton } from './fields';
import { AUTH_LINK_CLASS, FooterLink, Heading, StatusEmblem } from './parts';

const FORM = 'flex flex-col gap-4';
const STACK = 'flex flex-col gap-6';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validateEmail(raw: string): string | null {
  const value = raw.trim();
  if (!value) return 'Enter your email address.';
  if (value.length > 320 || !EMAIL_RE.test(value)) {
    return 'Enter a valid email address.';
  }
  return null;
}

function validateCurrentPassword(raw: string): string | null {
  if (!raw) return 'Enter your password.';
  return null;
}

function validateNewPassword(raw: string, emptyMessage = 'Enter your password.'): string | null {
  if (!raw) return emptyMessage;
  if (raw.length < 8) return 'Use at least 8 characters.';
  return null;
}

function validateVerificationCode(raw: string): string | null {
  const value = raw.replace(/\s/g, '');
  if (!value) return 'Enter your verification code.';
  return null;
}

function fieldValidationProps(
  state: AuthFormState,
  clientError: string | undefined,
  errorId: string,
  ...serverCodes: string[]
) {
  if (clientError) {
    return { 'aria-invalid': true, 'aria-describedby': errorId } as const;
  }
  return invalidProps(state, ...serverCodes);
}

/**
 * Shared server-error dismissal, post-submit alert/status focus management, and
 * polite client-validation announcement (for already-focused inputs and multi-field errors).
 */
function useAuthFormFeedback(state: AuthFormState) {
  const [dismissedState, setDismissedState] = useState<AuthFormState | null>(null);
  const [clientAnnouncement, setClientAnnouncement] = useState('');
  const alertRef = useRef<HTMLDivElement | null>(null);
  const statusRef = useRef<HTMLDivElement | null>(null);
  const [focusRequest, setFocusRequest] = useState<{ target: HTMLInputElement } | null>(null);
  const announceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeServerState = dismissedState === state ? IDLE_AUTH_STATE : state;

  useLayoutEffect(() => {
    // Focus after the field's accessible description has been updated.
    focusRequest?.target.focus();
  }, [focusRequest]);

  useEffect(() => {
    if (state.status === 'error') {
      alertRef.current?.focus();
    } else if (state.status === 'sent') {
      statusRef.current?.focus();
    }
  }, [state]);

  useEffect(() => {
    return () => {
      if (announceTimerRef.current !== null) {
        clearTimeout(announceTimerRef.current);
      }
    };
  }, []);

  function dismissServerError() {
    if (dismissedState !== state && state.status !== 'idle') {
      setDismissedState(state);
    }
  }

  function clearAnnouncement() {
    if (announceTimerRef.current !== null) {
      clearTimeout(announceTimerRef.current);
      announceTimerRef.current = null;
    }
    setClientAnnouncement('');
  }

  function reportClientErrors(target: HTMLInputElement | null, errors: Array<string | null>) {
    const messages = errors.filter((msg): msg is string => Boolean(msg));
    const alreadyFocused = typeof document !== 'undefined' && document.activeElement === target;
    if (target) setFocusRequest({ target });

    if (alreadyFocused || messages.length > 1) {
      const text =
        messages.length > 1
          ? `Check ${messages.length} fields: ${messages.join(' ')}`
          : (messages[0] ?? '');
      if (announceTimerRef.current !== null) {
        clearTimeout(announceTimerRef.current);
      }
      // Clear first so repeating the same validation failure re-triggers screen readers.
      setClientAnnouncement('');
      announceTimerRef.current = setTimeout(() => {
        setClientAnnouncement(text);
        announceTimerRef.current = null;
      }, 50);
    } else {
      clearAnnouncement();
    }
  }

  return {
    activeServerState,
    alertRef,
    statusRef,
    clientAnnouncement,
    dismissServerError,
    clearAnnouncement,
    reportClientErrors,
  };
}

function ClientValidationAnnouncer({ message }: { message: string }) {
  return (
    <div aria-live="polite" aria-atomic="true" className="sr-only">
      {message}
    </div>
  );
}

export function SignInForm({ returnTo, notice }: { returnTo: string; notice: string | null }) {
  const [state, action, pending] = useActionState(signInAction, IDLE_AUTH_STATE);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const emailRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);

  const {
    activeServerState,
    alertRef,
    clientAnnouncement,
    dismissServerError,
    clearAnnouncement,
    reportClientErrors,
  } = useAuthFormFeedback(state);

  const alertMessage =
    activeServerState.status === 'error'
      ? activeServerState.message
      : noticeDismissed
        ? null
        : notice;

  function handleFieldChange(field: 'email' | 'password') {
    if (fieldErrors[field]) {
      setFieldErrors((prev) => ({ ...prev, [field]: undefined }));
    }
    dismissServerError();
    if (!noticeDismissed && notice) {
      setNoticeDismissed(true);
    }
    clearAnnouncement();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const formData = new FormData(event.currentTarget);
    const emailError = validateEmail(String(formData.get('email') ?? ''));
    const passwordError = validateCurrentPassword(String(formData.get('password') ?? ''));

    if (emailError || passwordError) {
      event.preventDefault();
      dismissServerError();
      setNoticeDismissed(true);
      setFieldErrors({
        ...(emailError ? { email: emailError } : {}),
        ...(passwordError ? { password: passwordError } : {}),
      });
      reportClientErrors(emailError ? emailRef.current : passwordRef.current, [
        emailError,
        passwordError,
      ]);
      return;
    }

    setFieldErrors({});
    setNoticeDismissed(true);
    clearAnnouncement();
  }

  return (
    <form action={action} onSubmit={handleSubmit} noValidate className={FORM}>
      <input type="hidden" name="returnTo" value={returnTo} />
      <Alert ref={alertRef} tabIndex={-1} message={alertMessage} />
      <ClientValidationAnnouncer message={clientAnnouncement} />
      <EmailField
        ref={emailRef}
        defaultValue={state.email}
        enterKeyHint="next"
        error={fieldErrors.email}
        errorId="email-error"
        onChange={() => handleFieldChange('email')}
        {...fieldValidationProps(
          activeServerState,
          fieldErrors.email,
          'email-error',
          'invalid_credentials',
          'invalid_input'
        )}
      />
      <PasswordField
        ref={passwordRef}
        label="Password"
        autoComplete="current-password"
        enterKeyHint="done"
        error={fieldErrors.password}
        errorId="current-password-error"
        onChange={() => handleFieldChange('password')}
        action={
          <Link
            href="/forgot-password"
            className={`${AUTH_LINK_CLASS} text-note`}
          >
            Forgot password?
          </Link>
        }
        {...fieldValidationProps(
          activeServerState,
          fieldErrors.password,
          'current-password-error',
          'invalid_credentials',
          'invalid_input'
        )}
      />
      <SubmitButton pending={pending} busy="Signing in…">
        Sign in
      </SubmitButton>
    </form>
  );
}

export function SignUpForm({ returnTo }: { returnTo: string }) {
  const [state, action, pending] = useActionState(signUpAction, IDLE_AUTH_STATE);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const emailRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);

  const {
    activeServerState,
    alertRef,
    clientAnnouncement,
    dismissServerError,
    clearAnnouncement,
    reportClientErrors,
  } = useAuthFormFeedback(state);

  function handleFieldChange(field: 'email' | 'password') {
    if (fieldErrors[field]) {
      setFieldErrors((prev) => ({ ...prev, [field]: undefined }));
    }
    dismissServerError();
    clearAnnouncement();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const formData = new FormData(event.currentTarget);
    const emailError = validateEmail(String(formData.get('email') ?? ''));
    const passwordError = validateNewPassword(String(formData.get('password') ?? ''));

    if (emailError || passwordError) {
      event.preventDefault();
      dismissServerError();
      setFieldErrors({
        ...(emailError ? { email: emailError } : {}),
        ...(passwordError ? { password: passwordError } : {}),
      });
      reportClientErrors(emailError ? emailRef.current : passwordRef.current, [
        emailError,
        passwordError,
      ]);
      return;
    }

    setFieldErrors({});
    clearAnnouncement();
  }

  return (
    <form action={action} onSubmit={handleSubmit} noValidate className={FORM}>
      <input type="hidden" name="returnTo" value={returnTo} />
      <Alert
        ref={alertRef}
        tabIndex={-1}
        message={activeServerState.status === 'error' ? activeServerState.message : null}
      />
      <ClientValidationAnnouncer message={clientAnnouncement} />
      <EmailField
        ref={emailRef}
        defaultValue={state.email}
        enterKeyHint="next"
        error={fieldErrors.email}
        errorId="email-error"
        onChange={() => handleFieldChange('email')}
        {...fieldValidationProps(activeServerState, fieldErrors.email, 'email-error', 'invalid_input')}
      />
      <PasswordField
        ref={passwordRef}
        label="Password"
        autoComplete="new-password"
        enterKeyHint="done"
        hint="At least 8 characters — avoid common words or your email."
        hintPosition="below"
        error={fieldErrors.password}
        errorId="new-password-error"
        onChange={() => handleFieldChange('password')}
        {...fieldValidationProps(
          activeServerState,
          fieldErrors.password,
          'new-password-error',
          'weak_password',
          'invalid_input'
        )}
      />
      <SubmitButton pending={pending} busy="Creating account…">
        Create account
      </SubmitButton>
    </form>
  );
}

export function VerifyEmailForm({
  email,
  returnTo = '/course',
}: {
  email?: string;
  returnTo?: string;
} = {}) {
  const [state, action, pending] = useActionState(verifyEmailAction, IDLE_AUTH_STATE);
  const [codeError, setCodeError] = useState<string | undefined>(undefined);
  const codeRef = useRef<HTMLInputElement | null>(null);

  const {
    activeServerState,
    alertRef,
    clientAnnouncement,
    dismissServerError,
    clearAnnouncement,
    reportClientErrors,
  } = useAuthFormFeedback(state);

  const isExpired = activeServerState.code === 'verification_expired';
  const signInHref = buildSignInHref(returnTo);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const formData = new FormData(event.currentTarget);
    const error = validateVerificationCode(String(formData.get('code') ?? ''));

    if (error) {
      event.preventDefault();
      dismissServerError();
      setCodeError(error);
      reportClientErrors(codeRef.current, [error]);
      return;
    }

    setCodeError(undefined);
    clearAnnouncement();
  }

  return (
    <div className={STACK}>
      <Heading
        title={isExpired ? 'Verification code expired' : 'Verify your email'}
        icon={
          <StatusEmblem tone={isExpired ? 'muted' : 'accent'}>
            <Mail className="size-5" />
          </StatusEmblem>
        }
      >
        {isExpired
          ? 'Sign in again to get a new code.'
          : `Enter the code we sent to ${email || 'your email'}.`}
      </Heading>
      <div className={FORM}>
        <Alert
          ref={alertRef}
          tabIndex={-1}
          message={activeServerState.status === 'error' ? activeServerState.message : null}
        />
        {isExpired ? (
          <Link href={signInHref} className="btn-primary min-h-11 w-full">
            Sign in again
          </Link>
        ) : (
          <form action={action} onSubmit={handleSubmit} noValidate className={FORM}>
            <ClientValidationAnnouncer message={clientAnnouncement} />
            <div className="flex flex-col gap-1.5">
              <label htmlFor="code" className="text-ui font-medium text-ink">
                Code
              </label>
              <input
                ref={codeRef}
                id="code"
                name="code"
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="one-time-code"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                enterKeyHint="done"
                placeholder="6-digit code"
                required
                className="field min-h-12 w-full text-center text-lead tracking-[0.25em] tabular-nums placeholder:text-ui placeholder:tracking-normal"
                onChange={() => {
                  if (codeError) setCodeError(undefined);
                  dismissServerError();
                  clearAnnouncement();
                }}
                {...fieldValidationProps(
                  activeServerState,
                  codeError,
                  'code-error',
                  'invalid_code',
                  'invalid_input'
                )}
              />
              <FieldError id="code-error" message={codeError} />
            </div>
            <SubmitButton pending={pending} busy="Checking…">
              Verify email
            </SubmitButton>
          </form>
        )}
      </div>
      {!isExpired && (
        <FooterLink prompt="No code?" href={signInHref}>
          Sign in again
        </FooterLink>
      )}
    </div>
  );
}

export function ForgotPasswordForm() {
  const [state, action, pending] = useActionState(requestPasswordResetAction, IDLE_AUTH_STATE);
  const [emailError, setEmailError] = useState<string | undefined>(undefined);
  const emailRef = useRef<HTMLInputElement | null>(null);

  const {
    activeServerState,
    alertRef,
    statusRef,
    clientAnnouncement,
    dismissServerError,
    clearAnnouncement,
    reportClientErrors,
  } = useAuthFormFeedback(state);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const formData = new FormData(event.currentTarget);
    const error = validateEmail(String(formData.get('email') ?? ''));

    if (error) {
      event.preventDefault();
      dismissServerError();
      setEmailError(error);
      reportClientErrors(emailRef.current, [error]);
      return;
    }

    setEmailError(undefined);
    clearAnnouncement();
  }

  return (
    <form action={action} onSubmit={handleSubmit} noValidate className={FORM}>
      <Alert
        ref={alertRef}
        tabIndex={-1}
        message={activeServerState.status === 'error' ? activeServerState.message : null}
      />
      <Alert
        ref={statusRef}
        tabIndex={-1}
        tone="success"
        message={activeServerState.status === 'sent' ? activeServerState.message : null}
      />
      <ClientValidationAnnouncer message={clientAnnouncement} />
      <EmailField
        ref={emailRef}
        defaultValue={state.email}
        autoComplete="email"
        enterKeyHint="send"
        error={emailError}
        errorId="email-error"
        onChange={() => {
          if (emailError) setEmailError(undefined);
          dismissServerError();
          clearAnnouncement();
        }}
        {...fieldValidationProps(activeServerState, emailError, 'email-error', 'invalid_input')}
      />
      <SubmitButton pending={pending} busy="Sending…">
        Send reset link
      </SubmitButton>
    </form>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(resetPasswordAction, IDLE_AUTH_STATE);
  const [passwordError, setPasswordError] = useState<string | undefined>(undefined);
  const passwordRef = useRef<HTMLInputElement | null>(null);

  const {
    activeServerState,
    alertRef,
    statusRef,
    clientAnnouncement,
    dismissServerError,
    clearAnnouncement,
    reportClientErrors,
  } = useAuthFormFeedback(state);

  const isSent = state.status === 'sent';
  const isInvalidToken = activeServerState.code === 'invalid_token';

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const formData = new FormData(event.currentTarget);
    const error = validateNewPassword(
      String(formData.get('password') ?? ''),
      'Enter a new password.'
    );

    if (error) {
      event.preventDefault();
      dismissServerError();
      setPasswordError(error);
      reportClientErrors(passwordRef.current, [error]);
      return;
    }

    setPasswordError(undefined);
    clearAnnouncement();
  }

  const headingTitle = isSent
    ? 'Password updated'
    : isInvalidToken
      ? 'Reset link expired'
      : 'Choose a new password';

  return (
    <div className={STACK}>
      <Heading
        title={headingTitle}
        icon={
          isSent ? (
            <StatusEmblem tone="ok">
              <Check className="size-5" />
            </StatusEmblem>
          ) : undefined
        }
      >
        {!isSent && !isInvalidToken ? 'Enter a new password for your account.' : undefined}
      </Heading>
      <div className={FORM}>
        <Alert
          ref={statusRef}
          tone="success"
          tabIndex={-1}
          message={isSent ? state.message : null}
        />
        <Alert
          ref={alertRef}
          tabIndex={-1}
          message={activeServerState.status === 'error' ? activeServerState.message : null}
        />
        {isSent ? (
          <Link href="/sign-in" className="btn-primary min-h-11 w-full">
            Sign in
          </Link>
        ) : isInvalidToken ? (
          <Link href="/forgot-password" className="btn-primary min-h-11 w-full">
            Request a new link
          </Link>
        ) : (
          <form action={action} onSubmit={handleSubmit} noValidate className={FORM}>
            <input type="hidden" name="token" value={token} />
            <ClientValidationAnnouncer message={clientAnnouncement} />
            <PasswordField
              ref={passwordRef}
              label="New password"
              autoComplete="new-password"
              enterKeyHint="done"
              hint="At least 8 characters — avoid common words or your email."
              error={passwordError}
              errorId="new-password-error"
              onChange={() => {
                if (passwordError) setPasswordError(undefined);
                dismissServerError();
                clearAnnouncement();
              }}
              {...fieldValidationProps(
                activeServerState,
                passwordError,
                'new-password-error',
                'weak_password',
                'invalid_input'
              )}
            />
            <SubmitButton pending={pending} busy="Saving…">
              Set new password
            </SubmitButton>
          </form>
        )}
      </div>
      {!isSent && <FooterLink href="/sign-in">Back to sign in</FooterLink>}
    </div>
  );
}
