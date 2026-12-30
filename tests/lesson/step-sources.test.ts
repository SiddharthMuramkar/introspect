import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WidgetAssetDocument } from '@/lib/content/schemas';
import type { CitationRecord, PersistedSurfaceDTO } from '@/lib/contracts';
import { LessonSourcesStrip } from '@/components/lesson/LessonSourcesStrip';
import { SOURCE_CARD_ID } from '@/components/lesson/SourceCard';
import { partitionStepSources } from '@/lib/lesson/step-sources';
import { resolveAssetCitationIndices } from '@/lib/lesson/step-widgets';

function makeCitation(overrides: Partial<CitationRecord> & { index: number }): CitationRecord {
  const docSlug = overrides.docSlug ?? `agent-sdk/doc-${overrides.index}`;
  const sectionKey = overrides.sectionKey ?? `${docSlug}#overview`;
  return {
    index: overrides.index,
    chunkId: overrides.chunkId ?? `${sectionKey}#000`,
    docSlug,
    sectionKey,
    docTitle: overrides.docTitle ?? `Doc ${overrides.index}`,
    headingPath: overrides.headingPath ?? `Docs > Doc ${overrides.index}`,
    citationUrl:
      overrides.citationUrl ?? `https://code.claude.com/docs/en/${docSlug}`,
    scopeStatus: overrides.scopeStatus ?? 'in_scope',
    excerpt: overrides.excerpt ?? `Verified excerpt for ${docSlug}.`,
    sourceStage: overrides.sourceStage ?? 'preload',
  };
}

function makeDiagramAsset(
  sourceRefs: WidgetAssetDocument['source_refs']
): WidgetAssetDocument {
  return {
    asset_id: 'asset_d1_t1_l1_loop_arch',
    lesson_id: 'topic-1-1-lesson-1',
    widget_kind: 'architecture_diagram',
    title: 'Model-Driven Agentic Loop Control Flow',
    layout: 'dag_tb',
    task_statement_ids: ['1.1'],
    source_refs: sourceRefs,
    nodes: [
      { id: 'user_goal', label: 'User Request', role: 'user' },
      { id: 'loop_harness', label: 'Agentic Loop Harness', role: 'agent' },
    ],
    edges: [
      {
        from: 'user_goal',
        to: 'loop_harness',
        label: 'Append user prompt',
        kind: 'data',
      },
    ],
  };
}

describe('resolveAssetCitationIndices (#99)', () => {
  it('picks one primary citation index per distinct matched docSlug in source_refs order even when earlier docs have multiple chunks', () => {
    const citations: CitationRecord[] = [
      makeCitation({
        index: 1,
        docSlug: 'agent-sdk/agent-loop',
        sectionKey: 'agent-sdk/agent-loop#overview',
        docTitle: 'Agent loop',
      }),
      makeCitation({
        index: 2,
        docSlug: 'agent-sdk/agent-loop',
        sectionKey: 'agent-sdk/agent-loop#turns',
        docTitle: 'Agent loop',
      }),
      makeCitation({
        index: 3,
        docSlug: 'platform/handling-stop-reasons',
        sectionKey: 'platform/handling-stop-reasons#values',
        docTitle: 'Handling stop reasons',
        citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
      }),
      makeCitation({
        index: 4,
        docSlug: 'platform/handling-stop-reasons',
        sectionKey: 'platform/handling-stop-reasons#truncation',
        docTitle: 'Handling stop reasons',
        citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
      }),
      makeCitation({
        index: 5,
        docSlug: 'platform/handle-tool-calls',
        sectionKey: 'platform/handle-tool-calls#tool-results',
        docTitle: 'Handle tool calls',
        citationUrl: 'https://platform.claude.com/docs/en/agents-and-tools/tool-use/implement-tool-use',
      }),
      makeCitation({
        index: 6,
        docSlug: 'agent-sdk/overview',
        sectionKey: 'agent-sdk/overview#intro',
        docTitle: 'Agent SDK overview',
      }),
    ];

    const asset = makeDiagramAsset([
      { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
      {
        ref_type: 'section_key',
        ref_value: 'platform/handling-stop-reasons#truncation',
        scope_constraint: 'standard',
      },
      {
        ref_type: 'doc_slug',
        ref_value: 'platform/handle-tool-calls',
        scope_constraint: 'standard',
      },
      {
        ref_type: 'doc_slug',
        ref_value: 'agent-sdk/agent-loop',
        scope_constraint: 'standard',
      },
    ]);

    expect(resolveAssetCitationIndices(asset, citations)).toEqual([1, 4, 5]);
  });

  it('includes all 6 distinct cited docs without a 4-item cutoff', () => {
    const slugs = [
      'agent-sdk/agent-loop',
      'platform/handling-stop-reasons',
      'platform/handle-tool-calls',
      'agent-sdk/overview',
      'agent-sdk/hooks',
      'anthropic-research/building-effective-agents',
    ];
    const citations = slugs.flatMap((slug, idx) => [
      makeCitation({
        index: idx * 2 + 1,
        docSlug: slug,
        sectionKey: `${slug}#part-1`,
        docTitle: `Title ${idx + 1}`,
      }),
      makeCitation({
        index: idx * 2 + 2,
        docSlug: slug,
        sectionKey: `${slug}#part-2`,
        docTitle: `Title ${idx + 1}`,
      }),
    ]);

    const asset = makeDiagramAsset(
      slugs.map((slug) => ({
        ref_type: 'doc_slug' as const,
        ref_value: slug,
        scope_constraint: 'standard' as const,
      }))
    );

    expect(resolveAssetCitationIndices(asset, citations)).toEqual([1, 3, 5, 7, 9, 11]);
  });

  it('returns [] when asset.source_refs is empty or matches 0 citations (no citations.slice(0, 2) fallback)', () => {
    const citations = [
      makeCitation({ index: 1, docSlug: 'agent-sdk/agent-loop', docTitle: 'Agent loop' }),
      makeCitation({
        index: 2,
        docSlug: 'platform/handling-stop-reasons',
        docTitle: 'Handling stop reasons',
      }),
      makeCitation({
        index: 3,
        docSlug: 'platform/handle-tool-calls',
        docTitle: 'Handle tool calls',
      }),
    ];

    const unmatchedAsset = makeDiagramAsset([
      { ref_type: 'doc_slug', ref_value: 'agent-sdk/subagents', scope_constraint: 'standard' },
    ]);
    expect(resolveAssetCitationIndices(unmatchedAsset, citations)).toEqual([]);

    const emptyRefsAsset = makeDiagramAsset([]);
    expect(resolveAssetCitationIndices(emptyRefsAsset, citations)).toEqual([]);
  });

  it('skips step_source citations even when their sectionKey matches asset.source_refs', () => {
    const citations = [
      makeCitation({
        index: 1,
        docSlug: 'agent-sdk/agent-loop',
        sectionKey: 'agent-sdk/agent-loop#overview',
        docTitle: 'Agent loop',
        sourceStage: 'step_source',
      }),
      makeCitation({
        index: 2,
        docSlug: 'agent-sdk/agent-loop',
        sectionKey: 'agent-sdk/agent-loop#turns',
        docTitle: 'Agent loop',
        sourceStage: 'preload',
      }),
      makeCitation({
        index: 3,
        docSlug: 'platform/handling-stop-reasons',
        sectionKey: 'platform/handling-stop-reasons#truncation',
        docTitle: 'Handling stop reasons',
        sourceStage: 'step_source',
      }),
    ];

    const asset = makeDiagramAsset([
      {
        ref_type: 'section_key',
        ref_value: 'agent-sdk/agent-loop#overview',
        scope_constraint: 'standard',
      },
      {
        ref_type: 'doc_slug',
        ref_value: 'agent-sdk/agent-loop',
        scope_constraint: 'standard',
      },
      {
        ref_type: 'section_key',
        ref_value: 'platform/handling-stop-reasons#truncation',
        scope_constraint: 'standard',
      },
    ]);

    expect(resolveAssetCitationIndices(asset, citations)).toEqual([2]);
  });
});

function makeSurface(
  surfaceId: string,
  state?: Record<string, unknown>,
  dataModelState?: Record<string, unknown>
): PersistedSurfaceDTO {
  return {
    surfaceId,
    placement: 'stage',
    widgetKind: 'architecture_diagram',
    catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
    title: 'Model-Driven Agentic Loop Control Flow',
    revision: 1,
    ...(state !== undefined ? { state } : {}),
    createSurfaceMessage: {
      version: '1.0',
      createSurface: {
        surfaceId,
        catalogId: 'https://introspect.app/catalogs/ccaf/v1/catalog.json',
        components: [],
        dataModel: dataModelState ? { architectureDiagram: dataModelState } : {},
      },
    },
  };
}

function makeLesson111Citations(): CitationRecord[] {
  return [
    makeCitation({
      index: 1,
      docSlug: 'agent-sdk/agent-loop',
      sectionKey: 'agent-sdk/agent-loop#overview',
      docTitle: 'Agent loop',
      citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
    }),
    makeCitation({
      index: 2,
      docSlug: 'agent-sdk/agent-loop',
      sectionKey: 'agent-sdk/agent-loop#turns',
      docTitle: 'Agent loop',
      citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop#turns',
    }),
    makeCitation({
      index: 3,
      docSlug: 'platform/handling-stop-reasons',
      sectionKey: 'platform/handling-stop-reasons#values',
      docTitle: 'Handling stop reasons',
      citationUrl:
        'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
    }),
    makeCitation({
      index: 4,
      docSlug: 'platform/handle-tool-calls',
      sectionKey: 'platform/handle-tool-calls#results',
      docTitle: 'Handle tool calls',
      citationUrl:
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/implement-tool-use',
    }),
    makeCitation({
      index: 5,
      docSlug: 'agent-sdk/overview',
      sectionKey: 'agent-sdk/overview#intro',
      docTitle: 'Agent SDK overview',
      citationUrl: 'https://code.claude.com/docs/en/agent-sdk/overview',
    }),
    makeCitation({
      index: 6,
      docSlug: 'anthropic-research/building-effective-agents',
      sectionKey: 'anthropic-research/building-effective-agents#workflows',
      docTitle: 'Building effective agents',
      citationUrl: 'https://www.anthropic.com/research/building-effective-agents',
    }),
  ];
}

describe('partitionStepSources (#99)', () => {
  it('Lesson 1.1.1 Step 1: splits 5 unique lesson sources into 3 widget-cited visibleSources and 2 foldedSources with zero duplicates', () => {
    const citations = makeLesson111Citations();
    // Diagram cites chunk #2 of agent-loop plus stop-reasons (#3) and tool-calls (#4)
    const diagramSurface = makeSurface('stage_asset_d1_t1_l1_loop_arch', {
      citations: [2, 3, 4],
    });

    const result = partitionStepSources(citations, [diagramSurface]);

    expect(result.visibleSources.map((c) => c.docSlug)).toEqual([
      'agent-sdk/agent-loop',
      'platform/handling-stop-reasons',
      'platform/handle-tool-calls',
    ]);
    // Keeps the specific cited chunk index (#2) and does not duplicate chunk #1 into foldedSources
    expect(result.visibleSources.map((c) => c.index)).toEqual([2, 3, 4]);
    expect(result.foldedSources.map((c) => c.docSlug)).toEqual([
      'agent-sdk/overview',
      'anthropic-research/building-effective-agents',
    ]);
    expect(result.foldedSources.map((c) => c.index)).toEqual([5, 6]);
  });

  it('falls back to showing all unique lesson sources in visibleSources with empty foldedSources when a widget cites nothing', () => {
    const citations = makeLesson111Citations();

    const emptyWidgetCitations = partitionStepSources(citations, [
      makeSurface('stage_uncited', { citations: [] }),
    ]);
    expect(emptyWidgetCitations.visibleSources.map((c) => c.docSlug)).toEqual([
      'agent-sdk/agent-loop',
      'platform/handling-stop-reasons',
      'platform/handle-tool-calls',
      'agent-sdk/overview',
      'anthropic-research/building-effective-agents',
    ]);
    expect(emptyWidgetCitations.foldedSources).toEqual([]);

    const noSurfaces = partitionStepSources(citations, []);
    expect(noSurfaces.visibleSources).toHaveLength(5);
    expect(noSurfaces.foldedSources).toEqual([]);
  });

  it('returns empty foldedSources when the widget already cites every lesson source', () => {
    const citations = makeLesson111Citations();
    const allCitedSurface = makeSurface('stage_all_cited', {
      citations: [1, 3, 4, 5, 6],
    });

    const result = partitionStepSources(citations, [allCitedSurface]);

    expect(result.visibleSources.map((c) => c.docSlug)).toEqual([
      'agent-sdk/agent-loop',
      'platform/handling-stop-reasons',
      'platform/handle-tool-calls',
      'agent-sdk/overview',
      'anthropic-research/building-effective-agents',
    ]);
    expect(result.foldedSources).toEqual([]);
  });

  it('filters out unverified and site-wide authored-content-forbidden URLs from both visibleSources and foldedSources', () => {
    const citations: CitationRecord[] = [
      makeCitation({
        index: 1,
        docSlug: 'agent-sdk/agent-loop',
        docTitle: 'Agent loop',
        citationUrl: 'https://code.claude.com/docs/en/agent-sdk/agent-loop',
      }),
      makeCitation({
        index: 2,
        docSlug: 'evil/unverified',
        docTitle: 'Untrusted blog',
        citationUrl: 'https://evil.example.com/blog/agent-loop',
      }),
      makeCitation({
        index: 3,
        docSlug: 'content/lessons/secret',
        docTitle: 'Authored lesson leak',
        citationUrl: 'https://code.claude.com/docs/en/content/lessons/secret.yaml',
      }),
      makeCitation({
        index: 4,
        docSlug: 'platform/handling-stop-reasons',
        docTitle: 'Handling stop reasons',
        citationUrl:
          'https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons',
      }),
    ];

    const surface = makeSurface('stage_mixed', {
      citations: [
        1,
        2,
        3,
        {
          index: 99,
          docSlug: 'evil/inline',
          docTitle: 'Evil Inline',
          citationUrl: 'https://phish.example.org/docs',
        },
      ],
    });

    const result = partitionStepSources(citations, [surface]);

    expect(result.visibleSources.map((c) => c.docSlug)).toEqual(['agent-sdk/agent-loop']);
    expect(result.foldedSources.map((c) => c.docSlug)).toEqual([
      'platform/handling-stop-reasons',
    ]);
  });

  it('extracts citations from state.citationIndices, structured state.citations objects, and createSurfaceMessage dataModel fallback', () => {
    const citations = makeLesson111Citations();

    const byCitationIndices = makeSurface('stage_indices', {
      citationIndices: [4],
    });
    const byObjectCitations = makeSurface('stage_objects', {
      citations: [
        { docSlug: 'PLATFORM/HANDLING-STOP-REASONS' },
        {
          index: 77,
          docSlug: 'modelcontextprotocol/tools',
          docTitle: 'MCP tools',
          citationUrl: 'https://modelcontextprotocol.io/docs/concepts/tools',
        },
      ],
    });
    const byDataModelFallback = makeSurface('stage_dm_fallback', undefined, {
      citations: [1],
    });

    const result = partitionStepSources(citations, [
      byCitationIndices,
      byObjectCitations,
      byDataModelFallback,
    ]);

    expect(result.visibleSources.map((c) => c.docSlug)).toEqual([
      'platform/handle-tool-calls',
      'platform/handling-stop-reasons',
      'modelcontextprotocol/tools',
      'agent-sdk/agent-loop',
    ]);
    expect(result.foldedSources.map((c) => c.docSlug)).toEqual([
      'agent-sdk/overview',
      'anthropic-research/building-effective-agents',
    ]);
  });
});

function countMatches(html: string, pattern: RegExp): number {
  return (html.match(pattern) ?? []).length;
}

type ReactElementLike = React.ReactElement<Record<string, unknown>>;

function findElementsInTree(
  node: React.ReactNode,
  predicate: (el: ReactElementLike) => boolean
): ReactElementLike[] {
  const results: ReactElementLike[] = [];
  const visit = (current: React.ReactNode) => {
    if (current == null || typeof current === 'boolean' || typeof current === 'string' || typeof current === 'number') {
      return;
    }
    if (Array.isArray(current)) {
      for (const item of current) visit(item);
      return;
    }
    if (React.isValidElement(current)) {
      const el = current as ReactElementLike;
      if (predicate(el)) {
        results.push(el);
      }
      visit(el.props.children as React.ReactNode);
    }
  };
  visit(node);
  return results;
}

describe('LessonSourcesStrip (#99)', () => {
  afterEach(() => {
    vi.doUnmock('react');
    vi.resetModules();
  });

  it('returns null when both visibleSources and foldedSources are empty', () => {
    const html = renderToStaticMarkup(
      React.createElement(LessonSourcesStrip, {
        stepKey: 'beat_empty',
        visibleSources: [],
        foldedSources: [],
        onOpenCitation: () => {},
      })
    );
    expect(html).toBe('');
  });

  it('Lesson 1.1.1 Step 1: renders 3 visible links + collapsed toggle by default, and all 5 links + "Show fewer" when expanded', () => {
    const citations = makeLesson111Citations();
    const diagramSurface = makeSurface('stage_asset_d1_t1_l1_loop_arch', {
      citations: [1, 3, 4],
    });
    const { visibleSources, foldedSources } = partitionStepSources(citations, [
      diagramSurface,
    ]);

    // Closed HTML
    const closedHtml = renderToStaticMarkup(
      React.createElement(LessonSourcesStrip, {
        stepKey: 'beat_1_loop_structure',
        visibleSources,
        foldedSources,
        onOpenCitation: () => {},
      })
    );

    expect(closedHtml).toContain('aria-label="Step sources"');
    expect(closedHtml).toContain('data-testid="lesson-sources"');
    expect(closedHtml).toContain('Sources:');
    expect(countMatches(closedHtml, /data-testid="lesson-source-link"/g)).toBe(3);
    expect(countMatches(closedHtml, new RegExp(`popovertarget="${SOURCE_CARD_ID}"`, 'gi'))).toBe(3);
    expect(closedHtml).toContain('Agent loop');
    expect(closedHtml).toContain('Handling stop reasons');
    expect(closedHtml).toContain('Handle tool calls');
    expect(closedHtml).not.toContain('Agent SDK overview');
    expect(closedHtml).not.toContain('Building effective agents');
    expect(closedHtml).not.toContain('data-testid="lesson-sources-more-list"');

    const closedToggleMatch = closedHtml.match(
      /<button[^>]*data-testid="lesson-sources-more-toggle"[^>]*>([\s\S]*?)<\/button>/
    );
    expect(closedToggleMatch).not.toBeNull();
    expect(closedToggleMatch![0]).toContain('aria-expanded="false"');
    expect(closedToggleMatch![0]).not.toMatch(/aria-controls=/);
    expect(closedToggleMatch![1].trim()).toBe('2 more from this lesson');

    // Uses existing tokens only (no raw hex or off-palette Tailwind utilities) and wraps cleanly
    expect(closedHtml).toContain('flex-wrap');
    expect(closedHtml).not.toMatch(/#[0-9a-f]{3,8}/i);
    expect(closedHtml).not.toMatch(/\b(?:text|bg|border)-(?:blue|slate|gray|zinc|amber|emerald|red)-/);

    // Expanded HTML
    const expandedHtml = renderToStaticMarkup(
      React.createElement(LessonSourcesStrip, {
        stepKey: 'beat_1_loop_structure',
        visibleSources,
        foldedSources,
        onOpenCitation: () => {},
        initialExpanded: true,
      })
    );

    expect(countMatches(expandedHtml, /data-testid="lesson-source-link"/g)).toBe(5);
    expect(countMatches(expandedHtml, new RegExp(`popovertarget="${SOURCE_CARD_ID}"`, 'gi'))).toBe(5);
    expect(expandedHtml).toContain('Agent SDK overview');
    expect(expandedHtml).toContain('Building effective agents');
    expect(expandedHtml).toContain('data-testid="lesson-sources-more-list"');
    expect(expandedHtml).toContain('data-doc-slug="agent-sdk/overview"');
    expect(expandedHtml).toContain('data-citation-index="5"');
    expect(expandedHtml).toContain('data-doc-slug="anthropic-research/building-effective-agents"');
    expect(expandedHtml).toContain('data-citation-index="6"');

    const expandedToggleMatch = expandedHtml.match(
      /<button[^>]*data-testid="lesson-sources-more-toggle"[^>]*>([\s\S]*?)<\/button>/
    );
    expect(expandedToggleMatch).not.toBeNull();
    expect(expandedToggleMatch![0]).toContain('aria-expanded="true"');
    expect(expandedToggleMatch![1].trim()).toBe('Show fewer');

    // aria-controls on toggle matches id on lesson-sources-more-list
    const controlsMatch = expandedToggleMatch![0].match(/aria-controls="([^"]+)"/);
    expect(controlsMatch).not.toBeNull();
    expect(expandedHtml).toContain(
      `id="${controlsMatch![1]}" data-testid="lesson-sources-more-list"`
    );
  });

  it('renders all sources with NO toggle button when a widget cites nothing or already cites every lesson source', () => {
    const citations = makeLesson111Citations();

    // Widget cites nothing
    const uncited = partitionStepSources(citations, [
      makeSurface('stage_uncited', { citations: [] }),
    ]);
    const uncitedHtml = renderToStaticMarkup(
      React.createElement(LessonSourcesStrip, {
        stepKey: 'beat_uncited',
        visibleSources: uncited.visibleSources,
        foldedSources: uncited.foldedSources,
        onOpenCitation: () => {},
      })
    );
    expect(countMatches(uncitedHtml, /data-testid="lesson-source-link"/g)).toBe(5);
    expect(uncitedHtml).not.toContain('data-testid="lesson-sources-more-toggle"');
    expect(uncitedHtml).not.toContain('data-testid="lesson-sources-more-list"');

    // Widget already cites every lesson source
    const allCited = partitionStepSources(citations, [
      makeSurface('stage_all', { citations: [1, 3, 4, 5, 6] }),
    ]);
    const allCitedHtml = renderToStaticMarkup(
      React.createElement(LessonSourcesStrip, {
        stepKey: 'beat_all_cited',
        visibleSources: allCited.visibleSources,
        foldedSources: allCited.foldedSources,
        onOpenCitation: () => {},
      })
    );
    expect(countMatches(allCitedHtml, /data-testid="lesson-source-link"/g)).toBe(5);
    expect(allCitedHtml).not.toContain('data-testid="lesson-sources-more-toggle"');
  });

  it('toggles folded sources interactively, opens SourceCard handler on folded links, and resets to collapsed when stepKey changes', async () => {
    const stateSlots: unknown[] = [];
    let cursor = 0;

    const actualReact = await vi.importActual<typeof import('react')>('react');
    const useStateMock = <T,>(
      initial: T | (() => T)
    ): [T, React.Dispatch<React.SetStateAction<T>>] => {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
      }
      const setState: React.Dispatch<React.SetStateAction<T>> = (update) => {
        const prev = stateSlots[idx] as T;
        stateSlots[idx] =
          typeof update === 'function' ? (update as (p: T) => T)(prev) : update;
      };
      return [stateSlots[idx] as T, setState];
    };

    vi.resetModules();
    vi.doMock('react', () => ({
      ...actualReact,
      default: actualReact,
      useState: useStateMock,
      useId: () => 'step-sources-test-id',
    }));

    const { LessonSourcesStrip: InteractiveStrip } = await import(
      '@/components/lesson/LessonSourcesStrip'
    );

    const citations = makeLesson111Citations();
    const { visibleSources, foldedSources } = partitionStepSources(citations, [
      makeSurface('stage_asset_d1_t1_l1_loop_arch', { citations: [1, 3, 4] }),
    ]);
    const openedCalls: Array<{ index: number; el: HTMLElement }> = [];
    const onOpenCitation = (index: number, el: HTMLElement) => {
      openedCalls.push({ index, el });
    };

    const renderWithKey = (stepKey: string) => {
      cursor = 0;
      return InteractiveStrip({
        stepKey,
        visibleSources,
        foldedSources,
        onOpenCitation,
      });
    };

    // 1. Starts collapsed on step 1
    let tree = renderWithKey('beat_1_loop_structure');
    let links = findElementsInTree(
      tree,
      (el) => el.type === 'button' && el.props['data-testid'] === 'lesson-source-link'
    );
    expect(links).toHaveLength(3);
    let toggle = findElementsInTree(
      tree,
      (el) => el.type === 'button' && el.props['data-testid'] === 'lesson-sources-more-toggle'
    )[0];
    expect(toggle.props['aria-expanded']).toBe(false);

    // 2. Click toggle -> expands to all 5 links
    (toggle.props.onClick as () => void)();
    tree = renderWithKey('beat_1_loop_structure');
    links = findElementsInTree(
      tree,
      (el) => el.type === 'button' && el.props['data-testid'] === 'lesson-source-link'
    );
    expect(links).toHaveLength(5);
    toggle = findElementsInTree(
      tree,
      (el) => el.type === 'button' && el.props['data-testid'] === 'lesson-sources-more-toggle'
    )[0];
    expect(toggle.props['aria-expanded']).toBe(true);

    // 3. Clicking a folded link calls onOpenCitation with its exact index and trigger element
    const foldedOverviewLink = links.find(
      (el) => el.props['data-doc-slug'] === 'agent-sdk/overview'
    )!;
    const fakeEl = { tagName: 'BUTTON' } as unknown as HTMLElement;
    (foldedOverviewLink.props.onClick as (e: { currentTarget: HTMLElement }) => void)({
      currentTarget: fakeEl,
    });
    expect(openedCalls).toEqual([{ index: 5, el: fakeEl }]);

    // 4. Changing stepKey resets expanded -> false immediately
    tree = renderWithKey('beat_2_stop_reason_branching');
    links = findElementsInTree(
      tree,
      (el) => el.type === 'button' && el.props['data-testid'] === 'lesson-source-link'
    );
    expect(links).toHaveLength(3);
    toggle = findElementsInTree(
      tree,
      (el) => el.type === 'button' && el.props['data-testid'] === 'lesson-sources-more-toggle'
    )[0];
    expect(toggle.props['aria-expanded']).toBe(false);

    // 5. Navigating back to step 1 stays collapsed
    tree = renderWithKey('beat_1_loop_structure');
    toggle = findElementsInTree(
      tree,
      (el) => el.type === 'button' && el.props['data-testid'] === 'lesson-sources-more-toggle'
    )[0];
    expect(toggle.props['aria-expanded']).toBe(false);
  });
});
