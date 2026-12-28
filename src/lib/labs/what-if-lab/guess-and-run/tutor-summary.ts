import { LabFormNotBuiltError } from '../../shared/form';
import type { GuessAndRunDraft, GuessAndRunScreen } from './types';

/** See `LabForm.tutorSummary`. Keep it under 3,200 characters as JSON: the prompt cuts it there. */
export function summarizeGuessAndRunForTutor(params: {
  screen: GuessAndRunScreen;
  draft: GuessAndRunDraft;
  completed: boolean;
}): Record<string, unknown> {
  void params;
  throw new LabFormNotBuiltError('guess_and_run', 'summarizeGuessAndRunForTutor');
}
