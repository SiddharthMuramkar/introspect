import { LabFormNotBuiltError } from '../../shared/form';
import type { LabMessage } from '../../shared/text-schema';
import type { TurnsLab, TurnsReply } from './schema';
import type { TurnsDraft, TurnsScreen } from './types';

/** Pure lookups for the "turns" form (#160). The browser uses this file too: no zod here. */

/**
 * What the boxes show with this draft: the list "Your program sends", ready for the next Send.
 * With a chosen card that is `cardsFollow` plus the card's result, otherwise the last list.
 */
export function listOnScreen(screen: TurnsScreen, draft: TurnsDraft): LabMessage[] {
  void screen;
  void draft;
  throw new LabFormNotBuiltError('turns', 'listOnScreen');
}

/** The reply that this Send brings, and the paths taken so far. */
export function findNextReply(lab: TurnsLab, screen: TurnsScreen, cardId: string | null): TurnsReply {
  void lab;
  void screen;
  void cardId;
  throw new LabFormNotBuiltError('turns', 'findNextReply');
}

/** See `LabForm.cleanDraft`. */
export function cleanTurnsDraft(screen: TurnsScreen, raw: unknown): TurnsDraft {
  void screen;
  void raw;
  throw new LabFormNotBuiltError('turns', 'cleanTurnsDraft');
}
