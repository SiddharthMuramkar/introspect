import { computeChunkSha256 } from '@/lib/lesson/citations';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import type { RetrievedChunk, SearchDocsParams, SourceRef } from '@/lib/pinecone/client';
import type { DbQueryable } from './projections';
import { DEFAULT_NEAR_DUPLICATE_JACCARD_THRESHOLD, extractWordShingles } from './qa/fingerprints';
import type { LessonDocument } from './schemas';

/**
 * Why an entry is there: `docs` is among the passages closest to the Step, `exam_guide` is the text
 * of one of the Lesson's exam objectives. A search can also find other parts of the exam guide:
 * those are `docs` and give way like any other. `docSlug` tells which document an entry is from.
 */
export type StepSourceOrigin = 'docs' | 'exam_guide' | 'pinned';

/** One stored part of an official section, uncut. Also the shape inside `citations.passage_parts`. */
export interface SourcePassagePart {
  chunkId: string;
  chunkIndex: number;
  contentSha256: string;
  citationUrl: string;
  text: string;
}

/** One source of a Step: a section of the official collection with the parts the Tutor gets. */
export interface StepSource {
  /** Reading order from 1: pinned, then docs closest first, then exam guide. */
  rank: number;
  origin: StepSourceOrigin;
  sectionKey: string;
  docSlug: string;
  docTitle: string;
  headingPath: string;
  citationUrl: string;
  scopeStatus: string;
  corpusVersion: string;
  /** The part closest to the Step, which the source card shows. */
  closestChunkId: string;
  parts: SourcePassagePart[];
}

type StepSourceRow = {
  rank: number;
  origin: StepSourceOrigin;
  section_key: string;
  doc_slug: string;
  doc_title: string;
  heading_path: string;
  citation_url: string;
  scope_status: string;
  corpus_version: string;
  closest_chunk_id: string;
  parts: SourcePassagePart[];
};

/**
 * The stored sources of one Step, by rank. Empty when the release was published without them, or
 * has no such Step: the Tutor then uses the sources of the session.
 */
export async function getStepSources(
  db: DbQueryable,
  key: {
    contentReleaseId: string;
    pineconeNamespace: string;
    lessonId: string;
    beatId: string;
  }
): Promise<StepSource[]> {
  const res = await db.query<StepSourceRow>(
    `SELECT rank, origin, section_key, doc_slug, doc_title, heading_path, citation_url,
            scope_status, corpus_version, closest_chunk_id, parts
       FROM lesson_step_sources
      WHERE content_release_id = $1
        AND pinecone_namespace = $2
        AND lesson_id = $3
        AND beat_id = $4
      ORDER BY rank ASC`,
    [key.contentReleaseId, key.pineconeNamespace, key.lessonId, key.beatId]
  );
  return res.rows.map((row) => ({
    rank: row.rank,
    origin: row.origin,
    sectionKey: row.section_key,
    docSlug: row.doc_slug,
    docTitle: row.doc_title,
    headingPath: row.heading_path,
    citationUrl: row.citation_url,
    scopeStatus: row.scope_status,
    corpusVersion: row.corpus_version,
    closestChunkId: row.closest_chunk_id,
    parts: row.parts,
  }));
}

/** Passages per Step, pinned ones included and the exam objectives' own text not. */
export const CLOSEST_PASSAGES_PER_STEP = 14;
export const EXAM_GUIDE_DOC_SLUG = 'exam-guide/ccar-f-v1.2';

/** Asked for more than 14, because some that come back can't be used. */
const SEARCH_RESULTS_PER_STEP = 50;
const SEARCHES_AT_ONCE = 8;

/** The two reads of the document index that choosing needs. */
export interface StepSourceIndex {
  searchDocs(params: SearchDocsParams): Promise<{ chunks: RetrievedChunk[] }>;
  fetchCoreLessonSources(
    refs: SourceRef[],
    options: { namespace: string; maxChunks: number }
  ): Promise<{ chunks: RetrievedChunk[] }>;
}

export interface SelectedStepSources {
  lessonId: string;
  beatId: string;
  sources: StepSource[];
}

type TeachingBeat = LessonDocument['teaching_beats'][number];

function groupBy<T>(items: Iterable<T>, keyOf: (item: T) => string | undefined): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    if (key === undefined) continue;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return groups;
}

function isUsable(chunk: RetrievedChunk): boolean {
  return (
    chunk.scopeStatus !== 'out_of_scope_rule' &&
    chunk.chunkText.trim() !== '' &&
    isAllowedOfficialUrl(chunk.citationUrl)
  );
}

/** Every exam guide passage lists all 30 objectives, so only its heading says which one it is about. */
function objectiveOf(chunk: RetrievedChunk): string | undefined {
  return /(?:^|> )Task Statement (\d\.\d)\b/.exec(chunk.headingPath)?.[1];
}

/** The passage's words in threes. Each stored text starts with its heading, which differs per page. */
function wordTriples(chunk: RetrievedChunk): Set<string> {
  return new Set(extractWordShingles(chunk.chunkText.replace(/^\[[^\n]*\]\n/, '')));
}

function hasAlmostTheSameText(a: Set<string>, b: Set<string>): boolean {
  const shared = [...a].filter((triple) => b.has(triple)).length;
  return shared / (a.size + b.size - shared) >= DEFAULT_NEAR_DUPLICATE_JACCARD_THRESHOLD;
}

function toStepSource(
  origin: StepSourceOrigin,
  parts: readonly RetrievedChunk[],
  distance: ReadonlyMap<string, number>,
  namespace: string
): Omit<StepSource, 'rank'> {
  const inOrder = [...parts].sort((a, b) => a.chunkIndex - b.chunkIndex);
  const distanceOf = (chunk: RetrievedChunk) => distance.get(chunk.id) ?? Number.MAX_SAFE_INTEGER;
  const closest = inOrder.reduce((best, chunk) => (distanceOf(chunk) < distanceOf(best) ? chunk : best));
  return {
    origin,
    sectionKey: closest.sectionKey,
    docSlug: closest.docSlug,
    docTitle: closest.docTitle,
    headingPath: closest.headingPath,
    citationUrl: closest.citationUrl,
    scopeStatus: closest.scopeStatus,
    corpusVersion: closest.docVersion.trim() || namespace,
    closestChunkId: closest.id,
    parts: inOrder.map((chunk) => ({
      chunkId: chunk.id,
      chunkIndex: chunk.chunkIndex,
      contentSha256: computeChunkSha256(chunk.chunkText),
      citationUrl: chunk.citationUrl,
      text: chunk.chunkText,
    })),
  };
}

function chooseForStep(input: {
  beat: TeachingBeat;
  /** Search results for the Step, closest first. */
  found: readonly RetrievedChunk[];
  pinnable: ReadonlyMap<string, RetrievedChunk[]>;
  objectives: ReadonlyArray<readonly RetrievedChunk[]>;
  namespace: string;
}): StepSource[] {
  const excluded = new Set(input.beat.excluded_source_refs);
  const pinned = (input.beat.pinned_source_refs ?? []).flatMap((key) => {
    const parts = input.pinnable.get(key);
    return parts ? [parts] : [];
  });
  const taken = new Set(pinned.map(([part]) => part.sectionKey));
  const objectives = input.objectives.filter(
    ([part]) => !taken.has(part.sectionKey) && !excluded.has(part.sectionKey)
  );
  for (const [part] of objectives) taken.add(part.sectionKey);

  const kept = pinned.flat().map((chunk) => ({ chunk, words: wordTriples(chunk) }));
  const closest: RetrievedChunk[] = [];
  for (const chunk of input.found) {
    if (kept.length >= CLOSEST_PASSAGES_PER_STEP) break;
    if (!isUsable(chunk) || taken.has(chunk.sectionKey) || excluded.has(chunk.sectionKey)) continue;
    const words = wordTriples(chunk);
    const isCopy = kept.some(
      (k) => k.chunk.docSlug !== chunk.docSlug && hasAlmostTheSameText(k.words, words)
    );
    if (isCopy) continue;
    kept.push({ chunk, words });
    closest.push(chunk);
  }

  const distance = new Map(input.found.map((chunk, position) => [chunk.id, position]));
  const entries = (origin: StepSourceOrigin, sections: Iterable<readonly RetrievedChunk[]>) =>
    [...sections].map((parts) => toStepSource(origin, parts, distance, input.namespace));
  return [
    ...entries('pinned', pinned),
    ...entries('docs', groupBy(closest, (chunk) => chunk.sectionKey).values()),
    ...entries('exam_guide', objectives),
  ].map((source, i) => ({ rank: i + 1, ...source }));
}

/**
 * Chooses the sources of every Step, with the Tutor's own search and without the reranker. Called
 * when content is published, so a Learner never waits for it.
 *
 * A Step gets its pinned passages, then the passages closest to its title and text up to 14 in
 * all, then the exam guide's text for the Lesson's objectives. Several parts of one section count
 * as several passages but become one entry.
 */
export async function selectStepSources(
  lessons: readonly LessonDocument[],
  namespace: string,
  index: StepSourceIndex
): Promise<SelectedStepSources[]> {
  const steps = lessons.flatMap((lesson) => lesson.teaching_beats.map((beat) => ({ lesson, beat })));
  const pinnedKeys = [...new Set(steps.flatMap(({ beat }) => beat.pinned_source_refs ?? []))];
  const { chunks } = await index.fetchCoreLessonSources(
    [
      { type: 'page', docSlug: EXAM_GUIDE_DOC_SLUG },
      ...pinnedKeys.map((sectionKey) => ({ type: 'section' as const, sectionKey })),
    ],
    { namespace, maxChunks: Number.POSITIVE_INFINITY }
  );
  const usable = chunks.filter(isUsable);
  const pinnable = groupBy(usable, (chunk) => chunk.sectionKey);
  const guide = usable.filter((chunk) => chunk.docSlug === EXAM_GUIDE_DOC_SLUG);
  const guideByObjective = groupBy(guide, objectiveOf);

  const selected: SelectedStepSources[] = [];
  let next = 0;
  const work = async () => {
    while (next < steps.length) {
      const position = next++;
      const { lesson, beat } = steps[position];
      const { chunks: found } = await index.searchDocs({
        query: `${beat.learner.title}\n\n${beat.learner.explain}`,
        namespace,
        mode: 'rrf2',
        topK: SEARCH_RESULTS_PER_STEP,
      });
      const objectives = lesson.task_statement_ids.flatMap((id) => [
        ...groupBy(guideByObjective.get(id) ?? [], (chunk) => chunk.sectionKey).values(),
      ]);
      selected[position] = {
        lessonId: lesson.lesson_id,
        beatId: beat.beat_id,
        sources: chooseForStep({ beat, found, pinnable, objectives, namespace }),
      };
    }
  };
  await Promise.all(Array.from({ length: Math.min(SEARCHES_AT_ONCE, steps.length) }, work));
  return selected;
}
