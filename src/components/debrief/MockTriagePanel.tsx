'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowUpRight, Layers, MessageSquare, Target } from 'lucide-react';
import { InlineText } from '@/components/a2ui/widgets/shared';
import { ScoreMeter } from '@/components/assessments/ScoreMeter';
import { stripScenarioPrefix } from '@/lib/assessments/scenario-labels';
import type {
  DebriefMockScenarioOverviewDTO,
  DebriefMockSummaryDTO,
  DebriefSummaryItemChipDTO,
} from '@/lib/debrief/types';
import {
  formatExamDomainWeight,
  formatTaskStatementPairedParts,
  isArchitectFoundationsExam,
} from '@/lib/course/learner-copy';
import { formatAccuracyPct } from '@/lib/mastery/types';
import {
  getScoreTextClass,
} from '@/lib/ui/score-bands';

export interface MockTriagePanelProps {
  mockSummary: DebriefMockSummaryDTO;
  allChips: DebriefSummaryItemChipDTO[];
  onJumpToItem: (chip: DebriefSummaryItemChipDTO) => void;
  onAskScenarioMisses: (scenario: DebriefMockScenarioOverviewDTO) => void;
  isTutorStreaming?: boolean;
  examId?: string | null;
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
  isTutorStreaming = false,
  examId = null,
}: MockTriagePanelProps) {
  const isAf = isArchitectFoundationsExam(examId);
  const hasScenarios = mockSummary.scenarioBreakdown.length > 0;
  const chipByPos = new Map(allChips.map((c) => [c.itemPosition, c]));
  const cluster = mockSummary.topGapCluster;
  const clusterAccuracyPct =
    cluster && cluster.totalInCluster > 0
      ? ((cluster.totalInCluster - cluster.missedInCluster) / cluster.totalInCluster) * 100
      : 0;
  const hasBadRaisedFlag = mockSummary.reviewSuggestionsRaised.some(
    (ev) => ev.accuracyPct < 65
  );
  const raisedCount = mockSummary.reviewSuggestionsRaised.length;
  const raisedFlagsHeading = isAf
    ? `Added or refreshed (${raisedCount} ${raisedCount === 1 ? 'exam objective' : 'exam objectives'} below 80%)`
    : raisedCount === 1
      ? 'Added or refreshed (1 exam skill below 80%)'
      : `Added or refreshed (${raisedCount} exam skills below 80%)`;

  return (
    <div data-testid="debrief-mock-triage-panel" className="space-y-6">
      {/* Attempt Kind + Expiry Status Strip */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-note">
        <span
          data-testid="debrief-mock-attempt-kind"
          data-attempt-kind={mockSummary.attemptKind}
          className={`font-medium ${mockSummary.isFirstAttempt ? 'text-ink' : 'text-ink-muted'}`}
        >
          {mockSummary.isFirstAttempt ? 'First attempt' : 'Practice'}
        </span>

        {mockSummary.autoSubmittedOnExpiry && (
          <span
            data-testid="debrief-mock-expiry-badge"
            className="font-medium text-warn"
          >
            Auto-submitted at time limit
          </span>
        )}
      </div>

      {/* Biggest area to review */}
      {cluster && (
        <section
          aria-label="Biggest area to review"
          data-testid="debrief-mock-top-gap-cluster"
          className="space-y-3 border-t border-line pt-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="inline-flex items-center gap-1.5 text-note font-medium text-ink-muted">
                <Target aria-hidden="true" className="size-3.5 shrink-0 text-ink-faint" />
                <span>Biggest area to review</span>
              </p>
              <h3 className="mt-1 text-ui font-semibold text-ink break-words">
                {cluster.label}
              </h3>
              <p className="mt-1 text-ui text-ink-muted break-words">
                <InlineText text={cluster.summary} />
              </p>
            </div>
            <span className={`${getScoreTextClass(clusterAccuracyPct)} shrink-0 text-note font-semibold tabular-nums`}>
              {cluster.missedInCluster}/{cluster.totalInCluster} missed
            </span>
          </div>

          <ul className="divide-y divide-line border-t border-line">
            {cluster.taskStatements.map((ts) => {
              const paired = formatTaskStatementPairedParts({
                examId,
                taskStatementId: ts.taskStatementId,
                title: ts.title,
                learnerLabel: ts.learnerLabel,
              });
              return (
                <li
                  key={ts.taskStatementId}
                  data-testid={`debrief-cluster-ts-${ts.taskStatementId}`}
                  className="flex flex-col gap-1.5 py-2.5 last:pb-0 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0">
                    <span className="text-note font-medium text-ink-muted tabular-nums">
                      {paired.label}
                    </span>
                    {paired.description ? (
                      <>
                        {' '}
                        <span className="text-ui text-ink break-words">{paired.description}</span>
                      </>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-3 text-note tabular-nums">
                    <span className={`font-semibold ${getScoreTextClass(ts.accuracyPct)}`}>
                      {ts.correct}/{ts.total} ({formatAccuracyPct(ts.accuracyPct)})
                    </span>
                    {ts.topicHref && (
                      <Link
                        href={ts.topicHref}
                        className="inline-flex min-h-11 items-center text-accent underline underline-offset-4 transition-colors hover:text-accent-hover lg:min-h-10"
                      >
                        Study topic
                      </Link>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          {cluster.itemPositions.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
              <span className="text-note text-ink-faint">Questions to review first:</span>
              {cluster.itemPositions.map((pos) => {
                const chip = chipByPos.get(pos);
                if (!chip) return null;
                return (
                  <button
                    key={pos}
                    type="button"
                    disabled={isTutorStreaming}
                    data-testid={`debrief-cluster-item-${pos}`}
                    onClick={() => onJumpToItem(chip)}
                    className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-line-strong bg-raised px-3 py-1.5 text-note text-ink transition-colors hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-10"
                  >
                    <MessageSquare aria-hidden="true" className="size-3.5 shrink-0 text-ink-muted" />
                    <span className="font-semibold tabular-nums">Q{chip.questionNumber}</span>
                    {hasScenarios && chip.scenarioNumber ? (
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
              role="region"
              aria-label="Score band legend"
              className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-note text-ink-faint tabular-nums"
            >
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-ok" />
                <span>≥ 80% Mastered</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-warn" />
                <span>65–79% Almost there</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-bad" />
                <span>&lt; 65% Needs review</span>
              </span>
            </div>
          </div>

          <ul className="divide-y divide-line border-y border-line">
            {mockSummary.domainBreakdown.map((row) => (
              <li
                key={row.domainId}
                data-testid={`debrief-domain-breakdown-${row.domainId}`}
                data-below-threshold={row.belowThreshold ? 'true' : 'false'}
                className="py-3"
              >
                <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <span className="text-ui font-medium text-ink break-words">{row.title}</span>{' '}
                    <span className="text-note text-ink-faint tabular-nums">
                      {formatExamDomainWeight(row.weightPercent)}
                    </span>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2.5 text-note tabular-nums">
                    <span className="text-ink-muted">
                      {row.correct}/{row.total}
                    </span>
                    <span className={`font-semibold ${getScoreTextClass(row.accuracyPct)}`}>
                      {formatAccuracyPct(row.accuracyPct)}
                    </span>
                  </div>
                </div>
                <ScoreMeter accuracyPct={row.accuracyPct} className="mt-2 w-44" />
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* By scenario */}
      {hasScenarios && (
        <section
          aria-label="By scenario"
          data-testid="debrief-mock-scenario-breakdown"
          className="space-y-2.5 border-t border-line pt-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="inline-flex items-center gap-1.5 text-ui font-medium text-ink">
              <Layers aria-hidden="true" className="size-4 shrink-0 text-ink-faint" />
              <span>By scenario</span>
            </h3>
            <span className="text-note text-ink-faint tabular-nums">
              {mockSummary.scenarioBreakdown.length} scenarios
            </span>
          </div>

          <ul className="divide-y divide-line border-y border-line">
            {mockSummary.scenarioBreakdown.map((sc) => (
              <li
                key={sc.scenarioId}
                data-testid={`debrief-scenario-row-${sc.scenarioId}`}
                className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="text-note text-ink-muted tabular-nums">
                    Scenario {sc.scenarioNumber}
                  </p>
                  <p className="text-ui font-medium text-ink break-words">
                    {stripScenarioPrefix(sc.title)}
                  </p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-2.5">
                  <span className="text-note text-ink-muted tabular-nums">
                    {sc.correct}/{sc.total}{' '}
                    <span className={`font-semibold ${getScoreTextClass(sc.accuracyPct)}`}>
                      ({formatAccuracyPct(sc.accuracyPct)})
                    </span>
                  </span>
                  {sc.missed > 0 && (
                    <button
                      type="button"
                      disabled={isTutorStreaming}
                      data-testid={`debrief-ask-scenario-${sc.scenarioId}`}
                      onClick={() => onAskScenarioMisses(sc)}
                      className="inline-flex min-h-11 items-center rounded-lg border border-line-strong bg-raised px-3 py-1.5 text-note font-medium text-ink transition-colors hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-10"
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
          <div className="space-y-4">
            {mockSummary.reviewSuggestionsRaised.length > 0 && (
              <div>
                <p
                  className={`text-note font-medium ${
                    hasBadRaisedFlag ? 'text-bad' : 'text-warn'
                  }`}
                >
                  {raisedFlagsHeading}
                </p>
                <ul className="mt-2 divide-y divide-line border-y border-line">
                  {mockSummary.reviewSuggestionsRaised.map((ev) => {
                    const paired = formatTaskStatementPairedParts({
                      examId,
                      taskStatementId: ev.taskStatementId,
                      title: ev.title,
                      learnerLabel: ev.learnerLabel,
                    });
                    return (
                      <li
                        key={ev.taskStatementId}
                        data-testid={`debrief-raised-flag-${ev.taskStatementId}`}
                        className="flex flex-col gap-1.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="min-w-0">
                          <p className="text-ui font-medium text-ink break-words">
                            <span className="text-note font-medium text-ink-muted tabular-nums">
                              {paired.label}
                            </span>
                            {paired.description ? ` · ${paired.description}` : null}
                          </p>
                          <p className="text-note text-ink-faint">{ev.topicTitle}</p>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-3 text-note tabular-nums">
                          <span className={`font-semibold ${getScoreTextClass(ev.accuracyPct)}`}>
                            {ev.correct}/{ev.total} ({formatAccuracyPct(ev.accuracyPct)})
                          </span>
                          {ev.topicHref && (
                            <Link
                              href={ev.topicHref}
                              data-testid={`debrief-raised-flag-link-${ev.taskStatementId}`}
                              className="inline-flex min-h-11 items-center gap-1 text-accent underline underline-offset-4 transition-colors hover:text-accent-hover lg:min-h-10"
                            >
                              <span>Study topic</span>
                              <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" />
                            </Link>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {mockSummary.reviewSuggestionsCleared.length > 0 && (
              <div>
                <p className="text-note font-medium text-ok">
                  Cleared ({mockSummary.reviewSuggestionsCleared.length} prior review{' '}
                  {mockSummary.reviewSuggestionsCleared.length === 1 ? 'suggestion' : 'suggestions'}{' '}
                  at ≥ 80%)
                </p>
                <ul className="mt-2 divide-y divide-line border-y border-line">
                  {mockSummary.reviewSuggestionsCleared.map((ev) => {
                    const paired = formatTaskStatementPairedParts({
                      examId,
                      taskStatementId: ev.taskStatementId,
                      title: ev.title,
                      learnerLabel: ev.learnerLabel,
                    });
                    return (
                      <li
                        key={ev.taskStatementId}
                        data-testid={`debrief-cleared-flag-${ev.taskStatementId}`}
                        className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-ui"
                      >
                        <span className="text-ink break-words">
                          <span className="text-note font-medium text-ink-muted tabular-nums">
                            {paired.label}
                          </span>
                          {paired.description ? ` · ${paired.description}` : null}
                        </span>
                        <span className="text-note font-semibold text-ok tabular-nums">
                          {ev.correct}/{ev.total} ({formatAccuracyPct(ev.accuracyPct)})
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {mockSummary.reviewSuggestionsRaised.length === 0 &&
              mockSummary.reviewSuggestionsCleared.length === 0 && (
                <p className="text-note text-ok">
                  {isAf
                    ? 'Every exam objective reached at least 80% — no review suggestions added.'
                    : 'Every exam skill reached at least 80% — no review suggestions added.'}
                </p>
              )}
          </div>
        )}
      </section>
    </div>
  );
}
