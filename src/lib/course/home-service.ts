import {
  assertNoSecretFields,
  getActiveReleasePair,
  getCourseOutline,
  type CourseOutlineDTO,
  type DbQueryable,
} from '@/lib/content/projections';
import { getActiveAssessmentAttempt } from '@/lib/db/learner-lock';
import {
  computeLearnerMastery,
  createNotStartedMastery,
  formatAccuracyPct,
  type LearnerMasterySnapshot,
  type MasterySummaryDTO,
} from '@/lib/mastery';
import {
  CANONICAL_EXAM_DOMAINS,
  CANONICAL_MOCK_EXAMS,
  CCAR_F_EXAM_FORMAT,
  getTopicTestSplitLabel,
} from './blueprint';

export type LessonCompletionStatus = 'not_started' | 'in_progress' | 'completed';

/**
 * Extension point for Ticket #32 (unassisted assessment runner):
 * When an active in_progress Topic Test or Mock Exam exists for the learner,
 * pass it here so Course Home prepends resuming that attempt at Priority 0.
 */
export interface ActiveAttemptInput {
  attemptId: string;
  formId: string;
  formKind: 'topic_test' | 'mock_exam';
  title: string;
  remainingSeconds?: number | null;
}

export interface CourseHomeSecondaryActionDTO {
  kind: 'baseline_mock' | 'course_overview' | 'topic_test' | 'topic_detail' | 'abandon_attempt';
  label: string;
  href: string;
}

export interface CourseHomePrimaryActionDTO {
  kind:
    | 'resume_attempt'
    | 'continue_lesson'
    | 'review_topic'
    | 'start_lesson'
    | 'next_lesson'
    | 'all_lessons_completed';
  isBrandNewLearner: boolean;
  headline: string;
  description: string;
  ctaLabel: string;
  ctaHref: string;
  lessonId: string | null;
  topicId: string | null;
  attemptId: string | null;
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
  splitLabel: 'Mid' | 'End' | null;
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
  lessons: CourseHomeTopicLessonSummaryDTO[];
  topicTests: CourseHomeTopicTestSummaryDTO[];
}

export interface CourseHomeExamDomainDTO {
  domainId: string;
  code: string;
  title: string;
  weightPercent: number;
  displayOrder: number;
  taskStatementRange: string;
  plannedTopicCount: number;
  hasPublishedContent: boolean;
  totalLessons: number;
  completedLessons: number;
  inProgressLessons: number;
  mastery: MasterySummaryDTO;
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
}

export interface CourseHomeDTO {
  learnerId: string;
  contentReleaseId: string | null;
  course: {
    courseId: string;
    title: string;
    examCode: string;
    examGuideVersion: string;
    summary: string;
  };
  primaryAction: CourseHomePrimaryActionDTO;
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
  splitLabel: 'Mid' | 'End' | null;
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
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m remaining`;
  }
  return `${minutes}m remaining`;
}

function resolveBaselineMockHref(mockExams: readonly CourseHomeMockExamDTO[]): string {
  const canonicalMock1 = mockExams.find(
    (m) => m.formId === 'mock-exam-1' || m.stableFormId === 'mock-exam-1'
  );
  return canonicalMock1 ? canonicalMock1.href : '/mocks/mock-exam-1';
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
    title: 'Lesson 1.1',
    href: '/lessons/topic-1-1-lesson-1',
  };
}

/**
 * Pure priority resolver for the single Course Home primary action.
 *
 * Exact Priority Cascade (Spec + ADR-0003):
 * 0. Active in_progress assessment attempt -> Resume (+ quiet Abandon control)
 * 1. Most recently updated in_progress Lesson -> "Continue <Lesson Title>"
 * 2. Needs Review Topics (< 65% Topic Test Mastery) -> lowest accuracy first,
 *    then Exam Domain display order, then Topic display order within Domain
 * 3. Next incomplete Topic / Lesson:
 *    - Brand-new learner (zero completed Lessons & zero Mastery evidence) -> start Lesson 1.1
 *      with quiet Mock Exam 1 baseline and Course overview links
 *    - Returning learner with incomplete Topics/Lessons -> start next incomplete Lesson
 *    - All active Lessons completed -> Take Mock Exam 1 (with quiet link to next unattempted
 *      Topic Test & Course overview), strictly keeping one filled primary CTA.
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
  } = input;

  const baselineMockHref = resolveBaselineMockHref(mockExams);

  // Priority 0 (#32): active unassisted Topic Test or Mock Exam attempt
  if (activeAttempt) {
    const isMock = activeAttempt.formKind === 'mock_exam';
    const timeNote =
      isMock && typeof activeAttempt.remainingSeconds === 'number'
        ? ` (${formatDurationShort(activeAttempt.remainingSeconds)})`
        : '';
    return {
      kind: 'resume_attempt',
      isBrandNewLearner: false,
      headline: isMock ? 'Resume your timed Mock Exam.' : 'Resume your Topic Test.',
      description: `${activeAttempt.title} is currently in progress${timeNote}. Resume to finish or abandon it before returning to Tutor-led Lessons.`,
      ctaLabel: isMock ? `Resume ${activeAttempt.title}` : 'Resume Topic Test',
      ctaHref: `/attempts/${encodeURIComponent(activeAttempt.attemptId)}`,
      lessonId: null,
      topicId: null,
      attemptId: activeAttempt.attemptId,
      secondaryActions: [
        {
          kind: 'course_overview',
          label: 'Course overview',
          href: '/course/overview',
        },
      ],
    };
  }

  // Priority 1: most recently updated in_progress Lesson
  if (inProgressLessonsByRecency.length > 0) {
    const latest = inProgressLessonsByRecency[0];
    const secondaryActions: CourseHomeSecondaryActionDTO[] = [];
    if (latest.topicId) {
      secondaryActions.push({
        kind: 'topic_detail',
        label: 'View Topic',
        href: `/topics/${encodeURIComponent(latest.topicId)}`,
      });
    }
    secondaryActions.push({
      kind: 'course_overview',
      label: 'Course overview',
      href: '/course/overview',
    });

    return {
      kind: 'continue_lesson',
      isBrandNewLearner: false,
      headline: 'Pick up where you left off.',
      description: `Continue your live Tutor session in ${latest.title}, or explore any unlocked Topic below.`,
      ctaLabel: `Continue ${latest.title}`,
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
      // Exact rational comparison when both have coveredSlots > 0 to avoid float ties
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
      secondaryActions.push({
        kind: 'topic_test',
        label: `Retake ${top.topicTests[0].title}`,
        href: top.topicTests[0].href,
      });
    }
    secondaryActions.push({
      kind: 'course_overview',
      label: 'Course overview',
      href: '/course/overview',
    });

    return {
      kind: 'review_topic',
      isBrandNewLearner: false,
      headline: 'Address your lowest-scoring Topic.',
      description: `${top.title} is currently Needs Review (${formatAccuracyPct(
        top.mastery?.accuracyPct
      )} on Topic Tests). Revisit its Lessons or retake its unassisted Topic Test to strengthen this gap.`,
      ctaLabel: `Review ${top.title}`,
      ctaHref: top.href,
      lessonId: null,
      topicId: top.topicId,
      attemptId: null,
      secondaryActions,
    };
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

  // Priority 3a: brand-new learner with zero completed Lessons & zero Mastery evidence
  if (completedCount === 0 && !hasAnyMasteryEvidence) {
    const starter = findLesson11OrFirstAvailable(examDomains);
    return {
      kind: 'start_lesson',
      isBrandNewLearner: true,
      headline: 'Ready to start Domain 1.',
      description:
        'Begin with Lesson 1.1 alongside your live Tutor, or benchmark your standing with an optional unassisted Mock Exam 1.',
      ctaLabel: `Start ${starter.title}`,
      ctaHref: starter.href,
      lessonId: starter.lessonId,
      topicId: starter.topicId,
      attemptId: null,
      secondaryActions: [
        {
          kind: 'baseline_mock',
          label: 'Take Mock Exam 1',
          href: baselineMockHref,
        },
        {
          kind: 'course_overview',
          label: 'Course overview',
          href: '/course/overview',
        },
      ],
    };
  }

  // Priority 3b: next incomplete Topic / Lesson (skipping Topics already Mastered if unstarted Lessons remain elsewhere)
  const firstIncompleteUnmastered =
    allLessons.find((entry) => entry.lesson.status !== 'completed' && !entry.topicMastered) ??
    allLessons.find((entry) => entry.lesson.status !== 'completed') ??
    null;

  if (firstIncompleteUnmastered) {
    return {
      kind: 'next_lesson',
      isBrandNewLearner: false,
      headline: 'Continue through the Course.',
      description: `Start your next unstarted Lesson (${firstIncompleteUnmastered.lesson.title}) or jump into any unlocked Topic or Topic Test below.`,
      ctaLabel: `Start ${firstIncompleteUnmastered.lesson.title}`,
      ctaHref: firstIncompleteUnmastered.lesson.href,
      lessonId: firstIncompleteUnmastered.lesson.lessonId,
      topicId: firstIncompleteUnmastered.topicId,
      attemptId: null,
      secondaryActions: [
        {
          kind: 'baseline_mock',
          label: 'Take Mock Exam 1',
          href: baselineMockHref,
        },
        {
          kind: 'course_overview',
          label: 'Course overview',
          href: '/course/overview',
        },
      ],
    };
  }

  // Priority 3c: all active Lessons completed -> recommend Mock Exam 1 or next unattempted Topic Test
  const allTopicTests = examDomains.flatMap((domain) =>
    domain.topics.flatMap((topic) =>
      topic.topicTests.map((test) => ({
        topicId: topic.topicId,
        test,
      }))
    )
  );
  const nextUnattemptedTopicTest =
    allTopicTests.find((entry) => !completedTopicTestFormIds.has(entry.test.formId)) ?? null;

  const secondaryActions: CourseHomeSecondaryActionDTO[] = [];
  if (nextUnattemptedTopicTest) {
    secondaryActions.push({
      kind: 'topic_test',
      label: `Take ${nextUnattemptedTopicTest.test.title}`,
      href: nextUnattemptedTopicTest.test.href,
    });
  }
  secondaryActions.push({
    kind: 'course_overview',
    label: 'Course overview',
    href: '/course/overview',
  });

  return {
    kind: 'all_lessons_completed',
    isBrandNewLearner: false,
    headline: 'All active Lessons completed.',
    description:
      'Put your architecture judgment under realistic exam timing with Mock Exam 1, or verify Mastery on any unassisted Topic Test.',
    ctaLabel: 'Take Mock Exam 1',
    ctaHref: baselineMockHref,
    lessonId: null,
    topicId: nextUnattemptedTopicTest?.topicId ?? null,
    attemptId: null,
    secondaryActions,
  };
}

function toMasterySummary(entry: MasterySummaryDTO | undefined, fallbackRequired = 0): MasterySummaryDTO {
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
  masterySnapshot: LearnerMasterySnapshot | null
): CourseHomeExamDomainDTO[] {
  const liveDomainsById = new Map(
    (outline?.examDomains ?? []).map((domain) => [domain.domainId, domain])
  );

  const merged: CourseHomeExamDomainDTO[] = [];

  for (const canonical of CANONICAL_EXAM_DOMAINS) {
    const live = liveDomainsById.get(canonical.domainId);
    const topics: CourseHomeTopicSummaryDTO[] = (live?.topics ?? []).map((topic) => {
      const lessons: CourseHomeTopicLessonSummaryDTO[] = topic.lessons.map((lesson) => {
        const row = progressByLessonId.get(lesson.lessonId);
        const status: LessonCompletionStatus = row?.status ?? 'not_started';
        return {
          lessonId: lesson.lessonId,
          title: lesson.title,
          slug: lesson.slug,
          displayOrder: lesson.displayOrder,
          isLab: lesson.isLab,
          status,
          href: `/lessons/${encodeURIComponent(lesson.lessonId)}`,
          unlocked: true,
        };
      });

      const sortedTopicTests = [...topic.topicTests].sort((a, b) => {
        if (a.displayOrder !== b.displayOrder) return a.displayOrder - b.displayOrder;
        const roleRankA = a.formRole === 'mid_topic' ? 0 : 1;
        const roleRankB = b.formRole === 'mid_topic' ? 0 : 1;
        if (roleRankA !== roleRankB) return roleRankA - roleRankB;
        return a.formId.localeCompare(b.formId);
      });

      const topicTests: CourseHomeTopicTestSummaryDTO[] = sortedTopicTests.map((tt) => ({
        formId: tt.formId,
        stableFormId: tt.stableFormId,
        title: tt.title,
        formRole: tt.formRole,
        splitLabel: getTopicTestSplitLabel(tt.formRole, sortedTopicTests.length),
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
        title: topic.title,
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
        lessons,
        topicTests,
      };
    });

    const totalLessons = topics.reduce((sum, t) => sum + t.totalLessons, 0);
    const completedLessons = topics.reduce((sum, t) => sum + t.completedLessons, 0);
    const inProgressLessons = topics.reduce((sum, t) => sum + t.inProgressLessons, 0);
    const domainFallbackRequired = topics.reduce((sum, t) => sum + t.mastery.requiredSlots, 0);

    merged.push({
      domainId: canonical.domainId,
      code: canonical.code,
      title: live?.title ?? canonical.title,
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
      topics,
    });
  }

  return merged;
}

function buildMockExamSummaries(outline: CourseOutlineDTO | null): CourseHomeMockExamDTO[] {
  const liveMocks = outline?.mockExams ?? [];
  if (liveMocks.length >= CANONICAL_MOCK_EXAMS.length) {
    return liveMocks.map((m) => ({
      formId: m.formId,
      stableFormId: m.stableFormId,
      title: m.title,
      timeLimitSeconds: m.timeLimitSeconds,
      scenarioCount: m.scenarioCount,
      itemCount: m.itemCount,
      displayOrder: m.displayOrder,
      description: m.description,
      isPublished: true,
      href: `/mocks/${encodeURIComponent(m.formId)}`,
      unlocked: true,
    }));
  }

  const liveByStableId = new Map(liveMocks.map((m) => [m.stableFormId, m]));
  const usedLiveIds = new Set<string>();
  const results: CourseHomeMockExamDTO[] = [];

  for (const canonical of CANONICAL_MOCK_EXAMS) {
    const match =
      liveByStableId.get(canonical.stableFormId) ??
      (canonical.displayOrder === 1 && liveMocks.length > 0 && !usedLiveIds.has(liveMocks[0].formId)
        ? liveMocks[0]
        : undefined);

    if (match) {
      usedLiveIds.add(match.formId);
      results.push({
        formId: match.formId,
        stableFormId: match.stableFormId,
        title: match.title,
        timeLimitSeconds: match.timeLimitSeconds,
        scenarioCount: match.scenarioCount,
        itemCount: match.itemCount,
        displayOrder: canonical.displayOrder,
        description: match.description,
        isPublished: true,
        href: `/mocks/${encodeURIComponent(match.formId)}`,
        unlocked: true,
      });
    } else {
      results.push({
        formId: canonical.formId,
        stableFormId: canonical.stableFormId,
        title: canonical.title,
        timeLimitSeconds: canonical.timeLimitSeconds,
        scenarioCount: canonical.scenarioCount,
        itemCount: canonical.itemCount,
        displayOrder: canonical.displayOrder,
        description: canonical.description,
        isPublished: false,
        href: `/mocks/${encodeURIComponent(canonical.formId)}`,
        unlocked: true,
      });
    }
  }

  return results;
}

/**
 * Loads the complete Course Home projection for the authenticated learner,
 * merging active Content Release data with the canonical 5-domain CCAR-F v1.2
 * blueprint and the learner's isolated live lesson_progress rows.
 */
export async function getCourseHomeForLearner(
  db: DbQueryable,
  learnerId: string,
  options?: {
    activeAttempt?: ActiveAttemptInput | null;
    completedTopicTestFormIds?: ReadonlySet<string>;
  }
): Promise<CourseHomeDTO> {
  const [activePair, outline, progressRes, liveActiveAttempt, submittedFormsRes, masterySnapshot] =
    await Promise.all([
      getActiveReleasePair(db),
      getCourseOutline(db),
      db.query<RawLearnerLessonProgressRow>(
        `SELECT lesson_id, status, current_beat_index, total_beats, completed_at, updated_at
           FROM lesson_progress
          WHERE learner_id = $1
          ORDER BY updated_at DESC, lesson_id ASC`,
        [learnerId]
      ),
      options?.activeAttempt !== undefined
        ? Promise.resolve(options.activeAttempt)
        : getActiveAssessmentAttempt(learnerId, db),
      options?.completedTopicTestFormIds !== undefined
        ? Promise.resolve(null)
        : db.query<{ form_id: string }>(
            `SELECT DISTINCT form_id
               FROM attempts
              WHERE learner_id = $1
                AND form_kind = 'topic_test'
                AND status IN ('submitted', 'expired')`,
            [learnerId]
          ),
      computeLearnerMastery(db, learnerId),
    ]);

  const completedTopicTestFormIds =
    options?.completedTopicTestFormIds ??
    new Set((submittedFormsRes?.rows ?? []).map((r) => r.form_id));

  const progressByLessonId = new Map<string, RawLearnerLessonProgressRow>();
  for (const row of progressRes.rows) {
    progressByLessonId.set(row.lesson_id, row);
  }

  const examDomains = buildMergedExamDomains(outline, progressByLessonId, masterySnapshot);
  const mockExams = buildMockExamSummaries(outline);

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
    .filter((row) => row.status === 'in_progress')
    .map((row) => {
      const meta = lessonMetaById.get(row.lesson_id);
      return {
        lessonId: row.lesson_id,
        topicId: meta?.topicId ?? null,
        title: meta?.title ?? row.lesson_id,
        updatedAt: toIsoString(row.updated_at) ?? new Date(0).toISOString(),
      };
    });

  const primaryAction = resolveCourseHomePrimaryAction({
    examDomains,
    mockExams,
    inProgressLessonsByRecency,
    activeAttempt: liveActiveAttempt ?? null,
    completedTopicTestFormIds,
  });

  const publishedTopics = examDomains.reduce((sum, d) => sum + d.topics.length, 0);
  const publishedLessons = examDomains.reduce((sum, d) => sum + d.totalLessons, 0);
  const completedLessons = examDomains.reduce((sum, d) => sum + d.completedLessons, 0);
  const inProgressLessons = examDomains.reduce((sum, d) => sum + d.inProgressLessons, 0);

  const dto: CourseHomeDTO = {
    learnerId,
    contentReleaseId: activePair?.contentReleaseId ?? outline?.contentReleaseId ?? null,
    course: {
      courseId: outline?.course.courseId ?? 'ccar-f-v1.2',
      title:
        outline?.course.title ??
        `${CCAR_F_EXAM_FORMAT.examName} (${CCAR_F_EXAM_FORMAT.examReferenceCode} v${CCAR_F_EXAM_FORMAT.examGuideVersion})`,
      examCode: outline?.course.examCode ?? CCAR_F_EXAM_FORMAT.examCode,
      examGuideVersion: outline?.course.examGuideVersion ?? CCAR_F_EXAM_FORMAT.examGuideVersion,
      summary:
        outline?.course.summary ??
        'Complete interactive preparation Course covering all five weighted CCAR-F v1.2 Exam Domains.',
    },
    primaryAction,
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
 * including every Lesson in display order with live learner status and every Topic Test
 * (supporting Mid/End split tests on Topics 1.2, 3.1, and 4.2) with zero hard locks.
 * Strictly omits item_keys, rationales, and distractor flaw types.
 */
export async function getTopicDetailForLearner(
  db: DbQueryable,
  learnerId: string,
  topicId: string
): Promise<TopicDetailDTO | null> {
  const cleanTopicId = topicId.trim();
  if (!cleanTopicId) return null;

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

  const [progressRes, topicTestFormsRes, masterySnapshot] = await Promise.all([
    lessonIds.length > 0
      ? db.query<RawLearnerLessonProgressRow>(
          `SELECT lesson_id, status, current_beat_index, total_beats, completed_at, updated_at
             FROM lesson_progress
            WHERE learner_id = $1
              AND lesson_id = ANY($2::text[])`,
          [learnerId, lessonIds]
        )
      : Promise.resolve({ rows: [] as RawLearnerLessonProgressRow[] }),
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
      ORDER BY af.display_order ASC,
               CASE WHEN af.form_role = 'mid_topic' THEN 0 ELSE 1 END ASC,
               af.form_id ASC`,
      [outline.contentReleaseId, matchedTopic.topicId]
    ),
    computeLearnerMastery(db, learnerId, { contentReleaseId: outline.contentReleaseId }),
  ]);

  // Run after computeLearnerMastery so any legacy pre-0007 submitted Topic Tests are
  // backfilled into attempt_outcomes first and immediately appear in pastAttempts.
  // Strictly ONLY submitted Topic Test attempts with immutable graded outcomes — NEVER abandoned!
  const pastAttemptsRes = await db.query<{
    attempt_id: string;
    form_id: string;
    form_title: string;
    status: 'submitted' | 'expired';
    submitted_at: Date | string | null;
    graded_at: Date | string;
    correct_count: number;
    total_items: number;
    unanswered_count: number;
    accuracy_pct: string;
    elapsed_seconds: number;
  }>(
    `SELECT
       a.id AS attempt_id,
       a.form_id,
       COALESCE(af.title, a.form_id) AS form_title,
       a.status,
       a.submitted_at,
       ao.graded_at,
       ao.correct_count,
       ao.total_items,
       ao.unanswered_count,
       ao.accuracy_pct::text AS accuracy_pct,
       ao.elapsed_seconds
     FROM attempts a
     JOIN attempt_outcomes ao ON ao.attempt_id = a.id
     LEFT JOIN assessment_forms af
       ON af.content_release_id = a.pinned_content_release_id
      AND af.form_id = a.form_id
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
      title: lesson.title,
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

  const totalTests = topicTestFormsRes.rows.length;
  const topicTests: TopicDetailTopicTestDTO[] = topicTestFormsRes.rows.map((row) => ({
    formId: row.form_id,
    stableFormId: row.stable_form_id,
    title: row.title,
    slug: row.slug,
    formRole: row.form_role,
    splitLabel: getTopicTestSplitLabel(row.form_role, totalTests),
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
        title: found?.title ?? `Task Statement ${tsId}`,
        description: found?.description ?? '',
        examGuideVersion: found?.examGuideVersion ?? CCAR_F_EXAM_FORMAT.examGuideVersion,
        isV12Addition: found?.isV12Addition ?? false,
      };
    }
  );

  const completedLessons = lessons.filter((l) => l.status === 'completed').length;
  const inProgressLessons = lessons.filter((l) => l.status === 'in_progress').length;
  const totalLessons = lessons.length;

  // Choose single Topic-level primary CTA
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
      description: 'Resume your active Lesson session or jump freely to any other Lesson or Topic Test.',
    };
  } else if (firstNotStarted) {
    primaryAction = {
      kind: 'start_lesson',
      ctaLabel: `Start ${firstNotStarted.title}`,
      ctaHref: firstNotStarted.href,
      description: 'Start the next Lesson with your live Tutor, or test out immediately with an unassisted Topic Test.',
    };
  } else if (topicTests.length > 0) {
    primaryAction = {
      kind: 'take_topic_test',
      ctaLabel: `Take ${topicTests[0].title}`,
      ctaHref: topicTests[0].href,
      description: 'All Lessons in this Topic are complete. Verify Mastery with an unassisted Topic Test.',
    };
  } else {
    const firstLesson = lessons[0];
    primaryAction = {
      kind: 'review_lesson',
      ctaLabel: firstLesson ? `Review ${firstLesson.title}` : 'Back to Course Home',
      ctaHref: firstLesson ? firstLesson.href : '/',
      description: 'Revisit this Topic anytime with zero prerequisite locks.',
    };
  }

  const pastAttempts: TopicDetailPastAttemptDTO[] = pastAttemptsRes.rows.map((row) => ({
    attemptId: row.attempt_id,
    formId: row.form_id,
    formTitle: row.form_title,
    status: row.status,
    submittedAt: toIsoString(row.submitted_at ?? row.graded_at) ?? new Date().toISOString(),
    correctCount: Number(row.correct_count),
    totalItems: Number(row.total_items),
    unansweredCount: Number(row.unanswered_count),
    accuracyPct: Number(row.accuracy_pct),
    elapsedSeconds: Number(row.elapsed_seconds),
    resultsUrl: `/attempts/${encodeURIComponent(row.attempt_id)}/results`,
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
      title: matchedTopic.title,
      summary: matchedTopic.summary,
      displayOrder: matchedTopic.displayOrder,
      taskStatementIds: matchedTopic.taskStatementIds,
      unlocked: true,
    },
    mastery: topicMastery,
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
