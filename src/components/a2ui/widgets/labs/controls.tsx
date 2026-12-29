'use client';

import { useId, useState, type ReactNode } from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';
import {
  readNumberEntry,
  type LabControl,
  type LabSettings,
} from '@/lib/labs/shared/settings';
import { InlineText } from '../shared';
import { LabTag } from './boxes';

/** Option cards, tick boxes and the number field of the lab forms. */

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

/** The one box around all controls, with lines between the groups. */
export function ControlsPanel({ children }: { children: ReactNode }) {
  return <div className="panel divide-y divide-line text-ui">{children}</div>;
}

/** One part of the box, or with `bare` a group outside it. The label is a real legend. */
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
  return bare ? group : <div className="px-4 py-4 sm:px-5">{group}</div>;
}

export interface OptionCard {
  id: string;
  label: string;
}

/**
 * Option cards side by side: two or three in one row, four in two rows. "one_row" puts four in one.
 * They are radio buttons, so the arrow keys choose. For cards that act at once see `ActionCards`.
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
  return (
    <div className={`mt-3 grid gap-2 ${cardColumns(options.length, oneRow, stacked)}`}>
      {options.map((option) => {
        const checked = option.id === value;
        return (
          <label
            key={option.id}
            data-testid={`lab-option-${option.id}`}
            className={`choice min-w-0${disabled ? (checked ? ' opacity-80' : ' opacity-60') : ''}`}
          >
            <input
              type="radio"
              name={name}
              value={option.id}
              checked={checked}
              disabled={disabled}
              onChange={() => onChange(option.id)}
            />
            <CardLabel text={option.label} muted={disabled && !checked} />
          </label>
        );
      })}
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
    <div className={`mt-3 grid gap-2 ${cardColumns(options.length, false)}`}>
      {options.map((option) => {
        const checked = values.includes(option.id);
        return (
          <label
            key={option.id}
            data-testid={`lab-option-${option.id}`}
            className={`choice min-w-0${disabled ? (checked ? ' opacity-80' : ' opacity-60') : ''}`}
          >
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled}
              onChange={(e) => onToggle(option.id, e.target.checked)}
            />
            <CardLabel text={option.label} muted={disabled && !checked} />
          </label>
        );
      })}
    </div>
  );
}

function CardLabel({ text, muted = false }: { text: string; muted?: boolean }) {
  return (
    <span
      className={`min-w-0 flex-1 text-ui font-medium break-words ${
        muted ? 'text-ink-muted' : 'text-ink'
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
}: {
  /** Read by screen readers. */
  label: string;
  cards: readonly ActionCard[];
  onChoose: (id: string, event: React.SyntheticEvent) => void;
  /** Side by side: the two states of a fact. */
  columns?: boolean;
}) {
  const name = useId();
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={columns ? 'grid min-w-0 gap-2.5 @md:grid-cols-2' : 'flex min-w-0 flex-col gap-2.5'}
      onKeyDown={(e) => {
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
      }}
    >
      {cards.map((card) => {
        const disabledClass = card.disabled
          ? card.result
            ? ' opacity-90'
            : card.checked
              ? ' opacity-75'
              : ' opacity-55'
          : '';
        const textTone =
          card.disabled && !card.result && !card.checked ? 'text-ink-muted' : 'text-ink';
        return (
          <label
            key={card.id}
            data-testid={`lab-card-${card.id}`}
            data-result={card.result}
            className={`choice min-w-0 transition-colors${disabledClass}`}
          >
            <input
              type="radio"
              name={name}
              value={card.id}
              checked={card.checked}
              disabled={card.disabled}
              onChange={(e) => onChoose(card.id, e)}
            />
            {card.letter && <LetterChip letter={card.letter} card={card} />}
            <span className="min-w-0 flex-1 text-ui break-words">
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
                <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-ok" />
              ) : (
                <XCircle aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-bad" />
              ))}
          </label>
        );
      })}
    </div>
  );
}

function LetterChip({ letter, card }: { letter: string; card: ActionCard }) {
  const look =
    card.result === 'right'
      ? 'border-line bg-raised text-ok'
      : card.result === 'wrong'
        ? 'border-line bg-raised text-bad'
        : card.checked
          ? 'border-line-strong bg-raised text-ink'
          : 'border-line bg-raised text-ink-muted';
  return (
    <span
      aria-hidden="true"
      className={`mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-md border text-note font-semibold transition-colors ${look}`}
    >
      {letter}
    </span>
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
        <div key={group[0].id} className="px-4 py-4 sm:px-5">
          <fieldset className="min-w-0">
            <legend className="text-ui font-medium text-ink">
              <InlineText text={group[0].label} />
            </legend>
            <div className="space-y-3">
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
      <div key={group[0].id} className="space-y-3 px-4 py-4 sm:px-5">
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
            className={`inline-flex min-h-11 items-center gap-2.5 sm:min-h-6 ${
              disabled
                ? 'cursor-not-allowed text-ink-muted opacity-60'
                : 'cursor-pointer text-ink'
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

/** A whole number. A wrong entry stays as typed, with the red border and the message below. */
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
  const isWrong = readNumberEntry(control, value) === null;
  const isEmptyWhileFocused = isFocused && value.trim() === '';
  const showError = isWrong && !isEmptyWhileFocused;
  const hasLabel = Boolean(control.label && control.label.trim().length > 0);
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  return (
    <div data-testid={`lab-control-${control.id}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {hasLabel && (
          <label htmlFor={id} className="font-medium text-ink">
            <InlineText text={control.label ?? ''} />
          </label>
        )}
        <input
          id={id}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          className="field w-24 tabular-nums"
          value={value}
          disabled={disabled}
          aria-label={!hasLabel ? control.id : undefined}
          aria-invalid={showError || undefined}
          aria-describedby={showError ? `${hintId} ${errorId}` : hintId}
          onFocus={() => setIsFocused(true)}
          onBlur={() => setIsFocused(false)}
          onChange={(e) => onChange(e.target.value)}
        />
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
