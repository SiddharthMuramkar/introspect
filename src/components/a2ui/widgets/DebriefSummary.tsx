'use client';

import { useState } from 'react';
import Link from 'next/link';
import type { ComponentContext } from '@a2ui/web_core/v1_0';
import { ArrowUpRight, BookOpen, Check, Flag, Minus, X } from 'lucide-react';
import { MockTriagePanel } from '@/components/debrief/MockTriagePanel';
import {
  FLAT_MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE,
  buildDebriefItemChipPrompt,
} from '@/components/debrief/debrief-client';
import { ScoreMeter } from '@/components/assessments/ScoreMeter';
import { assessmentQuietAction } from '@/components/assessments/assessment-presentation';
import {
  formatDisplayLettersCompact,
  normalizePickCount,
  resolveItemLetters,
} from '@/lib/assessments/multi-response';
import { stripScenarioPrefix } from '@/lib/assessments/scenario-labels';
import {
  formatExamObjectiveLabel,
  formatTaskStatementHeadingLabel,
  formatTaskStatementPairedParts,
  isArchitectFoundationsExam,
} from '@/lib/course/learner-copy';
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
  getMasteryTextClass,
  getScoreTextClass,
} from '@/lib/ui/score-bands';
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

function bandTextClass(band: MasteryBand): string {
  return getMasteryTextClass(band === 'mastered' ? 'strong' : band);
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
      className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-3"
    >
      <div className="min-w-0">
        <p className="text-note text-ink-faint">{label}</p>
        <p className="text-ui font-medium text-ink break-words">{entry.title}</p>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-note tabular-nums">
        <span className={bandTextClass(entry.before.band)}>
          {formatMasterySnap(entry.before)}
        </span>
        <span aria-hidden="true" className="text-ink-faint">
          →
        </span>
        <span className={`font-semibold ${bandTextClass(entry.after.band)}`}>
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

  const examId =
    typeof summaryState?.examId === 'string' && summaryState.examId.trim()
      ? summaryState.examId.trim()
      : null;
  const isAf = isArchitectFoundationsExam(examId);

  const formTitle =
    typeof summaryState?.formTitle === 'string' && summaryState.formTitle
      ? summaryState.formTitle
      : titleProp;
  const resultsUrl =
    typeof summaryState?.resultsUrl === 'string' ? summaryState.resultsUrl : null;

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
  const hasMockScenarios = Boolean(mockSummary && mockSummary.scenarioBreakdown.length > 0);
  const isFlatMock = Boolean(mockSummary && !hasMockScenarios);
  const ungradedDrillsNote = isFlatMock
    ? FLAT_MOCK_DEBRIEF_UNGRADED_DRILLS_NOTE
    : typeof summaryState?.ungradedDrillsNote === 'string'
      ? summaryState.ungradedDrillsNote
      : 'Extra practice — does not change your progress';
  const highlightedTopicId =
    typeof summaryState?.highlightedTopicId === 'string' && summaryState.highlightedTopicId.trim()
      ? summaryState.highlightedTopicId.trim()
      : null;

  const taskStatementTitleById = new Map(
    taskStatementBreakdown.map((row) => [row.taskStatementId, row.title])
  );

  const [selectedScenarioFilter, setSelectedScenarioFilter] = useState<string>('all');
  const mockTriageRendersScoreLegend = Boolean(
    mockSummary && mockSummary.domainBreakdown.length > 0
  );
  const isTutorStreaming = Boolean(callbacks.isTutorStreaming);

  const priorityChips = allChips.filter((c) => !c.isCorrect || c.flagged);
  const baseDisplayChips = priorityChips.length > 0 ? priorityChips : allChips;
  const displayChips =
    hasMockScenarios && selectedScenarioFilter !== 'all'
      ? baseDisplayChips.filter((c) => c.scenarioId === selectedScenarioFilter)
      : baseDisplayChips;
  const showingAllForPerfect = priorityChips.length === 0 && allChips.length > 0;

  const handleJumpToItem = (chip: DebriefSummaryItemChipDTO) => {
    if (isTutorStreaming) return;
    const prompt = buildDebriefItemChipPrompt(chip, {
      examId,
      fallbackSkillTitle: taskStatementTitleById.get(chip.primaryTaskStatementId),
      hasMockScenarios,
    });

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
        ...(hasMockScenarios && chip.scenarioId ? { scenarioId: chip.scenarioId } : {}),
        ...(hasMockScenarios && chip.scenarioNumber
          ? { scenarioNumber: chip.scenarioNumber }
          : {}),
      });
    }
  };

  const handleAskScenarioMisses = (scenario: DebriefMockScenarioOverviewDTO) => {
    if (isTutorStreaming) return;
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
      className="mx-auto min-w-0 max-w-3xl space-y-5 bg-canvas"
    >
      <header className="space-y-1.5 border-b border-line pb-4">
        <span data-testid="debrief-summary-server-built" className="sr-only">
          Go over your mistakes
        </span>
        <h2 className="hidden font-display text-title text-ink lg:block">Summary</h2>
        <h2
          data-testid="debrief-summary-title"
          className="font-display text-title text-balance text-ink lg:hidden"
        >
          {formTitle}
        </h2>
        <p data-testid="debrief-ungraded-drills-note" className="text-note text-ink-muted lg:hidden">
          {ungradedDrillsNote}
        </p>
      </header>

      {/* Overall Score Grid */}
      {overallScore && (
        <dl
          data-testid="debrief-summary-score"
          className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3"
        >
          <div>
            <dt className="text-note text-ink-faint">Score</dt>
            <dd
              data-testid="debrief-summary-accuracy"
              className={`mt-1 text-lead font-semibold tabular-nums ${getScoreTextClass(
                overallScore.accuracyPct
              )}`}
            >
              {formatAccuracyPct(overallScore.accuracyPct)}
            </dd>
            <dd
              data-testid="debrief-summary-correct-count"
              className="mt-0.5 text-note text-ink-muted tabular-nums"
            >
              {overallScore.correctCount} / {overallScore.totalItems} correct
            </dd>
          </div>

          <div>
            <dt className="text-note text-ink-faint">Elapsed time</dt>
            <dd
              data-testid="debrief-summary-elapsed"
              className="mt-1 text-lead font-medium text-ink tabular-nums"
            >
              {formatElapsedShort(overallScore.elapsedSeconds)}
            </dd>
            <dd className="mt-0.5 text-note text-ink-faint">Submitted sitting</dd>
          </div>

          <div className="col-span-2 border-t border-line pt-3 sm:col-span-1 sm:border-t-0 sm:pt-0">
            <dt className="text-note text-ink-faint">Review focus</dt>
            <dd className="mt-1 text-ui font-medium text-ink tabular-nums">
              {overallScore.isPerfectScore
                ? '100% · Perfect'
                : `${overallScore.missedCount} missed`}
            </dd>
            <dd className="mt-0.5 text-note text-ink-faint tabular-nums">
              {overallScore.flaggedCount} flagged
              {overallScore.unansweredCount > 0
                ? ` · ${overallScore.unansweredCount} blank`
                : ''}
            </dd>
          </div>
        </dl>
      )}

      {/* Mock Exam Triage Panel (First attempt vs Practice, Top Gap Cluster, Domain Breakdown, Scenarios, Review Flags) */}
      {mockSummary && (
        <MockTriagePanel
          mockSummary={mockSummary}
          allChips={allChips}
          onJumpToItem={handleJumpToItem}
          onAskScenarioMisses={handleAskScenarioMisses}
          isTutorStreaming={isTutorStreaming}
          examId={examId}
        />
      )}

      {/* Progress update (Topic tests only) */}
      {masteryDelta?.appliesToMastery && (masteryDelta.topic || masteryDelta.examDomain) && (
        <section
          aria-label="Progress update"
          data-testid="debrief-summary-mastery-delta"
          className="space-y-2 border-t border-line pt-4"
        >
          <h3 className="text-ui font-medium text-ink">Progress update (from topic test)</h3>
          <div className="divide-y divide-line border-y border-line">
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

      {/* Topic & Exam Objective / Skill Breakdown (< 80% highlighted) */}
      {(topicBreakdown.length > 0 || taskStatementBreakdown.length > 0) && (
        <section
          aria-label={
            isAf ? 'Topic and exam objective breakdown' : 'Topic and exam skill breakdown'
          }
          data-testid="debrief-summary-breakdown"
          className="space-y-3 border-t border-line pt-4"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-ui font-medium text-ink">
              {isAf ? 'Topic & exam objective breakdown' : 'Topic & exam skill breakdown'}
            </h3>
            {!mockTriageRendersScoreLegend && (
              <div
                role="region"
                aria-label="Score band legend"
                className="flex flex-wrap items-center gap-x-3 gap-y-1 text-note text-ink-faint tabular-nums"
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
            )}
          </div>

          {topicBreakdown.length > 0 && (
            <ul className="divide-y divide-line border-y border-line">
              {topicBreakdown.map((row) => {
                const isHighlighted = highlightedTopicId === row.topicId;
                return (
                  <li
                    key={row.topicId}
                    data-testid={`debrief-topic-breakdown-${row.topicId}`}
                    data-below-threshold={row.belowThreshold ? 'true' : 'false'}
                    data-highlighted={isHighlighted ? 'true' : 'false'}
                    className={`py-3 ${
                      isHighlighted ? 'border-l-2 border-l-accent pl-3' : ''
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
                            className="text-note font-medium text-accent"
                          >
                            Tutor focus
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-2.5 text-note tabular-nums">
                        <span className="text-ink-muted">
                          {row.correct}/{row.total}
                        </span>
                        <span className={`font-semibold ${getScoreTextClass(row.accuracyPct)}`}>
                          {formatAccuracyPct(row.accuracyPct)}
                        </span>
                        {row.belowThreshold && (
                          <span className={`font-medium ${getScoreTextClass(row.accuracyPct)}`}>
                            Below 80%
                          </span>
                        )}
                      </div>
                    </div>
                    <ScoreMeter accuracyPct={row.accuracyPct} className="mt-2 w-full" />
                  </li>
                );
              })}
            </ul>
          )}

          {taskStatementBreakdown.length > 0 && (
            <ul className="divide-y divide-line border-y border-line">
              {taskStatementBreakdown.map((row) => {
                const paired = formatTaskStatementPairedParts({
                  examId,
                  taskStatementId: row.taskStatementId,
                  title: row.title,
                  learnerLabel: row.learnerLabel,
                });
                return (
                  <li
                    key={row.taskStatementId}
                    data-testid={`debrief-ts-breakdown-${row.taskStatementId}`}
                    data-below-threshold={row.belowThreshold ? 'true' : 'false'}
                    className="py-3"
                  >
                    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <span className="text-note font-medium text-ink-muted tabular-nums">
                          {paired.label}
                        </span>
                        {paired.description ? (
                          <>
                            {' '}
                            <span className="text-ui text-ink break-words">
                              {paired.description}
                            </span>
                          </>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-2.5 text-note tabular-nums">
                        <span className="text-ink-muted">
                          {row.correct}/{row.total}
                        </span>
                        <span className={`font-semibold ${getScoreTextClass(row.accuracyPct)}`}>
                          {formatAccuracyPct(row.accuracyPct)}
                        </span>
                        {row.belowThreshold && (
                          <span className={`font-medium ${getScoreTextClass(row.accuracyPct)}`}>
                            Below 80%
                          </span>
                        )}
                      </div>
                    </div>
                    <ScoreMeter accuracyPct={row.accuracyPct} className="mt-2 w-full" />
                  </li>
                );
              })}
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
              {hasMockScenarios
                ? 'Select any question to focus it and its scenario in the Tutor.'
                : isFlatMock
                  ? 'Select any question to focus it in the Tutor.'
                  : 'Select a question to focus it in the Tutor.'}
            </p>
          </div>

          {hasMockScenarios && mockSummary && (
            <div
              role="group"
              aria-label="Filter questions by scenario"
              className="flex flex-wrap gap-2"
            >
              <button
                type="button"
                aria-pressed={selectedScenarioFilter === 'all'}
                onClick={() => setSelectedScenarioFilter('all')}
                className={`inline-flex min-h-11 items-center rounded-full border px-3.5 py-2 text-note font-medium tabular-nums transition-colors sm:py-1.5 lg:min-h-10 ${
                  selectedScenarioFilter === 'all'
                    ? 'border-accent bg-raised text-ink'
                    : 'border-line-strong bg-canvas text-ink-muted hover:bg-raised hover:text-ink'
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
                    className={`inline-flex min-h-11 items-center rounded-full border px-3.5 py-2 text-note font-medium tabular-nums transition-colors sm:py-1.5 lg:min-h-10 ${
                      active
                        ? 'border-accent bg-raised text-ink'
                        : 'border-line-strong bg-canvas text-ink-muted hover:bg-raised hover:text-ink'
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
            role="region"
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
                const { selectedLetters, correctLetters } = resolveItemLetters(chip);
                const explicitPickCount = normalizePickCount(chip.pickCount);
                const effectivePickCount: 2 | 3 | null =
                  explicitPickCount ??
                  (correctLetters.length === 2 || correctLetters.length === 3
                    ? (correctLetters.length as 2 | 3)
                    : null);
                const isMultiResponse = effectivePickCount !== null;
                const isMultiComplete =
                  isMultiResponse && selectedLetters.length >= effectivePickCount;
                const effectiveUnanswered = isMultiResponse
                  ? chip.isUnanswered || !isMultiComplete
                  : chip.isUnanswered;
                const statusSrLabel = chip.isCorrect
                  ? 'Correct'
                  : effectiveUnanswered
                    ? 'Unanswered'
                    : 'Missed';
                const compactCorrect = isMultiResponse
                  ? formatDisplayLettersCompact(correctLetters) || chip.correctDisplayLetter
                  : (correctLetters[0] ?? chip.correctDisplayLetter);
                const chipAnswerLabel = isMultiResponse
                  ? chip.isCorrect
                    ? compactCorrect
                    : `${isMultiComplete ? formatDisplayLettersCompact(selectedLetters) : 'Blank'} → ${compactCorrect}`
                  : chip.isCorrect
                    ? compactCorrect
                    : `${selectedLetters[0] ?? chip.selectedDisplayLetter ?? 'Blank'} → ${compactCorrect}`;
                const objectiveLabel = formatExamObjectiveLabel(chip.primaryTaskStatementId);
                const chipSkillLabel = formatTaskStatementHeadingLabel({
                  examId,
                  taskStatementId: chip.primaryTaskStatementId,
                  title:
                    chip.primaryTaskStatementTitle ??
                    taskStatementTitleById.get(chip.primaryTaskStatementId),
                });

                return (
                  <button
                    key={chip.itemPosition}
                    type="button"
                    disabled={isTutorStreaming}
                    data-testid={`debrief-chip-item-${chip.itemPosition}`}
                    onClick={() => handleJumpToItem(chip)}
                    className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-line-strong bg-raised px-3 py-1.5 text-left text-note text-ink transition-colors hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-10"
                  >
                    {chip.isCorrect ? (
                      <Check aria-hidden="true" className="size-3.5 shrink-0 text-ok" />
                    ) : effectiveUnanswered ? (
                      <Minus aria-hidden="true" className="size-3.5 shrink-0 text-warn" />
                    ) : (
                      <X aria-hidden="true" className="size-3.5 shrink-0 text-bad" />
                    )}
                    <span className="sr-only">{statusSrLabel}</span>
                    <span className="font-semibold tabular-nums">
                      Q{chip.questionNumber}
                    </span>
                    {hasMockScenarios && chip.scenarioNumber ? (
                      <span className="tabular-nums text-ink-faint">S{chip.scenarioNumber}</span>
                    ) : null}
                    {isAf ? (
                      <span className="tabular-nums text-ink-faint" title={objectiveLabel}>
                        <span className="sr-only">{objectiveLabel}</span>
                        <span aria-hidden="true">{chip.primaryTaskStatementId}</span>
                      </span>
                    ) : (
                      <span className="text-ink-faint">{chipSkillLabel}</span>
                    )}
                    <span className="tabular-nums text-ink-muted">
                      {chipAnswerLabel}
                    </span>
                    {chip.flagged && (
                      <Flag
                        role="img"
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
          className="space-y-2.5 border-t border-line pt-4"
        >
          <div>
            <h3 className="text-ui font-medium text-ink">Steps to review</h3>
            <p className="mt-0.5 text-note text-ink-faint">
              Jump straight to the lesson step that teaches each missed idea. Your review stays
              saved.
            </p>
          </div>

          <ul className="divide-y divide-line border-y border-line">
            {recommendedSteps.map((step) => (
              <li key={`${step.lessonId}::${step.beatId}`}>
                <Link
                  href={step.href}
                  data-testid={`debrief-recommended-step-${step.lessonId}-${step.beatId}`}
                  className="group flex min-h-11 items-start justify-between gap-3 py-3 text-ui transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <BookOpen aria-hidden="true" className="size-4 shrink-0 text-ink-faint" />
                      <span className="text-note font-medium text-ink-muted">Review this:</span>
                      <span className="font-medium text-accent underline-offset-4 group-hover:text-accent-hover group-hover:underline break-words">
                        {step.stepTitle}
                      </span>
                    </div>
                    <p className="mt-1 text-note text-ink-muted">
                      {step.lessonTitle} · Step {step.stepNumber}
                      {step.questionNumbers.length > 0
                        ? ` · ${step.questionNumbers.length === 1 ? `Question ${step.questionNumbers[0]}` : `Questions ${step.questionNumbers.join(', ')}`}`
                        : ''}
                    </p>
                  </div>
                  <ArrowUpRight
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-ink-faint transition-colors group-hover:text-accent"
                  />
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
          className="space-y-2.5 border-t border-line pt-4"
        >
          <div>
            <h3 className="text-ui font-medium text-ink">Recommended lessons</h3>
            <p className="mt-0.5 text-note text-ink-faint">
              Following a lesson keeps this review saved so you can come back anytime.
            </p>
          </div>

          <ul className="divide-y divide-line border-y border-line">
            {recommendedLessons.map((lesson) => (
              <li key={lesson.lessonId}>
                <Link
                  href={lesson.href}
                  data-testid={`debrief-recommended-lesson-${lesson.lessonId}`}
                  className="group flex min-h-11 items-start justify-between gap-3 py-3 text-ui transition-colors"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <BookOpen aria-hidden="true" className="size-4 shrink-0 text-ink-faint" />
                      <span className="font-medium text-accent underline-offset-4 group-hover:text-accent-hover group-hover:underline break-words">
                        {lesson.title}
                      </span>
                      {lesson.isLab && <span className="tag">Lab</span>}
                    </div>
                    <p className="mt-1 text-note text-ink-muted">
                      <InlineText text={lesson.reason} />
                    </p>
                  </div>
                  <ArrowUpRight
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-ink-faint transition-colors group-hover:text-accent"
                  />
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
            className={`${assessmentQuietAction} text-note`}
          >
            Back to results
          </Link>
        </div>
      )}
    </article>
  );
}
