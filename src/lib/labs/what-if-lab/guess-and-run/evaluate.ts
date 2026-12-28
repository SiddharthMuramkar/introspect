import { LabFormNotBuiltError } from '../../shared/form';
import type { LabSettings } from '../../shared/settings';
import type { GuessAndRunLab } from './schema';
import type { GuessAndRunDraft, GuessAndRunScreen } from './types';

/** Pure lookups for the "guess_and_run" form (#162). The browser uses this file too: no zod here. */

/**
 * The result of these settings: every row's outcome, the line, the sentence and whether the goal is
 * reached (every row is right). Numbers are filled in, and rows that differ from `previous` are
 * marked as changed. Null while a number field holds an entry that is not allowed.
 */
export function evaluateRun(
  lab: GuessAndRunLab,
  params: { settings: LabSettings; guess: string | null; previous: GuessAndRunScreen['run'] }
): NonNullable<GuessAndRunScreen['run']> | null {
  void lab;
  void params;
  throw new LabFormNotBuiltError('guess_and_run', 'evaluateRun');
}

/** True while the settings differ from those of the last run: the box says only "Run again". */
export function isRunOutOfDate(screen: GuessAndRunScreen, draft: GuessAndRunDraft): boolean {
  void screen;
  void draft;
  throw new LabFormNotBuiltError('guess_and_run', 'isRunOutOfDate');
}

/** See `LabForm.cleanDraft`. */
export function cleanGuessAndRunDraft(screen: GuessAndRunScreen, raw: unknown): GuessAndRunDraft {
  void screen;
  void raw;
  throw new LabFormNotBuiltError('guess_and_run', 'cleanGuessAndRunDraft');
}
