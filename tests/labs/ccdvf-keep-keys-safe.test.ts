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

/** Ticket #251, Lesson "Keep your API key out of reach": all 27 + 9 lab combinations. */

const ASSET_DIR = path.resolve(process.cwd(), 'content/courses/ccdv-f/assets/ccdvf-security');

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

function rightRows(run: ReturnType<typeof runWith>): string[] {
  return Object.entries(run.rows)
    .filter(([, row]) => row.right)
    .map(([id]) => id);
}

function expectOneMatchEach(lab: GuessAndRunLab): void {
  for (const { values, withRows } of runAll(lab)) {
    for (const row of lab.rows) {
      expect(row.outcomes.filter((o) => conditionHolds(o.when, values))).toHaveLength(1);
    }
    expect(lab.results.filter((r) => conditionHolds(r.when, withRows))).toHaveLength(1);
  }
}

describe('ccdvf_keys_scope_lab', () => {
  const lab = readLab('ccdvf_keys_scope_lab');
  const runs = runAll(lab);

  it('has 27 combinations, each with one outcome per row and one result', () => {
    expect(runs).toHaveLength(27);
    expectOneMatchEach(lab);
  });

  // The laptop also holds the shared key while any place uses it, so then a stolen laptop is never harmless.
  it('marks each event by its rule, and the line names the right count', () => {
    for (const { values, run } of runs) {
      const { live_site, test_script, report } = values;
      const expected = {
        loop_night: test_script === 'own_workspace_key',
        stolen_laptop:
          test_script === 'own_workspace_key' &&
          live_site !== 'shared_key' &&
          report !== 'shared_key',
        usage_report: report === 'admin_key',
        live_morning: live_site === 'own_workspace_key' && test_script !== 'shared_key',
      };
      expect(
        Object.fromEntries(Object.entries(run.rows).map(([id, row]) => [id, row.right])),
        JSON.stringify(values)
      ).toEqual(expected);
      const count = rightRows(run).length;
      expect(run.line, JSON.stringify(values)).toMatch(
        [/^None /, /^One /, /^Two /, /^Three /, /^All four /][count]
      );
      expect(run.goalReached).toBe(count === 4);
    }
  });

  it('starts with one shared key, where nothing goes right', () => {
    const start = runWith(lab, startSettings(lab.controls));
    expect(new Set(Object.values(startSettings(lab.controls)))).toEqual(new Set(['shared_key']));
    expect(rightRows(start)).toEqual([]);
  });

  it('is solved by one combination only', () => {
    expect(runs.filter((r) => r.run.goalReached).map((r) => r.values)).toEqual([
      { live_site: 'own_workspace_key', test_script: 'own_workspace_key', report: 'admin_key' },
    ]);
  });

  it('never lets an Admin API key call Claude, and says why', () => {
    for (const { values, run } of runs) {
      if (values.live_site === 'admin_key') {
        expect(run.rows.live_morning.text).toContain("an Admin API key can't call Claude");
      }
      if (values.test_script === 'admin_key') {
        expect(run.rows.loop_night.text).toContain("an Admin API key can't call Claude");
      }
    }
  });
});

describe('ccdvf_keys_rotation_lab', () => {
  const lab = readLab('ccdvf_keys_rotation_lab');
  const runs = runAll(lab);

  it('has 9 combinations, each with one outcome per row and one result', () => {
    expect(runs).toHaveLength(9);
    expectOneMatchEach(lab);
  });

  it('wants the new key first in a planned change, and a stopped key first after a leak', () => {
    for (const { values, run } of runs) {
      expect(run.rows.planned_change.right).toBe(values.planned_first === 'deploy_new');
      expect(run.rows.leaked_key.right).toBe(values.leaked_first !== 'deploy_new');
      const count = rightRows(run).length;
      expect(run.line).toMatch([/^Neither /, /^Only one /, /^Both /][count]);
      expect(run.goalReached).toBe(count === 2);
    }
  });

  it('starts on the new key for both, where only the leak goes wrong', () => {
    const start = runWith(lab, startSettings(lab.controls));
    expect(startSettings(lab.controls)).toEqual({
      planned_first: 'deploy_new',
      leaked_first: 'deploy_new',
    });
    expect(rightRows(start)).toEqual(['planned_change']);
  });

  it('accepts both Disable and Delete for the leak', () => {
    expect(runs.filter((r) => r.run.goalReached).map((r) => r.values)).toEqual([
      { planned_first: 'deploy_new', leaked_first: 'disable_old' },
      { planned_first: 'deploy_new', leaked_first: 'delete_old' },
    ]);
  });
});

describe('every widget of the Lesson', () => {
  const files = fs.readdirSync(ASSET_DIR).filter((f) => f.startsWith('ccdvf_keys_'));

  it('plays through without errors', () => {
    expect(files).toHaveLength(10);
    for (const file of files) {
      const result = runWidgetAssetQaDryRun(readAsset(path.basename(file, '.yaml')));
      expect(result.errors).toEqual([]);
      expect(result.ok).toBe(true);
    }
  });

  it('shows no real-looking key, no 90-day rule, no workspace count and no legacy key name', () => {
    const lessonFile = path.resolve(
      ASSET_DIR,
      '../../lessons/ccdvf-security/ccdvf-keep-keys-safe.yaml'
    );
    for (const file of [...files.map((f) => path.join(ASSET_DIR, f)), lessonFile]) {
      expect(fs.readFileSync(file, 'utf8'), file).not.toMatch(/sk-ant-|\b1,?000 workspaces/);
    }
    const lesson = parseYaml(fs.readFileSync(lessonFile, 'utf8')) as {
      teaching_beats: { learner: { explain: string; try_it: string; opener: string } }[];
    };
    const shown = [
      ...lesson.teaching_beats.map((b) => [b.learner.explain, b.learner.try_it, b.learner.opener].join(' ')),
      ...files.map((f) => fs.readFileSync(path.join(ASSET_DIR, f), 'utf8')),
    ];
    for (const text of shown) expect(text).not.toMatch(/90 days|\bworkspace keys?\b/i);
  });
});
