/** #289: every combination of the three labs, and each option of the check, against the rules of the Steps. */
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import {
  listCombinations,
  settingsForValues,
  startSettings,
  variableDomains,
  type LabValues,
} from '@/lib/labs/shared/settings';
import type { ChangeAFactLab } from '@/lib/labs/what-if-lab/change-a-fact/schema';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { LabAsset } from './lab-samples';

const ASSET_DIR = path.resolve(
  process.cwd(),
  'content/courses/ccdv-p/assets/ccdvp-coding-fleets'
);

function readAsset(assetId: string): WidgetAssetDocument {
  return WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(path.join(ASSET_DIR, `${assetId}.yaml`), 'utf8'))
  );
}

describe('Step 2, own folder: all 16 combinations (#289)', () => {
  const asset = readAsset('ccdvp_split_own_folder');
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('Step 2 is not a guess_and_run lab');
  }
  const { lab } = asset;

  /** Folders stop overwriting. The start point, the owner of shared files and the merge order do the rest. */
  const truth = (v: LabValues) => {
    const worktrees = v.place === 'worktrees';
    return {
      no_overwrite: worktrees,
      // Without a worktree, all agents work in the folder that has the commit.
      has_commit: !worktrees || v.base === 'own',
      no_clash: v.shared === 'one',
      app_passes: worktrees && v.landing === 'in_turn',
    };
  };
  const run = (values: LabValues) =>
    evaluateRun(lab, {
      settings: settingsForValues(lab.controls, values),
      guess: null,
      previous: null,
    })!;
  const rightRows = (values: LabValues) =>
    Object.fromEntries(Object.entries(run(values).rows).map(([id, row]) => [id, row.right]));
  const combinations = listCombinations(variableDomains(lab.controls));

  it('passes the dry run and has 16 combinations', () => {
    expect(runWidgetAssetQaDryRun(asset)).toMatchObject({ ok: true });
    expect(combinations).toHaveLength(16);
  });

  it.each(combinations.map((values) => [Object.values(values).join(' '), values] as const))(
    '%s',
    (_name, values) => {
      const result = run(values);
      expect(rightRows(values)).toEqual(truth(values));
      const count = Object.values(truth(values)).filter(Boolean).length;
      expect(result.line).toBe(
        count === 4 ? 'All 4 go right.' : `${count} of 4 ${count === 1 ? 'goes' : 'go'} right.`
      );
      expect(result.goalReached).toBe(count === 4);
    }
  );

  it('has one winner, and opens in one folder with one row right', () => {
    expect(combinations.filter((values) => run(values).goalReached)).toEqual([
      { place: 'worktrees', base: 'own', shared: 'one', landing: 'in_turn' },
    ]);
    const player = createLabPlayer(asset);
    expect((player.draft as { settings: unknown }).settings).toEqual(startSettings(lab.controls));
    const opening = { place: 'one_folder', base: 'server', shared: 'every', landing: 'alone' };
    expect(settingsForValues(lab.controls, opening)).toEqual(startSettings(lab.controls));
    expect(rightRows(opening)).toEqual({
      no_overwrite: false,
      has_commit: true,
      no_clash: false,
      app_passes: false,
    });
  });

  it('the move to worktrees alone repairs one row and breaks another one', () => {
    expect(
      rightRows({ place: 'worktrees', base: 'server', shared: 'every', landing: 'alone' })
    ).toEqual({ no_overwrite: true, has_commit: false, no_clash: false, app_passes: false });
  });
});

type Facts = Record<string, FactState>;
const STATES: FactState[] = ['start', 'other'];
const flip = (state: FactState): FactState => (state === 'start' ? 'other' : 'start');

interface FactLabCase {
  assetId: string;
  factIds: readonly string[];
  /** The questions of the Step, in their order. */
  best: (facts: Facts) => string;
  openingBest: string;
  decidingSentence: string;
  /** Changes nothing in any combination. */
  trickFact: string;
  rounds: ReadonlyArray<{ solve: string; target: string }>;
  counts: Record<string, number>;
  why: Record<string, RegExp>;
}

const FACT_LABS: FactLabCase[] = [
  {
    assetId: 'ccdvp_split_pieces_stand_alone',
    factIds: ['screens', 'helper', 'side_by_side', 'findings'],
    best: (f) => {
      if (f.side_by_side === 'other') return 'one_agent';
      if (f.helper === 'start') return 'helper_first';
      return f.findings === 'other' ? 'talking_team' : 'hand_out';
    },
    openingBest: 'helper_first',
    decidingSentence: 'helper',
    trickFact: 'screens',
    rounds: [
      { solve: 'helper', target: 'hand_out' },
      { solve: 'screens', target: 'hand_out' },
      { solve: 'findings', target: 'talking_team' },
      { solve: 'side_by_side', target: 'one_agent' },
    ],
    counts: { one_agent: 8, helper_first: 4, hand_out: 2, talking_team: 2 },
    why: {
      one_agent: /half-changed app doesn't run/,
      helper_first: /isn't (there|in `main`)/,
      hand_out: /no agent waits/,
      talking_team: /tell each other/,
    },
  },
  {
    assetId: 'ccdvp_split_one_run_or_all',
    factIds: ['computers', 'stopped', 'one_file', 'error'],
    best: (f) => {
      if (f.stopped === 'other') return 'repair_run';
      if (f.one_file === 'other') return 'cut_again';
      return f.error === 'start' ? 'fewer' : 'repair_setup';
    },
    openingBest: 'fewer',
    decidingSentence: 'error',
    trickFact: 'computers',
    rounds: [
      { solve: 'error', target: 'repair_setup' },
      { solve: 'computers', target: 'repair_setup' },
      { solve: 'one_file', target: 'cut_again' },
      { solve: 'stopped', target: 'repair_run' },
    ],
    counts: { repair_run: 8, cut_again: 4, fewer: 2, repair_setup: 2 },
    why: {
      repair_run: /needs no repair of agents/,
      cut_again: /18 branches change one file/,
      fewer: /one limit per minute/,
      repair_setup: /try one agent, then start the rest/,
    },
  },
];

describe.each(FACT_LABS)('$assetId: all 16 combinations (#289)', (spec) => {
  const asset = readAsset(spec.assetId) as LabAsset;
  const lab = asset.lab as ChangeAFactLab;
  const combinations = spec.factIds.reduce<Facts[]>(
    (all, id) => all.flatMap((facts) => STATES.map((state) => ({ ...facts, [id]: state }))),
    [{}]
  );
  const play = () =>
    createLabPlayer(asset) as unknown as LabPlayer<
      ChangeAFactScreen,
      ChangeAFactDraft,
      ChangeAFactAction
    >;
  const letterOf = (answerId: string) => 'ABCD'[lab.answers.findIndex((a) => a.id === answerId)];

  /** Plays the first task and the rounds before `round`, and returns the facts at that point. */
  function playTo(player: ReturnType<typeof play>, round: number): Facts {
    const facts: Facts = Object.fromEntries(spec.factIds.map((id) => [id, 'start']));
    player.act({ type: 'click_sentence', sentenceId: spec.decidingSentence });
    player.act({ type: 'next' });
    for (const { solve, target } of spec.rounds.slice(0, round)) {
      facts[solve] = flip(facts[solve]);
      if (solve === spec.trickFact) player.act({ type: 'pick_answer', answerId: target });
      else player.act({ type: 'switch_fact', factId: solve, to: facts[solve] });
      if (player.screen.phase !== 'free') player.act({ type: 'next' });
    }
    return facts;
  }

  it('passes the dry run and opens unsolved', () => {
    expect(runWidgetAssetQaDryRun(asset as unknown as WidgetAssetDocument)).toMatchObject({
      ok: true,
    });
    const { screen, completed } = play();
    expect(completed).toBe(false);
    expect(screen.phase).toBe('find');
    expect(screen.solved).toBe(false);
    expect(screen.bestAnswerId).toBe(spec.openingBest);
    expect(lab.sentences.filter((s) => s.other).map((s) => s.id).sort()).toEqual(
      [...spec.factIds].sort()
    );
  });

  it.each(lab.sentences.map((s) => [s.id] as const))('first task: clicking "%s"', (sentenceId) => {
    const player = play();
    player.act({ type: 'click_sentence', sentenceId });
    const right = sentenceId === spec.decidingSentence;
    expect(player.screen.solved).toBe(right);
    expect(player.screen.reply?.tone).toBe(right ? 'right' : 'wrong');
  });

  it.each(spec.rounds.map((r, i) => [i + 1, r.solve, r.target] as const))(
    'round %i: only "%s" leads to %s',
    (number, solve, target) => {
      const round = lab.rounds[number - 1];
      if (round.type === 'trick') {
        expect(round.switches).toBe(solve);
        expect(round.reply).toMatch(new RegExp(`\\b${letterOf(target)} stays best`));
        for (const answer of lab.answers) {
          const player = play();
          playTo(player, number - 1);
          player.act({ type: 'pick_answer', answerId: answer.id });
          expect(player.screen.reply?.tone).toBe(answer.id === target ? 'right' : 'wrong');
        }
        return;
      }
      expect(round.target).toBe(target);
      for (const factId of spec.factIds) {
        const player = play();
        const facts = playTo(player, number - 1);
        const before = spec.best(facts);
        facts[factId] = flip(facts[factId]);
        player.act({ type: 'switch_fact', factId, to: facts[factId] });
        const best = spec.best(facts);
        expect(player.screen.bestAnswerId, factId).toBe(best);
        expect(player.completed || player.screen.solved, factId).toBe(factId === solve);
        // The reply names the letter of the best answer, and says "stays" only when nothing moved.
        const reply = round.replies[factId];
        expect(reply, factId).toMatch(
          new RegExp(`\\b${letterOf(best)} ${best === before ? 'stays' : 'is'} best`)
        );
        expect(player.screen.reply?.text, factId).toBe(reply);
      }
    }
  );

  it('gives each answer its number of combinations', () => {
    const counts: Record<string, number> = {};
    for (const facts of combinations) {
      counts[spec.best(facts)] = (counts[spec.best(facts)] ?? 0) + 1;
      expect(spec.best({ ...facts, [spec.trickFact]: flip(facts[spec.trickFact]) })).toBe(
        spec.best(facts)
      );
    }
    expect(counts).toEqual(spec.counts);
  });

  it.each(combinations.map((facts) => [Object.values(facts).join(' '), facts] as const))(
    'facts in order: %s',
    (_name, wanted) => {
      const player = play();
      const facts = playTo(player, spec.rounds.length);
      expect(player.screen.phase).toBe('free');
      expect(player.completed).toBe(true);

      // End with a switch, so that the last reply belongs to the wanted facts.
      const last = spec.trickFact;
      if (facts[last] === wanted[last]) {
        player.act({ type: 'switch_fact', factId: last, to: flip(wanted[last]) });
      }
      for (const factId of [...spec.factIds.filter((id) => id !== last), last]) {
        if (factId !== last && facts[factId] === wanted[factId]) continue;
        player.act({ type: 'switch_fact', factId, to: wanted[factId] });
      }
      const best = spec.best(wanted);
      expect(player.screen.bestAnswerId).toBe(best);
      expect(player.screen.reply?.text).toMatch(spec.why[best]);
      for (const factId of spec.factIds) {
        expect(player.screen.facts?.[factId].state).toBe(wanted[factId]);
      }
    }
  );
});

describe('Step 3 and the quiz (#289)', () => {
  const check = (assetId: string) => {
    const asset = readAsset(assetId);
    if (asset.widget_kind !== 'concept_check') throw new Error(`${assetId} is not a check`);
    const right = asset.server_only.correct_option_ids;
    return {
      asset,
      right: asset.options.filter((o) => right.includes(o.option_id)).map((o) => o.label),
      wrong: asset.options.filter((o) => !right.includes(o.option_id)).map((o) => o.label),
    };
  };

  it('Step 3: one way keeps both rules and tests them together', () => {
    const { asset, right, wrong } = check('ccdvp_split_settle_a_clash');
    expect(runWidgetAssetQaDryRun(asset)).toMatchObject({ ok: true });
    expect(asset.check_kind).toBe('single_choice');
    expect(right).toEqual(['Write one `total()` for both rules, and test an order with both']);
    expect(wrong).toHaveLength(3);
  });

  it.each([1, 2, 3])('question %i: its twin turns a wrong answer into a right one', (number) => {
    const quiz = check(`ccdvp_split_quiz_${number}`);
    const twin = check(`ccdvp_split_quiz_${number}_twin`);
    expect(twin.asset.twin_of_asset_id).toBe(quiz.asset.asset_id);
    expect(quiz.right).toHaveLength(number === 2 ? 2 : 1);
    expect(quiz.asset.pick_count).toBe(number === 2 ? 2 : undefined);
    // A twin is always a single choice, also when its question asks for two answers.
    expect(twin.right).toHaveLength(1);
    expect(twin.right.some((label) => quiz.wrong.includes(label))).toBe(true);
    for (const { asset } of [quiz, twin]) {
      expect(runWidgetAssetQaDryRun(asset)).toMatchObject({ ok: true });
      expect(Object.keys(asset.server_only.per_option_rationales).sort()).toEqual(
        asset.options.map((o) => o.option_id).sort()
      );
    }
  });
});
