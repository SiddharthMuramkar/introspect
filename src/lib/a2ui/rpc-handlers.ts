import type {
  ConceptCheckFirstAttempt,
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
  validateConfigFiles,
  type ConfigExerciseStep,
  type ConfigFileTabMeta,
  type ConfigValidationRule,
} from './config-inspector';
import {
  ScenarioWalkthroughError,
  commitScenarioStageDecision,
  computeRemainingStageRange,
  normalizeScenarioStages,
  projectPublicScenarioStage,
  resetScenarioWalkthrough,
  type ScenarioStageInput,
} from './scenario-walkthrough';
import {
  FINISHED_EXAMPLE_TAB_ID,
  applyRpcResultToSurface,
  extractSurfaceState,
  type ConceptCheckServerSecrets,
} from './server-compiler';
import type { ScenarioHistoryEntry } from '@/lib/contracts';
import {
  DEFAULT_SIMULATION_CONFIG,
  executeDeclarativeSimulationStep,
  isSimulationArchetype,
  normalizeSimulationConfig,
  reconcileSavedSimulationMachine,
  resolveActiveSimulationMachine,
  usesPerStepSimulationRuns,
  type StepSimulationArgs,
} from './simulations';
import type { ProductionSurfaceRowInternal } from './surface-store';
import { runLabAction, type LabSurfaceFields } from '@/lib/labs/engine';
import type { LabWidgetKind } from '@/lib/labs/kinds';
import { LabActionError } from '@/lib/labs/shared/form';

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

  const beatId =
    typeof args.beatId === 'string' && args.beatId.trim().length > 0 && args.beatId.length <= 120
      ? args.beatId.trim()
      : undefined;
  const firstBeatId =
    typeof args.firstBeatId === 'string' &&
    args.firstBeatId.trim().length > 0 &&
    args.firstBeatId.length <= 120
      ? args.firstBeatId.trim()
      : undefined;

  const initialVariables =
    currentState.initialVariables &&
    typeof currentState.initialVariables === 'object' &&
    !Array.isArray(currentState.initialVariables)
      ? (currentState.initialVariables as Record<string, unknown>)
      : null;

  const currentMachine = resolveActiveSimulationMachine({
    archetype,
    state: currentState,
    beatId,
    firstBeatId,
  });

  const currentConfig =
    currentState.config && typeof currentState.config === 'object'
      ? normalizeSimulationConfig(currentState.config)
      : archetype === 'hook_lifecycle'
        ? DEFAULT_SIMULATION_CONFIG
        : null;

  const initialConfig =
    currentState.initialConfig && typeof currentState.initialConfig === 'object'
      ? normalizeSimulationConfig(currentState.initialConfig)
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
    ...(beatId ? { beatId } : {}),
    ...(firstBeatId ? { firstBeatId } : {}),
  };

  let outcome;
  try {
    outcome = executeDeclarativeSimulationStep({
      archetype,
      currentMachine,
      currentConfig,
      initialConfig,
      initialVariables,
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

  let nextMachinesByBeat: Record<string, SimulationMachineState> | undefined;
  if (usesPerStepSimulationRuns(archetype) && beatId) {
    const existingMap =
      currentState.machinesByBeat &&
      typeof currentState.machinesByBeat === 'object' &&
      !Array.isArray(currentState.machinesByBeat)
        ? { ...(currentState.machinesByBeat as Record<string, SimulationMachineState>) }
        : {};
    // When migrating a pre-change surface on a later Step, keep the legacy run on firstBeatId.
    if (
      !(
        currentState.machinesByBeat &&
        typeof currentState.machinesByBeat === 'object' &&
        !Array.isArray(currentState.machinesByBeat)
      ) &&
      firstBeatId &&
      firstBeatId !== beatId &&
      currentState.machine &&
      typeof currentState.machine === 'object' &&
      !Array.isArray(currentState.machine)
    ) {
      existingMap[firstBeatId] = reconcileSavedSimulationMachine(
        archetype,
        currentState.machine as SimulationMachineState,
        initialVariables
      );
    }
    existingMap[beatId] = outcome.machine;
    nextMachinesByBeat = existingMap;
  }

  const nextCreateSurfaceMessage = applyRpcResultToSurface(
    surface.publicSnapshot,
    'simulation_lab',
    outcome.machine,
    {
      config: outcome.config,
      machine: outcome.machine,
      ...(nextMachinesByBeat ? { machinesByBeat: nextMachinesByBeat } : {}),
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

export const MULTI_SELECT_FIRST_TRY_WRONG_MESSAGE =
  "That set isn't quite right. Review your selections and try once more, or show the answer." as const;

export const SINGLE_CHOICE_FIRST_TRY_FALLBACK_MESSAGE =
  "That choice isn't right. Review the question and try another option, or show the answer." as const;

function extractExistingFirstAttempt(
  state: Record<string, unknown>
): ConceptCheckFirstAttempt | null {
  const raw = state.firstAttempt;
  if (
    raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    typeof (raw as Record<string, unknown>).submissionId === 'string' &&
    ((raw as Record<string, unknown>).submissionId as string).trim().length > 0
  ) {
    return raw as ConceptCheckFirstAttempt;
  }
  return null;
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
  const existingGrading = currentState.grading ?? currentState.result ?? currentState.lastResult;
  if (
    existingGrading &&
    typeof existingGrading === 'object' &&
    !Array.isArray(existingGrading) &&
    ((typeof (existingGrading as Record<string, unknown>).submissionId === 'string' &&
      ((existingGrading as Record<string, unknown>).submissionId as string).trim().length > 0) ||
      typeof (existingGrading as Record<string, unknown>).isCorrect === 'boolean')
  ) {
    throw new RpcValidationError(
      'ConceptCheck has already been graded. Retake the quiz to submit a new answer.',
      409
    );
  }
  const checkKind: ConceptCheckKind =
    secrets.checkKind === 'multi_select' ||
    secrets.checkKind === 'spot_the_bug' ||
    secrets.checkKind === 'single_choice'
      ? secrets.checkKind
      : currentState.checkKind === 'multi_select' ||
          currentState.checkKind === 'spot_the_bug'
        ? (currentState.checkKind as ConceptCheckKind)
        : 'single_choice';

  const maxAttempts: 1 | 2 = secrets.maxAttempts === 2 ? 2 : 1;
  const existingFirstAttempt = extractExistingFirstAttempt(currentState);

  const citationIndices = Array.isArray(secrets.citationIndices)
    ? secrets.citationIndices.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];

  const perOptionRationales =
    secrets.perOptionRationales &&
    typeof secrets.perOptionRationales === 'object' &&
    !Array.isArray(secrets.perOptionRationales)
      ? (secrets.perOptionRationales as Record<string, string>)
      : undefined;

  // "Show the answer" skips the second try after a first wrong attempt on a 2-try step check.
  const isRevealAction = args.action === 'reveal_answer' || args.revealAnswer === true;
  if (isRevealAction) {
    if (maxAttempts !== 2 || !existingFirstAttempt) {
      throw new RpcValidationError(
        'Showing the answer is only available after a first wrong attempt on a two-try step check.',
        400
      );
    }

    const gradingResult: ConceptCheckGradingResult = {
      submissionId,
      checkKind,
      selectedOptionId: existingFirstAttempt.selectedOptionId,
      selectedOptionIds: [...existingFirstAttempt.selectedOptionIds],
      isCorrect: false,
      correctOptionId: correctOptionIds[0],
      correctOptionIds,
      rationale: secrets.rationale,
      ...(perOptionRationales && Object.keys(perOptionRationales).length > 0
        ? { perOptionRationales }
        : {}),
      citationIndices,
      excludedFromMastery: true,
      attemptNumber: 1,
      revealedAnswer: true,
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
  if ((checkKind === 'single_choice' || checkKind === 'spot_the_bug') && selectedOptionIds.length !== 1) {
    throw new RpcValidationError(
      `${checkKind} ConceptCheck accepts exactly one selected option id`,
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

  // First wrong answer on a 2-try step check: return ONLY the chosen option's explanation
  // (or safe set-mismatch message for multi_select) with ZERO key, other rationales, or count.
  if (maxAttempts === 2 && !existingFirstAttempt && !isCorrect) {
    let feedback: string;
    if (checkKind === 'multi_select') {
      feedback = MULTI_SELECT_FIRST_TRY_WRONG_MESSAGE;
    } else {
      const chosenRationale = perOptionRationales?.[selectedOptionIds[0]]?.trim();
      feedback =
        chosenRationale && chosenRationale.length > 0
          ? chosenRationale
          : SINGLE_CHOICE_FIRST_TRY_FALLBACK_MESSAGE;
    }

    const firstAttemptResult: ConceptCheckFirstAttempt = {
      submissionId,
      checkKind,
      selectedOptionId: selectedOptionIds[0],
      selectedOptionIds,
      isCorrect: false,
      feedback,
      attemptNumber: 1,
      maxAttempts: 2,
      attemptsRemaining: 1,
      excludedFromMastery: true,
      scoredAt: nowIso,
    };

    const nextCreateSurfaceMessage = applyRpcResultToSurface(
      surface.publicSnapshot,
      'concept_check',
      firstAttemptResult
    );
    const nextState = extractSurfaceState(nextCreateSurfaceMessage);

    return {
      result: firstAttemptResult,
      nextCreateSurfaceMessage,
      nextState,
    };
  }

  const attemptNumber = existingFirstAttempt ? 2 : 1;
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
    ...(maxAttempts === 2 ? { attemptNumber } : {}),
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

  const declaredTabIds = new Set(
    tabs.map((t) => (typeof t?.id === 'string' ? t.id : '')).filter(Boolean)
  );

  let filesInput: Record<string, string> = { ...storedFiles };
  if (args.files !== undefined) {
    if (!args.files || typeof args.files !== 'object' || Array.isArray(args.files)) {
      throw new RpcValidationError('args.files must be an object mapping tab ids to string contents', 400);
    }
    const entries = Object.entries(args.files as Record<string, unknown>);
    if (entries.length > 20) {
      throw new RpcValidationError('args.files exceeds maximum of 20 files', 400);
    }
    const validatedOverlay: Record<string, string> = {};
    for (const [fileId, content] of entries) {
      if (fileId === FINISHED_EXAMPLE_TAB_ID) {
        throw new RpcValidationError(
          `ConfigInspector tab "${FINISHED_EXAMPLE_TAB_ID}" is read-only and cannot be validated`,
          400
        );
      }
      if (declaredTabIds.size > 0 && !declaredTabIds.has(fileId)) {
        throw new RpcValidationError(`Unknown ConfigInspector file id "${fileId}" in args.files`, 400);
      }
      if (typeof content !== 'string') {
        throw new RpcValidationError(`ConfigInspector file "${fileId}" content must be a string`, 400);
      }
      if (content.length > 20_000) {
        throw new RpcValidationError(
          `ConfigInspector file "${fileId}" exceeds maximum size of 20,000 characters`,
          400
        );
      }
      validatedOverlay[fileId] = content;
    }
    filesInput = { ...storedFiles, ...validatedOverlay };
  }

  // Explicit Reset clears active file back to starter content and removes all validation results/marks/diff.
  if (args.action === 'reset') {
    const requestedFileId =
      typeof args.activeFileId === 'string' && args.activeFileId.trim()
        ? args.activeFileId.trim()
        : typeof args.fileId === 'string' && args.fileId.trim()
          ? args.fileId.trim()
          : typeof currentState.activeFileId === 'string' && currentState.activeFileId.trim()
            ? currentState.activeFileId.trim()
            : tabs[0]?.id ?? '';
    if (requestedFileId === FINISHED_EXAMPLE_TAB_ID) {
      throw new RpcValidationError(
        `ConfigInspector tab "${FINISHED_EXAMPLE_TAB_ID}" is read-only and cannot be reset`,
        400
      );
    }
    const targetTab = tabs.find((t) => t.id === requestedFileId);
    if (!targetTab) {
      throw new RpcValidationError(
        `Unknown ConfigInspector file id "${requestedFileId}" for reset`,
        400
      );
    }
    const nextDraftFiles: Record<string, string> = {
      ...filesInput,
      [targetTab.id]: typeof targetTab.content === 'string' ? targetTab.content : '',
    };
    const resetResult: Record<string, unknown> = {
      reset: true,
      activeFileId: targetTab.id,
      draftFiles: nextDraftFiles,
      checkedAt: nowIso,
    };
    const nextCreateSurfaceMessage = applyRpcResultToSurface(
      surface.publicSnapshot,
      'config_inspector',
      resetResult
    );
    const nextState = extractSurfaceState(nextCreateSurfaceMessage);
    return { result: resetResult, nextCreateSurfaceMessage, nextState };
  }

  // Always read referenceFiles from serverSecrets (with legacy fallback ONLY when serverSecrets is null);
  // strictly ignore untrusted client args.referenceFiles.
  const secretRefFiles =
    surface.serverSecrets &&
    typeof surface.serverSecrets === 'object' &&
    !Array.isArray(surface.serverSecrets) &&
    surface.serverSecrets.referenceFiles &&
    typeof surface.serverSecrets.referenceFiles === 'object' &&
    !Array.isArray(surface.serverSecrets.referenceFiles)
      ? (surface.serverSecrets.referenceFiles as Record<string, string>)
      : null;

  let referenceFiles: Record<string, string> = {};
  if (secretRefFiles) {
    referenceFiles = secretRefFiles;
  } else if (surface.serverSecrets === null) {
    const legacyStateRef =
      currentState.referenceFiles &&
      typeof currentState.referenceFiles === 'object' &&
      !Array.isArray(currentState.referenceFiles)
        ? (currentState.referenceFiles as Record<string, string>)
        : {};
    referenceFiles = { ...legacyStateRef };
    for (const tab of tabs) {
      if (typeof tab.referenceContent === 'string' && !(tab.id in referenceFiles)) {
        referenceFiles[tab.id] = tab.referenceContent;
      }
    }
  }

  // Read validationRules and exerciseSteps strictly from serverSecrets ONLY (never client args or public state).
  const secretValidationRules =
    surface.serverSecrets &&
    typeof surface.serverSecrets === 'object' &&
    !Array.isArray(surface.serverSecrets) &&
    Array.isArray(surface.serverSecrets.validationRules)
      ? (surface.serverSecrets.validationRules as ConfigValidationRule[])
      : undefined;

  const secretExerciseSteps =
    surface.serverSecrets &&
    typeof surface.serverSecrets === 'object' &&
    !Array.isArray(surface.serverSecrets) &&
    Array.isArray(surface.serverSecrets.exerciseSteps)
      ? (surface.serverSecrets.exerciseSteps as ConfigExerciseStep[])
      : undefined;

  let beatId: string | undefined;
  if (args.beatId !== undefined && args.beatId !== null) {
    if (typeof args.beatId !== 'string' || args.beatId.length > 120) {
      throw new RpcValidationError('args.beatId must be a string up to 120 characters', 400);
    }
    const trimmedBeat = args.beatId.trim();
    if (trimmedBeat) beatId = trimmedBeat;
  } else if (typeof surface.beatId === 'string' && surface.beatId.trim()) {
    beatId = surface.beatId.trim();
  }

  const result = validateConfigFiles({
    files: filesInput,
    tabs,
    referenceFiles,
    validationRules: secretValidationRules,
    exerciseSteps: secretExerciseSteps,
    beatId,
    submissionId,
    nowIso,
  });

  const requestedActiveFileId =
    typeof args.activeFileId === 'string' &&
    args.activeFileId.trim() &&
    args.activeFileId.trim() !== FINISHED_EXAMPLE_TAB_ID &&
    (declaredTabIds.size === 0 || declaredTabIds.has(args.activeFileId.trim()))
      ? args.activeFileId.trim()
      : undefined;

  const nextCreateSurfaceMessage = applyRpcResultToSurface(
    surface.publicSnapshot,
    'config_inspector',
    result,
    requestedActiveFileId ? { activeFileId: requestedActiveFileId } : undefined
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
  // Read authoritative full stages from serverSecrets (falling back to legacy public state.stages ONLY for pre-fix rows)
  const secretStages =
    surface.serverSecrets &&
    typeof surface.serverSecrets === 'object' &&
    !Array.isArray(surface.serverSecrets) &&
    Array.isArray(surface.serverSecrets.stages)
      ? (surface.serverSecrets.stages as ScenarioStageInput[])
      : null;
  const stages: ScenarioStageInput[] = secretStages
    ? secretStages
    : surface.serverSecrets === null && Array.isArray(currentState.stages)
      ? (currentState.stages as ScenarioStageInput[])
      : [];

  // Idempotent reset/replay action (`args.action === 'reset'`)
  if (args.action === 'reset') {
    let resetResult;
    try {
      resetResult = resetScenarioWalkthrough({
        stages,
        submissionId,
        nowIso,
      });
    } catch (err) {
      if (err instanceof ScenarioWalkthroughError) {
        throw new RpcValidationError(err.message, err.statusCode);
      }
      throw new RpcValidationError(
        err instanceof Error ? err.message : 'Failed to reset scenario walkthrough',
        400
      );
    }
    const nextCreateSurfaceMessage = applyRpcResultToSurface(
      surface.publicSnapshot,
      'scenario_walkthrough',
      resetResult as unknown as Record<string, unknown>
    );
    const nextState = extractSurfaceState(nextCreateSurfaceMessage);
    return {
      result: resetResult as unknown as RpcResponse['result'],
      nextCreateSurfaceMessage,
      nextState,
    };
  }

  const history = Array.isArray(currentState.history)
    ? (currentState.history as ScenarioHistoryEntry[])
    : Array.isArray(currentState.committedHistory)
      ? (currentState.committedHistory as ScenarioHistoryEntry[])
      : [];

  let result;
  let normalizedStages;
  try {
    normalizedStages = normalizeScenarioStages(stages);
    result = commitScenarioStageDecision({
      state: {
        stages: normalizedStages,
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

  const nextStageObj = result.completed
    ? null
    : normalizedStages.find((s) => s.stageId === result.currentStageId) ?? null;
  const projectedCurrentStage = nextStageObj ? projectPublicScenarioStage(nextStageObj) : null;
  const remainingStageRange = result.completed
    ? { min: 0, max: 0 }
    : computeRemainingStageRange(normalizedStages, result.currentStageId);
  const activeStageNumber = result.completed
    ? Math.max(1, result.history.length)
    : result.history.length + 1;

  const enrichedResult = {
    ...result,
    currentStage: projectedCurrentStage,
    stageCount: normalizedStages.length,
    activeStageNumber,
    remainingStageRange,
  };

  const nextCreateSurfaceMessage = applyRpcResultToSurface(
    surface.publicSnapshot,
    'scenario_walkthrough',
    enrichedResult
  );
  const nextState = extractSurfaceState(nextCreateSurfaceMessage);
  return { result: enrichedResult, nextCreateSurfaceMessage, nextState };
}

/** One action in a Request Lab or What-if Lab. The rules live in `src/lib/labs`. */
function handleLabAction(
  kind: LabWidgetKind,
  params: Parameters<DeterministicRpcHandler>[0]
): DeterministicRpcExecutionOutput {
  const { surface, submissionId, args } = params;
  if (surface.widgetKind !== kind) {
    throw new RpcValidationError(`Surface "${surface.surfaceId}" is not a ${kind}`, 400);
  }
  let next: LabSurfaceFields;
  try {
    next = runLabAction({
      kind,
      state: extractSurfaceState(surface.publicSnapshot),
      secrets: surface.serverSecrets,
      args,
      submissionId,
    });
  } catch (err) {
    if (err instanceof LabActionError) throw new RpcValidationError(err.message, err.statusCode);
    throw err;
  }
  const nextCreateSurfaceMessage = applyRpcResultToSurface(surface.publicSnapshot, kind, { ...next });
  return {
    result: { form: next.lab.form, actionCount: next.lab.actionCount, completed: next.completed },
    nextCreateSurfaceMessage,
    nextState: extractSurfaceState(nextCreateSurfaceMessage),
  };
}

export const DETERMINISTIC_RPC_REGISTRY: Record<RpcFn, DeterministicRpcHandler> = {
  stepSimulation: handleStepSimulation,
  checkConceptAnswer: handleCheckConceptAnswer,
  validateConfig: handleValidateConfig,
  commitScenarioStage: handleCommitScenarioStage,
  runRequestLab: (params) => handleLabAction('request_lab', params),
  runWhatIfLab: (params) => handleLabAction('what_if_lab', params),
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
