import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthenticatedLearner } from '@/lib/auth/session';
import type {
  AssessmentBriefingDTO,
  AttemptResultsDTO,
} from '@/lib/assessments/types';
import type { CourseHomeDTO, TopicDetailDTO } from '@/lib/course/home-service';
import type { MockExamBriefingDTO, MockExamIndexDTO, MockResultMetadataDTO } from '@/lib/mocks/types';
import type { RecallSessionStateDTO } from '@/lib/recall/types';

class RedirectSignal extends Error {
  readonly url: string;
  constructor(url: string) {
    super(`NEXT_REDIRECT:${url}`);
    this.url = url;
  }
}

class NotFoundSignal extends Error {
  constructor() {
    super('NEXT_NOT_FOUND');
  }
}

const hoisted = vi.hoisted(() => ({
  pathname: '/course',
  currentLearner: null as AuthenticatedLearner | null,
  dbPoolSpy: vi.fn<() => Promise<unknown>>(),
  openExamsSpy: vi.fn(),
  cookiesMap: new Map<string, string>(),
  assertNoActiveAssessmentLockSpy: vi.fn(),
  getOrCreateDailyRecallSessionSpy: vi.fn(),
  redirectSpy: vi.fn((url: string) => {
    throw new RedirectSignal(url);
  }),
  notFoundSpy: vi.fn(() => {
    throw new NotFoundSignal();
  }),
}));

vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = hoisted.cookiesMap.get(name);
      return value === undefined ? undefined : { name, value };
    },
    getAll: () => Array.from(hoisted.cookiesMap.entries(), ([name, value]) => ({ name, value })),
  }),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => hoisted.pathname,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  redirect: hoisted.redirectSpy,
  notFound: hoisted.notFoundSpy,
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

vi.mock('@/lib/db/pool', () => ({
  getDbPool: hoisted.dbPoolSpy,
}));

vi.mock('@/lib/content/exam-visibility', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/content/exam-visibility')>();
  return {
    ...actual,
    openExams: hoisted.openExamsSpy,
  };
});

vi.mock('@/lib/db/learner-lock', () => ({
  assertNoActiveAssessmentLock: hoisted.assertNoActiveAssessmentLockSpy,
  ensureOverdueAttemptsFinalized: vi.fn(async () => {}),
}));

vi.mock('@/lib/recall/service', () => ({
  getOrCreateDailyRecallSession: hoisted.getOrCreateDailyRecallSessionSpy,
}));

vi.mock('@/lib/db/tutor-sessions', () => ({
  listTutorSessionMessages: vi.fn(async () => []),
  listTutorSessionCitations: vi.fn(async () => []),
}));

import CourseHomePage from '@/app/course/page';
import LessonPage from '@/app/lessons/[lessonId]/page';
import MockExamsIndexPage from '@/app/mocks/page';
import RecallQuestionsPage from '@/app/questions/page';
import { TopicTestBriefingView } from '@/components/assessments/TopicTestBriefingView';
import { TopNav } from '@/components/chrome/TopNav';
import { VisitorHeader } from '@/components/chrome/VisitorHeader';
import { CourseHomeView } from '@/components/course/CourseHomeView';
import { CourseOverviewView } from '@/components/course/CourseOverviewView';
import { TopicDetailView } from '@/components/course/TopicDetailView';
import { DebriefWorkspace } from '@/components/debrief/DebriefWorkspace';
import { LandingPage } from '@/components/landing/LandingPage';
import { LessonEndScreen, LessonQuizNavButtons } from '@/components/lesson/LessonQuizPanel';
import { addressWithoutLinkedStep } from '@/components/lesson/lesson-workspace-logic';
import { MockExamBriefingView } from '@/components/mocks/MockExamBriefingView';
import { MockExamsIndexView } from '@/components/mocks/MockExamsIndexView';
import { RecallQuestionsWorkspace } from '@/components/recall/RecallQuestionsWorkspace';
import { MockExamResultsView } from '@/components/results/MockExamResultsView';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import { buildTeachingStepHref } from '@/lib/assessments/teaching-steps';
import {
  buildFixRoundCourseFallbackHref,
  buildFixRoundLessonStepHref,
} from '@/lib/fix-rounds/links';
import {
  buildRecallCourseHref,
  buildRecallQuestionsHref,
  buildRecallStepHref,
} from '@/lib/recall/links';

function extractHrefs(html: string): string[] {
  return Array.from(html.matchAll(/\bhref="([^"]+)"/g), (m) => m[1].replace(/&amp;/g, '&'));
}

function makeCourseHomeDto(examId: 'ccar-f' | 'demo-f' = 'demo-f'): CourseHomeDTO {
  return {
    releaseId: 'rel_demo_1',
    examId,
    examDomains: [],
    primaryAction: {
      kind: 'continue_lesson',
      ctaLabel: 'Continue',
      ctaHref: '/lessons/topic-1-1-lesson-1?exam=demo-f',
      headline: 'Agent loop',
      detail: 'Step 2 of 4',
    },
    secondaryAction: null,
    activeAttempt: null,
    activeFixRound: null,
    recallSummary: null,
    mockExams: [],
    mockExamsSummary: {
      totalMocks: 1,
      completedCount: 0,
      firstAttemptAvgPct: null,
      latestAttempt: null,
    },
    masterySummary: {
      overallBand: 'not_started',
      overallAccuracyPct: null,
      completedTopics: 0,
      totalTopics: 1,
      masteredTopics: 0,
      masteredDomains: 0,
      totalDomains: 1,
      domains: [],
      topics: [],
    },
    totalLessons: 4,
    completedLessons: 1,
    totals: {
      publishedLessons: 4,
      completedLessons: 1,
    },
    nextRecommendedLessonId: 'topic-1-1-lesson-1',
    nextRecommendedTopicId: 'demof-topic-1',
    openReviewFlags: [],
  } as unknown as CourseHomeDTO;
}

function makeTopicDetailDto(): TopicDetailDTO {
  return {
    releaseId: 'rel_demo_1',
    examDomain: {
      domainId: 'demof-d1',
      title: 'Demo Domain 1',
      weightPercent: 100,
      displayOrder: 1,
    },
    topic: {
      topicId: 'demof-topic-1',
      domainId: 'demof-d1',
      title: 'Demo Topic 1',
      learnerTitle: 'Demo Topic 1',
      description: 'Topic description',
      displayOrder: 1,
    },
    mastery: {
      band: 'not_started',
      bandLabel: 'Not started',
      accuracyPct: null,
      coveredSlots: 0,
      requiredSlots: 0,
    },
    progressSummary: {
      totalLessons: 2,
      completedLessons: 1,
      inProgressLessons: 0,
    },
    taskStatements: [],
    lessons: [],
    topicTests: [],
    pastAttempts: [
      {
        attemptId: 'att_topic_1',
        formId: 'demof-tt-1',
        formTitle: 'Topic test',
        status: 'submitted',
        accuracyPct: 80,
        correctCount: 4,
        totalItems: 5,
        submittedAt: '2026-12-28T10:00:00.000Z',
        elapsedSeconds: 120,
        isPractice: false,
      },
    ],
    primaryAction: {
      kind: 'continue_lesson',
      ctaLabel: 'Continue',
      ctaHref: '/lessons/topic-1-1-lesson-1?exam=demo-f',
      headline: 'Agent loop',
      detail: 'Step 2 of 4',
      lessonId: 'topic-1-1-lesson-1',
    },
    activeAttempt: null,
    openReviewFlags: [
      {
        flagId: 'rf_topic_1',
        topicId: 'demof-topic-1',
        taskStatementId: 'demof-ts-1',
        taskStatementTitle: 'Demo skill 1',
        accuracyPct: 50,
        sourceAttemptId: 'att_topic_1',
      },
    ],
  } as unknown as TopicDetailDTO;
}

function makeMockIndexDto(withMocks: boolean): MockExamIndexDTO {
  return {
    releaseId: 'rel_demo_1',
    mocks: withMocks
      ? [
          {
            formId: 'demof-mock-1',
            stableFormId: 'demof-mock-1',
            href: '/mocks/demof-mock-1',
            title: 'Mock exam 1',
            description: 'Demo mock',
            questionCount: 10,
            timeLimitMinutes: 30,
            scenarioCount: 0,
            scenarioSummaries: [],
            displayOrder: 1,
            attemptCount: 0,
            firstAttempt: null,
            latestAttempt: null,
            activeAttemptId: null,
          },
        ]
      : [],
    activeAttempt: null,
    openReviewFlags: [
      {
        flagId: 'rf_1',
        topicId: 'demof-topic-1',
        topicTitle: 'Demo Topic 1',
        taskStatementId: 'demof-ts-1',
        taskStatementTitle: 'Demo skill 1',
        domainId: 'demof-d1',
        domainTitle: 'Demo Domain 1',
        accuracyPct: 50,
        attemptId: 'att_mock_prev',
        createdAt: '2026-12-28T10:00:00.000Z',
      },
    ],
    totalCompletedMocks: 0,
    firstAttemptAveragePct: null,
  } as unknown as MockExamIndexDTO;
}

function makeTopicTestBriefing(): AssessmentBriefingDTO {
  return {
    formId: 'demof-tt-1',
    formKind: 'topic_test',
    topicId: 'demof-topic-1',
    topicTitle: 'Demo Topic 1',
    title: 'Topic test',
    description: 'Check your understanding',
    questionCount: 5,
    estimatedMinutes: 8,
    timeLimitMinutes: null,
    pinnedContentReleaseId: 'rel_demo_1',
    gate: {
      canStart: true,
      mode: 'first_attempt',
      reason: null,
      lessonsCompleted: 2,
      lessonsTotal: 2,
      activeAttempt: null,
      todayPracticeAttemptCount: 0,
      hasActiveTutorTurn: false,
      activeTutorTurn: null,
    },
    pastAttempts: [],
    previousAttempts: [],
  } as unknown as AssessmentBriefingDTO;
}

function makeMockExamBriefing(): MockExamBriefingDTO {
  return {
    formId: 'demof-mock-1',
    stableFormId: 'demof-mock-1',
    title: 'Mock exam 1',
    description: 'Timed demo mock',
    questionCount: 10,
    timeLimitMinutes: 30,
    scenarioCount: 0,
    scenarioSummaries: [],
    pinnedContentReleaseId: 'rel_demo_1',
    gate: {
      canStart: true,
      mode: 'first_attempt',
      reason: null,
      lessonsCompleted: 2,
      lessonsTotal: 2,
      activeAttempt: null,
      todayPracticeAttemptCount: 0,
      hasActiveTutorTurn: false,
      activeTutorTurn: null,
    },
    pastAttempts: [],
    previousAttempts: [],
  } as unknown as MockExamBriefingDTO;
}

function makeTopicTestResults(isCourseOpen: boolean): AttemptResultsDTO {
  return {
    attemptId: 'att_tt_demo_1',
    formId: 'demof-tt-1',
    formKind: 'topic_test',
    topicId: 'demof-topic-1',
    topicTitle: 'Demo Topic 1',
    title: 'Topic test',
    pinnedContentReleaseId: 'rel_demo_1',
    examId: 'demo-f',
    examShortName: 'Demo Foundations',
    status: 'submitted',
    isPractice: false,
    isCourseOpen,
    startedAt: '2026-12-28T10:00:00.000Z',
    submittedAt: '2026-12-28T10:05:00.000Z',
    gradedAt: '2026-12-28T10:05:00.000Z',
    elapsedSeconds: 300,
    totalItems: 1,
    correctCount: 1,
    missedCount: 0,
    unansweredCount: 0,
    flaggedCount: 0,
    accuracyPct: 100,
    topicBreakdown: [],
    taskStatementBreakdown: [],
    masteryDelta: {
      appliesToMastery: false,
      topic: null,
      examDomain: null,
    },
    items: [],
    returnUrl: isCourseOpen ? '/topics/demof-topic-1/tests/demof-tt-1' : '/course',
    topicUrl: isCourseOpen ? '/topics/demof-topic-1' : null,
    debriefUrl: '/attempts/att_tt_demo_1/debrief',
  } as unknown as AttemptResultsDTO;
}

function makeMockResults(isCourseOpen: boolean): {
  results: AttemptResultsDTO;
  mockMeta: MockResultMetadataDTO;
} {
  const results = {
    attemptId: 'att_mock_demo_1',
    formId: 'demof-mock-1',
    formKind: 'mock_exam',
    topicId: null,
    topicTitle: null,
    title: 'Mock exam 1',
    pinnedContentReleaseId: 'rel_demo_1',
    examId: 'demo-f',
    examShortName: 'Demo Foundations',
    status: 'submitted',
    isPractice: false,
    isCourseOpen,
    startedAt: '2026-12-28T10:00:00.000Z',
    submittedAt: '2026-12-28T10:20:00.000Z',
    gradedAt: '2026-12-28T10:20:00.000Z',
    elapsedSeconds: 1200,
    totalItems: 1,
    correctCount: 1,
    missedCount: 0,
    unansweredCount: 0,
    flaggedCount: 0,
    accuracyPct: 100,
    topicBreakdown: [],
    taskStatementBreakdown: [],
    masteryDelta: {
      appliesToMastery: false,
      topic: null,
      examDomain: null,
    },
    items: [],
    returnUrl: isCourseOpen ? '/mocks/demof-mock-1' : '/course',
    topicUrl: null,
    debriefUrl: '/attempts/att_mock_demo_1/debrief',
  } as unknown as AttemptResultsDTO;

  const mockMeta: MockResultMetadataDTO = {
    attemptId: 'att_mock_demo_1',
    stableFormId: 'demof-mock-1',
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
        topicId: 'demof-topic-1',
        topicTitle: 'Demo Topic 1',
        taskStatementId: 'demof-ts-1',
        title: 'Demo skill 1',
        domainId: 'demof-domain-1',
        accuracyPct: 50,
        correct: 1,
        total: 2,
        action: 'raised',
      },
    ],
    reviewSuggestionsCleared: [],
    recordedAt: '2026-12-28T10:20:00.000Z',
  };

  return { results, mockMeta };
}

describe('Ticket #220 — Central URL builder wiring across chrome, pages, views, redirects & stored-link rebuilds', () => {
  beforeEach(() => {
    hoisted.pathname = '/course';
    hoisted.currentLearner = null;
    hoisted.cookiesMap.clear();
    hoisted.dbPoolSpy.mockReset();
    hoisted.openExamsSpy.mockReset();
    hoisted.assertNoActiveAssessmentLockSpy.mockReset();
    hoisted.getOrCreateDailyRecallSessionSpy.mockReset();
    hoisted.redirectSpy.mockClear();
    hoisted.notFoundSpy.mockClear();
  });

  describe('TopNav, VisitorHeader, and LandingPage', () => {
    it('omits ?exam= in TopNav when showExamParam is false and carries ?exam= on desktop & mobile when true', () => {
      const singleHtml = renderToStaticMarkup(
        React.createElement(TopNav, {
          learnerEmail: 'learner@example.com',
          examCode: 'demo-f',
          showExamParam: false,
        })
      );
      const singleHrefs = extractHrefs(singleHtml);
      expect(singleHrefs).toContain('/course');
      expect(singleHrefs).toContain('/mocks');
      expect(singleHrefs).toContain('/course/overview');
      expect(singleHrefs.some((h) => h.includes('exam='))).toBe(false);

      const multiHtml = renderToStaticMarkup(
        React.createElement(TopNav, {
          learnerEmail: 'learner@example.com',
          examCode: 'demo-f',
          showExamParam: true,
        })
      );
      const multiHrefs = extractHrefs(multiHtml);
      expect(multiHrefs).toContain('/course?exam=demo-f');
      expect(multiHrefs).toContain('/mocks?exam=demo-f');
      expect(multiHrefs).toContain('/course/overview?exam=demo-f');
    });

    it('enforces the VisitorHeader rule across single-course, / without cookie, / with open cookie, and /course/overview', () => {
      // Single course -> bare even with openExam set
      const singleOverview = extractHrefs(
        renderToStaticMarkup(
          React.createElement(VisitorHeader, {
            currentPath: '/course/overview',
            openExam: 'demo-f',
            showExamParam: false,
          })
        )
      );
      expect(singleOverview).toContain('/course/overview');
      expect(singleOverview).toContain('/sign-in');
      expect(singleOverview.some((h) => h.includes('exam'))).toBe(false);

      // 2+ open courses on / with NO open cookie -> bare /course/overview and /sign-in
      const homeNoCookie = extractHrefs(
        renderToStaticMarkup(
          React.createElement(VisitorHeader, {
            currentPath: '/',
            openExam: null,
            showExamParam: true,
          })
        )
      );
      expect(homeNoCookie).toContain('/course/overview');
      expect(homeNoCookie).toContain('/sign-in');
      expect(homeNoCookie.some((h) => h.includes('exam'))).toBe(false);

      // 2+ open courses on / WITH open cookie demo-f -> exam-scoped overview & sign-in returnTo
      const homeWithCookie = extractHrefs(
        renderToStaticMarkup(
          React.createElement(VisitorHeader, {
            currentPath: '/',
            openExam: 'demo-f',
            showExamParam: true,
          })
        )
      );
      expect(homeWithCookie).toContain('/course/overview?exam=demo-f');
      expect(homeWithCookie).toContain('/sign-in?returnTo=%2Fcourse%3Fexam%3Ddemo-f');

      // 2+ open courses on /course/overview for demo-f -> exam-scoped overview & sign-in returnTo
      const multiOverview = extractHrefs(
        renderToStaticMarkup(
          React.createElement(VisitorHeader, {
            currentPath: '/course/overview',
            openExam: 'demo-f',
            showExamParam: true,
          })
        )
      );
      expect(multiOverview).toContain('/course/overview?exam=demo-f');
      expect(multiOverview).toContain('/sign-in?returnTo=%2Fcourse%3Fexam%3Ddemo-f');
    });

    it('wires LandingPage visitor first-Lesson, signed-in Go to Course, and About links for 1 vs 2+ open Courses', () => {
      // Single-course visitor -> bare links
      const singleVisitor = extractHrefs(
        renderToStaticMarkup(
          React.createElement(LandingPage, {
            learner: null,
            openCookieExam: 'demo-f',
            showExamParam: false,
            guestLessonId: 'topic-1-1-lesson-1',
          })
        )
      );
      expect(singleVisitor).toContain('/lessons/topic-1-1-lesson-1');
      expect(singleVisitor).toContain('/course/overview');
      expect(singleVisitor).toContain('/sign-in');
      expect(singleVisitor.some((h) => h.includes('exam'))).toBe(false);

      // Multi-course visitor with picked demo-f & distinct own first Lesson -> keeps ?exam=demo-f!
      const multiPickedVisitor = extractHrefs(
        renderToStaticMarkup(
          React.createElement(LandingPage, {
            learner: null,
            openCookieExam: 'demo-f',
            showExamParam: true,
            guestLessonId: 'demof-l1',
          })
        )
      );
      expect(multiPickedVisitor).toContain('/lessons/demof-l1?exam=demo-f');
      expect(multiPickedVisitor).toContain('/course/overview?exam=demo-f');
      expect(multiPickedVisitor).toContain('/sign-in?returnTo=%2Fcourse%3Fexam%3Ddemo-f');

      // Multi-course signed-in learner on demo-f -> Go to Course & About carry ?exam=demo-f
      const multiSignedIn = extractHrefs(
        renderToStaticMarkup(
          React.createElement(LandingPage, {
            learner: { email: 'learner@example.com' },
            examCode: 'demo-f',
            showExamParam: true,
          })
        )
      );
      expect(multiSignedIn).toContain('/course?exam=demo-f');
      expect(multiSignedIn).toContain('/course/overview?exam=demo-f');
    });
  });

  describe('Course, Topic, Mock exams index, and About views', () => {
    it('wires CourseHomeView, TopicDetailView, and MockExamsIndexView (including empty-state fallback without hardcoded /mocks/mock-exam-1)', () => {
      const homeHrefs = extractHrefs(
        renderToStaticMarkup(
          React.createElement(CourseHomeView, {
            data: makeCourseHomeDto('demo-f'),
            learnerEmail: 'learner@example.com',
            showExamParam: true,
          })
        )
      );
      expect(homeHrefs).toContain('/mocks?exam=demo-f');
      expect(homeHrefs).toContain('/course?exam=demo-f');

      const topicHrefs = extractHrefs(
        renderToStaticMarkup(
          React.createElement(TopicDetailView, {
            detail: makeTopicDetailDto(),
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
          })
        )
      );
      expect(topicHrefs).toContain('/course?exam=demo-f');
      expect(topicHrefs).toContain('/attempts/att_topic_1/results');
      expect(topicHrefs.some((h) => h.startsWith('/attempts/att_topic_1/results?'))).toBe(false);

      // MockExamsIndexView with 0 mocks -> empty-state CTA falls back to /course?exam=demo-f (NOT /mocks/mock-exam-1!)
      const emptyMocksMulti = extractHrefs(
        renderToStaticMarkup(
          React.createElement(MockExamsIndexView, {
            data: makeMockIndexDto(false),
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
          })
        )
      );
      expect(emptyMocksMulti).toContain('/course?exam=demo-f');
      expect(emptyMocksMulti).not.toContain('/mocks/mock-exam-1');
      expect(emptyMocksMulti).toContain('/topics/demof-topic-1');
      expect(emptyMocksMulti.some((h) => h.startsWith('/topics/demof-topic-1?'))).toBe(false);

      // MockExamsIndexView with 1 mock -> empty-state CTA targets that exam's first Mock (no ?exam=)
      const oneMockMulti = extractHrefs(
        renderToStaticMarkup(
          React.createElement(MockExamsIndexView, {
            data: makeMockIndexDto(true),
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
          })
        )
      );
      expect(oneMockMulti).toContain('/mocks/demof-mock-1');
      expect(oneMockMulti).not.toContain('/mocks/mock-exam-1');
    });

    it('wires CourseOverviewView visitor CTA, signed-in null fallback, and Shared vs own lookup links', () => {
      // Visitor on demo-f with distinct guestLessonId='demof-l1' & showExamParam=true
      const visitorHtml = renderToStaticMarkup(
        React.createElement(CourseOverviewView, {
          isAuthenticated: false,
          learnerEmail: null,
          examCode: 'demo-f',
          showExamParam: true,
          guestLessonId: 'demof-l1',
          examWords: [
            {
              wordId: 'word_demo_1',
              word: 'Demo term',
              plainSentence: 'Demo meaning',
              webDevComparison: null,
              lessonId: 'demof-l1',
              lessonTitle: 'Demo Lesson 1',
              beatId: 'beat_demo_1',
              stepNumber: 1,
              docUrl: 'https://docs.anthropic.com/en/docs/claude-code/overview',
              displayOrder: 1,
            },
          ],
          guideDifferences: [
            {
              diffId: 'diff_demo_1',
              domainId: 'd1',
              examObjective: 'Task 1.1',
              situation: 'Demo diff situation',
              examGuideSays: 'Guide says A',
              todaySays: 'Docs say B',
              lessonId: 'demof-l1',
              lessonTitle: 'Demo Lesson 1',
              beatId: 'beat_demo_2',
              stepNumber: 2,
              docTitle: 'Claude Code Docs',
              docUrl: 'https://docs.anthropic.com/en/docs/claude-code/overview',
              docSlug: 'claude-code-overview',
              checkedDate: '2026-12-01',
              displayOrder: 1,
            },
          ],
        })
      );
      const visitorHrefs = extractHrefs(visitorHtml);
      expect(visitorHrefs).toContain('/lessons/demof-l1?exam=demo-f');
      expect(visitorHrefs).toContain('/lessons/demof-l1?exam=demo-f&beat=beat_demo_1&from=lookup');
      expect(visitorHrefs).toContain('/lessons/demof-l1?exam=demo-f&beat=beat_demo_2&from=lookup');
      expect(visitorHrefs).toContain('/course/overview?exam=demo-f');
      expect(visitorHrefs).toContain('/sign-in?returnTo=%2Fcourse%3Fexam%3Ddemo-f');

      // Signed-in learner with null primaryAction -> falls back to /course?exam=demo-f;
      // Shared Lesson lookup link carries ?exam=demo-f, while non-shared own Lesson omits ?exam=
      const signedInHrefs = extractHrefs(
        renderToStaticMarkup(
          React.createElement(CourseOverviewView, {
            isAuthenticated: true,
            learnerEmail: 'learner@example.com',
            primaryAction: null,
            examCode: 'demo-f',
            showExamParam: true,
            sharedLessonIds: ['topic-1-1-lesson-1'],
            examWords: [
              {
                wordId: 'word_shared_1',
                word: 'Shared term',
                plainSentence: 'Shared meaning',
                webDevComparison: null,
                lessonId: 'topic-1-1-lesson-1',
                lessonTitle: 'Shared Lesson 1',
                beatId: 'beat_shared_1',
                stepNumber: 1,
                docUrl: 'https://docs.anthropic.com/en/docs/claude-code/overview',
                displayOrder: 1,
              },
              {
                wordId: 'word_own_1',
                word: 'Own term',
                plainSentence: 'Own meaning',
                webDevComparison: null,
                lessonId: 'demof-own-lesson',
                lessonTitle: 'Demo Own Lesson',
                beatId: 'beat_own_1',
                stepNumber: 1,
                docUrl: 'https://docs.anthropic.com/en/docs/claude-code/overview',
                displayOrder: 2,
              },
            ],
          })
        )
      );
      expect(signedInHrefs).toContain('/course?exam=demo-f');
      expect(signedInHrefs).toContain(
        '/lessons/topic-1-1-lesson-1?exam=demo-f&beat=beat_shared_1&from=lookup'
      );
      expect(signedInHrefs).toContain('/lessons/demof-own-lesson?beat=beat_own_1&from=lookup');
      expect(
        signedInHrefs.some((h) => h.startsWith('/lessons/demof-own-lesson') && h.includes('exam='))
      ).toBe(false);
    });
  });

  describe('Briefing, Results, Debrief, and LessonQuizPanel links (open vs closed course)', () => {
    it('wires TopicTestBriefingView and MockExamBriefingView breadcrumbs and Back links', () => {
      const ttBriefingMulti = extractHrefs(
        renderToStaticMarkup(
          React.createElement(TopicTestBriefingView, {
            initialBriefing: makeTopicTestBriefing(),
            topicId: 'demof-topic-1',
            examCode: 'demo-f',
            showExamParam: true,
          })
        )
      );
      expect(ttBriefingMulti).toContain('/course?exam=demo-f');
      expect(ttBriefingMulti).toContain('/topics/demof-topic-1');
      expect(ttBriefingMulti.some((h) => h.startsWith('/topics/demof-topic-1?'))).toBe(false);

      const mockBriefingMulti = extractHrefs(
        renderToStaticMarkup(
          React.createElement(MockExamBriefingView, {
            initialBriefing: makeMockExamBriefing(),
            examCode: 'demo-f',
            showExamParam: true,
          })
        )
      );
      // Breadcrumb + Back to mock exams both carry ?exam=demo-f
      expect(mockBriefingMulti.filter((h) => h === '/mocks?exam=demo-f').length).toBeGreaterThanOrEqual(2);

      const mockBriefingSingle = extractHrefs(
        renderToStaticMarkup(
          React.createElement(MockExamBriefingView, {
            initialBriefing: makeMockExamBriefing(),
            examCode: 'demo-f',
            showExamParam: false,
          })
        )
      );
      expect(mockBriefingSingle.filter((h) => h === '/mocks').length).toBeGreaterThanOrEqual(2);
      expect(mockBriefingSingle.some((h) => h.includes('exam='))).toBe(false);
    });

    it('wires TopicTestResultsView and MockExamResultsView /course & /mocks links when open and strips ?exam= when closed', () => {
      const ttOpenHrefs = extractHrefs(
        renderToStaticMarkup(
          React.createElement(TopicTestResultsView, {
            results: makeTopicTestResults(true),
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
            isCourseOpen: true,
          })
        )
      );
      expect(ttOpenHrefs.filter((h) => h === '/course?exam=demo-f').length).toBeGreaterThanOrEqual(2);

      const ttClosedHrefs = extractHrefs(
        renderToStaticMarkup(
          React.createElement(TopicTestResultsView, {
            results: makeTopicTestResults(false),
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
            isCourseOpen: false,
          })
        )
      );
      expect(ttClosedHrefs).toContain('/course');
      expect(ttClosedHrefs.some((h) => h.includes('exam='))).toBe(false);

      const openMock = makeMockResults(true);
      const mockOpenHrefs = extractHrefs(
        renderToStaticMarkup(
          React.createElement(MockExamResultsView, {
            results: openMock.results,
            mockMeta: openMock.mockMeta,
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
            isCourseOpen: true,
          })
        )
      );
      expect(mockOpenHrefs).toContain('/course?exam=demo-f');
      expect(mockOpenHrefs).toContain('/mocks?exam=demo-f');
      expect(mockOpenHrefs).toContain('/topics/demof-topic-1');
      expect(mockOpenHrefs.some((h) => h.startsWith('/topics/demof-topic-1?'))).toBe(false);

      const closedMock = makeMockResults(false);
      const mockClosedHrefs = extractHrefs(
        renderToStaticMarkup(
          React.createElement(MockExamResultsView, {
            results: closedMock.results,
            mockMeta: closedMock.mockMeta,
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
            isCourseOpen: false,
          })
        )
      );
      expect(mockClosedHrefs).toContain('/course');
      expect(mockClosedHrefs).toContain('/mocks');
      expect(mockClosedHrefs.some((h) => h.includes('exam='))).toBe(false);
    });

    it('wires DebriefWorkspace TopNav and LessonEndScreen / LessonQuizPanel recall /course links', () => {
      const debriefOpenHrefs = extractHrefs(
        renderToStaticMarkup(
          React.createElement(DebriefWorkspace, {
            attemptId: 'att_debrief_1',
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
            isCourseOpen: true,
          })
        )
      );
      expect(debriefOpenHrefs).toContain('/course?exam=demo-f');
      expect(debriefOpenHrefs).toContain('/mocks?exam=demo-f');

      const debriefClosedHrefs = extractHrefs(
        renderToStaticMarkup(
          React.createElement(DebriefWorkspace, {
            attemptId: 'att_debrief_1',
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
            isCourseOpen: false,
          })
        )
      );
      expect(debriefClosedHrefs).toContain('/course');
      expect(debriefClosedHrefs.some((h) => h.includes('exam='))).toBe(false);

      const endScreenHrefs = extractHrefs(
        renderToStaticMarkup(
          React.createElement(LessonEndScreen, {
            mode: 'lesson',
            quizQuestions: [],
            surfaces: [],
            nextStep: null,
            courseHref: '/course?exam=demo-f',
            busy: false,
            onGoToStep: () => {},
            onRetakeQuiz: () => {},
          })
        )
      );
      expect(endScreenHrefs).toContain('/course?exam=demo-f');

      const quizNavRecallHrefs = extractHrefs(
        renderToStaticMarkup(
          React.createElement(LessonQuizNavButtons, {
            mode: 'recall',
            courseHref: '/course?exam=demo-f',
            quizQuestions: [],
            questionIndex: 0,
            surfaces: [],
            totalBeats: 0,
            busy: false,
            onSelectQuestion: () => {},
            onGoToStep: () => {},
            onFinishQuiz: () => {},
          })
        )
      );
      expect(quizNavRecallHrefs).toContain('/course?exam=demo-f');

      const recallCompletedSession: RecallSessionStateDTO = {
        dailySessionId: 'rds_done',
        sessionId: 'tsr_done',
        examId: 'demo-f',
        localDate: '2026-12-28',
        contentReleaseId: 'rel_demo_1',
        currentQuestionIndex: 0,
        completed: true,
        completedAt: '2026-12-28T12:00:00.000Z',
        questions: [],
        surfaces: [],
      };
      const recallCompletedHrefs = extractHrefs(
        renderToStaticMarkup(
          React.createElement(RecallQuestionsWorkspace, {
            initialSession: recallCompletedSession,
            initialMessages: [],
            initialCitations: [],
            learnerEmail: 'learner@example.com',
            examId: 'demo-f',
            courseHref: '/course?exam=demo-f',
            showExamParam: true,
          })
        )
      );
      expect(recallCompletedHrefs).toContain('/course?exam=demo-f');
      expect(recallCompletedHrefs).toContain('/mocks?exam=demo-f');
    });
  });

  describe('Stored-link rebuilds, teaching-step links, and deep-link cleanup', () => {
    it('rebuilds Fix Round and Daily Questions links ignoring stored hrefs, defaulting legacy null exam_id to ccar-f', () => {
      // Fix Round step links
      expect(
        buildFixRoundLessonStepHref('topic-1-1-lesson-1', 'beat_1', {
          examId: null,
          includeExamParam: true,
          isExamOpen: true,
        })
      ).toBe('/lessons/topic-1-1-lesson-1?beat=beat_1&exam=ccar-f');
      expect(
        buildFixRoundLessonStepHref('topic-1-1-lesson-1', 'beat_1', {
          examId: 'demo-f',
          includeExamParam: false,
          isExamOpen: true,
        })
      ).toBe('/lessons/topic-1-1-lesson-1?beat=beat_1');
      expect(
        buildFixRoundLessonStepHref('topic-1-1-lesson-1', 'beat_1', {
          examId: 'demo-f',
          includeExamParam: true,
          isExamOpen: false,
        })
      ).toBe('/lessons/topic-1-1-lesson-1?beat=beat_1');
      expect(
        buildFixRoundCourseFallbackHref({
          examId: 'demo-f',
          includeExamParam: true,
          isExamOpen: true,
        })
      ).toBe('/course?exam=demo-f');
      expect(
        buildFixRoundCourseFallbackHref({
          examId: 'demo-f',
          includeExamParam: true,
          isExamOpen: false,
        })
      ).toBe('/course');

      // Daily Questions step & route links
      expect(
        buildRecallStepHref('topic-1-1-lesson-1', 'beat_2', {
          examId: null,
          openExamCount: 2,
        })
      ).toBe('/lessons/topic-1-1-lesson-1?beat=beat_2&from=questions&exam=ccar-f');
      expect(
        buildRecallStepHref('topic-1-1-lesson-1', 'beat_2', {
          examId: 'demo-f',
          openExamCount: 1,
        })
      ).toBe('/lessons/topic-1-1-lesson-1?beat=beat_2&from=questions');
      expect(
        buildRecallCourseHref({ examId: 'demo-f', openExamCount: 1, requestedOpenExam: true })
      ).toBe('/course');
      expect(buildRecallCourseHref({ examId: 'demo-f', openExamCount: 2 })).toBe(
        '/course?exam=demo-f'
      );
      expect(
        buildRecallQuestionsHref({ examId: 'demo-f', openExamCount: 1, requestedOpenExam: true })
      ).toBe('/questions');
      expect(buildRecallQuestionsHref({ examId: 'demo-f', openExamCount: 2 })).toBe(
        '/questions?exam=demo-f'
      );

      // Results / Debrief teaching step links: carry ?exam= ONLY for open Shared Lessons with 2+ courses
      expect(
        buildTeachingStepHref('topic-1-1-lesson-1', 'beat_1', {
          exam: 'demo-f',
          showExamParam: true,
          isSharedLesson: true,
          isCourseOpen: true,
        })
      ).toBe('/lessons/topic-1-1-lesson-1?exam=demo-f&beat=beat_1');
      expect(
        buildTeachingStepHref('demof-own-lesson', 'beat_1', {
          exam: 'demo-f',
          showExamParam: true,
          isSharedLesson: false,
          isCourseOpen: true,
        })
      ).toBe('/lessons/demof-own-lesson?beat=beat_1');
      expect(
        buildTeachingStepHref('topic-1-1-lesson-1', 'beat_1', {
          exam: 'demo-f',
          showExamParam: true,
          isSharedLesson: true,
          isCourseOpen: false,
        })
      ).toBe('/lessons/topic-1-1-lesson-1?beat=beat_1');
    });

    it('addressWithoutLinkedStep strips beat/step/view/question/from while preserving exam', () => {
      expect(
        addressWithoutLinkedStep('topic-1-1-lesson-1', {
          pathname: '/lessons/topic-1-1-lesson-1',
          search: '?beat=beat_2&step=2&view=quiz&question=1&from=lookup&exam=demo-f',
          hash: '#top',
        })
      ).toBe('/lessons/topic-1-1-lesson-1?exam=demo-f#top');

      // Nothing to strip when only ?exam= is present
      expect(
        addressWithoutLinkedStep('topic-1-1-lesson-1', {
          pathname: '/lessons/topic-1-1-lesson-1',
          search: '?exam=demo-f',
          hash: '',
        })
      ).toBeNull();
    });
  });

  describe('Signed-out redirects (zero active_release/DB queries) & /questions redirects', () => {
    it('forwards statically registered ?exam= (including Hidden) on signed-out redirects without touching DB, drops unknown codes, and omits when absent', async () => {
      hoisted.currentLearner = null;
      hoisted.dbPoolSpy.mockRejectedValue(
        new Error('DB MUST NOT BE QUERIED FOR SIGNED-OUT REDIRECTS')
      );

      // /course
      await expect(
        CourseHomePage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      ).rejects.toMatchObject({ url: '/sign-in?returnTo=%2Fcourse%3Fexam%3Ddemo-f' });
      await expect(
        CourseHomePage({ searchParams: Promise.resolve({ exam: 'cca-f' }) })
      ).rejects.toMatchObject({ url: '/sign-in?returnTo=%2Fcourse%3Fexam%3Dccar-f' });
      await expect(
        CourseHomePage({ searchParams: Promise.resolve({ exam: 'unknown-exam' }) })
      ).rejects.toMatchObject({ url: '/sign-in?returnTo=%2Fcourse' });
      await expect(CourseHomePage({ searchParams: Promise.resolve({}) })).rejects.toMatchObject({
        url: '/sign-in?returnTo=%2Fcourse',
      });

      // /mocks
      await expect(
        MockExamsIndexPage({ searchParams: Promise.resolve({ exam: 'ccar-p' }) })
      ).rejects.toMatchObject({ url: '/sign-in?returnTo=%2Fmocks%3Fexam%3Dccar-p' });
      await expect(
        MockExamsIndexPage({ searchParams: Promise.resolve({ exam: 'bad!!' }) })
      ).rejects.toMatchObject({ url: '/sign-in?returnTo=%2Fmocks' });

      // /questions
      await expect(
        RecallQuestionsPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      ).rejects.toMatchObject({ url: '/sign-in?returnTo=%2Fquestions%3Fexam%3Ddemo-f' });
      await expect(
        RecallQuestionsPage({ searchParams: Promise.resolve({}) })
      ).rejects.toMatchObject({ url: '/sign-in?returnTo=%2Fquestions' });

      // Non-guest /lessons/[lessonId]
      await expect(
        LessonPage({
          params: Promise.resolve({ lessonId: 'topic-1-2-lesson-1' }),
          searchParams: Promise.resolve({ exam: 'demo-f', beat: 'beat_2', from: 'lookup' }),
        })
      ).rejects.toMatchObject({
        url: '/sign-in?returnTo=%2Flessons%2Ftopic-1-2-lesson-1%3Fexam%3Ddemo-f%26beat%3Dbeat_2%26from%3Dlookup',
      });
      await expect(
        LessonPage({
          params: Promise.resolve({ lessonId: 'topic-1-2-lesson-1' }),
          searchParams: Promise.resolve({ exam: 'bogus', step: '3' }),
        })
      ).rejects.toMatchObject({
        url: '/sign-in?returnTo=%2Flessons%2Ftopic-1-2-lesson-1%3Fstep%3D3',
      });

      expect(hoisted.dbPoolSpy).not.toHaveBeenCalled();
    });

    it('redirects /questions to bare /course with 1 open Course and /course?exam=demo-f with 2+ open Courses when locked or zero due', async () => {
      hoisted.currentLearner = {
        learnerId: 'learner_1',
        workosUserId: 'wos_1',
        userId: 'learner_1',
        email: 'learner@example.com',
        authMethod: 'test_cookie',
        sessionId: 'sess_1',
        canOpenHiddenCourses: true,
        chosenExamId: 'ccar-f',
      };
      hoisted.dbPoolSpy.mockResolvedValue({});

      // 1 open course, zero due -> bare /course even on ?exam=ccar-f
      hoisted.openExamsSpy.mockResolvedValue([
        { examCode: 'ccar-f', releaseId: 'rel_af', visibility: 'live' },
      ]);
      hoisted.assertNoActiveAssessmentLockSpy.mockResolvedValue({ ok: true });
      hoisted.getOrCreateDailyRecallSessionSpy.mockResolvedValue(null);
      await expect(
        RecallQuestionsPage({ searchParams: Promise.resolve({ exam: 'ccar-f' }) })
      ).rejects.toMatchObject({ url: '/course' });

      // 2 open courses, zero due on demo-f -> /course?exam=demo-f
      hoisted.openExamsSpy.mockResolvedValue([
        { examCode: 'ccar-f', releaseId: 'rel_af', visibility: 'live' },
        { examCode: 'demo-f', releaseId: 'rel_demo', visibility: 'hidden' },
      ]);
      await expect(
        RecallQuestionsPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      ).rejects.toMatchObject({ url: '/course?exam=demo-f' });

      // 2 open courses, assessment lock active on demo-f -> /course?exam=demo-f
      hoisted.assertNoActiveAssessmentLockSpy.mockResolvedValueOnce({
        ok: false,
        activeAttempt: { attemptId: 'att_lock_1', formId: 'demof-mock-1' },
      });
      await expect(
        RecallQuestionsPage({ searchParams: Promise.resolve({ exam: 'demo-f' }) })
      ).rejects.toMatchObject({ url: '/course?exam=demo-f' });
    });
  });
});
