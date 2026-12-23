import type {
  ConceptCheckGradingResult,
  ConceptCheckKind,
  RpcFn,
  RpcResponse,
  SimulationArchetype,
  SimulationConfigDraft,
  SimulationMachineState,
  SimulationRunResult,
} from '@/lib/contracts';
import { getServerClock } from '@/lib/testing/adapters';
import {
  DEFAULT_SIMULATION_CONFIG,
  normalizeSimulationConfig,
} from '@/lib/lesson/lesson-1-3-blueprint';
import {
  validateConfigFiles,
  type ConfigFileTabMeta,
} from './config-inspector';
import {
  ScenarioWalkthroughError,
  commitScenarioStageDecision,
  type ScenarioStageInput,
} from './scenario-walkthrough';
import {
  applyRpcResultToSurface,
  extractSurfaceState,
  type ConceptCheckServerSecrets,
} from './server-compiler';
import type { ScenarioHistoryEntry } from '@/lib/contracts';
import {
  executeDeclarativeSimulationStep,
  isSimulationArchetype,
  type StepSimulationArgs,
} from './simulations';
import type { ProductionSurfaceRowInternal } from './surface-store';

export class RpcValidationError extends Error {
  readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'RpcValidationError';
    this.statusCode = statusCode;
  }
}

export interface DeterministicRpcExecutionOutput {
  result: RpcResponse['result'];
  nextCreateSurfaceMessage: Record<string, unknown>;
  nextState: Record<string, unknown>;
}

export type DeterministicRpcHandler = (params: {
  surface: ProductionSurfaceRowInternal;
  submissionId: string;
  args: Record<string, unknown>;
  nowIso: string;
}) => DeterministicRpcExecutionOutput;

function handleStepSimulation(params: {
  surface: ProductionSurfaceRowInternal;
  submissionId: string;
  args: Record<string, unknown>;
  nowIso: string;
}): DeterministicRpcExecutionOutput {
  const { surface, submissionId, args, nowIso } = params;
  if (surface.widgetKind !== 'simulation_lab') {
    throw new RpcValidationError(`Surface "${surface.surfaceId}" is not a simulation_lab`, 400);
  }

  const currentState = extractSurfaceState(surface.publicSnapshot);
  const cs = surface.publicSnapshot.createSurface as Record<string, unknown> | undefined;
  const components = Array.isArray(cs?.components)
    ? (cs.components as Array<Record<string, unknown>>)
    : [];
  const root = components.find((c) => c.id === 'root') ?? components[0];

  const rawArchetype = currentState.archetype ?? root?.archetype ?? 'hook_lifecycle';
  const archetype: SimulationArchetype = isSimulationArchetype(rawArchetype)
    ? rawArchetype
    : 'hook_lifecycle';

  const currentMachine =
    currentState.machine && typeof currentState.machine === 'object'
      ? (currentState.machine as SimulationMachineState)
      : null;

  const currentConfig =
    currentState.config && typeof currentState.config === 'object'
      ? normalizeSimulationConfig(currentState.config)
      : archetype === 'hook_lifecycle'
        ? DEFAULT_SIMULATION_CONFIG
        : null;

  const currentLastRun =
    currentState.lastRun && typeof currentState.lastRun === 'object'
      ? (currentState.lastRun as SimulationRunResult)
      : null;

  const rawAction = typeof args.action === 'string' ? args.action : undefined;
  const stepArgs: StepSimulationArgs = {
    action:
      rawAction === 'step' ||
      rawAction === 'inject' ||
      rawAction === 'reset' ||
      rawAction === 'run_config'
        ? rawAction
        : undefined,
    event: typeof args.event === 'string' && args.event.trim() ? args.event.trim() : undefined,
    config:
      args.config && typeof args.config === 'object' && !Array.isArray(args.config)
        ? (args.config as Partial<SimulationConfigDraft>)
        : undefined,
  };

  let outcome;
  try {
    outcome = executeDeclarativeSimulationStep({
      archetype,
      currentMachine,
      currentConfig,
      currentLastRun,
      args: stepArgs,
      submissionId,
      nowIso,
    });
  } catch (err) {
    throw new RpcValidationError(
      err instanceof Error ? err.message : 'Invalid simulation step',
      400
    );
  }

  const nextCreateSurfaceMessage = applyRpcResultToSurface(
    surface.publicSnapshot,
    'simulation_lab',
    outcome.machine,
    {
      config: outcome.config,
      machine: outcome.machine,
      lastRun: outcome.lastRun,
    }
  );
  const nextState = extractSurfaceState(nextCreateSurfaceMessage);

  // Return rich result: includes full machine state AND (for hook_lifecycle config runs) lastRun fields
  const resultPayload: Record<string, unknown> = {
    ...outcome.machine,
    ...(outcome.lastRun ? { lastRun: outcome.lastRun } : {}),
  };

  return {
    result: resultPayload,
    nextCreateSurfaceMessage,
    nextState,
  };
}

function handleCheckConceptAnswer(params: {
  surface: ProductionSurfaceRowInternal;
  submissionId: string;
  args: Record<string, unknown>;
  nowIso: string;
}): DeterministicRpcExecutionOutput {
  const { surface, submissionId, args, nowIso } = params;
  if (surface.widgetKind !== 'concept_check') {
    throw new RpcValidationError(`Surface "${surface.surfaceId}" is not a concept_check`, 400);
  }

  const secrets = surface.serverSecrets as unknown as Partial<ConceptCheckServerSecrets> | null;
  if (!secrets || typeof secrets.rationale !== 'string') {
    throw new RpcValidationError('ConceptCheck server grading key is missing', 500);
  }

  const correctOptionIds =
    Array.isArray(secrets.correctOptionIds) && secrets.correctOptionIds.length > 0
      ? [...new Set(secrets.correctOptionIds.map(String))]
      : typeof secrets.correctOptionId === 'string' && secrets.correctOptionId
        ? [secrets.correctOptionId]
        : [];

  if (correctOptionIds.length === 0) {
    throw new RpcValidationError('ConceptCheck server grading key is empty', 500);
  }

  const currentState = extractSurfaceState(surface.publicSnapshot);
  const checkKind: ConceptCheckKind =
    secrets.checkKind === 'multi_select' ||
    secrets.checkKind === 'spot_the_bug' ||
    secrets.checkKind === 'single_choice'
      ? secrets.checkKind
      : currentState.checkKind === 'multi_select' ||
          currentState.checkKind === 'spot_the_bug'
        ? (currentState.checkKind as ConceptCheckKind)
        : 'single_choice';

  // Extract learner selections (supports single selectedOptionId/optionId OR array selectedOptionIds)
  let selectedOptionIds: string[] = [];
  if (Array.isArray(args.selectedOptionIds)) {
    selectedOptionIds = [
      ...new Set(
        args.selectedOptionIds
          .filter((v): v is string => typeof v === 'string')
          .map((v) => v.trim())
          .filter(Boolean)
      ),
    ];
  } else if (typeof args.selectedOptionId === 'string' && args.selectedOptionId.trim()) {
    selectedOptionIds = [args.selectedOptionId.trim()];
  } else if (typeof args.optionId === 'string' && args.optionId.trim()) {
    selectedOptionIds = [args.optionId.trim()];
  }

  if (selectedOptionIds.length === 0) {
    throw new RpcValidationError(
      'args.selectedOptionId or args.selectedOptionIds is required for checkConceptAnswer',
      400
    );
  }
  if (checkKind === 'single_choice' && selectedOptionIds.length !== 1) {
    throw new RpcValidationError(
      'single_choice ConceptCheck accepts exactly one selected option id',
      400
    );
  }

  // Verify submitted option IDs belong to the surface's rendered options
  const validOptions = new Set(
    (Array.isArray(currentState.options) ? currentState.options : [])
      .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === 'object'))
      .map((o) => String(o.id ?? ''))
      .filter(Boolean)
  );
  if (validOptions.size > 0) {
    for (const sel of selectedOptionIds) {
      if (!validOptions.has(sel)) {
        throw new RpcValidationError(`Unknown option id "${sel}" for ConceptCheck`, 400);
      }
    }
  }

  const sortedSelected = [...selectedOptionIds].sort();
  const sortedCorrect = [...correctOptionIds].sort();
  const isCorrect =
    sortedSelected.length === sortedCorrect.length &&
    sortedSelected.every((val, i) => val === sortedCorrect[i]);

  const citationIndices = Array.isArray(secrets.citationIndices)
    ? secrets.citationIndices.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];

  const perOptionRationales =
    secrets.perOptionRationales &&
    typeof secrets.perOptionRationales === 'object' &&
    !Array.isArray(secrets.perOptionRationales)
      ? (secrets.perOptionRationales as Record<string, string>)
      : undefined;

  const gradingResult: ConceptCheckGradingResult = {
    submissionId,
    checkKind,
    selectedOptionId: selectedOptionIds[0],
    selectedOptionIds,
    isCorrect,
    correctOptionId: correctOptionIds[0],
    correctOptionIds,
    rationale: secrets.rationale,
    ...(perOptionRationales && Object.keys(perOptionRationales).length > 0
      ? { perOptionRationales }
      : {}),
    citationIndices,
    excludedFromMastery: true,
    scoredAt: nowIso,
  };

  const nextCreateSurfaceMessage = applyRpcResultToSurface(
    surface.publicSnapshot,
    'concept_check',
    gradingResult
  );
  const nextState = extractSurfaceState(nextCreateSurfaceMessage);

  return {
    result: gradingResult,
    nextCreateSurfaceMessage,
    nextState,
  };
}

/**
 * Deterministic $0 7-format CCA-F ConfigInspector validator & reference diff engine.
 */
function handleValidateConfig(params: {
  surface: ProductionSurfaceRowInternal;
  submissionId: string;
  args: Record<string, unknown>;
  nowIso: string;
}): DeterministicRpcExecutionOutput {
  const { surface, submissionId, args, nowIso } = params;
  if (surface.widgetKind !== 'config_inspector') {
    throw new RpcValidationError(`Surface "${surface.surfaceId}" is not a config_inspector`, 400);
  }
  const currentState = extractSurfaceState(surface.publicSnapshot);
  const tabs = Array.isArray(currentState.tabs)
    ? (currentState.tabs as ConfigFileTabMeta[])
    : [];

  const storedFiles =
    currentState.draftFiles && typeof currentState.draftFiles === 'object' && !Array.isArray(currentState.draftFiles)
      ? (currentState.draftFiles as Record<string, string>)
      : currentState.files && typeof currentState.files === 'object' && !Array.isArray(currentState.files)
        ? (currentState.files as Record<string, string>)
        : {};

  const filesInput =
    args.files && typeof args.files === 'object' && !Array.isArray(args.files)
      ? { ...storedFiles, ...(args.files as Record<string, string>) }
      : storedFiles;

  const storedRefFiles =
    currentState.referenceFiles &&
    typeof currentState.referenceFiles === 'object' &&
    !Array.isArray(currentState.referenceFiles)
      ? (currentState.referenceFiles as Record<string, string>)
      : {};
  const referenceFiles =
    args.referenceFiles &&
    typeof args.referenceFiles === 'object' &&
    !Array.isArray(args.referenceFiles)
      ? { ...storedRefFiles, ...(args.referenceFiles as Record<string, string>) }
      : storedRefFiles;

  const result = validateConfigFiles({
    files: filesInput,
    tabs,
    referenceFiles,
    submissionId,
    nowIso,
  });

  const nextCreateSurfaceMessage = applyRpcResultToSurface(
    surface.publicSnapshot,
    'config_inspector',
    result
  );
  const nextState = extractSurfaceState(nextCreateSurfaceMessage);
  return { result, nextCreateSurfaceMessage, nextState };
}

/**
 * Deterministic $0 branching ScenarioWalkthrough transition handler.
 */
function handleCommitScenarioStage(params: {
  surface: ProductionSurfaceRowInternal;
  submissionId: string;
  args: Record<string, unknown>;
  nowIso: string;
}): DeterministicRpcExecutionOutput {
  const { surface, submissionId, args, nowIso } = params;
  if (surface.widgetKind !== 'scenario_walkthrough') {
    throw new RpcValidationError(
      `Surface "${surface.surfaceId}" is not a scenario_walkthrough`,
      400
    );
  }
  const currentState = extractSurfaceState(surface.publicSnapshot);
  const stages = Array.isArray(currentState.stages)
    ? (currentState.stages as ScenarioStageInput[])
    : [];
  const history = Array.isArray(currentState.history)
    ? (currentState.history as ScenarioHistoryEntry[])
    : Array.isArray(currentState.committedHistory)
      ? (currentState.committedHistory as ScenarioHistoryEntry[])
      : [];

  let result;
  try {
    result = commitScenarioStageDecision({
      state: {
        stages,
        currentStageId:
          typeof currentState.currentStageId === 'string'
            ? currentState.currentStageId
            : undefined,
        history,
        committedHistory: history,
        completed: Boolean(currentState.completed),
        selectedChoiceId:
          typeof currentState.selectedChoiceId === 'string'
            ? currentState.selectedChoiceId
            : null,
      },
      stageId: typeof args.stageId === 'string' ? args.stageId : undefined,
      choiceId: typeof args.choiceId === 'string' ? args.choiceId : '',
      submissionId,
      nowIso,
    });
  } catch (err) {
    if (err instanceof ScenarioWalkthroughError) {
      throw new RpcValidationError(err.message, err.statusCode);
    }
    throw new RpcValidationError(
      err instanceof Error ? err.message : 'Failed to commit scenario stage',
      400
    );
  }

  const nextCreateSurfaceMessage = applyRpcResultToSurface(
    surface.publicSnapshot,
    'scenario_walkthrough',
    result
  );
  const nextState = extractSurfaceState(nextCreateSurfaceMessage);
  return { result, nextCreateSurfaceMessage, nextState };
}

export const DETERMINISTIC_RPC_REGISTRY: Record<RpcFn, DeterministicRpcHandler> = {
  stepSimulation: handleStepSimulation,
  checkConceptAnswer: handleCheckConceptAnswer,
  validateConfig: handleValidateConfig,
  commitScenarioStage: handleCommitScenarioStage,
};

export function executeDeterministicRpcHandler(params: {
  fn: RpcFn;
  surface: ProductionSurfaceRowInternal;
  submissionId: string;
  args: Record<string, unknown>;
}): DeterministicRpcExecutionOutput {
  const handler = DETERMINISTIC_RPC_REGISTRY[params.fn];
  if (!handler) {
    throw new RpcValidationError(`Unsupported RPC function "${params.fn}"`, 400);
  }
  const nowIso = getServerClock().now().toISOString();
  return handler({ ...params, nowIso });
}
