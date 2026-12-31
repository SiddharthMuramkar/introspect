import { describe, expect, it } from 'vitest';
import { getExamContract } from '@/lib/content/exam-contracts';
import {
  CCDV_F_EXAM_GUIDE_PDF_URL,
  DEMO_F_EXAM_GUIDE_PDF_URL,
} from '@/lib/content/exam-url-policy';
import type { LessonDocument } from '@/lib/content/schemas';
import { CLOSEST_PASSAGES_PER_STEP, selectStepSources } from '@/lib/content/step-sources';
import type { RetrievedChunk, SearchDocsParams, SourceRef } from '@/lib/pinecone/client';
import {
  CURATED_CORPUS_MANIFEST,
  EXAM_GUIDE_V1_2_PDF_URL,
} from '@/lib/pinecone/corpus-manifest';

const GUIDE = 'exam-guide/ccar-f-v1.2';
const NAMESPACE = 'corpus-v9';
const NON_GUIDE_MANIFEST = CURATED_CORPUS_MANIFEST.filter((e) => e.kind !== 'exam_guide_pdf');
const MANIFEST_BY_SLUG = new Map(CURATED_CORPUS_MANIFEST.map((e) => [e.docSlug, e]));

/** Words that no other passage has, so made-up passages never look alike by accident. */
const ownWords = (seed: string) =>
  Array.from({ length: 12 }, (_, i) => `${seed.replace(/[^a-z0-9]/gi, '')}w${i}`).join(' ');

function passage(sectionKey: string, over: Partial<RetrievedChunk> = {}): RetrievedChunk {
  const docSlug = sectionKey.split('#')[0];
  const anchor = sectionKey.split('#')[1] ?? 'section';
  const chunkIndex = over.chunkIndex ?? 0;
  const id = `${sectionKey}#${String(chunkIndex).padStart(3, '0')}`;
  const isGuide = docSlug === GUIDE;
  const manifestEntry = MANIFEST_BY_SLUG.get(docSlug);
  const defaultCitationUrl = isGuide
    ? `${EXAM_GUIDE_V1_2_PDF_URL}#page=5`
    : manifestEntry
      ? `${manifestEntry.canonicalUrl}#${anchor}`
      : `https://code.claude.com/docs/en/${docSlug}#${anchor}`;
  return {
    id,
    score: null,
    chunkText: ownWords(id),
    headingPath: `${docSlug} > ${anchor}`,
    sectionKey,
    docSlug,
    sourcePortal: manifestEntry?.sourcePortal ?? (isGuide ? 'exam_guide' : 'code_docs'),
    examDomains: manifestEntry?.examDomains ?? ['d1'],
    taskStatements: manifestEntry?.taskStatements ?? ['1.1', '1.2', '1.3', '1.4', '1.5'],
    productArea: manifestEntry?.productArea ?? 'agent-sdk',
    scopeStatus: manifestEntry?.scopeStatus ?? 'core',
    symbols: [],
    citationUrl: defaultCitationUrl,
    docTitle: manifestEntry?.docTitle ?? docSlug,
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
  Array.from({ length: count }, (_, i) => {
    const entry = NON_GUIDE_MANIFEST[i];
    if (!entry) {
      throw new Error(`Not enough non-guide manifest entries for index ${i}`);
    }
    return passage(`${entry.docSlug}#section`);
  });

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
      docSlug: found[0].docSlug,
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
    expect(sources[13].sectionKey).toBe(others[12].sectionKey);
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
    const twinDoc = NON_GUIDE_MANIFEST[25];
    const twin = passage(`${twinDoc.docSlug}#copy`, {
      headingPath: 'Another title > Section',
      chunkText: `[Another title > Section]\n\n${found[0].chunkText} changed`,
    });
    const samePage = passage(`${found[1].docSlug}#again`, { chunkText: found[1].chunkText });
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
    const noAddress = passage('agent-sdk/hooks#strange', { citationUrl: '' });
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
        pinned_source_refs: [found[2].sectionKey, 'claude-code/hooks#exit-codes'],
        excluded_source_refs: [found[0].sectionKey],
      }),
      index([...found, pin[1]], [pin[0], objective('1.5')])
    );
    expect(sources.slice(0, 2)).toMatchObject([
      { origin: 'pinned', sectionKey: found[2].sectionKey },
      { origin: 'pinned', sectionKey: 'claude-code/hooks#exit-codes', closestChunkId: pin[1].id },
    ]);
    expect(sources[1].parts).toHaveLength(2);
    // Three pinned passages leave eleven places.
    expect(keys(sources.slice(2))).toEqual([
      found[1].sectionKey,
      ...found.slice(3, 13).map((d) => d.sectionKey),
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

  it('#211: enforces Part 2 Indexed-corpus URL policy, never counts any guide as docs, supports non-ccar-f contracts, and rejects blank/missing namespaces', async () => {
    // 1. Blank/whitespace namespace throws everywhere (including ccar-f)
    await expect(selectStepSources([lesson()], '', index(docs(5)))).rejects.toThrow(
      /namespace/i
    );
    await expect(selectStepSources([lesson()], '   ', index(docs(5)))).rejects.toThrow(
      /namespace/i
    );
    // Missing namespace throws for non-ccar-f
    await expect(
      selectStepSources([lesson()], undefined as unknown as string, index(docs(5)), {
        examCode: 'demo-f',
      })
    ).rejects.toThrow(/namespace/i);

    // 2. Zero guides (neither own guide nor another exam's guide) ever count as origin: 'docs',
    //    and unmanifested / linkOnly / cross-exam URLs are rejected by Part 2 Indexed-corpus policy
    const ownNonObjectiveGuide = passage(`${GUIDE}#page-4-exam-details`, {
      headingPath: 'Exam Guide > 4. Exam Details',
      citationUrl: `${EXAM_GUIDE_V1_2_PDF_URL}#page=4`,
    });
    const otherGuide = passage('exam-guide/ccdv-f-v1.1#page-5-domain-1', {
      sourcePortal: 'exam_guide',
      productArea: 'exam-guide',
      citationUrl: `${CCDV_F_EXAM_GUIDE_PDF_URL}#page=5`,
    });
    const unmanifestedUrlChunk = passage('platform/claude-in-amazon-bedrock#overview', {
      sourcePortal: 'platform_docs',
      productArea: 'anthropic-api',
      citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/claude-in-amazon-bedrock',
    });
    const linkOnlyChunk = passage('google-sre/service-level-objectives#intro', {
      sourcePortal: 'google_sre',
      productArea: 'reliability-resilience',
      citationUrl: 'https://sre.google/sre-book/service-level-objectives/',
    });
    const validDocs = docs(4);
    const selectedCcarf = await select(
      lesson(),
      index(
        [ownNonObjectiveGuide, otherGuide, unmanifestedUrlChunk, linkOnlyChunk, ...validDocs],
        [objective('1.5')]
      )
    );
    const docsEntries = selectedCcarf.filter((s) => s.origin === 'docs');
    expect(docsEntries.map((s) => s.sectionKey)).toEqual(validDocs.map((d) => d.sectionKey));
    expect(docsEntries.some((s) => s.docSlug.startsWith('exam-guide/'))).toBe(false);

    // 3. Non-ccar-f exam (`demo-f`) resolves contract guide slug, matches guide chunks by
    //    taskStatements metadata, forwards examCode to searchDocs, and blocks ccar-f guide/docs
    const demoContract = getExamContract('demo-f', '1.0');
    const demoGuideChunk = passage('exam-guide/demo-f-v1.0#page-6-messages-api', {
      sourcePortal: 'exam_guide',
      productArea: 'exam-guide',
      examDomains: ['demof-d1'],
      taskStatements: ['demof-ts-1'],
      headingPath: 'Demo Guide > Domain 1 > Messages API requests',
      citationUrl: `${DEMO_F_EXAM_GUIDE_PDF_URL}#page=6`,
      docTitle: demoContract.corpusManifest.find((d) => d.docSlug === demoContract.guide.docSlug)!
        .docTitle,
    });
    const demoDocsChunk = passage('platform/handle-tool-calls#errors', {
      sourcePortal: 'platform_docs',
      productArea: 'anthropic-api',
      examDomains: ['demof-d1'],
      taskStatements: ['demof-ts-1'],
      citationUrl:
        'https://platform.claude.com/docs/en/agents-and-tools/tool-use/handle-tool-calls#errors',
    });
    const ccarfOnlyDoc = passage('claude-code/hooks#pretooluse', {
      sourcePortal: 'code_docs',
      productArea: 'claude-code',
      citationUrl: 'https://code.claude.com/docs/en/hooks#pretooluse',
    });
    const demoIdx = index([demoGuideChunk, ccarfOnlyDoc, demoDocsChunk], [demoGuideChunk]);
    const [demoStep] = await selectStepSources(
      [lesson({ pinned_source_refs: [`${GUIDE}#page-5-task-statement-15`] }, ['demof-ts-1'])],
      'demo-f-ns-v1',
      demoIdx,
      { examCode: 'demo-f', guideVersion: '1.0' }
    );
    expect(demoIdx.searches[0].examCode).toBe('demo-f');
    expect(demoStep.sources.map((s) => ({ origin: s.origin, docSlug: s.docSlug }))).toEqual([
      { origin: 'docs', docSlug: 'platform/handle-tool-calls' },
      { origin: 'exam_guide', docSlug: 'exam-guide/demo-f-v1.0' },
    ]);
  });
});
