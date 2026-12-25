import Link from 'next/link';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { CourseHomeAbandonControl } from '@/components/assessments/CourseHomeAbandonControl';
import { ActiveMockCountdown } from '@/components/course/ActiveMockCountdown';
import type {
  CourseHomeDTO,
  CourseHomePrimaryActionDTO,
  CourseHomeTopicSummaryDTO,
  LessonCompletionStatus,
} from '@/lib/course/home-service';
import { formatAccuracyPct, type MasteryBand, type MasterySummaryDTO } from '@/lib/mastery/types';

export interface CourseHomeViewProps {
  data: CourseHomeDTO;
  learnerEmail: string | null;
}

function getMasteryBadgeClass(band: MasteryBand): string {
  switch (band) {
    case 'mastered':
      return 'border-ok text-ok';
    case 'developing':
      return 'text-accent';
    case 'needs_review':
      return 'border-bad text-bad';
    case 'not_started':
    default:
      return 'border-transparent bg-transparent px-0 text-ink-faint';
  }
}

function formatMasteryBadgeText(mastery: MasterySummaryDTO): string {
  if (mastery.band === 'not_started' || mastery.accuracyPct === null) {
    return mastery.bandLabel;
  }
  return `${mastery.bandLabel} · ${formatAccuracyPct(mastery.accuracyPct)}`;
}

function formatLessonCount(topic: CourseHomeTopicSummaryDTO): string {
  const unit = topic.totalLessons === 1 ? 'lesson' : 'lessons';
  return `${topic.completedLessons} / ${topic.totalLessons} ${unit}`;
}

function formatTopicTestSummary(topic: CourseHomeTopicSummaryDTO): string {
  if (topic.topicTestCount === 0) return 'No topic test';
  return topic.topicTestCount === 1
    ? '1 topic test'
    : `${topic.topicTestCount} topic tests`;
}

function getLessonStatusLabel(status: LessonCompletionStatus): {
  label: string;
  className: string;
} {
  switch (status) {
    case 'completed':
      return { label: 'Completed', className: 'text-ok' };
    case 'in_progress':
      return { label: 'In progress', className: 'text-warn' };
    case 'not_started':
    default:
      return { label: 'Not started', className: 'text-ink-faint' };
  }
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
    case 'review_topic':
    case 'review_suggestion':
    case 'post_mocks_polish':
      return 'Worth another look';
    case 'all_lessons_completed':
      return 'Next';
    case 'take_mock_exam':
      return "You're ready";
    default:
      return 'Next';
  }
}

export function CourseHomeView({ data, learnerEmail }: CourseHomeViewProps) {
  const { primaryAction, examDomains, mockExams, totals, activeAttempt } = data;
  const heroLabel = primaryAction.label?.trim() || getDefaultPrimaryActionLabel(primaryAction);
  const showActiveMockCountdown =
    primaryAction.kind === 'resume_attempt' &&
    activeAttempt?.formKind === 'mock_exam' &&
    Boolean(activeAttempt.expiresAt);

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <TopNav learnerEmail={learnerEmail} />

      <main id="main-content" tabIndex={-1} className="page py-10 sm:py-14 focus:outline-none">
        <section
          aria-labelledby="course-home-headline"
          data-testid="course-home-primary-action"
          data-priority-kind={primaryAction.kind}
          className="max-w-3xl"
        >
          <p
            data-testid="course-home-primary-label"
            className="text-note font-medium text-ink-faint"
          >
            {heroLabel}
          </p>
          <h1
            id="course-home-headline"
            className="mt-2 font-display text-display text-balance break-words text-ink"
          >
            {primaryAction.headline}
          </h1>
          <p
            data-testid="course-home-primary-description"
            className="mt-3 max-w-[58ch] text-lead text-ink-muted"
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

          <div className="mt-7">
            <Link
              href={primaryAction.ctaHref}
              data-testid="primary-action-cta"
              className="btn-primary btn-lg max-w-full shrink whitespace-normal text-center"
            >
              {primaryAction.ctaLabel}
            </Link>
          </div>

          {primaryAction.kind === 'resume_attempt' && primaryAction.attemptId && (
            <div className="mt-4">
              <CourseHomeAbandonControl
                attemptId={primaryAction.attemptId}
                learnerId={data.learnerId}
              />
            </div>
          )}
        </section>

        <section
          aria-labelledby="exam-domains-heading"
          data-testid="exam-domains-section"
          className="mt-14 border-t border-line pt-10"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
            <div>
              <h2 id="exam-domains-heading" className="text-title text-ink">
                Topics and lessons
              </h2>
            </div>
            {totals.publishedLessons > 0 && (
              <p
                data-testid="course-lesson-totals"
                className="text-note text-ink-muted tabular-nums"
              >
                {totals.completedLessons} / {totals.publishedLessons}{' '}
                {totals.publishedLessons === 1 ? 'lesson' : 'lessons'} completed
              </p>
            )}
          </div>

          <div className="mt-6 space-y-5">
            {examDomains.map((domain) => (
              <section
                key={domain.domainId}
                aria-labelledby={`domain-heading-${domain.domainId}`}
                data-testid={`exam-domain-${domain.domainId}`}
                className="panel overflow-hidden"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 px-5 py-4 sm:px-6">
                  <div className="min-w-0">
                    <h3
                      id={`domain-heading-${domain.domainId}`}
                      data-testid={`exam-domain-plain-line-${domain.domainId}`}
                      className="text-body font-medium text-ink"
                    >
                      {domain.plainLine}
                    </h3>
                    {domain.title !== domain.plainLine && (
                      <p
                        data-testid={`exam-domain-official-title-${domain.domainId}`}
                        className="mt-0.5 text-note text-ink-faint"
                      >
                        {domain.title}
                      </p>
                    )}
                    <p className="mt-1 text-note text-ink-faint tabular-nums">
                      {domain.hasPublishedContent
                        ? `${domain.completedLessons} / ${domain.totalLessons} ${
                            domain.totalLessons === 1 ? 'lesson' : 'lessons'
                          } completed`
                        : 'Coming soon'}
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-3">
                    {domain.openReviewFlagCount > 0 && (
                      <span
                        data-testid={`exam-domain-review-flag-${domain.domainId}`}
                        className="tag border-warn text-warn"
                      >
                        {domain.openReviewFlagCount}{' '}
                        {domain.openReviewFlagCount === 1
                          ? 'review suggestion'
                          : 'review suggestions'}
                      </span>
                    )}
                    <span
                      data-testid={`exam-domain-mastery-${domain.domainId}`}
                      data-mastery-band={domain.mastery.band}
                      className={`tag ${getMasteryBadgeClass(domain.mastery.band)}`}
                    >
                      {formatMasteryBadgeText(domain.mastery)}
                    </span>
                  </div>
                </div>

                {domain.hasPublishedContent ? (
                  <ul className="divide-y divide-line border-t border-line">
                    {domain.topics.map((topic) => (
                      <li
                        key={topic.topicId}
                        data-testid={`course-topic-${topic.topicId}`}
                        className="px-5 py-4 sm:px-6"
                      >
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
                          <div className="min-w-0">
                            <Link
                              href={topic.href}
                              data-testid={`topic-link-${topic.topicId}`}
                              className="text-ui font-medium text-ink hover:text-accent hover:underline underline-offset-4"
                            >
                              {topic.title}
                            </Link>
                            <p className="mt-0.5 text-note text-ink-faint">
                              {formatTopicTestSummary(topic)}
                            </p>
                          </div>

                          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-note tabular-nums">
                            {topic.openReviewFlags.length > 0 && (
                              <span
                                data-testid={`topic-review-flag-${topic.topicId}`}
                                className="tag border-warn text-warn"
                              >
                                Review exam objective {topic.openReviewFlags[0].taskStatementId} (
                                {topic.openReviewFlags[0].lastCorrect}/
                                {topic.openReviewFlags[0].lastTotal})
                                {topic.openReviewFlags.length > 1
                                  ? ` +${topic.openReviewFlags.length - 1}`
                                  : ''}
                              </span>
                            )}
                            <span
                              data-testid={`topic-mastery-${topic.topicId}`}
                              data-mastery-band={topic.mastery.band}
                              className={`tag ${getMasteryBadgeClass(topic.mastery.band)}`}
                            >
                              {formatMasteryBadgeText(topic.mastery)}
                            </span>
                            <span
                              data-testid={`topic-lesson-count-${topic.topicId}`}
                              className="text-ink-muted"
                            >
                              {formatLessonCount(topic)}
                            </span>
                            {topic.inProgressLessons > 0 && (
                              <span
                                data-testid={`topic-in-progress-${topic.topicId}`}
                                className="text-warn"
                              >
                                {topic.inProgressLessons} in progress
                              </span>
                            )}
                            {topic.totalLessons > 0 &&
                              topic.completedLessons === topic.totalLessons && (
                                <span className="text-ok">Completed</span>
                              )}
                          </div>
                        </div>

                        {topic.lessons.length > 0 && (
                          <ul
                            aria-label={`${topic.title} lessons`}
                            className="mt-3 space-y-1.5 border-l border-line pl-4"
                          >
                            {topic.lessons.map((lesson) => {
                              const statusMeta = getLessonStatusLabel(lesson.status);
                              return (
                                <li
                                  key={lesson.lessonId}
                                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1"
                                >
                                  <Link
                                    href={lesson.href}
                                    data-testid={`course-lesson-link-${lesson.lessonId}`}
                                    className="inline-flex min-h-10 items-center py-2 text-note text-ink-muted hover:text-ink hover:underline underline-offset-4 sm:min-h-0 sm:py-0.5"
                                  >
                                    {lesson.title}
                                  </Link>
                                  <span className={`text-note ${statusMeta.className}`}>
                                    {statusMeta.label}
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="border-t border-line px-5 py-3.5 sm:px-6">
                    <p className="text-note text-ink-faint">
                      Topics for this area are not yet available.
                    </p>
                  </div>
                )}
              </section>
            ))}
          </div>
        </section>

        <section
          aria-labelledby="mock-exams-heading"
          data-testid="mock-exams-summary"
          className="mt-14 border-t border-line pt-10"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
            <div>
              <h2 id="mock-exams-heading" className="text-title text-ink">
                Mock exams
              </h2>
              <p className="mt-1 text-note text-ink-faint">
                Four timed mock exams · 60 questions · 4 scenarios · 120 minutes without the Tutor.
              </p>
            </div>
            <Link href="/mocks" data-testid="course-home-all-mocks-link" className="btn-quiet">
              All mock exams
            </Link>
          </div>

          <ul className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
            {mockExams.map((mock) => {
              const minutes = Math.round(mock.timeLimitSeconds / 60);
              const firstScore = mock.firstAttemptScore;
              const scoreColor =
                firstScore && firstScore.overallAccuracyPct >= 80
                  ? 'text-ok'
                  : firstScore && firstScore.overallAccuracyPct >= 65
                    ? 'text-warn'
                    : 'text-bad';

              return (
                <li key={mock.formId}>
                  <Link
                    href={mock.href}
                    data-testid={`mock-exam-link-${mock.formId}`}
                    className="panel block p-5 transition-colors hover:bg-raised"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-ui font-medium text-ink">{mock.title}</span>
                      {mock.isActiveAttempt ? (
                        <span
                          data-testid={`mock-summary-active-${mock.formId}`}
                          className="tag border-warn text-warn"
                        >
                          In progress
                        </span>
                      ) : firstScore ? (
                        <span
                          data-testid={`mock-summary-first-score-${mock.formId}`}
                          className={`text-note font-semibold tabular-nums ${scoreColor}`}
                        >
                          First attempt: {formatAccuracyPct(firstScore.overallAccuracyPct)} (
                          {firstScore.overallCorrect}/{firstScore.overallTotal})
                        </span>
                      ) : (
                        <span className="text-note text-ink-faint tabular-nums">
                          {minutes} min · Without the Tutor
                        </span>
                      )}
                    </div>
                    <p className="mt-2.5 text-note text-ink-faint tabular-nums">
                      {mock.scenarioCount} {mock.scenarioCount === 1 ? 'scenario' : 'scenarios'} ·{' '}
                      {mock.itemCount > 0 ? `${mock.itemCount} questions` : '60 questions'}
                      {mock.practiceCount > 0
                        ? ` · ${mock.practiceCount} practice ${
                            mock.practiceCount === 1 ? 'retake' : 'retakes'
                          }`
                        : ''}
                    </p>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
