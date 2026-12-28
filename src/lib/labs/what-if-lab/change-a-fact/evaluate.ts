import { findRow } from '../../shared/settings';
import type { ChangeAFactLab } from './schema';
import type { ChangeAFactDraft, ChangeAFactScreen, FactState } from './types';

/** Pure lookups for the "change_a_fact" form (#164). The browser uses this file too: no zod here. */

/** The best answer for these facts, and the sentence that says why. */
export function findBestAnswer(
  lab: ChangeAFactLab,
  facts: Record<string, FactState>
): ChangeAFactLab['results'][number] {
  return findRow(lab.results, facts);
}

/** See `LabForm.cleanDraft`. */
export function cleanChangeAFactDraft(
  _screen: ChangeAFactScreen,
  _raw: unknown
): ChangeAFactDraft {
  return {};
}
