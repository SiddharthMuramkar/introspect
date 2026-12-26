'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { extractClientErrorMessage } from '@/lib/http/client-error';
import type {
  ActiveAssessmentAttemptSummary,
  ActiveTutorTurnHint,
  AssessmentGateStatusDTO,
} from '@/lib/assessments/types';
import { formatMockExamName } from '@/lib/course/learner-copy';
import { formatAccuracyPct } from '@/lib/mastery/types';
import type { MockExamBriefingDTO } from '@/lib/mocks/types';

export interface MockExamBriefingViewProps {
  initialBriefing: MockExamBriefingDTO;
}

function getAccuracyColor(pct: number): string {
  if (pct >= 80) return 'text-ok';
  if (pct >= 65) return 'text-accent';
  return 'text-bad';
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return '—';
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZone: 'UTC',
      timeZoneName: 'short',
    }).format(date);
  } catch {
    return iso;
  }
}

/**
 * Strictly read-only pre-start briefing for a timed Mock Exam.
 * NEVER starts a clock on load; enforces active-attempt and active-Tutor Wait/Stop gates,
 * renders the inline readiness note with study links & per-visit "Start anyway" strictly
 * on first attempts of Mock Exams 2–4 when gaps exist, omits warnings on Mock Exam 1,
 * and clearly labels subsequent retakes as `Practice`.
 */
export function MockExamBriefingView({ initialBriefing }: MockExamBriefingViewProps) {
  const router = useRouter();
  const [activeAttempt, setActiveAttempt] = useState<ActiveAssessmentAttemptSummary | null>(
    initialBriefing.activeAttempt
  );
  const [activeTutorTurn, setActiveTutorTurn] = useState<ActiveTutorTurnHint | null>(
    initialBriefing.activeTutorTurn
  );

  const [waitingForTutor, setWaitingForTutor] = useState(false);
  const [readyAfterWait, setReadyAfterWait] = useState(false);

  const [abandonConfirmOpen, setAbandonConfirmOpen] = useState(false);
  const [abandonBusy, setAbandonBusy] = useState(false);

  const [startBusy, setStartBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const checkGateStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/assessments/gate-status', {
        cache: 'no-store',
        credentials: 'same-origin',
      });
      if (!res.ok) return;
      const status = (await res.json()) as AssessmentGateStatusDTO;
      setActiveAttempt(status.activeAttempt);
      if (status.hasActiveTutorTurn && status.activeTutorTurn) {
        setActiveTutorTurn(status.activeTutorTurn);
      } else {
        setActiveTutorTurn(null);
        if (waitingForTutor) {
          setWaitingForTutor(false);
          setReadyAfterWait(true);
          stopPolling();
        }
      }
    } catch {
      // Transient polling errors stay silent; next tick retries
    }
  }, [waitingForTutor, stopPolling]);

  useEffect(() => {
    if (!waitingForTutor) {
      stopPolling();
      return;
    }

    void checkGateStatus();
    pollTimerRef.current = setInterval(() => {
      void checkGateStatus();
    }, 600);

    const onFocus = () => {
      void checkGateStatus();
    };
    window.addEventListener('focus', onFocus);

    return () => {
      stopPolling();
      window.removeEventListener('focus', onFocus);
    };
  }, [waitingForTutor, checkGateStatus, stopPolling]);

  const handleStart = async (action: 'start' | 'stop_tutor_and_start') => {
    if (startBusy || !initialBriefing.isPublished) return;
    setStartBusy(true);
    setErrorMessage(null);
    let didNavigate = false;
    try {
      const res = await fetch(
        `/api/assessments/${encodeURIComponent(initialBriefing.formId)}/start`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action }),
        }
      );

      const body = (await res.json().catch(() => null)) as
        | {
            ok?: boolean;
            attemptId?: string;
            resumeUrl?: string;
            error?: unknown;
            message?: unknown;
            activeAttempt?: ActiveAssessmentAttemptSummary;
            activeTurn?: ActiveTutorTurnHint;
          }
        | null;

      if (res.ok && body?.resumeUrl) {
        stopPolling();
        didNavigate = true;
        router.push(body.resumeUrl);
        return;
      }

      if (res.status === 409 && body?.error === 'tutor_turn_active' && body.activeTurn) {
        setActiveTutorTurn(body.activeTurn);
        setReadyAfterWait(false);
        return;
      }

      if (res.status === 409 && body?.error === 'attempt_active' && body.activeAttempt) {
        setActiveAttempt(body.activeAttempt);
        setWaitingForTutor(false);
        setReadyAfterWait(false);
        return;
      }

      setErrorMessage(
        extractClientErrorMessage(body, `Could not start mock exam (${res.status})`, res.status)
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to start mock exam');
    } finally {
      if (!didNavigate) {
        setStartBusy(false);
      }
    }
  };

  const handleConfirmAbandonActive = async () => {
    if (!activeAttempt || abandonBusy) return;
    setAbandonBusy(true);
    setErrorMessage(null);
    try {
      const res = await fetch(
        `/api/attempts/${encodeURIComponent(activeAttempt.attemptId)}/abandon`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmed: true }),
        }
      );
      const body = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: unknown;
        message?: unknown;
      } | null;

      if (!res.ok || !body?.ok) {
        setErrorMessage(
          extractClientErrorMessage(body, 'Could not abandon active attempt', res.status)
        );
        return;
      }

      setActiveAttempt(null);
      setAbandonConfirmOpen(false);
      router.refresh();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to abandon active attempt');
    } finally {
      setAbandonBusy(false);
    }
  };

  const plainTitle = formatMockExamName({
    displayOrder: initialBriefing.displayOrder,
    stableFormId: initialBriefing.stableFormId,
    formId: initialBriefing.formId,
    rawTitle: initialBriefing.title,
  });
  const isActiveAttemptGate = Boolean(activeAttempt);
  const isTutorTurnGate = !isActiveAttemptGate && (Boolean(activeTutorTurn) || waitingForTutor);
  const isReadyManualStart = !isActiveAttemptGate && !isTutorTurnGate && readyAfterWait;
  const isPracticeRetake = initialBriefing.nextAttemptKind === 'practice';
  const showReadinessNote =
    !initialBriefing.isColdBaselineForm && initialBriefing.showReadinessWarning;

  return (
    <main
      id="main-content"
      tabIndex={-1}
      data-testid="mock-briefing-view"
      data-attempt-kind={initialBriefing.nextAttemptKind}
      className="page flex-1 py-10 sm:py-14 focus:outline-none"
    >
      <nav aria-label="Breadcrumb" className="text-note text-ink-faint">
        <ol className="flex flex-wrap items-center gap-2">
          <li>
            <Link href="/mocks" className="hover:text-ink hover:underline underline-offset-4">
              Mock exams
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li aria-current="page" className="text-ink">
            {plainTitle}
          </li>
        </ol>
      </nav>

      <section
        aria-labelledby="mock-briefing-headline"
        data-testid="mock-briefing-hero"
        className="mt-6 max-w-3xl"
      >
        <div className="flex flex-wrap items-center gap-2.5 text-note tabular-nums">
          <span className="text-accent">
            Timed mock exam · {initialBriefing.questionCount} questions ·{' '}
            {initialBriefing.scenarioCount}{' '}
            {initialBriefing.scenarioCount === 1 ? 'scenario' : 'scenarios'} ·{' '}
            {initialBriefing.timeLimitMinutes} min
          </span>
          {isPracticeRetake ? (
            <span
              data-testid="mock-practice-badge"
              className="tag"
            >
              Practice
            </span>
          ) : (
            <span
              data-testid="mock-first-attempt-badge"
              className="tag border-accent/40 bg-accent/10 text-accent"
            >
              First attempt
            </span>
          )}
        </div>

        <h1
          id="mock-briefing-headline"
          className="mt-3 font-display text-display text-balance text-ink"
        >
          {plainTitle}
        </h1>

        {/* Policy Summary Panel */}
        <dl
          data-testid="mock-briefing-policy"
          className="panel mt-8 grid grid-cols-1 gap-4 p-5 sm:grid-cols-3"
        >
          <div>
            <dt className="text-note text-ink-faint">Format</dt>
            <dd className="mt-1 text-body font-medium text-ink tabular-nums">
              {initialBriefing.questionCount} questions · {initialBriefing.scenarioCount}{' '}
              {initialBriefing.scenarioCount === 1 ? 'scenario' : 'scenarios'}
            </dd>
          </div>
          <div>
            <dt className="text-note text-ink-faint">Timer</dt>
            <dd className="mt-1 text-body font-medium text-ink tabular-nums">
              {initialBriefing.timeLimitMinutes} min strict
            </dd>
            <p className="mt-0.5 text-note text-ink-faint">
              No pause · Auto-submits when time runs out
            </p>
          </div>
          <div>
            <dt className="text-note text-ink-faint">Scoring</dt>
            <dd className="mt-1 text-body font-medium text-ink">
              {isPracticeRetake ? 'Practice retake' : 'First attempt'}
            </dd>
            <p className="mt-0.5 text-note text-ink-faint">Separate from topic tests</p>
          </div>
          <div className="sm:col-span-3 border-t border-line pt-4">
            <dt className="sr-only">Exam rules</dt>
            <dd className="text-ui text-ink-muted">
              {initialBriefing.unassistedPolicySummary}
            </dd>
          </div>
        </dl>

        {/* Practice Retake Notice (when first attempt already exists) */}
        {isPracticeRetake && initialBriefing.firstAttemptScore && (
          <section
            aria-label="Practice retake notice"
            data-testid="mock-practice-notice"
            className="panel mt-6 p-5"
          >
            <h2 className="text-ui font-medium text-ink">
              This sitting is labeled <span className="text-accent">Practice</span>
            </h2>
            <p className="mt-1.5 text-ui text-ink-muted">
              Your saved first-attempt score is{' '}
              <span
                className={`font-semibold tabular-nums ${getAccuracyColor(
                  initialBriefing.firstAttemptScore.overallAccuracyPct
                )}`}
              >
                {formatAccuracyPct(initialBriefing.firstAttemptScore.overallAccuracyPct)} (
                {initialBriefing.firstAttemptScore.overallCorrect}/
                {initialBriefing.firstAttemptScore.overallTotal})
              </span>
              . Starting a practice retake will not overwrite your first-attempt score, change your
              topic test progress, or alter your review suggestions.
            </p>
            <div className="mt-3">
              <Link
                href={initialBriefing.firstAttemptScore.resultsUrl}
                className="btn-quiet"
              >
                View first-attempt results
              </Link>
            </div>
          </section>
        )}

        {/* Cold Baseline Note on Mock exam 1 (zero readiness warning!) */}
        {initialBriefing.isColdBaselineForm && !isPracticeRetake && (
          <p
            data-testid="mock-cold-baseline-note"
            className="mt-6 text-ui text-ink-muted"
          >
            Mock exam 1 is available anytime as an optional baseline. Your score is tracked
            separately and will never lower your topic test progress.
          </p>
        )}

        {errorMessage && (
          <div
            role="alert"
            data-testid="mock-briefing-error"
            className="panel mt-6 border-bad/50 bg-bad/[0.05] p-4 text-ui text-bad"
          >
            {errorMessage}
          </div>
        )}

        {!initialBriefing.isPublished && (
          <div
            data-testid="mock-not-published-notice"
            className="panel mt-6 border-line p-5 text-ui text-ink-muted"
          >
            This mock exam is not available yet.
          </div>
        )}

        {/* Gate 1: Another assessment attempt is already in_progress */}
        {isActiveAttemptGate && activeAttempt && (
          <section
            aria-label="Active assessment conflict"
            data-testid="attempt-active-gate"
            className="panel mt-8 border-warn/50 bg-warn/[0.04] p-6"
          >
            <h2 className="text-title text-ink">
              Another assessment is already in progress
            </h2>
            <p className="mt-2 text-ui text-ink-muted">
              Only one active assessment can run at a time. Resume{' '}
              <span className="font-medium text-ink">{activeAttempt.title}</span> or explicitly
              abandon it before starting a new timed mock exam.
            </p>

            <div className="action-row mt-5">
              <Link
                href={activeAttempt.resumeUrl}
                data-testid="gate-resume-attempt"
                className="btn-primary btn-lg"
              >
                Resume active attempt
              </Link>
              {!abandonConfirmOpen && (
                <button
                  type="button"
                  onClick={() => setAbandonConfirmOpen(true)}
                  data-testid="gate-abandon-trigger"
                  className="btn-quiet"
                >
                  Abandon active attempt
                </button>
              )}
            </div>

            {abandonConfirmOpen && (
              <div
                data-testid="gate-abandon-confirm-panel"
                className="mt-5 border-t border-line pt-4"
              >
                <p className="text-ui text-ink-muted">
                  Abandoning ends that attempt now and discards it. You get no answer key or
                  explanations, it stays out of your history, and it does not affect your progress.
                </p>
                <div className="action-row mt-4">
                  <button
                    type="button"
                    disabled={abandonBusy}
                    onClick={() => void handleConfirmAbandonActive()}
                    data-testid="gate-abandon-confirm"
                    className="btn-secondary border border-bad/50 text-bad"
                  >
                    {abandonBusy ? 'Abandoning…' : 'Confirm abandon attempt'}
                  </button>
                  <button
                    type="button"
                    disabled={abandonBusy}
                    onClick={() => setAbandonConfirmOpen(false)}
                    data-testid="gate-abandon-cancel"
                    className="btn-quiet"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Gate 2: Active Tutor turn streaming */}
        {isTutorTurnGate && (
          <section
            aria-label="Active Tutor reply gate"
            data-testid="tutor-active-gate"
            className="panel mt-8 border-warn/50 bg-warn/[0.04] p-6"
          >
            <h2 className="text-title text-ink">
              A Tutor reply is currently in progress
            </h2>
            <p className="mt-2 text-ui text-ink-muted">
              You take mock exams without the Tutor, so a Tutor reply can’t run at the same time.
              Stop the reply now or wait until it finishes — your 120-minute timer will never start
              automatically.
            </p>

            {waitingForTutor ? (
              <div data-testid="gate-waiting-panel" className="mt-5 space-y-4">
                <p role="status" className="text-ui text-accent">
                  Waiting for your Tutor reply to finish… When it completes, a manual Start now
                  button will appear (the 120-minute clock will never auto-start).
                </p>
                <div className="action-row">
                  <button
                    type="button"
                    disabled={startBusy || !initialBriefing.isPublished}
                    onClick={() => void handleStart('stop_tutor_and_start')}
                    data-testid="gate-stop-and-start"
                    className="btn-primary"
                  >
                    {startBusy ? 'Stopping & starting…' : 'Stop reply & start'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void checkGateStatus()}
                    data-testid="gate-check-now"
                    className="btn-quiet"
                  >
                    Check status
                  </button>
                </div>
              </div>
            ) : (
              <div className="action-row mt-5">
                <button
                  type="button"
                  disabled={startBusy || !initialBriefing.isPublished}
                  onClick={() => void handleStart('stop_tutor_and_start')}
                  data-testid="gate-stop-and-start"
                  className="btn-primary btn-lg"
                >
                  {startBusy ? 'Stopping & starting…' : 'Stop reply & start'}
                </button>
                <button
                  type="button"
                  disabled={startBusy}
                  onClick={() => {
                    setWaitingForTutor(true);
                    setReadyAfterWait(false);
                  }}
                  data-testid="gate-wait-for-reply"
                  className="btn-secondary btn-lg"
                >
                  Wait for reply
                </button>
              </div>
            )}
          </section>
        )}

        {/* Gate 2b: Manual Start now after waiting (NEVER auto-starts timed clock!) */}
        {isReadyManualStart && (
          <section
            aria-label="Ready to start"
            data-testid="gate-ready-panel"
            className="panel mt-8 border-ok/45 bg-ok/[0.04] p-6"
          >
            <h2 className="text-title text-ink">Tutor reply finished</h2>
            <p className="mt-2 text-ui text-ink-muted">
              No Tutor reply is running. Click Start now whenever you are ready to begin your
              120-minute mock exam.
            </p>
            <div className="action-row mt-5">
              <button
                type="button"
                disabled={startBusy || !initialBriefing.isPublished}
                onClick={() => void handleStart('start')}
                data-testid="gate-start-now"
                className="btn-primary btn-lg"
              >
                {startBusy ? 'Starting…' : 'Start now'}
              </button>
              <Link href="/mocks" className="btn-quiet">
                Back to mock exams
              </Link>
            </div>
          </section>
        )}

        {/* Readiness Note on first attempts of Mock Exams 2–4 when gaps exist */}
        {!isActiveAttemptGate &&
          !isTutorTurnGate &&
          !isReadyManualStart &&
          showReadinessNote && (
            <section
              aria-labelledby="mock-readiness-heading"
              data-testid="mock-readiness-warning"
              className="panel mt-8 border-warn/50 bg-warn/[0.04] p-6"
            >
              <h2 id="mock-readiness-heading" className="text-title text-warn">
                Readiness note before starting {plainTitle}
              </h2>
              <p className="mt-2 text-ui text-ink-muted">
                You still have exam areas below 80% or open review suggestions. Save fresh mock
                exams for when you are ready, or start anyway if you prefer to test now.
              </p>

              <ul
                data-testid="mock-readiness-gaps-list"
                className="mt-4 divide-y divide-line border-y border-line"
              >
                {initialBriefing.readinessGaps.map((gap) => (
                  <li
                    key={gap.id}
                    data-testid={`readiness-gap-${gap.id}`}
                    className="flex flex-col gap-1.5 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                  >
                    <div className="min-w-0">
                      <p className="text-ui font-medium text-ink break-words">{gap.label}</p>
                      <p className="text-note text-ink-muted">{gap.detail}</p>
                    </div>
                    <Link
                      href={gap.href}
                      data-testid={`readiness-gap-link-${gap.id}`}
                      className="btn-quiet shrink-0"
                    >
                      Study topic
                    </Link>
                  </li>
                ))}
              </ul>

              <div className="action-row mt-6">
                <button
                  type="button"
                  disabled={startBusy || !initialBriefing.isPublished}
                  onClick={() => void handleStart('start')}
                  data-testid="mock-start-anyway-button"
                  className="btn-primary btn-lg"
                >
                  {startBusy ? 'Starting mock exam…' : 'Start anyway'}
                </button>
                <Link href="/mocks" className="btn-quiet">
                  Back to mock exams
                </Link>
              </div>
            </section>
          )}

        {/* Default Ready CTA (Mock Exam 1, Mock 2–4 with zero gaps, or Practice retakes) */}
        {!isActiveAttemptGate &&
          !isTutorTurnGate &&
          !isReadyManualStart &&
          !showReadinessNote && (
            <div className="action-row mt-8">
              <button
                type="button"
                disabled={startBusy || !initialBriefing.isPublished}
                onClick={() => void handleStart('start')}
                data-testid="start-mock-button"
                className="btn-primary btn-lg"
              >
                {startBusy
                  ? 'Starting mock exam…'
                  : isPracticeRetake
                    ? `Start Practice retake`
                    : `Start ${plainTitle}`}
              </button>
              <Link href="/mocks" className="btn-quiet">
                Back to mock exams
              </Link>
            </div>
          )}
      </section>

      {/* Past Submitted / Expired Attempts History (Only shown once attempts exist; abandoned attempts NEVER appear) */}
      {initialBriefing.pastAttempts.length > 0 && (
        <section
          aria-labelledby="mock-history-heading"
          data-testid="mock-briefing-history"
          className="mt-14 max-w-3xl border-t border-line pt-10"
        >
          <h2 id="mock-history-heading" className="text-title text-ink">
            Attempt history
          </h2>
          <p className="mt-1 text-note text-ink-faint">
            Your first graded attempt is always kept; later attempts are labeled Practice.
            Abandoned attempts are not listed.
          </p>

          <ul className="mt-5 divide-y divide-line border-y border-line">
            {initialBriefing.pastAttempts.map((item) => (
              <li
                key={item.attemptId}
                data-testid={`mock-history-attempt-${item.attemptId}`}
                className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2.5">
                    {item.accuracyPct !== null && item.correctCount !== null ? (
                      <span
                        className={`text-body font-semibold tabular-nums ${getAccuracyColor(
                          item.accuracyPct
                        )}`}
                      >
                        {formatAccuracyPct(item.accuracyPct)} ({item.correctCount}/
                        {item.questionCount})
                      </span>
                    ) : (
                      <span className="text-body font-semibold text-ink tabular-nums">
                        {item.answeredCount}/{item.questionCount} answered
                      </span>
                    )}
                    <span
                      className={`tag ${
                        item.attemptKind === 'first_attempt'
                          ? 'border-accent/40 bg-accent/10 text-accent'
                          : ''
                      }`}
                    >
                      {item.attemptKind === 'first_attempt' ? 'First attempt' : 'Practice'}
                    </span>
                    {item.autoSubmittedOnExpiry && (
                      <span className="tag border-warn/45 bg-warn/10 text-warn">
                        Auto-submitted at time limit
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-note text-ink-faint">
                    {formatTimestamp(item.submittedAt || item.startedAt)}
                  </p>
                </div>
                <Link href={item.resultsUrl} className="btn-quiet shrink-0">
                  View results
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
