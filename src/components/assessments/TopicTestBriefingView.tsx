'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type {
  ActiveAssessmentAttemptSummary,
  ActiveTutorTurnHint,
  AssessmentBriefingDTO,
  AssessmentGateStatusDTO,
} from '@/lib/assessments/types';

export interface TopicTestBriefingViewProps {
  initialBriefing: AssessmentBriefingDTO;
  topicId: string;
}

function formatTimestamp(iso: string | null): string {
  if (!iso) return '—';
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

export function TopicTestBriefingView({
  initialBriefing,
  topicId,
}: TopicTestBriefingViewProps) {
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
    if (startBusy) return;
    setStartBusy(true);
    setErrorMessage(null);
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
            error?: string;
            message?: string;
            activeAttempt?: ActiveAssessmentAttemptSummary;
            activeTurn?: ActiveTutorTurnHint;
          }
        | null;

      if (res.ok && body?.resumeUrl) {
        stopPolling();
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

      setErrorMessage(body?.message || body?.error || `Could not start assessment (${res.status})`);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to start assessment');
    } finally {
      setStartBusy(false);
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
        error?: string;
        message?: string;
      } | null;

      if (!res.ok || !body?.ok) {
        setErrorMessage(body?.message || body?.error || 'Could not abandon active attempt');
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

  const isActiveAttemptGate = Boolean(activeAttempt);
  const isTutorTurnGate = !isActiveAttemptGate && (Boolean(activeTutorTurn) || waitingForTutor);
  const isReadyManualStart = !isActiveAttemptGate && !isTutorTurnGate && readyAfterWait;

  return (
    <main className="mx-auto w-full max-w-4xl px-5 py-10 sm:px-8 sm:py-14">
      <nav aria-label="Breadcrumb" className="text-note text-ink-faint">
        <ol className="flex flex-wrap items-center gap-2">
          <li>
            <Link href="/" className="hover:text-ink hover:underline underline-offset-4">
              Course Home
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li>
            <Link
              href={`/topics/${encodeURIComponent(topicId)}`}
              className="hover:text-ink hover:underline underline-offset-4"
            >
              {initialBriefing.topicTitle || topicId}
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li aria-current="page" className="text-ink">
            Topic Test
          </li>
        </ol>
      </nav>

      <section
        aria-labelledby="briefing-headline"
        data-testid="assessment-briefing-hero"
        className="mt-6 max-w-3xl"
      >
        <p className="font-mono text-note text-accent">
          Unassisted Topic Test · {initialBriefing.questionCount}{' '}
          {initialBriefing.questionCount === 1 ? 'question' : 'questions'} · Untimed
        </p>

        <h1
          id="briefing-headline"
          className="mt-3 font-display text-display text-balance text-ink"
        >
          {initialBriefing.title}
        </h1>

        {initialBriefing.description && (
          <p className="mt-4 max-w-[62ch] text-lead text-ink-muted">
            {initialBriefing.description}
          </p>
        )}

        {/* Policy Summary Panel */}
        <dl
          data-testid="briefing-policy-summary"
          className="panel mt-8 grid grid-cols-1 gap-4 p-5 sm:grid-cols-3"
        >
          <div>
            <dt className="text-note text-ink-faint">Questions</dt>
            <dd className="mt-1 font-mono text-body font-medium text-ink tabular-nums">
              {initialBriefing.questionCount} A–D items
            </dd>
          </div>
          <div>
            <dt className="text-note text-ink-faint">Timing</dt>
            <dd className="mt-1 font-mono text-body font-medium text-ink">
              Untimed
            </dd>
          </div>
          <div>
            <dt className="text-note text-ink-faint">Assistance boundary</dt>
            <dd className="mt-1 font-mono text-body font-medium text-warn">
              Unassisted
            </dd>
          </div>
          <div className="sm:col-span-3 border-t border-line pt-4">
            <dt className="sr-only">Unassisted policy</dt>
            <dd className="text-ui text-ink-muted">
              {initialBriefing.unassistedPolicySummary}
            </dd>
          </div>
        </dl>

        {errorMessage && (
          <div role="alert" data-testid="briefing-error" className="panel mt-6 border-bad p-4 text-ui text-bad">
            {errorMessage}
          </div>
        )}

        {/* Gate 1: Another assessment attempt is already in_progress */}
        {isActiveAttemptGate && activeAttempt && (
          <section
            aria-label="Active assessment conflict"
            data-testid="attempt-active-gate"
            className="panel mt-8 border-warn p-6"
          >
            <h2 className="text-body font-medium text-ink">
              Another assessment is already in progress
            </h2>
            <p className="mt-2 text-ui text-ink-muted">
              Only one active assessment can run at a time. Resume{' '}
              <span className="font-medium text-ink">{activeAttempt.title}</span> or explicitly
              abandon it before starting a new attempt.
            </p>

            <div className="mt-5 flex flex-wrap items-center gap-4">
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
                  Abandoning releases the unassisted lock immediately and discards this attempt
                  with zero answer keys, rationales, history, or Mastery evidence.
                </p>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={abandonBusy}
                    onClick={() => void handleConfirmAbandonActive()}
                    data-testid="gate-abandon-confirm"
                    className="btn-secondary text-bad"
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

        {/* Gate 2: Active Tutor turn streaming on another tab or device */}
        {isTutorTurnGate && (
          <section
            aria-label="Active Tutor reply gate"
            data-testid="tutor-active-gate"
            className="panel mt-8 border-warn p-6"
          >
            <h2 className="text-body font-medium text-ink">
              A Tutor reply is currently in progress
            </h2>
            <p className="mt-2 text-ui text-ink-muted">
              Unassisted assessments cannot overlap with a streaming Tutor reply on any tab or
              device. Choose whether to stop the active reply immediately or wait until it
              finishes.
            </p>

            {waitingForTutor ? (
              <div data-testid="gate-waiting-panel" className="mt-5 space-y-4">
                <p role="status" className="text-ui text-accent">
                  Waiting for your Tutor reply to finish… When it completes, a manual Start now
                  button will appear (this test will never start automatically).
                </p>
                <div className="flex flex-wrap items-center gap-4">
                  <button
                    type="button"
                    disabled={startBusy}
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
              <div className="mt-5 flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  disabled={startBusy}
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

        {/* Gate 2b: Tutor finished while waiting -> manual Start now button (NEVER auto-starts!) */}
        {isReadyManualStart && (
          <section
            aria-label="Ready to start"
            data-testid="gate-ready-panel"
            className="panel mt-8 border-ok p-6"
          >
            <h2 className="text-body font-medium text-ink">Tutor reply finished</h2>
            <p className="mt-2 text-ui text-ink-muted">
              No Tutor reply is running. Click Start now whenever you are ready to begin the
              unassisted Topic Test.
            </p>
            <div className="mt-5 flex flex-wrap items-center gap-4">
              <button
                type="button"
                disabled={startBusy}
                onClick={() => void handleStart('start')}
                data-testid="gate-start-now"
                className="btn-primary btn-lg"
              >
                {startBusy ? 'Starting…' : 'Start now'}
              </button>
              <Link href={`/topics/${encodeURIComponent(topicId)}`} className="btn-quiet">
                Back to Topic
              </Link>
            </div>
          </section>
        )}

        {/* Default Ready CTA */}
        {!isActiveAttemptGate && !isTutorTurnGate && !isReadyManualStart && (
          <div className="mt-8 flex flex-wrap items-center gap-x-7 gap-y-3">
            <button
              type="button"
              disabled={startBusy}
              onClick={() => void handleStart('start')}
              data-testid="start-assessment-button"
              className="btn-primary btn-lg"
            >
              {startBusy ? 'Starting Topic Test…' : 'Start Topic Test'}
            </button>
            <Link href={`/topics/${encodeURIComponent(topicId)}`} className="btn-quiet">
              Back to Topic
            </Link>
          </div>
        )}
      </section>

      {/* Past Submitted Attempts History (Abandoned attempts NEVER appear here) */}
      <section
        aria-labelledby="past-attempts-heading"
        data-testid="briefing-history-section"
        className="mt-14 border-t border-line pt-10"
      >
        <h2 id="past-attempts-heading" className="text-body font-medium text-ink">
          Submitted attempt history
        </h2>
        <p className="mt-1 text-note text-ink-faint">
          Only submitted attempts are recorded. Abandoned attempts are excluded.
        </p>

        {initialBriefing.pastAttempts.length === 0 ? (
          <p data-testid="briefing-history-empty" className="mt-5 text-ui text-ink-muted">
            No submitted attempts yet.
          </p>
        ) : (
          <ul className="mt-5 divide-y divide-line border-y border-line">
            {initialBriefing.pastAttempts.map((item) => (
              <li
                key={item.attemptId}
                data-testid={`history-attempt-${item.attemptId}`}
                className="flex flex-col gap-2 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <p className="text-ui font-medium text-ink">
                    Submitted {formatTimestamp(item.submittedAt || item.startedAt)}
                  </p>
                  <p className="mt-0.5 font-mono text-note text-ink-faint tabular-nums">
                    {item.answeredCount} / {item.questionCount} answered
                  </p>
                </div>
                <Link href={item.resultsUrl} className="btn-quiet">
                  View results
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
