import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** #269, Lesson "Put the worst risk at the top of the list": all 8 combinations of the Step 2 lab. */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSET_DIR = path.resolve(
  process.cwd(),
  'content/courses/ccar-p/assets/ccarp-rules-and-risks'
);

const WORKSPACES = ['shared', 'own'] as const;
const GUEST_LIMITS = ['no_limit', 'fifty'] as const;
const ROUNDS = ['when_done', 'forty'] as const;

const OPENING = { workspace: 'shared', guest_limit: 'no_limit', rounds: 'when_done' };
const SOLVED = { workspace: 'own', guest_limit: 'fifty', rounds: 'forty' };

/** Invented units from the lab's tutor notes. */
const CAP = 3000;
const NORMAL_PER_DAY = 60;
/** The lower rate limit of the night agent's own workspace slows the loop down. */
const LOOP_PER_DAY = { shared: 150, own: 90 };
const GUEST_PER_DAY = 90;
const DAYS = 30;

function readAsset(assetId: string): WidgetAssetDocument {
  return WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(path.join(ASSET_DIR, `${assetId}.yaml`), 'utf8'))
  );
}

function openLab() {
  const asset = readAsset('ccarp_risks_limit_lab');
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('Expected a guess_and_run lab');
  }
  return {
    lab: asset.lab as GuessAndRunLab,
    newPlayer: () => createLabPlayer(asset) as unknown as Player,
  };
}

function allSettings() {
  return WORKSPACES.flatMap((workspace) =>
    GUEST_LIMITS.flatMap((guest_limit) =>
      ROUNDS.map((rounds) => ({ workspace, guest_limit, rounds }))
    )
  );
}

function rightLabel(assetId: string): string {
  const asset = readAsset(assetId);
  if (asset.widget_kind !== 'concept_check') throw new Error(`${assetId} is not a concept_check`);
  const [correctId, ...others] = asset.server_only.correct_option_ids;
  expect(others).toEqual([]);
  return asset.options!.find((option) => option.option_id === correctId)!.label;
}

function labels(assetId: string): string[] {
  const asset = readAsset(assetId);
  if (asset.widget_kind !== 'concept_check') throw new Error(`${assetId} is not a concept_check`);
  return asset.options!.map((option) => option.label);
}

describe('ccarp-rank-the-risks Step 2 lab (8 combinations)', () => {
  it('plays every combination in the dry run without a problem', () => {
    const { lab, newPlayer } = openLab();
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(allSettings()).toHaveLength(8);
    expect(dryRun.played).toHaveLength(8 + 1);
  });

  it('opens on a shared workspace without any limit, and no row goes right', () => {
    const { newPlayer } = openLab();
    const player = newPlayer();
    expect(player.draft.settings).toEqual(OPENING);
    player.act({ type: 'run' }, { guess: 'two_or_three' });
    const run = player.screen.run!;
    expect(run.goalReached).toBe(false);
    expect(player.completed).toBe(false);
    expect(Object.keys(run.rows)).toEqual(['chat_morning', 'night_job', 'flood', 'spend_cap']);
    expect(Object.values(run.rows).some((row) => row.right)).toBe(false);
  });

  it('gives the right rows, count, day of the cap and goal for each combination', () => {
    const { lab, newPlayer } = openLab();
    const goals: unknown[] = [];

    for (const settings of allSettings()) {
      const name = JSON.stringify(settings);
      const run = evaluateRun(lab, { settings, guess: 'all_four', previous: null })!;
      const player = newPlayer();
      player.act({ type: 'run' }, { settings, guess: 'all_four' });
      expect(player.screen.run, name).toEqual(run);

      const ownWorkspace = settings.workspace === 'own';
      const guestLimited = settings.guest_limit === 'fifty';
      const roundsLimited = settings.rounds === 'forty';
      const perDay =
        NORMAL_PER_DAY +
        (guestLimited ? 0 : GUEST_PER_DAY) +
        (roundsLimited ? 0 : LOOP_PER_DAY[settings.workspace]);
      const capDay = Math.ceil(CAP / perDay);

      const expected = {
        chat_morning: ownWorkspace && guestLimited,
        night_job: roundsLimited,
        flood: guestLimited,
        spend_cap: capDay > DAYS,
      };
      for (const [row, right] of Object.entries(expected)) {
        expect(run.rows[row].right, `${name} ${row}`).toBe(right);
      }
      expect(run.rows.spend_cap.text, name).toBe(
        capDay > DAYS
          ? `${(perDay * DAYS * 100) / CAP} percent is used on the last day.`
          : `Reached on day ${capDay}. Both apps stop until next month.`
      );

      const count = Object.values(expected).filter(Boolean).length;
      expect(run.line, name).toBe(`${count} of 4 rows ${count === 1 ? 'goes' : 'go'} right.`);
      expect(run.goalReached, name).toBe(count === 4);
      if (run.goalReached) goals.push(settings);
    }

    expect(goals).toEqual([SOLVED]);
  });

  it('repairs no row when only the tempting setting, a second workspace, changes', () => {
    const { lab } = openLab();
    const run = evaluateRun(lab, {
      settings: { ...OPENING, workspace: 'own' },
      guess: null,
      previous: null,
    })!;
    expect(Object.values(run.rows).some((row) => row.right)).toBe(false);
    expect(run.why).toContain('the monthly cap belongs to the whole organization');
  });

  it('completes the Step only after the goal run', () => {
    const { newPlayer } = openLab();
    const player = newPlayer();
    player.act({ type: 'run' }, { settings: { ...SOLVED, workspace: 'shared' }, guess: 'all_four' });
    expect(player.completed).toBe(false);
    player.act({ type: 'run' }, { settings: SOLVED, guess: 'all_four' });
    expect(player.completed).toBe(true);
  });
});

describe('ccarp-rank-the-risks twins flip the deciding fact', () => {
  it.each([
    ['ccarp_risks_quiz_1', 'workspace of its own', 'higher monthly spend cap'],
    ['ccarp_risks_quiz_2', 'version number', 'three descriptions are unchanged'],
    ['ccarp_risks_quiz_3', 'weekly newsletter', 'season passes'],
  ])('%s: an answer that is wrong in the quiz is right in the twin', (quizId, twinRight, quizRight) => {
    expect(rightLabel(quizId)).toContain(quizRight);
    expect(labels(quizId).some((label) => label.includes(twinRight))).toBe(true);
    expect(rightLabel(`${quizId}_twin`)).toContain(twinRight);
    expect(labels(`${quizId}_twin`).some((label) => label.includes(quizRight))).toBe(true);
  });
});
