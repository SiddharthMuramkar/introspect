import type { DbQueryable } from './projections';

/** Why an entry is there. A pinned exam guide passage is `pinned`; its `docSlug` tells it apart. */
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
