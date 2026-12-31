import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const mockedRouter = vi.hoisted(() => ({
  push: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  usePathname: () => '/course',
  useRouter: () => mockedRouter,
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

import {
  CourseHomeView,
  resolveOpenExamDomainId,
} from '@/components/course/CourseHomeView';
import { CourseOverviewView } from '@/components/course/CourseOverviewView';
import {
  startFixRoundForAttempt,
  stopFixRound,
} from '@/lib/assessments/fix-rounds';
import {
  getAttemptForLearner,
  saveAttemptResponse,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import type { ActiveFixRoundDTO } from '@/lib/assessments/types';
import {
  getCourseHomeForLearner,
  resolveCourseHomePrimaryAction,
  type CourseHomeDTO,
  type CourseHomeExamDomainDTO,
  type CourseHomeMockExamDTO,
  type CourseHomePrimaryActionDTO,
  type CourseHomeTopicSummaryDTO,
} from '@/lib/course/home-service';
import { upsertLearnerByWorkOsUserId } from '@/lib/db/learners';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import {
  createNotStartedMastery,
  type MasterySummaryDTO,
} from '@/lib/mastery/types';
import { resetAllTestAdapters } from '@/lib/testing/adapters';
import {
  createIsolatedTestDatabase,
  type IsolatedTestDatabase,
} from '../helpers/pg-test-db';
import {
  loadReleaseAnswerKeys,
  seedFullMockExamCourseRelease,
  type ItemKeyMeta,
} from '../mocks/mock-fixture';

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

function extractElementTextByTestId(html: string, testId: string): string | null {
  const regex = new RegExp(
    `<([a-z0-9]+)[^>]*data-testid="${testId}"[^>]*>([\\s\\S]*?)<\\/\\1>`,
    'i'
  );
  const match = regex.exec(html);
  return match ? stripHtml(match[2]) : null;
}

function extractElementTextById(html: string, id: string): string | null {
  const regex = new RegExp(
    `<([a-z0-9]+)[^>]*id="${id}"[^>]*>([\\s\\S]*?)<\\/\\1>`,
    'i'
  );
  const match = regex.exec(html);
  return match ? stripHtml(match[2]) : null;
}

function extractExpandedDomainIds(html: string): string[] {
  const ids: string[] = [];
  const regex = /<details\b[^>]*>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const tag = match[0];
    const idMatch = /data-testid="exam-domain-(d\d+)"/.exec(tag);
    if (idMatch && /\sopen(?:\s|=|>)/i.test(tag)) {
      ids.push(idMatch[1]);
    }
  }
  return ids;
}

function extractNextRowIds(html: string): string[] {
  const out: string[] = [];
  const rowRegex =
    /data-testid="(topic-content-(?:lesson|test)-[^"]+)"[\s\S]*?(?=<li[^>]*data-testid="topic-content-|<\/ol>|<\/ul>)/g;
  let match: RegExpExecArray | null;
  while ((match = rowRegex.exec(html)) !== null) {
    const rowId = match[1];
    const rowHtml = match[0];
    if (/>\s*Next\s*</i.test(rowHtml)) {
      out.push(rowId);
    }
  }
  return out;
}

function extractCurriculumHtml(html: string): string {
  const idx = html.indexOf('data-testid="exam-domains-section"');
  expect(idx).toBeGreaterThan(-1);
  return html.slice(idx);
}

function makeMastery(
  band: MasterySummaryDTO['band'],
  accuracyPct: number | null,
  correctSlots = 0,
  coveredSlots = 0,
  requiredSlots = 6
): MasterySummaryDTO {
  const bandLabel: Record<MasterySummaryDTO['band'], string> = {
    not_started: 'Not started',
    needs_review: 'Needs review',
    developing: 'Almost there',
    mastered: 'Mastered',
  };
  return {
    band,
    bandLabel: bandLabel[band],
    accuracyPct,
    correctSlots,
    coveredSlots,
    requiredSlots,
  };
}

function makeCourseFixture(): {
  examDomains: CourseHomeExamDomainDTO[];
  mockExams: CourseHomeMockExamDTO[];
} {
  const makeTopic = (
    topicId: string,
    domainId: string,
    title: string,
    lessonIds: string[],
    testId: string,
    opts?: {
      lessonStatuses?: Partial<
        Record<string, 'not_started' | 'in_progress' | 'completed'>
      >;
      mastery?: MasterySummaryDTO;
      testCompleted?: boolean;
      testAccuracyPct?: number | null;
    }
  ): CourseHomeTopicSummaryDTO => {
    const lessons = lessonIds.map((lessonId, idx) => ({
      lessonId,
      title: `Lesson title ${lessonId}`,
      slug: lessonId,
      displayOrder: idx + 1,
      isLab: false,
      status: opts?.lessonStatuses?.[lessonId] ?? 'not_started',
      href: `/lessons/${lessonId}`,
      unlocked: true as const,
    }));
    const completedLessons = lessons.filter((l) => l.status === 'completed').length;
    const inProgressLessons = lessons.filter((l) => l.status === 'in_progress').length;
    return {
      topicId,
      domainId,
      title,
      summary: `${title} summary`,
      displayOrder: 1,
      taskStatementIds: ['1.1'],
      totalLessons: lessons.length,
      completedLessons,
      inProgressLessons,
      notStartedLessons: lessons.length - completedLessons - inProgressLessons,
      topicTestCount: 1,
      hasSplitTopicTests: false,
      href: `/topics/${topicId}`,
      unlocked: true,
      mastery: opts?.mastery ?? createNotStartedMastery(6),
      openReviewFlags: [],
      lessons,
      topicTests: [
        {
          formId: testId,
          stableFormId: testId,
          title: 'Topic test',
          formRole: 'end_of_topic',
          afterLessonId: null,
          displayOrder: 1,
          itemCount: 6,
          href: `/topics/${topicId}/tests/${testId}`,
          unlocked: true,
          completed: opts?.testCompleted ?? false,
          latestAccuracyPct: opts?.testAccuracyPct ?? null,
        },
      ],
    };
  };

  const makeDomain = (
    domainId: string,
    code: string,
    title: string,
    plainLine: string,
    weightPercent: number,
    displayOrder: number,
    topic: CourseHomeTopicSummaryDTO
  ): CourseHomeExamDomainDTO => ({
    domainId,
    code,
    title,
    plainLine,
    weightPercent,
    displayOrder,
    taskStatementRange: `${displayOrder}.1–${displayOrder}.3`,
    plannedTopicCount: 1,
    hasPublishedContent: true,
    totalLessons: topic.totalLessons,
    completedLessons: topic.completedLessons,
    inProgressLessons: topic.inProgressLessons,
    mastery: topic.mastery,
    openReviewFlagCount: 0,
    openReviewFlags: [],
    topics: [topic],
  });

  const examDomains: CourseHomeExamDomainDTO[] = [
    makeDomain(
      'd1',
      'D1',
      'Agentic Architecture & Orchestration',
      'How agents work, alone and in teams',
      27,
      1,
      makeTopic('topic-1-1', 'd1', 'Agentic loops', ['topic-1-1-lesson-1'], 'tt-1-1-end')
    ),
    makeDomain(
      'd2',
      'D2',
      'Tool Design & MCP Integration',
      'Giving Claude tools and connecting external servers',
      18,
      2,
      makeTopic('topic-2-1', 'd2', 'Designing tools', ['topic-2-1-lesson-1'], 'tt-2-1-end')
    ),
    makeDomain(
      'd3',
      'D3',
      'Claude Code Configuration & Workflows',
      'Setting up Claude Code rules, hooks, and CI',
      20,
      3,
      makeTopic('topic-3-1', 'd3', 'Memory files', ['topic-3-1-lesson-1'], 'tt-3-1-end')
    ),
    makeDomain(
      'd4',
      'D4',
      'Prompt Engineering & Structured Output',
      'Writing reliable prompts and structured schemas',
      20,
      4,
      makeTopic('topic-4-1', 'd4', 'Structured outputs', ['topic-4-1-lesson-1'], 'tt-4-1-end')
    ),
    makeDomain(
      'd5',
      'D5',
      'Context Management & Reliability',
      'Keeping long sessions fast and accurate',
      15,
      5,
      makeTopic('topic-5-1', 'd5', 'Context windows', ['topic-5-1-lesson-1'], 'tt-5-1-end')
    ),
  ];

  const mockExams: CourseHomeMockExamDTO[] = [1, 2, 3, 4].map((n) => ({
    formId: `mock-exam-${n}`,
    stableFormId: `mock-exam-${n}`,
    title: `Mock exam ${n}`,
    timeLimitSeconds: 7200,
    scenarioCount: 4,
    itemCount: 60,
    displayOrder: n,
    description: 'Full-length timed mock exam.',
    isPublished: true,
    href: `/mocks/mock-exam-${n}`,
    unlocked: true,
    firstAttemptScore: null,
    practiceCount: 0,
    isActiveAttempt: false,
    activeAttemptId: null,
  }));

  return { examDomains, mockExams };
}

function makeCourseHomeDTO(params: {
  examDomains: CourseHomeExamDomainDTO[];
  mockExams: CourseHomeMockExamDTO[];
  primaryAction: CourseHomePrimaryActionDTO;
}): CourseHomeDTO {
  const publishedTopics = params.examDomains.reduce((sum, d) => sum + d.topics.length, 0);
  const publishedLessons = params.examDomains.reduce((sum, d) => sum + d.totalLessons, 0);
  const completedLessons = params.examDomains.reduce(
    (sum, d) => sum + d.completedLessons,
    0
  );
  const inProgressLessons = params.examDomains.reduce(
    (sum, d) => sum + d.inProgressLessons,
    0
  );
  return {
    learnerId: 'lrn_test_165',
    contentReleaseId: 'rel_test_165',
    serverNow: '2026-12-28T12:00:00.000Z',
    activeAttempt: null,
    course: {
      courseId: 'ccar-f-v1.2',
      title: 'Claude Certified Architect – Foundations',
      examCode: 'CCAR-F',
      examGuideVersion: '1.2',
      summary: 'Interactive preparation course.',
    },
    primaryAction: params.primaryAction,
    openReviewFlags: [],
    examDomains: params.examDomains,
    mockExams: params.mockExams,
    totals: {
      publishedTopics,
      publishedLessons,
      completedLessons,
      inProgressLessons,
    },
  };
}

function makeActiveFixRound(overrides?: Partial<ActiveFixRoundDTO>): ActiveFixRoundDTO {
  const currentStep = overrides?.currentStep ?? {
    lessonId: 'topic-4-1-lesson-1',
    beatId: 'beat_2',
    stepTitle: 'Enforce strict JSON schemas with retries',
    lessonTitle: 'Structured outputs and validation loops',
    href: '/lessons/topic-4-1-lesson-1?step=2',
    reviewedAt: null,
  };
  return {
    roundId: 'frnd_secret_internal_12345',
    sourceAttemptId: 'att_source_12345',
    sourceKind: 'mock_exam',
    currentIndex: 2,
    totalSteps: 8,
    currentStep,
    steps: Array.from({ length: 8 }, (_, idx) => ({
      ...currentStep,
      beatId: `beat_${idx + 1}`,
      reviewedAt: idx < 2 ? '2026-12-28T11:55:00.000Z' : null,
    })),
    ...overrides,
  };
}

async function takeAndSubmitForm(params: {
  learnerId: string;
  formId: string;
  answerKeys: Map<string, ItemKeyMeta>;
  answerAllWrong?: boolean;
}): Promise<string> {
  const started = await startAssessmentAttempt({
    learnerId: params.learnerId,
    formId: params.formId,
    action: 'start',
  });
  if (!started.ok) {
    throw new Error(`Failed to start ${params.formId}: ${started.error}`);
  }
  const attempt = await getAttemptForLearner(params.learnerId, started.attemptId);
  if (!attempt) {
    throw new Error(`Failed to load attempt ${started.attemptId}`);
  }
  for (const item of attempt.items) {
    const key = params.answerKeys.get(item.itemId);
    if (!key) continue;
    const option = params.answerAllWrong
      ? item.options.find((o) => o.optionId !== key.correctOptionId) ?? item.options[0]
      : item.options.find((o) => o.optionId === key.correctOptionId) ?? item.options[0];
    const saved = await saveAttemptResponse({
      learnerId: params.learnerId,
      attemptId: attempt.attemptId,
      itemPosition: item.itemPosition,
      selectedOptionId: option.optionId,
      flagged: false,
      sequenceRev: 1,
    });
    if (!saved.ok) {
      throw new Error(`Failed to save response: ${saved.error}`);
    }
  }
  const submitted = await submitAttempt({
    learnerId: params.learnerId,
    attemptId: attempt.attemptId,
  });
  if (!submitted.ok) {
    throw new Error(`Failed to submit ${params.formId}: ${submitted.error}`);
  }
  return attempt.attemptId;
}

describe('Fix Rounds (#165) — Course Home priority, layout, invariance & overview', () => {
  afterEach(() => {
    mockedRouter.push.mockReset();
    mockedRouter.refresh.mockReset();
  });

  it('enforces priority order resume_attempt > fix_round > continue_lesson and overrides every non-attempt primary action', () => {
    const activeFixRound = makeActiveFixRound();

    // 1. resume_attempt beats fix_round
    {
      const { examDomains, mockExams } = makeCourseFixture();
      const action = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [
          {
            lessonId: 'topic-1-1-lesson-1',
            topicId: 'topic-1-1',
            title: 'Lesson 1.1',
            updatedAt: '2026-12-28T11:00:00.000Z',
          },
        ],
        activeAttempt: {
          attemptId: 'att_live_1',
          formId: 'tt-1-1-end',
          formKind: 'topic_test',
          topicId: 'topic-1-1',
          title: 'Topic test',
        },
        activeFixRound,
      });
      expect(action.kind).toBe('resume_attempt');
      expect(action.attemptId).toBe('att_live_1');
      expect(action.fixRoundId).toBeUndefined();
    }

    // 2. fix_round beats continue_lesson
    {
      const { examDomains, mockExams } = makeCourseFixture();
      examDomains[0].topics[0].lessons[0].status = 'in_progress';
      examDomains[0].topics[0].inProgressLessons = 1;
      examDomains[0].inProgressLessons = 1;
      const action = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [
          {
            lessonId: 'topic-1-1-lesson-1',
            topicId: 'topic-1-1',
            title: 'Lesson 1.1',
            updatedAt: '2026-12-28T11:00:00.000Z',
          },
        ],
        activeFixRound,
      });
      expect(action.kind).toBe('fix_round');
      expect(action.isBrandNewLearner).toBe(false);
      expect(action.label).toBe('Fix 3 of 8');
      expect(action.headline).toBe(activeFixRound.currentStep.stepTitle);
      expect(action.description).toBe(activeFixRound.currentStep.lessonTitle);
      expect(action.ctaLabel).toBe('Go on');
      expect(action.ctaHref).toBe(activeFixRound.currentStep.href);
      expect(action.fixRoundId).toBe(activeFixRound.roundId);
      expect(action.lessonId).toBe('topic-1-1-lesson-1');
      expect(action.topicId).toBe('topic-1-1');
      expect(action.listNextStep).toEqual({
        kind: 'lesson',
        id: 'topic-1-1-lesson-1',
      });
      expect(action.secondaryActions).toEqual([]);
    }

    // 3. fix_round beats start_lesson
    {
      const { examDomains, mockExams } = makeCourseFixture();
      const action = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
        activeFixRound,
      });
      expect(action.kind).toBe('fix_round');
      expect(action.lessonId).toBe('topic-1-1-lesson-1');
      expect(action.topicId).toBe('topic-1-1');
      expect(action.listNextStep).toEqual({
        kind: 'lesson',
        id: 'topic-1-1-lesson-1',
      });
    }

    // 4. fix_round beats next_lesson
    {
      const { examDomains, mockExams } = makeCourseFixture();
      examDomains[0].topics[0].lessons[0].status = 'completed';
      examDomains[0].topics[0].completedLessons = 1;
      examDomains[0].completedLessons = 1;
      examDomains[0].topics[0].topicTests[0].completed = true;
      const action = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: new Set(['tt-1-1-end']),
        activeFixRound,
      });
      expect(action.kind).toBe('fix_round');
      expect(action.lessonId).toBe('topic-2-1-lesson-1');
      expect(action.topicId).toBe('topic-2-1');
      expect(action.listNextStep).toEqual({
        kind: 'lesson',
        id: 'topic-2-1-lesson-1',
      });
    }

    // 5. fix_round beats review_topic and preserves listNextStep
    {
      const { examDomains, mockExams } = makeCourseFixture();
      examDomains[0].topics[0].lessons[0].status = 'completed';
      examDomains[0].topics[0].completedLessons = 1;
      examDomains[0].completedLessons = 1;
      examDomains[0].topics[0].mastery = makeMastery('needs_review', 50, 3, 6, 6);
      examDomains[0].mastery = makeMastery('needs_review', 50, 3, 6, 6);
      examDomains[0].topics[0].topicTests[0].completed = true;
      examDomains[0].topics[0].topicTests[0].latestAccuracyPct = 50;
      const fallback = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: new Set(['tt-1-1-end']),
      });
      expect(fallback.kind).toBe('review_topic');
      const withRound = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: new Set(['tt-1-1-end']),
        activeFixRound,
      });
      expect(withRound.kind).toBe('fix_round');
      expect(withRound.topicId).toBe(fallback.topicId);
      expect(withRound.lessonId).toBe(fallback.lessonId);
      expect(withRound.listNextStep).toEqual(fallback.listNextStep);
    }

    // 6. fix_round beats review_suggestion and preserves taskStatementId + topicId
    {
      const { examDomains, mockExams } = makeCourseFixture();
      const action = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
        openReviewFlags: [
          {
            domainId: 'd2',
            domainCode: 'D2',
            domainTitle: 'Tool Design & MCP Integration',
            topicId: 'topic-2-1',
            topicTitle: 'Designing tools',
            topicHref: '/topics/topic-2-1',
            taskStatementId: '2.1',
            taskStatementTitle: 'Tool schemas',
            lastCorrect: 1,
            lastTotal: 3,
            lastAccuracyPct: 33.3,
            raisedAt: '2026-12-28T10:00:00.000Z',
            sourceAttemptId: 'att_mock_1',
            sourceStableFormId: 'mock-exam-1',
          },
        ],
        activeFixRound,
      });
      expect(action.kind).toBe('fix_round');
      expect(action.topicId).toBe('topic-2-1');
      expect(action.taskStatementId).toBe('2.1');
      expect(action.listNextStep).toBeNull();
    }

    // 7. fix_round beats take_topic_test and preserves formId + listNextStep
    {
      const { examDomains, mockExams } = makeCourseFixture();
      examDomains[0].topics[0].lessons[0].status = 'completed';
      examDomains[0].topics[0].completedLessons = 1;
      examDomains[0].completedLessons = 1;
      const action = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
        activeFixRound,
      });
      expect(action.kind).toBe('fix_round');
      expect(action.topicId).toBe('topic-1-1');
      expect(action.formId).toBe('tt-1-1-end');
      expect(action.listNextStep).toEqual({
        kind: 'topic_test',
        id: 'tt-1-1-end',
      });
    }

    // 8. fix_round beats take_mock_exam and keeps all domains closed
    {
      const { examDomains, mockExams } = makeCourseFixture();
      for (const domain of examDomains) {
        domain.mastery = makeMastery('mastered', 90, 6, 6, 6);
        for (const topic of domain.topics) {
          topic.mastery = makeMastery('mastered', 90, 6, 6, 6);
          topic.completedLessons = topic.totalLessons;
          topic.notStartedLessons = 0;
          topic.lessons[0].status = 'completed';
          topic.topicTests[0].completed = true;
        }
        domain.completedLessons = domain.totalLessons;
      }
      const action = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: new Set(
          examDomains.flatMap((d) => d.topics.flatMap((t) => t.topicTests.map((tt) => tt.formId)))
        ),
        activeFixRound,
      });
      expect(action.kind).toBe('fix_round');
      expect(action.mockFormId).toBe('mock-exam-1');
      expect(action.topicId).toBeNull();
      expect(action.lessonId).toBeNull();
      expect(action.listNextStep).toBeNull();
      expect(
        resolveOpenExamDomainId({
          examDomains,
          primaryAction: action,
          activeAttempt: null,
        })
      ).toBeNull();
    }

    // 9. fix_round beats post_mocks_polish and preserves weakest topicId + mockFormId
    {
      const { examDomains, mockExams } = makeCourseFixture();
      for (const domain of examDomains) {
        domain.mastery = makeMastery('mastered', 90, 6, 6, 6);
        for (const topic of domain.topics) {
          topic.mastery = makeMastery('mastered', 90, 6, 6, 6);
          topic.completedLessons = topic.totalLessons;
          topic.notStartedLessons = 0;
          topic.lessons[0].status = 'completed';
          topic.topicTests[0].completed = true;
        }
        domain.completedLessons = domain.totalLessons;
      }
      for (const mock of mockExams) {
        mock.firstAttemptScore = {
          attemptId: `att_${mock.formId}`,
          overallCorrect: 48,
          overallTotal: 60,
          overallAccuracyPct: 80,
          autoSubmittedOnExpiry: false,
          recordedAt: '2026-12-28T09:00:00.000Z',
          resultsUrl: `/attempts/att_${mock.formId}/results`,
          domainBreakdown: [
            {
              domainId: 'd3',
              code: 'D3',
              title: 'Claude Code Configuration & Workflows',
              weightPercent: 20,
              correct: 6,
              total: 12,
              accuracyPct: 50,
              belowThreshold: true,
            },
          ],
        };
      }
      const fallback = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: new Set(
          examDomains.flatMap((d) => d.topics.flatMap((t) => t.topicTests.map((tt) => tt.formId)))
        ),
      });
      expect(fallback.kind).toBe('post_mocks_polish');
      const withRound = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: new Set(
          examDomains.flatMap((d) => d.topics.flatMap((t) => t.topicTests.map((tt) => tt.formId)))
        ),
        activeFixRound,
      });
      expect(withRound.kind).toBe('fix_round');
      expect(withRound.topicId).toBe(fallback.topicId);
      expect(withRound.mockFormId).toBe(fallback.mockFormId);
      expect(withRound.listNextStep).toBeNull();
    }
  });

  it('renders the exact 3 lines, Go on CTA, and inline Stop this round link inside the same .action-row without internal IDs or confirm UI', () => {
    const { examDomains, mockExams } = makeCourseFixture();
    const activeFixRound = makeActiveFixRound();
    const primaryAction = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams,
      inProgressLessonsByRecency: [],
      activeFixRound,
    });
    const html = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: makeCourseHomeDTO({ examDomains, mockExams, primaryAction }),
        learnerEmail: 'learner@example.com',
      })
    );

    expect(html).toContain('data-priority-kind="fix_round"');
    expect(extractElementTextByTestId(html, 'course-home-primary-label')).toBe(
      'Fix 3 of 8'
    );
    expect(extractElementTextById(html, 'course-home-headline')).toBe(
      activeFixRound.currentStep.stepTitle
    );
    expect(extractElementTextByTestId(html, 'course-home-primary-description')).toBe(
      activeFixRound.currentStep.lessonTitle
    );
    expect(extractElementTextByTestId(html, 'primary-action-cta')).toBe('Go on');
    expect(html).toContain(`href="${activeFixRound.currentStep.href}"`);

    const actionRowMatch = /<div class="[^"]*\baction-row\b[^"]*">([\s\S]*?)<\/div>/.exec(html);
    expect(actionRowMatch).not.toBeNull();
    const actionRowHtml = actionRowMatch![1];
    expect(actionRowHtml).toContain('data-testid="primary-action-cta"');
    expect(actionRowHtml).toContain('data-testid="course-stop-fix-round"');
    expect(actionRowHtml).toMatch(/<button[^>]*class="[^"]*\bbtn-quiet\b[^"]*"/);
    expect(stripHtml(actionRowHtml)).toContain('Stop this round');

    expect(html).not.toContain('course-home-abandon-confirm-panel');
    expect(html).not.toContain('Confirm');
    expect(html).not.toContain(activeFixRound.roundId);
    expect(html).not.toContain(activeFixRound.sourceAttemptId);
  });

  it('keeps the rendered curriculum list open Domain and Next badge 100% identical with vs without an active fix round in a different Domain', () => {
    const activeFixRound = makeActiveFixRound({
      currentStep: {
        lessonId: 'topic-4-1-lesson-1',
        beatId: 'beat_2',
        stepTitle: 'Validate strict JSON output',
        lessonTitle: 'Structured outputs',
        href: '/lessons/topic-4-1-lesson-1?step=2',
        reviewedAt: null,
      },
    });

    // Case A: unfinished lesson in Domain 1 while fix round points to Domain 4
    {
      const { examDomains, mockExams } = makeCourseFixture();
      examDomains[0].topics[0].lessons[0].status = 'in_progress';
      examDomains[0].topics[0].inProgressLessons = 1;
      examDomains[0].inProgressLessons = 1;
      const inProgress = [
        {
          lessonId: 'topic-1-1-lesson-1',
          topicId: 'topic-1-1',
          title: 'Lesson 1.1',
          updatedAt: '2026-12-28T11:00:00.000Z',
        },
      ];

      const withoutRound = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: inProgress,
      });
      const withRound = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: inProgress,
        activeFixRound,
      });

      const htmlWithout = renderToStaticMarkup(
        React.createElement(CourseHomeView, {
          data: makeCourseHomeDTO({
            examDomains,
            mockExams,
            primaryAction: withoutRound,
          }),
          learnerEmail: 'learner@example.com',
        })
      );
      const htmlWith = renderToStaticMarkup(
        React.createElement(CourseHomeView, {
          data: makeCourseHomeDTO({
            examDomains,
            mockExams,
            primaryAction: withRound,
          }),
          learnerEmail: 'learner@example.com',
        })
      );

      expect(extractExpandedDomainIds(htmlWithout)).toEqual(['d1']);
      expect(extractExpandedDomainIds(htmlWith)).toEqual(['d1']);
      expect(extractNextRowIds(htmlWithout)).toEqual([
        'topic-content-lesson-topic-1-1-lesson-1',
      ]);
      expect(extractNextRowIds(htmlWith)).toEqual([
        'topic-content-lesson-topic-1-1-lesson-1',
      ]);
      expect(extractCurriculumHtml(htmlWith)).toBe(extractCurriculumHtml(htmlWithout));
    }

    // Case B: due topic test in Domain 1 while fix round points to Domain 4
    {
      const { examDomains, mockExams } = makeCourseFixture();
      examDomains[0].topics[0].lessons[0].status = 'completed';
      examDomains[0].topics[0].completedLessons = 1;
      examDomains[0].completedLessons = 1;

      const withoutRound = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
      });
      const withRound = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
        activeFixRound,
      });

      const htmlWithout = renderToStaticMarkup(
        React.createElement(CourseHomeView, {
          data: makeCourseHomeDTO({
            examDomains,
            mockExams,
            primaryAction: withoutRound,
          }),
          learnerEmail: 'learner@example.com',
        })
      );
      const htmlWith = renderToStaticMarkup(
        React.createElement(CourseHomeView, {
          data: makeCourseHomeDTO({
            examDomains,
            mockExams,
            primaryAction: withRound,
          }),
          learnerEmail: 'learner@example.com',
        })
      );

      expect(extractExpandedDomainIds(htmlWithout)).toEqual(['d1']);
      expect(extractExpandedDomainIds(htmlWith)).toEqual(['d1']);
      expect(extractNextRowIds(htmlWithout)).toEqual(['topic-content-test-tt-1-1-end']);
      expect(extractNextRowIds(htmlWith)).toEqual(['topic-content-test-tt-1-1-end']);
      expect(extractCurriculumHtml(htmlWith)).toBe(extractCurriculumHtml(htmlWithout));
    }

    // Case C: review_topic in Domain 1 with listNextStep in Domain 2 while fix round points to Domain 4
    {
      const { examDomains, mockExams } = makeCourseFixture();
      examDomains[0].topics[0].lessons[0].status = 'completed';
      examDomains[0].topics[0].completedLessons = 1;
      examDomains[0].completedLessons = 1;
      examDomains[0].topics[0].mastery = makeMastery('needs_review', 50, 3, 6, 6);
      examDomains[0].mastery = makeMastery('needs_review', 50, 3, 6, 6);
      examDomains[0].topics[0].topicTests[0].completed = true;
      examDomains[0].topics[0].topicTests[0].latestAccuracyPct = 50;

      const withoutRound = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: new Set(['tt-1-1-end']),
      });
      const withRound = resolveCourseHomePrimaryAction({
        examDomains,
        mockExams,
        inProgressLessonsByRecency: [],
        completedTopicTestFormIds: new Set(['tt-1-1-end']),
        activeFixRound,
      });

      const htmlWithout = renderToStaticMarkup(
        React.createElement(CourseHomeView, {
          data: makeCourseHomeDTO({
            examDomains,
            mockExams,
            primaryAction: withoutRound,
          }),
          learnerEmail: 'learner@example.com',
        })
      );
      const htmlWith = renderToStaticMarkup(
        React.createElement(CourseHomeView, {
          data: makeCourseHomeDTO({
            examDomains,
            mockExams,
            primaryAction: withRound,
          }),
          learnerEmail: 'learner@example.com',
        })
      );

      expect(extractExpandedDomainIds(htmlWithout)).toEqual(['d1']);
      expect(extractExpandedDomainIds(htmlWith)).toEqual(['d1']);
      expect(extractCurriculumHtml(htmlWith)).toBe(extractCurriculumHtml(htmlWithout));
    }
  });

  it('forwards fix round href, Go on CTA, and step title into CourseOverviewView', () => {
    const activeFixRound = makeActiveFixRound();
    const html = renderToStaticMarkup(
      React.createElement(CourseOverviewView, {
        isAuthenticated: true,
        learnerEmail: 'learner@example.com',
        primaryAction: {
          href: activeFixRound.currentStep.href,
          ctaLabel: 'Go on',
          headline: activeFixRound.currentStep.stepTitle,
        },
      })
    );

    expect(extractElementTextByTestId(html, 'overview-primary-cta')).toBe('Go on');
    expect(html).toContain(`href="${activeFixRound.currentStep.href}"`);
    expect(extractElementTextByTestId(html, 'overview-primary-headline')).toContain(
      activeFixRound.currentStep.stepTitle
    );
  });
});

describe('Fix Rounds (#165) — DB-level getCourseHomeForLearner integration', () => {
  const RELEASE_ID = 'rel-165-course-home-v1';
  const NAMESPACE = 'ns-165-course-home-v1';
  let db: IsolatedTestDatabase;
  let answerKeys: Map<string, ItemKeyMeta>;
  const prevEnv = {
    DATABASE_URL: process.env.DATABASE_URL,
    DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
  };

  beforeAll(async () => {
    db = await createIsolatedTestDatabase('fix_rounds_home_165');
    process.env.DATABASE_URL = db.connectionString;
    process.env.DATABASE_URL_UNPOOLED = db.connectionString;

    await runMigrations({ connectionString: db.connectionString });
    await seedFullMockExamCourseRelease({
      connectionString: db.connectionString,
      releaseId: RELEASE_ID,
      namespace: NAMESPACE,
      activate: true,
    });
    answerKeys = await loadReleaseAnswerKeys(db.connectionString, RELEASE_ID);

    await dbQuery(
      `UPDATE lessons
          SET blueprint_json = jsonb_set(
            COALESCE(blueprint_json, '{}'::jsonb),
            '{teaching_beats}',
            jsonb_build_array(
              jsonb_build_object('beat_id', 'beat_1', 'title', 'First concept', 'learner', jsonb_build_object('title', 'First step for ' || lesson_id)),
              jsonb_build_object('beat_id', 'beat_2', 'title', 'Second concept', 'learner', jsonb_build_object('title', 'Second step for ' || lesson_id))
            )
          )
        WHERE content_release_id = $1`,
      [RELEASE_ID]
    );

    // Point tt-1-1-end missed questions to steps inside Domain 4 so the fix round jumps
    // away from the fallback Domain 1 row.
    await dbQuery(
      `WITH tt_items AS (
         SELECT fi.item_id,
                (ROW_NUMBER() OVER (ORDER BY fi.display_order ASC, fi.item_id ASC) - 1) AS rn
           FROM form_items fi
          WHERE fi.content_release_id = $1
            AND fi.form_id = 'tt-1-1-end'
       )
       UPDATE items i
          SET teaching_steps_json = CASE
            WHEN ti.rn IN (0, 1, 2) THEN '[{"lesson_id":"topic-4-1-lesson-1","beat_id":"beat_1"}]'::jsonb
            ELSE '[{"lesson_id":"topic-4-1-lesson-1","beat_id":"beat_2"}]'::jsonb
          END
         FROM tt_items ti
        WHERE i.content_release_id = $1
          AND i.item_id = ti.item_id`,
      [RELEASE_ID]
    );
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

  it('returns fix_round while open, prioritizes resume_attempt above it, and reverts immediately after stopFixRound', async () => {
    const pool = await getDbPool();
    const learner = await upsertLearnerByWorkOsUserId(
      'wos_165_course_home_1',
      'home-round-165@example.com'
    );

    const attemptId = await takeAndSubmitForm({
      learnerId: learner.id,
      formId: 'tt-1-1-end',
      answerKeys,
      answerAllWrong: true,
    });

    const homeBeforeRound = await getCourseHomeForLearner(pool, learner.id);
    expect(homeBeforeRound.primaryAction.kind).not.toBe('fix_round');

    const started = await startFixRoundForAttempt(pool, {
      learnerId: learner.id,
      attemptId,
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;

    const homeWithRound = await getCourseHomeForLearner(pool, learner.id);
    expect(homeWithRound.primaryAction.kind).toBe('fix_round');
    expect(homeWithRound.primaryAction.fixRoundId).toBe(started.roundId);
    expect(homeWithRound.primaryAction.ctaLabel).toBe('Go on');
    expect(homeWithRound.primaryAction.label).toBe('Fix 1 of 2');
    expect(homeWithRound.primaryAction.ctaHref).toBe(started.firstHref);
    expect(homeWithRound.primaryAction.topicId).toBe(
      homeBeforeRound.primaryAction.topicId
    );
    expect(homeWithRound.primaryAction.lessonId).toBe(
      homeBeforeRound.primaryAction.lessonId
    );
    expect(
      resolveOpenExamDomainId({
        examDomains: homeWithRound.examDomains,
        primaryAction: homeWithRound.primaryAction,
        activeAttempt: homeWithRound.activeAttempt,
      })
    ).toBe(
      resolveOpenExamDomainId({
        examDomains: homeBeforeRound.examDomains,
        primaryAction: homeBeforeRound.primaryAction,
        activeAttempt: homeBeforeRound.activeAttempt,
      })
    );

    // Passing a synthetic activeAttempt proves resume_attempt beats the open DB fix round
    const homeWithActiveAttempt = await getCourseHomeForLearner(pool, learner.id, {
      activeAttempt: {
        attemptId: 'att_synthetic_live',
        formId: 'tt-2-1-end',
        formKind: 'topic_test',
        topicId: 'topic-2-1',
        title: 'Topic test',
      },
    });
    expect(homeWithActiveAttempt.primaryAction.kind).toBe('resume_attempt');

    const stopped = await stopFixRound(pool, {
      learnerId: learner.id,
      roundId: started.roundId,
    });
    expect(stopped).toEqual({ ok: true, stopped: true });

    const homeAfterStop = await getCourseHomeForLearner(pool, learner.id);
    expect(homeAfterStop.primaryAction).toEqual(homeBeforeRound.primaryAction);
  });
});
