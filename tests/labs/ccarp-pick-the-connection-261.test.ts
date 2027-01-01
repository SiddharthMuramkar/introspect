import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { LessonSchema, WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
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

/** Ticket #261, Lesson "Choose how Claude reaches another system": all 24 lab combinations. */

const COURSE_DIR = path.resolve(process.cwd(), 'content/courses/ccar-p');
const ASSET_DIR = path.join(COURSE_DIR, 'assets/ccarp-connections');

function readAsset(assetId: string): WidgetAssetDocument {
  return WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(path.join(ASSET_DIR, `${assetId}.yaml`), 'utf8'))
  );
}

function readLab(): GuessAndRunLab {
  const asset = readAsset('ccarp_connection_way_in_lab');
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('not a guess_and_run lab');
  }
  return asset.lab;
}

function readWalkthrough(assetId: string) {
  const asset = readAsset(assetId);
  if (asset.widget_kind !== 'scenario_walkthrough') throw new Error('not a walkthrough');
  return asset;
}

function runWith(lab: GuessAndRunLab, settings: LabSettings) {
  const run = evaluateRun(lab, { settings, guess: null, previous: null });
  if (!run) throw new Error('The lab refused these settings');
  return run;
}

const rightRows = (run: ReturnType<typeof runWith>): string[] =>
  Object.entries(run.rows)
    .filter(([, row]) => row.right)
    .map(([id]) => id);

describe('ccarp_connection_way_in_lab', () => {
  const lab = readLab();
  const runs = listCombinations(variableDomains(lab.controls)).map((values) => ({
    values,
    run: runWith(lab, settingsForValues(lab.controls, values)),
  }));

  it('has 24 combinations, each with one outcome per row and one result', () => {
    expect(runs).toHaveLength(24);
    for (const { values, run } of runs) {
      for (const row of lab.rows) {
        expect(row.outcomes.filter((o) => conditionHolds(o.when, values))).toHaveLength(1);
      }
      const withRows: LabValues = {
        ...values,
        ...Object.fromEntries(Object.entries(run.rows).map(([id, r]) => [id, String(r.right)])),
      };
      expect(lab.results.filter((r) => conditionHolds(r.when, withRows))).toHaveLength(1);
    }
  });

  it('marks each line by the rule of the ticket, and the result names the right count', () => {
    for (const { values, run } of runs) {
      const { connection, runtime, callers, gateway } = values;
      const label = JSON.stringify(values);
      expect(
        Object.fromEntries(Object.entries(run.rows).map(([id, row]) => [id, row.right])),
        label
      ).toEqual({
        // A CLI program needs a shell, and the chat app has none.
        reach: connection !== 'cli' || (runtime === 'laptop' && callers === 'one'),
        key_hidden: gateway === 'true',
        next_app: connection === 'mcp',
      });
      const count = rightRows(run).length;
      expect(run.line, label).toMatch([/^None /, /^One /, /^Two /, /^All three /][count]);
      expect(run.goalReached, label).toBe(count === 3);
    }
  });

  it('opens on a CLI program in a cloud app with a readable key, where nothing goes right', () => {
    expect(startSettings(lab.controls)).toEqual({
      runtime: 'cloud',
      callers: 'one',
      connection: 'cli',
      key_place: { gateway: false },
    });
    const start = runWith(lab, startSettings(lab.controls));
    expect(rightRows(start)).toEqual([]);
    expect(start.rows.reach.text).toContain("doesn't even start");
  });

  it('needs both decisions: the shared server without the gateway fails, and so does the gateway alone', () => {
    const solved = runs.filter(({ run }) => run.goalReached).map(({ values }) => values);
    expect(solved).toHaveLength(4);
    for (const values of solved) {
      expect(values).toMatchObject({ connection: 'mcp', gateway: 'true' });
    }
    const most = (match: Partial<LabValues>) =>
      Math.max(
        ...runs
          .filter(({ values }) => Object.entries(match).every(([id, v]) => values[id] === v))
          .map(({ run }) => rightRows(run).length)
      );
    expect(most({ connection: 'mcp', gateway: 'false' })).toBe(2);
    expect(most({ connection: 'direct' })).toBe(2);
    expect(most({ connection: 'cli' })).toBe(2);
  });

  it('praises the direct call and the CLI program where they fit', () => {
    for (const { values, run } of runs) {
      if (values.callers !== 'one' || values.gateway !== 'true') continue;
      if (values.connection === 'direct') expect(run.why).toContain('a good choice');
      if (values.connection === 'cli' && values.runtime === 'laptop') {
        expect(run.why).toContain('quick, and the key is out of reach');
      }
    }
  });
});

describe('the two walkthroughs', () => {
  it('says after every choice if the third call finds the order, and only one choice does', () => {
    const { stages } = readWalkthrough('ccarp_connection_order_state');
    expect(stages).toHaveLength(3);
    for (const stage of stages) {
      for (const choice of stage.choices) {
        expect(choice.consequence_markdown, choice.choice_id).toMatch(/^\*\*Third call: order /);
      }
      const found = stage.choices.filter((c) =>
        c.consequence_markdown.startsWith('**Third call: order found.**')
      );
      expect(found.map((c) => c.risk_level)).toEqual(['low']);
      expect(stage.choices.filter((c) => c.risk_level === 'low')).toEqual(found);
    }
  });

  it('shows round trips and time for every job, and the sums follow the example times', () => {
    const { stages } = readWalkthrough('ccarp_connection_hard_limit');
    expect(stages).toHaveLength(3);
    const shown = (text: string) =>
      /^\*\*(\d+) round trips?, ([\d.]+)(?: seconds| minutes)? of ([\d.]+) (seconds|hours)\.\*\*/.exec(
        text
      );
    for (const stage of stages) {
      expect(stage.choices.filter((c) => c.risk_level === 'low')).toHaveLength(1);
      for (const choice of stage.choices) {
        const match = shown(choice.consequence_markdown);
        expect(match, choice.choice_id).not.toBeNull();
        if (match![4] !== 'seconds') {
          // Job 3: one round trip reads ten pages and takes 6 seconds.
          const trips = Number(match![1]);
          if (trips > 0) expect(Number(match![2]), choice.choice_id).toBeCloseTo((trips * 6) / 60, 5);
          continue;
        }
        // Jobs 1 and 2: one round trip is two runs of 1.5 seconds, a server adds a stop of 0.2.
        const trips = Number(match![1]);
        const viaServer = /_server$/.test(choice.choice_id);
        const seconds = (trips === 0 ? 0 : (trips + 1) * 1.5) + 0.2 + (viaServer ? 0.2 : 0);
        expect(Number(match![2]), choice.choice_id).toBeCloseTo(seconds, 5);
        const keepsLimit = seconds <= Number(match![3]);
        if (choice.risk_level === 'low') expect(keepsLimit).toBe(true);
        if (stage.stage_id === 'stage_same_step') {
          expect(keepsLimit, choice.choice_id).toBe(choice.risk_level === 'low');
        }
      }
    }
  });
});

describe('every widget of the Lesson', () => {
  const files = fs.readdirSync(ASSET_DIR).filter((f) => f.startsWith('ccarp_connection_'));

  it('plays through without errors', () => {
    expect(files).toHaveLength(10);
    for (const file of files) {
      const result = runWidgetAssetQaDryRun(readAsset(path.basename(file, '.yaml')));
      expect(result.errors, file).toEqual([]);
      expect(result.ok, file).toBe(true);
    }
  });

  it('pins on each Step exactly the sources of its own facts', () => {
    const lesson = LessonSchema.parse(
      parseYaml(
        fs.readFileSync(
          path.join(COURSE_DIR, 'lessons/ccarp-connections/ccarp-pick-the-connection.yaml'),
          'utf8'
        )
      )
    );
    expect(lesson.checked_facts).toHaveLength(3);
    for (const beat of lesson.teaching_beats) {
      const sources = lesson
        .checked_facts!.filter((fact) => fact.steps.includes(beat.beat_id))
        .flatMap((fact) => fact.sources);
      expect([...(beat.pinned_source_refs ?? [])].sort(), beat.beat_id).toEqual(
        [...new Set(sources)].sort()
      );
    }
  });
});
