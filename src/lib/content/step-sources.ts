import { computeChunkSha256 } from '@/lib/lesson/citations';
import type { GuideUrlGateEnv } from '@/lib/lesson/official-urls';
import {
  resolvePineconeNamespace,
  type RetrievedChunk,
  type SearchDocsParams,
  type SourceRef,
} from '@/lib/pinecone/client';
import {
  getExamContract,
  hasExamContract,
  listRegisteredGuideDocSlugs,
  type ExamContract,
} from './exam-contracts';
import { normalizeExamCode, type ExamCode } from './exam-registry';
import {
  isAllowedIndexedCorpusUrl,
  type PolicyManifestEntry,
} from './exam-url-policy';
import type { DbQueryable } from './projections';
import { DEFAULT_NEAR_DUPLICATE_JACCARD_THRESHOLD, extractWordShingles } from './qa/fingerprints';
import type { LessonDocument } from './schemas';

/**
 * Why an entry is there: `docs` is among the non-guide passages closest to the Step,
 * `exam_guide` is the text of one of the Lesson's exam objectives, and `pinned` is an authored
 * Step pin. No exam guide ever counts as `docs`. `docSlug` tells which document an entry is from.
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
/** One message to the Tutor carries at most this much source text: 6,000 tokens of four characters. */
export const MAX_SOURCE_CHARACTERS = 24_000;

/** Asked for more than 14, because some that come back can't be used. */
const SEARCH_RESULTS_PER_STEP = 50;
const SEARCHES_AT_ONCE = 8;

/** The two reads of the document index that choosing needs. */
export interface StepSourceIndex {
  searchDocs(params: SearchDocsParams): Promise<{ chunks: RetrievedChunk[] }>;
  fetchCoreLessonSources(
    refs: SourceRef[],
    options: { namespace: string; maxChunks: number; examCode?: string }
  ): Promise<{ chunks: RetrievedChunk[] }>;
}

export interface SelectedStepSources {
  lessonId: string;
  beatId: string;
  sources: StepSource[];
}

export interface SelectStepSourcesOptions {
  /** Target exam code (defaults to `'ccar-f'` for legacy callers). */
  examCode?: string;
  /** Target exam guide version for contract lookup. */
  guideVersion?: string;
  /** Optional explicit exam contract override. */
  contract?: ExamContract;
  /** Optional explicit manifest override for Part 2 Indexed-corpus URL checks. */
  manifest?: ReadonlyArray<PolicyManifestEntry>;
  /** Optional env override for deterministic testing of the test-only guide URL gate. */
  env?: GuideUrlGateEnv;
  /** Target exam's guide docSlug (defaults to contract guide slug or `EXAM_GUIDE_DOC_SLUG`). */
  guideDocSlug?: string;
  /** Registered guide docSlugs across all exams (no exam's guide ever counts as docs). */
  registeredGuideDocSlugs?: ReadonlySet<string>;
  /**
   * Optional server-side URL predicate overriding the default Part 2 Indexed-corpus check.
   */
  isAllowedUrl?: (url: string, docSlug: string) => boolean;
  /**
   * Optional server-side allowed doc slugs predicate for non-guide passages (target `guideDocSlug`
   * is always permitted).
   */
  allowedDocSlugs?: ReadonlySet<string>;
  /**
   * Effective skill IDs per Lesson (e.g., `course_fit_json.skills` for copied Shared Lessons).
   * Falls back to `lesson.task_statement_ids`.
   */
  effectiveSkillsByLessonId?: ReadonlyMap<string, readonly string[]>;
  /**
   * When `true` (default when `guideDocSlug === EXAM_GUIDE_DOC_SLUG`), match guide chunks via
   * `objectiveOf(chunk.headingPath)` (`Task Statement N.N`). When `false` (non-`ccar-f`), match
   * guide chunks via each chunk's `taskStatements` metadata array.
   */
  useNumberedGuideHeadings?: boolean;
}

type TeachingBeat = LessonDocument['teaching_beats'][number];

function resolveStepSourceContract(
  examCode: ExamCode,
  options?: SelectStepSourcesOptions
): ExamContract | undefined {
  if (options?.contract) return options.contract;
  const version =
    options?.guideVersion?.trim() ||
    (examCode === 'ccar-f'
      ? '1.2'
      : examCode === 'ccdv-f'
        ? '1.1'
        : examCode === 'demo-f'
          ? '1.0'
          : '');
  if (version && hasExamContract(examCode, version)) {
    return getExamContract(examCode, version);
  }
  return undefined;
}

function buildIsUsablePredicate(
  examCode: ExamCode,
  guideDocSlug: string,
  otherGuideDocSlugs: ReadonlySet<string>,
  contract: ExamContract | undefined,
  options?: SelectStepSourcesOptions
): (chunk: RetrievedChunk) => boolean {
  const isAllowedUrl = options?.isAllowedUrl;
  const allowedDocSlugs = options?.allowedDocSlugs;
  return (chunk: RetrievedChunk): boolean => {
    if (chunk.scopeStatus === 'out_of_scope_rule') return false;
    if (chunk.chunkText.trim() === '') return false;
    if (otherGuideDocSlugs.has(chunk.docSlug)) return false;
    if (allowedDocSlugs && chunk.docSlug !== guideDocSlug && !allowedDocSlugs.has(chunk.docSlug)) {
      return false;
    }
    if (isAllowedUrl) {
      return isAllowedUrl(chunk.citationUrl, chunk.docSlug);
    }
    return isAllowedIndexedCorpusUrl(chunk.citationUrl, examCode, {
      guideVersion: options?.guideVersion ?? contract?.guideVersion,
      contract,
      manifest: options?.manifest,
      docSlug: chunk.docSlug,
      env: options?.env,
    });
  };
}

function isSectionKeyFromDisallowedGuide(
  sectionKey: string,
  otherGuideDocSlugs: ReadonlySet<string>
): boolean {
  const slug = sectionKey.split('#')[0];
  return otherGuideDocSlugs.has(slug);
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
  pinnable: ReadonlyMap<string, readonly RetrievedChunk[]>;
  objectives: ReadonlyArray<readonly RetrievedChunk[]>;
  namespace: string;
  isUsable: (chunk: RetrievedChunk) => boolean;
  allGuideDocSlugs: ReadonlySet<string>;
  otherGuideDocSlugs: ReadonlySet<string>;
}): StepSource[] {
  const excluded = new Set(input.beat.excluded_source_refs);
  const pinned = (input.beat.pinned_source_refs ?? [])
    .filter((key) => !isSectionKeyFromDisallowedGuide(key, input.otherGuideDocSlugs))
    .flatMap((key) => {
      const parts = input.pinnable.get(key);
      return parts ? [parts] : [];
    });
  const taken = new Set(pinned.map(([part]) => part.sectionKey));
  const objectives: Array<readonly RetrievedChunk[]> = [];
  for (const parts of input.objectives) {
    const key = parts[0].sectionKey;
    if (taken.has(key) || excluded.has(key)) continue;
    taken.add(key);
    objectives.push(parts);
  }

  const kept = pinned.flat().map((chunk) => ({ chunk, words: wordTriples(chunk) }));
  const closest: RetrievedChunk[] = [];
  for (const chunk of input.found) {
    if (kept.length >= CLOSEST_PASSAGES_PER_STEP) break;
    if (
      input.allGuideDocSlugs.has(chunk.docSlug) ||
      !input.isUsable(chunk) ||
      taken.has(chunk.sectionKey) ||
      excluded.has(chunk.sectionKey)
    ) {
      continue;
    }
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
    ...entries('docs', Map.groupBy(closest, (chunk) => chunk.sectionKey).values()),
    ...entries('exam_guide', objectives),
  ].map((source, i) => ({ rank: i + 1, ...source }));
}

/**
 * Chooses the sources of every Step, with the Tutor's own search and without the reranker. Called
 * when content is published, so a Learner never waits for it.
 *
 * A Step gets its pinned passages, then the non-guide docs passages closest to its title and text
 * up to 14 in all, then the exam guide's text for the Lesson's objectives. Several parts of one
 * section count as several passages but become one entry.
 */
export async function selectStepSources(
  lessons: readonly LessonDocument[],
  namespace: string,
  index: StepSourceIndex,
  options?: SelectStepSourcesOptions
): Promise<SelectedStepSources[]> {
  const examCode = normalizeExamCode(options?.examCode ?? options?.contract?.examCode ?? 'ccar-f');
  const resolvedNamespace = resolvePineconeNamespace(namespace, examCode);
  const contract = resolveStepSourceContract(examCode, options);
  const guideDocSlug =
    options?.guideDocSlug ?? contract?.guide.docSlug ?? EXAM_GUIDE_DOC_SLUG;
  const allGuideDocSlugs = new Set<string>(
    options?.registeredGuideDocSlugs ?? listRegisteredGuideDocSlugs(contract)
  );
  allGuideDocSlugs.add(guideDocSlug);
  allGuideDocSlugs.add(EXAM_GUIDE_DOC_SLUG);

  const otherGuideDocSlugs = new Set<string>();
  for (const slug of allGuideDocSlugs) {
    if (slug && slug !== guideDocSlug) {
      otherGuideDocSlugs.add(slug);
    }
  }

  const isUsable = buildIsUsablePredicate(
    examCode,
    guideDocSlug,
    otherGuideDocSlugs,
    contract,
    options
  );
  const useNumberedHeadings =
    options?.useNumberedGuideHeadings ?? guideDocSlug === EXAM_GUIDE_DOC_SLUG;

  const steps = lessons.flatMap((lesson) => lesson.teaching_beats.map((beat) => ({ lesson, beat })));
  const pinnedKeys = [
    ...new Set(
      steps
        .flatMap(({ beat }) => beat.pinned_source_refs ?? [])
        .filter((key) => !isSectionKeyFromDisallowedGuide(key, otherGuideDocSlugs))
    ),
  ];
  const forwardExamCode = Boolean(options?.examCode || options?.contract);
  const { chunks } = await index.fetchCoreLessonSources(
    [
      { type: 'page', docSlug: guideDocSlug },
      ...pinnedKeys.map((sectionKey) => ({ type: 'section' as const, sectionKey })),
    ],
    {
      namespace: resolvedNamespace,
      maxChunks: Number.POSITIVE_INFINITY,
      ...(forwardExamCode ? { examCode } : {}),
    }
  );
  const usable = chunks.filter(isUsable);
  const pinnable = Map.groupBy(usable, (chunk) => chunk.sectionKey);
  const guide = usable.filter((chunk) => chunk.docSlug === guideDocSlug);

  // ccar-f matches via headingPath ("Task Statement N.N"); non-ccar-f matches via chunk.taskStatements (#207/#211)
  const guideBySkill = new Map<string, RetrievedChunk[]>();
  if (useNumberedHeadings) {
    for (const chunk of guide) {
      const obj = objectiveOf(chunk);
      if (!obj) continue;
      const list = guideBySkill.get(obj) ?? [];
      list.push(chunk);
      guideBySkill.set(obj, list);
    }
  } else {
    for (const chunk of guide) {
      for (const skillId of chunk.taskStatements ?? []) {
        const trimmed = skillId.trim();
        if (!trimmed) continue;
        const list = guideBySkill.get(trimmed) ?? [];
        list.push(chunk);
        guideBySkill.set(trimmed, list);
      }
    }
  }

  const selected: SelectedStepSources[] = [];
  let next = 0;
  const work = async () => {
    while (next < steps.length) {
      const position = next++;
      const { lesson, beat } = steps[position];
      const { chunks: found } = await index.searchDocs({
        query: `${beat.learner.title}\n\n${beat.learner.explain}`,
        namespace: resolvedNamespace,
        mode: 'rrf2',
        topK: SEARCH_RESULTS_PER_STEP,
        ...(forwardExamCode ? { examCode } : {}),
      });
      const effectiveSkills =
        options?.effectiveSkillsByLessonId?.get(lesson.lesson_id) ?? lesson.task_statement_ids;
      const objectives = [...new Set(effectiveSkills)].flatMap((id) => [
        ...Map.groupBy(guideBySkill.get(id) ?? [], (chunk) => chunk.sectionKey).values(),
      ]);
      selected[position] = {
        lessonId: lesson.lesson_id,
        beatId: beat.beat_id,
        sources: chooseForStep({
          beat,
          found,
          pinnable,
          objectives,
          namespace: resolvedNamespace,
          isUsable,
          allGuideDocSlugs,
          otherGuideDocSlugs,
        }),
      };
    }
  };
  await Promise.all(Array.from({ length: Math.min(SEARCHES_AT_ONCE, steps.length) }, work));
  return selected;
}

/** What the publish checks need to know about one stored or chosen source. */
export interface StepSourceSummary {
  lessonId: string;
  beatId: string;
  origin: StepSourceOrigin;
  docSlug: string;
  characters: number;
}

export function summarizeStepSources(selected: readonly SelectedStepSources[]): StepSourceSummary[] {
  return selected.flatMap(({ lessonId, beatId, sources }) =>
    sources.map(({ origin, docSlug, parts }) => ({
      lessonId,
      beatId,
      origin,
      docSlug,
      characters: parts.reduce((sum, part) => sum + part.text.length, 0),
    }))
  );
}

type ReleasePairKey = { contentReleaseId: string; pineconeNamespace: string };

export async function readStoredStepSourceSummaries(
  db: DbQueryable,
  key: ReleasePairKey
): Promise<StepSourceSummary[]> {
  const { rows } = await db.query<{
    lesson_id: string;
    beat_id: string;
    origin: StepSourceOrigin;
    doc_slug: string;
    characters: number;
  }>(
    `SELECT lesson_id, beat_id, origin, doc_slug,
            (SELECT SUM(LENGTH(part->>'text'))::int FROM jsonb_array_elements(parts) AS part) AS characters
       FROM lesson_step_sources
      WHERE content_release_id = $1 AND pinecone_namespace = $2`,
    [key.contentReleaseId, key.pineconeNamespace]
  );
  return rows.map((row) => ({
    lessonId: row.lesson_id,
    beatId: row.beat_id,
    origin: row.origin,
    docSlug: row.doc_slug,
    characters: row.characters,
  }));
}

const ROWS_PER_INSERT = 250;

/**
 * Stores the chosen sources of one release and namespace, after its `release_pairs` and `lessons`
 * rows. A pair that already has sources keeps them: a release never changes after it is published.
 */
export async function storeStepSources(
  db: DbQueryable,
  key: ReleasePairKey,
  selected: readonly SelectedStepSources[]
): Promise<void> {
  const pair = [key.contentReleaseId, key.pineconeNamespace];
  const stored = await db.query(
    `SELECT 1 FROM lesson_step_sources
      WHERE content_release_id = $1 AND pinecone_namespace = $2 LIMIT 1`,
    pair
  );
  if (stored.rows.length > 0) return;

  const rows = selected.flatMap(({ lessonId, beatId, sources }) =>
    sources.map((source) => ({ lessonId, beatId, ...source }))
  );
  for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
    const batch = rows.slice(i, i + ROWS_PER_INSERT);
    await db.query(
      `INSERT INTO lesson_step_sources (
         content_release_id, pinecone_namespace, lesson_id, beat_id, rank, origin, section_key,
         doc_slug, doc_title, heading_path, citation_url, scope_status, corpus_version,
         closest_chunk_id, parts
       )
       SELECT $1, $2, u.lesson_id, u.beat_id, u.rank, u.origin, u.section_key,
              u.doc_slug, u.doc_title, u.heading_path, u.citation_url, u.scope_status, u.corpus_version,
              u.closest_chunk_id, u.parts::jsonb
         FROM unnest($3::text[], $4::text[], $5::int[], $6::text[], $7::text[], $8::text[], $9::text[],
                     $10::text[], $11::text[], $12::text[], $13::text[], $14::text[], $15::text[])
           AS u(lesson_id, beat_id, rank, origin, section_key, doc_slug, doc_title, heading_path,
                citation_url, scope_status, corpus_version, closest_chunk_id, parts)`,
      [
        ...pair,
        batch.map((r) => r.lessonId),
        batch.map((r) => r.beatId),
        batch.map((r) => r.rank),
        batch.map((r) => r.origin),
        batch.map((r) => r.sectionKey),
        batch.map((r) => r.docSlug),
        batch.map((r) => r.docTitle),
        batch.map((r) => r.headingPath),
        batch.map((r) => r.citationUrl),
        batch.map((r) => r.scopeStatus),
        batch.map((r) => r.corpusVersion),
        batch.map((r) => r.closestChunkId),
        batch.map((r) => JSON.stringify(r.parts)),
      ]
    );
  }
}
