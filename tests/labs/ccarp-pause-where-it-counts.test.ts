import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** #258: every combination of both labs in ccarp-pause-where-it-counts: 64 in Step 2, 12 in Step 4. */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSETS = 'content/courses/ccar-p/assets/ccarp-stop-misuse';

function openLab(assetId: string) {
  const file = path.resolve(process.cwd(), ASSETS, `${assetId}.yaml`);
  const asset = WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('Expected a guess_and_run lab');
  }
  return {
    lab: asset.lab as GuessAndRunLab,
    newPlayer: () => createLabPlayer(asset) as unknown as Player,
  };
}

const rightRows = (run: NonNullable<GuessAndRunScreen['run']>) =>
  Object.fromEntries(Object.entries(run.rows).map(([id, row]) => [id, row.right]));

describe('ccarp-pause-where-it-counts Step 2 lab (64 combinations)', () => {
  const TICKS = ['plan', 'look_up', 'hold', 'give_back', 'bill_change', 'write_parents'] as const;
  type Ticks = Record<(typeof TICKS)[number], boolean>;
  const NONE = Object.fromEntries(TICKS.map((id) => [id, false])) as Ticks;
  const settingsFor = (ticked: Partial<Ticks>) => ({ checkpoints: { ...NONE, ...ticked } });

  const allSettings = Array.from({ length: 2 ** TICKS.length }, (_, bits) =>
    settingsFor(Object.fromEntries(TICKS.map((id, i) => [id, Boolean(bits & (1 << i))])))
  );
  const open = () => openLab('ccarp_pause_place_lab');
  const runWith = (ticked: Partial<Ticks>) =>
    evaluateRun(open().lab, { settings: settingsFor(ticked), guess: 'all_four', previous: null })!;

  it('plays every combination in the dry run without a problem', () => {
    const { lab, newPlayer } = open();
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(64 + 1);
  });

  it('opens with every box ticked: no mistake stays, and the school waits two days', () => {
    const { newPlayer } = open();
    const player = newPlayer();
    expect(Object.values((player.draft.settings as { checkpoints: Ticks }).checkpoints)).toEqual(
      TICKS.map(() => true)
    );
    player.act({ type: 'run' }, { guess: 'two_or_three' });
    const run = player.screen.run!;
    expect(rightRows(run)).toEqual({ old_bus: true, bill: true, letters: true, wait: false });
    expect(run.rows.wait.text).toContain('after two days');
    expect(player.completed).toBe(false);
  });

  it('gives the right rows, waiting time, count and goal for each combination', () => {
    const { lab, newPlayer } = open();
    const goals: unknown[] = [];
    for (const settings of allSettings) {
      const name = JSON.stringify(settings);
      const ticks = settings.checkpoints;
      const yesCount = Object.values(ticks).filter(Boolean).length;
      const run = evaluateRun(lab, { settings, guess: 'all_four', previous: null })!;
      const player = newPlayer();
      player.act({ type: 'run' }, { settings, guess: 'all_four' });
      expect(player.screen.run, name).toEqual(run);

      const expected = {
        old_bus: ticks.give_back,
        bill: true,
        letters: ticks.write_parents,
        wait: yesCount <= 2,
      };
      expect(rightRows(run), name).toEqual(expected);
      expect(run.rows.wait.text, name).toContain(
        yesCount === 0 ? 'A few minutes' : `${3 * yesCount} working hours for ${yesCount} `
      );
      const right = Object.values(expected).filter(Boolean).length;
      expect(run.line, name).toBe(`${right} of 4 went right.`);
      expect(run.goalReached, name).toBe(right === 4);
      if (run.goalReached) goals.push(settings);
    }
    expect(goals).toEqual([settingsFor({ give_back: true, write_parents: true })]);
  });

  it('lets the wrong bus and the wrong letters go with a yes to the plan alone', () => {
    const run = runWith({ plan: true });
    expect(rightRows(run)).toEqual({ old_bus: false, bill: true, letters: false, wait: true });
    expect(run.why).toContain('She approved a good plan');
  });

  it('is too slow with a yes to each of the three calls that have a mistake', () => {
    const run = runWith({ give_back: true, bill_change: true, write_parents: true });
    expect(run.goalReached).toBe(false);
    expect(run.why).toContain('a wrong bill can still be put right');
  });

  it('says that nobody saw the bus and the letters just where she approved neither', () => {
    const unseen = allSettings.filter(({ checkpoints }) =>
      runWith(checkpoints).why.includes('Nobody saw which bus it gave back or which parents')
    );
    expect(unseen).toHaveLength(7);
    for (const { checkpoints } of unseen) {
      expect(checkpoints).toMatchObject({ plan: false, give_back: false, write_parents: false });
    }
  });

  it('says that she answered three questions just where it was three', () => {
    const counted = allSettings.filter(({ checkpoints }) =>
      runWith(checkpoints).why.includes('She answered three questions')
    );
    expect(counted).toEqual([settingsFor({ look_up: true, hold: true, bill_change: true })]);
  });
});

describe('ccarp-pause-where-it-counts Step 4 lab (12 combinations)', () => {
  const WAITS = ['whole_job', 'one_call'] as const;
  const STORAGE = ['memory', 'database'] as const;
  const NO_ANSWER = ['run_it', 'leave_it', 'leave_and_ask'] as const;
  const open = () => openLab('ccarp_pause_long_wait_lab');
  const allSettings = WAITS.flatMap((what_waits) =>
    STORAGE.flatMap((storage) =>
      NO_ANSWER.map((no_answer) => ({ what_waits, storage, no_answer }))
    )
  );

  it('plays every combination in the dry run without a problem', () => {
    const { lab, newPlayer } = open();
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(allSettings).toHaveLength(12);
    expect(dryRun.played).toHaveLength(12 + 1);
  });

  it('opens with all four rows wrong', () => {
    const player = open().newPlayer();
    expect(player.draft.settings).toEqual({
      what_waits: 'whole_job',
      storage: 'memory',
      no_answer: 'run_it',
    });
    player.act({ type: 'run' }, { guess: 'one_or_none' });
    expect(Object.values(rightRows(player.screen.run!))).toEqual([false, false, false, false]);
  });

  it('gives the right rows, count and goal for each combination', () => {
    const { lab, newPlayer } = open();
    const goals: unknown[] = [];
    for (const settings of allSettings) {
      const name = JSON.stringify(settings);
      const run = evaluateRun(lab, { settings, guess: 'all_four', previous: null })!;
      const player = newPlayer();
      player.act({ type: 'run' }, { settings, guess: 'all_four' });
      expect(player.screen.run, name).toEqual(run);

      const expected = {
        other_trips: settings.what_waits === 'one_call',
        late_yes: settings.storage === 'database',
        tuesday_bus: settings.no_answer !== 'run_it',
        tuesday_request: settings.no_answer === 'leave_and_ask',
      };
      expect(rightRows(run), name).toEqual(expected);
      const right = Object.values(expected).filter(Boolean).length;
      expect(run.line, name).toBe(`${right} of 4 went right.`);
      expect(run.goalReached, name).toBe(right === 4);
      if (run.goalReached) {
        goals.push(settings);
        expect(run.note, name).toContain('ask again');
      }
    }
    expect(goals).toEqual([
      { what_waits: 'one_call', storage: 'database', no_answer: 'leave_and_ask' },
    ]);
  });
});

describe('ccarp-pause-where-it-counts labs stay inside the height budget', () => {
  it.each(['ccarp_pause_place_lab', 'ccarp_pause_long_wait_lab'])(
    '%s has four rows without a second line',
    (assetId) => {
      const { lab } = openLab(assetId);
      expect(lab.rows).toHaveLength(4);
      for (const row of lab.rows) expect(row.detail).toBeUndefined();
    }
  );
});
