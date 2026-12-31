import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';

const mockedRouter = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/course',
  useRouter: () => mockedRouter,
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

import {
  CourseHomeView,
  resolveOpenExamDomainId,
} from '@/components/course/CourseHomeView';
import { CourseOverviewView } from '@/components/course/CourseOverviewView';
import type { ActiveFixRoundDTO } from '@/lib/assessments/types';
import { loadContentRelease } from '@/lib/content/loader';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import {
  getCourseHomeForLearner,
  resolveCourseHomePrimaryAction,
  type ActiveAttemptInput,
  type CourseHomeDTO,
  type CourseHomeExamDomainDTO,
  type CourseHomeMockExamDTO,
  type InProgressLessonRecencyEntry,
} from '@/lib/course/home-service';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, getDbPool } from '@/lib/db/pool';
import { createNotStartedMastery } from '@/lib/mastery/types';
import {
  recordLessonQuizMiss,
  skipRecallForToday,
} from '@/lib/recall/service';
import type { RecallCourseHomeSummaryDTO } from '@/lib/recall/types';
import {
  createFixedClock,
  resetAllTestAdapters,
  setServerClock,
} from '@/lib/testing/adapters';
import {
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from '../helpers/pg-test-db';

const LOOK_LOCK_DIR = path.resolve(process.cwd(), 'content/fixtures/look-lock');

function makeDomains(): CourseHomeExamDomainDTO[] {
  const mastered = {
    ...createNotStartedMastery(),
    band: 'mastered' as const,
    bandLabel: 'Mastered',
    coveredSlots: 5,
    totalSlots: 5,
    correctSlots: 5,
    accuracyPct: 100,
  };
  return [
    {
      domainId: 'd1',
      code: 'D1',
      title: 'Agentic Architecture',
      plainLine: 'Build reliable agent loops',
      weightPercent: 27,
      displayOrder: 1,
      taskStatementRange: '1.1–1.7',
      plannedTopicCount: 1,
      hasPublishedContent: true,
      totalLessons: 2,
      completedLessons: 1,
      inProgressLessons: 0,
      mastery: createNotStartedMastery(),
      openReviewFlagCount: 0,
      openReviewFlags: [],
      topics: [
        {
          topicId: 'topic-1-1',
          domainId: 'd1',
          title: 'How agents loop',
          summary: 'Loop mechanics',
          displayOrder: 1,
          taskStatementIds: ['1.1'],
          totalLessons: 2,
          completedLessons: 1,
          inProgressLessons: 0,
          notStartedLessons: 1,
          topicTestCount: 1,
          hasSplitTopicTests: false,
          href: '/topics/topic-1-1',
          unlocked: true,
          mastery: createNotStartedMastery(),
          openReviewFlags: [],
          lessons: [
            {
              lessonId: 'topic-1-1-lesson-1',
              title: 'Loop Basics',
              slug: 'loop-basics',
              displayOrder: 1,
              isLab: false,
              status: 'completed',
              href: '/lessons/topic-1-1-lesson-1',
              unlocked: true,
            },
            {
              lessonId: 'topic-1-1-lesson-2',
              title: 'Stop Reasons',
              slug: 'stop-reasons',
              displayOrder: 2,
              isLab: false,
              status: 'not_started',
              href: '/lessons/topic-1-1-lesson-2',
              unlocked: true,
            },
          ],
          topicTests: [
            {
              formId: 'tt-1-1-end',
              stableFormId: 'tt-1-1-end',
              title: 'Topic 1.1 Test',
              formRole: 'end_of_topic',
              displayOrder: 1,
              itemCount: 5,
              href: '/topics/topic-1-1/tests/tt-1-1-end',
              unlocked: true,
              completed: false,
            },
          ],
        },
      ],
    },
    {
      domainId: 'd2',
      code: 'D2',
      title: 'Tool Design & MCP',
      plainLine: 'Design crisp tools',
      weightPercent: 18,
      displayOrder: 2,
      taskStatementRange: '2.1–2.5',
      plannedTopicCount: 1,
      hasPublishedContent: true,
      totalLessons: 1,
      completedLessons: 0,
      inProgressLessons: 0,
      mastery: createNotStartedMastery(),
      openReviewFlagCount: 0,
      openReviewFlags: [],
      topics: [
        {
          topicId: 'topic-2-1',
          domainId: 'd2',
          title: 'Tool contracts',
          summary: 'Schemas and errors',
          displayOrder: 1,
          taskStatementIds: ['2.1'],
          totalLessons: 1,
          completedLessons: 0,
          inProgressLessons: 0,
          notStartedLessons: 1,
          topicTestCount: 0,
          hasSplitTopicTests: false,
          href: '/topics/topic-2-1',
          unlocked: true,
          mastery: createNotStartedMastery(),
          openReviewFlags: [],
          lessons: [
            {
              lessonId: 'topic-2-1-lesson-1',
              title: 'Writing Good Tools',
              slug: 'writing-good-tools',
              displayOrder: 1,
              isLab: false,
              status: 'not_started',
              href: '/lessons/topic-2-1-lesson-1',
              unlocked: true,
            },
          ],
          topicTests: [],
        },
      ],
    },
    {
      domainId: 'd3',
      code: 'D3',
      title: 'Claude Code',
      plainLine: 'Rules and workflows',
      weightPercent: 20,
      displayOrder: 3,
      taskStatementRange: '3.1–3.4',
      plannedTopicCount: 0,
      hasPublishedContent: false,
      totalLessons: 0,
      completedLessons: 0,
      inProgressLessons: 0,
      mastery: mastered,
      openReviewFlagCount: 0,
      openReviewFlags: [],
      topics: [],
    },
  ];
}

function makeMockExams(): CourseHomeMockExamDTO[] {
  return [
    {
      formId: 'mock-1',
      stableFormId: 'mock-1',
      title: 'Mock Exam 1',
      timeLimitSeconds: 7200,
      scenarioCount: 4,
      itemCount: 60,
      displayOrder: 1,
      description: 'Full mock exam',
      isPublished: true,
      unlocked: true,
      href: '/mocks/mock-1',
      isActiveAttempt: false,
      activeAttemptId: null,
      firstAttemptScore: null,
      practiceCount: 0,
    },
  ];
}

const ACTIVE_ATTEMPT: ActiveAttemptInput = {
  attemptId: 'att_running_1',
  formId: 'tt-1-1-end',
  formKind: 'topic_test',
  topicId: 'topic-1-1',
  title: 'Topic 1.1 Test',
};

const ACTIVE_FIX_ROUND: ActiveFixRoundDTO = {
  roundId: 'fr_active_1',
  sourceAttemptId: 'att_prev_1',
  sourceKind: 'topic_test',
  currentIndex: 0,
  totalSteps: 2,
  steps: [
    {
      lessonId: 'topic-1-1-lesson-1',
      beatId: 'beat_1_route_flow',
      stepTitle: 'Route flow',
      lessonTitle: 'Loop Basics',
      href: '/lessons/topic-1-1-lesson-1?beat=beat_1_route_flow',
      reviewedAt: null,
    },
    {
      lessonId: 'topic-1-1-lesson-2',
      beatId: 'beat_1_stop',
      stepTitle: 'Stop checks',
      lessonTitle: 'Stop Reasons',
      href: '/lessons/topic-1-1-lesson-2?beat=beat_1_stop',
      reviewedAt: null,
    },
  ],
  currentStep: {
    lessonId: 'topic-1-1-lesson-1',
    beatId: 'beat_1_route_flow',
    stepTitle: 'Route flow',
    lessonTitle: 'Loop Basics',
    href: '/lessons/topic-1-1-lesson-1?beat=beat_1_route_flow',
    reviewedAt: null,
  },
};

const WORKED_TODAY_LESSON: InProgressLessonRecencyEntry = {
  lessonId: 'topic-2-1-lesson-1',
  topicId: 'topic-2-1',
  title: 'Writing Good Tools',
  updatedAt: '2026-06-10T12:00:00.000Z',
  lastWorkedAt: '2026-06-10T12:00:00.000Z',
};

const WORKED_YESTERDAY_LESSON: InProgressLessonRecencyEntry = {
  lessonId: 'topic-1-1-lesson-2',
  topicId: 'topic-1-1',
  title: 'Stop Reasons',
  updatedAt: '2026-06-09T18:00:00.000Z',
  lastWorkedAt: '2026-06-09T18:00:00.000Z',
};

const LEGACY_NULL_WORKED_LESSON: InProgressLessonRecencyEntry = {
  lessonId: 'topic-1-1-lesson-2',
  topicId: 'topic-1-1',
  title: 'Stop Reasons',
  updatedAt: '2026-06-10T13:00:00.000Z',
  lastWorkedAt: null,
};

const RECALL_DUE_3: RecallCourseHomeSummaryDTO = {
  dueCount: 3,
  remainingCount: 3,
  skippedToday: false,
  completedToday: false,
};

describe('Course Home recall priority order and copy (#184)', () => {
  it('resolves all 16 boolean combinations of { activeAttempt, activeFixRound, lessonWorkedToday, recallDue } correctly', () => {
    const domains = makeDomains();
    const mocks = makeMockExams();

    for (let mask = 0; mask < 16; mask += 1) {
      const hasAttempt = Boolean(mask & 8);
      const hasFixRound = Boolean(mask & 4);
      const hasWorkedToday = Boolean(mask & 2);
      const hasRecallDue = Boolean(mask & 1);

      const action = resolveCourseHomePrimaryAction({
        examDomains: domains,
        mockExams: mocks,
        inProgressLessonsByRecency: hasWorkedToday ? [WORKED_TODAY_LESSON] : [],
        activeAttempt: hasAttempt ? ACTIVE_ATTEMPT : null,
        activeFixRound: hasFixRound ? ACTIVE_FIX_ROUND : null,
        recallSummary: hasRecallDue ? RECALL_DUE_3 : null,
        todayLocalDate: '2026-06-10',
      });

      const expectedKind = hasAttempt
        ? 'resume_attempt'
        : hasFixRound
          ? 'fix_round'
          : hasWorkedToday
            ? 'continue_lesson'
            : hasRecallDue
              ? 'recall_questions'
              : 'next_lesson';

      expect(action.kind, `mask=${mask.toString(2).padStart(4, '0')}`).toBe(expectedKind);
    }
  });

  it('places older unfinished Lessons and null lastWorkedAt behind recall questions, and restores them when skipped/completed', () => {
    const domains = makeDomains();
    const mocks = makeMockExams();

    for (const older of [WORKED_YESTERDAY_LESSON, LEGACY_NULL_WORKED_LESSON]) {
      const withRecall = resolveCourseHomePrimaryAction({
        examDomains: domains,
        mockExams: mocks,
        inProgressLessonsByRecency: [older],
        recallSummary: RECALL_DUE_3,
        todayLocalDate: '2026-06-10',
      });
      expect(withRecall.kind).toBe('recall_questions');
      expect(withRecall.lessonId).toBe(older.lessonId);
      expect(withRecall.topicId).toBe(older.topicId);
      expect(withRecall.listNextStep).toEqual({ kind: 'lesson', id: older.lessonId });

      const skipped = resolveCourseHomePrimaryAction({
        examDomains: domains,
        mockExams: mocks,
        inProgressLessonsByRecency: [older],
        recallSummary: { ...RECALL_DUE_3, skippedToday: true },
        todayLocalDate: '2026-06-10',
      });
      expect(skipped.kind).toBe('continue_lesson');
      expect(skipped.lessonId).toBe(older.lessonId);

      const completed = resolveCourseHomePrimaryAction({
        examDomains: domains,
        mockExams: mocks,
        inProgressLessonsByRecency: [older],
        recallSummary: { ...RECALL_DUE_3, remainingCount: 0, completedToday: true },
        todayLocalDate: '2026-06-10',
      });
      expect(completed.kind).toBe('continue_lesson');
      expect(completed.lessonId).toBe(older.lessonId);
    }

    // Worked-today beats older Lesson with newer updatedAt
    const workedTodayBeatsOlder = resolveCourseHomePrimaryAction({
      examDomains: domains,
      mockExams: mocks,
      inProgressLessonsByRecency: [LEGACY_NULL_WORKED_LESSON, WORKED_TODAY_LESSON],
      recallSummary: RECALL_DUE_3,
      todayLocalDate: '2026-06-10',
    });
    expect(workedTodayBeatsOlder.kind).toBe('continue_lesson');
    expect(workedTodayBeatsOlder.lessonId).toBe(WORKED_TODAY_LESSON.lessonId);
  });

  it('uses exact singular, plural, and mid-session remaining copy and mirrors About the exam CTA', () => {
    const domains = makeDomains();
    const mocks = makeMockExams();

    const one = resolveCourseHomePrimaryAction({
      examDomains: domains,
      mockExams: mocks,
      inProgressLessonsByRecency: [],
      recallSummary: {
        dueCount: 1,
        remainingCount: 1,
        skippedToday: false,
        completedToday: false,
      },
      todayLocalDate: '2026-06-10',
    });
    expect(one.label).toBe('Worth another look');
    expect(one.headline).toBe('1 question from an earlier lesson');
    expect(one.description).toBe('The same ideas in new cases');
    expect(one.ctaLabel).toBe('Answer 1 question');
    expect(one.ctaHref).toBe('/questions');

    const three = resolveCourseHomePrimaryAction({
      examDomains: domains,
      mockExams: mocks,
      inProgressLessonsByRecency: [],
      recallSummary: RECALL_DUE_3,
      todayLocalDate: '2026-06-10',
    });
    expect(three.headline).toBe('3 questions from earlier lessons');
    expect(three.ctaLabel).toBe('Answer 3 questions');

    const midSession = resolveCourseHomePrimaryAction({
      examDomains: domains,
      mockExams: mocks,
      inProgressLessonsByRecency: [],
      recallSummary: {
        dueCount: 3,
        remainingCount: 2,
        skippedToday: false,
        completedToday: false,
      },
      todayLocalDate: '2026-06-10',
    });
    expect(midSession.headline).toBe('2 questions from earlier lessons');
    expect(midSession.ctaLabel).toBe('Answer 2 questions');

    const dto: CourseHomeDTO = {
      learnerId: 'lrn_1',
      contentReleaseId: 'rel_1',
      serverNow: '2026-06-10T12:00:00.000Z',
      activeAttempt: null,
      course: {
        courseId: 'ccar-f',
        title: 'CCAR-F',
        examCode: 'CCAR-F',
        examGuideVersion: '1.2',
        summary: 'Prep course',
      },
      primaryAction: three,
      openReviewFlags: [],
      examDomains: domains,
      mockExams: mocks,
      totals: {
        publishedTopics: 2,
        publishedLessons: 3,
        completedLessons: 1,
        inProgressLessons: 0,
      },
    };
    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, { data: dto, learnerEmail: 'a@example.com' })
    );
    expect(html).toContain('Worth another look');
    expect(html).toContain('3 questions from earlier lessons');
    expect(html).toContain('The same ideas in new cases');
    expect(html).toContain('Answer 3 questions');
    expect(html).toContain('Skip today');
    expect(html).toContain('data-testid="course-skip-recall-today"');
    expect(html).toContain('action-row');

    const overviewHtml = renderToStaticMarkup(
      React.createElement(CourseOverviewView, {
        isAuthenticated: true,
        learnerEmail: 'a@example.com',
        primaryAction: {
          href: three.ctaHref,
          ctaLabel: three.ctaLabel,
          headline: three.headline,
        },
      })
    );
    expect(overviewHtml).toContain('Answer 3 questions');
    expect(overviewHtml).toContain('href="/questions"');
  });

  it('preserves open Exam Domain and listNextStep identically across fallback kinds', () => {
    const mocks = makeMockExams();

    // Case 1: next_lesson
    const dNextLesson = makeDomains();
    const withoutNext = resolveCourseHomePrimaryAction({
      examDomains: dNextLesson,
      mockExams: mocks,
      inProgressLessonsByRecency: [],
      todayLocalDate: '2026-06-10',
    });
    const withNext = resolveCourseHomePrimaryAction({
      examDomains: dNextLesson,
      mockExams: mocks,
      inProgressLessonsByRecency: [],
      recallSummary: RECALL_DUE_3,
      todayLocalDate: '2026-06-10',
    });
    expect(resolveOpenExamDomainId({ examDomains: dNextLesson, primaryAction: withNext, activeAttempt: null })).toBe(
      resolveOpenExamDomainId({ examDomains: dNextLesson, primaryAction: withoutNext, activeAttempt: null })
    );
    expect(withNext.listNextStep).toEqual({ kind: 'lesson', id: withoutNext.lessonId! });

    // Case 2: take_topic_test
    const dTopicTest = makeDomains();
    dTopicTest[0].topics[0].lessons[1].status = 'completed';
    dTopicTest[0].completedLessons = 2;
    const withoutTest = resolveCourseHomePrimaryAction({
      examDomains: dTopicTest,
      mockExams: mocks,
      inProgressLessonsByRecency: [],
      todayLocalDate: '2026-06-10',
    });
    expect(withoutTest.kind).toBe('take_topic_test');
    const withTest = resolveCourseHomePrimaryAction({
      examDomains: dTopicTest,
      mockExams: mocks,
      inProgressLessonsByRecency: [],
      recallSummary: RECALL_DUE_3,
      todayLocalDate: '2026-06-10',
    });
    expect(resolveOpenExamDomainId({ examDomains: dTopicTest, primaryAction: withTest, activeAttempt: null })).toBe(
      resolveOpenExamDomainId({ examDomains: dTopicTest, primaryAction: withoutTest, activeAttempt: null })
    );
    expect(withTest.listNextStep).toEqual({ kind: 'topic_test', id: withoutTest.formId! });

    // Case 3: take_mock_exam (all domains mastered, all lessons & tests done)
    const dMock = makeDomains();
    dMock[0].topics[0].lessons[1].status = 'completed';
    dMock[0].topics[0].topicTests[0].completed = true;
    dMock[0].completedLessons = 2;
    dMock[0].mastery = { ...dMock[0].mastery, band: 'mastered', bandLabel: 'Mastered' };
    dMock[1].topics[0].lessons[0].status = 'completed';
    dMock[1].completedLessons = 1;
    dMock[1].mastery = { ...dMock[1].mastery, band: 'mastered', bandLabel: 'Mastered' };
    const withoutMock = resolveCourseHomePrimaryAction({
      examDomains: dMock,
      mockExams: mocks,
      inProgressLessonsByRecency: [],
      todayLocalDate: '2026-06-10',
    });
    expect(withoutMock.kind).toBe('take_mock_exam');
    const withMock = resolveCourseHomePrimaryAction({
      examDomains: dMock,
      mockExams: mocks,
      inProgressLessonsByRecency: [],
      recallSummary: RECALL_DUE_3,
      todayLocalDate: '2026-06-10',
    });
    expect(resolveOpenExamDomainId({ examDomains: dMock, primaryAction: withMock, activeAttempt: null })).toBeNull();
    expect(withMock.listNextStep).toBeNull();
  });
});

describe('Course Home recall DB integration (#184)', () => {
  let db: IsolatedTestDatabase;
  let tempDir: string;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    INTROSPECT_TEST_ADAPTERS: process.env.INTROSPECT_TEST_ADAPTERS,
  };

  beforeAll(async () => {
    process.env.INTROSPECT_TEST_ADAPTERS = '1';
    db = await createIsolatedTestDatabase('course_recall_priority');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await runMigrations({ connectionString: db.connectionString });

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'introspect-course-recall-'));
    fs.cpSync(LOOK_LOCK_DIR, tempDir, { recursive: true });
    const twin = {
      asset_id: 'asset_ch_d1_q1_twin',
      lesson_id: 'topic-1-1-lesson-1',
      widget_kind: 'concept_check',
      title: 'Twin 1',
      check_id: 'chk_ch_d1_q1_twin',
      check_kind: 'single_choice',
      covers_beat_id: 'beat_1_route_flow',
      twin_of_asset_id: 'asset_ll_d1_quiz_1',
      task_statement_ids: ['1.1'],
      source_refs: [{ ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' }],
      tutor_notes: 'Twin note',
      prompt_markdown: 'In a delivery route loop, which signal requests a lookup tool?',
      options: [
        { option_id: 'opt_chd1q1c2k7m1', label: 'The structured stop_reason field', detail: 'Contract.' },
        { option_id: 'opt_chd1q1d3v8n2', label: 'A word inside prose text', detail: 'Fragile.' },
        { option_id: 'opt_chd1q1d4x9p3', label: 'Skipping error handling', detail: 'Unsafe.' },
        { option_id: 'opt_chd1q1d5w2q4', label: 'Wiping turn history', detail: 'Lossy.' },
      ],
      server_only: {
        correct_option_ids: ['opt_chd1q1c2k7m1'],
        per_option_rationales: {
          opt_chd1q1c2k7m1: 'Use the structured stop_reason field.',
          opt_chd1q1d3v8n2: 'Prose wording varies.',
          opt_chd1q1d4x9p3: 'Handle errors explicitly.',
          opt_chd1q1d5w2q4: 'Preserve history.',
        },
        explanation_summary: 'Use stop_reason directly.',
        grading_source_refs: [{ ref_type: 'doc_slug', ref_value: 'agent-sdk/agent-loop', scope_constraint: 'standard' }],
      },
    };
    const manifestPath = path.join(tempDir, 'release-manifest.yaml');
    const manifest = YAML.parse(fs.readFileSync(manifestPath, 'utf8')) as { widget_assets: string[]; version_label: string };
    manifest.widget_assets = manifest.widget_assets.filter((relPath) => {
      const abs = path.join(tempDir, relPath);
      if (!fs.existsSync(abs)) return false;
      const raw = YAML.parse(fs.readFileSync(abs, 'utf8')) as { twin_of_asset_id?: string };
      if (raw?.twin_of_asset_id) {
        fs.unlinkSync(abs);
        return false;
      }
      return true;
    });
    fs.writeFileSync(path.join(tempDir, 'assets/asset_ch_d1_q1_twin.yaml'), YAML.stringify(twin), 'utf8');
    manifest.version_label = 'course-recall-test';
    manifest.widget_assets.push('assets/asset_ch_d1_q1_twin.yaml');
    fs.writeFileSync(manifestPath, YAML.stringify(manifest), 'utf8');

    const bundle = await loadContentRelease({ dir: tempDir, requireApprovals: false });
    const approvalsPath = path.join(tempDir, 'approvals.yaml');
    const approvals = YAML.parse(fs.readFileSync(approvalsPath, 'utf8')) as {
      approvals: Array<{ target_type: string; target_id: string; content_sha256: string }>;
    };
    for (const lesson of bundle.lessons) {
      const entry = approvals.approvals.find(
        (a) => a.target_type === 'lesson' && a.target_id === lesson.lesson.lesson_id
      );
      if (entry) entry.content_sha256 = lesson.contentSha256;
    }
    fs.writeFileSync(approvalsPath, YAML.stringify(approvals), 'utf8');

    await publishRelease({
      dir: tempDir,
      releaseId: 'rel-course-recall-v1',
      namespace: 'ns-course-recall',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
    await activateRelease({
      releaseId: 'rel-course-recall-v1',
      namespace: 'ns-course-recall',
      actor: 'test',
      databaseUrl: db.connectionString,
    });
  });

  afterEach(async () => {
    resetAllTestAdapters();
    clearImmutableReleaseCachesForTests(await getDbPool());
  });

  afterAll(async () => {
    resetAllTestAdapters();
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    process.env.INTROSPECT_TEST_ADAPTERS = prevEnv.INTROSPECT_TEST_ADAPTERS;
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
    await db.drop();
  });

  it('shows recall_questions on Day 2, hides after Skip today, and brings it back on Day 3', async () => {
    const learner = await upsertLearnerByWorkOsUserId('wos_course_skip', 'course-skip@example.com');
    const clock = createFixedClock('2026-06-01T14:00:00.000Z');
    setServerClock(clock);

    await recordLessonQuizMiss({
      learnerId: learner.id,
      lessonId: 'topic-1-1-lesson-1',
      beatId: 'beat_1_route_flow',
      quizAssetId: 'asset_ll_d1_quiz_1',
      now: clock.now(),
    });

    const pool = await getDbPool();
    // Day 1: nothing due
    const day1 = await getCourseHomeForLearner(pool, learner.id);
    expect(day1.primaryAction.kind).toBe('start_lesson');

    // Day 2: recall_questions due
    clock.set('2026-06-02T14:00:00.000Z');
    const day2 = await getCourseHomeForLearner(pool, learner.id);
    expect(day2.primaryAction.kind).toBe('recall_questions');
    expect(day2.primaryAction.headline).toBe('1 question from an earlier lesson');
    expect(day2.primaryAction.ctaLabel).toBe('Answer 1 question');

    // Skip today -> back to start_lesson
    await skipRecallForToday({ learnerId: learner.id, examId: 'ccar-f', now: clock.now() });
    const day2Skipped = await getCourseHomeForLearner(pool, learner.id);
    expect(day2Skipped.primaryAction.kind).toBe('start_lesson');

    // Day 3: back again!
    clock.set('2026-06-03T14:00:00.000Z');
    const day3 = await getCourseHomeForLearner(pool, learner.id);
    expect(day3.primaryAction.kind).toBe('recall_questions');
  });
});
