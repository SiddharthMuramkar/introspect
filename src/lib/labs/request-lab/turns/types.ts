import type { LabMessage } from '../../shared/text-schema';

/** Everything on screen in the turn-by-turn form (#160). */
export interface TurnsScreen {
  goal: string;
  intro: string;
  choicesLabel: string;
  /** The list of the last Send. Before the first one: the list it will send. */
  messages: LabMessage[];
  /** Null before the first Send. */
  reply: {
    code: string;
    /** Plain line below the reply, or the sentence that compares all paths. */
    note: string | null;
  } | null;
  /** Results of the tool the Learner can choose now. Empty before the first Send. */
  cards: Array<{ id: string; label: string; message: LabMessage }>;
  /** The list that a card's result is added to. It ends with Claude's request. */
  cardsFollow: LabMessage[];
  /** Reply that the cards belong to. Null before the first Send. */
  cardsReplyId: string | null;
  /** True when this path has ended and the cards are the first choice again. */
  pathEnded: boolean;
  /** Labels of the results chosen on the open path, for the Tutor. */
  chosenLabels: string[];
  /** Ids of the last replies already reached. */
  endedPaths: string[];
  allPathsTaken: boolean;
  /** Number of messages in the last Send. 0 before the first. */
  sentCount: number;
  /** Set from the second Send on. */
  resendNote: string | null;
}

export interface TurnsDraft {
  /** Card the Learner has chosen since the last Send. */
  cardId: string | null;
}

export type TurnsAction = { type: 'send' };
