import { describe, expect, it } from 'vitest';
import type { LessonDocument } from '@/lib/content/schemas';
import { CLOSEST_PASSAGES_PER_STEP, selectStepSources } from '@/lib/content/step-sources';
import type { RetrievedChunk, SearchDocsParams, SourceRef } from '@/lib/pinecone/client';

const GUIDE = 'exam-guide/ccar-f-v1.2';
const NAMESPACE = 'corpus-v9';

/** Words that no other passage has, so made-up passages never look alike by accident. */
const ownWords = (seed: string) =>
  Array.from({ length: 12 }, (_, i) => `${seed.replace(/[^a-z0-9]/gi, '')}w${i}`).join(' ');

function passage(sectionKey: string, over: Partial<RetrievedChunk> = {}): RetrievedChunk {
  const docSlug = sectionKey.split('#')[0];
  const chunkIndex = over.chunkIndex ?? 0;
  const id = `${sectionKey}#${String(chunkIndex).padStart(3, '0')}`;
  const isGuide = docSlug === GUIDE;
  return {
    id,
    score: null,
    chunkText: ownWords(id),
    headingPath: `${docSlug} > ${sectionKey.split('#')[1]}`,
    sectionKey,
    docSlug,
    sourcePortal: isGuide ? 'exam_guide' : 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.1', '1.2', '1.3', '1.4', '1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    symbols: [],
    citationUrl: `https://code.claude.com/docs/en/${docSlug}#${sectionKey.split('#')[1]}`,
    docTitle: docSlug,
    docVersion: '2026-12-23',
    chunkIndex,
    chunkCount: 1,
    ...over,
  };
}

const objective = (id: string, over: Partial<RetrievedChunk> = {}) =>
  passage(`${GUIDE}#page-5-task-statement-${id.replace('.', '')}`, {
    headingPath: `Exam Guide > Task Statement ${id}: Something`,
    ...over,
  });

const docs = (count: number) =>
  Array.from({ length: count }, (_, i) => passage(`agent-sdk/page-${i + 1}#section`));

function lesson(
  step: { pinned_source_refs?: string[]; excluded_source_refs?: string[] } = {},
  objectives = ['1.5']
): LessonDocument {
  return {
    lesson_id: 'lesson-a',
    task_statement_ids: objectives,
    teaching_beats: [
      {
        beat_id: 'beat_1',
        title: 'Internal title',
        learner: { title: 'Stop a tool call', explain: 'A **hook** can block it.' },
        ...step,
      },
    ],
  } as unknown as LessonDocument;
}

/** An index whose search returns `ranked` in that order, and which can fetch every passage. */
function index(ranked: RetrievedChunk[], others: RetrievedChunk[] = []) {
  const all = [...ranked, ...others];
  const searches: SearchDocsParams[] = [];
  return {
    searches,
    async searchDocs(params: SearchDocsParams) {
      searches.push(params);
      return { chunks: ranked.slice(0, params.topK) };
    },
    async fetchCoreLessonSources(refs: SourceRef[]) {
      return {
        chunks: all.filter((c) =>
          refs.some((r) => (r.type === 'page' ? r.docSlug === c.docSlug : r.sectionKey === c.sectionKey))
        ),
      };
    },
  };
}

async function select(doc: LessonDocument, idx: ReturnType<typeof index>) {
  const [step] = await selectStepSources([doc], NAMESPACE, idx);
  expect(step).toMatchObject({ lessonId: 'lesson-a', beatId: 'beat_1' });
  return step.sources;
}
const keys = (sources: Array<{ sectionKey: string }>) => sources.map((s) => s.sectionKey);

describe('choosing the sources of a Step', () => {
  it("takes the 14 passages closest to the Step's title and text, then the exam guide's text", async () => {
    const found = docs(20);
    const idx = index(found, [objective('1.4'), objective('1.5'), objective('1.6')]);
    const sources = await select(lesson(), idx);

    expect(CLOSEST_PASSAGES_PER_STEP).toBe(14);
    expect(keys(sources)).toEqual([...keys(found.slice(0, 14)), objective('1.5').sectionKey]);
    expect(sources.map((s) => s.rank)).toEqual(sources.map((_, i) => i + 1));
    expect(sources.map((s) => s.origin)).toEqual([...Array(14).fill('docs'), 'exam_guide']);
    expect(sources[0]).toMatchObject({
      docSlug: 'agent-sdk/page-1',
      corpusVersion: '2026-12-23',
      closestChunkId: found[0].id,
      parts: [{ chunkId: found[0].id, chunkIndex: 0, text: found[0].chunkText }],
    });
    expect(sources[0].parts[0].contentSha256).toMatch(/^[a-f0-9]{64}$/);

    // The Tutor's own search: no filters and no reranker.
    expect(idx.searches).toHaveLength(1);
    const { query, topK, ...rest } = idx.searches[0];
    expect(query).toBe('Stop a tool call\n\nA **hook** can block it.');
    expect(topK).toBeGreaterThan(14);
    expect(rest).toEqual({ namespace: NAMESPACE, mode: 'rrf2' });
  });

  it("puts each objective's text after the 14, in the Lesson's order and never twice", async () => {
    const [first, ...others] = docs(16);
    const twoParts = [1, 0].map((chunkIndex) => objective('1.5', { chunkIndex }));
    const sources = await select(
      lesson({}, ['1.5', '1.4']),
      index([first, twoParts[0], ...others], [twoParts[1], objective('1.4')])
    );
    expect(sources).toHaveLength(16);
    expect(sources[13].sectionKey).toBe('agent-sdk/page-14#section');
    expect(keys(sources.slice(14))).toEqual([objective('1.5').sectionKey, objective('1.4').sectionKey]);
    // Whole and in document order. The search named part 2, so the source card shows that one.
    expect(sources[14].parts.map((p) => p.chunkIndex)).toEqual([0, 1]);
    expect(sources[14].closestChunkId).toBe(twoParts[0].id);
  });

  it('gives several parts of a section one number, in document order', async () => {
    const part = (chunkIndex: number) => passage('agent-sdk/hooks#outputs', { chunkIndex });
    const [a, b, ...rest] = docs(20);
    const sources = await select(
      lesson(),
      index([a, part(2), b, part(0), ...rest], [objective('1.5')])
    );
    expect(keys(sources).slice(0, 3)).toEqual([a.sectionKey, 'agent-sdk/hooks#outputs', b.sectionKey]);
    expect(sources[1].parts.map((p) => p.chunkIndex)).toEqual([0, 2]);
    expect(sources[1].closestChunkId).toBe(part(2).id);
    // 14 passages, 13 numbers, and the exam guide.
    expect(sources).toHaveLength(14);
  });

  it('keeps the closer of two pages with almost the same text, and the next passage moves up', async () => {
    const found = docs(20);
    const twin = passage('agent-sdk/copy#section', {
      headingPath: 'Another title > Section',
      chunkText: `[Another title > Section]\n\n${found[0].chunkText} changed`,
    });
    const samePage = passage('agent-sdk/page-2#again', { chunkText: found[1].chunkText });
    const sources = await select(
      lesson(),
      index([found[0], twin, found[1], samePage, ...found.slice(2)], [objective('1.5')])
    );
    expect(keys(sources)).not.toContain(twin.sectionKey);
    expect(keys(sources)).toContain(samePage.sectionKey);
    expect(sources).toHaveLength(15);
  });

  it('never takes a passage that the exam guide leaves out or one without an official address', async () => {
    const leftOut = passage(`${GUIDE}#page-39-appendix`, { scopeStatus: 'out_of_scope_rule' });
    const noAddress = passage('agent-sdk/strange#section', { citationUrl: '' });
    const found = docs(20);
    const sources = await select(
      lesson(),
      index([leftOut, noAddress, ...found], [objective('1.5')])
    );
    expect(keys(sources)).toEqual([...keys(found.slice(0, 14)), objective('1.5').sectionKey]);
  });

  it('puts pinned passages first and whole, counts them toward the 14, and leaves out excluded ones', async () => {
    const pin = [0, 1].map((chunkIndex) => passage('claude-code/hooks#exit-codes', { chunkIndex }));
    const found = docs(20);
    const sources = await select(
      lesson({
        pinned_source_refs: ['agent-sdk/page-3#section', 'claude-code/hooks#exit-codes'],
        excluded_source_refs: ['agent-sdk/page-1#section'],
      }),
      index([...found, pin[1]], [pin[0], objective('1.5')])
    );
    expect(sources.slice(0, 2)).toMatchObject([
      { origin: 'pinned', sectionKey: 'agent-sdk/page-3#section' },
      { origin: 'pinned', sectionKey: 'claude-code/hooks#exit-codes', closestChunkId: pin[1].id },
    ]);
    expect(sources[1].parts).toHaveLength(2);
    // Three pinned passages leave eleven places.
    expect(keys(sources.slice(2))).toEqual([
      ...[2, ...Array.from({ length: 10 }, (_, i) => i + 4)].map((n) => `agent-sdk/page-${n}#section`),
      objective('1.5').sectionKey,
    ]);
  });

  it('does not repeat a pinned objective and drops an excluded one', async () => {
    const guide = objective('1.5');
    const pinned = await select(
      lesson({ pinned_source_refs: [guide.sectionKey] }),
      index(docs(20), [guide])
    );
    expect(pinned[0]).toMatchObject({ origin: 'pinned', sectionKey: guide.sectionKey });
    expect(pinned).toHaveLength(14);

    const excluded = await select(
      lesson({ excluded_source_refs: [guide.sectionKey] }),
      index([guide, ...docs(20)])
    );
    expect(keys(excluded)).not.toContain(guide.sectionKey);
  });

  it('deduplicates repeated task_statement_ids and shared exam-guide objective sections', async () => {
    const guide = objective('1.5');
    const sharedHeading = objective('1.5', {
      headingPath: 'Exam Guide > Task Statement 1.5 & 1.6: Combined',
    });
    const sources = await select(
      lesson({}, ['1.5', '1.5']),
      index(docs(20), [guide, sharedHeading])
    );
    expect(sources.filter((s) => s.sectionKey === guide.sectionKey)).toHaveLength(1);
    expect(sources).toHaveLength(15);
  });
});
