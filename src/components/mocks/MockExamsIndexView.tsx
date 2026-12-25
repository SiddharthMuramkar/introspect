import Link from 'next/link';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import {
  formatExamObjectiveLabel,
  formatLearnerTitle,
  formatMockExamName,
} from '@/lib/course/learner-copy';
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
  const { mocks, activeAttempt, openReviewFlags } = data;

  const nextUntakenMock = mocks.find((m) => m.firstAttempt === null) ?? mocks[0] ?? null;
  const nextMockTitle = nextUntakenMock
    ? formatMockExamName({
        displayOrder: nextUntakenMock.displayOrder,
        stableFormId: nextUntakenMock.stableFormId,
        formId: nextUntakenMock.formId,
        rawTitle: nextUntakenMock.title,
      })
    : 'Mock exam 1';

  const primaryCta = activeAttempt
    ? {
        label:
          activeAttempt.formKind === 'mock_exam'
            ? 'Resume mock exam'
            : 'Resume topic test',
        href:
          activeAttempt.resumeUrl ||
          `/attempts/${encodeURIComponent(activeAttempt.attemptId)}`,
      }
    : {
        label: `Open ${nextMockTitle.toLowerCase()}`,
        href: nextUntakenMock ? nextUntakenMock.href : '/mocks/mock-exam-1',
      };

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <TopNav learnerEmail={learnerEmail} />

      <main
        id="main-content"
        tabIndex={-1}
        data-testid="mock-exams-index-view"
        className="page py-8 sm:py-10 focus:outline-none"
      >
        <section aria-labelledby="mocks-index-headline" className="max-w-3xl">
          <h1
            id="mocks-index-headline"
            className="font-display text-display text-balance text-ink"
          >
            Mock exams
          </h1>
          <p className="mt-3 max-w-[62ch] text-lead text-ink-muted">
            Four full-length practice exams. Each is 60 questions in 120 minutes, without the Tutor.
          </p>

          <div className="mt-6">
            <Link
              href={primaryCta.href}
              data-testid="mocks-index-primary-cta"
              className="btn-primary btn-lg"
            >
              {primaryCta.label}
            </Link>
            {!activeAttempt && (
              <p
                data-testid="mocks-index-nothing-starts-note"
                className="mt-2.5 text-note text-ink-faint"
              >
                Nothing starts until you press Start.
              </p>
            )}
          </div>
        </section>

        <section aria-label="Mock exams list" className="mt-8 max-w-3xl">
          <ul className="divide-y divide-line border-y border-line">
            {mocks.map((mock) => {
              const plainTitle = formatMockExamName({
                displayOrder: mock.displayOrder,
                stableFormId: mock.stableFormId,
                formId: mock.formId,
                rawTitle: mock.title,
              });
              const taken = mock.firstAttempt !== null;

              return (
                <li
                  key={mock.formId}
                  data-testid={`mock-index-card-${mock.formId}`}
                  className="py-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
                    <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
                      <span className="text-body font-medium text-ink">{plainTitle}</span>
                      {mock.firstAttempt && (
                        <span
                          data-testid={`mock-index-first-score-${mock.formId}`}
                          className={`text-ui font-semibold tabular-nums ${getAccuracyColor(
                            mock.firstAttempt.overallAccuracyPct
                          )}`}
                        >
                          {formatAccuracyPct(mock.firstAttempt.overallAccuracyPct)}
                        </span>
                      )}
                      {taken && mock.practiceCount > 0 && (
                        <span
                          data-testid={`mock-index-practice-count-${mock.formId}`}
                          className="text-note text-ink-faint tabular-nums"
                        >
                          {mock.practiceCount}{' '}
                          {mock.practiceCount === 1 ? 'retake' : 'retakes'}
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-4">
                      {mock.firstAttempt && (
                        <Link
                          href={mock.firstAttempt.resultsUrl}
                          data-testid={`mock-index-first-results-${mock.formId}`}
                          aria-label={`Results for ${plainTitle.toLowerCase()}`}
                          className="btn-quiet"
                        >
                          Results
                        </Link>
                      )}
                      <Link
                        href={mock.href}
                        data-testid={`mock-index-open-${mock.formId}`}
                        aria-label={`Open ${plainTitle.toLowerCase()}`}
                        className="btn-quiet"
                      >
                        Open
                      </Link>
                    </div>
                  </div>

                  {mock.firstAttempt && mock.firstAttempt.domainBreakdown.length > 0 && (
                    <details
                      data-testid={`mock-index-area-scores-${mock.formId}`}
                      className="mt-1.5"
                    >
                      <summary className="py-1 text-note text-ink-faint hover:text-ink sm:py-0.5">
                        Scores by exam area
                      </summary>
                      <ul
                        aria-label={`${plainTitle} exam area scores`}
                        className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1.5 pb-1 text-note sm:grid-cols-2"
                      >
                        {mock.firstAttempt.domainBreakdown.map((d) => (
                          <li
                            key={d.domainId}
                            className="flex items-baseline justify-between gap-3 tabular-nums"
                          >
                            <span className="min-w-0 break-words text-ink-muted">{d.title}</span>
                            <span
                              className={`shrink-0 font-semibold ${getAccuracyColor(
                                d.accuracyPct
                              )}`}
                            >
                              {formatAccuracyPct(d.accuracyPct)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        </section>

        {openReviewFlags.length > 0 && (
          <section aria-label="What to review" className="mt-8 max-w-3xl">
            <details
              data-testid="mocks-index-open-flags"
              className="panel px-5 py-3.5"
            >
              <summary className="py-1 text-ui font-medium text-ink">
                What to review{' '}
                <span className="ml-1.5 text-note font-normal text-warn tabular-nums">
                  ({openReviewFlags.length})
                </span>
              </summary>
              <ul className="mt-3 divide-y divide-line border-t border-line">
                {openReviewFlags.map((flag) => (
                  <li
                    key={flag.taskStatementId}
                    className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                  >
                    <div className="min-w-0">
                      <Link
                        href={flag.topicHref || `/topics/${encodeURIComponent(flag.topicId)}`}
                        className="text-ui font-medium text-ink hover:text-accent hover:underline underline-offset-4"
                      >
                        {formatLearnerTitle(flag.topicTitle)}
                      </Link>
                      <p className="mt-0.5 text-note text-ink-faint">
                        {formatExamObjectiveLabel(flag.taskStatementId)}: {flag.taskStatementTitle}
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 text-note tabular-nums">
                      <span className="font-semibold text-warn">
                        {flag.lastCorrect} of {flag.lastTotal} right (
                        {formatAccuracyPct(flag.lastAccuracyPct)})
                      </span>
                      {flag.sourceAttemptId && (
                        <Link
                          href={`/attempts/${encodeURIComponent(flag.sourceAttemptId)}/results`}
                          className="btn-quiet text-note"
                        >
                          Results
                        </Link>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          </section>
        )}
      </main>
      <SiteFooter />
    </div>
  );
}
