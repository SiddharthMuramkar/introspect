import Link from 'next/link';
import { TopNav } from '@/components/chrome/TopNav';
import type { LessonCompletionStatus, TopicDetailDTO } from '@/lib/course/home-service';
import { formatAccuracyPct, type MasteryBand } from '@/lib/mastery/types';

export interface TopicDetailViewProps {
  detail: TopicDetailDTO;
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
      return 'border-line bg-surface text-ink-muted';
  }
}

function formatElapsedShort(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function formatAttemptDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function getLessonStatusPresentation(status: LessonCompletionStatus): {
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

export function TopicDetailView({ detail, learnerEmail }: TopicDetailViewProps) {
  const {
    examDomain,
    topic,
    mastery,
    openReviewFlags,
    taskStatements,
    progressSummary,
    primaryAction,
    lessons,
    topicTests,
    pastAttempts,
  } = detail;

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <TopNav learnerEmail={learnerEmail} />

      <main className="mx-auto w-full max-w-5xl px-5 py-10 sm:px-8 sm:py-14">
        <nav aria-label="Breadcrumb" className="text-note text-ink-faint">
          <ol className="flex flex-wrap items-center gap-2">
            <li>
              <Link href="/" className="hover:text-ink hover:underline underline-offset-4">
                Course Home
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li className="text-ink-muted">
              {examDomain.code} · {examDomain.weightPercent}%
            </li>
            <li aria-hidden="true">/</li>
            <li aria-current="page" className="text-ink">
              {topic.title}
            </li>
          </ol>
        </nav>

        <section
          aria-labelledby="topic-detail-headline"
          data-testid="topic-detail-hero"
          className="mt-6 max-w-3xl"
        >
          <p className="text-note text-ink-faint">
            <span className="font-mono text-accent">
              {examDomain.code} · {examDomain.weightPercent}% exam weight
            </span>{' '}
            · {examDomain.title}
          </p>

          <h1
            id="topic-detail-headline"
            className="mt-3 font-display text-display text-balance text-ink"
          >
            {topic.title}
          </h1>

          {topic.summary && (
            <p className="mt-4 max-w-[60ch] text-lead text-ink-muted">{topic.summary}</p>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-3 font-mono text-note tabular-nums">
            <span
              data-testid="topic-detail-mastery"
              data-mastery-band={mastery.band}
              className={`rounded border px-2.5 py-0.5 font-medium ${getMasteryBadgeClass(
                mastery.band
              )}`}
            >
              {mastery.band === 'not_started' || mastery.accuracyPct === null
                ? `Mastery: ${mastery.bandLabel}`
                : `Mastery: ${mastery.bandLabel} · ${formatAccuracyPct(mastery.accuracyPct)}`}
            </span>
            <span data-testid="topic-detail-slot-coverage" className="text-ink-muted">
              {mastery.coveredSlots} / {mastery.requiredSlots} Topic Test slots covered
            </span>
          </div>

          <p className="mt-3 font-mono text-note text-ink-muted tabular-nums">
            {progressSummary.completedLessons} / {progressSummary.totalLessons}{' '}
            {progressSummary.totalLessons === 1 ? 'lesson' : 'lessons'} completed · All Lessons and
            Topic Tests unlocked
          </p>

          <div className="mt-8 flex flex-wrap items-center gap-x-7 gap-y-3">
            <Link
              href={primaryAction.ctaHref}
              data-testid="topic-primary-cta"
              className="btn-primary btn-lg max-w-full shrink whitespace-normal text-center"
            >
              {primaryAction.ctaLabel}
            </Link>
            <Link href="/" className="btn-quiet">
              Back to Course Home
            </Link>
            <Link href="/course/overview" className="btn-quiet">
              Course overview
            </Link>
          </div>
        </section>

        {/* Conditional Open Mock Exam Review Suggestions — rendered ONLY when open */}
        {openReviewFlags.length > 0 && (
          <section
            aria-labelledby="topic-review-suggestions-heading"
            data-testid="topic-review-suggestions"
            className="panel mt-10 border-warn p-5 sm:p-6"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2
                id="topic-review-suggestions-heading"
                className="text-body font-medium text-warn"
              >
                Open Mock Exam review{' '}
                {openReviewFlags.length === 1 ? 'suggestion' : 'suggestions'}
              </h2>
              <span className="font-mono text-note text-ink-muted">
                Cleared at ≥ 80% unassisted
              </span>
            </div>
            <p className="mt-1.5 text-note text-ink-muted">
              Raised by a first Mock Exam attempt below 80%. Score ≥ 80% on this Task Statement in
              a Topic Test or a first attempt on a different Mock Exam form to clear it.
            </p>
            <ul className="mt-4 divide-y divide-line border-t border-line">
              {openReviewFlags.map((flag) => (
                <li
                  key={flag.taskStatementId}
                  data-testid={`topic-review-flag-row-${flag.taskStatementId}`}
                  className="flex flex-col gap-2 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                >
                  <div className="min-w-0">
                    <p className="text-ui font-medium text-ink break-words">
                      <span className="font-mono text-accent">
                        Task Statement {flag.taskStatementId}
                      </span>{' '}
                      · {flag.taskStatementTitle}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-4 font-mono text-note tabular-nums">
                    <span className="font-semibold text-warn">
                      {flag.lastCorrect}/{flag.lastTotal} ({formatAccuracyPct(flag.lastAccuracyPct)})
                    </span>
                    <Link
                      href={`/attempts/${encodeURIComponent(flag.sourceAttemptId)}/results`}
                      className="btn-quiet font-sans"
                    >
                      Source Mock Results
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {taskStatements.length > 0 && (
          <section
            aria-labelledby="topic-task-statements-heading"
            data-testid="topic-task-statements"
            className="mt-12 border-t border-line pt-8"
          >
            <h2 id="topic-task-statements-heading" className="text-ui font-medium text-ink-muted">
              Task Statements covered
            </h2>
            <ul className="mt-4 space-y-3">
              {taskStatements.map((ts) => (
                <li key={ts.taskStatementId} className="panel px-5 py-3.5">
                  <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                    <span className="font-mono text-note font-medium text-accent">
                      Task Statement {ts.taskStatementId}
                    </span>
                    {ts.isV12Addition && (
                      <span className="rounded border border-line bg-raised px-2 py-0.5 font-mono text-note text-ink-muted">
                        v1.2 addition
                      </span>
                    )}
                    <span className="text-ui font-medium text-ink">{ts.title}</span>
                  </div>
                  {ts.description && (
                    <p className="mt-1.5 text-note text-ink-muted">{ts.description}</p>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        <section
          aria-labelledby="topic-lessons-heading"
          data-testid="topic-lessons-section"
          className="mt-12 border-t border-line pt-10"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-4">
            <div>
              <h2 id="topic-lessons-heading" className="text-body font-medium text-ink">
                Lessons
              </h2>
              <p className="mt-1 text-note text-ink-faint">
                Tutor-led interactive instruction with verified official citations and Stage labs.
              </p>
            </div>
            <span className="font-mono text-note text-ink-faint tabular-nums">
              {lessons.length} {lessons.length === 1 ? 'Lesson' : 'Lessons'} · Unlocked
            </span>
          </div>

          <ul className="mt-5 divide-y divide-line border-y border-line">
            {lessons.map((lesson, idx) => {
              const statusMeta = getLessonStatusPresentation(lesson.status);
              const actionLabel =
                lesson.status === 'in_progress'
                  ? 'Continue Lesson'
                  : lesson.status === 'completed'
                    ? 'Review Lesson'
                    : 'Open Lesson';

              return (
                <li
                  key={lesson.lessonId}
                  data-testid={`topic-lesson-${lesson.lessonId}`}
                  className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                      <span className="font-mono text-note text-ink-faint tabular-nums">
                        {String(idx + 1).padStart(2, '0')}
                      </span>
                      <Link
                        href={lesson.href}
                        className="text-ui font-medium text-ink hover:text-accent hover:underline underline-offset-4"
                      >
                        {lesson.title}
                      </Link>
                      {lesson.isLab && (
                        <span className="rounded border border-line bg-raised px-2 py-0.5 font-mono text-note text-ink-muted">
                          Interactive Lab
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2">
                    <span
                      data-testid={`topic-lesson-status-${lesson.lessonId}`}
                      className={`font-mono text-note font-medium ${statusMeta.className}`}
                    >
                      {statusMeta.label}
                    </span>
                    <Link
                      href={lesson.href}
                      data-testid={`topic-lesson-link-${lesson.lessonId}`}
                      className="inline-flex min-h-10 items-center rounded-full border border-line px-4 py-1.5 text-ui font-medium text-ink hover:bg-raised"
                    >
                      {actionLabel}
                    </Link>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>

        <section
          aria-labelledby="topic-tests-heading"
          data-testid="topic-tests-section"
          className="mt-12 border-t border-line pt-10"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-4">
            <div>
              <h2 id="topic-tests-heading" className="text-body font-medium text-ink">
                Topic Tests
              </h2>
              <p className="mt-1 text-note text-ink-faint">
                Unassisted, untimed assessments that compute Topic Mastery (80% threshold). Always
                unlocked—no prerequisite Lesson locks.
              </p>
            </div>
            <span className="font-mono text-note text-ink-faint tabular-nums">
              {topicTests.length} {topicTests.length === 1 ? 'Topic Test' : 'Topic Tests'} ·
              Unlocked
            </span>
          </div>

          {topicTests.length > 0 ? (
            <ul className="mt-5 space-y-4">
              {topicTests.map((test) => (
                <li
                  key={test.formId}
                  data-testid={`topic-test-${test.formId}`}
                  className="panel flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                      {test.splitLabel && (
                        <span
                          data-testid={`topic-test-split-badge-${test.formId}`}
                          className="rounded border border-line bg-raised px-2 py-0.5 font-mono text-note font-medium text-accent"
                        >
                          {test.splitLabel}
                        </span>
                      )}
                      <h3 className="text-ui font-medium text-ink">{test.title}</h3>
                    </div>

                    {test.description && (
                      <p className="mt-1.5 text-note text-ink-muted">{test.description}</p>
                    )}

                    <p className="mt-2 font-mono text-note text-ink-faint tabular-nums">
                      {test.itemCount} {test.itemCount === 1 ? 'question' : 'questions'} · Untimed ·
                      Unassisted
                    </p>
                  </div>

                  <div className="shrink-0">
                    <Link
                      href={test.href}
                      data-testid={`topic-test-link-${test.formId}`}
                      className="inline-flex min-h-10 items-center rounded-full border border-line px-4 py-1.5 text-ui font-medium text-ink hover:bg-raised"
                    >
                      Open Topic Test
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-5 text-ui text-ink-muted">
              No Topic Tests are published for this Topic in the active Content Release yet.
            </p>
          )}
        </section>

        <section
          aria-labelledby="topic-past-attempts-heading"
          data-testid="topic-past-attempts-section"
          className="mt-12 border-t border-line pt-10"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-4">
            <div>
              <h2 id="topic-past-attempts-heading" className="text-body font-medium text-ink">
                Past submitted attempts
              </h2>
              <p className="mt-1 text-note text-ink-faint">
                Immutable deterministic $0 Results for every submitted Topic Test in this Topic.
                Abandoned attempts are excluded.
              </p>
            </div>
            <span className="font-mono text-note text-ink-faint tabular-nums">
              {pastAttempts.length}{' '}
              {pastAttempts.length === 1 ? 'submitted attempt' : 'submitted attempts'}
            </span>
          </div>

          {pastAttempts.length > 0 ? (
            <ul className="mt-5 divide-y divide-line border-y border-line">
              {pastAttempts.map((attempt) => {
                const scoreClass =
                  attempt.accuracyPct >= 80
                    ? 'text-ok'
                    : attempt.accuracyPct >= 65
                      ? 'text-warn'
                      : 'text-bad';
                return (
                  <li
                    key={attempt.attemptId}
                    data-testid={`topic-past-attempt-${attempt.attemptId}`}
                    className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between sm:gap-6"
                  >
                    <div className="min-w-0">
                      <p className="text-ui font-medium text-ink break-words">
                        {attempt.formTitle}
                      </p>
                      <p className="mt-1 font-mono text-note text-ink-faint tabular-nums">
                        {formatAttemptDate(attempt.submittedAt)} ·{' '}
                        {formatElapsedShort(attempt.elapsedSeconds)} elapsed
                      </p>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-x-5 gap-y-2">
                      <span
                        data-testid={`topic-past-attempt-score-${attempt.attemptId}`}
                        className={`font-mono text-note font-semibold tabular-nums ${scoreClass}`}
                      >
                        {formatAccuracyPct(attempt.accuracyPct)} ({attempt.correctCount} /{' '}
                        {attempt.totalItems})
                      </span>
                      {attempt.hasDebriefSession && (
                        <Link
                          href={attempt.debriefUrl}
                          data-testid={`topic-past-attempt-debrief-${attempt.attemptId}`}
                          className="btn-quiet"
                        >
                          Resume Debrief
                        </Link>
                      )}
                      <Link
                        href={attempt.resultsUrl}
                        data-testid={`topic-past-attempt-link-${attempt.attemptId}`}
                        className="inline-flex min-h-10 items-center rounded-full border border-line px-4 py-1.5 text-ui font-medium text-ink hover:bg-raised"
                      >
                        View Results
                      </Link>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p
              data-testid="topic-past-attempts-empty"
              className="mt-5 text-ui text-ink-muted"
            >
              No submitted Topic Test attempts yet.
            </p>
          )}
        </section>
      </main>
    </div>
  );
}
