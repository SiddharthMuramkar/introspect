import { describe, expect, it } from 'vitest';
import {
  PINECONE_API_VERSION,
  PINECONE_DENSE_DIMENSION,
  PINECONE_DENSE_METRIC,
  PINECONE_DENSE_MODEL,
  PINECONE_FILTERABLE_METADATA_FIELDS,
  PINECONE_FORBIDDEN_METADATA_FIELDS,
  PINECONE_INDEX_CLOUD,
  PINECONE_INDEX_REGION,
  PINECONE_SPARSE_MODEL,
  PINECONE_TEXT_SEARCH_FIELDS,
  assertValidPineconeDirectHost,
  buildDocumentIndexCreateOptions,
  buildNamespaceCreateOptions,
  buildNamespaceMetadataSchema,
  validateChunkDocumentSchema,
  validateIndexSchemaSpec,
} from '@/lib/pinecone/index-schema';

describe('Immutable Pinecone Builder Document Index Schema (ADR-0002)', () => {
  it('codifies aws/us-east-1, API 2026-10, llama-text-embed-v2 (1024d cosine), unstemmed BM25, and upfront sparse model', () => {
    expect(PINECONE_API_VERSION).toBe('2026-10');
    expect(PINECONE_INDEX_CLOUD).toBe('aws');
    expect(PINECONE_INDEX_REGION).toBe('us-east-1');
    expect(PINECONE_DENSE_MODEL).toBe('llama-text-embed-v2');
    expect(PINECONE_DENSE_DIMENSION).toBe(1024);
    expect(PINECONE_DENSE_METRIC).toBe('cosine');
    expect(PINECONE_SPARSE_MODEL).toBe('pinecone-sparse-english-v0');
    expect(PINECONE_TEXT_SEARCH_FIELDS).toEqual(['chunk_text', 'heading_path', 'identifiers']);

    const opts = buildDocumentIndexCreateOptions('cca-f-knowledge-prod');
    expect(opts.name).toBe('cca-f-knowledge-prod');
    expect(opts.deployment).toEqual({
      deploymentType: 'managed',
      cloud: 'aws',
      region: 'us-east-1',
    });

    const fields = opts.schema.fields;
    expect(Object.keys(fields).sort()).toEqual(['chunk_text', 'heading_path', 'identifiers']);

    expect(fields.chunk_text).toEqual({
      type: 'string',
      fullTextSearch: { stemming: false },
      embed: {
        model: 'llama-text-embed-v2',
        dimension: 1024,
        metric: 'cosine',
      },
      sparseEmbed: {
        model: 'pinecone-sparse-english-v0',
      },
    });
    expect(fields.heading_path).toEqual({
      type: 'string',
      fullTextSearch: { stemming: false },
    });
    expect(fields.identifiers).toEqual({
      type: 'string',
      fullTextSearch: { stemming: false },
    });

    const validation = validateIndexSchemaSpec({
      apiVersion: PINECONE_API_VERSION,
      cloud: PINECONE_INDEX_CLOUD,
      region: PINECONE_INDEX_REGION,
      host: 'https://cca-f-knowledge-prod-abc123.svc.aped-4627-b74a.pinecone.io',
      indexSchema: opts.schema,
      filterableMetadataFields: PINECONE_FILTERABLE_METADATA_FIELDS,
    });
    expect(validation).toEqual({ valid: true, errors: [] });
  });

  it('allows ONLY the 10 selective filterable metadata fields and forbids topic_id / Topic taxonomy metadata', () => {
    expect(PINECONE_FILTERABLE_METADATA_FIELDS).toEqual([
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
    ]);
    expect(PINECONE_FORBIDDEN_METADATA_FIELDS).toContain('topic_id');
    expect(PINECONE_FORBIDDEN_METADATA_FIELDS).toContain('topic_ids');

    const nsSchema = buildNamespaceMetadataSchema();
    expect(Object.keys(nsSchema.fields).sort()).toEqual(
      [...PINECONE_FILTERABLE_METADATA_FIELDS].sort()
    );
    for (const field of PINECONE_FILTERABLE_METADATA_FIELDS) {
      expect(nsSchema.fields[field]).toEqual({ filterable: true });
    }
    expect(nsSchema.fields).not.toHaveProperty('topic_id');
    expect(nsSchema.fields).not.toHaveProperty('topic_ids');
    expect(nsSchema.fields).not.toHaveProperty('canonical_url');

    const nsCreate = buildNamespaceCreateOptions('cca-f-knowledge-v20261223-1');
    expect(nsCreate).toEqual({
      name: 'cca-f-knowledge-v20261223-1',
      schema: nsSchema,
    });

    const opts = buildDocumentIndexCreateOptions('cca-f-knowledge-prod');
    const withTopicId = validateIndexSchemaSpec({
      apiVersion: '2026-10',
      cloud: 'aws',
      region: 'us-east-1',
      host: 'https://cca-f-knowledge-prod-abc123.svc.us-east-1.pinecone.io',
      indexSchema: opts.schema,
      filterableMetadataFields: [...PINECONE_FILTERABLE_METADATA_FIELDS, 'topic_id'],
    });
    expect(withTopicId.valid).toBe(false);
    expect(withTopicId.errors.some((e) => /topic_id/i.test(e))).toBe(true);
  });

  it('rejects schema drift: wrong region, wrong API version, stemmed BM25, missing sparse model, or non-HTTPS host', () => {
    const opts = buildDocumentIndexCreateOptions('cca-f-knowledge-prod');
    const broken = validateIndexSchemaSpec({
      apiVersion: '2025-04',
      cloud: 'gcp',
      region: 'us-central1',
      host: 'http://insecure.local',
      indexSchema: {
        fields: {
          chunk_text: {
            type: 'string',
            fullTextSearch: { stemming: true },
            embed: { model: 'multilingual-e5-large', dimension: 768, metric: 'dotproduct' },
          },
          heading_path: { type: 'string', fullTextSearch: { stemming: true } },
        },
      },
      filterableMetadataFields: ['doc_slug', 'topic_ids'],
    });

    expect(broken.valid).toBe(false);
    expect(broken.errors.join('\n')).toMatch(/2026-10/);
    expect(broken.errors.join('\n')).toMatch(/aws/);
    expect(broken.errors.join('\n')).toMatch(/us-east-1/);
    expect(broken.errors.join('\n')).toMatch(/https/i);
    expect(broken.errors.join('\n')).toMatch(/llama-text-embed-v2/);
    expect(broken.errors.join('\n')).toMatch(/1024/);
    expect(broken.errors.join('\n')).toMatch(/cosine/);
    expect(broken.errors.join('\n')).toMatch(/pinecone-sparse-english-v0/);
    expect(broken.errors.join('\n')).toMatch(/stemming/i);
    expect(broken.errors.join('\n')).toMatch(/identifiers/);
    expect(broken.errors.join('\n')).toMatch(/topic_ids/);
  });

  it('enforces direct HTTPS host URLs and rejects chunk documents carrying topic_id or grading fields', () => {
    expect(
      assertValidPineconeDirectHost('https://idx-123.svc.us-east-1.pinecone.io/')
    ).toBe('https://idx-123.svc.us-east-1.pinecone.io');
    expect(() => assertValidPineconeDirectHost('cca-f-knowledge-prod')).toThrow(/https/i);
    expect(() => assertValidPineconeDirectHost('http://idx-123.pinecone.io')).toThrow(/https/i);

    const validDoc = {
      _id: 'agent-sdk/hooks#outputs#000',
      chunk_text: '[Claude Agent SDK — Hooks > Outputs]\n\nPreToolUse returns permissionDecision.',
      heading_path: 'Claude Agent SDK — Hooks > Outputs',
      identifiers: 'PreToolUse permissionDecision',
      section_key: 'agent-sdk/hooks#outputs',
      doc_slug: 'agent-sdk/hooks',
      source_portal: 'code_docs',
      exam_domains: ['d1'],
      task_statements: ['1.5'],
      product_area: 'agent-sdk',
      scope_status: 'core',
      symbols: ['PreToolUse', 'permissionDecision'],
      exam_guide_version: '1.2',
      doc_version: '2026-12-23',
      canonical_url: 'https://code.claude.com/docs/en/agent-sdk/hooks',
      section_anchor: 'outputs',
      citation_url: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
      doc_title: 'Claude Agent SDK — Hooks',
      chunk_index: 0,
      chunk_count: 1,
      content_hash: '0123456789abcdef',
    };
    expect(validateChunkDocumentSchema(validDoc)).toEqual({ valid: true, errors: [] });

    const withTopic = validateChunkDocumentSchema({ ...validDoc, topic_id: 'topic-1-3' });
    expect(withTopic.valid).toBe(false);
    expect(withTopic.errors.some((e) => /topic_id/i.test(e))).toBe(true);

    const withAnswerKey = validateChunkDocumentSchema({ ...validDoc, correct_option_id: 'opt_x' });
    expect(withAnswerKey.valid).toBe(false);
    expect(withAnswerKey.errors.some((e) => /correct_option_id/i.test(e))).toBe(true);
  });
});
