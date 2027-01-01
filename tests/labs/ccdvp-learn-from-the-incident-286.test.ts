import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { listCombinations } from '@/lib/labs/shared/settings';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** #286: every combination of the lab in `ccdvp-learn-from-the-incident` (3 × 2 × 3 = 18). */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const LAB_FILE = 'content/courses/ccdv-p/assets/ccdvp-incidents/ccdvp_learn_test_lab.yaml';
const CONTROLS: [string, string[]][] = [
  ['saved', ['example', 'one_test', 'many_tests']],
  ['proof', ['repaired', 'broken_too']],
  ['watch', ['errors', 'average', 'sliced']],
];
const DAYS = ['july', 'august', 'september', 'october'];
const LINES = [
  'None of the four days ends well.',
  'One of the four days ends well.',
  'Two of the four days end well.',
  'Three of the four days end well.',
  'All four days end well.',
];

/** The rule behind the table, written down again on its own. */
function endsWell({ saved, proof, watch }: Record<string, string>): Record<string, boolean> {
  const testCanFail = saved !== 'example' && proof === 'broken_too';
  return {
    july: testCanFail,
    august: testCanFail && saved === 'many_tests',
    september: saved === 'many_tests',
    october: watch === 'sliced',
  };
}

function open() {
  const file = path.resolve(process.cwd(), LAB_FILE);
  const asset = WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('Expected a guess_and_run lab');
  }
  return { lab: asset.lab, newPlayer: () => createLabPlayer(asset) as unknown as Player };
}

function run(settings: Record<string, string>) {
  const { lab, newPlayer } = open();
  const player = newPlayer();
  player.act({ type: 'run' }, { settings, guess: 'none' });
  const shown = player.screen.run!;
  expect(shown).toEqual(evaluateRun(lab, { settings, guess: 'none', previous: null }));
  expect(player.completed).toBe(shown.goalReached);
  return shown;
}

describe('ccdvp_learn_test_lab: 3 × 2 × 3 = 18 combinations', () => {
  it('opens on three shortcuts, and all four days end badly', () => {
    const { lab, newPlayer } = open();
    const player = newPlayer();
    const start = { saved: 'example', proof: 'repaired', watch: 'average' };
    expect(player.draft.settings).toEqual(start);
    expect(player.screen.run).toBeNull();
    expect(DAYS.filter((day) => run(start).rows[day].right)).toEqual([]);
    expect(guessAndRunForm.dryRun(lab, newPlayer).problems).toEqual([]);
  });

  it('shows the right days and the right number in every combination, and one gets all four', () => {
    const combinations = listCombinations(CONTROLS);
    expect(combinations).toHaveLength(18);
    const goals: unknown[] = [];
    for (const settings of combinations) {
      const label = JSON.stringify(settings);
      const expected = endsWell(settings);
      const { rows, line, goalReached } = run(settings);
      for (const day of DAYS) expect(rows[day].right, `${label} ${day}`).toBe(expected[day]);
      const good = DAYS.filter((day) => expected[day]).length;
      expect(line, label).toBe(LINES[good]);
      expect(goalReached, label).toBe(good === 4);
      if (goalReached) goals.push(settings);
    }
    expect(goals).toEqual([{ saved: 'many_tests', proof: 'broken_too', watch: 'sliced' }]);
  });

  it('gives a reason that fits the settings in every combination', () => {
    for (const settings of listCombinations(CONTROLS)) {
      const label = JSON.stringify(settings);
      const { saved, proof, watch } = settings;
      const { rows, why, note } = run(settings);
      const isTest = saved !== 'example';

      // An example is never called a test, and a test is never called an example.
      expect(why.includes("isn't a test"), label).toBe(!isTest);
      expect(rows.july.text.startsWith('No test runs'), label).toBe(!isTest);
      // A test that nobody has seen fail stays green with any harbor. One that was checked does not.
      expect(/Nobody has ever seen (it|the island tests) fail/.test(why), label).toBe(
        isTest && proof === 'repaired'
      );
      for (const day of ['july', 'august', 'september']) {
        const color = isTest ? (rows[day].right ? 'Red. ' : 'Green. ') : 'No test runs';
        expect(rows[day].text.startsWith(color), `${label} ${day}`).toBe(true);
      }
      // More cases are mentioned only when the team has saved more than one.
      expect(/one message and one run/.test(why), label).toBe(
        saved === 'one_test' && proof === 'broken_too'
      );
      expect(/More cases and more runs/.test(why), label).toBe(
        saved === 'many_tests' && proof === 'repaired'
      );
      // October depends on the live numbers alone.
      expect(rows.october.text, label).toMatch(
        { errors: /status 200/, average: /average hardly moves/, sliced: /falls right after/ }[watch]!
      );
      expect(/looks fine while one route is in trouble/.test(why), label).toBe(
        watch !== 'sliced' && !(saved === 'many_tests' && proof === 'broken_too')
      );
      expect(Boolean(note), label).toBe(DAYS.every((day) => endsWell(settings)[day]));
    }
  });
});
