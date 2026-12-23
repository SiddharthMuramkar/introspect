import { z } from 'zod';
import {
  Catalog,
  DynamicStringSchema,
  DynamicValueSchema,
  isValidUax31Identifier,
  type ComponentApi,
} from '@a2ui/web_core/v1_0';

export const BASIC_CATALOG_ID =
  'https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json' as const;

export const CCAF_CATALOG_ID =
  'https://introspect.app/catalogs/ccaf/v1/catalog.json' as const;

/**
 * Guarantees every A2UI v1.0 surfaceId and component id is a valid UAX #31 identifier
 * (no hyphens, starts with letter or underscore).
 */
export function makeUax31Id(prefix: string, raw: string): string {
  const cleanPrefix = prefix.replace(/[^A-Za-z0-9_]/g, '_').replace(/^[^A-Za-z_]/, 's_');
  const cleanRaw = raw.replace(/[^A-Za-z0-9_]/g, '_');
  const candidate = `${cleanPrefix}_${cleanRaw}`.replace(/_+/g, '_').slice(0, 60);
  if (!isValidUax31Identifier(candidate)) {
    return `s_${Date.now().toString(36)}`;
  }
  return candidate;
}

export const SimulationLabPropsSchema = z
  .object({
    archetype: z.enum(['hook_lifecycle']),
    title: DynamicStringSchema,
    scenarioSummary: DynamicStringSchema,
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
    prompt: DynamicStringSchema,
    examDomain: z.string(),
    taskStatement: z.string(),
    statePath: z.string().default('/conceptCheck'),
  })
  .strict();

export const ConfigInspectorPropsSchema = z
  .object({
    title: DynamicStringSchema,
    subtitle: DynamicStringSchema.optional(),
    configFormat: z.enum(['json', 'markdown', 'yaml']).default('json'),
    statePath: z.string().default('/configInspector'),
  })
  .strict();

export const ArchitectureDiagramPropsSchema = z
  .object({
    title: DynamicStringSchema,
    subtitle: DynamicStringSchema.optional(),
    statePath: z.string().default('/architectureDiagram'),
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

export const CCAF_COMPONENT_APIS = [
  SimulationLabApi,
  ConceptCheckApi,
  ConfigInspectorApi,
  ArchitectureDiagramApi,
] as const;

/**
 * Schema-only server catalog for @a2ui/agent RendererState validation.
 * Client React renderer builds a matching Catalog with React component implementations.
 */
export function createCcafServerCatalog() {
  return new Catalog(CCAF_CATALOG_ID, '1.0', [...CCAF_COMPONENT_APIS], []);
}

export { DynamicValueSchema };
