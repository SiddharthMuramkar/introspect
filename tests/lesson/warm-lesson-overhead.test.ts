import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { getActiveReleasePair } from '@/lib/content/projections';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import { getTutorSessionForLearner } from '@/lib/db/tutor-sessions';
import { startOrResumeLessonSession } from '@/lib/lesson/session-service';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  createInMemoryPineconeAdapter,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');
const RELEASE_V1 = 'rel-warm-lesson-v1';
const NAMESPACE_V1 = 'ns-warm-lesson-v1';

const LESSON_CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/hooks#outputs#000',
    score: null,
    chunkText:
      'PreToolUse hooks return hookSpecificOutput with hookEventName "PreToolUse" and permissionDecision "deny" to block tools deterministically.',
    headingPath: 'Claude Agent SDK Hooks > Hook Outputs',
    sectionKey: 'agent-sdk/hooks#outputs',
    docSlug: 'agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.5'],
    productArea: 'agent-sdk',
    scopeStatus: 'in_scope',
    symbols: ['PreToolUse', 'permissionDecision'],
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
    docTitle: 'Claude Agent SDK — Hooks',
    docVersion: '2026-12-23',
    chunkIndex: 0,
    chunkCount: 1,
  },
];

function sqlOf(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg && typeof arg === 'object' && 'text' in arg && typeof (arg as { text?: unknown }).text === 'string') {
    return (arg as { text: string }).text;
  }
  return '';
}

describe('Warm Lesson session overhead guarantees (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let learnerAId: string;
  let learnerBId: string;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('warm_lesson');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;

    await runMigrations({ connectionString: db.connectionString });
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: RELEASE_V1,
      namespace: NAMESPACE_V1,
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: RELEASE_V1,
      namespace: NAMESPACE_V1,
      actor: 'test',
      databaseUrl: db.connectionString,
    });

    const learnerA = await upsertLearnerByWorkOsUserId(
      'wos_warm_lesson_a',
      'warm-lesson-a@example.com'
    );
    const learnerB = await upsertLearnerByWorkOsUserId(
      'wos_warm_lesson_b',
      'warm-lesson-b@example.com'
    );
    learnerAId = learnerA.id;
    learnerBId = learnerB.id;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetAllTestAdapters();
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  });

  it('skips getActiveReleasePair, getTutorSessionForLearner, preload, and turn queries on warm startOrResumeLessonSession(forTutorTurn: true)', async () => {
    const fetchCoreSpy = vi.fn();
    const baseAdapter = createInMemoryPineconeAdapter(LESSON_CHUNKS, {
      namespace: NAMESPACE_V1,
    });
    setPineconeAdapter({
      async fetchCoreLessonSources(refs, opts) {
        fetchCoreSpy(refs, opts);
        return baseAdapter.fetchCoreLessonSources(refs, opts);
      },
      searchDocs: baseAdapter.searchDocs,
    });

    // Cold start creates session and marks preloaded_at
    const started = await startOrResumeLessonSession({
      learnerId: learnerAId,
      lessonId: 'topic-1-3-lesson-3',
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const sessionId = started.context.session.id;
    const existingSession = await getTutorSessionForLearner(sessionId, learnerAId);
    expect(existingSession?.preloadedAt).toBeTruthy();
    fetchCoreSpy.mockClear();

    const pool = await getDbPool();
    const activePair = await getActiveReleasePair(pool);
    expect(activePair?.contentReleaseId).toBe(RELEASE_V1);

    const querySpy = vi.spyOn(pool, 'query');

    // Standard resume by sessionId (without existingSession / activeReleasePair / forTutorTurn)
    const baseline = await startOrResumeLessonSession({
      learnerId: learnerAId,
      sessionId,
    });
    expect(baseline.ok).toBe(true);
    if (!baseline.ok) return;
    const baselineSqls = querySpy.mock.calls.map((c) => sqlOf(c[0]));

    // Standard sessionId resume MUST populate activeReleasePair in parallel so GET /api/lesson/session
    // reports the live active release alongside the session's pinned release (e.g. during rollback).
    expect(baseline.context.activeReleasePair).toEqual(activePair);
    expect(baselineSqls.filter((s) => /FROM\s+active_release\b/i.test(s))).toHaveLength(1);

    // Warm resume by lessonId must also report the live activeReleasePair
    const resumeByLesson = await startOrResumeLessonSession({
      learnerId: learnerAId,
      lessonId: 'topic-1-3-lesson-3',
    });
    expect(resumeByLesson.ok).toBe(true);
    if (!resumeByLesson.ok) return;
    expect(resumeByLesson.context.activeReleasePair).toEqual(activePair);

    // Warm Tutor-turn path with existingSession + activeReleasePair + forTutorTurn: true
    querySpy.mockClear();
    const fast = await startOrResumeLessonSession({
      learnerId: learnerAId,
      sessionId,
      existingSession: existingSession!,
      activeReleasePair: activePair,
      forTutorTurn: true,
    });
    expect(fast.ok).toBe(true);
    if (!fast.ok) return;
    const fastSqls = querySpy.mock.calls.map((c) => sqlOf(c[0]));

    // Identical lesson/messages/surfaces/citations/progress/outOfScopeRules/activeReleasePair
    expect(fast.context.runningTurn).toBeNull();
    expect(fast.context.latestIncompleteTurn).toBeNull();
    expect(fast.context).toEqual({
      ...baseline.context,
      runningTurn: null,
      latestIncompleteTurn: null,
    });

    // Strictly fewer queries & zero skipped-table reads
    // Warm Lesson fast path runs 10 queries in ONE Promise.all (5 inside getPublicLesson + messages +
    // surfaces + citations + progress + courses), vs 14 on standard warm sessionId load
    // (which includes active_release in parallel in the same Promise.all wave,
    // down from 21 queries across 9 sequential RTTs before this optimization).
    expect(baselineSqls).toHaveLength(14);
    expect(fastSqls).toHaveLength(10);
    expect(fastSqls.length).toBeLessThan(baselineSqls.length);
    expect(baselineSqls.filter((s) => /FROM\s+tutor_sessions\b/i.test(s))).toHaveLength(1);
    expect(baselineSqls.filter((s) => /FROM\s+turns\b/i.test(s))).toHaveLength(2);
    expect(fastSqls.filter((s) => /FROM\s+active_release\b/i.test(s))).toHaveLength(0);
    expect(fastSqls.filter((s) => /FROM\s+tutor_sessions\b/i.test(s))).toHaveLength(0);
    expect(fastSqls.filter((s) => /FROM\s+turns\b/i.test(s))).toHaveLength(0);
    expect(fastSqls.filter((s) => /FROM\s+exam_domains\b/i.test(s))).toHaveLength(0);
    expect(fetchCoreSpy).not.toHaveBeenCalled();

    // Ownership enforcement: mismatched existingSession cannot read another learner's session
    const crossLearner = await startOrResumeLessonSession({
      learnerId: learnerBId,
      sessionId,
      existingSession: existingSession!,
      activeReleasePair: activePair,
      forTutorTurn: true,
    });
    expect(crossLearner).toEqual({
      ok: false,
      code: 'SESSION_NOT_FOUND',
      error: 'Session not found',
    });

    // Reusing activeReleasePair when creating a new session avoids querying active_release
    querySpy.mockClear();
    const createdForB = await startOrResumeLessonSession({
      learnerId: learnerBId,
      lessonId: 'topic-1-3-lesson-3',
      activeReleasePair: activePair,
    });
    expect(createdForB.ok).toBe(true);
    if (createdForB.ok) {
      expect(createdForB.context.session.pinnedContentReleaseId).toBe(RELEASE_V1);
      expect(createdForB.context.activeReleasePair).toEqual(activePair);
    }
    const createSqls = querySpy.mock.calls.map((c) => sqlOf(c[0]));
    expect(createSqls.filter((s) => /FROM\s+active_release\b/i.test(s))).toHaveLength(0);
  });
});
