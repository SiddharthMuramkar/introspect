import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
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
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/**
 * Ticket #281: every combination of the two labs in `ccdvp-survive-a-restart` (24 + 8), every switch
 * the Learner can make in each round of the second one, and every path of the three decisions.
 */

const ASSETS_DIR = 'content/courses/ccdv-p/assets/ccdvp-long-runs';

function readAsset(assetId: string) {
  const file = path.resolve(process.cwd(), ASSETS_DIR, `${assetId}.yaml`);
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

describe('ccdvp_restart_save_each_piece: 2 x 3 x 2 x 2 = 24 combinations', () => {
  type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
  type Settings = { chat: string; list_time: string; files_place: string; first_read: string };
  const OPENING: Settings = {
    chat: 'outside_store',
    list_time: 'at_the_end',
    files_place: 'remote_repo',
    first_read: 'old_chat',
  };
  const WINNER: Settings = { ...OPENING, list_time: 'after_checks', first_read: 'list_and_test' };
  const DOMAINS: Array<[string, string[]]> = [
    ['chat', ['container_disk', 'outside_store']],
    ['list_time', ['at_the_end', 'before_checks', 'after_checks']],
    ['files_place', ['local_commit', 'remote_repo']],
    ['first_read', ['old_chat', 'list_and_test']],
  ];

  function open() {
    const asset = readAsset('ccdvp_restart_save_each_piece');
    if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
      throw new Error('Expected a guess_and_run lab');
    }
    const lab: GuessAndRunLab = asset.lab;
    return { lab, newPlayer: () => createLabPlayer(asset) as unknown as Player };
  }

  /** What is on hand after the restart, worked out from the story and not from the YAML. */
  function afterRestart(s: Settings) {
    const disk = new Set<string>();
    const outside = new Set<string>();
    (s.chat === 'outside_store' ? outside : disk).add('chat');
    const filesGoTo = s.files_place === 'remote_repo' ? outside : disk;
    filesGoTo.add('pages');
    // Page 23 passed its checks. Page 24 is changed, its checks didn't run.
    const lastOnList = { at_the_end: null, before_checks: 24, after_checks: 23 }[s.list_time]!;
    if (lastOnList !== null) filesGoTo.add('list');

    const hasChat = outside.has('chat');
    const hasList = outside.has('list');
    let startsAt: number;
    if (s.first_read === 'old_chat') startsAt = hasChat ? 25 : 1;
    // The quick test finds the mistake on page 24 when the list calls that page finished.
    else startsAt = hasList ? Math.min(lastOnList! + 1, 24) : 1;
    return {
      startsAt,
      rows: {
        chat_safe: hasChat,
        list_right: hasList && lastOnList === 23,
        pages_safe: outside.has('pages'),
        right_page: startsAt === 24,
      },
    };
  }

  const combinations = listCombinations(DOMAINS) as unknown as Settings[];

  it('opens almost right: only the list and the start page fail', () => {
    const { lab, newPlayer } = open();
    expect(newPlayer().draft.settings).toEqual(OPENING);
    expect(lab.controls).toHaveLength(4);
    expect(lab.rows).toHaveLength(4);
    expect(lab.rows.every((row) => row.detail === undefined)).toBe(true);
    const run = evaluateRun(lab, { settings: OPENING, guess: null, previous: null })!;
    expect(Object.fromEntries(Object.entries(run.rows).map(([id, r]) => [id, r.right]))).toEqual({
      chat_safe: true,
      list_right: false,
      pages_safe: true,
      right_page: false,
    });
  });

  it('matches the story in each of the 24 combinations, and one of them reaches the goal', () => {
    const { lab, newPlayer } = open();
    expect(combinations).toHaveLength(24);
    const goals: Settings[] = [];
    const startPages: Record<number, number> = {};
    for (const settings of combinations) {
      const label = JSON.stringify(settings);
      const expected = afterRestart(settings);
      const player = newPlayer();
      player.act({ type: 'run' }, { settings: { ...settings }, guess: 'page_24' });
      const run = player.screen.run!;
      const right = Object.fromEntries(Object.entries(run.rows).map(([id, r]) => [id, r.right]));
      expect(right, label).toEqual(expected.rows);

      // The line, the last row and the guess speak about the same page.
      expect(run.guessed, label).toBe('Page 24');
      expect(run.line, label).toMatch(new RegExp(`^It starts at page ${expected.startsAt}\\b`));
      expect(lab.guess.options.map((o) => o.label), label).toContain(`Page ${expected.startsAt}`);
      const startRow = run.rows.right_page.text;
      if (startRow.includes('starts at page')) {
        expect(startRow, label).toContain(`starts at page ${expected.startsAt}`);
      } else {
        expect(startRow, label).toContain(`Page ${expected.startsAt} is next`);
      }

      // A result may speak of lost or safe things only when they are lost or safe.
      if (/pages are gone|whole night is lost/.test(run.line)) {
        expect(expected.rows.pages_safe, label).toBe(false);
      }
      if (/safe in the repo|pages in the repo/.test(run.why)) {
        expect(expected.rows.pages_safe, label).toBe(true);
      }
      if (/conversation is gone|without the old conversation/.test(run.line)) {
        expect(expected.rows.chat_safe, label).toBe(false);
      }
      // No list was written yet, so no text may say that the list was lost or what it says.
      if (settings.list_time === 'at_the_end') {
        expect(`${run.line} ${run.why} ${run.rows.right_page.text}`, label).not.toMatch(
          /the list (was|were|says|ends|calls)|and the list\b/i
        );
      }
      expect(run.line.includes('list was wrong'), label).toBe(
        settings.list_time === 'before_checks' && expected.startsAt === 24
      );

      startPages[expected.startsAt] = (startPages[expected.startsAt] ?? 0) + 1;
      expect(player.completed, label).toBe(run.goalReached);
      if (run.goalReached) goals.push(settings);
    }
    expect(goals).toEqual([WINNER]);
    expect(startPages).toEqual({ 1: 14, 24: 4, 25: 6 });
  });

  it('needs both repairs: each one alone leaves a row red', () => {
    const { lab } = open();
    for (const settings of [
      { ...OPENING, list_time: 'after_checks' },
      { ...OPENING, list_time: 'before_checks' },
      { ...OPENING, first_read: 'list_and_test' },
      { ...WINNER, list_time: 'before_checks' },
      { ...WINNER, chat: 'container_disk' },
      { ...WINNER, files_place: 'local_commit' },
    ]) {
      const run = evaluateRun(lab, { settings, guess: null, previous: null })!;
      expect(run.goalReached, JSON.stringify(settings)).toBe(false);
    }
  });

  it('plays all combinations through the real action', () => {
    const { lab, newPlayer } = open();
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played.length).toBeGreaterThanOrEqual(24);
  });
});

describe('ccdvp_restart_move_to_new_model: 2^3 = 8 combinations', () => {
  type Player = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
  type Facts = Record<string, FactState>;
  const FACT_IDS = ['run_end', 'chat_keeper', 'new_price'];
  const LETTERS: Record<string, string> = {
    let_it_finish: 'A',
    send_it_all: 'B',
    new_session: 'C',
  };

  function open() {
    const asset = readAsset('ccdvp_restart_move_to_new_model');
    if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
      throw new Error('Expected a change_a_fact lab');
    }
    const lab: ChangeAFactLab = asset.lab;
    return { lab, newPlayer: () => createLabPlayer(asset) as unknown as Player };
  }

  /** The two questions of the Step, in their order. */
  function expectedBest(facts: Facts): string {
    if (facts.run_end === 'start') return 'let_it_finish';
    return facts.chat_keeper === 'start' ? 'send_it_all' : 'new_session';
  }

  const states = (screen: ChangeAFactScreen): Facts =>
    Object.fromEntries(Object.entries(screen.facts!).map(([id, fact]) => [id, fact.state]));
  const flip = (state: FactState): FactState => (state === 'start' ? 'other' : 'start');
  /** The right switch in the last round goes straight to the free play. */
  const isSolved = (screen: ChangeAFactScreen) => screen.solved || screen.phase === 'free';

  /** Plays every round up to `stopAt` in the right way. */
  function playTo(stopAt: number): Player {
    const { lab, newPlayer } = open();
    const player = newPlayer();
    player.act({ type: 'click_sentence', sentenceId: 'run_end' });
    player.act({ type: 'next' });
    for (let i = 0; i < stopAt; i += 1) {
      const round = lab.rounds[i];
      const now = states(player.screen);
      if (round.type === 'trick') {
        player.act({ type: 'pick_answer', answerId: expectedBest(now) });
      } else {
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

  it('follows the two questions in each combination, and the price never changes the answer', () => {
    const { lab, newPlayer } = open();
    expect(lab.answers.map((a) => a.id)).toEqual(Object.keys(LETTERS));
    const combinations = listCombinations(
      FACT_IDS.map((id): [string, string[]] => [id, ['start', 'other']])
    ) as Facts[];
    expect(combinations).toHaveLength(8);
    const counts: Record<string, number> = {};
    for (const facts of combinations) {
      const { best } = findBestAnswer(lab, facts);
      expect(best, JSON.stringify(facts)).toBe(expectedBest(facts));
      expect(findBestAnswer(lab, { ...facts, new_price: flip(facts.new_price) }).best).toBe(best);
      counts[best] = (counts[best] ?? 0) + 1;
    }
    expect(counts).toEqual({ let_it_finish: 4, send_it_all: 2, new_session: 2 });
    expect(changeAFactForm.dryRun(lab, newPlayer).problems).toEqual([]);
  });

  it('opens on A, and only the sentence about the end of the run decides', () => {
    const { lab, newPlayer } = open();
    const player = newPlayer();
    expect(player.screen.bestAnswerId).toBe('let_it_finish');
    for (const { id } of lab.sentences.filter((s) => s.id !== 'run_end')) {
      player.act({ type: 'click_sentence', sentenceId: id });
      expect(player.screen.solved, id).toBe(false);
    }
    player.act({ type: 'click_sentence', sentenceId: 'run_end' });
    expect(player.screen.solved).toBe(true);
  });

  it('names the right letter in the reply to every possible switch, with one solution per round', () => {
    const { lab } = open();
    expect(lab.rounds.map((r) => (r.type === 'switch' ? LETTERS[r.target] : r.switches))).toEqual([
      'B',
      'new_price',
      'C',
    ]);
    lab.rounds.forEach((round, i) => {
      if (round.type === 'trick') {
        const best = expectedBest(states(playTo(i).screen));
        expect(best).toBe('send_it_all');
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
        const letters = [...round.replies[factId].matchAll(/\b([ABC])(?= becomes\b| stays\b)/g)];
        expect(letters.map((m) => m[1]), label).toEqual([LETTERS[newBest]]);
        expect(/ stays the best answer/.test(round.replies[factId]), label).toBe(newBest === oldBest);
        if (isSolved(player.screen)) solving.push(factId);
      }
      expect(solving, `round ${i}`).toHaveLength(1);
    });
  });

  it('ends with the list of all three ways', () => {
    const { lab } = open();
    const player = playTo(lab.rounds.length);
    expect(player.completed).toBe(true);
    expect(player.screen.phase).toBe('free');
    expect(player.screen.summary!.map((s) => s.answerId)).toEqual(Object.keys(LETTERS));
  });
});

describe('ccdvp_restart_what_changed: three decisions', () => {
  it('has one low-risk choice per decision, and each choice leads on', () => {
    const asset = readAsset('ccdvp_restart_what_changed');
    if (asset.widget_kind !== 'scenario_walkthrough') throw new Error('Expected a walkthrough');
    const ids = asset.stages.map((stage) => stage.stage_id);
    expect(ids).toHaveLength(3);
    asset.stages.forEach((stage, i) => {
      expect(stage.choices, stage.stage_id).toHaveLength(3);
      expect(
        stage.choices.filter((choice) => choice.risk_level === 'low'),
        stage.stage_id
      ).toHaveLength(1);
      for (const choice of stage.choices) {
        expect(choice.next_stage_id ?? null, choice.choice_id).toBe(ids[i + 1] ?? null);
      }
    });
  });
});
