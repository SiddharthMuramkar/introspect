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

/**
 * #271: every combination of the two labs in `ccarp-promise-what-holds` (18 + 8). The seconds of the
 * bike shop's pilot are counted here from 200 replies, so the texts can't drift from the story.
 */

const ASSETS_DIR = 'content/courses/ccar-p/assets/ccarp-explain-and-hand-over';

function readLab(assetId: string) {
  const file = path.resolve(process.cwd(), ASSETS_DIR, `${assetId}.yaml`);
  const asset = WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
  if (asset.widget_kind !== 'what_if_lab') throw new Error(`${assetId} is not a What-if Lab`);
  return asset;
}

describe('ccarp_promise_make_fast_checkable: 2 × 3 × 3 = 18 combinations', () => {
  type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

  const asset = readLab('ccarp_promise_make_fast_checkable');
  const lab = asset.lab as GuessAndRunLab;
  const newPlayer = () => createLabPlayer(asset) as unknown as Player;

  const MOMENTS = ['first', 'whole'] as const;
  const SHARES = ['average', 'most', 'each_one'] as const;
  const SECONDS = { s2: 2, s5: 5, s15: 15 } as const;
  type Limit = keyof typeof SECONDS;

  const times = (groups: Array<[count: number, seconds: number]>) =>
    groups.flatMap(([count, seconds]) => Array<number>(count).fill(seconds));
  /** The pilot: seconds until the first words, and until the whole answer, in 200 replies. */
  const PILOT = {
    first: times([[180, 1.1], [12, 3.5], [6, 8], [1, 16], [1, 19]]),
    whole: times([[4, 1.8], [86, 3.7], [90, 7.4], [12, 13.5], [7, 26], [1, 41]]),
  };
  const average = (list: number[]) => list.reduce((sum, n) => sum + n, 0) / list.length;
  const within = (list: number[], limit: number) => list.filter((n) => n <= limit).length;
  /** Visitors leave when the screen stays empty for about 10 seconds. */
  const PATIENCE = 10;

  const combinations = MOMENTS.flatMap((moment) =>
    SHARES.flatMap((share) =>
      (Object.keys(SECONDS) as Limit[]).map((seconds) => ({ moment, share, seconds }))
    )
  );

  function expectedRows({ moment, share, seconds }: (typeof combinations)[number]) {
    const limit = SECONDS[seconds];
    const list = PILOT[moment];
    const kept = {
      average: average(list) <= limit,
      most: within(list, limit) >= 0.95 * list.length,
      each_one: Math.max(...list) <= limit,
    }[share];
    return { pilot_kept_it: kept, slow_ones_show: share !== 'average', wait_that_matters: limit < PATIENCE };
  }

  it('counts a pilot that fits the numbers in the texts', () => {
    expect(PILOT.first).toHaveLength(200);
    expect(PILOT.whole).toHaveLength(200);
    expect(average(PILOT.first).toFixed(1)).toBe('1.6');
    expect(average(PILOT.whole).toFixed(0)).toBe('7');
    // "1 in 10 visitors waited longer than 2 seconds", "1 in 10 answers took longer than 12 seconds"
    expect(200 - within(PILOT.first, 2)).toBe(20);
    expect(200 - within(PILOT.whole, 12)).toBe(20);
    // "More than half of the answers took longer than 5 seconds"
    expect(200 - within(PILOT.whole, 5)).toBe(110);
    expect(Math.max(...PILOT.first)).toBe(19);
    expect(Math.max(...PILOT.whole)).toBe(41);
  });

  it('opens on the whole answer of every reply within 5 seconds, which the pilot did not keep', () => {
    const player = newPlayer();
    expect(player.draft.settings).toEqual({ moment: 'whole', share: 'each_one', seconds: 's5' });
    expect(player.screen.run).toBeNull();
    player.act({ type: 'run' }, { settings: player.draft.settings, guess: 'guess_three' });
    expect(player.completed).toBe(false);
    expect(player.screen.run!.rows.pilot_kept_it).toMatchObject({ right: false });
    expect(player.screen.run!.rows.pilot_kept_it.text).toContain('41 seconds');

    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(18 + 1);
  });

  it('matches the counted pilot in every combination and reaches the goal in exactly one', () => {
    expect(combinations).toHaveLength(18);
    const goals: typeof combinations = [];
    for (const settings of combinations) {
      const label = JSON.stringify(settings);
      const player = newPlayer();
      player.act({ type: 'run' }, { settings, guess: 'guess_two' });
      const shown = player.screen.run!;
      expect(shown).toEqual(evaluateRun(lab, { settings, guess: 'guess_two', previous: null }));
      expect(player.completed, label).toBe(shown.goalReached);

      const expected = expectedRows(settings);
      for (const [rowId, right] of Object.entries(expected)) {
        const row = shown.rows[rowId];
        expect(row.right, `${label} ${rowId}`).toBe(right);
        expect(row.text, `${label} ${rowId}`).toMatch(right ? /^Yes\. / : /^No\. /);
      }

      const list = PILOT[settings.moment];
      const pilotText = shown.rows.pilot_kept_it.text;
      if (settings.share === 'average') {
        expect(pilotText, label).toContain(settings.moment === 'first' ? '1.6 seconds' : '7 seconds');
      } else if (settings.share === 'most') {
        const limit = SECONDS[settings.seconds];
        expect(pilotText, label).toContain(`within ${limit} seconds`);
        expect(pilotText, label).toContain(`in ${within(list, limit) / 2} of 100 replies`);
      } else {
        expect(pilotText, label).toContain(`after ${Math.max(...list)} seconds`);
      }

      const count = Object.values(expected).filter(Boolean).length;
      expect(shown.line, label).toBe(
        count === 3 ? 'All 3 are OK.' : `${count} of 3 ${count === 1 ? 'is' : 'are'} OK.`
      );
      if (shown.goalReached) goals.push(settings);
    }
    expect(goals).toEqual([{ moment: 'first', share: 'most', seconds: 's5' }]);
  });

  it('never keeps a promise about every reply, at any of the three times', () => {
    for (const settings of combinations.filter(({ share }) => share === 'each_one')) {
      const run = evaluateRun(lab, { settings, guess: 'guess_few', previous: null })!;
      expect(run.rows.pilot_kept_it.right, JSON.stringify(settings)).toBe(false);
    }
  });
});

describe('ccarp_promise_ask_or_change_design: 2 × 2 × 2 = 8 combinations', () => {
  type Player = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
  type Facts = Record<(typeof FACTS)[number], FactState>;

  const FACTS = ['urgent', 'errors', 'model'] as const;
  const LETTERS = ['sign', 'change_design', 'ask', 'do_both'];
  const START: Facts = { urgent: 'start', errors: 'start', model: 'start' };

  const asset = readLab('ccarp_promise_ask_or_change_design');
  const lab = asset.lab as ChangeAFactLab;
  const newPlayer = () => createLabPlayer(asset) as unknown as Player;
  const letterOf = (answerId: string) => 'ABCD'[LETTERS.indexOf(answerId)];

  /** 2 hours need another design, "every complaint" needs another line. The model never decides. */
  function expectedBest({ urgent, errors }: Facts): string {
    if (urgent === 'start') return errors === 'other' ? 'do_both' : 'change_design';
    return errors === 'other' ? 'ask' : 'sign';
  }
  const flip = (facts: Facts, id: (typeof FACTS)[number]): Facts => ({
    ...facts,
    [id]: facts[id] === 'start' ? 'other' : 'start',
  });
  const allCombinations = Array.from({ length: 8 }, (_, bits) =>
    Object.fromEntries(FACTS.map((id, i) => [id, bits & (1 << i) ? 'other' : 'start']))
  ) as Facts[];

  it('gives the best answer of the rule in every combination, with the test result of that model', () => {
    const seen: Record<string, number> = {};
    for (const facts of allCombinations) {
      const label = JSON.stringify(facts);
      const row = findBestAnswer(lab, facts);
      expect(row.best, label).toBe(expectedBest(facts));
      expect(findBestAnswer(lab, flip(facts, 'model')).best, label).toBe(row.best);
      seen[row.best] = (seen[row.best] ?? 0) + 1;
      expect(row.why, label).not.toContain(facts.model === 'start' ? '98 of 100' : '97 of 100');
      if (/stronger model/.test(row.why)) expect(facts.model, label).toBe('other');
    }
    expect(seen).toEqual({ sign: 2, change_design: 2, ask: 2, do_both: 2 });
  });

  it('opens on a change of the design, and only the 2-hour promise solves the first task', () => {
    const player = newPlayer();
    expect(player.completed).toBe(false);
    expect(player.screen.phase).toBe('find');
    expect(player.screen.bestAnswerId).toBe('change_design');
    expect(player.screen.answers.map((answer) => answer.id)).toEqual(LETTERS);
    expect(changeAFactForm.dryRun(lab, newPlayer).problems).toEqual([]);

    for (const sentence of lab.sentences) {
      const clicked = newPlayer();
      clicked.act({ type: 'click_sentence', sentenceId: sentence.id });
      expect(clicked.screen.solved, sentence.id).toBe(sentence.id === 'urgent');
    }
  });

  it('has one solution in each round, and every reply names the answer that is best then', () => {
    let facts = START;
    const targets: string[] = [];
    for (const round of lab.rounds) {
      if (round.type === 'trick') {
        expect(round.switches).toBe('model');
        facts = flip(facts, 'model');
        expect(round.reply).toContain(`${letterOf(expectedBest(facts))} stays the best answer`);
        targets.push('trick');
        continue;
      }
      const solutions = FACTS.filter((id) => expectedBest(flip(facts, id)) === round.target);
      expect(solutions, round.target).toHaveLength(1);
      expect(round.task).toContain(`so that ${letterOf(round.target)} becomes`);
      for (const id of FACTS) {
        const said = /\b([A-D]) (is|becomes|stays) the best answer/.exec(round.replies[id]);
        const best = expectedBest(flip(facts, id));
        expect(said?.[1], `${round.target}/${id}`).toBe(letterOf(best));
        expect(said?.[2] === 'stays', `${round.target}/${id}`).toBe(best === expectedBest(facts));
      }
      facts = flip(facts, solutions[0]);
      targets.push(round.target);
    }
    expect(targets).toEqual(['do_both', 'ask', 'trick', 'sign']);
  });

  it('reaches the free play, where the player shows the same 8 answers', () => {
    const player = newPlayer();
    player.act({ type: 'click_sentence', sentenceId: 'urgent' });
    player.act({ type: 'next' });
    for (const factId of ['errors', 'urgent']) {
      player.act({ type: 'switch_fact', factId, to: 'other' });
      player.act({ type: 'next' });
    }
    player.act({ type: 'pick_answer', answerId: 'ask' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'errors', to: 'start' });
    expect(player.screen.phase).toBe('free');
    expect(player.completed).toBe(true);
    expect(player.screen.summary?.map((entry) => entry.answerId)).toEqual(LETTERS);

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
