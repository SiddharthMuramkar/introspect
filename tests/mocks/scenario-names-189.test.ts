import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import YAML from 'yaml';

vi.mock('next/navigation', () => ({
  usePathname: () => '/mocks',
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

import { CourseOverviewView } from '@/components/course/CourseOverviewView';
import { MockExamBriefingView } from '@/components/mocks/MockExamBriefingView';
import { MockExamRunner } from '@/components/mocks/MockExamRunner';
import { MockExamsIndexView } from '@/components/mocks/MockExamsIndexView';
import { MockExamResultsView } from '@/components/results/MockExamResultsView';
import {
  SCENARIO_ARCHETYPE_SHORT_NAMES,
  getScenarioShortName,
  normalizeScenarioArchetype,
  resolveScenarioShortNameOrNull,
} from '@/lib/assessments/scenario-labels';
import type {
  ActiveAttemptDetailDTO,
  AttemptResultsDTO,
  AttemptScenarioDTO,
  ResultsItemDTO,
} from '@/lib/assessments/types';
import { CANONICAL_EXAM_DOMAINS } from '@/lib/course/blueprint';
import {
  resolveCourseHomePrimaryAction,
  type CourseHomeExamDomainDTO,
  type CourseHomeMockExamDTO,
} from '@/lib/course/home-service';
import {
  analyzeMockExamScenarios,
  formatMockExamScenarioLine,
  formatMockIndexReassuranceNote,
} from '@/lib/mocks/scenarios';
import type {
  MockDomainBreakdownRowDTO,
  MockExamBriefingDTO,
  MockExamIndexDTO,
  MockExamScenarioSummaryDTO,
  MockExamSummaryDTO,
  MockFirstAttemptSummaryDTO,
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
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMainHtml(html: string): string {
  const match = html.match(/<main\b[\s\S]*?<\/main>/i);
  expect(match, 'Expected <main> landmark').not.toBeNull();
  return match![0];
}

function extractByTestId(html: string, testId: string): string {
  const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const startMatch = new RegExp(`<([a-z0-9]+)[^>]*data-testid="${escaped}"[^>]*>`, 'i').exec(html);
  expect(startMatch, `Missing element with data-testid="${testId}"`).not.toBeNull();
  const tagName = startMatch![1].toLowerCase();
  const contentStart = startMatch!.index + startMatch![0].length;
  const tagRe = new RegExp(`<${tagName}\\b|<\\/${tagName}>`, 'gi');
  tagRe.lastIndex = contentStart;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(html)) !== null) {
    if (m[0].toLowerCase() === `</${tagName}>`) {
      depth -= 1;
      if (depth === 0) {
        return html.slice(startMatch!.index, m.index + m[0].length);
      }
    } else {
      depth += 1;
    }
  }
  throw new Error(`Unclosed <${tagName}> for data-testid="${testId}"`);
}

// Mirrors the exact 4-exam archetype layout of the course:
// Mock 1: A1, A3, A5, A6
// Mock 2: A1, A2, A4, A6
// Mock 3: A3, A4, A2, A5
// Mock 4: A1, A4, A5, A6
const REAL_LAYOUT: Record<1 | 2 | 3 | 4, readonly string[]> = {
  1: ['A1', 'A3', 'A5', 'A6'],
  2: ['A1', 'A2', 'A4', 'A6'],
  3: ['A3', 'A4', 'A2', 'A5'],
  4: ['A1', 'A4', 'A5', 'A6'],
};

function makeScenariosForMock(num: 1 | 2 | 3 | 4): MockExamScenarioSummaryDTO[] {
  return REAL_LAYOUT[num].map((archetype, idx) => ({
    scenarioId: `mock-${num}-s${idx + 1}`,
    archetype,
    displayOrder: idx + 1,
  }));
}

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
];

function makeFirstAttempt(num: 1 | 2 | 3 | 4, withDomains = false): MockFirstAttemptSummaryDTO {
  return {
    attemptId: `att_mock_${num}`,
    overallCorrect: 48,
    overallTotal: 60,
    overallAccuracyPct: 80,
    autoSubmittedOnExpiry: false,
    domainBreakdown: withDomains ? SAMPLE_DOMAIN_BREAKDOWN : [],
    recordedAt: '2026-12-28T10:00:00.000Z',
    resultsUrl: `/attempts/att_mock_${num}/results`,
  };
}

function makeMockSummary(
  num: 1 | 2 | 3 | 4,
  overrides: Partial<MockExamSummaryDTO> = {}
): MockExamSummaryDTO {
  const formId = `mock-exam-${num}`;
  return {
    formId,
    stableFormId: formId,
    title: `Mock exam ${num}`,
    description: 'Full-length timed mock exam.',
    displayOrder: num,
    timeLimitSeconds: 7200,
    timeLimitMinutes: 120,
    scenarioCount: 4,
    itemCount: 60,
    scenarios: makeScenariosForMock(num),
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

function makeMockIndex(
  submittedNums: ReadonlyArray<1 | 2 | 3 | 4> = [],
  overrides: Partial<MockExamIndexDTO> = {}
): MockExamIndexDTO {
  const submitted = new Set(submittedNums);
  return {
    learnerId: 'lrn_189',
    contentReleaseId: 'rel_189',
    activeAttempt: null,
    allDomainsMastered: false,
    readinessGaps: [],
    openReviewFlags: [],
    mocks: ([1, 2, 3, 4] as const).map((num) =>
      makeMockSummary(num, {
        firstAttempt: submitted.has(num) ? makeFirstAttempt(num, num === 1) : null,
      })
    ),
    ...overrides,
  };
}

function makeMasteredDomains(): CourseHomeExamDomainDTO[] {
  return CANONICAL_EXAM_DOMAINS.map((domain) => ({
    domainId: domain.domainId,
    code: domain.code,
    title: domain.title,
    plainLine: domain.plainLine,
    weightPercent: domain.weightPercent,
    displayOrder: domain.displayOrder,
    taskStatementRange: domain.taskStatementRange,
    plannedTopicCount: domain.plannedTopicCount,
    hasPublishedContent: true,
    totalLessons: 1,
    completedLessons: 1,
    inProgressLessons: 0,
    mastery: {
      band: 'mastered',
      bandLabel: 'Mastered',
      accuracyPct: 90,
      coveredSlots: 6,
      requiredSlots: 6,
      correctSlots: 6,
    },
    openReviewFlagCount: 0,
    openReviewFlags: [],
    topics: [
      {
        topicId: `topic-${domain.displayOrder}-1`,
        domainId: domain.domainId,
        title: `Topic ${domain.displayOrder}.1`,
        summary: 'Summary',
        displayOrder: 1,
        taskStatementIds: [`${domain.displayOrder}.1`],
        totalLessons: 1,
        completedLessons: 1,
        inProgressLessons: 0,
        notStartedLessons: 0,
        topicTestCount: 1,
        hasSplitTopicTests: false,
        href: `/topics/topic-${domain.displayOrder}-1`,
        unlocked: true,
        mastery: {
          band: 'mastered',
          bandLabel: 'Mastered',
          accuracyPct: 90,
          coveredSlots: 6,
          requiredSlots: 6,
          correctSlots: 6,
        },
        openReviewFlags: [],
        lessons: [
          {
            lessonId: `topic-${domain.displayOrder}-1-lesson-1`,
            title: `Lesson ${domain.displayOrder}.1`,
            slug: `lesson-${domain.displayOrder}-1`,
            displayOrder: 1,
            isLab: false,
            status: 'completed',
            href: `/lessons/topic-${domain.displayOrder}-1-lesson-1`,
            unlocked: true,
          },
        ],
        topicTests: [
          {
            formId: `tt-${domain.displayOrder}-1-end`,
            stableFormId: `tt-${domain.displayOrder}-1-end`,
            title: 'Topic test',
            formRole: 'end_of_topic',
            displayOrder: 1,
            itemCount: 6,
            href: `/topics/topic-${domain.displayOrder}-1/tests/tt-${domain.displayOrder}-1-end`,
            unlocked: true,
            completed: true,
            latestAccuracyPct: 90,
          },
        ],
      },
    ],
  }));
}

function makeCourseHomeMocks(
  submittedNums: ReadonlyArray<1 | 2 | 3 | 4> = []
): CourseHomeMockExamDTO[] {
  const submitted = new Set(submittedNums);
  return ([1, 2, 3, 4] as const).map((num) => ({
    formId: `mock-exam-${num}`,
    stableFormId: `mock-exam-${num}`,
    title: `Mock exam ${num}`,
    timeLimitSeconds: 7200,
    scenarioCount: 4,
    itemCount: 60,
    scenarios: makeScenariosForMock(num),
    displayOrder: num,
    description: 'Full-length timed mock exam.',
    isPublished: true,
    href: `/mocks/mock-exam-${num}`,
    unlocked: true,
    firstAttemptScore: submitted.has(num) ? makeFirstAttempt(num) : null,
    practiceCount: 0,
    isActiveAttempt: false,
    activeAttemptId: null,
  }));
}

describe('Issue #189 — Scenario short name mapping', () => {
  it('maps all 6 archetypes and all 6 official Exam Guide names to the exact short names table', () => {
    const expectedTable: ReadonlyArray<{
      archetype: 'A1' | 'A2' | 'A3' | 'A4' | 'A5' | 'A6';
      examGuide: string;
      shortName: string;
    }> = [
      {
        archetype: 'A1',
        examGuide: 'Customer Support Resolution Agent',
        shortName: 'Customer support',
      },
      {
        archetype: 'A2',
        examGuide: 'Code Generation with Claude Code',
        shortName: 'Code generation',
      },
      {
        archetype: 'A3',
        examGuide: 'Multi-Agent Research System',
        shortName: 'Multi-agent research',
      },
      {
        archetype: 'A4',
        examGuide: 'Developer Productivity with Claude',
        shortName: 'Developer productivity',
      },
      {
        archetype: 'A5',
        examGuide: 'Claude Code for Continuous Integration',
        shortName: 'Claude Code in CI',
      },
      {
        archetype: 'A6',
        examGuide: 'Structured Data Extraction',
        shortName: 'Data extraction',
      },
    ];

    for (const row of expectedTable) {
      expect(SCENARIO_ARCHETYPE_SHORT_NAMES[row.archetype]).toBe(row.shortName);
      expect(getScenarioShortName({ archetype: row.archetype, scenarioNumber: 1 })).toBe(
        row.shortName
      );
      expect(
        getScenarioShortName({ archetype: row.archetype.toLowerCase(), scenarioNumber: 2 })
      ).toBe(row.shortName);
      expect(getScenarioShortName({ title: row.examGuide, scenarioNumber: 3 })).toBe(row.shortName);
      expect(getScenarioShortName({ title: `Scenario 1: ${row.examGuide}` })).toBe(row.shortName);
      expect(getScenarioShortName(row.shortName)).toBe(row.shortName);
      expect(normalizeScenarioArchetype(row.examGuide)).toBe(row.archetype);
    }
  });

  it('maps every scenario in content/fixtures/look-lock/mock-exams without ever falling back to Scenario N', () => {
    const lookLockRoot = path.resolve(process.cwd(), 'content/fixtures/look-lock/mock-exams');
    const mockDirs = fs.readdirSync(lookLockRoot).sort();
    expect(mockDirs).toHaveLength(4);

    let scenarioCount = 0;
    for (const mockDir of mockDirs) {
      const scDir = path.join(lookLockRoot, mockDir, 'scenarios');
      const files = fs.readdirSync(scDir).filter((f) => f.endsWith('.yaml')).sort();
      expect(files).toHaveLength(4);
      for (const file of files) {
        const parsed = YAML.parse(fs.readFileSync(path.join(scDir, file), 'utf8')) as {
          archetype: string;
          title: string;
          display_order: number;
        };
        const shortName = getScenarioShortName({
          archetype: parsed.archetype,
          title: parsed.title,
          scenarioNumber: parsed.display_order,
        });
        expect(shortName).not.toMatch(/^Scenario\s+\d+$/i);
        expect(Object.values(SCENARIO_ARCHETYPE_SHORT_NAMES)).toContain(shortName);
        scenarioCount += 1;
      }
    }
    expect(scenarioCount).toBe(16);
  });

  it('falls back to Scenario N only when neither archetype nor title matches', () => {
    expect(resolveScenarioShortNameOrNull({ archetype: '', title: 'Unknown brief' })).toBeNull();
    expect(
      getScenarioShortName({ archetype: '', title: 'Unknown brief', scenarioNumber: 2 })
    ).toBe('Scenario 2');
  });
});

describe('Issue #189 — Shared scenario analysis & suggestion helper', () => {
  it('marks nothing new before the first submitted mock and suggests Mock exam 1', () => {
    const mocks = ([1, 2, 3, 4] as const).map((num) => ({
      formId: `mock-exam-${num}`,
      stableFormId: `mock-exam-${num}`,
      displayOrder: num,
      isSubmitted: false,
      scenarios: makeScenariosForMock(num),
    }));

    const analysis = analyzeMockExamScenarios({ mocks });
    expect(analysis.hasSubmittedAnyMock).toBe(false);
    expect(analysis.practicedArchetypes.size).toBe(0);
    expect(analysis.suggestedMock?.formId).toBe('mock-exam-1');
    expect(analysis.suggestedNewScenarioCount).toBe(0);
    for (const m of mocks) {
      const annotated = analysis.scenariosByFormId.get(m.formId) ?? [];
      expect(annotated.every((s) => !s.isNew)).toBe(true);
    }
    expect(
      formatMockIndexReassuranceNote({
        suggestedMockTitle: 'Mock exam 1',
        suggestedNewScenarioCount: analysis.suggestedNewScenarioCount,
        hasSubmittedAnyMock: analysis.hasSubmittedAnyMock,
      })
    ).toBe('Nothing starts until you press Start.');
  });

  it('after only Mock exam 1, marks A2 and A4 new, suggests Mock exam 2 (tie-break over Mock 3), and pluralizes note', () => {
    const mocks = ([1, 2, 3, 4] as const).map((num) => ({
      formId: `mock-exam-${num}`,
      stableFormId: `mock-exam-${num}`,
      displayOrder: num,
      isSubmitted: num === 1,
      scenarios: makeScenariosForMock(num),
    }));

    const analysis = analyzeMockExamScenarios({ mocks });
    expect(analysis.hasSubmittedAnyMock).toBe(true);
    expect([...analysis.practicedArchetypes].sort()).toEqual(['A1', 'A3', 'A5', 'A6']);
    expect(analysis.suggestedMock?.formId).toBe('mock-exam-2');
    expect(analysis.suggestedNewScenarioCount).toBe(2);
    expect(analysis.newCountByFormId.get('mock-exam-1')).toBe(0);
    expect(analysis.newCountByFormId.get('mock-exam-2')).toBe(2);
    expect(analysis.newCountByFormId.get('mock-exam-3')).toBe(2);
    expect(analysis.newCountByFormId.get('mock-exam-4')).toBe(1);

    expect(formatMockExamScenarioLine(analysis.scenariosByFormId.get('mock-exam-1')!)).toBe(
      'Customer support · Multi-agent research · Claude Code in CI · Data extraction'
    );
    expect(formatMockExamScenarioLine(analysis.scenariosByFormId.get('mock-exam-2')!)).toBe(
      'Customer support · Code generation (new for you) · Developer productivity (new for you) · Data extraction'
    );
    expect(formatMockExamScenarioLine(analysis.scenariosByFormId.get('mock-exam-3')!)).toBe(
      'Multi-agent research · Developer productivity (new for you) · Code generation (new for you) · Claude Code in CI'
    );
    expect(formatMockExamScenarioLine(analysis.scenariosByFormId.get('mock-exam-4')!)).toBe(
      'Customer support · Developer productivity (new for you) · Claude Code in CI · Data extraction'
    );

    expect(
      formatMockIndexReassuranceNote({
        suggestedMockTitle: 'Mock exam 2',
        suggestedNewScenarioCount: analysis.suggestedNewScenarioCount,
        hasSubmittedAnyMock: analysis.hasSubmittedAnyMock,
      })
    ).toBe(
      "Nothing starts until you press Start. Mock exam 2 has 2 scenarios you haven't practiced yet."
    );
  });

  it('after only Mock exam 4, suggests Mock exam 3 (2 new scenarios vs 1 on Mock 1 and Mock 2)', () => {
    const mocks = ([1, 2, 3, 4] as const).map((num) => ({
      formId: `mock-exam-${num}`,
      stableFormId: `mock-exam-${num}`,
      displayOrder: num,
      isSubmitted: num === 4,
      scenarios: makeScenariosForMock(num),
    }));

    const analysis = analyzeMockExamScenarios({ mocks });
    expect([...analysis.practicedArchetypes].sort()).toEqual(['A1', 'A4', 'A5', 'A6']);
    expect(analysis.newCountByFormId.get('mock-exam-1')).toBe(1);
    expect(analysis.newCountByFormId.get('mock-exam-2')).toBe(1);
    expect(analysis.newCountByFormId.get('mock-exam-3')).toBe(2);
    expect(analysis.suggestedMock?.formId).toBe('mock-exam-3');
    expect(analysis.suggestedNewScenarioCount).toBe(2);
    expect(formatMockExamScenarioLine(analysis.scenariosByFormId.get('mock-exam-3')!)).toBe(
      'Multi-agent research (new for you) · Developer productivity · Code generation (new for you) · Claude Code in CI'
    );
    expect(
      formatMockIndexReassuranceNote({
        suggestedMockTitle: 'Mock exam 3',
        suggestedNewScenarioCount: analysis.suggestedNewScenarioCount,
        hasSubmittedAnyMock: analysis.hasSubmittedAnyMock,
      })
    ).toBe(
      "Nothing starts until you press Start. Mock exam 3 has 2 scenarios you haven't practiced yet."
    );
  });

  it('uses singular "1 scenario" when only one unpracticed scenario remains', () => {
    // Mock 1 (A1, A3, A5, A6) + Mock 4 (A1, A4, A5, A6) -> only A2 unpracticed
    const mocks = ([1, 2, 3, 4] as const).map((num) => ({
      formId: `mock-exam-${num}`,
      stableFormId: `mock-exam-${num}`,
      displayOrder: num,
      isSubmitted: num === 1 || num === 4,
      scenarios: makeScenariosForMock(num),
    }));

    const analysis = analyzeMockExamScenarios({ mocks });
    expect(analysis.suggestedMock?.formId).toBe('mock-exam-2');
    expect(analysis.suggestedNewScenarioCount).toBe(1);
    expect(
      formatMockIndexReassuranceNote({
        suggestedMockTitle: 'Mock exam 2',
        suggestedNewScenarioCount: analysis.suggestedNewScenarioCount,
        hasSubmittedAnyMock: analysis.hasSubmittedAnyMock,
      })
    ).toBe(
      "Nothing starts until you press Start. Mock exam 2 has 1 scenario you haven't practiced yet."
    );
  });

  it('marks nothing new and restores base reassurance line once all 6 scenarios are practiced', () => {
    // Mock 1 (A1, A3, A5, A6) + Mock 2 (A1, A2, A4, A6) = all 6 practiced
    const mocks = ([1, 2, 3, 4] as const).map((num) => ({
      formId: `mock-exam-${num}`,
      stableFormId: `mock-exam-${num}`,
      displayOrder: num,
      isSubmitted: num === 1 || num === 2,
      scenarios: makeScenariosForMock(num),
    }));

    const analysis = analyzeMockExamScenarios({ mocks });
    expect(analysis.allSixPracticed).toBe(true);
    expect(analysis.suggestedMock?.formId).toBe('mock-exam-3');
    expect(analysis.suggestedNewScenarioCount).toBe(0);
    for (const m of mocks) {
      expect(analysis.scenariosByFormId.get(m.formId)!.every((s) => !s.isNew)).toBe(true);
    }
    expect(
      formatMockIndexReassuranceNote({
        suggestedMockTitle: 'Mock exam 3',
        suggestedNewScenarioCount: analysis.suggestedNewScenarioCount,
        hasSubmittedAnyMock: analysis.hasSubmittedAnyMock,
      })
    ).toBe('Nothing starts until you press Start.');
  });

  it('returns null suggestedMock when all 4 mocks are submitted', () => {
    const mocks = ([1, 2, 3, 4] as const).map((num) => ({
      formId: `mock-exam-${num}`,
      stableFormId: `mock-exam-${num}`,
      displayOrder: num,
      isSubmitted: true,
      scenarios: makeScenariosForMock(num),
    }));

    const analysis = analyzeMockExamScenarios({ mocks });
    expect(analysis.suggestedMock).toBeNull();
    expect(analysis.suggestedNewScenarioCount).toBe(0);
    expect(
      formatMockIndexReassuranceNote({
        suggestedMockTitle: null,
        suggestedNewScenarioCount: 0,
        hasSubmittedAnyMock: analysis.hasSubmittedAnyMock,
      })
    ).toBe('Nothing starts until you press Start.');
  });
});

describe('Issue #189 — MockExamsIndexView rendering', () => {
  it('renders 4 scenario names in grey text under each title with nothing marked new before first submission', () => {
    const html = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, {
        data: makeMockIndex([]),
        learnerEmail: 'learner@example.com',
      })
    );
    const mainHtml = extractMainHtml(html);
    const mainText = stripHtml(mainHtml);

    expect(mainText).not.toContain('(new for you)');
    expect(stripHtml(extractByTestId(mainHtml, 'mocks-index-nothing-starts-note'))).toBe(
      'Nothing starts until you press Start.'
    );
    expect(mainHtml).toMatch(
      /href="\/mocks\/mock-exam-1"[^>]*data-testid="mocks-index-primary-cta"[^>]*>Open mock exam 1<\/a>/
    );

    const expectedLines: Record<number, string> = {
      1: 'Customer support · Multi-agent research · Claude Code in CI · Data extraction',
      2: 'Customer support · Code generation · Developer productivity · Data extraction',
      3: 'Multi-agent research · Developer productivity · Code generation · Claude Code in CI',
      4: 'Customer support · Developer productivity · Claude Code in CI · Data extraction',
    };
    for (const num of [1, 2, 3, 4] as const) {
      const scenarioEl = extractByTestId(mainHtml, `mock-index-scenarios-mock-exam-${num}`);
      expect(scenarioEl).toContain('text-note');
      expect(scenarioEl).toContain('text-ink-faint');
      expect(stripHtml(scenarioEl)).toBe(expectedLines[num]);
    }
  });

  it('after Mock exam 1, places scenario line above Scores by exam area, marks new scenarios in plain grey text without tags/colours, highlights Mock exam 2, and updates the reassurance line', () => {
    const html = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, {
        data: makeMockIndex([1]),
        learnerEmail: 'learner@example.com',
      })
    );
    const mainHtml = extractMainHtml(html);

    // Main CTA and highlighted card point to Mock exam 2
    expect(mainHtml).toMatch(
      /href="\/mocks\/mock-exam-2"[^>]*data-testid="mocks-index-primary-cta"[^>]*>Open mock exam 2<\/a>/
    );
    const card2 = extractByTestId(mainHtml, 'mock-index-card-mock-exam-2');
    expect(card2).toContain('data-suggested="true"');
    expect(card2).toContain('border-line bg-surface');
    const card3 = extractByTestId(mainHtml, 'mock-index-card-mock-exam-3');
    expect(card3).not.toContain('data-suggested="true"');
    expect(card3).toContain('border-line bg-surface');

    // Reassurance note appends plural sentence on the same line
    expect(stripHtml(extractByTestId(mainHtml, 'mocks-index-nothing-starts-note'))).toBe(
      "Nothing starts until you press Start. Mock exam 2 has 2 scenarios you haven't practiced yet."
    );

    // Taken card 1: scenario line sits ABOVE <details data-testid="mock-index-area-scores-mock-exam-1">
    const card1 = extractByTestId(mainHtml, 'mock-index-card-mock-exam-1');
    const scenarioPos = card1.indexOf('data-testid="mock-index-scenarios-mock-exam-1"');
    const areaScoresPos = card1.indexOf('data-testid="mock-index-area-scores-mock-exam-1"');
    expect(scenarioPos).toBeGreaterThan(-1);
    expect(areaScoresPos).toBeGreaterThan(scenarioPos);

    // Mock 2 scenario line: exact plain text inside text-note text-ink-faint with NO tag/badge/colour
    const sc2 = extractByTestId(mainHtml, 'mock-index-scenarios-mock-exam-2');
    expect(sc2).toContain('text-note');
    expect(sc2).toContain('text-ink-faint');
    expect(sc2).not.toContain('tag');
    expect(sc2).not.toContain('text-accent');
    expect(sc2).not.toContain('text-ok');
    expect(sc2).not.toContain('text-warn');
    expect(stripHtml(sc2)).toBe(
      'Customer support · Code generation (new for you) · Developer productivity (new for you) · Data extraction'
    );
  });

  it('after only Mock exam 4, highlights Mock exam 3 and updates main button and reassurance line to Mock exam 3', () => {
    const html = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, {
        data: makeMockIndex([4]),
        learnerEmail: 'learner@example.com',
      })
    );
    const mainHtml = extractMainHtml(html);

    expect(mainHtml).toMatch(
      /href="\/mocks\/mock-exam-3"[^>]*data-testid="mocks-index-primary-cta"[^>]*>Open mock exam 3<\/a>/
    );
    expect(extractByTestId(mainHtml, 'mock-index-card-mock-exam-3')).toContain(
      'data-suggested="true"'
    );
    expect(extractByTestId(mainHtml, 'mock-index-card-mock-exam-1')).toContain(
      'border-line bg-surface'
    );
    expect(extractByTestId(mainHtml, 'mock-index-card-mock-exam-1')).not.toContain(
      'data-suggested="true"'
    );
    expect(extractByTestId(mainHtml, 'mock-index-card-mock-exam-2')).toContain(
      'border-line bg-surface'
    );
    expect(extractByTestId(mainHtml, 'mock-index-card-mock-exam-2')).not.toContain(
      'data-suggested="true"'
    );
    expect(stripHtml(extractByTestId(mainHtml, 'mocks-index-nothing-starts-note'))).toBe(
      "Nothing starts until you press Start. Mock exam 3 has 2 scenarios you haven't practiced yet."
    );
  });

  it('renders singular "1 scenario" when 1 new scenario remains, clears markers when all 6 practiced, and hides reassurance line when a test is running', () => {
    const oneLeftHtml = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, {
        data: makeMockIndex([1, 4]),
        learnerEmail: 'learner@example.com',
      })
    );
    expect(
      stripHtml(extractByTestId(extractMainHtml(oneLeftHtml), 'mocks-index-nothing-starts-note'))
    ).toBe(
      "Nothing starts until you press Start. Mock exam 2 has 1 scenario you haven't practiced yet."
    );

    const allSixHtml = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, {
        data: makeMockIndex([1, 2]),
        learnerEmail: 'learner@example.com',
      })
    );
    const allSixMain = extractMainHtml(allSixHtml);
    expect(stripHtml(allSixMain)).not.toContain('(new for you)');
    expect(stripHtml(extractByTestId(allSixMain, 'mocks-index-nothing-starts-note'))).toBe(
      'Nothing starts until you press Start.'
    );
    expect(allSixMain).toMatch(
      /href="\/mocks\/mock-exam-3"[^>]*data-testid="mocks-index-primary-cta"[^>]*>Open mock exam 3<\/a>/
    );

    const runningHtml = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, {
        data: makeMockIndex([1], {
          activeAttempt: {
            attemptId: 'att_running',
            formId: 'mock-exam-2',
            formKind: 'mock_exam',
            topicId: null,
            title: 'Mock exam 2',
            resumeUrl: '/attempts/att_running',
            startedAt: '2026-12-28T10:00:00.000Z',
            expiresAt: '2026-12-28T12:00:00.000Z',
            remainingSeconds: 6000,
          },
        }),
        learnerEmail: 'learner@example.com',
      })
    );
    const runningMain = extractMainHtml(runningHtml);
    expect(runningMain).not.toContain('mocks-index-nothing-starts-note');
    expect(stripHtml(runningMain)).not.toContain('Nothing starts until you press Start.');
    // Mock 2 is running (not submitted), so its two new scenarios are still marked new for you
    expect(stripHtml(extractByTestId(runningMain, 'mock-index-scenarios-mock-exam-2'))).toContain(
      'Code generation (new for you)'
    );
  });
});

describe('Issue #189 — Shared suggestion agreement across Mock Exams, Course page, and About the exam', () => {
  it('agrees on Mock exam 2 after Mock 1 and Mock exam 3 after Mock 4 across all three pages', () => {
    const masteredDomains = makeMasteredDomains();

    for (const scenario of [
      { submitted: [1] as const, expectedFormId: 'mock-exam-2', expectedTitle: 'Mock exam 2' },
      { submitted: [4] as const, expectedFormId: 'mock-exam-3', expectedTitle: 'Mock exam 3' },
      { submitted: [] as const, expectedFormId: 'mock-exam-1', expectedTitle: 'Mock exam 1' },
      { submitted: [1, 2] as const, expectedFormId: 'mock-exam-3', expectedTitle: 'Mock exam 3' },
    ]) {
      // 1. Course page top block
      const coursePrimary = resolveCourseHomePrimaryAction({
        examDomains: masteredDomains,
        mockExams: makeCourseHomeMocks(scenario.submitted),
        inProgressLessonsByRecency: [],
        openReviewFlags: [],
      });
      expect(coursePrimary.kind).toBe('take_mock_exam');
      expect(coursePrimary.mockFormId).toBe(scenario.expectedFormId);
      expect(coursePrimary.headline).toBe(scenario.expectedTitle);
      expect(coursePrimary.ctaHref).toBe(`/mocks/${scenario.expectedFormId}`);

      // 2. Mock Exams page main button & highlighted card
      const mocksHtml = extractMainHtml(
        renderToStaticMarkup(
          React.createElement(MockExamsIndexView, {
            data: makeMockIndex(scenario.submitted),
            learnerEmail: 'learner@example.com',
          })
        )
      );
      expect(mocksHtml).toContain(`href="/mocks/${scenario.expectedFormId}"`);
      expect(stripHtml(extractByTestId(mocksHtml, 'mocks-index-primary-cta'))).toBe(
        `Open ${scenario.expectedTitle.toLowerCase()}`
      );
      expect(
        extractByTestId(mocksHtml, `mock-index-card-${scenario.expectedFormId}`)
      ).toContain('data-suggested="true"');

      // 3. About the exam large button (repeats Course page suggestion)
      const overviewHtml = extractMainHtml(
        renderToStaticMarkup(
          React.createElement(CourseOverviewView, {
            isAuthenticated: true,
            learnerEmail: 'learner@example.com',
            primaryAction: {
              href: coursePrimary.ctaHref,
              ctaLabel: coursePrimary.ctaLabel,
              headline: coursePrimary.headline,
            },
          })
        )
      );
      const overviewCta = extractByTestId(overviewHtml, 'overview-primary-cta');
      expect(overviewCta).toContain(`href="/mocks/${scenario.expectedFormId}"`);
      expect(stripHtml(extractByTestId(overviewHtml, 'overview-primary-headline'))).toBe(
        `Next: ${scenario.expectedTitle}`
      );
    }
  });
});

describe('Issue #189 — MockExamResultsView filter buttons and question list labels', () => {
  function buildResultsFixture(itemCount: number): {
    results: AttemptResultsDTO;
    mockMeta: MockResultMetadataDTO;
  } {
    const scenarios: AttemptScenarioDTO[] = [
      {
        scenarioId: 'sc_1',
        archetype: 'A1',
        title: 'Scenario 1: Support Desk Brief',
        bodyMarkdown: 'Brief 1',
        artifacts: [],
        displayOrder: 1,
      },
      {
        scenarioId: 'sc_2',
        archetype: 'A3',
        title: 'Scenario 2: Research Brief',
        bodyMarkdown: 'Brief 2',
        artifacts: [],
        displayOrder: 2,
      },
      {
        scenarioId: 'sc_3',
        archetype: 'A5',
        title: 'Scenario 3: CI Pipeline Brief',
        bodyMarkdown: 'Brief 3',
        artifacts: [],
        displayOrder: 3,
      },
      {
        scenarioId: 'sc_4',
        archetype: 'A6',
        title: 'Scenario 4: Extraction Brief',
        bodyMarkdown: 'Brief 4',
        artifacts: [],
        displayOrder: 4,
      },
    ];

    const items: ResultsItemDTO[] = [];
    const itemScenarioByPosition: Record<number, string | null> = {};
    for (let pos = 0; pos < itemCount; pos += 1) {
      const sc = scenarios[pos % scenarios.length];
      itemScenarioByPosition[pos] = sc.scenarioId;
      items.push({
        itemPosition: pos,
        itemId: `item_${pos + 1}`,
        itemRevisionId: `rel:item_${pos + 1}:v1`,
        slotId: null,
        domainId: 'd1',
        topicId: 'topic-1-1',
        primaryTaskStatementId: '1.1',
        selectedOptionId: 'opt_b',
        selectedDisplayLetter: 'B',
        correctOptionId: 'opt_a',
        correctDisplayLetter: 'A',
        isCorrect: false,
        isUnanswered: false,
        flagged: false,
        stemMarkdown: `Question stem ${pos + 1}`,
        options: [],
        explanationSummary: 'Summary',
        sourceRefs: [],
        teachingSteps: [],
      });
    }

    const results: AttemptResultsDTO = {
      attemptId: 'att_res_189',
      learnerId: 'lrn_189',
      formId: 'mock-exam-1',
      formKind: 'mock_exam',
      topicId: null,
      topicTitle: null,
      title: 'Mock exam 1',
      pinnedContentReleaseId: 'rel_189',
      status: 'submitted',
      startedAt: '2026-12-28T09:00:00.000Z',
      submittedAt: '2026-12-28T10:30:00.000Z',
      gradedAt: '2026-12-28T10:30:00.000Z',
      totalItems: 60,
      answeredCount: 60,
      correctCount: 36,
      missedCount: itemCount,
      unansweredCount: 0,
      flaggedCount: 0,
      accuracyPct: 60,
      elapsedSeconds: 5400,
      defaultFilter: 'missed',
      deterministicCostLabel: 'Instant score',
      returnUrl: '/mocks/mock-exam-1',
      topicUrl: null,
      debriefUrl: '/attempts/att_res_189/debrief',
      topicBreakdown: [],
      taskStatementBreakdown: [],
      masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
      items,
    };

    const mockMeta: MockResultMetadataDTO = {
      attemptId: 'att_res_189',
      stableFormId: 'mock-exam-1',
      attemptKind: 'first_attempt',
      isFirstAttempt: true,
      isPractice: false,
      autoSubmittedOnExpiry: false,
      recordedAt: '2026-12-28T10:30:00.000Z',
      domainBreakdown: [],
      scenarioBreakdown: [
        {
          scenarioId: 'sc_1',
          title: scenarios[0].title,
          archetype: 'A1',
          displayOrder: 1,
          correct: 4,
          total: 15,
          accuracyPct: 26.7,
        },
        {
          scenarioId: 'sc_2',
          title: scenarios[1].title,
          archetype: 'A3',
          displayOrder: 2,
          correct: 11,
          total: 15,
          accuracyPct: 73.3,
        },
        {
          scenarioId: 'sc_3',
          title: scenarios[2].title,
          archetype: 'A5',
          displayOrder: 3,
          correct: 9,
          total: 15,
          accuracyPct: 60,
        },
        {
          scenarioId: 'sc_4',
          title: scenarios[3].title,
          archetype: 'A6',
          displayOrder: 4,
          correct: 12,
          total: 15,
          accuracyPct: 80,
        },
      ],
      scenarios,
      itemScenarioByPosition,
      reviewSuggestionsRaised: [],
      reviewSuggestionsCleared: [],
    };

    return { results, mockMeta };
  }

  it('uses short names on filter buttons and question list items while keeping All Scenarios (60)', () => {
    // Non-collapsible list (<= 15 items)
    const small = buildResultsFixture(4);
    const smallHtml = extractMainHtml(
      renderToStaticMarkup(
        React.createElement(MockExamResultsView, {
          results: small.results,
          mockMeta: small.mockMeta,
          learnerEmail: 'learner@example.com',
          hasExistingDebrief: false,
        })
      )
    );

    expect(stripHtml(extractByTestId(smallHtml, 'results-scenario-all'))).toBe('All Scenarios (60)');
    expect(stripHtml(extractByTestId(smallHtml, 'results-scenario-sc_1'))).toBe(
      'Customer support (4/15)'
    );
    expect(stripHtml(extractByTestId(smallHtml, 'results-scenario-sc_2'))).toBe(
      'Multi-agent research (11/15)'
    );
    expect(stripHtml(extractByTestId(smallHtml, 'results-scenario-sc_3'))).toBe(
      'Claude Code in CI (9/15)'
    );
    expect(stripHtml(extractByTestId(smallHtml, 'results-scenario-sc_4'))).toBe(
      'Data extraction (12/15)'
    );

    expect(stripHtml(extractByTestId(smallHtml, 'results-item-0'))).toContain(
      'Question 1 · Customer support'
    );
    expect(stripHtml(extractByTestId(smallHtml, 'results-item-1'))).toContain(
      'Question 2 · Multi-agent research'
    );
    expect(stripHtml(extractByTestId(smallHtml, 'results-item-2'))).toContain(
      'Question 3 · Claude Code in CI'
    );
    expect(stripHtml(extractByTestId(smallHtml, 'results-item-3'))).toContain(
      'Question 4 · Data extraction'
    );
    expect(stripHtml(extractByTestId(smallHtml, 'results-item-0'))).not.toContain('Scenario 1');

    // Large collapsible list (> 15 items)
    const large = buildResultsFixture(20);
    const largeHtml = extractMainHtml(
      renderToStaticMarkup(
        React.createElement(MockExamResultsView, {
          results: large.results,
          mockMeta: large.mockMeta,
          learnerEmail: 'learner@example.com',
          hasExistingDebrief: false,
        })
      )
    );
    expect(stripHtml(extractByTestId(largeHtml, 'results-item-toggle-0'))).toContain(
      'Question 1 · Customer support'
    );
    expect(stripHtml(extractByTestId(largeHtml, 'results-item-toggle-0'))).not.toContain(
      'Scenario 1'
    );
  });
});

describe('Issue #189 — In-exam runner and unchanged start page', () => {
  it('changes ONLY the small line above the scenario title in MockExamRunner', () => {
    const attempt: ActiveAttemptDetailDTO = {
      attemptId: 'att_runner_189',
      learnerId: 'lrn_189',
      formId: 'mock-exam-1',
      formKind: 'mock_exam',
      topicId: null,
      title: 'Mock exam 1',
      description: 'Full-length timed mock exam.',
      pinnedContentReleaseId: 'rel_189',
      status: 'in_progress',
      startedAt: '2026-12-28T10:00:00.000Z',
      expiresAt: '2026-12-28T12:00:00.000Z',
      submittedAt: null,
      abandonedAt: null,
      serverNow: '2026-12-28T10:03:20.000Z',
      questionCount: 1,
      answeredCount: 0,
      flaggedCount: 0,
      returnUrl: '/mocks/mock-exam-1',
      resultsUrl: '/attempts/att_runner_189/results',
      scenarios: [
        {
          scenarioId: 'sc_1',
          archetype: 'A1',
          title: 'Scenario 1: Copperleaf Transit Ticket Desk',
          bodyMarkdown: 'Synthetic scenario brief text.',
          artifacts: [],
          displayOrder: 1,
        },
        {
          scenarioId: 'sc_2',
          archetype: 'A2',
          title: 'Scenario 2: Riverbend Refactor Pipeline',
          bodyMarkdown: 'Second brief text.',
          artifacts: [],
          displayOrder: 2,
        },
        {
          scenarioId: 'sc_3',
          archetype: 'A5',
          title: 'Scenario 3: Maplewood CI Rules',
          bodyMarkdown: 'Third brief text.',
          artifacts: [],
          displayOrder: 3,
        },
        {
          scenarioId: 'sc_4',
          archetype: 'A6',
          title: 'Scenario 4: Oakridge Schema Pipeline',
          bodyMarkdown: 'Fourth brief text.',
          artifacts: [],
          displayOrder: 4,
        },
      ],
      items: [
        {
          itemPosition: 0,
          itemId: 'item_1',
          itemRevisionId: 'rel_189:item_1:v1',
          slotId: null,
          scenarioId: 'sc_1',
          stemMarkdown: 'Question 1 prompt',
          options: [
            { optionId: 'opt_a', displayLetter: 'A', displayOrder: 1, textMarkdown: 'Option A' },
            { optionId: 'opt_b', displayLetter: 'B', displayOrder: 2, textMarkdown: 'Option B' },
            { optionId: 'opt_c', displayLetter: 'C', displayOrder: 3, textMarkdown: 'Option C' },
            { optionId: 'opt_d', displayLetter: 'D', displayOrder: 4, textMarkdown: 'Option D' },
          ],
          response: {
            selectedOptionId: null,
            flagged: false,
            sequenceRev: 0,
            updatedAt: null,
          },
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(MockExamRunner, { initialAttempt: attempt })
    );

    // 1. Small line above scenario title includes short name
    expect(stripHtml(extractByTestId(html, 'mock-scenario-header-label'))).toBe(
      'Scenario 1 of 4 · Customer support'
    );

    // 2. Top bar stays unchanged (no short name appended)
    const headerMatch = html.match(/<header\b[\s\S]*?<\/header>/i);
    expect(headerMatch).not.toBeNull();
    const headerText = stripHtml(headerMatch![0]);
    expect(headerText).toContain('Scenario 1 of 4 · Without the Tutor');
    expect(headerText).not.toContain('Customer support');

    // 3. Scenario title stays unchanged
    const briefHeadingMatch = html.match(/<h2[^>]*id="scenario-brief-heading"[^>]*>([\s\S]*?)<\/h2>/i);
    expect(briefHeadingMatch).not.toBeNull();
    expect(stripHtml(briefHeadingMatch![1])).toBe('Copperleaf Transit Ticket Desk');

    // 4. Question label stays unchanged ("Scenario 1 · Item 1 of 1")
    const questionPanel = extractByTestId(html, 'active-question-panel');
    expect(stripHtml(questionPanel)).toContain('Scenario 1 · Item 1 of 1');
    expect(stripHtml(questionPanel)).not.toContain('Customer support');

    // 5. Question number list / navigator stays unchanged
    const navHtml = extractByTestId(html, 'question-navigator');
    const navText = stripHtml(navHtml);
    expect(navText).toContain('Scenario 1: Copperleaf Transit Ticket Desk');
    expect(navText).not.toContain('Customer support');
  });

  it('keeps the Mock Exam start page unchanged', () => {
    const briefing: MockExamBriefingDTO = {
      formId: 'mock-exam-1',
      stableFormId: 'mock-exam-1',
      title: 'Mock exam 1',
      description: 'Full-length timed mock exam.',
      displayOrder: 1,
      questionCount: 60,
      scenarioCount: 4,
      timeLimitMinutes: 120,
      timeLimitSeconds: 7200,
      timingPolicy: 'timed',
      unassistedPolicySummary:
        'This mock exam has 60 questions and a strict 120-minute timer with no pause.',
      isPublished: true,
      isColdBaselineForm: true,
      nextAttemptKind: 'first_attempt',
      firstAttemptScore: null,
      practiceCount: 0,
      showReadinessWarning: false,
      readinessGaps: [],
      pastAttempts: [],
      activeAttempt: null,
      activeTutorTurn: null,
    };

    const html = renderToStaticMarkup(
      React.createElement(MockExamBriefingView, {
        initialBriefing: briefing,
      })
    );
    const text = stripHtml(html);
    expect(text).toContain('Mock exam 1');
    expect(text).not.toContain('(new for you)');
    expect(text).not.toContain('Customer support');
  });
});
