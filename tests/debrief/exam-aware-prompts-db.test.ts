import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildRecallSystemPrompt } from '@/lib/ai/prompt/recall-prompt';
import { getExamContract } from '@/lib/content/exam-contracts';
import {
  clearImmutableReleaseCachesForTests,
  getPublicLesson,
  getReleaseOutOfScopeRules,
} from '@/lib/content/projections';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import {
  admitTutorTurn,
  createOrGetPinnedLessonSession,
  finalizeTutorTurnFenced,
  listTutorSessionMessages,
  startRunningTurnTracking,
} from '@/lib/db/tutor-sessions';
import { ensureInitialStepOpenerMessage } from '@/lib/lesson/step-openers';
import {
  getOrCreateDailyRecallSession,
  getRecallQuestionContextForTutor,
  recordLessonFinishedInTx,
} from '@/lib/recall/service';
import type { TeachingBeatDTO } from '@/lib/contracts';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const REL_CCARF = 'rel-212-ccarf-v1';
const REL_DEMOF_EMPTY = 'rel-212-demof-empty-v1';
const REL_DEMOF_CUSTOM = 'rel-212-demof-custom-v1';
const NS_CCARF = 'ns-212-ccarf-v1';
const NS_DEMOF = 'ns-212-demof-v1';

const BEAT_1: TeachingBeatDTO = {
  beatIndex: 0,
  beatId: 'beat_1',
  title: 'Step 1',
  targetConcept: 'Core concept',
  examTraps: [],
  checkGoal: 'Verify core concept',
  assetIds: [],
  learner: {
    title: 'Step 1',
    explain: 'Explain 1',
    tryIt: 'Try 1',
    opener: 'Welcome to Step 1.',
    starters: [],
  },
};

describe('Exam-aware DB helpers: getReleaseOutOfScopeRules, turns.exam_id, and recall skill titles (#212)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };
  const demoContract = getExamContract('demo-f', '1.0');

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t212_db_helpers');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await closeDbPools();
    await runMigrations({ connectionString: db.connectionString });
    const pool = await getDbPool();
    clearImmutableReleaseCachesForTests(pool);

    // Seed 3 content releases + release_pairs across ccar-f and demo-f
    await dbQuery(
      `INSERT INTO content_releases (id, exam_id, manifest_hash, version_label, status, manifest_json, created_by)
       VALUES
         ($1, 'ccar-f', 'sha_ccarf', 'v1', 'published', '{}'::jsonb, 'test'),
         ($2, 'demo-f', 'sha_demof_empty', 'v1', 'published', '{}'::jsonb, 'test'),
         ($3, 'demo-f', 'sha_demof_custom', 'v2', 'published', '{}'::jsonb, 'test')`,
      [REL_CCARF, REL_DEMOF_EMPTY, REL_DEMOF_CUSTOM]
    );
    await dbQuery(
      `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
       VALUES
         ($1, $4, 'ccarf-v1'),
         ($2, $5, 'demof-v1'),
         ($3, $5, 'demof-v2')`,
      [REL_CCARF, REL_DEMOF_EMPTY, REL_DEMOF_CUSTOM, NS_CCARF, NS_DEMOF]
    );

    // Seed courses rows with distinct out_of_scope_rules_json
    await dbQuery(
      `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version, summary, out_of_scope_rules_json, metadata_json)
       VALUES
         ($1, 'course-ccar-f', 'Architect Foundations', 'CCAR-F', '1.2', 'AF', $4::jsonb, '{}'::jsonb),
         ($2, 'course-demo-f-empty', 'Demo Foundations', 'DEMO-F', '1.0', 'DF', '[]'::jsonb, '{}'::jsonb),
         ($3, 'course-demo-f-custom', 'Demo Foundations', 'DEMO-F', '1.0', 'DF', $5::jsonb, '{}'::jsonb)`,
      [
        REL_CCARF,
        REL_DEMOF_EMPTY,
        REL_DEMOF_CUSTOM,
        JSON.stringify([
          {
            rule_id: 'af_r1',
            title: 'Fine-tuning',
            section_ref: 'CCAR-F v1.2 §17',
            description: 'Model fine-tuning is out of scope.',
            redirect_concept: 'Prompt design',
            keywords: ['fine-tuning'],
          },
        ]),
        JSON.stringify([
          {
            rule_id: 'demof_r1',
            title: 'Image synthesis',
            description: 'Image generation is out of scope on Demo Foundations.',
            redirect_concept: 'Structured JSON outputs',
            keywords: ['image'],
          },
        ]),
      ]
    );

    // Seed active_release for demo-f (singleton_id = 2)
    await dbQuery(
      `INSERT INTO active_release (singleton_id, exam_id, content_release_id, pinecone_namespace, live_since, activated_at)
       VALUES (2, 'demo-f', $1, $2, NOW(), NOW())
       ON CONFLICT (exam_id) DO UPDATE SET
         content_release_id = EXCLUDED.content_release_id,
         pinecone_namespace = EXCLUDED.pinecone_namespace,
         live_since = EXCLUDED.live_since,
         activated_at = NOW()`,
      [REL_DEMOF_EMPTY, NS_DEMOF]
    );

    // Seed demo-f domains, task_statements, topics, lessons (native + shared copy), and lesson_assets
    await dbQuery(
      `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
       VALUES
         ($1, 'demof-d1', 'course-demo-f-empty', $2, 50, 1),
         ($1, 'demof-d3', 'course-demo-f-empty', $3, 50, 2)`,
      [REL_DEMOF_EMPTY, demoContract.examDomains[0].title, demoContract.examDomains[2].title]
    );

    await dbQuery(
      `INSERT INTO task_statements (content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order)
       VALUES
         ($1, 'demof-ts-1', 'demof-d1', $2, 'Official skill 1', '1.0', 1),
         ($1, 'demof-ts-3', 'demof-d3', $3, 'Official skill 3', '1.0', 2)`,
      [
        REL_DEMOF_EMPTY,
        demoContract.taskStatements[0].title,
        demoContract.taskStatements[2].title,
      ]
    );

    await dbQuery(
      `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
       VALUES ($1, 'demof-topic-1', 'demof-d1', 'Core Requests', 'Core request design', 1)`,
      [REL_DEMOF_EMPTY]
    );

    const nativeBlueprint = {
      lesson_id: 'demof-topic-1-lesson-1',
      title: 'Native Demo Lesson',
      learner_title: 'Native Demo Lesson',
      summary: 'Learn top-level system field',
      learning_goal: 'Learn top-level system field',
      task_statement_ids: ['demof-ts-1'],
      estimated_minutes: 5,
      quiz_asset_ids: ['quiz_native_1'],
      teaching_beats: [
        {
          beat_id: 'beat_native_1',
          title: 'System instructions block',
          target_concept: 'Top-level system parameter',
          check_goal: 'Place instructions properly',
          exam_traps: [],
          asset_ids: [],
          learner: { title: 'System instructions block', explain: 'Explain', try_it: 'Try', opener: 'Hi', starters: [] },
        },
      ],
    };

    const sharedBlueprint = {
      lesson_id: 'shared-topic-1-lesson-1',
      title: 'Shared Copy Lesson',
      learner_title: 'Shared Copy Lesson',
      summary: 'Handle tool errors cleanly',
      learning_goal: 'Handle tool errors cleanly',
      task_statement_ids: ['1.1'],
      estimated_minutes: 5,
      quiz_asset_ids: ['quiz_shared_1'],
      teaching_beats: [
        {
          beat_id: 'beat_shared_1',
          title: 'Structured tool errors',
          target_concept: 'Return structured errors',
          check_goal: 'Use is_error properly',
          exam_traps: [],
          asset_ids: [],
          learner: { title: 'Structured tool errors', explain: 'Explain', try_it: 'Try', opener: 'Hi', starters: [] },
        },
      ],
    };

    await dbQuery(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug, display_order, is_lab,
         blueprint_json, content_sha256, home_exam_id, course_fit_json
       )
       VALUES
         ($1, 'demof-topic-1-lesson-1', 'demof-topic-1', 'Native Demo Lesson', 'demof-topic-1-lesson-1', 1, false, $2::jsonb, 'sha_l1', NULL, NULL),
         ($1, 'shared-topic-1-lesson-1', 'demof-topic-1', 'Shared Copy Lesson', 'shared-topic-1-lesson-1', 2, false, $3::jsonb, 'sha_l2', 'ccar-f', $4::jsonb)`,
      [
        REL_DEMOF_EMPTY,
        JSON.stringify(nativeBlueprint),
        JSON.stringify(sharedBlueprint),
        JSON.stringify({ skills: ['demof-ts-3'], sentences: [] }),
      ]
    );

    // Seed parent quiz_question + twin recall concept_check lesson_assets for both lessons
    const makeQuizOrTwinAsset = (params: {
      assetId: string;
      lessonId: string;
      beatId: string;
      taskStatementIds: string[];
      twinOfAssetId?: string;
    }) => ({
      asset_id: params.assetId,
      lesson_id: params.lessonId,
      widget_kind: 'concept_check',
      title: `Check ${params.assetId}`,
      check_id: `chk_${params.assetId}`,
      check_kind: 'single_choice',
      covers_beat_id: params.beatId,
      ...(params.twinOfAssetId ? { twin_of_asset_id: params.twinOfAssetId } : {}),
      task_statement_ids: params.taskStatementIds,
      source_refs: [
        { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
      ],
      tutor_notes: `Author tutor notes for ${params.assetId}.`,
      prompt_markdown: `Recall prompt for ${params.lessonId} (${params.assetId})`,
      options: [
        { option_id: `opt_${params.assetId}_ok`, label: 'Correct choice', detail: 'Right' },
        { option_id: `opt_${params.assetId}_d1`, label: 'Distractor choice', detail: 'Wrong' },
      ],
      server_only: {
        correct_option_ids: [`opt_${params.assetId}_ok`],
        per_option_rationales: {
          [`opt_${params.assetId}_ok`]: 'Matches the official exam guide.',
          [`opt_${params.assetId}_d1`]: 'Does not match the official exam guide.',
        },
        explanation_summary: 'Official guide explanation.',
        grading_source_refs: [
          { ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' },
        ],
      },
    });

    await dbQuery(
      `INSERT INTO lesson_assets (content_release_id, asset_id, lesson_id, widget_kind, title, asset_json, content_sha256, display_order)
       VALUES
         ($1, 'quiz_native_1', 'demof-topic-1-lesson-1', 'concept_check', 'Native Quiz', $2::jsonb, 'sha_q1', 0),
         ($1, 'twin_native_1', 'demof-topic-1-lesson-1', 'concept_check', 'Native Recall Twin', $3::jsonb, 'sha_a1', 1),
         ($1, 'quiz_shared_1', 'shared-topic-1-lesson-1', 'concept_check', 'Shared Quiz', $4::jsonb, 'sha_q2', 0),
         ($1, 'twin_shared_1', 'shared-topic-1-lesson-1', 'concept_check', 'Shared Recall Twin', $5::jsonb, 'sha_a2', 1)`,
      [
        REL_DEMOF_EMPTY,
        JSON.stringify(
          makeQuizOrTwinAsset({
            assetId: 'quiz_native_1',
            lessonId: 'demof-topic-1-lesson-1',
            beatId: 'beat_native_1',
            taskStatementIds: ['demof-ts-1'],
          })
        ),
        JSON.stringify(
          makeQuizOrTwinAsset({
            assetId: 'twin_native_1',
            lessonId: 'demof-topic-1-lesson-1',
            beatId: 'beat_native_1',
            taskStatementIds: ['demof-ts-1'],
            twinOfAssetId: 'quiz_native_1',
          })
        ),
        JSON.stringify(
          makeQuizOrTwinAsset({
            assetId: 'quiz_shared_1',
            lessonId: 'shared-topic-1-lesson-1',
            beatId: 'beat_shared_1',
            taskStatementIds: ['1.1'],
          })
        ),
        JSON.stringify(
          makeQuizOrTwinAsset({
            assetId: 'twin_shared_1',
            lessonId: 'shared-topic-1-lesson-1',
            beatId: 'beat_shared_1',
            taskStatementIds: ['1.1'],
            twinOfAssetId: 'quiz_shared_1',
          })
        ),
      ]
    );
  }, 60_000);

  afterAll(async () => {
    const pool = await getDbPool();
    clearImmutableReleaseCachesForTests(pool);
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  }, 30_000);

  it('filters getReleaseOutOfScopeRules via content_releases.exam_id with (releaseId, examId) cache isolation and no §17 fallback', async () => {
    const pool = await getDbPool();
    clearImmutableReleaseCachesForTests(pool);

    const ccarFRules = await getReleaseOutOfScopeRules(pool, REL_CCARF, 'ccar-f');
    expect(ccarFRules).toHaveLength(1);
    expect(ccarFRules[0].title).toBe('Fine-tuning');
    expect(ccarFRules[0].sectionRef).toBe('CCAR-F v1.2 §17');

    // Same releaseId queried with a different examId MUST NOT reuse ccar-f cache entry and returns []
    const mismatchedExam = await getReleaseOutOfScopeRules(pool, REL_CCARF, 'demo-f');
    expect(mismatchedExam).toEqual([]);

    // Empty demo-f rules return [] (no §17 fallback)
    const emptyDemoRules = await getReleaseOutOfScopeRules(pool, REL_DEMOF_EMPTY, 'demo-f');
    expect(emptyDemoRules).toEqual([]);

    // Missing section_ref in DB maps to '' (never 'CCAR-F v1.2 §17')
    const customDemoRules = await getReleaseOutOfScopeRules(pool, REL_DEMOF_CUSTOM, 'demo-f');
    expect(customDemoRules).toHaveLength(1);
    expect(customDemoRules[0].title).toBe('Image synthesis');
    expect(customDemoRules[0].sectionRef).toBe('');
  });

  it('populates taskStatementTitles on getPublicLesson for non-ccar-f lessons', async () => {
    const pool = await getDbPool();
    const dto = await getPublicLesson(pool, 'demof-topic-1-lesson-1', REL_DEMOF_EMPTY);
    expect(dto).not.toBeNull();
    expect(dto?.taskStatementTitles).toEqual({
      'demof-ts-1': demoContract.taskStatements[0].title,
      'demof-ts-3': demoContract.taskStatements[2].title,
    });
  });

  it('writes turns.exam_id on admitTutorTurn, inherits it on retry, and joins turnExamId on listTutorSessionMessages', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_t212_turns', 't212_turns@example.com');
    const created = await createOrGetPinnedLessonSession({
      learnerId: learner.id,
      lessonId: 'shared-topic-1-lesson-1',
      pinnedContentReleaseId: REL_CCARF,
      pinnedCorpusNamespace: NS_CCARF,
      totalBeats: 2,
    });
    const session = created.session;

    await ensureInitialStepOpenerMessage({
      sessionId: session.id,
      beat: BEAT_1,
      existingMessages: [],
    });

    // Turn 1: default examId -> 'ccar-f'
    const adm1 = await admitTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      logicalTurnId: 'lt_t212_ccarf',
      resolvedNamespace: NS_CCARF,
      beatIndex: 0,
      beatId: 'beat_1',
      lessonView: 'step',
    });
    expect(adm1.admitted).toBe(true);
    if (!adm1.admitted) return;
    const t1Row = await dbQuery<{ exam_id: string }>(
      `SELECT exam_id FROM turns WHERE id = $1`,
      [adm1.turn.id]
    );
    expect(t1Row.rows[0]?.exam_id).toBe('ccar-f');

    const userMsg1 = JSON.stringify({
      id: 'usr_ccarf_1',
      role: 'user',
      parts: [{ type: 'text', text: 'Explain this for Architect Foundations.' }],
    });
    const asstMsg1 = JSON.stringify({
      id: 'asst_ccarf_1',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Architect Foundations explanation.' }],
    });

    await startRunningTurnTracking({
      sessionId: session.id,
      learnerId: learner.id,
      turnId: adm1.turn.id,
      expectedGeneration: adm1.turn.generation,
      userMessageJson: userMsg1,
    });
    await finalizeTutorTurnFenced({
      sessionId: session.id,
      learnerId: learner.id,
      turnId: adm1.turn.id,
      logicalTurnId: 'lt_t212_ccarf',
      expectedGeneration: adm1.turn.generation,
      status: 'completed',
      finishReason: 'stop',
      inputTokens: 100,
      completionTokens: 50,
      cachedTokens: 0,
      userMessageText: userMsg1,
      assistantMessageText: asstMsg1,
    });

    // Turn 2: explicit examId -> 'demo-f', failed then retried without examId (inherits 'demo-f')
    const adm2 = await admitTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      logicalTurnId: 'lt_t212_demof',
      resolvedNamespace: NS_DEMOF,
      examId: 'demo-f',
      beatIndex: 0,
      beatId: 'beat_1',
      lessonView: 'step',
    });
    expect(adm2.admitted).toBe(true);
    if (!adm2.admitted) return;
    const t2Row = await dbQuery<{ exam_id: string }>(
      `SELECT exam_id FROM turns WHERE id = $1`,
      [adm2.turn.id]
    );
    expect(t2Row.rows[0]?.exam_id).toBe('demo-f');

    const userMsg2 = JSON.stringify({
      id: 'usr_demof_1',
      role: 'user',
      parts: [{ type: 'text', text: 'Explain this for Demo Foundations.' }],
    });
    const asstMsg2Partial = JSON.stringify({
      id: 'asst_demof_1',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Partial...' }],
    });
    const asstMsg2Done = JSON.stringify({
      id: 'asst_demof_1',
      role: 'assistant',
      parts: [{ type: 'text', text: 'Completed Demo Foundations explanation.' }],
    });

    await startRunningTurnTracking({
      sessionId: session.id,
      learnerId: learner.id,
      turnId: adm2.turn.id,
      expectedGeneration: adm2.turn.generation,
      userMessageJson: userMsg2,
    });
    await finalizeTutorTurnFenced({
      sessionId: session.id,
      learnerId: learner.id,
      turnId: adm2.turn.id,
      logicalTurnId: 'lt_t212_demof',
      expectedGeneration: adm2.turn.generation,
      status: 'failed',
      finishReason: 'error',
      inputTokens: 100,
      completionTokens: 10,
      cachedTokens: 0,
      userMessageText: userMsg2,
      assistantMessageText: asstMsg2Partial,
    });

    // Retry same logicalTurnId omitting examId -> inherits prior.exam_id ('demo-f')
    const adm2Retry = await admitTutorTurn({
      sessionId: session.id,
      learnerId: learner.id,
      logicalTurnId: 'lt_t212_demof',
      resolvedNamespace: NS_DEMOF,
      allowIncompleteRetry: true,
      beatIndex: 0,
      beatId: 'beat_1',
      lessonView: 'step',
    });
    expect(adm2Retry.admitted).toBe(true);
    if (!adm2Retry.admitted) return;
    const t2RetryRow = await dbQuery<{ exam_id: string }>(
      `SELECT exam_id FROM turns WHERE id = $1`,
      [adm2Retry.turn.id]
    );
    expect(t2RetryRow.rows[0]?.exam_id).toBe('demo-f');

    await finalizeTutorTurnFenced({
      sessionId: session.id,
      learnerId: learner.id,
      turnId: adm2Retry.turn.id,
      logicalTurnId: 'lt_t212_demof',
      expectedGeneration: adm2Retry.turn.generation,
      status: 'completed',
      finishReason: 'stop',
      inputTokens: 100,
      completionTokens: 60,
      cachedTokens: 0,
      userMessageText: userMsg2,
      assistantMessageText: asstMsg2Done,
    });

    const rows = await listTutorSessionMessages(session.id);
    const openerRow = rows.find((r) => r.message.id.startsWith('step_opener_'));
    expect(openerRow).toBeDefined();
    expect(openerRow?.turnId).toBeNull();
    expect(openerRow?.turnExamId).toBeNull();

    const ccarFUser = rows.find((r) => r.message.id === 'usr_ccarf_1');
    const ccarFAsst = rows.find((r) => r.message.id === 'asst_ccarf_1');
    expect(ccarFUser?.turnExamId).toBe('ccar-f');
    expect(ccarFAsst?.turnExamId).toBe('ccar-f');

    const demoFUser = rows.find((r) => r.message.id === 'usr_demof_1');
    const demoFAsst = rows.find((r) => r.message.id === 'asst_demof_1');
    expect(demoFUser?.turnExamId).toBe('demo-f');
    expect(demoFAsst?.turnExamId).toBe('demo-f');
  });

  it('loads official guide skill name onto RecallTutorContext for native and shared demo-f Daily Questions', async () => {
    const pool = await getDbPool();
    const learner = await upsertLearnerByWorkOsUserId('wos_t212_recall', 't212_recall@example.com');

    // Complete both the native demo-f lesson and the shared copy lesson
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await recordLessonFinishedInTx(client, {
        learnerId: learner.id,
        lessonId: 'demof-topic-1-lesson-1',
        now: new Date('2026-12-20T00:00:00.000Z'),
      });
      await recordLessonFinishedInTx(client, {
        learnerId: learner.id,
        lessonId: 'shared-topic-1-lesson-1',
        now: new Date('2026-12-20T00:00:00.000Z'),
      });
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    const daily = await getOrCreateDailyRecallSession({
      learnerId: learner.id,
      examId: 'demo-f',
      now: new Date('2026-12-28T12:00:00.000Z'),
      examContext: {
        examCode: 'demo-f',
        releaseId: REL_DEMOF_EMPTY,
        namespace: NS_DEMOF,
      },
    });
    expect(daily).not.toBeNull();
    if (!daily) return;
    expect(daily.questions.length).toBeGreaterThanOrEqual(2);

    const contexts = (
      await Promise.all(
        daily.questions.map((q) =>
          getRecallQuestionContextForTutor({
            sessionId: daily.sessionId,
            learnerId: learner.id,
            examId: 'demo-f',
            questionIndex: q.questionIndex,
            db: pool,
          })
        )
      )
    ).filter((ctx): ctx is NonNullable<typeof ctx> => ctx !== null);

    const nativeCtx = contexts.find((c) => c.lessonId === 'demof-topic-1-lesson-1');
    const sharedCtx = contexts.find((c) => c.lessonId === 'shared-topic-1-lesson-1');
    expect(nativeCtx).toBeDefined();
    expect(nativeCtx?.taskStatementId).toBe('demof-ts-1');
    expect(nativeCtx?.skillTitle).toBe(demoContract.taskStatements[0].title);

    expect(sharedCtx).toBeDefined();
    // Shared copy MUST resolve skill from course_fit_json.skills ('demof-ts-3'), never Home '1.1'
    expect(sharedCtx?.taskStatementId).toBe('demof-ts-3');
    expect(sharedCtx?.skillTitle).toBe(demoContract.taskStatements[2].title);

    // Verify end-to-end with buildRecallSystemPrompt
    const answeredPrompt = buildRecallSystemPrompt({
      recallContext: { ...sharedCtx!, answered: true },
      stepSources: [],
      questionOnScreen: null,
      exam: demoContract,
      outOfScopeRules: [],
    });
    expect(answeredPrompt).toContain(
      `covering exam skill "${demoContract.taskStatements[2].title}"`
    );
    expect(answeredPrompt).not.toContain('demof-ts-3');
    expect(answeredPrompt).not.toContain('1.1');
  });
});
