import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/** #267: every combination (2 x 2 x 2 x 2 = 16) of the lab in ccarp-find-what-breaks-first Step 2. */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const LAB_FILE = path.resolve(
  process.cwd(),
  'content/courses/ccar-p/assets/ccarp-whole-design/ccarp_breaks_sale_lab.yaml'
);

/** The made-up numbers of the ticket shop, all in the busiest minute of the sale. */
const TRAFFIC = 3;
const REQUESTS = 200 * TRAFFIC;
const REQUEST_LIMIT = 1000;
const FIXED_TOKENS = 5000;
const NEW_TOKENS = 500;
const TOKEN_LIMIT = 2_000_000;
const MEMORY_GB = 2 * TRAFFIC;
const MEMORY_LIMIT_GB = 8;
const SEAT_CALLS = 50 * TRAFFIC;
const PRINT_SHARE = 0.6;
const SEAT_LIMIT = 100;

const OFF = { cache_rules: false, second_server: false, seat_queue: false, night_batch: false };

function openLab() {
  const asset = WidgetAssetSchema.parse(parseYaml(fs.readFileSync(LAB_FILE, 'utf8')));
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error('Expected a guess_and_run lab');
  }
  return {
    lab: asset.lab as GuessAndRunLab,
    newPlayer: () => createLabPlayer(asset) as unknown as Player,
  };
}

function allSettings() {
  const flags = [false, true];
  return flags.flatMap((cache_rules) =>
    flags.flatMap((second_server) =>
      flags.flatMap((seat_queue) =>
        flags.map((night_batch) => ({
          changes: { cache_rules, second_server, seat_queue, night_batch },
        }))
      )
    )
  );
}

/** Works out each part's load from the numbers, without the lab file. */
function loads(changes: typeof OFF) {
  const tokens = REQUESTS * (NEW_TOKENS + (changes.cache_rules ? 0 : FIXED_TOKENS));
  const accepted = Math.min(1, TOKEN_LIMIT / tokens);
  return {
    memory: MEMORY_GB / (changes.second_server ? 2 : 1),
    tokens,
    accepted,
    seatCalls: SEAT_CALLS * accepted * (changes.seat_queue ? 1 - PRINT_SHARE : 1),
    count: Object.values(changes).filter(Boolean).length,
  };
}

describe('ccarp-find-what-breaks-first Step 2 lab (16 combinations)', () => {
  it('plays every combination in the dry run without a problem', () => {
    const { lab, newPlayer } = openLab();
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(allSettings()).toHaveLength(16);
    expect(dryRun.played).toHaveLength(16 + 1);
  });

  it('opens with one part over its limit, although two look too small on paper', () => {
    const { newPlayer } = openLab();
    const player = newPlayer();
    expect(player.draft.settings).toEqual({ changes: OFF });
    player.act({ type: 'run' }, { guess: 'two_over' });
    const run = player.screen.run!;
    expect(run.goalReached).toBe(false);
    expect(player.completed).toBe(false);
    expect(Object.entries(run.rows).filter(([, row]) => !row.right).map(([id]) => id)).toEqual([
      'input_tokens',
    ]);
    expect(REQUESTS * (FIXED_TOKENS + NEW_TOKENS)).toBeGreaterThan(TOKEN_LIMIT);
    expect(SEAT_CALLS).toBeGreaterThan(SEAT_LIMIT);
  });

  it('gives the rows and the goal that the numbers give, for each combination', () => {
    const { lab, newPlayer } = openLab();
    const goals: unknown[] = [];

    for (const settings of allSettings()) {
      const name = JSON.stringify(settings);
      const run = evaluateRun(lab, { settings, guess: 'one_over', previous: null });
      const player = newPlayer();
      player.act({ type: 'run' }, { settings, guess: 'one_over' });
      expect(player.screen.run, name).toEqual(run);

      const load = loads(settings.changes);
      const expected = {
        memory: load.memory <= MEMORY_LIMIT_GB,
        requests: REQUESTS <= REQUEST_LIMIT,
        input_tokens: load.tokens <= TOKEN_LIMIT,
        seat_system: load.seatCalls <= SEAT_LIMIT,
        change_count: load.count <= 2,
      };
      for (const [row, right] of Object.entries(expected)) {
        expect(run!.rows[row].right, `${name} ${row}`).toBe(right);
      }
      expect(run!.rows.memory.text, name).toContain(`${load.memory} GB`);
      expect(run!.rows.requests.text, name).toContain(`${REQUESTS}.`);
      expect(run!.rows.input_tokens.text, name).toContain(`${load.tokens / 1_000_000} million`);
      const seatCalls = Number(/Sale: (?:about )?(\d+)/.exec(run!.rows.seat_system.text)![1]);
      expect(Math.abs(seatCalls - load.seatCalls), name).toBeLessThan(2);

      const over = ['memory', 'requests', 'input_tokens', 'seat_system'].filter(
        (row) => !run!.rows[row].right
      );
      expect(run!.line, name).toContain(over.length === 0 ? 'All four loads stay' : 'One load goes');
      expect(run!.goalReached, name).toBe(over.length === 0 && load.count <= 2);
      if (run!.goalReached) goals.push(settings.changes);
    }

    expect(goals).toEqual([{ ...OFF, cache_rules: true, seat_queue: true }]);
  });

  it('uncovers the seat system once the cache makes room at Claude', () => {
    const { lab } = openLab();
    const run = evaluateRun(lab, {
      settings: { changes: { ...OFF, cache_rules: true } },
      guess: 'one_over',
      previous: null,
    });
    expect(run!.rows.input_tokens.right).toBe(true);
    expect(run!.rows.seat_system.right).toBe(false);
    expect(run!.line).toBe('One load goes over its limit: the calls to the seat system.');
  });

  it('completes on the winning run, also after a wrong first try', () => {
    const { newPlayer } = openLab();
    const player = newPlayer();
    player.act({ type: 'run' }, { guess: 'none_over' });
    expect(player.completed).toBe(false);
    player.act(
      { type: 'run' },
      { settings: { changes: { ...OFF, cache_rules: true, seat_queue: true } } }
    );
    expect(player.screen.run!.goalReached).toBe(true);
    expect(player.completed).toBe(true);
  });
});
