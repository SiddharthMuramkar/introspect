import { z } from 'zod';
import { MAX_LAB_COMBINATIONS } from '../../shared/limits';
import {
  addDuplicateIdIssues,
  addMessageJsonIssue,
  LabCodeSchema,
  LabIdSchema,
  LabLineSchema,
  LabMessageSchema,
  LabSentenceSchema,
} from '../../shared/text-schema';

/** Request Lab, turn by turn (#160): the Learner is the program between Claude and its tools. */

const TurnsResultSchema = z
  .object({
    id: LabIdSchema,
    /** Text of the option card, such as "10:30 is free". */
    label: LabLineSchema,
    /** What choosing the card adds to the list, after Claude's request. */
    message: LabMessageSchema,
    /** Reply that the next Send brings. */
    next_reply: LabIdSchema,
  })
  .strict();

const TurnsReplySchema = z
  .object({
    id: LabIdSchema,
    code: LabCodeSchema,
    /** Plain line below the reply: "Claude can't look into the calendar. It asks you to." */
    note: LabSentenceSchema.optional(),
    /** Name above the reply once it is part of the list: "Claude's request". */
    name_in_list: LabLineSchema.optional(),
    /** What the tool can return. Left out when the path ends here. */
    results: z.array(TurnsResultSchema).min(1).max(3).optional(),
  })
  .strict();

export const TurnsLabSchema = z
  .object({
    form: z.literal('turns'),
    goal: LabSentenceSchema,
    /** "Your program offers two tools: ..." */
    intro: LabSentenceSchema,
    /** The list that the first Send sends. */
    messages: z.array(LabMessageSchema).min(1).max(4),
    first_reply: LabIdSchema,
    /** "What does the tool return?" */
    choices_label: LabLineSchema,
    /** Added to the line below the button from the second Send on. */
    resend_note: LabSentenceSchema,
    /** Takes the place of the plain line when every path has been taken. */
    all_paths_note: LabSentenceSchema,
    replies: z.array(TurnsReplySchema).min(2).max(12),
  })
  .strict()
  .superRefine((lab, ctx) => {
    addDuplicateIdIssues(lab.replies.map((r) => r.id), 'reply id', ['replies'], ctx);
    lab.messages.forEach((m, i) => addMessageJsonIssue(m.code, null, ['messages', i, 'code'], ctx));

    const byId = new Map(lab.replies.map((r) => [r.id, r]));
    const reached = new Set<string>();
    let ends = 0;
    const visit = (id: string, path: Array<string | number>): void => {
      const reply = byId.get(id);
      if (!reply) {
        ctx.addIssue({ code: 'custom', path, message: `Unknown reply "${id}"` });
        return;
      }
      if (reached.has(id)) {
        ctx.addIssue({ code: 'custom', path, message: `Reply "${id}" follows two results` });
        return;
      }
      reached.add(id);
      if (!reply.results) ends += 1;
      const at = ['replies', lab.replies.indexOf(reply)];
      reply.results?.forEach((r, i) => visit(r.next_reply, [...at, 'results', i, 'next_reply']));
    };
    visit(lab.first_reply, ['first_reply']);

    lab.replies.forEach((reply, index) => {
      const at = ['replies', index];
      addMessageJsonIssue(reply.code, 'assistant', [...at, 'code'], ctx);
      if (!reached.has(reply.id)) {
        ctx.addIssue({ code: 'custom', path: at, message: `Nothing leads to reply "${reply.id}"` });
      }
      if (reply.results) {
        if (!reply.note || !reply.name_in_list) {
          ctx.addIssue({
            code: 'custom',
            path: at,
            message: 'A reply that asks for a tool needs "note" and "name_in_list"',
          });
        }
        addDuplicateIdIssues(reply.results.map((r) => r.id), 'result id', [...at, 'results'], ctx);
        reply.results.forEach((r, i) =>
          addMessageJsonIssue(r.message.code, 'user', [...at, 'results', i, 'message', 'code'], ctx)
        );
      }
    });

    if (ends > MAX_LAB_COMBINATIONS) {
      ctx.addIssue({ code: 'custom', path: ['replies'], message: 'Too many paths' });
    }
    if (ends < 2) {
      ctx.addIssue({ code: 'custom', path: ['replies'], message: 'A choice must lead to two paths' });
    }
  });

export type TurnsLab = z.infer<typeof TurnsLabSchema>;
export type TurnsReply = TurnsLab['replies'][number];
