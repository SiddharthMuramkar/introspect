import path from 'node:path';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import type { SessionStateResponse } from '@/lib/contracts';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import { CURRENT_LESSON_PRELOAD_VERSION } from '@/lib/db/tutor-sessions';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3271';
const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const LESSON_ID = 'topic-1-3-lesson-3';
const V1 = { releaseId: 'rel-load-race-v1', namespace: 'ns-load-race-v1' };
const V2 = { releaseId: 'rel-load-race-v2', namespace: 'ns-load-race-v2' };
const QUIZ_SURFACES_SQL = `surface_id IN (
  SELECT surface_id FROM surfaces
   WHERE session_id = $1 AND widget_kind = 'concept_check'
   ORDER BY display_order DESC LIMIT 1
)`;

describe('Lesson session load while another request moves the session to a new release (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  /** Plays the concurrent request (another tab) by holding and changing rows mid-load. */
  let otherTab: Client;
  let learnerSeq = 0;
  let workosUserId: string;

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('load_race');
    vi.stubEnv('DATABASE_URL', db.connectionString);
    vi.stubEnv('DATABASE_URL_UNPOOLED', db.connectionString);
    vi.stubEnv('APP_ORIGIN', APP_ORIGIN);
    await runMigrations({ connectionString: db.connectionString });
    for (const release of [V1, V2]) {
      await publishRelease({
        dir: MILESTONE_1_DIR,
        ...release,
        actor: 'test',
        databaseUrl: db.connectionString,
      });
    }
  });

  beforeEach(async () => {
    learnerSeq += 1;
    workosUserId = `wos_load_race_${learnerSeq}`;
    otherTab = new Client({ connectionString: db.connectionString });
    await otherTab.connect();
    await activateRelease({ ...V1, actor: 'test', databaseUrl: db.connectionString });
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: V1.namespace }));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    resetAllTestAdapters();
    await otherTab.end();
  });

  afterAll(async () => {
    await closeDbPools();
    vi.unstubAllEnvs();
    await db.drop();
  });

  function cookie(): string {
    const token = mintTestSessionToken({ workosUserId, email: `${workosUserId}@example.com` });
    return `${TEST_SESSION_COOKIE_NAME}=${token}`;
  }

  function loadSession(query: string): Promise<Response> {
    return sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?${query}`, { headers: { Cookie: cookie() } })
    );
  }

  /** Opens the Lesson quiz on V1, then drops one quiz surface so the next load must reopen it. */
  async function openQuizWithOneMissingSurface(): Promise<string> {
    const opened = (await (
      await loadSession(`lessonId=${LESSON_ID}`)
    ).json()) as SessionStateResponse;
    const started = await progressPost(
      new Request(`${APP_ORIGIN}/api/lesson/progress`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, Cookie: cookie() },
        body: JSON.stringify({ sessionId: opened.sessionId, action: 'start_quiz' }),
      })
    );
    expect(started.status).toBe(200);
    const dropped = await dbQuery(
      `DELETE FROM surfaces WHERE session_id = $1 AND ${QUIZ_SURFACES_SQL}`,
      [opened.sessionId]
    );
    expect(dropped.rowCount).toBe(1);
    return opened.sessionId;
  }

  async function untilWaitingOnLock(count: number): Promise<void> {
    for (let i = 0; i < 1_000; i += 1) {
      const res = await dbQuery<{ waiting: number }>(
        `SELECT COUNT(*)::int AS waiting
           FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'`
      );
      if (res.rows[0].waiting >= count) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(`expected ${count} backend(s) waiting on a lock`);
  }

  async function expectQuizLoadedOn(res: Response, releaseId: string): Promise<void> {
    expect(res.status).toBe(200);
    const body = (await res.json()) as SessionStateResponse;
    expect(body.pinnedContentReleaseId).toBe(releaseId);
    expect(body.lessonView).toBe('quiz');
    expect(body.widgetErrors ?? []).toEqual([]);
    const openIds = new Set(body.surfaces.map((s) => s.surfaceId));
    expect(body.quizQuestions).toHaveLength(3);
    expect(body.quizQuestions?.filter((q) => !openIds.has(q.surfaceId))).toEqual([]);
  }

  it.each([
    ['a warm load by sessionId', (id: string) => `sessionId=${id}`, true],
    ['a warm load by lessonId', () => `lessonId=${LESSON_ID}`, true],
    ['a load that still needs its source preload', (id: string) => `sessionId=${id}`, false],
  ])('retries %s on the new release instead of returning 500', async (_label, query, preloaded) => {
    const sessionId = await openQuizWithOneMissingSurface();
    if (!preloaded) {
      await dbQuery(`UPDATE tutor_sessions SET preloaded_at = NULL WHERE id = $1`, [sessionId]);
    }

    await otherTab.query('BEGIN');
    await otherTab.query(`SELECT id FROM tutor_sessions WHERE id = $1 FOR UPDATE`, [sessionId]);
    const load = loadSession(query(sessionId));
    await untilWaitingOnLock(1);

    // V2 is activated and the other tab's migration commits while this load is in flight.
    await otherTab.query(
      `UPDATE active_release SET content_release_id = $1, pinecone_namespace = $2`,
      [V2.releaseId, V2.namespace]
    );
    await otherTab.query(
      `UPDATE tutor_sessions
          SET pinned_content_release_id = $2, pinned_corpus_namespace = $3
        WHERE id = $1`,
      [sessionId, V2.releaseId, V2.namespace]
    );
    await otherTab.query('COMMIT');

    await expectQuizLoadedOn(await load, V2.releaseId);
  });

  it('retries when the release changes again right after this load migrated the session', async () => {
    const sessionId = await openQuizWithOneMissingSurface();
    await activateRelease({ ...V2, actor: 'test', databaseUrl: db.connectionString });

    // Queue on the session row: other tab holds it, this load's migration waits first, and a
    // third request that moves the session off V2 waits second.
    const thirdRequest = new Client({ connectionString: db.connectionString });
    await thirdRequest.connect();
    try {
      await otherTab.query('BEGIN');
      await otherTab.query(`SELECT id FROM tutor_sessions WHERE id = $1 FOR UPDATE`, [sessionId]);
      const load = loadSession(`sessionId=${sessionId}`);
      await untilWaitingOnLock(1);
      const movedOffV2 = thirdRequest.query(
        `UPDATE tutor_sessions
            SET pinned_content_release_id = $2, pinned_corpus_namespace = $3
          WHERE id = $1`,
        [sessionId, V1.releaseId, V1.namespace]
      );
      await untilWaitingOnLock(2);
      await otherTab.query('COMMIT');

      await movedOffV2;
      await expectQuizLoadedOn(await load, V2.releaseId);
    } finally {
      await thirdRequest.end();
    }
  });

  it('moves one step forward and opens its widgets when the release changes mid-navigation', async () => {
    const opened = (await (
      await loadSession(`lessonId=${LESSON_ID}`)
    ).json()) as SessionStateResponse;
    const { sessionId } = opened;
    const goForward = () =>
      progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Origin: APP_ORIGIN, Cookie: cookie() },
          body: JSON.stringify({ sessionId, action: 'advance_beat' }),
        })
      );
    // Steps 1 and 2 share a widget; step 3 is the first that has to open a new one.
    expect((await goForward()).status).toBe(200);

    // Citations are read after the step change commits and before its widgets are opened.
    await otherTab.query('BEGIN');
    await otherTab.query('LOCK TABLE citations IN ACCESS EXCLUSIVE MODE');
    const advance = goForward();
    await untilWaitingOnLock(1);
    await otherTab.query(
      `UPDATE active_release SET content_release_id = $1, pinecone_namespace = $2`,
      [V2.releaseId, V2.namespace]
    );
    await otherTab.query(
      `UPDATE tutor_sessions
          SET pinned_content_release_id = $2, pinned_corpus_namespace = $3
        WHERE id = $1`,
      [sessionId, V2.releaseId, V2.namespace]
    );
    await otherTab.query('COMMIT');

    const res = await advance;
    expect(res.status).toBe(200);
    const body = (await res.json()) as SessionStateResponse;
    expect(body.pinnedContentReleaseId).toBe(V2.releaseId);
    expect(body.progress?.currentBeatIndex).toBe(2);
    expect(body.widgetErrors ?? []).toEqual([]);
    expect(body.surfaces.length).toBeGreaterThan(opened.surfaces.length);
  });

  it('does not start a release migration when a concurrent request created the session with a running Tutor turn', async () => {
    const learner = await upsertLearnerByWorkOsUserId(workosUserId, `${workosUserId}@example.com`);
    const sessionId = `tsess_load_race_${learnerSeq}`;
    const pinecone = createInMemoryPineconeAdapter([], { namespace: V2.namespace });
    const fetchSources = vi.spyOn(pinecone, 'fetchCoreLessonSources');
    setPineconeAdapter(pinecone);

    // The other request created the V1 session and admitted a turn just before V2 went live;
    // its commit lands after this load looked for a session and found none.
    await otherTab.query('BEGIN');
    await otherTab.query(
      `INSERT INTO tutor_sessions (
         id, learner_id, session_kind, lesson_id, pinned_content_release_id,
         pinned_corpus_namespace, current_beat_index, preloaded_at, preload_version
       ) VALUES ($1, $2, 'lesson', $3, $4, $5, 0, now(), $6)`,
      [
        sessionId,
        learner.id,
        LESSON_ID,
        V1.releaseId,
        V1.namespace,
        CURRENT_LESSON_PRELOAD_VERSION,
      ]
    );
    await otherTab.query(
      `INSERT INTO turns (
         id, session_id, learner_id, logical_turn_id, generation, status,
         lease_expires_at, resolved_namespace
       ) VALUES ($1, $2, $3, 'lt_load_race', 1, 'running', now() + interval '2 minutes', $4)`,
      [`turn_load_race_${learnerSeq}`, sessionId, learner.id, V1.namespace]
    );
    await activateRelease({ ...V2, actor: 'test', databaseUrl: db.connectionString });

    const load = loadSession(`lessonId=${LESSON_ID}`);
    await untilWaitingOnLock(1);
    await otherTab.query('COMMIT');

    const res = await load;
    expect(res.status).toBe(200);
    const body = (await res.json()) as SessionStateResponse;
    expect(body.sessionId).toBe(sessionId);
    expect(body.pinnedContentReleaseId).toBe(V1.releaseId);
    expect(body.activeTurnId).toBe(`turn_load_race_${learnerSeq}`);
    // Migration would only be deferred under the learner lock, after a wasted source fetch.
    expect(fetchSources).not.toHaveBeenCalled();
  });
});
