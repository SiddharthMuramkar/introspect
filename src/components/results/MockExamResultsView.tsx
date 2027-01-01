'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, ChevronDown, ExternalLink, Flag, MessageSquare, X } from 'lucide-react';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav, type TopNavExamOption } from '@/components/chrome/TopNav';
import { PlainMarkdown } from '@/components/assessments/PlainMarkdown';
import { ScoreMeter } from '@/components/assessments/ScoreMeter';
import { ResultsBreakdownScore } from './ResultsBreakdownScore';
import { readAttemptExpiredUnsavedAnswers } from '@/lib/assessments/offline-buffer';
import { computeResultsExpiredUnsavedDiff } from '@/lib/assessments/offline-save';
import {
  formatDisplayLettersProse,
  normalizePickCount,
  normalizeSelectedOptionIds,
  resolveItemLetters,
} from '@/lib/assessments/multi-response';
import { getScenarioShortName } from '@/lib/assessments/scenario-labels';
import {
  buildItemTeachingStepPlan,
  type ItemTeachingStepPlan,
} from '@/lib/assessments/teaching-steps';
import type {
  AttemptResultsDTO,
  MockFixRoundSummaryDTO,
  ResultsFilterTab,
  ResultsItemDTO,
} from '@/lib/assessments/types';
import { createDoubleClickGuard } from '@/lib/ui/double-click-guard';
import {
  getScoreBandLabel,
  getScoreChipClass,
  getScoreTextClass,
} from '@/lib/ui/score-bands';
import type { ExamCode } from '@/lib/content/exam-registry';
import {
  attemptCourseBackHref,
  attemptMocksBackHref,
  topicHref,
} from '@/lib/course/exam-urls';
import {
  formatExamDomainWeight,
  formatMockExamName,
  formatTaskStatementHeadingLabel,
  formatTaskStatementPairedParts,
  isArchitectFoundationsExam,
  sanitizeHumanTitle,
} from '@/lib/course/learner-copy';
import { numberToWord } from '@/lib/course/number-words';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import { formatAccuracyPct } from '@/lib/mastery/types';
import type { MockResultMetadataDTO } from '@/lib/mocks/types';

export interface MockExamResultsViewProps {
  results: AttemptResultsDTO;
  mockMeta: MockResultMetadataDTO;
  learnerEmail: string | null;
  examCode?: ExamCode | null;
  showExamParam?: boolean;
  isCourseOpen?: boolean;
  openExams?: readonly TopNavExamOption[];
  /** Optional server-provided Fix Round summary for first-attempt weak-objective review. */
  fixRoundSummary?: MockFixRoundSummaryDTO | null;
  /** Optional server-provided flag indicating an existing 1-to-1 Debrief session. */
  hasExistingDebrief?: boolean;
  /** Clean extension slot for Ticket #36 (Mock Exam Debrief CTA). */
  debriefActionSlot?: React.ReactNode;
  /** Clean per-item extension hook for Ticket #36 ("Ask Tutor in Debrief"). */
  renderItemActions?: (item: ResultsItemDTO) => React.ReactNode;
}

function formatMockFixSummaryHeader(params: {
  stepCount: number;
  coveredMistakeCount: number;
  totalMistakeCount: number;
  roundCompleted: boolean;
}): string {
  const { stepCount, coveredMistakeCount, totalMistakeCount, roundCompleted } = params;
  if (roundCompleted) {
    return `${stepCount} of ${stepCount} ${stepCount === 1 ? 'step' : 'steps'} reviewed`;
  }
  if (stepCount === 1 && totalMistakeCount === 1) {
    return 'This step is behind your mistake.';
  }
  if (stepCount === 1) {
    return `This step is behind ${coveredMistakeCount} of your ${totalMistakeCount} mistakes.`;
  }
  return `These ${stepCount} steps are behind ${coveredMistakeCount} of your ${totalMistakeCount} mistakes.`;
}

function formatQuestionMissedLabel(count: number): string {
  return count === 1 ? '1 question missed' : `${count} questions missed`;
}

const RESULTS_LARGE_LIST_THRESHOLD = 10;
const RESULTS_PAGE_SIZE = 15;
const DEFAULT_EXPANDED_ON_LARGE = 3;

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

function formatTimestamp(iso: string | null, useLocalTime: boolean): string {
  if (!iso) return 'Just now';
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      ...(useLocalTime ? {} : { timeZone: 'UTC', timeZoneName: 'short' }),
    }).format(date);
  } catch {
    return iso;
  }
}

function extractStemPreview(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_~#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

interface MockQuestionReviewCardProps {
  item: ResultsItemDTO;
  taskStatementLabel: string;
  scenarioId: string | null;
  scenarioLabel: string | null;
  debriefUrl: string;
  teachingStepPlan?: ItemTeachingStepPlan;
  renderItemActions?: (item: ResultsItemDTO) => React.ReactNode;
  collapsible: boolean;
  isExpanded: boolean;
  onToggleExpand: (itemPosition: number, currentlyExpanded: boolean) => void;
}

function MockQuestionReviewCardImpl({
  item,
  taskStatementLabel,
  scenarioId,
  scenarioLabel,
  debriefUrl,
  teachingStepPlan,
  renderItemActions,
  collapsible,
  isExpanded,
  onToggleExpand,
}: MockQuestionReviewCardProps) {
  const verifiedRefs = useMemo(
    () => item.sourceRefs.filter((ref) => isAllowedOfficialUrl(ref.url)),
    [item.sourceRefs]
  );
  const { selectedLetters, correctLetters } = useMemo(
    () => resolveItemLetters(item),
    [item]
  );
  const explicitPickCount = normalizePickCount(item.pickCount);
  const effectivePickCount: 2 | 3 | null =
    explicitPickCount ??
    (correctLetters.length === 2 || correctLetters.length === 3
      ? (correctLetters.length as 2 | 3)
      : null);
  const isMultiResponse = effectivePickCount !== null;
  const isMultiComplete =
    isMultiResponse && selectedLetters.length >= effectivePickCount;
  const effectiveUnanswered = isMultiResponse
    ? item.isUnanswered || !isMultiComplete
    : item.isUnanswered;
  const selectedLettersSet = useMemo(
    () => (isMultiResponse ? new Set(selectedLetters) : null),
    [isMultiResponse, selectedLetters]
  );
  const correctLettersSet = useMemo(
    () => (isMultiResponse ? new Set(correctLetters) : null),
    [isMultiResponse, correctLetters]
  );
  const singleSelectedLetter = selectedLetters[0] ?? item.selectedDisplayLetter ?? null;
  const singleCorrectLetter = correctLetters[0] ?? item.correctDisplayLetter;
  const selectedProse = isMultiResponse ? formatDisplayLettersProse(selectedLetters) : '';
  const correctProse = isMultiResponse
    ? formatDisplayLettersProse(correctLetters) || item.correctDisplayLetter
    : singleCorrectLetter;
  const statusLabel = item.isCorrect
    ? 'Correct'
    : effectiveUnanswered
      ? 'Unanswered'
      : 'Incorrect';
  const statusClass = item.isCorrect
    ? 'text-ok'
    : effectiveUnanswered
      ? 'text-warn'
      : 'text-bad';
  const pickTextClass = item.isCorrect
    ? 'font-semibold text-ok'
    : effectiveUnanswered
      ? 'font-semibold text-warn'
      : 'font-semibold text-bad';
  const stemPreview = useMemo(
    () => (collapsible && !isExpanded ? extractStemPreview(item.stemMarkdown) : ''),
    [collapsible, isExpanded, item.stemMarkdown]
  );
  const showBody = !collapsible || isExpanded;

  return (
    <li
      data-testid={`results-item-${item.itemPosition}`}
      data-scenario-id={scenarioId ?? ''}
      data-result={
        item.isCorrect ? 'correct' : effectiveUnanswered ? 'unanswered' : 'incorrect'
      }
      className={`[&_.prose-code]:border-0 [&_.prose-code]:bg-raised ${collapsible ? '' : 'py-5'}`}
    >
      {collapsible ? (
        <button
          type="button"
          aria-expanded={isExpanded}
          aria-controls={`results-item-body-${item.itemPosition}`}
          data-testid={`results-item-toggle-${item.itemPosition}`}
          onClick={() => onToggleExpand(item.itemPosition, isExpanded)}
          className="flex min-h-11 w-full flex-col gap-2 rounded-sm py-3.5 text-left transition-colors hover:bg-raised sm:px-2"
        >
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-note">
              <span className="font-semibold text-ink tabular-nums">
                Question {item.itemPosition + 1}
              </span>
              {scenarioLabel && (
                <>
                  <span className="text-ink-faint">·</span>
                  <span className="text-ink-muted">{scenarioLabel}</span>
                </>
              )}
              <span className="text-ink-faint">·</span>
              <span className="text-ink-muted">{taskStatementLabel}</span>
              {item.flagged && (
                <span className="inline-flex items-center gap-1 font-medium text-warn">
                  <Flag aria-hidden="true" className="size-3" />
                  Flagged
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <span className={`text-note font-semibold ${statusClass}`}>{statusLabel}</span>
              <ChevronDown
                aria-hidden="true"
                className={`size-4 text-ink-faint transition-transform ${
                  isExpanded ? 'rotate-180' : ''
                }`}
              />
            </div>
          </div>

          {!isExpanded && stemPreview && (
            <p
              data-testid={`results-item-stem-preview-${item.itemPosition}`}
              className="line-clamp-1 text-ui text-ink-body"
            >
              {stemPreview}
            </p>
          )}

          <p
            data-testid={`results-item-pick-summary-${item.itemPosition}`}
            className="text-note text-ink-muted"
          >
            {isMultiResponse ? (
              <>
                Your picks:{' '}
                <span className={pickTextClass}>
                  {isMultiComplete ? selectedProse : 'Unanswered'}
                </span>{' '}
                · Correct answers:{' '}
                <span className="font-semibold text-ok">{correctProse}</span>
              </>
            ) : (
              <>
                Your pick:{' '}
                <span className={pickTextClass}>
                  {singleSelectedLetter ?? 'Unanswered (graded incorrect)'}
                </span>{' '}
                · Correct answer:{' '}
                <span className="font-semibold text-ok">{singleCorrectLetter}</span>
              </>
            )}
          </p>
        </button>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2 text-note">
            <span className="font-semibold text-ink tabular-nums">
              Question {item.itemPosition + 1}
            </span>
            {scenarioLabel && (
              <>
                <span className="text-ink-faint">·</span>
                <span className="text-ink-muted">{scenarioLabel}</span>
              </>
            )}
            <span className="text-ink-faint">·</span>
            <span className="text-ink-muted">{taskStatementLabel}</span>
            {item.flagged && (
              <span className="inline-flex items-center gap-1 font-medium text-warn">
                <Flag aria-hidden="true" className="size-3" />
                Flagged
              </span>
            )}
          </div>

          <span className={`text-note font-semibold ${statusClass}`}>{statusLabel}</span>
        </div>
      )}

      {showBody && (
        <div
          id={`results-item-body-${item.itemPosition}`}
          className={collapsible ? 'pb-5 pt-3.5 sm:px-2 sm:pb-6' : ''}
        >
          <div className={collapsible ? 'text-body text-ink' : 'mt-4 text-body text-ink'}>
            <PlainMarkdown text={item.stemMarkdown} />
          </div>

          {!collapsible && (
            <p
              data-testid={`results-item-pick-summary-${item.itemPosition}`}
              className="mt-4 text-ui text-ink-muted"
            >
              {isMultiResponse ? (
                <>
                  Your answers:{' '}
                  <span className={pickTextClass}>
                    {isMultiComplete ? selectedProse : 'Unanswered (graded incorrect)'}
                  </span>{' '}
                  · Correct answers:{' '}
                  <span className="font-semibold text-ok">{correctProse}</span>
                </>
              ) : (
                <>
                  Your pick:{' '}
                  <span className={pickTextClass}>
                    {singleSelectedLetter ?? 'Unanswered (graded incorrect)'}
                  </span>{' '}
                  · Correct answer:{' '}
                  <span className="font-semibold text-ok">{singleCorrectLetter}</span>
                </>
              )}
            </p>
          )}

          <ul className="mt-4 space-y-2.5">
            {item.options.map((opt) => {
              const isOptCorrect = isMultiResponse
                ? opt.isCorrect || Boolean(correctLettersSet?.has(opt.displayLetter))
                : opt.isCorrect;
              const isOptSelected = isMultiResponse
                ? opt.isSelected || Boolean(selectedLettersSet?.has(opt.displayLetter))
                : opt.isSelected;
              const rowSurfaceClass = isOptCorrect
                ? 'bg-ok-soft'
                : isOptSelected
                  ? 'bg-bad-soft'
                  : 'border border-line bg-surface';
              const letterToneClass = isOptCorrect
                ? 'text-ok'
                : isOptSelected
                  ? 'text-bad'
                  : 'text-ink-muted';

              return (
                <li
                  key={opt.optionId}
                  data-testid={`results-option-${item.itemPosition}-${opt.displayLetter}`}
                  data-is-correct={isOptCorrect ? 'true' : 'false'}
                  data-is-selected={isOptSelected ? 'true' : 'false'}
                  className={`rounded-xl px-4 py-3.5 ${rowSurfaceClass}`}
                >
                  <div className="flex items-baseline gap-2.5">
                    <span className={`shrink-0 text-ui font-semibold ${letterToneClass}`}>
                      {opt.displayLetter}.
                    </span>
                    <div className="min-w-0 flex-1">
                      {(isOptSelected || isOptCorrect) && (
                        <div className="mb-1 flex flex-wrap items-center gap-1.5 text-note">
                          {isOptSelected &&
                            (isMultiResponse ? (
                              <span
                                className={`inline-flex items-center gap-1 font-semibold ${isOptCorrect ? 'text-ok' : 'text-bad'}`}
                              >
                                {isOptCorrect ? (
                                  <Check aria-hidden="true" className="size-3.5 shrink-0" />
                                ) : (
                                  <X aria-hidden="true" className="size-3.5 shrink-0" />
                                )}
                                Your pick
                              </span>
                            ) : (
                              <span
                                className={`font-semibold ${isOptCorrect ? 'text-ok' : 'text-bad'}`}
                              >
                                Your pick
                              </span>
                            ))}
                          {isOptSelected && isOptCorrect && (
                            <span aria-hidden="true" className="text-ink-faint">
                              ·
                            </span>
                          )}
                          {isOptCorrect &&
                            (isMultiResponse ? (
                              <span className="inline-flex items-center gap-1 font-semibold text-ok">
                                <Check aria-hidden="true" className="size-3.5 shrink-0" />
                                Correct answer
                              </span>
                            ) : (
                              <span className="font-semibold text-ok">Correct answer</span>
                            ))}
                        </div>
                      )}
                      <div className="text-ui text-ink">
                        <PlainMarkdown text={opt.textMarkdown} />
                      </div>
                    </div>
                  </div>

                  {opt.rationale && (
                    <div
                      data-testid={`option-rationale-${item.itemPosition}-${opt.displayLetter}`}
                      className="mt-2.5 border-t border-line pt-2.5 text-ui text-ink-muted"
                    >
                      <PlainMarkdown text={opt.rationale} />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>

          {(item.explanationSummary || item.guideDifference) && (
            <div className="mt-4 border-t border-line pt-4">
              <p className="text-note font-medium text-ink-faint">Summary</p>
              <div className="mt-1.5 text-ui text-ink-body">
                {item.explanationSummary && (
                  <PlainMarkdown text={item.explanationSummary} />
                )}
                {item.guideDifference && (
                  <div
                    data-testid={`results-item-guide-diff-${item.itemPosition}`}
                    className={item.explanationSummary ? 'mt-2 space-y-1' : 'space-y-1'}
                  >
                    <PlainMarkdown
                      text={`Exam guide: ${item.guideDifference.examGuideSays}`}
                    />
                    <PlainMarkdown
                      text={`Today: ${item.guideDifference.todaySays}`}
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {verifiedRefs.length > 0 && (
            <div
              data-testid={`results-item-sources-${item.itemPosition}`}
              className="mt-4 border-t border-line pt-3.5"
            >
              <p className="text-note text-ink-faint">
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
                      className="inline-flex min-h-11 items-center gap-1.5 text-note font-medium text-accent underline underline-offset-4 hover:text-accent-hover break-words lg:min-h-10"
                    >
                      <span>{ref.label}</span>
                      <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {!item.isCorrect &&
            teachingStepPlan &&
            (teachingStepPlan.offerSteps.length > 0 ||
              teachingStepPlan.sharedSteps.length > 0) && (
              <div
                data-testid={`results-item-teaching-steps-${item.itemPosition}`}
                className="mt-4 border-t border-line pt-3.5"
              >
                {teachingStepPlan.offerSteps.length > 0 && (
                  <ul className="space-y-1">
                    {teachingStepPlan.offerSteps.map((step) => (
                      <li
                        key={`${step.lessonId}::${step.beatId}`}
                        className="max-w-full"
                      >
                        <Link
                          href={step.href}
                          data-testid={`results-review-step-link-${item.itemPosition}`}
                          data-lesson-id={step.lessonId}
                          data-beat-id={step.beatId}
                          className="inline-flex min-h-11 max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 text-ui text-ink-muted transition-colors hover:text-ink lg:min-h-10"
                        >
                          <span>Review this:</span>
                          <span className="font-medium text-accent underline underline-offset-4 hover:text-accent-hover break-words">
                            {step.stepTitle}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
                {teachingStepPlan.sharedSteps.length > 0 && (
                  <p
                    data-testid={`results-review-step-shared-${item.itemPosition}`}
                    className={`${teachingStepPlan.offerSteps.length > 0 ? 'mt-2' : ''} text-note text-ink-faint`}
                  >
                    {teachingStepPlan.sharedSteps.map((s, idx) => (
                      <span key={`${s.step.lessonId}::${s.step.beatId}`}>
                        {idx > 0 ? ' · ' : ''}
                        Review step already listed on Question {s.firstQuestionNumber}:{' '}
                        {s.step.stepTitle}
                      </span>
                    ))}
                  </p>
                )}
              </div>
            )}

          <div className="mt-4 border-t border-line pt-3.5">
            {renderItemActions ? (
              renderItemActions(item)
            ) : (
              <Link
                href={`${debriefUrl}?focusItem=${item.itemPosition}`}
                data-testid={`ask-tutor-debrief-${item.itemPosition}`}
                className={item.isCorrect ? 'btn-quiet min-h-11 gap-2 lg:min-h-10' : 'btn-secondary gap-2'}
              >
                <MessageSquare aria-hidden="true" className="size-4 shrink-0" />
                <span>Go over this with the Tutor</span>
              </Link>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

const MockQuestionReviewCard = React.memo(MockQuestionReviewCardImpl);

export function computeMockResultsExpiredUnsavedSentence(params: {
  learnerId: string;
  attemptId: string;
  items: readonly Pick<
    ResultsItemDTO,
    'itemPosition' | 'selectedOptionId' | 'selectedOptionIds' | 'options'
  >[];
}): string | null {
  const savedUnsaved = readAttemptExpiredUnsavedAnswers(params.learnerId, params.attemptId);
  const gradedItemsForDiff = params.items.map((item) => {
    const explicitIds = normalizeSelectedOptionIds(item.selectedOptionIds, null);
    const optionSelectedIds = item.options
      .filter((opt) => opt.isSelected)
      .map((opt) => opt.optionId);
    const resolvedIds =
      explicitIds ??
      (optionSelectedIds.length > 0
        ? optionSelectedIds
        : normalizeSelectedOptionIds(null, item.selectedOptionId));
    return {
      itemPosition: item.itemPosition,
      selectedOptionId: item.selectedOptionId,
      selectedOptionIds: resolvedIds,
    };
  });
  return computeResultsExpiredUnsavedDiff(savedUnsaved, gradedItemsForDiff).sentence;
}

/**
 * Deterministic $0 Mock Exam Results view.
 * Strictly ZERO A2UI runtime imports, ZERO raw HTML injection, and ZERO Mastery distortion.
 */
export function MockExamResultsView({
  results,
  mockMeta,
  learnerEmail,
  examCode = null,
  showExamParam = false,
  isCourseOpen: isCourseOpenProp,
  openExams,
  fixRoundSummary,
  hasExistingDebrief: initialHasExistingDebrief,
  debriefActionSlot,
  renderItemActions,
}: MockExamResultsViewProps) {
  const router = useRouter();
  const [activeFilter, setActiveFilter] = useState<ResultsFilterTab>(results.defaultFilter);
  const [selectedScenarioId, setSelectedScenarioId] = useState<string>('all');
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [showAllItems, setShowAllItems] = useState<boolean>(false);
  const [bulkExpandMode, setBulkExpandMode] = useState<'default' | 'expanded' | 'collapsed'>(
    'default'
  );
  const [expandOverrides, setExpandOverrides] = useState<Record<number, boolean>>({});
  const [hasExistingDebrief, setHasExistingDebrief] = useState<boolean>(
    initialHasExistingDebrief ?? false
  );
  const [showAllObjectives, setShowAllObjectives] = useState<boolean>(false);
  const [startingRound, setStartingRound] = useState<boolean>(false);
  const [fixRoundError, setFixRoundError] = useState<string | null>(null);
  const startRoundGuardRef = useRef(createDoubleClickGuard());
  const startRoundInFlightRef = useRef<boolean>(false);
  const [expiredUnsavedSentence, setExpiredUnsavedSentence] = useState<string | null>(null);
  const [pageChangeSeq, setPageChangeSeq] = useState<number>(0);
  const [mounted, setMounted] = useState<boolean>(false);
  const questionListRef = useRef<HTMLOListElement | null>(null);

  useEffect(() => {
    setMounted(true);
  }, []);

  const handleStartFixRound = useCallback(async () => {
    if (startRoundInFlightRef.current || startRoundGuardRef.current.isGuarded()) {
      return;
    }
    startRoundGuardRef.current.arm();
    startRoundInFlightRef.current = true;
    setStartingRound(true);
    setFixRoundError(null);
    try {
      const res = await fetch('/api/fix-rounds', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ attemptId: results.attemptId }),
      });
      const data = (await res.json().catch(() => null)) as
        | { ok?: boolean; firstHref?: string; message?: string }
        | null;
      if (!res.ok || !data?.firstHref) {
        setFixRoundError(
          data?.message || 'Could not start the review round. Please try again.'
        );
        setStartingRound(false);
        startRoundInFlightRef.current = false;
        return;
      }
      router.push(data.firstHref);
    } catch {
      setFixRoundError('Could not start the review round. Please try again.');
      setStartingRound(false);
      startRoundInFlightRef.current = false;
    }
  }, [results.attemptId, router]);

  useEffect(() => {
    if (!(results.status === 'expired' || mockMeta.autoSubmittedOnExpiry)) {
      setExpiredUnsavedSentence(null);
      return;
    }
    setExpiredUnsavedSentence(
      computeMockResultsExpiredUnsavedSentence({
        learnerId: results.learnerId,
        attemptId: results.attemptId,
        items: results.items,
      })
    );
  }, [
    mockMeta.autoSubmittedOnExpiry,
    results.attemptId,
    results.items,
    results.learnerId,
    results.status,
  ]);

  const handleSelectScenario = useCallback((scenarioId: string) => {
    setSelectedScenarioId(scenarioId);
    setCurrentPage(1);
    setShowAllItems(false);
    setBulkExpandMode('default');
    setExpandOverrides({});
  }, []);

  const handleSelectFilter = useCallback((filter: ResultsFilterTab) => {
    setActiveFilter(filter);
    setCurrentPage(1);
    setShowAllItems(false);
    setBulkExpandMode('default');
    setExpandOverrides({});
  }, []);

  const handlePageChange = useCallback((nextPage: number) => {
    setCurrentPage(nextPage);
    setBulkExpandMode('default');
    setExpandOverrides({});
    setPageChangeSeq((n) => n + 1);
  }, []);

  useEffect(() => {
    if (pageChangeSeq === 0) return;
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const listEl = questionListRef.current;
    if (!listEl) return;
    const firstQuestion = (listEl.firstElementChild as HTMLElement | null) ?? listEl;
    const headerHeight = document.querySelector('header')?.getBoundingClientRect().height ?? 56;
    const targetTop = Math.max(
      0,
      window.scrollY + firstQuestion.getBoundingClientRect().top - headerHeight - 16
    );
    window.scrollTo({ top: targetTop, behavior: 'auto' });
  }, [pageChangeSeq]);

  const handleToggleItemExpand = useCallback(
    (itemPosition: number, currentlyExpanded: boolean) => {
      setExpandOverrides((prev) => ({
        ...prev,
        [itemPosition]: !currentlyExpanded,
      }));
    },
    []
  );

  // Lightweight read-only $0 check to update CTA label ("Resume Debrief") when a Debrief exists
  useEffect(() => {
    if (debriefActionSlot || initialHasExistingDebrief !== undefined) return;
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
    const map = new Map<string, { number: number; title: string; shortName: string }>();
    mockMeta.scenarios.forEach((sc, idx) => {
      map.set(sc.scenarioId, {
        number: idx + 1,
        title: sc.title,
        shortName: getScenarioShortName({
          archetype: sc.archetype,
          title: sc.title,
          scenarioNumber: idx + 1,
        }),
      });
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

  const itemTeachingStepPlan = useMemo(
    () => buildItemTeachingStepPlan(visibleItems),
    [visibleItems]
  );

  const isLargeList = visibleItems.length > RESULTS_LARGE_LIST_THRESHOLD;
  const totalPages = isLargeList
    ? Math.max(1, Math.ceil(visibleItems.length / RESULTS_PAGE_SIZE))
    : 1;
  const safePage = Math.min(currentPage, totalPages);
  const pageStartIndex =
    !isLargeList || showAllItems ? 0 : (safePage - 1) * RESULTS_PAGE_SIZE;
  const displayedItems = useMemo(() => {
    if (!isLargeList || showAllItems) return visibleItems;
    return visibleItems.slice(pageStartIndex, pageStartIndex + RESULTS_PAGE_SIZE);
  }, [isLargeList, showAllItems, visibleItems, pageStartIndex]);

  const allDisplayedExpanded = useMemo(() => {
    if (!isLargeList) return true;
    return displayedItems.every((item, idx) => {
      if (Object.prototype.hasOwnProperty.call(expandOverrides, item.itemPosition)) {
        return expandOverrides[item.itemPosition];
      }
      if (bulkExpandMode === 'expanded') return true;
      if (bulkExpandMode === 'collapsed') return false;
      return idx < DEFAULT_EXPANDED_ON_LARGE;
    });
  }, [displayedItems, isLargeList, expandOverrides, bulkExpandMode]);

  const isCourseOpen = isCourseOpenProp ?? results.isCourseOpen !== false;
  const resolvedExam: ExamCode = examCode ?? (results.examId as ExamCode | undefined) ?? 'ccar-f';
  const isAf = isArchitectFoundationsExam(resolvedExam);
  const isFlat = mockMeta.scenarios.length === 0;
  const unscoredQuestions = mockMeta.unscoredQuestions ?? results.unscoredQuestions ?? 0;
  const breakdownTitleByTsId = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of results.taskStatementBreakdown) {
      if (row.taskStatementId && row.title?.trim() && !map.has(row.taskStatementId)) {
        map.set(row.taskStatementId, row.title.trim());
      }
    }
    return map;
  }, [results.taskStatementBreakdown]);
  const totalQuestionsPerMock =
    typeof mockMeta.questionsPerMock === 'number' && mockMeta.questionsPerMock > 0
      ? mockMeta.questionsPerMock
      : 70;
  const passMarkNote =
    unscoredQuestions > 0
      ? `This is practice, not a prediction. The real exam needs 720 on a scale of 100 to 1,000. Anthropic doesn't say how many right answers that is. Aim for 80% here. In the real exam ${numberToWord(unscoredQuestions)} of the ${totalQuestionsPerMock} don't count. Here all of them do.`
      : "This is practice, not a prediction. The real exam needs 720 on a scale of 100 to 1,000. Anthropic doesn't say how many right answers that is. Aim for 80% here.";
  const examAreaCount =
    typeof mockMeta.examDomainCount === 'number' && mockMeta.examDomainCount > 0
      ? mockMeta.examDomainCount
      : isAf
        ? 5
        : mockMeta.domainBreakdown.length;
  const areaBreakdownSubline = `Percent correct across all ${numberToWord(examAreaCount)} exam areas.`;
  const practiceNoFlagsNote = isAf
    ? 'Practice retakes never add or clear review suggestions. Clear open suggestions by scoring at least 80% on that exam objective in a topic test or a first attempt on another mock exam.'
    : 'Practice retakes never add or clear review suggestions. Clear open suggestions by scoring at least 80% on that exam skill in a topic test or a first attempt on another mock exam.';
  const toggleAllSkillsLabel = isAf
    ? showAllObjectives
      ? 'Hide all objectives'
      : 'Show all objectives'
    : showAllObjectives
      ? 'Hide all skills'
      : 'Show all skills';
  const raisedFlagCount = mockMeta.reviewSuggestionsRaised.length;
  const raisedFlagsHeading = isAf
    ? `Added or refreshed (${raisedFlagCount} ${raisedFlagCount === 1 ? 'exam objective' : 'exam objectives'} below 80%)`
    : `Added or refreshed (${raisedFlagCount} ${raisedFlagCount === 1 ? 'exam skill' : 'exam skills'} below 80%)`;
  const noFlagsRaisedText = isAf
    ? 'Every exam objective reached at least 80% — no review suggestions added.'
    : 'Every exam skill reached at least 80% — no review suggestions added.';
  const tsBreakdownHeading = isAf ? 'Breakdown by exam objective' : 'Breakdown by exam skill';
  const tsBreakdownCount = results.taskStatementBreakdown.length;
  const tsBreakdownCountLabel = isAf
    ? `${tsBreakdownCount} ${tsBreakdownCount === 1 ? 'objective' : 'objectives'}`
    : `${tsBreakdownCount} ${tsBreakdownCount === 1 ? 'skill' : 'skills'}`;
  const questionInspectionSubline = isFlat
    ? 'Filter by outcome. All option rationales and official documentation links are from your attempt.'
    : 'Filter by Scenario and outcome. All option rationales and official documentation links are from your attempt.';
  const effectiveShowExamParam = Boolean(showExamParam && isCourseOpen);
  const courseHref = attemptCourseBackHref({
    exam: resolvedExam,
    showExamParam: Boolean(showExamParam),
    isCourseOpen,
  });
  const mocksHref = attemptMocksBackHref({
    exam: resolvedExam,
    showExamParam: Boolean(showExamParam),
    isCourseOpen,
  });

  const debriefCtaLabel = hasExistingDebrief
    ? 'Continue going over mistakes'
    : 'Go over your mistakes';
  const prioritizeDebrief = results.missedCount > 0 && !debriefActionSlot;
  const primaryAction = prioritizeDebrief
    ? {
        href: results.debriefUrl,
        testId: 'results-open-debrief-cta',
        label: debriefCtaLabel,
      }
    : {
        href: courseHref,
        testId: 'results-course-home-link',
        label: 'Back to course',
      };

  const isCompletedFixRound =
    mockMeta.isFirstAttempt && fixRoundSummary?.round?.status === 'completed';
  const showFixRoundPanel = Boolean(
    mockMeta.isFirstAttempt &&
      fixRoundSummary &&
      (isCourseOpen ? fixRoundSummary.steps.length > 0 : isCompletedFixRound)
  );
  const completedFixRoundAction =
    isCourseOpen && fixRoundSummary
      ? fixRoundSummary.suggestedNextAction
      : { kind: 'course' as const, label: 'Back to course', href: courseHref };

  const isExpiredAutoSubmit =
    mockMeta.autoSubmittedOnExpiry || results.status === 'expired';
  const breadcrumbMockTitle =
    sanitizeHumanTitle(results.title, '', { forbiddenIds: [results.formId] }) ||
    formatMockExamName({ formId: results.formId, rawTitle: results.title });
  const belowThresholdObjectiveCount = useMemo(
    () => results.taskStatementBreakdown.filter((row) => row.belowThreshold).length,
    [results.taskStatementBreakdown]
  );
  const hasBadBelowThresholdObjective = useMemo(
    () => results.taskStatementBreakdown.some((row) => row.belowThreshold && row.accuracyPct < 65),
    [results.taskStatementBreakdown]
  );
  const hasBadRaisedFlag = useMemo(
    () => mockMeta.reviewSuggestionsRaised.some((ev) => ev.accuracyPct < 65),
    [mockMeta.reviewSuggestionsRaised]
  );
  const submittedIso = results.submittedAt ?? results.gradedAt;

  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink">
      <TopNav
        learnerEmail={learnerEmail}
        examCode={resolvedExam}
        showExamParam={effectiveShowExamParam}
        openExams={openExams}
      />

      <main
        id="main-content"
        tabIndex={-1}
        data-testid="mock-exam-results-view"
        data-attempt-kind={mockMeta.attemptKind}
        data-auto-submitted={isExpiredAutoSubmit ? 'true' : 'false'}
        data-debrief-url={results.debriefUrl}
        data-default-filter={results.defaultFilter}
        className="page flex-1 py-8 sm:py-10"
      >
        <nav aria-label="Breadcrumb" className="text-note text-ink-faint">
          <ol className="flex flex-wrap items-center gap-2">
            <li>
              <Link href={courseHref} className="hover:text-ink hover:underline underline-offset-4">
                Course
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li>
              <Link href={mocksHref} className="hover:text-ink hover:underline underline-offset-4">
                Mock exams
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li>
              {isCourseOpen ? (
                <Link
                  href={results.returnUrl}
                  className="hover:text-ink hover:underline underline-offset-4"
                >
                  {breadcrumbMockTitle}
                </Link>
              ) : (
                <span>{breadcrumbMockTitle}</span>
              )}
            </li>
            <li aria-hidden="true">/</li>
            <li aria-current="page" className="text-ink">
              Results
            </li>
          </ol>
        </nav>

        {/* Hero & Summary Metrics */}
        <section aria-labelledby="mock-results-headline" className="mt-6">
          <div className="flex flex-wrap items-center gap-2.5 text-note">
            <span
              data-testid="mock-results-attempt-kind-badge"
              data-attempt-kind={mockMeta.attemptKind}
              className={`font-medium ${mockMeta.isFirstAttempt ? 'text-ink' : 'text-ink-muted'}`}
            >
              {mockMeta.isFirstAttempt ? 'First attempt' : 'Practice'}
            </span>
            <span className={isExpiredAutoSubmit ? 'text-warn' : 'text-ok'}>
              {isExpiredAutoSubmit ? 'Expired · Auto-submitted' : 'Submitted'} ·{' '}
              <time dateTime={submittedIso ?? undefined}>
                {formatTimestamp(submittedIso, mounted)}
              </time>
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
              ? 'Your first-attempt mock exam score is saved and tracked separately from your topic tests. The Tutor is available again.'
              : 'Practice retake. Your first-attempt score, topic test progress, and review suggestions remain unchanged.'}
          </p>

          {/* Auto-Submit Notice on 120-Minute Expiry */}
          {isExpiredAutoSubmit && (
            <div
              role="status"
              data-testid="mock-results-expiry-notice"
              className="mt-5 border-l-2 border-l-warn py-1 pl-4"
            >
              <p className="text-ui font-medium text-warn">
                Auto-submitted when the 120-minute timer expired
              </p>
              <p className="mt-1 text-ui text-ink-muted">
                This attempt reached its server deadline and was finalized automatically from your
                server-confirmed answers (blanks graded incorrect). Your Tutor lock was released
                immediately.
              </p>
              {expiredUnsavedSentence && (
                <p
                  data-testid="mock-results-unsaved-note"
                  className="mt-2 text-ui text-ink-muted"
                >
                  {expiredUnsavedSentence}
                </p>
              )}
            </div>
          )}

          <dl
            data-testid="results-score-summary"
            className="mt-6 grid grid-cols-2 gap-x-6 gap-y-4 rounded-2xl border border-line bg-surface p-5 sm:p-6 lg:grid-cols-12 lg:items-center"
          >
            <div className="col-span-2 border-b border-line pb-4 lg:col-span-5 lg:border-b-0 lg:border-r lg:pb-0 lg:pr-6">
              <dt className="text-note text-ink-faint">Overall score</dt>
              <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
                <dd
                  data-testid="results-accuracy-pct"
                  className="font-display text-display font-semibold leading-none text-ink tabular-nums"
                >
                  {formatAccuracyPct(results.accuracyPct)}
                </dd>
                <span
                  data-testid="results-score-band"
                  className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-note font-medium ${getScoreChipClass(
                    results.accuracyPct
                  )}`}
                >
                  {getScoreBandLabel(results.accuracyPct)}
                </span>
              </div>
              <ScoreMeter accuracyPct={results.accuracyPct} className="mt-3 w-44" />
              <dd
                data-testid="results-correct-summary"
                className="mt-2 text-note text-ink-muted tabular-nums"
              >
                {results.correctCount} / {results.totalItems} correct
              </dd>
            </div>

            <div className="lg:col-span-2">
              <dt className="text-note text-ink-faint">Elapsed time</dt>
              <dd
                data-testid="results-elapsed-time"
                className="mt-1 text-lead font-medium text-ink tabular-nums"
              >
                {formatElapsedTime(results.elapsedSeconds)}
              </dd>
              <dd className="mt-0.5 text-note text-ink-faint">120:00 limit</dd>
            </div>

            <div className="lg:col-span-2">
              <dt className="text-note text-ink-faint">Answered</dt>
              <dd
                data-testid="results-answered-summary"
                className="mt-1 text-lead font-medium text-ink tabular-nums"
              >
                {results.answeredCount} / {results.totalItems}
              </dd>
              {results.unansweredCount > 0 ? (
                <dd
                  data-testid="results-unanswered-note"
                  className="mt-0.5 text-note text-warn tabular-nums"
                >
                  {results.unansweredCount} blank (incorrect)
                </dd>
              ) : (
                <dd className="mt-0.5 text-note text-ink-faint">All items answered</dd>
              )}
            </div>

            <div className="col-span-2 border-t border-line pt-4 sm:col-span-1 sm:border-t-0 sm:pt-0 lg:col-span-3">
              <dt className="text-note text-ink-faint">Topic tests</dt>
              <dd className="mt-1 text-lead font-medium text-ink">Separate</dd>
              <dd className="mt-0.5 text-note text-ink-faint">Topic progress unchanged</dd>
            </div>
          </dl>

          <p
            data-testid="mock-results-pass-mark-note"
            className="mt-3 text-note text-ink-faint"
          >
            {passMarkNote}
          </p>

          <div className="mt-7 space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <Link
                href={primaryAction.href}
                data-testid={primaryAction.testId}
                className="btn-primary btn-lg max-w-full shrink text-center"
              >
                {primaryAction.label}
              </Link>
              {prioritizeDebrief ? (
                isCourseOpen ? (
                  <Link
                    href={results.returnUrl}
                    data-testid="results-practice-retake-link"
                    className="btn-secondary max-w-full shrink"
                  >
                    Practice retake
                  </Link>
                ) : (
                  <Link
                    href={courseHref}
                    data-testid="results-course-home-link"
                    className="btn-secondary max-w-full shrink text-center"
                  >
                    Back to course
                  </Link>
                )
              ) : (
                debriefActionSlot ?? (
                  <Link
                    href={results.debriefUrl}
                    data-testid="results-open-debrief-cta"
                    className="btn-secondary max-w-full shrink text-center"
                  >
                    {debriefCtaLabel}
                  </Link>
                )
              )}
            </div>
            <nav aria-label="Return from results" className="flex flex-wrap items-center gap-x-5">
              {prioritizeDebrief ? (
                isCourseOpen ? (
                  <Link
                    href={courseHref}
                    data-testid="results-course-home-link"
                    className="btn-quiet min-h-11 lg:min-h-10"
                  >
                    Back to course
                  </Link>
                ) : null
              ) : isCourseOpen ? (
                <Link
                  href={results.returnUrl}
                  data-testid="results-practice-retake-link"
                  className="btn-quiet min-h-11 lg:min-h-10"
                >
                  Practice retake
                </Link>
              ) : null}
              <Link
                href={mocksHref}
                data-testid="results-all-mocks-link"
                className="btn-quiet min-h-11 lg:min-h-10"
              >
                All mock exams
              </Link>
            </nav>
          </div>
        </section>

        {/* Per-Exam Domain % Breakdown */}
        {mockMeta.domainBreakdown.length > 0 && (
          <section
            aria-labelledby="mock-domain-breakdown-heading"
            data-testid="mock-results-domain-breakdown"
            className="mt-8 border-t border-line pt-5 sm:mt-10 sm:pt-6"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 id="mock-domain-breakdown-heading" className="text-title text-ink">
                  Breakdown by exam area
                </h2>
                <p className="mt-1 text-note text-ink-faint">{areaBreakdownSubline}</p>
              </div>
              <span className="text-note text-ink-faint">Target: ≥ 80%</span>
            </div>

            <ul className="mt-3 divide-y divide-line border-t border-line">
              {mockMeta.domainBreakdown.map((row) => {
                const plainLine = row.plainLine?.trim() || null;

                return (
                  <li
                    key={row.domainId}
                    data-testid={`domain-breakdown-${row.domainId}`}
                    data-below-threshold={row.belowThreshold ? 'true' : 'false'}
                    className="flex flex-col gap-2 py-3 md:flex-row md:items-center md:justify-between md:gap-4"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="text-ui font-medium text-ink break-words">
                          {row.title}
                        </span>
                        <span className="text-note text-ink-faint tabular-nums">
                          {formatExamDomainWeight(row.weightPercent)}
                        </span>
                      </div>
                      {plainLine && (
                        <p className="mt-0.5 text-note text-ink-faint">{plainLine}</p>
                      )}
                    </div>

                    <ResultsBreakdownScore
                      row={row}
                      label={getScoreBandLabel(row.accuracyPct)}
                    />
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* Task Statement Review Suggestions Raised / Cleared */}
        <section
          aria-labelledby="mock-review-suggestions-heading"
          data-testid="mock-results-review-suggestions"
          className="mt-8 border-t border-line pt-5 sm:mt-10 sm:pt-6"
        >
          <h2 id="mock-review-suggestions-heading" className="text-title text-ink">
            Review suggestions
          </h2>

          {mockMeta.isPractice ? (
            <p
              data-testid="mock-results-practice-no-flags"
              className="mt-3 text-ui text-ink-muted"
            >
              {practiceNoFlagsNote}
            </p>
          ) : (
            <div className="mt-4 space-y-5">
              {mockMeta.reviewSuggestionsRaised.length > 0 &&
                (showFixRoundPanel && fixRoundSummary ? (
                  <div data-testid="mock-results-raised-flags">
                    <p
                      data-testid="mock-results-fix-summary"
                      className="text-ui font-medium text-ink"
                    >
                      {formatMockFixSummaryHeader({
                        stepCount:
                          fixRoundSummary.round?.status === 'completed'
                            ? fixRoundSummary.round.totalSteps
                            : fixRoundSummary.steps.length,
                        coveredMistakeCount: fixRoundSummary.coveredMistakeCount,
                        totalMistakeCount: fixRoundSummary.totalMistakeCount,
                        roundCompleted: fixRoundSummary.round?.status === 'completed',
                      })}
                    </p>

                    {isCourseOpen && fixRoundSummary.steps.length > 0 && (
                      <ul className="mt-3 divide-y divide-line border-t border-line">
                        {fixRoundSummary.steps.map((step, idx) => (
                          <li
                            key={`${step.lessonId}::${step.beatId}`}
                            data-testid={`mock-results-fix-step-row-${idx}`}
                            className="flex flex-col gap-1.5 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                          >
                            <div className="min-w-0">
                              <p className="text-ui font-medium text-ink break-words">
                                {step.stepTitle}
                              </p>
                              <p className="mt-0.5 text-note text-ink-faint">{step.lessonTitle}</p>
                            </div>
                            <div className="flex shrink-0 items-center gap-4">
                              <span className="text-note font-medium tabular-nums text-bad">
                                {formatQuestionMissedLabel(step.missedCount)}
                              </span>
                              <Link
                                href={step.href}
                                data-testid={`mock-results-open-step-${idx}`}
                                className="btn-quiet min-h-11 lg:min-h-10"
                              >
                                Open Step
                              </Link>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}

                    <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2">
                      {fixRoundSummary.round?.status === 'completed' ? (
                        <Link
                          href={completedFixRoundAction.href}
                          data-testid="mock-results-fix-round-cta"
                          className="btn-secondary"
                        >
                          {completedFixRoundAction.label}
                        </Link>
                      ) : isCourseOpen &&
                        fixRoundSummary.round?.status === 'open' &&
                        fixRoundSummary.round.currentStep ? (
                        <Link
                          href={fixRoundSummary.round.currentStep.href}
                          data-testid="mock-results-fix-round-cta"
                          className="btn-secondary"
                        >
                          Go on
                        </Link>
                      ) : isCourseOpen ? (
                        <button
                          type="button"
                          disabled={startingRound}
                          aria-busy={startingRound || undefined}
                          onClick={handleStartFixRound}
                          data-testid="mock-results-fix-round-cta"
                          className="btn-secondary"
                        >
                          {startingRound ? 'Starting review…' : 'Start with the first one'}
                        </button>
                      ) : null}

                      <button
                        type="button"
                        aria-expanded={showAllObjectives}
                        onClick={() => setShowAllObjectives((v) => !v)}
                        data-testid="mock-results-toggle-all-objectives"
                        className="btn-quiet min-h-11 lg:min-h-10"
                      >
                        {toggleAllSkillsLabel}
                      </button>
                    </div>

                    {fixRoundError && (
                      <p
                        role="alert"
                        data-testid="mock-results-fix-round-error"
                        className="mt-2 text-note text-bad"
                      >
                        {fixRoundError}
                      </p>
                    )}

                    {showAllObjectives && (
                      <ul
                        data-testid="mock-results-all-objectives-list"
                        className="mt-4 divide-y divide-line border-t border-line"
                      >
                        {mockMeta.reviewSuggestionsRaised.map((ev) => {
                          const paired = formatTaskStatementPairedParts({
                            examId: resolvedExam,
                            taskStatementId: ev.taskStatementId,
                            title: ev.title,
                            learnerLabel: ev.learnerLabel,
                          });
                          return (
                            <li
                              key={ev.taskStatementId}
                              data-testid={`mock-results-raised-${ev.taskStatementId}`}
                              className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                            >
                              <div className="min-w-0">
                                <p className="text-ui font-medium text-ink break-words">
                                  <span className="text-ink-muted">{paired.label}</span>
                                  {paired.description ? ` · ${paired.description}` : null}
                                </p>
                                <p className="text-note text-ink-muted">{ev.topicTitle}</p>
                              </div>
                              <div className="flex shrink-0 items-center gap-4 text-note tabular-nums">
                                <span
                                  className={`font-semibold ${getScoreTextClass(ev.accuracyPct)}`}
                                >
                                  {ev.correct}/{ev.total} ({formatAccuracyPct(ev.accuracyPct)})
                                </span>
                                {isCourseOpen && (
                                  <Link
                                    href={topicHref(ev.topicId)}
                                    className="btn-quiet min-h-11 lg:min-h-10"
                                  >
                                    Study topic
                                  </Link>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                ) : (
                  <div data-testid="mock-results-raised-flags">
                    <p
                      className={`text-ui font-medium ${
                        hasBadRaisedFlag ? 'text-bad' : 'text-warn'
                      }`}
                    >
                      {raisedFlagsHeading}
                    </p>
                    <ul className="mt-3 divide-y divide-line border-t border-line">
                      {mockMeta.reviewSuggestionsRaised.map((ev) => {
                        const paired = formatTaskStatementPairedParts({
                          examId: resolvedExam,
                          taskStatementId: ev.taskStatementId,
                          title: ev.title,
                          learnerLabel: ev.learnerLabel,
                        });
                        return (
                          <li
                            key={ev.taskStatementId}
                            data-testid={`raised-flag-${ev.taskStatementId}`}
                            className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                          >
                            <div className="min-w-0">
                              <p className="text-ui font-medium text-ink break-words">
                                <span className="text-ink-muted">{paired.label}</span>
                                {paired.description ? ` · ${paired.description}` : null}
                              </p>
                              <p className="text-note text-ink-muted">{ev.topicTitle}</p>
                            </div>
                            <div className="flex shrink-0 items-center gap-4 text-note tabular-nums">
                              <span
                                className={`font-semibold ${getScoreTextClass(ev.accuracyPct)}`}
                              >
                                {ev.correct}/{ev.total} ({formatAccuracyPct(ev.accuracyPct)})
                              </span>
                              {isCourseOpen && (
                                <Link
                                  href={topicHref(ev.topicId)}
                                  className="btn-quiet min-h-11 lg:min-h-10"
                                >
                                  Study topic
                                </Link>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))}

              {mockMeta.reviewSuggestionsCleared.length > 0 && (
                <div data-testid="mock-results-cleared-flags">
                  <p className="text-ui font-medium text-ok">
                    Cleared ({mockMeta.reviewSuggestionsCleared.length} prior review{' '}
                    {mockMeta.reviewSuggestionsCleared.length === 1 ? 'suggestion' : 'suggestions'}{' '}
                    at ≥ 80%)
                  </p>
                  <ul className="mt-3 divide-y divide-line border-t border-line">
                    {mockMeta.reviewSuggestionsCleared.map((ev) => {
                      const paired = formatTaskStatementPairedParts({
                        examId: resolvedExam,
                        taskStatementId: ev.taskStatementId,
                        title: ev.title,
                        learnerLabel: ev.learnerLabel,
                      });
                      return (
                        <li
                          key={ev.taskStatementId}
                          data-testid={`cleared-flag-${ev.taskStatementId}`}
                          className="flex flex-col gap-1 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                        >
                          <p className="text-ui text-ink">
                            <span className="text-ink-muted">{paired.label}</span>
                            {paired.description ? ` · ${paired.description}` : null}
                          </p>
                          <span className="text-note font-semibold text-ok tabular-nums">
                            {ev.correct}/{ev.total} ({formatAccuracyPct(ev.accuracyPct)})
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {mockMeta.reviewSuggestionsRaised.length === 0 &&
                mockMeta.reviewSuggestionsCleared.length === 0 && (
                  <p
                    data-testid="mock-results-no-flags-raised"
                    className="text-ui text-ok"
                  >
                    {noFlagsRaisedText}
                  </p>
                )}
            </div>
          )}
        </section>

        {/* Per-Exam Objective / Skill Breakdown */}
        {results.taskStatementBreakdown.length > 0 && (
          <section
            aria-labelledby="mock-ts-breakdown-heading"
            data-testid="results-breakdown"
            className="mt-8 border-t border-line pt-5 sm:mt-10 sm:pt-6"
          >
            <h2 id="mock-ts-breakdown-heading" className="sr-only">
              {tsBreakdownHeading}
            </h2>
            <details className="group">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-4 select-none [&::-webkit-details-marker]:hidden">
                <span className="flex flex-wrap items-center gap-2.5">
                  <span className="text-body font-medium text-ink">
                    {tsBreakdownHeading}
                  </span>
                  <span className="text-note tabular-nums text-ink-muted">
                    {tsBreakdownCountLabel}
                  </span>
                  {belowThresholdObjectiveCount > 0 && (
                    <span
                      className={`text-note font-medium tabular-nums ${
                        hasBadBelowThresholdObjective ? 'text-bad' : 'text-warn'
                      }`}
                    >
                      {belowThresholdObjectiveCount} below 80%
                    </span>
                  )}
                </span>
                <ChevronDown
                  aria-hidden="true"
                  className="size-4 shrink-0 text-ink-faint transition-transform group-open:rotate-180"
                />
              </summary>

              <ul className="mt-4 divide-y divide-line border-t border-line">
                {results.taskStatementBreakdown.map((row) => {
                  const paired = formatTaskStatementPairedParts({
                    examId: resolvedExam,
                    taskStatementId: row.taskStatementId,
                    title: row.title,
                    learnerLabel: row.learnerLabel,
                  });
                  return (
                    <li
                      key={row.taskStatementId}
                      data-testid={`ts-breakdown-${row.taskStatementId}`}
                      data-below-threshold={row.belowThreshold ? 'true' : 'false'}
                      className="flex flex-col gap-2 py-3 md:flex-row md:items-center md:justify-between md:gap-4"
                    >
                      <div className="min-w-0">
                        <span className="text-note font-medium text-ink-muted">
                          {paired.label}
                        </span>
                        {paired.description && (
                          <>
                            {' '}
                            <span className="text-ui text-ink break-words">
                              {paired.description}
                            </span>
                          </>
                        )}
                      </div>
                      <ResultsBreakdownScore
                        row={row}
                        label={row.belowThreshold ? 'Below 80%' : 'Mastered'}
                      />
                    </li>
                  );
                })}
              </ul>
            </details>
          </section>
        )}

        {/* Question-by-Question Inspector with Scenario Filter + Missed / All / Flagged Tabs */}
        <section
          aria-labelledby="question-inspector-heading"
          data-testid="results-question-inspector"
          className="mt-8 border-t border-line pt-5 sm:mt-10 sm:pt-6"
        >
          <div>
            <h2 id="question-inspector-heading" className="text-title text-ink">
              Question inspection
            </h2>
            <p className="mt-1 text-note text-ink-faint">{questionInspectionSubline}</p>
          </div>

          {/* Scenario Filter Bar */}
          {!isFlat && (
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
                onClick={() => handleSelectScenario('all')}
                className={`inline-flex min-h-11 items-center rounded-full border px-3.5 py-2 text-note font-medium transition-colors sm:min-h-10 sm:py-1.5 ${
                  selectedScenarioId === 'all'
                    ? 'border-accent bg-raised text-ink'
                    : 'border-line-strong bg-surface text-ink-muted hover:bg-raised hover:text-ink'
                }`}
              >
                All Scenarios ({results.totalItems})
              </button>

              {mockMeta.scenarios.map((sc, idx) => {
                const score = scenarioScoreById.get(sc.scenarioId);
                const isSelected = selectedScenarioId === sc.scenarioId;
                const shortName =
                  scenarioLabelById.get(sc.scenarioId)?.shortName ??
                  getScenarioShortName({
                    archetype: sc.archetype,
                    title: sc.title,
                    scenarioNumber: idx + 1,
                  });
                return (
                  <button
                    key={sc.scenarioId}
                    type="button"
                    aria-pressed={isSelected}
                    data-testid={`results-scenario-${sc.scenarioId}`}
                    onClick={() => handleSelectScenario(sc.scenarioId)}
                    className={`inline-flex min-h-11 items-center rounded-full border px-3.5 py-2 text-note font-medium tabular-nums transition-colors sm:min-h-10 sm:py-1.5 ${
                      isSelected
                        ? 'border-accent bg-raised text-ink'
                        : 'border-line-strong bg-surface text-ink-muted hover:bg-raised hover:text-ink'
                    }`}
                  >
                    {shortName}
                    {score ? ` (${score.correct}/${score.total})` : ''}
                  </button>
                );
              })}
            </div>
          )}

          {/* Missed / All / Flagged Filter Group */}
          <div
            role="group"
            aria-label="Filter graded questions"
            className="mt-5 flex flex-wrap items-center gap-5 border-b border-line"
          >
            <button
              type="button"
              aria-pressed={activeFilter === 'missed'}
              data-testid="results-filter-missed"
              onClick={() => handleSelectFilter('missed')}
              className="tab"
            >
              Missed ({scopedMissedCount})
            </button>
            <button
              type="button"
              aria-pressed={activeFilter === 'all'}
              data-testid="results-filter-all"
              onClick={() => handleSelectFilter('all')}
              className="tab"
            >
              All ({scenarioScopedItems.length})
            </button>
            <button
              type="button"
              aria-pressed={activeFilter === 'flagged'}
              data-testid="results-filter-flagged"
              onClick={() => handleSelectFilter('flagged')}
              className="tab"
            >
              Flagged ({scopedFlaggedCount})
            </button>
          </div>

          <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
            {visibleItems.length} {visibleItems.length === 1 ? 'question' : 'questions'} shown
          </p>

          {visibleItems.length === 0 ? (
            <div
              data-testid="results-filter-empty"
              className="mt-5 border-t border-line py-4 text-ui text-ink-muted"
            >
              {activeFilter === 'missed'
                ? 'Zero missed questions in this selection.'
                : activeFilter === 'flagged'
                  ? 'Zero flagged questions in this selection.'
                  : 'No questions available in this selection.'}
            </div>
          ) : (
            <>
              {isLargeList && (
                <div
                  data-testid="results-list-controls"
                  className="mt-5 flex flex-wrap items-center justify-between gap-3 text-note"
                >
                  <p className="text-ink-muted tabular-nums">
                    {showAllItems
                      ? `Showing all ${visibleItems.length} questions`
                      : `Showing ${pageStartIndex + 1}–${pageStartIndex + displayedItems.length} of ${visibleItems.length} questions`}
                  </p>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="results-toggle-expand-all"
                      onClick={() => {
                        setBulkExpandMode(allDisplayedExpanded ? 'collapsed' : 'expanded');
                        setExpandOverrides({});
                      }}
                      className="btn-secondary"
                    >
                      {allDisplayedExpanded ? 'Collapse all' : 'Expand all'}
                    </button>

                    {visibleItems.length > RESULTS_PAGE_SIZE && (
                      <button
                        type="button"
                        data-testid="results-toggle-show-all"
                        onClick={() => {
                          setShowAllItems((prev) => !prev);
                          setCurrentPage(1);
                          setBulkExpandMode('default');
                          setExpandOverrides({});
                        }}
                        className="btn-quiet min-h-11 lg:min-h-10"
                      >
                        {showAllItems ? `Show ${RESULTS_PAGE_SIZE} per page` : 'Show all'}
                      </button>
                    )}
                  </div>
                </div>
              )}

              <ol ref={questionListRef} className="mt-5 divide-y divide-line border-y border-line">
                {displayedItems.map((item, idx) => {
                  const scenarioId = isFlat
                    ? null
                    : (mockMeta.itemScenarioByPosition[item.itemPosition] ?? null);
                  const scenarioInfo = scenarioId ? scenarioLabelById.get(scenarioId) : null;
                  const taskStatementLabel = formatTaskStatementHeadingLabel({
                    examId: resolvedExam,
                    taskStatementId: item.primaryTaskStatementId,
                    title:
                      item.primaryTaskStatementTitle ??
                      breakdownTitleByTsId.get(item.primaryTaskStatementId),
                  });
                  const expanded = !isLargeList
                    ? true
                    : Object.prototype.hasOwnProperty.call(expandOverrides, item.itemPosition)
                      ? expandOverrides[item.itemPosition]
                      : bulkExpandMode === 'expanded'
                        ? true
                        : bulkExpandMode === 'collapsed'
                          ? false
                          : idx < DEFAULT_EXPANDED_ON_LARGE;

                  return (
                    <MockQuestionReviewCard
                      key={item.itemPosition}
                      item={item}
                      taskStatementLabel={taskStatementLabel}
                      scenarioId={scenarioId}
                      scenarioLabel={isFlat ? null : (scenarioInfo?.shortName ?? null)}
                      debriefUrl={results.debriefUrl}
                      teachingStepPlan={itemTeachingStepPlan.get(item.itemPosition)}
                      renderItemActions={renderItemActions}
                      collapsible={isLargeList}
                      isExpanded={expanded}
                      onToggleExpand={handleToggleItemExpand}
                    />
                  );
                })}
              </ol>

              {isLargeList && totalPages > 1 && !showAllItems && (
                <nav
                  aria-label="Question review pagination"
                  data-testid="results-pagination"
                  className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5"
                >
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      data-testid="results-page-prev"
                      onClick={() => handlePageChange(Math.max(1, safePage - 1))}
                      className="btn-secondary"
                    >
                      Previous
                    </button>
                    <span
                      data-testid="results-page-indicator"
                      className="px-2 text-note text-ink-muted tabular-nums"
                    >
                      Page {safePage} of {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      data-testid="results-page-next"
                      onClick={() => handlePageChange(Math.min(totalPages, safePage + 1))}
                      className="btn-secondary"
                    >
                      Next
                    </button>
                  </div>

                  <button
                    type="button"
                    data-testid="results-pagination-show-all"
                    onClick={() => {
                      setShowAllItems(true);
                      setBulkExpandMode('default');
                      setExpandOverrides({});
                    }}
                    className="btn-quiet min-h-11 lg:min-h-10"
                  >
                    Show all ({visibleItems.length})
                  </button>
                </nav>
              )}
            </>
          )}
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
