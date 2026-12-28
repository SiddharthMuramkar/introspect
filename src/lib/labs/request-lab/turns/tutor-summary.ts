import { LabFormNotBuiltError } from '../../shared/form';
import type { TurnsDraft, TurnsScreen } from './types';

/** See `LabForm.tutorSummary`. Keep it under 3,200 characters as JSON: the prompt cuts it there. */
export function summarizeTurnsForTutor(params: {
  screen: TurnsScreen;
  draft: TurnsDraft;
  completed: boolean;
}): Record<string, unknown> {
  void params;
  throw new LabFormNotBuiltError('turns', 'summarizeTurnsForTutor');
}
