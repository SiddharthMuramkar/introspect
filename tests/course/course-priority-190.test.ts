import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  usePathname: () => '/course',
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

import { CourseHomeView } from '@/components/course/CourseHomeView';
import {
  saveAttemptResponse,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import { buildTeachingStepHref } from '@/lib/assessments/teaching-steps';
import type { ActiveFixRoundDTO, ResultsTeachingStepDTO } from '@/lib/assessments/types';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import {
  getCourseHomeForLearner,
  resolveCourseHomePrimaryAction,
  type ActiveAttemptInput,
  type CourseHomeDTO,
  type CourseHomeExamDomainDTO,
  type CourseHomeMockExamDTO,
  type CourseHomePrimaryActionDTO,
  type InProgressLessonRecencyEntry,
  type ResolvePrimaryActionInput,
} from '@/lib/course/home-service';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import {
  applyLessonProgressActionForLearner,
  startOrResumeLessonSession,
} from '@/lib/lesson/session-service';
import {
  computeTopicMasteryBand,
  createNotStartedMastery,
  MASTERY_BAND_LABELS,
  type MasteryBand,
  type MasterySummaryDTO,
} from '@/lib/mastery';
import type { MockFirstAttemptSummaryDTO, OpenReviewFlagDTO } from '@/lib/mocks/types';
import type { RecallCourseHomeSummaryDTO } from '@/lib/recall/types';
import {
  createFixedClock,
  resetAllTestAdapters,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeMastery(
  band: MasteryBand,
  accuracyPct: number | null,
  correctSlots: number,
  coveredSlots: number,
  requiredSlots: number
): MasterySummaryDTO {
  return {
    band,
    bandLabel: MASTERY_BAND_LABELS[band],
    accuracyPct,
    correctSlots,
    coveredSlots,
    requiredSlots,
  };
}

function makeStep(overrides: Partial<ResultsTeachingStepDTO> = {}): ResultsTeachingStepDTO {
  const lessonId = overrides.lessonId ?? 'topic-1-1-lesson-1';
  const beatId = overrides.beatId ?? 'beat_2_stop';
  const beatIndex = overrides.beatIndex ?? 1;
  return {
    lessonId,
    lessonTitle: overrides.lessonTitle ?? 'Map a parcel-routing loop',
    beatId,
    beatIndex,
    stepNumber: overrides.stepNumber ?? beatIndex + 1,
    stepTitle: overrides.stepTitle ?? 'Stop only on end_turn',
    href: overrides.href ?? buildTeachingStepHref(lessonId, beatId),
  };
}

function makeMockFirstAttempt(
  attemptId: string,
  domainBreakdown: MockFirstAttemptSummaryDTO['domainBreakdown'],
  recordedAt = '2026-12-27T10:00:00.000Z'
): MockFirstAttemptSummaryDTO {
  const overallCorrect = domainBreakdown.reduce((s, r) => s + r.correct, 0);
  const overallTotal = domainBreakdown.reduce((s, r) => s + r.total, 0);
  const overallAccuracyPct =
    overallTotal > 0 ? Math.round((overallCorrect / overallTotal) * 1000) / 10 : 0;
  return {
    attemptId,
    overallCorrect,
    overallTotal,
    overallAccuracyPct,
    autoSubmittedOnExpiry: false,
    domainBreakdown,
    recordedAt,
    resultsUrl: `/attempts/${attemptId}/results`,
  };
}

function makeScenarioMockExams(options: {
  allFourCompleted: boolean;
  mock1Completed?: boolean;
}): CourseHomeMockExamDTO[] {
  const breakdown: MockFirstAttemptSummaryDTO['domainBreakdown'] = [
    {
      domainId: 'd1',
      code: 'D1',
      title: 'Agentic Architecture & Orchestration',
      weightPercent: 27,
      correct: 15,
      total: 16,
      accuracyPct: 93.8,
      belowThreshold: false,
    },
    {
      domainId: 'd2',
      code: 'D2',
      title: 'Tool Design & MCP Integration',
      weightPercent: 18,
      correct: 10,
      total: 11,
      accuracyPct: 90.9,
      belowThreshold: false,
    },
    {
      domainId: 'd3',
      code: 'D3',
      title: 'Claude Code Configuration & Workflows',
      weightPercent: 20,
      correct: 11,
      total: 12,
      accuracyPct: 91.7,
      belowThreshold: false,
    },
    {
      domainId: 'd4',
      code: 'D4',
      title: 'Prompt Engineering & Structured Output',
      weightPercent: 20,
      correct: 6,
      total: 12,
      accuracyPct: 50.0,
      belowThreshold: true,
    },
    {
      domainId: 'd5',
      code: 'D5',
      title: 'Context Management & Reliability',
      weightPercent: 15,
      correct: 8,
      total: 9,
      accuracyPct: 88.9,
      belowThreshold: false,
    },
  ];

  // Canonical #189 exam scenario archetypes are A1..A6.
  // Mock 1 covers A1, A2, A3, A4.
  // Mock 2 has only 1 unpracticed scenario (A5).
  // Mock 3 has 2 unpracticed scenarios (A5, A6) -> #189 chooses Mock 3 over Mock 2 once Mock 1 is done!
  // Mock 4 has only 1 unpracticed scenario (A6).
  const scenarioSets: Array<Array<{ id: string; archetype: string }>> = [
    [
      { id: 'sc_1a', archetype: 'A1' },
      { id: 'sc_1b', archetype: 'A2' },
      { id: 'sc_1c', archetype: 'A3' },
      { id: 'sc_1d', archetype: 'A4' },
    ],
    [
      { id: 'sc_2a', archetype: 'A1' },
      { id: 'sc_2b', archetype: 'A2' },
      { id: 'sc_2c', archetype: 'A3' },
      { id: 'sc_2d', archetype: 'A5' },
    ],
    [
      { id: 'sc_3a', archetype: 'A1' },
      { id: 'sc_3b', archetype: 'A4' },
      { id: 'sc_3c', archetype: 'A5' },
      { id: 'sc_3d', archetype: 'A6' },
    ],
    [
      { id: 'sc_4a', archetype: 'A2' },
      { id: 'sc_4b', archetype: 'A3' },
      { id: 'sc_4c', archetype: 'A4' },
      { id: 'sc_4d', archetype: 'A6' },
    ],
  ];

  return [1, 2, 3, 4].map((n, idx) => {
    const isCompleted =
      options.allFourCompleted || (Boolean(options.mock1Completed) && n === 1);
    return {
      formId: `mock-exam-${n}`,
      stableFormId: `mock-exam-${n}`,
      title: `Mock exam ${n}`,
      timeLimitSeconds: 7200,
      scenarioCount: 4,
      itemCount: 60,
      scenarios: scenarioSets[idx].map((sc, sIdx) => ({
        scenarioId: sc.id,
        archetype: sc.archetype,
        displayOrder: sIdx + 1,
      })),
      displayOrder: n,
      description: 'Full-length timed mock exam without the Tutor.',
      isPublished: true,
      href: `/mocks/mock-exam-${n}`,
      unlocked: true,
      firstAttemptScore: isCompleted
        ? makeMockFirstAttempt(`att_mock_${n}`, breakdown)
        : null,
      practiceCount: 0,
      isActiveAttempt: false,
      activeAttemptId: null,
    };
  });
}

function makeCourseHomeDto(
  primaryAction: CourseHomePrimaryActionDTO,
  examDomains: CourseHomeExamDomainDTO[],
  mockExams: CourseHomeMockExamDTO[],
  activeAttempt: CourseHomeDTO['activeAttempt'] = null
): CourseHomeDTO {
  const publishedTopics = examDomains.reduce((s, d) => s + d.topics.length, 0);
  const publishedLessons = examDomains.reduce((s, d) => s + d.totalLessons, 0);
  const completedLessons = examDomains.reduce((s, d) => s + d.completedLessons, 0);
  const inProgressLessons = examDomains.reduce((s, d) => s + d.inProgressLessons, 0);
  return {
    learnerId: 'lrn_190',
    contentReleaseId: 'rel_190',
    serverNow: '2026-12-28T18:00:00.000Z',
    activeAttempt,
    course: {
      courseId: 'ccar-f-v1.2',
      title: 'Claude Certified Architect — Foundations',
      examCode: 'CCAR-F',
      examGuideVersion: '1.2',
      summary: 'Interactive preparation course covering all five exam areas.',
    },
    primaryAction,
    openReviewFlags: examDomains.flatMap((d) => d.openReviewFlags),
    examDomains,
    mockExams,
    totals: {
      publishedTopics,
      publishedLessons,
      completedLessons,
      inProgressLessons,
    },
  };
}

function extractElementTextByTestId(html: string, testId: string): string | null {
  const re = new RegExp(`data-testid="${testId}"[^>]*>([\\s\\S]*?)<\\/[a-z0-9]+>`, 'i');
  const match = re.exec(html);
  if (!match) return null;
  return match[1]
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

const REVIEW_STEP_6 = makeStep({
  lessonId: 'topic-1-1-lesson-1',
  lessonTitle: 'Map a parcel-routing loop',
  beatId: 'beat_2_stop',
  beatIndex: 1,
  stepTitle: 'Stop only on end_turn',
});

const FIX_ROUND_2: ActiveFixRoundDTO = {
  roundId: 'fix_round_190',
  sourceAttemptId: 'att_mock_prev',
  sourceKind: 'mock_exam',
  currentIndex: 0,
  totalSteps: 3,
  currentStep: {
    lessonId: 'topic-2-1-lesson-1',
    beatId: 'beat_1_tools',
    stepTitle: 'Write sharp tool descriptions',
    lessonTitle: 'Design tools an agent picks right',
    href: '/lessons/topic-2-1-lesson-1?beat=beat_1_tools',
    reviewedAt: null,
  },
  steps: [
    {
      lessonId: 'topic-2-1-lesson-1',
      beatId: 'beat_1_tools',
      stepTitle: 'Write sharp tool descriptions',
      lessonTitle: 'Design tools an agent picks right',
      href: '/lessons/topic-2-1-lesson-1?beat=beat_1_tools',
      reviewedAt: null,
    },
  ],
};

const OPEN_FLAG_7: OpenReviewFlagDTO = {
  taskStatementId: '3.1',
  taskStatementTitle: 'Organize CLAUDE.md hierarchy',
  topicId: 'topic-3-1',
  topicTitle: 'Project rules in CLAUDE.md',
  domainId: 'd3',
  domainCode: 'D3',
  domainTitle: 'Claude Code Configuration & Workflows',
  lastCorrect: 1,
  lastTotal: 3,
  lastAccuracyPct: 33.3,
  sourceAttemptId: 'att_mock_1',
  sourceStableFormId: 'mock-exam-1',
  raisedAt: '2026-12-27T12:00:00.000Z',
  topicHref: '/topics/topic-3-1',
};

const ACTIVE_ATTEMPT_1: ActiveAttemptInput = {
  attemptId: 'att_live_190',
  formId: 'tt-2-1-end',
  formKind: 'topic_test',
  topicId: 'topic-2-1',
  title: 'Topic test: Tool design',
};

const RECALL_SUMMARY_4: RecallCourseHomeSummaryDTO = {
  dueCount: 3,
  remainingCount: 3,
  skippedToday: false,
  completedToday: false,
};

interface MatrixScenarioFlags {
  allFiveDomainsMastered: boolean;
  e1RunningTest: boolean;
  e2FixRound: boolean;
  e3LessonWorkedToday: boolean;
  e4RecallQuestions: boolean;
  e5OlderUnfinishedLesson: boolean;
  e6TopicTestBelow80: boolean;
  e7MockReviewSuggestion: boolean;
  e8SuggestedTopicTest: boolean;
  e9NextLesson: boolean;
  mockState: 'untouched_with_mock1_done' | 'all_four_done';
}

function buildMatrixInput(flags: MatrixScenarioFlags): ResolvePrimaryActionInput {
  const todayLocalDate = '2026-12-28';
  const completedTopicTestFormIds = new Set<string>();

  // Domain 1 has two topics:
  // - topic-1-1: carries Priority 6 when `e6TopicTestBelow80` is true (75% developing < 80%,
  //   which is compatible EVEN when d1 itself is Mastered because topic-1-2 has 100% -> d1 = 87.5% >= 80%!).
  // - topic-1-2: carries Priority 8 (due Topic Test tt-1-2-end) when `e8SuggestedTopicTest` is true.
  // Domain 2 carries Priority 9 (`topic-2-1-lesson-1`) when `e9NextLesson` is true, and holds
  // unfinished lessons for Priority 3 (`topic-2-1-lesson-1` worked today) or Priority 5 (`topic-5-1-lesson-1` older).
  // Domain 4 (`topic-4-1`) is the weakest Topic across all 4 Mock Exams (50% in mock domain breakdown) for Priority 11!

  const t11Mastery = flags.e6TopicTestBelow80
    ? makeMastery('developing', 75, 6, 8, 8)
    : makeMastery('mastered', 100, 8, 8, 8);
  const t12Mastery = flags.e8SuggestedTopicTest
    ? createNotStartedMastery(8)
    : makeMastery('mastered', 100, 8, 8, 8);

  const d1Mastery = flags.allFiveDomainsMastered
    ? makeMastery('mastered', flags.e6TopicTestBelow80 ? 87.5 : 100, flags.e6TopicTestBelow80 ? 14 : 16, 16, 16)
    : flags.e6TopicTestBelow80
      ? makeMastery('developing', 75, 6, 8, 16)
      : makeMastery('developing', 100, 8, 8, 16);

  const defaultOtherDomainMastery = flags.allFiveDomainsMastered
    ? makeMastery('mastered', 100, 8, 8, 8)
    : makeMastery('developing', 100, 4, 4, 8);
  const defaultOtherTopicMastery = flags.allFiveDomainsMastered
    ? makeMastery('mastered', 100, 8, 8, 8)
    : makeMastery('mastered', 100, 8, 8, 8);

  const d2LessonStatus: 'completed' | 'in_progress' | 'not_started' = flags.e3LessonWorkedToday
    ? 'in_progress'
    : flags.e9NextLesson
      ? 'not_started'
      : 'completed';
  const d5LessonStatus: 'completed' | 'in_progress' = flags.e5OlderUnfinishedLesson
    ? 'in_progress'
    : 'completed';

  const makeDomain = (
    domainId: string,
    code: string,
    title: string,
    weightPercent: number,
    displayOrder: number,
    mastery: MasterySummaryDTO,
    topics: CourseHomeExamDomainDTO['topics']
  ): CourseHomeExamDomainDTO => {
    const flagsForDomain = topics.flatMap((t) => t.openReviewFlags);
    return {
      domainId,
      code,
      title,
      plainLine: title,
      weightPercent,
      displayOrder,
      taskStatementRange: `${displayOrder}.1`,
      plannedTopicCount: topics.length,
      hasPublishedContent: true,
      totalLessons: topics.reduce((s, t) => s + t.totalLessons, 0),
      completedLessons: topics.reduce((s, t) => s + t.completedLessons, 0),
      inProgressLessons: topics.reduce((s, t) => s + t.inProgressLessons, 0),
      mastery,
      openReviewFlagCount: flagsForDomain.length,
      openReviewFlags: flagsForDomain,
      topics,
    };
  };

  const makeTopic = (params: {
    topicId: string;
    domainId: string;
    title: string;
    displayOrder: number;
    lessonId: string;
    lessonTitle: string;
    lessonStatus: 'not_started' | 'in_progress' | 'completed';
    testFormId: string;
    testTaken: boolean;
    testLatestAccuracyPct?: number | null;
    mostMissedStep?: ResultsTeachingStepDTO | null;
    mostMissedStepOpenedAfterTest?: boolean;
    mastery: MasterySummaryDTO;
    openReviewFlags?: OpenReviewFlagDTO[];
  }): CourseHomeExamDomainDTO['topics'][number] => {
    if (params.testTaken) {
      completedTopicTestFormIds.add(params.testFormId);
    }
    return {
      topicId: params.topicId,
      domainId: params.domainId,
      title: params.title,
      summary: '',
      displayOrder: params.displayOrder,
      taskStatementIds: [`${params.displayOrder}.1`],
      totalLessons: 1,
      completedLessons: params.lessonStatus === 'completed' ? 1 : 0,
      inProgressLessons: params.lessonStatus === 'in_progress' ? 1 : 0,
      notStartedLessons: params.lessonStatus === 'not_started' ? 1 : 0,
      topicTestCount: 1,
      hasSplitTopicTests: false,
      href: `/topics/${params.topicId}`,
      unlocked: true,
      mastery: params.mastery,
      openReviewFlags: params.openReviewFlags ?? [],
      lessons: [
        {
          lessonId: params.lessonId,
          title: params.lessonTitle,
          slug: params.lessonId,
          displayOrder: 1,
          isLab: false,
          status: params.lessonStatus,
          href: `/lessons/${params.lessonId}`,
          unlocked: true,
        },
      ],
      topicTests: [
        {
          formId: params.testFormId,
          stableFormId: params.testFormId,
          title: 'Topic test',
          formRole: 'end_of_topic',
          afterLessonId: null,
          displayOrder: 1,
          itemCount: 8,
          href: `/topics/${params.topicId}/tests/${params.testFormId}`,
          unlocked: true,
          completed: params.testTaken,
          latestAccuracyPct: params.testLatestAccuracyPct ?? (params.testTaken ? 100 : null),
          ...(params.mostMissedStep ? { mostMissedStep: params.mostMissedStep } : {}),
          ...(params.mostMissedStepOpenedAfterTest
            ? { mostMissedStepOpenedAfterTest: true }
            : {}),
        },
      ],
    };
  };

  const examDomains: CourseHomeExamDomainDTO[] = [
    makeDomain('d1', 'D1', 'Agentic Architecture & Orchestration', 27, 1, d1Mastery, [
      makeTopic({
        topicId: 'topic-1-1',
        domainId: 'd1',
        title: 'How agents loop',
        displayOrder: 1,
        lessonId: 'topic-1-1-lesson-1',
        lessonTitle: 'Map a parcel-routing loop',
        lessonStatus: 'completed',
        testFormId: 'tt-1-1-end',
        testTaken: true,
        testLatestAccuracyPct: flags.e6TopicTestBelow80 ? 75 : 100,
        mostMissedStep: flags.e6TopicTestBelow80 ? REVIEW_STEP_6 : null,
        mastery: t11Mastery,
      }),
      makeTopic({
        topicId: 'topic-1-2',
        domainId: 'd1',
        title: 'Teams of agents',
        displayOrder: 2,
        lessonId: 'topic-1-2-lesson-1',
        lessonTitle: 'Splitting work across subagents',
        lessonStatus: 'completed',
        testFormId: 'tt-1-2-end',
        testTaken: !flags.e8SuggestedTopicTest,
        testLatestAccuracyPct: flags.e8SuggestedTopicTest ? null : 100,
        mastery: t12Mastery,
      }),
    ]),
    makeDomain('d2', 'D2', 'Tool Design & MCP Integration', 18, 2, defaultOtherDomainMastery, [
      makeTopic({
        topicId: 'topic-2-1',
        domainId: 'd2',
        title: 'Tool design',
        displayOrder: 1,
        lessonId: 'topic-2-1-lesson-1',
        lessonTitle: 'Design tools an agent picks right',
        lessonStatus: d2LessonStatus,
        testFormId: 'tt-2-1-end',
        testTaken: true,
        mastery: defaultOtherTopicMastery,
      }),
    ]),
    makeDomain(
      'd3',
      'D3',
      'Claude Code Configuration & Workflows',
      20,
      3,
      defaultOtherDomainMastery,
      [
        makeTopic({
          topicId: 'topic-3-1',
          domainId: 'd3',
          title: 'Project rules in CLAUDE.md',
          displayOrder: 1,
          lessonId: 'topic-3-1-lesson-1',
          lessonTitle: 'Set project rules',
          lessonStatus: 'completed',
          testFormId: 'tt-3-1-end',
          testTaken: true,
          mastery: defaultOtherTopicMastery,
          openReviewFlags: flags.e7MockReviewSuggestion ? [OPEN_FLAG_7] : [],
        }),
      ]
    ),
    makeDomain(
      'd4',
      'D4',
      'Prompt Engineering & Structured Output',
      20,
      4,
      defaultOtherDomainMastery,
      [
        makeTopic({
          topicId: 'topic-4-1',
          domainId: 'd4',
          title: 'Structured JSON outputs',
          displayOrder: 1,
          lessonId: 'topic-4-1-lesson-1',
          lessonTitle: 'Validate structured output',
          lessonStatus: 'completed',
          testFormId: 'tt-4-1-end',
          testTaken: true,
          mastery: defaultOtherTopicMastery,
        }),
      ]
    ),
    makeDomain(
      'd5',
      'D5',
      'Context Management & Reliability',
      15,
      5,
      defaultOtherDomainMastery,
      [
        makeTopic({
          topicId: 'topic-5-1',
          domainId: 'd5',
          title: 'Long-context reliability',
          displayOrder: 1,
          lessonId: 'topic-5-1-lesson-1',
          lessonTitle: 'Keep long runs accurate',
          lessonStatus: d5LessonStatus,
          testFormId: 'tt-5-1-end',
          testTaken: true,
          mastery: defaultOtherTopicMastery,
        }),
      ]
    ),
  ];

  const inProgressLessonsByRecency: InProgressLessonRecencyEntry[] = [];
  if (flags.e3LessonWorkedToday) {
    inProgressLessonsByRecency.push({
      lessonId: 'topic-2-1-lesson-1',
      topicId: 'topic-2-1',
      title: 'Design tools an agent picks right',
      updatedAt: '2026-12-28T15:00:00.000Z',
      lastWorkedAt: '2026-12-28T15:00:00.000Z',
    });
  }
  if (flags.e5OlderUnfinishedLesson) {
    inProgressLessonsByRecency.push({
      lessonId: 'topic-5-1-lesson-1',
      topicId: 'topic-5-1',
      title: 'Keep long runs accurate',
      updatedAt: '2026-12-25T10:00:00.000Z',
      lastWorkedAt: '2026-12-25T10:00:00.000Z',
    });
  }

  const mockExams = makeScenarioMockExams({
    allFourCompleted: flags.mockState === 'all_four_done',
    mock1Completed: flags.mockState === 'untouched_with_mock1_done',
  });

  return {
    examDomains,
    mockExams,
    inProgressLessonsByRecency,
    activeAttempt: flags.e1RunningTest ? ACTIVE_ATTEMPT_1 : null,
    activeFixRound: flags.e2FixRound ? FIX_ROUND_2 : null,
    recallSummary: flags.e4RecallQuestions ? RECALL_SUMMARY_4 : null,
    todayLocalDate,
    calendarCtx: { timeZone: 'UTC' },
    completedTopicTestFormIds,
    openReviewFlags: flags.e7MockReviewSuggestion ? [OPEN_FLAG_7] : [],
    hasAnyMockResults: true,
    practicedScenarioArchetypes:
      flags.mockState === 'untouched_with_mock1_done'
        ? ['A1', 'A2', 'A3', 'A4']
        : ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'],
  };
}

function expectedPriorityWinner(flags: MatrixScenarioFlags): {
  entryNumber: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
  kind: CourseHomePrimaryActionDTO['kind'];
  ctaLabel: string;
  ctaHref: string;
  lessonId?: string | null;
  topicId?: string | null;
  formId?: string | null;
  mockFormId?: string | null;
} {
  if (flags.e1RunningTest) {
    return {
      entryNumber: 1,
      kind: 'resume_attempt',
      ctaLabel: 'Resume topic test',
      ctaHref: '/attempts/att_live_190',
      topicId: 'topic-2-1',
      formId: 'tt-2-1-end',
    };
  }
  if (flags.e2FixRound) {
    return {
      entryNumber: 2,
      kind: 'fix_round',
      ctaLabel: 'Go on',
      ctaHref: '/lessons/topic-2-1-lesson-1?beat=beat_1_tools',
    };
  }
  if (flags.e3LessonWorkedToday) {
    return {
      entryNumber: 3,
      kind: 'continue_lesson',
      ctaLabel: 'Continue lesson',
      ctaHref: '/lessons/topic-2-1-lesson-1',
      lessonId: 'topic-2-1-lesson-1',
      topicId: 'topic-2-1',
    };
  }
  if (flags.e4RecallQuestions) {
    return {
      entryNumber: 4,
      kind: 'recall_questions',
      ctaLabel: 'Answer 3 questions',
      ctaHref: '/questions',
    };
  }
  if (flags.e5OlderUnfinishedLesson) {
    return {
      entryNumber: 5,
      kind: 'continue_lesson',
      ctaLabel: 'Continue lesson',
      ctaHref: '/lessons/topic-5-1-lesson-1',
      lessonId: 'topic-5-1-lesson-1',
      topicId: 'topic-5-1',
    };
  }
  if (flags.e6TopicTestBelow80) {
    return {
      entryNumber: 6,
      kind: 'review_topic',
      ctaLabel: `Review Step: ${REVIEW_STEP_6.stepTitle}`,
      ctaHref: REVIEW_STEP_6.href,
      topicId: 'topic-1-1',
    };
  }
  if (flags.e7MockReviewSuggestion) {
    return {
      entryNumber: 7,
      kind: 'review_suggestion',
      ctaLabel: 'Review topic',
      ctaHref: '/topics/topic-3-1',
      topicId: 'topic-3-1',
    };
  }
  if (flags.e8SuggestedTopicTest) {
    return {
      entryNumber: 8,
      kind: flags.e9NextLesson ? 'take_topic_test' : 'all_lessons_completed',
      ctaLabel: 'Open topic test',
      ctaHref: '/topics/topic-1-2/tests/tt-1-2-end',
      topicId: 'topic-1-2',
      formId: 'tt-1-2-end',
    };
  }

  // All-5-Domains-Mastered rule: 10 and 11 come before 9!
  if (flags.allFiveDomainsMastered) {
    if (flags.mockState === 'untouched_with_mock1_done') {
      return {
        entryNumber: 10,
        kind: 'take_mock_exam',
        ctaLabel: 'Open mock exam',
        ctaHref: '/mocks/mock-exam-3', // #189 picks Mock 3 (4 unpracticed scenarios vs Mock 2's 2)
        mockFormId: 'mock-exam-3',
      };
    }
    return {
      entryNumber: 11,
      kind: 'post_mocks_polish',
      ctaLabel: 'Review topic',
      ctaHref: '/topics/topic-4-1',
      topicId: 'topic-4-1',
    };
  }

  if (flags.e9NextLesson) {
    return {
      entryNumber: 9,
      kind: 'next_lesson',
      ctaLabel: 'Start lesson',
      ctaHref: '/lessons/topic-2-1-lesson-1',
      lessonId: 'topic-2-1-lesson-1',
      topicId: 'topic-2-1',
    };
  }

  if (flags.mockState === 'untouched_with_mock1_done') {
    return {
      entryNumber: 10,
      kind: 'take_mock_exam',
      ctaLabel: 'Open mock exam',
      ctaHref: '/mocks/mock-exam-3',
      mockFormId: 'mock-exam-3',
    };
  }

  return {
    entryNumber: 11,
    kind: 'post_mocks_polish',
    ctaLabel: 'Review topic',
    ctaHref: '/topics/topic-4-1',
    topicId: 'topic-4-1',
  };
}

describe('Issue #190 — Course page top-block 11-entry priority table', () => {
  describe('Exhaustive combination table across all 11 entries (with & without 5 Mastered Exam Domains)', () => {
    const tailStates: Array<{
      name: string;
      e8SuggestedTopicTest: boolean;
      e9NextLesson: boolean;
      mockState: MatrixScenarioFlags['mockState'];
    }> = [
      {
        name: 'dueTest+nextLesson+mockAvailable',
        e8SuggestedTopicTest: true,
        e9NextLesson: true,
        mockState: 'untouched_with_mock1_done',
      },
      {
        name: 'noDueTest+nextLesson+mockAvailable',
        e8SuggestedTopicTest: false,
        e9NextLesson: true,
        mockState: 'untouched_with_mock1_done',
      },
      {
        name: 'noDueTest+nextLesson+allMocksDone',
        e8SuggestedTopicTest: false,
        e9NextLesson: true,
        mockState: 'all_four_done',
      },
      {
        name: 'noDueTest+allLessonsDone+mockAvailable',
        e8SuggestedTopicTest: false,
        e9NextLesson: false,
        mockState: 'untouched_with_mock1_done',
      },
      {
        name: 'noDueTest+allLessonsDone+allMocksDone',
        e8SuggestedTopicTest: false,
        e9NextLesson: false,
        mockState: 'all_four_done',
      },
    ];

    for (const allFiveDomainsMastered of [false, true]) {
      it(`verifies all 640 reachable combinations when allFiveDomainsMastered=${allFiveDomainsMastered}`, () => {
        let count = 0;

        for (let mask = 0; mask < 128; mask += 1) {
          const e1RunningTest = Boolean(mask & (1 << 0));
          const e2FixRound = Boolean(mask & (1 << 1));
          const e3LessonWorkedToday = Boolean(mask & (1 << 2));
          const e4RecallQuestions = Boolean(mask & (1 << 3));
          const e5OlderUnfinishedLesson = Boolean(mask & (1 << 4));
          const e6TopicTestBelow80 = Boolean(mask & (1 << 5));
          const e7MockReviewSuggestion = Boolean(mask & (1 << 6));

          for (const tail of tailStates) {
            count += 1;
            const flags: MatrixScenarioFlags = {
              allFiveDomainsMastered,
              e1RunningTest,
              e2FixRound,
              e3LessonWorkedToday,
              e4RecallQuestions,
              e5OlderUnfinishedLesson,
              e6TopicTestBelow80,
              e7MockReviewSuggestion,
              e8SuggestedTopicTest: tail.e8SuggestedTopicTest,
              e9NextLesson: tail.e9NextLesson,
              mockState: tail.mockState,
            };

            const desc = `mastered5=${allFiveDomainsMastered} mask=0b${mask.toString(2).padStart(7, '0')} tail=${tail.name}`;
            const input = buildMatrixInput(flags);
            const actual = resolveCourseHomePrimaryAction(input);
            const expected = expectedPriorityWinner(flags);

            expect(actual.kind, desc).toBe(expected.kind);
            expect(actual.ctaLabel, desc).toBe(expected.ctaLabel);
            expect(actual.ctaHref, desc).toBe(expected.ctaHref);
            expect(actual.secondaryActions, desc).toEqual([]);

            if (expected.lessonId !== undefined) {
              expect(actual.lessonId, desc).toBe(expected.lessonId);
            }
            if (expected.topicId !== undefined) {
              expect(actual.topicId, desc).toBe(expected.topicId);
            }
            if (expected.formId !== undefined) {
              expect(actual.formId, desc).toBe(expected.formId);
            }
            if (expected.mockFormId !== undefined) {
              expect(actual.mockFormId, desc).toBe(expected.mockFormId);
            }
          }
        }

        expect(count).toBe(640);
      });
    }

    it('respects recall skip/completion today (Entry 4) and learner-local calendar date for Entry 3 vs Entry 5', () => {
      // Learner in America/Los_Angeles (UTC-8 in December):
      // Server time is 2026-12-29T03:00:00Z -> local date is 2026-12-28.
      // Lesson worked at 2026-12-28T23:00:00Z (15:00 local Dec 28) IS today -> Entry 3 beats Entry 4!
      const baseToday = buildMatrixInput({
        allFiveDomainsMastered: false,
        e1RunningTest: false,
        e2FixRound: false,
        e3LessonWorkedToday: true,
        e4RecallQuestions: true,
        e5OlderUnfinishedLesson: true,
        e6TopicTestBelow80: true,
        e7MockReviewSuggestion: true,
        e8SuggestedTopicTest: true,
        e9NextLesson: true,
        mockState: 'untouched_with_mock1_done',
      });
      baseToday.todayLocalDate = '2026-12-28';
      baseToday.calendarCtx = { timeZone: 'America/Los_Angeles' };
      baseToday.inProgressLessonsByRecency = [
        {
          lessonId: 'topic-5-1-lesson-1',
          topicId: 'topic-5-1',
          title: 'Keep long runs accurate',
          updatedAt: '2026-12-28T07:59:00.000Z', // 23:59 Dec 27 local -> YESTERDAY!
          lastWorkedAt: '2026-12-28T07:59:00.000Z',
        },
        {
          lessonId: 'topic-2-1-lesson-1',
          topicId: 'topic-2-1',
          title: 'Design tools an agent picks right',
          updatedAt: '2026-12-28T08:05:00.000Z', // 00:05 Dec 28 local -> TODAY!
          lastWorkedAt: '2026-12-28T08:05:00.000Z',
        },
      ];
      expect(resolveCourseHomePrimaryAction(baseToday)).toMatchObject({
        kind: 'continue_lesson',
        lessonId: 'topic-2-1-lesson-1',
      });

      // Remove today's lesson -> older lesson (23:59 Dec 27 local) loses to Entry 4 (recall questions)!
      baseToday.inProgressLessonsByRecency = [baseToday.inProgressLessonsByRecency[0]];
      expect(resolveCourseHomePrimaryAction(baseToday)).toMatchObject({
        kind: 'recall_questions',
        ctaHref: '/questions',
      });

      // If Entry 4 was skipped today -> falls through to Entry 5 (older unfinished Lesson)!
      expect(
        resolveCourseHomePrimaryAction({
          ...baseToday,
          recallSummary: { ...RECALL_SUMMARY_4, skippedToday: true },
        })
      ).toMatchObject({
        kind: 'continue_lesson',
        lessonId: 'topic-5-1-lesson-1',
      });

      // If Entry 4 was completed today -> falls through to Entry 5 (older unfinished Lesson)!
      expect(
        resolveCourseHomePrimaryAction({
          ...baseToday,
          recallSummary: { ...RECALL_SUMMARY_4, completedToday: true, remainingCount: 0 },
        })
      ).toMatchObject({
        kind: 'continue_lesson',
        lessonId: 'topic-5-1-lesson-1',
      });
    });

    it('renders strictly ONE primary action in CourseHomeView for each of the 11 winning entries with zero extra boxes, links, or counts for waiting entries', () => {
      const winningRows: Array<{
        entryNumber: number;
        flags: MatrixScenarioFlags;
      }> = [
        {
          entryNumber: 1,
          flags: {
            allFiveDomainsMastered: false,
            e1RunningTest: true,
            e2FixRound: true,
            e3LessonWorkedToday: true,
            e4RecallQuestions: true,
            e5OlderUnfinishedLesson: true,
            e6TopicTestBelow80: true,
            e7MockReviewSuggestion: true,
            e8SuggestedTopicTest: true,
            e9NextLesson: true,
            mockState: 'untouched_with_mock1_done',
          },
        },
        {
          entryNumber: 2,
          flags: {
            allFiveDomainsMastered: false,
            e1RunningTest: false,
            e2FixRound: true,
            e3LessonWorkedToday: true,
            e4RecallQuestions: true,
            e5OlderUnfinishedLesson: true,
            e6TopicTestBelow80: true,
            e7MockReviewSuggestion: true,
            e8SuggestedTopicTest: true,
            e9NextLesson: true,
            mockState: 'untouched_with_mock1_done',
          },
        },
        {
          entryNumber: 3,
          flags: {
            allFiveDomainsMastered: false,
            e1RunningTest: false,
            e2FixRound: false,
            e3LessonWorkedToday: true,
            e4RecallQuestions: true,
            e5OlderUnfinishedLesson: true,
            e6TopicTestBelow80: true,
            e7MockReviewSuggestion: true,
            e8SuggestedTopicTest: true,
            e9NextLesson: true,
            mockState: 'untouched_with_mock1_done',
          },
        },
        {
          entryNumber: 4,
          flags: {
            allFiveDomainsMastered: false,
            e1RunningTest: false,
            e2FixRound: false,
            e3LessonWorkedToday: false,
            e4RecallQuestions: true,
            e5OlderUnfinishedLesson: true,
            e6TopicTestBelow80: true,
            e7MockReviewSuggestion: true,
            e8SuggestedTopicTest: true,
            e9NextLesson: true,
            mockState: 'untouched_with_mock1_done',
          },
        },
        {
          entryNumber: 5,
          flags: {
            allFiveDomainsMastered: false,
            e1RunningTest: false,
            e2FixRound: false,
            e3LessonWorkedToday: false,
            e4RecallQuestions: false,
            e5OlderUnfinishedLesson: true,
            e6TopicTestBelow80: true,
            e7MockReviewSuggestion: true,
            e8SuggestedTopicTest: true,
            e9NextLesson: true,
            mockState: 'untouched_with_mock1_done',
          },
        },
        {
          entryNumber: 6,
          flags: {
            allFiveDomainsMastered: false,
            e1RunningTest: false,
            e2FixRound: false,
            e3LessonWorkedToday: false,
            e4RecallQuestions: false,
            e5OlderUnfinishedLesson: false,
            e6TopicTestBelow80: true,
            e7MockReviewSuggestion: true,
            e8SuggestedTopicTest: true,
            e9NextLesson: true,
            mockState: 'untouched_with_mock1_done',
          },
        },
        {
          entryNumber: 7,
          flags: {
            allFiveDomainsMastered: false,
            e1RunningTest: false,
            e2FixRound: false,
            e3LessonWorkedToday: false,
            e4RecallQuestions: false,
            e5OlderUnfinishedLesson: false,
            e6TopicTestBelow80: false,
            e7MockReviewSuggestion: true,
            e8SuggestedTopicTest: true,
            e9NextLesson: true,
            mockState: 'untouched_with_mock1_done',
          },
        },
        {
          entryNumber: 8,
          flags: {
            allFiveDomainsMastered: false,
            e1RunningTest: false,
            e2FixRound: false,
            e3LessonWorkedToday: false,
            e4RecallQuestions: false,
            e5OlderUnfinishedLesson: false,
            e6TopicTestBelow80: false,
            e7MockReviewSuggestion: false,
            e8SuggestedTopicTest: true,
            e9NextLesson: true,
            mockState: 'untouched_with_mock1_done',
          },
        },
        {
          entryNumber: 9,
          flags: {
            allFiveDomainsMastered: false,
            e1RunningTest: false,
            e2FixRound: false,
            e3LessonWorkedToday: false,
            e4RecallQuestions: false,
            e5OlderUnfinishedLesson: false,
            e6TopicTestBelow80: false,
            e7MockReviewSuggestion: false,
            e8SuggestedTopicTest: false,
            e9NextLesson: true,
            mockState: 'untouched_with_mock1_done',
          },
        },
        {
          entryNumber: 10,
          flags: {
            allFiveDomainsMastered: true,
            e1RunningTest: false,
            e2FixRound: false,
            e3LessonWorkedToday: false,
            e4RecallQuestions: false,
            e5OlderUnfinishedLesson: false,
            e6TopicTestBelow80: false,
            e7MockReviewSuggestion: false,
            e8SuggestedTopicTest: false,
            e9NextLesson: true, // skipped because all 5 domains are Mastered!
            mockState: 'untouched_with_mock1_done',
          },
        },
        {
          entryNumber: 11,
          flags: {
            allFiveDomainsMastered: true,
            e1RunningTest: false,
            e2FixRound: false,
            e3LessonWorkedToday: false,
            e4RecallQuestions: false,
            e5OlderUnfinishedLesson: false,
            e6TopicTestBelow80: false,
            e7MockReviewSuggestion: false,
            e8SuggestedTopicTest: false,
            e9NextLesson: true, // skipped because all 5 domains are Mastered!
            mockState: 'all_four_done',
          },
        },
      ];

      for (const row of winningRows) {
        const input = buildMatrixInput(row.flags);
        const action = resolveCourseHomePrimaryAction(input);
        const expected = expectedPriorityWinner(row.flags);
        expect(expected.entryNumber).toBe(row.entryNumber);

        const activeAttemptDto: CourseHomeDTO['activeAttempt'] = row.flags.e1RunningTest
          ? {
              attemptId: ACTIVE_ATTEMPT_1.attemptId,
              formId: ACTIVE_ATTEMPT_1.formId,
              formKind: ACTIVE_ATTEMPT_1.formKind,
              topicId: ACTIVE_ATTEMPT_1.topicId ?? null,
              title: ACTIVE_ATTEMPT_1.title,
              resumeUrl: `/attempts/${ACTIVE_ATTEMPT_1.attemptId}`,
              startedAt: '2026-12-28T17:50:00.000Z',
              expiresAt: null,
              remainingSeconds: null,
            }
          : null;

        const dto = makeCourseHomeDto(
          action,
          input.examDomains as CourseHomeExamDomainDTO[],
          input.mockExams as CourseHomeMockExamDTO[],
          activeAttemptDto
        );
        const html = renderToStaticMarkup(
          React.createElement(CourseHomeView, {
            data: dto,
            learnerEmail: 'learner@example.com',
          })
        );

        const desc = `Entry ${row.entryNumber} (${action.kind})`;
        // Strictly ONE primary button on the entire Course page
        const primaryMatches = html.match(/class="[^"]*\bbtn-primary\b[^"]*"/g) ?? [];
        expect(primaryMatches, desc).toHaveLength(1);
        expect(extractElementTextByTestId(html, 'primary-action-cta'), desc).toBe(
          expected.ctaLabel
        );
        expect(html, desc).toContain(`href="${expected.ctaHref}"`);

        // Strictly NO leaked controls from non-winning entries!
        if (row.entryNumber === 1) {
          expect(html, desc).toContain('data-testid="course-home-abandon-trigger"');
        } else {
          expect(html, desc).not.toContain('data-testid="course-home-abandon-trigger"');
        }
        if (row.entryNumber === 2) {
          expect(html, desc).toContain('data-testid="course-stop-fix-round"');
        } else {
          expect(html, desc).not.toContain('data-testid="course-stop-fix-round"');
        }
        if (row.entryNumber === 4) {
          expect(html, desc).toContain('data-testid="course-skip-recall-today"');
        } else {
          expect(html, desc).not.toContain('data-testid="course-skip-recall-today"');
        }
      }
    });
  });

  describe('Priority 6 (< 80% threshold, opened-step clearing, lowest-score tie-breaking, unchanged mastery bands)', () => {
    it('keeps Topic Mastery bands unchanged (<65% Needs review, 65%-79% Almost there, >=80% Mastered) while raising ONLY Priority 6 to < 80%', () => {
      // Verify mastery bands themselves did NOT change
      expect(computeTopicMasteryBand({ correctSlots: 64, coveredSlots: 100, requiredSlots: 100 })).toMatchObject({
        band: 'needs_review',
        bandLabel: 'Needs review',
        accuracyPct: 64,
      });
      expect(computeTopicMasteryBand({ correctSlots: 65, coveredSlots: 100, requiredSlots: 100 })).toMatchObject({
        band: 'developing',
        bandLabel: 'Almost there',
        accuracyPct: 65,
      });
      expect(computeTopicMasteryBand({ correctSlots: 799, coveredSlots: 1000, requiredSlots: 1000 })).toMatchObject({
        band: 'developing',
        bandLabel: 'Almost there',
        accuracyPct: 79.9,
      });
      expect(computeTopicMasteryBand({ correctSlots: 800, coveredSlots: 1000, requiredSlots: 1000 })).toMatchObject({
        band: 'mastered',
        bandLabel: 'Mastered',
        accuracyPct: 80,
      });

      const boundaryCases: Array<{
        desc: string;
        mastery: MasterySummaryDTO;
        latestAccuracyPct: number;
        shouldTriggerPriority6: boolean;
      }> = [
        {
          desc: '50.0% needs_review -> triggers Priority 6',
          mastery: computeTopicMasteryBand({ correctSlots: 4, coveredSlots: 8, requiredSlots: 8 }),
          latestAccuracyPct: 50,
          shouldTriggerPriority6: true,
        },
        {
          desc: '64.9% needs_review -> triggers Priority 6',
          mastery: computeTopicMasteryBand({ correctSlots: 649, coveredSlots: 1000, requiredSlots: 1000 }),
          latestAccuracyPct: 64.9,
          shouldTriggerPriority6: true,
        },
        {
          desc: '65.0% developing (Almost there) -> triggers Priority 6 (#190 raises limit from 65% to 80%)',
          mastery: computeTopicMasteryBand({ correctSlots: 65, coveredSlots: 100, requiredSlots: 100 }),
          latestAccuracyPct: 65,
          shouldTriggerPriority6: true,
        },
        {
          desc: '75.0% developing (Almost there) -> triggers Priority 6',
          mastery: computeTopicMasteryBand({ correctSlots: 6, coveredSlots: 8, requiredSlots: 8 }),
          latestAccuracyPct: 75,
          shouldTriggerPriority6: true,
        },
        {
          desc: '79.9% developing (upper boundary below 80%) -> triggers Priority 6',
          mastery: computeTopicMasteryBand({ correctSlots: 799, coveredSlots: 1000, requiredSlots: 1000 }),
          latestAccuracyPct: 79.9,
          shouldTriggerPriority6: true,
        },
        {
          desc: '80.0% mastered (exact 80% boundary) -> does NOT trigger Priority 6',
          mastery: computeTopicMasteryBand({ correctSlots: 800, coveredSlots: 1000, requiredSlots: 1000 }),
          latestAccuracyPct: 80,
          shouldTriggerPriority6: false,
        },
        {
          desc: '80.0% developing due to partial slot coverage (4/5 of 10 slots) -> does NOT trigger Priority 6',
          mastery: computeTopicMasteryBand({ correctSlots: 4, coveredSlots: 5, requiredSlots: 10 }),
          latestAccuracyPct: 80,
          shouldTriggerPriority6: false,
        },
        {
          desc: '83.3% developing due to partial slot coverage (5/6 of 12 slots) -> does NOT trigger Priority 6',
          mastery: computeTopicMasteryBand({ correctSlots: 5, coveredSlots: 6, requiredSlots: 12 }),
          latestAccuracyPct: 83.3,
          shouldTriggerPriority6: false,
        },
      ];

      for (const tc of boundaryCases) {
        const input = buildMatrixInput({
          allFiveDomainsMastered: false,
          e1RunningTest: false,
          e2FixRound: false,
          e3LessonWorkedToday: false,
          e4RecallQuestions: false,
          e5OlderUnfinishedLesson: false,
          e6TopicTestBelow80: false,
          e7MockReviewSuggestion: true,
          e8SuggestedTopicTest: false,
          e9NextLesson: true,
          mockState: 'untouched_with_mock1_done',
        });

        const t11 = input.examDomains[0].topics[0];
        t11.mastery = tc.mastery;
        t11.topicTests[0].completed = true;
        t11.topicTests[0].latestAccuracyPct = tc.latestAccuracyPct;
        t11.topicTests[0].mostMissedStep = REVIEW_STEP_6;

        const action = resolveCourseHomePrimaryAction(input);
        if (tc.shouldTriggerPriority6) {
          expect(action.kind, tc.desc).toBe('review_topic');
          expect(action.topicId, tc.desc).toBe('topic-1-1');
          expect(action.ctaLabel, tc.desc).toBe(`Review Step: ${REVIEW_STEP_6.stepTitle}`);
        } else {
          // Falls cleanly through to Priority 7 (Mock review suggestion)
          expect(action.kind, tc.desc).toBe('review_suggestion');
          expect(action.topicId, tc.desc).toBe('topic-3-1');
        }
      }
    });

    it('picks the lowest-scoring < 80% Topic first, and opening its Step advances to the next-lowest < 80% Topic and then to Priority 7', () => {
      const input = buildMatrixInput({
        allFiveDomainsMastered: false,
        e1RunningTest: false,
        e2FixRound: false,
        e3LessonWorkedToday: false,
        e4RecallQuestions: false,
        e5OlderUnfinishedLesson: false,
        e6TopicTestBelow80: false,
        e7MockReviewSuggestion: true,
        e8SuggestedTopicTest: false,
        e9NextLesson: true,
        mockState: 'untouched_with_mock1_done',
      });

      const step1 = makeStep({
        lessonId: 'topic-1-1-lesson-1',
        beatId: 'beat_1',
        beatIndex: 0,
        stepTitle: 'Step from 75% topic',
      });
      const step2 = makeStep({
        lessonId: 'topic-2-1-lesson-1',
        beatId: 'beat_2',
        beatIndex: 1,
        stepTitle: 'Step from 50% topic',
      });
      const step3 = makeStep({
        lessonId: 'topic-4-1-lesson-1',
        beatId: 'beat_3',
        beatIndex: 2,
        stepTitle: 'Step from 66.7% topic',
      });

      // Topic 1.1 = 75% (developing), Topic 2.1 = 50% (needs_review), Topic 4.1 = 66.7% (developing)
      input.examDomains[0].topics[0].mastery = makeMastery('developing', 75, 6, 8, 8);
      input.examDomains[0].topics[0].topicTests[0].latestAccuracyPct = 75;
      input.examDomains[0].topics[0].topicTests[0].mostMissedStep = step1;

      input.examDomains[1].topics[0].mastery = makeMastery('needs_review', 50, 4, 8, 8);
      input.examDomains[1].topics[0].topicTests[0].latestAccuracyPct = 50;
      input.examDomains[1].topics[0].topicTests[0].mostMissedStep = step2;

      input.examDomains[3].topics[0].mastery = makeMastery('developing', 66.7, 4, 6, 6);
      input.examDomains[3].topics[0].topicTests[0].latestAccuracyPct = 66.7;
      input.examDomains[3].topics[0].topicTests[0].mostMissedStep = step3;

      // 1. Lowest score (50% on topic-2-1) wins
      expect(resolveCourseHomePrimaryAction(input)).toMatchObject({
        kind: 'review_topic',
        topicId: 'topic-2-1',
        description: 'You got 50% on the topic test',
        ctaLabel: 'Review Step: Step from 50% topic',
        ctaHref: step2.href,
      });

      // 2. Learner opens Step from topic-2-1 -> clears topic-2-1; next lowest (66.7% on topic-4-1) wins!
      input.examDomains[1].topics[0].topicTests[0].mostMissedStepOpenedAfterTest = true;
      expect(resolveCourseHomePrimaryAction(input)).toMatchObject({
        kind: 'review_topic',
        topicId: 'topic-4-1',
        description: 'You got 66.7% on the topic test',
        ctaLabel: 'Review Step: Step from 66.7% topic',
        ctaHref: step3.href,
      });

      // 3. Learner opens Step from topic-4-1 -> clears topic-4-1; remaining (75% on topic-1-1) wins!
      input.examDomains[3].topics[0].topicTests[0].mostMissedStepOpenedAfterTest = true;
      expect(resolveCourseHomePrimaryAction(input)).toMatchObject({
        kind: 'review_topic',
        topicId: 'topic-1-1',
        description: 'You got 75% on the topic test',
        ctaLabel: 'Review Step: Step from 75% topic',
        ctaHref: step1.href,
      });

      // 4. Learner opens Step from topic-1-1 -> all Priority 6 cleared; Priority 7 (Mock review suggestion) wins!
      input.examDomains[0].topics[0].topicTests[0].mostMissedStepOpenedAfterTest = true;
      expect(resolveCourseHomePrimaryAction(input)).toMatchObject({
        kind: 'review_suggestion',
        topicId: 'topic-3-1',
      });
    });

    it('handles split 2-test Topics: cleared mid-topic test does not block unreviewed end-of-topic test, and reaching >= 80% clears Priority 6', () => {
      const input = buildMatrixInput({
        allFiveDomainsMastered: false,
        e1RunningTest: false,
        e2FixRound: false,
        e3LessonWorkedToday: false,
        e4RecallQuestions: false,
        e5OlderUnfinishedLesson: false,
        e6TopicTestBelow80: false,
        e7MockReviewSuggestion: true,
        e8SuggestedTopicTest: false,
        e9NextLesson: true,
        mockState: 'untouched_with_mock1_done',
      });

      const midStep = makeStep({
        lessonId: 'topic-1-1-lesson-1',
        beatId: 'beat_mid',
        beatIndex: 0,
        stepTitle: 'Mid-topic step',
      });
      const endStep = makeStep({
        lessonId: 'topic-1-1-lesson-1',
        beatId: 'beat_end',
        beatIndex: 2,
        stepTitle: 'End-of-topic step',
      });

      const topic = input.examDomains[0].topics[0];
      topic.hasSplitTopicTests = true;
      topic.topicTestCount = 2;
      topic.mastery = makeMastery('needs_review', 58.3, 7, 12, 12);
      topic.topicTests = [
        {
          formId: 'tt-1-1-mid',
          stableFormId: 'tt-1-1-mid',
          title: 'Topic test 1 of 2',
          formRole: 'mid_topic',
          afterLessonId: 'topic-1-1-lesson-1',
          displayOrder: 1,
          itemCount: 6,
          href: '/topics/topic-1-1/tests/tt-1-1-mid',
          unlocked: true,
          completed: true,
          latestAccuracyPct: 50,
          mostMissedStep: midStep,
          mostMissedStepOpenedAfterTest: true, // already reviewed after mid-topic test
        },
        {
          formId: 'tt-1-1-end',
          stableFormId: 'tt-1-1-end',
          title: 'Topic test 2 of 2',
          formRole: 'end_of_topic',
          afterLessonId: null,
          displayOrder: 2,
          itemCount: 6,
          href: '/topics/topic-1-1/tests/tt-1-1-end',
          unlocked: true,
          completed: true,
          latestAccuracyPct: 66.7,
          mostMissedStep: endStep,
          mostMissedStepOpenedAfterTest: false, // newly missed on end-of-topic test!
        },
      ];
      input.completedTopicTestFormIds = new Set([
        ...(input.completedTopicTestFormIds ?? []),
        'tt-1-1-mid',
        'tt-1-1-end',
      ]);

      // Mid-topic test (50%) was already opened, so unreviewed end-of-topic test (66.7%) surfaces!
      expect(resolveCourseHomePrimaryAction(input)).toMatchObject({
        kind: 'review_topic',
        topicId: 'topic-1-1',
        ctaLabel: 'Review Step: End-of-topic step',
        ctaHref: endStep.href,
      });

      // If Topic's score reaches >= 80% (e.g. end-of-topic test retaken at 100%, overall 10/12 = 83.3%),
      // Priority 6 clears even if mid-topic test had not been opened!
      topic.topicTests[0].mostMissedStepOpenedAfterTest = false;
      topic.topicTests[0].latestAccuracyPct = 66.7;
      topic.topicTests[1].latestAccuracyPct = 100;
      topic.mastery = makeMastery('mastered', 83.3, 10, 12, 12);
      expect(resolveCourseHomePrimaryAction(input)).toMatchObject({
        kind: 'review_suggestion',
        topicId: 'topic-3-1',
      });
    });
  });

  describe('Priority 10 (#189 unpracticed-scenario Mock Exam selection)', () => {
    it('chooses the unsubmitted Mock Exam with the most unpracticed scenarios (tie-broken by order) both with <5 and with 5 Mastered Domains', () => {
      for (const allFiveDomainsMastered of [false, true]) {
        const input = buildMatrixInput({
          allFiveDomainsMastered,
          e1RunningTest: false,
          e2FixRound: false,
          e3LessonWorkedToday: false,
          e4RecallQuestions: false,
          e5OlderUnfinishedLesson: false,
          e6TopicTestBelow80: false,
          e7MockReviewSuggestion: false,
          e8SuggestedTopicTest: false,
          e9NextLesson: allFiveDomainsMastered, // skipped only when all 5 domains mastered
          mockState: 'untouched_with_mock1_done',
        });

        // Mock 1 is done (A1, A2, A3, A4).
        // Mock 2 has 1 unpracticed scenario (A5), Mock 3 has 2 unpracticed scenarios (A5, A6), Mock 4 has 1 (A6).
        // Priority 10 MUST pick Mock 3!
        expect(resolveCourseHomePrimaryAction(input)).toMatchObject({
          kind: 'take_mock_exam',
          headline: 'Mock exam 3',
          ctaLabel: 'Open mock exam',
          ctaHref: '/mocks/mock-exam-3',
          mockFormId: 'mock-exam-3',
        });

        // Once all 6 scenarios (A1..A6) are practiced, Mock 2, 3, and 4 tie at 0 unpracticed -> first in order (Mock 2) wins!
        const tied = resolveCourseHomePrimaryAction({
          ...input,
          practicedScenarioArchetypes: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6'],
        });
        expect(tied).toMatchObject({
          kind: 'take_mock_exam',
          headline: 'Mock exam 2',
          ctaHref: '/mocks/mock-exam-2',
          mockFormId: 'mock-exam-2',
        });
      }
    });
  });

  describe('DB integration: 65%-79% Topic Test triggers Priority 6, opening that Step clears it, retaking below 80% re-triggers it, reaching >= 80% clears it', () => {
    let db: IsolatedTestDatabase;
    const prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    };

    beforeAll(async () => {
      db = await createIsolatedTestDatabase('spec5_190_test');
      process.env.DATABASE_URL = db.connectionString;
      process.env.DATABASE_URL_UNPOOLED = db.connectionString;
      await runMigrations({ connectionString: db.connectionString });
      const release = {
        releaseId: 'rel_spec5_190',
        namespace: 'ns_spec5_190',
        actor: 'test-190',
        databaseUrl: db.connectionString,
      };
      await publishRelease({
        dir: path.resolve(REPO_ROOT, 'content/fixtures/milestone-1'),
        ...release,
      });
      await activateRelease(release);
    });

    afterEach(() => {
      resetAllTestAdapters();
    });

    afterAll(async () => {
      resetAllTestAdapters();
      await closeDbPools();
      process.env.DATABASE_URL = prevEnv.DATABASE_URL;
      process.env.DATABASE_URL_UNPOOLED = prevEnv.DATABASE_URL_UNPOOLED;
      await db.drop();
    });

    it('surfaces 75% (developing) Topic Test at Priority 6, clears it once the Step is opened after the test (surviving navigation), re-triggers on a new <80% retake, and clears at >=80%', async () => {
      const pool = await getDbPool();
      const lrn = await dbQuery<{ id: string }>(
        `INSERT INTO learners (workos_user_id, email)
         VALUES ('wos_spec5_190', 'spec5-190@example.com')
         RETURNING id`
      );
      const learnerId = lrn.rows[0].id;

      // Start clock on Day 1 morning so all initial Lesson progress precedes the Topic Test.
      setServerClock(createFixedClock('2026-12-27T08:00:00.000Z'));

      // Complete all lessons in topic-1-3 and create a completed lesson session on topic-1-3-lesson-3.
      const lessonRows = await dbQuery<{ lesson_id: string }>(
        `SELECT lesson_id FROM lessons WHERE content_release_id = 'rel_spec5_190' AND topic_id = 'topic-1-3' ORDER BY display_order ASC`
      );
      for (const row of lessonRows.rows) {
        await dbQuery(
          `INSERT INTO lesson_progress (learner_id, lesson_id, status, current_beat_index, total_beats, completed_beats_json, completed_at, updated_at)
           VALUES ($1, $2, 'completed', 3, 4, '[0,1,2,3]', $3, $3)`,
          [learnerId, row.lesson_id, new Date('2026-12-27T08:00:00.000Z')]
        );
      }

      // Open a real lesson session on topic-1-3-lesson-3 and place it in `complete` view at beat 3
      // (mirroring a learner who just finished the lesson before taking the Topic Test).
      const initialLessonSession = await startOrResumeLessonSession({
        learnerId,
        lessonId: 'topic-1-3-lesson-3',
        deferPreload: true,
      });
      if (!initialLessonSession.ok) throw new Error('start lesson session failed');
      const lessonSessionId = initialLessonSession.context.session.id;
      await dbQuery(
        `UPDATE tutor_sessions
            SET lesson_view = 'complete',
                current_beat_index = 3,
                updated_at = $2
          WHERE id = $1`,
        [lessonSessionId, new Date('2026-12-27T08:05:00.000Z')]
      );

      // Inspect tt-1-3-end items and wire Item 3 to beat_3 (index 2) of topic-1-3-lesson-3.
      const formItemsRes = await dbQuery<{
        position: number;
        item_id: string;
        correct_option_id: string;
      }>(
        `SELECT fi.display_order AS position, fi.item_id, ik.correct_option_id
           FROM form_items fi
           JOIN item_keys ik ON ik.content_release_id = fi.content_release_id AND ik.item_id = fi.item_id
          WHERE fi.content_release_id = 'rel_spec5_190'
            AND fi.form_id = 'tt-1-3-end'
          ORDER BY fi.display_order ASC`
      );
      const items = formItemsRes.rows;
      expect(items.length).toBeGreaterThanOrEqual(4);

      const beatRes = await dbQuery<{
        blueprint_json: {
          teaching_beats: Array<{ beat_id: string; learner?: { title?: string }; title?: string }>;
        };
      }>(
        `SELECT blueprint_json FROM lessons WHERE content_release_id = 'rel_spec5_190' AND lesson_id = 'topic-1-3-lesson-3'`
      );
      const beats = beatRes.rows[0].blueprint_json.teaching_beats;
      const beat3Index = Math.min(2, beats.length - 1);
      const beat3 = beats[beat3Index];
      const beat3Title = beat3.learner?.title || beat3.title || `Step ${beat3Index + 1}`;
      const beatLastIndex = beats.length - 1;
      const beatLast = beats[beatLastIndex];
      const beatLastTitle = beatLast.learner?.title || beatLast.title || `Step ${beatLastIndex + 1}`;

      // Map the final item(s) to beat3 so answering 75% right (missing the last 25%) misses beat3.
      const correctTargetCount = Math.floor(items.length * 0.75); // e.g. 3/4 = 75% or 6/8 = 75%
      expect((correctTargetCount / items.length) * 100).toBeGreaterThanOrEqual(65);
      expect((correctTargetCount / items.length) * 100).toBeLessThan(80);

      const correctItemIds = items.slice(0, correctTargetCount).map((it) => it.item_id);
      const missedItemIds = items.slice(correctTargetCount).map((it) => it.item_id);

      await dbQuery(
        `UPDATE items SET teaching_steps_json = '[]'::jsonb WHERE content_release_id = 'rel_spec5_190' AND item_id = ANY($1::text[])`,
        [items.map((it) => it.item_id)]
      );
      await dbQuery(
        `UPDATE items SET teaching_steps_json = $1::jsonb WHERE content_release_id = 'rel_spec5_190' AND item_id = ANY($2::text[])`,
        [
          JSON.stringify([{ lesson_id: 'topic-1-3-lesson-3', beat_id: beat3.beat_id }]),
          missedItemIds,
        ]
      );

      const answerItems = async (attemptId: string, itemIdsToGetRight: string[]) => {
        const keyByItemId = new Map(items.map((it) => [it.item_id, it.correct_option_id]));
        const attItems = await dbQuery<{ item_position: number; item_id: string }>(
          `SELECT item_position, item_id FROM attempt_items WHERE attempt_id = $1`,
          [attemptId]
        );
        for (const row of attItems.rows) {
          if (!itemIdsToGetRight.includes(row.item_id)) continue;
          await saveAttemptResponse({
            learnerId,
            attemptId,
            itemPosition: Number(row.item_position),
            selectedOptionId: keyByItemId.get(row.item_id)!,
            flagged: false,
            sequenceRev: 1,
          });
        }
      };

      // Day 1 at 10:00 UTC: take tt-1-3-end and score 75% (developing band, < 80%) missing beat3.
      setServerClock(createFixedClock('2026-12-27T10:00:00.000Z'));
      const run1 = await startAssessmentAttempt({
        learnerId,
        formId: 'tt-1-3-end',
        clientCalendar: { timeZone: 'UTC' },
      });
      if (!('attemptId' in run1)) throw new Error('run1 start failed');
      expect(run1.isPractice).toBe(false);
      await answerItems(run1.attemptId, correctItemIds);
      await submitAttempt({ learnerId, attemptId: run1.attemptId });

      // Course home MUST trigger Priority 6 even though Topic band is `developing` (65%-79%)!
      const homeBeforeOpen = await getCourseHomeForLearner(pool, learnerId, {
        calendarCtx: { timeZone: 'UTC' },
      });
      const topic13 = homeBeforeOpen.examDomains
        .flatMap((d) => d.topics)
        .find((t) => t.topicId === 'topic-1-3');
      expect(topic13?.mastery.band).toBe('developing');
      expect(topic13?.mastery.bandLabel).toBe('Almost there');
      expect(homeBeforeOpen.primaryAction).toMatchObject({
        kind: 'review_topic',
        topicId: 'topic-1-3',
        ctaLabel: `Review Step: ${beat3Title}`,
        ctaHref: `/lessons/topic-1-3-lesson-3?beat=${encodeURIComponent(beat3.beat_id)}`,
      });

      // Day 1 at 10:05 UTC: Learner opens beat3 via go_to_beat -> Priority 6 clears!
      setServerClock(createFixedClock('2026-12-27T10:05:00.000Z'));
      const openBeat3 = await applyLessonProgressActionForLearner({
        sessionId: lessonSessionId,
        learnerId,
        mutation: { action: 'go_to_beat', beatIndex: beat3Index },
        calendarCtx: { timeZone: 'UTC' },
      });
      expect(openBeat3.ok).toBe(true);

      const homeAfterOpen = await getCourseHomeForLearner(pool, learnerId, {
        calendarCtx: { timeZone: 'UTC' },
      });
      expect(homeAfterOpen.primaryAction.kind).not.toBe('review_topic');

      // Day 1 at 10:06 UTC: Learner moves to Step 1 (beat 0) -> Priority 6 STAYS cleared
      // because beat3's step-opener message timestamp is after the test!
      setServerClock(createFixedClock('2026-12-27T10:06:00.000Z'));
      const moveAway = await applyLessonProgressActionForLearner({
        sessionId: lessonSessionId,
        learnerId,
        mutation: { action: 'go_to_beat', beatIndex: 0 },
        calendarCtx: { timeZone: 'UTC' },
      });
      expect(moveAway.ok).toBe(true);

      const homeAfterMovingAway = await getCourseHomeForLearner(pool, learnerId, {
        calendarCtx: { timeZone: 'UTC' },
      });
      expect(homeAfterMovingAway.primaryAction.kind).not.toBe('review_topic');

      // Day 2 at 10:00 UTC: Re-map missed items to the LAST beat (beatLast) and put session back on
      // `complete` at beatLastIndex to also exercise the same-beat `complete -> step` open signal!
      await dbQuery(
        `UPDATE items SET teaching_steps_json = $1::jsonb WHERE content_release_id = 'rel_spec5_190' AND item_id = ANY($2::text[])`,
        [
          JSON.stringify([{ lesson_id: 'topic-1-3-lesson-3', beat_id: beatLast.beat_id }]),
          missedItemIds,
        ]
      );
      await dbQuery(
        `UPDATE tutor_sessions
            SET lesson_view = 'complete',
                current_beat_index = $2,
                updated_at = $3
          WHERE id = $1`,
        [lessonSessionId, beatLastIndex, new Date('2026-12-28T09:00:00.000Z')]
      );

      setServerClock(createFixedClock('2026-12-28T10:00:00.000Z'));
      const run2 = await startAssessmentAttempt({
        learnerId,
        formId: 'tt-1-3-end',
        clientCalendar: { timeZone: 'UTC' },
      });
      if (!('attemptId' in run2)) throw new Error('run2 start failed');
      expect(run2.isPractice).toBe(false);
      await answerItems(run2.attemptId, correctItemIds);
      await submitAttempt({ learnerId, attemptId: run2.attemptId });

      // New counting run at < 80% RE-ACTIVATES Priority 6 pointing to beatLast!
      const homeAfterRetakeBelow80 = await getCourseHomeForLearner(pool, learnerId, {
        calendarCtx: { timeZone: 'UTC' },
      });
      expect(homeAfterRetakeBelow80.primaryAction).toMatchObject({
        kind: 'review_topic',
        topicId: 'topic-1-3',
        ctaLabel: `Review Step: ${beatLastTitle}`,
      });

      // Opening beatLast from `complete` (same beat index -> Signal B) clears Priority 6!
      setServerClock(createFixedClock('2026-12-28T10:05:00.000Z'));
      const openBeatLast = await applyLessonProgressActionForLearner({
        sessionId: lessonSessionId,
        learnerId,
        mutation: { action: 'go_to_beat', beatIndex: beatLastIndex },
        calendarCtx: { timeZone: 'UTC' },
      });
      expect(openBeatLast.ok).toBe(true);

      const homeAfterOpenBeatLast = await getCourseHomeForLearner(pool, learnerId, {
        calendarCtx: { timeZone: 'UTC' },
      });
      expect(homeAfterOpenBeatLast.primaryAction.kind).not.toBe('review_topic');

      // Day 3 at 10:00 UTC: Retake and score 100% (>= 80%) -> Topic Mastered, Priority 6 stays clear!
      setServerClock(createFixedClock('2026-12-29T10:00:00.000Z'));
      const run3 = await startAssessmentAttempt({
        learnerId,
        formId: 'tt-1-3-end',
        clientCalendar: { timeZone: 'UTC' },
      });
      if (!('attemptId' in run3)) throw new Error('run3 start failed');
      expect(run3.isPractice).toBe(false);
      await answerItems(
        run3.attemptId,
        items.map((it) => it.item_id)
      );
      await submitAttempt({ learnerId, attemptId: run3.attemptId });

      const homeAfterMastery = await getCourseHomeForLearner(pool, learnerId, {
        calendarCtx: { timeZone: 'UTC' },
      });
      const topic13Mastered = homeAfterMastery.examDomains
        .flatMap((d) => d.topics)
        .find((t) => t.topicId === 'topic-1-3');
      expect(topic13Mastered?.mastery.band).toBe('mastered');
      expect(homeAfterMastery.primaryAction.kind).not.toBe('review_topic');
    });
  });
});
