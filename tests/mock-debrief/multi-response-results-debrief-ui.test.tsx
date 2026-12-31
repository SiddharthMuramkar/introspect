import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  basicCatalog,
  Catalog,
  ComponentContext,
  MessageProcessor,
  type ComponentApi,
  type ProcessableMessage,
} from '@a2ui/web_core/v1_0';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/attempts/att_multi_ui/results',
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

import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { DebriefSummaryView } from '@/components/a2ui/widgets/DebriefSummary';
import { FocusedItemPicks } from '@/components/debrief/FocusedItemPicks';
import {
  buildDebriefItemChipPrompt,
  buildFocusedPrompt,
} from '@/components/debrief/debrief-client';
import {
  MockExamResultsView,
  computeMockResultsExpiredUnsavedSentence,
} from '@/components/results/MockExamResultsView';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import { compileDebriefSummarySurface } from '@/lib/a2ui/server-compiler';
import { writeAttemptExpiredUnsavedAnswers } from '@/lib/assessments/offline-buffer';
import type {
  AttemptResultsDTO,
  DisplayLetter,
  ResultsItemDTO,
  ResultsOptionDTO,
} from '@/lib/assessments/types';
import { reprojectDebriefSummarySurface } from '@/lib/debrief/service';
import type {
  DebriefPreloadedItemDTO,
  DebriefSummaryDTO,
  DebriefSummaryItemChipDTO,
} from '@/lib/debrief/types';
import { LOOK_LOCK_SCREENSHOT_NAMES } from '@/lib/look-lock/manifest';
import type { MockResultMetadataDTO } from '@/lib/mocks/types';

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractElementHtmlByTestId(html: string, testId: string): string {
  const escaped = testId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const openRe = new RegExp(`<([a-z0-9]+)\\b[^>]*data-testid="${escaped}"[^>]*>`, 'i');
  const match = openRe.exec(html);
  if (!match || match.index === undefined) {
    throw new Error(`Could not find element with data-testid="${testId}"`);
  }
  const tagName = match[1];
  const tagTokenRe = new RegExp(`<(\\/?)${tagName}\\b[^>]*>`, 'gi');
  tagTokenRe.lastIndex = match.index;
  let depth = 0;
  let token: RegExpExecArray | null;
  while ((token = tagTokenRe.exec(html)) !== null) {
    if (token[1] === '/') {
      depth -= 1;
      if (depth === 0) {
        return html.slice(match.index, token.index + token[0].length);
      }
    } else if (!token[0].endsWith('/>')) {
      depth += 1;
    }
  }
  throw new Error(`Unclosed <${tagName}> for data-testid="${testId}"`);
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? (store.get(key) ?? null) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function makeOptions(params: {
  selectedLetters: readonly DisplayLetter[];
  correctLetters: readonly DisplayLetter[];
  omitFlags?: boolean;
  order?: readonly DisplayLetter[];
}): ResultsOptionDTO[] {
  const order = params.order ?? (['A', 'B', 'C', 'D'] as const);
  const selectedSet = new Set(params.selectedLetters);
  const correctSet = new Set(params.correctLetters);
  return order.map((letter) => ({
    displayLetter: letter,
    optionId: `opt_${letter.toLowerCase()}`,
    textMarkdown: `Option ${letter} text`,
    rationale: `Rationale for ${letter}.`,
    isCorrect: params.omitFlags ? false : correctSet.has(letter),
    isSelected: params.omitFlags ? false : selectedSet.has(letter),
  }));
}

function makeResultsItem(params: {
  itemPosition: number;
  pickCount: 2 | 3 | null;
  selectedLetters: readonly DisplayLetter[];
  correctLetters: readonly DisplayLetter[];
  omitOptionFlags?: boolean;
  omitSelectedLettersList?: boolean;
  omitSelectedIdsList?: boolean;
  flagged?: boolean;
}): ResultsItemDTO {
  const sortedSelected = [...params.selectedLetters].sort() as DisplayLetter[];
  const sortedCorrect = [...params.correctLetters].sort() as DisplayLetter[];
  const isUnanswered =
    params.pickCount === null
      ? sortedSelected.length === 0
      : sortedSelected.length < params.pickCount;
  const isCorrect =
    !isUnanswered &&
    sortedSelected.length === sortedCorrect.length &&
    sortedSelected.every((l, i) => l === sortedCorrect[i]);

  return {
    itemPosition: params.itemPosition,
    itemId: `item_${params.itemPosition}`,
    itemRevisionId: `item_${params.itemPosition}:1`,
    slotId: null,
    domainId: 'demof-d1',
    topicId: 'demof-topic-beta',
    primaryTaskStatementId: 'demof-ts-1',
    primaryTaskStatementTitle: 'Validate incoming book catalog records and ISBN metadata',
    pickCount: params.pickCount,
    selectedOptionId: sortedSelected[0] ? `opt_${sortedSelected[0].toLowerCase()}` : null,
    ...(params.omitSelectedIdsList
      ? {}
      : {
          selectedOptionIds:
            params.pickCount === null
              ? null
              : sortedSelected.length > 0
                ? sortedSelected.map((l) => `opt_${l.toLowerCase()}`)
                : null,
        }),
    selectedDisplayLetter: sortedSelected[0] ?? null,
    ...(params.omitSelectedLettersList ? {} : { selectedDisplayLetters: sortedSelected }),
    correctOptionId: `opt_${sortedCorrect[0].toLowerCase()}`,
    correctOptionIds:
      params.pickCount === null
        ? null
        : sortedCorrect.map((l) => `opt_${l.toLowerCase()}`),
    correctDisplayLetter: sortedCorrect[0],
    correctDisplayLetters: sortedCorrect,
    isCorrect,
    isUnanswered,
    flagged: params.flagged ?? false,
    stemMarkdown: `Stem for Question ${params.itemPosition + 1}.`,
    options: makeOptions({
      selectedLetters: sortedSelected,
      correctLetters: sortedCorrect,
      omitFlags: params.omitOptionFlags,
    }),
    explanationSummary: 'Server-side tool validation ensures clean catalog entries.',
    sourceRefs: [],
  };
}

function makeTopicTestResults(items: ResultsItemDTO[]): AttemptResultsDTO {
  const correctCount = items.filter((i) => i.isCorrect).length;
  const unansweredCount = items.filter((i) => i.isUnanswered).length;
  const answeredCount = items.length - unansweredCount;
  const missedCount = items.length - correctCount;
  return {
    attemptId: 'att_tt_multi_1',
    learnerId: 'lrn_multi_1',
    formId: 'demof-tt-multi',
    formKind: 'topic_test',
    topicId: 'demof-topic-beta',
    topicTitle: 'Catalog Intake & Branch Lending Rules',
    examId: 'demo-f',
    title: 'Topic Test: Catalog Intake & Branch Lending Rules',
    pinnedContentReleaseId: 'rel_demo_f',
    status: 'submitted',
    startedAt: '2026-06-15T14:00:00.000Z',
    submittedAt: '2026-06-15T14:01:30.000Z',
    gradedAt: '2026-06-15T14:01:30.000Z',
    totalItems: items.length,
    answeredCount,
    correctCount,
    missedCount,
    unansweredCount,
    flaggedCount: items.filter((i) => i.flagged).length,
    accuracyPct: items.length > 0 ? Math.round((correctCount / items.length) * 100) : 0,
    elapsedSeconds: 90,
    defaultFilter: 'all',
    deterministicCostLabel: 'Instant score',
    returnUrl: '/topics/demof-topic-beta/tests/demof-tt-multi',
    topicUrl: '/topics/demof-topic-beta',
    debriefUrl: '/attempts/att_tt_multi_1/debrief',
    topicBreakdown: [],
    taskStatementBreakdown: [],
    masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
    items,
  };
}

function makeMockResults(
  items: ResultsItemDTO[],
  overrides: Partial<AttemptResultsDTO> = {}
): AttemptResultsDTO {
  const correctCount = items.filter((i) => i.isCorrect).length;
  const unansweredCount = items.filter((i) => i.isUnanswered).length;
  const answeredCount = items.length - unansweredCount;
  const missedCount = items.length - correctCount;
  return {
    attemptId: 'att_mock_multi_1',
    learnerId: 'lrn_multi_1',
    formId: 'demof-mock-1',
    formKind: 'mock_exam',
    topicId: null,
    topicTitle: null,
    examId: 'demo-f',
    title: 'Mock exam 1',
    pinnedContentReleaseId: 'rel_demo_f',
    status: 'submitted',
    startedAt: '2026-06-15T14:00:00.000Z',
    submittedAt: '2026-06-15T14:15:00.000Z',
    gradedAt: '2026-06-15T14:15:00.000Z',
    totalItems: items.length,
    answeredCount,
    correctCount,
    missedCount,
    unansweredCount,
    flaggedCount: items.filter((i) => i.flagged).length,
    accuracyPct: items.length > 0 ? Math.round((correctCount / items.length) * 100) : 0,
    elapsedSeconds: 900,
    defaultFilter: 'all',
    deterministicCostLabel: 'Instant score',
    returnUrl: '/mocks/demof-mock-1',
    topicUrl: null,
    debriefUrl: '/attempts/att_mock_multi_1/debrief',
    topicBreakdown: [],
    taskStatementBreakdown: [],
    masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
    items,
    ...overrides,
  };
}

function makeMockMeta(overrides: Partial<MockResultMetadataDTO> = {}): MockResultMetadataDTO {
  return {
    attemptId: 'att_mock_multi_1',
    stableFormId: 'demof-mock-1',
    attemptKind: 'first_attempt',
    isFirstAttempt: true,
    isPractice: false,
    autoSubmittedOnExpiry: false,
    recordedAt: '2026-06-15T14:15:00.000Z',
    domainBreakdown: [],
    scenarioBreakdown: [],
    scenarios: [],
    itemScenarioByPosition: {},
    reviewSuggestionsRaised: [],
    reviewSuggestionsCleared: [],
    ...overrides,
  };
}

function renderDebriefSummaryHtml(
  chips: DebriefSummaryItemChipDTO[],
  options?: { examId?: 'ccar-f' | 'demo-f'; perfectScore?: boolean }
): string {
  const missedCount = options?.perfectScore ? 0 : chips.filter((c) => !c.isCorrect).length;
  const summary: DebriefSummaryDTO = {
    attemptId: 'att_debrief_multi_1',
    examId: options?.examId ?? 'demo-f',
    formId: 'demof-tt-multi',
    formKind: 'topic_test',
    formTitle: 'Topic Test: Catalog Intake & Branch Lending Rules',
    topicId: 'demof-topic-beta',
    topicTitle: 'Catalog Intake & Branch Lending Rules',
    pinnedContentReleaseId: 'rel_demo_f',
    status: 'submitted',
    submittedAt: '2026-06-15T14:01:30.000Z',
    gradedAt: '2026-06-15T14:01:30.000Z',
    overallScore: {
      accuracyPct: options?.perfectScore ? 100 : 25,
      correctCount: chips.filter((c) => c.isCorrect).length,
      totalItems: chips.length,
      missedCount,
      unansweredCount: chips.filter((c) => c.isUnanswered).length,
      flaggedCount: chips.filter((c) => c.flagged).length,
      elapsedSeconds: 90,
      isPerfectScore: Boolean(options?.perfectScore),
    },
    masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
    topicBreakdown: [],
    taskStatementBreakdown: [
      {
        taskStatementId: 'demof-ts-1',
        title: 'Validate incoming book catalog records and ISBN metadata',
        learnerLabel: 'Check new catalog records for clean metadata',
        topicId: 'demof-topic-beta',
        domainId: 'demof-d1',
        correct: 0,
        total: chips.length,
        accuracyPct: 0,
        belowThreshold: true,
      },
    ],
    itemChips: chips,
    recommendedLessons: [],
    resultsUrl: '/attempts/att_debrief_multi_1/results',
    topicUrl: '/topics/demof-topic-beta',
    ungradedDrillsNote: 'Extra practice — does not change your progress',
    serverBuiltNotice: 'Built from your submitted attempt.',
  };

  const compiled = compileDebriefSummarySurface(summary);
  const hydrated = reprojectDebriefSummarySurface(
    {
      surfaceId: compiled.surfaceId,
      placement: 'stage',
      widgetKind: 'debrief_summary',
      catalogId: '',
      title: compiled.title,
      createSurfaceMessage: compiled.createSurfaceMessage,
      state: compiled.state,
      revision: 1,
      isActiveStageTab: true,
    },
    summary
  );

  const processor = new MessageProcessor<ComponentApi>(
    [basicCatalog as unknown as Catalog<ComponentApi>, getCcafReactCatalog()],
    () => {},
    { version: '1.0', reportErrorsOnly: true }
  );
  try {
    processor.processMessages([hydrated.createSurfaceMessage as unknown as ProcessableMessage]);
    const model = processor.getSurface(compiled.surfaceId)!;
    const ctx = new ComponentContext(model, 'root');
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
}

describe('Multi-letter Topic Test Results Cards (TopicTestResultsView)', () => {
  it('renders pick-2 complete, pick-3 complete, partial draft, zero picked, fallback lists, and byte-for-byte unchanged single-answer cards', () => {
    const items: ResultsItemDTO[] = [
      // 0: pick-2 complete wrong (A and B vs B and C — exact demof-tt-multi screenshot case)
      makeResultsItem({
        itemPosition: 0,
        pickCount: 2,
        selectedLetters: ['A', 'B'],
        correctLetters: ['B', 'C'],
      }),
      // 1: pick-3 complete wrong (A, C, and D vs A, B, and D)
      makeResultsItem({
        itemPosition: 1,
        pickCount: 3,
        selectedLetters: ['A', 'C', 'D'],
        correctLetters: ['A', 'B', 'D'],
      }),
      // 2: pick-2 partial (1 of 2 picked: only B — right option ticked, C missed)
      makeResultsItem({
        itemPosition: 2,
        pickCount: 2,
        selectedLetters: ['B'],
        correctLetters: ['B', 'C'],
      }),
      // 3: pick-2 zero picked
      makeResultsItem({
        itemPosition: 3,
        pickCount: 2,
        selectedLetters: [],
        correctLetters: ['A', 'D'],
      }),
      // 4: pick-2 fallback via saved selectedDisplayLetters/correctDisplayLetters (options flags omitted)
      makeResultsItem({
        itemPosition: 4,
        pickCount: 2,
        selectedLetters: ['D', 'B'],
        correctLetters: ['D', 'A'],
        omitOptionFlags: true,
      }),
      // 5: single-answer wrong (unchanged!)
      makeResultsItem({
        itemPosition: 5,
        pickCount: null,
        selectedLetters: ['B'],
        correctLetters: ['A'],
      }),
      // 6: single-answer blank (unchanged!)
      makeResultsItem({
        itemPosition: 6,
        pickCount: null,
        selectedLetters: [],
        correctLetters: ['A'],
      }),
    ];

    const html = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, {
        results: makeTopicTestResults(items),
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
      })
    );

    // 0: pick-2 complete wrong
    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-0'))).toBe(
      'Your answers: A and B · Correct answers: B and C'
    );
    // Option A: wrong pick -> red Your pick WITH Lucide X icon, NO Correct answer
    const opt0A = extractElementHtmlByTestId(html, 'results-option-0-A');
    expect(stripHtml(opt0A)).toContain('Your pick');
    expect(stripHtml(opt0A)).not.toContain('Correct answer');
    expect(opt0A).toContain('text-bad');
    expect(opt0A).toContain('lucide-x');
    expect(opt0A).not.toContain('lucide-check');
    // Option B: right pick -> green Your pick WITH Lucide Check icon AND Correct answer WITH Lucide Check icon
    const opt0B = extractElementHtmlByTestId(html, 'results-option-0-B');
    expect(stripHtml(opt0B)).toContain('Your pick');
    expect(stripHtml(opt0B)).toContain('Correct answer');
    expect((opt0B.match(/lucide-check/g) ?? []).length).toBe(2);
    expect(opt0B).not.toContain('lucide-x');
    // Option C: missed right -> Correct answer WITH Lucide Check icon, NO Your pick
    const opt0C = extractElementHtmlByTestId(html, 'results-option-0-C');
    expect(stripHtml(opt0C)).not.toContain('Your pick');
    expect(stripHtml(opt0C)).toContain('Correct answer');
    expect((opt0C.match(/lucide-check/g) ?? []).length).toBe(1);
    // Option D: unpicked distractor -> no tags, no icons
    const opt0D = extractElementHtmlByTestId(html, 'results-option-0-D');
    expect(stripHtml(opt0D)).not.toContain('Your pick');
    expect(stripHtml(opt0D)).not.toContain('Correct answer');
    expect(opt0D).not.toContain('<svg');

    // 1: pick-3 complete wrong
    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-1'))).toBe(
      'Your answers: A, C, and D · Correct answers: A, B, and D'
    );

    // 2: pick-2 partial (1 of 2 picked) -> Unanswered (graded incorrect), yet ticked row B keeps Your pick + Check!
    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-2'))).toBe(
      'Your answers: Unanswered (graded incorrect) · Correct answers: B and C'
    );
    const opt2B = extractElementHtmlByTestId(html, 'results-option-2-B');
    expect(stripHtml(opt2B)).toContain('Your pick');
    expect(stripHtml(opt2B)).toContain('Correct answer');
    expect((opt2B.match(/lucide-check/g) ?? []).length).toBe(2);

    // 3: pick-2 zero picked
    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-3'))).toBe(
      'Your answers: Unanswered (graded incorrect) · Correct answers: A and D'
    );

    // 4: pick-2 fallback to saved display-letter lists sorted A–D
    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-4'))).toBe(
      'Your answers: B and D · Correct answers: A and D'
    );

    // 5 & 6: single-answer cards remain byte-for-byte unchanged (Your pick / Correct answer, ZERO icons!)
    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-5'))).toBe(
      'Your pick: B · Correct answer: A'
    );
    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-6'))).toBe(
      'Your pick: Unanswered (graded incorrect) · Correct answer: A'
    );
    const opt5A = extractElementHtmlByTestId(html, 'results-option-5-A');
    const opt5B = extractElementHtmlByTestId(html, 'results-option-5-B');
    expect(stripHtml(opt5A)).toContain('Correct answer');
    expect(stripHtml(opt5B)).toContain('Your pick');
    expect(opt5A).not.toContain('<svg');
    expect(opt5B).not.toContain('<svg');
  });
});

describe('Multi-letter Mock Exam Results Cards (MockExamResultsView)', () => {
  it('renders non-collapsible (<=10 visible items) with Your answers / Correct answers and per-option icons, leaving single-answer unchanged', () => {
    const items: ResultsItemDTO[] = [
      makeResultsItem({
        itemPosition: 0,
        pickCount: 2,
        selectedLetters: ['B', 'D'],
        correctLetters: ['A', 'D'],
      }),
      makeResultsItem({
        itemPosition: 1,
        pickCount: 2,
        selectedLetters: ['A'],
        correctLetters: ['A', 'D'],
      }),
      makeResultsItem({
        itemPosition: 2,
        pickCount: 3,
        selectedLetters: ['A', 'C', 'D'],
        correctLetters: ['A', 'C', 'D'],
      }),
      makeResultsItem({
        itemPosition: 3,
        pickCount: null,
        selectedLetters: ['B'],
        correctLetters: ['A'],
      }),
    ];

    const html = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: makeMockResults(items),
        mockMeta: makeMockMeta(),
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
      })
    );

    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-0'))).toBe(
      'Your answers: B and D · Correct answers: A and D'
    );
    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-1'))).toBe(
      'Your answers: Unanswered (graded incorrect) · Correct answers: A and D'
    );
    // Partial pick row A still displays green Your pick + Check
    const opt1A = extractElementHtmlByTestId(html, 'results-option-1-A');
    expect(stripHtml(opt1A)).toContain('Your pick');
    expect((opt1A.match(/lucide-check/g) ?? []).length).toBe(2);

    // Pick-3 complete correct
    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-2'))).toBe(
      'Your answers: A, C, and D · Correct answers: A, C, and D'
    );
    // Wrong pick on item 0 option B has X mark
    const opt0B = extractElementHtmlByTestId(html, 'results-option-0-B');
    expect(opt0B).toContain('lucide-x');
    expect(opt0B).not.toContain('lucide-check');

    // Single-answer unchanged with NO icons
    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-3'))).toBe(
      'Your pick: B · Correct answer: A'
    );
    expect(extractElementHtmlByTestId(html, 'results-option-3-A')).not.toContain('<svg');
    expect(extractElementHtmlByTestId(html, 'results-option-3-B')).not.toContain('<svg');
  });

  it('renders collapsible headers (>10 visible items) with Your picks / Unanswered / Correct answers while keeping single-answer unchanged', () => {
    const items: ResultsItemDTO[] = [
      // 0: pick-2 complete
      makeResultsItem({
        itemPosition: 0,
        pickCount: 2,
        selectedLetters: ['B', 'D'],
        correctLetters: ['A', 'D'],
      }),
      // 1: pick-2 partial (1 of 2 -> Unanswered in collapsible header, keeps Your pick on ticked option!)
      makeResultsItem({
        itemPosition: 1,
        pickCount: 2,
        selectedLetters: ['B'],
        correctLetters: ['A', 'D'],
      }),
      // 2: pick-2 zero picked -> Unanswered in collapsible header
      makeResultsItem({
        itemPosition: 2,
        pickCount: 2,
        selectedLetters: [],
        correctLetters: ['A', 'D'],
      }),
      // 3: pick-3 complete
      makeResultsItem({
        itemPosition: 3,
        pickCount: 3,
        selectedLetters: ['A', 'C', 'D'],
        correctLetters: ['A', 'B', 'D'],
      }),
      // 4: single-answer answered (unchanged)
      makeResultsItem({
        itemPosition: 4,
        pickCount: null,
        selectedLetters: ['B'],
        correctLetters: ['A'],
      }),
      // 5: single-answer blank (unchanged)
      makeResultsItem({
        itemPosition: 5,
        pickCount: null,
        selectedLetters: [],
        correctLetters: ['A'],
      }),
      ...Array.from({ length: 6 }, (_, idx) =>
        makeResultsItem({
          itemPosition: idx + 6,
          pickCount: null,
          selectedLetters: ['A'],
          correctLetters: ['A'],
        })
      ),
    ];

    const html = renderToStaticMarkup(
      React.createElement(MockExamResultsView, {
        results: makeMockResults(items),
        mockMeta: makeMockMeta(),
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
      })
    );

    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-0'))).toBe(
      'Your picks: B and D · Correct answers: A and D'
    );
    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-1'))).toBe(
      'Your picks: Unanswered · Correct answers: A and D'
    );
    // Item 1 is within first 3 expanded items -> partial wrong pick B still shows red Your pick with X icon
    const opt1B = extractElementHtmlByTestId(html, 'results-option-1-B');
    expect(stripHtml(opt1B)).toContain('Your pick');
    expect(opt1B).toContain('lucide-x');

    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-2'))).toBe(
      'Your picks: Unanswered · Correct answers: A and D'
    );
    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-3'))).toBe(
      'Your picks: A, C, and D · Correct answers: A, B, and D'
    );
    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-4'))).toBe(
      'Your pick: B · Correct answer: A'
    );
    expect(stripHtml(extractElementHtmlByTestId(html, 'results-item-pick-summary-5'))).toBe(
      'Your pick: Unanswered (graded incorrect) · Correct answer: A'
    );
  });
});

describe('Expired Mock Exam time-up receipt comparison (sameAnswer across full selectedOptionIds)', () => {
  const originalWindow = globalThis.window;

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, 'window', {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  });

  function installMemoryWindow(): void {
    const localStorage = createMemoryStorage();
    const sessionStorage = createMemoryStorage();
    Object.defineProperty(globalThis, 'window', {
      value: { localStorage, sessionStorage },
      configurable: true,
      writable: true,
    });
  }

  it('detects offline 2nd-option swaps, offline clears to null, blank-on-server saves, and ignores reordered identical sets', () => {
    installMemoryWindow();
    const learnerId = 'lrn_exp_multi';
    const attemptId = 'att_exp_multi';

    // Server graded items:
    // Q1 (pos 0): server graded [opt_a, opt_b] — learner swapped 2nd option offline to [opt_a, opt_c]
    // Q2 (pos 1): server graded [opt_a, opt_b] — learner unticked all options offline (null)
    // Q3 (pos 2): server graded blank (null) — learner picked [opt_b, opt_d] offline
    // Q4 (pos 3): server graded [opt_a, opt_c] — learner saved [opt_c, opt_a] (same set, different order -> NOT unsaved!)
    // Q5 (pos 4): server graded [opt_a, opt_d] via options[].isSelected only (selectedOptionIds omitted) — learner swapped to [opt_a, opt_b]
    // Q6 (pos 5): single-answer graded opt_a — learner changed to opt_b offline
    const gradedItems: ResultsItemDTO[] = [
      makeResultsItem({
        itemPosition: 0,
        pickCount: 2,
        selectedLetters: ['A', 'B'],
        correctLetters: ['A', 'C'],
      }),
      makeResultsItem({
        itemPosition: 1,
        pickCount: 2,
        selectedLetters: ['A', 'B'],
        correctLetters: ['A', 'C'],
      }),
      makeResultsItem({
        itemPosition: 2,
        pickCount: 2,
        selectedLetters: [],
        correctLetters: ['B', 'D'],
      }),
      makeResultsItem({
        itemPosition: 3,
        pickCount: 2,
        selectedLetters: ['A', 'C'],
        correctLetters: ['A', 'C'],
      }),
      makeResultsItem({
        itemPosition: 4,
        pickCount: 2,
        selectedLetters: ['A', 'D'],
        correctLetters: ['A', 'D'],
        omitSelectedIdsList: true,
      }),
      makeResultsItem({
        itemPosition: 5,
        pickCount: null,
        selectedLetters: ['A'],
        correctLetters: ['B'],
      }),
    ];

    writeAttemptExpiredUnsavedAnswers(learnerId, attemptId, [
      { itemPosition: 0, selectedOptionId: 'opt_a', selectedOptionIds: ['opt_a', 'opt_c'] },
      { itemPosition: 1, selectedOptionId: null, selectedOptionIds: null },
      { itemPosition: 2, selectedOptionId: 'opt_b', selectedOptionIds: ['opt_b', 'opt_d'] },
      { itemPosition: 3, selectedOptionId: 'opt_c', selectedOptionIds: ['opt_c', 'opt_a'] },
      { itemPosition: 4, selectedOptionId: 'opt_a', selectedOptionIds: ['opt_a', 'opt_b'] },
      { itemPosition: 5, selectedOptionId: 'opt_b' },
    ]);

    const sentence = computeMockResultsExpiredUnsavedSentence({
      learnerId,
      attemptId,
      items: gradedItems,
    });

    // Q3 was blank on server; Q1, Q2, Q5, Q6 had earlier answers on server; Q4 matched by set equality so excluded!
    expect(sentence).toBe(
      "Question 3 wasn't saved in time and counts as blank. For questions 1, 2, 5 and 6, your earlier answers count."
    );
  });

  it('returns null when every waiting multi-response pick matches the graded set regardless of order', () => {
    installMemoryWindow();
    const learnerId = 'lrn_exp_same';
    const attemptId = 'att_exp_same';
    const gradedItems: ResultsItemDTO[] = [
      makeResultsItem({
        itemPosition: 0,
        pickCount: 3,
        selectedLetters: ['A', 'C', 'D'],
        correctLetters: ['A', 'C', 'D'],
      }),
    ];

    writeAttemptExpiredUnsavedAnswers(learnerId, attemptId, [
      {
        itemPosition: 0,
        selectedOptionId: 'opt_d',
        selectedOptionIds: ['opt_d', 'opt_a', 'opt_c'],
      },
    ]);

    expect(
      computeMockResultsExpiredUnsavedSentence({
        learnerId,
        attemptId,
        items: gradedItems,
      })
    ).toBeNull();
  });
});

function stripInlineHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(div|p|li|ul|ol)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&nbsp;/g, ' ')
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('Debrief focused-question picks box (FocusedItemPicks)', () => {
  function renderPicksText(item: Parameters<typeof FocusedItemPicks>[0]['item']): string {
    const html = renderToStaticMarkup(React.createElement(FocusedItemPicks, { item }));
    return stripInlineHtml(html);
  }

  it('renders complete pick-2 and pick-3 headings with A–D ordered option rows', () => {
    const pick2CompleteHtml = renderToStaticMarkup(
      React.createElement(FocusedItemPicks, {
        item: {
          pickCount: 2,
          isCorrect: false,
          options: makeOptions({
            selectedLetters: ['B', 'D'],
            correctLetters: ['A', 'D'],
            order: ['D', 'B', 'C', 'A'], // Deliberately scrambled to prove A–D sort!
          }),
        },
      })
    );
    const pick2Text = stripInlineHtml(pick2CompleteHtml);
    expect(pick2Text).toBe(
      'Your picks: B. Option B text D. Option D text Correct: A. Option A text D. Option D text'
    );
    expect(pick2Text).not.toContain('incomplete');

    const pick3CompleteText = renderPicksText({
      pickCount: 3,
      isCorrect: true,
      options: makeOptions({
        selectedLetters: ['A', 'C', 'D'],
        correctLetters: ['A', 'C', 'D'],
      }),
    });
    expect(pick3CompleteText).toBe(
      'Your picks: A. Option A text C. Option C text D. Option D text Correct: A. Option A text C. Option C text D. Option D text'
    );
  });

  it('renders partial drafts with Your picks: (incomplete — graded incorrect) above the picked option rows', () => {
    const pick2PartialText = renderPicksText({
      pickCount: 2,
      isCorrect: false,
      isUnanswered: true,
      options: makeOptions({
        selectedLetters: ['B'],
        correctLetters: ['B', 'D'],
      }),
    });
    expect(pick2PartialText).toBe(
      'Your picks: (incomplete — graded incorrect) B. Option B text Correct: B. Option B text D. Option D text'
    );

    const pick3PartialText = renderPicksText({
      pickCount: 3,
      isCorrect: false,
      isUnanswered: true,
      options: makeOptions({
        selectedLetters: ['A', 'B'],
        correctLetters: ['A', 'C', 'D'],
      }),
    });
    expect(pick3PartialText).toBe(
      'Your picks: (incomplete — graded incorrect) A. Option A text B. Option B text Correct: A. Option A text C. Option C text D. Option D text'
    );
  });

  it('renders zero-picked multiple-response items with Your picks: Blank and no picked rows above Correct:', () => {
    const pick2BlankText = renderPicksText({
      pickCount: 2,
      isCorrect: false,
      isUnanswered: true,
      options: makeOptions({
        selectedLetters: [],
        correctLetters: ['A', 'D'],
      }),
    });
    expect(pick2BlankText).toBe(
      'Your picks: Blank Correct: A. Option A text D. Option D text'
    );
  });

  it('keeps single-answer items byte-for-byte unchanged', () => {
    const answeredHtml = renderToStaticMarkup(
      React.createElement(FocusedItemPicks, {
        item: {
          pickCount: null,
          isCorrect: false,
          options: makeOptions({
            selectedLetters: ['B'],
            correctLetters: ['A'],
          }),
        },
      })
    );
    expect(stripInlineHtml(answeredHtml)).toBe('Your pick: B. Option B text Correct: A. Option A text');
    expect(answeredHtml).not.toContain('Your picks:');

    const blankHtml = renderToStaticMarkup(
      React.createElement(FocusedItemPicks, {
        item: {
          pickCount: null,
          isCorrect: false,
          options: makeOptions({
            selectedLetters: [],
            correctLetters: ['A'],
          }),
        },
      })
    );
    expect(stripInlineHtml(blankHtml)).toBe('Your pick: Blank Correct: A. Option A text');
  });
});

describe('Debrief quick-jump chips (DebriefSummary)', () => {
  function makeChip(params: {
    itemPosition: number;
    pickCount: 2 | 3 | null;
    selectedLetters: readonly DisplayLetter[];
    correctLetters: readonly DisplayLetter[];
    flagged?: boolean;
  }): DebriefSummaryItemChipDTO {
    const sortedSelected = [...params.selectedLetters].sort() as DisplayLetter[];
    const sortedCorrect = [...params.correctLetters].sort() as DisplayLetter[];
    const isUnanswered =
      params.pickCount === null
        ? sortedSelected.length === 0
        : sortedSelected.length < params.pickCount;
    const isCorrect =
      !isUnanswered &&
      sortedSelected.length === sortedCorrect.length &&
      sortedSelected.every((l, i) => l === sortedCorrect[i]);
    return {
      itemPosition: params.itemPosition,
      questionNumber: params.itemPosition + 1,
      itemId: `item_${params.itemPosition}`,
      primaryTaskStatementId: 'demof-ts-1',
      primaryTaskStatementTitle: 'Validate incoming book catalog records and ISBN metadata',
      pickCount: params.pickCount,
      selectedDisplayLetter: sortedSelected[0] ?? null,
      selectedDisplayLetters: sortedSelected,
      correctDisplayLetter: sortedCorrect[0],
      correctDisplayLetters: sortedCorrect,
      isCorrect,
      isUnanswered,
      flagged: params.flagged ?? false,
      stemPreview: `Preview for Q${params.itemPosition + 1}`,
    };
  }

  it('renders comma-separated multi-letter transitions on wrong/partial/blank/correct chips and keeps single-answer chips unchanged', () => {
    const chips: DebriefSummaryItemChipDTO[] = [
      // 0: pick-2 correct (flagged so shown in priority list) -> B, D
      makeChip({
        itemPosition: 0,
        pickCount: 2,
        selectedLetters: ['B', 'D'],
        correctLetters: ['B', 'D'],
        flagged: true,
      }),
      // 1: pick-3 correct (flagged) -> A, C, D
      makeChip({
        itemPosition: 1,
        pickCount: 3,
        selectedLetters: ['A', 'C', 'D'],
        correctLetters: ['A', 'C', 'D'],
        flagged: true,
      }),
      // 2: pick-2 wrong with 2 picked -> A, D → B, D
      makeChip({
        itemPosition: 2,
        pickCount: 2,
        selectedLetters: ['D', 'A'],
        correctLetters: ['D', 'B'],
      }),
      // 3: pick-3 wrong with 3 picked -> A, B, D → A, C, D
      makeChip({
        itemPosition: 3,
        pickCount: 3,
        selectedLetters: ['A', 'B', 'D'],
        correctLetters: ['A', 'C', 'D'],
      }),
      // 4: pick-2 partial (1 of 2 picked) -> Blank → B, D
      makeChip({
        itemPosition: 4,
        pickCount: 2,
        selectedLetters: ['B'],
        correctLetters: ['B', 'D'],
      }),
      // 5: pick-2 zero picked -> Blank → B, D
      makeChip({
        itemPosition: 5,
        pickCount: 2,
        selectedLetters: [],
        correctLetters: ['B', 'D'],
      }),
      // 6: pick-3 partial (2 of 3 picked) -> Blank → A, C, D
      makeChip({
        itemPosition: 6,
        pickCount: 3,
        selectedLetters: ['A', 'B'],
        correctLetters: ['A', 'C', 'D'],
      }),
      // 7: single-answer wrong -> A → B
      makeChip({
        itemPosition: 7,
        pickCount: null,
        selectedLetters: ['A'],
        correctLetters: ['B'],
      }),
      // 8: single-answer blank -> Blank → B
      makeChip({
        itemPosition: 8,
        pickCount: null,
        selectedLetters: [],
        correctLetters: ['B'],
      }),
      // 9: single-answer correct (flagged) -> B
      makeChip({
        itemPosition: 9,
        pickCount: null,
        selectedLetters: ['B'],
        correctLetters: ['B'],
        flagged: true,
      }),
    ];

    const html = renderDebriefSummaryHtml(chips);

    expect(stripHtml(extractElementHtmlByTestId(html, 'debrief-chip-item-0'))).toContain('B, D');
    expect(stripHtml(extractElementHtmlByTestId(html, 'debrief-chip-item-0'))).not.toContain('→');
    expect(stripHtml(extractElementHtmlByTestId(html, 'debrief-chip-item-1'))).toContain('A, C, D');
    expect(stripHtml(extractElementHtmlByTestId(html, 'debrief-chip-item-1'))).not.toContain('→');
    expect(stripHtml(extractElementHtmlByTestId(html, 'debrief-chip-item-2'))).toContain(
      'A, D → B, D'
    );
    expect(stripHtml(extractElementHtmlByTestId(html, 'debrief-chip-item-3'))).toContain(
      'A, B, D → A, C, D'
    );
    expect(stripHtml(extractElementHtmlByTestId(html, 'debrief-chip-item-4'))).toContain(
      'Blank → B, D'
    );
    expect(stripHtml(extractElementHtmlByTestId(html, 'debrief-chip-item-5'))).toContain(
      'Blank → B, D'
    );
    expect(stripHtml(extractElementHtmlByTestId(html, 'debrief-chip-item-6'))).toContain(
      'Blank → A, C, D'
    );
    // Single-answer unchanged
    expect(stripHtml(extractElementHtmlByTestId(html, 'debrief-chip-item-7'))).toContain('A → B');
    expect(stripHtml(extractElementHtmlByTestId(html, 'debrief-chip-item-8'))).toContain(
      'Blank → B'
    );
    const chip9Text = stripHtml(extractElementHtmlByTestId(html, 'debrief-chip-item-9'));
    expect(chip9Text).toContain('Q10');
    expect(chip9Text).toContain('B');
    expect(chip9Text).not.toContain('→');
  });
});

describe('Debrief chip click & focused Tutor messages (debrief-client)', () => {
  function makePreloaded(params: {
    pickCount: 2 | 3 | null;
    selectedLetters: readonly DisplayLetter[];
    correctLetters: readonly DisplayLetter[];
    isCorrect?: boolean;
  }): DebriefPreloadedItemDTO {
    const sortedSelected = [...params.selectedLetters].sort() as DisplayLetter[];
    const sortedCorrect = [...params.correctLetters].sort() as DisplayLetter[];
    const isUnanswered =
      params.pickCount === null
        ? sortedSelected.length === 0
        : sortedSelected.length < params.pickCount;
    const isCorrect =
      params.isCorrect ??
      (!isUnanswered &&
        sortedSelected.length === sortedCorrect.length &&
        sortedSelected.every((l, i) => l === sortedCorrect[i]));
    return {
      itemPosition: 0,
      questionNumber: 1,
      itemId: 'item_0',
      itemRevisionId: 'item_0:1',
      slotId: null,
      domainId: 'd1',
      topicId: 'topic-1-1',
      primaryTaskStatementId: '1.1',
      pickCount: params.pickCount,
      selectedOptionId: sortedSelected[0] ? `opt_${sortedSelected[0].toLowerCase()}` : null,
      selectedOptionIds:
        params.pickCount === null
          ? null
          : sortedSelected.length > 0
            ? sortedSelected.map((l) => `opt_${l.toLowerCase()}`)
            : null,
      selectedDisplayLetter: sortedSelected[0] ?? null,
      selectedDisplayLetters: sortedSelected,
      correctOptionId: `opt_${sortedCorrect[0].toLowerCase()}`,
      correctOptionIds:
        params.pickCount === null
          ? null
          : sortedCorrect.map((l) => `opt_${l.toLowerCase()}`),
      correctDisplayLetter: sortedCorrect[0],
      correctDisplayLetters: sortedCorrect,
      isCorrect,
      isUnanswered,
      flagged: false,
      stemMarkdown: 'Stem',
      options: makeOptions({
        selectedLetters: sortedSelected,
        correctLetters: sortedCorrect,
      }),
      explanationSummary: 'Explanation',
      sourceRefs: [],
    };
  }

  function makeChip(params: {
    pickCount: 2 | 3 | null;
    selectedLetters: readonly DisplayLetter[];
    correctLetters: readonly DisplayLetter[];
  }): DebriefSummaryItemChipDTO {
    const sortedSelected = [...params.selectedLetters].sort() as DisplayLetter[];
    const sortedCorrect = [...params.correctLetters].sort() as DisplayLetter[];
    const isUnanswered =
      params.pickCount === null
        ? sortedSelected.length === 0
        : sortedSelected.length < params.pickCount;
    const isCorrect =
      !isUnanswered &&
      sortedSelected.length === sortedCorrect.length &&
      sortedSelected.every((l, i) => l === sortedCorrect[i]);
    return {
      itemPosition: 0,
      questionNumber: 1,
      itemId: 'item_0',
      primaryTaskStatementId: '1.1',
      pickCount: params.pickCount,
      selectedDisplayLetter: sortedSelected[0] ?? null,
      selectedDisplayLetters: sortedSelected,
      correctDisplayLetter: sortedCorrect[0],
      correctDisplayLetters: sortedCorrect,
      isCorrect,
      isUnanswered,
      flagged: false,
      stemPreview: 'Stem',
    };
  }

  it('uses exact complete, singular/plural partial, zero-pick, and plural right-answer copy on buildFocusedPrompt and buildDebriefItemChipPrompt', () => {
    // Pick-2 complete wrong
    expect(
      buildFocusedPrompt(
        makePreloaded({ pickCount: 2, selectedLetters: ['B', 'D'], correctLetters: ['A', 'D'] }),
        { examId: 'ccar-f' }
      )
    ).toBe(
      'Walk me through Question 1 (Exam objective 1.1): why did options B and D miss the official rule, and can we do some extra practice?'
    );
    expect(
      buildDebriefItemChipPrompt(
        makeChip({ pickCount: 2, selectedLetters: ['A', 'D'], correctLetters: ['B', 'D'] }),
        { examId: 'ccar-f' }
      )
    ).toBe(
      'Walk me through Question 1 (Exam objective 1.1): explain why options A and D missed the rule and why options B and D are right.'
    );

    // Pick-3 complete wrong
    expect(
      buildFocusedPrompt(
        makePreloaded({
          pickCount: 3,
          selectedLetters: ['A', 'C', 'D'],
          correctLetters: ['A', 'B', 'D'],
        }),
        { examId: 'ccar-f' }
      )
    ).toBe(
      'Walk me through Question 1 (Exam objective 1.1): why did options A, C, and D miss the official rule, and can we do some extra practice?'
    );
    expect(
      buildDebriefItemChipPrompt(
        makeChip({
          pickCount: 3,
          selectedLetters: ['A', 'B', 'D'],
          correctLetters: ['A', 'C', 'D'],
        }),
        { examId: 'ccar-f' }
      )
    ).toBe(
      'Walk me through Question 1 (Exam objective 1.1): explain why options A, B, and D missed the rule and why options A, C, and D are right.'
    );

    // Partial: 1 of 2 (singular "option"!)
    expect(
      buildFocusedPrompt(
        makePreloaded({ pickCount: 2, selectedLetters: ['B'], correctLetters: ['B', 'D'] }),
        { examId: 'ccar-f' }
      )
    ).toBe(
      'Walk me through Question 1 (Exam objective 1.1): why did picking only option B (1 of 2) miss the official rule, and can we do some extra practice?'
    );
    expect(
      buildDebriefItemChipPrompt(
        makeChip({ pickCount: 2, selectedLetters: ['B'], correctLetters: ['B', 'D'] }),
        { examId: 'ccar-f' }
      )
    ).toBe(
      'Walk me through Question 1 (Exam objective 1.1): explain why picking only option B (1 of 2) missed the rule and why options B and D are right.'
    );

    // Partial: 1 of 3 (singular "option"!) and 2 of 3 (plural "options"!)
    expect(
      buildFocusedPrompt(
        makePreloaded({ pickCount: 3, selectedLetters: ['B'], correctLetters: ['A', 'C', 'D'] }),
        { examId: 'ccar-f' }
      )
    ).toBe(
      'Walk me through Question 1 (Exam objective 1.1): why did picking only option B (1 of 3) miss the official rule, and can we do some extra practice?'
    );
    expect(
      buildFocusedPrompt(
        makePreloaded({
          pickCount: 3,
          selectedLetters: ['A', 'B'],
          correctLetters: ['A', 'C', 'D'],
        }),
        { examId: 'ccar-f' }
      )
    ).toBe(
      'Walk me through Question 1 (Exam objective 1.1): why did picking only options A and B (2 of 3) miss the official rule, and can we do some extra practice?'
    );
    expect(
      buildDebriefItemChipPrompt(
        makeChip({
          pickCount: 3,
          selectedLetters: ['A', 'B'],
          correctLetters: ['A', 'C', 'D'],
        }),
        { examId: 'ccar-f' }
      )
    ).toBe(
      'Walk me through Question 1 (Exam objective 1.1): explain why picking only options A and B (2 of 3) missed the rule and why options A, C, and D are right.'
    );

    // Zero picked: leaving it unanswered (focused) / leaving it blank (chip)
    expect(
      buildFocusedPrompt(
        makePreloaded({ pickCount: 2, selectedLetters: [], correctLetters: ['B', 'D'] }),
        { examId: 'ccar-f' }
      )
    ).toBe(
      'Walk me through Question 1 (Exam objective 1.1): why did leaving it unanswered miss the official rule, and can we do some extra practice?'
    );
    expect(
      buildDebriefItemChipPrompt(
        makeChip({ pickCount: 2, selectedLetters: [], correctLetters: ['B', 'D'] }),
        { examId: 'ccar-f' }
      )
    ).toBe(
      'Walk me through Question 1 (Exam objective 1.1): explain why leaving it blank missed the rule and why options B and D are right.'
    );

    // Single-answer remains 100% byte-for-byte unchanged
    expect(
      buildFocusedPrompt(
        makePreloaded({ pickCount: null, selectedLetters: ['B'], correctLetters: ['A'] }),
        { examId: 'ccar-f' }
      )
    ).toBe(
      'Walk me through Question 1 (Exam objective 1.1): why did option B miss the official rule, and can we do some extra practice?'
    );
    expect(
      buildFocusedPrompt(
        makePreloaded({ pickCount: null, selectedLetters: [], correctLetters: ['A'] }),
        { examId: 'ccar-f' }
      )
    ).toBe(
      'Walk me through Question 1 (Exam objective 1.1): why did leaving it unanswered miss the official rule, and can we do some extra practice?'
    );
    expect(
      buildDebriefItemChipPrompt(
        makeChip({ pickCount: null, selectedLetters: ['B'], correctLetters: ['A'] }),
        { examId: 'ccar-f' }
      )
    ).toBe(
      'Walk me through Question 1 (Exam objective 1.1): explain why option B missed the rule and why option A is right.'
    );
    expect(
      buildDebriefItemChipPrompt(
        makeChip({ pickCount: null, selectedLetters: [], correctLetters: ['A'] }),
        { examId: 'ccar-f' }
      )
    ).toBe(
      'Walk me through Question 1 (Exam objective 1.1): explain why leaving it blank missed the rule and why option A is right.'
    );
  });
});

describe('Look-lock manifest registration for #226 Phase 2 captures', () => {
  it('registers test-question-multi and test-results-multi in LOOK_LOCK_SCREENSHOT_NAMES', () => {
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('test-question-multi');
    expect(LOOK_LOCK_SCREENSHOT_NAMES).toContain('test-results-multi');
  });
});
