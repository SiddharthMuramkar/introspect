import { LabFormNotBuiltError } from '../../shared/form';
import type { BuildOutcome, BuildRound } from './schema';
import type { BuildDraft, BuildScreen } from './types';

/** Pure lookups for the "build" form (#161). The browser uses this file too: no zod here. */

/**
 * The table row for this order of pieces, with `{position:...}` filled in. See `PIECE_POSITION` in
 * `shared/orders.ts`.
 */
export function findBuildOutcome(round: BuildRound, pieces: readonly string[]): BuildOutcome {
  void round;
  void pieces;
  throw new LabFormNotBuiltError('build', 'findBuildOutcome');
}

/** The user message that holds these pieces, as JSON text for the list. */
export function composeNextMessage(
  pieces: ReadonlyArray<{ id: string; code: string }>,
  order: readonly string[]
): string {
  void pieces;
  void order;
  throw new LabFormNotBuiltError('build', 'composeNextMessage');
}

/** See `LabForm.cleanDraft`. */
export function cleanBuildDraft(screen: BuildScreen, raw: unknown): BuildDraft {
  void screen;
  void raw;
  throw new LabFormNotBuiltError('build', 'cleanBuildDraft');
}
