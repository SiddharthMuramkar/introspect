import { RendererState } from '@a2ui/agent';
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1';
import {
  CCAF_CATALOG_ID,
  createCcafServerCatalog,
  makeUax31Id,
} from './ccaf-catalog-shared';
import type {
  ConceptCheckGradingResult,
  ConceptCheckOption,
  SimulationConfigDraft,
  SimulationRunResult,
  WidgetKind,
} from '@/lib/contracts';
import {
  DEFAULT_SIMULATION_CONFIG,
  LESSON_SCENARIO_SUMMARY,
  SCENARIO_CUSTOMER_NAME,
  SCENARIO_ORDER_ID,
  SCENARIO_POLICY_LIMIT_USD,
  SCENARIO_REFUND_AMOUNT_USD,
  normalizeSimulationConfig,
} from '@/lib/lesson/lesson-1-3-blueprint';

export interface ConceptCheckServerSecrets {
  correctOptionId: string;
  rationale: string;
  citationIndices: number[];
}

export interface ConfigInspectorTab {
  id: string;
  label: string;
  language: 'json' | 'markdown' | 'yaml' | 'typescript' | 'python';
  content: string;
  summary?: string;
}

export interface ArchitectureDiagramNode {
  id: string;
  label: string;
  role: 'user' | 'agent' | 'hook' | 'tool' | 'human' | 'policy';
  detail?: string;
}

export interface ArchitectureDiagramEdge {
  from: string;
  to: string;
  label: string;
  kind: 'allow' | 'deny' | 'normalize' | 'escalate' | 'data';
}

export interface AllowlistedTutorPatch {
  tutorAnnotation?: string;
  diagnostics?: string[];
  highlightStepIndex?: number | null;
  citations?: number[];
  hint?: string;
}

const TUTOR_PATCH_ALLOWLIST = new Set([
  'tutorAnnotation',
  'diagnostics',
  'highlightStepIndex',
  'citations',
  'hint',
]);

const LEARNER_DRAFT_ALLOWLIST = new Set([
  'config',
  'selectedOptionId',
  'activeTab',
  'learnerNotes',
]);

const FLAT_SIM_CONFIG_KEYS = new Set([
  'requireIdentityGate',
  'refundThresholdUsd',
  'preToolUseAction',
  'postToolUseNormalize',
  'handoffFields',
]);

const FORBIDDEN_SECRET_KEYS = [
  'answerKey',
  'answer_key',
  'correctOptionId',
  'serverSecrets',
  'server_secrets',
];

function createValidatorState(): RendererState {
  return new RendererState([basicCatalog, createCcafServerCatalog()]);
}

/**
 * Atomically validates one or more A2UI v1.0 messages against the combined
 * basic + CCAF custom catalogs using @a2ui/agent RendererState.commit().
 */
export function validateA2uiMessages(messages: Array<Record<string, unknown>>): string[] {
  const state = createValidatorState();
  return state.commit(messages);
}

function deepClone<T>(value: T): T {
  return structuredClone(value);
}

function getRootStateKey(createSurfaceMessage: Record<string, unknown>): {
  surfaceId: string;
  rootKey: string;
  statePath: string;
  componentName: string;
} {
  const cs = createSurfaceMessage.createSurface as Record<string, unknown> | undefined;
  if (!cs || typeof cs.surfaceId !== 'string') {
    throw new Error('Invalid canonical createSurface message: missing createSurface.surfaceId');
  }
  const components = Array.isArray(cs.components) ? (cs.components as Array<Record<string, unknown>>) : [];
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

export function compileSimulationLabSurface(params: {
  surfaceId?: string;
  title?: string;
  scenarioSummary?: string;
  config?: SimulationConfigDraft;
  lastRun?: SimulationRunResult | null;
  tutorAnnotation?: string;
  diagnostics?: string[];
  highlightStepIndex?: number | null;
  citations?: number[];
}): {
  surfaceId: string;
  title: string;
  createSurfaceMessage: Record<string, unknown>;
} {
  const surfaceId = params.surfaceId
    ? makeUax31Id('sim', params.surfaceId.replace(/^sim_/, ''))
    : 'sim_ex1_hook_lifecycle';
  const title = params.title?.trim() || 'Ex 1 Lab: Multi-Tool Support Agent Hooks & Escalation';
  const scenarioSummary = params.scenarioSummary?.trim() || LESSON_SCENARIO_SUMMARY;
  const config = normalizeSimulationConfig(params.config ?? DEFAULT_SIMULATION_CONFIG);

  const createSurfaceMessage: Record<string, unknown> = {
    version: '1.0',
    createSurface: {
      surfaceId,
      catalogId: CCAF_CATALOG_ID,
      components: [
        {
          id: 'root',
          component: 'SimulationLab',
          archetype: 'hook_lifecycle',
          title,
          scenarioSummary,
          customerName: SCENARIO_CUSTOMER_NAME,
          orderId: SCENARIO_ORDER_ID,
          refundAmountUsd: SCENARIO_REFUND_AMOUNT_USD,
          policyLimitUsd: SCENARIO_POLICY_LIMIT_USD,
          statePath: '/simulation',
        },
      ],
      dataModel: {
        simulation: {
          config,
          lastRun: params.lastRun ?? null,
          tutorAnnotation: params.tutorAnnotation ?? '',
          diagnostics: params.diagnostics ?? [],
          highlightStepIndex: params.highlightStepIndex ?? null,
          citations: params.citations ?? [],
        },
      },
    },
  };

  validateA2uiMessages([createSurfaceMessage]);
  return { surfaceId, title, createSurfaceMessage };
}

export function compileConceptCheckSurface(params: {
  surfaceId?: string;
  checkId: string;
  prompt: string;
  examDomain: string;
  taskStatement: string;
  options: ConceptCheckOption[];
  answerKey: string;
  rationale: string;
  citationIndices: number[];
}): {
  surfaceId: string;
  title: string;
  createSurfaceMessage: Record<string, unknown>;
  serverSecrets: ConceptCheckServerSecrets;
} {
  const cleanCheckId = params.checkId.trim() || `chk_${Date.now().toString(36)}`;
  const surfaceId = params.surfaceId
    ? makeUax31Id('chk', params.surfaceId.replace(/^chk_/, ''))
    : makeUax31Id('chk', cleanCheckId.replace(/^chk_/, ''));

  const optionIds = new Set(params.options.map((o) => o.id));
  if (!optionIds.has(params.answerKey)) {
    throw new Error(
      `ConceptCheck answerKey "${params.answerKey}" does not match any option id (${[...optionIds].join(', ')})`
    );
  }
  const rationale = params.rationale.trim();
  if (rationale.length < 8) {
    throw new Error('ConceptCheck rationale must be at least 8 characters.');
  }

  // Strip answerKey & rationale strictly into serverSecrets before building createSurface
  const serverSecrets: ConceptCheckServerSecrets = {
    correctOptionId: params.answerKey,
    rationale,
    citationIndices: params.citationIndices,
  };

  const sanitizedOptions = params.options.map((opt) => ({
    id: opt.id,
    label: opt.label,
    ...(opt.detail ? { detail: opt.detail } : {}),
  }));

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
          prompt: params.prompt.trim(),
          examDomain: params.examDomain.trim(),
          taskStatement: params.taskStatement.trim(),
          statePath: '/conceptCheck',
        },
      ],
      dataModel: {
        conceptCheck: {
          checkId: cleanCheckId,
          options: sanitizedOptions,
          selectedOptionId: null,
          grading: null,
          hint: null,
          citations: params.citationIndices,
        },
      },
    },
  };

  // Defense-in-depth leak check: verify neither secret keys nor rationale text appear in wire JSON
  const serialized = JSON.stringify(createSurfaceMessage);
  for (const key of FORBIDDEN_SECRET_KEYS) {
    if (serialized.includes(`"${key}"`)) {
      throw new Error(`Security violation: forbidden secret key "${key}" leaked into ConceptCheck payload`);
    }
  }
  if (rationale.length >= 16 && serialized.includes(rationale)) {
    throw new Error('Security violation: rationale text leaked into ConceptCheck payload');
  }

  validateA2uiMessages([createSurfaceMessage]);
  return {
    surfaceId,
    title: `Concept Check (${params.taskStatement})`,
    createSurfaceMessage,
    serverSecrets,
  };
}

export function compileConfigInspectorSurface(params: {
  surfaceId?: string;
  title: string;
  subtitle?: string;
  configFormat?: 'json' | 'markdown' | 'yaml';
  tabs: ConfigInspectorTab[];
  activeTab?: string;
  tutorAnnotation?: string;
  citations?: number[];
}): {
  surfaceId: string;
  title: string;
  createSurfaceMessage: Record<string, unknown>;
} {
  if (!params.tabs || params.tabs.length === 0) {
    throw new Error('ConfigInspector requires at least one tab');
  }
  const surfaceId = params.surfaceId
    ? makeUax31Id('cfg', params.surfaceId.replace(/^cfg_/, ''))
    : 'cfg_ex1_hooks_reference';
  const title = params.title.trim();
  const configFormat = params.configFormat ?? 'json';
  const activeTab = params.activeTab ?? params.tabs[0].id;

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
        configInspector: {
          title,
          activeTab,
          tabs: params.tabs,
          tutorAnnotation: params.tutorAnnotation ?? '',
          citations: params.citations ?? [],
        },
      },
    },
  };

  validateA2uiMessages([createSurfaceMessage]);
  return { surfaceId, title, createSurfaceMessage };
}

export function compileArchitectureDiagramSurface(params: {
  surfaceId?: string;
  title: string;
  subtitle?: string;
  nodes: ArchitectureDiagramNode[];
  edges: ArchitectureDiagramEdge[];
  tutorAnnotation?: string;
  citations?: number[];
}): {
  surfaceId: string;
  title: string;
  createSurfaceMessage: Record<string, unknown>;
} {
  if (!params.nodes || params.nodes.length < 2) {
    throw new Error('ArchitectureDiagram requires at least 2 nodes');
  }
  const nodeIds = new Set(params.nodes.map((n) => n.id));
  for (const edge of params.edges) {
    if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) {
      throw new Error(
        `ArchitectureDiagram edge references unknown node (${edge.from} -> ${edge.to})`
      );
    }
  }

  const surfaceId = params.surfaceId
    ? makeUax31Id('arch', params.surfaceId.replace(/^arch_/, ''))
    : 'arch_ex1_hook_flow';
  const title = params.title.trim();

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
          statePath: '/architectureDiagram',
        },
      ],
      dataModel: {
        architectureDiagram: {
          title,
          nodes: params.nodes,
          edges: params.edges,
          highlightStepIndex: null,
          tutorAnnotation: params.tutorAnnotation ?? '',
          citations: params.citations ?? [],
        },
      },
    },
  };

  validateA2uiMessages([createSurfaceMessage]);
  return { surfaceId, title, createSurfaceMessage };
}

/**
 * Patches ONLY allowlisted tutor-owned fields (tutorAnnotation, diagnostics,
 * highlightStepIndex, citations, hint) on an existing surface.
 * NEVER touches learner draft paths (config, learnerNotes, selectedOptionId, activeTab).
 */
export function applyAllowlistedPatch(
  existingCreateSurfaceMessage: Record<string, unknown>,
  patch: Record<string, unknown>
): {
  updateMessages: Array<Record<string, unknown>>;
  nextCreateSurfaceMessage: Record<string, unknown>;
  patchedFields: string[];
} {
  const { surfaceId, rootKey, statePath } = getRootStateKey(existingCreateSurfaceMessage);

  const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
  if (entries.length === 0) {
    throw new Error('Patch must include at least one allowlisted tutor field.');
  }

  for (const [key] of entries) {
    if (!TUTOR_PATCH_ALLOWLIST.has(key)) {
      throw new Error(
        `Forbidden patch field "${key}". Tutor patches may only update: ${[...TUTOR_PATCH_ALLOWLIST].join(', ')}`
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

  const updateMessages: Array<Record<string, unknown>> = [];
  const patchedFields: string[] = [];

  for (const [key, value] of entries) {
    stateObj[key] = value;
    patchedFields.push(key);
    updateMessages.push({
      version: '1.0',
      updateDataModel: {
        surfaceId,
        path: `${statePath}/${key}`,
        value,
      },
    });
  }

  // Validate replay: existing createSurface + emitted updateDataModel messages
  validateA2uiMessages([deepClone(existingCreateSurfaceMessage), ...updateMessages]);
  // Validate compacted canonical createSurface for Neon storage
  validateA2uiMessages([nextCreateSurfaceMessage]);

  return { updateMessages, nextCreateSurfaceMessage, patchedFields };
}

/**
 * Merges ONLY allowlisted learner draft fields (config, selectedOptionId, activeTab, learnerNotes)
 * into a surface's canonical createSurface message and validates atomically with RendererState.
 */
export function applyLearnerDraftMerge(
  existingCreateSurfaceMessage: Record<string, unknown>,
  draftPatch: Record<string, unknown>
): Record<string, unknown> {
  const { rootKey } = getRootStateKey(existingCreateSurfaceMessage);
  const entries = Object.entries(draftPatch).filter(([, value]) => value !== undefined);
  if (entries.length === 0) {
    throw new Error('draftPatch must contain at least one learner draft field.');
  }

  for (const [key] of entries) {
    if (!LEARNER_DRAFT_ALLOWLIST.has(key) && !FLAT_SIM_CONFIG_KEYS.has(key)) {
      throw new Error(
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

  const flatSimPatch: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    if (FLAT_SIM_CONFIG_KEYS.has(key)) {
      flatSimPatch[key] = value;
    } else if (key === 'config') {
      const prevConfig = normalizeSimulationConfig(stateObj.config ?? DEFAULT_SIMULATION_CONFIG);
      stateObj.config = normalizeSimulationConfig(value, prevConfig);
    } else if (key === 'learnerNotes') {
      const notes = typeof value === 'string' ? value.slice(0, 1000) : '';
      if (stateObj.config && typeof stateObj.config === 'object') {
        const prevConfig = normalizeSimulationConfig(stateObj.config);
        stateObj.config = { ...prevConfig, learnerNotes: notes };
      } else {
        stateObj.learnerNotes = notes;
      }
    } else if (key === 'selectedOptionId') {
      stateObj.selectedOptionId = typeof value === 'string' ? value : null;
    } else if (key === 'activeTab') {
      stateObj.activeTab = typeof value === 'string' ? value : '';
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
 * Applies a deterministic RPC result (SimulationRunResult or ConceptCheckGradingResult)
 * onto the canonical surface createSurface message and validates with RendererState.
 */
export function applyRpcResultToSurface(
  existingCreateSurfaceMessage: Record<string, unknown>,
  kind: WidgetKind,
  result: SimulationRunResult | ConceptCheckGradingResult,
  options?: { config?: SimulationConfigDraft }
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
    }
    stateObj.lastRun = result as SimulationRunResult;
  } else if (kind === 'concept_check') {
    const grading = result as ConceptCheckGradingResult;
    stateObj.selectedOptionId = grading.selectedOptionId;
    stateObj.grading = grading;
  } else {
    throw new Error(`RPC result application unsupported for widget kind "${kind}"`);
  }

  validateA2uiMessages([nextCreateSurfaceMessage]);
  return nextCreateSurfaceMessage;
}
