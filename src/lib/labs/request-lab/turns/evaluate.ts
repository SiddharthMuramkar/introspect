import type { LabMessage } from '../../shared/text-schema';
import type { TurnsLab, TurnsReply } from './schema';
import type { TurnsDraft, TurnsScreen } from './types';
export function listOnScreen(screen: TurnsScreen, draft: TurnsDraft): LabMessage[] {
  const card = screen.cards.find((c) => c.id === draft.cardId);
  return card ? [...screen.cardsFollow, card.message] : screen.messages;
}
export function findNextReply(lab: TurnsLab, screen: TurnsScreen, cardId: string | null): TurnsReply {
  const id = screen.reply === null ? lab.first_reply : lab.replies.find((r) => r.id === screen.cardsReplyId)!.results!.find((r) => r.id === cardId)!.next_reply;
  return lab.replies.find((r) => r.id === id)!;
}
export function cleanTurnsDraft(screen: TurnsScreen, raw: unknown): TurnsDraft {
  const cardId = (raw as { cardId?: unknown } | null)?.cardId;
  return { cardId: screen.cards.some((c) => c.id === cardId) ? (cardId as string) : null };
}
