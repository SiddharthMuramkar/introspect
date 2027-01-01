import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  pathname: '/course',
}));

vi.mock('next/navigation', () => ({
  usePathname: () => hoisted.pathname,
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

import { TopNav, type TopNavExamOption } from '@/components/chrome/TopNav';
import { toTopNavExamOptions } from '@/components/chrome/top-nav-exam-options';
import { CourseHomeView } from '@/components/course/CourseHomeView';
import { CourseOverviewView } from '@/components/course/CourseOverviewView';
import { TopicDetailView } from '@/components/course/TopicDetailView';
import { DebriefWorkspace } from '@/components/debrief/DebriefWorkspace';
import { LandingPage, type HomeExamOption } from '@/components/landing/LandingPage';
import { ProductionLessonWorkspace } from '@/components/lesson/ProductionLessonWorkspace';
import { MockExamsIndexView } from '@/components/mocks/MockExamsIndexView';
import { RecallQuestionsWorkspace } from '@/components/recall/RecallQuestionsWorkspace';
import { MockExamResultsView } from '@/components/results/MockExamResultsView';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import type { AttemptResultsDTO } from '@/lib/assessments/types';
import type { CourseHomeDTO, TopicDetailDTO } from '@/lib/course/home-service';
import type { MockExamIndexDTO, MockResultMetadataDTO } from '@/lib/mocks/types';
import type { RecallSessionStateDTO } from '@/lib/recall/types';

const TWO_OPEN_NAV_EXAMS: readonly TopNavExamOption[] = [
  { examCode: 'ccar-f', shortName: 'Architect – Foundations' },
  { examCode: 'demo-f', shortName: 'Demo – Foundations' },
];

const TWO_OPEN_HOME_EXAMS: readonly HomeExamOption[] = [
  {
    examCode: 'ccar-f',
    shortName: 'Architect – Foundations',
    fullName: 'Claude Certified Architect – Foundations',
    blueprintLabel: 'CCAR-F v1.2',
    homeDescription: 'Plan how agents, tools and Claude Code fit together. Starts from zero.',
    questionsPerMock: 60,
    timeLimitMinutes: 120,
    passMark: 720,
    maxScaledScore: 1000,
    hasPrerequisite: false,
  },
  {
    examCode: 'demo-f',
    shortName: 'Demo – Foundations',
    fullName: 'Claude Certified Demo – Foundations',
    blueprintLabel: 'DEMO-F v1.0',
    homeDescription: 'Build and test apps in the sample course. Starts from zero.',
    questionsPerMock: 70,
    timeLimitMinutes: 120,
    passMark: 720,
    maxScaledScore: 1000,
    hasPrerequisite: false,
  },
];

function extractAccountMenuHtml(html: string): string {
  const start = html.indexOf('data-testid="account-menu"');
  expect(start, 'Expected #account-menu in rendered HTML').toBeGreaterThan(-1);
  const tagStart = html.lastIndexOf('<div', start);
  const headerEnd = html.indexOf('</header>', start);
  expect(headerEnd).toBeGreaterThan(tagStart);
  return html.slice(tagStart, headerEnd);
}

function extractNavAndAccountHrefs(html: string): string[] {
  const headerMatch = html.match(/<header\b[\s\S]*?<\/header>/);
  expect(headerMatch).not.toBeNull();
  return [...headerMatch![0].matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
}

function extractExamSwitcherButtons(menuHtml: string): Array<{
  label: string;
  isCurrent: boolean;
  hasCheckSvg: boolean;
}> {
  const groupMatch = menuHtml.match(
    /<div[^>]*role="group"[^>]*aria-label="Your exam"[^>]*>([\s\S]*?)<\/div>/
  );
  if (!groupMatch) return [];
  const buttons = [...groupMatch[1].matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)];
  return buttons.map((m) => {
    const attrs = m[1];
    const body = m[2];
    const label = body
      .replace(/<svg[\s\S]*?<\/svg>/g, '')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&#x27;|&#39;/g, "'")
      .trim();
    return {
      label,
      isCurrent: /aria-current="true"/.test(attrs),
      hasCheckSvg: /<svg\b/.test(body),
    };
  });
}

function findElementsInTree(
  node: React.ReactNode,
  predicate: (el: React.ReactElement<Record<string, unknown>>) => boolean,
  acc: Array<React.ReactElement<Record<string, unknown>>> = []
): Array<React.ReactElement<Record<string, unknown>>> {
  if (!node || typeof node !== 'object') return acc;
  if (Array.isArray(node)) {
    for (const child of node) findElementsInTree(child, predicate, acc);
    return acc;
  }
  if (React.isValidElement(node)) {
    const el = node as React.ReactElement<Record<string, unknown>>;
    if (predicate(el)) acc.push(el);
    if (el.props && 'children' in el.props) {
      findElementsInTree(el.props.children as React.ReactNode, predicate, acc);
    }
  }
  return acc;
}

function makeCourseHomeDto(examCode: 'ccar-f' | 'demo-f'): CourseHomeDTO {
  return {
    course: {
      courseId: examCode === 'demo-f' ? 'demo-f-v1.0' : 'ccar-f-v1.2',
      title: examCode === 'demo-f' ? 'Claude Certified Demo – Foundations' : 'Claude Certified Architect – Foundations',
      examCode,
      examGuideVersion: examCode === 'demo-f' ? '1.0' : '1.2',
      summary: 'Course summary.',
      releaseId: `rel_${examCode}`,
      versionLabel: 'v1',
    },
    primaryAction: {
      kind: 'start_course',
      headline: 'Start',
      description: 'Start your first lesson.',
      ctaLabel: 'Start lesson',
      ctaHref: '/lessons/topic-1-1-lesson-1',
      isBrandNewLearner: true,
    },
    totals: {
      totalLessons: 2,
      completedLessons: 0,
      inProgressLessons: 0,
      notStartedLessons: 2,
      totalTopics: 1,
      totalTopicTests: 1,
      totalMockExams: 1,
      submittedMockExams: 0,
    },
    activeAttempt: null,
    examDomains: [],
    mockExams: [],
    dailyRecall: null,
  } as unknown as CourseHomeDTO;
}

function makeTopicDetailDto(): TopicDetailDTO {
  return {
    course: {
      courseId: 'demo-f-v1.0',
      title: 'Demo',
      examCode: 'demo-f',
      releaseId: 'rel_demo',
      versionLabel: 'v1',
    },
    examDomain: {
      domainId: 'demof-d1',
      title: 'Domain 1',
      weightPercent: 14,
      displayOrder: 1,
    },
    topic: {
      topicId: 'demof-topic-alpha',
      title: 'Alpha Topic',
      learnerTitle: 'Alpha Topic',
      summary: 'Summary.',
      displayOrder: 1,
      isPlaceholder: false,
    },
    mastery: {
      band: 'not_started',
      bandLabel: 'Not started',
      accuracyPct: null,
      attemptCount: 0,
      totalAnswered: 0,
      correctCount: 0,
      lastEvaluatedAt: null,
    },
    openReviewFlags: [],
    taskStatements: [],
    lessons: [],
    topicTests: [],
    pastAttempts: [],
    recentAttempts: [],
    progressSummary: {
      totalLessons: 1,
      completedLessons: 0,
      inProgressLessons: 0,
      totalTopicTests: 1,
      passedTopicTests: 0,
    },
    primaryAction: {
      kind: 'start_lesson',
      headline: 'Start',
      description: 'Start lesson.',
      ctaLabel: 'Start lesson',
      ctaHref: '/lessons/demof-lesson-own',
    },
    activeAttempt: null,
    activeFixRound: null,
  } as unknown as TopicDetailDTO;
}

function makeMockIndexDto(): MockExamIndexDTO {
  return {
    releaseId: 'rel_demo',
    mocks: [],
    activeAttempt: null,
    openReviewFlags: [],
    practicedScenarioArchetypes: [],
  } as unknown as MockExamIndexDTO;
}

function makeRecallSession(examId: 'ccar-f' | 'demo-f'): RecallSessionStateDTO {
  return {
    sessionId: 'sess_recall_1',
    examId,
    localDate: '2026-06-15',
    currentQuestionIndex: 0,
    completed: false,
    totalQuestions: 1,
    answeredCount: 0,
    correctCount: 0,
    questions: [
      {
        recallItemId: 'ri_1',
        lessonId: 'topic-1-1-lesson-1',
        lessonTitle: 'Lesson 1',
        beatId: 'beat_1',
        stepTitle: 'Step 1',
        stepNumber: 1,
        stepHref: '/lessons/topic-1-1-lesson-1?beat=beat_1&from=questions',
        assetId: 'asset_q1',
        surfaceId: 'surf_q1',
        answered: false,
        isCorrect: null,
        selectedOptionId: null,
      },
    ],
    surfaces: [],
  } as unknown as RecallSessionStateDTO;
}

function makeAttemptResults(
  formKind: 'topic_test' | 'mock_exam',
  examId: 'ccar-f' | 'demo-f',
  isCourseOpen: boolean
): AttemptResultsDTO {
  return {
    attemptId: `att_${formKind}_1`,
    formId: formKind === 'mock_exam' ? 'demof-mock-1' : 'demof-tt-1',
    formKind,
    formTitle: formKind === 'mock_exam' ? 'Mock exam 1' : 'Topic test',
    examId,
    isCourseOpen,
    isPractice: false,
    topicId: formKind === 'topic_test' ? 'demof-topic-alpha' : null,
    topicTitle: formKind === 'topic_test' ? 'Alpha Topic' : null,
    topicUrl: formKind === 'topic_test' && isCourseOpen ? '/topics/demof-topic-alpha' : null,
    retakeUrl: isCourseOpen ? '/topics/demof-topic-alpha/tests/demof-tt-1' : null,
    debriefUrl: `/attempts/att_${formKind}_1/debrief`,
    pinnedContentReleaseId: 'rel_demo',
    status: 'submitted',
    submittedAt: '2026-06-15T14:00:00.000Z',
    gradedAt: '2026-06-15T14:00:00.000Z',
    elapsedSeconds: 180,
    timeLimitSeconds: formKind === 'mock_exam' ? 7200 : null,
    scorePct: 80,
    correctCount: 4,
    totalCount: 5,
    unansweredCount: 0,
    passed: true,
    scaledScore: formKind === 'mock_exam' ? 820 : null,
    passMark: formKind === 'mock_exam' ? 720 : null,
    defaultFilter: 'all',
    items: [],
    topicBreakdown: [],
    domainBreakdown: [],
    taskStatementBreakdown: [],
    masteryDelta: {
      appliesToMastery: false,
      topic: null,
      examDomain: null,
      note: null,
    },
    lessonOrderById: {},
  } as unknown as AttemptResultsDTO;
}

function makeMockMeta(): MockResultMetadataDTO {
  return {
    attemptId: 'att_mock_exam_1',
    stableFormId: 'demof-mock-1',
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
    recordedAt: '2026-06-15T14:00:00.000Z',
  };
}

describe('Issue #223 — TopNav #account-menu exam switcher', () => {
  afterEach(() => {
    hoisted.pathname = '/course';
    vi.unstubAllGlobals();
    vi.resetModules();
    vi.doUnmock('react');
  });

  it('toTopNavExamOptions orders open Courses deterministically by contract liveRowId', () => {
    expect(
      toTopNavExamOptions([
        { examCode: 'demo-f', contract: { shortName: 'Demo – Foundations', liveRowId: 90 } },
        { examCode: 'ccar-f', contract: { shortName: 'Architect – Foundations', liveRowId: 1 } },
      ])
    ).toEqual([
      { examCode: 'ccar-f', shortName: 'Architect – Foundations' },
      { examCode: 'demo-f', shortName: 'Demo – Foundations' },
    ]);
  });

  it('omits the exam switcher group completely when 0 or 1 Courses are open (byte-for-byte single-course markup)', () => {
    const omittedHtml = renderToStaticMarkup(
      React.createElement(TopNav, {
        learnerEmail: 'learner@example.com',
        examCode: 'ccar-f',
        showExamParam: false,
      })
    );
    const singleCourseHtml = renderToStaticMarkup(
      React.createElement(TopNav, {
        learnerEmail: 'learner@example.com',
        examCode: 'ccar-f',
        showExamParam: false,
        openExams: [{ examCode: 'ccar-f', shortName: 'Architect – Foundations' }],
      })
    );

    expect(singleCourseHtml).toBe(omittedHtml);
    expect(singleCourseHtml).not.toContain('aria-label="Your exam"');
    expect(extractExamSwitcherButtons(extractAccountMenuHtml(singleCourseHtml))).toEqual([]);
    const hrefs = extractNavAndAccountHrefs(singleCourseHtml);
    expect(hrefs).toContain('/course');
    expect(hrefs).toContain('/mocks');
    expect(hrefs.filter((h) => h === '/course/overview')).toHaveLength(2);
    expect(hrefs.some((h) => h.includes('exam='))).toBe(false);
  });

  it('renders <div role="group" aria-label="Your exam"> between email and phone-only About/Sign out, ticks active exam, and wires phone-only About link', () => {
    const html = renderToStaticMarkup(
      React.createElement(TopNav, {
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
        showExamParam: true,
        openExams: TWO_OPEN_NAV_EXAMS,
      })
    );
    const menuHtml = extractAccountMenuHtml(html);

    const emailIdx = menuHtml.indexOf('learner@example.com');
    const groupIdx = menuHtml.indexOf('aria-label="Your exam"');
    const mobileAboutIdx = menuHtml.indexOf('About the exam');
    const signOutIdx = menuHtml.indexOf('Sign out');
    expect(emailIdx).toBeGreaterThan(-1);
    expect(groupIdx).toBeGreaterThan(emailIdx);
    expect(mobileAboutIdx).toBeGreaterThan(groupIdx);
    expect(signOutIdx).toBeGreaterThan(mobileAboutIdx);

    expect(extractExamSwitcherButtons(menuHtml)).toEqual([
      { label: 'Architect – Foundations', isCurrent: false, hasCheckSvg: false },
      { label: 'Demo – Foundations', isCurrent: true, hasCheckSvg: true },
    ]);

    const hrefs = extractNavAndAccountHrefs(html);
    expect(hrefs).toContain('/course?exam=demo-f');
    expect(hrefs).toContain('/mocks?exam=demo-f');
    // Both desktop TopNav and phone-only #account-menu About links carry ?exam=demo-f
    expect(hrefs.filter((h) => h === '/course/overview?exam=demo-f')).toHaveLength(2);
  });

  it('clicking ANY exam row (including the already-ticked row) posts source="account_menu" to /api/exam-choice, closes the popover, and navigates to redirectTo', async () => {
    const fetchSpy = vi.fn(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { exam: string; source: string };
      return {
        ok: true,
        json: async () => ({
          ok: true,
          exam: parsed.exam,
          redirectTo: `/course?exam=${parsed.exam}`,
        }),
      };
    });
    const assignSpy = vi.fn();
    const hidePopoverSpy = vi.fn();

    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('window', { location: { assign: assignSpy } });

    const actualReact = await vi.importActual<typeof import('react')>('react');
    const stateSlots: unknown[] = [];
    let cursor = 0;

    vi.resetModules();
    vi.doMock('react', () => ({
      ...actualReact,
      default: actualReact,
      useId: () => 'r1',
      useEffect: () => {},
      useRef: () => ({ current: { hidePopover: hidePopoverSpy, showPopover: vi.fn() } }),
      useState: <T,>(initial: T | (() => T)) => {
        const idx = cursor++;
        if (!(idx in stateSlots)) {
          stateSlots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
        }
        const setState = (update: T | ((prev: T) => T)) => {
          stateSlots[idx] =
            typeof update === 'function'
              ? (update as (prev: T) => T)(stateSlots[idx] as T)
              : update;
        };
        return [stateSlots[idx] as T, setState];
      },
    }));

    const { TopNav: InteractiveTopNav } = await import('@/components/chrome/TopNav');
    const renderNav = () => {
      cursor = 0;
      return InteractiveTopNav({
        learnerEmail: 'learner@example.com',
        examCode: 'ccar-f',
        showExamParam: true,
        openExams: TWO_OPEN_NAV_EXAMS,
      });
    };

    // 1. Click the ALREADY-TICKED row (`ccar-f`)
    let tree = renderNav();
    let examButtons = findElementsInTree(
      tree,
      (el) => el.type === 'button' && el.props.className === 'lesson-menu-item justify-between'
    );
    expect(examButtons).toHaveLength(2);
    expect(examButtons[0].props['aria-current']).toBe('true');

    (examButtons[0].props.onClick as () => void)();

    await vi.waitFor(() => {
      expect(assignSpy).toHaveBeenNthCalledWith(1, '/course?exam=ccar-f');
    });
    expect(fetchSpy).toHaveBeenNthCalledWith(
      1,
      '/api/exam-choice',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ exam: 'ccar-f', source: 'account_menu' }),
      })
    );
    expect(hidePopoverSpy).toHaveBeenCalledTimes(1);

    // 2. Click the UNTICKED row (`demo-f`)
    tree = renderNav();
    examButtons = findElementsInTree(
      tree,
      (el) => el.type === 'button' && el.props.className === 'lesson-menu-item justify-between'
    );
    (examButtons[1].props.onClick as () => void)();

    await vi.waitFor(() => {
      expect(assignSpy).toHaveBeenNthCalledWith(2, '/course?exam=demo-f');
    });
    expect(fetchSpy).toHaveBeenNthCalledWith(
      2,
      '/api/exam-choice',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ exam: 'demo-f', source: 'account_menu' }),
      })
    );
    expect(hidePopoverSpy).toHaveBeenCalledTimes(2);
  });

  it('ticks the active exam across Home, multi-exam routes (/course, /course/overview, /mocks, /questions), single-exam content routes (Topic, Lesson), and open-course Attempt routes (Results, Debrief)', () => {
    const cases: Array<{ name: string; html: string; expectedExam: 'ccar-f' | 'demo-f' }> = [
      {
        name: 'Home (/) signed-in',
        expectedExam: 'demo-f',
        html: renderToStaticMarkup(
          React.createElement(LandingPage, {
            learner: { email: 'learner@example.com' },
            examCode: 'demo-f',
            showExamParam: true,
            openExams: TWO_OPEN_HOME_EXAMS,
          })
        ),
      },
      {
        name: '/course',
        expectedExam: 'demo-f',
        html: renderToStaticMarkup(
          React.createElement(CourseHomeView, {
            data: makeCourseHomeDto('demo-f'),
            learnerEmail: 'learner@example.com',
            examId: 'demo-f',
            showExamParam: true,
            openExams: TWO_OPEN_NAV_EXAMS,
          })
        ),
      },
      {
        name: '/course/overview signed-in',
        expectedExam: 'demo-f',
        html: renderToStaticMarkup(
          React.createElement(CourseOverviewView, {
            isAuthenticated: true,
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
            openExams: TWO_OPEN_NAV_EXAMS,
          })
        ),
      },
      {
        name: '/mocks',
        expectedExam: 'demo-f',
        html: renderToStaticMarkup(
          React.createElement(MockExamsIndexView, {
            data: makeMockIndexDto(),
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
            openExams: TWO_OPEN_NAV_EXAMS,
          })
        ),
      },
      {
        name: '/questions workspace',
        expectedExam: 'demo-f',
        html: renderToStaticMarkup(
          React.createElement(RecallQuestionsWorkspace, {
            initialSession: makeRecallSession('demo-f'),
            initialMessages: [],
            initialCitations: [],
            learnerEmail: 'learner@example.com',
            examId: 'demo-f',
            showExamParam: true,
            openExams: TWO_OPEN_NAV_EXAMS,
            courseHref: '/course?exam=demo-f',
          })
        ),
      },
      {
        name: '/topics/[topicId]',
        expectedExam: 'demo-f',
        html: renderToStaticMarkup(
          React.createElement(TopicDetailView, {
            detail: makeTopicDetailDto(),
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
            openExams: TWO_OPEN_NAV_EXAMS,
          })
        ),
      },
      {
        name: '/lessons/[lessonId] signed-in',
        expectedExam: 'demo-f',
        html: renderToStaticMarkup(
          React.createElement(ProductionLessonWorkspace, {
            lessonId: 'demof-lesson-own',
            learnerEmail: 'learner@example.com',
            isGuest: false,
            initialExam: 'demo-f',
            showExamParam: true,
            openExams: TWO_OPEN_NAV_EXAMS,
          })
        ),
      },
      {
        name: '/attempts/[attemptId]/results (Topic Test, open course)',
        expectedExam: 'demo-f',
        html: renderToStaticMarkup(
          React.createElement(TopicTestResultsView, {
            results: makeAttemptResults('topic_test', 'demo-f', true),
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
            isCourseOpen: true,
            openExams: TWO_OPEN_NAV_EXAMS,
          })
        ),
      },
      {
        name: '/attempts/[attemptId]/results (Mock Exam, open course)',
        expectedExam: 'demo-f',
        html: renderToStaticMarkup(
          React.createElement(MockExamResultsView, {
            results: makeAttemptResults('mock_exam', 'demo-f', true),
            mockMeta: makeMockMeta(),
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
            isCourseOpen: true,
            openExams: TWO_OPEN_NAV_EXAMS,
          })
        ),
      },
      {
        name: '/attempts/[attemptId]/debrief (Debrief workspace, open course)',
        expectedExam: 'demo-f',
        html: renderToStaticMarkup(
          React.createElement(DebriefWorkspace, {
            attemptId: 'att_mock_1',
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
            isCourseOpen: true,
            openExams: TWO_OPEN_NAV_EXAMS,
          })
        ),
      },
    ];

    for (const c of cases) {
      const menuHtml = extractAccountMenuHtml(c.html);
      const rows = extractExamSwitcherButtons(menuHtml);
      expect(rows, `${c.name}: exam rows`).toEqual([
        {
          label: 'Architect – Foundations',
          isCurrent: c.expectedExam === 'ccar-f',
          hasCheckSvg: c.expectedExam === 'ccar-f',
        },
        {
          label: 'Demo – Foundations',
          isCurrent: c.expectedExam === 'demo-f',
          hasCheckSvg: c.expectedExam === 'demo-f',
        },
      ]);

      const hrefs = extractNavAndAccountHrefs(c.html);
      expect(hrefs, `${c.name}: Course link`).toContain(`/course?exam=${c.expectedExam}`);
      expect(hrefs, `${c.name}: Mock exams link`).toContain(`/mocks?exam=${c.expectedExam}`);
      expect(
        hrefs.filter((h) => h === `/course/overview?exam=${c.expectedExam}`),
        `${c.name}: desktop + phone-only About links`
      ).toHaveLength(2);
    }
  });

  it('on closed-course Attempt pages (Topic Test Results, Mock Exam Results, Debrief Workspace, and abandoned Debrief TopNav), lists remaining openExams with NO row ticked and bare TopNav links (including phone-only About)', () => {
    const remainingOpen: readonly TopNavExamOption[] = [
      { examCode: 'ccar-f', shortName: 'Architect – Foundations' },
      { examCode: 'ccdv-f', shortName: 'Developer – Foundations' },
    ];

    const closedCases: Array<{ name: string; html: string }> = [
      {
        name: 'Closed Topic Test Results',
        html: renderToStaticMarkup(
          React.createElement(TopicTestResultsView, {
            results: makeAttemptResults('topic_test', 'demo-f', false),
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
            isCourseOpen: false,
            openExams: remainingOpen,
          })
        ),
      },
      {
        name: 'Closed Mock Exam Results',
        html: renderToStaticMarkup(
          React.createElement(MockExamResultsView, {
            results: makeAttemptResults('mock_exam', 'demo-f', false),
            mockMeta: makeMockMeta(),
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
            isCourseOpen: false,
            openExams: remainingOpen,
          })
        ),
      },
      {
        name: 'Closed Debrief Workspace',
        html: renderToStaticMarkup(
          React.createElement(DebriefWorkspace, {
            attemptId: 'att_closed_1',
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: true,
            isCourseOpen: false,
            openExams: remainingOpen,
          })
        ),
      },
      {
        name: 'Closed Abandoned Debrief TopNav',
        html: renderToStaticMarkup(
          React.createElement(TopNav, {
            learnerEmail: 'learner@example.com',
            examCode: 'demo-f',
            showExamParam: false,
            openExams: remainingOpen,
          })
        ),
      },
    ];

    for (const c of closedCases) {
      const menuHtml = extractAccountMenuHtml(c.html);
      expect(extractExamSwitcherButtons(menuHtml), `${c.name}: unticked open rows`).toEqual([
        { label: 'Architect – Foundations', isCurrent: false, hasCheckSvg: false },
        { label: 'Developer – Foundations', isCurrent: false, hasCheckSvg: false },
      ]);
      expect(menuHtml).not.toContain('aria-current="true"');

      const hrefs = extractNavAndAccountHrefs(c.html);
      expect(hrefs, `${c.name}: bare /course`).toContain('/course');
      expect(hrefs, `${c.name}: bare /mocks`).toContain('/mocks');
      expect(
        hrefs.filter((h) => h === '/course/overview'),
        `${c.name}: bare desktop + phone-only /course/overview`
      ).toHaveLength(2);
      expect(hrefs.some((h) => h.includes('exam='))).toBe(false);
    }
  });

  it('wires openExams to TopNav across all server-rendered single-exam & conflict routes while keeping not-found pages as single-course fallbacks', () => {
    const repoRoot = process.cwd();
    const wiredServerPages = [
      'src/app/page.tsx',
      'src/app/course/page.tsx',
      'src/app/course/overview/page.tsx',
      'src/app/mocks/page.tsx',
      'src/app/questions/page.tsx',
      'src/app/mocks/[formId]/page.tsx',
      'src/app/topics/[topicId]/page.tsx',
      'src/app/topics/[topicId]/tests/[formId]/page.tsx',
      'src/app/lessons/[lessonId]/page.tsx',
      'src/app/attempts/[attemptId]/results/page.tsx',
      'src/app/attempts/[attemptId]/debrief/page.tsx',
    ];
    for (const relPath of wiredServerPages) {
      const src = fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
      expect(src, `${relPath} must pass openExams`).toContain('openExams=');
    }

    for (const fallbackPath of [
      'src/app/topics/[topicId]/not-found.tsx',
      'src/app/lessons/[lessonId]/not-found.tsx',
    ]) {
      const src = fs.readFileSync(path.join(repoRoot, fallbackPath), 'utf8');
      expect(src, `${fallbackPath} stays single-course fallback`).not.toContain('openExams=');
    }
  });
});
