import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/course/overview',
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

import { TopicTestBriefingView } from '@/components/assessments/TopicTestBriefingView';
import { CourseOverviewView } from '@/components/course/CourseOverviewView';
import { TopicDetailView } from '@/components/course/TopicDetailView';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import {
  buildDebriefImmutableSystemPrompt,
  buildLessonImmutableSystemPrompt,
} from '@/lib/ai/compaction';
import type { AssessmentBriefingDTO, AttemptResultsDTO } from '@/lib/assessments/types';
import type { TopicDetailDTO } from '@/lib/course/home-service';
import type { DebriefSummaryDTO } from '@/lib/debrief/types';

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

function makeBaseResults(overrides: Partial<AttemptResultsDTO> = {}): AttemptResultsDTO {
  return {
    attemptId: 'att_148_res',
    learnerId: 'lrn_1',
    formId: 'tt-1-1-end',
    formKind: 'topic_test',
    topicId: 'topic-1-1',
    topicTitle: 'How agents loop',
    title: 'Topic test: How agents loop',
    pinnedContentReleaseId: 'rel_1',
    status: 'submitted',
    isPractice: false,
    startedAt: '2026-06-15T14:00:00.000Z',
    submittedAt: '2026-06-15T14:04:15.000Z',
    gradedAt: '2026-06-15T14:04:15.000Z',
    totalItems: 5,
    answeredCount: 5,
    correctCount: 5,
    missedCount: 0,
    unansweredCount: 0,
    flaggedCount: 0,
    accuracyPct: 100,
    elapsedSeconds: 255,
    defaultFilter: 'all',
    deterministicCostLabel: 'Instant score',
    returnUrl: '/topics/topic-1-1/tests/tt-1-1-end',
    topicUrl: '/topics/topic-1-1',
    debriefUrl: '/attempts/att_148_res/debrief',
    topicBreakdown: [],
    taskStatementBreakdown: [],
    masteryDelta: {
      appliesToMastery: true,
      topic: {
        id: 'topic-1-1',
        title: 'How agents loop',
        before: {
          band: 'not_started',
          bandLabel: 'Not started',
          accuracyPct: null,
          coveredSlots: 0,
          requiredSlots: 5,
          correctSlots: 0,
        },
        after: {
          band: 'mastered',
          bandLabel: 'Mastered',
          accuracyPct: 100,
          coveredSlots: 5,
          requiredSlots: 5,
          correctSlots: 5,
        },
        bandChanged: true,
        accuracyChanged: true,
      },
      examDomain: null,
    },
    items: [],
    ...overrides,
  };
}

describe('Ticket #148 — UI copy, tags, About the exam, ADR-0003, and Tutor scoring rules', () => {
  it('TopicTestResultsView renders Practice tag after date, omits Instant score metadata badge, uses exact practice subtitle, and omits Progress update for practice runs only', () => {
    const practiceHtml = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results: makeBaseResults({
          isPractice: true,
          masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
        }),
        learnerEmail: 'learner@example.com',
      })
    );
    const practiceText = stripHtml(practiceHtml);

    expect(practiceHtml).toContain('data-testid="results-practice-badge"');
    expect(practiceHtml).not.toContain('data-testid="results-deterministic-badge"');
    expect(practiceText).not.toContain('Instant score');
    const dateIdx = practiceText.indexOf('Submitted ·');
    const practiceIdx = practiceText.indexOf('Practice', dateIdx);
    expect(dateIdx).toBeGreaterThan(-1);
    expect(practiceIdx).toBeGreaterThan(dateIdx);

    expect(practiceText).toContain(
      'Your score, and why each option is right or wrong. Lessons and the Tutor are available again.'
    );
    expect(practiceText).not.toContain('how your progress changed');
    expect(practiceHtml).not.toContain('data-testid="results-mastery-delta"');
    expect(practiceText).not.toContain('Progress update');

    // Counting run keeps counting subtitle, has Progress update, and has NO Practice tag
    const countingHtml = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results: makeBaseResults({ isPractice: false }),
        learnerEmail: 'learner@example.com',
      })
    );
    const countingText = stripHtml(countingHtml);
    expect(countingHtml).not.toContain('data-testid="results-practice-badge"');
    expect(countingText).toContain(
      'Your score, how your progress changed, and why each option is right or wrong. Lessons and the Tutor are available again.'
    );
    expect(countingHtml).toContain('data-testid="results-mastery-delta"');
  });

  it('TopicTestBriefingView tags ONLY practice runs in Past attempts at the end of the date line', () => {
    const briefing: AssessmentBriefingDTO = {
      formId: 'tt-1-1-end',
      stableFormId: 'tt-1-1-end',
      formKind: 'topic_test',
      formRole: 'end_of_topic',
      topicId: 'topic-1-1',
      topicTitle: 'How agents loop',
      title: 'Topic test',
      description: 'End test',
      questionCount: 5,
      timeLimitMinutes: null,
      timingPolicy: 'untimed',
      unassistedPolicySummary: 'This topic test has 5 multiple-choice questions with no time limit.',
      lastEndedAt: '2026-06-15T14:14:15.000Z',
      serverNow: '2026-06-15T14:20:00.000Z',
      pastAttempts: [
        {
          attemptId: 'att_practice_1',
          status: 'submitted',
          isPractice: true,
          startedAt: '2026-06-15T14:10:00.000Z',
          submittedAt: '2026-06-15T14:14:15.000Z',
          answeredCount: 5,
          questionCount: 5,
          correctCount: 5,
          accuracyPct: 100,
          elapsedSeconds: 255,
          resultsUrl: '/attempts/att_practice_1/results',
        },
        {
          attemptId: 'att_counting_1',
          status: 'submitted',
          isPractice: false,
          startedAt: '2026-06-15T14:00:00.000Z',
          submittedAt: '2026-06-15T14:04:15.000Z',
          answeredCount: 5,
          questionCount: 5,
          correctCount: 5,
          accuracyPct: 100,
          elapsedSeconds: 255,
          resultsUrl: '/attempts/att_counting_1/results',
        },
      ],
      activeAttempt: null,
      activeTutorTurn: null,
    };

    const html = renderToStaticMarkup(
      React.createElement(TopicTestBriefingView, {
        initialBriefing: briefing,
        topicId: 'topic-1-1',
      })
    );
    expect(html).toContain('data-testid="briefing-practice-tag-att_practice_1"');
    expect(html).not.toContain('data-testid="briefing-practice-tag-att_counting_1"');
  });

  it('TopicDetailView tags ONLY practice runs in Your results at the end of the date line', () => {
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
        topicId: 'topic-1-1',
        title: 'How agents loop',
        summary: 'Summary',
        displayOrder: 1,
        taskStatementIds: ['1.1'],
        unlocked: true,
      },
      mastery: {
        band: 'mastered',
        bandLabel: 'Mastered',
        accuracyPct: 100,
        coveredSlots: 5,
        requiredSlots: 5,
        correctSlots: 5,
      },
      openReviewFlags: [],
      taskStatements: [],
      progressSummary: {
        totalLessons: 1,
        completedLessons: 1,
        inProgressLessons: 0,
        notStartedLessons: 0,
      },
      primaryAction: {
        kind: 'retake_topic_test',
        ctaLabel: 'Retake topic test',
        ctaHref: '/topics/topic-1-1/tests/tt-1-1-end',
        description: 'Retake topic test',
        lessonId: null,
        attemptId: null,
        formId: 'tt-1-1-end',
      },
      lessons: [],
      topicTests: [
        {
          formId: 'tt-1-1-end',
          stableFormId: 'tt-1-1-end',
          title: 'Topic test',
          slug: 'tt-1-1-end',
          formRole: 'end_of_topic',
          displayOrder: 1,
          itemCount: 5,
          description: '',
          timingPolicy: 'untimed',
          assistancePolicy: 'unassisted',
          href: '/topics/topic-1-1/tests/tt-1-1-end',
          unlocked: true,
          completed: true,
          latestAccuracyPct: 100,
        },
      ],
      pastAttempts: [
        {
          attemptId: 'att_practice_1',
          formId: 'tt-1-1-end',
          formTitle: 'Topic test',
          status: 'submitted',
          isPractice: true,
          submittedAt: '2026-06-15T14:14:15.000Z',
          correctCount: 5,
          totalItems: 5,
          unansweredCount: 0,
          accuracyPct: 100,
          elapsedSeconds: 255,
          resultsUrl: '/attempts/att_practice_1/results',
          hasDebriefSession: false,
          debriefUrl: '/attempts/att_practice_1/debrief',
        },
        {
          attemptId: 'att_counting_1',
          formId: 'tt-1-1-end',
          formTitle: 'Topic test',
          status: 'submitted',
          isPractice: false,
          submittedAt: '2026-06-15T14:04:15.000Z',
          correctCount: 5,
          totalItems: 5,
          unansweredCount: 0,
          accuracyPct: 100,
          elapsedSeconds: 255,
          resultsUrl: '/attempts/att_counting_1/results',
          hasDebriefSession: false,
          debriefUrl: '/attempts/att_counting_1/debrief',
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(TopicDetailView, { detail, learnerEmail: 'learner@example.com' })
    );
    expect(html).toContain('data-testid="topic-practice-tag-att_practice_1"');
    expect(html).not.toContain('data-testid="topic-practice-tag-att_counting_1"');
  });

  it('CourseOverviewView includes the exact same-day practice sentence under Introclaude 80% target on topic tests', () => {
    const html = renderToStaticMarkup(
      React.createElement(CourseOverviewView, { isAuthenticated: false, learnerEmail: null })
    );
    const text = stripHtml(html);
    expect(text).toContain(
      "If you take a topic test again on the same day, that run is practice and doesn't change your status."
    );
  });

  it('docs/adr/0003 documents the same-day Topic Test practice rule', () => {
    const adr = fs.readFileSync(
      path.resolve(process.cwd(), 'docs/adr/0003-topic-test-mastery-and-separate-mock-scoring.md'),
      'utf8'
    );
    expect(adr).toMatch(/same-day|same calendar date/i);
    expect(adr).toMatch(/practice/i);
    expect(adr).toMatch(/abandoned/i);
  });

  it('Tutor Lesson and Debrief system prompts include the same-day Topic Test practice rule when asked how scoring works', () => {
    const lessonPrompt = buildLessonImmutableSystemPrompt({
      lesson: {
        contentReleaseId: 'rel_1',
        lessonId: 'topic-1-1-lesson-1',
        topicId: 'topic-1-1',
        title: 'How agents loop',
        slug: 'how-agents-loop',
        displayOrder: 1,
        isLab: false,
        contentSha256: 'sha_test_1',
        sourceRefs: [],
        blueprint: {},
        widgetAssets: [],
        nextStep: null,
      },
      beats: [],
      preloadedCitations: [],
      outOfScopeRules: [],
    });

    expect(lessonPrompt).toMatch(/same day/i);
    expect(lessonPrompt).toMatch(/practice/i);
    expect(lessonPrompt).toMatch(/status/i);

    const baseSummary: DebriefSummaryDTO = {
      attemptId: 'att_1',
      formId: 'tt-1-1-end',
      formKind: 'topic_test',
      formTitle: 'Topic test: How agents loop',
      topicId: 'topic-1-1',
      topicTitle: 'How agents loop',
      pinnedContentReleaseId: 'rel_1',
      status: 'submitted',
      isPractice: true,
      submittedAt: '2026-06-15T14:14:15.000Z',
      gradedAt: '2026-06-15T14:14:15.000Z',
      overallScore: {
        accuracyPct: 100,
        correctCount: 5,
        totalItems: 5,
        missedCount: 0,
        unansweredCount: 0,
        flaggedCount: 0,
        elapsedSeconds: 255,
        isPerfectScore: true,
      },
      masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
      topicBreakdown: [],
      taskStatementBreakdown: [],
      itemChips: [],
      recommendedLessons: [],
      recommendedSteps: [],
      resultsUrl: '/attempts/att_1/results',
      topicUrl: '/topics/topic-1-1',
      ungradedDrillsNote: 'Extra practice — does not change your progress',
      serverBuiltNotice: 'Built from your submitted attempt',
    };

    const topicDebriefPrompt = buildDebriefImmutableSystemPrompt({
      debriefSummary: baseSummary,
      preloadedItems: [],
      triageSummaryLines: [],
      preloadedCitations: [],
      outOfScopeRules: [],
    });
    expect(topicDebriefPrompt).toMatch(/same day/i);
    expect(topicDebriefPrompt).toMatch(/practice/i);

    const mockDebriefPrompt = buildDebriefImmutableSystemPrompt({
      debriefSummary: {
        ...baseSummary,
        formId: 'mock-exam-1',
        formKind: 'mock_exam',
        formTitle: 'Mock exam 1',
        topicId: null,
        topicTitle: null,
        isPractice: false,
      },
      preloadedItems: [],
      triageSummaryLines: [],
      preloadedCitations: [],
      outOfScopeRules: [],
    });
    expect(mockDebriefPrompt).toMatch(/same day/i);
    expect(mockDebriefPrompt).toMatch(/Topic test/i);
  });
});
