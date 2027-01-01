import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { validateConfigFiles } from '@/lib/a2ui/config-inspector';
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

/** Ticket #240, Lesson "Check a messy reply before you save it": all 16 + 36 lab combinations. */

const ASSET_DIR = path.resolve(
  process.cwd(),
  'content/courses/ccdv-f/assets/ccdvf-prompts-and-data'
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
    const right = Object.fromEntries(Object.entries(run.rows).map(([id, row]) => [id, row.right]));
    return { values, run, right };
  });
}

/** One outcome per row, one result, and a count in the result line that agrees with the rows. */
function expectCompleteTable(lab: GuessAndRunLab): void {
  for (const { values, run, right } of runAll(lab)) {
    const withRows: LabValues = {
      ...values,
      ...Object.fromEntries(Object.entries(right).map(([id, ok]) => [id, String(ok)])),
    };
    for (const row of lab.rows) {
      expect(row.outcomes.filter((o) => conditionHolds(o.when, values))).toHaveLength(1);
    }
    expect(lab.results.filter((r) => conditionHolds(r.when, withRows))).toHaveLength(1);

    const total = lab.rows.length;
    const count = Object.values(right).filter(Boolean).length;
    const start = count === total ? `All ${total} ` : count === 0 ? 'None ' : `${count} of ${total} `;
    expect(run.line.startsWith(start), `${JSON.stringify(values)}: ${run.line}`).toBe(true);
    expect(run.goalReached).toBe(count === total);
  }
}

describe('ccdvf_check_parser_lab', () => {
  const lab = readLab('ccdvf_check_parser_lab');
  const runs = runAll(lab);

  it('has 16 combinations, each with one outcome per row and one result', () => {
    expect(runs).toHaveLength(16);
    expectCompleteTable(lab);
  });

  it('gives every reply the outcome of the ticket in all 16 combinations', () => {
    for (const { values, run, right } of runs) {
      const extract = values.extract_json === 'true';
      const catches = values.catch_parse_error === 'true';
      const checks = values.check_fields_types === 'true';
      const jobRuns = extract || catches;
      expect(right, JSON.stringify(values)).toEqual({
        clean_json: true,
        chatty_json: extract,
        string_nights: jobRuns && checks,
        missing_field: jobRuns && checks,
        plain_question: catches && values.no_booking === 'skip_and_ask',
      });
      for (const id of ['string_nights', 'missing_field', 'plain_question']) {
        expect(run.rows[id].text.startsWith('Never read.')).toBe(!jobRuns);
      }
    }
  });

  it('treats reply 2 like reply 5 when the JSON stays in its sentence', () => {
    const missed = runs.filter(
      ({ values }) => values.extract_json === 'false' && values.catch_parse_error === 'true'
    );
    expect(missed).toHaveLength(4);
    for (const { values, run } of missed) {
      const savesEmpty = values.no_booking === 'save_empty';
      expect(run.rows.chatty_json.text).toContain(savesEmpty ? 'saves an empty one' : 'asks the guest again');
      expect(run.why.includes('replies 2 and 5')).toBe(savesEmpty);
    }
  });

  it('starts with nothing ticked, so reply 2 stops the job', () => {
    const start = runWith(lab, startSettings(lab.controls));
    expect(startSettings(lab.controls)).toEqual({
      parser: { extract_json: false, catch_parse_error: false, check_fields_types: false },
      no_booking: 'save_empty',
    });
    expect(start.line).toBe('1 of 5 is handled safely.');
    expect(start.rows.chatty_json.text).toContain('the whole job stops here');
  });

  it('is solved only by all three safeguards and no empty booking', () => {
    expect(runs.filter((r) => r.run.goalReached).map((r) => r.values)).toEqual([
      {
        extract_json: 'true',
        catch_parse_error: 'true',
        check_fields_types: 'true',
        no_booking: 'skip_and_ask',
      },
    ]);
  });
});

describe('ccdvf_check_stop_reason_lab', () => {
  const lab = readLab('ccdvf_check_stop_reason_lab');
  const runs = runAll(lab);
  const WINNER = {
    on_cut_off: 'more_room',
    on_refusal: 'other_model',
    on_schema_fail: 'send_again',
    on_wrong_total: 'repair_exact',
  };

  it('has 36 combinations, each with one outcome per row and one result', () => {
    expect(runs).toHaveLength(36);
    expectCompleteTable(lab);
  });

  it('lets each row depend on its own setting only', () => {
    for (const { values, right } of runs) {
      expect(right, JSON.stringify(values)).toEqual({
        cut_off_reply: values.on_cut_off === WINNER.on_cut_off,
        refused_reply: values.on_refusal === WINNER.on_refusal,
        unfit_reply: values.on_schema_fail === WINNER.on_schema_fail,
        wrong_total_reply: values.on_wrong_total === WINNER.on_wrong_total,
      });
    }
  });

  it('starts with four wrong moves and has one solution', () => {
    expect(startSettings(lab.controls)).toEqual({
      on_cut_off: 'send_again',
      on_refusal: 'send_again',
      on_schema_fail: 'send_bad_json',
      on_wrong_total: 'send_again',
    });
    const start = runWith(lab, startSettings(lab.controls));
    expect(Object.values(start.rows).some((row) => row.right)).toBe(false);
    expect(runs.filter((r) => r.run.goalReached).map((r) => r.values)).toEqual([WINNER]);
  });
});

describe('ccdvf_check_schema_rules', () => {
  const asset = readAsset('ccdvf_check_schema_rules');
  if (asset.widget_kind !== 'config_inspector') throw new Error('not a config_inspector');
  const tab = asset.tabs[0];
  const reference = tab.reference_content!;

  function check(content: string) {
    return validateConfigFiles({
      files: { [tab.id]: content },
      tabs: [{ id: tab.id, label: tab.label, path: tab.path, fileKind: tab.file_kind, content }],
      referenceFiles: { [tab.id]: reference },
      validationRules: asset.widget_kind === 'config_inspector' ? asset.validation_rules : undefined,
      exerciseSteps: asset.widget_kind === 'config_inspector' ? asset.steps : undefined,
      beatId: 'beat_1_schema_limits',
    });
  }
  /** The repaired form with one change. */
  function changed(edit: (stars: Record<string, unknown>, title: Record<string, unknown>) => void) {
    const tool = JSON.parse(reference);
    edit(tool.input_schema.properties.stars, tool.input_schema.properties.title);
    return JSON.stringify(tool, null, 2);
  }

  it('fails the broken form on the number range and the missing list, and on nothing else', () => {
    const result = check(tab.content);
    expect(result.passed).toBe(false);
    expect(result.diagnostics.map((d) => d.message).sort()).toEqual(
      ['review_stars_listed', 'review_stars_no_maximum', 'review_stars_no_minimum']
        .map((id) => asset.validation_rules!.find((r) => r.id === id)!.message)
        .sort()
    );
  });

  it('passes the repaired form with maxLength and without it', () => {
    expect(reference).toContain('"maxLength": 60');
    expect(asset.reference_solution![tab.id]).toBe(reference);
    expect(check(reference)).toMatchObject({ passed: true, diagnostics: [] });
    const noLimit = changed((_, title) => delete title.maxLength);
    expect(check(noLimit)).toMatchObject({ passed: true, diagnostics: [] });
  });

  it('still fails when only a part of the range is repaired', () => {
    expect(check(changed((stars) => (stars.minimum = 1))).passed).toBe(false);
    expect(check(changed((stars) => (stars.maximum = 5))).passed).toBe(false);
    expect(check(changed((stars) => (stars.enum = [1, 2, 3, 4]))).passed).toBe(false);
    expect(check(changed((stars) => delete stars.enum)).passed).toBe(false);
  });

  it('shows another finished form with the same kinds of rules, and a note on each deciding line', () => {
    const example = asset.finished_example!;
    expect(JSON.parse(example.content).name).not.toBe(JSON.parse(reference).name);
    expect(example.content).not.toContain('[1, 2, 3, 4, 5]');
    const lines = example.content.split('\n');
    const noted = example.annotations.map((a) => lines[a.line - 1]);
    ['"strict": true', '"enum": [1, 2, 3]', '"nail_trim"', '"maxLength": 80', '"additionalProperties": false'].forEach(
      (text, i) => expect(noted[i]).toContain(text)
    );
  });
});

describe('every widget of the Lesson', () => {
  const ids = fs
    .readdirSync(ASSET_DIR)
    .filter((f) => f.startsWith('ccdvf_check_'))
    .map((f) => path.basename(f, '.yaml'));

  it('plays through without errors', () => {
    expect(ids).toHaveLength(10);
    for (const id of ids) {
      const result = runWidgetAssetQaDryRun(readAsset(id));
      expect(result.errors, id).toEqual([]);
      expect(result.ok, id).toBe(true);
    }
  });

  it('flips the stop reason in the third twin, so the move that was wrong becomes right', () => {
    const rightLabel = (id: string) => {
      const q = readAsset(id);
      if (q.widget_kind !== 'concept_check') throw new Error(`${id} is not a question`);
      const [right] = q.server_only.correct_option_ids;
      return {
        prompt: q.prompt_markdown,
        right: q.options.find((o) => o.option_id === right)!.label,
        wrong: q.options.filter((o) => o.option_id !== right).map((o) => o.label),
      };
    };
    const quiz = rightLabel('ccdvf_check_quiz_3');
    const twin = rightLabel('ccdvf_check_quiz_3_twin');
    expect(quiz.prompt).toContain('stop_reason: "schema_enforcement_failed"');
    expect(twin.prompt).toContain('stop_reason: "end_turn"');
    expect(twin.wrong).toContain(quiz.right);
    expect(quiz.wrong).toContain(twin.right.replace('delivery note', 'price list'));
  });
});
