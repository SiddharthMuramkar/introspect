import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { GET as debriefSessionGet } from '@/app/api/debrief/[sessionId]/route';
import { POST as debriefPost } from '@/app/api/debrief/route';
import {
  saveAttemptResponse,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery } from '@/lib/db/pool';
import {
  DEBRIEF_SUMMARY_SURFACE_ID,
  buildDebriefSessionApiResponse,
  loadDebriefSessionById,
  type DebriefSessionApiResponse,
} from '@/lib/debrief';
import {
  TEST_SESSION_COOKIE_NAME,
  createInMemoryPineconeAdapter,
  mintTestSessionToken,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const APP_ORIGIN = 'http://127.0.0.1:3219';
const RELEASE_ID = 'rel-s80-legacy-debrief-v1';
const NAMESPACE = 'ns-s80-legacy-debrief-v1';

const RAW_TITLES = {
  ttSingle: 'Topic 1.1 Test: Agentic Loop Mechanics & Model-Driven Control',
  ttMid: 'Topic 1.2 Mid-Topic Test: Multi-Agent Coordination & Subagents',
  ttEnd: 'Topic 1.2 End-of-Topic Test: Context Isolation & Handoffs',
  mock2:
    'Mock Exam 2: Financial Disputes, Payments Refactor, Legacy Supply Chain & Contract Extraction',
} as const;

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function cookieHeader(token: string): string {
  return `${TEST_SESSION_COOKIE_NAME}=${token}`;
}

async function seedLegacyDebriefRelease(): Promise<void> {
  await dbQuery(
    `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, created_by)
     VALUES ($1, $2, 'v1.2-s80-debrief', 'published', '{}'::jsonb, 's80-debrief-test')`,
    [RELEASE_ID, sha256(RELEASE_ID)]
  );
  await dbQuery(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
     VALUES ($1, $2, '2026-12-25')`,
    [RELEASE_ID, NAMESPACE]
  );
  await dbQuery(
    `INSERT INTO courses (
       content_release_id, course_id, title, exam_code, exam_guide_version, summary,
       out_of_scope_rules_json, metadata_json
     ) VALUES ($1, 'ccar-f-v1.2', 'CCA-F', 'CCA-F', '1.2', 'Summary.', '[]'::jsonb, $2::jsonb)`,
    [
      RELEASE_ID,
      JSON.stringify({
        topic_learner_titles: {
          'topic-1-1': 'How agents loop',
          'topic-1-2': 'Teams of agents',
        },
      }),
    ]
  );
  await dbQuery(
    `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
     VALUES ($1, 'd1', 'ccar-f-v1.2', 'Agentic Architecture & Orchestration', 27, 1)`,
    [RELEASE_ID]
  );
  await dbQuery(
    `INSERT INTO task_statements (
       content_release_id, task_statement_id, domain_id, title, description,
       exam_guide_version, is_v1_2_addition, display_order
     ) VALUES
       ($1, '1.1', 'd1', 'Design and implement agentic loops', 'Loop mechanics.', '1.2', false, 1),
       ($1, '1.2', 'd1', 'Orchestrate multi-agent systems', 'Multi-agent patterns.', '1.2', false, 2)`,
    [RELEASE_ID]
  );
  await dbQuery(
    `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
     VALUES
       ($1, 'topic-1-1', 'd1', 'Topic 1.1: Agentic Loop Mechanics & Model-Driven Control', 'Loops.', 1),
       ($1, 'topic-1-2', 'd1', 'Topic 1.2: Multi-Agent Coordination', 'Teams.', 2)`,
    [RELEASE_ID]
  );
  await dbQuery(
    `INSERT INTO topic_task_statements (content_release_id, topic_id, task_statement_id, display_order)
     VALUES
       ($1, 'topic-1-1', '1.1', 1),
       ($1, 'topic-1-2', '1.2', 1)`,
    [RELEASE_ID]
  );
  await dbQuery(
    `INSERT INTO lessons (
       content_release_id, lesson_id, topic_id, title, slug, display_order, is_lab, blueprint_json, content_sha256
     ) VALUES
       ($1, 'topic-1-1-lesson-1', 'topic-1-1', 'Topic 1.1 · Lesson 1: Agentic Loop Lifecycle', 'topic-1-1-lesson-1', 1, false, '{"learner_title":"How an agent knows when to stop"}'::jsonb, $2),
       ($1, 'topic-1-2-lesson-1', 'topic-1-2', 'Topic 1.2 · Lesson 1: Coordinator Patterns', 'topic-1-2-lesson-1', 1, false, '{"learner_title":"How a coordinator splits work"}'::jsonb, $3)`,
    [RELEASE_ID, sha256('l-1-1'), sha256('l-1-2')]
  );

  const forms = [
    {
      formId: 'tt-1-1-end',
      kind: 'topic_test',
      topicId: 'topic-1-1',
      title: RAW_TITLES.ttSingle,
      displayOrder: 1,
      role: 'end_of_topic',
      timeLimit: null,
      tsId: '1.1',
      itemCount: 3,
    },
    {
      formId: 'tt-1-2-mid',
      kind: 'topic_test',
      topicId: 'topic-1-2',
      title: RAW_TITLES.ttMid,
      displayOrder: 1,
      role: 'mid_topic',
      timeLimit: null,
      tsId: '1.2',
      itemCount: 2,
    },
    {
      formId: 'tt-1-2-end',
      kind: 'topic_test',
      topicId: 'topic-1-2',
      title: RAW_TITLES.ttEnd,
      displayOrder: 2,
      role: 'end_of_topic',
      timeLimit: null,
      tsId: '1.2',
      itemCount: 2,
    },
    {
      formId: 'mock-exam-2',
      kind: 'mock_exam',
      topicId: null,
      title: RAW_TITLES.mock2,
      displayOrder: 2,
      role: 'mock',
      timeLimit: 7200,
      tsId: '1.1',
      itemCount: 2,
    },
  ] as const;

  for (const form of forms) {
    await dbQuery(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, form_kind, stable_form_id, topic_id,
         title, slug, time_limit_seconds, display_order, form_role, description
       ) VALUES ($1, $2, $3, $2, $4, $5, $2, $6, $7, $8, 'Description.')`,
      [
        RELEASE_ID,
        form.formId,
        form.kind,
        form.topicId,
        form.title,
        form.timeLimit,
        form.displayOrder,
        form.role,
      ]
    );

    let scenarioId: string | null = null;
    if (form.kind === 'mock_exam') {
      scenarioId = 'mock2_s1';
      await dbQuery(
        `INSERT INTO scenarios (
           content_release_id, scenario_id, form_id, archetype, title, body_markdown, artifacts_json, display_order
         ) VALUES ($1, $2, $3, 'A1', 'Financial Disputes', 'Scenario context.', '[]'::jsonb, 1)`,
        [RELEASE_ID, scenarioId, form.formId]
      );
    }

    for (let i = 1; i <= form.itemCount; i += 1) {
      const itemId = `item_${form.formId.replace(/-/g, '_')}_${i}_v1`;
      const slotId = form.kind === 'topic_test' ? `slot_${form.formId.replace(/-/g, '_')}_${i}` : null;
      const optA = `opt_${sha256(`${itemId}:a`).slice(0, 8)}`;
      const optB = `opt_${sha256(`${itemId}:b`).slice(0, 8)}`;

      await dbQuery(
        `INSERT INTO items (
           content_release_id, item_id, content_version, content_sha256,
           item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
           difficulty, stem_markdown, source_refs_json, status
         ) VALUES ($1, $2, 1, $3, $4, $5, $6, '{}', 'applied', $7, '[]'::jsonb, 'active')`,
        [RELEASE_ID, itemId, sha256(itemId), form.kind, slotId, form.tsId, `Question ${i} on ${form.formId}`]
      );
      await dbQuery(
        `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
         VALUES ($1, $2, $3, $4, $5)`,
        [RELEASE_ID, form.formId, scenarioId, itemId, i]
      );
      await dbQuery(
        `INSERT INTO item_options (
           content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
         ) VALUES
           ($1, $2, $3, 'Correct answer.', NULL, 1),
           ($1, $2, $4, 'Wrong answer.', 'probabilistic_vs_deterministic', 2)`,
        [RELEASE_ID, itemId, optA, optB]
      );
      await dbQuery(
        `INSERT INTO item_keys (
           content_release_id, item_id, correct_option_id,
           per_option_rationales_json, explanation_summary, grading_source_refs_json
         ) VALUES ($1, $2, $3, $4::jsonb, 'Explanation summary.', '[]'::jsonb)`,
        [
          RELEASE_ID,
          itemId,
          optA,
          JSON.stringify({
            [optA]: 'Correct rationale.',
            [optB]: 'Wrong rationale.',
          }),
        ]
      );
    }
  }

  await dbQuery(
    `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, activated_by, activated_at)
     VALUES (1, $1, $2, 's80-debrief-test', now())
     ON CONFLICT (singleton_id) DO UPDATE
       SET content_release_id = EXCLUDED.content_release_id,
           pinecone_namespace = EXCLUDED.pinecone_namespace,
           activated_by = EXCLUDED.activated_by,
           activated_at = now()`,
    [RELEASE_ID, NAMESPACE]
  );
}

async function seedAndPoisonLegacyDebriefSurface(params: {
  sessionId: string;
  legacyFormTitle: string;
  legacyTopicTitle: string | null;
  tutorPatches: {
    tutorAnnotation: string;
    citations: number[];
    hint: string;
    explanationNote: string;
    highlightedTopicId?: string | null;
  };
}): Promise<void> {
  const rowRes = await dbQuery<{
    public_snapshot_json: string;
    state_json: string;
  }>(
    `SELECT public_snapshot_json, state_json
       FROM surfaces
      WHERE session_id = $1 AND surface_id = $2`,
    [params.sessionId, DEBRIEF_SUMMARY_SURFACE_ID]
  );
  expect(rowRes.rows).toHaveLength(1);

  const state = JSON.parse(rowRes.rows[0].state_json) as Record<string, unknown>;
  const snapshot = JSON.parse(rowRes.rows[0].public_snapshot_json) as {
    createSurface: {
      components: Array<Record<string, unknown>>;
      dataModel: { debriefSummary: Record<string, unknown> };
    };
  };

  // Poison persisted surface to match a pre-#80 Debrief saved with raw titles + Tutor-patched fields
  state.formTitle = params.legacyFormTitle;
  state.topicTitle = params.legacyTopicTitle;
  state.tutorAnnotation = params.tutorPatches.tutorAnnotation;
  state.citations = params.tutorPatches.citations;
  state.hint = params.tutorPatches.hint;
  state.explanationNote = params.tutorPatches.explanationNote;
  if (params.tutorPatches.highlightedTopicId !== undefined) {
    state.highlightedTopicId = params.tutorPatches.highlightedTopicId;
  }

  snapshot.createSurface.components[0].title = params.legacyFormTitle;
  snapshot.createSurface.dataModel.debriefSummary = {
    ...snapshot.createSurface.dataModel.debriefSummary,
    formTitle: params.legacyFormTitle,
    topicTitle: params.legacyTopicTitle,
    tutorAnnotation: params.tutorPatches.tutorAnnotation,
    citations: params.tutorPatches.citations,
    hint: params.tutorPatches.hint,
    explanationNote: params.tutorPatches.explanationNote,
    ...(params.tutorPatches.highlightedTopicId !== undefined
      ? { highlightedTopicId: params.tutorPatches.highlightedTopicId }
      : {}),
  };

  await dbQuery(
    `UPDATE surfaces
        SET title = 'Debrief Summary',
            state_json = $3,
            public_snapshot_json = $4
      WHERE session_id = $1 AND surface_id = $2`,
    [
      params.sessionId,
      DEBRIEF_SUMMARY_SURFACE_ID,
      JSON.stringify(state),
      JSON.stringify(snapshot),
    ]
  );
}

describe('Issue #80 — Legacy pre-#80 Debrief surface title re-projection preserving scores and Tutor patches (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('s80_legacy_debrief');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    process.env.APP_ORIGIN = APP_ORIGIN;

    await runMigrations({ connectionString: db.connectionString });
    await seedLegacyDebriefRelease();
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

  async function submitAttemptWithExactCorrect(
    learnerId: string,
    formId: string,
    correctCount: number
  ): Promise<string> {
    const started = await startAssessmentAttempt({ learnerId, formId });
    expect(started.ok).toBe(true);
    if (!started.ok) throw new Error('start failed');

    const keysRes = await dbQuery<{
      item_position: number;
      correct_option_id: string;
      wrong_option_id: string;
    }>(
      `SELECT ai.item_position,
              ik.correct_option_id,
              (SELECT ao.option_id FROM attempt_options ao
                WHERE ao.attempt_id = ai.attempt_id
                  AND ao.item_position = ai.item_position
                  AND ao.option_id <> ik.correct_option_id
                LIMIT 1) AS wrong_option_id
         FROM attempt_items ai
         JOIN item_keys ik
           ON ik.content_release_id = $2
          AND ik.item_id = ai.item_id
        WHERE ai.attempt_id = $1
        ORDER BY ai.item_position ASC`,
      [started.attemptId, RELEASE_ID]
    );

    for (let i = 0; i < keysRes.rows.length; i += 1) {
      const row = keysRes.rows[i];
      const pick = i < correctCount ? row.correct_option_id : row.wrong_option_id;
      const saved = await saveAttemptResponse({
        learnerId,
        attemptId: started.attemptId,
        itemPosition: Number(row.item_position),
        selectedOptionId: pick,
        flagged: false,
        sequenceRev: 1,
      });
      expect(saved.ok).toBe(true);
    }

    const submitted = await submitAttempt({ learnerId, attemptId: started.attemptId });
    expect(submitted.ok).toBe(true);
    return started.attemptId;
  }

  it('re-projects a pre-#80 single-test Topic Test Debrief surface to the new plain name while preserving exact score and all Tutor-patched allowlisted fields', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: NAMESPACE }));

    const learner = await upsertLearnerByWorkOsUserId('wos_s80_leg_1', 's80-leg1@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });

    // 2 of 3 correct -> 66.67%
    const attemptId = await submitAttemptWithExactCorrect(learner.id, 'tt-1-1-end', 2);

    // Create debrief session, then overwrite its persisted stage_debrief_summary to simulate pre-#80 storage
    const initialRes = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId }),
      })
    );
    expect(initialRes.status).toBe(200);
    const initialBody = (await initialRes.json()) as DebriefSessionApiResponse;

    const tutorPatches = {
      tutorAnnotation: 'Check stop_reason === tool_use before invoking another turn.',
      citations: [1],
      hint: 'Verify loop termination conditions.',
      explanationNote: 'Persisted pre-#80 Tutor note must survive.',
      highlightedTopicId: 'topic-1-1',
    };

    await seedAndPoisonLegacyDebriefSurface({
      sessionId: initialBody.session.id,
      legacyFormTitle: RAW_TITLES.ttSingle,
      legacyTopicTitle: 'Topic 1.1: Agentic Loop Mechanics & Model-Driven Control',
      tutorPatches,
    });

    // Verify both POST /api/debrief (resume) AND GET /api/debrief/[sessionId] (warm load)
    const resumeRes = await debriefPost(
      new Request(`${APP_ORIGIN}/api/debrief`, {
        method: 'POST',
        headers: {
          Cookie: cookieHeader(token),
          Origin: APP_ORIGIN,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ attemptId }),
      })
    );
    expect(resumeRes.status).toBe(200);
    const resumed = (await resumeRes.json()) as DebriefSessionApiResponse;

    const getRes = await debriefSessionGet(
      new Request(`${APP_ORIGIN}/api/debrief/${initialBody.session.id}`, {
        headers: { Cookie: cookieHeader(token) },
      }),
      { params: Promise.resolve({ sessionId: initialBody.session.id }) }
    );
    expect(getRes.status).toBe(200);
    const loaded = (await getRes.json()) as DebriefSessionApiResponse;

    for (const payload of [resumed, loaded]) {
      expect(payload.debriefSummary.formTitle).toBe('Topic test: How agents loop');
      expect(payload.debriefSummary.topicTitle).toBe('How agents loop');
      expect(payload.debriefSummary.overallScore).toMatchObject({
        accuracyPct: 66.67,
        correctCount: 2,
        totalItems: 3,
        missedCount: 1,
      });

      const summarySurface = payload.surfaces.find(
        (s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID
      )!;
      expect(summarySurface).toBeDefined();
      expect(summarySurface.title).toBe('Summary');
      expect(summarySurface.state).toBeDefined();
      const summaryState = summarySurface.state!;
      expect(summaryState.formTitle).toBe('Topic test: How agents loop');
      expect(summaryState.topicTitle).toBe('How agents loop');
      expect(summaryState.overallScore).toMatchObject({
        accuracyPct: 66.67,
        correctCount: 2,
        totalItems: 3,
      });

      // Strictly preserve every Tutor-patched allowlisted field in surface.state
      expect(summaryState.tutorAnnotation).toBe(tutorPatches.tutorAnnotation);
      expect(summaryState.citations).toEqual(tutorPatches.citations);
      expect(summaryState.hint).toBe(tutorPatches.hint);
      expect(summaryState.explanationNote).toBe(tutorPatches.explanationNote);
      expect(summaryState.highlightedTopicId).toBe(tutorPatches.highlightedTopicId);

      // Verify createSurfaceMessage component title AND dataModel slice are tidied + patches preserved
      const cs = (summarySurface.createSurfaceMessage as {
        createSurface: {
          components: Array<Record<string, unknown>>;
          dataModel: { debriefSummary: Record<string, unknown> };
        };
      }).createSurface;
      expect(cs.components[0].title).toBe('Topic test: How agents loop');
      expect(cs.dataModel.debriefSummary.formTitle).toBe('Topic test: How agents loop');
      expect(cs.dataModel.debriefSummary.topicTitle).toBe('How agents loop');
      expect(cs.dataModel.debriefSummary.tutorAnnotation).toBe(tutorPatches.tutorAnnotation);
      expect(cs.dataModel.debriefSummary.citations).toEqual(tutorPatches.citations);
      expect(cs.dataModel.debriefSummary.hint).toBe(tutorPatches.hint);
      expect(cs.dataModel.debriefSummary.explanationNote).toBe(tutorPatches.explanationNote);
      expect(cs.dataModel.debriefSummary.highlightedTopicId).toBe(
        tutorPatches.highlightedTopicId
      );

      // No raw title leak anywhere in serialized response
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain(RAW_TITLES.ttSingle);
      expect(serialized).not.toContain('Agentic Loop Mechanics');
    }

    // Verify direct loadDebriefSessionById (used by tutor-turn-engine) returns already-reprojected
    // surfaces and buildDebriefSessionApiResponse does not redundantly re-reproject them.
    const directLoaded = await loadDebriefSessionById({
      learnerId: learner.id,
      sessionId: initialBody.session.id,
    });
    expect(directLoaded.ok).toBe(true);
    if (!directLoaded.ok) throw new Error('expected ok');
    const directSurface = directLoaded.context.surfaces.find(
      (s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID
    )!;
    expect(directSurface.title).toBe('Summary');
    expect(directSurface.state?.formTitle).toBe('Topic test: How agents loop');
    expect(directSurface.state?.tutorAnnotation).toBe(tutorPatches.tutorAnnotation);

    const apiResponse = buildDebriefSessionApiResponse(directLoaded.context, null);
    const apiSurface = apiResponse.surfaces.find(
      (s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID
    )!;
    expect(apiSurface.state?.formTitle).toBe('Topic test: How agents loop');
    expect(apiSurface.state?.tutorAnnotation).toBe(tutorPatches.tutorAnnotation);

    // Stored DB title in assessment_forms and attempt_outcomes score remain untouched
    const rawForm = await dbQuery<{ title: string }>(
      `SELECT title FROM assessment_forms WHERE content_release_id = $1 AND form_id = 'tt-1-1-end'`,
      [RELEASE_ID]
    );
    expect(rawForm.rows[0].title).toBe(RAW_TITLES.ttSingle);
  });

  it('re-projects pre-#80 two-test Topic Test ("Topic test 1 of 2: ...") and Mock Exam 2 ("Mock exam 2") Debrief surfaces while preserving scores and Tutor annotations', async () => {
    setPineconeAdapter(createInMemoryPineconeAdapter([], { namespace: NAMESPACE }));

    const learner = await upsertLearnerByWorkOsUserId('wos_s80_leg_2', 's80-leg2@example.com');
    const token = mintTestSessionToken({ workosUserId: learner.workosUserId, email: learner.email });

    // 1. Two-test topic: tt-1-2-mid (1/2 = 50%)
    const midAttemptId = await submitAttemptWithExactCorrect(learner.id, 'tt-1-2-mid', 1);
    const midOpen = (await (
      await debriefPost(
        new Request(`${APP_ORIGIN}/api/debrief`, {
          method: 'POST',
          headers: {
            Cookie: cookieHeader(token),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ attemptId: midAttemptId }),
        })
      )
    ).json()) as DebriefSessionApiResponse;

    await seedAndPoisonLegacyDebriefSurface({
      sessionId: midOpen.session.id,
      legacyFormTitle: RAW_TITLES.ttMid,
      legacyTopicTitle: 'Topic 1.2: Multi-Agent Coordination',
      tutorPatches: {
        tutorAnnotation: 'Isolate subagent context explicitly.',
        citations: [],
        hint: 'Pass only scoped summaries.',
        explanationNote: 'Coordinator owns routing.',
        highlightedTopicId: 'topic-1-2',
      },
    });

    const midLoaded = (await (
      await debriefSessionGet(
        new Request(`${APP_ORIGIN}/api/debrief/${midOpen.session.id}`, {
          headers: { Cookie: cookieHeader(token) },
        }),
        { params: Promise.resolve({ sessionId: midOpen.session.id }) }
      )
    ).json()) as DebriefSessionApiResponse;

    const midSurface = midLoaded.surfaces.find((s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID)!;
    const midCs = (midSurface.createSurfaceMessage as {
      createSurface: {
        components: Array<Record<string, unknown>>;
        dataModel: { debriefSummary: Record<string, unknown> };
      };
    }).createSurface;

    expect(midLoaded.debriefSummary.formTitle).toBe('Topic test 1 of 2: Teams of agents');
    expect(midLoaded.debriefSummary.overallScore).toMatchObject({
      accuracyPct: 50,
      correctCount: 1,
      totalItems: 2,
    });
    expect(midSurface.state?.formTitle).toBe('Topic test 1 of 2: Teams of agents');
    expect(midCs.components[0].title).toBe('Topic test 1 of 2: Teams of agents');
    expect(midCs.dataModel.debriefSummary.formTitle).toBe('Topic test 1 of 2: Teams of agents');
    expect(midSurface.state?.tutorAnnotation).toBe('Isolate subagent context explicitly.');
    expect(JSON.stringify(midLoaded)).not.toContain('Mid-Topic');
    expect(JSON.stringify(midLoaded)).not.toContain(RAW_TITLES.ttMid);

    // 2. Mock Exam 2 (1/2 = 50%)
    const mockAttemptId = await submitAttemptWithExactCorrect(learner.id, 'mock-exam-2', 1);
    const mockOpen = (await (
      await debriefPost(
        new Request(`${APP_ORIGIN}/api/debrief`, {
          method: 'POST',
          headers: {
            Cookie: cookieHeader(token),
            Origin: APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ attemptId: mockAttemptId }),
        })
      )
    ).json()) as DebriefSessionApiResponse;

    await seedAndPoisonLegacyDebriefSurface({
      sessionId: mockOpen.session.id,
      legacyFormTitle: RAW_TITLES.mock2,
      legacyTopicTitle: null,
      tutorPatches: {
        tutorAnnotation: 'Triage domain 1 misses first.',
        citations: [],
        hint: 'Focus on Scenario 1.',
        explanationNote: 'Mock note preserved.',
      },
    });

    const mockLoaded = (await (
      await debriefSessionGet(
        new Request(`${APP_ORIGIN}/api/debrief/${mockOpen.session.id}`, {
          headers: { Cookie: cookieHeader(token) },
        }),
        { params: Promise.resolve({ sessionId: mockOpen.session.id }) }
      )
    ).json()) as DebriefSessionApiResponse;

    const mockSurface = mockLoaded.surfaces.find((s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID)!;
    const mockCs = (mockSurface.createSurfaceMessage as {
      createSurface: {
        components: Array<Record<string, unknown>>;
        dataModel: { debriefSummary: Record<string, unknown> };
      };
    }).createSurface;

    expect(mockLoaded.debriefSummary.formTitle).toBe('Mock exam 2');
    expect(mockLoaded.debriefSummary.overallScore).toMatchObject({
      accuracyPct: 50,
      correctCount: 1,
      totalItems: 2,
    });
    expect(mockSurface.state?.formTitle).toBe('Mock exam 2');
    expect(mockCs.components[0].title).toBe('Mock exam 2');
    expect(mockCs.dataModel.debriefSummary.formTitle).toBe('Mock exam 2');
    expect(mockSurface.state?.tutorAnnotation).toBe('Triage domain 1 misses first.');
    expect(JSON.stringify(mockLoaded)).not.toContain('Payments Refactor');
    expect(JSON.stringify(mockLoaded)).not.toContain('Mock Exam 2');
  });
});
