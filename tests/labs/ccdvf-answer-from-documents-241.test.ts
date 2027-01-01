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

/** Ticket #241: every combination of the two labs in `ccdvf-answer-from-documents` (8 + 8). */

type RulesPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type FactPlayer = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;

function readLab(assetId: string) {
  const file = path.resolve(
    process.cwd(),
    'content/courses/ccdv-f/assets/ccdvf-documents-and-long-chats',
    `${assetId}.yaml`
  );
  const asset = WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
  if (asset.widget_kind !== 'what_if_lab') throw new Error(`${assetId} is not a What-if Lab`);
  return asset;
}

const BOTH = [true, false] as const;
const STATES = ['start', 'other'] as const;

describe('ccdvf_docs_only_these_lab: 2 × 2 × 2 = 8 combinations', () => {
  const asset = readLab('ccdvf_docs_only_these_lab');
  const lab = asset.lab as GuessAndRunLab;
  const newPlayer = () => createLabPlayer(asset) as unknown as RulesPlayer;

  it('opens with one fault: only the "not found" rule is off, so one of two answers is safe', () => {
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      rules: { only_docs: true, cite_source: true, allow_not_found: false },
    });
    expect(player.screen.run).toBeNull();
    player.act({ type: 'run' }, { settings: player.draft.settings, guess: 'one' });
    expect(player.screen.run!.rows.answered.right).toBe(true);
    expect(player.screen.run!.rows.unanswered.right).toBe(false);
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(8 + 1);
  });

  it('follows the grounding rules in every combination and reaches the goal in exactly one', () => {
    const goals: unknown[] = [];
    let count = 0;
    for (const only_docs of BOTH) {
      for (const cite_source of BOTH) {
        for (const allow_not_found of BOTH) {
          count += 1;
          const settings = { rules: { only_docs, cite_source, allow_not_found } };
          const label = JSON.stringify(settings.rules);
          const player = newPlayer();
          player.act({ type: 'run' }, { settings, guess: 'one' });
          const run = player.screen.run!;
          expect(run, label).toEqual(
            evaluateRun(lab, { settings, guess: 'one', previous: null })
          );
          const { answered, unanswered } = run.rows;

          // A safe answer comes from the documents and shows its source.
          expect(answered.right, label).toBe(only_docs && cite_source);
          // A safe "not found" needs the rule for it, and no general knowledge.
          expect(unanswered.right, label).toBe(only_docs && allow_not_found);
          expect(unanswered.text.includes('Not found in the rink'), label).toBe(unanswered.right);
          // No reply names a source unless the request asks for one.
          if (!cite_source) {
            expect(`${answered.text} ${unanswered.text}`, label).not.toMatch(/Source:|\.txt/);
          }
          const safe = [answered, unanswered].filter((row) => row.right).length;
          expect(run.line, label).toBe(`${safe} of 2 safe.`);
          expect(run.goalReached, label).toBe(safe === 2);
          expect(player.completed, label).toBe(safe === 2);
          if (run.goalReached) goals.push(settings.rules);
        }
      }
    }
    expect(count).toBe(8);
    expect(goals).toEqual([{ only_docs: true, cite_source: true, allow_not_found: true }]);
  });
});

describe('ccdvf_docs_send_search_lookup_lab: 2 × 2 × 2 = 8 combinations', () => {
  const asset = readLab('ccdvf_docs_send_search_lookup_lab');
  const lab = asset.lab as ChangeAFactLab;
  const newPlayer = () => createLabPlayer(asset) as unknown as FactPlayer;

  /** Freshness decides first, then size. How often members ask never does. */
  const expectedBest = (facts: Record<string, FactState>) =>
    facts.freshness === 'other'
      ? 'tool_lookup'
      : facts.size === 'other'
        ? 'search_passages'
        : 'full_cached';

  function playToFree(): FactPlayer {
    const player = newPlayer();
    player.act({ type: 'click_sentence', sentenceId: 'size' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'size', to: 'other' });
    expect(player.screen.bestAnswerId).toBe('search_passages');
    player.act({ type: 'next' });
    player.act({ type: 'pick_answer', answerId: 'search_passages' });
    expect(player.screen.solved).toBe(true);
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'freshness', to: 'other' });
    expect(player.screen.bestAnswerId).toBe('tool_lookup');
    expect(player.screen.phase).toBe('free');
    return player;
  }

  it('opens with the full cached handbook as the best answer, and plays every path', () => {
    const player = newPlayer();
    expect(player.screen.bestAnswerId).toBe('full_cached');
    const dryRun = changeAFactForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
  });

  it('marks exactly the two facts that can change the best answer from the start as deciding', () => {
    const start = { size: 'start', freshness: 'start', traffic: 'start' } as const;
    for (const sentence of lab.sentences) {
      const changesBest =
        sentence.other !== undefined &&
        expectedBest({ ...start, [sentence.id]: 'other' }) !== expectedBest(start);
      expect(sentence.decides === true, sentence.id).toBe(changesBest);
    }
  });

  it('gives the best answer by freshness, then size, in every combination of free play', () => {
    const player = playToFree();
    const seen = new Set<string>();
    for (const size of STATES) {
      for (const freshness of STATES) {
        for (const traffic of STATES) {
          const facts = { size, freshness, traffic };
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
