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
 * #259: all 3 × 4 × 2 = 24 combinations of the lab in `ccarp-compare-two-versions`. Prices and
 * smallest leads are calculated here, so the lab's texts can't drift from the numbers. The two
 * Steps around it use hand-written scores, which are counted here too.
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSETS_DIR = 'content/courses/ccar-p/assets/ccarp-test-before-launch';

function load(assetId: string) {
  const file = path.resolve(process.cwd(), ASSETS_DIR, `${assetId}.yaml`);
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

function openLab() {
  const asset = load('ccarp_compare_versions_budget_lab');
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('not a guess_and_run lab');
  }
  const newPlayer = () => createLabPlayer(asset) as unknown as Player;
  return { lab: asset.lab as GuessAndRunLab, newPlayer };
}

/** Runs one combination directly and through the player, which must agree. */
function run(settings: LabSettings, guess: string) {
  const { lab, newPlayer } = openLab();
  const player = newPlayer();
  player.act({ type: 'run' }, { settings, guess });
  const shown = player.screen.run!;
  expect(shown).toEqual(evaluateRun(lab, { settings, guess, previous: null }));
  expect(player.completed).toBe(shown.goalReached);
  return shown;
}

describe('ccarp_compare_versions_budget_lab: 3 × 4 × 2 = 24 combinations', () => {
  const TICKETS = { t50: 50, t100: 100, t200: 200 } as const;
  const TRIALS = { k1: 1, k3: 3, k6: 6, k12: 12 } as const;
  const PAIRINGS = ['different', 'same'] as const;
  const BUDGET = 1200;
  const HOPED_LEAD = 6;

  /**
   * Example model: about 80% right (variance 0.16), of which 0.09 is between tickets and 0.07 is
   * luck within one ticket. With the same tickets for both versions, a fifth of the variance
   * between tickets stays. 2.8 standard errors find a real lead in about 8 of 10 tests.
   */
  function smallestLead(tickets: number, trials: number, same: boolean): number {
    const betweenTickets = 2 * 0.09 * (same ? 0.2 : 1);
    const withinTicket = (2 * 0.07) / trials;
    return Math.round(100 * 2.8 * Math.sqrt((betweenTickets + withinTicket) / tickets));
  }

  it('opens on a cheap plan that fails and passes the dry run', () => {
    const { lab, newPlayer } = openLab();
    const player = newPlayer();
    expect(player.draft.settings).toEqual({ tickets: 't50', trials: 'k1', pairing: 'different' });
    expect(player.screen.run).toBeNull();
    const shown = run(player.draft.settings, 'will_show_it');
    expect(shown.goalReached).toBe(false);
    expect(shown.rows.price).toMatchObject({ right: true });

    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(24 + 1);
  });

  it('matches the calculated price and lead everywhere and reaches the goal in exactly one plan', () => {
    const goals: LabSettings[] = [];
    let count = 0;
    for (const [ticketsId, tickets] of Object.entries(TICKETS)) {
      for (const [trialsId, trials] of Object.entries(TRIALS)) {
        for (const pairing of PAIRINGS) {
          count += 1;
          const settings = { tickets: ticketsId, trials: trialsId, pairing };
          const label = JSON.stringify(settings);
          const { rows, line, goalReached } = run(settings, 'can_miss_it');

          const replies = tickets * trials * 2;
          const affordable = replies <= BUDGET;
          expect(rows.price.right, label).toBe(affordable);
          expect(rows.price.text, label).toContain(`${replies.toLocaleString('en-US')} replies`);
          expect(rows.price.text, label).toContain(`${tickets} tickets × ${trials} trial`);

          const lead = smallestLead(tickets, trials, pairing === 'same');
          const visible = lead <= HOPED_LEAD;
          expect(rows.smallest_lead.right, label).toBe(visible);
          expect(rows.smallest_lead.text, label).toMatch(new RegExp(`^About ${lead} points\\.`));
          expect(rows.smallest_lead.text, label).toContain(visible ? 'big enough' : 'too small');

          expect(rows.verdict.right, label).toBe(affordable && visible);
          expect(rows.verdict.text.startsWith('Nothing. It can\'t pay'), label).toBe(!affordable);
          expect(line.includes('too expensive'), label).toBe(!affordable);
          expect(line.includes("can't show a lead of 6 points"), label).toBe(affordable && !visible);

          expect(goalReached, label).toBe(affordable && visible);
          if (goalReached) goals.push(settings);
        }
      }
    }
    expect(count).toBe(24);
    expect(goals).toEqual([{ tickets: 't200', trials: 'k3', pairing: 'same' }]);
  });

  it('keeps the numbers in the explanations true', () => {
    // "From 6 to 12 trials, the smallest lead drops by only 1 point" (both plans that cost too much)
    for (const tickets of [100, 200]) {
      expect(smallestLead(tickets, 6, true) - smallestLead(tickets, 12, true)).toBe(1);
    }
    // "From 3 to 12 trials, the smallest lead only drops from 11 to 9 points"
    expect([smallestLead(50, 3, true), smallestLead(50, 12, true)]).toEqual([11, 9]);
    // Three plans cost exactly the budget
    expect([50 * 12 * 2, 100 * 6 * 2, 200 * 3 * 2]).toEqual([BUDGET, BUDGET, BUDGET]);
    expect(smallestLead(100, 6, true)).toBe(7);
  });
});

describe('the scores around the lab', () => {
  it('adds the three groups up to the totals in the table of Step 4', () => {
    const asset = load('ccarp_compare_versions_verdict_check');
    if (asset.widget_kind !== 'concept_check') throw new Error('not a concept_check');
    const table = (asset.code_snippet ?? '')
      .split('\n')
      .map((line) => line.split('|').map((cell) => cell.trim()))
      .filter((cells) => /^\d+$/.test(cells[2] ?? ''))
      .map(([, group, tickets, a, b]) => ({ group, tickets: Number(tickets), a, b }));

    /** Right replies in three trials per ticket. */
    const right = { Installing: [219, 243], Billing: [213, 230], 'Lost data': [36, 31] } as const;
    const percent = (n: number, tickets: number) => `${Math.round((100 * n) / (tickets * 3))}%`;
    const total = { tickets: 0, a: 0, b: 0 };
    for (const [group, [a, b]] of Object.entries(right)) {
      const row = table.find((entry) => entry.group === group)!;
      expect([row.a, row.b], group).toEqual([percent(a, row.tickets), percent(b, row.tickets)]);
      total.tickets += row.tickets;
      total.a += a;
      total.b += b;
    }
    expect(table.at(-1)).toEqual({
      group: 'All',
      tickets: total.tickets,
      a: percent(total.a, total.tickets),
      b: percent(total.b, total.tickets),
    });
    // "12 points are less than two tickets" in a group of 14
    expect(86 - 74).toBeLessThan((2 * 100) / 14);
  });

  it.each(['ccarp_compare_versions_quiz_3', 'ccarp_compare_versions_quiz_3_twin'])(
    'keeps the total and the hardest questions of %s possible together',
    (assetId) => {
      const asset = load(assetId);
      if (asset.widget_kind !== 'concept_check') throw new Error('not a concept_check');
      const text = asset.prompt_markdown.replace(/\s+/g, ' ');
      const questions = Number(/same (\d+) questions/.exec(text)![1]);
      const hardest = Number(/the (\d+) hardest questions/.exec(text)![1]);
      const limit = Number(/At least (\d+)%/.exec(text)![1]);
      const runs = /A got (\d+)%, (\d+)% and (\d+)%, B (\d+)%, (\d+)% and (\d+)%/.exec(text)!;
      const [a1, a2, a3, b1, b2, b3] = runs.slice(1).map(Number);
      const each = /hardest questions, each got (\d+)%/.exec(text);
      const split = /hardest questions, A got (\d+)%, B (\d+)%/.exec(text);
      const [hardA, hardB] = (each ? [each[1], each[1]] : split!.slice(1)).map(Number);

      const others = (total: number, hard: number) =>
        (total * questions - hard * hardest) / (questions - hardest);
      const othersA = others((a1 + a2 + a3) / 3, hardA);
      const othersB = others((b1 + b2 + b3) / 3, hardB);
      for (const share of [othersA, othersB]) expect(share).toBeLessThan(98);
      // The hardest questions are the hard ones, and the two versions are about equal on the others
      expect(othersA).toBeGreaterThan(hardA);
      expect(othersB).toBeGreaterThan(hardB);
      expect(Math.abs(othersA - othersB)).toBeLessThan(3);
      // No total and no group is so close to the limit that one or two questions decide
      for (const hard of [hardA, hardB]) {
        expect(Math.abs(hard - limit)).toBeGreaterThan((2 * 100) / hardest);
      }
    }
  );

  it('keeps the lead of Step 2 smaller than the movement of the old version', () => {
    const asset = load('ccarp_compare_versions_baseline_walk');
    if (asset.widget_kind !== 'scenario_walkthrough') throw new Error('not a walkthrough');
    const scoresOfA = [78, 81, 76];
    const text = asset.stages[1].prompt_markdown;
    expect(text).toContain('78, 81 and 76');
    expect(text).toContain('82');
    expect(Math.max(...scoresOfA) - Math.min(...scoresOfA)).toBe(5);
    expect(82 - 78).toBe(4);
    expect(asset.stages[1].choices.at(-1)?.label).toContain('5 points alone, and B leads by only 4');
  });
});
