import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/mocks/mock-exam-2',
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
import { MockExamResultsView } from '@/components/results/MockExamResultsView';
import type { AttemptResultsDTO } from '@/lib/assessments/types';
import {
  ANTHROPIC_CERTIFICATION_LINKS,
  CPN_AND_PEARSON_VUE_LOGISTICS,
} from '@/lib/course/blueprint';
import type { MockExamBriefingDTO, MockResultMetadataDTO } from '@/lib/mocks/types';

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeMockBriefing(gapCount: number, showWarning = true): MockExamBriefingDTO {
  return {
    formId: 'mock-exam-2',
    stableFormId: 'mock-exam-2',
    title: 'Mock exam 2',
    displayOrder: 2,
    description: 'Full-length timed mock exam.',
    questionCount: 60,
    scenarioCount: 4,
    timeLimitSeconds: 7200,
    timeLimitMinutes: 120,
    timingPolicy: 'timed',
    isPublished: true,
    isColdBaselineForm: false,
    nextAttemptKind: 'first_attempt',
    unassistedPolicySummary:
      'This mock exam has 60 questions and a strict 120-minute timer with no pause. The Tutor is off until you finish, and answers stay hidden until you submit.',
    activeAttempt: null,
    activeTutorTurn: null,
    firstAttemptScore: null,
    practiceCount: 0,
    showReadinessWarning: showWarning && gapCount > 0,
    readinessGaps: Array.from({ length: gapCount }, (_, idx) => ({
      id: `gap_${idx + 1}`,
      kind: 'domain_below_mastered' as const,
      domainId: 'd1',
      topicId: `topic-1-${idx + 1}`,
      taskStatementId: null,
      label: `Topic ${idx + 1}`,
      detail: 'Needs review (50%)',
      href: `/topics/topic-1-${idx + 1}`,
    })),
    pastAttempts: [],
    serverNow: '2026-12-27T12:00:00.000Z',
  };
}

function makeMockResults(): { results: AttemptResultsDTO; mockMeta: MockResultMetadataDTO } {
  const results: AttemptResultsDTO = {
    attemptId: 'att_mock_1',
    learnerId: 'lrn_1',
    formId: 'mock-exam-1',
    formKind: 'mock_exam',
    topicId: null,
    topicTitle: null,
    title: 'Mock exam 1',
    pinnedContentReleaseId: 'rel_1',
    status: 'submitted',
    startedAt: '2026-12-27T10:00:00.000Z',
    submittedAt: '2026-12-27T11:30:00.000Z',
    gradedAt: '2026-12-27T11:30:00.000Z',
    totalItems: 4,
    answeredCount: 4,
    correctCount: 3,
    missedCount: 1,
    unansweredCount: 0,
    flaggedCount: 0,
    accuracyPct: 75,
    elapsedSeconds: 5400,
    defaultFilter: 'missed',
    deterministicCostLabel: 'Instant score',
    returnUrl: '/mocks/mock-exam-1',
    topicUrl: null,
    debriefUrl: '/attempts/att_mock_1/debrief',
    topicBreakdown: [],
    taskStatementBreakdown: [],
    masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
    items: [],
  };
  const mockMeta: MockResultMetadataDTO = {
    attemptId: 'att_mock_1',
    stableFormId: 'mock-exam-1',
    attemptKind: 'first_attempt',
    isFirstAttempt: true,
    isPractice: false,
    autoSubmittedOnExpiry: false,
    recordedAt: '2026-12-27T11:30:00.000Z',
    domainBreakdown: [],
    scenarioBreakdown: [],
    scenarios: [],
    itemScenarioByPosition: {},
    reviewSuggestionsRaised: [],
    reviewSuggestionsCleared: [],
  };
  return { results, mockMeta };
}

describe('Issue #152 Parts 5, 7 & 8 — Mock results pass-mark note, Mock start readiness accordion, About the exam official facts', () => {
  it('Part 5: MockExamResultsView renders exact pass-mark disclaimer 12px below score box and above buttons', () => {
    const { results, mockMeta } = makeMockResults();
    const html = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results,
        mockMeta,
        learnerEmail: 'a@b.com',
      })
    );
    const text = stripHtml(html);

    const exactText =
      "This is practice, not a prediction. The real exam needs 720 on a scale of 100 to 1,000. Anthropic doesn't say how many right answers that is. Aim for 80% here.";
    expect(text).toContain(exactText);

    const scoreBoxEnd = html.indexOf('</dl>');
    const noteIdx = html.indexOf('data-testid="mock-results-pass-mark-note"');
    const actionRowIdx = html.indexOf('class="action-row mt-7"');
    expect(scoreBoxEnd).toBeGreaterThan(0);
    expect(noteIdx).toBeGreaterThan(scoreBoxEnd);
    expect(actionRowIdx).toBeGreaterThan(noteIdx);

    // 12px below box (`mt-3`), grey style matching line under "Breakdown by exam area" (`text-note text-ink-faint`), full width (no max-w)
    expect(html).toMatch(
      /data-testid="mock-results-pass-mark-note"[^>]*class="mt-3 text-note text-ink-faint"/
    );
  });

  it('Part 7: MockExamBriefingView with readiness note places Start Mock exam 2 + Back right after exam facts, removes "Start anyway", and puts closed accordion row below (plural & singular)', () => {
    const htmlPlural = renderToStaticMarkup(
      React.createElement(MockExamBriefingView, {
        initialBriefing: makeMockBriefing(35, true),
      })
    );
    const textPlural = stripHtml(htmlPlural);

    // "Start anyway" is gone; "Start Mock exam 2" and "Back to mock exams" sit BEFORE the readiness accordion
    expect(textPlural).not.toContain('Start anyway');
    expect(htmlPlural).not.toContain('mock-start-anyway-button');
    expect(htmlPlural).toContain('data-testid="start-mock-button"');
    expect(textPlural).toContain('Start Mock exam 2');
    expect(textPlural).toContain('Back to mock exams');

    const policyEndIdx = htmlPlural.indexOf('</dl>');
    const startBtnIdx = htmlPlural.indexOf('data-testid="start-mock-button"');
    const readinessIdx = htmlPlural.indexOf('data-testid="mock-readiness-warning"');
    expect(startBtnIdx).toBeGreaterThan(policyEndIdx);
    expect(readinessIdx).toBeGreaterThan(startBtnIdx);

    // Closed <details> row in About-the-exam row style (`group panel overflow-hidden`, no `open` attribute)
    expect(htmlPlural).toMatch(
      /<details[^>]*class="[^"]*group panel overflow-hidden[^"]*"[^>]*data-testid="mock-readiness-warning"|<details[^>]*data-testid="mock-readiness-warning"[^>]*class="[^"]*group panel overflow-hidden[^"]*"/
    );
    const detailsTag = htmlPlural.match(/<details[^>]*data-testid="mock-readiness-warning"[^>]*>/)?.[0] ?? '';
    expect(detailsTag).not.toMatch(/\bopen(?:=|\s|>)/i);
    expect(textPlural).toContain('Readiness note: 35 things to review first');
    expect(htmlPlural).toContain('data-testid="mock-readiness-gaps-list"');

    // Singular count: "1 thing"
    const htmlSingular = renderToStaticMarkup(
      React.createElement(MockExamBriefingView, {
        initialBriefing: makeMockBriefing(1, true),
      })
    );
    expect(stripHtml(htmlSingular)).toContain('Readiness note: 1 thing to review first');
  });

  it('Part 8: About the exam adds the 3 verified official facts at the end of Pearson VUE delivery and puts "Checked on [date]" on the same line after the last link', () => {
    const details = CPN_AND_PEARSON_VUE_LOGISTICS.pearsonVueDelivery.details;
    expect(details).toContain('English and Japanese');
    expect(details).toContain('closed book');
    expect(details).toContain('no notes');
    expect(details).toContain('English is your second language');
    expect(details).toContain('3 to 5 business days');
    // Must NEVER invent an unstated minute amount!
    expect(details).not.toMatch(/\b30\s*min/i);

    const html = renderToStaticMarkup(
      React.createElement(CourseOverviewView, {
        isAuthenticated: false,
        learnerEmail: null,
      })
    );
    const text = stripHtml(html);

    expect(text).toContain('English and Japanese');
    expect(text).toContain('closed book');
    expect(text).toContain('Checked on December 27, 2026');

    // "Checked on [date]" stands on the same line (inside the same div) after the last official link
    const lastLink = ANTHROPIC_CERTIFICATION_LINKS[ANTHROPIC_CERTIFICATION_LINKS.length - 1];
    const linksLineMatch = html.match(
      /Official Anthropic &amp; Pearson VUE pages:[\s\S]*?<\/div>/
    );
    expect(linksLineMatch).not.toBeNull();
    const linksLineHtml = linksLineMatch![0];
    const lastLinkIdx = linksLineHtml.indexOf(lastLink.label);
    const checkedOnIdx = linksLineHtml.indexOf('Checked on December 27, 2026');
    expect(lastLinkIdx).toBeGreaterThan(0);
    expect(checkedOnIdx).toBeGreaterThan(lastLinkIdx);
  });
});
