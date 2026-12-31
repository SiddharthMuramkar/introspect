import { RendererState } from '@a2ui/agent';
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1';
import { cryptoShuffle } from '@/lib/assessments/shuffle';
import {
  listRegisteredExamContracts,
  type ExamContract,
} from '@/lib/content/exam-contracts';
import { normalizeExamCode, type ExamCode } from '@/lib/content/exam-registry';
import {
  CCAF_CATALOG_ID,
  assertValidUax31Identifier,
  createCcafServerCatalog,
  makeInlineSurfaceId,
  makeStageSurfaceId,
  makeUax31Id,
} from './ccaf-catalog-shared';
import { sanitizeForA2uiDataModel } from './client-surface-utils';
import { dropSettledSelection } from './draft-sync';
import {
  assertZeroSecretsSerialized,
  findForbiddenSecretKeyPath,
  isForbiddenSecretKey,
} from './redaction';
import {
  FINISHED_EXAMPLE_MAX_ANNOTATIONS,
  FINISHED_EXAMPLE_MAX_LINE_LENGTH,
  FINISHED_EXAMPLE_MAX_LINES,
  FINISHED_EXAMPLE_MAX_NOTE_WORDS,
  FINISHED_EXAMPLE_MIN_ANNOTATIONS,
  FINISHED_EXAMPLE_TAB_ID,
  countFinishedExampleWords,
  splitFinishedExampleLines,
  type ConfigInspectorFinishedExampleInput,
  type ConfigInspectorFinishedExampleState,
} from './finished-example';
import {
  inferConfigFileFormat,
  type ConfigExerciseStep,
  type ConfigValidationRule,
} from './config-inspector';
import {
  computeRemainingStageRange,
  normalizeScenarioStages,
  projectPublicScenarioStage,
  type NormalizedScenarioStage,
  type ScenarioChoiceInput,
  type ScenarioStageInput,
} from './scenario-walkthrough';
import {
  DEFAULT_SIMULATION_CONFIG,
  LESSON_SCENARIO_SUMMARY,
  SIMULATION_ARCHETYPE_TABLES,
  SIMULATION_TABLE_VERSION,
  createInitialSimulationMachineState,
  normalizeSimulationConfig,
  resolveHookLifecycleScenario,
} from './simulations';
import type {
  ArchitectureLayout,
  ConceptCheckFirstAttempt,
  ConceptCheckGradingResult,
  ConceptCheckKind,
  ConceptCheckOption,
  ConfigFileDiff,
  ConfigFileFormat,
  ConfigValidationResult,
  ScenarioCommitResult,
  SimulationArchetype,
  SimulationConfigDraft,
  SimulationMachineState,
  SimulationRunResult,
  WidgetKind,
} from '@/lib/contracts';
import {
  DEBRIEF_SUMMARY_SURFACE_ID,
  type DebriefSummaryDTO,
} from '@/lib/debrief/types';
import { mergeLabDraft, openLab, type LabSurfaceFields } from '@/lib/labs/engine';
import { isLabWidgetKind, type LabWidgetKind } from '@/lib/labs/kinds';
import type { RequestLab, WhatIfLab } from '@/lib/labs/lab-schemas';

export class DraftValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DraftValidationError';
  }
}

export interface ConceptCheckServerSecrets {
  checkKind: ConceptCheckKind;
  correctOptionId: string;
  correctOptionIds: string[];
  rationale: string;
  perOptionRationales: Record<string, string>;
  flawTypes?: Record<string, string>;
  citationIndices: number[];
  maxAttempts?: 1 | 2;
}

export {
  FINISHED_EXAMPLE_TAB_ID,
  type ConfigInspectorFinishedExampleInput,
  type ConfigInspectorFinishedExampleState,
};

export interface ConfigInspectorTab {
  id: string;
  label: string;
  path?: string;
  fileKind?: ConfigFileFormat;
  format?: ConfigFileFormat;
  language?: 'json' | 'markdown' | 'yaml' | 'typescript' | 'python';
  content: string;
  referenceContent?: string;
  summary?: string;
}

export type ArchitectureNodeRole =
  | 'user'
  | 'agent'
  | 'subagent'
  | 'hook'
  | 'tool'
  | 'human'
  | 'policy'
  | 'output'
  | 'artifact'
  | 'service'
  | 'pipeline'
  | 'session';

export interface ArchitectureDiagramNode {
  id: string;
  label: string;
  role: ArchitectureNodeRole;
  detail?: string;
}

export interface ArchitectureDiagramEdge {
  id?: string;
  from: string;
  to: string;
  label: string;
  kind: 'allow' | 'deny' | 'normalize' | 'escalate' | 'data';
}

export interface SequenceParticipant {
  id: string;
  label: string;
  role: ArchitectureNodeRole;
  detail?: string;
}

export interface SequenceMessage {
  id: string;
  from: string;
  to: string;
  label: string;
  kind: 'allow' | 'deny' | 'normalize' | 'escalate' | 'data';
  detail?: string;
}

export type ScenarioWalkthroughChoice = ScenarioChoiceInput;

export type ScenarioWalkthroughStage = ScenarioStageInput;

export interface AllowlistedTutorPatch {
  tutorAnnotation?: string;
  diagnostics?: Array<string | Record<string, unknown>>;
  highlightLines?: Record<string, number[]> | number[];
  referenceDiff?: string | Record<string, string> | ConfigFileDiff[];
  citations?: number[];
  hint?: string;
  activeTraceNodeIds?: string[];
  activeTraceEdgeIds?: string[];
  explanationNote?: string;
  highlightStepIndex?: number | null;
  highlightedTopicId?: string | null;
}

/**
 * Strictly allowlisted Tutor-owned feedback fields for `patch_widget`.
 */
export const TUTOR_PATCH_ALLOWLIST = new Set([
  'tutorAnnotation',
  'diagnostics',
  'highlightLines',
  'referenceDiff',
  'citations',
  'hint',
  'activeTraceNodeIds',
  'activeTraceEdgeIds',
  'explanationNote',
  'highlightStepIndex',
  'highlightedTopicId',
]);

/**
 * Per-widget strict Tutor patch allowlists.
 */
export const CONFIG_INSPECTOR_TUTOR_PATCH_ALLOWLIST = new Set([
  'tutorAnnotation',
  'diagnostics',
  'highlightLines',
  'referenceDiff',
  'citations',
  'hint',
  'explanationNote',
]);

export const SCENARIO_WALKTHROUGH_TUTOR_PATCH_ALLOWLIST = new Set([
  'tutorAnnotation',
  'citations',
  'hint',
  'explanationNote',
]);

/** The labs have no diagnostics, lines or traces that the Tutor could mark. */
export const LAB_TUTOR_PATCH_ALLOWLIST = new Set([
  'tutorAnnotation',
  'citations',
  'hint',
  'explanationNote',
]);

export const DEBRIEF_SUMMARY_TUTOR_PATCH_ALLOWLIST = new Set([
  'tutorAnnotation',
  'citations',
  'hint',
  'explanationNote',
  'highlightedTopicId',
]);

/**
 * Explicitly forbidden learner-owned fields that `patch_widget` must NEVER overwrite.
 */
export const LEARNER_OWNED_FIELDS = new Set([
  'files',
  'draftFiles',
  'tabs',
  'notes',
  'learnerNotes',
  'config',
  'draft',
  'selectedOptionId',
  'selectedOptionIds',
  'selectedChoiceId',
  'activeTab',
  'activeFile',
  'activeFileId',
  'lastLearnerTabId',
  'userInput',
  'history',
  'committedHistory',
  'currentStageId',
  'currentStage',
  'stageCount',
  'activeStageNumber',
  'remainingStageRange',
  'completed',
  'stages',
  'lab',
  'labDraft',
]);

const LEARNER_DRAFT_ALLOWLIST = new Set([
  'config',
  'draftFiles',
  'notes',
  'learnerNotes',
  'selectedOptionId',
  'selectedOptionIds',
  'selectedChoiceId',
  'activeTab',
  'activeFile',
  'activeFileId',
  'userInput',
  'selectedEventId',
  'labDraft',
]);

const FLAT_SIM_CONFIG_KEYS = new Set([
  'requireIdentityGate',
  'refundThresholdUsd',
  'preToolUseAction',
  'postToolUseNormalize',
  'handoffFields',
]);

function createValidatorState(): RendererState {
  return new RendererState([basicCatalog, createCcafServerCatalog()]);
}

/**
 * Atomically validates one or more A2UI v1.0 messages against the combined
 * Basic Catalog + CCAF custom catalog using `@a2ui/agent` `RendererState.commit()`.
 * Also validates UAX #31 surfaceId and component IDs strictly.
 */
export function validateA2uiMessages(messages: Array<Record<string, unknown>>): string[] {
  for (const msg of messages) {
    const cs = msg.createSurface as Record<string, unknown> | undefined;
    if (cs) {
      if (typeof cs.surfaceId !== 'string') {
        throw new Error('createSurface message missing string surfaceId');
      }
      assertValidUax31Identifier(cs.surfaceId, 'surfaceId');
      const components = Array.isArray(cs.components)
        ? (cs.components as Array<Record<string, unknown>>)
        : [];
      for (const comp of components) {
        if (typeof comp.id !== 'string') {
          throw new Error('A2UI component missing string id');
        }
        assertValidUax31Identifier(comp.id, 'component id');
      }
    }
  }
  const state = createValidatorState();
  return state.commit(messages);
}

function deepClone<T>(value: T): T {
  return structuredClone(value);
}

const sanitizeDataModelKeysForA2ui = sanitizeForA2uiDataModel;

export function getRootStateKey(createSurfaceMessage: Record<string, unknown>): {
  surfaceId: string;
  rootKey: string;
  statePath: string;
  componentName: string;
} {
  const cs = createSurfaceMessage.createSurface as Record<string, unknown> | undefined;
  if (!cs || typeof cs.surfaceId !== 'string') {
    throw new Error('Invalid canonical createSurface message: missing createSurface.surfaceId');
  }
  const components = Array.isArray(cs.components)
    ? (cs.components as Array<Record<string, unknown>>)
    : [];
  const root = components.find((c) => c.id === 'root') ?? components[0];
  if (!root || typeof root.component !== 'string') {
    throw new Error('Invalid canonical createSurface message: missing root component');
  }
  const statePath =
    typeof root.statePath === 'string' && root.statePath.startsWith('/')
      ? root.statePath
      : '/state';
  const rootKey = statePath.replace(/^\/+/, '').split('/')[0] || 'state';
  return {
    surfaceId: cs.surfaceId,
    rootKey,
    statePath: `/${rootKey}`,
    componentName: root.component,
  };
}

export function extractSurfaceState(
  createSurfaceMessage: Record<string, unknown>
): Record<string, unknown> {
  const cs = createSurfaceMessage.createSurface as Record<string, unknown> | undefined;
  const dataModel =
    cs?.dataModel && typeof cs.dataModel === 'object' && !Array.isArray(cs.dataModel)
      ? (cs.dataModel as Record<string, unknown>)
      : {};
  const { rootKey } = getRootStateKey(createSurfaceMessage);
  const slice = dataModel[rootKey];
  if (slice && typeof slice === 'object' && !Array.isArray(slice)) {
    return slice as Record<string, unknown>;
  }
  return {};
}

export function replaceSurfaceState(
  existingCreateSurfaceMessage: Record<string, unknown>,
  nextState: Record<string, unknown>
): Record<string, unknown> {
  const { rootKey } = getRootStateKey(existingCreateSurfaceMessage);
  const nextMsg = deepClone(existingCreateSurfaceMessage);
  const cs = nextMsg.createSurface as Record<string, unknown>;
  const dataModel = (cs.dataModel ?? {}) as Record<string, unknown>;
  dataModel[rootKey] = deepClone(nextState);
  cs.dataModel = dataModel;
  validateA2uiMessages([nextMsg]);
  return nextMsg;
}

// ============================================================================
// 1. SimulationLab Compiler (all 5 CCA-F archetypes)
// ============================================================================

export function compileSimulationLabSurface(params: {
  surfaceId?: string;
  useStagePrefix?: boolean;
  archetype?: SimulationArchetype;
  title?: string;
  scenarioSummary?: string;
  initialVariables?: Record<string, unknown>;
  config?: SimulationConfigDraft;
  machine?: SimulationMachineState;
  lastRun?: SimulationRunResult | null;
  notes?: string;
  tutorAnnotation?: string;
  explanationNote?: string;
  diagnostics?: Array<string | Record<string, unknown>>;
  highlightStepIndex?: number | null;
  citations?: number[];
}): {
  surfaceId: string;
  title: string;
  state: Record<string, unknown>;
  createSurfaceMessage: Record<string, unknown>;
} {
  const archetype: SimulationArchetype = params.archetype ?? 'hook_lifecycle';
  const spec = SIMULATION_ARCHETYPE_TABLES[archetype];

  let surfaceId: string;
  if (params.useStagePrefix) {
    surfaceId = makeStageSurfaceId(params.surfaceId || `sim_${archetype}`);
  } else if (params.surfaceId) {
    surfaceId = params.surfaceId.startsWith('stage_')
      ? makeStageSurfaceId(params.surfaceId)
      : makeUax31Id('sim', params.surfaceId.replace(/^sim_/, ''));
  } else {
    surfaceId = 'sim_ex1_hook_lifecycle';
  }

  const sanitizedInitialVariables: Record<string, unknown> | undefined =
    params.initialVariables && Object.keys(params.initialVariables).length > 0
      ? deepClone(params.initialVariables)
      : undefined;

  const title = params.title?.trim() || spec.defaultTitle;
  const scenarioSummary =
    params.scenarioSummary?.trim() ||
    (archetype === 'hook_lifecycle' ? LESSON_SCENARIO_SUMMARY : spec.defaultSummary);
  const machine =
    params.machine ??
    createInitialSimulationMachineState(
      archetype,
      sanitizedInitialVariables ? { variables: sanitizedInitialVariables } : undefined
    );
  const config =
    archetype === 'hook_lifecycle'
      ? normalizeSimulationConfig(params.config ?? DEFAULT_SIMULATION_CONFIG)
      : params.config
        ? normalizeSimulationConfig(params.config)
        : undefined;

  const state: Record<string, unknown> = {
    archetype,
    tableVersion: SIMULATION_TABLE_VERSION,
    machine,
    ...(sanitizedInitialVariables ? { initialVariables: sanitizedInitialVariables } : {}),
    ...(config ? { config, initialConfig: deepClone(config) } : {}),
    lastRun: params.lastRun ?? null,
    notes: params.notes ?? config?.learnerNotes ?? '',
    tutorAnnotation: params.tutorAnnotation ?? '',
    explanationNote: params.explanationNote ?? '',
    diagnostics: params.diagnostics ?? [],
    highlightStepIndex: params.highlightStepIndex ?? null,
    citations: params.citations ?? [],
  };

  const hookScenario =
    archetype === 'hook_lifecycle'
      ? resolveHookLifecycleScenario(sanitizedInitialVariables)
      : null;

  const rootComponent: Record<string, unknown> = {
    id: 'root',
    component: 'SimulationLab',
    archetype,
    title,
    scenarioSummary,
    tableVersion: SIMULATION_TABLE_VERSION,
    statePath: '/simulation',
    ...(hookScenario
      ? {
          customerName: hookScenario.customerName,
          orderId: hookScenario.orderId,
          refundAmountUsd: hookScenario.refundAmountUsd,
          policyLimitUsd: hookScenario.policyLimitUsd,
        }
      : {}),
  };

  const createSurfaceMessage: Record<string, unknown> = {
    version: '1.0',
    createSurface: {
      surfaceId,
      catalogId: CCAF_CATALOG_ID,
      components: [rootComponent],
      dataModel: {
        simulation: state,
      },
    },
  };

  assertZeroSecretsSerialized(createSurfaceMessage, 'compileSimulationLabSurface');
  validateA2uiMessages([createSurfaceMessage]);
  return { surfaceId, title, state, createSurfaceMessage };
}

// ============================================================================
// 2. ConceptCheck Compiler (single_choice A-D, multi_select, spot_the_bug)
// ============================================================================

export function compileConceptCheckSurface(params: {
  surfaceId?: string;
  useInlinePrefix?: boolean;
  checkId: string;
  checkKind?: ConceptCheckKind;
  pickCount?: 2 | 3;
  maxAttempts?: 1 | 2;
  prompt: string;
  codeSnippet?: string;
  codeLanguage?: string;
  examDomain: string;
  taskStatement: string;
  /** Optional exam context for non-`ccar-f` official guide skill titles (omitted defaults to `ccar-f`). */
  examCode?: ExamCode | string | null;
  contract?: ExamContract | null;
  /** Explicit official guide skill name (`task_statements.title`) for non-`ccar-f` titles. */
  skillTitle?: string | null;
  options: ConceptCheckOption[];
  answerKey?: string;
  correctOptionIds?: string[];
  rationale: string;
  perOptionRationales?: Record<string, string>;
  flawTypes?: Record<string, string>;
  citationIndices: number[];
}): {
  surfaceId: string;
  title: string;
  state: Record<string, unknown>;
  createSurfaceMessage: Record<string, unknown>;
  serverSecrets: ConceptCheckServerSecrets;
} {
  const cleanCheckId = params.checkId.trim() || `chk_${Date.now().toString(36)}`;
  const checkKind: ConceptCheckKind = params.checkKind ?? 'single_choice';

  let surfaceId: string;
  if (params.useInlinePrefix) {
    surfaceId = makeInlineSurfaceId(params.surfaceId || cleanCheckId);
  } else if (params.surfaceId) {
    surfaceId = params.surfaceId.startsWith('inline_')
      ? makeInlineSurfaceId(params.surfaceId)
      : makeUax31Id('chk', params.surfaceId.replace(/^chk_/, ''));
  } else {
    surfaceId = makeUax31Id('chk', cleanCheckId.replace(/^chk_/, ''));
  }

  if (!params.options || params.options.length < 2) {
    throw new Error('ConceptCheck requires at least 2 options.');
  }

  const optionIds = new Set(params.options.map((o) => o.id));
  if (optionIds.size !== params.options.length) {
    throw new Error('ConceptCheck option ids must be unique.');
  }

  const normalizedCorrectIds =
    Array.isArray(params.correctOptionIds) && params.correctOptionIds.length > 0
      ? [...new Set(params.correctOptionIds.map((id) => id.trim()).filter(Boolean))]
      : params.answerKey?.trim()
        ? [params.answerKey.trim()]
        : [];

  if (normalizedCorrectIds.length === 0) {
    throw new Error('ConceptCheck requires at least one correct option id.');
  }
  if (
    (checkKind === 'single_choice' || checkKind === 'spot_the_bug') &&
    normalizedCorrectIds.length !== 1
  ) {
    throw new Error(`${checkKind} ConceptCheck requires exactly one correct option id.`);
  }
  for (const cid of normalizedCorrectIds) {
    if (!optionIds.has(cid)) {
      throw new Error(
        `ConceptCheck answerKey "${cid}" does not match any option id (${[...optionIds].join(', ')})`
      );
    }
  }

  const rationale = params.rationale.trim();
  if (rationale.length < 8) {
    throw new Error('ConceptCheck rationale must be at least 8 characters.');
  }

  if (checkKind === 'spot_the_bug' && (!params.codeSnippet || params.codeSnippet.trim().length < 4)) {
    throw new Error('spot_the_bug ConceptCheck requires a non-empty codeSnippet.');
  }

  let pickCount: 2 | 3 | undefined;
  if (params.pickCount !== undefined) {
    if (params.pickCount !== 2 && params.pickCount !== 3) {
      throw new Error('ConceptCheck pickCount must be 2 or 3.');
    }
    if (checkKind !== 'multi_select') {
      throw new Error('ConceptCheck pickCount is only allowed on multi_select checks.');
    }
    if (normalizedCorrectIds.length !== params.pickCount) {
      throw new Error(
        `ConceptCheck pickCount (${params.pickCount}) must equal the number of distinct correct option ids (${normalizedCorrectIds.length}).`
      );
    }
    pickCount = params.pickCount;
  }

  const maxAttempts: 1 | 2 = params.maxAttempts === 2 ? 2 : 1;

  // Extract ALL secrets strictly into serverSecrets before constructing public surface!
  const serverSecrets: ConceptCheckServerSecrets = {
    checkKind,
    correctOptionId: normalizedCorrectIds[0],
    correctOptionIds: normalizedCorrectIds,
    rationale,
    perOptionRationales: params.perOptionRationales ?? {},
    ...(params.flawTypes ? { flawTypes: params.flawTypes } : {}),
    citationIndices: params.citationIndices,
    ...(maxAttempts === 2 ? { maxAttempts: 2 } : {}),
  };

  const shuffledOptions = cryptoShuffle(params.options);
  const sanitizedOptions = shuffledOptions.map((opt) => ({
    id: opt.id,
    label: opt.label,
  }));

  const state: Record<string, unknown> = {
    checkId: cleanCheckId,
    checkKind,
    ...(pickCount !== undefined ? { pickCount } : {}),
    excludedFromMastery: true,
    ...(maxAttempts === 2 ? { maxAttempts: 2, firstAttempt: null } : {}),
    ...(params.codeSnippet ? { codeSnippet: params.codeSnippet } : {}),
    ...(params.codeLanguage ? { codeLanguage: params.codeLanguage } : {}),
    options: sanitizedOptions,
    selectedOptionId: null,
    selectedOptionIds: [],
    grading: null,
    hint: null,
    tutorAnnotation: '',
    explanationNote: '',
    citations: params.citationIndices,
  };

  const createSurfaceMessage: Record<string, unknown> = {
    version: '1.0',
    createSurface: {
      surfaceId,
      catalogId: CCAF_CATALOG_ID,
      components: [
        {
          id: 'root',
          component: 'ConceptCheck',
          checkId: cleanCheckId,
          checkKind,
          ...(pickCount !== undefined ? { pickCount } : {}),
          prompt: params.prompt.trim(),
          examDomain: params.examDomain.trim(),
          taskStatement: params.taskStatement.trim(),
          excludedFromMastery: true,
          statePath: '/conceptCheck',
        },
      ],
      dataModel: {
        conceptCheck: state,
      },
    },
  };

  // Defense-in-depth leak assertion BEFORE returning or validating
  const secretLiterals = [
    rationale,
    ...Object.values(params.perOptionRationales ?? {}),
  ];
  assertZeroSecretsSerialized(createSurfaceMessage, 'compileConceptCheckSurface', {
    knownSecretLiterals: secretLiterals,
  });

  validateA2uiMessages([createSurfaceMessage]);

  let title: string;
  const resolvedExamCode: ExamCode = (() => {
    if (params.contract) return params.contract.examCode;
    if (typeof params.examCode === 'string' && params.examCode.trim().length > 0) {
      return normalizeExamCode(params.examCode);
    }
    return 'ccar-f';
  })();

  if (resolvedExamCode === 'ccar-f') {
    title = `Quick check (${params.taskStatement})`;
  } else {
    const trimmedTs = params.taskStatement.trim();
    const explicitSkillTitle =
      typeof params.skillTitle === 'string' && params.skillTitle.trim().length > 0
        ? params.skillTitle.trim()
        : null;
    const contractForExam =
      params.contract ??
      listRegisteredExamContracts().find((c) => c.examCode === resolvedExamCode) ??
      null;
    const mappedSkillTitle =
      explicitSkillTitle ??
      contractForExam?.taskStatements
        .find((ts) => ts.taskStatementId === trimmedTs)
        ?.title?.trim() ??
      null;
    title = mappedSkillTitle ? `Quick check (${mappedSkillTitle})` : 'Quick check';
  }

  return {
    surfaceId,
    title,
    state,
    createSurfaceMessage,
    serverSecrets,
  };
}

// ============================================================================
// 3. ConfigInspector Compiler (clean seam for #31's full 7-format editor)
// ============================================================================

export interface ConfigInspectorServerSecrets {
  referenceFiles: Record<string, string>;
  validationRules?: ConfigValidationRule[];
  exerciseSteps?: ConfigExerciseStep[];
}

function normalizeFinishedExample(
  input: ConfigInspectorFinishedExampleInput
): ConfigInspectorFinishedExampleState {
  const companyLine = input.companyLine.trim();
  if (!companyLine || companyLine.length > 160 || companyLine.includes('\n')) {
    throw new Error('ConfigInspector finishedExample.companyLine must be a single non-empty line up to 160 characters');
  }
  const filePath = (input.filePath ?? input.path ?? '').trim();
  if (!filePath || filePath.length > 160) {
    throw new Error('ConfigInspector finishedExample.path must be a non-empty string up to 160 characters');
  }
  const lines = splitFinishedExampleLines(input.content);
  if (!lines.some((line) => line.trim().length > 0)) {
    throw new Error('ConfigInspector finishedExample.content must not be empty');
  }
  if (lines.length < 1 || lines.length > FINISHED_EXAMPLE_MAX_LINES) {
    throw new Error(
      `ConfigInspector finishedExample.content must have 1 to ${FINISHED_EXAMPLE_MAX_LINES} lines (found ${lines.length})`
    );
  }
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].length > FINISHED_EXAMPLE_MAX_LINE_LENGTH) {
      throw new Error(
        `ConfigInspector finishedExample.content line ${i + 1} exceeds ${FINISHED_EXAMPLE_MAX_LINE_LENGTH} characters`
      );
    }
  }
  if (
    !Array.isArray(input.annotations) ||
    input.annotations.length < FINISHED_EXAMPLE_MIN_ANNOTATIONS ||
    input.annotations.length > FINISHED_EXAMPLE_MAX_ANNOTATIONS
  ) {
    throw new Error(
      `ConfigInspector finishedExample.annotations must have ${FINISHED_EXAMPLE_MIN_ANNOTATIONS} to ${FINISHED_EXAMPLE_MAX_ANNOTATIONS} entries`
    );
  }
  const seenLines = new Set<number>();
  const normalizedAnnotations = input.annotations.map((ann) => {
    if (!Number.isInteger(ann.line) || ann.line < 1 || ann.line > lines.length) {
      throw new Error(
        `ConfigInspector finishedExample annotation line ${ann.line} is outside 1..${lines.length}`
      );
    }
    if (seenLines.has(ann.line)) {
      throw new Error(`ConfigInspector finishedExample has duplicate annotation for line ${ann.line}`);
    }
    seenLines.add(ann.line);
    const note = ann.note.trim();
    const wordCount = countFinishedExampleWords(note);
    if (wordCount === 0 || wordCount > FINISHED_EXAMPLE_MAX_NOTE_WORDS) {
      throw new Error(
        `ConfigInspector finishedExample annotation on line ${ann.line} must be 1 to ${FINISHED_EXAMPLE_MAX_NOTE_WORDS} words`
      );
    }
    return { line: ann.line, note };
  });

  return {
    companyLine,
    filePath,
    fileKind: input.fileKind,
    ...(input.language ? { language: input.language } : {}),
    content: lines.join('\n'),
    annotations: normalizedAnnotations,
  };
}

export function compileConfigInspectorSurface(params: {
  surfaceId?: string;
  useStagePrefix?: boolean;
  sessionId?: string;
  title: string;
  subtitle?: string;
  configFormat?:
    | 'json'
    | 'markdown'
    | 'yaml'
    | ConfigFileFormat;
  tabs: ConfigInspectorTab[];
  finishedExample?: ConfigInspectorFinishedExampleInput;
  referenceFiles?: Record<string, string>;
  validationRules?: readonly ConfigValidationRule[];
  exerciseSteps?: readonly ConfigExerciseStep[];
  activeTab?: string;
  activeFileId?: string;
  tutorAnnotation?: string;
  explanationNote?: string;
  hint?: string | null;
  diagnostics?: Array<string | Record<string, unknown>>;
  highlightLines?: Record<string, number[]> | number[];
  referenceDiff?: string | Record<string, string> | ConfigFileDiff[] | null;
  citations?: number[];
}): {
  surfaceId: string;
  title: string;
  state: Record<string, unknown>;
  createSurfaceMessage: Record<string, unknown>;
  serverSecrets: ConfigInspectorServerSecrets | null;
} {
  if (!params.tabs || params.tabs.length === 0) {
    throw new Error('ConfigInspector requires at least one tab');
  }
  const seenTabIds = new Set<string>();
  for (const tab of params.tabs) {
    if (!tab.id || !tab.id.trim()) {
      throw new Error('ConfigInspector tab id must be a non-empty string');
    }
    if (tab.id === FINISHED_EXAMPLE_TAB_ID) {
      throw new Error(`ConfigInspector tab id "${FINISHED_EXAMPLE_TAB_ID}" is reserved`);
    }
    if (seenTabIds.has(tab.id)) {
      throw new Error(`ConfigInspector duplicate tab id "${tab.id}"`);
    }
    seenTabIds.add(tab.id);
  }

  const finishedExample = params.finishedExample
    ? normalizeFinishedExample(params.finishedExample)
    : undefined;

  const surfaceId = params.useStagePrefix
    ? makeStageSurfaceId(params.surfaceId || 'cfg_inspector')
    : params.surfaceId
      ? params.surfaceId.startsWith('stage_')
        ? makeStageSurfaceId(params.surfaceId)
        : makeUax31Id('cfg', params.surfaceId.replace(/^cfg_/, ''))
      : 'cfg_ex1_hooks_reference';

  const title = params.title.trim();
  const referenceFiles: Record<string, string> = { ...(params.referenceFiles ?? {}) };
  const normalizedTabs = params.tabs.map((tab) => {
    const filePath = tab.path?.trim() || tab.label.trim() || tab.id;
    const format = inferConfigFileFormat({
      format: tab.format,
      fileKind: tab.fileKind,
      path: filePath,
      label: tab.label,
      fileId: tab.id,
    });
    const language =
      tab.language ??
      (format === 'claude_md' || format === 'rules_md' || format === 'review_md'
        ? 'markdown'
        : 'json');
    if (typeof tab.referenceContent === 'string') {
      referenceFiles[tab.id] = tab.referenceContent;
    }
    return {
      id: tab.id,
      label: tab.label,
      filePath,
      fileKind: format,
      format,
      language,
      content: tab.content,
      ...(tab.summary ? { summary: tab.summary } : {}),
    };
  });

  const configFormat = params.configFormat ?? normalizedTabs[0].format ?? 'json';
  const requestedActive = params.activeFileId ?? params.activeTab;
  const activeTab =
    requestedActive &&
    (seenTabIds.has(requestedActive) ||
      (Boolean(finishedExample) && requestedActive === FINISHED_EXAMPLE_TAB_ID))
      ? requestedActive
      : finishedExample
        ? FINISHED_EXAMPLE_TAB_ID
        : normalizedTabs[0].id;

  const files: Record<string, string> = {};
  for (const tab of normalizedTabs) {
    files[tab.id] = tab.content;
  }

  const validationRules =
    Array.isArray(params.validationRules) && params.validationRules.length > 0
      ? deepClone([...params.validationRules])
      : undefined;

  const exerciseSteps =
    Array.isArray(params.exerciseSteps) && params.exerciseSteps.length > 0
      ? deepClone([...params.exerciseSteps])
      : undefined;

  const hasSecrets =
    Object.keys(referenceFiles).length > 0 || Boolean(validationRules) || Boolean(exerciseSteps);
  const serverSecrets: ConfigInspectorServerSecrets | null = hasSecrets
    ? {
        referenceFiles,
        ...(validationRules ? { validationRules } : {}),
        ...(exerciseSteps ? { exerciseSteps } : {}),
      }
    : null;

  const state: Record<string, unknown> = {
    title,
    ...(params.sessionId ? { sessionId: params.sessionId } : {}),
    activeTab,
    activeFile: activeTab,
    activeFileId: activeTab,
    ...(finishedExample
      ? {
          finishedExample,
          lastLearnerTabId: activeTab !== FINISHED_EXAMPLE_TAB_ID ? activeTab : null,
        }
      : {}),
    tabs: normalizedTabs,
    files,
    draftFiles: { ...files },
    notes: '',
    tutorAnnotation: params.tutorAnnotation ?? '',
    explanationNote: params.explanationNote ?? '',
    hint: params.hint ?? null,
    diagnostics: sanitizeDataModelKeysForA2ui(params.diagnostics ?? []),
    otherStepDiagnostics: [],
    highlightLines: params.highlightLines ?? {},
    referenceDiff: sanitizeDataModelKeysForA2ui(params.referenceDiff ?? null),
    lastValidation: null,
    validationStale: false,
    citations: params.citations ?? [],
  };

  const createSurfaceMessage: Record<string, unknown> = {
    version: '1.0',
    createSurface: {
      surfaceId,
      catalogId: CCAF_CATALOG_ID,
      components: [
        {
          id: 'root',
          component: 'ConfigInspector',
          title,
          ...(params.subtitle ? { subtitle: params.subtitle.trim() } : {}),
          configFormat,
          statePath: '/configInspector',
        },
      ],
      dataModel: {
        configInspector: state,
      },
    },
  };

  assertZeroSecretsSerialized(createSurfaceMessage, 'compileConfigInspectorSurface');
  validateA2uiMessages([createSurfaceMessage]);
  return { surfaceId, title, state, createSurfaceMessage, serverSecrets };
}

// ============================================================================
// 4. ArchitectureDiagram Compiler (dag_lr, dag_tb, sequence)
// ============================================================================

export function compileArchitectureDiagramSurface(params: {
  surfaceId?: string;
  useStagePrefix?: boolean;
  title: string;
  subtitle?: string;
  layout?: ArchitectureLayout;
  nodes?: ArchitectureDiagramNode[];
  edges?: ArchitectureDiagramEdge[];
  participants?: SequenceParticipant[];
  messages?: SequenceMessage[];
  activeTraceNodeIds?: string[];
  activeTraceEdgeIds?: string[];
  tutorAnnotation?: string;
  explanationNote?: string;
  citations?: number[];
}): {
  surfaceId: string;
  title: string;
  state: Record<string, unknown>;
  createSurfaceMessage: Record<string, unknown>;
} {
  const layout: ArchitectureLayout = params.layout ?? 'dag_lr';
  const nodes = params.nodes ?? [];
  const edges = params.edges ?? [];
  const participants = params.participants ?? [];
  const messages = params.messages ?? [];

  if (layout === 'sequence') {
    const effectiveParticipants: SequenceParticipant[] =
      participants.length >= 2
        ? participants
        : nodes.map((n) => ({
            id: n.id,
            label: n.label,
            role: n.role,
            ...(n.detail ? { detail: n.detail } : {}),
          }));
    if (effectiveParticipants.length < 2) {
      throw new Error('Sequence ArchitectureDiagram requires at least 2 participants');
    }
    const participantIds = new Set(effectiveParticipants.map((p) => p.id));
    if (participantIds.size !== effectiveParticipants.length) {
      throw new Error('Sequence ArchitectureDiagram participant ids must be unique');
    }
    const effectiveMessages: SequenceMessage[] =
      messages.length > 0
        ? messages
        : edges.map((e, i) => ({
            id: e.id || `msg_${i + 1}`,
            from: e.from,
            to: e.to,
            label: e.label,
            kind: e.kind,
          }));
    const messageIds = new Set(effectiveMessages.map((m) => m.id));
    if (messageIds.size !== effectiveMessages.length) {
      throw new Error('Sequence ArchitectureDiagram message ids must be unique');
    }
    for (const m of effectiveMessages) {
      if (!participantIds.has(m.from) || !participantIds.has(m.to)) {
        throw new Error(
          `Sequence ArchitectureDiagram message references unknown participant (${m.from} -> ${m.to})`
        );
      }
    }

    const surfaceId = params.useStagePrefix
      ? makeStageSurfaceId(params.surfaceId || 'arch_sequence')
      : params.surfaceId
        ? params.surfaceId.startsWith('stage_')
          ? makeStageSurfaceId(params.surfaceId)
          : makeUax31Id('arch', params.surfaceId.replace(/^arch_/, ''))
        : 'arch_ex1_hook_flow';

    const title = params.title.trim();
    const state: Record<string, unknown> = {
      title,
      layout,
      participants: effectiveParticipants,
      messages: effectiveMessages,
      nodes: effectiveParticipants,
      edges: effectiveMessages.map((m) => ({
        id: m.id,
        from: m.from,
        to: m.to,
        label: m.label,
        kind: m.kind,
      })),
      activeTraceNodeIds: params.activeTraceNodeIds ?? [],
      activeTraceEdgeIds: params.activeTraceEdgeIds ?? [],
      highlightStepIndex: null,
      tutorAnnotation: params.tutorAnnotation ?? '',
      explanationNote: params.explanationNote ?? '',
      citations: params.citations ?? [],
    };

    const createSurfaceMessage: Record<string, unknown> = {
      version: '1.0',
      createSurface: {
        surfaceId,
        catalogId: CCAF_CATALOG_ID,
        components: [
          {
            id: 'root',
            component: 'ArchitectureDiagram',
            title,
            ...(params.subtitle ? { subtitle: params.subtitle.trim() } : {}),
            layout,
            statePath: '/architectureDiagram',
          },
        ],
        dataModel: {
          architectureDiagram: state,
        },
      },
    };

    assertZeroSecretsSerialized(createSurfaceMessage, 'compileArchitectureDiagramSurface');
    validateA2uiMessages([createSurfaceMessage]);
    return { surfaceId, title, state, createSurfaceMessage };
  }

  // DAG layouts (dag_lr | dag_tb)
  if (nodes.length < 2) {
    throw new Error('ArchitectureDiagram requires at least 2 nodes');
  }
  const nodeIds = new Set(nodes.map((n) => n.id));
  if (nodeIds.size !== nodes.length) {
    throw new Error('ArchitectureDiagram node ids must be unique');
  }
  const normalizedEdges = edges.map((edge, idx) => {
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
      throw new Error(
        `ArchitectureDiagram edge references unknown node (${edge.from} -> ${edge.to})`
      );
    }
    return {
      id: edge.id || `edge_${idx + 1}_${edge.from}_${edge.to}`,
      from: edge.from,
      to: edge.to,
      label: edge.label,
      kind: edge.kind,
    };
  });
  const edgeIds = new Set(normalizedEdges.map((e) => e.id));
  if (edgeIds.size !== normalizedEdges.length) {
    throw new Error('ArchitectureDiagram edge ids must be unique');
  }

  const surfaceId = params.useStagePrefix
    ? makeStageSurfaceId(params.surfaceId || 'arch_diagram')
    : params.surfaceId
      ? params.surfaceId.startsWith('stage_')
        ? makeStageSurfaceId(params.surfaceId)
        : makeUax31Id('arch', params.surfaceId.replace(/^arch_/, ''))
      : 'arch_ex1_hook_flow';

  const title = params.title.trim();
  const state: Record<string, unknown> = {
    title,
    layout,
    nodes,
    edges: normalizedEdges,
    activeTraceNodeIds: params.activeTraceNodeIds ?? [],
    activeTraceEdgeIds: params.activeTraceEdgeIds ?? [],
    highlightStepIndex: null,
    tutorAnnotation: params.tutorAnnotation ?? '',
    explanationNote: params.explanationNote ?? '',
    citations: params.citations ?? [],
  };

  const createSurfaceMessage: Record<string, unknown> = {
    version: '1.0',
    createSurface: {
      surfaceId,
      catalogId: CCAF_CATALOG_ID,
      components: [
        {
          id: 'root',
          component: 'ArchitectureDiagram',
          title,
          ...(params.subtitle ? { subtitle: params.subtitle.trim() } : {}),
          layout,
          statePath: '/architectureDiagram',
        },
      ],
      dataModel: {
        architectureDiagram: state,
      },
    },
  };

  assertZeroSecretsSerialized(createSurfaceMessage, 'compileArchitectureDiagramSurface');
  validateA2uiMessages([createSurfaceMessage]);
  return { surfaceId, title, state, createSurfaceMessage };
}

// ============================================================================
// 5. ScenarioWalkthrough Compiler (authoritative branching stage model)
// ============================================================================

export interface ScenarioWalkthroughServerSecrets {
  stages: NormalizedScenarioStage[];
}

export function compileScenarioWalkthroughSurface(params: {
  surfaceId?: string;
  sessionId?: string;
  scenarioId?: string;
  title: string;
  subtitle?: string;
  stages: ScenarioWalkthroughStage[];
  tutorAnnotation?: string;
  explanationNote?: string;
  hint?: string | null;
  citations?: number[];
}): {
  surfaceId: string;
  title: string;
  state: Record<string, unknown>;
  createSurfaceMessage: Record<string, unknown>;
  serverSecrets: ScenarioWalkthroughServerSecrets;
} {
  const normalizedStages = normalizeScenarioStages(params.stages);
  const shuffledStages: NormalizedScenarioStage[] = normalizedStages.map((stage) => ({
    ...stage,
    choices: cryptoShuffle(stage.choices),
  }));

  const scenarioId = params.scenarioId?.trim() || 'scenario_1';
  const surfaceId = makeStageSurfaceId(params.surfaceId || `scenario_${scenarioId}`);
  const title = params.title.trim();

  const firstStage = shuffledStages[0];
  const state: Record<string, unknown> = {
    scenarioId,
    title,
    ...(params.sessionId ? { sessionId: params.sessionId } : {}),
    stageCount: shuffledStages.length,
    activeStageNumber: 1,
    remainingStageRange: computeRemainingStageRange(shuffledStages, firstStage.stageId),
    currentStage: projectPublicScenarioStage(firstStage),
    currentStageId: firstStage.stageId,
    selectedChoiceId: null,
    history: [],
    committedHistory: [],
    completed: false,
    notes: '',
    tutorAnnotation: params.tutorAnnotation ?? '',
    explanationNote: params.explanationNote ?? '',
    hint: params.hint ?? null,
    citations: params.citations ?? [],
  };

  const createSurfaceMessage: Record<string, unknown> = {
    version: '1.0',
    createSurface: {
      surfaceId,
      catalogId: CCAF_CATALOG_ID,
      components: [
        {
          id: 'root',
          component: 'ScenarioWalkthrough',
          title,
          ...(params.subtitle ? { subtitle: params.subtitle.trim() } : {}),
          scenarioId,
          statePath: '/scenarioWalkthrough',
        },
      ],
      dataModel: {
        scenarioWalkthrough: state,
      },
    },
  };

  assertZeroSecretsSerialized(createSurfaceMessage, 'compileScenarioWalkthroughSurface');
  validateA2uiMessages([createSurfaceMessage]);
  return {
    surfaceId,
    title,
    state,
    createSurfaceMessage,
    serverSecrets: { stages: shuffledStages },
  };
}

// ============================================================================
// 5b. Request Lab & What-if Lab Compiler (authored only, never a Tutor tool)
// ============================================================================

const LAB_COMPONENTS: Record<LabWidgetKind, { component: string; stateKey: string }> = {
  request_lab: { component: 'RequestLab', stateKey: 'requestLab' },
  what_if_lab: { component: 'WhatIfLab', stateKey: 'whatIfLab' },
};

/** The author's table stays in `serverSecrets`. The state holds only what is on screen. */
export function compileLabSurface(params: {
  kind: LabWidgetKind;
  assetId: string;
  title: string;
  lab: RequestLab | WhatIfLab;
  citations?: number[];
}): {
  surfaceId: string;
  title: string;
  state: Record<string, unknown>;
  createSurfaceMessage: Record<string, unknown>;
  serverSecrets: { lab: RequestLab | WhatIfLab };
} {
  const surfaceId = makeStageSurfaceId(params.assetId);
  const title = params.title.trim();
  const { component, stateKey } = LAB_COMPONENTS[params.kind];
  const state: Record<string, unknown> = {
    title,
    ...openLab(params.kind, params.lab),
    tutorAnnotation: '',
    explanationNote: '',
    hint: null,
    citations: params.citations ?? [],
  };
  const createSurfaceMessage: Record<string, unknown> = {
    version: '1.0',
    createSurface: {
      surfaceId,
      catalogId: CCAF_CATALOG_ID,
      components: [{ id: 'root', component, title, statePath: `/${stateKey}` }],
      dataModel: { [stateKey]: state },
    },
  };

  assertZeroSecretsSerialized(createSurfaceMessage, 'compileLabSurface');
  validateA2uiMessages([createSurfaceMessage]);
  return { surfaceId, title, state, createSurfaceMessage, serverSecrets: { lab: params.lab } };
}

// ============================================================================
// 6. DebriefSummary Compiler (100% Server-Built from Frozen Neon Outcomes)
// ============================================================================

/**
 * Compiles the anchor Stage `DebriefSummary` surface deterministically on the server
 * from frozen Neon `attempt_outcomes` + `attempt_outcome_items` data.
 * NEVER LLM-generated and NEVER registered as a Tutor creation tool.
 */
export function compileDebriefSummarySurface(summary: DebriefSummaryDTO): {
  surfaceId: string;
  title: string;
  state: Record<string, unknown>;
  createSurfaceMessage: Record<string, unknown>;
} {
  const surfaceId = DEBRIEF_SUMMARY_SURFACE_ID;
  assertValidUax31Identifier(surfaceId, 'surfaceId');

  const title = 'Summary';
  const state: Record<string, unknown> = {
    attemptId: summary.attemptId,
    formId: summary.formId,
    formKind: summary.formKind,
    formTitle: summary.formTitle,
    topicId: summary.topicId,
    topicTitle: summary.topicTitle,
    pinnedContentReleaseId: summary.pinnedContentReleaseId,
    status: summary.status,
    submittedAt: summary.submittedAt,
    gradedAt: summary.gradedAt,
    overallScore: deepClone(summary.overallScore),
    masteryDelta: deepClone(summary.masteryDelta),
    topicBreakdown: deepClone(summary.topicBreakdown),
    taskStatementBreakdown: deepClone(summary.taskStatementBreakdown),
    itemChips: deepClone(summary.itemChips),
    recommendedLessons: deepClone(summary.recommendedLessons),
    recommendedSteps: deepClone(summary.recommendedSteps ?? []),
    resultsUrl: summary.resultsUrl,
    topicUrl: summary.topicUrl,
    ungradedDrillsNote: summary.ungradedDrillsNote,
    serverBuiltNotice: summary.serverBuiltNotice,
    ...(summary.mockSummary
      ? { mockSummary: sanitizeDataModelKeysForA2ui(deepClone(summary.mockSummary)) }
      : {}),
    tutorAnnotation: '',
    explanationNote: '',
    hint: null,
    citations: [],
  };

  const createSurfaceMessage: Record<string, unknown> = {
    version: '1.0',
    createSurface: {
      surfaceId,
      catalogId: CCAF_CATALOG_ID,
      components: [
        {
          id: 'root',
          component: 'DebriefSummary',
          title: summary.formTitle,
          attemptId: summary.attemptId,
          statePath: '/debriefSummary',
        },
      ],
      dataModel: {
        debriefSummary: state,
      },
    },
  };

  assertZeroSecretsSerialized(createSurfaceMessage, 'compileDebriefSummarySurface');
  validateA2uiMessages([createSurfaceMessage]);

  return { surfaceId, title, state, createSurfaceMessage };
}

// ============================================================================
// patch_widget Allowlist Enforcement (NEVER mutates learner-owned fields!)
// ============================================================================

function getAllowlistForWidgetKind(widgetKind?: WidgetKind): Set<string> {
  if (widgetKind === 'config_inspector') return CONFIG_INSPECTOR_TUTOR_PATCH_ALLOWLIST;
  if (widgetKind === 'scenario_walkthrough') return SCENARIO_WALKTHROUGH_TUTOR_PATCH_ALLOWLIST;
  if (widgetKind === 'debrief_summary') return DEBRIEF_SUMMARY_TUTOR_PATCH_ALLOWLIST;
  if (isLabWidgetKind(widgetKind)) return LAB_TUTOR_PATCH_ALLOWLIST;
  return TUTOR_PATCH_ALLOWLIST;
}

function inferWidgetKindFromComponentName(componentName: string): WidgetKind | undefined {
  switch (componentName) {
    case 'ConfigInspector':
      return 'config_inspector';
    case 'ScenarioWalkthrough':
      return 'scenario_walkthrough';
    case 'ArchitectureDiagram':
      return 'architecture_diagram';
    case 'SimulationLab':
      return 'simulation_lab';
    case 'ConceptCheck':
      return 'concept_check';
    case 'DebriefSummary':
      return 'debrief_summary';
    case 'RequestLab':
      return 'request_lab';
    case 'WhatIfLab':
      return 'what_if_lab';
    default:
      return undefined;
  }
}

export function partitionTutorPatchFields(
  rawPatch: Record<string, unknown>,
  widgetKind?: WidgetKind
): {
  allowed: Record<string, unknown>;
  rejectedLearnerFields: string[];
  rejectedUnknownOrSecretFields: string[];
} {
  const allowlist = getAllowlistForWidgetKind(widgetKind);
  const allowed: Record<string, unknown> = {};
  const rejectedLearnerFields: string[] = [];
  const rejectedUnknownOrSecretFields: string[] = [];

  for (const [key, value] of Object.entries(rawPatch)) {
    if (value === undefined) continue;
    if (LEARNER_OWNED_FIELDS.has(key)) {
      rejectedLearnerFields.push(key);
    } else if (isForbiddenSecretKey(key) || !allowlist.has(key)) {
      rejectedUnknownOrSecretFields.push(key);
    } else {
      const nestedSecret = findForbiddenSecretKeyPath(value);
      if (nestedSecret) {
        rejectedUnknownOrSecretFields.push(`${key}${nestedSecret.slice(1)}`);
      } else {
        allowed[key] = value;
      }
    }
  }

  return { allowed, rejectedLearnerFields, rejectedUnknownOrSecretFields };
}

/**
 * Patches ONLY allowlisted Tutor-owned feedback fields on an existing surface.
 * NEVER touches learner-owned fields (`files`, `draftFiles`, `notes`, `learnerNotes`,
 * `config`, `selectedOptionId`, `selectedOptionIds`, `selectedChoiceId`, `activeTab`,
 * `activeFile`, `activeFileId`, `userInput`, `history`, `committedHistory`, `currentStageId`).
 */
export function applyAllowlistedPatch(
  existingCreateSurfaceMessage: Record<string, unknown>,
  patch: Record<string, unknown>,
  options?: { ignoreForbidden?: boolean; widgetKind?: WidgetKind }
): {
  updateMessages: Array<Record<string, unknown>>;
  nextCreateSurfaceMessage: Record<string, unknown>;
  nextState: Record<string, unknown>;
  patchedFields: string[];
  ignoredFields: string[];
} {
  const { surfaceId, rootKey, statePath, componentName } = getRootStateKey(
    existingCreateSurfaceMessage
  );
  const effectiveKind = options?.widgetKind ?? inferWidgetKindFromComponentName(componentName);
  const { allowed, rejectedLearnerFields, rejectedUnknownOrSecretFields } =
    partitionTutorPatchFields(patch, effectiveKind);
  const allRejected = [...rejectedLearnerFields, ...rejectedUnknownOrSecretFields];

  if (!options?.ignoreForbidden && allRejected.length > 0) {
    throw new Error(
      `Forbidden patch field(s): ${allRejected.join(', ')}. Tutor patches may only update allowlisted feedback fields: ${[...getAllowlistForWidgetKind(effectiveKind)].join(', ')}`
    );
  }

  const entries = Object.entries(allowed);
  if (entries.length === 0) {
    throw new Error(
      allRejected.length > 0
        ? `Rejected attempt to overwrite forbidden/learner-owned field(s): ${allRejected.join(', ')}`
        : 'Patch must include at least one allowlisted tutor field.'
    );
  }

  const nextCreateSurfaceMessage = deepClone(existingCreateSurfaceMessage);
  const cs = nextCreateSurfaceMessage.createSurface as Record<string, unknown>;
  const dataModel = (cs.dataModel ?? {}) as Record<string, unknown>;
  const stateObj =
    dataModel[rootKey] && typeof dataModel[rootKey] === 'object' && !Array.isArray(dataModel[rootKey])
      ? (dataModel[rootKey] as Record<string, unknown>)
      : {};
  dataModel[rootKey] = stateObj;
  cs.dataModel = dataModel;

  const updateMessages: Array<Record<string, unknown>> = [];
  const patchedFields: string[] = [];

  for (const [key, value] of entries) {
    const safeValue = sanitizeDataModelKeysForA2ui(value);
    stateObj[key] = safeValue;
    patchedFields.push(key);
    updateMessages.push({
      version: '1.0',
      updateDataModel: {
        surfaceId,
        path: `${statePath}/${key}`,
        value: safeValue,
      },
    });
  }

  // Validate replay: existing createSurface + emitted updateDataModel messages
  validateA2uiMessages([deepClone(existingCreateSurfaceMessage), ...updateMessages]);
  // Validate compacted canonical createSurface for Neon storage
  validateA2uiMessages([nextCreateSurfaceMessage]);

  return {
    updateMessages,
    nextCreateSurfaceMessage,
    nextState: deepClone(stateObj),
    patchedFields,
    ignoredFields: allRejected,
  };
}

/**
 * Merges ONLY allowlisted learner draft fields into a surface's canonical createSurface message,
 * rejects any secret field mutations, and validates atomically with RendererState.
 */
export function applyLearnerDraftMerge(
  existingCreateSurfaceMessage: Record<string, unknown>,
  draftPatch: Record<string, unknown>
): Record<string, unknown> {
  const secretPath = findForbiddenSecretKeyPath(draftPatch);
  if (secretPath) {
    throw new DraftValidationError(`Forbidden secret field mutation rejected at ${secretPath}`);
  }

  const { rootKey, componentName } = getRootStateKey(existingCreateSurfaceMessage);
  const entries = Object.entries(draftPatch).filter(([, value]) => value !== undefined);
  if (entries.length === 0) {
    return deepClone(existingCreateSurfaceMessage);
  }

  for (const [key] of entries) {
    if (!LEARNER_DRAFT_ALLOWLIST.has(key) && !FLAT_SIM_CONFIG_KEYS.has(key)) {
      throw new DraftValidationError(
        `Forbidden draft field "${key}". Allowed learner draft fields: ${[...LEARNER_DRAFT_ALLOWLIST, ...FLAT_SIM_CONFIG_KEYS].join(', ')}`
      );
    }
  }

  const nextCreateSurfaceMessage = deepClone(existingCreateSurfaceMessage);
  const cs = nextCreateSurfaceMessage.createSurface as Record<string, unknown>;
  const dataModel = (cs.dataModel ?? {}) as Record<string, unknown>;
  const stateObj =
    dataModel[rootKey] && typeof dataModel[rootKey] === 'object' && !Array.isArray(dataModel[rootKey])
      ? (dataModel[rootKey] as Record<string, unknown>)
      : {};
  dataModel[rootKey] = stateObj;
  cs.dataModel = dataModel;

  // A draft saved before a content update can name options that no longer exist. Those ids are
  // ignored instead of rejected, so the rest of the Learner's draft still saves.
  const knownOptionIds = new Set(
    (componentName === 'ConceptCheck' && Array.isArray(stateObj.options) ? stateObj.options : [])
      .map((o) => (o && typeof o === 'object' ? (o as { id?: unknown }).id : undefined))
      .filter((id): id is string => typeof id === 'string')
  );
  const isUnknownOptionId = (id: string) => knownOptionIds.size > 0 && !knownOptionIds.has(id);

  const hasSelectedOptionIds =
    'selectedOptionIds' in draftPatch && draftPatch.selectedOptionIds !== undefined;

  // A late save must not change a check that is graded, or bring back an option already tried.
  const applicablePatch =
    componentName === 'ConceptCheck' ? dropSettledSelection(draftPatch, stateObj) : draftPatch;

  const flatSimPatch: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    if (!(key in applicablePatch)) continue;
    if (FLAT_SIM_CONFIG_KEYS.has(key)) {
      flatSimPatch[key] = value;
    } else if (key === 'config') {
      const prevConfig = normalizeSimulationConfig(stateObj.config ?? DEFAULT_SIMULATION_CONFIG);
      const nextConfig = normalizeSimulationConfig(value, prevConfig);
      stateObj.config = nextConfig;
      if (typeof nextConfig.learnerNotes === 'string') {
        stateObj.notes = nextConfig.learnerNotes;
      }
    } else if (key === 'learnerNotes' || key === 'notes') {
      if (value !== null && typeof value !== 'string') {
        throw new DraftValidationError(`Draft field "${key}" must be a string`);
      }
      const notes = typeof value === 'string' ? value.slice(0, 2000) : '';
      stateObj.notes = notes;
      if (stateObj.config && typeof stateObj.config === 'object') {
        const prevConfig = normalizeSimulationConfig(stateObj.config);
        stateObj.config = { ...prevConfig, learnerNotes: notes };
      } else if (key === 'learnerNotes') {
        stateObj.learnerNotes = notes;
      }
    } else if (key === 'selectedOptionId') {
      if (value !== null && typeof value !== 'string') {
        throw new DraftValidationError('Draft field "selectedOptionId" must be a string or null');
      }
      if (!hasSelectedOptionIds) {
        const cleanId = typeof value === 'string' && value.trim() ? value.slice(0, 200) : null;
        if (cleanId && isUnknownOptionId(cleanId)) continue;
        stateObj.selectedOptionId = cleanId;
        stateObj.selectedOptionIds = cleanId ? [cleanId] : [];
      }
    } else if (key === 'selectedOptionIds') {
      if (!Array.isArray(value)) {
        throw new DraftValidationError('Draft field "selectedOptionIds" must be an array of strings');
      }
      if (value.length > 32) {
        throw new DraftValidationError('Draft field "selectedOptionIds" exceeds maximum length (32)');
      }
      const requestedIds = [
        ...new Set(
          value
            .filter((v): v is string => typeof v === 'string' && v.length > 0)
            .map((v) => v.slice(0, 200))
        ),
      ];
      const arr = requestedIds.filter((id) => !isUnknownOptionId(id));
      if (requestedIds.length > 0 && arr.length === 0) continue;
      stateObj.selectedOptionIds = arr;
      stateObj.selectedOptionId = arr[0] ?? null;
    } else if (key === 'selectedChoiceId') {
      if (value !== null && typeof value !== 'string') {
        throw new DraftValidationError('Draft field "selectedChoiceId" must be a string or null');
      }
      stateObj.selectedChoiceId = typeof value === 'string' ? value.slice(0, 200) : null;
    } else if (key === 'activeTab' || key === 'activeFile' || key === 'activeFileId') {
      if (value !== null && typeof value !== 'string') {
        throw new DraftValidationError(`Draft field "${key}" must be a string`);
      }
      const tab = typeof value === 'string' ? value.slice(0, 200) : '';
      const hasFinishedExample = Boolean(
        componentName === 'ConfigInspector' &&
          stateObj.finishedExample &&
          typeof stateObj.finishedExample === 'object' &&
          !Array.isArray(stateObj.finishedExample)
      );
      if (
        componentName === 'ConfigInspector' &&
        tab === FINISHED_EXAMPLE_TAB_ID &&
        !hasFinishedExample
      ) {
        throw new DraftValidationError(
          `Unknown ConfigInspector tab "${FINISHED_EXAMPLE_TAB_ID}"`
        );
      }
      stateObj.activeTab = tab;
      stateObj.activeFile = tab;
      stateObj.activeFileId = tab;
      if (hasFinishedExample && tab && tab !== FINISHED_EXAMPLE_TAB_ID) {
        const declaredTabIds = new Set(
          (Array.isArray(stateObj.tabs) ? stateObj.tabs : [])
            .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
            .map((t) => (typeof t.id === 'string' ? t.id : ''))
            .filter(Boolean)
        );
        if (declaredTabIds.size === 0 || declaredTabIds.has(tab)) {
          stateObj.lastLearnerTabId = tab;
        }
      }
    } else if (key === 'draftFiles') {
      if (componentName !== 'ConfigInspector') {
        throw new DraftValidationError(
          'Draft field "draftFiles" is only permitted on ConfigInspector surfaces'
        );
      }
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new DraftValidationError('Draft field "draftFiles" must be a plain object of strings');
      }
      const patchEntries = Object.entries(value as Record<string, unknown>);
      if (patchEntries.length > 10) {
        throw new DraftValidationError('Draft field "draftFiles" exceeds maximum of 10 files');
      }
      const declaredTabIds = new Set(
        (Array.isArray(stateObj.tabs) ? stateObj.tabs : [])
          .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
          .map((t) => (typeof t.id === 'string' ? t.id : ''))
          .filter(Boolean)
      );
      const prevMap =
        stateObj.draftFiles &&
        typeof stateObj.draftFiles === 'object' &&
        !Array.isArray(stateObj.draftFiles)
          ? { ...(stateObj.draftFiles as Record<string, string>) }
          : {};
      for (const [fileId, content] of patchEntries) {
        if (fileId === FINISHED_EXAMPLE_TAB_ID) {
          throw new DraftValidationError(
            `ConfigInspector tab "${FINISHED_EXAMPLE_TAB_ID}" is read-only and cannot be edited`
          );
        }
        if (declaredTabIds.size > 0 && !declaredTabIds.has(fileId)) {
          throw new DraftValidationError(
            `Unknown ConfigInspector tab "${fileId}" in draftFiles`
          );
        }
        if (typeof content !== 'string') {
          throw new DraftValidationError(
            `Draft file "${fileId}" content must be a string`
          );
        }
        if (content.length > 20_000) {
          throw new DraftValidationError(
            `Draft file "${fileId}" exceeds maximum size of 20,000 characters`
          );
        }
        prevMap[fileId] = content;
      }
      if (Object.keys(prevMap).length > 20) {
        throw new DraftValidationError('ConfigInspector draftFiles map exceeds maximum of 20 files');
      }
      stateObj.draftFiles = prevMap;
      if (
        stateObj.finishedExample &&
        typeof stateObj.finishedExample === 'object' &&
        !Array.isArray(stateObj.finishedExample) &&
        (typeof stateObj.lastLearnerTabId !== 'string' ||
          !declaredTabIds.has(stateObj.lastLearnerTabId))
      ) {
        const firstPatchedLearnerTab = patchEntries.find(([id]) => declaredTabIds.has(id))?.[0];
        if (firstPatchedLearnerTab) {
          stateObj.lastLearnerTabId = firstPatchedLearnerTab;
        }
      }

      // After an edit on a checked ConfigInspector, keep the result list/counts but switch
      // heading to "Check again" and clear line marks (persisted across reloads).
      if (stateObj.lastValidation && typeof stateObj.lastValidation === 'object') {
        const lastVal = stateObj.lastValidation as Record<string, unknown>;
        const checkedFiles =
          lastVal.checkedFiles &&
          typeof lastVal.checkedFiles === 'object' &&
          !Array.isArray(lastVal.checkedFiles)
            ? (lastVal.checkedFiles as Record<string, unknown>)
            : null;
        let differsFromChecked = false;
        if (checkedFiles) {
          for (const [fileId, content] of Object.entries(prevMap)) {
            if (typeof checkedFiles[fileId] === 'string' && checkedFiles[fileId] !== content) {
              differsFromChecked = true;
              break;
            }
          }
        } else {
          // Legacy validation snapshot without checkedFiles: any edited file marks stale
          differsFromChecked = patchEntries.length > 0;
        }
        if (differsFromChecked) {
          stateObj.validationStale = true;
          stateObj.highlightLines = {};
        }
      }
    } else if (key === 'labDraft') {
      const kind = inferWidgetKindFromComponentName(componentName);
      if (!isLabWidgetKind(kind)) {
        throw new DraftValidationError('Draft field "labDraft" is only permitted on lab surfaces');
      }
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new DraftValidationError('Draft field "labDraft" must be a plain object');
      }
      stateObj.labDraft = mergeLabDraft(kind, stateObj, value);
    } else if (key === 'userInput' || key === 'selectedEventId') {
      if (value !== null && typeof value !== 'string') {
        throw new DraftValidationError(`Draft field "${key}" must be a string or null`);
      }
      const maxLen = key === 'selectedEventId' ? 200 : 2000;
      stateObj[key] = typeof value === 'string' ? value.slice(0, maxLen) : null;
    }
  }

  if (Object.keys(flatSimPatch).length > 0) {
    const prevConfig = normalizeSimulationConfig(stateObj.config ?? DEFAULT_SIMULATION_CONFIG);
    stateObj.config = normalizeSimulationConfig(flatSimPatch, prevConfig);
  }

  validateA2uiMessages([nextCreateSurfaceMessage]);
  return nextCreateSurfaceMessage;
}

/**
 * Applies a deterministic RPC result onto the canonical surface createSurface message
 * and validates atomically with RendererState.
 */
export function applyRpcResultToSurface(
  existingCreateSurfaceMessage: Record<string, unknown>,
  kind: WidgetKind,
  result:
    | SimulationRunResult
    | SimulationMachineState
    | ConceptCheckGradingResult
    | ConceptCheckFirstAttempt
    | ConfigValidationResult
    | ScenarioCommitResult
    | Record<string, unknown>,
  options?: {
    config?: SimulationConfigDraft;
    machine?: SimulationMachineState;
    machinesByBeat?: Record<string, SimulationMachineState>;
    lastRun?: SimulationRunResult | null;
    activeFileId?: string;
  }
): Record<string, unknown> {
  const { rootKey } = getRootStateKey(existingCreateSurfaceMessage);
  const nextCreateSurfaceMessage = deepClone(existingCreateSurfaceMessage);
  const cs = nextCreateSurfaceMessage.createSurface as Record<string, unknown>;
  const dataModel = (cs.dataModel ?? {}) as Record<string, unknown>;
  const stateObj =
    dataModel[rootKey] && typeof dataModel[rootKey] === 'object' && !Array.isArray(dataModel[rootKey])
      ? (dataModel[rootKey] as Record<string, unknown>)
      : {};
  dataModel[rootKey] = stateObj;
  cs.dataModel = dataModel;

  if (kind === 'simulation_lab') {
    if (options?.config) {
      stateObj.config = normalizeSimulationConfig(options.config);
      stateObj.notes = options.config.learnerNotes;
    }
    if (options?.machine) {
      stateObj.machine = options.machine;
    } else if (result && typeof result === 'object' && 'currentState' in result) {
      stateObj.machine = result;
    }
    if (options?.machinesByBeat) {
      stateObj.machinesByBeat = options.machinesByBeat;
    }
    if (options?.lastRun !== undefined) {
      stateObj.lastRun = options.lastRun;
    } else if (result && typeof result === 'object' && 'steps' in result) {
      stateObj.lastRun = result as SimulationRunResult;
    }
  } else if (kind === 'concept_check') {
    const rawResult = result as Record<string, unknown>;
    const isRetryableFirstAttempt =
      typeof rawResult.attemptsRemaining === 'number' &&
      rawResult.attemptsRemaining > 0 &&
      !('correctOptionId' in rawResult) &&
      !('rationale' in rawResult);
    if (isRetryableFirstAttempt) {
      const firstAttempt = result as ConceptCheckFirstAttempt;
      stateObj.firstAttempt = firstAttempt;
      stateObj.grading = null;
      if (firstAttempt.checkKind === 'multi_select') {
        stateObj.selectedOptionId = firstAttempt.selectedOptionId;
        stateObj.selectedOptionIds = [...firstAttempt.selectedOptionIds];
      } else {
        stateObj.selectedOptionId = null;
        stateObj.selectedOptionIds = [];
      }
    } else {
      const grading = result as ConceptCheckGradingResult;
      stateObj.selectedOptionId = grading.selectedOptionId;
      stateObj.selectedOptionIds = grading.selectedOptionIds ?? [grading.selectedOptionId];
      stateObj.grading = grading;
    }
  } else if (kind === 'config_inspector') {
    const r = result as Record<string, unknown>;
    const resolvedActiveFileId =
      typeof options?.activeFileId === 'string' &&
      options.activeFileId &&
      options.activeFileId !== FINISHED_EXAMPLE_TAB_ID
        ? options.activeFileId
        : typeof r.activeFileId === 'string' &&
            r.activeFileId &&
            r.activeFileId !== FINISHED_EXAMPLE_TAB_ID
          ? r.activeFileId
          : null;
    if (
      resolvedActiveFileId &&
      (stateObj.activeTab === FINISHED_EXAMPLE_TAB_ID ||
        typeof stateObj.activeTab !== 'string' ||
        !stateObj.activeTab)
    ) {
      stateObj.activeTab = resolvedActiveFileId;
      stateObj.activeFile = resolvedActiveFileId;
      stateObj.activeFileId = resolvedActiveFileId;
      if (
        stateObj.finishedExample &&
        typeof stateObj.finishedExample === 'object' &&
        !Array.isArray(stateObj.finishedExample)
      ) {
        stateObj.lastLearnerTabId = resolvedActiveFileId;
      }
    }
    if (r.reset === true) {
      if (r.draftFiles && typeof r.draftFiles === 'object' && !Array.isArray(r.draftFiles)) {
        stateObj.draftFiles = deepClone(r.draftFiles);
      }
      stateObj.diagnostics = [];
      stateObj.otherStepDiagnostics = [];
      stateObj.highlightLines = {};
      stateObj.referenceDiff = null;
      stateObj.lastValidation = null;
      stateObj.validationStale = false;
    } else {
      if (Array.isArray(r.diagnostics)) {
        stateObj.diagnostics = sanitizeDataModelKeysForA2ui(r.diagnostics);
      }
      stateObj.otherStepDiagnostics = Array.isArray(r.otherStepDiagnostics)
        ? sanitizeDataModelKeysForA2ui(r.otherStepDiagnostics)
        : [];
      if (r.highlightLines && typeof r.highlightLines === 'object') {
        stateObj.highlightLines = r.highlightLines;
      }
      if (Array.isArray(r.referenceDiff)) {
        stateObj.referenceDiff = sanitizeDataModelKeysForA2ui(r.referenceDiff);
      }
      stateObj.lastValidation = sanitizeDataModelKeysForA2ui(r);
      stateObj.validationStale = false;
    }
  } else if (kind === 'scenario_walkthrough') {
    const r = result as Record<string, unknown>;
    if (typeof r.currentStageId === 'string') {
      stateObj.currentStageId = r.currentStageId;
    } else if (typeof r.nextStageId === 'string') {
      stateObj.currentStageId = r.nextStageId;
    }
    if ('currentStage' in r) {
      stateObj.currentStage = r.currentStage ?? null;
    }
    if (typeof r.stageCount === 'number' && Number.isFinite(r.stageCount)) {
      stateObj.stageCount = r.stageCount;
    }
    if (typeof r.activeStageNumber === 'number' && Number.isFinite(r.activeStageNumber)) {
      stateObj.activeStageNumber = r.activeStageNumber;
    }
    if ('remainingStageRange' in r && r.remainingStageRange && typeof r.remainingStageRange === 'object') {
      stateObj.remainingStageRange = r.remainingStageRange;
    }
    if (typeof r.completed === 'boolean') {
      stateObj.completed = r.completed;
    }
    if (Array.isArray(r.history)) {
      stateObj.history = r.history;
      stateObj.committedHistory = r.history;
    } else if (Array.isArray(r.committedHistory)) {
      stateObj.committedHistory = r.committedHistory;
      stateObj.history = r.committedHistory;
    }
    stateObj.selectedChoiceId = null;
  } else if (isLabWidgetKind(kind)) {
    const next = result as unknown as LabSurfaceFields;
    stateObj.lab = next.lab;
    stateObj.labDraft = next.labDraft;
    stateObj.completed = next.completed;
  } else {
    throw new Error(`RPC result application unsupported for widget kind "${kind}"`);
  }

  validateA2uiMessages([nextCreateSurfaceMessage]);
  return nextCreateSurfaceMessage;
}

/**
 * Returns true if any declared learner file in a ConfigInspector state differs from its starter content.
 */
export function hasEditedConfigInspectorFiles(stateObj: Record<string, unknown>): boolean {
  const draftFiles =
    stateObj.draftFiles &&
    typeof stateObj.draftFiles === 'object' &&
    !Array.isArray(stateObj.draftFiles)
      ? (stateObj.draftFiles as Record<string, unknown>)
      : null;
  if (!draftFiles) return false;
  const origFiles =
    stateObj.files && typeof stateObj.files === 'object' && !Array.isArray(stateObj.files)
      ? (stateObj.files as Record<string, unknown>)
      : {};
  const tabs = Array.isArray(stateObj.tabs) ? stateObj.tabs : [];
  for (const rawTab of tabs) {
    if (!rawTab || typeof rawTab !== 'object' || Array.isArray(rawTab)) continue;
    const tab = rawTab as Record<string, unknown>;
    const id = typeof tab.id === 'string' ? tab.id : '';
    if (!id) continue;
    const draft = draftFiles[id];
    if (typeof draft !== 'string') continue;
    const baseline =
      typeof origFiles[id] === 'string'
        ? (origFiles[id] as string)
        : typeof tab.content === 'string'
          ? tab.content
          : '';
    if (draft !== baseline) return true;
  }
  return false;
}

/**
 * Clears check results, line marks, and Reference diff on a ConfigInspector surface
 * (used when switching Steps so old results never follow the Learner to another Step)
 * while leaving all learner file edits (`draftFiles`) and `notes` completely intact.
 * When `switchAwayFromFinishedExample` is true and the surface is currently on the
 * Finished example tab, switches to the Learner's last open file (or their first file).
 */
export function clearConfigInspectorValidationState(
  existingCreateSurfaceMessage: Record<string, unknown>,
  options?: { switchAwayFromFinishedExample?: boolean }
): { changed: boolean; nextCreateSurfaceMessage: Record<string, unknown>; nextState: Record<string, unknown> } {
  const { rootKey } = getRootStateKey(existingCreateSurfaceMessage);
  const nextCreateSurfaceMessage = deepClone(existingCreateSurfaceMessage);
  const cs = nextCreateSurfaceMessage.createSurface as Record<string, unknown>;
  const dataModel = (cs.dataModel ?? {}) as Record<string, unknown>;
  const stateObj =
    dataModel[rootKey] && typeof dataModel[rootKey] === 'object' && !Array.isArray(dataModel[rootKey])
      ? (dataModel[rootKey] as Record<string, unknown>)
      : {};
  dataModel[rootKey] = stateObj;
  cs.dataModel = dataModel;

  const hasDiagnostics = Array.isArray(stateObj.diagnostics) && stateObj.diagnostics.length > 0;
  const hasOtherDiags =
    Array.isArray(stateObj.otherStepDiagnostics) && stateObj.otherStepDiagnostics.length > 0;
  const hasHighlights =
    stateObj.highlightLines &&
    typeof stateObj.highlightLines === 'object' &&
    Object.keys(stateObj.highlightLines as Record<string, unknown>).length > 0;
  const hasDiff = stateObj.referenceDiff !== null && stateObj.referenceDiff !== undefined;
  const hasLastValidation =
    stateObj.lastValidation !== null && stateObj.lastValidation !== undefined;
  const hasStale = stateObj.validationStale === true;

  const hasFinishedExample = Boolean(
    stateObj.finishedExample &&
      typeof stateObj.finishedExample === 'object' &&
      !Array.isArray(stateObj.finishedExample)
  );
  const currentActive =
    typeof stateObj.activeFileId === 'string' && stateObj.activeFileId
      ? stateObj.activeFileId
      : typeof stateObj.activeTab === 'string'
        ? stateObj.activeTab
        : '';
  const tabs = (Array.isArray(stateObj.tabs) ? stateObj.tabs : []).filter(
    (t): t is Record<string, unknown> =>
      Boolean(
        t &&
          typeof t === 'object' &&
          !Array.isArray(t) &&
          typeof (t as Record<string, unknown>).id === 'string'
      )
  );
  const tabIds = new Set(tabs.map((t) => String(t.id)));
  const firstLearnerTabId = tabs[0] ? String(tabs[0].id) : '';
  const lastLearnerTabId =
    typeof stateObj.lastLearnerTabId === 'string' && tabIds.has(stateObj.lastLearnerTabId)
      ? stateObj.lastLearnerTabId
      : '';
  const nextLearnerTabId = lastLearnerTabId || firstLearnerTabId;
  const shouldSwitchTab =
    Boolean(options?.switchAwayFromFinishedExample) &&
    hasFinishedExample &&
    currentActive === FINISHED_EXAMPLE_TAB_ID &&
    Boolean(nextLearnerTabId);

  if (
    !hasDiagnostics &&
    !hasOtherDiags &&
    !hasHighlights &&
    !hasDiff &&
    !hasLastValidation &&
    !hasStale &&
    !shouldSwitchTab
  ) {
    return { changed: false, nextCreateSurfaceMessage, nextState: stateObj };
  }

  stateObj.diagnostics = [];
  stateObj.otherStepDiagnostics = [];
  stateObj.highlightLines = {};
  stateObj.referenceDiff = null;
  stateObj.lastValidation = null;
  stateObj.validationStale = false;
  if (shouldSwitchTab) {
    stateObj.activeTab = nextLearnerTabId;
    stateObj.activeFile = nextLearnerTabId;
    stateObj.activeFileId = nextLearnerTabId;
    stateObj.lastLearnerTabId = nextLearnerTabId;
  }

  validateA2uiMessages([nextCreateSurfaceMessage]);
  return { changed: true, nextCreateSurfaceMessage, nextState: stateObj };
}
