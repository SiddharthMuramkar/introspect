import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type { LabSettings } from '@/lib/labs/shared/settings';
import type { ChangeAFactLab } from '@/lib/labs/what-if-lab/change-a-fact/schema';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import type { LabAsset } from './lab-samples';

/** Lesson `ccdvp-find-the-first-wrong-step` (#286): every combination of its two labs. */

const ASSETS = 'content/courses/ccdv-p/assets/ccdvp-incidents';
const readAsset = (assetId: string) =>
  WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(path.resolve(process.cwd(), ASSETS, `${assetId}.yaml`), 'utf8'))
  ) as LabAsset;

describe('Step 1, $6 on the sign, $4 in the app: all 16 combinations', () => {
  const ASSET = readAsset('ccdvp_first_wrong_log_line');
  const LAB = ASSET.lab as ChangeAFactLab;

  const FACT_IDS = ['table', 'tool', 'harness', 'claude'] as const;
  type Facts = Record<(typeof FACT_IDS)[number], FactState>;
  const STATES: FactState[] = ['start', 'other'];
  const COMBINATIONS: Facts[] = STATES.flatMap((table) =>
    STATES.flatMap((tool) =>
      STATES.flatMap((harness) => STATES.map((claude) => ({ table, tool, harness, claude })))
    )
  );

  /** At the start each line is wrong. The first wrong line decides, and line 4 is wrong with both models. */
  function firstWrongLine(facts: Facts): string {
    if (facts.table === 'start') return 'new_table';
    if (facts.tool === 'start') return 'repair_tool';
    if (facts.harness === 'start') return 'repair_harness';
    return 'change_prompt';
  }

  const WHY: Record<string, RegExp> = {
    new_table: /^In the table from 2024, Zone C costs \$4\./,
    repair_tool: /the tool stopped after page 1/,
    repair_harness: /your harness sent a saved result from September/,
    change_prompt: /^\$6 was in the request, and Claude wrote \$4\./,
  };

  const ROUNDS = [
    { solve: 'table', target: 'repair_tool' },
    { solve: 'claude', target: 'repair_tool' },
    { solve: 'tool', target: 'repair_harness' },
    { solve: 'harness', target: 'change_prompt' },
  ] as const;

  const flip = (state: FactState): FactState => (state === 'start' ? 'other' : 'start');
  const letterOf = (answerId: string) => 'ABCD'[LAB.answers.findIndex((a) => a.id === answerId)];
  const play = () =>
    createLabPlayer(ASSET) as unknown as LabPlayer<
      ChangeAFactScreen,
      ChangeAFactDraft,
      ChangeAFactAction
    >;

  /** Plays the first task and the rounds before `round`, and returns the facts at that point. */
  function playTo(player: ReturnType<typeof play>, round: number): Facts {
    const facts: Facts = { table: 'start', tool: 'start', harness: 'start', claude: 'start' };
    player.act({ type: 'click_sentence', sentenceId: 'table' });
    player.act({ type: 'next' });
    for (const [index, { solve, target }] of ROUNDS.slice(0, round).entries()) {
      facts[solve] = flip(facts[solve]);
      if (LAB.rounds[index].type === 'trick') player.act({ type: 'pick_answer', answerId: target });
      else player.act({ type: 'switch_fact', factId: solve, to: facts[solve] });
      if (player.screen.phase !== 'free') player.act({ type: 'next' });
    }
    return facts;
  }

  it('opens unsolved on the old price table, with four answers in the order of the log', () => {
    const { screen, completed } = play();
    expect(completed).toBe(false);
    expect(screen.phase).toBe('find');
    expect(screen.solved).toBe(false);
    expect(screen.bestAnswerId).toBe('new_table');
    expect(screen.answers.map((a) => a.id)).toEqual([
      'new_table',
      'repair_tool',
      'repair_harness',
      'change_prompt',
    ]);
  });

  it.each(LAB.sentences.map((s) => [s.id] as const))('first task: clicking "%s"', (sentenceId) => {
    const player = play();
    player.act({ type: 'click_sentence', sentenceId });
    expect(player.screen.solved).toBe(sentenceId === 'table');
    expect(player.screen.reply?.tone).toBe(sentenceId === 'table' ? 'right' : 'wrong');
  });

  it.each(ROUNDS.map((r, i) => [i + 1, r.solve, r.target] as const))(
    'round %i: only "%s" leads to %s',
    (number, solve, target) => {
      const round = LAB.rounds[number - 1];
      if (round.type === 'trick') {
        expect(round.switches).toBe(solve);
        for (const answer of LAB.answers) {
          const player = play();
          playTo(player, number - 1);
          player.act({ type: 'pick_answer', answerId: answer.id });
          expect(player.screen.reply?.tone).toBe(answer.id === target ? 'right' : 'wrong');
        }
        return;
      }
      expect(round.target).toBe(target);
      for (const factId of FACT_IDS) {
        const player = play();
        const facts = playTo(player, number - 1);
        facts[factId] = flip(facts[factId]);
        player.act({ type: 'switch_fact', factId, to: facts[factId] });
        const best = firstWrongLine(facts);
        expect(player.screen.bestAnswerId, factId).toBe(best);
        expect(player.completed || player.screen.solved, factId).toBe(factId === solve);
        // The reply names the letter of the answer that is best now.
        expect(round.replies[factId], factId).toMatch(new RegExp(`\\b${letterOf(best)}\\b`));
        expect(player.screen.reply?.text, factId).toBe(round.replies[factId]);
      }
    }
  );

  it('gives each answer its combinations: 8, 4, 2 and 2', () => {
    const counts: Record<string, number> = {};
    for (const facts of COMBINATIONS) {
      counts[firstWrongLine(facts)] = (counts[firstWrongLine(facts)] ?? 0) + 1;
    }
    expect(counts).toEqual({ new_table: 8, repair_tool: 4, repair_harness: 2, change_prompt: 2 });
  });

  it.each(COMBINATIONS.map((facts) => [Object.values(facts).join(' '), facts] as const))(
    'table, tool, harness, claude: %s',
    (_name, wanted) => {
      const player = play();
      const facts = playTo(player, ROUNDS.length);
      expect(player.screen.phase).toBe('free');
      expect(player.completed).toBe(true);

      // End with a switch of line 4, so that the last reply belongs to the wanted facts.
      player.act({ type: 'switch_fact', factId: 'claude', to: flip(wanted.claude) });
      for (const factId of FACT_IDS) {
        if (factId !== 'claude' && facts[factId] === wanted[factId]) continue;
        player.act({ type: 'switch_fact', factId, to: wanted[factId] });
      }
      const best = firstWrongLine(wanted);
      expect(player.screen.bestAnswerId).toBe(best);
      expect(player.screen.reply?.text).toMatch(WHY[best]);
      for (const factId of FACT_IDS) {
        expect(player.screen.facts?.[factId].state).toBe(wanted[factId]);
      }
    }
  );
});

describe('Step 4, a price that is sometimes wrong: 2 × 2 × 2 = 8 combinations', () => {
  const ASSET = readAsset('ccdvp_first_wrong_repeat_lab');
  const LAB = ASSET.lab as GuessAndRunLab;

  /** The story: ten servers in turn, and only server 7 has the price table of 2024. */
  const SERVERS = 10;
  const BAD_SERVER = 7;
  const serverOf = (run: number) => (run % SERVERS) + 1;
  const wrongIn = (runs: number) =>
    Array.from({ length: runs }, (_, run) => serverOf(run)).filter((s) => s === BAD_SERVER).length;

  const play = () =>
    createLabPlayer(ASSET) as unknown as LabPlayer<
      GuessAndRunScreen,
      GuessAndRunDraft,
      GuessAndRunAction
    >;

  /** Runs one combination directly and through the player, which must agree. */
  function run(settings: LabSettings, guess: string) {
    const player = play();
    player.act({ type: 'run' }, { settings, guess });
    const shown = player.screen.run!;
    expect(shown).toEqual(evaluateRun(LAB, { settings, guess, previous: null }));
    expect(player.completed).toBe(shown.goalReached);
    return shown;
  }

  const COMBINATIONS = ['once', 'twenty'].flatMap((runs) =>
    ['nothing', 'fixed'].flatMap((same) =>
      ['one_failed', 'side_by_side'].map((compare) => ({ runs, same, compare }))
    )
  );

  it('opens on one good run that looks fine and proves nothing', () => {
    const { settings } = play().draft;
    expect(settings).toEqual({ runs: 'once', same: 'nothing', compare: 'one_failed' });
    const shown = run(settings, 'looks_fine');
    expect(Object.values(shown.rows).map((r) => r.right)).toEqual([false, false, false]);
    expect(shown.rows.how_often.text).toBe('1 run, and it says $6. It looks as if nothing is wrong.');
  });

  it.each(COMBINATIONS.map((c) => [Object.values(c).join(' + '), c] as const))(
    '%s',
    (_name, settings) => {
      const shown = run(settings, 'no_cause');
      const text = Object.fromEntries(Object.entries(shown.rows).map(([id, r]) => [id, r.text]));
      const right = Object.fromEntries(Object.entries(shown.rows).map(([id, r]) => [id, r.right]));

      const equalRuns = settings.runs === 'twenty' && settings.same === 'fixed';
      const solved = equalRuns && settings.compare === 'side_by_side';
      expect(right).toEqual({
        how_often: equalRuns,
        what_is_shared: solved,
        repair_holds: solved,
      });
      expect(shown.goalReached).toBe(solved);

      const count = Object.values(right).filter(Boolean).length;
      const words = ['None of the three rows is', 'One of the three rows is', '', 'All three rows are'];
      expect(shown.line).toBe(`${words[count]} right.`);

      if (equalRuns) expect(text.how_often).toContain(`${wrongIn(20)} of 20 runs say $4`);
      if (solved) {
        expect(text.what_is_shared).toBe(
          `Both failed runs went to server ${BAD_SERVER}. None of the ${20 - wrongIn(20)} good runs did.`
        );
        expect(text.repair_holds).toContain(`server ${BAD_SERVER}`);
        expect(shown.why).toContain('ten servers');
        expect(shown.note).toMatch(/ordinary variation/);
      } else {
        // Nobody knows the cause, so the fault comes back, and no text names it.
        expect(text.repair_holds).toMatch(/about one driver in ten sees \$4\.$/);
        expect(shown.why).not.toMatch(/server/i);
        expect(shown.note).toBeNull();
      }
    }
  );

  it('reaches the goal in exactly one combination', () => {
    const goals = COMBINATIONS.filter((c) => run(c, 'cause_found').goalReached);
    expect(goals).toEqual([{ runs: 'twenty', same: 'fixed', compare: 'side_by_side' }]);
  });
});
