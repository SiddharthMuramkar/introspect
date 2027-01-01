'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import {
  assessmentActionRow,
  assessmentIntervention,
  assessmentPolicyBand,
  assessmentQuietAction,
} from './assessment-presentation';
import { UnassistedPolicyRow } from './UnassistedPolicyRow';
import { useRouter } from 'next/navigation';
import { markAttemptFreshStart } from '@/lib/assessments/offline-buffer';
import {
  ABANDON_NO_REPLY_MESSAGE,
  START_CHECKING_MESSAGE,
  TEST_REQUEST_TIMEOUT_MS,
  computeSaveRetryDelayMs,
  fetchWithTimeout,
} from '@/lib/assessments/offline-save';
import { checkStartOutcomeOnce } from './briefing-recovery';
import type { ExamCode } from '@/lib/content/exam-registry';
import { courseHomeHref, topicHref } from '@/lib/course/exam-urls';
import {
  formatActiveAttemptDisplayName,
  formatTopicTestBriefingAbandonConfirmMessage,
  sanitizeHumanTitle,
} from '@/lib/course/learner-copy';
import {
  getBrowserCalendarContext,
  getMsUntilNextLocalMidnight,
  isSameCalendarDate,
} from '@/lib/assessments/same-day-practice';
import { extractClientErrorMessage } from '@/lib/http/client-error';
import { formatAccuracyPct } from '@/lib/mastery/types';
import { isSameFormActiveAttempt } from '@/lib/mocks/format-remaining';
import type {
  ActiveAssessmentAttemptSummary,
  ActiveTutorTurnHint,
  AssessmentBriefingDTO,
  AssessmentGateStatusDTO,
} from '@/lib/assessments/types';
import { getScoreTextClass } from '@/lib/ui/score-bands';

export interface TopicTestBriefingViewProps {
  initialBriefing: AssessmentBriefingDTO;
  topicId: string;
  examCode?: ExamCode | null;
  showExamParam?: boolean;
  openCourseCount?: number;
}

function formatTimestamp(iso: string | null, useLocalTimeZone: boolean): string {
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
      ...(useLocalTimeZone ? {} : { timeZone: 'UTC' }),
      timeZoneName: 'short',
    }).format(date);
  } catch {
    return iso;
  }
}

export function TopicTestBriefingView({
  initialBriefing,
  topicId,
  examCode = null,
  showExamParam = false,
  openCourseCount = 1,
}: TopicTestBriefingViewProps) {
  const courseHref = examCode
    ? courseHomeHref({ exam: examCode, showExamParam: Boolean(showExamParam) })
    : '/course';
  const topicBackHref = topicHref(topicId);
  const router = useRouter();
  const [briefing, setBriefing] = useState<AssessmentBriefingDTO>(initialBriefing);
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
  const [checkingStartOutcome, setCheckingStartOutcome] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [wouldBePractice, setWouldBePractice] = useState(false);
  const [useLocalTimeZone, setUseLocalTimeZone] = useState(false);

  const abandonTriggerRef = useRef<HTMLButtonElement | null>(null);
  const abandonCancelRef = useRef<HTMLButtonElement | null>(null);
  const abandonWasOpenRef = useRef(false);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startRecoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startRecoveryAbortRef = useRef<AbortController | null>(null);
  const startRecoveryAttemptRef = useRef<number>(0);
  const startRecoveryInFlightRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(true);
  const waitingForTutorRef = useRef(waitingForTutor);
  waitingForTutorRef.current = waitingForTutor;
  const checkingStartOutcomeRef = useRef(checkingStartOutcome);
  checkingStartOutcomeRef.current = checkingStartOutcome;

  useEffect(() => {
    setUseLocalTimeZone(true);
  }, []);

  useEffect(() => {
    if (abandonConfirmOpen) {
      abandonWasOpenRef.current = true;
      abandonCancelRef.current?.focus();
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape' && !abandonBusy) {
          e.preventDefault();
          setAbandonConfirmOpen(false);
        }
      };
      document.addEventListener('keydown', onKeyDown);
      return () => document.removeEventListener('keydown', onKeyDown);
    }

    if (abandonWasOpenRef.current) {
      abandonWasOpenRef.current = false;
      abandonTriggerRef.current?.focus();
    }
  }, [abandonBusy, abandonConfirmOpen]);

  useEffect(() => {
    setBriefing(initialBriefing);
    setActiveAttempt(initialBriefing.activeAttempt);
    setActiveTutorTurn(initialBriefing.activeTutorTurn);
  }, [initialBriefing]);

  useEffect(() => {
    const lastEndedAt = briefing.lastEndedAt ?? null;
    if (!lastEndedAt) {
      setWouldBePractice(false);
      return;
    }

    const serverNowMs =
      typeof briefing.serverNow === 'string' &&
      !Number.isNaN(Date.parse(briefing.serverNow))
        ? Date.parse(briefing.serverNow)
        : null;
    const mountClientMs = Date.now();
    const getEffectiveNow = () =>
      serverNowMs !== null ? new Date(serverNowMs + (Date.now() - mountClientMs)) : new Date();

    let midnightTimer: ReturnType<typeof setTimeout> | null = null;
    const clearMidnightTimer = () => {
      if (midnightTimer) {
        clearTimeout(midnightTimer);
        midnightTimer = null;
      }
    };

    const recompute = () => {
      clearMidnightTimer();
      const ctx = getBrowserCalendarContext();
      const effectiveNow = getEffectiveNow();
      const isPracticeNow = isSameCalendarDate(lastEndedAt, effectiveNow, ctx);
      setWouldBePractice(isPracticeNow);
      if (isPracticeNow) {
        const msUntilMidnight = getMsUntilNextLocalMidnight(effectiveNow, ctx);
        midnightTimer = setTimeout(recompute, Math.min(msUntilMidnight + 500, 24 * 60 * 60 * 1000));
      }
    };

    recompute();
    const onFocusOrVisible = () => {
      if (document.visibilityState !== 'hidden') {
        recompute();
      }
    };
    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);

    return () => {
      clearMidnightTimer();
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
    };
  }, [briefing.lastEndedAt, briefing.serverNow]);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const stopStartRecovery = useCallback(() => {
    if (startRecoveryTimerRef.current) {
      clearTimeout(startRecoveryTimerRef.current);
      startRecoveryTimerRef.current = null;
    }
    if (startRecoveryAbortRef.current) {
      startRecoveryAbortRef.current.abort();
      startRecoveryAbortRef.current = null;
    }
    startRecoveryInFlightRef.current = false;
    startRecoveryAttemptRef.current = 0;
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      stopPolling();
      stopStartRecovery();
    };
  }, [stopPolling, stopStartRecovery]);

  const runStartOutcomeCheckRef = useRef<() => Promise<void>>(async () => {});

  const scheduleNextStartOutcomeCheck = useCallback(() => {
    if (startRecoveryTimerRef.current) {
      clearTimeout(startRecoveryTimerRef.current);
      startRecoveryTimerRef.current = null;
    }
    if (!isMountedRef.current || !checkingStartOutcomeRef.current) return;
    const delayMs = computeSaveRetryDelayMs(startRecoveryAttemptRef.current);
    startRecoveryAttemptRef.current += 1;
    startRecoveryTimerRef.current = setTimeout(() => {
      startRecoveryTimerRef.current = null;
      void runStartOutcomeCheckRef.current();
    }, delayMs);
  }, []);

  const runStartOutcomeCheck = useCallback(async () => {
    if (!isMountedRef.current || !checkingStartOutcomeRef.current) return;
    if (startRecoveryInFlightRef.current) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      scheduleNextStartOutcomeCheck();
      return;
    }

    startRecoveryInFlightRef.current = true;
    const controller = new AbortController();
    startRecoveryAbortRef.current = controller;

    try {
      const outcome = await checkStartOutcomeOnce(
        {
          formId: briefing.formId,
          stableFormId: briefing.stableFormId,
          formKind: 'topic_test',
        },
        controller.signal
      );

      if (!isMountedRef.current || controller.signal.aborted || !checkingStartOutcomeRef.current) {
        return;
      }

      if (outcome.kind === 'open_attempt') {
        stopStartRecovery();
        stopPolling();
        setCheckingStartOutcome(false);
        markAttemptFreshStart(outcome.attemptId);
        router.push(outcome.resumeUrl);
        return;
      }

      if (outcome.kind === 'other_attempt') {
        stopStartRecovery();
        setCheckingStartOutcome(false);
        setErrorMessage(null);
        setActiveAttempt(outcome.activeAttempt);
        setWaitingForTutor(false);
        setReadyAfterWait(false);
        return;
      }

      if (outcome.kind === 'tutor_active') {
        stopStartRecovery();
        setCheckingStartOutcome(false);
        setErrorMessage(null);
        setActiveTutorTurn(outcome.activeTutorTurn);
        setReadyAfterWait(false);
        return;
      }

      if (outcome.kind === 'not_running' || outcome.kind === 'unauthorized') {
        stopStartRecovery();
        setCheckingStartOutcome(false);
        setErrorMessage(outcome.message);
        return;
      }

      scheduleNextStartOutcomeCheck();
    } finally {
      startRecoveryInFlightRef.current = false;
    }
  }, [
    briefing.formId,
    briefing.stableFormId,
    router,
    scheduleNextStartOutcomeCheck,
    stopPolling,
    stopStartRecovery,
  ]);
  runStartOutcomeCheckRef.current = runStartOutcomeCheck;

  useEffect(() => {
    if (!checkingStartOutcome) {
      stopStartRecovery();
      return;
    }

    startRecoveryAttemptRef.current = 0;
    scheduleNextStartOutcomeCheck();

    const triggerImmediateCheck = () => {
      if (!checkingStartOutcomeRef.current) return;
      if (startRecoveryTimerRef.current) {
        clearTimeout(startRecoveryTimerRef.current);
        startRecoveryTimerRef.current = null;
      }
      startRecoveryAttemptRef.current = 0;
      void runStartOutcomeCheckRef.current();
    };

    window.addEventListener('online', triggerImmediateCheck);
    window.addEventListener('focus', triggerImmediateCheck);
    return () => {
      window.removeEventListener('online', triggerImmediateCheck);
      window.removeEventListener('focus', triggerImmediateCheck);
      stopStartRecovery();
    };
  }, [checkingStartOutcome, scheduleNextStartOutcomeCheck, stopStartRecovery]);

  const refreshBriefingFromServer = useCallback(async () => {
    if (checkingStartOutcomeRef.current) return;
    try {
      const res = await fetchWithTimeout(
        `/api/assessments/${encodeURIComponent(initialBriefing.formId)}/briefing`,
        {
          cache: 'no-store',
          credentials: 'same-origin',
        },
        TEST_REQUEST_TIMEOUT_MS
      );
      if (!res.ok) return;
      const fresh = (await res.json()) as AssessmentBriefingDTO;
      if (checkingStartOutcomeRef.current) return;
      setBriefing(fresh);
      setActiveAttempt(fresh.activeAttempt);
      if (fresh.activeTutorTurn) {
        setActiveTutorTurn(fresh.activeTutorTurn);
      } else {
        setActiveTutorTurn(null);
        if (waitingForTutorRef.current) {
          setWaitingForTutor(false);
          setReadyAfterWait(true);
          stopPolling();
        }
      }
    } catch {
      // Transient errors keep current briefing state
    }
  }, [initialBriefing.formId, stopPolling]);

  // Re-check the server every time this start page appears (mount, Back/bfcache, focus, tab return)
  useEffect(() => {
    void refreshBriefingFromServer();

    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setStartBusy(false);
        setCheckingStartOutcome(false);
        stopStartRecovery();
      }
      void refreshBriefingFromServer();
    };
    const onFocus = () => {
      void refreshBriefingFromServer();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void refreshBriefingFromServer();
      }
    };

    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refreshBriefingFromServer, stopStartRecovery]);

  const checkGateStatus = useCallback(async () => {
    try {
      const res = await fetchWithTimeout(
        '/api/assessments/gate-status',
        {
          cache: 'no-store',
          credentials: 'same-origin',
        },
        TEST_REQUEST_TIMEOUT_MS
      );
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
    if (startBusy || checkingStartOutcome) return;
    setStartBusy(true);
    setErrorMessage(null);
    let didNavigate = false;
    try {
      const clientCalendar = getBrowserCalendarContext();
      const res = await fetchWithTimeout(
        `/api/assessments/${encodeURIComponent(initialBriefing.formId)}/start`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action,
            ...(clientCalendar.timeZone ? { clientTimeZone: clientCalendar.timeZone } : {}),
            ...(typeof clientCalendar.tzOffsetMinutes === 'number'
              ? { clientTzOffsetMinutes: clientCalendar.tzOffsetMinutes }
              : {}),
          }),
        },
        TEST_REQUEST_TIMEOUT_MS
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
        stopStartRecovery();
        if (body.attemptId) {
          markAttemptFreshStart(body.attemptId);
        }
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
        extractClientErrorMessage(body, `Could not start assessment (${res.status})`, res.status)
      );
    } catch {
      setErrorMessage(START_CHECKING_MESSAGE);
      setCheckingStartOutcome(true);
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
      const res = await fetchWithTimeout(
        `/api/attempts/${encodeURIComponent(activeAttempt.attemptId)}/abandon`,
        {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ confirmed: true }),
        },
        TEST_REQUEST_TIMEOUT_MS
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
      await refreshBriefingFromServer();
      router.refresh();
    } catch {
      setErrorMessage(ABANDON_NO_REPLY_MESSAGE);
    } finally {
      setAbandonBusy(false);
    }
  };

  const isActiveAttemptGate = Boolean(activeAttempt);
  const activeAttemptDisplayName = activeAttempt
    ? formatActiveAttemptDisplayName({
        activeAttempt,
        targetExamCode: examCode ?? 'ccar-f',
        openCourseCount,
      })
    : '';
  const abandonConfirmMessage = formatTopicTestBriefingAbandonConfirmMessage({
    activeAttempt,
    targetExamCode: examCode ?? 'ccar-f',
    openCourseCount,
  });
  const isThisTestRunning = isSameFormActiveAttempt(briefing, activeAttempt);
  const isTutorTurnGate = !isActiveAttemptGate && (Boolean(activeTutorTurn) || waitingForTutor);
  const isReadyManualStart = !isActiveAttemptGate && !isTutorTurnGate && readyAfterWait;
  const topicLabel = sanitizeHumanTitle(briefing.topicTitle, 'Topic', {
    forbiddenIds: [topicId],
  });

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="page flex-1 py-6 sm:py-9 focus:outline-none"
    >
      <nav aria-label="Breadcrumb" className="text-note text-ink-faint">
        <ol className="flex flex-wrap items-baseline gap-x-2">
          <li>
            <Link href={courseHref} className={assessmentQuietAction}>
              Course
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li>
            <Link
              href={topicBackHref}
              className={assessmentQuietAction}
            >
              {topicLabel}
            </Link>
          </li>
          <li aria-hidden="true">/</li>
          <li aria-current="page" className="text-ink">
            {initialBriefing.title}
          </li>
        </ol>
      </nav>

      <section
        aria-labelledby="briefing-headline"
        data-testid="assessment-briefing-hero"
        className="mt-6 max-w-3xl"
      >
        <h1
          id="briefing-headline"
          className="font-display text-display text-balance text-ink"
        >
          {initialBriefing.title}
        </h1>

        <dl className={assessmentPolicyBand}>
          <div className="min-w-[min(100%,5.5rem)] flex-1">
            <dt className="text-note text-ink-faint">Questions</dt>
            <dd className="mt-1 text-body font-medium text-ink">
              {initialBriefing.questionCount}
            </dd>
          </div>
          <div className="min-w-[min(100%,5.5rem)] flex-1">
            <dt className="text-note text-ink-faint">Timing</dt>
            <dd className="mt-1 text-body font-medium text-ink">Untimed</dd>
          </div>
          <div className="min-w-[min(100%,5.5rem)] flex-1">
            <dt className="text-note text-ink-faint">Target</dt>
            <dd className="mt-1 text-body font-medium text-ink">80%</dd>
          </div>
          <UnassistedPolicyRow summary={briefing.unassistedPolicySummary} testId="briefing-policy-summary" />
        </dl>

        {wouldBePractice && !isActiveAttemptGate && (
          <p
            data-testid="topic-test-practice-notice"
            className="mt-6 text-ui text-ink-muted"
          >
            You&apos;ve seen these questions today. This run is practice. From tomorrow it counts
            again.
          </p>
        )}

        {errorMessage && (
          <div
            role="alert"
            data-testid="briefing-error"
            className={`${assessmentIntervention} mt-5 border-s-bad text-ui text-bad`}
          >
            {errorMessage}
          </div>
        )}

        {/* Gate 1: This topic test or another assessment attempt is already in_progress */}
        {isActiveAttemptGate && activeAttempt && (
          <section
            aria-label={isThisTestRunning ? 'Running topic test' : 'Active assessment conflict'}
            data-testid="attempt-active-gate"
            className={`${assessmentIntervention} mt-6 border-s-warn`}
          >
            {isThisTestRunning ? (
              <h2 className="text-title text-ink">
                This topic test is running.
              </h2>
            ) : (
              <>
                <h2 className="text-title text-ink">
                  Another test is already in progress
                </h2>
                <p className="mt-2 text-ui text-ink-muted">
                  Only one test can run at a time. Resume{' '}
                  <span className="font-medium text-ink">{activeAttemptDisplayName}</span> or abandon it
                  before starting a new attempt.
                </p>
              </>
            )}

            <div className={`${assessmentActionRow} mt-4`}>
              <Link
                href={activeAttempt.resumeUrl}
                data-testid="gate-resume-attempt"
                className="btn-primary btn-lg"
              >
                {isThisTestRunning ? 'Resume' : 'Resume active attempt'}
              </Link>
              {!abandonConfirmOpen && (
                <button
                  ref={abandonTriggerRef}
                  type="button"
                  onClick={() => setAbandonConfirmOpen(true)}
                  data-testid="gate-abandon-trigger"
                  className={assessmentQuietAction}
                >
                  Abandon active attempt
                </button>
              )}
            </div>

            {abandonConfirmOpen && (
              <div
                data-testid="gate-abandon-confirm-panel"
                className="mt-4 border-t border-line pt-3"
              >
                <p className="text-ui text-ink-muted">
                  {abandonConfirmMessage}
                </p>
                <div className={`${assessmentActionRow} mt-3`}>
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
                    ref={abandonCancelRef}
                    type="button"
                    disabled={abandonBusy}
                    onClick={() => setAbandonConfirmOpen(false)}
                    data-testid="gate-abandon-cancel"
                    className={assessmentQuietAction}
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
            className={`${assessmentIntervention} mt-6 border-s-warn`}
          >
            <h2 className="text-title text-ink">
              A Tutor reply is currently in progress
            </h2>
            <p className="mt-2 text-ui text-ink-muted">
              You take this topic test without the Tutor, so a Tutor reply can’t run at the same
              time. Choose whether to stop the active reply now or wait until it finishes.
            </p>

            {waitingForTutor ? (
              <div data-testid="gate-waiting-panel" className="mt-5 space-y-4">
                <p role="status" className="text-ui text-ink-body">
                  Waiting for your Tutor reply to finish… When it completes, a manual Start now
                  button will appear (this test will never start automatically).
                </p>
                <div className={assessmentActionRow}>
                  <button
                    type="button"
                    disabled={startBusy || checkingStartOutcome}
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
                    className={assessmentQuietAction}
                  >
                    Check status
                  </button>
                </div>
              </div>
            ) : (
              <div className={`${assessmentActionRow} mt-4`}>
                <button
                  type="button"
                  disabled={startBusy || checkingStartOutcome}
                  onClick={() => void handleStart('stop_tutor_and_start')}
                  data-testid="gate-stop-and-start"
                  className="btn-primary btn-lg"
                >
                  {startBusy ? 'Stopping & starting…' : 'Stop reply & start'}
                </button>
                <button
                  type="button"
                  disabled={startBusy || checkingStartOutcome}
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
            className={`${assessmentIntervention} mt-6 border-s-ok`}
          >
            <h2 className="text-title text-ink">Tutor reply finished</h2>
            <p className="mt-2 text-ui text-ink-muted">
              No Tutor reply is running. Click Start now whenever you are ready to begin the topic
              test.
            </p>
            <div className={`${assessmentActionRow} mt-4`}>
              <button
                type="button"
                disabled={startBusy || checkingStartOutcome}
                onClick={() => void handleStart('start')}
                data-testid="gate-start-now"
                className="btn-primary btn-lg"
              >
                {startBusy ? 'Starting…' : 'Start now'}
              </button>
              <Link href={topicBackHref} className={assessmentQuietAction}>
                Back to topic
              </Link>
            </div>
          </section>
        )}

        {/* Default Ready CTA */}
        {!isActiveAttemptGate && !isTutorTurnGate && !isReadyManualStart && (
          <div className={`${assessmentActionRow} mt-6`}>
            <button
              type="button"
              disabled={startBusy || checkingStartOutcome}
              onClick={() => void handleStart('start')}
              data-testid="start-assessment-button"
              className="btn-primary btn-lg"
            >
              {startBusy ? 'Starting topic test…' : 'Start topic test'}
            </button>
            <Link href={topicBackHref} className={assessmentQuietAction}>
              Back to topic
            </Link>
          </div>
        )}
      </section>

      {/* Past Submitted Attempts History (Abandoned attempts NEVER appear here) */}
      <section
        aria-labelledby="past-attempts-heading"
        data-testid="briefing-history-section"
        className="mt-10 max-w-3xl"
      >
        <h2 id="past-attempts-heading" className="text-title text-ink">
          Past attempts
        </h2>
        <p className="mt-1 text-note text-ink-faint">
          Only submitted attempts are listed. Abandoned attempts are not saved.
        </p>

        {briefing.pastAttempts.length === 0 ? (
          <p data-testid="briefing-history-empty" className="mt-5 text-ui text-ink-muted">
            No submitted attempts yet.
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface px-5 sm:px-6">
            {briefing.pastAttempts.map((item) => (
              <li
                key={item.attemptId}
                data-testid={`history-attempt-${item.attemptId}`}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3.5"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 tabular-nums">
                    {item.accuracyPct !== null && item.correctCount !== null ? (
                      <>
                        <span
                          className={`text-body font-semibold ${getScoreTextClass(
                            item.accuracyPct
                          )}`}
                        >
                          {formatAccuracyPct(item.accuracyPct)}
                        </span>
                        <span className="text-ui text-ink-muted">
                          ({item.correctCount} / {item.questionCount} correct)
                        </span>
                      </>
                    ) : (
                      <span className="text-body font-semibold text-ink">
                        {item.answeredCount} / {item.questionCount} answered
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-note text-ink-faint">
                    Submitted{' '}
                    <time dateTime={item.submittedAt || item.startedAt || undefined}>
                      {formatTimestamp(item.submittedAt || item.startedAt, useLocalTimeZone)}
                    </time>
                    {item.answeredCount < item.questionCount && (
                      <span className="ml-2 text-warn tabular-nums">
                        · {item.questionCount - item.answeredCount} unanswered
                      </span>
                    )}
                    {item.isPractice && (
                      <span
                        data-testid={`briefing-practice-tag-${item.attemptId}`}
                        className="ml-2 font-medium text-ink-muted"
                      >
                        Practice
                      </span>
                    )}
                  </p>
                </div>
                <Link href={item.resultsUrl} className={assessmentQuietAction}>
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
