'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight, Layers, MessageSquare, Target } from 'lucide-react';
import { InlineText } from '@/components/a2ui/widgets/shared';
import { stripScenarioPrefix } from '@/lib/assessments/scenario-labels';
import type {
  DebriefMockScenarioOverviewDTO,
  DebriefMockSummaryDTO,
  DebriefSummaryItemChipDTO,
} from '@/lib/debrief/types';
import { formatExamDomainWeight, formatExamObjectiveLabel } from '@/lib/course/learner-copy';
import { formatAccuracyPct } from '@/lib/mastery/types';

function getAccuracyClass(pct: number): string {
  if (pct >= 80) return 'text-ok';
  if (pct >= 65) return 'text-accent';
  return 'text-bad';
}

function getAccuracyBarClass(pct: number): string {
  if (pct >= 80) return 'bg-ok';
  if (pct >= 65) return 'bg-accent';
  return 'bg-bad';
}

function getAccuracyRowBgClass(pct: number): string {
  if (pct >= 80) return 'bg-ok/[0.04]';
  if (pct >= 65) return 'bg-accent/[0.05]';
  return 'border-l-2 border-l-bad bg-surface';
}

function getBelowThresholdTagClass(pct: number): string {
  return pct < 65
    ? 'border-bad/45 bg-bad/[0.08] text-bad'
    : 'border-accent/40 bg-accent/[0.08] text-accent';
}

function clampPct(pct: number): number {
  return Math.max(0, Math.min(100, pct));
}

export interface MockTriagePanelProps {
  mockSummary: DebriefMockSummaryDTO;
  allChips: DebriefSummaryItemChipDTO[];
  onJumpToItem: (chip: DebriefSummaryItemChipDTO) => void;
  onAskScenarioMisses: (scenario: DebriefMockScenarioOverviewDTO) => void;
}

/**
 * Server-fed mock exam review panel rendered inside the server-built
 * `DebriefSummary` widget:
 * - First attempt vs Practice badge (+ time-limit notice when auto-submitted)
 * - Biggest area to review
 * - 5-area breakdown
 * - 4-scenario overview with review triggers
 * - Added / cleared review suggestions with topic study links
 */
export function MockTriagePanel({
  mockSummary,
  allChips,
  onJumpToItem,
  onAskScenarioMisses,
}: MockTriagePanelProps) {
  const chipByPos = new Map(allChips.map((c) => [c.itemPosition, c]));
  const cluster = mockSummary.topGapCluster;
  const clusterAccuracyPct =
    cluster && cluster.totalInCluster > 0
      ? ((cluster.totalInCluster - cluster.missedInCluster) / cluster.totalInCluster) * 100
      : 0;
  const clusterIsBad = clusterAccuracyPct < 65;
  const hasBadRaisedFlag = mockSummary.reviewSuggestionsRaised.some(
    (ev) => ev.accuracyPct < 65
  );
  const preloadedItemCount = Array.isArray(mockSummary.preloadedItemPositions)
    ? mockSummary.preloadedItemPositions.length
    : 0;
  const onDemandItemCount =
    typeof mockSummary.lazyLoadAvailableCount === 'number'
      ? mockSummary.lazyLoadAvailableCount
      : 0;

  return (
    <div data-testid="debrief-mock-triage-panel" className="space-y-6">
      {/* Attempt Kind + Expiry + Context Budget Status Strip */}
      <div className="flex flex-wrap items-center gap-2 text-note">
        <span
          data-testid="debrief-mock-attempt-kind"
          data-attempt-kind={mockSummary.attemptKind}
          className={`tag ${
            mockSummary.isFirstAttempt ? 'border-accent/45 bg-accent/[0.08] text-accent' : 'text-ink-muted'
          }`}
        >
          {mockSummary.isFirstAttempt ? 'First attempt' : 'Practice'}
        </span>

        {mockSummary.autoSubmittedOnExpiry && (
          <span
            data-testid="debrief-mock-expiry-badge"
            className="tag border-warn/45 bg-warn/[0.08] text-warn"
          >
            Auto-submitted at time limit
          </span>
        )}

        <span
          data-testid="debrief-mock-context-budget-badge"
          className="tag bg-canvas text-ink-faint tabular-nums"
        >
          {preloadedItemCount} preloaded · {onDemandItemCount} on demand
        </span>
      </div>

      {/* Biggest area to review */}
      {cluster && (
        <section
          aria-label="Biggest area to review"
          data-testid="debrief-mock-top-gap-cluster"
          className={`rounded-lg border p-4 ${
            clusterIsBad
              ? 'border-bad/40 border-l-2 border-l-bad bg-surface'
              : 'border-accent/40 bg-accent/[0.06]'
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p
                className={`inline-flex items-center gap-1.5 text-note font-medium ${
                  clusterIsBad ? 'text-bad' : 'text-accent'
                }`}
              >
                <Target aria-hidden="true" className="size-3.5 shrink-0" />
                <span>Biggest area to review</span>
              </p>
              <h3 className="mt-1 text-ui font-semibold text-ink break-words">
                {cluster.label}
              </h3>
              <p className="mt-1 text-ui text-ink-muted break-words">
                <InlineText text={cluster.summary} />
              </p>
            </div>
            <span
              className={`tag shrink-0 font-semibold ${
                clusterIsBad
                  ? 'border-bad/45 bg-bad/[0.1] text-bad'
                  : 'border-accent/40 bg-accent/[0.1] text-accent'
              }`}
            >
              {cluster.missedInCluster}/{cluster.totalInCluster} missed
            </span>
          </div>

          <ul className="mt-3 divide-y divide-line border-t border-line">
            {cluster.taskStatements.map((ts) => (
              <li
                key={ts.taskStatementId}
                data-testid={`debrief-cluster-ts-${ts.taskStatementId}`}
                className="flex flex-col gap-1.5 py-2.5 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <span className="text-note font-medium text-accent tabular-nums">
                    {formatExamObjectiveLabel(ts.taskStatementId)}
                  </span>{' '}
                  <span className="text-ui text-ink break-words">{ts.title}</span>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-3 text-note tabular-nums">
                  <span className={`font-semibold ${getAccuracyClass(ts.accuracyPct)}`}>
                    {ts.correct}/{ts.total} ({formatAccuracyPct(ts.accuracyPct)})
                  </span>
                  {ts.topicHref && (
                    <Link
                      href={ts.topicHref}
                      className="text-accent underline underline-offset-4 transition-colors hover:text-accent-hover"
                    >
                      Study topic
                    </Link>
                  )}
                </div>
              </li>
            ))}
          </ul>

          {cluster.itemPositions.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3">
              <span className="text-note text-ink-faint">Questions to review first:</span>
              {cluster.itemPositions.map((pos) => {
                const chip = chipByPos.get(pos);
                if (!chip) return null;
                return (
                  <button
                    key={pos}
                    type="button"
                    data-testid={`debrief-cluster-item-${pos}`}
                    onClick={() => onJumpToItem(chip)}
                    className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-bad/45 bg-bad/[0.08] px-3 py-1.5 text-note text-ink transition-colors hover:border-accent"
                  >
                    <MessageSquare aria-hidden="true" className="size-3.5 shrink-0 text-accent" />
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

      {/* Breakdown by exam area */}
      {mockSummary.domainBreakdown.length > 0 && (
        <section
          aria-label="Breakdown by exam area"
          data-testid="debrief-mock-domain-breakdown"
          className="space-y-2.5 border-t border-line pt-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-ui font-medium text-ink">
              Breakdown by exam area
            </h3>
            <div
              aria-label="Score band legend"
              className="flex flex-wrap items-center gap-x-3 gap-y-1 text-note text-ink-faint tabular-nums"
            >
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-ok" />
                <span>≥ 80% Target</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-accent" />
                <span>65–79% Almost there</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-bad" />
                <span>&lt; 65% Needs review</span>
              </span>
            </div>
          </div>

          <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-canvas/50">
            {mockSummary.domainBreakdown.map((row) => (
              <li
                key={row.domainId}
                data-testid={`debrief-domain-breakdown-${row.domainId}`}
                data-below-threshold={row.belowThreshold ? 'true' : 'false'}
                className={`px-4 py-3 ${getAccuracyRowBgClass(row.accuracyPct)}`}
              >
                <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <span className="text-ui font-medium text-ink break-words">{row.title}</span>{' '}
                    <span className="text-note font-medium text-accent tabular-nums">
                      {formatExamDomainWeight(row.weightPercent)}
                    </span>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2.5 text-note tabular-nums">
                    <span className="text-ink">
                      {row.correct}/{row.total}
                    </span>
                    <span className={`font-semibold ${getAccuracyClass(row.accuracyPct)}`}>
                      {formatAccuracyPct(row.accuracyPct)}
                    </span>
                    {row.belowThreshold && (
                      <span className={`tag ${getBelowThresholdTagClass(row.accuracyPct)}`}>
                        Below 80%
                      </span>
                    )}
                  </div>
                </div>
                <div
                  aria-hidden="true"
                  className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-raised"
                >
                  <div
                    className={`h-full rounded-full ${getAccuracyBarClass(row.accuracyPct)}`}
                    style={{ width: `${clampPct(row.accuracyPct)}%` }}
                  />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* By scenario */}
      {mockSummary.scenarioBreakdown.length > 0 && (
        <section
          aria-label="By scenario"
          data-testid="debrief-mock-scenario-breakdown"
          className="space-y-2.5 border-t border-line pt-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="inline-flex items-center gap-1.5 text-ui font-medium text-ink">
              <Layers aria-hidden="true" className="size-4 shrink-0 text-accent" />
              <span>By scenario</span>
            </h3>
            <span className="text-note text-ink-faint tabular-nums">
              {mockSummary.scenarioBreakdown.length} scenarios
            </span>
          </div>

          <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-canvas/50">
            {mockSummary.scenarioBreakdown.map((sc) => (
              <li
                key={sc.scenarioId}
                data-testid={`debrief-scenario-row-${sc.scenarioId}`}
                className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="text-note text-accent tabular-nums">
                    Scenario {sc.scenarioNumber}
                  </p>
                  <p className="text-ui font-medium text-ink break-words">
                    {stripScenarioPrefix(sc.title)}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2.5">
                  <span className="text-note text-ink-muted tabular-nums">
                    {sc.correct}/{sc.total}{' '}
                    <span className={`font-semibold ${getAccuracyClass(sc.accuracyPct)}`}>
                      ({formatAccuracyPct(sc.accuracyPct)})
                    </span>
                  </span>
                  {sc.missed > 0 && (
                    <button
                      type="button"
                      data-testid={`debrief-ask-scenario-${sc.scenarioId}`}
                      onClick={() => onAskScenarioMisses(sc)}
                      className="inline-flex min-h-10 items-center rounded-lg border border-line bg-raised px-3 py-1.5 text-note font-medium text-accent transition-colors hover:border-accent"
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
        aria-label="Review suggestions"
        data-testid="debrief-mock-review-suggestions"
        className="space-y-2.5 border-t border-line pt-4"
      >
        <h3 className="text-ui font-medium text-ink">
          Review suggestions
        </h3>

        {mockSummary.isPractice ? (
          <p
            data-testid="debrief-mock-practice-flags-note"
            className="text-note text-ink-muted"
          >
            Practice retakes never add or clear review suggestions, and extra practice here never
            clears open review suggestions.
          </p>
        ) : (
          <div className="space-y-3">
            {mockSummary.reviewSuggestionsRaised.length > 0 && (
              <div
                className={`rounded-lg border p-4 ${
                  hasBadRaisedFlag
                    ? 'border-bad/40 border-l-2 border-l-bad bg-surface'
                    : 'border-accent/40 bg-accent/[0.06]'
                }`}
              >
                <p
                  className={`text-note font-medium ${
                    hasBadRaisedFlag ? 'text-bad' : 'text-accent'
                  }`}
                >
                  Added or refreshed ({mockSummary.reviewSuggestionsRaised.length}{' '}
                  {mockSummary.reviewSuggestionsRaised.length === 1
                    ? 'exam objective'
                    : 'exam objectives'}{' '}
                  below 80%)
                </p>
                <ul className="mt-2.5 divide-y divide-line border-t border-line">
                  {mockSummary.reviewSuggestionsRaised.map((ev) => (
                    <li
                      key={ev.taskStatementId}
                      data-testid={`debrief-raised-flag-${ev.taskStatementId}`}
                      className="flex flex-col gap-1.5 py-2.5 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <p className="text-ui font-medium text-ink break-words">
                          <span className="text-note font-medium text-accent tabular-nums">
                            {formatExamObjectiveLabel(ev.taskStatementId)}
                          </span>{' '}
                          · {ev.title}
                        </p>
                        <p className="text-note text-ink-faint">{ev.topicTitle}</p>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-3 text-note tabular-nums">
                        <span className={`font-semibold ${getAccuracyClass(ev.accuracyPct)}`}>
                          {ev.correct}/{ev.total} ({formatAccuracyPct(ev.accuracyPct)})
                        </span>
                        <Link
                          href={ev.topicHref}
                          data-testid={`debrief-raised-flag-link-${ev.taskStatementId}`}
                          className="inline-flex items-center gap-1 text-accent underline underline-offset-4 transition-colors hover:text-accent-hover"
                        >
                          <span>Study topic</span>
                          <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
                        </Link>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {mockSummary.reviewSuggestionsCleared.length > 0 && (
              <div className="rounded-lg border border-ok/35 bg-ok/[0.06] p-4">
                <p className="text-note font-medium text-ok">
                  Cleared ({mockSummary.reviewSuggestionsCleared.length} prior review{' '}
                  {mockSummary.reviewSuggestionsCleared.length === 1 ? 'suggestion' : 'suggestions'}{' '}
                  at ≥ 80%)
                </p>
                <ul className="mt-2.5 divide-y divide-line border-t border-line">
                  {mockSummary.reviewSuggestionsCleared.map((ev) => (
                    <li
                      key={ev.taskStatementId}
                      data-testid={`debrief-cleared-flag-${ev.taskStatementId}`}
                      className="flex flex-wrap items-center justify-between gap-2 py-2.5 last:pb-0 text-ui"
                    >
                      <span className="text-ink break-words">
                        <span className="text-note font-medium text-accent tabular-nums">
                          {formatExamObjectiveLabel(ev.taskStatementId)}
                        </span>{' '}
                        · {ev.title}
                      </span>
                      <span className="text-note font-semibold text-ok tabular-nums">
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
                  Every exam objective reached at least 80% — no review suggestions added.
                </p>
              )}
          </div>
        )}
      </section>
    </div>
  );
}
