import Link from 'next/link';
import { TopNav } from '@/components/chrome/TopNav';
import { CourseHomeAbandonControl } from '@/components/assessments/CourseHomeAbandonControl';
import type { CourseHomeDTO, CourseHomeTopicSummaryDTO } from '@/lib/course/home-service';
import { formatAccuracyPct, type MasteryBand, type MasterySummaryDTO } from '@/lib/mastery/types';

export interface CourseHomeViewProps {
  data: CourseHomeDTO;
  learnerEmail: string | null;
}

function getMasteryBadgeClass(band: MasteryBand): string {
  switch (band) {
    case 'mastered':
      return 'border-ok bg-raised text-ok';
    case 'developing':
      return 'border-line bg-raised text-accent';
    case 'needs_review':
      return 'border-bad bg-raised text-bad';
    case 'not_started':
    default:
      return 'border-line bg-canvas text-ink-muted';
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

export function CourseHomeView({ data, learnerEmail }: CourseHomeViewProps) {
  const { primaryAction, examDomains, mockExams, totals } = data;

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <TopNav learnerEmail={learnerEmail} />

      <main className="mx-auto w-full max-w-5xl px-5 py-10 sm:px-8 sm:py-14">
        <section
          aria-labelledby="course-home-headline"
          data-testid="course-home-primary-action"
          className="max-w-3xl"
        >
          <p className="text-note text-ink-faint">
            CCA-F (CCAR-F v{data.course.examGuideVersion}) Course
          </p>
          <h1
            id="course-home-headline"
            className="mt-3 font-display text-display text-balance text-ink"
          >
            {primaryAction.headline}
          </h1>
          <p className="mt-4 max-w-[58ch] text-lead text-ink-muted">
            {primaryAction.description}
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-x-7 gap-y-3">
            <Link
              href={primaryAction.ctaHref}
              data-testid="primary-action-cta"
              className="btn-primary btn-lg max-w-full shrink whitespace-normal text-center"
            >
              {primaryAction.ctaLabel}
            </Link>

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
              <h2 id="exam-domains-heading" className="text-body font-medium text-ink">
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
                className="font-mono text-note text-ink-muted tabular-nums"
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
                      <span className="font-mono text-note text-ink-faint">{domain.code}</span>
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
                    <span
                      data-testid={`exam-domain-mastery-${domain.domainId}`}
                      data-mastery-band={domain.mastery.band}
                      className={`rounded border px-2.5 py-0.5 font-mono text-note font-medium tabular-nums ${getMasteryBadgeClass(
                        domain.mastery.band
                      )}`}
                    >
                      {formatMasteryBadgeText(domain.mastery)}
                    </span>
                    <span
                      data-testid={`exam-domain-weight-${domain.domainId}`}
                      className="font-mono text-ui font-medium text-accent tabular-nums"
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
                            <span
                              data-testid={`topic-mastery-${topic.topicId}`}
                              data-mastery-band={topic.mastery.band}
                              className={`rounded border px-2 py-0.5 font-mono font-medium ${getMasteryBadgeClass(
                                topic.mastery.band
                              )}`}
                            >
                              {formatMasteryBadgeText(topic.mastery)}
                            </span>
                            <span
                              data-testid={`topic-lesson-count-${topic.topicId}`}
                              className="font-mono text-ink-muted"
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
              <h2 id="mock-exams-heading" className="text-body font-medium text-ink">
                Mock Exams
              </h2>
              <p className="mt-1 text-note text-ink-faint">
                Four original unassisted simulations · 60 questions · 4 Scenarios · 120 minutes ·
                Tracked separately from Topic Test Mastery.
              </p>
            </div>
            <Link href="/mocks" className="btn-quiet">
              All Mock Exams
            </Link>
          </div>

          <ul className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2">
            {mockExams.map((mock) => {
              const minutes = Math.round(mock.timeLimitSeconds / 60);
              return (
                <li key={mock.formId}>
                  <Link
                    href={mock.href}
                    data-testid={`mock-exam-link-${mock.formId}`}
                    className="panel block p-5 transition-colors hover:bg-raised"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-ui font-medium text-ink">{mock.title}</span>
                      <span className="font-mono text-note text-ink-faint tabular-nums">
                        {minutes} min · Unassisted
                      </span>
                    </div>
                    <p className="mt-2 text-note text-ink-muted">{mock.description}</p>
                    <p className="mt-2.5 font-mono text-note text-ink-faint tabular-nums">
                      {mock.scenarioCount} {mock.scenarioCount === 1 ? 'Scenario' : 'Scenarios'} ·{' '}
                      {mock.itemCount > 0 ? `${mock.itemCount} questions` : '60 questions target'}
                    </p>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      </main>
    </div>
  );
}
