import crypto from 'node:crypto';
import path from 'node:path';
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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getCcafReactCatalog, WidgetCallbacksContext } from '@/components/a2ui/ccaf-catalog-react';
import { DebriefSummaryView } from '@/components/a2ui/widgets/DebriefSummary';
import { FocusedQuestion } from '@/components/debrief/FocusedQuestion';
import { MockTriagePanel } from '@/components/debrief/MockTriagePanel';
import {
  FLAT_MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE,
  buildDebriefItemChipPrompt,
  buildDebriefStarterPrompts,
  buildFocusedPrompt,
  resolveDebriefWorkspaceHeaderNote,
} from '@/components/debrief/debrief-client';
import { compileDebriefSummarySurface } from '@/lib/a2ui/server-compiler';
import type { AttemptResultsDTO, ResultsItemDTO } from '@/lib/assessments/types';
import { getExamContract } from '@/lib/content/exam-contracts';
import { clearImmutableReleaseCachesForTests } from '@/lib/content/projections';
import { publishRelease } from '@/lib/content/release-cli';
import type { PersistedSurfaceDTO } from '@/lib/contracts';
import { UNAVAILABLE_EXAM_SKILL_LABEL } from '@/lib/course/learner-copy';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import {
  buildDebriefMockSummary,
  computeTopRecurringGapCluster,
} from '@/lib/debrief/mock-triage';
import { loadAttemptItemForDebrief } from '@/lib/debrief/mock-tools';
import {
  buildDebriefSummaryDTO,
  loadDebriefSessionById,
  reprojectDebriefSummarySurface,
  startOrResumeDebriefSession,
} from '@/lib/debrief/service';
import {
  DEBRIEF_SERVER_BUILT_NOTICE,
  DEBRIEF_SUMMARY_SURFACE_ID,
  DEBRIEF_UNGRADED_DRILLS_NOTE,
  MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE,
  type DebriefFocusedScenarioDTO,
  type DebriefMockSummaryDTO,
  type DebriefPreloadedItemDTO,
  type DebriefSummaryDTO,
  type DebriefSummaryItemChipDTO,
} from '@/lib/debrief/types';
import type { MockResultMetadataDTO } from '@/lib/mocks/types';
import {
  createInMemoryPineconeAdapter,
  resetAllTestAdapters,
  setPineconeAdapter,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const DEMO_F_DIR = path.resolve(process.cwd(), 'content/fixtures/demo-f');
const DEMO_F_CONTRACT = getExamContract('demo-f', '1.0');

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

function renderDebriefSummaryHtml(summary: DebriefSummaryDTO): string {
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

function makePreloadedItem(
  overrides: Partial<DebriefPreloadedItemDTO> &
    Pick<DebriefPreloadedItemDTO, 'itemPosition' | 'questionNumber' | 'itemId' | 'primaryTaskStatementId'>
): DebriefPreloadedItemDTO {
  return {
    itemRevisionId: `${overrides.itemId}:1`,
    slotId: null,
    domainId: 'demof-d1',
    topicId: 'demof-topic-beta',
    selectedOptionId: 'opt_b',
    selectedDisplayLetter: 'A',
    correctOptionId: 'opt_a',
    correctDisplayLetter: 'B',
    isCorrect: false,
    isUnanswered: false,
    flagged: false,
    stemMarkdown: 'How should the intake tool guard catalog quality?',
    options: [],
    explanationSummary: 'Validate ISBN check digits in server tool code.',
    sourceRefs: [],
    ...overrides,
  };
}

function makeFocusedScenario(
  overrides?: Partial<DebriefFocusedScenarioDTO>
): DebriefFocusedScenarioDTO {
  return {
    scenarioId: 'mock1_s1',
    scenarioNumber: 1,
    title: 'Scenario 1: Customer Support Automation',
    archetype: 'support',
    bodyMarkdown: 'Scenario body',
    artifacts: [],
    displayOrder: 1,
    ...overrides,
  };
}

function makeFlatNonAfSummary(overrides?: {
  raisedCount?: 0 | 1 | 2;
  includeCleared?: boolean;
  unavailableSkill?: boolean;
  omitLearnerLabel?: boolean;
}): DebriefSummaryDTO {
  const raisedCount = overrides?.raisedCount ?? 1;
  const unavailable = Boolean(overrides?.unavailableSkill);
  const omitDesc = Boolean(overrides?.omitLearnerLabel);

  const skill1Title = unavailable
    ? UNAVAILABLE_EXAM_SKILL_LABEL
    : 'Validate incoming book catalog records and ISBN metadata';
  const skill1Learner =
    unavailable || omitDesc ? undefined : 'Check new catalog records for clean metadata';
  const skill2Title = 'Verify patron library cards and branch borrowing tiers';
  const skill2Learner = omitDesc ? undefined : 'Verify library cards before lending';

  const raisedFlags =
    raisedCount === 0
      ? []
      : [
          {
            taskStatementId: 'demof-ts-1',
            title: skill1Title,
            ...(skill1Learner ? { learnerLabel: skill1Learner } : {}),
            topicId: 'demof-topic-beta',
            topicTitle: 'Running the library lending desk',
            topicHref: '/topics/demof-topic-beta',
            domainId: 'demof-d1',
            correct: 0,
            total: 1,
            accuracyPct: 0,
            action: 'raised' as const,
          },
          ...(raisedCount === 2
            ? [
                {
                  taskStatementId: 'demof-ts-2',
                  title: skill2Title,
                  ...(skill2Learner ? { learnerLabel: skill2Learner } : {}),
                  topicId: 'demof-topic-beta',
                  topicTitle: 'Running the library lending desk',
                  topicHref: '/topics/demof-topic-beta',
                  domainId: 'demof-d2',
                  correct: 0,
                  total: 1,
                  accuracyPct: 0,
                  action: 'raised' as const,
                },
              ]
            : []),
        ];

  const clearedFlags = overrides?.includeCleared
    ? [
        {
          taskStatementId: 'demof-ts-2',
          title: skill2Title,
          ...(skill2Learner ? { learnerLabel: skill2Learner } : {}),
          topicId: 'demof-topic-beta',
          topicTitle: 'Running the library lending desk',
          topicHref: '/topics/demof-topic-beta',
          domainId: 'demof-d2',
          correct: 1,
          total: 1,
          accuracyPct: 100,
          action: 'cleared' as const,
        },
      ]
    : [];

  const chips: DebriefSummaryItemChipDTO[] = [
    {
      itemPosition: 0,
      questionNumber: 1,
      itemId: 'demof-q-mock1-01',
      primaryTaskStatementId: 'demof-ts-1',
      primaryTaskStatementTitle: skill1Title,
      selectedDisplayLetter: 'A',
      correctDisplayLetter: 'B',
      isCorrect: false,
      isUnanswered: false,
      flagged: false,
      stemPreview: 'A community book drive delivers forty boxed hardcovers...',
    },
    {
      itemPosition: 1,
      questionNumber: 2,
      itemId: 'demof-q-mock1-02',
      primaryTaskStatementId: 'demof-ts-2',
      primaryTaskStatementTitle: skill2Title,
      selectedDisplayLetter: 'A',
      correctDisplayLetter: 'A',
      isCorrect: true,
      isUnanswered: false,
      flagged: true,
      stemPreview: 'A youth cardholder at the Pinehurst branch...',
    },
  ];

  const mockSummary: DebriefMockSummaryDTO = {
    stableFormId: 'demof-mock-1',
    attemptKind: 'first_attempt',
    isFirstAttempt: true,
    isPractice: false,
    autoSubmittedOnExpiry: false,
    timeLimitMinutes: 120,
    domainBreakdown: [
      {
        domainId: 'demof-d1',
        code: 'D1',
        title: 'Catalog Intake & Metadata Hygiene',
        weightPercent: 14,
        correct: 0,
        total: 1,
        accuracyPct: 0,
        belowThreshold: true,
      },
      {
        domainId: 'demof-d2',
        code: 'D2',
        title: 'Patron Card Identity & Access Rules',
        weightPercent: 12,
        correct: 1,
        total: 1,
        accuracyPct: 100,
        belowThreshold: false,
      },
    ],
    scenarioBreakdown: [],
    reviewSuggestionsRaised: raisedFlags,
    reviewSuggestionsCleared: clearedFlags,
    topGapCluster: {
      label: `Catalog Intake & Metadata Hygiene · ${skill1Title}`,
      summary: `1 missed question concentrated in ${skill1Title} (1/1 missed, 0%).`,
      primaryDomainId: 'demof-d1',
      primaryDomainCode: 'D1',
      primaryDomainTitle: 'Catalog Intake & Metadata Hygiene',
      missedInCluster: 1,
      totalInCluster: 1,
      taskStatements: [
        {
          taskStatementId: 'demof-ts-1',
          title: skill1Title,
          ...(skill1Learner ? { learnerLabel: skill1Learner } : {}),
          domainId: 'demof-d1',
          domainCode: 'D1',
          topicId: 'demof-topic-beta',
          topicHref: '/topics/demof-topic-beta',
          correct: 0,
          total: 1,
          missed: 1,
          accuracyPct: 0,
        },
      ],
      itemPositions: [0],
    },
    preloadedItemPositions: [0, 1],
    lazyLoadAvailableCount: 6,
  };

  return {
    attemptId: 'att_demof_flat_ui_1',
    examId: 'demo-f',
    formId: 'demof-mock-1',
    formKind: 'mock_exam',
    formTitle: 'Mock exam 1',
    topicId: null,
    topicTitle: null,
    pinnedContentReleaseId: 'rel_demof_1',
    status: 'submitted',
    isPractice: false,
    submittedAt: '2026-06-15T14:01:30.000Z',
    gradedAt: '2026-06-15T14:01:30.000Z',
    overallScore: {
      accuracyPct: 50,
      correctCount: 1,
      totalItems: 2,
      missedCount: 1,
      unansweredCount: 0,
      flaggedCount: 1,
      elapsedSeconds: 90,
      isPerfectScore: false,
    },
    masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
    topicBreakdown: [],
    taskStatementBreakdown: [
      {
        taskStatementId: 'demof-ts-1',
        title: skill1Title,
        ...(skill1Learner ? { learnerLabel: skill1Learner } : {}),
        topicId: 'demof-topic-beta',
        domainId: 'demof-d1',
        correct: 0,
        total: 1,
        accuracyPct: 0,
        belowThreshold: true,
      },
      {
        taskStatementId: 'demof-ts-2',
        title: skill2Title,
        ...(skill2Learner ? { learnerLabel: skill2Learner } : {}),
        topicId: 'demof-topic-beta',
        domainId: 'demof-d2',
        correct: 1,
        total: 1,
        accuracyPct: 100,
        belowThreshold: false,
      },
    ],
    itemChips: chips,
    recommendedLessons: [
      {
        lessonId: 'demof-lesson-own',
        topicId: 'demof-topic-beta',
        title: 'Running the library lending desk',
        href: '/lessons/demof-lesson-own',
        isLab: false,
        reason: `Review ${skill1Title} (0/1, 0%)`,
      },
    ],
    recommendedSteps: [],
    resultsUrl: '/attempts/att_demof_flat_ui_1/results',
    topicUrl: null,
    ungradedDrillsNote: FLAT_MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE,
    serverBuiltNotice: DEBRIEF_SERVER_BUILT_NOTICE,
    mockSummary,
  };
}

function makeAfScenarioMockSummary(overrides?: { raisedCount?: 0 | 1 }): DebriefSummaryDTO {
  const raisedCount = overrides?.raisedCount ?? 1;
  const mockSummary: DebriefMockSummaryDTO = {
    stableFormId: 'mock-exam-1',
    attemptKind: 'first_attempt',
    isFirstAttempt: true,
    isPractice: false,
    autoSubmittedOnExpiry: false,
    timeLimitMinutes: 120,
    domainBreakdown: [
      {
        domainId: 'd1',
        code: 'D1',
        title: 'Agentic Architecture & Orchestration',
        weightPercent: 27,
        correct: 0,
        total: 1,
        accuracyPct: 0,
        belowThreshold: true,
      },
    ],
    scenarioBreakdown: [
      {
        scenarioId: 'mock1_s1',
        scenarioNumber: 1,
        title: 'Scenario 1: Customer Support Automation',
        archetype: 'support',
        correct: 0,
        total: 1,
        missed: 1,
        accuracyPct: 0,
      },
    ],
    reviewSuggestionsRaised:
      raisedCount === 0
        ? []
        : [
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

  return {
    attemptId: 'att_af_mock_ui_1',
    examId: 'ccar-f',
    formId: 'mock-exam-1',
    formKind: 'mock_exam',
    formTitle: 'Mock exam 1',
    topicId: null,
    topicTitle: null,
    pinnedContentReleaseId: 'rel_af_1',
    status: 'submitted',
    isPractice: false,
    submittedAt: '2026-06-15T14:01:30.000Z',
    gradedAt: '2026-06-15T14:01:30.000Z',
    overallScore: {
      accuracyPct: 0,
      correctCount: 0,
      totalItems: 1,
      missedCount: 1,
      unansweredCount: 0,
      flaggedCount: 0,
      elapsedSeconds: 90,
      isPerfectScore: false,
    },
    masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
    topicBreakdown: [],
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
    itemChips: [
      {
        itemPosition: 0,
        questionNumber: 1,
        itemId: 'q_af_1',
        primaryTaskStatementId: '1.1',
        selectedDisplayLetter: 'B',
        correctDisplayLetter: 'A',
        isCorrect: false,
        isUnanswered: false,
        flagged: false,
        stemPreview: 'Which stop_reason drives tool execution?',
        scenarioId: 'mock1_s1',
        scenarioNumber: 1,
      },
    ],
    recommendedLessons: [],
    recommendedSteps: [],
    resultsUrl: '/attempts/att_af_mock_ui_1/results',
    topicUrl: null,
    ungradedDrillsNote: MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE,
    serverBuiltNotice: DEBRIEF_SERVER_BUILT_NOTICE,
    mockSummary,
  };
}

describe('Flat & non-AF Debrief UI copy, zero Scenario chrome, and AF parity (#225)', () => {
  it('renders MockTriagePanel without By scenario or raw IDs, matching every Comment 1 string verbatim', () => {
    // 1 raised flag + 1 cleared flag on flat demo-f
    const summary1 = makeFlatNonAfSummary({ raisedCount: 1, includeCleared: true });
    const html1 = renderToStaticMarkup(
      React.createElement(MockTriagePanel, {
        mockSummary: summary1.mockSummary!,
        allChips: summary1.itemChips,
        onJumpToItem: () => {},
        onAskScenarioMisses: () => {},
        examId: 'demo-f',
      })
    );
    const text1 = stripHtml(html1);
    expect(html1).not.toContain('debrief-mock-scenario-breakdown');
    expect(text1).not.toContain('By scenario');
    expect(text1).not.toMatch(/\bS[1-9]\b/);
    expect(text1).not.toMatch(/exam objective/i);
    expect(text1).not.toContain('demof-ts-');
    expect(text1).toContain('Added or refreshed (1 exam skill below 80%)');
    expect(text1).toContain(
      'Validate incoming book catalog records and ISBN metadata · Check new catalog records for clean metadata'
    );
    expect(text1).toContain(
      'Verify patron library cards and branch borrowing tiers · Verify library cards before lending'
    );

    // 2 raised flags -> plural wording
    const summary2 = makeFlatNonAfSummary({ raisedCount: 2 });
    const text2 = stripHtml(
      renderToStaticMarkup(
        React.createElement(MockTriagePanel, {
          mockSummary: summary2.mockSummary!,
          allChips: summary2.itemChips,
          onJumpToItem: () => {},
          onAskScenarioMisses: () => {},
          examId: 'demo-f',
        })
      )
    );
    expect(text2).toContain('Added or refreshed (2 exam skills below 80%)');
    expect(text2).not.toMatch(/exam objective/i);

    // 0 raised & 0 cleared flags -> zero-flags sentence verbatim
    const summary0 = makeFlatNonAfSummary({ raisedCount: 0, includeCleared: false });
    const text0 = stripHtml(
      renderToStaticMarkup(
        React.createElement(MockTriagePanel, {
          mockSummary: summary0.mockSummary!,
          allChips: summary0.itemChips,
          onJumpToItem: () => {},
          onAskScenarioMisses: () => {},
          examId: 'demo-f',
        })
      )
    );
    expect(text0).toContain('Every exam skill reached at least 80% — no review suggestions added.');
    expect(text0).not.toMatch(/exam objective/i);

    // Missing description omits trailing dot separator; unavailable skill shows fallback cleanly
    const summaryUnavailable = makeFlatNonAfSummary({
      raisedCount: 1,
      unavailableSkill: true,
    });
    const textUnavailable = stripHtml(
      renderToStaticMarkup(
        React.createElement(MockTriagePanel, {
          mockSummary: summaryUnavailable.mockSummary!,
          allChips: summaryUnavailable.itemChips,
          onJumpToItem: () => {},
          onAskScenarioMisses: () => {},
          examId: 'demo-f',
        })
      )
    );
    expect(textUnavailable).toContain(UNAVAILABLE_EXAM_SKILL_LABEL);
    expect(textUnavailable).not.toContain(`${UNAVAILABLE_EXAM_SKILL_LABEL} ·`);
    expect(textUnavailable).not.toContain('demof-ts-');
  });

  it('renders DebriefSummaryView with exam skill breakdown, flat quick-jump copy, and guide skill names only on chips', () => {
    const summary = makeFlatNonAfSummary({ raisedCount: 1 });
    const html = renderDebriefSummaryHtml(summary);
    const text = stripHtml(html);

    expect(html).toContain('aria-label="Topic and exam skill breakdown"');
    expect(text).toContain('Topic & exam skill breakdown');
    expect(text).toContain(
      'Validate incoming book catalog records and ISBN metadata Check new catalog records for clean metadata'
    );
    expect(text).toContain('Select any question to focus it in the Tutor.');
    expect(text).toContain(FLAT_MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE);
    expect(html).not.toContain('Filter questions by scenario');
    expect(html).not.toContain('debrief-mock-scenario-breakdown');
    expect(text).not.toContain('Select any question to focus it and its scenario in the Tutor.');
    expect(text).not.toMatch(/\bS[1-9]\b/);
    expect(text).not.toMatch(/exam objective/i);
    expect(text).not.toContain('demof-ts-1');
    expect(text).not.toContain('demof-ts-2');
    // Chip carries guide skill name only and zero raw IDs even in attributes like title
    const chipStart = html.indexOf('data-testid="debrief-chip-item-0"');
    expect(chipStart).toBeGreaterThan(-1);
    const chipHtml = html.slice(chipStart, html.indexOf('</button>', chipStart));
    expect(chipHtml).toContain('Validate incoming book catalog records and ISBN metadata');
    expect(chipHtml).not.toContain('demof-ts-1');
    expect(chipHtml).not.toMatch(/Exam objective/i);

    // Non-AF Topic Test uses Topic & exam skill breakdown and Topic Test subline
    const topicTestSummary: DebriefSummaryDTO = {
      ...summary,
      formId: 'demof-tt-1',
      formKind: 'topic_test',
      formTitle: 'Topic test: Controlling the lending loop',
      topicId: 'demof-topic-alpha',
      topicTitle: 'Controlling the lending loop',
      ungradedDrillsNote: DEBRIEF_UNGRADED_DRILLS_NOTE,
      mockSummary: undefined,
    };
    const ttHtml = renderDebriefSummaryHtml(topicTestSummary);
    const ttText = stripHtml(ttHtml);
    expect(ttHtml).toContain('aria-label="Topic and exam skill breakdown"');
    expect(ttText).toContain('Topic & exam skill breakdown');
    expect(ttText).toContain('Select a question to focus it in the Tutor.');
    expect(ttText).not.toMatch(/exam objective/i);
    expect(ttText).not.toContain('demof-ts-');
  });

  it('renders FocusedQuestion without Scenario header or Scenario disclosure on flat Mock Exams', () => {
    const item = makePreloadedItem({
      itemPosition: 0,
      questionNumber: 1,
      itemId: 'demof-q-mock1-01',
      primaryTaskStatementId: 'demof-ts-1',
      primaryTaskStatementTitle: 'Validate incoming book catalog records and ISBN metadata',
      scenarioId: 'stale_scenario',
      scenarioNumber: 1,
    });
    const strayScenario = makeFocusedScenario({
      scenarioId: 'stale_scenario',
      scenarioNumber: 1,
      title: 'Scenario 1: Should Not Appear',
      archetype: 'flat',
      bodyMarkdown: 'Must stay hidden on flat mocks.',
    });

    const flatHtml = renderToStaticMarkup(
      React.createElement(FocusedQuestion, {
        item,
        scenario: strayScenario,
        collapsed: false,
        onToggle: () => {},
        onClear: () => {},
        examId: 'demo-f',
        hideScenario: true,
      })
    );
    const flatText = stripHtml(flatHtml);
    expect(flatText).toContain(
      'Question 1 · Validate incoming book catalog records and ISBN metadata'
    );
    expect(flatText).not.toContain('Scenario 1');
    expect(flatHtml).not.toContain('debrief-focused-scenario-context');
    expect(flatText).not.toMatch(/Exam objective/i);
    expect(flatText).not.toContain('demof-ts-1');

    // Unavailable skill fallback on non-AF focused question
    const unavailableHtml = renderToStaticMarkup(
      React.createElement(FocusedQuestion, {
        item: { ...item, primaryTaskStatementTitle: null },
        scenario: null,
        collapsed: false,
        onToggle: () => {},
        onClear: () => {},
        examId: 'demo-f',
        hideScenario: true,
      })
    );
    expect(stripHtml(unavailableHtml)).toContain(`Question 1 · ${UNAVAILABLE_EXAM_SKILL_LABEL}`);
    expect(stripHtml(unavailableHtml)).not.toContain('demof-ts-1');
  });

  it('builds exact scenario-free workspace note, starter prompts, and ready-made Tutor messages', () => {
    const flatSummary = makeFlatNonAfSummary({ raisedCount: 1 });
    expect(resolveDebriefWorkspaceHeaderNote(flatSummary)).toBe(
      'Based on the questions and explanations from this attempt, plus official sources. Extra practice here never changes your progress or review suggestions.'
    );

    // Flat Mock Exam starter prompts (unfocused)
    const flatStarters = buildDebriefStarterPrompts({
      focusedItem: null,
      debriefSummary: flatSummary,
      examId: 'demo-f',
    });
    expect(flatStarters).toEqual([
      'Walk me through my biggest area to review first.',
      'Walk me through why the right answers work on my missed questions.',
      'Give me a similar practice question on my weakest exam skill.',
    ]);

    // Focused non-AF starter prompt & initial focused prompt & chip click prompt
    const focusedItem = makePreloadedItem({
      itemPosition: 0,
      questionNumber: 1,
      itemId: 'demof-q-mock1-01',
      primaryTaskStatementId: 'demof-ts-1',
      primaryTaskStatementTitle: 'Validate incoming book catalog records and ISBN metadata',
      stemMarkdown: 'Stem',
      explanationSummary: 'Explanation',
      scenarioNumber: 1,
    });
    const focusedStarters = buildDebriefStarterPrompts({
      focusedItem,
      debriefSummary: flatSummary,
      examId: 'demo-f',
    });
    expect(focusedStarters[1]).toBe(
      'What rule should I remember for Validate incoming book catalog records and ISBN metadata?'
    );
    expect(focusedStarters.join(' ')).not.toMatch(/Exam objective|demof-ts-/i);

    const focusedPrompt = buildFocusedPrompt(focusedItem, {
      examId: 'demo-f',
      hideScenario: true,
    });
    expect(focusedPrompt).toContain(
      'Question 1 (Validate incoming book catalog records and ISBN metadata)'
    );
    expect(focusedPrompt).not.toContain('Scenario');
    expect(focusedPrompt).not.toMatch(/Exam objective|demof-ts-/i);

    const chipPrompt = buildDebriefItemChipPrompt(flatSummary.itemChips[0], {
      examId: 'demo-f',
      hasMockScenarios: false,
    });
    expect(chipPrompt).toContain(
      'Question 1 (Validate incoming book catalog records and ISBN metadata)'
    );
    expect(chipPrompt).not.toContain('Scenario');
    expect(chipPrompt).not.toMatch(/Exam objective|demof-ts-/i);

    // Unavailable fallback in prompts
    const unavailableChipPrompt = buildDebriefItemChipPrompt(
      { ...flatSummary.itemChips[0], primaryTaskStatementTitle: null },
      { examId: 'demo-f', hasMockScenarios: false }
    );
    expect(unavailableChipPrompt).toContain(`Question 1 (${UNAVAILABLE_EXAM_SKILL_LABEL})`);
    expect(unavailableChipPrompt).not.toContain('demof-ts-1');
  });

  it('keeps Architect Foundations (ccar-f) Mock Exam Debrief UI & prompts byte-for-byte identical', () => {
    const afSummary = makeAfScenarioMockSummary({ raisedCount: 1 });
    const afHtml = renderDebriefSummaryHtml(afSummary);
    const afText = stripHtml(afHtml);

    expect(afHtml).toContain('aria-label="Topic and exam objective breakdown"');
    expect(afText).toContain('Topic & exam objective breakdown');
    expect(afText).toContain('By scenario');
    expect(afHtml).toContain('Filter questions by scenario');
    expect(afText).toContain('S1');
    expect(afText).toContain('Exam objective 1.1');
    expect(afText).toContain('Added or refreshed (1 exam objective below 80%)');
    expect(afText).toContain('Select any question to focus it and its scenario in the Tutor.');
    expect(afText).toContain(MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE);

    // AF zero flags raised wording
    const afZero = makeAfScenarioMockSummary({ raisedCount: 0 });
    const afZeroText = stripHtml(
      renderToStaticMarkup(
        React.createElement(MockTriagePanel, {
          mockSummary: afZero.mockSummary!,
          allChips: afZero.itemChips,
          onJumpToItem: () => {},
          onAskScenarioMisses: () => {},
          examId: 'ccar-f',
        })
      )
    );
    expect(afZeroText).toContain(
      'Every exam objective reached at least 80% — no review suggestions added.'
    );

    // AF workspace header note, starter question 3, focused card & chip prompt
    expect(resolveDebriefWorkspaceHeaderNote(afSummary)).toBe(MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE);
    const afStarters = buildDebriefStarterPrompts({
      focusedItem: null,
      debriefSummary: afSummary,
      examId: 'ccar-f',
    });
    expect(afStarters[2]).toBe(
      'Give me a similar practice question on my weakest exam objective.'
    );
    expect(afStarters[1]).toContain('Scenario 1');

    const afChipPrompt = buildDebriefItemChipPrompt(afSummary.itemChips[0], {
      examId: 'ccar-f',
      hasMockScenarios: true,
    });
    expect(afChipPrompt).toContain('Question 1 in Scenario 1 (Exam objective 1.1)');

    const afFocusedHtml = renderToStaticMarkup(
      React.createElement(FocusedQuestion, {
        item: makePreloadedItem({
          itemPosition: 0,
          questionNumber: 1,
          itemId: 'q_af_1',
          domainId: 'd1',
          topicId: 'topic-1-1',
          primaryTaskStatementId: '1.1',
          selectedDisplayLetter: 'B',
          correctDisplayLetter: 'A',
          stemMarkdown: 'AF stem',
          explanationSummary: 'AF explanation',
          scenarioId: 'mock1_s1',
          scenarioNumber: 1,
        }),
        scenario: makeFocusedScenario(),
        collapsed: false,
        onToggle: () => {},
        onClear: () => {},
        examId: 'ccar-f',
        hideScenario: false,
      })
    );
    expect(stripHtml(afFocusedHtml)).toContain('Question 1 · Scenario 1 · Exam objective 1.1');
    expect(afFocusedHtml).toContain('debrief-focused-scenario-context');
  });

  it('formats 1-skill and 2-skill non-AF topGapCluster labels and reprojectDebriefSummarySurface preserves frozen scores + Tutor patches', () => {
    // 2-skill non-AF cluster in the same domain -> "<Domain> · <guide skill name 1> & <guide skill name 2>"
    const makeItem = (pos: number, tsId: string): ResultsItemDTO => ({
      itemPosition: pos,
      itemId: `item_${pos}`,
      itemRevisionId: `rev_${pos}`,
      slotId: null,
      domainId: 'demof-d1',
      topicId: 'demof-topic-beta',
      primaryTaskStatementId: tsId,
      selectedOptionId: 'opt_b',
      selectedDisplayLetter: 'B',
      correctOptionId: 'opt_a',
      correctDisplayLetter: 'A',
      isCorrect: false,
      isUnanswered: false,
      flagged: false,
      stemMarkdown: `Stem ${pos}`,
      options: [],
      explanationSummary: `Expl ${pos}`,
      sourceRefs: [],
    });
    const twoSkillResults = {
      attemptId: 'att_two_skill',
      examId: 'demo-f',
      learnerId: 'lrn_1',
      formId: 'demof-mock-1',
      formKind: 'mock_exam',
      title: 'Mock exam 1',
      topicId: null,
      topicTitle: null,
      pinnedContentReleaseId: 'rel_1',
      status: 'submitted',
      isPractice: false,
      startedAt: '2026-06-15T14:00:00.000Z',
      submittedAt: '2026-06-15T14:01:30.000Z',
      gradedAt: '2026-06-15T14:01:30.000Z',
      elapsedSeconds: 90,
      totalItems: 2,
      answeredCount: 2,
      correctCount: 0,
      missedCount: 2,
      unansweredCount: 0,
      flaggedCount: 0,
      accuracyPct: 0,
      defaultFilter: 'missed',
      deterministicCostLabel: 'Instant score',
      returnUrl: '/mocks',
      debriefUrl: '/attempts/att_two_skill/debrief',
      masteryDelta: { appliesToMastery: false, topic: null, examDomain: null },
      topicBreakdown: [],
      taskStatementBreakdown: [
        {
          taskStatementId: 'demof-ts-a',
          title: 'Capability Mechanism Selection',
          learnerLabel: 'Choose between a built-in tool, your own tool, a skill and a server',
          topicId: 'demof-topic-beta',
          domainId: 'demof-d1',
          correct: 0,
          total: 1,
          accuracyPct: 0,
          belowThreshold: true,
        },
        {
          taskStatementId: 'demof-ts-b',
          title: 'Tool Schema Boundary Design',
          learnerLabel: 'Keep tool inputs explicit and unambiguous',
          topicId: 'demof-topic-beta',
          domainId: 'demof-d1',
          correct: 0,
          total: 1,
          accuracyPct: 0,
          belowThreshold: true,
        },
      ],
      items: [makeItem(0, 'demof-ts-a'), makeItem(1, 'demof-ts-b')],
      topicUrl: null,
    } as unknown as AttemptResultsDTO;

    const twoSkillCluster = computeTopRecurringGapCluster(twoSkillResults, null, {
      examCode: 'demo-f',
      pinnedTaskStatements: new Map([
        [
          'demof-ts-a',
          {
            taskStatementId: 'demof-ts-a',
            title: 'Capability Mechanism Selection',
            learnerLabel: 'Choose between a built-in tool, your own tool, a skill and a server',
          },
        ],
        [
          'demof-ts-b',
          {
            taskStatementId: 'demof-ts-b',
            title: 'Tool Schema Boundary Design',
            learnerLabel: 'Keep tool inputs explicit and unambiguous',
          },
        ],
      ]),
    });
    expect(twoSkillCluster).not.toBeNull();
    expect(twoSkillCluster!.label).toBe(
      `${DEMO_F_CONTRACT.examDomains[0].title} · Capability Mechanism Selection & Tool Schema Boundary Design`
    );
    expect(twoSkillCluster!.summary).toBe(
      '2 missed questions concentrated in Capability Mechanism Selection (1/1 missed, 0%) and Tool Schema Boundary Design (1/1 missed, 0%) — highest-priority recurring gap cluster.'
    );
    expect(twoSkillCluster!.summary).not.toMatch(/Exam objective|demof-ts-/i);
    expect(twoSkillCluster!.taskStatements[0].learnerLabel).toBe(
      'Choose between a built-in tool, your own tool, a skill and a server'
    );

    // reprojectDebriefSummarySurface re-projects examId, learnerLabel, and primaryTaskStatementTitle
    // onto a stale persisted surface while preserving frozen scores and Tutor-patched fields
    const freshSummary = makeFlatNonAfSummary({ raisedCount: 1 });
    const staleSurface: PersistedSurfaceDTO = {
      surfaceId: DEBRIEF_SUMMARY_SURFACE_ID,
      placement: 'stage',
      widgetKind: 'debrief_summary',
      catalogId: 'ccaf',
      title: 'Summary',
      revision: 4,
      isActiveStageTab: true,
      state: {
        // Stale: no examId, raw ID in taskStatementBreakdown, no primaryTaskStatementTitle on chips
        formTitle: 'Stale title',
        overallScore: {
          accuracyPct: 50,
          correctCount: 1,
          totalItems: 2,
          missedCount: 1,
          unansweredCount: 0,
          flaggedCount: 1,
          elapsedSeconds: 90,
          isPerfectScore: false,
        },
        taskStatementBreakdown: [
          {
            taskStatementId: 'demof-ts-1',
            title: 'demof-ts-1',
            topicId: 'demof-topic-beta',
            domainId: 'demof-d1',
            correct: 0,
            total: 1,
            accuracyPct: 0,
            belowThreshold: true,
          },
        ],
        itemChips: [
          {
            itemPosition: 0,
            questionNumber: 1,
            itemId: 'demof-q-mock1-01',
            primaryTaskStatementId: 'demof-ts-1',
            selectedDisplayLetter: 'A',
            correctDisplayLetter: 'B',
            isCorrect: false,
            isUnanswered: false,
            flagged: false,
            stemPreview: 'Frozen stem preview',
          },
        ],
        // Allowlisted Tutor-patched fields that MUST survive re-projection
        tutorAnnotation: 'Focus on server-side ISBN validation first [1].',
        citations: [1],
        hint: 'Check check-digit validation before DB insert.',
        explanationNote: 'Model memory cannot verify ISBN checksums.',
        highlightedTopicId: 'demof-topic-beta',
      },
      createSurfaceMessage: {
        version: 'v1.0',
        createSurface: {
          surfaceId: DEBRIEF_SUMMARY_SURFACE_ID,
          catalogId: 'ccaf',
          dataModel: {
            debriefSummary: {
              formTitle: 'Stale title',
              overallScore: {
                accuracyPct: 50,
                correctCount: 1,
                totalItems: 2,
                missedCount: 1,
                unansweredCount: 0,
                flaggedCount: 1,
                elapsedSeconds: 90,
                isPerfectScore: false,
              },
              itemChips: [
                {
                  itemPosition: 0,
                  questionNumber: 1,
                  itemId: 'demof-q-mock1-01',
                  primaryTaskStatementId: 'demof-ts-1',
                  selectedDisplayLetter: 'A',
                  correctDisplayLetter: 'B',
                  isCorrect: false,
                  isUnanswered: false,
                  flagged: false,
                  stemPreview: 'Frozen stem preview',
                },
              ],
              tutorAnnotation: 'Focus on server-side ISBN validation first [1].',
              citations: [1],
              hint: 'Check check-digit validation before DB insert.',
              explanationNote: 'Model memory cannot verify ISBN checksums.',
              highlightedTopicId: 'demof-topic-beta',
            },
          },
        },
      },
    };

    const reprojected = reprojectDebriefSummarySurface(staleSurface, freshSummary);
    const repState = reprojected.state as Record<string, unknown>;
    const repDm = (
      (reprojected.createSurfaceMessage.createSurface as Record<string, unknown>)
        .dataModel as Record<string, unknown>
    ).debriefSummary as Record<string, unknown>;

    for (const slice of [repState, repDm]) {
      expect(slice.examId).toBe('demo-f');
      expect(slice.formTitle).toBe('Mock exam 1');
      expect(slice.ungradedDrillsNote).toBe(FLAT_MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE);
      expect((slice.overallScore as { accuracyPct: number; correctCount: number }).accuracyPct).toBe(
        50
      );
      expect((slice.overallScore as { correctCount: number }).correctCount).toBe(1);
      expect(slice.tutorAnnotation).toBe('Focus on server-side ISBN validation first [1].');
      expect(slice.citations).toEqual([1]);
      expect(slice.hint).toBe('Check check-digit validation before DB insert.');
      expect(slice.explanationNote).toBe('Model memory cannot verify ISBN checksums.');
      expect(slice.highlightedTopicId).toBe('demof-topic-beta');
      const chips = slice.itemChips as Array<Record<string, unknown>>;
      expect(chips[0].primaryTaskStatementTitle).toBe(
        'Validate incoming book catalog records and ISBN metadata'
      );
      expect(chips[0].isCorrect).toBe(false);
      expect(chips[0].selectedDisplayLetter).toBe('A');
      const tsRows = slice.taskStatementBreakdown as Array<Record<string, unknown>>;
      expect(tsRows[0].title).toBe('Validate incoming book catalog records and ISBN metadata');
      expect(tsRows[0].learnerLabel).toBe('Check new catalog records for clean metadata');
    }
  });
});

describe('Postgres read-time hydration: pinned metadata, stored/unavailable fallbacks, cross-exam isolation, and closed-Course attempts (#225)', () => {
  let db: IsolatedTestDatabase;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };
  const REL_DEMOF = 'rel-225c-demof-v1';
  const NS_DEMOF = 'ns-225c-demof-v1';
  const REL_AF = 'rel-225c-af-v1';
  const NS_AF = 'ns-225c-af-v1';
  let learnerId = '';
  let mockAttemptId = '';
  let topicTestAttemptId = '';

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('t225c_debrief');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;
    await closeDbPools();
    setPineconeAdapter(createInMemoryPineconeAdapter([]));
    await runMigrations({ connectionString: db.connectionString });
    const pool = await getDbPool();
    clearImmutableReleaseCachesForTests(pool);

    // Publish real demo-f fixture release (8 domains, 8 task_statements with learner_label, flat demof-mock-1, demof-tt-1)
    await publishRelease({
      dir: DEMO_F_DIR,
      releaseId: REL_DEMOF,
      namespace: NS_DEMOF,
      databaseUrl: db.connectionString,
      exam: 'demo-f',
      releaseProfile: 'fixture_slice',
      requireApprovals: false,
      actor: 'test-225c',
    });
    await dbQuery(
      `INSERT INTO active_release (singleton_id, exam_id, content_release_id, pinecone_namespace, live_since, activated_at)
       VALUES (90, 'demo-f', $1, $2, NOW(), NOW())
       ON CONFLICT (exam_id) DO UPDATE SET
         content_release_id = EXCLUDED.content_release_id,
         pinecone_namespace = EXCLUDED.pinecone_namespace,
         live_since = EXCLUDED.live_since,
         activated_at = NOW()`,
      [REL_DEMOF, NS_DEMOF]
    );

    // Also seed a ccar-f release with task_statement '1.1' so cross-exam contamination would be caught
    await dbQuery(
      `INSERT INTO content_releases (id, exam_id, manifest_hash, version_label, status, manifest_json, created_by)
       VALUES ($1, 'ccar-f', 'sha_225c_af', 'v1', 'published', '{}'::jsonb, 'test')`,
      [REL_AF]
    );
    await dbQuery(
      `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
       VALUES ($1, $2, 'af-v1')`,
      [REL_AF, NS_AF]
    );
    await dbQuery(
      `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version, summary, out_of_scope_rules_json, metadata_json)
       VALUES ($1, 'ccar-f-v1.2', 'Architect Foundations', 'CCA-F', '1.2', 'AF', '[]'::jsonb, '{}'::jsonb)`,
      [REL_AF]
    );
    await dbQuery(
      `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
       VALUES ($1, 'd1', 'ccar-f-v1.2', 'Agentic Architecture & Orchestration', 27, 1)`,
      [REL_AF]
    );
    await dbQuery(
      `INSERT INTO task_statements (content_release_id, task_statement_id, domain_id, title, description, exam_guide_version, display_order)
       VALUES ($1, '1.1', 'd1', 'Design and implement agentic loops', 'AF objective 1.1', '1.2', 1)`,
      [REL_AF]
    );

    const learner = await upsertLearnerByWorkOsUserId('wos_225c_learner', '225c@example.com');
    learnerId = learner.id;

    // Seed a submitted flat demof-mock-1 attempt (4 items covering demof-ts-1..4; 1 right, 3 missed)
    mockAttemptId = `att_${crypto.randomUUID().replace(/-/g, '')}`;
    const started = new Date('2026-06-15T14:00:00.000Z');
    const submitted = new Date('2026-06-15T14:01:30.000Z');

    await dbQuery(
      `INSERT INTO attempts (
         id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, pinned_corpus_namespace, status,
         started_at, submitted_at
       )
       VALUES ($1, $2, 'demof-mock-1', 'mock_exam', NULL, $3, $4, 'submitted', $5, $6)`,
      [mockAttemptId, learnerId, REL_DEMOF, NS_DEMOF, started, submitted]
    );

    const mockItemsData = [
      {
        pos: 0,
        itemId: 'demof-q-mock1-01',
        domainId: 'demof-d1',
        tsId: 'demof-ts-1',
        isCorrect: false,
        storedTitle: 'demof-ts-1', // intentionally raw slug in frozen JSON to prove read-time hydration
      },
      {
        pos: 1,
        itemId: 'demof-q-mock1-02',
        domainId: 'demof-d2',
        tsId: 'demof-ts-2',
        isCorrect: false,
        storedTitle: 'demof-ts-2',
      },
      {
        pos: 2,
        itemId: 'demof-q-mock1-03',
        domainId: 'demof-d3',
        tsId: 'demof-ts-3',
        isCorrect: false,
        storedTitle: 'demof-ts-3',
      },
      {
        pos: 3,
        itemId: 'demof-q-mock1-04',
        domainId: 'demof-d4',
        tsId: 'demof-ts-4',
        isCorrect: true,
        storedTitle: 'demof-ts-4',
      },
    ];

    const frozenTsBreakdown = mockItemsData.map((row) => ({
      taskStatementId: row.tsId,
      title: row.storedTitle,
      topicId: row.tsId === 'demof-ts-3' ? 'demof-topic-alpha' : 'demof-topic-beta',
      domainId: row.domainId,
      correct: row.isCorrect ? 1 : 0,
      total: 1,
      accuracyPct: row.isCorrect ? 100 : 0,
      belowThreshold: !row.isCorrect,
    }));

    const frozenDomainBreakdown = DEMO_F_CONTRACT.examDomains.map((d, idx) => {
      const matched = mockItemsData.find((m) => m.domainId === d.domainId);
      const correct = matched?.isCorrect ? 1 : 0;
      const total = matched ? 1 : 0;
      return {
        domainId: d.domainId,
        code: `D${idx + 1}`,
        title: d.title,
        weightPercent: d.weightPercent,
        correct,
        total,
        accuracyPct: total > 0 ? Math.round((correct / total) * 100) : 100,
        belowThreshold: total > 0 && correct === 0,
      };
    });

    const frozenRaisedFlags = frozenTsBreakdown
      .filter((ts) => ts.belowThreshold)
      .map((ts) => ({
        taskStatementId: ts.taskStatementId,
        title: ts.title, // intentionally raw slug to prove read-time hydration
        topicId: ts.topicId,
        topicTitle: 'Running the library lending desk',
        domainId: ts.domainId,
        correct: ts.correct,
        total: ts.total,
        accuracyPct: ts.accuracyPct,
        action: 'raised' as const,
      }));

    await dbQuery(
      `INSERT INTO attempt_outcomes (
         attempt_id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, total_items, correct_count,
         unanswered_count, accuracy_pct, elapsed_seconds,
         topic_breakdown_json, task_statement_breakdown_json,
         mastery_delta_json, graded_at
       )
       VALUES ($1, $2, 'demof-mock-1', 'mock_exam', NULL, $3, 4, 1, 0, 25, 90, '[]'::jsonb, $4::jsonb, $5::jsonb, $6)`,
      [
        mockAttemptId,
        learnerId,
        REL_DEMOF,
        JSON.stringify(frozenTsBreakdown),
        JSON.stringify({ appliesToMastery: false, topic: null, examDomain: null }),
        submitted,
      ]
    );

    await dbQuery(
      `INSERT INTO mock_results (
         attempt_id, learner_id, stable_form_id, form_id, attempt_kind,
         auto_submitted_on_expiry, overall_correct, overall_total, overall_accuracy_pct,
         domain_breakdown_json, scenario_breakdown_json,
         raised_task_statements_json, cleared_task_statements_json, recorded_at
       )
       VALUES ($1, $2, 'demof-mock-1', 'demof-mock-1', 'first_attempt', false, 1, 4, 25, $3::jsonb, '[]'::jsonb, $4::jsonb, '[]'::jsonb, $5)`,
      [
        mockAttemptId,
        learnerId,
        JSON.stringify(frozenDomainBreakdown),
        JSON.stringify(frozenRaisedFlags),
        submitted,
      ]
    );

    for (const row of mockItemsData) {
      await dbQuery(
        `INSERT INTO attempt_items (
           attempt_id, item_position, item_id, item_revision_id, slot_id, scenario_id
         )
         VALUES ($1, $2, $3, $4, NULL, NULL)`,
        [mockAttemptId, row.pos, row.itemId, `${row.itemId}:1`]
      );
      await dbQuery(
        `INSERT INTO attempt_outcome_items (
           attempt_id, learner_id, item_position, item_id, item_revision_id, slot_id,
           form_kind, domain_id, topic_id, primary_task_statement_id,
           selected_option_id, selected_display_letter, correct_option_id, correct_display_letter,
           is_correct, flagged, pinned_stem_markdown, pinned_options_json,
           pinned_explanation_summary, pinned_grading_source_refs_json
         )
         VALUES ($1, $2, $3, $4, $5, NULL, 'mock_exam', $6, $7, $8, $9, $10, 'opt_a', 'A', $11, false, $12, '[]'::jsonb, $13, '[]'::jsonb)`,
        [
          mockAttemptId,
          learnerId,
          row.pos,
          row.itemId,
          `${row.itemId}:1`,
          row.domainId,
          row.tsId === 'demof-ts-3' ? 'demof-topic-alpha' : 'demof-topic-beta',
          row.tsId,
          row.isCorrect ? 'opt_a' : 'opt_b',
          row.isCorrect ? 'A' : 'B',
          row.isCorrect,
          `Stem for ${row.itemId}`,
          `Explanation for ${row.itemId}`,
        ]
      );
    }

    // Seed a submitted demof-tt-1 Topic Test attempt as well
    topicTestAttemptId = `att_${crypto.randomUUID().replace(/-/g, '')}`;
    await dbQuery(
      `INSERT INTO attempts (
         id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, pinned_corpus_namespace, status,
         started_at, submitted_at
       )
       VALUES ($1, $2, 'demof-tt-1', 'topic_test', 'demof-topic-alpha', $3, $4, 'submitted', $5, $6)`,
      [topicTestAttemptId, learnerId, REL_DEMOF, NS_DEMOF, started, submitted]
    );
    await dbQuery(
      `INSERT INTO attempt_outcomes (
         attempt_id, learner_id, form_id, form_kind, topic_id,
         pinned_content_release_id, total_items, correct_count,
         unanswered_count, accuracy_pct, elapsed_seconds,
         topic_breakdown_json, task_statement_breakdown_json,
         mastery_delta_json, graded_at
       )
       VALUES ($1, $2, 'demof-tt-1', 'topic_test', 'demof-topic-alpha', $3, 1, 0, 0, 0, 90, '[]'::jsonb, $4::jsonb, $5::jsonb, $6)`,
      [
        topicTestAttemptId,
        learnerId,
        REL_DEMOF,
        JSON.stringify([
          {
            taskStatementId: 'demof-ts-3',
            title: 'demof-ts-3',
            topicId: 'demof-topic-alpha',
            domainId: 'demof-d3',
            correct: 0,
            total: 1,
            accuracyPct: 0,
            belowThreshold: true,
          },
        ]),
        JSON.stringify({ appliesToMastery: true, topic: null, examDomain: null }),
        submitted,
      ]
    );
    await dbQuery(
      `INSERT INTO attempt_items (
         attempt_id, item_position, item_id, item_revision_id, slot_id, scenario_id
       )
       VALUES ($1, 0, 'demof-q-alpha-01', 'demof-q-alpha-01:1', NULL, NULL)`,
      [topicTestAttemptId]
    );
    await dbQuery(
      `INSERT INTO attempt_outcome_items (
         attempt_id, learner_id, item_position, item_id, item_revision_id, slot_id,
         form_kind, domain_id, topic_id, primary_task_statement_id,
         selected_option_id, selected_display_letter, correct_option_id, correct_display_letter,
         is_correct, flagged, pinned_stem_markdown, pinned_options_json,
         pinned_explanation_summary, pinned_grading_source_refs_json
       )
       VALUES ($1, $2, 0, 'demof-q-alpha-01', 'demof-q-alpha-01:1', NULL, 'topic_test', 'demof-d3', 'demof-topic-alpha', 'demof-ts-3', 'opt_b', 'B', 'opt_a', 'A', false, false, 'TT stem', '[]'::jsonb, 'TT expl', '[]'::jsonb)`,
      [topicTestAttemptId, learnerId]
    );
  }, 60_000);

  afterAll(async () => {
    resetAllTestAdapters();
    const pool = await getDbPool();
    clearImmutableReleaseCachesForTests(pool);
    await closeDbPools();
    process.env.DATABASE_URL = prevEnv.DATABASE_URL;
    process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
    await db.drop();
  }, 30_000);

  it('hydrates examId, guide skill names, learnerLabel, itemChips, and initial anchor surface on turn 1 from pinned release without passing examCode', async () => {
    // 1. Flat Mock Exam Debrief
    const started = await startOrResumeDebriefSession({
      learnerId,
      attemptId: mockAttemptId,
      focusItemPosition: 0,
      skipOverdueCheck: true,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const { context } = started;
    expect(context.examCode).toBe('demo-f');
    expect(context.debriefSummary.examId).toBe('demo-f');
    expect(context.debriefSummary.ungradedDrillsNote).toBe(FLAT_MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE);
    expect(context.focusedScenario).toBeNull();
    expect(context.focusedItem?.primaryTaskStatementTitle).toBe(
      'Validate incoming book catalog records and ISBN metadata'
    );
    expect(context.triageSummaryLines.join('\n')).toContain('8-Domain breakdown:');
    expect(context.triageSummaryLines.join('\n')).not.toContain('Scenario overview:');

    // Frozen raw slugs were hydrated on read from pinned task_statements (title from syllabus,
    // learner_label persisted into task_statements.learner_label by publishRelease)
    const ts1ExpectedLearnerLabel = DEMO_F_CONTRACT.taskStatements.find(
      (t) => t.taskStatementId === 'demof-ts-1'
    )!.learner_label!;
    const ts3ExpectedLearnerLabel = DEMO_F_CONTRACT.taskStatements.find(
      (t) => t.taskStatementId === 'demof-ts-3'
    )!.learner_label!;

    const ts1 = context.debriefSummary.taskStatementBreakdown.find(
      (r) => r.taskStatementId === 'demof-ts-1'
    )!;
    expect(ts1.title).toBe('Validate incoming book catalog records and ISBN metadata');
    expect(ts1.learnerLabel).toBe(ts1ExpectedLearnerLabel);

    const chip0 = context.debriefSummary.itemChips[0];
    expect(chip0.primaryTaskStatementTitle).toBe(
      'Validate incoming book catalog records and ISBN metadata'
    );

    const raised1 = context.debriefSummary.mockSummary!.reviewSuggestionsRaised.find(
      (r) => r.taskStatementId === 'demof-ts-1'
    )!;
    expect(raised1.title).toBe('Validate incoming book catalog records and ISBN metadata');
    expect(raised1.learnerLabel).toBe(ts1ExpectedLearnerLabel);

    const cluster = context.debriefSummary.mockSummary!.topGapCluster!;
    expect(cluster.label).toContain('Validate incoming book catalog records and ISBN metadata');
    expect(cluster.label).not.toMatch(/Exam objective|demof-ts-/i);
    expect(cluster.summary).not.toMatch(/Exam objective|demof-ts-/i);
    expect(cluster.taskStatements[0].learnerLabel).toBe(ts1ExpectedLearnerLabel);

    for (const lesson of context.debriefSummary.recommendedLessons) {
      expect(lesson.reason).not.toMatch(/Exam objective|demof-ts-/i);
    }

    // Newly created anchor surface ALREADY carries examId + hydrated fields on turn 1
    const anchor = context.surfaces.find((s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID)!;
    expect(anchor).toBeDefined();
    expect((anchor.state as Record<string, unknown>).examId).toBe('demo-f');
    const anchorDm = (
      (anchor.createSurfaceMessage.createSurface as Record<string, unknown>).dataModel as Record<
        string,
        unknown
      >
    ).debriefSummary as Record<string, unknown>;
    expect(anchorDm.examId).toBe('demo-f');
    expect(
      (anchorDm.itemChips as Array<Record<string, unknown>>)[0].primaryTaskStatementTitle
    ).toBe('Validate incoming book catalog records and ISBN metadata');

    // 2. Topic Test Debrief on demo-f also hydrates on read
    const ttStarted = await startOrResumeDebriefSession({
      learnerId,
      attemptId: topicTestAttemptId,
      focusItemPosition: 0,
      skipOverdueCheck: true,
    });
    expect(ttStarted.ok).toBe(true);
    if (!ttStarted.ok) return;
    expect(ttStarted.context.debriefSummary.examId).toBe('demo-f');
    expect(ttStarted.context.debriefSummary.taskStatementBreakdown[0].title).toBe(
      'Control tool-driven circulation loops and reply stop signals'
    );
    expect(ttStarted.context.debriefSummary.taskStatementBreakdown[0].learnerLabel).toBe(
      ts3ExpectedLearnerLabel
    );
    expect(ttStarted.context.debriefSummary.itemChips[0].primaryTaskStatementTitle).toBe(
      'Control tool-driven circulation loops and reply stop signals'
    );
  });

  it('handles legacy/sparse rows with missing pinned metadata (stored title, stored learnerLabel, unavailable fallback), enforces strict cross-exam isolation, and keeps closed-Course attempts open with frozen scores + Tutor patches preserved', async () => {
    // 1. Start (or resume) the session and overwrite its persisted summary surface with a stale
    //    surface lacking examId & hydrated skill titles while holding Tutor-patched fields
    const initial = await startOrResumeDebriefSession({
      learnerId,
      attemptId: mockAttemptId,
      skipOverdueCheck: true,
    });
    expect(initial.ok).toBe(true);
    if (!initial.ok) return;
    const sessionId = initial.context.session.id;

    const existingAnchor = initial.context.surfaces.find(
      (s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID
    )!;
    const staleState: Record<string, unknown> = {
      ...(existingAnchor.state as Record<string, unknown>),
      tutorAnnotation: 'Preserved Tutor note on legacy sparse row.',
      citations: [1],
      hint: 'Preserved Tutor hint.',
      explanationNote: 'Preserved explanation note.',
      highlightedTopicId: 'demof-topic-beta',
    };
    delete staleState.examId;
    if (Array.isArray(staleState.itemChips)) {
      staleState.itemChips = staleState.itemChips.map((c: Record<string, unknown>) => {
        const { primaryTaskStatementTitle: _drop, ...rest } = c;
        return rest;
      });
    }
    const staleCreateMsg = structuredClone(existingAnchor.createSurfaceMessage);
    const staleDm = (
      (staleCreateMsg.createSurface as Record<string, unknown>).dataModel as Record<string, unknown>
    ).debriefSummary as Record<string, unknown>;
    delete staleDm.examId;
    if (Array.isArray(staleDm.itemChips)) {
      staleDm.itemChips = staleDm.itemChips.map((c: Record<string, unknown>) => {
        const { primaryTaskStatementTitle: _drop, ...rest } = c;
        return rest;
      });
    }
    staleDm.tutorAnnotation = 'Preserved Tutor note on legacy sparse row.';
    staleDm.citations = [1];
    staleDm.hint = 'Preserved Tutor hint.';
    staleDm.explanationNote = 'Preserved explanation note.';
    staleDm.highlightedTopicId = 'demof-topic-beta';

    await dbQuery(
      `UPDATE surfaces
          SET public_snapshot_json = $3::jsonb,
              state_json = $4::jsonb
        WHERE session_id = $1 AND surface_id = $2`,
      [sessionId, DEBRIEF_SUMMARY_SURFACE_ID, JSON.stringify(staleCreateMsg), JSON.stringify(staleState)]
    );

    // 2. Simulate closed Course by removing demo-f's active_release row
    await dbQuery(`DELETE FROM active_release WHERE exam_id = 'demo-f'`);
    const pool = await getDbPool();
    clearImmutableReleaseCachesForTests(pool);

    // 3. Blank out pinned task_statements metadata for demof-ts-1..3 (and '1.1' has no row in REL_DEMOF at all)
    //    and mutate frozen JSON into:
    //    - demof-ts-1: stored same-exam historical title present, no learnerLabel
    //    - demof-ts-2: raw slug title + stored same-exam historical learnerLabel
    //    - demof-ts-3: neither title nor learnerLabel (both raw/empty -> Exam skill unavailable)
    //    - 1.1: cross-exam trap matching ccar-f's '1.1' -> MUST resolve Exam skill unavailable, NEVER AF's title!
    await dbQuery(
      `UPDATE task_statements
          SET title = '',
              learner_label = NULL
        WHERE content_release_id = $1
          AND task_statement_id = ANY($2::text[])`,
      [REL_DEMOF, ['demof-ts-1', 'demof-ts-2', 'demof-ts-3']]
    );

    const legacyTsBreakdown = [
      {
        taskStatementId: 'demof-ts-1',
        title: 'Stored Historical Catalog Validation Skill',
        topicId: 'demof-topic-beta',
        domainId: 'demof-d1',
        correct: 0,
        total: 1,
        accuracyPct: 0,
        belowThreshold: true,
      },
      {
        taskStatementId: 'demof-ts-2',
        title: 'demof-ts-2',
        learnerLabel: 'Stored historical card check label',
        topicId: 'demof-topic-beta',
        domainId: 'demof-d2',
        correct: 0,
        total: 1,
        accuracyPct: 0,
        belowThreshold: true,
      },
      {
        taskStatementId: 'demof-ts-3',
        title: 'demof-ts-3',
        topicId: 'demof-topic-alpha',
        domainId: 'demof-d3',
        correct: 0,
        total: 1,
        accuracyPct: 0,
        belowThreshold: true,
      },
      {
        taskStatementId: '1.1',
        title: '1.1',
        topicId: 'demof-topic-beta',
        domainId: 'demof-d4',
        correct: 1,
        total: 1,
        accuracyPct: 100,
        belowThreshold: false,
      },
    ];
    const legacyRaised = legacyTsBreakdown
      .filter((r) => r.belowThreshold)
      .map((r) => ({
        taskStatementId: r.taskStatementId,
        title: r.title,
        ...(r.learnerLabel ? { learnerLabel: r.learnerLabel } : {}),
        topicId: r.topicId,
        topicTitle: 'Running the library lending desk',
        domainId: r.domainId,
        correct: r.correct,
        total: r.total,
        accuracyPct: r.accuracyPct,
        action: 'raised' as const,
      }));

    await dbQuery(
      `UPDATE attempt_outcomes
          SET task_statement_breakdown_json = $2::jsonb
        WHERE attempt_id = $1`,
      [mockAttemptId, JSON.stringify(legacyTsBreakdown)]
    );
    await dbQuery(
      `UPDATE mock_results
          SET raised_task_statements_json = $2::jsonb
        WHERE attempt_id = $1`,
      [mockAttemptId, JSON.stringify(legacyRaised)]
    );
    // Point item 3 to cross-exam trap ID '1.1' so itemChips and loadAttemptItemForDebrief test it too
    await dbQuery(
      `UPDATE attempt_outcome_items
          SET primary_task_statement_id = '1.1'
        WHERE attempt_id = $1 AND item_position = 3`,
      [mockAttemptId]
    );

    // 4. Reload closed-Course Debrief session by ID (without passing examCode)
    const reloaded = await loadDebriefSessionById({
      learnerId,
      sessionId,
      focusItemPosition: 2, // demof-ts-3 (unavailable)
    });
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) return;

    const { context } = reloaded;
    expect(context.examCode).toBe('demo-f');
    expect(context.debriefSummary.examId).toBe('demo-f');
    // Frozen scores strictly preserved
    expect(context.debriefSummary.overallScore.correctCount).toBe(1);
    expect(context.debriefSummary.overallScore.totalItems).toBe(4);
    expect(context.debriefSummary.overallScore.accuracyPct).toBe(25);

    const byTs = new Map(
      context.debriefSummary.taskStatementBreakdown.map((r) => [r.taskStatementId, r])
    );
    // Case A: stored historical title preserved; missing learnerLabel omitted
    expect(byTs.get('demof-ts-1')?.title).toBe('Stored Historical Catalog Validation Skill');
    expect(byTs.get('demof-ts-1')?.learnerLabel).toBeUndefined();
    // Case B: stored historical learnerLabel promoted into title when title was raw slug; duplicate description omitted
    expect(byTs.get('demof-ts-2')?.title).toBe('Stored historical card check label');
    expect(byTs.get('demof-ts-2')?.learnerLabel).toBeUndefined();
    // Case C: both pinned & stored missing/raw -> Exam skill unavailable, learnerLabel omitted
    expect(byTs.get('demof-ts-3')?.title).toBe(UNAVAILABLE_EXAM_SKILL_LABEL);
    expect(byTs.get('demof-ts-3')?.learnerLabel).toBeUndefined();
    // Case D: cross-exam trap '1.1' NEVER resolves ccar-f's 'Design and implement agentic loops'
    expect(byTs.get('1.1')?.title).toBe(UNAVAILABLE_EXAM_SKILL_LABEL);
    expect(byTs.get('1.1')?.title).not.toContain('agentic loops');

    // itemChips reflect the exact same fallback hierarchy
    expect(context.debriefSummary.itemChips[0].primaryTaskStatementTitle).toBe(
      'Stored Historical Catalog Validation Skill'
    );
    expect(context.debriefSummary.itemChips[1].primaryTaskStatementTitle).toBe(
      'Stored historical card check label'
    );
    expect(context.debriefSummary.itemChips[2].primaryTaskStatementTitle).toBe(
      UNAVAILABLE_EXAM_SKILL_LABEL
    );
    expect(context.debriefSummary.itemChips[3].primaryTaskStatementTitle).toBe(
      UNAVAILABLE_EXAM_SKILL_LABEL
    );

    // Focused item on demof-ts-3 resolves unavailable fallback (never 'Exam skill' or raw ID)
    expect(context.focusedItem?.primaryTaskStatementTitle).toBe(UNAVAILABLE_EXAM_SKILL_LABEL);

    // Raised flags reflect the exact same fallback hierarchy
    const raisedByTs = new Map(
      context.debriefSummary.mockSummary!.reviewSuggestionsRaised.map((r) => [
        r.taskStatementId,
        r,
      ])
    );
    expect(raisedByTs.get('demof-ts-1')?.title).toBe('Stored Historical Catalog Validation Skill');
    expect(raisedByTs.get('demof-ts-2')?.title).toBe('Stored historical card check label');
    expect(raisedByTs.get('demof-ts-3')?.title).toBe(UNAVAILABLE_EXAM_SKILL_LABEL);

    // Lazy loader loadAttemptItemForDebrief also respects pinned release + cross-exam isolation
    const lazyItem3 = await loadAttemptItemForDebrief({
      learnerId,
      boundAttemptId: mockAttemptId,
      itemPosition: 3,
    });
    expect(lazyItem3.ok).toBe(true);
    if (lazyItem3.ok) {
      expect(lazyItem3.item.primaryTaskStatementTitle).toBe(UNAVAILABLE_EXAM_SKILL_LABEL);
      expect(lazyItem3.item.primaryTaskStatementTitle).not.toContain('agentic loops');
    }

    // Re-projected persisted surface carries fresh examId & hydrated breakdown/chips AND preserves Tutor patches
    const anchor = context.surfaces.find((s) => s.surfaceId === DEBRIEF_SUMMARY_SURFACE_ID)!;
    const anchorState = anchor.state as Record<string, unknown>;
    expect(anchorState.examId).toBe('demo-f');
    expect(anchorState.tutorAnnotation).toBe('Preserved Tutor note on legacy sparse row.');
    expect(anchorState.citations).toEqual([1]);
    expect(anchorState.hint).toBe('Preserved Tutor hint.');
    expect(anchorState.explanationNote).toBe('Preserved explanation note.');
    expect(anchorState.highlightedTopicId).toBe('demof-topic-beta');
    expect(
      (anchorState.overallScore as { correctCount: number; accuracyPct: number }).accuracyPct
    ).toBe(25);
    expect(
      (anchorState.itemChips as Array<Record<string, unknown>>)[0].primaryTaskStatementTitle
    ).toBe('Stored Historical Catalog Validation Skill');
    const anchorDm = (
      (anchor.createSurfaceMessage.createSurface as Record<string, unknown>).dataModel as Record<
        string,
        unknown
      >
    ).debriefSummary as Record<string, unknown>;
    expect(anchorDm.examId).toBe('demo-f');
    expect(anchorDm.tutorAnnotation).toBe('Preserved Tutor note on legacy sparse row.');
    expect(anchorDm.citations).toEqual([1]);
    expect(anchorDm.hint).toBe('Preserved Tutor hint.');
    expect(anchorDm.explanationNote).toBe('Preserved explanation note.');
    expect(anchorDm.highlightedTopicId).toBe('demof-topic-beta');
    expect(
      (anchorDm.itemChips as Array<Record<string, unknown>>)[0].primaryTaskStatementTitle
    ).toBe('Stored Historical Catalog Validation Skill');

    // Verify rendering the re-projected surface HTML has zero leaks of raw IDs or AF text
    const renderedHtml = renderDebriefSummaryHtml(context.debriefSummary);
    const renderedText = stripHtml(renderedHtml);
    expect(renderedText).toContain('Stored Historical Catalog Validation Skill');
    expect(renderedText).toContain('Stored historical card check label');
    expect(renderedText).toContain(UNAVAILABLE_EXAM_SKILL_LABEL);
    expect(renderedText).not.toContain('Design and implement agentic loops');
    expect(renderedText).not.toMatch(/demof-ts-[123]/);
  });
});
