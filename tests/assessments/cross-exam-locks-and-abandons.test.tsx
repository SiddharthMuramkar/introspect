import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Pool, type PoolClient } from 'pg';
import { runMigrations } from '@/lib/db/migrate';
import { createIsolatedTestDatabase, type IsolatedTestDatabase } from '../helpers/pg-test-db';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
  }),
  usePathname: () => '/course',
  useSearchParams: () => new URLSearchParams(),
}));

import { TopicTestBriefingView } from '@/components/assessments/TopicTestBriefingView';
import { CourseHomeView } from '@/components/course/CourseHomeView';
import { TopicDetailView } from '@/components/course/TopicDetailView';
import { AssessmentLockBanner } from '@/components/lesson/AssessmentLockBanner';
import { MockExamBriefingView } from '@/components/mocks/MockExamBriefingView';
import { MockExamsIndexView } from '@/components/mocks/MockExamsIndexView';
import type { TopNavExamOption } from '@/components/chrome/TopNav';
import { extractAssessmentLockFrom403 } from '@/lib/a2ui/workspace-client';
import {
  buildRequestAssessmentLockPayload,
  extractBodyLockHints,
} from '@/lib/assessments/lock-error-context';
import type {
  ActiveAssessmentAttemptSummary,
  AssessmentBriefingDTO,
} from '@/lib/assessments/types';
import { getDefaultCcarFContract } from '@/lib/content/exam-contracts';
import type { CourseHomeDTO, TopicDetailDTO } from '@/lib/course/home-service';
import {
  formatAssessmentLockBannerHeading,
  formatAssessmentLockErrorMessage,
  formatCourseAbandonConfirmMessage,
  formatCrossExamResumeButtonLabel,
  formatMockBriefingAbandonConfirmMessage,
  formatTopicTestBriefingAbandonConfirmMessage,
} from '@/lib/course/learner-copy';
import { buildAssessmentLockErrorPayload } from '@/lib/db/learner-lock';
import { createNotStartedMastery } from '@/lib/mastery/types';
import type { MockExamBriefingDTO, MockExamIndexDTO } from '@/lib/mocks/types';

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

const TWO_OPEN_COURSES: readonly TopNavExamOption[] = [
  { examCode: 'ccar-f', shortName: 'Architect – Foundations' },
  { examCode: 'demo-f', shortName: 'Demo – Foundations' },
];

const ONE_OPEN_COURSE: readonly TopNavExamOption[] = [TWO_OPEN_COURSES[0]];

const AF_MOCK_ATTEMPT: ActiveAssessmentAttemptSummary = {
  attemptId: 'att-af-mock-1',
  formId: 'mock-exam-1',
  formKind: 'mock_exam',
  topicId: null,
  examId: 'ccar-f',
  examShortName: 'Architect – Foundations',
  title: 'Mock exam 1',
  resumeUrl: '/attempts/att-af-mock-1',
  startedAt: '2026-06-15T14:00:00.000Z',
  expiresAt: '2026-06-15T16:00:00.000Z',
  remainingSeconds: 7200,
};

const AF_TOPIC_TEST_ATTEMPT: ActiveAssessmentAttemptSummary = {
  attemptId: 'att-af-tt-1',
  formId: 'tt-1-1-end',
  formKind: 'topic_test',
  topicId: 'topic-1-1',
  examId: 'ccar-f',
  examShortName: 'Architect – Foundations',
  title: 'Topic test: How agents loop',
  resumeUrl: '/attempts/att-af-tt-1',
  startedAt: '2026-06-15T14:00:00.000Z',
  expiresAt: null,
  remainingSeconds: null,
};

const DEMO_MOCK_ATTEMPT: ActiveAssessmentAttemptSummary = {
  attemptId: 'att-demo-mock-1',
  formId: 'demof-mock-1',
  formKind: 'mock_exam',
  topicId: null,
  examId: 'demo-f',
  examShortName: 'Demo – Foundations',
  title: 'Mock exam 1',
  resumeUrl: '/attempts/att-demo-mock-1',
  startedAt: '2026-06-15T14:00:00.000Z',
  expiresAt: '2026-06-15T16:00:00.000Z',
  remainingSeconds: 7200,
};

describe('#224 — All 6 cross-exam running test labels and all 3 abandon confirmations', () => {
  it('Row 1 (Course top card headline): suffixes cross-exam attempt with 2+ courses and stays unchanged for same-exam or 1 course', () => {
    const ccarContract = getDefaultCcarFContract();
    const baseData: CourseHomeDTO = {
      learnerId: 'learner-1',
      contentReleaseId: 'rel-demo-f',
      serverNow: '2026-06-15T14:00:00.000Z',
      course: {
        courseId: 'demo-f',
        title: 'Claude Certified Demo – Foundations',
        examCode: 'demo-f',
        examGuideVersion: '1.0',
        summary: 'Summary',
        shortName: 'Demo – Foundations',
        questionsPerMock: 70,
        timeLimitMinutes: 120,
        contractMockCount: 2,
      },
      activeAttempt: AF_MOCK_ATTEMPT,
      openReviewFlags: [],
      primaryAction: {
        kind: 'resume_attempt',
        isBrandNewLearner: false,
        label: 'In progress',
        headline: 'Mock exam 1',
        description: 'Resume your test.',
        ctaLabel: 'Resume mock exam',
        ctaHref: '/attempts/att-af-mock-1',
        lessonId: null,
        topicId: null,
        attemptId: AF_MOCK_ATTEMPT.attemptId,
        mockFormId: AF_MOCK_ATTEMPT.formId,
        secondaryActions: [],
      },
      examDomains: ccarContract.examDomains.map((d) => ({
        domainId: d.domainId,
        code: d.code,
        title: d.title,
        plainLine: d.plainLine,
        shortLabel: d.shortLabel,
        weightPercent: d.weightPercent,
        displayOrder: d.displayOrder,
        taskStatementRange: d.taskStatementRange ?? '',
        plannedTopicCount: d.plannedTopicCount,
        hasPublishedContent: false,
        mastery: createNotStartedMastery(),
        openReviewFlagCount: 0,
        openReviewFlags: [],
        totalLessons: 0,
        completedLessons: 0,
        inProgressLessons: 0,
        topics: [],
      })),
      mockExams: [],
      totals: {
        publishedTopics: 0,
        publishedLessons: 0,
        completedLessons: 0,
        inProgressLessons: 0,
      },
    };

    // Cross-exam mock with 2+ open courses
    const crossMockHtml = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: baseData,
        learnerEmail: 'learner@example.com',
        examId: 'demo-f',
        showExamParam: true,
        openExams: TWO_OPEN_COURSES,
      })
    );
    expect(crossMockHtml).toContain(
      '>Mock exam 1 (Architect – Foundations)</h1>'
    );

    // Cross-exam topic test with 2+ open courses (and pre-suffixed headline must NOT double-suffix)
    const crossTopicHtml = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: {
          ...baseData,
          activeAttempt: AF_TOPIC_TEST_ATTEMPT,
          primaryAction: {
            ...baseData.primaryAction,
            headline: 'Topic test: How agents loop (Architect – Foundations)',
            ctaLabel: 'Resume topic test',
            attemptId: AF_TOPIC_TEST_ATTEMPT.attemptId,
            mockFormId: null,
          },
        },
        learnerEmail: 'learner@example.com',
        examId: 'demo-f',
        showExamParam: true,
        openExams: TWO_OPEN_COURSES,
      })
    );
    expect(crossTopicHtml).toContain(
      '>Topic test: How agents loop (Architect – Foundations)</h1>'
    );
    expect(crossTopicHtml).not.toContain('(Architect – Foundations) (Architect – Foundations)');

    // Same-exam with 2+ open courses -> unchanged
    const sameExamHtml = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: {
          ...baseData,
          course: { ...baseData.course, examCode: 'ccar-f', shortName: 'Architect – Foundations' },
        },
        learnerEmail: 'learner@example.com',
        examId: 'ccar-f',
        showExamParam: true,
        openExams: TWO_OPEN_COURSES,
      })
    );
    expect(sameExamHtml).toContain('>Mock exam 1</h1>');

    // 1 open course -> unchanged
    const oneCourseHtml = renderToStaticMarkup(
      React.createElement(CourseHomeView, {
        data: baseData,
        learnerEmail: 'learner@example.com',
        examId: 'demo-f',
        showExamParam: false,
        openExams: ONE_OPEN_COURSE,
      })
    );
    expect(oneCourseHtml).toContain('>Mock exam 1</h1>');
  });

  it('Row 2 (Resume button on Mock exams & Topic pages): exact cross-exam wording vs unchanged same-exam / 1 course', () => {
    expect(
      formatCrossExamResumeButtonLabel({
        activeAttempt: AF_MOCK_ATTEMPT,
        targetExamCode: 'demo-f',
        openCourseCount: 2,
      })
    ).toBe('Resume mock exam 1 (Architect – Foundations)');

    expect(
      formatCrossExamResumeButtonLabel({
        activeAttempt: AF_TOPIC_TEST_ATTEMPT,
        targetExamCode: 'demo-f',
        openCourseCount: 2,
      })
    ).toBe('Resume topic test (Architect – Foundations)');

    expect(
      formatCrossExamResumeButtonLabel({
        activeAttempt: AF_MOCK_ATTEMPT,
        targetExamCode: 'ccar-f',
        openCourseCount: 2,
      })
    ).toBe('Resume mock exam');

    expect(
      formatCrossExamResumeButtonLabel({
        activeAttempt: AF_TOPIC_TEST_ATTEMPT,
        targetExamCode: 'demo-f',
        openCourseCount: 1,
      })
    ).toBe('Resume topic test');

    // Render MockExamsIndexView & TopicDetailView to confirm DOM buttons match verbatim
    const mockIndexData: MockExamIndexDTO = {
      learnerId: 'learner-1',
      contentReleaseId: 'rel-demo-f',
      activeAttempt: AF_MOCK_ATTEMPT,
      allDomainsMastered: false,
      examDisplay: {
        examCode: 'demo-f',
        shortName: 'Demo – Foundations',
        questionsPerMock: 70,
        unscoredQuestions: 10,
        timeLimitMinutes: 120,
        contractMockCount: 2,
        domainPlainLines: {},
        domainShortLabels: {},
      },
      mocks: [],
      openReviewFlags: [],
      readinessGaps: [],
    };
    const mockIndexHtml = renderToStaticMarkup(
      React.createElement(MockExamsIndexView, {
        data: mockIndexData,
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
        showExamParam: true,
        openExams: TWO_OPEN_COURSES,
      })
    );
    expect(stripHtml(mockIndexHtml)).toContain('Resume mock exam 1 (Architect – Foundations)');

    const topicData: TopicDetailDTO = {
      learnerId: 'learner-1',
      contentReleaseId: 'rel-demo-f',
      activeAttempt: AF_TOPIC_TEST_ATTEMPT,
      examDomain: {
        domainId: 'demof-d1',
        code: 'D1',
        title: 'Demo Domain 1',
        shortLabel: 'Requests',
        weightPercent: 13,
        displayOrder: 1,
      },
      topic: {
        topicId: 'demof-topic-alpha',
        title: 'Alpha topic',
        summary: 'Summary',
        displayOrder: 1,
        taskStatementIds: [],
        unlocked: true,
      },
      mastery: createNotStartedMastery(),
      openReviewFlags: [],
      taskStatements: [],
      progressSummary: {
        totalLessons: 1,
        completedLessons: 0,
        inProgressLessons: 0,
        notStartedLessons: 1,
      },
      primaryAction: {
        kind: 'resume_attempt',
        ctaLabel: 'Resume topic test',
        ctaHref: AF_TOPIC_TEST_ATTEMPT.resumeUrl,
        description: 'Resume active test.',
        attemptId: AF_TOPIC_TEST_ATTEMPT.attemptId,
      },
      lessons: [],
      topicTests: [],
      pastAttempts: [],
    };
    const topicHtml = renderToStaticMarkup(
      React.createElement(TopicDetailView, {
        detail: topicData,
        learnerEmail: 'learner@example.com',
        examCode: 'demo-f',
        showExamParam: true,
        openExams: TWO_OPEN_COURSES,
      })
    );
    expect(stripHtml(topicHtml)).toContain('Resume topic test (Architect – Foundations)');
  });

  it('Row 3 (AssessmentLockBanner) & Row 6 payload -> extractAssessmentLockFrom403 preserve examId/examShortName with unsuffixed title and zero double-suffixing', () => {
    const payload = buildAssessmentLockErrorPayload(AF_MOCK_ATTEMPT, {
      targetExamCode: 'demo-f',
      openCourseCount: 2,
    });
    expect(payload.title).toBe('Mock exam 1');
    expect(payload.examId).toBe('ccar-f');
    expect(payload.examShortName).toBe('Architect – Foundations');
    expect(payload.message).toBe(
      'Mock exam 1 (Architect – Foundations) is currently in progress. Finish or abandon it before using the Tutor or saving changes.'
    );

    const extracted = extractAssessmentLockFrom403(payload);
    expect(extracted).not.toBeNull();
    expect(extracted!.examId).toBe('ccar-f');
    expect(extracted!.examShortName).toBe('Architect – Foundations');
    expect(extracted!.title).toBe('Mock exam 1');

    // Banner rendered from 403-extracted lock matches gate-status banner identically
    const bannerCrossFrom403 = stripHtml(
      renderToStaticMarkup(
        React.createElement(AssessmentLockBanner, {
          lock: extracted!,
          checking: false,
          onCheckAgain: () => {},
          pageExamCode: 'demo-f',
          openCourseCount: 2,
        })
      )
    );
    expect(bannerCrossFrom403).toContain('In progress: Mock exam 1 (Architect – Foundations)');
    expect(bannerCrossFrom403).not.toContain('(Architect – Foundations) (Architect – Foundations)');

    const bannerTopicCross = formatAssessmentLockBannerHeading({
      activeAttempt: AF_TOPIC_TEST_ATTEMPT,
      targetExamCode: 'demo-f',
      openCourseCount: 2,
    });
    expect(bannerTopicCross).toBe(
      'In progress: Topic test: How agents loop (Architect – Foundations)'
    );

    // Same-exam and 1-open-course stay unchanged
    const bannerSameExam = stripHtml(
      renderToStaticMarkup(
        React.createElement(AssessmentLockBanner, {
          lock: extracted!,
          checking: false,
          onCheckAgain: () => {},
          pageExamCode: 'ccar-f',
          openCourseCount: 2,
        })
      )
    );
    expect(bannerSameExam).toContain('In progress: Mock exam 1');
    expect(bannerSameExam).not.toContain('(Architect – Foundations)');

    const bannerOneCourse = stripHtml(
      renderToStaticMarkup(
        React.createElement(AssessmentLockBanner, {
          lock: extracted!,
          checking: false,
          onCheckAgain: () => {},
          pageExamCode: 'demo-f',
          openCourseCount: 1,
        })
      )
    );
    expect(bannerOneCourse).toContain('In progress: Mock exam 1');
    expect(bannerOneCourse).not.toContain('(Architect – Foundations)');

    // Row 6 same-exam & 1-open-course stay byte-for-byte unchanged
    expect(
      formatAssessmentLockErrorMessage({
        activeAttempt: AF_MOCK_ATTEMPT,
        targetExamCode: 'ccar-f',
        openCourseCount: 2,
      })
    ).toBe(
      'Mock exam 1 is currently in progress. Finish or abandon it before using the Tutor or saving changes.'
    );
    expect(
      formatAssessmentLockErrorMessage({
        activeAttempt: AF_MOCK_ATTEMPT,
        targetExamCode: 'demo-f',
        openCourseCount: 1,
      })
    ).toBe(
      'Mock exam 1 is currently in progress. Finish or abandon it before using the Tutor or saving changes.'
    );
  });

  it('Row 4 (Mock Exam briefing conflict banner) & Row 5 (Topic Test briefing conflict banner): exact cross-exam wording vs unchanged same-exam / 1 course', () => {
    const mockBriefing: MockExamBriefingDTO = {
      formId: 'mock-exam-1',
      stableFormId: 'mock-exam-1',
      title: 'Mock exam 1',
      description: 'Mock exam 1 description',
      displayOrder: 1,
      questionCount: 60,
      scenarioCount: 4,
      timeLimitMinutes: 120,
      timeLimitSeconds: 7200,
      timingPolicy: 'timed',
      unassistedPolicySummary: 'Tutor stays off during mock exams.',
      isPublished: true,
      isColdBaselineForm: true,
      nextAttemptKind: 'first_attempt',
      firstAttemptScore: null,
      practiceCount: 0,
      showReadinessWarning: false,
      readinessGaps: [],
      pastAttempts: [],
      activeAttempt: DEMO_MOCK_ATTEMPT,
      activeTutorTurn: null,
      serverNow: '2026-06-15T14:00:00.000Z',
    };

    const crossMockBriefingText = stripHtml(
      renderToStaticMarkup(
        React.createElement(MockExamBriefingView, {
          initialBriefing: mockBriefing,
          examCode: 'ccar-f',
          showExamParam: true,
          openCourseCount: 2,
        })
      )
    );
    expect(crossMockBriefingText).toContain(
      'Only one active assessment can run at a time. Resume Mock exam 1 (Demo – Foundations) or explicitly abandon it before starting a new timed mock exam.'
    );

    const singleCourseMockBriefingText = stripHtml(
      renderToStaticMarkup(
        React.createElement(MockExamBriefingView, {
          initialBriefing: mockBriefing,
          examCode: 'ccar-f',
          showExamParam: false,
          openCourseCount: 1,
        })
      )
    );
    expect(singleCourseMockBriefingText).toContain(
      'Only one active assessment can run at a time. Resume Mock exam 1 or explicitly abandon it before starting a new timed mock exam.'
    );

    const topicBriefing: AssessmentBriefingDTO = {
      formId: 'tt-1-1-end',
      stableFormId: 'tt-1-1-end',
      formKind: 'topic_test',
      formRole: 'end_of_topic',
      topicId: 'topic-1-1',
      topicTitle: 'How agents loop',
      title: 'Topic test',
      description: 'End of topic test.',
      questionCount: 4,
      timeLimitMinutes: null,
      timingPolicy: 'untimed',
      unassistedPolicySummary: 'Tutor stays off during topic tests.',
      pastAttempts: [],
      activeAttempt: DEMO_MOCK_ATTEMPT,
      activeTutorTurn: null,
      serverNow: '2026-06-15T14:00:00.000Z',
    };

    const crossTopicBriefingText = stripHtml(
      renderToStaticMarkup(
        React.createElement(TopicTestBriefingView, {
          initialBriefing: topicBriefing,
          topicId: 'topic-1-1',
          examCode: 'ccar-f',
          showExamParam: true,
          openCourseCount: 2,
        })
      )
    );
    expect(crossTopicBriefingText).toContain(
      'Only one test can run at a time. Resume Mock exam 1 (Demo – Foundations) or abandon it before starting a new attempt.'
    );

    const singleCourseTopicBriefingText = stripHtml(
      renderToStaticMarkup(
        React.createElement(TopicTestBriefingView, {
          initialBriefing: topicBriefing,
          topicId: 'topic-1-1',
          examCode: 'ccar-f',
          showExamParam: false,
          openCourseCount: 1,
        })
      )
    );
    expect(singleCourseTopicBriefingText).toContain(
      'Only one test can run at a time. Resume Mock exam 1 or abandon it before starting a new attempt.'
    );
  });

  it('All 3 cross-exam abandon confirmation dialogs match Comment 1 verbatim and stay unchanged for same-exam or 1 open Course', () => {
    // Dialog 1: Course page
    expect(
      formatCourseAbandonConfirmMessage({
        activeAttempt: AF_MOCK_ATTEMPT,
        targetExamCode: 'demo-f',
        openCourseCount: 2,
      })
    ).toBe(
      'Abandoning ends Mock exam 1 (Architect – Foundations) immediately and unlocks the Tutor. No answers, history, or progress will be saved.'
    );
    expect(
      formatCourseAbandonConfirmMessage({
        activeAttempt: AF_MOCK_ATTEMPT,
        targetExamCode: 'ccar-f',
        openCourseCount: 2,
      })
    ).toBe(
      'Abandoning ends this attempt immediately and unlocks the Tutor. No answers, history, or progress will be saved.'
    );
    expect(
      formatCourseAbandonConfirmMessage({
        activeAttempt: AF_MOCK_ATTEMPT,
        targetExamCode: 'demo-f',
        openCourseCount: 1,
      })
    ).toBe(
      'Abandoning ends this attempt immediately and unlocks the Tutor. No answers, history, or progress will be saved.'
    );

    // Dialog 2: Mock Exam start page
    expect(
      formatMockBriefingAbandonConfirmMessage({
        activeAttempt: DEMO_MOCK_ATTEMPT,
        targetExamCode: 'ccar-f',
        openCourseCount: 2,
      })
    ).toBe(
      'Abandoning ends Mock exam 1 (Demo – Foundations) now and discards it. You get no answer key or explanations, it stays out of your history, and it does not affect your progress.'
    );
    expect(
      formatMockBriefingAbandonConfirmMessage({
        activeAttempt: DEMO_MOCK_ATTEMPT,
        targetExamCode: 'demo-f',
        openCourseCount: 2,
      })
    ).toBe(
      'Abandoning ends that attempt now and discards it. You get no answer key or explanations, it stays out of your history, and it does not affect your progress.'
    );
    expect(
      formatMockBriefingAbandonConfirmMessage({
        activeAttempt: DEMO_MOCK_ATTEMPT,
        targetExamCode: 'ccar-f',
        openCourseCount: 1,
      })
    ).toBe(
      'Abandoning ends that attempt now and discards it. You get no answer key or explanations, it stays out of your history, and it does not affect your progress.'
    );

    // Dialog 3: Topic Test start page
    expect(
      formatTopicTestBriefingAbandonConfirmMessage({
        activeAttempt: DEMO_MOCK_ATTEMPT,
        targetExamCode: 'ccar-f',
        openCourseCount: 2,
      })
    ).toBe(
      'Abandoning ends Mock exam 1 (Demo – Foundations) now and unlocks the Tutor. No answers, explanations, history, or progress will be saved.'
    );
    expect(
      formatTopicTestBriefingAbandonConfirmMessage({
        activeAttempt: DEMO_MOCK_ATTEMPT,
        targetExamCode: 'demo-f',
        openCourseCount: 2,
      })
    ).toBe(
      'Abandoning ends this attempt now and unlocks the Tutor. No answers, explanations, history, or progress will be saved.'
    );
    expect(
      formatTopicTestBriefingAbandonConfirmMessage({
        activeAttempt: DEMO_MOCK_ATTEMPT,
        targetExamCode: 'ccar-f',
        openCourseCount: 1,
      })
    ).toBe(
      'Abandoning ends this attempt now and unlocks the Tutor. No answers, explanations, history, or progress will be saved.'
    );
  });

  it('preserves reserveTutorAttemptBudget internal rejection message and RPC 3-retry race fallback unchanged, and extracts JSON lock hints non-destructively', async () => {
    const rpcRouteSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/app/api/a2ui/rpc/route.ts'),
      'utf8'
    );
    expect(rpcRouteSrc).toContain(
      "message: 'An unassisted assessment attempt is currently in progress.'"
    );

    const limitsSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/lib/limits/spend.ts'),
      'utf8'
    );
    expect(limitsSrc).toContain(
      '`${activeAttempt.title} is currently in progress.`'
    );

    const req = new Request('http://localhost:3000/api/lesson/progress', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'sess-abc', exam: 'demo-f', action: 'advance_beat' }),
    });
    const hints = await extractBodyLockHints(req);
    expect(hints).toEqual({ exam: 'demo-f', sessionId: 'sess-abc' });
    // Original request body remains readable because extractBodyLockHints cloned it
    const originalBody = (await req.json()) as { sessionId: string; exam: string };
    expect(originalBody.exam).toBe('demo-f');
  });
});

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

describe(
  '#224 Row 6 — Target exam resolution on lock-checked API requests (transactional real Postgres)',
  () => {
    let testDb: IsolatedTestDatabase;
    let pool: Pool;

    beforeAll(async () => {
      testDb = await createIsolatedTestDatabase('cross_exam_locks');
      await runMigrations({ connectionString: testDb.connectionString });
      pool = new Pool({ connectionString: testDb.connectionString });
    });

    afterAll(async () => {
      if (pool) {
        await pool.end();
      }
      if (testDb) {
        await testDb.drop();
      }
    });

    it('resolves target exam via (a) body/query exam, (b) attemptId, (c) recall/debrief session exam_id, and (d) ccar-f default (never chosen_exam_id), and leaves 1-open-Course viewers unsuffixed', async () => {
      const client: PoolClient = await pool.connect();

      const suffix = crypto.randomUUID().slice(0, 8);
      const relAf = `rel_224_af_${suffix}`;
      const nsAf = `ns_224_af_${suffix}`;
      const relDemo = `rel_224_demo_${suffix}`;
      const nsDemo = `ns_224_demo_${suffix}`;
      const learnerId = crypto.randomUUID();
      const demoAttemptId = `att_224_demo_${suffix}`;
      const demoDebriefSessionId = `sess_224_debrief_${suffix}`;
      const demoRecallTutorSessionId = `sess_224_recall_${suffix}`;
      const demoRecallDailyId = `rsess_224_daily_${suffix}`;

      try {
        await client.query('BEGIN');

        await client.query(
          `INSERT INTO learners (id, workos_user_id, email, chosen_exam_id)
           VALUES ($1, $2, $3, 'demo-f')`,
          [learnerId, `wos_224_${suffix}`, `lock-224-${suffix}@example.com`]
        );

        await client.query(
          `INSERT INTO content_releases (id, manifest_hash, version_label, status, manifest_json, exam_id)
           VALUES
             ($1, $2, 'af-224', 'published', '{}'::jsonb, 'ccar-f'),
             ($3, $4, 'demo-224', 'published', '{}'::jsonb, 'demo-f')`,
          [relAf, sha256Hex(relAf), relDemo, sha256Hex(relDemo)]
        );
        await client.query(
          `INSERT INTO release_pairs (content_release_id, pinecone_namespace, corpus_version)
           VALUES
             ($1, $2, '2026-06-15'),
             ($3, $4, '2026-06-15')`,
          [relAf, nsAf, relDemo, nsDemo]
        );
        await client.query(
          `INSERT INTO courses (content_release_id, course_id, title, exam_code, exam_guide_version, summary)
           VALUES
             ($1, 'ccar-f', 'Claude Certified Architect – Foundations', 'CCAR-F', '1.2', 'AF'),
             ($2, 'demo-f', 'Claude Certified Demo – Foundations', 'DEMO-F', '1.0', 'Demo')`,
          [relAf, relDemo]
        );
        await client.query(
          `INSERT INTO exam_domains (content_release_id, domain_id, course_id, title, weight_percent, display_order)
           VALUES ($1, 'demof-d1', 'demo-f', 'Demo Domain 1', 100, 1)`,
          [relDemo]
        );
        await client.query(
          `INSERT INTO topics (content_release_id, topic_id, domain_id, title, summary, display_order)
           VALUES ($1, 'demof-topic-alpha', 'demof-d1', 'Alpha topic', 'Summary', 1)`,
          [relDemo]
        );
        await client.query(
          `INSERT INTO assessment_forms (
             content_release_id, form_id, stable_form_id, form_kind, topic_id,
             title, slug, description, form_role, display_order
           ) VALUES ($1, 'demof-tt-alpha', 'demof-tt-alpha', 'topic_test', 'demof-topic-alpha', 'Topic test', 'topic-test', 'Desc', 'end_of_topic', 1)`,
          [relDemo]
        );

        // Activate ccar-f (live) and demo-f (hidden: live_since IS NULL) inside this
        // rolled-back transaction so we can test BOTH:
        // - viewerTwoCourses (canOpenHiddenCourses: true -> 2 open Courses)
        // - viewerOneCourse  (canOpenHiddenCourses: false -> 1 open Course)
        await client.query(
          `DELETE FROM active_release WHERE exam_id IN ('ccar-f', 'demo-f') OR singleton_id IN (1, 90)`
        );
        await client.query(
          `INSERT INTO active_release (singleton_id, content_release_id, pinecone_namespace, exam_id, live_since)
           VALUES
             (1, $1, $2, 'ccar-f', '2026-06-01T00:00:00Z'),
             (90, $3, $4, 'demo-f', NULL)`,
          [relAf, nsAf, relDemo, nsDemo]
        );

        await client.query(
          `INSERT INTO attempts (
             id, learner_id, form_id, form_kind, topic_id,
             pinned_content_release_id, pinned_corpus_namespace, status, is_practice,
             started_at, submitted_at, updated_at
           ) VALUES ($1, $2, 'demof-tt-alpha', 'topic_test', 'demof-topic-alpha', $3, $4, 'submitted', false, NOW(), NOW(), NOW())`,
          [demoAttemptId, learnerId, relDemo, nsDemo]
        );

        await client.query(
          `INSERT INTO tutor_sessions (
             id, learner_id, session_kind, attempt_id,
             pinned_content_release_id, pinned_corpus_namespace
           ) VALUES ($1, $2, 'debrief', $3, $4, $5)`,
          [demoDebriefSessionId, learnerId, demoAttemptId, relDemo, nsDemo]
        );

        await client.query(
          `INSERT INTO tutor_sessions (
             id, learner_id, session_kind, recall_date,
             pinned_content_release_id, pinned_corpus_namespace
           ) VALUES ($1, $2, 'recall', '2026-06-15', $3, $4)`,
          [demoRecallTutorSessionId, learnerId, relDemo, nsDemo]
        );
        await client.query(
          `INSERT INTO recall_daily_sessions (
             id, learner_id, exam_id, local_date, tutor_session_id,
             content_release_id, items_json, current_question_index
           ) VALUES ($1, $2, 'demo-f', '2026-06-15', $3, $4, '[]'::jsonb, 0)`,
          [demoRecallDailyId, learnerId, demoRecallTutorSessionId, relDemo]
        );

        const viewerTwoCourses = {
          learnerId,
          isGuest: false,
          canOpenHiddenCourses: true,
        };
        const viewerOneCourse = {
          learnerId,
          isGuest: false,
          canOpenHiddenCourses: false,
        };

        // (a) Forwarded open `exam` in query string (e.g. DELETE /api/lesson/drafts?exam=demo-f)
        const qPayload = await buildRequestAssessmentLockPayload({
          learner: viewerTwoCourses,
          request: new Request(
            'http://localhost:3000/api/lesson/drafts?draftKey=demof-1&exam=demo-f',
            { method: 'DELETE' }
          ),
          activeAttempt: AF_MOCK_ATTEMPT,
          db: client,
        });
        expect(qPayload.title).toBe('Mock exam 1');
        expect(qPayload.message).toBe(
          'Mock exam 1 (Architect – Foundations) is currently in progress. Finish or abandon it before using the Tutor or saving changes.'
        );

        // (a) Forwarded open `exam` in JSON body matching active attempt -> unsuffixed
        const sameExamPayload = await buildRequestAssessmentLockPayload({
          learner: viewerTwoCourses,
          request: new Request('http://localhost:3000/api/recall/skip', { method: 'POST' }),
          activeAttempt: AF_MOCK_ATTEMPT,
          explicitExam: 'ccar-f',
          db: client,
        });
        expect(sameExamPayload.message).toBe(
          'Mock exam 1 is currently in progress. Finish or abandon it before using the Tutor or saving changes.'
        );

        // (b) `attemptId` on POST /api/debrief resolves to demo-f -> suffixes ccar-f lock
        const debriefPayload = await buildRequestAssessmentLockPayload({
          learner: viewerTwoCourses,
          request: new Request('http://localhost:3000/api/debrief', { method: 'POST' }),
          activeAttempt: AF_MOCK_ATTEMPT,
          attemptId: demoAttemptId,
          db: client,
        });
        expect(debriefPayload.title).toBe('Mock exam 1');
        expect(debriefPayload.message).toBe(
          'Mock exam 1 (Architect – Foundations) is currently in progress. Finish or abandon it before using the Tutor or saving changes.'
        );

        // (c) Session-keyed recall daily session without `exam` -> resolves to demo-f -> suffixes ccar-f lock
        // POST /api/recall/session passes `body.sessionId` = `recall_daily_sessions.tutor_session_id`.
        const recallPayload = await buildRequestAssessmentLockPayload({
          learner: viewerTwoCourses,
          request: new Request('http://localhost:3000/api/recall/session', { method: 'POST' }),
          activeAttempt: AF_MOCK_ATTEMPT,
          recallSessionId: demoRecallTutorSessionId,
          db: client,
        });
        expect(recallPayload.message).toBe(
          'Mock exam 1 (Architect – Foundations) is currently in progress. Finish or abandon it before using the Tutor or saving changes.'
        );

        // (c) Session-keyed recall tutor_session without `exam` (e.g. POST /api/tutor) -> resolves to demo-f
        const recallTutorPayload = await buildRequestAssessmentLockPayload({
          learner: viewerTwoCourses,
          request: new Request('http://localhost:3000/api/tutor', { method: 'POST' }),
          activeAttempt: AF_MOCK_ATTEMPT,
          sessionId: demoRecallTutorSessionId,
          db: client,
        });
        expect(recallTutorPayload.message).toBe(
          'Mock exam 1 (Architect – Foundations) is currently in progress. Finish or abandon it before using the Tutor or saving changes.'
        );

        // (c) Session-keyed debrief tutor_session without `exam` -> resolves to demo-f -> suffixes ccar-f lock
        const debriefSessionPayload = await buildRequestAssessmentLockPayload({
          learner: viewerTwoCourses,
          request: new Request('http://localhost:3000/api/tutor', { method: 'POST' }),
          activeAttempt: AF_MOCK_ATTEMPT,
          sessionId: demoDebriefSessionId,
          db: client,
        });
        expect(debriefSessionPayload.message).toBe(
          'Mock exam 1 (Architect – Foundations) is currently in progress. Finish or abandon it before using the Tutor or saving changes.'
        );

        // (d) No exam/session supplied -> defaults to 'ccar-f' (NEVER chosen_exam_id='demo-f'!)
        const defaultDemoLock = await buildRequestAssessmentLockPayload({
          learner: viewerTwoCourses,
          request: new Request('http://localhost:3000/api/recall/skip', { method: 'POST' }),
          activeAttempt: DEMO_MOCK_ATTEMPT,
          db: client,
        });
        expect(defaultDemoLock.title).toBe('Mock exam 1');
        expect(defaultDemoLock.message).toBe(
          'Mock exam 1 (Demo – Foundations) is currently in progress. Finish or abandon it before using the Tutor or saving changes.'
        );

        const defaultAfLock = await buildRequestAssessmentLockPayload({
          learner: viewerTwoCourses,
          request: new Request('http://localhost:3000/api/recall/skip', { method: 'POST' }),
          activeAttempt: AF_MOCK_ATTEMPT,
          db: client,
        });
        expect(defaultAfLock.message).toBe(
          'Mock exam 1 is currently in progress. Finish or abandon it before using the Tutor or saving changes.'
        );

        // 1-open-Course viewer -> stays byte-for-byte unsuffixed even with a cross-exam attempt
        const oneCoursePayload = await buildRequestAssessmentLockPayload({
          learner: viewerOneCourse,
          request: new Request('http://localhost:3000/api/recall/skip', { method: 'POST' }),
          activeAttempt: DEMO_MOCK_ATTEMPT,
          db: client,
        });
        expect(oneCoursePayload.message).toBe(
          'Mock exam 1 is currently in progress. Finish or abandon it before using the Tutor or saving changes.'
        );
      } finally {
        await client.query('ROLLBACK').catch(() => {});
        client.release();
      }
    });
  }
);
