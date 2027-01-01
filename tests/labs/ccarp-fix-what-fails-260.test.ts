import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { listCombinations } from '@/lib/labs/shared/settings';
import { findBestAnswer } from '@/lib/labs/what-if-lab/change-a-fact/evaluate';
import { changeAFactForm } from '@/lib/labs/what-if-lab/change-a-fact/server';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/**
 * #260: every combination of the two labs in `ccarp-fix-what-fails` (27 + 16), and every switch the
 * Learner can make in each round of the second one.
 */

const ASSETS_DIR = 'content/courses/ccar-p/assets/ccarp-model-and-request';

function readAsset(assetId: string) {
  const file = path.resolve(process.cwd(), ASSETS_DIR, `${assetId}.yaml`);
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

describe('ccarp_fix_settle_lab: 3 × 3 × 3 = 27 combinations', () => {
  type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

  /** What each setting breaks, and why: it leaves something open, or it is too tight. */
  const SETTINGS = {
    scope: {
      nothing: { kind: 'open', breaks: ['rival_pool'] },
      whole_visit: { kind: 'fits', breaks: [] },
      hours_prices: { kind: 'tight', breaks: ['book_course'] },
    },
    format: {
      nothing: { kind: 'open', breaks: ['open_week'] },
      three_points: { kind: 'tight', breaks: ['day_ticket', 'book_course'] },
      by_kind: { kind: 'fits', breaks: [] },
    },
    unusual: {
      front_desk: { kind: 'fits', breaks: [] },
      nothing: { kind: 'open', breaks: ['inhaler'] },
      decline: { kind: 'tight', breaks: ['inhaler'] },
    },
  } as const;
  const ROWS = ['rival_pool', 'open_week', 'day_ticket', 'book_course', 'inhaler'];
  const COUNT_WORDS = ['None', 'One', 'Two', 'Three', 'Four', 'All five'];

  function open() {
    const asset = readAsset('ccarp_fix_settle_lab');
    if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
      throw new Error('Expected a guess_and_run lab');
    }
    return { lab: asset.lab, newPlayer: () => createLabPlayer(asset) as unknown as Player };
  }

  function run(settings: Record<string, string>) {
    const { lab, newPlayer } = open();
    const player = newPlayer();
    player.act({ type: 'run' }, { settings, guess: 'three_four' });
    const shown = player.screen.run!;
    expect(shown).toEqual(evaluateRun(lab, { settings, guess: 'three_four', previous: null }));
    expect(player.completed).toBe(shown.goalReached);
    return shown;
  }

  it('opens on a prompt that settles nothing, with two good replies', () => {
    const { lab, newPlayer } = open();
    const player = newPlayer();
    const start = { scope: 'nothing', format: 'nothing', unusual: 'nothing' };
    expect(player.draft.settings).toEqual(start);
    expect(player.screen.run).toBeNull();
    const { rows } = run(start);
    expect(ROWS.filter((id) => rows[id].right)).toEqual(['day_ticket', 'book_course']);
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
  });

  it('shows the right rows, number and reason in every combination, and one gets all five', () => {
    const combinations = listCombinations(
      Object.entries(SETTINGS).map(([id, options]): [string, string[]] => [id, Object.keys(options)])
    );
    expect(combinations).toHaveLength(27);
    const goals: unknown[] = [];
    for (const settings of combinations) {
      const label = JSON.stringify(settings);
      const chosen = Object.entries(SETTINGS).map(
        ([id, options]) =>
          (options as Record<string, { kind: string; breaks: readonly string[] }>)[settings[id]]
      );
      const broken = new Set(chosen.flatMap((c) => c.breaks));
      const openCount = chosen.filter((c) => c.kind === 'open').length;
      const tightCount = chosen.filter((c) => c.kind === 'tight').length;
      const { rows, line, why, goalReached } = run(settings);

      for (const id of ROWS) expect(rows[id].right, `${label} ${id}`).toBe(!broken.has(id));
      expect(line.startsWith(`${COUNT_WORDS[5 - broken.size]} `), label).toBe(true);
      expect(goalReached, label).toBe(broken.size === 0);
      if (goalReached) goals.push(settings);

      // The reason names how many rules are too tight and whether something is left open.
      expect(/\btoo tight\b/.test(why), label).toBe(tightCount > 0);
      if (tightCount > 0) {
        expect(why, label).toMatch(
          [/^One rule is/, /^Two rules are/, /^All three rules are/][tightCount - 1]
        );
      }
      const saysOpen =
        /\b(is|are) open\b|the prompt says nothing|the prompt doesn't say what it covers/;
      expect(saysOpen.test(why), label).toBe(openCount > 0);
      if (openCount > 1) expect(why, label).toMatch(/Two things are open|All three things are open/);
    }
    expect(goals).toEqual([{ scope: 'whole_visit', format: 'by_kind', unusual: 'front_desk' }]);
  });

  it('has a tight setting in each control that repairs its bad reply', () => {
    expect(
      run({ scope: 'hours_prices', format: 'nothing', unusual: 'nothing' }).rows.rival_pool.right
    ).toBe(true);
    expect(
      run({ scope: 'nothing', format: 'three_points', unusual: 'nothing' }).rows.open_week.right
    ).toBe(true);
    expect(
      run({ scope: 'nothing', format: 'nothing', unusual: 'decline' }).rows.inhaler.text
    ).toMatch(/^Claude declines\./);
  });
});

describe('ccarp_fix_match_lab: 2^4 = 16 combinations', () => {
  type Player = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
  type Facts = Record<string, FactState>;
  const FACT_IDS = ['json_form', 'urgent_word', 'totals', 'capitals'];
  const DECIDES = 'urgent_word';
  const LETTERS: Record<string, string> = {
    raise_effort: 'A',
    write_rule: 'B',
    add_examples: 'C',
    add_schema: 'D',
  };

  function open() {
    const asset = readAsset('ccarp_fix_match_lab');
    if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
      throw new Error('Expected a change_a_fact lab');
    }
    return { lab: asset.lab, newPlayer: () => createLabPlayer(asset) as unknown as Player };
  }

  /** The rule of the Step: lost orders, then the undefined word, then wrong totals, then the notes. */
  function expectedBest(facts: Facts): string {
    if (facts.json_form === 'other') return 'add_schema';
    if (facts.urgent_word === 'start') return 'write_rule';
    return facts.totals === 'other' ? 'raise_effort' : 'add_examples';
  }

  const states = (screen: ChangeAFactScreen): Facts =>
    Object.fromEntries(Object.entries(screen.facts!).map(([id, fact]) => [id, fact.state]));
  const flip = (state: FactState): FactState => (state === 'start' ? 'other' : 'start');

  it('follows the rule in every combination, and capital letters never change the answer', () => {
    const { lab, newPlayer } = open();
    expect(lab.answers.map((a) => a.id)).toEqual(Object.keys(LETTERS));
    const combinations = listCombinations(
      FACT_IDS.map((id): [string, string[]] => [id, ['start', 'other']])
    ) as Facts[];
    expect(combinations).toHaveLength(16);
    const counts: Record<string, number> = {};
    for (const facts of combinations) {
      const { best } = findBestAnswer(lab, facts);
      expect(best, JSON.stringify(facts)).toBe(expectedBest(facts));
      expect(findBestAnswer(lab, { ...facts, capitals: flip(facts.capitals) }).best).toBe(best);
      counts[best] = (counts[best] ?? 0) + 1;
    }
    expect(counts).toEqual({ add_schema: 8, write_rule: 4, raise_effort: 2, add_examples: 2 });
    expect(changeAFactForm.dryRun(lab, newPlayer).problems).toEqual([]);
  });

  /** The right switch in the last round goes straight to the free play. */
  const isSolved = (screen: ChangeAFactScreen) => screen.solved || screen.phase === 'free';

  /** Plays every round up to `stopAt` in the right way. */
  function playTo(stopAt: number): Player {
    const { lab, newPlayer } = open();
    const player = newPlayer();
    player.act({ type: 'click_sentence', sentenceId: DECIDES });
    player.act({ type: 'next' });
    for (let i = 0; i < stopAt; i += 1) {
      const round = lab.rounds[i];
      if (round.type === 'trick') {
        player.act({ type: 'pick_answer', answerId: expectedBest(states(player.screen)) });
      } else {
        const now = states(player.screen);
        const solving = FACT_IDS.find(
          (id) => expectedBest({ ...now, [id]: flip(now[id]) }) === round.target
        )!;
        player.act({ type: 'switch_fact', factId: solving, to: flip(now[solving]) });
      }
      expect(isSolved(player.screen), `round ${i}`).toBe(true);
      if (i < lab.rounds.length - 1) player.act({ type: 'next' });
    }
    return player;
  }

  it('opens on B, and only the sentence about "urgent" decides', () => {
    const { lab, newPlayer } = open();
    const player = newPlayer();
    expect(player.screen.bestAnswerId).toBe('write_rule');
    for (const { id } of lab.sentences.filter((s) => s.id !== DECIDES)) {
      player.act({ type: 'click_sentence', sentenceId: id });
      expect(player.screen.solved, id).toBe(false);
    }
    player.act({ type: 'click_sentence', sentenceId: DECIDES });
    expect(player.screen.solved).toBe(true);
  });

  it('names the right letter in the reply to every possible switch, with one solution per round', () => {
    const { lab } = open();
    expect(lab.rounds.map((r) => (r.type === 'switch' ? LETTERS[r.target] : r.switches))).toEqual([
      'C',
      'A',
      'capitals',
      'D',
    ]);
    lab.rounds.forEach((round, i) => {
      if (round.type === 'trick') {
        const best = expectedBest(states(playTo(i).screen));
        expect(best).toBe('raise_effort');
        expect(round.reply).toMatch(new RegExp(`^${LETTERS[best]} stays the best answer`));
        for (const { id } of lab.answers) {
          const picker = playTo(i);
          picker.act({ type: 'pick_answer', answerId: id });
          expect(picker.screen.reply, id).toEqual({
            tone: id === best ? 'right' : 'wrong',
            text: round.reply,
          });
          expect(picker.screen.bestAnswerId, id).toBe(best);
        }
        return;
      }
      const solving: string[] = [];
      for (const factId of FACT_IDS) {
        const player = playTo(i);
        const before = states(player.screen);
        const oldBest = expectedBest(before);
        const newBest = expectedBest({ ...before, [factId]: flip(before[factId]) });
        player.act({ type: 'switch_fact', factId, to: flip(before[factId]) });
        const label = `round ${i}, ${factId}`;
        expect(player.screen.bestAnswerId, label).toBe(newBest);
        expect(player.screen.reply!.text, label).toBe(round.replies[factId]);
        const letters = [
          ...round.replies[factId].matchAll(/\b([ABCD])(?=\)| is\b| becomes\b| stays\b)/g),
        ].map((m) => m[1]);
        expect(letters, label).toEqual([LETTERS[newBest]]);
        expect(/ stays the best answer/.test(round.replies[factId]), label).toBe(newBest === oldBest);
        if (isSolved(player.screen)) solving.push(factId);
      }
      expect(solving, `round ${i}`).toHaveLength(1);
    });
  });

  it('ends with the list of all four fixes', () => {
    const { lab } = open();
    const player = playTo(lab.rounds.length);
    expect(player.completed).toBe(true);
    expect(player.screen.phase).toBe('free');
    expect(player.screen.summary!.map((s) => s.answerId)).toEqual(Object.keys(LETTERS));
  });
});
