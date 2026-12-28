import { z } from 'zod';
import { MAX_LAB_COMBINATIONS } from '../../shared/limits';
import { listPieceOrders, PIECE_POSITION } from '../../shared/orders';
import {
  addDuplicateIdIssues,
  addMessageJsonIssue,
  LabCodeSchema,
  LabIdSchema,
  LabLineSchema,
  LabMessageSchema,
  LabSentenceSchema,
} from '../../shared/text-schema';

/**
 * Request Lab, build the next message (#161): the Learner picks pieces, puts them in order and
 * sends them. The order counts, so the table has a row for every ordered choice of pieces.
 */

const BuildPieceSchema = z
  .object({
    id: LabIdSchema,
    /** Text of the option card: "Result for `call_101`, marked as an error". */
    label: LabLineSchema,
    /** One content block as JSON, as it stands in the message. */
    code: LabCodeSchema,
  })
  .strict();

const BuildOutcomeSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('error'),
      /**
       * The API's error. `{position:result_100}` is replaced by the place of that piece in the
       * message, counted from 0, because the API names it: "messages.2.content.1".
       */
      code: LabCodeSchema,
      /** One plain sentence that says why. */
      why: LabSentenceSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal('reply'),
      code: LabCodeSchema,
      /** What is missing. */
      why: LabSentenceSchema,
    })
    .strict(),
  z
    .object({
      /** Claude's reply starts the next round. It also joins the list. */
      type: z.literal('next_round'),
      code: LabCodeSchema,
      name_in_list: LabLineSchema,
      why: LabSentenceSchema.optional(),
    })
    .strict(),
  z
    .object({
      /** Claude's last reply, with the closing sentence. */
      type: z.literal('done'),
      code: LabCodeSchema,
      why: LabSentenceSchema,
    })
    .strict(),
]);

const BuildRowSchema = z
  .object({
    /** Every order of pieces this row is for: `[[call_101], [text, call_101]]`. */
    pieces: z.array(z.array(LabIdSchema).min(1)).min(1),
    outcome: BuildOutcomeSchema,
  })
  .strict();

const BuildRoundSchema = z
  .object({
    id: LabIdSchema,
    /** "What goes into the next message?" */
    pieces_label: LabLineSchema,
    /** Name above the message the Learner builds. */
    next_message_name: LabLineSchema,
    pieces: z.array(BuildPieceSchema).min(2).max(4),
    results: z.array(BuildRowSchema).min(2),
  })
  .strict();

export const BuildLabSchema = z
  .object({
    form: z.literal('build'),
    goal: LabSentenceSchema,
    /** The list before the next message. */
    messages: z.array(LabMessageSchema).min(1).max(4),
    rounds: z.array(BuildRoundSchema).min(1).max(3),
  })
  .strict()
  .superRefine((lab, ctx) => {
    addDuplicateIdIssues(lab.rounds.map((r) => r.id), 'round id', ['rounds'], ctx);
    lab.messages.forEach((m, i) => addMessageJsonIssue(m.code, null, ['messages', i, 'code'], ctx));

    lab.rounds.forEach((round, r) => {
      const at = ['rounds', r];
      const ids = round.pieces.map((p) => p.id);
      addDuplicateIdIssues(ids, 'piece id', [...at, 'pieces'], ctx);
      round.pieces.forEach((piece, i) => {
        try {
          JSON.parse(piece.code);
        } catch {
          ctx.addIssue({
            code: 'custom',
            path: [...at, 'pieces', i, 'code'],
            message: 'Must be valid JSON',
          });
        }
      });

      const orders = listPieceOrders(ids);
      if (orders.length > MAX_LAB_COMBINATIONS) {
        ctx.addIssue({ code: 'custom', path: [...at, 'pieces'], message: 'Too many combinations' });
      }
      const open = new Set(orders.map((order) => order.join('+')));
      round.results.forEach((row, i) => {
        const rowAt = [...at, 'results', i];
        for (const order of row.pieces) {
          const key = order.join('+');
          if (!open.delete(key)) {
            ctx.addIssue({
              code: 'custom',
              path: [...rowAt, 'pieces'],
              message: `"${key}" has two rows or an unknown piece`,
            });
          }
        }
        if (row.outcome.type !== 'error') {
          addMessageJsonIssue(row.outcome.code, 'assistant', [...rowAt, 'outcome', 'code'], ctx);
        } else {
          for (const [, id] of row.outcome.code.matchAll(PIECE_POSITION)) {
            if (row.pieces.some((order) => !order.includes(id))) {
              ctx.addIssue({
                code: 'custom',
                path: [...rowAt, 'outcome', 'code'],
                message: `"${id}" is not in every message of this row`,
              });
            }
          }
        }
      });
      for (const key of open) {
        ctx.addIssue({ code: 'custom', path: [...at, 'results'], message: `No row for "${key}"` });
      }

      const isLast = r === lab.rounds.length - 1;
      const wanted = isLast ? 'done' : 'next_round';
      const unwanted = isLast ? 'next_round' : 'done';
      if (!round.results.some((row) => row.outcome.type === wanted)) {
        ctx.addIssue({ code: 'custom', path: [...at, 'results'], message: `Needs a "${wanted}" row` });
      }
      if (round.results.some((row) => row.outcome.type === unwanted)) {
        ctx.addIssue({
          code: 'custom',
          path: [...at, 'results'],
          message: `"${unwanted}" does not belong in this round`,
        });
      }
    });
  });

export type BuildLab = z.infer<typeof BuildLabSchema>;
export type BuildRound = BuildLab['rounds'][number];
export type BuildOutcome = BuildRound['results'][number]['outcome'];
