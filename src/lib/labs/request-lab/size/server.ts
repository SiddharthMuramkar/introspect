import { z } from 'zod';
import { LabFormNotBuiltError, type LabForm } from '../../shared/form';
import { cleanSizeDraft } from './evaluate';
import type { SizeLab } from './schema';
import { summarizeSizeForTutor } from './tutor-summary';
import type { SizeAction, SizeDraft, SizeScreen } from './types';

const SizeActionSchema: z.ZodType<SizeAction> = z.object({ type: z.literal('send') }).strict();

export const sizeForm: LabForm<SizeLab, SizeScreen, SizeDraft, SizeAction> = {
  form: 'size',
  actionSchema: SizeActionSchema,
  open(lab) {
    void lab;
    throw new LabFormNotBuiltError('size', 'open');
  },
  cleanDraft: cleanSizeDraft,
  act(params) {
    void params;
    throw new LabFormNotBuiltError('size', 'act');
  },
  tutorSummary: summarizeSizeForTutor,
  dryRun(lab, play) {
    void lab;
    void play;
    throw new LabFormNotBuiltError('size', 'dryRun');
  },
};
