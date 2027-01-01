import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type { LabSettings } from '@/lib/labs/shared/settings';
import type { ChangeAFactLab } from '@/lib/labs/what-if-lab/change-a-fact/schema';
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
import type { LabAsset } from './lab-samples';

/** Lesson `ccarp-stop-retries-piling-up` (#262): every combination of its two labs, 12 and 16. */

function loadLab(assetId: string): LabAsset {
  const file = path.resolve(
    process.cwd(),
    'content/courses/ccar-p/assets/ccarp-search-and-uptime',
    `${assetId}.yaml`
  );
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8'))) as LabAsset;
}

describe("ccarp_retries_ease_limit_lab: 2 × 2 × 3 = 12 combinations (#262)", () => {
  const ASSET = loadLab('ccarp_retries_ease_limit_lab');
  const LAB = ASSET.lab as GuessAndRunLab;
  const newPlayer = () =>
    createLabPlayer(ASSET) as unknown as LabPlayer<
      GuessAndRunScreen,
      GuessAndRunDraft,
      GuessAndRunAction
    >;

  const JOBS = ['at_once', 'spread', 'batch'] as const;
  const LIMITS = { input: 500_000, requests: 1_000 };
  const group = (n: number) => n.toLocaleString('en-US');

  /** The numbers of the Step: what shares the limits at 9 a.m., and what it adds up to. */
  function nineOClock(cacheManual: boolean, job: (typeof JOBS)[number]) {
    const chat = { requests: 100, input: 100 * (1_000 + (cacheManual ? 0 : 5_000)) };
    const shared = job === 'at_once' ? { requests: 1_500, input: 1_500 * 400 } : { requests: 0, input: 0 };
    return { chat, requests: chat.requests + shared.requests, input: chat.input + shared.input };
  }

  function run(settings: LabSettings, guess = 'both_over') {
    const player = newPlayer();
    player.act({ type: 'run' }, { settings, guess });
    const shown = player.screen.run!;
    expect(shown).toEqual(evaluateRun(LAB, { settings, guess, previous: null }));
    expect(player.completed).toBe(shown.goalReached);
    return shown;
  }

  it('opens with no change and the job at 9 a.m., and every row fails', () => {
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      changes: { cache_manual: false, higher_limit: false },
      job: 'at_once',
    });
    expect(player.screen.run).toBeNull();
    const { rows } = run(player.draft.settings);
    expect(Object.values(rows).every((row) => !row.right)).toBe(true);
    const dryRun = guessAndRunForm.dryRun(LAB, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(12 + 1);
  });

  it('matches the numbers of the Step in every combination', () => {
    const goals: LabSettings[] = [];
    let count = 0;
    for (const cacheManual of [false, true]) {
      for (const higherLimit of [false, true]) {
        for (const job of JOBS) {
          count += 1;
          const settings = {
            changes: { cache_manual: cacheManual, higher_limit: higherLimit },
            job,
          };
          const label = JSON.stringify(settings);
          const { rows, line, goalReached } = run(settings);
          const sum = nineOClock(cacheManual, job);
          const inputFits = sum.input <= LIMITS.input;
          const requestsFit = sum.requests <= LIMITS.requests;
          const over = Number(!inputFits) + Number(!requestsFit);

          expect(rows.input_row.right, label).toBe(inputFits);
          expect(rows.input_row.text, label).toContain(group(sum.input));
          expect(rows.request_row.right, label).toBe(requestsFit);
          expect(rows.request_row.text, label).toMatch(new RegExp(`^${group(sum.requests)}\\b`));
          expect(rows.chat_row.right, label).toBe(over === 0);
          expect(rows.chat_row.text, label).toMatch(
            [/^No 429/, /^One limit is full/, /^Two limits are full/][over]
          );
          expect(line, label).toMatch(
            [/^Both limits have room/, /^One limit is too low/, /^Both limits are too low/][over]
          );

          // Twice the limits come after five days, which is too late for tomorrow.
          const fitsLater =
            higherLimit &&
            sum.input <= 2 * LIMITS.input &&
            sum.requests <= 2 * LIMITS.requests;
          expect(rows.when_row.right, label).toBe(over === 0);
          expect(rows.when_row.text, label).toMatch(
            over === 0
              ? /^Tomorrow\./
              : fitsLater
                ? /^In 5 days\./
                : higherLimit
                  ? /^Not even in 5 days/
                  : /^Not with these settings/
          );
          expect(goalReached, label).toBe(cacheManual && job !== 'at_once');
          if (goalReached) goals.push(settings);
        }
      }
    }
    expect(count).toBe(12);
    // Both changes are needed. The higher limit never decides.
    expect(goals).toHaveLength(4);
  });
});

describe('ccarp_retries_side_effect_lab: 2⁴ = 16 combinations (#262)', () => {
  const ASSET = loadLab('ccarp_retries_side_effect_lab');
  const LAB = ASSET.lab as ChangeAFactLab;
  const FACT_IDS = ['got_429', 'read_only', 'server_stores_key', 'prompt_check_added'] as const;
  type Facts = Record<(typeof FACT_IDS)[number], FactState>;
  const STATES: FactState[] = ['start', 'other'];
  const COMBINATIONS: Facts[] = STATES.flatMap((got_429) =>
    STATES.flatMap((read_only) =>
      STATES.flatMap((server_stores_key) =>
        STATES.map((prompt_check_added) => ({
          got_429,
          read_only,
          server_stores_key,
          prompt_check_added,
        }))
      )
    )
  );

  /** What is safe. The rule in the system prompt never matters. */
  function safeMove(facts: Facts): string {
    if (facts.got_429 === 'other' || facts.read_only === 'other') return 'retry_as_is';
    return facts.server_stores_key === 'start' ? 'same_key' : 'reconcile';
  }
  const letterOf = (answerId: string) => 'ABC'[LAB.answers.findIndex((a) => a.id === answerId)];

  /** All three outcomes of a check: done, surely never ran, unknown or still running. */
  function expectThreeOutcomes(text: string) {
    expect(text).toMatch(/done\? Use (its|the) result/i);
    expect(text).toMatch(/surely never r[au]n\? Call again, with a limit/i);
    expect(text).toMatch(/unknown or still running\? Stop and tell a person/i);
  }

  const flip = (state: FactState): FactState => (state === 'start' ? 'other' : 'start');
  const play = () =>
    createLabPlayer(ASSET) as unknown as LabPlayer<
      ChangeAFactScreen,
      ChangeAFactDraft,
      ChangeAFactAction
    >;

  const ROUNDS = [
    { solves: ['server_stores_key'], target: 'reconcile' },
    { solves: ['prompt_check_added'], target: 'reconcile' },
    { solves: ['got_429', 'read_only'], target: 'retry_as_is' },
  ] as const;

  /** Plays the first task and the rounds before `round`, and returns the facts at that point. */
  function playTo(player: ReturnType<typeof play>, round: number): Facts {
    const facts: Facts = {
      got_429: 'start',
      read_only: 'start',
      server_stores_key: 'start',
      prompt_check_added: 'start',
    };
    player.act({ type: 'click_sentence', sentenceId: 'server_stores_key' });
    player.act({ type: 'next' });
    ROUNDS.slice(0, round).forEach(({ solves: [solve], target }, i) => {
      facts[solve] = flip(facts[solve]);
      if (LAB.rounds[i].type === 'trick') player.act({ type: 'pick_answer', answerId: target });
      else player.act({ type: 'switch_fact', factId: solve, to: facts[solve] });
      if (player.screen.phase !== 'free') player.act({ type: 'next' });
    });
    return facts;
  }

  it('opens unsolved on the retry with the saved key', () => {
    const { screen, completed } = play();
    expect(completed).toBe(false);
    expect(screen.phase).toBe('find');
    expect(screen.facts).toBeNull();
    expect(screen.bestAnswerId).toBe('same_key');
    expect(screen.answers.map((a) => a.id)).toEqual(['retry_as_is', 'same_key', 'reconcile']);
  });

  it.each(LAB.sentences.map((s) => [s.id] as const))('first task: clicking "%s"', (sentenceId) => {
    const player = play();
    player.act({ type: 'click_sentence', sentenceId });
    expect(player.screen.solved).toBe(sentenceId === 'server_stores_key');
  });

  it.each(ROUNDS.map((r, i) => [i + 1, r.solves, r.target] as const))(
    'round %i: only %j makes %s the best answer',
    (number, solves, target) => {
      const round = LAB.rounds[number - 1];
      if (round.type === 'trick') {
        expect(round.switches).toBe(solves[0]);
        expect(round.reply).toMatch(new RegExp(`^Still ${letterOf(target)}\\.`));
        for (const answer of LAB.answers) {
          const player = play();
          playTo(player, number - 1);
          player.act({ type: 'pick_answer', answerId: answer.id });
          expect(player.screen.reply?.tone).toBe(answer.id === target ? 'right' : 'wrong');
        }
        return;
      }
      expect(round.target).toBe(target);
      for (const factId of FACT_IDS) {
        const player = play();
        const facts = playTo(player, number - 1);
        facts[factId] = flip(facts[factId]);
        player.act({ type: 'switch_fact', factId, to: facts[factId] });
        const best = safeMove(facts);
        expect(player.screen.bestAnswerId, factId).toBe(best);
        expect(player.completed || player.screen.solved, factId).toBe(
          (solves as readonly string[]).includes(factId)
        );
        // The reply names the letter of the answer that is best now.
        expect(round.replies[factId], factId).toMatch(new RegExp(`\\b${letterOf(best)}\\b`));
        expect(player.screen.reply?.text, factId).toBe(round.replies[factId]);
        if (best === 'reconcile' && number === 1) expectThreeOutcomes(round.replies[factId]);
      }
    }
  );

  it('gives each answer its combinations: 12, 2 and 2', () => {
    const counts: Record<string, number> = {};
    for (const facts of COMBINATIONS) {
      counts[safeMove(facts)] = (counts[safeMove(facts)] ?? 0) + 1;
    }
    expect(counts).toEqual({ retry_as_is: 12, same_key: 2, reconcile: 2 });
  });

  it.each(COMBINATIONS.map((facts) => [Object.values(facts).join(' '), facts] as const))(
    'got_429, read_only, server_stores_key, prompt_check_added: %s',
    (_name, wanted) => {
      const player = play();
      const facts = playTo(player, ROUNDS.length);
      expect(player.screen.phase).toBe('free');
      expect(player.completed).toBe(true);

      // End with a switch, so that the last reply belongs to the wanted facts.
      player.act({ type: 'switch_fact', factId: 'got_429', to: flip(wanted.got_429) });
      for (const factId of [...FACT_IDS].reverse()) {
        if (factId !== 'got_429' && facts[factId] === wanted[factId]) continue;
        player.act({ type: 'switch_fact', factId, to: wanted[factId] });
      }
      const best = safeMove(wanted);
      const reply = player.screen.reply!.text;
      expect(player.screen.bestAnswerId).toBe(best);
      for (const factId of FACT_IDS) {
        expect(player.screen.facts?.[factId].state).toBe(wanted[factId]);
      }
      if (best === 'reconcile') {
        expectThreeOutcomes(reply);
        expect(reply).toMatch(/isn't proof: the first call can still finish/);
      } else {
        expect(reply).not.toMatch(/tell a person/);
        expect(reply).toMatch(
          best === 'same_key' ? /same key|stored key/ : /\bA\b/
        );
      }
    }
  );
});
