import Link from 'next/link';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import { formatExamObjectiveLabel } from '@/lib/course/learner-copy';
import { formatAccuracyPct } from '@/lib/mastery/types';
import type { MockExamIndexDTO } from '@/lib/mocks/types';

export interface MockExamsIndexViewProps {
  data: MockExamIndexDTO;
  learnerEmail: string | null;
}

function getAccuracyColor(pct: number): string {
  if (pct >= 80) return 'text-ok';
  if (pct >= 65) return 'text-warn';
  return 'text-bad';
}

export function MockExamsIndexView({ data, learnerEmail }: MockExamsIndexViewProps) {
  const { mocks, activeAttempt, openReviewFlags, allDomainsMastered } = data;

  const firstUntouchedMock = mocks.find((m) => m.firstAttempt === null) ?? mocks[0];

  const primaryCta = activeAttempt
    ? {
        label:
          activeAttempt.formKind === 'mock_exam'
            ? `Resume ${activeAttempt.title}`
            : 'Resume active assessment',
        href: activeAttempt.resumeUrl,
      }
    : {
        label: firstUntouchedMock
          ? `Open ${firstUntouchedMock.title}`
          : 'Open Mock Exam 1',
        href: firstUntouchedMock ? firstUntouchedMock.href : '/mocks/mock-exam-1',
      };

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <TopNav learnerEmail={learnerEmail} />

      <main
        id="main-content"
        tabIndex={-1}
        data-testid="mock-exams-index-view"
        className="page py-10 sm:py-14 focus:outline-none"
      >
        <section aria-labelledby="mocks-index-headline" className="max-w-3xl">
          <p className="text-note text-ink-faint">4 timed mock exams</p>
          <h1
            id="mocks-index-headline"
            className="mt-3 font-display text-display text-balance text-ink"
          >
            Mock exams
          </h1>
          <p className="mt-4 max-w-[62ch] text-lead text-ink-muted">
            Four original 60-question, 4-scenario exams taken without the Tutor on a strict
            120-minute timer. Your first-attempt score is always kept, and practice retakes are
            unlimited.
          </p>

          <div className="mt-8">
            <Link
              href={primaryCta.href}
              data-testid="mocks-index-primary-cta"
              className="btn-primary btn-lg"
            >
              {primaryCta.label}
            </Link>
          </div>
          <div className="action-row mt-5">
            <Link href="/course" className="btn-quiet">
              Course Home
            </Link>
            <Link href="/course/overview" className="btn-quiet">
              About the exam
            </Link>
          </div>
        </section>

        {activeAttempt && (
          <section
            aria-label="Active assessment in progress"
            data-testid="mocks-index-active-banner"
            className="panel mt-10 border-warn p-5"
          >
            <p className="text-body font-medium text-ink">
              {activeAttempt.title} is currently in progress
            </p>
            <p className="mt-1 text-ui text-ink-muted">
              Only one test can run at a time. Resume or finish your active sitting before starting
              another mock exam.
            </p>
          </section>
        )}

        {openReviewFlags.length > 0 && (
          <section
            aria-labelledby="mocks-open-flags-heading"
            data-testid="mocks-index-open-flags"
            className="panel mt-10 border-warn p-5"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="mocks-open-flags-heading" className="text-title text-warn">
                Suggested exam objectives to review ({openReviewFlags.length})
              </h2>
              <span className="text-note text-ink-muted tabular-nums">
                Flagged from first mock exam attempts (&lt; 80%)
              </span>
            </div>
            <ul className="mt-3.5 divide-y divide-line border-t border-line">
              {openReviewFlags.map((flag) => (
                <li
                  key={flag.taskStatementId}
                  className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <Link
                      href={flag.topicHref}
                      className="text-ui font-medium text-ink hover:text-accent hover:underline underline-offset-4"
                    >
                      {formatExamObjectiveLabel(flag.taskStatementId)}: {flag.taskStatementTitle}
                    </Link>
                    <p className="text-note text-ink-faint">
                      {flag.domainTitle} · {flag.topicTitle}
                    </p>
                  </div>
                  <span className="text-note font-semibold text-warn tabular-nums">
                    {flag.lastCorrect}/{flag.lastTotal} ({formatAccuracyPct(flag.lastAccuracyPct)})
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section
          aria-labelledby="mocks-list-heading"
          className="mt-14 border-t border-line pt-10"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-4">
            <div>
              <h2 id="mocks-list-heading" className="text-title text-ink">
                All four mock exams
              </h2>
              <p className="mt-1 text-note text-ink-faint">
                {allDomainsMastered && openReviewFlags.length === 0
                  ? 'All five exam areas are mastered with no open review suggestions.'
                  : 'Mock exams 2–4 show a readiness note if you still have areas to review.'}
              </p>
            </div>
            <span className="text-note text-ink-faint tabular-nums">
              {mocks.filter((m) => m.firstAttempt !== null).length} / {mocks.length} first attempts
              completed
            </span>
          </div>

          <ul className="mt-6 space-y-5">
            {mocks.map((mock) => (
              <li
                key={mock.formId}
                data-testid={`mock-index-card-${mock.formId}`}
                className="panel p-5 sm:p-6"
              >
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <h3 className="text-body font-medium text-ink">{mock.title}</h3>
                      {mock.isColdBaselineForm && !mock.firstAttempt && (
                        <span className="tag text-accent">
                          Optional cold baseline
                        </span>
                      )}
                      {mock.activeAttempt && (
                        <span className="tag border-warn text-warn">
                          In progress
                        </span>
                      )}
                      {mock.firstAttempt && (
                        <span className="tag">
                          Retakes labeled Practice
                        </span>
                      )}
                    </div>

                    <p className="mt-2 max-w-[60ch] text-ui text-ink-muted">{mock.description}</p>

                    <p className="mt-2.5 text-note text-ink-faint tabular-nums">
                      {mock.itemCount} questions · {mock.scenarioCount}{' '}
                      {mock.scenarioCount === 1 ? 'scenario' : 'scenarios'} ·{' '}
                      {mock.timeLimitMinutes} minutes · Without the Tutor
                    </p>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-3">
                    {mock.activeAttempt && (
                      <Link
                        href={mock.activeAttempt.resumeUrl}
                        data-testid={`mock-index-resume-${mock.formId}`}
                        className="btn-secondary"
                      >
                        Resume attempt
                      </Link>
                    )}
                    <Link
                      href={mock.href}
                      data-testid={`mock-index-open-${mock.formId}`}
                      className="btn-secondary"
                    >
                      {mock.firstAttempt ? 'Open briefing / Practice' : 'Open briefing'}
                    </Link>
                  </div>
                </div>

                {/* First-attempt score + Per-Domain % + Practice count */}
                <div className="mt-4 border-t border-line pt-4">
                  {mock.firstAttempt ? (
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-note tabular-nums">
                          <span className="text-ink-faint">First attempt:</span>
                          <span
                            data-testid={`mock-index-first-score-${mock.formId}`}
                            className={`font-semibold ${getAccuracyColor(
                              mock.firstAttempt.overallAccuracyPct
                            )}`}
                          >
                            {formatAccuracyPct(mock.firstAttempt.overallAccuracyPct)} (
                            {mock.firstAttempt.overallCorrect}/{mock.firstAttempt.overallTotal})
                          </span>
                          {mock.firstAttempt.autoSubmittedOnExpiry && (
                            <span className="tag border-warn text-warn">
                              Auto-submitted on expiry
                            </span>
                          )}
                          <span
                            data-testid={`mock-index-practice-count-${mock.formId}`}
                            className="text-ink-muted"
                          >
                            · {mock.practiceCount}{' '}
                            {mock.practiceCount === 1 ? 'Practice retake' : 'Practice retakes'}
                          </span>
                        </div>

                        <Link
                          href={mock.firstAttempt.resultsUrl}
                          data-testid={`mock-index-first-results-${mock.formId}`}
                          className="btn-quiet"
                        >
                          First-attempt Results
                        </Link>
                      </div>

                      {mock.firstAttempt.domainBreakdown.length > 0 && (
                        <ul
                          aria-label={`${mock.title} first-attempt exam area scores`}
                          className="flex flex-wrap gap-2"
                        >
                          {mock.firstAttempt.domainBreakdown.map((d) => (
                            <li
                              key={d.domainId}
                              className="tag gap-1.5"
                            >
                              <span className="text-ink-muted">{d.title}</span>{' '}
                              <span className={`font-semibold ${getAccuracyColor(d.accuracyPct)}`}>
                                {formatAccuracyPct(d.accuracyPct)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  ) : (
                    <p
                      data-testid={`mock-index-unattempted-${mock.formId}`}
                      className="text-note text-ink-faint"
                    >
                      Not yet attempted · Your first graded score is always kept.
                    </p>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
