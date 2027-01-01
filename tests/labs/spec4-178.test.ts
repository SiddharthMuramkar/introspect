import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { validateConfigFiles } from '@/lib/a2ui/config-inspector';
import { decideStoredDraft } from '@/lib/a2ui/draft-sync';
import { RpcValidationError } from '@/lib/a2ui/rpc-handlers';
import { createLabPlayer } from '@/lib/content/qa/rpc-dry-run';
import {
  ConfigInspectorAssetSchema,
  LessonSchema,
  WidgetAssetSchema,
  type LessonDocument,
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
 * Ticket #178 — Exhaustive hand-derived verification for all 90 combinations across the three
 * Domain 3 What-if Labs (3.2.1 Step 2: 18, 3.2.2 Step 3: 48, 3.4.2 Step 2: 24), plus all
 * corrections, word-count rules, spoiler-free copy checks, and saved-work compatibility.
 */

type GuessAndRunPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

const LAB_321 = 'asset_d3_t2_l1_team_menu_lab';
const LAB_322 = 'asset_d3_t2_l2_permissions_lab';
const LAB_342 = 'asset_d3_t4_l2_review_rules_lab';

function loadLesson(relPath: string): LessonDocument {
  const raw = fs.readFileSync(path.resolve(process.cwd(), 'content/lessons', relPath), 'utf8');
  return LessonSchema.parse(parseYaml(raw));
}

function loadAsset(relPath: string) {
  const raw = fs.readFileSync(path.resolve(process.cwd(), 'content/assets', relPath), 'utf8');
  return WidgetAssetSchema.parse(parseYaml(raw));
}

function openGuessAndRun(assetId: string): GuessAndRunPlayer {
  return createLabPlayer(readLabAsset(assetId)) as unknown as GuessAndRunPlayer;
}

function countWords(text: string): number {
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

describe('Ticket #178 — Schema & dryRun validation for all three Domain 3 What-if Labs', () => {
  it.each([
    [LAB_321, 18],
    [LAB_322, 48],
    [LAB_342, 24],
  ])('%s parses with WidgetAssetSchema and passes guessAndRunForm.dryRun (%d combos)', (assetId, expectedCombos) => {
    const asset = readLabAsset(assetId);
    expect(asset.widget_kind).toBe('what_if_lab');
    if (asset.widget_kind !== 'what_if_lab' || asset.lab.form !== 'guess_and_run') {
      throw new Error(`Expected guess_and_run lab for ${assetId}`);
    }
    const dryRunResult = guessAndRunForm.dryRun(asset.lab, () => openGuessAndRun(assetId));
    expect(dryRunResult.problems).toEqual([]);
    expect(dryRunResult.played).toHaveLength(expectedCombos + 1); // all combos + reset
  });
});

describe('Ticket #178 — 3.2.1 Step 2: A command for the team (18 combinations)', () => {
  const TEAM_FILES = ['project_commands', 'project_skills', 'home_folder'] as const;
  const OMAR_HOMES = ['none', 'menu', 'menu_large'] as const;
  const ARG_HINTS = ['yes', 'no'] as const;

  it('opens on home_folder, none, no; requires a guess on Run 1; allows guessless Run 2; resets cleanly', () => {
    const player = openGuessAndRun(LAB_321);
    expect(player.draft.settings).toEqual({
      team_file: 'home_folder',
      omar_home: 'none',
      arg_hint: 'no',
    });
    expect(player.screen.run).toBeNull();
    expect(player.screen.guess.options.map((o) => o.label)).toEqual([
      'All three',
      'Two of them',
      'Only you',
    ]);

    expectRejected400(() => player.act({ type: 'run' }));

    player.act({ type: 'run' }, { guess: 'only_you' });
    expect(player.screen.run?.goalReached).toBe(false);
    expect(player.screen.run?.guessed).toBe('Only you');

    player.act(
      { type: 'run' },
      { settings: { team_file: 'project_skills', omar_home: 'menu_large', arg_hint: 'no' } }
    );
    expect(player.screen.run?.goalReached).toBe(true);
    expect(player.screen.run?.rows.omar.changed).toBe(true);
    expect(player.screen.run?.rows.ci_job.changed).toBe(true);

    player.act({ type: 'reset' });
    expect(player.screen.run).toBeNull();
    expect(player.draft.settings).toEqual({
      team_file: 'home_folder',
      omar_home: 'none',
      arg_hint: 'no',
    });
  });

  it('exhaustively verifies all 18 combinations (exact rows, 4 of 18 goal, and both-folders + argument-hint notes)', () => {
    let total = 0;
    let goalCount = 0;
    let goalNoteCount = 0;
    let hintNoteCount = 0;

    for (const teamFile of TEAM_FILES) {
      for (const omarHome of OMAR_HOMES) {
        for (const argHint of ARG_HINTS) {
          total += 1;
          const player = openGuessAndRun(LAB_321);
          player.act(
            { type: 'run' },
            {
              guess: 'all_three',
              settings: { team_file: teamFile, omar_home: omarHome, arg_hint: argHint },
            }
          );

          const run = player.screen.run!;
          const inProject = teamFile !== 'home_folder';
          const expectedGoal = inProject && omarHome === 'menu_large';
          if (expectedGoal) goalCount += 1;

          expect(run.goalReached, `${teamFile}/${omarHome}/${argHint}`).toBe(expectedGoal);

          // Row: you — always runs team's /menu 12; shows [week] iff argHint === 'yes'
          expect(run.rows.you.right).toBe(true);
          expect(run.rows.you.text).toMatch(/\/menu 12/);
          if (argHint === 'yes') {
            expect(run.rows.you.text).toContain('[week]');
          } else {
            expect(run.rows.you.text).not.toContain('[week]');
          }

          // Row: omar — right iff inProject && menu_large; shows [week] iff inProject && omarHome !== 'menu' && argHint === 'yes'
          expect(run.rows.omar.right).toBe(expectedGoal);
          const omarSeesHint = inProject && omarHome !== 'menu' && argHint === 'yes';
          if (omarSeesHint) {
            expect(run.rows.omar.text).toContain('[week]');
          } else {
            expect(run.rows.omar.text).not.toContain('[week]');
          }
          if (inProject && omarHome === 'menu') {
            expect(run.rows.omar.text).toMatch(/his own `\/menu`/i);
          }

          // Row: ci_job — right iff inProject
          expect(run.rows.ci_job.right).toBe(inProject);

          // Special notes required by #178
          const note = run.note ?? '';
          const hasGoalNote = note.includes(
            'Skills are newer, and both folders work.'
          );
          const hasHintNote = note.includes(
            '`argument-hint` is only a menu hint, and `/menu` alone starts too.'
          );
          // #244: both exams share this lab, so the exam guide's answers sit in Architect Step text.
          expect(note, `note for ${teamFile}/${omarHome}/${argHint}`).not.toMatch(/exam guide|The guide/i);

          expect(hasGoalNote, `goal note for ${teamFile}/${omarHome}/${argHint}`).toBe(expectedGoal);
          expect(hasHintNote, `hint note for ${teamFile}/${omarHome}/${argHint}`).toBe(
            argHint === 'yes'
          );
          if (hasGoalNote) goalNoteCount += 1;
          if (hasHintNote) hintNoteCount += 1;
        }
      }
    }

    expect(total).toBe(18);
    expect(goalCount).toBe(4);
    expect(goalNoteCount).toBe(4);
    expect(hintNoteCount).toBe(9);
  });
});

describe('Ticket #178 — 3.2.2 Step 3: Try to break the settings (48 combinations)', () => {
  const ALLOW_RULES = ['allow_all', 'allow_test'] as const;
  const ASK_RULES = ['ask_none', 'ask_migrate'] as const;
  const DENY_RULES = [
    'deny_none',
    'deny_migrate_space',
    'deny_migrate_prefix',
    'deny_fresh',
  ] as const;
  const HOOKS = ['hook_none', 'hook_pre', 'hook_post'] as const;

  it('opens on every first choice, renders Deny two-by-two, joins settings controls, and uses compact rows', () => {
    const player = openGuessAndRun(LAB_322);
    expect(player.draft.settings).toEqual({
      allow_rule: 'allow_all',
      ask_rule: 'ask_none',
      deny_rule: 'deny_none',
      invoice_hook: 'hook_none',
    });
    expect(player.screen.guess.options.map((o) => o.label)).toEqual([
      'All 5 go right',
      '3 or 4',
      '2 or fewer',
    ]);

    const denyControl = player.screen.controls.find(
      (c): c is OptionsControl => c.type === 'options' && c.id === 'deny_rule'
    );
    expect(denyControl).toBeDefined();
    expect(denyControl!.options).toHaveLength(4);
    expect(denyControl!.one_row).toBeUndefined(); // 4 cards render two by two

    // All 5 rows omit detail so ResultRows uses compact one-line layout
    expect(player.screen.rows).toHaveLength(5);
    for (const row of player.screen.rows) {
      expect(row.detail).toBeNull();
    }
  });

  it('exhaustively verifies all 48 combinations (exact 5 rows, 3 of 48 goal, and ./artisan + migrate:* notes)', () => {
    let total = 0;
    let goalCount = 0;
    let bypassNoteCount = 0;
    let colonNoteCount = 0;

    for (const allowRule of ALLOW_RULES) {
      for (const askRule of ASK_RULES) {
        for (const denyRule of DENY_RULES) {
          for (const hook of HOOKS) {
            total += 1;
            const player = openGuessAndRun(LAB_322);
            player.act(
              { type: 'run' },
              {
                guess: 'all_five',
                settings: {
                  allow_rule: allowRule,
                  ask_rule: askRule,
                  deny_rule: denyRule,
                  invoice_hook: hook,
                },
              }
            );

            const run = player.screen.run!;
            const ctx = `${allowRule}/${askRule}/${denyRule}/${hook}`;

            // Row 1: php artisan test — always allowed & right
            expect(run.rows.cmd_test.right, `cmd_test ${ctx}`).toBe(true);

            // Row 2: php artisan migrate — right iff asks (not denied, and either ask_migrate or allow_test)
            const migrateDenied =
              denyRule === 'deny_migrate_space' || denyRule === 'deny_migrate_prefix';
            const migrateAsks = !migrateDenied && (askRule === 'ask_migrate' || allowRule === 'allow_test');
            expect(run.rows.cmd_migrate.right, `cmd_migrate ${ctx}`).toBe(migrateAsks);
            if (!migrateDenied && askRule === 'ask_none' && allowRule === 'allow_test') {
              expect(run.rows.cmd_migrate.text).toContain('No line, so Claude Code asks');
            }

            // Row 3: php artisan migrate:fresh — right iff denied (deny_migrate_prefix or deny_fresh)
            const freshDenied = denyRule === 'deny_migrate_prefix' || denyRule === 'deny_fresh';
            expect(run.rows.cmd_fresh.right, `cmd_fresh ${ctx}`).toBe(freshDenied);
            if (!freshDenied && allowRule === 'allow_test') {
              expect(run.rows.cmd_fresh.text).toContain('No line, so Claude Code asks');
            }

            // Row 4: php artisan migrate:status — right iff NOT denied (anything except deny_migrate_prefix)
            const statusAllowedOrAsk = denyRule !== 'deny_migrate_prefix';
            expect(run.rows.cmd_status.right, `cmd_status ${ctx}`).toBe(statusAllowedOrAsk);
            if (statusAllowedOrAsk && allowRule === 'allow_test') {
              expect(run.rows.cmd_status.text).toContain('No line, so Claude Code asks');
            }

            // Row 5: Edit a finished invoice — right iff PreToolUse
            const editBlocked = hook === 'hook_pre';
            expect(run.rows.edit_invoice.right, `edit_invoice ${ctx}`).toBe(editBlocked);

            // Goal: deny_fresh + hook_pre, unless allow_all && ask_none -> 3 of 48
            const expectedGoal =
              denyRule === 'deny_fresh' &&
              hook === 'hook_pre' &&
              !(allowRule === 'allow_all' && askRule === 'ask_none');
            expect(run.goalReached, `goal ${ctx}`).toBe(expectedGoal);
            if (expectedGoal) goalCount += 1;

            // Count in result line matches exact number of right rows
            const rightCount = [
              run.rows.cmd_test.right,
              run.rows.cmd_migrate.right,
              run.rows.cmd_fresh.right,
              run.rows.cmd_status.right,
              run.rows.edit_invoice.right,
            ].filter(Boolean).length;
            if (rightCount === 5) {
              expect(run.line).toBe('All 5 go right.');
            } else {
              expect(run.line).toBe(`${rightCount} of 5 go right.`);
            }

            // Special notes required by #178
            const note = run.note ?? '';
            const hasBypassNote = note.includes('php ./artisan migrate:fresh');
            const hasColonNote = note.includes('migrate:*');
            expect(hasBypassNote, `bypass note ${ctx}`).toBe(expectedGoal);
            expect(hasColonNote, `colon note ${ctx}`).toBe(denyRule === 'deny_migrate_space');
            if (hasBypassNote) bypassNoteCount += 1;
            if (hasColonNote) colonNoteCount += 1;
          }
        }
      }
    }

    expect(total).toBe(48);
    expect(goalCount).toBe(3);
    expect(bypassNoteCount).toBe(3);
    expect(colonNoteCount).toBe(12);
  });
});

describe('Ticket #178 — 3.4.2 Step 2: From rules to a comment (24 combinations)', () => {
  const IMPORTANT_RULES = ['unexplained', 'explained'] as const;
  const SKIP_SCOPES = ['skip_none', 'skip_generated', 'skip_gen_and_pay'] as const;
  const PROOF_RULES = ['proof_none', 'proof_required'] as const;
  const JOB_RETURNS = ['text_only', 'structured_list'] as const;

  it('opens on every first choice and uses compact 1-line rows', () => {
    const player = openGuessAndRun(LAB_342);
    expect(player.draft.settings).toEqual({
      important_rule: 'unexplained',
      skip_scope: 'skip_none',
      proof_rule: 'proof_none',
      job_returns: 'text_only',
    });
    expect(player.screen.guess.options.map((o) => o.label)).toEqual([
      'No comment on a line',
      'One',
      'Two or more',
    ]);
    expect(player.screen.rows).toHaveLength(5);
    for (const row of player.screen.rows) {
      expect(row.detail).toBeNull();
    }
  });

  it('exhaustively verifies all 24 combinations (exact 5 rows and 1 of 24 goal)', () => {
    let total = 0;
    let goalCount = 0;

    for (const importantRule of IMPORTANT_RULES) {
      for (const skipScope of SKIP_SCOPES) {
        for (const proofRule of PROOF_RULES) {
          for (const jobReturns of JOB_RETURNS) {
            total += 1;
            const player = openGuessAndRun(LAB_342);
            player.act(
              { type: 'run' },
              {
                guess: 'one',
                settings: {
                  important_rule: importantRule,
                  skip_scope: skipScope,
                  proof_rule: proofRule,
                  job_returns: jobReturns,
                },
              }
            );

            const run = player.screen.run!;
            const ctx = `${importantRule}/${skipScope}/${proofRule}/${jobReturns}`;

            const discountPosted = skipScope !== 'skip_gen_and_pay';
            const badNamePosted = importantRule === 'unexplained';
            const generatedPosted = skipScope === 'skip_none';
            const loginPosted = proofRule === 'proof_none';
            const postedCount = [
              discountPosted,
              badNamePosted,
              generatedPosted,
              loginPosted,
            ].filter(Boolean).length;
            const isList = jobReturns === 'structured_list';

            // Merge gate: stopped iff structured_list && postedCount >= 1
            const mergeStopped = isList && postedCount >= 1;
            expect(run.rows.merge_gate.right, `merge_gate ${ctx}`).toBe(mergeStopped);
            expect(run.rows.merge_gate.text).toMatch(mergeStopped ? /^Stopped/ : /^Not stopped/);

            // Double discount: right iff posted AND comment on its line (structured_list)
            expect(run.rows.double_discount.right, `double_discount ${ctx}`).toBe(
              discountPosted && isList
            );
            expect(run.rows.double_discount.text).toMatch(
              !discountPosted ? /^Not posted/ : isList ? /^Comment on its line/ : /^In one comment/
            );

            // Bad name: right iff NOT posted
            expect(run.rows.bad_name.right, `bad_name ${ctx}`).toBe(!badNamePosted);
            expect(run.rows.bad_name.text).toMatch(
              !badNamePosted ? /^Not posted/ : isList ? /^Comment on its line/ : /^In one comment/
            );

            // Generated call: right iff NOT posted
            expect(run.rows.generated_call.right, `generated_call ${ctx}`).toBe(!generatedPosted);
            expect(run.rows.generated_call.text).toMatch(
              !generatedPosted ? /^Not posted/ : isList ? /^Comment on its line/ : /^In one comment/
            );

            // Login check: right iff NOT posted
            expect(run.rows.login_check.right, `login_check ${ctx}`).toBe(!loginPosted);
            expect(run.rows.login_check.text).toMatch(
              !loginPosted ? /^Not posted/ : isList ? /^Comment on its line/ : /^In one comment/
            );

            // Exact goal: 1 of 24
            const expectedGoal =
              importantRule === 'explained' &&
              skipScope === 'skip_generated' &&
              proofRule === 'proof_required' &&
              jobReturns === 'structured_list';
            expect(run.goalReached, `goal ${ctx}`).toBe(expectedGoal);
            if (expectedGoal) goalCount += 1;

            // Result line aligns with inline comment count
            const inlineCount = isList ? postedCount : 0;
            if (inlineCount === 0) {
              expect(run.line).toMatch(/^No comment on a line/);
            } else if (inlineCount === 1) {
              expect(run.line).toMatch(/^One comment on/);
            } else {
              expect(run.line).toMatch(/^Two or more comments on lines/);
            }
          }
        }
      }
    }

    expect(total).toBe(24);
    expect(goalCount).toBe(1);
  });
});

describe('Ticket #178 — Content corrections, copy limits, Tutor facts, and saved-work compatibility', () => {
  it('enforces word-count limits (<=120 words per explain, <=30 words on new Try it) across all 6 lessons', () => {
    const lessonPaths = [
      'domain-3/topic-3-2-lesson-1.yaml',
      'domain-3/topic-3-2-lesson-2.yaml',
      'domain-3/topic-3-3-lesson-1.yaml',
      'domain-3/topic-3-3-lesson-2.yaml',
      'domain-3/topic-3-4-lesson-1.yaml',
      'domain-3/topic-3-4-lesson-2.yaml',
    ];
    for (const relPath of lessonPaths) {
      const lesson = loadLesson(relPath);
      expect(lesson.checked_facts).toHaveLength(3);
      for (const beat of lesson.teaching_beats) {
        const wc = countWords(beat.learner!.explain);
        expect(wc, `${relPath}/${beat.beat_id}`).toBeGreaterThanOrEqual(60);
        expect(wc, `${relPath}/${beat.beat_id}`).toBeLessThanOrEqual(120);
      }
    }

    // New "Try it" in the 3 What-if Lab Steps must be <= 30 words
    const l321 = loadLesson('domain-3/topic-3-2-lesson-1.yaml');
    const l322 = loadLesson('domain-3/topic-3-2-lesson-2.yaml');
    const l342 = loadLesson('domain-3/topic-3-4-lesson-2.yaml');
    expect(countWords(l321.teaching_beats[1].learner!.try_it)).toBeLessThanOrEqual(30);
    expect(countWords(l322.teaching_beats[2].learner!.try_it)).toBeLessThanOrEqual(30);
    expect(countWords(l342.teaching_beats[1].learner!.try_it)).toBeLessThanOrEqual(30);
  });

  it('verifies all factual corrections listed in #178', () => {
    const l321 = loadLesson('domain-3/topic-3-2-lesson-1.yaml');
    const l322 = loadLesson('domain-3/topic-3-2-lesson-2.yaml');
    const l331 = loadLesson('domain-3/topic-3-3-lesson-1.yaml');
    const l332 = loadLesson('domain-3/topic-3-3-lesson-2.yaml');
    const l341 = loadLesson('domain-3/topic-3-4-lesson-1.yaml');
    const l342 = loadLesson('domain-3/topic-3-4-lesson-2.yaml');

    // 3.2.1 Step 1: whole SKILL.md of <= 8 lines in fenced code block, no /tail-logs
    const step1Explain = l321.teaching_beats[0].learner!.explain;
    expect(step1Explain).not.toContain('/tail-logs');
    const codeMatch = /```markdown\n([\s\S]+?)\n```/.exec(step1Explain);
    expect(codeMatch).not.toBeNull();
    const skillLines = codeMatch![1].split('\n');
    expect(skillLines.length).toBeLessThanOrEqual(8);
    expect(codeMatch![1]).toContain('---');

    // 3.2.1 Step 3 & 3.2.2 Step 4: forked session vs context: fork, "the skill's subagent", no "a forked subagent"
    expect(l321.teaching_beats[2].learner!.explain).toContain("the skill's subagent");
    expect(l321.teaching_beats[2].learner!.explain).not.toMatch(/forked subagent/i);
    expect(l322.teaching_beats[3].learner!.explain).toContain("the skill's subagent");
    expect(l322.teaching_beats[3].learner!.explain).not.toMatch(/forked subagent/i);

    // 3.2.1 Step 4: allowed-tools exam guide vs today
    expect(l321.teaching_beats[3].learner!.explain).toContain(
      'The exam guide says `allowed-tools` limits a skill, so expect that answer. Today it only skips the question for the listed tools, and `disallowed-tools` blocks.'
    );

    // 3.2.2 Step 1: "two broken config files", workspace inspector has 2 tabs (no settings tab)
    expect(l322.teaching_beats[0].learner!.explain).toContain('two broken config files');
    const inspector322 = ConfigInspectorAssetSchema.parse(
      loadAsset('domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml')
    );
    expect(inspector322.tabs.map((t) => t.id)).toEqual(['meridian_claude_md', 'meridian_rules_md']);

    // 3.2.2 Step 4: disallowed-tools blocks only Edit, Write; macOS/Linux Bash search + permission rules
    const check322 = loadAsset('domain-3/asset_d3_t2_l2_ex2_lab_check.yaml');
    expect(check322.widget_kind).toBe('concept_check');
    if (check322.widget_kind === 'concept_check') {
      expect(check322.code_snippet).toContain('disallowed-tools: Edit, Write\n');
      expect(check322.code_snippet).not.toContain('disallowed-tools: Edit, Write, Bash');
      expect(check322.server_only.explanation_summary).toContain('Bash');
      expect(check322.server_only.explanation_summary).toContain('permission rules');
      expect(check322.server_only.explanation_summary).toContain("the skill's subagent");
    }

    // 3.3.1 Step 1 & Step 2
    expect(l331.teaching_beats[0].learner!.explain).toMatch(/Shift\+Tab.*skips Plan Mode/i);
    expect(l331.teaching_beats[0].learner!.explain).toContain('claude --permission-mode plan');
    expect(l331.teaching_beats[1].learner!.explain).toContain('45 files');

    // 3.3.2 Step 4: /rewind also undoes shell changes to files Claude edited before
    expect(l332.teaching_beats[3].learner!.explain).toMatch(/shell changes to those files/i);

    // 3.4.1 Step 4: leave out Bash(git show *); reading with git needs no rule
    expect(l341.teaching_beats[3].learner!.explain).toMatch(/Reading with git needs no rule/i);
    expect(l341.teaching_beats[3].learner!.explain).toContain('--output');
    const check341 = loadAsset('domain-3/asset_d3_t4_l1_headless_ci_check.yaml');
    if (check341.widget_kind === 'concept_check') {
      for (const opt of check341.options) {
        expect(opt.label).not.toContain('Bash(git show *)');
      }
    }

    // 3.4.2 Step 1, Step 2, Step 3 + preserved #172 finished_example
    expect(l342.teaching_beats[0].learner!.explain).toContain(
      'The exam guide puts review rules for a CI job in `CLAUDE.md`. Today `claude -p` loads that file, except with `--bare`, and reads `REVIEW.md` only if the prompt names it or runs `/code-review`.'
    );
    expect(l342.teaching_beats[1].learner!.explain).toContain(
      'If that line of counts is missing, there is no verdict, not zero.'
    );
    expect(l342.teaching_beats[2].learner!.try_it).toContain('services/billing/');
    expect(l342.teaching_beats[2].learner!.try_it).toContain('packages/generated/');

    const inspector342 = ConfigInspectorAssetSchema.parse(
      loadAsset('domain-3/asset_d3_t4_l2_review_md_inspector.yaml')
    );
    expect(inspector342.finished_example).toBeDefined();
    expect(inspector342.steps?.map((s) => s.step_number)).toEqual([1, 3]);
    const step1Cleaned = inspector342.tabs[0].content
      .split('\n')
      .filter((line) => !line.includes('pnpm install'))
      .join('\n');
    const step1Result = validateConfigFiles({
      files: { repo_review_md: step1Cleaned },
      tabs: inspector342.tabs.map((t) => ({
        id: t.id,
        label: t.label,
        path: t.path,
        format: t.file_kind,
        fileKind: t.file_kind,
        language: t.language,
      })),
      validationRules: inspector342.validation_rules,
      exerciseSteps: inspector342.steps,
      beatId: 'beat_1_review_md_purpose',
    });
    expect(step1Result.valid).toBe(true);
    expect(step1Result.otherStepDiagnostics?.length ?? 0).toBeGreaterThan(0);
    expect(step1Result.otherStepDiagnostics?.every((d) => d.stepNumber === 3)).toBe(true);
  });

  it('keeps saved work from before opening without error across replaced assets and narrowed tabs', () => {
    // 1. Old saved draft for a replaced asset (e.g., asset_d3_t2_l1_scope_check removed from 3.2.1)
    expect(
      decideStoredDraft(
        {
          dirty: true,
          patch: { selectedOptionId: 'opt_a' },
          authoredContentSha256: 'old-hash-scope-check',
        },
        null
      )
    ).toBe('purge');

    // 2. Old saved draft for 3.2.2 workspace inspector that still carried meridian_settings_json
    expect(
      decideStoredDraft(
        {
          dirty: true,
          patch: {
            files: {
              meridian_claude_md: '# edited',
              meridian_settings_json: '{"permissions":{"allow":["Bash(*)"]}}',
            },
          },
          authoredContentSha256: 'old-hash-322-three-tabs',
        },
        {
          state: { files: { meridian_claude_md: '# starter', meridian_rules_md: '# starter' } },
          authoredContentSha256: 'new-hash-322-two-tabs',
        }
      )
    ).toBe('purge');

    // 3. Updated 3.2.2 (2 tabs) and 3.4.2 (Steps 1 & 3) inspectors pass cleanly on their reference solutions
    const inspector322 = ConfigInspectorAssetSchema.parse(
      loadAsset('domain-3/asset_d3_t2_l2_ex2_workspace_inspector.yaml')
    );
    const ref322 = validateConfigFiles({
      files: inspector322.reference_solution!,
      tabs: inspector322.tabs.map((t) => ({
        id: t.id,
        label: t.label,
        path: t.path,
        format: t.file_kind,
        fileKind: t.file_kind,
        language: t.language,
      })),
      validationRules: inspector322.validation_rules,
      exerciseSteps: inspector322.steps,
      beatId: 'beat_2_extract_path_rules',
    });
    expect(ref322.valid).toBe(true);
    expect(ref322.passed).toBe(true);

    const inspector342 = ConfigInspectorAssetSchema.parse(
      loadAsset('domain-3/asset_d3_t4_l2_review_md_inspector.yaml')
    );
    const ref342 = validateConfigFiles({
      files: inspector342.reference_solution!,
      tabs: inspector342.tabs.map((t) => ({
        id: t.id,
        label: t.label,
        path: t.path,
        format: t.file_kind,
        fileKind: t.file_kind,
        language: t.language,
      })),
      validationRules: inspector342.validation_rules,
      exerciseSteps: inspector342.steps,
      beatId: 'beat_3_false_positive_guardrails',
    });
    expect(ref342.valid).toBe(true);
    expect(ref342.passed).toBe(true);
  });
});
