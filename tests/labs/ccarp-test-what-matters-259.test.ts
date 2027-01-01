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
 * #259: every combination of the one lab in `ccarp-test-what-matters` (3 × 4 = 12). The percentages
 * and the losses are worked out here from the shop's numbers, so its texts can't drift from the story.
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSET = 'ccarp_test_matters_pass_mark_lab';
const FILE = `content/courses/ccar-p/assets/ccarp-test-before-launch/${ASSET}.yaml`;

const COMPLAINTS = 2_000;
const COST_OF_A_MISTAKE = 50;
const AFFORDABLE_LOSS = 3_000;
const MARKS = { at_90: 90, at_95: 95, at_97: 97, at_100: 100 } as const;
const MEASURES = ['polite', 'closed', 'choices_made'] as const;
type Measure = (typeof MEASURES)[number];

/** The shares that are not about money are given; the share of right choices is counted. */
const VERSIONS = {
  version_a: { wrong: 40, polite: 96, closed: 86 },
  version_b: { wrong: 100, polite: 94, closed: 90 },
  version_c: { wrong: 180, polite: 99, closed: 97 },
} as const;
type Version = keyof typeof VERSIONS;
const VERSION_IDS = Object.keys(VERSIONS) as Version[];

const lossOf = (version: Version) => VERSIONS[version].wrong * COST_OF_A_MISTAKE;
const affordable = (version: Version) => lossOf(version) <= AFFORDABLE_LOSS;
const dollars = (amount: number) => `$${amount.toLocaleString('en-US')}`;

function scoreOf(version: Version, measure: Measure) {
  const { wrong, polite, closed } = VERSIONS[version];
  if (measure === 'polite') return polite;
  if (measure === 'closed') return closed;
  return (100 * (COMPLAINTS - wrong)) / COMPLAINTS;
}

function open() {
  const asset = WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(path.resolve(process.cwd(), FILE), 'utf8'))
  );
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error(`${ASSET} is not a guess_and_run lab`);
  }
  const newPlayer = () => createLabPlayer(asset) as unknown as Player;
  return { lab: asset.lab as GuessAndRunLab, newPlayer };
}

/** Runs one combination directly and through the player, which must agree. */
function run(settings: LabSettings, guess: string) {
  const { lab, newPlayer } = open();
  const player = newPlayer();
  player.act({ type: 'run' }, { settings, guess });
  const shown = player.screen.run!;
  expect(shown).toEqual(evaluateRun(lab, { settings, guess, previous: null }));
  expect(player.completed).toBe(shown.goalReached);
  return shown;
}

describe('ccarp_test_matters_pass_mark_lab: 3 × 4 = 12 combinations', () => {
  it('opens on polite replies at 90%, where the most expensive version goes live', () => {
    const { lab, newPlayer } = open();
    const player = newPlayer();
    expect(player.draft.settings).toEqual({ measure: 'polite', mark: 'at_90' });
    expect(player.screen.run).toBeNull();
    const shown = run(player.draft.settings, 'only_a');
    expect(shown.goalReached).toBe(false);
    expect(shown.rows.version_c).toMatchObject({ right: false });

    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(12 + 1);
  });

  it('matches the counted numbers in every combination and reaches the goal in exactly one', () => {
    const goals: LabSettings[] = [];
    let count = 0;
    for (const measure of MEASURES) {
      for (const mark of Object.keys(MARKS) as Array<keyof typeof MARKS>) {
        count += 1;
        const settings = { measure, mark };
        const { rows, line, goalReached } = run(settings, 'costly_one');
        const live: string[] = [];

        for (const version of VERSION_IDS) {
          const label = `${measure} + ${mark} + ${version}`;
          const score = scoreOf(version, measure);
          const passes = score >= MARKS[mark];
          const { right, text } = rows[version];
          if (passes) live.push(version.slice(-1).toUpperCase());

          // A check mark means the right thing happened: affordable goes live, the rest stays out
          expect(right, label).toBe(passes === affordable(version));
          expect(text, label).toMatch(passes ? /^It goes live:/ : /^It stays out:/);
          expect(text, label).toContain(`${score}%`);
        }

        expect(line, `${measure} + ${mark}`).toBe(
          live.length === 0
            ? 'No version goes live.'
            : live.length === 1
              ? `Only Version ${live[0]} goes live.`
              : live.length === 2
                ? `Versions ${live.join(' and ')} go live.`
                : 'All three versions go live.'
        );
        expect(goalReached).toBe(live.join() === 'A');
        if (goalReached) goals.push(settings);
      }
    }
    expect(count).toBe(12);
    expect(goals).toEqual([{ measure: 'choices_made', mark: 'at_97' }]);
  });

  it('shows the monthly loss in each title and the sum behind the winning pass mark', () => {
    const { lab } = open();
    expect(lab.rows.map((row) => row.id)).toEqual(VERSION_IDS);
    for (const row of lab.rows) {
      const version = row.id as Version;
      expect(row.title).toContain(`${dollars(lossOf(version))} a month`);
      expect(row.title).toMatch(affordable(version) ? /should go live\.$/ : /should stay out\.$/);
    }

    const mistakes = AFFORDABLE_LOSS / COST_OF_A_MISTAKE;
    const needed = 100 - (100 * mistakes) / COMPLAINTS;
    expect(needed).toBe(MARKS.at_97);
    const { why } = run({ measure: 'choices_made', mark: 'at_97' }, 'only_a');
    expect(why).toContain(`${dollars(AFFORDABLE_LOSS)} pays for ${mistakes} mistakes`);
    expect(why).toContain(`${needed}% of the choices must be right`);
  });
});
