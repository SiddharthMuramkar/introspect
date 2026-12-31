import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { LessonSchema, WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** Ticket #249: every combination of the two labs of "See what really reaches Claude". */

const COURSE = path.resolve(process.cwd(), 'content/courses/ccdv-f');
const ASSETS = path.join(COURSE, 'assets/ccdvf-production');
const RULE_LAB = 'ccdvf_reach_rule_lab';
const CI_LAB = 'ccdvf_reach_ci_lab';

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type Settings = GuessAndRunDraft['settings'];

const readYaml = (file: string): unknown => parseYaml(fs.readFileSync(file, 'utf8'));
const readAsset = (id: string) => WidgetAssetSchema.parse(readYaml(path.join(ASSETS, `${id}.yaml`)));
function readLab(id: string) {
  const asset = readAsset(id);
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error(`${id} is not a guess_and_run lab`);
  }
  return { ...asset, lab: asset.lab };
}
const openLab = (id: string) => createLabPlayer(readLab(id)) as unknown as Player;

function run(id: string, settings: Settings) {
  const player = openLab(id);
  player.act({ type: 'run' }, { settings, guess: 'guess_some' });
  const shown = player.screen.run!;
  return {
    right: Object.fromEntries(Object.entries(shown.rows).map(([row, r]) => [row, r.right])),
    line: shown.line,
    note: shown.note,
    completed: player.completed,
  };
}
const countRight = (rows: Record<string, boolean>) => Object.values(rows).filter(Boolean).length;
const lineStart = (count: number) =>
  count === 0 ? 'None' : count === 4 ? 'All 4' : `${count} of 4`;

const YES_NO = [false, true];
const RULE_RUNS = YES_NO.flatMap((repo_file) =>
  YES_NO.flatMap((personal_file) =>
    YES_NO.map((app_system) => ({ repo_file, personal_file, app_system }))
  )
);
const CI_RUNS = ['personal', 'shared', 'shared_plus_flag'].flatMap((where_allowed) =>
  ['p', 'p_bare'].map((ci_start) => ({ where_allowed, ci_start }))
);

describe('Step 1: who gets the rule', () => {
  it('passes the dry run of all 8 combinations and the reset', () => {
    const result = guessAndRunForm.dryRun(readLab(RULE_LAB).lab, () => openLab(RULE_LAB));
    expect(result.problems).toEqual([]);
    expect(result.played).toHaveLength(RULE_RUNS.length + 1);
  });

  it.each(RULE_RUNS)('repo $repo_file, personal $personal_file, app $app_system', (ticks) => {
    const shown = run(RULE_LAB, { rule_places: ticks });
    expect(shown.right).toEqual({
      laptop: ticks.repo_file || ticks.personal_file,
      cloud: ticks.repo_file,
      colleague: ticks.repo_file,
      api_app: ticks.app_system,
    });
    const count = countRight(shown.right);
    expect(shown.line.startsWith(lineStart(count)), shown.line).toBe(true);
    expect(shown.completed).toBe(count === 4);
  });

  it('opens on the personal file alone, which reaches one place', () => {
    const { draft } = openLab(RULE_LAB);
    expect(draft.settings).toEqual({
      rule_places: { repo_file: false, personal_file: true, app_system: false },
    });
    expect(countRight(run(RULE_LAB, draft.settings).right)).toBe(1);
  });

  it('has two winners, and warns about the second copy in one of them', () => {
    const winners = RULE_RUNS.filter((ticks) => run(RULE_LAB, { rule_places: ticks }).completed);
    expect(winners).toEqual([
      { repo_file: true, personal_file: false, app_system: true },
      { repo_file: true, personal_file: true, app_system: true },
    ]);
    expect(run(RULE_LAB, { rule_places: winners[1] }).note).toContain('they disagree');
  });
});

describe('Step 4: one change in the CI job', () => {
  it('passes the dry run of all 6 combinations and the reset', () => {
    const result = guessAndRunForm.dryRun(readLab(CI_LAB).lab, () => openLab(CI_LAB));
    expect(result.problems).toEqual([]);
    expect(result.played).toHaveLength(CI_RUNS.length + 1);
  });

  it.each(CI_RUNS)('$where_allowed with $ci_start', (settings) => {
    const shown = run(CI_LAB, settings);
    expect(shown.right).toEqual({
      laptop_tests: true,
      colleague_tests: settings.where_allowed !== 'personal',
      ci_tests: settings.where_allowed === 'shared_plus_flag',
      ci_hook: settings.ci_start === 'p',
    });
    const count = countRight(shown.right);
    expect(shown.line.startsWith(lineStart(count)), shown.line).toBe(true);
    expect(shown.completed).toBe(count === 4);
  });

  it('opens on the repo file with claude -p, where only the CI tests fail', () => {
    const { draft } = openLab(CI_LAB);
    expect(draft.settings).toEqual({ where_allowed: 'shared', ci_start: 'p' });
    const { right } = run(CI_LAB, draft.settings);
    expect(Object.keys(right).filter((row) => !right[row])).toEqual(['ci_tests']);
  });

  it('has one winner', () => {
    expect(CI_RUNS.filter((settings) => run(CI_LAB, settings).completed)).toEqual([
      { where_allowed: 'shared_plus_flag', ci_start: 'p' },
    ]);
  });
});

describe('the Lesson', () => {
  const lesson = LessonSchema.parse(
    readYaml(path.join(COURSE, 'lessons/ccdvf-production/ccdvf-what-reaches-claude.yaml'))
  );

  it('passes the dry run of every widget, quiz question and recall twin', () => {
    const ids = fs
      .readdirSync(ASSETS)
      .filter((file) => file.startsWith('ccdvf_reach_'))
      .map((file) => path.basename(file, '.yaml'));
    expect(ids).toHaveLength(10);
    for (const id of ids) expect(runWidgetAssetQaDryRun(readAsset(id)).errors, id).toEqual([]);
  });

  it('keeps every Step within 60 to 120 words and every try_it within 30', () => {
    const words = (text: string) => text.trim().split(/\s+/).length;
    expect(lesson.teaching_beats).toHaveLength(4);
    for (const beat of lesson.teaching_beats) {
      expect(words(beat.learner!.explain), beat.beat_id).toBeGreaterThanOrEqual(60);
      expect(words(beat.learner!.explain), beat.beat_id).toBeLessThanOrEqual(120);
      expect(words(beat.learner!.try_it), beat.beat_id).toBeLessThanOrEqual(30);
    }
  });
});
