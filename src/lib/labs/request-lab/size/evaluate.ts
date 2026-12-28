import { LabFormNotBuiltError } from '../../shared/form';
import type { LabSettings } from '../../shared/settings';
import type { SizeLab, SizeRow } from './schema';
import type { SizeDraft, SizeRequest, SizeScreen } from './types';

/** Pure lookups for the "size" form (#169). The browser uses this file too: no zod here. */

/**
 * The parts and the size of the request with these settings. The view calls it on every change, so
 * the size line moves at once. `addedParts` are the ones of the current reply, if it still counts.
 */
export function buildSizeRequest(
  screen: SizeScreen,
  draft: SizeDraft
): SizeRequest {
  void screen;
  void draft;
  throw new LabFormNotBuiltError('size', 'buildSizeRequest');
}

/** The table row for these settings. */
export function findSizeResult(lab: SizeLab, settings: LabSettings): SizeRow {
  void lab;
  void settings;
  throw new LabFormNotBuiltError('size', 'findSizeResult');
}

/** See `LabForm.cleanDraft`. */
export function cleanSizeDraft(screen: SizeScreen, raw: unknown): SizeDraft {
  void screen;
  void raw;
  throw new LabFormNotBuiltError('size', 'cleanSizeDraft');
}
