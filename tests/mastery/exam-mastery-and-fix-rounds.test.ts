import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Pool, QueryResult, QueryResultRow } from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { POST as fixRoundStartPost } from '@/app/api/fix-rounds/route';
import { POST as fixRoundAdvancePost } from '@/app/api/fix-rounds/[roundId]/advance/route';
import { GET as attemptResultsGet } from '@/app/api/attempts/[attemptId]/results/route';
import {
  advanceFixRoundStep,
  buildMockFixRoundSummaryForAttempt,
  buildTopicTestFixRoundSummaryForAttempt,
  getActiveFixRoundForLearner,
  getLatestFixRoundForAttempt,
  getSuggestedNextMockForLearner,
  selectFixRoundSteps,
  startFixRoundForAttempt,
} from '@/lib/assessments/fix-rounds';
import {
  getAttemptResultsForLearner,
  loadReleaseLessonTeachingCatalog,
} from '@/lib/assessments/grading';
import {
  getAssessmentBriefing,
  getAttemptForLearner,
  saveAttemptResponse,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import {
  selectMostMissedTeachingStep,
  selectTopicTestPrimaryStepCta,
} from '@/lib/assessments/teaching-steps';
import { getDefaultCcarFContract, getExamContract } from '@/lib/content/exam-contracts';
import type { ExamContext } from '@/lib/content/exam-visibility';
import {
  clearImmutableReleaseCachesForTests,
  getCourseOutline,
} from '@/lib/content/projections';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import { selectMockExamPreloadedItems } from '@/lib/debrief/mock-triage';
import {
  buildFixRoundCourseFallbackHref,
  buildFixRoundLessonStepHref,
  buildFixRoundMockHref,
  buildFixRoundResultsHref,
} from '@/lib/fix-rounds/links';
import { runMigrations } from '@/lib/db/migrate';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { startOrResumeLessonSession } from '@/lib/lesson/session-service';
import {
  areAllExamDomainsMastered,
  computeDomainMasteryBand,
  computeLearnerMastery,
  loadReleaseMasteryContext,
} from '@/lib/mastery';
import { getOpenReviewFlagsForLearner } from '@/lib/mocks/review-flags';
import { getMockResultMetadataForAttempt } from '@/lib/mocks/service';
import {
  getOrCreateDailyRecallSession,
  loadRecallReleaseCatalog,
  makeRecallStepKey,
} from '@/lib/recall/service';
import {
  recordApprovedMakeGood,
  recordInterruptedMockIncident,
} from '@/lib/telemetry/incidents';
import {
  TEST_SESSION_COOKIE_NAME,
  createFixedClock,
  mintTestSessionToken,
  resetAllTestAdapters,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import {
  loadReleaseAnswerKeys,
  seedFullMockExamCourseRelease,
  type ItemKeyMeta,
} from '../mocks/mock-fixture';

const APP_ORIGIN = 'http://127.0.0.1:3228';
const CCAR_RELEASE_ID = 'rel-208-ccar-f-v1';
const CCAR_NAMESPACE = 'ns-208-ccar-f-v1';
const DEMO_RELEASE_V1 = 'rel-208-demo-f-v1';
const DEMO_NAMESPACE_V1 = 'ns-208-demo-f-v1';
const DEMO_RELEASE_V2 = 'rel-208-demo-f-v2';
const DEMO_NAMESPACE_V2 = 'ns-208-demo-f-v2';

// Deliberately non-guide study order for demo-f: Topic 3 (D3) comes BEFORE Topic 1 (D1) and Topic 2 (D2).
const DEMO_V1_STUDY_ORDER = [
  'demof-topic-3',
  'demof-topic-1',
  'demof-topic-2',
  'demof-topic-4',
  'demof-topic-5',
  'demof-topic-6',
  'demof-topic-7',
  'demof-topic-8',
] as const;

// Updated study order on v2 putting Topic 2 first so we can verify live-release override vs pinned fallback.
const DEMO_V2_STUDY_ORDER = [
  'demof-topic-2',
  'demof-topic-1',
  'demof-topic-3',
  'demof-topic-4',
  'demof-topic-5',
  'demof-topic-6',
  'demof-topic-7',
  'demof-topic-8',
] as const;

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

/**
 * Seeds a complete, realistic 8-domain `demo-f` release with:
 * - Cross-area `topic_study_order` in `courses.metadata_json`
 * - Cross-area Topic Test slots (`demof-tt-1` under `demof-topic-1` tests 4 `demof-d1` slots + 2 `demof-d2` slots)
 * - 2 published Mock Exams (`demof-mock-1` with NULL `time_limit_seconds` to exercise contract fallback,
 *   and `demof-mock-2` with explicit `5400`s)
 * - Teaching beats + recall concept_check twins for curriculum-order testing
 */
async function seedDemoFRelease(params: {
  releaseId: string;
  namespace: string;
  studyOrder: readonly string[];
  activate?: boolean;
}): Promise<void> {
  const { releaseId, namespace, studyOrder, activate = false } = params;
  const contract = getExamContract('demo-f', '1.0');
  const pool = await getDbPool();

  await pool.query(
    `INSERT INTO content_releases (id, exam_id, manifest_hash, version_label, status, manifest_json, created_by)
     VALUES ($1, 'demo-f', $2, $3, 'published', $4::jsonb, 'test-208')`,
    [releaseId, sha256(`manifest:${releaseId}`), releaseId, JSON.stringify({ exam: 'demo-f' })]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
     VALUES ($1, $2, '2026-12-30')`,
    [releaseId, namespace]
  );
  await pool.query(
    `INSERT INTO courses (
       content_release_id, course_id, title, exam_code, exam_guide_version,
       summary, out_of_scope_rules_json, metadata_json
     )
     VALUES ($1, 'demof-course', $2, 'demo-f', '1.0', $3, '[]'::jsonb, $4::jsonb)`,
    [
      releaseId,
      contract.fullName,
      'Demo Foundations synthetic course for multi-exam testing.',
      JSON.stringify({ topic_study_order: [...studyOrder] }),
    ]
  );

  for (const dom of contract.examDomains) {
    await pool.query(
      `INSERT INTO exam_domains (
         content_release_id, domain_id, course_id, title, weight_percent, display_order
       )
       VALUES ($1, $2, 'demof-course', $3, $4, $5)`,
      [releaseId, dom.domainId, dom.title, dom.weightPercent, dom.displayOrder]
    );
  }

  for (const ts of contract.taskStatements) {
    await pool.query(
      `INSERT INTO task_statements (
         content_release_id, task_statement_id, domain_id, title, description,
         exam_guide_version, is_v1_2_addition, display_order, learner_label
       )
       VALUES ($1, $2, $3, $4, $5, '1.0', FALSE, $6, $7)`,
      [
        releaseId,
        ts.taskStatementId,
        ts.domainId,
        ts.title,
        ts.title,
        ts.displayOrder,
        ts.learner_label ?? ts.title,
      ]
    );
  }

  // Create 1 Topic + 1 Lesson + 1 end-of-topic Topic Test per Domain (8 total).
  for (let i = 1; i <= 8; i += 1) {
    const domainId = `demof-d${i}`;
    const tsId = `demof-ts-${i}`;
    const topicId = `demof-topic-${i}`;
    const lessonId = `${topicId}-lesson-1`;
    const formId = `demof-tt-${i}`;

    await pool.query(
      `INSERT INTO topics (
         content_release_id, topic_id, domain_id, title, summary, display_order
       )
       VALUES ($1, $2, $3, $4, $5, 1)`,
      [releaseId, topicId, domainId, `Demo Topic ${i}`, `Summary for demo topic ${i}.`]
    );
    await pool.query(
      `INSERT INTO topic_task_statements (content_release_id, topic_id, task_statement_id)
       VALUES ($1, $2, $3)`,
      [releaseId, topicId, tsId]
    );

    const quizAssetId = `demof_quiz_${i}_1`;
    const twinAssetId = `demof_twin_${i}_1`;
    const blueprint = {
      learner_title: `Demo Lesson ${i}`,
      quiz_asset_ids: [quizAssetId],
      teaching_beats: [
        {
          beat_id: 'beat_1',
          title: `Demo ${i} Concept 1`,
          learner: { title: `Demo ${i} Step 1` },
        },
        {
          beat_id: 'beat_2',
          title: `Demo ${i} Concept 2`,
          learner: { title: `Demo ${i} Step 2` },
        },
        {
          beat_id: 'beat_3',
          title: `Demo ${i} Concept 3`,
          learner: { title: `Demo ${i} Step 3` },
        },
      ],
    };

    await pool.query(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug, display_order,
         is_lab, content_sha256, blueprint_json
       )
       VALUES ($1, $2, $3, $4, $5, 1, FALSE, $6, $7::jsonb)`,
      [
        releaseId,
        lessonId,
        topicId,
        `Demo Lesson ${i}`,
        lessonId,
        sha256(`${releaseId}:${lessonId}`),
        JSON.stringify(blueprint),
      ]
    );

    // Concept check + recall twin so loadRecallReleaseCatalog & getOrCreateDailyRecallSession exercise curriculum_order
    const makeConceptCheckJson = (assetId: string, twinOfAssetId?: string) => ({
      asset_id: assetId,
      lesson_id: lessonId,
      widget_kind: 'concept_check',
      title: twinOfAssetId ? `Demo Recall Twin ${i}` : `Demo Quiz ${i}`,
      check_id: `chk_${assetId}`,
      check_kind: 'single_choice',
      covers_beat_id: 'beat_1',
      ...(twinOfAssetId ? { twin_of_asset_id: twinOfAssetId } : {}),
      task_statement_ids: [tsId],
      source_refs: [
        {
          ref_type: 'doc_slug',
          ref_value: 'platform/how-tool-use-works',
          scope_constraint: 'standard',
        },
      ],
      tutor_notes: `Notes for ${assetId}`,
      prompt_markdown: `Demo check for ${assetId}?`,
      options: [
        { option_id: `opt_${assetId}_101`, label: 'Correct choice', detail: 'Directly satisfies the contract.' },
        { option_id: `opt_${assetId}_202`, label: 'Incorrect choice B', detail: 'Misses validation.' },
        { option_id: `opt_${assetId}_303`, label: 'Incorrect choice C', detail: 'Skips schema checks.' },
        { option_id: `opt_${assetId}_404`, label: 'Incorrect choice D', detail: 'Drops error state.' },
      ],
      server_only: {
        correct_option_ids: [`opt_${assetId}_101`],
        per_option_rationales: {
          [`opt_${assetId}_101`]: 'Correct rationale satisfying contract.',
          [`opt_${assetId}_202`]: 'Incorrect rationale B missing validation.',
          [`opt_${assetId}_303`]: 'Incorrect rationale C skipping schema checks.',
          [`opt_${assetId}_404`]: 'Incorrect rationale D dropping error state.',
        },
        explanation_summary: 'Follow the contract deterministically.',
        grading_source_refs: [
          {
            ref_type: 'doc_slug',
            ref_value: 'platform/how-tool-use-works',
            scope_constraint: 'standard',
          },
        ],
      },
    });

    await pool.query(
      `INSERT INTO lesson_assets (
         content_release_id, asset_id, lesson_id, widget_kind, title,
         display_order, content_sha256, asset_json
       )
       VALUES
         ($1, $2, $3, 'concept_check', $4, 1, $5, $6::jsonb),
         ($1, $7, $3, 'concept_check', $8, 2, $9, $10::jsonb)`,
      [
        releaseId,
        quizAssetId,
        lessonId,
        `Demo Quiz ${i}`,
        sha256(`${releaseId}:${quizAssetId}`),
        JSON.stringify(makeConceptCheckJson(quizAssetId)),
        twinAssetId,
        `Demo Recall Twin ${i}`,
        sha256(`${releaseId}:${twinAssetId}`),
        JSON.stringify(makeConceptCheckJson(twinAssetId, quizAssetId)),
      ]
    );

    await pool.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, stable_form_id, form_kind, topic_id,
         title, slug, time_limit_seconds, display_order, form_role, description
       )
       VALUES ($1, $2, $2, 'topic_test', $3, $4, $2, NULL, 1, 'end_of_topic', $5)`,
      [releaseId, formId, topicId, `Demo Topic ${i} Test`, `Topic ${i} check.`]
    );

    // Cross-area Topic 1 test: 4 slots on demof-ts-1 (demof-d1) + 2 cross-area slots on demof-ts-2 (demof-d2).
    // All other topics have 4 single-domain slots.
    const slotTaskStatements =
      i === 1
        ? ['demof-ts-1', 'demof-ts-1', 'demof-ts-1', 'demof-ts-1', 'demof-ts-2', 'demof-ts-2']
        : [tsId, tsId, tsId, tsId];

    for (let s = 0; s < slotTaskStatements.length; s += 1) {
      const slotTs = slotTaskStatements[s];
      const itemId = `demof-item-tt-${i}-${s + 1}`;
      const slotId = `demof-slot-tt-${i}-${s + 1}`;

      // For demof-tt-1, give 2 items teaching steps pointing to Topic 1 (guide order 1, study rank 2, D1 weight 14%)
      // and 2 items pointing to Topic 3 (guide order 3, study rank 1, D3 weight 14%) — exact weight & count tie!
      let teachingSteps: Array<{ lesson_id: string; beat_id: string }> = [
        { lesson_id: lessonId, beat_id: 'beat_1' },
      ];
      if (i === 1) {
        if (s === 0 || s === 1) {
          teachingSteps = [{ lesson_id: 'demof-topic-1-lesson-1', beat_id: 'beat_1' }];
        } else if (s === 2 || s === 3) {
          teachingSteps = [{ lesson_id: 'demof-topic-3-lesson-1', beat_id: 'beat_1' }];
        } else {
          teachingSteps = [{ lesson_id: 'demof-topic-2-lesson-1', beat_id: 'beat_1' }];
        }
      }

      await pool.query(
        `INSERT INTO items (
           content_release_id, item_id, content_version, content_sha256,
           item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
           difficulty, stem_markdown, source_refs_json, status, teaching_steps_json
         )
         VALUES ($1, $2, 1, $3, 'topic_test', $4, $5, '{}', 'applied', $6, '[]'::jsonb, 'active', $7::jsonb)`,
        [
          releaseId,
          itemId,
          sha256(`${releaseId}:${itemId}`),
          slotId,
          slotTs,
          `Demo topic ${i} question ${s + 1} (${slotTs}).`,
          JSON.stringify(teachingSteps),
        ]
      );

      for (let optIdx = 0; optIdx < 4; optIdx += 1) {
        const optionId = `${itemId}-opt-${optIdx + 1}`;
        await pool.query(
          `INSERT INTO item_options (
             content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
           )
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            releaseId,
            itemId,
            optionId,
            `Option ${optIdx + 1} for ${itemId}`,
            optIdx === 0 ? null : 'probabilistic_vs_deterministic',
            optIdx + 1,
          ]
        );
      }

      const rationales: Record<string, string> = {};
      for (let optIdx = 0; optIdx < 4; optIdx += 1) {
        rationales[`${itemId}-opt-${optIdx + 1}`] =
          optIdx === 0 ? 'Correct answer rationale.' : 'Distractor rationale.';
      }
      await pool.query(
        `INSERT INTO item_keys (
           content_release_id, item_id, correct_option_id,
           per_option_rationales_json, explanation_summary, grading_source_refs_json
         )
         VALUES ($1, $2, $3, $4::jsonb, 'Demo explanation.', '[]'::jsonb)`,
        [releaseId, itemId, `${itemId}-opt-1`, JSON.stringify(rationales)]
      );
      await pool.query(
        `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
         VALUES ($1, $2, NULL, $3, $4)`,
        [releaseId, formId, itemId, s + 1]
      );
    }
  }

  // Publish 2 Mock Exams for demo-f:
  // - demof-mock-1: time_limit_seconds = 7200 (120m, matching demo-f contract), 16 items (2 per domain)
  // - demof-mock-2: time_limit_seconds = 5400 (90m), 8 items (1 per domain)
  const mockSpecs = [
    {
      formId: 'demof-mock-1',
      title: 'Demo Mock Exam 1',
      displayOrder: 1,
      timeLimitSeconds: 7200,
      itemsPerDomain: 2,
    },
    {
      formId: 'demof-mock-2',
      title: 'Demo Mock Exam 2',
      displayOrder: 2,
      timeLimitSeconds: 5400,
      itemsPerDomain: 1,
    },
  ];

  for (const spec of mockSpecs) {
    await pool.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, stable_form_id, form_kind, topic_id,
         title, slug, time_limit_seconds, display_order, form_role, description
       )
       VALUES ($1, $2, $2, 'mock_exam', NULL, $3, $2, $4, $5, 'mock', $6)`,
      [
        releaseId,
        spec.formId,
        spec.title,
        spec.timeLimitSeconds,
        spec.displayOrder,
        `Timed ${spec.title} without the Tutor.`,
      ]
    );

    let pos = 0;
    for (let d = 1; d <= 8; d += 1) {
      for (let k = 1; k <= spec.itemsPerDomain; k += 1) {
        pos += 1;
        const itemId = `${spec.formId}-item-${pos}`;
        const tsId = `demof-ts-${d}`;
        const lessonId = `demof-topic-${d}-lesson-1`;

        await pool.query(
          `INSERT INTO items (
             content_release_id, item_id, content_version, content_sha256,
             item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
             difficulty, stem_markdown, source_refs_json, status, teaching_steps_json
           )
           VALUES ($1, $2, 1, $3, 'mock_exam', NULL, $4, '{}', 'applied', $5, '[]'::jsonb, 'active', $6::jsonb)`,
          [
            releaseId,
            itemId,
            sha256(`${releaseId}:${itemId}`),
            tsId,
            `${spec.formId} question ${pos} (${tsId}).`,
            JSON.stringify([{ lesson_id: lessonId, beat_id: 'beat_1' }]),
          ]
        );

        for (let optIdx = 0; optIdx < 4; optIdx += 1) {
          const optionId = `${itemId}-opt-${optIdx + 1}`;
          await pool.query(
            `INSERT INTO item_options (
               content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
             )
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [
              releaseId,
              itemId,
              optionId,
              `Choice ${optIdx + 1} for ${itemId}`,
              optIdx === 0 ? null : 'probabilistic_vs_deterministic',
              optIdx + 1,
            ]
          );
        }

        const rationales: Record<string, string> = {};
        for (let optIdx = 0; optIdx < 4; optIdx += 1) {
          rationales[`${itemId}-opt-${optIdx + 1}`] =
            optIdx === 0 ? 'Correct answer.' : 'Distractor.';
        }
        await pool.query(
          `INSERT INTO item_keys (
             content_release_id, item_id, correct_option_id,
             per_option_rationales_json, explanation_summary, grading_source_refs_json
           )
           VALUES ($1, $2, $3, $4::jsonb, 'Mock rationale.', '[]'::jsonb)`,
          [releaseId, itemId, `${itemId}-opt-1`, JSON.stringify(rationales)]
        );
        await pool.query(
          `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
           VALUES ($1, $2, NULL, $3, $4)`,
          [releaseId, spec.formId, itemId, pos]
        );
      }
    }
  }

  if (activate) {
    await pool.query(
      `INSERT INTO active_release (singleton_id, exam_id, content_release_id, pinecone_namespace, live_since, activated_by)
       VALUES (90, 'demo-f', $1, $2, NOW(), 'test-208')
       ON CONFLICT (exam_id) DO UPDATE
         SET content_release_id = EXCLUDED.content_release_id,
             pinecone_namespace = EXCLUDED.pinecone_namespace,
             live_since = EXCLUDED.live_since,
             activated_at = NOW(),
             activated_by = EXCLUDED.activated_by`,
      [releaseId, namespace]
    );
  }
}

async function takeAndSubmitForm(params: {
  learnerId: string;
  formId: string;
  releaseId: string;
  namespace: string;
  examCode: 'ccar-f' | 'demo-f';
  answerKeys: Map<string, ItemKeyMeta>;
  chooseCorrect?: (item: ItemKeyMeta, idx: number) => boolean;
}): Promise<string> {
  const started = await startAssessmentAttempt({
    learnerId: params.learnerId,
    formId: params.formId,
    action: 'start',
    examContext: {
      examCode: params.examCode,
      releaseId: params.releaseId,
      namespace: params.namespace,
    },
  });
  if (!started.ok) {
    throw new Error(`Failed to start ${params.formId}: ${started.error} (status ${started.status})`);
  }
  const attempt = await getAttemptForLearner(params.learnerId, started.attemptId);
  if (!attempt) {
    throw new Error(`Failed to load started attempt ${started.attemptId}`);
  }

  for (let idx = 0; idx < attempt.items.length; idx += 1) {
    const item = attempt.items[idx];
    const key = params.answerKeys.get(item.itemId);
    if (!key) continue;
    const wantCorrect = params.chooseCorrect ? params.chooseCorrect(key, idx) : false;
    const option = wantCorrect
      ? item.options.find((o) => o.optionId === key.correctOptionId) ?? item.options[0]
      : item.options.find((o) => o.optionId !== key.correctOptionId) ?? item.options[0];
    const saved = await saveAttemptResponse({
      learnerId: params.learnerId,
      attemptId: attempt.attemptId,
      itemPosition: item.itemPosition,
      selectedOptionId: option.optionId,
      flagged: false,
      sequenceRev: 1,
    });
    if (!saved.ok) {
      throw new Error(`Failed to save response: ${saved.error}`);
    }
  }

  const submitted = await submitAttempt({
    learnerId: params.learnerId,
    attemptId: attempt.attemptId,
  });
  if (!submitted.ok) {
    throw new Error(`Failed to submit ${params.formId}: ${submitted.error}`);
  }
  return attempt.attemptId;
}

function createQuerySpy(pool: Pool): {
  db: { query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => Promise<QueryResult<T>> };
  recordedSql: string[];
} {
  const recordedSql: string[] = [];
  return {
    recordedSql,
    db: {
      query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
        recordedSql.push(text);
        return pool.query<T>(text, values);
      },
    },
  };
}

describe('Per-exam Mastery, review suggestions, Mock results, study order & Fix Rounds (#208)', () => {
  let db: IsolatedTestDatabase;
  let ccarKeys: Map<string, ItemKeyMeta>;
  let demoV1Keys: Map<string, ItemKeyMeta>;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('exam_mastery_fix_rounds_208');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await seedFullMockExamCourseRelease({
      connectionString: db.connectionString,
      releaseId: CCAR_RELEASE_ID,
      namespace: CCAR_NAMESPACE,
      activate: true,
    });
    ccarKeys = await loadReleaseAnswerKeys(db.connectionString, CCAR_RELEASE_ID);

    // Ensure ccar-f lessons have 3 distinct teaching beats and teaching_steps_json on tt-1-1-end & mock-exam-1.
    await dbQuery(
      `UPDATE lessons
          SET blueprint_json = jsonb_set(
            COALESCE(blueprint_json, '{}'::jsonb),
            '{teaching_beats}',
            jsonb_build_array(
              jsonb_build_object('beat_id', 'beat_1', 'title', 'First concept', 'learner', jsonb_build_object('title', 'First step for ' || lesson_id)),
              jsonb_build_object('beat_id', 'beat_2', 'title', 'Second concept', 'learner', jsonb_build_object('title', 'Second step for ' || lesson_id)),
              jsonb_build_object('beat_id', 'beat_3', 'title', 'Third concept', 'learner', jsonb_build_object('title', 'Third step for ' || lesson_id))
            )
          )
        WHERE content_release_id = $1`,
      [CCAR_RELEASE_ID]
    );
    await dbQuery(
      `WITH tt_items AS (
         SELECT fi.item_id,
                (ROW_NUMBER() OVER (ORDER BY fi.display_order ASC, fi.item_id ASC) - 1) AS rn
           FROM form_items fi
          WHERE fi.content_release_id = $1
            AND fi.form_id = 'tt-1-1-end'
       )
       UPDATE items i
          SET teaching_steps_json = CASE
            WHEN ti.rn IN (0, 1, 2) THEN '[{"lesson_id":"topic-1-1-lesson-1","beat_id":"beat_1"}]'::jsonb
            WHEN ti.rn IN (3, 4) THEN '[{"lesson_id":"topic-1-1-lesson-1","beat_id":"beat_2"}]'::jsonb
            ELSE '[{"lesson_id":"topic-1-1-lesson-1","beat_id":"beat_3"}]'::jsonb
          END
         FROM tt_items ti
        WHERE i.content_release_id = $1
          AND i.item_id = ti.item_id`,
      [CCAR_RELEASE_ID]
    );
    await dbQuery(
      `WITH mock_items AS (
         SELECT fi.item_id, ts.domain_id
           FROM form_items fi
           JOIN items i
             ON i.content_release_id = fi.content_release_id
            AND i.item_id = fi.item_id
           JOIN task_statements ts
             ON ts.content_release_id = i.content_release_id
            AND ts.task_statement_id = i.primary_task_statement_id
          WHERE fi.content_release_id = $1
            AND fi.form_id = 'mock-exam-1'
       )
       UPDATE items i
          SET teaching_steps_json = CASE mi.domain_id
            WHEN 'd1' THEN '[{"lesson_id":"topic-1-1-lesson-1","beat_id":"beat_1"}]'::jsonb
            WHEN 'd2' THEN '[{"lesson_id":"topic-2-1-lesson-1","beat_id":"beat_1"}]'::jsonb
            WHEN 'd3' THEN '[{"lesson_id":"topic-3-1-lesson-1","beat_id":"beat_1"}]'::jsonb
            WHEN 'd4' THEN '[{"lesson_id":"topic-4-1-lesson-1","beat_id":"beat_1"}]'::jsonb
            ELSE '[{"lesson_id":"topic-5-1-lesson-1","beat_id":"beat_1"}]'::jsonb
          END
         FROM mock_items mi
        WHERE i.content_release_id = $1
          AND i.item_id = mi.item_id`,
      [CCAR_RELEASE_ID]
    );

    await seedDemoFRelease({
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      studyOrder: DEMO_V1_STUDY_ORDER,
      activate: true,
    });
    await seedDemoFRelease({
      releaseId: DEMO_RELEASE_V2,
      namespace: DEMO_NAMESPACE_V2,
      studyOrder: DEMO_V2_STUDY_ORDER,
      activate: false,
    });
    demoV1Keys = await loadReleaseAnswerKeys(db.connectionString, DEMO_RELEASE_V1);

    const pool = await getDbPool();
    clearImmutableReleaseCachesForTests(pool);
  });

  afterEach(async () => {
    resetAllTestAdapters();
    const pool = await getDbPool();
    clearImmutableReleaseCachesForTests(pool);
  });

  afterAll(async () => {
    await closeDbPools();
    if (prevEnv.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    if (prevEnv.DATABASE_URL_UNPOOLED === undefined) delete process.env.DATABASE_URL_UNPOOLED;
    else process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    if (prevEnv.APP_ORIGIN === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  it('computes teaching & recall catalog curriculum_order from topic_study_order with live-release fallback to pinned release, driving step ties and primary CTA', async () => {
    const pool = await getDbPool();
    setServerClock(createFixedClock('2026-12-30T10:00:00.000Z'));

    // 1. Course outline exposes topicStudyOrder only when configured and derives contract mock time limit fallback.
    const ccarOutline = await getCourseOutline(pool, CCAR_RELEASE_ID);
    const demoOutline = await getCourseOutline(pool, DEMO_RELEASE_V1);
    expect(ccarOutline?.course.topicStudyOrder).toBeUndefined();
    expect(demoOutline?.course.topicStudyOrder).toEqual([...DEMO_V1_STUDY_ORDER]);

    // demof-mock-1 had time_limit_seconds = NULL -> resolved from demo-f contract (120 * 60 = 7200).
    const demoMock1 = demoOutline?.mockExams.find((m) => m.formId === 'demof-mock-1');
    const demoMock2 = demoOutline?.mockExams.find((m) => m.formId === 'demof-mock-2');
    expect(demoMock1?.timeLimitSeconds).toBe(7200);
    expect(demoMock2?.timeLimitSeconds).toBe(5400);

    // 2. Teaching catalog curriculum_order uses topic_study_rank * 100 + display_order for demo-f,
    //    while keeping guide display order for ccar-f.
    const ccarCatalog = await loadReleaseLessonTeachingCatalog(pool, CCAR_RELEASE_ID);
    const demoCatalog = await loadReleaseLessonTeachingCatalog(pool, DEMO_RELEASE_V1);
    const ccarL1Order = ccarCatalog.get('topic-1-1-lesson-1')?.displayOrder ?? -1;
    const ccarL3Order = ccarCatalog.get('topic-3-1-lesson-1')?.displayOrder ?? -1;
    expect(ccarL1Order).toBeLessThan(ccarL3Order);

    const demoL3Order = demoCatalog.get('demof-topic-3-lesson-1')?.displayOrder ?? -1;
    const demoL1Order = demoCatalog.get('demof-topic-1-lesson-1')?.displayOrder ?? -1;
    const demoL2Order = demoCatalog.get('demof-topic-2-lesson-1')?.displayOrder ?? -1;
    expect(demoL3Order).toBe(101);
    expect(demoL1Order).toBe(201);
    expect(demoL2Order).toBe(301);
    expect(demoL3Order).toBeLessThan(demoL1Order);

    // 3. Recall catalog curriculum_order honors topic_study_order while daily recall order stays source_kind, queued_at, id.
    const recallCatalog = await loadRecallReleaseCatalog(pool, DEMO_RELEASE_V1);
    const twin1 = recallCatalog.twinsByLessonId.get('demof-topic-1-lesson-1')?.[0];
    const twin3 = recallCatalog.twinsByLessonId.get('demof-topic-3-lesson-1')?.[0];
    expect(twin1).toBeDefined();
    expect(twin3).toBeDefined();
    expect(twin3!.lessonCurriculumOrder).toBe(101);
    expect(twin1!.lessonCurriculumOrder).toBe(201);
    expect(twin3!.lessonCurriculumOrder).toBeLessThan(twin1!.lessonCurriculumOrder);

    const learner = await upsertLearnerByWorkOsUserId(
      'workos-208-order-learner',
      'order-208@example.com'
    );

    // Insert two due lesson_review recall items with an OLDER queued_at on Topic 1 (study rank 2)
    // vs a NEWER queued_at on Topic 3 (study rank 1), proving daily question selection preserves
    // `source_kind, queued_at, id` ordering rather than re-sorting by curriculum_order.
    await pool.query(
      `INSERT INTO recall_items (
         id, learner_id, target_key, lesson_id, beat_id, preferred_quiz_asset_id,
         source_kind, stage, due_local_date, queued_at
       )
       VALUES
         ('ri-208-1', $1, $2, 'demof-topic-1-lesson-1', 'beat_1', 'demof_quiz_1_1', 'lesson_review', 'pending_first', '2026-12-29', '2026-12-28T08:00:00Z'),
         ('ri-208-2', $1, $3, 'demof-topic-3-lesson-1', 'beat_1', 'demof_quiz_3_1', 'lesson_review', 'pending_first', '2026-12-29', '2026-12-29T08:00:00Z')`,
      [
        learner.id,
        makeRecallStepKey('demof-topic-1-lesson-1', 'beat_1'),
        makeRecallStepKey('demof-topic-3-lesson-1', 'beat_1'),
      ]
    );
    const dailySession = await getOrCreateDailyRecallSession({
      learnerId: learner.id,
      examId: 'demo-f',
      now: new Date('2026-12-30T10:00:00.000Z'),
      examContext: {
        examCode: 'demo-f',
        releaseId: DEMO_RELEASE_V1,
        namespace: DEMO_NAMESPACE_V1,
      },
    });
    expect(dailySession).not.toBeNull();
    expect(dailySession!.questions).toHaveLength(2);
    const storedDaily = await pool.query<{ items_json: Array<{ recallItemId: string }> }>(
      `SELECT items_json FROM recall_daily_sessions WHERE id = $1`,
      [dailySession!.dailySessionId]
    );
    expect(storedDaily.rows[0]?.items_json.map((item) => item.recallItemId)).toEqual([
      'ri-208-1',
      'ri-208-2',
    ]);

    // 4. Take demof-tt-1 missing all items: 2 missed items map to demof-topic-1-lesson-1 (D1 14%, rank 2),
    //    2 missed items map to demof-topic-3-lesson-1 (D3 14%, rank 1), 2 map to demof-topic-2-lesson-1 (D2 13%, rank 3).
    const attemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'demof-tt-1',
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      examCode: 'demo-f',
      answerKeys: demoV1Keys,
      chooseCorrect: () => false,
    });

    const resultsV1 = await getAttemptResultsForLearner(learner.id, attemptId, pool);
    expect(resultsV1.ok).toBe(true);
    if (!resultsV1.ok) throw new Error('Expected ok results');

    // AttemptResultsDTO.lessonOrderById comes from demo-f live release (v1)
    expect(resultsV1.results.lessonOrderById?.['demof-topic-3-lesson-1']).toBe(101);
    expect(resultsV1.results.lessonOrderById?.['demof-topic-1-lesson-1']).toBe(201);
    expect(resultsV1.results.lessonOrderById?.['demof-topic-2-lesson-1']).toBe(301);

    // Most-missed teaching step & primary CTA break the 2-vs-2 tie using study-ordered lessonOrderById -> Topic 3 wins!
    const mostMissed = selectMostMissedTeachingStep(
      resultsV1.results.items,
      resultsV1.results.lessonOrderById
    );
    expect(mostMissed?.lessonId).toBe('demof-topic-3-lesson-1');
    const primaryCta = selectTopicTestPrimaryStepCta(resultsV1.results);
    expect(primaryCta?.lessonId).toBe('demof-topic-3-lesson-1');

    // Fix Round steps break the equal-count (2) & equal-weight (14%) tie using study order -> Topic 3 before Topic 1!
    const ttSummary = await buildTopicTestFixRoundSummaryForAttempt(pool, {
      learnerId: learner.id,
      results: resultsV1.results,
      targetReleaseId: DEMO_RELEASE_V1,
      examId: 'demo-f',
      includeExamParam: true,
    });
    expect(ttSummary.eligible).toBe(true);
    expect(ttSummary.steps.map((s) => s.lessonId)).toEqual([
      'demof-topic-3-lesson-1',
      'demof-topic-1-lesson-1',
      'demof-topic-2-lesson-1',
    ]);

    // 5. Switch demo-f live release to v2 (where Topic 2 is study rank 1!) -> getAttemptResultsForLearner
    //    resolves lessonOrderById from demo-f's live release (v2), NOT row 1 (ccar-f).
    await pool.query(
      `UPDATE active_release SET content_release_id = $1, pinecone_namespace = $2 WHERE exam_id = 'demo-f'`,
      [DEMO_RELEASE_V2, DEMO_NAMESPACE_V2]
    );
    clearImmutableReleaseCachesForTests(pool);

    const resultsLiveV2 = await getAttemptResultsForLearner(learner.id, attemptId, pool);
    expect(resultsLiveV2.ok).toBe(true);
    if (!resultsLiveV2.ok) throw new Error('Expected ok results with live v2');
    expect(resultsLiveV2.results.lessonOrderById?.['demof-topic-2-lesson-1']).toBe(101);
    expect(resultsLiveV2.results.lessonOrderById?.['demof-topic-1-lesson-1']).toBe(201);
    expect(resultsLiveV2.results.lessonOrderById?.['demof-topic-3-lesson-1']).toBe(301);
    expect(selectTopicTestPrimaryStepCta(resultsLiveV2.results)?.lessonId).toBe(
      'demof-topic-2-lesson-1'
    );

    // 6. When demo-f has NO live release (active_release row absent), fallback to attempts.pinned_content_release_id (v1)!
    await pool.query(`DELETE FROM active_release WHERE exam_id = 'demo-f'`);
    clearImmutableReleaseCachesForTests(pool);

    const resultsPinnedFallback = await getAttemptResultsForLearner(learner.id, attemptId, pool);
    expect(resultsPinnedFallback.ok).toBe(true);
    if (!resultsPinnedFallback.ok) throw new Error('Expected ok results with pinned fallback');
    expect(resultsPinnedFallback.results.lessonOrderById?.['demof-topic-3-lesson-1']).toBe(101);
    expect(resultsPinnedFallback.results.lessonOrderById?.['demof-topic-1-lesson-1']).toBe(201);

    // Restore demo-f v1 as live release for subsequent tests.
    await pool.query(
      `INSERT INTO active_release (singleton_id, exam_id, content_release_id, pinecone_namespace, live_since, activated_by)
       VALUES (90, 'demo-f', $1, $2, NOW(), 'test-208-restore')`,
      [DEMO_RELEASE_V1, DEMO_NAMESPACE_V1]
    );
    clearImmutableReleaseCachesForTests(pool);
  });

  it('scopes Mastery caches/queries per (releaseId, examId), resolves cross-area Topic Test slots by primary Task Statement domain with both Domain Mastered thresholds, and checks all Exam Domains dynamically', async () => {
    const pool = await getDbPool();
    setServerClock(createFixedClock('2026-12-30T11:00:00.000Z'));

    const learner = await upsertLearnerByWorkOsUserId(
      'workos-208-mastery-learner',
      'mastery-208@example.com'
    );

    // Verify metadata cache keys cleanly by (releaseId, examId) without collision.
    const ccarMeta = await loadReleaseMasteryContext(pool, CCAR_RELEASE_ID, { examId: 'ccar-f' });
    const demoMeta = await loadReleaseMasteryContext(pool, DEMO_RELEASE_V1, { examId: 'demo-f' });
    expect(ccarMeta.examId).toBe('ccar-f');
    expect(demoMeta.examId).toBe('demo-f');
    expect(ccarMeta.domains).toHaveLength(5);
    expect(demoMeta.domains).toHaveLength(8);
    // Cross-area check: demof-d2 receives 4 slots from demof-topic-2 + 2 slots from demof-topic-1 = 6 active slots.
    const d2Slots = demoMeta.resolvedSlots.filter((s) => s.domainId === 'demof-d2');
    const topic1Slots = demoMeta.resolvedSlots.filter((s) => s.topicId === 'demof-topic-1');
    expect(d2Slots).toHaveLength(6);
    expect(topic1Slots).toHaveLength(6);
    expect(topic1Slots.filter((s) => s.domainId === 'demof-d1')).toHaveLength(4);
    expect(topic1Slots.filter((s) => s.domainId === 'demof-d2')).toHaveLength(2);

    // Step A: Master demof-tt-2 (4/4 on demof-d2). demof-d2 is still missing its 2 cross-area slots in demof-topic-1!
    await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'demof-tt-2',
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      examCode: 'demo-f',
      answerKeys: demoV1Keys,
      chooseCorrect: () => true,
    });
    const snapA = await computeLearnerMastery(pool, learner.id, {
      contentReleaseId: DEMO_RELEASE_V1,
      examId: 'demo-f',
    });
    expect(snapA.topicsById['demof-topic-2'].band).toBe('mastered');
    expect(snapA.domainsById['demof-d2'].requiredSlots).toBe(6);
    expect(snapA.domainsById['demof-d2'].coveredSlots).toBe(4);
    expect(snapA.domainsById['demof-d2'].allTopicsFullyCovered).toBe(false);
    expect(snapA.domainsById['demof-d2'].band).toBe('developing');

    // Step B: Score 5/6 (83.33%) on demof-tt-1: all 4 demof-d1 slots correct + ONLY 1 of 2 demof-d2 slots correct (50% < 65%!).
    let seenD2InTopic1 = 0;
    await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'demof-tt-1',
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      examCode: 'demo-f',
      answerKeys: demoV1Keys,
      chooseCorrect: (item) => {
        if (item.primaryTaskStatementId === 'demof-ts-1') return true;
        seenD2InTopic1 += 1;
        return seenD2InTopic1 === 1;
      },
    });
    const snapB = await computeLearnerMastery(pool, learner.id, {
      contentReleaseId: DEMO_RELEASE_V1,
      examId: 'demo-f',
    });
    // Topic 1 overall is 5/6 = 83.33% -> Mastered; D1 is 4/4 = 100% -> Mastered.
    expect(snapB.topicsById['demof-topic-1'].band).toBe('mastered');
    expect(snapB.topicsById['demof-topic-1'].accuracyPct).toBeCloseTo(83.33, 1);
    expect(snapB.domainsById['demof-d1'].band).toBe('mastered');
    // D2 overall is 5/6 = 83.33% (>= 80%) and 6/6 covered, YET Topic 1's slice of D2 is 1/2 = 50% (< 65%) -> developing!
    expect(snapB.domainsById['demof-d2'].coveredSlots).toBe(6);
    expect(snapB.domainsById['demof-d2'].correctSlots).toBe(5);
    expect(snapB.domainsById['demof-d2'].accuracyPct).toBeCloseTo(83.33, 1);
    expect(snapB.domainsById['demof-d2'].allTopicsFullyCovered).toBe(true);
    expect(snapB.domainsById['demof-d2'].everyConstituentTopicAtLeast65).toBe(false);
    expect(snapB.domainsById['demof-d2'].band).toBe('developing');

    // Step C: Retake demof-tt-1 the next day (non-practice): miss all 4 demof-d1 slots, ace BOTH demof-d2 slots (2/2 = 100%)!
    setServerClock(createFixedClock('2026-12-31T11:00:00.000Z'));
    await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'demof-tt-1',
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      examCode: 'demo-f',
      answerKeys: demoV1Keys,
      chooseCorrect: (item) => item.primaryTaskStatementId === 'demof-ts-2',
    });
    const snapC = await computeLearnerMastery(pool, learner.id, {
      contentReleaseId: DEMO_RELEASE_V1,
      examId: 'demo-f',
    });
    expect(snapC.topicsById['demof-topic-1'].band).toBe('needs_review');
    expect(snapC.domainsById['demof-d1'].band).toBe('needs_review');
    // D2 is now 6/6 = 100% AND both contributing Topic slices (Topic 2: 4/4, Topic 1: 2/2) are >= 65% -> Mastered!
    expect(snapC.domainsById['demof-d2'].correctSlots).toBe(6);
    expect(snapC.domainsById['demof-d2'].allTopicsFullyCovered).toBe(true);
    expect(snapC.domainsById['demof-d2'].everyConstituentTopicAtLeast65).toBe(true);
    expect(snapC.domainsById['demof-d2'].band).toBe('mastered');

    // Verify ccar-f Mastery for the exact same learner is still 100% not_started (zero cross-exam leak).
    const ccarSnapBefore = await computeLearnerMastery(pool, learner.id, {
      contentReleaseId: CCAR_RELEASE_ID,
      examId: 'ccar-f',
    });
    expect(ccarSnapBefore.slots.filter((s) => s.hasValidEvidence)).toHaveLength(0);
    expect(ccarSnapBefore.domainsById['d1'].band).toBe('not_started');

    // Take ccar-f tt-1-1-end (all correct) -> ccar-f d1 becomes mastered while demo-f stays untouched.
    await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'tt-1-1-end',
      releaseId: CCAR_RELEASE_ID,
      namespace: CCAR_NAMESPACE,
      examCode: 'ccar-f',
      answerKeys: ccarKeys,
      chooseCorrect: () => true,
    });
    const ccarSnapAfter = await computeLearnerMastery(pool, learner.id, {
      contentReleaseId: CCAR_RELEASE_ID,
      examId: 'ccar-f',
    });
    expect(ccarSnapAfter.topicsById['topic-1-1'].band).toBe('mastered');
    expect(ccarSnapAfter.domainsById['d1'].band).toBe('mastered');

    // Verify areAllExamDomainsMastered checks ALL 8 domains of demo-f (never hardcoded to 5!).
    // Master domains 1, 3, 4, 5 (with domain 2 already mastered => 5 of 8 mastered -> MUST BE FALSE!).
    setServerClock(createFixedClock('2027-01-01T11:00:00.000Z'));
    for (const formId of ['demof-tt-1', 'demof-tt-3', 'demof-tt-4', 'demof-tt-5']) {
      await takeAndSubmitForm({
        learnerId: learner.id,
        formId,
        releaseId: DEMO_RELEASE_V1,
        namespace: DEMO_NAMESPACE_V1,
        examCode: 'demo-f',
        answerKeys: demoV1Keys,
        chooseCorrect: () => true,
      });
    }
    const snap5of8 = await computeLearnerMastery(pool, learner.id, {
      contentReleaseId: DEMO_RELEASE_V1,
      examId: 'demo-f',
    });
    const masteredCount5 = Object.values(snap5of8.domainsById).filter(
      (d) => d.band === 'mastered'
    ).length;
    expect(masteredCount5).toBe(5);
    expect(areAllExamDomainsMastered(snap5of8.domainsById)).toBe(false);

    // Master remaining domains 6, 7, 8 -> 8 of 8 mastered -> TRUE!
    for (const formId of ['demof-tt-6', 'demof-tt-7', 'demof-tt-8']) {
      await takeAndSubmitForm({
        learnerId: learner.id,
        formId,
        releaseId: DEMO_RELEASE_V1,
        namespace: DEMO_NAMESPACE_V1,
        examCode: 'demo-f',
        answerKeys: demoV1Keys,
        chooseCorrect: () => true,
      });
    }
    const snap8of8 = await computeLearnerMastery(pool, learner.id, {
      contentReleaseId: DEMO_RELEASE_V1,
      examId: 'demo-f',
    });
    expect(areAllExamDomainsMastered(snap8of8.domainsById)).toBe(true);
    // Partial-release check: if an expected contract domain is absent from domainsById, returns false.
    expect(
      areAllExamDomainsMastered(snap8of8.domainsById, [
        ...Object.keys(snap8of8.domainsById),
        'demof-d9-unpublished',
      ])
    ).toBe(false);

    // Direct unit check on computeDomainMasteryBand with contributingTopicSlices.
    const bandRes = computeDomainMasteryBand({
      domainId: 'demof-d2',
      title: 'Demo Domain 2',
      displayOrder: 2,
      constituentTopics: [],
      contributingTopicSlices: [
        { topicId: 'demof-topic-1', requiredSlots: 2, coveredSlots: 2, correctSlots: 1 },
        { topicId: 'demof-topic-2', requiredSlots: 4, coveredSlots: 4, correctSlots: 4 },
      ],
    });
    expect(bandRes.allTopicsFullyCovered).toBe(true);
    expect(bandRes.everyConstituentTopicAtLeast65).toBe(false);
    expect(bandRes.band).toBe('developing');
  });

  it('isolates review suggestions (including rows lacking a release title), contract time limits, debrief triage labels, and make-good checks per exam', async () => {
    const pool = await getDbPool();
    setServerClock(createFixedClock('2026-12-30T12:00:00.000Z'));

    const learner = await upsertLearnerByWorkOsUserId(
      'workos-208-flags-learner',
      'flags-208@example.com'
    );

    // 1. Contract fallback time limit on briefing when form.time_limit_seconds IS NULL.
    const demoBriefing = await getAssessmentBriefing(learner.id, 'demof-mock-1', {
      releaseId: DEMO_RELEASE_V1,
    });
    expect(demoBriefing?.timeLimitMinutes).toBe(120);
    expect(demoBriefing?.questionCount).toBe(16);

    // 2. Raise review flags on BOTH ccar-f mock-exam-1 and demo-f demof-mock-1 (all wrong).
    const ccarMockAttemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'mock-exam-1',
      releaseId: CCAR_RELEASE_ID,
      namespace: CCAR_NAMESPACE,
      examCode: 'ccar-f',
      answerKeys: ccarKeys,
      chooseCorrect: () => false,
    });
    const demoMockAttemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'demof-mock-1',
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      examCode: 'demo-f',
      answerKeys: demoV1Keys,
      chooseCorrect: () => false,
    });

    const ccarFlags = await getOpenReviewFlagsForLearner(
      pool,
      learner.id,
      CCAR_RELEASE_ID,
      'ccar-f'
    );
    const demoFlags = await getOpenReviewFlagsForLearner(
      pool,
      learner.id,
      DEMO_RELEASE_V1,
      'demo-f'
    );
    expect(ccarFlags.length).toBeGreaterThan(0);
    expect(demoFlags.length).toBe(8);
    expect(ccarFlags.every((f) => !f.taskStatementId.startsWith('demof-'))).toBe(true);
    expect(demoFlags.every((f) => f.taskStatementId.startsWith('demof-'))).toBe(true);

    // 3. Saved review suggestions lacking a release title (contentReleaseId: null) are NEVER dropped
    //    and derive fallback D<displayOrder> domain codes from the exam contract (never DEMOF-D1).
    const demoFlagsNoRelease = await getOpenReviewFlagsForLearner(
      pool,
      learner.id,
      null,
      'demo-f'
    );
    expect(demoFlagsNoRelease).toHaveLength(8);
    const d1FallbackFlag = demoFlagsNoRelease.find((f) => f.taskStatementId === 'demof-ts-1');
    expect(d1FallbackFlag).toBeDefined();
    expect(d1FallbackFlag?.domainCode).toBe('D1');
    expect(d1FallbackFlag?.taskStatementTitle).toBe('Exam objective demof-ts-1');

    // 4. Clearing a demo-f review flag via Topic Test clears ONLY demo-f, leaving all ccar-f flags untouched.
    await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'demof-tt-3',
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      examCode: 'demo-f',
      answerKeys: demoV1Keys,
      chooseCorrect: () => true,
    });
    const demoFlagsAfterTt = await getOpenReviewFlagsForLearner(
      pool,
      learner.id,
      DEMO_RELEASE_V1,
      'demo-f'
    );
    expect(demoFlagsAfterTt.some((f) => f.taskStatementId === 'demof-ts-3')).toBe(false);
    expect(demoFlagsAfterTt).toHaveLength(7);

    // Subsequent demo-f Mock Exam (all correct) clears remaining demo-f flags while leaving ccar-f flags intact!
    const demoMock2AttemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'demof-mock-2',
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      examCode: 'demo-f',
      answerKeys: demoV1Keys,
      chooseCorrect: () => true,
    });
    const demoFlagsAfterMock2 = await getOpenReviewFlagsForLearner(
      pool,
      learner.id,
      DEMO_RELEASE_V1,
      'demo-f'
    );
    const ccarFlagsAfterDemoClears = await getOpenReviewFlagsForLearner(
      pool,
      learner.id,
      CCAR_RELEASE_ID,
      'ccar-f'
    );
    expect(demoFlagsAfterMock2).toHaveLength(0);
    expect(ccarFlagsAfterDemoClears.length).toBe(ccarFlags.length);

    // 5. Debrief triage emits dynamic "<N>-Domain breakdown" (8 for demo-f, 5 for ccar-f) and respects timeLimitMinutes.
    const demoResults = await getAttemptResultsForLearner(learner.id, demoMockAttemptId, pool);
    const demoMockMeta = await getMockResultMetadataForAttempt(
      pool,
      learner.id,
      demoMockAttemptId,
      DEMO_RELEASE_V1,
      'demof-mock-1'
    );
    expect(demoResults.ok).toBe(true);
    if (!demoResults.ok) throw new Error('Expected ok demo mock results');
    const demoTriage = selectMockExamPreloadedItems({
      results: demoResults.results,
      mockMeta: demoMockMeta ? { ...demoMockMeta, autoSubmittedOnExpiry: true } : null,
      timeLimitMinutes: 90,
    });
    expect(demoTriage.triageSummaryLines.some((l) => l.includes('8-Domain breakdown:'))).toBe(true);
    expect(
      demoTriage.triageSummaryLines.some((l) => l.includes('90-minute timer expiry'))
    ).toBe(true);

    const ccarResults = await getAttemptResultsForLearner(learner.id, ccarMockAttemptId, pool);
    const ccarMockMeta = await getMockResultMetadataForAttempt(
      pool,
      learner.id,
      ccarMockAttemptId,
      CCAR_RELEASE_ID,
      'mock-exam-1'
    );
    expect(ccarResults.ok).toBe(true);
    if (!ccarResults.ok) throw new Error('Expected ok ccar mock results');
    const ccarTriage = selectMockExamPreloadedItems({
      results: ccarResults.results,
      mockMeta: ccarMockMeta,
    });
    expect(ccarTriage.triageSummaryLines.some((l) => l.includes('5-Domain breakdown:'))).toBe(true);

    // 6. Outage make-good check: rejecting cross-exam make-good while allowing same-exam make-good.
    const ccarIncidentRes = await recordInterruptedMockIncident({
      attemptId: ccarMockAttemptId,
      learnerId: learner.id,
      incidentKind: 'mock_exam_platform_interruption',
      notes: 'Simulated ccar-f outage',
      pool,
    });
    await expect(
      recordApprovedMakeGood({
        incidentId: ccarIncidentRes.incident.id,
        learnerId: learner.id,
        approvedMakeGoodAttemptId: demoMockAttemptId,
        approvedBy: 'ops@example.com',
        pool,
      })
    ).rejects.toThrow(/same exam/i);

    const demoIncidentRes = await recordInterruptedMockIncident({
      attemptId: demoMockAttemptId,
      learnerId: learner.id,
      incidentKind: 'mock_exam_platform_interruption',
      notes: 'Simulated demo-f outage',
      pool,
    });
    await expect(
      recordApprovedMakeGood({
        incidentId: demoIncidentRes.incident.id,
        learnerId: learner.id,
        approvedMakeGoodAttemptId: ccarMockAttemptId,
        approvedBy: 'ops@example.com',
        pool,
      })
    ).rejects.toThrow(/same exam/i);

    const approvedSameExam = await recordApprovedMakeGood({
      incidentId: demoIncidentRes.incident.id,
      learnerId: learner.id,
      approvedMakeGoodAttemptId: demoMock2AttemptId,
      approvedBy: 'ops@example.com',
      pool,
    });
    expect(approvedSameExam.approvedMakeGoodAttemptId).toBe(demoMock2AttemptId);
  });

  it('enforces per-exam Fix Rounds, supports simultaneous rounds across exams on migrated DB, rebuilds all links without stored hrefs, runs zero active_release queries, and keeps the global running-test lock', async () => {
    const pool = await getDbPool();
    setServerClock(createFixedClock('2026-12-30T13:00:00.000Z'));

    const learner = await upsertLearnerByWorkOsUserId(
      'workos-208-fixrounds-learner',
      'fixrounds-208@example.com'
    );
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email ?? 'fixrounds-208@example.com',
    });

    // Global single-running-test lock preserved across exams: an in_progress ccar-f attempt blocks demo-f start.
    const inProgressCcar = await startAssessmentAttempt({
      learnerId: learner.id,
      formId: 'tt-1-1-end',
      action: 'start',
      examContext: {
        examCode: 'ccar-f',
        releaseId: CCAR_RELEASE_ID,
        namespace: CCAR_NAMESPACE,
      },
    });
    expect(inProgressCcar.ok).toBe(true);
    if (!inProgressCcar.ok) throw new Error('Expected in-progress ccar attempt');

    const blockedDemoStart = await startAssessmentAttempt({
      learnerId: learner.id,
      formId: 'demof-tt-1',
      action: 'start',
      examContext: {
        examCode: 'demo-f',
        releaseId: DEMO_RELEASE_V1,
        namespace: DEMO_NAMESPACE_V1,
      },
    });
    expect(blockedDemoStart.ok).toBe(false);
    if (blockedDemoStart.ok || blockedDemoStart.error !== 'attempt_active') {
      throw new Error('Expected global lock conflict');
    }
    expect(blockedDemoStart.status).toBe(409);
    expect(blockedDemoStart.activeAttempt.attemptId).toBe(inProgressCcar.attemptId);

    // Finish the in-progress ccar-f topic test (all wrong) + ccar-f mock-exam-1 (all wrong) + demo-f mock-1 (all wrong).
    const ccarTtAttempt = await getAttemptForLearner(learner.id, inProgressCcar.attemptId);
    for (const item of ccarTtAttempt!.items) {
      const key = ccarKeys.get(item.itemId)!;
      const wrong = item.options.find((o) => o.optionId !== key.correctOptionId)!;
      await saveAttemptResponse({
        learnerId: learner.id,
        attemptId: inProgressCcar.attemptId,
        itemPosition: item.itemPosition,
        selectedOptionId: wrong.optionId,
        flagged: false,
        sequenceRev: 1,
      });
    }
    await submitAttempt({ learnerId: learner.id, attemptId: inProgressCcar.attemptId });

    const ccarMockAttemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'mock-exam-1',
      releaseId: CCAR_RELEASE_ID,
      namespace: CCAR_NAMESPACE,
      examCode: 'ccar-f',
      answerKeys: ccarKeys,
      chooseCorrect: () => false,
    });

    // Next-mock isolation: taking ccar-f mock-exam-1 does NOT affect demo-f suggestion!
    const demoNextBefore = await getSuggestedNextMockForLearner(
      pool,
      learner.id,
      DEMO_RELEASE_V1,
      {
        targetReleaseId: DEMO_RELEASE_V1,
        examId: 'demo-f',
        includeExamParam: true,
        isCourseOpen: true,
      }
    );
    expect(demoNextBefore).toEqual({
      kind: 'mock_exam',
      label: 'Open mock exam 1',
      href: '/mocks/demof-mock-1',
    });

    const demoMock1AttemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'demof-mock-1',
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      examCode: 'demo-f',
      answerKeys: demoV1Keys,
      chooseCorrect: () => false,
    });

    // 1. Start a ccar-f Fix Round -> inserts exam_id = 'ccar-f'.
    setServerClock(createFixedClock('2026-12-30T13:05:00.000Z'));
    const ccarStart = await startFixRoundForAttempt(pool, {
      learnerId: learner.id,
      attemptId: ccarMockAttemptId,
      targetReleaseId: CCAR_RELEASE_ID,
      examId: 'ccar-f',
      includeExamParam: true,
    });
    expect(ccarStart.ok).toBe(true);
    if (!ccarStart.ok) throw new Error(`ccar start failed: ${ccarStart.message}`);
    expect(ccarStart.firstHref).toContain('&exam=ccar-f');

    const ccarDbRow = await pool.query<{ exam_id: string; status: string }>(
      `SELECT exam_id, status FROM fix_rounds WHERE id = $1`,
      [ccarStart.round.roundId]
    );
    expect(ccarDbRow.rows[0]).toEqual({ exam_id: 'ccar-f', status: 'open' });

    // Starting another Fix Round in the SAME exam (ccar-f Topic Test) closes only ccar-f's prior open round.
    setServerClock(createFixedClock('2026-12-30T13:06:00.000Z'));
    const ccarStart2 = await startFixRoundForAttempt(pool, {
      learnerId: learner.id,
      attemptId: inProgressCcar.attemptId,
      targetReleaseId: CCAR_RELEASE_ID,
      examId: 'ccar-f',
      includeExamParam: false,
    });
    expect(ccarStart2.ok).toBe(true);
    if (!ccarStart2.ok) throw new Error(`ccar start 2 failed: ${ccarStart2.message}`);
    expect(ccarStart2.firstHref).not.toContain('exam=');

    const priorCcarRow = await pool.query<{ status: string }>(
      `SELECT status FROM fix_rounds WHERE id = $1`,
      [ccarStart.round.roundId]
    );
    expect(priorCcarRow.rows[0].status).toBe('stopped');

    // 2. Simultaneous multi-exam open Fix Rounds succeed directly on migrations 0001–0037
    //    via POST /api/fix-rounds without disturbing ccar-f's open Fix Round!
    setServerClock(createFixedClock('2026-12-30T13:08:00.000Z'));
    const demoApiRes = await fixRoundStartPost(
      new Request(`${APP_ORIGIN}/api/fix-rounds`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: demoMock1AttemptId }),
      })
    );
    expect(demoApiRes.status).toBe(200);
    const demoStart = (await demoApiRes.json()) as {
      ok: true;
      firstHref: string;
      round: { roundId: string };
    };
    expect(demoStart.ok).toBe(true);
    expect(demoStart.firstHref).toContain('&exam=demo-f');

    const demoDbRow = await pool.query<{ exam_id: string; status: string }>(
      `SELECT exam_id, status FROM fix_rounds WHERE id = $1`,
      [demoStart.round.roundId]
    );
    expect(demoDbRow.rows[0]).toEqual({ exam_id: 'demo-f', status: 'open' });

    // Both rounds are open simultaneously and isolated by exam_id!
    const activeCcar = await getActiveFixRoundForLearner(pool, learner.id, 'ccar-f', {
      includeExamParam: true,
    });
    const activeDemo = await getActiveFixRoundForLearner(pool, learner.id, 'demo-f', {
      includeExamParam: true,
    });
    expect(activeCcar?.roundId).toBe(ccarStart2.round.roundId);
    expect(activeDemo?.roundId).toBe(demoStart.round.roundId);

    // 4. Rebuilt links: corrupt stored hrefs in fix_rounds.steps_json to prove stored href is ALWAYS ignored.
    await pool.query(
      `UPDATE fix_rounds
          SET steps_json = (
            SELECT jsonb_agg(elem || jsonb_build_object('href', '/stale/corrupt?bad=1'))
              FROM jsonb_array_elements(steps_json) AS elem
          )
        WHERE id IN ($1, $2)`,
      [ccarStart2.round.roundId, demoStart.round.roundId]
    );

    const rebuiltDemoMulti = await getActiveFixRoundForLearner(pool, learner.id, 'demo-f', {
      includeExamParam: true,
    });
    const rebuiltDemoSingle = await getActiveFixRoundForLearner(pool, learner.id, 'demo-f', {
      includeExamParam: false,
    });
    const rebuiltCcarMulti = await getActiveFixRoundForLearner(pool, learner.id, 'ccar-f', {
      includeExamParam: true,
    });
    const rebuiltCcarSingle = await getActiveFixRoundForLearner(pool, learner.id, 'ccar-f', {
      includeExamParam: false,
    });

    for (const step of rebuiltDemoMulti!.steps) {
      expect(step.href).not.toContain('stale');
      expect(step.href).toBe(
        buildFixRoundLessonStepHref(step.lessonId, step.beatId, {
          examId: 'demo-f',
          includeExamParam: true,
        })
      );
      expect(step.href).toContain('&exam=demo-f');
    }
    for (const step of rebuiltDemoSingle!.steps) {
      expect(step.href).not.toContain('stale');
      expect(step.href).not.toContain('exam=');
    }
    for (const step of rebuiltCcarMulti!.steps) {
      expect(step.href).not.toContain('stale');
      // Even ccar-f gets &exam=ccar-f when viewer has >1 open exams!
      expect(step.href).toContain('&exam=ccar-f');
    }
    for (const step of rebuiltCcarSingle!.steps) {
      expect(step.href).not.toContain('stale');
      expect(step.href).not.toContain('exam=');
    }

    // Verify shared link helper contract directly across all link shapes.
    expect(
      buildFixRoundCourseFallbackHref({ examId: 'demo-f', includeExamParam: true, isExamOpen: true })
    ).toBe('/course?exam=demo-f');
    expect(
      buildFixRoundCourseFallbackHref({ examId: 'ccar-f', includeExamParam: true, isExamOpen: true })
    ).toBe('/course?exam=ccar-f');
    expect(
      buildFixRoundCourseFallbackHref({
        examId: 'demo-f',
        includeExamParam: true,
        isExamOpen: false,
      })
    ).toBe('/course');
    expect(
      buildFixRoundCourseFallbackHref({
        examId: 'demo-f',
        includeExamParam: false,
        isExamOpen: true,
      })
    ).toBe('/course');
    expect(buildFixRoundMockHref('demof-mock-1')).toBe('/mocks/demof-mock-1');
    expect(buildFixRoundResultsHref('att-123')).toBe('/attempts/att-123/results');

    // Verify GET /api/attempts/[id]/results returns rebuilt links with &exam=demo-f when both exams are open.
    const resultsApiRes = await attemptResultsGet(
      new Request(`${APP_ORIGIN}/api/attempts/${demoMock1AttemptId}/results`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ attemptId: demoMock1AttemptId }) }
    );
    expect(resultsApiRes.status).toBe(200);
    const resultsApiBody = (await resultsApiRes.json()) as {
      fixRoundSummary?: {
        steps: Array<{ href: string }>;
        round?: { steps: Array<{ href: string }> } | null;
      } | null;
    };
    expect(resultsApiBody.fixRoundSummary?.steps.length).toBeGreaterThan(0);
    for (const s of resultsApiBody.fixRoundSummary?.steps ?? []) {
      expect(s.href).toContain('&exam=demo-f');
    }
    for (const s of resultsApiBody.fixRoundSummary?.round?.steps ?? []) {
      expect(s.href).not.toContain('stale');
      expect(s.href).toContain('&exam=demo-f');
    }

    // Verify POST /api/fix-rounds/[roundId]/advance rebuilds nextHref cleanly.
    const advanceRes = await fixRoundAdvancePost(
      new Request(`${APP_ORIGIN}/api/fix-rounds/${demoStart.round.roundId}/advance`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ expectedStepIndex: 0 }),
      }),
      { params: Promise.resolve({ roundId: demoStart.round.roundId }) }
    );
    expect(advanceRes.status).toBe(200);
    const advanceBody = (await advanceRes.json()) as {
      nextHref: string | null;
      nextStep: { href: string } | null;
      fixRound: { steps: Array<{ href: string }> } | null;
    };
    expect(advanceBody.nextHref).toContain('&exam=demo-f');
    expect(advanceBody.nextHref).not.toContain('stale');
    expect(advanceBody.nextStep?.href).toContain('&exam=demo-f');
    expect(advanceBody.fixRound?.steps.length).toBeGreaterThan(0);
    for (const s of advanceBody.fixRound?.steps ?? []) {
      expect(s.href).not.toContain('stale');
      expect(s.href).toContain('&exam=demo-f');
    }

    // 5. Spy on SQL queries proving ZERO `active_release` queries execute inside Fix Rounds!
    const spy = createQuerySpy(pool);
    const demoResultsForSpy = await getAttemptResultsForLearner(
      learner.id,
      demoMock1AttemptId,
      pool,
      { activeReleaseId: DEMO_RELEASE_V1 }
    );
    const demoMetaForSpy = await getMockResultMetadataForAttempt(
      pool,
      learner.id,
      demoMock1AttemptId,
      DEMO_RELEASE_V1,
      'demof-mock-1'
    );
    expect(demoResultsForSpy.ok).toBe(true);
    if (!demoResultsForSpy.ok) throw new Error('Expected spy results');

    const demoTtAttemptForSpy = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'demof-tt-1',
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      examCode: 'demo-f',
      answerKeys: demoV1Keys,
      chooseCorrect: () => false,
    });
    const demoTtResForSpy = await getAttemptResultsForLearner(
      learner.id,
      demoTtAttemptForSpy,
      pool,
      { activeReleaseId: DEMO_RELEASE_V1 }
    );
    expect(demoTtResForSpy.ok).toBe(true);
    if (!demoTtResForSpy.ok) throw new Error('Expected demo tt results');

    spy.recordedSql.length = 0;
    await getActiveFixRoundForLearner(spy.db, learner.id, 'demo-f', { includeExamParam: true });
    await getLatestFixRoundForAttempt(spy.db, learner.id, demoMock1AttemptId, {
      includeExamParam: true,
    });
    await getSuggestedNextMockForLearner(spy.db, learner.id, DEMO_RELEASE_V1, {
      targetReleaseId: DEMO_RELEASE_V1,
      examId: 'demo-f',
      includeExamParam: true,
    });
    await buildMockFixRoundSummaryForAttempt(spy.db, {
      learnerId: learner.id,
      results: demoResultsForSpy.results,
      mockMeta: demoMetaForSpy,
      targetReleaseId: DEMO_RELEASE_V1,
      examId: 'demo-f',
      includeExamParam: true,
    });
    await buildTopicTestFixRoundSummaryForAttempt(spy.db, {
      learnerId: learner.id,
      results: demoTtResForSpy.results,
      targetReleaseId: DEMO_RELEASE_V1,
      examId: 'demo-f',
      includeExamParam: true,
    });
    // Also spy on pool.query directly while running startFixRoundForAttempt & advanceFixRoundStep!
    const origPoolQuery = pool.query.bind(pool);
    const poolSql: string[] = [];
    (pool as unknown as { query: typeof pool.query }).query = ((...args: unknown[]) => {
      if (typeof args[0] === 'string') poolSql.push(args[0]);
      else if (args[0] && typeof (args[0] as { text?: unknown }).text === 'string') {
        poolSql.push((args[0] as { text: string }).text);
      }
      return (origPoolQuery as (...a: unknown[]) => unknown)(...args);
    }) as typeof pool.query;
    try {
      const restarted = await startFixRoundForAttempt(pool, {
        learnerId: learner.id,
        attemptId: demoMock1AttemptId,
        targetReleaseId: DEMO_RELEASE_V1,
        examId: 'demo-f',
        includeExamParam: true,
      });
      expect(restarted.ok).toBe(true);
      const advancedDirect = await advanceFixRoundStep(pool, {
        learnerId: learner.id,
        roundId: demoStart.round.roundId,
        expectedStepIndex: 1,
        includeExamParam: true,
      });
      expect(advancedDirect.ok).toBe(true);
      if (advancedDirect.ok && advancedDirect.nextHref) {
        expect(advancedDirect.nextHref).toContain('&exam=demo-f');
      }
    } finally {
      (pool as unknown as { query: typeof pool.query }).query = origPoolQuery;
    }

    const activeReleaseQueries = [...spy.recordedSql, ...poolSql].filter((sql) =>
      /\bactive_release\b/i.test(sql)
    );
    expect(activeReleaseQueries).toEqual([]);

    // 6a. Lazy expiry of a demo-f first-attempt Mock Exam triggered from a ccar-f briefing call
    //     closes ONLY the demo-f open Fix Round while keeping ccar-f's open Fix Round OPEN!
    const startedDemoMock2 = await startAssessmentAttempt({
      learnerId: learner.id,
      formId: 'demof-mock-2',
      action: 'start',
      examContext: {
        examCode: 'demo-f',
        releaseId: DEMO_RELEASE_V1,
        namespace: DEMO_NAMESPACE_V1,
      },
    });
    expect(startedDemoMock2.ok).toBe(true);
    if (!startedDemoMock2.ok) throw new Error('Expected demof-mock-2 start');

    setServerClock(createFixedClock('2026-12-30T16:00:00.000Z'));
    await getAssessmentBriefing(learner.id, 'tt-1-1-end', { releaseId: CCAR_RELEASE_ID });

    const demoAfterExpiry = await getActiveFixRoundForLearner(pool, learner.id, 'demo-f');
    const ccarAfterExpiry = await getActiveFixRoundForLearner(pool, learner.id, 'ccar-f');
    expect(demoAfterExpiry).toBeNull();
    expect(ccarAfterExpiry?.roundId).toBe(ccarStart2.round.roundId);

    // 6b. Direct submission of a demo-f first-attempt Mock Exam on a second learner closes ONLY demo-f,
    //     leaving ccar-f's open Fix Round untouched!
    const learnerB = await upsertLearnerByWorkOsUserId(
      'workos-208-fixrounds-submit-learner',
      'fixrounds-submit-208@example.com'
    );
    const bCcarMock1 = await takeAndSubmitForm({
      learnerId: learnerB.id,
      formId: 'mock-exam-1',
      releaseId: CCAR_RELEASE_ID,
      namespace: CCAR_NAMESPACE,
      examCode: 'ccar-f',
      answerKeys: ccarKeys,
      chooseCorrect: () => false,
    });
    const bDemoMock1 = await takeAndSubmitForm({
      learnerId: learnerB.id,
      formId: 'demof-mock-1',
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      examCode: 'demo-f',
      answerKeys: demoV1Keys,
      chooseCorrect: () => false,
    });
    const bCcarRound = await startFixRoundForAttempt(pool, {
      learnerId: learnerB.id,
      attemptId: bCcarMock1,
      targetReleaseId: CCAR_RELEASE_ID,
      examId: 'ccar-f',
      includeExamParam: true,
    });
    const bDemoRound = await startFixRoundForAttempt(pool, {
      learnerId: learnerB.id,
      attemptId: bDemoMock1,
      targetReleaseId: DEMO_RELEASE_V1,
      examId: 'demo-f',
      includeExamParam: true,
    });
    expect(bCcarRound.ok).toBe(true);
    expect(bDemoRound.ok).toBe(true);
    if (!bCcarRound.ok || !bDemoRound.ok) throw new Error('Expected both rounds open');

    await takeAndSubmitForm({
      learnerId: learnerB.id,
      formId: 'demof-mock-2',
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      examCode: 'demo-f',
      answerKeys: demoV1Keys,
      chooseCorrect: () => true,
    });
    expect(await getActiveFixRoundForLearner(pool, learnerB.id, 'demo-f')).toBeNull();
    const bCcarStillOpen = await getActiveFixRoundForLearner(pool, learnerB.id, 'ccar-f');
    expect(bCcarStillOpen?.roundId).toBe(bCcarRound.round.roundId);

    // 7. Now that BOTH published demo-f mocks (demof-mock-1 & demof-mock-2) have been taken,
    //    getSuggestedNextMockForLearner returns the /course?exam=demo-f fallback (even though ccar-f still has untaken mocks!).
    const demoAfterAllMocksOpen = await getSuggestedNextMockForLearner(
      pool,
      learner.id,
      DEMO_RELEASE_V1,
      {
        targetReleaseId: DEMO_RELEASE_V1,
        examId: 'demo-f',
        includeExamParam: true,
        isCourseOpen: true,
      }
    );
    expect(demoAfterAllMocksOpen).toEqual({
      kind: 'course',
      label: 'Back to course',
      href: '/course?exam=demo-f',
    });

    // Also verify omitting `examId` still derives `demo-f` from the release so
    // `getLearnerMockResultsByForm` does not default to `ccar-f`.
    const demoAfterAllMocksDerived = await getSuggestedNextMockForLearner(
      pool,
      learner.id,
      DEMO_RELEASE_V1,
      {
        targetReleaseId: DEMO_RELEASE_V1,
        includeExamParam: true,
        isCourseOpen: true,
      }
    );
    expect(demoAfterAllMocksDerived).toEqual({
      kind: 'course',
      label: 'Back to course',
      href: '/course?exam=demo-f',
    });

    const demoAfterAllMocksClosed = await getSuggestedNextMockForLearner(
      pool,
      learner.id,
      DEMO_RELEASE_V1,
      {
        targetReleaseId: DEMO_RELEASE_V1,
        examId: 'demo-f',
        includeExamParam: true,
        isCourseOpen: false,
      }
    );
    expect(demoAfterAllMocksClosed).toEqual({
      kind: 'course',
      label: 'Back to course',
      href: '/course',
    });

    // Direct unit check on selectFixRoundSteps link generation & study-order tie break.
    const pureSelected = selectFixRoundSteps({
      maxSteps: 2,
      examId: 'demo-f',
      includeExamParam: true,
      items: [
        {
          itemPosition: 1,
          isCorrect: false,
          teachingSteps: [
            {
              lessonId: 'demof-topic-1-lesson-1',
              beatId: 'beat_1',
              beatIndex: 0,
              stepNumber: 1,
              lessonTitle: 'Demo Lesson 1',
              stepTitle: 'Step 1',
              href: '/stale/ignored',
              lessonDisplayOrder: 201,
              domainWeightPercent: 14,
            },
          ],
        },
        {
          itemPosition: 2,
          isCorrect: false,
          teachingSteps: [
            {
              lessonId: 'demof-topic-3-lesson-1',
              beatId: 'beat_1',
              beatIndex: 0,
              stepNumber: 1,
              lessonTitle: 'Demo Lesson 3',
              stepTitle: 'Step 1',
              href: '/stale/ignored',
              lessonDisplayOrder: 101,
              domainWeightPercent: 14,
            },
          ],
        },
      ],
    });
    expect(pureSelected.steps.map((s) => s.lessonId)).toEqual([
      'demof-topic-3-lesson-1',
      'demof-topic-1-lesson-1',
    ]);
    expect(pureSelected.steps[0].href).toBe('/lessons/demof-topic-3-lesson-1?beat=beat_1&exam=demo-f');
  });

  it('isolates Course Home Priority 2 (activeFixRound) and Lesson Session activeFixRound per exam with viewer-scoped includeExamParam (#208 B1/B5)', async () => {
    const pool = await getDbPool();
    const learner = await upsertLearnerByWorkOsUserId(
      'workos-208-home-lesson-fixround-iso',
      'home-lesson-fixround-208@example.com'
    );

    const ccarSlice: ExamContext = {
      examCode: 'ccar-f',
      rowNumber: 1,
      contract: getDefaultCcarFContract(),
      releaseId: CCAR_RELEASE_ID,
      namespace: CCAR_NAMESPACE,
      visibility: 'live',
    };
    const demoSlice: ExamContext = {
      examCode: 'demo-f',
      rowNumber: 2,
      contract: getExamContract('demo-f', '1.0'),
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      visibility: 'live',
    };
    const demoV2Slice: ExamContext = {
      examCode: 'demo-f',
      rowNumber: 2,
      contract: getExamContract('demo-f', '1.0'),
      releaseId: DEMO_RELEASE_V2,
      namespace: DEMO_NAMESPACE_V2,
      visibility: 'live',
    };

    // 1. Start ONLY a ccar-f open Fix Round first
    setServerClock(createFixedClock('2026-12-30T14:00:00.000Z'));
    const ccarMockAttemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'mock-exam-1',
      releaseId: CCAR_RELEASE_ID,
      namespace: CCAR_NAMESPACE,
      examCode: 'ccar-f',
      answerKeys: ccarKeys,
      chooseCorrect: () => false,
    });
    const ccarStart = await startFixRoundForAttempt(pool, {
      learnerId: learner.id,
      attemptId: ccarMockAttemptId,
      targetReleaseId: CCAR_RELEASE_ID,
      examId: 'ccar-f',
      includeExamParam: true,
    });
    expect(ccarStart.ok).toBe(true);
    if (!ccarStart.ok) throw new Error(ccarStart.message);

    // Course Home for demo-f MUST NOT leak ccar-f's open Fix Round!
    const demoHomeBeforeDemoRound = await getCourseHomeForLearner(pool, learner.id, {
      releaseId: DEMO_RELEASE_V1,
      examCode: 'demo-f',
      openExams: [ccarSlice, demoSlice],
      includeExamParam: true,
    });
    expect(demoHomeBeforeDemoRound.primaryAction.kind).not.toBe('fix_round');
    expect(demoHomeBeforeDemoRound.primaryAction.fixRoundId ?? null).toBeNull();

    // Course Home for ccar-f shows Priority 2 fix_round with &exam=ccar-f when includeExamParam=true,
    // and bare hrefs when includeExamParam=false.
    const ccarHomeMulti = await getCourseHomeForLearner(pool, learner.id, {
      releaseId: CCAR_RELEASE_ID,
      examCode: 'ccar-f',
      openExams: [ccarSlice, demoSlice],
      includeExamParam: true,
    });
    expect(ccarHomeMulti.primaryAction.kind).toBe('fix_round');
    expect(ccarHomeMulti.primaryAction.fixRoundId).toBe(ccarStart.round.roundId);
    expect(ccarHomeMulti.primaryAction.ctaHref).toContain('&exam=ccar-f');

    const ccarHomeSingle = await getCourseHomeForLearner(pool, learner.id, {
      releaseId: CCAR_RELEASE_ID,
      examCode: 'ccar-f',
      openExams: [ccarSlice],
      includeExamParam: false,
    });
    expect(ccarHomeSingle.primaryAction.kind).toBe('fix_round');
    expect(ccarHomeSingle.primaryAction.fixRoundId).toBe(ccarStart.round.roundId);
    expect(ccarHomeSingle.primaryAction.ctaHref).not.toContain('exam=');

    // Lesson Session for demo-f (cold + warm by lessonId + warm by sessionId) MUST NOT leak ccar-f's Fix Round!
    const demoColdBefore = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: 'demof-topic-1-lesson-1',
      addressExam: demoSlice,
      openExams: [ccarSlice, demoSlice],
    });
    expect(demoColdBefore.ok).toBe(true);
    if (!demoColdBefore.ok) throw new Error(demoColdBefore.error);
    expect(demoColdBefore.context.activeFixRound).toBeNull();

    const demoWarmByLessonBefore = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: 'demof-topic-1-lesson-1',
      addressExam: demoSlice,
      openExams: [ccarSlice, demoSlice],
    });
    expect(demoWarmByLessonBefore.ok).toBe(true);
    if (!demoWarmByLessonBefore.ok) throw new Error(demoWarmByLessonBefore.error);
    expect(demoWarmByLessonBefore.context.activeFixRound).toBeNull();

    const demoWarmBySessionBefore = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: 'demof-topic-1-lesson-1',
      sessionId: demoColdBefore.context.session.id,
      addressExam: demoSlice,
      openExams: [ccarSlice, demoSlice],
    });
    expect(demoWarmBySessionBefore.ok).toBe(true);
    if (!demoWarmBySessionBefore.ok) throw new Error(demoWarmBySessionBefore.error);
    expect(demoWarmBySessionBefore.context.activeFixRound).toBeNull();

    // 2. Now ALSO start an open demo-f Fix Round concurrently (migration 0037 dropped the legacy single-learner index)
    setServerClock(createFixedClock('2026-12-30T14:05:00.000Z'));
    const demoMockAttemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'demof-mock-1',
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      examCode: 'demo-f',
      answerKeys: demoV1Keys,
      chooseCorrect: () => false,
    });
    const demoStart = await startFixRoundForAttempt(pool, {
      learnerId: learner.id,
      attemptId: demoMockAttemptId,
      targetReleaseId: DEMO_RELEASE_V1,
      examId: 'demo-f',
      includeExamParam: true,
    });
    expect(demoStart.ok).toBe(true);
    if (!demoStart.ok) throw new Error(demoStart.message);

    // Course Home returns each exam's OWN Fix Round and derives includeExamParam from openExams
    const demoHomeMulti = await getCourseHomeForLearner(pool, learner.id, {
      releaseId: DEMO_RELEASE_V1,
      openExams: [ccarSlice, demoSlice],
    });
    expect(demoHomeMulti.primaryAction.kind).toBe('fix_round');
    expect(demoHomeMulti.primaryAction.fixRoundId).toBe(demoStart.round.roundId);
    expect(demoHomeMulti.primaryAction.ctaHref).toContain('&exam=demo-f');

    const demoHomeSingle = await getCourseHomeForLearner(pool, learner.id, {
      releaseId: DEMO_RELEASE_V1,
      examCode: 'demo-f',
      openExams: [demoSlice],
    });
    expect(demoHomeSingle.primaryAction.kind).toBe('fix_round');
    expect(demoHomeSingle.primaryAction.fixRoundId).toBe(demoStart.round.roundId);
    expect(demoHomeSingle.primaryAction.ctaHref).not.toContain('exam=');

    // Lesson Session returns each exam's OWN Fix Round across ALL 4 call sites in session-service.ts:
    // (a) warm lessonId path
    const demoWarmLesson = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: 'demof-topic-1-lesson-1',
      addressExam: demoSlice,
      openExams: [ccarSlice, demoSlice],
    });
    expect(demoWarmLesson.ok).toBe(true);
    if (!demoWarmLesson.ok) throw new Error(demoWarmLesson.error);
    expect(demoWarmLesson.context.activeFixRound?.roundId).toBe(demoStart.round.roundId);
    expect(
      demoWarmLesson.context.activeFixRound?.steps.every((s) => s.href.includes('&exam=demo-f'))
    ).toBe(true);

    // (b) warm sessionId path (with single open exam -> bare hrefs)
    const demoWarmSessionSingle = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: 'demof-topic-1-lesson-1',
      sessionId: demoColdBefore.context.session.id,
      addressExam: demoSlice,
      openExams: [demoSlice],
    });
    expect(demoWarmSessionSingle.ok).toBe(true);
    if (!demoWarmSessionSingle.ok) throw new Error(demoWarmSessionSingle.error);
    expect(demoWarmSessionSingle.context.activeFixRound?.roundId).toBe(demoStart.round.roundId);
    expect(
      demoWarmSessionSingle.context.activeFixRound?.steps.every((s) => !s.href.includes('exam='))
    ).toBe(true);

    // (c) migrateAndLoadUnfinishedLessonContext path (moving demo-f v1 session -> demo-f v2 release)
    const demoMigrated = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: 'demof-topic-1-lesson-1',
      addressExam: demoV2Slice,
      openExams: [ccarSlice, demoV2Slice],
    });
    expect(demoMigrated.ok).toBe(true);
    if (!demoMigrated.ok) throw new Error(demoMigrated.error);
    expect(demoMigrated.context.activeFixRound?.roundId).toBe(demoStart.round.roundId);
    expect(
      demoMigrated.context.activeFixRound?.steps.every((s) => s.href.includes('&exam=demo-f'))
    ).toBe(true);

    // (d) cold open path on ccar-f returns ccar-f's Fix Round with &exam=ccar-f
    const ccarCold = await startOrResumeLessonSession({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      addressExam: ccarSlice,
      openExams: [ccarSlice, demoSlice],
    });
    expect(ccarCold.ok).toBe(true);
    if (!ccarCold.ok) throw new Error(ccarCold.error);
    expect(ccarCold.context.activeFixRound?.roundId).toBe(ccarStart.round.roundId);
    expect(
      ccarCold.context.activeFixRound?.steps.every((s) => s.href.includes('&exam=ccar-f'))
    ).toBe(true);
  });

  it('clears "Worth another look" across Courses when a learner ticks a Shared Lesson Step in another Course Fix Round (AC 11)', async () => {
    const pool = await getDbPool();
    const learner = await upsertLearnerByWorkOsUserId(
      'workos-208-ac11-cross-course-worth-look',
      'ac11-worth-look-208@example.com'
    );

    // Temporarily link Shared Lesson `topic-1-1-lesson-1` into DEMO_RELEASE_V1 under `demof-topic-1`
    // and point `demof-tt-1` items at (topic-1-1-lesson-1, beat_1) so a real demo-f Fix Round
    // produces a step targeting the exact Shared Lesson Step referenced by ccar-f's `tt-1-1-end`.
    const savedDemoItems = await pool.query<{ item_id: string; teaching_steps_json: unknown }>(
      `SELECT i.item_id, i.teaching_steps_json
         FROM form_items fi
         JOIN items i
           ON i.content_release_id = fi.content_release_id
          AND i.item_id = fi.item_id
        WHERE fi.content_release_id = $1
          AND fi.form_id = 'demof-tt-1'`,
      [DEMO_RELEASE_V1]
    );
    const sharedBlueprint = (
      await pool.query<{ title: string; blueprint_json: unknown }>(
        `SELECT title, blueprint_json
           FROM lessons
          WHERE content_release_id = $1
            AND lesson_id = 'topic-1-1-lesson-1'`,
        [CCAR_RELEASE_ID]
      )
    ).rows[0];

    try {
      await pool.query(
        `INSERT INTO lessons (
           content_release_id, lesson_id, topic_id, title, slug, display_order,
           is_lab, content_sha256, blueprint_json
         ) VALUES ($1, 'topic-1-1-lesson-1', 'demof-topic-1', $2, 'topic-1-1-lesson-1', 2, FALSE, $3, $4::jsonb)
         ON CONFLICT (content_release_id, lesson_id) DO NOTHING`,
        [
          DEMO_RELEASE_V1,
          sharedBlueprint.title,
          sha256(`${DEMO_RELEASE_V1}:topic-1-1-lesson-1`),
          JSON.stringify(sharedBlueprint.blueprint_json),
        ]
      );
      await pool.query(
        `UPDATE items
            SET teaching_steps_json = '[{"lesson_id":"topic-1-1-lesson-1","beat_id":"beat_1"}]'::jsonb
          WHERE content_release_id = $1
            AND item_id = ANY($2::text[])`,
        [DEMO_RELEASE_V1, savedDemoItems.rows.map((r) => r.item_id)]
      );
      clearImmutableReleaseCachesForTests(pool);

      // Mark topic-1-1-lesson-1 completed so Priority 6 ("Worth another look") is eligible without
      // an in-progress lesson blocking it.
      await pool.query(
        `INSERT INTO lesson_progress (
           learner_id, lesson_id, status, current_beat_index, total_beats,
           completed_beats_json, completed_at, updated_at
         ) VALUES ($1, 'topic-1-1-lesson-1', 'completed', 2, 3, '[0,1,2]', '2026-12-30T14:50:00Z', '2026-12-30T14:50:00Z')`,
        [learner.id]
      );

      // 1. Fail ccar-f Topic Test `tt-1-1-end` (< 80%) at T1 -> ccar-f Course Home shows
      //    Priority 6 ("Worth another look") pointing at Shared Lesson (topic-1-1-lesson-1, beat_1).
      setServerClock(createFixedClock('2026-12-30T15:00:00.000Z'));
      await takeAndSubmitForm({
        learnerId: learner.id,
        formId: 'tt-1-1-end',
        releaseId: CCAR_RELEASE_ID,
        namespace: CCAR_NAMESPACE,
        examCode: 'ccar-f',
        answerKeys: ccarKeys,
        chooseCorrect: () => false,
      });

      const ccarHomeBefore = await getCourseHomeForLearner(pool, learner.id, {
        releaseId: CCAR_RELEASE_ID,
        examCode: 'ccar-f',
      });
      expect(ccarHomeBefore.primaryAction.kind).toBe('review_topic');
      expect(ccarHomeBefore.primaryAction.label).toBe('Worth another look');
      expect(ccarHomeBefore.primaryAction.topicId).toBe('topic-1-1');
      expect(ccarHomeBefore.primaryAction.ctaHref).toBe(
        '/lessons/topic-1-1-lesson-1?beat=beat_1'
      );

      // 2. Fail demo-f Topic Test `demof-tt-1` at T2, start a demo-f Fix Round (exam_id = 'demo-f'),
      //    and tick Shared Lesson Step (topic-1-1-lesson-1, beat_1) via advanceFixRoundStep at T3.
      setServerClock(createFixedClock('2026-12-30T15:05:00.000Z'));
      const demoTtAttemptId = await takeAndSubmitForm({
        learnerId: learner.id,
        formId: 'demof-tt-1',
        releaseId: DEMO_RELEASE_V1,
        namespace: DEMO_NAMESPACE_V1,
        examCode: 'demo-f',
        answerKeys: demoV1Keys,
        chooseCorrect: () => false,
      });
      const demoFixRound = await startFixRoundForAttempt(pool, {
        learnerId: learner.id,
        attemptId: demoTtAttemptId,
        targetReleaseId: DEMO_RELEASE_V1,
        examId: 'demo-f',
        includeExamParam: true,
      });
      expect(demoFixRound.ok).toBe(true);
      if (!demoFixRound.ok) throw new Error(demoFixRound.message);
      expect(demoFixRound.round.steps[0]).toMatchObject({
        lessonId: 'topic-1-1-lesson-1',
        beatId: 'beat_1',
      });

      setServerClock(createFixedClock('2026-12-30T15:10:00.000Z'));
      const adv = await advanceFixRoundStep(pool, {
        learnerId: learner.id,
        roundId: demoFixRound.round.roundId,
        expectedStepIndex: 0,
      });
      expect(adv.ok).toBe(true);

      // Confirm Fix Round belongs strictly to demo-f and ccar-f still has NO open Fix Round
      const frRow = await pool.query<{ exam_id: string; steps_json: Array<{ reviewedAt: string | null }> }>(
        `SELECT exam_id, steps_json FROM fix_rounds WHERE id = $1`,
        [demoFixRound.round.roundId]
      );
      expect(frRow.rows[0].exam_id).toBe('demo-f');
      expect(frRow.rows[0].steps_json[0].reviewedAt).toBe('2026-12-30T15:10:00.000Z');
      expect(await getActiveFixRoundForLearner(pool, learner.id, 'ccar-f')).toBeNull();

      // 3. Re-load ccar-f Course Home -> `loadOpenedReviewStepsAfterTests` sees the cross-Course
      //    ticked Fix Round step (reviewedAt T3 > T1) and CLEARS "Worth another look"!
      const ccarHomeAfter = await getCourseHomeForLearner(pool, learner.id, {
        releaseId: CCAR_RELEASE_ID,
        examCode: 'ccar-f',
      });
      expect(ccarHomeAfter.primaryAction.kind).not.toBe('review_topic');
      expect(ccarHomeAfter.primaryAction.label).not.toBe('Worth another look');
    } finally {
      for (const row of savedDemoItems.rows) {
        await pool.query(
          `UPDATE items
              SET teaching_steps_json = $1::jsonb
            WHERE content_release_id = $2
              AND item_id = $3`,
          [JSON.stringify(row.teaching_steps_json), DEMO_RELEASE_V1, row.item_id]
        );
      }
      await pool.query(
        `DELETE FROM lessons
          WHERE content_release_id = $1
            AND lesson_id = 'topic-1-1-lesson-1'`,
        [DEMO_RELEASE_V1]
      );
      clearImmutableReleaseCachesForTests(pool);
    }
  });
});

describe('Pre-#219 legacy learner Fix Round index collision handling (0037 excluded, 0038 included)', () => {
  let db: IsolatedTestDatabase;
  let pre0037MigrationsDir: string;
  let ccarKeys: Map<string, ItemKeyMeta>;
  let demoV1Keys: Map<string, ItemKeyMeta>;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    const migrationsRoot = path.resolve(process.cwd(), 'migrations');
    pre0037MigrationsDir = await fs.mkdtemp(path.join(os.tmpdir(), 'introspect-208-pre-0037-'));
    const files = (await fs.readdir(migrationsRoot)).filter(
      (name) => name.endsWith('.sql') && name !== '0037_drop_legacy_single_exam_keys.sql'
    );
    for (const name of files) {
      await fs.copyFile(path.join(migrationsRoot, name), path.join(pre0037MigrationsDir, name));
    }

    db = await createIsolatedTestDatabase('fix_rounds_pre0037_208');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await closeDbPools();
    await runMigrations({
      connectionString: db.connectionString,
      migrationsDir: pre0037MigrationsDir,
    });

    await seedFullMockExamCourseRelease({
      connectionString: db.connectionString,
      releaseId: CCAR_RELEASE_ID,
      namespace: CCAR_NAMESPACE,
      activate: true,
    });
    ccarKeys = await loadReleaseAnswerKeys(db.connectionString, CCAR_RELEASE_ID);

    await dbQuery(
      `UPDATE lessons
          SET blueprint_json = jsonb_set(
            COALESCE(blueprint_json, '{}'::jsonb),
            '{teaching_beats}',
            jsonb_build_array(
              jsonb_build_object('beat_id', 'beat_1', 'title', 'First concept', 'learner', jsonb_build_object('title', 'First step for ' || lesson_id))
            )
          )
        WHERE content_release_id = $1`,
      [CCAR_RELEASE_ID]
    );
    await dbQuery(
      `UPDATE items
          SET teaching_steps_json = '[{"lesson_id":"topic-1-1-lesson-1","beat_id":"beat_1"}]'::jsonb
        WHERE content_release_id = $1`,
      [CCAR_RELEASE_ID]
    );

    await seedDemoFRelease({
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      studyOrder: DEMO_V1_STUDY_ORDER,
      activate: true,
    });
    demoV1Keys = await loadReleaseAnswerKeys(db.connectionString, DEMO_RELEASE_V1);

    const pool = await getDbPool();
    clearImmutableReleaseCachesForTests(pool);
  });

  afterEach(async () => {
    resetAllTestAdapters();
    const pool = await getDbPool();
    clearImmutableReleaseCachesForTests(pool);
  });

  afterAll(async () => {
    await closeDbPools();
    if (prevEnv.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    if (prevEnv.DATABASE_URL_UNPOOLED === undefined) delete process.env.DATABASE_URL_UNPOOLED;
    else process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    if (prevEnv.APP_ORIGIN === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
    await fs.rm(pre0037MigrationsDir, { recursive: true, force: true });
  });

  it('returns HTTP 409 (OTHER_EXAM_FIX_ROUND_OPEN) when starting a second exam Fix Round before migration 0037 drops the legacy index', async () => {
    const pool = await getDbPool();
    setServerClock(createFixedClock('2026-12-30T13:00:00.000Z'));

    const learner = await upsertLearnerByWorkOsUserId(
      'workos-208-pre0037-collision',
      'pre0037-collision-208@example.com'
    );
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email ?? 'pre0037-collision-208@example.com',
    });

    const ccarAttemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'tt-1-1-end',
      releaseId: CCAR_RELEASE_ID,
      namespace: CCAR_NAMESPACE,
      examCode: 'ccar-f',
      answerKeys: ccarKeys,
      chooseCorrect: () => false,
    });
    const demoMockAttemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'demof-mock-1',
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      examCode: 'demo-f',
      answerKeys: demoV1Keys,
      chooseCorrect: () => false,
    });

    const ccarStart = await startFixRoundForAttempt(pool, {
      learnerId: learner.id,
      attemptId: ccarAttemptId,
      targetReleaseId: CCAR_RELEASE_ID,
      examId: 'ccar-f',
      includeExamParam: true,
    });
    expect(ccarStart.ok).toBe(true);
    if (!ccarStart.ok) throw new Error(ccarStart.message);

    const collisionDirect = await startFixRoundForAttempt(pool, {
      learnerId: learner.id,
      attemptId: demoMockAttemptId,
      targetReleaseId: DEMO_RELEASE_V1,
      examId: 'demo-f',
      includeExamParam: true,
    });
    expect(collisionDirect.ok).toBe(false);
    if (collisionDirect.ok) throw new Error('Expected 409 collision');
    expect(collisionDirect.status).toBe(409);
    expect(collisionDirect.error).toBe('OTHER_EXAM_FIX_ROUND_OPEN');

    const collisionApiRes = await fixRoundStartPost(
      new Request(`${APP_ORIGIN}/api/fix-rounds`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId: demoMockAttemptId }),
      })
    );
    expect(collisionApiRes.status).toBe(409);

    const ccarStillOpen = await getActiveFixRoundForLearner(pool, learner.id, 'ccar-f', {
      includeExamParam: true,
    });
    expect(ccarStillOpen?.roundId).toBe(ccarStart.round.roundId);
  });
});
