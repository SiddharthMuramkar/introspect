import { z } from 'zod';
import { LabFormNotBuiltError, type LabForm } from '../../shared/form';
import { cleanBuildDraft } from './evaluate';
import type { BuildLab } from './schema';
import { summarizeBuildForTutor } from './tutor-summary';
import type { BuildAction, BuildDraft, BuildScreen } from './types';

const BuildActionSchema: z.ZodType<BuildAction> = z.object({ type: z.literal('send') }).strict();

export const buildForm: LabForm<BuildLab, BuildScreen, BuildDraft, BuildAction> = {
  form: 'build',
  actionSchema: BuildActionSchema,
  open(lab) {
    void lab;
    throw new LabFormNotBuiltError('build', 'open');
  },
  cleanDraft: cleanBuildDraft,
  act(params) {
    void params;
    throw new LabFormNotBuiltError('build', 'act');
  },
  tutorSummary: summarizeBuildForTutor,
  dryRun(lab, play) {
    void lab;
    void play;
    throw new LabFormNotBuiltError('build', 'dryRun');
  },
};
