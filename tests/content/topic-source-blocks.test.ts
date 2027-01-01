import { describe, expect, it } from 'vitest';
import {
  buildTopicSources,
  type TopicSourceBlock,
  type TopicSourcePage,
} from '@/lib/content/topic-source-blocks';
import type { ExamGoldenRetrievalQuery } from '@/lib/content/exam-contracts';
import type { CuratedDocEntry } from '@/lib/pinecone/corpus-manifest';

const page = (name: string, extra: Partial<TopicSourcePage> = {}): TopicSourcePage => ({
  docTitle: name,
  sourceUrl: `https://platform.claude.com/docs/en/${name}.md`,
  canonicalUrl: `https://platform.claude.com/docs/en/${name}`,
  sourcePortal: 'platform_docs',
  productArea: 'anthropic-api',
  kind: 'markdown',
  ...extra,
});
const entry = (docSlug: string, name: string): CuratedDocEntry => ({
  ...page(name),
  docSlug,
  examDomains: ['other-d9'],
  taskStatements: ['other-skill'],
  scopeStatus: 'core',
});
const query = (id: string): ExamGoldenRetrievalQuery => ({
  id,
  query: id,
  category: 'made_up',
  expectedDocSlugs: [],
  taskStatements: [],
});
const block = (
  topicId: string,
  docs: TopicSourceBlock['docs'],
  goldenQueries: TopicSourceBlock['goldenQueries'] = []
): TopicSourceBlock => ({ topicId, docs, goldenQueries });

const build = (...blocks: TopicSourceBlock[]) =>
  buildTopicSources({
    guide: entry('exam-guide/x-v1', 'guide'),
    taskStatements: ['a', 'b', 'c'].map((id, i) => ({
      taskStatementId: id,
      domainId: i < 2 ? 'd1' : 'd2',
      title: id,
      displayOrder: i + 1,
    })),
    guideQueries: [query('guide')],
    blocks,
    knownPages: [entry('platform/known', 'known')],
  });

describe('buildTopicSources (#256)', () => {
  it('joins the tags of a page that several Topics teach, in guide order', () => {
    const { corpusManifest } = build(
      block('t1', [{ docSlug: 'platform/new', taskStatements: ['c'], page: page('new') }]),
      block('t2', [
        { docSlug: 'platform/known', taskStatements: ['b'] },
        { docSlug: 'platform/new', taskStatements: ['a'], page: page('new') },
      ])
    );
    expect(
      corpusManifest.map((d) => [d.docSlug, d.canonicalUrl, d.examDomains, d.taskStatements])
    ).toEqual([
      ['exam-guide/x-v1', page('guide').canonicalUrl, ['other-d9'], ['other-skill']],
      ['platform/new', page('new').canonicalUrl, ['d1', 'd2'], ['a', 'c']],
      // The page comes from another exam, its tags from this one.
      ['platform/known', page('known').canonicalUrl, ['d1'], ['b']],
    ]);
  });

  it('runs the golden queries of a Topic only once it has pages', () => {
    const { goldenRetrievalQueries } = build(
      block('t1', [], [query('waiting')]),
      block('t2', [{ docSlug: 'platform/known', taskStatements: ['a'] }], [query('ready')])
    );
    expect(goldenRetrievalQueries.map((q) => q.id)).toEqual(['guide', 'ready']);
  });

  const good = { docSlug: 'platform/new', taskStatements: ['a'], page: page('new') };
  it.each<[string, TopicSourceBlock[], RegExp]>([
    [
      'two Topics that describe one page differently',
      [
        block('t1', [good]),
        block('t2', [{ ...good, page: page('new', { docTitle: 'Other', productArea: 'mcp' }) }]),
      ],
      /Topic "t2" source "platform\/new" differs from Topic "t1" in docTitle, productArea/,
    ],
    [
      'one URL under two slugs',
      [block('t1', [good]), block('t2', [{ ...good, docSlug: 'platform/twin' }])],
      /Topic "t2" source "platform\/twin" has the same URL as "platform\/new" of Topic "t1"/,
    ],
    [
      'a slug that stands for another page in another exam',
      [block('t1', [{ ...good, docSlug: 'platform/known' }])],
      /"platform\/known" already stands for .*\/known in another exam/,
    ],
    [
      'a page that another exam has under another slug',
      [block('t1', [{ ...good, page: page('known') }])],
      /"platform\/new" is "platform\/known" in another exam/,
    ],
    [
      'the own guide',
      [block('t1', [{ docSlug: 'exam-guide/x-v1', taskStatements: ['a'] }])],
      /own guide/,
    ],
    ['a page twice in one block', [block('t1', [good, good])], /is listed twice/],
    [
      'a page without a Task Statement',
      [block('t1', [{ ...good, taskStatements: [] }])],
      /names no Task Statement/,
    ],
    [
      'an unknown Task Statement',
      [block('t1', [{ ...good, taskStatements: ['a', 'typo'] }])],
      /names unknown Task Statement "typo"/,
    ],
    [
      'a new page without its details',
      [block('t1', [{ docSlug: 'platform/new', taskStatements: ['a'] }])],
      /"platform\/new" needs `page`/,
    ],
  ])('names the Topic and the page for %s', (_name, blocks, message) => {
    expect(() => build(...blocks)).toThrow(message);
  });
});
