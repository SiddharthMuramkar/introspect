import { isRecord } from '../../shared/form';
import {
  cleanSettings,
  fillNumbers,
  findRow,
  numbersInSettings,
  readNumberEntry,
  sameSettings,
  settingsToValues,
  startSettings,
  type LabControl,
  type LabSettings,
  type LabValues,
} from '../../shared/settings';
import type { GuessAndRunLab } from './schema';
import type { GuessAndRunDraft, GuessAndRunScreen } from './types';

/** Pure lookups for the "guess_and_run" form (#162). The browser uses this file too: no zod here. */

/**
 * True when every control has an allowed setting. Works with `publicControls` too, where a number
 * field's ranges are omitted.
 */
export function hasValidSettings(
  controls: readonly LabControl[],
  settings: LabSettings
): boolean {
  return controls.every((control) => {
    const value = settings[control.id];
    if (control.type === 'number') {
      return readNumberEntry(control, value) !== null;
    }
    if (control.type === 'options') {
      return typeof value === 'string' && control.options.some((o) => o.id === value);
    }
    return true;
  });
}

/** True when the Learner can press "Run" now: the first run needs a guess and valid settings. */
export function canRunGuessAndRun(
  screen: GuessAndRunScreen,
  draft: GuessAndRunDraft
): boolean {
  if (
    screen.run === null &&
    (draft.guess === null || !screen.guess.options.some((o) => o.id === draft.guess))
  ) {
    return false;
  }
  return hasValidSettings(screen.controls, draft.settings);
}

/** Result box headline, putting the Learner's guess before the outcome when they made one. */
export function formatResultLine(run: NonNullable<GuessAndRunScreen['run']>): string {
  if (run.guessed !== null && run.guessed.length > 0) {
    const expected = /[.!?]$/.test(run.guessed) ? run.guessed : `${run.guessed}.`;
    return `You expected: ${expected} ${run.line}`;
  }
  return run.line;
}

/** Result box explanation, joining the optional note onto the sentence when present. */
export function formatResultWhy(run: NonNullable<GuessAndRunScreen['run']>): string {
  if (run.note !== null && run.note.length > 0) {
    return `${run.why} ${run.note}`;
  }
  return run.why;
}

/**
 * The result of these settings: every row's outcome, the line, the sentence and whether the goal is
 * reached (every row is right). Numbers are filled in, and rows that differ from `previous` are
 * marked as changed. Null while a number field holds an entry that is not allowed.
 */
export function evaluateRun(
  lab: GuessAndRunLab,
  params: { settings: LabSettings; guess: string | null; previous: GuessAndRunScreen['run'] }
): NonNullable<GuessAndRunScreen['run']> | null {
  if (!hasValidSettings(lab.controls, params.settings)) return null;
  const values = settingsToValues(lab.controls, params.settings);
  if (values === null) return null;

  const numbers = numbersInSettings(lab.controls, params.settings);
  const runSettings = cleanSettings(lab.controls, params.settings);
  for (const control of lab.controls) {
    if (control.type === 'number') {
      runSettings[control.id] = String(numbers[control.id]);
    } else if (control.type === 'ticks') {
      runSettings[control.id] = Object.fromEntries(
        control.ticks.map((tick) => [tick.id, values[tick.id] === 'true'])
      );
    }
  }

  const rows: NonNullable<GuessAndRunScreen['run']>['rows'] = {};
  for (const row of lab.rows) {
    const outcome = findRow(row.outcomes, values);
    const text = fillNumbers(outcome.text, numbers);
    const prevRow = params.previous?.rows[row.id];
    const changed =
      params.previous !== null &&
      (!prevRow || prevRow.right !== outcome.right || prevRow.text !== text);
    rows[row.id] = { right: outcome.right, text, changed };
  }

  const goalReached = lab.rows.every((row) => rows[row.id].right);
  const resultValues: LabValues = {
    ...values,
    ...Object.fromEntries(lab.rows.map((row) => [row.id, String(rows[row.id].right)])),
  };
  const result = findRow(lab.results, resultValues);
  const line = fillNumbers(result.line, numbers);
  const why = fillNumbers(result.why, numbers);
  const note = result.note ? fillNumbers(result.note, numbers) : null;
  const guessed =
    params.guess !== null
      ? (lab.guess.options.find((o) => o.id === params.guess)?.label ?? null)
      : null;
  const number = (params.previous?.number ?? 0) + 1;

  return {
    settings: runSettings,
    goalReached,
    guessed,
    line,
    why,
    note,
    rows,
    number,
  };
}

/** True while the settings differ from those of the last run: the box says only "Run again". */
export function isRunOutOfDate(screen: GuessAndRunScreen, draft: GuessAndRunDraft): boolean {
  if (screen.run === null) return false;
  return !sameSettings(screen.controls, screen.run.settings, draft.settings);
}

/** See `LabForm.cleanDraft`. */
export function cleanGuessAndRunDraft(screen: GuessAndRunScreen, raw: unknown): GuessAndRunDraft {
  const record = isRecord(raw) ? raw : {};
  const fallback = screen.run
    ? cleanSettings(screen.controls, screen.run.settings)
    : startSettings(screen.controls);
  const settings = cleanSettings(screen.controls, record.settings, fallback);
  const guess =
    typeof record.guess === 'string' && screen.guess.options.some((o) => o.id === record.guess)
      ? record.guess
      : null;
  return { settings, guess };
}
