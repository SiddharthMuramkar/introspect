import type { ActiveAssessmentAttemptSummary } from '@/lib/assessments/types';
import {
  assertNoSecretFields,
  getActiveReleasePair,
  getCourseOutline,
  isPoolInstance,
  type CourseOutlineDTO,
  type DbQueryable,
} from '@/lib/content/projections';
import {
  ensureOverdueAttemptsFinalized,
  getActiveAssessmentAttempt,
  resolveAuthoritativeTxNow,
} from '@/lib/db/learner-lock';
import {
  computeLearnerMastery,
  createNotStartedMastery,
  formatAccuracyPct,
  type LearnerMasterySnapshot,
  type MasterySummaryDTO,
} from '@/lib/mastery';
import {
  getOpenReviewFlagsForLearner,
  sortOpenReviewFlags,
} from '@/lib/mocks/review-flags';
import { getLearnerMockResultsByForm } from '@/lib/mocks/service';
import type {
  MockDomainBreakdownRowDTO,
  MockFirstAttemptSummaryDTO,
  OpenReviewFlagDTO,
} from '@/lib/mocks/types';
import {
  CANONICAL_EXAM_DOMAINS,
  CANONICAL_MOCK_EXAMS,
  CCAR_F_EXAM_FORMAT,
} from './blueprint';
import {
  compareTopicTestsForDisplay,
  formatAssessmentName,
  formatLearnerTitle,
  formatMockExamName,
  formatTopicTestName,
  getExamDomainPlainLine,
} from './learner-copy';

export type LessonCompletionStatus = 'not_started' | 'in_progress' | 'completed';

/**
 * Active assessment input for Course Home Priority 0 (`resume_attempt`).
 */
export interface ActiveAttemptInput {
  attemptId: string;
  formId: string;
  formKind: 'topic_test' | 'mock_exam';
  title: string;
  expiresAt?: string | null;
  remainingSeconds?: number | null;
}

export interface CourseHomeSecondaryActionDTO {
  kind:
    | 'baseline_mock'
    | 'course_overview'
    | 'topic_test'
    | 'topic_detail'
    | 'abandon_attempt'
    | 'practice_retake'
    | 'all_mocks';
  label: string;
  href: string;
}

export interface CourseHomePrimaryActionDTO {
  kind:
    | 'resume_attempt'
    | 'continue_lesson'
    | 'review_topic'
    | 'review_suggestion'
    | 'start_lesson'
    | 'next_lesson'
    | 'take_mock_exam'
    | 'post_mocks_polish'
    | 'all_lessons_completed';
  isBrandNewLearner: boolean;
  headline: string;
  description: string;
  ctaLabel: string;
  ctaHref: string;
  lessonId: string | null;
  topicId: string | null;
  attemptId: string | null;
  taskStatementId?: string | null;
  mockFormId?: string | null;
  secondaryActions: CourseHomeSecondaryActionDTO[];
}

export interface CourseHomeTopicLessonSummaryDTO {
  lessonId: string;
  title: string;
  slug: string;
  displayOrder: number;
  isLab: boolean;
  status: LessonCompletionStatus;
  href: string;
  unlocked: true;
}

export interface CourseHomeTopicTestSummaryDTO {
  formId: string;
  stableFormId: string;
  title: string;
  formRole: 'mid_topic' | 'end_of_topic';
  displayOrder: number;
  itemCount: number;
  href: string;
  unlocked: true;
}

export interface CourseHomeTopicSummaryDTO {
  topicId: string;
  domainId: string;
  title: string;
  summary: string;
  displayOrder: number;
  taskStatementIds: string[];
  totalLessons: number;
  completedLessons: number;
  inProgressLessons: number;
  notStartedLessons: number;
  topicTestCount: number;
  hasSplitTopicTests: boolean;
  href: string;
  unlocked: true;
  mastery: MasterySummaryDTO;
  openReviewFlags: OpenReviewFlagDTO[];
  lessons: CourseHomeTopicLessonSummaryDTO[];
  topicTests: CourseHomeTopicTestSummaryDTO[];
}

export interface CourseHomeExamDomainDTO {
  domainId: string;
  code: string;
  title: string;
  plainLine: string;
  weightPercent: number;
  displayOrder: number;
  taskStatementRange: string;
  plannedTopicCount: number;
  hasPublishedContent: boolean;
  totalLessons: number;
  completedLessons: number;
  inProgressLessons: number;
  mastery: MasterySummaryDTO;
  openReviewFlagCount: number;
  openReviewFlags: OpenReviewFlagDTO[];
  topics: CourseHomeTopicSummaryDTO[];
}

export interface CourseHomeMockExamDTO {
  formId: string;
  stableFormId: string;
  title: string;
  timeLimitSeconds: number;
  scenarioCount: number;
  itemCount: number;
  displayOrder: number;
  description: string;
  isPublished: boolean;
  href: string;
  unlocked: true;
  firstAttemptScore: MockFirstAttemptSummaryDTO | null;
  practiceCount: number;
  isActiveAttempt: boolean;
  activeAttemptId: string | null;
}

export interface CourseHomeDTO {
  learnerId: string;
  contentReleaseId: string | null;
  serverNow: string;
  activeAttempt: ActiveAssessmentAttemptSummary | null;
  course: {
    courseId: string;
    title: string;
    examCode: string;
    examGuideVersion: string;
    summary: string;
  };
  primaryAction: CourseHomePrimaryActionDTO;
  openReviewFlags: OpenReviewFlagDTO[];
  examDomains: CourseHomeExamDomainDTO[];
  mockExams: CourseHomeMockExamDTO[];
  totals: {
    publishedTopics: number;
    publishedLessons: number;
    completedLessons: number;
    inProgressLessons: number;
  };
}

export interface TopicDetailTaskStatementDTO {
  taskStatementId: string;
  title: string;
  description: string;
  examGuideVersion: string;
  isV12Addition: boolean;
}

export interface TopicDetailLessonDTO {
  lessonId: string;
  title: string;
  slug: string;
  displayOrder: number;
  isLab: boolean;
  status: LessonCompletionStatus;
  currentBeatIndex: number;
  totalBeats: number | null;
  completedAt: string | null;
  updatedAt: string | null;
  href: string;
  unlocked: true;
}

export interface TopicDetailTopicTestDTO {
  formId: string;
  stableFormId: string;
  title: string;
  slug: string;
  formRole: 'mid_topic' | 'end_of_topic';
  displayOrder: number;
  itemCount: number;
  description: string;
  timingPolicy: 'untimed';
  assistancePolicy: 'unassisted';
  href: string;
  unlocked: true;
}

export interface TopicDetailPastAttemptDTO {
  attemptId: string;
  formId: string;
  formTitle: string;
  status: 'submitted' | 'expired';
  submittedAt: string;
  correctCount: number;
  totalItems: number;
  unansweredCount: number;
  accuracyPct: number;
  elapsedSeconds: number;
  resultsUrl: string;
  hasDebriefSession: boolean;
  debriefUrl: string;
}

export interface TopicDetailPrimaryActionDTO {
  kind: 'continue_lesson' | 'start_lesson' | 'take_topic_test' | 'review_lesson';
  ctaLabel: string;
  ctaHref: string;
  description: string;
}

export interface TopicDetailDTO {
  learnerId: string;
  contentReleaseId: string;
  examDomain: {
    domainId: string;
    code: string;
    title: string;
    weightPercent: number;
    displayOrder: number;
  };
  topic: {
    topicId: string;
    title: string;
    summary: string;
    displayOrder: number;
    taskStatementIds: string[];
    unlocked: true;
  };
  mastery: MasterySummaryDTO;
  openReviewFlags: OpenReviewFlagDTO[];
  taskStatements: TopicDetailTaskStatementDTO[];
  progressSummary: {
    totalLessons: number;
    completedLessons: number;
    inProgressLessons: number;
    notStartedLessons: number;
  };
  primaryAction: TopicDetailPrimaryActionDTO;
  lessons: TopicDetailLessonDTO[];
  topicTests: TopicDetailTopicTestDTO[];
  pastAttempts: TopicDetailPastAttemptDTO[];
}

export interface InProgressLessonRecencyEntry {
  lessonId: string;
  topicId: string | null;
  title: string;
  updatedAt: string;
}

export interface ResolvePrimaryActionInput {
  examDomains: readonly CourseHomeExamDomainDTO[];
  mockExams: readonly CourseHomeMockExamDTO[];
  inProgressLessonsByRecency: readonly InProgressLessonRecencyEntry[];
  activeAttempt?: ActiveAttemptInput | null;
  completedTopicTestFormIds?: ReadonlySet<string>;
  openReviewFlags?: readonly OpenReviewFlagDTO[];
  hasAnyMockResults?: boolean;
}

interface RawLearnerLessonProgressRow {
  lesson_id: string;
  status: LessonCompletionStatus;
  current_beat_index: number;
  total_beats: number;
  completed_at: Date | string | null;
  updated_at: Date | string;
}

function toIsoString(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function formatDurationShort(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')} remaining`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')} remaining`;
}

function resolveBaselineMock(mockExams: readonly CourseHomeMockExamDTO[]): {
  title: string;
  href: string;
} {
  const canonicalMock1 =
    mockExams.find(
      (m) =>
        m.formId === 'mock-exam-1' ||
        m.stableFormId === 'mock-exam-1' ||
        m.displayOrder === 1
    ) ?? mockExams[0];
  if (canonicalMock1) {
    return {
      title: formatMockExamName({
        displayOrder: canonicalMock1.displayOrder,
        stableFormId: canonicalMock1.stableFormId,
        formId: canonicalMock1.formId,
        rawTitle: canonicalMock1.title,
      }),
      href: canonicalMock1.href,
    };
  }
  return {
    title: formatMockExamName({ displayOrder: 1, formId: 'mock-exam-1' }),
    href: '/mocks/mock-exam-1',
  };
}

function formatActiveAttemptTitle(
  activeAttempt: ActiveAttemptInput,
  examDomains: readonly CourseHomeExamDomainDTO[],
  mockExams: readonly CourseHomeMockExamDTO[]
): string {
  if (activeAttempt.formKind === 'mock_exam') {
    const matchedMock = mockExams.find(
      (m) => m.formId === activeAttempt.formId || m.stableFormId === activeAttempt.formId
    );
    return formatAssessmentName({
      formKind: 'mock_exam',
      displayOrder: matchedMock?.displayOrder,
      stableFormId: matchedMock?.stableFormId,
      formId: activeAttempt.formId,
      rawTitle: activeAttempt.title,
    });
  }

  for (const domain of examDomains) {
    for (const topic of domain.topics) {
      const idx = topic.topicTests.findIndex(
        (tt) => tt.formId === activeAttempt.formId || tt.stableFormId === activeAttempt.formId
      );
      if (idx !== -1) {
        const matchedTest = topic.topicTests[idx];
        return formatAssessmentName({
          formKind: 'topic_test',
          scope: 'global',
          topicTitle: topic.title,
          formRole: matchedTest.formRole,
          testNumber: idx + 1,
          totalTestsInTopic: topic.topicTests.length,
        });
      }
    }
  }

  const trimmed = activeAttempt.title.trim();
  if (/^Topic test(?:\s+\d+\s+of\s+\d+)?(?::\s+.+)?$/.test(trimmed)) {
    return trimmed;
  }

  return formatAssessmentName({
    formKind: 'topic_test',
    scope: 'global',
    formId: activeAttempt.formId,
    rawTitle: activeAttempt.title,
  });
}

function findLesson11OrFirstAvailable(
  examDomains: readonly CourseHomeExamDomainDTO[]
): { lessonId: string; topicId: string | null; title: string; href: string } {
  const orderedLessons: Array<{
    domainId: string;
    topicId: string;
    lessonId: string;
    title: string;
    href: string;
  }> = [];

  for (const domain of examDomains) {
    for (const topic of domain.topics) {
      for (const lesson of topic.lessons) {
        orderedLessons.push({
          domainId: domain.domainId,
          topicId: topic.topicId,
          lessonId: lesson.lessonId,
          title: lesson.title,
          href: lesson.href,
        });
      }
    }
  }

  const exactLesson11 =
    orderedLessons.find(
      (l) =>
        l.lessonId === 'topic-1-1-lesson-1' ||
        l.lessonId === 'lesson-1-1' ||
        l.lessonId === '1.1'
    ) ??
    orderedLessons.find((l) => l.topicId === 'topic-1-1') ??
    orderedLessons.find((l) => l.domainId === 'd1') ??
    orderedLessons[0];

  if (exactLesson11) {
    return {
      lessonId: exactLesson11.lessonId,
      topicId: exactLesson11.topicId,
      title: exactLesson11.title,
      href: exactLesson11.href,
    };
  }

  return {
    lessonId: 'topic-1-1-lesson-1',
    topicId: 'topic-1-1',
    title: 'first lesson',
    href: '/lessons/topic-1-1-lesson-1',
  };
}

function pickWeakestExamDomainForPolish(
  examDomains: readonly CourseHomeExamDomainDTO[],
  mockExams: readonly CourseHomeMockExamDTO[]
): {
  domain: CourseHomeExamDomainDTO;
  accuracyPct: number | null;
  sourceLabel: string;
} | null {
  if (examDomains.length === 0) return null;

  // Aggregate first-attempt Mock Exam domain performance across completed Mock Exams
  const mockDomainAgg = new Map<string, { correct: number; total: number }>();
  for (const mock of mockExams) {
    const breakdown: readonly MockDomainBreakdownRowDTO[] =
      mock.firstAttemptScore?.domainBreakdown ?? [];
    for (const row of breakdown) {
      const cur = mockDomainAgg.get(row.domainId) ?? { correct: 0, total: 0 };
      cur.correct += row.correct;
      cur.total += row.total;
      mockDomainAgg.set(row.domainId, cur);
    }
  }

  const candidates = examDomains.map((domain) => {
    const mockAgg = mockDomainAgg.get(domain.domainId);
    if (mockAgg && mockAgg.total > 0) {
      const pct = Math.round((mockAgg.correct / mockAgg.total) * 1000) / 10;
      return {
        domain,
        correct: mockAgg.correct,
        total: mockAgg.total,
        accuracyPct: pct,
        sourceLabel: `${formatAccuracyPct(pct)} across first mock exam attempts`,
      };
    }
    const m = domain.mastery;
    return {
      domain,
      correct: m.correctSlots,
      total: m.coveredSlots,
      accuracyPct: m.accuracyPct,
      sourceLabel:
        m.accuracyPct !== null
          ? `${formatAccuracyPct(m.accuracyPct)} on topic tests`
          : m.bandLabel,
    };
  });

  candidates.sort((a, b) => {
    if (a.total > 0 && b.total > 0) {
      const ratioDiff = a.correct * b.total - b.correct * a.total;
      if (ratioDiff !== 0) return ratioDiff;
    } else if (a.accuracyPct !== null && b.accuracyPct !== null) {
      if (a.accuracyPct !== b.accuracyPct) return a.accuracyPct - b.accuracyPct;
    } else if (a.accuracyPct === null && b.accuracyPct !== null) {
      return -1;
    } else if (a.accuracyPct !== null && b.accuracyPct === null) {
      return 1;
    }

    // Tie-break by higher exam weight first, then canonical Domain display order
    if (a.domain.weightPercent !== b.domain.weightPercent) {
      return b.domain.weightPercent - a.domain.weightPercent;
    }
    return a.domain.displayOrder - b.domain.displayOrder;
  });

  const weakest = candidates[0];
  return weakest
    ? {
        domain: weakest.domain,
        accuracyPct: weakest.accuracyPct,
        sourceLabel: weakest.sourceLabel,
      }
    : null;
}

function buildPostMocksPolishAction(
  examDomains: readonly CourseHomeExamDomainDTO[],
  mockExams: readonly CourseHomeMockExamDTO[]
): CourseHomePrimaryActionDTO {
  const weakest = pickWeakestExamDomainForPolish(examDomains, mockExams);
  const completedMocks = mockExams
    .filter((m) => m.firstAttemptScore !== null)
    .sort((a, b) => {
      const fa = a.firstAttemptScore!;
      const fb = b.firstAttemptScore!;
      const diff = fa.overallCorrect * fb.overallTotal - fb.overallCorrect * fa.overallTotal;
      if (diff !== 0) return diff;
      return a.displayOrder - b.displayOrder;
    });
  const practiceTarget = completedMocks[0] ?? mockExams[0] ?? null;
  const practiceTargetTitle = practiceTarget
    ? formatMockExamName({
        displayOrder: practiceTarget.displayOrder,
        stableFormId: practiceTarget.stableFormId,
        formId: practiceTarget.formId,
        rawTitle: practiceTarget.title,
      })
    : null;

  const weakestTopic = weakest?.domain.topics.length
    ? [...weakest.domain.topics].sort((a, b) => {
        const mA = a.mastery;
        const mB = b.mastery;
        if (mA.coveredSlots > 0 && mB.coveredSlots > 0) {
          const diff = mA.correctSlots * mB.coveredSlots - mB.correctSlots * mA.coveredSlots;
          if (diff !== 0) return diff;
        }
        return a.displayOrder - b.displayOrder;
      })[0]
    : null;

  const secondaryActions: CourseHomeSecondaryActionDTO[] = [];
  if (practiceTarget && practiceTargetTitle) {
    secondaryActions.push({
      kind: 'practice_retake',
      label: `Practice ${practiceTargetTitle}`,
      href: practiceTarget.href,
    });
  }
  secondaryActions.push({
    kind: 'all_mocks',
    label: 'All mock exams',
    href: '/mocks',
  });
  secondaryActions.push({
    kind: 'course_overview',
    label: 'About the exam',
    href: '/course/overview',
  });

  if (weakest) {
    const ctaHref = weakestTopic ? weakestTopic.href : '/mocks';
    const ctaLabel = weakestTopic
      ? `Review ${weakestTopic.title}`
      : `Review ${weakest.domain.title}`;
    return {
      kind: 'post_mocks_polish',
      isBrandNewLearner: false,
      headline: 'All four mock exams completed.',
      description: `Your lowest-scoring area is ${weakest.domain.title} (${weakest.sourceLabel}). Review that topic or take a timed practice retake before exam day.`,
      ctaLabel,
      ctaHref,
      lessonId: null,
      topicId: weakestTopic?.topicId ?? null,
      attemptId: null,
      mockFormId: practiceTarget?.formId ?? null,
      secondaryActions,
    };
  }

  return {
    kind: 'post_mocks_polish',
    isBrandNewLearner: false,
    headline: 'All four mock exams completed.',
    description:
      'Review your mock exam results or take a timed practice retake to stay sharp before exam day.',
    ctaLabel: practiceTargetTitle ? `Practice ${practiceTargetTitle}` : 'Review mock exams',
    ctaHref: practiceTarget ? practiceTarget.href : '/mocks',
    lessonId: null,
    topicId: null,
    attemptId: null,
    mockFormId: practiceTarget?.formId ?? null,
    secondaryActions: [
      {
        kind: 'course_overview',
        label: 'About the exam',
        href: '/course/overview',
      },
    ],
  };
}

/**
 * Pure 7-level priority resolver for the single Course Home primary action.
 *
 * Exact Priority Cascade (Spec + ADR-0003 + Ticket #35):
 * 0. Active `in_progress` assessment attempt -> Resume (+ live remaining time + quiet Abandon)
 * 1. Most recently updated `in_progress` Lesson -> "Continue <Lesson Title>"
 * 2. `Needs Review` Topics (< 65% Topic Test Mastery) -> lowest accuracy first,
 *    then Exam Domain display order, then Topic display order within Domain
 * 3. Open Task Statement review suggestions (`review_flags`) -> most recently raised first,
 *    tie-broken by lowest `correct/total` accuracy
 * 4. Next incomplete Topic / Lesson (or Lesson 1.1 for brand-new learner with quiet Mock 1
 *    baseline & Course overview links) when NOT all five Exam Domains are Mastered
 * 5. Next untouched Mock Exam (`Mock Exam 1..4`) once ALL FIVE Exam Domains are `Mastered`
 * 6. Weakest Exam Domain / Practice retake guidance after all 4 Mock Exams have first attempts
 */
export function resolveCourseHomePrimaryAction(
  input: ResolvePrimaryActionInput
): CourseHomePrimaryActionDTO {
  const {
    examDomains,
    mockExams,
    inProgressLessonsByRecency,
    activeAttempt = null,
    completedTopicTestFormIds = new Set<string>(),
    openReviewFlags = [],
    hasAnyMockResults: explicitHasAnyMockResults,
  } = input;

  const baselineMock = resolveBaselineMock(mockExams);
  const orderedMocks = [...mockExams].sort((a, b) => a.displayOrder - b.displayOrder);
  const hasAnyMockResults =
    explicitHasAnyMockResults ??
    orderedMocks.some(
      (m) => m.firstAttemptScore !== null || (m.practiceCount ?? 0) > 0
    );

  // Priority 0 (#32/#35): active unassisted Topic Test or Mock Exam attempt
  if (activeAttempt) {
    const isMock = activeAttempt.formKind === 'mock_exam';
    const formattedTitle = formatActiveAttemptTitle(activeAttempt, examDomains, orderedMocks);
    const timeNote =
      isMock && typeof activeAttempt.remainingSeconds === 'number'
        ? ` (${formatDurationShort(activeAttempt.remainingSeconds)})`
        : '';
    return {
      kind: 'resume_attempt',
      isBrandNewLearner: false,
      headline: isMock ? 'Resume your timed mock exam.' : 'Resume your topic test.',
      description: `${formattedTitle} is currently in progress${timeNote}. Resume to finish or abandon it before returning to lessons with the Tutor.`,
      ctaLabel: isMock ? `Resume ${formattedTitle}` : 'Resume topic test',
      ctaHref: `/attempts/${encodeURIComponent(activeAttempt.attemptId)}`,
      lessonId: null,
      topicId: null,
      attemptId: activeAttempt.attemptId,
      mockFormId: isMock ? activeAttempt.formId : null,
      secondaryActions: [
        {
          kind: 'course_overview',
          label: 'About the exam',
          href: '/course/overview',
        },
      ],
    };
  }

  // Priority 1: most recently updated in_progress Lesson
  if (inProgressLessonsByRecency.length > 0) {
    const latest = inProgressLessonsByRecency[0];
    const latestTitle = formatLearnerTitle(latest.title);
    const secondaryActions: CourseHomeSecondaryActionDTO[] = [];
    if (latest.topicId) {
      secondaryActions.push({
        kind: 'topic_detail',
        label: 'View topic',
        href: `/topics/${encodeURIComponent(latest.topicId)}`,
      });
    }
    secondaryActions.push({
      kind: 'course_overview',
      label: 'About the exam',
      href: '/course/overview',
    });

    return {
      kind: 'continue_lesson',
      isBrandNewLearner: false,
      headline: 'Pick up where you left off.',
      description: `Continue ${latestTitle} with the Tutor, or pick any topic or lesson below.`,
      ctaLabel: `Continue ${latestTitle}`,
      ctaHref: `/lessons/${encodeURIComponent(latest.lessonId)}`,
      lessonId: latest.lessonId,
      topicId: latest.topicId,
      attemptId: null,
      secondaryActions,
    };
  }

  // Priority 2 (#33): Needs Review Topics — lowest accuracy first, then Exam Domain order,
  // then Topic display order within the Domain.
  const needsReviewTopics = examDomains
    .flatMap((domain) =>
      domain.topics
        .filter((topic) => topic.mastery?.band === 'needs_review')
        .map((topic) => ({
          domainDisplayOrder: domain.displayOrder,
          topic,
        }))
    )
    .sort((a, b) => {
      const mA = a.topic.mastery;
      const mB = b.topic.mastery;
      if (mA && mB && mA.coveredSlots > 0 && mB.coveredSlots > 0) {
        const diff = mA.correctSlots * mB.coveredSlots - mB.correctSlots * mA.coveredSlots;
        if (diff !== 0) return diff;
      } else {
        const accA = mA?.accuracyPct ?? 0;
        const accB = mB?.accuracyPct ?? 0;
        if (accA !== accB) return accA - accB;
      }
      if (a.domainDisplayOrder !== b.domainDisplayOrder) {
        return a.domainDisplayOrder - b.domainDisplayOrder;
      }
      if (a.topic.displayOrder !== b.topic.displayOrder) {
        return a.topic.displayOrder - b.topic.displayOrder;
      }
      return a.topic.topicId.localeCompare(b.topic.topicId);
    });

  if (needsReviewTopics.length > 0) {
    const top = needsReviewTopics[0].topic;
    const secondaryActions: CourseHomeSecondaryActionDTO[] = [];
    if (top.topicTests.length > 0) {
      const firstTest = top.topicTests[0];
      const globalTestName = formatTopicTestName({
        scope: 'global',
        topicTitle: top.title,
        formRole: firstTest.formRole,
        testNumber: 1,
        totalTestsInTopic: top.topicTests.length,
      });
      secondaryActions.push({
        kind: 'topic_test',
        label: `Retake ${globalTestName}`,
        href: firstTest.href,
      });
    }
    secondaryActions.push({
      kind: 'course_overview',
      label: 'About the exam',
      href: '/course/overview',
    });

    return {
      kind: 'review_topic',
      isBrandNewLearner: false,
      headline: 'Strengthen your weakest topic.',
      description: `${top.title} is marked Needs review (${formatAccuracyPct(
        top.mastery?.accuracyPct
      )} on topic tests). Revisit its lessons or retake the topic test without the Tutor.`,
      ctaLabel: `Review ${top.title}`,
      ctaHref: top.href,
      lessonId: null,
      topicId: top.topicId,
      attemptId: null,
      secondaryActions,
    };
  }

  // Priority 3 (#35): Open Task Statement review suggestions — most recently raised first,
  // tie-broken by lowest `correct/total` accuracy.
  if (openReviewFlags.length > 0) {
    const sortedFlags = sortOpenReviewFlags(openReviewFlags);
    const topFlag = sortedFlags[0];
    const flagTopicTitle = formatLearnerTitle(topFlag.topicTitle);
    const secondaryActions: CourseHomeSecondaryActionDTO[] = [
      {
        kind: 'all_mocks',
        label: 'View mock exams',
        href: '/mocks',
      },
      {
        kind: 'course_overview',
        label: 'About the exam',
        href: '/course/overview',
      },
    ];

    return {
      kind: 'review_suggestion',
      isBrandNewLearner: false,
      headline: `Review exam objective ${topFlag.taskStatementId}.`,
      description: `Your first mock exam scored ${topFlag.lastCorrect}/${topFlag.lastTotal} (${formatAccuracyPct(
        topFlag.lastAccuracyPct
      )}) on Exam objective ${topFlag.taskStatementId} (${topFlag.taskStatementTitle}) in ${flagTopicTitle}. Score at least 80% on a topic test or another first mock exam to clear this suggestion.`,
      ctaLabel: `Review ${flagTopicTitle}`,
      ctaHref: topFlag.topicHref,
      lessonId: null,
      topicId: topFlag.topicId,
      attemptId: null,
      taskStatementId: topFlag.taskStatementId,
      secondaryActions,
    };
  }

  // Check Priority 5 & 6 gate: ALL FIVE Exam Domains are Mastered
  const allFiveDomainsMastered =
    examDomains.length === CANONICAL_EXAM_DOMAINS.length &&
    examDomains.every((d) => d.mastery?.band === 'mastered');

  const untouchedMocks = orderedMocks.filter((m) => m.firstAttemptScore === null);
  const allFourMocksCompleted =
    orderedMocks.length >= CANONICAL_MOCK_EXAMS.length &&
    untouchedMocks.length === 0;

  if (allFiveDomainsMastered) {
    // Priority 5: Next untouched Mock Exam (1..4)
    if (untouchedMocks.length > 0) {
      const nextMock = untouchedMocks[0];
      const nextMockTitle = formatMockExamName({
        displayOrder: nextMock.displayOrder,
        stableFormId: nextMock.stableFormId,
        formId: nextMock.formId,
        rawTitle: nextMock.title,
      });
      return {
        kind: 'take_mock_exam',
        isBrandNewLearner: false,
        headline: `Ready for ${nextMockTitle}.`,
        description: `All five exam areas are mastered with no open review suggestions. Test yourself under the 120-minute timer with ${nextMockTitle}.`,
        ctaLabel: `Take ${nextMockTitle}`,
        ctaHref: nextMock.href,
        lessonId: null,
        topicId: null,
        attemptId: null,
        mockFormId: nextMock.formId,
        secondaryActions: [
          {
            kind: 'all_mocks',
            label: 'All mock exams',
            href: '/mocks',
          },
          {
            kind: 'course_overview',
            label: 'About the exam',
            href: '/course/overview',
          },
        ],
      };
    }

    // Priority 6: Weakest Exam Domain / Practice retake after all 4 Mock Exams
    return buildPostMocksPolishAction(examDomains, orderedMocks);
  }

  const allLessons = examDomains.flatMap((domain) =>
    domain.topics.flatMap((topic) =>
      topic.lessons.map((lesson) => ({
        domainId: domain.domainId,
        topicId: topic.topicId,
        topicMastered: topic.mastery?.band === 'mastered',
        lesson,
      }))
    )
  );
  const completedCount = allLessons.filter((entry) => entry.lesson.status === 'completed').length;
  const hasAnyMasteryEvidence = examDomains.some((d) =>
    d.topics.some((t) => t.mastery && t.mastery.coveredSlots > 0)
  );

  // Priority 4a: brand-new learner with zero completed Lessons, zero Mastery evidence & zero Mock results
  if (completedCount === 0 && !hasAnyMasteryEvidence && !hasAnyMockResults) {
    const starter = findLesson11OrFirstAvailable(examDomains);
    return {
      kind: 'start_lesson',
      isBrandNewLearner: true,
      headline: 'Start the course.',
      description: `Begin with the first lesson alongside the Tutor, or try ${baselineMock.title} as an optional baseline.`,
      ctaLabel: `Start ${starter.title}`,
      ctaHref: starter.href,
      lessonId: starter.lessonId,
      topicId: starter.topicId,
      attemptId: null,
      secondaryActions: [
        {
          kind: 'baseline_mock',
          label: `Take ${baselineMock.title}`,
          href: baselineMock.href,
        },
        {
          kind: 'course_overview',
          label: 'About the exam',
          href: '/course/overview',
        },
      ],
    };
  }

  // Priority 4b: next incomplete Topic / Lesson (preferring unmastered Topics first)
  const firstIncompleteUnmastered =
    allLessons.find((entry) => entry.lesson.status !== 'completed' && !entry.topicMastered) ??
    allLessons.find((entry) => entry.lesson.status !== 'completed') ??
    null;

  if (firstIncompleteUnmastered) {
    return {
      kind: 'next_lesson',
      isBrandNewLearner: false,
      headline: 'Continue through the course.',
      description: `Start your next lesson (${firstIncompleteUnmastered.lesson.title}) or pick any topic or topic test below.`,
      ctaLabel: `Start ${firstIncompleteUnmastered.lesson.title}`,
      ctaHref: firstIncompleteUnmastered.lesson.href,
      lessonId: firstIncompleteUnmastered.lesson.lessonId,
      topicId: firstIncompleteUnmastered.topicId,
      attemptId: null,
      secondaryActions: [
        {
          kind: 'baseline_mock',
          label: `Take ${baselineMock.title}`,
          href: baselineMock.href,
        },
        {
          kind: 'course_overview',
          label: 'About the exam',
          href: '/course/overview',
        },
      ],
    };
  }

  // If all active Lessons are completed AND all 4 Mock Exams have first attempts, run Priority 6
  if (allFourMocksCompleted) {
    return buildPostMocksPolishAction(examDomains, orderedMocks);
  }

  // All active Lessons completed (while NOT all 5 Exam Domains are Mastered yet).
  // Per Priority 4 vs Priority 5: NEVER promote Mock Exam as the primary CTA until all
  // five Exam Domains are Mastered; guide the learner to the next unattempted/unmastered
  // Topic Test (or unmastered Topic) while keeping Mock Exam 1 as an optional secondary CTA.
  const allTopicTests = examDomains.flatMap((domain) =>
    domain.topics.flatMap((topic) =>
      topic.topicTests.map((test, idx) => ({
        topicId: topic.topicId,
        topicTitle: topic.title,
        topicMastered: topic.mastery?.band === 'mastered',
        testNumber: idx + 1,
        totalTestsInTopic: topic.topicTests.length,
        test,
      }))
    )
  );
  const isTopicTestCompleted = (test: { formId: string; stableFormId: string }) =>
    completedTopicTestFormIds.has(test.formId) ||
    completedTopicTestFormIds.has(test.stableFormId);
  const nextPriorityTopicTest =
    allTopicTests.find(
      (entry) => !isTopicTestCompleted(entry.test) && !entry.topicMastered
    ) ??
    allTopicTests.find((entry) => !isTopicTestCompleted(entry.test)) ??
    allTopicTests.find((entry) => !entry.topicMastered) ??
    null;

  if (nextPriorityTopicTest) {
    const globalTestName = formatTopicTestName({
      scope: 'global',
      topicTitle: nextPriorityTopicTest.topicTitle,
      formRole: nextPriorityTopicTest.test.formRole,
      testNumber: nextPriorityTopicTest.testNumber,
      totalTestsInTopic: nextPriorityTopicTest.totalTestsInTopic,
    });
    return {
      kind: 'all_lessons_completed',
      isBrandNewLearner: false,
      headline: 'Check what stuck with a topic test.',
      description: `You have finished all lessons. Take ${globalTestName} without the Tutor.`,
      ctaLabel: `Take ${globalTestName}`,
      ctaHref: nextPriorityTopicTest.test.href,
      lessonId: null,
      topicId: nextPriorityTopicTest.topicId,
      attemptId: null,
      secondaryActions: [
        {
          kind: 'baseline_mock',
          label: `Take ${baselineMock.title}`,
          href: baselineMock.href,
        },
        {
          kind: 'course_overview',
          label: 'About the exam',
          href: '/course/overview',
        },
      ],
    };
  }

  // Fallback only when no Topic Tests exist in the active release
  const firstUnmasteredTopic =
    examDomains.flatMap((d) => d.topics).find((t) => t.mastery?.band !== 'mastered') ?? null;

  return {
    kind: 'all_lessons_completed',
    isBrandNewLearner: false,
    headline: 'All lessons completed.',
    description: firstUnmasteredTopic
      ? `Review ${firstUnmasteredTopic.title} to reach 80% across all five exam areas, or try a timed mock exam.`
      : 'Review any topic below or try a timed mock exam.',
    ctaLabel: firstUnmasteredTopic ? `Review ${firstUnmasteredTopic.title}` : 'About the exam',
    ctaHref: firstUnmasteredTopic ? firstUnmasteredTopic.href : '/course/overview',
    lessonId: null,
    topicId: firstUnmasteredTopic?.topicId ?? null,
    attemptId: null,
    secondaryActions: [
      {
        kind: 'baseline_mock',
        label: `Take ${baselineMock.title}`,
        href: baselineMock.href,
      },
      {
        kind: 'course_overview',
        label: 'About the exam',
        href: '/course/overview',
      },
    ],
  };
}

function toMasterySummary(
  entry: MasterySummaryDTO | undefined,
  fallbackRequired = 0
): MasterySummaryDTO {
  if (!entry) return createNotStartedMastery(fallbackRequired);
  return {
    band: entry.band,
    bandLabel: entry.bandLabel,
    accuracyPct: entry.accuracyPct,
    coveredSlots: entry.coveredSlots,
    requiredSlots: entry.requiredSlots,
    correctSlots: entry.correctSlots,
  };
}

function buildMergedExamDomains(
  outline: CourseOutlineDTO | null,
  progressByLessonId: ReadonlyMap<string, RawLearnerLessonProgressRow>,
  masterySnapshot: LearnerMasterySnapshot | null,
  openReviewFlags: readonly OpenReviewFlagDTO[]
): CourseHomeExamDomainDTO[] {
  const liveDomainsById = new Map(
    (outline?.examDomains ?? []).map((domain) => [domain.domainId, domain])
  );

  const flagsByTopicId = new Map<string, OpenReviewFlagDTO[]>();
  const flagsByDomainId = new Map<string, OpenReviewFlagDTO[]>();
  for (const flag of openReviewFlags) {
    const tList = flagsByTopicId.get(flag.topicId) ?? [];
    tList.push(flag);
    flagsByTopicId.set(flag.topicId, tList);

    const dList = flagsByDomainId.get(flag.domainId) ?? [];
    dList.push(flag);
    flagsByDomainId.set(flag.domainId, dList);
  }

  const merged: CourseHomeExamDomainDTO[] = [];

  for (const canonical of CANONICAL_EXAM_DOMAINS) {
    const live = liveDomainsById.get(canonical.domainId);
    const topics: CourseHomeTopicSummaryDTO[] = (live?.topics ?? []).map((topic) => {
      const lessons: CourseHomeTopicLessonSummaryDTO[] = topic.lessons.map((lesson) => {
        const row = progressByLessonId.get(lesson.lessonId);
        const status: LessonCompletionStatus = row?.status ?? 'not_started';
        return {
          lessonId: lesson.lessonId,
          title: formatLearnerTitle(lesson.title, lesson.learnerTitle),
          slug: lesson.slug,
          displayOrder: lesson.displayOrder,
          isLab: lesson.isLab,
          status,
          href: `/lessons/${encodeURIComponent(lesson.lessonId)}`,
          unlocked: true,
        };
      });

      const sortedTopicTests = [...topic.topicTests].sort(compareTopicTestsForDisplay);
      const totalTestsInTopic = sortedTopicTests.length;

      const topicTests: CourseHomeTopicTestSummaryDTO[] = sortedTopicTests.map((tt, idx) => ({
        formId: tt.formId,
        stableFormId: tt.stableFormId,
        title: formatTopicTestName({
          scope: 'topic',
          formRole: tt.formRole,
          testNumber: idx + 1,
          totalTestsInTopic,
        }),
        formRole: tt.formRole,
        displayOrder: tt.displayOrder,
        itemCount: tt.itemCount,
        href: `/topics/${encodeURIComponent(topic.topicId)}/tests/${encodeURIComponent(tt.formId)}`,
        unlocked: true,
      }));

      const completedLessons = lessons.filter((l) => l.status === 'completed').length;
      const inProgressLessons = lessons.filter((l) => l.status === 'in_progress').length;
      const totalLessons = lessons.length;
      const fallbackRequired = topicTests.reduce((sum, tt) => sum + tt.itemCount, 0);

      return {
        topicId: topic.topicId,
        domainId: canonical.domainId,
        title: formatLearnerTitle(topic.title, topic.learnerTitle),
        summary: topic.summary,
        displayOrder: topic.displayOrder,
        taskStatementIds: topic.taskStatementIds,
        totalLessons,
        completedLessons,
        inProgressLessons,
        notStartedLessons: Math.max(0, totalLessons - completedLessons - inProgressLessons),
        topicTestCount: topicTests.length,
        hasSplitTopicTests:
          topicTests.length > 1 || topicTests.some((t) => t.formRole === 'mid_topic'),
        href: `/topics/${encodeURIComponent(topic.topicId)}`,
        unlocked: true,
        mastery: toMasterySummary(masterySnapshot?.topicsById[topic.topicId], fallbackRequired),
        openReviewFlags: flagsByTopicId.get(topic.topicId) ?? [],
        lessons,
        topicTests,
      };
    });

    const totalLessons = topics.reduce((sum, t) => sum + t.totalLessons, 0);
    const completedLessons = topics.reduce((sum, t) => sum + t.completedLessons, 0);
    const inProgressLessons = topics.reduce((sum, t) => sum + t.inProgressLessons, 0);
    const domainFallbackRequired = topics.reduce((sum, t) => sum + t.mastery.requiredSlots, 0);
    const domainOpenFlags = flagsByDomainId.get(canonical.domainId) ?? [];

    const domainTitle = live?.title ?? canonical.title;
    merged.push({
      domainId: canonical.domainId,
      code: canonical.code,
      title: domainTitle,
      plainLine: getExamDomainPlainLine(canonical.domainId) ?? domainTitle,
      weightPercent: live?.weightPercent ?? canonical.weightPercent,
      displayOrder: live?.displayOrder ?? canonical.displayOrder,
      taskStatementRange: canonical.taskStatementRange,
      plannedTopicCount: canonical.plannedTopicCount,
      hasPublishedContent: topics.length > 0,
      totalLessons,
      completedLessons,
      inProgressLessons,
      mastery: toMasterySummary(
        masterySnapshot?.domainsById[canonical.domainId],
        domainFallbackRequired
      ),
      openReviewFlagCount: domainOpenFlags.length,
      openReviewFlags: domainOpenFlags,
      topics,
    });
  }

  return merged;
}

function buildMockExamSummaries(
  outline: CourseOutlineDTO | null,
  mockResultsByForm: {
    firstAttemptByStableFormId: ReadonlyMap<string, MockFirstAttemptSummaryDTO>;
    practiceCountByStableFormId: ReadonlyMap<string, number>;
  },
  activeAttempt: ActiveAttemptInput | null
): CourseHomeMockExamDTO[] {
  const liveMocks = outline?.mockExams ?? [];
  const liveByStableId = new Map(liveMocks.map((m) => [m.stableFormId, m]));
  const liveByFormId = new Map(liveMocks.map((m) => [m.formId, m]));
  const liveByDisplayOrder = new Map(liveMocks.map((m) => [m.displayOrder, m]));

  const canonicalByStableId = new Map(CANONICAL_MOCK_EXAMS.map((m) => [m.stableFormId, m]));
  const canonicalByDisplayOrder = new Map(CANONICAL_MOCK_EXAMS.map((m) => [m.displayOrder, m]));

  const enrich = (base: {
    formId: string;
    stableFormId: string;
    title: string;
    timeLimitSeconds: number;
    scenarioCount: number;
    itemCount: number;
    displayOrder: number;
    description: string;
    isPublished: boolean;
  }): CourseHomeMockExamDTO => {
    const isActive =
      activeAttempt !== null &&
      activeAttempt.formKind === 'mock_exam' &&
      activeAttempt.formId === base.formId;
    const canonicalMatch =
      canonicalByStableId.get(base.stableFormId) ??
      canonicalByDisplayOrder.get(base.displayOrder);
    return {
      ...base,
      title: formatMockExamName({
        displayOrder: base.displayOrder,
        stableFormId: base.stableFormId,
        formId: base.formId,
        rawTitle: base.title,
      }),
      description:
        canonicalMatch?.description ??
        'Full-length timed mock exam without the Tutor across 4 enterprise scenarios.',
      href: `/mocks/${encodeURIComponent(base.formId)}`,
      unlocked: true,
      firstAttemptScore:
        mockResultsByForm.firstAttemptByStableFormId.get(base.stableFormId) ?? null,
      practiceCount:
        mockResultsByForm.practiceCountByStableFormId.get(base.stableFormId) ?? 0,
      isActiveAttempt: isActive,
      activeAttemptId: isActive ? activeAttempt.attemptId : null,
    };
  };

  if (liveMocks.length >= CANONICAL_MOCK_EXAMS.length) {
    return [...liveMocks]
      .sort((a, b) => a.displayOrder - b.displayOrder)
      .map((m) =>
        enrich({
          formId: m.formId,
          stableFormId: m.stableFormId,
          title: m.title,
          timeLimitSeconds: m.timeLimitSeconds,
          scenarioCount: m.scenarioCount,
          itemCount: m.itemCount,
          displayOrder: m.displayOrder,
          description: m.description,
          isPublished: true,
        })
      );
  }

  const usedLiveIds = new Set<string>();
  return CANONICAL_MOCK_EXAMS.map((canonical) => {
    const match =
      liveByStableId.get(canonical.stableFormId) ??
      liveByFormId.get(canonical.formId) ??
      liveByDisplayOrder.get(canonical.displayOrder) ??
      (canonical.displayOrder === 1 && liveMocks.length > 0 && !usedLiveIds.has(liveMocks[0].formId)
        ? liveMocks[0]
        : undefined);

    if (match) {
      usedLiveIds.add(match.formId);
      return enrich({
        formId: match.formId,
        stableFormId: match.stableFormId,
        title: match.title,
        timeLimitSeconds: match.timeLimitSeconds,
        scenarioCount: match.scenarioCount,
        itemCount: match.itemCount,
        displayOrder: canonical.displayOrder,
        description: match.description,
        isPublished: match.itemCount > 0,
      });
    }

    return enrich({
      formId: canonical.formId,
      stableFormId: canonical.stableFormId,
      title: canonical.title,
      timeLimitSeconds: canonical.timeLimitSeconds,
      scenarioCount: canonical.scenarioCount,
      itemCount: canonical.itemCount,
      displayOrder: canonical.displayOrder,
      description: canonical.description,
      isPublished: false,
    });
  });
}

/**
 * Loads the complete Course Home projection for the authenticated learner,
 * running lazy Mock Exam expiry first and merging active Content Release data,
 * live Lesson progress, Topic Test Mastery, separate Mock Exam scores, and open
 * Task Statement review suggestions.
 */
export async function getCourseHomeForLearner(
  db: DbQueryable,
  learnerId: string,
  options?: {
    activeAttempt?: ActiveAttemptInput | null;
    completedTopicTestFormIds?: ReadonlySet<string>;
  }
): Promise<CourseHomeDTO> {
  // Always finalize overdue Mock Exams BEFORE reading attempts, mock_results, and review_flags!
  await ensureOverdueAttemptsFinalized(learnerId, db);

  // Pin ONE active content_release_id before fanning out so reads are release-consistent
  // and avoid redundant `active_release` queries.
  const canParallelize = isPoolInstance(db);
  const [activePair, now] = canParallelize
    ? await Promise.all([
        getActiveReleasePair(db),
        resolveAuthoritativeTxNow(db),
      ])
    : [await getActiveReleasePair(db), await resolveAuthoritativeTxNow(db)];
  const releaseId = activePair?.contentReleaseId;

  const queryProgress = () =>
    db.query<RawLearnerLessonProgressRow>(
      `SELECT lesson_id, status, current_beat_index, total_beats, completed_at, updated_at
         FROM lesson_progress
        WHERE learner_id = $1
        ORDER BY updated_at DESC, lesson_id ASC`,
      [learnerId]
    );
  const queryActiveAttempt = () =>
    options?.activeAttempt !== undefined
      ? Promise.resolve(options.activeAttempt)
      : getActiveAssessmentAttempt(learnerId, db);
  const querySubmittedForms = () =>
    options?.completedTopicTestFormIds !== undefined
      ? Promise.resolve(null)
      : db.query<{ form_id: string; stable_form_id: string | null }>(
          `SELECT DISTINCT a.form_id, af.stable_form_id
             FROM attempts a
             LEFT JOIN assessment_forms af
               ON af.content_release_id = a.pinned_content_release_id
              AND af.form_id = a.form_id
            WHERE a.learner_id = $1
              AND a.form_kind = 'topic_test'
              AND a.status IN ('submitted', 'expired')`,
          [learnerId]
        );
  const queryMastery = () =>
    computeLearnerMastery(db, learnerId, releaseId ? { contentReleaseId: releaseId } : undefined);

  const [
    outline,
    progressRes,
    liveActiveAttempt,
    submittedFormsRes,
    masterySnapshot,
    openReviewFlags,
    mockResultsSummary,
  ] = canParallelize
    ? await Promise.all([
        getCourseOutline(db, releaseId),
        queryProgress(),
        queryActiveAttempt(),
        querySubmittedForms(),
        queryMastery(),
        getOpenReviewFlagsForLearner(db, learnerId, releaseId),
        getLearnerMockResultsByForm(db, learnerId),
      ])
    : [
        await getCourseOutline(db, releaseId),
        await queryProgress(),
        await queryActiveAttempt(),
        await querySubmittedForms(),
        await queryMastery(),
        await getOpenReviewFlagsForLearner(db, learnerId, releaseId),
        await getLearnerMockResultsByForm(db, learnerId),
      ];

  let completedTopicTestFormIds: ReadonlySet<string>;
  if (options?.completedTopicTestFormIds) {
    completedTopicTestFormIds = options.completedTopicTestFormIds;
  } else {
    const idSet = new Set<string>();
    for (const r of submittedFormsRes?.rows ?? []) {
      idSet.add(r.form_id);
      if (r.stable_form_id) {
        idSet.add(r.stable_form_id);
      }
    }
    completedTopicTestFormIds = idSet;
  }

  const progressByLessonId = new Map<string, RawLearnerLessonProgressRow>();
  for (const row of progressRes.rows) {
    progressByLessonId.set(row.lesson_id, row);
  }

  const examDomains = buildMergedExamDomains(
    outline,
    progressByLessonId,
    masterySnapshot,
    openReviewFlags
  );
  const mockExams = buildMockExamSummaries(
    outline,
    mockResultsSummary,
    liveActiveAttempt ?? null
  );

  const lessonMetaById = new Map<string, { title: string; topicId: string }>();
  for (const domain of examDomains) {
    for (const topic of domain.topics) {
      for (const lesson of topic.lessons) {
        lessonMetaById.set(lesson.lessonId, {
          title: lesson.title,
          topicId: topic.topicId,
        });
      }
    }
  }

  const inProgressLessonsByRecency: InProgressLessonRecencyEntry[] = progressRes.rows
    .filter((row) => row.status === 'in_progress' && lessonMetaById.has(row.lesson_id))
    .map((row) => {
      const meta = lessonMetaById.get(row.lesson_id)!;
      return {
        lessonId: row.lesson_id,
        topicId: meta.topicId,
        title: meta.title,
        updatedAt: toIsoString(row.updated_at) ?? new Date(0).toISOString(),
      };
    });

  const primaryAction = resolveCourseHomePrimaryAction({
    examDomains,
    mockExams,
    inProgressLessonsByRecency,
    activeAttempt: liveActiveAttempt ?? null,
    completedTopicTestFormIds,
    openReviewFlags,
    hasAnyMockResults: mockResultsSummary.hasAnyMockResult,
  });

  const publishedTopics = examDomains.reduce((sum, d) => sum + d.topics.length, 0);
  const publishedLessons = examDomains.reduce((sum, d) => sum + d.totalLessons, 0);
  const completedLessons = examDomains.reduce((sum, d) => sum + d.completedLessons, 0);
  const inProgressLessons = examDomains.reduce((sum, d) => sum + d.inProgressLessons, 0);

  const formattedActiveAttemptTitle = liveActiveAttempt
    ? formatActiveAttemptTitle(liveActiveAttempt, examDomains, mockExams)
    : null;

  const fullActiveAttempt: ActiveAssessmentAttemptSummary | null =
    liveActiveAttempt && 'resumeUrl' in liveActiveAttempt
      ? {
          ...(liveActiveAttempt as ActiveAssessmentAttemptSummary),
          title: formattedActiveAttemptTitle ?? liveActiveAttempt.title,
        }
      : liveActiveAttempt
        ? {
            attemptId: liveActiveAttempt.attemptId,
            formId: liveActiveAttempt.formId,
            formKind: liveActiveAttempt.formKind,
            topicId: null,
            title: formattedActiveAttemptTitle ?? liveActiveAttempt.title,
            resumeUrl: `/attempts/${encodeURIComponent(liveActiveAttempt.attemptId)}`,
            startedAt: now.toISOString(),
            expiresAt: liveActiveAttempt.expiresAt ?? null,
            remainingSeconds: liveActiveAttempt.remainingSeconds ?? null,
          }
        : null;

  const dto: CourseHomeDTO = {
    learnerId,
    contentReleaseId: activePair?.contentReleaseId ?? outline?.contentReleaseId ?? null,
    serverNow: now.toISOString(),
    activeAttempt: fullActiveAttempt,
    course: {
      courseId: outline?.course.courseId ?? 'ccar-f-v1.2',
      title:
        outline?.course.title ??
        `${CCAR_F_EXAM_FORMAT.examName} (${CCAR_F_EXAM_FORMAT.examReferenceCode} v${CCAR_F_EXAM_FORMAT.examGuideVersion})`,
      examCode: outline?.course.examCode ?? CCAR_F_EXAM_FORMAT.examCode,
      examGuideVersion: outline?.course.examGuideVersion ?? CCAR_F_EXAM_FORMAT.examGuideVersion,
      summary:
        outline?.course.summary ??
        'Interactive preparation course covering all five exam areas.',
    },
    primaryAction,
    openReviewFlags,
    examDomains,
    mockExams,
    totals: {
      publishedTopics,
      publishedLessons,
      completedLessons,
      inProgressLessons,
    },
  };

  assertNoSecretFields(dto, 'getCourseHomeForLearner');
  return dto;
}

/**
 * Loads Topic detail for the authenticated learner from the active Content Release,
 * including live Lesson statuses, Mid/End split Topic Tests, past submitted attempts
 * (with Debrief resume continuity), live Topic Mastery, and any open Mock Exam review
 * suggestions for this Topic.
 */
export async function getTopicDetailForLearner(
  db: DbQueryable,
  learnerId: string,
  topicId: string
): Promise<TopicDetailDTO | null> {
  const cleanTopicId = topicId.trim();
  if (!cleanTopicId) return null;

  // Finalize overdue timed Mock Exams first so freshly raised review suggestions appear immediately
  await ensureOverdueAttemptsFinalized(learnerId, db);

  const outline = await getCourseOutline(db);
  if (!outline) return null;

  let matchedDomain: CourseOutlineDTO['examDomains'][number] | null = null;
  let matchedTopic: CourseOutlineDTO['examDomains'][number]['topics'][number] | null = null;

  for (const domain of outline.examDomains) {
    const found = domain.topics.find((t) => t.topicId === cleanTopicId);
    if (found) {
      matchedDomain = domain;
      matchedTopic = found;
      break;
    }
  }

  if (!matchedDomain || !matchedTopic) {
    return null;
  }

  const lessonIds = matchedTopic.lessons.map((l) => l.lessonId);

  const queryTopicProgress = () =>
    lessonIds.length > 0
      ? db.query<RawLearnerLessonProgressRow>(
          `SELECT lesson_id, status, current_beat_index, total_beats, completed_at, updated_at
             FROM lesson_progress
            WHERE learner_id = $1
              AND lesson_id = ANY($2::text[])`,
          [learnerId, lessonIds]
        )
      : Promise.resolve({ rows: [] as RawLearnerLessonProgressRow[] });
  const queryTopicTestForms = () =>
    // Explicitly select ONLY public form metadata and item count — NEVER item_keys or item_options
    db.query<{
      form_id: string;
      stable_form_id: string;
      title: string;
      slug: string;
      form_role: 'mid_topic' | 'end_of_topic';
      display_order: number;
      description: string;
      item_count: string;
    }>(
      `SELECT
         af.form_id,
         af.stable_form_id,
         af.title,
         af.slug,
         af.form_role,
         af.display_order,
         af.description,
         (SELECT count(*)::text FROM form_items fi
           WHERE fi.content_release_id = af.content_release_id
             AND fi.form_id = af.form_id) AS item_count
       FROM assessment_forms af
      WHERE af.content_release_id = $1
        AND af.form_kind = 'topic_test'
        AND af.topic_id = $2
      ORDER BY CASE
                 WHEN af.form_role = 'mid_topic' THEN 0
                 WHEN af.form_role = 'end_of_topic' THEN 1
                 ELSE 2
               END ASC,
               af.display_order ASC,
               af.form_id ASC`,
      [outline.contentReleaseId, matchedTopic.topicId]
    );

  const [progressRes, topicTestFormsRes, masterySnapshot, allOpenFlags] = isPoolInstance(db)
    ? await Promise.all([
        queryTopicProgress(),
        queryTopicTestForms(),
        computeLearnerMastery(db, learnerId, { contentReleaseId: outline.contentReleaseId }),
        getOpenReviewFlagsForLearner(db, learnerId, outline.contentReleaseId),
      ])
    : [
        await queryTopicProgress(),
        await queryTopicTestForms(),
        await computeLearnerMastery(db, learnerId, { contentReleaseId: outline.contentReleaseId }),
        await getOpenReviewFlagsForLearner(db, learnerId, outline.contentReleaseId),
      ];

  const openReviewFlags = allOpenFlags.filter((f) => f.topicId === matchedTopic.topicId);

  // Run after computeLearnerMastery so any legacy pre-0007 submitted Topic Tests are
  // backfilled into attempt_outcomes first and immediately appear in pastAttempts.
  // Strictly ONLY submitted Topic Test attempts with immutable graded outcomes — NEVER abandoned!
  // Includes Debrief session existence check supporting #34 cleanly.
  const pastAttemptsRes = await db.query<{
    attempt_id: string;
    form_id: string;
    form_role: string | null;
    test_number: number | null;
    total_tests_in_topic: number | null;
    status: 'submitted' | 'expired';
    submitted_at: Date | string | null;
    graded_at: Date | string;
    correct_count: number;
    total_items: number;
    unanswered_count: number;
    accuracy_pct: string;
    elapsed_seconds: number;
    debrief_session_id: string | null;
  }>(
    `WITH sibling_ranks AS (
       SELECT
         content_release_id,
         topic_id,
         form_id,
         ROW_NUMBER() OVER (
           PARTITION BY content_release_id, topic_id
           ORDER BY
             CASE
               WHEN form_role = 'mid_topic' THEN 0
               WHEN form_role = 'end_of_topic' THEN 1
               ELSE 2
             END ASC,
             display_order ASC,
             stable_form_id ASC,
             form_id ASC
         )::int AS test_number,
         COUNT(*) OVER (
           PARTITION BY content_release_id, topic_id
         )::int AS total_tests_in_topic
       FROM assessment_forms
      WHERE form_kind = 'topic_test'
        AND topic_id = $2
     )
     SELECT
       a.id AS attempt_id,
       a.form_id,
       af.form_role,
       sr.test_number,
       sr.total_tests_in_topic,
       a.status,
       a.submitted_at,
       ao.graded_at,
       ao.correct_count,
       ao.total_items,
       ao.unanswered_count,
       ao.accuracy_pct::text AS accuracy_pct,
       ao.elapsed_seconds,
       ts.id AS debrief_session_id
     FROM attempts a
     JOIN attempt_outcomes ao ON ao.attempt_id = a.id
     LEFT JOIN assessment_forms af
       ON af.content_release_id = a.pinned_content_release_id
      AND af.form_id = a.form_id
     LEFT JOIN sibling_ranks sr
       ON sr.content_release_id = a.pinned_content_release_id
      AND sr.topic_id = a.topic_id
      AND sr.form_id = a.form_id
     LEFT JOIN tutor_sessions ts
       ON ts.learner_id = a.learner_id
      AND ts.session_kind = 'debrief'
      AND ts.attempt_id = a.id
    WHERE a.learner_id = $1
      AND a.form_kind = 'topic_test'
      AND a.topic_id = $2
      AND a.status = 'submitted'
    ORDER BY COALESCE(a.submitted_at, ao.graded_at) DESC, a.id DESC
    LIMIT 50`,
    [learnerId, matchedTopic.topicId]
  );

  const progressByLessonId = new Map<string, RawLearnerLessonProgressRow>();
  for (const row of progressRes.rows) {
    progressByLessonId.set(row.lesson_id, row);
  }

  const lessons: TopicDetailLessonDTO[] = matchedTopic.lessons.map((lesson) => {
    const prog = progressByLessonId.get(lesson.lessonId);
    const status: LessonCompletionStatus = prog?.status ?? 'not_started';
    return {
      lessonId: lesson.lessonId,
      title: formatLearnerTitle(lesson.title, lesson.learnerTitle),
      slug: lesson.slug,
      displayOrder: lesson.displayOrder,
      isLab: lesson.isLab,
      status,
      currentBeatIndex: prog ? Number(prog.current_beat_index) : 0,
      totalBeats: prog ? Number(prog.total_beats) : null,
      completedAt: toIsoString(prog?.completed_at),
      updatedAt: toIsoString(prog?.updated_at),
      href: `/lessons/${encodeURIComponent(lesson.lessonId)}`,
      unlocked: true,
    };
  });

  const sortedTopicTestRows = [...topicTestFormsRes.rows].sort((a, b) =>
    compareTopicTestsForDisplay(
      { formRole: a.form_role, displayOrder: a.display_order, formId: a.form_id },
      { formRole: b.form_role, displayOrder: b.display_order, formId: b.form_id }
    )
  );
  const totalTests = sortedTopicTestRows.length;
  const topicTests: TopicDetailTopicTestDTO[] = sortedTopicTestRows.map((row, idx) => ({
    formId: row.form_id,
    stableFormId: row.stable_form_id,
    title: formatTopicTestName({
      scope: 'topic',
      formRole: row.form_role,
      testNumber: idx + 1,
      totalTestsInTopic: totalTests,
    }),
    slug: row.slug,
    formRole: row.form_role,
    displayOrder: row.display_order,
    itemCount: Number(row.item_count),
    description: row.description,
    timingPolicy: 'untimed',
    assistancePolicy: 'unassisted',
    href: `/topics/${encodeURIComponent(matchedTopic.topicId)}/tests/${encodeURIComponent(row.form_id)}`,
    unlocked: true,
  }));

  const tsLookup = new Map(
    matchedDomain.taskStatements.map((ts) => [ts.taskStatementId, ts])
  );
  const taskStatements: TopicDetailTaskStatementDTO[] = matchedTopic.taskStatementIds.map(
    (tsId) => {
      const found = tsLookup.get(tsId);
      return {
        taskStatementId: tsId,
        title: found?.title ?? `Exam objective ${tsId}`,
        description: found?.description ?? '',
        examGuideVersion: found?.examGuideVersion ?? CCAR_F_EXAM_FORMAT.examGuideVersion,
        isV12Addition: found?.isV12Addition ?? false,
      };
    }
  );

  const completedLessons = lessons.filter((l) => l.status === 'completed').length;
  const inProgressLessons = lessons.filter((l) => l.status === 'in_progress').length;
  const totalLessons = lessons.length;

  const mostRecentInProgress = [...lessons]
    .filter((l) => l.status === 'in_progress')
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0];
  const firstNotStarted = lessons.find((l) => l.status === 'not_started');

  let primaryAction: TopicDetailPrimaryActionDTO;
  if (mostRecentInProgress) {
    primaryAction = {
      kind: 'continue_lesson',
      ctaLabel: `Continue ${mostRecentInProgress.title}`,
      ctaHref: mostRecentInProgress.href,
      description:
        'Pick up your lesson where you left off, or jump to any other lesson or topic test below.',
    };
  } else if (firstNotStarted) {
    primaryAction = {
      kind: 'start_lesson',
      ctaLabel: `Start ${firstNotStarted.title}`,
      ctaHref: firstNotStarted.href,
      description:
        'Start the next lesson with the Tutor alongside, or go straight to the topic test.',
    };
  } else if (topicTests.length > 0) {
    primaryAction = {
      kind: 'take_topic_test',
      ctaLabel: `Take ${topicTests[0].title}`,
      ctaHref: topicTests[0].href,
      description:
        'All lessons in this topic are complete. Check what stuck with the topic test without the Tutor.',
    };
  } else {
    const firstLesson = lessons[0];
    primaryAction = {
      kind: 'review_lesson',
      ctaLabel: firstLesson ? `Review ${firstLesson.title}` : 'Back to course',
      ctaHref: firstLesson ? firstLesson.href : '/course',
      description: 'Revisit any lesson in this topic whenever you like.',
    };
  }

  const pastAttempts: TopicDetailPastAttemptDTO[] = pastAttemptsRes.rows.map((row) => ({
    attemptId: row.attempt_id,
    formId: row.form_id,
    formTitle: formatTopicTestName({
      scope: 'topic',
      formRole: row.form_role,
      testNumber: row.test_number !== null ? Number(row.test_number) : null,
      totalTestsInTopic:
        row.total_tests_in_topic !== null ? Number(row.total_tests_in_topic) : null,
    }),
    status: row.status,
    submittedAt: toIsoString(row.submitted_at ?? row.graded_at) ?? new Date().toISOString(),
    correctCount: Number(row.correct_count),
    totalItems: Number(row.total_items),
    unansweredCount: Number(row.unanswered_count),
    accuracyPct: Number(row.accuracy_pct),
    elapsedSeconds: Number(row.elapsed_seconds),
    resultsUrl: `/attempts/${encodeURIComponent(row.attempt_id)}/results`,
    hasDebriefSession: Boolean(row.debrief_session_id),
    debriefUrl: `/attempts/${encodeURIComponent(row.attempt_id)}/debrief`,
  }));

  const fallbackRequiredSlots = topicTests.reduce((sum, tt) => sum + tt.itemCount, 0);
  const topicMastery = toMasterySummary(
    masterySnapshot.topicsById[matchedTopic.topicId],
    fallbackRequiredSlots
  );

  const canonicalDomain = CANONICAL_EXAM_DOMAINS.find(
    (d) => d.domainId === matchedDomain.domainId
  );

  const dto: TopicDetailDTO = {
    learnerId,
    contentReleaseId: outline.contentReleaseId,
    examDomain: {
      domainId: matchedDomain.domainId,
      code: canonicalDomain?.code ?? matchedDomain.domainId.toUpperCase(),
      title: matchedDomain.title,
      weightPercent: matchedDomain.weightPercent,
      displayOrder: matchedDomain.displayOrder,
    },
    topic: {
      topicId: matchedTopic.topicId,
      title: formatLearnerTitle(matchedTopic.title, matchedTopic.learnerTitle),
      summary: matchedTopic.summary,
      displayOrder: matchedTopic.displayOrder,
      taskStatementIds: matchedTopic.taskStatementIds,
      unlocked: true,
    },
    mastery: topicMastery,
    openReviewFlags,
    taskStatements,
    progressSummary: {
      totalLessons,
      completedLessons,
      inProgressLessons,
      notStartedLessons: Math.max(0, totalLessons - completedLessons - inProgressLessons),
    },
    primaryAction,
    lessons,
    topicTests,
    pastAttempts,
  };

  assertNoSecretFields(dto, 'getTopicDetailForLearner');
  return dto;
}
