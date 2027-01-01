import crypto from 'node:crypto';
import path from 'node:path';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import {
  getAttemptForLearner,
  saveAttemptResponse,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import { getExamContract } from '@/lib/content/exam-contracts';
import { loadContentRelease, type LoadedContentRelease } from '@/lib/content/loader';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import { computeLearnerMastery } from '@/lib/mastery';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { loadReleaseAnswerKeys, type ItemKeyMeta } from '../mocks/mock-fixture';

/**
 * Topic 8 of Architect – Professional belongs to the area "Evaluation, Testing, and Optimization",
 * but its first Lesson also teaches an Integration skill. These tests put a made-up Topic Test on
 * the real syllabus and the real Lesson (#268).
 */
const RELEASE = 'rel-268-cross-area';
const TOPIC = 'ccarp-fix-a-live-app';
const FORM = 'ccarp-tt-made-up-268';
const LESSON = 'ccarp-make-slow-answers-faster';
const INTEGRATION_SKILL = 'ccarp-relieving-the-binding-performance-constraint';
const INTEGRATION = 'ccarp-d3';
const TESTING = 'ccarp-d4';

/** One question on the Integration skill, then one on each other skill of the Topic. */
const QUESTIONS = [
  { skill: INTEGRATION_SKILL, lesson: LESSON, beat: 'beat_4_fix_the_broken_limit' },
  {
    skill: 'ccarp-root-cause-isolation-from-logs-and-traces',
    lesson: 'ccarp-find-the-real-cause',
    beat: 'beat_2_first_wrong_step',
  },
  {
    skill: 'ccarp-cost-and-latency-optimization',
    lesson: LESSON,
    beat: 'beat_1_split_the_wait',
  },
  {
    skill: 'ccarp-model-version-migration',
    lesson: 'ccarp-move-to-a-new-model',
    beat: 'beat_2_compare_by_group',
  },
] as const;

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');

/** The plain line of a skill. It lives in the Exam contract, as in a real release. */
const labelOf = (skill: string) =>
  getExamContract('ccar-p', '1.1').taskStatements.find((ts) => ts.taskStatementId === skill)!
    .learner_label;

async function seed(pool: Pool, { syllabus, lessons }: LoadedContentRelease) {
  const insert = (table: string, row: Record<string, unknown>) => {
    const columns = Object.keys(row);
    return pool.query(
      `INSERT INTO ${table} (${columns.join(', ')})
       VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
      Object.values(row)
    );
  };
  await insert('content_releases', {
    id: RELEASE,
    exam_id: 'ccar-p',
    manifest_hash: sha256(RELEASE),
    version_label: RELEASE,
    status: 'published',
    manifest_json: '{}',
  });
  const release = { content_release_id: RELEASE };
  await insert('release_pairs', {
    ...release,
    pinecone_namespace: RELEASE,
    corpus_version: '2027-01-01',
  });
  await insert('courses', {
    ...release,
    course_id: syllabus.course_id,
    title: syllabus.title,
    exam_code: syllabus.exam_code,
    exam_guide_version: syllabus.exam_guide_version,
    summary: syllabus.summary,
    metadata_json: '{}',
  });
  for (const d of syllabus.exam_domains) {
    await insert('exam_domains', {
      ...release,
      domain_id: d.domain_id,
      course_id: syllabus.course_id,
      title: d.title,
      weight_percent: d.weight_percent,
      display_order: d.display_order,
    });
  }
  for (const ts of syllabus.task_statements) {
    await insert('task_statements', {
      ...release,
      task_statement_id: ts.task_statement_id,
      domain_id: ts.domain_id,
      title: ts.title,
      description: ts.description,
      exam_guide_version: ts.exam_guide_version,
      display_order: ts.display_order,
      learner_label: labelOf(ts.task_statement_id),
    });
  }
  for (const topic of syllabus.topics) {
    await insert('topics', {
      ...release,
      topic_id: topic.topic_id,
      domain_id: topic.domain_id,
      title: topic.title,
      summary: topic.summary,
      display_order: topic.display_order,
    });
    for (const [idx, skill] of topic.task_statement_ids.entries()) {
      await insert('topic_task_statements', {
        ...release,
        topic_id: topic.topic_id,
        task_statement_id: skill,
        display_order: idx + 1,
      });
    }
  }
  for (const { lesson } of lessons.filter((l) => l.lesson.topic_id === TOPIC)) {
    await insert('lessons', {
      ...release,
      lesson_id: lesson.lesson_id,
      topic_id: lesson.topic_id,
      title: lesson.title,
      slug: lesson.slug,
      display_order: lesson.display_order,
      is_lab: lesson.is_lab,
      blueprint_json: JSON.stringify(lesson),
      content_sha256: sha256(JSON.stringify(lesson)),
    });
  }
  await insert('assessment_forms', {
    ...release,
    form_id: FORM,
    stable_form_id: FORM,
    form_kind: 'topic_test',
    topic_id: TOPIC,
    title: FORM,
    slug: FORM,
    display_order: 1,
    form_role: 'end_of_topic',
  });
  for (const [idx, question] of QUESTIONS.entries()) {
    const itemId = `${FORM}-item-${idx + 1}`;
    await insert('items', {
      ...release,
      item_id: itemId,
      content_version: 1,
      content_sha256: sha256(itemId),
      item_kind: 'topic_test',
      slot_id: `${itemId}-slot`,
      primary_task_statement_id: question.skill,
      secondary_task_statement_ids: [],
      difficulty: 'applied',
      stem_markdown: `Made-up question ${idx + 1}.`,
      source_refs_json: '[]',
      teaching_steps_json: JSON.stringify([{ lesson_id: question.lesson, beat_id: question.beat }]),
      status: 'active',
    });
    const optionIds = [1, 2, 3, 4].map((n) => `${itemId}-opt-${n}`);
    for (const [optIdx, optionId] of optionIds.entries()) {
      await insert('item_options', {
        ...release,
        item_id: itemId,
        option_id: optionId,
        text_markdown: `Choice ${optIdx + 1}`,
        distractor_flaw_type: optIdx === 0 ? null : 'over_engineering',
        display_order: optIdx + 1,
      });
    }
    await insert('item_keys', {
      ...release,
      item_id: itemId,
      correct_option_id: optionIds[0],
      per_option_rationales_json: JSON.stringify(
        Object.fromEntries(optionIds.map((id) => [id, 'Made-up reason.']))
      ),
      explanation_summary: 'Made-up reason.',
      grading_source_refs_json: '[]',
    });
    await insert('form_items', {
      ...release,
      form_id: FORM,
      item_id: itemId,
      display_order: idx + 1,
    });
  }
  await insert('active_release', {
    singleton_id: 90,
    exam_id: 'ccar-p',
    content_release_id: RELEASE,
    pinecone_namespace: RELEASE,
    live_since: new Date(),
  });
  clearImmutableReleaseCachesForTests(pool);
}

describe('an Integration question in the Topic Test of ccarp-fix-a-live-app (#268)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  let keys: Map<string, ItemKeyMeta>;
  let course: LoadedContentRelease;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    course = await loadContentRelease({
      dir: path.resolve(process.cwd(), 'content/courses/ccar-p'),
      publicOnly: true,
    });
    db = await createIsolatedTestDatabase('ccarp_cross_area_268');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });
    pool = await getDbPool();
    await seed(pool, course);
    keys = await loadReleaseAnswerKeys(db.connectionString, RELEASE);
  });

  afterAll(async () => {
    await closeDbPools();
    for (const [name, value] of Object.entries(prevEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await db?.drop();
  });

  /** A new learner answers every question, wrong only for `missedSkill`. */
  async function take(name: string, missedSkill: string | null) {
    const learner = await upsertLearnerByWorkOsUserId(`wos-268-${name}`, `268-${name}@example.com`);
    const started = await startAssessmentAttempt({
      learnerId: learner.id,
      formId: FORM,
      action: 'start',
      examContext: { examCode: 'ccar-p', releaseId: RELEASE, namespace: RELEASE },
    });
    if (!started.ok) throw new Error(`Could not start: ${started.error}`);
    const attempt = await getAttemptForLearner(learner.id, started.attemptId);
    expect(attempt!.items).toHaveLength(QUESTIONS.length);
    for (const item of attempt!.items) {
      const key = keys.get(item.itemId)!;
      const wrong = key.primaryTaskStatementId === missedSkill;
      const option = item.options.find((o) => (o.optionId === key.correctOptionId) !== wrong)!;
      const saved = await saveAttemptResponse({
        learnerId: learner.id,
        attemptId: started.attemptId,
        itemPosition: item.itemPosition,
        selectedOptionId: option.optionId,
        flagged: false,
        sequenceRev: 1,
      });
      expect(saved.ok).toBe(true);
    }
    expect((await submitAttempt({ learnerId: learner.id, attemptId: started.attemptId })).ok).toBe(
      true
    );
    const res = await getAttemptResultsForLearner(learner.id, started.attemptId, pool);
    if (!res.ok) throw new Error('Expected results');
    const home = await getCourseHomeForLearner(pool, learner.id, {
      releaseId: RELEASE,
      examCode: 'ccar-p',
    });
    return {
      results: res.results,
      mastery: await computeLearnerMastery(pool, learner.id, { examId: 'ccar-p' }),
      bars: Object.fromEntries(home.examDomains.map((d) => [d.domainId, d.mastery])),
    };
  }

  it('uses the area of each skill and the Lesson Steps as they are in the Course files', () => {
    const areaOf = new Map(
      course.syllabus.task_statements.map((ts) => [ts.task_statement_id, ts.domain_id])
    );
    const topic = course.syllabus.topics.find((t) => t.topic_id === TOPIC)!;
    expect(topic.domain_id).toBe(TESTING);
    expect([...topic.task_statement_ids].sort()).toEqual(QUESTIONS.map((q) => q.skill).sort());
    expect(QUESTIONS.map((q) => areaOf.get(q.skill))).toEqual([
      INTEGRATION,
      TESTING,
      TESTING,
      TESTING,
    ]);
    const lesson = course.lessons.find((l) => l.lesson.lesson_id === LESSON)!.lesson;
    expect(lesson.task_statement_ids).toContain(INTEGRATION_SKILL);
  });

  it('counts a miss for Integration in the results, the saved change, Mastery and the area bars', async () => {
    const { results, mastery, bars } = await take('miss', INTEGRATION_SKILL);

    expect(
      results.taskStatementBreakdown.find((row) => row.taskStatementId === INTEGRATION_SKILL)
    ).toMatchObject({ domainId: INTEGRATION, learnerLabel: labelOf(INTEGRATION_SKILL), correct: 0, total: 1 });

    const missed = results.items.filter((item) => !item.isCorrect);
    expect(missed).toHaveLength(1);
    expect(missed[0]).toMatchObject({
      primaryTaskStatementId: INTEGRATION_SKILL,
      domainId: INTEGRATION,
      topicId: TOPIC,
    });
    expect(missed[0].teachingSteps?.map((s) => [s.lessonId, s.beatId, s.stepNumber])).toEqual([
      [LESSON, 'beat_4_fix_the_broken_limit', 4],
    ]);

    expect(
      results.masteryDelta.examDomains?.map((d) => [
        d.id,
        d.before.coveredSlots,
        d.after.coveredSlots,
        d.after.correctSlots,
      ])
    ).toEqual([
      [INTEGRATION, 0, 1, 0],
      [TESTING, 0, 3, 3],
    ]);

    expect(mastery.domainsById[INTEGRATION]).toMatchObject({ coveredSlots: 1, correctSlots: 0 });
    expect(mastery.domainsById[TESTING]).toMatchObject({ coveredSlots: 3, correctSlots: 3 });
    expect(bars[INTEGRATION]).toMatchObject({ coveredSlots: 1, correctSlots: 0, accuracyPct: 0 });
    expect(bars[TESTING]).toMatchObject({ coveredSlots: 3, correctSlots: 3, accuracyPct: 100 });
  });

  it('keeps the same miss in the Mastery of Topic 8, and in no Topic of Integration', async () => {
    const { results, mastery } = await take('topic', INTEGRATION_SKILL);
    expect(results.topicId).toBe(TOPIC);
    expect(results.topicBreakdown.map((t) => [t.topicId, t.correct, t.total])).toEqual([
      [TOPIC, 3, 4],
    ]);
    expect(results.masteryDelta.topic).toMatchObject({
      id: TOPIC,
      after: { coveredSlots: 4, requiredSlots: 4, correctSlots: 3, accuracyPct: 75 },
    });
    expect(results.masteryDelta.examDomain?.id).toBe(TESTING);
    expect(mastery.topicsById[TOPIC]).toMatchObject({
      domainId: TESTING,
      coveredSlots: 4,
      correctSlots: 3,
    });
    const integrationTopics = Object.values(mastery.topicsById).filter(
      (t) => t.domainId === INTEGRATION
    );
    expect(integrationTopics.length).toBeGreaterThan(0);
    expect(integrationTopics.map((t) => t.coveredSlots)).toEqual(integrationTopics.map(() => 0));
  });

  it('gives Integration full marks when only another skill is missed', async () => {
    const { mastery } = await take('other', 'ccarp-cost-and-latency-optimization');
    expect(mastery.domainsById[INTEGRATION]).toMatchObject({ coveredSlots: 1, correctSlots: 1 });
    expect(mastery.domainsById[TESTING]).toMatchObject({ coveredSlots: 3, correctSlots: 2 });
    expect(mastery.topicsById[TOPIC]).toMatchObject({ coveredSlots: 4, correctSlots: 3 });
  });
});
