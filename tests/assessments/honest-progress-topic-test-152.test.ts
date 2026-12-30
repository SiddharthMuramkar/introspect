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
import { CourseOverviewView } from '@/components/course/CourseOverviewView';
import { TopicDetailView } from '@/components/course/TopicDetailView';
import { TopicTestResultsView } from '@/components/results/TopicTestResultsView';
import {
  buildTeachingStepHref,
  selectMostMissedTeachingStep,
  selectTopicTestPrimaryStepCta,
} from '@/lib/assessments/teaching-steps';
import { getAttemptResultsForLearner } from '@/lib/assessments/grading';
import {
  saveAttemptResponse,
  startAssessmentAttempt,
  submitAttempt,
} from '@/lib/assessments/service';
import type {
  AttemptResultsDTO,
  ResultsItemDTO,
  ResultsTeachingStepDTO,
} from '@/lib/assessments/types';
import { activateRelease, publishRelease } from '@/lib/content/release-cli';
import {
  getCourseHomeForLearner,
  getTopicDetailForLearner,
  resolveCourseHomePrimaryAction,
  resolveTopicDetailPrimaryAction,
  type CourseHomeDTO,
  type CourseHomeExamDomainDTO,
} from '@/lib/course/home-service';
import { runMigrations } from '@/lib/db/migrate';
import { closeDbPools, dbQuery, getDbPool } from '@/lib/db/pool';
import { createNotStartedMastery } from '@/lib/mastery';
import {
  createFixedClock,
  resetAllTestAdapters,
  setServerClock,
} from '@/lib/testing/adapters';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

const REPO_ROOT = path.resolve(__dirname, '..', '..');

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

function makeStep(overrides: Partial<ResultsTeachingStepDTO> = {}): ResultsTeachingStepDTO {
  const lessonId = overrides.lessonId ?? 'topic-1-3-lesson-1';
  const beatId = overrides.beatId ?? 'beat_1';
  const beatIndex = overrides.beatIndex ?? 0;
  return {
    lessonId,
    lessonTitle: overrides.lessonTitle ?? 'Lesson 1',
    beatId,
    beatIndex,
    stepNumber: overrides.stepNumber ?? beatIndex + 1,
    stepTitle: overrides.stepTitle ?? `Step ${beatIndex + 1} title`,
    href: overrides.href ?? buildTeachingStepHref(lessonId, beatId),
  };
}

function makeResultsItem(
  position: number,
  overrides: Partial<ResultsItemDTO> = {}
): ResultsItemDTO {
  const isCorrect = overrides.isCorrect ?? false;
  const isUnanswered = overrides.isUnanswered ?? false;
  return {
    itemPosition: position,
    itemId: `item_${position}`,
    itemRevisionId: `rel:item_${position}:v1`,
    slotId: `slot_${position}`,
    domainId: 'd1',
    topicId: 'topic-1-3',
    primaryTaskStatementId: '1.4',
    selectedOptionId: isUnanswered ? null : isCorrect ? 'opt_a' : 'opt_b',
    selectedDisplayLetter: isUnanswered ? null : isCorrect ? 'A' : 'B',
    correctOptionId: 'opt_a',
    correctDisplayLetter: 'A',
    isCorrect,
    isUnanswered,
    flagged: false,
    stemMarkdown: `Question ${position + 1}`,
    options: [],
    explanationSummary: 'Summary',
    sourceRefs: [],
    teachingSteps: overrides.teachingSteps ?? [],
  };
}

describe('Issue #152 Part 4 — Most-missed Step selection & CTA across Results, Topic, Course, and About the exam', () => {
  it('picks the Step behind the most wrong/blank answers, tie-breaking by Step taught first (not question order)', () => {
    const stepL1B1 = makeStep({
      lessonId: 'topic-1-3-lesson-1',
      beatId: 'beat_1',
      beatIndex: 0,
      stepTitle: 'Earlier lesson step 1',
    });
    const stepL1B3 = makeStep({
      lessonId: 'topic-1-3-lesson-1',
      beatId: 'beat_3',
      beatIndex: 2,
      stepTitle: 'Earlier lesson step 3',
    });
    const stepL2B1 = makeStep({
      lessonId: 'topic-1-3-lesson-2',
      beatId: 'beat_1',
      beatIndex: 0,
      stepTitle: 'Later lesson step 1',
    });

    // Q0 wrong -> stepL1B1 (1 miss); Q1 wrong + Q2 blank -> stepL2B1 (2 misses!)
    // Most-missed (stepL2B1) MUST win over first-in-test-order (stepL1B1)!
    const mostMissed = selectMostMissedTeachingStep([
      makeResultsItem(0, { isCorrect: false, teachingSteps: [stepL1B1] }),
      makeResultsItem(1, { isCorrect: false, teachingSteps: [stepL2B1] }),
      makeResultsItem(2, { isCorrect: false, isUnanswered: true, teachingSteps: [stepL2B1] }),
      makeResultsItem(3, { isCorrect: true, teachingSteps: [stepL1B1] }), // correct ignored
    ]);
    expect(mostMissed?.lessonId).toBe('topic-1-3-lesson-2');
    expect(mostMissed?.beatId).toBe('beat_1');

    // Tie-break: stepL2B1 (2 misses, Q0 & Q1) vs stepL1B3 (2 misses, Q2 & Q3) ->
    // stepL1B3 is taught earlier (lesson 1 < lesson 2), so stepL1B3 wins!
    const tieLesson = selectMostMissedTeachingStep([
      makeResultsItem(0, { isCorrect: false, teachingSteps: [stepL2B1] }),
      makeResultsItem(1, { isCorrect: false, teachingSteps: [stepL2B1] }),
      makeResultsItem(2, { isCorrect: false, teachingSteps: [stepL1B3] }),
      makeResultsItem(3, { isCorrect: false, teachingSteps: [stepL1B3] }),
    ]);
    expect(tieLesson?.lessonId).toBe('topic-1-3-lesson-1');
    expect(tieLesson?.beatId).toBe('beat_3');

    // Same lesson tie-break: beat_3 (Q0) vs beat_1 (Q1) -> beat_1 taught first!
    const tieBeat = selectMostMissedTeachingStep([
      makeResultsItem(0, { isCorrect: false, teachingSteps: [stepL1B3] }),
      makeResultsItem(1, { isCorrect: false, teachingSteps: [stepL1B1] }),
    ]);
    expect(tieBeat?.beatId).toBe('beat_1');

    // selectTopicTestPrimaryStepCta uses most-missed Step when < 80% and renders "Review this: [title]"
    const results: AttemptResultsDTO = {
      attemptId: 'att_1',
      learnerId: 'lrn_1',
      formId: 'tt-1-3-end',
      formKind: 'topic_test',
      topicId: 'topic-1-3',
      topicTitle: 'Hooks',
      title: 'Topic test: Hooks',
      pinnedContentReleaseId: 'rel_1',
      status: 'submitted',
      startedAt: '2026-12-27T10:00:00.000Z',
      submittedAt: '2026-12-27T10:05:00.000Z',
      gradedAt: '2026-12-27T10:05:00.000Z',
      totalItems: 4,
      answeredCount: 3,
      correctCount: 1,
      missedCount: 3,
      unansweredCount: 1,
      flaggedCount: 0,
      accuracyPct: 25,
      elapsedSeconds: 300,
      defaultFilter: 'missed',
      deterministicCostLabel: 'Instant score',
      returnUrl: '/topics/topic-1-3/tests/tt-1-3-end',
      topicUrl: '/topics/topic-1-3',
      debriefUrl: '/attempts/att_1/debrief',
      topicBreakdown: [],
      taskStatementBreakdown: [],
      masteryDelta: { appliesToMastery: true, topic: null, examDomain: null },
      items: [
        makeResultsItem(0, { isCorrect: false, teachingSteps: [stepL1B1] }),
        makeResultsItem(1, { isCorrect: false, teachingSteps: [stepL2B1] }),
        makeResultsItem(2, { isCorrect: false, isUnanswered: true, teachingSteps: [stepL2B1] }),
        makeResultsItem(3, { isCorrect: true, teachingSteps: [stepL1B1] }),
      ],
    };

    expect(selectTopicTestPrimaryStepCta(results)?.stepTitle).toBe('Later lesson step 1');
    const html = renderToStaticMarkup(
      React.createElement(TopicTestResultsView, { results, learnerEmail: 'a@b.com' })
    );
    expect(html).toContain('Review this: Later lesson step 1');
    expect(html).toContain(`href="${stepL2B1.href}"`);
  });

  it('on Topic page: replaces "Retake topic test" with "Review Step: [title]", moves Retake to quiet button (replacing test name on 2-test topics), keeps "Next" tag, and puts unfinished Lessons first', () => {
    const lowTestStep = makeStep({
      lessonId: 'topic-1-2-lesson-2',
      beatId: 'beat_2_routing',
      beatIndex: 1,
      stepTitle: 'Route failures back to the coordinator',
    });
    const highTestStep = makeStep({
      lessonId: 'topic-1-2-lesson-1',
      beatId: 'beat_1_split',
      beatIndex: 0,
      stepTitle: 'Split work across subagents',
    });

    // Two-test Topic: all lessons done, test 1 = 75%, test 2 = 50% -> lower score (test 2) decides!
    const action = resolveTopicDetailPrimaryAction({
      topicId: 'topic-1-2',
      lessons: [
        {
          lessonId: 'topic-1-2-lesson-1',
          status: 'completed',
          updatedAt: '2026-12-27T09:00:00.000Z',
          href: '/lessons/topic-1-2-lesson-1',
        },
        {
          lessonId: 'topic-1-2-lesson-2',
          status: 'completed',
          updatedAt: '2026-12-27T09:30:00.000Z',
          href: '/lessons/topic-1-2-lesson-2',
        },
      ],
      topicTests: [
        {
          formId: 'tt-1-2-mid',
          stableFormId: 'tt-1-2-mid',
          formRole: 'mid_topic',
          afterLessonId: 'topic-1-2-lesson-1',
          displayOrder: 1,
          href: '/topics/topic-1-2/tests/tt-1-2-mid',
          completed: true,
          latestAccuracyPct: 75,
          mostMissedStep: highTestStep,
        },
        {
          formId: 'tt-1-2-end',
          stableFormId: 'tt-1-2-end',
          formRole: 'end_of_topic',
          afterLessonId: null,
          displayOrder: 2,
          href: '/topics/topic-1-2/tests/tt-1-2-end',
          completed: true,
          latestAccuracyPct: 50,
          mostMissedStep: lowTestStep,
        },
      ],
      mastery: { band: 'needs_review' },
    });

    expect(action).toMatchObject({
      kind: 'retake_topic_test',
      ctaLabel: 'Review Step: Route failures back to the coordinator',
      ctaHref: lowTestStep.href,
      formId: 'tt-1-2-end',
      secondaryAction: {
        label: 'Retake topic test',
        href: '/topics/topic-1-2/tests/tt-1-2-end',
      },
    });

    // Render TopicDetailView: large button is "Review Step: ...", quiet button beside it is "Retake topic test",
    // test name beside button is replaced (not rendered), and test 2 row keeps its "Next" tag!
    const html = renderToStaticMarkup(
      React.createElement(TopicDetailView, {
        learnerEmail: 'a@b.com',
        detail: {
          learnerId: 'lrn_1',
          contentReleaseId: 'rel_1',
          examDomain: {
            domainId: 'd1',
            code: 'D1',
            title: 'Agentic Architecture & Orchestration',
            weightPercent: 27,
            displayOrder: 1,
          },
          topic: {
            topicId: 'topic-1-2',
            title: 'Teams of agents',
            summary: '',
            displayOrder: 2,
            taskStatementIds: ['1.2'],
            unlocked: true,
          },
          mastery: {
            band: 'needs_review',
            bandLabel: 'Needs review',
            accuracyPct: 62.5,
            coveredSlots: 8,
            requiredSlots: 8,
            correctSlots: 5,
          },
          openReviewFlags: [],
          taskStatements: [],
          progressSummary: {
            totalLessons: 2,
            completedLessons: 2,
            inProgressLessons: 0,
            notStartedLessons: 0,
          },
          primaryAction: action,
          lessons: [
            {
              lessonId: 'topic-1-2-lesson-1',
              title: 'Lesson 1',
              slug: 'l1',
              displayOrder: 1,
              isLab: false,
              status: 'completed',
              currentBeatIndex: 3,
              totalBeats: 4,
              completedAt: '2026-12-27T09:00:00.000Z',
              updatedAt: '2026-12-27T09:00:00.000Z',
              href: '/lessons/topic-1-2-lesson-1',
              unlocked: true,
            },
            {
              lessonId: 'topic-1-2-lesson-2',
              title: 'Lesson 2',
              slug: 'l2',
              displayOrder: 2,
              isLab: false,
              status: 'completed',
              currentBeatIndex: 3,
              totalBeats: 4,
              completedAt: '2026-12-27T09:30:00.000Z',
              updatedAt: '2026-12-27T09:30:00.000Z',
              href: '/lessons/topic-1-2-lesson-2',
              unlocked: true,
            },
          ],
          topicTests: [
            {
              formId: 'tt-1-2-mid',
              stableFormId: 'tt-1-2-mid',
              title: 'Topic test 1 of 2',
              slug: 'tt-1-2-mid',
              formRole: 'mid_topic',
              afterLessonId: 'topic-1-2-lesson-1',
              displayOrder: 1,
              itemCount: 4,
              description: '',
              timingPolicy: 'untimed',
              assistancePolicy: 'unassisted',
              href: '/topics/topic-1-2/tests/tt-1-2-mid',
              unlocked: true,
              completed: true,
              latestAccuracyPct: 75,
            },
            {
              formId: 'tt-1-2-end',
              stableFormId: 'tt-1-2-end',
              title: 'Topic test 2 of 2',
              slug: 'tt-1-2-end',
              formRole: 'end_of_topic',
              afterLessonId: null,
              displayOrder: 2,
              itemCount: 4,
              description: '',
              timingPolicy: 'untimed',
              assistancePolicy: 'unassisted',
              href: '/topics/topic-1-2/tests/tt-1-2-end',
              unlocked: true,
              completed: true,
              latestAccuracyPct: 50,
            },
          ],
          pastAttempts: [],
        },
      })
    );

    expect(html).toContain('Review Step: Route failures back to the coordinator');
    const retakeLink = html.match(
      /<a [^>]*data-testid="topic-secondary-retake-cta"[^>]*>Retake topic test<\/a>/
    )?.[0];
    const retakeClasses = retakeLink?.match(/ class="([^"]*)"/)?.[1].split(/\s+/);
    expect(retakeClasses).toContain('btn-quiet');
    expect(html).not.toContain('data-testid="topic-primary-test-title"');
    // Test 2 row keeps its "Next" tag!
    expect(html).toMatch(
      /data-testid="topic-content-test-tt-1-2-end"[^>]*data-next-step="true"/
    );
    expect(html).toMatch(
      /data-testid="topic-test-status-tt-1-2-end"[^>]*>[\s\S]*?Next[\s\S]*?<\/span>/
    );

    // Unfinished Lesson in Topic MUST still come first!
    const unfinishedAction = resolveTopicDetailPrimaryAction({
      topicId: 'topic-1-2',
      lessons: [
        {
          lessonId: 'topic-1-2-lesson-1',
          status: 'completed',
          updatedAt: '2026-12-27T09:00:00.000Z',
          href: '/lessons/topic-1-2-lesson-1',
        },
        {
          lessonId: 'topic-1-2-lesson-2',
          status: 'not_started',
          updatedAt: null,
          href: '/lessons/topic-1-2-lesson-2',
        },
      ],
      topicTests: [
        {
          formId: 'tt-1-2-mid',
          stableFormId: 'tt-1-2-mid',
          formRole: 'mid_topic',
          afterLessonId: 'topic-1-2-lesson-1',
          displayOrder: 1,
          href: '/topics/topic-1-2/tests/tt-1-2-mid',
          completed: true,
          latestAccuracyPct: 50,
          mostMissedStep: highTestStep,
        },
      ],
      mastery: { band: 'needs_review' },
    });
    expect(unfinishedAction.kind).toBe('start_lesson');
    expect(unfinishedAction.ctaLabel).toBe('Start lesson');
    expect(unfinishedAction.lessonId).toBe('topic-1-2-lesson-2');
  });

  it('on Course page: changes button to "Review Step: [title]" ONLY for "You got X% on the topic test", keeps 1 button + same open domain + restores "Next" tag on next Lesson/test, and About the exam mirrors it', () => {
    const step = makeStep({
      lessonId: 'topic-1-1-lesson-1',
      beatId: 'beat_2_stop',
      beatIndex: 1,
      stepTitle: 'Stop only on end_turn',
    });

    const examDomains: CourseHomeExamDomainDTO[] = [
      {
        domainId: 'd1',
        code: 'D1',
        title: 'Agentic Architecture & Orchestration',
        plainLine: 'How agents work, alone and in teams',
        weightPercent: 27,
        displayOrder: 1,
        taskStatementRange: '1.1–1.7',
        plannedTopicCount: 2,
        hasPublishedContent: true,
        totalLessons: 2,
        completedLessons: 1,
        inProgressLessons: 0,
        mastery: {
          band: 'needs_review',
          bandLabel: 'Needs review',
          accuracyPct: 50,
          coveredSlots: 4,
          requiredSlots: 4,
          correctSlots: 2,
        },
        openReviewFlagCount: 0,
        openReviewFlags: [],
        topics: [
          {
            topicId: 'topic-1-1',
            domainId: 'd1',
            title: 'How agents loop',
            summary: '',
            displayOrder: 1,
            taskStatementIds: ['1.1'],
            totalLessons: 1,
            completedLessons: 1,
            inProgressLessons: 0,
            notStartedLessons: 0,
            topicTestCount: 1,
            hasSplitTopicTests: false,
            href: '/topics/topic-1-1',
            unlocked: true,
            mastery: {
              band: 'needs_review',
              bandLabel: 'Needs review',
              accuracyPct: 50,
              coveredSlots: 4,
              requiredSlots: 4,
              correctSlots: 2,
            },
            openReviewFlags: [],
            lessons: [
              {
                lessonId: 'topic-1-1-lesson-1',
                title: 'Map a parcel-routing loop',
                slug: 'l1',
                displayOrder: 1,
                isLab: false,
                status: 'completed',
                href: '/lessons/topic-1-1-lesson-1',
                unlocked: true,
              },
            ],
            topicTests: [
              {
                formId: 'tt-1-1-end',
                stableFormId: 'tt-1-1-end',
                title: 'Topic test',
                formRole: 'end_of_topic',
                afterLessonId: null,
                displayOrder: 1,
                itemCount: 4,
                href: '/topics/topic-1-1/tests/tt-1-1-end',
                unlocked: true,
                completed: true,
                latestAccuracyPct: 50,
                mostMissedStep: step,
              },
            ],
          },
          {
            topicId: 'topic-1-2',
            domainId: 'd1',
            title: 'Teams of agents',
            summary: '',
            displayOrder: 2,
            taskStatementIds: ['1.2'],
            totalLessons: 1,
            completedLessons: 0,
            inProgressLessons: 0,
            notStartedLessons: 1,
            topicTestCount: 0,
            hasSplitTopicTests: false,
            href: '/topics/topic-1-2',
            unlocked: true,
            mastery: createNotStartedMastery(0),
            openReviewFlags: [],
            lessons: [
              {
                lessonId: 'topic-1-2-lesson-1',
                title: 'Coordinator and subagents',
                slug: 'l2',
                displayOrder: 1,
                isLab: false,
                status: 'not_started',
                href: '/lessons/topic-1-2-lesson-1',
                unlocked: true,
              },
            ],
            topicTests: [],
          },
        ],
      },
    ];

    const action = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams: [],
      inProgressLessonsByRecency: [],
    });

    expect(action).toMatchObject({
      kind: 'review_topic',
      label: 'Worth another look',
      headline: 'How agents loop',
      description: 'You got 50% on the topic test',
      ctaLabel: 'Review Step: Stop only on end_turn',
      ctaHref: step.href,
      topicId: 'topic-1-1',
      secondaryActions: [],
      listNextStep: { kind: 'lesson', id: 'topic-1-2-lesson-1' },
    });

    const dto: CourseHomeDTO = {
      learnerId: 'lrn_1',
      contentReleaseId: 'rel_1',
      serverNow: '2026-12-27T10:00:00.000Z',
      activeAttempt: null,
      course: {
        courseId: 'ccar-f-v1.2',
        title: 'Course',
        examCode: 'CCAR-F',
        examGuideVersion: '1.2',
        summary: '',
      },
      primaryAction: action,
      openReviewFlags: [],
      examDomains,
      mockExams: [],
      totals: {
        publishedTopics: 2,
        publishedLessons: 2,
        completedLessons: 1,
        inProgressLessons: 0,
      },
    };

    const courseHtml = renderToStaticMarkup(
      React.createElement(CourseHomeView, { data: dto, learnerEmail: 'a@b.com' })
    );
    expect(courseHtml).toContain('Review Step: Stop only on end_turn');
    expect(courseHtml).toContain(`href="${step.href}"`);
    expect(courseHtml).toContain('You got 50% on the topic test');
    // Only ONE primary button in hero, no second button!
    expect(courseHtml.match(/class="[^"]*\bbtn-primary\b[^"]*"/g)).toHaveLength(1);
    // Next Lesson in the list keeps its "Next" tag!
    expect(courseHtml).toMatch(
      /data-testid="topic-content-lesson-topic-1-2-lesson-1"[^>]*data-next-step="true"/
    );
    expect(courseHtml).toMatch(
      /data-testid="lesson-status-topic-1-2-lesson-1"[^>]*>[\s\S]*?Next[\s\S]*?<\/span>/
    );

    // About the exam mirrors the Course page button
    const overviewHtml = renderToStaticMarkup(
      React.createElement(CourseOverviewView, {
        isAuthenticated: true,
        learnerEmail: 'a@b.com',
        primaryAction: {
          href: action.ctaHref,
          ctaLabel: action.ctaLabel,
          headline: action.headline,
        },
      })
    );
    expect(overviewHtml).toContain('Review Step: Stop only on end_turn');
    expect(overviewHtml).toContain(`href="${step.href}"`);
  });

  it('skips incomplete Lessons in already-Mastered Topics when placing the Course list Next tag behind a Needs Review suggestion', () => {
    const step = {
      lessonId: 'topic-1-2-lesson-1',
      lessonTitle: 'Coordinator and subagents',
      beatId: 'beat_2',
      beatIndex: 1,
      stepNumber: 2,
      stepTitle: 'Pass only what the subagent needs',
      href: '/lessons/topic-1-2-lesson-1?step=2',
      missedCount: 2,
    };

    const examDomains: CourseHomeExamDomainDTO[] = [
      {
        domainId: 'd1',
        code: 'D1',
        title: 'Agentic Architecture & Orchestration',
        plainLine: 'How agents work, alone and in teams',
        weightPercent: 27,
        displayOrder: 1,
        taskStatementRange: '1.1–1.7',
        plannedTopicCount: 3,
        hasPublishedContent: true,
        totalLessons: 3,
        completedLessons: 1,
        inProgressLessons: 0,
        mastery: {
          band: 'developing',
          bandLabel: 'Almost there',
          accuracyPct: 75,
          coveredSlots: 8,
          requiredSlots: 8,
          correctSlots: 6,
        },
        openReviewFlagCount: 0,
        openReviewFlags: [],
        topics: [
          {
            topicId: 'topic-1-1',
            domainId: 'd1',
            title: 'How agents loop',
            summary: '',
            displayOrder: 1,
            taskStatementIds: ['1.1'],
            totalLessons: 1,
            completedLessons: 0,
            inProgressLessons: 0,
            notStartedLessons: 1,
            topicTestCount: 1,
            hasSplitTopicTests: false,
            href: '/topics/topic-1-1',
            unlocked: true,
            mastery: {
              band: 'mastered',
              bandLabel: 'Mastered',
              accuracyPct: 100,
              coveredSlots: 4,
              requiredSlots: 4,
              correctSlots: 4,
            },
            openReviewFlags: [],
            lessons: [
              {
                lessonId: 'topic-1-1-lesson-1',
                title: 'Map a parcel-routing loop',
                slug: 'l1',
                displayOrder: 1,
                isLab: false,
                status: 'not_started',
                href: '/lessons/topic-1-1-lesson-1',
                unlocked: true,
              },
            ],
            topicTests: [
              {
                formId: 'tt-1-1-end',
                stableFormId: 'tt-1-1-end',
                title: 'Topic test',
                formRole: 'end_of_topic',
                afterLessonId: null,
                displayOrder: 1,
                itemCount: 4,
                href: '/topics/topic-1-1/tests/tt-1-1-end',
                unlocked: true,
                completed: true,
                latestAccuracyPct: 100,
              },
            ],
          },
          {
            topicId: 'topic-1-2',
            domainId: 'd1',
            title: 'Teams of agents',
            summary: '',
            displayOrder: 2,
            taskStatementIds: ['1.2'],
            totalLessons: 1,
            completedLessons: 1,
            inProgressLessons: 0,
            notStartedLessons: 0,
            topicTestCount: 1,
            hasSplitTopicTests: false,
            href: '/topics/topic-1-2',
            unlocked: true,
            mastery: {
              band: 'needs_review',
              bandLabel: 'Needs review',
              accuracyPct: 50,
              coveredSlots: 4,
              requiredSlots: 4,
              correctSlots: 2,
            },
            openReviewFlags: [],
            lessons: [
              {
                lessonId: 'topic-1-2-lesson-1',
                title: 'Coordinator and subagents',
                slug: 'l2',
                displayOrder: 1,
                isLab: false,
                status: 'completed',
                href: '/lessons/topic-1-2-lesson-1',
                unlocked: true,
              },
            ],
            topicTests: [
              {
                formId: 'tt-1-2-end',
                stableFormId: 'tt-1-2-end',
                title: 'Topic test',
                formRole: 'end_of_topic',
                afterLessonId: null,
                displayOrder: 1,
                itemCount: 4,
                href: '/topics/topic-1-2/tests/tt-1-2-end',
                unlocked: true,
                completed: true,
                latestAccuracyPct: 50,
                mostMissedStep: step,
              },
            ],
          },
          {
            topicId: 'topic-1-3',
            domainId: 'd1',
            title: 'Hooks and handoffs',
            summary: '',
            displayOrder: 3,
            taskStatementIds: ['1.3'],
            totalLessons: 1,
            completedLessons: 0,
            inProgressLessons: 0,
            notStartedLessons: 1,
            topicTestCount: 0,
            hasSplitTopicTests: false,
            href: '/topics/topic-1-3',
            unlocked: true,
            mastery: createNotStartedMastery(0),
            openReviewFlags: [],
            lessons: [
              {
                lessonId: 'topic-1-3-lesson-1',
                title: 'Enforce rules with hooks',
                slug: 'l3',
                displayOrder: 1,
                isLab: false,
                status: 'not_started',
                href: '/lessons/topic-1-3-lesson-1',
                unlocked: true,
              },
            ],
            topicTests: [],
          },
        ],
      },
    ];

    const action = resolveCourseHomePrimaryAction({
      examDomains,
      mockExams: [],
      inProgressLessonsByRecency: [],
    });

    expect(action.kind).toBe('review_topic');
    expect(action.topicId).toBe('topic-1-2');
    expect(action.listNextStep).toEqual({
      kind: 'lesson',
      id: 'topic-1-3-lesson-1',
    });
  });

  describe('DB integration: last counting Topic Test run decides, same-day practice run with different mistakes does NOT change Topic or Course button', () => {
    let db: IsolatedTestDatabase;
    const prevEnv = {
      DATABASE_URL: process.env.DATABASE_URL,
      DATABASE_URL_UNPOOLED: process.env.DATABASE_URL_UNPOOLED,
    };

    beforeAll(async () => {
      db = await createIsolatedTestDatabase('t152_tt_step');
      process.env.DATABASE_URL = db.connectionString;
      process.env.DATABASE_URL_UNPOOLED = db.connectionString;
      await runMigrations({ connectionString: db.connectionString });
      const release = {
        releaseId: 'rel_t152_tt_step',
        namespace: 'ns_t152_tt_step',
        actor: 'test-152',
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

    it('uses most-missed Step from the last counting run on Topic & Course pages, ignores same-day practice run mistakes, while Results reflects its own run', async () => {
      const pool = await getDbPool();
      const lrn = await dbQuery<{ id: string }>(
        `INSERT INTO learners (workos_user_id, email)
         VALUES ('wos_t152_tt_step', 't152-tt@example.com')
         RETURNING id`
      );
      const learnerId = lrn.rows[0].id;

      // Mark all Lessons in topic-1-3 completed so Topic page reaches the Topic Test review CTA
      const lessonRows = await dbQuery<{ lesson_id: string }>(
        `SELECT lesson_id FROM lessons WHERE content_release_id = 'rel_t152_tt_step' AND topic_id = 'topic-1-3'`
      );
      for (const row of lessonRows.rows) {
        await dbQuery(
          `INSERT INTO lesson_progress (learner_id, lesson_id, status, current_beat_index, total_beats, completed_beats_json, completed_at)
           VALUES ($1, $2, 'completed', 3, 4, '[0,1,2,3]', now())`,
          [learnerId, row.lesson_id]
        );
      }

      // Inspect items & correct keys of tt-1-3-end
      const formItemsRes = await dbQuery<{
        position: number;
        item_id: string;
        correct_option_id: string;
        teaching_steps_json: Array<{ lesson_id: string; beat_id: string }>;
      }>(
        `SELECT fi.display_order AS position, fi.item_id, ik.correct_option_id,
                COALESCE(i.teaching_steps_json, '[]'::jsonb) AS teaching_steps_json
           FROM form_items fi
           JOIN items i ON i.content_release_id = fi.content_release_id AND i.item_id = fi.item_id
           JOIN item_keys ik ON ik.content_release_id = fi.content_release_id AND ik.item_id = fi.item_id
          WHERE fi.content_release_id = 'rel_t152_tt_step'
            AND fi.form_id = 'tt-1-3-end'
          ORDER BY fi.display_order ASC`
      );
      const items = formItemsRes.rows;
      expect(items.length).toBeGreaterThanOrEqual(4);

      // Attach explicit teaching_steps so two items map to beat_3 and two items map to beat_1 of topic-1-3-lesson-3
      const beatRes = await dbQuery<{ blueprint_json: { teaching_beats: Array<{ beat_id: string; learner?: { title?: string }; title?: string }> } }>(
        `SELECT blueprint_json FROM lessons WHERE content_release_id = 'rel_t152_tt_step' AND lesson_id = 'topic-1-3-lesson-3'`
      );
      const beats = beatRes.rows[0].blueprint_json.teaching_beats;
      const beat1 = beats[0];
      const beat3 = beats[Math.min(2, beats.length - 1)];
      const beat1Title = beat1.learner?.title || beat1.title || 'Step 1';
      const beat3Title = beat3.learner?.title || beat3.title || 'Step 3';

      // Clear any pre-existing teaching_steps on this form, then map Item 0 & 1 -> beat1 and Item 2 & 3 -> beat3
      await dbQuery(
        `UPDATE items SET teaching_steps_json = '[]'::jsonb WHERE content_release_id = 'rel_t152_tt_step' AND item_id = ANY($1::text[])`,
        [items.map((it) => it.item_id)]
      );
      await dbQuery(
        `UPDATE items SET teaching_steps_json = $1::jsonb WHERE content_release_id = 'rel_t152_tt_step' AND item_id = ANY($2::text[])`,
        [
          JSON.stringify([{ lesson_id: 'topic-1-3-lesson-3', beat_id: beat1.beat_id }]),
          [items[0].item_id, items[1].item_id],
        ]
      );
      await dbQuery(
        `UPDATE items SET teaching_steps_json = $1::jsonb WHERE content_release_id = 'rel_t152_tt_step' AND item_id = ANY($2::text[])`,
        [
          JSON.stringify([{ lesson_id: 'topic-1-3-lesson-3', beat_id: beat3.beat_id }]),
          [items[2].item_id, items[3].item_id],
        ]
      );

      const answerSpecificItemsCorrectly = async (attemptId: string, itemIds: string[]) => {
        const keyByItemId = new Map(items.map((it) => [it.item_id, it.correct_option_id]));
        const attItems = await dbQuery<{ item_position: number; item_id: string }>(
          `SELECT item_position, item_id FROM attempt_items WHERE attempt_id = $1`,
          [attemptId]
        );
        for (const row of attItems.rows) {
          if (!itemIds.includes(row.item_id)) continue;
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

      // Run 1 (COUNTING, Day 1 10:00 UTC): answer items 0 & 1 RIGHT, leave items 2 & 3 WRONG/BLANK -> <65%,
      // most-missed Step = beat3!
      setServerClock(createFixedClock('2026-12-27T10:00:00.000Z'));
      const run1 = await startAssessmentAttempt({
        learnerId,
        formId: 'tt-1-3-end',
        clientCalendar: { timeZone: 'UTC' },
      });
      if (!('attemptId' in run1)) throw new Error('start run1 failed');
      expect(run1.isPractice).toBe(false);

      await answerSpecificItemsCorrectly(run1.attemptId, [items[0].item_id, items[1].item_id]);
      await submitAttempt({ learnerId, attemptId: run1.attemptId });

      const run1Results = await getAttemptResultsForLearner(learnerId, run1.attemptId);
      expect(run1Results.ok).toBe(true);
      if (!run1Results.ok) throw new Error('run1 results failed');
      expect(selectTopicTestPrimaryStepCta(run1Results.results)?.beatId).toBe(beat3.beat_id);

      const topicAfterRun1 = await getTopicDetailForLearner(pool, learnerId, 'topic-1-3');
      expect(topicAfterRun1?.primaryAction.ctaLabel).toBe(`Review Step: ${beat3Title}`);
      expect(topicAfterRun1?.primaryAction.ctaHref).toBe(
        `/lessons/topic-1-3-lesson-3?beat=${encodeURIComponent(beat3.beat_id)}`
      );
      expect(topicAfterRun1?.primaryAction.secondaryAction).toEqual({
        label: 'Retake topic test',
        href: '/topics/topic-1-3/tests/tt-1-3-end',
      });

      const homeAfterRun1 = await getCourseHomeForLearner(pool, learnerId);
      expect(homeAfterRun1.primaryAction.kind).toBe('review_topic');
      expect(homeAfterRun1.primaryAction.ctaLabel).toBe(`Review Step: ${beat3Title}`);
      expect(homeAfterRun1.primaryAction.ctaHref).toBe(
        `/lessons/topic-1-3-lesson-3?beat=${encodeURIComponent(beat3.beat_id)}`
      );

      // Run 2 (SAME-DAY PRACTICE, Day 1 11:00 UTC): answer items 2 & 3 RIGHT, leave items 0 & 1 BLANK
      // -> practice run's own results point to beat1, BUT Topic page & Course page MUST STILL point to beat3!
      setServerClock(createFixedClock('2026-12-27T11:00:00.000Z'));
      const run2 = await startAssessmentAttempt({
        learnerId,
        formId: 'tt-1-3-end',
        clientCalendar: { timeZone: 'UTC' },
      });
      if (!('attemptId' in run2)) throw new Error('start run2 failed');
      expect(run2.isPractice).toBe(true);

      await answerSpecificItemsCorrectly(run2.attemptId, [items[2].item_id, items[3].item_id]);
      await submitAttempt({ learnerId, attemptId: run2.attemptId });

      // Results of Run 2 (practice) point to beat1 (most-missed from THAT run!)
      const run2Results = await getAttemptResultsForLearner(learnerId, run2.attemptId);
      expect(run2Results.ok).toBe(true);
      if (!run2Results.ok) throw new Error('run2 results failed');
      expect(selectTopicTestPrimaryStepCta(run2Results.results)?.beatId).toBe(beat1.beat_id);
      expect(selectTopicTestPrimaryStepCta(run2Results.results)?.stepTitle).toBe(beat1Title);

      // Topic page & Course page STILL point to beat3 from the last COUNTING run!
      const topicAfterPractice = await getTopicDetailForLearner(pool, learnerId, 'topic-1-3');
      expect(topicAfterPractice?.primaryAction.ctaLabel).toBe(`Review Step: ${beat3Title}`);

      const homeAfterPractice = await getCourseHomeForLearner(pool, learnerId);
      expect(homeAfterPractice.primaryAction.ctaLabel).toBe(`Review Step: ${beat3Title}`);
    });
  });
});
