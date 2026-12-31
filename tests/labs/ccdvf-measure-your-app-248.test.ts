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
 * #248: every combination of the two labs in `ccdvf-measure-your-app` (9 + 8). The first lab's
 * percentages are counted here from the hotel's emails, so its texts can't drift from the story.
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSETS_DIR = 'content/courses/ccdv-f/assets/ccdvf-test-and-debug';

function open(assetId: string) {
  const file = path.resolve(process.cwd(), ASSETS_DIR, `${assetId}.yaml`);
  const asset = WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error(`${assetId} is not a guess_and_run lab`);
  }
  const newPlayer = () => createLabPlayer(asset) as unknown as Player;
  return { lab: asset.lab as GuessAndRunLab, newPlayer };
}

/** Runs one combination directly and through the player, which must agree. */
function run(assetId: string, settings: LabSettings, guess: string) {
  const { lab, newPlayer } = open(assetId);
  const player = newPlayer();
  player.act({ type: 'run' }, { settings, guess });
  const shown = player.screen.run!;
  expect(shown).toEqual(evaluateRun(lab, { settings, guess, previous: null }));
  expect(player.completed).toBe(shown.goalReached);
  return shown;
}

describe('ccdvf_measure_app_target_lab: 3 × 3 = 9 combinations', () => {
  const ASSET = 'ccdvf_measure_app_target_lab';
  const TARGETS = ['overall_95', 'found_90', 'found_90_half_right'] as const;
  const CASES = {
    all_1000: { reports: 20, ordinary: 980 },
    random_100: { reports: 2, ordinary: 98 },
    reports_20: { reports: 20, ordinary: 0 },
  } as const;
  type CaseSet = keyof typeof CASES;

  /** Reports found and ordinary emails flagged by mistake, per version. */
  const VERSIONS = {
    version_a: () => ({ found: 0, wrongFlags: 0 }),
    version_b: (set: CaseSet) => ({ found: CASES[set].reports, wrongFlags: CASES[set].ordinary }),
    version_c: (set: CaseSet) =>
      ({
        all_1000: { found: 18, wrongFlags: 12 },
        random_100: { found: 1, wrongFlags: 1 },
        reports_20: { found: 18, wrongFlags: 0 },
      })[set],
  } as const;
  type Version = keyof typeof VERSIONS;

  function measure(version: Version, set: CaseSet) {
    const { reports, ordinary } = CASES[set];
    const { found, wrongFlags } = VERSIONS[version](set);
    const flags = found + wrongFlags;
    return {
      reports,
      found,
      flags,
      overall: (100 * (found + ordinary - wrongFlags)) / (reports + ordinary),
      foundShare: (100 * found) / reports,
      flagsRight: flags === 0 ? 0 : (100 * found) / flags,
    };
  }

  function passes(version: Version, target: (typeof TARGETS)[number], set: CaseSet) {
    const m = measure(version, set);
    if (target === 'overall_95') return m.overall >= 95;
    return m.foundShare >= 90 && (target === 'found_90' || m.flagsRight >= 50);
  }

  it('opens on 95% of all 1,000 emails, where the version that flags nothing passes', () => {
    const { lab, newPlayer } = open(ASSET);
    const player = newPlayer();
    expect(player.draft.settings).toEqual({ target: 'overall_95', cases: 'all_1000' });
    expect(player.screen.run).toBeNull();
    const shown = run(ASSET, player.draft.settings, 'only_c');
    expect(shown.goalReached).toBe(false);
    expect(shown.rows.version_a).toMatchObject({ right: false });
    expect(shown.rows.version_a.text).toContain('98%');

    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(9 + 1);
  });

  it('matches the counted emails in every combination and reaches the goal in exactly one', () => {
    const goals: LabSettings[] = [];
    let count = 0;
    for (const target of TARGETS) {
      for (const cases of Object.keys(CASES) as CaseSet[]) {
        count += 1;
        const settings = { target, cases };
        const { rows, line, goalReached } = run(ASSET, settings, 'broken_passes');
        const passing: string[] = [];

        for (const version of Object.keys(VERSIONS) as Version[]) {
          const label = `${target} + ${cases} + ${version}`;
          const pass = passes(version, target, cases);
          const m = measure(version, cases);
          const { right, text } = rows[version];
          if (pass) passing.push(version.slice(-1).toUpperCase());

          // A check mark means the right thing happened: A and B fail, C passes
          expect(right, label).toBe(pass === (version === 'version_c'));
          expect(text, label).toMatch(pass ? /^It passes/ : /^It fails/);
          if (target === 'overall_95') {
            expect(text, label).toContain(`${m.overall}%`);
          } else {
            expect(text, label).toContain(`${m.found} of ${m.reports} reports`);
          }
          if (target === 'found_90_half_right' && cases === 'all_1000' && version !== 'version_a') {
            expect(text, label).toContain(`(${m.flagsRight}%)`);
          }
        }

        expect(line).toBe(
          passing.length === 0
            ? 'No version passes.'
            : passing.length === 1
              ? `Only Version ${passing[0]} passes.`
              : `Versions ${passing.join(' and ')} pass.`
        );
        expect(goalReached).toBe(passing.join() === 'C');
        if (goalReached) goals.push(settings);
      }
    }
    expect(count).toBe(9);
    expect(goals).toEqual([{ target: 'found_90_half_right', cases: 'all_1000' }]);
  });
});

describe('ccdvf_measure_app_judge_lab: 2 × 2 × 2 = 8 combinations', () => {
  const ASSET = 'ccdvf_measure_app_judge_lab';
  /** The team leads' mark, as each title shows it. */
  const LEADS = {
    vague_pass_1: 'Fail',
    vague_pass_2: 'Fail',
    undecidable: 'Unknown',
    wrong_price: 'Fail',
    clear_pass: 'Pass',
    clear_fail: 'Fail',
  } as const;

  const settingsFor = (rubric: string, allow_unknown: boolean, code_checks_price: boolean) => ({
    rubric,
    checks: { allow_unknown, code_checks_price },
  });

  it('opens with one fault: only the reply that nobody can decide is wrong', () => {
    const { lab, newPlayer } = open(ASSET);
    const player = newPlayer();
    expect(player.draft.settings).toEqual(settingsFor('clear_three', false, true));
    expect(player.screen.run).toBeNull();
    const { rows, goalReached } = run(ASSET, player.draft.settings, 'match_all');
    expect(goalReached).toBe(false);
    expect(Object.keys(rows).filter((id) => !rows[id].right)).toEqual(['undecidable']);

    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(8 + 1);
  });

  it('compares each mark with the team leads in every combination and wins in exactly one', () => {
    const goals: LabSettings[] = [];
    let count = 0;
    for (const rubric of ['clear_three', 'vague']) {
      for (const allowUnknown of [false, true]) {
        for (const codeChecksPrice of [false, true]) {
          count += 1;
          const settings = settingsFor(rubric, allowUnknown, codeChecksPrice);
          const label = JSON.stringify(settings);
          const { rows, line, goalReached } = run(ASSET, settings, 'miss_few');
          const judge: Record<keyof typeof LEADS, string> = {
            vague_pass_1: rubric === 'vague' ? 'Pass' : 'Fail',
            vague_pass_2: rubric === 'vague' ? 'Pass' : 'Fail',
            undecidable: allowUnknown ? 'Unknown' : 'Pass',
            wrong_price: codeChecksPrice ? 'Fail' : 'Pass',
            clear_pass: 'Pass',
            clear_fail: 'Fail',
          };
          let matches = 0;
          for (const id of Object.keys(LEADS) as Array<keyof typeof LEADS>) {
            const right = judge[id] === LEADS[id];
            if (right) matches += 1;
            expect(rows[id].right, `${label} ${id}`).toBe(right);
            expect(rows[id].text, `${label} ${id}`).toMatch(new RegExp(`^${judge[id]}[.:]`));
          }
          expect(line, label).toBe(
            matches === 6 ? 'It matches all 6 replies.' : `It matches ${matches} of 6 replies.`
          );
          expect(goalReached, label).toBe(matches === 6);
          if (goalReached) goals.push(settings);
        }
      }
    }
    expect(count).toBe(8);
    expect(goals).toEqual([settingsFor('clear_three', true, true)]);
  });

  it("shows the team leads' mark in each title and keeps the rows on one line", () => {
    const { lab } = open(ASSET);
    expect(lab.rows.map((row) => row.id)).toEqual(Object.keys(LEADS));
    for (const row of lab.rows) {
      expect(row.title).toContain(`(leads: ${LEADS[row.id as keyof typeof LEADS]})`);
      expect(row.detail).toBeUndefined();
    }
  });
});
