import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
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
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import type { LabAsset } from './lab-samples';

/**
 * Ticket #287: every combination of the two labs of `ccdvp-make-it-faster`, checked against small
 * models of the waits:
 *   - Step 3 (`ccdvp_faster_s3_cache_lab`): 3 x 2 x 2 = 12, against a cache with a clock
 *   - Step 4 (`ccdvp_faster_s4_fix_lab`): 2^4 = 16, against the seconds that each change saves
 */

const ASSETS_DIR = 'content/courses/ccdv-p/assets/ccdvp-cost-and-speed';
const CACHE_LAB = 'ccdvp_faster_s3_cache_lab';
const FIX_LAB = 'ccdvp_faster_s4_fix_lab';

function readAsset(assetId: string) {
  const file = path.resolve(process.cwd(), ASSETS_DIR, `${assetId}.yaml`);
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

describe('Make it faster: QA dry runs', () => {
  it.each([
    'ccdvp_faster_s1_read_the_waits',
    'ccdvp_faster_s2_side_by_side',
    CACHE_LAB,
    FIX_LAB,
    ...[1, 2, 3].flatMap((n) => [`ccdvp_faster_quiz_${n}`, `ccdvp_faster_quiz_${n}_twin`]),
  ])('%s passes the dry run', (assetId) => {
    const report = runWidgetAssetQaDryRun(readAsset(assetId));
    expect(report.errors).toEqual([]);
    expect(report.ok).toBe(true);
  });
});

describe('Step 3: one morning at the airline (12 combinations)', () => {
  type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
  type Place = 'before_manual' | 'after_manual' | 'at_end';
  type Lifetime = 'five_minutes' | 'one_hour';

  const open = () => createLabPlayer(readAsset(CACHE_LAB) as LabAsset) as unknown as Player;

  const READ_MANUAL_SECONDS = 2;
  const FROM_CACHE_SECONDS = 0.5;
  const clock = (hour: number, minute: number) => (hour * 60 + minute) * 60;

  /** Entries can be read after the first answer has started, until the lifetime is over. */
  class ClockCache {
    private entries = new Map<string, { readyAt: number; goneAt: number }>();
    constructor(private readonly lifetimeSeconds: number) {}

    /** Sends requests at the same second. Returns how many leading parts each one found saved. */
    send(at: number, requests: readonly string[][], markAfter: number): number[] {
      const found = requests.map((parts) => {
        const entry = this.entries.get(JSON.stringify(parts.slice(0, markAfter)));
        return entry && entry.readyAt <= at && at < entry.goneAt ? markAfter : 0;
      });
      requests.forEach((parts, i) => {
        const manualIsSaved = found[i] >= MANUAL_PARTS;
        this.entries.set(JSON.stringify(parts.slice(0, markAfter)), {
          readyAt: found[i] ? at : at + (manualIsSaved ? FROM_CACHE_SECONDS : READ_MANUAL_SECONDS),
          goneAt: at + this.lifetimeSeconds,
        });
      });
      return found;
    }
  }

  // tools, system prompt, manual, time, question
  const request = (time: string, question: string) => ['tools', 'system', 'manual', time, question];
  const MANUAL_PARTS = 3;
  const MARK_AFTER: Record<Place, number> = { before_manual: 2, after_manual: 3, at_end: 5 };
  const ROWS: Array<[string, number, string[][]]> = [
    ['ten_at_once', clock(8, 0), Array.from({ length: 10 }, (_, i) => request('8:00', `q${i}`))],
    ['two_minutes_later', clock(8, 2), [request('8:02', 'q10')]],
    ['twenty_minutes_later', clock(8, 22), [request('8:22', 'q11')]],
  ];

  const PLACES: Place[] = ['before_manual', 'after_manual', 'at_end'];
  const CASES = PLACES.flatMap((place) =>
    (['five_minutes', 'one_hour'] as Lifetime[]).flatMap((lifetime) =>
      [false, true].map((warmUp): [Place, Lifetime, boolean] => [place, lifetime, warmUp])
    )
  );

  function run(place: Place, lifetime: Lifetime, warmUp: boolean) {
    const player = open();
    const settings = { mark_place: place, lifetime, before_opening: { warm_up: warmUp } };
    player.act({ type: 'run' }, { settings, guess: 'some' });
    expect(player.completed).toBe(player.screen.run!.goalReached);
    return player.screen.run!;
  }

  it('opens with the mark after the question, where nobody gets a fast answer', () => {
    expect(open().draft.settings).toEqual({
      mark_place: 'at_end',
      lifetime: 'five_minutes',
      before_opening: { warm_up: false },
    });
    expect(run('at_end', 'five_minutes', false).line).toBe('0 of 3 right.');
  });

  it.each(CASES)('mark %s, lifetime %s, request at 7:50 %s', (place, lifetime, warmUp) => {
    const result = run(place, lifetime, warmUp);
    const cache = new ClockCache(lifetime === 'one_hour' ? 3600 : 300);
    const markAfter = MARK_AFTER[place];
    if (warmUp) cache.send(clock(7, 50), [request('7:50', 'warmup')], markAfter);

    let fastRows = 0;
    for (const [rowId, at, requests] of ROWS) {
      const found = cache.send(at, requests, markAfter);
      expect(new Set(found).size, rowId).toBe(1);
      const fast = found[0] >= MANUAL_PARTS;
      if (fast) fastRows += 1;

      const row = result.rows[rowId];
      const label = `${rowId}: ${row.text}`;
      expect(row.right, label).toBe(fast);
      expect(/^Half a second/.test(row.text), label).toBe(fast);
      expect(/^(About )?2 seconds/i.test(row.text), label).toBe(!fast);
      if (/Only the tools and the system prompt come from the cache/.test(row.text)) {
        expect(found[0], label).toBe(2);
      }
      if (/even the tools and the system prompt are gone/.test(row.text)) {
        expect(found[0], label).toBe(0);
      }
    }
    expect(result.line).toBe(`${fastRows} of 3 right.`);
    expect(result.goalReached).toBe(fastRows === 3);
  });

  it('has one winner, and neither the lifetime nor the early request is enough alone', () => {
    const lines = CASES.filter((c) => run(...c).goalReached);
    expect(lines).toEqual([['after_manual', 'one_hour', true]]);
    expect(run('after_manual', 'one_hour', false).line).toBe('2 of 3 right.');
    expect(run('after_manual', 'five_minutes', true).line).toBe('1 of 3 right.');
  });
});

describe('Step 4: 24 seconds for one answer (16 combinations)', () => {
  type Player = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
  type Facts = Record<string, FactState>;
  const FACT_IDS = ['manual', 'lookups', 'reader', 'field_name'];
  const LETTERS: Record<string, string> = {
    side_by_side: 'A',
    cache_mark: 'B',
    stream_answer: 'C',
    lower_effort: 'D',
  };

  function open() {
    const asset = readAsset(FIX_LAB);
    if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'change_a_fact') {
      throw new Error('Expected a change_a_fact lab');
    }
    const lab: ChangeAFactLab = asset.lab;
    return { lab, newPlayer: () => createLabPlayer(asset) as unknown as Player };
  }

  /** The seconds of each part, and what each change takes off the wait that counts. */
  function savings(facts: Facts): Record<string, number> {
    const LOOKUP = 3;
    const WRITING = 3;
    return {
      side_by_side: facts.lookups === 'start' ? 4 * LOOKUP - LOOKUP : 0,
      cache_mark: facts.manual === 'start' ? 6 - 1.5 : 0,
      stream_answer: facts.reader === 'start' ? WRITING : 0,
      lower_effort: 3 - 1,
    };
  }
  function expectedBest(facts: Facts): string {
    const ranked = Object.entries(savings(facts)).sort((a, b) => b[1] - a[1]);
    expect(ranked[0][1]).toBeGreaterThan(ranked[1][1]);
    return ranked[0][0];
  }

  const states = (screen: ChangeAFactScreen): Facts =>
    Object.fromEntries(Object.entries(screen.facts!).map(([id, fact]) => [id, fact.state]));
  const flip = (state: FactState): FactState => (state === 'start' ? 'other' : 'start');

  it('picks the biggest saving in every combination, and the field name never matters', () => {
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
      expect(findBestAnswer(lab, { ...facts, field_name: flip(facts.field_name) }).best).toBe(best);
      counts[best] = (counts[best] ?? 0) + 1;
    }
    expect(counts).toEqual({ side_by_side: 8, cache_mark: 4, stream_answer: 2, lower_effort: 2 });
    expect(changeAFactForm.dryRun(lab, newPlayer).problems).toEqual([]);
  });

  /** The right switch in the last round goes straight to the free play. */
  const isSolved = (screen: ChangeAFactScreen) => screen.solved || screen.phase === 'free';

  /** Plays every round up to `stopAt` in the right way. */
  function playTo(stopAt: number): Player {
    const { lab, newPlayer } = open();
    const player = newPlayer();
    player.act({ type: 'click_sentence', sentenceId: 'lookups' });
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

  it('opens on A, and only the sentence about the lookups decides', () => {
    const { lab, newPlayer } = open();
    const player = newPlayer();
    expect(player.screen.bestAnswerId).toBe('side_by_side');
    for (const { id } of lab.sentences.filter((s) => s.id !== 'lookups')) {
      player.act({ type: 'click_sentence', sentenceId: id });
      expect(player.screen.solved, id).toBe(false);
    }
    player.act({ type: 'click_sentence', sentenceId: 'lookups' });
    expect(player.screen.solved).toBe(true);
  });

  it('names the right letter in the reply to every possible switch, with one solution per round', () => {
    const { lab } = open();
    expect(lab.rounds.map((r) => (r.type === 'switch' ? LETTERS[r.target] : r.switches))).toEqual([
      'B',
      'field_name',
      'C',
      'D',
    ]);
    lab.rounds.forEach((round, i) => {
      if (round.type === 'trick') {
        for (const { id } of lab.answers) {
          const picker = playTo(i);
          picker.act({ type: 'pick_answer', answerId: id });
          const best = expectedBest(states(picker.screen));
          expect(best).toBe('cache_mark');
          expect(round.reply).toMatch(/^B stays the best answer/);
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
        const text = round.replies[factId];
        expect(player.screen.reply!.text, label).toBe(text);
        const letters = [
          ...text.matchAll(/\b([ABCD])(?= is best| becomes| stays)|(?<=still cut: )([ABCD])\b/g),
        ].map((m) => m[1] ?? m[2]);
        expect(letters, label).toEqual([LETTERS[newBest]]);
        expect(/ stays the best answer/.test(text), label).toBe(newBest === oldBest);
        if (isSolved(player.screen)) solving.push(factId);
      }
      expect(solving, `round ${i}`).toHaveLength(1);
    });
  });

  it('ends with the list of all four changes', () => {
    const { lab } = open();
    const player = playTo(lab.rounds.length);
    expect(player.completed).toBe(true);
    expect(player.screen.phase).toBe('free');
    expect(player.screen.summary!.map((s) => s.answerId)).toEqual(Object.keys(LETTERS));
  });
});

describe('the seconds in the texts add up', () => {
  const text = (assetId: string) => JSON.stringify(readAsset(assetId));

  it('Step 1: 3, 19 and 18 seconds', () => {
    const walkthrough = text('ccdvp_faster_s1_read_the_waits');
    expect(1 + 3 + 6 + 9).toBe(19);
    expect(1 + 9 + 8).toBe(18);
    expect(walkthrough).toContain('15 of the 19 seconds');
    expect(walkthrough).toContain('ready after 13'); // 1 + 4 + 8
  });

  it('Step 2: one tool per reply, one after another, side by side', () => {
    const [reply, lookup, refund] = [1.5, 3, 2];
    expect(6 * reply + 4 * lookup + refund).toBe(23);
    expect(3 * reply + 4 * lookup + refund).toBe(18.5);
    expect(3 * reply + lookup + refund).toBe(9.5);
    const bug = text('ccdvp_faster_s2_side_by_side');
    for (const seconds of ['23 seconds', '18.5', '9.5 seconds']) expect(bug).toContain(seconds);
  });

  it('Quiz 1: one best pair of changes, and streaming is half of it', () => {
    const parts = [1, 8, 3 * 4, 6];
    // Each lookup needs the result of the one before, so side by side saves nothing.
    const saved = { cache: 1, effort: 8 - 2, parallel: 0, stream: 6 };
    const total = parts.reduce((a, b) => a + b, 0);
    const values = Object.values(saved);
    const pairs = values.flatMap((a, i) => values.slice(i + 1).map((b) => total - a - b));
    expect(total).toBe(27);
    expect(pairs.filter((wait) => wait <= 15)).toEqual([total - saved.effort - saved.stream]);
    expect(text('ccdvp_faster_quiz_1')).toContain('nothing for 27 seconds');
    expect(text('ccdvp_faster_quiz_1')).toContain('= 15 seconds');
  });

  it('Twin 1: a program waits and reading is the longest part, so the cache wins', () => {
    const [reading, thinking, lookups, writing] = [3 * 3, 4, 2, 6];
    const total = reading + thinking + lookups + writing;
    // Even if only the second and third reply find the price list in the cache.
    const saved = { cache: (reading * 2) / 3, effort: thinking - 1, shorter: writing / 2, stream: 0 };
    const ranked = Object.values(saved).sort((a, b) => b - a);
    expect(ranked[0]).toBe(saved.cache);
    expect(ranked[0]).toBeGreaterThan(ranked[1]);
    const twin = text('ccdvp_faster_quiz_1_twin');
    expect(twin).toContain(`= ${total} seconds`);
    expect(twin).toContain(`${reading} of the ${total} seconds`);
  });

  it('Quiz 2: only one saved book is ready and still there at 9:20', () => {
    const at = (hours: number, minutes: number) => hours * 60 + minutes;
    // Minutes since midnight of the day before, and how long the saved book lives.
    const plans = {
      evening: [at(18, 5), 60],
      early: [at(24 + 7, 50), 60],
      opening: [at(24 + 8, 58), 5],
      right: [at(24 + 9, 18), 5],
    };
    const letters = at(24 + 9, 20);
    const there = Object.entries(plans).filter(([, [saved, life]]) => saved < letters && letters < saved + life);
    expect(there.map(([plan]) => plan)).toEqual(['right']);
  });
});
