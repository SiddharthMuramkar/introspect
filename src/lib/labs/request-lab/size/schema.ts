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
 * One part of the request: a name, one line of JSON and an optional size. The line is put together
 * from pieces, so a tick box can add its fields to a lookup and its tokens to the size.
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
            tokens: TokensSchema.optional(),
            when: LabConditionSchema.optional(),
          })
          .strict()
      )
      .min(1)
      .max(12),
  })
  .strict();

const SizeAddedPartSchema = z
  .object({
    id: LabIdSchema,
    name: LabLineSchema,
    code: LabOneLineCodeSchema,
    tokens: TokensSchema.optional(),
  })
  .strict();

const SizeReplyHeaderSchema = z
  .object({
    line: z.number().int().min(1),
    name: LabLineSchema,
  })
  .strict();

const SizeRowSchema = z
  .object({
    id: LabIdSchema,
    when: LabConditionSchema.optional(),
    /** Claude's reply as JSON, or an API error message when `error: true`. */
    code: LabCodeSchema,
    /** One sentence that says why. */
    why: LabSentenceSchema,
    /** Marks an API refusal row (renders as "The API refuses" and skips assistant JSON checks). */
    error: z.literal(true).optional(),
    /** Optional plain-name headers shown inside Claude's reply above 1-indexed lines. */
    reply_headers: z.array(SizeReplyHeaderSchema).min(1).max(3).optional(),
    /** Parts the program adds during this Send, such as Claude's request for a guide and the guide. */
    adds_parts: z.array(SizeAddedPartSchema).min(1).max(3).optional(),
  })
  .strict();

export const SizeLabSchema = z
  .object({
    form: z.literal('size'),
    goal: LabSentenceSchema,
    controls: z.array(LabControlSchema).min(1),
    /** What the thin bar is full at: 200000. Omitted when the lab shows no size line. */
    limit_tokens: z.number().int().min(1_000).max(2_000_000).optional(),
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

    const hasLimit = lab.limit_tokens !== undefined;
    lab.parts.forEach((part, i) => {
      part.pieces.forEach((piece, j) => {
        if (hasLimit && piece.tokens === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['parts', i, 'pieces', j, 'tokens'],
            message: 'Required when limit_tokens is set',
          });
        } else if (!hasLimit && piece.tokens !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['parts', i, 'pieces', j, 'tokens'],
            message: 'Not allowed without limit_tokens',
          });
        }
      });
    });

    lab.results.forEach((row, i) => {
      if (row.error !== true) {
        addMessageJsonIssue(row.code, 'assistant', ['results', i, 'code'], ctx);
      }
      (row.adds_parts ?? []).forEach((addedPart, j) => {
        if (hasLimit && addedPart.tokens === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['results', i, 'adds_parts', j, 'tokens'],
            message: 'Required when limit_tokens is set',
          });
        } else if (!hasLimit && addedPart.tokens !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['results', i, 'adds_parts', j, 'tokens'],
            message: 'Not allowed without limit_tokens',
          });
        }
      });
      if (row.reply_headers !== undefined) {
        if (row.error === true) {
          ctx.addIssue({
            code: 'custom',
            path: ['results', i, 'reply_headers'],
            message: 'Not allowed on an error row',
          });
        }
        const lineCount = row.code.split('\n').length;
        let prevLine = 0;
        row.reply_headers.forEach((header, j) => {
          if (header.line > lineCount) {
            ctx.addIssue({
              code: 'custom',
              path: ['results', i, 'reply_headers', j, 'line'],
              message: `Line ${header.line} is past the end of the reply (${lineCount} lines)`,
            });
          }
          if (header.line <= prevLine) {
            ctx.addIssue({
              code: 'custom',
              path: ['results', i, 'reply_headers', j, 'line'],
              message: 'Header lines must be strictly increasing',
            });
          }
          prevLine = header.line;
        });
      }
    });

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
        total += pieces.reduce((sum, piece) => sum + (piece.tokens ?? 0), 0);
        if (line.length === 0 || line.length > MAX_ONE_LINE_CHARS || line.includes('\n')) {
          ctx.addIssue({
            code: 'custom',
            path: ['parts', lab.parts.indexOf(part)],
            message: `Needs one line of at most ${MAX_ONE_LINE_CHARS} characters for ${JSON.stringify(values)}`,
          });
        }
      }
      let row: SizeRow | undefined;
      try {
        row = findRow(lab.results, values);
      } catch {
        // checkCompleteTable has already reported the missing row.
      }
      const extra = row?.adds_parts ?? [];
      added = extra.length;
      total += extra.reduce((sum, part) => sum + (part.tokens ?? 0), 0);
      if ((shown.length + added) * 2 > MAX_CODE_BOX_LINES) {
        ctx.addIssue({
          code: 'custom',
          path: ['parts'],
          message: `More than ${MAX_CODE_BOX_LINES / 2} parts for ${JSON.stringify(values)}`,
        });
      }
      if (lab.limit_tokens !== undefined && row?.error !== true && total > lab.limit_tokens) {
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
