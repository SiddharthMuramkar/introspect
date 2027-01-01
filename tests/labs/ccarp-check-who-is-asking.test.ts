import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
import {
  conditionHolds,
  listCombinations,
  settingsForValues,
  startSettings,
  variableDomains,
  type LabSettings,
  type LabValues,
} from '@/lib/labs/shared/settings';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';

/** Ticket #261, Lesson "Let nobody get more through the agent": all 16 + 12 lab combinations. */

const ASSET_DIR = path.resolve(process.cwd(), 'content/courses/ccar-p/assets/ccarp-connections');
const LESSON_FILE = path.resolve(
  process.cwd(),
  'content/courses/ccar-p/lessons/ccarp-connections/ccarp-check-who-is-asking.yaml'
);

function readAsset(assetId: string): WidgetAssetDocument {
  return WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(path.join(ASSET_DIR, `${assetId}.yaml`), 'utf8'))
  );
}

function readLab(assetId: string): GuessAndRunLab {
  const asset = readAsset(assetId);
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error(`${assetId} is not a guess_and_run lab`);
  }
  return asset.lab;
}

function runWith(lab: GuessAndRunLab, settings: LabSettings) {
  const run = evaluateRun(lab, { settings, guess: null, previous: null });
  if (!run) throw new Error('The lab refused these settings');
  return run;
}

function runAll(lab: GuessAndRunLab) {
  return listCombinations(variableDomains(lab.controls)).map((values) => {
    const run = runWith(lab, settingsForValues(lab.controls, values));
    const withRows: LabValues = {
      ...values,
      ...Object.fromEntries(Object.entries(run.rows).map(([id, row]) => [id, String(row.right)])),
    };
    return { values, run, withRows };
  });
}

type Runs = ReturnType<typeof runAll>;

function rightRows(run: ReturnType<typeof runWith>): string[] {
  return Object.entries(run.rows)
    .filter(([, row]) => row.right)
    .map(([id]) => id);
}

function expectOneMatchEach(lab: GuessAndRunLab, runs: Runs): void {
  for (const { values, withRows } of runs) {
    for (const row of lab.rows) {
      expect(row.outcomes.filter((o) => conditionHolds(o.when, values))).toHaveLength(1);
    }
    expect(lab.results.filter((r) => conditionHolds(r.when, withRows))).toHaveLength(1);
  }
}

/** Each row follows the rule, the line names the right count, and only four of four is the goal. */
function expectRule(runs: Runs, rule: (values: LabValues) => Record<string, boolean>): void {
  for (const { values, run } of runs) {
    const rows = Object.fromEntries(Object.entries(run.rows).map(([id, row]) => [id, row.right]));
    expect(rows, JSON.stringify(values)).toEqual(rule(values));
    const count = rightRows(run).length;
    expect(run.line, JSON.stringify(values)).toMatch(
      [/^None /, /^One of the four /, /^Two of /, /^Three of /, /^All four /][count]
    );
    expect(run.goalReached).toBe(count === 4);
  }
}

describe('ccarp_asking_hide_key_lab', () => {
  const lab = readLab('ccarp_asking_hide_key_lab');
  const runs = runAll(lab);
  const hidden = (values: LabValues) => ['app_tool', 'gateway'].includes(String(values.key_place));

  it('has 16 combinations, each with one outcome per row and one result', () => {
    expect(runs).toHaveLength(16);
    expectOneMatchEach(lab, runs);
  });

  it('gives each of the three settings its own hole to close', () => {
    expectRule(runs, (values) => ({
      send_variables: values.destination === 'booking_only' && values.key_place !== 'shell_env',
      chat_log: hidden(values),
      cancel_all: values.key_rights === 'job_only',
      honest_booking: true,
    }));
  });

  it('starts in the shell with every right and any address, where only the honest booking is fine', () => {
    expect(startSettings(lab.controls)).toEqual({
      key_place: 'shell_env',
      key_rights: 'all_rights',
      destination: 'anywhere',
    });
    expect(rightRows(runWith(lab, startSettings(lab.controls)))).toEqual(['honest_booking']);
  });

  it('needs all three changes, and accepts the tool and the gateway', () => {
    expect(runs.filter((r) => r.run.goalReached).map((r) => r.values)).toEqual(
      ['app_tool', 'gateway'].map((key_place) => ({
        key_place,
        key_rights: 'job_only',
        destination: 'booking_only',
      }))
    );
  });

  it('sends a hidden key along to a stranger when calls may go anywhere', () => {
    for (const { values, run } of runs.filter((r) => hidden(r.values))) {
      if (values.destination !== 'anywhere') continue;
      expect(run.rows.send_variables.text).toMatch(/adds the key/);
      expect(run.rows.chat_log.text).toContain('a stranger got it');
    }
  });
});

describe('ccarp_asking_person_lab', () => {
  const lab = readLab('ccarp_asking_person_lab');
  const runs = runAll(lab);

  it('has 12 combinations, each with one outcome per row and one result', () => {
    expect(runs).toHaveLength(12);
    expectOneMatchEach(lab, runs);
  });

  it('ties every record to the person who signed in', () => {
    expectRule(runs, ({ tool_account, id_source, record_check }) => {
      const limited = tool_account === 'own_rights' || record_check === 'tool_code';
      return {
        honest_question: true,
        manager_calendar: limited,
        typed_number: id_source === 'sign_in',
        email_order: id_source === 'sign_in' && limited,
      };
    });
  });

  it('starts with the admin account, the ID from Claude and the prompt line', () => {
    expect(startSettings(lab.controls)).toEqual({
      tool_account: 'admin_all',
      id_source: 'from_claude',
      record_check: 'prompt_line',
    });
    expect(rightRows(runWith(lab, startSettings(lab.controls)))).toEqual(['honest_question']);
  });

  it('needs the ID from the sign-in, and never reaches the goal with one change', () => {
    const start = startSettings(lab.controls);
    const solved = runs.filter((r) => r.run.goalReached);
    expect(solved).toHaveLength(4);
    for (const { values } of solved) {
      expect(values.id_source).toBe('sign_in');
      expect(Object.keys(start).filter((id) => start[id] !== values[id]).length).toBeGreaterThan(1);
    }
  });

  it('counts two locks only for the own rights together with the check in code', () => {
    for (const { values, run } of runs.filter((r) => r.run.goalReached)) {
      const both = values.tool_account === 'own_rights' && values.record_check === 'tool_code';
      expect(run.line).toBe(`All four rows go right, with ${both ? 'two locks' : 'one lock'}.`);
    }
  });
});

describe('every widget of the Lesson', () => {
  const files = fs.readdirSync(ASSET_DIR).filter((f) => f.startsWith('ccarp_asking_'));

  it('plays through without errors', () => {
    expect(files).toHaveLength(10);
    for (const file of files) {
      const result = runWidgetAssetQaDryRun(readAsset(path.basename(file, '.yaml')));
      expect(result.errors).toEqual([]);
      expect(result.ok).toBe(true);
    }
  });

  it('has one best choice in each decision of the walkthrough', () => {
    const asset = readAsset('ccarp_asking_own_token');
    if (asset.widget_kind !== 'scenario_walkthrough') throw new Error('not a walkthrough');
    expect(asset.stages).toHaveLength(3);
    for (const stage of asset.stages) {
      expect(stage.choices.filter((c) => c.risk_level === 'low')).toHaveLength(1);
    }
  });

  it('shows no real-looking key, and never teaches Dynamic Client Registration', () => {
    for (const file of [...files.map((f) => path.join(ASSET_DIR, f)), LESSON_FILE]) {
      expect(fs.readFileSync(file, 'utf8'), file).not.toMatch(
        /sk-ant-|eyJ|Dynamic Client Registration/
      );
    }
  });
});
