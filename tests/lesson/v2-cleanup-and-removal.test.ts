import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { GET as sessionGet } from '@/app/api/lesson/session/route';
import { POST as progressPost } from '@/app/api/lesson/progress/route';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import type { RetrievedChunk } from '@/lib/pinecone/client';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const REPO_ROOT = path.resolve(process.cwd());
const APP_ORIGIN = 'http://127.0.0.1:3199';
const MILESTONE_1_DIR = path.resolve(REPO_ROOT, 'content/fixtures/milestone-1');

const CHUNKS: RetrievedChunk[] = [
  {
    id: 'agent-sdk/hooks#outputs#000',
    score: null,
    chunkText: 'PreToolUse hooks return permissionDecision: "deny" before tool execution.',
    headingPath: 'Claude Agent SDK > Hooks > Outputs',
    sectionKey: 'agent-sdk/hooks#outputs',
    docSlug: 'agent-sdk/hooks',
    sourcePortal: 'code_docs',
    examDomains: ['d1'],
    taskStatements: ['1.5'],
    scopeStatus: 'in_scope',
    docTitle: 'Claude Agent SDK — Hooks',
    citationUrl: 'https://code.claude.com/docs/en/agent-sdk/hooks#outputs',
    docVersion: '2026-12-25',
    productArea: 'agent-sdk',
    symbols: [],
    chunkIndex: 0,
    chunkCount: 1,
  },
];

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

describe('Ticket #73 — Legacy Lesson path, prototype, skip/follow-up & fallback removal', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t73_cleanup');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;
    await closeDbPools();
    await runMigrations({ connectionString: db.connectionString });
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  beforeEach(() => {
    resetAllTestAdapters();
    setPineconeAdapter(createInMemoryPineconeAdapter(CHUNKS, { namespace: 'ns-t73-clean' }));
  });

  it('has deleted all legacy Lesson workspace, prototype Lesson, prototype Tutor engine, and legacy store files', () => {
    const deletedFiles = [
      'src/components/lesson/LessonWorkspace.tsx',
      'src/components/lesson/TelemetryDrawer.tsx',
      'src/app/prototype/lesson-1-3/page.tsx',
      'src/lib/ai/tutor-agent.ts',
      'src/lib/db/store.ts',
      'src/lib/lesson/lesson-1-3-blueprint.ts',
    ];
    for (const rel of deletedFiles) {
      expect(fs.existsSync(path.join(REPO_ROOT, rel)), `${rel} must be deleted`).toBe(false);
    }
  });

  it('removes legacy prototype LESSON_ID / LESSON_TITLE constants and returns 400 when GET /api/lesson/session omits lessonId and sessionId', async () => {
    const contractsModule = (await import('@/lib/contracts')) as Record<string, unknown>;
    expect(contractsModule.LESSON_ID).toBeUndefined();
    expect(contractsModule.LESSON_TITLE).toBeUndefined();

    const token = mintTestSessionToken({
      workosUserId: 'wos_t73_missing_lesson_id',
      email: 'missing-lesson@example.com',
    });

    const missingRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(missingRes.status).toBe(400);
    const missingBody = (await missingRes.json()) as { code?: string };
    expect(missingBody.code).toBe('MISSING_LESSON_ID');
  });

  it('returns 503 NO_ACTIVE_RELEASE from GET /api/lesson/session when no release is published (no legacy prototype fallback)', async () => {
    const token = mintTestSessionToken({
      workosUserId: 'wos_t73_no_release',
      email: 'norelease@example.com',
    });

    const res = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { code?: string };
    expect(body.code).toBe('NO_ACTIVE_RELEASE');
  });

  it('rejects removed skip_beat, add_followup, and save_follow_up actions with HTTP 400', async () => {
    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId: 'rel-t73-clean-v1',
      namespace: 'ns-t73-clean',
      releaseProfile: 'fixture_slice',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-t73-clean-v1',
      namespace: 'ns-t73-clean',
      releaseProfile: 'fixture_slice',
      databaseUrl: db.connectionString,
    });
    clearImmutableReleaseCachesForTests(await getDbPool());

    const token = mintTestSessionToken({
      workosUserId: 'wos_t73_actions',
      email: 'actions@example.com',
    });

    const openRes = await sessionGet(
      new Request(`${APP_ORIGIN}/api/lesson/session?lessonId=topic-1-3-lesson-3`, {
        headers: { Cookie: cookieHeader(token) },
      })
    );
    expect(openRes.status).toBe(200);
    const { sessionId } = (await openRes.json()) as { sessionId: string };

    for (const payload of [
      { sessionId, action: 'skip_beat', reason: 'removed' },
      { sessionId, action: 'add_followup', note: 'removed' },
      { sessionId, action: 'save_follow_up', note: 'removed' },
    ]) {
      const res = await progressPost(
        new Request(`${APP_ORIGIN}/api/lesson/progress`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: APP_ORIGIN,
            Cookie: cookieHeader(token),
          },
          body: JSON.stringify(payload),
        })
      );
      expect(res.status, `action "${payload.action}" must return 400`).toBe(400);
    }
  });
});
