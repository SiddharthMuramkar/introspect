import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  basicCatalog,
  Catalog,
  ComponentContext,
  MessageProcessor,
  type ComponentApi,
  type ProcessableMessage,
} from '@a2ui/web_core/v1_0';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { describe, expect, it } from 'vitest';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { ScenarioWalkthroughView } from '@/components/a2ui/widgets/ScenarioWalkthrough';
import type { WidgetCallbacksValue } from '@/components/a2ui/widgets/shared';
import {
  commitScenarioStageDecision,
  normalizeScenarioStages,
  projectPublicScenarioStage,
  resolveScenarioWalkthroughPresentation,
} from '@/lib/a2ui/scenario-walkthrough';
import { compileScenarioWalkthroughSurface } from '@/lib/a2ui/server-compiler';
import { executeDeterministicRpcHandler } from '@/lib/a2ui/rpc-handlers';
import { stripUnrevealedScenarioOutcomes } from '@/lib/a2ui/redaction';
import type { ProductionSurfaceRowInternal } from '@/lib/a2ui/surface-store';
import { ScenarioWalkthroughAssetSchema } from '@/lib/content/schemas';
import { loadContentRelease } from '@/lib/content/loader';
import { validateContentRelease } from '@/lib/content/qa/validator';
import { extractStaticDesignSnapshot } from '@/lib/look-lock/design-tokens';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const PUBLIC_CONTENT_DIR = path.resolve(process.cwd(), 'content');
const LOOK_LOCK_CONTENT_DIR = path.resolve(process.cwd(), 'content/fixtures/look-lock');

describe('Ticket #142 Slice 1: Step-to-decision mapping, presentation order & schema validation', () => {
  const threeStepStages = [
    {
      stage_id: 'stage_1',
      beat_id: 'beat_1',
      title: 'Decision 1: First choice',
      prompt_markdown: 'Pick how to handle step 1.',
      context_note: 'Context for decision 1.',
      choices: [
        {
          choice_id: 'c1_good',
          label: 'Use safe pattern',
          consequence_markdown: 'SAFE_CONSEQUENCE_1',
          tradeoff_note: 'SAFE_TRADEOFF_1',
          risk_level: 'low' as const,
          next_stage_id: 'stage_2',
        },
        {
          choice_id: 'c1_bad',
          label: 'Use risky shortcut',
          consequence_markdown: 'RISKY_CONSEQUENCE_1',
          tradeoff_note: 'RISKY_TRADEOFF_1',
          risk_level: 'high' as const,
          next_stage_id: 'stage_2',
        },
      ],
    },
    {
      stage_id: 'stage_2',
      beat_id: 'beat_2',
      title: 'Decision 2: Second choice',
      prompt_markdown: 'Pick how to handle step 2.',
      context_note: 'Context for decision 2.',
      choices: [
        {
          choice_id: 'c2_good',
          label: 'Scope permissions tightly',
          consequence_markdown: 'SAFE_CONSEQUENCE_2',
          risk_level: 'low' as const,
          next_stage_id: 'stage_3',
        },
        {
          choice_id: 'c2_bad',
          label: 'Allow everything',
          consequence_markdown: 'RISKY_CONSEQUENCE_2',
          risk_level: 'high' as const,
          next_stage_id: 'stage_3',
        },
      ],
    },
    {
      stage_id: 'stage_3',
      beat_id: 'beat_4',
      title: 'Decision 3: Final choice',
      prompt_markdown: 'Pick how to handle step 4.',
      choices: [
        {
          choice_id: 'c3_good',
          label: 'Verify before shipping',
          consequence_markdown: 'SAFE_CONSEQUENCE_3',
          risk_level: 'low' as const,
          next_stage_id: null,
        },
        {
          choice_id: 'c3_bad',
          label: 'Ship without checking',
          consequence_markdown: 'RISKY_CONSEQUENCE_3',
          risk_level: 'high' as const,
          next_stage_id: null,
        },
      ],
    },
  ];

  it('normalizes beat_id onto stages, projects currentStage.beatId publicly without leaking secrets, and records beatId on committed history entries', () => {
    const normalized = normalizeScenarioStages(threeStepStages);
    expect(normalized.map((s) => s.beatId)).toEqual(['beat_1', 'beat_2', 'beat_4']);

    const projected = projectPublicScenarioStage(normalized[0]);
    expect(projected.beatId).toBe('beat_1');

    const compiled = compileScenarioWalkthroughSurface({
      surfaceId: 'scn_step_map_142',
      title: 'Three-Step Walkthrough',
      stages: threeStepStages,
    });
    expect((compiled.state.currentStage as { beatId?: string }).beatId).toBe('beat_1');
    const stripped = stripUnrevealedScenarioOutcomes(compiled.state);
    expect((stripped.currentStage as { beatId?: string }).beatId).toBe('beat_1');
    expect(JSON.stringify(compiled.state)).not.toContain('SAFE_CONSEQUENCE_');
    expect(JSON.stringify(compiled.state)).not.toContain('stage_2');

    const step1 = commitScenarioStageDecision({
      state: { stages: normalized, currentStageId: 'stage_1', history: [], completed: false },
      stageId: 'stage_1',
      choiceId: 'c1_good',
      submissionId: 'sub_142_1',
    });
    expect(step1.history[0].beatId).toBe('beat_1');

    const surface: ProductionSurfaceRowInternal = {
      sessionId: 'sess_142',
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: 'scenario_walkthrough',
      title: compiled.title,
      publicSnapshot: compiled.createSurfaceMessage,
      state: compiled.state,
      revision: 1,
      isActiveStageTab: true,
      displayOrder: 0,
      serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z',
    };
    const rpcOut = executeDeterministicRpcHandler({
      fn: 'commitScenarioStage',
      surface,
      submissionId: 'sub_rpc_142_1',
      args: { stageId: 'stage_1', choiceId: 'c1_good' },
    });
    expect((rpcOut.nextState.currentStage as { beatId?: string }).beatId).toBe('beat_2');
    expect((rpcOut.nextState.history as Array<{ beatId?: string }>)[0].beatId).toBe('beat_1');
  });

  it('resolves what comes first for every Step-open, reload, after-choice, back-navigation, multi-decision Step, and Tutor-walkthrough case', () => {
    const beatOrder = ['beat_1', 'beat_2', 'beat_3', 'beat_4'];

    // 1. Fresh walkthrough (no history) -> open decision first, no outcome box, 0 timeline rows
    expect(
      resolveScenarioWalkthroughPresentation({
        history: [],
        completed: false,
        currentStageBeatId: 'beat_1',
        currentBeatId: 'beat_1',
        beatOrder,
        justCommittedIndex: null,
      })
    ).toEqual({
      featuredOutcomeIndex: null,
      featuredOutcomeLabel: null,
      timelineEntryIndices: [],
    });

    // 2. Step 1 right after committing Decision 1 -> outcome of Decision 1 first ("Latest decision outcome"), 0 other rows
    expect(
      resolveScenarioWalkthroughPresentation({
        history: [{ stageId: 'stage_1', beatId: 'beat_1' }],
        completed: false,
        currentStageBeatId: 'beat_2',
        currentBeatId: 'beat_1',
        beatOrder,
        justCommittedIndex: 0,
      })
    ).toEqual({
      featuredOutcomeIndex: 0,
      featuredOutcomeLabel: 'Latest decision outcome',
      timelineEntryIndices: [],
    });

    // 3. Step 2 opens (after Decision 1 made on Step 1) -> Decision 2 belongs to Step 2 and is open -> open decision first, Decision 1 in timeline
    expect(
      resolveScenarioWalkthroughPresentation({
        history: [{ stageId: 'stage_1', beatId: 'beat_1' }],
        completed: false,
        currentStageBeatId: 'beat_2',
        currentBeatId: 'beat_2',
        beatOrder,
        justCommittedIndex: null,
      })
    ).toEqual({
      featuredOutcomeIndex: null,
      featuredOutcomeLabel: null,
      timelineEntryIndices: [0],
    });

    // 4. Step 2 opens BEFORE Decision 1 is made -> earlier decision is still open -> open decision first
    expect(
      resolveScenarioWalkthroughPresentation({
        history: [],
        completed: false,
        currentStageBeatId: 'beat_1',
        currentBeatId: 'beat_2',
        beatOrder,
        justCommittedIndex: null,
      })
    ).toEqual({
      featuredOutcomeIndex: null,
      featuredOutcomeLabel: null,
      timelineEntryIndices: [],
    });

    // 5. Step 1 reloaded (or revisited) while Decision 2 (later Step) is open -> outcome of Step 1's last decision ("Latest decision outcome") first, open Decision 2 stays below
    expect(
      resolveScenarioWalkthroughPresentation({
        history: [{ stageId: 'stage_1', beatId: 'beat_1' }],
        completed: false,
        currentStageBeatId: 'beat_2',
        currentBeatId: 'beat_1',
        beatOrder,
        justCommittedIndex: null,
      })
    ).toEqual({
      featuredOutcomeIndex: 0,
      featuredOutcomeLabel: 'Latest decision outcome',
      timelineEntryIndices: [],
    });

    // 6. Step 1 revisited AFTER Decision 2 is ALSO made (Decision 3 still open) -> outcome of Decision 1 labeled "Decision outcome" (later decision made!), Decision 2 in timeline
    expect(
      resolveScenarioWalkthroughPresentation({
        history: [
          { stageId: 'stage_1', beatId: 'beat_1' },
          { stageId: 'stage_2', beatId: 'beat_2' },
        ],
        completed: false,
        currentStageBeatId: 'beat_4',
        currentBeatId: 'beat_1',
        beatOrder,
        justCommittedIndex: null,
      })
    ).toEqual({
      featuredOutcomeIndex: 0,
      featuredOutcomeLabel: 'Decision outcome',
      timelineEntryIndices: [1],
    });

    // 7. Multi-decision Step (Step 4 owns D3 & D4, like 2.2.1 or 3.3.1):
    //    After D3 on Step 4 -> D3 outcome first ("Latest decision outcome"), D1 & D2 in timeline
    expect(
      resolveScenarioWalkthroughPresentation({
        history: [
          { stageId: 'stage_1', beatId: 'beat_1' },
          { stageId: 'stage_2', beatId: 'beat_2' },
          { stageId: 'stage_3', beatId: 'beat_4' },
        ],
        completed: false,
        currentStageBeatId: 'beat_4',
        currentBeatId: 'beat_4',
        beatOrder,
        justCommittedIndex: 2,
      })
    ).toEqual({
      featuredOutcomeIndex: 2,
      featuredOutcomeLabel: 'Latest decision outcome',
      timelineEntryIndices: [0, 1],
    });

    //    Reload Step 4 while D4 (also Step 4!) is still open -> D4 comes first, D1..D3 in timeline
    expect(
      resolveScenarioWalkthroughPresentation({
        history: [
          { stageId: 'stage_1', beatId: 'beat_1' },
          { stageId: 'stage_2', beatId: 'beat_2' },
          { stageId: 'stage_3', beatId: 'beat_4' },
        ],
        completed: false,
        currentStageBeatId: 'beat_4',
        currentBeatId: 'beat_4',
        beatOrder,
        justCommittedIndex: null,
      })
    ).toEqual({
      featuredOutcomeIndex: null,
      featuredOutcomeLabel: null,
      timelineEntryIndices: [0, 1, 2],
    });

    //    After last choice D4 on Step 4 (completed) -> D4 outcome first ("Latest decision outcome"), D1..D3 in timeline
    expect(
      resolveScenarioWalkthroughPresentation({
        history: [
          { stageId: 'stage_1', beatId: 'beat_1' },
          { stageId: 'stage_2', beatId: 'beat_2' },
          { stageId: 'stage_3', beatId: 'beat_4' },
          { stageId: 'stage_4', beatId: 'beat_4' },
        ],
        completed: true,
        currentStageBeatId: null,
        currentBeatId: 'beat_4',
        beatOrder,
        justCommittedIndex: 3,
      })
    ).toEqual({
      featuredOutcomeIndex: 3,
      featuredOutcomeLabel: 'Latest decision outcome',
      timelineEntryIndices: [0, 1, 2],
    });

    //    Revisit Step 2 after walkthrough completed -> D2 outcome first ("Decision outcome"), D1, D3, D4 in timeline
    expect(
      resolveScenarioWalkthroughPresentation({
        history: [
          { stageId: 'stage_1', beatId: 'beat_1' },
          { stageId: 'stage_2', beatId: 'beat_2' },
          { stageId: 'stage_3', beatId: 'beat_4' },
          { stageId: 'stage_4', beatId: 'beat_4' },
        ],
        completed: true,
        currentStageBeatId: null,
        currentBeatId: 'beat_2',
        beatOrder,
        justCommittedIndex: null,
      })
    ).toEqual({
      featuredOutcomeIndex: 1,
      featuredOutcomeLabel: 'Decision outcome',
      timelineEntryIndices: [0, 2, 3],
    });

    // 8. Walkthrough without Steps (Tutor-built, no beatIds on stages/history):
    //    Reload mid-way -> open decision first, earlier decision in timeline
    expect(
      resolveScenarioWalkthroughPresentation({
        history: [{ stageId: 'tutor_s1' }],
        completed: false,
        currentStageBeatId: undefined,
        currentBeatId: 'beat_1',
        beatOrder,
        justCommittedIndex: null,
      })
    ).toEqual({
      featuredOutcomeIndex: null,
      featuredOutcomeLabel: null,
      timelineEntryIndices: [0],
    });

    //    Reload after all made -> last outcome first ("Latest decision outcome"), earlier decisions in timeline
    expect(
      resolveScenarioWalkthroughPresentation({
        history: [{ stageId: 'tutor_s1' }, { stageId: 'tutor_s2' }],
        completed: true,
        currentStageBeatId: null,
        currentBeatId: 'beat_1',
        beatOrder,
        justCommittedIndex: null,
      })
    ).toEqual({
      featuredOutcomeIndex: 1,
      featuredOutcomeLabel: 'Latest decision outcome',
      timelineEntryIndices: [0],
    });
  });

  it('accepts beat_id in ScenarioWalkthroughAssetSchema and rejects invalid/missing beat_id on multi-Step walkthroughs in validateContentRelease', async () => {
    const parsed = ScenarioWalkthroughAssetSchema.safeParse({
      asset_id: 'asset_test_walk',
      lesson_id: 'topic-1-3-lesson-3',
      widget_kind: 'scenario_walkthrough',
      title: 'Test Walkthrough',
      task_statement_ids: ['1.4'],
      source_refs: [{ ref_type: 'doc_slug', ref_value: 'agent-sdk/hooks', scope_constraint: 'standard' }],
      stages: threeStepStages,
    });
    expect(parsed.success).toBe(true);

    // Validate multi-step walkthrough QA blocker when a stage beat_id is missing or points to a non-referencing beat
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-142-qa-'));
    try {
      await fs.cp(MILESTONE_1_DIR, tmpDir, { recursive: true });
      const lessonPath = path.join(tmpDir, 'lessons/topic-1-3-lesson-3.yaml');
      const lesson = parseYaml(await fs.readFile(lessonPath, 'utf8')) as {
        widget_asset_ids: string[];
        teaching_beats: Array<{ beat_id: string; asset_ids: string[] }>;
      };
      const assetPath = path.join(tmpDir, 'assets/asset_d1_t3_l3_test_walk.yaml');
      await fs.writeFile(
        assetPath,
        stringifyYaml({
          asset_id: 'asset_d1_t3_l3_test_walk',
          lesson_id: 'topic-1-3-lesson-3',
          widget_kind: 'scenario_walkthrough',
          title: 'Multi-step test walkthrough',
          task_statement_ids: ['1.4'],
          source_refs: [{ ref_type: 'doc_slug', ref_value: 'agent-sdk/hooks', scope_constraint: 'standard' }],
          stages: [
            {
              stage_id: 's1',
              beat_id: lesson.teaching_beats[0].beat_id,
              prompt_markdown: 'Decision 1 prompt text.',
              choices: [
                { choice_id: 'a', label: 'Option A', consequence_markdown: 'Outcome A.', next_stage_id: 's2' },
                { choice_id: 'b', label: 'Option B', consequence_markdown: 'Outcome B.', next_stage_id: 's2' },
              ],
            },
            {
              stage_id: 's2',
              // Missing beat_id on a 2-step walkthrough!
              prompt_markdown: 'Decision 2 prompt text.',
              choices: [
                { choice_id: 'c', label: 'Option C', consequence_markdown: 'Outcome C.', next_stage_id: null },
                { choice_id: 'd', label: 'Option D', consequence_markdown: 'Outcome D.', next_stage_id: null },
              ],
            },
          ],
        }),
        'utf8'
      );
      lesson.widget_asset_ids.push('asset_d1_t3_l3_test_walk');
      lesson.teaching_beats[0].asset_ids = ['asset_d1_t3_l3_test_walk'];
      lesson.teaching_beats[1].asset_ids = ['asset_d1_t3_l3_test_walk'];
      await fs.writeFile(lessonPath, stringifyYaml(lesson), 'utf8');

      const manifestPath = path.join(tmpDir, 'release-manifest.yaml');
      const manifest = parseYaml(await fs.readFile(manifestPath, 'utf8')) as { widget_assets: string[] };
      manifest.widget_assets.push('assets/asset_d1_t3_l3_test_walk.yaml');
      await fs.writeFile(manifestPath, stringifyYaml(manifest), 'utf8');

      const report = await validateContentRelease({ publicDir: tmpDir });
      expect(report.ok).toBe(false);
      expect(
        report.blockers.some(
          (b) => b.code === 'INVALID_WALKTHROUGH_BEAT_MAPPING' && b.targetId === 'asset_d1_t3_l3_test_walk'
        )
      ).toBe(true);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('links every stage of all 21 published walkthrough Lessons to its Step (including 3.3.1), updates the 4 specified Try it lines, and keeps look-lock fixture valid', async () => {
    const loaded = await loadContentRelease({
      dir: PUBLIC_CONTENT_DIR,
      publicOnly: true,
      requireApprovals: false,
    });
    const walkthroughLessons = loaded.lessons.filter((b) =>
      b.assets.some((a) => a.asset.widget_kind === 'scenario_walkthrough')
    );
    expect(walkthroughLessons).toHaveLength(21);

    let continuedSteps = 0;
    for (const bundle of walkthroughLessons) {
      const swAssets = bundle.assets.filter((a) => a.asset.widget_kind === 'scenario_walkthrough');
      expect(swAssets).toHaveLength(1);
      const sw = swAssets[0].asset;
      if (sw.widget_kind !== 'scenario_walkthrough') continue;

      const referencingBeats = bundle.lesson.teaching_beats.filter((beat) =>
        beat.asset_ids.includes(sw.asset_id)
      );
      expect(referencingBeats.length).toBeGreaterThanOrEqual(1);
      continuedSteps += referencingBeats.length - 1;

      const referencingBeatIds = new Set(referencingBeats.map((b) => b.beat_id));
      for (const stage of sw.stages) {
        expect(
          stage.beat_id,
          `${bundle.lesson.lesson_id} / ${sw.asset_id} / ${stage.stage_id} missing beat_id`
        ).toBeTruthy();
        expect(
          referencingBeatIds.has(stage.beat_id!),
          `${bundle.lesson.lesson_id} / ${stage.stage_id} beat_id "${stage.beat_id}" does not reference ${sw.asset_id}`
        ).toBe(true);
      }
    }
    expect(continuedSteps).toBe(23);

    // 3.3.1 specific requirement: everything after Decision 1 belongs to Step 4
    const l331 = loaded.lessons.find((b) => b.lesson.lesson_id === 'topic-3-3-lesson-1')!;
    const sw331 = l331.assets.find((a) => a.asset.widget_kind === 'scenario_walkthrough')!.asset;
    if (sw331.widget_kind === 'scenario_walkthrough') {
      const step1BeatId = l331.lesson.teaching_beats[0].beat_id;
      const step4BeatId = l331.lesson.teaching_beats[3].beat_id;
      expect(sw331.stages[0].beat_id).toBe(step1BeatId);
      for (const laterStage of sw331.stages.slice(1)) {
        expect(laterStage.beat_id).toBe(step4BeatId);
      }
    }

    // Part 6: exact 4 "Try it" updates
    const l232 = loaded.lessons.find((b) => b.lesson.lesson_id === 'topic-2-3-lesson-2')!.lesson;
    expect(l232.teaching_beats[1].learner.try_it).toContain(
      '(If you already finished, review Decision 2 at the top or click Start over.)'
    );
    expect(l232.teaching_beats[2].learner.try_it).toContain(
      '(If you already finished, review Decision 3 at the top or click Start over.)'
    );

    const l241 = loaded.lessons.find((b) => b.lesson.lesson_id === 'topic-2-4-lesson-1')!.lesson;
    expect(l241.teaching_beats[3].learner.try_it).toContain(
      '(If you already finished, review Decision 2 at the top or click Start over.)'
    );

    // Public content QA passes with 0 blockers
    const publicReport = await validateContentRelease({
      publicDir: PUBLIC_CONTENT_DIR,
      publicOnly: true,
    });
    expect(publicReport.ok).toBe(true);
    expect(publicReport.blockers).toEqual([]);

    // Look-lock sample course fixture has 2-step walkthrough with beat_ids & passes QA
    const llLoaded = await loadContentRelease({ dir: LOOK_LOCK_CONTENT_DIR, requireApprovals: true });
    const ll411 = llLoaded.lessons.find((b) => b.lesson.lesson_id === 'topic-4-1-lesson-1')!;
    expect(ll411.lesson.teaching_beats).toHaveLength(2);
    const llSw = ll411.assets.find((a) => a.asset.widget_kind === 'scenario_walkthrough')!.asset;
    if (llSw.widget_kind === 'scenario_walkthrough') {
      expect(llSw.stages[0].beat_id).toBe(ll411.lesson.teaching_beats[0].beat_id);
      expect(llSw.stages[1].beat_id).toBe(ll411.lesson.teaching_beats[1].beat_id);
    }
    const llReport = await validateContentRelease({ publicDir: LOOK_LOCK_CONTENT_DIR });
    expect(llReport.ok).toBe(true);
  });

  function renderWalkthrough(
    surfaceId: string,
    createSurfaceMessage: Record<string, unknown>,
    callbacksOverride?: Partial<WidgetCallbacksValue>
  ): string {
    const processor = new MessageProcessor<ComponentApi>(
      [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
      () => {},
      { version: '1.0', reportErrorsOnly: true }
    );
    try {
      processor.processMessages([createSurfaceMessage as unknown as ProcessableMessage]);
      const model = processor.getSurface(surfaceId);
      expect(model).toBeDefined();
      const ctx = new ComponentContext(model!, 'root');
      return renderToStaticMarkup(
        React.createElement(
          WidgetCallbacksContext.Provider,
          {
            value: {
              onDraftChange: () => {},
              onRunSimulation: () => {},
              onSubmitConceptCheck: () => {},
              onTriggerCheckpoint: () => {},
              isTutorStreaming: false,
              hideHeader: true,
              ...callbacksOverride,
            },
          },
          React.createElement(ScenarioWalkthroughView, { context: ctx })
        )
      );
    } finally {
      processor.dispose();
    }
  }

  it('renders outcome box with only Learner choice + closed "What the other options lead to" line, correct "Decision outcome" vs "Latest decision outcome" label, and closed timeline rows with decision numbers', async () => {
    const compiled = compileScenarioWalkthroughSurface({
      surfaceId: 'scn_ui_142',
      title: 'UI Layout Walkthrough',
      stages: threeStepStages,
    });
    const beatOrder = ['beat_1', 'beat_2', 'beat_3', 'beat_4'];

    let surface: ProductionSurfaceRowInternal = {
      sessionId: 'sess_ui_142',
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: 'scenario_walkthrough',
      title: compiled.title,
      publicSnapshot: compiled.createSurfaceMessage,
      state: compiled.state,
      revision: 1,
      isActiveStageTab: true,
      displayOrder: 0,
      serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T00:00:00.000Z',
    };

    // Commit Decision 1 (beat_1)
    const c1 = executeDeterministicRpcHandler({
      fn: 'commitScenarioStage',
      surface,
      submissionId: 'sub_ui_1',
      args: { stageId: 'stage_1', choiceId: 'c1_good' },
    });
    surface = { ...surface, publicSnapshot: c1.nextCreateSurfaceMessage, state: c1.nextState, revision: 2 };

    // A. Step 2 opens after Decision 1 -> Decision 2 directly under progress dots, NO outcome box, 1 closed timeline row for Decision 1
    const step2OpenHtml = renderWalkthrough(surface.surfaceId, surface.publicSnapshot, {
      activeBeatId: 'beat_2',
      beatOrder,
    });
    expect(step2OpenHtml).not.toContain('data-testid="scenario-latest-outcome"');
    expect(step2OpenHtml).toContain('data-testid="scenario-active-stage"');
    expect(step2OpenHtml).toContain('Committed decision timeline');
    expect(step2OpenHtml).toContain('data-testid="scenario-history-entry-0"');
    expect(step2OpenHtml).toContain('<details');
    expect(step2OpenHtml).not.toMatch(/<details[^>]*\bopen(?:\s|=|>)/);
    // Order: progress dots -> active stage -> timeline
    expect(step2OpenHtml.indexOf('data-testid="scenario-stage-progress"')).toBeLessThan(
      step2OpenHtml.indexOf('data-testid="scenario-active-stage"')
    );
    expect(step2OpenHtml.indexOf('data-testid="scenario-active-stage"')).toBeLessThan(
      step2OpenHtml.indexOf('data-testid="scenario-decision-history"')
    );

    // B. Step 1 reloaded while Decision 2 (later Step) is open ->
    //    Outcome box ("Latest decision outcome") at top with ONLY Learner's choice outside <details>,
    //    closed line "What the other options lead to" with Situation + other option + "Ask Tutor about this decision",
    //    open Decision 2 below, and ZERO timeline rows (timeline hidden!)
    const step1ReloadHtml = renderWalkthrough(surface.surfaceId, surface.publicSnapshot, {
      activeBeatId: 'beat_1',
      beatOrder,
    });
    expect(step1ReloadHtml).toContain('Latest decision outcome');
    expect(step1ReloadHtml).toContain('What the other options lead to');
    expect(step1ReloadHtml).toContain('SAFE_CONSEQUENCE_1');
    // Other option consequence + Situation + Ask Tutor are INSIDE the closed <details> in the outcome box
    const detailsStart = step1ReloadHtml.indexOf('<details');
    expect(detailsStart).toBeGreaterThan(0);
    const beforeDetails = step1ReloadHtml.slice(0, detailsStart);
    const insideDetails = step1ReloadHtml.slice(detailsStart, step1ReloadHtml.indexOf('</details>') + 10);
    expect(beforeDetails).toContain('SAFE_CONSEQUENCE_1');
    expect(beforeDetails).not.toContain('RISKY_CONSEQUENCE_1');
    expect(insideDetails).toContain('Context for decision 1.');
    expect(insideDetails).toContain('RISKY_CONSEQUENCE_1');
    expect(insideDetails).toContain('Ask Tutor about this decision');
    // Open Decision 2 stays below outcome box; timeline is completely hidden (0 other rows)
    expect(step1ReloadHtml.indexOf('data-testid="scenario-latest-outcome"')).toBeLessThan(
      step1ReloadHtml.indexOf('data-testid="scenario-active-stage"')
    );
    expect(step1ReloadHtml).not.toContain('Committed decision timeline');
    expect(step1ReloadHtml).not.toContain('data-testid="scenario-risk-legend"');
    expect(step1ReloadHtml).not.toContain('data-testid="scenario-decision-history"');

    // Commit Decision 2 (beat_2) and Decision 3 (beat_4) -> completed!
    const c2 = executeDeterministicRpcHandler({
      fn: 'commitScenarioStage',
      surface,
      submissionId: 'sub_ui_2',
      args: { stageId: 'stage_2', choiceId: 'c2_bad' },
    });
    surface = { ...surface, publicSnapshot: c2.nextCreateSurfaceMessage, state: c2.nextState, revision: 3 };
    const c3 = executeDeterministicRpcHandler({
      fn: 'commitScenarioStage',
      surface,
      submissionId: 'sub_ui_3',
      args: { stageId: 'stage_3', choiceId: 'c3_good' },
    });
    surface = { ...surface, publicSnapshot: c3.nextCreateSurfaceMessage, state: c3.nextState, revision: 4 };

    // C. Step 4 (last Step) when completed ->
    //    Progress dots -> Decision 3 outcome ("Latest decision outcome") -> Complete box -> Closed rows 1 & 2
    const step4CompleteHtml = renderWalkthrough(surface.surfaceId, surface.publicSnapshot, {
      activeBeatId: 'beat_4',
      beatOrder,
    });
    expect(step4CompleteHtml).toContain('Latest decision outcome');
    expect(step4CompleteHtml).toContain('SAFE_CONSEQUENCE_3');
    expect(step4CompleteHtml).toContain('data-testid="scenario-completed-banner"');
    expect(step4CompleteHtml).toContain('data-testid="scenario-history-entry-0"');
    expect(step4CompleteHtml).toContain('data-testid="scenario-history-entry-1"');
    expect(step4CompleteHtml).not.toContain('data-testid="scenario-history-entry-2"');
    expect(step4CompleteHtml.indexOf('data-testid="scenario-latest-outcome"')).toBeLessThan(
      step4CompleteHtml.indexOf('data-testid="scenario-completed-banner"')
    );
    expect(step4CompleteHtml.indexOf('data-testid="scenario-completed-banner"')).toBeLessThan(
      step4CompleteHtml.indexOf('data-testid="scenario-decision-history"')
    );

    // D. Step 1 revisited when all 3 are made ->
    //    Outcome box for Decision 1 labeled "Decision outcome" (NOT "Latest decision outcome"!) ->
    //    Complete box -> Closed rows 2 & 3 (with circles 2 and 3, NOT 1!)
    const step1CompleteHtml = renderWalkthrough(surface.surfaceId, surface.publicSnapshot, {
      activeBeatId: 'beat_1',
      beatOrder,
    });
    expect(step1CompleteHtml).toContain('Decision outcome');
    expect(step1CompleteHtml).not.toContain('Latest decision outcome');
    expect(step1CompleteHtml).toContain('SAFE_CONSEQUENCE_1');
    expect(step1CompleteHtml).not.toContain('data-testid="scenario-history-entry-0"');
    expect(step1CompleteHtml).toContain('data-testid="scenario-history-entry-1"');
    expect(step1CompleteHtml).toContain('data-testid="scenario-history-entry-2"');

    // E. Static design-token guard: outside-token counts never increase above baseline
    const baselineTokens = JSON.parse(
      await fs.readFile(path.resolve(process.cwd(), 'tests/visual/design-tokens.baseline.json'), 'utf8')
    ) as {
      themeTokens?: Record<string, string>;
      outsideTokenTextSizes: Record<string, number>;
      outsideTokenColors: Record<string, number>;
    };
    const currentStatic = extractStaticDesignSnapshot(process.cwd());
    const baseCanvasHex = baselineTokens.themeTokens?.['--color-canvas']?.toLowerCase();
    const currentCanvasHex = currentStatic.themeTokens['--color-canvas']?.toLowerCase();
    for (const [k, count] of Object.entries(currentStatic.outsideTokenTextSizes)) {
      expect(count, `Outside-token text size ${k} exceeded baseline`).toBeLessThanOrEqual(
        baselineTokens.outsideTokenTextSizes[k] ?? 0
      );
    }
    for (const [k, count] of Object.entries(currentStatic.outsideTokenColors)) {
      const migratedCanvasBudget =
        baseCanvasHex && currentCanvasHex && k.toLowerCase() === currentCanvasHex
          ? baselineTokens.outsideTokenColors[baseCanvasHex]
          : undefined;
      expect(count, `Outside-token color ${k} exceeded baseline`).toBeLessThanOrEqual(
        baselineTokens.outsideTokenColors[k] ?? migratedCanvasBudget ?? 0
      );
    }
  });
});
