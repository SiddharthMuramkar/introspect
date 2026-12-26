'use client';

import { useState } from 'react';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import type { AuthFormState } from '@/lib/auth/form-state';

export const ALERT_ID = 'auth-alert';

/** Always mounted so that screen readers announce a message when it arrives. */
export function Alert({
  message,
  tone = 'error',
}: {
  message?: string | null;
  tone?: 'error' | 'success';
}) {
  const isSuccess = tone === 'success';
  return (
    <div
      id={isSuccess ? undefined : ALERT_ID}
      role={isSuccess ? 'status' : 'alert'}
      className={`flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-ui empty:hidden ${
        isSuccess
          ? 'border-ok/40 bg-ok/[0.08] text-ok'
          : 'border-bad/40 bg-bad/[0.08] text-bad'
      }`}
    >
      {message ? (
        <>
          {isSuccess ? (
            <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          ) : (
            <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          )}
          <span>{message}</span>
        </>
      ) : null}
    </div>
  );
}

/**
 * Marks a field invalid and ties it to the alert when the error is about it. Otherwise says
 * false, because Firefox and Safari report an empty required field as invalid on page load.
 */
export function invalidProps(state: AuthFormState, ...codes: string[]) {
  return state.status === 'error' && codes.includes(state.code ?? '')
    ? ({ 'aria-invalid': true, 'aria-describedby': ALERT_ID } as const)
    : ({ 'aria-invalid': false } as const);
}

export function EmailField(props: React.ComponentProps<'input'>) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="email" className="text-ui font-medium">
        Email
      </label>
      <input
        id="email"
        name="email"
        type="email"
        autoComplete="username"
        spellCheck={false}
        required
        className="field w-full"
        {...props}
      />
    </div>
  );
}

export function PasswordField({
  label,
  autoComplete,
  action,
  hint,
  ...props
}: React.ComponentProps<'input'> & {
  label: string;
  autoComplete: 'current-password' | 'new-password';
  action?: React.ReactNode;
  hint?: string;
}) {
  const [visible, setVisible] = useState(false);
  const hintId = hint ? `${autoComplete}-hint` : undefined;
  const describedBy = [props['aria-describedby'], hintId].filter(Boolean).join(' ') || undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-4">
        <label htmlFor={autoComplete} className="text-ui font-medium">
          {label}
        </label>
        {action}
      </div>
      <div className="relative">
        <input
          id={autoComplete}
          name="password"
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          autoCapitalize="off"
          spellCheck={false}
          required
          className="field w-full pr-16"
          {...props}
          aria-describedby={describedBy}
        />
        <button
          type="button"
          aria-controls={autoComplete}
          aria-label={visible ? 'Hide password' : 'Show password'}
          onClick={() => setVisible((value) => !value)}
          className="absolute inset-y-0 right-0 rounded-r-lg px-3 text-note font-medium text-ink-muted transition-colors hover:text-ink"
        >
          {visible ? 'Hide' : 'Show'}
        </button>
      </div>
      {hint && (
        <p id={hintId} className="text-note text-ink-faint">
          {hint}
        </p>
      )}
    </div>
  );
}

export function SubmitButton({
  pending,
  disabled,
  children,
  busy,
}: {
  pending: boolean;
  disabled?: boolean;
  children: React.ReactNode;
  busy: string;
}) {
  return (
    <button type="submit" className="btn-primary w-full" disabled={pending || disabled}>
      {pending ? busy : children}
    </button>
  );
}
