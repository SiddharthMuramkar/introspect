import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { RetrievedChunk, SourceRef } from '@/lib/pinecone/client';
import { CURATED_CORPUS_MANIFEST, EXAM_GUIDE_V1_2_PDF_URL } from '@/lib/pinecone/corpus-manifest';
import { resetAllTestAdapters, setLithosAdapter, type PineconeTestAdapter } from '@/lib/testing/adapters';
import { collect } from '../../scripts/beginner/collect';
import { guardOutgoing } from '../../scripts/beginner/outgoing-guard';
import { planVisits } from '../../scripts/beginner/plan';
import type { RunItem } from '../../scripts/beginner/run-files';

const PASSAGE_END = 'the last words of a long passage';
const CANONICAL_URL_BY_SLUG = new Map(CURATED_CORPUS_MANIFEST.map((d) => [d.docSlug, d.canonicalUrl]));

/** Answers every reference with one passage that is longer than the stored excerpt. */
const fakeIndex: PineconeTestAdapter = {
  async fetchCoreLessonSources(refs: SourceRef[]) {
    const chunks = refs.map((ref): RetrievedChunk => {
      const sectionKey = ref.type === 'section' ? ref.sectionKey : `${ref.docSlug}#intro`;
      const docSlug = sectionKey.split('#')[0];
      return {
        id: `${sectionKey}#000`, score: null, sectionKey, docSlug, headingPath: 'Intro', docTitle: docSlug,
        chunkText: `${sectionKey} Your program runs it. ${'word '.repeat(200)}${PASSAGE_END}`,
        sourcePortal: 'platform', examDomains: ['d1'], taskStatements: ['1.1'], productArea: 'anthropic-api',
        scopeStatus: 'in_scope', symbols: [],
        citationUrl: CANONICAL_URL_BY_SLUG.get(docSlug) ?? `https://platform.claude.com/docs/en/${docSlug}`,
        docVersion: '1', chunkIndex: 0, chunkCount: 1,
      };
    });
    return { chunks, pineconeMs: 1, resolvedNamespace: 'fake' };
  },
  async searchDocs() {
    throw new Error('No search in this test');
  },
};

function modelReply(content: string, finishReason = 'stop'): Response {
  const chunk = (choice: object, extra = {}) => `data: ${JSON.stringify({
    id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, ...choice }], ...extra,
  })}\n\n`;
  return new Response(
    chunk({ delta: { role: 'assistant', content }, finish_reason: null })
      + chunk({ delta: {}, finish_reason: finishReason }, { usage: { prompt_tokens: 1000, completion_tokens: 100, total_tokens: 1100 } })
      + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

function modelToolCall(id: string, name: string, args: Record<string, unknown>): Response {
  const chunk = (choice: object, extra = {}) => `data: ${JSON.stringify({
    id: 'c', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, ...choice }], ...extra,
  })}\n\n`;
  return new Response(
    chunk({
      delta: {
        role: 'assistant',
        tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
      },
      finish_reason: null,
    })
      + chunk({ delta: {}, finish_reason: 'tool_calls' }, { usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050 } })
      + 'data: [DONE]\n\n',
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

describe('collecting a run with a made-up model and index', () => {
  let tmp: string;

  beforeAll(async () => {
    // The two Lessons of Topic 1.1, with the public fixture for everything else.
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'beginner-'));
    const content = path.join(tmp, 'content');
    await fs.cp('content/fixtures/milestone-1', content, { recursive: true });
    const readYaml = async (file: string) => parseYaml(await fs.readFile(file, 'utf8'));
    const inTopic = (file: string) => /topic-1-1-lesson|d1_t1_/.test(file);
    const full = await readYaml('content/release-manifest.yaml');
    const syllabus = await readYaml('content/syllabus.yaml');
    const manifest = await readYaml(path.join(content, 'release-manifest.yaml'));
    manifest.lessons = [...manifest.lessons, ...full.lessons.filter(inTopic)];
    manifest.widget_assets = [...manifest.widget_assets, ...full.widget_assets.filter(inTopic)];
    for (const file of [...full.lessons, ...full.widget_assets].filter(inTopic)) {
      await fs.cp(path.join('content', file), path.join(content, file));
    }
    const isDomain1 = (entry: { domain_id: string }) => entry.domain_id === 'd1';
    await fs.writeFile(path.join(content, 'release-manifest.yaml'), stringifyYaml(manifest));
    await fs.writeFile(path.join(content, 'syllabus.yaml'), stringifyYaml({
      ...syllabus, syllabus_scope: 'subset',
      exam_domains: syllabus.exam_domains.filter(isDomain1),
      task_statements: syllabus.task_statements.filter(isDomain1),
      topics: syllabus.topics.filter(isDomain1),
    }));
  });
  afterEach(() => {
    resetAllTestAdapters();
    vi.unstubAllEnvs();
  });
  afterAll(() => fs.rm(tmp, { recursive: true, force: true }));

  it('asks on the right Step and saves replies, marks, full passages, failures, sources and cost', async () => {
    for (const name of ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'APP_ORIGIN']) vi.stubEnv(name, '');
    vi.stubEnv('LITHOSAI_API_KEY', 'made-up');
    const prompts: string[] = [];
    setLithosAdapter({
      fetch: async (_url, init) => {
        const prompt = String(init?.body);
        prompts.push(prompt);
        if (prompt.includes('echo the exception')) return modelReply('Never send the pass', 'length');
        if (prompt.includes('text inside alredy')) return new Response('{}', { status: 400 });
        return modelReply('Your program runs it [1]. See `list[2]` and [77].');
      },
    });
    const out = path.join(tmp, 'run');
    const { run, sources } = await collect({
      out, namespace: 'fake', contentDir: path.join(tmp, 'content'), sourcesOnly: false, withStepSources: false, learnersAtOnce: 1,
      only: ['d1-03', 'd1-02', 'followup-d1-01-1', 'view-d1-01'],
    }, fakeIndex);

    const items = (await fs.readFile(path.join(out, 'items.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l) as RunItem);
    const byId = Object.fromEntries(items.map(i => [i.itemId, i]));
    expect(Object.keys(byId).sort()).toEqual(['d1-02', 'd1-03', 'followup-d1-01-1', 'followup-d1-01-2', 'view-d1-01']);

    const good = byId['d1-03'];
    expect(good).toMatchObject({
      part: 'question', lessonId: 'topic-1-1-lesson-1', step: 3, status: 'completed',
      answered: true, cutOff: false, marks: [1], invalidMarks: [],
    });
    expect(good.sources['1'].fullText).toContain(PASSAGE_END);
    expect(Object.keys(good.sources)).toEqual(['1']);
    expect(good.firstWordMs).toBeGreaterThan(0);
    expect(good.totalMs).toBeGreaterThanOrEqual(good.firstWordMs!);
    // The Tutor was asked on Step 3, not on Step 1.
    expect(prompts.find(p => p.includes(good.learnerText))).toContain('Match every answer to its request');

    expect(byId['d1-02']).toMatchObject({ answered: false, status: 'http_503' });
    expect(byId['d1-02'].error).toContain('503');
    expect(byId['followup-d1-01-2']).toMatchObject({ turn: 2, status: 'incomplete_length', cutOff: true });
    // The second message reaches a Tutor that knows the first one.
    expect(prompts.find(p => p.includes('echo the exception'))).toContain('Your program runs it');
    expect(byId['view-d1-01'].widget).toBeDefined();

    expect(sources.questions['d1-03'].loaded.length).toBeGreaterThan(0);
    expect(sources.of).toBe(2);
    expect(run).toMatchObject({ itemsPlanned: 5, itemsSaved: 5, complete: false, attemptsAtFullReservation: 0 });
    expect(run.tutorCostMicrousd).toBeGreaterThan(0);
    expect(JSON.parse(await fs.readFile(path.join(out, 'run.json'), 'utf8'))).toEqual(run);
  });

  it('keeps citations added by search_docs on turn 1 when auditing turn 2', async () => {
    for (const name of ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'APP_ORIGIN']) vi.stubEnv(name, '');
    vi.stubEnv('LITHOSAI_API_KEY', 'made-up');
    const searchSectionKey = 'platform/tool-errors#is-error';
    const searchChunkId = `${searchSectionKey}#000`;
    const searchPassageEnd = 'set is_error to true so claude can retry';
    let searchCalls = 0;
    let turn2Started = false;
    let searchCallsOnTurn2 = 0;
    let searchedIndex: number | null = null;

    const searchIndex: PineconeTestAdapter = {
      fetchCoreLessonSources: fakeIndex.fetchCoreLessonSources,
      async searchDocs(params) {
        searchCalls += 1;
        if (turn2Started) searchCallsOnTurn2 += 1;
        return {
          chunks: [{
            id: searchChunkId,
            score: 0.95,
            sectionKey: searchSectionKey,
            docSlug: 'platform/tool-errors',
            headingPath: 'Returning tool errors',
            docTitle: 'Tool errors',
            chunkText: `Tool error handling ${'detail '.repeat(120)}${searchPassageEnd}`,
            sourcePortal: 'platform',
            examDomains: ['d1'],
            taskStatements: ['1.1'],
            productArea: 'anthropic-api',
            scopeStatus: 'in_scope',
            symbols: ['is_error'],
            citationUrl: 'https://platform.claude.com/docs/en/build-with-claude/tool-use/error-handling',
            docVersion: '1',
            chunkIndex: 0,
            chunkCount: 1,
          }],
          pineconeMs: 1,
          rerankMs: null,
          rerankFallbackReason: null,
          unscopedRetryUsed: false,
          neighborExpansionCount: 0,
          resolvedNamespace: params.namespace ?? 'fake',
          mode: params.mode ?? 'rrf2',
        };
      },
    };

    setLithosAdapter({
      fetch: async (_url, init) => {
        const prompt = String(init?.body);
        if (prompt.includes('echo the exception')) {
          turn2Started = true;
          expect(searchedIndex).not.toBeNull();
          return modelReply(`Return is_error: true with a short message [${searchedIndex}].`);
        }
        const toolHandle = /\\"handle\\":\\"\[(\d+)\]\\"/.exec(prompt) ?? /"handle":"\[(\d+)\]"/.exec(prompt);
        if (toolHandle) {
          searchedIndex = Number(toolHandle[1]);
          return modelReply(`Return is_error when tool error handling runs [${searchedIndex}].`);
        }
        return modelToolCall('call_search_1', 'search_docs', { query: 'tool error handling' });
      },
    });

    const out = path.join(tmp, 'run-search-followup');
    await collect({
      out, namespace: 'fake', contentDir: path.join(tmp, 'content'), sourcesOnly: false, withStepSources: false, learnersAtOnce: 1,
      only: ['followup-d1-01-1'],
    }, searchIndex);

    const items = (await fs.readFile(path.join(out, 'items.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l) as RunItem);
    const byId = Object.fromEntries(items.map(i => [i.itemId, i]));
    expect(searchCalls).toBeGreaterThanOrEqual(1);
    expect(searchCallsOnTurn2).toBe(0);
    expect(searchedIndex).toBeGreaterThan(0);

    const turn1 = byId['followup-d1-01-1'];
    const turn2 = byId['followup-d1-01-2'];
    expect(turn1).toMatchObject({
      turn: 1, status: 'completed', answered: true, marks: [searchedIndex], invalidMarks: [],
    });
    expect(turn1.sources[searchedIndex!]?.sectionKey).toBe(searchSectionKey);
    expect(turn1.sources[searchedIndex!]?.fullText).toContain(searchPassageEnd);

    expect(turn2).toMatchObject({
      turn: 2, status: 'completed', answered: true, marks: [searchedIndex], invalidMarks: [],
    });
    expect(turn2.error).toBeUndefined();
    expect(turn2.sources[searchedIndex!]?.sectionKey).toBe(searchSectionKey);
    expect(turn2.sources[searchedIndex!]?.fullText).toContain(searchPassageEnd);
  });

  it('publishes #154 Step sources, scores sources.json from them, and saves all multi-chunk passage parts', async () => {
    for (const name of ['DATABASE_URL', 'DATABASE_URL_UNPOOLED', 'APP_ORIGIN']) vi.stubEnv(name, '');
    vi.stubEnv('LITHOSAI_API_KEY', 'made-up');
    const stepSectionKey = 'platform/how-tool-use-works#how-tool-use-works';
    const part0End = 'first chunk of step source section';
    const part1End = 'second chunk of the same step source section';

    const stepIndex: PineconeTestAdapter = {
      async fetchCoreLessonSources(refs, options) {
        const base = await fakeIndex.fetchCoreLessonSources(refs, options);
        const examGuideChunks: RetrievedChunk[] = refs.some(
          (ref) => ref.type === 'page' && ref.docSlug === 'exam-guide/ccar-f-v1.2'
        )
          ? ['1.1', '1.2', '1.3', '1.4', '1.5', '1.6', '1.7'].map((ts, idx) => ({
              id: `exam-guide/ccar-f-v1.2#ts-${ts}#000`,
              score: null,
              sectionKey: `exam-guide/ccar-f-v1.2#task-statement-${ts.replace('.', '-')}`,
              docSlug: 'exam-guide/ccar-f-v1.2',
              headingPath: `Task Statement ${ts}`,
              docTitle: 'Exam Guide v1.2',
              chunkText: `Exam Guide objective for Task Statement ${ts}.`,
              sourcePortal: 'exam-guide',
              examDomains: ['d1'],
              taskStatements: ['1.1', '1.3'],
              productArea: 'exam-guide',
              scopeStatus: 'in_scope',
              symbols: [],
              citationUrl: `${EXAM_GUIDE_V1_2_PDF_URL}#page=${idx + 1}`,
              docVersion: '1',
              chunkIndex: idx,
              chunkCount: 2,
            }))
          : [];
        return {
          ...base,
          chunks: [...base.chunks.filter((c) => c.docSlug !== 'exam-guide/ccar-f-v1.2'), ...examGuideChunks],
        };
      },
      async searchDocs(params) {
        const toolUseUrl = CANONICAL_URL_BY_SLUG.get('platform/how-tool-use-works')!;
        return {
          chunks: [
            {
              id: `${stepSectionKey}#000`,
              score: 0.98,
              sectionKey: stepSectionKey,
              docSlug: 'platform/how-tool-use-works',
              headingPath: 'How tool use works',
              docTitle: 'Tool use overview',
              chunkText: `Tool loop part 0: ${part0End}`,
              sourcePortal: 'platform',
              examDomains: ['d1'],
              taskStatements: ['1.1'],
              productArea: 'anthropic-api',
              scopeStatus: 'in_scope',
              symbols: ['tool_use'],
              citationUrl: toolUseUrl,
              docVersion: '1',
              chunkIndex: 0,
              chunkCount: 2,
            },
            {
              id: `${stepSectionKey}#001`,
              score: 0.91,
              sectionKey: stepSectionKey,
              docSlug: 'platform/how-tool-use-works',
              headingPath: 'How tool use works',
              docTitle: 'Tool use overview',
              chunkText: `Tool loop part 1: ${part1End}`,
              sourcePortal: 'platform',
              examDomains: ['d1'],
              taskStatements: ['1.1'],
              productArea: 'anthropic-api',
              scopeStatus: 'in_scope',
              symbols: ['tool_result'],
              citationUrl: toolUseUrl,
              docVersion: '1',
              chunkIndex: 1,
              chunkCount: 2,
            },
          ],
          pineconeMs: 1,
          rerankMs: null,
          rerankFallbackReason: null,
          unscopedRetryUsed: false,
          neighborExpansionCount: 0,
          resolvedNamespace: params.namespace ?? 'fake',
          mode: params.mode ?? 'rrf2',
        };
      },
    };

    let stepCitationMark: number | null = null;
    setLithosAdapter({
      fetch: async (_url, init) => {
        const prompt = String(init?.body);
        const match = /\[(\d+)\]\s+Tool use overview/.exec(prompt);
        if (match) stepCitationMark = Number(match[1]);
        return modelReply(`Your app runs the tool and sends tool_result back [${stepCitationMark ?? 1}].`);
      },
    });

    const out = path.join(tmp, 'run-step-sources');
    const { sources } = await collect({
      out, namespace: 'fake', contentDir: path.join(tmp, 'content'), sourcesOnly: false, learnersAtOnce: 1,
      only: ['d1-03'],
    }, stepIndex);

    expect(sources.questions['d1-03'].loaded).toContain(stepSectionKey);
    const items = (await fs.readFile(path.join(out, 'items.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l) as RunItem);
    const item = items[0];
    expect(stepCitationMark).not.toBeNull();
    expect(item.error).toBeUndefined();
    expect(item.sources[stepCitationMark!]?.sectionKey).toBe(stepSectionKey);
    expect(item.sources[stepCitationMark!]?.chunkIds).toEqual([
      `${stepSectionKey}#000`,
      `${stepSectionKey}#001`,
    ]);
    expect(item.sources[stepCitationMark!]?.fullText).toContain(part0End);
    expect(item.sources[stepCitationMark!]?.fullText).toContain(part1End);
  });
});

it('plans 132 replies and refuses an unknown item', () => {
  expect(planVisits().flatMap(v => v.items)).toHaveLength(132);
  expect(planVisits(['followup-d1-01-2'])[0].items).toHaveLength(2);
  expect(() => planVisits(['d9-01'])).toThrow('Unknown item: d9-01');
});

it('lets a run only search and fetch on the shared index, and never rerank', async () => {
  const sent: string[] = [];
  const guarded = guardOutgoing(async input => { sent.push(String(input)); return new Response(); }, {
    indexHost: 'https://index.example', tutorUrl: 'https://tutor.example/v1',
  });
  await guarded('https://index.example/namespaces/ns/documents/search');
  await guarded('https://index.example/namespaces/ns/documents/fetch');
  await guarded('https://tutor.example/v1/chat/completions');
  expect(sent).toHaveLength(3);
  for (const url of [
    'https://index.example/namespaces/ns/documents/upsert',
    'https://index.example/namespaces/ns/documents/delete',
    'https://index.example/namespaces/ns',
    'https://api.pinecone.io/rerank',
  ]) {
    await expect(guarded(url)).rejects.toThrow('may not send');
  }
  expect(sent).toHaveLength(3);
});
