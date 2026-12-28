import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { GET as lessonSession } from '@/app/api/lesson/session/route';
import { POST as tutor } from '@/app/api/tutor/route';
import { runMigrations } from '@/lib/db/migrate';
import { dbQuery, closeDbPools } from '@/lib/db/pool';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { getKnowledgeIndex, fetchCoreLessonSources, searchDocs } from '@/lib/pinecone/client';
import { mintTestSessionToken, TEST_SESSION_COOKIE_NAME, setPineconeAdapter } from '@/lib/testing/adapters';
import type { SessionStateResponse, DataTurnStatusPayload } from '@/lib/contracts';
import { createIsolatedTestDatabase, DEFAULT_LOCAL_TEST_POSTGRES_URL } from '../../tests/helpers/pg-test-db';
import { writeJsonAtomic } from '../lib/eval-run';
import { cases, type Question } from './cases';

const origin = 'http://127.0.0.1:3199';

async function beginSession(q: Question) {
  const token = mintTestSessionToken({ workosUserId: 'beginner-' + randomUUID() });
  const headers = { Cookie: TEST_SESSION_COOKIE_NAME + '=' + token, Origin: origin, 'Content-Type': 'application/json' };
  const beatIndex = q.step - 1;
  const url = origin + '/api/lesson/session?lessonId=' + q.lessonId + '&beatIndex=' + beatIndex;
  const res = await lessonSession(new Request(url, { headers }));
  if (!res.ok) throw new Error(q.id + ': Lesson session failed ' + res.status);
  const session: SessionStateResponse = await res.json();
  if (session.progress?.currentBeatIndex !== beatIndex) {
    throw new Error(q.id + ': wrong Step ' + session.progress?.currentBeatIndex);
  }
  if (!session.citations.length) throw new Error(q.id + ': missing Step sources');
  return { session, headers };
}

export async function collect(out: string, namespace: string, privateDir: string, sourcesOnly: boolean) {
  const admin = new URL(process.env.TEST_DATABASE_URL || DEFAULT_LOCAL_TEST_POSTGRES_URL);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(admin.hostname) || admin.search) {
    throw new Error('Use a local PostgreSQL server for TEST_DATABASE_URL.');
  }
  if (!process.env.PINECONE_API_KEY || !process.env.PINECONE_INDEX_HOST) throw new Error('Pinecone read access is required');
  if (!sourcesOnly && !process.env.LITHOSAI_API_KEY) throw new Error('Set LITHOSAI_API_KEY');
  const db = await createIsolatedTestDatabase('beginner');
  try {
    Object.assign(process.env, { DATABASE_URL: db.connectionString, DATABASE_URL_UNPOOLED: db.connectionString, APP_ORIGIN: origin });
    await runMigrations({ connectionString: db.connectionString });
    const options = { releaseId: 'beginner-baseline', namespace, privateDir, databaseUrl: db.connectionString, releaseProfile: 'fixture_slice' as const };
    await publishRelease({ ...options, dir: 'content', requireApprovals: false });
    await activateRelease(options);
    setPineconeAdapter({
      fetchCoreLessonSources,
      searchDocs: params => searchDocs({ ...params, mode: 'rrf2' }),
    });

    await mkdir(out, { recursive: true });
    const sources: Record<string, string[]> = {};
    for (const q of cases.questions) {
      const { session } = await beginSession(q);
      sources[q.id] = session.citations.map(c => c.sectionKey);
      console.error(q.id, sources[q.id].length);
    }
    await writeJsonAtomic(out + '/sources.json', sources);
  } finally {
    await closeDbPools();
    await db.drop();
  }
}
