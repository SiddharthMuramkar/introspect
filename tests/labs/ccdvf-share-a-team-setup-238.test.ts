import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { LessonSchema, WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import type { LabAsset } from './lab-samples';

/**
 * #238: "Share your Claude Code setup with the team". Runs every combination of both labs:
 * 16 in Step 1 (change a fact) and 8 in Step 3 (guess and run).
 */

type FactPlayer = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
type RunPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const COURSE_DIR = path.resolve(process.cwd(), 'content/courses/ccdv-f');

function readYaml(relPath: string): unknown {
  return parseYaml(fs.readFileSync(path.join(COURSE_DIR, relPath), 'utf8'));
}

function readAsset(assetId: string) {
  return WidgetAssetSchema.parse(readYaml(`assets/ccdvf-claude-code/${assetId}.yaml`));
}

const readLesson = () =>
  LessonSchema.parse(readYaml('lessons/ccdvf-claude-code/ccdvf-share-a-team-setup.yaml'));
const openHomeLab = () =>
  createLabPlayer(readAsset('ccdvf_team_setup_home_lab') as LabAsset) as unknown as FactPlayer;
const openPluginLab = () =>
  createLabPlayer(readAsset('ccdvf_team_setup_plugin_lab') as LabAsset) as unknown as RunPlayer;

const FACT_IDS = ['must_hold', 'shape', 'volume', 'emphasis'] as const;
const STATES: readonly FactState[] = ['start', 'other'];

/** The order of the three questions in the Step's text. */
function expectedForm(facts: Record<(typeof FACT_IDS)[number], FactState>): string {
  if (facts.must_hold === 'start') return 'hook';
  if (facts.shape === 'other') return 'rule_file';
  return facts.volume === 'other' ? 'subagent_file' : 'skill';
}

/** Plays the first task and the three switch rounds, and stops at the trick round. */
function playToTrickRound(): FactPlayer {
  const player = openHomeLab();
  player.act({ type: 'click_sentence', sentenceId: 'must_hold' });
  for (const [factId, best] of [
    ['must_hold', 'skill'],
    ['volume', 'subagent_file'],
    ['shape', 'rule_file'],
  ] as const) {
    player.act({ type: 'next' });
    expect(player.screen.phase).toBe('switch');
    player.act({ type: 'switch_fact', factId, to: 'other' });
    expect(player.screen.solved).toBe(true);
    expect(player.screen.bestAnswerId).toBe(best);
  }
  player.act({ type: 'next' });
  return player;
}

describe('ccdvf-share-a-team-setup (#238)', () => {
  it.each(['ccdvf_team_setup_home_lab', 'ccdvf_team_setup_plugin_lab'])(
    '%s passes the QA dry run',
    (assetId) => {
      const dryRun = runWidgetAssetQaDryRun(readAsset(assetId), 'ccdvf-d3');
      expect(dryRun.errors).toEqual([]);
      expect(dryRun.ok).toBe(true);
    }
  );

  it('Step 1: opens on the hook, and only the mandatory-job sentence decides', () => {
    const player = openHomeLab();
    expect(player.screen.bestAnswerId).toBe('hook');
    expect(player.screen.answers.map((a) => a.text)).toEqual([
      'Rule file',
      'Hook',
      'Skill',
      'Subagent file',
    ]);
    for (const sentenceId of ['the_job', 'shape', 'volume', 'emphasis']) {
      player.act({ type: 'click_sentence', sentenceId });
      expect(player.screen.reply?.tone, sentenceId).toBe('wrong');
      expect(player.screen.solved, sentenceId).toBe(false);
    }
    player.act({ type: 'click_sentence', sentenceId: 'must_hold' });
    expect(player.screen.reply?.tone).toBe('right');
    expect(player.screen.solved).toBe(true);
  });

  it('Step 1: capital letters change nothing in the trick round', () => {
    const player = playToTrickRound();
    expect(player.screen.phase).toBe('trick');
    expect(player.screen.bestAnswerId).toBeNull();
    expect(player.screen.facts?.emphasis.state).toBe('other');
    player.act({ type: 'pick_answer', answerId: 'rule_file' });
    expect(player.screen.phase).toBe('free');
    expect(player.completed).toBe(true);
    expect(player.screen.summary).toHaveLength(4);

    const wrong = playToTrickRound();
    wrong.act({ type: 'pick_answer', answerId: 'hook' });
    expect(wrong.screen.reply?.tone).toBe('wrong');
    expect(wrong.screen.bestAnswerId).toBe('rule_file');
  });

  it('Step 1: all 16 combinations follow the order of the three questions', () => {
    const player = playToTrickRound();
    player.act({ type: 'pick_answer', answerId: 'rule_file' });

    const seen: Record<string, number> = {};
    let played = 0;
    for (const must_hold of STATES) {
      for (const shape of STATES) {
        for (const volume of STATES) {
          for (const emphasis of STATES) {
            const facts = { must_hold, shape, volume, emphasis };
            for (const factId of FACT_IDS) {
              if (player.screen.facts?.[factId].state !== facts[factId]) {
                player.act({ type: 'switch_fact', factId, to: facts[factId] });
              }
            }
            const best = expectedForm(facts);
            expect(player.screen.bestAnswerId, JSON.stringify(facts)).toBe(best);
            seen[best] = (seen[best] ?? 0) + 1;
            played += 1;
          }
        }
      }
    }
    expect(played).toBe(16);
    expect(seen).toEqual({ hook: 8, rule_file: 4, subagent_file: 2, skill: 2 });
  });

  it('Step 3: all 8 combinations, each row depends on one setting, and one of them reaches the goal', () => {
    const lines: Record<string, number> = {};
    const whys = new Set<string>();
    let played = 0;
    for (const skills_place of ['inside_meta', 'plugin_top']) {
      for (const script_place of ['open_project', 'plugin_folder']) {
        for (const raise_version of [false, true]) {
          const player = openPluginLab();
          expect(player.screen.run).toBeNull();
          expect(player.draft.settings).toEqual({
            skills_place: 'inside_meta',
            script_place: 'open_project',
            release_steps: { raise_version: false },
          });
          player.act(
            { type: 'run' },
            {
              settings: { skills_place, script_place, release_steps: { raise_version } },
              guess: 'guess_none',
            }
          );
          const run = player.screen.run!;
          const right = [
            skills_place === 'plugin_top',
            script_place === 'plugin_folder',
            raise_version,
          ];
          expect([
            run.rows.skill_shows.right,
            run.rows.hook_runs.right,
            run.rows.fix_arrives.right,
          ]).toEqual(right);
          expect(run.goalReached).toBe(right.every(Boolean));
          expect(player.completed).toBe(right.every(Boolean));
          lines[run.line] = (lines[run.line] ?? 0) + 1;
          whys.add(run.why);
          played += 1;
        }
      }
    }
    expect(played).toBe(8);
    expect(whys.size).toBe(8);
    expect(lines).toEqual({
      'Nothing works for the colleague.': 1,
      '1 of 3 works.': 3,
      '2 of 3 work.': 3,
      'All three work for the colleague.': 1,
    });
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
      'distribution',
      'extension mechanism',
      'packaging',
      'Rules file',
      'subagent',
    ]);
    for (const { word, step_number } of own) {
      const { explain } = lesson.teaching_beats[step_number - 1].learner!;
      expect(explain, `Step ${step_number}`).toContain(word);
    }
    for (const beat of lesson.teaching_beats) {
      expect(beat.learner!.try_it.split(/\s+/).length, beat.beat_id).toBeLessThanOrEqual(30);
    }
  });
});
