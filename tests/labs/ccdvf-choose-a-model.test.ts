import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { ConceptCheckAssetSchema, LessonSchema, WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** Ticket #250: every combination of the model Lesson's lab, and the sums in its questions. */

const COURSE = path.resolve(process.cwd(), 'content/courses/ccdv-f');
const LAB = 'ccdvf_model_defend_choice_lab';

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const readYaml = (relPath: string): unknown =>
  parseYaml(fs.readFileSync(path.join(COURSE, relPath), 'utf8'));
function readLab() {
  const asset = WidgetAssetSchema.parse(readYaml(`assets/ccdvf-model-and-cost/${LAB}.yaml`));
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error(`${LAB} is not a guess_and_run lab`);
  }
  return { ...asset, lab: asset.lab };
}
const openLab = () => createLabPlayer(readLab()) as unknown as Player;

function run(model: string, effort: string) {
  const player = openLab();
  player.act({ type: 'run' }, { settings: { model, effort }, guess: 'two_or_three' });
  return { run: player.screen.run!, completed: player.completed };
}

// [model, effort, right of 200, right of the 20 hard ones, slowest reply in seconds]
const TESTED: ReadonlyArray<[string, string, number, number, number]> = [
  ['haiku', 'low', 172, 5, 0.7],
  ['haiku', 'medium', 183, 8, 0.9],
  ['haiku', 'high', 190, 11, 1.4],
  ['sonnet', 'low', 189, 12, 1.1],
  ['sonnet', 'medium', 196, 17, 1.7],
  ['sonnet', 'high', 198, 18, 2.8],
  ['opus', 'low', 195, 16, 1.9],
  ['opus', 'medium', 197, 17, 2.7],
  ['opus', 'high', 198, 18, 4.1],
  ['fable', 'low', 197, 18, 2.3],
  ['fable', 'medium', 198, 18, 3.4],
  ['fable', 'high', 199, 19, 5.2],
];
const PRICE: Record<string, [number, number]> = {
  haiku: [0.1, 0.5],
  sonnet: [2, 10],
  opus: [4, 20],
  fable: [8, 40],
};
const OUTPUT_TOKENS: Record<string, number> = { low: 100, medium: 300, high: 900 };
const INPUT_TOKENS = 2000;

function costOf(model: string, effort: string, right: number) {
  const [input, output] = PRICE[model];
  const tokens = (INPUT_TOKENS * input + OUTPUT_TOKENS[effort] * output) / 1_000_000;
  const calls = ((200 - right) * 2) / 200;
  return { tokens, calls, total: tokens + calls };
}

describe('ccdvf-choose-a-model: the parcel lab', () => {
  it('passes the dry run of all 12 combinations and the reset', () => {
    const result = guessAndRunForm.dryRun(readLab().lab, () => openLab());
    expect(result.problems).toEqual([]);
    expect(result.played).toHaveLength(TESTED.length + 1);
  });

  it.each(TESTED)('%s at %s shows the outcome its numbers give', (model, effort, right, hard, seconds) => {
    const { run: shown, completed } = run(model, effort);
    const cost = costOf(model, effort, right);
    const holds = {
      score: right >= 190 && hard >= 16,
      speed: seconds <= 2,
      cost: cost.total <= 0.08,
      storage: model === 'haiku' || model === 'sonnet',
    };

    expect(
      Object.fromEntries(Object.entries(shown.rows).map(([id, row]) => [id, row.right]))
    ).toEqual(holds);
    expect(shown.rows.score.text).toBe(`${right} of 200 right, and ${hard} of the 20 hard ones.`);
    expect(shown.rows.speed.text).toBe(`${seconds} seconds.`);
    const tokenText = cost.tokens < 0.001 ? 'less than $0.001' : `$${cost.tokens.toFixed(3)}`;
    const wrong = 200 - right;
    expect(shown.rows.cost.text).toBe(
      `$${cost.total.toFixed(3)}: ${tokenText} for tokens, plus $${cost.calls.toFixed(2)} as the share of ${wrong} call${wrong === 1 ? '' : 's'}.`
    );

    const count = Object.values(holds).filter(Boolean).length;
    expect(shown.line).toBe(`${count === 4 ? 'All 4' : `${count} of 4`} limits hold.`);
    expect(completed).toBe(count === 4);
    expect(shown.goalReached).toBe(count === 4);
  });

  it('has one winner, and opens on the best score with two broken limits', () => {
    const winners = TESTED.filter(([model, effort]) => run(model, effort).completed);
    expect(winners.map(([model, effort]) => `${model} ${effort}`)).toEqual(['sonnet medium']);

    const player = openLab();
    expect(player.draft).toEqual({ settings: { model: 'fable', effort: 'high' }, guess: null });
    expect(player.screen.run).toBeNull();
    const opening = run('fable', 'high').run.rows;
    expect([opening.speed.right, opening.storage.right]).toEqual([false, false]);
    expect([opening.score.right, opening.cost.right]).toEqual([true, true]);
    expect(Math.max(...TESTED.map((row) => row[2]))).toBe(199);
  });

  it('makes the cheapest tokens the most expensive finished answers', () => {
    const costs = TESTED.map(([model, effort, right]) => ({
      name: `${model} ${effort}`,
      ...costOf(model, effort, right),
    }));
    expect([...costs].sort((a, b) => a.tokens - b.tokens)[0].name).toBe('haiku low');
    expect([...costs].sort((a, b) => b.total - a.total)[0].name).toBe('haiku low');
  });
});

/** Cell values of one table row, for example `[2200, 1200]`. */
function tableRow(snippet: string, title: string): number[] {
  const line = snippet.split('\n').find((l) => l.startsWith(`| ${title} `));
  if (!line) throw new Error(`no table row "${title}"`);
  return line
    .split('|')
    .slice(2, 4)
    .map((cell) => Number(cell.replace(/[$,\s]/g, '')));
}

describe('ccdvf-choose-a-model: the sums', () => {
  const rightLabel = (assetId: string) => {
    const check = ConceptCheckAssetSchema.parse(readYaml(`assets/ccdvf-model-and-cost/${assetId}.yaml`));
    const label = check.options.find(
      (o) => o.option_id === check.server_only.correct_option_ids[0]
    )!.label;
    return { label, snippet: check.code_snippet! };
  };

  it.each([
    ['ccdvf_model_finished_job_cost', 'Finished letters'],
    ['ccdvf_model_quiz_2', 'Finished puzzles'],
    ['ccdvf_model_quiz_2_twin', 'Finished labels'],
  ])('%s: the right option is the cheaper finished job', (assetId, finishedTitle) => {
    const { label, snippet } = rightLabel(assetId);
    const isLetters = assetId === 'ccdvf_model_finished_job_cost';
    const tries = tableRow(snippet, isLetters ? 'Tries (calls)' : 'Tries');
    const finished = tableRow(snippet, finishedTitle);
    const oneTry = isLetters
      ? [0, 1].map(
          (i) =>
            (tableRow(snippet, 'Input tokens a try')[i] * tableRow(snippet, 'Input price')[i] +
              tableRow(snippet, 'Output tokens a try')[i] * tableRow(snippet, 'Output price')[i]) /
            1_000_000
        )
      : tableRow(snippet, 'Price of one try');
    const each = [0, 1].map((i) => (tries[i] * oneTry[i]) / finished[i]);
    const winner = each[0] < each[1] ? 0 : 1;
    const price = Number(each[winner].toFixed(3));
    expect(label.startsWith(`${['Sonnet', 'Opus'][winner]}, at $${price} a `)).toBe(true);
  });

  it('keeps every Step within 60 to 120 words and every try_it within 30', () => {
    const lesson = LessonSchema.parse(
      readYaml('lessons/ccdvf-model-and-cost/ccdvf-choose-a-model.yaml')
    );
    const words = (text: string) => text.trim().split(/\s+/).length;
    expect(lesson.teaching_beats).toHaveLength(4);
    for (const beat of lesson.teaching_beats) {
      expect(words(beat.learner!.explain), beat.beat_id).toBeGreaterThanOrEqual(60);
      expect(words(beat.learner!.explain), beat.beat_id).toBeLessThanOrEqual(120);
      expect(words(beat.learner!.try_it), beat.beat_id).toBeLessThanOrEqual(30);
    }
  });
});
