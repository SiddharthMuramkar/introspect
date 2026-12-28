import { z } from 'zod';
import {
  Catalog,
  DynamicStringSchema,
  isValidUax31Identifier,
  type ComponentApi,
} from '@a2ui/web_core/v1_0';

export const CCAF_CATALOG_ID =
  'https://introspect.app/catalogs/ccaf/v1/catalog.json' as const;

/**
 * Guarantees every A2UI v1.0 surfaceId and component id is a valid UAX #31 identifier
 * (no hyphens, starts with letter or underscore).
 */
export function makeUax31Id(prefix: string, raw: string): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9_]/g, '_').replace(/^[^A-Za-z_]/, 's_');
  const cleanRaw = raw.replace(/[^A-Za-z0-9_]/g, '_').replace(/^_+/, '');
  const candidate = `${cleanPrefix}_${cleanRaw || Date.now().toString(36)}`
    .replace(/_+/g, '_')
    .slice(0, 60);
  if (!isValidUax31Identifier(candidate)) {
    return `${cleanPrefix}_${Date.now().toString(36)}`;
  }
  return candidate;
}

/**
 * Canonical Stage surfaceId: strictly UAX #31 `stage_<instanceId>`.
 */
export function makeStageSurfaceId(instanceId: string): string {
  const trimmed = instanceId.trim();
  if (trimmed.startsWith('stage_') && isValidUax31Identifier(trimmed) && trimmed.length <= 60) {
    return trimmed;
  }
  return makeUax31Id('stage', trimmed.replace(/^stage_/, ''));
}

/**
 * Canonical Inline surfaceId: strictly UAX #31 `inline_<instanceId>`.
 */
export function makeInlineSurfaceId(instanceId: string): string {
  const trimmed = instanceId.trim();
  if (trimmed.startsWith('inline_') && isValidUax31Identifier(trimmed) && trimmed.length <= 60) {
    return trimmed;
  }
  return makeUax31Id('inline', trimmed.replace(/^inline_/, ''));
}

export function assertValidUax31Identifier(id: string, label = 'identifier'): void {
  if (!isValidUax31Identifier(id)) {
    throw new Error(`Invalid UAX #31 ${label}: "${id}"`);
  }
}

export const SimulationLabPropsSchema = z
  .object({
    archetype: z.enum([
      'agentic_loop',
      'hook_lifecycle',
      'tool_choice_router',
      'context_compaction',
      'validation_retry',
    ]),
    title: DynamicStringSchema,
    scenarioSummary: DynamicStringSchema,
    tableVersion: z.string().default('1.0.0'),
    customerName: DynamicStringSchema.optional(),
    orderId: DynamicStringSchema.optional(),
    refundAmountUsd: z.number().optional(),
    policyLimitUsd: z.number().optional(),
    statePath: z.string().default('/simulation'),
  })
  .strict();

export const ConceptCheckPropsSchema = z
  .object({
    checkId: z.string(),
    checkKind: z.enum(['single_choice', 'multi_select', 'spot_the_bug']).default('single_choice'),
    prompt: DynamicStringSchema,
    examDomain: z.string(),
    taskStatement: z.string(),
    excludedFromMastery: z.literal(true).default(true),
    statePath: z.string().default('/conceptCheck'),
  })
  .strict();

export const ConfigInspectorPropsSchema = z
  .object({
    title: DynamicStringSchema,
    subtitle: DynamicStringSchema.optional(),
    configFormat: z
      .enum([
        'json',
        'markdown',
        'yaml',
        'mcp_json',
        'claude_md',
        'rules_md',
        'claude_json',
        'hooks_json',
        'settings_json',
        'review_md',
        'tool_schema_json',
      ])
      .default('json'),
    statePath: z.string().default('/configInspector'),
  })
  .strict();

export const ArchitectureDiagramPropsSchema = z
  .object({
    title: DynamicStringSchema,
    subtitle: DynamicStringSchema.optional(),
    layout: z.enum(['dag_lr', 'dag_tb', 'sequence']).default('dag_lr'),
    statePath: z.string().default('/architectureDiagram'),
  })
  .strict();

export const ScenarioWalkthroughPropsSchema = z
  .object({
    title: DynamicStringSchema,
    subtitle: DynamicStringSchema.optional(),
    scenarioId: z.string().default('scenario_1'),
    statePath: z.string().default('/scenarioWalkthrough'),
  })
  .strict();

export const DebriefSummaryPropsSchema = z
  .object({
    title: DynamicStringSchema,
    attemptId: z.string(),
    statePath: z.string().default('/debriefSummary'),
  })
  .strict();

export const RequestLabPropsSchema = z
  .object({
    title: DynamicStringSchema,
    statePath: z.string().default('/requestLab'),
  })
  .strict();

export const WhatIfLabPropsSchema = z
  .object({
    title: DynamicStringSchema,
    statePath: z.string().default('/whatIfLab'),
  })
  .strict();

export const SimulationLabApi: ComponentApi<typeof SimulationLabPropsSchema> = {
  name: 'SimulationLab',
  schema: SimulationLabPropsSchema,
};

export const ConceptCheckApi: ComponentApi<typeof ConceptCheckPropsSchema> = {
  name: 'ConceptCheck',
  schema: ConceptCheckPropsSchema,
};

export const ConfigInspectorApi: ComponentApi<typeof ConfigInspectorPropsSchema> = {
  name: 'ConfigInspector',
  schema: ConfigInspectorPropsSchema,
};

export const ArchitectureDiagramApi: ComponentApi<typeof ArchitectureDiagramPropsSchema> = {
  name: 'ArchitectureDiagram',
  schema: ArchitectureDiagramPropsSchema,
};

export const ScenarioWalkthroughApi: ComponentApi<typeof ScenarioWalkthroughPropsSchema> = {
  name: 'ScenarioWalkthrough',
  schema: ScenarioWalkthroughPropsSchema,
};

export const DebriefSummaryApi: ComponentApi<typeof DebriefSummaryPropsSchema> = {
  name: 'DebriefSummary',
  schema: DebriefSummaryPropsSchema,
};

export const RequestLabApi: ComponentApi<typeof RequestLabPropsSchema> = {
  name: 'RequestLab',
  schema: RequestLabPropsSchema,
};

export const WhatIfLabApi: ComponentApi<typeof WhatIfLabPropsSchema> = {
  name: 'WhatIfLab',
  schema: WhatIfLabPropsSchema,
};

export const CCAF_COMPONENT_APIS = [
  SimulationLabApi,
  ConceptCheckApi,
  ConfigInspectorApi,
  ArchitectureDiagramApi,
  ScenarioWalkthroughApi,
  DebriefSummaryApi,
  RequestLabApi,
  WhatIfLabApi,
] as const;

/**
 * Schema-only server catalog for @a2ui/agent RendererState validation.
 * Client React renderer builds a matching Catalog with React component implementations.
 */
export function createCcafServerCatalog() {
  return new Catalog(CCAF_CATALOG_ID, '1.0', [...CCAF_COMPONENT_APIS], []);
}

export { isValidUax31Identifier };
export {
  FINISHED_EXAMPLE_ASK_TUTOR_PROMPT,
  FINISHED_EXAMPLE_DEFAULT_MESSAGE,
  FINISHED_EXAMPLE_TAB_ID,
  countFinishedExampleWords,
  splitFinishedExampleLines,
  type ConfigInspectorFinishedExampleAnnotation,
  type ConfigInspectorFinishedExampleInput,
  type ConfigInspectorFinishedExampleState,
  type FinishedExampleLanguage,
} from './finished-example';
