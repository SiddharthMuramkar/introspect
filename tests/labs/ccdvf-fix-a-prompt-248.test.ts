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
 * #248: every combination of the lab in `ccdvf-fix-a-prompt` (4 × 2 × 2 = 16). The texts are compared
 * with one small table of what each change does to the 20 saved cases, so they can't contradict it.
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSET = 'content/courses/ccdv-f/assets/ccdvf-test-and-debug/ccdvf_fix_prompt_rerun_lab.yaml';

/** What each change does. The close call is one of the 3 failing cases, and it passes its first run. */
const CHANGES = {
  one_example: { stillFail: 0, broken: 2, closeCall: [true, false, true, false, true] },
  stronger_word: { stillFail: 2, broken: 0, closeCall: [true, false, true, false, true] },
  clear_rule: { stillFail: 0, broken: 0, closeCall: [true, true, false, true, true] },
  three_examples: { stillFail: 0, broken: 0, closeCall: [true, true, true, true, true] },
} as const;
type Change = keyof typeof CHANGES;

function open() {
  const asset = WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(path.resolve(process.cwd(), ASSET), 'utf8'))
  );
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('ccdvf_fix_prompt_rerun_lab is not a guess_and_run lab');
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

describe('ccdvf_fix_prompt_rerun_lab: 4 × 2 × 2 = 16 combinations', () => {
  it('opens on a run that looks repaired but proves one check of three', () => {
    const { lab, newPlayer } = open();
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      change: 'one_example',
      scope: 'only_3',
      repeats: 'once',
    });
    expect(player.screen.run).toBeNull();
    const { rows, goalReached } = run(player.draft.settings, 'all_good');
    expect(goalReached).toBe(false);
    expect(rows.failing_3).toMatchObject({ right: true });
    expect(rows.passing_17).toMatchObject({ right: false });
    expect(rows.flaky_case).toMatchObject({ right: false });

    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(16 + 1);
  });

  it('matches the table in every combination and reaches the goal in exactly one', () => {
    const goals: LabSettings[] = [];
    let count = 0;
    for (const change of Object.keys(CHANGES) as Change[]) {
      for (const scope of ['only_3', 'all_20'] as const) {
        for (const repeats of ['once', 'five'] as const) {
          count += 1;
          const settings = { change, scope, repeats };
          const label = JSON.stringify(settings);
          const { rows, line, why, goalReached } = run(settings, 'hidden');
          const { stillFail, broken, closeCall } = CHANGES[change];

          expect(rows.failing_3.right, label).toBe(stillFail === 0);
          expect(rows.failing_3.text, label).toBe(
            stillFail === 0 ? 'All 3 pass.' : `${stillFail} of the 3 still fail.`
          );

          expect(rows.passing_17.right, label).toBe(scope === 'all_20' && broken === 0);
          expect(rows.passing_17.text, label).toMatch(
            scope === 'only_3'
              ? /^Nobody ran them\./
              : broken === 0
                ? /^All 17 still pass\.$/
                : new RegExp(`^${broken} of the 17 fail now\\.`)
          );
          // What nobody ran stays unknown: no text may tell the Learner about a broken case.
          if (scope === 'only_3') {
            expect(`${rows.passing_17.text} ${why}`, label).not.toMatch(/\bbroke\b|fail now/);
          }

          const runs = closeCall.slice(0, repeats === 'once' ? 1 : 5);
          const failed = runs.filter((passed) => !passed).length;
          expect(rows.flaky_case.right, label).toBe(runs.length === 5 && failed === 0);
          expect(rows.flaky_case.text, label).toMatch(
            repeats === 'once'
              ? /^It passed, but it ran once\./
              : failed === 0
                ? /^It passed 5 times out of 5\.$/
                : new RegExp(`^It passed ${5 - failed} times and failed ${failed === 1 ? 'once' : `${failed} times`}\\.$`)
          );

          const right = Object.values(rows).filter((row) => row.right).length;
          expect(line, label).toMatch(
            [/^None of the three/, /^One of three/, /^Two of three/, /^All three/][right]
          );
          expect(goalReached, label).toBe(right === 3);
          if (goalReached) goals.push(settings);
        }
      }
    }
    expect(count).toBe(16);
    expect(goals).toEqual([{ change: 'three_examples', scope: 'all_20', repeats: 'five' }]);
  });
});
