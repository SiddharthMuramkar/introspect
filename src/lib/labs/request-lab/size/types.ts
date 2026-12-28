import type { LabControl, LabSettings } from '../../shared/settings';
import type { SizeLab } from './schema';

export interface SizeReplyHeader {
  line: number;
  name: string;
}

/** Everything on screen in the form with controls and an optional size line (#169). */
export interface SizeScreen {
  goal: string;
  controls: LabControl[];
  /** Present when the form shows a size line; omitted for control-only Request Labs. */
  limitTokens?: number;
  /** All parts with their conditions: the request and its size change as soon as a control does. */
  parts: SizeLab['parts'];
  /** Settings used for `reply`, or null before the first Send (optional for persisted surfaces). */
  sentSettings?: LabSettings | null;
  /** Null before the first Send. Shown only while `draft.changed` is false. */
  reply: {
    code: string;
    why: string;
    /** True when the API refuses the request instead of returning an assistant reply. */
    error?: true;
    /** Optional plain-name headers shown inside Claude's reply above 1-indexed lines. */
    headers?: SizeReplyHeader[];
    /** Parts the program added during this Send. They count in the size when `limitTokens` is set. */
    addedParts: Array<{ id: string; name: string; code: string; tokens?: number }>;
  } | null;
}

export interface SizeDraft {
  settings: LabSettings;
  /** A control changed since the last Send, so the old reply is gone until the next one. */
  changed: boolean;
}

export type SizeAction = { type: 'send' };

/** The request as it stands with these settings. */
export interface SizeRequest {
  parts: Array<{ id: string; name: string; code: string; tokens?: number }>;
  totalTokens: number;
}
