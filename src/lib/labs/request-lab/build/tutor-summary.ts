import { LabFormNotBuiltError } from '../../shared/form';
import type { BuildDraft, BuildScreen } from './types';

/** See `LabForm.tutorSummary`. Keep it under 3,200 characters as JSON: the prompt cuts it there. */
export function summarizeBuildForTutor(params: {
  screen: BuildScreen;
  draft: BuildDraft;
  completed: boolean;
}): Record<string, unknown> {
  void params;
  throw new LabFormNotBuiltError('build', 'summarizeBuildForTutor');
}
