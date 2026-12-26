import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import { startAssessmentAttempt, submitAttempt } from '@/lib/assessments/service';
import { getCourseOutline, getPublicAssessmentForm, getPublicLesson } from '@/lib/content/projections';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import { getCourseHomeForLearner, getTopicDetailForLearner } from '@/lib/course/home-service';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

/**
 * Deploys don't run migrations. New code must keep serving Learners on a database that
 * hasn't had migrations 0018 (`items.teaching_steps_json`) and 0019
 * (`assessment_forms.after_lesson_id`) yet.
 */
describe('Learner pages on a database without migrations 0018 and 0019', () => {
  let db: IsolatedTestDatabase;
  const previous = { url: process.env.DATABASE_URL, unpooled: process.env.DATABASE_URL_UNPOOLED };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('pre_migration');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });
    const release = {
      releaseId: 'rel_pre_migration',
      namespace: 'ns_pre_migration',
      actor: 'pre-migration-test',
      databaseUrl: db.connectionString,
    };
    await publishRelease({ dir: path.resolve(process.cwd(), 'content/fixtures/milestone-1'), ...release });
    await activateRelease(release);
    await dbQuery('ALTER TABLE items DROP COLUMN teaching_steps_json CASCADE');
    await dbQuery('ALTER TABLE assessment_forms DROP COLUMN after_lesson_id CASCADE');
  });

  afterAll(async () => {
    await closeDbPools();
    process.env.DATABASE_URL = previous.url;
    process.env.DATABASE_URL_UNPOOLED = previous.unpooled;
    await db.drop();
  });

  it('serves the Course, a Topic, a Lesson and a Topic Test', async () => {
    const pool = await getDbPool();
    const learner = await dbQuery<{ id: string }>(
      `INSERT INTO learners (workos_user_id, email) VALUES ('wos_pre_migration', 'pre-migration@example.com') RETURNING id`
    );
    const learnerId = learner.rows[0].id;

    expect(await getCourseOutline(pool)).not.toBeNull();
    expect(await getCourseHomeForLearner(pool, learnerId)).toBeTruthy();
    expect(await getTopicDetailForLearner(pool, learnerId, 'topic-1-3')).not.toBeNull();
    const lesson = await getPublicLesson(pool, 'topic-1-3-lesson-3');
    expect(lesson?.nextStep).toMatchObject({ kind: 'topic_test', formId: 'tt-1-3-end' });
    expect(await getPublicAssessmentForm(pool, 'tt-1-3-end')).toMatchObject({ afterLessonId: null });

    const started = await startAssessmentAttempt({ learnerId, formId: 'tt-1-3-end' });
    if (!('attemptId' in started)) throw new Error(`start failed: ${JSON.stringify(started)}`);
    await submitAttempt({ learnerId, attemptId: started.attemptId });
    const results = await getAttemptResultsForLearner(learnerId, started.attemptId);
    expect(results.ok).toBe(true);
  });
});
