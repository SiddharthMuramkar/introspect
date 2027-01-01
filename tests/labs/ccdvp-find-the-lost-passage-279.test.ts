import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { findBestAnswer } from '@/lib/labs/what-if-lab/change-a-fact/evaluate';
import type { ChangeAFactLab } from '@/lib/labs/what-if-lab/change-a-fact/schema';
import { changeAFactForm } from '@/lib/labs/what-if-lab/change-a-fact/server';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** Ticket #279: every combination of the two labs in `ccdvp-find-the-lost-passage` (8 + 12), and every choice of its walkthrough. */

type StagesPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type FactPlayer = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;

function readAsset(assetId: string) {
  const file = path.resolve(
    process.cwd(),
    'content/courses/ccdv-p/assets/ccdvp-releases-and-search',
    `${assetId}.yaml`
  );
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

function readLab(assetId: string) {
  const asset = readAsset(assetId);
  if (asset.widget_kind !== 'what_if_lab') throw new Error(`${assetId} is not a What-if Lab`);
  return asset;
}

const STATES = ['start', 'other'] as const;

describe('ccdvp_passage_index_or_live_lab: 2 × 2 × 2 = 8 combinations', () => {
  const asset = readLab('ccdvp_passage_index_or_live_lab');
  const lab = asset.lab as ChangeAFactLab;
  const newPlayer = () => createLabPlayer(asset) as unknown as FactPlayer;

  /** Articles that change faster than the index decide first, then the second clue. The number never does. */
  const expectedBest = (facts: Record<string, FactState>) =>
    facts.hourly_changes === 'other' ? 'live' : facts.multi_hop === 'other' ? 'both' : 'index';

  function playToFree(): FactPlayer {
    const player = newPlayer();
    player.act({ type: 'click_sentence', sentenceId: 'hourly_changes' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'multi_hop', to: 'other' });
    expect(player.screen.bestAnswerId).toBe('both');
    player.act({ type: 'next' });
    player.act({ type: 'pick_answer', answerId: 'both' });
    expect(player.screen.solved).toBe(true);
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'hourly_changes', to: 'other' });
    expect(player.screen.bestAnswerId).toBe('live');
    expect(player.screen.phase).toBe('free');
    return player;
  }

  it('opens with one search in the index as the best answer, and plays every path', () => {
    expect(newPlayer().screen.bestAnswerId).toBe('index');
    expect(changeAFactForm.dryRun(lab, newPlayer).problems).toEqual([]);
  });

  it('marks exactly the two facts that can change the best answer from the start as deciding', () => {
    const start = { hourly_changes: 'start', multi_hop: 'start', article_count: 'start' } as const;
    for (const sentence of lab.sentences) {
      const changesBest =
        sentence.other !== undefined &&
        expectedBest({ ...start, [sentence.id]: 'other' }) !== expectedBest(start);
      expect(sentence.decides === true, sentence.id).toBe(changesBest);
    }
    // The learner finds out which fact goes first. The task line doesn't say it.
    expect(lab.first_task).not.toMatch(/first|before|index|change every/i);
  });

  it('gives the best answer by freshness, then second clue, in every combination of free play', () => {
    const player = playToFree();
    const seen = new Set<string>();
    for (const hourly_changes of STATES) {
      for (const multi_hop of STATES) {
        for (const article_count of STATES) {
          const facts = { hourly_changes, multi_hop, article_count };
          const label = JSON.stringify(facts);
          expect(findBestAnswer(lab, facts).best, label).toBe(expectedBest(facts));
          for (const [factId, to] of Object.entries(facts)) {
            if (player.screen.facts![factId].state !== to) {
              player.act({ type: 'switch_fact', factId, to });
            }
          }
          expect(player.screen.bestAnswerId, label).toBe(expectedBest(facts));
          seen.add(label);
        }
      }
    }
    expect(seen.size).toBe(8);
  });
});

describe('ccdvp_lost_passage_stages_lab: 2 × 3 × 2 = 12 combinations', () => {
  const asset = readLab('ccdvp_lost_passage_stages_lab');
  const lab = asset.lab as GuessAndRunLab;
  const newPlayer = () => createLabPlayer(asset) as unknown as StagesPlayer;

  it('opens with all four answers wrong', () => {
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      cutting: 'plain',
      search: 'meaning',
      prompt: 'general',
    });
    expect(player.screen.run).toBeNull();
    player.act({ type: 'run' }, { settings: player.draft.settings, guess: 'zero_one' });
    expect(Object.values(player.screen.run!.rows).map((row) => row.right)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(12 + 1);
  });

  it('repairs each stage with its own setting in every combination and reaches the goal in exactly one', () => {
    const goals: unknown[] = [];
    const whys = new Set<string>();
    let count = 0;
    for (const cutting of ['plain', 'noted'] as const) {
      for (const search of ['meaning', 'sorted', 'words_sorted'] as const) {
        for (const prompt of ['strict', 'general'] as const) {
          count += 1;
          const settings = { cutting, search, prompt };
          const label = JSON.stringify(settings);
          const player = newPlayer();
          player.act({ type: 'run' }, { settings, guess: 'two_three' });
          const run = player.screen.run!;
          expect(run, label).toEqual(
            evaluateRun(lab, { settings, guess: 'two_three', previous: null })
          );
          const { oil, part, pump, tire } = run.rows;

          // Stage 1: the passage has to say what it's about.
          expect(oil.right, label).toBe(cutting === 'noted');
          // Stage 2: only a search for exact words finds the part number.
          expect(part.right, label).toBe(search === 'words_sorted');
          // Stage 3: only a reranker lifts the passage into the best 20.
          expect(pump.right, label).toBe(search !== 'meaning');
          // Stage 4: only the strict prompt keeps memory out.
          expect(tire.right, label).toBe(prompt === 'strict');

          // With the strict prompt, no row says that Claude made something up.
          if (prompt === 'strict') {
            const texts = [oil, part, pump, tire].map((row) => row.text).join(' ');
            expect(texts, label).not.toMatch(/from memory|wrong part|another machine/);
          }
          const right = [oil, part, pump, tire].filter((row) => row.right).length;
          expect(run.line, label).toBe(`${right} of 4 ${right === 1 ? 'is' : 'are'} right.`);
          // The explanation names the last stage exactly when it failed there.
          if (right > 0) {
            expect(/memory/.test(run.why), label).toBe(prompt === 'general');
          }
          expect(run.goalReached, label).toBe(right === 4);
          expect(player.completed, label).toBe(right === 4);
          if (run.goalReached) goals.push(settings);
          whys.add(run.why);
        }
      }
    }
    expect(count).toBe(12);
    expect(whys.size).toBe(12);
    expect(goals).toEqual([{ cutting: 'noted', search: 'words_sorted', prompt: 'strict' }]);
  });
});

describe('ccdvp_passage_combine_and_rerank: 3 decisions × 4 choices', () => {
  const asset = readAsset('ccdvp_passage_combine_and_rerank');
  if (asset.widget_kind !== 'scenario_walkthrough') throw new Error('Not a walkthrough');

  it('has one safe choice per decision, in changing places, and every choice leads on', () => {
    const { stages } = asset;
    expect(stages).toHaveLength(3);
    const safePlaces = stages.map((stage, i) => {
      expect(stage.choices).toHaveLength(4);
      for (const choice of stage.choices) {
        expect(choice.next_stage_id ?? null, choice.choice_id).toBe(stages[i + 1]?.stage_id ?? null);
        expect(choice.tradeoff_note, choice.choice_id).toBeTruthy();
      }
      const safe = stage.choices.filter((choice) => choice.risk_level === 'low');
      expect(safe, stage.stage_id).toHaveLength(1);
      return stage.choices.indexOf(safe[0]);
    });
    expect(new Set(safePlaces).size).toBe(3);
  });
});
