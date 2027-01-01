import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type { LabSettings } from '@/lib/labs/shared/settings';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/**
 * #277: all 3 × 2 × 3 = 18 combinations of the lab in `ccdvp-measure-live-quality`. Counts, gaps and
 * luck are calculated here, so the lab's texts can't drift from the numbers. The Steps around it use
 * example numbers too, which are calculated below.
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSETS_DIR = 'content/courses/ccdv-p/assets/ccdvp-evaluation';

function load(assetId: string) {
  const file = path.resolve(process.cwd(), ASSETS_DIR, `${assetId}.yaml`);
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

function openLab() {
  const asset = load('ccdvp_live_quality_split_lab');
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('not a guess_and_run lab');
  }
  const newPlayer = () => createLabPlayer(asset) as unknown as Player;
  return { lab: asset.lab as GuessAndRunLab, newPlayer };
}

/** Runs one combination directly and through the player, which must agree. */
function run(settings: LabSettings, guess = 'better') {
  const { lab, newPlayer } = openLab();
  const player = newPlayer();
  player.act({ type: 'run' }, { settings, guess });
  const shown = player.screen.run!;
  expect(shown).toEqual(evaluateRun(lab, { settings, guess, previous: null }));
  expect(player.completed).toBe(shown.goalReached);
  return shown;
}

const SPLITS = ['in_turn', 'message', 'customer'] as const;
const DAYS = { one_day: 200, two_weeks: 2800 } as const;
const NUMBERS = ['thumbs', 'solved', 'solved_limits'] as const;

/** Customers that count for the old (a) and the new prompt (b), out of `each`. */
function counts(split: string, days: string, number: string, each: number) {
  if (number === 'thumbs') return days === 'one_day' ? { a: 2, b: 3 } : { a: 35, b: 38 };
  // The bank's app was broken for a day in the week with the old prompt
  const oldShare = split === 'in_turn' && days === 'two_weeks' ? 0.55 : 0.6;
  return { a: Math.round(oldShare * each), b: Math.round(0.66 * each) };
}

/** The gap in standard errors: above 2, it's hardly luck. */
function gapInStandardErrors(a: number, b: number, each: number) {
  return (b - a) / Math.sqrt((a * (1 - a) + b * (1 - b)) / each);
}

describe('ccdvp_live_quality_split_lab: 3 × 2 × 3 = 18 combinations', () => {
  it('opens on last week against this week, which looks good and fails, and passes the dry run', () => {
    const { lab, newPlayer } = openLab();
    const player = newPlayer();
    expect(player.draft.settings).toEqual({ who: 'in_turn', days: 'two_weeks', decides: 'solved' });
    expect(player.screen.run).toBeNull();
    const shown = run(player.draft.settings);
    expect(shown.goalReached).toBe(false);
    expect(shown.rows.fair.right).toBe(false);
    expect(shown.rows.luck.right).toBe(true);

    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(18 + 1);
  });

  it('matches the calculated counts everywhere and reaches the goal in exactly one test', () => {
    const goals: LabSettings[] = [];
    let count = 0;
    for (const who of SPLITS) {
      for (const [days, customers] of Object.entries(DAYS)) {
        for (const decides of NUMBERS) {
          count += 1;
          const settings = { who, days, decides };
          const label = JSON.stringify(settings);
          const { rows, line, why, goalReached } = run(settings);

          const fair = who === 'customer';
          expect(rows.fair.right, label).toBe(fair);
          expect(rows.fair.text.startsWith('Yes.'), label).toBe(fair);

          const each = customers / 2;
          const { a, b } = counts(who, days, decides, each);
          const clear = who !== 'message' && gapInStandardErrors(a / each, b / each, each) > 2;
          expect(rows.luck.right, label).toBe(clear);
          if (who === 'message') {
            expect(rows.luck.text, label).toMatch(/^You can't tell\./);
          } else {
            expect(rows.luck.text, label).toMatch(clear ? /^Yes, most likely\./ : /^No\./);
            expect(rows.luck.text, label).toContain(
              `It's ${b} ${decides === 'thumbs' ? 'clicks' : 'solved cases'} against ${a}, ` +
                `from ${each.toLocaleString('en-US')} customers each.`
            );
          }

          const limits = decides === 'solved_limits';
          expect(rows.price.right, label).toBe(limits);
          expect(rows.price.text.startsWith('Yes.'), label).toBe(limits);

          const better = fair && clear && limits;
          expect(rows.verdict.right, label).toBe(better);
          expect(line.startsWith('The new prompt is better'), label).toBe(better);
          expect(line.startsWith("The bank can't tell yet"), label).toBe(!(fair && clear));
          expect(why.length, label).toBeGreaterThan(40);

          expect(goalReached, label).toBe(better);
          if (goalReached) goals.push(settings);
        }
      }
    }
    expect(count).toBe(18);
    expect(goals).toEqual([{ who: 'customer', days: 'two_weeks', decides: 'solved_limits' }]);
  });

  it('keeps the numbers in the explanations true', () => {
    // 66% against 60%: luck with 100 customers each, hardly with 1,400
    expect(gapInStandardErrors(0.6, 0.66, 100)).toBeLessThan(1);
    expect(gapInStandardErrors(0.6, 0.66, 1400)).toBeGreaterThan(3);
    // "a gap of 6 cases often comes from luck", also with the same prompt in both groups
    expect(6 / (100 * Math.sqrt((2 * 0.6 * 0.4) / 100))).toBeLessThan(1);
    // "It's 66% against 55%" in the two weeks that can't be compared
    expect([924 / 1400, 770 / 1400, 840 / 1400]).toEqual([0.66, 0.55, 0.6]);
    // "only 5 of 200 customers click thumbs-up" and "only about 3 of 100"
    expect(3 + 2).toBe(5);
    for (const clicks of [35, 38]) expect(clicks / 1400).toBeCloseTo(0.03, 1);
  });
});

describe('the numbers around the lab', () => {
  const walkthrough = (assetId: string) => {
    const asset = load(assetId);
    if (asset.widget_kind !== 'scenario_walkthrough') throw new Error('not a walkthrough');
    return asset.stages;
  };
  const textOf = (stage: ReturnType<typeof walkthrough>[number], choiceId: string) => {
    const choice = stage.choices.find((entry) => entry.choice_id === choiceId)!;
    return `${choice.label} ${choice.consequence_markdown} ${choice.tradeoff_note}`.replace(/\s+/g, ' ');
  };

  it('adds up the 400 chats in both decisions of Step 2', () => {
    const [places, rate] = walkthrough('ccdvp_live_quality_sample_walk');
    // More flagged chats than the team can grade: nothing is left for chance
    expect(1100).toBeGreaterThan(400);
    expect(textOf(places, 'flagged_first')).toContain('300 of them got a bad answer');
    // The same rates in both samples: 92% good at random, 3 of 4 bad among the flagged chats
    expect(textOf(places, 'fixed_random')).toContain(`${200 * 0.92} got a good answer`);
    expect(textOf(places, 'fixed_random')).toContain(`${200 * 0.75} bad answers`);
    expect(300 / 400).toBe(0.75);
    expect(textOf(places, 'all_random')).toContain(`${400 * 0.92} of 400 answers are good`);
    expect(textOf(places, 'all_random')).toContain(`about ${(400 * 1100) / 40000} of these chats`);
    expect(textOf(places, 'all_random')).toContain(`just ${400 - 368} bad answers`);

    const payments = 9000 * 0.95;
    const cancellations = 1000 * 0.6;
    expect([payments, cancellations, payments + cancellations]).toEqual([8550, 600, 9150]);
    expect(textOf(rate, 'weighted')).toContain(`${(100 * 9150) / 10000}%, because payments`);
    expect(textOf(rate, 'weighted')).toContain('9,150 of 10,000');
    expect(textOf(rate, 'weighted')).toContain('nine times as often');
    expect(9000 / 1000).toBe(9);
    expect(textOf(rate, 'plain_count')).toContain(`${(100 * (95 + 60)) / 200}%, because 155`);
    expect(textOf(rate, 'plain_count')).toContain('five times too much');
    expect(100 / 200 / (1000 / 10000)).toBe(5);
    expect(textOf(rate, 'biggest_kind')).toContain(`about ${1000 - cancellations} customers`);
  });

  it('keeps the shares in Steps 1 and 4 and in the quiz true', () => {
    const quizText = (assetId: string) => {
      const asset = load(assetId);
      if (asset.widget_kind !== 'concept_check') throw new Error('not a question');
      return JSON.stringify(asset);
    };
    // Step 1: 40 questions a week, half of them for each version, four weeks
    expect((40 * 4) / 2).toBe(80);
    // Step 3: 200 customers a day for two weeks
    expect(DAYS.one_day * 14).toBe(DAYS.two_weeks);
    // Step 4: 17 of 20 clicks, and 20 of 1,000 customers
    expect([(100 * 17) / 20, (100 * 20) / 1000]).toEqual([85, 2]);
    // Quiz 1: the boss counts each answer without a thumbs-down as right
    expect((100 * (30000 - 150)) / 30000).toBe(99.5);
    // ... and in the mix of 150 flagged and 250 random answers, more than a third is flagged
    expect(quizText('ccdvp_live_quality_quiz_1')).toContain('more than a third of this mix');
    expect(150 / (150 + 250)).toBeGreaterThan(1 / 3);
    // ... and with 100 of each of four kinds, the biggest kind is a quarter, not most of the answers
    expect(quizText('ccdvp_live_quality_quiz_1')).toContain('they are only a quarter');
    expect(100 / (4 * 100)).toBe(0.25);
    // Quiz 3: 97% of five fields leaves 15 points, enough for one field that is wrong in 1 of 10
    expect(quizText('ccdvp_live_quality_quiz_3')).toContain('wrong in 1 of 10 orders');
    expect(5 * (100 - 97)).toBeGreaterThanOrEqual(10);
    // Twin 1: wrong answers in a random 90 when 93% are right
    expect(Math.round(90 * 0.07)).toBe(6);
    // ... and in the 45 random ones of the mixed option
    expect(quizText('ccdvp_live_quality_quiz_1_twin')).toContain('about 3 of the 45');
    expect(Math.round(45 * 0.07)).toBe(3);
  });
});
