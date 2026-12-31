import { afterEach, describe, expect, it } from 'vitest';
import { POST as configureTestAdapter } from '@/app/api/tutor/test-adapter/route';
import { PINECONE_FILTERABLE_METADATA_FIELDS } from '@/lib/pinecone/index-schema';
import {
  createInMemoryPineconeAdapter,
  fetchLessonSources,
  resetAllTestAdapters,
  searchOfficialDocs,
} from '@/lib/testing/adapters';

const ORIGIN = 'http://127.0.0.1:3299';

async function postAdapter(body: Record<string, unknown>) {
  return configureTestAdapter(
    new Request(`${ORIGIN}/api/tutor/test-adapter`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
  );
}

describe('test-adapter per-namespace chunk isolation & exam metadata overrides (#222)', () => {
  afterEach(() => {
    resetAllTestAdapters();
  });

  it('keeps RetrievedChunk on ADR-0002 allowlist (zero examId) and defaults examDomains/taskStatements to Architect Foundations', async () => {
    expect(PINECONE_FILTERABLE_METADATA_FIELDS).toHaveLength(10);
    expect(PINECONE_FILTERABLE_METADATA_FIELDS).not.toContain('exam_id');
    expect(PINECONE_FILTERABLE_METADATA_FIELDS).not.toContain('examId');

    const res = await postAdapter({
      namespace: 'ns-af-default',
      chunks: [
        {
          id: 'agent-sdk/hooks#pretooluse#000',
          chunkText: 'PreToolUse hooks block disallowed tool calls deterministically.',
          headingPath: 'PreToolUse',
          sectionKey: 'agent-sdk/hooks#pretooluse',
          docSlug: 'agent-sdk/hooks',
          docTitle: 'Agent SDK Hooks',
          citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#pretooluse',
        },
      ],
    });
    expect(res.status).toBe(200);

    const fetched = await fetchLessonSources(
      [{ type: 'page', docSlug: 'agent-sdk/hooks' }],
      { namespace: 'ns-af-default' }
    );
    expect(fetched.chunks).toHaveLength(1);
    const chunk = fetched.chunks[0];
    expect(chunk.examDomains).toEqual(['d1']);
    expect(chunk.taskStatements).toEqual(['1.4', '1.5']);
    expect('examId' in (chunk as unknown as Record<string, unknown>)).toBe(false);
  });

  it('allows injected chunks to override examDomains and taskStatements', async () => {
    const res = await postAdapter({
      namespace: 'ns-demof-override',
      chunks: [
        {
          id: 'platform/streaming#events#000',
          chunkText: 'Streaming events deliver incremental content_block_delta frames.',
          headingPath: 'Streaming events',
          sectionKey: 'platform/streaming#events',
          docSlug: 'platform/streaming',
          docTitle: 'Streaming Messages',
          citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/streaming',
          examDomains: ['demof-d5'],
          taskStatements: ['demof-ts-5'],
          productArea: 'anthropic-api',
          symbols: ['content_block_delta'],
        },
      ],
    });
    expect(res.status).toBe(200);

    const searched = await searchOfficialDocs({
      query: 'streaming events',
      namespace: 'ns-demof-override',
      examDomain: 'demof-d5',
      taskStatement: 'demof-ts-5',
    });
    expect(searched.chunks).toHaveLength(1);
    expect(searched.chunks[0].examDomains).toEqual(['demof-d5']);
    expect(searched.chunks[0].taskStatements).toEqual(['demof-ts-5']);
    expect(searched.unscopedRetryUsed).toBe(true); // filtered count < 2 triggers unscoped fallback within same namespace
    expect('examId' in (searched.chunks[0] as unknown as Record<string, unknown>)).toBe(false);
  });

  it('isolates chunks strictly by namespace via chunksByNamespace on both fetchCoreLessonSources and searchDocs', async () => {
    const res = await postAdapter({
      chunksByNamespace: {
        'ns-ccarf-v1': [
          {
            id: 'agent-sdk/agent-loop#af#000',
            chunkText: 'Architect Foundations stop_reason loop reference.',
            headingPath: 'Loop',
            sectionKey: 'agent-sdk/agent-loop#af',
            docSlug: 'agent-sdk/agent-loop',
            docTitle: 'Agent Loop (AF)',
            citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
            examDomains: ['d1'],
            taskStatements: ['1.1'],
          },
        ],
        'ns-demof-v1': [
          {
            id: 'agent-sdk/agent-loop#demof#000',
            chunkText: 'Demo Foundations Cedarbrook circulation loop reference.',
            headingPath: 'Circulation Loop',
            sectionKey: 'agent-sdk/agent-loop#demof',
            docSlug: 'agent-sdk/agent-loop',
            docTitle: 'Agent Loop (DEMO-F)',
            citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
            examDomains: ['demof-d3'],
            taskStatements: ['demof-ts-3'],
          },
        ],
      },
    });
    expect(res.status).toBe(200);

    const afFetch = await fetchLessonSources(
      [{ type: 'page', docSlug: 'agent-sdk/agent-loop' }],
      { namespace: 'ns-ccarf-v1' }
    );
    expect(afFetch.chunks.map((c) => c.id)).toEqual(['agent-sdk/agent-loop#af#000']);
    expect(afFetch.resolvedNamespace).toBe('ns-ccarf-v1');

    const demoFetch = await fetchLessonSources(
      [{ type: 'page', docSlug: 'agent-sdk/agent-loop' }],
      { namespace: 'ns-demof-v1' }
    );
    expect(demoFetch.chunks.map((c) => c.id)).toEqual(['agent-sdk/agent-loop#demof#000']);
    expect(demoFetch.resolvedNamespace).toBe('ns-demof-v1');

    const unknownFetch = await fetchLessonSources(
      [{ type: 'page', docSlug: 'agent-sdk/agent-loop' }],
      { namespace: 'ns-unregistered' }
    );
    expect(unknownFetch.chunks).toEqual([]);

    const demoSearch = await searchOfficialDocs({
      query: 'loop reference',
      namespace: 'ns-demof-v1',
    });
    expect(demoSearch.chunks.map((c) => c.id)).toEqual(['agent-sdk/agent-loop#demof#000']);

    const afSearch = await searchOfficialDocs({
      query: 'loop reference',
      namespace: 'ns-ccarf-v1',
    });
    expect(afSearch.chunks.map((c) => c.id)).toEqual(['agent-sdk/agent-loop#af#000']);

    const unknownSearch = await searchOfficialDocs({
      query: 'loop reference',
      namespace: 'ns-unregistered',
    });
    expect(unknownSearch.chunks).toEqual([]);
  });

  it('supports chunksByNamespace alongside default namespace + fixtures in createInMemoryPineconeAdapter', async () => {
    const adapter = createInMemoryPineconeAdapter(
      [
        {
          id: 'default#000',
          score: null,
          chunkText: 'Default namespace passage',
          headingPath: 'Default',
          sectionKey: 'platform/overview#default',
          docSlug: 'platform/overview',
          sourcePortal: 'platform',
          examDomains: ['d1'],
          taskStatements: ['1.1'],
          productArea: 'anthropic-api',
          scopeStatus: 'in_scope',
          symbols: [],
          citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/overview',
          docTitle: 'Overview',
          docVersion: '1',
          chunkIndex: 0,
          chunkCount: 1,
        },
      ],
      {
        namespace: 'ns-default',
        chunksByNamespace: {
          'ns-other': [
            {
              id: 'other#000',
              score: null,
              chunkText: 'Other namespace passage',
              headingPath: 'Other',
              sectionKey: 'platform/overview#other',
              docSlug: 'platform/overview',
              sourcePortal: 'platform',
              examDomains: ['demof-d1'],
              taskStatements: ['demof-ts-1'],
              productArea: 'anthropic-api',
              scopeStatus: 'in_scope',
              symbols: [],
              citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/overview',
              docTitle: 'Other Overview',
              docVersion: '1',
              chunkIndex: 0,
              chunkCount: 1,
            },
          ],
        },
      }
    );

    const defRes = await adapter.searchDocs({ query: 'passage', namespace: 'ns-default' });
    expect(defRes.chunks.map((c) => c.id)).toEqual(['default#000']);

    const otherRes = await adapter.searchDocs({ query: 'passage', namespace: 'ns-other' });
    expect(otherRes.chunks.map((c) => c.id)).toEqual(['other#000']);

    const missingRes = await adapter.searchDocs({ query: 'passage', namespace: 'ns-missing' });
    expect(missingRes.chunks).toEqual([]);
  });
});
