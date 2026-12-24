'use client';

import { useState } from 'react';
import type { AuthFormState } from '@/lib/auth/form-state';

export const ALERT_ID = 'auth-alert';

/** Always mounted so that screen readers announce a message when it arrives. */
export function Alert({ message }: { message?: string | null }) {
  return (
    <div id={ALERT_ID} role="alert" className="text-ui text-bad empty:hidden">
      {message}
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
  ...props
}: React.ComponentProps<'input'> & {
  label: string;
  autoComplete: 'current-password' | 'new-password';
  action?: React.ReactNode;
}) {
  const [visible, setVisible] = useState(false);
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
        />
        <button
          type="button"
          aria-controls={autoComplete}
          aria-label={visible ? 'Hide password' : 'Show password'}
          onClick={() => setVisible((value) => !value)}
          className="absolute inset-y-0 right-0 px-3 text-note font-medium text-ink-muted hover:text-ink"
        >
          {visible ? 'Hide' : 'Show'}
        </button>
      </div>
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
