/** #243: every combination of the two labs, and the way through the rounds, against the rules. */
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadContentRelease } from '@/lib/content/loader';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import type { WidgetAssetDocument } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import {
  listCombinations,
  settingsForValues,
  startSettings,
  variableDomains,
} from '@/lib/labs/shared/settings';
import { findBestAnswer } from '@/lib/labs/what-if-lab/change-a-fact/evaluate';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';

const COURSE_DIR = path.resolve(process.cwd(), 'content/courses/ccdv-f');
const LESSON_ID = 'ccdvf-fix-a-lost-agent';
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

describe('Find out why an agent forgot or stopped (#243)', () => {
  it('Step 2: only one file per customer, read first and kept current, passes all three', () => {
    const asset = assets.get('ccdvf_fix_lost_agent_memory_lab');
    if (asset?.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
      throw new Error('The memory lab is missing');
    }
    const { lab } = asset;
    expect(runWidgetAssetQaDryRun(asset)).toMatchObject({ ok: true });
    const combinations = listCombinations(variableDomains(lab.controls));
    expect(combinations).toHaveLength(12);

    const lines = ['None of the 3 passes.', '1 of 3 passes.', '2 of 3 pass.', 'All 3 pass.'];
    const winners = combinations.filter((values) => {
      const label = JSON.stringify(values);
      const run = evaluateRun(lab, {
        settings: settingsForValues(lab.controls, values),
        guess: null,
        previous: null,
      })!;
      const right = Object.fromEntries(Object.entries(run.rows).map(([id, row]) => [id, row.right]));
      const readFromFile = values.storage !== 'chat_only' && values.read_first === 'true';
      expect(right, label).toEqual({
        same_customer_next_week: readFromFile,
        another_customer: values.storage !== 'one_shared_file',
        after_move: readFromFile && values.replace_stale === 'true',
      });
      const count = Object.values(right).filter(Boolean).length;
      expect(run.line, label).toBe(lines[count]);
      expect(run.goalReached, label).toBe(count === 3);
      return run.goalReached;
    });
    expect(winners).toEqual([
      { storage: 'per_customer', read_first: 'true', replace_stale: 'true' },
    ]);

    const opening = evaluateRun(lab, {
      settings: startSettings(lab.controls),
      guess: null,
      previous: null,
    })!;
    expect(Object.entries(opening.rows).map(([id, row]) => [id, row.right])).toEqual([
      ['same_customer_next_week', false],
      ['another_customer', true],
      ['after_move', false],
    ]);
  });

  function causesLab() {
    const asset = assets.get('ccdvf_fix_lost_agent_causes_lab');
    if (asset?.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
      throw new Error('The causes lab is missing');
    }
    return { asset, lab: asset.lab };
  }

  it('Step 4: in all 16 combinations, the earliest broken round names the repair', () => {
    const { asset, lab } = causesLab();
    expect(runWidgetAssetQaDryRun(asset)).toMatchObject({ ok: true });
    const facts = lab.sentences.filter((sentence) => sentence.other).map(({ id }) => id);
    expect(facts).toEqual(['last_week', 'helper_brief', 'full_chat', 'capitals']);
    const combinations = listCombinations(facts.map((id) => [id, ['start', 'other']]));
    expect(combinations).toHaveLength(16);

    const repairs = [
      ['last_week', 'save_memory'],
      ['helper_brief', 'fix_brief'],
      ['full_chat', 'clean_chat'],
    ];
    const counts: Record<string, number> = {};
    for (const values of combinations) {
      const { best } = findBestAnswer(lab, values as Record<string, FactState>);
      const earliestBroken = repairs.find(([id]) => values[id] === 'start');
      expect(best, JSON.stringify(values)).toBe(earliestBroken?.[1] ?? 'fix_loop');
      counts[best] = (counts[best] ?? 0) + 1;
    }
    expect(counts).toEqual({ save_memory: 8, fix_brief: 4, clean_chat: 2, fix_loop: 2 });
  });

  it('Step 4: each round has one repair, and capitals change nothing', () => {
    const player = createLabPlayer(causesLab().asset) as LabPlayer<
      ChangeAFactScreen,
      ChangeAFactDraft,
      ChangeAFactAction
    >;
    expect(player.screen).toMatchObject({ phase: 'find', bestAnswerId: 'save_memory' });
    for (const sentenceId of ['early_stop', 'capitals', 'full_chat', 'helper_brief']) {
      player.act({ type: 'click_sentence', sentenceId });
      expect(player.screen, sentenceId).toMatchObject({ solved: false });
    }
    player.act({ type: 'click_sentence', sentenceId: 'last_week' });
    expect(player.screen.solved).toBe(true);
    player.act({ type: 'next' });

    player.act({ type: 'switch_fact', factId: 'last_week', to: 'other' });
    expect(player.screen).toMatchObject({ solved: true, bestAnswerId: 'fix_brief' });
    player.act({ type: 'next' });

    player.act({ type: 'switch_fact', factId: 'helper_brief', to: 'other' });
    expect(player.screen).toMatchObject({ solved: true, bestAnswerId: 'clean_chat' });
    player.act({ type: 'next' });

    expect(player.screen).toMatchObject({ phase: 'trick', facts: { capitals: { state: 'other' } } });
    player.act({ type: 'pick_answer', answerId: 'clean_chat' });
    expect(player.screen).toMatchObject({ solved: true, bestAnswerId: 'clean_chat' });
    player.act({ type: 'next' });

    player.act({ type: 'switch_fact', factId: 'full_chat', to: 'other' });
    expect(player.screen).toMatchObject({ phase: 'free', bestAnswerId: 'fix_loop' });
    expect(player.completed).toBe(true);
  });
});
