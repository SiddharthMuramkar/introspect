import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { findBestAnswer } from '@/lib/labs/what-if-lab/change-a-fact/evaluate';
import type { ChangeAFactLab } from '@/lib/labs/what-if-lab/change-a-fact/schema';
import { changeAFactForm } from '@/lib/labs/what-if-lab/change-a-fact/server';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** Ticket #257: every combination of both labs in `ccarp-check-a-team-of-agents` (16 and 24). */

const ASSETS = 'content/courses/ccar-p/assets/ccarp-who-does-what';

function readLabAsset(assetId: string, form: string) {
  const file = path.resolve(process.cwd(), ASSETS, `${assetId}.yaml`);
  const asset = WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== form) {
    throw new Error(`${assetId} is not a ${form} lab`);
  }
  return asset;
}

describe('ccarp_team_plan_lab, Step 1: 2 x 2 x 2 x 2 = 16 combinations', () => {
  type Player = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
  const FACTS = ['same_booking', 'no_limits', 'free_text', 'weather_worker'] as const;
  type FactId = (typeof FACTS)[number];
  type Facts = Record<FactId, FactState>;

  const ANSWERS = ['change_split', 'set_limits', 'change_reports', 'keep_plan'];
  const START: Facts = {
    same_booking: 'start',
    no_limits: 'start',
    free_text: 'start',
    weather_worker: 'start',
  };

  const asset = readLabAsset('ccarp_team_plan_lab', 'change_a_fact');
  const lab = asset.lab as ChangeAFactLab;
  const newPlayer = () => createLabPlayer(asset) as unknown as Player;
  const letterOf = (answerId: string) => 'ABCD'[ANSWERS.indexOf(answerId)];

  /** The order of the ticket: a damaged booking, a run without an end, an unclear report. */
  function expectedBest(facts: Facts): string {
    if (facts.same_booking === 'start') return 'change_split';
    if (facts.no_limits === 'start') return 'set_limits';
    if (facts.free_text === 'start') return 'change_reports';
    return 'keep_plan';
  }
  const flip = (facts: Facts, id: FactId): Facts => ({
    ...facts,
    [id]: facts[id] === 'start' ? 'other' : 'start',
  });
  const allCombinations = Array.from({ length: 16 }, (_, bits) =>
    Object.fromEntries(FACTS.map((id, i) => [id, bits & (1 << i) ? 'other' : 'start']))
  ) as Facts[];

  it('gives the best answer of the rule in every combination, and the weather never changes it', () => {
    const seen: Record<string, number> = {};
    for (const facts of allCombinations) {
      const label = JSON.stringify(facts);
      const row = findBestAnswer(lab, facts);
      expect(row.best, label).toBe(expectedBest(facts));
      expect(findBestAnswer(lab, flip(facts, 'weather_worker')).best, label).toBe(row.best);
      // A reason has to be true with and without the weather worker, and in any order of clicks
      expect(row.why, label).not.toMatch(/weather|\b(?:now|again|still)\b/i);
      seen[row.best] = (seen[row.best] ?? 0) + 1;
    }
    expect(seen).toEqual({ change_split: 8, set_limits: 4, change_reports: 2, keep_plan: 2 });
  });

  it('opens on A and accepts only the sentence about the shared booking', () => {
    expect(changeAFactForm.dryRun(lab, newPlayer).problems).toEqual([]);
    const opening = newPlayer();
    expect(opening.completed).toBe(false);
    expect(opening.screen.phase).toBe('find');
    expect(opening.screen.bestAnswerId).toBe('change_split');
    expect(opening.screen.answers.map((answer) => answer.id)).toEqual(ANSWERS);

    for (const sentence of lab.sentences) {
      const player = newPlayer();
      player.act({ type: 'click_sentence', sentenceId: sentence.id });
      expect(player.screen.solved, sentence.id).toBe(sentence.id === 'same_booking');
    }
  });

  it('has one solution in each round, and every reply names the answer that is best then', () => {
    let facts = START;
    const targets: string[] = [];
    for (const round of lab.rounds) {
      if (round.type === 'trick') {
        const before = expectedBest(facts);
        facts = flip(facts, round.switches as FactId);
        expect(expectedBest(facts)).toBe(before);
        expect(round.reply).toContain(`${letterOf(before)} stays the best answer`);
        targets.push('trick');
        continue;
      }
      expect(round.task).toContain(`so that ${letterOf(round.target)} becomes`);
      const solutions = FACTS.filter((id) => expectedBest(flip(facts, id)) === round.target);
      expect(solutions, round.target).toHaveLength(1);
      for (const id of FACTS) {
        const best = expectedBest(flip(facts, id));
        const said = /\b([A-D]) (is|becomes|stays) the best answer/.exec(round.replies[id]);
        expect(said?.[1], `${round.target}/${id}`).toBe(letterOf(best));
        expect(said?.[2] === 'stays', `${round.target}/${id}`).toBe(best === expectedBest(facts));
      }
      facts = flip(facts, solutions[0]);
      targets.push(round.target);
    }
    expect(targets).toEqual(['set_limits', 'trick', 'change_reports', 'keep_plan']);
  });

  it('reaches the free play, where the player shows the same 16 answers', () => {
    const player = newPlayer();
    player.act({ type: 'click_sentence', sentenceId: 'same_booking' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'same_booking', to: 'other' });
    player.act({ type: 'next' });
    player.act({ type: 'pick_answer', answerId: 'set_limits' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'no_limits', to: 'other' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'free_text', to: 'other' });
    expect(player.screen.phase).toBe('free');
    expect(player.completed).toBe(true);

    for (const facts of allCombinations) {
      for (const factId of FACTS) {
        if (player.screen.facts![factId].state !== facts[factId]) {
          player.act({ type: 'switch_fact', factId, to: facts[factId] });
        }
      }
      expect(player.screen.bestAnswerId, JSON.stringify(facts)).toBe(expectedBest(facts));
    }
  });
});

describe('ccarp_team_limits_lab, Step 2: 3 x 2 x 2 x 2 = 24 combinations', () => {
  type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
  const NESTING = ['no_end', 'three_layers', 'no_helpers'] as const;
  const BOOLS = [false, true] as const;
  const WINNER = {
    nesting: 'three_layers',
    limits: { max_workers: true, max_rounds: true, time_money: true },
  };

  const asset = readLabAsset('ccarp_team_limits_lab', 'guess_and_run');
  const lab = asset.lab as GuessAndRunLab;
  const newPlayer = () => createLabPlayer(asset) as unknown as Player;

  const allSettings = NESTING.flatMap((nesting) =>
    BOOLS.flatMap((max_workers) =>
      BOOLS.flatMap((max_rounds) =>
        BOOLS.map((time_money) => ({ nesting, limits: { max_workers, max_rounds, time_money } }))
      )
    )
  );

  /** The rule of the Step, row by row. */
  function expectedRows({ nesting, limits }: (typeof allSettings)[number]) {
    return {
      normal_run: nesting !== 'no_helpers',
      slow_run: limits.time_money,
      strict_run: limits.max_rounds,
      wild_run: nesting === 'no_helpers' || (nesting === 'three_layers' && limits.max_workers),
    };
  }
  const rightRows = (run: { rows: Record<string, { right: boolean }> }) =>
    Object.fromEntries(Object.entries(run.rows).map(([id, row]) => [id, row.right]));

  it('plays every combination in the dry run without a problem', () => {
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(allSettings).toHaveLength(24);
  });

  it('follows the rule in all 24 combinations, counts the rows, and has one winner', () => {
    const winners: unknown[] = [];
    for (const settings of allSettings) {
      const label = JSON.stringify(settings);
      const run = evaluateRun(lab, { settings, guess: null, previous: null })!;
      const expected = expectedRows(settings);
      expect(rightRows(run), label).toEqual(expected);

      const count = Object.values(expected).filter(Boolean).length;
      expect(run.line, label).toMatch(count === 4 ? /^All 4 runs/ : new RegExp(`^${count} of 4 runs`));
      expect(run.goalReached, label).toBe(count === 4);
      if (run.goalReached) winners.push(settings);

      // The money only runs out where there is a budget, and the loop only repeats without one
      const text = [run.why, ...Object.values(run.rows).map((row) => row.text)].join(' ');
      if (!settings.limits.time_money) {
        expect(text, label).not.toMatch(/\$5|money|budget|2 minutes/);
      } else {
        expect(text, label).not.toMatch(/forever, |all night|holds? up|8 minutes/);
      }
      if (settings.limits.max_rounds) {
        expect(text, label).not.toMatch(/checker never|strict checker|40th|round 30/);
      }
      if (settings.limits.max_workers) expect(text, label).not.toMatch(/\b25\b/);
    }
    expect(winners).toEqual([WINNER]);
  });

  it('leaves a single cross when one of the four limits is missing or too tight', () => {
    const almost = [
      { nesting: 'no_end', limits: WINNER.limits },
      { nesting: 'no_helpers', limits: WINNER.limits },
      ...(['max_workers', 'max_rounds', 'time_money'] as const).map((tick) => ({
        nesting: 'three_layers',
        limits: { ...WINNER.limits, [tick]: false },
      })),
    ];
    const crosses = almost.map((settings) => {
      const run = evaluateRun(lab, { settings, guess: null, previous: null })!;
      return Object.entries(rightRows(run)).flatMap(([id, right]) => (right ? [] : [id]));
    });
    expect(crosses).toEqual([
      ['wild_run'],
      ['normal_run'],
      ['wild_run'],
      ['strict_run'],
      ['slow_run'],
    ]);
  });

  it('opens with every limit off and 1 of 4 runs right, and the winner completes the Step', () => {
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      nesting: 'no_end',
      limits: { max_workers: false, max_rounds: false, time_money: false },
    });
    player.act({ type: 'run' }, { guess: 'two_three' });
    expect(rightRows(player.screen.run!)).toEqual({
      normal_run: true,
      slow_run: false,
      strict_run: false,
      wild_run: false,
    });
    expect(player.completed).toBe(false);

    player.act({ type: 'run' }, { settings: WINNER });
    expect(player.screen.run!.goalReached).toBe(true);
    expect(player.completed).toBe(true);
  });
});
