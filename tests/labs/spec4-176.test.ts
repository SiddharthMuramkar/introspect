import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { RpcValidationError } from '@/lib/a2ui/rpc-handlers';
import { computeLessonBundleSha256 } from '@/lib/content/hash';
import { loadContentRelease } from '@/lib/content/loader';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { LessonSchema, WidgetAssetSchema } from '@/lib/content/schemas';
import type { SessionStateResponse } from '@/lib/contracts';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import { LabActionError, type LabPlayer } from '@/lib/labs/shared/form';
import type { OptionsControl } from '@/lib/labs/shared/settings';
import { findBestAnswer } from '@/lib/labs/what-if-lab/change-a-fact/evaluate';
import type { ChangeAFactLab } from '@/lib/labs/what-if-lab/change-a-fact/schema';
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
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { CURATED_CORPUS_MANIFEST } from '@/lib/pinecone/corpus-manifest';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setLithosAdapter,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { checkLearnerStringForBannedTerms } from '../helpers/learner-copy-scanner';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { readLabAsset } from './lab-samples';

/**
 * Ticket #176 — Verification suite for Domain 2 Lessons 2.3.1, 2.3.2, and 2.4.1:
 *  - 2.4.1 Step 2 What-if Lab (`guess_and_run`, all 18 combinations + exact line sums)
 *  - 2.4.1 Step 3 "change a fact" (`change_a_fact`, all 8 combinations + 4 guided rounds)
 *  - 2.4.1 Steps 1 & 4 walkthrough 2-decision structure
 *  - All 9 corrected statements across 2.3.1, 2.3.2, and 2.4.1
 *  - Step titles, word counts, zero spoilers, Tutor checked_facts, #172 preservation
 *  - Saved-work migration from the old 3-decision 2.4.1 release to the new release
 */

type GuessAndRunPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;
type FactPlayer = LabPlayer<ChangeAFactScreen, ChangeAFactDraft, ChangeAFactAction>;

const REAL_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const APP_ORIGIN = 'http://localhost:3000';

const FOLLOW_NAME_ASSET_ID = 'asset_d2_t4_l1_follow_name_lab';
const CAFE_HOURS_ASSET_ID = 'asset_d2_t4_l1_cafe_hours_lab';

const FORBIDDEN_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ['What-if Lab', /\bWhat-?if\s+Lab\b/i],
  ['Request Lab', /\bRequest\s+Lab\b/i],
  ['token(s)', /\btokens?\b/i],
];

function readYamlFile(relPath: string): unknown {
  return parseYaml(fs.readFileSync(path.resolve(REAL_CONTENT_DIR, relPath), 'utf8'));
}

function openFollowNameLab(): GuessAndRunPlayer {
  return createLabPlayer(readLabAsset(FOLLOW_NAME_ASSET_ID)) as unknown as GuessAndRunPlayer;
}

function openCafeHoursLab(): FactPlayer {
  return createLabPlayer(readLabAsset(CAFE_HOURS_ASSET_ID)) as unknown as FactPlayer;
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

function collectGuessAndRunStrings(screen: GuessAndRunScreen): string[] {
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

function collectChangeAFactStrings(screen: ChangeAFactScreen): string[] {
  const texts: string[] = [screen.task];
  for (const s of screen.sentences) texts.push(s.text);
  for (const a of screen.answers) texts.push(a.text);
  if (screen.facts) {
    for (const f of Object.values(screen.facts)) {
      texts.push(f.start, f.other);
    }
  }
  if (screen.reply) texts.push(screen.reply.text);
  if (screen.summary) {
    for (const item of screen.summary) texts.push(item.fits);
  }
  return texts;
}

function assertNoForbiddenCopy(texts: readonly string[], context: string): void {
  for (const text of texts) {
    expect(
      checkLearnerStringForBannedTerms({ text, followedByInterpolation: false }),
      `${context} scanner flagged: ${text}`
    ).toEqual([]);
    for (const [label, pattern] of FORBIDDEN_PATTERNS) {
      expect(pattern.test(text), `${context} matched forbidden "${label}" in: ${text}`).toBe(false);
    }
  }
}

describe('Ticket #176 — 2.4.1 Step 2 What-if Lab: Follow a function through a booking site', () => {
  it('validates against WidgetAssetSchema and passes QA dryRun with zero errors', () => {
    const raw = readYamlFile(`assets/domain-2/${FOLLOW_NAME_ASSET_ID}.yaml`);
    const parsed = WidgetAssetSchema.safeParse(raw);
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true);
    if (!parsed.success) return;

    const dryRun = runWidgetAssetQaDryRun(parsed.data, 'd2');
    expect(dryRun.ok, dryRun.errors.join('; ')).toBe(true);
    expect(dryRun.errors).toEqual([]);
  });

  it('opens with the exact goal, 3 controls on the first option of each, 3 guesses, 3 rows, no hidden-file leaks, guess required on run 1, and reset', () => {
    const player = openFollowNameLab();
    const { screen, draft, completed } = player;

    expect(screen.run).toBeNull();
    expect(completed).toBe(false);
    expect(draft.guess).toBeNull();
    expect(draft.settings).toEqual({
      first_call: 'read_all',
      read_amount: 'all',
      next_step: 'start_change',
    });
    expect(screen.goal).toBe(
      'Find all four pages that send a receipt and read fewer than 200 lines.'
    );

    expect(screen.controls).toHaveLength(3);
    const c1 = screen.controls[0] as OptionsControl;
    const c2 = screen.controls[1] as OptionsControl;
    const c3 = screen.controls[2] as OptionsControl;
    expect(c1.id).toBe('first_call');
    expect(c1.options.map((o) => o.id)).toEqual(['read_all', 'glob_receipt', 'grep_send']);
    expect(c2.id).toBe('read_amount');
    expect(c2.options.map((o) => o.id)).toEqual(['all', 'around_20', 'nothing']);
    expect(c3.id).toBe('next_step');
    expect(c3.options.map((o) => o.id)).toEqual(['start_change', 'grep_again']);

    expect(screen.guess.options.map((g) => g.label)).toEqual([
      'No page',
      '2 pages',
      'All 4 pages',
    ]);
    expect(screen.rows.map((r) => r.title)).toEqual([
      'Names known',
      'Pages found',
      'Lines read',
    ]);

    // Hidden details must NOT appear on opening screen
    const openingSerialized = JSON.stringify(screen);
    expect(openingSerialized).not.toMatch(/mailReceipt/i);
    expect(openingSerialized).not.toMatch(/1,800/);
    expect(openingSerialized).not.toMatch(/email template/i);
    expect(openingSerialized).not.toMatch(/\b112\b/);

    assertNoForbiddenCopy(collectGuessAndRunStrings(screen), 'Step 2 opening');

    // Run 1 without guess rejected with 400
    expectRejected400(() => player.act({ type: 'run' }));

    // Run 1 with guess succeeds
    player.act({ type: 'run' }, { guess: 'guess_all' });
    expect(player.draft.guess).toBeNull();
    expect(player.completed).toBe(false);
    expect(player.screen.run?.number).toBe(1);
    expect(player.screen.run?.line).toBe('It found 4 of 4 pages.');

    // Run 2 without guess reaches goal on the winning combination
    player.act(
      { type: 'run' },
      {
        settings: { first_call: 'grep_send', read_amount: 'around_20', next_step: 'grep_again' },
        guess: null,
      }
    );
    expect(player.screen.run?.goalReached).toBe(true);
    expect(player.completed).toBe(true);
    expect(player.screen.run?.why).toBe(
      'Start with `Grep`, read around the match, note every new name, search again.'
    );

    // Reset restores opening state
    player.act({ type: 'reset' });
    expect(player.screen.run).toBeNull();
    expect(player.completed).toBe(false);
    expect(player.draft.settings).toEqual({
      first_call: 'read_all',
      read_amount: 'all',
      next_step: 'start_change',
    });
  });

  it('exhaustively runs all 18 combinations (3 x 3 x 2) and verifies every page count, exact line-count sum, row right flag, and unique goal', () => {
    const firstCalls = ['read_all', 'glob_receipt', 'grep_send'] as const;
    const readAmounts = ['all', 'around_20', 'nothing'] as const;
    const nextSteps = ['start_change', 'grep_again'] as const;

    let totalPlayed = 0;
    let goalReachedCount = 0;

    for (const first_call of firstCalls) {
      for (const read_amount of readAmounts) {
        for (const next_step of nextSteps) {
          totalPlayed += 1;
          const player = openFollowNameLab();
          player.act(
            { type: 'run' },
            { settings: { first_call, read_amount, next_step }, guess: 'guess_two' }
          );

          const run = player.screen.run!;
          expect(run).not.toBeNull();
          assertNoForbiddenCopy(
            collectGuessAndRunStrings(player.screen),
            `Step 2 (${first_call}, ${read_amount}, ${next_step})`
          );

          const namesRow = run.rows.names_known;
          const pagesRow = run.rows.pages_found;
          const linesRow = run.rows.lines_read;

          if (run.goalReached) goalReachedCount += 1;

          if (first_call === 'read_all') {
            expect(run.line).toBe('It found 4 of 4 pages.');
            expect(namesRow.right).toBe(true);
            expect(pagesRow.right).toBe(true);
            expect(linesRow.right).toBe(false);
            expect(pagesRow.text).toContain('4 of 4');
            expect(linesRow.text).toContain('90,000');
            expect(run.why).toMatch(/other two controls change nothing/i);
            expect(run.goalReached).toBe(false);
            expect(player.completed).toBe(false);
          } else if (first_call === 'glob_receipt') {
            expect(run.line).toBe('It found 0 of 4 pages.');
            expect(namesRow.right).toBe(false);
            expect(pagesRow.right).toBe(false);
            expect(linesRow.right).toBe(true);
            expect(pagesRow.text).toContain('0 of 4');
            expect(run.goalReached).toBe(false);
            expect(player.completed).toBe(false);
            if (read_amount === 'all') {
              expect(linesRow.text).toMatch(/\b80 lines\b/);
            } else if (read_amount === 'around_20') {
              expect(linesRow.text).toMatch(/\b20 lines\b/);
              expect(`${linesRow.text} ${run.why}`).toMatch(/first 20/i);
            } else {
              expect(linesRow.text).toMatch(/\b0 lines\b/);
            }
          } else {
            // grep_send
            if (read_amount === 'nothing') {
              expect(run.line).toBe('It found 2 of 4 pages.');
              expect(namesRow.right).toBe(false);
              expect(pagesRow.right).toBe(false);
              expect(linesRow.right).toBe(true);
              expect(pagesRow.text).toContain('2 of 4');
              expect(linesRow.text).toMatch(/\b0 lines\b/);
              expect(run.why).toMatch(/never saw the second name/i);
              expect(run.goalReached).toBe(false);
              expect(player.completed).toBe(false);
            } else if (next_step === 'start_change') {
              expect(run.line).toBe('It found 2 of 4 pages.');
              expect(namesRow.right).toBe(true);
              expect(pagesRow.right).toBe(false);
              expect(pagesRow.text).toContain('2 of 4');
              expect(run.why).toMatch(/saw the second name/i);
              expect(run.why).toMatch(/didn't search for it/i);
              expect(run.goalReached).toBe(false);
              expect(player.completed).toBe(false);
              if (read_amount === 'around_20') {
                expect(linesRow.right).toBe(true);
                expect(linesRow.text).toMatch(/\b72 lines\b/);
              } else {
                expect(linesRow.right).toBe(false);
                expect(linesRow.text).toMatch(/\b3,012 lines\b/);
              }
            } else if (read_amount === 'all') {
              // grep_send + all + grep_again
              expect(run.line).toBe('It found 4 of 4 pages.');
              expect(namesRow.right).toBe(true);
              expect(pagesRow.right).toBe(true);
              expect(linesRow.right).toBe(false);
              expect(pagesRow.text).toContain('4 of 4');
              expect(linesRow.text).toMatch(/\b4,212 lines\b/);
              expect(run.goalReached).toBe(false);
              expect(player.completed).toBe(false);
            } else {
              // grep_send + around_20 + grep_again — unique winning combination
              expect(run.line).toBe('It found 4 of 4 pages.');
              expect(namesRow.right).toBe(true);
              expect(pagesRow.right).toBe(true);
              expect(linesRow.right).toBe(true);
              expect(pagesRow.text).toContain('4 of 4');
              expect(linesRow.text).toMatch(/\b112 lines\b/);
              expect(run.why).toBe(
                'Start with `Grep`, read around the match, note every new name, search again.'
              );
              expect(run.goalReached).toBe(true);
              expect(player.completed).toBe(true);
            }
          }
        }
      }
    }

    expect(totalPlayed).toBe(18);
    expect(goalReachedCount).toBe(1);
  });
});

describe('Ticket #176 — 2.4.1 Step 3 "change a fact": Update a café\'s closing time', () => {
  it('validates against WidgetAssetSchema and passes QA dryRun with zero errors', () => {
    const raw = readYamlFile(`assets/domain-2/${CAFE_HOURS_ASSET_ID}.yaml`);
    const parsed = WidgetAssetSchema.safeParse(raw);
    expect(parsed.success, parsed.success ? '' : JSON.stringify(parsed.error.issues)).toBe(true);
    if (!parsed.success) return;

    const dryRun = runWidgetAssetQaDryRun(parsed.data, 'd2');
    expect(dryRun.ok, dryRun.errors.join('; ')).toBe(true);
    expect(dryRun.errors).toEqual([]);
  });

  it('opens with exact 5 sentences and 4 answers, plays through find + rounds B, C, D + trick (D stays best) into free play, and resets cleanly', () => {
    const player = openCafeHoursLab();

    expect(player.completed).toBe(false);
    expect(player.screen.phase).toBe('find');
    expect(player.screen.facts).toBeNull();
    expect(player.screen.bestAnswerId).toBe('edit_line');
    expect(player.screen.sentences.map((s) => s.text)).toEqual([
      'A settings file has a block of eight lines for each of five cafés. Only names and closing times differ.',
      'The third café will close at 17:00, not 18:00, and Claude needs the simplest way that works.',
      '`closes: 18:00` is in the file once.',
      'The other cafés stay as they are.',
      "Each block starts with the café's name, two lines above the closing time.",
    ]);
    expect(player.screen.answers.map((a) => a.text)).toEqual([
      '`Edit` with this line',
      '`Edit` with this line and the two lines above it',
      '`Read` the whole file, then `Write` it',
      '`Edit` with this line and `replace_all: true`',
    ]);

    // Opening state must not leak "other" texts
    const openingJson = JSON.stringify(player.screen);
    expect(openingJson).not.toContain('five times');
    expect(openingJson).not.toContain('Every café that closes at 18:00 changes');
    expect(openingJson).not.toContain('comment at the top');
    assertNoForbiddenCopy(collectChangeAFactStrings(player.screen), 'Step 3 opening');

    // Non-deciding sentences give wrong tone; sentence 3 ("once") decides alone
    for (const wrongId of ['file_layout', 'goal_change', 'scope', 'names_place']) {
      player.act({ type: 'click_sentence', sentenceId: wrongId });
      expect(player.screen.solved).toBe(false);
      expect(player.screen.reply?.tone).toBe('wrong');
    }
    player.act({ type: 'click_sentence', sentenceId: 'matches' });
    expect(player.screen.solved).toBe(true);
    expect(player.screen.reply?.tone).toBe('right');
    assertNoForbiddenCopy(collectChangeAFactStrings(player.screen), 'Step 3 find solved');

    // Round 0: switch -> B (`edit_context`)
    player.act({ type: 'next' });
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.round).toBe(0);
    expect(player.screen.bestAnswerId).toBe('edit_line');
    player.act({ type: 'switch_fact', factId: 'scope', to: 'other' });
    expect(player.screen.solved).toBe(false);
    expect(player.screen.bestAnswerId).toBe('edit_line');
    player.act({ type: 'switch_fact', factId: 'names_place', to: 'other' });
    expect(player.screen.solved).toBe(false);
    expect(player.screen.bestAnswerId).toBe('edit_line');
    player.act({ type: 'switch_fact', factId: 'matches', to: 'other' });
    expect(player.screen.solved).toBe(true);
    expect(player.screen.bestAnswerId).toBe('edit_context');
    assertNoForbiddenCopy(collectChangeAFactStrings(player.screen), 'Step 3 round 0');

    // Round 1: switch -> C (`read_write`)
    player.act({ type: 'next' });
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.round).toBe(1);
    expect(player.screen.bestAnswerId).toBe('edit_context');
    player.act({ type: 'switch_fact', factId: 'matches', to: 'start' });
    expect(player.screen.solved).toBe(false);
    expect(player.screen.bestAnswerId).toBe('edit_line');
    player.act({ type: 'switch_fact', factId: 'scope', to: 'other' });
    expect(player.screen.solved).toBe(false);
    expect(player.screen.bestAnswerId).toBe('edit_all');
    player.act({ type: 'switch_fact', factId: 'names_place', to: 'other' });
    expect(player.screen.solved).toBe(true);
    expect(player.screen.bestAnswerId).toBe('read_write');
    assertNoForbiddenCopy(collectChangeAFactStrings(player.screen), 'Step 3 round 1');

    // Round 2: switch -> D (`edit_all`)
    player.act({ type: 'next' });
    expect(player.screen.phase).toBe('switch');
    expect(player.screen.round).toBe(2);
    expect(player.screen.bestAnswerId).toBe('read_write');
    player.act({ type: 'switch_fact', factId: 'names_place', to: 'start' });
    expect(player.screen.solved).toBe(false);
    expect(player.screen.bestAnswerId).toBe('edit_context');
    player.act({ type: 'switch_fact', factId: 'scope', to: 'other' });
    expect(player.screen.solved).toBe(true);
    expect(player.screen.bestAnswerId).toBe('edit_all');
    assertNoForbiddenCopy(collectChangeAFactStrings(player.screen), 'Step 3 round 2');

    // Round 3 (trick): names move back into blocks (`names_place` flips to `start`), D stays best
    player.act({ type: 'next' });
    expect(player.screen.phase).toBe('trick');
    expect(player.screen.round).toBe(3);
    expect(player.screen.bestAnswerId).toBeNull();
    expect(player.screen.facts?.names_place.state).toBe('start');
    expect(player.screen.facts?.matches.state).toBe('other');
    expect(player.screen.facts?.scope.state).toBe('other');

    player.act({ type: 'pick_answer', answerId: 'edit_all' });
    expect(player.screen.phase).toBe('free');
    expect(player.completed).toBe(true);
    expect(player.screen.bestAnswerId).toBe('edit_all');
    expect(player.screen.summary).toHaveLength(4);
    assertNoForbiddenCopy(collectChangeAFactStrings(player.screen), 'Step 3 free');

    // Also verify picking a wrong answer on the trick round shows wrong feedback then moves to free on next
    const altPlayer = openCafeHoursLab();
    altPlayer.act({ type: 'click_sentence', sentenceId: 'matches' });
    altPlayer.act({ type: 'next' });
    altPlayer.act({ type: 'switch_fact', factId: 'matches', to: 'other' });
    altPlayer.act({ type: 'next' });
    altPlayer.act({ type: 'switch_fact', factId: 'names_place', to: 'other' });
    altPlayer.act({ type: 'next' });
    altPlayer.act({ type: 'switch_fact', factId: 'scope', to: 'other' });
    altPlayer.act({ type: 'next' });
    altPlayer.act({ type: 'pick_answer', answerId: 'edit_context' });
    expect(altPlayer.screen.phase).toBe('trick');
    expect(altPlayer.screen.solved).toBe(true);
    expect(altPlayer.screen.reply?.tone).toBe('wrong');
    expect(altPlayer.screen.bestAnswerId).toBe('edit_all');
    altPlayer.act({ type: 'next' });
    expect(altPlayer.screen.phase).toBe('free');
    expect(altPlayer.completed).toBe(true);

    // Reset restores opening find phase
    player.act({ type: 'reset' });
    expect(player.screen.phase).toBe('find');
    expect(player.completed).toBe(false);
    expect(player.screen.facts).toBeNull();
  });

  it('exhaustively checks all 8 fact combinations (2 x 2 x 2) against the exact table', () => {
    const asset = readLabAsset(CAFE_HOURS_ASSET_ID);
    expect(asset.widget_kind).toBe('what_if_lab');
    const lab = asset.lab as ChangeAFactLab;

    const expectedTable: ReadonlyArray<{
      matches: FactState;
      scope: FactState;
      names_place: FactState;
      best: 'edit_line' | 'edit_context' | 'read_write' | 'edit_all';
    }> = [
      // Once -> A regardless of scope or names_place
      { matches: 'start', scope: 'start', names_place: 'start', best: 'edit_line' },
      { matches: 'start', scope: 'start', names_place: 'other', best: 'edit_line' },
      { matches: 'start', scope: 'other', names_place: 'start', best: 'edit_line' },
      { matches: 'start', scope: 'other', names_place: 'other', best: 'edit_line' },
      // Five times, others stay, names in blocks -> B
      { matches: 'other', scope: 'start', names_place: 'start', best: 'edit_context' },
      // Five times, others stay, names only at top -> C
      { matches: 'other', scope: 'start', names_place: 'other', best: 'read_write' },
      // Five times, every café -> D regardless of names_place
      { matches: 'other', scope: 'other', names_place: 'start', best: 'edit_all' },
      { matches: 'other', scope: 'other', names_place: 'other', best: 'edit_all' },
    ];

    // Advance player into free play so we can exercise every combination through the live player
    const player = openCafeHoursLab();
    player.act({ type: 'click_sentence', sentenceId: 'matches' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'matches', to: 'other' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'names_place', to: 'other' });
    player.act({ type: 'next' });
    player.act({ type: 'switch_fact', factId: 'scope', to: 'other' });
    player.act({ type: 'next' });
    player.act({ type: 'pick_answer', answerId: 'edit_all' });
    expect(player.screen.phase).toBe('free');

    for (const row of expectedTable) {
      const evaluated = findBestAnswer(lab, {
        matches: row.matches,
        scope: row.scope,
        names_place: row.names_place,
      });
      expect(evaluated.best).toBe(row.best);

      player.act({ type: 'switch_fact', factId: 'matches', to: row.matches });
      player.act({ type: 'switch_fact', factId: 'scope', to: row.scope });
      player.act({ type: 'switch_fact', factId: 'names_place', to: row.names_place });
      expect(player.screen.bestAnswerId).toBe(row.best);
      expect(player.screen.reply?.text).toBe(evaluated.why);
      assertNoForbiddenCopy(
        collectChangeAFactStrings(player.screen),
        `Step 3 free (${row.matches}, ${row.scope}, ${row.names_place})`
      );
    }
  });
});

describe('Ticket #176 — 2.4.1 walkthrough, all 9 corrected statements, copy limits, and manifest hygiene', () => {
  it('updates 2.4.1 walkthrough to 2 decisions (Steps 1 & 4), retires concept_check, registers both new labs, and preserves #172 finished_example', () => {
    // Old concept_check deleted and absent from release manifest
    expect(
      fs.existsSync(path.resolve(REAL_CONTENT_DIR, 'assets/domain-2/asset_d2_t4_l1_concept_check.yaml'))
    ).toBe(false);
    const manifest = readYamlFile('release-manifest.yaml') as { widget_assets: string[] };
    expect(manifest.widget_assets).not.toContain('assets/domain-2/asset_d2_t4_l1_concept_check.yaml');
    expect(manifest.widget_assets).toContain('assets/domain-2/asset_d2_t4_l1_follow_name_lab.yaml');
    expect(manifest.widget_assets).toContain('assets/domain-2/asset_d2_t4_l1_cafe_hours_lab.yaml');

    // 2.4.1 walkthrough now has exactly 2 stages: Decision 1 (Step 1) and Decision 2 (Step 4)
    const navAsset = WidgetAssetSchema.parse(
      readYamlFile('assets/domain-2/asset_d2_t4_l1_nav_walkthrough.yaml')
    );
    expect(navAsset.widget_kind).toBe('scenario_walkthrough');
    if (navAsset.widget_kind !== 'scenario_walkthrough') return;
    expect(navAsset.stages).toHaveLength(2);
    expect(navAsset.stages[0].beat_id).toBe('beat_1_glob_vs_grep');
    expect(navAsset.stages[0].title).toMatch(/^Decision 1:/);
    for (const ch of navAsset.stages[0].choices) {
      expect(ch.next_stage_id).toBe(navAsset.stages[1].stage_id);
    }
    expect(navAsset.stages[1].beat_id).toBe('beat_4_scoped_bash');
    expect(navAsset.stages[1].title).toBe('Decision 2: Check That the Fix Works');
    expect(navAsset.stages[1].prompt_markdown).toMatch(
      /five places worked out a time without the theater's time zone/i
    );
    expect(runWidgetAssetQaDryRun(navAsset, 'd2').ok).toBe(true);

    // #172 finished_example on 2.3.1 config inspector preserved untouched
    const mcpInspector = WidgetAssetSchema.parse(
      readYamlFile('assets/domain-2/asset_d2_t3_l1_mcp_config_inspector.yaml')
    );
    expect(mcpInspector.widget_kind).toBe('config_inspector');
    if (mcpInspector.widget_kind === 'config_inspector') {
      expect(mcpInspector.finished_example).toBeDefined();
    }
  });

  it('verifies all 9 corrected statements across 2.4.1, 2.3.1, and 2.3.2 plus Step titles, word limits, zero spoilers, and checked_facts', () => {
    const l241 = LessonSchema.parse(readYamlFile('lessons/domain-2/topic-2-4-lesson-1.yaml'));
    const l231 = LessonSchema.parse(readYamlFile('lessons/domain-2/topic-2-3-lesson-1.yaml'));
    const l232 = LessonSchema.parse(readYamlFile('lessons/domain-2/topic-2-3-lesson-2.yaml'));

    // Exact preserved Step titles in 2.4.1, 2.3.1, 2.3.2
    expect(l241.teaching_beats.map((b) => b.learner?.title)).toEqual([
      'Use Glob for file names, Grep for file contents',
      'Read small line ranges, not whole giant files',
      'Use Edit for small fixes; add context if it repeats',
      'Save Bash for running tests, builds, and git',
    ]);
    expect(l231.teaching_beats.map((b) => b.learner?.title)).toEqual([
      'Choose .mcp.json or ~/.claude.json by scope',
      'Keep secrets out of .mcp.json with ${VAR}',
      'Pick one clean transport per MCP server',
      'Use trusted servers and keep the list lean',
    ]);
    expect(l232.teaching_beats.map((b) => b.learner?.title)).toEqual([
      'Resources share read-only context; tools take actions',
      'List lightweight URIs first, read content on demand',
      'Use URI templates when a catalog is huge',
      'Pair Resources for lookup with Tools for execution',
    ]);

    // Word limits: every Step explain 60–120 words; new 2.4.1 Step 1/2/3 try_it <= 30 words
    for (const lesson of [l241, l231, l232]) {
      expect(lesson.checked_facts).toHaveLength(3);
      for (const beat of lesson.teaching_beats) {
        const l = beat.learner!;
        const explainWords = l.explain.trim().split(/\s+/).filter(Boolean).length;
        expect(explainWords, `${lesson.lesson_id}/${beat.beat_id} explain`).toBeGreaterThanOrEqual(60);
        expect(explainWords, `${lesson.lesson_id}/${beat.beat_id} explain`).toBeLessThanOrEqual(120);
        expect(l.starters).toHaveLength(3);
        assertNoForbiddenCopy(
          [l.title, l.explain, l.try_it, l.opener, ...l.starters],
          `${lesson.lesson_id}/${beat.beat_id}`
        );
      }
    }
    for (const idx of [0, 1, 2]) {
      const tryWords = l241.teaching_beats[idx].learner!.try_it
        .trim()
        .split(/\s+/)
        .filter(Boolean).length;
      expect(tryWords, `2.4.1 step ${idx + 1} try_it=${tryWords}w`).toBeLessThanOrEqual(30);
    }

    // 2.4.1 Step 1 & Step 4 walkthrough references
    expect(l241.teaching_beats[0].learner!.try_it).toMatch(/Leave Decision 2 for Step 4\.$/);
    expect(l241.teaching_beats[3].learner!.try_it).toContain('Decision 2');
    expect(l241.teaching_beats[3].learner!.try_it).not.toContain('Decision 3');
    expect(l241.teaching_beats[3].learner!.opener).toContain('Decision 2');

    // 2.4.1 Step 2 text requirements + anti-spoiler
    const s2Explain = l241.teaching_beats[1].learner!.explain;
    expect(s2Explain).toContain('90,000');
    expect(s2Explain).toContain('`sendReceipt`');
    expect(s2Explain).toContain('`offset`');
    expect(s2Explain).toContain('`limit`');
    expect(s2Explain).toMatch(/wrapper module/i);
    expect(s2Explain).toMatch(/short file whole/i);
    expect(s2Explain).toMatch(/import path/i);
    expect(s2Explain).toMatch(/PHP.*facade.*class alias/i);
    expect(s2Explain).not.toMatch(/mailReceipt|1,800|email template|note every new name/i);

    // 2.4.1 Step 3 text requirements + anti-spoiler
    const s3Explain = l241.teaching_beats[2].learner!.explain;
    expect(s3Explain).toContain(
      "The exam guide says: if `Edit` fails because the text isn't unique, use `Read`, then `Write`. Today the docs advise a longer text or `replace_all`. In the exam, answer as the guide does."
    );
    expect(s3Explain).toMatch(/tabs or spaces may differ.*`Read` the line and copy it/i);
    expect(s3Explain).not.toMatch(/two lines above|comment at the top|five cafés/i);

    // Row 1: 2.4.1 Step 1
    const s1Explain = l241.teaching_beats[0].learner!.explain;
    expect(s1Explain).toMatch(/exam guide says:.*`Grep` for contents.*`Glob` for paths/i);
    expect(s1Explain).toMatch(/off by default on macOS, Linux/i);
    expect(s1Explain).toMatch(/In the exam, choose/i);

    // Row 2: 2.4.1 Decision 1
    const navAsset = WidgetAssetSchema.parse(
      readYamlFile('assets/domain-2/asset_d2_t4_l1_nav_walkthrough.yaml')
    );
    if (navAsset.widget_kind === 'scenario_walkthrough') {
      const grepChoice = navAsset.stages[0].choices.find((c) => c.choice_id === 'ch_s1_grep_symbol')!;
      expect(grepChoice.consequence_markdown).toMatch(
        /`Grep` gives line numbers only in `content` mode/i
      );
    }

    // Row 3: 2.4.1 Step 4 text
    const s4Explain = l241.teaching_beats[3].learner!.explain;
    expect(s4Explain).toMatch(/`Read\(\.\.\.\)` and `Edit\(\.\.\.\)` are permission rules/i);
    expect(s4Explain).toMatch(/Reading in the project needs no permission, so allowing it limits nothing/i);
    expect(s4Explain).toMatch(/deny rule.*`Read\(secrets\/\*\*\)`/i);

    // Row 4: 2.4.1 Quiz 3
    const q241_3 = WidgetAssetSchema.parse(readYamlFile('assets/domain-2/asset_d2_t4_l1_quiz_3.yaml'));
    expect(q241_3.widget_kind).toBe('concept_check');
    if (q241_3.widget_kind === 'concept_check') {
      const opt1 = q241_3.options.find((o) => o.option_id === 'opt_gkgg8kw5')!;
      const opt2 = q241_3.options.find((o) => o.option_id === 'opt_9wd944gc')!;
      expect(opt1.label).toContain('only the tools `Read`, `Grep`, and `Glob`');
      expect(opt2.label).toContain('only the tools `Read`, `Grep`, and `Glob`');
      expect(opt1.label).not.toContain('Read(');
      expect(opt2.label).not.toContain('Read(');
      for (const rationale of Object.values(q241_3.server_only.per_option_rationales)) {
        expect(rationale).toContain('only the tools `Read`, `Grep`, and `Glob`');
      }
      expect(q241_3.server_only.explanation_summary).toContain(
        'only the tools `Read`, `Grep`, and `Glob`'
      );
    }

    // Row 5: 2.3.1 Step 1
    const s231_1 = l231.teaching_beats[0].learner!.explain;
    expect(s231_1).toMatch(/exam guide says: `\.mcp\.json` for the team, your own `~\/\.claude\.json` for you/i);
    expect(s231_1).toMatch(/Today your `~\/\.claude\.json` has two scopes, \*\*local\*\* and \*\*user\*\*/i);

    // Row 6: 2.3.1 Step 4
    const s231_4 = l231.teaching_beats[3].learner!.explain;
    expect(s231_4).toMatch(/exam guide says: all servers' tools are discovered on connection and available together/i);
    expect(s231_4).toMatch(/Today full definitions load only when needed/i);
    expect(s231_4).toMatch(/`\/mcp` switches servers off/i);
    expect(s231_4).toMatch(/`get_open_orders` instead of a tool for any query/i);

    // Row 7: 2.3.1 Quiz 2
    const q231_2 = WidgetAssetSchema.parse(readYamlFile('assets/domain-2/asset_d2_t3_l1_quiz_2.yaml'));
    expect(q231_2.widget_kind).toBe('concept_check');
    if (q231_2.widget_kind === 'concept_check') {
      const serialized = JSON.stringify(q231_2);
      expect(serialized).not.toMatch(/invalid dual-transport entry/i);
      expect(q231_2.server_only.explanation_summary).toMatch(
        /Without `"type"`, an entry .* is read as a local program/i
      );
    }

    // Row 8: 2.3.2 Decision 1
    const diag232 = WidgetAssetSchema.parse(
      readYamlFile('assets/domain-2/asset_d2_t3_l2_mcp_primitives_diagram.yaml')
    );
    expect(diag232.widget_kind).toBe('scenario_walkthrough');
    if (diag232.widget_kind === 'scenario_walkthrough') {
      const allTools = diag232.stages[0].choices.find((c) => c.choice_id === 'ch_s1_all_tools')!;
      expect(allTools.consequence_markdown).toMatch(/`tools\/list` is how the app finds tools/i);
      expect(allTools.consequence_markdown).toMatch(/isn't sent on every turn/i);
    }

    // Row 9: 2.3.2 Quiz 1
    const q232_1 = WidgetAssetSchema.parse(readYamlFile('assets/domain-2/asset_d2_t3_l2_quiz_1.yaml'));
    expect(q232_1.widget_kind).toBe('concept_check');
    if (q232_1.widget_kind === 'concept_check') {
      const r = q232_1.server_only.per_option_rationales.opt_gtn3hj3b;
      expect(r).toMatch(/server can send notifications/i);
      expect(r).toMatch(/can't put a Resource into a chat/i);
    }
  });
});

function makeCorpusChunks(): RetrievedChunk[] {
  const chunks: RetrievedChunk[] = [];
  for (const entry of CURATED_CORPUS_MANIFEST) {
    if (entry.kind === 'exam_guide_pdf') continue;
    for (let i = 0; i < 3; i++) {
      const anchor = `sec-${i + 1}`;
      chunks.push({
        id: `${entry.docSlug}#${anchor}#000`,
        score: null,
        chunkText: `${entry.docTitle} section ${i + 1} official reference.`,
        headingPath: `${entry.docTitle} > Section ${i + 1}`,
        sectionKey: `${entry.docSlug}#${anchor}`,
        docSlug: entry.docSlug,
        sourcePortal: entry.sourcePortal,
        examDomains: entry.examDomains,
        taskStatements: entry.taskStatements,
        productArea: entry.productArea,
        scopeStatus: entry.scopeStatus,
        symbols: [],
        citationUrl: `${entry.canonicalUrl}#${anchor}`,
        docTitle: entry.docTitle,
        docVersion: '2026-12-28',
        chunkIndex: 0,
        chunkCount: 1,
      });
    }
  }
  return chunks;
}

async function buildTemp241ReleaseDir(mode: 'old_three_decisions' | 'new_spec4_176'): Promise<{
  dir: string;
  cleanup: () => Promise<void>;
}> {
  const dir = await fsPromises.mkdtemp(path.join(os.tmpdir(), `introspect-t176-${mode}-`));
  await fsPromises.cp(MILESTONE_1_DIR, dir, { recursive: true });

  const realSyllabus = parseYaml(
    await fsPromises.readFile(path.join(REAL_CONTENT_DIR, 'syllabus.yaml'), 'utf8')
  ) as {
    exam_domains: Array<Record<string, unknown>>;
    task_statements: Array<Record<string, unknown>>;
    topics: Array<Record<string, unknown>>;
    out_of_scope_rules: Array<Record<string, unknown>>;
  };

  const fixtureSyllabusPath = path.join(dir, 'syllabus.yaml');
  const fixtureSyllabus = parseYaml(await fsPromises.readFile(fixtureSyllabusPath, 'utf8')) as {
    exam_domains: Array<Record<string, unknown>>;
    task_statements: Array<Record<string, unknown>>;
    topics: Array<Record<string, unknown>>;
    out_of_scope_rules: Array<Record<string, unknown>>;
  };
  fixtureSyllabus.exam_domains.push(
    ...realSyllabus.exam_domains.filter((d) => d.domain_id === 'd2')
  );
  fixtureSyllabus.task_statements.push(
    ...realSyllabus.task_statements.filter((ts) => ts.domain_id === 'd2')
  );
  fixtureSyllabus.topics.push(...realSyllabus.topics.filter((t) => t.domain_id === 'd2'));
  const existingRuleIds = new Set(fixtureSyllabus.out_of_scope_rules.map((r) => String(r.rule_id)));
  for (const rule of realSyllabus.out_of_scope_rules) {
    if (!existingRuleIds.has(String(rule.rule_id))) {
      fixtureSyllabus.out_of_scope_rules.push(rule);
    }
  }
  await fsPromises.writeFile(fixtureSyllabusPath, stringifyYaml(fixtureSyllabus), 'utf8');

  const manifestPath = path.join(dir, 'release-manifest.yaml');
  const manifest = parseYaml(await fsPromises.readFile(manifestPath, 'utf8')) as {
    version_label: string;
    lessons: string[];
    widget_assets: string[];
  };
  manifest.version_label = `t176-${mode}`;

  const destRelLesson = 'lessons/topic-2-4-lesson-1.yaml';
  manifest.lessons.push(destRelLesson);

  const realLesson = parseYaml(
    await fsPromises.readFile(path.join(REAL_CONTENT_DIR, 'lessons/domain-2/topic-2-4-lesson-1.yaml'), 'utf8')
  ) as Record<string, unknown>;

  if (mode === 'new_spec4_176') {
    await fsPromises.writeFile(path.join(dir, destRelLesson), stringifyYaml(realLesson), 'utf8');
    const assetIds = [
      ...((realLesson.widget_asset_ids as string[]) ?? []),
      ...((realLesson.quiz_asset_ids as string[]) ?? []),
    ];
    for (const aid of assetIds) {
      const destRelAsset = `assets/${aid}.yaml`;
      await fsPromises.copyFile(
        path.join(REAL_CONTENT_DIR, `assets/domain-2/${aid}.yaml`),
        path.join(dir, destRelAsset)
      );
      manifest.widget_assets.push(destRelAsset);
    }
  } else {
    // Reconstruct the pre-#176 3-decision walkthrough + concept_check release for migration testing
    const oldLesson = structuredClone(realLesson) as {
      widget_asset_ids: string[];
      quiz_asset_ids: string[];
      teaching_beats: Array<{ beat_id: string; asset_ids: string[] }>;
    };
    oldLesson.widget_asset_ids = ['asset_d2_t4_l1_nav_walkthrough', 'asset_d2_t4_l1_concept_check'];
    oldLesson.teaching_beats[1].asset_ids = ['asset_d2_t4_l1_nav_walkthrough'];
    oldLesson.teaching_beats[2].asset_ids = ['asset_d2_t4_l1_concept_check'];
    await fsPromises.writeFile(path.join(dir, destRelLesson), stringifyYaml(oldLesson), 'utf8');

    const newWalkthrough = parseYaml(
      await fsPromises.readFile(
        path.join(REAL_CONTENT_DIR, 'assets/domain-2/asset_d2_t4_l1_nav_walkthrough.yaml'),
        'utf8'
      )
    ) as { stages: Array<Record<string, unknown>> };
    const oldStage1 = structuredClone(newWalkthrough.stages[0]) as {
      choices: Array<{ next_stage_id: string | null }>;
    };
    for (const c of oldStage1.choices) c.next_stage_id = 'stage_2_inspect_context';
    const oldStage2 = {
      stage_id: 'stage_2_inspect_context',
      beat_id: 'beat_2_incremental_read',
      title: 'Decision 2: Read Before Editing',
      prompt_markdown: 'Legacy Decision 2 prompt for migration test.',
      choices: [
        {
          choice_id: 'ch_s2_legacy_a',
          label: 'Read the whole file first',
          consequence_markdown: 'Reads all 140 lines of the file.',
          tradeoff_note: 'Best choice for a short file changed in five places.',
          risk_level: 'low',
          next_stage_id: 'stage_3_apply_and_verify',
        },
        {
          choice_id: 'ch_s2_legacy_b',
          label: 'Read only lines 25 to 40',
          consequence_markdown: 'Misses four later occurrences.',
          tradeoff_note: 'Too narrow for five call sites.',
          risk_level: 'medium',
          next_stage_id: 'stage_3_apply_and_verify',
        },
      ],
    };
    const oldStage3 = structuredClone(newWalkthrough.stages[1]);
    oldStage3.title = 'Decision 3: Check That the Fix Works';
    const oldWalkthrough = {
      ...newWalkthrough,
      stages: [oldStage1, oldStage2, oldStage3],
    };
    await fsPromises.writeFile(
      path.join(dir, 'assets/asset_d2_t4_l1_nav_walkthrough.yaml'),
      stringifyYaml(oldWalkthrough),
      'utf8'
    );
    manifest.widget_assets.push('assets/asset_d2_t4_l1_nav_walkthrough.yaml');

    const oldConceptCheck = {
      asset_id: 'asset_d2_t4_l1_concept_check',
      lesson_id: 'topic-2-4-lesson-1',
      widget_kind: 'concept_check',
      title: 'Recovering from a Failed Edit',
      check_id: 'chk_d2_t4_l1_legacy',
      check_kind: 'single_choice',
      task_statement_ids: ['2.5'],
      source_refs: [{ ref_type: 'doc_slug', ref_value: 'claude-code/tools-reference', scope_constraint: 'standard' }],
      prompt_markdown: 'Legacy Step 3 check for saved-work migration test.',
      options: [
        { option_id: 'opt_legacy_a', label: 'Read the line and copy the exact text' },
        { option_id: 'opt_legacy_b', label: 'Overwrite the whole file with Write' },
      ],
      server_only: {
        correct_option_ids: ['opt_legacy_a'],
        per_option_rationales: {
          opt_legacy_a: 'Reading shows the exact spacing so Edit matches.',
          opt_legacy_b: 'Overwriting risks dropping unrelated lines.',
        },
        explanation_summary: 'Read the exact line before retrying Edit.',
        grading_source_refs: [
          { ref_type: 'doc_slug', ref_value: 'claude-code/tools-reference', scope_constraint: 'standard' },
        ],
      },
    };
    await fsPromises.writeFile(
      path.join(dir, 'assets/asset_d2_t4_l1_concept_check.yaml'),
      stringifyYaml(oldConceptCheck),
      'utf8'
    );
    manifest.widget_assets.push('assets/asset_d2_t4_l1_concept_check.yaml');

    for (const qid of oldLesson.quiz_asset_ids) {
      const destRelAsset = `assets/${qid}.yaml`;
      await fsPromises.copyFile(
        path.join(REAL_CONTENT_DIR, `assets/domain-2/${qid}.yaml`),
        path.join(dir, destRelAsset)
      );
      manifest.widget_assets.push(destRelAsset);
    }
  }

  await fsPromises.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

  const loadedPre = await loadContentRelease({ dir, requireApprovals: false });
  const approvalsPath = path.join(dir, 'approvals.yaml');
  const approvals = parseYaml(await fsPromises.readFile(approvalsPath, 'utf8')) as {
    schema_version: 1;
    approvals: Array<Record<string, unknown>>;
  };
  const bundle = loadedPre.lessons.find((b) => b.lesson.lesson_id === 'topic-2-4-lesson-1')!;
  const sha = computeLessonBundleSha256(
    bundle.lesson as Record<string, unknown>,
    bundle.assets.map((a) => a.asset)
  );
  approvals.approvals.push({
    target_type: 'lesson',
    target_id: 'topic-2-4-lesson-1',
    content_sha256: sha,
    approved_by: 'test-reviewer@introspect.test',
    approved_at: '2026-12-28T06:00:00Z',
    adjudications: [],
  });
  await fsPromises.writeFile(approvalsPath, stringifyYaml(approvals), 'utf8');

  return {
    dir,
    cleanup: () => fsPromises.rm(dir, { recursive: true, force: true }),
  };
}

describe('Ticket #176 — Saved work migration from old 3-decision 2.4.1 release', () => {
  let db: IsolatedTestDatabase;
  let oldRelease: { dir: string; cleanup: () => Promise<void> };
  let newRelease: { dir: string; cleanup: () => Promise<void> };
  const lithosSpy = vi.fn(() => {
    throw new Error('LithosAI must not be called during session open or migration');
  });
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t176_saved_work');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    await runMigrations({ connectionString: db.connectionString });

    oldRelease = await buildTemp241ReleaseDir('old_three_decisions');
    newRelease = await buildTemp241ReleaseDir('new_spec4_176');

    await publishRelease({
      dir: oldRelease.dir,
      releaseId: 'rel-t176-old',
      namespace: 'ns-t176',
      actor: 't176-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t176-old',
      namespace: 'ns-t176',
      actor: 't176-test',
      databaseUrl: db.connectionString,
    });

    setPineconeAdapter(createInMemoryPineconeAdapter(makeCorpusChunks(), { namespace: 'ns-t176' }));
    setLithosAdapter({ fetch: lithosSpy as unknown as typeof fetch });
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    if (oldRelease) await oldRelease.cleanup();
    if (newRelease) await newRelease.cleanup();
    await db.drop();
  });

  it('reopens saved work from the old 3-decision release without error, keeps finished Steps finished, retires concept_check, and opens both new labs cleanly', async () => {
    await upsertLearnerByWorkOsUserId('wos_t176_mig', 't176-mig@example.com');
    const token = mintTestSessionToken({
      workosUserId: 'wos_t176_mig',
      email: 't176-mig@example.com',
    });
    const cookie = `${TEST_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;

    // 1. Open Lesson 2.4.1 on the OLD 3-decision release, commit Decisions 1 & 2 on the old walkthrough,
    //    and finish Steps 1 & 2 (leaving the learner on Step 3 with completedBeats = [0, 1]).
    const openOldRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-2-4-lesson-1`, {
        headers: { Cookie: cookie },
      })
    );
    expect(openOldRes.status).toBe(200);
    const oldSession = (await openOldRes.json()) as SessionStateResponse;
    expect(oldSession.widgetErrors ?? []).toEqual([]);

    const oldNavSurface = oldSession.surfaces.find(
      (s) => s.assetId === 'asset_d2_t4_l1_nav_walkthrough'
    );
    expect(oldNavSurface).toBeDefined();

    // Commit old Decision 1 -> advances old walkthrough to Decision 2 (stage_2_inspect_context)
    const commit1Res = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: oldSession.sessionId,
          surfaceId: oldNavSurface!.surfaceId,
          submissionId: 'sub_t176_old_d1',
          fn: 'commitScenarioStage',
          args: { stageId: 'stage_1_locate_symbol', choiceId: 'ch_s1_grep_symbol' },
        }),
      })
    );
    expect(commit1Res.status).toBe(200);

    // Finish Step 1 -> moves to Step 2 with completedBeats = [0]
    const adv1Res = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: oldSession.sessionId, action: 'advance_beat' }),
      })
    );
    expect(adv1Res.status).toBe(200);

    // Commit old Decision 2 on the old 3-stage walkthrough
    const commit2Res = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: oldSession.sessionId,
          surfaceId: oldNavSurface!.surfaceId,
          submissionId: 'sub_t176_old_d2',
          fn: 'commitScenarioStage',
          args: { stageId: 'stage_2_inspect_context', choiceId: 'ch_s2_legacy_a' },
        }),
      })
    );
    expect(commit2Res.status).toBe(200);

    // Finish Step 2 -> moves to Step 3 (opens old concept_check) with completedBeats = [0, 1]
    const adv2Res = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: oldSession.sessionId, action: 'advance_beat' }),
      })
    );
    expect(adv2Res.status).toBe(200);

    // 2. Publish and activate the NEW #176 release
    await publishRelease({
      dir: newRelease.dir,
      releaseId: 'rel-t176-new',
      namespace: 'ns-t176',
      actor: 't176-test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t176-new',
      namespace: 'ns-t176',
      actor: 't176-test',
      databaseUrl: db.connectionString,
    });

    // 3. Reopen the SAME saved session on the new release
    const reopenRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-2-4-lesson-1`, {
        headers: { Cookie: cookie },
      })
    );
    expect(reopenRes.status).toBe(200);
    const migrated = (await reopenRes.json()) as SessionStateResponse;

    expect(migrated.sessionId).toBe(oldSession.sessionId);
    expect(migrated.widgetErrors ?? []).toEqual([]);
    // Finished Steps 1 & 2 (indices 0 & 1) stay finished!
    expect(migrated.progress?.completedBeats).toEqual([0, 1]);
    // Retired concept_check is gone
    expect(migrated.surfaces.some((s) => s.assetId === 'asset_d2_t4_l1_concept_check')).toBe(false);
    // Current Step (index 2, Step 3) opens the new change_a_fact lab cleanly
    expect(migrated.surfaces.some((s) => s.assetId === CAFE_HOURS_ASSET_ID)).toBe(true);

    // Step 2 opens the new guess_and_run lab cleanly
    const step2Res = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: migrated.sessionId,
          action: 'go_to_beat',
          beatIndex: 1,
        }),
      })
    );
    expect(step2Res.status).toBe(200);
    const step2State = (await step2Res.json()) as {
      surfaces?: SessionStateResponse['surfaces'];
      widgetErrors?: SessionStateResponse['widgetErrors'];
    };
    expect(step2State.widgetErrors ?? []).toEqual([]);
    expect((step2State.surfaces ?? []).some((s) => s.assetId === FOLLOW_NAME_ASSET_ID)).toBe(true);

    // Step 4 opens the updated 2-stage walkthrough cleanly
    const step4Res = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: { Cookie: cookie, Origin: APP_ORIGIN, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: migrated.sessionId,
          action: 'go_to_beat',
          beatIndex: 3,
        }),
      })
    );
    expect(step4Res.status).toBe(200);
    const step4State = (await step4Res.json()) as {
      surfaces?: SessionStateResponse['surfaces'];
      widgetErrors?: SessionStateResponse['widgetErrors'];
    };
    expect(step4State.widgetErrors ?? []).toEqual([]);
    expect(
      (step4State.surfaces ?? []).some((s) => s.assetId === 'asset_d2_t4_l1_nav_walkthrough')
    ).toBe(true);
    expect(lithosSpy).not.toHaveBeenCalled();
  });
});
