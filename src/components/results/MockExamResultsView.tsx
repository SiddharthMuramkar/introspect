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
import { formatAccuracyPct } from '@/lib/mastery/types';
import type { MockResultMetadataDTO } from '@/lib/mocks/types';

export interface MockExamResultsViewProps {
  results: AttemptResultsDTO;
  mockMeta: MockResultMetadataDTO;
  learnerEmail: string | null;
  /** Optional server-provided flag indicating an existing 1-to-1 Debrief session. */
  hasExistingDebrief?: boolean;
  /** Clean extension slot for Ticket #36 (Mock Exam Debrief CTA). */
  debriefActionSlot?: React.ReactNode;
  /** Clean per-item extension hook for Ticket #36 ("Ask Tutor in Debrief"). */
  renderItemActions?: (item: ResultsItemDTO) => React.ReactNode;
}

function formatElapsedTime(totalSeconds: number): string {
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

function getAccuracyTextClass(pct: number): string {
  if (pct >= 80) return 'text-ok';
  if (pct >= 65) return 'text-warn';
  return 'text-bad';
}

/**
 * Deterministic $0 Mock Exam Results view.
 * Strictly ZERO A2UI runtime imports, ZERO raw HTML injection, and ZERO Mastery distortion.
 */
export function MockExamResultsView({
  results,
  mockMeta,
  learnerEmail,
  hasExistingDebrief: initialHasExistingDebrief = false,
  debriefActionSlot,
  renderItemActions,
}: MockExamResultsViewProps) {
  const [activeFilter, setActiveFilter] = useState<ResultsFilterTab>(results.defaultFilter);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string>('all');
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

  const scenarioLabelById = useMemo(() => {
    const map = new Map<string, { number: number; title: string }>();
    mockMeta.scenarios.forEach((sc, idx) => {
      map.set(sc.scenarioId, { number: idx + 1, title: sc.title });
    });
    return map;
  }, [mockMeta.scenarios]);

  const scenarioScoreById = useMemo(() => {
    const map = new Map<string, { correct: number; total: number; accuracyPct: number }>();
    for (const row of mockMeta.scenarioBreakdown) {
      map.set(row.scenarioId, {
        correct: row.correct,
        total: row.total,
        accuracyPct: row.accuracyPct,
      });
    }
    return map;
  }, [mockMeta.scenarioBreakdown]);

  const scenarioScopedItems = useMemo(() => {
    if (selectedScenarioId === 'all') return results.items;
    return results.items.filter(
      (item) => mockMeta.itemScenarioByPosition[item.itemPosition] === selectedScenarioId
    );
  }, [mockMeta.itemScenarioByPosition, results.items, selectedScenarioId]);

  const scopedMissedCount = useMemo(
    () => scenarioScopedItems.filter((item) => !item.isCorrect).length,
    [scenarioScopedItems]
  );
  const scopedFlaggedCount = useMemo(
    () => scenarioScopedItems.filter((item) => item.flagged).length,
    [scenarioScopedItems]
  );

  const visibleItems = useMemo(() => {
    if (activeFilter === 'missed') {
      return scenarioScopedItems.filter((item) => !item.isCorrect);
    }
    if (activeFilter === 'flagged') {
      return scenarioScopedItems.filter((item) => item.flagged);
    }
    return scenarioScopedItems;
  }, [activeFilter, scenarioScopedItems]);

  const isExpiredAutoSubmit =
    mockMeta.autoSubmittedOnExpiry || results.status === 'expired';

  return (
    <div className="min-h-dvh bg-canvas text-ink">
      <TopNav learnerEmail={learnerEmail} />

      <main
        data-testid="mock-exam-results-view"
        data-attempt-kind={mockMeta.attemptKind}
        data-auto-submitted={isExpiredAutoSubmit ? 'true' : 'false'}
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
            <li aria-hidden="true">/</li>
            <li>
              <Link href="/mocks" className="hover:text-ink hover:underline underline-offset-4">
                Mock Exams
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li>
              <Link
                href={results.returnUrl}
                className="hover:text-ink hover:underline underline-offset-4"
              >
                {results.title}
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li aria-current="page" className="text-ink">
              Results
            </li>
          </ol>
        </nav>

        {/* Hero & Summary Metrics */}
        <section aria-labelledby="mock-results-headline" className="mt-6">
          <div className="flex flex-wrap items-center gap-2.5 font-mono text-note">
            <span
              data-testid="mock-results-attempt-kind-badge"
              data-attempt-kind={mockMeta.attemptKind}
              className={`rounded border px-2.5 py-0.5 font-medium ${
                mockMeta.isFirstAttempt
                  ? 'border-accent bg-raised text-accent'
                  : 'border-line bg-raised text-ink-muted'
              }`}
            >
              {mockMeta.isFirstAttempt ? 'First attempt' : 'Practice'}
            </span>
            <span className={isExpiredAutoSubmit ? 'text-warn' : 'text-ok'}>
              {isExpiredAutoSubmit ? 'Expired · Auto-submitted' : 'Submitted'} ·{' '}
              {formatTimestamp(results.submittedAt ?? results.gradedAt)}
            </span>
            <span
              data-testid="results-deterministic-badge"
              className="rounded border border-line bg-raised px-2 py-0.5 text-ink-muted"
            >
              {results.deterministicCostLabel}
            </span>
          </div>

          <h1
            id="mock-results-headline"
            className="mt-3 font-display text-display text-balance text-ink"
          >
            {results.title}
          </h1>

          <p className="mt-3 max-w-[64ch] text-lead text-ink-muted">
            {mockMeta.isFirstAttempt
              ? 'Your first-attempt Mock Exam score is preserved permanently and tracked separately from Topic Test Mastery. Unassisted Tutor lock is now released.'
              : 'Practice retake graded deterministically at $0. Your preserved first-attempt score, Topic Test Mastery, and review suggestions remain unchanged.'}
          </p>

          {/* Auto-Submit Notice on 120-Minute Expiry */}
          {isExpiredAutoSubmit && (
            <div
              role="status"
              data-testid="mock-results-expiry-notice"
              className="panel mt-6 border-warn p-5"
            >
              <p className="text-ui font-medium text-warn">
                Auto-submitted when the 120-minute timer expired
              </p>
              <p className="mt-1 text-note text-ink-muted">
                This attempt reached its server deadline and was finalized automatically from your
                server-confirmed answers (blanks graded incorrect). Your Tutor lock was released
                immediately.
              </p>
            </div>
          )}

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
              <p className="mt-0.5 text-note text-ink-faint">120:00 limit</p>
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
              <dt className="text-note text-ink-faint">Mastery impact</dt>
              <dd className="mt-1 font-mono text-lead font-medium text-ink">Separate</dd>
              <p className="mt-0.5 text-note text-ink-faint">Topic Mastery unchanged</p>
            </div>
          </dl>

          {/* Actions Bar — strictly ONE .btn-primary */}
          <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-3">
            <Link
              href="/"
              data-testid="results-course-home-link"
              className="btn-primary btn-lg"
            >
              Back to Course Home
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
              data-testid="results-practice-retake-link"
              className="btn-secondary"
            >
              Practice retake
            </Link>

            <Link href="/mocks" data-testid="results-all-mocks-link" className="btn-quiet">
              All Mock Exams
            </Link>
          </div>
        </section>

        {/* Per-Exam Domain % Breakdown */}
        {mockMeta.domainBreakdown.length > 0 && (
          <section
            aria-labelledby="mock-domain-breakdown-heading"
            data-testid="mock-results-domain-breakdown"
            className="mt-12 border-t border-line pt-10"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 id="mock-domain-breakdown-heading" className="text-body font-medium text-ink">
                  Exam Domain breakdown
                </h2>
                <p className="mt-1 text-note text-ink-faint">
                  Percent correct across all five weighted CCAR-F v1.2 Exam Domains.
                </p>
              </div>
              <span className="font-mono text-note text-ink-faint">Target: ≥ 80%</span>
            </div>

            <ul className="mt-5 space-y-2.5">
              {mockMeta.domainBreakdown.map((row) => (
                <li
                  key={row.domainId}
                  data-testid={`domain-breakdown-${row.domainId}`}
                  data-below-threshold={row.belowThreshold ? 'true' : 'false'}
                  className={`panel flex flex-col gap-2 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4 ${
                    row.belowThreshold ? 'border-warn' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                      <span className="font-mono text-note font-medium text-accent">
                        {row.code} · {row.weightPercent}%
                      </span>
                      <span className="text-ui font-medium text-ink break-words">{row.title}</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-3 font-mono text-note tabular-nums">
                    <span className="text-ink">
                      {row.correct} / {row.total}
                    </span>
                    <span className={`font-semibold ${getAccuracyTextClass(row.accuracyPct)}`}>
                      {formatAccuracyPct(row.accuracyPct)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Task Statement Review Suggestions Raised / Cleared */}
        <section
          aria-labelledby="mock-review-suggestions-heading"
          data-testid="mock-results-review-suggestions"
          className="mt-12 border-t border-line pt-10"
        >
          <h2 id="mock-review-suggestions-heading" className="text-body font-medium text-ink">
            Task Statement review suggestions
          </h2>

          {mockMeta.isPractice ? (
            <p
              data-testid="mock-results-practice-no-flags"
              className="mt-3 text-ui text-ink-muted"
            >
              Practice retakes never raise or clear Task Statement review suggestions. Clear open
              suggestions by scoring ≥ 80% on that Task Statement in an unassisted Topic Test or a
              first attempt on a different Mock Exam form.
            </p>
          ) : (
            <div className="mt-4 space-y-5">
              {mockMeta.reviewSuggestionsRaised.length > 0 && (
                <div
                  data-testid="mock-results-raised-flags"
                  className="panel border-warn p-5"
                >
                  <p className="text-ui font-medium text-warn">
                    Raised / refreshed ({mockMeta.reviewSuggestionsRaised.length} Task{' '}
                    {mockMeta.reviewSuggestionsRaised.length === 1 ? 'Statement' : 'Statements'}{' '}
                    below 80%)
                  </p>
                  <ul className="mt-3 divide-y divide-line border-t border-line">
                    {mockMeta.reviewSuggestionsRaised.map((ev) => (
                      <li
                        key={ev.taskStatementId}
                        data-testid={`raised-flag-${ev.taskStatementId}`}
                        className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                      >
                        <div className="min-w-0">
                          <p className="text-ui font-medium text-ink break-words">
                            <span className="font-mono text-accent">
                              Task Statement {ev.taskStatementId}
                            </span>{' '}
                            · {ev.title}
                          </p>
                          <p className="text-note text-ink-muted">{ev.topicTitle}</p>
                        </div>
                        <div className="flex shrink-0 items-center gap-4 font-mono text-note tabular-nums">
                          <span className="font-semibold text-warn">
                            {ev.correct}/{ev.total} ({formatAccuracyPct(ev.accuracyPct)})
                          </span>
                          <Link
                            href={`/topics/${encodeURIComponent(ev.topicId)}`}
                            className="btn-quiet font-sans"
                          >
                            Study Topic
                          </Link>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {mockMeta.reviewSuggestionsCleared.length > 0 && (
                <div
                  data-testid="mock-results-cleared-flags"
                  className="panel border-ok p-5"
                >
                  <p className="text-ui font-medium text-ok">
                    Cleared ({mockMeta.reviewSuggestionsCleared.length} prior review{' '}
                    {mockMeta.reviewSuggestionsCleared.length === 1 ? 'suggestion' : 'suggestions'}{' '}
                    at ≥ 80%)
                  </p>
                  <ul className="mt-3 divide-y divide-line border-t border-line">
                    {mockMeta.reviewSuggestionsCleared.map((ev) => (
                      <li
                        key={ev.taskStatementId}
                        data-testid={`cleared-flag-${ev.taskStatementId}`}
                        className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <p className="text-ui text-ink">
                          <span className="font-mono text-accent">
                            Task Statement {ev.taskStatementId}
                          </span>{' '}
                          · {ev.title}
                        </p>
                        <span className="font-mono text-note font-semibold text-ok tabular-nums">
                          {ev.correct}/{ev.total} ({formatAccuracyPct(ev.accuracyPct)})
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {mockMeta.reviewSuggestionsRaised.length === 0 &&
                mockMeta.reviewSuggestionsCleared.length === 0 && (
                  <p
                    data-testid="mock-results-no-flags-raised"
                    className="text-ui text-ok"
                  >
                    Every Task Statement achieved ≥ 80% — zero review suggestions raised.
                  </p>
                )}
            </div>
          )}
        </section>

        {/* Per-Task Statement Breakdown */}
        {results.taskStatementBreakdown.length > 0 && (
          <section
            aria-labelledby="mock-ts-breakdown-heading"
            data-testid="results-breakdown"
            className="mt-12 border-t border-line pt-10"
          >
            <h2 id="mock-ts-breakdown-heading" className="text-body font-medium text-ink">
              Task Statement breakdown
            </h2>
            <ul className="mt-4 space-y-2">
              {results.taskStatementBreakdown.map((row) => (
                <li
                  key={row.taskStatementId}
                  data-testid={`ts-breakdown-${row.taskStatementId}`}
                  data-below-threshold={row.belowThreshold ? 'true' : 'false'}
                  className={`panel flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4 ${
                    row.belowThreshold ? 'border-warn' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <span className="font-mono text-note font-medium text-accent">
                      Task Statement {row.taskStatementId}
                    </span>{' '}
                    <span className="text-ui text-ink break-words">{row.title}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-3 font-mono text-note tabular-nums">
                    <span className="text-ink">
                      {row.correct} / {row.total}
                    </span>
                    <span className={`font-semibold ${getAccuracyTextClass(row.accuracyPct)}`}>
                      {formatAccuracyPct(row.accuracyPct)}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Question-by-Question Inspector with Scenario Filter + Missed / All / Flagged Tabs */}
        <section
          aria-labelledby="question-inspector-heading"
          data-testid="results-question-inspector"
          className="mt-12 border-t border-line pt-10"
        >
          <div>
            <h2 id="question-inspector-heading" className="text-body font-medium text-ink">
              Question inspection
            </h2>
            <p className="mt-1 text-note text-ink-faint">
              Filter by Scenario and outcome. All option rationales and official documentation links
              are frozen to your attempt revision.
            </p>
          </div>

          {/* Scenario Filter Bar */}
          {mockMeta.scenarios.length > 0 && (
            <div
              role="group"
              aria-label="Filter by Scenario"
              data-testid="results-scenario-filter"
              className="mt-5 flex flex-wrap gap-2"
            >
              <button
                type="button"
                aria-pressed={selectedScenarioId === 'all'}
                data-testid="results-scenario-all"
                onClick={() => setSelectedScenarioId('all')}
                className={`rounded-full border px-3.5 py-1.5 font-mono text-note font-medium transition-colors ${
                  selectedScenarioId === 'all'
                    ? 'border-accent bg-raised text-accent'
                    : 'border-line bg-surface text-ink-muted hover:text-ink'
                }`}
              >
                All Scenarios ({results.totalItems})
              </button>

              {mockMeta.scenarios.map((sc, idx) => {
                const score = scenarioScoreById.get(sc.scenarioId);
                const isSelected = selectedScenarioId === sc.scenarioId;
                return (
                  <button
                    key={sc.scenarioId}
                    type="button"
                    aria-pressed={isSelected}
                    data-testid={`results-scenario-${sc.scenarioId}`}
                    onClick={() => setSelectedScenarioId(sc.scenarioId)}
                    className={`rounded-full border px-3.5 py-1.5 font-mono text-note font-medium tabular-nums transition-colors ${
                      isSelected
                        ? 'border-accent bg-raised text-accent'
                        : 'border-line bg-surface text-ink-muted hover:text-ink'
                    }`}
                  >
                    Scenario {idx + 1}
                    {score ? ` (${score.correct}/${score.total})` : ''}
                  </button>
                );
              })}
            </div>
          )}

          {/* Missed / All / Flagged Tabs */}
          <div
            role="tablist"
            aria-label="Filter graded questions"
            className="mt-5 flex flex-wrap items-center gap-5 border-b border-line"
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
              Missed ({scopedMissedCount})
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
              All ({scenarioScopedItems.length})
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
              Flagged ({scopedFlaggedCount})
            </button>
          </div>

          {visibleItems.length === 0 ? (
            <div
              data-testid="results-filter-empty"
              className="panel mt-6 p-6 text-ui text-ink-muted"
            >
              {activeFilter === 'missed'
                ? 'Zero missed questions in this selection.'
                : activeFilter === 'flagged'
                  ? 'Zero flagged questions in this selection.'
                  : 'No questions available in this selection.'}
            </div>
          ) : (
            <ol className="mt-6 space-y-6">
              {visibleItems.map((item) => {
                const verifiedRefs = item.sourceRefs.filter((ref) =>
                  isAllowedOfficialUrl(ref.url)
                );
                const scenarioId = mockMeta.itemScenarioByPosition[item.itemPosition] ?? null;
                const scenarioInfo = scenarioId ? scenarioLabelById.get(scenarioId) : null;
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
                    data-scenario-id={scenarioId ?? ''}
                    data-result={
                      item.isCorrect ? 'correct' : item.isUnanswered ? 'unanswered' : 'incorrect'
                    }
                    className="panel p-5 sm:p-6"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
                      <div className="flex flex-wrap items-center gap-2 font-mono text-note">
                        <span className="font-semibold text-ink tabular-nums">
                          Question {item.itemPosition + 1}
                        </span>
                        {scenarioInfo && (
                          <>
                            <span className="text-ink-faint">·</span>
                            <span className="text-ink-muted">
                              Scenario {scenarioInfo.number}
                            </span>
                          </>
                        )}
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
                      <span
                        className={
                          item.isCorrect ? 'font-semibold text-ok' : 'font-semibold text-bad'
                        }
                      >
                        {item.selectedDisplayLetter ?? 'Unanswered (graded incorrect)'}
                      </span>{' '}
                      · Correct answer:{' '}
                      <span className="font-semibold text-ok">{item.correctDisplayLetter}</span>
                    </p>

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

                    {item.explanationSummary && (
                      <div className="mt-4 rounded-lg border border-line bg-raised p-4">
                        <p className="font-mono text-note text-ink-muted">Summary</p>
                        <p className="mt-1 text-ui text-ink break-words">
                          {item.explanationSummary}
                        </p>
                      </div>
                    )}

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
