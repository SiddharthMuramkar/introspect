'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Check, ExternalLink, Flag, MessageSquare, X } from 'lucide-react';
import { SiteFooter } from '@/components/chrome/SiteFooter';
import { TopNav, type TopNavExamOption } from '@/components/chrome/TopNav';
import { PlainMarkdown } from '@/components/assessments/PlainMarkdown';
import { ResultsBreakdownScore } from './ResultsBreakdownScore';
import {
  formatDisplayLettersProse,
  normalizePickCount,
  resolveItemLetters,
} from '@/lib/assessments/multi-response';
import {
  buildItemTeachingStepPlan,
  selectTopicTestPrimaryStepCta,
} from '@/lib/assessments/teaching-steps';
import type {
  AttemptResultsDTO,
  ResultsFilterTab,
  ResultsItemDTO,
  TopicTestFixRoundSummaryDTO,
} from '@/lib/assessments/types';
import { createDoubleClickGuard } from '@/lib/ui/double-click-guard';
import {
  getMasteryTextClass,
  getScoreTextClass,
} from '@/lib/ui/score-bands';
import type { ExamCode } from '@/lib/content/exam-registry';
import { attemptCourseBackHref } from '@/lib/course/exam-urls';
import {
  formatTaskStatementHeadingLabel,
  formatTaskStatementPairedParts,
  isArchitectFoundationsExam,
  sanitizeHumanTitle,
} from '@/lib/course/learner-copy';
import { isAllowedOfficialUrl } from '@/lib/lesson/official-urls';
import {
  MASTERY_BAND_LABELS,
  formatAccuracyPct,
  type MasteryBand,
  type MasteryDeltaEntryDTO,
  type MasterySummaryDTO,
} from '@/lib/mastery/types';

export interface TopicTestResultsViewProps {
  results: AttemptResultsDTO;
  learnerEmail: string | null;
  examCode?: ExamCode | null;
  showExamParam?: boolean;
  isCourseOpen?: boolean;
  openExams?: readonly TopNavExamOption[];
  /** Optional server-provided Fix Round summary for eligible Topic Tests. */
  fixRoundSummary?: TopicTestFixRoundSummaryDTO | null;
  /** Optional server-provided flag indicating an existing 1-to-1 Debrief session. */
  hasExistingDebrief?: boolean;
  /** Non-breaking extension slot for Ticket #34's opt-in Debrief CTA. */
  debriefActionSlot?: React.ReactNode;
  /** Non-breaking per-item extension hook for Ticket #34's "Ask Tutor in Debrief" jump. */
  renderItemActions?: (item: ResultsItemDTO) => React.ReactNode;
}

function formatTopicTestRoundDoneSentence(totalSteps: number): string {
  return `${totalSteps} of ${totalSteps} ${totalSteps === 1 ? 'step' : 'steps'} reviewed.`;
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

function getBandTextClass(band: MasteryBand): string {
  return getMasteryTextClass(band === 'mastered' ? 'strong' : band);
}

function formatMasterySnapshotInline(snap: MasterySummaryDTO): string {
  const label = MASTERY_BAND_LABELS[snap.band] ?? snap.bandLabel;
  if (snap.band === 'not_started' || snap.accuracyPct === null) {
    return label;
  }
  return `${label} (${formatAccuracyPct(snap.accuracyPct)})`;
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
      className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
    >
      <div className="min-w-0">
        <p className="text-note text-ink-faint">{label}</p>
        <p className="mt-0.5 text-ui font-medium text-ink break-words">{entry.title}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-note tabular-nums">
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
          · {entry.after.coveredSlots}/{entry.after.requiredSlots} questions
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
  examCode = null,
  showExamParam = false,
  isCourseOpen: isCourseOpenProp,
  openExams,
  fixRoundSummary,
  hasExistingDebrief: initialHasExistingDebrief,
  debriefActionSlot,
  renderItemActions,
}: TopicTestResultsViewProps) {
  const router = useRouter();
  const [activeFilter, setActiveFilter] = useState<ResultsFilterTab>(results.defaultFilter);
  const [hasExistingDebrief, setHasExistingDebrief] = useState<boolean>(
    initialHasExistingDebrief ?? false
  );
  const [startingRound, setStartingRound] = useState<boolean>(false);
  const [fixRoundError, setFixRoundError] = useState<string | null>(null);
  const [mounted, setMounted] = useState<boolean>(false);
  const startRoundGuardRef = useRef(createDoubleClickGuard());
  const startRoundInFlightRef = useRef<boolean>(false);

  useEffect(() => {
    setMounted(true);
  }, []);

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

  const visibleItems = useMemo(() => {
    if (activeFilter === 'missed') {
      return results.items.filter((item) => !item.isCorrect);
    }
    if (activeFilter === 'flagged') {
      return results.items.filter((item) => item.flagged);
    }
    return results.items;
  }, [activeFilter, results.items]);

  const firstMissedStep = useMemo(
    () => selectTopicTestPrimaryStepCta(results, results.lessonOrderById),
    [results]
  );
  const itemTeachingStepPlan = useMemo(
    () => buildItemTeachingStepPlan(visibleItems),
    [visibleItems]
  );

  const isCourseOpen = isCourseOpenProp ?? results.isCourseOpen !== false;
  const resolvedExam: ExamCode = examCode ?? (results.examId as ExamCode | undefined) ?? 'ccar-f';
  const isAf = isArchitectFoundationsExam(resolvedExam);
  const breakdownTitleByTsId = useMemo(() => {
    const map = new Map<string, string>();
    for (const row of results.taskStatementBreakdown) {
      if (row.taskStatementId && row.title?.trim() && !map.has(row.taskStatementId)) {
        map.set(row.taskStatementId, row.title.trim());
      }
    }
    return map;
  }, [results.taskStatementBreakdown]);
  const breakdownHeading = isAf
    ? 'Topic and exam objective breakdown'
    : 'Topic and exam skill breakdown';
  const breakdownSubline = isAf
    ? 'Any topic or exam objective below 80% is highlighted for review.'
    : 'Any topic or exam skill below 80% is highlighted for review.';
  const taskStatementSubheading = isAf ? 'By exam objective' : 'By exam skill';
  const effectiveShowExamParam = Boolean(showExamParam && isCourseOpen);
  const courseHref = attemptCourseBackHref({
    exam: resolvedExam,
    showExamParam: Boolean(showExamParam),
    isCourseOpen,
  });
  const hasEligibleFixRound =
    isCourseOpen && Boolean(fixRoundSummary?.eligible && fixRoundSummary.steps.length > 0);
  const fixRoundState = hasEligibleFixRound ? (fixRoundSummary?.round ?? null) : null;
  const isFixRoundCompleted =
    !results.isPractice && fixRoundSummary?.round?.status === 'completed';
  const fixRoundPrimaryTarget = useMemo(() => {
    if (!hasEligibleFixRound || !fixRoundSummary) return null;
    if (fixRoundState?.status === 'open' && fixRoundState.currentStep) {
      return {
        href: fixRoundState.currentStep.href,
        label: `Review this: ${fixRoundState.currentStep.stepTitle}`,
        startOnClick: false,
      };
    }
    if (fixRoundState?.status === 'completed') {
      return {
        href: fixRoundSummary.steps[0].href,
        label: `Review this: ${fixRoundSummary.steps[0].stepTitle}`,
        startOnClick: false,
      };
    }
    return {
      href: fixRoundSummary.steps[0].href,
      label: `Review this: ${fixRoundSummary.steps[0].stepTitle}`,
      startOnClick: true,
    };
  }, [fixRoundState, fixRoundSummary, hasEligibleFixRound]);

  const handlePrimaryFixRoundClick = useCallback(
    async (e: React.MouseEvent<HTMLAnchorElement>) => {
      if (
        !fixRoundPrimaryTarget?.startOnClick ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey ||
        e.button !== 0
      ) {
        return;
      }
      e.preventDefault();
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
    },
    [fixRoundPrimaryTarget, results.attemptId, router]
  );

  const primaryCtaHref = !isCourseOpen ? courseHref : (results.topicUrl ?? results.returnUrl);
  const primaryCtaLabel = !isCourseOpen
    ? 'Back to course'
    : results.topicUrl
      ? 'Back to topic'
      : 'Retake topic test';
  const debriefCtaLabel = hasExistingDebrief
    ? 'Continue going over mistakes'
    : 'Go over your mistakes';
  const prioritizeFirstStep = fixRoundPrimaryTarget !== null || firstMissedStep !== null;
  const prioritizeDebrief = !prioritizeFirstStep && results.missedCount > 0 && !debriefActionSlot;
  const primaryAction = fixRoundPrimaryTarget
    ? {
        href: fixRoundPrimaryTarget.href,
        testId: 'results-review-first-step-cta',
        label: fixRoundPrimaryTarget.label,
      }
    : firstMissedStep
      ? {
          href: firstMissedStep.href,
          testId: 'results-review-first-step-cta',
          label: `Review this: ${firstMissedStep.stepTitle}`,
        }
      : prioritizeDebrief
        ? {
            href: results.debriefUrl,
            testId: 'results-open-debrief-cta',
            label: debriefCtaLabel,
          }
        : {
            href: primaryCtaHref,
            testId: 'results-primary-cta',
            label: primaryCtaLabel,
          };
  const sanitizedTopicTitle = sanitizeHumanTitle(results.topicTitle, '', {
    forbiddenIds: [results.topicId],
  });
  const breadcrumbTopicTitle =
    sanitizedTopicTitle ||
    sanitizeHumanTitle(results.topicBreakdown[0]?.title, 'Topic', {
      forbiddenIds: [results.topicId],
    });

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
        data-testid="attempt-results-view"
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
            {isCourseOpen && results.topicUrl && (
              <>
                <li aria-hidden="true">/</li>
                <li>
                  <Link
                    href={results.topicUrl}
                    className="hover:text-ink hover:underline underline-offset-4"
                  >
                    {breadcrumbTopicTitle}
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
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-note">
            <span className="text-ok">
              Submitted ·{' '}
              <time dateTime={submittedIso ?? undefined}>
                {formatTimestamp(submittedIso, mounted)}
              </time>
            </span>
            {results.isPractice && (
              <span
                data-testid="results-practice-badge"
                className="font-medium text-ink-muted"
              >
                Practice
              </span>
            )}
          </div>

          <h1
            id="results-headline"
            className="mt-3 font-display text-display text-balance text-ink"
          >
            {results.title}
          </h1>

          <p className="mt-3 max-w-[62ch] text-lead text-ink-muted">
            {results.isPractice
              ? 'Your score, and why each option is right or wrong. Lessons and the Tutor are available again.'
              : isFixRoundCompleted && fixRoundSummary?.round
                ? `Your score, how your progress changed, and why each option is right or wrong. ${formatTopicTestRoundDoneSentence(fixRoundSummary.round.totalSteps)}`
                : 'Your score, how your progress changed, and why each option is right or wrong. Lessons and the Tutor are available again.'}
          </p>

          <dl
            data-testid="results-score-summary"
            className="mt-6 grid grid-cols-2 gap-x-6 gap-y-4 border-y border-line py-4 sm:grid-cols-3 lg:grid-cols-12 lg:items-center"
          >
            <div className="col-span-2 border-b border-line pb-4 sm:col-span-3 lg:col-span-3 lg:border-b-0 lg:border-r lg:pb-0 lg:pr-6">
              <dt className="text-note text-ink-faint">Overall score</dt>
              <dd
                data-testid="results-accuracy-pct"
                className={`mt-1.5 font-display text-display leading-none tabular-nums ${getScoreTextClass(
                  results.accuracyPct
                )}`}
              >
                {formatAccuracyPct(results.accuracyPct)}
              </dd>
              <dd
                data-testid="results-correct-summary"
                className="mt-1.5 text-note text-ink-muted tabular-nums"
              >
                {results.correctCount} / {results.totalItems} correct
              </dd>
            </div>

            <div className="lg:col-span-3">
              <dt className="text-note text-ink-faint">Elapsed time</dt>
              <dd
                data-testid="results-elapsed-time"
                className="mt-1 text-lead font-medium text-ink tabular-nums"
              >
                {formatElapsedTime(results.elapsedSeconds)}
              </dd>
              <dd className="mt-0.5 text-note text-ink-faint">No time limit</dd>
            </div>

            <div className="lg:col-span-3">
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
              <dt className="text-note text-ink-faint">Tutor access</dt>
              <dd className="mt-1 text-lead font-medium text-ok">Unlocked</dd>
              <dd className="mt-0.5 text-note text-ink-faint">Lessons and Tutor ready</dd>
            </div>
          </dl>

          <div className="mt-7 space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <Link
                href={primaryAction.href}
                data-testid={primaryAction.testId}
                aria-busy={startingRound || undefined}
                aria-disabled={startingRound || undefined}
                onClick={fixRoundPrimaryTarget?.startOnClick ? handlePrimaryFixRoundClick : undefined}
                className={`btn-primary btn-lg max-w-full shrink text-center [overflow-wrap:anywhere]${
                  startingRound ? ' pointer-events-none opacity-75' : ''
                }`}
              >
                {startingRound ? 'Starting review…' : primaryAction.label}
              </Link>
              {isCourseOpen ? (
                prioritizeFirstStep || prioritizeDebrief ? (
                  <Link
                    href={results.returnUrl}
                    data-testid="results-retake-link"
                    className="btn-secondary max-w-full shrink text-center"
                  >
                    Retake topic test
                  </Link>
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
                )
              ) : prioritizeDebrief ? (
                <Link
                  href={primaryCtaHref}
                  data-testid="results-primary-cta"
                  className="btn-secondary max-w-full shrink text-center"
                >
                  {primaryCtaLabel}
                </Link>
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

            {isCourseOpen ? (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-0">
                {prioritizeFirstStep &&
                  (debriefActionSlot ?? (
                    <Link
                      href={results.debriefUrl}
                      data-testid="results-open-debrief-cta"
                      className="btn-quiet min-h-11 lg:min-h-10"
                    >
                      {debriefCtaLabel}
                    </Link>
                  ))}
                {!prioritizeFirstStep && !prioritizeDebrief && (
                  <Link
                    href={results.returnUrl}
                    data-testid="results-retake-link"
                    className="btn-quiet min-h-11 lg:min-h-10"
                  >
                    Retake topic test
                  </Link>
                )}
                <nav
                  aria-label="Return from results"
                  className="flex flex-wrap items-center gap-x-5"
                >
                  {(prioritizeDebrief || (prioritizeFirstStep && results.topicUrl)) && (
                    <Link
                      href={primaryCtaHref}
                      data-testid="results-primary-cta"
                      className="btn-quiet min-h-11 lg:min-h-10"
                    >
                      {primaryCtaLabel}
                    </Link>
                  )}
                  <Link
                    href={courseHref}
                    data-testid="results-course-home-link"
                    className="btn-quiet min-h-11 lg:min-h-10"
                  >
                    Course
                  </Link>
                </nav>
              </div>
            ) : prioritizeFirstStep ? (
              <div className="flex flex-wrap items-center gap-x-5 gap-y-0">
                <nav
                  aria-label="Return from results"
                  className="flex flex-wrap items-center gap-x-5"
                >
                  <Link
                    href={courseHref}
                    data-testid="results-primary-cta"
                    className="btn-quiet min-h-11 lg:min-h-10"
                  >
                    Back to course
                  </Link>
                </nav>
              </div>
            ) : null}
          </div>
          {fixRoundError && (
            <p
              role="alert"
              data-testid="results-fix-round-error"
              className="mt-2 text-note text-bad"
            >
              {fixRoundError}
            </p>
          )}
        </section>

        {/* Mastery Delta Banner */}
        {!results.isPractice &&
          results.masteryDelta.appliesToMastery &&
          (results.masteryDelta.topic || results.masteryDelta.examDomain) && (
            <section
              aria-labelledby="mastery-delta-heading"
              data-testid="results-mastery-delta"
              className="mt-8 border-t border-line pt-5 sm:mt-10 sm:pt-6"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="mastery-delta-heading" className="text-title text-ink">
                  Progress update
                </h2>
                <span className="text-note text-ink-faint">
                  Topic test · 80% target
                </span>
              </div>

              <div className="mt-3 divide-y divide-line border-t border-line">
                {results.masteryDelta.topic && (
                  <MasteryDeltaRow
                    label="Topic"
                    entry={results.masteryDelta.topic}
                    testId="mastery-delta-topic"
                  />
                )}
                {results.masteryDelta.examDomain && (
                  <MasteryDeltaRow
                    label="Exam area"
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
            className="mt-8 border-t border-line pt-5 sm:mt-10 sm:pt-6"
          >
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 id="breakdown-heading" className="text-title text-ink">
                  {breakdownHeading}
                </h2>
                <p className="mt-1 text-note text-ink-faint">{breakdownSubline}</p>
              </div>
            </div>

            {results.topicBreakdown.length > 0 && (
              <div className="mt-5">
                <h3 className="text-note font-medium text-ink-muted">By topic</h3>
                <ul className="mt-2 divide-y divide-line border-t border-line">
                  {results.topicBreakdown.map((row) => (
                    <li
                      key={row.topicId}
                      data-testid={`topic-breakdown-${row.topicId}`}
                      data-below-threshold={row.belowThreshold ? 'true' : 'false'}
                      className="flex flex-col gap-2 py-3 md:flex-row md:items-center md:justify-between md:gap-4"
                    >
                      <div className="min-w-0">
                        <p className="text-ui font-medium text-ink break-words">{row.title}</p>
                      </div>
                      <ResultsBreakdownScore
                        row={row}
                        label={row.belowThreshold ? 'Below 80%' : 'Strong'}
                      />
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {results.taskStatementBreakdown.length > 0 && (
              <div className="mt-6">
                <h3 className="text-note font-medium text-ink-muted">
                  {taskStatementSubheading}
                </h3>
                <ul className="mt-2 divide-y divide-line border-t border-line">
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
                          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                            <span className="text-note font-medium text-ink-muted">
                              {paired.label}
                            </span>
                            {paired.description && (
                              <span className="text-ui text-ink break-words">
                                {paired.description}
                              </span>
                            )}
                          </div>
                        </div>
                        <ResultsBreakdownScore
                          row={row}
                          label={row.belowThreshold ? 'Below 80%' : 'Strong'}
                        />
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </section>
        )}

        {/* Question-by-Question Inspector */}
        <section
          aria-labelledby="question-inspector-heading"
          data-testid="results-question-inspector"
          className="mt-8 border-t border-line pt-5 sm:mt-10 sm:pt-6"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <h2 id="question-inspector-heading" className="text-title text-ink">
                Question inspection
              </h2>
              <p className="mt-1 text-note text-ink-faint">
                Questions, rationales for every option, and official documentation links from
                your attempt.
              </p>
            </div>

            <div
              role="group"
              aria-label="Filter graded questions"
              className="flex flex-wrap items-center gap-5 border-b border-line"
            >
              <button
                type="button"
                aria-pressed={activeFilter === 'missed'}
                data-testid="results-filter-missed"
                onClick={() => setActiveFilter('missed')}
                className="tab"
              >
                Missed ({results.missedCount})
              </button>
              <button
                type="button"
                aria-pressed={activeFilter === 'all'}
                data-testid="results-filter-all"
                onClick={() => setActiveFilter('all')}
                className="tab"
              >
                All ({results.totalItems})
              </button>
              <button
                type="button"
                aria-pressed={activeFilter === 'flagged'}
                data-testid="results-filter-flagged"
                onClick={() => setActiveFilter('flagged')}
                className="tab"
              >
                Flagged ({results.flaggedCount})
              </button>
            </div>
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
                ? 'Zero missed questions — every item was answered correctly.'
                : activeFilter === 'flagged'
                  ? 'You did not flag any questions during this attempt.'
                  : 'No questions available.'}
            </div>
          ) : (
            <ol className="mt-5 divide-y divide-line border-y border-line">
              {visibleItems.map((item) => {
                const verifiedRefs = item.sourceRefs.filter((ref) =>
                  isAllowedOfficialUrl(ref.url)
                );
                const stepPlan = !item.isCorrect
                  ? itemTeachingStepPlan.get(item.itemPosition)
                  : undefined;
                const { selectedLetters, correctLetters } = resolveItemLetters(item);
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
                const selectedLettersSet = isMultiResponse ? new Set(selectedLetters) : null;
                const correctLettersSet = isMultiResponse ? new Set(correctLetters) : null;
                const singleSelectedLetter =
                  selectedLetters[0] ?? item.selectedDisplayLetter ?? null;
                const singleCorrectLetter = correctLetters[0] ?? item.correctDisplayLetter;
                const selectedProse = isMultiResponse
                  ? formatDisplayLettersProse(selectedLetters)
                  : '';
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

                return (
                  <li
                    key={item.itemPosition}
                    data-testid={`results-item-${item.itemPosition}`}
                    data-result={
                      item.isCorrect ? 'correct' : effectiveUnanswered ? 'unanswered' : 'incorrect'
                    }
                    className="py-5 sm:py-6 [&_.prose-code]:border-0 [&_.prose-code]:bg-raised"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2.5 text-note">
                        <span className="font-semibold text-ink tabular-nums">
                          Question {item.itemPosition + 1}
                        </span>
                        <span className="text-ink-faint">·</span>
                        <span className="text-ink-muted">
                          {formatTaskStatementHeadingLabel({
                            examId: resolvedExam,
                            taskStatementId: item.primaryTaskStatementId,
                            title:
                              item.primaryTaskStatementTitle ??
                              breakdownTitleByTsId.get(item.primaryTaskStatementId),
                          })}
                        </span>
                        {item.flagged && (
                          <span className="inline-flex items-center gap-1 font-medium text-warn">
                            <Flag aria-hidden="true" className="size-3" />
                            Flagged
                          </span>
                        )}
                      </div>

                      <span className={`text-note font-semibold ${statusClass}`}>
                        {statusLabel}
                      </span>
                    </div>

                    <div className="mt-4 text-body text-ink">
                      <PlainMarkdown text={item.stemMarkdown} />
                    </div>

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

                    {/* All Options + Pinned Per-Option Rationales */}
                    <ul className="mt-4 divide-y divide-line border-t border-line">
                      {item.options.map((opt) => {
                        const isOptCorrect = isMultiResponse
                          ? opt.isCorrect || Boolean(correctLettersSet?.has(opt.displayLetter))
                          : opt.isCorrect;
                        const isOptSelected = isMultiResponse
                          ? opt.isSelected || Boolean(selectedLettersSet?.has(opt.displayLetter))
                          : opt.isSelected;
                        const railClass = isOptCorrect
                          ? 'border-l-2 border-l-ok'
                          : isOptSelected
                            ? 'border-l-2 border-l-bad'
                            : 'border-l-2 border-l-transparent';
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
                            className={`py-3.5 pl-3.5 ${railClass}`}
                          >
                            <div className="flex flex-col gap-1.5 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
                              <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
                                <span className={`text-ui font-semibold ${letterToneClass}`}>
                                  {opt.displayLetter}.
                                </span>
                                <div className="min-w-0 flex-1 text-ui text-ink">
                                  <PlainMarkdown text={opt.textMarkdown} />
                                </div>
                              </div>

                              {(isOptSelected || isOptCorrect) && (
                                <div className="flex shrink-0 flex-wrap items-center gap-1.5 text-note">
                                  {isOptSelected &&
                                    (isMultiResponse ? (
                                      <span
                                        className={`inline-flex items-center gap-1 font-medium ${isOptCorrect ? 'text-ok' : 'text-bad'}`}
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
                                        className={`font-medium ${isOptCorrect ? 'text-ok' : 'text-bad'}`}
                                      >
                                        Your pick
                                      </span>
                                    ))}
                                  {isOptCorrect &&
                                    (isMultiResponse ? (
                                      <span className="inline-flex items-center gap-1 font-medium text-ok">
                                        <Check aria-hidden="true" className="size-3.5 shrink-0" />
                                        Correct answer
                                      </span>
                                    ) : (
                                      <span className="font-medium text-ok">Correct answer</span>
                                    ))}
                                </div>
                              )}
                            </div>

                            {opt.rationale && (
                              <div
                                data-testid={`option-rationale-${item.itemPosition}-${opt.displayLetter}`}
                                className="mt-2.5 pl-6 text-ui text-ink-muted"
                              >
                                <p className="text-note font-medium text-ink-faint">Rationale</p>
                                <PlainMarkdown text={opt.rationale} className="mt-1" />
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>

                    {/* Explanation Summary */}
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

                    {/* Verified Official Documentation Links */}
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

                    {/* Teaching Step Links (missed / blank items only; shared steps offered once) */}
                    {stepPlan &&
                      (stepPlan.offerSteps.length > 0 || stepPlan.sharedSteps.length > 0) && (
                        <div
                          data-testid={`results-item-teaching-steps-${item.itemPosition}`}
                          className="mt-4 border-t border-line pt-3.5"
                        >
                          {stepPlan.offerSteps.length > 0 && (
                            <ul className="space-y-1">
                              {stepPlan.offerSteps.map((step) => (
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
                          {stepPlan.sharedSteps.length > 0 && (
                            <p
                              data-testid={`results-review-step-shared-${item.itemPosition}`}
                              className={`${stepPlan.offerSteps.length > 0 ? 'mt-2' : ''} text-note text-ink-faint`}
                            >
                              {stepPlan.sharedSteps.map((s, idx) => (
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
                          href={`${results.debriefUrl}?focusItem=${item.itemPosition}`}
                          data-testid={`ask-tutor-debrief-${item.itemPosition}`}
                          className={item.isCorrect ? 'btn-quiet min-h-11 gap-2 lg:min-h-10' : 'btn-secondary gap-2'}
                        >
                          <MessageSquare aria-hidden="true" className="size-4 shrink-0" />
                          <span>Go over this with the Tutor</span>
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
      <SiteFooter />
    </div>
  );
}
