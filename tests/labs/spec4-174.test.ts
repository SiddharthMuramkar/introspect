import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { validateConfigFiles } from '@/lib/a2ui/config-inspector';
import { createLabPlayer, runWidgetAssetQaDryRun } from '@/lib/content/qa/rpc-dry-run';
import {
  LessonSchema,
  WidgetAssetSchema,
  type LessonDocument,
  type WidgetAssetDocument,
} from '@/lib/content/schemas';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { evaluateRun } from '@/lib/labs/what-if-lab/guess-and-run/evaluate';
import type { GuessAndRunLab } from '@/lib/labs/what-if-lab/guess-and-run/schema';
import { guessAndRunForm } from '@/lib/labs/what-if-lab/guess-and-run/server';
import type {
  GuessAndRunAction,
  GuessAndRunDraft,
  GuessAndRunScreen,
} from '@/lib/labs/what-if-lab/guess-and-run/types';
import { CURATED_CORPUS_MANIFEST } from '@/lib/pinecone/corpus-manifest';
import {
  checkLearnerStringForBannedTerms,
  extractLearnerStringsFromAssetYaml,
  scanLessonYamlForBannedTerms,
} from '../helpers/learner-copy-scanner';

type GuessAndRunPlayer = LabPlayer<GuessAndRunScreen, GuessAndRunDraft, GuessAndRunAction>;

function loadLesson(relPath: string): { raw: string; lesson: LessonDocument } {
  const raw = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
  return { raw, lesson: LessonSchema.parse(parseYaml(raw)) };
}

function loadAsset(relPath: string): { raw: string; asset: WidgetAssetDocument } {
  const raw = fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
  return { raw, asset: WidgetAssetSchema.parse(parseYaml(raw)) };
}

function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

describe('Spec 4 #174 — 1.4.2 Step 3 What-if Lab (asset_d1_t4_l2_fork_lab)', () => {
  const { raw, asset } = loadAsset('content/assets/domain-1/asset_d1_t4_l2_fork_lab.yaml');

  it('validates against WidgetAssetSchema, runWidgetAssetQaDryRun, guessAndRunForm.dryRun, and copy scanner', () => {
    expect(asset.widget_kind).toBe('what_if_lab');
    if (asset.widget_kind !== 'what_if_lab') return;

    const qa = runWidgetAssetQaDryRun(asset, 'd1');
    expect(qa.ok, JSON.stringify(qa.errors)).toBe(true);
    expect(qa.errors).toEqual([]);

    const lab = asset.lab as GuessAndRunLab;
    const playerFactory = () => createLabPlayer(asset) as unknown as GuessAndRunPlayer;
    const dry = guessAndRunForm.dryRun(lab, playerFactory);
    expect(dry.problems).toEqual([]);
    expect(dry.played).toHaveLength(21); // 20 combinations + reset

    const banned = extractLearnerStringsFromAssetYaml(
      'content/assets/domain-1/asset_d1_t4_l2_fork_lab.yaml',
      raw
    ).flatMap((s) => checkLearnerStringForBannedTerms(s).map((r) => `${s.file}:${s.line}: ${r}`));
    expect(banned).toEqual([]);
  });

  it('uses stacked 5-option control, 2 side-by-side ticks, exact labels, and required starting state', () => {
    expect(asset.widget_kind).toBe('what_if_lab');
    if (asset.widget_kind !== 'what_if_lab') return;
    const lab = asset.lab as GuessAndRunLab;

    expect(lab.goal).toBe(
      "Test Monday's decision on today's code. Leave Monday's conversation as it was."
    );
    expect(lab.controls).toHaveLength(2);

    const [whoControl, extrasControl] = lab.controls;
    expect(whoControl.type).toBe('options');
    if (whoControl.type === 'options') {
      expect(whoControl.label).toBe('Who gets the job?');
      expect(whoControl.stacked).toBe(true);
      expect(whoControl.start).toBe('resumed_session');
      expect(whoControl.options.map((o) => o.label)).toEqual([
        'The same session, resumed',
        'A forked session',
        'A new subagent',
        'A forked subagent',
        'A skill with `context: fork`',
      ]);
    }

    expect(extrasControl.type).toBe('ticks');
    if (extrasControl.type === 'ticks') {
      expect(extrasControl.label).toBe('What goes with it?');
      expect(extrasControl.ticks).toEqual([
        { id: 'monday_decision', label: "Monday's decision", start: false },
        { id: 'file_changed', label: 'The coupon file has changed', start: false },
      ]);
    }

    expect(lab.guess.options.map((o) => o.label)).toEqual([
      'All three are right',
      'Two are right',
      'Only one is right',
    ]);
    expect(lab.rows.map((r) => r.title)).toEqual([
      "Monday's decision",
      "Today's file",
      "Monday's conversation",
    ]);
  });

  it('exhaustively evaluates all 20 combinations with exact row outcomes, result lines, and exactly 2 goal states', () => {
    expect(asset.widget_kind).toBe('what_if_lab');
    if (asset.widget_kind !== 'what_if_lab') return;
    const lab = asset.lab as GuessAndRunLab;

    const runners = [
      'resumed_session',
      'forked_session',
      'new_subagent',
      'forked_subagent',
      'skill_fork',
    ] as const;

    const expectedStartsWith: Record<(typeof runners)[number], string> = {
      resumed_session: 'all of Monday',
      forked_session: 'a copy of Monday and a new `session_id`',
      new_subagent: 'its own prompt, your brief and `CLAUDE.md`',
      forked_subagent: 'a copy of Monday',
      skill_fork: "the skill's text and `CLAUDE.md`",
    };

    const goalCombos: string[] = [];

    for (const runner of runners) {
      const knowsMonday =
        runner === 'resumed_session' ||
        runner === 'forked_session' ||
        runner === 'forked_subagent';

      for (const mondayDecision of [false, true]) {
        for (const fileChanged of [false, true]) {
          const run = evaluateRun(lab, {
            settings: {
              runner,
              extras: {
                monday_decision: mondayDecision,
                file_changed: fileChanged,
              },
            },
            guess: 'one_right',
            previous: null,
          });
          expect(run).not.toBeNull();
          if (!run) continue;

          const decisionRight = knowsMonday ? true : mondayDecision;
          const todayFileRight = knowsMonday ? fileChanged : true;
          const mondayChatRight = runner === 'forked_session';

          expect(run.rows.decision.right, `${runner}/${mondayDecision}/${fileChanged} decision`).toBe(
            decisionRight
          );
          expect(run.rows.decision.text).toContain(decisionRight ? 'before tax' : 'after tax');

          expect(
            run.rows.today_file.right,
            `${runner}/${mondayDecision}/${fileChanged} today_file`
          ).toBe(todayFileRight);
          expect(run.rows.today_file.text).toContain(
            todayFileRight ? '`applyDiscount()`' : '`applyCoupon()`'
          );

          expect(
            run.rows.monday_chat.right,
            `${runner}/${mondayDecision}/${fileChanged} monday_chat`
          ).toBe(mondayChatRight);
          expect(run.rows.monday_chat.text).toMatch(mondayChatRight ? /as it was/i : /longer/i);

          const rightCount =
            Number(decisionRight) + Number(todayFileRight) + Number(mondayChatRight);
          const expectedLine =
            rightCount === 3
              ? 'All three are right.'
              : rightCount === 2
                ? 'Two are right.'
                : 'Only one is right.';
          expect(run.line).toBe(expectedLine);
          expect(run.why).toContain(expectedStartsWith[runner]);

          const shouldReachGoal = runner === 'forked_session' && fileChanged;
          expect(run.goalReached).toBe(shouldReachGoal);

          if (run.goalReached) {
            goalCombos.push(`${runner}:t1=${mondayDecision}:t2=${fileChanged}`);
            expect(run.note).toBe(
              "You can go back to Monday's conversation or fork it again. A fork shares the folder, so give it its own file for notes."
            );
          }
        }
      }
    }

    expect(goalCombos).toEqual([
      'forked_session:t1=false:t2=true',
      'forked_session:t1=true:t2=true',
    ]);
  });
});

describe('Spec 4 #174 — 1.4.2 Walkthrough cleanup & Step 3 anti-spoiler', () => {
  it('removes Decision 2 from asset_d1_t4_l2_session_arch and leaves nothing in Step 1 pointing to a second decision', () => {
    const { asset } = loadAsset('content/assets/domain-1/asset_d1_t4_l2_session_arch.yaml');
    expect(asset.widget_kind).toBe('scenario_walkthrough');
    if (asset.widget_kind !== 'scenario_walkthrough') return;

    expect(asset.stages).toHaveLength(1);
    expect(asset.stages[0].stage_id).toBe('stage_1_multi_user_resume');
    for (const choice of asset.stages[0].choices) {
      expect(choice.next_stage_id).toBeNull();
    }
    expect(asset.subtitle).not.toMatch(/lend|second|Decision 2/i);

    const { lesson } = loadLesson('content/lessons/domain-1/topic-1-4-lesson-2.yaml');
    const step1 = lesson.teaching_beats[0];
    expect(step1.learner?.try_it).not.toMatch(/Decision 2|step 3|Decision 1/i);
    expect(step1.learner?.opener).not.toMatch(/Decision 2|Decision 1/i);
    expect(countWords(step1.learner!.try_it)).toBeLessThanOrEqual(30);
  });

  it('1.4.2 Step 3 uses the new fork lab, exact Try it, and never spoils what forked session or context: fork know or Monday conversation outcome', () => {
    const { lesson } = loadLesson('content/lessons/domain-1/topic-1-4-lesson-2.yaml');
    const step3 = lesson.teaching_beats[2];
    expect(step3.asset_ids).toEqual(['asset_d1_t4_l2_fork_lab']);
    expect(lesson.widget_asset_ids).toContain('asset_d1_t4_l2_fork_lab');

    const explain = step3.learner!.explain;
    expect(explain).toContain('A forked subagent starts with a copy of the chat so far.');
    expect(explain).toContain('`fork_session=True`');
    expect(explain).toContain('`forkSession: true`');
    expect(explain).toContain('`context: fork`');
    expect(explain).toContain('By default, no fork copies files.');
    expect(explain).toContain('The exam guide means the first or the last.');

    // Anti-spoiler checks across Step 3 learner text (before running the lab)
    const preRunTexts = [
      explain,
      step3.learner!.try_it,
      step3.learner!.opener,
      ...step3.learner!.starters,
    ].join('\n');
    expect(preRunTexts).not.toMatch(/leaves Monday['’]s conversation as it was|stays as it was/i);
    expect(preRunTexts).not.toMatch(/reports back/i);
    expect(preRunTexts).not.toMatch(/skill['’]s text.*CLAUDE\.md/i);

    expect(step3.learner!.try_it).toBe(
      'Guess, then click Run until you reach the goal. Then try the other choices, and tell the Tutor what each fork knew about Monday.'
    );
    expect(countWords(step3.learner!.try_it)).toBeLessThanOrEqual(30);
  });
});

describe('Spec 4 #174 — Config, wording, task statements, word counts & checked_facts across the 7 Lessons', () => {
  it('1.2.3 Step 1 includes required prompt below description in starter and reference while keeping checks & finished_example', () => {
    const { asset } = loadAsset('content/assets/domain-1/asset_d1_t2_l3_ex4_arch.yaml');
    expect(asset.widget_kind).toBe('config_inspector');
    if (asset.widget_kind !== 'config_inspector') return;

    const expectedPrompt = 'You read filings for one US grid region and report to the coordinator.';
    for (const jsonText of [
      asset.tabs[0].content,
      asset.tabs[0].reference_content!,
      asset.reference_solution!.worker_tools,
    ]) {
      const parsed = JSON.parse(jsonText) as Record<string, unknown>;
      expect(parsed.prompt).toBe(expectedPrompt);
      const keys = Object.keys(parsed);
      expect(keys.indexOf('prompt')).toBe(keys.indexOf('description') + 1);
    }
    expect(asset.finished_example).toBeDefined();

    // Step 2 Try it asks about storage prices without spoiling the answer; tutor_notes holds the answer
    const { lesson } = loadLesson('content/lessons/domain-1/topic-1-2-lesson-3.yaml');
    const step2 = lesson.teaching_beats[1];
    expect(step2.learner!.try_it).toMatch(/storage prices/i);
    expect(step2.learner!.try_it).not.toMatch(/benchmark_analyst|coverage_verifier/);
    expect(countWords(step2.learner!.try_it)).toBeLessThanOrEqual(30);

    const { asset: sim } = loadAsset('content/assets/domain-1/asset_d1_t2_l3_ex4_loop_sim.yaml');
    expect(sim.tutor_notes).toContain('benchmark_analyst');
    expect(sim.tutor_notes).toContain('coverage_verifier');
  });

  it('1.3.1 Step 3 uses full MCP tool names and Step 4 Decision 2 names "the cracked boiler" on all three $750 options', () => {
    const { asset: check } = loadAsset('content/assets/domain-1/asset_d1_t3_l1_approval_check.yaml');
    expect(check.widget_kind).toBe('concept_check');
    if (check.widget_kind === 'concept_check') {
      expect(check.prompt_markdown).toContain('mcp__theater__view_seats');
      expect(check.prompt_markdown).toContain('mcp__theater__cancel_show');
      expect(check.options.some((o) => o.label.includes('mcp__theater__cancel_show'))).toBe(true);
    }

    const { asset: wt } = loadAsset('content/assets/domain-1/asset_d1_t3_l1_handoff_walkthrough.yaml');
    expect(wt.widget_kind).toBe('scenario_walkthrough');
    if (wt.widget_kind === 'scenario_walkthrough') {
      const stage2 = wt.stages.find((s) => s.stage_id === 'stage_3_escalation_packet');
      expect(stage2).toBeDefined();
      const with750 = stage2!.choices.filter((c) => c.label.includes('$750'));
      expect(with750).toHaveLength(3);
      for (const c of with750) {
        expect(c.label).toMatch(/the cracked boiler/i);
      }
    }
  });

  it('1.3.2 Step 4 reference diff adds ${CLAUDE_PROJECT_DIR}/ and onFailure: "block", while Check my work still passes without them', () => {
    const { asset } = loadAsset('content/assets/domain-1/asset_d1_t3_l2_hooks_config.yaml');
    expect(asset.widget_kind).toBe('config_inspector');
    if (asset.widget_kind !== 'config_inspector') return;

    for (const refText of [asset.tabs[0].reference_content!, asset.reference_solution!.hooks_config]) {
      const parsed = JSON.parse(refText) as {
        hooks: {
          PreToolUse: Array<{ hooks: Array<{ command: string; onFailure?: string }> }>;
          PostToolUse: Array<{ hooks: Array<{ command: string; onFailure?: string }> }>;
        };
      };
      expect(parsed.hooks.PreToolUse[0].hooks[0].command).toContain('${CLAUDE_PROJECT_DIR}/');
      expect(parsed.hooks.PreToolUse[0].hooks[0].onFailure).toBe('block');
      expect(parsed.hooks.PostToolUse[0].hooks[0].command).toContain('${CLAUDE_PROJECT_DIR}/');
    }

    // Check my work MUST still pass a clean learner file without ${CLAUDE_PROJECT_DIR}/ or onFailure
    const withoutExtras = JSON.stringify(
      {
        hooks: {
          PreToolUse: [
            {
              matcher: '^mcp__billing__issue_account_credit$',
              hooks: [{ type: 'command', command: 'node scripts/enforce-credit-cap.mjs' }],
            },
          ],
          PostToolUse: [
            {
              matcher: '^mcp__billing__fetch_ledger_entry$',
              hooks: [{ type: 'command', command: 'node scripts/normalize-ledger-payload.mjs' }],
            },
          ],
        },
      },
      null,
      2
    );
    const res = validateConfigFiles({
      files: { hooks_config: withoutExtras },
      tabs: asset.tabs.map((t) => ({
        id: t.id,
        label: t.label,
        path: t.path,
        fileKind: t.file_kind,
        language: t.language,
        content: t.content,
        referenceContent: t.reference_content,
      })),
      referenceFiles: { hooks_config: asset.tabs[0].reference_content! },
      validationRules: asset.validation_rules,
      exerciseSteps: asset.steps,
      beatId: 'beat_4_hook_config_audit',
    });
    expect(res.passed).toBe(true);
    expect(res.diagnostics).toEqual([]);
  });

  it('1.4.1 lists objective 1.4 alongside 1.6', () => {
    const { lesson } = loadLesson('content/lessons/domain-1/topic-1-4-lesson-1.yaml');
    expect(lesson.task_statement_ids).toContain('1.4');
    expect(lesson.task_statement_ids).toContain('1.6');
  });

  it('all 7 lessons satisfy 60-120 words per Step, code blocks <= 12 lines, 3 valid checked_facts, and zero banned terms', () => {
    const lessonPaths = [
      'content/lessons/domain-1/topic-1-2-lesson-1.yaml',
      'content/lessons/domain-1/topic-1-2-lesson-2.yaml',
      'content/lessons/domain-1/topic-1-2-lesson-3.yaml',
      'content/lessons/domain-1/topic-1-3-lesson-1.yaml',
      'content/lessons/domain-1/topic-1-3-lesson-2.yaml',
      'content/lessons/domain-1/topic-1-4-lesson-1.yaml',
      'content/lessons/domain-1/topic-1-4-lesson-2.yaml',
    ];
    const knownSlugs = new Set(CURATED_CORPUS_MANIFEST.map((e) => e.docSlug));

    for (const relPath of lessonPaths) {
      const { raw, lesson } = loadLesson(relPath);
      const beatIds = new Set(lesson.teaching_beats.map((b) => b.beat_id));

      for (const beat of lesson.teaching_beats) {
        const explain = beat.learner!.explain;
        const words = countWords(explain);
        expect(words, `${lesson.lesson_id}/${beat.beat_id} explain words=${words}`).toBeGreaterThanOrEqual(
          60
        );
        expect(words, `${lesson.lesson_id}/${beat.beat_id} explain words=${words}`).toBeLessThanOrEqual(
          120
        );
        expect(beat.learner!.starters).toHaveLength(3);

        // Every fenced code block has at most 12 lines
        const fences = [...explain.matchAll(/```[^\n]*\n([\s\S]*?)```/g)];
        for (const fence of fences) {
          const codeLines = fence[1].replace(/\n$/, '').split('\n');
          expect(
            codeLines.length,
            `${lesson.lesson_id}/${beat.beat_id} code block has ${codeLines.length} lines`
          ).toBeLessThanOrEqual(12);
        }
      }

      expect(lesson.checked_facts).toHaveLength(3);
      for (const fact of lesson.checked_facts!) {
        for (const stepId of fact.steps) {
          expect(beatIds.has(stepId), `${lesson.lesson_id} unknown step ${stepId}`).toBe(true);
        }
        for (const src of fact.sources) {
          expect(knownSlugs.has(src.split('#')[0]), `${lesson.lesson_id} unknown source ${src}`).toBe(
            true
          );
        }
      }

      const banned = scanLessonYamlForBannedTerms(relPath, raw).violations;
      expect(banned, `${relPath} banned terms`).toEqual([]);
    }
  });
});
