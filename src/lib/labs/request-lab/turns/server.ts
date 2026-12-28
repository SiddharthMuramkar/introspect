import { z } from 'zod';
import { LabFormNotBuiltError, type LabForm } from '../../shared/form';
import { cleanTurnsDraft } from './evaluate';
import type { TurnsLab } from './schema';
import { summarizeTurnsForTutor } from './tutor-summary';
import type { TurnsAction, TurnsDraft, TurnsScreen } from './types';

const TurnsActionSchema: z.ZodType<TurnsAction> = z.object({ type: z.literal('send') }).strict();

export const turnsForm: LabForm<TurnsLab, TurnsScreen, TurnsDraft, TurnsAction> = {
  form: 'turns',
  actionSchema: TurnsActionSchema,
  open(lab) {
    void lab;
    throw new LabFormNotBuiltError('turns', 'open');
  },
  cleanDraft: cleanTurnsDraft,
  act(params) {
    void params;
    throw new LabFormNotBuiltError('turns', 'act');
  },
  tutorSummary: summarizeTurnsForTutor,
  dryRun(lab, play) {
    void lab;
    void play;
    throw new LabFormNotBuiltError('turns', 'dryRun');
  },
};
