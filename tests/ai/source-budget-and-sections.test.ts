import { describe, expect, it } from 'vitest';
import {
  QUESTION_SOURCES_LABEL,
  officialSourcesSection,
  stepSourcesLines,
} from '@/lib/ai/prompt/sources-block';
import { createSourceBudget } from '@/lib/ai/source-budget';
import type { TurnSources } from '@/lib/ai/turn-sources';
import type { SourcePassagePart, StepSource } from '@/lib/content/step-sources';
import type { CitationRecord } from '@/lib/contracts';
import {
  groupChunksBySection,
  numberSections,
  type CitationRow,
  type CitedSection,
} from '@/lib/db/citation-sections';
import { computeChunkSha256 } from '@/lib/lesson/citations';
import type { RetrievedChunk } from '@/lib/pinecone/client';

function makePart(sectionKey: string, chunkIndex: number, text: string): SourcePassagePart {
  const [docSlug, anchor] = sectionKey.split('#');
  return {
    chunkId: `${sectionKey}#${String(chunkIndex).padStart(3, '0')}`,
    chunkIndex,
    contentSha256: computeChunkSha256(text),
    citationUrl: `https://code.claude.com/docs/en/${docSlug}#${anchor}`,
    text,
  };
}

function makeChunk(sectionKey: string, chunkIndex: number, text: string): RetrievedChunk {
  const [docSlug, anchor] = sectionKey.split('#');
  return {
    id: `${sectionKey}#${String(chunkIndex).padStart(3, '0')}`,
    score: null,
    chunkText: text,
    headingPath: `${docSlug} > ${anchor}`,
    sectionKey,
    docSlug,
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.1'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    symbols: [],
    citationUrl: `https://code.claude.com/docs/en/${docSlug}#${anchor}`,
    docTitle: `Page ${docSlug}`,
    docVersion: '2026-12-23',
    chunkIndex,
    chunkCount: 3,
  };
}

function makeCitation(
  index: number,
  sectionKey: string,
  over: Partial<CitationRecord> = {}
): CitationRecord {
  const [docSlug, anchor] = sectionKey.split('#');
  return {
    index,
    chunkId: `${sectionKey}#000`,
    docSlug,
    sectionKey,
    docTitle: `Page ${docSlug}`,
    headingPath: `${docSlug} > ${anchor}`,
    citationUrl: `https://code.claude.com/docs/en/${docSlug}#${anchor}`,
    scopeStatus: 'core',
    excerpt: `Excerpt for ${sectionKey}`,
    corpusVersion: '2026-12-23',
    sourceStage: 'preload',
    ...over,
  };
}

describe('groupChunksBySection and numberSections', () => {
  it('sorts passage_parts in ascending chunkIndex order on insert while preserving shownChunkId', () => {
    // Matches expandNeighbors order: matched chunk #002 arrives before #001 and #003.
    const c2 = makeChunk('agent-sdk/hooks#blocking', 2, 'Chunk two text.');
    const c1 = makeChunk('agent-sdk/hooks#blocking', 1, 'Chunk one text.');
    const c3 = makeChunk('agent-sdk/hooks#blocking', 3, 'Chunk three text.');

    const sections = groupChunksBySection([c2, c1, c3], '2026-12-23');
    expect(sections).toHaveLength(1);
    expect(sections[0].shownChunkId).toBe(c2.id);
    expect(sections[0].parts.map((p) => p.chunkIndex)).toEqual([1, 2, 3]);

    // Also verifies defensive sorting on insert when a caller passes unsorted CitedSection.parts directly.
    const unsorted: CitedSection = {
      ...sections[0],
      parts: [sections[0].parts[2], sections[0].parts[0], sections[0].parts[1]],
    };
    const numbered = numberSections([], [unsorted], { stage: 'search_docs', restage: [] });
    expect(numbered.indices).toEqual([1]);
    expect(numbered.rows[0].record.chunkId).toBe(c2.id);
    expect(numbered.rows[0].parts?.map((p) => p.chunkIndex)).toEqual([1, 2, 3]);
  });

  it('updates displayed chunk only when movable returns true', () => {
    const p0 = makePart('agent-sdk/hooks#outputs', 0, 'Part zero text.');
    const p1 = makePart('agent-sdk/hooks#outputs', 1, 'Part one closer text.');
    const existing: CitationRow = {
      record: makeCitation(1, 'agent-sdk/hooks#outputs', {
        chunkId: p0.chunkId,
        contentSha256: p0.contentSha256,
        excerpt: p0.text,
      }),
      parts: [p0],
      sectionIdentity: 'agent-sdk/hooks#outputs',
    };
    const incoming: CitedSection = {
      sectionKey: 'agent-sdk/hooks#outputs',
      docSlug: 'agent-sdk/hooks',
      docTitle: 'Page agent-sdk/hooks',
      headingPath: 'agent-sdk/hooks > outputs',
      corpusVersion: '2026-12-23',
      shownChunkId: p1.chunkId,
      parts: [p0, p1],
    };

    const pinned = numberSections([existing], [incoming], {
      stage: 'step_source',
      restage: [],
      movable: () => false,
    });
    expect(pinned.rows[0].record.chunkId).toBe(p0.chunkId);
    expect(pinned.rows[0].record.excerpt).toBe(p0.text);

    const moved = numberSections([existing], [incoming], {
      stage: 'step_source',
      restage: [],
      movable: () => true,
    });
    expect(moved.rows[0].record.chunkId).toBe(p1.chunkId);
    expect(moved.rows[0].record.excerpt).toBe(p1.text);
  });
});

describe('createSourceBudget', () => {
  const fill = (label: string, chars = 2_000) =>
    `${label} ${'x'.repeat(Math.max(0, chars - label.length - 1))}`;

  it('evicts multi-section Debrief passages round-robin so each section keeps its earliest parts', () => {
    const c1 = makeCitation(1, 'agent-sdk/agent-loop#stop-reasons');
    const c2 = makeCitation(2, 'agent-sdk/sessions#compaction');
    const s1Parts = Array.from({ length: 8 }, (_, i) =>
      makePart(c1.sectionKey, i, fill(`S1-${i}`, 2_000))
    );
    const s2Parts = Array.from({ length: 8 }, (_, i) =>
      makePart(c2.sectionKey, i, fill(`S2-${i}`, 2_000))
    );
    const turnSources: TurnSources = {
      citations: [c1, c2],
      changedCitations: [],
      prefixCitations: [c1, c2],
      hasFullPrefix: true,
      focusedIndices: new Set(),
      stepSources: [],
      searchCitations: [],
      passages: new Map([
        [1, s1Parts],
        [2, s2Parts],
      ]),
    };

    const kept = createSourceBudget(turnSources).current();
    // 24,000 chars fits 12 parts of 2,000 chars: 6 from each section rather than 8 + 4.
    expect(kept.prefixPassages.get(1)?.map((p) => p.chunkIndex)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(kept.prefixPassages.get(2)?.map((p) => p.chunkIndex)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('keeps focused preloaded citations and legacy excerpt-only citations ahead of unfocused sections', () => {
    const legacy = makeCitation(1, 'claude-code/hooks#legacy', { excerpt: fill('Legacy', 300) });
    const unfocused = makeCitation(2, 'agent-sdk/agent-loop#stop-reasons');
    const focused = makeCitation(3, 'agent-sdk/sessions#compaction');
    const unfocusedParts = Array.from({ length: 10 }, (_, i) =>
      makePart(unfocused.sectionKey, i, fill(`U-${i}`, 2_000))
    );
    const focusedParts = Array.from({ length: 4 }, (_, i) =>
      makePart(focused.sectionKey, i, fill(`F-${i}`, 2_000))
    );
    const turnSources: TurnSources = {
      citations: [legacy, unfocused, focused],
      changedCitations: [],
      prefixCitations: [legacy, unfocused, focused],
      hasFullPrefix: true,
      focusedIndices: new Set([3]),
      stepSources: [],
      searchCitations: [],
      passages: new Map([
        [2, unfocusedParts],
        [3, focusedParts],
      ]),
    };

    const kept = createSourceBudget(turnSources).current();
    expect(kept.prefixCitations.map((c) => c.index)).toEqual([1, 2, 3]);
    expect(kept.prefixPassages.get(3)?.map((p) => p.chunkIndex)).toEqual([0, 1, 2, 3]);
    // 300 (legacy) + 8,000 (focused) leaves 15,700 -> 7 parts (14,000 chars) of unfocused.
    expect(kept.prefixPassages.get(2)?.map((p) => p.chunkIndex)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('refuses admit() candidates that exceed 24,000 characters alongside pinned and exam_guide sources', () => {
    const makeStep = (
      rank: number,
      origin: StepSource['origin'],
      sectionKey: string,
      chars: number
    ): StepSource => {
      const part = makePart(sectionKey, 0, fill(`${origin}-${rank}`, chars));
      return {
        rank,
        origin,
        sectionKey,
        docSlug: sectionKey.split('#')[0],
        docTitle: 'Title',
        headingPath: 'Heading',
        citationUrl: part.citationUrl,
        scopeStatus: 'core',
        corpusVersion: '2026-12-23',
        closestChunkId: part.chunkId,
        parts: [part],
      };
    };

    const pinned = makeStep(1, 'pinned', 'claude-code/hooks#pin', 11_000);
    const guide = makeStep(2, 'exam_guide', 'exam-guide/ccar-f-v1.2#1-5', 11_000);
    const budget = createSourceBudget({
      citations: [],
      changedCitations: [],
      prefixCitations: [],
      hasFullPrefix: false,
      focusedIndices: new Set(),
      stepSources: [
        { index: 1, source: pinned },
        { index: 2, source: guide },
      ],
      searchCitations: [],
      passages: new Map(),
    });

    const tooBig = makePart('claude-code/mcp#huge', 0, fill('Huge', 3_000));
    const smallEnough = makePart('claude-code/mcp#fits', 0, fill('Fits', 1_500));
    const admitted = budget.admit([
      { index: 3, parts: [tooBig] },
      { index: 4, parts: [smallEnough] },
    ]);
    expect(admitted.has(3)).toBe(false);
    expect(admitted.get(4)).toEqual([smallEnough]);
  });
});

describe('officialSourcesSection and stepSourcesLines', () => {
  it('caps multi-part legacy shortTexts at 16 excerpts and renders inEachMessage / step_sources / question_sources', () => {
    const c1 = makeCitation(1, 'agent-sdk/hooks#s1', { excerpt: 'First chunk excerpt' });
    const parts = Array.from({ length: 20 }, (_, i) =>
      makePart('agent-sdk/hooks#s1', i, `Part ${i} official text`)
    );
    const legacyBlock = officialSourcesSection([c1], {
      passages: new Map([[1, parts]]),
    });
    expect(legacyBlock).toContain('First chunk excerpt');
    expect(legacyBlock).toContain('Part 15 official text');
    expect(legacyBlock).not.toContain('Part 16 official text');

    const perMessageBlock = officialSourcesSection([c1], { inEachMessage: true });
    expect(perMessageBlock).toContain('step_sources');
    expect(perMessageBlock).not.toContain('First chunk excerpt');

    const source: StepSource = {
      rank: 1,
      origin: 'docs',
      sectionKey: 'agent-sdk/hooks#s1',
      docSlug: 'agent-sdk/hooks',
      docTitle: 'Hooks',
      headingPath: 'Hooks > Blocking',
      citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#s1',
      scopeStatus: 'core',
      corpusVersion: '2026-12-23',
      closestChunkId: parts[0].chunkId,
      parts: [parts[0]],
    };
    expect(stepSourcesLines([{ index: 1, source }]).join('\n')).toMatch(/^step_sources:\n<official_source index="1">/);
    expect(stepSourcesLines([{ index: 1, source }], QUESTION_SOURCES_LABEL).join('\n')).toMatch(
      /^question_sources:\n<official_source index="1">/
    );
  });
});
