import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/lessons/does-not-exist',
}));

import LessonNotFoundPage from '@/app/lessons/[lessonId]/not-found';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import { doesLessonExistForLearner, startOrResumeLessonSession } from '@/lib/lesson/session-service';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const MILESTONE_1_DIR = path.resolve(process.cwd(), 'content/fixtures/milestone-1');

describe('Mistyped Lesson URL 404 & sanitized error (#151)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  const origDbUrl = process.env.DATABASE_URL;
  const origDbUnpooled = process.env.DATABASE_URL_UNPOOLED;
  const releaseId = 'rel_internal_secret_name_151';

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('lesson_not_found_151');
    await runMigrations({ connectionString: db.connectionString });
    pool = new Pool({ connectionString: db.connectionString });
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await closeDbPools();

    await publishRelease({
      dir: MILESTONE_1_DIR,
      releaseId,
      namespace: 'ns_lesson_404_151',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId,
      namespace: 'ns_lesson_404_151',
      databaseUrl: db.connectionString,
    });
  }, 60_000);

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = origDbUrl;
    process.env.DATABASE_URL_UNPOOLED = origDbUnpooled;
    await pool?.end();
    await db?.drop();
  });

  it('renders the Lesson unavailable page matching the wrong-Topic layout and exact copy', () => {
    const html = renderToStaticMarkup(React.createElement(LessonNotFoundPage));
    expect(html).toContain('Lesson unavailable');
    expect(html).toContain('We can&#x27;t find this lesson.');
    expect(html).toContain(
      'This lesson is not in the current course. Go back to the course to pick any topic or lesson.'
    );
    expect(html).toContain('Back to course');
    expect(html).toContain('href="/course"');
    expect(html).not.toContain('This topic');
    expect(html).not.toContain('Try again');
  });

  it('detects missing lessons and never leaks internal release IDs in LESSON_NOT_FOUND errors', async () => {
    const validExists = await doesLessonExistForLearner(pool, {
      lessonId: 'topic-1-3-lesson-3',
      learnerId: null,
    });
    const missingExists = await doesLessonExistForLearner(pool, {
      lessonId: 'topic-9-9-no-such-lesson',
      learnerId: null,
    });
    expect(validExists).toBe(true);
    expect(missingExists).toBe(false);

    const learnerRes = await pool.query<{ id: string }>(
      `INSERT INTO learners (workos_user_id, email)
       VALUES ($1, $2)
       RETURNING id`,
      ['workos_404_151', 'learner404@example.com']
    );
    const learnerId = learnerRes.rows[0].id;

    const sessionRes = await startOrResumeLessonSession({
      learnerId,
      lessonId: 'topic-9-9-no-such-lesson',
    });
    expect(sessionRes.ok).toBe(false);
    if (!sessionRes.ok) {
      expect(sessionRes.code).toBe('LESSON_NOT_FOUND');
      expect(sessionRes.error).not.toContain(releaseId);
      expect(sessionRes.error).not.toMatch(/release/i);
    }
  });
});
