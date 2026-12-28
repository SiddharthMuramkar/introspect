import { LabFormNotBuiltError } from '../../shared/form';
import type { ChangeAFactLab } from './schema';
import type { ChangeAFactDraft, ChangeAFactScreen, FactState } from './types';

/** Pure lookups for the "change_a_fact" form (#164). The browser uses this file too: no zod here. */

/** The best answer for these facts, and the sentence that says why. */
export function findBestAnswer(
  lab: ChangeAFactLab,
  facts: Record<string, FactState>
): ChangeAFactLab['results'][number] {
  void lab;
  void facts;
  throw new LabFormNotBuiltError('change_a_fact', 'findBestAnswer');
}

/** See `LabForm.cleanDraft`. */
export function cleanChangeAFactDraft(screen: ChangeAFactScreen, raw: unknown): ChangeAFactDraft {
  void screen;
  void raw;
  throw new LabFormNotBuiltError('change_a_fact', 'cleanChangeAFactDraft');
}
