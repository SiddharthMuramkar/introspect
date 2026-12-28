import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { RpcValidationError } from '@/lib/a2ui/rpc-handlers';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import { LessonSchema, WidgetAssetSchema, type WidgetAssetDocument } from '@/lib/content/schemas';
import { LabActionError, type LabPlayer } from '@/lib/labs/shared/form';
import type { OptionsControl, TicksControl } from '@/lib/labs/shared/settings';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';

/**
 * Spec 4 Ticket #175 — Comprehensive verification for Lessons 2.1.1 and 2.1.2:
 * - Both new What-if Labs (`asset_d2_t1_l1_tool_list_lab`, 54 combinations;
 *   `asset_d2_t1_l2_tool_choice_lab`, 32 combinations) validated through WidgetAssetSchema,
 *   guessAndRunForm.dryRun, and exhaustive hand-derived assertions via createLabPlayer.
 * - All 6 corrected statements across 2.1.1 Steps 1–3 + Quiz 2 and 2.1.2 Steps 1, 3, 4 +
 *   Quick check code + Quiz 3.
 * - Preserved Step titles, word counts, #172 finished examples, Step 4 simulator, Tutor
 *   checked_facts (#156), anti-spoiler checks, and zero banned words (including token/tokens).
 */

type GuessAndRunPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const ASSETS_DIR = path.resolve(process.cwd(), 'content/assets/domain-2');
const LESSONS_DIR = path.resolve(process.cwd(), 'content/lessons/domain-2');

const L1_LAB_ID = 'asset_d2_t1_l1_tool_list_lab';
const L2_LAB_ID = 'asset_d2_t1_l2_tool_choice_lab';

const FORBIDDEN_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ['What-if Lab', /\bWhat-?if\s+Lab\b/i],
  ['Request Lab', /\bRequest\s+Lab\b/i],
  ['token(s)', /\btokens?\b/i],
];

function loadAsset(assetId: string): WidgetAssetDocument {
  const raw = parseYaml(fs.readFileSync(path.join(ASSETS_DIR, `${assetId}.yaml`), 'utf8'));
  return WidgetAssetSchema.parse(raw);
}

function loadLesson(filename: string) {
  const raw = parseYaml(fs.readFileSync(path.join(LESSONS_DIR, filename), 'utf8'));
  return LessonSchema.parse(raw);
}

function openGuessAndRun(assetId: string): GuessAndRunPlayer {
  const asset = loadAsset(assetId);
  if (asset.widget_kind !== 'what_if_lab') {
    throw new Error(`${assetId} is not a what_if_lab`);
  }
  return createLabPlayer(asset) as unknown as GuessAndRunPlayer;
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

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

describe('Spec 4 Ticket #175 — Lessons 2.1.1 and 2.1.2 What-if Labs and doc corrections', () => {
  describe('2.1.1 Step 4: asset_d2_t1_l1_tool_list_lab (all 54 combinations)', () => {
    const SEARCH_OPTS = ['keep_both', 'keep_named', 'merge_search'] as const;
    const TASK_OPTS = ['keep_broad', 'split_delete', 'split_all'] as const;
    const CHECK_OPTS = ['keep_names', 'new_names', 'full_descriptions'] as const;
    const DROP_PROMPT_OPTS = [false, true] as const;

    it('passes WidgetAssetSchema and guessAndRunForm.dryRun across all 54 combinations with zero problems', () => {
      const asset = loadAsset(L1_LAB_ID);
      expect(asset.widget_kind).toBe('what_if_lab');
      if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
        throw new Error('Expected guess_and_run what_if_lab');
      }

      const report = guessAndRunForm.dryRun(asset.lab, () => openGuessAndRun(L1_LAB_ID));
      expect(report.problems).toEqual([]);
      // 54 combinations + 1 reset
      expect(report.played).toHaveLength(55);
    });

    it('opens with the first option of each control, no tick, 5 compact rows, and enforces guess/run/changed/reset', () => {
      const player = openGuessAndRun(L1_LAB_ID);
      const { screen, draft, completed } = player;

      expect(screen.run).toBeNull();
      expect(completed).toBe(false);
      expect(draft.guess).toBeNull();
      expect(screen.goal).toBe('Give each of the five requests one tool that clearly fits.');
      expect(draft.settings).toEqual({
        search_tools: 'keep_both',
        task_tool: 'keep_broad',
        check_tools: 'keep_names',
        prompt_rule: { drop_prompt_line: false },
      });

      expect(screen.controls).toHaveLength(4);
      const searchCtrl = screen.controls[0] as OptionsControl;
      const taskCtrl = screen.controls[1] as OptionsControl;
      const checkCtrl = screen.controls[2] as OptionsControl;
      const promptCtrl = screen.controls[3] as TicksControl;

      expect(searchCtrl.options.map((o) => o.id)).toEqual([...SEARCH_OPTS]);
      expect(taskCtrl.options.map((o) => o.id)).toEqual([...TASK_OPTS]);
      expect(checkCtrl.options.map((o) => o.id)).toEqual([...CHECK_OPTS]);
      expect(promptCtrl.ticks).toHaveLength(1);
      expect(promptCtrl.ticks[0].id).toBe('drop_prompt_line');
      expect(promptCtrl.ticks[0].start).toBe(false);
      expect(promptCtrl.ticks[0].label).toContain(
        'When someone asks for a check, look for spelling mistakes'
      );

      expect(screen.guess.options.map((g) => g.label)).toEqual(['0 to 2', '3 or 4', 'All 5']);

      // Compact rows: 5 rows, all with detail === null
      expect(screen.rows.map((r) => r.id)).toEqual([
        'req_search',
        'req_delete',
        'req_quote',
        'req_link',
        'req_photos',
      ]);
      for (const row of screen.rows) {
        expect(row.detail).toBeNull();
      }

      assertNoForbiddenCopy(collectScreenStrings(screen), '2.1.1 Step 4 opening');

      // Run 1 requires a guess
      expectRejected400(() => player.act({ type: 'run' }));

      // Run 1 with opening settings and guess -> 0 of 5, changed=false
      player.act({ type: 'run' }, { guess: 'zero_to_two' });
      expect(player.draft.guess).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.screen.run!.line).toBe('0 of 5 have a tool that clearly fits.');
      for (const row of Object.values(player.screen.run!.rows)) {
        expect(row.changed).toBe(false);
      }

      // Run 2 changing only search_tools -> only req_search changed
      player.act(
        { type: 'run' },
        {
          settings: {
            search_tools: 'merge_search',
            task_tool: 'keep_broad',
            check_tools: 'keep_names',
            prompt_rule: { drop_prompt_line: false },
          },
          guess: null,
        }
      );
      expect(player.screen.run!.rows.req_search.changed).toBe(true);
      expect(player.screen.run!.rows.req_search.right).toBe(true);
      expect(player.screen.run!.rows.req_delete.changed).toBe(false);
      expect(player.screen.run!.rows.req_quote.changed).toBe(false);
      expect(player.screen.run!.rows.req_link.changed).toBe(false);
      expect(player.screen.run!.rows.req_photos.changed).toBe(false);

      // Reset restores opening state
      player.act({ type: 'reset' });
      expect(player.screen.run).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.draft.settings).toEqual({
        search_tools: 'keep_both',
        task_tool: 'keep_broad',
        check_tools: 'keep_names',
        prompt_rule: { drop_prompt_line: false },
      });
    });

    it('exhaustively verifies all 54 combinations: every row outcome, required quotes, first-cross why, and exactly 1 winning combination', () => {
      let total = 0;
      const winningCombos: string[] = [];

      for (const search of SEARCH_OPTS) {
        for (const task of TASK_OPTS) {
          for (const check of CHECK_OPTS) {
            for (const dropPrompt of DROP_PROMPT_OPTS) {
              total += 1;
              const combo = `${search}|${task}|${check}|drop=${dropPrompt}`;
              const player = openGuessAndRun(L1_LAB_ID);
              player.act(
                { type: 'run' },
                {
                  settings: {
                    search_tools: search,
                    task_tool: task,
                    check_tools: check,
                    prompt_rule: { drop_prompt_line: dropPrompt },
                  },
                  guess: 'all_five',
                }
              );

              const run = player.screen.run!;
              expect(run, combo).not.toBeNull();
              assertNoForbiddenCopy(collectScreenStrings(player.screen), combo);

              const expSearch = search === 'merge_search';
              const expDelete = task === 'split_delete' || task === 'split_all';
              const expQuote = task === 'split_all';
              const expLink = check === 'new_names' || check === 'full_descriptions';
              const expPhotos = check === 'full_descriptions' && dropPrompt;

              const expectedRights = [expSearch, expDelete, expQuote, expLink, expPhotos];
              const expectedCount = expectedRights.filter(Boolean).length;
              const expectedGoal = expectedCount === 5;

              expect(run.rows.req_search.right, `${combo} req_search`).toBe(expSearch);
              expect(run.rows.req_delete.right, `${combo} req_delete`).toBe(expDelete);
              expect(run.rows.req_quote.right, `${combo} req_quote`).toBe(expQuote);
              expect(run.rows.req_link.right, `${combo} req_link`).toBe(expLink);
              expect(run.rows.req_photos.right, `${combo} req_photos`).toBe(expPhotos);

              // Verify exact table text & quotes per row
              if (search === 'keep_both') {
                expect(run.rows.req_search.text).toContain('Claude may pick either one.');
              } else if (search === 'keep_named') {
                expect(run.rows.req_search.text).toContain(
                  'Claude mostly picks that one, but both fit.'
                );
              } else {
                expect(run.rows.req_search.text).toContain('find_article');
              }

              if (expDelete) {
                expect(run.rows.req_delete.text).toContain('delete_article');
                expect(run.rows.req_delete.text).toMatch(/214/);
                expect(run.rows.req_delete.text).toMatch(/reason/i);
              } else {
                expect(run.rows.req_delete.text).toContain('article_task');
                expect(run.rows.req_delete.text).toMatch(/reason is missing/i);
              }

              if (expQuote) {
                expect(run.rows.req_quote.text).toContain('compare_quote');
                expect(run.rows.req_quote.text).toMatch(/yes|match/i);
              } else {
                expect(run.rows.req_quote.text).toContain('article_task');
                expect(run.rows.req_quote.text).toMatch(/long text, not yes or no/i);
              }

              if (check === 'keep_names') {
                expect(run.rows.req_link.text).toContain('Claude may pick either one.');
              } else if (check === 'full_descriptions') {
                expect(run.rows.req_link.text).toContain('Do the links in 90 still work?');
              } else {
                expect(run.rows.req_link.text).toContain('find_broken_links');
              }

              if (expPhotos) {
                expect(run.rows.req_photos.text).toContain('find_broken_links');
                expect(run.rows.req_photos.text).toContain("Also finds photos that don't load.");
              } else if (!dropPrompt) {
                expect(run.rows.req_photos.text).toMatch(/spelling mistakes/i);
              } else {
                expect(run.rows.req_photos.text).toContain(
                  'Claude may pick either one. No description names photos.'
                );
              }

              // Result line format & goal check
              expect(run.line, combo).toBe(
                `${expectedCount} of 5 have a tool that clearly fits.`
              );
              expect(run.goalReached, combo).toBe(expectedGoal);
              expect(player.completed, combo).toBe(expectedGoal);

              // Result why explains the FIRST cross, or at goal why every row is right
              if (!expSearch) {
                expect(run.why, `${combo} why first cross=row1`).toMatch(
                  /find_article|search_posts|summer sale/i
                );
              } else if (!expDelete) {
                expect(run.why, `${combo} why first cross=row2`).toMatch(
                  /deletion|article_task|reason/i
                );
              } else if (!expQuote) {
                expect(run.why, `${combo} why first cross=row3`).toMatch(
                  /quote|article_task|yes-or-no/i
                );
              } else if (!expLink) {
                expect(run.why, `${combo} why first cross=row4`).toMatch(
                  /check_article|review_article|partner link/i
                );
              } else if (!expPhotos) {
                if (!dropPrompt) {
                  expect(run.why, `${combo} why first cross=row5 prompt`).toMatch(
                    /system prompt|spelling mistakes/i
                  );
                } else {
                  expect(run.why, `${combo} why first cross=row5 desc`).toMatch(
                    /description|photos/i
                  );
                }
              } else {
                expect(run.why, `${combo} why goal`).toMatch(/every request/i);
              }

              if (run.goalReached) {
                winningCombos.push(combo);
              }
            }
          }
        }
      }

      expect(total).toBe(54);
      expect(winningCombos).toEqual(['merge_search|split_all|full_descriptions|drop=true']);
    });
  });

  describe('2.1.2 Step 2: asset_d2_t1_l2_tool_choice_lab (all 32 combinations)', () => {
    const CHOICES = ['auto', 'any', 'file_receipt', 'none'] as const;
    const TICK_OPTS = [false, true] as const;

    it('passes WidgetAssetSchema and guessAndRunForm.dryRun across all 32 combinations with zero problems', () => {
      const asset = loadAsset(L2_LAB_ID);
      expect(asset.widget_kind).toBe('what_if_lab');
      if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
        throw new Error('Expected guess_and_run what_if_lab');
      }

      const report = guessAndRunForm.dryRun(asset.lab, () => openGuessAndRun(L2_LAB_ID));
      expect(report.problems).toEqual([]);
      // 32 combinations + 1 reset
      expect(report.played).toHaveLength(33);
    });

    it('opens with auto/auto/unticked, two 2x2 option controls, 3 guesses, 4 rows, and enforces guess/run/changed/reset', () => {
      const player = openGuessAndRun(L2_LAB_ID);
      const { screen, draft, completed } = player;

      expect(screen.run).toBeNull();
      expect(completed).toBe(false);
      expect(draft.guess).toBeNull();
      expect(screen.goal).toBe(
        'File each upload with the tool that fits. When the owner asks about the day, make sure that nothing is filed.'
      );
      expect(draft.settings).toEqual({
        uploads_choice: 'auto',
        owner_choice: 'auto',
        upload_message: { ask_to_file: false },
      });

      expect(screen.controls).toHaveLength(3);
      const uploadsCtrl = screen.controls[0] as OptionsControl;
      const ownerCtrl = screen.controls[1] as OptionsControl;
      const msgCtrl = screen.controls[2] as TicksControl;

      expect(uploadsCtrl.one_row).toBeFalsy();
      expect(uploadsCtrl.options.map((o) => o.id)).toEqual([...CHOICES]);
      expect(ownerCtrl.one_row).toBeFalsy();
      expect(ownerCtrl.options.map((o) => o.id)).toEqual([...CHOICES]);
      expect(msgCtrl.ticks).toHaveLength(1);
      expect(msgCtrl.ticks[0].id).toBe('ask_to_file');
      expect(msgCtrl.ticks[0].start).toBe(false);
      expect(msgCtrl.ticks[0].label).toContain('File this with the tool that fits.');

      expect(screen.guess.options.map((g) => g.label)).toEqual(['0 or 1', '2 or 3', 'All 4']);
      expect(screen.rows.map((r) => r.id)).toEqual([
        'upload_receipt',
        'upload_guarantee',
        'upload_quote',
        'owner_question',
      ]);

      assertNoForbiddenCopy(collectScreenStrings(screen), '2.1.2 Step 2 opening');

      // Run 1 without guess rejected
      expectRejected400(() => player.act({ type: 'run' }));

      // Run 1 with opening settings + guess -> 0 of 4
      player.act({ type: 'run' }, { guess: 'zero_or_one' });
      expect(player.draft.guess).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.screen.run!.line).toBe('0 of 4 went right.');

      // Run 2 changing only owner_choice to none -> only owner_question changed
      player.act(
        { type: 'run' },
        {
          settings: {
            uploads_choice: 'auto',
            owner_choice: 'none',
            upload_message: { ask_to_file: false },
          },
          guess: null,
        }
      );
      expect(player.screen.run!.rows.upload_receipt.changed).toBe(false);
      expect(player.screen.run!.rows.upload_guarantee.changed).toBe(false);
      expect(player.screen.run!.rows.upload_quote.changed).toBe(false);
      expect(player.screen.run!.rows.owner_question.changed).toBe(true);
      expect(player.screen.run!.rows.owner_question.right).toBe(true);

      // Reset restores opening state
      player.act({ type: 'reset' });
      expect(player.screen.run).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.draft.settings).toEqual({
        uploads_choice: 'auto',
        owner_choice: 'auto',
        upload_message: { ask_to_file: false },
      });
    });

    it('exhaustively verifies all 32 combinations: tick changes only auto, exact quotes, first-cross why, and exactly 3 winning combinations', () => {
      let total = 0;
      const winningCombos: string[] = [];
      const uploadRowSnapshots = new Map<string, string>();
      const ownerRowSnapshots = new Map<string, string>();

      for (const uploads of CHOICES) {
        for (const owner of CHOICES) {
          for (const askToFile of TICK_OPTS) {
            total += 1;
            const combo = `uploads=${uploads}|owner=${owner}|tick=${askToFile}`;
            const player = openGuessAndRun(L2_LAB_ID);
            player.act(
              { type: 'run' },
              {
                settings: {
                  uploads_choice: uploads,
                  owner_choice: owner,
                  upload_message: { ask_to_file: askToFile },
                },
                guess: 'all_four',
              }
            );

            const run = player.screen.run!;
            expect(run, combo).not.toBeNull();
            assertNoForbiddenCopy(collectScreenStrings(player.screen), combo);

            // Verify tick changes ONLY auto uploads (never any, file_receipt, none, or owner)
            const ownerSnap = JSON.stringify({
              right: run.rows.owner_question.right,
              text: run.rows.owner_question.text,
            });
            const prevOwner = ownerRowSnapshots.get(owner);
            if (prevOwner) {
              expect(ownerSnap, `${combo} owner must depend only on owner_choice`).toBe(prevOwner);
            } else {
              ownerRowSnapshots.set(owner, ownerSnap);
            }

            if (uploads !== 'auto') {
              const uploadsSnap = JSON.stringify([
                run.rows.upload_receipt,
                run.rows.upload_guarantee,
                run.rows.upload_quote,
              ]);
              const prevUploads = uploadRowSnapshots.get(uploads);
              if (prevUploads) {
                expect(
                  uploadsSnap,
                  `${combo} tick must not change non-auto uploads (${uploads})`
                ).toBe(prevUploads);
              } else {
                uploadRowSnapshots.set(uploads, uploadsSnap);
              }
            }

            const expReceipt =
              uploads === 'any' ||
              uploads === 'file_receipt' ||
              (uploads === 'auto' && askToFile);
            const expGuarantee = uploads === 'any' || (uploads === 'auto' && askToFile);
            const expQuote = uploads === 'any' || (uploads === 'auto' && askToFile);
            const expOwner = owner === 'none';

            const expectedCount = [expReceipt, expGuarantee, expQuote, expOwner].filter(
              Boolean
            ).length;
            const expectedGoal = expectedCount === 4;

            expect(run.rows.upload_receipt.right, `${combo} receipt`).toBe(expReceipt);
            expect(run.rows.upload_guarantee.right, `${combo} guarantee`).toBe(expGuarantee);
            expect(run.rows.upload_quote.right, `${combo} quote`).toBe(expQuote);
            expect(run.rows.owner_question.right, `${combo} owner`).toBe(expOwner);

            // Exact table phrases
            if (uploads === 'auto' && !askToFile) {
              for (const id of ['upload_receipt', 'upload_guarantee', 'upload_quote'] as const) {
                expect(run.rows[id].text).toContain('Claude may file it or only describe it.');
              }
            } else if (uploads === 'auto' && askToFile) {
              expect(run.rows.upload_receipt.text).toContain('file_receipt');
              expect(run.rows.upload_guarantee.text).toContain('file_guarantee');
              expect(run.rows.upload_quote.text).toContain('file_quote');
              for (const id of ['upload_receipt', 'upload_guarantee', 'upload_quote'] as const) {
                expect(run.rows[id].text).toContain(
                  'Nothing forces this, so check that a tool was called.'
                );
              }
            } else if (uploads === 'any') {
              expect(run.rows.upload_receipt.text).toContain('file_receipt');
              expect(run.rows.upload_guarantee.text).toContain('file_guarantee');
              expect(run.rows.upload_quote.text).toContain('file_quote');
            } else if (uploads === 'file_receipt') {
              expect(run.rows.upload_receipt.text).toContain('file_receipt');
              expect(run.rows.upload_guarantee.text).toMatch(/file_receipt.*filed as a receipt/i);
              expect(run.rows.upload_quote.text).toMatch(/file_receipt.*filed as a receipt/i);
            } else {
              for (const id of ['upload_receipt', 'upload_guarantee', 'upload_quote'] as const) {
                expect(run.rows[id].text).toMatch(/only words/i);
              }
            }

            if (owner === 'auto') {
              expect(run.rows.owner_question.text).toContain(
                'Claude will probably answer in words, but it may file something.'
              );
            } else if (owner === 'any') {
              expect(run.rows.owner_question.text).toContain(
                'it files something nobody uploaded.'
              );
            } else if (owner === 'file_receipt') {
              expect(run.rows.owner_question.text).toContain(
                'it files a receipt nobody uploaded.'
              );
            } else {
              expect(run.rows.owner_question.text).toContain('an answer in words');
            }

            expect(run.line, combo).toBe(`${expectedCount} of 4 went right.`);
            expect(run.goalReached, combo).toBe(expectedGoal);
            expect(player.completed, combo).toBe(expectedGoal);

            // Result why explains the first cross or goal
            if (!expReceipt) {
              expect(run.why, `${combo} why first cross=row1`).toMatch(/receipt|uploads/i);
            } else if (!expGuarantee) {
              expect(run.why, `${combo} why first cross=row2`).toMatch(
                /guarantee card|file_receipt/i
              );
            } else if (!expOwner) {
              expect(run.why, `${combo} why first cross=row4`).toMatch(/owner/i);
            } else {
              expect(run.why, `${combo} why goal`).toMatch(/none/i);
            }

            if (run.goalReached) {
              winningCombos.push(combo);
            }
          }
        }
      }

      expect(total).toBe(32);
      expect(winningCombos).toEqual([
        'uploads=auto|owner=none|tick=true',
        'uploads=any|owner=none|tick=false',
        'uploads=any|owner=none|tick=true',
      ]);
    });
  });

  describe('All 6 corrected statements, Step constraints, Tutor facts (#156), and #172 finished examples', () => {
    it('verifies Lesson 2.1.1 Steps 1–4, Quiz 2, finished examples, and checked_facts', () => {
      const lesson1 = loadLesson('topic-2-1-lesson-1.yaml');
      expect(lesson1.teaching_beats).toHaveLength(4);

      const expectedTitles = [
        'Descriptions tell Claude which tool to pick',
        'Use input_schema so Claude sends valid data',
        'Put units, patterns, and enums in the schema',
        'When to merge, split or rename tools',
      ];
      lesson1.teaching_beats.forEach((beat, idx) => {
        expect(beat.learner?.title).toBe(expectedTitles[idx]);
        const wc = countWords(beat.learner!.explain);
        expect(wc, `2.1.1 Step ${idx + 1} explain words=${wc}`).toBeGreaterThanOrEqual(60);
        expect(wc, `2.1.1 Step ${idx + 1} explain words=${wc}`).toBeLessThanOrEqual(120);
        expect(beat.learner!.starters).toHaveLength(3);
        assertNoForbiddenCopy(
          [
            beat.learner!.title,
            beat.learner!.explain,
            beat.learner!.try_it,
            beat.learner!.opener,
            ...beat.learner!.starters,
          ],
          `2.1.1 Step ${idx + 1}`
        );
      });

      // Correction 1: 2.1.1 Step 1 (example requests & edge cases in description + input_examples + finished example)
      const step1Explain = lesson1.teaching_beats[0].learner!.explain;
      expect(step1Explain).toMatch(/example requests/i);
      expect(step1Explain).toMatch(/edge cases/i);
      expect(step1Explain).toContain('`input_examples`');
      expect(step1Explain).toMatch(/finished example/i);

      // Preserve #172 finished examples on both inspectors
      const descInspector = loadAsset('asset_d2_t1_l1_description_inspector');
      expect(descInspector.widget_kind).toBe('config_inspector');
      if (descInspector.widget_kind === 'config_inspector') {
        expect(descInspector.finished_example?.path).toBe('tools/book_room.md');
        expect(descInspector.finished_example?.content).toContain('input_examples');
      }
      const schemaInspector = loadAsset('asset_d2_t1_l1_tool_schema_inspector');
      expect(schemaInspector.widget_kind).toBe('config_inspector');
      if (schemaInspector.widget_kind === 'config_inspector') {
        expect(schemaInspector.finished_example?.path).toBe('tools/book_room.schema.json');
        expect(schemaInspector.finished_example?.content).toContain('"strict": true');
      }

      // Correction 2: 2.1.1 Step 2 (docs require only two of the four rules: input_schema and the name)
      const step2Explain = lesson1.teaching_beats[1].learner!.explain;
      expect(step2Explain).toMatch(/require only/i);
      expect(step2Explain).toContain('`input_schema`');
      expect(step2Explain).toMatch(/the name/i);

      // Correction 3: 2.1.1 Step 3 & Quiz 2 (only strict: true enforces schema; in a list, enum goes inside items)
      const step3Explain = lesson1.teaching_beats[2].learner!.explain;
      expect(step3Explain).toContain('`strict: true`');
      expect(step3Explain).toMatch(/list.*`enum`\s+inside\s+`items`/i);

      const quiz2 = loadAsset('asset_d2_t1_l1_quiz_2');
      expect(quiz2.widget_kind).toBe('concept_check');
      if (quiz2.widget_kind === 'concept_check') {
        expect(quiz2.server_only.explanation_summary).toContain('`strict: true`');
        expect(quiz2.server_only.explanation_summary).toMatch(/inside `items`/i);
      }

      // 2.1.1 Step 4: replaced concept check with lab, exact exam vs docs note, try_it <= 30 words, no spoilers
      const step4 = lesson1.teaching_beats[3];
      expect(step4.asset_ids).toEqual([L1_LAB_ID]);
      expect(step4.learner!.explain).toContain(
        'The exam guide says: split a broad tool into tools with one job each. Today the docs also advise one tool with an `action` field for related actions. In the exam, split.'
      );
      expect(countWords(step4.learner!.try_it)).toBeLessThanOrEqual(30);
      for (const s of [step4.learner!.try_it, step4.learner!.opener, ...step4.learner!.starters]) {
        expect(s).not.toMatch(
          /Merge them into|compare_quote|summarize_article|full descriptions|Take "When someone/i
        );
      }

      // Tutor's three checked_facts (#156)
      expect(lesson1.checked_facts).toHaveLength(3);
      for (const fact of lesson1.checked_facts ?? []) {
        expect(fact.fact).not.toMatch(/[.!?]\s+\S/);
        if (fact.official_url) {
          expect(isAllowedOfficialUrl(fact.official_url)).toBe(true);
        }
        assertNoForbiddenCopy([fact.wrong_belief, fact.fact], `2.1.1 fact ${fact.id}`);
      }
    });

    it('verifies Lesson 2.1.2 Steps 1–4, Quick check code, Quiz 3, preserved Step 4 simulator, and checked_facts', () => {
      const lesson2 = loadLesson('topic-2-1-lesson-2.yaml');
      expect(lesson2.teaching_beats).toHaveLength(4);

      const expectedTitles = [
        'Give each agent a small, role-focused tool list',
        'Control when Claude calls tools with tool_choice',
        'Force only the turn that needs a specific tool',
        'Manual and adaptive thinking with tool_choice',
      ];
      lesson2.teaching_beats.forEach((beat, idx) => {
        expect(beat.learner?.title).toBe(expectedTitles[idx]);
        const wc = countWords(beat.learner!.explain);
        expect(wc, `2.1.2 Step ${idx + 1} explain words=${wc}`).toBeGreaterThanOrEqual(60);
        expect(wc, `2.1.2 Step ${idx + 1} explain words=${wc}`).toBeLessThanOrEqual(120);
        expect(beat.learner!.starters).toHaveLength(3);
        assertNoForbiddenCopy(
          [
            beat.learner!.title,
            beat.learner!.explain,
            beat.learner!.try_it,
            beat.learner!.opener,
            ...beat.learner!.starters,
          ],
          `2.1.2 Step ${idx + 1}`
        );
      });

      // Correction 4: 2.1.2 Step 1 (exam guide 4 or 5 tools, 18 too many; docs > 30 to 50)
      const step1Explain = lesson2.teaching_beats[0].learner!.explain;
      expect(step1Explain).toMatch(/4 or 5 tools/i);
      expect(step1Explain).toMatch(/18 are too many/i);
      expect(step1Explain).toMatch(/30 to 50/i);

      // 2.1.2 Step 2: What-if Lab, Claude Opus 5, exact exam vs docs note, try_it <= 30 words, no spoilers
      const step2 = lesson2.teaching_beats[1];
      expect(step2.asset_ids).toEqual([L2_LAB_ID]);
      expect(step2.learner!.explain).toContain('Claude Opus 5');
      expect(step2.learner!.explain).toContain(
        'The exam guide says: `any` makes sure that a tool is called, and a named tool runs first. Today the newest Opus and Sonnet models refuse both. There, use `auto` and ask for the tool. In the exam, answer as the guide does.'
      );
      expect(countWords(step2.learner!.try_it)).toBeLessThanOrEqual(30);
      for (const s of [step2.learner!.try_it, step2.learner!.opener, ...step2.learner!.starters]) {
        expect(s).not.toMatch(/\b(?:any|none|auto)\b|File this with the tool/i);
      }

      // Correction 5: 2.1.2 Step 3 & Quick check code (loop goes on only while stop_reason is tool_use; bug stays)
      const step3Explain = lesson2.teaching_beats[2].learner!.explain;
      expect(step3Explain).toMatch(/only while `stop_reason` is `"tool_use"`/i);

      const quickCheck = loadAsset('asset_d2_t1_l2_concept_check');
      expect(quickCheck.widget_kind).toBe('concept_check');
      if (quickCheck.widget_kind === 'concept_check') {
        expect(quickCheck.code_snippet).toContain('if (res.stop_reason !== "tool_use") break;');
        expect(quickCheck.code_snippet).not.toContain('res.stop_reason === "end_turn"');
        // The mistake to find stays
        expect(quickCheck.code_snippet).toContain(
          'step === 0 ? { type: "tool", name: "book_van_pickup" } : { type: "auto" }'
        );
        expect(quickCheck.server_only.correct_option_ids).toEqual(['opt_z3pjqnq4']);
      }

      // Correction 6: 2.1.2 Step 4 & Quiz 3 (manual thinking deprecated, Opus and Sonnet models after 4.6 refuse it; simulator stays)
      const step4 = lesson2.teaching_beats[3];
      expect(step4.asset_ids).toEqual(['asset_d2_t1_l2_tool_choice_sim']);
      expect(step4.learner!.explain).toMatch(/deprecated/i);
      expect(step4.learner!.explain).toMatch(/Opus and Sonnet models after 4\.6 refuse it/i);

      const quiz3 = loadAsset('asset_d2_t1_l2_quiz_3');
      expect(quiz3.widget_kind).toBe('concept_check');
      if (quiz3.widget_kind === 'concept_check') {
        expect(quiz3.server_only.per_option_rationales.opt_shqvz828).toMatch(/deprecated/i);
        expect(quiz3.server_only.per_option_rationales.opt_shqvz828).toMatch(
          /Opus and Sonnet models\s+after 4\.6/i
        );
        expect(quiz3.server_only.explanation_summary).toMatch(/deprecated/i);
        expect(quiz3.server_only.explanation_summary).toMatch(
          /Opus and Sonnet models after 4\.6 refuse it/i
        );
      }

      // Tutor's three checked_facts (#156)
      expect(lesson2.checked_facts).toHaveLength(3);
      const thinkingFact = lesson2.checked_facts?.find(
        (f) => f.id === 'thinking_with_a_forced_tool'
      );
      expect(thinkingFact?.official_url).toBe(
        'https://platform.claude.com/docs/en/build-with-claude/thinking/reference/configuration'
      );
      for (const fact of lesson2.checked_facts ?? []) {
        expect(fact.fact).not.toMatch(/[.!?]\s+\S/);
        if (fact.official_url) {
          expect(isAllowedOfficialUrl(fact.official_url)).toBe(true);
        }
        assertNoForbiddenCopy([fact.wrong_belief, fact.fact], `2.1.2 fact ${fact.id}`);
      }
    });
  });
});
