import { LabFormNotBuiltError } from '../../shared/form';
import type { ChangeAFactDraft, ChangeAFactScreen } from './types';

/** See `LabForm.tutorSummary`. Keep it under 3,200 characters as JSON: the prompt cuts it there. */
export function summarizeChangeAFactForTutor(params: {
  screen: ChangeAFactScreen;
  draft: ChangeAFactDraft;
  completed: boolean;
}): Record<string, unknown> {
  void params;
  throw new LabFormNotBuiltError('change_a_fact', 'summarizeChangeAFactForTutor');
}
