import type { LabMessage } from '../../shared/text-schema';

/** Everything on screen while the Learner builds the next message (#161). */
export interface BuildScreen {
  goal: string;
  /** The list above the next message. It grows by two when a round is done. */
  messages: LabMessage[];
  /** Counted from 0. */
  round: number;
  piecesLabel: string;
  nextMessageName: string;
  /** Pieces of this round, in the order of their cards. */
  pieces: Array<{ id: string; label: string; code: string }>;
  /** What the last Send brought. It stays until the next Send. */
  answer: {
    type: 'error' | 'reply' | 'next_round' | 'done';
    code: string;
    why: string | null;
    /** Labels of the pieces that were sent, in order, for the Tutor. */
    sentLabels: string[];
  } | null;
  /** The last round is done: cards and "Send to Claude" are off. */
  finished: boolean;
}

export interface BuildDraft {
  /** Ids of the pieces in the next message, top to bottom. */
  pieces: string[];
}

export type BuildAction = { type: 'send' };
