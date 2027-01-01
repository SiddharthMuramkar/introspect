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
 * Ticket #281: every combination of the two labs in `ccdvp-keep-a-long-run-small` (16 + 9), and every
 * switch the Learner can make in each round of the first one.
 */

const ASSETS_DIR = 'content/courses/ccdv-p/assets/ccdvp-long-runs';

function readAsset(assetId: string) {
  const file = path.resolve(process.cwd(), ASSETS_DIR, `${assetId}.yaml`);
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

describe('ccdvp_small_clear_the_window: 2^4 = 16 combinations', () => {
  type Player = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
  type Facts = Record<string, FactState>;
  const FACT_IDS = ['tomorrow', 'window', 'filling', 'delivery'];
  const LETTERS: Record<string, string> = {
    clear_old: 'A',
    compact_chat: 'B',
    save_first: 'C',
    change_nothing: 'D',
  };

  function open() {
    const asset = readAsset('ccdvp_small_clear_the_window');
    if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
      throw new Error('Expected a change_a_fact lab');
    }
    const lab: ChangeAFactLab = asset.lab;
    return { lab, newPlayer: () => createLabPlayer(asset) as unknown as Player };
  }

  /** The order of the Step: unsaved fact, then room in the window, then what fills it. */
  function expectedBest(facts: Facts): string {
    if (facts.tomorrow === 'other') return 'save_first';
    if (facts.window === 'other') return 'change_nothing';
    return facts.filling === 'start' ? 'clear_old' : 'compact_chat';
  }

  const states = (screen: ChangeAFactScreen): Facts =>
    Object.fromEntries(Object.entries(screen.facts!).map(([id, fact]) => [id, fact.state]));
  const flip = (state: FactState): FactState => (state === 'start' ? 'other' : 'start');

  it('follows the rule in every combination, and streaming never changes the answer', () => {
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
      expect(findBestAnswer(lab, { ...facts, delivery: flip(facts.delivery) }).best).toBe(best);
      counts[best] = (counts[best] ?? 0) + 1;
    }
    expect(counts).toEqual({ save_first: 8, change_nothing: 4, clear_old: 2, compact_chat: 2 });
    expect(changeAFactForm.dryRun(lab, newPlayer).problems).toEqual([]);
  });

  /** The right switch in the last round goes straight to the free play. */
  const isSolved = (screen: ChangeAFactScreen) => screen.solved || screen.phase === 'free';

  /** Plays every round up to `stopAt` in the right way. */
  function playTo(stopAt: number): Player {
    const { lab, newPlayer } = open();
    const player = newPlayer();
    player.act({ type: 'click_sentence', sentenceId: 'filling' });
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
    expect(player.screen.bestAnswerId).toBe('clear_old');
    for (const { id } of lab.sentences.filter((s) => s.id !== 'filling')) {
      player.act({ type: 'click_sentence', sentenceId: id });
      expect(player.screen.solved, id).toBe(false);
    }
    player.act({ type: 'click_sentence', sentenceId: 'filling' });
    expect(player.screen.solved).toBe(true);
  });

  it('names the right letter in the reply to every possible switch, with one solution per round', () => {
    const { lab } = open();
    expect(lab.rounds.map((r) => (r.type === 'switch' ? LETTERS[r.target] : r.switches))).toEqual([
      'B',
      'delivery',
      'D',
      'C',
    ]);
    lab.rounds.forEach((round, i) => {
      if (round.type === 'trick') {
        const best = expectedBest(states(playTo(i).screen));
        expect(best).toBe('compact_chat');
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

  it('ends with the list of all four answers', () => {
    const { lab } = open();
    const player = playTo(lab.rounds.length);
    expect(player.completed).toBe(true);
    expect(player.screen.phase).toBe('free');
    expect(player.screen.summary!.map((s) => s.answerId)).toEqual(Object.keys(LETTERS));
  });
});

describe('ccdvp_small_add_at_the_end: 3 × 3 = 9 combinations', () => {
  type Player = LabPlayer<SizeScreen, SizeDraft, SizeAction>;
  const RULES = ['edit_prompt', 'user_message', 'system_message'];
  const TOOL_SETTINGS = ['load_all', 'defer_all', 'load_four'];

  function open() {
    const asset = readAsset('ccdvp_small_add_at_the_end');
    if (asset.widget_kind !== 'request_lab' || asset.lab.form !== 'size') {
      throw new Error('Expected a size lab');
    }
    const lab: SizeLab = asset.lab;
    return { lab, newPlayer: () => createLabPlayer(asset) as unknown as Player };
  }

  type Block = { type: string; text?: string; name?: string };

  /** Sends one combination and reads the four parts of the goal from the screen. */
  function send(newRule: string, toolSetting: string) {
    const player = open().newPlayer();
    const settings = { new_rule: newRule, tool_setting: toolSetting };
    const before = buildSizeRequest(player.screen, { settings, changed: false });
    player.act({ type: 'send' }, { settings, changed: false });
    const after = buildSizeRequest(player.screen, player.draft);
    const reply = player.screen.reply!;
    const { content } = JSON.parse(reply.code) as { content: Block[] };
    const talk = before.parts.find((part) => part.name.startsWith('Two hours of talk'))!;
    const wins = {
      noDiscount: !content[0].text!.includes('you get 10% off'),
      noSearch: content[1].name === 'get_contract' && reply.addedParts.length === 0,
      talkFromCache: talk.name.includes('from the cache'),
      smallWindow: after.totalTokens < 110_000,
    };
    return { before, after, reply, wins };
  }

  it('opens on an edited prompt and 60 loaded tools, and the dry run finds no problem', () => {
    const { lab, newPlayer } = open();
    expect(newPlayer().draft.settings).toEqual({
      new_rule: 'edit_prompt',
      tool_setting: 'load_all',
    });
    expect(sizeForm.dryRun(lab, newPlayer).problems).toEqual([]);
  });

  it('shows the right size, parts and reply for every combination, and one reaches the goal', () => {
    const SIZES: Record<string, [number, number]> = {
      'edit_prompt load_all': [138_100, 138_100],
      'edit_prompt defer_all': [96_700, 100_400],
      'edit_prompt load_four': [99_500, 99_500],
      'user_message load_all': [138_200, 138_200],
      'user_message defer_all': [96_800, 100_500],
      'user_message load_four': [99_600, 99_600],
      'system_message load_all': [138_200, 138_200],
      'system_message defer_all': [96_800, 100_500],
      'system_message load_four': [99_600, 99_600],
    };
    const goals: string[] = [];
    for (const newRule of RULES) {
      for (const toolSetting of TOOL_SETTINGS) {
        const label = `${newRule} ${toolSetting}`;
        const { before, after, reply, wins } = send(newRule, toolSetting);
        expect([before.totalTokens, after.totalTokens], label).toEqual(SIZES[label]);

        // The cache reads everything before the first change, and nothing after it.
        const savedAgain = before.parts.filter((part) => part.name.includes('saved again'));
        expect(savedAgain.map((part) => part.id), label).toEqual(
          newRule === 'edit_prompt' ? ['prompt_new', 'talk_saved_again'] : []
        );
        expect(wins.talkFromCache, label).toBe(newRule !== 'edit_prompt');

        // Claude Opus 5 saves nothing under 512 tokens, and after an edit only the tools still match.
        const tools = before.parts.find((part) => part.name.startsWith('Tools'))!;
        expect(tools.name, label).toBe('Tools, from the cache');
        expect(tools.tokens, label).toBeGreaterThanOrEqual(512);

        // The rule is in the request once. At the end, it has the role that the Learner chose.
        const rule = before.parts.filter((part) => part.code.includes('No more discounts today.'));
        expect(rule, label).toHaveLength(1);
        if (newRule !== 'edit_prompt') {
          expect(rule[0], label).toBe(before.parts.at(-1));
          const role = newRule === 'user_message' ? 'user' : 'system';
          expect((JSON.parse(rule[0].code) as { role: string }).role, label).toBe(role);
        }

        // Claude gives the discount only if the rule came as the customer's words.
        expect(wins.noDiscount, label).toBe(newRule !== 'user_message');
        expect(wins.noSearch, label).toBe(toolSetting !== 'defer_all');
        expect(wins.smallWindow, label).toBe(toolSetting !== 'load_all');

        // The reason names each part of the goal that this combination misses.
        expect(reply.why.includes('saves it again'), label).toBe(!wins.talkFromCache);
        expect(reply.why.includes('still offers 10% off'), label).toBe(!wins.noDiscount);
        expect(reply.why.includes('had to search first'), label).toBe(!wins.noSearch);
        expect(reply.why.includes('42,000 tokens'), label).toBe(!wins.smallWindow);

        const reached = Object.values(wins).every(Boolean);
        expect(reply.why.startsWith('You reached the goal'), label).toBe(reached);
        if (reached) goals.push(label);
      }
    }
    expect(goals).toEqual(['system_message load_four']);
  });
});
