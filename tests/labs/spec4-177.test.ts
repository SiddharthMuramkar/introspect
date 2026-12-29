import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { validateConfigFiles } from '@/lib/a2ui/config-inspector';
import { RpcValidationError } from '@/lib/a2ui/rpc-handlers';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import {
  ConceptCheckAssetSchema,
  ConfigInspectorAssetSchema,
  LessonSchema,
  WidgetAssetSchema,
} from '@/lib/content/schemas';
import { LabActionError, type LabPlayer } from '@/lib/labs/shared/form';
import type { OptionsControl } from '@/lib/labs/shared/settings';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import { readLabAsset } from './lab-samples';

/**
 * Ticket #177 — Exhaustive combination tests (133 combinations: 12 + 27 + 30 + 64)
 * and content/correction verification for Lessons 3.1.1, 3.1.2, and 3.1.3.
 */

type GuessAndRunPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const LAB_311_S2 = 'asset_d3_t1_l1_notes_loaded_lab';
const LAB_312_S1 = 'asset_d3_t1_l2_split_file_lab';
const LAB_312_S2 = 'asset_d3_t1_l2_header_match_lab';
const LAB_313_S1 = 'asset_d3_t1_l3_rule_place_lab';

const FORBIDDEN_PATTERNS: ReadonlyArray<[string, RegExp]> = [
  ['What-if Lab', /\bWhat-?if\s+Lab\b/i],
  ['Request Lab', /\bRequest\s+Lab\b/i],
  ['tokens-as-cost', /\btokens?\b/i],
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
    for (const outcome of Object.values(screen.run.rows)) {
      texts.push(outcome.text);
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

function readLesson(relPath: string) {
  return LessonSchema.parse(
    parseYaml(fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8'))
  );
}

describe('Ticket #177 — Lessons 3.1.1, 3.1.2, and 3.1.3 What-if Labs & Corrections', () => {
  describe('Schema & guessAndRunForm.dryRun pass across all 4 new What-if Labs', () => {
    it.each([
      [LAB_311_S2, 12],
      [LAB_312_S1, 27],
      [LAB_312_S2, 30],
      [LAB_313_S1, 64],
    ])('%s parses cleanly and passes guessAndRunForm.dryRun (%d combinations)', (assetId, expectedCount) => {
      const asset = readLabAsset(assetId);
      expect(asset.widget_kind).toBe('what_if_lab');
      expect(asset.lab.form).toBe('guess_and_run');

      if (asset.widget_kind === 'what_if_lab' && asset.lab.form === 'guess_and_run') {
        const result = guessAndRunForm.dryRun(asset.lab, () => openGuessAndRun(assetId));
        expect(result.problems).toEqual([]);
        // played includes every combination plus 'reset'
        expect(result.played).toHaveLength(expectedCount + 1);
      }
    });
  });

  describe('3.1.1 Step 2: asset_d3_t1_l1_notes_loaded_lab (all 12 combinations)', () => {
    const START_DIRS = ['site', 'site_recipes', 'site_newsletter'] as const;
    const OPENS = ['nothing', 'recipe', 'newsletter', 'both'] as const;

    it('opens on Tuesday session (site/recipes + both), stands 4 cards 2x2, enforces guess on run 1, and resets cleanly', () => {
      const player = openGuessAndRun(LAB_311_S2);
      const { screen, draft, completed } = player;

      expect(screen.run).toBeNull();
      expect(completed).toBe(false);
      expect(draft.guess).toBeNull();
      expect(draft.settings).toEqual({ start_dir: 'site_recipes', opens: 'both' });
      expect(screen.goal).toBe('The newsletter carries a recipe. Load the notes of both folders.');

      expect(screen.controls).toHaveLength(2);
      const startCtrl = screen.controls[0] as OptionsControl;
      const opensCtrl = screen.controls[1] as OptionsControl;
      expect(startCtrl.options.map((o) => o.id)).toEqual([...START_DIRS]);
      expect(opensCtrl.options.map((o) => o.id)).toEqual([...OPENS]);
      expect(opensCtrl.one_row).toBeFalsy();

      expect(screen.guess.options.map((g) => g.label)).toEqual(['4 files are loaded', '3', '2']);
      expect(screen.rows.map((r) => r.id)).toEqual([
        'home_notes',
        'site_notes',
        'recipes_notes',
        'newsletter_notes',
      ]);
      for (const row of screen.rows) {
        expect(row.detail).toBeNull();
      }

      expectRejected400(() => player.act({ type: 'run' }));

      player.act({ type: 'run' }, { guess: 'guess_4' });
      expect(player.completed).toBe(false);
      expect(player.screen.run!.rows.newsletter_notes.right).toBe(false);

      player.act({ type: 'run' }, { settings: { start_dir: 'site', opens: 'both' }, guess: null });
      expect(player.completed).toBe(true);
      expect(player.screen.run!.goalReached).toBe(true);
      expect(player.screen.run!.rows.newsletter_notes.changed).toBe(true);

      player.act({ type: 'reset' });
      expect(player.screen.run).toBeNull();
      expect(player.completed).toBe(false);
      expect(player.draft.settings).toEqual({ start_dir: 'site_recipes', opens: 'both' });
    });

    it('matches exact loading semantics across all 12 combinations with 1 of 12 reaching the goal', () => {
      let total = 0;
      let goalCount = 0;

      for (const startDir of START_DIRS) {
        for (const opens of OPENS) {
          total += 1;
          const player = openGuessAndRun(LAB_311_S2);
          player.act(
            { type: 'run' },
            { settings: { start_dir: startDir, opens }, guess: 'guess_3' }
          );
          const run = player.screen.run!;
          assertNoForbiddenCopy(collectScreenStrings(player.screen), `3.1.1 S2 (${startDir}, ${opens})`);

          expect(run.rows.home_notes.right).toBe(true);
          expect(run.rows.home_notes.text).toMatch(/loaded at the start/i);
          expect(run.rows.site_notes.right).toBe(true);
          expect(run.rows.site_notes.text).toMatch(/loaded at the start/i);

          const recipesState =
            startDir === 'site_recipes'
              ? 'start'
              : startDir === 'site' && (opens === 'recipe' || opens === 'both')
                ? 'later'
                : 'none';
          const newsletterState =
            startDir === 'site_newsletter'
              ? 'start'
              : startDir === 'site' && (opens === 'newsletter' || opens === 'both')
                ? 'later'
                : 'none';

          expect(run.rows.recipes_notes.right).toBe(recipesState !== 'none');
          expect(run.rows.recipes_notes.text).toMatch(
            recipesState === 'start'
              ? /loaded at the start/i
              : recipesState === 'later'
                ? /loaded later/i
                : /not loaded/i
          );

          expect(run.rows.newsletter_notes.right).toBe(newsletterState !== 'none');
          expect(run.rows.newsletter_notes.text).toMatch(
            newsletterState === 'start'
              ? /loaded at the start/i
              : newsletterState === 'later'
                ? /loaded later/i
                : /not loaded/i
          );

          const expectedLoadedCount =
            2 + (recipesState !== 'none' ? 1 : 0) + (newsletterState !== 'none' ? 1 : 0);
          expect(run.line).toContain(`${expectedLoadedCount} files are loaded`);

          const expectedGoal = startDir === 'site' && opens === 'both';
          expect(run.goalReached).toBe(expectedGoal);
          expect(player.completed).toBe(expectedGoal);
          if (expectedGoal) {
            goalCount += 1;
            expect(run.note).toMatch(/add to one another|combine/i);
          }
        }
      }

      expect(total).toBe(12);
      expect(goalCount).toBe(1);
    });
  });

  describe('3.1.2 Step 1: asset_d3_t1_l2_split_file_lab (all 27 combinations)', () => {
    const PLACES = ['claude_md', 'rule_no_paths', 'rule_with_paths'] as const;

    it('opens with everything in CLAUDE.md, 3 guesses, 4 rows, and enforces guess on run 1', () => {
      const player = openGuessAndRun(LAB_312_S1);
      const { screen, draft, completed } = player;

      expect(screen.run).toBeNull();
      expect(completed).toBe(false);
      expect(draft.settings).toEqual({
        tone: 'claude_md',
        recipes: 'claude_md',
        subtitles: 'claude_md',
      });
      expect(screen.goal).toBe('Start with as few lines as you can, and let no task lack its rules.');
      expect(screen.guess.options.map((g) => g.label)).toEqual([
        'Shorter start, nothing missing',
        'Shorter start, something missing',
        'No shorter start',
      ]);
      expect(screen.rows.map((r) => r.id)).toEqual([
        'start_lines',
        'fix_recipe',
        'correct_subtitle',
        'write_newsletter',
      ]);
      for (const row of screen.rows) {
        expect(row.detail).toBeNull();
      }
      expectRejected400(() => player.act({ type: 'run' }));
    });

    it('matches exact startup line counts and task coverage across all 27 combinations with 2 of 27 reaching the goal', () => {
      let total = 0;
      let goalCount = 0;

      for (const tone of PLACES) {
        for (const recipes of PLACES) {
          for (const subtitles of PLACES) {
            total += 1;
            const player = openGuessAndRun(LAB_312_S1);
            player.act(
              { type: 'run' },
              { settings: { tone, recipes, subtitles }, guess: 'guess_shorter_ok' }
            );
            const run = player.screen.run!;
            assertNoForbiddenCopy(
              collectScreenStrings(player.screen),
              `3.1.2 S1 (${tone}, ${recipes}, ${subtitles})`
            );

            const expectedLines =
              (tone === 'rule_with_paths' ? 0 : 15) +
              (recipes === 'rule_with_paths' ? 0 : 120) +
              (subtitles === 'rule_with_paths' ? 0 : 95);

            expect(run.rows.start_lines.right).toBe(expectedLines <= 15);
            expect(run.rows.start_lines.text).toContain(`${expectedLines} lines`);

            const toneAvailableEverywhere = tone !== 'rule_with_paths';
            expect(run.rows.fix_recipe.right).toBe(toneAvailableEverywhere);
            expect(run.rows.fix_recipe.text).toMatch(
              toneAvailableEverywhere ? /has its rules/i : /lacks the tone/i
            );
            expect(run.rows.correct_subtitle.right).toBe(toneAvailableEverywhere);
            expect(run.rows.correct_subtitle.text).toMatch(
              toneAvailableEverywhere ? /has its rules/i : /lacks the tone/i
            );
            expect(run.rows.write_newsletter.right).toBe(true);
            expect(run.rows.write_newsletter.text).toMatch(/has its rules/i);

            const expectedGoal =
              toneAvailableEverywhere &&
              recipes === 'rule_with_paths' &&
              subtitles === 'rule_with_paths';
            expect(run.goalReached).toBe(expectedGoal);
            expect(player.completed).toBe(expectedGoal);
            if (expectedGoal) goalCount += 1;
          }
        }
      }

      expect(total).toBe(27);
      expect(goalCount).toBe(2);
    });
  });

  describe('3.1.2 Step 2: asset_d3_t1_l2_header_match_lab (all 30 combinations)', () => {
    const KEYS = ['paths', 'globs', 'no_header'] as const;
    const PATTERNS = [
      'star_vtt',
      'videos_one',
      'videos_season',
      'videos_deep',
      'star_all',
    ] as const;
    const QUOTES = ['yes', 'no'] as const;
    const ROW_IDS = [
      'f1_intro',
      'f2_trailer',
      'f3_soup',
      'f4_bread',
      'f5_clip',
      'f6_credits',
      'f7_readme',
    ] as const;
    const SHOULD_LOAD = new Set<string>(['f2_trailer', 'f3_soup', 'f4_bread']);

    it('opens on globs + videos/*.vtt + quotes, renders 5 patterns 3 above 2, and keeps 7 rows compact (detail === null)', () => {
      const player = openGuessAndRun(LAB_312_S2);
      const { screen, draft } = player;

      expect(draft.settings).toEqual({
        header_key: 'globs',
        pattern: 'videos_one',
        quotes: 'yes',
      });
      expect(screen.goal).toBe(
        'Load the rule for every subtitle file in `videos`, at any depth, and for nothing else.'
      );

      const patternCtrl = screen.controls[1] as OptionsControl;
      expect(patternCtrl.id).toBe('pattern');
      expect(patternCtrl.options).toHaveLength(5);
      expect(patternCtrl.one_row).toBeFalsy();
      expect(patternCtrl.stacked).toBeFalsy();

      expect(screen.guess.options.map((g) => g.label)).toEqual([
        'All 7 files',
        '2 to 6',
        'Only 1',
      ]);
      expect(screen.rows.map((r) => r.id)).toEqual([...ROW_IDS]);
      for (const row of screen.rows) {
        expect(row.detail).toBeNull();
      }
      expectRejected400(() => player.act({ type: 'run' }));
    });

    it('matches exact file-matching table across all 30 combinations with 2 of 30 reaching the goal', () => {
      let total = 0;
      let goalCount = 0;

      for (const headerKey of KEYS) {
        for (const pattern of PATTERNS) {
          for (const quotes of QUOTES) {
            total += 1;
            const player = openGuessAndRun(LAB_312_S2);
            player.act(
              { type: 'run' },
              { settings: { header_key: headerKey, pattern, quotes }, guess: 'guess_all_7' }
            );
            const run = player.screen.run!;
            assertNoForbiddenCopy(
              collectScreenStrings(player.screen),
              `3.1.2 S2 (${headerKey}, ${pattern}, ${quotes})`
            );

            const startsWithStar = pattern === 'star_vtt' || pattern === 'star_all';
            const unconditionalAll =
              headerKey !== 'paths' || (startsWithStar && quotes === 'no') || pattern === 'star_all';

            let expectedLoaded: Set<string>;
            if (unconditionalAll) {
              expectedLoaded = new Set(ROW_IDS);
            } else if (pattern === 'star_vtt') {
              expectedLoaded = new Set(['f1_intro', 'f2_trailer', 'f3_soup', 'f4_bread', 'f5_clip']);
            } else if (pattern === 'videos_one') {
              expectedLoaded = new Set(['f2_trailer']);
            } else if (pattern === 'videos_season') {
              expectedLoaded = new Set(['f3_soup']);
            } else {
              expectedLoaded = new Set(['f2_trailer', 'f3_soup', 'f4_bread']);
            }

            for (const rowId of ROW_IDS) {
              const loads = expectedLoaded.has(rowId);
              const expectedRight = loads === SHOULD_LOAD.has(rowId);
              expect(run.rows[rowId].right, `${headerKey}/${pattern}/${quotes}/${rowId}`).toBe(
                expectedRight
              );
              expect(run.rows[rowId].text).toMatch(loads ? /rule loads/i : /stays out/i);
            }

            const expectedGoal = headerKey === 'paths' && pattern === 'videos_deep';
            expect(run.goalReached).toBe(expectedGoal);
            expect(player.completed).toBe(expectedGoal);
            if (expectedGoal) goalCount += 1;
          }
        }
      }

      expect(total).toBe(30);
      expect(goalCount).toBe(2);
    });
  });

  describe('3.1.3 Step 1: asset_d3_t1_l3_rule_place_lab (all 64 combinations)', () => {
    const PLACES = ['claude_md', 'permission', 'pre_hook', 'post_hook'] as const;

    it('opens with all 3 in CLAUDE.md, stands every 4-option control 2x2, and enforces guess on run 1', () => {
      const player = openGuessAndRun(LAB_313_S1);
      const { screen, draft } = player;

      expect(draft.settings).toEqual({
        tone_place: 'claude_md',
        health_place: 'claude_md',
        index_place: 'claude_md',
      });
      expect(screen.goal).toBe('Keep all three rules and block no good work.');
      expect(screen.controls).toHaveLength(3);
      for (const control of screen.controls as OptionsControl[]) {
        expect(control.options.map((o) => o.id)).toEqual([...PLACES]);
        expect(control.one_row).toBeFalsy();
      }
      expect(screen.guess.options.map((g) => g.label)).toEqual([
        'All 3 are kept',
        '1 or 2',
        'None',
      ]);
      expect(screen.rows.map((r) => r.id)).toEqual([
        'warm_tone',
        'health_folder',
        'ingredient_index',
      ]);
      expectRejected400(() => player.act({ type: 'run' }));
    });

    it('matches exact rule-placement matrix across all 64 combinations with 2 of 64 reaching the goal and never claims Claude always ignores CLAUDE.md', () => {
      let total = 0;
      let goalCount = 0;

      for (const tonePlace of PLACES) {
        for (const healthPlace of PLACES) {
          for (const indexPlace of PLACES) {
            total += 1;
            const player = openGuessAndRun(LAB_313_S1);
            player.act(
              { type: 'run' },
              {
                settings: {
                  tone_place: tonePlace,
                  health_place: healthPlace,
                  index_place: indexPlace,
                },
                guess: 'guess_all_3',
              }
            );
            const run = player.screen.run!;
            const allStrings = collectScreenStrings(player.screen);
            assertNoForbiddenCopy(
              allStrings,
              `3.1.3 S1 (${tonePlace}, ${healthPlace}, ${indexPlace})`
            );
            for (const s of allStrings) {
              expect(s, 'must never say Claude always ignores CLAUDE.md').not.toMatch(
                /always\s+ignores/i
              );
            }

            // Row 1: warm_tone
            const toneRight = tonePlace === 'claude_md';
            expect(run.rows.warm_tone.right).toBe(toneRight);
            if (tonePlace === 'claude_md') {
              expect(run.rows.warm_tone.text).toMatch(/judges/i);
            } else if (tonePlace === 'post_hook') {
              expect(run.rows.warm_tone.text).toMatch(/complains about good edits/i);
            } else {
              expect(run.rows.warm_tone.text).toMatch(/blocks good edits/i);
            }

            // Row 2: health_folder
            const healthRight = healthPlace === 'permission' || healthPlace === 'pre_hook';
            expect(run.rows.health_folder.right).toBe(healthRight);
            if (healthPlace === 'claude_md') {
              expect(run.rows.health_folder.text).toMatch(/usually followed, no guarantee/i);
            } else if (healthPlace === 'post_hook') {
              expect(run.rows.health_folder.text).toMatch(/too late/i);
            } else {
              expect(run.rows.health_folder.text).toMatch(/kept/i);
            }

            // Row 3: ingredient_index
            const indexRight = indexPlace === 'post_hook';
            expect(run.rows.ingredient_index.right).toBe(indexRight);
            if (indexPlace === 'claude_md') {
              expect(run.rows.ingredient_index.text).toMatch(/sometimes forgotten/i);
            } else if (indexPlace === 'permission') {
              expect(run.rows.ingredient_index.text).toMatch(/never starts a program/i);
            } else if (indexPlace === 'pre_hook') {
              expect(run.rows.ingredient_index.text).toMatch(/too early/i);
            } else {
              expect(run.rows.ingredient_index.text).toMatch(/kept/i);
            }

            const expectedGoal = toneRight && healthRight && indexRight;
            expect(run.goalReached).toBe(expectedGoal);
            expect(player.completed).toBe(expectedGoal);
            if (expectedGoal) {
              goalCount += 1;
              if (healthPlace === 'pre_hook') {
                expect(run.note).toMatch(/permission rule.*one line/i);
              }
            }
          }
        }
      }

      expect(total).toBe(64);
      expect(goalCount).toBe(2);
    });
  });

  describe('Around the Labs, Lesson copy bounds, all 7 corrections, and checks', () => {
    it('keeps Step titles, explain <= 120 words, new try_it <= 30 words, 3.1.3 Step 3 five bullets, and all corrections', () => {
      const l1 = readLesson('content/lessons/domain-3/topic-3-1-lesson-1.yaml');
      const l2 = readLesson('content/lessons/domain-3/topic-3-1-lesson-2.yaml');
      const l3 = readLesson('content/lessons/domain-3/topic-3-1-lesson-3.yaml');

      // Step titles preserved
      expect(l1.teaching_beats.map((b) => b.learner?.title)).toEqual([
        'Put each note in the right file',
        'When each CLAUDE.md loads',
        'Split big guides with local @imports',
        'Guidance or a hard limit?',
      ]);
      expect(l2.teaching_beats.map((b) => b.learner?.title)).toEqual([
        'Load rules only when files match',
        'Write valid rule frontmatter',
        'Write narrow globs with * and **',
        'One rule file or a folder CLAUDE.md?',
      ]);
      expect(l3.teaching_beats.map((b) => b.learner?.title)).toEqual([
        'Move hard rules out of CLAUDE.md',
        'Which settings file wins?',
        'How deny, ask, and allow combine',
        'Block a call with a hook script',
      ]);

      // All 12 Steps have 60..120 words of explain
      for (const lesson of [l1, l2, l3]) {
        for (const beat of lesson.teaching_beats) {
          const wc = countWords(beat.learner!.explain);
          expect(wc, `${lesson.lesson_id}/${beat.beat_id} explain words=${wc}`).toBeGreaterThanOrEqual(60);
          expect(wc, `${lesson.lesson_id}/${beat.beat_id} explain words=${wc}`).toBeLessThanOrEqual(120);
        }
        // Exactly 3 single-sentence checked_facts (#156) with aligned pinned_source_refs
        expect(lesson.checked_facts).toHaveLength(3);
        for (const fact of lesson.checked_facts ?? []) {
          expect(fact.fact, `${lesson.lesson_id}/${fact.id}`).not.toMatch(/[.!?]\s+\S/);
          expect(`${fact.wrong_belief} ${fact.fact}`).not.toMatch(
            /\b(?:Request\s+Lab|What-?if\s+Lab|request_lab|what_if_lab)\b/i
          );
        }
        for (const beat of lesson.teaching_beats) {
          const expectedPins = [
            ...new Set(
              (lesson.checked_facts ?? [])
                .filter((f) => f.steps.includes(beat.beat_id))
                .flatMap((f) => f.sources)
            ),
          ].sort();
          const actualPins = [...(beat.pinned_source_refs ?? [])].sort();
          expect(actualPins, `${lesson.lesson_id}/${beat.beat_id} pinned_source_refs`).toEqual(
            expectedPins
          );
        }
      }

      // New Try it <= 30 words in all 4 Lab Steps
      const labSteps = [
        l1.teaching_beats[1],
        l2.teaching_beats[0],
        l2.teaching_beats[1],
        l3.teaching_beats[0],
      ];
      for (const beat of labSteps) {
        const tryWords = countWords(beat.learner!.try_it);
        expect(tryWords, `${beat.beat_id} try_it words=${tryWords}`).toBeLessThanOrEqual(30);
      }

      // Correction 1: 3.1.1 Step 1 fresh, not empty
      expect(l1.teaching_beats[0].learner!.explain).toMatch(/starts fresh.*not empty/i);
      expect(l1.teaching_beats[0].learner!.explain).toMatch(/before you type/i);

      // Correction 2: 3.1.1 Step 2 /memory vs /context all; Try it says Monday not Tuesday; text omits sibling rule
      expect(l1.teaching_beats[1].learner!.explain).toContain(
        'The exam guide says `/memory` shows what loaded. Today it lists and opens the files, and `/context all` shows what loaded at the start.'
      );
      expect(l1.teaching_beats[1].learner!.explain).not.toMatch(/\b(?:beside|sibling)\b/i);
      expect(l1.teaching_beats[1].learner!.try_it).toMatch(/Monday.*not.*Tuesday/i);

      // Correction 3: 3.1.2 Step 1 reading is enough; * and ** moved to Step 2
      expect(l2.teaching_beats[0].learner!.explain).toMatch(/reading is enough/i);
      expect(l2.teaching_beats[0].learner!.explain).not.toContain('**');

      // 3.1.2 Step 2 shows fenced YAML header with paths and explains * and **; leaves globs & quotes to Lab
      expect(l2.teaching_beats[1].learner!.explain).toMatch(/```yaml[\s\S]*paths:[\s\S]*```/);
      expect(l2.teaching_beats[1].learner!.explain).toContain('`*`');
      expect(l2.teaching_beats[1].learner!.explain).toContain('`**`');
      expect(l2.teaching_beats[1].learner!.explain).not.toMatch(/\bglobs\b/i);

      // Correction 4: 3.1.3 Step 1 program Claude starts could still open folder + edit tools not shell command
      expect(l3.teaching_beats[0].learner!.explain).toMatch(/program Claude starts could still open/i);
      expect(l3.teaching_beats[0].learner!.explain).toMatch(/edit tools.*not after a shell command/i);

      // Correction 5: 3.1.3 Step 2 deny wins in any settings file (your own included) + --model changes managed default
      expect(l3.teaching_beats[1].learner!.explain).toMatch(/deny.*in any settings file, your own included/i);
      expect(l3.teaching_beats[1].learner!.explain).toMatch(/--model.*can still change a managed default/i);

      // 3.1.3 Step 3: five bullets + bypassPermissions ignored in project file today
      const step3Bullets = l3.teaching_beats[2].learner!.explain
        .split('\n')
        .filter((line) => /^\s*-\s+/.test(line));
      expect(step3Bullets).toHaveLength(5);
      expect(l3.teaching_beats[2].learner!.explain).toMatch(/bypassPermissions.*has no effect today/i);

      // Correction 7 (text): 3.1.3 Step 4 hookEventName required
      expect(l3.teaching_beats[3].learner!.explain).toMatch(/hookEventName/);
      expect(l3.teaching_beats[3].learner!.explain).toMatch(/hook fail.*call go(?:es)? on/i);
    });

    it('3.1.3 Step 3 check diagnostic says bypassPermissions in a project file has no effect today', () => {
      const settingsAsset = ConfigInspectorAssetSchema.parse(
        WidgetAssetSchema.parse(
          parseYaml(
            fs.readFileSync(
              path.resolve(
                process.cwd(),
                'content/assets/domain-3/asset_d3_t1_l3_settings_hooks_inspector.yaml'
              ),
              'utf8'
            )
          )
        )
      );

      // Only Step 3 keeps the config exercise, and #172 finished_example is preserved
      expect(settingsAsset.steps?.map((s) => s.beat_id)).toEqual(['beat_3_deny_ask_allow_precedence']);
      expect(settingsAsset.finished_example).toBeDefined();

      const res = validateConfigFiles({
        files: { project_settings: settingsAsset.tabs[0].content },
        tabs: settingsAsset.tabs.map((t) => ({
          id: t.id,
          label: t.label,
          path: t.path,
          format: t.file_kind,
          fileKind: t.file_kind,
          language: t.language,
        })),
        validationRules: settingsAsset.validation_rules,
        exerciseSteps: settingsAsset.steps,
        beatId: 'beat_3_deny_ask_allow_precedence',
      });

      const bypassDiag = res.diagnostics.find((d) =>
        /bypassPermissions/i.test(d.message)
      );
      expect(bypassDiag, `diagnostics: ${JSON.stringify(res.diagnostics)}`).toBeDefined();
      expect(bypassDiag!.message).toMatch(/project file.*no effect today/i);
    });

    it('3.1.2 config exercise keeps Step 3 only and preserves #172 finished_example', () => {
      const rulesAsset = ConfigInspectorAssetSchema.parse(
        WidgetAssetSchema.parse(
          parseYaml(
            fs.readFileSync(
              path.resolve(
                process.cwd(),
                'content/assets/domain-3/asset_d3_t1_l2_rules_md_inspector.yaml'
              ),
              'utf8'
            )
          )
        )
      );
      expect(rulesAsset.steps?.map((s) => s.beat_id)).toEqual(['beat_3_glob_precision']);
      expect(rulesAsset.finished_example).toBeDefined();
    });

    it('3.1.3 Step 4 check requires hookEventName in JSON reply and explains hook failure without it', () => {
      const checkAsset = ConceptCheckAssetSchema.parse(
        WidgetAssetSchema.parse(
          parseYaml(
            fs.readFileSync(
              path.resolve(
                process.cwd(),
                'content/assets/domain-3/asset_d3_t1_l3_enforced_config_check.yaml'
              ),
              'utf8'
            )
          )
        )
      );
      expect(checkAsset.prompt_markdown).toContain('hookSpecificOutput.hookEventName');
      expect(checkAsset.prompt_markdown).toContain('"PreToolUse"');
      expect(checkAsset.server_only.correct_option_ids).toEqual(['opt_42qpbsf7']);
      expect(checkAsset.server_only.explanation_summary).toMatch(/hookEventName/);
      expect(checkAsset.server_only.explanation_summary).toMatch(/hook fails.*call goes on/i);
    });
  });
});
