import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { ConceptCheckAssetSchema, LessonSchema, WidgetAssetSchema } from '@/lib/content/schemas';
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

/** Ticket #268: every combination of the two labs in `ccarp-move-to-a-new-model` (27 + 16). */

type RepairPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type MovePlayer = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;

const COURSE = path.resolve(process.cwd(), 'content/courses/ccar-p');
const readYaml = (relPath: string): unknown =>
  parseYaml(fs.readFileSync(path.join(COURSE, relPath), 'utf8'));
const readAsset = (assetId: string) =>
  WidgetAssetSchema.parse(readYaml(`assets/ccarp-fix-a-live-app/${assetId}.yaml`));

describe('ccarp_move_s3_repair_lab: 3 × 3 × 3 = 27 combinations', () => {
  const asset = readAsset('ccarp_move_s3_repair_lab');
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('not a guess_and_run lab');
  }
  const { lab } = asset;
  const open = () => createLabPlayer(asset) as unknown as RepairPlayer;

  const REPAIRS = ['change_request', 'change_prompt', 'new_baseline'] as const;
  type Repair = (typeof REPAIRS)[number];
  const ALL = REPAIRS.flatMap((prices) =>
    REPAIRS.flatMap((letters) => REPAIRS.map((hours) => [prices, letters, hours] as const))
  );

  function run(prices: Repair, letters: Repair, hours: Repair) {
    const player = open();
    const settings = { fix_prices: prices, fix_letters: letters, fix_hours: hours };
    player.act({ type: 'run' }, { settings, guess: 'one_or_two' });
    return { shown: player.screen.run!, completed: player.completed };
  }

  it('passes the dry run of all 27 combinations and the reset', () => {
    const result = guessAndRunForm.dryRun(lab, open);
    expect(result.problems).toEqual([]);
    expect(result.played).toHaveLength(27 + 1);
  });

  it('opens with a new prompt for each group, which repairs 1 of 3', () => {
    const player = open();
    expect(player.draft).toEqual({
      settings: {
        fix_prices: 'change_prompt',
        fix_letters: 'change_prompt',
        fix_hours: 'change_prompt',
      },
      guess: null,
    });
    expect(player.screen.run).toBeNull();
    const { shown, completed } = run('change_prompt', 'change_prompt', 'change_prompt');
    expect(Object.values(shown.rows).map((row) => row.right)).toEqual([false, true, false]);
    expect(completed).toBe(false);
  });

  it('repairs a group only with the repair that fits its own failure', () => {
    expect(ALL).toHaveLength(27);
    const winners: string[] = [];
    for (const [prices, letters, hours] of ALL) {
      const label = `${prices} / ${letters} / ${hours}`;
      const { shown, completed } = run(prices, letters, hours);
      const rows = {
        prices: prices === 'change_request',
        letters: letters === 'change_prompt',
        hours: hours === 'new_baseline',
      };
      expect(
        Object.fromEntries(Object.entries(shown.rows).map(([id, row]) => [id, row.right])),
        label
      ).toEqual(rows);

      const count = Object.values(rows).filter(Boolean).length;
      expect(shown.line, label).toBe(
        [
          'None of the 3 groups is repaired.',
          '1 of 3 groups is repaired.',
          '2 of 3 groups are repaired.',
          'All 3 groups are repaired.',
        ][count]
      );
      expect(shown.goalReached, label).toBe(count === 3);
      expect(completed, label).toBe(count === 3);
      if (completed) winners.push(label);

      // A better score never counts as a repair while customers still get something worse.
      expect(shown.rows.prices.text.includes('Customers get an error and no price.'), label).toBe(
        !rows.prices
      );
      expect(shown.rows.letters.text.includes('without the deadline'), label).toBe(!rows.letters);
    }
    expect(winners).toEqual(['change_request / change_prompt / new_baseline']);
  });

  it('has no single repair that fits all three groups', () => {
    for (const repair of REPAIRS) {
      const { shown, completed } = run(repair, repair, repair);
      expect(completed, repair).toBe(false);
      expect(shown.line, repair).toBe('1 of 3 groups is repaired.');
    }
  });
});

describe('ccarp_move_s4_stay_or_move_lab: 2 × 2 × 2 × 2 = 16 combinations', () => {
  const asset = readAsset('ccarp_move_s4_stay_or_move_lab');
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
    throw new Error('not a change_a_fact lab');
  }
  const { lab } = asset;
  const open = () => createLabPlayer(asset) as unknown as MovePlayer;
  const FACTS = ['no_end_date', 'warning_missing', 'wrong_marks', 'newer_model'] as const;
  type Facts = Record<(typeof FACTS)[number], FactState>;

  const factsOf = (bits: number) =>
    Object.fromEntries(
      FACTS.map((id, i): [string, FactState] => [id, (bits >> i) & 1 ? 'other' : 'start'])
    ) as Facts;
  const expectedBest = (facts: Facts): string => {
    if (facts.no_end_date === 'start') return 'put_off';
    if (facts.warning_missing === 'start') return 'prompt_first';
    return facts.wrong_marks === 'start' ? 'baseline_first' : 'move_now';
  };

  /** The deciding sentence and the four rounds, up to free play. */
  function playToFree(player: MovePlayer) {
    player.act({ type: 'click_sentence', sentenceId: 'no_end_date' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'no_end_date', to: 'other' });
    expect(player.screen.bestAnswerId).toBe('prompt_first');
    player.act({ type: 'next' });
    expect(player.screen.phase).toBe('trick');
    player.act({ type: 'pick_answer', answerId: 'prompt_first' });
    expect(player.screen.solved).toBe(true);
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'warning_missing', to: 'other' });
    expect(player.screen.bestAnswerId).toBe('baseline_first');
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'wrong_marks', to: 'other' });
    expect(player.screen.bestAnswerId).toBe('move_now');
  }

  it('passes the dry run', () => {
    expect(changeAFactForm.dryRun(lab, open).problems).toEqual([]);
  });

  it('opens on putting the move off, and only the sentence about the last day decides', () => {
    const player = open();
    expect(player.screen.phase).toBe('find');
    expect(player.screen.bestAnswerId).toBe('put_off');
    expect(player.completed).toBe(false);
    expect(lab.sentences.filter((s) => s.decides).map((s) => s.id)).toEqual(['no_end_date']);
    for (const id of ['the_shop', 'warning_missing', 'wrong_marks', 'newer_model']) {
      player.act({ type: 'click_sentence', sentenceId: id });
      expect(player.screen.solved, id).toBe(false);
    }
  });

  it('gives each of the 16 combinations the answer of the rule, and an even newer model never matters', () => {
    const seen: Record<string, number> = {};
    for (let bits = 0; bits < 16; bits += 1) {
      const facts = factsOf(bits);
      const { best } = findBestAnswer(lab, facts);
      expect(best, JSON.stringify(facts)).toBe(expectedBest(facts));
      const flipped = {
        ...facts,
        newer_model: facts.newer_model === 'start' ? 'other' : 'start',
      } as Facts;
      expect(findBestAnswer(lab, flipped).best, JSON.stringify(facts)).toBe(best);
      seen[best] = (seen[best] ?? 0) + 1;
    }
    expect(seen).toEqual({ put_off: 8, prompt_first: 4, baseline_first: 2, move_now: 2 });
  });

  it('plays the four rounds to the end, then shows each of the 16 combinations in free play', () => {
    const player = open();
    playToFree(player);
    expect(player.screen.phase).toBe('free');
    expect(player.completed).toBe(true);
    for (let bits = 0; bits < 16; bits += 1) {
      const facts = factsOf(bits);
      for (const factId of FACTS) {
        if (player.screen.facts![factId].state !== facts[factId]) {
          player.act({ type: 'switch_fact', factId, to: facts[factId] });
        }
      }
      expect(player.screen.bestAnswerId, JSON.stringify(facts)).toBe(expectedBest(facts));
    }
  });
});

describe('ccarp-move-to-a-new-model: the Lesson, its numbers and its recall twins', () => {
  const lesson = LessonSchema.parse(
    readYaml('lessons/ccarp-fix-a-live-app/ccarp-move-to-a-new-model.yaml')
  );
  const check = (assetId: string) =>
    ConceptCheckAssetSchema.parse(readYaml(`assets/ccarp-fix-a-live-app/${assetId}.yaml`));
  const rightLabel = (assetId: string) => {
    const { options, server_only } = check(assetId);
    return options.find((o) => o.option_id === server_only.correct_option_ids[0])!.label;
  };

  it('keeps every Step within 60 to 120 words and pins the sources of its checked facts', () => {
    expect(lesson.teaching_beats).toHaveLength(4);
    expect(lesson.checked_facts).toHaveLength(3);
    for (const beat of lesson.teaching_beats) {
      const words = beat.learner!.explain.trim().split(/\s+/).length;
      expect(words, beat.beat_id).toBeGreaterThanOrEqual(60);
      expect(words, beat.beat_id).toBeLessThanOrEqual(120);
      expect(beat.learner!.starters, beat.beat_id).toHaveLength(3);
      const sources = lesson.checked_facts!.filter((f) => f.steps.includes(beat.beat_id));
      expect([...beat.pinned_source_refs!].sort(), beat.beat_id).toEqual(
        [...new Set(sources.flatMap((f) => f.sources))].sort()
      );
    }
  });

  it('the groups of the travel insurer add up to the averages of Decision 1', () => {
    const asset = readAsset('ccarp_move_s2_by_group');
    if (asset.widget_kind !== 'scenario_walkthrough') throw new Error('not a walkthrough');
    const [average, groups] = asset.stages.map((stage) => stage.prompt_markdown);
    const [[, oldTotal], [, newTotal]] = [...average.matchAll(/(\d+)(?: times)? \(\d+%\)/g)];
    const [, oldShare, newShare] = /\((\d+)%\).*\((\d+)%\)/.exec(average)!;
    const sums = [...groups.matchAll(/(\d+) and (\d+) of (\d+)/g)]
      .map((m) => m.slice(1).map(Number))
      .reduce((sum, group) => sum.map((n, i) => n + group[i]), [0, 0, 0]);
    expect(sums).toEqual([Number(oldTotal), Number(newTotal), 400]);
    expect([sums[0] / 4, sums[1] / 4]).toEqual([Number(oldShare), Number(newShare)]);
  });

  // Each twin flips the fact that decides, so this wrong option of the quiz becomes the right one.
  it.each([
    ['ccarp_move_quiz_1', /before 1 March|in February/],
    ['ccarp_move_quiz_2', /^Move (all chats )?now, and repair .* while the new model is live$/],
    ['ccarp_move_quiz_3', /^Tell Claude in the prompt what an ad must contain/],
  ])('%s: the twin makes a wrong option of the quiz right', (id, idea) => {
    expect(lesson.quiz_asset_ids).toContain(id);
    const twin = check(`${id}_twin`);
    expect(twin.twin_of_asset_id).toBe(id);
    expect(twin.covers_beat_id).toBe(check(id).covers_beat_id);
    expect(rightLabel(twin.asset_id)).toMatch(idea);
    expect(rightLabel(id)).not.toMatch(idea);
    expect(check(id).options.filter((o) => idea.test(o.label))).toHaveLength(1);
  });
});
