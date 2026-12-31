import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { cases, widgetQuestions, type Question, type WidgetQuestion } from './cases';
import { planVisits, planWidgetVisits } from './plan';
import type { RunItem, SourcesFile } from './run-files';

/** Reads one saved run of the beginner test (Issue #153), and reads and writes its grades. */

const ItemSchema: z.ZodType<RunItem> = z.looseObject({
  itemId: z.string(),
  part: z.enum(['question', 'conversation', 'new_view', 'widget_question']),
  caseId: z.string(),
  turn: z.number(),
  lessonId: z.string(),
  step: z.number().int(),
  learnerText: z.string(),
  reply: z.string(),
  marks: z.array(z.number()),
  sources: z.record(
    z.string(),
    z.object({
      sectionKey: z.string(),
      chunkIds: z.array(z.string()),
      title: z.string(),
      url: z.string(),
      fullText: z.string(),
    })
  ),
  invalidMarks: z.array(z.number()),
  firstWordMs: z.number().nullable(),
  totalMs: z.number(),
  status: z.string(),
  cutOff: z.boolean(),
  answered: z.boolean(),
  widget: z.unknown().optional(),
  error: z.string().optional(),
});

export const FITS = ['fully', 'partly', 'no'] as const;
export const RIGHT = ['right', 'partly', 'wrong'] as const;
export const SUPPORT = ['fully', 'partly', 'none', 'no_mark'] as const;

const UsageSchema = z.object({
  calls: z.number(),
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: z.number(),
  cacheWriteTokens: z.number(),
  listPriceUsd: z.number(),
});
export type GraderUsage = z.infer<typeof UsageSchema>;

const GradeBase = {
  itemId: z.string(),
  /** The exact model id that Claude Code reported, or `none` when there was no reply to grade. */
  graderModel: z.string(),
  effort: z.string(),
  /** Hash of the instructions, the answer format and the effort. Grades with another hash don't mix. */
  graderHash: z.string(),
  /** Hash of everything the grader was shown for this reply. */
  inputHash: z.string(),
  usage: UsageSchema,
};
const GoodGradeSchema = z.object({
  ...GradeBase,
  failed: z.literal(false).default(false),
  right: z.enum(RIGHT),
  objection: z.string(),
  missingFacts: z.array(z.number()),
  support: z.enum(SUPPORT),
  marks: z.array(z.object({ mark: z.number(), fits: z.enum(FITS), why: z.string() })),
  ease: z.number(),
  progress: z.number(),
  aboutStep: z.boolean().optional(),
  labelsTrue: z.boolean().optional(),
  reasons: z.record(z.string(), z.string()),
});
const FailedGradeSchema = z.object({ ...GradeBase, failed: z.literal(true), error: z.string() });
const GradeSchema = z.union([FailedGradeSchema, GoodGradeSchema]);
export type Grade = z.infer<typeof GoodGradeSchema>;
export type GradeLine = z.infer<typeof GradeSchema>;

/** Only what the comparison and the report use. */
const RunInfoSchema = z.looseObject({
  runId: z.string(),
  exam: z.string().optional(),
  startedAt: z.string(),
  git: z.looseObject({
    commit: z.string(),
    dirty: z.boolean(),
    trees: z.looseObject({ src: z.string(), content: z.string() }),
  }),
  questionsSha256: z.string(),
  widgetQuestionsSha256: z.string().optional(),
  machineLoad: z.object({ start: z.array(z.number()), end: z.array(z.number()).nullable() }),
  tutorCostMicrousd: z.number().nullable(),
  attemptsAtFullReservation: z.number().nullable(),
  complete: z.boolean(),
  /** Set only on a copy made by `--control`. */
  control: z.string().optional(),
  /** Set to `'widget_questions'` on a run of the 6 widget questions alone (#171). */
  mode: z.enum(['full', 'widget_questions']).optional(),
});
export type SavedRunInfo = z.infer<typeof RunInfoSchema>;

const SourcesFileSchema: z.ZodType<SourcesFile> = z.object({
  questions: z.record(
    z.string(),
    z.object({ loaded: z.array(z.string()), right: z.array(z.string()), hit: z.boolean().nullable() })
  ),
  hits: z.number(),
  of: z.number(),
});

/** Accepts a folder path, or a run id inside the runs folder. */
export function resolveRunDir(run: string, runsDir: string): string {
  const dir = run.includes('/') || existsSync(path.join(run, 'items.jsonl')) ? run : path.join(runsDir, run);
  return path.resolve(dir);
}

export async function readChecked<T>(file: string, schema: z.ZodType<T>): Promise<T> {
  let value: unknown;
  try {
    value = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    throw new Error(`Cannot read ${file}: ${(err as Error).message}`);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error(`${file}: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

/** One JSON value per line. A half-written last line, left by a stopped process, is skipped. */
export async function readLines<T>(file: string, schema: z.ZodType<T>): Promise<T[]> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const lines = text.split('\n');
  return lines.flatMap((line, i) => {
    if (!line.trim()) return [];
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      if (i === lines.length - 1) return [];
      throw new Error(`${file}:${i + 1} is not valid JSON.`);
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success) throw new Error(`${file}:${i + 1}: ${z.prettifyError(parsed.error)}`);
    return [parsed.data];
  });
}

export async function readRunInfo(dir: string): Promise<SavedRunInfo> {
  return readChecked(path.join(dir, 'run.json'), RunInfoSchema);
}

/** A retried item is appended again, so the last line for an item counts. */
export async function readItems(dir: string): Promise<RunItem[]> {
  const items = await readLines(path.join(dir, 'items.jsonl'), ItemSchema);
  if (!items.length) throw new Error(`${dir} has no replies in items.jsonl.`);
  return [...new Map(items.map((item) => [item.itemId, item])).values()];
}

export async function readGrades(dir: string, file = 'grades.jsonl'): Promise<Map<string, GradeLine>> {
  const lines = await readLines(path.join(dir, file), GradeSchema);
  return new Map(lines.map((line) => [line.itemId, line]));
}

export async function appendGrade(dir: string, grade: GradeLine, file = 'grades.jsonl'): Promise<void> {
  await fs.appendFile(path.join(dir, file), `${JSON.stringify(grade)}\n`);
}

/** Drops a half-written last line, so that appending can't turn it into a broken middle line. */
export async function trimGrades(dir: string, file = 'grades.jsonl'): Promise<void> {
  const target = path.join(dir, file);
  if (!existsSync(target)) return;
  const text = await fs.readFile(target, 'utf8');
  if (!text.endsWith('\n')) await fs.writeFile(target, text.slice(0, text.lastIndexOf('\n') + 1));
}

export async function readSourcesFile(dir: string): Promise<SourcesFile | null> {
  const file = path.join(dir, 'sources.json');
  return existsSync(file) ? readChecked(file, SourcesFileSchema) : null;
}

export interface ItemCase {
  question: Question | WidgetQuestion;
  /** What this reply has to contain. A new view answers no question, so it has none. */
  facts: string[];
  wrongBelief: string | null;
  means: string | null;
  /** The item that holds the first message and reply, for the second message of a conversation. */
  earlierItemId: string | null;
}

export const EXPECTED_ITEM_IDS: readonly string[] = planVisits().flatMap((visit) => visit.items.map((item) => item.itemId));
export const WIDGET_ITEM_IDS: readonly string[] = planWidgetVisits().flatMap((visit) => visit.items.map((item) => item.itemId));

export function caseOf(item: RunItem): ItemCase {
  if (item.part === 'widget_question') {
    const question = widgetQuestions.find((q) => q.id === item.caseId);
    if (!question || !WIDGET_ITEM_IDS.includes(item.itemId)) {
      throw new Error(`${item.itemId} is not one of the saved widget questions.`);
    }
    if (question.lessonId !== item.lessonId || question.step !== item.step) {
      throw new Error(
        `${item.itemId} was asked on ${item.lessonId} Step ${item.step}, not on ${question.lessonId} Step ${question.step}.`
      );
    }
    return {
      question,
      facts: question.facts,
      wrongBelief: question.misconception,
      means: question.means,
      earlierItemId: null,
    };
  }
  const question = cases.questions.find((q) => q.id === item.caseId);
  if (!question || !EXPECTED_ITEM_IDS.includes(item.itemId)) {
    throw new Error(`${item.itemId} is not one of the saved questions.`);
  }
  if (question.lessonId !== item.lessonId || question.step !== item.step) {
    throw new Error(
      `${item.itemId} was asked on ${item.lessonId} Step ${item.step}, not on ${question.lessonId} Step ${question.step}.`
    );
  }
  if (item.part === 'new_view') {
    return { question, facts: [], wrongBelief: null, means: null, earlierItemId: null };
  }
  if (item.part === 'conversation' && item.turn === 2) {
    const { facts } = cases.followups.find((f) => f.after === question.id)!;
    return { question, facts, wrongBelief: null, means: null, earlierItemId: `followup-${question.id}-1` };
  }
  return {
    question,
    facts: question.facts,
    wrongBelief: question.misconception,
    means: question.means,
    earlierItemId: null,
  };
}
