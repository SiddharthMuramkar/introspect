import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
  }),
  usePathname: () => '/mocks',
  useSearchParams: () => new URLSearchParams(),
}));

import { MockExamsIndexView } from '@/components/mocks/MockExamsIndexView';
import type { TopNavExamOption } from '@/components/chrome/TopNav';
import { getExamContract } from '@/lib/content/exam-contracts';
import type { MockExamIndexDTO } from '@/lib/mocks/types';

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

function makeDemoMockIndex(overrides: Partial<MockExamIndexDTO> = {}): MockExamIndexDTO {
  const demoContract = getExamContract('demo-f', '1.0');
  const domainPlainLines: Record<string, string> = {};
  const domainShortLabels: Record<string, string> = {};
  for (const d of demoContract.examDomains) {
    domainPlainLines[d.domainId] = d.plainLine;
    domainShortLabels[d.domainId] = d.shortLabel;
  }

  return {
    learnerId: 'learner-demo-1',
    contentReleaseId: 'rel-demo-f',
    activeAttempt: null,
    allDomainsMastered: false,
    examDisplay: {
      examCode: 'demo-f',
      shortName: demoContract.shortName,
      questionsPerMock: 70,
      unscoredQuestions: 10,
      timeLimitMinutes: 120,
      contractMockCount: 2,
      domainPlainLines,
      domainShortLabels,
    },
    mocks: [
      {
        formId: 'demof-mock-1',
        stableFormId: 'demof-mock-1',
        title: 'Mock exam 1',
        description: 'Flat mock 1',
        displayOrder: 1,
        timeLimitSeconds: 7200,
        timeLimitMinutes: 120,
        scenarioCount: 0,
        itemCount: 4, // Deliberately tiny fixture count — UI must read contract 70/120
        isPublished: true,
        isColdBaselineForm: false,
        href: '/mocks/demof-mock-1',
        unlocked: true,
        practiceCount: 0,
        latestPracticeAttempt: null,
        activeAttempt: null,
        firstAttempt: {
          attemptId: 'att-demo-1',
          overallCorrect: 6,
          overallTotal: 8,
          overallAccuracyPct: 75,
          autoSubmittedOnExpiry: false,
          recordedAt: '2026-06-15T12:00:00.000Z',
          resultsUrl: '/attempts/att-demo-1/results',
          domainBreakdown: demoContract.examDomains.map((d) => ({
            domainId: d.domainId,
            code: d.code,
            title: d.title,
            weightPercent: d.weightPercent,
            correct: 6,
            total: 8,
            accuracyPct: 75,
            belowThreshold: true,
          })),
        },
      },
    ],
    openReviewFlags: [
      {
        taskStatementId: 'demof-ts-6-1',
        taskStatementTitle: 'Bounded conversation compaction',
        learnerLabel: 'Trim long transcripts without dropping critical facts',
        topicId: 'demof-topic-alpha',
        topicTitle: 'Managing context windows',
        domainId: 'demof-d6',
        domainCode: 'D6',
        domainTitle: demoContract.examDomains[5].title,
        lastCorrect: 0,
        lastTotal: 2,
        lastAccuracyPct: 0,
        sourceAttemptId: 'att-demo-1',
        sourceStableFormId: 'demof-mock-1',
        raisedAt: '2026-06-15T12:00:00.000Z',
        topicHref: '/topics/demof-topic-alpha',
      },
    ],
    readinessGaps: [
      {
        kind: 'open_review_flag',
        id: 'flag:demof-ts-6-1',
        label: 'Bounded conversation compaction · Trim long transcripts without dropping critical facts',
        detail: '2 missed in Mock exam 1',
        href: '/topics/demof-topic-alpha',
        domainId: 'demof-d6',
        topicId: 'demof-topic-alpha',
        taskStatementId: 'demof-ts-6-1',
      },
    ],
    ...overrides,
  };
}

describe('#224 — MockExamsIndexView wording, contract counts, 0-mock CTA, plain area lines, and skill labels', () => {
  it('keeps Architect – Foundations intro verbatim at 1 open Course and adds "for Architect – Foundations" at 2+ open Courses', () => {
    const ccarMocks: MockExamIndexDTO['mocks'] = [1, 2, 3, 4].map((n) => ({
      formId: `mock-exam-${n}`,
      stableFormId: `mock-exam-${n}`,
      title: `Mock exam ${n}`,
      description: `Mock ${n}`,
      displayOrder: n,
      timeLimitSeconds: 7200,
      timeLimitMinutes: 120,
      scenarioCount: 4,
      itemCount: 4,
      isPublished: true,
      isColdBaselineForm: n === 1,
      href: `/mocks/mock-exam-${n}`,
      unlocked: true,
      practiceCount: 0,
      latestPracticeAttempt: null,
      activeAttempt: null,
      firstAttempt: null,
    }));
    const data: MockExamIndexDTO = {
      learnerId: 'learner-af-1',
      contentReleaseId: 'rel-af',
      activeAttempt: null,
      allDomainsMastered: false,
      examDisplay: {
        examCode: 'ccar-f',
        shortName: 'Architect – Foundations',
        questionsPerMock: 60,
        unscoredQuestions: 0,
        timeLimitMinutes: 120,
        contractMockCount: 4,
        domainPlainLines: {
          d1: 'How agents work, alone and in teams',
          d2: 'Giving Claude tools it can use without mistakes',
          d3: 'Setting up Claude Code for a real project',
          d4: 'Asking clearly and getting answers you can use',
          d5: 'Keeping long tasks on track',
        },
        domainShortLabels: {
          d1: 'Agents',
          d2: 'Tools & MCP',
          d3: 'Claude Code',
          d4: 'Prompts',
          d5: 'Context',
        },
      },
      mocks: ccarMocks,
      openReviewFlags: [
        {
          taskStatementId: '1.1',
          taskStatementTitle: 'Design and implement agentic loops',
          learnerLabel: null,
          topicId: 'topic-1-1',
          topicTitle: 'How agents loop',
          domainId: 'd1',
          domainCode: 'D1',
          domainTitle: 'Agentic Architecture & Orchestration',
          lastCorrect: 0,
          lastTotal: 1,
          lastAccuracyPct: 0,
          sourceAttemptId: 'att-af-1',
          sourceStableFormId: 'mock-exam-1',
          raisedAt: '2026-06-15T12:00:00.000Z',
          topicHref: '/topics/topic-1-1',
        },
      ],
      readinessGaps: [],
    };

    const oneCourseText = stripHtml(
      renderToStaticMarkup(
        React.createElement(MockExamsIndexView, {
          data,
          learnerEmail: 'learner@example.com',
          examCode: 'ccar-f',
          showExamParam: false,
          openExams: ONE_OPEN_COURSE,
        })
      )
    );
    expect(oneCourseText).toContain(
      'Four full-length practice exams. Each is 60 questions in 120 minutes, without the Tutor.'
    );
    expect(oneCourseText).not.toContain('for Architect – Foundations');
    expect(oneCourseText).not.toContain("ten of the 70 don't count");
    expect(oneCourseText).toContain(
      'Exam objective 1.1: Design and implement agentic loops'
    );

    const twoCourseText = stripHtml(
      renderToStaticMarkup(
        React.createElement(MockExamsIndexView, {
          data,
          learnerEmail: 'learner@example.com',
          examCode: 'ccar-f',
          showExamParam: true,
          openExams: TWO_OPEN_COURSES,
        })
      )
    );
    expect(twoCourseText).toContain(
      'Four full-length practice exams for Architect – Foundations. Each is 60 questions in 120 minutes, without the Tutor.'
    );
  });

  it('uses singular "One ... It is", contract 70/120 (never itemCount), 10-unscored note, 8-area plain lines, and non-AF "What to review" skill formatting', () => {
    const data = makeDemoMockIndex();
    const html = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, {
        data,
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
        showExamParam: true,
        openExams: TWO_OPEN_COURSES,
      })
    );
    const text = stripHtml(html);

    expect(text).toContain(
      "One full-length practice exam for Demo – Foundations. It is 70 questions in 120 minutes, without the Tutor. In the real exam ten of the 70 don't count. Here all of them do."
    );
    expect(text).not.toContain('4 questions');

    // "Scores by exam area" uses server plain lines across all 8 areas
    const demoContract = getExamContract('demo-f', '1.0');
    for (const d of demoContract.examDomains) {
      expect(text).toContain(d.plainLine);
    }

    // "What to review" formats non-AF as "<Guide skill name>: <plain line>" (no "Exam objective")
    expect(text).toContain(
      'Bounded conversation compaction: Trim long transcripts without dropping critical facts'
    );
    expect(text).not.toContain('Exam objective');
  });

  it('renders plural unpadded count for 2 mocks and renders "Back to course" without mocks-index-nothing-starts-note at 0 published mocks', () => {
    const base = makeDemoMockIndex();
    const twoMocksHtml = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, {
        data: {
          ...base,
          mocks: [
            base.mocks[0],
            {
              ...base.mocks[0],
              formId: 'demof-mock-2',
              stableFormId: 'demof-mock-2',
              title: 'Mock exam 2',
              displayOrder: 2,
              href: '/mocks/demof-mock-2',
              firstAttempt: null,
            },
          ],
        },
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
        showExamParam: true,
        openExams: TWO_OPEN_COURSES,
      })
    );
    expect(stripHtml(twoMocksHtml)).toContain(
      "Two full-length practice exams for Demo – Foundations. Each is 70 questions in 120 minutes, without the Tutor. In the real exam ten of the 70 don't count. Here all of them do."
    );

    const zeroMocksHtml = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, {
        data: {
          ...base,
          mocks: [],
        },
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
        showExamParam: true,
        openExams: TWO_OPEN_COURSES,
      })
    );
    const zeroMocksText = stripHtml(zeroMocksHtml);
    expect(zeroMocksText).toContain('Back to course');
    expect(zeroMocksHtml).toContain('href="/course?exam=demo-f"');
    expect(zeroMocksHtml).not.toContain('data-testid="mocks-index-nothing-starts-note"');
    expect(zeroMocksText).not.toContain('Nothing starts until you press Start.');
    // Intro falls back to contractMockCount (2) when 0 published
    expect(zeroMocksText).toContain(
      "Two full-length practice exams for Demo – Foundations. Each is 70 questions in 120 minutes, without the Tutor. In the real exam ten of the 70 don't count. Here all of them do."
    );
  });

  it('keeps active-attempt resume CTA when 0 mocks are published on the open exam while another exam has an active attempt', () => {
    const base = makeDemoMockIndex({
      mocks: [],
      activeAttempt: {
        attemptId: 'att-af-active',
        formId: 'mock-exam-1',
        formKind: 'mock_exam',
        topicId: null,
        examId: 'ccar-f',
        examShortName: 'Architect – Foundations',
        title: 'Mock exam 1',
        resumeUrl: '/attempts/att-af-active',
        startedAt: '2026-06-15T14:00:00.000Z',
        expiresAt: '2026-06-15T16:00:00.000Z',
        remainingSeconds: 7200,
      },
    });
    const html = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, {
        data: base,
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
        showExamParam: true,
        openExams: TWO_OPEN_COURSES,
      })
    );
    const text = stripHtml(html);
    expect(text).toContain('Resume mock exam 1 (Architect – Foundations)');
    expect(html).toContain('href="/attempts/att-af-active"');
    expect(text).not.toContain('Back to course');
  });
});
