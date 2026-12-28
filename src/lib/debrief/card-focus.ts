import type { DataQuestionFocusPayload } from '@/lib/contracts';
import { questionTheReplyIsAbout } from './question-numbers';

/** The question a turn is about, next to the one on the focused card. */
interface TurnFocus {
  /** Null when no card is on screen: then none opens by itself. */
  cardPosition: number | null;
  focusItemPosition: number | null;
  results: { totalItems: number };
}

/** Where the card belongs once the Learner's message is read. Null when there is no card. */
export function cardBeforeReply(focus: TurnFocus | null): number | null {
  if (!focus || focus.cardPosition === null) return null;
  return focus.focusItemPosition ?? focus.cardPosition;
}

/** Where the card belongs once the reply shows which question it is about. */
export function cardAfterReply(focus: TurnFocus | null, reply: string): number | null {
  const before = cardBeforeReply(focus);
  if (!focus || before === null) return null;
  return questionTheReplyIsAbout(reply, focus.results.totalItems, before) ?? before;
}

const isPosition = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** The saved part that lets a reloaded page make a change it missed. Empty when the card stays. */
export function questionFocusPart(
  data: unknown
): Array<{ type: 'data-question-focus'; data: DataQuestionFocusPayload }> {
  const { from, to } = (data ?? {}) as { from?: unknown; to?: unknown };
  return isPosition(from) && isPosition(to) && from !== to
    ? [{ type: 'data-question-focus', data: { from, to } }]
    : [];
}
