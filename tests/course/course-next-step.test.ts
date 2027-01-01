import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';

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

import { CourseHomeView } from '@/components/course/CourseHomeView';
import { TopicContentList } from '@/components/course/TopicContentList';
import { TopicDetailView } from '@/components/course/TopicDetailView';
import { LessonEndScreen } from '@/components/lesson/LessonQuizPanel';
import {
  ActiveMockCountdown,
  computeCountdownRemainingSeconds,
  formatCountdownLeft,
} from '@/components/course/ActiveMockCountdown';
import {
  resolveCourseHomePrimaryAction,
  resolveTopicDetailPrimaryAction,
  type CourseHomeDTO,
  type CourseHomeExamDomainDTO,
  type CourseHomeMockExamDTO,
  type CourseHomePrimaryActionDTO,
  type CourseHomeTopicSummaryDTO,
  type TopicDetailDTO,
} from '@/lib/course/home-service';
import { loadContentRelease } from '@/lib/content/loader';
import {
  EXAM_DOMAIN_PLAIN_LINES,
  formatActiveAttemptPlainTitle,
  formatLearnerTitle,
  sanitizeHumanTitle,
} from '@/lib/course/learner-copy';
import { createNotStartedMastery, type MasterySummaryDTO } from '@/lib/mastery/types';
import { getOpenReviewFlagsForLearner } from '@/lib/mocks/review-flags';
import type { OpenReviewFlagDTO } from '@/lib/mocks/types';
import type { DbQueryable } from '@/lib/content/projections';
import {
  resolveCourseSweepPaths,
  resolveSweepCourses,
  walkCourseYamlFiles,
} from '../helpers/course-registry';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractElementTextByTestId(html: string, testId: string): string | null {
  const regex = new RegExp(
    `<([a-z0-9]+)[^>]*data-testid="${testId}"[^>]*>([\\s\\S]*?)<\\/\\1>`,
    'i'
  );
  const match = regex.exec(html);
  return match ? stripHtml(match[2]) : null;
}

function extractElementTextById(html: string, id: string): string | null {
  const regex = new RegExp(`<([a-z0-9]+)[^>]*id="${id}"[^>]*>([\\s\\S]*?)<\\/\\1>`, 'i');
  const match = regex.exec(html);
  return match ? stripHtml(match[2]) : null;
}

function makeMastery(
  band: MasterySummaryDTO['band'],
  accuracyPct: number | null,
  correctSlots = 0,
  coveredSlots = 0,
  requiredSlots = 6
): MasterySummaryDTO {
  const bandLabel: Record<MasterySummaryDTO['band'], string> = {
    not_started: 'Not started',
    needs_review: 'Needs review',
    developing: 'Almost there',
    mastered: 'Mastered',
  };
  return {
    band,
    bandLabel: bandLabel[band],
    accuracyPct,
    correctSlots,
    coveredSlots,
    requiredSlots,
  };
}

function makeCourseFixture(): {
  examDomains: CourseHomeExamDomainDTO[];
  mockExams: CourseHomeMockExamDTO[];
} {
  const makeTopic = (
    topicId: string,
    domainId: string,
    title: string,
    displayOrder: number,
    lessons: Array<{ id: string; title: string; status?: 'not_started' | 'in_progress' | 'completed' }>,
    topicTests: Array<{ formId: string; formRole: 'mid_topic' | 'end_of_topic'; title: string }>,
    mastery: MasterySummaryDTO = createNotStartedMastery(6)
  ): CourseHomeTopicSummaryDTO => {
    const lessonItems = lessons.map((l, idx) => ({
      lessonId: l.id,
      title: l.title,
      slug: l.id,
      displayOrder: idx + 1,
      isLab: false,
      status: l.status ?? 'not_started',
      href: `/lessons/${l.id}`,
      unlocked: true as const,
    }));
    const completedLessons = lessonItems.filter((l) => l.status === 'completed').length;
    const inProgressLessons = lessonItems.filter((l) => l.status === 'in_progress').length;
    return {
      topicId,
      domainId,
      title,
      summary: `${title} summary`,
      displayOrder,
      taskStatementIds: ['1.1'],
      totalLessons: lessonItems.length,
      completedLessons,
      inProgressLessons,
      notStartedLessons: lessonItems.length - completedLessons - inProgressLessons,
      topicTestCount: topicTests.length,
      hasSplitTopicTests: topicTests.length > 1,
      href: `/topics/${topicId}`,
      unlocked: true,
      mastery,
      openReviewFlags: [],
      lessons: lessonItems,
      topicTests: topicTests.map((tt, idx) => ({
        formId: tt.formId,
        stableFormId: tt.formId,
        title: tt.title,
        formRole: tt.formRole,
        displayOrder: idx + 1,
        itemCount: 6,
        href: `/topics/${topicId}/tests/${tt.formId}`,
        unlocked: true as const,
      })),
    };
  };

  const d1Topics = [
    makeTopic(
      'topic-1-1',
      'd1',
      'How agents loop',
      1,
      [{ id: 'topic-1-1-lesson-1', title: 'How an agent knows when to stop' }],
      [{ formId: 'tt-1-1-end', formRole: 'end_of_topic', title: 'Topic test' }]
    ),
    makeTopic(
      'topic-1-2',
      'd1',
      'Teams of agents',
      2,
      [
        { id: 'topic-1-2-lesson-1', title: 'Splitting work across subagents' },
        { id: 'topic-1-2-lesson-2', title: 'Give each subagent exactly what it needs' },
      ],
      [
        { formId: 'tt-1-2-mid', formRole: 'mid_topic', title: 'Topic test 1 of 2' },
        { formId: 'tt-1-2-end', formRole: 'end_of_topic', title: 'Topic test 2 of 2' },
      ]
    ),
  ];

  const d2Topics = [
    makeTopic(
      'topic-2-1',
      'd2',
      'Tool descriptions and schemas',
      1,
      [{ id: 'topic-2-1-lesson-1', title: 'Write tool descriptions Claude picks right' }],
      [{ formId: 'tt-2-1-end', formRole: 'end_of_topic', title: 'Topic test' }]
    ),
  ];

  const d3Topics = [
    makeTopic(
      'topic-3-1',
      'd3',
      'Project rules in CLAUDE.md',
      1,
      [{ id: 'topic-3-1-lesson-1', title: 'Where CLAUDE.md files go and what each is for' }],
      [{ formId: 'tt-3-1-end', formRole: 'end_of_topic', title: 'Topic test' }]
    ),
  ];

  const d4Topics = [
    makeTopic(
      'topic-4-1',
      'd4',
      'Structured JSON outputs',
      1,
      [{ id: 'topic-4-1-lesson-1', title: 'Force valid JSON with tool schemas' }],
      [{ formId: 'tt-4-1-end', formRole: 'end_of_topic', title: 'Topic test' }]
    ),
  ];

  const d5Topics = [
    makeTopic(
      'topic-5-1',
      'd5',
      'Keeping long sessions clean',
      1,
      [{ id: 'topic-5-1-lesson-1', title: 'Shrink a long chat without losing the facts' }],
      [{ formId: 'tt-5-1-end', formRole: 'end_of_topic', title: 'Topic test' }]
    ),
  ];

  const buildDomain = (
    domainId: 'd1' | 'd2' | 'd3' | 'd4' | 'd5',
    code: string,
    title: string,
    weightPercent: number,
    displayOrder: number,
    topics: CourseHomeTopicSummaryDTO[]
  ): CourseHomeExamDomainDTO => ({
    domainId,
    code,
    title,
    plainLine: EXAM_DOMAIN_PLAIN_LINES[domainId],
    weightPercent,
    displayOrder,
    taskStatementRange: `${displayOrder}.1`,
    plannedTopicCount: topics.length,
    hasPublishedContent: topics.length > 0,
    totalLessons: topics.reduce((sum, t) => sum + t.totalLessons, 0),
    completedLessons: topics.reduce((sum, t) => sum + t.completedLessons, 0),
    inProgressLessons: topics.reduce((sum, t) => sum + t.inProgressLessons, 0),
    mastery: createNotStartedMastery(6),
    openReviewFlagCount: 0,
    openReviewFlags: [],
    topics,
  });

  const examDomains: CourseHomeExamDomainDTO[] = [
    buildDomain('d1', 'D1', 'Agentic Architecture & Orchestration', 27, 1, d1Topics),
    buildDomain('d2', 'D2', 'Tool Design & MCP Integration', 18, 2, d2Topics),
    buildDomain('d3', 'D3', 'Claude Code Configuration & Workflows', 20, 3, d3Topics),
    buildDomain('d4', 'D4', 'Prompt Engineering & Structured Output', 20, 4, d4Topics),
    buildDomain('d5', 'D5', 'Context Management & Reliability', 15, 5, d5Topics),
  ];

  const mockExams: CourseHomeMockExamDTO[] = [1, 2, 3, 4].map((n) => ({
    formId: `mock-exam-${n}`,
    stableFormId: `mock-exam-${n}`,
    title: `Mock exam ${n}`,
    timeLimitSeconds: 7200,
    scenarioCount: 4,
    itemCount: 60,
    displayOrder: n,
    description: `Mock exam ${n} description`,
    isPublished: true,
    href: `/mocks/mock-exam-${n}`,
    unlocked: true,
    firstAttemptScore: null,
    practiceCount: 0,
    isActiveAttempt: false,
    activeAttemptId: null,
  }));

  return { examDomains, mockExams };
}

function makeCourseHomeDto(
  primaryAction: CourseHomePrimaryActionDTO,
  examDomains: CourseHomeExamDomainDTO[],
  mockExams: CourseHomeMockExamDTO[],
  activeAttempt: CourseHomeDTO['activeAttempt'] = null,
  serverNow = '2026-12-25T10:00:00.000Z'
): CourseHomeDTO {
  return {
    learnerId: 'lrn_test_81',
    contentReleaseId: 'rel_test_81',
    serverNow,
    activeAttempt,
    course: {
      courseId: 'ccar-f-v1.2',
      title: 'Claude Certified Architect – Foundations',
      examCode: 'CCA-F',
      examGuideVersion: '1.2',
      summary: 'Course summary',
    },
    primaryAction,
    openReviewFlags: [],
    examDomains,
    mockExams,
    totals: {
      publishedTopics: examDomains.reduce((sum, d) => sum + d.topics.length, 0),
      publishedLessons: examDomains.reduce((sum, d) => sum + d.totalLessons, 0),
      completedLessons: examDomains.reduce((sum, d) => sum + d.completedLessons, 0),
      inProgressLessons: examDomains.reduce((sum, d) => sum + d.inProgressLessons, 0),
    },
  };
}

function assertHeroHtmlInvariants(
  html: string,
  opts: {
    expectedLabel: string;
    expectedHeadline: string;
    expectedDescription?: string;
    expectedCtaLabel: string;
    expectedCtaHref: string;
    expectAbandon: boolean;
    forbiddenButtonTitles: string[];
  }
) {
  expect(extractElementTextByTestId(html, 'course-home-primary-label')).toBe(opts.expectedLabel);
  expect(extractElementTextById(html, 'course-home-headline')).toBe(opts.expectedHeadline);
  if (opts.expectedDescription !== undefined) {
    expect(extractElementTextByTestId(html, 'course-home-primary-description')).toBe(
      opts.expectedDescription
    );
  }
  expect(extractElementTextByTestId(html, 'primary-action-cta')).toBe(opts.expectedCtaLabel);
  expect(html).toContain(`href="${opts.expectedCtaHref}"`);

  // Headline wraps cleanly on narrow screens
  expect(html).toMatch(/<h1[^>]*id="course-home-headline"[^>]*class="[^"]*\bbreak-words\b/);

  // Exactly one .btn-primary
  const primaryMatches = html.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? [];
  expect(primaryMatches).toHaveLength(1);

  // Zero quiet secondary action links under the hero button
  expect(html).not.toContain('data-testid="secondary-action-');

  // Abandon control appears ONLY while a test is running
  if (opts.expectAbandon) {
    expect(html).toContain('data-testid="course-home-abandon-trigger"');
  } else {
    expect(html).not.toContain('data-testid="course-home-abandon-trigger"');
  }

  // No button or primary CTA contains any Lesson, Topic, or test title
  const ctaText = extractElementTextByTestId(html, 'primary-action-cta') ?? '';
  const buttonMatches = [...html.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/gi)].map((m) =>
    stripHtml(m[1])
  );
  for (const label of [ctaText, ...buttonMatches]) {
    for (const forbidden of opts.forbiddenButtonTitles) {
      if (forbidden) {
        expect(label, `Button "${label}" must not contain title "${forbidden}"`).not.toContain(
          forbidden
        );
      }
    }
  }
}

describe('Issue #81 — Course page single next step (all 10 copy rows)', () => {
  afterEach(() => {
    vi.useRealTimers();
    mockedRouter.push.mockClear();
    mockedRouter.refresh.mockClear();
  });

  it('Row 1: New Learner -> Start here / <Lesson title> / Lesson 1 of <N> · <Topic title> / Start lesson', () => {
    const { examDomains, mockExams } = makeCourseFixture();
    const action = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
    });

    expect(action).toMatchObject({
      kind: 'start_lesson',
      isBrandNewLearner: true,
      label: 'Start here',
      headline: 'How an agent knows when to stop',
      description: 'Lesson 1 of 7 · How agents loop',
      ctaLabel: 'Start lesson',
      ctaHref: '/lessons/topic-1-1-lesson-1',
      lessonId: 'topic-1-1-lesson-1',
      topicId: 'topic-1-1',
      secondaryActions: [],
    });

    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeDto(action, examDomains, mockExams),
        learnerEmail: 'learner@example.com',
      })
    );
    assertHeroHtmlInvariants(html, {
      expectedLabel: 'Start here',
      expectedHeadline: 'How an agent knows when to stop',
      expectedDescription: 'Lesson 1 of 7 · How agents loop',
      expectedCtaLabel: 'Start lesson',
      expectedCtaHref: '/lessons/topic-1-1-lesson-1',
      expectAbandon: false,
      forbiddenButtonTitles: ['How an agent knows when to stop', 'How agents loop', 'Mock exam 1'],
    });
  });

  it('Row 2: A Lesson is in progress -> Continue / <Lesson title> / Lesson <X> of <N> · <Topic title> / Continue lesson', () => {
    const { examDomains, mockExams } = makeCourseFixture();
    examDomains[1].topics[0].lessons[0].status = 'in_progress';

    const action = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [
        {
          lessonId: 'topic-2-1-lesson-1',
          topicId: 'topic-2-1',
          title: 'Write tool descriptions Claude picks right',
          updatedAt: '2026-12-25T10:00:00.000Z',
        },
      ],
    });

    expect(action).toMatchObject({
      kind: 'continue_lesson',
      label: 'Continue',
      headline: 'Write tool descriptions Claude picks right',
      description: 'Lesson 4 of 7 · Tool descriptions and schemas',
      ctaLabel: 'Continue lesson',
      ctaHref: '/lessons/topic-2-1-lesson-1',
      lessonId: 'topic-2-1-lesson-1',
      topicId: 'topic-2-1',
      secondaryActions: [],
    });

    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeDto(action, examDomains, mockExams),
        learnerEmail: 'learner@example.com',
      })
    );
    assertHeroHtmlInvariants(html, {
      expectedLabel: 'Continue',
      expectedHeadline: 'Write tool descriptions Claude picks right',
      expectedDescription: 'Lesson 4 of 7 · Tool descriptions and schemas',
      expectedCtaLabel: 'Continue lesson',
      expectedCtaHref: '/lessons/topic-2-1-lesson-1',
      expectAbandon: false,
      forbiddenButtonTitles: [
        'Write tool descriptions Claude picks right',
        'Tool descriptions and schemas',
      ],
    });
  });

  it('Row 3: Next Lesson due -> Next lesson / <Lesson title> / Lesson <X> of <N> · <Topic title> / Start lesson', () => {
    const { examDomains, mockExams } = makeCourseFixture();
    examDomains[0].topics[0].lessons[0].status = 'completed';
    examDomains[0].topics[0].topicTests[0].completed = true;

    const action = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      completedTopicTestFormIds: new Set(['tt-1-1-end']),
    });

    expect(action).toMatchObject({
      kind: 'next_lesson',
      label: 'Next lesson',
      headline: 'Splitting work across subagents',
      description: 'Lesson 2 of 7 · Teams of agents',
      ctaLabel: 'Start lesson',
      ctaHref: '/lessons/topic-1-2-lesson-1',
      lessonId: 'topic-1-2-lesson-1',
      topicId: 'topic-1-2',
      secondaryActions: [],
    });

    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeDto(action, examDomains, mockExams),
        learnerEmail: 'learner@example.com',
      })
    );
    assertHeroHtmlInvariants(html, {
      expectedLabel: 'Next lesson',
      expectedHeadline: 'Splitting work across subagents',
      expectedDescription: 'Lesson 2 of 7 · Teams of agents',
      expectedCtaLabel: 'Start lesson',
      expectedCtaHref: '/lessons/topic-1-2-lesson-1',
      expectAbandon: false,
      forbiddenButtonTitles: ['Splitting work across subagents', 'Teams of agents'],
    });
  });

  it('Row 4: A Topic Test is running -> In progress / Topic test... / Finish it to get the Tutor back / Resume topic test (+ topicId populated)', () => {
    const { examDomains, mockExams } = makeCourseFixture();

    // Single-test topic (topicId resolved from formId even when omitted on ActiveAttemptInput)
    const singleAction = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      activeAttempt: {
        attemptId: 'att_tt_single',
        formId: 'tt-1-1-end',
        formKind: 'topic_test',
        title: 'Topic 1.1 Test: Raw Name',
      },
    });
    expect(singleAction).toMatchObject({
      kind: 'resume_attempt',
      label: 'In progress',
      headline: 'Topic test: How agents loop',
      description: 'Finish it to get the Tutor back',
      ctaLabel: 'Resume topic test',
      ctaHref: '/attempts/att_tt_single',
      attemptId: 'att_tt_single',
      topicId: 'topic-1-1',
      secondaryActions: [],
    });

    // Split-test topic (1 of 2)
    const splitAction = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      activeAttempt: {
        attemptId: 'att_tt_split',
        formId: 'tt-1-2-mid',
        formKind: 'topic_test',
        topicId: 'topic-1-2',
        title: 'Topic 1.2 Mid-Topic Test: Raw Name',
      },
    });
    expect(splitAction).toMatchObject({
      kind: 'resume_attempt',
      label: 'In progress',
      headline: 'Topic test 1 of 2: Teams of agents',
      description: 'Finish it to get the Tutor back',
      ctaLabel: 'Resume topic test',
      ctaHref: '/attempts/att_tt_split',
      attemptId: 'att_tt_split',
      topicId: 'topic-1-2',
      secondaryActions: [],
    });

    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeDto(splitAction, examDomains, mockExams, {
          attemptId: 'att_tt_split',
          formId: 'tt-1-2-mid',
          formKind: 'topic_test',
          topicId: 'topic-1-2',
          title: 'Topic test 1 of 2: Teams of agents',
          resumeUrl: '/attempts/att_tt_split',
          startedAt: '2026-12-25T09:50:00.000Z',
          expiresAt: null,
          remainingSeconds: null,
        }),
        learnerEmail: 'learner@example.com',
      })
    );
    assertHeroHtmlInvariants(html, {
      expectedLabel: 'In progress',
      expectedHeadline: 'Topic test 1 of 2: Teams of agents',
      expectedDescription: 'Finish it to get the Tutor back',
      expectedCtaLabel: 'Resume topic test',
      expectedCtaHref: '/attempts/att_tt_split',
      expectAbandon: true,
      forbiddenButtonTitles: ['Teams of agents', 'Topic test 1 of 2'],
    });
  });

  it('Row 5: A Mock Exam is running -> In progress / Mock exam <N> / live countdown / Resume mock exam + Abandon', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T10:00:00.000Z'));

    const { examDomains, mockExams } = makeCourseFixture();
    const action = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      activeAttempt: {
        attemptId: 'att_mock_2',
        formId: 'mock-exam-2',
        formKind: 'mock_exam',
        title: 'Mock Exam 2: Financial Disputes, Payments Refactor & Legacy Supply Chain',
        expiresAt: '2026-12-25T11:59:42.000Z',
        remainingSeconds: 7182,
      },
    });

    expect(action).toMatchObject({
      kind: 'resume_attempt',
      label: 'In progress',
      headline: 'Mock exam 2',
      description: '1:59:42 left',
      ctaLabel: 'Resume mock exam',
      ctaHref: '/attempts/att_mock_2',
      attemptId: 'att_mock_2',
      topicId: null,
      mockFormId: 'mock-exam-2',
      secondaryActions: [],
    });

    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeDto(
          action,
          examDomains,
          mockExams,
          {
            attemptId: 'att_mock_2',
            formId: 'mock-exam-2',
            formKind: 'mock_exam',
            topicId: null,
            title: 'Mock exam 2',
            resumeUrl: '/attempts/att_mock_2',
            startedAt: '2026-12-25T09:59:42.000Z',
            expiresAt: '2026-12-25T11:59:42.000Z',
            remainingSeconds: 7182,
          },
          '2026-12-25T10:00:00.000Z'
        ),
        learnerEmail: 'learner@example.com',
      })
    );

    assertHeroHtmlInvariants(html, {
      expectedLabel: 'In progress',
      expectedHeadline: 'Mock exam 2',
      expectedDescription: '1:59:42 left',
      expectedCtaLabel: 'Resume mock exam',
      expectedCtaHref: '/attempts/att_mock_2',
      expectAbandon: true,
      forbiddenButtonTitles: ['Mock exam 2', 'Financial Disputes'],
    });
    expect(html).toContain('data-testid="course-home-active-mock-timer"');
    expect(extractElementTextByTestId(html, 'course-home-active-mock-timer')).toBe('1:59:42 left');
  });

  it('Row 6: A Topic scored under 65% -> Worth another look / <Topic title> / You got <P>% on the topic test / Review topic', () => {
    const { examDomains, mockExams } = makeCourseFixture();
    examDomains[2].topics[0].mastery = makeMastery('needs_review', 50, 3, 6, 6);
    examDomains[3].topics[0].mastery = makeMastery('needs_review', 33.33, 2, 6, 6);

    const fractionalAction = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
    });

    // Lowest accuracy (33.33%) wins per unchanged selection priority
    expect(fractionalAction).toMatchObject({
      kind: 'review_topic',
      label: 'Worth another look',
      headline: 'Structured JSON outputs',
      description: 'You got 33.3% on the topic test',
      ctaLabel: 'Review topic',
      ctaHref: '/topics/topic-4-1',
      topicId: 'topic-4-1',
      secondaryActions: [],
    });

    // Integer accuracy renders without decimal (e.g. 50%)
    examDomains[3].topics[0].mastery = makeMastery('mastered', 100, 6, 6, 6);
    const integerAction = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
    });
    expect(integerAction).toMatchObject({
      kind: 'review_topic',
      label: 'Worth another look',
      headline: 'Project rules in CLAUDE.md',
      description: 'You got 50% on the topic test',
      ctaLabel: 'Review topic',
      ctaHref: '/topics/topic-3-1',
      topicId: 'topic-3-1',
      secondaryActions: [],
    });

    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeDto(integerAction, examDomains, mockExams),
        learnerEmail: 'learner@example.com',
      })
    );
    assertHeroHtmlInvariants(html, {
      expectedLabel: 'Worth another look',
      expectedHeadline: 'Project rules in CLAUDE.md',
      expectedDescription: 'You got 50% on the topic test',
      expectedCtaLabel: 'Review topic',
      expectedCtaHref: '/topics/topic-3-1',
      expectAbandon: false,
      forbiddenButtonTitles: ['Project rules in CLAUDE.md'],
    });
  });

  it('Row 7: A Mock Exam raised a review suggestion -> Worth another look / <Topic title> / You got <correct> of <total> right on this in a mock exam / Review topic', () => {
    const { examDomains, mockExams } = makeCourseFixture();
    const openReviewFlags: OpenReviewFlagDTO[] = [
      {
        taskStatementId: '2.1',
        taskStatementTitle: 'Design effective tool interfaces',
        topicId: 'topic-2-1',
        topicTitle: 'Tool descriptions and schemas',
        domainId: 'd2',
        domainCode: 'D2',
        domainTitle: 'Tool Design & MCP Integration',
        lastCorrect: 1,
        lastTotal: 4,
        lastAccuracyPct: 25,
        sourceAttemptId: 'att_m1',
        sourceStableFormId: 'mock-exam-1',
        raisedAt: '2026-12-25T09:00:00.000Z',
        topicHref: '/topics/topic-2-1',
      },
    ];

    const action = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      openReviewFlags,
    });

    expect(action).toMatchObject({
      kind: 'review_suggestion',
      label: 'Worth another look',
      headline: 'Tool descriptions and schemas',
      description: 'You got 1 of 4 right on this in a mock exam',
      ctaLabel: 'Review topic',
      ctaHref: '/topics/topic-2-1',
      topicId: 'topic-2-1',
      taskStatementId: '2.1',
      secondaryActions: [],
    });

    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeDto(action, examDomains, mockExams),
        learnerEmail: 'learner@example.com',
      })
    );
    assertHeroHtmlInvariants(html, {
      expectedLabel: 'Worth another look',
      expectedHeadline: 'Tool descriptions and schemas',
      expectedDescription: 'You got 1 of 4 right on this in a mock exam',
      expectedCtaLabel: 'Review topic',
      expectedCtaHref: '/topics/topic-2-1',
      expectAbandon: false,
      forbiddenButtonTitles: ['Tool descriptions and schemas'],
    });
  });

  it('Row 8: Every Lesson is done and a test is left -> Next / Topic test: <Topic title> / You\'ve finished all <N> lessons / Open topic test', () => {
    const { examDomains, mockExams } = makeCourseFixture();
    for (const d of examDomains) {
      for (const t of d.topics) {
        for (const l of t.lessons) {
          l.status = 'completed';
        }
      }
    }

    const singleTestAction = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
    });

    expect(singleTestAction).toMatchObject({
      kind: 'all_lessons_completed',
      label: 'Next',
      headline: 'Topic test: How agents loop',
      description: "You've finished all 7 lessons",
      ctaLabel: 'Open topic test',
      ctaHref: '/topics/topic-1-1/tests/tt-1-1-end',
      topicId: 'topic-1-1',
      secondaryActions: [],
    });

    // When tt-1-1-end is completed, next is split test 1 of 2 on topic-1-2
    const splitTestAction = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      completedTopicTestFormIds: new Set(['tt-1-1-end']),
    });
    expect(splitTestAction).toMatchObject({
      kind: 'all_lessons_completed',
      label: 'Next',
      headline: 'Topic test 1 of 2: Teams of agents',
      description: "You've finished all 7 lessons",
      ctaLabel: 'Open topic test',
      ctaHref: '/topics/topic-1-2/tests/tt-1-2-mid',
      topicId: 'topic-1-2',
      secondaryActions: [],
    });

    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeDto(splitTestAction, examDomains, mockExams),
        learnerEmail: 'learner@example.com',
      })
    );
    assertHeroHtmlInvariants(html, {
      expectedLabel: 'Next',
      expectedHeadline: 'Topic test 1 of 2: Teams of agents',
      expectedDescription: "You've finished all 7 lessons",
      expectedCtaLabel: 'Open topic test',
      expectedCtaHref: '/topics/topic-1-2/tests/tt-1-2-mid',
      expectAbandon: false,
      forbiddenButtonTitles: ['Teams of agents', 'Topic test 1 of 2'],
    });
  });

  it('Row 9: All five Exam Domains are Mastered -> You\'re ready / Mock exam <N> / 60 questions in 120 minutes / Open mock exam', () => {
    const { examDomains, mockExams } = makeCourseFixture();
    for (const d of examDomains) {
      d.mastery = makeMastery('mastered', 90, 9, 10, 10);
      for (const t of d.topics) {
        t.mastery = makeMastery('mastered', 90, 9, 10, 10);
      }
    }

    const mock1Action = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
    });

    expect(mock1Action).toMatchObject({
      kind: 'take_mock_exam',
      label: "You're ready",
      headline: 'Mock exam 1',
      description: '60 questions in 120 minutes',
      ctaLabel: 'Open mock exam',
      ctaHref: '/mocks/mock-exam-1',
      mockFormId: 'mock-exam-1',
      secondaryActions: [],
    });

    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeDto(mock1Action, examDomains, mockExams),
        learnerEmail: 'learner@example.com',
      })
    );
    assertHeroHtmlInvariants(html, {
      expectedLabel: "You're ready",
      expectedHeadline: 'Mock exam 1',
      expectedDescription: '60 questions in 120 minutes',
      expectedCtaLabel: 'Open mock exam',
      expectedCtaHref: '/mocks/mock-exam-1',
      expectAbandon: false,
      forbiddenButtonTitles: ['Mock exam 1'],
    });
  });

  it('Row 10: All four Mock Exams are taken -> Worth another look / <Weakest Topic title> / Your lowest score so far / Review topic', () => {
    const { examDomains, mockExams } = makeCourseFixture();
    for (const d of examDomains) {
      d.mastery = makeMastery('mastered', 90, 9, 10, 10);
      for (const t of d.topics) {
        t.mastery = makeMastery('mastered', 90, 9, 10, 10);
      }
    }
    for (const mock of mockExams) {
      mock.firstAttemptScore = {
        attemptId: `att_${mock.formId}`,
        overallCorrect: 52,
        overallTotal: 60,
        overallAccuracyPct: 86.7,
        autoSubmittedOnExpiry: false,
        recordedAt: '2026-12-25T09:00:00.000Z',
        resultsUrl: `/attempts/att_${mock.formId}/results`,
        domainBreakdown: [
          { domainId: 'd1', code: 'D1', title: 'D1', weightPercent: 27, correct: 15, total: 16, accuracyPct: 93.8, belowThreshold: false },
          { domainId: 'd2', code: 'D2', title: 'D2', weightPercent: 18, correct: 7, total: 11, accuracyPct: 63.6, belowThreshold: true },
          { domainId: 'd3', code: 'D3', title: 'D3', weightPercent: 20, correct: 11, total: 12, accuracyPct: 91.7, belowThreshold: false },
          { domainId: 'd4', code: 'D4', title: 'D4', weightPercent: 20, correct: 11, total: 12, accuracyPct: 91.7, belowThreshold: false },
          { domainId: 'd5', code: 'D5', title: 'D5', weightPercent: 15, correct: 8, total: 9, accuracyPct: 88.9, belowThreshold: false },
        ],
      };
    }

    const action = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
    });

    expect(action).toMatchObject({
      kind: 'post_mocks_polish',
      label: 'Worth another look',
      headline: 'Tool descriptions and schemas',
      description: 'Your lowest score so far',
      ctaLabel: 'Review topic',
      ctaHref: '/topics/topic-2-1',
      topicId: 'topic-2-1',
      secondaryActions: [],
    });

    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeDto(action, examDomains, mockExams),
        learnerEmail: 'learner@example.com',
      })
    );
    assertHeroHtmlInvariants(html, {
      expectedLabel: 'Worth another look',
      expectedHeadline: 'Tool descriptions and schemas',
      expectedDescription: 'Your lowest score so far',
      expectedCtaLabel: 'Review topic',
      expectedCtaHref: '/topics/topic-2-1',
      expectAbandon: false,
      forbiddenButtonTitles: ['Tool descriptions and schemas', 'Mock exam 1'],
    });
  });
});

describe('Issue #81 — Fallbacks, legacy DTO compatibility, and zero raw IDs as titles', () => {
  it('handles empty release and no-tests release cleanly without raw IDs or title-in-button', () => {
    const emptyAction = resolveCourseHomePrimaryAction({
      examDomains: [],
      mockExams: [],
      inProgressLessonsByRecency: [],
    });
    expect(emptyAction).toMatchObject({
      kind: 'start_lesson',
      label: 'Start here',
      headline: 'Your course',
      ctaLabel: 'Open course',
      ctaHref: '/course',
      secondaryActions: [],
    });

    const { examDomains, mockExams } = makeCourseFixture();
    for (const d of examDomains) {
      for (const t of d.topics) {
        t.topicTests = [];
        for (const l of t.lessons) l.status = 'completed';
      }
    }
    const noTestsAction = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
    });
    expect(noTestsAction).toMatchObject({
      kind: 'all_lessons_completed',
      label: 'Worth another look',
      headline: 'How agents loop',
      description: "You've finished all 7 lessons",
      ctaLabel: 'Review topic',
      ctaHref: '/topics/topic-1-1',
      secondaryActions: [],
    });
  });

  it('CourseHomeView falls back safely when legacy fixtures omit label and ignores non-empty secondaryActions', () => {
    const { examDomains, mockExams } = makeCourseFixture();
    const legacyAction: CourseHomePrimaryActionDTO = {
      kind: 'start_lesson',
      isBrandNewLearner: true,
      headline: 'How an agent knows when to stop',
      description: 'Lesson 1 of 7 · How agents loop',
      ctaLabel: 'Start lesson',
      ctaHref: '/lessons/topic-1-1-lesson-1',
      lessonId: 'topic-1-1-lesson-1',
      topicId: 'topic-1-1',
      attemptId: null,
      secondaryActions: [
        { kind: 'baseline_mock', label: 'Take Mock exam 1', href: '/mocks/mock-exam-1' },
        { kind: 'course_overview', label: 'About the exam', href: '/course/overview' },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeDto(legacyAction, examDomains, mockExams),
        learnerEmail: 'learner@example.com',
      })
    );

    expect(extractElementTextByTestId(html, 'course-home-primary-label')).toBe('Start here');
    expect(html).not.toContain('Take Mock exam 1');
    expect(html).not.toContain('data-testid="secondary-action-');
  });

  it('NEVER emits raw IDs (topic-9-9-lesson-9, removed-topic-42, tt-9-9-end, removed-mock-foo) as titles in resolver or review-flags.ts', async () => {
    const { examDomains, mockExams } = makeCourseFixture();

    // 1. Deleted in-progress lesson whose title fell back to its lessonId
    const deletedLessonAction = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [
        {
          lessonId: 'topic-9-9-lesson-9',
          topicId: 'removed-topic-42',
          title: 'topic-9-9-lesson-9',
          updatedAt: '2026-12-25T10:00:00.000Z',
        },
      ],
    });
    expect(deletedLessonAction.headline).toBe('Previous lesson');
    expect(deletedLessonAction.headline).not.toContain('topic-9-9-lesson-9');
    expect(deletedLessonAction.description).not.toContain('removed-topic-42');

    // 2. Active Topic Test whose form & topic are no longer in the active release
    const deletedTopicTestAction = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      activeAttempt: {
        attemptId: 'att_deleted_tt',
        formId: 'tt-9-9-end',
        formKind: 'topic_test',
        topicId: 'removed-topic-42',
        title: 'Topic test: removed-topic-42',
      },
    });
    expect(deletedTopicTestAction.headline).toBe('Topic test');
    expect(deletedTopicTestAction.headline).not.toContain('removed-topic-42');
    expect(deletedTopicTestAction.headline).not.toContain('tt-9-9-end');

    // 3. Active Mock Exam with unrecognized slug formId
    const deletedMockAction = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      activeAttempt: {
        attemptId: 'att_deleted_mock',
        formId: 'removed-mock-foo',
        formKind: 'mock_exam',
        title: 'removed-mock-foo',
        remainingSeconds: 600,
      },
    });
    expect(deletedMockAction.headline).toBe('Mock exam');
    expect(deletedMockAction.headline).not.toContain('removed-mock-foo');

    // 4. Review flag whose topic was deleted from the active release (both review-flags.ts & resolver)
    const mockDb: DbQueryable = {
      async query<T>() {
        return {
          command: 'SELECT',
          oid: 0,
          fields: [],
          rows: [
            {
              task_statement_id: '9.9',
              topic_id: 'removed-topic-42',
              domain_id: 'removed-domain-9',
              last_correct: 1,
              last_total: 3,
              last_accuracy_pct: '33.33',
              source_attempt_id: 'att_old_mock',
              source_stable_form_id: 'mock-exam-1',
              raised_at: '2026-12-25T08:00:00.000Z',
              task_statement_title: null,
              topic_title: null,
              topic_learner_title: null,
              domain_title: null,
            },
          ] as unknown as T[],
          rowCount: 1,
        };
      },
    };
    const flagsFromDb = await getOpenReviewFlagsForLearner(mockDb, 'lrn_1', 'rel_1', 'ccar-f');
    expect(flagsFromDb).toHaveLength(1);
    expect(flagsFromDb[0].topicTitle).toBe('Topic');
    expect(flagsFromDb[0].topicTitle).not.toContain('removed-topic-42');
    expect(flagsFromDb[0].domainTitle).toBe('Exam area');
    expect(flagsFromDb[0].domainTitle).not.toContain('removed-domain-9');

    // Even if a caller passes raw slug directly into OpenReviewFlagDTO, resolver sanitizes it too
    const rawFlagAction = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      openReviewFlags: [
        {
          ...flagsFromDb[0],
          topicTitle: 'removed-topic-42',
        },
      ],
    });
    expect(rawFlagAction.headline).toBe('Topic');
    expect(rawFlagAction.headline).not.toContain('removed-topic-42');
    expect(rawFlagAction.description).toBe('You got 1 of 3 right on this in a mock exam');
  });

  it('ADR-0004: preserves pinned-release plain activeAttempt.title across release cutovers and sanitizes raw slugs on /course', () => {
    const { examDomains, mockExams } = makeCourseFixture();

    // Mutate active release outline so topic-1-2 has a renamed title and only 1 test
    examDomains[0].topics[1].title = 'Renamed Active Topic';
    examDomains[0].topics[1].topicTests = [examDomains[0].topics[1].topicTests[0]];

    // Pinned-release plain Topic Test title must NOT be overwritten by active-release outline
    const pinnedTopicAction = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      activeAttempt: {
        attemptId: 'att_pinned_tt',
        formId: 'tt-1-2-mid',
        formKind: 'topic_test',
        topicId: 'topic-1-2',
        title: 'Topic test 1 of 2: Original Pinned Topic',
      },
    });
    expect(pinnedTopicAction.headline).toBe('Topic test 1 of 2: Original Pinned Topic');

    // Pinned-release plain Mock Exam title must NOT be overwritten when active mock displayOrder shifts
    const reorderedMocks = mockExams.map((m) =>
      m.formId === 'mock-exam-2' ? { ...m, displayOrder: 4 } : m
    );
    const pinnedMockAction = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams: reorderedMocks,
      inProgressLessonsByRecency: [],
      activeAttempt: {
        attemptId: 'att_pinned_mock',
        formId: 'mock-exam-2',
        formKind: 'mock_exam',
        title: 'Mock exam 2',
        remainingSeconds: 3600,
      },
    });
    expect(pinnedMockAction.headline).toBe('Mock exam 2');

    // Raw slug "Topic test: topic-1-1" is NEVER passed through unsanitized:
    // - resolves against outline when present
    const rawSlugWithOutline = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      activeAttempt: {
        attemptId: 'att_slug_1',
        formId: 'tt-1-1-end',
        formKind: 'topic_test',
        topicId: 'topic-1-1',
        title: 'Topic test: topic-1-1',
      },
    });
    expect(rawSlugWithOutline.headline).toBe('Topic test: How agents loop');
    expect(rawSlugWithOutline.headline).not.toContain('topic-1-1');

    // - falls back cleanly to "Topic test" when outline is absent or does not match
    expect(
      formatActiveAttemptPlainTitle(
        {
          formId: 'tt-1-1-end',
          formKind: 'topic_test',
          topicId: 'topic-1-1',
          title: 'Topic test: topic-1-1',
        },
        null
      )
    ).toBe('Topic test');

    // Shared raw-slug sanitizer rejects entity slugs & domain codes while keeping human titles
    expect(sanitizeHumanTitle('topic-1-1', 'Topic')).toBe('Topic');
    expect(sanitizeHumanTitle('d1', 'Exam area')).toBe('Exam area');
    expect(sanitizeHumanTitle('ts-1-1', 'Topic')).toBe('Topic');
    expect(sanitizeHumanTitle('topic-1-1-mid', 'Topic')).toBe('Topic');
    expect(sanitizeHumanTitle('   ', 'Topic')).toBe('Topic');
    expect(sanitizeHumanTitle('How agents loop', 'Topic')).toBe('How agents loop');
  });
});

function createCountdownHookHarness() {
  type EffectRec = {
    deps: readonly unknown[] | undefined;
    fn: () => void | (() => void);
    cleanup?: void | (() => void);
  };
  let stateSlots: unknown[] = [];
  let effectSlots: Array<EffectRec | undefined> = [];
  let pendingEffects: Array<{
    index: number;
    fn: () => void | (() => void);
    deps: readonly unknown[] | undefined;
  }> = [];
  let cursor = 0;
  let dirty = false;
  let mounted = false;

  const depsChanged = (
    prev: readonly unknown[] | undefined,
    next: readonly unknown[] | undefined
  ) => {
    if (!prev || !next) return true;
    if (prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  };

  const hooks = {
    useState<T>(initial: T | (() => T)): [T, React.Dispatch<React.SetStateAction<T>>] {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = typeof initial === 'function' ? (initial as () => T)() : initial;
      }
      const setState: React.Dispatch<React.SetStateAction<T>> = (update) => {
        const prev = stateSlots[idx] as T;
        const next =
          typeof update === 'function' ? (update as (p: T) => T)(prev) : update;
        if (!Object.is(prev, next)) {
          stateSlots[idx] = next;
          dirty = true;
        }
      };
      return [stateSlots[idx] as T, setState];
    },
    useRef<T>(initial: T): React.MutableRefObject<T> {
      const idx = cursor++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = { current: initial };
      }
      return stateSlots[idx] as React.MutableRefObject<T>;
    },
    useMemo<T>(factory: () => T, deps?: readonly unknown[]): T {
      const idx = cursor++;
      const existing = stateSlots[idx] as
        | { value: T; deps: readonly unknown[] | undefined }
        | undefined;
      if (!existing || depsChanged(existing.deps, deps)) {
        const value = factory();
        stateSlots[idx] = { value, deps };
        return value;
      }
      return existing.value;
    },
    useCallback<T extends (...args: never[]) => unknown>(fn: T, deps?: readonly unknown[]): T {
      return hooks.useMemo(() => fn, deps);
    },
    useEffect(fn: () => void | (() => void), deps?: readonly unknown[]) {
      const idx = cursor++;
      pendingEffects.push({ index: idx, fn, deps });
    },
  };

  function runEffects() {
    for (const pending of pendingEffects) {
      const prev = effectSlots[pending.index];
      if (!prev || depsChanged(prev.deps, pending.deps)) {
        if (prev && typeof prev.cleanup === 'function') {
          prev.cleanup();
        }
        const cleanup = pending.fn();
        effectSlots[pending.index] = {
          deps: pending.deps,
          fn: pending.fn,
          cleanup,
        };
      }
    }
  }

  function mount<P>(Component: (props: P) => React.ReactElement, initialProps: P) {
    stateSlots = [];
    effectSlots = [];
    mounted = true;
    let currentProps = initialProps;
    let currentTree: React.ReactElement | null = null;

    const renderOnce = () => {
      cursor = 0;
      dirty = false;
      pendingEffects = [];
      currentTree = Component(currentProps);
      runEffects();
    };

    const flush = () => {
      for (let guard = 0; guard < 20 && dirty && mounted; guard += 1) {
        renderOnce();
      }
    };

    renderOnce();
    flush();

    const extractText = (node: unknown): string => {
      if (node == null || typeof node === 'boolean') return '';
      if (typeof node === 'string' || typeof node === 'number') return String(node);
      if (Array.isArray(node)) return node.map(extractText).join('');
      if (React.isValidElement(node)) {
        const props = node.props as { className?: unknown; children?: unknown };
        if (typeof props.className === 'string' && props.className.includes('sr-only')) {
          return '';
        }
        return extractText(props.children);
      }
      return '';
    };

    return {
      tree: () => currentTree,
      text: () => extractText(currentTree),
      className: () =>
        String((currentTree?.props as { className?: unknown } | undefined)?.className ?? ''),
      rerender: (nextProps: P) => {
        currentProps = nextProps;
        renderOnce();
        flush();
      },
      flush: () => {
        if (dirty && mounted) {
          flush();
        }
      },
      unmount: () => {
        mounted = false;
        for (const rec of effectSlots) {
          if (rec && typeof rec.cleanup === 'function') {
            rec.cleanup();
            rec.cleanup = undefined;
          }
        }
      },
    };
  }

  return { hooks, mount };
}

describe('Issue #81 AC #5 — ActiveMockCountdown live ticking, serverNow drift resync, and expiry', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    vi.doUnmock('react');
    mockedRouter.refresh.mockClear();
  });

  it('formats countdown remaining time cleanly across hours, minutes, seconds, and zero', () => {
    expect(formatCountdownLeft(7200)).toBe('2:00:00 left');
    expect(formatCountdownLeft(7182)).toBe('1:59:42 left');
    expect(formatCountdownLeft(3600)).toBe('1:00:00 left');
    expect(formatCountdownLeft(3599)).toBe('59:59 left');
    expect(formatCountdownLeft(245)).toBe('4:05 left');
    expect(formatCountdownLeft(9)).toBe('0:09 left');
    expect(formatCountdownLeft(0)).toBe('0:00 left');
    expect(formatCountdownLeft(-15)).toBe('0:00 left');

    const expiresMs = Date.parse('2026-12-25T12:00:00.000Z');
    // Client clock 5s behind server -> 5s less remaining than raw client clock suggests
    expect(
      computeCountdownRemainingSeconds(
        expiresMs,
        5_000,
        Date.parse('2026-12-25T11:59:00.000Z')
      )
    ).toBe(55);
  });

  it('decrements second-by-second with real interval ticks, resyncs on serverNow updates, triggers refresh/onExpired on 0:00, and cleans up on unmount', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T11:59:55.000Z'));

    const { hooks, mount } = createCountdownHookHarness();
    const router = { push: vi.fn(), refresh: vi.fn() };
    const onExpired = vi.fn();

    vi.resetModules();
    vi.doMock('react', async () => {
      const actual = await vi.importActual<typeof import('react')>('react');
      return {
        ...actual,
        ...hooks,
        default: { ...actual, ...hooks },
      };
    });
    vi.doMock('next/navigation', () => ({
      useRouter: () => router,
    }));

    const { ActiveMockCountdown: LiveCountdown } = await import(
      '@/components/course/ActiveMockCountdown'
    );

    const inst = mount(LiveCountdown, {
      expiresAt: '2026-12-25T12:00:00.000Z',
      serverNow: '2026-12-25T11:59:55.000Z',
      onExpired,
    });

    try {
      expect(inst.text()).toBe('0:05 left');
      expect(inst.className()).toContain('text-bad');
      expect(router.refresh).not.toHaveBeenCalled();

      // Tick 1s -> 0:04 left
      vi.advanceTimersByTime(1_000);
      inst.flush();
      expect(inst.text()).toBe('0:04 left');
      expect(router.refresh).not.toHaveBeenCalled();

      // Tick 1s -> 0:03 left
      vi.advanceTimersByTime(1_000);
      inst.flush();
      expect(inst.text()).toBe('0:03 left');

      // Server drift resync: server says it is 11:59:58 (2 seconds left instead of 3)
      inst.rerender({
        expiresAt: '2026-12-25T12:00:00.000Z',
        serverNow: '2026-12-25T11:59:58.000Z',
        onExpired,
      });
      expect(inst.text()).toBe('0:02 left');

      // Tick 1s -> 0:01 left
      vi.advanceTimersByTime(1_000);
      inst.flush();
      expect(inst.text()).toBe('0:01 left');
      expect(router.refresh).not.toHaveBeenCalled();

      // Tick 1s -> 0:00 left -> triggers refresh & onExpired immediately!
      vi.advanceTimersByTime(1_000);
      inst.flush();
      expect(inst.text()).toBe('0:00 left');
      expect(router.refresh).toHaveBeenCalledTimes(1);
      expect(onExpired).toHaveBeenCalledTimes(1);

      // 1s later -> within 2s retry cooldown, must NOT refresh again
      vi.advanceTimersByTime(1_000);
      inst.flush();
      expect(router.refresh).toHaveBeenCalledTimes(1);

      // +1s (2s total since first refresh) -> retry #2 fires
      vi.advanceTimersByTime(1_000);
      inst.flush();
      expect(router.refresh).toHaveBeenCalledTimes(2);
      expect(onExpired).toHaveBeenCalledTimes(2);

      // Unmount stops interval cleanly -> no more refreshes even after 10s
      inst.unmount();
      vi.advanceTimersByTime(10_000);
      expect(router.refresh).toHaveBeenCalledTimes(2);
    } finally {
      inst.unmount();
    }
  });

  it('renders accessible role="timer" aria-live="off" with urgency color tiers via SSR', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-25T10:00:00.000Z'));

    // > 15m -> normal muted text
    const calmHtml = renderToStaticMarkup(
      React.createElement(ActiveMockCountdown, {
        expiresAt: '2026-12-25T11:30:00.000Z',
        serverNow: '2026-12-25T10:00:00.000Z',
      })
    );
    expect(calmHtml).toContain('role="timer"');
    expect(calmHtml).toContain('aria-live="off"');
    expect(calmHtml).toContain('text-ink-muted');
    expect(stripHtml(calmHtml)).toBe('1:30:00 left');

    // <= 15m -> warning color
    const warnHtml = renderToStaticMarkup(
      React.createElement(ActiveMockCountdown, {
        expiresAt: '2026-12-25T10:12:00.000Z',
        serverNow: '2026-12-25T10:00:00.000Z',
      })
    );
    expect(warnHtml).toContain('text-warn');
    expect(stripHtml(warnHtml)).toBe('12:00 left');

    // <= 5m -> urgent color
    const badHtml = renderToStaticMarkup(
      React.createElement(ActiveMockCountdown, {
        expiresAt: '2026-12-25T10:04:05.000Z',
        serverNow: '2026-12-25T10:00:00.000Z',
      })
    );
    expect(badHtml).toContain('text-bad');
    expect(stripHtml(badHtml)).toBe('4:05 left');
  });
});

describe('Issue #81 — Longest live Lesson title renders cleanly without button duplication', () => {
  it('wraps the longest actual Lesson title from every registered course cleanly in the hero headline and keeps the button short', () => {
    const courses = resolveSweepCourses();
    expect(courses.length).toBeGreaterThan(0);

    for (const course of courses) {
      const paths = resolveCourseSweepPaths(course);
      const yamlFiles = walkCourseYamlFiles(paths.lessonsDir);
      expect(yamlFiles, `${course.examCode} lesson count`).toHaveLength(
        course.expectedLessonCount
      );
      if (course.expectedLessonCount === 0) continue; // no title to measure yet

      let longestTitle = '';
      for (const file of yamlFiles) {
        const parsed = parseYaml(fs.readFileSync(file, 'utf8')) as {
          title?: string;
          learner_title?: string;
        };
        const effective = formatLearnerTitle(parsed.title ?? '', parsed.learner_title);
        if (effective.length > longestTitle.length) {
          longestTitle = effective;
        }
      }
      expect(longestTitle.length, `${course.examCode} longest title`).toBeGreaterThan(
        course.examCode === 'ccar-f' ? 30 : 10
      );

      const { examDomains, mockExams } = makeCourseFixture();
      examDomains[0].topics[0].lessons[0].title = longestTitle;

      const action = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
      });

      expect(action.headline).toBe(longestTitle);
      expect(action.ctaLabel).toBe('Start lesson');

      const html = renderToStaticMarkup(
        React.createElement(CourseHomeView, {
          data: makeCourseHomeDto(action, examDomains, mockExams),
          learnerEmail: 'learner@example.com',
        })
      );
      expect(extractElementTextById(html, 'course-home-headline')).toBe(longestTitle);
      expect(html).toMatch(/<h1[^>]*id="course-home-headline"[^>]*class="[^"]*\bbreak-words\b/);
      expect(html).not.toMatch(/<h1[^>]*id="course-home-headline"[^>]*class="[^"]*\btruncate\b/);
      expect(extractElementTextByTestId(html, 'primary-action-cta')).toBe('Start lesson');
    }
  });
});

function makeSplitCourseFixture(): {
  examDomains: CourseHomeExamDomainDTO[];
  mockExams: CourseHomeMockExamDTO[];
} {
  const { examDomains, mockExams } = makeCourseFixture();
  // Expand Topic 1.2 to mirror the real 3-lesson split Topic with mid-topic after_lesson_id
  const topic12 = examDomains[0].topics[1];
  topic12.lessons = [
    {
      lessonId: 'topic-1-2-lesson-1',
      title: 'Splitting work across subagents',
      slug: 'topic-1-2-lesson-1',
      displayOrder: 1,
      isLab: false,
      status: 'not_started',
      href: '/lessons/topic-1-2-lesson-1',
      unlocked: true,
    },
    {
      lessonId: 'topic-1-2-lesson-2',
      title: 'Give each subagent exactly what it needs',
      slug: 'topic-1-2-lesson-2',
      displayOrder: 2,
      isLab: false,
      status: 'not_started',
      href: '/lessons/topic-1-2-lesson-2',
      unlocked: true,
    },
    {
      lessonId: 'topic-1-2-lesson-3',
      title: 'Build a small team of agents',
      slug: 'topic-1-2-lesson-3',
      displayOrder: 3,
      isLab: true,
      status: 'not_started',
      href: '/lessons/topic-1-2-lesson-3',
      unlocked: true,
    },
  ];
  topic12.totalLessons = 3;
  topic12.notStartedLessons = 3;
  topic12.topicTests = [
    {
      formId: 'tt-1-2-mid',
      stableFormId: 'tt-1-2-mid',
      title: 'Topic test 1 of 2',
      formRole: 'mid_topic',
      afterLessonId: 'topic-1-2-lesson-2',
      displayOrder: 1,
      itemCount: 6,
      href: '/topics/topic-1-2/tests/tt-1-2-mid',
      unlocked: true,
      completed: false,
      latestAccuracyPct: null,
    },
    {
      formId: 'tt-1-2-end',
      stableFormId: 'tt-1-2-end',
      title: 'Topic test 2 of 2',
      formRole: 'end_of_topic',
      afterLessonId: null,
      displayOrder: 2,
      itemCount: 6,
      href: '/topics/topic-1-2/tests/tt-1-2-end',
      unlocked: true,
      completed: false,
      latestAccuracyPct: null,
    },
  ];
  examDomains[0].totalLessons = examDomains[0].topics.reduce((s, t) => s + t.totalLessons, 0);
  return { examDomains, mockExams };
}

describe('Issue #112 — Course suggestion order, mid-topic after_lesson_id, and Mock Exam gate', () => {
  it('enforces the exact priority cascade across all 7 states in order', () => {
    const { examDomains, mockExams } = makeSplitCourseFixture();
    // Complete Topic 1.1 Lesson 1 so tt-1-1-end is a due Topic Test, while Topic 1.2 Lesson 1 is next Lesson
    examDomains[0].topics[0].lessons[0].status = 'completed';
    // Put Topic 2.1 in Needs Review (< 65%)
    examDomains[1].topics[0].mastery = makeMastery('needs_review', 50, 3, 6, 6);
    // Add an open Mock Exam review flag on Topic 3.1
    const openFlag: OpenReviewFlagDTO = {
      taskStatementId: '3.1',
      taskStatementTitle: 'Configure CLAUDE.md hierarchy',
      topicId: 'topic-3-1',
      topicTitle: 'Project rules in CLAUDE.md',
      domainId: 'd3',
      domainCode: 'D3',
      domainTitle: 'Claude Code Configuration & Workflows',
      lastCorrect: 1,
      lastTotal: 3,
      lastAccuracyPct: 33.3,
      sourceAttemptId: 'att_m1',
      sourceStableFormId: 'mock-exam-1',
      raisedAt: '2026-12-26T09:00:00.000Z',
      topicHref: '/topics/topic-3-1',
    };
    // Mark Topic 1.2 Lesson 1 in_progress
    examDomains[0].topics[1].lessons[0].status = 'in_progress';

    // 1. Running test beats everything
    const s1 = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [
        {
          lessonId: 'topic-1-2-lesson-1',
          topicId: 'topic-1-2',
          title: 'Splitting work across subagents',
          updatedAt: '2026-12-26T09:10:00.000Z',
        },
      ],
      openReviewFlags: [openFlag],
      activeAttempt: {
        attemptId: 'att_running',
        formId: 'tt-1-1-end',
        formKind: 'topic_test',
        topicId: 'topic-1-1',
        title: 'Topic test: How agents loop',
      },
    });
    expect(s1.kind).toBe('resume_attempt');

    // 2. Unfinished Lesson beats Needs Review Topic, review suggestion, due Topic Test, next Lesson, next Mock Exam
    const s2 = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [
        {
          lessonId: 'topic-1-2-lesson-1',
          topicId: 'topic-1-2',
          title: 'Splitting work across subagents',
          updatedAt: '2026-12-26T09:10:00.000Z',
        },
      ],
      openReviewFlags: [openFlag],
    });
    expect(s2.kind).toBe('continue_lesson');
    expect(s2.lessonId).toBe('topic-1-2-lesson-1');

    // 3. Needs Review Topic beats review suggestion, due Topic Test, next Lesson, next Mock Exam
    examDomains[0].topics[1].lessons[0].status = 'not_started';
    const s3 = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      openReviewFlags: [openFlag],
    });
    expect(s3.kind).toBe('review_topic');
    expect(s3.topicId).toBe('topic-2-1');

    // 3b. Under #190, a Topic scored 65%-79% (< 80%) also triggers Priority 6 until its Step is opened or score reaches >= 80%
    examDomains[1].topics[0].mastery = makeMastery('developing', 70, 4, 6, 6);
    const s3b = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      openReviewFlags: [openFlag],
    });
    expect(s3b.kind).toBe('review_topic');
    expect(s3b.topicId).toBe('topic-2-1');

    // 4. Once that Topic reaches >= 80% (or its Step is opened), Review suggestion beats due Topic Test, next Lesson, next Mock Exam
    examDomains[1].topics[0].mastery = makeMastery('mastered', 83.3, 5, 6, 6);
    const s4 = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      openReviewFlags: [openFlag],
    });
    expect(s4.kind).toBe('review_suggestion');
    expect(s4.topicId).toBe('topic-3-1');

    // 5. Due Topic Test (tt-1-1-end) beats next Lesson (topic-1-2-lesson-1) and next Mock Exam
    const s5 = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      openReviewFlags: [],
    });
    expect(s5).toMatchObject({
      kind: 'take_topic_test',
      label: 'Next',
      headline: 'Topic test: How agents loop',
      ctaLabel: 'Open topic test',
      ctaHref: '/topics/topic-1-1/tests/tt-1-1-end',
      topicId: 'topic-1-1',
      formId: 'tt-1-1-end',
    });

    // 6. Once due Topic Test is taken, next Lesson is suggested
    examDomains[0].topics[0].topicTests[0].completed = true;
    const s6 = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      completedTopicTestFormIds: new Set(['tt-1-1-end']),
    });
    expect(s6).toMatchObject({
      kind: 'next_lesson',
      lessonId: 'topic-1-2-lesson-1',
      topicId: 'topic-1-2',
    });

    // 7. Once EVERY Topic Test has been taken (even with 70% developing scores, 0 Domains Mastered)
    // and their < 80% review Steps have been opened (#190), next Mock Exam is suggested
    const allTestIds = new Set<string>();
    for (const d of examDomains) {
      d.mastery = makeMastery('developing', 70, 4, 6, 6);
      for (const t of d.topics) {
        t.mastery = makeMastery('developing', 70, 4, 6, 6);
        for (const l of t.lessons) l.status = 'completed';
        for (const tt of t.topicTests) {
          tt.completed = true;
          tt.mostMissedStepOpenedAfterTest = true;
          allTestIds.add(tt.formId);
        }
      }
    }
    const s7 = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      completedTopicTestFormIds: allTestIds,
    });
    expect(s7).toMatchObject({
      kind: 'take_mock_exam',
      headline: 'Mock exam 1',
      ctaHref: '/mocks/mock-exam-1',
      mockFormId: 'mock-exam-1',
    });
  });

  it('walks a Learner who always presses the main button through Topic 1.1, mid-topic test in Topic 1.2, Lab 3, end test, and into Topic 2.1', () => {
    const { examDomains, mockExams } = makeSplitCourseFixture();
    const taken = new Set<string>();
    const step = () =>
      resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: taken,
      });

    // Step 1: Start Lesson 1.1.1
    expect(step()).toMatchObject({ kind: 'start_lesson', lessonId: 'topic-1-1-lesson-1' });

    // Finish Lesson 1.1.1 -> due end-of-topic test tt-1-1-end BEFORE Topic 1.2!
    examDomains[0].topics[0].lessons[0].status = 'completed';
    const dueEnd11 = step();
    expect(dueEnd11).toMatchObject({
      kind: 'take_topic_test',
      headline: 'Topic test: How agents loop',
      formId: 'tt-1-1-end',
      ctaHref: '/topics/topic-1-1/tests/tt-1-1-end',
    });
    // Render on CourseHomeView: hero has 1 primary button and highlights tt-1-1-end as Next
    const dueEnd11Html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeDto(dueEnd11, examDomains, mockExams),
        learnerEmail: 'learner@example.com',
      })
    );
    expect(extractElementTextByTestId(dueEnd11Html, 'topic-test-status-tt-1-1-end')).toBe('Next');

    // Take tt-1-1-end -> next is Topic 1.2 Lesson 1
    taken.add('tt-1-1-end');
    examDomains[0].topics[0].topicTests[0].completed = true;
    expect(step()).toMatchObject({ kind: 'next_lesson', lessonId: 'topic-1-2-lesson-1' });

    // Finish Topic 1.2 Lesson 1 -> next is Topic 1.2 Lesson 2 (mid-topic test is AFTER Lesson 2)
    examDomains[0].topics[1].lessons[0].status = 'completed';
    expect(step()).toMatchObject({ kind: 'next_lesson', lessonId: 'topic-1-2-lesson-2' });

    // Finish Topic 1.2 Lesson 2 -> due mid-topic test tt-1-2-mid BEFORE Topic 1.2 Lesson 3!
    examDomains[0].topics[1].lessons[1].status = 'completed';
    const dueMid12 = step();
    expect(dueMid12).toMatchObject({
      kind: 'take_topic_test',
      label: 'Next',
      headline: 'Topic test 1 of 2: Teams of agents',
      description: 'Check what stuck before the next lesson',
      ctaLabel: 'Open topic test',
      ctaHref: '/topics/topic-1-2/tests/tt-1-2-mid',
      topicId: 'topic-1-2',
      formId: 'tt-1-2-mid',
    });

    // Take tt-1-2-mid -> next is Topic 1.2 Lesson 3
    taken.add('tt-1-2-mid');
    examDomains[0].topics[1].topicTests[0].completed = true;
    expect(step()).toMatchObject({ kind: 'next_lesson', lessonId: 'topic-1-2-lesson-3' });

    // Finish Topic 1.2 Lesson 3 -> due end-of-topic test tt-1-2-end BEFORE Topic 2.1!
    examDomains[0].topics[1].lessons[2].status = 'completed';
    expect(step()).toMatchObject({
      kind: 'take_topic_test',
      headline: 'Topic test 2 of 2: Teams of agents',
      formId: 'tt-1-2-end',
      ctaHref: '/topics/topic-1-2/tests/tt-1-2-end',
    });

    // Take tt-1-2-end -> moves on to Topic 2.1 Lesson 1!
    taken.add('tt-1-2-end');
    examDomains[0].topics[1].topicTests[1].completed = true;
    expect(step()).toMatchObject({ kind: 'next_lesson', lessonId: 'topic-2-1-lesson-1' });
  });

  it('keeps everything open when a Learner skips a test and preserves one main button', () => {
    const { examDomains, mockExams } = makeSplitCourseFixture();
    // Finish Topic 1.1 Lesson 1, SKIP tt-1-1-end, and open Topic 1.2 Lesson 1 directly
    examDomains[0].topics[0].lessons[0].status = 'completed';
    examDomains[0].topics[1].lessons[0].status = 'in_progress';

    // All lessons & tests remain unlocked
    for (const d of examDomains) {
      for (const t of d.topics) {
        expect(t.unlocked).toBe(true);
        for (const l of t.lessons) expect(l.unlocked).toBe(true);
        for (const tt of t.topicTests) expect(tt.unlocked).toBe(true);
      }
    }

    // While Topic 1.2 Lesson 1 is in_progress, Continue lesson beats skipped due test
    const whileInProgress = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [
        {
          lessonId: 'topic-1-2-lesson-1',
          topicId: 'topic-1-2',
          title: 'Splitting work across subagents',
          updatedAt: '2026-12-26T09:15:00.000Z',
        },
      ],
    });
    expect(whileInProgress).toMatchObject({
      kind: 'continue_lesson',
      lessonId: 'topic-1-2-lesson-1',
    });

    // Once Topic 1.2 Lesson 1 is finished, the skipped due Topic Test is suggested cleanly with 1 main button
    examDomains[0].topics[1].lessons[0].status = 'completed';
    const afterSkippedLesson = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
    });
    expect(afterSkippedLesson).toMatchObject({
      kind: 'take_topic_test',
      formId: 'tt-1-1-end',
    });

    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeDto(afterSkippedLesson, examDomains, mockExams),
        learnerEmail: 'learner@example.com',
      })
    );
    const primaryMatches = html.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? [];
    expect(primaryMatches).toHaveLength(1);
    expect(html).toContain('href="/lessons/topic-1-2-lesson-2"');
  });

  it('handles a Learner who fails every Topic Test: below-80% review beats due tests/mocks until opened (#190), while taking all tests without Mastery (once reviewed) suggests Mock Exam 1', () => {
    const { examDomains, mockExams } = makeSplitCourseFixture();
    const allTestIds = new Set<string>();

    // Case A: Learner fails every Topic Test at 33% (< 65% -> needs_review on every Topic)
    for (const d of examDomains) {
      d.mastery = makeMastery('needs_review', 33.3, 2, 6, 6);
      for (const t of d.topics) {
        t.mastery = makeMastery('needs_review', 33.3, 2, 6, 6);
        for (const l of t.lessons) l.status = 'completed';
        for (const tt of t.topicTests) {
          tt.completed = true;
          tt.latestAccuracyPct = 33.3;
          allTestIds.add(tt.formId);
        }
      }
    }
    const allFailedNeedsReview = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      completedTopicTestFormIds: allTestIds,
    });
    // Per AC #2 & #190, below-80% Topic review precedes due Topic Test, next Lesson, and next Mock Exam
    expect(allFailedNeedsReview).toMatchObject({
      kind: 'review_topic',
      topicId: 'topic-1-1',
    });

    // Case B: Learner takes every Topic Test and misses the 80% Mastery target on every single one (66.7% developing, 0 Domains Mastered)
    for (const d of examDomains) {
      d.mastery = makeMastery('developing', 66.7, 4, 6, 6);
      for (const t of d.topics) {
        t.mastery = makeMastery('developing', 66.7, 4, 6, 6);
        for (const tt of t.topicTests) {
          tt.latestAccuracyPct = 66.7;
        }
      }
    }
    // Under #190, 66.7% (< 80%) still triggers Priority 6 until the review Step has been opened
    expect(
      resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: allTestIds,
      })
    ).toMatchObject({
      kind: 'review_topic',
      topicId: 'topic-1-1',
    });

    // Once the review Steps have been opened after the tests, Mock Exam 1 is suggested even with 0 Domains Mastered
    for (const d of examDomains) {
      for (const t of d.topics) {
        for (const tt of t.topicTests) {
          tt.mostMissedStepOpenedAfterTest = true;
        }
      }
    }
    const allDevelopingMock1 = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      completedTopicTestFormIds: allTestIds,
    });
    expect(allDevelopingMock1).toMatchObject({
      kind: 'take_mock_exam',
      headline: 'Mock exam 1',
      ctaHref: '/mocks/mock-exam-1',
      mockFormId: 'mock-exam-1',
    });

    // Case C: same Learner skipped one Lesson. The next Lesson comes before a Mock Exam.
    const skipped = examDomains[0].topics[0].lessons[0];
    skipped.status = 'not_started';
    expect(
      resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: allTestIds,
      })
    ).toMatchObject({ kind: 'next_lesson', lessonId: skipped.lessonId });
  });

  it('places mid-topic tests directly after their afterLessonId Lesson in TopicContentList and TopicDetailView, and resolves Topic primary action in interleaved order', () => {
    const lessons: TopicDetailDTO['lessons'] = [
      {
        lessonId: 'topic-1-2-lesson-1',
        title: 'Splitting work across subagents',
        slug: 'topic-1-2-lesson-1',
        displayOrder: 1,
        isLab: false,
        status: 'completed',
        currentBeatIndex: 3,
        totalBeats: 3,
        completedAt: '2026-12-26T08:00:00.000Z',
        updatedAt: '2026-12-26T08:00:00.000Z',
        href: '/lessons/topic-1-2-lesson-1',
        unlocked: true,
      },
      {
        lessonId: 'topic-1-2-lesson-2',
        title: 'Give each subagent exactly what it needs',
        slug: 'topic-1-2-lesson-2',
        displayOrder: 2,
        isLab: false,
        status: 'completed',
        currentBeatIndex: 3,
        totalBeats: 3,
        completedAt: '2026-12-26T08:10:00.000Z',
        updatedAt: '2026-12-26T08:10:00.000Z',
        href: '/lessons/topic-1-2-lesson-2',
        unlocked: true,
      },
      {
        lessonId: 'topic-1-2-lesson-3',
        title: 'Build a small team of agents',
        slug: 'topic-1-2-lesson-3',
        displayOrder: 3,
        isLab: true,
        status: 'not_started',
        currentBeatIndex: 0,
        totalBeats: null,
        completedAt: null,
        updatedAt: null,
        href: '/lessons/topic-1-2-lesson-3',
        unlocked: true,
      },
    ];
    const topicTests: TopicDetailDTO['topicTests'] = [
      {
        formId: 'tt-1-2-mid',
        stableFormId: 'tt-1-2-mid',
        title: 'Topic test 1 of 2',
        slug: 'tt-1-2-mid',
        formRole: 'mid_topic',
        afterLessonId: 'topic-1-2-lesson-2',
        displayOrder: 1,
        itemCount: 6,
        description: '',
        timingPolicy: 'untimed',
        assistancePolicy: 'unassisted',
        href: '/topics/topic-1-2/tests/tt-1-2-mid',
        unlocked: true,
        completed: false,
        latestAccuracyPct: null,
      },
      {
        formId: 'tt-1-2-end',
        stableFormId: 'tt-1-2-end',
        title: 'Topic test 2 of 2',
        slug: 'tt-1-2-end',
        formRole: 'end_of_topic',
        afterLessonId: null,
        displayOrder: 2,
        itemCount: 6,
        description: '',
        timingPolicy: 'untimed',
        assistancePolicy: 'unassisted',
        href: '/topics/topic-1-2/tests/tt-1-2-end',
        unlocked: true,
        completed: false,
        latestAccuracyPct: null,
      },
    ];

    // Topic detail cascade: after L1 & L2 done, suggests tt-1-2-mid BEFORE L3
    const midAction = resolveTopicDetailPrimaryAction({
      topicId: 'topic-1-2',
      lessons,
      topicTests,
      mastery: createNotStartedMastery(12),
    });
    expect(midAction).toMatchObject({
      kind: 'take_topic_test',
      ctaLabel: 'Open topic test',
      ctaHref: '/topics/topic-1-2/tests/tt-1-2-mid',
      formId: 'tt-1-2-mid',
    });

    // After tt-1-2-mid is taken, suggests Lesson 3
    const afterMidAction = resolveTopicDetailPrimaryAction({
      topicId: 'topic-1-2',
      lessons,
      topicTests: [
        { ...topicTests[0], completed: true, latestAccuracyPct: 83.3 },
        topicTests[1],
      ],
      mastery: makeMastery('mastered', 83.3, 5, 6, 12),
    });
    expect(afterMidAction).toMatchObject({
      kind: 'start_lesson',
      lessonId: 'topic-1-2-lesson-3',
    });

    // DOM order in TopicContentList: L1 -> L2 -> tt-1-2-mid -> L3 -> tt-1-2-end
    const listHtml = renderToStaticMarkup(
      React.createElement(TopicContentList, {
        topicId: 'topic-1-2',
        topicTitle: 'Teams of agents',
        lessons,
        topicTests,
        nextTopicTestFormId: 'tt-1-2-mid',
      })
    );
    const idxL1 = listHtml.indexOf('data-testid="topic-content-lesson-topic-1-2-lesson-1"');
    const idxL2 = listHtml.indexOf('data-testid="topic-content-lesson-topic-1-2-lesson-2"');
    const idxMid = listHtml.indexOf('data-testid="topic-content-test-tt-1-2-mid"');
    const idxL3 = listHtml.indexOf('data-testid="topic-content-lesson-topic-1-2-lesson-3"');
    const idxEnd = listHtml.indexOf('data-testid="topic-content-test-tt-1-2-end"');
    expect(idxL1).toBeGreaterThan(-1);
    expect(idxL2).toBeGreaterThan(idxL1);
    expect(idxMid).toBeGreaterThan(idxL2);
    expect(idxL3).toBeGreaterThan(idxMid);
    expect(idxEnd).toBeGreaterThan(idxL3);

    // TopicDetailView renders interleaved list + primary button targeting tt-1-2-mid
    const detail: TopicDetailDTO = {
      learnerId: 'lrn_1',
      contentReleaseId: 'rel_1',
      activeAttempt: null,
      examDomain: {
        domainId: 'd1',
        code: 'D1',
        title: 'Agentic Architecture & Orchestration',
        weightPercent: 27,
        displayOrder: 1,
      },
      topic: {
        topicId: 'topic-1-2',
        title: 'Teams of agents',
        summary: '',
        displayOrder: 2,
        taskStatementIds: ['1.2', '1.3'],
        unlocked: true,
      },
      mastery: createNotStartedMastery(12),
      openReviewFlags: [],
      taskStatements: [],
      progressSummary: {
        totalLessons: 3,
        completedLessons: 2,
        inProgressLessons: 0,
        notStartedLessons: 1,
      },
      primaryAction: midAction,
      lessons,
      topicTests,
      pastAttempts: [],
    };
    const detailHtml = renderToStaticMarkup(
      React.createElement(TopicDetailView, {
        detail,
        learnerEmail: 'learner@example.com',
      })
    );
    expect(extractElementTextByTestId(detailHtml, 'topic-primary-cta')).toBe('Open topic test');
    expect(extractElementTextByTestId(detailHtml, 'topic-primary-test-title')).toBe(
      'Topic test 1 of 2'
    );
    expect(extractElementTextByTestId(detailHtml, 'topic-test-status-tt-1-2-mid')).toBe('Next');
    expect(detailHtml.indexOf('topic-content-test-tt-1-2-mid')).toBeLessThan(
      detailHtml.indexOf('topic-content-lesson-topic-1-2-lesson-3')
    );
  });

  it('shows mid-topic test next step on LessonEndScreen for signed-in learners and preserves the same order up to the account gate for guests', () => {
    const midTestNextStep = {
      kind: 'topic_test' as const,
      href: '/topics/topic-1-2/tests/tt-1-2-mid',
      label: 'Take the topic test',
      title: 'Topic test 1 of 2: Teams of agents',
      formId: 'tt-1-2-mid',
    };

    const signedInHtml = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        quizQuestions: [],
        surfaces: [],
        nextStep: midTestNextStep,
        isGuest: false,
        busy: false,
        onRetakeQuiz: () => {},
        onGoToStep: () => {},
      })
    );
    expect(extractElementTextByTestId(signedInHtml, 'lesson-end-next-cta')).toBe(
      'Take the topic test'
    );
    expect(signedInHtml).toContain('href="/topics/topic-1-2/tests/tt-1-2-mid"');
    expect(extractElementTextByTestId(signedInHtml, 'lesson-end-next-title')).toBe(
      'Topic test 1 of 2: Teams of agents'
    );

    const guestTopicTestHtml = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        quizQuestions: [],
        surfaces: [],
        nextStep: midTestNextStep,
        isGuest: true,
        busy: false,
        onRetakeQuiz: () => {},
        onGoToStep: () => {},
      })
    );
    expect(extractElementTextByTestId(guestTopicTestHtml, 'lesson-end-next-cta')).toBe(
      'Create a free account'
    );
    expect(guestTopicTestHtml).toContain(
      'href="/sign-up?returnTo=%2Ftopics%2Ftopic-1-2%2Ftests%2Ftt-1-2-mid"'
    );
    expect(guestTopicTestHtml).toContain(
      'href="/sign-in?returnTo=%2Ftopics%2Ftopic-1-2%2Ftests%2Ftt-1-2-mid"'
    );
    expect(extractElementTextByTestId(guestTopicTestHtml, 'lesson-end-guest-note')).toBe(
      'Save your progress and take the topic test.'
    );

    const guestNextLessonHtml = renderToStaticMarkup(
      React.createElement(LessonEndScreen, {
        quizQuestions: [],
        surfaces: [],
        nextStep: {
          kind: 'next_lesson',
          href: '/lessons/topic-1-1-lesson-2',
          label: 'Next lesson',
          title: 'Debugging a stuck agent loop',
          lessonId: 'topic-1-1-lesson-2',
        },
        isGuest: true,
        busy: false,
        onRetakeQuiz: () => {},
        onGoToStep: () => {},
      })
    );
    expect(guestNextLessonHtml).toContain(
      'href="/sign-up?returnTo=%2Flessons%2Ftopic-1-1-lesson-2"'
    );
    expect(extractElementTextByTestId(guestNextLessonHtml, 'lesson-end-guest-note')).toBe(
      'Save your progress and continue to the next lesson.'
    );
  });

  it('declares after_lesson_id from content on all three mid-topic tests in content-private when present', async () => {
    const privateDir = path.join(REPO_ROOT, 'content-private');
    if (!fs.existsSync(path.join(privateDir, 'topic-tests'))) {
      return;
    }
    const loaded = await loadContentRelease({
      dir: path.join(REPO_ROOT, 'content'),
      privateDir,
      requireApprovals: false,
    });
    const midTests = loaded.topicTests
      .filter((tt) => tt.form_role === 'mid_topic')
      .map((tt) => ({ formId: tt.form_id, afterLessonId: tt.after_lesson_id }))
      .sort((a, b) => a.formId.localeCompare(b.formId));

    expect(midTests).toEqual([
      { formId: 'tt-1-2-mid', afterLessonId: 'topic-1-2-lesson-2' },
      { formId: 'tt-3-1-mid', afterLessonId: 'topic-3-1-lesson-2' },
      { formId: 'tt-4-2-mid', afterLessonId: 'topic-4-2-lesson-2' },
    ]);
  });
});
