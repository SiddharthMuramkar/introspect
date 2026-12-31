import type { UIMessage } from 'ai';
import {
  formatFixProgressLabel,
  getActiveFixRoundForLearner,
} from '@/lib/assessments/fix-rounds';
import {
  loadSharedLessonIdsForExam,
  loadTeachingStepResolver,
} from '@/lib/assessments/grading';
import { selectMostMissedTeachingStep } from '@/lib/assessments/teaching-steps';
import type {
  ActiveAssessmentAttemptSummary,
  ActiveFixRoundDTO,
  ResultsTeachingStepDTO,
} from '@/lib/assessments/types';
import type { ExamContract } from '@/lib/content/exam-contracts';
import type { ExamCode } from '@/lib/content/exam-registry';
import {
  openExams as loadOpenExams,
  type ExamViewer,
} from '@/lib/content/exam-visibility';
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
import { parseWorkedByExam } from '@/lib/lesson/progress';
import type { SharedLessonExamSlice } from '@/lib/lesson/release-resolution';
import { extractStepOpenerBeatId } from '@/lib/lesson/visible-tutor-messages';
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
import {
  resolveLocalCalendarDate,
  type ClientCalendarContext,
} from '@/lib/recall/calendar';
import { buildRecallQuestionsHref } from '@/lib/recall/links';
import { getCourseHomeRecallSummary } from '@/lib/recall/service';
import type { RecallCourseHomeSummaryDTO } from '@/lib/recall/types';
import { analyzeMockExamScenarios } from '@/lib/mocks/scenarios';
import { getLearnerMockResultsByForm } from '@/lib/mocks/service';
import type {
  MockDomainBreakdownRowDTO,
  MockExamScenarioSummaryDTO,
  MockFirstAttemptSummaryDTO,
  OpenReviewFlagDTO,
} from '@/lib/mocks/types';
import {
  loadCourseReleaseExamMeta,
  resolveExamCodeFromOutline,
  resolveExamContractForCourse,
} from './exam-meta';
import {
  attemptDebriefHref,
  attemptHref,
  attemptResultsHref,
  courseHomeHref,
  lessonHref,
  mockBriefingHref,
  mocksIndexHref,
  shouldShowExamParam,
  topicHref,
  topicTestBriefingHref,
} from './exam-urls';
import {
  compareTopicTestsForDisplay,
  formatActiveAttemptDisplayName,
  formatActiveAttemptPlainTitle,
  formatCrossExamResumeButtonLabel,
  formatLearnerTitle,
  formatMockExamName,
  formatTopicTestName,
  sanitizeHumanTitle,
} from './learner-copy';
import { buildTopicContentSequence } from './topic-order';

export { formatActiveAttemptPlainTitle, sanitizeHumanTitle } from './learner-copy';

export type LessonCompletionStatus = 'not_started' | 'in_progress' | 'completed';

/**
 * Active assessment input for Course Home Priority 0 (`resume_attempt`).
 */
export interface ActiveAttemptInput {
  attemptId: string;
  formId: string;
  formKind: 'topic_test' | 'mock_exam';
  topicId?: string | null;
  examId?: string | null;
  examShortName?: string | null;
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
    | 'fix_round'
    | 'recall_questions'
    | 'continue_lesson'
    | 'review_topic'
    | 'review_suggestion'
    | 'take_topic_test'
    | 'start_lesson'
    | 'next_lesson'
    | 'take_mock_exam'
    | 'post_mocks_polish'
    | 'all_lessons_completed';
  isBrandNewLearner: boolean;
  label?: string;
  headline: string;
  description: string;
  ctaLabel: string;
  ctaHref: string;
  lessonId: string | null;
  topicId: string | null;
  attemptId: string | null;
  fixRoundId?: string | null;
  formId?: string | null;
  taskStatementId?: string | null;
  mockFormId?: string | null;
  listNextStep?: { kind: 'lesson' | 'topic_test'; id: string } | null;
  secondaryActions: CourseHomeSecondaryActionDTO[];
}

export interface CourseHomeTopicLessonSummaryDTO {
  lessonId: string;
  title: string;
  slug: string;
  displayOrder: number;
  isLab: boolean;
  status: LessonCompletionStatus;
  quizNeedsReview?: boolean;
  href: string;
  unlocked: true;
}

export interface CourseHomeTopicTestSummaryDTO {
  formId: string;
  stableFormId: string;
  title: string;
  formRole: 'mid_topic' | 'end_of_topic';
  afterLessonId?: string | null;
  displayOrder: number;
  itemCount: number;
  href: string;
  unlocked: true;
  completed?: boolean;
  latestAccuracyPct?: number | null;
  mostMissedStep?: ResultsTeachingStepDTO | null;
  mostMissedStepOpenedAfterTest?: boolean;
}

export interface CourseHomeTopicSummaryDTO {
  topicId: string;
  domainId: string;
  title: string;
  summary: string;
  displayOrder: number;
  studyPosition?: number;
  studyTotal?: number;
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
  shortLabel?: string;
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
  scenarios?: MockExamScenarioSummaryDTO[];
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
    shortName?: string;
    examCode: string;
    examGuideVersion: string;
    summary: string;
    questionsPerMock?: number;
    timeLimitMinutes?: number;
    contractMockCount?: number;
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
  learnerLabel?: string | null;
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
  quizNeedsReview?: boolean;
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
  afterLessonId?: string | null;
  displayOrder: number;
  itemCount: number;
  description: string;
  timingPolicy: 'untimed';
  assistancePolicy: 'unassisted';
  href: string;
  unlocked: true;
  completed?: boolean;
  latestAccuracyPct?: number | null;
  hasUncoveredSlots?: boolean;
  mostMissedStep?: ResultsTeachingStepDTO | null;
}

export interface TopicDetailPastAttemptDTO {
  attemptId: string;
  formId: string;
  formTitle: string;
  status: 'submitted' | 'expired';
  isPractice?: boolean;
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
  kind:
    | 'resume_attempt'
    | 'continue_lesson'
    | 'start_lesson'
    | 'take_topic_test'
    | 'retake_topic_test'
    | 'back_to_course'
    | 'review_lesson';
  ctaLabel: string;
  ctaHref: string;
  description: string;
  lessonId?: string | null;
  formId?: string | null;
  attemptId?: string | null;
  secondaryAction?: { label: string; href: string } | null;
}

export interface TopicDetailDTO {
  learnerId: string;
  contentReleaseId: string;
  activeAttempt?: ActiveAssessmentAttemptSummary | null;
  examDomain: {
    domainId: string;
    code: string;
    title: string;
    plainLine?: string;
    shortLabel?: string;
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
  lastWorkedAt?: string | null;
}

export interface ResolvePrimaryActionInput {
  examDomains: readonly CourseHomeExamDomainDTO[];
  mockExams: readonly CourseHomeMockExamDTO[];
  inProgressLessonsByRecency: readonly InProgressLessonRecencyEntry[];
  activeAttempt?: ActiveAttemptInput | null;
  activeFixRound?: ActiveFixRoundDTO | null;
  recallSummary?: RecallCourseHomeSummaryDTO | null;
  todayLocalDate?: string | null;
  calendarCtx?: ClientCalendarContext | null;
  completedTopicTestFormIds?: ReadonlySet<string>;
  openReviewFlags?: readonly OpenReviewFlagDTO[];
  hasAnyMockResults?: boolean;
  practicedScenarioArchetypes?: readonly string[];
  examCode?: ExamCode;
  openExamCount?: number;
  requestedOpenExam?: boolean;
  showExamParam?: boolean;
  sharedLessonIds?: ReadonlySet<string> | null;
  topicStudyOrder?: readonly string[] | null;
  contractDomainCount?: number;
  fallbackMockQuestionCount?: number;
  fallbackMockTimeLimitMinutes?: number;
}

interface RawLearnerLessonProgressRow {
  lesson_id: string;
  status: LessonCompletionStatus;
  current_beat_index: number;
  total_beats: number;
  completed_at: Date | string | null;
  updated_at: Date | string;
  last_worked_at?: Date | string | null;
  worked_by_exam?: unknown;
  last_quiz_correct_count?: number | string | null;
  last_quiz_total_count?: number | string | null;
  last_quiz_missed_beats_json?: string | null;
}

const NON_CCARF_DEFAULT_MOCK_DESCRIPTION =
  'Full-length timed mock exam without the Tutor.';

function resolveLessonQuizReviewMeta(
  lessonId: string,
  row: RawLearnerLessonProgressRow | undefined,
  linkOptions?: {
    exam?: ExamCode;
    showExamParam?: boolean;
    isSharedLesson?: boolean;
  }
): { quizNeedsReview: boolean; href: string } {
  const baseHref = lessonHref(lessonId, {
    exam: linkOptions?.exam,
    showExamParam: linkOptions?.showExamParam,
    isSharedLesson: linkOptions?.isSharedLesson,
  });
  if (!row || row.status !== 'completed') {
    return { quizNeedsReview: false, href: baseHref };
  }
  const rawCorrect = row.last_quiz_correct_count;
  const correctCount =
    rawCorrect !== null && rawCorrect !== undefined && Number.isFinite(Number(rawCorrect))
      ? Number(rawCorrect)
      : null;
  if (correctCount === null || correctCount > 1) {
    return { quizNeedsReview: false, href: baseHref };
  }
  let missedBeats: number[] = [];
  if (typeof row.last_quiz_missed_beats_json === 'string' && row.last_quiz_missed_beats_json) {
    try {
      const parsed = JSON.parse(row.last_quiz_missed_beats_json) as unknown;
      if (Array.isArray(parsed)) {
        missedBeats = parsed
          .map(Number)
          .filter((n) => Number.isInteger(n) && n >= 0)
          .sort((a, b) => a - b);
      }
    } catch {
      missedBeats = [];
    }
  }
  const href =
    missedBeats.length > 0
      ? lessonHref(lessonId, {
          exam: linkOptions?.exam,
          showExamParam: linkOptions?.showExamParam,
          isSharedLesson: linkOptions?.isSharedLesson,
          stepNumber: missedBeats[0] + 1,
        })
      : baseHref;
  return { quizNeedsReview: true, href };
}

interface Below80TopicTestStepCandidate {
  formId: string;
  stableFormId: string | null;
  step: ResultsTeachingStepDTO;
  testCompletedAtMs: number;
}

async function summarizeSubmittedTopicTests(
  db: DbQueryable,
  rows: ReadonlyArray<{
    attempt_id: string;
    pinned_content_release_id: string;
    form_id: string;
    stable_form_id: string | null;
    accuracy_pct: string | number | null;
    completed_at?: Date | string | null;
  }>,
  activeReleaseId: string | null | undefined,
  outline: CourseOutlineDTO | null,
  topicStudyOrder?: readonly string[] | null,
  stepLinkOptions?: {
    exam?: ExamCode;
    showExamParam?: boolean;
    isCourseOpen?: boolean;
    sharedLessonIds?: ReadonlySet<string> | null;
  }
): Promise<{
  completedTopicTestFormIds: Set<string>;
  latestTopicTestAccuracyByFormId: Map<string, number | null>;
  mostMissedStepByFormId: Map<string, ResultsTeachingStepDTO | null>;
  below80ReviewCandidates: Below80TopicTestStepCandidate[];
}> {
  const completedTopicTestFormIds = new Set<string>();
  const latestTopicTestAccuracyByFormId = new Map<string, number | null>();
  const mostMissedStepByFormId = new Map<string, ResultsTeachingStepDTO | null>();
  const below80ReviewCandidates: Below80TopicTestStepCandidate[] = [];
  const below80Attempts: Array<{
    attemptId: string;
    pinnedContentReleaseId: string;
    formId: string;
    stableFormId: string | null;
    completedAtMs: number | null;
  }> = [];

  for (const row of rows) {
    completedTopicTestFormIds.add(row.form_id);
    if (row.stable_form_id) {
      completedTopicTestFormIds.add(row.stable_form_id);
    }
    const parsedPct =
      row.accuracy_pct !== null && Number.isFinite(Number(row.accuracy_pct))
        ? Number(row.accuracy_pct)
        : null;
    const isLatestForForm =
      !latestTopicTestAccuracyByFormId.has(row.form_id) &&
      (!row.stable_form_id || !latestTopicTestAccuracyByFormId.has(row.stable_form_id));
    if (!latestTopicTestAccuracyByFormId.has(row.form_id)) {
      latestTopicTestAccuracyByFormId.set(row.form_id, parsedPct);
    }
    if (row.stable_form_id && !latestTopicTestAccuracyByFormId.has(row.stable_form_id)) {
      latestTopicTestAccuracyByFormId.set(row.stable_form_id, parsedPct);
    }
    if (
      isLatestForForm &&
      parsedPct !== null &&
      parsedPct < 80 &&
      row.attempt_id &&
      row.pinned_content_release_id
    ) {
      below80Attempts.push({
        attemptId: row.attempt_id,
        pinnedContentReleaseId: row.pinned_content_release_id,
        formId: row.form_id,
        stableFormId: row.stable_form_id,
        completedAtMs: toEpochMs(row.completed_at),
      });
    }
  }

  if (below80Attempts.length > 0) {
    const stepByAttemptId = await loadMostMissedStepByAttemptId(
      db,
      below80Attempts,
      activeReleaseId,
      buildLessonOrderByIdFromOutline(outline, topicStudyOrder),
      stepLinkOptions
    );
    for (const att of below80Attempts) {
      const step = stepByAttemptId.get(att.attemptId) ?? null;
      if (step) {
        if (!mostMissedStepByFormId.has(att.formId)) {
          mostMissedStepByFormId.set(att.formId, step);
        }
        if (att.stableFormId && !mostMissedStepByFormId.has(att.stableFormId)) {
          mostMissedStepByFormId.set(att.stableFormId, step);
        }
        if (att.completedAtMs !== null) {
          below80ReviewCandidates.push({
            formId: att.formId,
            stableFormId: att.stableFormId,
            step,
            testCompletedAtMs: att.completedAtMs,
          });
        }
      }
    }
  }

  return {
    completedTopicTestFormIds,
    latestTopicTestAccuracyByFormId,
    mostMissedStepByFormId,
    below80ReviewCandidates,
  };
}

function toIsoString(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : String(value);
}

function toEpochMs(value: Date | string | null | undefined): number | null {
  if (!value) return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(String(value));
  return Number.isFinite(ms) ? ms : null;
}

function compareIsoTimestampsDesc(
  a: string | null | undefined,
  b: string | null | undefined
): number {
  const msA = toEpochMs(a);
  const msB = toEpochMs(b);
  if (msA !== null && msB !== null && msA !== msB) {
    return msB - msA;
  }
  return (b ?? '').localeCompare(a ?? '');
}

/**
 * Checks whether a Topic's displayed score is below 80% for Course Home Priority 6 (#190).
 * Topic mastery bands themselves (`needs_review < 65%`, `developing 65%-79%`, `mastered >= 80%`)
 * remain unchanged; only the Course page review-step suggestion threshold is `< 80%`.
 */
function isTopicScoreBelow80(mastery: MasterySummaryDTO | undefined): boolean {
  if (!mastery || mastery.band === 'not_started' || mastery.band === 'mastered') {
    return false;
  }
  if (typeof mastery.accuracyPct === 'number' && Number.isFinite(mastery.accuracyPct)) {
    return mastery.accuracyPct < 80;
  }
  if (mastery.coveredSlots > 0) {
    return mastery.correctSlots * 100 < 80 * mastery.coveredSlots;
  }
  return mastery.band === 'needs_review';
}

function resolveTopicReviewState(
  topic: CourseHomeTopicSummaryDTO,
  isTopicTestTaken: (test: {
    formId: string;
    stableFormId: string;
    completed?: boolean;
  }) => boolean
): { eligible: boolean; reviewStep: ResultsTeachingStepDTO | null } {
  if (!isTopicScoreBelow80(topic.mastery)) {
    return { eligible: false, reviewStep: null };
  }

  const accuracyPct = topic.mastery?.accuracyPct;
  const hasFiniteAccuracy = typeof accuracyPct === 'number' && Number.isFinite(accuracyPct);

  const scoredTests = topic.topicTests
    .filter(
      (tt) =>
        isTopicTestTaken(tt) &&
        typeof tt.latestAccuracyPct === 'number' &&
        Number.isFinite(tt.latestAccuracyPct)
    )
    .sort((a, b) => {
      const accA = a.latestAccuracyPct!;
      const accB = b.latestAccuracyPct!;
      if (accA !== accB) return accA - accB;
      return compareTopicTestsForDisplay(a, b);
    });

  const below80Tests = scoredTests.filter((tt) => tt.latestAccuracyPct! < 80);
  if (below80Tests.length > 0) {
    const unreviewedTest = below80Tests.find((tt) => !tt.mostMissedStepOpenedAfterTest);
    if (!unreviewedTest) {
      return { eligible: false, reviewStep: null };
    }
    return {
      eligible: true,
      reviewStep: hasFiniteAccuracy ? (unreviewedTest.mostMissedStep ?? null) : null,
    };
  }

  const takenTests = topic.topicTests.filter((tt) => isTopicTestTaken(tt));
  if (
    takenTests.length > 0 &&
    takenTests.every((tt) => tt.mostMissedStepOpenedAfterTest === true)
  ) {
    return { eligible: false, reviewStep: null };
  }

  return { eligible: true, reviewStep: null };
}

function formatCountdownText(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')} left`;
  }
  return `${minutes}:${String(seconds).padStart(2, '0')} left`;
}

function resolveActiveAttemptTopicId(
  activeAttempt: ActiveAttemptInput,
  examDomains: readonly CourseHomeExamDomainDTO[]
): string | null {
  if (activeAttempt.formKind !== 'topic_test') return null;
  if (activeAttempt.topicId) return activeAttempt.topicId;

  for (const domain of examDomains) {
    for (const topic of domain.topics) {
      if (
        topic.topicTests.some(
          (tt) => tt.formId === activeAttempt.formId || tt.stableFormId === activeAttempt.formId
        )
      ) {
        return topic.topicId;
      }
    }
  }
  return null;
}

export interface StudyOrderLessonLike {
  lessonId: string;
  displayOrder: number;
}

export interface StudyOrderTopicLike<
  TLesson extends StudyOrderLessonLike = StudyOrderLessonLike,
> {
  topicId: string;
  title: string;
  displayOrder: number;
  mastery?: { band: string } | null;
  lessons: readonly TLesson[];
}

export interface StudyOrderDomainLike<
  TTopic extends StudyOrderTopicLike<StudyOrderLessonLike> = StudyOrderTopicLike<StudyOrderLessonLike>,
> {
  domainId: string;
  displayOrder: number;
  topics: readonly TTopic[];
}

export interface OrderedCourseLesson<
  TLesson extends StudyOrderLessonLike = CourseHomeTopicLessonSummaryDTO,
> {
  globalIndex: number;
  domainId: string;
  topicId: string;
  topicTitle: string;
  topicMastered: boolean;
  lesson: TLesson;
}

function buildTopicStudyRankMap(
  topicStudyOrder?: readonly string[] | null
): Map<string, number> | null {
  if (!topicStudyOrder || topicStudyOrder.length === 0) return null;
  const map = new Map<string, number>();
  for (const rawId of topicStudyOrder) {
    const trimmed = rawId.trim();
    if (!trimmed || map.has(trimmed)) continue;
    map.set(trimmed, map.size);
  }
  return map.size > 0 ? map : null;
}

function collectStudyOrderedTopics<
  TDomain extends {
    domainId: string;
    displayOrder: number;
    topics: readonly {
      topicId: string;
      displayOrder: number;
    }[];
  },
>(
  examDomains: readonly TDomain[],
  topicStudyOrder?: readonly string[] | null
): Array<{ domain: TDomain; topic: TDomain['topics'][number]; studyRank: number | null }> {
  type TTopic = TDomain['topics'][number];
  const rankMap = buildTopicStudyRankMap(topicStudyOrder);
  const flat: Array<{
    domain: TDomain;
    topic: TTopic;
    studyRank: number | null;
    guideIndex: number;
  }> = [];

  for (const domain of examDomains) {
    for (const topic of domain.topics) {
      flat.push({
        domain,
        topic: topic as TTopic,
        studyRank: rankMap ? (rankMap.get(topic.topicId) ?? null) : null,
        guideIndex: flat.length,
      });
    }
  }

  if (!rankMap) {
    return flat.map(({ domain, topic, studyRank }) => ({ domain, topic, studyRank }));
  }

  flat.sort((a, b) => {
    const aRanked = a.studyRank !== null;
    const bRanked = b.studyRank !== null;
    if (aRanked !== bRanked) return aRanked ? -1 : 1;
    if (aRanked && bRanked && a.studyRank !== b.studyRank) {
      return a.studyRank! - b.studyRank!;
    }
    if (a.domain.displayOrder !== b.domain.displayOrder) {
      return a.domain.displayOrder - b.domain.displayOrder;
    }
    if (a.topic.displayOrder !== b.topic.displayOrder) {
      return a.topic.displayOrder - b.topic.displayOrder;
    }
    if (a.guideIndex !== b.guideIndex) {
      return a.guideIndex - b.guideIndex;
    }
    return a.topic.topicId.localeCompare(b.topic.topicId);
  });

  return flat.map(({ domain, topic, studyRank }) => ({ domain, topic, studyRank }));
}

export function collectOrderedCourseLessons<
  TDomain extends StudyOrderDomainLike,
>(
  examDomains: readonly TDomain[],
  topicStudyOrder?: readonly string[] | null
): OrderedCourseLesson<TDomain['topics'][number]['lessons'][number]>[] {
  type TLesson = TDomain['topics'][number]['lessons'][number];
  const rankMap = buildTopicStudyRankMap(topicStudyOrder);
  const entries: Array<{
    domainId: string;
    topicId: string;
    topicTitle: string;
    topicMastered: boolean;
    lesson: TLesson;
    studyRank: number | null;
    studySortKey: number | null;
    guideIndex: number;
  }> = [];

  for (const domain of examDomains) {
    for (const topic of domain.topics) {
      const safeTopicTitle = sanitizeHumanTitle(topic.title, 'Topic', {
        forbiddenIds: [topic.topicId],
      });
      const topicMastered = topic.mastery?.band === 'mastered';
      const studyRank = rankMap ? (rankMap.get(topic.topicId) ?? null) : null;
      for (const lesson of topic.lessons) {
        entries.push({
          domainId: domain.domainId,
          topicId: topic.topicId,
          topicTitle: safeTopicTitle,
          topicMastered,
          lesson: lesson as TLesson,
          studyRank,
          studySortKey:
            studyRank !== null ? studyRank * 100 + lesson.displayOrder : null,
          guideIndex: entries.length,
        });
      }
    }
  }

  if (rankMap) {
    entries.sort((a, b) => {
      const aRanked = a.studySortKey !== null;
      const bRanked = b.studySortKey !== null;
      if (aRanked !== bRanked) return aRanked ? -1 : 1;
      if (aRanked && bRanked && a.studySortKey !== b.studySortKey) {
        return a.studySortKey! - b.studySortKey!;
      }
      if (aRanked && bRanked && a.studyRank !== b.studyRank) {
        return a.studyRank! - b.studyRank!;
      }
      if (a.lesson.displayOrder !== b.lesson.displayOrder) {
        return a.lesson.displayOrder - b.lesson.displayOrder;
      }
      if (a.guideIndex !== b.guideIndex) {
        return a.guideIndex - b.guideIndex;
      }
      return a.lesson.lessonId.localeCompare(b.lesson.lessonId);
    });
  }

  return entries.map((entry, idx) => ({
    globalIndex: idx + 1,
    domainId: entry.domainId,
    topicId: entry.topicId,
    topicTitle: entry.topicTitle,
    topicMastered: entry.topicMastered,
    lesson: entry.lesson,
  }));
}

function findLesson11OrFirstAvailable<TLesson extends StudyOrderLessonLike>(
  orderedLessons: readonly OrderedCourseLesson<TLesson>[]
): OrderedCourseLesson<TLesson> | null {
  return (
    orderedLessons.find(
      (l) =>
        l.lesson.lessonId === 'topic-1-1-lesson-1' ||
        l.lesson.lessonId === 'lesson-1-1' ||
        l.lesson.lessonId === '1.1'
    ) ??
    orderedLessons.find((l) => l.topicId === 'topic-1-1') ??
    orderedLessons[0] ??
    null
  );
}

function findStarterLesson<TLesson extends StudyOrderLessonLike>(
  orderedLessons: readonly OrderedCourseLesson<TLesson>[],
  examCode: ExamCode,
  topicStudyOrder?: readonly string[] | null
): OrderedCourseLesson<TLesson> | null {
  if (examCode !== 'ccar-f' || (topicStudyOrder && topicStudyOrder.length > 0)) {
    return orderedLessons[0] ?? null;
  }
  return findLesson11OrFirstAvailable(orderedLessons);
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
  mockExams: readonly CourseHomeMockExamDTO[],
  topicStudyOrder?: readonly string[] | null,
  options?: { examCode?: ExamCode; showExamParam?: boolean }
): CourseHomePrimaryActionDTO {
  const weakest = pickWeakestExamDomainForPolish(examDomains, mockExams);
  const rankMap = buildTopicStudyRankMap(topicStudyOrder);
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
        if (rankMap) {
          const rankA = rankMap.get(a.topicId) ?? Number.MAX_SAFE_INTEGER;
          const rankB = rankMap.get(b.topicId) ?? Number.MAX_SAFE_INTEGER;
          if (rankA !== rankB) return rankA - rankB;
        }
        return a.displayOrder - b.displayOrder;
      })[0]
    : null;

  if (weakest && weakestTopic) {
    const weakestTopicTitle = sanitizeHumanTitle(weakestTopic.title, 'Topic', {
      forbiddenIds: [weakestTopic.topicId],
    });
    return {
      kind: 'post_mocks_polish',
      isBrandNewLearner: false,
      label: 'Worth another look',
      headline: weakestTopicTitle,
      description: 'Your lowest score so far',
      ctaLabel: 'Review topic',
      ctaHref: weakestTopic.href,
      lessonId: null,
      topicId: weakestTopic.topicId,
      attemptId: null,
      mockFormId: practiceTarget?.formId ?? null,
      secondaryActions: [],
    };
  }

  if (weakest) {
    const weakestDomainTitle = sanitizeHumanTitle(
      weakest.domain.plainLine || weakest.domain.title,
      'Mock exams',
      { forbiddenIds: [weakest.domain.domainId] }
    );
    return {
      kind: 'post_mocks_polish',
      isBrandNewLearner: false,
      label: 'Worth another look',
      headline: weakestDomainTitle,
      description: 'Your lowest score so far',
      ctaLabel: 'Open mock exams',
      ctaHref: mocksIndexHref({
        exam: options?.examCode ?? 'ccar-f',
        showExamParam: Boolean(options?.showExamParam),
      }),
      lessonId: null,
      topicId: null,
      attemptId: null,
      mockFormId: practiceTarget?.formId ?? null,
      secondaryActions: [],
    };
  }

  return {
    kind: 'post_mocks_polish',
    isBrandNewLearner: false,
    label: 'Worth another look',
    headline: practiceTargetTitle ?? 'Mock exams',
    description: 'Your lowest score so far',
    ctaLabel: 'Open mock exams',
    ctaHref: practiceTarget
      ? practiceTarget.href
      : mocksIndexHref({
          exam: options?.examCode ?? 'ccar-f',
          showExamParam: Boolean(options?.showExamParam),
        }),
    lessonId: null,
    topicId: null,
    attemptId: null,
    mockFormId: practiceTarget?.formId ?? null,
    secondaryActions: [],
  };
}

function deriveListNextStep(
  fallback: CourseHomePrimaryActionDTO
): { kind: 'lesson' | 'topic_test'; id: string } | null {
  if (fallback.listNextStep !== undefined) {
    return fallback.listNextStep;
  }
  if (
    (fallback.kind === 'start_lesson' ||
      fallback.kind === 'continue_lesson' ||
      fallback.kind === 'next_lesson' ||
      fallback.kind === 'all_lessons_completed') &&
    fallback.lessonId
  ) {
    return { kind: 'lesson', id: fallback.lessonId };
  }
  if (
    (fallback.kind === 'take_topic_test' ||
      (fallback.kind === 'all_lessons_completed' && !fallback.lessonId)) &&
    fallback.formId
  ) {
    return { kind: 'topic_test', id: fallback.formId };
  }
  return null;
}

function applyActiveFixRound(
  fallback: CourseHomePrimaryActionDTO,
  activeFixRound: ActiveFixRoundDTO | null | undefined
): CourseHomePrimaryActionDTO {
  if (!activeFixRound || fallback.kind === 'resume_attempt') {
    return fallback;
  }
  const preservedListNextStep = deriveListNextStep(fallback);
  return {
    kind: 'fix_round',
    isBrandNewLearner: false,
    label: formatFixProgressLabel(activeFixRound.currentIndex, activeFixRound.totalSteps),
    headline: activeFixRound.currentStep.stepTitle,
    description: activeFixRound.currentStep.lessonTitle,
    ctaLabel: 'Go on',
    ctaHref: activeFixRound.currentStep.href,
    lessonId: fallback.lessonId,
    topicId: fallback.topicId,
    attemptId: null,
    fixRoundId: activeFixRound.roundId,
    ...(fallback.formId !== undefined ? { formId: fallback.formId } : {}),
    ...(fallback.taskStatementId !== undefined
      ? { taskStatementId: fallback.taskStatementId }
      : {}),
    ...(fallback.mockFormId !== undefined ? { mockFormId: fallback.mockFormId } : {}),
    listNextStep: preservedListNextStep,
    secondaryActions: [],
  };
}

function buildContinueLessonPrimaryAction(
  entry: InProgressLessonRecencyEntry,
  examDomains: readonly CourseHomeExamDomainDTO[],
  topicStudyOrder?: readonly string[] | null,
  linkOptions?: {
    examCode?: ExamCode;
    showExamParam?: boolean;
    sharedLessonIds?: ReadonlySet<string> | null;
  }
): CourseHomePrimaryActionDTO {
  const orderedLessons = collectOrderedCourseLessons(examDomains, topicStudyOrder);
  const totalLessons = orderedLessons.length;
  const orderedLessonById = new Map(
    orderedLessons.map((item) => [item.lesson.lessonId, item])
  );
  const topicTitleById = new Map<string, string>();
  for (const domain of examDomains) {
    for (const topic of domain.topics) {
      topicTitleById.set(
        topic.topicId,
        sanitizeHumanTitle(topic.title, 'Topic', { forbiddenIds: [topic.topicId] })
      );
    }
  }

  const matched = orderedLessonById.get(entry.lessonId);
  const lessonTitle = matched
    ? sanitizeHumanTitle(matched.lesson.title, 'Previous lesson', {
        forbiddenIds: [matched.lesson.lessonId],
      })
    : sanitizeHumanTitle(entry.title, 'Previous lesson', {
        forbiddenIds: [entry.lessonId, entry.topicId],
      });
  const resolvedTopicId = matched?.topicId ?? entry.topicId;
  const description = matched
    ? `Lesson ${matched.globalIndex} of ${totalLessons} · ${matched.topicTitle}`
    : resolvedTopicId && topicTitleById.has(resolvedTopicId)
      ? topicTitleById.get(resolvedTopicId)!
      : 'Pick up where you left off';

  return {
    kind: 'continue_lesson',
    isBrandNewLearner: false,
    label: 'Continue',
    headline: lessonTitle,
    description,
    ctaLabel: 'Continue lesson',
    ctaHref: matched
      ? matched.lesson.href
      : lessonHref(entry.lessonId, {
          exam: linkOptions?.examCode ?? 'ccar-f',
          showExamParam: Boolean(linkOptions?.showExamParam),
          isSharedLesson: Boolean(linkOptions?.sharedLessonIds?.has(entry.lessonId)),
        }),
    lessonId: entry.lessonId,
    topicId: resolvedTopicId,
    attemptId: null,
    secondaryActions: [],
  };
}

function applyRecallQuestions(
  fallback: CourseHomePrimaryActionDTO,
  recallSummary: RecallCourseHomeSummaryDTO | null | undefined,
  options?: {
    examCode?: ExamCode;
    openExamCount?: number;
    requestedOpenExam?: boolean;
  }
): CourseHomePrimaryActionDTO {
  if (
    !recallSummary ||
    recallSummary.dueCount <= 0 ||
    recallSummary.remainingCount <= 0 ||
    recallSummary.completedToday ||
    recallSummary.skippedToday
  ) {
    return fallback;
  }
  const count = recallSummary.remainingCount;
  const preservedListNextStep = deriveListNextStep(fallback);
  const ctaHref = buildRecallQuestionsHref({
    examId: options?.examCode ?? 'ccar-f',
    openExamCount: options?.openExamCount,
    requestedOpenExam: options?.requestedOpenExam,
  });
  return {
    kind: 'recall_questions',
    isBrandNewLearner: false,
    label: 'Worth another look',
    headline:
      count === 1
        ? '1 question from an earlier lesson'
        : `${count} questions from earlier lessons`,
    description: 'The same ideas in new cases',
    ctaLabel: count === 1 ? 'Answer 1 question' : `Answer ${count} questions`,
    ctaHref,
    lessonId: fallback.lessonId,
    topicId: fallback.topicId,
    attemptId: null,
    ...(fallback.formId !== undefined ? { formId: fallback.formId } : {}),
    ...(fallback.taskStatementId !== undefined
      ? { taskStatementId: fallback.taskStatementId }
      : {}),
    ...(fallback.mockFormId !== undefined ? { mockFormId: fallback.mockFormId } : {}),
    listNextStep: preservedListNextStep,
    secondaryActions: [],
  };
}

/**
 * Pure 11-entry priority resolver for the single Course Home top-block action (#190).
 *
 * Exact order (shows the first entry that applies, and nothing else):
 * 1. a running test (`resume_attempt`)
 * 2. a round of fixes (#165, `fix_round`)
 * 3. an unfinished Lesson the Learner worked on today (`continue_lesson`)
 * 4. questions from earlier, unless skipped or completed today (#184, `recall_questions`)
 * 5. an older unfinished Lesson (`continue_lesson`)
 * 6. the Step to review after a Topic Test below 80% (#152, `review_topic`),
 *    until that Step is opened after the test or the Topic's score reaches 80%
 * 7. a review suggestion from a Mock Exam (`review_suggestion`)
 * 8. a suggested Topic Test (`take_topic_test` / `all_lessons_completed`)
 * 9. the next Lesson (`start_lesson` / `next_lesson`)
 * 10. the next Mock Exam, chosen as in #189 (`take_mock_exam`)
 * 11. the weakest Topic after all four Mock Exams (`post_mocks_polish`)
 *
 * When all five Exam Domains are Mastered, 10 and 11 come before 9 (`1..8 -> 10 -> 11 -> 9`).
 */
export function resolveCourseHomePrimaryAction(
  input: ResolvePrimaryActionInput
): CourseHomePrimaryActionDTO {
  const fallbackPrimaryAction = resolveFallbackCourseHomePrimaryAction(input);

  // 1. Running test (`resume_attempt`)
  if (fallbackPrimaryAction.kind === 'resume_attempt') {
    return fallbackPrimaryAction;
  }

  const effectiveTodayLocalDate =
    input.todayLocalDate ??
    (input.inProgressLessonsByRecency.some((entry) => Boolean(entry.lastWorkedAt))
      ? resolveLocalCalendarDate(new Date(), input.calendarCtx)
      : null);

  const workedToday = effectiveTodayLocalDate
    ? input.inProgressLessonsByRecency
        .filter(
          (entry) =>
            Boolean(entry.lastWorkedAt) &&
            resolveLocalCalendarDate(entry.lastWorkedAt!, input.calendarCtx) ===
              effectiveTodayLocalDate
        )
        .sort((a, b) => {
          const wCmp = compareIsoTimestampsDesc(a.lastWorkedAt, b.lastWorkedAt);
          if (wCmp !== 0) return wCmp;
          return compareIsoTimestampsDesc(a.updatedAt, b.updatedAt);
        })[0] ?? null
    : null;

  const showExamParam =
    input.showExamParam ?? shouldShowExamParam(input.openExamCount ?? 1);
  const continueLinkOptions = {
    examCode: input.examCode ?? 'ccar-f',
    showExamParam,
    sharedLessonIds: input.sharedLessonIds,
  };

  // 2. Round of fixes (#165)
  if (input.activeFixRound) {
    const underlying = workedToday
      ? buildContinueLessonPrimaryAction(
          workedToday,
          input.examDomains,
          input.topicStudyOrder,
          continueLinkOptions
        )
      : fallbackPrimaryAction;
    return applyActiveFixRound(underlying, input.activeFixRound);
  }

  // 3. Unfinished Lesson the Learner worked on today
  if (workedToday) {
    return buildContinueLessonPrimaryAction(
      workedToday,
      input.examDomains,
      input.topicStudyOrder,
      continueLinkOptions
    );
  }

  // 4. Questions from earlier, unless skipped or completed today (#184/#209)
  // 5..11. Fallback priority table resolved by `resolveFallbackCourseHomePrimaryAction`
  return applyRecallQuestions(fallbackPrimaryAction, input.recallSummary, {
    examCode: input.examCode,
    openExamCount: input.openExamCount,
    requestedOpenExam: input.requestedOpenExam,
  });
}

function resolveFallbackCourseHomePrimaryAction(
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
    practicedScenarioArchetypes,
    examCode: rawExamCode,
    topicStudyOrder = null,
  } = input;

  const effectiveExamCode: ExamCode = rawExamCode ?? 'ccar-f';
  const showExamParam =
    input.showExamParam ?? shouldShowExamParam(input.openExamCount ?? 1);
  const fallbackContract = resolveExamContractForCourse(effectiveExamCode);

  const orderedMocks = [...mockExams].sort((a, b) => a.displayOrder - b.displayOrder);
  const publishedMocks = orderedMocks.filter((m) => m.isPublished);
  const hasAnyMockResults =
    explicitHasAnyMockResults ??
    orderedMocks.some(
      (m) => m.firstAttemptScore !== null || (m.practiceCount ?? 0) > 0
    );

  const orderedLessons = collectOrderedCourseLessons(examDomains, topicStudyOrder);
  const studyOrderedTopics = collectStudyOrderedTopics(examDomains, topicStudyOrder);
  const topicStudyRankMap = buildTopicStudyRankMap(topicStudyOrder);
  const totalLessons = orderedLessons.length;
  const topicTitleById = new Map<string, string>();
  for (const domain of examDomains) {
    for (const topic of domain.topics) {
      topicTitleById.set(
        topic.topicId,
        sanitizeHumanTitle(topic.title, 'Topic', { forbiddenIds: [topic.topicId] })
      );
    }
  }

  // Priority 0 (#32/#35): active unassisted Topic Test or Mock Exam attempt
  if (activeAttempt) {
    const isMock = activeAttempt.formKind === 'mock_exam';
    const formattedTitle = formatActiveAttemptDisplayName({
      activeAttempt,
      outline: { examDomains, mockExams: orderedMocks },
      targetExamCode: effectiveExamCode,
      openCourseCount: input.openExamCount ?? 1,
      alwaysCleanTitle: true,
    });
    const resolvedTopicId = resolveActiveAttemptTopicId(activeAttempt, examDomains);
    const description = isMock
      ? typeof activeAttempt.remainingSeconds === 'number' &&
        Number.isFinite(activeAttempt.remainingSeconds)
        ? formatCountdownText(activeAttempt.remainingSeconds)
        : 'Time left'
      : 'Finish it to get the Tutor back';
    return {
      kind: 'resume_attempt',
      isBrandNewLearner: false,
      label: 'In progress',
      headline: formattedTitle,
      description,
      ctaLabel: isMock ? 'Resume mock exam' : 'Resume topic test',
      ctaHref: attemptHref(activeAttempt.attemptId),
      lessonId: null,
      topicId: resolvedTopicId,
      attemptId: activeAttempt.attemptId,
      formId: isMock ? null : activeAttempt.formId,
      mockFormId: isMock ? activeAttempt.formId : null,
      secondaryActions: [],
    };
  }

  // Priority 1: most recently updated in_progress Lesson worked in this exam
  if (inProgressLessonsByRecency.length > 0) {
    return buildContinueLessonPrimaryAction(
      inProgressLessonsByRecency[0],
      examDomains,
      topicStudyOrder,
      {
        examCode: effectiveExamCode,
        showExamParam,
        sharedLessonIds: input.sharedLessonIds,
      }
    );
  }

  // Shared Topic Test completion helper across Priority 2 list-next-step, Priority 4 (due Topic Test),
  // and Priority 6 (Mock Exam gate)
  const isTopicTestTaken = (test: {
    formId: string;
    stableFormId: string;
    completed?: boolean;
  }) =>
    Boolean(test.completed) ||
    completedTopicTestFormIds.has(test.formId) ||
    completedTopicTestFormIds.has(test.stableFormId);

  const findNextCurriculumListStep = (): { kind: 'lesson' | 'topic_test'; id: string } | null => {
    for (const { topic } of studyOrderedTopics) {
      if (topic.topicTests.length === 0) continue;
      const sortedTests = [...topic.topicTests].sort(compareTopicTestsForDisplay);
      const sequence = buildTopicContentSequence(topic.lessons, sortedTests);
      let precedingLessonCount = 0;
      let allPrecedingLessonsCompleted = true;
      for (const entry of sequence) {
        if (entry.kind === 'lesson') {
          precedingLessonCount += 1;
          if (entry.lesson.status !== 'completed') {
            allPrecedingLessonsCompleted = false;
          }
        } else if (
          !isTopicTestTaken(entry.test) &&
          precedingLessonCount > 0 &&
          allPrecedingLessonsCompleted
        ) {
          return { kind: 'topic_test', id: entry.test.formId };
        }
      }
    }
    const nextIncomplete =
      orderedLessons.find((entry) => entry.lesson.status !== 'completed' && !entry.topicMastered) ??
      orderedLessons.find((entry) => entry.lesson.status !== 'completed') ??
      null;
    if (nextIncomplete) {
      return { kind: 'lesson', id: nextIncomplete.lesson.lessonId };
    }
    return null;
  };

  // Priority 6 (#152, #190): Step to review after a Topic Test below 80% — stays until
  // the Learner has opened that Step after the test or the Topic's score reaches 80%.
  // With several Topics, the lowest score comes first, then study rank (when set), then Exam Domain/Topic order.
  const reviewTopics = examDomains
    .flatMap((domain) =>
      domain.topics.flatMap((topic) => {
        const reviewState = resolveTopicReviewState(topic, isTopicTestTaken);
        if (!reviewState.eligible) return [];
        return [
          {
            domainDisplayOrder: domain.displayOrder,
            studyRank: topicStudyRankMap
              ? (topicStudyRankMap.get(topic.topicId) ?? Number.MAX_SAFE_INTEGER)
              : null,
            topic,
            reviewStep: reviewState.reviewStep,
          },
        ];
      })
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
      if (a.studyRank !== null && b.studyRank !== null && a.studyRank !== b.studyRank) {
        return a.studyRank - b.studyRank;
      }
      if (a.domainDisplayOrder !== b.domainDisplayOrder) {
        return a.domainDisplayOrder - b.domainDisplayOrder;
      }
      if (a.topic.displayOrder !== b.topic.displayOrder) {
        return a.topic.displayOrder - b.topic.displayOrder;
      }
      return a.topic.topicId.localeCompare(b.topic.topicId);
    });

  if (reviewTopics.length > 0) {
    const { topic: top, reviewStep } = reviewTopics[0];
    const topicTitle = sanitizeHumanTitle(top.title, 'Topic', {
      forbiddenIds: [top.topicId],
    });
    const accuracyPct = top.mastery?.accuracyPct;
    const hasFiniteAccuracy = typeof accuracyPct === 'number' && Number.isFinite(accuracyPct);
    const description = hasFiniteAccuracy
      ? `You got ${formatAccuracyPct(accuracyPct)} on the topic test`
      : 'Review this topic before moving on';

    const listNextStep = hasFiniteAccuracy ? findNextCurriculumListStep() : null;

    return {
      kind: 'review_topic',
      isBrandNewLearner: false,
      label: 'Worth another look',
      headline: topicTitle,
      description,
      ctaLabel: reviewStep ? `Review Step: ${reviewStep.stepTitle}` : 'Review topic',
      ctaHref: reviewStep ? reviewStep.href : top.href,
      lessonId: null,
      topicId: top.topicId,
      attemptId: null,
      ...(listNextStep ? { listNextStep } : {}),
      secondaryActions: [],
    };
  }

  // Priority 3 (#35): Open Task Statement review suggestions — most recently raised first,
  // tie-broken by lowest `correct/total` accuracy.
  if (openReviewFlags.length > 0) {
    const sortedFlags = sortOpenReviewFlags(openReviewFlags);
    const topFlag = sortedFlags[0];
    const flagTopicTitle =
      topicTitleById.get(topFlag.topicId) ??
      sanitizeHumanTitle(topFlag.topicTitle, 'Topic', {
        forbiddenIds: [topFlag.topicId, topFlag.domainId],
      });
    const hasCounts =
      Number.isFinite(topFlag.lastCorrect) &&
      Number.isFinite(topFlag.lastTotal) &&
      topFlag.lastTotal > 0;
    const description = hasCounts
      ? `You got ${topFlag.lastCorrect} of ${topFlag.lastTotal} right on this in a mock exam`
      : Number.isFinite(topFlag.lastAccuracyPct)
        ? `You got ${formatAccuracyPct(topFlag.lastAccuracyPct)} on this in a mock exam`
        : 'Flagged for review in a mock exam';

    return {
      kind: 'review_suggestion',
      isBrandNewLearner: false,
      label: 'Worth another look',
      headline: flagTopicTitle,
      description,
      ctaLabel: 'Review topic',
      ctaHref: topFlag.topicHref,
      lessonId: null,
      topicId: topFlag.topicId,
      attemptId: null,
      taskStatementId: topFlag.taskStatementId,
      secondaryActions: [],
    };
  }

  const completedCount = orderedLessons.filter(
    (entry) => entry.lesson.status === 'completed'
  ).length;

  const allTopicTests = studyOrderedTopics.flatMap(({ topic }) => {
    const sortedTests = [...topic.topicTests].sort(compareTopicTestsForDisplay);
    return sortedTests.map((test, idx) => ({
      topic,
      topicId: topic.topicId,
      topicTitle: sanitizeHumanTitle(topic.title, '', { forbiddenIds: [topic.topicId] }),
      topicMastered: topic.mastery?.band === 'mastered',
      testNumber: idx + 1,
      totalTestsInTopic: sortedTests.length,
      test,
    }));
  });

  // Priority 4 (Issue #112): Due Topic Test — first untaken Topic Test in study order
  // whose preceding Lessons in its Topic are completed (either a mid-topic test anchored via
  // `afterLessonId` or an end-of-topic test after all Lessons in the Topic are completed).
  let firstDueTopicTest: (typeof allTopicTests)[number] | null = null;
  for (const { topic } of studyOrderedTopics) {
    if (topic.topicTests.length === 0) continue;
    const sortedTests = [...topic.topicTests].sort(compareTopicTestsForDisplay);
    const testNumberByFormId = new Map(sortedTests.map((t, idx) => [t.formId, idx + 1]));
    const sequence = buildTopicContentSequence(topic.lessons, sortedTests);
    let precedingLessonCount = 0;
    let allPrecedingLessonsCompleted = true;

    for (const entry of sequence) {
      if (entry.kind === 'lesson') {
        precedingLessonCount += 1;
        if (entry.lesson.status !== 'completed') {
          allPrecedingLessonsCompleted = false;
        }
      } else if (
        !isTopicTestTaken(entry.test) &&
        precedingLessonCount > 0 &&
        allPrecedingLessonsCompleted
      ) {
        firstDueTopicTest = {
          topic,
          topicId: topic.topicId,
          topicTitle: sanitizeHumanTitle(topic.title, '', { forbiddenIds: [topic.topicId] }),
          topicMastered: topic.mastery?.band === 'mastered',
          testNumber: testNumberByFormId.get(entry.test.formId) ?? 1,
          totalTestsInTopic: sortedTests.length,
          test: entry.test,
        };
        break;
      }
    }
    if (firstDueTopicTest) break;
  }

  if (firstDueTopicTest) {
    const globalTestName = formatTopicTestName({
      scope: 'global',
      topicTitle: firstDueTopicTest.topicTitle || null,
      formRole: firstDueTopicTest.test.formRole,
      testNumber: firstDueTopicTest.testNumber,
      totalTestsInTopic: firstDueTopicTest.totalTestsInTopic,
    });
    const allLessonsFinished = totalLessons > 0 && completedCount === totalLessons;
    if (allLessonsFinished) {
      const description =
        totalLessons === 1
          ? "You've finished the lesson"
          : `You've finished all ${totalLessons} lessons`;
      return {
        kind: 'all_lessons_completed',
        isBrandNewLearner: false,
        label: 'Next',
        headline: globalTestName,
        description,
        ctaLabel: 'Open topic test',
        ctaHref: firstDueTopicTest.test.href,
        lessonId: null,
        topicId: firstDueTopicTest.topicId,
        attemptId: null,
        formId: firstDueTopicTest.test.formId,
        secondaryActions: [],
      };
    }

    const description =
      firstDueTopicTest.test.formRole === 'mid_topic'
        ? 'Check what stuck before the next lesson'
        : firstDueTopicTest.topic.totalLessons === 1
          ? "You've finished the lesson in this topic"
          : "You've finished the lessons in this topic";
    return {
      kind: 'take_topic_test',
      isBrandNewLearner: false,
      label: 'Next',
      headline: globalTestName,
      description,
      ctaLabel: 'Open topic test',
      ctaHref: firstDueTopicTest.test.href,
      lessonId: null,
      topicId: firstDueTopicTest.topicId,
      attemptId: null,
      formId: firstDueTopicTest.test.formId,
      secondaryActions: [],
    };
  }

  // Mock Exam gate (Issue #112 / #208): once every Lesson is completed and every Topic Test
  // has been taken, or when every Exam Domain of this exam is Mastered, suggest the next
  // untouched published Mock Exam — and after all published Mock Exams, polish weakest Topic.
  const expectedDomainCount =
    input.contractDomainCount !== undefined
      ? input.contractDomainCount
      : (fallbackContract?.examDomains.length ?? examDomains.length);
  const allDomainsMastered =
    expectedDomainCount > 0 &&
    examDomains.length >= expectedDomainCount &&
    examDomains.every((d) => d.mastery?.band === 'mastered');
  const allTopicTestsTaken =
    allTopicTests.length > 0 && allTopicTests.every((entry) => isTopicTestTaken(entry.test));

  const untouchedMocks = publishedMocks.filter((m) => m.firstAttemptScore === null);
  const allMocksCompleted =
    publishedMocks.length > 0 && untouchedMocks.length === 0;

  const mockScenarioAnalysis = analyzeMockExamScenarios({
    mocks: publishedMocks.map((m) => ({
      formId: m.formId,
      stableFormId: m.stableFormId,
      displayOrder: m.displayOrder,
      isSubmitted: m.firstAttemptScore !== null,
      scenarios: m.scenarios,
      mock: m,
    })),
    practicedScenarioArchetypes,
    hasSubmittedAnyMock: hasAnyMockResults,
  });

  const fallbackMockQuestionCount =
    input.fallbackMockQuestionCount ??
    fallbackContract?.mockShape.questionsPerMock ??
    60;
  const fallbackMockTimeLimitMinutes =
    input.fallbackMockTimeLimitMinutes ??
    fallbackContract?.mockShape.timeLimitMinutes ??
    120;

  const buildMockExamAction = (): CourseHomePrimaryActionDTO => {
    // Priority 6: Next untouched published Mock Exam, preferring the unsubmitted mock
    // with the most unpracticed scenarios (tie-broken by first in order, Issue #189).
    const nextMock = mockScenarioAnalysis.suggestedMock?.mock ?? untouchedMocks[0] ?? null;
    if (nextMock) {
      const nextMockTitle = formatMockExamName({
        displayOrder: nextMock.displayOrder,
        stableFormId: nextMock.stableFormId,
        formId: nextMock.formId,
        rawTitle: nextMock.title,
      });
      const questionCount =
        nextMock.itemCount > 0 ? nextMock.itemCount : fallbackMockQuestionCount;
      const minutes =
        nextMock.timeLimitSeconds > 0
          ? Math.round(nextMock.timeLimitSeconds / 60)
          : fallbackMockTimeLimitMinutes;
      return {
        kind: 'take_mock_exam',
        isBrandNewLearner: false,
        label: "You're ready",
        headline: nextMockTitle,
        description: `${questionCount} questions in ${minutes} minutes`,
        ctaLabel: 'Open mock exam',
        ctaHref: nextMock.href,
        lessonId: null,
        topicId: null,
        attemptId: null,
        mockFormId: nextMock.formId,
        secondaryActions: [],
      };
    }

    // Priority 7: Weakest Topic after all published Mock Exams
    return buildPostMocksPolishAction(examDomains, publishedMocks, topicStudyOrder, {
      examCode: effectiveExamCode,
      showExamParam,
    });
  };

  // Mastering every Exam Domain skips any Lessons left.
  if (allDomainsMastered) return buildMockExamAction();

  const hasAnyMasteryEvidence = examDomains.some((d) =>
    d.topics.some((t) => t.mastery && t.mastery.coveredSlots > 0)
  );
  const hasAnyTakenTopicTest =
    completedTopicTestFormIds.size > 0 || allTopicTests.some((entry) => Boolean(entry.test.completed));

  // Priority 5a: brand-new learner with zero completed Lessons, zero taken Topic Tests,
  // zero Mastery evidence & zero Mock results in this exam
  if (
    completedCount === 0 &&
    !hasAnyTakenTopicTest &&
    !hasAnyMasteryEvidence &&
    !hasAnyMockResults
  ) {
    const starter = findStarterLesson(orderedLessons, effectiveExamCode, topicStudyOrder);
    if (!starter) {
      return {
        kind: 'start_lesson',
        isBrandNewLearner: true,
        label: 'Start here',
        headline: 'Your course',
        description: 'Lessons will appear here once published',
        ctaLabel: 'Open course',
        ctaHref: courseHomeHref({ exam: effectiveExamCode, showExamParam }),
        lessonId: null,
        topicId: null,
        attemptId: null,
        secondaryActions: [],
      };
    }
    const starterTitle = sanitizeHumanTitle(starter.lesson.title, 'First lesson', {
      forbiddenIds: [starter.lesson.lessonId],
    });
    if (starter.lesson.status === 'in_progress') {
      return {
        kind: 'next_lesson',
        isBrandNewLearner: false,
        label: 'Next lesson',
        headline: starterTitle,
        description: `Lesson ${starter.globalIndex} of ${totalLessons} · ${starter.topicTitle}`,
        ctaLabel: 'Continue lesson',
        ctaHref: starter.lesson.href,
        lessonId: starter.lesson.lessonId,
        topicId: starter.topicId,
        attemptId: null,
        secondaryActions: [],
      };
    }
    return {
      kind: 'start_lesson',
      isBrandNewLearner: true,
      label: 'Start here',
      headline: starterTitle,
      description: `Lesson ${starter.globalIndex} of ${totalLessons} · ${starter.topicTitle}`,
      ctaLabel: 'Start lesson',
      ctaHref: starter.lesson.href,
      lessonId: starter.lesson.lessonId,
      topicId: starter.topicId,
      attemptId: null,
      secondaryActions: [],
    };
  }

  // Priority 5b: next incomplete Lesson (preferring unmastered Topics first)
  const firstIncompleteUnmastered =
    orderedLessons.find((entry) => entry.lesson.status !== 'completed' && !entry.topicMastered) ??
    orderedLessons.find((entry) => entry.lesson.status !== 'completed') ??
    null;

  if (firstIncompleteUnmastered) {
    const nextTitle = sanitizeHumanTitle(
      firstIncompleteUnmastered.lesson.title,
      'Next lesson',
      { forbiddenIds: [firstIncompleteUnmastered.lesson.lessonId] }
    );
    const startedElsewhere = firstIncompleteUnmastered.lesson.status === 'in_progress';
    return {
      kind: 'next_lesson',
      isBrandNewLearner: false,
      label: 'Next lesson',
      headline: nextTitle,
      description: `Lesson ${firstIncompleteUnmastered.globalIndex} of ${totalLessons} · ${firstIncompleteUnmastered.topicTitle}`,
      ctaLabel: startedElsewhere ? 'Continue lesson' : 'Start lesson',
      ctaHref: firstIncompleteUnmastered.lesson.href,
      lessonId: firstIncompleteUnmastered.lesson.lessonId,
      topicId: firstIncompleteUnmastered.topicId,
      attemptId: null,
      secondaryActions: [],
    };
  }

  // Priority 6 / 7: every Lesson and every Topic Test is done
  if (allTopicTestsTaken) return buildMockExamAction();

  // If all active Lessons are completed AND all published Mock Exams have first attempts, run Priority 7
  if (allMocksCompleted) {
    return buildPostMocksPolishAction(examDomains, publishedMocks, topicStudyOrder, {
      examCode: effectiveExamCode,
      showExamParam,
    });
  }

  // All active Lessons completed while at least one Topic Test remains untaken
  // (for example on a Topic with 0 Lessons).
  const nextUntakenTopicTest =
    allTopicTests.find((entry) => !isTopicTestTaken(entry.test) && !entry.topicMastered) ??
    allTopicTests.find((entry) => !isTopicTestTaken(entry.test)) ??
    null;

  if (nextUntakenTopicTest) {
    const globalTestName = formatTopicTestName({
      scope: 'global',
      topicTitle: nextUntakenTopicTest.topicTitle || null,
      formRole: nextUntakenTopicTest.test.formRole,
      testNumber: nextUntakenTopicTest.testNumber,
      totalTestsInTopic: nextUntakenTopicTest.totalTestsInTopic,
    });
    const description =
      totalLessons === 1
        ? "You've finished the lesson"
        : totalLessons > 1
          ? `You've finished all ${totalLessons} lessons`
          : 'Ready for your next topic test';
    return {
      kind: 'all_lessons_completed',
      isBrandNewLearner: false,
      label: 'Next',
      headline: globalTestName,
      description,
      ctaLabel: 'Open topic test',
      ctaHref: nextUntakenTopicTest.test.href,
      lessonId: null,
      topicId: nextUntakenTopicTest.topicId,
      attemptId: null,
      formId: nextUntakenTopicTest.test.formId,
      secondaryActions: [],
    };
  }

  // Fallback only when no Topic Tests exist in the active release
  const firstUnmasteredTopic =
    studyOrderedTopics.find(({ topic }) => topic.mastery?.band !== 'mastered')?.topic ?? null;
  if (firstUnmasteredTopic) {
    const topicTitle = sanitizeHumanTitle(firstUnmasteredTopic.title, 'Topic', {
      forbiddenIds: [firstUnmasteredTopic.topicId],
    });
    return {
      kind: 'all_lessons_completed',
      isBrandNewLearner: false,
      label: 'Worth another look',
      headline: topicTitle,
      description:
        totalLessons === 1
          ? "You've finished the lesson"
          : totalLessons > 1
            ? `You've finished all ${totalLessons} lessons`
            : 'Pick any topic to review',
      ctaLabel: 'Review topic',
      ctaHref: firstUnmasteredTopic.href,
      lessonId: null,
      topicId: firstUnmasteredTopic.topicId,
      attemptId: null,
      secondaryActions: [],
    };
  }

  const firstLesson = orderedLessons[0] ?? null;
  if (firstLesson) {
    return {
      kind: 'all_lessons_completed',
      isBrandNewLearner: false,
      label: 'Worth another look',
      headline: sanitizeHumanTitle(firstLesson.lesson.title, 'Previous lesson', {
        forbiddenIds: [firstLesson.lesson.lessonId],
      }),
      description:
        totalLessons === 1
          ? "You've finished the lesson"
          : `You've finished all ${totalLessons} lessons`,
      ctaLabel: 'Review lesson',
      ctaHref: firstLesson.lesson.href,
      lessonId: firstLesson.lesson.lessonId,
      topicId: firstLesson.topicId,
      attemptId: null,
      secondaryActions: [],
    };
  }

  return {
    kind: 'all_lessons_completed',
    isBrandNewLearner: false,
    label: 'Next',
    headline: 'Your course',
    description: 'Open the course to see what is available',
    ctaLabel: 'Open course',
    ctaHref: courseHomeHref({ exam: effectiveExamCode, showExamParam }),
    lessonId: null,
    topicId: null,
    attemptId: null,
    secondaryActions: [],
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

export function buildLessonOrderByIdFromOutline(
  outline: CourseOutlineDTO | null,
  topicStudyOrder?: readonly string[] | null
): Map<string, number> {
  const map = new Map<string, number>();
  const ordered = collectOrderedCourseLessons(
    outline?.examDomains ?? [],
    topicStudyOrder
  );
  for (const entry of ordered) {
    map.set(entry.lesson.lessonId, entry.globalIndex - 1);
  }
  return map;
}

async function loadMostMissedStepByAttemptId(
  db: DbQueryable,
  attempts: ReadonlyArray<{ attemptId: string; pinnedContentReleaseId: string }>,
  activeContentReleaseId: string | null | undefined,
  lessonOrderById?: ReadonlyMap<string, number>,
  stepLinkOptions?: {
    exam?: ExamCode;
    showExamParam?: boolean;
    isCourseOpen?: boolean;
    sharedLessonIds?: ReadonlySet<string> | null;
  }
): Promise<Map<string, ResultsTeachingStepDTO | null>> {
  const result = new Map<string, ResultsTeachingStepDTO | null>();
  if (attempts.length === 0) return result;

  const uniqueAttempts = new Map<string, string>();
  for (const att of attempts) {
    if (att.attemptId && att.pinnedContentReleaseId) {
      uniqueAttempts.set(att.attemptId, att.pinnedContentReleaseId);
    }
  }
  const attemptIds = [...uniqueAttempts.keys()];
  if (attemptIds.length === 0) return result;

  const res = await db.query<{
    attempt_id: string;
    pinned_content_release_id: string;
    item_position: number;
    raw_teaching_steps_json: unknown;
  }>(
    `SELECT
       aoi.attempt_id,
       a.pinned_content_release_id,
       aoi.item_position,
       COALESCE(to_jsonb(i) -> 'teaching_steps_json', '[]'::jsonb) AS raw_teaching_steps_json
     FROM attempt_outcome_items aoi
     JOIN attempts a ON a.id = aoi.attempt_id
     JOIN items i
       ON i.content_release_id = a.pinned_content_release_id
      AND i.item_id = aoi.item_id
    WHERE aoi.attempt_id = ANY($1::text[])
      AND NOT aoi.is_correct
    ORDER BY aoi.attempt_id ASC, aoi.item_position ASC`,
    [attemptIds]
  );

  const rowsByAttempt = new Map<
    string,
    {
      pinnedReleaseId: string;
      rows: Array<{ itemPosition: number; rawRefs: unknown }>;
    }
  >();
  const rawRefsByRelease = new Map<string, unknown[]>();
  for (const row of res.rows) {
    let bucket = rowsByAttempt.get(row.attempt_id);
    if (!bucket) {
      bucket = { pinnedReleaseId: row.pinned_content_release_id, rows: [] };
      rowsByAttempt.set(row.attempt_id, bucket);
    }
    bucket.rows.push({
      itemPosition: Number(row.item_position),
      rawRefs: row.raw_teaching_steps_json,
    });
    const relRefs = rawRefsByRelease.get(row.pinned_content_release_id) ?? [];
    relRefs.push(row.raw_teaching_steps_json);
    rawRefsByRelease.set(row.pinned_content_release_id, relRefs);
  }

  const resolverByRelease = new Map<string, (raw: unknown) => ResultsTeachingStepDTO[]>();
  for (const [pinnedReleaseId, rawRefs] of rawRefsByRelease.entries()) {
    const resolver = await loadTeachingStepResolver(db, {
      pinnedReleaseId,
      targetReleaseId: activeContentReleaseId ?? pinnedReleaseId,
      rawRefs,
      ...(stepLinkOptions?.exam !== undefined ? { exam: stepLinkOptions.exam } : {}),
      ...(stepLinkOptions?.showExamParam !== undefined
        ? { showExamParam: stepLinkOptions.showExamParam }
        : {}),
      ...(stepLinkOptions?.isCourseOpen !== undefined
        ? { isCourseOpen: stepLinkOptions.isCourseOpen }
        : {}),
      ...(stepLinkOptions?.sharedLessonIds !== undefined
        ? { sharedLessonIds: stepLinkOptions.sharedLessonIds }
        : {}),
    });
    resolverByRelease.set(pinnedReleaseId, resolver);
  }

  for (const [attemptId, bucket] of rowsByAttempt.entries()) {
    const resolve = resolverByRelease.get(bucket.pinnedReleaseId);
    if (!resolve) {
      result.set(attemptId, null);
      continue;
    }
    const wrongItems = bucket.rows.map((r) => ({
      isCorrect: false,
      itemPosition: r.itemPosition,
      teachingSteps: resolve(r.rawRefs),
    }));
    result.set(attemptId, selectMostMissedTeachingStep(wrongItems, lessonOrderById));
  }

  return result;
}

async function loadOpenedReviewStepsAfterTests(
  db: DbQueryable,
  learnerId: string,
  candidates: readonly Below80TopicTestStepCandidate[]
): Promise<Set<string>> {
  const openedFormIds = new Set<string>();
  if (candidates.length === 0) return openedFormIds;

  const lessonIds = [...new Set(candidates.map((c) => c.step.lessonId))];
  const minTestCompletedAtMs = candidates.reduce(
    (min, c) => Math.min(min, c.testCompletedAtMs),
    Number.POSITIVE_INFINITY
  );
  if (!Number.isFinite(minTestCompletedAtMs)) return openedFormIds;
  const windowStart = new Date(minTestCompletedAtMs - 1000);
  const canParallelize = isPoolInstance(db);

  const queryStepOpeners = () =>
    db.query<{
      lesson_id: string;
      message_text: string;
      created_at: Date | string;
    }>(
      `SELECT ts.lesson_id, m.message_text, m.created_at
         FROM messages m
         JOIN tutor_sessions ts ON ts.id = m.session_id
        WHERE ts.learner_id = $1
          AND ts.session_kind = 'lesson'
          AND ts.lesson_id = ANY($2::text[])
          AND m.role = 'assistant'
          AND m.turn_id IS NULL
          AND m.created_at >= $3`,
      [learnerId, lessonIds, windowStart]
    );

  const queryLessonSessions = () =>
    db.query<{
      lesson_id: string;
      lesson_view: string;
      current_beat_index: number | string;
      updated_at: Date | string;
    }>(
      `SELECT lesson_id, lesson_view, current_beat_index, updated_at
         FROM tutor_sessions
        WHERE learner_id = $1
          AND session_kind = 'lesson'
          AND lesson_id = ANY($2::text[])
          AND updated_at >= $3`,
      [learnerId, lessonIds, windowStart]
    );

  const queryFixRounds = () =>
    db.query<{ steps_json: unknown }>(
      `SELECT steps_json
         FROM fix_rounds
        WHERE learner_id = $1
          AND updated_at >= $2`,
      [learnerId, windowStart]
    );

  const [openersRes, sessionsRes, fixRoundsRes] = canParallelize
    ? await Promise.all([queryStepOpeners(), queryLessonSessions(), queryFixRounds()])
    : [await queryStepOpeners(), await queryLessonSessions(), await queryFixRounds()];

  const latestOpenedMsByBeatKey = new Map<string, number>();
  const recordBeatOpened = (lessonId: string, beatId: string, ms: number | null) => {
    if (!lessonId || !beatId || ms === null) return;
    const key = `${lessonId}::${beatId}`;
    const prev = latestOpenedMsByBeatKey.get(key);
    if (prev === undefined || ms > prev) {
      latestOpenedMsByBeatKey.set(key, ms);
    }
  };

  for (const row of openersRes.rows) {
    const ms = toEpochMs(row.created_at);
    if (ms === null || !row.message_text) continue;
    try {
      const parsed = JSON.parse(row.message_text) as UIMessage;
      const beatId = extractStepOpenerBeatId(parsed);
      if (beatId) {
        recordBeatOpened(row.lesson_id, beatId, ms);
      }
    } catch {
      // Ignore malformed transcript rows
    }
  }

  for (const row of fixRoundsRes.rows) {
    const rawSteps =
      typeof row.steps_json === 'string'
        ? (() => {
            try {
              return JSON.parse(row.steps_json) as unknown;
            } catch {
              return null;
            }
          })()
        : row.steps_json;
    if (!Array.isArray(rawSteps)) continue;
    for (const entry of rawSteps) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as {
        lessonId?: unknown;
        beatId?: unknown;
        reviewedAt?: unknown;
      };
      if (
        typeof rec.lessonId === 'string' &&
        typeof rec.beatId === 'string' &&
        typeof rec.reviewedAt === 'string'
      ) {
        recordBeatOpened(rec.lessonId, rec.beatId, toEpochMs(rec.reviewedAt));
      }
    }
  }

  const latestSessionStepMsByIndexKey = new Map<string, number>();
  for (const row of sessionsRes.rows) {
    if (row.lesson_view !== 'step') continue;
    const ms = toEpochMs(row.updated_at);
    const beatIndex = Number(row.current_beat_index);
    if (ms === null || !Number.isInteger(beatIndex) || beatIndex < 0) continue;
    const key = `${row.lesson_id}::idx:${beatIndex}`;
    const prev = latestSessionStepMsByIndexKey.get(key);
    if (prev === undefined || ms > prev) {
      latestSessionStepMsByIndexKey.set(key, ms);
    }
  }

  for (const candidate of candidates) {
    const beatKey = `${candidate.step.lessonId}::${candidate.step.beatId}`;
    const indexKey = `${candidate.step.lessonId}::idx:${candidate.step.beatIndex}`;
    const beatMs = latestOpenedMsByBeatKey.get(beatKey);
    const indexMs = latestSessionStepMsByIndexKey.get(indexKey);
    const openedAfter =
      (beatMs !== undefined && beatMs > candidate.testCompletedAtMs) ||
      (indexMs !== undefined && indexMs > candidate.testCompletedAtMs);
    if (openedAfter) {
      openedFormIds.add(candidate.formId);
      if (candidate.stableFormId) {
        openedFormIds.add(candidate.stableFormId);
      }
    }
  }

  return openedFormIds;
}

export function buildMergedExamDomains(
  outline: CourseOutlineDTO | null,
  progressByLessonId: ReadonlyMap<string, RawLearnerLessonProgressRow>,
  masterySnapshot: LearnerMasterySnapshot | null,
  openReviewFlags: readonly OpenReviewFlagDTO[],
  completedTopicTestFormIds: ReadonlySet<string>,
  latestTopicTestAccuracyByFormId: ReadonlyMap<string, number | null>,
  mostMissedStepByFormId: ReadonlyMap<string, ResultsTeachingStepDTO | null>,
  openedReviewStepFormIds: ReadonlySet<string> = new Set<string>(),
  options?: {
    examCode?: ExamCode;
    contract?: ExamContract | null;
    showExamParam?: boolean;
    sharedLessonIds?: ReadonlySet<string> | null;
    topicStudyOrder?: readonly string[] | null;
  }
): CourseHomeExamDomainDTO[] {
  const effectiveExamCode: ExamCode =
    options?.examCode ?? resolveExamCodeFromOutline(outline) ?? 'ccar-f';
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

  const mapDomainTopics = (
    domainId: string,
    live: CourseOutlineDTO['examDomains'][number] | undefined
  ): CourseHomeTopicSummaryDTO[] =>
    (live?.topics ?? []).map((topic) => {
      const lessons: CourseHomeTopicLessonSummaryDTO[] = topic.lessons.map((lesson) => {
        const row = progressByLessonId.get(lesson.lessonId);
        const status: LessonCompletionStatus = row?.status ?? 'not_started';
        const reviewMeta = resolveLessonQuizReviewMeta(lesson.lessonId, row, {
          exam: effectiveExamCode,
          showExamParam: options?.showExamParam,
          isSharedLesson: Boolean(options?.sharedLessonIds?.has(lesson.lessonId)),
        });
        return {
          lessonId: lesson.lessonId,
          title: sanitizeHumanTitle(lesson.title, 'Lesson', {
            learnerTitle: lesson.learnerTitle,
            forbiddenIds: [lesson.lessonId],
          }),
          slug: lesson.slug,
          displayOrder: lesson.displayOrder,
          isLab: lesson.isLab,
          status,
          ...(reviewMeta.quizNeedsReview ? { quizNeedsReview: true } : {}),
          href: reviewMeta.href,
          unlocked: true,
        };
      });

      const sortedTopicTests = [...topic.topicTests].sort(compareTopicTestsForDisplay);
      const totalTestsInTopic = sortedTopicTests.length;

      const topicTests: CourseHomeTopicTestSummaryDTO[] = sortedTopicTests.map((tt, idx) => {
        const isCompleted =
          completedTopicTestFormIds.has(tt.formId) ||
          completedTopicTestFormIds.has(tt.stableFormId);
        const latestAccuracyPct =
          latestTopicTestAccuracyByFormId.get(tt.formId) ??
          latestTopicTestAccuracyByFormId.get(tt.stableFormId) ??
          null;
        const mostMissedStep =
          mostMissedStepByFormId.get(tt.formId) ??
          mostMissedStepByFormId.get(tt.stableFormId) ??
          null;
        const mostMissedStepOpenedAfterTest =
          openedReviewStepFormIds.has(tt.formId) ||
          openedReviewStepFormIds.has(tt.stableFormId);
        return {
          formId: tt.formId,
          stableFormId: tt.stableFormId,
          title: formatTopicTestName({
            scope: 'topic',
            formRole: tt.formRole,
            testNumber: idx + 1,
            totalTestsInTopic,
          }),
          formRole: tt.formRole,
          afterLessonId: tt.afterLessonId ?? null,
          displayOrder: tt.displayOrder,
          itemCount: tt.itemCount,
          href: topicTestBriefingHref(topic.topicId, tt.formId),
          unlocked: true,
          completed: isCompleted,
          latestAccuracyPct,
          ...(mostMissedStep ? { mostMissedStep } : {}),
          ...(mostMissedStepOpenedAfterTest ? { mostMissedStepOpenedAfterTest: true } : {}),
        };
      });

      const completedLessons = lessons.filter((l) => l.status === 'completed').length;
      const inProgressLessons = lessons.filter((l) => l.status === 'in_progress').length;
      const totalLessons = lessons.length;
      const fallbackRequired = topicTests.reduce((sum, tt) => sum + tt.itemCount, 0);

      return {
        topicId: topic.topicId,
        domainId,
        title: sanitizeHumanTitle(topic.title, 'Topic', {
          learnerTitle: topic.learnerTitle,
          forbiddenIds: [topic.topicId],
        }),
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
        href: topicHref(topic.topicId),
        unlocked: true,
        mastery: toMasterySummary(masterySnapshot?.topicsById[topic.topicId], fallbackRequired),
        openReviewFlags: flagsByTopicId.get(topic.topicId) ?? [],
        lessons,
        topicTests,
      };
    });

  const merged: CourseHomeExamDomainDTO[] = [];

  const contract =
    options?.contract !== undefined
      ? options.contract
      : resolveExamContractForCourse(
          effectiveExamCode,
          outline?.course.examGuideVersion
        );
  const allowUnpublishedMastery =
    effectiveExamCode === 'ccar-f' || (contract?.plannedMocks?.length ?? 0) > 0;

  const orderedSpecs: ReadonlyArray<{
    domainId: string;
    code: string | null;
    title: string;
    plainLine: string | null;
    shortLabel: string | null;
    weightPercent: number;
    displayOrder: number;
    plannedTopicCount: number;
    taskStatementRange: string;
  }> =
    contract && contract.examDomains.length > 0
      ? [...contract.examDomains]
          .sort(
            (a, b) =>
              a.displayOrder - b.displayOrder ||
              a.domainId.localeCompare(b.domainId)
          )
          .map((d) => ({
            domainId: d.domainId,
            code: d.code?.trim() || null,
            title: d.title,
            plainLine: d.plainLabel.trim()
              ? d.plainLine?.trim() || d.plainLabel.trim()
              : null,
            shortLabel: d.shortLabel?.trim() || null,
            weightPercent: d.weightPercent,
            displayOrder: d.displayOrder,
            plannedTopicCount:
              typeof d.plannedTopicCount === 'number' && Number.isFinite(d.plannedTopicCount)
                ? d.plannedTopicCount
                : 0,
            taskStatementRange: d.taskStatementRange?.trim() || '',
          }))
      : [...(outline?.examDomains ?? [])]
          .sort(
            (a, b) =>
              a.displayOrder - b.displayOrder ||
              a.domainId.localeCompare(b.domainId)
          )
          .map((d) => ({
            domainId: d.domainId,
            code: null,
            title: d.title,
            plainLine: null,
            shortLabel: null,
            weightPercent: d.weightPercent,
            displayOrder: d.displayOrder,
            plannedTopicCount: 0,
            taskStatementRange: '',
          }));

  for (const spec of orderedSpecs) {
    const live = liveDomainsById.get(spec.domainId);
    const topics = mapDomainTopics(spec.domainId, live);
    const hasPublishedContent = topics.length > 0;
    const totalLessons = topics.reduce((sum, t) => sum + t.totalLessons, 0);
    const completedLessons = topics.reduce((sum, t) => sum + t.completedLessons, 0);
    const inProgressLessons = topics.reduce((sum, t) => sum + t.inProgressLessons, 0);
    const domainFallbackRequired = topics.reduce((sum, t) => sum + t.mastery.requiredSlots, 0);
    const domainOpenFlags = flagsByDomainId.get(spec.domainId) ?? [];

    const domainTitle = live?.title ?? spec.title;
    const displayOrder = live?.displayOrder ?? spec.displayOrder;
    const plainLine = spec.plainLine || domainTitle;

    merged.push({
      domainId: spec.domainId,
      code: spec.code ?? `D${displayOrder}`,
      title: domainTitle,
      plainLine,
      ...(spec.shortLabel ? { shortLabel: spec.shortLabel } : {}),
      weightPercent: live?.weightPercent ?? spec.weightPercent,
      displayOrder,
      taskStatementRange: spec.taskStatementRange,
      plannedTopicCount: spec.plannedTopicCount,
      hasPublishedContent,
      totalLessons,
      completedLessons,
      inProgressLessons,
      mastery:
        allowUnpublishedMastery || hasPublishedContent
          ? toMasterySummary(
              masterySnapshot?.domainsById[spec.domainId],
              domainFallbackRequired
            )
          : createNotStartedMastery(0),
      openReviewFlagCount: domainOpenFlags.length,
      openReviewFlags: domainOpenFlags,
      topics,
    });
  }

  const effectiveTopicStudyOrder =
    options?.topicStudyOrder ?? outline?.course.topicStudyOrder ?? null;
  const areaOrderedTopicIds = merged.flatMap((d) => d.topics.map((t) => t.topicId));
  if (
    areaOrderedTopicIds.length > 0 &&
    effectiveTopicStudyOrder &&
    effectiveTopicStudyOrder.length > 0
  ) {
    const studyOrdered = collectStudyOrderedTopics(merged, effectiveTopicStudyOrder);
    const studyOrderDiffers =
      studyOrdered.length === areaOrderedTopicIds.length &&
      studyOrdered.some((entry, idx) => entry.topic.topicId !== areaOrderedTopicIds[idx]);
    if (studyOrderDiffers) {
      const totalTopics = studyOrdered.length;
      const positionByTopicId = new Map<string, number>();
      studyOrdered.forEach((entry, idx) => {
        positionByTopicId.set(entry.topic.topicId, idx + 1);
      });
      for (const domain of merged) {
        for (const topic of domain.topics) {
          const pos = positionByTopicId.get(topic.topicId);
          if (pos !== undefined) {
            topic.studyPosition = pos;
            topic.studyTotal = totalTopics;
          }
        }
      }
    }
  }

  return merged;
}

export function buildMockExamSummaries(
  outline: CourseOutlineDTO | null,
  mockResultsByForm: {
    firstAttemptByStableFormId: ReadonlyMap<string, MockFirstAttemptSummaryDTO>;
    practiceCountByStableFormId: ReadonlyMap<string, number>;
  },
  activeAttempt: ActiveAttemptInput | null,
  options?: { examCode?: ExamCode; contract?: ExamContract | null }
): CourseHomeMockExamDTO[] {
  const effectiveExamCode: ExamCode =
    options?.examCode ?? resolveExamCodeFromOutline(outline) ?? 'ccar-f';
  const liveMocks = outline?.mockExams ?? [];
  const contract =
    options?.contract !== undefined
      ? options.contract
      : resolveExamContractForCourse(
          effectiveExamCode,
          outline?.course.examGuideVersion
        );
  const plannedMocks = contract?.plannedMocks ?? [];

  if (plannedMocks.length === 0) {
    const contractFallbackTimeLimitSeconds = contract
      ? contract.mockShape.timeLimitMinutes * 60
      : 7200;

    return liveMocks
      .filter((m) => m.itemCount > 0)
      .sort(
        (a, b) =>
          a.displayOrder - b.displayOrder ||
          a.stableFormId.localeCompare(b.stableFormId) ||
          a.formId.localeCompare(b.formId)
      )
      .map((m) => {
        const isActive =
          activeAttempt !== null &&
          activeAttempt.formKind === 'mock_exam' &&
          (activeAttempt.formId === m.formId ||
            activeAttempt.formId === m.stableFormId);
        const trimmedDescription = m.description?.trim() ?? '';
        const timeLimitSeconds =
          m.timeLimitSeconds > 0
            ? m.timeLimitSeconds
            : contractFallbackTimeLimitSeconds;
        return {
          formId: m.formId,
          stableFormId: m.stableFormId,
          title: formatMockExamName({
            displayOrder: m.displayOrder,
            stableFormId: m.stableFormId,
            formId: m.formId,
            rawTitle: m.title,
          }),
          timeLimitSeconds,
          scenarioCount: m.scenarioCount,
          itemCount: m.itemCount,
          scenarios: m.scenarios ?? [],
          displayOrder: m.displayOrder,
          description:
            trimmedDescription.length > 0
              ? trimmedDescription
              : NON_CCARF_DEFAULT_MOCK_DESCRIPTION,
          isPublished: true,
          href: mockBriefingHref(m.formId),
          unlocked: true,
          firstAttemptScore:
            mockResultsByForm.firstAttemptByStableFormId.get(m.stableFormId) ??
            mockResultsByForm.firstAttemptByStableFormId.get(m.formId) ??
            null,
          practiceCount:
            mockResultsByForm.practiceCountByStableFormId.get(m.stableFormId) ??
            mockResultsByForm.practiceCountByStableFormId.get(m.formId) ??
            0,
          isActiveAttempt: isActive,
          activeAttemptId: isActive ? activeAttempt.attemptId : null,
        };
      });
  }

  const liveByStableId = new Map(liveMocks.map((m) => [m.stableFormId, m]));
  const liveByFormId = new Map(liveMocks.map((m) => [m.formId, m]));
  const liveByDisplayOrder = new Map(liveMocks.map((m) => [m.displayOrder, m]));

  const plannedByStableId = new Map(plannedMocks.map((m) => [m.stableFormId, m]));
  const plannedByDisplayOrder = new Map(plannedMocks.map((m) => [m.displayOrder, m]));

  const enrich = (base: {
    formId: string;
    stableFormId: string;
    title: string;
    timeLimitSeconds: number;
    scenarioCount: number;
    itemCount: number;
    scenarios?: MockExamScenarioSummaryDTO[];
    displayOrder: number;
    description: string;
    isPublished: boolean;
  }): CourseHomeMockExamDTO => {
    const isActive =
      activeAttempt !== null &&
      activeAttempt.formKind === 'mock_exam' &&
      activeAttempt.formId === base.formId;
    const plannedMatch =
      plannedByStableId.get(base.stableFormId) ??
      plannedByDisplayOrder.get(base.displayOrder);
    return {
      ...base,
      title: formatMockExamName({
        displayOrder: base.displayOrder,
        stableFormId: base.stableFormId,
        formId: base.formId,
        rawTitle: base.title,
      }),
      description:
        plannedMatch?.description ??
        (base.description?.trim() || NON_CCARF_DEFAULT_MOCK_DESCRIPTION),
      href: mockBriefingHref(base.formId),
      unlocked: true,
      firstAttemptScore:
        mockResultsByForm.firstAttemptByStableFormId.get(base.stableFormId) ?? null,
      practiceCount:
        mockResultsByForm.practiceCountByStableFormId.get(base.stableFormId) ?? 0,
      isActiveAttempt: isActive,
      activeAttemptId: isActive ? activeAttempt.attemptId : null,
    };
  };

  if (liveMocks.length >= plannedMocks.length) {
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
          scenarios: m.scenarios ?? [],
          displayOrder: m.displayOrder,
          description: m.description,
          isPublished: true,
        })
      );
  }

  const usedLiveIds = new Set<string>();
  return plannedMocks.map((planned) => {
    const match =
      liveByStableId.get(planned.stableFormId) ??
      liveByFormId.get(planned.formId) ??
      liveByDisplayOrder.get(planned.displayOrder) ??
      (planned.displayOrder === 1 && liveMocks.length > 0 && !usedLiveIds.has(liveMocks[0].formId)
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
        scenarios: match.scenarios ?? [],
        displayOrder: planned.displayOrder,
        description: match.description,
        isPublished: match.itemCount > 0,
      });
    }

    return enrich({
      formId: planned.formId,
      stableFormId: planned.stableFormId,
      title: planned.title,
      timeLimitSeconds: planned.timeLimitSeconds,
      scenarioCount: planned.scenarioCount,
      itemCount: planned.itemCount,
      scenarios: [],
      displayOrder: planned.displayOrder,
      description: planned.description,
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
    calendarCtx?: ClientCalendarContext | null;
    releaseId?: string;
    examCode?: ExamCode;
    examGuideVersion?: string | null;
    topicStudyOrder?: readonly string[] | null;
    openExams?: readonly SharedLessonExamSlice[];
    viewer?: ExamViewer;
    requestedOpenExam?: boolean;
    includeExamParam?: boolean;
  }
): Promise<CourseHomeDTO> {
  // Always finalize overdue Mock Exams BEFORE reading attempts, mock_results, and review_flags!
  await ensureOverdueAttemptsFinalized(learnerId, db);

  // Pin ONE active content_release_id before fanning out so reads are release-consistent
  // and avoid redundant `active_release` queries.
  const canParallelize = isPoolInstance(db);
  const lookupExamCode: ExamCode = options?.examCode ?? 'ccar-f';
  let releaseId = options?.releaseId;
  let now: Date;
  let releaseMeta: Awaited<ReturnType<typeof loadCourseReleaseExamMeta>>;
  if (releaseId) {
    if (canParallelize) {
      [now, releaseMeta] = await Promise.all([
        resolveAuthoritativeTxNow(db),
        loadCourseReleaseExamMeta(db, releaseId),
      ]);
    } else {
      now = await resolveAuthoritativeTxNow(db);
      releaseMeta = await loadCourseReleaseExamMeta(db, releaseId);
    }
  } else {
    const [activePair, resolvedNow] = canParallelize
      ? await Promise.all([
          getActiveReleasePair(db, lookupExamCode),
          resolveAuthoritativeTxNow(db),
        ])
      : [
          await getActiveReleasePair(db, lookupExamCode),
          await resolveAuthoritativeTxNow(db),
        ];
    releaseId = activePair?.contentReleaseId;
    now = resolvedNow;
    releaseMeta = await loadCourseReleaseExamMeta(db, releaseId);
  }

  const initialExamCode: ExamCode =
    options?.examCode ?? releaseMeta?.examCode ?? 'ccar-f';
  const resolvedOpenExams =
    options?.openExams !== undefined
      ? options.openExams
      : options?.viewer !== undefined
        ? await loadOpenExams(options.viewer, db)
        : undefined;
  const includeExamParam =
    options?.includeExamParam ?? shouldShowExamParam(resolvedOpenExams?.length ?? 0);

  const queryProgress = () =>
    db.query<RawLearnerLessonProgressRow>(
      `SELECT lesson_id, status, current_beat_index, total_beats, completed_at, updated_at,
              (to_jsonb(lesson_progress) ->> 'last_worked_at') AS last_worked_at,
              COALESCE(to_jsonb(lesson_progress) -> 'worked_by_exam', '{}'::jsonb) AS worked_by_exam,
              (to_jsonb(lesson_progress) ->> 'last_quiz_correct_count')::int AS last_quiz_correct_count,
              (to_jsonb(lesson_progress) ->> 'last_quiz_total_count')::int AS last_quiz_total_count,
              COALESCE(to_jsonb(lesson_progress) ->> 'last_quiz_missed_beats_json', '[]') AS last_quiz_missed_beats_json
         FROM lesson_progress
        WHERE learner_id = $1
        ORDER BY updated_at DESC, lesson_id ASC`,
      [learnerId]
    );
  const queryActiveAttempt = () =>
    options?.activeAttempt !== undefined
      ? Promise.resolve(options.activeAttempt)
      : getActiveAssessmentAttempt(learnerId, db);
  const querySubmittedForms = (examCode: ExamCode) =>
    options?.completedTopicTestFormIds !== undefined
      ? Promise.resolve(null)
      : db.query<{
          attempt_id: string;
          pinned_content_release_id: string;
          form_id: string;
          stable_form_id: string | null;
          accuracy_pct: string | null;
          completed_at: Date | string | null;
        }>(
          `SELECT DISTINCT ON (COALESCE(af.stable_form_id, a.form_id))
                  a.id AS attempt_id,
                  a.pinned_content_release_id,
                  a.form_id,
                  af.stable_form_id,
                  ao.accuracy_pct::text AS accuracy_pct,
                  COALESCE(a.submitted_at, ao.graded_at) AS completed_at
             FROM attempts a
             JOIN content_releases cr ON cr.id = a.pinned_content_release_id
             LEFT JOIN assessment_forms af
               ON af.content_release_id = a.pinned_content_release_id
              AND af.form_id = a.form_id
             LEFT JOIN attempt_outcomes ao
               ON ao.attempt_id = a.id
            WHERE a.learner_id = $1
              AND cr.exam_id = $2
              AND a.form_kind = 'topic_test'
              AND a.status IN ('submitted', 'expired')
              AND NOT a.is_practice
            ORDER BY COALESCE(af.stable_form_id, a.form_id),
                     COALESCE(a.submitted_at, ao.graded_at) DESC NULLS LAST,
                     a.id DESC`,
          [learnerId, examCode]
        );
  const queryMastery = (examCode: ExamCode) =>
    computeLearnerMastery(db, learnerId, {
      ...(releaseId ? { contentReleaseId: releaseId } : {}),
      examId: examCode,
    });

  const queryRecallSummary = (examCode: ExamCode) =>
    getCourseHomeRecallSummary({
      learnerId,
      examId: examCode,
      contentReleaseId: releaseId ?? null,
      calendarCtx: options?.calendarCtx ?? null,
      ...(releaseId
        ? {
            addressExam: {
              examCode,
              releaseId,
              namespace: '',
            },
          }
        : {}),
      ...(resolvedOpenExams !== undefined ? { openExams: resolvedOpenExams } : {}),
      ...(options?.viewer !== undefined ? { viewer: options.viewer } : {}),
      now,
      db,
    });

  let [
    outline,
    progressRes,
    liveActiveAttempt,
    masterySnapshot,
    openReviewFlags,
    mockResultsSummary,
    activeFixRound,
    recallSummary,
  ] = canParallelize
    ? await Promise.all([
        releaseId ? getCourseOutline(db, releaseId, initialExamCode) : Promise.resolve(null),
        queryProgress(),
        queryActiveAttempt(),
        queryMastery(initialExamCode),
        getOpenReviewFlagsForLearner(db, learnerId, releaseId ?? null, initialExamCode),
        getLearnerMockResultsByForm(db, learnerId, initialExamCode),
        getActiveFixRoundForLearner(db, learnerId, initialExamCode, { includeExamParam }),
        queryRecallSummary(initialExamCode),
      ])
    : [
        releaseId ? await getCourseOutline(db, releaseId, initialExamCode) : null,
        await queryProgress(),
        await queryActiveAttempt(),
        await queryMastery(initialExamCode),
        await getOpenReviewFlagsForLearner(
          db,
          learnerId,
          releaseId ?? null,
          initialExamCode
        ),
        await getLearnerMockResultsByForm(db, learnerId, initialExamCode),
        await getActiveFixRoundForLearner(db, learnerId, initialExamCode, {
          includeExamParam,
        }),
        await queryRecallSummary(initialExamCode),
      ];

  const effectiveExamCode: ExamCode =
    options?.examCode ??
    releaseMeta?.examCode ??
    resolveExamCodeFromOutline(outline) ??
    'ccar-f';
  if (effectiveExamCode !== initialExamCode) {
    [
      masterySnapshot,
      openReviewFlags,
      mockResultsSummary,
      activeFixRound,
      recallSummary,
    ] = canParallelize
      ? await Promise.all([
          queryMastery(effectiveExamCode),
          getOpenReviewFlagsForLearner(db, learnerId, releaseId ?? null, effectiveExamCode),
          getLearnerMockResultsByForm(db, learnerId, effectiveExamCode),
          getActiveFixRoundForLearner(db, learnerId, effectiveExamCode, { includeExamParam }),
          queryRecallSummary(effectiveExamCode),
        ])
      : [
          await queryMastery(effectiveExamCode),
          await getOpenReviewFlagsForLearner(
            db,
            learnerId,
            releaseId ?? null,
            effectiveExamCode
          ),
          await getLearnerMockResultsByForm(db, learnerId, effectiveExamCode),
          await getActiveFixRoundForLearner(db, learnerId, effectiveExamCode, {
            includeExamParam,
          }),
          await queryRecallSummary(effectiveExamCode),
        ];
  }
  const effectiveGuideVersion =
    options?.examGuideVersion ??
    releaseMeta?.examGuideVersion ??
    outline?.course.examGuideVersion ??
    null;
  const contract = resolveExamContractForCourse(
    effectiveExamCode,
    effectiveGuideVersion
  );
  const topicStudyOrder =
    options?.topicStudyOrder !== undefined
      ? options.topicStudyOrder
      : (releaseMeta?.topicStudyOrder ?? null);

  const sharedLessonIds =
    includeExamParam && resolvedOpenExams && resolvedOpenExams.length >= 2
      ? await loadSharedLessonIdsForExam(db, effectiveExamCode, resolvedOpenExams)
      : new Set<string>();

  // Run AFTER computeLearnerMastery completes so any legacy pre-0007 submitted Topic Tests
  // are backfilled into attempt_outcomes before reading ao.accuracy_pct (matching
  // getTopicDetailForLearner).
  const submittedFormsRes = await querySubmittedForms(effectiveExamCode);

  let completedTopicTestFormIds: ReadonlySet<string>;
  let latestTopicTestAccuracyByFormId = new Map<string, number | null>();
  let mostMissedStepByFormId = new Map<string, ResultsTeachingStepDTO | null>();
  let openedReviewStepFormIds = new Set<string>();
  if (options?.completedTopicTestFormIds) {
    completedTopicTestFormIds = options.completedTopicTestFormIds;
  } else {
    const summary = await summarizeSubmittedTopicTests(
      db,
      submittedFormsRes?.rows ?? [],
      releaseId ?? outline?.contentReleaseId,
      outline,
      topicStudyOrder,
      {
        exam: effectiveExamCode,
        showExamParam: includeExamParam,
        isCourseOpen: true,
        sharedLessonIds,
      }
    );
    completedTopicTestFormIds = summary.completedTopicTestFormIds;
    latestTopicTestAccuracyByFormId = summary.latestTopicTestAccuracyByFormId;
    mostMissedStepByFormId = summary.mostMissedStepByFormId;
    openedReviewStepFormIds = await loadOpenedReviewStepsAfterTests(
      db,
      learnerId,
      summary.below80ReviewCandidates
    );
  }

  const progressByLessonId = new Map<string, RawLearnerLessonProgressRow>();
  for (const row of progressRes.rows) {
    progressByLessonId.set(row.lesson_id, row);
  }

  const examDomains = buildMergedExamDomains(
    outline,
    progressByLessonId,
    masterySnapshot,
    openReviewFlags,
    completedTopicTestFormIds,
    latestTopicTestAccuracyByFormId,
    mostMissedStepByFormId,
    openedReviewStepFormIds,
    {
      examCode: effectiveExamCode,
      contract,
      showExamParam: includeExamParam,
      sharedLessonIds,
      topicStudyOrder,
    }
  );
  const mockExams = buildMockExamSummaries(
    outline,
    mockResultsSummary,
    liveActiveAttempt ?? null,
    { examCode: effectiveExamCode, contract }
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

  const inProgressLessonsByRecency: InProgressLessonRecencyEntry[] =
    effectiveExamCode === 'ccar-f'
      ? progressRes.rows
          .flatMap((row) => {
            if (row.status !== 'in_progress' || !lessonMetaById.has(row.lesson_id)) {
              return [];
            }
            const lastWorkedAt = toIsoString(row.last_worked_at);
            const workedByExam = parseWorkedByExam(row.worked_by_exam);
            const legacyCcarFWorkedAt = workedByExam['ccar-f'] ?? null;
            if (!lastWorkedAt && !legacyCcarFWorkedAt) {
              return [];
            }
            const meta = lessonMetaById.get(row.lesson_id)!;
            return [
              {
                lessonId: row.lesson_id,
                topicId: meta.topicId,
                title: meta.title,
                updatedAt:
                  legacyCcarFWorkedAt ??
                  toIsoString(row.updated_at) ??
                  new Date(0).toISOString(),
                lastWorkedAt,
                legacyCcarFWorkedAt,
              },
            ];
          })
          .sort((a, b) => {
            const aHasLast = Boolean(a.lastWorkedAt);
            const bHasLast = Boolean(b.lastWorkedAt);
            if (aHasLast !== bHasLast) return aHasLast ? -1 : 1;
            if (aHasLast && bHasLast) {
              const wCmp = compareIsoTimestampsDesc(a.lastWorkedAt, b.lastWorkedAt);
              if (wCmp !== 0) return wCmp;
            }
            const legacyCmp = compareIsoTimestampsDesc(
              a.legacyCcarFWorkedAt,
              b.legacyCcarFWorkedAt
            );
            if (legacyCmp !== 0) return legacyCmp;
            return a.lessonId.localeCompare(b.lessonId);
          })
          .map(({ legacyCcarFWorkedAt: _ignored, ...entry }) => entry)
      : progressRes.rows
          .flatMap((row) => {
            if (row.status !== 'in_progress' || !lessonMetaById.has(row.lesson_id)) {
              return [];
            }
            const workedByExam = parseWorkedByExam(row.worked_by_exam);
            const examWorkedAt = workedByExam[effectiveExamCode] ?? null;
            if (!examWorkedAt) {
              return [];
            }
            const meta = lessonMetaById.get(row.lesson_id)!;
            return [
              {
                lessonId: row.lesson_id,
                topicId: meta.topicId,
                title: meta.title,
                updatedAt: examWorkedAt,
                lastWorkedAt: examWorkedAt,
              },
            ];
          })
          .sort((a, b) => {
            const cmp = compareIsoTimestampsDesc(a.lastWorkedAt, b.lastWorkedAt);
            if (cmp !== 0) return cmp;
            return a.lessonId.localeCompare(b.lessonId);
          });

  const todayLocalDate = resolveLocalCalendarDate(now, options?.calendarCtx ?? null);

  const primaryAction = resolveCourseHomePrimaryAction({
    examDomains,
    mockExams,
    inProgressLessonsByRecency,
    activeAttempt: liveActiveAttempt ?? null,
    activeFixRound,
    recallSummary,
    todayLocalDate,
    calendarCtx: options?.calendarCtx ?? null,
    completedTopicTestFormIds,
    openReviewFlags,
    hasAnyMockResults: mockResultsSummary.hasAnyMockResult,
    practicedScenarioArchetypes: mockResultsSummary.practicedScenarioArchetypes,
    examCode: effectiveExamCode,
    showExamParam: includeExamParam,
    sharedLessonIds,
    ...(resolvedOpenExams !== undefined ? { openExamCount: resolvedOpenExams.length } : {}),
    ...(options?.requestedOpenExam !== undefined
      ? { requestedOpenExam: options.requestedOpenExam }
      : {}),
    topicStudyOrder,
    contractDomainCount: contract?.examDomains.length ?? examDomains.length,
    fallbackMockQuestionCount: contract?.mockShape.questionsPerMock ?? 60,
    fallbackMockTimeLimitMinutes: contract?.mockShape.timeLimitMinutes ?? 120,
  });

  const publishedTopics = examDomains.reduce((sum, d) => sum + d.topics.length, 0);
  const publishedLessons = examDomains.reduce((sum, d) => sum + d.totalLessons, 0);
  const completedLessons = examDomains.reduce((sum, d) => sum + d.completedLessons, 0);
  const inProgressLessons = examDomains.reduce((sum, d) => sum + d.inProgressLessons, 0);

  const formattedActiveAttemptTitle = liveActiveAttempt
    ? formatActiveAttemptPlainTitle(liveActiveAttempt, { examDomains, mockExams })
    : null;
  const resolvedActiveAttemptTopicId = liveActiveAttempt
    ? resolveActiveAttemptTopicId(liveActiveAttempt, examDomains)
    : null;

  const fullActiveAttempt: ActiveAssessmentAttemptSummary | null =
    liveActiveAttempt && 'resumeUrl' in liveActiveAttempt
      ? {
          ...(liveActiveAttempt as ActiveAssessmentAttemptSummary),
          topicId: resolvedActiveAttemptTopicId,
          title: formattedActiveAttemptTitle ?? liveActiveAttempt.title,
        }
      : liveActiveAttempt
        ? {
            attemptId: liveActiveAttempt.attemptId,
            formId: liveActiveAttempt.formId,
            formKind: liveActiveAttempt.formKind,
            topicId: resolvedActiveAttemptTopicId,
            ...(liveActiveAttempt.examId
              ? { examId: liveActiveAttempt.examId as ExamCode }
              : {}),
            ...(liveActiveAttempt.examShortName
              ? { examShortName: liveActiveAttempt.examShortName }
              : {}),
            title: formattedActiveAttemptTitle ?? liveActiveAttempt.title,
            resumeUrl: attemptHref(liveActiveAttempt.attemptId),
            startedAt: now.toISOString(),
            expiresAt: liveActiveAttempt.expiresAt ?? null,
            remainingSeconds: liveActiveAttempt.remainingSeconds ?? null,
          }
        : null;

  const fallbackCourse = (() => {
    const guideVersion = effectiveGuideVersion ?? contract?.guideVersion ?? '1.0';
    const courseExamCode = effectiveExamCode.toUpperCase();
    const courseTitle = contract
      ? `${contract.fullName} (${contract.blueprintLabel})`
      : courseExamCode;
    return {
      courseId: `${effectiveExamCode}-v${guideVersion}`,
      title: courseTitle,
      examCode: courseExamCode,
      examGuideVersion: guideVersion,
      summary:
        contract?.courseSummary?.trim() ||
        (contract
          ? `Interactive preparation course for ${contract.fullName}.`
          : `Interactive preparation course for ${courseExamCode}.`),
    };
  })();

  const dto: CourseHomeDTO = {
    learnerId,
    contentReleaseId: releaseId ?? outline?.contentReleaseId ?? null,
    serverNow: now.toISOString(),
    activeAttempt: fullActiveAttempt,
    course: {
      courseId: outline?.course.courseId ?? fallbackCourse.courseId,
      title: outline?.course.title ?? fallbackCourse.title,
      ...(contract?.shortName ? { shortName: contract.shortName } : {}),
      examCode: outline?.course.examCode ?? fallbackCourse.examCode,
      examGuideVersion:
        outline?.course.examGuideVersion ?? fallbackCourse.examGuideVersion,
      summary: outline?.course.summary?.trim()
        ? outline.course.summary
        : fallbackCourse.summary,
      ...(contract
        ? {
            questionsPerMock: contract.mockShape.questionsPerMock,
            timeLimitMinutes: contract.mockShape.timeLimitMinutes,
            contractMockCount: contract.mockShape.mockExams,
          }
        : {}),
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

export interface ResolveTopicDetailPrimaryActionInput {
  topicId: string;
  lessons: readonly Pick<
    TopicDetailLessonDTO,
    'lessonId' | 'status' | 'updatedAt' | 'href'
  >[];
  topicTests: readonly Pick<
    TopicDetailTopicTestDTO,
    | 'formId'
    | 'stableFormId'
    | 'formRole'
    | 'afterLessonId'
    | 'displayOrder'
    | 'href'
    | 'completed'
    | 'latestAccuracyPct'
    | 'hasUncoveredSlots'
    | 'mostMissedStep'
  >[];
  mastery: Pick<MasterySummaryDTO, 'band'>;
  activeAttempt?: ActiveAssessmentAttemptSummary | null;
  examCode?: ExamCode;
  openExamCount?: number;
  showExamParam?: boolean;
}

/**
 * Pure button cascade for the single main action on a Topic page (#83 + #112):
 * 0. Active unassisted attempt -> Resume topic test / Resume mock exam
 * 1. A Lesson in this Topic is in_progress -> Continue lesson
 * 2. Walk the Topic's interleaved sequence (Lessons with any mid-topic test anchored via
 *    `afterLessonId` right after that Lesson, followed by unanchored end-of-topic tests):
 *    - First incomplete Lesson -> Start lesson
 *    - First untaken Topic Test in its sequence position -> Open topic test
 * 3. Every Lesson and Topic Test has been taken and Topic is not Mastered -> Retake topic test
 * 4. Topic is Mastered (and all lessons & tests done) -> Back to the course
 */
export function resolveTopicDetailPrimaryAction(
  input: ResolveTopicDetailPrimaryActionInput
): TopicDetailPrimaryActionDTO {
  const { topicId, lessons, topicTests, mastery, activeAttempt = null } = input;

  if (activeAttempt) {
    const isActiveForThisTopic =
      activeAttempt.formKind === 'topic_test' &&
      (activeAttempt.topicId === topicId ||
        topicTests.some(
          (tt) =>
            tt.formId === activeAttempt.formId ||
            tt.stableFormId === activeAttempt.formId
        ));
    return {
      kind: 'resume_attempt',
      ctaLabel: formatCrossExamResumeButtonLabel({
        activeAttempt,
        targetExamCode: input.examCode ?? 'ccar-f',
        openCourseCount: input.openExamCount ?? 1,
      }),
      ctaHref:
        activeAttempt.resumeUrl ||
        attemptHref(activeAttempt.attemptId),
      description:
        activeAttempt.formKind === 'mock_exam'
          ? 'Finish your mock exam to return to this topic.'
          : 'Finish it to get the Tutor back.',
      lessonId: null,
      formId: isActiveForThisTopic ? activeAttempt.formId : null,
      attemptId: activeAttempt.attemptId,
    };
  }

  const mostRecentInProgress = [...lessons]
    .filter((l) => l.status === 'in_progress')
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0];
  if (mostRecentInProgress) {
    return {
      kind: 'continue_lesson',
      ctaLabel: 'Continue lesson',
      ctaHref: mostRecentInProgress.href,
      description: 'Pick up where you left off.',
      lessonId: mostRecentInProgress.lessonId,
      formId: null,
      attemptId: null,
    };
  }

  const orderedTests = [...topicTests].sort(compareTopicTestsForDisplay);
  const sequence = buildTopicContentSequence(lessons, orderedTests);

  for (const entry of sequence) {
    if (entry.kind === 'lesson') {
      if (entry.lesson.status !== 'completed') {
        return {
          kind: 'start_lesson',
          ctaLabel: 'Start lesson',
          ctaHref: entry.lesson.href,
          description: 'Start the next lesson with the Tutor alongside.',
          lessonId: entry.lesson.lessonId,
          formId: null,
          attemptId: null,
        };
      }
    } else if (!entry.test.completed) {
      return {
        kind: 'take_topic_test',
        ctaLabel: 'Open topic test',
        ctaHref: entry.test.href,
        description: 'Check what stuck without the Tutor.',
        lessonId: null,
        formId: entry.test.formId,
        attemptId: null,
      };
    }
  }

  if (orderedTests.length > 0 && mastery.band !== 'mastered') {
    const retakeTest = [...orderedTests].sort((a, b) => {
      const hasUncoveredA = Boolean(a.hasUncoveredSlots);
      const hasUncoveredB = Boolean(b.hasUncoveredSlots);
      if (hasUncoveredA !== hasUncoveredB) {
        return hasUncoveredA ? -1 : 1;
      }
      const accA =
        typeof a.latestAccuracyPct === 'number' && Number.isFinite(a.latestAccuracyPct)
          ? a.latestAccuracyPct
          : Number.POSITIVE_INFINITY;
      const accB =
        typeof b.latestAccuracyPct === 'number' && Number.isFinite(b.latestAccuracyPct)
          ? b.latestAccuracyPct
          : Number.POSITIVE_INFINITY;
      if (accA !== accB) return accA - accB;
      return compareTopicTestsForDisplay(a, b);
    })[0];
    const retakeTestBelow80 =
      typeof retakeTest.latestAccuracyPct === 'number' &&
      Number.isFinite(retakeTest.latestAccuracyPct) &&
      retakeTest.latestAccuracyPct < 80;
    const missedStep = retakeTestBelow80 ? retakeTest.mostMissedStep ?? null : null;

    if (missedStep) {
      return {
        kind: 'retake_topic_test',
        ctaLabel: `Review Step: ${missedStep.stepTitle}`,
        ctaHref: missedStep.href,
        description: 'Review the step you missed most, then try the topic test again.',
        lessonId: null,
        formId: retakeTest.formId,
        attemptId: null,
        secondaryAction: {
          label: 'Retake topic test',
          href: retakeTest.href,
        },
      };
    }

    return {
      kind: 'retake_topic_test',
      ctaLabel: 'Retake topic test',
      ctaHref: retakeTest.href,
      description: 'Try the topic test again to reach the 80% target.',
      lessonId: null,
      formId: retakeTest.formId,
      attemptId: null,
    };
  }

  return {
    kind: 'back_to_course',
    ctaLabel: 'Back to the course',
    ctaHref: courseHomeHref({
      exam: input.examCode ?? 'ccar-f',
      showExamParam: Boolean(input.showExamParam),
    }),
    description: 'You have finished this topic.',
    lessonId: null,
    formId: null,
    attemptId: null,
  };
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
  topicId: string,
  options?: {
    releaseId?: string;
    examCode?: ExamCode;
    openExams?: readonly SharedLessonExamSlice[];
    showExamParam?: boolean;
    sharedLessonIds?: ReadonlySet<string> | null;
  }
): Promise<TopicDetailDTO | null> {
  const cleanTopicId = topicId.trim();
  if (!cleanTopicId) return null;

  // Finalize overdue timed Mock Exams first so freshly raised review suggestions appear immediately
  await ensureOverdueAttemptsFinalized(learnerId, db);

  let targetReleaseId = options?.releaseId;
  let releaseMeta: Awaited<ReturnType<typeof loadCourseReleaseExamMeta>> = null;
  if (targetReleaseId) {
    releaseMeta = await loadCourseReleaseExamMeta(db, targetReleaseId);
  } else {
    const activePair = await getActiveReleasePair(db, options?.examCode ?? 'ccar-f');
    targetReleaseId = activePair?.contentReleaseId;
    releaseMeta = await loadCourseReleaseExamMeta(db, targetReleaseId);
  }
  if (!targetReleaseId) return null;

  const targetExamCode: ExamCode =
    options?.examCode ?? releaseMeta?.examCode ?? 'ccar-f';
  const outline = await getCourseOutline(db, targetReleaseId, targetExamCode);
  if (!outline) return null;

  const effectiveExamCode: ExamCode =
    options?.examCode ??
    releaseMeta?.examCode ??
    resolveExamCodeFromOutline(outline) ??
    targetExamCode;
  const contract = resolveExamContractForCourse(
    effectiveExamCode,
    releaseMeta?.examGuideVersion ?? outline.course.examGuideVersion
  );
  const topicStudyOrder = releaseMeta?.topicStudyOrder ?? null;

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
  const canParallelize = isPoolInstance(db);

  const queryTopicProgress = () =>
    lessonIds.length > 0
      ? db.query<RawLearnerLessonProgressRow>(
          `SELECT lesson_id, status, current_beat_index, total_beats, completed_at, updated_at,
                  (to_jsonb(lesson_progress) ->> 'last_quiz_correct_count')::int AS last_quiz_correct_count,
                  (to_jsonb(lesson_progress) ->> 'last_quiz_total_count')::int AS last_quiz_total_count,
                  COALESCE(to_jsonb(lesson_progress) ->> 'last_quiz_missed_beats_json', '[]') AS last_quiz_missed_beats_json
             FROM lesson_progress
            WHERE learner_id = $1
              AND lesson_id = ANY($2::text[])`,
          [learnerId, lessonIds]
        )
      : Promise.resolve({ rows: [] as RawLearnerLessonProgressRow[] });
  const queryTopicTestForms = () =>
    // Explicitly select ONLY public form metadata, item count, and opaque slot IDs — NEVER item_keys or item_options
    db.query<{
      form_id: string;
      stable_form_id: string;
      title: string;
      slug: string;
      form_role: 'mid_topic' | 'end_of_topic';
      after_lesson_id: string | null;
      display_order: number;
      description: string;
      item_count: string;
      active_slot_ids: string[] | null;
    }>(
      `SELECT
         af.form_id,
         af.stable_form_id,
         af.title,
         af.slug,
         af.form_role,
         to_jsonb(af) ->> 'after_lesson_id' AS after_lesson_id,
         af.display_order,
         af.description,
         (SELECT count(*)::text FROM form_items fi
           WHERE fi.content_release_id = af.content_release_id
             AND fi.form_id = af.form_id) AS item_count,
         COALESCE(
           (SELECT array_agg(i.slot_id ORDER BY fi.display_order ASC)
              FROM form_items fi
              JOIN items i
                ON i.content_release_id = fi.content_release_id
               AND i.item_id = fi.item_id
             WHERE fi.content_release_id = af.content_release_id
               AND fi.form_id = af.form_id
               AND i.item_kind = 'topic_test'
               AND i.status = 'active'
               AND i.slot_id IS NOT NULL),
           ARRAY[]::text[]
         ) AS active_slot_ids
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

  const [progressRes, topicTestFormsRes, masterySnapshot, allOpenFlags, activeAttempt] =
    canParallelize
      ? await Promise.all([
          queryTopicProgress(),
          queryTopicTestForms(),
          computeLearnerMastery(db, learnerId, {
            contentReleaseId: outline.contentReleaseId,
            examId: effectiveExamCode,
          }),
          getOpenReviewFlagsForLearner(
            db,
            learnerId,
            outline.contentReleaseId,
            effectiveExamCode
          ),
          getActiveAssessmentAttempt(learnerId, db),
        ])
      : [
          await queryTopicProgress(),
          await queryTopicTestForms(),
          await computeLearnerMastery(db, learnerId, {
            contentReleaseId: outline.contentReleaseId,
            examId: effectiveExamCode,
          }),
          await getOpenReviewFlagsForLearner(
            db,
            learnerId,
            outline.contentReleaseId,
            effectiveExamCode
          ),
          await getActiveAssessmentAttempt(learnerId, db),
        ];

  const openReviewFlags = allOpenFlags.filter((f) => f.topicId === matchedTopic.topicId);

  // Run after computeLearnerMastery so any legacy pre-0007 submitted Topic Tests are
  // backfilled into attempt_outcomes first and immediately appear in pastAttempts
  // and uncapped submittedTopicTestFormsRes.
  const queryPastAttempts = () =>
    // Strictly ONLY submitted/expired Topic Test attempts with immutable graded outcomes — NEVER abandoned!
    // Includes Debrief session existence check supporting #34 cleanly.
    db.query<{
      attempt_id: string;
      form_id: string;
      form_role: string | null;
      test_number: number | null;
      total_tests_in_topic: number | null;
      status: 'submitted' | 'expired';
      is_practice: boolean;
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
         a.is_practice,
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
        AND a.status IN ('submitted', 'expired')
      ORDER BY COALESCE(a.submitted_at, ao.graded_at) DESC, a.id DESC
      LIMIT 50`,
      [learnerId, matchedTopic.topicId]
    );

  // Uncapped submitted/expired Topic Test tracking across ALL attempts for this learner & Topic
  // (checks BOTH form_id and stable_form_id; NEVER capped by the pastAttempts display LIMIT).
  const querySubmittedTopicTestForms = () =>
    db.query<{
      attempt_id: string;
      pinned_content_release_id: string;
      form_id: string;
      stable_form_id: string | null;
      accuracy_pct: string | null;
    }>(
      `SELECT DISTINCT ON (COALESCE(af.stable_form_id, a.form_id))
              a.id AS attempt_id,
              a.pinned_content_release_id,
              a.form_id,
              af.stable_form_id,
              ao.accuracy_pct::text AS accuracy_pct
         FROM attempts a
         LEFT JOIN assessment_forms af
           ON af.content_release_id = a.pinned_content_release_id
          AND af.form_id = a.form_id
         LEFT JOIN attempt_outcomes ao
           ON ao.attempt_id = a.id
        WHERE a.learner_id = $1
          AND a.form_kind = 'topic_test'
          AND a.topic_id = $2
          AND a.status IN ('submitted', 'expired')
          AND NOT a.is_practice
        ORDER BY COALESCE(af.stable_form_id, a.form_id),
                 COALESCE(a.submitted_at, ao.graded_at) DESC NULLS LAST,
                 a.id DESC`,
      [learnerId, matchedTopic.topicId]
    );

  const [pastAttemptsRes, submittedTopicTestFormsRes] = canParallelize
    ? await Promise.all([queryPastAttempts(), querySubmittedTopicTestForms()])
    : [await queryPastAttempts(), await querySubmittedTopicTestForms()];

  const showExamParam =
    options?.showExamParam ?? shouldShowExamParam(options?.openExams?.length ?? 0);
  const sharedLessonIds =
    options?.sharedLessonIds !== undefined
      ? (options.sharedLessonIds ?? new Set<string>())
      : showExamParam && options?.openExams && options.openExams.length >= 2
        ? await loadSharedLessonIdsForExam(db, effectiveExamCode, options.openExams)
        : new Set<string>();

  const {
    completedTopicTestFormIds,
    latestTopicTestAccuracyByFormId,
    mostMissedStepByFormId,
  } = await summarizeSubmittedTopicTests(
    db,
    submittedTopicTestFormsRes.rows,
    outline.contentReleaseId,
    outline,
    topicStudyOrder,
    {
      exam: effectiveExamCode,
      showExamParam,
      isCourseOpen: true,
      sharedLessonIds,
    }
  );

  const progressByLessonId = new Map<string, RawLearnerLessonProgressRow>();
  for (const row of progressRes.rows) {
    progressByLessonId.set(row.lesson_id, row);
  }

  const lessons: TopicDetailLessonDTO[] = matchedTopic.lessons.map((lesson) => {
    const prog = progressByLessonId.get(lesson.lessonId);
    const status: LessonCompletionStatus = prog?.status ?? 'not_started';
    const reviewMeta = resolveLessonQuizReviewMeta(lesson.lessonId, prog, {
      exam: effectiveExamCode,
      showExamParam,
      isSharedLesson: sharedLessonIds.has(lesson.lessonId),
    });
    return {
      lessonId: lesson.lessonId,
      title: formatLearnerTitle(lesson.title, lesson.learnerTitle),
      slug: lesson.slug,
      displayOrder: lesson.displayOrder,
      isLab: lesson.isLab,
      status,
      ...(reviewMeta.quizNeedsReview ? { quizNeedsReview: true } : {}),
      currentBeatIndex: prog ? Number(prog.current_beat_index) : 0,
      totalBeats: prog ? Number(prog.total_beats) : null,
      completedAt: toIsoString(prog?.completed_at),
      updatedAt: toIsoString(prog?.updated_at),
      href: reviewMeta.href,
      unlocked: true,
    };
  });

  const hasValidEvidenceBySlotId = new Map<string, boolean>();
  for (const slot of masterySnapshot.slots) {
    if (slot.topicId === matchedTopic.topicId) {
      hasValidEvidenceBySlotId.set(slot.slotId, slot.hasValidEvidence);
    }
  }

  const sortedTopicTestRows = [...topicTestFormsRes.rows].sort((a, b) =>
    compareTopicTestsForDisplay(
      { formRole: a.form_role, displayOrder: a.display_order, formId: a.form_id },
      { formRole: b.form_role, displayOrder: b.display_order, formId: b.form_id }
    )
  );
  const totalTests = sortedTopicTestRows.length;
  const topicTests: TopicDetailTopicTestDTO[] = sortedTopicTestRows.map((row, idx) => {
    const completed =
      completedTopicTestFormIds.has(row.form_id) ||
      completedTopicTestFormIds.has(row.stable_form_id);
    const latestAccuracyPct =
      latestTopicTestAccuracyByFormId.get(row.form_id) ??
      latestTopicTestAccuracyByFormId.get(row.stable_form_id) ??
      null;
    const activeSlotIds = row.active_slot_ids ?? [];
    const hasUncoveredSlots = activeSlotIds.some(
      (slotId) => !hasValidEvidenceBySlotId.get(slotId)
    );
    const mostMissedStep =
      mostMissedStepByFormId.get(row.form_id) ??
      mostMissedStepByFormId.get(row.stable_form_id) ??
      null;
    return {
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
      afterLessonId: row.after_lesson_id ?? null,
      displayOrder: row.display_order,
      itemCount: Number(row.item_count),
      description: row.description,
      timingPolicy: 'untimed',
      assistancePolicy: 'unassisted',
      href: topicTestBriefingHref(matchedTopic.topicId, row.form_id),
      unlocked: true,
      completed,
      latestAccuracyPct,
      hasUncoveredSlots,
      ...(mostMissedStep ? { mostMissedStep } : {}),
    };
  });

  const contractTsById = new Map(
    (contract?.taskStatements ?? []).map((ts) => [ts.taskStatementId, ts])
  );
  const tsLookup = new Map(
    outline.examDomains.flatMap((domain) =>
      domain.taskStatements.map((ts) => [ts.taskStatementId, ts] as const)
    )
  );
  const taskStatements: TopicDetailTaskStatementDTO[] = matchedTopic.taskStatementIds.map(
    (tsId) => {
      const found = tsLookup.get(tsId);
      const contractTs = contractTsById.get(tsId);
      const learnerLabel =
        found?.learnerLabel?.trim() || contractTs?.learner_label?.trim() || null;
      return {
        taskStatementId: tsId,
        title: found?.title ?? contractTs?.title ?? `Exam objective ${tsId}`,
        ...(learnerLabel ? { learnerLabel } : {}),
        description: found?.description ?? '',
        examGuideVersion:
          found?.examGuideVersion ??
          outline.course.examGuideVersion ??
          contract?.guideVersion ??
          '',
        isV12Addition: found?.isV12Addition ?? false,
      };
    }
  );

  const completedLessons = lessons.filter((l) => l.status === 'completed').length;
  const inProgressLessons = lessons.filter((l) => l.status === 'in_progress').length;
  const totalLessons = lessons.length;

  // Compute topicMastery and uncapped taken-test tracking BEFORE resolving primaryAction
  const fallbackRequiredSlots = topicTests.reduce((sum, tt) => sum + tt.itemCount, 0);
  const topicMastery = toMasterySummary(
    masterySnapshot.topicsById[matchedTopic.topicId],
    fallbackRequiredSlots
  );

  const primaryAction = resolveTopicDetailPrimaryAction({
    topicId: matchedTopic.topicId,
    lessons,
    topicTests,
    mastery: topicMastery,
    activeAttempt,
    examCode: effectiveExamCode,
    openExamCount: options?.openExams?.length ?? 1,
    showExamParam,
  });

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
    isPractice: Boolean(row.is_practice),
    submittedAt: toIsoString(row.submitted_at ?? row.graded_at) ?? new Date().toISOString(),
    correctCount: Number(row.correct_count),
    totalItems: Number(row.total_items),
    unansweredCount: Number(row.unanswered_count),
    accuracyPct: Number(row.accuracy_pct),
    elapsedSeconds: Number(row.elapsed_seconds),
    resultsUrl: attemptResultsHref(row.attempt_id),
    hasDebriefSession: Boolean(row.debrief_session_id),
    debriefUrl: attemptDebriefHref(row.attempt_id),
  }));

  const contractDomain = contract?.examDomains.find(
    (d) => d.domainId === matchedDomain.domainId
  );

  const dto: TopicDetailDTO = {
    learnerId,
    contentReleaseId: outline.contentReleaseId,
    activeAttempt,
    examDomain: {
      domainId: matchedDomain.domainId,
      code: contractDomain?.code?.trim() || `D${matchedDomain.displayOrder}`,
      title: matchedDomain.title,
      plainLine:
        contractDomain?.plainLine?.trim() ||
        contractDomain?.plainLabel?.trim() ||
        matchedDomain.title,
      ...(contractDomain?.shortLabel?.trim()
        ? { shortLabel: contractDomain.shortLabel.trim() }
        : {}),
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
