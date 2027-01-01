'use client';

import { useState, type Ref } from 'react';
import { AlertCircle, CheckCircle2 } from 'lucide-react';
import type { AuthFormState } from '@/lib/auth/form-state';

export const ALERT_ID = 'auth-alert';

/** Always mounted (never display:none) so screen readers reliably announce updates. */
export function Alert({
  message,
  tone = 'error',
  id,
  ref,
  tabIndex,
}: {
  message?: string | null;
  tone?: 'error' | 'success';
  id?: string;
  ref?: Ref<HTMLDivElement>;
  tabIndex?: number;
}) {
  const isSuccess = tone === 'success';
  const resolvedId = id ?? (isSuccess ? undefined : ALERT_ID);
  return (
    <div
      ref={ref}
      id={resolvedId}
      role={isSuccess ? 'status' : 'alert'}
      aria-atomic="true"
      tabIndex={message ? tabIndex : undefined}
      className={
        message
          ? `rounded-xl border px-3.5 py-2.5 text-ui text-ink ${
              isSuccess ? 'border-ok/30 bg-ok-soft' : 'border-bad/30 bg-bad-soft'
            }`
          : 'sr-only'
      }
    >
      {message ? (
        <div className="flex items-start gap-2.5">
          {isSuccess ? (
            <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-ok" />
          ) : (
            <AlertCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-bad" />
          )}
          <span>{message}</span>
        </div>
      ) : null}
    </div>
  );
}

export function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} data-testid={id} className="text-note text-bad">
      <strong className="font-semibold">Error:</strong> {message}
    </p>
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

export function EmailField({
  error,
  errorId,
  ...props
}: React.ComponentProps<'input'> & {
  error?: string;
  errorId?: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor="email" className="text-ui font-medium text-ink">
        Email
      </label>
      <input
        id="email"
        name="email"
        type="email"
        inputMode="email"
        autoComplete="username"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        required
        className="field min-h-11 w-full"
        {...props}
      />
      {errorId && <FieldError id={errorId} message={error} />}
    </div>
  );
}

export function PasswordField({
  label,
  autoComplete,
  action,
  hint,
  hintPosition = 'above',
  error,
  errorId,
  ...props
}: React.ComponentProps<'input'> & {
  label: string;
  autoComplete: 'current-password' | 'new-password';
  action?: React.ReactNode;
  hint?: string;
  hintPosition?: 'above' | 'below';
  error?: string;
  errorId?: string;
}) {
  const [visible, setVisible] = useState(false);
  const fieldId = props.id ?? autoComplete;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  const describedBy = [props['aria-describedby'], hintId].filter(Boolean).join(' ') || undefined;
  const hintNode = hint ? (
    <p id={hintId} className="text-note text-pretty text-ink-muted">
      {hint}
    </p>
  ) : null;

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={fieldId} className="text-ui font-medium text-ink">
        {label}
      </label>
      {hintPosition === 'above' && hintNode}
      <div className="relative">
        <input
          name="password"
          type={visible ? 'text' : 'password'}
          autoComplete={autoComplete}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          className="field min-h-11 w-full pe-16"
          {...props}
          id={fieldId}
          aria-describedby={describedBy}
        />
        <button
          type="button"
          aria-controls={fieldId}
          aria-pressed={visible}
          aria-label={visible ? 'Hide password' : 'Show password'}
          onClick={() => setVisible((value) => !value)}
          className="group absolute inset-y-0 end-0 inline-flex min-h-11 min-w-11 items-center justify-center rounded-e-lg px-2 text-note font-medium text-ink-muted transition-colors hover:text-ink focus-visible:outline-offset-[-2px]"
        >
          <span className="rounded-md px-2 py-1 transition-colors group-hover:bg-raised-hover group-active:bg-raised-pressed">
            {visible ? 'Hide' : 'Show'}
          </span>
        </button>
      </div>
      {hintPosition === 'below' && hintNode}
      {errorId && <FieldError id={errorId} message={error} />}
      {action && <div className="-mt-0.5 flex justify-end">{action}</div>}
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
    <button type="submit" className="btn-primary min-h-11 w-full" disabled={pending || disabled}>
      {pending ? busy : children}
    </button>
  );
}
