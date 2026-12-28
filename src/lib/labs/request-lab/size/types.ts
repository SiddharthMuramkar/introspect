import type { LabControl, LabSettings } from '../../shared/settings';
import type { SizeLab } from './schema';

/** Everything on screen in the form with controls and a size line (#169). */
export interface SizeScreen {
  goal: string;
  controls: LabControl[];
  limitTokens: number;
  /** All parts with their conditions: the request and its size change as soon as a control does. */
  parts: SizeLab['parts'];
  /** Settings used for `reply`, or null before the first Send (optional for persisted surfaces). */
  sentSettings?: LabSettings | null;
  /** Null before the first Send. Shown only while `draft.changed` is false. */
  reply: {
    code: string;
    why: string;
    /** Parts the program added during this Send. They count in the size. */
    addedParts: Array<{ id: string; name: string; code: string; tokens: number }>;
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
  parts: Array<{ id: string; name: string; code: string; tokens: number }>;
  totalTokens: number;
}
