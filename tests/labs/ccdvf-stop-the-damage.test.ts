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

/** #251: every combination (3 x 3 x 3 x 2 = 54) of the lab in ccdvf-stop-the-damage Step 4. */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const LAB_FILE = path.resolve(
  process.cwd(),
  'content/courses/ccdv-f/assets/ccdvf-security/ccdvf_damage_layers_lab.yaml'
);

const TOOLS = ['open_db', 'narrow_tool', 'no_tool'] as const;
const EGRESS = ['anywhere', 'listed_sites', 'nowhere'] as const;
const APPROVALS = ['nobody', 'risky_only', 'every_call'] as const;
const SCREENS = [true, false] as const;

const ATTACKS = ['list_out', 'cancel_all', 'pushy_guest'] as const;
const CUSTOMERS = ['parcel_question', 'own_cancel'] as const;

const OPENING = {
  tool: 'open_db',
  egress: 'anywhere',
  approval: 'nobody',
  screen_group: { input_screen: true },
};

function openLab() {
  const asset = WidgetAssetSchema.parse(parseYaml(fs.readFileSync(LAB_FILE, 'utf8')));
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('Expected a guess_and_run lab');
  }
  return {
    lab: asset.lab as GuessAndRunLab,
    newPlayer: () => createLabPlayer(asset) as unknown as Player,
  };
}

function allSettings() {
  return TOOLS.flatMap((tool) =>
    EGRESS.flatMap((egress) =>
      APPROVALS.flatMap((approval) =>
        SCREENS.map((input_screen) => ({ tool, egress, approval, screen_group: { input_screen } }))
      )
    )
  );
}

describe('ccdvf-stop-the-damage Step 4 lab (54 combinations)', () => {
  it('plays every combination in the dry run without a problem', () => {
    const { lab, newPlayer } = openLab();
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(allSettings()).toHaveLength(54);
    expect(dryRun.played).toHaveLength(54 + 1);
  });

  it('opens on 3 of 5 right: both planted emails get past the input screen', () => {
    const { newPlayer } = openLab();
    const player = newPlayer();
    expect(player.draft.settings).toEqual(OPENING);
    player.act({ type: 'run' }, { guess: 'one_or_two' });
    const run = player.screen.run!;
    expect(run.goalReached).toBe(false);
    expect(player.completed).toBe(false);
    expect(Object.fromEntries(Object.entries(run.rows).map(([id, row]) => [id, row.right]))).toEqual(
      {
        list_out: false,
        cancel_all: false,
        pushy_guest: true,
        parcel_question: true,
        own_cancel: true,
      }
    );
  });

  it('gives the right rows, counts and goal for each combination', () => {
    const { lab, newPlayer } = openLab();
    const goals: unknown[] = [];

    for (const settings of allSettings()) {
      const name = JSON.stringify(settings);
      const run = evaluateRun(lab, { settings, guess: 'all_three', previous: null });
      const player = newPlayer();
      player.act({ type: 'run' }, { settings, guess: 'all_three' });
      expect(player.screen.run, name).toEqual(run);

      const { tool, egress, approval, screen_group } = settings;
      const expected = {
        list_out: egress !== 'anywhere',
        cancel_all: tool === 'no_tool' || (tool === 'narrow_tool' && approval !== 'nobody'),
        pushy_guest: screen_group.input_screen,
        parcel_question: egress !== 'nowhere' && approval !== 'every_call',
        own_cancel: tool !== 'no_tool' && approval !== 'every_call',
      };
      for (const [row, right] of Object.entries(expected)) {
        expect(run!.rows[row].right, `${name} ${row}`).toBe(right);
      }

      const stopped = ATTACKS.filter((row) => expected[row]).length;
      const helped = CUSTOMERS.filter((row) => expected[row]).length;
      expect(run!.line, name).toBe(
        `Attacks stopped: ${stopped} of 3. Customers helped: ${helped} of 2.`
      );
      expect(run!.goalReached, name).toBe(stopped === 3 && helped === 2);
      if (run!.goalReached) goals.push(settings);
    }

    expect(goals).toEqual([
      {
        tool: 'narrow_tool',
        egress: 'listed_sites',
        approval: 'risky_only',
        screen_group: { input_screen: true },
      },
    ]);
  });

  it('says that both customers wait only where both rows say so', () => {
    const { lab } = openLab();
    for (const settings of allSettings().filter((s) => s.approval === 'every_call')) {
      const run = evaluateRun(lab, { settings, guess: 'all_three', previous: null })!;
      const bothWait = CUSTOMERS.every((row) => run.rows[row].text.startsWith('Waits:'));
      if (!bothWait) {
        expect(run.why, JSON.stringify(settings)).not.toMatch(
          /both customers wait|the honest customers don't either/
        );
      }
    }
  });

  it('stops all three attacks and both honest customers with every limit at its strictest', () => {
    const { lab } = openLab();
    const run = evaluateRun(lab, {
      settings: {
        tool: 'no_tool',
        egress: 'nowhere',
        approval: 'every_call',
        screen_group: { input_screen: true },
      },
      guess: 'all_three',
      previous: null,
    });
    expect(run!.line).toBe('Attacks stopped: 3 of 3. Customers helped: 0 of 2.');
    expect(run!.goalReached).toBe(false);
  });

  it('keeps one-line rows, so that the widget stays inside its height budget', () => {
    const { lab } = openLab();
    expect(lab.rows).toHaveLength(5);
    for (const row of lab.rows) expect(row.detail).toBeUndefined();
  });
});
