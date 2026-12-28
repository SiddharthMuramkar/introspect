import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { publishRelease } from '@/lib/content/release-cli';
import { getStepSources, type StepSource } from '@/lib/content/step-sources';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const KEY = {
  contentReleaseId: 'rel_step_sources',
  pineconeNamespace: 'ns_step_sources',
  lessonId: 'topic-1-3-lesson-3',
  beatId: 'beat_1',
};

const pinned: StepSource = {
  rank: 1,
  origin: 'pinned',
  sectionKey: 'agent-sdk/hooks#outputs',
  docSlug: 'agent-sdk/hooks',
  docTitle: 'Hooks',
  headingPath: 'Hooks > Outputs',
  citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
  scopeStatus: 'core',
  corpusVersion: '2026-12-20',
  closestChunkId: 'agent-sdk/hooks#outputs#001',
  parts: [0, 1].map((n) => ({
    chunkId: `agent-sdk/hooks#outputs#00${n}`,
    chunkIndex: n,
    contentSha256: `sha_${n}`,
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
    text: `Part ${n}. ${'A long passage. '.repeat(60)}`,
  })),
};
const guide: StepSource = {
  ...pinned,
  rank: 2,
  origin: 'exam_guide',
  sectionKey: 'exam-guide/ccar-f-v1.2#page-7-task-statement-15',
  docSlug: 'exam-guide/ccar-f-v1.2',
  closestChunkId: 'g#000',
  parts: [{ ...pinned.parts[0], chunkId: 'g#000' }],
};

describe('stored Step sources', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('step_sources');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: path.resolve('content/fixtures/milestone-1'),
      releaseId: KEY.contentReleaseId,
      namespace: KEY.pineconeNamespace,
      actor: 'test',
      databaseUrl: db.connectionString,
    });
  });

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  });

  async function insert(source: StepSource): Promise<void> {
    const pool = await getDbPool();
    await pool.query(
      `INSERT INTO lesson_step_sources (
         content_release_id, pinecone_namespace, lesson_id, beat_id, rank, origin, section_key,
         doc_slug, doc_title, heading_path, citation_url, scope_status, corpus_version,
         closest_chunk_id, parts
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        ...Object.values(KEY),
        source.rank,
        source.origin,
        source.sectionKey,
        source.docSlug,
        source.docTitle,
        source.headingPath,
        source.citationUrl,
        source.scopeStatus,
        source.corpusVersion,
        source.closestChunkId,
        JSON.stringify(source.parts),
      ]
    );
  }

  it('has none for a release that was published without them', async () => {
    expect(await getStepSources(await getDbPool(), KEY)).toEqual([]);
  });

  it('returns whole passages in rank order, several parts of a section as one entry', async () => {
    await insert(guide);
    await insert(pinned);

    const pool = await getDbPool();
    expect(await getStepSources(pool, KEY)).toEqual([pinned, guide]);
    expect(await getStepSources(pool, { ...KEY, beatId: 'another_beat' })).toEqual([]);
    expect(await getStepSources(pool, { ...KEY, pineconeNamespace: 'another_ns' })).toEqual([]);
  });

  it('refuses the same section twice on one Step, and an entry without text', async () => {
    await expect(insert({ ...pinned, rank: 3 })).rejects.toThrow(/unique/i);
    await expect(
      insert({ ...pinned, rank: 4, sectionKey: 'agent-sdk/hooks#other', parts: [] })
    ).rejects.toThrow(/check constraint/i);
  });
});
