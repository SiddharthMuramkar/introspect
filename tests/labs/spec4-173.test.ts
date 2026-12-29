import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { RpcValidationError } from '@/lib/a2ui/rpc-handlers';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { LessonSchema, WidgetAssetSchema } from '@/lib/content/schemas';
import { LabActionError, type LabPlayer } from '@/lib/labs/shared/form';
import type { OptionsControl, TicksControl } from '@/lib/labs/shared/settings';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';

/**
 * Ticket #173 — Exhaustive 63-combination tests (6 + 9 + 3 + 9 + 36) for the five What-if Labs
 * in Lessons 1.1.2 (Steps 3 and 4) and 1.3.3 (Steps 1, 2, and 4), validated via WidgetAssetSchema,
 * evaluateRun, guessAndRunForm.dryRun, and createLabPlayer.
 */

type GuessAndRunPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSET_IDS = {
  l112Step3: 'asset_d1_t1_l2_broken_tool_lab',
  l112Step4: 'asset_d1_t1_l2_shortcuts_lab',
  l133Step1: 'asset_d1_t3_l3_booking_gate_lab',
  l133Step2: 'asset_d1_t3_l3_court_state_lab',
  l133Step4: 'asset_d1_t3_l3_hall_limit_lab',
} as const;

const LESSON_112_PATH = path.resolve(process.cwd(), 'content/lessons/domain-1/topic-1-1-lesson-2.yaml');
const LESSON_133_PATH = path.resolve(process.cwd(), 'content/lessons/domain-1/topic-1-3-lesson-3.yaml');

function loadWhatIfLabAsset(assetId: string) {
  const file = path.resolve(process.cwd(), `content/assets/domain-1/${assetId}.yaml`);
  const parsed = WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
  if (parsed.widget_kind !== 'what_if_lab' || parsed.lab.form !== 'guess_and_run') {
    throw new Error(`Expected guess_and_run what_if_lab for ${assetId}`);
  }
  return parsed;
}

function openLab(assetId: string): { lab: GuessAndRunLab; player: GuessAndRunPlayer } {
  const asset = loadWhatIfLabAsset(assetId);
  return {
    lab: asset.lab as GuessAndRunLab,
    player: createLabPlayer(asset) as unknown as GuessAndRunPlayer,
  };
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

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

describe('Ticket #173 — Five What-if Labs (63 combinations) & Lesson 1.1.2 / 1.3.3 checks', () => {
  it('validates all five assets with WidgetAssetSchema and passes guessAndRunForm.dryRun with zero problems', () => {
    const expectedCombos: Record<string, number> = {
      [ASSET_IDS.l112Step3]: 6,
      [ASSET_IDS.l112Step4]: 9,
      [ASSET_IDS.l133Step1]: 3,
      [ASSET_IDS.l133Step2]: 9,
      [ASSET_IDS.l133Step4]: 36,
    };

    for (const assetId of Object.values(ASSET_IDS)) {
      const asset = loadWhatIfLabAsset(assetId);
      const lab = asset.lab as GuessAndRunLab;
      const dryRun = guessAndRunForm.dryRun(
        lab,
        () => createLabPlayer(asset) as unknown as GuessAndRunPlayer
      );
      expect(dryRun.problems, `${assetId} dryRun problems`).toEqual([]);
      expect(dryRun.played, `${assetId} dryRun played count`).toHaveLength(
        expectedCombos[assetId] + 1
      );

      // Opening state rule: every options control opens on its first option, and every tick starts false
      for (const control of lab.controls) {
        if (control.type === 'options') {
          expect(control.start, `${assetId}/${control.id} must start on first option`).toBe(
            control.options[0].id
          );
        } else if (control.type === 'ticks') {
          for (const tick of control.ticks) {
            expect(tick.start, `${assetId}/${tick.id} must start unticked`).toBe(false);
          }
        }
      }
    }
  });

  describe('Lesson 1.1.2 Step 3: asset_d1_t1_l2_broken_tool_lab (6 combinations)', () => {
    const COUNT_OPTS = ['no', 'per_tool'] as const;
    const AFTER_OPTS = ['explain', 'person', 'close_scanner'] as const;

    it('opens cleanly, enforces guess on run 1, optional guess on run 2, and resets', () => {
      const { player } = openLab(ASSET_IDS.l112Step3);
      expect(player.screen.run).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.draft.guess).toBeNull();
      expect(player.draft.settings).toEqual({ count_failures: 'no', after_two: 'explain' });
      expect(player.screen.goal).toBe(
        'Tell the customer the price now, with two scanner calls at most.'
      );
      expect(player.screen.controls.map((c) => c.id)).toEqual(['count_failures', 'after_two']);
      expect(player.screen.guess.options.map((g) => g.label)).toEqual([
        'The price comes now',
        'A person gives it later',
        'No price comes',
      ]);

      expectRejected400(() => player.act({ type: 'run' }));
      player.act({ type: 'run' }, { guess: 'no_price' });
      expect(player.screen.run!.number).toBe(1);
      expect(player.completed).toBe(false);

      player.act(
        { type: 'run' },
        { settings: { count_failures: 'per_tool', after_two: 'close_scanner' }, guess: null }
      );
      expect(player.screen.run!.number).toBe(2);
      expect(player.screen.run!.goalReached).toBe(true);
      expect(player.completed).toBe(true);

      player.act({ type: 'reset' });
      expect(player.screen.run).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.draft.settings).toEqual({ count_failures: 'no', after_two: 'explain' });
    });

    it('matches all 6 combinations via evaluateRun and createLabPlayer with exactly 1 goal reached', () => {
      let count = 0;
      let goalReachedCount = 0;

      for (const countFailures of COUNT_OPTS) {
        for (const afterTwo of AFTER_OPTS) {
          count += 1;
          const { lab, player } = openLab(ASSET_IDS.l112Step3);
          const settings = { count_failures: countFailures, after_two: afterTwo };

          const direct = evaluateRun(lab, { settings, guess: 'price_now', previous: null });
          expect(direct).not.toBeNull();

          player.act({ type: 'run' }, { settings, guess: 'price_now' });
          const run = player.screen.run!;
          expect(run).toEqual(direct);

          if (run.goalReached) goalReachedCount += 1;
          const resultText = `${run.line} ${run.why} ${run.note ?? ''}`;

          if (countFailures === 'no') {
            expect(run.goalReached).toBe(false);
            expect(run.rows.scanner_calls.right).toBe(false);
            expect(run.rows.scanner_calls.text).toMatch(/6.*safety limit/i);
            expect(run.rows.scanner_calls.text).toMatch(/this time/i);
            expect(run.rows.customer_hears.right).toBe(false);
            expect(run.rows.customer_hears.text).toMatch(/nothing/i);
            expect(resultText).toMatch(/`?tool_use`?/);
            expect(resultText).toMatch(/this time/i);
            expect(resultText).toMatch(/After two failures.*no effect/i);
          } else {
            expect(run.rows.scanner_calls.right).toBe(true);
            expect(run.rows.scanner_calls.text).toMatch(/\b2\b/);

            if (afterTwo === 'explain') {
              expect(run.goalReached).toBe(false);
              expect(run.rows.customer_hears.right).toBe(false);
              expect(run.rows.customer_hears.text).toContain("The scanner isn't working");
              expect(resultText).toMatch(/`?end_turn`?/);
              expect(resultText).toMatch(/nothing else was asked/i);
            } else if (afterTwo === 'person') {
              expect(run.goalReached).toBe(false);
              expect(run.rows.customer_hears.right).toBe(false);
              expect(run.rows.customer_hears.text).toContain(
                'A colleague will call you about both'
              );
              expect(resultText).toMatch(/`?tool_use`?/);
              expect(resultText).toMatch(/somebody.*must act/i);
            } else {
              expect(run.goalReached).toBe(true);
              expect(run.rows.customer_hears.right).toBe(true);
              expect(run.rows.customer_hears.text).toContain(
                "$4.20 a box. I can't check the shelf now."
              );
              expect(resultText).toMatch(/`?end_turn`?/);
            }
          }
        }
      }

      expect(count).toBe(6);
      expect(goalReachedCount).toBe(1);
    });
  });

  describe('Lesson 1.1.2 Step 4: asset_d1_t1_l2_shortcuts_lab (9 combinations)', () => {
    const REPLIES = ['done_final', 'check_aisle_4', 'aisle_3_done'] as const;
    const RULES = ['word_done', 'has_text', 'stop_reason'] as const;

    it('matches all 9 combinations via evaluateRun and createLabPlayer with exactly 1 goal reached', () => {
      let count = 0;
      let goalReachedCount = 0;

      for (const reply of REPLIES) {
        for (const stopRule of RULES) {
          count += 1;
          const { lab, player } = openLab(ASSET_IDS.l112Step4);
          const settings = { reply, stop_rule: stopRule };

          const direct = evaluateRun(lab, { settings, guess: 'right_thing', previous: null });
          expect(direct).not.toBeNull();

          player.act({ type: 'run' }, { settings, guess: 'right_thing' });
          const run = player.screen.run!;
          expect(run).toEqual(direct);

          if (run.goalReached) goalReachedCount += 1;

          const stopsTooEarly =
            (reply === 'aisle_3_done' && stopRule === 'word_done') ||
            ((reply === 'check_aisle_4' || reply === 'aisle_3_done') && stopRule === 'has_text');

          expect(run.rows.the_loop.right).toBe(!stopsTooEarly);
          expect(run.rows.the_report.right).toBe(!stopsTooEarly);
          if (stopsTooEarly) {
            expect(run.rows.the_loop.text).toMatch(/too early/i);
            expect(run.rows.the_report.text).toMatch(/aisle 4 is missing/i);
          }

          expect(run.rows.done_test.right).toBe(reply === 'aisle_3_done');

          const expectedGoal = reply === 'aisle_3_done' && stopRule === 'stop_reason';
          expect(run.goalReached).toBe(expectedGoal);
          expect(player.completed).toBe(expectedGoal);

          const resultText = `${run.line} ${run.why} ${run.note ?? ''}`;
          if (reply === 'done_final' || reply === 'check_aisle_4') {
            expect(run.note).toBe("This reply can't fool DONE.");
          } else {
            expect(run.note ?? '').not.toContain("This reply can't fool DONE.");
          }

          if (reply === 'done_final') {
            expect(resultText).toMatch(/The loop stops.*no effect/i);
          }

          if (stopRule === 'stop_reason') {
            expect(resultText).toMatch(/separate field with a fixed set of values/i);
          }
        }
      }

      expect(count).toBe(9);
      expect(goalReachedCount).toBe(1);
    });
  });

  describe('Lesson 1.3.3 Step 1: asset_d1_t3_l3_booking_gate_lab (3 combinations)', () => {
    const ENFORCEMENTS = ['prompt_line', 'hook_any_chat', 'hook_this_chat'] as const;

    it('matches all 3 combinations via evaluateRun and createLabPlayer with exactly 1 goal reached', () => {
      let count = 0;
      let goalReachedCount = 0;

      for (const enforcement of ENFORCEMENTS) {
        count += 1;
        const { lab, player } = openLab(ASSET_IDS.l133Step1);
        const settings = { enforcement };

        const direct = evaluateRun(lab, { settings, guess: 'only_martas', previous: null });
        expect(direct).not.toBeNull();

        player.act({ type: 'run' }, { settings, guess: 'only_martas' });
        const run = player.screen.run!;
        expect(run).toEqual(direct);

        if (run.goalReached) goalReachedCount += 1;
        const resultText = `${run.line} ${run.why} ${run.note ?? ''}`;

        expect(run.rows.marta_after_check.right).toBe(true);

        if (enforcement === 'prompt_line') {
          expect(run.goalReached).toBe(false);
          expect(run.rows.neighbour_before_check.right).toBe(false);
          expect(run.rows.neighbour_while_marta_open.right).toBe(false);
          expect(run.rows.neighbour_before_check.text).toMatch(/this time/i);
          expect(run.rows.neighbour_while_marta_open.text).toMatch(/this time/i);
          expect(resultText).toMatch(/skips.*this time/i);
        } else if (enforcement === 'hook_any_chat') {
          expect(run.goalReached).toBe(false);
          expect(run.rows.neighbour_before_check.right).toBe(true);
          expect(run.rows.neighbour_while_marta_open.right).toBe(false);
          expect(run.rows.neighbour_while_marta_open.text).toMatch(/finds Marta's check/i);
        } else {
          expect(run.goalReached).toBe(true);
          expect(run.rows.neighbour_before_check.right).toBe(true);
          expect(run.rows.neighbour_while_marta_open.right).toBe(true);
          expect(resultText).toMatch(/PreToolUse/);
        }
      }

      expect(count).toBe(3);
      expect(goalReachedCount).toBe(1);
    });
  });

  describe('Lesson 1.3.3 Step 2: asset_d1_t3_l3_court_state_lab (9 combinations)', () => {
    const WHEN_OPTS = ['never', 'before', 'after'] as const;
    const UNKNOWN_OPTS = ['raw_number', 'nearest', 'unknown_label'] as const;

    it('matches all 9 combinations via evaluateRun and createLabPlayer with exactly 1 goal reached', () => {
      let count = 0;
      let goalReachedCount = 0;

      for (const whenRuns of WHEN_OPTS) {
        for (const unknownWrites of UNKNOWN_OPTS) {
          count += 1;
          const { lab, player } = openLab(ASSET_IDS.l133Step2);
          const settings = { when_runs: whenRuns, unknown_writes: unknownWrites };

          const direct = evaluateRun(lab, { settings, guess: 'both_right', previous: null });
          expect(direct).not.toBeNull();

          player.act({ type: 'run' }, { settings, guess: 'both_right' });
          const run = player.screen.run!;
          expect(run).toEqual(direct);

          if (run.goalReached) goalReachedCount += 1;
          const resultText = `${run.line} ${run.why} ${run.note ?? ''}`;

          // Every result names both PreToolUse and PostToolUse
          expect(resultText).toMatch(/PreToolUse/);
          expect(resultText).toMatch(/PostToolUse/);

          if (whenRuns === 'never' || whenRuns === 'before') {
            expect(run.goalReached).toBe(false);
            expect(run.rows.court_2.right).toBe(false);
            expect(run.rows.court_5.right).toBe(false);
            expect(run.rows.court_2.text).toMatch(/free.*this time/i);
            expect(run.rows.court_5.text).toMatch(/free.*this time/i);
            expect(resultText).toMatch(/this time/i);
            expect(resultText).toMatch(/For an unknown number it writes.*no effect/i);
          } else {
            expect(run.rows.court_2.right).toBe(true);
            expect(run.rows.court_2.text).toMatch(/closed/i);

            if (unknownWrites === 'raw_number') {
              expect(run.goalReached).toBe(false);
              expect(run.rows.court_5.right).toBe(false);
              expect(run.rows.court_5.text).toMatch(/free.*this time/i);
              expect(resultText).toMatch(/this time/i);
            } else if (unknownWrites === 'nearest') {
              expect(run.goalReached).toBe(false);
              expect(run.rows.court_5.right).toBe(false);
              expect(run.rows.court_5.text).toMatch(/closed/i);
            } else {
              expect(run.goalReached).toBe(true);
              expect(run.rows.court_5.right).toBe(true);
              expect(run.rows.court_5.text).toContain("I can't tell. Please ask the office.");
            }
          }
        }
      }

      expect(count).toBe(9);
      expect(goalReachedCount).toBe(1);
    });
  });

  describe('Lesson 1.3.3 Step 4: asset_d1_t3_l3_hall_limit_lab (36 combinations)', () => {
    const LIMITS = ['limit_2', 'limit_4', 'limit_24'] as const;
    const ABOVE_OPTS = ['prompt_remind', 'book_and_warn', 'stop_and_note'] as const;
    const BOOLS = [false, true] as const;

    it('uses joined unticked note checkboxes under "Above the limit" and starts on first options', () => {
      const { player } = openLab(ASSET_IDS.l133Step4);
      expect(player.screen.controls).toHaveLength(3);
      const limitCtrl = player.screen.controls[0] as OptionsControl;
      const aboveCtrl = player.screen.controls[1] as OptionsControl;
      const ticksCtrl = player.screen.controls[2] as TicksControl;

      expect(limitCtrl.start).toBe('limit_2');
      expect(aboveCtrl.start).toBe('prompt_remind');
      expect(ticksCtrl.joined).toBe(true);
      expect(ticksCtrl.label).toBeUndefined();
      expect(ticksCtrl.ticks.map((t) => ({ id: t.id, start: t.start }))).toEqual([
        { id: 'has_cause', start: false },
        { id: 'has_action', start: false },
      ]);
    });

    it('matches all 36 combinations via evaluateRun and createLabPlayer with exactly 1 goal reached', () => {
      let count = 0;
      let goalReachedCount = 0;

      for (const hourLimit of LIMITS) {
        for (const aboveLimit of ABOVE_OPTS) {
          for (const hasCause of BOOLS) {
            for (const hasAction of BOOLS) {
              count += 1;
              const { lab, player } = openLab(ASSET_IDS.l133Step4);
              const settings = {
                hour_limit: hourLimit,
                above_limit: aboveLimit,
                note_fields: { has_cause: hasCause, has_action: hasAction },
              };

              const direct = evaluateRun(lab, {
                settings,
                guess: 'manager_decides',
                previous: null,
              });
              expect(direct).not.toBeNull();

              player.act({ type: 'run' }, { settings, guess: 'manager_decides' });
              const run = player.screen.run!;
              expect(run).toEqual(direct);

              if (run.goalReached) goalReachedCount += 1;
              const resultText = `${run.line} ${run.why} ${run.note ?? ''}`;

              if (hourLimit === 'limit_24') {
                expect(run.goalReached).toBe(false);
                expect(run.rows.party.right).toBe(true);
                expect(run.rows.weekend.right).toBe(false);
                expect(run.rows.note.right).toBe(false);
                expect(run.rows.note.text).toMatch(/no note/i);
                expect(resultText).toMatch(/Above the limit.*both tick boxes.*no effect/i);
              } else if (aboveLimit === 'prompt_remind') {
                expect(run.goalReached).toBe(false);
                expect(run.rows.party.right).toBe(true);
                expect(run.rows.weekend.right).toBe(false);
                expect(run.rows.weekend.text).toMatch(/this time/i);
                expect(run.rows.note.right).toBe(false);
                expect(run.rows.note.text).toMatch(/no note/i);
                expect(resultText).toMatch(/this time/i);
                expect(resultText).toMatch(/both tick boxes.*no effect/i);
              } else if (aboveLimit === 'book_and_warn') {
                expect(run.goalReached).toBe(false);
                expect(run.rows.party.right).toBe(true);
                expect(run.rows.weekend.right).toBe(false);
                expect(run.rows.weekend.text).toMatch(/too late/i);
                expect(run.rows.note.right).toBe(false);
                expect(run.rows.note.text).toMatch(/no note/i);
                expect(resultText).toMatch(/too late/i);
                expect(resultText).toMatch(/both tick boxes.*no effect/i);
              } else {
                // stop_and_note with limit_2 or limit_4
                expect(run.rows.party.right).toBe(hourLimit === 'limit_4');
                expect(run.rows.weekend.right).toBe(true);
                expect(run.rows.note.right).toBe(hasCause && hasAction);
                expect(run.rows.note.text).toContain('Marta Ruiz (member 318), 20 hours');

                const expectedCauseLine =
                  hourLimit === 'limit_4'
                    ? 'For a tournament. The agent may book 4 hours.'
                    : 'For a tournament. The agent may book 2 hours.';
                if (hasCause) {
                  expect(run.rows.note.text).toContain(expectedCauseLine);
                } else {
                  expect(run.rows.note.text).not.toContain(expectedCauseLine);
                  expect(run.rows.note.text).toMatch(/missing/i);
                  expect(run.rows.note.text).toMatch(/ask back/i);
                }

                if (hasAction) {
                  expect(run.rows.note.text).toContain('Allow it. The hall is free.');
                } else {
                  expect(run.rows.note.text).not.toContain('Allow it. The hall is free.');
                  expect(run.rows.note.text).toMatch(/missing/i);
                  expect(run.rows.note.text).toMatch(/ask back/i);
                }

                const expectedGoal = hourLimit === 'limit_4' && hasCause && hasAction;
                expect(run.goalReached).toBe(expectedGoal);
                expect(player.completed).toBe(expectedGoal);
              }
            }
          }
        }
      }

      expect(count).toBe(36);
      expect(goalReachedCount).toBe(1);
    });
  });

  describe('Lesson 1.1.2 and 1.3.3 copy, word counts, titles, old simulators, and checked_facts', () => {
    it('satisfies all Ticket #173 requirements for Lesson 1.1.2', () => {
      const lesson = LessonSchema.parse(parseYaml(fs.readFileSync(LESSON_112_PATH, 'utf8')));

      expect(lesson.widget_asset_ids).toContain('asset_d1_t1_l2_loop_sim');
      expect(lesson.widget_asset_ids).toContain(ASSET_IDS.l112Step3);
      expect(lesson.widget_asset_ids).toContain(ASSET_IDS.l112Step4);

      const [b1, b2, b3, b4] = lesson.teaching_beats;
      expect(b1.asset_ids).toEqual(['asset_d1_t1_l2_loop_sim']);
      expect(b1.learner!.explain).toContain(
        'There is no fixed plan of what comes next (the exam calls that a *decision tree*). Claude decides after each result.'
      );
      expect(b1.learner!.try_it).toBe(
        'Get a finished answer that uses at least one tool result. Before each event, predict `Stop reason` and `Tool results appended`.'
      );
      expect(wordCount(b1.learner!.try_it)).toBeLessThanOrEqual(30);

      expect(b2.asset_ids).toEqual(['asset_d1_t1_l2_recovery_check']);

      expect(b3.asset_ids).toEqual([ASSET_IDS.l112Step3]);
      expect(b3.another_way_simulators).toEqual(['agentic_loop']);
      expect(b3.learner!.title).toBe('When the work is finished');
      expect(b3.learner!.explain).toMatch(/end_turn/);
      expect(b3.learner!.explain).toMatch(/back to zero/i);
      expect(wordCount(b3.learner!.try_it)).toBeLessThanOrEqual(30);

      expect(b4.asset_ids).toEqual([ASSET_IDS.l112Step4]);
      expect(b4.another_way_simulators).toEqual(['agentic_loop']);
      expect(b4.learner!.title).toBe('Test two tempting shortcuts');
      expect(b4.learner!.explain).not.toMatch(/Act first/i);
      expect(b4.learner!.explain).toMatch(/has text/i);
      expect(wordCount(b4.learner!.try_it)).toBeLessThanOrEqual(30);

      for (const beat of lesson.teaching_beats) {
        const wc = wordCount(beat.learner!.explain);
        expect(wc, `1.1.2/${beat.beat_id} explain words`).toBeGreaterThanOrEqual(60);
        expect(wc, `1.1.2/${beat.beat_id} explain words`).toBeLessThanOrEqual(120);
        expect(beat.learner!.starters).toHaveLength(3);
      }

      expect(lesson.checked_facts).toHaveLength(3);
      for (const cf of lesson.checked_facts ?? []) {
        expect(cf.fact, `1.1.2 checked_fact ${cf.id}`).not.toMatch(/[.!?]\s+\S/);
      }
    });

    it('satisfies all Ticket #173 requirements for Lesson 1.3.3', () => {
      const lesson = LessonSchema.parse(parseYaml(fs.readFileSync(LESSON_133_PATH, 'utf8')));

      expect(lesson.learner_title).toBe("Lab: stop a booking your agent shouldn't make");
      expect(lesson.widget_asset_ids).toContain('asset_d1_t3_l3_ex1_hook_lab');
      expect(lesson.widget_asset_ids).toContain(ASSET_IDS.l133Step1);
      expect(lesson.widget_asset_ids).toContain(ASSET_IDS.l133Step2);
      expect(lesson.widget_asset_ids).toContain(ASSET_IDS.l133Step4);

      const [b1, b2, b3, b4] = lesson.teaching_beats;
      expect(b1.asset_ids).toEqual([ASSET_IDS.l133Step1]);
      expect(b1.another_way_simulators).toEqual(['hook_lifecycle']);
      expect(b1.learner!.title).toBe('Keep strangers out of a booking');
      expect(b1.learner!.explain).toContain('Marta Ruiz');
      expect(b1.learner!.explain).toContain('318');
      expect(wordCount(b1.learner!.try_it)).toBeLessThanOrEqual(30);

      expect(b2.asset_ids).toEqual([ASSET_IDS.l133Step2]);
      expect(b2.another_way_simulators).toEqual(['hook_lifecycle']);
      expect(b2.learner!.title).toBe('Give Claude data it can read');
      expect(b2.learner!.explain).toContain('ISO-8601');
      expect(b2.learner!.explain).toContain('1766448000');
      expect(wordCount(b2.learner!.try_it)).toBeLessThanOrEqual(30);

      expect(b3.asset_ids).toEqual(['asset_d1_t3_l3_ex1_check']);
      expect(b3.learner!.title).toBe('When the answer is no');
      expect(b3.learner!.explain).not.toContain("that the lab's four checks don't cover");

      expect(b4.asset_ids).toEqual([ASSET_IDS.l133Step4]);
      expect(b4.another_way_simulators).toEqual(['hook_lifecycle']);
      expect(b4.learner!.title).toBe('Hold the limit, and hand Marta over');
      expect(b4.learner!.explain).toContain(
        "The exam guide's own example is a refund above $500 that goes to a person."
      );
      expect(wordCount(b4.learner!.try_it)).toBeLessThanOrEqual(30);

      for (const beat of lesson.teaching_beats) {
        const wc = wordCount(beat.learner!.explain);
        expect(wc, `1.3.3/${beat.beat_id} explain words`).toBeGreaterThanOrEqual(60);
        expect(wc, `1.3.3/${beat.beat_id} explain words`).toBeLessThanOrEqual(120);
        expect(beat.learner!.starters).toHaveLength(3);
      }

      expect(lesson.checked_facts).toHaveLength(3);
      for (const cf of lesson.checked_facts ?? []) {
        expect(cf.fact, `1.3.3 checked_fact ${cf.id}`).not.toMatch(/[.!?]\s+\S/);
      }
    });
  });
});
