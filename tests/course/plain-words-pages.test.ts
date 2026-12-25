import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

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

import {
  basicCatalog,
  Catalog,
  ComponentContext,
  MessageProcessor,
  type ComponentApi,
  type ProcessableMessage,
} from '@a2ui/web_core/v1_0';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { DebriefSummaryView } from '@/components/a2ui/widgets/DebriefSummary';
import { SurfaceErrorFallback } from '@/components/a2ui/SurfaceErrorBoundary';
import { compileDebriefSummarySurface } from '@/lib/a2ui/server-compiler';
import {
  DEBRIEF_SERVER_BUILT_NOTICE,
  DEBRIEF_UNGRADED_DRILLS_NOTE,
  MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE,
  type DebriefMockSummaryDTO,
  type DebriefSummaryDTO,
} from '@/lib/debrief/types';
import { CourseHomeView } from '@/components/course/CourseHomeView';
import { CourseOverviewView } from '@/components/course/CourseOverviewView';
import { TopicDetailView } from '@/components/course/TopicDetailView';
import { TopicTestBriefingView } from '@/components/assessments/TopicTestBriefingView';
import { TopicTestRunner } from '@/components/assessments/TopicTestRunner';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import { MockExamsIndexView } from '@/components/mocks/MockExamsIndexView';
import { MockExamBriefingView } from '@/components/mocks/MockExamBriefingView';
import { MockExamRunner } from '@/components/mocks/MockExamRunner';
import { MockExamResultsView } from '@/components/results/MockExamResultsView';
import { MockTriagePanel } from '@/components/debrief/MockTriagePanel';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { AssessmentLockBanner } from '@/components/lesson/AssessmentLockBanner';
import { DegradationNotice } from '@/components/lesson/DegradationNotice';
import type { CourseHomeDTO, TopicDetailDTO } from '@/lib/course/home-service';
import type {
  ActiveAttemptDetailDTO,
  AssessmentBriefingDTO,
  AttemptResultsDTO,
} from '@/lib/assessments/types';
import type {
  MockExamBriefingDTO,
  MockExamIndexDTO,
  MockResultMetadataDTO,
} from '@/lib/mocks/types';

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

function countOccurrences(text: string, needle: string): number {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return (text.match(new RegExp(escaped, 'gi')) ?? []).length;
}

const BANNED_UI_PATTERNS: ReadonlyArray<{ name: string; regex: RegExp }> = [
  { name: '$0', regex: /\$0\b/ },
  { name: 'deterministic', regex: /\bdeterministic\b/i },
  { name: 'DAG', regex: /\bDAG\b/ },
  { name: 'TS N.N', regex: /\bTS\s+[1-5]\.\d/ },
  { name: 'archetype', regex: /\barchetype\b/i },
  { name: 'synced/unsynced', regex: /\b(?:un)?synced\b/i },
  { name: 'Stage', regex: /\bStage\b/ },
  { name: 'Domain code D1..D5', regex: /\bD[1-5]\b/ },
  { name: 'Task Statement', regex: /\bTask Statements?\b/i },
  { name: 'Unassisted', regex: /\bunassisted\b/i },
  { name: 'Not Started (Title Case)', regex: /\bNot Started\b/ },
  { name: 'Needs Review (Title Case)', regex: /\bNeeds Review\b/ },
  { name: 'Developing', regex: /\bDeveloping\b/ },
  { name: 'Debrief', regex: /\bDebrief\b/ },
  { name: 'Drill', regex: /\bDrills?\b/ },
  { name: 'Course overview', regex: /\bCourse overview\b/i },
  { name: 'Server-built', regex: /\bServer-built\b/i },
  { name: 'Mastery (internal label)', regex: /\bMastery\b/ },
  { name: 'Topic Test (Title Case)', regex: /\bTopic Tests?\b/ },
  { name: 'Mock Exam (Title Case)', regex: /\bMock Exams\b|\bMock Exam(?!\s+[1-4]\b)\b/ },
  { name: 'Obj shorthand', regex: /\bObj\s+[1-5]\./ },
  { name: 'widget', regex: /\bwidget\b/i },
];

function assertPlainLearnerText(pageName: string, html: string): void {
  const text = stripHtml(html);
  expect(
    countOccurrences(text, 'CCAR-F v1.2'),
    `${pageName}: "CCAR-F v1.2" must appear at most once`
  ).toBeLessThanOrEqual(1);

  for (const { name, regex } of BANNED_UI_PATTERNS) {
    expect(text, `${pageName} leaked banned/internal term "${name}"`).not.toMatch(regex);
  }
}

const sampleCourseHome: CourseHomeDTO = {
  learnerId: 'lrn_1',
  contentReleaseId: 'rel_1',
  serverNow: '2026-12-25T00:00:00.000Z',
  activeAttempt: null,
  course: {
    courseId: 'ccar-f-v1.2',
    title: 'Claude Certified Architect – Foundations',
    examCode: 'CCA-F',
    examGuideVersion: '1.2',
    summary: 'Interactive preparation course.',
  },
  primaryAction: {
    kind: 'continue_lesson',
    isBrandNewLearner: false,
    headline: 'Pick up where you left off.',
    description: 'Continue How an agent knows when to stop with the Tutor.',
    ctaLabel: 'Continue How an agent knows when to stop',
    ctaHref: '/lessons/topic-1-1-lesson-1',
    lessonId: 'topic-1-1-lesson-1',
    topicId: 'topic-1-1',
    attemptId: null,
    secondaryActions: [
      { kind: 'topic_detail', label: 'View topic', href: '/topics/topic-1-1' },
      { kind: 'course_overview', label: 'About the exam', href: '/course/overview' },
    ],
  },
  openReviewFlags: [
    {
      taskStatementId: '1.1',
      taskStatementTitle: 'Design and implement agentic loops',
      topicId: 'topic-1-1',
      topicTitle: 'How agent loops work',
      domainId: 'd1',
      domainCode: 'D1',
      domainTitle: 'Agentic Architecture & Orchestration',
      lastCorrect: 1,
      lastTotal: 3,
      lastAccuracyPct: 33.3,
      sourceAttemptId: 'att_m1',
      sourceStableFormId: 'mock-exam-1',
      raisedAt: '2026-12-24T00:00:00.000Z',
      topicHref: '/topics/topic-1-1',
    },
  ],
  examDomains: [
    {
      domainId: 'd1',
      code: 'D1',
      title: 'Agentic Architecture & Orchestration',
      weightPercent: 27,
      displayOrder: 1,
      taskStatementRange: '1.1–1.7',
      plannedTopicCount: 4,
      hasPublishedContent: true,
      totalLessons: 2,
      completedLessons: 1,
      inProgressLessons: 1,
      mastery: {
        band: 'developing',
        bandLabel: 'Almost there',
        accuracyPct: 70,
        coveredSlots: 6,
        requiredSlots: 8,
        correctSlots: 4,
      },
      openReviewFlagCount: 1,
      openReviewFlags: [],
      topics: [
        {
          topicId: 'topic-1-1',
          domainId: 'd1',
          title: 'How agent loops work',
          summary: 'Build reliable loops around stop_reason.',
          displayOrder: 1,
          taskStatementIds: ['1.1'],
          totalLessons: 2,
          completedLessons: 1,
          inProgressLessons: 1,
          notStartedLessons: 0,
          topicTestCount: 1,
          hasSplitTopicTests: false,
          href: '/topics/topic-1-1',
          unlocked: true,
          mastery: {
            band: 'needs_review',
            bandLabel: 'Needs review',
            accuracyPct: 50,
            coveredSlots: 4,
            requiredSlots: 8,
            correctSlots: 2,
          },
          openReviewFlags: [
            {
              taskStatementId: '1.1',
              taskStatementTitle: 'Design and implement agentic loops',
              topicId: 'topic-1-1',
              topicTitle: 'How agent loops work',
              domainId: 'd1',
              domainCode: 'D1',
              domainTitle: 'Agentic Architecture & Orchestration',
              lastCorrect: 1,
              lastTotal: 3,
              lastAccuracyPct: 33.3,
              sourceAttemptId: 'att_m1',
              sourceStableFormId: 'mock-exam-1',
              raisedAt: '2026-12-24T00:00:00.000Z',
              topicHref: '/topics/topic-1-1',
            },
          ],
          lessons: [
            {
              lessonId: 'topic-1-1-lesson-1',
              title: 'How an agent knows when to stop',
              slug: 'topic-1-1-lesson-1',
              displayOrder: 1,
              isLab: false,
              status: 'in_progress',
              href: '/lessons/topic-1-1-lesson-1',
              unlocked: true,
            },
            {
              lessonId: 'topic-1-1-lesson-2',
              title: 'Debugging a stuck agent loop',
              slug: 'topic-1-1-lesson-2',
              displayOrder: 2,
              isLab: false,
              status: 'completed',
              href: '/lessons/topic-1-1-lesson-2',
              unlocked: true,
            },
          ],
          topicTests: [
            {
              formId: 'tt-1-1-end',
              stableFormId: 'tt-1-1-end',
              title: 'Topic 1.1 Test: Agentic Loops',
              formRole: 'end_of_topic',
              splitLabel: null,
              displayOrder: 1,
              itemCount: 6,
              href: '/topics/topic-1-1/tests/tt-1-1-end',
              unlocked: true,
            },
          ],
        },
      ],
    },
  ],
  mockExams: [
    {
      formId: 'mock-exam-1',
      stableFormId: 'mock-exam-1',
      title: 'Mock Exam 1',
      timeLimitSeconds: 7200,
      scenarioCount: 4,
      itemCount: 60,
      displayOrder: 1,
      description: 'Optional baseline or full-length timed mock exam across 4 enterprise scenarios.',
      isPublished: true,
      href: '/mocks/mock-exam-1',
      unlocked: true,
      firstAttemptScore: null,
      practiceCount: 0,
      isActiveAttempt: false,
      activeAttemptId: null,
    },
  ],
  totals: {
    publishedTopics: 1,
    publishedLessons: 2,
    completedLessons: 1,
    inProgressLessons: 1,
  },
};

describe('Ticket #65 — Rendered pages use plain glossary words and meet every AC', () => {
  it('Course Home renders one main button, overall progress, a plain list of Topics and Lessons, and none of the banned strings', () => {
    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: sampleCourseHome,
        learnerEmail: 'learner@example.com',
      })
    );

    // Exactly one .btn-primary
    const primaryMatches = html.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? [];
    expect(primaryMatches).toHaveLength(1);

    // Overall progress + plain list of Topics AND Lessons
    const text = stripHtml(html);
    expect(text).toContain('1 / 2');
    expect(text).toContain('How agent loops work');
    expect(text).toContain('How an agent knows when to stop');
    expect(text).toContain('Debugging a stuck agent loop');
    expect(html).toContain('/lessons/topic-1-1-lesson-1');
    expect(html).toContain('/lessons/topic-1-1-lesson-2');

    // Explicitly banned v1 strings from AC 2
    expect(text).not.toContain('Task Statements 1.1–1.7');
    expect(text).not.toContain('Topic Test slots covered');
    expect(text).not.toContain('Every Topic, Lesson, and Topic Test is unlocked');

    assertPlainLearnerText('Course Home', html);
  });

  it('About the exam (/course/overview) keeps exam objectives & weights, uses plain words, and shows "CCAR-F v1.2" at most once', () => {
    const html = renderToStaticMarkup(
      React.createElement(CourseOverviewView, {
        learnerEmail: 'learner@example.com',
        starterLessonHref: '/lessons/topic-1-1-lesson-1',
        starterLessonLabel: 'Start How an agent knows when to stop',
        domainObjectives: {
          d1: [
            {
              taskStatementId: '1.1',
              title: 'Design and implement agentic loops for autonomous task execution',
            },
          ],
        },
      })
    );

    const text = stripHtml(html);
    expect(text).toContain('About the exam');
    expect(text).toContain('27% of the exam');
    expect(text).toContain('18% of the exam');
    expect(text).toContain('20% of the exam');
    expect(text).toContain('15% of the exam');
    expect(text).toContain('Exam objective 1.1');
    expect(text).toContain('Design and implement agentic loops for autonomous task execution');
    expect(countOccurrences(text, 'CCAR-F v1.2')).toBe(1);

    assertPlainLearnerText('About the exam', html);
  });

  it('Topic Detail removes "0 / 8 Topic Test slots covered", "D1", "Stage", and uses learner labels', () => {
    const detail: TopicDetailDTO = {
      learnerId: 'lrn_1',
      contentReleaseId: 'rel_1',
      examDomain: {
        domainId: 'd1',
        code: 'D1',
        title: 'Agentic Architecture & Orchestration',
        weightPercent: 27,
        displayOrder: 1,
      },
      topic: {
        topicId: 'topic-1-1',
        title: 'How agent loops work',
        summary: 'Build reliable loops around stop_reason.',
        displayOrder: 1,
        taskStatementIds: ['1.1'],
        unlocked: true,
      },
      mastery: {
        band: 'not_started',
        bandLabel: 'Not started',
        accuracyPct: null,
        coveredSlots: 0,
        requiredSlots: 8,
        correctSlots: 0,
      },
      openReviewFlags: sampleCourseHome.openReviewFlags,
      taskStatements: [
        {
          taskStatementId: '1.1',
          title: 'Design and implement agentic loops',
          description: 'Inspect stop_reason on every turn.',
          examGuideVersion: '1.2',
          isV12Addition: false,
        },
      ],
      progressSummary: {
        totalLessons: 2,
        completedLessons: 0,
        inProgressLessons: 1,
        notStartedLessons: 1,
      },
      primaryAction: {
        kind: 'continue_lesson',
        ctaLabel: 'Continue How an agent knows when to stop',
        ctaHref: '/lessons/topic-1-1-lesson-1',
        description: 'Pick up where you left off.',
      },
      lessons: [
        {
          lessonId: 'topic-1-1-lesson-1',
          title: 'How an agent knows when to stop',
          slug: 'topic-1-1-lesson-1',
          displayOrder: 1,
          isLab: false,
          status: 'in_progress',
          currentBeatIndex: 1,
          totalBeats: 4,
          completedAt: null,
          updatedAt: '2026-12-25T00:00:00.000Z',
          href: '/lessons/topic-1-1-lesson-1',
          unlocked: true,
        },
      ],
      topicTests: [
        {
          formId: 'tt-1-1-end',
          stableFormId: 'tt-1-1-end',
          title: 'Topic 1.1 Test: Agentic Loops',
          slug: 'tt-1-1-end',
          formRole: 'end_of_topic',
          splitLabel: null,
          displayOrder: 1,
          itemCount: 6,
          description: 'Unassisted Topic Test covering Task Statement 1.1.',
          timingPolicy: 'untimed',
          assistancePolicy: 'unassisted',
          href: '/topics/topic-1-1/tests/tt-1-1-end',
          unlocked: true,
        },
      ],
      pastAttempts: [
        {
          attemptId: 'att_1',
          formId: 'tt-1-1-end',
          formTitle: 'Topic 1.1 Test: Agentic Loops',
          status: 'submitted',
          submittedAt: '2026-12-24T00:00:00.000Z',
          correctCount: 4,
          totalItems: 6,
          unansweredCount: 0,
          accuracyPct: 66.7,
          elapsedSeconds: 180,
          resultsUrl: '/attempts/att_1/results',
          hasDebriefSession: true,
          debriefUrl: '/attempts/att_1/debrief',
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(TopicDetailView, {
        detail,
        learnerEmail: 'learner@example.com',
      })
    );
    const text = stripHtml(html);

    expect(text).not.toContain('0 / 8');
    expect(text).not.toContain('Topic Test slots covered');
    expect(text).toContain('27% of the exam');
    expect(text).toContain('Exam objective 1.1');
    expect(text).toContain('Without the Tutor');

    assertPlainLearnerText('Topic Detail', html);
  });

  it('Topic Test start page states question count, no time limit, and Tutor off in <= 2 sentences with plain words', () => {
    const briefing: AssessmentBriefingDTO = {
      formId: 'tt-1-1-end',
      stableFormId: 'tt-1-1-end',
      formKind: 'topic_test',
      formRole: 'end_of_topic',
      topicId: 'topic-1-1',
      topicTitle: 'How agent loops work',
      title: 'Topic 1.1 Test: Agentic Loops',
      description: 'Unassisted Topic Test covering Task Statement 1.1.',
      questionCount: 6,
      timeLimitMinutes: null,
      timingPolicy: 'untimed',
      unassistedPolicySummary:
        'This topic test has 6 multiple-choice questions with no time limit. The Tutor is off until you finish.',
      pastAttempts: [],
      activeAttempt: null,
      activeTutorTurn: null,
    };

    const html =
      renderToStaticMarkup(
        React.createElement(TopicTestBriefingView, {
          initialBriefing: briefing,
          topicId: 'topic-1-1',
        })
      ) + renderToStaticMarkup(React.createElement(SiteFooter));

    const text = stripHtml(html);
    expect(text).toContain('6 multiple-choice questions');
    expect(text).toContain('no time limit');
    expect(text).toContain('Tutor is off until you finish');

    // Policy summary container has at most 2 sentences
    const policyMatch = html.match(/data-testid="briefing-policy-summary"[^>]*>([\s\S]*?)<\/(?:p|div|dl)>/);
    expect(policyMatch).not.toBeNull();
    const policyText = stripHtml(policyMatch![1]);
    const sentences = policyText
      .split(/[.!?]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    expect(sentences.length).toBeLessThanOrEqual(2);

    assertPlainLearnerText('Topic Test Briefing', html);
  });

  it('Topic Test Runner, Mock Exam Runner, Results, Mocks Index/Briefing, Mock Triage, Lock Banner, and Degradation Notice use plain glossary words', () => {
    const sampleResults: AttemptResultsDTO = {
      attemptId: 'att_1',
      learnerId: 'lrn_1',
      formId: 'tt-1-1-end',
      formKind: 'topic_test',
      topicId: 'topic-1-1',
      topicTitle: 'How agent loops work',
      title: 'Topic 1.1 Test: Agentic Loops',
      pinnedContentReleaseId: 'rel_1',
      status: 'submitted',
      startedAt: '2026-12-25T00:00:00.000Z',
      submittedAt: '2026-12-25T00:05:00.000Z',
      gradedAt: '2026-12-25T00:05:00.000Z',
      totalItems: 1,
      answeredCount: 1,
      correctCount: 0,
      missedCount: 1,
      unansweredCount: 0,
      flaggedCount: 0,
      accuracyPct: 0,
      elapsedSeconds: 300,
      defaultFilter: 'missed',
      deterministicCostLabel: 'Instant score',
      returnUrl: '/topics/topic-1-1/tests/tt-1-1-end',
      topicUrl: '/topics/topic-1-1',
      debriefUrl: '/attempts/att_1/debrief',
      topicBreakdown: [
        {
          topicId: 'topic-1-1',
          title: 'How agent loops work',
          domainId: 'd1',
          correct: 0,
          total: 1,
          accuracyPct: 0,
          belowThreshold: true,
        },
      ],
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
      masteryDelta: {
        appliesToMastery: true,
        topic: {
          id: 'topic-1-1',
          title: 'How agent loops work',
          before: {
            band: 'not_started',
            bandLabel: 'Not started',
            accuracyPct: null,
            coveredSlots: 0,
            requiredSlots: 6,
            correctSlots: 0,
          },
          after: {
            band: 'needs_review',
            bandLabel: 'Needs review',
            accuracyPct: 0,
            coveredSlots: 6,
            requiredSlots: 6,
            correctSlots: 0,
          },
          bandChanged: true,
          accuracyChanged: true,
        },
        examDomain: null,
      },
      items: [
        {
          itemPosition: 0,
          itemId: 'item_1',
          itemRevisionId: 'rev_1',
          slotId: 'slot_1',
          domainId: 'd1',
          topicId: 'topic-1-1',
          primaryTaskStatementId: '1.1',
          selectedOptionId: 'opt_a1b2c3d4',
          selectedDisplayLetter: 'A',
          correctOptionId: 'opt_e5f6g7h8',
          correctDisplayLetter: 'B',
          isCorrect: false,
          isUnanswered: false,
          flagged: false,
          stemMarkdown: 'What stops the loop?',
          options: [
            {
              displayLetter: 'A',
              optionId: 'opt_a1b2c3d4',
              textMarkdown: 'Option A',
              rationale: 'Incorrect.',
              isCorrect: false,
              isSelected: true,
            },
            {
              displayLetter: 'B',
              optionId: 'opt_e5f6g7h8',
              textMarkdown: 'Option B',
              rationale: 'Correct.',
              isCorrect: true,
              isSelected: false,
            },
          ],
          explanationSummary: 'Check stop_reason.',
          sourceRefs: [],
        },
      ],
    };

    const topicResultsHtml = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results: sampleResults,
        learnerEmail: 'learner@example.com',
      })
    );
    assertPlainLearnerText('Topic Test Results', topicResultsHtml);
    expect(stripHtml(topicResultsHtml)).toContain('Go over your mistakes');
    expect(stripHtml(topicResultsHtml)).toContain('Exam objective 1.1');

    const mockMeta: MockResultMetadataDTO = {
      attemptId: 'att_m1',
      stableFormId: 'mock-exam-1',
      attemptKind: 'first_attempt',
      isFirstAttempt: true,
      isPractice: false,
      autoSubmittedOnExpiry: false,
      domainBreakdown: [
        {
          domainId: 'd1',
          code: 'D1',
          title: 'Agentic Architecture & Orchestration',
          weightPercent: 27,
          correct: 10,
          total: 16,
          accuracyPct: 62.5,
          belowThreshold: true,
        },
      ],
      scenarioBreakdown: [
        {
          scenarioId: 's1',
          title: 'Customer Support',
          archetype: 'A1',
          displayOrder: 1,
          correct: 10,
          total: 15,
          accuracyPct: 66.7,
        },
      ],
      scenarios: [
        {
          scenarioId: 's1',
          archetype: 'A1',
          title: 'Customer Support',
          bodyMarkdown: 'Support scenario.',
          artifacts: [],
          displayOrder: 1,
        },
      ],
      itemScenarioByPosition: { 0: 's1' },
      reviewSuggestionsRaised: [
        {
          taskStatementId: '1.1',
          title: 'Design and implement agentic loops',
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
      recordedAt: '2026-12-25T00:05:00.000Z',
    };

    const mockResultsHtml = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: { ...sampleResults, formKind: 'mock_exam', title: 'Mock Exam 1' },
        mockMeta,
        learnerEmail: 'learner@example.com',
      })
    );
    assertPlainLearnerText('Mock Exam Results', mockResultsHtml);
    expect(stripHtml(mockResultsHtml)).toContain('27% of the exam');
    expect(stripHtml(mockResultsHtml)).toContain('Go over your mistakes');

    const mockIndexData: MockExamIndexDTO = {
      learnerId: 'lrn_1',
      contentReleaseId: 'rel_1',
      activeAttempt: null,
      allDomainsMastered: false,
      readinessGaps: [],
      openReviewFlags: sampleCourseHome.openReviewFlags,
      mocks: [
        {
          formId: 'mock-exam-1',
          stableFormId: 'mock-exam-1',
          title: 'Mock Exam 1',
          description: 'Optional baseline mock exam.',
          displayOrder: 1,
          timeLimitSeconds: 7200,
          timeLimitMinutes: 120,
          scenarioCount: 4,
          itemCount: 60,
          isPublished: true,
          isColdBaselineForm: true,
          href: '/mocks/mock-exam-1',
          unlocked: true,
          firstAttempt: {
            attemptId: 'att_m1',
            overallCorrect: 40,
            overallTotal: 60,
            overallAccuracyPct: 66.7,
            autoSubmittedOnExpiry: false,
            domainBreakdown: mockMeta.domainBreakdown,
            recordedAt: '2026-12-25T00:05:00.000Z',
            resultsUrl: '/attempts/att_m1/results',
          },
          practiceCount: 0,
          latestPracticeAttempt: null,
          activeAttempt: null,
        },
      ],
    };
    const mockIndexHtml = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, {
        data: mockIndexData,
        learnerEmail: 'learner@example.com',
      })
    );
    assertPlainLearnerText('Mock Exams Index', mockIndexHtml);

    const mockBriefingData: MockExamBriefingDTO = {
      formId: 'mock-exam-2',
      stableFormId: 'mock-exam-2',
      title: 'Mock Exam 2',
      description: 'Original 60-question timed mock exam.',
      displayOrder: 2,
      questionCount: 60,
      scenarioCount: 4,
      timeLimitMinutes: 120,
      timeLimitSeconds: 7200,
      timingPolicy: 'timed',
      unassistedPolicySummary:
        'This mock exam has 60 questions and a strict 120-minute timer with no pause. The Tutor is off until you finish.',
      isPublished: true,
      isColdBaselineForm: false,
      nextAttemptKind: 'first_attempt',
      firstAttemptScore: null,
      practiceCount: 0,
      showReadinessWarning: true,
      readinessGaps: [
        {
          kind: 'domain_below_mastered',
          id: 'd1',
          label: 'Agentic Architecture & Orchestration',
          detail: 'Almost there (70%) · below 80% target',
          href: '/topics/topic-1-1',
          domainId: 'd1',
          topicId: 'topic-1-1',
          taskStatementId: null,
        },
      ],
      pastAttempts: [],
      activeAttempt: null,
      activeTutorTurn: null,
    };
    const mockBriefingHtml =
      renderToStaticMarkup(
        React.createElement(MockExamBriefingView, { initialBriefing: mockBriefingData })
      ) + renderToStaticMarkup(React.createElement(SiteFooter));
    assertPlainLearnerText('Mock Exam Briefing', mockBriefingHtml);

    const activeAttempt: ActiveAttemptDetailDTO = {
      attemptId: 'att_run',
      learnerId: 'lrn_1',
      formId: 'tt-1-1-end',
      formKind: 'topic_test',
      topicId: 'topic-1-1',
      title: 'Topic 1.1 Test: Agentic Loops',
      description: '',
      pinnedContentReleaseId: 'rel_1',
      status: 'in_progress',
      startedAt: '2026-12-25T00:00:00.000Z',
      expiresAt: null,
      submittedAt: null,
      abandonedAt: null,
      questionCount: 1,
      answeredCount: 0,
      flaggedCount: 0,
      returnUrl: '/topics/topic-1-1/tests/tt-1-1-end',
      resultsUrl: '/attempts/att_run/results',
      items: [
        {
          itemPosition: 0,
          itemId: 'item_1',
          itemRevisionId: 'rev_1',
          slotId: 'slot_1',
          scenarioId: null,
          stemMarkdown: 'Question stem?',
          options: [
            { displayLetter: 'A', optionId: 'opt_a1b2c3d4', textMarkdown: 'Option A', displayOrder: 0 },
          ],
          response: { selectedOptionId: null, flagged: false, sequenceRev: 0, updatedAt: null },
        },
      ],
    };
    const topicRunnerHtml = renderToStaticMarkup(
      React.createElement(TopicTestRunner, { initialAttempt: activeAttempt })
    );
    assertPlainLearnerText('Topic Test Runner', topicRunnerHtml);

    const mockRunnerHtml = renderToStaticMarkup(
      React.createElement(MockExamRunner, {
        initialAttempt: {
          ...activeAttempt,
          formKind: 'mock_exam',
          title: 'Mock Exam 1',
          expiresAt: '2026-12-25T02:00:00.000Z',
          serverNow: '2026-12-25T00:00:00.000Z',
          scenarios: mockMeta.scenarios,
          items: [{ ...activeAttempt.items[0], scenarioId: 's1' }],
        },
      })
    );
    assertPlainLearnerText('Mock Exam Runner', mockRunnerHtml);

    const triageSummary: DebriefMockSummaryDTO = {
      stableFormId: 'mock-exam-1',
      attemptKind: 'first_attempt',
      isFirstAttempt: true,
      isPractice: false,
      autoSubmittedOnExpiry: false,
      domainBreakdown: mockMeta.domainBreakdown,
      scenarioBreakdown: [
        {
          scenarioId: 's1',
          scenarioNumber: 1,
          title: 'Customer Support',
          archetype: 'A1',
          correct: 10,
          total: 15,
          missed: 5,
          accuracyPct: 66.7,
        },
      ],
      reviewSuggestionsRaised: [
        {
          taskStatementId: '1.1',
          title: 'Design and implement agentic loops',
          topicId: 'topic-1-1',
          topicTitle: 'How agent loops work',
          topicHref: '/topics/topic-1-1',
          domainId: 'd1',
          correct: 0,
          total: 1,
          accuracyPct: 0,
          action: 'raised',
        },
      ],
      reviewSuggestionsCleared: [],
      topGapCluster: {
        label: 'Agentic Architecture & Orchestration · Exam objective 1.1',
        summary: '1 missed question concentrated in Exam objective 1.1 (1/1 missed, 0%).',
        primaryDomainId: 'd1',
        primaryDomainCode: 'D1',
        primaryDomainTitle: 'Agentic Architecture & Orchestration',
        missedInCluster: 1,
        totalInCluster: 1,
        taskStatements: [
          {
            taskStatementId: '1.1',
            title: 'Design and implement agentic loops',
            domainId: 'd1',
            domainCode: 'D1',
            topicId: 'topic-1-1',
            topicHref: '/topics/topic-1-1',
            correct: 0,
            total: 1,
            missed: 1,
            accuracyPct: 0,
          },
        ],
        itemPositions: [0],
      },
      preloadedItemPositions: [0],
      lazyLoadAvailableCount: 59,
    };
    const triageHtml = renderToStaticMarkup(
      React.createElement(MockTriagePanel, {
        mockSummary: triageSummary,
        allChips: [],
        onJumpToItem: () => {},
        onAskScenarioMisses: () => {},
      })
    );
    assertPlainLearnerText('Mock Triage Panel', triageHtml);

    const lockBannerHtml = renderToStaticMarkup(
      React.createElement(AssessmentLockBanner, {
        lock: {
          attemptId: 'att_1',
          formId: 'tt-1-1-end',
          formKind: 'topic_test',
          topicId: 'topic-1-1',
          title: 'Topic 1.1 Test',
          resumeUrl: '/attempts/att_1',
          startedAt: '2026-12-25T00:00:00.000Z',
          expiresAt: null,
          remainingSeconds: null,
        },
        checking: false,
        onCheckAgain: () => {},
      })
    );
    assertPlainLearnerText('Assessment Lock Banner', lockBannerHtml);

    for (const mode of [
      'lithosai_unavailable',
      'quota_exceeded',
      'spend_cap_reached',
      'answer_disclosure_paused',
      'pinecone_unavailable',
    ] as const) {
      const degHtml = renderToStaticMarkup(
        React.createElement(DegradationNotice, { mode })
      );
      assertPlainLearnerText(`DegradationNotice(${mode})`, degHtml);
    }

    const renderDebriefSummary = (summaryDto: DebriefSummaryDTO): string => {
      const compiled = compileDebriefSummarySurface(summaryDto);
      const processor = new MessageProcessor<ComponentApi>(
        [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
        () => {},
        { version: '1.0', reportErrorsOnly: true }
      );
      try {
        processor.processMessages([
          compiled.createSurfaceMessage as unknown as ProcessableMessage,
        ]);
        const model = processor.getSurface(compiled.surfaceId);
        expect(model).toBeDefined();
        const ctx = new ComponentContext(model!, 'root');
        return renderToStaticMarkup(
          React.createElement(
            WidgetCallbacksContext.Provider,
            {
              value: {
                onDraftChange: () => {},
                onRunSimulation: () => {},
                onSubmitConceptCheck: () => {},
                onTriggerCheckpoint: () => {},
                isTutorStreaming: false,
              },
            },
            React.createElement(DebriefSummaryView, { context: ctx })
          )
        );
      } finally {
        processor.dispose();
      }
    };

    const topicDebriefHtml = renderDebriefSummary({
      attemptId: 'att_topic_plain_1',
      formId: 'tt-1-1-end',
      formKind: 'topic_test',
      formTitle: 'Topic 1.1 test: How agent loops work',
      topicId: 'topic-1-1',
      topicTitle: 'How agent loops work',
      pinnedContentReleaseId: 'rel_1',
      status: 'submitted',
      submittedAt: '2026-12-25T00:05:00.000Z',
      gradedAt: '2026-12-25T00:05:01.000Z',
      overallScore: {
        correctCount: 5,
        totalItems: 6,
        accuracyPct: 83.3,
        missedCount: 1,
        unansweredCount: 0,
        flaggedCount: 0,
        elapsedSeconds: 185,
        isPerfectScore: false,
      },
      masteryDelta: {
        appliesToMastery: true,
        topic: {
          id: 'topic-1-1',
          title: 'How agent loops work',
          bandChanged: true,
          accuracyChanged: true,
          before: {
            band: 'needs_review',
            bandLabel: 'Needs review',
            accuracyPct: 50,
            coveredSlots: 4,
            requiredSlots: 6,
            correctSlots: 2,
          },
          after: {
            band: 'mastered',
            bandLabel: 'Mastered',
            accuracyPct: 83.3,
            coveredSlots: 6,
            requiredSlots: 6,
            correctSlots: 5,
          },
        },
        examDomain: {
          id: 'd1',
          title: 'Agentic Architecture & Orchestration',
          bandChanged: true,
          accuracyChanged: true,
          before: {
            band: 'developing',
            bandLabel: 'Almost there',
            accuracyPct: 72,
            coveredSlots: 10,
            requiredSlots: 14,
            correctSlots: 7,
          },
          after: {
            band: 'mastered',
            bandLabel: 'Mastered',
            accuracyPct: 84,
            coveredSlots: 14,
            requiredSlots: 14,
            correctSlots: 12,
          },
        },
      },
      topicBreakdown: [
        {
          topicId: 'topic-1-1',
          domainId: 'd1',
          title: 'How agent loops work',
          correct: 5,
          total: 6,
          accuracyPct: 83.3,
          belowThreshold: false,
        },
      ],
      taskStatementBreakdown: [
        {
          taskStatementId: '1.1',
          topicId: 'topic-1-1',
          domainId: 'd1',
          title: 'Design and implement agentic loops',
          correct: 2,
          total: 3,
          accuracyPct: 66.7,
          belowThreshold: true,
        },
      ],
      itemChips: [
        {
          itemPosition: 0,
          questionNumber: 1,
          itemId: 'item_1',
          primaryTaskStatementId: '1.1',
          selectedDisplayLetter: 'B',
          correctDisplayLetter: 'A',
          isCorrect: false,
          isUnanswered: false,
          flagged: true,
          stemPreview: 'Which field signals tool execution?',
        },
      ],
      recommendedLessons: [
        {
          lessonId: 'topic-1-1-lesson-1',
          topicId: 'topic-1-1',
          title: 'How an agent knows when to stop',
          isLab: false,
          href: '/lessons/topic-1-1-lesson-1',
          reason: 'Covers Exam objective 1.1',
        },
      ],
      resultsUrl: '/attempts/att_topic_plain_1/results',
      topicUrl: '/topics/topic-1-1',
      ungradedDrillsNote: DEBRIEF_UNGRADED_DRILLS_NOTE,
      serverBuiltNotice: DEBRIEF_SERVER_BUILT_NOTICE,
      mockSummary: null,
    });
    assertPlainLearnerText('DebriefSummaryView (Topic test)', topicDebriefHtml);

    const mockDebriefHtml = renderDebriefSummary({
      attemptId: 'att_mock_plain_1',
      formId: 'mock-exam-1',
      formKind: 'mock_exam',
      formTitle: 'Mock exam 1',
      topicId: null,
      topicTitle: null,
      pinnedContentReleaseId: 'rel_1',
      status: 'submitted',
      submittedAt: '2026-12-25T00:05:00.000Z',
      gradedAt: '2026-12-25T00:05:01.000Z',
      overallScore: {
        correctCount: 60,
        totalItems: 60,
        accuracyPct: 100,
        missedCount: 0,
        unansweredCount: 0,
        flaggedCount: 0,
        elapsedSeconds: 3200,
        isPerfectScore: true,
      },
      masteryDelta: {
        appliesToMastery: false,
        topic: null,
        examDomain: null,
      },
      topicBreakdown: [],
      taskStatementBreakdown: [],
      itemChips: [
        {
          itemPosition: 0,
          questionNumber: 1,
          itemId: 'item_m1',
          primaryTaskStatementId: '1.1',
          selectedDisplayLetter: 'A',
          correctDisplayLetter: 'A',
          isCorrect: true,
          isUnanswered: false,
          flagged: false,
          stemPreview: 'Which field signals tool execution?',
          scenarioId: 's1',
          scenarioNumber: 1,
        },
      ],
      recommendedLessons: [],
      resultsUrl: '/attempts/att_mock_plain_1/results',
      topicUrl: null,
      ungradedDrillsNote: MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE,
      serverBuiltNotice: DEBRIEF_SERVER_BUILT_NOTICE,
      mockSummary: triageSummary,
    });
    assertPlainLearnerText('DebriefSummaryView (Mock exam)', mockDebriefHtml);

    const fallbackHtml = renderToStaticMarkup(
      React.createElement(SurfaceErrorFallback, {
        surfaceId: 'stage_test',
        detail: 'Temporary load issue',
        onReload: () => {},
      })
    );
    assertPlainLearnerText('SurfaceErrorFallback', fallbackHtml);
  });
});
