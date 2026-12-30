import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/attempts/att_fix_test/results',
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

import { MockExamResultsView } from '@/components/results/MockExamResultsView';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import type {
  AttemptResultsDTO,
  FixRoundCandidateStepDTO,
  FixRoundStepDTO,
  MockFixRoundSummaryDTO,
  ResultsItemDTO,
  TopicTestFixRoundSummaryDTO,
} from '@/lib/assessments/types';
import type { MockResultMetadataDTO, MockReviewSuggestionEventDTO } from '@/lib/mocks/types';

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

function countPrimaryButtons(html: string): number {
  return (html.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? []).length;
}

function extractMainText(html: string): string {
  const match = html.match(/<main\b[\s\S]*?<\/main>/i);
  expect(match, 'Expected <main> landmark').not.toBeNull();
  return stripHtml(match![0]);
}

function assertNoPassOrPointsPromises(text: string) {
  expect(text).not.toMatch(/\b(guarantee|promise|boost|gain|add|earn)\b.{0,30}\b(points?|pass|score)\b/i);
  expect(text).not.toMatch(/\bwill pass\b/i);
  expect(text).not.toMatch(/\bextra points\b/i);
  expect(text).not.toMatch(/\bscore higher\b/i);
}

function makeCandidateStep(
  idx: number,
  overrides: Partial<FixRoundCandidateStepDTO> = {}
): FixRoundCandidateStepDTO {
  const lessonId = overrides.lessonId ?? `topic-1-${idx + 1}-lesson-1`;
  const beatId = overrides.beatId ?? `beat_${idx + 1}`;
  return {
    lessonId,
    beatId,
    stepTitle: overrides.stepTitle ?? `Fix step title ${idx + 1}`,
    lessonTitle: overrides.lessonTitle ?? `Lesson ${idx + 1}`,
    href: overrides.href ?? `/lessons/${lessonId}?beat=${beatId}`,
    missedCount: overrides.missedCount ?? (idx === 0 ? 3 : 1),
    domainWeightPercent: overrides.domainWeightPercent ?? 20,
    curriculumOrder: overrides.curriculumOrder ?? idx,
    beatIndex: overrides.beatIndex ?? 0,
  };
}

function makeRoundStep(step: FixRoundCandidateStepDTO, reviewedAt: string | null = null): FixRoundStepDTO {
  return {
    lessonId: step.lessonId,
    beatId: step.beatId,
    stepTitle: step.stepTitle,
    lessonTitle: step.lessonTitle,
    href: step.href,
    reviewedAt,
  };
}

function makeObjectiveEvent(
  taskStatementId: string,
  accuracyPct = 50
): MockReviewSuggestionEventDTO {
  return {
    taskStatementId,
    title: `Objective ${taskStatementId}`,
    topicId: `topic-${taskStatementId.replace('.', '-')}`,
    topicTitle: `Topic ${taskStatementId}`,
    domainId: 'd1',
    correct: Math.round((accuracyPct / 100) * 4),
    total: 4,
    accuracyPct,
    action: 'raised',
  };
}

function makeMockResults(overrides: Partial<AttemptResultsDTO> = {}): AttemptResultsDTO {
  return {
    attemptId: 'att_mock_fix_1',
    learnerId: 'lrn_secret_123',
    formId: 'mock-exam-1',
    formKind: 'mock_exam',
    topicId: null,
    topicTitle: null,
    title: 'Mock exam 1',
    pinnedContentReleaseId: 'rel_secret_1',
    status: 'submitted',
    startedAt: '2026-12-28T09:00:00.000Z',
    submittedAt: '2026-12-28T10:30:00.000Z',
    gradedAt: '2026-12-28T10:30:00.000Z',
    totalItems: 60,
    answeredCount: 58,
    correctCount: 44,
    missedCount: 16,
    unansweredCount: 2,
    flaggedCount: 0,
    accuracyPct: 73.3,
    elapsedSeconds: 5400,
    defaultFilter: 'missed',
    deterministicCostLabel: 'Instant score',
    returnUrl: '/mocks/mock-exam-1',
    topicUrl: null,
    debriefUrl: '/attempts/att_mock_fix_1/debrief',
    topicBreakdown: [],
    taskStatementBreakdown: [],
    masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
    items: [],
    ...overrides,
  };
}

function makeMockMeta(overrides: Partial<MockResultMetadataDTO> = {}): MockResultMetadataDTO {
  return {
    attemptId: 'att_mock_fix_1',
    stableFormId: 'mock-exam-1',
    attemptKind: 'first_attempt',
    isFirstAttempt: true,
    isPractice: false,
    autoSubmittedOnExpiry: false,
    recordedAt: '2026-12-28T10:30:00.000Z',
    domainBreakdown: [],
    scenarioBreakdown: [],
    scenarios: [],
    itemScenarioByPosition: {},
    reviewSuggestionsRaised: [
      makeObjectiveEvent('1.1', 50),
      makeObjectiveEvent('1.2', 25),
      makeObjectiveEvent('2.1', 50),
    ],
    reviewSuggestionsCleared: [],
    ...overrides,
  };
}

function makeTopicTestItem(position: number, isCorrect = false): ResultsItemDTO {
  return {
    itemPosition: position,
    itemId: `item_tt_${position}`,
    itemRevisionId: `rel:item_tt_${position}:v1`,
    slotId: `slot_${position}`,
    domainId: 'd1',
    topicId: 'topic-1-1',
    primaryTaskStatementId: '1.1',
    selectedOptionId: isCorrect ? 'opt_a' : 'opt_b',
    selectedDisplayLetter: isCorrect ? 'A' : 'B',
    correctOptionId: 'opt_a',
    correctDisplayLetter: 'A',
    isCorrect,
    isUnanswered: false,
    flagged: false,
    stemMarkdown: `Question ${position + 1} stem`,
    options: [],
    explanationSummary: 'Summary',
    sourceRefs: [],
    teachingSteps: isCorrect
      ? []
      : [
          {
            lessonId: 'topic-1-1-lesson-1',
            lessonTitle: 'How agent loops work',
            beatId: `beat_${position + 1}`,
            beatIndex: position,
            stepNumber: position + 1,
            stepTitle: `Step ${position + 1} title`,
            href: `/lessons/topic-1-1-lesson-1?beat=beat_${position + 1}`,
          },
        ],
  };
}

function makeTopicTestResults(overrides: Partial<AttemptResultsDTO> = {}): AttemptResultsDTO {
  return {
    attemptId: 'att_tt_fix_1',
    learnerId: 'lrn_secret_456',
    formId: 'tt-1-1-end',
    formKind: 'topic_test',
    topicId: 'topic-1-1',
    topicTitle: 'How agent loops work',
    title: 'Topic test: How agent loops work',
    pinnedContentReleaseId: 'rel_secret_1',
    status: 'submitted',
    isPractice: false,
    startedAt: '2026-12-28T09:00:00.000Z',
    submittedAt: '2026-12-28T09:10:00.000Z',
    gradedAt: '2026-12-28T09:10:00.000Z',
    totalItems: 5,
    answeredCount: 5,
    correctCount: 2,
    missedCount: 3,
    unansweredCount: 0,
    flaggedCount: 0,
    accuracyPct: 40,
    elapsedSeconds: 600,
    defaultFilter: 'missed',
    deterministicCostLabel: 'Instant score',
    returnUrl: '/topics/topic-1-1/tests/tt-1-1-end',
    topicUrl: '/topics/topic-1-1',
    debriefUrl: '/attempts/att_tt_fix_1/debrief',
    topicBreakdown: [],
    taskStatementBreakdown: [],
    masteryDelta: { appliesToMastery: true, topic: null, examDomain: null },
    items: [
      makeTopicTestItem(0, false),
      makeTopicTestItem(1, false),
      makeTopicTestItem(2, false),
      makeTopicTestItem(3, true),
      makeTopicTestItem(4, true),
    ],
    ...overrides,
  };
}

describe('Slice 2 — Fix Rounds results views (MockExamResultsView & TopicTestResultsView)', () => {
  it('keeps client results components free of server-only fix-rounds imports', () => {
    const mockViewSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/results/MockExamResultsView.tsx'),
      'utf8'
    );
    const topicViewSource = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/results/TopicTestResultsView.tsx'),
      'utf8'
    );
    expect(mockViewSource).not.toMatch(/from\s+['"]@\/lib\/assessments\/fix-rounds['"]/);
    expect(topicViewSource).not.toMatch(/from\s+['"]@\/lib\/assessments\/fix-rounds['"]/);
  });

  it('MockExamResultsView first attempt with mistakes shows summary header, step rows, secondary Start button, Show all objectives toggle, and strictly one primary button', () => {
    const steps = [
      makeCandidateStep(0, {
        stepTitle: 'Stop only on end_turn',
        lessonTitle: 'Map a parcel-routing loop',
        missedCount: 3,
      }),
      makeCandidateStep(1, {
        stepTitle: 'Enforce tool caps in hooks',
        lessonTitle: 'Guard tool execution',
        missedCount: 1,
      }),
    ];
    const fixRoundSummary: MockFixRoundSummaryDTO = {
      steps,
      coveredMistakeCount: 4,
      totalMistakeCount: 6,
      round: null,
      suggestedNextAction: {
        kind: 'mock_exam',
        label: 'Open mock exam 2',
        href: '/mocks/mock-exam-2',
      },
    };

    const html = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: makeMockResults(),
        mockMeta: makeMockMeta(),
        fixRoundSummary,
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    const mainText = extractMainText(html);

    expect(countPrimaryButtons(html)).toBe(1);
    expect(html).toMatch(
      /data-testid="results-open-debrief-cta"[^>]*class="[^"]*\bbtn-primary\b[^"]*"[^>]*>Go over your mistakes<\/a>/
    );

    expect(html).toContain('data-testid="mock-results-fix-summary"');
    expect(mainText).toContain('These 2 steps are behind 4 of your 6 mistakes.');
    expect(mainText).not.toContain('Added or refreshed');

    expect(html).toContain('data-testid="mock-results-fix-step-row-0"');
    expect(html).toContain('data-testid="mock-results-fix-step-row-1"');
    expect(mainText).toContain('Stop only on end_turn');
    expect(mainText).toContain('Map a parcel-routing loop');
    expect(mainText).toContain('3 questions missed');
    expect(mainText).toContain('1 question missed');
    expect(html).toMatch(/class="text-note font-medium tabular-nums text-bad">3 questions missed<\/span>/);
    expect(html).toMatch(/class="text-note font-medium tabular-nums text-bad">1 question missed<\/span>/);
    expect(html).toContain(`href="${steps[0].href}"`);
    expect(html).toContain('data-testid="mock-results-open-step-0"');
    expect(html).toContain('Open Step');

    expect(html).toMatch(
      /<button[^>]*data-testid="mock-results-fix-round-cta"[^>]*class="btn-secondary"[^>]*>Start with the first one<\/button>/
    );
    expect(html).toMatch(
      /<button[^>]*aria-expanded="false"[^>]*data-testid="mock-results-toggle-all-objectives"[^>]*class="[^"]*\bbtn-quiet\b[^"]*"[^>]*>Show all objectives<\/button>/
    );
    expect(html).not.toContain('data-testid="mock-results-all-objectives-list"');

    expect(mainText).not.toContain('lrn_secret_123');
    expect(mainText).not.toContain('rel_secret_1');
    expect(mainText).not.toContain('att_mock_fix_1');
    assertNoPassOrPointsPromises(mainText);
  });

  it('MockExamResultsView handles single-step headers (single mistake & multiple mistakes)', () => {
    const oneStep = [makeCandidateStep(0, { missedCount: 1 })];
    const htmlOneMistake = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: makeMockResults({ missedCount: 1 }),
        mockMeta: makeMockMeta(),
        fixRoundSummary: {
          steps: oneStep,
          coveredMistakeCount: 1,
          totalMistakeCount: 1,
          round: null,
          suggestedNextAction: {
            kind: 'mock_exam',
            label: 'Open mock exam 2',
            href: '/mocks/mock-exam-2',
          },
        },
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    expect(extractMainText(htmlOneMistake)).toContain('This step is behind your mistake.');

    const htmlMultiMistake = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: makeMockResults({ missedCount: 4 }),
        mockMeta: makeMockMeta(),
        fixRoundSummary: {
          steps: [makeCandidateStep(0, { missedCount: 3 })],
          coveredMistakeCount: 3,
          totalMistakeCount: 4,
          round: null,
          suggestedNextAction: {
            kind: 'mock_exam',
            label: 'Open mock exam 2',
            href: '/mocks/mock-exam-2',
          },
        },
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    expect(extractMainText(htmlMultiMistake)).toContain(
      'This step is behind 3 of your 4 mistakes.'
    );
  });

  it('MockExamResultsView open round turns the secondary button into Go on linking to the current fix Step', () => {
    const steps = [
      makeCandidateStep(0, { stepTitle: 'First fix' }),
      makeCandidateStep(1, { stepTitle: 'Second fix', href: '/lessons/topic-1-2-lesson-1?beat=beat_2' }),
    ];
    const html = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: makeMockResults(),
        mockMeta: makeMockMeta(),
        fixRoundSummary: {
          steps,
          coveredMistakeCount: 4,
          totalMistakeCount: 5,
          round: {
            roundId: 'frnd_open_1',
            status: 'open',
            currentIndex: 1,
            totalSteps: 2,
            currentStep: makeRoundStep(steps[1]),
            steps: [makeRoundStep(steps[0], '2026-12-28T11:00:00.000Z'), makeRoundStep(steps[1])],
          },
          suggestedNextAction: {
            kind: 'mock_exam',
            label: 'Open mock exam 2',
            href: '/mocks/mock-exam-2',
          },
        },
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    const mainText = extractMainText(html);

    expect(countPrimaryButtons(html)).toBe(1);
    expect(html).toMatch(
      /href="\/lessons\/topic-1-2-lesson-1\?beat=beat_2"[^>]*data-testid="mock-results-fix-round-cta"[^>]*class="btn-secondary"[^>]*>Go on<\/a>/
    );
    expect(mainText).not.toContain('frnd_open_1');
    assertNoPassOrPointsPromises(mainText);
  });

  it('MockExamResultsView completed round shows exact reviewed header without period and links secondary button to next mock or course', () => {
    const steps = Array.from({ length: 8 }, (_, idx) => makeCandidateStep(idx));
    const htmlNextMock = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: makeMockResults(),
        mockMeta: makeMockMeta({
          reviewSuggestionsRaised: Array.from({ length: 10 }, (_, idx) =>
            makeObjectiveEvent(`1.${idx + 1}`, 50)
          ),
        }),
        fixRoundSummary: {
          steps,
          coveredMistakeCount: 12,
          totalMistakeCount: 16,
          round: {
            roundId: 'frnd_done_8',
            status: 'completed',
            currentIndex: 7,
            totalSteps: 8,
            currentStep: null,
            steps: steps.map((s) => makeRoundStep(s, '2026-12-28T11:00:00.000Z')),
          },
          suggestedNextAction: {
            kind: 'mock_exam',
            label: 'Open mock exam 2',
            href: '/mocks/mock-exam-2',
          },
        },
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );

    expect(countPrimaryButtons(htmlNextMock)).toBe(1);
    expect(htmlNextMock).toMatch(
      /data-testid="mock-results-fix-summary"[^>]*>8 of 8 steps reviewed<\/p>/
    );
    expect(htmlNextMock).not.toContain('8 of 8 steps reviewed.');
    expect(htmlNextMock).toMatch(
      /href="\/mocks\/mock-exam-2"[^>]*data-testid="mock-results-fix-round-cta"[^>]*class="btn-secondary"[^>]*>Open mock exam 2<\/a>/
    );
    expect(htmlNextMock.match(/data-testid="mock-results-fix-step-row-\d+"/g)).toHaveLength(8);
    assertNoPassOrPointsPromises(extractMainText(htmlNextMock));

    const singleStep = [makeCandidateStep(0)];
    const htmlCourse = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: makeMockResults(),
        mockMeta: makeMockMeta(),
        fixRoundSummary: {
          steps: singleStep,
          coveredMistakeCount: 1,
          totalMistakeCount: 1,
          round: {
            roundId: 'frnd_done_1',
            status: 'completed',
            currentIndex: 0,
            totalSteps: 1,
            currentStep: null,
            steps: [makeRoundStep(singleStep[0], '2026-12-28T11:00:00.000Z')],
          },
          suggestedNextAction: {
            kind: 'course',
            label: 'Back to course',
            href: '/course',
          },
        },
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    expect(htmlCourse).toMatch(
      /data-testid="mock-results-fix-summary"[^>]*>1 of 1 step reviewed<\/p>/
    );
    expect(htmlCourse).not.toContain('1 of 1 step reviewed.');
    expect(htmlCourse).toMatch(
      /href="\/course"[^>]*data-testid="mock-results-fix-round-cta"[^>]*class="btn-secondary"[^>]*>Back to course<\/a>/
    );
  });

  it('MockExamResultsView practice retake, 0 weak objectives, and omitted summary preserve existing copy with no fix list or button', () => {
    const practiceHtml = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: makeMockResults({ isPractice: true }),
        mockMeta: makeMockMeta({
          attemptKind: 'practice',
          isFirstAttempt: false,
          isPractice: true,
        }),
        fixRoundSummary: {
          steps: [makeCandidateStep(0)],
          coveredMistakeCount: 1,
          totalMistakeCount: 1,
          round: null,
          suggestedNextAction: { kind: 'course', label: 'Back to course', href: '/course' },
        },
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    expect(practiceHtml).toContain('data-testid="mock-results-practice-no-flags"');
    expect(practiceHtml).not.toContain('data-testid="mock-results-fix-summary"');
    expect(practiceHtml).not.toContain('data-testid="mock-results-fix-round-cta"');
    expect(practiceHtml).not.toContain('data-testid="mock-results-fix-step-row-0"');

    const zeroWeakHtml = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: makeMockResults({ missedCount: 0, accuracyPct: 100 }),
        mockMeta: makeMockMeta({
          reviewSuggestionsRaised: [],
          reviewSuggestionsCleared: [],
        }),
        fixRoundSummary: null,
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    expect(zeroWeakHtml).toContain('data-testid="mock-results-no-flags-raised"');
    expect(zeroWeakHtml).not.toContain('data-testid="mock-results-fix-summary"');
    expect(zeroWeakHtml).not.toContain('data-testid="mock-results-fix-round-cta"');

    const legacyFallbackHtml = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: makeMockResults(),
        mockMeta: makeMockMeta(),
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    expect(extractMainText(legacyFallbackHtml)).toContain('Added or refreshed (3 exam objectives below 80%)');
    expect(legacyFallbackHtml).toContain('data-testid="raised-flag-1.1"');
    expect(legacyFallbackHtml).not.toContain('data-testid="mock-results-fix-round-cta"');
  });

  it('TopicTestResultsView handles eligible not started, open round, completed round (plural & singular), and ineligible/practice unchanged', () => {
    const steps = [
      makeCandidateStep(0, { stepTitle: 'First missed step', href: '/lessons/topic-1-1-lesson-1?beat=beat_1' }),
      makeCandidateStep(1, { stepTitle: 'Second missed step', href: '/lessons/topic-1-1-lesson-1?beat=beat_2' }),
      makeCandidateStep(2, { stepTitle: 'Third missed step', href: '/lessons/topic-1-1-lesson-1?beat=beat_3' }),
    ];
    const results = makeTopicTestResults();

    // Eligible, not started
    const notStartedSummary: TopicTestFixRoundSummaryDTO = {
      eligible: true,
      steps,
      round: null,
    };
    const notStartedHtml = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results,
        fixRoundSummary: notStartedSummary,
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    const notStartedText = extractMainText(notStartedHtml);
    expect(countPrimaryButtons(notStartedHtml)).toBe(1);
    expect(notStartedText).toContain(
      'Your score, how your progress changed, and why each option is right or wrong. Lessons and the Tutor are available again.'
    );
    expect(notStartedHtml).toMatch(
      /<a[^>]*href="\/lessons\/topic-1-1-lesson-1\?beat=beat_1"[^>]*data-testid="results-review-first-step-cta"[^>]*class="btn-primary btn-lg[^"]*"[^>]*>Review this: First missed step<\/a>/
    );
    expect(notStartedHtml).not.toContain('mock-results-fix-step-row-');
    expect(notStartedHtml).not.toContain('results-fix-round-error');
    assertNoPassOrPointsPromises(notStartedText);

    // Open round: primary button updates to current fix Step title & href
    const openHtml = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results,
        fixRoundSummary: {
          eligible: true,
          steps,
          round: {
            roundId: 'frnd_tt_open',
            status: 'open',
            currentIndex: 1,
            totalSteps: 3,
            currentStep: makeRoundStep(steps[1]),
            steps: [
              makeRoundStep(steps[0], '2026-12-28T10:00:00.000Z'),
              makeRoundStep(steps[1]),
              makeRoundStep(steps[2]),
            ],
          },
        },
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    expect(openHtml).toMatch(
      /<a[^>]*href="\/lessons\/topic-1-1-lesson-1\?beat=beat_2"[^>]*data-testid="results-review-first-step-cta"[^>]*class="btn-primary btn-lg[^"]*"[^>]*>Review this: Second missed step<\/a>/
    );
    expect(extractMainText(openHtml)).not.toContain('frnd_tt_open');

    // Completed round (3 steps): last sentence becomes "3 of 3 steps reviewed." and button links to first step
    const completedHtml = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results,
        fixRoundSummary: {
          eligible: true,
          steps,
          round: {
            roundId: 'frnd_tt_done',
            status: 'completed',
            currentIndex: 2,
            totalSteps: 3,
            currentStep: null,
            steps: steps.map((s) => makeRoundStep(s, '2026-12-28T10:00:00.000Z')),
          },
        },
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    const completedText = extractMainText(completedHtml);
    expect(completedText).toContain(
      'Your score, how your progress changed, and why each option is right or wrong. 3 of 3 steps reviewed.'
    );
    expect(completedText).not.toContain('Lessons and the Tutor are available again.');
    expect(completedHtml).toMatch(
      /<a[^>]*href="\/lessons\/topic-1-1-lesson-1\?beat=beat_1"[^>]*data-testid="results-review-first-step-cta"[^>]*class="btn-primary btn-lg[^"]*"[^>]*>Review this: First missed step<\/a>/
    );
    assertNoPassOrPointsPromises(completedText);

    // Completed round (1 step): singular "1 of 1 step reviewed."
    const completedSingleHtml = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results,
        fixRoundSummary: {
          eligible: true,
          steps: [steps[0]],
          round: {
            roundId: 'frnd_tt_done_1',
            status: 'completed',
            currentIndex: 0,
            totalSteps: 1,
            currentStep: null,
            steps: [makeRoundStep(steps[0], '2026-12-28T10:00:00.000Z')],
          },
        },
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    expect(extractMainText(completedSingleHtml)).toContain(
      'Your score, how your progress changed, and why each option is right or wrong. 1 of 1 step reviewed.'
    );

    // Practice retake stays unchanged even if a completed round were passed
    const practiceHtml = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results: makeTopicTestResults({ isPractice: true }),
        fixRoundSummary: { eligible: false, steps: [], round: null },
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    const practiceText = extractMainText(practiceHtml);
    expect(practiceText).toContain(
      'Your score, and why each option is right or wrong. Lessons and the Tutor are available again.'
    );
    expect(practiceText).not.toContain('steps reviewed.');

    // Ineligible (>=80%) stays unchanged
    const passingHtml = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results: makeTopicTestResults({ accuracyPct: 80, correctCount: 4, missedCount: 1 }),
        fixRoundSummary: { eligible: false, steps: [], round: null },
        learnerEmail: 'learner@example.com',
        hasExistingDebrief: false,
      })
    );
    expect(passingHtml).not.toContain('data-testid="results-review-first-step-cta"');
    expect(extractMainText(passingHtml)).toContain(
      'Your score, how your progress changed, and why each option is right or wrong. Lessons and the Tutor are available again.'
    );
  });
});
