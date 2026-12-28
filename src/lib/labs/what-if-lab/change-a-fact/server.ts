import { z } from 'zod';
import { LabFormNotBuiltError, type LabForm } from '../../shared/form';
import { LabIdSchema } from '../../shared/text-schema';
import { cleanChangeAFactDraft } from './evaluate';
import type { ChangeAFactLab } from './schema';
import { summarizeChangeAFactForTutor } from './tutor-summary';
import type { ChangeAFactAction, ChangeAFactDraft, ChangeAFactScreen } from './types';

const ChangeAFactActionSchema: z.ZodType<ChangeAFactAction> = z.discriminatedUnion('type', [
  z.object({ type: z.literal('click_sentence'), sentenceId: LabIdSchema }).strict(),
  z
    .object({ type: z.literal('switch_fact'), factId: LabIdSchema, to: z.enum(['start', 'other']) })
    .strict(),
  z.object({ type: z.literal('pick_answer'), answerId: LabIdSchema }).strict(),
  z.object({ type: z.literal('next') }).strict(),
]);

export const changeAFactForm: LabForm<ChangeAFactLab, ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction> = {
  form: 'change_a_fact',
  actionSchema: ChangeAFactActionSchema,
  open(lab) {
    void lab;
    throw new LabFormNotBuiltError('change_a_fact', 'open');
  },
  cleanDraft: cleanChangeAFactDraft,
  act(params) {
    void params;
    throw new LabFormNotBuiltError('change_a_fact', 'act');
  },
  tutorSummary: summarizeChangeAFactForTutor,
  dryRun(lab, play) {
    void lab;
    void play;
    throw new LabFormNotBuiltError('change_a_fact', 'dryRun');
  },
};
