import { LabFormNotBuiltError } from '../../shared/form';
import type { OrderDraft, OrderScreen } from './types';

/** See `LabForm.tutorSummary`. Keep it under 3,200 characters as JSON: the prompt cuts it there. */
export function summarizeOrderForTutor(params: {
  screen: OrderScreen;
  draft: OrderDraft;
  completed: boolean;
}): Record<string, unknown> {
  void params;
  throw new LabFormNotBuiltError('order', 'summarizeOrderForTutor');
}
