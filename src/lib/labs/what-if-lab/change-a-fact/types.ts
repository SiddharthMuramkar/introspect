export type FactState = 'start' | 'other';

/**
 * Everything on screen in the change-a-fact form (#164). In the phase "find" no field may tell which
 * sentences are facts, so `facts` is null until the deciding sentence is found.
 */
export interface ChangeAFactScreen {
  phase: 'find' | 'switch' | 'trick' | 'free';
  task: string;
  /** The case in order, with the text it has when the Step opens. */
  sentences: Array<{ id: string; text: string }>;
  /** The sentences that can be switched, by id. */
  facts: Record<string, { start: string; other: string; state: FactState }> | null;
  /** In the order of their letters. */
  answers: Array<{ id: string; text: string }>;
  /** Answer with the tag "Best answer now". Null in the trick round before the pick. */
  bestAnswerId: string | null;
  /** Reply to the last click. "neutral" is the free play after the last round. */
  reply: { tone: 'right' | 'wrong' | 'neutral'; text: string } | null;
  /** Sentence clicked last in the phase "find". */
  clickedSentenceId: string | null;
  /** Answer picked in the trick round. */
  pickedAnswerId: string | null;
  /** The task is done: the cards are off and "Next question" is on. */
  solved: boolean;
  /** Round in `lab.rounds`, counted from 0. Null in "find" and "free". */
  round: number | null;
  /**
   * Facts at the start of this round. A wrong switch goes back to them first.
   * During a `switch` round, if `switch_fact` sets `action.to === roundStart[action.factId]`
   * (clicking a wrongly switched fact back to its starting state), revert `facts` to `roundStart`,
   * recompute `bestAnswerId` from `results`, and set `reply: null` (never show `round.replies[factId]`,
   * which describes flipping away from `roundStart`).
   */
  roundStart: Record<string, FactState> | null;
  /** Each answer beside the facts that make it right. Only in the phase "free". */
  summary: Array<{ answerId: string; fits: string }> | null;
}

/** Every click is an action of its own, so nothing waits for a save. */
export type ChangeAFactDraft = Record<string, never>;

export type ChangeAFactAction =
  | { type: 'click_sentence'; sentenceId: string }
  | { type: 'switch_fact'; factId: string; to: FactState }
  | { type: 'pick_answer'; answerId: string }
  | { type: 'next' };
