import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
  }),
  usePathname: () => '/course',
  useSearchParams: () => new URLSearchParams(),
}));

import { CourseCurriculumNavigator } from '@/components/course/CourseCurriculumNavigator';
import { CourseHomeView } from '@/components/course/CourseHomeView';
import {
  CourseOverviewView,
  type CourseOverviewDomain,
  type CourseOverviewExamInfo,
} from '@/components/course/CourseOverviewView';
import { TopicDetailView } from '@/components/course/TopicDetailView';
import type { TopNavExamOption } from '@/components/chrome/TopNav';
import {
  getDefaultCcarFContract,
  getExamContract,
} from '@/lib/content/exam-contracts';
import type { CourseOutlineDTO, ExamWordDTO, GuideDifferenceDTO } from '@/lib/content/projections';
import { getDomainTheme } from '@/lib/course/domain-theme';
import {
  buildMergedExamDomains,
  type CourseHomeDTO,
  type TopicDetailDTO,
} from '@/lib/course/home-service';
import {
  formatVerifiedLanguagesSentence,
  numberToWord,
} from '@/lib/course/number-words';
import { createNotStartedMastery } from '@/lib/mastery/types';

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/\s+/g, ' ')
    .trim();
}

const TWO_OPEN_COURSES: readonly TopNavExamOption[] = [
  { examCode: 'ccar-f', shortName: 'Architect – Foundations' },
  { examCode: 'demo-f', shortName: 'Demo – Foundations' },
];

const ONE_OPEN_COURSE: readonly TopNavExamOption[] = [TWO_OPEN_COURSES[0]];

function makeCourseHomeFixture(overrides: Partial<CourseHomeDTO> = {}): CourseHomeDTO {
  const ccarContract = getDefaultCcarFContract();
  return {
    learnerId: 'learner-test-1',
    contentReleaseId: 'rel-ccar-f',
    serverNow: '2026-06-15T14:00:00.000Z',
    course: {
      courseId: 'ccar-f',
      title: 'Claude Certified Architect – Foundations',
      examCode: 'ccar-f',
      examGuideVersion: '1.2',
      summary: 'Architect Foundations summary.',
      shortName: ccarContract.shortName,
      questionsPerMock: ccarContract.mockShape.questionsPerMock,
      timeLimitMinutes: ccarContract.mockShape.timeLimitMinutes,
      contractMockCount: ccarContract.mockShape.mockExams,
    },
    activeAttempt: null,
    openReviewFlags: [],
    primaryAction: {
      kind: 'start_lesson',
      isBrandNewLearner: true,
      label: 'Start here',
      headline: 'How agents loop',
      description: 'Start the first lesson in the course.',
      ctaLabel: 'Start first lesson',
      ctaHref: '/lessons/topic-1-1-lesson-1',
      lessonId: 'topic-1-1-lesson-1',
      topicId: 'topic-1-1',
      attemptId: null,
      secondaryActions: [],
    },
    examDomains: ccarContract.examDomains.map((d) => ({
      domainId: d.domainId,
      code: d.code,
      title: d.title,
      plainLine: d.plainLine,
      shortLabel: d.shortLabel,
      weightPercent: d.weightPercent,
      displayOrder: d.displayOrder,
      taskStatementRange: d.taskStatementRange ?? '',
      plannedTopicCount: d.plannedTopicCount,
      hasPublishedContent: d.domainId === 'd1',
      mastery: createNotStartedMastery(),
      openReviewFlagCount: 0,
      openReviewFlags: [],
      totalLessons: d.domainId === 'd1' ? 2 : 0,
      completedLessons: 0,
      inProgressLessons: 0,
      topics:
        d.domainId === 'd1'
          ? [
              {
                topicId: 'topic-1-1',
                domainId: 'd1',
                title: 'How agents loop',
                summary: 'Agent loop mechanics.',
                displayOrder: 1,
                taskStatementIds: ['1.1'],
                unlocked: true,
                mastery: createNotStartedMastery(),
                openReviewFlags: [],
                totalLessons: 2,
                completedLessons: 0,
                inProgressLessons: 0,
                notStartedLessons: 2,
                topicTestCount: 1,
                hasSplitTopicTests: false,
                href: '/topics/topic-1-1',
                lessons: [
                  {
                    lessonId: 'topic-1-1-lesson-1',
                    title: 'Lesson one',
                    slug: 'lesson-one',
                    displayOrder: 1,
                    isLab: false,
                    status: 'not_started',
                    href: '/lessons/topic-1-1-lesson-1',
                    unlocked: true,
                  },
                  {
                    lessonId: 'topic-1-1-lesson-2',
                    title: 'Lesson two',
                    slug: 'lesson-two',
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
                    title: 'Topic test',
                    formRole: 'end_of_topic',
                    displayOrder: 1,
                    itemCount: 4,
                    completed: false,
                    latestAccuracyPct: null,
                    href: '/topics/topic-1-1/tests/tt-1-1-end',
                    unlocked: true,
                  },
                ],
              },
            ]
          : [],
    })),
    mockExams: ccarContract.plannedMocks.map((m) => ({
      formId: m.formId,
      stableFormId: m.stableFormId,
      title: m.title,
      description: m.description,
      displayOrder: m.displayOrder,
      timeLimitSeconds: m.timeLimitSeconds,
      scenarioCount: m.scenarioCount,
      itemCount: 4, // Deliberately small fixture count to verify UI reads contract (60/70), never itemCount
      isPublished: true,
      href: `/mocks/${m.formId}`,
      unlocked: true,
      practiceCount: 0,
      isActiveAttempt: false,
      activeAttemptId: null,
      firstAttemptScore: null,
    })),
    totals: {
      publishedTopics: 1,
      publishedLessons: 2,
      completedLessons: 0,
      inProgressLessons: 0,
    },
    ...overrides,
  };
}

describe('#224 — Number-to-word helper & verified languages sentence', () => {
  it('converts numbers generally with capitalization control and digit fallback', () => {
    expect(numberToWord(0, { capitalize: true })).toBe('Zero');
    expect(numberToWord(1, { capitalize: true })).toBe('One');
    expect(numberToWord(2, { capitalize: true })).toBe('Two');
    expect(numberToWord(3, { capitalize: true })).toBe('Three');
    expect(numberToWord(4, { capitalize: true })).toBe('Four');
    expect(numberToWord(5)).toBe('five');
    expect(numberToWord(7)).toBe('seven');
    expect(numberToWord(8)).toBe('eight');
    expect(numberToWord(10)).toBe('ten');
    expect(numberToWord(12, { capitalize: true })).toBe('Twelve');
    expect(numberToWord(21, { capitalize: true })).toBe('Twenty-one');
    expect(numberToWord(45)).toBe('forty-five');
    expect(numberToWord(99, { capitalize: true })).toBe('Ninety-nine');
    expect(numberToWord(100, { capitalize: true })).toBe('100');
  });

  it('formats 0, 1, 2, and 3+ verified languages cleanly', () => {
    expect(formatVerifiedLanguagesSentence([])).toBeNull();
    expect(formatVerifiedLanguagesSentence(['English'])).toBe(
      'The exam is available in English only.'
    );
    expect(formatVerifiedLanguagesSentence(['English', 'Japanese'])).toBe(
      'The exam is available in English and Japanese only.'
    );
    expect(formatVerifiedLanguagesSentence(['English', 'Japanese', 'Spanish'])).toBe(
      'The exam is available in English, Japanese, and Spanish only.'
    );
  });
});

describe('#224 — Six-color fixed cycle across 8 Exam Domains (zero new CSS tokens)', () => {
  it('preserves Architect – Foundations d1–d5 presets verbatim', () => {
    expect(getDomainTheme('d1')).toMatchObject({
      number: '01',
      shortLabel: 'Agents',
      dotBg: 'bg-role-agent',
      barBg: 'bg-role-agent/75',
    });
    expect(getDomainTheme('d2')).toMatchObject({
      number: '02',
      shortLabel: 'Tools & MCP',
      dotBg: 'bg-role-tool',
      barBg: 'bg-role-tool/75',
    });
    expect(getDomainTheme('d3')).toMatchObject({
      number: '03',
      shortLabel: 'Claude Code',
      dotBg: 'bg-role-hook',
      barBg: 'bg-role-hook/75',
    });
    expect(getDomainTheme('d4')).toMatchObject({
      number: '04',
      shortLabel: 'Prompts',
      dotBg: 'bg-role-policy',
      barBg: 'bg-role-policy/75',
    });
    expect(getDomainTheme('d5')).toMatchObject({
      number: '05',
      shortLabel: 'Context',
      dotBg: 'bg-role-user',
      barBg: 'bg-role-user/75',
    });
  });

  it('cycles (areaNumber - 1) mod 6 across 8 areas with role-human on 6 and wrapping to role-agent/role-tool on 7–8', () => {
    const demoContract = getExamContract('demo-f', '1.0');
    expect(demoContract.examDomains).toHaveLength(8);

    const expectedCycle = [
      { number: '01', dotBg: 'bg-role-agent', barBg: 'bg-role-agent/75' },
      { number: '02', dotBg: 'bg-role-tool', barBg: 'bg-role-tool/75' },
      { number: '03', dotBg: 'bg-role-hook', barBg: 'bg-role-hook/75' },
      { number: '04', dotBg: 'bg-role-policy', barBg: 'bg-role-policy/75' },
      { number: '05', dotBg: 'bg-role-user', barBg: 'bg-role-user/75' },
      { number: '06', dotBg: 'bg-role-human', barBg: 'bg-role-human/75' },
      { number: '07', dotBg: 'bg-role-agent', barBg: 'bg-role-agent/75' },
      { number: '08', dotBg: 'bg-role-tool', barBg: 'bg-role-tool/75' },
    ];

    demoContract.examDomains.forEach((domain, idx) => {
      const theme = getDomainTheme(
        domain.domainId,
        domain.displayOrder,
        idx,
        domain.shortLabel
      );
      expect(theme.number).toBe(expectedCycle[idx].number);
      expect(theme.dotBg).toBe(expectedCycle[idx].dotBg);
      expect(theme.barBg).toBe(expectedCycle[idx].barBg);
      expect(theme.shortLabel).toBe(domain.shortLabel);
      // #218 reconciliation #3: monochrome hairline tile/badge chrome stays neutral
      expect(theme.railBg).toBe('before:bg-line');
      expect(theme.borderLeftClass).toBe('border-l-line-strong');
      expect(theme.badgeClass).toContain('bg-raised');
      expect(theme.badgeClass).not.toContain('bg-role-');
    });
  });

  it('renders 8-area jump strip with 01–08 badges, contract short labels, 6-color dots, and preserved lg:px-4 spacing', () => {
    const demoContract = getExamContract('demo-f', '1.0');
    const html = renderToStaticMarkup(
      React.createElement(CourseCurriculumNavigator, {
        examDomains: demoContract.examDomains.map((d) => ({
          domainId: d.domainId,
          title: d.title,
          plainLine: d.plainLine,
          shortLabel: d.shortLabel,
          weightPercent: d.weightPercent,
          displayOrder: d.displayOrder,
          hasPublishedContent: d.domainId === 'demof-d3',
          totalLessons: d.domainId === 'demof-d3' ? 1 : 0,
          completedLessons: 0,
          masteryBand: null,
          reviewFlagCount: 0,
          status:
            d.domainId === 'demof-d3'
              ? { kind: 'lesson_count' as const, label: '1 lesson', className: 'text-ink-muted' }
              : { kind: 'coming_soon' as const, label: 'Coming soon', className: 'text-ink-faint' },
          topics: [],
        })),
        defaultOpenDomainId: 'demof-d3',
        totalLessons: 1,
        completedLessons: 0,
        heading: 'Demo – Foundations',
      })
    );
    const text = stripHtml(html);

    expect(text).toContain('Demo – Foundations');
    for (const d of demoContract.examDomains) {
      expect(text).toContain(d.shortLabel);
      expect(text).toContain(`0${d.displayOrder}`);
    }
    expect(html).toContain('bg-role-human');
    expect(html).toContain('lg:px-4');
  });
});

describe('#224 — Course headings, contract counts (#218 reconciled), and Topic study order', () => {
  it('keeps "How this course works", "Your course", and 1-open-Course parity while using contract counts at 2+ open Courses', () => {
    const singleHtml = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeFixture(),
        learnerEmail: 'learner@example.com',
        examId: 'ccar-f',
        showExamParam: false,
        openExams: ONE_OPEN_COURSE,
      })
    );
    const singleText = stripHtml(singleHtml);
    expect(singleText).toContain('How this course works');
    expect(singleText).not.toContain("What's in Architect – Foundations");
    expect(singleText).toContain('Your course');
    expect(singleText).toContain('Full 60-question mock exams');
    expect(singleText).toContain(
      "Four full-length practice exams, for when you've done the lessons"
    );
    // 1-open-Course AF parity preserves sampleMock.itemCount for frozen 4-item look-lock fixtures
    expect(singleText).toContain('4 questions · 120 min');
    expect(singleText).not.toContain('4 exams · 60 questions');
    expect(singleText).toContain('2 lessons · 1 test');
    expect(singleText).not.toContain('Topic 1 of');

    // Full 60-item AF release at 1 open Course renders 60 questions · 120 min
    const prodSingleData = makeCourseHomeFixture();
    prodSingleData.mockExams = prodSingleData.mockExams.map((m) => ({ ...m, itemCount: 60 }));
    const prodSingleText = stripHtml(
      renderToStaticMarkup(
        React.createElement(CourseHomeView, {
          data: prodSingleData,
          learnerEmail: 'learner@example.com',
          examId: 'ccar-f',
          showExamParam: false,
          openExams: ONE_OPEN_COURSE,
        })
      )
    );
    expect(prodSingleText).toContain('60 questions · 120 min');

    // 2+ open Courses always use contract questions (60), never fixture itemCount (4)
    const multiHtml = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeFixture(),
        learnerEmail: 'learner@example.com',
        examId: 'ccar-f',
        showExamParam: true,
        openExams: TWO_OPEN_COURSES,
      })
    );
    const multiText = stripHtml(multiHtml);
    expect(multiText).toContain("What's in Architect – Foundations");
    expect(multiText).not.toContain('How this course works');
    expect(multiHtml).toMatch(
      /<h2[^>]*id="exam-domains-heading"[^>]*>Architect – Foundations<\/h2>/
    );
    expect(multiText).toContain('60 questions · 120 min');
    expect(multiText).not.toContain('4 exams · 60 questions');
    expect(multiHtml).toContain('href="/mocks?exam=ccar-f"');
  });

  it('uses contract 70 questions / 120 min (never itemCount), singular/plural mock count words, and contractMockCount fallback at 0 published mocks', () => {
    const demoContract = getExamContract('demo-f', '1.0');
    const oneMockData = makeCourseHomeFixture({
      course: {
        courseId: 'demo-f',
        title: demoContract.fullName,
        examCode: 'demo-f',
        examGuideVersion: '1.0',
        summary: demoContract.courseSummary ?? '',
        shortName: demoContract.shortName,
        questionsPerMock: 70,
        timeLimitMinutes: 120,
        contractMockCount: 2,
      },
      mockExams: [
        {
          formId: 'demof-mock-1',
          stableFormId: 'demof-mock-1',
          title: 'Mock exam 1',
          description: 'Flat mock 1',
          displayOrder: 1,
          timeLimitSeconds: 7200,
          scenarioCount: 0,
          itemCount: 4,
          isPublished: true,
          href: '/mocks/demof-mock-1',
          unlocked: true,
          practiceCount: 0,
          isActiveAttempt: false,
          activeAttemptId: null,
          firstAttemptScore: null,
        },
      ],
    });
    const oneMockHtml = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: oneMockData,
        learnerEmail: 'learner@example.com',
        examId: 'demo-f',
        showExamParam: true,
        openExams: TWO_OPEN_COURSES,
      })
    );
    const oneMockText = stripHtml(oneMockHtml);
    expect(oneMockText).toContain("What's in Demo – Foundations");
    expect(oneMockText).toContain('Full 70-question mock exams');
    expect(oneMockText).toContain(
      "One full-length practice exam, for when you've done the lessons"
    );
    expect(oneMockText).toContain('70 questions · 120 min');
    const mockSectionMatch = oneMockHtml.match(
      /<section[^>]*data-testid="mock-exams-summary"[\s\S]*?<\/section>/
    );
    expect(mockSectionMatch).not.toBeNull();
    expect(stripHtml(mockSectionMatch![0])).toContain('70 questions · 120 min');
    expect(stripHtml(mockSectionMatch![0])).not.toContain('4 questions');

    const zeroMocksData = makeCourseHomeFixture({
      course: oneMockData.course,
      mockExams: [],
    });
    const zeroMocksText = stripHtml(
      renderToStaticMarkup(
        React.createElement(CourseHomeView, {
          data: zeroMocksData,
          learnerEmail: 'learner@example.com',
          examId: 'demo-f',
          showExamParam: true,
          openExams: TWO_OPEN_COURSES,
        })
      )
    );
    expect(zeroMocksText).toContain(
      "Two full-length practice exams, for when you've done the lessons"
    );
    expect(zeroMocksText).toContain('70 questions · 120 min');
  });

  it('adds Topic <N> of <M> · ONLY when topicStudyOrder differs from area order', () => {
    const demoContract = getExamContract('demo-f', '1.0');
    const outline: CourseOutlineDTO = {
      contentReleaseId: 'rel-demo-f',
      course: {
        courseId: 'demo-f',
        title: demoContract.fullName,
        examCode: 'demo-f',
        examGuideVersion: '1.0',
        summary: 'Demo summary',
        outOfScopeRules: [],
        topicStudyOrder: ['demof-topic-alpha', 'demof-topic-beta'],
      },
      examDomains: [
        {
          domainId: 'demof-d1',
          title: demoContract.examDomains[0].title,
          weightPercent: demoContract.examDomains[0].weightPercent,
          displayOrder: 1,
          taskStatements: [],
          topics: [
            {
              topicId: 'demof-topic-beta',
              title: 'Beta topic',
              summary: 'Beta',
              displayOrder: 1,
              taskStatementIds: [],
              lessons: [
                {
                  lessonId: 'demof-l-beta',
                  title: 'Beta lesson',
                  slug: 'beta-lesson',
                  displayOrder: 1,
                  isLab: false,
                  contentSha256: 'a'.repeat(64),
                },
              ],
              topicTests: [],
            },
          ],
        },
        {
          domainId: 'demof-d3',
          title: demoContract.examDomains[2].title,
          weightPercent: demoContract.examDomains[2].weightPercent,
          displayOrder: 3,
          taskStatements: [],
          topics: [
            {
              topicId: 'demof-topic-alpha',
              title: 'Alpha topic',
              summary: 'Alpha',
              displayOrder: 1,
              taskStatementIds: [],
              lessons: [
                {
                  lessonId: 'demof-l-alpha',
                  title: 'Alpha lesson',
                  slug: 'alpha-lesson',
                  displayOrder: 1,
                  isLab: false,
                  contentSha256: 'b'.repeat(64),
                },
              ],
              topicTests: [
                {
                  formId: 'demof-tt-alpha',
                  stableFormId: 'demof-tt-alpha',
                  title: 'Topic test',
                  slug: 'topic-test',
                  formRole: 'end_of_topic',
                  displayOrder: 1,
                  itemCount: 4,
                  afterLessonId: null,
                },
              ],
            },
          ],
        },
      ],
      mockExams: [],
    };

    const reorderedDomains = buildMergedExamDomains(
      outline,
      new Map(),
      null,
      [],
      new Set(),
      new Map(),
      new Map(),
      new Set(),
      { examCode: 'demo-f', contract: demoContract }
    );
    const d3 = reorderedDomains.find((d) => d.domainId === 'demof-d3')!;
    const d1 = reorderedDomains.find((d) => d.domainId === 'demof-d1')!;
    expect(d3.topics[0].studyPosition).toBe(1);
    expect(d3.topics[0].studyTotal).toBe(2);
    expect(d1.topics[0].studyPosition).toBe(2);
    expect(d1.topics[0].studyTotal).toBe(2);

    // Render and confirm exact "Topic 1 of 2 · 1 lesson · 1 test" string
    const html = renderToStaticMarkup(
      React.createElement(CourseCurriculumNavigator, {
        examDomains: reorderedDomains.map((domain) => ({
          domainId: domain.domainId,
          title: domain.title,
          plainLine: domain.plainLine,
          shortLabel: domain.shortLabel,
          weightPercent: domain.weightPercent,
          displayOrder: domain.displayOrder,
          hasPublishedContent: domain.hasPublishedContent,
          totalLessons: domain.totalLessons,
          completedLessons: 0,
          masteryBand: null,
          reviewFlagCount: 0,
          status: domain.hasPublishedContent
            ? { kind: 'lesson_count' as const, label: '1 lesson', className: 'text-ink-muted' }
            : { kind: 'coming_soon' as const, label: 'Coming soon', className: 'text-ink-faint' },
          topics: domain.topics.map((t) => ({
            topicId: t.topicId,
            title: t.title,
            href: t.href,
            studyPosition: t.studyPosition,
            studyTotal: t.studyTotal,
            masteryBand: null,
            masteryLabel: null,
            reviewFlagStatus: null,
            lessons: t.lessons.map((l) => ({
              lessonId: l.lessonId,
              title: l.title,
              href: l.href,
              status: 'upcoming' as const,
              isLab: false,
            })),
            topicTests: t.topicTests.map((tt) => ({
              formId: tt.formId,
              stableFormId: tt.stableFormId,
              title: tt.title,
              afterLessonId: null,
              href: tt.href,
              completed: false,
              latestAccuracyPct: null,
              itemCount: tt.itemCount,
            })),
          })),
        })),
        defaultOpenDomainId: 'demof-d3',
        totalLessons: 2,
        completedLessons: 0,
      })
    );
    expect(stripHtml(html)).toContain('Topic 1 of 2 · 1 lesson · 1 test');

    // When topicStudyOrder matches area order, studyPosition is omitted completely
    const matchingOrderOutline: CourseOutlineDTO = {
      ...outline,
      course: {
        ...outline.course,
        topicStudyOrder: ['demof-topic-beta', 'demof-topic-alpha'],
      },
    };
    const sameOrderDomains = buildMergedExamDomains(
      matchingOrderOutline,
      new Map(),
      null,
      [],
      new Set(),
      new Map(),
      new Map(),
      new Set(),
      { examCode: 'demo-f', contract: demoContract }
    );
    expect(sameOrderDomains.find((d) => d.domainId === 'demof-d3')!.topics[0].studyPosition).toBeUndefined();
    expect(sameOrderDomains.find((d) => d.domainId === 'demof-d1')!.topics[0].studyPosition).toBeUndefined();
  });
});

describe('#224 — TopicDetailView non-Architect vs Architect – Foundations', () => {
  function makeTopicFixture(examCode: 'ccar-f' | 'demo-f'): TopicDetailDTO {
    const isDemo = examCode === 'demo-f';
    return {
      learnerId: 'learner-1',
      contentReleaseId: isDemo ? 'rel-demo-f' : 'rel-ccar-f',
      activeAttempt: null,
      examDomain: isDemo
        ? {
            domainId: 'demof-d6',
            code: 'D6',
            title: 'Demo Foundations Context & State',
            plainLine: 'Keeping long conversations fast and lean',
            shortLabel: 'Context',
            weightPercent: 12,
            displayOrder: 6,
          }
        : {
            domainId: 'd1',
            code: 'D1',
            title: 'Agentic Architecture & Orchestration',
            plainLine: 'How agents work, alone and in teams',
            shortLabel: 'Agents',
            weightPercent: 27,
            displayOrder: 1,
          },
      topic: {
        topicId: isDemo ? 'demof-topic-context' : 'topic-1-1',
        title: isDemo ? 'Managing context windows' : 'How agents loop',
        summary: 'Summary text.',
        displayOrder: 1,
        taskStatementIds: [isDemo ? 'demof-ts-6-1' : '1.1'],
        unlocked: true,
      },
      mastery: createNotStartedMastery(),
      openReviewFlags: [
        {
          taskStatementId: isDemo ? 'demof-ts-6-1' : '1.1',
          taskStatementTitle: isDemo
            ? 'Design bounded conversation compaction'
            : 'Design and implement agentic loops',
          learnerLabel: isDemo
            ? 'Trim long transcripts without dropping critical facts'
            : null,
          topicId: isDemo ? 'demof-topic-context' : 'topic-1-1',
          topicTitle: isDemo ? 'Managing context windows' : 'How agents loop',
          domainId: isDemo ? 'demof-d6' : 'd1',
          domainCode: isDemo ? 'D6' : 'D1',
          domainTitle: isDemo
            ? 'Demo Foundations Context & State'
            : 'Agentic Architecture & Orchestration',
          lastCorrect: 0,
          lastTotal: 2,
          lastAccuracyPct: 0,
          sourceAttemptId: 'att-1',
          sourceStableFormId: isDemo ? 'demof-mock-1' : 'mock-exam-1',
          raisedAt: '2026-06-15T12:00:00.000Z',
          topicHref: isDemo ? '/topics/demof-topic-context' : '/topics/topic-1-1',
        },
      ],
      taskStatements: [
        {
          taskStatementId: isDemo ? 'demof-ts-6-1' : '1.1',
          title: isDemo
            ? 'Design bounded conversation compaction'
            : 'Design and implement agentic loops',
          learnerLabel: isDemo
            ? 'Trim long transcripts without dropping critical facts'
            : null,
          description: 'Description.',
          examGuideVersion: isDemo ? '1.0' : '1.2',
          isV12Addition: false,
        },
      ],
      progressSummary: {
        totalLessons: 1,
        completedLessons: 0,
        inProgressLessons: 0,
        notStartedLessons: 1,
      },
      primaryAction: {
        kind: 'start_lesson',
        ctaLabel: 'Start lesson',
        ctaHref: isDemo ? '/lessons/demof-l-1' : '/lessons/topic-1-1-lesson-1',
        description: 'Start the lesson.',
        lessonId: isDemo ? 'demof-l-1' : 'topic-1-1-lesson-1',
      },
      lessons: [
        {
          lessonId: isDemo ? 'demof-l-1' : 'topic-1-1-lesson-1',
          title: 'First lesson',
          slug: 'first-lesson',
          displayOrder: 1,
          isLab: false,
          status: 'not_started',
          currentBeatIndex: 0,
          totalBeats: 2,
          completedAt: null,
          updatedAt: null,
          href: isDemo ? '/lessons/demof-l-1' : '/lessons/topic-1-1-lesson-1',
          unlocked: true,
        },
      ],
      topicTests: [],
      pastAttempts: [],
    };
  }

  it('renders area shortLabel on breadcrumb and medium-ink guide skill name + learner_label without numbers on non-Architect exams', () => {
    const html = renderToStaticMarkup(
      React.createElement(TopicDetailView, {
        detail: makeTopicFixture('demo-f'),
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
        showExamParam: true,
        openExams: TWO_OPEN_COURSES,
      })
    );
    const text = stripHtml(html);

    expect(text).toContain('Area 6 · Context');
    expect(html).toContain('href="/course?exam=demo-f"');
    // Both "What the exam expects" and mock review suggestions render medium-ink guide name + " — <plain line>"
    expect(text).toContain(
      'Design bounded conversation compaction — Trim long transcripts without dropping critical facts'
    );
    expect(text).not.toContain('Exam objective');
    expect(text).not.toContain('demof-ts-6-1');
    expect(html).toMatch(
      /<span class="font-medium text-ink">Design bounded conversation compaction<\/span> — Trim long transcripts without dropping critical facts/
    );
  });

  it('keeps Architect – Foundations "Exam objective 1.1 — <title>" and bare mock review suggestion title verbatim', () => {
    const html = renderToStaticMarkup(
      React.createElement(TopicDetailView, {
        detail: makeTopicFixture('ccar-f'),
        learnerEmail: 'learner@example.com',
        examCode: 'ccar-f',
        showExamParam: false,
        openExams: ONE_OPEN_COURSE,
      })
    );
    const text = stripHtml(html);

    expect(text).toContain('Area 1 · Agents');
    expect(text).toContain('Exam objective 1.1 — Design and implement agentic loops');
    expect(html).toContain(
      '<p class="min-w-0 text-ui text-ink break-words">Design and implement agentic loops</p>'
    );
  });
});

interface OverviewTestCase {
  label: string;
  examInfo: CourseOverviewExamInfo;
  domains: CourseOverviewDomain[];
  domainObjectives: Record<
    string,
    { taskStatementId: string; title: string; learnerLabel?: string | null }[]
  >;
  examWords: ExamWordDTO[];
  guideDifferences: GuideDifferenceDTO[];
  expectedSubtitle: string;
  expectedWhatsInIt: string;
  expectedAreasHeading: string;
  expectedAreasIntro: string;
  expectedSkillsHeading: string;
  expectedFeeLine: string;
  expectedDeliverySubstring: string;
  expectedLanguageSentence: string | null;
  expectExclusionsAccordion: boolean;
  expectWordsAccordion: boolean;
  expectDifferencesAccordion: boolean;
  expectedScoringPhrase: string;
}

describe('#224 — CourseOverviewView table-driven contract wording (AF, 70-Q single-answer, Pro multi-response)', () => {
  const SEVEN_AREA_DOMAINS: CourseOverviewDomain[] = Array.from({ length: 7 }, (_, i) => ({
    domainId: `dvf-d${i + 1}`,
    code: `D${i + 1}`,
    title: `Developer Domain ${i + 1}`,
    plainLine: `Plain line for domain ${i + 1}`,
    shortLabel: `Area ${i + 1}`,
    weightPercent: i === 0 ? 16 : 14,
    displayOrder: i + 1,
  }));

  const EIGHT_AREA_DOMAINS: CourseOverviewDomain[] = Array.from({ length: 8 }, (_, i) => ({
    domainId: `dvp-d${i + 1}`,
    code: `D${i + 1}`,
    title: `Pro Domain ${i + 1}`,
    plainLine: `Pro plain line ${i + 1}`,
    shortLabel: `Pro ${i + 1}`,
    weightPercent: i < 4 ? 13 : 12,
    displayOrder: i + 1,
  }));

  const OVERVIEW_CASES: OverviewTestCase[] = [
    {
      label: '70-question single-answer (7 areas, $125, 0 verified languages, empty exclusions/words/diffs)',
      examInfo: {
        examCode: 'ccdv-f',
        fullName: 'Claude Certified Developer – Foundations',
        shortName: 'Developer – Foundations',
        referenceCode: 'CCDV-F',
        guideVersion: '1.0',
        prerequisiteShortName: null,
        questionsPerMock: 70,
        scoredQuestionsPerMock: 60,
        unscoredQuestions: 10,
        scenariosEnabled: false,
        scenariosPerMock: null,
        totalScenarioArchetypes: null,
        allowsMultipleResponse: false,
        timeLimitMinutes: 120,
        feeUsd: 125,
        verifiedLanguages: [],
        exclusions: [],
        defaultCounts: { lessons: 24, topicTests: 14, mockExams: 4 },
        usesExamObjectives: false,
      },
      domains: SEVEN_AREA_DOMAINS,
      domainObjectives: {
        'dvf-d1': [
          {
            taskStatementId: 'dvf-ts-1',
            title: 'Structured Messages API requests',
            learnerLabel: 'Send system prompts, roles, and structured outputs reliably',
          },
          {
            taskStatementId: 'dvf-ts-2',
            title: 'Tool calling lifecycle',
            learnerLabel: 'Return tool results and handle stop_reason safely',
          },
        ],
      },
      examWords: [],
      guideDifferences: [],
      expectedSubtitle:
        'The official Claude Certified Developer – Foundations (CCDV-F v1.0) certification exam.',
      expectedWhatsInIt:
        "70 multiple-choice questions. Ten of them don't count, and nobody tells you which.",
      expectedAreasHeading: 'The seven areas and how much each counts',
      expectedAreasIntro:
        'The 70 questions are spread over these seven exam areas. This course includes 24 lessons, 14 topic tests, and 4 mock exams.',
      expectedSkillsHeading: 'All 2 exam skills',
      expectedFeeLine:
        'Claude Certified Developer – Foundations costs $125 USD before partner-tier discounts',
      expectedDeliverySubstring:
        'It has 70 questions, 60 of them scored, in 120 minutes (plan about 135 minutes total seat time).',
      expectedLanguageSentence: null,
      expectExclusionsAccordion: false,
      expectWordsAccordion: false,
      expectDifferencesAccordion: false,
      expectedScoringPhrase: 'flag weak exam skills for review.',
    },
    {
      label: 'Developer – Professional (8 areas, multi-response, $175, prerequisite, 3 verified languages, v2.1 guide diffs)',
      examInfo: {
        examCode: 'ccdv-p',
        fullName: 'Claude Certified Developer – Professional',
        shortName: 'Developer – Professional',
        referenceCode: 'CCDV-P',
        guideVersion: 'v2.1',
        prerequisiteShortName: 'Developer – Foundations',
        questionsPerMock: 70,
        scoredQuestionsPerMock: 60,
        unscoredQuestions: 10,
        scenariosEnabled: false,
        scenariosPerMock: null,
        totalScenarioArchetypes: null,
        allowsMultipleResponse: true,
        timeLimitMinutes: 120,
        feeUsd: 175,
        verifiedLanguages: ['English', 'Japanese', 'Spanish'],
        exclusions: [],
        defaultCounts: { lessons: 30, topicTests: 16, mockExams: 3 },
        usesExamObjectives: false,
      },
      domains: EIGHT_AREA_DOMAINS,
      domainObjectives: {
        'dvp-d6': [
          {
            taskStatementId: 'dvp-ts-6',
            title: 'Multi-region failover and caching',
            learnerLabel: 'Keep prompt cache hit rates high across regional failovers',
          },
        ],
      },
      examWords: [
        {
          wordId: 'w-pro-1',
          word: 'Cache breakpoint',
          plainSentence: 'Marks the prefix boundary that Anthropic caches between turns.',
          webDevComparison: null,
          lessonId: 'dvp-l-1',
          lessonTitle: 'Prompt caching in production',
          beatId: 'b1',
          stepNumber: 1,
          docUrl: 'https://docs.anthropic.com/en/docs/build-with-claude/prompt-caching',
          displayOrder: 1,
        },
      ],
      guideDifferences: [
        {
          diffId: 'diff-pro-1',
          domainId: 'dvp-d6',
          examObjective: 'dvp-ts-6',
          situation: 'Extended cache TTL defaults',
          examGuideSays: 'Guide v2.1 states 5-minute TTL only.',
          todaySays: 'Current API supports 5-minute and 1-hour TTL.',
          lessonId: 'dvp-l-1',
          lessonTitle: 'Prompt caching in production',
          beatId: 'b1',
          stepNumber: 1,
          docTitle: 'Prompt caching',
          docUrl: 'https://docs.anthropic.com/en/docs/build-with-claude/prompt-caching',
          docSlug: 'prompt-caching',
          checkedDate: '2026-05-01',
          displayOrder: 1,
        },
      ],
      expectedSubtitle:
        'The official Claude Certified Developer – Professional (CCDV-P v2.1) certification exam. Assumes Developer – Foundations. You can switch courses anytime in your account menu.',
      expectedWhatsInIt:
        "70 questions. Ten of them don't count, and nobody tells you which. Some have several right answers and say how many to pick.",
      expectedAreasHeading: 'The eight areas and how much each counts',
      expectedAreasIntro:
        'The 70 questions are spread over these eight exam areas. This course includes 30 lessons, 16 topic tests, and 3 mock exams.',
      expectedSkillsHeading: 'All 1 exam skills',
      expectedFeeLine:
        'Claude Certified Developer – Professional costs $175 USD before partner-tier discounts',
      expectedDeliverySubstring:
        'It has 70 questions, 60 of them scored, in 120 minutes (plan about 135 minutes total seat time).',
      expectedLanguageSentence: 'The exam is available in English, Japanese, and Spanish only.',
      expectExclusionsAccordion: false,
      expectWordsAccordion: true,
      expectDifferencesAccordion: true,
      expectedScoringPhrase: 'flag weak exam skills for review.',
    },
  ];

  it.each(OVERVIEW_CASES)('$label', (tc) => {
    const html = renderToStaticMarkup(
      React.createElement(CourseOverviewView, {
        isAuthenticated: true,
        learnerEmail: 'learner@example.com',
        examCode: tc.examInfo.examCode,
        showExamParam: true,
        openExams: TWO_OPEN_COURSES,
        domains: tc.domains,
        examInfo: tc.examInfo,
        domainObjectives: tc.domainObjectives,
        examWords: tc.examWords,
        guideDifferences: tc.guideDifferences,
      })
    );
    const text = stripHtml(html);

    expect(text).toContain(tc.expectedSubtitle);
    expect(text).toContain(tc.expectedWhatsInIt);
    expect(text).toContain('120 minutes');
    expect(text).toContain('720 out of 1000');
    expect(text).toContain('Who can take it?');
    expect(text).toContain(tc.expectedAreasHeading);
    expect(text).toContain(tc.expectedAreasIntro);
    expect(text).toContain(tc.expectedSkillsHeading);
    expect(text).toContain(tc.expectedFeeLine);
    expect(text).toContain(tc.expectedDeliverySubstring);
    expect(text).toContain(tc.expectedScoringPhrase);
    expect(text).not.toContain('Exam objectives 1.1');
    expect(text).not.toContain('vv');
    if (tc.domains.length >= 6) {
      expect(html).toContain('bg-role-human');
    }

    if (tc.expectedLanguageSentence) {
      expect(text).toContain(tc.expectedLanguageSentence);
      expect(text).not.toContain('The exam is available in The exam is available in');
    } else {
      expect(text).not.toContain('The exam is available in');
    }

    expect(html.includes('data-testid="overview-section-exclusions"')).toBe(
      tc.expectExclusionsAccordion
    );
    expect(html.includes('data-testid="overview-section-words"')).toBe(
      tc.expectWordsAccordion
    );
    expect(html.includes('data-testid="overview-section-differences"')).toBe(
      tc.expectDifferencesAccordion
    );

    // Medium-ink guide skill names + " — <plain line>" without numbers
    for (const objs of Object.values(tc.domainObjectives)) {
      for (const obj of objs) {
        expect(html).toContain(
          `<span class="font-medium text-ink">${obj.title}</span> — ${obj.learnerLabel}`
        );
        expect(text).not.toContain(`Exam objective ${obj.taskStatementId}`);
      }
    }

    if (tc.expectDifferencesAccordion) {
      expect(text).toContain(
        'We compared exam guide v2.1 with the official docs, last checked on May 1, 2026.'
      );
      expect(html).toContain('data-testid="guide-diff-domain-dvp-d6"');
      expect(text).toContain('06');
      expect(text).toContain('Pro Domain 6');
    }
  });

  it('supports 1-language and 2-language verified language phrasing on flat 70-question exams', () => {
    const baseInfo: CourseOverviewExamInfo = {
      examCode: 'ccar-p',
      fullName: 'Claude Certified Architect – Professional',
      shortName: 'Architect – Professional',
      referenceCode: 'CCAR-P',
      guideVersion: '1.0',
      prerequisiteShortName: 'Architect – Foundations',
      questionsPerMock: 70,
      scoredQuestionsPerMock: 60,
      unscoredQuestions: 10,
      scenariosEnabled: false,
      scenariosPerMock: null,
      totalScenarioArchetypes: null,
      allowsMultipleResponse: false,
      timeLimitMinutes: 120,
      feeUsd: 175,
      verifiedLanguages: ['English'],
      exclusions: [],
      defaultCounts: { lessons: 20, topicTests: 10, mockExams: 2 },
      usesExamObjectives: false,
    };

    const oneLangText = stripHtml(
      renderToStaticMarkup(
        React.createElement(CourseOverviewView, {
          isAuthenticated: false,
          domains: SEVEN_AREA_DOMAINS,
          examInfo: baseInfo,
        })
      )
    );
    expect(oneLangText).toContain('The exam is available in English only.');
    expect(oneLangText).not.toContain('The exam is available in The exam is available in');

    const twoLangText = stripHtml(
      renderToStaticMarkup(
        React.createElement(CourseOverviewView, {
          isAuthenticated: false,
          domains: SEVEN_AREA_DOMAINS,
          examInfo: { ...baseInfo, verifiedLanguages: ['English', 'Japanese'] },
        })
      )
    );
    expect(twoLangText).toContain('The exam is available in English and Japanese only.');
    expect(twoLangText).not.toContain('The exam is available in The exam is available in');
  });
});
