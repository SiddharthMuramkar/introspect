import { LabFormNotBuiltError } from '../../shared/form';
import type { SizeDraft, SizeScreen } from './types';

/** See `LabForm.tutorSummary`. Keep it under 3,200 characters as JSON: the prompt cuts it there. */
export function summarizeSizeForTutor(params: {
  screen: SizeScreen;
  draft: SizeDraft;
  completed: boolean;
}): Record<string, unknown> {
  void params;
  throw new LabFormNotBuiltError('size', 'summarizeSizeForTutor');
}
