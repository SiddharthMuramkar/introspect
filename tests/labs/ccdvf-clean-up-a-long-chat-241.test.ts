import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import { buildSizeRequest } from '@/lib/labs/request-lab/size/evaluate';
import type { SizeLab } from '@/lib/labs/request-lab/size/schema';
import { sizeForm } from '@/lib/labs/request-lab/size/server';
import type { SizeAction, SizeDraft, SizeScreen } from '@/lib/labs/request-lab/size/types';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { listCombinations } from '@/lib/labs/shared/settings';
import { findBestAnswer } from '@/lib/labs/what-if-lab/change-a-fact/evaluate';
import type { ChangeAFactLab } from '@/lib/labs/what-if-lab/change-a-fact/schema';
import { changeAFactForm } from '@/lib/labs/what-if-lab/change-a-fact/server';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';

/**
 * Ticket #241: every combination of the two labs in `ccdvf-clean-up-a-long-chat` (6 + 16), and every
 * switch the Learner can make in each round of the second one.
 */

const ASSETS_DIR = 'content/courses/ccdv-f/assets/ccdvf-documents-and-long-chats';

function readAsset(assetId: string) {
  const file = path.resolve(process.cwd(), ASSETS_DIR, `${assetId}.yaml`);
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

describe('ccdvf_cleanup_clear_lab: 3 × 2 = 6 combinations', () => {
  type Player = LabPlayer<SizeScreen, SizeDraft, SizeAction>;
  const EXACT_WORDS = 'The left door is split from the hinge to the handle.';

  function open() {
    const asset = readAsset('ccdvf_cleanup_clear_lab');
    if (asset.widget_kind !== 'request_lab' || asset.lab.form !== 'size') {
      throw new Error('Expected a size lab');
    }
    const lab: SizeLab = asset.lab;
    return { lab, newPlayer: () => createLabPlayer(asset) as unknown as Player };
  }

  /** Sends one combination and reads the three parts of the goal from the screen. */
  function send(cleanup: string, keepPolicy: boolean) {
    const { newPlayer } = open();
    const player = newPlayer();
    const settings = { cleanup, protect: { keep_policy: keepPolicy } };
    const before = buildSizeRequest(player.screen, { settings, changed: false });
    player.act({ type: 'send' }, { settings, changed: false });
    const after = buildSizeRequest(player.screen, player.draft);
    const reply = player.screen.reply!;
    const answer = (JSON.parse(reply.code) as { content: Array<{ text: string }> }).content[0].text;
    const wins = {
      underHalf: after.totalTokens < 100_000,
      exactWords: answer.includes(EXACT_WORDS),
      noSecondLookup: reply.addedParts.length === 0,
    };
    return { before, after, reply, answer, wins };
  }

  it('opens on the full request, which misses only the size goal', () => {
    const { lab, newPlayer } = open();
    expect(newPlayer().draft.settings).toEqual({
      cleanup: 'keep_all',
      protect: { keep_policy: false },
    });
    expect(send('keep_all', false).wins).toEqual({
      underHalf: false,
      exactWords: true,
      noSecondLookup: true,
    });
    const dryRun = sizeForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
  });

  it('shows the right size and reply for every combination, and one of them reaches the goal', () => {
    const TABLE: Array<[string, boolean, number, number]> = [
      ['keep_all', false, 178_000, 178_000],
      ['keep_all', true, 178_000, 178_000],
      ['clear_old', false, 54_500, 61_500],
      ['clear_old', true, 61_000, 61_000],
      ['compact_all', false, 26_000, 26_000],
      ['compact_all', true, 26_000, 26_000],
    ];
    const goals: string[] = [];
    for (const [cleanup, keepPolicy, sizeBefore, sizeAfter] of TABLE) {
      const label = `${cleanup} ${keepPolicy}`;
      const { before, after, reply, answer, wins } = send(cleanup, keepPolicy);
      expect(before.totalTokens, label).toBe(sizeBefore);
      expect(after.totalTokens, label).toBe(sizeAfter);

      // The answer can quote the customer exactly if, and only if, the words are in the request.
      const sent = before.parts.map((part) => part.code).join('\n');
      expect(wins.exactWords, label).toBe(sent.includes(EXACT_WORDS));
      expect(wins.exactWords, label).toBe(cleanup !== 'compact_all');

      // Claude calls the policy tool again if, and only if, the policy is nowhere in the request.
      expect(wins.noSecondLookup, label).toBe(sent.includes('full refund in 14 days'));
      expect(answer, label).toContain('full refund');

      const cleared = before.parts.filter((part) => part.code.includes('[tool result cleared]'));
      expect(cleared.map((part) => part.id), label).toEqual(
        cleanup !== 'clear_old' ? [] : keepPolicy ? ['old_searches'] : ['policy_result', 'old_searches']
      );
      expect(reply.why.startsWith('Goal reached'), label).toBe(Object.values(wins).every(Boolean));
      if (Object.values(wins).every(Boolean)) goals.push(label);
    }
    expect(goals).toEqual(['clear_old true']);
  });
});

describe('ccdvf_cleanup_pick_fix_lab: 2^4 = 16 combinations', () => {
  type Player = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
  type Facts = Record<string, FactState>;
  const FACT_IDS = ['next_job', 'next_search', 'whats_filling', 'window_size'];
  const LETTERS: Record<string, string> = {
    clear_results: 'A',
    compact_talk: 'B',
    subagent: 'C',
    start_fresh: 'D',
  };

  function open() {
    const asset = readAsset('ccdvf_cleanup_pick_fix_lab');
    if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
      throw new Error('Expected a change_a_fact lab');
    }
    const lab: ChangeAFactLab = asset.lab;
    return { lab, newPlayer: () => createLabPlayer(asset) as unknown as Player };
  }

  /** The rule of the Step: unrelated job, then wide search, then old results, then long talk. */
  function expectedBest(facts: Facts): string {
    if (facts.next_job === 'other') return 'start_fresh';
    if (facts.next_search === 'other') return 'subagent';
    return facts.whats_filling === 'start' ? 'clear_results' : 'compact_talk';
  }

  const states = (screen: ChangeAFactScreen): Facts =>
    Object.fromEntries(Object.entries(screen.facts!).map(([id, fact]) => [id, fact.state]));
  const flip = (state: FactState): FactState => (state === 'start' ? 'other' : 'start');

  it('follows the rule in every combination, and the window size never changes the answer', () => {
    const { lab, newPlayer } = open();
    expect(lab.answers.map((a) => a.id)).toEqual(Object.keys(LETTERS));
    const combinations = listCombinations(
      FACT_IDS.map((id): [string, string[]] => [id, ['start', 'other']])
    ) as Facts[];
    expect(combinations).toHaveLength(16);
    const counts: Record<string, number> = {};
    for (const facts of combinations) {
      const { best } = findBestAnswer(lab, facts);
      expect(best, JSON.stringify(facts)).toBe(expectedBest(facts));
      expect(findBestAnswer(lab, { ...facts, window_size: flip(facts.window_size) }).best).toBe(best);
      counts[best] = (counts[best] ?? 0) + 1;
    }
    expect(counts).toEqual({ start_fresh: 8, subagent: 4, clear_results: 2, compact_talk: 2 });
    expect(changeAFactForm.dryRun(lab, newPlayer).problems).toEqual([]);
  });

  /** The right switch in the last round goes straight to the free play. */
  const isSolved = (screen: ChangeAFactScreen) => screen.solved || screen.phase === 'free';

  /** Plays every round up to `stopAt` in the right way. */
  function playTo(stopAt: number): Player {
    const { lab, newPlayer } = open();
    const player = newPlayer();
    player.act({ type: 'click_sentence', sentenceId: 'whats_filling' });
    player.act({ type: 'next' });
    for (let i = 0; i < stopAt; i += 1) {
      const round = lab.rounds[i];
      if (round.type === 'trick') {
        player.act({ type: 'pick_answer', answerId: expectedBest(states(player.screen)) });
      } else {
        const now = states(player.screen);
        const solving = FACT_IDS.find(
          (id) => expectedBest({ ...now, [id]: flip(now[id]) }) === round.target
        )!;
        player.act({ type: 'switch_fact', factId: solving, to: flip(now[solving]) });
      }
      expect(isSolved(player.screen), `round ${i}`).toBe(true);
      if (i < lab.rounds.length - 1) player.act({ type: 'next' });
    }
    return player;
  }

  it('opens on A, and only the sentence about what fills the chat decides', () => {
    const { lab, newPlayer } = open();
    const player = newPlayer();
    expect(player.screen.bestAnswerId).toBe('clear_results');
    for (const { id } of lab.sentences.filter((s) => s.id !== 'whats_filling')) {
      player.act({ type: 'click_sentence', sentenceId: id });
      expect(player.screen.solved, id).toBe(false);
    }
    player.act({ type: 'click_sentence', sentenceId: 'whats_filling' });
    expect(player.screen.solved).toBe(true);
  });

  it('names the right letter in the reply to every possible switch, with one solution per round', () => {
    const { lab } = open();
    expect(lab.rounds.map((r) => (r.type === 'switch' ? LETTERS[r.target] : r.switches))).toEqual([
      'B',
      'C',
      'window_size',
      'D',
    ]);
    lab.rounds.forEach((round, i) => {
      if (round.type === 'trick') {
        const player = playTo(i);
        const best = expectedBest(states(player.screen));
        expect(best).toBe('subagent');
        expect(round.reply).toMatch(new RegExp(`^${LETTERS[best]} stays the best answer`));
        for (const { id } of lab.answers) {
          const picker = playTo(i);
          picker.act({ type: 'pick_answer', answerId: id });
          expect(picker.screen.reply, id).toEqual({
            tone: id === best ? 'right' : 'wrong',
            text: round.reply,
          });
          expect(picker.screen.bestAnswerId, id).toBe(best);
        }
        return;
      }
      const solving: string[] = [];
      for (const factId of FACT_IDS) {
        const player = playTo(i);
        const before = states(player.screen);
        const oldBest = expectedBest(before);
        const newBest = expectedBest({ ...before, [factId]: flip(before[factId]) });
        player.act({ type: 'switch_fact', factId, to: flip(before[factId]) });
        const label = `round ${i}, ${factId}`;
        expect(player.screen.bestAnswerId, label).toBe(newBest);
        expect(player.screen.reply!.text, label).toBe(round.replies[factId]);
        const letters = [
          ...round.replies[factId].matchAll(/\b([ABCD])(?=\)| is\b| becomes\b| stays\b)/g),
        ].map((m) => m[1]);
        expect(letters, label).toEqual([LETTERS[newBest]]);
        expect(/ stays the best answer/.test(round.replies[factId]), label).toBe(newBest === oldBest);
        if (isSolved(player.screen)) solving.push(factId);
      }
      expect(solving, `round ${i}`).toHaveLength(1);
    });
  });

  it('ends with the list of all four fixes', () => {
    const { lab } = open();
    const player = playTo(lab.rounds.length);
    expect(player.completed).toBe(true);
    expect(player.screen.phase).toBe('free');
    expect(player.screen.summary!.map((s) => s.answerId)).toEqual(Object.keys(LETTERS));
  });
});
