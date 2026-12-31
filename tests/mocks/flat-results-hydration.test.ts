import crypto from 'node:crypto';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/attempts/att_test/results',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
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

import { MockExamResultsView } from '@/components/results/MockExamResultsView';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import { buildTopicTestFixRoundSummaryForAttempt } from '@/lib/assessments/fix-rounds';
import {
  getAttemptResultsForLearner,
  resolveAttemptResultsVisibilityOptions,
} from '@/lib/assessments/grading';
import {
  getAttemptForLearner,
  saveAttemptResponse,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import { selectTopicTestPrimaryStepCta } from '@/lib/assessments/teaching-steps';
import type {
  AttemptResultsDTO,
  MockFixRoundSummaryDTO,
  ResultsItemDTO,
} from '@/lib/assessments/types';
import { getDefaultCcarFContract, getExamContract } from '@/lib/content/exam-contracts';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import { UNAVAILABLE_EXAM_SKILL_LABEL } from '@/lib/course/learner-copy';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import {
  buildMockReadinessGaps,
  getMockExamBriefingForLearner,
  getMockExamsIndexForLearner,
  getMockResultMetadataForAttempt,
} from '@/lib/mocks/service';
import type {
  MockDomainBreakdownRowDTO,
  MockResultMetadataDTO,
  OpenReviewFlagDTO,
} from '@/lib/mocks/types';
import {
  createFixedClock,
  resetAllTestAdapters,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';
import {
  loadReleaseAnswerKeys,
  seedFullMockExamCourseRelease,
  type ItemKeyMeta,
} from './mock-fixture';

const CCAR_RELEASE_ID = 'rel-225b-ccar-f-v1';
const CCAR_NAMESPACE = 'ns-225b-ccar-f-v1';
const DEMO_RELEASE_V1 = 'rel-225b-demo-f-v1';
const DEMO_NAMESPACE_V1 = 'ns-225b-demo-f-v1';
const DEMO_RELEASE_V2 = 'rel-225b-demo-f-v2';
const DEMO_NAMESPACE_V2 = 'ns-225b-demo-f-v2';

// Deliberately non-guide study order on v1: Topic 3 before Topic 1 before Topic 2.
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

// Updated study order on v2: Topic 1 before Topic 2 before Topic 3 (flips 14%-tied Topic 1 vs Topic 3).
const DEMO_V2_STUDY_ORDER = [
  'demof-topic-1',
  'demof-topic-2',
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

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeResultsItem(
  position: number,
  overrides: Partial<ResultsItemDTO> = {}
): ResultsItemDTO {
  return {
    itemPosition: position,
    itemId: `item_${position}`,
    itemRevisionId: `rel:item_${position}:v1`,
    slotId: `slot_${position}`,
    domainId: 'demof-d1',
    topicId: 'demof-topic-1',
    primaryTaskStatementId: 'demof-ts-1',
    primaryTaskStatementTitle:
      'Construct valid Messages API requests with system instructions and content blocks',
    primaryTaskStatementLearnerLabel:
      'Building well-formed requests with system instructions and message blocks',
    selectedOptionId: 'opt_b',
    selectedDisplayLetter: 'B',
    correctOptionId: 'opt_a',
    correctDisplayLetter: 'A',
    isCorrect: false,
    isUnanswered: false,
    flagged: false,
    stemMarkdown: `Question ${position + 1} stem text.`,
    options: [
      {
        displayLetter: 'A',
        optionId: 'opt_a',
        textMarkdown: 'Option A',
        rationale: 'Option A is right.',
        isCorrect: true,
        isSelected: false,
      },
      {
        displayLetter: 'B',
        optionId: 'opt_b',
        textMarkdown: 'Option B',
        rationale: 'Option B is wrong.',
        isCorrect: false,
        isSelected: true,
      },
    ],
    explanationSummary: 'Explanation summary.',
    sourceRefs: [],
    teachingSteps: [],
    ...overrides,
  };
}

function makeDemoFDomainRows(count: 7 | 8): MockDomainBreakdownRowDTO[] {
  const contract = getExamContract('demo-f', '1.0');
  return contract.examDomains.slice(0, count).map((d) => ({
    domainId: d.domainId,
    code: d.code,
    title: d.title,
    plainLine: d.plainLine,
    weightPercent: d.weightPercent,
    correct: 1,
    total: 2,
    accuracyPct: 50,
    belowThreshold: true,
  }));
}

function makeBaseDemoFMockResults(
  overrides: Partial<AttemptResultsDTO> = {}
): AttemptResultsDTO {
  return {
    attemptId: 'att_demof_mock_1',
    learnerId: 'lrn_demof_1',
    formId: 'demof-mock-1',
    formKind: 'mock_exam',
    topicId: null,
    topicTitle: null,
    examId: 'demo-f',
    examShortName: 'Demo – Foundations',
    unscoredQuestions: 10,
    title: 'Mock exam 1',
    pinnedContentReleaseId: DEMO_RELEASE_V1,
    status: 'submitted',
    isPractice: false,
    startedAt: '2026-12-30T10:00:00.000Z',
    submittedAt: '2026-12-30T11:30:00.000Z',
    gradedAt: '2026-12-30T11:30:00.000Z',
    totalItems: 2,
    answeredCount: 2,
    correctCount: 0,
    missedCount: 2,
    unansweredCount: 0,
    flaggedCount: 0,
    accuracyPct: 0,
    elapsedSeconds: 5400,
    defaultFilter: 'missed',
    deterministicCostLabel: 'Instant score',
    returnUrl: '/mocks/demof-mock-1',
    topicUrl: null,
    debriefUrl: '/attempts/att_demof_mock_1/debrief',
    topicBreakdown: [],
    taskStatementBreakdown: [
      {
        taskStatementId: 'demof-ts-1',
        title: 'Capability Mechanism Selection',
        learnerLabel: 'Choose between a built-in tool, your own tool, a skill and a server',
        topicId: 'demof-topic-1',
        domainId: 'demof-d1',
        correct: 0,
        total: 1,
        accuracyPct: 0,
        belowThreshold: true,
      },
      {
        taskStatementId: 'demof-ts-2',
        title: 'Instruction Delimiter Isolation',
        learnerLabel: null,
        topicId: 'demof-topic-2',
        domainId: 'demof-d2',
        correct: 0,
        total: 1,
        accuracyPct: 0,
        belowThreshold: true,
      },
    ],
    masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
    items: [
      makeResultsItem(0, {
        primaryTaskStatementId: 'demof-ts-1',
        primaryTaskStatementTitle: 'Capability Mechanism Selection',
        primaryTaskStatementLearnerLabel:
          'Choose between a built-in tool, your own tool, a skill and a server',
      }),
      makeResultsItem(1, {
        primaryTaskStatementId: 'demof-ts-2',
        primaryTaskStatementTitle: 'Instruction Delimiter Isolation',
        primaryTaskStatementLearnerLabel: null,
      }),
    ],
    ...overrides,
  };
}

function makeBaseDemoFMockMeta(
  overrides: Partial<MockResultMetadataDTO> = {}
): MockResultMetadataDTO {
  return {
    attemptId: 'att_demof_mock_1',
    stableFormId: 'demof-mock-1',
    attemptKind: 'first_attempt',
    isFirstAttempt: true,
    isPractice: false,
    autoSubmittedOnExpiry: false,
    unscoredQuestions: 10,
    domainBreakdown: makeDemoFDomainRows(8),
    scenarioBreakdown: [],
    scenarios: [],
    itemScenarioByPosition: {},
    reviewSuggestionsRaised: [
      {
        taskStatementId: 'demof-ts-1',
        title: 'Capability Mechanism Selection',
        learnerLabel: 'Choose between a built-in tool, your own tool, a skill and a server',
        topicId: 'demof-topic-1',
        topicTitle: 'Demo Topic 1',
        domainId: 'demof-d1',
        correct: 0,
        total: 1,
        accuracyPct: 0,
        action: 'raised',
      },
      {
        taskStatementId: 'demof-ts-2',
        title: 'Instruction Delimiter Isolation',
        learnerLabel: null,
        topicId: 'demof-topic-2',
        topicTitle: 'Demo Topic 2',
        domainId: 'demof-d2',
        correct: 0,
        total: 1,
        accuracyPct: 0,
        action: 'raised',
      },
    ],
    reviewSuggestionsCleared: [],
    recordedAt: '2026-12-30T11:30:00.000Z',
    ...overrides,
  };
}

async function seedDemoFRelease(params: {
  releaseId: string;
  namespace: string;
  studyOrder: readonly string[];
  activate?: boolean;
  liveSinceNow?: boolean;
  omitTopic8Lesson?: boolean;
}): Promise<void> {
  const {
    releaseId,
    namespace,
    studyOrder,
    activate = false,
    liveSinceNow = true,
    omitTopic8Lesson = false,
  } = params;
  const contract = getExamContract('demo-f', '1.0');
  const pool = await getDbPool();

  await pool.query(
    `INSERT INTO content_releases (id, exam_id, manifest_hash, version_label, status, manifest_json, created_by)
     VALUES ($1, 'demo-f', $2, $3, 'published', $4::jsonb, 'test-225b')`,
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
      'Demo Foundations synthetic course for flat results hydration testing.',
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
        ts.learner_label ?? null,
      ]
    );
  }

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

    if (!(omitTopic8Lesson && i === 8)) {
      const blueprint = {
        learner_title: `Demo Lesson ${i}`,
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
    }

    await pool.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, stable_form_id, form_kind, topic_id,
         title, slug, time_limit_seconds, display_order, form_role, description
       )
       VALUES ($1, $2, $2, 'topic_test', $3, $4, $2, NULL, 1, 'end_of_topic', $5)`,
      [releaseId, formId, topicId, `Demo Topic ${i} Test`, `Topic ${i} check.`]
    );

    const slotCount = i === 1 ? 6 : 4;
    for (let s = 0; s < slotCount; s += 1) {
      const slotTs = i === 1 && s >= 4 ? 'demof-ts-2' : tsId;
      const itemId = `demof-item-tt-${i}-${s + 1}`;
      const slotId = `demof-slot-tt-${i}-${s + 1}`;

      // For demof-tt-1:
      // - items 0..1 map to Topic 1 (guide order 1, v1 study rank 2, v2 study rank 2)
      // - items 2..3 map to Topic 3 (guide order 3, v1 study rank 1, v2 study rank 3)
      // - items 4..5 map to Topic 2 (guide order 2, v1 study rank 3, v2 study rank 1)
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
          `Demo topic ${i} question ${s + 1}.`,
          JSON.stringify(teachingSteps),
        ]
      );

      for (let optIdx = 0; optIdx < 4; optIdx += 1) {
        await pool.query(
          `INSERT INTO item_options (
             content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
           )
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            releaseId,
            itemId,
            `${itemId}-opt-${optIdx + 1}`,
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

  // Publish 2 flat Mock Exams (0 scenarios):
  // - demof-mock-1: published description present
  // - demof-mock-2: blank description to verify flat fallback description
  const mockSpecs = [
    {
      formId: 'demof-mock-1',
      title: 'Demo Mock Exam 1',
      displayOrder: 1,
      description: 'Published flat mock exam covering all eight areas.',
    },
    {
      formId: 'demof-mock-2',
      title: 'Demo Mock Exam 2',
      displayOrder: 2,
      description: '   ',
    },
  ];

  for (const spec of mockSpecs) {
    await pool.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, stable_form_id, form_kind, topic_id,
         title, slug, time_limit_seconds, display_order, form_role, description
       )
       VALUES ($1, $2, $2, 'mock_exam', NULL, $3, $2, 7200, $4, 'mock', $5)`,
      [releaseId, spec.formId, spec.title, spec.displayOrder, spec.description]
    );

    let pos = 0;
    for (let d = 1; d <= 8; d += 1) {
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
          `${spec.formId} flat question ${pos}.`,
          JSON.stringify([{ lesson_id: lessonId, beat_id: 'beat_1' }]),
        ]
      );

      for (let optIdx = 0; optIdx < 4; optIdx += 1) {
        await pool.query(
          `INSERT INTO item_options (
             content_release_id, item_id, option_id, text_markdown, distractor_flaw_type, display_order
           )
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            releaseId,
            itemId,
            `${itemId}-opt-${optIdx + 1}`,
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
         VALUES ($1, $2, $3, $4::jsonb, 'Flat mock explanation.', '[]'::jsonb)`,
        [releaseId, itemId, `${itemId}-opt-1`, JSON.stringify(rationales)]
      );
      await pool.query(
        `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
         VALUES ($1, $2, NULL, $3, $4)`,
        [releaseId, spec.formId, itemId, pos]
      );
    }
  }

  if (activate) {
    await pool.query(
      `INSERT INTO active_release (singleton_id, exam_id, content_release_id, pinecone_namespace, live_since, activated_by)
       VALUES (90, 'demo-f', $1, $2, $3, 'test-225b')
       ON CONFLICT (singleton_id) DO UPDATE
         SET content_release_id = EXCLUDED.content_release_id,
             pinecone_namespace = EXCLUDED.pinecone_namespace,
             live_since = EXCLUDED.live_since,
             activated_at = now()`,
      [releaseId, namespace, liveSinceNow ? new Date().toISOString() : null]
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
  chooseCorrect: (itemPosition: number, itemId: string) => boolean | null;
}): Promise<string> {
  const started = await startAssessmentAttempt({
    learnerId: params.learnerId,
    formId: params.formId,
    examContext: {
      examCode: params.examCode,
      releaseId: params.releaseId,
      namespace: params.namespace,
    },
  });
  if (!started.ok) {
    throw new Error(`startAssessmentAttempt failed: ${started.error}`);
  }

  const detail = await getAttemptForLearner(params.learnerId, started.attemptId, {
    examCode: params.examCode,
  });
  if (!detail) {
    throw new Error(`getAttemptForLearner returned null for ${started.attemptId}`);
  }

  for (const item of detail.items) {
    const pick = params.chooseCorrect(item.itemPosition, item.itemId);
    if (pick === null) continue;
    const keyMeta = params.answerKeys.get(item.itemId);
    if (!keyMeta) throw new Error(`Missing answer key for ${item.itemId}`);
    const optionId = pick
      ? keyMeta.correctOptionId
      : item.options.find((o) => o.optionId !== keyMeta.correctOptionId)!.optionId;

    const saved = await saveAttemptResponse({
      learnerId: params.learnerId,
      attemptId: started.attemptId,
      itemPosition: item.itemPosition,
      selectedOptionId: optionId,
      flagged: false,
      sequenceRev: 1,
    });
    if (!saved.ok) {
      throw new Error(`saveAttemptResponse failed: ${saved.error}`);
    }
  }

  const submitted = await submitAttempt({
    learnerId: params.learnerId,
    attemptId: started.attemptId,
  });
  if (!submitted.ok) {
    throw new Error(`submitAttempt failed: ${submitted.error}`);
  }
  return started.attemptId;
}

describe('Issue #225 Part B — MockExamResultsView & TopicTestResultsView exact copy, flat forms & AF parity', () => {
  it('renders flat non-AF MockExamResultsView with exact copy, 8/7 area words, 10-unscored note, paired skill rows, single-label cards, and zero Scenario chrome', () => {
    const results = makeBaseDemoFMockResults();
    const mockMeta = makeBaseDemoFMockMeta({
      // Even if stray itemScenarioByPosition entries exist on a flat form, zero Scenario labels render
      itemScenarioByPosition: { 0: 'stray-sc-1', 1: 'stray-sc-2' },
    });

    const html = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results,
        mockMeta,
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
        hasExistingDebrief: false,
      })
    );
    const text = stripHtml(html);

    // 1. Pass-mark note with 10 unscored questions as one single string
    expect(text).toContain(
      "This is practice, not a prediction. The real exam needs 720 on a scale of 100 to 1,000. Anthropic doesn't say how many right answers that is. Aim for 80% here. In the real exam ten of the 70 don't count. Here all of them do."
    );

    // 2. Dynamic area count word (8 -> eight) + hydrated plain lines (no AF fallback)
    expect(text).toContain('Percent correct across all eight exam areas.');
    expect(text).not.toContain('all five exam areas');
    expect(text).toContain('Sending your first structured requests');
    expect(text).toContain('Running safely in production apps');

    // 3. Raised flags plural heading + paired rows (omitting missing learnerLabel cleanly)
    expect(text).toContain('Added or refreshed (2 exam skills below 80%)');
    expect(text).toContain(
      'Capability Mechanism Selection · Choose between a built-in tool, your own tool, a skill and a server'
    );
    expect(text).toContain('Instruction Delimiter Isolation');
    expect(text).not.toContain('Instruction Delimiter Isolation ·');

    // 4. Collapsible Task Statement breakdown heading + count + paired rows
    expect(text).toContain('Breakdown by exam skill');
    expect(text).toContain('2 skills');
    expect(text).not.toContain('Breakdown by exam objective');

    // 5. Flat form Scenario removal & flat question inspection subline
    expect(html).not.toContain('data-testid="results-scenario-filter"');
    expect(html).not.toContain('All Scenarios');
    expect(text).toContain(
      'Filter by outcome. All option rationales and official documentation links are from your attempt.'
    );
    expect(text).not.toContain('Filter by Scenario and outcome');
    expect(text).not.toContain('stray-sc-1');

    // 6. Question cards show guide skill name ONLY (no raw IDs, no Exam objective)
    expect(text).not.toContain('demof-ts-1');
    expect(text).not.toContain('demof-ts-2');
    expect(text).not.toContain('Exam objective');

    // 7. 7-area exam uses "seven", omits missing plainLine without falling back to AF d1 plain line,
    //    singular raised flag ("1 exam skill below 80%"), singular breakdown ("1 skill"), and unavailable fallback
    const sevenAreaRows = makeDemoFDomainRows(7);
    sevenAreaRows[0] = { ...sevenAreaRows[0], domainId: 'd1', plainLine: undefined };
    const singularResults = makeBaseDemoFMockResults({
      totalItems: 1,
      answeredCount: 1,
      missedCount: 1,
      taskStatementBreakdown: [
        {
          taskStatementId: 'demof-ts-9',
          title: 'demof-ts-9',
          learnerLabel: null,
          topicId: 'demof-topic-1',
          domainId: 'demof-d1',
          correct: 0,
          total: 1,
          accuracyPct: 0,
          belowThreshold: true,
        },
      ],
      items: [
        makeResultsItem(0, {
          primaryTaskStatementId: 'demof-ts-9',
          primaryTaskStatementTitle: 'demof-ts-9',
          primaryTaskStatementLearnerLabel: null,
        }),
      ],
    });
    const singularMeta = makeBaseDemoFMockMeta({
      domainBreakdown: sevenAreaRows,
      reviewSuggestionsRaised: [
        {
          taskStatementId: 'demof-ts-9',
          title: 'demof-ts-9',
          learnerLabel: null,
          topicId: 'demof-topic-1',
          topicTitle: 'Demo Topic 1',
          domainId: 'demof-d1',
          correct: 0,
          total: 1,
          accuracyPct: 0,
          action: 'raised',
        },
      ],
    });
    const singularHtml = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: singularResults,
        mockMeta: singularMeta,
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
        hasExistingDebrief: false,
      })
    );
    const singularText = stripHtml(singularHtml);
    expect(singularText).toContain('Percent correct across all seven exam areas.');
    expect(singularText).not.toContain('How agents work, alone and in teams');
    expect(singularText).toContain('Added or refreshed (1 exam skill below 80%)');
    expect(singularText).toContain('1 skill');
    expect(singularText).toContain(UNAVAILABLE_EXAM_SKILL_LABEL);
    expect(singularText).not.toContain('demof-ts-9');

    // 8. Practice retake note + zero flags raised + Fix Round toggle ("Show all skills")
    const practiceHtml = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results,
        mockMeta: makeBaseDemoFMockMeta({
          attemptKind: 'practice',
          isFirstAttempt: false,
          isPractice: true,
          reviewSuggestionsRaised: [],
          reviewSuggestionsCleared: [],
        }),
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
        hasExistingDebrief: false,
      })
    );
    expect(stripHtml(practiceHtml)).toContain(
      'Practice retakes never add or clear review suggestions. Clear open suggestions by scoring at least 80% on that exam skill in a topic test or a first attempt on another mock exam.'
    );

    const zeroFlagsHtml = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: makeBaseDemoFMockResults({ correctCount: 2, missedCount: 0, accuracyPct: 100 }),
        mockMeta: makeBaseDemoFMockMeta({
          reviewSuggestionsRaised: [],
          reviewSuggestionsCleared: [],
        }),
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
        hasExistingDebrief: false,
      })
    );
    expect(stripHtml(zeroFlagsHtml)).toContain(
      'Every exam skill reached at least 80% — no review suggestions added.'
    );

    const fixRoundSummary: MockFixRoundSummaryDTO = {
      steps: [
        {
          lessonId: 'demof-topic-1-lesson-1',
          beatId: 'beat_1',
          stepTitle: 'Demo 1 Step 1',
          lessonTitle: 'Demo Lesson 1',
          href: '/lessons/demof-topic-1-lesson-1?beat=beat_1',
          missedCount: 2,
          domainWeightPercent: 14,
          curriculumOrder: 101,
          beatIndex: 0,
        },
      ],
      coveredMistakeCount: 2,
      totalMistakeCount: 2,
      round: null,
      suggestedNextAction: {
        kind: 'mock_exam',
        label: 'Open mock exam 2',
        href: '/mocks/demof-mock-2',
      },
    };
    const fixRoundHtml = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results,
        mockMeta,
        fixRoundSummary,
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
        hasExistingDebrief: false,
      })
    );
    expect(stripHtml(fixRoundHtml)).toContain('Show all skills');
    expect(stripHtml(fixRoundHtml)).not.toContain('Show all objectives');

    // 9. Large collapsible list (> 10 items) also uses guide skill names and zero raw IDs
    const largeItems = Array.from({ length: 12 }, (_, idx) =>
      makeResultsItem(idx, {
        primaryTaskStatementId: 'demof-ts-1',
        primaryTaskStatementTitle: 'Capability Mechanism Selection',
      })
    );
    const largeHtml = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: makeBaseDemoFMockResults({
          totalItems: 12,
          answeredCount: 12,
          missedCount: 12,
          items: largeItems,
        }),
        mockMeta,
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
        hasExistingDebrief: false,
      })
    );
    expect(largeHtml).toContain('data-testid="results-item-toggle-0"');
    expect(stripHtml(largeHtml)).toContain('Capability Mechanism Selection');
    expect(stripHtml(largeHtml)).not.toContain('demof-ts-1');
    expect(stripHtml(largeHtml)).not.toContain('Exam objective');
  });

  it('keeps Architect Foundations MockExamResultsView byte-for-byte identical', () => {
    const ccarContract = getDefaultCcarFContract();
    const afResults: AttemptResultsDTO = {
      attemptId: 'att_af_1',
      learnerId: 'lrn_af_1',
      formId: 'mock-exam-1',
      formKind: 'mock_exam',
      topicId: null,
      topicTitle: null,
      examId: 'ccar-f',
      examShortName: 'Architect – Foundations',
      unscoredQuestions: 0,
      title: 'Mock exam 1',
      pinnedContentReleaseId: CCAR_RELEASE_ID,
      status: 'submitted',
      isPractice: false,
      startedAt: '2026-12-30T10:00:00.000Z',
      submittedAt: '2026-12-30T11:30:00.000Z',
      gradedAt: '2026-12-30T11:30:00.000Z',
      totalItems: 1,
      answeredCount: 1,
      correctCount: 0,
      missedCount: 1,
      unansweredCount: 0,
      flaggedCount: 0,
      accuracyPct: 0,
      elapsedSeconds: 5400,
      defaultFilter: 'missed',
      deterministicCostLabel: 'Instant score',
      returnUrl: '/mocks/mock-exam-1',
      topicUrl: null,
      debriefUrl: '/attempts/att_af_1/debrief',
      topicBreakdown: [],
      taskStatementBreakdown: [
        {
          taskStatementId: '1.1',
          title: 'Design and implement agentic loops for autonomous task execution',
          topicId: 'topic-1-1',
          domainId: 'd1',
          correct: 0,
          total: 1,
          accuracyPct: 0,
          belowThreshold: true,
        },
      ],
      masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
      items: [
        makeResultsItem(0, {
          domainId: 'd1',
          topicId: 'topic-1-1',
          primaryTaskStatementId: '1.1',
          primaryTaskStatementTitle:
            'Design and implement agentic loops for autonomous task execution',
        }),
      ],
    };
    const afMeta: MockResultMetadataDTO = {
      attemptId: 'att_af_1',
      stableFormId: 'mock-exam-1',
      attemptKind: 'first_attempt',
      isFirstAttempt: true,
      isPractice: false,
      autoSubmittedOnExpiry: false,
      unscoredQuestions: 0,
      domainBreakdown: ccarContract.examDomains.map((d) => ({
        domainId: d.domainId,
        code: d.code,
        title: d.title,
        plainLine: d.plainLine,
        weightPercent: d.weightPercent,
        correct: 0,
        total: 1,
        accuracyPct: 0,
        belowThreshold: true,
      })),
      scenarioBreakdown: [
        {
          scenarioId: 'sc_1',
          title: 'Scenario 1: Support Desk',
          archetype: 'A1',
          displayOrder: 1,
          correct: 0,
          total: 1,
          accuracyPct: 0,
        },
      ],
      scenarios: [
        {
          scenarioId: 'sc_1',
          archetype: 'A1',
          title: 'Scenario 1: Support Desk',
          bodyMarkdown: 'Body.',
          artifacts: [],
          displayOrder: 1,
        },
      ],
      itemScenarioByPosition: { 0: 'sc_1' },
      reviewSuggestionsRaised: [
        {
          taskStatementId: '1.1',
          title: 'Design and implement agentic loops for autonomous task execution',
          topicId: 'topic-1-1',
          topicTitle: 'How agent loops work',
          domainId: 'd1',
          correct: 0,
          total: 1,
          accuracyPct: 0,
          action: 'raised',
        },
      ],
      reviewSuggestionsCleared: [],
      recordedAt: '2026-12-30T11:30:00.000Z',
    };

    const html = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: afResults,
        mockMeta: afMeta,
        learnerEmail: 'learner@example.com',
        examCode: 'ccar-f',
        hasExistingDebrief: false,
      })
    );
    const text = stripHtml(html);

    expect(text).toContain(
      "This is practice, not a prediction. The real exam needs 720 on a scale of 100 to 1,000. Anthropic doesn't say how many right answers that is. Aim for 80% here."
    );
    expect(text).not.toContain("ten of the 70 don't count");
    expect(text).toContain('Percent correct across all five exam areas.');
    expect(text).toContain('How agents work, alone and in teams');
    expect(text).toContain('Added or refreshed (1 exam objective below 80%)');
    expect(text).toContain(
      'Exam objective 1.1 · Design and implement agentic loops for autonomous task execution'
    );
    expect(text).toContain('Breakdown by exam objective');
    expect(text).toContain('1 objective');
    expect(text).toContain(
      'Filter by Scenario and outcome. All option rationales and official documentation links are from your attempt.'
    );
    expect(html).toContain('data-testid="results-scenario-filter"');
    expect(text).toContain('Question 1 · Customer support · Exam objective 1.1');
  });

  it('renders TopicTestResultsView with exact non-AF exam skill copy while keeping Architect Foundations unchanged', () => {
    const demoTtResults: AttemptResultsDTO = {
      attemptId: 'att_demof_tt_1',
      learnerId: 'lrn_demof_1',
      formId: 'demof-tt-1',
      formKind: 'topic_test',
      topicId: 'demof-topic-1',
      topicTitle: 'Demo Topic 1',
      examId: 'demo-f',
      examShortName: 'Demo – Foundations',
      title: 'Topic test: Demo Topic 1',
      pinnedContentReleaseId: DEMO_RELEASE_V1,
      status: 'submitted',
      isPractice: false,
      startedAt: '2026-12-30T10:00:00.000Z',
      submittedAt: '2026-12-30T10:05:00.000Z',
      gradedAt: '2026-12-30T10:05:00.000Z',
      totalItems: 2,
      answeredCount: 2,
      correctCount: 0,
      missedCount: 2,
      unansweredCount: 0,
      flaggedCount: 0,
      accuracyPct: 0,
      elapsedSeconds: 300,
      defaultFilter: 'missed',
      deterministicCostLabel: 'Instant score',
      returnUrl: '/topics/demof-topic-1/tests/demof-tt-1',
      topicUrl: '/topics/demof-topic-1',
      debriefUrl: '/attempts/att_demof_tt_1/debrief',
      topicBreakdown: [
        {
          topicId: 'demof-topic-1',
          title: 'Demo Topic 1',
          domainId: 'demof-d1',
          correct: 0,
          total: 2,
          accuracyPct: 0,
          belowThreshold: true,
        },
      ],
      taskStatementBreakdown: [
        {
          taskStatementId: 'demof-ts-1',
          title: 'Capability Mechanism Selection',
          learnerLabel: 'Choose between a built-in tool, your own tool, a skill and a server',
          topicId: 'demof-topic-1',
          domainId: 'demof-d1',
          correct: 0,
          total: 1,
          accuracyPct: 0,
          belowThreshold: true,
        },
        {
          taskStatementId: 'demof-ts-2',
          title: 'Instruction Delimiter Isolation',
          learnerLabel: null,
          topicId: 'demof-topic-2',
          domainId: 'demof-d2',
          correct: 0,
          total: 1,
          accuracyPct: 0,
          belowThreshold: true,
        },
      ],
      masteryDelta: { appliesToMastery: true, topic: null, examDomain: null },
      items: [
        makeResultsItem(0, {
          primaryTaskStatementId: 'demof-ts-1',
          primaryTaskStatementTitle: 'Capability Mechanism Selection',
        }),
        makeResultsItem(1, {
          primaryTaskStatementId: 'demof-ts-2',
          primaryTaskStatementTitle: 'Instruction Delimiter Isolation',
        }),
      ],
    };

    const nonAfText = stripHtml(
      renderToStaticMarkup(
        React.createElement(TopicTestResultsView, {
          results: demoTtResults,
          learnerEmail: 'learner@example.com',
          examCode: 'demo-f',
          hasExistingDebrief: false,
        })
      )
    );
    expect(nonAfText).toContain('Topic and exam skill breakdown');
    expect(nonAfText).toContain('Any topic or exam skill below 80% is highlighted for review.');
    expect(nonAfText).toContain('By exam skill');
    expect(nonAfText).toContain(
      'Capability Mechanism Selection Choose between a built-in tool, your own tool, a skill and a server'
    );
    expect(nonAfText).toContain('Question 1 · Capability Mechanism Selection');
    expect(nonAfText).toContain('Question 2 · Instruction Delimiter Isolation');
    expect(nonAfText).not.toContain('Exam objective');
    expect(nonAfText).not.toContain('demof-ts-1');
    expect(nonAfText).not.toContain('demof-ts-2');

    // Architect Foundations keeps legacy copy byte-for-byte
    const afTtResults: AttemptResultsDTO = {
      ...demoTtResults,
      examId: 'ccar-f',
      examShortName: 'Architect – Foundations',
      taskStatementBreakdown: [
        {
          taskStatementId: '1.1',
          title: 'Design and implement agentic loops',
          topicId: 'topic-1-1',
          domainId: 'd1',
          correct: 0,
          total: 1,
          accuracyPct: 0,
          belowThreshold: true,
        },
      ],
      items: [
        makeResultsItem(0, {
          domainId: 'd1',
          topicId: 'topic-1-1',
          primaryTaskStatementId: '1.1',
          primaryTaskStatementTitle: 'Design and implement agentic loops',
        }),
      ],
    };
    const afText = stripHtml(
      renderToStaticMarkup(
        React.createElement(TopicTestResultsView, {
          results: afTtResults,
          learnerEmail: 'learner@example.com',
          examCode: 'ccar-f',
          hasExistingDebrief: false,
        })
      )
    );
    expect(afText).toContain('Topic and exam objective breakdown');
    expect(afText).toContain('Any topic or exam objective below 80% is highlighted for review.');
    expect(afText).toContain('By exam objective');
    expect(afText).toContain('Exam objective 1.1 Design and implement agentic loops');
    expect(afText).toContain('Question 1 · Exam objective 1.1');
  });

  it('formats non-AF open review flag readiness gaps with paired skill names and unavailable fallback while keeping AF unchanged', () => {
    const flags: OpenReviewFlagDTO[] = [
      {
        taskStatementId: 'demof-ts-1',
        taskStatementTitle: 'Capability Mechanism Selection',
        learnerLabel: 'Choose between a built-in tool, your own tool, a skill and a server',
        topicId: 'demof-topic-1',
        topicTitle: 'Demo Topic 1',
        domainId: 'demof-d1',
        domainCode: 'D1',
        domainTitle: 'Area 1',
        lastCorrect: 0,
        lastTotal: 2,
        lastAccuracyPct: 0,
        sourceAttemptId: 'att_1',
        sourceStableFormId: 'demof-mock-1',
        raisedAt: '2026-12-30T10:00:00.000Z',
        topicHref: '/topics/demof-topic-1',
      },
      {
        taskStatementId: 'demof-ts-2',
        taskStatementTitle: 'demof-ts-2',
        learnerLabel: null,
        topicId: 'demof-topic-2',
        topicTitle: 'Demo Topic 2',
        domainId: 'demof-d2',
        domainCode: 'D2',
        domainTitle: 'Area 2',
        lastCorrect: 0,
        lastTotal: 2,
        lastAccuracyPct: 0,
        sourceAttemptId: 'att_1',
        sourceStableFormId: 'demof-mock-1',
        raisedAt: '2026-12-30T10:00:00.000Z',
        topicHref: '/topics/demof-topic-2',
      },
    ];
    const demoGaps = buildMockReadinessGaps({
      outline: null,
      masterySnapshot: null,
      openReviewFlags: flags,
      examCode: 'demo-f',
      contract: getExamContract('demo-f', '1.0'),
    }).readinessGaps.filter((g) => g.kind === 'open_review_flag');

    expect(demoGaps.map((g) => g.label)).toEqual([
      'Capability Mechanism Selection · Choose between a built-in tool, your own tool, a skill and a server',
      UNAVAILABLE_EXAM_SKILL_LABEL,
    ]);

    const afGaps = buildMockReadinessGaps({
      outline: null,
      masterySnapshot: null,
      openReviewFlags: [
        {
          ...flags[0],
          taskStatementId: '1.1',
          taskStatementTitle: 'Design and implement agentic loops',
        },
      ],
      examCode: 'ccar-f',
      contract: getDefaultCcarFContract(),
    }).readinessGaps.filter((g) => g.kind === 'open_review_flag');
    expect(afGaps[0]?.label).toBe('Exam objective 1.1: Design and implement agentic loops');
  });
});

describe('Issue #225 Part B — Read-time hydration, description fallbacks & Topic Test study-order tie-break (real Postgres)', () => {
  let db: IsolatedTestDatabase;
  let ccarKeys: Map<string, ItemKeyMeta>;
  let demoV1Keys: Map<string, ItemKeyMeta>;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('s2_225b_hydr');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;

    await runMigrations({ connectionString: db.connectionString });
    await seedFullMockExamCourseRelease({
      connectionString: db.connectionString,
      releaseId: CCAR_RELEASE_ID,
      namespace: CCAR_NAMESPACE,
      activate: true,
    });
    await seedDemoFRelease({
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      studyOrder: DEMO_V1_STUDY_ORDER,
      activate: true,
      liveSinceNow: true,
    });
    await seedDemoFRelease({
      releaseId: DEMO_RELEASE_V2,
      namespace: DEMO_NAMESPACE_V2,
      studyOrder: DEMO_V2_STUDY_ORDER,
      activate: false,
      omitTopic8Lesson: true,
    });

    ccarKeys = await loadReleaseAnswerKeys(db.connectionString, CCAR_RELEASE_ID);
    demoV1Keys = await loadReleaseAnswerKeys(db.connectionString, DEMO_RELEASE_V1);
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

  it('uses published descriptions and exact flat vs AF MockExamBriefingDTO.description fallbacks', async () => {
    const pool = await getDbPool();
    setServerClock(createFixedClock('2026-12-30T09:00:00.000Z'));
    const learner = await upsertLearnerByWorkOsUserId(
      'wos-225b-desc-learner',
      'desc-225b@example.com'
    );

    // 1. Flat demo-f mock with published description keeps published description
    const flatPublished = await getMockExamBriefingForLearner(
      pool,
      learner.id,
      'demof-mock-1',
      { releaseId: DEMO_RELEASE_V1, examCode: 'demo-f' }
    );
    expect(flatPublished?.scenarioCount).toBe(0);
    expect(flatPublished?.description).toBe(
      'Published flat mock exam covering all eight areas.'
    );

    // 2. Flat demo-f mock with blank description falls back to exact flat string
    const flatFallback = await getMockExamBriefingForLearner(
      pool,
      learner.id,
      'demof-mock-2',
      { releaseId: DEMO_RELEASE_V1, examCode: 'demo-f' }
    );
    expect(flatFallback?.scenarioCount).toBe(0);
    expect(flatFallback?.description).toBe(
      'Full-length timed mock exam without the Tutor.'
    );

    // Also verified on index payload
    const demoIndex = await getMockExamsIndexForLearner(pool, learner.id, {
      releaseId: DEMO_RELEASE_V1,
      examCode: 'demo-f',
    });
    expect(demoIndex.mocks.find((m) => m.formId === 'demof-mock-2')?.description).toBe(
      'Full-length timed mock exam without the Tutor.'
    );

    // 3. Architect Foundations planned mock keeps #213 contract description
    const afPlanned = await getMockExamBriefingForLearner(
      pool,
      learner.id,
      'mock-exam-1',
      { releaseId: CCAR_RELEASE_ID, examCode: 'ccar-f' }
    );
    const ccarContract = getDefaultCcarFContract();
    expect(afPlanned?.description).toBe(ccarContract.plannedMocks[0].description);

    // 4. Architect Foundations non-planned mock with scenarios and blank description keeps exact AF fallback
    await pool.query(
      `INSERT INTO assessment_forms (
         content_release_id, form_id, stable_form_id, form_kind, topic_id,
         title, slug, time_limit_seconds, display_order, form_role, description
       )
       VALUES ($1, 'mock-exam-extra', 'mock-exam-extra', 'mock_exam', NULL,
               'Mock Exam 9', 'mock-exam-extra', 7200, 9, 'mock', '')`,
      [CCAR_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO scenarios (
         content_release_id, form_id, scenario_id, archetype, title, body_markdown, artifacts_json, display_order
       )
       VALUES ($1, 'mock-exam-extra', 'sc-extra-1', 'A1', 'Scenario 1', 'Body.', '[]'::jsonb, 1)`,
      [CCAR_RELEASE_ID]
    );
    const anyCcarItemRes = await pool.query<{ item_id: string }>(
      `SELECT item_id FROM form_items WHERE content_release_id = $1 AND form_id = 'mock-exam-1' LIMIT 1`,
      [CCAR_RELEASE_ID]
    );
    await pool.query(
      `INSERT INTO form_items (content_release_id, form_id, scenario_id, item_id, display_order)
       VALUES ($1, 'mock-exam-extra', 'sc-extra-1', $2, 1)`,
      [CCAR_RELEASE_ID, anyCcarItemRes.rows[0].item_id]
    );
    clearImmutableReleaseCachesForTests(pool);

    const afFallback = await getMockExamBriefingForLearner(
      pool,
      learner.id,
      'mock-exam-extra',
      { releaseId: CCAR_RELEASE_ID, examCode: 'ccar-f' }
    );
    expect(afFallback?.scenarioCount).toBe(1);
    expect(afFallback?.description).toBe(
      'Full-length timed mock exam without the Tutor across 4 enterprise scenarios.'
    );
  });

  it('hydrates all 5 plainLines on read for pre-existing AF mock_results rows omitting plainLine in domain_breakdown_json', async () => {
    const pool = await getDbPool();
    setServerClock(createFixedClock('2026-12-30T10:00:00.000Z'));
    const learner = await upsertLearnerByWorkOsUserId(
      'wos-225b-af-legacy',
      'af-legacy-225b@example.com'
    );

    const attemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'mock-exam-1',
      releaseId: CCAR_RELEASE_ID,
      namespace: CCAR_NAMESPACE,
      examCode: 'ccar-f',
      answerKeys: ccarKeys,
      chooseCorrect: (pos) => pos % 2 === 0,
    });

    // Simulate a pre-existing legacy mock_results row whose domain_breakdown_json omits plainLine
    await pool.query(
      `UPDATE mock_results
          SET domain_breakdown_json = (
            SELECT jsonb_agg(elem - 'plainLine')
              FROM jsonb_array_elements(domain_breakdown_json) AS elem
          )
        WHERE attempt_id = $1`,
      [attemptId]
    );

    const rawAfterStrip = await pool.query<{ domain_breakdown_json: Array<Record<string, unknown>> }>(
      `SELECT domain_breakdown_json FROM mock_results WHERE attempt_id = $1`,
      [attemptId]
    );
    expect(rawAfterStrip.rows[0].domain_breakdown_json).toHaveLength(5);
    expect(
      rawAfterStrip.rows[0].domain_breakdown_json.every((d) => !('plainLine' in d))
    ).toBe(true);

    const resultsOutcome = await getAttemptResultsForLearner(learner.id, attemptId, pool);
    expect(resultsOutcome.ok).toBe(true);
    if (!resultsOutcome.ok) return;

    const mockMeta = await getMockResultMetadataForAttempt(
      pool,
      learner.id,
      attemptId,
      CCAR_RELEASE_ID,
      'mock-exam-1'
    );
    expect(mockMeta).not.toBeNull();
    expect(mockMeta!.unscoredQuestions).toBe(0);
    expect(resultsOutcome.results.unscoredQuestions).toBe(0);

    const expectedPlainLines = [
      'How agents work, alone and in teams',
      'Giving Claude tools it can use without mistakes',
      'Setting up Claude Code for a real project',
      'Asking clearly and getting answers you can use',
      'Keeping long tasks on track',
    ];
    expect(mockMeta!.domainBreakdown.map((d) => d.plainLine)).toEqual(expectedPlainLines);

    const html = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: resultsOutcome.results,
        mockMeta: mockMeta!,
        learnerEmail: 'af-legacy-225b@example.com',
        examCode: 'ccar-f',
        hasExistingDebrief: false,
      })
    );
    const text = stripHtml(html);
    for (const line of expectedPlainLines) {
      expect(text).toContain(line);
    }
    expect(text).toContain('Percent correct across all five exam areas.');
  });

  it('hydrates non-AF Task Statement labels, plainLines, unscoredQuestions, stored/unavailable fallbacks, cross-exam isolation, and hidden/closed-Course attempts without altering frozen scores', async () => {
    const pool = await getDbPool();
    setServerClock(createFixedClock('2026-12-30T11:00:00.000Z'));
    const learner = await upsertLearnerByWorkOsUserId(
      'wos-225b-demof-hydr',
      'demof-hydr-225b@example.com'
    );

    const attemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'demof-mock-1',
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      examCode: 'demo-f',
      answerKeys: demoV1Keys,
      chooseCorrect: (pos) => pos >= 4, // 4 wrong (demof-ts-1..4), 4 right (demof-ts-5..8) -> 50%
    });

    // Mutate frozen JSON rows to simulate sparse/legacy frozen rows containing raw IDs & omitted learnerLabel/plainLine
    await pool.query(
      `UPDATE attempt_outcomes
          SET task_statement_breakdown_json = (
            SELECT jsonb_agg(
              (elem - 'learnerLabel') || jsonb_build_object('title', elem ->> 'taskStatementId')
            )
            FROM jsonb_array_elements(task_statement_breakdown_json) AS elem
          )
        WHERE attempt_id = $1`,
      [attemptId]
    );
    await pool.query(
      `UPDATE mock_results
          SET domain_breakdown_json = (
                SELECT jsonb_agg(elem - 'plainLine')
                  FROM jsonb_array_elements(domain_breakdown_json) AS elem
              ),
              raised_task_statements_json = (
                SELECT jsonb_agg(
                  (elem - 'learnerLabel') || jsonb_build_object('title', elem ->> 'taskStatementId')
                )
                  FROM jsonb_array_elements(raised_task_statements_json) AS elem
              )
        WHERE attempt_id = $1`,
      [attemptId]
    );

    // 1. Read-time hydration recovers all pinned guide skill names, learner_labels, and 8 plainLines
    const demoContract = getExamContract('demo-f', '1.0');
    const hydratedOutcome = await getAttemptResultsForLearner(learner.id, attemptId, pool);
    expect(hydratedOutcome.ok).toBe(true);
    if (!hydratedOutcome.ok) return;

    const hydratedMeta = await getMockResultMetadataForAttempt(
      pool,
      learner.id,
      attemptId,
      DEMO_RELEASE_V1,
      'demof-mock-1'
    );
    expect(hydratedMeta).not.toBeNull();
    expect(hydratedOutcome.results.examId).toBe('demo-f');
    expect(hydratedOutcome.results.unscoredQuestions).toBe(10);
    expect(hydratedMeta!.unscoredQuestions).toBe(10);
    expect(hydratedOutcome.results.correctCount).toBe(4);
    expect(hydratedOutcome.results.accuracyPct).toBe(50);
    expect(hydratedMeta!.scenarios).toEqual([]);
    expect(hydratedMeta!.domainBreakdown.map((d) => d.plainLine)).toEqual(
      demoContract.examDomains.map((d) => d.plainLine)
    );

    const ts1Row = hydratedOutcome.results.taskStatementBreakdown.find(
      (r) => r.taskStatementId === 'demof-ts-1'
    );
    expect(ts1Row?.title).toBe(demoContract.taskStatements[0].title);
    expect(ts1Row?.learnerLabel).toBe(demoContract.taskStatements[0].learner_label);
    expect(hydratedOutcome.results.items[0].primaryTaskStatementTitle).toBe(
      demoContract.taskStatements[0].title
    );
    expect(hydratedOutcome.results.items[0].primaryTaskStatementLearnerLabel).toBe(
      demoContract.taskStatements[0].learner_label
    );

    const raised1 = hydratedMeta!.reviewSuggestionsRaised.find(
      (r) => r.taskStatementId === 'demof-ts-1'
    );
    expect(raised1?.title).toBe(demoContract.taskStatements[0].title);
    expect(raised1?.learnerLabel).toBe(demoContract.taskStatements[0].learner_label);

    // 2. Test sparse/missing pinned task_statements fallbacks + cross-exam isolation on a dedicated release
    const SPARSE_REL = 'rel-225b-demo-f-sparse';
    const SPARSE_NS = 'ns-225b-demo-f-sparse';
    await seedDemoFRelease({
      releaseId: SPARSE_REL,
      namespace: SPARSE_NS,
      studyOrder: DEMO_V1_STUDY_ORDER,
      activate: false,
    });
    const sparseKeys = await loadReleaseAnswerKeys(db.connectionString, SPARSE_REL);
    const sparseAttemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'demof-mock-1',
      releaseId: SPARSE_REL,
      namespace: SPARSE_NS,
      examCode: 'demo-f',
      answerKeys: sparseKeys,
      chooseCorrect: (pos) => pos >= 4,
    });

    // Clear pinned task_statements titles/labels for demof-ts-1..4 on SPARSE_REL
    await pool.query(
      `UPDATE task_statements
          SET title = '',
              learner_label = NULL
        WHERE content_release_id = $1
          AND task_statement_id IN ('demof-ts-1', 'demof-ts-2', 'demof-ts-3', 'demof-ts-4')`,
      [SPARSE_REL]
    );
    // Craft frozen breakdown & raised rows for 4 distinct fallback scenarios:
    // - demof-ts-1: stored historical title + stored historical learnerLabel -> keep both
    // - demof-ts-2: raw slug title + stored historical guide label -> promote stored label, omit description
    // - demof-ts-3: raw legacy placeholder "Exam objective demof-ts-3" & no learnerLabel -> "Exam skill unavailable"
    // - '1.1' (exists ONLY in ccar-f release!): raw ID & no learnerLabel -> MUST NOT read ccar-f mapping -> "Exam skill unavailable"
    const customBreakdown = [
      {
        taskStatementId: 'demof-ts-1',
        title: 'Historical Stored Skill One',
        learnerLabel: 'Historical plain line one',
        topicId: 'demof-topic-1',
        domainId: 'demof-d1',
        correct: 0,
        total: 1,
        accuracyPct: 0,
        belowThreshold: true,
      },
      {
        taskStatementId: 'demof-ts-2',
        title: 'demof-ts-2',
        learnerLabel: 'Historical Guide Label Two',
        topicId: 'demof-topic-2',
        domainId: 'demof-d2',
        correct: 0,
        total: 1,
        accuracyPct: 0,
        belowThreshold: true,
      },
      {
        taskStatementId: 'demof-ts-3',
        title: 'Exam objective demof-ts-3',
        topicId: 'demof-topic-3',
        domainId: 'demof-d3',
        correct: 0,
        total: 1,
        accuracyPct: 0,
        belowThreshold: true,
      },
      {
        taskStatementId: '1.1',
        title: '1.1',
        topicId: 'demof-topic-4',
        domainId: 'demof-d4',
        correct: 0,
        total: 1,
        accuracyPct: 0,
        belowThreshold: true,
      },
    ];
    const customRaised = customBreakdown.map((b) => ({
      taskStatementId: b.taskStatementId,
      title: b.title,
      ...(b.learnerLabel ? { learnerLabel: b.learnerLabel } : {}),
      topicId: b.topicId,
      topicTitle: 'Demo Topic',
      domainId: b.domainId,
      correct: b.correct,
      total: b.total,
      accuracyPct: b.accuracyPct,
      action: 'raised' as const,
    }));
    await pool.query(
      `UPDATE attempt_outcomes
          SET task_statement_breakdown_json = $2::jsonb
        WHERE attempt_id = $1`,
      [sparseAttemptId, JSON.stringify(customBreakdown)]
    );
    await pool.query(
      `UPDATE attempt_outcome_items
          SET primary_task_statement_id = '1.1'
        WHERE attempt_id = $1 AND item_position = 3`,
      [sparseAttemptId]
    );
    await pool.query(
      `UPDATE mock_results
          SET raised_task_statements_json = $2::jsonb,
              domain_breakdown_json = domain_breakdown_json || $3::jsonb
        WHERE attempt_id = $1`,
      [
        sparseAttemptId,
        JSON.stringify(customRaised),
        JSON.stringify([
          {
            domainId: 'd1',
            code: 'DX',
            title: 'Unmatched Unknown Area',
            weightPercent: 0,
            correct: 0,
            total: 1,
            accuracyPct: 0,
            belowThreshold: true,
          },
        ]),
      ]
    );

    // Hide demo-f (closed Course for ordinary learner) to verify closed-Course historical access + hydration!
    await pool.query(`UPDATE active_release SET live_since = NULL WHERE exam_id = 'demo-f'`);
    clearImmutableReleaseCachesForTests(pool);

    const visibility = await resolveAttemptResultsVisibilityOptions(
      pool,
      { learnerId: learner.id, isGuest: false, canOpenHiddenCourses: false },
      sparseAttemptId
    );
    expect(visibility).not.toBeNull();
    expect(visibility!.isCourseOpen).toBe(false);
    expect(visibility!.activeReleaseId).toBe(SPARSE_REL);

    const sparseRes = await getAttemptResultsForLearner(learner.id, sparseAttemptId, pool, {
      activeReleaseId: visibility!.activeReleaseId,
      isCourseOpen: visibility!.isCourseOpen,
      openLessonIds: visibility!.openLessonIds,
    });
    expect(sparseRes.ok).toBe(true);
    if (!sparseRes.ok) return;

    const sparseMeta = await getMockResultMetadataForAttempt(
      pool,
      learner.id,
      sparseAttemptId,
      SPARSE_REL,
      'demof-mock-1'
    );
    expect(sparseMeta).not.toBeNull();

    // Frozen scores preserved intact on closed-Course historical attempt
    expect(sparseRes.results.correctCount).toBe(4);
    expect(sparseRes.results.accuracyPct).toBe(50);

    // Stored historical title + label preserved
    const fb1 = sparseRes.results.taskStatementBreakdown.find(
      (r) => r.taskStatementId === 'demof-ts-1'
    );
    expect(fb1?.title).toBe('Historical Stored Skill One');
    expect(fb1?.learnerLabel).toBe('Historical plain line one');
    expect(sparseRes.results.items[0].primaryTaskStatementTitle).toBe(
      'Historical Stored Skill One'
    );

    // Stored historical guide label promoted when title was raw ID; description omitted (null)
    const fb2 = sparseRes.results.taskStatementBreakdown.find(
      (r) => r.taskStatementId === 'demof-ts-2'
    );
    expect(fb2?.title).toBe('Historical Guide Label Two');
    expect(fb2?.learnerLabel).toBeNull();
    expect(sparseRes.results.items[1].primaryTaskStatementTitle).toBe(
      'Historical Guide Label Two'
    );

    // Missing pinned + raw/legacy stored title -> "Exam skill unavailable" & null learnerLabel
    const fb3 = sparseRes.results.taskStatementBreakdown.find(
      (r) => r.taskStatementId === 'demof-ts-3'
    );
    expect(fb3?.title).toBe(UNAVAILABLE_EXAM_SKILL_LABEL);
    expect(fb3?.learnerLabel).toBeNull();
    expect(sparseRes.results.items[2].primaryTaskStatementTitle).toBe(
      UNAVAILABLE_EXAM_SKILL_LABEL
    );

    // Cross-exam isolation: '1.1' NEVER pulls ccar-f's title, and unmatched 'd1' omits plainLine (never AF plain line!)
    const fbCross = sparseRes.results.taskStatementBreakdown.find(
      (r) => r.taskStatementId === '1.1'
    );
    expect(fbCross?.title).toBe(UNAVAILABLE_EXAM_SKILL_LABEL);
    expect(fbCross?.learnerLabel).toBeNull();
    expect(sparseRes.results.items[3].primaryTaskStatementTitle).toBe(
      UNAVAILABLE_EXAM_SKILL_LABEL
    );
    expect(
      sparseMeta!.reviewSuggestionsRaised.find((r) => r.taskStatementId === '1.1')?.title
    ).toBe(UNAVAILABLE_EXAM_SKILL_LABEL);
    expect(
      sparseMeta!.reviewSuggestionsRaised.find((r) => r.taskStatementId === 'demof-ts-1')?.title
    ).toBe('Historical Stored Skill One');
    expect(
      sparseMeta!.reviewSuggestionsRaised.find((r) => r.taskStatementId === 'demof-ts-2')?.title
    ).toBe('Historical Guide Label Two');
    expect(
      sparseMeta!.reviewSuggestionsRaised.find((r) => r.taskStatementId === 'demof-ts-3')?.title
    ).toBe(UNAVAILABLE_EXAM_SKILL_LABEL);

    const unmatchedDomain = sparseMeta!.domainBreakdown.find((d) => d.domainId === 'd1');
    expect(unmatchedDomain).toBeDefined();
    expect(unmatchedDomain?.plainLine).toBeUndefined();

    // Restore demo-f live_since for subsequent tests
    await pool.query(
      `UPDATE active_release SET live_since = NOW() WHERE exam_id = 'demo-f'`
    );
    clearImmutableReleaseCachesForTests(pool);
  });

  it('preserves Topic Test primary Review this & Fix Round tie-break by live Course study order with pinned fallback both with and without an eligible Fix Round', async () => {
    const pool = await getDbPool();
    setServerClock(createFixedClock('2026-12-30T12:00:00.000Z'));
    const learner = await upsertLearnerByWorkOsUserId(
      'wos-225b-study-order',
      'study-order-225b@example.com'
    );

    // Ensure demo-f live release starts at v1 (study order: Topic 3 -> Topic 1 -> Topic 2)
    await pool.query(
      `UPDATE active_release
          SET content_release_id = $1,
              pinecone_namespace = $2,
              live_since = NOW()
        WHERE exam_id = 'demo-f'`,
      [DEMO_RELEASE_V1, DEMO_NAMESPACE_V1]
    );
    clearImmutableReleaseCachesForTests(pool);

    // Miss all 6 items on demof-tt-1 (2 misses each on Topic 1, Topic 3, Topic 2 -> exact 2-way/3-way tie!)
    const attemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'demof-tt-1',
      releaseId: DEMO_RELEASE_V1,
      namespace: DEMO_NAMESPACE_V1,
      examCode: 'demo-f',
      answerKeys: demoV1Keys,
      chooseCorrect: () => false,
    });

    // 1. Live release = v1: Topic 3 wins BOTH with eligible Fix Round AND without eligible Fix Round
    const resV1 = await getAttemptResultsForLearner(learner.id, attemptId, pool, {
      activeReleaseId: DEMO_RELEASE_V1,
      isCourseOpen: true,
    });
    expect(resV1.ok).toBe(true);
    if (!resV1.ok) return;

    const fixV1 = await buildTopicTestFixRoundSummaryForAttempt(pool, {
      learnerId: learner.id,
      results: resV1.results,
      targetReleaseId: DEMO_RELEASE_V1,
      isCourseOpen: true,
      examId: 'demo-f',
    });
    expect(fixV1.eligible).toBe(true);
    expect(fixV1.steps[0].lessonId).toBe('demof-topic-3-lesson-1');
    expect(selectTopicTestPrimaryStepCta(resV1.results)?.lessonId).toBe(
      'demof-topic-3-lesson-1'
    );

    const htmlV1WithFix = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results: resV1.results,
        fixRoundSummary: fixV1,
        learnerEmail: 'study-order-225b@example.com',
        examCode: 'demo-f',
        hasExistingDebrief: false,
      })
    );
    expect(stripHtml(htmlV1WithFix)).toContain('Review this: Demo 3 Step 1');

    const htmlV1WithoutFix = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results: resV1.results,
        fixRoundSummary: { eligible: false, steps: [], round: null },
        learnerEmail: 'study-order-225b@example.com',
        examCode: 'demo-f',
        hasExistingDebrief: false,
      })
    );
    expect(stripHtml(htmlV1WithoutFix)).toContain('Review this: Demo 3 Step 1');

    // 2. Switch live release to v2 (study order: Topic 1 -> Topic 2 -> Topic 3, and Topic 8 lesson omitted):
    //    Topic 1 (14% weight, rank 101) now beats Topic 3 (14% weight, rank 301) BOTH with eligible Fix Round
    //    AND without eligible Fix Round, while absent Topic 8 lesson order falls back to pinned v1!
    await pool.query(
      `UPDATE active_release
          SET content_release_id = $1,
              pinecone_namespace = $2,
              live_since = NOW()
        WHERE exam_id = 'demo-f'`,
      [DEMO_RELEASE_V2, DEMO_NAMESPACE_V2]
    );
    clearImmutableReleaseCachesForTests(pool);

    const visOpenV2 = await resolveAttemptResultsVisibilityOptions(
      pool,
      { learnerId: learner.id, isGuest: false, canOpenHiddenCourses: false },
      attemptId
    );
    expect(visOpenV2?.isCourseOpen).toBe(true);
    expect(visOpenV2?.activeReleaseId).toBe(DEMO_RELEASE_V2);

    const resV2 = await getAttemptResultsForLearner(learner.id, attemptId, pool, {
      activeReleaseId: visOpenV2!.activeReleaseId,
      isCourseOpen: visOpenV2!.isCourseOpen,
      openLessonIds: visOpenV2!.openLessonIds,
    });
    expect(resV2.ok).toBe(true);
    if (!resV2.ok) return;

    // Live v2 takes precedence over pinned v1; missing lesson demof-topic-8-lesson-1 falls back to pinned v1!
    expect(resV2.results.lessonOrderById?.['demof-topic-1-lesson-1']).toBe(101);
    expect(resV2.results.lessonOrderById?.['demof-topic-2-lesson-1']).toBe(201);
    expect(resV2.results.lessonOrderById?.['demof-topic-3-lesson-1']).toBe(301);
    expect(resV2.results.lessonOrderById?.['demof-topic-8-lesson-1']).toBe(801);

    const fixV2 = await buildTopicTestFixRoundSummaryForAttempt(pool, {
      learnerId: learner.id,
      results: resV2.results,
      targetReleaseId: DEMO_RELEASE_V2,
      isCourseOpen: true,
      examId: 'demo-f',
    });
    expect(fixV2.eligible).toBe(true);
    expect(fixV2.steps[0].lessonId).toBe('demof-topic-1-lesson-1');
    expect(selectTopicTestPrimaryStepCta(resV2.results)?.lessonId).toBe(
      'demof-topic-1-lesson-1'
    );

    const htmlV2WithFix = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results: resV2.results,
        fixRoundSummary: fixV2,
        learnerEmail: 'study-order-225b@example.com',
        examCode: 'demo-f',
        hasExistingDebrief: false,
      })
    );
    expect(stripHtml(htmlV2WithFix)).toContain('Review this: Demo 1 Step 1');

    const htmlV2WithoutFix = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results: resV2.results,
        fixRoundSummary: { eligible: false, steps: [], round: null },
        learnerEmail: 'study-order-225b@example.com',
        examCode: 'demo-f',
        hasExistingDebrief: false,
      })
    );
    expect(stripHtml(htmlV2WithoutFix)).toContain('Review this: Demo 1 Step 1');

    // 3. Closed Course (demo-f hidden via live_since = NULL while v2 is active):
    //    falls back to attempt's pinned v1 study order (Topic 3 = 101 < Topic 1 = 201)!
    await pool.query(`UPDATE active_release SET live_since = NULL WHERE exam_id = 'demo-f'`);
    clearImmutableReleaseCachesForTests(pool);

    const visClosed = await resolveAttemptResultsVisibilityOptions(
      pool,
      { learnerId: learner.id, isGuest: false, canOpenHiddenCourses: false },
      attemptId
    );
    expect(visClosed?.isCourseOpen).toBe(false);
    expect(visClosed?.activeReleaseId).toBe(DEMO_RELEASE_V1);

    const resClosed = await getAttemptResultsForLearner(learner.id, attemptId, pool, {
      activeReleaseId: visClosed!.activeReleaseId,
      isCourseOpen: visClosed!.isCourseOpen,
      openLessonIds: new Set(['demof-topic-3-lesson-1', 'demof-topic-1-lesson-1']),
    });
    expect(resClosed.ok).toBe(true);
    if (!resClosed.ok) return;
    expect(resClosed.results.lessonOrderById?.['demof-topic-3-lesson-1']).toBe(101);
    expect(resClosed.results.lessonOrderById?.['demof-topic-1-lesson-1']).toBe(201);
    expect(selectTopicTestPrimaryStepCta(resClosed.results)?.lessonId).toBe(
      'demof-topic-3-lesson-1'
    );

    // 4. Absent active_release row also falls back cleanly to pinned v1 study order
    await pool.query(`DELETE FROM active_release WHERE exam_id = 'demo-f'`);
    clearImmutableReleaseCachesForTests(pool);

    const resNoActive = await getAttemptResultsForLearner(learner.id, attemptId, pool);
    expect(resNoActive.ok).toBe(true);
    if (!resNoActive.ok) return;
    expect(resNoActive.results.lessonOrderById?.['demof-topic-3-lesson-1']).toBe(101);
    expect(selectTopicTestPrimaryStepCta(resNoActive.results)?.lessonId).toBe(
      'demof-topic-3-lesson-1'
    );
  });
});
