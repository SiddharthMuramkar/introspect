import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import {
  conditionHolds,
  listCombinations,
  settingsForValues,
  startSettings,
  variableDomains,
  type LabValues,
} from '@/lib/labs/shared/settings';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';

/** Ticket #271, Lesson "Hand a live app over so it runs without you": all 16 lab combinations. */

const ASSET_FILE = path.resolve(
  process.cwd(),
  'content/courses/ccar-p/assets/ccarp-explain-and-hand-over/ccarp_handover_one_action_card.yaml'
);
const asset = WidgetAssetSchema.parse(parseYaml(fs.readFileSync(ASSET_FILE, 'utf8')));
if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
  throw new Error(`${asset.asset_id} is not a guess_and_run lab`);
}
const lab = asset.lab;

/** The line of the card that each row depends on, and the choice that holds at night. */
const HOLDS_AT_NIGHT = {
  replies_stop: { line: 'stop_line', choice: 'code_switch' },
  old_version: { line: 'back_line', choice: 'prompt_and_model' },
  help_comes: { line: 'help_line', choice: 'duty_list' },
  step_found: { line: 'card_form', choice: 'one_page' },
} as const;
type RowId = keyof typeof HOLDS_AT_NIGHT;
const ROW_IDS = Object.keys(HOLDS_AT_NIGHT) as RowId[];

const runs = listCombinations(variableDomains(lab.controls)).map((values) => {
  const run = evaluateRun(lab, {
    settings: settingsForValues(lab.controls, values),
    guess: null,
    previous: null,
  });
  if (!run) throw new Error(`The lab refused ${JSON.stringify(values)}`);
  const holds = (row: RowId) => values[HOLDS_AT_NIGHT[row].line] === HOLDS_AT_NIGHT[row].choice;
  return { values, run, holds, count: ROW_IDS.filter(holds).length };
});

describe('ccarp_handover_one_action_card', () => {
  it('passes the dry run of the validator', () => {
    const result = runWidgetAssetQaDryRun(asset);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it('has 16 combinations, each with one outcome per row and one result', () => {
    expect(runs).toHaveLength(16);
    expect(lab.rows.map((row) => row.id)).toEqual(ROW_IDS);
    for (const { values, run } of runs) {
      for (const row of lab.rows) {
        expect(row.outcomes.filter((o) => conditionHolds(o.when, values))).toHaveLength(1);
      }
      const withRows: LabValues = {
        ...values,
        ...Object.fromEntries(Object.entries(run.rows).map(([id, row]) => [id, String(row.right)])),
      };
      expect(lab.results.filter((r) => conditionHolds(r.when, withRows))).toHaveLength(1);
    }
  });

  it('marks each row by its own line of the card, and counts the rows that are OK', () => {
    for (const { values, run, holds, count } of runs) {
      const label = JSON.stringify(values);
      for (const row of ROW_IDS) {
        expect(run.rows[row].right, `${label} ${row}`).toBe(holds(row));
        expect(run.rows[row].text, `${label} ${row}`).toMatch(holds(row) ? /^Yes\. / : /^No/);
      }
      expect(run.line, label).toBe(
        [
          'None of the 4 rows is OK.',
          '1 of 4 rows is OK.',
          '2 of 4 rows are OK.',
          '3 of 4 rows are OK.',
          'All 4 rows are OK.',
        ][count]
      );
      expect(run.goalReached, label).toBe(count === 4);
    }
  });

  it('never says that guests are safe while wrong replies can go out', () => {
    for (const { values, run, holds, count } of runs) {
      const label = JSON.stringify(values);
      if (count === 0 || count === 4) continue;
      if (holds('replies_stop')) {
        expect(run.why, label).not.toContain('can get more wrong replies');
      } else {
        expect(run.why, label).not.toMatch(/no more wrong replies|calm|ends well/);
      }
    }
  });

  it('gives each of the four cards with one weak line its own reason', () => {
    expect(new Set(runs.filter(({ count }) => count === 3).map(({ run }) => run.why)).size).toBe(4);
  });

  it('opens on a card where no line holds, and one combination solves it', () => {
    const start = startSettings(lab.controls);
    expect(runs.find(({ count }) => count === 0)?.values).toEqual(start);
    expect(runs.filter(({ run }) => run.goalReached).map(({ values }) => values)).toEqual([
      {
        stop_line: 'code_switch',
        back_line: 'prompt_and_model',
        help_line: 'duty_list',
        card_form: 'one_page',
      },
    ]);
  });
});
