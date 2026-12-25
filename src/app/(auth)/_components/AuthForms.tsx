'use client';

import Link from 'next/link';
import { useActionState, useEffect, useRef, useSyncExternalStore } from 'react';
import { IDLE_AUTH_STATE } from '@/lib/auth/form-state';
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

export function SignInForm({ returnTo, notice }: { returnTo: string; notice: string | null }) {
  const [state, action, pending] = useActionState(signInAction, IDLE_AUTH_STATE);
  return (
    <form action={action} className={FORM}>
      <input type="hidden" name="returnTo" value={returnTo} />
      <Alert message={state.status === 'error' ? state.message : notice} />
      <EmailField
        defaultValue={state.email}
        {...invalidProps(state, 'invalid_credentials', 'invalid_input')}
      />
      <PasswordField
        label="Password"
        autoComplete="current-password"
        action={
          <Link href="/forgot-password" className="text-note text-ink-muted hover:text-ink">
            Forgot password?
          </Link>
        }
        {...invalidProps(state, 'invalid_credentials', 'invalid_input')}
      />
      <SubmitButton pending={pending} busy="Signing in…">
        Sign in
      </SubmitButton>
    </form>
  );
}

export function SignUpForm({ returnTo }: { returnTo: string }) {
  const [state, action, pending] = useActionState(signUpAction, IDLE_AUTH_STATE);
  return (
    <form action={action} className={FORM}>
      <input type="hidden" name="returnTo" value={returnTo} />
      <Alert message={state.status === 'error' ? state.message : null} />
      <EmailField defaultValue={state.email} {...invalidProps(state, 'invalid_input')} />
      <PasswordField
        label="Password"
        autoComplete="new-password"
        {...invalidProps(state, 'weak_password', 'invalid_input')}
      />
      <SubmitButton pending={pending} busy="Creating account…">
        Create account
      </SubmitButton>
    </form>
  );
}

export function VerifyEmailForm() {
  const [state, action, pending] = useActionState(verifyEmailAction, IDLE_AUTH_STATE);
  return (
    <form action={action} className={FORM}>
      <Alert message={state.status === 'error' ? state.message : null} />
      <div className="flex flex-col gap-1.5">
        <label htmlFor="code" className="text-ui font-medium">
          Code
        </label>
        <input
          id="code"
          name="code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          required
          className="field w-full tabular-nums tracking-[0.2em]"
          {...invalidProps(state, 'invalid_code', 'invalid_input')}
        />
      </div>
      <SubmitButton pending={pending} busy="Checking…">
        Verify email
      </SubmitButton>
    </form>
  );
}

export function ForgotPasswordForm() {
  const [state, action, pending] = useActionState(requestPasswordResetAction, IDLE_AUTH_STATE);
  return (
    <form action={action} className={FORM}>
      <Alert message={state.status === 'error' ? state.message : null} />
      <p role="status" className="text-ui text-ink empty:hidden">
        {state.status === 'sent' ? state.message : null}
      </p>
      <EmailField defaultValue={state.email} {...invalidProps(state, 'invalid_input')} />
      <SubmitButton pending={pending} busy="Sending…">
        Send reset link
      </SubmitButton>
    </form>
  );
}

const subscribeNothing = () => () => {};

export function ResetPasswordForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(resetPasswordAction, IDLE_AUTH_STATE);
  // With `no-referrer`, a native submit before hydration sends `Origin: null` and is refused.
  const hydrated = useSyncExternalStore(subscribeNothing, () => true, () => false);
  const statusRef = useRef<HTMLParagraphElement | null>(null);

  useEffect(() => {
    if (state.status === 'sent') {
      statusRef.current?.focus();
    }
  }, [state.status]);

  return (
    <div className={FORM}>
      <p
        ref={statusRef}
        role="status"
        tabIndex={-1}
        className="text-ui text-ink outline-none empty:hidden"
      >
        {state.status === 'sent' ? state.message : null}
      </p>
      {state.status === 'sent' ? (
        <Link href="/sign-in" className="btn-primary w-full">
          Sign in
        </Link>
      ) : (
        <form action={action} className={FORM}>
          <input type="hidden" name="token" value={token} />
          <Alert message={state.status === 'error' ? state.message : null} />
          <PasswordField
            label="New password"
            autoComplete="new-password"
            {...invalidProps(state, 'weak_password', 'invalid_input')}
          />
          <SubmitButton pending={pending} disabled={!hydrated} busy="Saving…">
            Set new password
          </SubmitButton>
          {state.code === 'invalid_token' && (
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
