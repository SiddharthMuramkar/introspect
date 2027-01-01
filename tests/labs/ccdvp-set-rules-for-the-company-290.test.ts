import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { LessonSchema, WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import type { LabAsset } from './lab-samples';

/**
 * #290: "Set rules for every developer in the company". Runs every combination of both labs:
 * 16 in Step 2 and 8 in Step 3.
 */

type RunPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const COURSE_DIR = path.resolve(process.cwd(), 'content/courses/ccdv-p');
const TOPIC = 'ccdvp-unattended-and-company';

function readYaml(relPath: string): unknown {
  return parseYaml(fs.readFileSync(path.join(COURSE_DIR, relPath), 'utf8'));
}

const readAsset = (assetId: string) =>
  WidgetAssetSchema.parse(readYaml(`assets/${TOPIC}/${assetId}.yaml`));
const readLesson = () =>
  LessonSchema.parse(readYaml(`lessons/${TOPIC}/ccdvp-set-rules-for-the-company.yaml`));
const openLab = (assetId: string) =>
  createLabPlayer(readAsset(assetId) as LabAsset) as unknown as RunPlayer;

/** Runs one combination in a fresh lab, and checks the goal against the expected rows. */
function runOnce(assetId: string, settings: Record<string, string>, rows: Record<string, boolean>) {
  const player = openLab(assetId);
  expect(player.screen.run).toBeNull();
  player.act({ type: 'run' }, { settings, guess: 'guess_none' });
  const run = player.screen.run!;
  const label = JSON.stringify(settings);
  expect(Object.keys(run.rows).sort(), label).toEqual(Object.keys(rows).sort());
  for (const [rowId, right] of Object.entries(rows)) {
    expect(run.rows[rowId].right, `${label} ${rowId}`).toBe(right);
  }
  const rightCount = Object.values(rows).filter(Boolean).length;
  expect(run.goalReached, label).toBe(rightCount === 4);
  expect(player.completed, label).toBe(rightCount === 4);
  return { run, rightCount };
}

function expectedCount(line: string): number {
  if (line.startsWith('None')) return 0;
  return line.startsWith('All four') ? 4 : Number(line[0]);
}

describe('ccdvp-set-rules-for-the-company (#290)', () => {
  it.each([
    'ccdvp_company_rule_arrived',
    'ccdvp_company_close_the_holes',
    'ccdvp_company_gateway_and_telemetry',
    'ccdvp_company_share_a_skill',
  ])('%s passes the QA dry run', (assetId) => {
    const dryRun = runWidgetAssetQaDryRun(readAsset(assetId), 'ccdvp-d8');
    expect(dryRun.errors).toEqual([]);
    expect(dryRun.ok).toBe(true);
  });

  it('opens both labs on the setting in which nothing works', () => {
    expect(openLab('ccdvp_company_close_the_holes').draft.settings).toEqual({
      match_by: 'by_name',
      server_lists: 'all_lists',
      bypass_mode: 'not_set',
      rule_lists: 'all_rules',
    });
    expect(openLab('ccdvp_company_gateway_and_telemetry').draft.settings).toEqual({
      sent_data: 'numbers_only',
      gateway_rule: 'shell_variable',
      laptop_key: 'provider_key',
    });
  });

  it('Step 2: in all 16 combinations, each lock closes only its own hole', () => {
    const byCount = [0, 0, 0, 0, 0];
    const whys = new Set<string>();
    for (const match_by of ['by_name', 'by_address']) {
      for (const server_lists of ['all_lists', 'bank_list']) {
        for (const bypass_mode of ['not_set', 'disabled']) {
          for (const rule_lists of ['all_rules', 'bank_rules']) {
            const { run, rightCount } = runOnce(
              'ccdvp_company_close_the_holes',
              { match_by, server_lists, bypass_mode, rule_lists },
              {
                copied_name: match_by === 'by_address',
                longer_list: server_lists === 'bank_list',
                bypass_flag: bypass_mode === 'disabled',
                wide_rule: rule_lists === 'bank_rules',
              }
            );
            expect(expectedCount(run.line), run.line).toBe(rightCount);
            byCount[rightCount] += 1;
            whys.add(run.why);
          }
        }
      }
    }
    expect(byCount).toEqual([1, 4, 6, 4, 1]);
    expect(whys.size).toBe(16);
  });

  it('Step 3: in all 8 combinations, events help two wishes and the other settings one each', () => {
    const byCount = [0, 0, 0, 0, 0];
    const whys = new Set<string>();
    for (const sent_data of ['numbers_only', 'with_events']) {
      for (const gateway_rule of ['shell_variable', 'managed_rule']) {
        for (const laptop_key of ['provider_key', 'gateway_key']) {
          const { run, rightCount } = runOnce(
            'ccdvp_company_gateway_and_telemetry',
            { sent_data, gateway_rule, laptop_key },
            {
              blocked_hooks: sent_data === 'with_events',
              private_key: gateway_rule === 'managed_rule',
              change_provider: laptop_key === 'gateway_key',
              failed_request: sent_data === 'with_events',
            }
          );
          expect(expectedCount(run.line), run.line).toBe(rightCount);
          byCount[rightCount] += 1;
          whys.add(run.why);
        }
      }
    }
    expect(byCount).toEqual([1, 2, 2, 2, 1]);
    expect(whys.size).toBe(8);
  });

  it('Step 1 asks for exactly two answers, and Step 4 has one low-risk choice in each decision', () => {
    const check = readAsset('ccdvp_company_rule_arrived');
    if (check.widget_kind !== 'concept_check') throw new Error('Step 1 has no Concept Check');
    expect(check.check_kind).toBe('multi_select');
    expect(check.pick_count).toBe(2);
    expect(check.server_only.correct_option_ids).toHaveLength(2);

    const walk = readAsset('ccdvp_company_share_a_skill');
    if (walk.widget_kind !== 'scenario_walkthrough') throw new Error('Step 4 has no walkthrough');
    expect(walk.stages).toHaveLength(3);
    walk.stages.forEach((stage, i) => {
      expect(stage.choices.filter((c) => c.risk_level === 'low')).toHaveLength(1);
      const next = walk.stages[i + 1]?.stage_id ?? null;
      for (const choice of stage.choices) expect(choice.next_stage_id).toBe(next);
    });
  });

  it('each recall twin belongs to its quiz question and Step, and turns a wrong answer into the right one', () => {
    // The right label of the twin, and the same idea among the wrong labels of its quiz question.
    const flipped = [
      [1, /^Write the admin page's rules into a file/, /^Write the admin page's rules into the file/],
      [2, /allowManagedPermissionRulesOnly/, /allowManagedPermissionRulesOnly/],
      [3, /in a sandbox, and look at each address/, /in a sandbox, and look at each address/],
    ] as const;
    for (const [n, twinRight, quizWrong] of flipped) {
      const quiz = readAsset(`ccdvp_company_quiz_${n}`);
      const twin = readAsset(`ccdvp_company_quiz_${n}_twin`);
      if (quiz.widget_kind !== 'concept_check' || twin.widget_kind !== 'concept_check') {
        throw new Error(`Quiz ${n} is no Concept Check`);
      }
      expect(twin.twin_of_asset_id).toBe(quiz.asset_id);
      expect(twin.covers_beat_id).toBe(quiz.covers_beat_id);
      const right = twin.options.filter((o) =>
        twin.server_only.correct_option_ids.includes(o.option_id)
      );
      expect(right.map((o) => twinRight.test(o.label))).toEqual([true]);
      const wrong = quiz.options.filter(
        (o) => !quiz.server_only.correct_option_ids.includes(o.option_id)
      );
      expect(wrong.filter((o) => quizWrong.test(o.label))).toHaveLength(1);
    }
  });

  it('pins exactly the sources of the facts that name a Step, and each fact is one sentence', () => {
    const lesson = readLesson();
    expect(lesson.checked_facts).toHaveLength(3);
    for (const fact of lesson.checked_facts ?? []) {
      expect(fact.fact, fact.id).not.toMatch(/[.!?]\s+\S/);
    }
    for (const beat of lesson.teaching_beats) {
      const sources = (lesson.checked_facts ?? [])
        .filter((fact) => fact.steps.includes(beat.beat_id))
        .flatMap((fact) => fact.sources);
      expect([...(beat.pinned_source_refs ?? [])].sort(), beat.beat_id).toEqual(
        [...new Set(sources)].sort()
      );
    }
  });

  it('uses each exam word in its own Step, and keeps "Try it" to 30 words', () => {
    const lesson = readLesson();
    const { entries } = readYaml('exam-words.yaml') as {
      entries: Array<{ word: string; lesson_id: string; step_number: number }>;
    };
    const own = entries.filter((e) => e.lesson_id === lesson.lesson_id);
    expect(own.map((e) => e.word)).toEqual([
      'gateway routing',
      'managed settings',
      'MCP allowlist',
      'quality and safety bar',
      'telemetry',
    ]);
    for (const { word, step_number } of own) {
      const { explain } = lesson.teaching_beats[step_number - 1].learner!;
      expect(explain.toLowerCase(), `Step ${step_number}`).toContain(word.toLowerCase());
    }
    for (const beat of lesson.teaching_beats) {
      expect(beat.learner!.try_it.split(/\s+/).length, beat.beat_id).toBeLessThanOrEqual(30);
    }
  });
});
