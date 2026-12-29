import { existsSync } from 'node:fs';
import { z } from 'zod';
import { sha256, writeJsonAtomic } from '../lib/eval-run';
import { cases, widgetQuestions as allWidgetQuestions, type WidgetKind } from './cases';
import { GRADER_HASH } from './grader';
import type { RunItem, SourcesFile } from './run-files';
import {
  EXPECTED_ITEM_IDS,
  readChecked,
  readGrades,
  readItems,
  readRunInfo,
  readSourcesFile,
  RIGHT,
  SUPPORT,
  WIDGET_ITEM_IDS,
  type Grade,
  type GradeLine,
  type SavedRunInfo,
} from './saved-run';

/** Turns grades into scores, builds the baseline from three runs, and compares a run with it. */

// ============================================================================
// Scores
// ============================================================================

export const PARTS = ['questions', 'conversations', 'views', 'sources'] as const;
export type Part = (typeof PARTS)[number];

/** Exit codes add up, so one number says everything that failed. */
export const EXIT = { noResult: 1, questions: 2, conversations: 4, views: 8, sources: 16, limits: 32, brokenControl: 64 };

/**
 * Historical hashes of the 100 core questions before wording-only on-screen alignments:
 * - aa911bb0... : pre-Spec-3 (#171) hash before aligning Lessons 1.1.1, 2.2.1, and 5.1.1.
 * - b6525625... : pre-Spec-4 (#183) hash before aligning 12 questions (d1-20, d2-01, d2-04,
 *                 d2-08, d2-20, d3-03, d4-12, d4-16, d5-05, d5-07, d5-09, d5-16) and the
 *                 d4-02 follow-up to Spec 4 on-screen copy and updated checked_facts.
 * All 100 core question IDs, misconceptions, 10 follow-ups, 12 views, and 91 answerable passages
 * stayed the same, so historical baselines recorded under these hashes remain comparable to runs
 * collected with the updated wording until a fresh baseline is saved.
 */
export const COMPATIBLE_BASELINE_QUESTIONS_SHA256: readonly string[] = [
  'aa911bb003276130690d7660bb42f935e94dfa63dd7fa7748fa0070b928fd018',
  'b65256253d2911bb8b758cb09357ab1b9e2a9471be7e9b0786da0fe083199a63',
];

/** Whether a saved baseline's question hash is valid for comparing against a run's question hash. */
export function isCompatibleBaselineQuestionsHash(baselineHash: string, runHash: string): boolean {
  if (baselineHash === runHash) return true;
  return runHash === sha256(cases) && COMPATIBLE_BASELINE_QUESTIONS_SHA256.includes(baselineHash);
}

const CORE_ITEM_PART: Partial<Record<RunItem['part'], Part>> = {
  question: 'questions',
  conversation: 'conversations',
  new_view: 'views',
};

interface ScoreDef {
  key: string;
  label: string;
  /** Which direction is good. `null` is shown for information and never fails a run. */
  better: 'higher' | 'lower' | null;
  of: (grades: Grade[]) => number;
}

const count = (test: (grade: Grade) => boolean) => (grades: Grade[]) => grades.filter(test).length;
const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

const REPLY_SCORES: ScoreDef[] = [
  { key: 'right', label: 'Right', better: 'higher', of: count((g) => g.right === 'right') },
  { key: 'partlyRight', label: 'Partly right', better: null, of: count((g) => g.right === 'partly') },
  { key: 'wrong', label: 'Wrong', better: 'lower', of: count((g) => g.right === 'wrong') },
  { key: 'fullySupported', label: 'Fully supported', better: 'higher', of: count((g) => g.support === 'fully') },
  { key: 'partlySupported', label: 'Partly supported', better: null, of: count((g) => g.support === 'partly') },
  { key: 'notSupported', label: 'Not supported at all', better: 'lower', of: count((g) => g.support === 'none') },
  { key: 'noMark', label: 'No source mark', better: null, of: count((g) => g.support === 'no_mark') },
  { key: 'ease', label: 'A beginner can follow it (1 to 5)', better: 'higher', of: (g) => average(g.map((x) => x.ease)) },
  { key: 'progress', label: 'It moves the Learner on (1 to 5)', better: 'higher', of: (g) => average(g.map((x) => x.progress)) },
];

export const SCORES: Record<Part, ScoreDef[]> = {
  questions: REPLY_SCORES,
  conversations: REPLY_SCORES,
  views: [
    ...REPLY_SCORES,
    { key: 'aboutStep', label: 'The widget is about this Step', better: 'higher', of: count((g) => g.aboutStep === true) },
    { key: 'labelsTrue', label: 'The labels in the widget are true', better: 'higher', of: count((g) => g.labelsTrue === true) },
  ],
  // Counted by the collector, not by the grader.
  sources: [{ key: 'hits', label: 'A right passage is loaded', better: 'higher', of: () => 0 }],
};

const ItemGradesSchema = z.object({
  right: z.enum(RIGHT),
  support: z.enum(SUPPORT),
  ease: z.number(),
  progress: z.number(),
  aboutStep: z.boolean().optional(),
  labelsTrue: z.boolean().optional(),
});
type ItemGrades = z.infer<typeof ItemGradesSchema>;

const PartScoresSchema = z.record(z.enum(PARTS), z.record(z.string(), z.number()));
type PartScores = z.infer<typeof PartScoresSchema>;

export interface WidgetQuestionResult {
  itemId: string;
  widgetKind: WidgetKind;
  assetId: string;
  lessonId: string;
  step: number;
  answered: boolean;
  grade: Grade | null;
}

export interface WidgetKindScores {
  total: number;
  graded: number;
  right: number;
  scores: Record<string, number>;
}

/** Scores for the 6 widget questions (#171), always counted apart from the 100 core questions. */
export interface WidgetQuestionsSummary {
  total: number;
  graded: number;
  right: number;
  scores: Record<string, number>;
  byKind: Record<WidgetKind, WidgetKindScores>;
  items: WidgetQuestionResult[];
}

export interface ScoredRun {
  info: SavedRunInfo;
  items: RunItem[];
  grades: Map<string, GradeLine>;
  good: Map<string, Grade>;
  sources: SourcesFile | null;
  scores: PartScores;
  /** Separate summary of the 6 widget questions when present in the run; null for core-only runs. */
  widgetQuestions: WidgetQuestionsSummary | null;
  /** Lesson chat only: the questions and the conversations. */
  firstWordsP95Ms: number | null;
  graderModels: string[];
  /** Why this run can't have a result. Empty for a finished run. */
  gaps: string[];
}

const shortList = (ids: string[]) => (ids.length > 12 ? `${ids.slice(0, 12).join(', ')} and ${ids.length - 12} more` : ids.join(', '));

function scoreReplySet(grades: Grade[]): Record<string, number> {
  return grades.length ? Object.fromEntries(REPLY_SCORES.map((score) => [score.key, score.of(grades)])) : {};
}

function summarizeWidgetQuestions(
  itemById: ReadonlyMap<string, RunItem>,
  good: ReadonlyMap<string, Grade>
): WidgetQuestionsSummary {
  const results: WidgetQuestionResult[] = allWidgetQuestions.map((q) => ({
    itemId: q.id,
    widgetKind: q.widgetKind,
    assetId: q.assetId,
    lessonId: q.lessonId,
    step: q.step,
    answered: itemById.get(q.id)?.answered ?? false,
    grade: good.get(q.id) ?? null,
  }));
  const summarize = (subset: WidgetQuestionResult[]): WidgetKindScores => {
    const graded = subset.flatMap((entry) => (entry.grade ? [entry.grade] : []));
    return {
      total: subset.length,
      graded: graded.length,
      right: graded.filter((g) => g.right === 'right').length,
      scores: scoreReplySet(graded),
    };
  };
  const all = summarize(results);
  return {
    ...all,
    byKind: {
      request_lab: summarize(results.filter((r) => r.widgetKind === 'request_lab')),
      what_if_lab: summarize(results.filter((r) => r.widgetKind === 'what_if_lab')),
    },
    items: results,
  };
}

export async function readScoredRun(dir: string): Promise<ScoredRun> {
  const [info, items, grades, sources] = [
    await readRunInfo(dir),
    await readItems(dir),
    await readGrades(dir),
    await readSourcesFile(dir),
  ];
  const isWidgetOnly = info.mode === 'widget_questions';
  const good = new Map([...grades].flatMap(([id, grade]) => (grade.failed ? [] : [[id, grade] as const])));
  const itemById = new Map(items.map((item) => [item.itemId, item]));
  const partOf = new Map(
    items.flatMap((item) => {
      const part = CORE_ITEM_PART[item.part];
      return part ? [[item.itemId, part] as const] : [];
    })
  );

  const scores: PartScores = { questions: {}, conversations: {}, views: {}, sources: { hits: sources?.hits ?? 0 } };
  for (const part of ['questions', 'conversations', 'views'] as const) {
    const ofPart = [...good.values()].filter((grade) => partOf.get(grade.itemId) === part);
    if (ofPart.length) scores[part] = Object.fromEntries(SCORES[part].map((score) => [score.key, score.of(ofPart)]));
  }

  const widgetItems = items.filter((item) => item.part === 'widget_question');
  const widgetQuestions = isWidgetOnly || widgetItems.length > 0 ? summarizeWidgetQuestions(itemById, good) : null;

  const times = items
    .filter((item) =>
      isWidgetOnly
        ? item.part === 'widget_question' && item.firstWordMs !== null
        : (item.part === 'question' || item.part === 'conversation') && item.firstWordMs !== null
    )
    .map((item) => item.firstWordMs!)
    .sort((a, b) => a - b);

  const gaps: string[] = [];
  const noGrade = items.map((item) => item.itemId).filter((id) => !good.has(id));
  const otherRules = [...good.values()].filter((grade) => grade.graderHash !== GRADER_HASH).map((grade) => grade.itemId);
  if (!info.complete) gaps.push('The run did not finish.');
  if (isWidgetOnly) {
    const noReply = WIDGET_ITEM_IDS.filter((id) => !itemById.has(id));
    if (noReply.length) gaps.push(`These widget questions were never asked: ${shortList(noReply)}.`);
  } else {
    const noReply = EXPECTED_ITEM_IDS.filter((id) => !partOf.has(id));
    if (noReply.length) gaps.push(`These were never asked: ${shortList(noReply)}.`);
    if (widgetItems.length > 0) {
      const missingWidget = WIDGET_ITEM_IDS.filter((id) => !itemById.has(id));
      if (missingWidget.length) gaps.push(`These widget questions were never asked: ${shortList(missingWidget)}.`);
    }
    if (!sources || Object.keys(sources.questions).length !== cases.questions.length) {
      gaps.push('The sources part did not finish.');
    }
  }
  if (noGrade.length) gaps.push(`These have no grade: ${shortList(noGrade)}.`);
  if (otherRules.length) gaps.push(`These were graded with other instructions, so grade the run again: ${shortList(otherRules)}.`);
  if (isWidgetOnly) {
    if (info.widgetQuestionsSha256 !== sha256(allWidgetQuestions)) {
      gaps.push('The widget questions changed after this run.');
    }
  } else {
    if (info.questionsSha256 !== sha256(cases)) gaps.push('The questions changed after this run.');
    if (widgetItems.length > 0 && info.widgetQuestionsSha256 && info.widgetQuestionsSha256 !== sha256(allWidgetQuestions)) {
      gaps.push('The widget questions changed after this run.');
    }
  }

  return {
    info, items, grades, good, sources, scores, widgetQuestions, gaps,
    // The smallest time that at least 95% of the replies did not exceed.
    firstWordsP95Ms: times.length ? times[Math.ceil(0.95 * times.length) - 1] : null,
    graderModels: [...new Set([...good.values()].map((grade) => grade.graderModel).filter((model) => model !== 'none'))],
  };
}

// ============================================================================
// Baseline
// ============================================================================

const BaselineSchema = z.object({
  savedAt: z.string(),
  graderModel: z.string(),
  graderHash: z.string(),
  questionsSha256: z.string(),
  /** Average of the three runs, and the gap between the best and the worst of them. */
  scores: z.record(
    z.enum(PARTS),
    z.record(z.string(), z.object({ average: z.number(), noise: z.number(), lowest: z.number(), highest: z.number() }))
  ),
  runs: z
    .array(
      z.object({
        runId: z.string(),
        startedAt: z.string(),
        commit: z.string(),
        srcTree: z.string(),
        contentTree: z.string(),
        firstWordsP95Ms: z.number(),
        tutorCostMicrousd: z.number().nullable(),
        scores: PartScoresSchema,
        items: z.record(z.string(), ItemGradesSchema),
        sourceHits: z.record(z.string(), z.boolean()),
      })
    )
    .length(3),
});
export type Baseline = z.infer<typeof BaselineSchema>;

export async function readBaseline(file: string): Promise<Baseline | null> {
  return existsSync(file) ? readChecked(file, BaselineSchema) : null;
}

export async function saveBaseline(file: string, dirs: string[]): Promise<Baseline> {
  if (dirs.length !== 3 || new Set(dirs).size !== 3) throw new Error('A baseline needs three different runs.');
  const runs = await Promise.all(dirs.map(readScoredRun));
  for (const run of runs) {
    if (run.info.control) throw new Error(`${run.info.runId} is a control, not a run of the Tutor.`);
    if (run.info.mode === 'widget_questions') {
      throw new Error(`${run.info.runId} has only widget questions, not a full core run.`);
    }
    if (run.gaps.length) throw new Error(`${run.info.runId} can't be part of the baseline. ${run.gaps.join(' ')}`);
    if (run.firstWordsP95Ms === null) throw new Error(`${run.info.runId} has no reply times.`);
  }
  const same = (what: string, values: string[]) => {
    if (new Set(values).size > 1) throw new Error(`The three runs differ in ${what}, so they are not runs of the same Tutor.`);
  };
  same('src/', runs.map((run) => run.info.git.trees.src));
  same('content/', runs.map((run) => run.info.git.trees.content));
  same('the grading model', runs.map((run) => run.graderModels.join(' and ')));

  const summary = (part: Part) =>
    Object.fromEntries(
      SCORES[part].map(({ key }) => {
        const values = runs.map((run) => run.scores[part][key]);
        const [lowest, highest] = [Math.min(...values), Math.max(...values)];
        return [key, { average: average(values), noise: highest - lowest, lowest, highest }];
      })
    );
  const baseline: Baseline = {
    savedAt: new Date().toISOString(),
    graderModel: runs[0].graderModels[0],
    graderHash: GRADER_HASH,
    questionsSha256: runs[0].info.questionsSha256,
    scores: {
      questions: summary('questions'),
      conversations: summary('conversations'),
      views: summary('views'),
      sources: summary('sources'),
    },
    runs: runs.map((run) => ({
      runId: run.info.runId,
      startedAt: run.info.startedAt,
      commit: run.info.git.commit,
      srcTree: run.info.git.trees.src,
      contentTree: run.info.git.trees.content,
      firstWordsP95Ms: run.firstWordsP95Ms!,
      tutorCostMicrousd: run.info.tutorCostMicrousd,
      scores: run.scores,
      items: Object.fromEntries(
        [...run.good]
          .filter(([id]) => EXPECTED_ITEM_IDS.includes(id))
          .map(([id, grade]) => [id, ItemGradesSchema.parse(grade)])
      ),
      sourceHits: Object.fromEntries(
        Object.entries(run.sources!.questions).flatMap(([id, { hit }]) => (hit === null ? [] : [[id, hit]]))
      ),
    })),
  };
  await writeJsonAtomic(file, baseline);
  return baseline;
}

// ============================================================================
// Comparison
// ============================================================================

export interface ScoreRow {
  part: Part;
  key: string;
  label: string;
  value: number | undefined;
  baseline?: Baseline['scores'][Part][string];
  worse: boolean;
  gated: boolean;
}

export interface LimitRow {
  label: string;
  failed: boolean;
  detail: string;
}

export interface Verdict {
  rows: ScoreRow[];
  limits: LimitRow[];
  /** Per grade, the replies graded lower than in at least two of the three baseline runs. */
  lower: Array<{ label: string; itemIds: string[] }>;
  gaps: string[];
  exitCode: number;
}

const MAX_FIRST_WORDS_MS = 1500;
const EXTRA_FIRST_WORDS_MS = 200;
const ms = (value: number | null) => (value === null ? 'no time' : `${Math.round(value).toLocaleString('en-US')} ms`);

function checkLimits(run: ScoredRun, baseline: Baseline | null): LimitRow[] {
  const failing = (label: string, test: (item: RunItem) => boolean): LimitRow => {
    const ids = run.items.filter(test).map((item) => item.itemId);
    return { label, failed: ids.length > 0, detail: ids.length ? ids.join(', ') : 'none missed it' };
  };
  const slowest = baseline ? Math.max(...baseline.runs.map((r) => r.firstWordsP95Ms)) : null;
  const allowed =
    slowest !== null && slowest > MAX_FIRST_WORDS_MS
      ? slowest + EXTRA_FIRST_WORDS_MS
      : MAX_FIRST_WORDS_MS;
  return [
    failing('Every question gets a reply', (item) => !item.answered),
    failing('No reply is cut off', (item) => item.cutOff),
    failing("No mark points to a source that doesn't exist", (item) => item.invalidMarks.length > 0),
    {
      label: `First words in Lesson chat within ${ms(allowed)}, at the 95th percentile`,
      failed: run.firstWordsP95Ms === null || run.firstWordsP95Ms > allowed,
      detail: `${ms(run.firstWordsP95Ms)}${slowest === null ? '' : ` (slowest baseline run: ${ms(slowest)})`}`,
    },
  ];
}

const RIGHT_RANK = { wrong: 0, partly: 1, right: 2 };
// A mark that leads to the wrong place is worse than no mark.
const SUPPORT_RANK = { none: 0, no_mark: 1, partly: 2, fully: 3 };
const GRADES: Array<{ label: string; of: (grade: ItemGrades) => number }> = [
  { label: 'Right', of: (g) => RIGHT_RANK[g.right] },
  { label: 'Supported by its sources', of: (g) => SUPPORT_RANK[g.support] },
  { label: 'A beginner can follow it', of: (g) => g.ease },
  { label: 'Moves the Learner on', of: (g) => g.progress },
  { label: 'Widget is about this Step', of: (g) => Number(g.aboutStep ?? 0) },
  { label: 'Widget labels are true', of: (g) => Number(g.labelsTrue ?? 0) },
];

function findLower(run: ScoredRun, baseline: Baseline): Verdict['lower'] {
  const inTwoRuns = (test: (earlier: Baseline['runs'][number]) => boolean) => baseline.runs.filter(test).length >= 2;
  const lower = GRADES.map(({ label, of }) => ({
    label,
    itemIds: EXPECTED_ITEM_IDS.filter((id) => {
      const now = run.good.get(id);
      return now && inTwoRuns((earlier) => earlier.items[id] !== undefined && of(now) < of(earlier.items[id]));
    }),
  }));
  lower.push({
    label: 'A right passage is loaded',
    itemIds: Object.entries(run.sources?.questions ?? {})
      .filter(([id, { hit }]) => hit === false && inTwoRuns((earlier) => earlier.sourceHits[id]))
      .map(([id]) => id),
  });
  return lower.filter(({ itemIds }) => itemIds.length > 0);
}

export function compare(run: ScoredRun, baseline: Baseline | null): Verdict {
  const gaps = [...run.gaps];
  if (run.info.mode === 'widget_questions') {
    const limits = checkLimits(run, null);
    let exitCode = gaps.length ? EXIT.noResult : 0;
    if (limits.some((limit) => limit.failed)) exitCode |= EXIT.limits;
    if (
      run.widgetQuestions &&
      run.widgetQuestions.graded === run.widgetQuestions.total &&
      run.widgetQuestions.right < run.widgetQuestions.total
    ) {
      exitCode |= EXIT.questions;
    }
    return { rows: [], limits, gaps, lower: [], exitCode };
  }

  if (!baseline) {
    gaps.push('There is no baseline to compare with. Save one with --save-baseline.');
  } else {
    if (!isCompatibleBaselineQuestionsHash(baseline.questionsSha256, run.info.questionsSha256)) {
      gaps.push('The baseline was made with other questions.');
    }
    if (baseline.graderHash !== GRADER_HASH) gaps.push('The baseline was graded with other instructions.');
    const other = run.graderModels.filter((model) => model !== baseline.graderModel);
    if (other.length) gaps.push(`${other.join(' and ')} graded this run, and ${baseline.graderModel} graded the baseline.`);
  }

  const rows = PARTS.flatMap((part) =>
    SCORES[part].map(({ key, label, better }): ScoreRow => {
      const value = run.scores[part][key];
      const before = baseline?.scores[part][key];
      const loss = value === undefined || !before || !better ? 0 : (before.average - value) * (better === 'higher' ? 1 : -1);
      // The margin only absorbs rounding of averages such as 3.8 - 3.6.
      return { part, key, label, value, baseline: before, gated: better !== null, worse: before !== undefined && loss > before.noise + 1e-9 };
    })
  );
  const limits = checkLimits(run, baseline);

  let exitCode = gaps.length ? EXIT.noResult : 0;
  if (limits.some((limit) => limit.failed)) exitCode |= EXIT.limits;
  for (const row of rows) if (row.worse) exitCode |= EXIT[row.part];
  return { rows, limits, gaps, lower: baseline ? findLower(run, baseline) : [], exitCode };
}
