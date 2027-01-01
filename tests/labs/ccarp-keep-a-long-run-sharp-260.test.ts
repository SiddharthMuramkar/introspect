import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';

/**
 * Ticket #260, Lesson "Keep a long run fast and on track". The Lesson has no lab with settings, so
 * this plays every choice of the walkthrough (81 ways through it) and of each question.
 */

const ASSET_DIR = path.resolve(
  process.cwd(),
  'content/courses/ccar-p/assets/ccarp-model-and-request'
);
const ASSET_IDS = [
  'ccarp_run_effort_check',
  'ccarp_run_chat_walk',
  'ccarp_run_clearing_check',
  'ccarp_run_notes_check',
  'ccarp_run_quiz_1',
  'ccarp_run_quiz_2',
  'ccarp_run_quiz_3',
  'ccarp_run_quiz_1_twin',
  'ccarp_run_quiz_2_twin',
  'ccarp_run_quiz_3_twin',
];

function readAsset(assetId: string): WidgetAssetDocument {
  return WidgetAssetSchema.parse(
    parseYaml(fs.readFileSync(path.join(ASSET_DIR, `${assetId}.yaml`), 'utf8'))
  );
}

function readWalk() {
  const asset = readAsset('ccarp_run_chat_walk');
  if (asset.widget_kind !== 'scenario_walkthrough') throw new Error('Not a walkthrough');
  return asset;
}

function readQuestion(assetId: string) {
  const asset = readAsset(assetId);
  if (asset.widget_kind !== 'concept_check') throw new Error(`${assetId} is not a question`);
  const rightId = asset.server_only.correct_option_ids[0];
  const label = (pattern: RegExp) => {
    const found = asset.options.filter((o) => pattern.test(o.label));
    expect(found, `${assetId} ${pattern}`).toHaveLength(1);
    return found[0].option_id;
  };
  return { asset, rightId, label };
}

describe('Lesson "Keep a long run fast and on track" (#260)', () => {
  it.each(ASSET_IDS)('%s plays through without an error', (assetId) => {
    const report = runWidgetAssetQaDryRun(readAsset(assetId));
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
  });

  it('every way through the walkthrough passes the same four moments', () => {
    const { stages } = readWalk();
    expect(stages).toHaveLength(4);
    let ways: string[][] = [[]];
    stages.forEach((stage, i) => {
      const nextStageId = stages[i + 1]?.stage_id ?? null;
      for (const choice of stage.choices) {
        expect(choice.next_stage_id ?? null, choice.choice_id).toBe(nextStageId);
      }
      ways = ways.flatMap((way) => stage.choices.map((c) => [...way, c.choice_id]));
    });
    expect(ways).toHaveLength(81);
  });

  it('each moment has one good choice, and what fills the chat decides which', () => {
    const { stages } = readWalk();
    const good = stages.map((s) => s.choices.filter((c) => c.risk_level === 'low'));
    expect(good.map((g) => g.length)).toEqual([1, 1, 1, 1]);
    expect(good.map(([c]) => c.choice_id)).toEqual([
      'first_hour_nothing',
      'old_files_clear',
      'long_talk_hold_out',
      'tomorrow_notes',
    ]);
    const places = stages.map((s) => s.choices.findIndex((c) => c.risk_level === 'low'));
    expect(new Set(places).size).toBe(3);
  });

  it('says that the API summarizes every message and keeps no newest turn by itself', () => {
    const talk = readWalk().stages.find((s) => s.stage_id === 'stage_long_talk')!;
    const all = talk.choices.find((c) => c.choice_id === 'long_talk_all')!;
    expect(all.risk_level).toBe('high');
    expect(all.consequence_markdown).toContain('summarizes every message');
    const { rightId, label } = readQuestion('ccarp_run_clearing_check');
    expect(rightId).not.toBe(label(/the API keeps the last five turns/));
    expect(rightId).toBe(label(/summarized in the background$/));
  });

  it('never offers the system prompt of a running chat as the place for a new fact', () => {
    // A change there can make the newest models refuse the request with status 400.
    const { asset, rightId } = readQuestion('ccarp_run_clearing_check');
    for (const option of asset.options) expect(option.label).toContain('420 euros');
    for (const option of asset.options) expect(option.label).not.toContain('system prompt');
    const right = asset.options.find((o) => o.option_id === rightId)!;
    expect(right.label).toContain('add the 420 euros to each new message');
  });

  it('a fact in the question turns the answer around between a quiz question and its twin', () => {
    const quiz1 = readQuestion('ccarp_run_quiz_1');
    expect(quiz1.rightId).toBe(quiz1.label(/^Add a message with `high` .* change nothing after it$/));
    quiz1.label(/^Set `high` at the top .* change nothing after it$/);
    const twin1 = readQuestion('ccarp_run_quiz_1_twin');
    expect(twin1.rightId).toBe(twin1.label(/^Long chat: no change\. Helpers: `high` at the top/));
    twin1.label(/^Long chat: a message with `high`\. Helpers: `high`/);

    const quiz2 = readQuestion('ccarp_run_quiz_2');
    expect(quiz2.rightId).toBe(quiz2.label(/every five files$/));
    expect(quiz2.rightId).not.toBe(quiz2.label(/^Clear ten old results/));
    const twin2 = readQuestion('ccarp_run_quiz_2_twin');
    expect(twin2.rightId).toBe(twin2.label(/^Clear ten old results/));

    const quiz3 = readQuestion('ccarp_run_quiz_3');
    expect(quiz3.rightId).toBe(quiz3.label(/^A folder for each class$/));
    expect(quiz3.rightId).not.toBe(quiz3.label(/^One folder for all users of the app$/));
    const twin3 = readQuestion('ccarp_run_quiz_3_twin');
    expect(twin3.rightId).toBe(twin3.label(/^One folder for all users of the app$/));
  });

  it('only the right plan of quiz 2 and its twin clears in batches and keeps the chat under 200,000 tokens', () => {
    const words: Record<string, number> = { one: 1, five: 5, ten: 10 };
    const plans = [
      { assetId: 'ccarp_run_quiz_2', perResult: 20_000, staying: 3 },
      { assetId: 'ccarp_run_quiz_2_twin', perResult: 10_000, staying: 6 },
    ];
    for (const { assetId, perResult, staying } of plans) {
      const { asset, rightId } = readQuestion(assetId);
      const fitting = asset.options.filter(({ label }) => {
        const size = /^Clear (\w+) old result/.exec(label)?.[1];
        if (!size) return false;
        const batch = words[size] ?? Number(size);
        return batch > 1 && (staying + batch) * perResult + 30_000 < 200_000;
      });
      expect(fitting.map((o) => o.option_id), assetId).toEqual([rightId]);
    }
  });

  it('the log in Step 4 shows one storage path for both clients', () => {
    const { asset, rightId, label } = readQuestion('ccarp_run_notes_check');
    const log = parseYaml(asset.code_snippet ?? '') as Array<Record<string, unknown>>;
    expect(log).toHaveLength(2);
    expect(log[0].chat).not.toBe(log[1].chat);
    expect(log[0].app_writes).toBe(log[1].app_reads);
    expect(log[1].summaries_in_chat).toBe('none');
    expect(rightId).toBe(label(/same folder/));
  });
});
