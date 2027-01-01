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

/** #271: every combination (3 x 3 x 3 = 27) of the lab in ccarp-write-a-decision-record Step 2. */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const LAB_FILE = path.resolve(
  process.cwd(),
  'content/courses/ccar-p/assets/ccarp-explain-and-hand-over/ccarp_record_four_sign_offs.yaml'
);

const RULES = ['silent', 'logged', 'approved'] as const;
const PRICES = ['no_price', 'vague_price', 'clear_price'] as const;
const RISKS = ['no_risk', 'vague_risk', 'clear_risk'] as const;

const OPENING = { rule: 'silent', price: 'no_price', risk: 'no_risk' };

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
  return RULES.flatMap((rule) =>
    PRICES.flatMap((price) => RISKS.map((risk) => ({ rule, price, risk })))
  );
}

describe('ccarp-write-a-decision-record Step 2 lab (27 combinations)', () => {
  it('plays every combination in the dry run without a problem', () => {
    const { lab, newPlayer } = openLab();
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(allSettings()).toHaveLength(27);
    expect(dryRun.played).toHaveLength(27 + 1);
  });

  it('opens on a record that all four people send back', () => {
    const { newPlayer } = openLab();
    const player = newPlayer();
    expect(player.draft.settings).toEqual(OPENING);
    player.act({ type: 'run' }, { guess: 'nobody' });
    const run = player.screen.run!;
    expect(run.line).toBe('Signed: 0 of 4.');
    expect(Object.values(run.rows).map((row) => row.right)).toEqual([false, false, false, false]);
    expect(run.goalReached).toBe(false);
    expect(player.completed).toBe(false);
  });

  it('gives the right signatures, count and goal for each combination', () => {
    const { lab, newPlayer } = openLab();
    const goals: unknown[] = [];

    for (const settings of allSettings()) {
      const name = JSON.stringify(settings);
      const run = evaluateRun(lab, { settings, guess: 'some', previous: null });
      const player = newPlayer();
      player.act({ type: 'run' }, { settings, guess: 'some' });
      expect(player.screen.run, name).toEqual(run);

      const { rule, price, risk } = settings;
      const expected = {
        claims_manager: rule === 'approved',
        finance: rule === 'approved' && price === 'clear_price',
        // The risk line names the claims manager, so legal signs it only when this person signs too.
        legal: rule === 'approved' && risk === 'clear_risk',
        head_of_it: rule !== 'silent' && risk === 'clear_risk',
      };
      for (const [row, right] of Object.entries(expected)) {
        expect(run!.rows[row].right, `${name} ${row}`).toBe(right);
        expect(run!.rows[row].text, `${name} ${row}`).toMatch(
          right ? /^Signs: "/ : /^Sends it back: "/
        );
      }

      const signed = Object.values(expected).filter(Boolean).length;
      expect(run!.line, name).toBe(`Signed: ${signed} of 4.`);
      expect(run!.goalReached, name).toBe(signed === 4);
      if (run!.goalReached) goals.push(settings);
    }

    expect(goals).toEqual([{ rule: 'approved', price: 'clear_price', risk: 'clear_risk' }]);
  });

  it('never lets one good line get all four signatures, or a good price count without a control', () => {
    const { lab } = openLab();
    const signed = (settings: Record<string, string>) =>
      evaluateRun(lab, { settings: { ...OPENING, ...settings }, guess: 'some', previous: null })!
        .line;
    expect(signed({ rule: 'approved' })).toBe('Signed: 1 of 4.');
    expect(signed({ price: 'clear_price' })).toBe('Signed: 0 of 4.');
    expect(signed({ risk: 'clear_risk' })).toBe('Signed: 0 of 4.');
    // A log and a good risk line: only IT signs, because nobody has accepted the risk.
    expect(signed({ rule: 'logged', risk: 'clear_risk' })).toBe('Signed: 1 of 4.');
  });

  it('keeps four rows without a detail line, so that the widget stays inside its height budget', () => {
    const { lab } = openLab();
    expect(lab.rows).toHaveLength(4);
    expect(lab.rows.every((row) => row.detail === undefined)).toBe(true);
    expect(lab.controls).toHaveLength(3);
  });
});
