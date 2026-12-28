import { z } from 'zod';
import { MAX_LAB_COMBINATIONS } from '../../shared/limits';
import { listOrders, placeParts, readFromCache } from '../../shared/orders';
import {
  addDuplicateIdIssues,
  addMessageJsonIssue,
  LabCodeSchema,
  LabIdSchema,
  LabLineSchema,
  LabOneLineCodeSchema,
  LabSentenceSchema,
} from '../../shared/text-schema';

/**
 * Request Lab, order the parts (#170): two requests go out one after the other, and the order of the
 * parts decides what the second one reads from the cache.
 */

const OrderPartSchema = z
  .object({
    id: LabIdSchema,
    name: LabLineSchema,
    /** One line of its text in the first request. */
    code: LabOneLineCodeSchema,
    /** Its text in the second request. Left out when nothing changes. */
    second_code: LabOneLineCodeSchema.optional(),
    /** Keeps its place: no "Up" and "Down". */
    fixed: z.boolean().optional(),
  })
  .strict();

const OrderRequestSchema = z
  .object({
    /** Small line below the button: "First guest, 14:02". */
    sent_line: LabLineSchema,
    /** Claude's reply as JSON. */
    code: LabCodeSchema,
  })
  .strict();

const OrderRowSchema = z
  .object({
    /** Every order of the parts that can move, top to bottom, that this row is for. */
    orders: z.array(z.array(LabIdSchema).min(2)).min(1),
    /** Parts the second request reads from the cache. All others are read again. */
    from_cache: z.array(LabIdSchema),
    /** What changed, and what that meant for the parts after it. */
    why: LabSentenceSchema,
    /** Closing sentences for the best order. */
    closing: LabSentenceSchema.optional(),
  })
  .strict();

export const OrderLabSchema = z
  .object({
    form: z.literal('order'),
    goal: LabSentenceSchema,
    /** "Prompt caching is switched on. ..." */
    intro: LabSentenceSchema,
    /** In the order they have when the Step opens. */
    parts: z.array(OrderPartSchema).min(3).max(7),
    first_request: OrderRequestSchema.extend({
      /** "Claude read all five parts. ..." */
      why: LabSentenceSchema,
    }),
    second_request: OrderRequestSchema,
    results: z.array(OrderRowSchema).min(2),
  })
  .strict()
  .superRefine((lab, ctx) => {
    addDuplicateIdIssues(lab.parts.map((p) => p.id), 'part id', ['parts'], ctx);
    addMessageJsonIssue(lab.first_request.code, 'assistant', ['first_request', 'code'], ctx);
    addMessageJsonIssue(lab.second_request.code, 'assistant', ['second_request', 'code'], ctx);
    const movable = lab.parts.filter((p) => !p.fixed).map((p) => p.id);
    if (movable.length < 2 || movable.length > 4) {
      ctx.addIssue({ code: 'custom', path: ['parts'], message: 'Two to four parts can move' });
      return;
    }
    if (!lab.parts.some((p) => p.second_code)) {
      ctx.addIssue({ code: 'custom', path: ['parts'], message: 'One part must change' });
    }
    if (listOrders(movable).length > MAX_LAB_COMBINATIONS) {
      ctx.addIssue({ code: 'custom', path: ['parts'], message: 'Too many orders' });
    }

    const open = new Set(listOrders(movable).map((order) => order.join('+')));
    lab.results.forEach((row, i) => {
      for (const order of row.orders) {
        const key = order.join('+');
        if (!open.delete(key)) {
          ctx.addIssue({
            code: 'custom',
            path: ['results', i, 'orders'],
            message: `"${key}" has two rows or an unknown part`,
          });
          continue;
        }
        const reused = readFromCache(placeParts(lab.parts, order));
        if ([...reused].sort().join('+') !== [...row.from_cache].sort().join('+')) {
          ctx.addIssue({
            code: 'custom',
            path: ['results', i, 'from_cache'],
            message: `Order "${key}" reuses [${reused.join(', ')}]: everything before the first change`,
          });
        }
      }
    });
    for (const key of open) {
      ctx.addIssue({ code: 'custom', path: ['results'], message: `No row for "${key}"` });
    }
    if (!lab.results.some((row) => row.closing)) {
      ctx.addIssue({ code: 'custom', path: ['results'], message: 'One row needs "closing"' });
    }
  });

export type OrderLab = z.infer<typeof OrderLabSchema>;
export type OrderPart = OrderLab['parts'][number];
export type OrderRow = OrderLab['results'][number];
