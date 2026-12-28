import type { z } from 'zod';

/** An action that this lab can't do now. The RPC route sends the message and the status. */
export class LabActionError extends Error {
  readonly statusCode: 400 | 409;
  constructor(message: string, statusCode: 400 | 409 = 400) {
    super(message);
    this.name = 'LabActionError';
    this.statusCode = statusCode;
  }
}

/** A stub of the #138 contract that its ticket has not filled in yet. */
export class LabFormNotBuiltError extends Error {
  constructor(form: string, what: string) {
    super(`Lab form "${form}" is not built yet: ${what}`);
    this.name = 'LabFormNotBuiltError';
  }
}

export const LAB_CHANGED_ELSEWHERE_MESSAGE =
  'You changed this in another tab. This is the newest version.';

/**
 * The part of a lab's state that every form shares. It is saved under `state.lab`, next to
 * `state.labDraft` and `state.completed`:
 * - `lab` is written by the server only. `screen` holds everything the Learner can see now, and
 *   nothing that would give a result away before they decide.
 * - `labDraft` is the Learner's own work since the last action: settings, a guess, chosen pieces.
 */
export interface LabState<TScreen = unknown> {
  form: string;
  /** Grows by one with every action, "Reset" included. */
  actionCount: number;
  /** Tells a lost reply from a lost request (#151). */
  lastSubmissionId: string | null;
  screen: TScreen;
}

/** What one action leaves behind. */
export interface LabStep<TScreen, TDraft> {
  screen: TScreen;
  draft: TDraft;
  /** True once the Learner has reached the end or the goal. */
  completed: boolean;
}

/** Plays a lab through the production RPC handler. Used by the content dry run and table tests. */
export interface LabPlayer<TScreen, TDraft, TAction> {
  readonly screen: TScreen;
  readonly draft: TDraft;
  readonly completed: boolean;
  /** Runs one action. `draft` is the Learner's unsaved work, as the browser sends it. */
  act(action: TAction | { type: 'reset' }, draft?: Partial<TDraft>): void;
}

/**
 * Everything the server needs to know about one form of a lab. Each form lives in its own folder and
 * is listed once in `registry.ts`. There is no database, clock or randomness in here.
 */
export interface LabForm<TLab, TScreen, TDraft, TAction> {
  form: string;
  /** Actions besides "reset", which the engine handles for all forms. */
  actionSchema: z.ZodType<TAction>;
  /** The lab as it opens, and after "Reset". */
  open(lab: TLab): { screen: TScreen; draft: TDraft };
  /**
   * Draft that fits this screen, taken from whatever was saved. Unknown ids are dropped, never
   * refused, because a late save can come from another tab. The view uses it too.
   */
  cleanDraft(screen: TScreen, raw: unknown): TDraft;
  /** Throws `LabActionError` when the action doesn't fit the screen or the draft. */
  act(params: {
    lab: TLab;
    screen: TScreen;
    draft: TDraft;
    action: TAction;
  }): LabStep<TScreen, TDraft>;
  /** What the Tutor reads: what was sent or set, what came back, what is still open. In words. */
  tutorSummary(params: {
    screen: TScreen;
    draft: TDraft;
    completed: boolean;
  }): Record<string, unknown>;
  /**
   * Plays every combination, order or path and compares each result with its row in the table.
   * `play()` starts a new lab. Returns one name for each thing played and one line for each problem.
   */
  dryRun(
    lab: TLab,
    play: () => LabPlayer<TScreen, TDraft, TAction>
  ): { played: string[]; problems: string[] };
}

// The registry holds forms with different types under one name, so their types are erased there.
export type AnyLabForm = LabForm<any, any, any, any>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
