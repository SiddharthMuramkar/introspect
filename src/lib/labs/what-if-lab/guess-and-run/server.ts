import { z } from 'zod';
import { LabFormNotBuiltError, type LabForm } from '../../shared/form';
import { cleanGuessAndRunDraft } from './evaluate';
import type { GuessAndRunLab } from './schema';
import { summarizeGuessAndRunForTutor } from './tutor-summary';
import type { GuessAndRunAction, GuessAndRunDraft, GuessAndRunScreen } from './types';

const GuessAndRunActionSchema: z.ZodType<GuessAndRunAction> = z.object({ type: z.literal('run') }).strict();

export const guessAndRunForm: LabForm<GuessAndRunLab, GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction> = {
  form: 'guess_and_run',
  actionSchema: GuessAndRunActionSchema,
  open(lab) {
    void lab;
    throw new LabFormNotBuiltError('guess_and_run', 'open');
  },
  cleanDraft: cleanGuessAndRunDraft,
  act(params) {
    void params;
    throw new LabFormNotBuiltError('guess_and_run', 'act');
  },
  tutorSummary: summarizeGuessAndRunForTutor,
  dryRun(lab, play) {
    void lab;
    void play;
    throw new LabFormNotBuiltError('guess_and_run', 'dryRun');
  },
};
