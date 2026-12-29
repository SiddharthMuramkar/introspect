import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/mocks',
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

import { MockExamBriefingView } from '@/components/mocks/MockExamBriefingView';
import { MockExamsIndexView } from '@/components/mocks/MockExamsIndexView';
import type { CourseOutlineDTO } from '@/lib/content/projections';
import { formatActiveAttemptForMocks } from '@/lib/mocks/service';
import type {
  MockDomainBreakdownRowDTO,
  MockExamBriefingDTO,
  MockExamIndexDTO,
  MockExamSummaryDTO,
  OpenReviewFlagDTO,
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

function extractMainHtml(html: string): string {
  const match = html.match(/<main\b[\s\S]*?<\/main>/i);
  expect(match, 'Expected <main> landmark in rendered markup').not.toBeNull();
  return match![0];
}

function countPrimaryButtons(html: string): number {
  return (html.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? []).length;
}

function countH1s(html: string): number {
  return (html.match(/<h1\b/gi) ?? []).length;
}

function extractMockCard(
  mainHtml: string,
  formId: string
): { openTag: string; innerHtml: string } {
  const startMatch = new RegExp(
    `<li[^>]*data-testid="mock-index-card-${formId}"[^>]*>`
  ).exec(mainHtml);
  expect(startMatch, `Missing row for ${formId}`).not.toBeNull();
  const openTag = startMatch![0];
  const contentStart = startMatch!.index + openTag.length;
  const tagRe = /<li\b|<\/li>/gi;
  tagRe.lastIndex = contentStart;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(mainHtml)) !== null) {
    if (match[0].toLowerCase() === '</li>') {
      depth -= 1;
      if (depth === 0) {
        return { openTag, innerHtml: mainHtml.slice(contentStart, match.index) };
      }
    } else {
      depth += 1;
    }
  }
  throw new Error(`Unclosed <li> for ${formId}`);
}

function extractAnchors(
  html: string
): Array<{ openTag: string; innerHtml: string; text: string }> {
  const anchors: Array<{ openTag: string; innerHtml: string; text: string }> = [];
  const re = /(<a\b[^>]*>)([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    anchors.push({
      openTag: match[1],
      innerHtml: match[2],
      text: stripHtml(match[2]),
    });
  }
  return anchors;
}

const RAW_DESCRIPTIONS: Record<number, string> = {
  1: 'Full-length timed CCAR-F v1.2 baseline simulation across 4 enterprise Scenarios (Customer Support Automation, Codebase Audit, CI Gatekeeper & Research Pipeline) — unassisted.',
  2: 'Original 60-question, 120-minute unassisted CCAR-F v1.2 simulation across Financial Disputes, Payments Refactor, Legacy Supply Chain & Contract Extraction.',
  3: 'Original 60-question, 120-minute unassisted CCAR-F v1.2 simulation across IT Incident Triage, Security Audit, Monorepo Release & Regulatory Compliance.',
  4: 'Original 60-question, 120-minute unassisted CCAR-F v1.2 simulation across Healthcare Claims, Infrastructure Migration, Partner API Integration & Executive Synthesis.',
};

const RAW_TITLES: Record<number, string> = {
  1: 'Mock Exam 1: Customer Support Automation, Codebase Audit, CI Gatekeeper & Research Pipeline',
  2: 'Mock Exam 2: Financial Disputes, Payments Refactor, Legacy Supply Chain & Contract Extraction',
  3: 'Mock Exam 3: IT Incident Triage, Security Audit, Monorepo Release & Regulatory Compliance',
  4: 'Mock Exam 4: Healthcare Claims, Infrastructure Migration, Partner API Integration & Executive Synthesis',
};

const SAMPLE_DOMAIN_BREAKDOWN: MockDomainBreakdownRowDTO[] = [
  {
    domainId: 'd1',
    code: 'D1',
    title: 'Agentic Architecture & Orchestration',
    weightPercent: 27,
    correct: 12,
    total: 16,
    accuracyPct: 75,
    belowThreshold: true,
  },
  {
    domainId: 'd2',
    code: 'D2',
    title: 'Tool Design & MCP Integration',
    weightPercent: 18,
    correct: 9,
    total: 11,
    accuracyPct: 81.8,
    belowThreshold: false,
  },
  {
    domainId: 'd3',
    code: 'D3',
    title: 'Claude Code Configuration & Workflows',
    weightPercent: 20,
    correct: 8,
    total: 12,
    accuracyPct: 66.7,
    belowThreshold: true,
  },
  {
    domainId: 'd4',
    code: 'D4',
    title: 'Prompt Engineering & Structured Output',
    weightPercent: 20,
    correct: 9,
    total: 12,
    accuracyPct: 75,
    belowThreshold: true,
  },
  {
    domainId: 'd5',
    code: 'D5',
    title: 'Context Management & Reliability',
    weightPercent: 15,
    correct: 5,
    total: 9,
    accuracyPct: 55.6,
    belowThreshold: true,
  },
];

const SAMPLE_REVIEW_FLAGS: OpenReviewFlagDTO[] = [
  {
    taskStatementId: '1.1',
    taskStatementTitle: 'Design and implement agentic loops',
    topicId: 'topic-1-1',
    topicTitle: 'Topic 1.1: How agent loops work',
    domainId: 'd1',
    domainCode: 'D1',
    domainTitle: 'Agentic Architecture & Orchestration',
    lastCorrect: 2,
    lastTotal: 6,
    lastAccuracyPct: 33.3,
    sourceAttemptId: 'att_mock_1_first',
    sourceStableFormId: 'mock-exam-1',
    raisedAt: '2026-12-25T10:00:00.000Z',
    topicHref: '/topics/topic-1-1',
  },
];

function makeMockSummary(
  num: 1 | 2 | 3 | 4,
  overrides: Partial<MockExamSummaryDTO> = {}
): MockExamSummaryDTO {
  const formId = `mock-exam-${num}`;
  return {
    formId,
    stableFormId: formId,
    title: `Mock exam ${num}`,
    description: RAW_DESCRIPTIONS[num],
    displayOrder: num,
    timeLimitSeconds: 7200,
    timeLimitMinutes: 120,
    scenarioCount: 4,
    itemCount: 60,
    isPublished: true,
    isColdBaselineForm: num === 1,
    href: `/mocks/${formId}`,
    unlocked: true,
    firstAttempt: null,
    practiceCount: 0,
    latestPracticeAttempt: null,
    activeAttempt: null,
    ...overrides,
  };
}

function makeMockIndex(overrides: Partial<MockExamIndexDTO> = {}): MockExamIndexDTO {
  return {
    learnerId: 'lrn_84',
    contentReleaseId: 'rel_84',
    activeAttempt: null,
    allDomainsMastered: false,
    readinessGaps: [],
    openReviewFlags: [],
    mocks: [
      makeMockSummary(1),
      makeMockSummary(2),
      makeMockSummary(3),
      makeMockSummary(4),
    ],
    ...overrides,
  };
}

function makeMockBriefing(
  num: 1 | 2 | 3 | 4,
  overrides: Partial<MockExamBriefingDTO> = {}
): MockExamBriefingDTO {
  const formId = `mock-exam-${num}`;
  return {
    formId,
    stableFormId: formId,
    title: `Mock exam ${num}`,
    description: RAW_DESCRIPTIONS[num],
    displayOrder: num,
    questionCount: 60,
    scenarioCount: 4,
    timeLimitMinutes: 120,
    timeLimitSeconds: 7200,
    timingPolicy: 'timed',
    unassistedPolicySummary:
      'This mock exam has 60 questions and a strict 120-minute timer with no pause. The Tutor is off until you finish, and answers stay hidden until you submit.',
    isPublished: true,
    isColdBaselineForm: num === 1,
    nextAttemptKind: 'first_attempt',
    firstAttemptScore: null,
    practiceCount: 0,
    showReadinessWarning: num > 1,
    readinessGaps:
      num > 1
        ? [
            {
              kind: 'domain_below_mastered',
              id: 'd1',
              label: 'Agentic Architecture & Orchestration',
              detail: 'Not started · below 80% target',
              href: '/topics/topic-1-1',
              domainId: 'd1',
              topicId: 'topic-1-1',
              taskStatementId: null,
            },
          ]
        : [],
    pastAttempts: [],
    activeAttempt: null,
    activeTutorTurn: null,
    ...overrides,
  };
}

describe('Issue #84 — Mock exams index page (MockExamsIndexView)', () => {
  it('renders a compact new-learner view with exact intro, single primary button, four plain rows, and zero descriptions or banned clutter', () => {
    const data = makeMockIndex({
      mocks: [
        makeMockSummary(1, { title: RAW_TITLES[1], description: RAW_DESCRIPTIONS[1] }),
        makeMockSummary(2, { title: RAW_TITLES[2], description: RAW_DESCRIPTIONS[2] }),
        makeMockSummary(3, { title: RAW_TITLES[3], description: RAW_DESCRIPTIONS[3] }),
        makeMockSummary(4, { title: RAW_TITLES[4], description: RAW_DESCRIPTIONS[4] }),
      ],
    });

    const fullHtml = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, { data, learnerEmail: 'learner@example.com' })
    );
    const mainHtml = extractMainHtml(fullHtml);
    const mainText = stripHtml(mainHtml);

    expect(countH1s(fullHtml)).toBe(1);
    expect(countPrimaryButtons(fullHtml)).toBe(1);
    expect(mainHtml).toMatch(/<main[^>]*id="main-content"[^>]*tabindex="-1"/i);

    // Heading, exact intro, main CTA, and reassurance note
    expect(mainText).toContain('Mock exams');
    expect(mainText).toContain(
      'Four full-length practice exams. Each is 60 questions in 120 minutes, without the Tutor.'
    );
    expect(mainHtml).toMatch(
      /href="\/mocks\/mock-exam-1"[^>]*data-testid="mocks-index-primary-cta"[^>]*class="[^"]*\bbtn-primary\b[^"]*"[^>]*>Open mock exam 1<\/a>/
    );
    expect(mainText).toContain('Nothing starts until you press Start.');

    // Four plain rows: ONLY plain name + quiet Open link
    for (const num of [1, 2, 3, 4] as const) {
      const formId = `mock-exam-${num}`;
      const rowMatch = mainHtml.match(
        new RegExp(`<li[^>]*data-testid="mock-index-card-${formId}"[^>]*>([\\s\\S]*?)<\\/li>`)
      );
      expect(rowMatch, `Missing row for ${formId}`).not.toBeNull();
      expect(stripHtml(rowMatch![1])).toBe(`Mock exam ${num} Open`);
      expect(rowMatch![1]).toContain(`href="/mocks/${formId}"`);
      expect(rowMatch![1]).toContain(`data-testid="mock-index-open-${formId}"`);
      expect(rowMatch![1]).toContain('btn-quiet');
    }

    // Zero raw descriptions or raw titles leaked
    for (const num of [1, 2, 3, 4] as const) {
      expect(mainText).not.toContain(RAW_DESCRIPTIONS[num]);
    }
    expect(mainText).not.toContain('Customer Support Automation');
    expect(mainText).not.toContain('Financial Disputes');
    expect(mainText).not.toContain('IT Incident Triage');
    expect(mainText).not.toContain('Healthcare Claims');

    // Zero banned noise or redundant links inside <main>
    const bannedStrings = [
      'Optional cold baseline',
      'Retakes labeled Practice',
      'Open briefing',
      'Practice',
      '0 / 4',
      'first attempts completed',
      'Not yet attempted',
      'Course Home',
      'What to review',
      'currently in progress',
    ];
    for (const banned of bannedStrings) {
      expect(mainText, `Leaked banned string "${banned}"`).not.toContain(banned);
    }

    // No extra Course / About the exam links inside <main> (they belong in TopNav)
    expect(mainHtml).not.toContain('href="/course"');
    expect(mainHtml).not.toContain('href="/course/overview"');
    expect(mainHtml).not.toContain('mocks-index-active-banner');
    expect(mainHtml).not.toContain('mocks-index-open-flags');
    expect(mainHtml).not.toContain('<details');
  });

  it('turns the main button into "Resume mock exam" when a mock exam is running, with NO separate active banner', () => {
    const data = makeMockIndex({
      activeAttempt: {
        attemptId: 'att_mock_running',
        formId: 'mock-exam-1',
        formKind: 'mock_exam',
        topicId: null,
        title: 'Mock exam 1',
        resumeUrl: '/attempts/att_mock_running',
        startedAt: '2026-12-25T10:00:00.000Z',
        expiresAt: '2026-12-25T12:00:00.000Z',
        remainingSeconds: 5400,
      },
    });

    const fullHtml = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, { data, learnerEmail: 'learner@example.com' })
    );
    const mainHtml = extractMainHtml(fullHtml);
    const mainText = stripHtml(mainHtml);

    expect(countPrimaryButtons(fullHtml)).toBe(1);
    expect(mainHtml).toMatch(
      /href="\/attempts\/att_mock_running"[^>]*data-testid="mocks-index-primary-cta"[^>]*class="[^"]*\bbtn-primary\b[^"]*"[^>]*>Resume mock exam<\/a>/
    );
    expect(mainHtml).not.toContain('mocks-index-active-banner');
    expect(mainText).not.toContain('currently in progress');
    expect(mainText).not.toContain('Nothing starts until you press Start.');
  });

  it('turns the main button into "Resume topic test" when a topic test is running, with NO separate active banner', () => {
    const data = makeMockIndex({
      activeAttempt: {
        attemptId: 'att_tt_running',
        formId: 'tt-1-1-end',
        formKind: 'topic_test',
        topicId: 'topic-1-1',
        title: 'Topic test: How agent loops work',
        resumeUrl: '/attempts/att_tt_running',
        startedAt: '2026-12-25T10:00:00.000Z',
        expiresAt: null,
        remainingSeconds: null,
      },
    });

    const fullHtml = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, { data, learnerEmail: 'learner@example.com' })
    );
    const mainHtml = extractMainHtml(fullHtml);
    const mainText = stripHtml(mainHtml);

    expect(countPrimaryButtons(fullHtml)).toBe(1);
    expect(mainHtml).toMatch(
      /href="\/attempts\/att_tt_running"[^>]*data-testid="mocks-index-primary-cta"[^>]*class="[^"]*\bbtn-primary\b[^"]*"[^>]*>Resume topic test<\/a>/
    );
    expect(mainHtml).not.toContain('mocks-index-active-banner');
    expect(mainText).not.toContain('currently in progress');
  });

  it('advances main button to next untaken mock, reveals taken scores/results/retakes/per-area scores, and renders closed "What to review" details only when flags exist', () => {
    const data = makeMockIndex({
      openReviewFlags: SAMPLE_REVIEW_FLAGS,
      mocks: [
        makeMockSummary(1, {
          firstAttempt: {
            attemptId: 'att_mock_1_first',
            overallCorrect: 43,
            overallTotal: 60,
            overallAccuracyPct: 72,
            autoSubmittedOnExpiry: false,
            domainBreakdown: SAMPLE_DOMAIN_BREAKDOWN,
            recordedAt: '2026-12-25T10:00:00.000Z',
            resultsUrl: '/attempts/att_mock_1_first/results',
          },
          practiceCount: 1,
        }),
        makeMockSummary(2),
        makeMockSummary(3),
        makeMockSummary(4),
      ],
    });

    const fullHtml = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, { data, learnerEmail: 'learner@example.com' })
    );
    const mainHtml = extractMainHtml(fullHtml);
    const mainText = stripHtml(mainHtml);

    // Main CTA advances to Mock exam 2
    expect(countPrimaryButtons(fullHtml)).toBe(1);
    expect(mainHtml).toMatch(
      /href="\/mocks\/mock-exam-2"[^>]*data-testid="mocks-index-primary-cta"[^>]*class="[^"]*\bbtn-primary\b[^"]*"[^>]*>Open mock exam 2<\/a>/
    );

    // Taken row (Mock exam 1): score, results link, 1 retake, Open link, closed per-area breakdown
    expect(mainHtml).toContain('data-testid="mock-index-first-score-mock-exam-1"');
    expect(mainText).toContain('72%');
    expect(mainHtml).toContain('href="/attempts/att_mock_1_first/results"');
    expect(mainHtml).toContain('data-testid="mock-index-first-results-mock-exam-1"');
    expect(mainText).toContain('1 retake');
    expect(mainHtml).toContain('data-testid="mock-index-area-scores-mock-exam-1"');
    expect(mainHtml).toMatch(/<details[^>]*data-testid="mock-index-area-scores-mock-exam-1"[^>]*>/);
    const areaDetailsOpenTag = mainHtml.match(
      /<details[^>]*data-testid="mock-index-area-scores-mock-exam-1"[^>]*>/
    )![0];
    expect(areaDetailsOpenTag).not.toMatch(/\sopen(?:=|\s|>)/i);
    expect(mainText).toContain('Agentic Architecture & Orchestration');
    expect(mainText).toContain('75%');
    expect(mainText).toContain('Context Management & Reliability');
    expect(mainText).toContain('55.6%');

    // Untaken rows (Mock exam 2..4) stay completely clean
    for (const num of [2, 3, 4] as const) {
      const formId = `mock-exam-${num}`;
      const rowMatch = mainHtml.match(
        new RegExp(`<li[^>]*data-testid="mock-index-card-${formId}"[^>]*>([\\s\\S]*?)<\\/li>`)
      );
      expect(stripHtml(rowMatch![1])).toBe(`Mock exam ${num} Open`);
    }

    // Closed "What to review" <details> section with topic + results continuity
    const reviewSectionMatch = mainHtml.match(
      /(<details[^>]*data-testid="mocks-index-open-flags"[^>]*>)([\s\S]*?)<\/details>/
    );
    expect(reviewSectionMatch).not.toBeNull();
    expect(reviewSectionMatch![1]).not.toMatch(/\sopen(?:=|\s|>)/i);
    const reviewBodyHtml = reviewSectionMatch![2];
    const reviewBodyText = stripHtml(reviewBodyHtml);
    expect(reviewBodyText).toContain('What to review');
    expect(reviewBodyHtml).toContain('href="/topics/topic-1-1"');
    expect(reviewBodyHtml).toContain('href="/attempts/att_mock_1_first/results"');
    expect(reviewBodyText).toContain('How agent loops work');
    expect(reviewBodyText).toContain('2 of 6 right (33.3%)');
    expect(reviewBodyText).toContain('Exam objective 1.1: Design and implement agentic loops');
  });

  it('omits retake count when practiceCount is 0, pluralizes retakes when > 1, and handles all 4 mocks taken cleanly', () => {
    const makeTaken = (num: 1 | 2 | 3 | 4, practiceCount: number) =>
      makeMockSummary(num, {
        firstAttempt: {
          attemptId: `att_m${num}`,
          overallCorrect: 48,
          overallTotal: 60,
          overallAccuracyPct: 80,
          autoSubmittedOnExpiry: false,
          domainBreakdown: [],
          recordedAt: '2026-12-25T10:00:00.000Z',
          resultsUrl: `/attempts/att_m${num}/results`,
        },
        practiceCount,
      });

    const data = makeMockIndex({
      mocks: [
        makeTaken(1, 0),
        makeTaken(2, 2),
        makeTaken(3, 0),
        makeTaken(4, 0),
      ],
    });

    const fullHtml = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, { data, learnerEmail: 'learner@example.com' })
    );
    const mainHtml = extractMainHtml(fullHtml);
    const mainText = stripHtml(mainHtml);

    expect(countPrimaryButtons(fullHtml)).toBe(1);
    expect(mainHtml).toMatch(
      /href="\/mocks\/mock-exam-1"[^>]*data-testid="mocks-index-primary-cta"[^>]*>Open mock exam 1<\/a>/
    );
    expect(mainHtml).not.toContain('mock-index-practice-count-mock-exam-1');
    expect(mainText).not.toContain('0 retake');
    expect(mainHtml).toContain('data-testid="mock-index-practice-count-mock-exam-2"');
    expect(mainText).toContain('2 retakes');
  });
});

describe('Issue #95 — Untaken Mock Exam rows as a single accessible link', () => {
  it('renders each untaken, non-running row as exactly one <a> link wrapping both title and Open with full-row padding and focus ring', () => {
    const data = makeMockIndex();
    const fullHtml = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, { data, learnerEmail: 'learner@example.com' })
    );
    const mainHtml = extractMainHtml(fullHtml);

    for (const num of [1, 2, 3, 4] as const) {
      const formId = `mock-exam-${num}`;
      const card = extractMockCard(mainHtml, formId);

      // Flat Editorial Obsidian card surface on <li>, data-suggested="true" on suggested row, padding on the single <Link>
      expect(card.openTag).toContain('border-line bg-surface');
      if (num === 1) {
        expect(card.openTag).toContain('data-suggested="true"');
      } else {
        expect(card.openTag).not.toContain('data-suggested="true"');
      }
      expect(card.openTag).not.toMatch(/\bpx-4\b/);
      expect(card.openTag).not.toMatch(/\bpy-3\.5\b/);

      // Exactly one real <a> link per untaken row (single tab stop)
      const anchors = extractAnchors(card.innerHtml);
      expect(anchors, `Expected 1 link in untaken row ${formId}`).toHaveLength(1);

      const [link] = anchors;
      expect(link.openTag).toContain(`href="/mocks/${formId}"`);
      expect(link.openTag).toContain(`aria-label="Open mock exam ${num}"`);
      expect(link.openTag).toContain('px-4');
      expect(link.openTag).toContain('py-3.5');
      expect(link.openTag).toContain('hover:bg-raised');
      expect(link.openTag).toContain('focus-visible:outline-2');
      expect(link.openTag).toContain('focus-visible:outline-offset-2');
      expect(link.openTag).toContain('focus-visible:outline-accent');
      expect(link.openTag).toContain('rounded-xl');

      // Single link wraps both plain title and quiet Open indicator
      expect(link.text).toBe(`Mock exam ${num} Open`);
      expect(link.innerHtml).toContain(`data-testid="mock-index-open-${formId}"`);
      expect(link.innerHtml).toContain('btn-quiet');
      expect(link.innerHtml).toContain('group-hover:text-accent');
    }
  });

  it('keeps separate links and per-area <details> on taken rows while sibling untaken rows use a single link', () => {
    const data = makeMockIndex({
      mocks: [
        makeMockSummary(1, {
          firstAttempt: {
            attemptId: 'att_mock_1_first',
            overallCorrect: 43,
            overallTotal: 60,
            overallAccuracyPct: 72,
            autoSubmittedOnExpiry: false,
            domainBreakdown: SAMPLE_DOMAIN_BREAKDOWN,
            recordedAt: '2026-12-25T10:00:00.000Z',
            resultsUrl: '/attempts/att_mock_1_first/results',
          },
          practiceCount: 1,
        }),
        makeMockSummary(2),
        makeMockSummary(3),
        makeMockSummary(4),
      ],
    });

    const fullHtml = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, { data, learnerEmail: 'learner@example.com' })
    );
    const mainHtml = extractMainHtml(fullHtml);

    // Taken row (Mock exam 1): separate title, Results, and Open links + closed <details>
    const takenCard = extractMockCard(mainHtml, 'mock-exam-1');
    expect(takenCard.openTag).toContain('px-4 py-3.5');
    const takenAnchors = extractAnchors(takenCard.innerHtml);
    expect(takenAnchors).toHaveLength(3);
    expect(takenAnchors[0].openTag).toContain('href="/mocks/mock-exam-1"');
    expect(takenAnchors[0].text).toBe('Mock exam 1');
    expect(takenAnchors[1].openTag).toContain('href="/attempts/att_mock_1_first/results"');
    expect(takenAnchors[1].openTag).toContain('data-testid="mock-index-first-results-mock-exam-1"');
    expect(takenAnchors[1].openTag).toContain('aria-label="Results for mock exam 1"');
    expect(takenAnchors[1].text).toBe('Results');
    expect(takenAnchors[2].openTag).toContain('href="/mocks/mock-exam-1"');
    expect(takenAnchors[2].openTag).toContain('data-testid="mock-index-open-mock-exam-1"');
    expect(takenAnchors[2].openTag).toContain('aria-label="Open mock exam 1"');
    expect(takenAnchors[2].text).toBe('Open');
    expect(takenCard.innerHtml).toMatch(
      /<details[^>]*data-testid="mock-index-area-scores-mock-exam-1"[^>]*>/
    );

    // Next untaken row (Mock exam 2) marks data-suggested="true" on flat <li> and uses a single full-row link
    const nextCard = extractMockCard(mainHtml, 'mock-exam-2');
    expect(nextCard.openTag).toContain('data-suggested="true"');
    expect(nextCard.openTag).toContain('border-line bg-surface');
    expect(nextCard.openTag).not.toMatch(/\bpx-4\b/);
    const nextAnchors = extractAnchors(nextCard.innerHtml);
    expect(nextAnchors).toHaveLength(1);
    expect(nextAnchors[0].openTag).toContain('href="/mocks/mock-exam-2"');
    expect(nextAnchors[0].openTag).toContain('aria-label="Open mock exam 2"');
    expect(nextAnchors[0].text).toBe('Mock exam 2 Open');

    // Remaining untaken rows (Mock exam 3 & 4) also use a single full-row link
    for (const num of [3, 4] as const) {
      const formId = `mock-exam-${num}`;
      const card = extractMockCard(mainHtml, formId);
      const anchors = extractAnchors(card.innerHtml);
      expect(anchors).toHaveLength(1);
      expect(anchors[0].openTag).toContain(`href="/mocks/${formId}"`);
      expect(anchors[0].openTag).toContain(`aria-label="Open mock exam ${num}"`);
      expect(anchors[0].text).toBe(`Mock exam ${num} Open`);
    }
  });

  it('keeps separate title and Resume links (plus Results & <details> when taken) on running mock rows', () => {
    // Untaken mock currently running
    const runningUntakenData = makeMockIndex({
      activeAttempt: {
        attemptId: 'att_mock_1_running',
        formId: 'mock-exam-1',
        formKind: 'mock_exam',
        topicId: null,
        title: 'Mock exam 1',
        resumeUrl: '/attempts/att_mock_1_running',
        startedAt: '2026-12-25T10:00:00.000Z',
        expiresAt: '2026-12-25T12:00:00.000Z',
        remainingSeconds: 5400,
      },
    });
    const runningUntakenMain = extractMainHtml(
      renderToStaticMarkup(
        React.createElement(MockExamsIndexView, {
          data: runningUntakenData,
          learnerEmail: 'learner@example.com',
        })
      )
    );

    const runningCard = extractMockCard(runningUntakenMain, 'mock-exam-1');
    expect(runningCard.openTag).toContain('border-line bg-surface');
    expect(runningCard.openTag).toContain('px-4 py-3.5');
    expect(runningCard.innerHtml).toContain('tag text-warn');
    const runningAnchors = extractAnchors(runningCard.innerHtml);
    expect(runningAnchors).toHaveLength(2);
    expect(runningAnchors[0].openTag).toContain('href="/mocks/mock-exam-1"');
    expect(runningAnchors[0].text).toBe('Mock exam 1');
    expect(runningAnchors[1].openTag).toContain('href="/attempts/att_mock_1_running"');
    expect(runningAnchors[1].openTag).toContain('data-testid="mock-index-open-mock-exam-1"');
    expect(runningAnchors[1].openTag).toContain('aria-label="Resume mock exam 1"');
    expect(runningAnchors[1].text).toBe('Resume');
    expect(runningCard.innerHtml).toContain('data-testid="mock-index-in-progress-mock-exam-1"');
    expect(runningCard.innerHtml).toContain('data-testid="mock-index-remaining-mock-exam-1"');

    // Sibling untaken non-running rows stay single full-row links
    for (const num of [2, 3, 4] as const) {
      const formId = `mock-exam-${num}`;
      const card = extractMockCard(runningUntakenMain, formId);
      const anchors = extractAnchors(card.innerHtml);
      expect(anchors).toHaveLength(1);
      expect(anchors[0].openTag).toContain(`href="/mocks/${formId}"`);
      expect(anchors[0].openTag).toContain(`aria-label="Open mock exam ${num}"`);
      expect(anchors[0].text).toBe(`Mock exam ${num} Open`);
    }

    // Taken mock currently running a retake keeps title, Results, Resume, and <details>
    const runningRetakeData = makeMockIndex({
      activeAttempt: {
        attemptId: 'att_mock_1_retake',
        formId: 'mock-exam-1',
        formKind: 'mock_exam',
        topicId: null,
        title: 'Mock exam 1',
        resumeUrl: '/attempts/att_mock_1_retake',
        startedAt: '2026-12-25T11:00:00.000Z',
        expiresAt: '2026-12-25T13:00:00.000Z',
        remainingSeconds: 6000,
      },
      mocks: [
        makeMockSummary(1, {
          firstAttempt: {
            attemptId: 'att_mock_1_first',
            overallCorrect: 43,
            overallTotal: 60,
            overallAccuracyPct: 72,
            autoSubmittedOnExpiry: false,
            domainBreakdown: SAMPLE_DOMAIN_BREAKDOWN,
            recordedAt: '2026-12-25T10:00:00.000Z',
            resultsUrl: '/attempts/att_mock_1_first/results',
          },
          practiceCount: 1,
        }),
        makeMockSummary(2),
        makeMockSummary(3),
        makeMockSummary(4),
      ],
    });
    const runningRetakeMain = extractMainHtml(
      renderToStaticMarkup(
        React.createElement(MockExamsIndexView, {
          data: runningRetakeData,
          learnerEmail: 'learner@example.com',
        })
      )
    );
    const retakeCard = extractMockCard(runningRetakeMain, 'mock-exam-1');
    const retakeAnchors = extractAnchors(retakeCard.innerHtml);
    expect(retakeAnchors).toHaveLength(3);
    expect(retakeAnchors[0].openTag).toContain('href="/mocks/mock-exam-1"');
    expect(retakeAnchors[0].text).toBe('Mock exam 1');
    expect(retakeAnchors[1].openTag).toContain('href="/attempts/att_mock_1_first/results"');
    expect(retakeAnchors[1].text).toBe('Results');
    expect(retakeAnchors[2].openTag).toContain('href="/attempts/att_mock_1_retake"');
    expect(retakeAnchors[2].openTag).toContain('aria-label="Resume mock exam 1"');
    expect(retakeAnchors[2].text).toBe('Resume');
    expect(retakeCard.innerHtml).toMatch(
      /<details[^>]*data-testid="mock-index-area-scores-mock-exam-1"[^>]*>/
    );
  });
});

describe('Issue #84 — Mock exam start / briefing page (MockExamBriefingView)', () => {
  it('renders plain Mock exam 1 name, hides content-release description, hides readiness note and empty history, and keeps timer/exam rules & 1 primary button', () => {
    const briefing = makeMockBriefing(1, {
      title: RAW_TITLES[1],
      description: RAW_DESCRIPTIONS[1],
      // Even if a caller accidentally passes showReadinessWarning=true on Mock 1, it stays hidden
      showReadinessWarning: true,
    });

    const html = renderToStaticMarkup(
      React.createElement(MockExamBriefingView, { initialBriefing: briefing })
    );
    const text = stripHtml(html);

    expect(countH1s(html)).toBe(1);
    expect(countPrimaryButtons(html)).toBe(1);
    expect(html).toMatch(/<main[^>]*id="main-content"[^>]*tabindex="-1"/i);

    // Plain title, NO content-release description or subtitle
    expect(text).toContain('Mock exam 1');
    expect(text).not.toContain(RAW_DESCRIPTIONS[1]);
    expect(text).not.toContain('Customer Support Automation');

    // Clean breadcrumb: Mock exams / Mock exam 1 (no extra Course link)
    expect(html).toContain('href="/mocks"');
    expect(html).not.toContain('href="/course"');
    expect(html).not.toContain('href="/course/overview"');

    // Timer & exam rules intact
    expect(text).toContain('60 questions');
    expect(text).toContain('120 min strict');
    expect(text).toContain('No pause');
    expect(text).toContain('Auto-submits when time runs out');
    expect(text).toContain('The Tutor is off until you finish');
    expect(text).toContain('Separate from topic tests');

    // Readiness note hidden on Mock 1; empty history hidden
    expect(html).not.toContain('mock-readiness-warning');
    expect(html).not.toContain('mock-briefing-history');
    expect(text).not.toContain('No completed attempts yet.');
    expect(text).toContain('Start Mock exam 1');
  });

  it('shows readiness note on Mock exams 2–4 when gaps exist, omits description, and keeps exactly 1 primary button', () => {
    const briefing = makeMockBriefing(2, {
      title: RAW_TITLES[2],
      description: RAW_DESCRIPTIONS[2],
      showReadinessWarning: true,
    });

    const html = renderToStaticMarkup(
      React.createElement(MockExamBriefingView, { initialBriefing: briefing })
    );
    const text = stripHtml(html);

    expect(countH1s(html)).toBe(1);
    expect(countPrimaryButtons(html)).toBe(1);
    expect(text).toContain('Mock exam 2');
    expect(text).not.toContain(RAW_DESCRIPTIONS[2]);
    expect(text).not.toContain('Financial Disputes');
    expect(html).toContain('data-testid="mock-readiness-warning"');
    expect(html).toContain('data-testid="start-mock-button"');
    expect(html).not.toContain('mock-start-anyway-button');
    expect(text).toContain('Start Mock exam 2');
    expect(text).toContain('Readiness note: 1 thing to review first');
    expect(html).toContain('href="/topics/topic-1-1"');
    expect(html).not.toContain('mock-briefing-history');
  });

  it('keeps active assessment gate (Resume / Abandon) and active Tutor reply gate (Stop / Wait) intact with 1 primary button each', () => {
    const attemptGateHtml = renderToStaticMarkup(
      React.createElement(MockExamBriefingView, {
        initialBriefing: makeMockBriefing(2, {
          activeAttempt: {
            attemptId: 'att_other',
            formId: 'tt-1-1-end',
            formKind: 'topic_test',
            topicId: 'topic-1-1',
            title: 'Topic test: How agent loops work',
            resumeUrl: '/attempts/att_other',
            startedAt: '2026-12-25T10:00:00.000Z',
            expiresAt: null,
            remainingSeconds: null,
          },
        }),
      })
    );
    expect(countPrimaryButtons(attemptGateHtml)).toBe(1);
    expect(attemptGateHtml).toContain('data-testid="attempt-active-gate"');
    expect(attemptGateHtml).toContain('data-testid="gate-resume-attempt"');
    expect(attemptGateHtml).toContain('data-testid="gate-abandon-trigger"');

    const tutorGateHtml = renderToStaticMarkup(
      React.createElement(MockExamBriefingView, {
        initialBriefing: makeMockBriefing(2, {
          activeTutorTurn: {
            turnId: 'turn_1',
            sessionId: 'sess_1',
            lessonId: 'topic-1-1-lesson-1',
            startedAt: '2026-12-25T10:00:00.000Z',
          },
        }),
      })
    );
    expect(countPrimaryButtons(tutorGateHtml)).toBe(1);
    expect(tutorGateHtml).toContain('data-testid="tutor-active-gate"');
    expect(tutorGateHtml).toContain('data-testid="gate-stop-and-start"');
    expect(tutorGateHtml).toContain('data-testid="gate-wait-for-reply"');
  });

  it('shows attempt history and Practice retake notice once a completed attempt exists', () => {
    const html = renderToStaticMarkup(
      React.createElement(MockExamBriefingView, {
        initialBriefing: makeMockBriefing(1, {
          nextAttemptKind: 'practice',
          practiceCount: 0,
          firstAttemptScore: {
            attemptId: 'att_m1_first',
            overallCorrect: 45,
            overallTotal: 60,
            overallAccuracyPct: 75,
            autoSubmittedOnExpiry: false,
            domainBreakdown: SAMPLE_DOMAIN_BREAKDOWN,
            recordedAt: '2026-12-25T10:00:00.000Z',
            resultsUrl: '/attempts/att_m1_first/results',
          },
          pastAttempts: [
            {
              attemptId: 'att_m1_first',
              status: 'submitted',
              startedAt: '2026-12-25T08:00:00.000Z',
              submittedAt: '2026-12-25T09:50:00.000Z',
              answeredCount: 60,
              questionCount: 60,
              correctCount: 45,
              accuracyPct: 75,
              elapsedSeconds: 6600,
              resultsUrl: '/attempts/att_m1_first/results',
              attemptKind: 'first_attempt',
              autoSubmittedOnExpiry: false,
            },
          ],
        }),
      })
    );
    const text = stripHtml(html);

    expect(countPrimaryButtons(html)).toBe(1);
    expect(html).toContain('data-testid="mock-practice-badge"');
    expect(html).toContain('data-testid="mock-practice-notice"');
    expect(html).toContain('data-testid="mock-briefing-history"');
    expect(html).toContain('data-testid="mock-history-attempt-att_m1_first"');
    expect(text).toContain('75% (45/60)');
    expect(text).toContain('Start Practice retake');
  });
});

describe('ADR-0004 & raw-slug sanitization — formatActiveAttemptForMocks', () => {
  const sampleOutline: CourseOutlineDTO = {
    contentReleaseId: 'rel_active_v2',
    course: {
      courseId: 'ccar-f-v1.2',
      title: 'CCA-F',
      examCode: 'CCA-F',
      examGuideVersion: '1.2',
      summary: 'Course summary',
      outOfScopeRules: [],
    },
    examDomains: [
      {
        domainId: 'd1',
        title: 'Agentic Architecture & Orchestration',
        weightPercent: 27,
        displayOrder: 1,
        taskStatements: [],
        topics: [
          {
            topicId: 'topic-1-1',
            title: 'Topic 1.1: Agentic Loop Mechanics',
            learnerTitle: 'How agents loop',
            summary: 'Loops',
            displayOrder: 1,
            taskStatementIds: ['1.1'],
            lessons: [],
            topicTests: [
              {
                formId: 'tt-1-1-end',
                stableFormId: 'tt-1-1-end',
                title: 'Topic 1.1 Topic Test',
                slug: 'tt-1-1-end',
                formRole: 'end_of_topic',
                displayOrder: 1,
                itemCount: 6,
              },
            ],
          },
          {
            topicId: 'topic-1-2',
            title: 'Renamed Active Topic',
            learnerTitle: 'Renamed Active Topic',
            summary: 'Teams',
            displayOrder: 2,
            taskStatementIds: ['1.2'],
            lessons: [],
            topicTests: [
              {
                formId: 'tt-1-2-mid',
                stableFormId: 'tt-1-2-mid',
                title: 'Renamed Single Test',
                slug: 'tt-1-2-mid',
                formRole: 'end_of_topic',
                displayOrder: 1,
                itemCount: 6,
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
        title: RAW_TITLES[1],
        slug: 'mock-exam-1',
        timeLimitSeconds: 7200,
        displayOrder: 1,
        description: RAW_DESCRIPTIONS[1],
        scenarioCount: 4,
        itemCount: 60,
      },
      {
        formId: 'mock-exam-2',
        stableFormId: 'mock-exam-2',
        title: RAW_TITLES[2],
        slug: 'mock-exam-2',
        timeLimitSeconds: 7200,
        displayOrder: 3, // Intentionally shifted in active release
        description: RAW_DESCRIPTIONS[2],
        scenarioCount: 4,
        itemCount: 60,
      },
    ],
  };

  it('preserves pinned-release plain titles even when the active release renames the topic or changes sibling counts', () => {
    const pinnedTopicAttempt = formatActiveAttemptForMocks(
      {
        attemptId: 'att_pinned_tt_1',
        formId: 'tt-1-2-mid',
        formKind: 'topic_test',
        topicId: 'topic-1-2',
        title: 'Topic test 1 of 2: Original Pinned Topic',
        resumeUrl: '/attempts/att_pinned_tt_1',
        startedAt: '2026-12-25T10:00:00.000Z',
        expiresAt: null,
        remainingSeconds: null,
      },
      sampleOutline
    );
    expect(pinnedTopicAttempt?.title).toBe('Topic test 1 of 2: Original Pinned Topic');

    const pinnedMockAttempt = formatActiveAttemptForMocks(
      {
        attemptId: 'att_pinned_mock_2',
        formId: 'mock-exam-2',
        formKind: 'mock_exam',
        topicId: null,
        title: 'Mock exam 2',
        resumeUrl: '/attempts/att_pinned_mock_2',
        startedAt: '2026-12-25T10:00:00.000Z',
        expiresAt: '2026-12-25T12:00:00.000Z',
        remainingSeconds: 7200,
      },
      sampleOutline
    );
    expect(pinnedMockAttempt?.title).toBe('Mock exam 2');
  });

  it('never passes raw slugs like "Topic test: topic-1-1" through unsanitized and normalizes raw author titles', () => {
    // Raw slug with null outline -> stripped cleanly to "Topic test"
    const rawSlugNoOutline = formatActiveAttemptForMocks(
      {
        attemptId: 'att_slug_no_outline',
        formId: 'tt-1-1-end',
        formKind: 'topic_test',
        topicId: 'topic-1-1',
        title: 'Topic test: topic-1-1',
        resumeUrl: '/attempts/att_slug_no_outline',
        startedAt: '2026-12-25T10:00:00.000Z',
        expiresAt: null,
        remainingSeconds: null,
      },
      null
    );
    expect(rawSlugNoOutline?.title).toBe('Topic test');
    expect(rawSlugNoOutline?.title).not.toContain('topic-1-1');

    // Raw slug with active outline -> resolves to clean learner title from outline
    const rawSlugWithOutline = formatActiveAttemptForMocks(
      {
        attemptId: 'att_slug_with_outline',
        formId: 'tt-1-1-end',
        formKind: 'topic_test',
        topicId: 'topic-1-1',
        title: 'Topic test: topic-1-1',
        resumeUrl: '/attempts/att_slug_with_outline',
        startedAt: '2026-12-25T10:00:00.000Z',
        expiresAt: null,
        remainingSeconds: null,
      },
      sampleOutline
    );
    expect(rawSlugWithOutline?.title).toBe('Topic test: How agents loop');

    // Other raw slugs (d1, ts-1-1, topic-1-1-mid) without outline are also stripped
    for (const slug of ['d1', 'ts-1-1', 'topic-1-1-mid']) {
      const res = formatActiveAttemptForMocks(
        {
          attemptId: `att_${slug}`,
          formId: 'tt-unknown',
          formKind: 'topic_test',
          topicId: null,
          title: `Topic test: ${slug}`,
          resumeUrl: `/attempts/att_${slug}`,
          startedAt: '2026-12-25T10:00:00.000Z',
          expiresAt: null,
          remainingSeconds: null,
        },
        null
      );
      expect(res?.title).toBe('Topic test');
    }

    // Raw author titles still normalize via outline / plain-name formatter
    const rawTopicAuthorTitle = formatActiveAttemptForMocks(
      {
        attemptId: 'att_raw_tt',
        formId: 'tt-1-1-end',
        formKind: 'topic_test',
        topicId: 'topic-1-1',
        title: 'TS 1.1 Mid Check',
        resumeUrl: '/attempts/att_raw_tt',
        startedAt: '2026-12-25T10:00:00.000Z',
        expiresAt: null,
        remainingSeconds: null,
      },
      sampleOutline
    );
    expect(rawTopicAuthorTitle?.title).toBe('Topic test: How agents loop');

    const rawMockAuthorTitle = formatActiveAttemptForMocks(
      {
        attemptId: 'att_raw_mock',
        formId: 'mock-exam-1',
        formKind: 'mock_exam',
        topicId: null,
        title: 'Mock Exam 1 — Full-Length Baseline',
        resumeUrl: '/attempts/att_raw_mock',
        startedAt: '2026-12-25T10:00:00.000Z',
        expiresAt: '2026-12-25T12:00:00.000Z',
        remainingSeconds: 7200,
      },
      sampleOutline
    );
    expect(rawMockAuthorTitle?.title).toBe('Mock exam 1');
  });
});
