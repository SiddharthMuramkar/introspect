import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { RpcValidationError } from '@/lib/a2ui/rpc-handlers';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { LessonSchema } from '@/lib/content/schemas';
import { LabActionError, type LabPlayer } from '@/lib/labs/shared/form';
import type { OptionsControl, TicksControl } from '@/lib/labs/shared/settings';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import { readLabAsset } from './lab-samples';

/**
 * Ticket #163 — Hand-derived combination tests for Lesson 2.2.1 Steps 1, 2, and 4
 * (What-if Lab `guess_and_run` form). Every expected outcome is derived from
 * `ticket-163.md` and `explore-official-docs.md`, executed through the real
 * compiler and `runWhatIfLab` RPC handler via `createLabPlayer`.
 */

type GuessAndRunPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const STEP1_ASSET_ID = 'asset_d2_t2_l1_visible_failure_lab';
const STEP2_ASSET_ID = 'asset_d2_t2_l1_error_fields_lab';
const STEP4_ASSET_ID = 'asset_d2_t2_l1_partial_invites_lab';

const LESSON_2_2_1_PATH = path.resolve(
  process.cwd(),
  'content/lessons/domain-2/topic-2-2-lesson-1.yaml'
);

const FORBIDDEN_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ['What-if Lab', /\bWhat-?if\s+Lab\b/i],
  ['Request Lab', /\bRequest\s+Lab\b/i],
  ['token(s)', /\btokens?\b/i],
];

function openGuessAndRun(assetId: string): GuessAndRunPlayer {
  return createLabPlayer(readLabAsset(assetId)) as unknown as GuessAndRunPlayer;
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

function collectScreenStrings(screen: GuessAndRunScreen): string[] {
  const texts: string[] = [screen.goal, screen.guess.label];
  for (const g of screen.guess.options) texts.push(g.label);
  for (const control of screen.controls) {
    if (control.label) texts.push(control.label);
    if (control.type === 'options') {
      for (const opt of control.options) texts.push(opt.label);
    } else if (control.type === 'ticks') {
      for (const tick of control.ticks) texts.push(tick.label);
    } else {
      texts.push(control.error);
    }
  }
  for (const row of screen.rows) {
    texts.push(row.title);
    if (row.detail) texts.push(row.detail);
  }
  if (screen.run) {
    texts.push(screen.run.line, screen.run.why);
    if (screen.run.note) texts.push(screen.run.note);
    if (screen.run.guessed) texts.push(screen.run.guessed);
    for (const rowOutcome of Object.values(screen.run.rows)) {
      texts.push(rowOutcome.text);
    }
  }
  return texts;
}

function assertNoForbiddenCopy(texts: readonly string[], context: string): void {
  for (const text of texts) {
    for (const [label, pattern] of FORBIDDEN_PATTERNS) {
      expect(pattern.test(text), `${context} matched forbidden "${label}" in: ${text}`).toBe(false);
    }
  }
}

describe('Ticket #163 — Lesson 2.2.1 What-if Labs (Steps 1, 2, and 4)', () => {
  describe('Step 1: asset_d2_t2_l1_visible_failure_lab (4 combinations)', () => {
    it('opens with the expected goal, 2x2 control, 3 guesses, 2 rows, and enforces guess-on-run-1, optional run-2, changed tags, and reset', () => {
      const player = openGuessAndRun(STEP1_ASSET_ID);
      const { screen, draft, completed } = player;

      expect(screen.run).toBeNull();
      expect(completed).toBe(false);
      expect(draft.guess).toBeNull();
      expect(draft.settings).toEqual({ tool_return: 'empty_list' });
      expect(screen.goal).toMatch(/The parent hears the truth about the next lesson\.?/i);

      // 1 control with 4 options in two rows of two (!one_row)
      expect(screen.controls).toHaveLength(1);
      const control = screen.controls[0] as OptionsControl;
      expect(control.type).toBe('options');
      expect(control.id).toBe('tool_return');
      expect(control.one_row).toBeFalsy();
      expect(control.options.map((o) => o.id)).toEqual([
        'empty_list',
        'protocol_error',
        'text_no_flag',
        'is_error_true',
      ]);

      // 3 guesses matching ticket labels
      expect(screen.guess.options.map((g) => g.id)).toEqual([
        'guess_lookup_failed',
        'guess_no_lesson',
        'guess_cant_say',
      ]);
      expect(screen.guess.options[0].label).toMatch(/Claude says the lookup failed/i);
      expect(screen.guess.options[1].label).toMatch(/Claude says there is no lesson/i);
      expect(screen.guess.options[2].label).toMatch(/Claude can't say what happened/i);

      // 2 rows: "What Claude reads" and "Example reply to the parent"
      expect(screen.rows.map((r) => r.id)).toEqual(['claude_reads', 'parent_reply']);
      expect(screen.rows[0].title).toMatch(/What Claude reads/i);
      expect(screen.rows[1].title).toMatch(/Example reply to the parent/i);

      assertNoForbiddenCopy(collectScreenStrings(screen), 'Step 1 opening');

      // Run 1 without guess throws 400
      expectRejected400(() => player.act({ type: 'run' }));

      // Run 1 with guess succeeds, clears draft.guess, changed=false
      player.act({ type: 'run' }, { guess: 'guess_lookup_failed' });
      expect(player.draft.guess).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.screen.run).not.toBeNull();
      expect(player.screen.run!.number).toBe(1);
      expect(player.screen.run!.guessed).toMatch(/Claude says the lookup failed/i);
      expect(player.screen.run!.rows.claude_reads.changed).toBe(false);
      expect(player.screen.run!.rows.parent_reply.changed).toBe(false);

      // Run 2 with guess: null succeeds, marks both rows changed, reaches goal
      player.act(
        { type: 'run' },
        { settings: { tool_return: 'is_error_true' }, guess: null }
      );
      expect(player.screen.run!.number).toBe(2);
      expect(player.screen.run!.guessed).toBeNull();
      expect(player.screen.run!.goalReached).toBe(true);
      expect(player.completed).toBe(true);
      expect(player.screen.run!.rows.claude_reads.changed).toBe(true);
      expect(player.screen.run!.rows.parent_reply.changed).toBe(true);

      // Run 3 with same settings -> changed: false
      player.act(
        { type: 'run' },
        { settings: { tool_return: 'is_error_true' }, guess: null }
      );
      expect(player.screen.run!.number).toBe(3);
      expect(player.screen.run!.rows.claude_reads.changed).toBe(false);
      expect(player.screen.run!.rows.parent_reply.changed).toBe(false);

      // Reset restores opening state
      player.act({ type: 'reset' });
      expect(player.screen.run).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.draft.guess).toBeNull();
      expect(player.draft.settings).toEqual({ tool_return: 'empty_list' });
    });

    it('matches hand-derived expectations for all 4 combinations with exactly one reaching the goal', () => {
      const options = [
        'empty_list',
        'protocol_error',
        'text_no_flag',
        'is_error_true',
      ] as const;

      let goalReachedCount = 0;

      for (const option of options) {
        const player = openGuessAndRun(STEP1_ASSET_ID);
        player.act(
          { type: 'run' },
          { settings: { tool_return: option }, guess: 'guess_lookup_failed' }
        );
        const run = player.screen.run!;
        expect(run, `Step 1 (${option}) should have a run`).not.toBeNull();

        assertNoForbiddenCopy(collectScreenStrings(player.screen), `Step 1 (${option})`);

        const claudeRow = run.rows.claude_reads;
        const parentRow = run.rows.parent_reply;
        const authoredResultTexts = [
          claudeRow.text,
          parentRow.text,
          run.line,
          run.why,
          run.note ?? '',
        ];
        const allAuthoredText = authoredResultTexts.join(' ');

        if (run.goalReached) goalReachedCount += 1;

        if (option === 'empty_list') {
          expect(run.goalReached).toBe(false);
          expect(player.completed).toBe(false);
          expect(claudeRow.right).toBe(false);
          expect(parentRow.right).toBe(false);
          expect(claudeRow.text).toContain('{ "content": [] }');
          expect(claudeRow.text).toMatch(/empty\s+`content`\s+reply\s+list/i);
          expect(claudeRow.text).toMatch(/isError/i);
          expect(claudeRow.text).toMatch(/omitted|false/i);
          expect(parentRow.text).toContain('No lesson is booked.');
          expect(allAuthoredText).toMatch(
            /(?:empty|normal|looks? fine|wrong reply|no error|timed? out|booked)/i
          );
        } else if (option === 'protocol_error') {
          expect(run.goalReached).toBe(false);
          expect(player.completed).toBe(false);
          expect(claudeRow.right).toBe(false);
          expect(parentRow.right).toBe(false);
          expect(claudeRow.text).toMatch(/top-level\s+`error`\s+object\s+or\s+a\s+tool\s+`result`/i);
          expect(claudeRow.text).toMatch(/JSON-RPC\s+`error`\s+object/i);
          expect(claudeRow.text).toMatch(/outside\s+(?:the\s+tool\s+)?`result`/i);
          // Ticket #163: second result uses "can"/"can't", never "will"
          for (const text of authoredResultTexts) {
            expect(text, `Step 1 protocol_error must not use "will": ${text}`).not.toMatch(
              /\bwill\b/i
            );
          }
          expect(allAuthoredText).toMatch(/\bcan(?:'t|not)?\b/i);
          // Official docs §11: never invent a numeric JSON-RPC error code (e.g. -32603/-32602) for timeout
          expect(allAuthoredText).not.toMatch(/-32\d{3}/);
          expect(allAuthoredText).toMatch(
            /(?:protocol|keeps?|hides?|without a reason|no reason|can't say)/i
          );
        } else if (option === 'text_no_flag') {
          expect(run.goalReached).toBe(false);
          expect(player.completed).toBe(false);
          expect(claudeRow.right).toBe(false);
          expect(parentRow.right).toBe(false);
          expect(claudeRow.text).toMatch(/`content`\s+text\s+block/i);
          expect(claudeRow.text).toContain(
            '{ "content": [{ "type": "text", "text": "No data received" }] }'
          );
          expect(claudeRow.text).toMatch(/without\s+`isError:\s*true`/i);
          expect(claudeRow.text).toMatch(/treats?\s+as\s+(?:a\s+)?success/i);
          expect(allAuthoredText).toContain('No data received');
          // Ticket #163: third result uses "can"/"can't", never "will"
          for (const text of authoredResultTexts) {
            expect(text, `Step 1 text_no_flag must not use "will": ${text}`).not.toMatch(
              /\bwill\b/i
            );
          }
          expect(allAuthoredText).toMatch(/\bcan(?:'t|not)?\b/i);
          expect(allAuthoredText).toMatch(/(?:normal|no lesson|error flag|isError|is_error)/i);
        } else {
          // is_error_true — unique winning combination
          expect(run.goalReached).toBe(true);
          expect(player.completed).toBe(true);
          expect(claudeRow.right).toBe(true);
          expect(parentRow.right).toBe(true);
          expect(claudeRow.text).toContain('{ "isError": true, "content": [...] }');
          expect(claudeRow.text).toMatch(/`content`\s+reply\s+text/i);
          expect(claudeRow.text).toMatch(/`is_error:\s*true`/);
          expect(claudeRow.text).toMatch(/`tool_result`\s+block/i);
          expect(`${claudeRow.text} ${run.why}`).toMatch(/\bis(?:Error|_error)\s*:\s*true\b/i);
          expect(parentRow.text).toMatch(/(?:couldn't|could not|unable|failed|can't)/i);
          expect(parentRow.text).toMatch(/(?:try again|retry|check again)/i);
          // Carryover point: planned outage names its end time
          const detailText = `${run.note ?? ''} ${run.why}`;
          expect(run.note, 'Step 1 winning combination should carry the planned-outage note').toBeTruthy();
          expect(detailText).toMatch(/outage/i);
          expect(detailText).toMatch(/(?:end time|when .* ends?|until|back)/i);
        }
      }

      expect(goalReachedCount).toBe(1);
    });
  });

  describe('Step 2: asset_d2_t2_l1_error_fields_lab (all 64 combinations)', () => {
    const LOCK_CATEGORIES = [
      'lock_transient',
      'lock_validation',
      'lock_business',
      'lock_permission',
    ] as const;
    const ACCESS_CATEGORIES = [
      'access_transient',
      'access_validation',
      'access_business',
      'access_permission',
    ] as const;
    const RETRY_VALUES = [false, true] as const;

    it('opens with two one-row category controls, two unlabeled joined ticks, business twice + no ticks, and supports partial changed transitions', () => {
      const player = openGuessAndRun(STEP2_ASSET_ID);
      const { screen, draft, completed } = player;

      expect(screen.run).toBeNull();
      expect(completed).toBe(false);
      expect(draft.guess).toBeNull();
      expect(draft.settings).toEqual({
        lock_category: 'lock_business',
        lock_retry_group: { lock_retry: false },
        access_category: 'access_business',
        access_retry_group: { access_retry: false },
      });
      expect(screen.goal).toMatch(/Claude does the right thing after both failures\.?/i);

      expect(screen.controls).toHaveLength(4);
      const lockCatCtrl = screen.controls[0] as OptionsControl;
      const lockTickCtrl = screen.controls[1] as TicksControl;
      const accessCatCtrl = screen.controls[2] as OptionsControl;
      const accessTickCtrl = screen.controls[3] as TicksControl;

      expect(lockCatCtrl.type).toBe('options');
      expect(lockCatCtrl.id).toBe('lock_category');
      expect(lockCatCtrl.one_row).toBe(true);
      expect(lockCatCtrl.options.map((o) => o.id)).toEqual([...LOCK_CATEGORIES]);
      expect(lockCatCtrl.options.map((o) => o.label.replace(/`/g, '').trim().toLowerCase())).toEqual([
        'transient',
        'validation',
        'business',
        'permission',
      ]);

      expect(lockTickCtrl.type).toBe('ticks');
      expect(lockTickCtrl.id).toBe('lock_retry_group');
      expect(lockTickCtrl.joined).toBe(true);
      expect(lockTickCtrl.label).toBeUndefined();
      expect(lockTickCtrl.ticks).toHaveLength(1);
      expect(lockTickCtrl.ticks[0].id).toBe('lock_retry');
      expect(lockTickCtrl.ticks[0].start).toBe(false);
      expect(lockTickCtrl.ticks[0].label).toMatch(/Trying again can help/i);

      expect(accessCatCtrl.type).toBe('options');
      expect(accessCatCtrl.id).toBe('access_category');
      expect(accessCatCtrl.one_row).toBe(true);
      expect(accessCatCtrl.options.map((o) => o.id)).toEqual([...ACCESS_CATEGORIES]);
      expect(accessCatCtrl.options.map((o) => o.label.replace(/`/g, '').trim().toLowerCase())).toEqual([
        'transient',
        'validation',
        'business',
        'permission',
      ]);

      expect(accessTickCtrl.type).toBe('ticks');
      expect(accessTickCtrl.id).toBe('access_retry_group');
      expect(accessTickCtrl.joined).toBe(true);
      expect(accessTickCtrl.label).toBeUndefined();
      expect(accessTickCtrl.ticks).toHaveLength(1);
      expect(accessTickCtrl.ticks[0].id).toBe('access_retry');
      expect(accessTickCtrl.ticks[0].start).toBe(false);
      expect(accessTickCtrl.ticks[0].label).toMatch(/Trying again can help/i);

      expect(screen.guess.options.map((g) => g.id)).toEqual([
        'guess_both',
        'guess_one',
        'guess_none',
      ]);
      expect(screen.guess.options[0].label).toMatch(/Right after both/i);
      expect(screen.guess.options[1].label).toMatch(/Right after one/i);
      expect(screen.guess.options[2].label).toMatch(/Wrong after both/i);

      expect(screen.rows.map((r) => r.id)).toEqual(['lock_case', 'access_case']);
      expect(screen.rows[0].title).toMatch(/colleague is saving the same list/i);
      expect(screen.rows[1].title).toMatch(/teacher's account has no right to lend out the grand piano/i);

      assertNoForbiddenCopy(collectScreenStrings(screen), 'Step 2 opening');

      // Run 1 without guess rejected
      expectRejected400(() => player.act({ type: 'run' }));

      // Run 1 with opening settings + guess
      player.act({ type: 'run' }, { guess: 'guess_none' });
      expect(player.draft.guess).toBeNull();
      expect(player.screen.run!.rows.lock_case.changed).toBe(false);
      expect(player.screen.run!.rows.access_case.changed).toBe(false);

      // Run 2 changing ONLY Cause 1 -> lock_case.changed === true, access_case.changed === false
      player.act(
        { type: 'run' },
        {
          settings: {
            lock_category: 'lock_transient',
            lock_retry_group: { lock_retry: true },
            access_category: 'access_business',
            access_retry_group: { access_retry: false },
          },
          guess: null,
        }
      );
      expect(player.screen.run!.rows.lock_case.right).toBe(true);
      expect(player.screen.run!.rows.lock_case.changed).toBe(true);
      expect(player.screen.run!.rows.access_case.right).toBe(false);
      expect(player.screen.run!.rows.access_case.changed).toBe(false);

      // Reset restores opening state
      player.act({ type: 'reset' });
      expect(player.screen.run).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.draft.settings).toEqual({
        lock_category: 'lock_business',
        lock_retry_group: { lock_retry: false },
        access_category: 'access_business',
        access_retry_group: { access_retry: false },
      });
    });

    it('runs all 64 combinations and verifies strict row independence, 1/14/49 distribution, all 16 row consequences, and expired-password carryover', () => {
      const lockOutcomeByPair = new Map<string, { right: boolean; text: string }>();
      const accessOutcomeByPair = new Map<string, { right: boolean; text: string }>();

      let goalReachedCount = 0;
      let oneRightCount = 0;
      let bothWrongCount = 0;
      let winningDetailText = '';
      let totalPlayed = 0;

      for (const lockCat of LOCK_CATEGORIES) {
        for (const lockRetry of RETRY_VALUES) {
          for (const accessCat of ACCESS_CATEGORIES) {
            for (const accessRetry of RETRY_VALUES) {
              totalPlayed += 1;
              const player = openGuessAndRun(STEP2_ASSET_ID);
              player.act(
                { type: 'run' },
                {
                  settings: {
                    lock_category: lockCat,
                    lock_retry_group: { lock_retry: lockRetry },
                    access_category: accessCat,
                    access_retry_group: { access_retry: accessRetry },
                  },
                  guess: 'guess_both',
                }
              );

              const run = player.screen.run!;
              expect(run).not.toBeNull();
              assertNoForbiddenCopy(
                collectScreenStrings(player.screen),
                `Step 2 (${lockCat}, ${lockRetry}, ${accessCat}, ${accessRetry})`
              );

              const expectedLockRight = lockCat === 'lock_transient' && lockRetry === true;
              const expectedAccessRight = accessCat === 'access_permission' && accessRetry === false;
              const expectedGoal = expectedLockRight && expectedAccessRight;

              const lockRow = run.rows.lock_case;
              const accessRow = run.rows.access_case;

              expect(lockRow.right).toBe(expectedLockRight);
              expect(accessRow.right).toBe(expectedAccessRight);
              expect(run.goalReached).toBe(expectedGoal);
              expect(player.completed).toBe(expectedGoal);

              // Strict row independence: lock_case depends ONLY on (lockCat, lockRetry)
              const lockKey = `${lockCat}:${lockRetry}`;
              const prevLock = lockOutcomeByPair.get(lockKey);
              if (prevLock) {
                expect(lockRow.text).toBe(prevLock.text);
                expect(lockRow.right).toBe(prevLock.right);
              } else {
                lockOutcomeByPair.set(lockKey, { right: lockRow.right, text: lockRow.text });
              }

              // Strict row independence: access_case depends ONLY on (accessCat, accessRetry)
              const accessKey = `${accessCat}:${accessRetry}`;
              const prevAccess = accessOutcomeByPair.get(accessKey);
              if (prevAccess) {
                expect(accessRow.text).toBe(prevAccess.text);
                expect(accessRow.right).toBe(prevAccess.right);
              } else {
                accessOutcomeByPair.set(accessKey, {
                  right: accessRow.right,
                  text: accessRow.text,
                });
              }

              if (expectedLockRight && expectedAccessRight) {
                goalReachedCount += 1;
                expect(run.line).toMatch(/right after both/i);
                winningDetailText = `${run.why} ${run.note ?? ''}`;
              } else if (expectedLockRight || expectedAccessRight) {
                oneRightCount += 1;
                expect(run.line).toMatch(/right after one/i);
              } else {
                bothWrongCount += 1;
                expect(run.line).toMatch(/wrong after both/i);
              }
            }
          }
        }
      }

      expect(totalPlayed).toBe(64);
      expect(goalReachedCount).toBe(1);
      expect(oneRightCount).toBe(14);
      expect(bothWrongCount).toBe(49);
      expect(lockOutcomeByPair.size).toBe(8);
      expect(accessOutcomeByPair.size).toBe(8);

      // Verify all 8 Row 1 outcomes mention their category's fixed help line & hand-derived consequence
      const helpLineByBaseCategory: Record<string, RegExp> = {
        transient: /wait(?:s|ing)? five seconds/i,
        validation: /instrument number/i,
        business: /school rule/i,
        permission: /head of the school/i,
      };

      for (const lockCat of LOCK_CATEGORIES) {
        const baseCat = lockCat.replace(/^lock_/, '');
        for (const lockRetry of RETRY_VALUES) {
          const outcome = lockOutcomeByPair.get(`${lockCat}:${lockRetry}`)!;
          expect(
            outcome.text,
            `Row 1 (${lockCat}, ${lockRetry}) missing help line for ${baseCat}: ${outcome.text}`
          ).toMatch(helpLineByBaseCategory[baseCat]);

          if (lockCat === 'lock_transient' && lockRetry) {
            expect(outcome.right).toBe(true);
            expect(outcome.text).toMatch(/(?:tr(?:y|ies) again|retr(?:y|ies)|succeeds?|works?|saves?|finishes?)/i);
          } else if (lockRetry) {
            expect(outcome.right).toBe(false);
            expect(outcome.text).toMatch(/(?:five times|5 times|up to five|tries again|retries)/i);
          } else {
            expect(outcome.right).toBe(false);
            expect(outcome.text).not.toMatch(/five times|5 times/i);
          }
        }
      }

      // Verify all 8 Row 2 outcomes mention their category's fixed help line & hand-derived consequence
      for (const accessCat of ACCESS_CATEGORIES) {
        const baseCat = accessCat.replace(/^access_/, '');
        for (const accessRetry of RETRY_VALUES) {
          const outcome = accessOutcomeByPair.get(`${accessCat}:${accessRetry}`)!;
          expect(
            outcome.text,
            `Row 2 (${accessCat}, ${accessRetry}) missing help line for ${baseCat}: ${outcome.text}`
          ).toMatch(helpLineByBaseCategory[baseCat]);

          if (accessCat === 'access_permission' && !accessRetry) {
            expect(outcome.right).toBe(true);
            expect(outcome.text).not.toMatch(/five times|5 times/i);
            expect(outcome.text).toMatch(
              /(?:head of the school|right person|sends?|directs?|tells?|gives? access|without (?:repeating|retrying|trying))/i
            );
          } else if (accessRetry) {
            expect(outcome.right).toBe(false);
            expect(outcome.text).toMatch(/(?:five times|5 times|up to five|tries again|retries)/i);
          } else {
            expect(outcome.right).toBe(false);
            expect(outcome.text).not.toMatch(/five times|5 times/i);
          }
        }
      }

      // Carryover point: expired password needs a person, not another try
      expect(winningDetailText).toMatch(/password/i);
      expect(winningDetailText).toMatch(
        /(?:person|human|sign in|re-?enter|not another try|doesn't retry|not retrying|no retry)/i
      );
    });
  });

  describe('Step 4: asset_d2_t2_l1_partial_invites_lab (all 9 combinations)', () => {
    const FIRST_FOUR = ['fam_1', 'fam_2', 'fam_3', 'fam_4'] as const;
    const LAST_THREE = ['fam_5', 'fam_6', 'fam_7'] as const;
    const ALL_SEVEN = [...FIRST_FOUR, ...LAST_THREE] as const;

    it('opens with Done + Nothing, 7 compact rows (all detail === null), and tracks multi-run changed transitions cleanly', () => {
      const player = openGuessAndRun(STEP4_ASSET_ID);
      const { screen, draft, completed } = player;

      expect(screen.run).toBeNull();
      expect(completed).toBe(false);
      expect(draft.guess).toBeNull();
      expect(draft.settings).toEqual({ reply_says: 'done', repeat_scope: 'nothing' });
      expect(screen.goal).toMatch(/All seven families get one invitation\.?/i);

      expect(screen.controls).toHaveLength(2);
      const replyCtrl = screen.controls[0] as OptionsControl;
      const repeatCtrl = screen.controls[1] as OptionsControl;
      expect(replyCtrl.id).toBe('reply_says');
      expect(replyCtrl.options.map((o) => o.id)).toEqual(['done', 'error_only', 'itemized']);
      expect(repeatCtrl.id).toBe('repeat_scope');
      expect(repeatCtrl.options.map((o) => o.id)).toEqual([
        'nothing',
        'whole_call',
        'failed_only',
      ]);

      expect(screen.guess.options.map((g) => g.id)).toEqual([
        'guess_all_one',
        'guess_four_two',
        'guess_three_none',
      ]);
      expect(screen.guess.options[0].label).toMatch(/All seven get one/i);
      expect(screen.guess.options[1].label).toMatch(/Four get two/i);
      expect(screen.guess.options[2].label).toMatch(/Three get none/i);

      // 7 rows, ALL with detail === null (required for compact 1-line ResultRows rendering)
      expect(screen.rows.map((r) => r.id)).toEqual([...ALL_SEVEN]);
      for (const row of screen.rows) {
        expect(row.detail, `Row ${row.id} must have detail === null for compact rendering`).toBeNull();
      }

      assertNoForbiddenCopy(collectScreenStrings(screen), 'Step 4 opening');

      // Run 1 without guess throws 400
      expectRejected400(() => player.act({ type: 'run' }));

      // Run 1: (done, nothing) -> all 7 changed === false
      player.act({ type: 'run' }, { guess: 'guess_all_one' });
      expect(player.draft.guess).toBeNull();
      for (const id of ALL_SEVEN) {
        expect(player.screen.run!.rows[id].changed).toBe(false);
      }

      // Run 2: (error_only, whole_call) -> all 7 changed === true (1->2 and 0->1)
      player.act(
        { type: 'run' },
        { settings: { reply_says: 'error_only', repeat_scope: 'whole_call' }, guess: null }
      );
      for (const id of ALL_SEVEN) {
        expect(player.screen.run!.rows[id].changed).toBe(true);
      }

      // Run 3: (itemized, failed_only) -> ONLY rows 1-4 changed === true, rows 5-7 changed === false
      player.act(
        { type: 'run' },
        { settings: { reply_says: 'itemized', repeat_scope: 'failed_only' }, guess: null }
      );
      expect(player.screen.run!.goalReached).toBe(true);
      expect(player.completed).toBe(true);
      for (const id of FIRST_FOUR) {
        expect(player.screen.run!.rows[id].changed).toBe(true);
        expect(player.screen.run!.rows[id].right).toBe(true);
      }
      for (const id of LAST_THREE) {
        expect(player.screen.run!.rows[id].changed).toBe(false);
        expect(player.screen.run!.rows[id].right).toBe(true);
      }

      // Reset restores opening state
      player.act({ type: 'reset' });
      expect(player.screen.run).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.draft.settings).toEqual({ reply_says: 'done', repeat_scope: 'nothing' });
    });

    it('matches the hand-derived 9-combination matrix with exactly one reaching the goal', () => {
      const cases: ReadonlyArray<{
        reply_says: 'done' | 'error_only' | 'itemized';
        repeat_scope: 'nothing' | 'whole_call' | 'failed_only';
        goalReached: boolean;
        firstFourRight: boolean;
        lastThreeRight: boolean;
        lineRe: RegExp;
        firstFourTextRe: RegExp;
        lastThreeTextRe: RegExp;
        mustExplainCantRepeatUnnamed?: boolean;
      }> = [
        // 6 "Three get none" combinations
        {
          reply_says: 'done',
          repeat_scope: 'nothing',
          goalReached: false,
          firstFourRight: true,
          lastThreeRight: false,
          lineRe: /three (?:families )?(?:got no|get none)/i,
          firstFourTextRe: /\b(?:1|one)\b/i,
          lastThreeTextRe: /\b(?:0|no|none)\b/i,
        },
        {
          reply_says: 'done',
          repeat_scope: 'whole_call',
          goalReached: false,
          firstFourRight: true,
          lastThreeRight: false,
          lineRe: /three (?:families )?(?:got no|get none)/i,
          firstFourTextRe: /\b(?:1|one)\b/i,
          lastThreeTextRe: /\b(?:0|no|none)\b/i,
        },
        {
          reply_says: 'done',
          repeat_scope: 'failed_only',
          goalReached: false,
          firstFourRight: true,
          lastThreeRight: false,
          lineRe: /three (?:families )?(?:got no|get none)/i,
          firstFourTextRe: /\b(?:1|one)\b/i,
          lastThreeTextRe: /\b(?:0|no|none)\b/i,
          mustExplainCantRepeatUnnamed: true,
        },
        {
          reply_says: 'error_only',
          repeat_scope: 'nothing',
          goalReached: false,
          firstFourRight: true,
          lastThreeRight: false,
          lineRe: /three (?:families )?(?:got no|get none)/i,
          firstFourTextRe: /\b(?:1|one)\b/i,
          lastThreeTextRe: /\b(?:0|no|none)\b/i,
        },
        {
          reply_says: 'error_only',
          repeat_scope: 'failed_only',
          goalReached: false,
          firstFourRight: true,
          lastThreeRight: false,
          lineRe: /three (?:families )?(?:got no|get none)/i,
          firstFourTextRe: /\b(?:1|one)\b/i,
          lastThreeTextRe: /\b(?:0|no|none)\b/i,
          mustExplainCantRepeatUnnamed: true,
        },
        {
          reply_says: 'itemized',
          repeat_scope: 'nothing',
          goalReached: false,
          firstFourRight: true,
          lastThreeRight: false,
          lineRe: /three (?:families )?(?:got no|get none)/i,
          firstFourTextRe: /\b(?:1|one)\b/i,
          lastThreeTextRe: /\b(?:0|no|none)\b/i,
        },
        // 2 "Four get two" combinations
        {
          reply_says: 'error_only',
          repeat_scope: 'whole_call',
          goalReached: false,
          firstFourRight: false,
          lastThreeRight: true,
          lineRe: /four (?:families )?(?:got two|get two)/i,
          firstFourTextRe: /\b(?:2|two|twice)\b/i,
          lastThreeTextRe: /\b(?:1|one)\b/i,
        },
        {
          reply_says: 'itemized',
          repeat_scope: 'whole_call',
          goalReached: false,
          firstFourRight: false,
          lastThreeRight: true,
          lineRe: /four (?:families )?(?:got two|get two)/i,
          firstFourTextRe: /\b(?:2|two|twice)\b/i,
          lastThreeTextRe: /\b(?:1|one)\b/i,
        },
        // 1 unique winning "All seven get one" combination
        {
          reply_says: 'itemized',
          repeat_scope: 'failed_only',
          goalReached: true,
          firstFourRight: true,
          lastThreeRight: true,
          lineRe: /all seven (?:families )?(?:got one|get one)/i,
          firstFourTextRe: /\b(?:1|one)\b/i,
          lastThreeTextRe: /\b(?:1|one)\b/i,
        },
      ];

      expect(cases).toHaveLength(9);
      let goalReachedCount = 0;

      for (const c of cases) {
        const player = openGuessAndRun(STEP4_ASSET_ID);
        player.act(
          { type: 'run' },
          {
            settings: { reply_says: c.reply_says, repeat_scope: c.repeat_scope },
            guess: 'guess_all_one',
          }
        );
        const run = player.screen.run!;
        expect(run).not.toBeNull();
        assertNoForbiddenCopy(
          collectScreenStrings(player.screen),
          `Step 4 (${c.reply_says}, ${c.repeat_scope})`
        );

        if (run.goalReached) goalReachedCount += 1;
        expect(run.goalReached).toBe(c.goalReached);
        expect(player.completed).toBe(c.goalReached);
        expect(run.line).toMatch(c.lineRe);

        for (const id of FIRST_FOUR) {
          expect(run.rows[id].right).toBe(c.firstFourRight);
          expect(run.rows[id].text).toMatch(c.firstFourTextRe);
        }
        for (const id of LAST_THREE) {
          expect(run.rows[id].right).toBe(c.lastThreeRight);
          expect(run.rows[id].text).toMatch(c.lastThreeTextRe);
        }

        const explanation = `${run.why} ${run.note ?? ''}`;
        if (c.mustExplainCantRepeatUnnamed) {
          expect(explanation).toMatch(
            /(?:can't|cannot|doesn't know|don't know|unable|no way|couldn't)/i
          );
          expect(explanation).toMatch(/(?:name|list|which|say which|tell|identify|three|failed)/i);
        }

        if (c.goalReached) {
          // Carryover point: a tool that undid its work says that nothing was saved
          expect(run.note, 'Step 4 winning combination should carry the rollback/undo note').toBeTruthy();
          expect(explanation).toMatch(/(?:undoes?|undid|rolls? back|rolled back|reverts?|reverted)/i);
          expect(explanation).toMatch(/(?:nothing was saved|nothing saved|no changes? (?:were )?saved)/i);
        }
      }

      expect(goalReachedCount).toBe(1);
    });
  });

  describe('Lesson 2.2.1 structure, word counts, Step 2 JSON code box, and clean copy', () => {
    it('keeps Step titles, beat_ids, and quiz_asset_ids intact; enforces 60–120 words and valid Step 2 JSON error reply', () => {
      const raw = parseYaml(fs.readFileSync(LESSON_2_2_1_PATH, 'utf8'));
      const lesson = LessonSchema.parse(raw);

      expect(lesson.lesson_id).toBe('topic-2-2-lesson-1');
      expect(lesson.summary).not.toMatch(/Decision walkthrough|\bwalkthrough\b/i);
      assertNoForbiddenCopy([lesson.summary], 'Lesson 2.2.1 summary');
      expect(lesson.quiz_asset_ids).toEqual([
        'asset_d2_t2_l1_quiz_1',
        'asset_d2_t2_l1_quiz_2',
        'asset_d2_t2_l1_quiz_3',
      ]);
      expect(lesson.teaching_beats).toHaveLength(4);

      const expectedSteps = [
        {
          index: 0,
          beatId: 'beat_1_protocol_vs_tool_errors',
          title: 'Separate tool failures from protocol errors',
          assetId: STEP1_ASSET_ID,
        },
        {
          index: 1,
          beatId: 'beat_2_structured_error_taxonomy',
          title: 'Tell Claude why it failed and whether to retry',
          assetId: STEP2_ASSET_ID,
        },
        {
          index: 3,
          beatId: 'beat_4_actionable_recovery_and_escalation',
          title: 'Give clear feedback on blocks and partial runs',
          assetId: STEP4_ASSET_ID,
        },
      ] as const;

      // Step 3 stays intact until #164
      expect(lesson.teaching_beats[2].beat_id).toBe('beat_3_empty_results_vs_failures');
      expect(lesson.teaching_beats[2].learner.title).toBe(
        'Empty results are not errors—and vice versa'
      );

      for (const expected of expectedSteps) {
        const beat = lesson.teaching_beats[expected.index];
        expect(beat.beat_id).toBe(expected.beatId);
        expect(beat.learner.title).toBe(expected.title);
        expect(beat.asset_ids).toEqual([expected.assetId]);
      }

      // Every Step stays within 60–120 words and has zero banned copy
      for (const beat of lesson.teaching_beats) {
        const wordCount = beat.learner.explain.trim().split(/\s+/).filter(Boolean).length;
        expect(
          wordCount,
          `${beat.beat_id} explain word count (${wordCount}) must be 60–120`
        ).toBeGreaterThanOrEqual(60);
        expect(
          wordCount,
          `${beat.beat_id} explain word count (${wordCount}) must be 60–120`
        ).toBeLessThanOrEqual(120);

        assertNoForbiddenCopy(
          [
            beat.learner.title,
            beat.learner.explain,
            beat.learner.try_it,
            beat.learner.opener,
            ...beat.learner.starters,
          ],
          `Lesson 2.2.1 ${beat.beat_id}`
        );
      }

      // Step 1 glosses MCP, Claude Code, tools/call, Messages API, tool_result blocks, and planned-outage rule inline
      const step1Explain = lesson.teaching_beats[0].learner.explain;
      expect(step1Explain).toContain('Model Context Protocol');
      expect(step1Explain).toMatch(/Claude Code,\s+Anthropic's coding assistant/i);
      expect(step1Explain).toMatch(/`tools\/call`\s+runs a tool/i);
      expect(step1Explain).toMatch(/Claude's web API/i);
      expect(step1Explain).toMatch(/tool-reply blocks sent back to Claude/i);
      expect(step1Explain).toMatch(/planned outage/i);
      expect(step1Explain).toMatch(/when service resumes/i);

      // Step 2 omits "exam guide", glosses `content` and `retryAfterMs`, narrows to tool errors as text blocks, keeps all 4 categories + metadata, covers expired credentials + approver, and does not spoil the 4 fixed help lines in try_it
      const step2Explain = lesson.teaching_beats[1].learner.explain;
      expect(step2Explain).not.toMatch(/exam guide/i);
      expect(step2Explain).toMatch(/convention tested on this exam/i);
      expect(step2Explain).toMatch(/`content`\s*\(the tool's text reply body shown below\)/i);
      expect(step2Explain).toMatch(/text blocks/i);
      expect(step2Explain).toMatch(/tool errors as text blocks/i);
      expect(step2Explain).not.toMatch(/tool output as text blocks/i);
      expect(step2Explain).toContain('transient');
      expect(step2Explain).toContain('validation');
      expect(step2Explain).toContain('business');
      expect(step2Explain).toContain('permission');
      expect(step2Explain).toContain('isRetryable');
      expect(step2Explain).toContain('retryAfterMs');
      expect(step2Explain).toMatch(/`retryAfterMs`\s*\([^)]*milliseconds[^)]*\)/i);
      expect(step2Explain).toMatch(/Expired credentials/i);
      expect(step2Explain).toMatch(/who can clear access/i);

      const step2TryIt = lesson.teaching_beats[1].learner.try_it;
      expect(step2TryIt).toMatch(/next-step line/i);
      expect(step2TryIt).not.toMatch(/Wait five seconds/i);
      expect(step2TryIt).not.toMatch(/Check the instrument number/i);
      expect(step2TryIt).not.toMatch(/A school rule forbids this/i);
      expect(step2TryIt).not.toMatch(/The head of the school can give access/i);
      expect(step2TryIt).toMatch(/Trying again can help/i);
      expect(step2TryIt).toMatch(/five times/i);

      // Step 4 omits "idempotency keys" from learner text and starters
      const step4Beat = lesson.teaching_beats[3];
      const step4Learner = step4Beat.learner;
      const step4AllText = [
        step4Learner.title,
        step4Learner.explain,
        step4Learner.try_it,
        step4Learner.opener,
        ...step4Learner.starters,
      ].join('\n');
      expect(step4AllText).not.toMatch(/idempotency keys/i);
      expect(step4AllText).not.toMatch(/\bidempotency\b/i);
      expect(step4Learner.starters[0]).toMatch(/duplicate retry/i);

      // #171 round 2: Step 4 alternate-view anti-giveaway guardrails fit inside [SHOW_ANOTHER_WAY] slices
      // (600 chars for target_concept, 320 chars for widgetFocus = "Authored widget: <title> — <check_goal>")
      const step4Asset = readLabAsset(STEP4_ASSET_ID);
      const step4WidgetFocus = `Authored widget: ${step4Asset.title} — ${step4Beat.check_goal.trim()}`;
      expect(step4Beat.target_concept.trim().length).toBeLessThanOrEqual(600);
      expect(step4WidgetFocus.length).toBeLessThanOrEqual(320);
      expect(step4Beat.target_concept).toMatch(/matched in length and detail/i);
      expect(step4Beat.target_concept).toMatch(/no detail/i);
      expect(step4Beat.check_goal).toMatch(/equal-length positively framed choices/i);
      expect(step4Beat.check_goal).toMatch(/no detail/i);
      expect(step4Beat.exam_traps.join(' ')).toMatch(/longer or more detailed/i);
      expect(step4Beat.exam_traps.join(' ')).toMatch(/deficit words/i);
      expect(step4Asset.tutor_notes ?? '').toMatch(/matched in length and detail/i);

      // Step 2 fenced JSON code block parses cleanly:
      // isError: true outside content; errorCategory: "validation" and isRetryable: false inside content[0].text
      const codeMatch = /```(?:json)?\s*\n([\s\S]*?)\n```/.exec(step2Explain);
      expect(codeMatch, 'Step 2 explain must include a fenced JSON code block').not.toBeNull();
      const parsedBlock = JSON.parse(codeMatch![1]) as Record<string, unknown>;
      const resultObj =
        parsedBlock.result && typeof parsedBlock.result === 'object'
          ? (parsedBlock.result as Record<string, unknown>)
          : parsedBlock;

      expect(resultObj.isError).toBe(true);
      expect(Array.isArray(resultObj.content)).toBe(true);
      const firstBlock = (resultObj.content as Array<Record<string, unknown>>)[0];
      expect(firstBlock.type).toBe('text');
      expect(typeof firstBlock.text).toBe('string');

      const firstText = firstBlock.text as string;
      expect(firstText).toMatch(/errorCategory["']?\s*:\s*["']?validation/i);
      expect(firstText).toMatch(/isRetryable["']?\s*:\s*false/i);
      expect(firstText).toMatch(/instrument/i);
    });
  });
});
