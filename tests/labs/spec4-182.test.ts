import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { RpcValidationError } from '@/lib/a2ui/rpc-handlers';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import {
  LessonSchema,
  WidgetAssetSchema,
  type WidgetAssetDocument,
} from '@/lib/content/schemas';
import { LabActionError, type LabPlayer } from '@/lib/labs/shared/form';
import type { OptionsControl } from '@/lib/labs/shared/settings';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import { readLabAsset } from './lab-samples';

/**
 * Ticket #182 — Exhaustive tests for Lessons 5.2.2, 5.3.1, and 5.3.2:
 *  - Three What-if Labs (`guess_and_run`): 64 + 24 + 24 = 112 combinations
 *  - Independent arithmetic verification of all 64 review-limit combinations (5.3.1 Step 1)
 *  - Full truth-table verification of crash recovery (5.2.2 Step 3) and claim handoff (5.3.2 Step 4)
 *  - Updated two-stage walkthroughs, quiz 2 wording, Lesson prose, word counts, and checked_facts
 */

type GuessAndRunPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type WhatIfGuessAndRunAsset = Extract<WidgetAssetDocument, { widget_kind: 'what_if_lab' }> & {
  lab: GuessAndRunLab;
};

const ASSET_5_3_1_LAB = 'asset_d5_t3_l1_review_limits_lab';
const ASSET_5_2_2_LAB = 'asset_d5_t2_l2_crash_recovery_lab';
const ASSET_5_3_2_LAB = 'asset_d5_t3_l2_claim_handoff_lab';

const DOMAIN_5_DIR = path.resolve(process.cwd(), 'content/assets/domain-5');
const LESSONS_D5_DIR = path.resolve(process.cwd(), 'content/lessons/domain-5');

const FORBIDDEN_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ['What-if Lab', /\bWhat-?if\s+Lab\b/i],
  ['Request Lab', /\bRequest\s+Lab\b/i],
  ['deterministic', /\bdeterministic\b/i],
  ['probabilistic', /\bprobabilistic\b/i],
  ['orthogonal', /\borthogonal\b/i],
  ['brittle', /\bbrittle\b/i],
  ['DAG', /\bDAG\b/],
];

function readDomain5Asset(assetId: string): WidgetAssetDocument {
  const file = path.join(DOMAIN_5_DIR, `${assetId}.yaml`);
  return WidgetAssetSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

function readGuessAndRunAsset(assetId: string): WhatIfGuessAndRunAsset {
  const asset = readLabAsset(assetId);
  expect(asset.widget_kind).toBe('what_if_lab');
  expect(asset.lab.form).toBe('guess_and_run');
  return asset as WhatIfGuessAndRunAsset;
}

function openGuessAndRun(assetId: string): GuessAndRunPlayer {
  return createLabPlayer(readLabAsset(assetId)) as unknown as GuessAndRunPlayer;
}

function readLesson(filename: string) {
  const file = path.join(LESSONS_D5_DIR, filename);
  return LessonSchema.parse(parseYaml(fs.readFileSync(file, 'utf8')));
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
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

function assertCardsAtMostFiveWords(screen: GuessAndRunScreen, context: string): void {
  for (const control of screen.controls) {
    if (control.type !== 'options') continue;
    for (const opt of control.options) {
      expect(
        wordCount(opt.label),
        `${context} control "${control.id}" option "${opt.label}" exceeds 5 words`
      ).toBeLessThanOrEqual(5);
    }
  }
}

describe('Ticket #182 — Domain 5 What-if Labs (112 combinations) & Lesson updates', () => {
  describe('All three new What-if Labs pass WidgetAssetSchema & guessAndRunForm.dryRun', () => {
    it.each([
      [ASSET_5_3_1_LAB, 64],
      [ASSET_5_2_2_LAB, 24],
      [ASSET_5_3_2_LAB, 24],
    ] as const)('%s validates and completes dryRun across all %d combinations', (assetId, count) => {
      const asset = readGuessAndRunAsset(assetId);
      const result = guessAndRunForm.dryRun(asset.lab, () => openGuessAndRun(assetId));
      expect(result.problems).toEqual([]);
      // dryRun plays every combination plus a final "reset"
      expect(result.played).toHaveLength(count + 1);
      expect(result.played.at(-1)).toBe('reset');
    });
  });

  describe('5.3.1 Step 1: asset_d5_t3_l1_review_limits_lab (64 combinations)', () => {
    const LEVELS = ['s80', 's90', 's95', 'all'] as const;
    type Level = (typeof LEVELS)[number];

    // Independent ground-truth table from ticket #182: [checks, wrongTimes]
    const TABLE: Record<'emails' | 'pdfs' | 'photos', Record<Level, readonly [number, number]>> = {
      emails: { s80: [20, 8], s90: [80, 4], s95: [200, 2], all: [600, 0] },
      pdfs: { s80: [20, 12], s90: [60, 6], s95: [140, 2], all: [300, 0] },
      photos: { s80: [10, 31], s90: [25, 24], s95: [50, 15], all: [100, 0] },
    };

    const NEXT_LEVEL: Partial<Record<Level, Level>> = {
      s80: 's90',
      s90: 's95',
      s95: 'all',
    };

    it('opens with 90 for each type, one_row: true on all 4-card controls, <= 5 words per card, and enforces run/guess/reset flow', () => {
      const player = openGuessAndRun(ASSET_5_3_1_LAB);
      const { screen, draft, completed } = player;

      expect(screen.run).toBeNull();
      expect(completed).toBe(false);
      expect(draft.guess).toBeNull();
      expect(draft.settings).toEqual({ emails: 's90', pdfs: 's90', photos: 's90' });
      expect(screen.goal).toBe('At most 10 wrong times online, with at most 250 checks.');

      expect(screen.controls).toHaveLength(3);
      expect(screen.controls.map((c) => c.label)).toEqual([
        'Limit for emails',
        'Limit for PDFs',
        'Limit for photos',
      ]);
      for (const control of screen.controls) {
        const optCtrl = control as OptionsControl;
        expect(optCtrl.type).toBe('options');
        expect(optCtrl.options.map((o) => o.label)).toEqual(['80', '90', '95', 'Check all']);
        expect(optCtrl.one_row).toBe(true);
      }

      assertCardsAtMostFiveWords(screen, '5.3.1 Step 1');
      assertNoForbiddenCopy(collectScreenStrings(screen), '5.3.1 Step 1 opening');

      expect(screen.guess.options.map((g) => g.label)).toEqual([
        'Both fit',
        'Only one fits',
        'Neither fits',
      ]);
      expect(screen.rows.map((r) => r.title)).toEqual([
        'Checks by people',
        'Wrong times online',
      ]);

      // Run 1 without guess rejected with 400
      expectRejected400(() => player.act({ type: 'run' }));

      // Run 1 with guess succeeds at default (90, 90, 90)
      player.act({ type: 'run' }, { guess: 'one' });
      expect(player.draft.guess).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.screen.run!.number).toBe(1);
      expect(player.screen.run!.rows.checks.right).toBe(true);
      expect(player.screen.run!.rows.wrong.right).toBe(false);
      expect(player.screen.run!.rows.checks.text).toBe(
        'Emails 80, PDFs 60, photos 25: 165 in all.'
      );
      expect(player.screen.run!.why).toBe('25 more checks for photos find 9 wrong times.');

      // Run 2 without guess switches photos -> Check all and reaches goal
      player.act(
        { type: 'run' },
        { settings: { emails: 's90', pdfs: 's90', photos: 'all' }, guess: null }
      );
      expect(player.screen.run!.number).toBe(2);
      expect(player.screen.run!.goalReached).toBe(true);
      expect(player.completed).toBe(true);
      expect(player.screen.run!.rows.checks.changed).toBe(true);
      expect(player.screen.run!.rows.wrong.changed).toBe(true);

      // Reset clears run and restores 90/90/90
      player.act({ type: 'reset' });
      expect(player.screen.run).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.draft.guess).toBeNull();
      expect(player.draft.settings).toEqual({ emails: 's90', pdfs: 's90', photos: 's90' });
    });

    it('matches independent arithmetic across all 64 combinations with exactly one winning state', () => {
      const asset = readGuessAndRunAsset(ASSET_5_3_1_LAB);
      const winningCombos: string[] = [];
      let evaluatedCount = 0;

      for (const e of LEVELS) {
        for (const p of LEVELS) {
          for (const ph of LEVELS) {
            evaluatedCount += 1;
            const settings = { emails: e, pdfs: p, photos: ph };
            const label = `emails=${e}, pdfs=${p}, photos=${ph}`;

            const run = evaluateRun(asset.lab, { settings, guess: 'one', previous: null });
            expect(run, `${label} evaluateRun returned null`).not.toBeNull();

            // Also verify via createLabPlayer RPC path
            const player = openGuessAndRun(ASSET_5_3_1_LAB);
            player.act({ type: 'run' }, { settings, guess: 'one' });
            expect(player.screen.run).toEqual(run);
            assertNoForbiddenCopy(collectScreenStrings(player.screen), `5.3.1 (${label})`);

            const [ce, we] = TABLE.emails[e];
            const [cp, wp] = TABLE.pdfs[p];
            const [cph, wph] = TABLE.photos[ph];
            const totC = ce + cp + cph;
            const totW = we + wp + wph;
            const checksFit = totC <= 250;
            const wrongFit = totW <= 10;

            // Row 1: Checks by people
            expect(run!.rows.checks.right, `${label} checks.right`).toBe(checksFit);
            expect(run!.rows.checks.text, `${label} checks.text`).toBe(
              `Emails ${ce}, PDFs ${cp}, photos ${cph}: ${totC.toLocaleString('en-US')} in all.`
            );

            // Row 2: Wrong times online
            expect(run!.rows.wrong.right, `${label} wrong_times.right`).toBe(wrongFit);
            const expectedWrongPrefix = `Emails ${we}, PDFs ${wp}, photos ${wph}: ${totW} in all.`;
            expect(
              run!.rows.wrong.text.startsWith(expectedWrongPrefix),
              `${label} wrong_times prefix: ${run!.rows.wrong.text}`
            ).toBe(true);

            // Max-wrong type (tie breaks to emails per #182)
            if (totW === 0) {
              expect(run!.rows.wrong.text).toBe(expectedWrongPrefix);
              expect(run!.why).toBe('The scores save no work.');
            } else {
              let maxType: 'emails' | 'pdfs' | 'photos';
              let maxLevel: Level;
              if (we >= wp && we >= wph) {
                maxType = 'emails';
                maxLevel = e;
              } else if (wp >= wph) {
                maxType = 'pdfs';
                maxLevel = p;
              } else {
                maxType = 'photos';
                maxLevel = ph;
              }

              // Named wrong entry belongs to maxType and has score >= 95
              const expectedExamplePattern =
                maxType === 'emails'
                  ? /Wrong email: .*score (\d+)\.$/
                  : maxType === 'pdfs'
                    ? /Wrong PDF: .*score (\d+)\.$/
                    : /Wrong photo: .*score (\d+)\.$/;
              const match = expectedExamplePattern.exec(run!.rows.wrong.text);
              expect(
                match,
                `${label} (maxType=${maxType}) missing expected wrong entry in: ${run!.rows.wrong.text}`
              ).not.toBeNull();
              expect(Number(match![1])).toBeGreaterThanOrEqual(95);

              // Next-limit sentence matches exact arithmetic delta for maxType
              const nextLv = NEXT_LEVEL[maxLevel]!;
              const [curC, curW] = TABLE[maxType][maxLevel];
              const [nxtC, nxtW] = TABLE[maxType][nextLv];
              const typeWord = maxType === 'pdfs' ? 'PDFs' : maxType;
              expect(run!.why, `${label} why`).toBe(
                `${nxtC - curC} more checks for ${typeWord} find ${curW - nxtW} wrong times.`
              );
            }

            // Goal check
            const expectedGoal = checksFit && wrongFit;
            expect(run!.goalReached, `${label} goalReached`).toBe(expectedGoal);
            expect(player.completed, `${label} completed`).toBe(expectedGoal);
            if (run!.goalReached) winningCombos.push(label);
          }
        }
      }

      expect(evaluatedCount).toBe(64);
      expect(winningCombos).toEqual(['emails=s90, pdfs=s90, photos=all']);
    });

    it('breaks ties to emails when emails and PDFs tie for most wrong times (s95, s95, all)', () => {
      const asset = readGuessAndRunAsset(ASSET_5_3_1_LAB);
      const run = evaluateRun(asset.lab, {
        settings: { emails: 's95', pdfs: 's95', photos: 'all' },
        guess: 'one',
        previous: null,
      })!;
      // Emails = 2 wrong, PDFs = 2 wrong, photos = 0 wrong -> tie breaks to emails
      expect(run.rows.wrong.text).toMatch(/Wrong email: .*score 9[5-9]\.$/);
      expect(run.why).toBe('400 more checks for emails find 2 wrong times.');
    });
  });

  describe('5.2.2 Step 3: asset_d5_t2_l2_crash_recovery_lab (24 combinations)', () => {
    const TRIES = ['none', 'up_to_three', 'no_limit'] as const;
    const ON_FAIL = ['stop_all', 'go_on'] as const;
    const KEPT = ['memory', 'files'] as const;
    const BRIEF = ['question_only', 'with_summary'] as const;

    it('opens with the first option of each control, <= 5 words per card, and enforces run/guess/reset flow', () => {
      const player = openGuessAndRun(ASSET_5_2_2_LAB);
      const { screen, draft } = player;

      expect(screen.run).toBeNull();
      expect(draft.guess).toBeNull();
      expect(draft.settings).toEqual({
        tries: 'none',
        on_fail: 'stop_all',
        kept: 'memory',
        brief: 'question_only',
      });
      expect(screen.goal).toBe(
        'Give the failed search a second chance, name what is missing, and search nothing twice.'
      );
      expect(screen.controls.map((c) => c.label)).toEqual([
        'Tries after the timeout',
        'If it still fails',
        'Findings are kept',
        "The next group's brief",
      ]);
      expect(screen.guess.options.map((g) => g.label)).toEqual([
        'The next group goes on',
        'It searches everything again',
        'It never starts',
      ]);
      expect(screen.rows.map((r) => r.title)).toEqual([
        'The failed search',
        'The two finished lists',
        'The report',
        'The next group',
      ]);

      assertCardsAtMostFiveWords(screen, '5.2.2 Step 3');
      assertNoForbiddenCopy(collectScreenStrings(screen), '5.2.2 Step 3 opening');

      expectRejected400(() => player.act({ type: 'run' }));

      player.act({ type: 'run' }, { guess: 'never_starts' });
      expect(player.completed).toBe(false);
      expect(player.screen.run!.number).toBe(1);

      player.act(
        { type: 'run' },
        {
          settings: {
            tries: 'up_to_three',
            on_fail: 'go_on',
            kept: 'files',
            brief: 'with_summary',
          },
          guess: null,
        }
      );
      expect(player.screen.run!.goalReached).toBe(true);
      expect(player.completed).toBe(true);

      player.act({ type: 'reset' });
      expect(player.screen.run).toBeNull();
      expect(player.draft.settings).toEqual({
        tries: 'none',
        on_fail: 'stop_all',
        kept: 'memory',
        brief: 'question_only',
      });
    });

    it('matches ticket #182 truth table across all 24 combinations with exactly one winning state', () => {
      const asset = readGuessAndRunAsset(ASSET_5_2_2_LAB);
      const winningCombos: string[] = [];
      let evaluatedCount = 0;

      for (const tries of TRIES) {
        for (const on_fail of ON_FAIL) {
          for (const kept of KEPT) {
            for (const brief of BRIEF) {
              evaluatedCount += 1;
              const settings = { tries, on_fail, kept, brief };
              const label = `tries=${tries}, on_fail=${on_fail}, kept=${kept}, brief=${brief}`;

              const run = evaluateRun(asset.lab, {
                settings,
                guess: 'goes_on',
                previous: null,
              });
              expect(run, `${label} evaluateRun returned null`).not.toBeNull();

              const player = openGuessAndRun(ASSET_5_2_2_LAB);
              player.act({ type: 'run' }, { settings, guess: 'goes_on' });
              expect(player.screen.run).toEqual(run);
              assertNoForbiddenCopy(collectScreenStrings(player.screen), `5.2.2 (${label})`);

              // Row 1: The failed search
              const expectedFailedRight = tries === 'up_to_three';
              expect(run!.rows.failed_search.right, `${label} failed_search.right`).toBe(
                expectedFailedRight
              );
              if (tries === 'none') {
                expect(run!.rows.failed_search.text).toMatch(/gave up.*a second try often helps/i);
              } else if (tries === 'up_to_three') {
                expect(run!.rows.failed_search.text).toMatch(/tried.*reported/i);
              } else {
                expect(run!.rows.failed_search.text).toMatch(/still trying.*restart/i);
              }

              // Row 2: The two finished lists
              const expectedListsRight = kept === 'files';
              expect(run!.rows.finished_lists.right, `${label} finished_lists.right`).toBe(
                expectedListsRight
              );
              if (kept === 'files') {
                expect(run!.rows.finished_lists.text).toMatch(/still there after the restart/i);
              } else {
                expect(run!.rows.finished_lists.text).toMatch(/gone/i);
              }

              // Row 3: The report
              const blockedBeforeReport = on_fail === 'stop_all' || tries === 'no_limit';
              expect(run!.rows.report.right, `${label} report.right`).toBe(!blockedBeforeReport);
              if (blockedBeforeReport) {
                expect(run!.rows.report.text).toMatch(/there is none/i);
              } else {
                expect(run!.rows.report.text).toMatch(/names the gap/i);
              }

              // Row 4: The next group
              const nextGoesOn =
                !blockedBeforeReport && kept === 'files' && brief === 'with_summary';
              expect(run!.rows.next_group.right, `${label} next_group.right`).toBe(nextGoesOn);
              if (blockedBeforeReport) {
                expect(run!.rows.next_group.text).toMatch(/never starts/i);
              } else if (nextGoesOn) {
                expect(run!.rows.next_group.text).toMatch(/goes on/i);
              } else {
                expect(run!.rows.next_group.text).toMatch(/searches everything again/i);
              }

              // Goal reached iff all 4 rows are right
              const expectedGoal =
                expectedFailedRight && expectedListsRight && !blockedBeforeReport && nextGoesOn;
              expect(run!.goalReached, `${label} goalReached`).toBe(expectedGoal);
              if (run!.goalReached) winningCombos.push(label);
            }
          }
        }
      }

      expect(evaluatedCount).toBe(24);
      expect(winningCombos).toEqual([
        'tries=up_to_three, on_fail=go_on, kept=files, brief=with_summary',
      ]);
    });
  });

  describe('5.3.2 Step 4: asset_d5_t3_l2_claim_handoff_lab (24 combinations)', () => {
    const RETURNS = ['paragraph', 'claim_link', 'full_record'] as const;
    const TWO_NUMBERS = ['newer', 'both'] as const;
    const DECIDER = ['writer', 'coordinator'] as const;
    const SOURCE_NUMS = ['per_list', 'unique'] as const;

    it('opens with the first option of each control, <= 5 words per card, and enforces run/guess/reset flow', () => {
      const player = openGuessAndRun(ASSET_5_3_2_LAB);
      const { screen, draft } = player;

      expect(screen.run).toBeNull();
      expect(draft.guess).toBeNull();
      expect(draft.settings).toEqual({
        returns: 'paragraph',
        two_numbers: 'newer',
        decider: 'writer',
        source_nums: 'per_list',
      });
      expect(screen.goal).toBe(
        'Every claim has its right source, and a reader sees why the numbers differ.'
      );
      expect(screen.controls.map((c) => c.label)).toEqual([
        'A subagent returns',
        'With two numbers, it',
        'Who decides how both go in',
        'Source numbers',
      ]);
      expect(screen.guess.options.map((g) => g.label)).toEqual([
        'Both numbers, with the reason',
        'Both numbers, no reason',
        'Only one number',
      ]);
      expect(screen.rows.map((r) => r.id)).toEqual(['claim_58', 'claim_41', 'claim_checkout']);

      assertCardsAtMostFiveWords(screen, '5.3.2 Step 4');
      assertNoForbiddenCopy(collectScreenStrings(screen), '5.3.2 Step 4 opening');

      expectRejected400(() => player.act({ type: 'run' }));

      player.act({ type: 'run' }, { guess: 'only_one' });
      expect(player.completed).toBe(false);
      expect(player.screen.run!.number).toBe(1);

      player.act(
        { type: 'run' },
        {
          settings: {
            returns: 'full_record',
            two_numbers: 'both',
            decider: 'coordinator',
            source_nums: 'unique',
          },
          guess: null,
        }
      );
      expect(player.screen.run!.goalReached).toBe(true);
      expect(player.completed).toBe(true);

      player.act({ type: 'reset' });
      expect(player.screen.run).toBeNull();
      expect(player.draft.settings).toEqual({
        returns: 'paragraph',
        two_numbers: 'newer',
        decider: 'writer',
        source_nums: 'per_list',
      });
    });

    it('matches ticket #182 rules across all 24 combinations with exactly one winning state', () => {
      const asset = readGuessAndRunAsset(ASSET_5_3_2_LAB);
      const winningCombos: string[] = [];
      let evaluatedCount = 0;

      for (const returns of RETURNS) {
        for (const two_numbers of TWO_NUMBERS) {
          for (const decider of DECIDER) {
            for (const source_nums of SOURCE_NUMS) {
              evaluatedCount += 1;
              const settings = { returns, two_numbers, decider, source_nums };
              const label = `returns=${returns}, two_numbers=${two_numbers}, decider=${decider}, source_nums=${source_nums}`;

              const run = evaluateRun(asset.lab, {
                settings,
                guess: 'both_reason',
                previous: null,
              });
              expect(run, `${label} evaluateRun returned null`).not.toBeNull();

              const player = openGuessAndRun(ASSET_5_3_2_LAB);
              player.act({ type: 'run' }, { settings, guess: 'both_reason' });
              expect(player.screen.run).toEqual(run);
              assertNoForbiddenCopy(collectScreenStrings(player.screen), `5.3.2 (${label})`);

              const bothDisputed = two_numbers === 'both' && decider === 'coordinator';
              const hasSources = returns !== 'paragraph';
              const hasDateAndMethod = returns === 'full_record';

              // Row 1: 58%
              const expected58Right = bothDisputed && hasDateAndMethod;
              expect(run!.rows.claim_58.right, `${label} claim_58.right`).toBe(expected58Right);
              expect(run!.rows.claim_58.text).toMatch(
                bothDisputed ? /^Disputed\b/ : /^Agreed\b/
              );
              if (!hasSources) {
                // Paragraph drops all sources regardless of source_nums
                expect(run!.rows.claim_58.text).toMatch(/source missing/i);
                expect(run!.rows.claim_58.text).toMatch(/no date or method/i);
              } else {
                // 58% keeps its right source even when each list uses its own [1]/[2]
                expect(run!.rows.claim_58.text).toMatch(/source right/i);
                expect(run!.rows.claim_58.text).toMatch(
                  hasDateAndMethod ? /with date and method/i : /no date or method/i
                );
              }

              // Row 2: 41%
              const expected41Right = bothDisputed && hasDateAndMethod;
              expect(run!.rows.claim_41.right, `${label} claim_41.right`).toBe(expected41Right);
              if (!bothDisputed) {
                // "Left out" stands alone
                expect(run!.rows.claim_41.text).toBe('Left out.');
              } else {
                expect(run!.rows.claim_41.text).toMatch(/^Disputed\b/);
                expect(run!.rows.claim_41.text).toMatch(/early estimate/i);
                if (!hasSources) {
                  expect(run!.rows.claim_41.text).toMatch(/source missing/i);
                } else {
                  // 41% keeps its right source even when each list uses its own [1]/[2]
                  expect(run!.rows.claim_41.text).toMatch(/source right/i);
                }
                if (hasDateAndMethod) {
                  expect(run!.rows.claim_41.text).toMatch(/with date, method/i);
                } else {
                  expect(run!.rows.claim_41.text).toMatch(/no date, method/i);
                }
              }

              // Row 3: Checkout — always "Agreed"
              const expectedCheckoutRight = hasSources && source_nums === 'unique';
              expect(run!.rows.claim_checkout.right, `${label} claim_checkout.right`).toBe(
                expectedCheckoutRight
              );
              expect(run!.rows.claim_checkout.text).toMatch(/^Agreed\b/);
              if (!hasSources) {
                expect(run!.rows.claim_checkout.text).toMatch(/source missing/i);
              } else if (source_nums === 'per_list') {
                expect(run!.rows.claim_checkout.text).toMatch(/source wrong/i);
                expect(run!.rows.claim_checkout.text).toMatch(/\[1\] and \[2\]/);
                expect(run!.rows.claim_checkout.text).toMatch(/web statistics.*survey/i);
              } else {
                expect(run!.rows.claim_checkout.text).toMatch(/source right/i);
              }

              // Goal reached iff all 3 rows are right
              const expectedGoal = expected58Right && expected41Right && expectedCheckoutRight;
              expect(run!.goalReached, `${label} goalReached`).toBe(expectedGoal);
              if (run!.goalReached) winningCombos.push(label);
            }
          }
        }
      }

      expect(evaluatedCount).toBe(24);
      expect(winningCombos).toEqual([
        'returns=full_record, two_numbers=both, decider=coordinator, source_nums=unique',
      ]);
    });
  });

  describe('Walkthroughs, quiz 2, Lesson word counts, titles, prose updates & checked_facts (#182)', () => {
    it('keeps two clean chained stages in all three updated walkthroughs, with 5.3.1 Decision 1 self-contained and Decision 2 reworded', () => {
      const w522 = readDomain5Asset('asset_d5_t2_l2_error_propagation_arch');
      expect(w522.widget_kind).toBe('scenario_walkthrough');
      if (w522.widget_kind === 'scenario_walkthrough') {
        expect(w522.stages.map((s) => s.stage_id)).toEqual([
          'stage_typed_envelope',
          'stage_classify_results',
        ]);
        expect(w522.stages[0].choices.every((c) => c.next_stage_id === 'stage_classify_results')).toBe(
          true
        );
        expect(w522.stages[1].choices.every((c) => c.next_stage_id === null)).toBe(true);
      }

      const w531 = readDomain5Asset('asset_d5_t3_l1_calibration_walkthrough');
      expect(w531.widget_kind).toBe('scenario_walkthrough');
      if (w531.widget_kind === 'scenario_walkthrough') {
        expect(w531.stages.map((s) => s.stage_id)).toEqual([
          'stage_headline_accuracy',
          'stage_stratified_queue',
        ]);
        expect(w531.stages[0].title).toMatch(/^Decision 1:/);
        // Self-contained Decision 1 introduces the 6,000-subcontract pipeline and 14 fields
        expect(w531.stages[0].prompt_markdown).toMatch(/14 fields.*6,000 construction subcontracts/);
        expect(w531.stages[0].choices.every((c) => c.next_stage_id === 'stage_stratified_queue')).toBe(
          true
        );
        expect(w531.stages[1].title).toMatch(/^Decision 2:/);
        // Reworded Decision 2: 360 full reviews on top of custom-package payment dates, low scores first + random sample inside each type including high scores
        expect(w531.stages[1].prompt_markdown).toMatch(/payment-release dates on custom packages/);
        expect(w531.stages[1].prompt_markdown).toMatch(/360 full reviews/);
        expect(w531.stages[1].choices.some((c) => /random sample inside each type.*high scores included/i.test(c.label))).toBe(true);
        expect(w531.stages[1].choices.every((c) => c.next_stage_id === null)).toBe(true);
      }

      const w532 = readDomain5Asset('asset_d5_t3_l2_provenance_walkthrough');
      expect(w532.widget_kind).toBe('scenario_walkthrough');
      if (w532.widget_kind === 'scenario_walkthrough') {
        expect(w532.stages.map((s) => s.stage_id)).toEqual([
          'stage_subagent_handoff',
          'stage_temporal_supersession',
        ]);
        expect(w532.stages[0].choices.every((c) => c.next_stage_id === 'stage_temporal_supersession')).toBe(
          true
        );
        expect(w532.stages[1].choices.every((c) => c.next_stage_id === null)).toBe(true);
      }
    });

    it('updates 5.2.2 quiz question 2 explanation from "in a minute" to "later, without anyone changing anything"', () => {
      const q2 = readDomain5Asset('asset_d5_t2_l2_quiz_2');
      expect(q2.widget_kind).toBe('concept_check');
      if (q2.widget_kind === 'concept_check') {
        expect(q2.server_only.explanation_summary).toContain(
          'later, without anyone changing anything'
        );
        expect(q2.server_only.explanation_summary).not.toContain('in a minute');
      }
    });

    it('preserves Step titles, keeps explain 60-120 words and new try_it <= 30 words, and includes every #182 prose update', () => {
      const l522 = readLesson('topic-5-2-lesson-2.yaml');
      const l531 = readLesson('topic-5-3-lesson-1.yaml');
      const l532 = readLesson('topic-5-3-lesson-2.yaml');

      // Step titles preserved
      expect(l522.teaching_beats[2].learner?.title).toBe(
        'When one worker fails and the others finish'
      );
      expect(l531.teaching_beats[0].learner?.title).toBe(
        'Test confidence scores against real answers'
      );
      expect(l532.teaching_beats[3].learner?.title).toBe(
        'Carry source links through every handoff'
      );

      // Asset wiring
      expect(l522.teaching_beats[2].asset_ids).toEqual([ASSET_5_2_2_LAB]);
      expect(l531.teaching_beats[0].asset_ids).toEqual([ASSET_5_3_1_LAB]);
      expect(l532.teaching_beats[3].asset_ids).toEqual([ASSET_5_3_2_LAB]);

      // All Steps across all three lessons: explain 60-120 words
      for (const lesson of [l522, l531, l532]) {
        for (const beat of lesson.teaching_beats) {
          const explain = beat.learner?.explain ?? '';
          const wc = wordCount(explain);
          expect(wc, `${lesson.lesson_id}/${beat.beat_id} explain word count`).toBeGreaterThanOrEqual(
            60
          );
          expect(wc, `${lesson.lesson_id}/${beat.beat_id} explain word count`).toBeLessThanOrEqual(
            120
          );
          assertNoForbiddenCopy([explain, beat.learner?.try_it ?? ''], `${lesson.lesson_id}/${beat.beat_id}`);
        }
      }

      // New try_it <= 30 words in the three Lab Steps
      for (const [label, beat] of [
        ['5.2.2 Step 3', l522.teaching_beats[2]],
        ['5.3.1 Step 1', l531.teaching_beats[0]],
        ['5.3.2 Step 4', l532.teaching_beats[3]],
      ] as const) {
        const tw = wordCount(beat.learner?.try_it ?? '');
        expect(tw, `${label} try_it word count`).toBeLessThanOrEqual(30);
        expect(beat.learner?.starters).toHaveLength(3);
      }

      // Specific #182 prose additions
      const explain522s3 = l522.teaching_beats[2].learner!.explain;
      expect(explain522s3).toContain('1M tokens');
      expect(explain522s3).toMatch(/subagents cost extra/i);
      expect(explain522s3).toMatch(/Agent SDK saves sessions, by default only on that computer/i);
      expect(explain522s3).toMatch(/manifest.*who has finished and where the findings are/i);

      const explain531s2 = l531.teaching_beats[1].learner!.explain;
      expect(explain531s2).toContain('wrong values = number of values × share wrong');

      const explain532s2 = l532.teaching_beats[1].learner!.explain;
      expect(explain532s2).toMatch(/a new rule can start later; until then the old one holds/i);

      const explain532s4 = l532.teaching_beats[3].learner!.explain;
      expect(explain532s4).toMatch(/replace the standard ones.*name all that stays/i);
      expect(explain532s4).toMatch(/source documents in the separate citations request/i);
      expect(explain532s4).toMatch(/source's own words on how sure it is/i);
      expect(explain532s4).toMatch(/coordinator decide how conflicting numbers enter the report before writing/i);

      // Tutor checked_facts updated (#156)
      expect(l522.checked_facts).toHaveLength(3);
      expect(l531.checked_facts).toHaveLength(3);
      expect(l532.checked_facts).toHaveLength(3);
    });
  });
});
