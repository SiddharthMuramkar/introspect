'use client';

import React, { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { ExternalLink, Flag, MessageSquare } from 'lucide-react';
import { TopNav } from '@/components/chrome/TopNav';
import { PlainMarkdown } from '@/components/assessments/PlainMarkdown';
import type {
  AttemptResultsDTO,
  ResultsFilterTab,
  ResultsItemDTO,
} from '@/lib/assessments/types';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import {
  formatAccuracyPct,
  type MasteryBand,
  type MasteryDeltaEntryDTO,
  type MasterySummaryDTO,
} from '@/lib/mastery/types';

export interface TopicTestResultsViewProps {
  results: AttemptResultsDTO;
  learnerEmail: string | null;
  /** Optional server-provided flag indicating an existing 1-to-1 Debrief session. */
  hasExistingDebrief?: boolean;
  /** Non-breaking extension slot for Ticket #34's opt-in Debrief CTA. */
  debriefActionSlot?: React.ReactNode;
  /** Non-breaking per-item extension hook for Ticket #34's "Ask Tutor in Debrief" jump. */
  renderItemActions?: (item: ResultsItemDTO) => React.ReactNode;
}

export function formatElapsedTime(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return 'Just now';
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

function getBandTextClass(band: MasteryBand): string {
  switch (band) {
    case 'mastered':
      return 'text-ok';
    case 'developing':
      return 'text-accent';
    case 'needs_review':
      return 'text-bad';
    case 'not_started':
    default:
      return 'text-ink-muted';
  }
}

function getAccuracyTextClass(pct: number): string {
  if (pct >= 80) return 'text-ok';
  if (pct >= 65) return 'text-warn';
  return 'text-bad';
}

function formatMasterySnapshotInline(snap: MasterySummaryDTO): string {
  if (snap.band === 'not_started' || snap.accuracyPct === null) {
    return snap.bandLabel;
  }
  return `${snap.bandLabel} (${formatAccuracyPct(snap.accuracyPct)})`;
}

function MasteryDeltaRow({
  label,
  entry,
  testId,
}: {
  label: string;
  entry: MasteryDeltaEntryDTO;
  testId: string;
}) {
  return (
    <div
      data-testid={testId}
      className="flex flex-col gap-1.5 rounded-lg border border-line bg-raised px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
    >
      <div className="min-w-0">
        <p className="text-note text-ink-faint">{label}</p>
        <p className="mt-0.5 text-ui font-medium text-ink break-words">{entry.title}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2 font-mono text-note tabular-nums">
        <span className={getBandTextClass(entry.before.band)}>
          {formatMasterySnapshotInline(entry.before)}
        </span>
        <span aria-hidden="true" className="text-ink-faint">
          →
        </span>
        <span className={`font-semibold ${getBandTextClass(entry.after.band)}`}>
          {formatMasterySnapshotInline(entry.after)}
        </span>
        <span className="text-ink-faint">
          · {entry.after.coveredSlots}/{entry.after.requiredSlots} slots
        </span>
      </div>
    </div>
  );
}

/**
 * Deterministic $0 Topic Test Results view.
 * Strictly ZERO A2UI runtime imports and ZERO raw HTML injection.
 */
export function TopicTestResultsView({
  results,
  learnerEmail,
  hasExistingDebrief: initialHasExistingDebrief = false,
  debriefActionSlot,
  renderItemActions,
}: TopicTestResultsViewProps) {
  const [activeFilter, setActiveFilter] = useState<ResultsFilterTab>(results.defaultFilter);
  const [hasExistingDebrief, setHasExistingDebrief] = useState<boolean>(initialHasExistingDebrief);

  // Lightweight read-only $0 check to update CTA label ("Resume Debrief") when a Debrief exists
  useEffect(() => {
    if (debriefActionSlot || initialHasExistingDebrief) return;
    let cancelled = false;
    fetch(`/api/debrief?attemptId=${encodeURIComponent(results.attemptId)}`, {
      cache: 'no-store',
      credentials: 'same-origin',
    })
      .then((res) => (res.ok ? (res.json() as Promise<{ exists?: boolean }>) : null))
      .then((data) => {
        if (!cancelled && data?.exists) {
          setHasExistingDebrief(true);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [results.attemptId, debriefActionSlot, initialHasExistingDebrief]);

  const visibleItems = useMemo(() => {
    if (activeFilter === 'missed') {
      return results.items.filter((item) => !item.isCorrect);
    }
    if (activeFilter === 'flagged') {
      return results.items.filter((item) => item.flagged);
    }
    return results.items;
  }, [activeFilter, results.items]);

  const primaryCtaHref = results.topicUrl ?? results.returnUrl;
  const primaryCtaLabel = results.topicUrl ? 'Back to Topic' : 'Retake Topic Test';

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <TopNav learnerEmail={learnerEmail} />

      <main
        data-testid="attempt-results-view"
        data-debrief-url={results.debriefUrl}
        data-default-filter={results.defaultFilter}
        className="mx-auto w-full max-w-4xl px-5 py-10 sm:px-8 sm:py-14"
      >
        <nav aria-label="Breadcrumb" className="text-note text-ink-faint">
          <ol className="flex flex-wrap items-center gap-2">
            <li>
              <Link href="/" className="hover:text-ink hover:underline underline-offset-4">
                Course Home
              </Link>
            </li>
            {results.topicUrl && (
              <>
                <li aria-hidden="true">/</li>
                <li>
                  <Link
                    href={results.topicUrl}
                    className="hover:text-ink hover:underline underline-offset-4"
                  >
                    {results.topicTitle || results.topicId}
                  </Link>
                </li>
              </>
            )}
            <li aria-hidden="true">/</li>
            <li aria-current="page" className="text-ink">
              Results
            </li>
          </ol>
        </nav>

        {/* Hero & Summary Metrics */}
        <section aria-labelledby="results-headline" className="mt-6">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 font-mono text-note">
            <span className="text-ok">
              Submitted · {formatTimestamp(results.submittedAt ?? results.gradedAt)}
            </span>
            <span
              data-testid="results-deterministic-badge"
              className="rounded border border-line bg-raised px-2 py-0.5 text-ink-muted"
            >
              {results.deterministicCostLabel}
            </span>
          </div>

          <h1
            id="results-headline"
            className="mt-3 font-display text-display text-balance text-ink"
          >
            {results.title}
          </h1>

          <p className="mt-3 max-w-[62ch] text-lead text-ink-muted">
            Graded deterministically from pinned item revisions and server-only answer keys.
            Unassisted lock released — Tutor-led Lessons and Stage widgets are unlocked again.
          </p>

          <dl
            data-testid="results-score-summary"
            className="panel mt-8 grid grid-cols-2 gap-5 p-5 sm:grid-cols-4"
          >
            <div>
              <dt className="text-note text-ink-faint">Overall score</dt>
              <dd
                data-testid="results-accuracy-pct"
                className={`mt-1 font-mono text-lead font-semibold tabular-nums ${getAccuracyTextClass(
                  results.accuracyPct
                )}`}
              >
                {formatAccuracyPct(results.accuracyPct)}
              </dd>
              <p
                data-testid="results-correct-summary"
                className="mt-0.5 font-mono text-note text-ink-muted tabular-nums"
              >
                {results.correctCount} / {results.totalItems} correct
              </p>
            </div>

            <div>
              <dt className="text-note text-ink-faint">Elapsed time</dt>
              <dd
                data-testid="results-elapsed-time"
                className="mt-1 font-mono text-lead font-medium text-ink tabular-nums"
              >
                {formatElapsedTime(results.elapsedSeconds)}
              </dd>
              <p className="mt-0.5 text-note text-ink-faint">Untimed sitting</p>
            </div>

            <div>
              <dt className="text-note text-ink-faint">Answered</dt>
              <dd
                data-testid="results-answered-summary"
                className="mt-1 font-mono text-lead font-medium text-ink tabular-nums"
              >
                {results.answeredCount} / {results.totalItems}
              </dd>
              {results.unansweredCount > 0 ? (
                <p
                  data-testid="results-unanswered-note"
                  className="mt-0.5 text-note text-warn tabular-nums"
                >
                  {results.unansweredCount} blank (incorrect)
                </p>
              ) : (
                <p className="mt-0.5 text-note text-ink-faint">All items answered</p>
              )}
            </div>

            <div>
              <dt className="text-note text-ink-faint">Tutor access</dt>
              <dd className="mt-1 font-mono text-lead font-medium text-ok">Unlocked</dd>
              <p className="mt-0.5 text-note text-ink-faint">Lessons &amp; Stage ready</p>
            </div>
          </dl>

          {/* Actions Bar — strictly ONE filled .btn-primary */}
          <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-3">
            <Link
              href={primaryCtaHref}
              data-testid="results-primary-cta"
              className="btn-primary btn-lg max-w-full shrink whitespace-normal text-center"
            >
              {primaryCtaLabel}
            </Link>

            {debriefActionSlot ?? (
              <Link
                href={results.debriefUrl}
                data-testid="results-open-debrief-cta"
                className="btn-secondary max-w-full shrink whitespace-normal text-center"
              >
                {hasExistingDebrief ? 'Resume Debrief' : 'Open Debrief with Tutor'}
              </Link>
            )}

            <Link
              href={results.returnUrl}
              data-testid="results-retake-link"
              className="btn-secondary max-w-full shrink whitespace-normal text-center"
            >
              Retake Topic Test
            </Link>

            <Link href="/" data-testid="results-course-home-link" className="btn-quiet">
              Course Home
            </Link>
          </div>
        </section>

        {/* Mastery Delta Banner */}
        {results.masteryDelta.appliesToMastery &&
          (results.masteryDelta.topic || results.masteryDelta.examDomain) && (
            <section
              aria-labelledby="mastery-delta-heading"
              data-testid="results-mastery-delta"
              className="panel mt-10 p-5"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="mastery-delta-heading" className="text-body font-medium text-ink">
                  Mastery impact
                </h2>
                <span className="font-mono text-note text-ink-faint">
                  Topic Test evidence · 80% Mastered bar
                </span>
              </div>

              <div className="mt-4 space-y-3">
                {results.masteryDelta.topic && (
                  <MasteryDeltaRow
                    label="Topic Mastery"
                    entry={results.masteryDelta.topic}
                    testId="mastery-delta-topic"
                  />
                )}
                {results.masteryDelta.examDomain && (
                  <MasteryDeltaRow
                    label="Exam Domain Mastery"
                    entry={results.masteryDelta.examDomain}
                    testId="mastery-delta-domain"
                  />
                )}
              </div>
            </section>
          )}

        {/* Topic & Task Statement Breakdown */}
        {(results.topicBreakdown.length > 0 || results.taskStatementBreakdown.length > 0) && (
          <section
            aria-labelledby="breakdown-heading"
            data-testid="results-breakdown"
            className="mt-12 border-t border-line pt-10"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 id="breakdown-heading" className="text-body font-medium text-ink">
                  Topic &amp; Task Statement breakdown
                </h2>
                <p className="mt-1 text-note text-ink-faint">
                  Any Topic or Task Statement below 80% is highlighted for targeted follow-up.
                </p>
              </div>
              <span className="font-mono text-note text-ink-faint">Threshold: 80%</span>
            </div>

            {results.topicBreakdown.length > 0 && (
              <div className="mt-5">
                <h3 className="text-note font-medium text-ink-muted">By Topic</h3>
                <ul className="mt-2.5 space-y-2">
                  {results.topicBreakdown.map((row) => (
                    <li
                      key={row.topicId}
                      data-testid={`topic-breakdown-${row.topicId}`}
                      data-below-threshold={row.belowThreshold ? 'true' : 'false'}
                      className={`panel flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 ${
                        row.belowThreshold ? 'border-warn' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-ui font-medium text-ink break-words">{row.title}</p>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-3 font-mono text-note tabular-nums">
                        <span className="text-ink">
                          {row.correct} / {row.total}
                        </span>
                        <span className={`font-semibold ${getAccuracyTextClass(row.accuracyPct)}`}>
                          {formatAccuracyPct(row.accuracyPct)}
                        </span>
                        {row.belowThreshold ? (
                          <span className="rounded border border-warn bg-raised px-2 py-0.5 text-warn">
                            Below 80%
                          </span>
                        ) : (
                          <span className="rounded border border-line bg-raised px-2 py-0.5 text-ok">
                            On target
                          </span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {results.taskStatementBreakdown.length > 0 && (
              <div className="mt-6">
                <h3 className="text-note font-medium text-ink-muted">By Task Statement</h3>
                <ul className="mt-2.5 space-y-2">
                  {results.taskStatementBreakdown.map((row) => (
                    <li
                      key={row.taskStatementId}
                      data-testid={`ts-breakdown-${row.taskStatementId}`}
                      data-below-threshold={row.belowThreshold ? 'true' : 'false'}
                      className={`panel flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 ${
                        row.belowThreshold ? 'border-warn' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                          <span className="font-mono text-note font-medium text-accent">
                            Task Statement {row.taskStatementId}
                          </span>
                          <span className="text-ui text-ink break-words">{row.title}</span>
                        </div>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-3 font-mono text-note tabular-nums">
                        <span className="text-ink">
                          {row.correct} / {row.total}
                        </span>
                        <span className={`font-semibold ${getAccuracyTextClass(row.accuracyPct)}`}>
                          {formatAccuracyPct(row.accuracyPct)}
                        </span>
                        {row.belowThreshold ? (
                          <span className="rounded border border-warn bg-raised px-2 py-0.5 text-warn">
                            Below 80%
                          </span>
                        ) : (
                          <span className="rounded border border-line bg-raised px-2 py-0.5 text-ok">
                            On target
                          </span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        )}

        {/* Question-by-Question Inspector */}
        <section
          aria-labelledby="question-inspector-heading"
          data-testid="results-question-inspector"
          className="mt-12 border-t border-line pt-10"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 id="question-inspector-heading" className="text-body font-medium text-ink">
                Question inspection
              </h2>
              <p className="mt-1 text-note text-ink-faint">
                Pinned stems, all option rationales, and verified official documentation links from
                your attempt revision.
              </p>
            </div>

            <div
              role="tablist"
              aria-label="Filter graded questions"
              className="flex flex-wrap items-center gap-5 border-b border-line"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeFilter === 'missed'}
                aria-pressed={activeFilter === 'missed'}
                data-testid="results-filter-missed"
                onClick={() => setActiveFilter('missed')}
                className="tab"
              >
                Missed ({results.missedCount})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeFilter === 'all'}
                aria-pressed={activeFilter === 'all'}
                data-testid="results-filter-all"
                onClick={() => setActiveFilter('all')}
                className="tab"
              >
                All ({results.totalItems})
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeFilter === 'flagged'}
                aria-pressed={activeFilter === 'flagged'}
                data-testid="results-filter-flagged"
                onClick={() => setActiveFilter('flagged')}
                className="tab"
              >
                Flagged ({results.flaggedCount})
              </button>
            </div>
          </div>

          {visibleItems.length === 0 ? (
            <div
              data-testid="results-filter-empty"
              className="panel mt-6 p-6 text-ui text-ink-muted"
            >
              {activeFilter === 'missed'
                ? 'Zero missed questions — every item was answered correctly.'
                : activeFilter === 'flagged'
                  ? 'You did not flag any questions during this attempt.'
                  : 'No questions available.'}
            </div>
          ) : (
            <ol className="mt-6 space-y-6">
              {visibleItems.map((item) => {
                const verifiedRefs = item.sourceRefs.filter((ref) =>
                  isAllowedOfficialUrl(ref.url)
                );
                const statusLabel = item.isCorrect
                  ? 'Correct'
                  : item.isUnanswered
                    ? 'Unanswered'
                    : 'Incorrect';
                const statusClass = item.isCorrect
                  ? 'text-ok'
                  : item.isUnanswered
                    ? 'text-warn'
                    : 'text-bad';

                return (
                  <li
                    key={item.itemPosition}
                    data-testid={`results-item-${item.itemPosition}`}
                    data-result={
                      item.isCorrect ? 'correct' : item.isUnanswered ? 'unanswered' : 'incorrect'
                    }
                    className="panel p-5 sm:p-6"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                      <div className="flex flex-wrap items-center gap-2.5 font-mono text-note">
                        <span className="font-semibold text-ink tabular-nums">
                          Question {item.itemPosition + 1}
                        </span>
                        <span className="text-ink-faint">·</span>
                        <span className="text-accent">
                          Task Statement {item.primaryTaskStatementId}
                        </span>
                        {item.flagged && (
                          <span className="inline-flex items-center gap-1 rounded border border-warn bg-raised px-2 py-0.5 text-warn">
                            <Flag aria-hidden="true" className="size-3" />
                            Flagged
                          </span>
                        )}
                      </div>

                      <span className={`font-mono text-note font-semibold ${statusClass}`}>
                        {statusLabel}
                      </span>
                    </div>

                    <div className="mt-4 text-body text-ink">
                      <PlainMarkdown text={item.stemMarkdown} />
                    </div>

                    <p
                      data-testid={`results-item-pick-summary-${item.itemPosition}`}
                      className="mt-4 font-mono text-note text-ink-muted"
                    >
                      Your answer:{' '}
                      <span className={item.isCorrect ? 'text-ok font-semibold' : 'text-bad font-semibold'}>
                        {item.selectedDisplayLetter ?? 'Unanswered (graded incorrect)'}
                      </span>{' '}
                      · Correct answer:{' '}
                      <span className="font-semibold text-ok">{item.correctDisplayLetter}</span>
                    </p>

                    {/* All Options + Pinned Per-Option Rationales */}
                    <ul className="mt-4 space-y-3">
                      {item.options.map((opt) => {
                        const borderClass = opt.isCorrect
                          ? 'border-ok bg-raised'
                          : opt.isSelected
                            ? 'border-bad bg-raised'
                            : 'border-line bg-canvas';

                        return (
                          <li
                            key={opt.optionId}
                            data-testid={`results-option-${item.itemPosition}-${opt.displayLetter}`}
                            data-is-correct={opt.isCorrect ? 'true' : 'false'}
                            data-is-selected={opt.isSelected ? 'true' : 'false'}
                            className={`rounded-lg border p-3.5 ${borderClass}`}
                          >
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
                                <span className="font-mono text-ui font-semibold text-accent">
                                  {opt.displayLetter}.
                                </span>
                                <div className="min-w-0 flex-1 text-ui text-ink">
                                  <PlainMarkdown text={opt.textMarkdown} />
                                </div>
                              </div>

                              <div className="flex shrink-0 flex-wrap items-center gap-1.5 font-mono text-note">
                                {opt.isSelected && (
                                  <span
                                    className={`rounded border px-2 py-0.5 ${
                                      opt.isCorrect
                                        ? 'border-ok bg-surface text-ok'
                                        : 'border-bad bg-surface text-bad'
                                    }`}
                                  >
                                    Your pick
                                  </span>
                                )}
                                {opt.isCorrect && (
                                  <span className="rounded border border-ok bg-surface px-2 py-0.5 text-ok">
                                    Correct answer
                                  </span>
                                )}
                              </div>
                            </div>

                            {opt.rationale && (
                              <p
                                data-testid={`option-rationale-${item.itemPosition}-${opt.displayLetter}`}
                                className="mt-2.5 border-t border-line pt-2 text-note text-ink-muted break-words"
                              >
                                <span className="font-mono text-ink-faint">Rationale: </span>
                                {opt.rationale}
                              </p>
                            )}
                          </li>
                        );
                      })}
                    </ul>

                    {/* Explanation Summary */}
                    {item.explanationSummary && (
                      <div className="mt-4 rounded-lg border border-line bg-raised p-4">
                        <p className="font-mono text-note text-ink-faint">Summary</p>
                        <p className="mt-1 text-ui text-ink break-words">
                          {item.explanationSummary}
                        </p>
                      </div>
                    )}

                    {/* Verified Official Documentation Links */}
                    {verifiedRefs.length > 0 && (
                      <div
                        data-testid={`results-item-sources-${item.itemPosition}`}
                        className="mt-4 border-t border-line pt-3.5"
                      >
                        <p className="font-mono text-note text-ink-faint">
                          Verified official documentation
                        </p>
                        <ul className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
                          {verifiedRefs.map((ref) => (
                            <li key={ref.url}>
                              <a
                                href={ref.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                data-testid={`results-source-link-${item.itemPosition}`}
                                className="inline-flex items-center gap-1.5 text-note font-medium text-accent underline underline-offset-4 hover:text-accent-hover break-all"
                              >
                                <span>{ref.label}</span>
                                <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
                              </a>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="mt-4 border-t border-line pt-3.5">
                      {renderItemActions ? (
                        renderItemActions(item)
                      ) : (
                        <Link
                          href={`${results.debriefUrl}?focusItem=${item.itemPosition}`}
                          data-testid={`ask-tutor-debrief-${item.itemPosition}`}
                          className="btn-secondary inline-flex items-center gap-2 text-note"
                        >
                          <MessageSquare aria-hidden="true" className="size-4 shrink-0" />
                          <span>Ask Tutor in Debrief</span>
                        </Link>
                      )}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </main>
    </div>
  );
}
