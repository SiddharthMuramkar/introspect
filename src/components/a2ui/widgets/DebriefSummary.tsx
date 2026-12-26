'use client';

import { useState } from 'react';
import Link from 'next/link';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { ArrowUpRight, BookOpen, Check, Flag, Minus, X } from 'lucide-react';
import { MockTriagePanel } from '@/components/debrief/MockTriagePanel';
import { stripScenarioPrefix } from '@/lib/assessments/scenario-labels';
import type {
  DebriefMockScenarioOverviewDTO,
  DebriefMockSummaryDTO,
  DebriefOverallScoreDTO,
  DebriefRecommendedLessonDTO,
  DebriefRecommendedStepDTO,
  DebriefSummaryItemChipDTO,
} from '@/lib/debrief/types';
import type {
  TaskStatementBreakdownRowDTO,
  TopicBreakdownRowDTO,
} from '@/lib/assessments/types';
import {
  formatAccuracyPct,
  type AttemptMasteryDeltaDTO,
  type MasteryBand,
  type MasteryDeltaEntryDTO,
  type MasterySummaryDTO,
} from '@/lib/mastery/types';
import {
  InlineText,
  isRecord,
  resolveStatePath,
  resolveTextProp,
  Sources,
  TutorNote,
  useDataModelSlice,
  useWidgetCallbacks,
} from './shared';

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

function getAccuracySurfaceClass(pct: number): string {
  if (pct >= 80) return 'border-ok/35 bg-ok/[0.06]';
  if (pct >= 65) return 'border-accent/40 bg-accent/[0.06]';
  return 'border-bad/40 border-l-2 border-l-bad bg-surface';
}

function getBelowThresholdTagClass(pct: number): string {
  return pct < 65
    ? 'border-bad/45 bg-bad/[0.08] text-bad'
    : 'border-accent/40 bg-accent/[0.08] text-accent';
}

function clampPct(pct: number): number {
  return Math.max(0, Math.min(100, pct));
}

function getBandClass(band: MasteryBand): string {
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

function formatMasterySnap(snap: MasterySummaryDTO): string {
  if (snap.band === 'not_started' || snap.accuracyPct === null) {
    return snap.bandLabel;
  }
  return `${snap.bandLabel} (${formatAccuracyPct(snap.accuracyPct)})`;
}

function DeltaRow({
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
      className="flex flex-col gap-1 rounded-lg border border-line bg-raised px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
    >
      <div className="min-w-0">
        <p className="text-note text-ink-faint">{label}</p>
        <p className="text-ui font-medium text-ink break-words">{entry.title}</p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-note tabular-nums">
        <span className={getBandClass(entry.before.band)}>
          {formatMasterySnap(entry.before)}
        </span>
        <span aria-hidden="true" className="text-ink-faint">
          →
        </span>
        <span className={`font-semibold ${getBandClass(entry.after.band)}`}>
          {formatMasterySnap(entry.after)}
        </span>
      </div>
    </div>
  );
}

/**
 * 100% Server-Built `DebriefSummary` Interactive Widget.
 * Assembled deterministically from submitted Neon `attempt_outcomes` + `attempt_outcome_items`
 * data — NEVER LLM-generated.
 */
export function DebriefSummaryView({ context }: { context: ComponentContext }) {
  const callbacks = useWidgetCallbacks();
  const props = context.componentModel.properties;
  const surfaceId = context.dataContext.surface?.id ?? 'stage_debrief_summary';
  const statePath = resolveStatePath(props.statePath, '/debriefSummary');

  const summaryState = useDataModelSlice<Record<string, unknown>>(context, statePath);
  const titleProp = resolveTextProp(context, props.title, 'Go over your mistakes');

  const formTitle =
    typeof summaryState?.formTitle === 'string' && summaryState.formTitle
      ? summaryState.formTitle
      : titleProp;
  const resultsUrl =
    typeof summaryState?.resultsUrl === 'string' ? summaryState.resultsUrl : null;
  const ungradedDrillsNote =
    typeof summaryState?.ungradedDrillsNote === 'string'
      ? summaryState.ungradedDrillsNote
      : 'Extra practice — does not change your progress';

  const overallScore = isRecord(summaryState?.overallScore)
    ? (summaryState.overallScore as unknown as DebriefOverallScoreDTO)
    : null;
  const masteryDelta = isRecord(summaryState?.masteryDelta)
    ? (summaryState.masteryDelta as unknown as AttemptMasteryDeltaDTO)
    : null;
  const topicBreakdown: TopicBreakdownRowDTO[] = Array.isArray(summaryState?.topicBreakdown)
    ? (summaryState.topicBreakdown as TopicBreakdownRowDTO[])
    : [];
  const taskStatementBreakdown: TaskStatementBreakdownRowDTO[] = Array.isArray(
    summaryState?.taskStatementBreakdown
  )
    ? (summaryState.taskStatementBreakdown as TaskStatementBreakdownRowDTO[])
    : [];
  const allChips: DebriefSummaryItemChipDTO[] = Array.isArray(summaryState?.itemChips)
    ? (summaryState.itemChips as DebriefSummaryItemChipDTO[])
    : [];
  const recommendedLessons: DebriefRecommendedLessonDTO[] = Array.isArray(
    summaryState?.recommendedLessons
  )
    ? (summaryState.recommendedLessons as DebriefRecommendedLessonDTO[])
    : [];
  const recommendedSteps: DebriefRecommendedStepDTO[] = Array.isArray(
    summaryState?.recommendedSteps
  )
    ? (summaryState.recommendedSteps as DebriefRecommendedStepDTO[])
    : [];
  const mockSummary = isRecord(summaryState?.mockSummary)
    ? (summaryState.mockSummary as unknown as DebriefMockSummaryDTO)
    : null;
  const highlightedTopicId =
    typeof summaryState?.highlightedTopicId === 'string' && summaryState.highlightedTopicId.trim()
      ? summaryState.highlightedTopicId.trim()
      : null;

  const [selectedScenarioFilter, setSelectedScenarioFilter] = useState<string>('all');
  const mockTriageRendersScoreLegend = Boolean(
    mockSummary && mockSummary.domainBreakdown.length > 0
  );

  const priorityChips = allChips.filter((c) => !c.isCorrect || c.flagged);
  const baseDisplayChips = priorityChips.length > 0 ? priorityChips : allChips;
  const displayChips =
    mockSummary && selectedScenarioFilter !== 'all'
      ? baseDisplayChips.filter((c) => c.scenarioId === selectedScenarioFilter)
      : baseDisplayChips;
  const showingAllForPerfect = priorityChips.length === 0 && allChips.length > 0;

  const handleJumpToItem = (chip: DebriefSummaryItemChipDTO) => {
    const scenarioPrefix = chip.scenarioNumber ? ` in Scenario ${chip.scenarioNumber}` : '';
    const prompt = !chip.isCorrect
      ? `Walk me through Question ${chip.questionNumber}${scenarioPrefix} (Exam objective ${chip.primaryTaskStatementId}): explain why ${chip.selectedDisplayLetter ? `option ${chip.selectedDisplayLetter}` : 'leaving it blank'} missed the rule and why option ${chip.correctDisplayLetter} is right.`
      : `Walk me through Question ${chip.questionNumber}${scenarioPrefix} (Exam objective ${chip.primaryTaskStatementId}) to double-check my reasoning and try extra practice if helpful.`;

    if (callbacks.onAskTutorAboutElement) {
      callbacks.onAskTutorAboutElement(prompt, {
        action: 'focus_debrief_item',
        surfaceId,
        focusItemPosition: chip.itemPosition,
        itemPosition: chip.itemPosition,
        questionNumber: chip.questionNumber,
        primaryTaskStatementId: chip.primaryTaskStatementId,
        isCorrect: chip.isCorrect,
        isUnanswered: chip.isUnanswered,
        flagged: chip.flagged,
        ...(chip.scenarioId ? { scenarioId: chip.scenarioId } : {}),
        ...(chip.scenarioNumber ? { scenarioNumber: chip.scenarioNumber } : {}),
      });
    }
  };

  const handleAskScenarioMisses = (scenario: DebriefMockScenarioOverviewDTO) => {
    const cleanTitle = stripScenarioPrefix(scenario.title);
    const titleSuffix =
      cleanTitle && !/^Scenario\s+\d+$/i.test(cleanTitle) ? ` (${cleanTitle})` : '';
    const prompt = `Walk me through my missed questions in Scenario ${scenario.scenarioNumber}${titleSuffix} and the key rules behind them.`;
    if (callbacks.onAskTutorAboutElement) {
      callbacks.onAskTutorAboutElement(prompt, {
        action: 'ask_scenario_misses',
        surfaceId,
        scenarioId: scenario.scenarioId,
        scenarioNumber: scenario.scenarioNumber,
      });
    }
  };

  return (
    <article
      data-testid="debrief-summary-widget"
      data-surface-id={surfaceId}
      className="panel min-w-0 space-y-6 p-4 sm:p-6"
    >
      {/* Header & Server-Built Provenance */}
      <header className="space-y-2 border-b border-line pb-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-note">
          <span
            data-testid="debrief-summary-server-built"
            className="text-accent"
          >
            Go over your mistakes
          </span>
          <span
            data-testid="debrief-ungraded-drills-note"
            className="tag"
          >
            {ungradedDrillsNote}
          </span>
        </div>

        <h2
          data-testid="debrief-summary-title"
          className="text-lead font-medium text-ink break-words"
        >
          {formTitle}
        </h2>

        <p className="text-note text-ink-faint">
          {mockSummary
            ? 'Built from your submitted mock exam. Extra practice here is ungraded and never changes your progress or clears review suggestions.'
            : 'Built from your submitted attempt. Extra practice here is ungraded and never changes your progress.'}
        </p>
      </header>

      {/* Overall Score Grid */}
      {overallScore && (
        <dl
          data-testid="debrief-summary-score"
          className="grid grid-cols-2 gap-3 sm:grid-cols-3"
        >
          <div
            className={`rounded-lg border p-3.5 ${getAccuracySurfaceClass(
              overallScore.accuracyPct
            )}`}
          >
            <dt className="text-note text-ink-faint">Score</dt>
            <dd
              data-testid="debrief-summary-accuracy"
              className={`mt-1 text-lead font-semibold tabular-nums ${getAccuracyClass(
                overallScore.accuracyPct
              )}`}
            >
              {formatAccuracyPct(overallScore.accuracyPct)}
            </dd>
            <p
              data-testid="debrief-summary-correct-count"
              className="mt-0.5 text-note text-ink-muted tabular-nums"
            >
              {overallScore.correctCount} / {overallScore.totalItems} correct
            </p>
          </div>

          <div className="rounded-lg border border-line bg-raised p-3.5">
            <dt className="text-note text-ink-faint">Elapsed time</dt>
            <dd
              data-testid="debrief-summary-elapsed"
              className="mt-1 text-lead font-medium text-ink tabular-nums"
            >
              {formatElapsedShort(overallScore.elapsedSeconds)}
            </dd>
            <p className="mt-0.5 text-note text-ink-faint">Submitted sitting</p>
          </div>

          <div className="col-span-2 rounded-lg border border-line bg-raised p-3.5 sm:col-span-1">
            <dt className="text-note text-ink-faint">Review focus</dt>
            <dd className="mt-1 text-ui font-medium text-ink tabular-nums">
              {overallScore.isPerfectScore
                ? '100% · Perfect'
                : `${overallScore.missedCount} missed`}
            </dd>
            <p className="mt-0.5 text-note text-ink-faint tabular-nums">
              {overallScore.flaggedCount} flagged
              {overallScore.unansweredCount > 0
                ? ` · ${overallScore.unansweredCount} blank`
                : ''}
            </p>
          </div>
        </dl>
      )}

      {/* Mock Exam Triage Panel (First attempt vs Practice, Top Gap Cluster, 5-Domain, Scenarios, Review Flags) */}
      {mockSummary && (
        <MockTriagePanel
          mockSummary={mockSummary}
          allChips={allChips}
          onJumpToItem={handleJumpToItem}
          onAskScenarioMisses={handleAskScenarioMisses}
        />
      )}

      {/* Progress update (Topic tests only) */}
      {masteryDelta?.appliesToMastery && (masteryDelta.topic || masteryDelta.examDomain) && (
        <section
          aria-label="Progress update"
          data-testid="debrief-summary-mastery-delta"
          className="space-y-2.5"
        >
          <h3 className="text-ui font-medium text-ink">Progress update (from topic test)</h3>
          <div className="space-y-2">
            {masteryDelta.topic && (
              <DeltaRow
                label="Topic progress"
                entry={masteryDelta.topic}
                testId="debrief-mastery-delta-topic"
              />
            )}
            {masteryDelta.examDomain && (
              <DeltaRow
                label="Exam area progress"
                entry={masteryDelta.examDomain}
                testId="debrief-mastery-delta-domain"
              />
            )}
          </div>
        </section>
      )}

      {/* Topic & Exam Objective Breakdown (< 80% highlighted) */}
      {(topicBreakdown.length > 0 || taskStatementBreakdown.length > 0) && (
        <section
          aria-label="Topic and exam objective breakdown"
          data-testid="debrief-summary-breakdown"
          className="space-y-3 border-t border-line pt-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-ui font-medium text-ink">
              Topic &amp; exam objective breakdown
            </h3>
            {!mockTriageRendersScoreLegend && (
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
            )}
          </div>

          {topicBreakdown.length > 0 && (
            <ul className="space-y-2">
              {topicBreakdown.map((row) => {
                const isHighlighted = highlightedTopicId === row.topicId;
                return (
                  <li
                    key={row.topicId}
                    data-testid={`debrief-topic-breakdown-${row.topicId}`}
                    data-below-threshold={row.belowThreshold ? 'true' : 'false'}
                    data-highlighted={isHighlighted ? 'true' : 'false'}
                    className={`rounded-lg border px-3.5 py-2.5 ${
                      isHighlighted
                        ? 'border-role-agent/60 bg-role-agent/[0.08]'
                        : getAccuracySurfaceClass(row.accuracyPct)
                    }`}
                  >
                    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="text-ui font-medium text-ink break-words">
                          {row.title}
                        </span>
                        {isHighlighted && (
                          <span
                            data-testid={`debrief-topic-highlighted-badge-${row.topicId}`}
                            className="tag border-role-agent/50 bg-role-agent/[0.12] text-role-agent"
                          >
                            Tutor focus
                          </span>
                        )}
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
                );
              })}
            </ul>
          )}

          {taskStatementBreakdown.length > 0 && (
            <ul className="space-y-2">
              {taskStatementBreakdown.map((row) => (
                <li
                  key={row.taskStatementId}
                  data-testid={`debrief-ts-breakdown-${row.taskStatementId}`}
                  data-below-threshold={row.belowThreshold ? 'true' : 'false'}
                  className={`rounded-lg border px-3.5 py-2.5 ${getAccuracySurfaceClass(
                    row.accuracyPct
                  )}`}
                >
                  <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <span className="text-note font-medium text-accent tabular-nums">
                        Exam objective {row.taskStatementId}
                      </span>{' '}
                      <span className="text-ui text-ink break-words">{row.title}</span>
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
          )}
        </section>
      )}

      {/* Missed / Flagged Quick-Jump Chips */}
      {baseDisplayChips.length > 0 && (
        <section
          aria-label="Question quick jump"
          data-testid="debrief-item-chips"
          className="space-y-3 border-t border-line pt-4"
        >
          <div>
            <h3 className="text-ui font-medium text-ink">
              {showingAllForPerfect
                ? 'All questions — pick any item for a closer look or extra practice'
                : 'Missed & flagged items — jump into Tutor review'}
            </h3>
            <p className="mt-0.5 text-note text-ink-faint">
              {mockSummary
                ? 'Select any question to focus it and its scenario in the Tutor.'
                : 'Select a question to focus it in the Tutor.'}
            </p>
          </div>

          {mockSummary && mockSummary.scenarioBreakdown.length > 0 && (
            <div
              role="group"
              aria-label="Filter questions by scenario"
              className="flex flex-wrap gap-1.5"
            >
              <button
                type="button"
                aria-pressed={selectedScenarioFilter === 'all'}
                onClick={() => setSelectedScenarioFilter('all')}
                className={`rounded-full border px-2.5 py-1 text-note tabular-nums transition-colors ${
                  selectedScenarioFilter === 'all'
                    ? 'border-accent bg-raised text-accent'
                    : 'border-line bg-canvas text-ink-muted hover:text-ink'
                }`}
              >
                All ({baseDisplayChips.length})
              </button>
              {mockSummary.scenarioBreakdown.map((sc) => {
                const count = baseDisplayChips.filter((c) => c.scenarioId === sc.scenarioId).length;
                const active = selectedScenarioFilter === sc.scenarioId;
                return (
                  <button
                    key={sc.scenarioId}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSelectedScenarioFilter(sc.scenarioId)}
                    className={`rounded-full border px-2.5 py-1 text-note tabular-nums transition-colors ${
                      active
                        ? 'border-accent bg-raised text-accent'
                        : 'border-line bg-canvas text-ink-muted hover:text-ink'
                    }`}
                  >
                    S{sc.scenarioNumber} ({count})
                  </button>
                );
              })}
            </div>
          )}

          {/* Quick-Jump Item Chip Legend */}
          <div
            aria-label="Question status legend"
            className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-note text-ink-muted"
          >
            <span className="inline-flex items-center gap-1.5">
              <Check aria-hidden="true" className="size-3.5 text-ok" />
              <span>Correct</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <X aria-hidden="true" className="size-3.5 text-bad" />
              <span>Missed</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Minus aria-hidden="true" className="size-3.5 text-warn" />
              <span>Unanswered</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Flag aria-hidden="true" className="size-3 text-warn" />
              <span>Flagged</span>
            </span>
          </div>

          {displayChips.length === 0 ? (
            <p className="text-note text-ink-faint">
              No missed or flagged items in this scenario.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {displayChips.map((chip) => {
                const statusTone = chip.isCorrect
                  ? 'border-ok/35 bg-ok/[0.09] text-ok hover:border-ok/60'
                  : chip.isUnanswered
                    ? 'border-warn/45 bg-warn/[0.08] text-ink hover:border-accent'
                    : 'border-bad/45 bg-bad/[0.08] text-ink hover:border-accent';

                return (
                  <button
                    key={chip.itemPosition}
                    type="button"
                    data-testid={`debrief-chip-item-${chip.itemPosition}`}
                    onClick={() => handleJumpToItem(chip)}
                    className={`inline-flex min-h-10 items-center gap-2 rounded-lg border px-3 py-1.5 text-left text-note transition-colors ${statusTone}`}
                  >
                    {chip.isCorrect ? (
                      <Check aria-hidden="true" className="size-3.5 shrink-0 text-ok" />
                    ) : chip.isUnanswered ? (
                      <Minus aria-hidden="true" className="size-3.5 shrink-0 text-warn" />
                    ) : (
                      <X aria-hidden="true" className="size-3.5 shrink-0 text-bad" />
                    )}
                    <span className="font-semibold tabular-nums">
                      Q{chip.questionNumber}
                    </span>
                    {chip.scenarioNumber ? (
                      <span className="tabular-nums text-ink-faint">S{chip.scenarioNumber}</span>
                    ) : null}
                    <span className="tabular-nums text-ink-faint">
                      Exam objective {chip.primaryTaskStatementId}
                    </span>
                    <span className="tabular-nums text-ink-muted">
                      {chip.isCorrect
                        ? chip.correctDisplayLetter
                        : `${chip.selectedDisplayLetter ?? 'Blank'} → ${chip.correctDisplayLetter}`}
                    </span>
                    {chip.flagged && (
                      <Flag
                        aria-label="Flagged"
                        className="size-3 shrink-0 text-warn"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Targeted Lesson steps for missed/blank questions (deduplicated) */}
      {recommendedSteps.length > 0 && (
        <section
          aria-label="Lesson steps to review"
          data-testid="debrief-recommended-steps"
          className="space-y-3 border-t border-line pt-4"
        >
          <div>
            <h3 className="text-ui font-medium text-ink">Steps to review</h3>
            <p className="mt-0.5 text-note text-ink-faint">
              Jump straight to the lesson step that teaches each missed idea. Your review stays
              saved.
            </p>
          </div>

          <ul className="space-y-2">
            {recommendedSteps.map((step) => (
              <li key={`${step.lessonId}::${step.beatId}`}>
                <Link
                  href={step.href}
                  data-testid={`debrief-recommended-step-${step.lessonId}-${step.beatId}`}
                  className="flex items-start justify-between gap-3 rounded-lg border border-accent/35 bg-raised px-3.5 py-3 text-ui transition-colors hover:border-accent"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <BookOpen aria-hidden="true" className="size-4 shrink-0 text-accent" />
                      <span className="text-note font-medium text-accent">Review this:</span>
                      <span className="font-medium text-ink break-words">{step.stepTitle}</span>
                    </div>
                    <p className="mt-1 text-note text-ink-muted">
                      {step.lessonTitle} · Step {step.stepNumber}
                      {step.questionNumbers.length > 0
                        ? ` · ${step.questionNumbers.length === 1 ? `Question ${step.questionNumbers[0]}` : `Questions ${step.questionNumbers.join(', ')}`}`
                        : ''}
                    </p>
                  </div>
                  <ArrowUpRight aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-accent" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Recommended lessons (preserves review session when clicked!) */}
      {recommendedLessons.length > 0 && (
        <section
          aria-label="Recommended lessons"
          data-testid="debrief-recommended-lessons"
          className="space-y-3 border-t border-line pt-4"
        >
          <div>
            <h3 className="text-ui font-medium text-ink">Recommended lessons</h3>
            <p className="mt-0.5 text-note text-ink-faint">
              Following a lesson keeps this review saved so you can come back anytime.
            </p>
          </div>

          <ul className="space-y-2">
            {recommendedLessons.map((lesson) => (
              <li key={lesson.lessonId}>
                <Link
                  href={lesson.href}
                  data-testid={`debrief-recommended-lesson-${lesson.lessonId}`}
                  className="flex items-start justify-between gap-3 rounded-lg border border-line bg-raised px-3.5 py-3 text-ui transition-colors hover:border-ink-faint"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <BookOpen aria-hidden="true" className="size-4 shrink-0 text-accent" />
                      <span className="font-medium text-ink break-words">{lesson.title}</span>
                      {lesson.isLab && (
                        <span className="tag bg-surface">
                          Lab
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-note text-ink-muted">
                      <InlineText text={lesson.reason} />
                    </p>
                  </div>
                  <ArrowUpRight aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-accent" />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Allowlisted Tutor Note & Citations */}
      <div className="space-y-3 empty:hidden">
        <TutorNote state={summaryState} />
        <Sources indices={summaryState?.citations} />
      </div>

      {/* Quiet link back to Results */}
      {resultsUrl && (
        <div className="border-t border-line pt-3">
          <Link
            href={resultsUrl}
            data-testid="debrief-summary-results-link"
            className="btn-quiet text-note"
          >
            Back to results
          </Link>
        </div>
      )}
    </article>
  );
}
