import fs from 'node:fs';
import path from 'node:path';
import { Pool, type QueryResult, type QueryResultRow } from 'pg';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AttemptResultsDTO,
  FixRoundCandidateStepDTO,
  MockFixRoundSummaryDTO,
  ResultsItemDTO,
  ResultsTeachingStepDTO,
  TopicTestFixRoundSummaryDTO,
} from '@/lib/assessments/types';
import type { AuthenticatedLearner } from '@/lib/auth/session';
import type {
  DebriefMockSummaryDTO,
  DebriefSummaryItemChipDTO,
} from '@/lib/debrief/types';
import type { MockResultMetadataDTO } from '@/lib/mocks/types';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools } from '@/lib/db/pool';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

class RedirectSignal extends Error {
  readonly url: string;
  constructor(url: string) {
    super(`NEXT_REDIRECT:${url}`);
    this.name = 'RedirectSignal';
    this.url = url;
  }
}

class NotFoundSignal extends Error {
  constructor() {
    super('NEXT_NOT_FOUND');
    this.name = 'NotFoundSignal';
  }
}

const hoisted = vi.hoisted(() => ({
  headers: new Headers({ host: 'introclaude.online' }),
  cookiesMap: new Map<string, string>(),
  currentLearner: null as AuthenticatedLearner | null,
  dbPool: null as Pool | null,
  activeReleaseQueries: 0,
  redirect: vi.fn((url: string) => {
    throw new RedirectSignal(url);
  }),
  notFound: vi.fn(() => {
    throw new NotFoundSignal();
  }),
  getCourseHomeForLearner: vi.fn(),
  getTopicDetailForLearner: vi.fn(),
  getMockExamsIndexForLearner: vi.fn(),
  getMockExamBriefingForLearner: vi.fn(),
  getMockResultMetadataForAttempt: vi.fn(),
  getAssessmentBriefing: vi.fn(),
  getAttemptForLearner: vi.fn(),
  resolveAttemptResultsVisibilityOptions: vi.fn(),
  getAttemptResultsForLearner: vi.fn(),
  buildMockFixRoundSummaryForAttempt: vi.fn(),
  buildTopicTestFixRoundSummaryForAttempt: vi.fn(),
  getOrCreateDailyRecallSession: vi.fn(),
  getCourseOutline: vi.fn(),
  getExamWords: vi.fn(),
  getGuideDifferences: vi.fn(),
  getPublicLesson: vi.fn(),
  getActiveReleasePair: vi.fn(),
  assertNoActiveAssessmentLock: vi.fn(),
  ensureOverdueAttemptsFinalized: vi.fn(),
  findDebriefSessionForLearnerAndAttempt: vi.fn(),
  listTutorSessionMessages: vi.fn(),
  listTutorSessionCitations: vi.fn(),
}));

vi.mock('next/headers', () => ({
  headers: async () => hoisted.headers,
  cookies: async () => ({
    get: (name: string) => {
      const val = hoisted.cookiesMap.get(name);
      return val === undefined ? undefined : { name, value: val };
    },
    getAll: () => Array.from(hoisted.cookiesMap.entries(), ([name, value]) => ({ name, value })),
  }),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/course',
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  redirect: hoisted.redirect,
  notFound: hoisted.notFound,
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

vi.mock('@/lib/auth/session', () => ({
  getCurrentLearner: vi.fn(async () => hoisted.currentLearner),
}));

vi.mock('@/lib/db/pool', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db/pool')>();
  return {
    ...actual,
    getDbPool: vi.fn(async () => {
      if (!hoisted.dbPool) {
        throw new Error('Test DB pool not initialized');
      }
      return hoisted.dbPool;
    }),
  };
});

vi.mock('@/lib/course/home-service', () => ({
  getCourseHomeForLearner: hoisted.getCourseHomeForLearner,
  getTopicDetailForLearner: hoisted.getTopicDetailForLearner,
}));

vi.mock('@/lib/mocks/service', () => ({
  getMockExamsIndexForLearner: hoisted.getMockExamsIndexForLearner,
  getMockExamBriefingForLearner: hoisted.getMockExamBriefingForLearner,
  getMockResultMetadataForAttempt: hoisted.getMockResultMetadataForAttempt,
}));

vi.mock('@/lib/assessments/service', () => ({
  getAssessmentBriefing: hoisted.getAssessmentBriefing,
  getAttemptForLearner: hoisted.getAttemptForLearner,
}));

vi.mock('@/lib/assessments/grading', () => ({
  resolveAttemptResultsVisibilityOptions: hoisted.resolveAttemptResultsVisibilityOptions,
  getAttemptResultsForLearner: hoisted.getAttemptResultsForLearner,
}));

vi.mock('@/lib/assessments/fix-rounds', () => ({
  buildMockFixRoundSummaryForAttempt: hoisted.buildMockFixRoundSummaryForAttempt,
  buildTopicTestFixRoundSummaryForAttempt: hoisted.buildTopicTestFixRoundSummaryForAttempt,
}));

vi.mock('@/lib/recall/service', () => ({
  getOrCreateDailyRecallSession: hoisted.getOrCreateDailyRecallSession,
}));

vi.mock('@/lib/content/projections', () => ({
  getCourseOutline: hoisted.getCourseOutline,
  getExamWords: hoisted.getExamWords,
  getGuideDifferences: hoisted.getGuideDifferences,
  getPublicLesson: hoisted.getPublicLesson,
  getActiveReleasePair: hoisted.getActiveReleasePair,
}));

vi.mock('@/lib/db/learner-lock', () => ({
  assertNoActiveAssessmentLock: hoisted.assertNoActiveAssessmentLock,
  ensureOverdueAttemptsFinalized: hoisted.ensureOverdueAttemptsFinalized,
}));

vi.mock('@/lib/debrief', () => ({
  findDebriefSessionForLearnerAndAttempt: hoisted.findDebriefSessionForLearnerAndAttempt,
}));

vi.mock('@/lib/db/tutor-sessions', () => ({
  listTutorSessionMessages: hoisted.listTutorSessionMessages,
  listTutorSessionCitations: hoisted.listTutorSessionCitations,
}));

// Lightweight view stubs for pages whose view components require complex client/DOM context;
// Results views and MockTriagePanel are tested directly in full below.
vi.mock('@/components/chrome/RefreshOnBackNavigation', () => ({
  RefreshOnBackNavigation: ({ renderId }: { renderId: string }) =>
    React.createElement('div', { 'data-testid': 'refresh-on-back', 'data-render-id': renderId }),
}));

vi.mock('@/components/course/CourseHomeView', () => ({
  CourseHomeView: ({ data }: { data: { releaseId?: string } }) =>
    React.createElement('div', { 'data-testid': 'course-home-view' }, data?.releaseId ?? 'home'),
}));

vi.mock('@/components/course/TopicDetailView', () => ({
  TopicDetailView: ({ detail }: { detail: { topicId?: string; releaseId?: string } }) =>
    React.createElement(
      'div',
      { 'data-testid': 'topic-detail-view' },
      `${detail?.topicId ?? ''}:${detail?.releaseId ?? ''}`
    ),
}));

vi.mock('@/components/mocks/MockExamsIndexView', () => ({
  MockExamsIndexView: ({ data }: { data: { releaseId?: string } }) =>
    React.createElement('div', { 'data-testid': 'mocks-index-view' }, data?.releaseId ?? 'mocks'),
}));

vi.mock('@/components/mocks/MockExamBriefingView', () => ({
  MockExamBriefingView: ({
    initialBriefing,
  }: {
    initialBriefing: { formId: string; title: string };
  }) =>
    React.createElement(
      'div',
      { 'data-testid': 'mock-briefing-view' },
      `${initialBriefing.formId}:${initialBriefing.title}`
    ),
}));

vi.mock('@/components/assessments/TopicTestBriefingView', () => ({
  TopicTestBriefingView: ({
    initialBriefing,
    topicId,
  }: {
    initialBriefing: { formId: string; title: string };
    topicId: string;
  }) =>
    React.createElement(
      'div',
      { 'data-testid': 'topic-test-briefing-view' },
      `${topicId}:${initialBriefing.formId}:${initialBriefing.title}`
    ),
}));

vi.mock('@/components/lesson/ProductionLessonWorkspace', () => ({
  ProductionLessonWorkspace: ({ lessonId }: { lessonId: string }) =>
    React.createElement('div', { 'data-testid': 'lesson-workspace' }, lessonId),
}));

vi.mock('@/components/recall/RecallQuestionsWorkspace', () => ({
  RecallQuestionsWorkspace: ({
    initialSession,
  }: {
    initialSession: { sessionId: string };
  }) =>
    React.createElement('div', { 'data-testid': 'recall-workspace' }, initialSession.sessionId),
}));

vi.mock('@/components/assessments/TopicTestRunner', () => ({
  TopicTestRunner: ({
    initialAttempt,
  }: {
    initialAttempt: { attemptId: string; returnUrl: string };
  }) =>
    React.createElement(
      'div',
      {
        'data-testid': 'topic-test-runner',
        'data-return-url': initialAttempt.returnUrl,
      },
      initialAttempt.attemptId
    ),
}));

vi.mock('@/components/mocks/MockExamRunner', () => ({
  MockExamRunner: ({
    initialAttempt,
  }: {
    initialAttempt: { attemptId: string; returnUrl: string };
  }) =>
    React.createElement(
      'div',
      {
        'data-testid': 'mock-exam-runner',
        'data-return-url': initialAttempt.returnUrl,
      },
      initialAttempt.attemptId
    ),
}));

vi.mock('@/components/debrief/DebriefWorkspace', () => ({
  DebriefWorkspace: ({ attemptId }: { attemptId: string }) =>
    React.createElement('div', { 'data-testid': 'debrief-workspace' }, attemptId),
}));

import HomePage from '@/app/page';
import CourseHomePage from '@/app/course/page';
import CourseOverviewPage from '@/app/course/overview/page';
import MockExamsIndexPage from '@/app/mocks/page';
import MockExamBriefingPage, {
  generateMetadata as generateMockBriefingMetadata,
} from '@/app/mocks/[formId]/page';
import RecallQuestionsPage from '@/app/questions/page';
import LessonPage, {
  generateMetadata as generateLessonMetadata,
} from '@/app/lessons/[lessonId]/page';
import LessonNotFoundPage from '@/app/lessons/[lessonId]/not-found';
import TopicDetailPage, {
  generateMetadata as generateTopicMetadata,
} from '@/app/topics/[topicId]/page';
import TopicNotFoundPage from '@/app/topics/[topicId]/not-found';
import TopicTestBriefingPage, {
  generateMetadata as generateTopicTestMetadata,
} from '@/app/topics/[topicId]/tests/[formId]/page';
import AttemptRunnerPage, {
  generateMetadata as generateAttemptMetadata,
} from '@/app/attempts/[attemptId]/page';
import AttemptResultsPage from '@/app/attempts/[attemptId]/results/page';
import AttemptDebriefPage from '@/app/attempts/[attemptId]/debrief/page';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import { MockExamResultsView } from '@/components/results/MockExamResultsView';
import { MockTriagePanel } from '@/components/debrief/MockTriagePanel';

const REL_CCARF = 'rel-pages-ccarf-v1';
const REL_DEMOF = 'rel-pages-demof-v1';

const SHARED_LESSON_ID = 'topic-1-1-lesson-1';
const HIDDEN_OWN_LESSON_ID = 'demof-topic-1-1-lesson-1';
const HIDDEN_TOPIC_ID = 'demof-topic-1-1';
const HIDDEN_TT_FORM_ID = 'demof-tt-1-1';
const HIDDEN_MOCK_FORM_ID = 'demof-mock-1';

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function countPrimaryButtons(html: string): number {
  return (html.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? []).length;
}

function makeStep(overrides: Partial<ResultsTeachingStepDTO> = {}): ResultsTeachingStepDTO {
  return {
    lessonId: SHARED_LESSON_ID,
    lessonTitle: 'How agents loop',
    beatId: 'beat_1_loop',
    beatIndex: 0,
    stepNumber: 1,
    stepTitle: 'Stop only on end_turn',
    href: `/lessons/${SHARED_LESSON_ID}?beat=beat_1_loop`,
    domainWeightPercent: 27,
    ...overrides,
  };
}

function makeCandidateStep(
  overrides: Partial<FixRoundCandidateStepDTO> = {}
): FixRoundCandidateStepDTO {
  return {
    lessonId: HIDDEN_OWN_LESSON_ID,
    beatId: 'beat_hidden_1',
    stepTitle: 'Hidden own-lesson step',
    lessonTitle: 'Hidden own-lesson',
    href: `/lessons/${HIDDEN_OWN_LESSON_ID}?beat=beat_hidden_1`,
    missedCount: 2,
    domainWeightPercent: 30,
    curriculumOrder: 1,
    beatIndex: 0,
    ...overrides,
  };
}

function makeResultsItem(
  itemPosition: number,
  overrides: Partial<ResultsItemDTO> = {}
): ResultsItemDTO {
  return {
    itemPosition,
    itemId: `item_${itemPosition}`,
    itemRevisionId: `rev_${itemPosition}`,
    slotId: `slot_${itemPosition}`,
    domainId: 'd1',
    topicId: HIDDEN_TOPIC_ID,
    primaryTaskStatementId: '1.1',
    selectedOptionId: 'opt_a',
    selectedDisplayLetter: 'A',
    correctOptionId: 'opt_b',
    correctDisplayLetter: 'B',
    isCorrect: false,
    isUnanswered: false,
    flagged: false,
    stemMarkdown: `Question ${itemPosition + 1} stem`,
    options: [
      {
        displayLetter: 'A',
        optionId: 'opt_a',
        textMarkdown: 'Option A',
        rationale: 'Incorrect option A rationale.',
        isCorrect: false,
        isSelected: true,
      },
      {
        displayLetter: 'B',
        optionId: 'opt_b',
        textMarkdown: 'Option B',
        rationale: 'Correct option B rationale.',
        isCorrect: true,
        isSelected: false,
      },
    ],
    explanationSummary: 'Summary explanation.',
    sourceRefs: [],
    teachingSteps: [],
    ...overrides,
  };
}

function makeTopicTestResults(
  overrides: Partial<AttemptResultsDTO> = {}
): AttemptResultsDTO {
  return {
    attemptId: 'att_tt_vis_1',
    learnerId: 'lrn_vis_1',
    formId: HIDDEN_TT_FORM_ID,
    formKind: 'topic_test',
    topicId: HIDDEN_TOPIC_ID,
    topicTitle: 'Demo topic 1',
    title: 'Topic test: Demo topic 1',
    pinnedContentReleaseId: REL_DEMOF,
    status: 'submitted',
    isPractice: false,
    startedAt: '2026-12-28T10:00:00.000Z',
    submittedAt: '2026-12-28T10:05:00.000Z',
    gradedAt: '2026-12-28T10:05:01.000Z',
    totalItems: 3,
    answeredCount: 3,
    correctCount: 1,
    missedCount: 2,
    unansweredCount: 0,
    flaggedCount: 0,
    accuracyPct: 33.3,
    elapsedSeconds: 300,
    defaultFilter: 'missed',
    deterministicCostLabel: 'Instant score',
    returnUrl: `/topics/${HIDDEN_TOPIC_ID}/tests/${HIDDEN_TT_FORM_ID}`,
    topicUrl: `/topics/${HIDDEN_TOPIC_ID}`,
    debriefUrl: '/attempts/att_tt_vis_1/debrief',
    topicBreakdown: [
      {
        topicId: HIDDEN_TOPIC_ID,
        title: 'Demo topic 1',
        domainId: 'demof-d1',
        correct: 1,
        total: 3,
        accuracyPct: 33.3,
        belowThreshold: true,
      },
    ],
    taskStatementBreakdown: [],
    masteryDelta: { appliesToMastery: true, topic: null, examDomain: null },
    items: [
      makeResultsItem(0, { isCorrect: false, teachingSteps: [] }),
      makeResultsItem(1, { isCorrect: false, teachingSteps: [] }),
      makeResultsItem(2, { isCorrect: true, selectedOptionId: 'opt_b', selectedDisplayLetter: 'B' }),
    ],
    ...overrides,
  };
}

function makeMockResults(
  overrides: Partial<AttemptResultsDTO> = {}
): AttemptResultsDTO {
  return {
    ...makeTopicTestResults({
      attemptId: 'att_mock_vis_1',
      formId: HIDDEN_MOCK_FORM_ID,
      formKind: 'mock_exam',
      topicId: null,
      topicTitle: null,
      title: 'Mock exam 1',
      returnUrl: `/mocks/${HIDDEN_MOCK_FORM_ID}`,
      topicUrl: null,
      debriefUrl: '/attempts/att_mock_vis_1/debrief',
    }),
    ...overrides,
  };
}

function makeMockMeta(
  overrides: Partial<MockResultMetadataDTO> = {}
): MockResultMetadataDTO {
  return {
    attemptId: 'att_mock_vis_1',
    stableFormId: HIDDEN_MOCK_FORM_ID,
    attemptKind: 'first_attempt',
    isFirstAttempt: true,
    isPractice: false,
    autoSubmittedOnExpiry: false,
    domainBreakdown: [],
    scenarioBreakdown: [],
    scenarios: [],
    itemScenarioByPosition: {},
    reviewSuggestionsRaised: [
      {
        taskStatementId: '1.1',
        title: 'Design agent loops',
        topicId: HIDDEN_TOPIC_ID,
        topicTitle: 'Demo topic 1',
        domainId: 'demof-d1',
        correct: 1,
        total: 3,
        accuracyPct: 33.3,
        action: 'raised',
      },
    ],
    reviewSuggestionsCleared: [],
    recordedAt: '2026-12-28T10:05:01.000Z',
    ...overrides,
  };
}

async function seedRelease(
  pool: Pool,
  params: {
    releaseId: string;
    namespace: string;
    examId: string;
    guideVersion: string;
    topicId: string;
    topicTitle: string;
    lessonIds: readonly string[];
  }
): Promise<void> {
  const courseId = `${params.examId}-course`;
  const domainId = params.examId === 'ccar-f' ? 'd1' : `${params.examId.replace('-', '')}-d1`;
  await pool.query(
    `INSERT INTO content_releases (id, manifest_hash, version_label, manifest_json, exam_id)
     VALUES ($1, $2, 'v1', '{}'::jsonb, $3)`,
    [params.releaseId, `hash_${params.releaseId}`, params.examId]
  );
  await pool.query(
    `INSERT INTO release_pairs (content_release_id, pinecone_namespace)
     VALUES ($1, $2)`,
    [params.releaseId, params.namespace]
  );
  await pool.query(
    `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      params.releaseId,
      courseId,
      `Course ${params.examId}`,
      params.examId.toUpperCase(),
      params.guideVersion,
    ]
  );
  await pool.query(
    `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
     VALUES ($1, $2, $3, 'Domain 1', 100, 1)`,
    [params.releaseId, domainId, courseId]
  );
  await pool.query(
    `INSERT INTO topics (content_release_id, topic_id, domain_id, title, display_order)
     VALUES ($1, $2, $3, $4, 1)`,
    [params.releaseId, params.topicId, domainId, params.topicTitle]
  );
  for (let i = 0; i < params.lessonIds.length; i += 1) {
    const lessonId = params.lessonIds[i];
    await pool.query(
      `INSERT INTO lessons (
         content_release_id, lesson_id, topic_id, title, slug,
         display_order, is_lab, blueprint_json, content_sha256
       )
       VALUES ($1, $2, $3, $4, $5, $6, FALSE, '{}'::jsonb, $7)`,
      [
        params.releaseId,
        lessonId,
        params.topicId,
        `Title for ${lessonId} in ${params.examId}`,
        `slug-${lessonId}`,
        i + 1,
        `sha_${params.releaseId}_${lessonId}`,
      ]
    );
  }
}

async function setActiveReleaseRow(
  pool: Pool,
  params: {
    rowNumber: number;
    examId: string;
    releaseId: string;
    namespace: string;
    liveSince: Date | null;
  }
): Promise<void> {
  await pool.query(
    `INSERT INTO active_release (
       singleton_id, content_release_id, pinecone_namespace, exam_id, live_since
     )
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (singleton_id) DO UPDATE
       SET content_release_id = EXCLUDED.content_release_id,
           pinecone_namespace = EXCLUDED.pinecone_namespace,
           exam_id = EXCLUDED.exam_id,
           live_since = EXCLUDED.live_since`,
    [
      params.rowNumber,
      params.releaseId,
      params.namespace,
      params.examId,
      params.liveSince,
    ]
  );
}

async function seedAttemptRow(
  pool: Pool,
  params: {
    attemptId: string;
    learnerId: string;
    formId: string;
    formKind: 'topic_test' | 'mock_exam';
    topicId: string | null;
    pinnedReleaseId: string;
    pinnedNamespace: string;
    status: 'in_progress' | 'submitted' | 'abandoned' | 'expired';
  }
): Promise<void> {
  await pool.query(
    `INSERT INTO attempts (
       id, learner_id, form_id, form_kind, topic_id,
       pinned_content_release_id, pinned_corpus_namespace, status
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      params.attemptId,
      params.learnerId,
      params.formId,
      params.formKind,
      params.topicId,
      params.pinnedReleaseId,
      params.pinnedNamespace,
      params.status,
    ]
  );
}

function wrapPoolWithActiveReleaseCounter(inner: Pool): Pool {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      if (prop === 'query') {
        return (
          sql: string | { text: string },
          params?: unknown[]
        ): Promise<QueryResult<QueryResultRow>> => {
          const text = typeof sql === 'string' ? sql : sql.text;
          if (/\bFROM\s+active_release\b/i.test(text)) {
            hoisted.activeReleaseQueries += 1;
          }
          return target.query(sql as string, params);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

describe('Ticket #206 — Page visibility enforcement across all App Router pages (real Postgres visibility)', () => {
  let testDb: IsolatedTestDatabase;
  let rawPool: Pool;
  let ordinaryLearner: AuthenticatedLearner;
  let previewLearner: AuthenticatedLearner;
  let otherLearner: AuthenticatedLearner;
  let guestLearner: AuthenticatedLearner;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    APP_ORIGIN: process.env.APP_ORIGIN,
  };

  beforeAll(async () => {
    testDb = await createIsolatedTestDatabase('pages_visibility_206');
    process.env.DATABASE_URL = testDb.connectionString;
    process.env.DATABASE_URL_UNPOOLED = testDb.connectionString;
    process.env.APP_ORIGIN = 'https://introclaude.online';
    await runMigrations({ connectionString: testDb.connectionString });
    rawPool = new Pool({ connectionString: testDb.connectionString });
    hoisted.dbPool = wrapPoolWithActiveReleaseCounter(rawPool);

    await seedRelease(rawPool, {
      releaseId: REL_CCARF,
      namespace: 'ns-pages-ccarf',
      examId: 'ccar-f',
      guideVersion: 'v1.2',
      topicId: 'topic-1-1',
      topicTitle: 'How agents loop',
      lessonIds: [SHARED_LESSON_ID],
    });
    await seedRelease(rawPool, {
      releaseId: REL_DEMOF,
      namespace: 'ns-pages-demof',
      examId: 'demo-f',
      guideVersion: 'v1.0',
      topicId: HIDDEN_TOPIC_ID,
      topicTitle: 'Secret Hidden Demo Topic',
      lessonIds: [SHARED_LESSON_ID, HIDDEN_OWN_LESSON_ID],
    });

    await setActiveReleaseRow(rawPool, {
      rowNumber: 1,
      examId: 'ccar-f',
      releaseId: REL_CCARF,
      namespace: 'ns-pages-ccarf',
      liveSince: new Date('2026-12-01T00:00:00Z'),
    });
    await setActiveReleaseRow(rawPool, {
      rowNumber: 90,
      examId: 'demo-f',
      releaseId: REL_DEMOF,
      namespace: 'ns-pages-demof',
      liveSince: null, // Hidden Course by default
    });

    const ordRow = await upsertLearnerByWorkOsUserId(
      'wos_pages_ordinary',
      'ordinary@partner.example'
    );
    const prevRow = await upsertLearnerByWorkOsUserId(
      'wos_pages_preview',
      'preview@partner.example'
    );
    const otherRow = await upsertLearnerByWorkOsUserId(
      'wos_pages_other',
      'other@partner.example'
    );
    await rawPool.query(
      `UPDATE learners SET can_open_hidden_courses = TRUE, chosen_exam_id = 'demo-f' WHERE id = $1`,
      [prevRow.id]
    );
    await rawPool.query(
      `UPDATE learners SET chosen_exam_id = 'demo-f' WHERE id = $1`,
      [ordRow.id]
    );

    ordinaryLearner = {
      learnerId: ordRow.id,
      workosUserId: ordRow.workosUserId,
      userId: ordRow.id,
      email: ordRow.email,
      authMethod: 'cookie',
      sessionId: 'sess_ord',
      isGuest: false,
      canOpenHiddenCourses: false,
      chosenExamId: 'demo-f', // Must NEVER be used as default in #206!
    };
    previewLearner = {
      learnerId: prevRow.id,
      workosUserId: prevRow.workosUserId,
      userId: prevRow.id,
      email: prevRow.email,
      authMethod: 'cookie',
      sessionId: 'sess_prev',
      isGuest: false,
      canOpenHiddenCourses: true,
      chosenExamId: 'demo-f', // Must NEVER be used as default in #206!
    };
    otherLearner = {
      learnerId: otherRow.id,
      workosUserId: otherRow.workosUserId,
      userId: otherRow.id,
      email: otherRow.email,
      authMethod: 'cookie',
      sessionId: 'sess_other',
      isGuest: false,
      canOpenHiddenCourses: false,
      chosenExamId: null,
    };
    guestLearner = {
      learnerId: ordRow.id,
      workosUserId: 'guest:test',
      userId: ordRow.id,
      email: null,
      authMethod: 'guest_cookie',
      sessionId: null,
      isGuest: true,
      canOpenHiddenCourses: true, // Guests must NEVER get hidden access even if flag were set
      chosenExamId: null,
    };

    // Seed attempts owned by ordinaryLearner on hidden demo-f and open ccar-f
    await seedAttemptRow(rawPool, {
      attemptId: 'att_hidden_inprog',
      learnerId: ordinaryLearner.learnerId,
      formId: HIDDEN_MOCK_FORM_ID,
      formKind: 'mock_exam',
      topicId: null,
      pinnedReleaseId: REL_DEMOF,
      pinnedNamespace: 'ns-pages-demof',
      status: 'in_progress',
    });
    await seedAttemptRow(rawPool, {
      attemptId: 'att_hidden_abandoned',
      learnerId: ordinaryLearner.learnerId,
      formId: HIDDEN_TT_FORM_ID,
      formKind: 'topic_test',
      topicId: HIDDEN_TOPIC_ID,
      pinnedReleaseId: REL_DEMOF,
      pinnedNamespace: 'ns-pages-demof',
      status: 'abandoned',
    });
    await seedAttemptRow(rawPool, {
      attemptId: 'att_hidden_submitted_tt',
      learnerId: ordinaryLearner.learnerId,
      formId: HIDDEN_TT_FORM_ID,
      formKind: 'topic_test',
      topicId: HIDDEN_TOPIC_ID,
      pinnedReleaseId: REL_DEMOF,
      pinnedNamespace: 'ns-pages-demof',
      status: 'submitted',
    });
    await seedAttemptRow(rawPool, {
      attemptId: 'att_hidden_submitted_mock',
      learnerId: ordinaryLearner.learnerId,
      formId: HIDDEN_MOCK_FORM_ID,
      formKind: 'mock_exam',
      topicId: null,
      pinnedReleaseId: REL_DEMOF,
      pinnedNamespace: 'ns-pages-demof',
      status: 'submitted',
    });
    await seedAttemptRow(rawPool, {
      attemptId: 'att_open_abandoned',
      learnerId: ordinaryLearner.learnerId,
      formId: 'mock-exam-1',
      formKind: 'mock_exam',
      topicId: null,
      pinnedReleaseId: REL_CCARF,
      pinnedNamespace: 'ns-pages-ccarf',
      status: 'abandoned',
    });
  });

  afterAll(async () => {
    hoisted.dbPool = null;
    if (rawPool) {
      await rawPool.end();
    }
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.APP_ORIGIN = prevEnv.APP_ORIGIN;
    await testDb.drop();
  });

  async function setDemoLiveSince(liveSince: Date | null): Promise<void> {
    await setActiveReleaseRow(rawPool, {
      rowNumber: 90,
      examId: 'demo-f',
      releaseId: REL_DEMOF,
      namespace: 'ns-pages-demof',
      liveSince,
    });
  }

  beforeEach(async () => {
    await setDemoLiveSince(null);
    hoisted.headers = new Headers({ host: 'introclaude.online' });
    hoisted.cookiesMap.clear();
    hoisted.currentLearner = ordinaryLearner;
    hoisted.activeReleaseQueries = 0;

    hoisted.redirect.mockClear();
    hoisted.notFound.mockClear();
    hoisted.getCourseHomeForLearner.mockReset();
    hoisted.getTopicDetailForLearner.mockReset();
    hoisted.getMockExamsIndexForLearner.mockReset();
    hoisted.getMockExamBriefingForLearner.mockReset();
    hoisted.getMockResultMetadataForAttempt.mockReset();
    hoisted.getAssessmentBriefing.mockReset();
    hoisted.getAttemptForLearner.mockReset();
    hoisted.resolveAttemptResultsVisibilityOptions.mockReset();
    hoisted.getAttemptResultsForLearner.mockReset();
    hoisted.buildMockFixRoundSummaryForAttempt.mockReset();
    hoisted.buildTopicTestFixRoundSummaryForAttempt.mockReset();
    hoisted.getOrCreateDailyRecallSession.mockReset();
    hoisted.getCourseOutline.mockReset();
    hoisted.getExamWords.mockReset();
    hoisted.getGuideDifferences.mockReset();
    hoisted.getPublicLesson.mockReset();
    hoisted.getActiveReleasePair.mockReset();
    hoisted.assertNoActiveAssessmentLock.mockReset();
    hoisted.ensureOverdueAttemptsFinalized.mockReset();
    hoisted.findDebriefSessionForLearnerAndAttempt.mockReset();
    hoisted.listTutorSessionMessages.mockReset();
    hoisted.listTutorSessionCitations.mockReset();

    hoisted.assertNoActiveAssessmentLock.mockResolvedValue({ ok: true });
    hoisted.ensureOverdueAttemptsFinalized.mockResolvedValue(0);
    hoisted.findDebriefSessionForLearnerAndAttempt.mockResolvedValue(null);
    hoisted.listTutorSessionMessages.mockResolvedValue([]);
    hoisted.listTutorSessionCitations.mockResolvedValue([]);
    hoisted.getExamWords.mockResolvedValue([]);
    hoisted.getGuideDifferences.mockResolvedValue([]);
    hoisted.getCourseHomeForLearner.mockImplementation(
      async (_db: unknown, _learnerId: string, opts?: { releaseId?: string }) => ({
        releaseId: opts?.releaseId ?? 'default',
        primaryAction: {
          ctaHref: '/lessons/topic-1-1-lesson-1',
          ctaLabel: 'Continue',
          headline: 'How agents loop',
        },
      })
    );
    hoisted.getMockExamsIndexForLearner.mockImplementation(
      async (_db: unknown, _learnerId: string, opts?: { releaseId?: string }) => ({
        releaseId: opts?.releaseId ?? 'default',
      })
    );
    hoisted.getCourseOutline.mockImplementation(
      async (_db: unknown, releaseId?: string) => ({
        contentReleaseId: releaseId ?? REL_CCARF,
        course: {
          courseId: 'course',
          title: 'Course',
          examCode: 'CCAR-F',
          examGuideVersion: '1.2',
          summary: '',
          outOfScopeRules: [],
        },
        examDomains: [
          {
            domainId: 'd1',
            title: 'Domain 1',
            weightPercent: 100,
            displayOrder: 1,
            taskStatements: [],
            topics: [
              {
                topicId: releaseId === REL_DEMOF ? HIDDEN_TOPIC_ID : 'topic-1-1',
                title:
                  releaseId === REL_DEMOF
                    ? 'Secret Hidden Demo Topic'
                    : 'How agents loop',
                learnerTitle: null,
                summary: '',
                displayOrder: 1,
                taskStatementIds: [],
                lessons: [],
                topicTests: [],
              },
            ],
          },
        ],
        mockExams: [],
      })
    );
    hoisted.getPublicLesson.mockImplementation(
      async (_db: unknown, lessonId: string, releaseId?: string) => ({
        lessonId,
        title: `Title:${lessonId}@${releaseId ?? 'default'}`,
        learnerTitle: null,
      })
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe('/ (HomePage)', () => {
    it('reads openExams once for visitors and signed-in learners, keeping single-course Home when Hidden 2nd Course is closed and showing both for preview learners', async () => {
      hoisted.currentLearner = null;
      hoisted.activeReleaseQueries = 0;
      const visitorHtml = renderToStaticMarkup(await HomePage());
      expect(visitorHtml).toContain('Get ready for the Claude Certified Architect exam');
      expect(visitorHtml).toContain('href="/sign-in"');
      expect(visitorHtml).not.toContain('Pick your exam');
      expect(hoisted.activeReleaseQueries).toBe(1);

      hoisted.currentLearner = ordinaryLearner;
      hoisted.activeReleaseQueries = 0;
      const signedInHtml = renderToStaticMarkup(await HomePage());
      expect(signedInHtml).toContain('Get ready for the Claude Certified Architect exam');
      expect(signedInHtml).toContain('ordinary@partner.example');
      expect(signedInHtml).not.toContain('Pick your exam');
      expect(hoisted.activeReleaseQueries).toBe(1);

      hoisted.currentLearner = previewLearner;
      hoisted.activeReleaseQueries = 0;
      const previewHtml = renderToStaticMarkup(await HomePage());
      expect(previewHtml).toContain('Get ready for your Claude certification exam');
      expect(previewHtml).toContain('Pick your exam');
      expect(previewHtml).toContain('Claude Certified Demo – Foundations');
      expect(hoisted.activeReleaseQueries).toBe(1);
    });
  });

  describe('Multi-exam pages (/course, /course/overview, /mocks, /questions)', () => {
    it('/course selects open ?exam=, falls back to open chosen_exam_id when ?exam= is omitted, ignores closed/unknown ?exam= identically, and queries active_release at most once', async () => {
      // #220: Omitted ?exam= resolves to open chosen_exam_id ('demo-f') for previewLearner
      hoisted.currentLearner = previewLearner;
      hoisted.activeReleaseQueries = 0;
      const defaultHtml = renderToStaticMarkup(await CourseHomePage());
      expect(defaultHtml).toContain(REL_DEMOF);
      expect(hoisted.getCourseHomeForLearner).toHaveBeenLastCalledWith(
        expect.anything(),
        previewLearner.learnerId,
        expect.objectContaining({
          calendarCtx: null,
          releaseId: REL_DEMOF,
          examCode: 'demo-f',
          viewer: previewLearner,
          requestedOpenExam: false,
          includeExamParam: true,
        })
      );
      expect(hoisted.activeReleaseQueries).toBe(1);

      // Ordinary learner whose chosen_exam_id ('demo-f') is closed falls back to ccar-f without writing chosen_exam_id
      hoisted.currentLearner = ordinaryLearner;
      hoisted.activeReleaseQueries = 0;
      const ordinaryDefaultHtml = renderToStaticMarkup(await CourseHomePage());
      expect(ordinaryDefaultHtml).toContain(REL_CCARF);
      expect(hoisted.activeReleaseQueries).toBe(1);

      // Preview learner with explicit ?exam=demo-f opens hidden course
      hoisted.currentLearner = previewLearner;
      const previewHiddenHtml = renderToStaticMarkup(
        await CourseHomePage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      );
      expect(previewHiddenHtml).toContain(REL_DEMOF);

      // Ordinary learner: closed ?exam=demo-f and unknown ?exam=not-an-exam behave identically -> ccar-f, 1 active_release query
      hoisted.currentLearner = ordinaryLearner;
      hoisted.activeReleaseQueries = 0;
      const closedHtml = renderToStaticMarkup(
        await CourseHomePage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      );
      expect(hoisted.activeReleaseQueries).toBe(1);

      hoisted.activeReleaseQueries = 0;
      const unknownHtml = renderToStaticMarkup(
        await CourseHomePage({ searchParams: Promise.resolve({ exam: 'not-an-exam' }) })
      );
      expect(hoisted.activeReleaseQueries).toBe(1);

      expect(closedHtml).toContain(REL_CCARF);
      expect(unknownHtml).toContain(REL_CCARF);
      expect(hoisted.notFound).not.toHaveBeenCalled();

      // Guest with hidden flag is still denied hidden ?exam=demo-f -> falls back to ccar-f
      hoisted.currentLearner = guestLearner;
      const guestHtml = renderToStaticMarkup(
        await CourseHomePage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      );
      expect(guestHtml).toContain(REL_CCARF);

      // Once demo-f is made live, ordinary learner with ?exam=demo-f opens demo-f
      await setDemoLiveSince(new Date('2026-12-15T00:00:00Z'));
      hoisted.currentLearner = ordinaryLearner;
      const liveHtml = renderToStaticMarkup(
        await CourseHomePage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      );
      expect(liveHtml).toContain(REL_DEMOF);
    });

    it('/course/overview passes resolved releaseId to outline/words/guideDifferences/home and treats closed and unknown ?exam= identically', async () => {
      // Visitor with closed ?exam=demo-f vs unknown ?exam=bogus -> both fall back to ccar-f
      hoisted.currentLearner = null;
      await CourseOverviewPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) });
      expect(hoisted.getCourseOutline).toHaveBeenLastCalledWith(
        expect.anything(),
        REL_CCARF,
        'ccar-f'
      );
      expect(hoisted.getExamWords).toHaveBeenLastCalledWith(expect.anything(), REL_CCARF);
      expect(hoisted.getGuideDifferences).toHaveBeenLastCalledWith(expect.anything(), REL_CCARF);
      expect(hoisted.getCourseHomeForLearner).not.toHaveBeenCalled();

      await CourseOverviewPage({ searchParams: Promise.resolve({ exam: 'bogus' }) });
      expect(hoisted.getCourseOutline).toHaveBeenLastCalledWith(
        expect.anything(),
        REL_CCARF,
        'ccar-f'
      );

      // #220: Preview learner with omitted ?exam= resolves to open chosen_exam_id ('demo-f')
      hoisted.currentLearner = previewLearner;
      await CourseOverviewPage();
      expect(hoisted.getCourseOutline).toHaveBeenLastCalledWith(
        expect.anything(),
        REL_DEMOF,
        'demo-f'
      );
      expect(hoisted.getCourseHomeForLearner).toHaveBeenLastCalledWith(
        expect.anything(),
        previewLearner.learnerId,
        expect.objectContaining({
          calendarCtx: null,
          releaseId: REL_DEMOF,
          examCode: 'demo-f',
          viewer: previewLearner,
          requestedOpenExam: false,
          includeExamParam: true,
          openExams: expect.arrayContaining([
            expect.objectContaining({ examCode: 'ccar-f' }),
            expect.objectContaining({ examCode: 'demo-f' }),
          ]),
        })
      );

      // Ordinary learner whose chosen_exam_id ('demo-f') is closed falls back to ccar-f
      hoisted.currentLearner = ordinaryLearner;
      await CourseOverviewPage();
      expect(hoisted.getCourseOutline).toHaveBeenLastCalledWith(
        expect.anything(),
        REL_CCARF,
        'ccar-f'
      );

      // Preview learner with ?exam=demo-f opens hidden release
      hoisted.currentLearner = previewLearner;
      await CourseOverviewPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) });
      expect(hoisted.getCourseOutline).toHaveBeenLastCalledWith(
        expect.anything(),
        REL_DEMOF,
        'demo-f'
      );
      expect(hoisted.getCourseHomeForLearner).toHaveBeenLastCalledWith(
        expect.anything(),
        previewLearner.learnerId,
        expect.objectContaining({
          calendarCtx: null,
          releaseId: REL_DEMOF,
          examCode: 'demo-f',
          viewer: previewLearner,
          requestedOpenExam: true,
          includeExamParam: true,
          openExams: expect.arrayContaining([
            expect.objectContaining({ examCode: 'ccar-f' }),
            expect.objectContaining({ examCode: 'demo-f' }),
          ]),
        })
      );

      // Once demo-f is live, visitor with ?exam=demo-f opens demo-f
      await setDemoLiveSince(new Date('2026-12-15T00:00:00Z'));
      hoisted.currentLearner = null;
      await CourseOverviewPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) });
      expect(hoisted.getCourseOutline).toHaveBeenLastCalledWith(
        expect.anything(),
        REL_DEMOF,
        'demo-f'
      );
      expect(hoisted.getExamWords).toHaveBeenLastCalledWith(expect.anything(), REL_DEMOF);
      expect(hoisted.getGuideDifferences).toHaveBeenLastCalledWith(expect.anything(), REL_DEMOF);
    });

    it('/mocks selects open ?exam=, falls back to open chosen_exam_id, and ignores closed/unknown ?exam= identically', async () => {
      hoisted.currentLearner = ordinaryLearner;

      const closedHtml = renderToStaticMarkup(
        await MockExamsIndexPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      );
      const unknownHtml = renderToStaticMarkup(
        await MockExamsIndexPage({ searchParams: Promise.resolve({ exam: 'unknown-exam' }) })
      );
      expect(closedHtml).toContain(REL_CCARF);
      expect(unknownHtml).toContain(REL_CCARF);

      hoisted.currentLearner = previewLearner;
      const defaultPreviewHtml = renderToStaticMarkup(await MockExamsIndexPage());
      expect(defaultPreviewHtml).toContain(REL_DEMOF);

      const hiddenPreviewHtml = renderToStaticMarkup(
        await MockExamsIndexPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      );
      expect(hiddenPreviewHtml).toContain(REL_DEMOF);

      await setDemoLiveSince(new Date('2026-12-15T00:00:00Z'));
      hoisted.currentLearner = ordinaryLearner;
      const liveHtml = renderToStaticMarkup(
        await MockExamsIndexPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      );
      expect(liveHtml).toContain(REL_DEMOF);
    });

    it('/questions passes resolved ExamContext + viewer and redirects to /course when a closed/different exam recall row yields null', async () => {
      hoisted.currentLearner = ordinaryLearner;
      hoisted.getOrCreateDailyRecallSession.mockResolvedValue({ sessionId: 'rec_sess_1' });

      // Closed ?exam=demo-f and unknown ?exam=bogus both fall back to ccar-f identically
      await RecallQuestionsPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) });
      expect(hoisted.getOrCreateDailyRecallSession).toHaveBeenLastCalledWith({
        learnerId: ordinaryLearner.learnerId,
        examId: 'ccar-f',
        calendarCtx: null,
        examContext: {
          examCode: 'ccar-f',
          releaseId: REL_CCARF,
          namespace: 'ns-pages-ccarf',
        },
        openExams: expect.arrayContaining([expect.objectContaining({ examCode: 'ccar-f' })]),
        viewer: ordinaryLearner,
      });

      await RecallQuestionsPage({ searchParams: Promise.resolve({ exam: 'bogus' }) });
      expect(hoisted.getOrCreateDailyRecallSession).toHaveBeenLastCalledWith({
        learnerId: ordinaryLearner.learnerId,
        examId: 'ccar-f',
        calendarCtx: null,
        examContext: {
          examCode: 'ccar-f',
          releaseId: REL_CCARF,
          namespace: 'ns-pages-ccarf',
        },
        openExams: expect.arrayContaining([expect.objectContaining({ examCode: 'ccar-f' })]),
        viewer: ordinaryLearner,
      });

      // Preview learner with ?exam=demo-f passes demo-f context
      hoisted.currentLearner = previewLearner;
      const previewHtml = renderToStaticMarkup(
        await RecallQuestionsPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      );
      expect(previewHtml).toContain('rec_sess_1');
      expect(hoisted.getOrCreateDailyRecallSession).toHaveBeenLastCalledWith({
        learnerId: previewLearner.learnerId,
        examId: 'demo-f',
        calendarCtx: null,
        examContext: {
          examCode: 'demo-f',
          releaseId: REL_DEMOF,
          namespace: 'ns-pages-demof',
        },
        openExams: expect.arrayContaining([
          expect.objectContaining({ examCode: 'ccar-f' }),
          expect.objectContaining({ examCode: 'demo-f' }),
        ]),
        viewer: previewLearner,
      });

      // Existing (learner_id, todayLocalDate) row for closed or different exam -> service returns null -> redirects using #220 URL rule
      // With 1 open Course (ordinaryLearner), even explicit ?exam=ccar-f redirects to bare /course
      hoisted.currentLearner = ordinaryLearner;
      hoisted.getOrCreateDailyRecallSession.mockResolvedValueOnce(null);
      await expect(
        RecallQuestionsPage({ searchParams: Promise.resolve({ exam: 'ccar-f' }) })
      ).rejects.toMatchObject({ url: '/course' });

      hoisted.getOrCreateDailyRecallSession.mockResolvedValueOnce(null);
      await expect(
        RecallQuestionsPage({ searchParams: Promise.resolve({}) })
      ).rejects.toMatchObject({ url: '/course' });

      // With 2 open Courses (previewLearner), /questions redirects carry ?exam=<code>
      hoisted.currentLearner = previewLearner;
      hoisted.getOrCreateDailyRecallSession.mockResolvedValueOnce(null);
      await expect(
        RecallQuestionsPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      ).rejects.toMatchObject({ url: '/course?exam=demo-f' });
    });
  });

  describe('/lessons/[lessonId] (Shared Lessons vs hidden own-Lessons)', () => {
    it('returns identical 404 and non-leaking metadata for hidden own-Lesson and unknown Lesson for ordinary learners, while keeping unchanged not-found copy', async () => {
      hoisted.currentLearner = ordinaryLearner;

      await expect(
        LessonPage({
          params: Promise.resolve({ lessonId: HIDDEN_OWN_LESSON_ID }),
          searchParams: Promise.resolve({}),
        })
      ).rejects.toBeInstanceOf(NotFoundSignal);

      await expect(
        LessonPage({
          params: Promise.resolve({ lessonId: 'demof-does-not-exist' }),
          searchParams: Promise.resolve({}),
        })
      ).rejects.toBeInstanceOf(NotFoundSignal);

      const hiddenMeta = await generateLessonMetadata({
        params: Promise.resolve({ lessonId: HIDDEN_OWN_LESSON_ID }),
      });
      const unknownMeta = await generateLessonMetadata({
        params: Promise.resolve({ lessonId: 'demof-does-not-exist' }),
      });
      expect(hiddenMeta).toEqual({ title: 'Lesson' });
      expect(unknownMeta).toEqual({ title: 'Lesson' });

      // Existing lesson not-found copy stays unchanged
      const nfHtml = renderToStaticMarkup(await LessonNotFoundPage());
      expect(stripHtml(nfHtml)).toContain('This lesson is not in the current course.');
    });

    it('opens Shared Lessons via open-Course fallback on closed/unknown ?exam= and lets preview learners open hidden own-Lessons', async () => {
      hoisted.currentLearner = ordinaryLearner;

      // Shared lesson with closed ?exam=demo-f and unknown ?exam=bogus both fall back to open ccar-f identically
      const closedSharedHtml = renderToStaticMarkup(
        await LessonPage({
          params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
          searchParams: Promise.resolve({ exam: 'demo-f' }),
        })
      );
      const unknownSharedHtml = renderToStaticMarkup(
        await LessonPage({
          params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
          searchParams: Promise.resolve({ exam: 'bogus' }),
        })
      );
      expect(closedSharedHtml).toContain(SHARED_LESSON_ID);
      expect(unknownSharedHtml).toContain(SHARED_LESSON_ID);

      const closedSharedMeta = await generateLessonMetadata({
        params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
        searchParams: Promise.resolve({ exam: 'demo-f' }),
      });
      const unknownSharedMeta = await generateLessonMetadata({
        params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
        searchParams: Promise.resolve({ exam: 'bogus' }),
      });
      expect(closedSharedMeta).toEqual({ title: `Title:${SHARED_LESSON_ID}@${REL_CCARF}` });
      expect(unknownSharedMeta).toEqual({ title: `Title:${SHARED_LESSON_ID}@${REL_CCARF}` });

      // Preview learner can open hidden own-Lesson and select hidden exam for Shared Lesson
      hoisted.currentLearner = previewLearner;
      const previewOwnHtml = renderToStaticMarkup(
        await LessonPage({
          params: Promise.resolve({ lessonId: HIDDEN_OWN_LESSON_ID }),
          searchParams: Promise.resolve({}),
        })
      );
      expect(previewOwnHtml).toContain(HIDDEN_OWN_LESSON_ID);

      const previewOwnMeta = await generateLessonMetadata({
        params: Promise.resolve({ lessonId: HIDDEN_OWN_LESSON_ID }),
      });
      expect(previewOwnMeta).toEqual({
        title: `Title:${HIDDEN_OWN_LESSON_ID}@${REL_DEMOF} · Demo – Foundations`,
      });

      const previewSharedMeta = await generateLessonMetadata({
        params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
        searchParams: Promise.resolve({ exam: 'demo-f' }),
      });
      expect(previewSharedMeta).toEqual({
        title: `Title:${SHARED_LESSON_ID}@${REL_DEMOF} · Demo – Foundations`,
      });

      // Empty-DB fallback: if active_release is completely empty, /lessons/[lessonId] does not 404
      hoisted.currentLearner = ordinaryLearner;
      await rawPool.query(`DELETE FROM active_release`);
      try {
        const emptyDbHtml = renderToStaticMarkup(
          await LessonPage({
            params: Promise.resolve({ lessonId: SHARED_LESSON_ID }),
            searchParams: Promise.resolve({}),
          })
        );
        expect(emptyDbHtml).toContain(SHARED_LESSON_ID);
      } finally {
        await setActiveReleaseRow(rawPool, {
          rowNumber: 1,
          examId: 'ccar-f',
          releaseId: REL_CCARF,
          namespace: 'ns-pages-ccarf',
          liveSince: new Date('2026-12-01T00:00:00Z'),
        });
        await setDemoLiveSince(null);
      }
    });
  });

  describe('Exam-owned pages (/topics/[topicId], /topics/[topicId]/tests/[formId], /mocks/[formId])', () => {
    it('/topics/[topicId] returns identical 404 and leak-free metadata for closed/unknown exams while allowing open and preview exams', async () => {
      hoisted.currentLearner = ordinaryLearner;
      hoisted.getTopicDetailForLearner.mockImplementation(
        async (_db: unknown, _lid: string, topicId: string, opts?: { releaseId?: string }) => ({
          topicId,
          releaseId: opts?.releaseId,
        })
      );

      // Closed hidden topic and unknown exam topic -> identical 404 & generic metadata
      await expect(
        TopicDetailPage({ params: Promise.resolve({ topicId: HIDDEN_TOPIC_ID }) })
      ).rejects.toBeInstanceOf(NotFoundSignal);
      await expect(
        TopicDetailPage({ params: Promise.resolve({ topicId: 'ccarp-topic-1-1' }) })
      ).rejects.toBeInstanceOf(NotFoundSignal);
      expect(hoisted.getTopicDetailForLearner).not.toHaveBeenCalled();

      expect(
        await generateTopicMetadata({ params: Promise.resolve({ topicId: HIDDEN_TOPIC_ID }) })
      ).toEqual({ title: 'Topic' });
      expect(
        await generateTopicMetadata({ params: Promise.resolve({ topicId: 'ccarp-topic-1-1' }) })
      ).toEqual({ title: 'Topic' });

      // Open ccar-f topic succeeds with exact releaseId
      const ccarfHtml = renderToStaticMarkup(
        await TopicDetailPage({ params: Promise.resolve({ topicId: 'topic-1-1' }) })
      );
      expect(ccarfHtml).toContain(`topic-1-1:${REL_CCARF}`);
      expect(
        await generateTopicMetadata({ params: Promise.resolve({ topicId: 'topic-1-1' }) })
      ).toEqual({ title: 'How agents loop' });

      // Preview learner can open hidden demo-f topic & gets real title
      hoisted.currentLearner = previewLearner;
      const previewHtml = renderToStaticMarkup(
        await TopicDetailPage({ params: Promise.resolve({ topicId: HIDDEN_TOPIC_ID }) })
      );
      expect(previewHtml).toContain(`${HIDDEN_TOPIC_ID}:${REL_DEMOF}`);
      expect(
        await generateTopicMetadata({ params: Promise.resolve({ topicId: HIDDEN_TOPIC_ID }) })
      ).toEqual({ title: 'Secret Hidden Demo Topic · Demo – Foundations' });

      // Existing topic not-found copy stays unchanged
      const nfHtml = renderToStaticMarkup(await TopicNotFoundPage());
      expect(stripHtml(nfHtml)).toContain("This topic isn't in the current Course.");
    });

    it('/topics/[topicId]/tests/[formId] returns 404 on closed/unknown exams or mismatched topicId/formId exams, and passes releaseId when open', async () => {
      hoisted.currentLearner = ordinaryLearner;
      hoisted.getAssessmentBriefing.mockImplementation(
        async (_lid: string, formId: string, opts?: { releaseId?: string }) => ({
          formId,
          formKind: 'topic_test',
          topicId: formId.startsWith('demof-') ? HIDDEN_TOPIC_ID : 'topic-1-1',
          topicTitle: 'Topic Title',
          title: `Briefing:${formId}@${opts?.releaseId ?? 'none'}`,
        })
      );

      // Closed exam -> 404 & generic metadata
      await expect(
        TopicTestBriefingPage({
          params: Promise.resolve({ topicId: HIDDEN_TOPIC_ID, formId: HIDDEN_TT_FORM_ID }),
        })
      ).rejects.toBeInstanceOf(NotFoundSignal);
      expect(
        await generateTopicTestMetadata({
          params: Promise.resolve({ topicId: HIDDEN_TOPIC_ID, formId: HIDDEN_TT_FORM_ID }),
        })
      ).toEqual({ title: 'Topic test' });

      // Mismatched open exams (ccar-f topicId + live demo-f formId) -> 404 even when both exams are open
      await setDemoLiveSince(new Date('2026-12-15T00:00:00Z'));
      await expect(
        TopicTestBriefingPage({
          params: Promise.resolve({ topicId: 'topic-1-1', formId: HIDDEN_TT_FORM_ID }),
        })
      ).rejects.toBeInstanceOf(NotFoundSignal);
      expect(hoisted.getAssessmentBriefing).not.toHaveBeenCalled();

      // Matching live demo-f IDs -> succeeds with exact releaseId
      const liveHtml = renderToStaticMarkup(
        await TopicTestBriefingPage({
          params: Promise.resolve({
            topicId: HIDDEN_TOPIC_ID,
            formId: HIDDEN_TT_FORM_ID,
          }),
        })
      );
      expect(liveHtml).toContain(`Briefing:${HIDDEN_TT_FORM_ID}@${REL_DEMOF}`);

      // When hidden again, preview learner still opens hidden demo-f topic test
      await setDemoLiveSince(null);
      hoisted.currentLearner = previewLearner;
      const previewHtml = renderToStaticMarkup(
        await TopicTestBriefingPage({
          params: Promise.resolve({ topicId: HIDDEN_TOPIC_ID, formId: HIDDEN_TT_FORM_ID }),
        })
      );
      expect(previewHtml).toContain(`Briefing:${HIDDEN_TT_FORM_ID}@${REL_DEMOF}`);
    });

    it('/mocks/[formId] returns identical 404 and leak-free metadata on closed/unknown forms, and passes releaseId when open', async () => {
      hoisted.currentLearner = ordinaryLearner;
      hoisted.getMockExamBriefingForLearner.mockImplementation(
        async (_db: unknown, _lid: string, formId: string, opts?: { releaseId?: string }) => ({
          formId,
          stableFormId: formId,
          displayOrder: 1,
          title: `Mock:${formId}@${opts?.releaseId ?? 'none'}`,
        })
      );

      await expect(
        MockExamBriefingPage({ params: Promise.resolve({ formId: HIDDEN_MOCK_FORM_ID }) })
      ).rejects.toBeInstanceOf(NotFoundSignal);
      await expect(
        MockExamBriefingPage({ params: Promise.resolve({ formId: 'ccarp-mock-1' }) })
      ).rejects.toBeInstanceOf(NotFoundSignal);
      expect(hoisted.getMockExamBriefingForLearner).not.toHaveBeenCalled();

      expect(
        await generateMockBriefingMetadata({
          params: Promise.resolve({ formId: HIDDEN_MOCK_FORM_ID }),
        })
      ).toEqual({ title: 'Mock exam' });

      const ccarfHtml = renderToStaticMarkup(
        await MockExamBriefingPage({
          params: Promise.resolve({ formId: 'mock-exam-1' }),
        })
      );
      expect(ccarfHtml).toContain(`Mock:mock-exam-1@${REL_CCARF}`);

      hoisted.currentLearner = previewLearner;
      const previewHtml = renderToStaticMarkup(
        await MockExamBriefingPage({
          params: Promise.resolve({ formId: HIDDEN_MOCK_FORM_ID }),
        })
      );
      expect(previewHtml).toContain(`Mock:${HIDDEN_MOCK_FORM_ID}@${REL_DEMOF}`);
    });
  });

  describe('Mid-test hiding on /attempts/[attemptId], /results, and /debrief', () => {
    it('/attempts/[attemptId] keeps hidden-course attempts open for owner with returnUrl=/course, redirects hidden abandoned attempts to /course, and 404s non-owners', async () => {
      // Owner of hidden in_progress mock attempt -> renders runner with returnUrl=/course
      hoisted.currentLearner = ordinaryLearner;
      hoisted.getAttemptForLearner.mockResolvedValue({
        attemptId: 'att_hidden_inprog',
        learnerId: ordinaryLearner.learnerId,
        formId: HIDDEN_MOCK_FORM_ID,
        formKind: 'mock_exam',
        topicId: null,
        title: 'Demo mock 1',
        description: '',
        pinnedContentReleaseId: REL_DEMOF,
        status: 'in_progress',
        startedAt: '2026-12-28T10:00:00.000Z',
        expiresAt: null,
        submittedAt: null,
        abandonedAt: null,
        questionCount: 1,
        answeredCount: 0,
        flaggedCount: 0,
        returnUrl: `/mocks/${HIDDEN_MOCK_FORM_ID}`,
        resultsUrl: '/attempts/att_hidden_inprog/results',
        items: [],
      });

      const runnerHtml = renderToStaticMarkup(
        await AttemptRunnerPage({ params: Promise.resolve({ attemptId: 'att_hidden_inprog' }) })
      );
      expect(hoisted.getAttemptForLearner).toHaveBeenCalledWith(
        ordinaryLearner.learnerId,
        'att_hidden_inprog',
        { isCourseOpen: false }
      );
      expect(runnerHtml).toContain('data-testid="mock-exam-runner"');
      expect(runnerHtml).toContain('data-return-url="/course"');

      expect(
        await generateAttemptMetadata({
          params: Promise.resolve({ attemptId: 'att_hidden_inprog' }),
        })
      ).toEqual({ title: 'Demo mock 1' });

      // Owner of hidden abandoned attempt -> redirects to /course (not closed topic test URL!)
      hoisted.getAttemptForLearner.mockResolvedValueOnce({
        attemptId: 'att_hidden_abandoned',
        learnerId: ordinaryLearner.learnerId,
        formId: HIDDEN_TT_FORM_ID,
        formKind: 'topic_test',
        topicId: HIDDEN_TOPIC_ID,
        title: 'Demo topic test',
        description: '',
        pinnedContentReleaseId: REL_DEMOF,
        status: 'abandoned',
        startedAt: '2026-12-28T10:00:00.000Z',
        expiresAt: null,
        submittedAt: null,
        abandonedAt: '2026-12-28T10:02:00.000Z',
        questionCount: 0,
        answeredCount: 0,
        flaggedCount: 0,
        returnUrl: `/topics/${HIDDEN_TOPIC_ID}/tests/${HIDDEN_TT_FORM_ID}`,
        resultsUrl: '/attempts/att_hidden_abandoned/results',
        items: [],
      });
      await expect(
        AttemptRunnerPage({ params: Promise.resolve({ attemptId: 'att_hidden_abandoned' }) })
      ).rejects.toMatchObject({ url: '/course' });

      // Owner of open abandoned attempt -> redirects to normal start page returnUrl
      hoisted.getAttemptForLearner.mockResolvedValueOnce({
        attemptId: 'att_open_abandoned',
        learnerId: ordinaryLearner.learnerId,
        formId: 'mock-exam-1',
        formKind: 'mock_exam',
        topicId: null,
        title: 'Mock exam 1',
        description: '',
        pinnedContentReleaseId: REL_CCARF,
        status: 'abandoned',
        startedAt: '2026-12-28T10:00:00.000Z',
        expiresAt: null,
        submittedAt: null,
        abandonedAt: '2026-12-28T10:02:00.000Z',
        questionCount: 0,
        answeredCount: 0,
        flaggedCount: 0,
        returnUrl: '/mocks/mock-exam-1',
        resultsUrl: '/attempts/att_open_abandoned/results',
        items: [],
      });
      await expect(
        AttemptRunnerPage({ params: Promise.resolve({ attemptId: 'att_open_abandoned' }) })
      ).rejects.toMatchObject({ url: '/mocks/mock-exam-1' });

      // Non-owner gets 404 and generic metadata
      hoisted.currentLearner = otherLearner;
      hoisted.getAttemptForLearner.mockResolvedValue(null);
      await expect(
        AttemptRunnerPage({ params: Promise.resolve({ attemptId: 'att_hidden_inprog' }) })
      ).rejects.toBeInstanceOf(NotFoundSignal);
      expect(
        await generateAttemptMetadata({
          params: Promise.resolve({ attemptId: 'att_hidden_inprog' }),
        })
      ).toEqual({ title: 'Assessment' });
    });

    it('/attempts/[attemptId]/results passes visibility options, renders closed-course Results cleanly, redirects hidden abandoned to /course, and 404s non-owners', async () => {
      hoisted.currentLearner = ordinaryLearner;

      // Non-owner / unknown -> resolveAttemptResultsVisibilityOptions returns null -> 404
      hoisted.resolveAttemptResultsVisibilityOptions.mockResolvedValueOnce(null);
      await expect(
        AttemptResultsPage({
          params: Promise.resolve({ attemptId: 'att_non_owner' }),
        })
      ).rejects.toBeInstanceOf(NotFoundSignal);
      expect(hoisted.getAttemptResultsForLearner).not.toHaveBeenCalled();

      // Hidden submitted Topic Test -> passes visibility options & renders closed-course view
      const openLessons = new Set([SHARED_LESSON_ID]);
      hoisted.resolveAttemptResultsVisibilityOptions.mockResolvedValueOnce({
        resolution: { isCourseOpen: false },
        activeReleaseId: REL_DEMOF,
        isCourseOpen: false,
        openLessonIds: openLessons,
      });
      const hiddenTtResults = makeTopicTestResults({
        attemptId: 'att_hidden_submitted_tt',
        isCourseOpen: false,
        returnUrl: '/course',
        topicUrl: null,
        items: [
          makeResultsItem(0, { isCorrect: false, teachingSteps: [makeStep()] }),
          makeResultsItem(1, { isCorrect: false, teachingSteps: [] }),
        ],
      });
      hoisted.getAttemptResultsForLearner.mockResolvedValueOnce({
        ok: true,
        results: hiddenTtResults,
      });
      hoisted.buildTopicTestFixRoundSummaryForAttempt.mockResolvedValueOnce({
        eligible: false,
        steps: [],
        round: null,
      });

      const ttHtml = renderToStaticMarkup(
        await AttemptResultsPage({
          params: Promise.resolve({ attemptId: 'att_hidden_submitted_tt' }),
        })
      );
      expect(hoisted.getAttemptResultsForLearner).toHaveBeenLastCalledWith(
        ordinaryLearner.learnerId,
        'att_hidden_submitted_tt',
        expect.anything(),
        {
          activeReleaseId: REL_DEMOF,
          isCourseOpen: false,
          openLessonIds: openLessons,
        }
      );
      expect(hoisted.buildTopicTestFixRoundSummaryForAttempt).toHaveBeenLastCalledWith(
        expect.anything(),
        {
          learnerId: ordinaryLearner.learnerId,
          results: hiddenTtResults,
          targetReleaseId: REL_DEMOF,
          isCourseOpen: false,
        }
      );
      expect(ttHtml).not.toContain('Retake topic test');
      expect(ttHtml).toContain('Back to course');
      expect(ttHtml).toContain(`href="/lessons/${SHARED_LESSON_ID}?beat=beat_1_loop"`);

      // Hidden submitted Mock Exam -> passes targetReleaseId + isCourseOpen: false to buildMockFixRoundSummaryForAttempt
      hoisted.resolveAttemptResultsVisibilityOptions.mockResolvedValueOnce({
        resolution: { isCourseOpen: false },
        activeReleaseId: REL_DEMOF,
        isCourseOpen: false,
        openLessonIds: openLessons,
      });
      const hiddenMockResults = makeMockResults({
        attemptId: 'att_hidden_submitted_mock',
        isCourseOpen: false,
        returnUrl: '/course',
        topicUrl: null,
        items: [makeResultsItem(0, { isCorrect: false, teachingSteps: [makeStep()] })],
      });
      const hiddenMockMeta = makeMockMeta({ attemptId: 'att_hidden_submitted_mock' });
      hoisted.getAttemptResultsForLearner.mockResolvedValueOnce({
        ok: true,
        results: hiddenMockResults,
      });
      hoisted.getMockResultMetadataForAttempt.mockResolvedValueOnce(hiddenMockMeta);
      hoisted.buildMockFixRoundSummaryForAttempt.mockResolvedValueOnce(null);

      const mockHtml = renderToStaticMarkup(
        await AttemptResultsPage({
          params: Promise.resolve({ attemptId: 'att_hidden_submitted_mock' }),
        })
      );
      expect(hoisted.buildMockFixRoundSummaryForAttempt).toHaveBeenLastCalledWith(
        expect.anything(),
        {
          learnerId: ordinaryLearner.learnerId,
          results: hiddenMockResults,
          mockMeta: hiddenMockMeta,
          targetReleaseId: REL_DEMOF,
          isCourseOpen: false,
        }
      );
      expect(mockHtml).not.toContain('Practice retake');
      expect(mockHtml).not.toContain('Study topic');
      expect(mockHtml).toContain('<span>Mock exam 1</span>');
      expect(mockHtml).toContain(`href="/lessons/${SHARED_LESSON_ID}?beat=beat_1_loop"`);

      // Hidden abandoned attempt on /results -> redirects to /course
      hoisted.resolveAttemptResultsVisibilityOptions.mockResolvedValueOnce({
        resolution: { isCourseOpen: false },
        activeReleaseId: REL_DEMOF,
        isCourseOpen: false,
        openLessonIds: openLessons,
      });
      hoisted.getAttemptResultsForLearner.mockResolvedValueOnce({
        ok: false,
        error: 'attempt_abandoned',
      });
      hoisted.getAttemptForLearner.mockResolvedValueOnce({
        attemptId: 'att_hidden_abandoned',
        returnUrl: `/topics/${HIDDEN_TOPIC_ID}/tests/${HIDDEN_TT_FORM_ID}`,
      });
      await expect(
        AttemptResultsPage({
          params: Promise.resolve({ attemptId: 'att_hidden_abandoned' }),
        })
      ).rejects.toMatchObject({ url: '/course' });
    });

    it('/attempts/[attemptId]/debrief allows hidden submitted attempt for owner, routes hidden abandoned CTA to /course ("Back to course"), and 404s non-owners', async () => {
      // Owner of hidden submitted attempt -> renders DebriefWorkspace
      hoisted.currentLearner = ordinaryLearner;
      hoisted.getAttemptResultsForLearner.mockResolvedValueOnce({
        ok: true,
        results: makeTopicTestResults({ attemptId: 'att_hidden_submitted_tt', isCourseOpen: false }),
      });
      const readyHtml = renderToStaticMarkup(
        await AttemptDebriefPage({
          params: Promise.resolve({ attemptId: 'att_hidden_submitted_tt' }),
          searchParams: Promise.resolve({}),
        })
      );
      expect(readyHtml).toContain('data-testid="debrief-workspace"');
      expect(readyHtml).toContain('att_hidden_submitted_tt');

      // Owner of hidden abandoned attempt -> primary CTA is "Back to course" at /course (no closed topic link)
      hoisted.getAttemptResultsForLearner.mockResolvedValueOnce({
        ok: false,
        error: 'attempt_abandoned',
      });
      hoisted.getAttemptForLearner.mockResolvedValueOnce({
        attemptId: 'att_hidden_abandoned',
        formKind: 'topic_test',
        returnUrl: `/topics/${HIDDEN_TOPIC_ID}/tests/${HIDDEN_TT_FORM_ID}`,
      });
      const hiddenAbandonedHtml = renderToStaticMarkup(
        await AttemptDebriefPage({
          params: Promise.resolve({ attemptId: 'att_hidden_abandoned' }),
          searchParams: Promise.resolve({}),
        })
      );
      expect(hiddenAbandonedHtml).toContain('href="/course"');
      expect(stripHtml(hiddenAbandonedHtml)).toContain('Back to course');
      expect(stripHtml(hiddenAbandonedHtml)).not.toContain('Back to topic test');
      expect(hiddenAbandonedHtml).not.toContain(HIDDEN_TOPIC_ID);

      // Owner of open abandoned mock attempt -> preserves "Back to mock exams" + "Course"
      hoisted.getAttemptResultsForLearner.mockResolvedValueOnce({
        ok: false,
        error: 'attempt_abandoned',
      });
      hoisted.getAttemptForLearner.mockResolvedValueOnce({
        attemptId: 'att_open_abandoned',
        formKind: 'mock_exam',
        returnUrl: '/mocks/mock-exam-1',
      });
      const openAbandonedHtml = renderToStaticMarkup(
        await AttemptDebriefPage({
          params: Promise.resolve({ attemptId: 'att_open_abandoned' }),
          searchParams: Promise.resolve({}),
        })
      );
      expect(openAbandonedHtml).toContain('href="/mocks/mock-exam-1"');
      expect(stripHtml(openAbandonedHtml)).toContain('Back to mock exams');

      // Non-owner -> 404
      hoisted.currentLearner = otherLearner;
      await expect(
        AttemptDebriefPage({
          params: Promise.resolve({ attemptId: 'att_hidden_submitted_tt' }),
          searchParams: Promise.resolve({}),
        })
      ).rejects.toBeInstanceOf(NotFoundSignal);
    });
  });
});

describe('Ticket #206 — Closed-course Results and Debrief UI components', () => {
  describe('TopicTestResultsView', () => {
    it('suppresses Fix Round controls, Retake topic test, and closed topic links when isCourseOpen=false while keeping Back to course and open Shared Lesson item links', () => {
      const sharedStep = makeStep();
      const closedFixSummary: TopicTestFixRoundSummaryDTO = {
        eligible: true,
        steps: [makeCandidateStep()],
        round: {
          roundId: 'frnd_closed_tt',
          status: 'open',
          currentIndex: 0,
          totalSteps: 1,
          currentStep: {
            lessonId: HIDDEN_OWN_LESSON_ID,
            beatId: 'beat_hidden_1',
            stepTitle: 'Hidden own-lesson step',
            lessonTitle: 'Hidden own-lesson',
            href: `/lessons/${HIDDEN_OWN_LESSON_ID}?beat=beat_hidden_1`,
            reviewedAt: null,
          },
          steps: [],
        },
      };

      // Case 1: !isCourseOpen with NO open Shared Lesson steps (all closed own-Lessons stripped)
      const noStepsHtml = renderToStaticMarkup(
        React.createElement(TopicTestResultsView, {
          results: makeTopicTestResults({
            isCourseOpen: false,
            returnUrl: '/course',
            topicUrl: null,
            items: [
              makeResultsItem(0, { isCorrect: false, teachingSteps: [] }),
              makeResultsItem(1, { isCorrect: false, teachingSteps: [] }),
            ],
          }),
          fixRoundSummary: closedFixSummary,
          learnerEmail: 'ordinary@partner.example',
          hasExistingDebrief: false,
        })
      );
      expect(countPrimaryButtons(noStepsHtml)).toBe(1);
      expect(noStepsHtml).not.toContain('Retake topic test');
      expect(noStepsHtml).not.toContain('data-testid="results-retake-link"');
      expect(noStepsHtml).not.toContain(HIDDEN_OWN_LESSON_ID);
      expect(noStepsHtml).not.toContain('Hidden own-lesson step');
      expect(noStepsHtml).toMatch(
        /href="\/course"[^>]*data-testid="results-primary-cta"[^>]*>Back to course<\/a>/
      );

      // Case 2: !isCourseOpen with 0 missed items -> primary CTA itself is "Back to course" at /course
      const perfectHtml = renderToStaticMarkup(
        React.createElement(TopicTestResultsView, {
          results: makeTopicTestResults({
            isCourseOpen: false,
            returnUrl: '/course',
            topicUrl: null,
            accuracyPct: 100,
            correctCount: 3,
            missedCount: 0,
            defaultFilter: 'all',
            items: [
              makeResultsItem(0, {
                isCorrect: true,
                selectedOptionId: 'opt_b',
                selectedDisplayLetter: 'B',
              }),
            ],
          }),
          learnerEmail: 'ordinary@partner.example',
          hasExistingDebrief: false,
        })
      );
      expect(countPrimaryButtons(perfectHtml)).toBe(1);
      expect(perfectHtml).toMatch(
        /href="\/course"[^>]*data-testid="results-primary-cta"[^>]*class="btn-primary[^"]*"[^>]*>Back to course<\/a>/
      );
      expect(perfectHtml).not.toContain('Retake topic test');

      // Case 3: !isCourseOpen with an open-Course Shared Lesson step on a missed item -> keeps Shared Lesson link, suppresses closed Fix Round & Retake
      const sharedStepHtml = renderToStaticMarkup(
        React.createElement(TopicTestResultsView, {
          results: makeTopicTestResults({
            isCourseOpen: false,
            returnUrl: '/course',
            topicUrl: null,
            items: [
              makeResultsItem(0, { isCorrect: false, teachingSteps: [sharedStep] }),
              makeResultsItem(1, { isCorrect: false, teachingSteps: [] }),
            ],
          }),
          fixRoundSummary: closedFixSummary,
          learnerEmail: 'ordinary@partner.example',
          hasExistingDebrief: false,
        })
      );
      expect(countPrimaryButtons(sharedStepHtml)).toBe(1);
      expect(sharedStepHtml).toContain(`href="${sharedStep.href}"`);
      expect(sharedStepHtml).toContain('data-testid="results-review-step-link-0"');
      expect(sharedStepHtml).not.toContain(HIDDEN_OWN_LESSON_ID);
      expect(sharedStepHtml).not.toContain('Retake topic test');
      expect(sharedStepHtml).toMatch(
        /href="\/course"[^>]*data-testid="results-primary-cta"[^>]*>Back to course<\/a>/
      );
    });

    it('preserves legacy "Retake topic test" fallback CTA when topicUrl === null and isCourseOpen is omitted or true', () => {
      const legacyHtml = renderToStaticMarkup(
        React.createElement(TopicTestResultsView, {
          results: makeTopicTestResults({
            // isCourseOpen omitted -> defaults to true
            topicUrl: null,
            returnUrl: '/topics/topic-1-1/tests/tt-1-1',
            accuracyPct: 100,
            correctCount: 3,
            missedCount: 0,
            defaultFilter: 'all',
            items: [
              makeResultsItem(0, {
                isCorrect: true,
                selectedOptionId: 'opt_b',
                selectedDisplayLetter: 'B',
              }),
            ],
          }),
          learnerEmail: 'ordinary@partner.example',
          hasExistingDebrief: false,
        })
      );
      expect(legacyHtml).toMatch(
        /href="\/topics\/topic-1-1\/tests\/tt-1-1"[^>]*data-testid="results-primary-cta"[^>]*>Retake topic test<\/a>/
      );
    });
  });

  describe('MockExamResultsView', () => {
    it('renders plain breadcrumb title, suppresses Practice retake, suppresses active/startable Fix Round controls and Study topic links, and keeps open Shared Lesson links when isCourseOpen=false', () => {
      const sharedStep = makeStep();
      const closedStep = makeCandidateStep();
      const baseClosedResults = makeMockResults({
        isCourseOpen: false,
        returnUrl: '/course',
        topicUrl: null,
        items: [
          makeResultsItem(0, { isCorrect: false, teachingSteps: [sharedStep] }),
          makeResultsItem(1, { isCorrect: false, teachingSteps: [] }),
        ],
      });
      const mockMeta = makeMockMeta();

      // 1. Unstarted Fix Round -> suppressed (no "Start with the first one", no step rows, no "Study topic")
      const unstartedFix: MockFixRoundSummaryDTO = {
        steps: [closedStep],
        coveredMistakeCount: 2,
        totalMistakeCount: 2,
        round: null,
        suggestedNextAction: {
          kind: 'mock_exam',
          label: 'Open mock exam 2',
          href: '/mocks/demof-mock-2',
        },
      };
      const unstartedHtml = renderToStaticMarkup(
        React.createElement(MockExamResultsView, {
          results: baseClosedResults,
          mockMeta,
          fixRoundSummary: unstartedFix,
          learnerEmail: 'ordinary@partner.example',
          hasExistingDebrief: false,
        })
      );
      expect(countPrimaryButtons(unstartedHtml)).toBe(1);
      // Breadcrumb renders mock title as plain text <span>, NOT a link to returnUrl
      expect(unstartedHtml).toContain('<span>Mock exam 1</span>');
      expect(unstartedHtml).not.toMatch(/<a[^>]*>Mock exam 1<\/a>/);
      expect(unstartedHtml).not.toContain('Practice retake');
      expect(unstartedHtml).not.toContain('data-testid="results-practice-retake-link"');
      expect(unstartedHtml).not.toContain('Start with the first one');
      expect(unstartedHtml).not.toContain('Go on');
      expect(unstartedHtml).not.toContain('data-testid="mock-results-fix-step-row-0"');
      expect(unstartedHtml).not.toContain('Study topic');
      expect(unstartedHtml).not.toContain(`/topics/${HIDDEN_TOPIC_ID}`);
      expect(unstartedHtml).toContain('Back to course');
      expect(unstartedHtml).toContain(`href="${sharedStep.href}"`);

      // 2. Open Fix Round -> suppressed (no "Go on", no closed step rows, no "Study topic")
      const openFix: MockFixRoundSummaryDTO = {
        ...unstartedFix,
        round: {
          roundId: 'frnd_mock_open',
          status: 'open',
          currentIndex: 0,
          totalSteps: 1,
          currentStep: {
            lessonId: HIDDEN_OWN_LESSON_ID,
            beatId: 'beat_hidden_1',
            stepTitle: closedStep.stepTitle,
            lessonTitle: closedStep.lessonTitle,
            href: closedStep.href,
            reviewedAt: null,
          },
          steps: [],
        },
      };
      const openHtml = renderToStaticMarkup(
        React.createElement(MockExamResultsView, {
          results: baseClosedResults,
          mockMeta,
          fixRoundSummary: openFix,
          learnerEmail: 'ordinary@partner.example',
          hasExistingDebrief: false,
        })
      );
      expect(openHtml).not.toContain('Go on');
      expect(openHtml).not.toContain('data-testid="mock-results-fix-step-row-0"');
      expect(openHtml).not.toContain('Study topic');

      // 3. Completed Fix Round -> keeps "Back to course" at /course without closed step rows or next-mock link
      const completedFix: MockFixRoundSummaryDTO = {
        ...unstartedFix,
        round: {
          roundId: 'frnd_mock_done',
          status: 'completed',
          currentIndex: 1,
          totalSteps: 2,
          currentStep: null,
          steps: [],
        },
      };
      const completedHtml = renderToStaticMarkup(
        React.createElement(MockExamResultsView, {
          results: baseClosedResults,
          mockMeta,
          fixRoundSummary: completedFix,
          learnerEmail: 'ordinary@partner.example',
          hasExistingDebrief: false,
        })
      );
      expect(completedHtml).toContain('2 of 2 steps reviewed');
      expect(completedHtml).not.toContain('data-testid="mock-results-fix-step-row-0"');
      expect(completedHtml).not.toContain('Open Step');
      expect(completedHtml).not.toContain('demof-mock-2');
      expect(completedHtml).not.toContain('Study topic');
      expect(completedHtml).toMatch(
        /href="\/course"[^>]*data-testid="mock-results-fix-round-cta"[^>]*>Back to course<\/a>/
      );

      // 4. Omitted fixRoundSummary (non-fix-round raised flags branch) -> suppresses "Study topic"
      const fallbackHtml = renderToStaticMarkup(
        React.createElement(MockExamResultsView, {
          results: baseClosedResults,
          mockMeta,
          fixRoundSummary: null,
          learnerEmail: 'ordinary@partner.example',
          hasExistingDebrief: false,
        })
      );
      expect(fallbackHtml).toContain('data-testid="raised-flag-1.1"');
      expect(fallbackHtml).not.toContain('Study topic');
      expect(fallbackHtml).not.toContain(`/topics/${HIDDEN_TOPIC_ID}`);

      // 5. Verify BOTH "Study topic" branches inside MockExamResultsView (the expanded
      //    "Show all objectives" branch inside the Fix Round panel AND the non-fix-round branch)
      //    are gated by isCourseOpen.
      const mockViewSrc = fs.readFileSync(
        path.resolve(process.cwd(), 'src/components/results/MockExamResultsView.tsx'),
        'utf8'
      );
      const studyTopicMatches = mockViewSrc.match(/Study topic/g) ?? [];
      expect(studyTopicMatches).toHaveLength(2);
      const guardedStudyTopicMatches =
        mockViewSrc.match(/\{isCourseOpen && \(\s*<Link[\s\S]*?Study topic[\s\S]*?<\/Link>\s*\)\}/g) ?? [];
      expect(guardedStudyTopicMatches).toHaveLength(2);
    });
  });

  describe('MockTriagePanel', () => {
    it('hides Study topic links cleanly when topicHref is null on reviewSuggestionsRaised and topGapCluster', () => {
      const chips: DebriefSummaryItemChipDTO[] = [
        {
          itemPosition: 0,
          questionNumber: 1,
          itemId: 'item_0',
          primaryTaskStatementId: '1.1',
          selectedDisplayLetter: 'A',
          correctDisplayLetter: 'B',
          isCorrect: false,
          isUnanswered: false,
          flagged: false,
          stemPreview: 'Preview',
        },
      ];
      const closedSummary: DebriefMockSummaryDTO = {
        stableFormId: HIDDEN_MOCK_FORM_ID,
        attemptKind: 'first_attempt',
        isFirstAttempt: true,
        isPractice: false,
        autoSubmittedOnExpiry: false,
        domainBreakdown: [],
        scenarioBreakdown: [],
        reviewSuggestionsRaised: [
          {
            taskStatementId: '1.1',
            title: 'Design agent loops',
            topicId: HIDDEN_TOPIC_ID,
            topicTitle: 'Demo topic 1',
            topicHref: null,
            domainId: 'demof-d1',
            correct: 1,
            total: 3,
            accuracyPct: 33.3,
            action: 'raised',
          },
        ],
        reviewSuggestionsCleared: [],
        topGapCluster: {
          label: 'Agent Loops',
          summary: 'Missed 2 of 3 questions.',
          primaryDomainId: 'demof-d1',
          primaryDomainCode: 'D1',
          primaryDomainTitle: 'Domain 1',
          missedInCluster: 2,
          totalInCluster: 3,
          taskStatements: [
            {
              taskStatementId: '1.1',
              title: 'Design agent loops',
              domainId: 'demof-d1',
              domainCode: 'D1',
              topicId: HIDDEN_TOPIC_ID,
              topicHref: null,
              correct: 1,
              total: 3,
              missed: 2,
              accuracyPct: 33.3,
            },
          ],
          itemPositions: [0],
        },
        preloadedItemPositions: [0],
        lazyLoadAvailableCount: 0,
      };

      const closedHtml = renderToStaticMarkup(
        React.createElement(MockTriagePanel, {
          mockSummary: closedSummary,
          allChips: chips,
          onJumpToItem: () => {},
          onAskScenarioMisses: () => {},
        })
      );
      expect(closedHtml).toContain('data-testid="debrief-raised-flag-1.1"');
      expect(closedHtml).not.toContain('data-testid="debrief-raised-flag-link-1.1"');
      expect(closedHtml).not.toContain('Study topic');

      // When topicHref is present (open course), Study topic links render normally
      const openSummary: DebriefMockSummaryDTO = {
        ...closedSummary,
        reviewSuggestionsRaised: [
          {
            ...closedSummary.reviewSuggestionsRaised[0],
            topicHref: '/topics/topic-1-1',
          },
        ],
        topGapCluster: closedSummary.topGapCluster
          ? {
              ...closedSummary.topGapCluster,
              taskStatements: [
                {
                  ...closedSummary.topGapCluster.taskStatements[0],
                  topicHref: '/topics/topic-1-1',
                },
              ],
            }
          : null,
      };
      const openHtml = renderToStaticMarkup(
        React.createElement(MockTriagePanel, {
          mockSummary: openSummary,
          allChips: chips,
          onJumpToItem: () => {},
          onAskScenarioMisses: () => {},
        })
      );
      expect(openHtml).toContain('data-testid="debrief-raised-flag-link-1.1"');
      expect(openHtml).toContain('href="/topics/topic-1-1"');
      expect(openHtml).toContain('Study topic');
    });
  });
});
