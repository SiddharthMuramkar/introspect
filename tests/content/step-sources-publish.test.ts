import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parse, stringify } from 'yaml';
import { loadContentRelease } from '@/lib/content/loader';
import {
  activateRelease,
  publishRelease,
  rollbackRelease,
  type PublishReleaseOptions,
} from '@/lib/content/release-cli';
import { getStepSources } from '@/lib/content/step-sources';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import { EXAM_GUIDE_V1_2_PDF_URL } from '@/lib/pinecone/corpus-manifest';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import { createInMemoryPineconeAdapter, type PineconeTestAdapter } from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const FIXTURE = path.resolve('content/fixtures/milestone-1');
const NAMESPACE = 'ns_a';

function chunk(sectionKey: string, over: Partial<RetrievedChunk> = {}): RetrievedChunk {
  const [docSlug, anchor] = sectionKey.split('#');
  return {
    id: `${sectionKey}#000`,
    score: null,
    chunkText: `${anchor} ${'official words '.repeat(60)}${anchor}`,
    headingPath: `Hooks > ${anchor}`,
    sectionKey,
    docSlug,
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.3'],
    productArea: 'agent-sdk',
    scopeStatus: 'core',
    symbols: [],
    citationUrl: `https://code.claude.com/docs/en/${docSlug}#${anchor}`,
    docTitle: 'Hooks',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
    ...over,
  };
}
const docs = [chunk('agent-sdk/hooks#outputs'), chunk('agent-sdk/hooks#matchers')];
const guide = (id: string) =>
  chunk(`exam-guide/ccar-f-v1.2#page-5-task-statement-${id}`, {
    headingPath: `Exam Guide > Task Statement ${id}: Something`,
    citationUrl: `${EXAM_GUIDE_V1_2_PDF_URL}#page=5`,
  });

/** An in-memory index that counts its searches. */
function indexOf(chunks: RetrievedChunk[]): PineconeTestAdapter & { searches: number } {
  const adapter = createInMemoryPineconeAdapter(chunks);
  const counted = {
    ...adapter,
    searches: 0,
    searchDocs: (params: Parameters<PineconeTestAdapter['searchDocs']>[0]) => {
      counted.searches += 1;
      return adapter.searchDocs(params);
    },
  };
  return counted;
}

describe('Step sources in a content release', () => {
  let db: IsolatedTestDatabase;
  let objectives: RetrievedChunk[];
  let steps: Array<{ lessonId: string; beatId: string }>;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('step_publish');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });
    const { lessons } = await loadContentRelease({ dir: FIXTURE });
    objectives = [...new Set(lessons.flatMap((l) => l.lesson.task_statement_ids))].map(guide);
    steps = lessons.flatMap(({ lesson }) =>
      lesson.teaching_beats.map((beat) => ({ lessonId: lesson.lesson_id, beatId: beat.beat_id }))
    );
  });

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  });

  const publish = (over: Partial<PublishReleaseOptions>) =>
    publishRelease({
      dir: FIXTURE,
      releaseId: 'rel_a',
      namespace: NAMESPACE,
      databaseUrl: db.connectionString,
      pineconeAdapter: indexOf([...docs, ...objectives]),
      withStepSources: true,
      ...over,
    });
  const activate = (releaseId: string, namespace = NAMESPACE) =>
    activateRelease({ releaseId, namespace, databaseUrl: db.connectionString });
  const read = async (step: { lessonId: string; beatId: string }, contentReleaseId = 'rel_a', pineconeNamespace = NAMESPACE) =>
    getStepSources(await getDbPool(), { contentReleaseId, pineconeNamespace, ...step });

  it('stores them for every Step when asked, with the full text', async () => {
    const index = indexOf([...docs, ...objectives]);
    await publish({ pineconeAdapter: index });
    expect(index.searches).toBe(steps.length);
    for (const step of steps) {
      const sources = await read(step);
      expect(sources.map((s) => s.origin)).toEqual(expect.arrayContaining(['docs', 'exam_guide']));
      expect(sources.map((s) => s.rank)).toEqual(sources.map((_, i) => i + 1));
      expect(sources.find((s) => s.sectionKey === docs[0].sectionKey)!.parts[0].text).toBe(docs[0].chunkText);
    }
  });

  it('makes no search and stores nothing for a small fixture that does not ask', async () => {
    const index = indexOf([...docs, ...objectives]);
    await publish({ releaseId: 'rel_plain', withStepSources: undefined, pineconeAdapter: index });
    expect(index.searches).toBe(0);
    expect(await read(steps[0], 'rel_plain')).toEqual([]);
    await activate('rel_plain');
  });

  it('keeps the stored rows when the same release is published again, and fills a new namespace', async () => {
    const before = await read(steps[0]);
    const newer = indexOf([chunk('agent-sdk/hooks#newer'), ...objectives]);
    expect((await publish({ pineconeAdapter: newer })).idempotentReplay).toBe(true);
    expect(await read(steps[0])).toEqual(before);

    await publish({ namespace: 'ns_b', pineconeAdapter: newer });
    expect((await read(steps[0], 'rel_a', 'ns_b'))[0].sectionKey).toBe('agent-sdk/hooks#newer');
    expect(await read(steps[0])).toEqual(before);
  });

  it('gives a release from before this change its sources when it is published again', async () => {
    expect(await read(steps[0], 'rel_plain')).toEqual([]);
    await publish({ releaseId: 'rel_plain' });
    expect(await read(steps[0], 'rel_plain')).not.toEqual([]);
  });

  it('refuses a Step without a docs passage or without an exam guide passage', async () => {
    await expect(publish({ releaseId: 'rel_no_docs', pineconeAdapter: indexOf(objectives) })).rejects.toThrow(
      /GATE3_STEP_WITHOUT_SOURCES.*no passage from the docs/
    );
    await expect(publish({ releaseId: 'rel_no_guide', pineconeAdapter: indexOf(docs) })).rejects.toThrow(
      /GATE3_STEP_WITHOUT_SOURCES.*no passage from the exam guide/
    );
    const { rows } = await (await getDbPool()).query(`SELECT 1 FROM content_releases WHERE id LIKE 'rel_no_%'`);
    expect(rows).toEqual([]);
  });

  it('refuses pinned passages that fill the room the Tutor has for sources', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-pins-'));
    try {
      await fs.cp(FIXTURE, dir, { recursive: true });
      const { lessons } = await loadContentRelease({ dir });
      const file = (await fs.readdir(dir, { recursive: true })).find((f) =>
        f.startsWith('lessons/') && f.endsWith('.yaml')
      )!;
      const lesson = parse(await fs.readFile(path.join(dir, file), 'utf8'));
      expect(lessons.map((l) => l.lesson.lesson_id)).toContain(lesson.lesson_id);
      lesson.teaching_beats[0].pinned_source_refs = [docs[0].sectionKey];
      await fs.writeFile(path.join(dir, file), stringify(lesson));

      const long = { ...docs[0], chunkText: 'word '.repeat(5_000) };
      const attempt = (first: RetrievedChunk) =>
        publish({
          dir,
          releaseId: 'rel_pins',
          requireApprovals: false,
          pineconeAdapter: indexOf([first, docs[1], ...objectives]),
        });
      await expect(attempt(long)).rejects.toThrow(/GATE3_STEP_PINS_TOO_LONG/);
      await attempt(docs[0]);
      const [first] = await read(
        { lessonId: lesson.lesson_id, beatId: lesson.teaching_beats[0].beat_id },
        'rel_pins'
      );
      expect(first).toMatchObject({ origin: 'pinned', sectionKey: docs[0].sectionKey });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps pinned and excluded tutor refs out of the published source_refs table', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-tutor-refs-'));
    try {
      await fs.cp(FIXTURE, dir, { recursive: true });
      const file = (await fs.readdir(dir, { recursive: true })).find(
        (f) => f.startsWith('lessons/') && f.endsWith('.yaml')
      )!;
      const lesson = parse(await fs.readFile(path.join(dir, file), 'utf8'));
      const customPin = chunk('claude-code/hooks#custom-pin');
      const customExclude = chunk('claude-code/hooks#custom-exclude');
      lesson.teaching_beats[0].pinned_source_refs = [customPin.sectionKey];
      lesson.teaching_beats[0].excluded_source_refs = [customExclude.sectionKey];
      await fs.writeFile(path.join(dir, file), stringify(lesson));

      await publish({
        dir,
        releaseId: 'rel_tutor_refs_sep',
        requireApprovals: false,
        pineconeAdapter: indexOf([customPin, customExclude, ...docs, ...objectives]),
      });

      const { rows } = await (await getDbPool()).query<{ ref_value: string }>(
        `SELECT ref_value FROM source_refs WHERE content_release_id = $1`,
        ['rel_tutor_refs_sep']
      );
      const storedValues = rows.map((r) => r.ref_value);
      expect(storedValues).not.toContain(customPin.sectionKey);
      expect(storedValues).not.toContain(customExclude.sectionKey);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('checks the stored rows on activation without searching, and keeps them after a rollback', async () => {
    const before = await read(steps[0]);
    const index = indexOf([]);
    await activateRelease({
      releaseId: 'rel_a',
      namespace: NAMESPACE,
      databaseUrl: db.connectionString,
      pineconeAdapter: index,
    });
    expect(index.searches).toBe(0);
    await activate('rel_a', 'ns_b');
    expect((await rollbackRelease({ databaseUrl: db.connectionString })).active.pineconeNamespace).toBe(NAMESPACE);
    expect(await read(steps[0])).toEqual(before);
    expect(await read(steps[0], 'rel_a', 'ns_b')).not.toEqual([]);
  });

  it('does not activate a release whose stored rows are gone', async () => {
    const pool = await getDbPool();
    await pool.query(
      `DELETE FROM lesson_step_sources WHERE pinecone_namespace = 'ns_b' AND lesson_id = $1 AND beat_id = $2`,
      [steps[0].lessonId, steps[0].beatId]
    );
    await expect(activate('rel_a', 'ns_b')).rejects.toThrow(/GATE3_STEP_WITHOUT_SOURCES/);
    await pool.query(`DELETE FROM lesson_step_sources WHERE pinecone_namespace = 'ns_b'`);
    await expect(activate('rel_a', 'ns_b')).rejects.toThrow(/GATE3_STEP_WITHOUT_SOURCES/);
  });
});
