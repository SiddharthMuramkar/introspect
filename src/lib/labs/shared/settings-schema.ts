import { z } from 'zod';
import { MAX_LAB_COMBINATIONS, MAX_LAB_CONTROLS, MAX_NUMBER_FIELD_CHARS } from './limits';
import {
  conditionHolds,
  countCombinations,
  listCombinations,
  variableDomains,
  type LabCondition,
  type LabControl,
  type LabValues,
} from './settings';
import { addDuplicateIdIssues, LabIdSchema, LabLineSchema } from './text-schema';

const ControlBaseFields = {
  id: LabIdSchema,
  /** Shown above the control. Only a control that is `joined` to the one above may leave it out. */
  label: LabLineSchema.optional(),
  joined: z.boolean().optional(),
};

export const OptionsControlSchema = z
  .object({
    ...ControlBaseFields,
    type: z.literal('options'),
    options: z
      .array(z.object({ id: LabIdSchema, label: LabLineSchema }).strict())
      .min(2)
      .max(5),
    start: LabIdSchema,
    one_row: z.boolean().optional(),
    stacked: z.boolean().optional(),
  })
  .strict();

export const TicksControlSchema = z
  .object({
    ...ControlBaseFields,
    type: z.literal('ticks'),
    ticks: z
      .array(z.object({ id: LabIdSchema, label: LabLineSchema, start: z.boolean() }).strict())
      .min(1)
      .max(6),
  })
  .strict();

export const NumberControlSchema = z
  .object({
    ...ControlBaseFields,
    type: z.literal('number'),
    min: z.number().int().min(0),
    max: z.number().int().min(1).max(10 ** (MAX_NUMBER_FIELD_CHARS - 2)),
    start: z.number().int().min(0),
    error: LabLineSchema,
    ranges: z
      .array(
        z
          .object({ id: LabIdSchema, from: z.number().int().min(0), to: z.number().int().min(0) })
          .strict()
      )
      .min(1)
      .max(MAX_LAB_COMBINATIONS),
  })
  .strict();

export const LabControlSchema = z.discriminatedUnion('type', [
  OptionsControlSchema,
  TicksControlSchema,
  NumberControlSchema,
]);

const ConditionValueSchema = z.union([LabIdSchema, z.boolean()]);
const ConditionBlockSchema = z
  .record(LabIdSchema, z.union([ConditionValueSchema, z.array(ConditionValueSchema).min(1)]))
  .refine((block) => Object.keys(block).length > 0, { message: 'A condition needs a setting' });

/**
 * Which settings a row is for. `{rule: done, cut_off: [final, run]}` means both. A tick box takes
 * true or false. A list of blocks means "one of these".
 */
export const LabConditionSchema = z.union([
  ConditionBlockSchema,
  z.array(ConditionBlockSchema).min(1),
]);

/** Checks the controls themselves and their number of combinations. */
export function checkControls(
  controls: readonly LabControl[],
  path: Array<string | number>,
  ctx: z.RefinementCtx
): void {
  if (controls.length > MAX_LAB_CONTROLS) {
    ctx.addIssue({ code: 'custom', path, message: `At most ${MAX_LAB_CONTROLS} controls` });
  }
  addDuplicateIdIssues(
    controls.flatMap((c) => (c.type === 'ticks' ? [c.id, ...c.ticks.map((t) => t.id)] : [c.id])),
    'control or tick box id',
    path,
    ctx
  );
  if (controls.filter((c) => c.type === 'number').length > 1) {
    ctx.addIssue({ code: 'custom', path, message: 'At most one number field' });
  }

  controls.forEach((control, index) => {
    const at = [...path, index];
    if (control.joined && index === 0) {
      ctx.addIssue({ code: 'custom', path: [...at, 'joined'], message: 'Nothing above to join' });
    }
    if (!control.label && !control.joined) {
      ctx.addIssue({ code: 'custom', path: [...at, 'label'], message: 'The control needs a label' });
    }
    if (control.type === 'options') {
      addDuplicateIdIssues(control.options.map((o) => o.id), 'option id', [...at, 'options'], ctx);
      if (!control.options.some((o) => o.id === control.start)) {
        ctx.addIssue({ code: 'custom', path: [...at, 'start'], message: 'Unknown option' });
      }
    }
    if (control.type === 'number') {
      addDuplicateIdIssues(control.ranges.map((r) => r.id), 'range id', [...at, 'ranges'], ctx);
      if (control.start < control.min || control.start > control.max) {
        ctx.addIssue({ code: 'custom', path: [...at, 'start'], message: 'Outside min and max' });
      }
      let next = control.min;
      for (const range of control.ranges) {
        if (range.from !== next || range.to < range.from) {
          ctx.addIssue({
            code: 'custom',
            path: [...at, 'ranges'],
            message: `Range "${range.id}" must start at ${next}: no gap, no overlap, in order`,
          });
          return;
        }
        next = range.to + 1;
      }
      if (next !== control.max + 1) {
        ctx.addIssue({ code: 'custom', path: [...at, 'ranges'], message: `Must end at ${control.max}` });
      }
    }
  });

  const combinations = countCombinations(variableDomains(controls));
  if (combinations > MAX_LAB_COMBINATIONS) {
    ctx.addIssue({
      code: 'custom',
      path,
      message: `${combinations} combinations, at most ${MAX_LAB_COMBINATIONS}`,
    });
  }
}

/** Checks that a condition names only known settings and values. */
export function checkCondition(
  when: LabCondition | undefined,
  domains: ReadonlyArray<readonly [string, readonly string[]]>,
  path: Array<string | number>,
  ctx: z.RefinementCtx
): void {
  if (when === undefined) return;
  const known = new Map(domains.map(([id, values]) => [id, new Set(values)]));
  const blocks = (Array.isArray(when) ? when : [when]) as Array<Record<string, unknown>>;
  for (const block of blocks) {
    for (const [id, wanted] of Object.entries(block)) {
      const values = known.get(id);
      if (!values) {
        ctx.addIssue({ code: 'custom', path, message: `Unknown setting "${id}"` });
        continue;
      }
      for (const value of Array.isArray(wanted) ? wanted : [wanted]) {
        if (!values.has(String(value))) {
          ctx.addIssue({ code: 'custom', path, message: `"${id}" has no value "${String(value)}"` });
        }
      }
    }
  }
}

/**
 * Checks that every combination has exactly one row: none missing, none twice. A row that no
 * combination reaches is refused too.
 */
export function checkCompleteTable(params: {
  rows: ReadonlyArray<{ when?: LabCondition }>;
  domains: ReadonlyArray<readonly [string, readonly string[]]>;
  /** Combinations that can happen. Leave out for all of them. */
  combinations?: readonly LabValues[];
  path: Array<string | number>;
  ctx: z.RefinementCtx;
}): void {
  const { rows, domains, path, ctx } = params;
  rows.forEach((row, i) => checkCondition(row.when, domains, [...path, i, 'when'], ctx));
  if (!params.combinations && countCombinations(domains) > MAX_LAB_COMBINATIONS) return;

  const used = new Set<number>();
  for (const values of params.combinations ?? listCombinations(domains)) {
    const hits = rows.flatMap((row, i) => (conditionHolds(row.when, values) ? [i] : []));
    hits.forEach((i) => used.add(i));
    if (hits.length !== 1) {
      ctx.addIssue({
        code: 'custom',
        path,
        message: `${hits.length === 0 ? 'No row' : `${hits.length} rows`} for ${JSON.stringify(values)}`,
      });
    }
  }
  rows.forEach((_, i) => {
    if (!used.has(i)) {
      ctx.addIssue({ code: 'custom', path: [...path, i], message: 'No combination reaches this row' });
    }
  });
}
