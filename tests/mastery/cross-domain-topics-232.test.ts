import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import {
  getAttemptForLearner,
  saveAttemptResponse,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import { SyllabusSchema, type SyllabusDocument } from '@/lib/content/schemas';
import { getCourseHomeForLearner, getTopicDetailForLearner } from '@/lib/course/home-service';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import { computeLearnerMastery } from '@/lib/mastery';
import {
  getOpenReviewFlagsForLearner,
  recordMockResultAndReviewFlagsInTx,
} from '@/lib/mocks/review-flags';
import { loadCrossDomainSyllabus, readCrossDomainSyllabusYaml } from '../helpers/cross-domain-course';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { loadReleaseAnswerKeys, type ItemKeyMeta } from '../mocks/mock-fixture';

const REL_STUDY_ORDER = 'rel-232-study-order';
const REL_GUIDE_ORDER = 'rel-232-guide-order';

/** Each form lists the Task Statement that every one of its questions tests. */
const FORMS: ReadonlyArray<{ formId: string; topicId: string | null; tests: readonly string[] }> = [
  // Owned by area 1, but every question tests area 2.
  {
    formId: 'demof-tt-loop-1',
    topicId: 'demof-request-loop',
    tests: ['demof-ts-2', 'demof-ts-2', 'demof-ts-2', 'demof-ts-2'],
  },
  // Owned by area 1, and tests both areas.
  {
    formId: 'demof-tt-loop-2',
    topicId: 'demof-request-loop',
    tests: ['demof-ts-1', 'demof-ts-1', 'demof-ts-1', 'demof-ts-2', 'demof-ts-2'],
  },
  {
    formId: 'demof-tt-tags',
    topicId: 'demof-input-tags',
    tests: ['demof-ts-2', 'demof-ts-2', 'demof-ts-2', 'demof-ts-2'],
  },
  {
    formId: 'demof-mock-1',
    topicId: null,
    tests: ['demof-ts-1', 'demof-ts-1', 'demof-ts-2', 'demof-ts-2', 'demof-ts-3', 'demof-ts-3'],
  },
];

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function seedRelease(pool: Pool, releaseId: string, syllabus: SyllabusDocument) {
  await pool.query(
    `INSERT INTO content_releases (id, exam_id, manifest_hash, version_label, status, manifest_json)
     VALUES ($1, 'demo-f', $2, $1, 'published', '{}'::jsonb)`,
    [releaseId, sha256(releaseId)]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
     VALUES ($1, $1, '2026-12-31')`,
    [releaseId]
  );
  await pool.query(
    `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version, summary, metadata_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      releaseId,
      syllabus.course_id,
      syllabus.title,
      syllabus.exam_code,
      syllabus.exam_guide_version,
      syllabus.summary,
      JSON.stringify(
        syllabus.topic_study_order ? { topic_study_order: syllabus.topic_study_order } : {}
      ),
    ]
  );
  for (const d of syllabus.exam_domains) {
    await pool.query(
      `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [releaseId, d.domain_id, syllabus.course_id, d.title, d.weight_percent, d.display_order]
    );
  }
  for (const ts of syllabus.task_statements) {
    await pool.query(
      `INSERT INTO task_statements (
         content_release_id, task_statement_id, domain_id, title, description,
         exam_guide_version, display_order, learner_label
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        releaseId,
        ts.task_statement_id,
        ts.domain_id,
        ts.title,
        ts.description,
        ts.exam_guide_version,
        ts.display_order,
        ts.learner_label,
      ]
    );
  }
  for (const topic of syllabus.topics) {
    await pool.query(
      `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [releaseId, topic.topic_id, topic.domain_id, topic.title, topic.summary, topic.display_order]
    );
    for (const [idx, tsId] of topic.task_statement_ids.entries()) {
      await pool.query(
        `INSERT INTO topic_task_statements (content_release_id, topic_id, task_statement_id, display_order)
         VALUES ($1, $2, $3, $4)`,
        [releaseId, topic.topic_id, tsId, idx + 1]
      );
    }
  }
  for (const [formIdx, form] of FORMS.entries()) {
    const kind = form.topicId ? 'topic_test' : 'mock_exam';
    await pool.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, stable_form_id, form_kind, topic_id,
         title, slug, time_limit_seconds, display_order, form_role
       ) VALUES ($1, $2, $2, $3, $4, $2, $2, $5, $6, $7)`,
      [
        releaseId,
        form.formId,
        kind,
        form.topicId,
        form.topicId ? null : 7200,
        formIdx + 1,
        form.topicId ? 'end_of_topic' : 'mock',
      ]
    );
    for (const [idx, tsId] of form.tests.entries()) {
      const itemId = `${form.formId}-item-${idx + 1}`;
      await pool.query(
        `INSERT INTO items (
           content_release_id, item_id, content_version, content_sha256, item_kind, slot_id,
           primary_task_statement_id, secondary_task_statement_ids, difficulty, stem_markdown,
           source_refs_json, status
         ) VALUES ($1, $2, 1, $3, $4, $5, $6, '{}', 'applied', $7, '[]'::jsonb, 'active')`,
        [
          releaseId,
          itemId,
          sha256(`${releaseId}:${itemId}`),
          kind,
          form.topicId ? `${itemId}-slot` : null,
          tsId,
          `Made-up question ${idx + 1} of ${form.formId}.`,
        ]
      );
      const optionIds = [1, 2, 3, 4].map((n) => `${itemId}-opt-${n}`);
      for (const [optIdx, optionId] of optionIds.entries()) {
        await pool.query(
          `INSERT INTO item_options (content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            releaseId,
            itemId,
            optionId,
            `Choice ${optIdx + 1}`,
            optIdx === 0 ? null : 'over_engineering',
            optIdx + 1,
          ]
        );
      }
      await pool.query(
        `INSERT INTO item_keys (
           content_release_id, item_id, correct_option_id, per_option_rationales_json,
           explanation_summary, grading_source_refs_json
         ) VALUES ($1, $2, $3, $4::jsonb, 'Made-up reason.', '[]'::jsonb)`,
        [
          releaseId,
          itemId,
          optionIds[0],
          JSON.stringify(Object.fromEntries(optionIds.map((id) => [id, 'Made-up reason.']))),
        ]
      );
      await pool.query(
        `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
         VALUES ($1, $2, NULL, $3, $4)`,
        [releaseId, form.formId, itemId, idx + 1]
      );
    }
  }
}

async function activate(pool: Pool, releaseId: string) {
  await pool.query(
    `INSERT INTO active_release (singleton_id, exam_id, content_release_id, pinecone_namespace, live_since)
     VALUES (90, 'demo-f', $1, $1, NOW())
     ON CONFLICT (exam_id) DO UPDATE
       SET content_release_id = EXCLUDED.content_release_id,
           pinecone_namespace = EXCLUDED.pinecone_namespace`,
    [releaseId]
  );
  clearImmutableReleaseCachesForTests(pool);
}

describe('Cross-domain Topics on a made-up Course (#232)', () => {
  let db: IsolatedTestDatabase;
  let pool: Pool;
  let keys: Map<string, ItemKeyMeta>;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('cross_domain_232');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });
    pool = await getDbPool();
    await seedRelease(pool, REL_STUDY_ORDER, loadCrossDomainSyllabus());
    await seedRelease(
      pool,
      REL_GUIDE_ORDER,
      loadCrossDomainSyllabus({ topic_study_order: undefined })
    );
    keys = await loadReleaseAnswerKeys(db.connectionString, REL_STUDY_ORDER);
  });

  beforeEach(() => activate(pool, REL_STUDY_ORDER));

  afterAll(async () => {
    await closeDbPools();
    for (const [name, value] of Object.entries(prevEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await db.drop();
  });

  /** Answers every question, right unless `isWrong` says otherwise, and returns the attempt ID. */
  async function take(
    learnerId: string,
    formId: string,
    releaseId: string,
    isWrong: (item: ItemKeyMeta) => boolean = () => false
  ): Promise<string> {
    const started = await startAssessmentAttempt({
      learnerId,
      formId,
      action: 'start',
      examContext: { examCode: 'demo-f', releaseId, namespace: releaseId },
    });
    if (!started.ok) throw new Error(`Could not start ${formId}: ${started.error}`);
    const attempt = await getAttemptForLearner(learnerId, started.attemptId);
    for (const item of attempt!.items) {
      const key = keys.get(item.itemId)!;
      const wrong = isWrong(key);
      const option = item.options.find((o) => (o.optionId === key.correctOptionId) !== wrong)!;
      const saved = await saveAttemptResponse({
        learnerId,
        attemptId: started.attemptId,
        itemPosition: item.itemPosition,
        selectedOptionId: option.optionId,
        flagged: false,
        sequenceRev: 1,
      });
      expect(saved.ok).toBe(true);
    }
    const submitted = await submitAttempt({ learnerId, attemptId: started.attemptId });
    expect(submitted.ok).toBe(true);
    return started.attemptId;
  }

  async function masteryDeltaOf(learnerId: string, attemptId: string) {
    const res = await getAttemptResultsForLearner(learnerId, attemptId, pool);
    if (!res.ok) throw new Error('Expected results');
    return res.results.masteryDelta;
  }

  async function areaBars(learnerId: string) {
    const home = await getCourseHomeForLearner(pool, learnerId, {
      releaseId: REL_STUDY_ORDER,
      examCode: 'demo-f',
    });
    return Object.fromEntries(home.examDomains.map((d) => [d.domainId, d]));
  }

  it('lets a Topic list a Task Statement from another area, except an unknown one or in Architect Foundations', () => {
    const syllabus = loadCrossDomainSyllabus();
    expect(syllabus.out_of_scope_rules).toEqual([]);
    expect(
      readCrossDomainSyllabusYaml().task_statements.some((ts) => 'learner_label' in ts)
    ).toBe(false);

    const [first, ...rest] = syllabus.topics;
    const unknown = SyllabusSchema.safeParse({
      ...syllabus,
      topics: [{ ...first, task_statement_ids: ['demof-ts-1', 'demof-ts-9'] }, ...rest],
    });
    expect(unknown.error?.issues.map((i) => i.message)).toEqual([
      'Topic "demof-request-loop" references unknown task_statement_id "demof-ts-9"',
    ]);

    const architect = SyllabusSchema.safeParse({
      ...syllabus,
      exam_code: 'CCAR-F',
      exam_domains: [
        { domain_id: 'd1', title: 'Area 1', weight_percent: 27, display_order: 1 },
        { domain_id: 'd2', title: 'Area 2', weight_percent: 18, display_order: 2 },
      ],
      task_statements: ['1.1', '2.1'].map((id, idx) => ({
        ...syllabus.task_statements[idx],
        task_statement_id: id,
        domain_id: `d${idx + 1}`,
      })),
      topics: [
        { ...first, topic_id: 'topic-1-1', domain_id: 'd1', task_statement_ids: ['1.1', '2.1'] },
      ],
      topic_study_order: undefined,
    });
    expect(architect.error?.issues.map((i) => i.message)).toContain(
      'Topic "topic-1-1" (d1) cannot include Task Statement "2.1" from domain "d2"'
    );
  });

  it('credits a cross-domain answer to the area it tests, in Mastery, bars, review suggestions and the saved change', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos-232-mastery', '232-m@example.com');

    // A Mock Exam miss on the area 2 skill flags area 2 only.
    await take(
      learner.id,
      'demof-mock-1',
      REL_STUDY_ORDER,
      (item) => item.primaryTaskStatementId === 'demof-ts-2'
    );
    let bars = await areaBars(learner.id);
    expect(bars['demof-d2'].openReviewFlags.map((f) => f.taskStatementId)).toEqual(['demof-ts-2']);
    expect(bars['demof-d1'].openReviewFlagCount).toBe(0);
    expect(bars['demof-d3'].openReviewFlagCount).toBe(0);
    expect(bars['demof-d2'].mastery.band).toBe('not_started');

    // A test in area 1's Topic whose questions all test area 2 moves area 2 only.
    const crossOnly = await take(learner.id, 'demof-tt-loop-1', REL_STUDY_ORDER);
    const crossDelta = await masteryDeltaOf(learner.id, crossOnly);
    expect(crossDelta.topic?.id).toBe('demof-request-loop');
    expect(crossDelta.examDomain).toMatchObject({
      id: 'demof-d2',
      before: { band: 'not_started', coveredSlots: 0, requiredSlots: 10 },
      after: { band: 'developing', coveredSlots: 4, requiredSlots: 10, correctSlots: 4 },
    });
    expect(crossDelta).not.toHaveProperty('examDomains');
    bars = await areaBars(learner.id);
    expect(bars['demof-d2'].mastery).toMatchObject({ band: 'developing', coveredSlots: 4 });
    expect(bars['demof-d2'].openReviewFlagCount).toBe(0);
    expect(bars['demof-d1'].mastery).toMatchObject({
      band: 'not_started',
      coveredSlots: 0,
      requiredSlots: 3,
    });

    // A test that covers both areas saves both, and keeps the Topic's own area in `examDomain`.
    let missed = false;
    const mixed = await take(learner.id, 'demof-tt-loop-2', REL_STUDY_ORDER, (item) => {
      if (missed || item.primaryTaskStatementId !== 'demof-ts-2') return false;
      missed = true;
      return true;
    });
    const mixedDelta = await masteryDeltaOf(learner.id, mixed);
    expect(mixedDelta.examDomain?.id).toBe('demof-d1');
    expect(mixedDelta.examDomains?.map((d) => [d.id, d.after.band, d.after.correctSlots])).toEqual([
      ['demof-d1', 'mastered', 3],
      ['demof-d2', 'developing', 5],
    ]);

    // Area 2 is Mastered only when both Topics that test it are covered.
    await take(learner.id, 'demof-tt-tags', REL_STUDY_ORDER);
    const snapshot = await computeLearnerMastery(pool, learner.id, { examId: 'demo-f' });
    expect(snapshot.domainsById['demof-d2']).toMatchObject({
      band: 'mastered',
      coveredSlots: 10,
      correctSlots: 9,
      topicsWithRequiredTests: 2,
      everyConstituentTopicAtLeast65: true,
    });
    expect((await areaBars(learner.id))['demof-d2'].mastery.band).toBe('mastered');
  });

  it('sends a Mock Exam miss on a shared skill to the earliest Topic in Study Order, or in guide order without one', async () => {
    for (const [releaseId, expectedTopicId] of [
      [REL_STUDY_ORDER, 'demof-tool-contracts'],
      [REL_GUIDE_ORDER, 'demof-request-loop'],
    ] as const) {
      await activate(pool, releaseId);
      const learner = await upsertLearnerByWorkOsUserId(`wos-${releaseId}`, `${releaseId}@example.com`);
      const attemptId = await take(
        learner.id,
        'demof-mock-1',
        releaseId,
        (item) => item.primaryTaskStatementId === 'demof-ts-2'
      );
      const saved = await pool.query<{ topic_id: string }>(
        `SELECT DISTINCT topic_id FROM attempt_outcome_items
          WHERE attempt_id = $1 AND primary_task_statement_id = 'demof-ts-2'`,
        [attemptId]
      );
      expect(saved.rows).toEqual([{ topic_id: expectedTopicId }]);
      const flags = await getOpenReviewFlagsForLearner(pool, learner.id, releaseId, 'demo-f');
      expect(flags.map((f) => [f.taskStatementId, f.topicId, f.domainId])).toEqual([
        ['demof-ts-2', expectedTopicId, 'demof-d2'],
      ]);

      // Outcomes saved without a Topic fall back the same way when the Mock Exam is recorded.
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(`DELETE FROM review_flags WHERE learner_id = $1`, [learner.id]);
        await client.query(`DELETE FROM mock_results WHERE attempt_id = $1`, [attemptId]);
        await client.query(
          `UPDATE attempt_outcome_items SET topic_id = NULL WHERE attempt_id = $1`,
          [attemptId]
        );
        const outcome = await recordMockResultAndReviewFlagsInTx(client, {
          attemptId,
          learnerId: learner.id,
          formId: 'demof-mock-1',
          pinnedContentReleaseId: releaseId,
          finalizedAt: new Date(),
          autoSubmittedOnExpiry: false,
        });
        expect(outcome.raisedEvents.map((e) => e.topicId)).toEqual([expectedTopicId]);
      } finally {
        await client.query('ROLLBACK');
        client.release();
      }
    }
  });

  it('names every skill of a cross-domain Topic under "What the exam expects"', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos-232-detail', '232-d@example.com');
    const syllabus = loadCrossDomainSyllabus();
    const detail = await getTopicDetailForLearner(pool, learner.id, 'demof-request-loop', {
      releaseId: REL_STUDY_ORDER,
      examCode: 'demo-f',
    });
    expect(detail?.examDomain.domainId).toBe('demof-d1');
    expect(
      detail?.taskStatements.map((ts) => [ts.taskStatementId, ts.title, ts.learnerLabel])
    ).toEqual(
      syllabus.task_statements
        .slice(0, 2)
        .map((ts) => [ts.task_statement_id, ts.title, ts.learner_label])
    );
    expect(JSON.stringify(detail)).not.toContain('Exam objective demof-');
  });
});
