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
 * #276: every combination of the lab in `ccdvp-find-the-pattern` (2 × 2 × 2). The groups are counted
 * here from one day of 100,000 runs, so that the lab's numbers can't drift from its story. The same
 * goes for the numbers in the walkthroughs, the quiz and its twins.
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSETS_DIR = 'content/courses/ccdv-p/assets/ccdvp-monitoring';
const LAB = 'ccdvp_pattern_failure_rate_lab';

function read(assetId: string) {
  const file = path.resolve(process.cwd(), ASSETS_DIR, `${assetId}.yaml`);
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

function openLab() {
  const asset = read(LAB);
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error(`${LAB} is not a guess_and_run lab`);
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

// One day at the car rental company
type Run = { channel: string; car: string; trip: string };
type Cell = Run & { runs: number };
type Group = { name: string; runs: number; failed: number; share: number };

const CHANNELS = { website: 85_000, app: 14_000, 'partner sites': 1_000 };
const TRIPS_AND_CARS = [
  { trip: 'one-way trip', car: 'van', runs: 250 },
  { trip: 'return trip', car: 'van', runs: 34_750 },
  { trip: 'one-way trip', car: 'small car', runs: 39_750 },
  { trip: 'return trip', car: 'small car', runs: 25_250 },
];
const DAY: Cell[] = Object.entries(CHANNELS).flatMap(([channel, channelRuns]) =>
  TRIPS_AND_CARS.map(({ trip, car, runs }) => ({
    channel,
    trip,
    car,
    runs: (runs * channelRuns) / 100_000,
  }))
);

const USUAL_RATE = 0.004;
const INCIDENTS: Record<'return_date' | 'van_fee', (r: Run) => number> = {
  return_date: (r) => (r.channel === 'partner sites' ? 0.12 : USUAL_RATE),
  van_fee: (r) => (r.trip === 'one-way trip' && r.car === 'van' ? 0.2 : USUAL_RATE),
};
const FIELDS = ['channel', 'car', 'trip'] as const;
const PAIRS = [
  ['channel', 'car'],
  ['channel', 'trip'],
  ['trip', 'car'],
] as const;

function groups(rate: (r: Run) => number, by: ReadonlyArray<ReadonlyArray<keyof Run>>): Group[] {
  return by.flatMap((fields) => {
    const found = new Map<string, { runs: number; failed: number }>();
    for (const cell of DAY) {
      const name = fields.map((f) => cell[f]).join(' + ');
      const group = found.get(name) ?? { runs: 0, failed: 0 };
      group.runs += cell.runs;
      group.failed += cell.runs * rate(cell);
      found.set(name, group);
    }
    return [...found].map(([name, g]) => ({ name, ...g, share: g.failed / g.runs }));
  });
}

const total = (rate: (r: Run) => number) =>
  Math.round(DAY.reduce((sum, cell) => sum + cell.runs * rate(cell), 0));
const top = (list: Group[], by: 'failed' | 'share') => [...list].sort((a, b) => b[by] - a[by])[0];
const percent = (share: number) => `${Math.round(share * 1000) / 10}%`;
const count = (n: number) => Math.round(n).toLocaleString('en-US');

const settingsFor = (rank: string, fields: string, change: string) => ({ rank, fields, change });

describe('ccdvp_pattern_failure_rate_lab: 2 × 2 × 2 = 8 combinations', () => {
  it('opens with three faults unfound, and no single change finds them all', () => {
    const { lab, newPlayer } = openLab();
    const player = newPlayer();
    const opening = settingsFor('count', 'one', 'newest');
    expect(player.draft.settings).toEqual(opening);
    expect(player.screen.run).toBeNull();
    const shown = run(opening, 'all_three');
    expect(Object.values(shown.rows).map((row) => row.right)).toEqual([false, false, false]);
    for (const change of [{ rank: 'share' }, { fields: 'two' }, { change: 'first_hour' }]) {
      expect(run({ ...opening, ...change }, 'some').goalReached).toBe(false);
    }

    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(8 + 1);
  });

  it('shows the counted groups in every combination and reaches the goal in exactly one', () => {
    const goals: LabSettings[] = [];
    let played = 0;
    for (const rank of ['count', 'share'] as const) {
      for (const fields of ['one', 'two'] as const) {
        for (const change of ['newest', 'first_hour'] as const) {
          played += 1;
          const settings = settingsFor(rank, fields, change);
          const label = JSON.stringify(settings);
          const { rows, line, why, goalReached } = run(settings, 'no_fault');

          for (const id of ['return_date', 'van_fee'] as const) {
            const list = groups(INCIDENTS[id], fields === 'one' ? FIELDS.map((f) => [f]) : PAIRS);
            const first = top(list, rank === 'count' ? 'failed' : 'share');
            const { right, text } = rows[id];
            // A group stands out when its runs fail far more often than usual
            const standsOut = first.share > 10 * USUAL_RATE;
            expect(right, `${label} ${id}`).toBe(standsOut);

            if (rank === 'count') {
              expect(first.name, label).toBe(fields === 'one' ? 'website' : 'website + small car');
              expect(text, label).toContain(`${count(first.failed)} failures`);
              expect(text, label).toContain(`${count(first.runs)} runs`);
              expect(text, label).toContain(percent(first.share));
            } else if (!standsOut) {
              expect(new Set(list.map((g) => percent(g.share)))).toEqual(new Set(['0.4%', '0.5%']));
              expect(first.name, label).toBe('van');
              expect(text, label).toContain(
                `vans, ${count(first.failed)} of ${count(first.runs)} runs failed. That's ${percent(first.share)}`
              );
              // 50 of these failures have the missing fee, so about one of five traces shows it
              expect(Math.round((5 * 50) / first.failed), label).toBe(1);
            } else if (id === 'return_date') {
              expect(first.name, label).toContain('partner sites');
              expect(text, label).toContain('12%');
              if (fields === 'one') expect(text, label).toContain('120 of 1,000 runs failed');
              // Each pair with a partner site is ahead of each pair without one
              const ranked = [...list].sort((a, b) => b.share - a.share);
              const partners = list.filter((g) => g.name.includes('partner sites'));
              expect(ranked.slice(0, partners.length).every((g) => partners.includes(g))).toBe(true);
            } else {
              expect(first.name, label).toBe('one-way trip + van');
              expect(text, label).toContain('50 of 250 runs failed (20%)');
            }
          }

          expect(rows.price_list.right, label).toBe(change === 'first_hour');
          expect(rows.price_list.text, label).toContain('Tuesday');

          const faults = Object.values(rows).filter((row) => row.right).length;
          expect(line, label).toBe(
            [
              'The team finds none of the three faults.',
              'The team finds one of the three faults.',
              'The team finds two of the three faults.',
              'The team finds all three faults.',
            ][faults]
          );
          // The box blames the newest release only when the team looked there
          expect(why.includes('Thursday'), label).toBe(change === 'newest');
          expect(goalReached, label).toBe(faults === 3);
          if (goalReached) goals.push(settings);
        }
      }
    }
    expect(played).toBe(8);
    expect(goals).toEqual([settingsFor('share', 'two', 'first_hour')]);
  });

  it('names the counted failures of each day in the titles', () => {
    const [first, second, third] = openLab().lab.rows;
    expect(first.title).toContain(`${total(INCIDENTS.return_date)} failed runs`);
    expect(second.title).toContain(`${total(INCIDENTS.van_fee)} failed runs`);
    expect(first.detail).toContain(`about ${total(() => USUAL_RATE)} of 100,000`);
    expect(third.title).toContain(`${400 + 500} failed runs`);
    expect(third.detail).toContain('500 of them');
  });
});

describe('the numbers in the other widgets of ccdvp-find-the-pattern', () => {
  const textOf = (assetId: string) => JSON.stringify(read(assetId));

  it('counts what each rule leaves in the store', () => {
    const text = textOf('ccdvp_pattern_runs_to_keep_walk');
    const [runs, failed] = [100_000, 200];
    const others = (runs - failed) / 100;
    expect(others).toBe(998);
    expect(text).toContain(`about ${failed * 0.06} of the 200 failures`);
    expect(text).toContain(`it would be about ${failed * 0.01}.`);
    expect(text).toContain(`so ${count(failed + others)} in all`);
    expect(text).toContain(`200 of 1,198 runs, which is ${percent(failed / (failed + others))}`);
    expect(text).toContain(`200 of 100,000 runs, which is ${percent(failed / runs)}`);
    expect(Math.round(failed / (failed + others) / (failed / runs) / 10) * 10).toBe(80);
    expect(text).toContain(`the 5 good ones stand for about ${5 * 100}`);
  });

  /** The labels of a check, right ones and wrong ones. */
  const optionsOf = (assetId: string) => {
    const asset = read(assetId);
    if (asset.widget_kind !== 'concept_check') throw new Error(assetId);
    const correct = asset.server_only.correct_option_ids;
    return {
      right: asset.options.filter((o) => correct.includes(o.option_id)).map((o) => o.label),
      wrong: asset.options.filter((o) => !correct.includes(o.option_id)).map((o) => o.label),
    };
  };

  it('takes the rate from the counter in Quiz 1, and from the fair store in its twin', () => {
    const inMay = (share: number) => `In about ${percent(share)} of its runs`;
    const [failed, good] = [300, 700];
    const counted = failed + good * 100;
    expect(textOf('ccdvp_pattern_quiz_1')).toContain(`shows ${count(counted)} runs for May`);
    const quiz = optionsOf('ccdvp_pattern_quiz_1');
    expect(quiz.right).toEqual([inMay(failed / counted)]);
    expect(quiz.wrong).toContain(inMay(failed / (failed + good)));

    const twin = optionsOf('ccdvp_pattern_quiz_1_twin');
    expect(twin.right).toEqual([inMay(80 / 4_000)]);
    // Wrong: only the failures, or only the runs, multiplied by ten
    expect(twin.wrong).toContain(inMay(800 / 4_000));
    expect(twin.wrong).toContain(inMay(80 / 40_000));
  });

  it('puts the most harm into the repair with the fewest runs in the Quick check', () => {
    const text = textOf('ccdvp_pattern_fix_first_check');
    const [voucher, flatNumber] = [310 * 3, 160 * 24];
    expect(flatNumber).toBeGreaterThan(voucher);
    expect(text).toContain(`310 × $3 is $${count(voucher)}`);
    expect(text).toContain(`160 cases × $24 is $${count(flatNumber)}`);
    const { right, wrong } = optionsOf('ccdvp_pattern_fix_first_check');
    expect(right.join()).toContain('Repair the lost flat number first');
    expect(wrong.join()).toContain('Repair the forgotten voucher first');
  });

  it('makes each total from its topics', () => {
    const mix = (parts: Array<[share: number, percent: number]>) => {
      expect(parts.reduce((sum, [share]) => sum + share, 0)).toBe(100);
      return parts.reduce((sum, [share, value]) => sum + (share * value) / 100, 0);
    };
    // Walkthrough: refunds 10% of the chats, then broken journeys 20% and 40%
    expect(mix([[10, 10], [90, 20 / 3]])).toBeCloseTo(7);
    expect(mix([[10, 40], [90, 20 / 3]])).toBeCloseTo(10);
    expect(mix([[80, 5], [20, 30]])).toBeCloseTo(10);
    expect(mix([[60, 5], [40, 30]])).toBeCloseTo(15);

    for (const [assetId, before, now] of [
      ['ccdvp_pattern_quiz_3', 9, 14],
      ['ccdvp_pattern_quiz_3_twin', 12, 12],
    ] as const) {
      const asset = read(assetId);
      if (asset.widget_kind !== 'concept_check') throw new Error(assetId);
      // Two lines with the corrected share, then two with the part of all questions
      const lines = asset.code_snippet!.trim().split('\n').slice(2);
      const [wasCorrected, isCorrected, wasPart, isPart] = lines.map((l) =>
        l.match(/\d+(?=%)/g)!.map(Number)
      );
      const weeks = (parts: number[], values: number[]) =>
        mix(parts.map((part, i) => [part, values[i]]));
      expect(weeks(wasPart, wasCorrected), assetId).toBeCloseTo(before);
      expect(weeks(isPart, isCorrected), assetId).toBeCloseTo(now);
      // What this week's mix gives with last week's values
      const expected = Math.round(weeks(isPart, wasCorrected) * 10) / 10;
      const verb = expected === now ? 'gives exactly' : 'would give';
      expect(textOf(assetId), assetId).toContain(`this week's mix ${verb} ${expected}%`);
      const worse = isCorrected.map((value, i) => value > wasCorrected[i]);
      expect(worse, assetId).toEqual(Array(2).fill(assetId.endsWith('_twin')));
      expect(asset.prompt_markdown).toContain(`${now}% of the answers`);
    }
  });

  it('puts one small group far above the others in Quiz 2, and the biggest group in its twin', () => {
    const shares = (assetId: string) => {
      const asset = read(assetId);
      if (asset.widget_kind !== 'concept_check') throw new Error(assetId);
      const [correct] = asset.server_only.correct_option_ids;
      const groupsOf = asset.code_snippet!.trim().split('\n').slice(2).map((l) => {
        const [name, runs, failed] = l.split('|').slice(1, -1).map((c) => c.trim());
        const number = (s: string) => Number(s.replace(',', ''));
        return { name, runs: number(runs), failed: number(failed), share: number(failed) / number(runs) };
      });
      return { groupsOf, answer: asset.options.find((o) => o.option_id === correct)!.label };
    };
    for (const assetId of ['ccdvp_pattern_quiz_2', 'ccdvp_pattern_quiz_2_twin']) {
      const { groupsOf, answer } = shares(assetId);
      const [worst, next] = [...groupsOf].sort((a, b) => b.share - a.share);
      expect(worst.share, assetId).toBeGreaterThan(4 * next.share);
      expect(answer, assetId).toBe(`Ten failed runs from ${worst.name}`);
      const mostFailures = top(groupsOf, 'failed').name;
      expect(mostFailures === worst.name, assetId).toBe(assetId.endsWith('_twin'));
    }
  });
});
