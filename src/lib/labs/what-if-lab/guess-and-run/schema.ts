import { z } from 'zod';
import {
  checkCompleteTable,
  checkControls,
  LabConditionSchema,
  LabControlSchema,
} from '../../shared/settings-schema';
import {
  countCombinations,
  findRow,
  listCombinations,
  placeholderIds,
  variableDomains,
  type LabValues,
} from '../../shared/settings';
import { MAX_LAB_COMBINATIONS } from '../../shared/limits';
import {
  addDuplicateIdIssues,
  LabIdSchema,
  LabLineSchema,
  LabSentenceSchema,
} from '../../shared/text-schema';

/**
 * What-if Lab, guess and run (#162, #163): one goal, up to four controls, a guess, and the result
 * under them.
 *
 * The table has two levels. Every row on screen has its own small table, so a row that depends on
 * two of four controls needs only their combinations. `results` holds the line and the sentence of
 * the box. Its conditions may name a row too: `{first_failure: true}` means that row is right.
 * The goal is reached when every row is right.
 */

const RowOutcomeSchema = z
  .object({
    when: LabConditionSchema.optional(),
    /** Check mark or cross. */
    right: z.boolean(),
    /** What happened in this row. `{limit}` is the Learner's number, `{8 - limit}` the rest of 8. */
    text: LabSentenceSchema,
  })
  .strict();

const LabRowSchema = z
  .object({
    id: LabIdSchema,
    title: LabLineSchema,
    /** Second line of the title, there from the start: the example reply or the case. */
    detail: LabSentenceSchema.optional(),
    outcomes: z.array(RowOutcomeSchema).min(1),
  })
  .strict();

const RunResultSchema = z
  .object({
    when: LabConditionSchema.optional(),
    /** Starts the box: "It handled 1 of 4." With a guess, "You expected: All 4." comes before it. */
    line: LabSentenceSchema,
    /** One sentence that says what these settings did. */
    why: LabSentenceSchema,
    /** Added to the sentence when the settings call for it. */
    note: LabSentenceSchema.optional(),
  })
  .strict();

export const GuessAndRunLabSchema = z
  .object({
    form: z.literal('guess_and_run'),
    goal: LabSentenceSchema,
    controls: z.array(LabControlSchema).min(1),
    guess: z
      .object({
        /** "What do you think will happen?" */
        label: LabLineSchema,
        options: z
          .array(z.object({ id: LabIdSchema, label: LabLineSchema }).strict())
          .min(2)
          .max(3),
      })
      .strict(),
    rows: z.array(LabRowSchema).min(1).max(7),
    results: z.array(RunResultSchema).min(2),
  })
  .strict()
  .superRefine((lab, ctx) => {
    checkControls(lab.controls, ['controls'], ctx);
    addDuplicateIdIssues(lab.guess.options.map((o) => o.id), 'guess id', ['guess'], ctx);
    const domains = variableDomains(lab.controls);
    addDuplicateIdIssues(
      [...domains.map(([id]) => id), ...lab.rows.map((r) => r.id)],
      'control or row id',
      ['rows'],
      ctx
    );

    const numberIds = new Set(lab.controls.filter((c) => c.type === 'number').map((c) => c.id));
    const checkText = (text: string | undefined, path: Array<string | number>) => {
      for (const id of placeholderIds(text ?? '')) {
        if (!numberIds.has(id)) {
          ctx.addIssue({ code: 'custom', path, message: `"{${id}}" is not a number field` });
        }
      }
    };
    lab.rows.forEach((row, i) =>
      row.outcomes.forEach((o, j) => checkText(o.text, ['rows', i, 'outcomes', j, 'text']))
    );
    lab.results.forEach((result, i) => {
      checkText(result.line, ['results', i, 'line']);
      checkText(result.why, ['results', i, 'why']);
      checkText(result.note, ['results', i, 'note']);
    });

    if (countCombinations(domains) > MAX_LAB_COMBINATIONS) return;
    lab.rows.forEach((row, i) =>
      checkCompleteTable({ rows: row.outcomes, domains, path: ['rows', i, 'outcomes'], ctx })
    );

    let combinations: LabValues[];
    try {
      combinations = listCombinations(domains).map((values) => ({
        ...values,
        ...Object.fromEntries(
          lab.rows.map((row) => [row.id, String(findRow(row.outcomes, values).right)])
        ),
      }));
    } catch {
      return; // A missing outcome is already reported.
    }
    checkCompleteTable({
      rows: lab.results,
      domains: [
        ...domains,
        ...lab.rows.map((row): [string, string[]] => [row.id, ['true', 'false']]),
      ],
      combinations,
      path: ['results'],
      ctx,
    });
    if (!combinations.some((values) => lab.rows.every((row) => values[row.id] === 'true'))) {
      ctx.addIssue({ code: 'custom', path: ['rows'], message: 'No setting reaches the goal' });
    }
  });

export type GuessAndRunLab = z.infer<typeof GuessAndRunLabSchema>;
export type GuessAndRunRow = GuessAndRunLab['rows'][number];
export type GuessAndRunResult = GuessAndRunLab['results'][number];
