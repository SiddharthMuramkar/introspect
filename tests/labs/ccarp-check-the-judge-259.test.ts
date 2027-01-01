import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import {
  ConceptCheckAssetSchema,
  LessonSchema,
  ScenarioWalkthroughAssetSchema,
  WidgetAssetSchema,
} from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { findBestAnswer } from '@/lib/labs/what-if-lab/change-a-fact/evaluate';
import { changeAFactForm } from '@/lib/labs/what-if-lab/change-a-fact/server';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** #259: every combination of the two labs in `ccarp-check-the-judge` (16 + 8), and its numbers. */

type BiasPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type DriftPlayer = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;

const COURSE = path.resolve(process.cwd(), 'content/courses/ccar-p');
const TOPIC = 'ccarp-test-before-launch';
const readYaml = (relPath: string): unknown =>
  parseYaml(fs.readFileSync(path.join(COURSE, relPath), 'utf8'));
const readRaw = (assetId: string) => readYaml(`assets/${TOPIC}/${assetId}.yaml`);
const check = (assetId: string) => ConceptCheckAssetSchema.parse(readRaw(assetId));
const rightLabel = (assetId: string) => {
  const { options, server_only } = check(assetId);
  expect(server_only.correct_option_ids).toHaveLength(1);
  return options.find((o) => o.option_id === server_only.correct_option_ids[0])!.label;
};
/** Cells of a Markdown table, without its two head lines. */
const tableRows = (assetId: string) =>
  check(assetId)
    .code_snippet!.trim()
    .split('\n')
    .slice(2)
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));

describe('ccarp_check_judge_labels_walk: the numbers of the three decisions', () => {
  const { stages } = ScenarioWalkthroughAssetSchema.parse(readRaw('ccarp_check_judge_labels_walk'));
  const consequence = (stageId: string, choiceId: string) =>
    stages
      .find((s) => s.stage_id === stageId)!
      .choices.find((c) => c.choice_id === choiceId)!.consequence_markdown;
  const stagePrompt = (stageId: string) =>
    stages.find((s) => s.stage_id === stageId)!.prompt_markdown.replace(/\s+/g, ' ');
  /** Cohen's kappa of two people who pass these shares and agree on the share `observed`. */
  const kappa = (observed: number, passA: number, passB: number) => {
    const luck = passA * passB + (1 - passA) * (1 - passB);
    return (observed - luck) / (1 - luck);
  };

  it('counts the agreement that luck gives when each lead passes 40 of 50', () => {
    const passed = 40 / 50;
    const luck = passed * passed + (1 - passed) * (1 - passed);
    expect(Math.round(luck * 50)).toBe(34);
    const text = consequence('stage_labels', 'mark_again').replace(/\s+/g, ' ');
    expect(text).toContain('agree on only 36 of 50');
    expect(text).toContain('Each lead passed 40 replies');
    expect(text).toContain('luck alone already gives about 34');
    expect(kappa(36 / 50, 40 / 50, 40 / 50)).toBeCloseTo(0.125);
    expect(text).toContain('kappa is only about 0.1');
  });

  it('takes luck away from the 47 of the leads and the 46 of the judge', () => {
    // The leads differ on 3 replies, so they can't both fail 10. One of them fails 9 or 11.
    for (const passes of [39 / 50, 41 / 50]) {
      expect(kappa(47 / 50, 40 / 50, passes)).toBeCloseTo(0.8, 1);
    }
    expect(stagePrompt('stage_rubric')).toContain('on 47, a kappa of about 0.8');
    // The leads fail 10. The judge passes 4 of these and no good reply fails, so it passes 44.
    expect(kappa(46 / 50, 40 / 50, 44 / 50)).toBeCloseTo(0.7, 1);
    expect(stagePrompt('stage_gate')).toContain('the leads failed 10 of the 50 replies');
    expect(consequence('stage_gate', 'keep').replace(/\s+/g, ' ')).toContain('about 0.7, not 0.8');
  });

  it('shows one safe choice for each decision, never twice in the same place', () => {
    const places = stages.map((s) => s.choices.findIndex((c) => c.risk_level === 'low'));
    expect(stages.every((s) => s.choices.filter((c) => c.risk_level === 'low').length === 1)).toBe(
      true
    );
    expect(new Set(places).size).toBe(3);
  });

  it('gives a judge that passes every reply 88% agreement and a kappa of 0', () => {
    expect(kappa(88 / 100, 100 / 100, 88 / 100)).toBe(0);
  });
});

describe('ccarp_check_judge_bias_lab: 2 × 2 × 2 × 2 = 16 combinations', () => {
  const asset = WidgetAssetSchema.parse(readRaw('ccarp_check_judge_bias_lab'));
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('not a guess_and_run lab');
  }
  const { lab } = asset;
  const open = () => createLabPlayer(asset) as unknown as BiasPlayer;
  /** The one change that each pair needs. */
  const NEEDS = {
    pair_place: 'both_orders',
    pair_length: 'length_rule',
    pair_own: 'other_model',
    pair_close: 'three_votes',
  } as const;
  const TICKS = ['three_votes', 'both_orders', 'length_rule', 'other_model'] as const;
  type Ticks = Record<(typeof TICKS)[number], boolean>;
  const ALL = Array.from(
    { length: 16 },
    (_, bits) => Object.fromEntries(TICKS.map((id, i) => [id, Boolean((bits >> i) & 1)])) as Ticks
  );

  function run(changes: Ticks) {
    const player = open();
    player.act({ type: 'run' }, { settings: { changes }, guess: 'on_one_two' });
    return { shown: player.screen.run!, completed: player.completed };
  }

  it('passes the dry run of all 16 combinations and the reset', () => {
    const result = guessAndRunForm.dryRun(lab, open);
    expect(result.problems).toEqual([]);
    expect(result.played).toHaveLength(16 + 1);
  });

  it('opens with no tick and no result', () => {
    const player = open();
    expect(player.draft.settings).toEqual({
      changes: { three_votes: false, both_orders: false, length_rule: false, other_model: false },
    });
    expect(player.screen.run).toBeNull();
    expect(run(ALL[0]).shown.line).toBe('You can trust it on none of the 4 pairs.');
  });

  it('repairs each pair with its own change only, and wins with all four', () => {
    const winners: Ticks[] = [];
    for (const changes of ALL) {
      const label = JSON.stringify(changes);
      const { shown, completed } = run(changes);
      let repaired = 0;
      for (const [pair, change] of Object.entries(NEEDS)) {
        const { right, text } = shown.rows[pair];
        expect(right, `${label} ${pair}`).toBe(changes[change]);
        if (right) repaired += 1;
        // A row names three votes or both orders only when they are ticked
        if (/three votes|all votes|most of the votes/.test(text)) {
          expect(changes.three_votes, `${label} ${pair}: ${text}`).toBe(true);
        }
        if (/both orders|double win/.test(text)) {
          expect(changes.both_orders, `${label} ${pair}: ${text}`).toBe(true);
        }
      }
      expect(shown.line, label).toBe(
        repaired === 0
          ? 'You can trust it on none of the 4 pairs.'
          : repaired === 4
            ? 'You can trust it on all 4 pairs.'
            : `You can trust it on ${repaired} of 4 pairs.`
      );
      if (repaired === 3) {
        expect(shown.why, label).toContain(changes.three_votes ? 'One habit is left' : 'No habit');
      }
      // No result speaks of something that stayed or came back, because the order of ticks is free
      expect(shown.why, label).not.toMatch(/\b(?:still|again)\b/);
      expect(completed, label).toBe(repaired === 4);
      if (completed) winners.push(changes);
    }
    expect(winners).toEqual([
      { three_votes: true, both_orders: true, length_rule: true, other_model: true },
    ]);
  });
});

describe('ccarp_check_judge_fault_check: the table of the two runs', () => {
  it('shows a judge that prefers the first place, and two prompts that are about equal', () => {
    const runs = tableRows('ccarp_check_judge_fault_check').map(([, first, a, b]) => ({
      first,
      A: Number(a),
      B: Number(b),
    }));
    expect(runs.map((r) => r.first)).toEqual(['B', 'A']);
    for (const r of runs) {
      expect(r.A + r.B).toBe(100);
      expect(r[r.first as 'A' | 'B']).toBeGreaterThan(60);
    }
    expect(runs[0].B + runs[1].B).toBe(105);
    expect(rightLabel('ccarp_check_judge_fault_check')).toContain('both orders');
  });
});

describe('ccarp_check_judge_drift_lab: 2 × 2 × 2 = 8 combinations', () => {
  const asset = WidgetAssetSchema.parse(readRaw('ccarp_check_judge_drift_lab'));
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
    throw new Error('not a change_a_fact lab');
  }
  const { lab } = asset;
  const open = () => createLabPlayer(asset) as unknown as DriftPlayer;
  const FACTS = ['app_version', 'old_replies', 'questions'] as const;
  type Facts = Record<(typeof FACTS)[number], FactState>;
  const ALL = Array.from(
    { length: 8 },
    (_, bits) =>
      Object.fromEntries(FACTS.map((id, i) => [id, (bits >> i) & 1 ? 'other' : 'start'])) as Facts
  );

  /** The judge comes first, then the questions, then the app. */
  const expectedBest = (facts: Facts) =>
    facts.old_replies === 'other'
      ? 'repair_judge'
      : facts.questions === 'other'
        ? 'same_questions'
        : 'inspect_app';

  it('passes the dry run', () => {
    expect(changeAFactForm.dryRun(lab, open).problems).toEqual([]);
  });

  it('gives each of the 8 combinations the answer of the rule, without the app version', () => {
    const seen: Record<string, number> = {};
    for (const facts of ALL) {
      const { best, why } = findBestAnswer(lab, facts);
      expect(best, JSON.stringify(facts)).toBe(expectedBest(facts));
      const flipped = { ...facts, app_version: facts.app_version === 'start' ? 'other' : 'start' };
      expect(findBestAnswer(lab, flipped as Facts).best, JSON.stringify(facts)).toBe(best);
      if (best === 'repair_judge') expect(why).toContain('Until then');
      // Old and new replies get the same 79% only from one judge on the same questions
      if (why.includes('the same 79%')) {
        expect(facts).toMatchObject({ old_replies: 'other', questions: 'start' });
      }
      seen[best] = (seen[best] ?? 0) + 1;
    }
    expect(seen).toEqual({ inspect_app: 2, same_questions: 2, repair_judge: 4 });
  });

  it('opens on the app, and only the saved replies tell if the judge moved', () => {
    const player = open();
    expect(player.screen).toMatchObject({ phase: 'find', bestAnswerId: 'inspect_app' });
    expect(lab.sentences.filter((s) => s.decides).map((s) => s.id)).toEqual(['old_replies']);
    for (const sentenceId of ['score', 'app_version', 'questions']) {
      player.act({ type: 'click_sentence', sentenceId });
      expect(player.screen.solved, sentenceId).toBe(false);
    }
  });

  it('plays the three rounds, then shows each of the 8 combinations in free play', () => {
    const player = open();
    player.act({ type: 'click_sentence', sentenceId: 'old_replies' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'questions', to: 'other' });
    expect(player.screen).toMatchObject({ solved: true, bestAnswerId: 'same_questions' });
    player.act({ type: 'next' });
    expect(player.screen).toMatchObject({
      phase: 'trick',
      facts: { app_version: { state: 'other' } },
    });
    player.act({ type: 'pick_answer', answerId: 'same_questions' });
    expect(player.screen.solved).toBe(true);
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'old_replies', to: 'other' });
    expect(player.screen).toMatchObject({ phase: 'free', bestAnswerId: 'repair_judge' });
    expect(player.completed).toBe(true);

    for (const facts of ALL) {
      for (const factId of FACTS) {
        if (player.screen.facts![factId].state !== facts[factId]) {
          player.act({ type: 'switch_fact', factId, to: facts[factId] });
        }
      }
      expect(player.screen.bestAnswerId, JSON.stringify(facts)).toBe(expectedBest(facts));
    }
  });
});

describe('ccarp-check-the-judge: the Lesson, its quiz and its recall twins', () => {
  const lessonPath = `lessons/${TOPIC}/ccarp-check-the-judge.yaml`;
  const lesson = LessonSchema.parse(readYaml(lessonPath));

  it('keeps every Step within 60 to 120 words and pins the sources of its checked facts', () => {
    expect(lesson.teaching_beats.map((b) => b.beat_id)).toEqual([
      'beat_1_blind_human_labels',
      'beat_2_three_unfair_habits',
      'beat_3_name_the_fault',
      'beat_4_who_moved',
    ]);
    for (const beat of lesson.teaching_beats) {
      const words = beat.learner!.explain.trim().split(/\s+/).length;
      expect(words, beat.beat_id).toBeGreaterThanOrEqual(60);
      expect(words, beat.beat_id).toBeLessThanOrEqual(120);
      const facts = lesson.checked_facts!.filter((f) => f.steps.includes(beat.beat_id));
      expect([...beat.pinned_source_refs!].sort(), beat.beat_id).toEqual(
        [...new Set(facts.flatMap((f) => f.sources))].sort()
      );
    }
  });

  it('names no exam, because Developer Professional shares this Lesson', () => {
    const twins = lesson.quiz_asset_ids.map((id) => `${id}_twin`);
    const assetIds = [...lesson.widget_asset_ids, ...lesson.quiz_asset_ids, ...twins];
    for (const file of [lessonPath, ...assetIds.map((id) => `assets/${TOPIC}/${id}.yaml`)]) {
      const text = fs.readFileSync(path.join(COURSE, file), 'utf8');
      expect(text.replace(/^ *exam_traps:$/gm, ''), file).not.toMatch(/\bexams?\b/i);
    }
  });

  it.each(lesson.quiz_asset_ids)(
    '%s: another fact decides the twin, so the answer of the quiz is not right there',
    (id) => {
      const quiz = check(id);
      const twin = check(`${id}_twin`);
      expect(twin.twin_of_asset_id).toBe(id);
      expect(rightLabel(twin.asset_id)).not.toBe(rightLabel(id));
      expect(twin.prompt_markdown).not.toBe(quiz.prompt_markdown);
      expect(new Set(twin.options.map((o) => o.label)).size).toBe(4);
    }
  );

  it.each([
    ['ccarp_check_judge_quiz_2', "B's texts are as short as A's", 'longer text'],
    ['ccarp_check_judge_quiz_2_twin', 'A different model is the judge', 'wrote neither'],
  ])('%s: one change alone takes the lead of B away', (id, change, words) => {
    const rows = tableRows(id).map(([name, wins]) => ({ name, wins: parseInt(wins, 10) }));
    expect(rows).toHaveLength(4);
    expect(rows.filter((r) => r.wins === 50).map((r) => r.name)).toEqual([change]);
    expect(rows.filter((r) => r.wins >= 70)).toHaveLength(3);
    expect(rightLabel(id)).toContain(words);
  });
});
