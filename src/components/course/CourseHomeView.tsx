import Link from 'next/link';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { CourseHomeAbandonControl } from '@/components/assessments/CourseHomeAbandonControl';
import { ActiveMockCountdown } from '@/components/course/ActiveMockCountdown';
import type { CourseHomeDTO, CourseHomeTopicSummaryDTO } from '@/lib/course/home-service';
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
  if (topic.topicTestCount === 0) return 'No Topic Test';
  if (topic.hasSplitTopicTests && topic.topicTestCount > 1) {
    return `${topic.topicTestCount} Topic Tests (Mid · End)`;
  }
  return topic.topicTestCount === 1
    ? '1 Topic Test'
    : `${topic.topicTestCount} Topic Tests`;
}

/** "Start Topic 1.1 · Lesson 1: Agentic Loops" keeps the button to the part before the colon. */
function splitCtaLabel(label: string): { button: string; title: string | null } {
  const colon = label.indexOf(': ');
  if (colon === -1) return { button: label, title: null };
  return { button: label.slice(0, colon), title: label.slice(colon + 2) };
}

export function CourseHomeView({ data, learnerEmail }: CourseHomeViewProps) {
  const { primaryAction, examDomains, mockExams, totals, activeAttempt } = data;
  const cta = splitCtaLabel(primaryAction.ctaLabel);

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <TopNav learnerEmail={learnerEmail} />

      <main className="page py-10 sm:py-14">
        <section
          aria-labelledby="course-home-headline"
          data-testid="course-home-primary-action"
          data-priority-kind={primaryAction.kind}
          className="max-w-3xl"
        >
          <div className="flex flex-wrap items-center gap-3">
            <p className="text-note text-ink-faint">
              CCA-F (CCAR-F v{data.course.examGuideVersion}) Course
            </p>
            {primaryAction.kind === 'resume_attempt' &&
              activeAttempt?.formKind === 'mock_exam' &&
              activeAttempt.expiresAt && (
                <ActiveMockCountdown
                  expiresAt={activeAttempt.expiresAt}
                  serverNow={data.serverNow}
                />
              )}
          </div>
          <h1
            id="course-home-headline"
            className="mt-3 font-display text-display text-balance text-ink"
          >
            {primaryAction.headline}
          </h1>
          <p className="mt-4 max-w-[58ch] text-lead text-ink-muted">
            {primaryAction.description}
          </p>

          <div className="mt-8">
            {cta.title && !primaryAction.description.includes(cta.title) && (
              <p className="mb-3 text-ui font-medium text-ink">{cta.title}</p>
            )}
            <Link
              href={primaryAction.ctaHref}
              data-testid="primary-action-cta"
              className="btn-primary btn-lg max-w-full shrink whitespace-normal text-center"
            >
              {cta.button}
            </Link>
          </div>

          <div className="action-row mt-5 empty:hidden">
            {primaryAction.kind === 'resume_attempt' && primaryAction.attemptId && (
              <CourseHomeAbandonControl
                attemptId={primaryAction.attemptId}
                learnerId={data.learnerId}
              />
            )}

            {primaryAction.secondaryActions.map((action) => (
              <Link
                key={`${action.kind}:${action.href}`}
                href={action.href}
                data-testid={`secondary-action-${action.kind}`}
                className="btn-quiet"
              >
                {action.label}
              </Link>
            ))}
          </div>
        </section>

        <section
          aria-labelledby="exam-domains-heading"
          data-testid="exam-domains-section"
          className="mt-14 border-t border-line pt-10"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
            <div>
              <h2 id="exam-domains-heading" className="text-title text-ink">
                Exam Domains
              </h2>
              <p className="mt-1 text-note text-ink-faint">
                All five weighted CCAR-F v1.2 Exam Domains · Every Topic, Lesson, and Topic Test
                is unlocked.
              </p>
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
                    <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                      <span className="text-note text-ink-faint">{domain.code}</span>
                      <h3
                        id={`domain-heading-${domain.domainId}`}
                        className="text-body font-medium text-ink"
                      >
                        {domain.title}
                      </h3>
                    </div>
                    <p className="mt-1 text-note text-ink-faint">
                      Task Statements {domain.taskStatementRange}
                      {domain.hasPublishedContent
                        ? ` · ${domain.completedLessons} / ${domain.totalLessons} ${
                            domain.totalLessons === 1 ? 'lesson' : 'lessons'
                          } completed`
                        : ` · ${domain.plannedTopicCount} planned Topics`}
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
                      className={`tag ${getMasteryBadgeClass(
                        domain.mastery.band
                      )}`}
                    >
                      {formatMasteryBadgeText(domain.mastery)}
                    </span>
                    <span
                      data-testid={`exam-domain-weight-${domain.domainId}`}
                      className="text-ui font-medium text-accent tabular-nums"
                    >
                      {domain.weightPercent}%
                    </span>
                  </div>
                </div>

                {domain.hasPublishedContent ? (
                  <ul className="divide-y divide-line border-t border-line">
                    {domain.topics.map((topic) => (
                      <li key={topic.topicId} data-testid={`course-topic-${topic.topicId}`}>
                        <Link
                          href={topic.href}
                          data-testid={`topic-link-${topic.topicId}`}
                          className="flex flex-col gap-2 px-5 py-4 transition-colors hover:bg-raised sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:px-6"
                        >
                          <div className="min-w-0">
                            <p className="text-ui font-medium text-ink">{topic.title}</p>
                            <p className="mt-1 text-note text-ink-faint">
                              Task{' '}
                              {topic.taskStatementIds.length === 1 ? 'Statement' : 'Statements'}{' '}
                              {topic.taskStatementIds.join(', ')} · {formatTopicTestSummary(topic)}
                            </p>
                          </div>

                          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 text-note tabular-nums">
                            {topic.openReviewFlags.length > 0 && (
                              <span
                                data-testid={`topic-review-flag-${topic.topicId}`}
                                className="tag border-warn text-warn"
                              >
                                Review Exam objective {topic.openReviewFlags[0].taskStatementId} (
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
                              className={`tag ${getMasteryBadgeClass(
                                topic.mastery.band
                              )}`}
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
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="border-t border-line px-5 py-3.5 sm:px-6">
                    <p className="text-note text-ink-faint">
                      Domain {domain.displayOrder} Topics ({domain.plannedTopicCount} planned) are
                      not yet published in this active Content Release.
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
                Mock Exams
              </h2>
              <p className="mt-1 text-note text-ink-faint">
                Four original unassisted simulations · 60 questions · 4 Scenarios · 120 minutes ·
                Tracked separately from Topic Test Mastery.
              </p>
            </div>
            <Link href="/mocks" data-testid="course-home-all-mocks-link" className="btn-quiet">
              All Mock Exams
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
                          {minutes} min · Unassisted
                        </span>
                      )}
                    </div>
                    <p className="mt-2 text-note text-ink-muted">{mock.description}</p>
                    <p className="mt-2.5 text-note text-ink-faint tabular-nums">
                      {mock.scenarioCount} {mock.scenarioCount === 1 ? 'Scenario' : 'Scenarios'} ·{' '}
                      {mock.itemCount > 0 ? `${mock.itemCount} questions` : '60 questions target'}
                      {mock.practiceCount > 0
                        ? ` · ${mock.practiceCount} Practice ${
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
