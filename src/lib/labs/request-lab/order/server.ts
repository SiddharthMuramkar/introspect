import { z } from 'zod';
import { LabFormNotBuiltError, type LabForm } from '../../shared/form';
import { cleanOrderDraft } from './evaluate';
import type { OrderLab } from './schema';
import { summarizeOrderForTutor } from './tutor-summary';
import type { OrderAction, OrderDraft, OrderScreen } from './types';

const OrderActionSchema: z.ZodType<OrderAction> = z.object({ type: z.literal('send') }).strict();

export const orderForm: LabForm<OrderLab, OrderScreen, OrderDraft, OrderAction> = {
  form: 'order',
  actionSchema: OrderActionSchema,
  open(lab) {
    void lab;
    throw new LabFormNotBuiltError('order', 'open');
  },
  cleanDraft: cleanOrderDraft,
  act(params) {
    void params;
    throw new LabFormNotBuiltError('order', 'act');
  },
  tutorSummary: summarizeOrderForTutor,
  dryRun(lab, play) {
    void lab;
    void play;
    throw new LabFormNotBuiltError('order', 'dryRun');
  },
};
