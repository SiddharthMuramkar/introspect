import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { RpcValidationError } from '@/lib/a2ui/rpc-handlers';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { LessonSchema, WidgetAssetSchema } from '@/lib/content/schemas';
import { buildSizeRequest } from '@/lib/labs/request-lab/size/evaluate';
import { summarizeSizeForTutor } from '@/lib/labs/request-lab/size/tutor-summary';
import type { SizeAction, SizeDraft, SizeScreen } from '@/lib/labs/request-lab/size/types';
import { LabActionError, type LabPlayer } from '@/lib/labs/shared/form';
import { readNumberEntry, type NumberControl } from '@/lib/labs/shared/settings';
import type {
  ChangeAFactAction,
  ChangeAFactDraft,
  ChangeAFactScreen,
  FactState,
} from '@/lib/labs/what-if-lab/change-a-fact/types';
import { hasValidSettings } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import { readLabAsset } from './lab-samples';

/**
 * Ticket #180 — Exhaustive combination & content verification for Lessons 4.3.1 and 4.4.1.
 *
 * Covers all 126 logical combinations across the four new interactive labs:
 *   - 4.3.1 Step 1 (`asset_d4_t3_l1_garden_club_lab`, `change_a_fact`): 8 combinations
 *   - 4.3.1 Step 3 (`asset_d4_t3_l1_photo_captions_lab`, `guess_and_run`): 54 combinations
 *   - 4.3.1 Step 4 (`asset_d4_t3_l1_job_board_lab`, `guess_and_run`): 48 combinations (24 hours × 2 trial states)
 *   - 4.4.1 Step 2 (`asset_d4_t4_l1_shop_move_request`, `request_lab` `size`, no size line): 16 combinations
 */

type ChangeAFactPlayer = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;
type GuessAndRunPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type SizePlayer = LabPlayer<SizeScreen, SizeDraft, SizeAction>;

const GARDEN_CLUB_ID = 'asset_d4_t3_l1_garden_club_lab';
const PHOTO_CAPTIONS_ID = 'asset_d4_t3_l1_photo_captions_lab';
const JOB_BOARD_ID = 'asset_d4_t3_l1_job_board_lab';
const SHOP_MOVE_ID = 'asset_d4_t4_l1_shop_move_request';

const LESSON_431_PATH = path.resolve(
  process.cwd(),
  'content/lessons/domain-4/topic-4-3-lesson-1.yaml'
);
const LESSON_441_PATH = path.resolve(
  process.cwd(),
  'content/lessons/domain-4/topic-4-4-lesson-1.yaml'
);
const BATCHES_DIAGRAM_PATH = path.resolve(
  process.cwd(),
  'content/assets/domain-4/asset_d4_t3_l1_batches_diagram.yaml'
);
const MULTIPASS_WALKTHROUGH_PATH = path.resolve(
  process.cwd(),
  'content/assets/domain-4/asset_d4_t4_l1_multipass_walkthrough.yaml'
);
const QUIZ_441_3_PATH = path.resolve(
  process.cwd(),
  'content/assets/domain-4/asset_d4_t4_l1_quiz_3.yaml'
);

function openChangeAFact(assetId: string): ChangeAFactPlayer {
  return createLabPlayer(readLabAsset(assetId)) as unknown as ChangeAFactPlayer;
}

function openGuessAndRun(assetId: string): GuessAndRunPlayer {
  return createLabPlayer(readLabAsset(assetId)) as unknown as GuessAndRunPlayer;
}

function openSize(assetId: string): SizePlayer {
  return createLabPlayer(readLabAsset(assetId)) as unknown as SizePlayer;
}

function expectRejected400(fn: () => void): void {
  let caught: unknown = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  expect(caught instanceof RpcValidationError || caught instanceof LabActionError).toBe(true);
  expect((caught as { statusCode?: number }).statusCode).toBe(400);
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

describe('Ticket #180 — QA dry runs for all four new lab assets', () => {
  it.each([GARDEN_CLUB_ID, PHOTO_CAPTIONS_ID, JOB_BOARD_ID, SHOP_MOVE_ID])(
    'passes schema validation and runWidgetAssetQaDryRun for %s',
    (assetId) => {
      const asset = readLabAsset(assetId);
      const report = runWidgetAssetQaDryRun(asset);
      expect(report.ok, `${assetId}: ${report.errors.join('; ')}`).toBe(true);
      expect(report.errors).toEqual([]);
    }
  );
});

describe('4.3.1 Step 1 — asset_d4_t3_l1_garden_club_lab (8 combinations)', () => {
  it('opens with Fact 1 deciding, plays rounds D -> C -> B -> trick (fact 3), shows exam examples in closing list, and verifies all 8 combinations in free play', () => {
    const player = openChangeAFact(GARDEN_CLUB_ID);

    // Opening state: find phase, A (standard_api) is best, facts hidden until found
    expect(player.screen.phase).toBe('find');
    expect(player.screen.facts).toBeNull();
    expect(player.screen.bestAnswerId).toBe('standard_api');
    expect(player.screen.sentences).toHaveLength(4);
    expect(player.screen.answers.map((a) => a.id)).toEqual([
      'standard_api',
      'one_batch',
      'lookup_then_batch',
      'two_batches',
    ]);

    // Clicking non-deciding sentences returns wrong feedback
    for (const nonDecider of ['intro', 'table', 'plant']) {
      player.act({ type: 'click_sentence', sentenceId: nonDecider });
      expect(player.screen.solved).toBe(false);
      expect(player.screen.reply?.tone).toBe('wrong');
    }

    // Fact 1 (deadline) decides at the start
    player.act({ type: 'click_sentence', sentenceId: 'deadline' });
    expect(player.screen.solved).toBe(true);
    expect(player.screen.reply?.tone).toBe('right');
    player.act({ type: 'next' });

    // Round 0: switch -> D (two_batches) by flipping deadline
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.round).toBe(0);
    expect(player.screen.task).toContain('D');
    player.act({ type: 'switch_fact', factId: 'deadline', to: 'other' });
    expect(player.screen.solved).toBe(true);
    expect(player.screen.bestAnswerId).toBe('two_batches');
    player.act({ type: 'next' });

    // Round 1: switch -> C (lookup_then_batch) by flipping plant
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.round).toBe(1);
    expect(player.screen.task).toContain('C');
    player.act({ type: 'switch_fact', factId: 'plant', to: 'other' });
    expect(player.screen.solved).toBe(true);
    expect(player.screen.bestAnswerId).toBe('lookup_then_batch');
    player.act({ type: 'next' });

    // Round 2: switch -> B (one_batch) by flipping table
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.round).toBe(2);
    expect(player.screen.task).toContain('B');
    player.act({ type: 'switch_fact', factId: 'table', to: 'other' });
    expect(player.screen.solved).toBe(true);
    expect(player.screen.bestAnswerId).toBe('one_batch');
    player.act({ type: 'next' });

    // Round 3: trick round switches fact 3 (plant) back to start; B stays best
    expect(player.screen.phase).toBe('trick');
    expect(player.screen.round).toBe(3);
    expect(player.screen.facts?.plant.state).toBe('start');
    expect(player.screen.bestAnswerId).toBeNull();

    // Pick right answer B -> transitions directly to free play + closing summary
    player.act({ type: 'pick_answer', answerId: 'one_batch' });
    expect(player.screen.phase).toBe('free');
    expect(player.completed).toBe(true);
    expect(player.screen.bestAnswerId).toBe('one_batch');

    // Closing list includes the exam's examples for A and B
    const summary = player.screen.summary ?? [];
    expect(summary).toHaveLength(4);
    const fitsById = Object.fromEntries(summary.map((s) => [s.answerId, s.fits]));
    expect(fitsById.standard_api).toMatch(/check before a merge/i);
    expect(fitsById.one_batch).toMatch(/overnight reports/i);
    expect(fitsById.one_batch).toMatch(/weekly audits/i);
    expect(fitsById.one_batch).toMatch(/nightly test generation/i);

    // Exhaustively test all 8 combinations in free play
    const states: FactState[] = ['start', 'other'];
    const expectedBest = (
      deadline: FactState,
      table: FactState,
      plant: FactState
    ): string => {
      if (deadline === 'start') return 'standard_api';
      if (table === 'other') return 'one_batch';
      if (plant === 'other') return 'lookup_then_batch';
      return 'two_batches';
    };

    const seen = new Set<string>();
    let count = 0;
    for (const deadline of states) {
      for (const table of states) {
        for (const plant of states) {
          // Move from current free-play state to (deadline, table, plant)
          if (player.screen.facts!.deadline.state !== deadline) {
            player.act({ type: 'switch_fact', factId: 'deadline', to: deadline });
          }
          if (player.screen.facts!.table.state !== table) {
            player.act({ type: 'switch_fact', factId: 'table', to: table });
          }
          if (player.screen.facts!.plant.state !== plant) {
            player.act({ type: 'switch_fact', factId: 'plant', to: plant });
          }
          const key = `${deadline}:${table}:${plant}`;
          seen.add(key);
          count += 1;
          expect(player.screen.bestAnswerId, key).toBe(expectedBest(deadline, table, plant));
          expect(player.screen.reply?.text, key).toBeTruthy();
        }
      }
    }
    expect(count).toBe(8);
    expect(seen.size).toBe(8);
  });
});

describe('4.3.1 Step 3 — asset_d4_t3_l1_photo_captions_lab (all 54 combinations)', () => {
  const GOOD_VALS = ['save', 'send_again'] as const;
  const UNRUN_VALS = ['leave', 'send_again', 'change_send'] as const;
  const ERRORED_VALS = ['leave', 'send_again', 'repair_send'] as const;
  const LANG_VALS = ['leave', 'send_again', 'name_send'] as const;

  it('opens with "Send again" everywhere -> 550 right, 540 sent for nothing, and verifies exact sums across all 54 combinations', () => {
    const opening = openGuessAndRun(PHOTO_CAPTIONS_ID);
    expect(opening.draft.settings).toEqual({
      good_490: 'send_again',
      unrun_60: 'send_again',
      errored_20: 'send_again',
      wrong_lang_30: 'send_again',
    });
    expect(opening.screen.goal).toBe('All 600 captions right, none sent for nothing.');
    expect(opening.screen.guess.options.map((o) => o.label)).toEqual([
      'All 600 right',
      '550 to 599',
      'Fewer than 550',
    ]);

    opening.act({ type: 'run' }, { guess: 'mid_550_599' });
    expect(opening.screen.run?.line).toBe('550 right, 540 sent for nothing.');
    expect(opening.screen.run?.goalReached).toBe(false);

    let totalCombos = 0;
    const goalCombos: string[] = [];

    for (const good of GOOD_VALS) {
      for (const unrun of UNRUN_VALS) {
        for (const errored of ERRORED_VALS) {
          for (const lang of LANG_VALS) {
            totalCombos += 1;
            const player = openGuessAndRun(PHOTO_CAPTIONS_ID);
            player.act(
              { type: 'run' },
              {
                settings: {
                  good_490: good,
                  unrun_60: unrun,
                  errored_20: errored,
                  wrong_lang_30: lang,
                },
                guess: 'all_600',
              }
            );
            const run = player.screen.run!;
            const comboKey = `${good}|${unrun}|${errored}|${lang}`;

            // Exact arithmetic from #180
            const expectedRight =
              490 +
              (unrun !== 'leave' ? 60 : 0) +
              (errored === 'repair_send' ? 20 : 0) +
              (lang === 'name_send' ? 30 : 0);
            const expectedWasted =
              (good === 'send_again' ? 490 : 0) +
              (errored === 'send_again' ? 20 : 0) +
              (lang === 'send_again' ? 30 : 0);

            const expectedLine = `${
              expectedRight === 600 ? 'All 600 right' : `${expectedRight} right`
            }, ${
              expectedWasted === 0 ? 'none sent for nothing' : `${expectedWasted} sent for nothing`
            }.`;
            expect(run.line, comboKey).toBe(expectedLine);

            // Row-level right flags (cross whenever a picture isn't right or was sent for nothing)
            expect(run.rows.row_good.right, comboKey).toBe(good === 'save');
            expect(run.rows.row_unrun.right, comboKey).toBe(unrun !== 'leave');
            expect(run.rows.row_errored.right, comboKey).toBe(errored === 'repair_send');
            expect(run.rows.row_wrong_lang.right, comboKey).toBe(lang === 'name_send');

            const expectedGoal = expectedRight === 600 && expectedWasted === 0;
            expect(run.goalReached, comboKey).toBe(expectedGoal);
            expect(player.completed, comboKey).toBe(expectedGoal);

            if (run.goalReached) {
              goalCombos.push(comboKey);
              if (unrun === 'change_send') {
                const fullResult = `${run.why} ${run.note ?? ''}`;
                expect(fullResult).toMatch(/needed no prompt change/i);
                expect(fullResult).toMatch(/Claude never saw them/i);
              }
            }
          }
        }
      }
    }

    expect(totalCombos).toBe(54);
    expect(goalCombos).toEqual([
      'save|send_again|repair_send|name_send',
      'save|change_send|repair_send|name_send',
    ]);
  });
});

describe('4.3.1 Step 4 — asset_d4_t3_l1_job_board_lab (all 48 combinations + invalid inputs)', () => {
  it('opens with 24 and no tick, rejects invalid entries with the exact error string, and verifies every sum across all 48 combinations', () => {
    const opening = openGuessAndRun(JOB_BOARD_ID);
    expect(opening.draft.settings).toEqual({
      hours: '24',
      trial_group: { trial: false },
    });
    expect(opening.screen.goal).toBe(
      'On time on the slowest day, 2 hours to spare, as few batches as possible.'
    );
    expect(opening.screen.guess.options.map((o) => o.label)).toEqual([
      'On time, 2 hours or more to spare',
      'On time, less to spare',
      'Late on the slowest day',
    ]);

    const hoursControl = opening.screen.controls.find(
      (c): c is NumberControl => c.type === 'number' && c.id === 'hours'
    );
    expect(hoursControl).toBeDefined();
    expect(hoursControl!.label).toBe('Hours between two batches');
    expect(hoursControl!.min).toBe(1);
    expect(hoursControl!.max).toBe(24);
    expect(hoursControl!.error).toBe('Enter a whole number from 1 to 24.');

    // Wrong number entries fail validation and RPC submission
    for (const badEntry of ['0', '25', '-1', 'abc', '4.5', '']) {
      expect(readNumberEntry(hoursControl!, badEntry), `readNumberEntry(${badEntry})`).toBeNull();
      expect(
        hasValidSettings(opening.screen.controls, {
          hours: badEntry,
          trial_group: { trial: true },
        }),
        `hasValidSettings(${badEntry})`
      ).toBe(false);
      expectRejected400(() =>
        opening.act(
          { type: 'run' },
          {
            settings: { hours: badEntry, trial_group: { trial: true } },
            guess: 'late',
          }
        )
      );
    }

    let totalCombos = 0;
    const goalCombos: string[] = [];

    for (let hours = 1; hours <= 24; hours += 1) {
      for (const trial of [false, true]) {
        totalCombos += 1;
        const player = openGuessAndRun(JOB_BOARD_ID);
        player.act(
          { type: 'run' },
          {
            settings: { hours: String(hours), trial_group: { trial } },
            guess: 'late',
          }
        );
        const run = player.screen.run!;
        const key = `hours=${hours},trial=${trial}`;

        const usualRow = run.rows.usual_day;
        const slowestRow = run.rows.slowest_day;

        // No unfilled placeholders remain anywhere, and no text names the exam guide (#244)
        for (const text of [usualRow.text, slowestRow.text, run.line, run.why, run.note ?? '']) {
          expect(text, `${key} unfilled placeholder`).not.toMatch(/\{[^}]+\}/);
          expect(text, key).not.toMatch(/exam guide/i);
        }

        if (trial) {
          // With trial: usual = hours + 1 total, 29 - hours left over; slowest = hours + 24 total
          expect(usualRow.right, key).toBe(true);
          expect(usualRow.text, key).toContain(`${hours + 1} total, ${29 - hours} left over`);
          expect(run.note, key).toContain("20 to 50 rows is our advice, not the docs'.");

          const slowestTotal = hours + 24;
          expect(slowestRow.text, key).toContain(`${slowestTotal} total`);

          if (hours <= 3) {
            expect(slowestRow.right, key).toBe(false);
            expect(slowestRow.text, key).toContain(`${6 - hours} left over`);
            expect(slowestRow.text, key).toMatch(/more batches than needed/i);
            expect(run.goalReached, key).toBe(false);
          } else if (hours === 4) {
            expect(slowestRow.right, key).toBe(true);
            expect(slowestRow.text, key).toContain('28 total, 2 left over');
            expect(run.goalReached, key).toBe(true);
            expect(player.completed, key).toBe(true);
            goalCombos.push(key);
          } else if (hours === 5) {
            expect(slowestRow.right, key).toBe(false);
            expect(slowestRow.text, key).toContain('29 total, 1 hour left over');
            expect(run.goalReached, key).toBe(false);
          } else if (hours === 6) {
            expect(slowestRow.right, key).toBe(false);
            expect(slowestRow.text, key).toContain('30 total, nothing left over');
            expect(run.goalReached, key).toBe(false);
          } else {
            const lateBy = hours - 6;
            const unit = lateBy === 1 ? '1 hour late' : `${lateBy} hours late`;
            expect(slowestRow.right, key).toBe(false);
            expect(slowestRow.text, key).toContain(unit);
            expect(run.line, key).toContain(unit);
            expect(run.goalReached, key).toBe(false);
          }
        } else {
          // Without trial: second batch right away -> usual = hours + 2 (28 - hours left), slowest = hours + 48 (hours + 18 late)
          expect(usualRow.right, key).toBe(true);
          expect(usualRow.text, key).toContain(`${hours + 2} total, ${28 - hours} left over`);
          expect(slowestRow.right, key).toBe(false);
          expect(slowestRow.text, key).toContain(`${hours + 48} total`);
          expect(slowestRow.text, key).toContain(`${hours + 18} hours late`);
          expect(run.line, key).toContain(`${hours + 48} hours (${hours + 18} hours late)`);
          expect(run.why, key).toContain(`${hours + 2} hours on a usual day`);
          expect(run.goalReached, key).toBe(false);
        }
      }
    }

    expect(totalCombos).toBe(48);
    expect(goalCombos).toEqual(['hours=4,trial=true']);
  });
});

describe('4.4.1 Step 2 — asset_d4_t4_l1_shop_move_request (all 16 combinations, no size line)', () => {
  it('omits limit_tokens, hides "mail forms" before Send unless the list is ticked, uses "often" not "always", and verifies all 16 combinations', () => {
    const opening = openSize(SHOP_MOVE_ID);
    expect(opening.screen.limitTokens).toBeUndefined();
    expect('limitTokens' in opening.screen).toBe(false);
    expect(opening.screen.goal).toBe('Find what the plan forgot before the site moves.');
    expect(opening.draft.settings).toEqual({
      reviewer: 'same',
      given: { plan: true, site_list: false, reasons: false },
    });

    // Check opening request does not name mail forms
    const openingReq = buildSizeRequest(opening.screen, opening.draft);
    expect(openingReq.parts.map((p) => `${p.name} ${p.code}`).join('\n')).not.toMatch(
      /mail forms/i
    );

    let totalCombos = 0;
    const goalCombos: string[] = [];

    for (const reviewer of ['same', 'fresh'] as const) {
      for (const plan of [false, true]) {
        for (const site_list of [false, true]) {
          for (const reasons of [false, true]) {
            totalCombos += 1;
            const key = `${reviewer}|plan=${plan}|list=${site_list}|reasons=${reasons}`;
            const player = openSize(SHOP_MOVE_ID);
            const settings = {
              reviewer,
              given: { plan, site_list, reasons },
            };

            // Before reply: ONLY the list part names the mail forms
            const req = buildSizeRequest(player.screen, { settings, changed: true });
            const nonListText = req.parts
              .filter((p) => p.id !== 'site_list_part')
              .map((p) => `${p.name} ${p.code}`)
              .join('\n');
            expect(nonListText, `${key} non-list parts must not name mail forms`).not.toMatch(
              /mail forms/i
            );
            const listPart = req.parts.find((p) => p.id === 'site_list_part');
            if (site_list) {
              expect(listPart?.code, key).toMatch(/mail forms/i);
            } else {
              expect(listPart, key).toBeUndefined();
            }

            // Send and inspect reply
            player.act({ type: 'send' }, { settings, changed: true });
            const reply = player.screen.reply!;
            expect(reply, key).not.toBeNull();
            expect(reply.error).toBeUndefined();

            // Words say "often", not "always"
            expect(reply.why, `${key} must not say "always"`).not.toMatch(/\balways\b/i);

            const parsed = JSON.parse(reply.code) as {
              role: string;
              content: Array<{ type: string; text: string }>;
            };
            expect(parsed.role).toBe('assistant');
            const replyText = parsed.content[0].text;

            if (reviewer === 'same') {
              expect(replyText, key).toMatch(/approved/i);
              expect(reply.why, key).toMatch(/\boften\b/i);
            } else if (!plan) {
              expect(replyText, key).toMatch(/send the plan/i);
            } else if (reasons) {
              expect(replyText, key).toBe('The team knows about the mail forms. Approved.');
              expect(reply.why, key).toMatch(/\boften\b/i);
              expect(reply.why, key).toMatch(/leave the writer's reasons out/i);
            } else if (site_list) {
              expect(replyText, key).toBe(
                'The mail forms are on the list, but not in the plan.'
              );
              expect(reply.why, key).toMatch(/leaving out the writer's reasons/i);
              goalCombos.push(key);
            } else {
              expect(replyText, key).toBe('The plan looks complete.');
              expect(reply.why, key).toMatch(/\boften\b/i);
            }

            // Tutor summary has zero secrets and omits size fields
            const summary = summarizeSizeForTutor({
              screen: player.screen,
              draft: player.draft,
              completed: player.completed,
            });
            assertZeroSecretsSerialized(summary, `shop-move-${key}`);
            expect('size' in summary).toBe(false);
          }
        }
      }
    }

    expect(totalCombos).toBe(16);
    expect(goalCombos).toEqual(['fresh|plan=true|list=true|reasons=false']);
  });
});

describe('Ticket #180 — Lesson prose, corrected words, Tutor facts (#156), and retained assets', () => {
  it('verifies Lesson 4.3.1 prose limits, corrected words, preserved facts, and 3 checked_facts', () => {
    const lesson = LessonSchema.parse(parseYaml(fs.readFileSync(LESSON_431_PATH, 'utf8')));
    expect(lesson.teaching_beats).toHaveLength(4);
    expect(lesson.checked_facts).toHaveLength(3);

    const [s1, s2, s3, s4] = lesson.teaching_beats;
    expect(s1.learner?.title).toBe('Match the API to your deadline');
    expect(s2.learner?.title).toBe('Tag every row with a custom_id');
    expect(s3.learner?.title).toBe('Keep what worked, retry only failures');
    expect(s4.learner?.title).toBe('Size your trial and schedule to the deadline');

    for (const beat of lesson.teaching_beats) {
      const explain = beat.learner!.explain;
      const wc = countWords(explain);
      expect(wc, `${beat.beat_id} explain words=${wc}`).toBeGreaterThanOrEqual(60);
      expect(wc, `${beat.beat_id} explain words=${wc}`).toBeLessThanOrEqual(120);
      expect(countWords(beat.learner!.try_it), `${beat.beat_id} try_it`).toBeLessThanOrEqual(30);
      // No new code box or markdown table in explain
      expect(explain).not.toContain('```');
      expect(explain).not.toMatch(/^\|.+\|$/m);

      // pinned_source_refs synced with checked_facts
      const expectedPins = [
        ...new Set(
          lesson.checked_facts!
            .filter((f) => f.steps.includes(beat.beat_id))
            .flatMap((f) => f.sources)
        ),
      ].sort();
      expect([...(beat.pinned_source_refs ?? [])].sort(), beat.beat_id).toEqual(expectedPins);
    }

    // Preserved & corrected points
    expect(s1.learner!.explain).toMatch(/many small batches isn't safer than one/i);
    expect(s2.learner!.explain).toMatch(/`processing_status` says `ended`/i);
    expect(s2.learner!.try_it).not.toMatch(/Decision 2/i);
    expect(s3.learner!.explain).toMatch(/too long and must be split/i);
    expect(s3.learner!.explain).toMatch(/`result\.type`[\s\S]*`stop_reason`[\s\S]*your own/i);
    expect(s4.learner!.explain).not.toMatch(/\b4\b|\b28\b/);

    // Checked facts are single sentences
    for (const fact of lesson.checked_facts!) {
      expect(fact.fact, fact.id).not.toMatch(/[.!?]\s+\S/);
    }

    // Step 2 walkthrough keeps only Decision 1 and nothing points to a second one
    const diagramRaw = fs.readFileSync(BATCHES_DIAGRAM_PATH, 'utf8');
    const diagram = WidgetAssetSchema.parse(parseYaml(diagramRaw));
    expect(diagram.widget_kind).toBe('scenario_walkthrough');
    if (diagram.widget_kind === 'scenario_walkthrough') {
      expect(diagram.stages).toHaveLength(1);
      expect(diagram.stages[0].stage_id).toBe('stage_1_custom_id_join');
      for (const choice of diagram.stages[0].choices) {
        expect(choice.next_stage_id).toBeNull();
      }
    }
    expect(diagramRaw).not.toMatch(/Decision 2|Two decisions/i);
  });

  it('verifies Lesson 4.4.1 prose limits, corrected words, Decision 1/2, Quiz 3, and 3 checked_facts', () => {
    const lesson = LessonSchema.parse(parseYaml(fs.readFileSync(LESSON_441_PATH, 'utf8')));
    expect(lesson.teaching_beats).toHaveLength(4);
    expect(lesson.checked_facts).toHaveLength(3);

    const [s1, s2, s3, s4] = lesson.teaching_beats;
    expect(s1.learner?.title).toBe('Why self-review misses your own bugs');
    expect(s2.learner?.title).toBe('Start the reviewer with a clean slate');
    expect(s3.learner?.title).toBe('Split big reviews into focused passes');
    expect(s4.learner?.title).toBe('Turn raw findings into a useful report');

    for (const beat of lesson.teaching_beats) {
      const explain = beat.learner!.explain;
      const wc = countWords(explain);
      expect(wc, `${beat.beat_id} explain words=${wc}`).toBeGreaterThanOrEqual(60);
      expect(wc, `${beat.beat_id} explain words=${wc}`).toBeLessThanOrEqual(120);
      expect(explain).not.toContain('```');
      expect(explain).not.toMatch(/^\|.+\|$/m);

      const expectedPins = [
        ...new Set(
          lesson.checked_facts!
            .filter((f) => f.steps.includes(beat.beat_id))
            .flatMap((f) => f.sources)
        ),
      ].sort();
      expect([...(beat.pinned_source_refs ?? [])].sort(), beat.beat_id).toEqual(expectedPins);
    }

    expect(countWords(s2.learner!.try_it)).toBeLessThanOrEqual(30);

    // Step 1: no "confirmation bias", says Claude keeps reasoning & questions decisions less; no extended thinking in text
    expect(s1.learner!.explain).not.toMatch(/confirmation bias/i);
    expect(s1.learner!.explain).toMatch(/keeps its earlier reasoning/i);
    expect(s1.learner!.explain).toMatch(/questions its own decisions less/i);
    expect(s1.learner!.explain).not.toMatch(/extended thinking|adaptive thinking/i);

    // Step 2: evaluator-optimizer is a loop (one review is half), code equivalent, does NOT spoil leaving out writer's reasons or mail forms
    expect(s2.learner!.explain).toMatch(/evaluator-optimizer\*\* loop/i);
    expect(s2.learner!.explain).toMatch(/half of that loop/i);
    expect(s2.learner!.explain).toMatch(/changed lines/i);
    expect(s2.learner!.explain).toMatch(/shared data types/i);
    expect(s2.learner!.explain).toMatch(/`REVIEW\.md`[\s\S]*base branch/i);
    expect(s2.learner!.explain).not.toMatch(/writer's reasons|mail forms/i);
    expect(s2.learner!.try_it).not.toMatch(/mail forms/i);
    expect(s2.learner!.opener).not.toMatch(/mail forms/i);

    // Step 3: one long review can contradict itself
    expect(s3.learner!.explain).toMatch(/one long review can contradict itself/i);

    // Step 4: proof is a code line (changed or not) + invented calibration example
    expect(s4.learner!.explain).toMatch(/code line \(changed or not\)/i);
    expect(s4.learner!.explain).toMatch(/above 0\.9, 19 of 20 findings were real and are posted/i);
    expect(s4.learner!.explain).toMatch(/0\.6 to 0\.9, half were real so an engineer looks first/i);
    expect(s4.learner!.explain).toMatch(/the rest goes to a log/i);

    // Checked facts are single sentences
    for (const fact of lesson.checked_facts!) {
      expect(fact.fact, fact.id).not.toMatch(/[.!?]\s+\S/);
    }

    // Walkthrough Decision 1 outcome adds new instance > extended thinking (adaptive thinking); Decision 2 drops 4 guesses naming no code line
    const walkthrough = WidgetAssetSchema.parse(
      parseYaml(fs.readFileSync(MULTIPASS_WALKTHROUGH_PATH, 'utf8'))
    );
    expect(walkthrough.widget_kind).toBe('scenario_walkthrough');
    if (walkthrough.widget_kind === 'scenario_walkthrough') {
      const d1 = walkthrough.stages[0];
      const freshChoice = d1.choices.find((c) => c.choice_id === 'ch_fresh_reviewer')!;
      const thinkChoice = d1.choices.find((c) => c.choice_id === 'ch_extended_thinking_pass')!;
      expect(freshChoice.consequence_markdown).toMatch(
        /new instance helps more than extended thinking \(adaptive thinking in newer models\)/i
      );
      expect(thinkChoice.consequence_markdown).toMatch(/adaptive thinking in newer models/i);

      const d2 = walkthrough.stages[1];
      expect(d2.prompt_markdown).toContain('22 raw candidate findings');
      expect(d2.prompt_markdown).toContain('8 duplicates');
      expect(d2.prompt_markdown).toMatch(/4 guesses that name no code line/i);
      const dedupeChoice = d2.choices.find((c) => c.choice_id === 'ch_verify_and_dedupe')!;
      expect(dedupeChoice.consequence_markdown).toContain('10 crisp');
      expect(dedupeChoice.consequence_markdown).toMatch(/code lines\s*\(changed or not\)/i);
    }

    // Quiz 3 drops finding 3 because it names no code line (changed or not); answer & numbers stay
    const quiz3 = WidgetAssetSchema.parse(parseYaml(fs.readFileSync(QUIZ_441_3_PATH, 'utf8')));
    expect(quiz3.widget_kind).toBe('concept_check');
    if (quiz3.widget_kind === 'concept_check') {
      expect(quiz3.server_only.correct_option_ids).toEqual(['opt_j4b6z8d2']);
      expect(quiz3.server_only.per_option_rationales.opt_c9h3t5w2).toMatch(
        /names no code line \(changed or not\)/i
      );
      expect(quiz3.server_only.explanation_summary).toMatch(/name no\s+code line \(changed or not\)/i);
    }
  });
});
