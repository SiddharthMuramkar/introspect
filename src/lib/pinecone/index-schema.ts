import type {
  CreateIndexSchema,
  CreateIndexSchemaField,
  NativeCreateIndexOptions,
} from '@pinecone-database/pinecone';

export const PINECONE_API_VERSION = '2026-10' as const;
export const PINECONE_INDEX_CLOUD = 'aws' as const;
export const PINECONE_INDEX_REGION = 'us-east-1' as const;
export const PINECONE_DENSE_MODEL = 'llama-text-embed-v2' as const;
export const PINECONE_DENSE_DIMENSION = 1024 as const;
export const PINECONE_DENSE_METRIC = 'cosine' as const;
export const PINECONE_SPARSE_MODEL = 'pinecone-sparse-english-v0' as const;
export const PINECONE_RERANK_MODEL = 'bge-reranker-v2-m3' as const;
export const PINECONE_MAX_UPSERT_BATCH_SIZE = 96 as const;
export const PINECONE_DEFAULT_UPSERT_BATCH_SIZE = 40 as const;

export const PINECONE_TEXT_SEARCH_FIELDS = [
  'chunk_text',
  'heading_path',
  'identifiers',
] as const;

/**
 * Exact 10 selective filterable metadata fields on the Pinecone Document Index
 * per ADR-0002. Topic taxonomy (topic_id / topic_ids) stays exclusively in Neon.
 */
export const PINECONE_FILTERABLE_METADATA_FIELDS = [
  'section_key',
  'doc_slug',
  'source_portal',
  'exam_domains',
  'task_statements',
  'product_area',
  'scope_status',
  'symbols',
  'exam_guide_version',
  'doc_version',
] as const;

export type PineconeFilterableMetadataField =
  (typeof PINECONE_FILTERABLE_METADATA_FIELDS)[number];

export const PINECONE_DISPLAY_ONLY_METADATA_FIELDS = [
  'canonical_url',
  'section_anchor',
  'citation_url',
  'doc_title',
  'chunk_index',
  'chunk_count',
  'content_hash',
  'pdf_page',
] as const;

/**
 * Fields strictly prohibited from Pinecone index schemas and chunk documents:
 * - Topic taxonomy (owned exclusively by Neon)
 * - Authored Lessons, Assessments, answer keys, and grading rationales (ADR-0002)
 */
export const PINECONE_FORBIDDEN_METADATA_FIELDS = [
  'topic_id',
  'topic_ids',
  'topics',
  'topic_slug',
  'topic_title',
  'lesson_id',
  'lesson_ids',
  'asset_id',
  'form_id',
  'item_id',
  'slot_id',
  'scenario_id',
  'attempt_id',
  'answer_key',
  'answerKey',
  'correct_option_id',
  'correctOptionId',
  'rationale',
  'rationales',
  'per_option_rationales',
  'explanation_summary',
  'distractor_flaw_type',
  'server_only',
  'server_secrets',
] as const;

const FORBIDDEN_FIELD_SET = new Set(
  PINECONE_FORBIDDEN_METADATA_FIELDS.map((f) => f.toLowerCase())
);
const ALLOWED_DOC_FIELD_SET = new Set<string>([
  '_id',
  ...PINECONE_TEXT_SEARCH_FIELDS,
  ...PINECONE_FILTERABLE_METADATA_FIELDS,
  ...PINECONE_DISPLAY_ONLY_METADATA_FIELDS,
]);

export interface NamespaceMetadataSchema {
  fields: Record<string, { filterable: true }>;
}

export interface NamespaceCreateOptions {
  name: string;
  schema: NamespaceMetadataSchema;
}

export interface IndexSchemaValidationInput {
  apiVersion?: string;
  cloud?: string;
  region?: string;
  host?: string;
  indexSchema: CreateIndexSchema;
  filterableMetadataFields: ReadonlyArray<string>;
}

export interface SchemaValidationResult {
  valid: boolean;
  errors: string[];
}

/**
 * Validates and normalizes a Pinecone direct index host URL (must be https:// without trailing slash).
 */
export function assertValidPineconeDirectHost(rawHost: string): string {
  const trimmed = rawHost.trim();
  if (!trimmed) {
    throw new Error('PINECONE_INDEX_HOST must be a direct https:// Pinecone host URL');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      `Invalid PINECONE_INDEX_HOST "${trimmed}": expected a direct https:// host URL`
    );
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname) {
    throw new Error(
      `Invalid PINECONE_INDEX_HOST "${trimmed}": must use https:// direct host addressing`
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error('PINECONE_INDEX_HOST must not contain embedded credentials');
  }
  return `${parsed.protocol}//${parsed.host}`;
}

/**
 * Builds the immutable Pinecone Builder Document Index creation options (API 2026-10).
 * - Deployment: managed serverless on aws/us-east-1
 * - Dense model: llama-text-embed-v2 (1024d cosine) on chunk_text
 * - Unstemmed BM25 full-text search on chunk_text, heading_path, identifiers
 * - Upfront learned-sparse model: pinecone-sparse-english-v0 on chunk_text
 */
export function buildDocumentIndexCreateOptions(
  indexName: string,
  options?: {
    deletionProtection?: 'enabled' | 'disabled';
    tags?: Record<string, string>;
    waitUntilReady?: boolean;
    suppressConflicts?: boolean;
  }
): NativeCreateIndexOptions {
  const trimmedName = indexName.trim();
  if (!/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(trimmedName)) {
    throw new Error(
      `Invalid Pinecone index name "${indexName}": must be lowercase alphanumeric/hyphens`
    );
  }

  return {
    name: trimmedName,
    deployment: {
      deploymentType: 'managed',
      cloud: PINECONE_INDEX_CLOUD,
      region: PINECONE_INDEX_REGION,
    },
    schema: {
      fields: {
        chunk_text: {
          type: 'string',
          fullTextSearch: { stemming: false },
          embed: {
            model: PINECONE_DENSE_MODEL,
            dimension: PINECONE_DENSE_DIMENSION,
            metric: PINECONE_DENSE_METRIC,
          },
          sparseEmbed: {
            model: PINECONE_SPARSE_MODEL,
          },
        },
        heading_path: {
          type: 'string',
          fullTextSearch: { stemming: false },
        },
        identifiers: {
          type: 'string',
          fullTextSearch: { stemming: false },
        },
      },
    },
    ...(options?.deletionProtection
      ? { deletionProtection: options.deletionProtection }
      : {}),
    ...(options?.tags ? { tags: options.tags } : {}),
    ...(options?.waitUntilReady !== undefined
      ? { waitUntilReady: options.waitUntilReady }
      : {}),
    ...(options?.suppressConflicts !== undefined
      ? { suppressConflicts: options.suppressConflicts }
      : {}),
  };
}

/**
 * Builds the selective filterable metadata schema (exact 10 fields; omits display-only
 * fields and strictly excludes Topic taxonomy such as topic_id / topic_ids).
 */
export function buildNamespaceMetadataSchema(): NamespaceMetadataSchema {
  const fields: Record<string, { filterable: true }> = {};
  for (const field of PINECONE_FILTERABLE_METADATA_FIELDS) {
    fields[field] = { filterable: true };
  }
  return { fields };
}

export function buildNamespaceCreateOptions(namespace: string): NamespaceCreateOptions {
  const trimmed = namespace.trim();
  if (!trimmed) {
    throw new Error('Pinecone namespace name must be non-empty');
  }
  return {
    name: trimmed,
    schema: buildNamespaceMetadataSchema(),
  };
}

function isStringField(
  field: CreateIndexSchemaField | undefined
): field is Extract<CreateIndexSchemaField, { type: 'string' }> {
  return Boolean(field && field.type === 'string');
}

/**
 * Validates that a candidate Pinecone Document Index + namespace filterable metadata spec
 * strictly matches the immutable ADR-0002 architecture.
 */
export function validateIndexSchemaSpec(
  input: IndexSchemaValidationInput
): SchemaValidationResult {
  const errors: string[] = [];

  if (input.apiVersion && input.apiVersion !== PINECONE_API_VERSION) {
    errors.push(
      `Expected Pinecone API version "${PINECONE_API_VERSION}", got "${input.apiVersion}"`
    );
  }
  if (input.cloud && input.cloud !== PINECONE_INDEX_CLOUD) {
    errors.push(`Expected cloud "${PINECONE_INDEX_CLOUD}", got "${input.cloud}"`);
  }
  if (input.region && input.region !== PINECONE_INDEX_REGION) {
    errors.push(`Expected region "${PINECONE_INDEX_REGION}", got "${input.region}"`);
  }
  if (input.host !== undefined) {
    try {
      assertValidPineconeDirectHost(input.host);
    } catch (err) {
      errors.push(err instanceof Error ? err.message : String(err));
    }
  }

  const fields = input.indexSchema?.fields ?? {};
  for (const fieldName of Object.keys(fields)) {
    if (FORBIDDEN_FIELD_SET.has(fieldName.toLowerCase())) {
      errors.push(`Index schema contains forbidden field "${fieldName}"`);
    }
  }

  // 1. Validate chunk_text (dense llama-text-embed-v2 1024d cosine + unstemmed BM25 + upfront sparse)
  const chunkField = fields.chunk_text;
  if (!isStringField(chunkField)) {
    errors.push('Index schema must declare string field "chunk_text"');
  } else {
    if (chunkField.fullTextSearch?.stemming !== false) {
      errors.push(
        'Field "chunk_text" must enable unstemmed BM25 (fullTextSearch.stemming === false)'
      );
    }
    if (!chunkField.embed) {
      errors.push('Field "chunk_text" must declare integrated dense embed config');
    } else {
      if (chunkField.embed.model !== PINECONE_DENSE_MODEL) {
        errors.push(
          `Field "chunk_text" dense model must be "${PINECONE_DENSE_MODEL}", got "${String(chunkField.embed.model)}"`
        );
      }
      if (chunkField.embed.dimension !== PINECONE_DENSE_DIMENSION) {
        errors.push(
          `Field "chunk_text" dense dimension must be ${PINECONE_DENSE_DIMENSION}, got ${String(chunkField.embed.dimension)}`
        );
      }
      if (chunkField.embed.metric !== PINECONE_DENSE_METRIC) {
        errors.push(
          `Field "chunk_text" dense metric must be "${PINECONE_DENSE_METRIC}", got "${String(chunkField.embed.metric)}"`
        );
      }
    }
    if (!chunkField.sparseEmbed) {
      errors.push(
        `Field "chunk_text" must declare upfront sparseEmbed model "${PINECONE_SPARSE_MODEL}"`
      );
    } else if (chunkField.sparseEmbed.model !== PINECONE_SPARSE_MODEL) {
      errors.push(
        `Field "chunk_text" sparse model must be "${PINECONE_SPARSE_MODEL}", got "${String(chunkField.sparseEmbed.model)}"`
      );
    }
  }

  // 2. Validate heading_path and identifiers (unstemmed BM25)
  for (const ftsField of ['heading_path', 'identifiers'] as const) {
    const def = fields[ftsField];
    if (!isStringField(def)) {
      errors.push(`Index schema must declare string field "${ftsField}"`);
    } else if (def.fullTextSearch?.stemming !== false) {
      errors.push(
        `Field "${ftsField}" must enable unstemmed BM25 (fullTextSearch.stemming === false)`
      );
    }
  }

  // 3. Validate selective filterable metadata allowlist (exact 10 fields; zero topic_id / forbidden fields)
  const expectedSet = new Set<string>(PINECONE_FILTERABLE_METADATA_FIELDS);
  const actualSet = new Set<string>(input.filterableMetadataFields);

  for (const field of actualSet) {
    if (FORBIDDEN_FIELD_SET.has(field.toLowerCase())) {
      errors.push(
        `Forbidden filterable metadata field "${field}" (Topic taxonomy and authored content belong exclusively in Neon)`
      );
    } else if (!expectedSet.has(field)) {
      errors.push(
        `Unexpected filterable metadata field "${field}" outside the selective 10-field allowlist`
      );
    }
  }
  for (const required of expectedSet) {
    if (!actualSet.has(required)) {
      errors.push(`Missing required filterable metadata field "${required}"`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

/**
 * Validates an outgoing chunk document before upsert so forbidden Topic taxonomy or
 * authored grading fields can never enter Pinecone.
 */
export function validateChunkDocumentSchema(
  doc: Record<string, unknown>
): SchemaValidationResult {
  const errors: string[] = [];

  for (const key of Object.keys(doc)) {
    if (FORBIDDEN_FIELD_SET.has(key.toLowerCase())) {
      errors.push(`Chunk document contains forbidden field "${key}"`);
    } else if (!ALLOWED_DOC_FIELD_SET.has(key)) {
      errors.push(`Chunk document contains undeclared field "${key}"`);
    }
  }

  if (typeof doc._id !== 'string' || doc._id.trim().length === 0) {
    errors.push('Chunk document requires non-empty string "_id"');
  }
  for (const textField of PINECONE_TEXT_SEARCH_FIELDS) {
    if (typeof doc[textField] !== 'string' || (doc[textField] as string).trim().length === 0) {
      errors.push(`Chunk document requires non-empty string "${textField}"`);
    }
  }
  for (const metaField of PINECONE_FILTERABLE_METADATA_FIELDS) {
    const val = doc[metaField];
    if (val === undefined || val === null) {
      errors.push(`Chunk document missing required filterable metadata field "${metaField}"`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
