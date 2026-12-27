import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { runMigrations } from '@/lib/db/migrate';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { computeLearnerMastery } from '@/lib/mastery';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import { compileConceptCheckSurface } from '@/lib/a2ui/server-compiler';
import { upsertProductionSurface } from '@/lib/a2ui/surface-store';
import type { ActiveAttemptDetailDTO } from '@/lib/assessments/types';
import type { CourseHomeDTO, TopicDetailDTO } from '@/lib/course/home-service';
import {
  TEST_SESSION_COOKIE_NAME,
  createFixedClock,
  mintTestSessionToken,
  resetAllTestAdapters,
  setServerClock,
} from '@/lib/testing/adapters';
import { POST as assessmentStartPost } from '@/app/api/assessments/[formId]/start/route';
import { GET as attemptGet } from '@/app/api/attempts/[attemptId]/route';
import { PUT as responsePut } from '@/app/api/attempts/[attemptId]/responses/[itemPosition]/route';
import { POST as attemptSubmitPost } from '@/app/api/attempts/[attemptId]/submit/route';
import { POST as attemptAbandonPost } from '@/app/api/attempts/[attemptId]/abandon/route';
import { GET as courseHomeGet } from '@/app/api/course/home/route';
import { GET as topicDetailGet } from '@/app/api/course/topics/[topicId]/route';
import { POST as rpcPost } from '@/app/api/a2ui/rpc/route';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import { seedMultiDomainCourseRelease, upsertTestLessonProgress } from '../course/seed-fixtures';

const APP_ORIGIN = 'http://127.0.0.1:3199';

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

async function runTopicTestWithExactCorrectCount(params: {
  token: string;
  formId: string;
  correctCount: number;
  unansweredCount?: number;
  releaseId: string;
}): Promise<string> {
  const startRes = await assessmentStartPost(
    new Request(`${APP_ORIGIN}/api/assessments/${params.formId}/start`, {
      method: 'POST',
      headers: {
        Cookie: cookieHeader(params.token),
        Origin: APP_ORIGIN,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ action: 'start' }),
    }),
    { params: Promise.resolve({ formId: params.formId }) }
  );
  expect([200, 201]).toContain(startRes.status);
  const { attemptId } = (await startRes.json()) as { attemptId: string };

  const attemptRes = await attemptGet(
    new Request(`${APP_ORIGIN}/api/attempts/${attemptId}`, {
      headers: { Cookie: cookieHeader(params.token) },
    }),
    { params: Promise.resolve({ attemptId }) }
  );
  const attempt = (await attemptRes.json()) as ActiveAttemptDetailDTO;

  const keysRes = await dbQuery<{ item_id: string; correct_option_id: string }>(
    `SELECT item_id, correct_option_id FROM item_keys WHERE content_release_id = $1`,
    [params.releaseId]
  );
  const keyMap = new Map(keysRes.rows.map((r) => [r.item_id, r.correct_option_id]));

  const unansweredCount = params.unansweredCount ?? 0;
  for (let i = 0; i < attempt.items.length; i += 1) {
    const item = attempt.items[i];
    const correctOpt = keyMap.get(item.itemId)!;
    const wrongOpt = item.options.find((o) => o.optionId !== correctOpt)!.optionId;

    if (i < params.correctCount) {
      await responsePut(
        new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/${item.itemPosition}`, {
          method: 'PUT',
          headers: {
            Cookie: cookieHeader(params.token),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ selectedOptionId: correctOpt, flagged: false, sequenceRev: 1 }),
        }),
        { params: Promise.resolve({ attemptId, itemPosition: String(item.itemPosition) }) }
      );
    } else if (i < attempt.items.length - unansweredCount) {
      await responsePut(
        new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/responses/${item.itemPosition}`, {
          method: 'PUT',
          headers: {
            Cookie: cookieHeader(params.token),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ selectedOptionId: wrongOpt, flagged: false, sequenceRev: 1 }),
        }),
        { params: Promise.resolve({ attemptId, itemPosition: String(item.itemPosition) }) }
      );
    }
  }

  const submitRes = await attemptSubmitPost(
    new Request(`${APP_ORIGIN}/api/attempts/${attemptId}/submit`, {
      method: 'POST',
      headers: { Cookie: cookieHeader(params.token), Origin: APP_ORIGIN },
    }),
    { params: Promise.resolve({ attemptId }) }
  );
  expect(submitRes.status).toBe(200);
  return attemptId;
}

/**
 * Clones a seeded release into a new release and applies a targeted mutation to a single
 * slot (`slot_tt_1_1_end_01`) so we can test real Postgres release-switch supersession rules.
 */
async function createAndActivateDerivedRelease(params: {
  baseReleaseId: string;
  newReleaseId: string;
  newNamespace: string;
  targetSlotId: string;
  mutation:
    | {
        kind: 'cosmetic';
        newVersion: number;
        newStem: string;
        newRationale: string;
      }
    | {
        kind: 'replace';
        newItemId: string;
        supersedesItemId: string;
        reason: 'equivalent_refresh' | 'objective_changed' | 'invalid_key';
        confirmedBy: string | null;
        confirmedAt: string | null;
        newStem: string;
        newRationale: string;
      };
}): Promise<void> {
  const { baseReleaseId, newReleaseId, newNamespace, targetSlotId, mutation } = params;
  const manifestHash = sha256(`derived:${newReleaseId}:${Date.now()}`);

  await dbQuery(
    `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, created_by)
     VALUES ($1, $2, $3, 'published', '{}'::jsonb, 't33-supersession-test')`,
    [newReleaseId, manifestHash, newReleaseId]
  );
  await dbQuery(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
     VALUES ($1, $2, '2026-12-23')`,
    [newReleaseId, newNamespace]
  );

  await dbQuery(
    `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version, summary, out_of_scope_rules_json, metadata_json)
     SELECT $2, course_id, title, exam_code, exam_guide_version, summary, out_of_scope_rules_json, metadata_json
       FROM courses WHERE content_release_id = $1`,
    [baseReleaseId, newReleaseId]
  );
  await dbQuery(
    `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
     SELECT $2, domain_id, course_id, title, weight_percent, display_order
       FROM exam_domains WHERE content_release_id = $1`,
    [baseReleaseId, newReleaseId]
  );
  await dbQuery(
    `INSERT INTO task_statements (content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, is_v1_2_addition, display_order)
     SELECT $2, task_statement_id, domain_id, title, description, exam_guide_version, is_v1_2_addition, display_order
       FROM task_statements WHERE content_release_id = $1`,
    [baseReleaseId, newReleaseId]
  );
  await dbQuery(
    `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
     SELECT $2, topic_id, domain_id, title, summary, display_order
       FROM topics WHERE content_release_id = $1`,
    [baseReleaseId, newReleaseId]
  );
  await dbQuery(
    `INSERT INTO topic_task_statements (content_release_id, topic_id, task_statement_id, display_order)
     SELECT $2, topic_id, task_statement_id, display_order
       FROM topic_task_statements WHERE content_release_id = $1`,
    [baseReleaseId, newReleaseId]
  );
  await dbQuery(
    `INSERT INTO lessons (content_release_id, lesson_id, topic_id, title, slug, display_order, is_lab, blueprint_json, content_sha256)
     SELECT $2, lesson_id, topic_id, title, slug, display_order, is_lab, blueprint_json, content_sha256
       FROM lessons WHERE content_release_id = $1`,
    [baseReleaseId, newReleaseId]
  );
  await dbQuery(
    `INSERT INTO assessment_forms (content_release_id, form_id, form_kind, stable_form_id, topic_id, title, slug, time_limit_seconds, display_order, form_role, description)
     SELECT $2, form_id, form_kind, stable_form_id, topic_id, title, slug, time_limit_seconds, display_order, form_role, description
       FROM assessment_forms WHERE content_release_id = $1`,
    [baseReleaseId, newReleaseId]
  );
  await dbQuery(
    `INSERT INTO scenarios (content_release_id, scenario_id, form_id, archetype, title, body_markdown, artifacts_json, display_order)
     SELECT $2, scenario_id, form_id, archetype, title, body_markdown, artifacts_json, display_order
       FROM scenarios WHERE content_release_id = $1`,
    [baseReleaseId, newReleaseId]
  );

  // Copy all items EXCEPT the target slot first
  await dbQuery(
    `INSERT INTO items (
       content_release_id, item_id, content_version, content_sha256, item_kind, slot_id,
       supersedes_item_id, supersedes_reason, supersedes_confirmed_by, supersedes_confirmed_at,
       primary_task_statement_id, secondary_task_statement_ids, difficulty, stem_markdown, source_refs_json, status
     )
     SELECT $2, item_id, content_version, content_sha256, item_kind, slot_id,
            supersedes_item_id, supersedes_reason, supersedes_confirmed_by, supersedes_confirmed_at,
            primary_task_statement_id, secondary_task_statement_ids, difficulty, stem_markdown, source_refs_json, status
       FROM items
      WHERE content_release_id = $1
        AND COALESCE(slot_id, '') <> $3`,
    [baseReleaseId, newReleaseId, targetSlotId]
  );

  // Copy form_items, item_options, item_keys for untouched items
  await dbQuery(
    `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
     SELECT $2, fi.form_id, fi.scenario_id, fi.item_id, fi.display_order
       FROM form_items fi
       JOIN items i ON i.content_release_id = fi.content_release_id AND i.item_id = fi.item_id
      WHERE fi.content_release_id = $1 AND COALESCE(i.slot_id, '') <> $3`,
    [baseReleaseId, newReleaseId, targetSlotId]
  );
  await dbQuery(
    `INSERT INTO item_options (content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order)
     SELECT $2, io.item_id, io.option_id, io.text_markdown, io.distractor_flaw_type, io.display_order
       FROM item_options io
       JOIN items i ON i.content_release_id = io.content_release_id AND i.item_id = io.item_id
      WHERE io.content_release_id = $1 AND COALESCE(i.slot_id, '') <> $3`,
    [baseReleaseId, newReleaseId, targetSlotId]
  );
  await dbQuery(
    `INSERT INTO item_keys (content_release_id, item_id, correct_option_id, per_option_rationales_json, explanation_summary, grading_source_refs_json)
     SELECT $2, ik.item_id, ik.correct_option_id, ik.per_option_rationales_json, ik.explanation_summary, ik.grading_source_refs_json
       FROM item_keys ik
       JOIN items i ON i.content_release_id = ik.content_release_id AND i.item_id = ik.item_id
      WHERE ik.content_release_id = $1 AND COALESCE(i.slot_id, '') <> $3`,
    [baseReleaseId, newReleaseId, targetSlotId]
  );

  // Load base target slot item + form_item + options + key
  const targetRes = await dbQuery<{
    item_id: string;
    primary_task_statement_id: string;
    form_id: string;
    display_order: number;
    correct_option_id: string;
  }>(
    `SELECT i.item_id, i.primary_task_statement_id, fi.form_id, fi.display_order, ik.correct_option_id
       FROM items i
       JOIN form_items fi ON fi.content_release_id = i.content_release_id AND fi.item_id = i.item_id
       JOIN item_keys ik ON ik.content_release_id = i.content_release_id AND ik.item_id = i.item_id
      WHERE i.content_release_id = $1 AND i.slot_id = $2`,
    [baseReleaseId, targetSlotId]
  );
  const target = targetRes.rows[0];
  expect(target).toBeDefined();

  const newItemId = mutation.kind === 'cosmetic' ? target.item_id : mutation.newItemId;
  const contentVersion = mutation.kind === 'cosmetic' ? mutation.newVersion : 1;
  const newSha = sha256(`${newReleaseId}:${newItemId}:${mutation.newStem}`);

  await dbQuery(
    `INSERT INTO items (
       content_release_id, item_id, content_version, content_sha256, item_kind, slot_id,
       supersedes_item_id, supersedes_reason, supersedes_confirmed_by, supersedes_confirmed_at,
       primary_task_statement_id, secondary_task_statement_ids, difficulty, stem_markdown, source_refs_json, status
     )
     VALUES ($1, $2, $3, $4, 'topic_test', $5, $6, $7, $8, $9, $10, '{}', 'applied', $11, '[]'::jsonb, 'active')`,
    [
      newReleaseId,
      newItemId,
      contentVersion,
      newSha,
      targetSlotId,
      mutation.kind === 'replace' ? mutation.supersedesItemId : null,
      mutation.kind === 'replace' ? mutation.reason : null,
      mutation.kind === 'replace' ? mutation.confirmedBy : null,
      mutation.kind === 'replace' ? mutation.confirmedAt : null,
      target.primary_task_statement_id,
      mutation.newStem,
    ]
  );

  await dbQuery(
    `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
     VALUES ($1, $2, NULL, $3, $4)`,
    [newReleaseId, target.form_id, newItemId, target.display_order]
  );

  const optCorrect = `opt_${sha256(`${newReleaseId}:${newItemId}:a`).slice(0, 8)}`;
  const optWrong = `opt_${sha256(`${newReleaseId}:${newItemId}:b`).slice(0, 8)}`;

  await dbQuery(
    `INSERT INTO item_options (content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order)
     VALUES
       ($1, $2, $3, 'Updated deterministic answer.', NULL, 1),
       ($1, $2, $4, 'Updated distractor.', 'probabilistic_vs_deterministic', 2)`,
    [newReleaseId, newItemId, optCorrect, optWrong]
  );

  await dbQuery(
    `INSERT INTO item_keys (content_release_id, item_id, correct_option_id, per_option_rationales_json, explanation_summary, grading_source_refs_json)
     VALUES ($1, $2, $3, $4::jsonb, $5, '[]'::jsonb)`,
    [
      newReleaseId,
      newItemId,
      optCorrect,
      JSON.stringify({
        [optCorrect]: mutation.newRationale,
        [optWrong]: 'Updated distractor rationale.',
      }),
      `Summary for ${newReleaseId}`,
    ]
  );

  // Atomically switch active_release pointer
  await dbQuery(
    `UPDATE active_release
        SET content_release_id = $1,
            pinecone_namespace = $2,
            activated_by = 't33-supersession-test',
            activated_at = now()
      WHERE singleton_id = 1`,
    [newReleaseId, newNamespace]
  );
}

describe('Ticket #33 — Mastery Engine Bands, Non-Topic-Test Isolation, slot_id Supersession & Course Home Cascade', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t33_mastery');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await seedMultiDomainCourseRelease({
      connectionString: db.connectionString,
      releaseId: 'rel-t33-base-v1',
      namespace: 'ns-t33-base-v1',
      activate: true,
    });
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await db.drop();
  });

  it('computes exact Topic & Exam Domain Mastery bands (Not Started, Needs Review even on partial coverage, Developing on 65-79% / partial >=80% / constituent Topic <65%, and Mastered) while ignoring Lessons, ConceptChecks, Mock Exams, and abandoned attempts', async () => {
    const clock = createFixedClock('2026-12-23T10:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    const learner = await upsertLearnerByWorkOsUserId('wos_t33_bands', 'bands@example.com');
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
      ttlMs: 72 * 60 * 60 * 1000,
    });

    // 0. Brand-new learner -> Not Started everywhere
    let snap = await computeLearnerMastery(pool, learner.id);
    expect(snap.topicsById['topic-1-1'].band).toBe('not_started');
    expect(snap.topicsById['topic-1-2'].band).toBe('not_started');
    expect(snap.domainsById['d1'].band).toBe('not_started');

    // 1. Completing Lessons + submitting a ConceptCheck RPC MUST NOT affect Mastery!
    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      status: 'completed',
      updatedAtIso: '2026-12-23T10:01:00.000Z',
    });

    // Seed a ConceptCheck surface and submit a correct checkConceptAnswer RPC
    const sessionId = 'sess_t33_cc_1';
    await dbQuery(
      `INSERT INTO tutor_sessions (id, learner_id, session_kind, lesson_id, pinned_content_release_id, pinned_corpus_namespace)
       VALUES ($1, $2, 'lesson', 'topic-1-1-lesson-1', 'rel-t33-base-v1', 'ns-t33-base-v1')`,
      [sessionId, learner.id]
    );
    const compiledCc = compileConceptCheckSurface({
      surfaceId: 'cc_t33',
      useInlinePrefix: true,
      checkId: 'cc_t33_1',
      checkKind: 'single_choice',
      prompt: 'Which stop_reason continues the agentic loop?',
      examDomain: 'D1',
      taskStatement: '1.1',
      options: [
        { id: 'A', label: 'tool_use' },
        { id: 'B', label: 'end_turn' },
      ],
      answerKey: 'A',
      rationale: 'Continue the loop only while stop_reason === tool_use.',
      citationIndices: [],
    });
    await upsertProductionSurface({
      sessionId,
      surfaceId: compiledCc.surfaceId,
      placement: 'inline',
      widgetKind: 'concept_check',
      title: compiledCc.title,
      createSurfaceMessage: compiledCc.createSurfaceMessage,
      state: compiledCc.state,
      serverSecrets: compiledCc.serverSecrets as unknown as Record<string, unknown>,
    });
    const ccRes = await rpcPost(
      new Request(`${APP_ORIGIN}/api/a2ui/rpc`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sessionId,
          surfaceId: compiledCc.surfaceId,
          submissionId: 'sub_cc_t33_1',
          fn: 'checkConceptAnswer',
          args: { selectedOptionId: 'A' },
        }),
      })
    );
    expect(ccRes.status).toBe(200);

    // Abandoned Topic Test attempt MUST NOT affect Mastery!
    const abStart = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-1-end/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-1-1-end' }) }
    );
    const { attemptId: abandonedId } = (await abStart.json()) as { attemptId: string };
    await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${abandonedId}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId: abandonedId }) }
    );

    // Synthetic Mock Exam outcome MUST NOT affect Mastery!
    await dbQuery(
      `INSERT INTO attempts (id, learner_id, form_id, form_kind, topic_id, pinned_content_release_id, pinned_corpus_namespace, status, started_at, submitted_at)
       VALUES ('att_mock_ignore_1', $1, 'mock-exam-1', 'mock_exam', NULL, 'rel-t33-base-v1', 'ns-t33-base-v1', 'submitted', $2, $2)`,
      [learner.id, clock.now()]
    );
    await dbQuery(
      `INSERT INTO attempt_outcomes (attempt_id, learner_id, form_id, form_kind, topic_id, pinned_content_release_id, total_items, correct_count, unanswered_count, accuracy_pct, elapsed_seconds, graded_at)
       VALUES ('att_mock_ignore_1', $1, 'mock-exam-1', 'mock_exam', NULL, 'rel-t33-base-v1', 1, 1, 0, 100.00, 60, $2)`,
      [learner.id, clock.now()]
    );
    await dbQuery(
      `INSERT INTO attempt_outcome_items (
         attempt_id, learner_id, item_position, item_id, item_revision_id, slot_id, form_kind,
         domain_id, topic_id, primary_task_statement_id, selected_option_id, selected_display_letter,
         correct_option_id, correct_display_letter, is_correct, flagged,
         pinned_stem_markdown, pinned_options_json, pinned_explanation_summary, pinned_grading_source_refs_json, graded_at
       ) VALUES (
         'att_mock_ignore_1', $1, 0, 'item_tt_1_1_end_01_v1', 'rev1', 'slot_tt_1_1_end_01', 'mock_exam',
         'd1', 'topic-1-1', '1.1', 'opt_a', 'A', 'opt_a', 'A', true, false,
         'stem', '[]'::jsonb, 'summary', '[]'::jsonb, $2
       )`,
      [learner.id, clock.now()]
    );

    snap = await computeLearnerMastery(pool, learner.id);
    expect(snap.topicsById['topic-1-1'].band).toBe('not_started');
    expect(snap.domainsById['d1'].band).toBe('not_started');

    // 2. Partial coverage < 65% on Topic 1.2 Mid Test (3/6 = 50%, before taking End Test) -> Needs Review!
    clock.advanceMs(60_000);
    await runTopicTestWithExactCorrectCount({
      token,
      formId: 'tt-1-2-mid',
      correctCount: 3,
      releaseId: 'rel-t33-base-v1',
    });
    snap = await computeLearnerMastery(pool, learner.id);
    expect(snap.topicsById['topic-1-2']).toMatchObject({
      band: 'needs_review',
      accuracyPct: 50,
      coveredSlots: 6,
      requiredSlots: 14, // 6 Mid + 8 End
    });
    expect(snap.domainsById['d1'].band).toBe('needs_review');

    // 3. Partial coverage >= 80% on Topic 1.2 Mid Test (6/6 = 100% next day per #148, End Test still untaken) -> Developing!
    clock.advanceMs(24 * 60 * 60 * 1000);
    await runTopicTestWithExactCorrectCount({
      token,
      formId: 'tt-1-2-mid',
      correctCount: 6,
      releaseId: 'rel-t33-base-v1',
    });
    snap = await computeLearnerMastery(pool, learner.id);
    expect(snap.topicsById['topic-1-2']).toMatchObject({
      band: 'developing',
      accuracyPct: 100,
      coveredSlots: 6,
      requiredSlots: 14,
    });
    expect(snap.domainsById['d1'].band).toBe('developing');

    // 4. Complete Topic 1.2 End Test 8/8 -> Topic 1.2 = 14/14 = 100% -> Mastered!
    clock.advanceMs(60_000);
    await runTopicTestWithExactCorrectCount({
      token,
      formId: 'tt-1-2-end',
      correctCount: 8,
      releaseId: 'rel-t33-base-v1',
    });
    snap = await computeLearnerMastery(pool, learner.id);
    expect(snap.topicsById['topic-1-2']).toMatchObject({
      band: 'mastered',
      accuracyPct: 100,
      coveredSlots: 14,
      requiredSlots: 14,
    });
    // Domain 1 still missing Topic 1.1 -> Developing!
    expect(snap.domainsById['d1'].band).toBe('developing');

    // 5. Domain >= 80% overall with FULL coverage, BUT one constituent Topic < 65% -> Domain MUST be Developing!
    // Topic 1.1: 2/6 = 33.33% (Needs Review) + Topic 1.2: 14/14 = 100% -> Domain 1 = 16/20 = 80.00% overall!
    clock.advanceMs(60_000);
    await runTopicTestWithExactCorrectCount({
      token,
      formId: 'tt-1-1-end',
      correctCount: 2,
      releaseId: 'rel-t33-base-v1',
    });
    snap = await computeLearnerMastery(pool, learner.id);
    expect(snap.topicsById['topic-1-1']).toMatchObject({
      band: 'needs_review',
      accuracyPct: 33.33,
      coveredSlots: 6,
      requiredSlots: 6,
    });
    expect(snap.domainsById['d1']).toMatchObject({
      band: 'developing', // NOT Mastered because topic-1-1 is < 65%!
      accuracyPct: 80,
      coveredSlots: 20,
      requiredSlots: 20,
      allTopicsFullyCovered: true,
      everyConstituentTopicAtLeast65: false,
    });

    // 6. Raise Topic 1.1 to 4/6 = 66.67% (Developing, >= 65%) on the next day (counts per #148) -> Domain 1 = 18/20 = 90% with ALL Topics >= 65% -> Domain 1 Mastered!
    clock.advanceMs(24 * 60 * 60 * 1000);
    await runTopicTestWithExactCorrectCount({
      token,
      formId: 'tt-1-1-end',
      correctCount: 4,
      releaseId: 'rel-t33-base-v1',
    });
    snap = await computeLearnerMastery(pool, learner.id);
    expect(snap.topicsById['topic-1-1']).toMatchObject({
      band: 'developing',
      accuracyPct: 66.67,
    });
    expect(snap.domainsById['d1']).toMatchObject({
      band: 'mastered',
      accuracyPct: 90,
      coveredSlots: 20,
      requiredSlots: 20,
      allTopicsFullyCovered: true,
      everyConstituentTopicAtLeast65: true,
    });
  });

  it('enforces Course Home priority cascade (active attempt > in_progress Lesson > Needs Review lowest accuracy then Exam Domain order > next incomplete Topic) and lists past submitted attempts on Topic detail excluding abandoned attempts', async () => {
    const clock = createFixedClock('2026-12-23T11:00:00.000Z');
    setServerClock(clock);

    const learner = await upsertLearnerByWorkOsUserId('wos_t33_cascade', 'cascade@example.com');
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
      ttlMs: 72 * 60 * 60 * 1000,
    });

    // Create 3 Needs Review Topics:
    // - topic-3-1 (Domain 3, Mid Test): 3/6 = 50%
    // - topic-2-1 (Domain 2): 3/6 = 50% (tied with 3.1, but Domain 2 < Domain 3!)
    // - topic-5-1 (Domain 5): 2/6 = 33.33% (lowest accuracy overall!)
    await runTopicTestWithExactCorrectCount({
      token,
      formId: 'tt-3-1-mid',
      correctCount: 3,
      releaseId: 'rel-t33-base-v1',
    });
    clock.advanceMs(60_000);
    const attempt21Id = await runTopicTestWithExactCorrectCount({
      token,
      formId: 'tt-2-1-end',
      correctCount: 3,
      releaseId: 'rel-t33-base-v1',
    });
    clock.advanceMs(60_000);
    await runTopicTestWithExactCorrectCount({
      token,
      formId: 'tt-5-1-end',
      correctCount: 2,
      releaseId: 'rel-t33-base-v1',
    });

    // Also start and ABANDON an attempt on topic-2-1 to confirm it NEVER appears in Topic detail history
    const abStart = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-2-1-end/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-2-1-end' }) }
    );
    const { attemptId: abandoned21Id } = (await abStart.json()) as { attemptId: string };
    await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${abandoned21Id}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId: abandoned21Id }) }
    );

    // Priority 2a: Lowest accuracy first -> topic-5-1 (33.33%) wins over 50% Topics!
    const home1 = (await (
      await courseHomeGet(
        new Request(`${APP_ORIGIN}/api/course/home`, { headers: { Cookie: cookieHeader(token) } })
      )
    ).json()) as CourseHomeDTO;
    expect(home1.primaryAction.kind).toBe('review_topic');
    expect(home1.primaryAction.topicId).toBe('topic-5-1');
    expect(home1.primaryAction.ctaHref).toBe('/topics/topic-5-1');

    // Fix topic-5-1 to Mastered (6/6 = 100%) on the next day (counts per #148) -> now topic-2-1 (50%, D2) and topic-3-1 (50%, D3) tie!
    clock.advanceMs(24 * 60 * 60 * 1000);
    await runTopicTestWithExactCorrectCount({
      token,
      formId: 'tt-5-1-end',
      correctCount: 6,
      releaseId: 'rel-t33-base-v1',
    });

    // Priority 2b: Tie-break by Exam Domain order -> topic-2-1 (D2) beats topic-3-1 (D3)!
    const home2 = (await (
      await courseHomeGet(
        new Request(`${APP_ORIGIN}/api/course/home`, { headers: { Cookie: cookieHeader(token) } })
      )
    ).json()) as CourseHomeDTO;
    expect(home2.primaryAction.kind).toBe('review_topic');
    expect(home2.primaryAction.topicId).toBe('topic-2-1');
    expect(home2.primaryAction.ctaHref).toBe('/topics/topic-2-1');

    // Priority 1: Adding an in_progress Lesson preempts Needs Review Topics!
    await upsertTestLessonProgress({
      connectionString: db.connectionString,
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      status: 'in_progress',
      updatedAtIso: '2026-12-23T11:30:00.000Z',
    });
    const home3 = (await (
      await courseHomeGet(
        new Request(`${APP_ORIGIN}/api/course/home`, { headers: { Cookie: cookieHeader(token) } })
      )
    ).json()) as CourseHomeDTO;
    expect(home3.primaryAction.kind).toBe('continue_lesson');
    expect(home3.primaryAction.lessonId).toBe('topic-1-1-lesson-1');

    // Priority 0: Starting an active attempt preempts in_progress Lesson!
    const activeStart = await assessmentStartPost(
      new Request(`${APP_ORIGIN}/api/assessments/tt-1-1-end/start`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ action: 'start' }),
      }),
      { params: Promise.resolve({ formId: 'tt-1-1-end' }) }
    );
    const { attemptId: activeId } = (await activeStart.json()) as { attemptId: string };

    const home4 = (await (
      await courseHomeGet(
        new Request(`${APP_ORIGIN}/api/course/home`, { headers: { Cookie: cookieHeader(token) } })
      )
    ).json()) as CourseHomeDTO;
    expect(home4.primaryAction.kind).toBe('resume_attempt');
    expect(home4.primaryAction.attemptId).toBe(activeId);

    // Clean up active attempt
    await attemptAbandonPost(
      new Request(`${APP_ORIGIN}/api/attempts/${activeId}/abandon`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ confirmed: true }),
      }),
      { params: Promise.resolve({ attemptId: activeId }) }
    );

    // Topic Detail (/api/course/topics/topic-2-1): live Mastery + submitted attempt history (excluding abandoned!)
    const topic21Res = await topicDetailGet(
      new Request(`${APP_ORIGIN}/api/course/topics/topic-2-1`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ topicId: 'topic-2-1' }) }
    );
    expect(topic21Res.status).toBe(200);
    const topic21 = (await topic21Res.json()) as TopicDetailDTO;
    expect(topic21.mastery).toMatchObject({
      band: 'needs_review',
      bandLabel: 'Needs review',
      accuracyPct: 50,
      coveredSlots: 6,
      requiredSlots: 6,
    });
    expect(topic21.pastAttempts).toHaveLength(1);
    expect(topic21.pastAttempts[0]).toMatchObject({
      attemptId: attempt21Id,
      correctCount: 3,
      totalItems: 6,
      accuracyPct: 50,
      resultsUrl: `/attempts/${attempt21Id}/results`,
    });
  });

  it('proves real-Postgres release-switch conditional slot_id supersession: cosmetic & multi-hop confirmed equivalent_refresh preserve Mastery, while objective_changed & invalid_key drop carry-forward WITHOUT mutating historical Results', async () => {
    const clock = createFixedClock('2026-12-23T12:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    const learner = await upsertLearnerByWorkOsUserId('wos_t33_super', 'super@example.com');
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
      ttlMs: 72 * 60 * 60 * 1000,
    });

    // 1. Learner aces Topic 1.1 on rel-t33-base-v1 (6/6 = 100% -> Mastered)
    const r1AttemptId = await runTopicTestWithExactCorrectCount({
      token,
      formId: 'tt-1-1-end',
      correctCount: 6,
      releaseId: 'rel-t33-base-v1',
    });

    const r1ResultsOriginal = await getAttemptResultsForLearner(learner.id, r1AttemptId, pool);
    expect(r1ResultsOriginal.ok).toBe(true);
    if (!r1ResultsOriginal.ok) throw new Error('expected ok');
    const originalR1Snapshot = JSON.stringify({
      accuracyPct: r1ResultsOriginal.results.accuracyPct,
      correctCount: r1ResultsOriginal.results.correctCount,
      items: r1ResultsOriginal.results.items.map((i) => ({
        itemId: i.itemId,
        stem: i.stemMarkdown,
        rationales: i.options.map((o) => o.rationale),
      })),
    });

    let snap = await computeLearnerMastery(pool, learner.id);
    expect(snap.topicsById['topic-1-1']).toMatchObject({
      band: 'mastered',
      accuracyPct: 100,
      coveredSlots: 6,
      requiredSlots: 6,
    });

    const targetSlot = 'slot_tt_1_1_end_01';

    // 2. Release 2 — COSMETIC edit (same item_id, bumped content_version=2, new sha256/stem/rationale)
    await createAndActivateDerivedRelease({
      baseReleaseId: 'rel-t33-base-v1',
      newReleaseId: 'rel-t33-cosmetic-v2',
      newNamespace: 'ns-t33-cosmetic-v2',
      targetSlotId: targetSlot,
      mutation: {
        kind: 'cosmetic',
        newVersion: 2,
        newStem: 'Cosmetically clarified stem v2.',
        newRationale: 'Cosmetically clarified rationale v2.',
      },
    });

    snap = await computeLearnerMastery(pool, learner.id);
    expect(snap.topicsById['topic-1-1']).toMatchObject({
      band: 'mastered',
      accuracyPct: 100,
      coveredSlots: 6,
      requiredSlots: 6,
    });

    // 3. Release 3 -> Release 4 — MULTI-HOP reviewer-confirmed equivalent_refresh chain (v1 -> v2 -> v3)!
    await createAndActivateDerivedRelease({
      baseReleaseId: 'rel-t33-cosmetic-v2',
      newReleaseId: 'rel-t33-equiv-v3',
      newNamespace: 'ns-t33-equiv-v3',
      targetSlotId: targetSlot,
      mutation: {
        kind: 'replace',
        newItemId: 'item_tt_1_1_end_01_v2',
        supersedesItemId: 'item_tt_1_1_end_01_v1',
        reason: 'equivalent_refresh',
        confirmedBy: 'reviewer-alice',
        confirmedAt: '2026-12-23T12:10:00.000Z',
        newStem: 'Equivalent refresh hop 1 stem.',
        newRationale: 'Equivalent refresh hop 1 rationale.',
      },
    });
    await createAndActivateDerivedRelease({
      baseReleaseId: 'rel-t33-equiv-v3',
      newReleaseId: 'rel-t33-equiv-v4',
      newNamespace: 'ns-t33-equiv-v4',
      targetSlotId: targetSlot,
      mutation: {
        kind: 'replace',
        newItemId: 'item_tt_1_1_end_01_v3',
        supersedesItemId: 'item_tt_1_1_end_01_v2',
        reason: 'equivalent_refresh',
        confirmedBy: 'reviewer-bob',
        confirmedAt: '2026-12-23T12:20:00.000Z',
        newStem: 'Equivalent refresh hop 2 stem.',
        newRationale: 'Equivalent refresh hop 2 rationale.',
      },
    });

    snap = await computeLearnerMastery(pool, learner.id);
    expect(snap.topicsById['topic-1-1']).toMatchObject({
      band: 'mastered',
      accuracyPct: 100,
      coveredSlots: 6,
      requiredSlots: 6,
    });
    const slotEvidenceV4 = snap.slots.find((s) => s.slotId === targetSlot);
    expect(slotEvidenceV4?.eligibleItemIds).toEqual([
      'item_tt_1_1_end_01_v3',
      'item_tt_1_1_end_01_v2',
      'item_tt_1_1_end_01_v1',
    ]);

    // 4. Release 5 — objective_changed BREAKS carry-forward immediately!
    await createAndActivateDerivedRelease({
      baseReleaseId: 'rel-t33-equiv-v4',
      newReleaseId: 'rel-t33-objchg-v5',
      newNamespace: 'ns-t33-objchg-v5',
      targetSlotId: targetSlot,
      mutation: {
        kind: 'replace',
        newItemId: 'item_tt_1_1_end_01_v4',
        supersedesItemId: 'item_tt_1_1_end_01_v3',
        reason: 'objective_changed',
        confirmedBy: null,
        confirmedAt: null,
        newStem: 'New objective stem requiring fresh evidence.',
        newRationale: 'New objective rationale.',
      },
    });

    snap = await computeLearnerMastery(pool, learner.id);
    // Slot 1 carry-forward dropped: 5/6 slots covered -> drops from Mastered to Developing!
    expect(snap.topicsById['topic-1-1']).toMatchObject({
      band: 'developing',
      accuracyPct: 100,
      coveredSlots: 5,
      requiredSlots: 6,
    });
    const slotEvidenceV5 = snap.slots.find((s) => s.slotId === targetSlot);
    expect(slotEvidenceV5?.hasValidEvidence).toBe(false);
    expect(slotEvidenceV5?.eligibleItemIds).toEqual(['item_tt_1_1_end_01_v4']);

    // Historical R1 Results MUST BE 100% UNMUTATED!
    const r1ResultsAfterObjChg = await getAttemptResultsForLearner(learner.id, r1AttemptId, pool);
    expect(r1ResultsAfterObjChg.ok).toBe(true);
    if (!r1ResultsAfterObjChg.ok) throw new Error('expected ok');
    expect(
      JSON.stringify({
        accuracyPct: r1ResultsAfterObjChg.results.accuracyPct,
        correctCount: r1ResultsAfterObjChg.results.correctCount,
        items: r1ResultsAfterObjChg.results.items.map((i) => ({
          itemId: i.itemId,
          stem: i.stemMarkdown,
          rationales: i.options.map((o) => o.rationale),
        })),
      })
    ).toBe(originalR1Snapshot);

    // Fresh Topic Test on rel-t33-objchg-v5 the next day (counts per #148) restores Mastered!
    clock.advanceMs(24 * 60 * 60 * 1000);
    await runTopicTestWithExactCorrectCount({
      token,
      formId: 'tt-1-1-end',
      correctCount: 6,
      releaseId: 'rel-t33-objchg-v5',
    });
    snap = await computeLearnerMastery(pool, learner.id);
    expect(snap.topicsById['topic-1-1']).toMatchObject({
      band: 'mastered',
      accuracyPct: 100,
      coveredSlots: 6,
      requiredSlots: 6,
    });

    // 5. Release 6 — invalid_key BREAKS carry-forward immediately WITHOUT mutating historical Results!
    await createAndActivateDerivedRelease({
      baseReleaseId: 'rel-t33-objchg-v5',
      newReleaseId: 'rel-t33-invkey-v6',
      newNamespace: 'ns-t33-invkey-v6',
      targetSlotId: targetSlot,
      mutation: {
        kind: 'replace',
        newItemId: 'item_tt_1_1_end_01_v5',
        supersedesItemId: 'item_tt_1_1_end_01_v4',
        reason: 'invalid_key',
        confirmedBy: null,
        confirmedAt: null,
        newStem: 'Corrected key replacement stem.',
        newRationale: 'Corrected key rationale.',
      },
    });

    snap = await computeLearnerMastery(pool, learner.id);
    expect(snap.topicsById['topic-1-1']).toMatchObject({
      band: 'developing',
      accuracyPct: 100,
      coveredSlots: 5,
      requiredSlots: 6,
    });
    const slotEvidenceV6 = snap.slots.find((s) => s.slotId === targetSlot);
    expect(slotEvidenceV6?.hasValidEvidence).toBe(false);
    expect(slotEvidenceV6?.eligibleItemIds).toEqual(['item_tt_1_1_end_01_v5']);

    // Historical R1 Results STILL byte-identical!
    const r1ResultsAfterInvKey = await getAttemptResultsForLearner(learner.id, r1AttemptId, pool);
    expect(r1ResultsAfterInvKey.ok).toBe(true);
    if (!r1ResultsAfterInvKey.ok) throw new Error('expected ok');
    expect(
      JSON.stringify({
        accuracyPct: r1ResultsAfterInvKey.results.accuracyPct,
        correctCount: r1ResultsAfterInvKey.results.correctCount,
        items: r1ResultsAfterInvKey.results.items.map((i) => ({
          itemId: i.itemId,
          stem: i.stemMarkdown,
          rationales: i.options.map((o) => o.rationale),
        })),
      })
    ).toBe(originalR1Snapshot);
  });

  it('ignores rolled_back and unactivated staged releases in supersession lineage (release-migration-open-lessons-F5)', async () => {
    const clock = createFixedClock('2026-12-25T15:00:00.000Z');
    setServerClock(clock);
    const pool = await getDbPool();

    const learner = await upsertLearnerByWorkOsUserId('wos_t33_f5_rollback', 't33-f5@example.com');
    const token = mintTestSessionToken({
      workosUserId: learner.workosUserId,
      email: learner.email,
      ttlMs: 6 * 60 * 60 * 1000,
    });

    // Activate base release & record activation history (as CLI activation does in prod)
    await dbQuery(
      `UPDATE active_release
          SET content_release_id = 'rel-t33-base-v1',
              pinecone_namespace = 'ns-t33-base-v1'
        WHERE singleton_id = 1`
    );
    await dbQuery(
      `INSERT INTO release_activation_history (content_release_id, pinecone_namespace, action, actor)
       VALUES ('rel-t33-base-v1', 'ns-t33-base-v1', 'activate', 'test')`
    );

    // Master Topic 1.1 on rel-t33-base-v1 (6/6)
    await runTopicTestWithExactCorrectCount({
      token,
      formId: 'tt-1-1-end',
      correctCount: 6,
      releaseId: 'rel-t33-base-v1',
    });

    const targetSlot = 'slot_tt_1_1_end_01';

    // Publish a BAD release marking item_tt_1_1_end_01_v2_f5 as invalid_key, then roll it back!
    await createAndActivateDerivedRelease({
      baseReleaseId: 'rel-t33-base-v1',
      newReleaseId: 'rel-t33-f5-bad-rolled-back',
      newNamespace: 'ns-t33-f5-bad-rolled-back',
      targetSlotId: targetSlot,
      mutation: {
        kind: 'replace',
        newItemId: 'item_tt_1_1_end_01_v2_f5',
        supersedesItemId: 'item_tt_1_1_end_01_v1',
        reason: 'invalid_key',
        confirmedBy: null,
        confirmedAt: null,
        newStem: 'Bad mis-tagged stem.',
        newRationale: 'Bad mis-tagged rationale.',
      },
    });
    await dbQuery(
      `UPDATE content_releases SET status = 'rolled_back' WHERE id = 'rel-t33-f5-bad-rolled-back'`
    );

    // Publish and activate the FIXED release marking the same item as confirmed equivalent_refresh
    await createAndActivateDerivedRelease({
      baseReleaseId: 'rel-t33-base-v1',
      newReleaseId: 'rel-t33-f5-fixed',
      newNamespace: 'ns-t33-f5-fixed',
      targetSlotId: targetSlot,
      mutation: {
        kind: 'replace',
        newItemId: 'item_tt_1_1_end_01_v2_f5',
        supersedesItemId: 'item_tt_1_1_end_01_v1',
        reason: 'equivalent_refresh',
        confirmedBy: 'reviewer@introspect.dev',
        confirmedAt: '2026-12-25T15:05:00.000Z',
        newStem: 'Confirmed equivalent refresh stem.',
        newRationale: 'Confirmed equivalent refresh rationale.',
      },
    });
    await dbQuery(
      `INSERT INTO release_activation_history (content_release_id, pinecone_namespace, action, actor)
       VALUES ('rel-t33-f5-fixed', 'ns-t33-f5-fixed', 'activate', 'test')`
    );

    // Also stage an UNACTIVATED release rel-t33-f5-staged marking the same item as objective_changed
    // (NOT activated in active_release and NOT present in release_activation_history!)
    await createAndActivateDerivedRelease({
      baseReleaseId: 'rel-t33-base-v1',
      newReleaseId: 'rel-t33-f5-staged',
      newNamespace: 'ns-t33-f5-staged',
      targetSlotId: targetSlot,
      mutation: {
        kind: 'replace',
        newItemId: 'item_tt_1_1_end_01_v2_f5',
        supersedesItemId: 'item_tt_1_1_end_01_v1',
        reason: 'objective_changed',
        confirmedBy: null,
        confirmedAt: null,
        newStem: 'Unactivated staged stem.',
        newRationale: 'Unactivated staged rationale.',
      },
    });
    // Restore active_release to rel-t33-f5-fixed (so rel-t33-f5-staged was never activated)
    await dbQuery(
      `UPDATE active_release
          SET content_release_id = 'rel-t33-f5-fixed',
              pinecone_namespace = 'ns-t33-f5-fixed'
        WHERE singleton_id = 1`
    );

    const snap = await computeLearnerMastery(pool, learner.id);
    // Carry-forward MUST survive (6/6 Mastered) — neither rolled_back nor unactivated staged release may poison it!
    expect(snap.topicsById['topic-1-1']).toMatchObject({
      band: 'mastered',
      accuracyPct: 100,
      coveredSlots: 6,
      requiredSlots: 6,
    });
  });
});
