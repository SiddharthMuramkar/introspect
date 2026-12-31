import type {
  ConceptCheckGradingResult,
  ConfigValidationResult,
  RpcFn,
  ScenarioCommitResult,
  SimulationConfigDraft,
  SimulationMachineState,
  SimulationRunResult,
} from '@/lib/contracts';
import {
  compileArchitectureDiagramSurface,
  compileConceptCheckSurface,
  compileConfigInspectorSurface,
  compileLabSurface,
  compileScenarioWalkthroughSurface,
  compileSimulationLabSurface,
  extractSurfaceState,
  validateA2uiMessages,
  type ConceptCheckServerSecrets,
} from '@/lib/a2ui/server-compiler';
import { executeDeterministicRpcHandler } from '@/lib/a2ui/rpc-handlers';
import { assertZeroSecretsSerialized } from '@/lib/a2ui/redaction';
import { SIMULATION_ARCHETYPE_TABLES } from '@/lib/a2ui/simulations';
import type { ProductionSurfaceRowInternal } from '@/lib/a2ui/surface-store';
import { assertNoSecretFields, stripConceptCheckSecrets } from '@/lib/content/projections';
import type { WidgetAssetDocument } from '@/lib/content/schemas';
import type { LabSurfaceFields } from '@/lib/labs/engine';
import type { LabWidgetKind } from '@/lib/labs/kinds';
import { getLabForm } from '@/lib/labs/registry';
import type { LabPlayer } from '@/lib/labs/shared/form';
import { extractInitialSimulationVariables } from '@/lib/lesson/step-widgets';

export interface WidgetQaDryRunResult {
  ok: boolean;
  assetId: string;
  widgetKind: WidgetAssetDocument['widget_kind'];
  rpcExecuted: string[];
  errors: string[];
}

function makeSyntheticSurfaceRow(params: {
  surfaceId: string;
  placement: 'stage' | 'inline';
  widgetKind: ProductionSurfaceRowInternal['widgetKind'];
  title: string;
  createSurfaceMessage: Record<string, unknown>;
  serverSecrets?: Record<string, unknown> | null;
}): ProductionSurfaceRowInternal {
  const now = new Date().toISOString();
  return {
    sessionId: 'qa_dry_run_session',
    surfaceId: params.surfaceId,
    placement: params.placement,
    widgetKind: params.widgetKind,
    title: params.title,
    revision: 1,
    publicSnapshot: params.createSurfaceMessage,
    state: extractSurfaceState(params.createSurfaceMessage),
    serverSecrets: params.serverSecrets ?? null,
    isActiveStageTab: params.placement === 'stage',
    displayOrder: 1,
    createdAt: now,
    updatedAt: now,
  };
}

function dryRunConfigInspector(
  asset: Extract<WidgetAssetDocument, { widget_kind: 'config_inspector' }>
): { rpcExecuted: string[]; errors: string[] } {
  const errors: string[] = [];
  const rpcExecuted: string[] = [];

  const compiled = compileConfigInspectorSurface({
    surfaceId: asset.asset_id,
    useStagePrefix: true,
    title: asset.title,
    subtitle: asset.subtitle,
    configFormat: asset.config_format,
    tabs: asset.tabs.map((tab) => ({
      id: tab.id,
      label: tab.label,
      path: tab.path,
      fileKind: tab.file_kind,
      language: tab.language,
      content: tab.content,
      referenceContent: tab.reference_content,
      summary: tab.summary,
    })),
    referenceFiles: asset.reference_solution,
    validationRules: asset.validation_rules,
    exerciseSteps: asset.steps,
    ...(asset.finished_example
      ? {
          finishedExample: {
            companyLine: asset.finished_example.company_line,
            path: asset.finished_example.path,
            fileKind: asset.finished_example.file_kind,
            ...(asset.finished_example.language
              ? { language: asset.finished_example.language }
              : {}),
            content: asset.finished_example.content,
            annotations: asset.finished_example.annotations.map((a) => ({
              line: a.line,
              note: a.note,
            })),
          },
        }
      : {}),
  });

  // Confirm RendererState.commit explicitly
  validateA2uiMessages([compiled.createSurfaceMessage]);
  assertZeroSecretsSerialized(compiled.createSurfaceMessage, `qa:${asset.asset_id}`);
  assertNoSecretFields(compiled.createSurfaceMessage, `qa:${asset.asset_id}`);

  const surface = makeSyntheticSurfaceRow({
    surfaceId: compiled.surfaceId,
    placement: 'stage',
    widgetKind: 'config_inspector',
    title: compiled.title,
    createSurfaceMessage: compiled.createSurfaceMessage,
    serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown> | null,
  });

  // Dry-run validateConfig RPC on starter files
  const starterOut = executeDeterministicRpcHandler({
    fn: 'validateConfig',
    surface,
    submissionId: `qa_cfg_starter_${asset.asset_id}`,
    args: {},
  });
  rpcExecuted.push('validateConfig:starter');
  validateA2uiMessages([starterOut.nextCreateSurfaceMessage]);

  const starterResult = starterOut.result as unknown as ConfigValidationResult;

  // Build combined reference solution map matching production compileConfigInspectorSurface precedence
  // (per-tab reference_content wins over reference_solution[tab.id]); also flag divergent definitions.
  const referenceMap: Record<string, string> = { ...(asset.reference_solution ?? {}) };
  for (const tab of asset.tabs) {
    if (typeof tab.reference_content === 'string') {
      if (
        tab.id in referenceMap &&
        referenceMap[tab.id].trim() !== tab.reference_content.trim()
      ) {
        errors.push(
          `ConfigInspector "${asset.asset_id}" tab "${tab.id}" has conflicting reference_solution and reference_content`
        );
      }
      referenceMap[tab.id] = tab.reference_content;
    }
  }

  if (Object.keys(referenceMap).length > 0) {
    // Validate that the authored reference solution itself passes validateConfig with 0 errors
    const refOut = executeDeterministicRpcHandler({
      fn: 'validateConfig',
      surface,
      submissionId: `qa_cfg_ref_${asset.asset_id}`,
      args: { files: referenceMap },
    });
    rpcExecuted.push('validateConfig:reference_solution');
    validateA2uiMessages([refOut.nextCreateSurfaceMessage]);

    const refResult = refOut.result as unknown as ConfigValidationResult;
    const refErrors = refResult.diagnostics.filter((d) => d.severity === 'error');
    if (!refResult.valid || refErrors.length > 0) {
      const diagSummary = refErrors
        .map((d) => `${d.path}:${d.line} [${d.code}] ${d.message}`)
        .join('; ');
      errors.push(
        `ConfigInspector "${asset.asset_id}" reference_solution failed validateConfig (${refErrors.length} error(s)): ${diagSummary}`
      );
    }
  } else {
    const starterErrors = starterResult.diagnostics.filter((d) => d.severity === 'error');
    if (!starterResult.valid || starterErrors.length > 0) {
      const diagSummary = starterErrors
        .map((d) => `${d.path}:${d.line} [${d.code}] ${d.message}`)
        .join('; ');
      errors.push(
        `ConfigInspector "${asset.asset_id}" failed validateConfig (${starterErrors.length} error(s)) with no reference_solution provided: ${diagSummary}`
      );
    }
  }

  return { rpcExecuted, errors };
}

function dryRunArchitectureDiagram(
  asset: Extract<WidgetAssetDocument, { widget_kind: 'architecture_diagram' }>
): { rpcExecuted: string[]; errors: string[] } {
  const compiled = compileArchitectureDiagramSurface({
    surfaceId: asset.asset_id,
    useStagePrefix: true,
    title: asset.title,
    subtitle: asset.subtitle,
    layout: asset.layout,
    nodes: asset.nodes,
    edges: asset.edges,
  });

  validateA2uiMessages([compiled.createSurfaceMessage]);
  assertZeroSecretsSerialized(compiled.createSurfaceMessage, `qa:${asset.asset_id}`);
  assertNoSecretFields(compiled.createSurfaceMessage, `qa:${asset.asset_id}`);

  return { rpcExecuted: ['compileArchitectureDiagram'], errors: [] };
}

function dryRunSimulationLab(
  asset: Extract<WidgetAssetDocument, { widget_kind: 'simulation_lab' }>
): { rpcExecuted: string[]; errors: string[] } {
  const errors: string[] = [];
  const rpcExecuted: string[] = [];

  const table = SIMULATION_ARCHETYPE_TABLES[asset.archetype];
  if (!table) {
    return {
      rpcExecuted,
      errors: [`SimulationLab "${asset.asset_id}" uses unknown archetype "${asset.archetype}"`],
    };
  }

  // If initial_state specifies an explicit state name, verify it exists in the declarative table
  if (
    typeof asset.initial_state.currentState === 'string' &&
    !(asset.initial_state.currentState in table.states)
  ) {
    errors.push(
      `SimulationLab "${asset.asset_id}" initial_state.currentState "${asset.initial_state.currentState}" does not exist in "${asset.archetype}" state table`
    );
  }

  const initialConfig =
    asset.initial_state.config &&
    typeof asset.initial_state.config === 'object' &&
    !Array.isArray(asset.initial_state.config)
      ? (asset.initial_state.config as SimulationConfigDraft)
      : undefined;
  const initialVariables = extractInitialSimulationVariables(asset.initial_state);

  const compiled = compileSimulationLabSurface({
    surfaceId: asset.asset_id,
    useStagePrefix: true,
    archetype: asset.archetype,
    title: asset.title,
    scenarioSummary: asset.scenario_summary,
    ...(Object.keys(initialVariables).length > 0 ? { initialVariables } : {}),
    ...(initialConfig ? { config: initialConfig } : {}),
  });

  validateA2uiMessages([compiled.createSurfaceMessage]);
  assertZeroSecretsSerialized(compiled.createSurfaceMessage, `qa:${asset.asset_id}`);
  assertNoSecretFields(compiled.createSurfaceMessage, `qa:${asset.asset_id}`);

  let surface = makeSyntheticSurfaceRow({
    surfaceId: compiled.surfaceId,
    placement: 'stage',
    widgetKind: 'simulation_lab',
    title: compiled.title,
    createSurfaceMessage: compiled.createSurfaceMessage,
  });

  // 1. Find a clean passing terminating event path via BFS over the declarative state table
  const findPassingPath = (): string[] | null => {
    const queue: Array<{ state: string; events: string[]; visited: Set<string> }> = [
      { state: table.initialState, events: [], visited: new Set([table.initialState]) },
    ];
    while (queue.length > 0) {
      const curr = queue.shift()!;
      const spec = table.states[curr.state];
      if (!spec) continue;
      if (spec.isTerminal) {
        return curr.events;
      }
      // Prefer passing normal/branch transitions over fault transitions
      const orderedTransitions = [...spec.transitions].sort((a, b) => {
        const score = (t: typeof a) => (t.passed ? 0 : 2) + (t.kind === 'fault' ? 1 : 0);
        return score(a) - score(b);
      });
      for (const tr of orderedTransitions) {
        if (!tr.passed) continue;
        if (!curr.visited.has(tr.toState)) {
          const nextVisited = new Set(curr.visited);
          nextVisited.add(tr.toState);
          queue.push({
            state: tr.toState,
            events: [...curr.events, tr.event],
            visited: nextVisited,
          });
        }
      }
    }
    return null;
  };

  const eventPath = findPassingPath();
  if (!eventPath || eventPath.length === 0) {
    errors.push(
      `SimulationLab "${asset.asset_id}" (${asset.archetype}) has no passing path to a terminal state`
    );
  } else {
    let reachedTerminal = false;
    for (let i = 0; i < eventPath.length; i++) {
      const eventId = eventPath[i];
      const out = executeDeterministicRpcHandler({
        fn: 'stepSimulation',
        surface,
        submissionId: `qa_sim_step_${asset.asset_id}_${i + 1}`,
        args: { action: 'step', event: eventId },
      });
      rpcExecuted.push(`stepSimulation:${eventId}`);
      validateA2uiMessages([out.nextCreateSurfaceMessage]);
      surface = {
        ...surface,
        publicSnapshot: out.nextCreateSurfaceMessage,
        revision: surface.revision + 1,
      };
      const machine = out.result as unknown as SimulationMachineState;
      if (machine.isTerminal) {
        reachedTerminal = true;
      }
    }
    if (!reachedTerminal) {
      errors.push(
        `SimulationLab "${asset.asset_id}" (${asset.archetype}) did not reach terminal state after executing planned path`
      );
    }
  }

  // 2. Verify reset returns cleanly to stepCount === 0
  const resetOut = executeDeterministicRpcHandler({
    fn: 'stepSimulation',
    surface,
    submissionId: `qa_sim_reset_${asset.asset_id}`,
    args: { action: 'reset' },
  });
  rpcExecuted.push('stepSimulation:reset');
  validateA2uiMessages([resetOut.nextCreateSurfaceMessage]);
  surface = { ...surface, publicSnapshot: resetOut.nextCreateSurfaceMessage, revision: surface.revision + 1 };
  const resetMachine = resetOut.result as unknown as SimulationMachineState;
  if (resetMachine.stepCount !== 0 || resetMachine.trace.length !== 0) {
    errors.push(`SimulationLab "${asset.asset_id}" reset did not restore stepCount=0 and empty trace`);
  }

  // 3. For hook_lifecycle assets with expected_passing_config, prove run_config passes 100%
  if (asset.archetype === 'hook_lifecycle' && asset.expected_passing_config) {
    const cfgOut = executeDeterministicRpcHandler({
      fn: 'stepSimulation',
      surface,
      submissionId: `qa_sim_passing_cfg_${asset.asset_id}`,
      args: {
        action: 'run_config',
        config: asset.expected_passing_config,
      },
    });
    rpcExecuted.push('stepSimulation:run_config(expected_passing_config)');
    validateA2uiMessages([cfgOut.nextCreateSurfaceMessage]);

    const resObj = cfgOut.result as unknown as SimulationMachineState & {
      lastRun?: SimulationRunResult;
    };
    const passed = Boolean(resObj.passed && (resObj.lastRun ? resObj.lastRun.passed : true));
    if (!passed) {
      errors.push(
        `SimulationLab "${asset.asset_id}" expected_passing_config failed deterministic policy verification: ${resObj.verdict}`
      );
    }
  }

  return { rpcExecuted, errors };
}

function dryRunScenarioWalkthrough(
  asset: Extract<WidgetAssetDocument, { widget_kind: 'scenario_walkthrough' }>
): { rpcExecuted: string[]; errors: string[] } {
  const errors: string[] = [];
  const rpcExecuted: string[] = [];

  const compiled = compileScenarioWalkthroughSurface({
    surfaceId: asset.asset_id,
    scenarioId: asset.asset_id,
    title: asset.title,
    subtitle: asset.subtitle,
    stages: asset.stages,
  });

  validateA2uiMessages([compiled.createSurfaceMessage]);
  assertZeroSecretsSerialized(compiled.createSurfaceMessage, `qa:${asset.asset_id}`);
  assertNoSecretFields(compiled.createSurfaceMessage, `qa:${asset.asset_id}`);

  // Graph reachability & shortest terminating path check (catches inescapable cycles & dead stages)
  const stageMap = new Map(asset.stages.map((s) => [s.stage_id, s]));
  const startStageId = asset.stages[0].stage_id;

  const reachable = new Set<string>();
  const bfsQueue: string[] = [startStageId];
  reachable.add(startStageId);
  while (bfsQueue.length > 0) {
    const currId = bfsQueue.shift()!;
    const stage = stageMap.get(currId);
    if (!stage) continue;
    for (const ch of stage.choices) {
      if (ch.next_stage_id && !reachable.has(ch.next_stage_id)) {
        reachable.add(ch.next_stage_id);
        bfsQueue.push(ch.next_stage_id);
      }
    }
  }

  for (const stage of asset.stages) {
    if (!reachable.has(stage.stage_id)) {
      errors.push(
        `ScenarioWalkthrough "${asset.asset_id}" has unreachable orphan stage "${stage.stage_id}"`
      );
    }
  }

  // Backward reachability from all stages with a terminal choice (catches trapped sub-cycles)
  const revAdj = new Map<string, string[]>();
  const canTerminate = new Set<string>();
  const backQueue: string[] = [];
  for (const stage of asset.stages) {
    let hasTerminalChoice = false;
    for (const ch of stage.choices) {
      if (!ch.next_stage_id) {
        hasTerminalChoice = true;
      } else {
        const preds = revAdj.get(ch.next_stage_id) ?? [];
        preds.push(stage.stage_id);
        revAdj.set(ch.next_stage_id, preds);
      }
    }
    if (hasTerminalChoice) {
      canTerminate.add(stage.stage_id);
      backQueue.push(stage.stage_id);
    }
  }
  while (backQueue.length > 0) {
    const curr = backQueue.shift()!;
    for (const pred of revAdj.get(curr) ?? []) {
      if (!canTerminate.has(pred)) {
        canTerminate.add(pred);
        backQueue.push(pred);
      }
    }
  }
  for (const stageId of reachable) {
    if (!canTerminate.has(stageId)) {
      errors.push(
        `ScenarioWalkthrough "${asset.asset_id}" reachable stage "${stageId}" cannot reach any terminating choice (trapped cycle detected)`
      );
    }
  }

  // BFS for a terminating path from startStageId -> choice with next_stage_id === null
  const pathQueue: Array<{
    stageId: string;
    steps: Array<{ stageId: string; choiceId: string }>;
    visited: Set<string>;
  }> = [{ stageId: startStageId, steps: [], visited: new Set([startStageId]) }];

  let terminatingPath: Array<{ stageId: string; choiceId: string }> | null = null;
  while (pathQueue.length > 0 && !terminatingPath) {
    const current = pathQueue.shift()!;
    const stage = stageMap.get(current.stageId);
    if (!stage) continue;
    for (const ch of stage.choices) {
      const nextSteps = [...current.steps, { stageId: stage.stage_id, choiceId: ch.choice_id }];
      if (!ch.next_stage_id) {
        terminatingPath = nextSteps;
        break;
      }
      if (!current.visited.has(ch.next_stage_id)) {
        const nextVisited = new Set(current.visited);
        nextVisited.add(ch.next_stage_id);
        pathQueue.push({
          stageId: ch.next_stage_id,
          steps: nextSteps,
          visited: nextVisited,
        });
      }
    }
  }

  if (!terminatingPath) {
    errors.push(
      `ScenarioWalkthrough "${asset.asset_id}" has no terminating choice path (inescapable cycle detected)`
    );
    return { rpcExecuted, errors };
  }

  // Execute real commitScenarioStage RPC along the terminating path
  let surface = makeSyntheticSurfaceRow({
    surfaceId: compiled.surfaceId,
    placement: 'stage',
    widgetKind: 'scenario_walkthrough',
    title: compiled.title,
    createSurfaceMessage: compiled.createSurfaceMessage,
    serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
  });

  for (let i = 0; i < terminatingPath.length; i++) {
    const step = terminatingPath[i];
    const out = executeDeterministicRpcHandler({
      fn: 'commitScenarioStage',
      surface,
      submissionId: `qa_walk_${asset.asset_id}_${i + 1}`,
      args: { stageId: step.stageId, choiceId: step.choiceId },
    });
    rpcExecuted.push(`commitScenarioStage:${step.stageId}:${step.choiceId}`);
    validateA2uiMessages([out.nextCreateSurfaceMessage]);
    surface = { ...surface, publicSnapshot: out.nextCreateSurfaceMessage, revision: surface.revision + 1 };

    const commitResult = out.result as unknown as ScenarioCommitResult;
    const isLast = i === terminatingPath.length - 1;
    if (isLast && !commitResult.completed) {
      errors.push(
        `ScenarioWalkthrough "${asset.asset_id}" did not mark completed=true on terminal choice "${step.choiceId}"`
      );
    }
  }

  return { rpcExecuted, errors };
}

function dryRunConceptCheck(
  asset: Extract<WidgetAssetDocument, { widget_kind: 'concept_check' }>,
  examDomain: string
): { rpcExecuted: string[]; errors: string[] } {
  const errors: string[] = [];
  const rpcExecuted: string[] = [];

  // 1. Verify stripConceptCheckSecrets + assertNoSecretFields on raw authored asset
  const strippedPublicAsset = stripConceptCheckSecrets(asset);
  assertNoSecretFields(strippedPublicAsset, `qa:stripped:${asset.asset_id}`);

  // 2. Compile via production ConceptCheck compiler (which also calls RendererState.commit + assertZeroSecretsSerialized)
  const compiled = compileConceptCheckSurface({
    surfaceId: asset.asset_id,
    useInlinePrefix: true,
    checkId: asset.check_id,
    checkKind: asset.check_kind,
    ...(asset.pick_count !== undefined ? { pickCount: asset.pick_count } : {}),
    prompt: asset.prompt_markdown,
    codeSnippet: asset.code_snippet,
    codeLanguage: asset.code_language,
    examDomain,
    taskStatement: asset.task_statement_ids[0],
    options: asset.options.map((o) => ({
      id: o.option_id,
      label: o.label,
      ...(o.detail ? { detail: o.detail } : {}),
    })),
    correctOptionIds: asset.server_only.correct_option_ids,
    rationale: asset.server_only.explanation_summary,
    perOptionRationales: asset.server_only.per_option_rationales,
    citationIndices: [1],
  });

  // 3. Defense-in-depth zero secret leakage checks on compiled public snapshot
  validateA2uiMessages([compiled.createSurfaceMessage]);
  assertNoSecretFields(compiled.createSurfaceMessage, `qa:compiled:${asset.asset_id}`);
  const secretLiterals = [
    asset.server_only.explanation_summary,
    ...Object.values(asset.server_only.per_option_rationales),
  ];
  assertZeroSecretsSerialized(compiled.createSurfaceMessage, `qa:compiled:${asset.asset_id}`, {
    knownSecretLiterals: secretLiterals,
  });

  // Also check unescaped normalized string values recursively so quotes/newlines cannot bypass JSON-string matching
  const publicStrings: string[] = [];
  const collectStrings = (node: unknown) => {
    if (typeof node === 'string') {
      publicStrings.push(node.replace(/\s+/g, ' ').trim());
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) collectStrings(item);
      return;
    }
    if (node && typeof node === 'object') {
      for (const val of Object.values(node as Record<string, unknown>)) {
        collectStrings(val);
      }
    }
  };
  collectStrings(compiled.createSurfaceMessage);
  const combinedPublicText = publicStrings.join('\n').toLowerCase();
  for (const literal of secretLiterals) {
    const normalizedSecret = literal.replace(/\s+/g, ' ').trim().toLowerCase();
    if (normalizedSecret.length >= 12 && combinedPublicText.includes(normalizedSecret)) {
      throw new Error(
        `Security violation in qa:compiled:${asset.asset_id}: secret rationale/explanation literal leaked into public ConceptCheck snapshot`
      );
    }
  }

  const secretsRecord = compiled.serverSecrets as unknown as Record<string, unknown>;
  const surface = makeSyntheticSurfaceRow({
    surfaceId: compiled.surfaceId,
    placement: 'inline',
    widgetKind: 'concept_check',
    title: compiled.title,
    createSurfaceMessage: compiled.createSurfaceMessage,
    serverSecrets: secretsRecord,
  });

  // 4. Dry-run checkConceptAnswer with CORRECT selection
  const correctOut = executeDeterministicRpcHandler({
    fn: 'checkConceptAnswer',
    surface,
    submissionId: `qa_cc_correct_${asset.asset_id}`,
    args:
      asset.check_kind === 'multi_select'
        ? { selectedOptionIds: asset.server_only.correct_option_ids }
        : { selectedOptionId: asset.server_only.correct_option_ids[0] },
  });
  rpcExecuted.push('checkConceptAnswer:correct');
  validateA2uiMessages([correctOut.nextCreateSurfaceMessage]);

  const correctRes = correctOut.result as unknown as ConceptCheckGradingResult;
  if (!correctRes.isCorrect) {
    errors.push(`ConceptCheck "${asset.asset_id}" did not grade its own correct_option_ids as isCorrect=true`);
  }
  if (correctRes.excludedFromMastery !== true) {
    errors.push(`ConceptCheck "${asset.asset_id}" grading result missing excludedFromMastery=true`);
  }

  // 5. Dry-run checkConceptAnswer with WRONG selection
  const correctSet = new Set(asset.server_only.correct_option_ids);
  const wrongOption = asset.options.find((o) => !correctSet.has(o.option_id));
  if (wrongOption) {
    const wrongOut = executeDeterministicRpcHandler({
      fn: 'checkConceptAnswer',
      surface,
      submissionId: `qa_cc_wrong_${asset.asset_id}`,
      args:
        asset.check_kind === 'multi_select'
          ? { selectedOptionIds: [wrongOption.option_id] }
          : { selectedOptionId: wrongOption.option_id },
    });
    rpcExecuted.push('checkConceptAnswer:wrong');
    validateA2uiMessages([wrongOut.nextCreateSurfaceMessage]);

    const wrongRes = wrongOut.result as unknown as ConceptCheckGradingResult;
    if (wrongRes.isCorrect) {
      errors.push(`ConceptCheck "${asset.asset_id}" erroneously graded distractor "${wrongOption.option_id}" as correct`);
    }
  }

  return { rpcExecuted, errors };
}

const LAB_RPC_FN: Record<LabWidgetKind, RpcFn> = {
  request_lab: 'runRequestLab',
  what_if_lab: 'runWhatIfLab',
};

/**
 * Opens a lab and plays it through the production compiler and RPC handler. Every step checks that
 * the surface still renders and holds no secret. The table tests use it too.
 */
export function createLabPlayer(
  asset: LabAsset
): LabPlayer<unknown, Record<string, unknown>, { type: string }> {
  const kind = asset.widget_kind;
  const compiled = compileLabSurface({
    kind,
    assetId: asset.asset_id,
    title: asset.title,
    lab: asset.lab,
  });
  let surface = makeSyntheticSurfaceRow({
    surfaceId: compiled.surfaceId,
    placement: 'stage',
    widgetKind: kind,
    title: compiled.title,
    createSurfaceMessage: compiled.createSurfaceMessage,
    serverSecrets: compiled.serverSecrets as unknown as Record<string, unknown>,
  });
  const fields = () => surface.state as unknown as LabSurfaceFields;

  return {
    get screen() {
      return fields().lab.screen;
    },
    get draft() {
      return fields().labDraft;
    },
    get completed() {
      return fields().completed;
    },
    act(action, draft = {}) {
      const { actionCount } = fields().lab;
      const out = executeDeterministicRpcHandler({
        fn: LAB_RPC_FN[kind],
        surface,
        submissionId: `qa_lab_${asset.asset_id}_${actionCount}`,
        args: { action, labDraft: draft, actionCount },
      });
      validateA2uiMessages([out.nextCreateSurfaceMessage]);
      assertZeroSecretsSerialized(out.nextCreateSurfaceMessage, `qa:${asset.asset_id}`);
      surface = {
        ...surface,
        publicSnapshot: out.nextCreateSurfaceMessage,
        state: extractSurfaceState(out.nextCreateSurfaceMessage),
      };
    },
  };
}

type LabAsset = Extract<WidgetAssetDocument, { widget_kind: LabWidgetKind }>;

/** Plays every combination, order or path of a lab and compares it with the author's table. */
function dryRunLab(asset: LabAsset): { rpcExecuted: string[]; errors: string[] } {
  const { played, problems } = getLabForm(asset.widget_kind, asset.lab.form).dryRun(
    asset.lab,
    () => createLabPlayer(asset)
  );
  return {
    rpcExecuted: played.map((name) => `${LAB_RPC_FN[asset.widget_kind]}:${name}`),
    errors: problems.map((problem) => `Lab "${asset.asset_id}": ${problem}`),
  };
}

/**
 * Compiles an authored Lesson Interactive Widget asset through the REAL production
 * `src/lib/a2ui/server-compiler.ts` (`RendererState.commit`) and executes deterministic
 * dry-runs of its corresponding RPC engine (`validateConfig`, `stepSimulation`,
 * `commitScenarioStage`, or `checkConceptAnswer` + secret-stripping verification). A lab plays every
 * combination of its table.
 */
export function runWidgetAssetQaDryRun(
  asset: WidgetAssetDocument,
  examDomain = 'd1'
): WidgetQaDryRunResult {
  try {
    let outcome: { rpcExecuted: string[]; errors: string[] };
    switch (asset.widget_kind) {
      case 'config_inspector':
        outcome = dryRunConfigInspector(asset);
        break;
      case 'architecture_diagram':
        outcome = dryRunArchitectureDiagram(asset);
        break;
      case 'simulation_lab':
        outcome = dryRunSimulationLab(asset);
        break;
      case 'scenario_walkthrough':
        outcome = dryRunScenarioWalkthrough(asset);
        break;
      case 'concept_check':
        outcome = dryRunConceptCheck(asset, examDomain);
        break;
      case 'request_lab':
      case 'what_if_lab':
        outcome = dryRunLab(asset);
        break;
      default: {
        const exhaustive: never = asset;
        throw new Error(`Unsupported widget_kind: ${String(exhaustive)}`);
      }
    }
    return {
      ok: outcome.errors.length === 0,
      assetId: asset.asset_id,
      widgetKind: asset.widget_kind,
      rpcExecuted: outcome.rpcExecuted,
      errors: outcome.errors,
    };
  } catch (err) {
    return {
      ok: false,
      assetId: asset.asset_id,
      widgetKind: asset.widget_kind,
      rpcExecuted: [],
      errors: [err instanceof Error ? err.message : String(err)],
    };
  }
}

export type { ConceptCheckServerSecrets };
