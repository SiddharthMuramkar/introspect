import Link from 'next/link';
import { ChevronRight } from 'lucide-react';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { CourseHomeAbandonControl } from '@/components/assessments/CourseHomeAbandonControl';
import { ActiveMockCountdown } from '@/components/course/ActiveMockCountdown';
import { CourseHomeSkipRecallControl } from '@/components/course/CourseHomeSkipRecallControl';
import { CourseHomeStopRoundControl } from '@/components/course/CourseHomeStopRoundControl';
import {
  CourseCurriculumNavigator,
  type CurriculumDomainItem,
} from '@/components/course/CourseCurriculumNavigator';
import type {
  CourseHomeDTO,
  CourseHomeExamDomainDTO,
  CourseHomePrimaryActionDTO,
} from '@/lib/course/home-service';
import {
  formatAccuracyPct,
  MASTERY_BAND_LABELS,
  type MasteryBand,
} from '@/lib/mastery/types';
import type { OpenReviewFlagDTO } from '@/lib/mocks/types';
import { normalizeRecallExamId } from '@/lib/recall/links';
import { getMasteryTextClass, getScoreTagClass } from '@/lib/ui/score-bands';

export interface CourseHomeViewProps {
  data: CourseHomeDTO;
  learnerEmail: string | null;
  examId?: string;
}

function deriveRecallExamIdFromCourseHome(data: CourseHomeDTO): string {
  const ctaHref = data.primaryAction.ctaHref;
  if (ctaHref) {
    const queryIdx = ctaHref.indexOf('?');
    if (queryIdx !== -1) {
      const param = new URLSearchParams(ctaHref.slice(queryIdx + 1)).get('exam');
      if (param && param.trim()) {
        return normalizeRecallExamId(param);
      }
    }
  }
  return normalizeRecallExamId(data.course.examCode);
}

export interface ExamDomainRowStatus {
  kind: 'review_suggested' | 'mastery' | 'lesson_progress' | 'lesson_count' | 'coming_soon';
  label: string;
  className: string;
}

function getCourseMasteryTextClass(band: MasteryBand): string {
  if (band === 'not_started') return 'text-ink-faint';
  return getMasteryTextClass(band === 'mastered' ? 'strong' : band);
}

function getDomainReviewFlagCount(domain: CourseHomeExamDomainDTO): number {
  const topicFlagTotal = domain.topics.reduce(
    (sum, topic) => sum + topic.openReviewFlags.length,
    0
  );
  return Math.max(domain.openReviewFlagCount, domain.openReviewFlags.length, topicFlagTotal);
}

/**
 * Picks the ONE single right-side status string for an Exam Domain row by exact priority:
 * 1. Any open Mock Exam review flag in this Exam Domain -> "Review suggested"
 * 2. Any Topic Test taken in this Exam Domain (Mastery != not_started) -> Mastery label
 * 3. Any Lesson finished in this Exam Domain -> "X of Y done"
 * 4. Otherwise -> "Y lessons" (or "Coming soon" when unpublished)
 * Never emits "Not started".
 */
export function getExamDomainRowStatus(domain: CourseHomeExamDomainDTO): ExamDomainRowStatus {
  if (getDomainReviewFlagCount(domain) > 0) {
    return {
      kind: 'review_suggested',
      label: 'Review suggested',
      className: 'text-warn',
    };
  }

  if (domain.mastery.band !== 'not_started') {
    return {
      kind: 'mastery',
      label: MASTERY_BAND_LABELS[domain.mastery.band] ?? domain.mastery.bandLabel,
      className: getCourseMasteryTextClass(domain.mastery.band),
    };
  }

  if (domain.completedLessons > 0) {
    return {
      kind: 'lesson_progress',
      label: `${domain.completedLessons} of ${domain.totalLessons} done`,
      className: 'text-ink-muted',
    };
  }

  if (!domain.hasPublishedContent || domain.totalLessons === 0) {
    return {
      kind: 'coming_soon',
      label: 'Coming soon',
      className: 'text-ink-faint',
    };
  }

  return {
    kind: 'lesson_count',
    label: domain.totalLessons === 1 ? '1 lesson' : `${domain.totalLessons} lessons`,
    className: 'text-ink-faint',
  };
}

function extractTopicTestFormIdFromHref(href: string | null | undefined): string | null {
  if (!href) return null;
  const match = /^\/topics\/[^/]+\/tests\/([^/?#]+)/.exec(href.trim());
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/**
 * Resolves which single Exam Domain row starts open on `/course`.
 * Returns `null` (all five closed) when the next step does not belong to a Topic
 * (e.g. a Mock Exam next step, an active Mock Exam, or an empty release).
 */
export function resolveOpenExamDomainId(
  data: Pick<CourseHomeDTO, 'examDomains' | 'primaryAction' | 'activeAttempt'>
): string | null {
  const { examDomains, primaryAction, activeAttempt } = data;

  if (primaryAction.kind === 'take_mock_exam') {
    return null;
  }

  if (
    primaryAction.kind === 'resume_attempt' &&
    (activeAttempt?.formKind === 'mock_exam' ||
      (Boolean(primaryAction.mockFormId) && !primaryAction.topicId))
  ) {
    return null;
  }

  if (primaryAction.lessonId) {
    const matchedByLesson = examDomains.find((domain) =>
      domain.topics.some((topic) =>
        topic.lessons.some((lesson) => lesson.lessonId === primaryAction.lessonId)
      )
    );
    if (matchedByLesson) return matchedByLesson.domainId;
  }

  const targetTopicId =
    primaryAction.topicId ??
    (activeAttempt?.formKind === 'topic_test' ? activeAttempt.topicId : null);
  if (targetTopicId) {
    const matchedByTopic = examDomains.find((domain) =>
      domain.topics.some((topic) => topic.topicId === targetTopicId)
    );
    if (matchedByTopic) return matchedByTopic.domainId;
  }

  const targetFormId =
    primaryAction.formId ??
    (activeAttempt?.formKind === 'topic_test' ? activeAttempt.formId : null) ??
    (primaryAction.kind !== 'fix_round' && primaryAction.kind !== 'recall_questions'
      ? extractTopicTestFormIdFromHref(primaryAction.ctaHref)
      : null);
  if (targetFormId) {
    const matchedByForm = examDomains.find((domain) =>
      domain.topics.some((topic) =>
        topic.topicTests.some(
          (test) => test.formId === targetFormId || test.stableFormId === targetFormId
        )
      )
    );
    if (matchedByForm) return matchedByForm.domainId;
  }

  return null;
}

function getDefaultPrimaryActionLabel(action: CourseHomePrimaryActionDTO): string {
  switch (action.kind) {
    case 'start_lesson':
      return 'Start here';
    case 'continue_lesson':
      return 'Continue';
    case 'next_lesson':
      return 'Next lesson';
    case 'resume_attempt':
      return 'In progress';
    case 'fix_round':
      return 'Fix';
    case 'recall_questions':
    case 'review_topic':
    case 'review_suggestion':
    case 'post_mocks_polish':
      return 'Worth another look';
    case 'take_topic_test':
    case 'all_lessons_completed':
      return 'Next';
    case 'take_mock_exam':
      return "You're ready";
    default:
      return 'Next';
  }
}

const COUNT_WORDS: Readonly<Record<number, string>> = {
  1: 'One',
  2: 'Two',
  3: 'Three',
  4: 'Four',
  5: 'Five',
  6: 'Six',
  7: 'Seven',
  8: 'Eight',
  9: 'Nine',
  10: 'Ten',
};

function formatMockExamsLead(count: number): string {
  if (count === 1) {
    return "One full-length practice exam, for when you've done the lessons";
  }
  const word = COUNT_WORDS[count] ?? String(count);
  return `${word} full-length practice exams, for when you've done the lessons`;
}

const STUDY_LOOP_STEPS = [
  {
    number: '1',
    text: 'Interactive lessons & hands-on labs with the Tutor',
  },
  {
    number: '2',
    text: 'Topic tests on your own (80% target)',
  },
  {
    number: '3',
    text: 'Full 60-question mock exams',
  },
] as const;

function formatTopicReviewFlagStatus(flags: readonly OpenReviewFlagDTO[]): string | null {
  const top = flags[0];
  if (!top) return null;
  const hasCounts =
    Number.isFinite(top.lastCorrect) &&
    Number.isFinite(top.lastTotal) &&
    top.lastTotal > 0;
  const scorePart = hasCounts
    ? `${top.lastCorrect} of ${top.lastTotal} right`
    : Number.isFinite(top.lastAccuracyPct)
      ? formatAccuracyPct(top.lastAccuracyPct)
      : null;
  const suffix = flags.length > 1 ? ` (+${flags.length - 1} more)` : '';
  return scorePart ? `Review suggested · ${scorePart}${suffix}` : `Review suggested${suffix}`;
}

export function CourseHomeView({ data, learnerEmail, examId }: CourseHomeViewProps) {
  const { primaryAction, examDomains, mockExams, totals, activeAttempt } = data;
  const resolvedExamId = normalizeRecallExamId(
    examId ?? deriveRecallExamIdFromCourseHome(data)
  );
  const heroLabel = primaryAction.label?.trim() || getDefaultPrimaryActionLabel(primaryAction);
  const showActiveMockCountdown =
    primaryAction.kind === 'resume_attempt' &&
    activeAttempt?.formKind === 'mock_exam' &&
    Boolean(activeAttempt.expiresAt);

  const openDomainId = resolveOpenExamDomainId(data);

  const nextLessonId =
    primaryAction.kind === 'start_lesson' ||
    primaryAction.kind === 'continue_lesson' ||
    primaryAction.kind === 'next_lesson' ||
    primaryAction.kind === 'all_lessons_completed'
      ? primaryAction.lessonId
      : primaryAction.listNextStep?.kind === 'lesson'
        ? primaryAction.listNextStep.id
        : null;

  const activeTopicTestFormId =
    activeAttempt?.formKind === 'topic_test'
      ? activeAttempt.formId
      : primaryAction.kind === 'resume_attempt' && !primaryAction.mockFormId
        ? (primaryAction.formId ?? null)
        : null;

  const nextTopicTestFormId =
    primaryAction.kind === 'take_topic_test' ||
    (primaryAction.kind === 'all_lessons_completed' && !nextLessonId)
      ? (primaryAction.formId ?? extractTopicTestFormIdFromHref(primaryAction.ctaHref))
      : primaryAction.listNextStep?.kind === 'topic_test'
        ? primaryAction.listNextStep.id
        : null;

  const nextStepTarget = nextLessonId
    ? { kind: 'lesson' as const, id: nextLessonId }
    : nextTopicTestFormId
      ? { kind: 'topic_test' as const, id: nextTopicTestFormId }
      : null;

  const curriculumDomains: CurriculumDomainItem[] = examDomains.map((domain) => ({
    domainId: domain.domainId,
    title: domain.title,
    plainLine: domain.plainLine,
    weightPercent: domain.weightPercent,
    displayOrder: domain.displayOrder,
    hasPublishedContent: domain.hasPublishedContent,
    totalLessons: domain.totalLessons,
    completedLessons: domain.completedLessons,
    masteryBand: domain.mastery.band === 'not_started' ? null : domain.mastery.band,
    reviewFlagCount: getDomainReviewFlagCount(domain),
    status: getExamDomainRowStatus(domain),
    topics: domain.topics.map((topic) => ({
      topicId: topic.topicId,
      title: topic.title,
      href: topic.href,
      masteryBand: topic.mastery.band === 'not_started' ? null : topic.mastery.band,
      masteryLabel:
        topic.mastery.band === 'not_started'
          ? null
          : (MASTERY_BAND_LABELS[topic.mastery.band] ?? topic.mastery.bandLabel),
      reviewFlagStatus: formatTopicReviewFlagStatus(topic.openReviewFlags),
      lessons: topic.lessons.map((lesson) => ({
        lessonId: lesson.lessonId,
        title: lesson.title,
        href: lesson.href,
        status: lesson.status === 'not_started' ? 'upcoming' : lesson.status,
        ...(lesson.quizNeedsReview ? { quizNeedsReview: true } : {}),
        isLab: lesson.isLab,
      })),
      topicTests: topic.topicTests.map((test) => ({
        formId: test.formId,
        stableFormId: test.stableFormId,
        title: test.title,
        afterLessonId: test.afterLessonId ?? null,
        href: test.href,
        completed: test.completed,
        latestAccuracyPct: test.latestAccuracyPct,
        itemCount: test.itemCount,
      })),
    })),
  }));

  const mockCount = mockExams.length;

  const displayMocks =
    mockCount > 0
      ? [...mockExams].sort((a, b) => a.displayOrder - b.displayOrder)
      : [];

  const startedMockChips = displayMocks.filter((mock) => {
    const firstScore = mock.firstAttemptScore?.overallAccuracyPct;
    return (
      mock.isActiveAttempt ||
      (typeof firstScore === 'number' && Number.isFinite(firstScore))
    );
  });

  const sampleMock = displayMocks[0];
  const mockQuestionCount =
    sampleMock && Number.isFinite(sampleMock.itemCount) && sampleMock.itemCount > 0
      ? sampleMock.itemCount
      : 60;
  const mockMinutes =
    sampleMock && Number.isFinite(sampleMock.timeLimitSeconds) && sampleMock.timeLimitSeconds > 0
      ? Math.round(sampleMock.timeLimitSeconds / 60)
      : 120;

  const showOnboardingSidebar =
    primaryAction.isBrandNewLearner &&
    totals.completedLessons === 0 &&
    totals.inProgressLessons === 0 &&
    startedMockChips.length === 0;

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <TopNav learnerEmail={learnerEmail} />

      <main id="main-content" tabIndex={-1} className="page flex-1 py-4 sm:py-9 focus:outline-none">
        <section
          aria-labelledby="course-home-headline"
          data-testid="course-home-primary-action"
          data-priority-kind={primaryAction.kind}
          className={
            showOnboardingSidebar
              ? 'grid gap-4 sm:gap-6 lg:grid-cols-[minmax(0,1fr)_19.5rem] lg:items-start lg:gap-10'
              : 'max-w-3xl'
          }
        >
          <div className="flex min-w-0 flex-col justify-between">
            <div>
              <p
                data-testid="course-home-primary-label"
                className={`text-note font-medium tracking-[0.02em] ${
                  primaryAction.kind === 'resume_attempt' ? 'text-warn' : 'text-ink-muted'
                }`}
              >
                {heroLabel}
              </p>
              <h1
                id="course-home-headline"
                className="mt-2 font-display text-display text-balance break-words text-ink sm:mt-2.5"
              >
                {primaryAction.headline}
              </h1>
              <p
                data-testid="course-home-primary-description"
                className="mt-1.5 max-w-[52ch] text-body text-ink-muted sm:mt-2.5 sm:text-lead"
              >
                {showActiveMockCountdown && activeAttempt?.expiresAt ? (
                  <ActiveMockCountdown
                    expiresAt={activeAttempt.expiresAt}
                    serverNow={data.serverNow}
                  />
                ) : (
                  primaryAction.description
                )}
              </p>
            </div>

            <div className="mt-4 sm:mt-7">
              {primaryAction.kind === 'fix_round' && primaryAction.fixRoundId ? (
                <div className="action-row">
                  <Link
                    href={primaryAction.ctaHref}
                    data-testid="primary-action-cta"
                    className="btn-primary btn-lg max-w-full shrink whitespace-normal text-center"
                  >
                    {primaryAction.ctaLabel}
                  </Link>
                  <CourseHomeStopRoundControl
                    key={primaryAction.fixRoundId}
                    roundId={primaryAction.fixRoundId}
                  />
                </div>
              ) : primaryAction.kind === 'recall_questions' ? (
                <div className="action-row">
                  <Link
                    href={primaryAction.ctaHref}
                    data-testid="primary-action-cta"
                    className="btn-primary btn-lg max-w-full shrink whitespace-normal text-center"
                  >
                    {primaryAction.ctaLabel}
                  </Link>
                  <CourseHomeSkipRecallControl examId={resolvedExamId} />
                </div>
              ) : (
                <div>
                  <Link
                    href={primaryAction.ctaHref}
                    data-testid="primary-action-cta"
                    className="btn-primary btn-lg max-w-full shrink whitespace-normal text-center"
                  >
                    {primaryAction.ctaLabel}
                  </Link>
                </div>
              )}

              {primaryAction.kind === 'resume_attempt' && primaryAction.attemptId && (
                <div className="mt-3.5">
                  <CourseHomeAbandonControl
                    attemptId={primaryAction.attemptId}
                    learnerId={data.learnerId}
                  />
                </div>
              )}
            </div>
          </div>

          {showOnboardingSidebar && (
            <div
              data-testid="course-home-overview-card"
              className="flex flex-col gap-3 border-t border-line pt-3.5 sm:pt-5 lg:border-t-0 lg:border-l lg:border-line lg:pt-0.5 lg:pl-8"
            >
              <p className="text-note font-semibold text-ink">How this course works</p>

              <ol className="space-y-2">
                {STUDY_LOOP_STEPS.map((step) => (
                  <li
                    key={step.number}
                    className="flex items-baseline gap-2.5 text-note text-ink-muted"
                  >
                    <span
                      aria-hidden="true"
                      className="w-5 shrink-0 text-note font-medium text-ink-faint tabular-nums"
                    >
                      0{step.number}
                    </span>
                    <span className="leading-snug">{step.text}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </section>

        <CourseCurriculumNavigator
          examDomains={curriculumDomains}
          defaultOpenDomainId={openDomainId}
          totalLessons={totals.publishedLessons}
          completedLessons={totals.completedLessons}
          nextStepTarget={nextStepTarget}
          activeAttemptFormId={activeTopicTestFormId}
        />

        {mockCount > 0 && (
          <section
            aria-label="Mock exams"
            data-testid="mock-exams-summary"
            className="mt-4 sm:mt-7"
          >
            <Link
              href="/mocks"
              data-testid="course-home-all-mocks-link"
              className={`group flex rounded-xl border border-line bg-surface px-4 py-3.5 transition-colors hover:border-line-strong hover:bg-raised sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:px-5 sm:py-4 ${
                startedMockChips.length > 0
                  ? 'flex-col gap-2.5'
                  : 'items-center justify-between gap-3'
              }`}
            >
              <span className="min-w-0">
                <span className="block text-body font-semibold leading-snug text-ink">
                  Mock exams
                </span>
                <span className="mt-0.5 block text-note leading-snug text-ink-muted sm:leading-normal">
                  {formatMockExamsLead(mockCount)}
                </span>
                <span className="mt-0.5 block text-note leading-snug text-ink-faint tabular-nums sm:leading-normal">
                  {mockQuestionCount} questions · {mockMinutes} min
                </span>
              </span>

              <span className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                {startedMockChips.length > 0 ? (
                  <span className="flex flex-wrap items-center gap-1.5">
                    {startedMockChips.map((mock, idx) => {
                      const num = mock.displayOrder || idx + 1;
                      const firstScore = mock.firstAttemptScore?.overallAccuracyPct;
                      if (mock.isActiveAttempt) {
                        return (
                          <span key={mock.formId} className="tag text-warn">
                            <span className="sr-only">Mock exam </span>
                            {num} · In progress
                          </span>
                        );
                      }
                      return (
                        <span key={mock.formId} className={getScoreTagClass(firstScore!)}>
                          <span className="sr-only">Mock exam </span>
                          {num} · {formatAccuracyPct(firstScore)}
                        </span>
                      );
                    })}
                  </span>
                ) : (
                  <span className="hidden text-note font-medium text-ink-muted transition-colors group-hover:text-ink sm:inline">
                    Open mock exams
                  </span>
                )}
                <ChevronRight
                  aria-hidden="true"
                  className="size-4 shrink-0 text-ink-faint transition-transform group-hover:translate-x-0.5 group-hover:text-ink"
                />
              </span>
            </Link>
          </section>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
