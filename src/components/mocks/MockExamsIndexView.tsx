import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav } from '@/components/chrome/TopNav';
import {
  formatExamObjectiveLabel,
  formatLearnerTitle,
  formatMockExamName,
  getExamDomainPlainLine,
} from '@/lib/course/learner-copy';
import { formatAccuracyPct } from '@/lib/mastery/types';
import { formatRemainingTime } from '@/lib/mocks/format-remaining';
import {
  analyzeMockExamScenarios,
  formatMockExamScenarioLine,
  formatMockIndexReassuranceNote,
} from '@/lib/mocks/scenarios';
import type { MockExamIndexDTO } from '@/lib/mocks/types';

export interface MockExamsIndexViewProps {
  data: MockExamIndexDTO;
  learnerEmail: string | null;
}

function getAccuracyColor(pct: number): string {
  if (pct >= 80) return 'text-ok';
  if (pct >= 65) return 'text-accent';
  return 'text-bad';
}

function getAccuracyBarClass(pct: number): string {
  if (pct >= 80) return 'bg-ok';
  if (pct >= 65) return 'bg-accent';
  return 'bg-bad';
}

export function MockExamsIndexView({ data, learnerEmail }: MockExamsIndexViewProps) {
  const { mocks, activeAttempt, openReviewFlags } = data;

  const scenarioAnalysis = analyzeMockExamScenarios({
    mocks: mocks.map((m) => ({
      formId: m.formId,
      stableFormId: m.stableFormId,
      displayOrder: m.displayOrder,
      isSubmitted: m.firstAttempt !== null,
      scenarios: m.scenarios,
      mock: m,
    })),
    practicedScenarioArchetypes: data.practicedScenarioArchetypes,
  });

  const suggestedMock = scenarioAnalysis.suggestedMock?.mock ?? null;
  const nextUntakenMock = suggestedMock ?? mocks[0] ?? null;
  const highlightedNextMockId = !activeAttempt ? (suggestedMock?.formId ?? null) : null;
  const nextMockTitle = nextUntakenMock
    ? formatMockExamName({
        displayOrder: nextUntakenMock.displayOrder,
        stableFormId: nextUntakenMock.stableFormId,
        formId: nextUntakenMock.formId,
        rawTitle: nextUntakenMock.title,
      })
    : 'Mock exam 1';

  const reassuranceNote = formatMockIndexReassuranceNote({
    suggestedMockTitle: suggestedMock ? nextMockTitle : null,
    suggestedNewScenarioCount: scenarioAnalysis.suggestedNewScenarioCount,
    hasSubmittedAnyMock: scenarioAnalysis.hasSubmittedAnyMock,
  });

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
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <TopNav learnerEmail={learnerEmail} />

      <main
        id="main-content"
        tabIndex={-1}
        data-testid="mock-exams-index-view"
        className="page flex-1 py-8 sm:py-10 focus:outline-none"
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
                {reassuranceNote}
              </p>
            )}
          </div>
        </section>

        <section aria-label="Mock exams list" className="mt-8 max-w-3xl">
          <ul className="space-y-2.5">
            {mocks.map((mock) => {
              const plainTitle = formatMockExamName({
                displayOrder: mock.displayOrder,
                stableFormId: mock.stableFormId,
                formId: mock.formId,
                rawTitle: mock.title,
              });
              const taken = mock.firstAttempt !== null;
              const cardActiveAttempt =
                mock.activeAttempt ??
                (activeAttempt &&
                activeAttempt.formKind === 'mock_exam' &&
                activeAttempt.formId === mock.formId
                  ? activeAttempt
                  : null);
              const isActiveCard = cardActiveAttempt !== null;
              const isNext = !isActiveCard && highlightedNextMockId === mock.formId;
              const isSingleLinkRow = !taken && !isActiveCard;
              const scenarioLine = formatMockExamScenarioLine(
                scenarioAnalysis.scenariosByFormId.get(mock.formId) ?? []
              );
              const resumeHref = cardActiveAttempt
                ? cardActiveAttempt.resumeUrl ||
                  `/attempts/${encodeURIComponent(cardActiveAttempt.attemptId)}`
                : mock.href;

              if (isSingleLinkRow) {
                return (
                  <li
                    key={mock.formId}
                    data-testid={`mock-index-card-${mock.formId}`}
                    className={`rounded-xl border transition-colors ${
                      isNext
                        ? 'border-accent/40 bg-accent/[0.04]'
                        : 'border-line bg-surface'
                    }`}
                  >
                    <Link
                      href={mock.href}
                      aria-label={`Open ${plainTitle.toLowerCase()}`}
                      className="group block rounded-xl px-4 py-3.5 transition-colors hover:bg-raised/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                    >
                      <span className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
                        <span className="text-body font-medium text-ink transition-colors group-hover:text-accent group-hover:underline underline-offset-4">
                          {plainTitle}
                        </span>
                        <span
                          data-testid={`mock-index-open-${mock.formId}`}
                          className="btn-quiet shrink-0"
                        >
                          Open
                        </span>
                      </span>
                      {scenarioLine && (
                        <span
                          data-testid={`mock-index-scenarios-${mock.formId}`}
                          className="mt-1 block text-note text-ink-faint"
                        >
                          {scenarioLine}
                        </span>
                      )}
                    </Link>
                  </li>
                );
              }

              return (
                <li
                  key={mock.formId}
                  data-testid={`mock-index-card-${mock.formId}`}
                  className={`rounded-xl border px-4 py-3.5 transition-colors ${
                    isActiveCard
                      ? 'border-warn/45 bg-warn/[0.04]'
                      : isNext
                        ? 'border-accent/40 bg-accent/[0.04]'
                        : 'border-line bg-surface'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                      <Link
                        href={mock.href}
                        className="text-body font-medium text-ink transition-colors hover:text-accent hover:underline underline-offset-4"
                      >
                        {plainTitle}
                      </Link>
                      {cardActiveAttempt && (
                        <>
                          <span
                            data-testid={`mock-index-in-progress-${mock.formId}`}
                            className="tag border-warn/45 bg-warn/10 text-warn"
                          >
                            In progress
                          </span>
                          {typeof cardActiveAttempt.remainingSeconds === 'number' && (
                            <span
                              data-testid={`mock-index-remaining-${mock.formId}`}
                              className="text-note text-ink-muted tabular-nums"
                            >
                              {formatRemainingTime(cardActiveAttempt.remainingSeconds)}
                            </span>
                          )}
                        </>
                      )}
                      {mock.firstAttempt && (
                        <span className="inline-flex items-baseline gap-1.5">
                          <span
                            data-testid={`mock-index-first-score-${mock.formId}`}
                            className={`text-ui font-semibold tabular-nums ${getAccuracyColor(
                              mock.firstAttempt.overallAccuracyPct
                            )}`}
                          >
                            {formatAccuracyPct(mock.firstAttempt.overallAccuracyPct)}
                          </span>
                          <span className="text-note text-ink-faint">First attempt</span>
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
                      {cardActiveAttempt ? (
                        <Link
                          href={resumeHref}
                          data-testid={`mock-index-open-${mock.formId}`}
                          aria-label={`Resume ${plainTitle.toLowerCase()}`}
                          className="btn-quiet text-warn hover:text-warn"
                        >
                          Resume
                        </Link>
                      ) : (
                        <Link
                          href={mock.href}
                          data-testid={`mock-index-open-${mock.formId}`}
                          aria-label={`Open ${plainTitle.toLowerCase()}`}
                          className="btn-quiet"
                        >
                          Open
                        </Link>
                      )}
                    </div>
                  </div>

                  {scenarioLine && (
                    <p
                      data-testid={`mock-index-scenarios-${mock.formId}`}
                      className="mt-1 text-note text-ink-faint"
                    >
                      {scenarioLine}
                    </p>
                  )}

                  {mock.firstAttempt && mock.firstAttempt.domainBreakdown.length > 0 && (
                    <details
                      data-testid={`mock-index-area-scores-${mock.formId}`}
                      className="group mt-2.5 border-t border-line/70 pt-2"
                    >
                      <summary className="flex items-center justify-between gap-2 py-1 text-note text-ink-faint select-none list-none hover:text-ink sm:py-0.5 [&::-webkit-details-marker]:hidden">
                        <span>Scores by exam area</span>
                        <ChevronDown
                          aria-hidden="true"
                          className="size-3.5 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
                        />
                      </summary>
                      <ul
                        aria-label={`${plainTitle} exam area scores`}
                        className="mt-2.5 grid grid-cols-1 gap-x-6 gap-y-3 pb-1 text-note sm:grid-cols-2"
                      >
                        {mock.firstAttempt.domainBreakdown.map((d) => {
                          const plainLine = getExamDomainPlainLine(d.domainId);
                          const pctWidth = Math.max(0, Math.min(100, d.accuracyPct));
                          return (
                            <li key={d.domainId} className="min-w-0">
                              <div className="flex items-baseline justify-between gap-3 tabular-nums">
                                <span className="min-w-0 break-words font-medium text-ink-muted">
                                  {d.title}
                                </span>
                                <span
                                  className={`shrink-0 font-semibold ${getAccuracyColor(
                                    d.accuracyPct
                                  )}`}
                                >
                                  {formatAccuracyPct(d.accuracyPct)}
                                </span>
                              </div>
                              {plainLine && (
                                <p className="mt-0.5 text-note text-ink-faint">{plainLine}</p>
                              )}
                              <div
                                aria-hidden="true"
                                className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-raised"
                              >
                                <div
                                  className={`h-full rounded-full ${getAccuracyBarClass(
                                    d.accuracyPct
                                  )}`}
                                  style={{ width: `${pctWidth}%` }}
                                />
                              </div>
                            </li>
                          );
                        })}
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
              className="group panel border-warn/45 bg-warn/[0.04] px-5 py-3.5"
            >
              <summary className="flex items-center justify-between gap-3 py-1 text-ui font-medium text-ink select-none list-none [&::-webkit-details-marker]:hidden">
                <span className="inline-flex items-center gap-2.5">
                  <span>What to review</span>
                  <span className="tag border-warn/45 bg-warn/10 text-warn tabular-nums">
                    {openReviewFlags.length}
                  </span>
                </span>
                <ChevronDown
                  aria-hidden="true"
                  className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
                />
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
                      <span className={`font-semibold ${getAccuracyColor(flag.lastAccuracyPct)}`}>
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
