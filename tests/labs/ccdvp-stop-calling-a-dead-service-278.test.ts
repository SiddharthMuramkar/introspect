import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import type { LabSettings } from '@/lib/labs/shared/settings';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/**
 * Ticket #278: every combination of the two labs in `ccdvp-stop-calling-a-dead-service` (24 + 36)
 * and every way through the cinema walkthrough (27). The numbers of the breaker lab come from a small
 * simulation here, so the texts can't drift from what they claim.
 */

type Player = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSETS_DIR = 'content/courses/ccdv-p/assets/ccdvp-reliability';
const DOMAIN = 'ccdvp-d2';

function readAsset(assetId: string): WidgetAssetDocument {
  const file = path.resolve(process.cwd(), ASSETS_DIR, `${assetId}.yaml`);
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

function open(assetId: string) {
  const asset = readAsset(assetId);
  if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
    throw new Error(`${assetId} is not a guess_and_run lab`);
  }
  const newPlayer = () => createLabPlayer(asset) as unknown as Player;
  return { lab: asset.lab as GuessAndRunLab, newPlayer };
}

/** Runs one combination directly and through the player, which must agree. */
function run(assetId: string, settings: LabSettings, guess: string) {
  const { lab, newPlayer } = open(assetId);
  const player = newPlayer();
  player.act({ type: 'run' }, { settings, guess });
  const shown = player.screen.run!;
  expect(shown).toEqual(evaluateRun(lab, { settings, guess, previous: null }));
  expect(player.completed).toBe(shown.goalReached);
  return shown;
}

const countRight = (rows: Record<string, { right: boolean }>) =>
  Object.values(rows).filter((row) => row.right).length;

describe('ccdvp_dead_path_per_cause: 2 x 2 x 3 x 2 = 24 combinations', () => {
  const ASSET = 'ccdvp_dead_path_per_cause';

  it('opens on the HTTP status alone, which fails all four rows', () => {
    const { lab, newPlayer } = open(ASSET);
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      checks: 'status_only',
      after_429: 'wait_longer',
      after_refusal: 'same_model',
      after_full: 'raise_max',
    });
    expect(player.screen.run).toBeNull();
    const { rows, why } = run(ASSET, player.draft.settings, 'few');
    expect(countRight(rows)).toBe(0);
    expect(why).toContain('never uses your rules for `stop_reason`');
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(24 + 1);
  });

  it('gives each cause its own ending and reaches the goal in exactly one combination', () => {
    const goals: LabSettings[] = [];
    let count = 0;
    for (const checks of ['status_only', 'status_and_reason']) {
      for (const after_429 of ['wait_longer', 'read_code']) {
        for (const after_refusal of ['same_model', 'keep_reply', 'drop_reply']) {
          for (const after_full of ['raise_max', 'shorten']) {
            count += 1;
            const settings = { checks, after_429, after_refusal, after_full };
            const label = JSON.stringify(settings);
            const { rows, goalReached, line, why } = run(ASSET, settings, 'some');
            const seesReason = checks === 'status_and_reason';

            // A 429 is an HTTP status, so only its own rule counts. The three 200s need stop_reason.
            expect(rows.spend_cap.right, label).toBe(after_429 === 'read_code');
            expect(rows.full_window.right, label).toBe(seesReason && after_full === 'shorten');
            expect(rows.refused.right, label).toBe(seesReason && after_refusal === 'drop_reply');
            expect(rows.polite_no.right, label).toBe(seesReason);

            // The hotel is booked whenever the code runs the tool call of the refused reply
            expect(/books (the|a) hotel/.test(rows.refused.text), label).toBe(
              !seesReason || after_refusal === 'keep_reply'
            );
            if (!seesReason) {
              expect(rows.full_window.text, label).toContain('takes the 200 as success');
              expect(why, label).toContain('takes each 200 as success');
            } else {
              expect(why, label).not.toContain('takes each 200 as success');
            }

            const right = countRight(rows);
            expect(line, label).toMatch(
              [/^None of the four/, /^One of four/, /^Two of four/, /^Three of four/, /^All four/][
                right
              ]
            );
            if (/three rules/.test(why)) expect(right, label).toBe(1);
            if (/two rules/.test(why)) expect(right, label).toBe(2);
            if (goalReached) goals.push(settings);
          }
        }
      }
    }
    expect(count).toBe(24);
    expect(goals).toEqual([
      {
        checks: 'status_and_reason',
        after_429: 'read_code',
        after_refusal: 'drop_reply',
        after_full: 'shorten',
      },
    ]);
  });
});

describe('ccdvp_dead_circuit_breaker: 3 x 2 x 2 x 3 = 36 combinations', () => {
  const ASSET = 'ccdvp_dead_circuit_breaker';
  const OUTAGE_SECONDS = 600;
  const OPEN_SECONDS = 120;
  /** One guest asks every 10 seconds, and a question gets 4 tries with waits of 5, 10 and 20. */
  const GUESTS = Array.from({ length: 60 }, (_, n) => n * 10);
  const TRY_AFTER = [0, 5, 15, 35];

  /** The ten minutes from 20:00: how many calls fail, who waits how long, how many tests fail. */
  function simulateOutage(threshold: number, testWithAll: boolean) {
    const tries = GUESTS.flatMap((guest) =>
      TRY_AFTER.map((after) => ({ guest, at: guest + after }))
    )
      .filter(({ at }) => at < OUTAGE_SECONDS)
      .sort((a, b) => a.at - b.at || a.guest - b.guest);
    if (tries.length < threshold) {
      return { failed: tries.length, testedAt: [] as string[], lastTest: 0, waits: [] as number[] };
    }
    const openedAt = tries[threshold - 1].at;
    // Everybody who was trying gets the page at the moment the breaker opens
    const waits = GUESTS.filter((guest) => guest < openedAt).map((guest) => openedAt - guest);
    let failed = threshold;
    let lastTest = 0;
    const testedAt: string[] = [];
    for (let at = openedAt + OPEN_SECONDS; at < OUTAGE_SECONDS; at += OPEN_SECONDS) {
      testedAt.push(`20:0${Math.floor(at / 60)}`);
      lastTest = testWithAll ? GUESTS.filter((guest) => guest <= at).length : 1;
      failed += lastTest;
    }
    return { failed, testedAt, lastTest, waits };
  }

  /** Before 20:00: one 529 at 19:00 between good answers, five refusals in a row at 19:30. */
  function shutsByMistake(threshold: number, countRefusals: boolean) {
    const mistakes = new Set<string>();
    const evening = ['ok', '529', 'ok', ...Array<string>(5).fill('refusal'), 'ok'];
    let inARow = 0;
    for (const reply of evening) {
      const fails = reply === '529' || (reply === 'refusal' && countRefusals);
      inARow = fails ? inARow + 1 : 0;
      if (inARow >= threshold) mistakes.add(reply);
    }
    return mistakes;
  }

  it('opens without a working breaker, so that guests run into the outage', () => {
    const { lab, newPlayer } = open(ASSET);
    const player = newPlayer();
    expect(player.draft.settings).toEqual({
      opens_after: 'never',
      count_group: { count_refusals: true },
      test_with: 'all_waiting',
      open_page: 'error_page',
    });
    expect(player.screen.run).toBeNull();
    const { rows } = run(ASSET, player.draft.settings, 'few');
    expect(rows.failed_calls.right).toBe(false);
    expect(rows.guest_wait.right).toBe(false);
    expect(rows.shown_page.right).toBe(false);
    expect(rows.other_times.right).toBe(true);
    const dryRun = guessAndRunForm.dryRun(lab, newPlayer);
    expect(dryRun.problems).toEqual([]);
    expect(dryRun.played).toHaveLength(36 + 1);
  });

  it('matches the simulation in every combination and reaches the goal in exactly one', () => {
    const goals: LabSettings[] = [];
    let count = 0;
    for (const opens_after of ['never', 'one', 'five']) {
      for (const count_refusals of [true, false]) {
        for (const test_with of ['all_waiting', 'one_waiting']) {
          for (const open_page of ['error_page', 'saved_answers', 'saved_with_time']) {
            count += 1;
            const settings = {
              opens_after,
              count_group: { count_refusals },
              test_with,
              open_page,
            };
            const label = JSON.stringify(settings);
            const { rows, goalReached, line } = run(ASSET, settings, 'some');
            const threshold = { never: Infinity, one: 1, five: 5 }[opens_after]!;
            const opens = Number.isFinite(threshold);
            const outage = simulateOutage(threshold, test_with === 'all_waiting');
            const mistakes = shutsByMistake(threshold, count_refusals);

            // Failed calls: the number in the text is the simulated one
            expect(rows.failed_calls.right, label).toBe(outage.failed < 10);
            const about = /^About (\d+)/.exec(rows.failed_calls.text);
            const exact = /^(\d+):/.exec(rows.failed_calls.text);
            if (about) {
              expect(Math.abs(Number(about[1]) - outage.failed), label).toBeLessThanOrEqual(5);
              if (opens) {
                expect(rows.failed_calls.text, label).toContain('about 50 of them at 20:08');
                expect(outage.testedAt.at(-1), label).toBe('20:08');
                expect(Math.abs(50 - outage.lastTest), label).toBeLessThanOrEqual(1);
              }
            } else {
              expect(Number(exact![1]), label).toBe(outage.failed);
              const times = outage.testedAt.join(', ').replace(/, ([^,]+)$/, ' and $1');
              expect(rows.failed_calls.text, label).toContain(`then tests at ${times}.`);
            }

            // Waiting: 35 seconds of pauses, or only until the breaker opens
            expect(rows.guest_wait.right, label).toBe(opens);
            if (!opens) {
              const pauses = TRY_AFTER.slice(1).map((after, n) => after - TRY_AFTER[n]);
              expect(rows.guest_wait.text, label).toContain(
                `${TRY_AFTER.at(-1)} seconds (${pauses.join(' + ')})`
              );
            } else if (opens_after === 'five') {
              expect(outage.waits, label).toHaveLength(2);
              expect(Math.max(...outage.waits), label).toBe(15);
              expect(rows.guest_wait.text, label).toContain('first two guests wait up to 15 seconds');
            } else {
              expect(outage.waits, label).toEqual([]);
              expect(rows.guest_wait.text, label).toContain('No wait');
            }

            expect(rows.shown_page.right, label).toBe(opens && open_page === 'saved_with_time');

            // Other times: a mistake before the outage comes first, then the return at 20:10
            expect(rows.other_times.right, label).toBe(
              !opens || (mistakes.size === 0 && test_with === 'one_waiting')
            );
            expect(/19:00/.test(rows.other_times.text), label).toBe(mistakes.has('529'));
            expect(/19:30/.test(rows.other_times.text), label).toBe(mistakes.has('refusal'));
            if (opens && mistakes.size === 0 && test_with === 'all_waiting') {
              expect(rows.other_times.text, label).toContain(`${GUESTS.length} questions`);
            }

            expect(line, label).toMatch(
              [/^None/, /^One of four/, /^Two of four/, /^Three of four/, /^All four/][
                countRight(rows)
              ]
            );
            if (goalReached) goals.push(settings);
          }
        }
      }
    }
    expect(count).toBe(36);
    expect(goals).toEqual([
      {
        opens_after: 'five',
        count_group: { count_refusals: false },
        test_with: 'one_waiting',
        open_page: 'saved_with_time',
      },
    ]);
  });
});

describe('ccdvp_dead_count_real_calls: 27 calls for one email', () => {
  it('has the numbers of the code in its options', () => {
    const asset = readAsset('ccdvp_dead_count_real_calls');
    if (asset.widget_kind !== 'concept_check') throw new Error('not a concept check');
    const runs = Number(/\$tries = (\d+)/.exec(asset.code_snippet!)![1]);
    const rounds = Number(/\$i <= (\d+)/.exec(asset.code_snippet!)![1]);
    const sdkAttempts = 1 + 2; // the first call and two retries by default
    const right = asset.options.find(
      (option) => option.option_id === asset.server_only.correct_option_ids[0]
    )!;
    expect(right.label.startsWith(`${runs * rounds * sdkAttempts} calls.`)).toBe(true);
    expect(runWidgetAssetQaDryRun(asset, DOMAIN).errors).toEqual([]);
  });
});

describe('ccdvp_dead_give_less: three decisions', () => {
  const asset = readAsset('ccdvp_dead_give_less');
  if (asset.widget_kind !== 'scenario_walkthrough') throw new Error('not a walkthrough');
  const { stages } = asset;

  it('passes the generic dry run', () => {
    expect(runWidgetAssetQaDryRun(asset, DOMAIN).errors).toEqual([]);
  });

  it('reaches the end on all 27 ways, with one good choice in each decision', () => {
    const ways: string[][] = [];
    const walk = (stageId: string, chosen: string[]) => {
      const stage = stages.find((s) => s.stage_id === stageId)!;
      for (const choice of stage.choices) {
        const way = [...chosen, choice.choice_id];
        if (choice.next_stage_id) walk(choice.next_stage_id, way);
        else ways.push(way);
      }
    };
    walk(stages[0].stage_id, []);
    expect(ways).toHaveLength(27);
    expect(ways.every((way) => way.length === 3)).toBe(true);
    expect(
      stages.map((s) => s.choices.filter((c) => c.risk_level === 'low').map((c) => c.choice_id))
    ).toEqual([['seats_first'], ['queue_with_time'], ['clear_line']]);
  });

  it('ends every way with the test on a quiet Tuesday', () => {
    for (const choice of stages[2].choices) {
      expect(choice.consequence_markdown, choice.choice_id).toContain('last Tuesday, a quiet day');
      expect(choice.consequence_markdown, choice.choice_id).toContain('no job started again');
    }
  });
});
