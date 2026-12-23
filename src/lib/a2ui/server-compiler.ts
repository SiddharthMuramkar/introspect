import { RendererState } from '@a2ui/agent';
import { basicCatalog } from '@a2ui/web_core/catalogs/basic/v1';
import {
  CCAF_CATALOG_ID,
  assertValidUax31Identifier,
  createCcafServerCatalog,
  makeInlineSurfaceId,
  makeStageSurfaceId,
  makeUax31Id,
} from './ccaf-catalog-shared';
import {
  assertZeroSecretsSerialized,
  findForbiddenSecretKeyPath,
  isForbiddenSecretKey,
} from './redaction';
import {
  SIMULATION_ARCHETYPE_TABLES,
  SIMULATION_TABLE_VERSION,
  createInitialSimulationMachineState,
} from './simulations';
import type {
  ArchitectureLayout,
  ConceptCheckGradingResult,
  ConceptCheckKind,
  ConceptCheckOption,
  SimulationArchetype,
  SimulationConfigDraft,
  SimulationMachineState,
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
  checkKind: ConceptCheckKind;
  correctOptionId: string;
  correctOptionIds: string[];
  rationale: string;
  perOptionRationales: Record<string, string>;
  flawTypes?: Record<string, string>;
  citationIndices: number[];
}

export interface ConfigInspectorTab {
  id: string;
  label: string;
  fileKind?:
    | 'mcp_json'
    | 'claude_md'
    | 'rules_md'
    | 'hooks_json'
    | 'settings_json'
    | 'review_md'
    | 'tool_schema_json';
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
  id?: string;
  from: string;
  to: string;
  label: string;
  kind: 'allow' | 'deny' | 'normalize' | 'escalate' | 'data';
}

export interface SequenceParticipant {
  id: string;
  label: string;
  role: 'user' | 'agent' | 'hook' | 'tool' | 'human' | 'policy';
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

export interface ScenarioWalkthroughChoice {
  choiceId: string;
  label: string;
  consequenceMarkdown: string;
  nextStageId?: string | null;
}

export interface ScenarioWalkthroughStage {
  stageId: string;
  promptMarkdown: string;
  choices: ScenarioWalkthroughChoice[];
}

export interface AllowlistedTutorPatch {
  tutorAnnotation?: string;
  diagnostics?: Array<string | Record<string, unknown>>;
  highlightLines?: Record<string, number[]> | number[];
  referenceDiff?: string | Record<string, string>;
  citations?: number[];
  hint?: string;
  activeTraceNodeIds?: string[];
  activeTraceEdgeIds?: string[];
  explanationNote?: string;
  highlightStepIndex?: number | null;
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
]);

/**
 * Explicitly forbidden learner-owned fields that `patch_widget` must NEVER overwrite.
 */
export const LEARNER_OWNED_FIELDS = new Set([
  'files',
  'draftFiles',
  'notes',
  'learnerNotes',
  'config',
  'draft',
  'selectedOptionId',
  'selectedOptionIds',
  'selectedChoiceId',
  'activeTab',
  'activeFile',
  'userInput',
]);

const LEARNER_DRAFT_ALLOWLIST = new Set([
  'config',
  'files',
  'draftFiles',
  'notes',
  'learnerNotes',
  'selectedOptionId',
  'selectedOptionIds',
  'selectedChoiceId',
  'activeTab',
  'activeFile',
  'userInput',
  'selectedEventId',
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

  const title = params.title?.trim() || spec.defaultTitle;
  const scenarioSummary =
    params.scenarioSummary?.trim() ||
    (archetype === 'hook_lifecycle' ? LESSON_SCENARIO_SUMMARY : spec.defaultSummary);
  const machine = params.machine ?? createInitialSimulationMachineState(archetype);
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
    ...(config ? { config } : {}),
    lastRun: params.lastRun ?? null,
    notes: params.notes ?? config?.learnerNotes ?? '',
    tutorAnnotation: params.tutorAnnotation ?? '',
    explanationNote: params.explanationNote ?? '',
    diagnostics: params.diagnostics ?? [],
    highlightStepIndex: params.highlightStepIndex ?? null,
    citations: params.citations ?? [],
  };

  const rootComponent: Record<string, unknown> = {
    id: 'root',
    component: 'SimulationLab',
    archetype,
    title,
    scenarioSummary,
    tableVersion: SIMULATION_TABLE_VERSION,
    statePath: '/simulation',
    ...(archetype === 'hook_lifecycle'
      ? {
          customerName: SCENARIO_CUSTOMER_NAME,
          orderId: SCENARIO_ORDER_ID,
          refundAmountUsd: SCENARIO_REFUND_AMOUNT_USD,
          policyLimitUsd: SCENARIO_POLICY_LIMIT_USD,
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
  prompt: string;
  codeSnippet?: string;
  codeLanguage?: string;
  examDomain: string;
  taskStatement: string;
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
  if (checkKind === 'single_choice' && normalizedCorrectIds.length !== 1) {
    throw new Error('single_choice ConceptCheck requires exactly one correct option id.');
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

  // Extract ALL secrets strictly into serverSecrets before constructing public surface!
  const serverSecrets: ConceptCheckServerSecrets = {
    checkKind,
    correctOptionId: normalizedCorrectIds[0],
    correctOptionIds: normalizedCorrectIds,
    rationale,
    perOptionRationales: params.perOptionRationales ?? {},
    ...(params.flawTypes ? { flawTypes: params.flawTypes } : {}),
    citationIndices: params.citationIndices,
  };

  const sanitizedOptions = params.options.map((opt) => ({
    id: opt.id,
    label: opt.label,
    ...(opt.detail ? { detail: opt.detail } : {}),
  }));

  const state: Record<string, unknown> = {
    checkId: cleanCheckId,
    checkKind,
    excludedFromMastery: true,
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
  return {
    surfaceId,
    title: `Concept Check (${params.taskStatement})`,
    state,
    createSurfaceMessage,
    serverSecrets,
  };
}

// ============================================================================
// 3. ConfigInspector Compiler (clean seam for #31's full 7-format editor)
// ============================================================================

export function compileConfigInspectorSurface(params: {
  surfaceId?: string;
  useStagePrefix?: boolean;
  title: string;
  subtitle?: string;
  configFormat?:
    | 'json'
    | 'markdown'
    | 'yaml'
    | 'mcp_json'
    | 'claude_md'
    | 'rules_md'
    | 'hooks_json'
    | 'settings_json'
    | 'review_md'
    | 'tool_schema_json';
  tabs: ConfigInspectorTab[];
  activeTab?: string;
  tutorAnnotation?: string;
  explanationNote?: string;
  diagnostics?: Array<string | Record<string, unknown>>;
  highlightLines?: Record<string, number[]> | number[];
  referenceDiff?: string | Record<string, string>;
  citations?: number[];
}): {
  surfaceId: string;
  title: string;
  state: Record<string, unknown>;
  createSurfaceMessage: Record<string, unknown>;
} {
  if (!params.tabs || params.tabs.length === 0) {
    throw new Error('ConfigInspector requires at least one tab');
  }
  const surfaceId = params.useStagePrefix
    ? makeStageSurfaceId(params.surfaceId || 'cfg_inspector')
    : params.surfaceId
      ? params.surfaceId.startsWith('stage_')
        ? makeStageSurfaceId(params.surfaceId)
        : makeUax31Id('cfg', params.surfaceId.replace(/^cfg_/, ''))
      : 'cfg_ex1_hooks_reference';

  const title = params.title.trim();
  const configFormat = params.configFormat ?? 'json';
  const activeTab = params.activeTab ?? params.tabs[0].id;
  const files: Record<string, string> = {};
  for (const tab of params.tabs) {
    files[tab.id] = tab.content;
  }

  const state: Record<string, unknown> = {
    title,
    activeTab,
    activeFile: activeTab,
    tabs: params.tabs,
    files,
    draftFiles: { ...files },
    notes: '',
    tutorAnnotation: params.tutorAnnotation ?? '',
    explanationNote: params.explanationNote ?? '',
    diagnostics: params.diagnostics ?? [],
    highlightLines: params.highlightLines ?? {},
    referenceDiff: params.referenceDiff ?? null,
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
  return { surfaceId, title, state, createSurfaceMessage };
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
// 5. ScenarioWalkthrough Compiler (clean seam for #31)
// ============================================================================

export function compileScenarioWalkthroughSurface(params: {
  surfaceId?: string;
  scenarioId?: string;
  title: string;
  subtitle?: string;
  stages: ScenarioWalkthroughStage[];
  tutorAnnotation?: string;
  explanationNote?: string;
  citations?: number[];
}): {
  surfaceId: string;
  title: string;
  state: Record<string, unknown>;
  createSurfaceMessage: Record<string, unknown>;
} {
  if (!params.stages || params.stages.length === 0) {
    throw new Error('ScenarioWalkthrough requires at least 1 stage');
  }
  const stageIds = new Set(params.stages.map((s) => s.stageId));
  for (const stage of params.stages) {
    if (!stage.choices || stage.choices.length < 2) {
      throw new Error(`ScenarioWalkthrough stage "${stage.stageId}" requires at least 2 choices`);
    }
    for (const choice of stage.choices) {
      if (choice.nextStageId && !stageIds.has(choice.nextStageId)) {
        throw new Error(
          `ScenarioWalkthrough choice "${choice.choiceId}" references unknown nextStageId "${choice.nextStageId}"`
        );
      }
    }
  }

  const scenarioId = params.scenarioId?.trim() || 'scenario_1';
  const surfaceId = makeStageSurfaceId(params.surfaceId || `scenario_${scenarioId}`);
  const title = params.title.trim();

  const state: Record<string, unknown> = {
    scenarioId,
    title,
    stages: params.stages,
    currentStageId: params.stages[0].stageId,
    selectedChoiceId: null,
    committedHistory: [],
    completed: false,
    notes: '',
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
  return { surfaceId, title, state, createSurfaceMessage };
}

// ============================================================================
// patch_widget Allowlist Enforcement (NEVER mutates learner-owned fields!)
// ============================================================================

export function partitionTutorPatchFields(rawPatch: Record<string, unknown>): {
  allowed: Record<string, unknown>;
  rejectedLearnerFields: string[];
  rejectedUnknownOrSecretFields: string[];
} {
  const allowed: Record<string, unknown> = {};
  const rejectedLearnerFields: string[] = [];
  const rejectedUnknownOrSecretFields: string[] = [];

  for (const [key, value] of Object.entries(rawPatch)) {
    if (value === undefined) continue;
    if (LEARNER_OWNED_FIELDS.has(key)) {
      rejectedLearnerFields.push(key);
    } else if (isForbiddenSecretKey(key) || !TUTOR_PATCH_ALLOWLIST.has(key)) {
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
 * `activeFile`, `userInput`).
 */
export function applyAllowlistedPatch(
  existingCreateSurfaceMessage: Record<string, unknown>,
  patch: Record<string, unknown>,
  options?: { ignoreForbidden?: boolean }
): {
  updateMessages: Array<Record<string, unknown>>;
  nextCreateSurfaceMessage: Record<string, unknown>;
  nextState: Record<string, unknown>;
  patchedFields: string[];
  ignoredFields: string[];
} {
  const { surfaceId, rootKey, statePath } = getRootStateKey(existingCreateSurfaceMessage);
  const { allowed, rejectedLearnerFields, rejectedUnknownOrSecretFields } =
    partitionTutorPatchFields(patch);
  const allRejected = [...rejectedLearnerFields, ...rejectedUnknownOrSecretFields];

  if (!options?.ignoreForbidden && allRejected.length > 0) {
    throw new Error(
      `Forbidden patch field(s): ${allRejected.join(', ')}. Tutor patches may only update allowlisted feedback fields: ${[...TUTOR_PATCH_ALLOWLIST].join(', ')}`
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
    throw new Error(`Forbidden secret field mutation rejected at ${secretPath}`);
  }

  const { rootKey } = getRootStateKey(existingCreateSurfaceMessage);
  const entries = Object.entries(draftPatch).filter(([, value]) => value !== undefined);
  if (entries.length === 0) {
    return deepClone(existingCreateSurfaceMessage);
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
      const nextConfig = normalizeSimulationConfig(value, prevConfig);
      stateObj.config = nextConfig;
      if (typeof nextConfig.learnerNotes === 'string') {
        stateObj.notes = nextConfig.learnerNotes;
      }
    } else if (key === 'learnerNotes' || key === 'notes') {
      const notes = typeof value === 'string' ? value.slice(0, 2000) : '';
      stateObj.notes = notes;
      if (stateObj.config && typeof stateObj.config === 'object') {
        const prevConfig = normalizeSimulationConfig(stateObj.config);
        stateObj.config = { ...prevConfig, learnerNotes: notes };
      } else if (key === 'learnerNotes') {
        stateObj.learnerNotes = notes;
      }
    } else if (key === 'selectedOptionId') {
      stateObj.selectedOptionId = typeof value === 'string' ? value : null;
      if (typeof value === 'string' && value) {
        stateObj.selectedOptionIds = [value];
      }
    } else if (key === 'selectedOptionIds') {
      const arr = Array.isArray(value)
        ? [...new Set(value.filter((v): v is string => typeof v === 'string' && v.length > 0))]
        : [];
      stateObj.selectedOptionIds = arr;
      stateObj.selectedOptionId = arr[0] ?? null;
    } else if (key === 'selectedChoiceId') {
      stateObj.selectedChoiceId = typeof value === 'string' ? value : null;
    } else if (key === 'activeTab' || key === 'activeFile') {
      const tab = typeof value === 'string' ? value : '';
      stateObj.activeTab = tab;
      if (key === 'activeFile' || stateObj.activeFile !== undefined) {
        stateObj.activeFile = tab;
      }
    } else if (key === 'files' || key === 'draftFiles') {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        const prevMap =
          stateObj[key] && typeof stateObj[key] === 'object' && !Array.isArray(stateObj[key])
            ? (stateObj[key] as Record<string, unknown>)
            : {};
        stateObj[key] = { ...prevMap, ...(value as Record<string, unknown>) };
      }
    } else if (key === 'userInput' || key === 'selectedEventId') {
      stateObj[key] = typeof value === 'string' ? value.slice(0, 2000) : value;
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
    | Record<string, unknown>,
  options?: {
    config?: SimulationConfigDraft;
    machine?: SimulationMachineState;
    lastRun?: SimulationRunResult | null;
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
    if (options?.lastRun !== undefined) {
      stateObj.lastRun = options.lastRun;
    } else if (result && typeof result === 'object' && 'steps' in result) {
      stateObj.lastRun = result as SimulationRunResult;
    }
  } else if (kind === 'concept_check') {
    const grading = result as ConceptCheckGradingResult;
    stateObj.selectedOptionId = grading.selectedOptionId;
    stateObj.selectedOptionIds = grading.selectedOptionIds ?? [grading.selectedOptionId];
    stateObj.grading = grading;
  } else if (kind === 'config_inspector') {
    const r = result as Record<string, unknown>;
    if (Array.isArray(r.diagnostics)) stateObj.diagnostics = r.diagnostics;
    stateObj.lastValidation = r;
  } else if (kind === 'scenario_walkthrough') {
    const r = result as Record<string, unknown>;
    if (typeof r.nextStageId === 'string') {
      stateObj.currentStageId = r.nextStageId;
    }
    if (typeof r.completed === 'boolean') {
      stateObj.completed = r.completed;
    }
    if (Array.isArray(r.committedHistory)) {
      stateObj.committedHistory = r.committedHistory;
    }
    stateObj.selectedChoiceId = null;
  } else {
    throw new Error(`RPC result application unsupported for widget kind "${kind}"`);
  }

  validateA2uiMessages([nextCreateSurfaceMessage]);
  return nextCreateSurfaceMessage;
}
