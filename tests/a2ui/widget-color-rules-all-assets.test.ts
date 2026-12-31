import fs from 'node:fs';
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
import { beforeAll, describe, expect, it } from 'vitest';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import {
  ArchitectureDiagramView,
  computeDagLayers,
} from '@/components/a2ui/widgets/ArchitectureDiagram';
import {
  EDGE_KIND_META,
  FILE_KIND_META,
  normalizeWidgetRole,
  OUTCOME_META,
  RISK_META,
  SEVERITY_META,
  WIDGET_ROLE_META,
} from '@/components/a2ui/widgets/shared';
import { validateConfigFiles } from '@/lib/a2ui/config-inspector';
import {
  computeRemainingStageRange,
  normalizeScenarioStages,
  projectPublicScenarioStage,
} from '@/lib/a2ui/scenario-walkthrough';
import {
  compileArchitectureDiagramSurface,
  compileConceptCheckSurface,
} from '@/lib/a2ui/server-compiler';
import {
  createInitialSimulationMachineState,
  executeDeclarativeSimulationStep,
  runHookLifecycleSimulation,
  SIMULATION_ARCHETYPE_TABLES,
} from '@/lib/a2ui/simulations';
import { loadContentRelease } from '@/lib/content/loader';
import { checkConfigAssetValidationRules } from '@/lib/content/qa/config-rules-check';
import type { WidgetAssetDocument } from '@/lib/content/schemas';
import { resolveQuickCheckExamDomain } from '@/lib/lesson/step-widgets';
import {
  ownLessonsOf,
  resolveCourseSweepPaths,
  resolveSweepCourses,
  type CourseSweepEntry,
  type ResolvedCourseSweepPaths,
} from '../helpers/course-registry';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function countYamlFiles(dir: string): number {
  let count = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) count += countYamlFiles(full);
    else if (entry.name.endsWith('.yaml')) count += 1;
  }
  return count;
}

function renderArchitectureHtml(compiled: {
  surfaceId: string;
  createSurfaceMessage: Record<string, unknown>;
}): string {
  const processor = new MessageProcessor<ComponentApi>(
    [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
    () => {},
    { version: '1.0', reportErrorsOnly: true }
  );
  try {
    processor.processMessages([compiled.createSurfaceMessage as unknown as ProcessableMessage]);
    const model = processor.getSurface(compiled.surfaceId)!;
    const ctx = new ComponentContext(model, 'root');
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
          },
        },
        React.createElement(ArchitectureDiagramView, { context: ctx })
      )
    );
  } finally {
    processor.dispose();
  }
}

describe('Widget color rules & diagnostics across all real YAML assets', () => {
  interface CourseAssetSet {
    course: CourseSweepEntry;
    paths: ResolvedCourseSweepPaths;
    assets: WidgetAssetDocument[];
    taskStatementToDomain: ReadonlyMap<string, string>;
  }

  let courseSets: CourseAssetSet[] = [];
  let allAssets: WidgetAssetDocument[] = [];
  let hasCcarF = false;
  let ccarFAssetIds = new Set<string>();

  beforeAll(async () => {
    const courses = resolveSweepCourses();
    courseSets = [];
    const combined: WidgetAssetDocument[] = [];

    for (const course of courses) {
      if (course.examCode === 'ccar-f') hasCcarF = true;
      const paths = resolveCourseSweepPaths(course);
      const release = await loadContentRelease({
        dir: paths.contentDir,
        publicOnly: true,
        requireApprovals: false,
      });
      const taskStatementToDomain = new Map(
        release.syllabus.task_statements.map((ts) => [ts.task_statement_id, ts.domain_id] as const)
      );
      const byId = new Map<string, WidgetAssetDocument>();
      for (const lessonBundle of ownLessonsOf(release)) {
        for (const loadedAsset of lessonBundle.assets) {
          byId.set(loadedAsset.asset.asset_id, loadedAsset.asset);
        }
      }
      const courseAssets = Array.from(byId.values()).sort((a, b) =>
        a.asset_id.localeCompare(b.asset_id)
      );
      courseSets.push({ course, paths, assets: courseAssets, taskStatementToDomain });
      combined.push(...courseAssets);
      if (course.examCode === 'ccar-f') ccarFAssetIds = new Set(byId.keys());
    }
    allAssets = combined;
  });

  it('loads every YAML widget asset under every registered course assetsDir via loadContentRelease, none left over', () => {
    expect(courseSets.length).toBeGreaterThan(0);
    for (const { course, paths, assets } of courseSets) {
      const onDiskCount = countYamlFiles(paths.assetsDir);
      // A Course with no Lessons yet (ccdv-f before its first Topic) must have no assets either.
      expect(onDiskCount > 0, `${course.examCode} has on-disk assets`).toBe(
        course.expectedLessonCount > 0
      );
      expect(assets, `${course.examCode} loaded asset count`).toHaveLength(onDiskCount);
    }
  });

  it('verifies every architecture_diagram asset passes computeDagLayers and resolves valid display roles', async () => {
    const byId = new Map<
      string,
      Extract<WidgetAssetDocument, { widget_kind: 'architecture_diagram' }>
    >();
    for (const asset of allAssets) {
      if (asset.widget_kind === 'architecture_diagram') {
        byId.set(asset.asset_id, asset);
      }
    }
    // Public Lesson 1.1.1 retired the last public architecture_diagram asset (#160/#161),
    // so also include the look-lock fixture diagram to keep architecture_diagram coverage active.
    const lookLockRelease = await loadContentRelease({
      dir: path.join(REPO_ROOT, 'content/fixtures/look-lock'),
      publicOnly: true,
      requireApprovals: false,
    });
    for (const bundle of lookLockRelease.lessons) {
      for (const loaded of bundle.assets) {
        if (loaded.asset.widget_kind === 'architecture_diagram') {
          byId.set(loaded.asset.asset_id, loaded.asset);
        }
      }
    }
    const diagrams = Array.from(byId.values());
    expect(diagrams.length).toBeGreaterThan(0);

    for (const asset of diagrams) {
      const nodes = asset.nodes.map((n) => ({
        id: n.id,
        label: n.label,
        role: n.role,
        detail: n.detail ?? '',
      }));
      const edges = asset.edges.map((e, idx) => ({
        id: `edge_${idx}_${e.from}_${e.to}`,
        from: e.from,
        to: e.to,
        label: e.label,
        kind: e.kind,
        detail: '',
      }));

      // Every node role & edge kind resolves to a valid visual metadata entry
      for (const node of asset.nodes) {
        const roleKey = normalizeWidgetRole(node.role);
        expect(
          WIDGET_ROLE_META[roleKey],
          `${asset.asset_id} node "${node.id}" role "${node.role}" must resolve to WIDGET_ROLE_META`
        ).toBeDefined();
      }
      for (const edge of asset.edges) {
        expect(
          edge.kind in EDGE_KIND_META,
          `${asset.asset_id} edge ${edge.from}->${edge.to} kind "${edge.kind}" must exist in EDGE_KIND_META`
        ).toBe(true);
      }

      // computeDagLayers completes without throwing and places every node exactly once
      const layers = computeDagLayers(nodes, edges);
      const placedIds = layers.flatMap((layer) => layer.map((n) => n.id));
      expect(placedIds.sort(), `${asset.asset_id} computeDagLayers node preservation`).toEqual(
        nodes.map((n) => n.id).sort()
      );

      // Full widget render succeeds, every box names its role in its role colour, and there is no separate legend
      const compiled = compileArchitectureDiagramSurface({
        surfaceId: asset.asset_id,
        title: asset.title,
        subtitle: asset.subtitle,
        layout: asset.layout,
        nodes: asset.nodes,
        edges: asset.edges.map((e, idx) => ({
          id: `edge_${idx}_${e.from}_${e.to}`,
          ...e,
        })),
      });
      const html = renderArchitectureHtml(compiled);
      expect(html).toContain('data-testid="architecture-diagram-widget"');
      expect(html).not.toContain('data-testid="architecture-role-legend"');
      expect(html).not.toContain('before:bg-role-');
      expect(html).toContain('text-role-');
      expect(html).not.toMatch(/class="[^"]*\bundefined\b[^"]*"/);
      for (const node of asset.nodes) {
        expect(html).toContain(`data-testid="arch-node-${node.id}"`);
      }
    }
  });

  it('draws a pipeline edge forward and only true loop-backs as back edges when a node has several inputs', () => {
    const node = <R extends string>(id: string, role: R) => ({ id, label: id, role, detail: '' });
    const nodes = [
      node('ci_trigger', 'user'),
      node('headless_cli', 'agent'),
      node('perm_boundary', 'policy'),
      node('repo_tools', 'tool'),
      node('schema_gate', 'policy'),
      node('merge_check', 'tool'),
    ];
    const edges = (
      [
        ['ci_trigger', 'headless_cli', 'data'],
        ['headless_cli', 'perm_boundary', 'data'],
        ['perm_boundary', 'repo_tools', 'allow'],
        ['perm_boundary', 'headless_cli', 'deny'],
        ['repo_tools', 'headless_cli', 'data'],
        ['headless_cli', 'schema_gate', 'data'],
        ['schema_gate', 'merge_check', 'data'],
        ['headless_cli', 'merge_check', 'escalate'],
      ] as const
    ).map(([from, to, kind], idx) => ({
      id: `edge_${idx}_${from}_${to}`,
      from,
      to,
      label: `${from} to ${to}`,
      kind,
      detail: '',
    }));

    const layerById = new Map<string, number>();
    computeDagLayers(nodes, edges).forEach((layer, idx) => {
      for (const n of layer) layerById.set(n.id, idx);
    });
    expect(layerById.get('schema_gate')!).toBeLessThan(layerById.get('merge_check')!);
    expect(
      edges
        .filter((e) => layerById.get(e.to)! <= layerById.get(e.from)!)
        .map((e) => `${e.from}->${e.to}`)
    ).toEqual(['perm_boundary->headless_cli', 'repo_tools->headless_cli']);

    const html = renderArchitectureHtml(
      compileArchitectureDiagramSurface({
        surfaceId: 'pipeline_fixture',
        title: 'Pipeline fixture',
        layout: 'dag_lr',
        nodes,
        edges,
      })
    );
    const forward = edges.find((e) => e.from === 'schema_gate')!;
    expect(html).toContain(`data-testid="arch-edge-${forward.id}" data-edge-direction="forward"`);
  });

  it('verifies every simulation_lab asset maps cleanly to OUTCOME_META and checks inject_tool_error, append_verbose_tool_outputs, and inject_semantic_mismatch', () => {
    const sims = allAssets.filter(
      (a): a is Extract<WidgetAssetDocument, { widget_kind: 'simulation_lab' }> =>
        a.widget_kind === 'simulation_lab'
    );
    if (hasCcarF) {
      expect(sims).toHaveLength(5);
    }

    const seenArchetypes = new Set<string>();

    for (const asset of sims) {
      seenArchetypes.add(asset.archetype);
      const table = SIMULATION_ARCHETYPE_TABLES[asset.archetype];
      expect(table, `Missing simulation table for ${asset.asset_id}`).toBeDefined();

      // Every transition outcome across the entire archetype state table must be a valid OUTCOME_META key,
      // and every inject_* fault event must declare kind === 'fault'
      for (const [stateId, stateSpec] of Object.entries(table.states)) {
        for (const tr of stateSpec.transitions) {
          expect(
            tr.outcome in OUTCOME_META,
            `${asset.asset_id} (${asset.archetype}) ${stateId} -> ${tr.event} has unmapped outcome "${tr.outcome}"`
          ).toBe(true);
          if (tr.event.startsWith('inject_')) {
            expect(
              tr.kind,
              `${asset.asset_id} (${asset.archetype}) ${tr.event} must have kind === 'fault'`
            ).toBe('fault');
          }
        }
      }

      // Initial state constructs cleanly with authored initial_state variables
      const initialVars =
        asset.initial_state &&
        typeof asset.initial_state.variables === 'object' &&
        asset.initial_state.variables !== null
          ? (asset.initial_state.variables as Record<string, unknown>)
          : undefined;
      const initial = createInitialSimulationMachineState(asset.archetype, {
        variables: initialVars,
      });
      expect(initial.currentState).toBe(table.initialState);
      expect(initial.availableEvents.length).toBeGreaterThan(0);

      if (asset.archetype === 'hook_lifecycle') {
        const failRun = runHookLifecycleSimulation(
          {
            requireIdentityGate: false,
            refundThresholdUsd: 1000,
            preToolUseAction: 'prompt_only',
            postToolUseNormalize: false,
            handoffFields: {
              customerId: true,
              rootCause: false,
              refundAmount: true,
              recommendedAction: false,
            },
            learnerNotes: '',
          },
          'sub_hook_fail',
          0,
          initialVars
        );
        for (const step of failRun.steps) {
          expect(step.decision in OUTCOME_META).toBe(true);
        }

        const passRun = runHookLifecycleSimulation(
          {
            requireIdentityGate: true,
            refundThresholdUsd: 500,
            preToolUseAction: 'deny_and_escalate',
            postToolUseNormalize: true,
            handoffFields: {
              customerId: true,
              rootCause: true,
              refundAmount: true,
              recommendedAction: true,
            },
            learnerNotes: '',
          },
          'sub_hook_pass',
          1,
          initialVars
        );
        expect(passRun.passed).toBe(true);
        for (const step of passRun.steps) {
          expect(step.decision in OUTCOME_META).toBe(true);
        }
      }
    }

    if (hasCcarF) {
      expect(seenArchetypes).toEqual(
        new Set([
          'agentic_loop',
          'hook_lifecycle',
          'tool_choice_router',
          'context_compaction',
          'validation_retry',
        ])
      );
    }

    // 1. agentic_loop: inject_tool_error emits outcome 'tool_error'
    let loopMachine = createInitialSimulationMachineState('agentic_loop');
    loopMachine = executeDeclarativeSimulationStep({
      archetype: 'agentic_loop',
      currentMachine: loopMachine,
      args: { action: 'step', event: 'send_user_request' },
      submissionId: 'sub_loop_1',
      nowIso: '2026-12-26T00:00:00Z',
    }).machine;
    loopMachine = executeDeclarativeSimulationStep({
      archetype: 'agentic_loop',
      currentMachine: loopMachine,
      args: { action: 'step', event: 'model_returns_tool_use' },
      submissionId: 'sub_loop_2',
      nowIso: '2026-12-26T00:00:01Z',
    }).machine;
    const toolErrEvent = loopMachine.availableEvents.find((e) => e.id === 'inject_tool_error');
    expect(toolErrEvent?.kind).toBe('fault');
    loopMachine = executeDeclarativeSimulationStep({
      archetype: 'agentic_loop',
      currentMachine: loopMachine,
      args: { action: 'inject', event: 'inject_tool_error' },
      submissionId: 'sub_loop_3',
      nowIso: '2026-12-26T00:00:02Z',
    }).machine;
    expect(loopMachine.trace.at(-1)?.outcome).toBe('tool_error');
    expect(OUTCOME_META.tool_error.label).toBe('Error reported');

    // 2. context_compaction: first append_verbose_tool_outputs stays healthy (allow), second emits 'over_budget'
    const compactInit = createInitialSimulationMachineState('context_compaction');
    const compactMid = executeDeclarativeSimulationStep({
      archetype: 'context_compaction',
      currentMachine: compactInit,
      args: { action: 'step', event: 'append_verbose_tool_outputs' },
      submissionId: 'sub_compact_1',
      nowIso: '2026-12-26T00:00:00Z',
    }).machine;
    expect(compactMid.trace.at(-1)?.outcome).toBe('allow');
    const compactNext = executeDeclarativeSimulationStep({
      archetype: 'context_compaction',
      currentMachine: compactMid,
      args: { action: 'step', event: 'append_verbose_tool_outputs' },
      submissionId: 'sub_compact_2',
      nowIso: '2026-12-26T00:00:01Z',
    }).machine;
    expect(compactNext.trace.at(-1)?.outcome).toBe('over_budget');
    expect(OUTCOME_META.over_budget.label).toBe('Over budget');

    // 3. validation_retry: inject_misread_charge & inject_waived_fee have kind === 'fault' and emit 'check_error'
    const valInit = createInitialSimulationMachineState('validation_retry');
    const valValidating = executeDeclarativeSimulationStep({
      archetype: 'validation_retry',
      currentMachine: valInit,
      args: { action: 'step', event: 'generate_candidate' },
      submissionId: 'sub_val_1',
      nowIso: '2026-12-26T00:00:00Z',
    }).machine;
    for (const evId of ['inject_misread_charge', 'inject_waived_fee']) {
      const mismatchEvent = valValidating.availableEvents.find((e) => e.id === evId);
      expect(mismatchEvent).toBeDefined();
      expect(mismatchEvent?.kind).toBe('fault');
      const valFaulted = executeDeclarativeSimulationStep({
        archetype: 'validation_retry',
        currentMachine: valValidating,
        args: { action: 'inject', event: evId },
        submissionId: `sub_val_${evId}`,
        nowIso: '2026-12-26T00:00:01Z',
      }).machine;
      expect(valFaulted.trace.at(-1)?.outcome).toBe('check_error');
      expect(valFaulted.trace.at(-1)?.passed).toBe(true);
    }
  });

  it('verifies every config_inspector tool_schema_json asset reports both input_schema and nested property/required errors on initial validation without early return', () => {
    const inspectors = allAssets.filter(
      (a): a is Extract<WidgetAssetDocument, { widget_kind: 'config_inspector' }> =>
        a.widget_kind === 'config_inspector'
    );
    if (hasCcarF) {
      expect(inspectors.length).toBeGreaterThan(0);
    }

    const verifiedAltKeyToolSchemaAssets = new Set<string>();
    let totalToolSchemaTabs = 0;

    for (const asset of inspectors) {
      for (const tab of asset.tabs) {
        expect(
          tab.file_kind in FILE_KIND_META,
          `${asset.asset_id} tab "${tab.id}" file_kind "${tab.file_kind}" must exist in FILE_KIND_META`
        ).toBe(true);

        const validation = validateConfigFiles({
          files: [
            {
              fileId: tab.id,
              path: tab.path ?? tab.label,
              format: tab.file_kind,
              content: tab.content,
              referenceContent: tab.reference_content,
            },
          ],
          nowIso: '2026-12-26T00:00:00.000Z',
        });

        // Every emitted diagnostic must map to a valid SEVERITY_META key and 1-based line
        for (const diag of validation.diagnostics) {
          expect(diag.severity in SEVERITY_META).toBe(true);
          expect(diag.line).toBeGreaterThanOrEqual(1);
        }

        if (tab.file_kind === 'tool_schema_json') {
          totalToolSchemaTabs += 1;
          const codes = new Set(validation.diagnostics.map((d) => d.code));
          const parsedStarter = JSON.parse(tab.content) as Record<string, unknown>;
          const usesAltSchemaKey =
            !('input_schema' in parsedStarter) &&
            ('parameters' in parsedStarter || 'inputSchema' in parsedStarter);

          if (usesAltSchemaKey) {
            verifiedAltKeyToolSchemaAssets.add(asset.asset_id);
            // Must emit BOTH the top-level input_schema error AND nested property/required diagnostics
            expect(
              codes.has('TOOL_SCHEMA_USE_INPUT_SCHEMA'),
              `${asset.asset_id}:${tab.id} must report TOOL_SCHEMA_USE_INPUT_SCHEMA`
            ).toBe(true);
            // for every nested fault that the starter really has (no early return).
            const schema = (parsedStarter.parameters ?? parsedStarter.inputSchema) as {
              properties?: Record<string, { type?: unknown; items?: unknown; description?: unknown }>;
              required?: string[];
            };
            const properties = schema.properties ?? {};
            const nestedFaults = {
              TOOL_SCHEMA_REQUIRED_NOT_IN_PROPERTIES: (schema.required ?? []).some(
                (name) => !(name in properties)
              ),
              TOOL_SCHEMA_ARRAY_MISSING_ITEMS: Object.values(properties).some(
                (prop) => prop.type === 'array' && !prop.items
              ),
              TOOL_SCHEMA_MISSING_PROP_DESCRIPTION: Object.values(properties).some(
                (prop) => !prop.description
              ),
            };
            // At least one of them must be an error, not only a missing description
            expect(
              nestedFaults.TOOL_SCHEMA_REQUIRED_NOT_IN_PROPERTIES ||
                nestedFaults.TOOL_SCHEMA_ARRAY_MISSING_ITEMS,
              `${asset.asset_id}:${tab.id} must have a nested structural fault to report`
            ).toBe(true);
            for (const [code, present] of Object.entries(nestedFaults)) {
              expect(
                codes.has(code),
                `${asset.asset_id}:${tab.id} must report ${code} exactly when the starter has that fault`
              ).toBe(present);
            }
          } else if (asset.asset_id === 'asset_d2_t1_l1_description_inspector') {
            // Step 1 of 2.1.1 (#115): the schema is valid on purpose, only the description is weak.
            // Its own validation_rules fail the starter (see config-validation-rules.test.ts).
            expect([...codes]).toEqual(['TOOL_SCHEMA_SPARSE_DESCRIPTION']);
            expect(asset.validation_rules.length).toBeGreaterThan(0);
          } else if (validation.valid && !ccarFAssetIds.has(asset.asset_id)) {
            // Outside Architect Foundations a form may break only a rule of its own Lesson.
            expect(checkConfigAssetValidationRules(asset).errors, asset.asset_id).toEqual([]);
          } else {
            expect(validation.valid).toBe(false);
            expect(
              codes.has('TOOL_SCHEMA_ARRAY_MISSING_ITEMS') ||
                codes.has('TOOL_SCHEMA_MISSING_PROP_DESCRIPTION')
            ).toBe(true);
          }

          // Every tool_schema_json reference_content must validate cleanly with 0 errors/warnings
          if (tab.reference_content) {
            const refValidation = validateConfigFiles({
              files: [
                {
                  fileId: tab.id,
                  path: tab.path ?? tab.label,
                  format: tab.file_kind,
                  content: tab.reference_content,
                },
              ],
              nowIso: '2026-12-26T00:00:00.000Z',
            });
            expect(
              refValidation.valid,
              `${asset.asset_id}:${tab.id} reference_content must pass validation`
            ).toBe(true);
            expect(refValidation.diagnostics).toEqual([]);
          }
        }
      }
    }

    if (hasCcarF) {
      expect(totalToolSchemaTabs).toBeGreaterThanOrEqual(4);
      expect(verifiedAltKeyToolSchemaAssets).toEqual(
        new Set([
          'asset_d2_t1_l1_tool_schema_inspector',
          'asset_d4_t2_l1_schema_inspector',
          'asset_d4_t2_l3_ex3_schema_inspector',
        ])
      );
    }
  });

  it('verifies every scenario_walkthrough and concept_check asset across all registered courses has valid risk and option metadata', () => {
    const walkthroughs = allAssets.filter(
      (a): a is Extract<WidgetAssetDocument, { widget_kind: 'scenario_walkthrough' }> =>
        a.widget_kind === 'scenario_walkthrough'
    );
    const checksWithCourse = courseSets.flatMap(({ course, assets, taskStatementToDomain }) =>
      assets
        .filter(
          (a): a is Extract<WidgetAssetDocument, { widget_kind: 'concept_check' }> =>
            a.widget_kind === 'concept_check'
        )
        .map((asset) => ({ course, asset, taskStatementToDomain }))
    );

    if (hasCcarF) {
      expect(walkthroughs.length).toBeGreaterThan(0);
    }
    expect(checksWithCourse.length).toBeGreaterThan(0);

    // Every scenario_walkthrough stage & choice has valid RISK_META risk_level and clean public projection
    for (const asset of walkthroughs) {
      const stageIds = new Set(asset.stages.map((s) => s.stage_id));
      for (const stage of asset.stages) {
        expect(stage.choices.length).toBeGreaterThanOrEqual(2);
        for (const choice of stage.choices) {
          expect(
            choice.risk_level !== undefined && choice.risk_level in RISK_META,
            `${asset.asset_id} stage "${stage.stage_id}" choice "${choice.choice_id}" must have a valid risk_level in RISK_META`
          ).toBe(true);
          if (choice.next_stage_id) {
            expect(stageIds.has(choice.next_stage_id)).toBe(true);
          }
        }
      }

      const normalized = normalizeScenarioStages(
        asset.stages.map((s) => ({
          stageId: s.stage_id,
          title: s.title,
          prompt: s.prompt_markdown,
          contextNote: s.context_note,
          choices: s.choices.map((c) => ({
            choiceId: c.choice_id,
            label: c.label,
            summary: c.summary,
            consequence: c.consequence_markdown,
            tradeoffNote: c.tradeoff_note,
            riskLevel: c.risk_level,
            nextStageId: c.next_stage_id ?? null,
          })),
        }))
      );
      const range = computeRemainingStageRange(normalized, normalized[0].stageId);
      expect(range.min).toBeGreaterThanOrEqual(1);
      expect(range.max).toBeGreaterThanOrEqual(range.min);

      const projected = projectPublicScenarioStage(normalized[0]);
      for (const pubChoice of projected.choices) {
        expect('consequence' in pubChoice).toBe(false);
        expect('tradeoffNote' in pubChoice).toBe(false);
        expect('riskLevel' in pubChoice).toBe(false);
      }
    }

    // Every concept_check has valid check_kind, unique options, valid answer key, rationales, and zero pre-submit secret leakage
    const validCheckKinds = new Set(['single_choice', 'multi_select', 'spot_the_bug']);
    for (const { course, asset, taskStatementToDomain } of checksWithCourse) {
      expect(validCheckKinds.has(asset.check_kind), `${course.examCode}:${asset.asset_id}`).toBe(
        true
      );
      expect(asset.options.length).toBeGreaterThanOrEqual(2);

      const optionIds = new Set(asset.options.map((o) => o.option_id));
      expect(optionIds.size).toBe(asset.options.length);

      const correctIds = asset.server_only.correct_option_ids;
      if (asset.check_kind === 'single_choice' || asset.check_kind === 'spot_the_bug') {
        expect(correctIds).toHaveLength(1);
      } else {
        expect(correctIds.length).toBeGreaterThanOrEqual(1);
      }
      if (asset.check_kind === 'spot_the_bug') {
        expect(asset.code_snippet && asset.code_snippet.trim().length).toBeGreaterThanOrEqual(4);
      }

      for (const cid of correctIds) {
        expect(optionIds.has(cid)).toBe(true);
      }
      for (const opt of asset.options) {
        const rationale = asset.server_only.per_option_rationales[opt.option_id];
        expect(typeof rationale === 'string' && rationale.trim().length > 0).toBe(true);
      }

      const examDomain = resolveQuickCheckExamDomain(
        asset.task_statement_ids[0],
        taskStatementToDomain
      );
      const compiled = compileConceptCheckSurface({
        surfaceId: asset.asset_id,
        checkId: asset.check_id,
        checkKind: asset.check_kind,
        prompt: asset.prompt_markdown,
        codeSnippet: asset.code_snippet,
        codeLanguage: asset.code_language,
        examDomain,
        taskStatement: asset.task_statement_ids[0],
        options: asset.options.map((o) => ({
          id: o.option_id,
          label: o.label,
        })),
        answerKey: correctIds[0],
        correctOptionIds: correctIds,
        rationale: asset.server_only.explanation_summary,
        perOptionRationales: asset.server_only.per_option_rationales,
        citationIndices: [],
      });
      const serialized = JSON.stringify(compiled.createSurfaceMessage);
      expect(serialized).not.toContain('correctOptionId');
      expect(serialized).not.toContain('perOptionRationales');
    }
  });
});
