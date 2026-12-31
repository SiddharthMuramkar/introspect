/** #238: every combination of the two labs, and every path of the walkthrough, against the rules. */
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadContentRelease } from '@/lib/content/loader';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import type { WidgetAssetDocument } from '@/lib/content/schemas';
import {
  listCombinations,
  settingsForValues,
  startSettings,
  variableDomains,
  type LabValues,
} from '@/lib/labs/shared/settings';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';

const COURSE_DIR = path.resolve(process.cwd(), 'content/courses/ccdv-f');
const LESSON_ID = 'ccdvf-where-claude-code-runs';
const assets = new Map<string, WidgetAssetDocument>();

beforeAll(async () => {
  const content = await loadContentRelease({
    dir: COURSE_DIR,
    publicOnly: true,
    requireApprovals: false,
  });
  const bundle = content.lessons.find(({ lesson }) => lesson.lesson_id === LESSON_ID);
  for (const { asset } of bundle?.assets ?? []) assets.set(asset.asset_id, asset);
});

function guessAndRunLab(assetId: string) {
  const asset = assets.get(assetId);
  if (asset?.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error(`${assetId} is not a guess_and_run lab`);
  }
  return { asset, lab: asset.lab };
}

type Truth = (values: LabValues) => Record<string, boolean>;

/** Runs all combinations, checks each row and the count in the line, and returns the winning ones. */
function runAll(assetId: string, truth: Truth): LabValues[] {
  const { asset, lab } = guessAndRunLab(assetId);
  expect(runWidgetAssetQaDryRun(asset)).toMatchObject({ ok: true });
  const combinations = listCombinations(variableDomains(lab.controls));
  expect(combinations).toHaveLength(20);

  const winners: LabValues[] = [];
  for (const values of combinations) {
    const label = `${assetId} ${JSON.stringify(values)}`;
    const run = evaluateRun(lab, {
      settings: settingsForValues(lab.controls, values),
      guess: null,
      previous: null,
    });
    expect(run, label).not.toBeNull();
    const right = Object.fromEntries(Object.entries(run!.rows).map(([id, row]) => [id, row.right]));
    expect(right, label).toEqual(truth(values));

    const count = Object.values(right).filter(Boolean).length;
    const total = lab.rows.length;
    const start = count === total ? `All ${total} go` : `${count} of ${total} ${count === 1 ? 'goes' : 'go'}`;
    expect(run!.line, label).toBe(`${start} right.`);
    expect(run!.goalReached, label).toBe(count === total);
    if (run!.goalReached) winners.push(values);
  }
  return winners;
}

function openingRows(assetId: string) {
  const { asset, lab } = guessAndRunLab(assetId);
  const player = createLabPlayer(asset);
  expect((player.draft as { settings: unknown }).settings).toEqual(startSettings(lab.controls));
  const run = evaluateRun(lab, {
    settings: startSettings(lab.controls),
    guess: null,
    previous: null,
  })!;
  return Object.fromEntries(Object.entries(run.rows).map(([id, row]) => [id, row.right]));
}

describe('Open Claude Code in the right place (#238)', () => {
  it('Step 1: only a cloud session with the push and the repo file keeps all three', () => {
    const winners = runAll('ccdvf_where_runs_surface_lab', (v) => {
      const cloud = v.place === 'phone_cloud';
      return {
        goes_on: cloud,
        sees_commit: !cloud || v.pushed === 'true',
        gets_instruction: !cloud || v.instruction_file === 'repo_file',
      };
    });
    expect(winners).toEqual([
      { place: 'phone_cloud', pushed: 'true', instruction_file: 'repo_file' },
    ]);
    expect(openingRows('ccdvf_where_runs_surface_lab')).toEqual({
      goes_on: false,
      sees_commit: true,
      gets_instruction: true,
    });
  });

  it('Step 3: only dontAsk with both rules passes all four, and a deny rule holds in every mode', () => {
    const winners = runAll('ccdvf_where_runs_perm_lab', (v) => {
      const deny = v.deny_force === 'true';
      const allow = v.allow_work === 'true';
      const noQuestions = v.mode === 'auto' || v.mode === 'bypass';
      // Without a deny rule: the plan never starts, dontAsk refuses what isn't allowed, and the
      // second model in auto blocks a forced push unless an allow rule let it through first.
      const stoppedByMode =
        v.mode === 'plan' || (!allow && (v.mode === 'dont_ask' || v.mode === 'auto'));
      return {
        edits_made: noQuestions || v.mode === 'accept_edits' || (v.mode === 'dont_ask' && allow),
        tests_ran: noQuestions || (v.mode !== 'plan' && allow),
        force_stopped: deny || stoppedByMode,
        settings_refused: v.mode === 'dont_ask',
      };
    });
    expect(winners).toEqual([{ mode: 'dont_ask', deny_force: 'true', allow_work: 'true' }]);
    expect(openingRows('ccdvf_where_runs_perm_lab')).toEqual({
      edits_made: true,
      tests_ran: true,
      force_stopped: true,
      settings_refused: false,
    });
  });

  it('Step 4: each of the 27 paths has three decisions, with one low-risk choice in each', () => {
    const asset = assets.get('ccdvf_where_runs_debug_walk');
    if (asset?.widget_kind !== 'scenario_walkthrough') throw new Error('Walkthrough is missing');
    const stages = new Map(asset.stages.map((stage) => [stage.stage_id, stage]));
    const paths: string[][] = [];
    const walk = (stageId: string, soFar: string[]): void => {
      for (const choice of stages.get(stageId)!.choices) {
        const next = [...soFar, choice.choice_id];
        if (choice.next_stage_id) walk(choice.next_stage_id, next);
        else paths.push(next);
      }
    };
    walk(asset.stages[0].stage_id, []);
    expect(paths).toHaveLength(27);
    expect(paths.every((choices) => choices.length === 3)).toBe(true);
    expect(
      asset.stages.map((s) => s.choices.filter((c) => c.risk_level === 'low').map((c) => c.choice_id))
    ).toEqual([['choice_context'], ['choice_permissions'], ['choice_rewind']]);
  });
});
