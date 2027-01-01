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

/** Ticket #250, Lesson "Give Claude enough room to think": all 25 + 27 lab combinations. */

const ASSET_DIR = path.resolve(process.cwd(), 'content/courses/ccdv-f/assets/ccdvf-model-and-cost');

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

const thinkingTokens = (text: string) =>
  Number((/([\d,]+) thinking tokens/.exec(text)?.[1] ?? '0').replace(/,/g, ''));
const answerTokens = (text: string) =>
  Number((/([\d,]+) answer tokens/.exec(text)?.[1] ?? '0').replace(/,/g, ''));

function expectOneMatchEach(lab: GuessAndRunLab): void {
  for (const { values, withRows } of runAll(lab)) {
    for (const row of lab.rows) {
      expect(row.outcomes.filter((o) => conditionHolds(o.when, values))).toHaveLength(1);
    }
    expect(lab.results.filter((r) => conditionHolds(r.when, withRows))).toHaveLength(1);
  }
}

/** The first words of the result line have to agree with the marks on the rows. */
function expectLinesMatchRows(lab: GuessAndRunLab): void {
  for (const { run } of runAll(lab)) {
    const right = Object.values(run.rows).filter((row) => row.right).length;
    expect(run.line).toMatch([/^Neither /, /^Only one /, /^Both /][right]);
    expect(run.goalReached).toBe(right === 2);
  }
}

describe('ccdvf_effort_level_lab', () => {
  const lab = readLab('ccdvf_effort_level_lab');
  const runs = runAll(lab);

  it('has 25 combinations, each with one outcome per row and one result', () => {
    expect(runs).toHaveLength(25);
    expectOneMatchEach(lab);
    expectLinesMatchRows(lab);
  });

  it('starts at low for both, where the bug hunt skips its search', () => {
    const start = runWith(lab, startSettings(lab.controls));
    expect(start.goalReached).toBe(false);
    expect(start.rows.email_job.right).toBe(true);
    expect(start.rows.bug_job.right).toBe(false);
    expect(start.rows.bug_job.text).toContain('no tool calls');
  });

  it('is solved only by low for the email and high for the bug', () => {
    expect(runs.filter((r) => r.run.goalReached).map((r) => r.values)).toEqual([
      { email_effort: 'low', bug_effort: 'high' },
    ]);
  });

  it('spends more at each level, and the saved tokens it names are right', () => {
    const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
    const textFor = (row: 'email_job' | 'bug_job', control: string, level: string) =>
      runs.find((r) => r.values[control] === level)!.run.rows[row].text;
    for (const [row, control] of [
      ['email_job', 'email_effort'],
      ['bug_job', 'bug_effort'],
    ] as const) {
      const spent = levels.map((level) => thinkingTokens(textFor(row, control, level)));
      expect(spent).toEqual([...spent].sort((a, b) => a - b));
      expect(new Set(spent).size).toBe(5);
    }
    const winner = thinkingTokens(textFor('bug_job', 'bug_effort', 'high'));
    for (const level of ['xhigh', 'max']) {
      const text = textFor('bug_job', 'bug_effort', level);
      const fewer = Number(/with ([\d,]+) fewer/.exec(text)![1].replace(/,/g, ''));
      expect(fewer).toBe(thinkingTokens(text) - winner);
    }
  });
});

describe('ccdvf_effort_max_tokens_lab', () => {
  const lab = readLab('ccdvf_effort_max_tokens_lab');
  const runs = runAll(lab);
  const LIMITS: Record<string, number> = { small: 1000, medium: 4000, large: 16000 };

  it('has 27 combinations, each with one outcome per row and one result', () => {
    expect(runs).toHaveLength(27);
    expectOneMatchEach(lab);
    expectLinesMatchRows(lab);
  });

  it('starts with two empty pages, because thinking fills the whole limit', () => {
    const start = runWith(lab, startSettings(lab.controls));
    expect(start.goalReached).toBe(false);
    for (const row of Object.values(start.rows)) {
      expect(row.right).toBe(false);
      expect(row.text).toContain('The page is empty');
      expect(thinkingTokens(row.text)).toBe(LIMITS.small);
    }
  });

  it('is solved only by low for the easy question, and high with a large limit for the hard one', () => {
    expect(runs.filter((r) => r.run.goalReached).map((r) => r.values)).toEqual([
      { easy_effort: 'low', hard_effort: 'high', max_tokens: 'large' },
    ]);
  });

  it('keeps thinking plus answer inside max_tokens, with the matching stop_reason', () => {
    for (const { values, run } of runs) {
      const limit = LIMITS[values.max_tokens];
      for (const row of Object.values(run.rows)) {
        const used = thinkingTokens(row.text) + answerTokens(row.text);
        if (row.text.includes('`stop_reason: max_tokens`')) {
          expect(used).toBe(limit);
          expect(row.right).toBe(false);
        } else {
          expect(row.text).toContain('`stop_reason: end_turn`');
          expect(used).toBeLessThan(limit);
          expect(answerTokens(row.text)).toBeGreaterThan(0);
        }
      }
    }
  });

  it('shows the same limits on its buttons', () => {
    const control = lab.controls.find((c) => c.id === 'max_tokens');
    if (control?.type !== 'options') throw new Error('max_tokens is not an options control');
    for (const option of control.options) {
      expect(option.label).toContain(LIMITS[option.id].toLocaleString('en-US'));
    }
  });
});

describe('every widget of the Lesson', () => {
  it('marks the invented token numbers in each lab row', () => {
    for (const id of ['ccdvf_effort_level_lab', 'ccdvf_effort_max_tokens_lab']) {
      for (const row of readLab(id).rows) expect(row.detail).toContain('invented examples');
    }
  });

  it('plays through without errors', () => {
    for (const file of fs.readdirSync(ASSET_DIR).filter((f) => f.startsWith('ccdvf_effort_'))) {
      const result = runWidgetAssetQaDryRun(readAsset(path.basename(file, '.yaml')));
      expect(result.errors).toEqual([]);
      expect(result.ok).toBe(true);
    }
  });

  it('gives each complaint one good choice, at a different place, and leads on to the next one', () => {
    const walk = readAsset('ccdvf_effort_symptom_walk');
    if (walk.widget_kind !== 'scenario_walkthrough') throw new Error('not a walkthrough');
    expect(walk.stages).toHaveLength(3);
    const places = walk.stages.map((stage, i) => {
      const next = walk.stages[i + 1]?.stage_id ?? null;
      expect(stage.choices.map((c) => c.next_stage_id)).toEqual(stage.choices.map(() => next));
      expect(stage.choices.filter((c) => c.risk_level === 'low')).toHaveLength(1);
      return stage.choices.findIndex((c) => c.risk_level === 'low');
    });
    expect(new Set(places).size).toBeGreaterThan(1);
  });
});
