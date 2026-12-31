'use client';

import { normalizePickCount, normalizeSelectedOptionIds } from '@/lib/assessments/multi-response';
import type { AttemptOptionDTO } from '@/lib/assessments/types';
import { PlainMarkdown } from './PlainMarkdown';

export interface AttemptQuestionChoicesProps {
  itemPosition: number;
  pickCount?: number | null;
  options: readonly AttemptOptionDTO[];
  selectedOptionId: string | null;
  selectedOptionIds?: readonly string[] | null;
  disabled: boolean;
  onSelectSingle: (optionId: string) => void;
  onToggleMulti: (optionId: string) => void;
}

/**
 * Shared option-list renderer for Topic Test and Mock Exam runners.
 *
 * - Single-answer (`pickCount == null`): renders the exact existing radio-button
 *   fieldset, screen-reader legend, and `.choice` rows byte-for-byte unchanged.
 * - Multiple-response (`pickCount` 2 or 3): renders the `Choose <N> answers.` +
 *   `<k> of <N> selected` instruction row above a checkbox fieldset, disabling
 *   remaining unchecked boxes once `N` options are selected while keeping
 *   checked boxes enabled so the learner can untick one to swap.
 */
export function AttemptQuestionChoices({
  itemPosition,
  pickCount,
  options,
  selectedOptionId,
  selectedOptionIds,
  disabled,
  onSelectSingle,
  onToggleMulti,
}: AttemptQuestionChoicesProps) {
  const resolvedPickCount = normalizePickCount(pickCount);

  if (resolvedPickCount === null) {
    const singleSelectedId =
      selectedOptionId ?? normalizeSelectedOptionIds(selectedOptionIds, selectedOptionId)?.[0] ?? null;
    return (
      <fieldset className="mt-6 min-w-0 disabled:opacity-50" disabled={disabled}>
        <legend className="sr-only">
          Select one best answer for Question {itemPosition + 1}
        </legend>
        <div className="space-y-3">
          {options.map((opt) => {
            const isSelected = singleSelectedId === opt.optionId;
            return (
              <label
                key={opt.optionId}
                data-testid={`option-${opt.displayLetter}`}
                data-option-id={opt.optionId}
                className="choice"
              >
                <input
                  type="radio"
                  name={`question-${itemPosition}`}
                  value={opt.optionId}
                  checked={isSelected}
                  disabled={disabled}
                  onChange={() => onSelectSingle(opt.optionId)}
                />
                <span
                  className={`text-ui font-semibold ${
                    isSelected ? 'text-ink' : 'text-ink-muted'
                  }`}
                >
                  {opt.displayLetter}.
                </span>
                <div className="min-w-0 flex-1 text-ui text-ink">
                  <PlainMarkdown
                    text={opt.textMarkdown}
                    allowLinks={false}
                    headingBaseLevel={3}
                  />
                </div>
              </label>
            );
          })}
        </div>
      </fieldset>
    );
  }

  const orderedOptionIds = options.map((o) => o.optionId);
  const selectedList =
    normalizeSelectedOptionIds(selectedOptionIds, selectedOptionId, orderedOptionIds) ?? [];
  const selectedSet = new Set(selectedList);
  const selectedCount = selectedList.length;
  const isAtCap = selectedCount >= resolvedPickCount;

  return (
    <>
      <div
        data-testid="multi-response-instruction-row"
        className="mt-4 flex flex-wrap items-center justify-between gap-2"
      >
        <span
          data-testid="multi-response-instruction"
          className="text-note font-medium text-accent"
        >
          Choose {resolvedPickCount} answers.
        </span>
        <span
          data-testid="multi-response-selection-count"
          className={`text-note font-medium tabular-nums ${
            selectedCount === resolvedPickCount ? 'text-ok' : 'text-ink-muted'
          }`}
        >
          {selectedCount} of {resolvedPickCount} selected
        </span>
      </div>

      <fieldset className="mt-3 min-w-0 disabled:opacity-50" disabled={disabled}>
        <legend className="sr-only">
          Select {resolvedPickCount} answers for Question {itemPosition + 1}
        </legend>
        <div className="space-y-3">
          {options.map((opt) => {
            const isSelected = selectedSet.has(opt.optionId);
            const isOptionDisabled = disabled || (isAtCap && !isSelected);
            return (
              <label
                key={opt.optionId}
                data-testid={`option-${opt.displayLetter}`}
                data-option-id={opt.optionId}
                className="choice"
              >
                <input
                  type="checkbox"
                  name={`question-${itemPosition}`}
                  value={opt.optionId}
                  checked={isSelected}
                  disabled={isOptionDisabled}
                  onChange={() => onToggleMulti(opt.optionId)}
                />
                <span
                  className={`text-ui font-semibold ${
                    isSelected ? 'text-ink' : 'text-ink-muted'
                  }`}
                >
                  {opt.displayLetter}.
                </span>
                <div className="min-w-0 flex-1 text-ui text-ink">
                  <PlainMarkdown
                    text={opt.textMarkdown}
                    allowLinks={false}
                    headingBaseLevel={3}
                  />
                </div>
              </label>
            );
          })}
        </div>
      </fieldset>
    </>
  );
}
