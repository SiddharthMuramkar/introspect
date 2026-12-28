/** Everything on screen while the Learner orders the parts of a request (#170). */
export interface OrderScreen {
  goal: string;
  intro: string;
  /** In the order they had when the Step opened, with the text of the first request. */
  parts: Array<{ id: string; name: string; code: string; fixed: boolean }>;
  /** 0, 1 or 2 since the last move or "Reset". */
  sends: 0 | 1 | 2;
  /** Movable part ids in the order sent on the last Send, or null before the first Send. */
  sentOrder?: string[] | null;
  /** Shown only while `draft.moved` is false, as are the fields below. */
  sentLine: string | null;
  reply: { code: string; why: string; closing: string | null } | null;
  /** Text of the parts that changed in the second request, by part id. Null before that Send. */
  secondCodes: Record<string, string> | null;
  /** Ids of the parts the second request read from the cache. Null before that Send. */
  fromCache: string[] | null;
}

export interface OrderDraft {
  /** Ids of the parts that can move, top to bottom. */
  order: string[];
  /** A part moved since the last Send: the first request is back and the cache is empty. */
  moved: boolean;
}

export type OrderAction = { type: 'send' };
