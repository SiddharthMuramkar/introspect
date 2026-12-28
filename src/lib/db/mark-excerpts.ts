import { dbQuery } from './pool';

export interface MarkExcerptRow {
  index: number;
  mark: string;
  excerpt: string;
}

/**
 * Not tied to the running message: a row whose mark never reached the reply matches nothing, and a
 * stop on another server must not lose the place of a mark the Learner already saw.
 */
export async function saveMarkExcerpt(sessionId: string, row: MarkExcerptRow): Promise<void> {
  await dbQuery(
    `INSERT INTO citation_mark_excerpts (session_id, citation_index, mark, excerpt)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (session_id, citation_index, mark) DO UPDATE SET excerpt = EXCLUDED.excerpt`,
    [sessionId, row.index, row.mark, row.excerpt]
  );
}

/** A column for a query on `citations`, so that reading them stays one query. */
export const MARK_EXCERPTS_COLUMN = `(
  SELECT jsonb_agg(jsonb_build_object('mark', m.mark, 'excerpt', m.excerpt) ORDER BY m.created_at)
    FROM citation_mark_excerpts m
   WHERE m.session_id = citations.session_id AND m.citation_index = citations.citation_index
) AS mark_excerpts`;
