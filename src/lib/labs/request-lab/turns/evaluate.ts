import { isRecord, LabActionError } from '../../shared/form';
import type { LabMessage } from '../../shared/text-schema';
import type { TurnsLab, TurnsReply } from './schema';
import type { TurnsDraft, TurnsScreen } from './types';

/** Pure lookups for the "turns" form (#160). The browser uses this file too: no zod here. */

/**
 * What the boxes show with this draft: the list "Your program sends", ready for the next Send.
 * With a chosen card that is `cardsFollow` plus the card's result, otherwise the last list.
 */
export function listOnScreen(screen: TurnsScreen, draft: TurnsDraft): LabMessage[] {
  if (typeof draft.cardId === 'string') {
    const card = screen.cards.find((c) => c.id === draft.cardId);
    if (card) return [...screen.cardsFollow, card.message];
  }
  return screen.messages;
}

/** The reply that this Send brings, given the current screen and chosen tool result card. */
export function findNextReply(
  lab: TurnsLab,
  screen: TurnsScreen,
  cardId: string | null
): TurnsReply {
  const byId = new Map(lab.replies.map((reply) => [reply.id, reply]));

  if (screen.cardsReplyId === null) {
    const first = byId.get(lab.first_reply);
    if (!first) {
      throw new LabActionError('This exercise has no starting reply.', 400);
    }
    return first;
  }

  if (!cardId) {
    throw new LabActionError('Choose what the tool returns first.', 400);
  }

  const parentReply = byId.get(screen.cardsReplyId);
  const result = parentReply?.results?.find((entry) => entry.id === cardId);
  if (!result) {
    throw new LabActionError('Choose one of the shown tool results.', 400);
  }

  const nextReply = byId.get(result.next_reply);
  if (!nextReply) {
    throw new LabActionError('This exercise has no reply for that tool result.', 400);
  }

  return nextReply;
}

/** See `LabForm.cleanDraft`. */
export function cleanTurnsDraft(screen: TurnsScreen, raw: unknown): TurnsDraft {
  if (
    isRecord(raw) &&
    typeof raw.cardId === 'string' &&
    Array.isArray(screen?.cards) &&
    screen.cards.some((card) => card.id === raw.cardId)
  ) {
    return { cardId: raw.cardId };
  }
  return { cardId: null };
}
