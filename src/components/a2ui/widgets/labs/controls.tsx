'use client';

import { useId, useState, type ReactNode } from 'react';
import { Check, CheckCircle2, Minus, Plus, XCircle } from 'lucide-react';
import {
  readNumberEntry,
  type LabControl,
  type LabSettings,
} from '@/lib/labs/shared/settings';
import { InlineText } from '../shared';
import { LabTag } from './boxes';
import { plainLabText } from './LabFrame';

/** Segmented option controls, tick boxes, fact toggles and stepped number fields of the lab forms. */

/**
 * Returns the first enabled input in `root`, targeting the `:checked` radio when the first
 * enabled input belongs to a radio group with a checked option (#14, #27, #28).
 */
export function firstFocusableInput(root: HTMLElement | null): HTMLElement | null {
  if (!root) return null;
  const first = root.querySelector<HTMLInputElement>('input:not(:disabled)');
  if (!first) return null;
  if (first.type === 'radio' && first.name) {
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(first.name)
        : first.name.replace(/["\\]/g, '\\$&');
    const checked = root.querySelector<HTMLInputElement>(
      `input[type="radio"][name="${escaped}"]:checked:not(:disabled)`
    );
    if (checked) return checked;
  }
  return first;
}

/** Apple Inset Grouped container separating lab settings and predictions with hairline dividers. */
export function ControlsPanel({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-xl border border-line bg-surface px-3.5 divide-y divide-line text-ui shadow-[var(--shadow-card)] forced-colors:border-[ButtonBorder]">
      {children}
    </div>
  );
}

/** A fieldset and its legend, with spacing for lab settings and predictions. */
export function ControlGroup({
  label,
  hint,
  bare = false,
  testId,
  children,
}: {
  label: string;
  hint?: string;
  bare?: boolean;
  testId?: string;
  children: ReactNode;
}) {
  const group = (
    <fieldset data-testid={testId} className="min-w-0">
      <legend className="text-ui font-medium text-ink">
        <InlineText text={label} />
        {hint && <span className="ml-1.5 text-note font-normal text-ink-muted">{hint}</span>}
      </legend>
      {children}
    </fieldset>
  );
  return bare ? group : <div className="py-2.5">{group}</div>;
}

export interface OptionCard {
  id: string;
  label: string;
}

/**
 * Apple segmented option controls: two or three in one row, four in two rows ("one_row" puts four
 * in one). Backed by native radio buttons so arrow keys move selection naturally.
 */
export function OptionCards({
  options,
  value,
  onChange,
  disabled = false,
  oneRow = false,
  stacked = false,
}: {
  options: readonly OptionCard[];
  value: string | null;
  onChange: (id: string) => void;
  disabled?: boolean;
  oneRow?: boolean;
  stacked?: boolean;
}) {
  const name = useId();
  const centerLabels = !stacked && options.every((option) => option.label.length <= 28);
  return (
    <div className="mt-2.5 rounded-xl border border-line bg-raised p-1 forced-colors:border-[ButtonBorder]">
      <div className="-mt-3">
        <div className={`mt-3 grid gap-2 ${cardColumns(options.length, oneRow, stacked)}`}>
          {options.map((option) => {
            const checked = option.id === value;
            return (
              <label
                key={option.id}
                data-testid={`lab-option-${option.id}`}
                className={`group relative flex min-h-11 min-w-0 items-center gap-2 rounded-lg border px-3 py-2 transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent sm:pointer-fine:min-h-10 ${
                  centerLabels ? 'justify-center text-center' : 'justify-start text-left'
                } ${disabled ? 'cursor-default' : 'cursor-pointer'} ${
                  checked
                    ? 'border-line bg-surface text-ink shadow-xs forced-colors:border-[Highlight]'
                    : disabled
                      ? 'border-transparent bg-transparent text-ink-faint'
                      : 'border-transparent bg-transparent text-ink-muted hover:bg-raised-hover hover:text-ink active:bg-raised-pressed'
                }`}
              >
                <input
                  type="radio"
                  name={name}
                  value={option.id}
                  checked={checked}
                  disabled={disabled}
                  className="sr-only"
                  onChange={() => onChange(option.id)}
                />
                <CardLabel
                  text={option.label}
                  selected={checked}
                  muted={disabled && !checked}
                />
              </label>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Option cards with tick boxes: the pieces of the next message (#161). */
export function TickCards({
  options,
  values,
  onToggle,
  disabled = false,
}: {
  options: readonly OptionCard[];
  values: readonly string[];
  onToggle: (id: string, on: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className={`mt-2.5 grid gap-2 ${cardColumns(options.length, false)}`}>
      {options.map((option) => {
        const checked = values.includes(option.id);
        return (
          <label
            key={option.id}
            data-testid={`lab-option-${option.id}`}
            className="choice min-h-11 min-w-0 gap-2.5 px-3 py-2 sm:pointer-fine:min-h-10"
          >
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={(e) => onToggle(option.id, e.target.checked)}
            />
            <CardLabel text={option.label} selected={checked} muted={disabled && !checked} />
          </label>
        );
      })}
    </div>
  );
}

function CardLabel({
  text,
  selected = false,
  muted = false,
}: {
  text: string;
  selected?: boolean;
  muted?: boolean;
}) {
  return (
    <span
      className={`min-w-0 flex-1 text-ui break-words ${
        selected
          ? 'font-semibold text-ink'
          : muted
            ? 'font-medium text-ink-faint'
            : 'font-medium text-inherit'
      }`}
    >
      <InlineText text={text} />
    </span>
  );
}

function cardColumns(count: number, oneRow: boolean, stacked = false): string {
  if (stacked || count <= 1) return 'grid-cols-1';
  if (count === 5 || count === 3) return '@md:grid-cols-2 @2xl:grid-cols-3';
  if (count === 4 && oneRow) return '@md:grid-cols-2 @2xl:grid-cols-4';
  return '@md:grid-cols-2';
}

export interface ActionCard {
  id: string;
  text: string;
  /** "A" to "D" for answers. */
  letter?: string;
  /** Chosen or in force now. */
  checked: boolean;
  /** Green or red, like a graded answer. */
  result?: 'right' | 'wrong';
  /** "Best answer now" or "Your selection". */
  tag?: string;
  disabled?: boolean;
}

/**
 * Cards that act at once (#164). The arrow keys only move the focus, and Space or a click chooses,
 * so a keyboard user can read all cards first. All cards of one group share one Tab stop.
 */
export function ActionCards({
  label,
  cards,
  onChoose,
  columns = false,
  readOnly = false,
}: {
  /** Read by screen readers. */
  label: string;
  cards: readonly ActionCard[];
  onChoose: (id: string, event: React.SyntheticEvent) => void;
  /** Side by side: the two states of a fact. */
  columns?: boolean;
  readOnly?: boolean;
}) {
  const name = useId();
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter') {
      const target = e.target;
      if (
        target instanceof HTMLInputElement &&
        target.type === 'radio' &&
        !target.disabled &&
        !target.checked
      ) {
        e.preventDefault();
        onChoose(target.value, e);
      }
      return;
    }
    const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    // The browser would choose the next radio button, and that would be an answer.
    e.preventDefault();
    const inputs = [
      ...e.currentTarget.querySelectorAll<HTMLInputElement>('input:not(:disabled)'),
    ];
    const at = inputs.findIndex((input) => input === document.activeElement);
    inputs.at((at + step) % inputs.length)?.focus();
  };

  // Binary interactive facts -> Apple segmented control tray.
  if (columns && !readOnly) {
    return (
      <div
        role="radiogroup"
        aria-label={label}
        className="grid min-w-0 gap-1 rounded-xl border border-line bg-raised p-1 @md:grid-cols-2 forced-colors:border-[ButtonBorder]"
        onKeyDown={handleKeyDown}
      >
        {cards.map((card) => (
          <label
            key={card.id}
            data-testid={`lab-card-${card.id}`}
            data-result={card.result}
            className={`relative flex min-h-11 min-w-0 items-center gap-2 rounded-lg border px-3 py-2 text-ui transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent sm:pointer-fine:min-h-10 ${
              card.disabled ? 'cursor-default' : 'cursor-pointer'
            } ${
              card.checked
                ? 'border-line bg-surface font-semibold text-ink shadow-xs forced-colors:border-[Highlight]'
                : card.disabled
                  ? 'border-transparent bg-transparent text-ink-faint'
                  : 'border-transparent bg-transparent font-medium text-ink-muted hover:bg-raised-hover hover:text-ink active:bg-raised-pressed'
            }`}
          >
            <input
              key="input"
              type="radio"
              name={name}
              value={card.id}
              checked={card.checked}
              disabled={card.disabled}
              className="sr-only"
              onChange={(e) => onChoose(card.id, e)}
            />
            <span key="text" className="min-w-0 flex-1 break-words">
              <InlineText text={card.text} />
            </span>
          </label>
        ))}
      </div>
    );
  }

  // Locked binary facts -> calm Apple Inset Grouped read-only row (no disabled-input clutter).
  if (columns && readOnly) {
    return (
      <div
        role="radiogroup"
        aria-label={label}
        className="grid min-w-0 overflow-hidden rounded-xl border border-line bg-surface-pane divide-y divide-line @md:grid-cols-2 @md:divide-x @md:divide-y-0 forced-colors:border-[ButtonBorder]"
        onKeyDown={handleKeyDown}
      >
        {cards.map((card) => (
          <label
            key={card.id}
            data-testid={`lab-card-${card.id}`}
            data-result={card.result}
            className={`flex min-w-0 cursor-default items-center gap-2 px-3 py-2 text-ui ${
              card.checked
                ? 'bg-surface font-medium text-ink'
                : 'bg-surface-pane text-ink-muted'
            }`}
          >
            <input
              key="input"
              type="radio"
              name={name}
              value={card.id}
              checked={card.checked}
              disabled={card.disabled}
              className="sr-only"
              onChange={(e) => onChoose(card.id, e)}
            />
            <span key="check" className="grid size-4 shrink-0 place-items-center" aria-hidden="true">
              {card.checked && <Check className="size-4 text-accent" />}
            </span>
            <span key="text" className="min-w-0 flex-1 break-words">
              <InlineText text={card.text} />
            </span>
          </label>
        ))}
      </div>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex min-w-0 flex-col gap-2"
      onKeyDown={handleKeyDown}
    >
      {cards.map((card) => {
        const layout = readOnly ? '' : 'min-h-11 sm:pointer-fine:min-h-10';
        const textTone =
          card.disabled && !card.result && !card.checked ? 'text-ink-muted' : 'text-ink';
        return (
          <label
            key={card.id}
            data-testid={`lab-card-${card.id}`}
            data-result={card.result}
            className={`choice min-w-0 gap-2.5 px-3 py-2 ${layout}`}
          >
            <input
              key="input"
              type="radio"
              name={name}
              value={card.id}
              checked={card.checked}
              disabled={card.disabled}
              className={readOnly ? 'sr-only' : undefined}
              onChange={(e) => onChoose(card.id, e)}
            />
            {readOnly && !card.letter && (
              <span key="check" className="grid size-4 shrink-0 place-items-center" aria-hidden="true">
                {card.checked && <Check className="size-4 text-accent" />}
              </span>
            )}
            {card.letter && (
              <span
                key="letter"
                aria-hidden="true"
                className="w-4 shrink-0 text-center text-note font-semibold text-ink-muted"
              >
                {card.letter}
              </span>
            )}
            <span key="text" className="min-w-0 flex-1 text-ui break-words">
              <span className={`block ${textTone}`}>
                {card.letter && <span className="sr-only">Option {card.letter}: </span>}
                {card.result && !card.tag && (
                  <span className="sr-only">
                    {card.result === 'right' ? 'Correct: ' : 'Not quite: '}
                  </span>
                )}
                <InlineText text={card.text} />
              </span>
              {card.tag && (
                <span className="mt-1.5 block">
                  <LabTag tone={card.result ?? 'plain'}>{card.tag}</LabTag>
                </span>
              )}
            </span>
            {card.result &&
              !card.tag &&
              (card.result === 'right' ? (
                <CheckCircle2 key="result-right" aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-ok" />
              ) : (
                <XCircle key="result-wrong" aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-bad" />
              ))}
          </label>
        );
      })}
    </div>
  );
}

/**
 * All controls of a lab as groups of `ControlsPanel`. A control with `joined` belongs to the one
 * above it, so there is no line between them (#163 Step 2: a category and its tick box).
 */
export function SettingsControls({
  controls,
  settings,
  onChange,
  disabled = false,
}: {
  controls: readonly LabControl[];
  settings: LabSettings;
  /** Gets only what changed, ready for `setDraft({ settings })`. */
  onChange: (patch: LabSettings, control: LabControl) => void;
  disabled?: boolean;
}) {
  const groups: LabControl[][] = [];
  for (const control of controls) {
    if (isJoined(control) && groups.length > 0) groups[groups.length - 1].push(control);
    else groups.push([control]);
  }
  return groups.map((group) => {
    const sharedLegend =
      group.length > 1 &&
      group[0].type !== 'number' &&
      Boolean(group[0].label) &&
      group.slice(1).some((control) => !control.label);
    if (sharedLegend && group[0].label) {
      return (
        <div key={group[0].id} className="py-2.5">
          <fieldset className="min-w-0">
            <legend className="text-ui font-medium text-ink">
              <InlineText text={group[0].label} />
            </legend>
            <div className="space-y-2.5">
              {group.map((control, index) => (
                <ControlInput
                  key={control.id}
                  control={control}
                  value={settings[control.id]}
                  disabled={disabled}
                  omitLabel={index === 0}
                  onChange={(value) => onChange({ [control.id]: value }, control)}
                />
              ))}
            </div>
          </fieldset>
        </div>
      );
    }
    return (
      <div key={group[0].id} className="space-y-2.5 py-2.5">
        {group.map((control) => (
          <ControlInput
            key={control.id}
            control={control}
            value={settings[control.id]}
            disabled={disabled}
            onChange={(value) => onChange({ [control.id]: value }, control)}
          />
        ))}
      </div>
    );
  });
}

function isJoined(control: LabControl): boolean {
  return 'joined' in control && control.joined === true;
}

function ControlInput({
  control,
  value,
  disabled,
  omitLabel = false,
  onChange,
}: {
  control: LabControl;
  value: LabSettings[string];
  disabled: boolean;
  omitLabel?: boolean;
  onChange: (value: LabSettings[string]) => void;
}) {
  const testId = `lab-control-${control.id}`;
  if (control.type === 'number') {
    return (
      <NumberField
        control={control}
        value={typeof value === 'string' ? value : ''}
        disabled={disabled}
        onChange={onChange}
      />
    );
  }
  const body =
    control.type === 'options' ? (
      <OptionCards
        options={control.options}
        value={typeof value === 'string' ? value : null}
        disabled={disabled}
        oneRow={control.one_row}
        stacked={control.stacked}
        onChange={onChange}
      />
    ) : (
      <div className={`flex flex-wrap gap-x-6 gap-y-1.5 ${control.label ? 'mt-2.5' : ''}`}>
        {control.ticks.map((tick) => (
          <label
            key={tick.id}
            className={`inline-flex min-h-11 items-center gap-2.5 sm:pointer-fine:min-h-10 ${
              disabled ? 'cursor-default text-ink-muted' : 'cursor-pointer text-ink'
            }`}
          >
            <input
              type="checkbox"
              data-testid={`lab-tick-${tick.id}`}
              checked={typeof value === 'object' && value[tick.id] === true}
              disabled={disabled}
              onChange={(e) => onChange({ [tick.id]: e.target.checked })}
            />
            <InlineText text={tick.label} />
          </label>
        ))}
      </div>
    );
  return !omitLabel && control.label ? (
    <ControlGroup label={control.label} bare testId={testId}>
      {body}
    </ControlGroup>
  ) : (
    <div data-testid={testId}>{body}</div>
  );
}

/** A whole number with flanking - / + stepper buttons. A wrong entry stays as typed with its error. */
function NumberField({
  control,
  value,
  disabled,
  onChange,
}: {
  control: Extract<LabControl, { type: 'number' }>;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const [isFocused, setIsFocused] = useState(false);
  const parsed = readNumberEntry(control, value);
  const isWrong = parsed === null;
  const isEmptyWhileFocused = isFocused && value.trim() === '';
  const showError = isWrong && !isEmptyWhileFocused;
  const hasLabel = Boolean(control.label && control.label.trim().length > 0);
  const accessibleLabel = hasLabel ? plainLabText(control.label ?? '').trim() : control.id;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  const trimmed = value.trim();
  const rawInt = /^-?\d+$/.test(trimmed) ? Number(trimmed) : null;
  const canDecrement =
    !disabled && (parsed !== null ? parsed > control.min : rawInt === null || rawInt > control.min);
  const canIncrement =
    !disabled && (parsed !== null ? parsed < control.max : rawInt === null || rawInt < control.max);

  const stepBy = (delta: -1 | 1) => {
    if (disabled) return;
    let next: number;
    if (parsed !== null) {
      next = Math.max(control.min, Math.min(control.max, parsed + delta));
    } else if (rawInt !== null) {
      next = delta === -1 ? Math.min(control.max, rawInt - 1) : Math.max(control.min, rawInt + 1);
      next = Math.max(control.min, Math.min(control.max, next));
    } else {
      next =
        delta === -1
          ? Math.max(control.min, control.start - 1)
          : Math.min(control.max, control.start);
    }
    onChange(String(next));
  };

  return (
    <div data-testid={`lab-control-${control.id}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {hasLabel && (
          <label htmlFor={id} className="font-medium text-ink">
            <InlineText text={control.label ?? ''} />
          </label>
        )}
        <div
          className={`inline-flex items-stretch overflow-hidden rounded-lg border bg-surface divide-x divide-line transition-colors focus-within:border-accent forced-colors:border-[ButtonBorder] ${
            showError ? 'border-bad' : 'border-line-strong'
          }`}
        >
          <button
            type="button"
            data-testid={`lab-number-dec-${control.id}`}
            aria-label={`Decrease ${accessibleLabel}`}
            disabled={!canDecrement}
            onClick={() => stepBy(-1)}
            className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center bg-raised text-ink-body transition-colors hover:bg-raised-hover hover:text-ink active:bg-raised-pressed focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:bg-surface-pane disabled:text-ink-faint sm:pointer-fine:h-10 sm:pointer-fine:w-10"
          >
            <Minus aria-hidden="true" className="size-4 shrink-0" />
          </button>
          <input
            id={id}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            className="min-h-11 w-16 bg-surface px-2 text-center text-body text-ink tabular-nums outline-none focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:bg-raised disabled:text-ink-faint sm:pointer-fine:min-h-10"
            value={value}
            disabled={disabled}
            aria-label={!hasLabel ? control.id : undefined}
            aria-invalid={showError || undefined}
            aria-describedby={showError ? `${hintId} ${errorId}` : hintId}
            onFocus={() => setIsFocused(true)}
            onBlur={() => setIsFocused(false)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp') {
                e.preventDefault();
                if (canIncrement) stepBy(1);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                if (canDecrement) stepBy(-1);
              }
            }}
            onChange={(e) => onChange(e.target.value)}
          />
          <button
            type="button"
            data-testid={`lab-number-inc-${control.id}`}
            aria-label={`Increase ${accessibleLabel}`}
            disabled={!canIncrement}
            onClick={() => stepBy(1)}
            className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center bg-raised text-ink-body transition-colors hover:bg-raised-hover hover:text-ink active:bg-raised-pressed focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:bg-surface-pane disabled:text-ink-faint sm:pointer-fine:h-10 sm:pointer-fine:w-10"
          >
            <Plus aria-hidden="true" className="size-4 shrink-0" />
          </button>
        </div>
        <span id={hintId} className="text-note text-ink-muted tabular-nums">
          ({control.min}–{control.max})
        </span>
      </div>
      <p
        id={errorId}
        role="status"
        aria-live="polite"
        data-testid="lab-number-error"
        className={showError ? 'mt-1.5 text-note text-bad' : 'sr-only'}
      >
        {showError ? control.error : ''}
      </p>
    </div>
  );
}
