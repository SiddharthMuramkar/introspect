'use client';

import Link from 'next/link';
import {
  useActionState,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import { CheckCircle2 } from 'lucide-react';
import { IDLE_AUTH_STATE, type AuthFormState } from '@/lib/auth/form-state';
import {
  requestPasswordResetAction,
  resetPasswordAction,
  signInAction,
  signUpAction,
  verifyEmailAction,
} from '../actions';
import { Alert, EmailField, invalidProps, PasswordField, SubmitButton } from './fields';

const FORM = 'flex flex-col gap-4';
const LINK = 'text-ink underline underline-offset-4 hover:text-accent';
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

function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} data-testid={id} className="text-note text-bad">
      {message}
    </p>
  );
}

function focusField(form: HTMLFormElement, ref: HTMLInputElement | null, fieldId: string): void {
  const target = ref ?? form.querySelector<HTMLInputElement>(`#${fieldId}`);
  target?.focus();
}

export function SignInForm({ returnTo, notice }: { returnTo: string; notice: string | null }) {
  const [state, action, pending] = useActionState(signInAction, IDLE_AUTH_STATE);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [dismissedState, setDismissedState] = useState<AuthFormState | null>(null);
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const emailRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);

  const activeServerState = dismissedState === state ? IDLE_AUTH_STATE : state;
  const alertMessage =
    activeServerState.status === 'error'
      ? activeServerState.message
      : noticeDismissed
        ? null
        : notice;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const formData = new FormData(event.currentTarget);
    const emailError = validateEmail(String(formData.get('email') ?? ''));
    const passwordError = validateCurrentPassword(String(formData.get('password') ?? ''));

    if (emailError || passwordError) {
      event.preventDefault();
      setDismissedState(state);
      setNoticeDismissed(true);
      setFieldErrors({
        ...(emailError ? { email: emailError } : {}),
        ...(passwordError ? { password: passwordError } : {}),
      });
      if (emailError) {
        focusField(event.currentTarget, emailRef.current, 'email');
      } else {
        focusField(event.currentTarget, passwordRef.current, 'current-password');
      }
      return;
    }

    setFieldErrors({});
    setNoticeDismissed(true);
  }

  return (
    <form action={action} onSubmit={handleSubmit} noValidate className={FORM}>
      <input type="hidden" name="returnTo" value={returnTo} />
      <Alert message={alertMessage} />
      <div className="flex flex-col gap-1.5">
        <EmailField
          ref={emailRef}
          defaultValue={state.email}
          onChange={() => {
            if (fieldErrors.email) {
              setFieldErrors((prev) => ({ ...prev, email: undefined }));
            }
          }}
          {...fieldValidationProps(
            activeServerState,
            fieldErrors.email,
            'email-error',
            'invalid_credentials',
            'invalid_input'
          )}
        />
        <FieldError id="email-error" message={fieldErrors.email} />
      </div>
      <div className="flex flex-col gap-1.5">
        <PasswordField
          ref={passwordRef}
          label="Password"
          autoComplete="current-password"
          onChange={() => {
            if (fieldErrors.password) {
              setFieldErrors((prev) => ({ ...prev, password: undefined }));
            }
          }}
          action={
            <Link
              href="/forgot-password"
              className="inline-flex min-h-10 items-center text-note text-ink-muted underline-offset-4 transition-colors hover:text-ink hover:underline sm:min-h-0"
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
        <FieldError id="current-password-error" message={fieldErrors.password} />
      </div>
      <SubmitButton pending={pending} busy="Signing in…">
        Sign in
      </SubmitButton>
    </form>
  );
}

export function SignUpForm({ returnTo }: { returnTo: string }) {
  const [state, action, pending] = useActionState(signUpAction, IDLE_AUTH_STATE);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [dismissedState, setDismissedState] = useState<AuthFormState | null>(null);
  const emailRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);

  const activeServerState = dismissedState === state ? IDLE_AUTH_STATE : state;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const formData = new FormData(event.currentTarget);
    const emailError = validateEmail(String(formData.get('email') ?? ''));
    const passwordError = validateNewPassword(String(formData.get('password') ?? ''));

    if (emailError || passwordError) {
      event.preventDefault();
      setDismissedState(state);
      setFieldErrors({
        ...(emailError ? { email: emailError } : {}),
        ...(passwordError ? { password: passwordError } : {}),
      });
      if (emailError) {
        focusField(event.currentTarget, emailRef.current, 'email');
      } else {
        focusField(event.currentTarget, passwordRef.current, 'new-password');
      }
      return;
    }

    setFieldErrors({});
  }

  return (
    <form action={action} onSubmit={handleSubmit} noValidate className={FORM}>
      <input type="hidden" name="returnTo" value={returnTo} />
      <Alert message={activeServerState.status === 'error' ? activeServerState.message : null} />
      <div className="flex flex-col gap-1.5">
        <EmailField
          ref={emailRef}
          defaultValue={state.email}
          onChange={() => {
            if (fieldErrors.email) {
              setFieldErrors((prev) => ({ ...prev, email: undefined }));
            }
          }}
          {...fieldValidationProps(activeServerState, fieldErrors.email, 'email-error', 'invalid_input')}
        />
        <FieldError id="email-error" message={fieldErrors.email} />
      </div>
      <div className="flex flex-col gap-1.5">
        <PasswordField
          ref={passwordRef}
          label="Password"
          autoComplete="new-password"
          hint="At least 8 characters — avoid common words or your email."
          onChange={() => {
            if (fieldErrors.password) {
              setFieldErrors((prev) => ({ ...prev, password: undefined }));
            }
          }}
          {...fieldValidationProps(
            activeServerState,
            fieldErrors.password,
            'new-password-error',
            'weak_password',
            'invalid_input'
          )}
        />
        <FieldError id="new-password-error" message={fieldErrors.password} />
      </div>
      <SubmitButton pending={pending} busy="Creating account…">
        Create account
      </SubmitButton>
    </form>
  );
}

export function VerifyEmailForm() {
  const [state, action, pending] = useActionState(verifyEmailAction, IDLE_AUTH_STATE);
  const [codeError, setCodeError] = useState<string | undefined>(undefined);
  const [dismissedState, setDismissedState] = useState<AuthFormState | null>(null);
  const codeRef = useRef<HTMLInputElement | null>(null);

  const activeServerState = dismissedState === state ? IDLE_AUTH_STATE : state;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const formData = new FormData(event.currentTarget);
    const error = validateVerificationCode(String(formData.get('code') ?? ''));

    if (error) {
      event.preventDefault();
      setDismissedState(state);
      setCodeError(error);
      focusField(event.currentTarget, codeRef.current, 'code');
      return;
    }

    setCodeError(undefined);
  }

  return (
    <form action={action} onSubmit={handleSubmit} noValidate className={FORM}>
      <Alert message={activeServerState.status === 'error' ? activeServerState.message : null} />
      <div className="flex flex-col gap-1.5">
        <label htmlFor="code" className="text-ui font-medium">
          Code
        </label>
        <input
          ref={codeRef}
          id="code"
          name="code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="6-digit code"
          required
          className="field w-full tabular-nums tracking-[0.2em]"
          onChange={() => {
            if (codeError) setCodeError(undefined);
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
  );
}

export function ForgotPasswordForm() {
  const [state, action, pending] = useActionState(requestPasswordResetAction, IDLE_AUTH_STATE);
  const [emailError, setEmailError] = useState<string | undefined>(undefined);
  const [dismissedState, setDismissedState] = useState<AuthFormState | null>(null);
  const emailRef = useRef<HTMLInputElement | null>(null);

  const activeServerState = dismissedState === state ? IDLE_AUTH_STATE : state;

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const formData = new FormData(event.currentTarget);
    const error = validateEmail(String(formData.get('email') ?? ''));

    if (error) {
      event.preventDefault();
      setDismissedState(state);
      setEmailError(error);
      focusField(event.currentTarget, emailRef.current, 'email');
      return;
    }

    setEmailError(undefined);
  }

  return (
    <form action={action} onSubmit={handleSubmit} noValidate className={FORM}>
      <Alert message={activeServerState.status === 'error' ? activeServerState.message : null} />
      <Alert
        tone="success"
        message={activeServerState.status === 'sent' ? activeServerState.message : null}
      />
      <div className="flex flex-col gap-1.5">
        <EmailField
          ref={emailRef}
          defaultValue={state.email}
          onChange={() => {
            if (emailError) setEmailError(undefined);
          }}
          {...fieldValidationProps(activeServerState, emailError, 'email-error', 'invalid_input')}
        />
        <FieldError id="email-error" message={emailError} />
      </div>
      <SubmitButton pending={pending} busy="Sending…">
        Send reset link
      </SubmitButton>
    </form>
  );
}

const subscribeNothing = () => () => {};

export function ResetPasswordForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(resetPasswordAction, IDLE_AUTH_STATE);
  const [passwordError, setPasswordError] = useState<string | undefined>(undefined);
  const [dismissedState, setDismissedState] = useState<AuthFormState | null>(null);
  // With `no-referrer`, a native submit before hydration sends `Origin: null` and is refused.
  const hydrated = useSyncExternalStore(subscribeNothing, () => true, () => false);
  const statusRef = useRef<HTMLDivElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);

  const activeServerState = dismissedState === state ? IDLE_AUTH_STATE : state;

  useEffect(() => {
    if (state.status === 'sent') {
      statusRef.current?.focus();
    }
  }, [state.status]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const formData = new FormData(event.currentTarget);
    const error = validateNewPassword(
      String(formData.get('password') ?? ''),
      'Enter a new password.'
    );

    if (error) {
      event.preventDefault();
      setDismissedState(state);
      setPasswordError(error);
      focusField(event.currentTarget, passwordRef.current, 'new-password');
      return;
    }

    setPasswordError(undefined);
  }

  return (
    <div className={FORM}>
      <div
        ref={statusRef}
        role="status"
        tabIndex={-1}
        className="flex items-start gap-2.5 rounded-lg border border-ok/40 bg-ok/[0.08] px-3.5 py-2.5 text-ui text-ok outline-none empty:hidden"
      >
        {state.status === 'sent' && state.message ? (
          <>
            <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>{state.message}</span>
          </>
        ) : null}
      </div>
      {state.status === 'sent' ? (
        <Link href="/sign-in" className="btn-primary w-full">
          Sign in
        </Link>
      ) : (
        <form action={action} onSubmit={handleSubmit} noValidate className={FORM}>
          <input type="hidden" name="token" value={token} />
          <Alert message={activeServerState.status === 'error' ? activeServerState.message : null} />
          <div className="flex flex-col gap-1.5">
            <PasswordField
              ref={passwordRef}
              label="New password"
              autoComplete="new-password"
              hint="At least 8 characters — avoid common words or your email."
              onChange={() => {
                if (passwordError) setPasswordError(undefined);
              }}
              {...fieldValidationProps(
                activeServerState,
                passwordError,
                'new-password-error',
                'weak_password',
                'invalid_input'
              )}
            />
            <FieldError id="new-password-error" message={passwordError} />
          </div>
          <SubmitButton pending={pending} disabled={!hydrated} busy="Saving…">
            Set new password
          </SubmitButton>
          {activeServerState.code === 'invalid_token' && (
            <p className="text-ui">
              <Link href="/forgot-password" className={LINK}>
                Request a new link
              </Link>
            </p>
          )}
        </form>
      )}
    </div>
  );
}
