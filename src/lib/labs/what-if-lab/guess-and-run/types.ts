import type { LabControl, LabSettings } from '../../shared/settings';

/** Everything on screen in the guess-and-run form (#162). */
export interface GuessAndRunScreen {
  goal: string;
  /** Without the ranges of a number field: see `publicControls`. */
  controls: LabControl[];
  guess: { label: string; options: Array<{ id: string; label: string }> };
  rows: Array<{ id: string; title: string; detail: string | null }>;
  /** The last run. Null before the first. It is out of date while the settings differ. */
  run: {
    settings: LabSettings;
    goalReached: boolean;
    /** Label of the guess this run was compared with. */
    guessed: string | null;
    line: string;
    why: string;
    note: string | null;
    /** By row id. `changed` is false in the first run. */
    rows: Record<string, { right: boolean; text: string; changed: boolean }>;
    /** 1 for the first run since the Step opened or "Reset". */
    number: number;
  } | null;
}

export interface GuessAndRunDraft {
  settings: LabSettings;
  /** Empty after each run. */
  guess: string | null;
}

export type GuessAndRunAction = { type: 'run' };
