'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight, Layers, MessageSquare, Target } from 'lucide-react';
import type {
  DebriefMockScenarioOverviewDTO,
  DebriefMockSummaryDTO,
  DebriefSummaryItemChipDTO,
} from '@/lib/debrief/types';
import { formatAccuracyPct } from '@/lib/mastery/types';

function getAccuracyClass(pct: number): string {
  if (pct >= 80) return 'text-ok';
  if (pct >= 65) return 'text-warn';
  return 'text-bad';
}

export interface MockTriagePanelProps {
  mockSummary: DebriefMockSummaryDTO;
  allChips: DebriefSummaryItemChipDTO[];
  onJumpToItem: (chip: DebriefSummaryItemChipDTO) => void;
  onAskScenarioMisses: (scenario: DebriefMockScenarioOverviewDTO) => void;
}

/**
 * Deterministic server-fed Mock Exam triage panel rendered inside the server-built
 * `DebriefSummary` Stage widget:
 * - First attempt vs Practice badge (+ expiry notice when auto-submitted)
 * - Top recurring gap cluster (bounded preload focus)
 * - 5-Exam Domain breakdown
 * - 4-Scenario triage overview with lazy-load triggers
 * - Raised / cleared Task Statement review suggestions with Topic study links
 */
export function MockTriagePanel({
  mockSummary,
  allChips,
  onJumpToItem,
  onAskScenarioMisses,
}: MockTriagePanelProps) {
  const chipByPos = new Map(allChips.map((c) => [c.itemPosition, c]));
  const cluster = mockSummary.topGapCluster;

  return (
    <div data-testid="debrief-mock-triage-panel" className="space-y-6">
      {/* Attempt Kind + Expiry Status Strip */}
      <div className="flex flex-wrap items-center gap-2 font-mono text-note">
        <span
          data-testid="debrief-mock-attempt-kind"
          data-attempt-kind={mockSummary.attemptKind}
          className={`rounded border px-2.5 py-0.5 font-medium ${
            mockSummary.isFirstAttempt
              ? 'border-accent bg-raised text-accent'
              : 'border-line bg-raised text-ink-muted'
          }`}
        >
          {mockSummary.isFirstAttempt ? 'First attempt' : 'Practice'}
        </span>

        {mockSummary.autoSubmittedOnExpiry && (
          <span
            data-testid="debrief-mock-expiry-badge"
            className="rounded border border-warn bg-raised px-2 py-0.5 text-warn"
          >
            Auto-submitted on 120m expiry
          </span>
        )}

        <span
          data-testid="debrief-mock-context-budget-badge"
          className="rounded border border-line bg-canvas px-2 py-0.5 text-ink-faint tabular-nums"
        >
          {mockSummary.preloadedItemPositions.length} preloaded ·{' '}
          {mockSummary.lazyLoadAvailableCount} on demand
        </span>
      </div>

      {/* Top Recurring Gap Cluster */}
      {cluster && (
        <section
          aria-label="Top recurring gap cluster"
          data-testid="debrief-mock-top-gap-cluster"
          className="space-y-3 rounded-lg border border-warn bg-raised p-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="inline-flex items-center gap-1.5 font-mono text-note text-warn">
                <Target aria-hidden="true" className="size-3.5 shrink-0" />
                <span>Top recurring gap cluster</span>
              </p>
              <h3 className="mt-1 text-ui font-medium text-ink break-words">
                {cluster.label}
              </h3>
              <p className="mt-1 text-note text-ink-muted break-words">{cluster.summary}</p>
            </div>
            <span className="shrink-0 rounded border border-warn bg-surface px-2 py-0.5 font-mono text-note font-semibold text-warn tabular-nums">
              {cluster.missedInCluster}/{cluster.totalInCluster} missed
            </span>
          </div>

          <ul className="space-y-1.5">
            {cluster.taskStatements.map((ts) => (
              <li
                key={ts.taskStatementId}
                data-testid={`debrief-cluster-ts-${ts.taskStatementId}`}
                className="flex flex-col gap-1 rounded-md border border-line bg-canvas px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <span className="font-mono text-note font-medium text-accent">
                    TS {ts.taskStatementId}
                  </span>{' '}
                  <span className="text-note text-ink break-words">{ts.title}</span>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-3 font-mono text-note tabular-nums">
                  <span className={getAccuracyClass(ts.accuracyPct)}>
                    {ts.correct}/{ts.total} ({formatAccuracyPct(ts.accuracyPct)})
                  </span>
                  {ts.topicHref && (
                    <Link
                      href={ts.topicHref}
                      className="font-sans text-accent underline underline-offset-4 hover:text-accent-hover"
                    >
                      Study Topic
                    </Link>
                  )}
                </div>
              </li>
            ))}
          </ul>

          {cluster.itemPositions.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span className="text-note text-ink-faint">Preloaded cluster items:</span>
              {cluster.itemPositions.map((pos) => {
                const chip = chipByPos.get(pos);
                if (!chip) return null;
                return (
                  <button
                    key={pos}
                    type="button"
                    data-testid={`debrief-cluster-item-${pos}`}
                    onClick={() => onJumpToItem(chip)}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-bad bg-canvas px-2.5 py-1 font-mono text-note text-ink transition-colors hover:border-accent"
                  >
                    <MessageSquare aria-hidden="true" className="size-3 shrink-0 text-accent" />
                    <span className="font-semibold tabular-nums">Q{chip.questionNumber}</span>
                    {chip.scenarioNumber ? (
                      <span className="text-ink-faint">S{chip.scenarioNumber}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* 5-Exam Domain Breakdown */}
      {mockSummary.domainBreakdown.length > 0 && (
        <section
          aria-label="Exam Domain breakdown"
          data-testid="debrief-mock-domain-breakdown"
          className="space-y-2.5 border-t border-line pt-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-note font-medium text-ink-muted">
              5-Exam Domain breakdown
            </h3>
            <span className="font-mono text-note text-ink-faint">Target: ≥ 80%</span>
          </div>

          <ul className="space-y-2">
            {mockSummary.domainBreakdown.map((row) => (
              <li
                key={row.domainId}
                data-testid={`debrief-domain-breakdown-${row.domainId}`}
                data-below-threshold={row.belowThreshold ? 'true' : 'false'}
                className={`flex flex-col gap-1.5 rounded-lg border px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between ${
                  row.belowThreshold ? 'border-warn bg-raised' : 'border-line bg-canvas'
                }`}
              >
                <div className="min-w-0">
                  <span className="font-mono text-note font-medium text-accent">
                    {row.code} · {row.weightPercent}%
                  </span>{' '}
                  <span className="text-note text-ink break-words">{row.title}</span>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2.5 font-mono text-note tabular-nums">
                  <span className="text-ink">
                    {row.correct}/{row.total}
                  </span>
                  <span className={`font-semibold ${getAccuracyClass(row.accuracyPct)}`}>
                    {formatAccuracyPct(row.accuracyPct)}
                  </span>
                  {row.belowThreshold && (
                    <span className="rounded border border-warn bg-surface px-1.5 py-0.5 text-warn">
                      Below 80%
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* 4-Scenario Breakdown + Lazy-Load Misses */}
      {mockSummary.scenarioBreakdown.length > 0 && (
        <section
          aria-label="Scenario triage overview"
          data-testid="debrief-mock-scenario-breakdown"
          className="space-y-2.5 border-t border-line pt-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="inline-flex items-center gap-1.5 text-note font-medium text-ink-muted">
              <Layers aria-hidden="true" className="size-3.5 shrink-0 text-accent" />
              <span>Scenario triage (loads lazily on demand)</span>
            </h3>
            <span className="font-mono text-note text-ink-faint">
              {mockSummary.scenarioBreakdown.length} Scenarios
            </span>
          </div>

          <ul className="space-y-2">
            {mockSummary.scenarioBreakdown.map((sc) => (
              <li
                key={sc.scenarioId}
                data-testid={`debrief-scenario-row-${sc.scenarioId}`}
                className="flex flex-col gap-2 rounded-lg border border-line bg-canvas px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="font-mono text-note text-accent">
                    Scenario {sc.scenarioNumber} · {sc.archetype}
                  </p>
                  <p className="text-note font-medium text-ink break-words">{sc.title}</p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2.5">
                  <span className="font-mono text-note text-ink-muted tabular-nums">
                    {sc.correct}/{sc.total}{' '}
                    <span className={getAccuracyClass(sc.accuracyPct)}>
                      ({formatAccuracyPct(sc.accuracyPct)})
                    </span>
                  </span>
                  {sc.missed > 0 && (
                    <button
                      type="button"
                      data-testid={`debrief-ask-scenario-${sc.scenarioId}`}
                      onClick={() => onAskScenarioMisses(sc)}
                      className="rounded-lg border border-line bg-raised px-2.5 py-1 text-note font-medium text-accent transition-colors hover:border-accent"
                    >
                      Review {sc.missed} {sc.missed === 1 ? 'miss' : 'misses'}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Raised & Cleared Review Suggestions */}
      <section
        aria-label="Task Statement review suggestions"
        data-testid="debrief-mock-review-suggestions"
        className="space-y-2.5 border-t border-line pt-4"
      >
        <h3 className="text-note font-medium text-ink-muted">
          Task Statement review suggestions
        </h3>

        {mockSummary.isPractice ? (
          <p
            data-testid="debrief-mock-practice-flags-note"
            className="text-note text-ink-muted"
          >
            Practice retakes never raise or clear review suggestions, and remedial Drills inside
            this Debrief never clear open review suggestions.
          </p>
        ) : (
          <div className="space-y-3">
            {mockSummary.reviewSuggestionsRaised.length > 0 && (
              <div className="space-y-2 rounded-lg border border-warn bg-raised p-3.5">
                <p className="text-note font-medium text-warn">
                  Raised / refreshed ({mockSummary.reviewSuggestionsRaised.length} Task{' '}
                  {mockSummary.reviewSuggestionsRaised.length === 1 ? 'Statement' : 'Statements'}{' '}
                  below 80%)
                </p>
                <ul className="space-y-2">
                  {mockSummary.reviewSuggestionsRaised.map((ev) => (
                    <li
                      key={ev.taskStatementId}
                      data-testid={`debrief-raised-flag-${ev.taskStatementId}`}
                      className="flex flex-col gap-1.5 rounded-md border border-line bg-canvas px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <p className="text-note font-medium text-ink break-words">
                          <span className="font-mono text-accent">TS {ev.taskStatementId}</span> ·{' '}
                          {ev.title}
                        </p>
                        <p className="text-note text-ink-faint">{ev.topicTitle}</p>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-3 font-mono text-note tabular-nums">
                        <span className="font-semibold text-warn">
                          {ev.correct}/{ev.total} ({formatAccuracyPct(ev.accuracyPct)})
                        </span>
                        <Link
                          href={ev.topicHref}
                          data-testid={`debrief-raised-flag-link-${ev.taskStatementId}`}
                          className="inline-flex items-center gap-1 font-sans text-accent underline underline-offset-4 hover:text-accent-hover"
                        >
                          <span>Study Topic</span>
                          <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
                        </Link>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {mockSummary.reviewSuggestionsCleared.length > 0 && (
              <div className="space-y-2 rounded-lg border border-ok bg-raised p-3.5">
                <p className="text-note font-medium text-ok">
                  Cleared ({mockSummary.reviewSuggestionsCleared.length} prior review{' '}
                  {mockSummary.reviewSuggestionsCleared.length === 1 ? 'suggestion' : 'suggestions'}{' '}
                  at ≥ 80%)
                </p>
                <ul className="space-y-1.5">
                  {mockSummary.reviewSuggestionsCleared.map((ev) => (
                    <li
                      key={ev.taskStatementId}
                      data-testid={`debrief-cleared-flag-${ev.taskStatementId}`}
                      className="flex flex-wrap items-center justify-between gap-2 text-note"
                    >
                      <span className="text-ink break-words">
                        <span className="font-mono text-accent">TS {ev.taskStatementId}</span> ·{' '}
                        {ev.title}
                      </span>
                      <span className="font-mono font-semibold text-ok tabular-nums">
                        {ev.correct}/{ev.total} ({formatAccuracyPct(ev.accuracyPct)})
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {mockSummary.reviewSuggestionsRaised.length === 0 &&
              mockSummary.reviewSuggestionsCleared.length === 0 && (
                <p className="text-note text-ok">
                  Every Task Statement achieved ≥ 80% — zero review suggestions raised.
                </p>
              )}
          </div>
        )}
      </section>
    </div>
  );
}
