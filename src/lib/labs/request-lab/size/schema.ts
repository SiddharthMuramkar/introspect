import { z } from 'zod';
import { MAX_CODE_BOX_LINES, MAX_LAB_COMBINATIONS, MAX_ONE_LINE_CHARS } from '../../shared/limits';
import {
  checkCompleteTable,
  checkCondition,
  checkControls,
  LabConditionSchema,
  LabControlSchema,
} from '../../shared/settings-schema';
import {
  conditionHolds,
  countCombinations,
  findRow,
  listCombinations,
  variableDomains,
} from '../../shared/settings';
import {
  addDuplicateIdIssues,
  addMessageJsonIssue,
  LabCodeSchema,
  LabIdSchema,
  LabLineSchema,
  LabOneLineCodeSchema,
  LabSentenceSchema,
} from '../../shared/text-schema';

/** Request Lab with controls and a size line (#169): the Learner fills and trims a context window. */

const TokensSchema = z.number().int().min(0).max(2_000_000);

/**
 * One part of the request: a name, one line of JSON and a size. The line is put together from
 * pieces, so a tick box can add its fields to a lookup and its tokens to the size.
 */
const SizePartSchema = z
  .object({
    id: LabIdSchema,
    name: LabLineSchema,
    /** Settings that show this part. Left out: always shown. Order in the list = order on screen. */
    when: LabConditionSchema.optional(),
    pieces: z
      .array(
        z
          .object({
            text: z.string().min(1).max(MAX_ONE_LINE_CHARS),
            tokens: TokensSchema,
            when: LabConditionSchema.optional(),
          })
          .strict()
      )
      .min(1)
      .max(12),
  })
  .strict();

const SizeAddedPartSchema = z
  .object({ id: LabIdSchema, name: LabLineSchema, code: LabOneLineCodeSchema, tokens: TokensSchema })
  .strict();

const SizeRowSchema = z
  .object({
    id: LabIdSchema,
    when: LabConditionSchema.optional(),
    /** Claude's reply as JSON. */
    code: LabCodeSchema,
    /** One sentence that says why. */
    why: LabSentenceSchema,
    /** Parts the program adds during this Send, such as Claude's request for a guide and the guide. */
    adds_parts: z.array(SizeAddedPartSchema).min(1).max(3).optional(),
  })
  .strict();

export const SizeLabSchema = z
  .object({
    form: z.literal('size'),
    goal: LabSentenceSchema,
    controls: z.array(LabControlSchema).min(1),
    /** What the thin bar is full at: 200000. */
    limit_tokens: z.number().int().min(1_000).max(2_000_000),
    parts: z.array(SizePartSchema).min(1).max(20),
    results: z.array(SizeRowSchema).min(2),
  })
  .strict()
  .superRefine((lab, ctx) => {
    checkControls(lab.controls, ['controls'], ctx);
    if (lab.controls.some((c) => c.type === 'number')) {
      ctx.addIssue({ code: 'custom', path: ['controls'], message: 'Only tick boxes and options' });
    }
    addDuplicateIdIssues(
      [...lab.parts, ...lab.results.flatMap((r) => r.adds_parts ?? [])].map((p) => p.id),
      'part id',
      ['parts'],
      ctx
    );
    addDuplicateIdIssues(lab.results.map((r) => r.id), 'result id', ['results'], ctx);
    lab.results.forEach((row, i) =>
      addMessageJsonIssue(row.code, 'assistant', ['results', i, 'code'], ctx)
    );

    const domains = variableDomains(lab.controls);
    lab.parts.forEach((part, i) => {
      checkCondition(part.when, domains, ['parts', i, 'when'], ctx);
      part.pieces.forEach((piece, j) =>
        checkCondition(piece.when, domains, ['parts', i, 'pieces', j, 'when'], ctx)
      );
    });
    checkCompleteTable({ rows: lab.results, domains, path: ['results'], ctx });
    if (countCombinations(domains) > MAX_LAB_COMBINATIONS) return;

    for (const values of listCombinations(domains)) {
      const shown = lab.parts.filter((part) => conditionHolds(part.when, values));
      let added = 0;
      let total = 0;
      for (const part of shown) {
        const pieces = part.pieces.filter((piece) => conditionHolds(piece.when, values));
        const line = pieces.map((piece) => piece.text).join('');
        total += pieces.reduce((sum, piece) => sum + piece.tokens, 0);
        if (line.length === 0 || line.length > MAX_ONE_LINE_CHARS || line.includes('\n')) {
          ctx.addIssue({
            code: 'custom',
            path: ['parts', lab.parts.indexOf(part)],
            message: `Needs one line of at most ${MAX_ONE_LINE_CHARS} characters for ${JSON.stringify(values)}`,
          });
        }
      }
      try {
        const extra = findRow(lab.results, values).adds_parts ?? [];
        added = extra.length;
        total += extra.reduce((sum, part) => sum + part.tokens, 0);
      } catch {
        // checkCompleteTable has already reported the missing row.
      }
      if ((shown.length + added) * 2 > MAX_CODE_BOX_LINES) {
        ctx.addIssue({
          code: 'custom',
          path: ['parts'],
          message: `More than ${MAX_CODE_BOX_LINES / 2} parts for ${JSON.stringify(values)}`,
        });
      }
      if (total > lab.limit_tokens) {
        ctx.addIssue({
          code: 'custom',
          path: ['limit_tokens'],
          message: `${total} tokens do not fit for ${JSON.stringify(values)}`,
        });
      }
    }
  });

export type SizeLab = z.infer<typeof SizeLabSchema>;
export type SizePart = SizeLab['parts'][number];
export type SizeRow = SizeLab['results'][number];
