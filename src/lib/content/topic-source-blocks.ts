import type { CuratedDocEntry } from '../pinecone/corpus-manifest';
import type { ExamContractTaskStatement, ExamGoldenRetrievalQuery } from './exam-contracts';

/**
 * Per-Topic source lists for the Professional Exam contracts (#256, #275).
 *
 * Each Topic ticket owns one block and edits nothing else, so Topic branches merge without touching
 * the same lines. `buildTopicSources` turns the blocks into the contract's corpus manifest and golden
 * queries. The same page may stand in several blocks: it becomes one entry with the tags of all.
 *
 * SERVER-ONLY MODULE, like `exam-contracts.ts`. It imports types only, so it never adds an import cycle.
 */

/**
 * What the corpus needs to know about a page, whatever exam cites it. A link-only page can't stand
 * here, because the corpus takes no excerpt from it: it belongs in `lib/lesson/official-urls.ts`.
 */
export type TopicSourcePage = Omit<
  CuratedDocEntry,
  'docSlug' | 'examDomains' | 'taskStatements' | 'scopeStatus' | 'linkOnly'
>;

export interface TopicSourceDoc {
  readonly docSlug: string;
  /** The skills of this exam that the Topic teaches from this page. Exam Domains follow from them. */
  readonly taskStatements: readonly string[];
  /** Leave out for a page that another Topic or a Foundations exam already describes. */
  readonly page?: TopicSourcePage;
}

export interface TopicSourceBlock {
  readonly topicId: string;
  readonly docs: readonly TopicSourceDoc[];
  /** Used as soon as `docs` has an entry, so a partial Course runs only the queries of its own Topics. */
  readonly goldenQueries: readonly ExamGoldenRetrievalQuery[];
}

export interface TopicSources {
  readonly corpusManifest: readonly CuratedDocEntry[];
  readonly goldenRetrievalQueries: readonly ExamGoldenRetrievalQuery[];
}

function differingFields(a: TopicSourcePage, b: TopicSourcePage): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof TopicSourcePage>;
  return [...keys].filter((key) => a[key] !== b[key]);
}

export function buildTopicSources(input: {
  /** The exam's own guide, always first in the manifest. */
  readonly guide: CuratedDocEntry;
  readonly taskStatements: readonly ExamContractTaskStatement[];
  /** Golden queries about the guide itself, used in every stage of the Course. */
  readonly guideQueries: readonly ExamGoldenRetrievalQuery[];
  readonly blocks: readonly TopicSourceBlock[];
  /** Pages that other exams already describe. The first entry for a slug wins. */
  readonly knownPages: readonly CuratedDocEntry[];
}): TopicSources {
  const skillIds = new Set(input.taskStatements.map((ts) => ts.taskStatementId));
  const known = new Map<string, TopicSourcePage>();
  const knownSlugByUrl = new Map<string, string>();
  for (const entry of input.knownPages) {
    if (!known.has(entry.docSlug)) known.set(entry.docSlug, entry);
    if (!knownSlugByUrl.has(entry.canonicalUrl)) knownSlugByUrl.set(entry.canonicalUrl, entry.docSlug);
  }

  // Pages that the blocks describe themselves, whichever Topic does it.
  const described = new Map<string, { topicId: string; page: TopicSourcePage }>();
  const slugByUrl = new Map([[input.guide.canonicalUrl, { docSlug: input.guide.docSlug, topicId: '' }]]);
  for (const block of input.blocks) {
    for (const { docSlug, page } of block.docs) {
      if (!page) continue;
      const where = `Topic "${block.topicId}" source "${docSlug}"`;
      const earlier = described.get(docSlug);
      if (earlier) {
        const fields = differingFields(earlier.page, page);
        if (fields.length > 0) {
          throw new Error(`${where} differs from Topic "${earlier.topicId}" in ${fields.join(', ')}`);
        }
        continue;
      }
      const sameUrl = slugByUrl.get(page.canonicalUrl);
      if (sameUrl) {
        throw new Error(
          `${where} has the same URL as "${sameUrl.docSlug}"${sameUrl.topicId ? ` of Topic "${sameUrl.topicId}"` : ''}: use one slug`
        );
      }
      const knownUrl = known.get(docSlug)?.canonicalUrl;
      if (knownUrl !== undefined && knownUrl !== page.canonicalUrl) {
        throw new Error(`${where} already stands for ${knownUrl} in another exam: use another slug`);
      }
      const knownSlug = knownSlugByUrl.get(page.canonicalUrl);
      if (knownUrl === undefined && knownSlug !== undefined) {
        throw new Error(`${where} is "${knownSlug}" in another exam: use that slug without \`page\``);
      }
      described.set(docSlug, { topicId: block.topicId, page });
      slugByUrl.set(page.canonicalUrl, { docSlug, topicId: block.topicId });
    }
  }

  const collected = new Map<string, { page: TopicSourcePage; skills: Set<string> }>();
  for (const block of input.blocks) {
    const inBlock = new Set<string>();
    for (const doc of block.docs) {
      const where = `Topic "${block.topicId}" source "${doc.docSlug}"`;
      if (doc.docSlug === input.guide.docSlug) {
        throw new Error(`${where} is the exam's own guide, which every Topic has already`);
      }
      if (inBlock.has(doc.docSlug)) throw new Error(`${where} is listed twice`);
      inBlock.add(doc.docSlug);
      if (doc.taskStatements.length === 0) throw new Error(`${where} names no Task Statement`);
      const unknown = doc.taskStatements.find((skill) => !skillIds.has(skill));
      if (unknown !== undefined) {
        throw new Error(`${where} names unknown Task Statement "${unknown}"`);
      }
      const page = described.get(doc.docSlug)?.page ?? known.get(doc.docSlug);
      if (!page) {
        throw new Error(`${where} needs \`page\`, because no other Topic or exam describes it`);
      }
      const entry = collected.get(doc.docSlug) ?? { page, skills: new Set<string>() };
      for (const skill of doc.taskStatements) entry.skills.add(skill);
      collected.set(doc.docSlug, entry);
    }
  }

  const corpusManifest: CuratedDocEntry[] = [
    input.guide,
    ...[...collected].map(([docSlug, { page, skills }]): CuratedDocEntry => {
      // Guide order, whichever Topic named the skill first.
      const tagged = input.taskStatements.filter((ts) => skills.has(ts.taskStatementId));
      return {
        ...page,
        docSlug,
        examDomains: [...new Set(tagged.map((ts) => ts.domainId))],
        taskStatements: tagged.map((ts) => ts.taskStatementId),
        scopeStatus: 'core',
      };
    }),
  ];

  return {
    corpusManifest,
    goldenRetrievalQueries: [
      ...input.guideQueries,
      ...input.blocks.filter((b) => b.docs.length > 0).flatMap((b) => b.goldenQueries),
    ],
  };
}
