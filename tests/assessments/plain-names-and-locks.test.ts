import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/course',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children?: React.ReactNode;
    [key: string]: unknown;
  }) => React.createElement('a', { href, ...rest }, children),
}));

import NotFound from '@/app/not-found';
import TopicNotFoundPage from '@/app/topics/[topicId]/not-found';
import { TopicTestBriefingView } from '@/components/assessments/TopicTestBriefingView';
import { AssessmentLockBanner } from '@/components/lesson/AssessmentLockBanner';
import { MockExamResultsView } from '@/components/results/MockExamResultsView';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import {
  abandonAttempt,
  getAssessmentBriefing,
  getAttemptForLearner,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import type {
  ActiveAssessmentAttemptSummary,
  AssessmentBriefingDTO,
  AttemptResultsDTO,
} from '@/lib/assessments/types';
import { getCourseHomeForLearner } from '@/lib/course/home-service';
import {
  buildAssessmentLockErrorPayload,
  getActiveAssessmentAttempt,
} from '@/lib/db/learner-lock';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import {
  admitTutorTurn,
  createOrGetPinnedLessonSession,
} from '@/lib/db/tutor-sessions';
import { reserveTutorAttemptBudget } from '@/lib/limits/spend';
import type { MockResultMetadataDTO } from '@/lib/mocks/types';
import { resetAllTestAdapters } from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const RELEASE_ID = 'rel-s80-plain-names-v1';
const NAMESPACE = 'ns-s80-plain-names-v1';

const RAW_TITLES = {
  ttSingle: 'Topic 1.1 Test: Agentic Loop Mechanics & Model-Driven Control',
  ttMid: 'Topic 1.2 Mid-Topic Test: Multi-Agent Coordination & Subagents',
  ttEnd: 'Topic 1.2 End-of-Topic Test: Context Isolation & Handoffs',
  ttNoLearnerTitle: 'Topic 2.1 Test: Tool Interfaces & Schemas',
  mock2:
    'Mock Exam 2: Financial Disputes, Payments Refactor, Legacy Supply Chain & Contract Extraction',
} as const;

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

async function seedRealisticRawRelease(): Promise<void> {
  await dbQuery(
    `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, created_by)
     VALUES ($1, $2, 'v1.2-s80-raw', 'published', '{}'::jsonb, 's80-test')`,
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
     ) VALUES ($1, 'ccar-f-v1.2', 'CCA-F', 'CCA-F', '1.2', 'Course summary.', '[]'::jsonb, $2::jsonb)`,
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
     VALUES
       ($1, 'd1', 'ccar-f-v1.2', 'Agentic Architecture & Orchestration', 27, 1),
       ($1, 'd2', 'ccar-f-v1.2', 'Tool Design & MCP Integration', 18, 2)`,
    [RELEASE_ID]
  );

  await dbQuery(
    `INSERT INTO task_statements (
       content_release_id, task_statement_id, domain_id, title, description,
       exam_guide_version, is_v1_2_addition, display_order
     ) VALUES
       ($1, '1.1', 'd1', 'Design and implement agentic loops', 'Loop mechanics.', '1.2', false, 1),
       ($1, '1.2', 'd1', 'Orchestrate multi-agent systems', 'Multi-agent patterns.', '1.2', false, 2),
       ($1, '2.1', 'd2', 'Design effective tool interfaces', 'Tool clarity.', '1.2', false, 1)`,
    [RELEASE_ID]
  );

  await dbQuery(
    `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
     VALUES
       ($1, 'topic-1-1', 'd1', 'Topic 1.1: Agentic Loop Mechanics & Model-Driven Control', 'Loops.', 1),
       ($1, 'topic-1-2', 'd1', 'Topic 1.2: Multi-Agent Coordination', 'Subagents.', 2),
       ($1, 'topic-2-1', 'd2', 'Topic 2.1: Tool Interfaces & Schemas [Lab]', 'Tools.', 1)`,
    [RELEASE_ID]
  );

  await dbQuery(
    `INSERT INTO topic_task_statements (content_release_id, topic_id, task_statement_id, display_order)
     VALUES
       ($1, 'topic-1-1', '1.1', 1),
       ($1, 'topic-1-2', '1.2', 1),
       ($1, 'topic-2-1', '2.1', 1)`,
    [RELEASE_ID]
  );

  await dbQuery(
    `INSERT INTO lessons (
       content_release_id, lesson_id, topic_id, title, slug, display_order, is_lab, blueprint_json, content_sha256
     ) VALUES (
       $1, 'topic-1-1-lesson-1', 'topic-1-1', 'Topic 1.1 · Lesson 1: Agentic Loops',
       'topic-1-1-lesson-1', 1, false, '{"learner_title":"How an agent knows when to stop"}'::jsonb, $2
     )`,
    [RELEASE_ID, sha256('lesson-1-1')]
  );

  // Notice tt-1-2-mid intentionally has display_order=2 while tt-1-2-end has display_order=1
  // so compareTopicTestsForDisplay (mid_topic before end_of_topic) is strictly exercised!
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
    },
    {
      formId: 'tt-1-2-mid',
      kind: 'topic_test',
      topicId: 'topic-1-2',
      title: RAW_TITLES.ttMid,
      displayOrder: 2,
      role: 'mid_topic',
      timeLimit: null,
      tsId: '1.2',
    },
    {
      formId: 'tt-1-2-end',
      kind: 'topic_test',
      topicId: 'topic-1-2',
      title: RAW_TITLES.ttEnd,
      displayOrder: 1,
      role: 'end_of_topic',
      timeLimit: null,
      tsId: '1.2',
    },
    {
      formId: 'tt-2-1-end',
      kind: 'topic_test',
      topicId: 'topic-2-1',
      title: RAW_TITLES.ttNoLearnerTitle,
      displayOrder: 1,
      role: 'end_of_topic',
      timeLimit: null,
      tsId: '2.1',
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
    },
  ] as const;

  for (const form of forms) {
    await dbQuery(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, form_kind, stable_form_id, topic_id,
         title, slug, time_limit_seconds, display_order, form_role, description
       ) VALUES ($1, $2, $3, $2, $4, $5, $2, $6, $7, $8, $9)`,
      [
        RELEASE_ID,
        form.formId,
        form.kind,
        form.topicId,
        form.title,
        form.timeLimit,
        form.displayOrder,
        form.role,
        `Raw authored description for ${form.title}.`,
      ]
    );

    let scenarioId: string | null = null;
    if (form.kind === 'mock_exam') {
      scenarioId = 'mock2_s1';
      await dbQuery(
        `INSERT INTO scenarios (
           content_release_id, scenario_id, form_id, archetype, title, body_markdown, artifacts_json, display_order
         ) VALUES ($1, $2, $3, 'A1', 'Financial Disputes Platform', 'Scenario body.', '[]'::jsonb, 1)`,
        [RELEASE_ID, scenarioId, form.formId]
      );
    }

    const itemId = `item_${form.formId.replace(/-/g, '_')}_01_v1`;
    const slotId = form.kind === 'topic_test' ? `slot_${form.formId.replace(/-/g, '_')}_01` : null;
    const optA = `opt_${sha256(`${itemId}:a`).slice(0, 8)}`;
    const optB = `opt_${sha256(`${itemId}:b`).slice(0, 8)}`;

    await dbQuery(
      `INSERT INTO items (
         content_release_id, item_id, content_version, content_sha256,
         item_kind, slot_id, primary_task_statement_id, secondary_task_statement_ids,
         difficulty, stem_markdown, source_refs_json, status
       ) VALUES ($1, $2, 1, $3, $4, $5, $6, '{}', 'applied', $7, '[]'::jsonb, 'active')`,
      [RELEASE_ID, itemId, sha256(itemId), form.kind, slotId, form.tsId, `Stem for ${form.formId}`]
    );
    await dbQuery(
      `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
       VALUES ($1, $2, $3, $4, 1)`,
      [RELEASE_ID, form.formId, scenarioId, itemId]
    );
    await dbQuery(
      `INSERT INTO item_options (
         content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
       ) VALUES
         ($1, $2, $3, 'Correct choice.', NULL, 1),
         ($1, $2, $4, 'Distractor choice.', 'probabilistic_vs_deterministic', 2)`,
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
          [optB]: 'Distractor rationale.',
        }),
      ]
    );
  }

  await dbQuery(
    `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, activated_by, activated_at)
     VALUES (1, $1, $2, 's80-test', now())
     ON CONFLICT (singleton_id) DO UPDATE
       SET content_release_id = EXCLUDED.content_release_id,
           pinecone_namespace = EXCLUDED.pinecone_namespace,
           activated_by = EXCLUDED.activated_by,
           activated_at = now()`,
    [RELEASE_ID, NAMESPACE]
  );
}

describe('Issue #80 — Plain assessment names across briefings, locks, runners, results & views (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('s80_plain_names');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;

    await runMigrations({ connectionString: db.connectionString });
    await seedRealisticRawRelease();
  });

  afterEach(() => {
    resetAllTestAdapters();
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  });

  it('returns plain topic-scoped names on getAssessmentBriefing for single-test, two-test, and mock exam forms without leaking raw titles or Mid/End', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_s80_brief', 's80-brief@example.com');

    const single = await getAssessmentBriefing(learner.id, 'tt-1-1-end');
    expect(single?.title).toBe('Topic test');
    expect(single?.topicTitle).toBe('How agents loop');
    expect(single?.title).not.toContain('Agentic Loop Mechanics');
    expect(single?.title).not.toContain('Topic 1.1');

    const mid = await getAssessmentBriefing(learner.id, 'tt-1-2-mid');
    expect(mid?.title).toBe('Topic test 1 of 2');
    expect(mid?.topicTitle).toBe('Teams of agents');
    expect(mid?.title).not.toMatch(/\bMid\b/i);

    const end = await getAssessmentBriefing(learner.id, 'tt-1-2-end');
    expect(end?.title).toBe('Topic test 2 of 2');
    expect(end?.topicTitle).toBe('Teams of agents');
    expect(end?.title).not.toMatch(/\bEnd\b/i);

    const noLearnerTitle = await getAssessmentBriefing(learner.id, 'tt-2-1-end');
    expect(noLearnerTitle?.title).toBe('Topic test');
    expect(noLearnerTitle?.topicTitle).toBe('Tool Interfaces & Schemas');

    const mock2 = await getAssessmentBriefing(learner.id, 'mock-exam-2');
    expect(mock2?.title).toBe('Mock exam 2');
    expect(mock2?.title).not.toContain('Financial Disputes');
    expect(mock2?.title).not.toContain('Mock Exam 2');
  });

  it('returns identical plain global names across BOTH lock query sites (learner-lock.ts & tutor-sessions.ts), spend.ts, startAssessmentAttempt, getAttemptForLearner, and getAttemptResultsForLearner', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_s80_locks', 's80-locks@example.com');
    const { session } = await createOrGetPinnedLessonSession({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      pinnedContentReleaseId: RELEASE_ID,
      pinnedCorpusNamespace: NAMESPACE,
      totalBeats: 1,
    });
    const pool = await getDbPool();

    const cases: Array<{
      formId: string;
      expectedTitle: string;
      forbiddenSubstrings: string[];
    }> = [
      {
        formId: 'tt-1-1-end',
        expectedTitle: 'Topic test: How agents loop',
        forbiddenSubstrings: ['Topic 1.1 Test', 'Agentic Loop Mechanics'],
      },
      {
        formId: 'tt-1-2-mid',
        expectedTitle: 'Topic test 1 of 2: Teams of agents',
        forbiddenSubstrings: ['Mid-Topic', 'Mid', 'Multi-Agent Coordination'],
      },
      {
        formId: 'tt-1-2-end',
        expectedTitle: 'Topic test 2 of 2: Teams of agents',
        forbiddenSubstrings: ['End-of-Topic', 'End', 'Context Isolation'],
      },
      {
        formId: 'tt-2-1-end',
        expectedTitle: 'Topic test: Tool Interfaces & Schemas',
        forbiddenSubstrings: ['Topic 2.1', '[Lab]'],
      },
      {
        formId: 'mock-exam-2',
        expectedTitle: 'Mock exam 2',
        forbiddenSubstrings: ['Financial Disputes', 'Payments Refactor', 'Mock Exam 2'],
      },
    ];

    for (const tc of cases) {
      const started = await startAssessmentAttempt({
        learnerId: learner.id,
        formId: tc.formId,
      });
      expect(started.ok).toBe(true);
      if (!started.ok) throw new Error(`Expected start ok for ${tc.formId}`);
      expect(started.title).toBe(tc.expectedTitle);

      // 1. Active attempt detail (runner)
      const detail = await getAttemptForLearner(learner.id, started.attemptId);
      expect(detail?.title).toBe(tc.expectedTitle);

      // 2. Lock query site #1: learner-lock.ts (getActiveAssessmentAttempt + buildAssessmentLockErrorPayload)
      const lockFromLearnerLock = await getActiveAssessmentAttempt(learner.id, pool);
      expect(lockFromLearnerLock).not.toBeNull();
      expect(lockFromLearnerLock!.title).toBe(tc.expectedTitle);

      const lockPayload = buildAssessmentLockErrorPayload(lockFromLearnerLock!);
      expect(lockPayload.error).toBe('assessment_lock_active');
      expect(lockPayload.title).toBe(tc.expectedTitle);
      expect(lockPayload.message).toContain(`${tc.expectedTitle} is currently in progress.`);
      expect(lockPayload.message).not.toMatch(/Topic Test|Mock Exam/);
      expect(lockPayload.message).not.toMatch(/\bunassisted\b|\bwidget\b/i);

      // 3. Lock query site #2: tutor-sessions.ts (admitTutorTurn inline active_attempt CTE)
      const admitted = await admitTutorTurn({
        sessionId: session.id,
        learnerId: learner.id,
        logicalTurnId: `lt_s80_lock_${tc.formId}`,
        resolvedNamespace: NAMESPACE,
      });
      expect(admitted.admitted).toBe(false);
      if (admitted.admitted || admitted.reason !== 'ASSESSMENT_LOCK_ACTIVE') {
        throw new Error(`Expected ASSESSMENT_LOCK_ACTIVE for ${tc.formId}`);
      }
      expect(admitted.activeAttempt.title).toBe(tc.expectedTitle);

      // 4. Spend reservation lock guard (src/lib/limits/spend.ts)
      const spendCheck = await reserveTutorAttemptBudget({
        learnerId: learner.id,
        mode: 'lesson',
        sessionId: session.id,
        logicalTurnId: `lt_s80_spend_${tc.formId}`,
        pool,
      });
      expect(spendCheck.allowed).toBe(false);
      if (!spendCheck.allowed) {
        expect(spendCheck.reason).toBe('ASSESSMENT_LOCK_ACTIVE');
        expect(spendCheck.activeAttempt?.title).toBe(tc.expectedTitle);
        expect(spendCheck.message).toBe(`${tc.expectedTitle} is currently in progress.`);
        expect(spendCheck.message).not.toMatch(/Topic Test|Mock Exam/);
        expect(spendCheck.message).not.toMatch(/\bunassisted\b/i);
      }

      for (const forbidden of tc.forbiddenSubstrings) {
        expect(started.title).not.toContain(forbidden);
        expect(lockFromLearnerLock!.title).not.toContain(forbidden);
        expect(admitted.activeAttempt.title).not.toContain(forbidden);
      }

      // Submit & verify Results title matches exact plain name too
      const submitted = await submitAttempt({
        learnerId: learner.id,
        attemptId: started.attemptId,
      });
      expect(submitted.ok).toBe(true);

      const results = await getAttemptResultsForLearner(learner.id, started.attemptId, pool);
      expect(results.ok).toBe(true);
      if (results.ok) {
        expect(results.results.title).toBe(tc.expectedTitle);
        for (const forbidden of tc.forbiddenSubstrings) {
          expect(results.results.title).not.toContain(forbidden);
        }
      }
    }

    // Verify abandoned attempt detail also returns the plain name
    const startedToAbandon = await startAssessmentAttempt({
      learnerId: learner.id,
      formId: 'tt-1-2-mid',
    });
    expect(startedToAbandon.ok).toBe(true);
    if (!startedToAbandon.ok) throw new Error('expected ok');
    const abandoned = await abandonAttempt({
      learnerId: learner.id,
      attemptId: startedToAbandon.attemptId,
      confirmed: true,
    });
    expect(abandoned.ok).toBe(true);
    const abandonedDetail = await getAttemptForLearner(learner.id, startedToAbandon.attemptId);
    expect(abandonedDetail?.status).toBe('abandoned');
    expect(abandonedDetail?.title).toBe('Topic test 1 of 2: Teams of agents');

    // Stored DB titles MUST remain untouched
    const rawDbTitles = await dbQuery<{ form_id: string; title: string }>(
      `SELECT form_id, title FROM assessment_forms WHERE content_release_id = $1 ORDER BY form_id`,
      [RELEASE_ID]
    );
    const byId = new Map(rawDbTitles.rows.map((r) => [r.form_id, r.title]));
    expect(byId.get('tt-1-1-end')).toBe(RAW_TITLES.ttSingle);
    expect(byId.get('tt-1-2-mid')).toBe(RAW_TITLES.ttMid);
    expect(byId.get('mock-exam-2')).toBe(RAW_TITLES.mock2);
  });

  it('renders plain names and zero "Course Home" across AssessmentLockBanner, briefing, results, 404s, and Debrief/attempt sources', async () => {
    const lockTopic: ActiveAssessmentAttemptSummary = {
      attemptId: 'att_lock_topic',
      formId: 'tt-1-1-end',
      formKind: 'topic_test',
      topicId: 'topic-1-1',
      title: 'Topic test: How agents loop',
      resumeUrl: '/attempts/att_lock_topic',
      startedAt: '2026-12-25T10:00:00.000Z',
      expiresAt: null,
      remainingSeconds: null,
    };
    const bannerTopicText = stripHtml(
      renderToStaticMarkup(
        React.createElement(AssessmentLockBanner, {
          lock: lockTopic,
          checking: false,
          onCheckAgain: () => {},
        })
      )
    );
    expect(bannerTopicText).toContain('In progress: Topic test: How agents loop');
    expect(bannerTopicText).not.toContain('Active topic test in progress');

    const bannerMockText = stripHtml(
      renderToStaticMarkup(
        React.createElement(AssessmentLockBanner, {
          lock: {
            ...lockTopic,
            formId: 'mock-exam-2',
            formKind: 'mock_exam',
            topicId: null,
            title: 'Mock exam 2',
          },
          checking: false,
          onCheckAgain: () => {},
        })
      )
    );
    expect(bannerMockText).toContain('In progress: Mock exam 2');
    expect(bannerMockText).not.toContain('Active mock exam in progress');

    const briefingMulti: AssessmentBriefingDTO = {
      formId: 'tt-1-2-mid',
      stableFormId: 'tt-1-2-mid',
      formKind: 'topic_test',
      formRole: 'mid_topic',
      topicId: 'topic-1-2',
      topicTitle: 'Teams of agents',
      title: 'Topic test 1 of 2',
      description: 'Raw authored description.',
      questionCount: 6,
      timeLimitMinutes: null,
      timingPolicy: 'untimed',
      unassistedPolicySummary:
        'This topic test has 6 multiple-choice questions with no time limit. The Tutor is off until you finish.',
      pastAttempts: [],
      activeAttempt: null,
      activeTutorTurn: null,
    };
    const briefingText = stripHtml(
      renderToStaticMarkup(
        React.createElement(TopicTestBriefingView, {
          initialBriefing: briefingMulti,
          topicId: 'topic-1-2',
        })
      )
    );
    expect(briefingText).toContain('Course / Teams of agents / Topic test 1 of 2');
    expect(briefingText).not.toContain('Course Home');
    expect(briefingText).not.toMatch(/\bMid\b|\bEnd\b/);

    // Null, empty, or raw-slug topicTitle must NEVER fall back to raw topicId in breadcrumb or eyebrow
    for (const badTopicTitle of [null, '', '   ', 'topic-1-2']) {
      const fallbackBriefingText = stripHtml(
        renderToStaticMarkup(
          React.createElement(TopicTestBriefingView, {
            initialBriefing: {
              ...briefingMulti,
              topicTitle: badTopicTitle,
            },
            topicId: 'topic-1-2',
          })
        )
      );
      expect(fallbackBriefingText).toContain('Course / Topic / Topic test 1 of 2');
      expect(fallbackBriefingText).not.toContain('topic-1-2');
    }

    const sampleResults: AttemptResultsDTO = {
      attemptId: 'att_res_1',
      learnerId: 'lrn_1',
      formId: 'tt-1-1-end',
      formKind: 'topic_test',
      topicId: 'topic-1-1',
      topicTitle: 'How agents loop',
      title: 'Topic test: How agents loop',
      pinnedContentReleaseId: RELEASE_ID,
      status: 'submitted',
      startedAt: '2026-12-25T10:00:00.000Z',
      submittedAt: '2026-12-25T10:05:00.000Z',
      gradedAt: '2026-12-25T10:05:01.000Z',
      totalItems: 1,
      answeredCount: 1,
      correctCount: 1,
      missedCount: 0,
      unansweredCount: 0,
      flaggedCount: 0,
      accuracyPct: 100,
      elapsedSeconds: 300,
      defaultFilter: 'all',
      deterministicCostLabel: 'Instant score',
      returnUrl: '/topics/topic-1-1/tests/tt-1-1-end',
      topicUrl: '/topics/topic-1-1',
      debriefUrl: '/attempts/att_res_1/debrief',
      topicBreakdown: [],
      taskStatementBreakdown: [],
      masteryDelta: { appliesToMastery: true, topic: null, examDomain: null },
      items: [],
    };

    const topicResultsText = stripHtml(
      renderToStaticMarkup(
        React.createElement(TopicTestResultsView, {
          results: sampleResults,
          learnerEmail: 'learner@example.com',
          hasExistingDebrief: false,
        })
      )
    );
    expect(topicResultsText).toContain('Topic test: How agents loop');
    expect(topicResultsText).not.toContain('Course Home');

    const mockMeta: MockResultMetadataDTO = {
      attemptId: 'att_mock_2',
      stableFormId: 'mock-exam-2',
      attemptKind: 'first_attempt',
      isFirstAttempt: true,
      isPractice: false,
      autoSubmittedOnExpiry: false,
      domainBreakdown: [],
      scenarioBreakdown: [],
      scenarios: [],
      itemScenarioByPosition: {},
      reviewSuggestionsRaised: [],
      reviewSuggestionsCleared: [],
      recordedAt: '2026-12-25T10:05:00.000Z',
    };
    const mockResultsText = stripHtml(
      renderToStaticMarkup(
        React.createElement(MockExamResultsView, {
          results: {
            ...sampleResults,
            attemptId: 'att_mock_2',
            formId: 'mock-exam-2',
            formKind: 'mock_exam',
            topicId: null,
            topicTitle: null,
            title: 'Mock exam 2',
            returnUrl: '/mocks/mock-exam-2',
            topicUrl: null,
          },
          mockMeta,
          learnerEmail: 'learner@example.com',
          hasExistingDebrief: false,
        })
      )
    );
    expect(mockResultsText).toContain('Mock exam 2');
    expect(mockResultsText).toContain('Back to course');
    expect(mockResultsText).not.toContain('Course Home');
    expect(mockResultsText).not.toContain('Mock Exam 2');

    const rootNotFoundText = stripHtml(renderToStaticMarkup(React.createElement(NotFound)));
    expect(rootNotFoundText).toContain('Course');
    expect(rootNotFoundText).not.toContain('Course Home');

    const topicNotFoundText = stripHtml(
      renderToStaticMarkup(React.createElement(TopicNotFoundPage))
    );
    expect(topicNotFoundText).toContain('Back to course');
    expect(topicNotFoundText).not.toContain('Course Home');

    // Audit every owned attempt / debrief / results / briefing / not-found UI file for zero "Course Home"
    const auditedFiles = [
      'src/app/not-found.tsx',
      'src/app/topics/[topicId]/not-found.tsx',
      'src/app/attempts/[attemptId]/page.tsx',
      'src/app/attempts/[attemptId]/results/page.tsx',
      'src/app/attempts/[attemptId]/debrief/page.tsx',
      'src/components/assessments/TopicTestBriefingView.tsx',
      'src/components/results/TopicTestResultsView.tsx',
      'src/components/results/MockExamResultsView.tsx',
      'src/components/debrief/DebriefWorkspace.tsx',
      'src/components/lesson/AssessmentLockBanner.tsx',
    ];
    for (const rel of auditedFiles) {
      const src = await fs.readFile(path.resolve(process.cwd(), rel), 'utf8');
      expect(src, `${rel} must not contain "Course Home"`).not.toContain('Course Home');
    }
  });

  it('ADR-0005: startAssessmentAttempt runs read-only topic metadata & sibling queries AFTER releasing the learner lock', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_s80_lock_dur', 's80-lockdur@example.com');
    const pool = await getDbPool();

    const lockedTxQueries: string[] = [];
    const postLockQueries: string[] = [];
    const origConnect = pool.connect.bind(pool);
    const origPoolQuery = pool.query.bind(pool);
    const querySpy = vi.spyOn(pool, 'query').mockImplementation(((...args: unknown[]) => {
      const sql =
        typeof args[0] === 'string'
          ? args[0]
          : typeof (args[0] as { text?: unknown } | null)?.text === 'string'
            ? String((args[0] as { text: string }).text)
            : '';
      if (sql) postLockQueries.push(sql);
      return (origPoolQuery as (...a: unknown[]) => unknown)(...args);
    }) as typeof pool.query);
    const connectSpy = vi.spyOn(pool, 'connect').mockImplementation(((cb?: unknown) => {
      if (typeof cb === 'function') {
        return (origConnect as (c: unknown) => unknown)(cb);
      }
      return origConnect().then((client) => {
        const origClientQuery = client.query.bind(client);
        const origRelease = client.release.bind(client);
        let insideLearnerLock = false;
        (client as unknown as { query: typeof client.query }).query = ((...args: unknown[]) => {
          const sql =
            typeof args[0] === 'string'
              ? args[0]
              : typeof (args[0] as { text?: unknown } | null)?.text === 'string'
                ? String((args[0] as { text: string }).text)
                : '';
          if (/FOR NO KEY UPDATE/i.test(sql)) {
            insideLearnerLock = true;
          } else if (/^\s*(?:COMMIT|ROLLBACK)\b/i.test(sql)) {
            insideLearnerLock = false;
          } else if (insideLearnerLock && sql) {
            lockedTxQueries.push(sql);
          }
          return (origClientQuery as (...a: unknown[]) => unknown)(...args);
        }) as typeof client.query;
        (client as unknown as { release: typeof client.release }).release = ((
          err?: Error | boolean
        ) => {
          (client as unknown as { query: typeof client.query }).query = origClientQuery;
          (client as unknown as { release: typeof client.release }).release = origRelease;
          return origRelease(err);
        }) as typeof client.release;
        return client;
      });
    }) as typeof pool.connect);

    try {
      const started = await startAssessmentAttempt({
        learnerId: learner.id,
        formId: 'tt-1-2-mid',
      });
      expect(started.ok).toBe(true);
      if (!started.ok) throw new Error('expected ok');
      expect(started.title).toBe('Topic test 1 of 2: Teams of agents');

      // Final query before COMMIT inside the learner lock must be INSERT INTO attempt_options —
      // zero post-write read-only topic/sibling title queries may hold the learner lock!
      expect(lockedTxQueries.length).toBeGreaterThan(0);
      expect(lockedTxQueries[lockedTxQueries.length - 1]).toMatch(/INSERT INTO attempt_options/i);
      const afterInsertIdx = lockedTxQueries.findIndex((q) => /INSERT INTO attempts\b/i.test(q));
      expect(afterInsertIdx).toBeGreaterThanOrEqual(0);
      const postAttemptInsertTxQueries = lockedTxQueries.slice(afterInsertIdx + 1);
      expect(
        postAttemptInsertTxQueries.every((q) => /INSERT INTO attempt_(?:items|options)\b/i.test(q))
      ).toBe(true);

      // The single combined read-only metadata query runs on the pool AFTER lock release
      expect(
        postLockQueries.filter(
          (q) => /topic_learner_titles/i.test(q) && /ROW_NUMBER\(\)/i.test(q)
        )
      ).toHaveLength(1);

      await abandonAttempt({
        learnerId: learner.id,
        attemptId: started.attemptId,
        confirmed: true,
      });
    } finally {
      connectSpy.mockRestore();
      querySpy.mockRestore();
    }
  });

  it('getCourseHomeForLearner reads submitted Topic Test accuracy AFTER mastery backfills legacy pre-0007 attempt_outcomes', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_s80_backfill', 's80-backfill@example.com');
    const pool = await getDbPool();

    const started = await startAssessmentAttempt({
      learnerId: learner.id,
      formId: 'tt-1-1-end',
    });
    expect(started.ok).toBe(true);
    if (!started.ok) throw new Error('expected ok');

    const submitted = await submitAttempt({
      learnerId: learner.id,
      attemptId: started.attemptId,
    });
    expect(submitted.ok).toBe(true);

    // Simulate legacy pre-0007 submitted attempt with missing attempt_outcomes rows
    await dbQuery(`DELETE FROM attempt_outcome_items WHERE attempt_id = $1`, [started.attemptId]);
    await dbQuery(`DELETE FROM attempt_outcomes WHERE attempt_id = $1`, [started.attemptId]);

    // First read must immediately observe the backfilled accuracy_pct (no snapshot race!)
    const home = await getCourseHomeForLearner(pool, learner.id);
    const topic11 = home.examDomains
      .flatMap((d) => d.topics)
      .find((t) => t.topicId === 'topic-1-1');
    const tt11 = topic11?.topicTests.find((tt) => tt.formId === 'tt-1-1-end');
    expect(tt11?.completed).toBe(true);
    expect(tt11?.latestAccuracyPct).toBe(0);
  });
});
