import { z } from 'zod';
import { MAX_LAB_FACTS } from '../../shared/limits';
import { findRow, listCombinations, type LabValues } from '../../shared/settings';
import { checkCompleteTable, LabConditionSchema } from '../../shared/settings-schema';
import {
  addDuplicateIdIssues,
  LabIdSchema,
  LabLineSchema,
  LabSentenceSchema,
} from '../../shared/text-schema';

/**
 * What-if Lab, change a fact (#164): one fact in a short case decides which answer is best.
 *
 * A sentence with `other` is a fact that can be switched. It has two states: "start" (its text when
 * the Step opens) and "other". Conditions use them: `{search: other, found: start}`.
 */

const CaseSentenceSchema = z
  .object({
    id: LabIdSchema,
    text: LabLineSchema,
    /** Reply to a click in the first task. */
    reply: LabSentenceSchema,
    /** This sentence decides. More than one may: finding one is enough. */
    decides: z.boolean().optional(),
    /** The same fact switched: "The search finished." */
    other: LabLineSchema.optional(),
  })
  .strict();

const AnswerSchema = z
  .object({
    id: LabIdSchema,
    text: LabLineSchema,
    /** Facts that make it right, for the list at the end: "The search finished and found no book." */
    fits: LabSentenceSchema.optional(),
  })
  .strict();

const BestAnswerRowSchema = z
  .object({
    when: LabConditionSchema.optional(),
    best: LabIdSchema,
    /** Why, for the free play after the last round. */
    why: LabSentenceSchema,
  })
  .strict();

const RoundSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('switch'),
      /** "Change one fact so that B becomes the best answer." */
      task: LabSentenceSchema,
      /** Answer that has to become the best one. */
      target: LabIdSchema,
      /**
       * Reply to each fact the Learner can switch in this round, by its id: why the tag moved to the
       * target, went elsewhere or stayed.
       */
      replies: z.record(LabIdSchema, LabSentenceSchema),
    })
    .strict(),
  z
    .object({
      type: z.literal('trick'),
      /** Names the change: "One reply now holds 200 books. Which answer is best now?" */
      task: LabSentenceSchema,
      /** The fact the widget switches. */
      switches: LabIdSchema,
      /** Why this fact changed nothing. */
      reply: LabSentenceSchema,
    })
    .strict(),
]);

export const ChangeAFactLabSchema = z
  .object({
    form: z.literal('change_a_fact'),
    /** "Click the sentence that decides." */
    first_task: LabSentenceSchema,
    sentences: z.array(CaseSentenceSchema).min(3).max(5),
    /** In this order they get the letters A to D. */
    answers: z.array(AnswerSchema).min(3).max(4),
    results: z.array(BestAnswerRowSchema).min(2),
    rounds: z.array(RoundSchema).min(2).max(6),
    /** "Now switch any fact you like." */
    free_task: LabSentenceSchema,
  })
  .strict()
  .superRefine((lab, ctx) => {
    addDuplicateIdIssues(lab.sentences.map((s) => s.id), 'sentence id', ['sentences'], ctx);
    addDuplicateIdIssues(lab.answers.map((a) => a.id), 'answer id', ['answers'], ctx);
    if (!lab.sentences.some((s) => s.decides)) {
      ctx.addIssue({ code: 'custom', path: ['sentences'], message: 'One sentence must decide' });
    }
    const factIds = lab.sentences.filter((s) => s.other).map((s) => s.id);
    if (factIds.length < 1 || factIds.length > MAX_LAB_FACTS) {
      ctx.addIssue({ code: 'custom', path: ['sentences'], message: `One to ${MAX_LAB_FACTS} facts` });
      return;
    }
    const answerIds = new Set(lab.answers.map((a) => a.id));
    lab.results.forEach((row, i) => {
      if (!answerIds.has(row.best)) {
        ctx.addIssue({ code: 'custom', path: ['results', i, 'best'], message: 'Unknown answer' });
      }
    });

    const domains = factIds.map((id): [string, string[]] => [id, ['start', 'other']]);
    checkCompleteTable({ rows: lab.results, domains, path: ['results'], ctx });

    const bestFor = (facts: LabValues): string | null => {
      try {
        return findRow(lab.results, facts).best;
      } catch {
        return null; // A missing row is already reported.
      }
    };
    const everBest = new Set(listCombinations(domains).map(bestFor));
    lab.answers.forEach((answer, i) => {
      if (everBest.has(answer.id) && !answer.fits) {
        ctx.addIssue({
          code: 'custom',
          path: ['answers', i, 'fits'],
          message: 'Needed for each answer that can be the best one',
        });
      }
    });

    // Every round starts where the last one ended.
    let facts: LabValues = Object.fromEntries(factIds.map((id) => [id, 'start']));
    const flip = (id: string): LabValues => ({
      ...facts,
      [id]: facts[id] === 'start' ? 'other' : 'start',
    });
    const targets = new Set<string>();
    const startBest = bestFor(facts);
    lab.rounds.forEach((round, i) => {
      const at = ['rounds', i];
      if (round.type === 'trick') {
        if (!factIds.includes(round.switches)) {
          ctx.addIssue({ code: 'custom', path: [...at, 'switches'], message: 'Unknown fact' });
          return;
        }
        if (bestFor(flip(round.switches)) !== bestFor(facts)) {
          ctx.addIssue({ code: 'custom', path: at, message: 'The best answer must stay the same' });
        }
        facts = flip(round.switches);
        return;
      }
      targets.add(round.target);
      if (bestFor(facts) === round.target) {
        ctx.addIssue({ code: 'custom', path: [...at, 'target'], message: 'Already the best answer' });
      }
      if (Object.keys(round.replies).sort().join() !== [...factIds].sort().join()) {
        ctx.addIssue({
          code: 'custom',
          path: [...at, 'replies'],
          message: `Needs one reply for each fact: ${factIds.join(', ')}`,
        });
      }
      const solving = factIds.filter((id) => bestFor(flip(id)) === round.target);
      const isLastRound = i === lab.rounds.length - 1;
      if (isLastRound ? solving.length < 1 : solving.length !== 1) {
        ctx.addIssue({
          code: 'custom',
          path: at,
          message: isLastRound
            ? `${solving.length} switches solve this round, it must be at least one`
            : `${solving.length} switches solve this round, it must be exactly one`,
        });
        return;
      }
      facts = flip(solving[0]);
    });
    if (lab.rounds.filter((r) => r.type === 'trick').length !== 1) {
      ctx.addIssue({ code: 'custom', path: ['rounds'], message: 'Exactly one trick round' });
    }
    for (const id of everBest) {
      if (id && id !== startBest && !targets.has(id)) {
        ctx.addIssue({ code: 'custom', path: ['rounds'], message: `No round makes "${id}" the best` });
      }
    }
  });

export type ChangeAFactLab = z.infer<typeof ChangeAFactLabSchema>;
export type CaseSentence = ChangeAFactLab['sentences'][number];
export type ChangeAFactRound = ChangeAFactLab['rounds'][number];
